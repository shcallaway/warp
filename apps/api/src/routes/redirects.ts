import { normalizeSlug, isPresent } from "@warp/shared";
import { and, eq, isNotNull, like, or, sql } from "drizzle-orm";
import type { Hono, Context } from "hono";

import { db } from "../db/client";
import { links, member } from "../db/schema";
import { accessibleBy, getSessionUserId } from "../http";
import type { Env } from "../http";
import { bestConfidentMatch } from "../lib/fuzzy";
import { likePrefixPattern, resolvePrefixMatch } from "../lib/prefix";
import { buildTarget } from "../lib/target";
import { originsFor } from "../tailnet";

export function redirectRoutes(app: Hono<Env>) {
  // w/foo! → manage the link instead of following it. A bang can never be
  // part of a slug, so this route is unambiguous; the dashboard opens the
  // matching row's edit form (with its delete button) via ?edit=.
  app.get("/w/:cmd{[A-Za-z0-9-_]+!+}", async (c) => {
    const slug = normalizeSlug(c.req.param("cmd").replace(/!+$/, ""));
    const userId = await getSessionUserId(c);
    if (!isPresent(userId)) {
      const { appUrl, apiUrl } = originsFor(c.req.raw.headers);
      const next = `${apiUrl}${new URL(c.req.url).pathname}`;
      return c.redirect(
        `${appUrl}/login?next=${encodeURIComponent(next)}`,
        302,
      );
    }
    const candidates = await db
      .select({
        id: links.id,
        slug: links.slug,
        url: links.url,
        orgId: links.orgId,
        memberSince: member.createdAt,
      })
      .from(links)
      .leftJoin(
        member,
        and(eq(member.organizationId, links.orgId), eq(member.userId, userId)),
      )
      .where(
        and(
          eq(links.slug, slug),
          or(eq(links.userId, userId), isNotNull(member.id)),
        ),
      );
    const link = resolvePrefixMatch(slug, candidates);
    if (!link) {
      return c.redirect(
        `${originsFor(c.req.raw.headers).appUrl}/new?slug=${encodeURIComponent(slug)}`,
        302,
      );
    }
    return c.redirect(
      `${originsFor(c.req.raw.headers).appUrl}/?edit=${encodeURIComponent(link.id)}`,
      302,
    );
  });

  // The redirect hot path, namespaced under /w/ so slugs can never collide
  // with API routes. Bare /:slug stays as a fallback for previously shared
  // links; static routes (/mcp, /api, …) still win there.
  app.get("/w/:slug{[A-Za-z0-9-_]+}/*", redirectHandler);
  app.get("/w/:slug{[A-Za-z0-9-_]+}", redirectHandler);
  app.get("/:slug{[A-Za-z0-9-_]+}/*", redirectHandler);
  app.get("/:slug{[A-Za-z0-9-_]+}", redirectHandler);
}

async function redirectHandler(c: Context<Env>) {
  const rawSlug = c.req.param("slug") ?? "";
  const slug = normalizeSlug(rawSlug);
  if (!slug) return c.notFound();

  const requestUrl = new URL(c.req.url);
  const userId = await getSessionUserId(c);
  if (!isPresent(userId)) {
    const { appUrl, apiUrl } = originsFor(c.req.raw.headers);
    const next = `${apiUrl}${requestUrl.pathname}${requestUrl.search}`;
    return c.redirect(`${appUrl}/login?next=${encodeURIComponent(next)}`, 302);
  }

  // One query covers the exact match and unique-prefix completion
  // (w/doc → w/docs) across the accessible union: personal links plus
  // every org the user belongs to. The member join doubles as the access
  // check for org links and carries membership age for the cross-org
  // tie-break. Still a single round trip; ordered shortest-first so exact
  // matches are always in the first rows.
  const candidates = await db
    .select({
      id: links.id,
      slug: links.slug,
      url: links.url,
      orgId: links.orgId,
      memberSince: member.createdAt,
    })
    .from(links)
    .leftJoin(
      member,
      and(eq(member.organizationId, links.orgId), eq(member.userId, userId)),
    )
    .where(
      and(
        or(eq(links.userId, userId), isNotNull(member.id)),
        like(links.slug, likePrefixPattern(slug)),
      ),
    )
    .orderBy(sql`length(${links.slug})`, links.slug)
    .limit(25);
  let link: { id: string; slug: string; url: string } | undefined =
    resolvePrefixMatch(slug, candidates);
  let matchKind: "exact" | "prefix" | "fuzzy" =
    link && link.slug !== slug ? "prefix" : "exact";

  // Miss path only (never touches a real hit): before sending the user to
  // the create page, try a confident typo correction (blg→blog) over the
  // full accessible union. bestConfidentMatch is deliberately strict, so an
  // intentionally-new slug like `lol` still falls through to /new.
  if (!link) {
    const rows = await db
      .select({ id: links.id, slug: links.slug, url: links.url })
      .from(links)
      .where(accessibleBy(userId));
    const match = bestConfidentMatch(
      slug,
      rows.map((r) => r.slug),
    );
    if (isPresent(match)) {
      link = rows.find((r) => r.slug === match);
      matchKind = "fuzzy";
    }
  }

  if (!link) {
    return c.redirect(
      `${originsFor(c.req.raw.headers).appUrl}/new?slug=${encodeURIComponent(slug)}`,
      302,
    );
  }

  const slugPrefix = requestUrl.pathname.startsWith(`/w/${rawSlug}`)
    ? `/w/${rawSlug}`
    : `/${rawSlug}`;
  const rest = requestUrl.pathname.slice(slugPrefix.length);
  const target = buildTarget(
    link.url,
    rest,
    requestUrl.search.replace(/^\?/, ""),
  );

  // Fire-and-forget so the redirect never waits on the stats write.
  db.update(links)
    .set({ hits: sql`${links.hits} + 1`, lastUsedAt: new Date() })
    .where(eq(links.id, link.id))
    .catch((err: unknown) => {
      console.error("hit count update failed", err);
    });

  // Tell the extension which link fired (it shows a toast and feeds the
  // re-roll session the resolved slug). Headers on the 302 cost nothing.
  c.header("X-Warp-Slug", link.slug);
  c.header("X-Warp-Match", matchKind);
  return c.redirect(target, 302);
}
