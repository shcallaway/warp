import {
  apiFetch,
  byId,
  errorMessage,
  getConfig,
  handle,
  ignoreFailure,
  isRecord,
  readJson,
  readLocal,
  replyError,
  sendMessage,
} from "./config.js";

/**
 * @typedef {{
 *   id: string,
 *   slug: string,
 *   url: string,
 *   description: string | null,
 *   origin: string | null,
 *   hits: number,
 *   lastUsedAt: string | null,
 *   org: { id: string, name: string } | null,
 * }} Link
 */

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function optionalString(value) {
  return typeof value === "string" ? value : null;
}

/**
 * @param {unknown} value
 * @returns {Link | undefined}
 */
function parseLink(value) {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.slug !== "string" ||
    typeof value.url !== "string"
  ) {
    return undefined;
  }
  const org = value.org;
  return {
    id: value.id,
    slug: value.slug,
    url: value.url,
    description: optionalString(value.description),
    origin: optionalString(value.origin),
    hits: typeof value.hits === "number" ? value.hits : 0,
    lastUsedAt: optionalString(value.lastUsedAt),
    org:
      isRecord(org) && typeof org.id === "string" && typeof org.name === "string"
        ? { id: org.id, name: org.name }
        : null,
  };
}

/**
 * @param {unknown} body
 * @returns {Link[]}
 */
function parseLinks(body) {
  const raw = isRecord(body) ? body.links : undefined;
  if (!Array.isArray(raw)) return [];
  /** @type {unknown[]} */
  const items = raw;
  return items.flatMap((item) => parseLink(item) ?? []);
}

/**
 * @param {unknown} value
 * @returns {{ api: string, createdAt: number, slug: string } | undefined}
 */
function parseLastWarp(value) {
  if (
    isRecord(value) &&
    typeof value.api === "string" &&
    typeof value.createdAt === "number" &&
    typeof value.slug === "string"
  ) {
    return { api: value.api, createdAt: value.createdAt, slug: value.slug };
  }
  return undefined;
}

const SCAN_MESSAGES = new Map([
  ["history-permission", "Allow browsing history in options first."],
  ["settings-unavailable", "Sign in to Warp first."],
  ["server-permission", "Connect your server in options first."],
  [
    "disabled",
    "Enable auto-links and add an Anthropic key in the dashboard first.",
  ],
]);

const config = await getConfig();
const status = byId("status", HTMLElement);
/** @type {Link[]} */
let links = [];
const scope = byId("scope", HTMLSelectElement);
const query = byId("query", HTMLInputElement);
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/** @param {string} url */
async function open(url) {
  await chrome.tabs.create({ url });
}

/**
 * @param {string} id
 * @param {() => Promise<void>} fn
 */
function action(id, fn) {
  const button = byId(id, HTMLButtonElement);
  button.addEventListener(
    "click",
    handle(async () => {
      button.disabled = true;
      try {
        await fn();
      } catch (error) {
        showError(error);
      } finally {
        button.disabled = false;
      }
    }),
  );
}

/** @param {unknown} error */
function showError(error) {
  status.textContent = errorMessage(error);
}

function render() {
  const q = query.value.trim().toLowerCase();
  const visible = links.filter(
    (link) =>
      (scope.value === "all" || (link.org?.id ?? "personal") === scope.value) &&
      [link.slug, link.url, link.description, link.org?.name].some(
        (value) => value?.toLowerCase().includes(q) === true,
      ),
  );
  byId("empty", HTMLElement).textContent =
    visible.length > 0 ? "" : "No links match.";
  byId("links", HTMLElement).replaceChildren(
    ...visible.map((link) => {
      const row = document.createElement("li");
      const details = document.createElement("div");
      const anchor = document.createElement("a");
      anchor.href = `${config.api}/w/${encodeURIComponent(link.slug)}`;
      anchor.target = "_blank";
      anchor.rel = "noreferrer";
      anchor.textContent = `w/${link.slug}`;
      const meta = document.createElement("small");
      meta.textContent = [
        link.org?.name,
        link.origin === "auto" ? "Auto" : null,
        `${link.hits} hits`,
        link.lastUsedAt !== null
          ? date.format(new Date(link.lastUsedAt))
          : "Never used",
      ]
        .filter((part) => part !== null && part !== undefined && part !== "")
        .join(" · ");
      const target = document.createElement("small");
      target.textContent = link.url;
      target.title = link.url;
      details.append(anchor, target, meta);
      const edit = document.createElement("button");
      edit.textContent = "Edit";
      edit.className = "secondary";
      edit.setAttribute("aria-label", `Edit w/${link.slug}`);
      edit.addEventListener("click", () => {
        open(`${config.server}/?edit=${encodeURIComponent(link.id)}`).catch(
          showError,
        );
      });
      const remove = document.createElement("button");
      remove.textContent = "Delete";
      remove.className = "secondary";
      remove.setAttribute("aria-label", `Delete w/${link.slug}`);
      remove.addEventListener(
        "click",
        handle(async () => {
          if (remove.textContent === "Delete") {
            remove.textContent = "Confirm";
            remove.setAttribute(
              "aria-label",
              `Confirm deletion of w/${link.slug}`,
            );
            setTimeout(() => {
              remove.textContent = "Delete";
              remove.setAttribute("aria-label", `Delete w/${link.slug}`);
            }, 3000);
            return;
          }
          remove.disabled = true;
          try {
            const result = await apiFetch(
              `/api/links/${encodeURIComponent(link.id)}`,
              { method: "DELETE" },
              config,
            );
            if (!result.ok)
              throw new Error(`Could not delete link (${result.status}).`);
            links = links.filter((item) => item.id !== link.id);
            render();
          } catch (error) {
            showError(error);
          } finally {
            remove.disabled = false;
          }
        }),
      );
      row.append(details, edit, remove);
      return row;
    }),
  );
}

async function load() {
  try {
    const result = await apiFetch("/api/links", {}, config);
    const apiToken = await readLocal("apiToken");
    byId("forget", HTMLElement).hidden =
      !isRecord(apiToken) || apiToken.origin !== config.api;
    byId("token-form", HTMLElement).hidden = result.status !== 401;
    byId("search", HTMLElement).hidden = !result.ok;
    if (result.status === 401) {
      status.textContent = "";
      return;
    }
    if (!result.ok) throw new Error(`Could not load links (${result.status}).`);
    links = parseLinks(await readJson(result));
    /** @type {Map<string, string>} */
    const orgs = new Map();
    for (const link of links) {
      if (link.org !== null) orgs.set(link.org.id, link.org.name);
    }
    scope.replaceChildren(
      new Option("All links", "all"),
      new Option("Personal", "personal"),
      ...[...orgs].map(([id, name]) => new Option(name, id)),
    );
    scope.hidden = orgs.size === 0;
    status.textContent = "";
    render();
  } catch (error) {
    showError(error);
  }
}

query.addEventListener("input", render);
scope.addEventListener("change", render);
action("options", () => chrome.runtime.openOptionsPage());
action("dashboard", () => open(config.server));
action("new", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = new URL("/new", config.server);
  const tabUrl = tab?.url ?? "";
  if (/^https?:\/\//.test(tabUrl)) url.searchParams.set("url", tabUrl);
  await open(url.href);
});
action("forget", async () => {
  await chrome.storage.local.remove("apiToken");
  await load();
});
action("reroll", async () => {
  const error = replyError(await sendMessage({ type: "reroll-active-tab" }));
  if (error !== undefined) throw new Error(error);
});
action("scan", async () => {
  const result = await sendMessage({ type: "auto-links-check", force: true });
  const error = replyError(result);
  if (error !== undefined) throw new Error(error);
  const skipped =
    isRecord(result) && typeof result.skipped === "string"
      ? result.skipped
      : undefined;
  const created =
    isRecord(result) && typeof result.created === "number"
      ? result.created
      : 0;
  byId("scan-status", HTMLElement).textContent =
    skipped !== undefined
      ? (SCAN_MESSAGES.get(skipped) ?? "")
      : `Scan complete. ${created} links created.`;
  if (created > 0) await load();
});
byId("token-form", HTMLFormElement).addEventListener(
  "submit",
  handle(async (event) => {
    event.preventDefault();
    const input = byId("token", HTMLInputElement);
    if (!input.value.trim().startsWith("warp_")) {
      status.textContent = "Warp tokens start with warp_.";
      return;
    }
    await chrome.storage.local.set({
      apiToken: { origin: config.api, value: input.value.trim() },
    });
    input.value = "";
    await load();
    if (byId("token-form", HTMLFormElement).hidden === false)
      status.textContent = "Warp did not accept that token.";
  }),
);

if (!config.connected) {
  status.textContent = "Connect your Warp server in options.";
} else {
  for (const id of ["new", "dashboard", "scan"]) {
    byId(id, HTMLElement).hidden = false;
  }
  chrome.action.setBadgeText({ text: "" }).catch(ignoreFailure);
  sendMessage({ type: "auto-links-check" }).catch(ignoreFailure);
  await load();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const key = `reroll:${String(tab?.id)}`;
  /** @type {Record<string, unknown>} */
  const stored = await chrome.storage.session.get(key);
  const last = parseLastWarp(stored[key]);
  if (last?.api === config.api && Date.now() - last.createdAt < 600000) {
    const commands = await chrome.commands.getAll();
    const shortcut = commands.find((cmd) => cmd.name === "reroll")?.shortcut;
    byId("last-label", HTMLElement).textContent =
      `Last warp: w/${last.slug}${shortcut !== undefined && shortcut !== "" ? ` · ${shortcut}` : ""}`;
    byId("last-warp", HTMLElement).hidden = false;
  }
}
