// Serve the built SPA with a health endpoint and immutable hashed assets.
import { join, normalize, sep } from "node:path";

const root = join(import.meta.dir, "..", process.env.DIST_DIR ?? "dist");
const port = Number(process.env.PORT ?? 8080);
const apiProxy = process.env.LOCAL_API_PROXY;
if (
  apiProxy !== undefined &&
  apiProxy !== "" &&
  apiProxy !== "http://127.0.0.1:3001"
) {
  throw new Error("LOCAL_API_PROXY must point to the Compose loopback API");
}

const securityHeaders = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "x-frame-options": "DENY",
};

async function serveFile(path: string, headers: Record<string, string>) {
  const file = Bun.file(path);
  if (!(await file.exists())) return null;
  return new Response(file, { headers: { ...securityHeaders, ...headers } });
}

Bun.serve({
  hostname: process.env.HOST ?? "127.0.0.1",
  port,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/healthz") return new Response("ok");
    // Compose puts both services on one browser origin. Preserve redirects and
    // Set-Cookie headers; following redirects here would drop the browser flow.
    if (
      apiProxy !== undefined &&
      apiProxy !== "" &&
      /^\/(api|auth|mcp|w|health)(\/|$)/.test(url.pathname)
    ) {
      const upstream = new URL(apiProxy);
      upstream.pathname = url.pathname;
      upstream.search = url.search;
      return fetch(new Request(upstream.href, request), { redirect: "manual" });
    }
    if (request.method !== "GET" && request.method !== "HEAD")
      return new Response("method not allowed", { status: 405 });
    const requested = normalize(decodeURIComponent(url.pathname)).replace(
      /^(\.\.[/\\])+/,
      "",
    );
    const filePath = join(root, requested);
    if (filePath !== root && !filePath.startsWith(root + sep))
      return new Response("not found", { status: 404 });
    const hashed = [`${sep}assets${sep}`, "/assets/"].some((prefix) =>
      requested.startsWith(prefix),
    );
    if (requested !== "/" && requested !== sep) {
      const asset = await serveFile(filePath, {
        "cache-control": hashed
          ? "public, max-age=31536000, immutable"
          : "no-cache",
      });
      if (asset !== null) return asset;
      // A missing file with an extension is a real 404, not a client-side route.
      if (/\.[a-z0-9]+$/i.test(requested))
        return new Response("not found", { status: 404 });
    }
    return (
      (await serveFile(join(root, "index.html"), {
        "cache-control": "no-cache",
      })) ?? new Response("not built", { status: 503 })
    );
  },
});
console.log(`web listening on :${port}, serving ${root}`);
