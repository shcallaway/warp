import { getConfig, handle, origins, parseOrigin } from "./config.js";

const $ = (id) => document.getElementById(id);
const server = $("server");
const api = $("api");
const connection = $("connection-status");
const initial = await getConfig();
server.value = initial.server;
api.value = initial.api === initial.server ? "" : initial.api;
connection.textContent = initial.connected
  ? "Connected."
  : "Connect to allow Warp to reach this server.";

$("connection").addEventListener(
  "submit",
  handle(async (event) => {
    event.preventDefault();
    const button = event.submitter;
    button.disabled = true;
    try {
      const web = parseOrigin(server.value);
      const next = {
        server: web,
        api: api.value.trim() ? parseOrigin(api.value) : web,
      };
      const needed = origins(next);
      if (!(await chrome.permissions.request({ origins: needed }))) {
        connection.textContent =
          "Access was not granted. The previous connection, if any, is unchanged.";
        return;
      }
      const previous = await getConfig();
      if (
        previous.api !== next.api ||
        previous.server !== next.server ||
        !previous.connected
      ) {
        await chrome.storage.local.remove([
          "pat",
          "autoLinksLastAttempt",
          "autoLinksLastResult",
        ]);
        if (previous.api !== next.api)
          await chrome.storage.local.remove("apiToken");
      }
      await chrome.storage.local.set({ connection: next });
      const result = await chrome.runtime.sendMessage({ type: "sync-config" });
      if (result?.error) throw new Error(result.error);
      const unused = origins(previous).filter(
        (origin) => !needed.includes(origin),
      );
      if (unused.length) await chrome.permissions.remove({ origins: unused });
      connection.textContent =
        "Connected. Reload any open Warp dashboard tabs.";
    } catch (error) {
      connection.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }),
);

for (const [id, permission] of [
  ["history", { permissions: ["history"] }],
  ["feedback", { origins: ["<all_urls>"] }],
]) {
  const input = $(id);
  input.checked = await chrome.permissions.contains(permission);
  input.addEventListener(
    "change",
    handle(async () => {
      try {
        if (input.checked) await chrome.permissions.request(permission);
        else await chrome.permissions.remove(permission);
      } catch (error) {
        $("status").textContent = error.message;
      } finally {
        input.checked = await chrome.permissions.contains(permission);
        // The all-sites grant can satisfy connection access on its own in Chrome.
        if (!(await getConfig()).connected)
          connection.textContent = "Connect again to restore server access.";
      }
    }),
  );
}
$("shortcuts").addEventListener("click", () => {
  chrome.tabs
    .create({ url: "chrome://extensions/shortcuts" })
    .catch(console.error);
});
