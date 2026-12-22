import { updateSettingsSchema } from "@warp/shared";
import { eq } from "drizzle-orm";
import type { Hono } from "hono";

import { db } from "../db/client";
import { userSettings } from "../db/schema";
import { serializeSettings } from "../http";
import type { Env } from "../http";
import { encryptSecret } from "../lib/crypto";
import { validateAnthropicKey } from "../lib/naming";

export function settingsRoutes(api: Hono<Env>) {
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
      (patch.autoLinksEnabled ?? existing?.autoLinksEnabled) === true &&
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
}
