import {
  and,
  count,
  eq,
  gte,
  ilike,
  inArray,
  isNotNull,
  like,
  or,
  sql,
} from "drizzle-orm";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import {
  autoLinkCandidatesSchema,
  createLinkSchema,
  normalizeSlug,
  rerollRequestSchema,
  updateLinkSchema,
  updateSettingsSchema,
} from "@warp/shared";
import { MAX_TOKEN_NAME_LENGTH } from "@warp/shared/constants";
import { blockSurface } from "./surface";
import { createMcpApp } from "@warp/mcp";
import { authForRequest } from "./auth";
import { config, oidcEnabled } from "./config";
import {
  appOrigins,
  originsFor,
  tailnetApiOrigin,
  tailnetAppOrigin,
} from "./tailnet";
import { db } from "./db/client";
import {
  autoLinkExclusions,
  links,
  member,
  organization,
  pats,
  rerollEvents,
  rerollSessions,
  user,
  userSettings,
} from "./db/schema";
import type { UserSettingsRow } from "./db/schema";
import { decryptSecret, encryptSecret } from "./lib/crypto";
import { bestConfidentMatch, closestSlugs } from "./lib/fuzzy";
import { guessUrls } from "./lib/guess";
import {
  AnthropicAuthError,
  nameLinks,
  validateAnthropicKey,
} from "./lib/naming";
import { buildRerollCycle } from "./lib/reroll";
import { likePrefixPattern, resolvePrefixMatch } from "./lib/prefix";
import { PAT_PREFIX, generateToken, hashToken } from "./lib/pat";
import { buildTarget } from "./lib/target";

type Env = { Variables: { userId: string } };

function isUniqueViolation(err: unknown): boolean {
  for (let e = err; e instanceof Error; e = e.cause as Error) {
    if ((e as { code?: string }).code === "23505") return true;
  }
  return false;
}

async function getSessionUserId(c: Context<Env>): Promise<string | null> {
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
    .catch((err) => console.error("pat last_used update failed", err));
  return row.userId;
}

async function requireAuth(c: Context<Env>, next: Next) {
  const userId = (await getPatUserId(c)) ?? (await getSessionUserId(c));
  if (!userId) return c.json({ error: "unauthorized" }, 401);
  c.set("userId", userId);
  await next();
}

// Every links query must stay inside the caller's accessible namespaces:
// their own personal links (org rows have user_id NULL, so the eq alone is
// safe) plus links of orgs they are a member of.
function memberOrgIds(userId: string) {
  return db
    .select({ id: member.organizationId })
    .from(member)
    .where(eq(member.userId, userId));
}

function accessibleBy(userId: string) {
  return or(
    eq(links.userId, userId),
    inArray(links.orgId, memberOrgIds(userId)),
  );
}

function serializeLink(
  row: typeof links.$inferSelect,
  names?: { orgName?: string | null; creatorName?: string | null },
) {
  return {
    id: row.id,
    slug: row.slug,
    url: row.url,
    description: row.description,
    origin: row.origin as "user" | "auto",
    org: row.orgId ? { id: row.orgId, name: names?.orgName ?? "" } : null,
    createdBy: row.createdBy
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
async function serializeLinkWithNames(row: typeof links.$inferSelect) {
  const [org] = row.orgId
    ? await db
        .select({ name: organization.name })
        .from(organization)
        .where(eq(organization.id, row.orgId))
    : [];
  const [creator] = row.createdBy
    ? await db
        .select({ name: user.name, email: user.email })
        .from(user)
        .where(eq(user.id, row.createdBy))
    : [];
  return serializeLink(row, {
    orgName: org?.name,
    // Magic-link accounts often have no display name; the email is already
    // visible to fellow members, so it's a safe fallback.
    creatorName: creator ? creator.name || creator.email : null,
  });
}

function serializeSettings(row: UserSettingsRow | undefined) {
  return {
    autoLinksEnabled: row?.autoLinksEnabled ?? false,
    maxAutoLinks: row?.maxAutoLinks ?? 20,
    hasAnthropicKey: Boolean(row?.anthropicKeyEncrypted),
    anthropicKeyLast4: row?.anthropicKeyLast4 ?? null,
    anthropicKeyInvalid: row?.anthropicKeyInvalid ?? false,
    lastAutoRunAt: row?.lastAutoRunAt?.toISOString() ?? null,
  };
}

import { traceRequests } from "./telemetry";

export function buildApp() {
  const app = new Hono<Env>();

  app.use(traceRequests);
  app.use(logger());
  // Block mode (BLOCKED_HOSTS + BLOCKED_PATHS): /mcp is served only on the
  // personal tailnet, so the public API host answers it with a bare 404. A
  // no-op while both are unset. Registered before every route.
  app.use("*", blockSurface());
  app.use(
    "*",
    cors({
      origin: appOrigins,
      credentials: true,
    }),
  );

  app.get("/health", (c) => c.json({ ok: true }));
  app.on(["GET", "POST"], "/auth/*", (c) =>
    authForRequest(c.req.raw.headers).handler(c.req.raw),
  );

  app.get("/api/config", (c) =>
    c.json({
      allowSignups: config.ALLOW_SIGNUPS,
      oidc: oidcEnabled
        ? { id: config.OIDC_PROVIDER_ID, label: config.OIDC_LABEL }
        : null,
    }),
  );

  const api = new Hono<Env>();
  api.use("*", requireAuth);

  api.get("/links", async (c) => {
    const q = c.req.query("q")?.trim();
    const scope = c.req.query("scope")?.trim();
    const userId = c.get("userId");
    // scope=personal | scope=<orgId> narrows the namespace; the membership
    // subquery still applies to an org scope, so it can never widen access.
    const own =
      scope === "personal"
        ? eq(links.userId, userId)
        : scope
          ? and(
              eq(links.orgId, scope),
              inArray(links.orgId, memberOrgIds(userId)),
            )
          : accessibleBy(userId);
    const where = q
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
          creatorName: r.creatorName || r.creatorEmail,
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
    if (orgId) {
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
          orgId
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
            error: `w/${slug} already exists${orgName ? ` in ${orgName}` : ""}`,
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
    if (row.origin === "auto" && row.userId) {
      await db
        .insert(autoLinkExclusions)
        .values({ userId: row.userId, url: row.url })
        .onConflictDoNothing();
    }
    return c.json({ ok: true });
  });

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
            org: source.orgId
              ? { id: source.orgId, name: source.orgName ?? "Organization" }
              : null,
          },
        ];
      }),
    });
  });

  api.get("/tokens", async (c) => {
    const rows = await db
      .select({
        id: pats.id,
        name: pats.name,
        createdAt: pats.createdAt,
        lastUsedAt: pats.lastUsedAt,
      })
      .from(pats)
      .where(eq(pats.userId, c.get("userId")))
      .orderBy(pats.createdAt);
    return c.json({
      tokens: rows.map((r) => ({
        ...r,
        createdAt: r.createdAt.toISOString(),
        lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
      })),
    });
  });

  api.post("/tokens", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { name?: unknown };
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > MAX_TOKEN_NAME_LENGTH) {
      return c.json(
        { error: `name is required (max ${MAX_TOKEN_NAME_LENGTH} chars)` },
        400,
      );
    }
    const token = generateToken();
    const [row] = await db
      .insert(pats)
      .values({ userId: c.get("userId"), name, tokenHash: hashToken(token) })
      .returning();
    if (!row) throw new Error("token insert returned no row");
    // The plaintext token is returned exactly once and never stored.
    return c.json({ token, id: row.id, name: row.name }, 201);
  });

  api.delete("/tokens/:id", async (c) => {
    const [row] = await db
      .delete(pats)
      .where(
        and(eq(pats.id, c.req.param("id")), eq(pats.userId, c.get("userId"))),
      )
      .returning();
    if (!row) return c.json({ error: "not found" }, 404);
    return c.json({ ok: true });
  });

  api.get("/settings", async (c) => {
    const [row] = await db
      .select()
      .from(userSettings)
      .where(eq(userSettings.userId, c.get("userId")));
    return c.json(serializeSettings(row));
  });

  api.put("/settings", async (c) => {
    const parsed = updateSettingsSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? "validation failed" },
        400,
      );
    }
    const userId = c.get("userId");
    const [existing] = await db
      .select()
      .from(userSettings)
      .where(eq(userSettings.userId, userId));

    const {
      autoLinksEnabled,
      maxAutoLinks,
      anthropicApiKey,
      removeAnthropicKey,
    } = parsed.data;
    const patch: Partial<typeof userSettings.$inferInsert> = {};
    if (autoLinksEnabled !== undefined)
      patch.autoLinksEnabled = autoLinksEnabled;
    if (maxAutoLinks !== undefined) patch.maxAutoLinks = maxAutoLinks;

    if (anthropicApiKey !== undefined) {
      // Validate live before persisting; the key is stored encrypted and
      // never echoed back — the UI only ever sees last4.
      let valid: boolean;
      try {
        valid = await validateAnthropicKey(anthropicApiKey);
      } catch {
        return c.json(
          { error: "could not reach Anthropic to validate the key" },
          502,
        );
      }
      if (!valid) return c.json({ error: "Anthropic rejected that key" }, 400);
      patch.anthropicKeyEncrypted = encryptSecret(anthropicApiKey);
      patch.anthropicKeyLast4 = anthropicApiKey.slice(-4);
      patch.anthropicKeyInvalid = false;
    } else if (removeAnthropicKey) {
      patch.anthropicKeyEncrypted = null;
      patch.anthropicKeyLast4 = null;
      patch.anthropicKeyInvalid = false;
      patch.autoLinksEnabled = false;
    }

    // Invariant: auto-links can only be enabled while a key is stored.
    const willHaveKey =
      patch.anthropicKeyEncrypted !== undefined
        ? Boolean(patch.anthropicKeyEncrypted)
        : Boolean(existing?.anthropicKeyEncrypted);
    if (
      (patch.autoLinksEnabled ?? existing?.autoLinksEnabled) &&
      !willHaveKey
    ) {
      return c.json({ error: "add an Anthropic API key first" }, 400);
    }

    const [row] = await db
      .insert(userSettings)
      .values({ userId, ...patch })
      .onConflictDoUpdate({ target: userSettings.userId, set: patch })
      .returning();
    return c.json(serializeSettings(row));
  });

  // The auto-links pipeline: the extension mines browsing history locally
  // and posts a shortlist here; we filter, name with the user's Anthropic
  // key, and insert with origin='auto'. Must never disturb anything else —
  // failures skip the run, the next daily alarm retries.
  api.post("/auto-links/candidates", async (c) => {
    const parsed = autoLinkCandidatesSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? "validation failed" },
        400,
      );
    }
    const userId = c.get("userId");
    const [settings] = await db
      .select()
      .from(userSettings)
      .where(eq(userSettings.userId, userId));
    if (!settings?.autoLinksEnabled || !settings.anthropicKeyEncrypted) {
      return c.json({ error: "auto-links disabled or no key configured" }, 412);
    }
    // One AI run per ~day per user, so a misbehaving client can't burn the
    // user's Anthropic credits.
    const RATE_LIMIT_MS = 20 * 3600 * 1000;
    if (
      settings.lastAutoRunAt &&
      Date.now() - settings.lastAutoRunAt.getTime() < RATE_LIMIT_MS
    ) {
      return c.json({ error: "auto-links already ran recently" }, 429);
    }

    const own = await db
      .select({ slug: links.slug, url: links.url, origin: links.origin })
      .from(links)
      .where(eq(links.userId, userId));
    const excluded = await db
      .select({ url: autoLinkExclusions.url })
      .from(autoLinkExclusions)
      .where(eq(autoLinkExclusions.userId, userId));
    const existingUrls = new Set(own.map((r) => r.url));
    const excludedUrls = new Set(excluded.map((r) => r.url));
    const autoCount = own.filter((r) => r.origin === "auto").length;
    const room = Math.min(5, Math.max(0, settings.maxAutoLinks - autoCount));

    const seen = new Set<string>();
    const eligible = parsed.data.candidates
      .filter((cand) => {
        if (seen.has(cand.url)) return false;
        seen.add(cand.url);
        return !existingUrls.has(cand.url) && !excludedUrls.has(cand.url);
      })
      .slice(0, room);
    const total = parsed.data.candidates.length;
    if (eligible.length === 0) return c.json({ created: [], skipped: total });

    // Stamp the run before calling Anthropic: attempts count against the
    // rate limit, successful or not.
    await db
      .update(userSettings)
      .set({ lastAutoRunAt: new Date() })
      .where(eq(userSettings.userId, userId));

    let named: Awaited<ReturnType<typeof nameLinks>>;
    try {
      named = await nameLinks(
        decryptSecret(settings.anthropicKeyEncrypted),
        eligible,
        own.map((r) => r.slug),
      );
    } catch (err) {
      if (err instanceof AnthropicAuthError) {
        await db
          .update(userSettings)
          .set({ anthropicKeyInvalid: true })
          .where(eq(userSettings.userId, userId));
        return c.json({ error: "anthropic key invalid" }, 502);
      }
      console.error("auto-links naming failed", err);
      return c.json({ error: "naming failed" }, 502);
    }
    if (settings.anthropicKeyInvalid) {
      await db
        .update(userSettings)
        .set({ anthropicKeyInvalid: false })
        .where(eq(userSettings.userId, userId));
    }

    const created: (typeof links.$inferSelect)[] = [];
    for (const n of named) {
      // nameLinks already avoids existing slugs; a collision here is a race,
      // so fall back to a deterministic suffix rather than a second AI call.
      for (const slug of [n.slug, `${n.slug}-2`]) {
        try {
          const [row] = await db
            .insert(links)
            .values({
              userId,
              slug,
              url: n.url,
              description: n.description || null,
              origin: "auto",
            })
            .returning();
          if (row) created.push(row);
          break;
        } catch (err) {
          if (!isUniqueViolation(err)) throw err;
        }
      }
    }
    return c.json(
      {
        created: created.map((r) => serializeLink(r)),
        skipped: total - created.length,
      },
      created.length > 0 ? 201 : 200,
    );
  });

  // Re-roll (docs/reroll.md): the extension hotkey asks for the next guess
  // at the user's true intent after a warp. The candidate cycle is
  // deterministic (original → shadow → neighbor → history → ai), so the
  // cursor is simply the count of events already in the session — stateless
  // per press. Never on the hot path; every press is logged for analysis.
  api.post("/reroll", async (c) => {
    const parsed = rerollRequestSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? "validation failed" },
        400,
      );
    }
    const { sessionId, slug, originalUrl, historyCandidates } = parsed.data;
    const userId = c.get("userId");

    // Full accessible union with membership age — same shape as the redirect
    // query, feeding the shadow and neighbor tiers.
    const rows = await db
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
      .where(or(eq(links.userId, userId), isNotNull(member.id)));

    // The link the warp resolved to, when identifiable (exact-slug match in
    // resolution order); null when the warp went through prefix/fuzzy.
    const winner = resolvePrefixMatch(
      slug,
      rows.filter((r) => r.slug === slug),
    );

    const [session] = await db
      .insert(rerollSessions)
      .values({
        clientId: sessionId,
        userId,
        slug,
        linkId: winner?.id ?? null,
        originalUrl,
      })
      .onConflictDoUpdate({
        target: [rerollSessions.userId, rerollSessions.clientId],
        set: { clientId: sessionId }, // no-op, just to get .returning()
      })
      .returning();
    if (!session) throw new Error("reroll session upsert returned no row");

    // The user starts ON cycle[0] (the original), so press N lands on
    // cycle[N mod len]: first press → first alternative, wrapping home after
    // the last candidate.
    const [pressed] = await db
      .select({ n: count() })
      .from(rerollEvents)
      .where(eq(rerollEvents.sessionId, session.id));
    const press = (pressed?.n ?? 0) + 1;

    // Re-filter the client's history shortlist: valid URL, never a warp host.
    const warpHosts = new Set(
      [
        config.APP_URL,
        config.API_URL,
        ...(tailnetAppOrigin ? [tailnetAppOrigin] : []),
        ...(tailnetApiOrigin ? [tailnetApiOrigin] : []),
      ].map((u) => new URL(u).hostname),
    );
    const historyUrls = historyCandidates
      .map((cand) => cand.url)
      .filter((u) => {
        try {
          return !warpHosts.has(new URL(u).hostname);
        } catch {
          return false;
        }
      });

    const deterministic = buildRerollCycle({
      slug,
      originalUrl,
      links: rows,
      historyUrls,
      aiUrls: [],
    });

    // AI tier: attempted lazily the first time the cursor wraps past the
    // deterministic candidates, at most once per session (cached on the
    // session row) and 30 AI-backed sessions per user per day. No key, over
    // cap, or failure → empty tier; the cycle just wraps. Nothing persisted
    // for no-key/over-cap so a later key unlocks the tier mid-session.
    let aiUrls = session.aiUrls;
    if (aiUrls == null && press >= deterministic.length) {
      aiUrls = [];
      const [settings] = await db
        .select()
        .from(userSettings)
        .where(eq(userSettings.userId, userId));
      if (settings?.anthropicKeyEncrypted) {
        const dayAgo = new Date(Date.now() - 24 * 3600 * 1000);
        const [aiToday] = await db
          .select({ n: count() })
          .from(rerollSessions)
          .where(
            and(
              eq(rerollSessions.userId, userId),
              isNotNull(rerollSessions.aiUrls),
              gte(rerollSessions.createdAt, dayAgo),
            ),
          );
        if ((aiToday?.n ?? 0) < 30) {
          try {
            aiUrls = await guessUrls(
              decryptSecret(settings.anthropicKeyEncrypted),
              {
                slug,
                originalUrl,
                rejectedUrls: deterministic.map((e) => e.url),
                historyUrls,
                userLinkUrls: rows.map((r) => r.url),
              },
            );
            if (settings.anthropicKeyInvalid) {
              await db
                .update(userSettings)
                .set({ anthropicKeyInvalid: false })
                .where(eq(userSettings.userId, userId));
            }
          } catch (err) {
            if (err instanceof AnthropicAuthError) {
              await db
                .update(userSettings)
                .set({ anthropicKeyInvalid: true })
                .where(eq(userSettings.userId, userId));
            } else {
              console.error("reroll ai guess failed", err);
            }
          }
          await db
            .update(rerollSessions)
            .set({ aiUrls })
            .where(eq(rerollSessions.id, session.id));
        }
      }
    }

    const cycle = buildRerollCycle({
      slug,
      originalUrl,
      links: rows,
      historyUrls,
      aiUrls: aiUrls ?? [],
    });
    const next = cycle[press % cycle.length];
    if (!next) throw new Error("reroll cycle is empty");

    await db.insert(rerollEvents).values({
      sessionId: session.id,
      userId,
      position: press,
      toUrl: next.url,
      source: next.source,
    });
    return c.json({ url: next.url, source: next.source, position: press });
  });

  app.route("/api", api);

  // MCP endpoint: pass-through PAT auth, calls back into this app in-process.
  app.route(
    "/mcp",
    createMcpApp({
      apiFetch: (path, init) => Promise.resolve(app.request(path, init)),
    }),
  );

  // w/foo! → manage the link instead of following it. A bang can never be
  // part of a slug, so this route is unambiguous; the dashboard opens the
  // matching row's edit form (with its delete button) via ?edit=.
  app.get("/w/:cmd{[A-Za-z0-9-_]+!+}", async (c) => {
    const slug = normalizeSlug(c.req.param("cmd").replace(/!+$/, ""));
    const userId = await getSessionUserId(c);
    if (!userId) {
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

  async function redirectHandler(c: Context<Env>) {
    const rawSlug = c.req.param("slug") ?? "";
    const slug = normalizeSlug(rawSlug);
    if (!slug) return c.notFound();

    const requestUrl = new URL(c.req.url);
    const userId = await getSessionUserId(c);
    if (!userId) {
      const { appUrl, apiUrl } = originsFor(c.req.raw.headers);
      const next = `${apiUrl}${requestUrl.pathname}${requestUrl.search}`;
      return c.redirect(
        `${appUrl}/login?next=${encodeURIComponent(next)}`,
        302,
      );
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
      if (match) {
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
      .catch((err) => console.error("hit count update failed", err));

    // Tell the extension which link fired (it shows a toast and feeds the
    // re-roll session the resolved slug). Headers on the 302 cost nothing.
    c.header("X-Warp-Slug", link.slug);
    c.header("X-Warp-Match", matchKind);
    return c.redirect(target, 302);
  }

  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: "internal error" }, 500);
  });

  return app;
}
