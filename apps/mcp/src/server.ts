import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { type OpContext, operations } from "./catalog";

export interface ServerOptions {
  /** Fetch against the warp API (in-process app.request when mounted, network fetch on stdio). */
  apiFetch: (path: string, init?: RequestInit) => Promise<Response>;
  token: string;
}

const errorBodySchema = z.object({ error: z.string().optional() });

function opSummary(query?: string) {
  const q = query?.toLowerCase();
  return operations
    .filter(
      (op) =>
        q === undefined ||
        q === "" ||
        op.name.toLowerCase().includes(q) ||
        op.description.toLowerCase().includes(q),
    )
    .map((op) => ({
      operationId: op.name,
      description: op.description,
      inputSchema: z.toJSONSchema(op.schema),
    }));
}

export function createServer(opts: ServerOptions): McpServer {
  const server = new McpServer({ name: "warp", version: "1.0.0" });

  const ctx: OpContext = {
    call: async (path, init) => {
      const res = await opts.apiFetch(path, {
        ...init,
        headers: {
          ...(init?.body !== undefined && init.body !== null
            ? { "Content-Type": "application/json" }
            : {}),
          Authorization: `Bearer ${opts.token}`,
        },
      });
      const body: unknown = await res.json().catch(() => ({}));
      if (!res.ok) {
        const failure = errorBodySchema.safeParse(body);
        throw new Error(
          (failure.success ? failure.data.error : undefined) ??
            `warp api returned ${res.status}`,
        );
      }
      return body;
    },
  };

  server.registerTool(
    "search",
    {
      description:
        "Find available warp go-link operations. Returns operationIds with descriptions and input schemas for use with execute.",
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe("Optional keyword to filter operations; omit to list all"),
      },
    },
    ({ query }) => ({
      content: [
        { type: "text", text: JSON.stringify(opSummary(query), null, 2) },
      ],
    }),
  );

  server.registerTool(
    "execute",
    {
      description:
        "Execute a warp operation by operationId with an input object matching its schema (discover both via search).",
      inputSchema: {
        operationId: z.string().describe("Operation to run, e.g. create_link"),
        input: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("Arguments matching the operation's inputSchema"),
      },
    },
    async ({ operationId, input }) => {
      const op = operations.find((o) => o.name === operationId);
      if (!op) {
        return {
          content: [
            {
              type: "text",
              text: `Unknown operationId "${operationId}". Known: ${operations.map((o) => o.name).join(", ")}`,
            },
          ],
          isError: true,
        };
      }
      const parsed = op.schema.strict().safeParse(input ?? {});
      if (!parsed.success) {
        const issues = parsed.error.issues
          .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
          .join("; ");
        return {
          content: [{ type: "text", text: `Invalid input — ${issues}` }],
          isError: true,
        };
      }
      try {
        const result = await op.run(parsed.data, ctx);
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        };
      } catch (err) {
        return {
          content: [
            {
              type: "text",
              text: err instanceof Error ? err.message : "operation failed",
            },
          ],
          isError: true,
        };
      }
    },
  );

  return server;
}
