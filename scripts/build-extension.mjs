import { cp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * @param {string} name
 * @param {string} fallback
 * @returns {string}
 */
function envOr(name, fallback) {
  const value = process.env[name];
  return value !== undefined && value !== "" ? value : fallback;
}

/**
 * @param {string} value
 * @returns {string}
 */
function origin(value) {
  const url = new URL(value);
  if (
    !/^https?:$/.test(url.protocol) ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== "" ||
    ["w", "go"].includes(url.hostname)
  ) {
    throw new Error(
      "Extension defaults must be HTTP(S) origins, not URLs with paths or credentials.",
    );
  }
  return url.origin;
}

const server = origin(
  envOr("WARP_EXTENSION_SERVER_URL", "http://localhost:5173"),
);
const api = origin(envOr("WARP_EXTENSION_API_URL", server));
const root = join(import.meta.dir, "..", "extension");
const out = join(root, "dist");
await mkdir(out, { recursive: true });
for (const name of [
  "manifest.json",
  "icons",
  "background.js",
  "autolinks.js",
  "toast.js",
  "bridge.js",
  "config.js",
  "options.html",
  "options.js",
  "popup.html",
  "popup.js",
  "style.css",
]) {
  await cp(join(root, name), join(out, name), { recursive: true });
}
await writeFile(
  join(out, "defaults.js"),
  `export const defaults = ${JSON.stringify({ server, api })};\n`,
);
console.log("Chrome extension built in extension/dist");
