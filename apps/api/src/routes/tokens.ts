import { MAX_TOKEN_NAME_LENGTH } from "@warp/shared/constants";
import { and, eq } from "drizzle-orm";
import type { Hono } from "hono";
import { z } from "zod";

import { db } from "../db/client";
import { pats } from "../db/schema";
import type { Env } from "../http";
import { generateToken, hashToken } from "../lib/pat";

const tokenBodySchema = z.object({ name: z.string() });

export function tokenRoutes(api: Hono<Env>) {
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
    const body = tokenBodySchema.safeParse(
      await c.req.json().catch(() => ({})),
    );
    const name = body.success ? body.data.name.trim() : "";
    if (name === "" || name.length > MAX_TOKEN_NAME_LENGTH) {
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
}
