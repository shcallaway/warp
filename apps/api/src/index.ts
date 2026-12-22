import { buildApp } from "./app";
import { config } from "./config";

const app = buildApp();

const server = Bun.serve({
  hostname: config.HOST,
  port: config.PORT,
  fetch: app.fetch,
});

console.log(`warp api listening on ${server.url.href}`);
