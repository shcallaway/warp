import { createMcpApp } from "@warp/mcp";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";

import { authForRequest } from "./auth";
import { config, oidcEnabled } from "./config";
import { requireAuth } from "./http";
import type { Env } from "./http";
import { autoLinkRoutes } from "./routes/auto-links";
import { linkRoutes } from "./routes/links";
import { redirectRoutes } from "./routes/redirects";
import { rerollRoutes } from "./routes/reroll";
import { settingsRoutes } from "./routes/settings";
import { suggestRoutes } from "./routes/suggest";
import { tokenRoutes } from "./routes/tokens";
import { blockSurface } from "./surface";
import { appOrigins } from "./tailnet";
import { traceRequests } from "./telemetry";

export function buildApp() {
  const app = new Hono<Env>();

  app.use(traceRequests);
  app.use(logger());
  // Block mode (BLOCKED_HOSTS + BLOCKED_PATHS) can keep /mcp on a private
  // network by returning a bare 404 on the public API host. A no-op while
  // both are unset. Registered before every route.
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
  linkRoutes(api);
  suggestRoutes(api);
  tokenRoutes(api);
  settingsRoutes(api);
  autoLinkRoutes(api);
  rerollRoutes(api);

  app.route("/api", api);

  // MCP endpoint: pass-through PAT auth, calls back into this app in-process.
  app.route(
    "/mcp",
    createMcpApp({
      apiFetch: (path, init) => Promise.resolve(app.request(path, init)),
    }),
  );

  redirectRoutes(app);

  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: "internal error" }, 500);
  });

  return app;
}
