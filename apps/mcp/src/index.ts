// Stdio entry point for local MCP clients (e.g. Claude Code/Desktop config).
// Env: WARP_TOKEN (required), WARP_API_URL (defaults to loopback).
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { createServer } from "./server";

const apiUrl = process.env.WARP_API_URL ?? "http://localhost:3001";
const token = process.env.WARP_TOKEN;

if (token === undefined || token === "") {
  console.error(
    "WARP_TOKEN is required — create one under API tokens on your warp instance",
  );
  process.exit(1);
}

const server = createServer({
  apiFetch: (path, init) => fetch(`${apiUrl}${path}`, init),
  token,
});

await server.connect(new StdioServerTransport());
console.error(`warp mcp server on stdio (api: ${apiUrl})`);
