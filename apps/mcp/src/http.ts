import { StreamableHTTPTransport } from "@hono/mcp";
import { Hono } from "hono";

import { createServer } from "./server";

export interface McpAppOptions {
  apiFetch: (path: string, init?: RequestInit) => Promise<Response>;
}

/**
 * Stateless streamable-HTTP MCP endpoint. A fresh server + transport per
 * request; the caller's warp PAT is forwarded to the API on every call.
 */
export function createMcpApp(opts: McpAppOptions): Hono {
  const app = new Hono();

  app.all("/", async (c) => {
    const authz = c.req.header("authorization") ?? "";
    const token = authz.startsWith("Bearer ")
      ? authz.slice("Bearer ".length)
      : "";
    if (!token) {
      return c.json(
        {
          error:
            "missing bearer token — create one under API tokens on your warp instance",
        },
        401,
      );
    }
    const server = createServer({ apiFetch: opts.apiFetch, token });
    const transport = new StreamableHTTPTransport();
    await server.connect(transport);
    return transport.handleRequest(c);
  });

  return app;
}
