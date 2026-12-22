import { normalizeSlug, isPresent } from "@warp/shared";
import { and, eq, isNotNull, or } from "drizzle-orm";
import type { Hono } from "hono";

import { db } from "../db/client";
import { links, member, organization } from "../db/schema";
import type { Env } from "../http";
import { closestSlugs } from "../lib/fuzzy";
import { resolvePrefixMatch } from "../lib/prefix";

export function suggestRoutes(api: Hono<Env>) {
  api.get("/suggest", async (c) => {
    const slug = normalizeSlug(c.req.query("slug") ?? "");
    if (!slug) return c.json({ suggestions: [] });
    const userId = c.get("userId");
    const rows = await db
      .select({
        id: links.id,
        slug: links.slug,
        url: links.url,
        orgId: links.orgId,
        orgName: organization.name,
        memberSince: member.createdAt,
      })
      .from(links)
      .leftJoin(organization, eq(links.orgId, organization.id))
      .leftJoin(
        member,
        and(eq(member.organizationId, links.orgId), eq(member.userId, userId)),
      )
      .where(or(eq(links.userId, userId), isNotNull(member.id)));
    const ranked = closestSlugs(
      slug,
      rows.map((r) => r.slug),
    );
    return c.json({
      suggestions: ranked.flatMap((suggestionSlug) => {
        const winner = resolvePrefixMatch(
          suggestionSlug,
          rows.filter((r) => r.slug === suggestionSlug),
        );
        if (!winner) return [];
        const source = rows.find((r) => r.id === winner.id);
        if (!source) return [];
        return [
          {
            id: source.id,
            slug: source.slug,
            url: source.url,
            org: isPresent(source.orgId)
              ? { id: source.orgId, name: source.orgName ?? "Organization" }
              : null,
          },
        ];
      }),
    });
  });
}
