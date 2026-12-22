import { createLinkSchema, updateLinkSchema, isPresent } from "@warp/shared";
import { and, eq, ilike, inArray, or } from "drizzle-orm";
import type { Hono } from "hono";

import { db } from "../db/client";
import {
  autoLinkExclusions,
  links,
  member,
  organization,
  user,
} from "../db/schema";
import {
  accessibleBy,
  displayName,
  isUniqueViolation,
  memberOrgIds,
  serializeLink,
  serializeLinkWithNames,
} from "../http";
import type { Env } from "../http";

function scopeFilter(scope: string | undefined, userId: string) {
  if (scope === "personal") return eq(links.userId, userId);
  if (isPresent(scope))
    return and(
      eq(links.orgId, scope),
      inArray(links.orgId, memberOrgIds(userId)),
    );
  return accessibleBy(userId);
}

export function linkRoutes(api: Hono<Env>) {
  api.get("/links", async (c) => {
    const q = c.req.query("q")?.trim();
    const scope = c.req.query("scope")?.trim();
    const userId = c.get("userId");
    // scope=personal | scope=<orgId> narrows the namespace; the membership
    // subquery still applies to an org scope, so it can never widen access.
    const own = scopeFilter(scope, userId);
    const where = isPresent(q)
      ? and(
          own,
          or(
            ilike(links.slug, `%${q}%`),
            ilike(links.url, `%${q}%`),
            ilike(links.description, `%${q}%`),
          ),
        )
      : own;
    const rows = await db
      .select({
        link: links,
        orgName: organization.name,
        creatorName: user.name,
        creatorEmail: user.email,
      })
      .from(links)
      .leftJoin(organization, eq(links.orgId, organization.id))
      .leftJoin(user, eq(links.createdBy, user.id))
      .where(where)
      .orderBy(links.slug);
    return c.json({
      links: rows.map((r) =>
        serializeLink(r.link, {
          orgName: r.orgName,
          creatorName: displayName(r.creatorName, r.creatorEmail),
        }),
      ),
    });
  });

  api.post("/links", async (c) => {
    const parsed = createLinkSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? "validation failed" },
        400,
      );
    }
    const { slug, url, description, orgId } = parsed.data;
    const userId = c.get("userId");
    let orgName: string | null = null;
    if (isPresent(orgId)) {
      // Membership check and org-name fetch in one query; any member may
      // create org links.
      const [m] = await db
        .select({ orgName: organization.name })
        .from(member)
        .innerJoin(organization, eq(member.organizationId, organization.id))
        .where(
          and(eq(member.userId, userId), eq(member.organizationId, orgId)),
        );
      if (!m)
        return c.json({ error: "not a member of that organization" }, 403);
      orgName = m.orgName;
    }
    try {
      const [row] = await db
        .insert(links)
        .values(
          isPresent(orgId)
            ? {
                orgId,
                createdBy: userId,
                slug,
                url,
                description: description ?? null,
              }
            : { userId, slug, url, description: description ?? null },
        )
        .returning();
      if (!row) throw new Error("link insert returned no row");
      return c.json({ link: await serializeLinkWithNames(row) }, 201);
    } catch (err) {
      if (isUniqueViolation(err)) {
        return c.json(
          {
            error: `w/${slug} already exists${isPresent(orgName) ? ` in ${orgName}` : ""}`,
          },
          409,
        );
      }
      throw err;
    }
  });

  api.patch("/links/:id", async (c) => {
    const parsed = updateLinkSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? "validation failed" },
        400,
      );
    }
    try {
      // Editing adopts: once the user touches an auto link, it's theirs.
      // Any member may edit their orgs' links; location never changes.
      const [row] = await db
        .update(links)
        .set({ ...parsed.data, origin: "user", updatedAt: new Date() })
        .where(
          and(eq(links.id, c.req.param("id")), accessibleBy(c.get("userId"))),
        )
        .returning();
      if (!row) return c.json({ error: "not found" }, 404);
      return c.json({ link: await serializeLinkWithNames(row) });
    } catch (err) {
      if (isUniqueViolation(err)) {
        return c.json({ error: "that slug already exists" }, 409);
      }
      throw err;
    }
  });

  api.delete("/links/:id", async (c) => {
    const [row] = await db
      .delete(links)
      .where(
        and(eq(links.id, c.req.param("id")), accessibleBy(c.get("userId"))),
      )
      .returning();
    if (!row) return c.json({ error: "not found" }, 404);
    // Deleting an auto link is a rejection: never auto-create that URL again.
    // Auto rows are always personal (user_id set); org links never interact
    // with exclusions.
    if (row.origin === "auto" && isPresent(row.userId)) {
      await db
        .insert(autoLinkExclusions)
        .values({ userId: row.userId, url: row.url })
        .onConflictDoNothing();
    }
    return c.json({ ok: true });
  });
}
