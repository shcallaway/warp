import { isPresent } from "@warp/shared";
import { eq, inArray, or } from "drizzle-orm";
import type { Context, Next } from "hono";

import { authForRequest } from "./auth";
import { db } from "./db/client";
import { links, member, organization, pats, user } from "./db/schema";
import type { UserSettingsRow } from "./db/schema";
import { PAT_PREFIX, hashToken } from "./lib/pat";

export type Env = { Variables: { userId: string } };

export function isUniqueViolation(err: unknown): boolean {
  for (let e: unknown = err; e instanceof Error; e = e.cause) {
    if ("code" in e && e.code === "23505") return true;
  }
  return false;
}

export async function getSessionUserId(
  c: Context<Env>,
): Promise<string | null> {
  const session = await authForRequest(c.req.raw.headers).api.getSession({
    headers: c.req.raw.headers,
  });
  return session?.user.id ?? null;
}

async function getPatUserId(c: Context<Env>): Promise<string | null> {
  const authz = c.req.header("authorization") ?? "";
  if (!authz.startsWith(`Bearer ${PAT_PREFIX}`)) return null;
  const token = authz.slice("Bearer ".length);
  const [row] = await db
    .select()
    .from(pats)
    .where(eq(pats.tokenHash, hashToken(token)));
  if (!row) return null;
  db.update(pats)
    .set({ lastUsedAt: new Date() })
    .where(eq(pats.id, row.id))
    .catch((err: unknown) => {
      console.error("pat last_used update failed", err);
    });
  return row.userId;
}

export async function requireAuth(c: Context<Env>, next: Next) {
  const userId = (await getPatUserId(c)) ?? (await getSessionUserId(c));
  if (!isPresent(userId)) return c.json({ error: "unauthorized" }, 401);
  c.set("userId", userId);
  return next();
}

/** Display name for a user; magic-link accounts often have an empty name. */
export function displayName(name: string | null, email: string | null) {
  return name !== null && name !== "" ? name : email;
}

// Every links query must stay inside the caller's accessible namespaces:
// their own personal links (org rows have user_id NULL, so the eq alone is
// safe) plus links of orgs they are a member of.
export function memberOrgIds(userId: string) {
  return db
    .select({ id: member.organizationId })
    .from(member)
    .where(eq(member.userId, userId));
}

export function accessibleBy(userId: string) {
  return or(
    eq(links.userId, userId),
    inArray(links.orgId, memberOrgIds(userId)),
  );
}

export function serializeLink(
  row: typeof links.$inferSelect,
  names?: { orgName?: string | null; creatorName?: string | null },
) {
  return {
    id: row.id,
    slug: row.slug,
    url: row.url,
    description: row.description,
    origin: row.origin,
    org: isPresent(row.orgId)
      ? { id: row.orgId, name: names?.orgName ?? "" }
      : null,
    createdBy: isPresent(row.createdBy)
      ? { id: row.createdBy, name: names?.creatorName ?? "" }
      : null,
    hits: row.hits,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// Single-row variant for create/update responses (the list endpoint joins
// instead); two point lookups, never on the hot path.
export async function serializeLinkWithNames(row: typeof links.$inferSelect) {
  const [org] = isPresent(row.orgId)
    ? await db
        .select({ name: organization.name })
        .from(organization)
        .where(eq(organization.id, row.orgId))
    : [];
  const [creator] = isPresent(row.createdBy)
    ? await db
        .select({ name: user.name, email: user.email })
        .from(user)
        .where(eq(user.id, row.createdBy))
    : [];
  return serializeLink(row, {
    orgName: org?.name ?? null,
    // Magic-link accounts often have no display name; the email is already
    // visible to fellow members, so it's a safe fallback.
    creatorName: creator ? displayName(creator.name, creator.email) : null,
  });
}

export function serializeSettings(row: UserSettingsRow | undefined) {
  return {
    autoLinksEnabled: row?.autoLinksEnabled ?? false,
    maxAutoLinks: row?.maxAutoLinks ?? 20,
    hasAnthropicKey: Boolean(row?.anthropicKeyEncrypted),
    anthropicKeyLast4: row?.anthropicKeyLast4 ?? null,
    anthropicKeyInvalid: row?.anthropicKeyInvalid ?? false,
    lastAutoRunAt: row?.lastAutoRunAt?.toISOString() ?? null,
  };
}
