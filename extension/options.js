import {
  byId,
  errorMessage,
  getConfig,
  handle,
  origins,
  parseOrigin,
  replyError,
  sendMessage,
} from "./config.js";

const server = byId("server", HTMLInputElement);
const api = byId("api", HTMLInputElement);
const connection = byId("connection-status", HTMLElement);
const status = byId("status", HTMLElement);
const initial = await getConfig();
server.value = initial.server;
api.value = initial.api === initial.server ? "" : initial.api;
connection.textContent = initial.connected
  ? "Connected."
  : "Connect to allow Warp to reach this server.";

byId("connection", HTMLFormElement).addEventListener(
  "submit",
  handle(async (event) => {
    event.preventDefault();
    const button = event.submitter;
    if (!(button instanceof HTMLButtonElement)) return;
    button.disabled = true;
    try {
      const web = parseOrigin(server.value);
      const next = {
        server: web,
        api: api.value.trim() !== "" ? parseOrigin(api.value) : web,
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
      const syncError = replyError(await sendMessage({ type: "sync-config" }));
      if (syncError !== undefined) throw new Error(syncError);
      const unused = origins(previous).filter(
        (origin) => !needed.includes(origin),
      );
      if (unused.length > 0)
        await chrome.permissions.remove({ origins: unused });
      connection.textContent =
        "Connected. Reload any open Warp dashboard tabs.";
    } catch (error) {
      connection.textContent = errorMessage(error);
    } finally {
      button.disabled = false;
    }
  }),
);

/** @type {[string, chrome.permissions.Permissions][]} */
const toggles = [
  ["history", { permissions: ["history"] }],
  ["feedback", { origins: ["<all_urls>"] }],
];
for (const [id, permission] of toggles) {
  const input = byId(id, HTMLInputElement);
  input.checked = await chrome.permissions.contains(permission);
  input.addEventListener(
    "change",
    handle(async () => {
      try {
        if (input.checked) await chrome.permissions.request(permission);
        else await chrome.permissions.remove(permission);
      } catch (error) {
        status.textContent = errorMessage(error);
      } finally {
        input.checked = await chrome.permissions.contains(permission);
        // The all-sites grant can satisfy connection access on its own in Chrome.
        if (!(await getConfig()).connected)
          connection.textContent = "Connect again to restore server access.";
      }
    }),
  );
}
byId("shortcuts", HTMLElement).addEventListener("click", () => {
  chrome.tabs
    .create({ url: "chrome://extensions/shortcuts" })
    .catch(console.error);
});
