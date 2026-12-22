import { autoLinkCandidatesSchema, isPresent } from "@warp/shared";
import { eq } from "drizzle-orm";
import type { Hono } from "hono";

import { db } from "../db/client";
import { autoLinkExclusions, links, userSettings } from "../db/schema";
import { isUniqueViolation, serializeLink } from "../http";
import type { Env } from "../http";
import { decryptSecret } from "../lib/crypto";
import { AnthropicAuthError, nameLinks } from "../lib/naming";

export function autoLinkRoutes(api: Hono<Env>) {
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
    if (
      settings?.autoLinksEnabled !== true ||
      !isPresent(settings.anthropicKeyEncrypted)
    ) {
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
}
