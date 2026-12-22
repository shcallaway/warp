import { rerollRequestSchema, isPresent } from "@warp/shared";
import { and, count, eq, gte, isNotNull, or } from "drizzle-orm";
import type { Hono } from "hono";

import { config } from "../config";
import { db } from "../db/client";
import {
  links,
  member,
  rerollEvents,
  rerollSessions,
  userSettings,
} from "../db/schema";
import type { Env } from "../http";
import { decryptSecret } from "../lib/crypto";
import { guessUrls } from "../lib/guess";
import { AnthropicAuthError } from "../lib/naming";
import { resolvePrefixMatch } from "../lib/prefix";
import { buildRerollCycle } from "../lib/reroll";
import { tailnetApiOrigin, tailnetAppOrigin } from "../tailnet";

export function rerollRoutes(api: Hono<Env>) {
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
        ...(isPresent(tailnetAppOrigin) ? [tailnetAppOrigin] : []),
        ...(isPresent(tailnetApiOrigin) ? [tailnetApiOrigin] : []),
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
    if (aiUrls === null && press >= deterministic.length) {
      aiUrls = [];
      const [settings] = await db
        .select()
        .from(userSettings)
        .where(eq(userSettings.userId, userId));
      if (isPresent(settings?.anthropicKeyEncrypted)) {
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
}
