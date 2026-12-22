import {
  apiFetch,
  errorMessage,
  getConfig,
  handle,
  ignoreFailure,
} from "./config.js";

const $ = (id) => document.getElementById(id);
const config = await getConfig();
const status = $("status");
let links = [];
const scope = $("scope");
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const open = (url) => chrome.tabs.create({ url });
const action = (id, fn) =>
  $(id).addEventListener(
    "click",
    handle(async () => {
      $(id).disabled = true;
      try {
        await fn();
      } catch (error) {
        status.textContent = error.message;
      } finally {
        $(id).disabled = false;
      }
    }),
  );

/** @param {unknown} error */
function showError(error) {
  status.textContent = errorMessage(error);
}

function render() {
  const q = $("query").value.trim().toLowerCase();
  const visible = links.filter(
    (link) =>
      (scope.value === "all" || (link.org?.id ?? "personal") === scope.value) &&
      [link.slug, link.url, link.description, link.org?.name].some((value) =>
        value?.toLowerCase().includes(q),
      ),
  );
  $("empty").textContent = visible.length ? "" : "No links match.";
  $("links").replaceChildren(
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
        link.lastUsedAt ? date.format(new Date(link.lastUsedAt)) : "Never used",
      ]
        .filter(Boolean)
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
            status.textContent = error.message;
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
    const { apiToken } = await chrome.storage.local.get("apiToken");
    $("forget").hidden = apiToken?.origin !== config.api;
    $("token-form").hidden = result.status !== 401;
    $("search").hidden = !result.ok;
    if (result.status === 401) {
      status.textContent = "";
      return;
    }
    if (!result.ok) throw new Error(`Could not load links (${result.status}).`);
    ({ links } = await result.json());
    const orgs = new Map(
      links
        .filter((link) => link.org)
        .map((link) => [link.org.id, link.org.name]),
    );
    scope.replaceChildren(
      new Option("All links", "all"),
      new Option("Personal", "personal"),
      ...[...orgs].map(([id, name]) => new Option(name, id)),
    );
    scope.hidden = orgs.size === 0;
    status.textContent = "";
    render();
  } catch (error) {
    status.textContent = error.message;
  }
}

$("query").addEventListener("input", render);
scope.addEventListener("change", render);
action("options", () => chrome.runtime.openOptionsPage());
action("dashboard", () => open(config.server));
action("new", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = new URL("/new", config.server);
  if (/^https?:\/\//.test(tab?.url ?? "")) url.searchParams.set("url", tab.url);
  await open(url.href);
});
action("forget", async () => {
  await chrome.storage.local.remove("apiToken");
  await load();
});
action("reroll", async () => {
  const result = await chrome.runtime.sendMessage({
    type: "reroll-active-tab",
  });
  if (result?.error) throw new Error(result.error);
});
action("scan", async () => {
  const result = await chrome.runtime.sendMessage({
    type: "auto-links-check",
    force: true,
  });
  if (result?.error) throw new Error(result.error);
  $("scan-status").textContent = result.skipped
    ? {
        "history-permission": "Allow browsing history in options first.",
        "settings-unavailable": "Sign in to Warp first.",
        "server-permission": "Connect your server in options first.",
        disabled:
          "Enable auto-links and add an Anthropic key in the dashboard first.",
      }[result.skipped]
    : `Scan complete. ${result.created} links created.`;
  if (result.created) await load();
});
$("token-form").addEventListener(
  "submit",
  handle(async (event) => {
    event.preventDefault();
    const input = $("token");
    if (!input.value.trim().startsWith("warp_")) {
      status.textContent = "Warp tokens start with warp_.";
      return;
    }
    await chrome.storage.local.set({
      apiToken: { origin: config.api, value: input.value.trim() },
    });
    input.value = "";
    await load();
    if (!$("token-form").hidden)
      status.textContent = "Warp did not accept that token.";
  }),
);

if (!config.connected)
  status.textContent = "Connect your Warp server in options.";
else {
  for (const id of ["new", "dashboard", "scan"]) $(id).hidden = false;
  void chrome.action.setBadgeText({ text: "" }).catch(ignoreFailure);
  void chrome.runtime
    .sendMessage({ type: "auto-links-check" })
    .catch(ignoreFailure);
  void load();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const key = `reroll:${tab?.id}`;
  const { [key]: last } = await chrome.storage.session.get(key);
  if (last?.api === config.api && Date.now() - last.createdAt < 600000) {
    const commands = await chrome.commands.getAll();
    const shortcut = commands.find((cmd) => cmd.name === "reroll")?.shortcut;
    $("last-label").textContent =
      `Last warp: w/${last.slug}${shortcut ? ` · ${shortcut}` : ""}`;
    $("last-warp").hidden = false;
  }
}
