// Service worker: dashboard bridge, omnibox, redirect toasts and re-roll.
// The auto-links miner lives in autolinks.js, the page toast in toast.js.

import { aliases, normalizeUrl, runOnce } from "./autolinks.js";
import {
  apiFetch,
  getConfig,
  ignoreFailure,
  pattern,
  respondWithError,
} from "./config.js";
import {
  flashBadge,
  showMissToast,
  showToast,
  showWarpToast,
} from "./toast.js";

let configuring = Promise.resolve();
function syncConfig() {
  configuring = configuring.catch(ignoreFailure).then(async () => {
    const { server, api, connected } = await getConfig();
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [1],
      addRules: connected
        ? [
            {
              id: 1,
              action: {
                type: "redirect",
                redirect: { regexSubstitution: `${api}/w/\\1` },
              },
              condition: {
                regexFilter: "^https?://(?:w|go)/(.*)$",
                resourceTypes: ["main_frame"],
              },
            },
          ]
        : [],
    });
    const scripts = await chrome.scripting.getRegisteredContentScripts({
      ids: ["warp-dashboard"],
    });
    if (scripts.length)
      await chrome.scripting.unregisterContentScripts({
        ids: ["warp-dashboard"],
      });
    if (connected)
      await chrome.scripting.registerContentScripts([
        {
          id: "warp-dashboard",
          matches: [pattern(server)],
          js: ["bridge.js"],
          runAt: "document_start",
        },
      ]);
  });
  return configuring;
}
const sync = () => void syncConfig().catch(console.error);
chrome.runtime.onStartup.addListener(sync);
chrome.permissions.onRemoved.addListener(sync);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.connection) sync();
});

chrome.runtime.onInstalled.addListener((details) => {
  void chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  sync();
  chrome.alarms
    .create("auto-links", { periodInMinutes: 1440, delayInMinutes: 1 })
    .catch(console.error);
  if (details.reason === "install")
    chrome.runtime.openOptionsPage().catch(ignoreFailure);
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "auto-links") void runOnce().catch(ignoreFailure);
});
// The popup pings on open so enabling the feature takes effect without
// waiting for tomorrow's alarm.
chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (
    ![
      "auto-links-check",
      "extension-status",
      "open-extension-options",
      "reroll-active-tab",
      "sync-config",
    ].includes(msg?.type)
  )
    return false;
  void (async () => {
    const internal = sender.url?.startsWith(chrome.runtime.getURL("/"));
    const { server, connected } = await getConfig();
    if (
      !internal &&
      (!connected || sender.origin !== server || sender.frameId !== 0)
    ) {
      throw new Error("This page is not the configured Warp dashboard.");
    }
    switch (msg.type) {
      case "auto-links-check":
        return runOnce(Boolean(msg.force));
      case "extension-status":
        return extensionStatus();
      case "open-extension-options":
        await chrome.runtime.openOptionsPage();
        return { ok: true };
      case "sync-config":
        if (!internal)
          throw new Error("Open extension options to change the connection.");
        await syncConfig();
        return { ok: true };
      case "reroll-active-tab": {
        if (!internal) throw new Error("Open the extension popup to re-roll.");
        const [tab] = await chrome.tabs.query({
          active: true,
          currentWindow: true,
        });
        await reroll(tab);
        return { ok: true };
      }
      default:
        return undefined;
    }
  })().then(respond, respondWithError(respond));
  return true;
});

async function extensionStatus() {
  const [historyPermission, pageFeedbackPermission, stored] = await Promise.all(
    [
      chrome.permissions.contains({ permissions: ["history"] }),
      chrome.permissions.contains({ origins: ["<all_urls>"] }),
      chrome.storage.local.get("autoLinksLastResult"),
    ],
  );
  const result = stored.autoLinksLastResult ?? {};
  return {
    installed: true,
    historyPermission,
    pageFeedbackPermission,
    lastCheckAt: result.checkedAt ?? null,
    lastCreated: result.created ?? 0,
  };
}

// ---------------------------------------------------------------------------
// Omnibox autocomplete. Type the `w` keyword + Space in the address bar, then
// start typing a slug to get live suggestions (same closestSlugs ranking as
// the /new page, via /api/suggest). Enter routes through /w/<slug>, so all
// server logic — exact match, prefix completion, typo auto-redirect, and the
// /new fallback — is reused. The bare `w/<slug>` flow (no space) is untouched;
// Chrome only enters keyword mode after the keyword + space.
// ---------------------------------------------------------------------------

chrome.omnibox
  .setDefaultSuggestion({
    description: "Warp to a saved link — start typing a slug",
  })
  .catch(console.error);

function escapeXml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

let suggestTimer = null;
let suggestAbort = null;

chrome.omnibox.onInputChanged.addListener((text, suggest) => {
  const slug = text.trim();
  if (suggestTimer) clearTimeout(suggestTimer);
  if (suggestAbort) suggestAbort.abort();
  if (!slug) {
    suggest([]);
    return;
  }
  suggestTimer = setTimeout(async () => {
    const controller = new AbortController();
    suggestAbort = controller;
    try {
      const res = await apiFetch(
        `/api/suggest?slug=${encodeURIComponent(slug)}`,
        { signal: controller.signal },
      );
      if (!res.ok) {
        suggest([]);
        return;
      }
      const { suggestions } = await res.json();
      suggest(
        (suggestions ?? []).map((s) => ({
          content: s.slug,
          description: `<match>w/${escapeXml(s.slug)}</match>${s.org?.name ? ` <dim>[${escapeXml(s.org.name)}]</dim>` : ""} <dim>${escapeXml(s.url)}</dim>`,
        })),
      );
    } catch {
      // Aborted (newer keystroke) or offline — just drop this round.
    }
  }, 120);
});

chrome.omnibox.onInputEntered.addListener((text, disposition) => {
  enterSlug(text, disposition).catch(console.error);
});

async function enterSlug(text, disposition) {
  const slug = text.trim();
  if (!slug) return;
  const { api, connected } = await getConfig();
  if (!connected) {
    await chrome.runtime.openOptionsPage();
    return;
  }
  const url = `${api}/w/${encodeURIComponent(slug)}`;
  if (disposition === "newForegroundTab") {
    chrome.tabs.create({ url }).catch(ignoreFailure);
  } else if (disposition === "newBackgroundTab") {
    chrome.tabs.create({ url, active: false }).catch(ignoreFailure);
  } else {
    chrome.tabs.update({ url }).catch(ignoreFailure);
  }
}

// ---------------------------------------------------------------------------
// Re-roll (docs/reroll.md). webNavigation watches warps land (slug parsed on
// the way in, final URL on commit); the session lives in chrome.storage.session
// keyed by tab. The hotkey mines history locally for the slug, POSTs
// /api/reroll, and navigates to the server's next guess. Every step gets a
// toast: "re-rolling…" on press, the source/position on the landed page,
// and "nothing to re-roll" / "re-roll failed" otherwise (badge fallback on
// uninjectable pages).
// ---------------------------------------------------------------------------

const REROLL_TTL_MS = 10 * 60 * 1000;
const PENDING_TTL_MS = 30 * 1000;
// Commits within this window of a re-roll are ours (the offered URL may
// itself redirect, so URL equality is too strict).
const EXPECTED_NAV_MS = 15 * 1000;
const HISTORY_LOOKBACK_MS = 90 * 24 * 3600 * 1000;
const HISTORY_CANDIDATES = 10;

function slugSegment(url, parts, { api, server }) {
  if (aliases.has(url.hostname)) return parts[1];
  if (url.origin !== api) return null;
  if (parts[1] === "w") return parts[2];
  const reserved = ["api", "auth", "mcp", "health"].includes(parts[1]);
  return api !== server && !reserved ? parts[1] : null;
}

function parseWarpSlug(raw, { api, server }) {
  const url = new URL(raw);
  if (!/^https?:$/.test(url.protocol)) return null;
  const parts = url.pathname.split("/");
  const seg = slugSegment(url, parts, { api, server });
  return /^[a-z0-9][a-z0-9_-]*$/i.test(seg ?? "") ? seg.toLowerCase() : null;
}

// The SPA's miss page: a warp that matched nothing 302s to /new?slug=<typed>.
// The slug param distinguishes it from a user opening /new by hand.
function isMissPage(raw) {
  try {
    const url = new URL(raw);
    return url.pathname === "/new" && url.searchParams.has("slug");
  } catch {
    return false;
  }
}

const pendingWrites = new Map();
chrome.webNavigation.onBeforeNavigate.addListener(
  (details) => {
    if (details.frameId !== 0 || details.tabId < 0) return;
    const { tabId, url } = details;
    const work = (async () => {
      const config = await getConfig();
      if (!config.connected) return;
      const slug = parseWarpSlug(url, config);
      if (slug)
        await chrome.storage.session.set({
          [`pending:${tabId}`]: { slug, at: Date.now(), api: config.api },
        });
    })().catch(console.error);
    pendingWrites.set(tabId, work);
    void work.finally(() => {
      if (pendingWrites.get(tabId) === work) pendingWrites.delete(tabId);
    });
  },
  { url: [{ schemes: ["http", "https"] }] },
);

// Which link actually fired, read off the redirect's X-Warp-* headers
// (observational webRequest — never blocking). Written synchronously in the
// listener so it's always there by the time onCommitted runs; in-memory is
// fine because both events fire within one navigation. The resolved slug can
// differ from the typed one (prefix completion, typo correction) — the toast
// shows both, and the re-roll session uses the resolved slug so its shadow/
// neighbor tiers work on the link that really matched.
const lastResolved = new Map(); // tabId -> { slug, match }

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0) return;
    const get = (name) =>
      (details.responseHeaders ?? []).find((h) => h.name.toLowerCase() === name)
        ?.value ?? null;
    const slug = get("x-warp-slug");
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(slug ?? "")) return;
    lastResolved.set(details.tabId, {
      slug,
      origin: new URL(details.url).origin,
      at: Date.now(),
      match: get("x-warp-match") ?? "exact",
    });
  },
  { urls: ["http://*/*", "https://*/*"], types: ["main_frame"] },
  ["responseHeaders"],
);

async function handleNavigationCommitted(details) {
  if (details.frameId !== 0 || details.tabId < 0) return;
  await pendingWrites.get(details.tabId);
  const { api, server } = await getConfig();
  const pendKey = `pending:${details.tabId}`;
  const sessKey = `reroll:${details.tabId}`;
  const store = await chrome.storage.session.get([pendKey, sessKey]);

  const pending = store[pendKey];
  if (
    pending &&
    pending.api === api &&
    Date.now() - pending.at < PENDING_TTL_MS
  ) {
    await chrome.storage.session.remove(pendKey);
    const resolved = lastResolved.get(details.tabId);
    lastResolved.delete(details.tabId);
    let landing;
    try {
      landing = new URL(details.url);
    } catch {
      landing = null;
    }
    // Landed on the SPA (login, ?edit=) or never left warp — no session.
    // Exception: a miss (the SPA's /new page) seeds a session anyway, so the
    // hotkey cycles the did-you-mean candidates: the server's shadow tier is
    // empty by definition (no exact match exists), leaving neighbor → history
    // → AI, with the wrap landing back on this miss page.
    const missed = landing?.origin === server && isMissPage(details.url);
    if (
      !missed &&
      (!landing ||
        landing.origin === server ||
        landing.origin === api ||
        aliases.has(landing.hostname))
    ) {
      await chrome.storage.session.remove(sessKey);
      return;
    }
    const slug =
      resolved?.origin === api && Date.now() - resolved.at < PENDING_TTL_MS
        ? resolved.slug
        : pending.slug;
    await chrome.storage.session.set({
      [sessKey]: {
        api,
        sessionId: crypto.randomUUID(),
        slug,
        originalUrl: details.url,
        createdAt: Date.now(),
        expectedAt: 0,
      },
    });
    if (missed) void showMissToast(details.tabId, slug);
    else void showWarpToast(details.tabId, slug, pending.slug);
    return;
  }

  const sess = store[sessKey];
  if (!sess || sess.api !== api) return;
  if (sess.expectedAt && Date.now() - sess.expectedAt < EXPECTED_NAV_MS) {
    // Our own re-roll navigation (or a redirect it triggered) — keep going.
    // First commit after a press shows the result toast; lastResult is
    // cleared so follow-up redirects within the window don't repeat it.
    if (sess.lastResult) {
      const { source, position } = sess.lastResult;
      sess.lastResult = null;
      await chrome.storage.session.set({ [sessKey]: sess });
      const label = REROLL_SOURCE_LABELS[source] ?? source;
      if (
        !(await showToast(
          details.tabId,
          label,
          `w/${sess.slug} · re-roll ${position} · `,
        ))
      ) {
        flashBadge(details.tabId, String(position));
      }
    }
    return;
  }
  // The user went somewhere on their own: the re-roll session is over.
  await chrome.storage.session.remove(sessKey);
}

chrome.webNavigation.onCommitted.addListener((details) => {
  void handleNavigationCommitted(details).catch(ignoreFailure);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session
    .remove([`pending:${tabId}`, `reroll:${tabId}`])
    .catch(ignoreFailure);
});

// Local history shortlist for the slug: same normalization/junk rules as the
// auto-links miner, top N by visits then recency. Raw history stays local;
// only this shortlist rides the re-roll request, and only URLs the user is
// actually navigated to are ever persisted server-side.
async function slugHistoryCandidates(slug, originalUrl, config) {
  let items = [];
  try {
    items = await chrome.history.search({
      text: slug,
      startTime: Date.now() - HISTORY_LOOKBACK_MS,
      maxResults: 200,
    });
  } catch {
    return [];
  }
  const byUrl = new Map();
  for (const item of items) {
    const url = normalizeUrl(item.url ?? "", config);
    if (!url || url === originalUrl) continue;
    const prev = byUrl.get(url) ?? {
      url,
      title: "",
      visitCount: 0,
      lastVisit: 0,
    };
    prev.visitCount = Math.max(prev.visitCount, item.visitCount ?? 0);
    if ((item.lastVisitTime ?? 0) >= prev.lastVisit) {
      prev.lastVisit = item.lastVisitTime ?? 0;
      prev.title = (item.title ?? prev.title).slice(0, 300);
    }
    byUrl.set(url, prev);
  }
  return [...byUrl.values()]
    .toSorted(
      (a, b) => b.visitCount - a.visitCount || b.lastVisit - a.lastVisit,
    )
    .slice(0, HISTORY_CANDIDATES)
    .map(({ url, title, visitCount }) => ({ url, title, visitCount }));
}

const rerollInFlight = new Set();

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === "reroll") void reroll(tab).catch(ignoreFailure);
});

// Human labels for reroll_events sources, shown in the result toast.
const REROLL_SOURCE_LABELS = {
  original: "back to the original",
  shadow: "shadowed link",
  neighbor: "similar slug",
  history: "from your history",
  ai: "AI guess",
};

async function reroll(tab) {
  const tabId = tab?.id;
  if (typeof tabId !== "number" || tabId < 0 || rerollInFlight.has(tabId))
    return;
  const config = await getConfig();
  const sessKey = `reroll:${tabId}`;
  const { [sessKey]: sess } = await chrome.storage.session.get(sessKey);
  if (
    !sess ||
    sess.api !== config.api ||
    Date.now() - sess.createdAt > REROLL_TTL_MS
  ) {
    if (sess) await chrome.storage.session.remove(sessKey);
    if (!(await showToast(tabId, "nothing to re-roll", null, { ttl: 1800 }))) {
      flashBadge(tabId, "?");
    }
    return;
  }
  rerollInFlight.add(tabId);
  try {
    // Immediate acknowledgement — this pill lives until the navigation wipes
    // it (success), it's replaced by the failure pill, or the long TTL covers
    // the slow AI-tier press.
    void showToast(tabId, "re-rolling…", `w/${sess.slug} · `, {
      pulse: true,
      ttl: 10000,
    });
    const historyCandidates = await slugHistoryCandidates(
      sess.slug,
      sess.originalUrl,
      config,
    );
    const res = await apiFetch(
      "/api/reroll",
      {
        method: "POST",
        body: JSON.stringify({
          sessionId: sess.sessionId,
          slug: sess.slug,
          originalUrl: sess.originalUrl,
          historyCandidates,
        }),
      },
      config,
    );
    if (!res.ok) {
      if (!(await showToast(tabId, "re-roll failed", null)))
        flashBadge(tabId, "!");
      return;
    }
    const { url, source, position } = await res.json();
    // The result toast renders on the landed page, once the navigation
    // commits (see onCommitted).
    sess.lastResult = { source, position };
    sess.expectedAt = Date.now();
    await chrome.storage.session.set({ [sessKey]: sess });
    await chrome.tabs.update(tabId, { url });
  } catch {
    if (!(await showToast(tabId, "re-roll failed", null)))
      flashBadge(tabId, "!");
  } finally {
    rerollInFlight.delete(tabId);
  }
}
