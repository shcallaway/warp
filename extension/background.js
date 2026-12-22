// Service worker: dashboard bridge, omnibox, redirect toasts and re-roll.
// The auto-links miner lives in autolinks.js, the page toast in toast.js.

import { aliases, normalizeUrl, runOnce } from "./autolinks.js";
import {
  apiFetch,
  getConfig,
  ignoreFailure,
  isRecord,
  pattern,
  readJson,
  readLocal,
  respondWithError,
} from "./config.js";
import {
  flashBadge,
  showMissToast,
  showToast,
  showWarpToast,
} from "./toast.js";

/**
 * @typedef {{
 *   api: string,
 *   sessionId: string,
 *   slug: string,
 *   originalUrl: string,
 *   createdAt: number,
 *   expectedAt: number,
 *   lastResult: { source: string, position: number } | null,
 * }} RerollSession
 * @typedef {{ slug: string, at: number, api: string }} PendingWarp
 * @typedef {{ api: string, server: string }} Origins
 */

/**
 * @param {unknown} value
 * @returns {PendingWarp | undefined}
 */
function parsePending(value) {
  if (
    isRecord(value) &&
    typeof value.slug === "string" &&
    typeof value.at === "number" &&
    typeof value.api === "string"
  ) {
    return { slug: value.slug, at: value.at, api: value.api };
  }
  return undefined;
}

/**
 * @param {unknown} value
 * @returns {RerollSession | undefined}
 */
function parseSession(value) {
  if (
    !isRecord(value) ||
    typeof value.api !== "string" ||
    typeof value.sessionId !== "string" ||
    typeof value.slug !== "string" ||
    typeof value.originalUrl !== "string" ||
    typeof value.createdAt !== "number"
  ) {
    return undefined;
  }
  const last = value.lastResult;
  return {
    api: value.api,
    sessionId: value.sessionId,
    slug: value.slug,
    originalUrl: value.originalUrl,
    createdAt: value.createdAt,
    expectedAt: typeof value.expectedAt === "number" ? value.expectedAt : 0,
    lastResult:
      isRecord(last) &&
      typeof last.source === "string" &&
      typeof last.position === "number"
        ? { source: last.source, position: last.position }
        : null,
  };
}

/**
 * Reads session-storage keys; values are unchecked until parsed.
 * @param {string | string[]} keys
 * @returns {Promise<Record<string, unknown>>}
 */
async function readSession(keys) {
  /** @type {Record<string, unknown>} */
  const stored = await chrome.storage.session.get(keys);
  return stored;
}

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
    if (scripts.length > 0)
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
function sync() {
  syncConfig().catch(console.error);
}
chrome.runtime.onStartup.addListener(sync);
chrome.permissions.onRemoved.addListener(sync);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.connection !== undefined) sync();
});

chrome.runtime.onInstalled.addListener((details) => {
  chrome.storage.local
    .setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })
    .catch(console.error);
  sync();
  chrome.alarms
    .create("auto-links", { periodInMinutes: 1440, delayInMinutes: 1 })
    .catch(console.error);
  if (details.reason === "install")
    chrome.runtime.openOptionsPage().catch(ignoreFailure);
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "auto-links") runOnce().catch(ignoreFailure);
});

const MESSAGE_TYPES = new Set([
  "auto-links-check",
  "extension-status",
  "open-extension-options",
  "reroll-active-tab",
  "sync-config",
]);

/**
 * @param {string} type
 * @param {boolean} force
 * @param {chrome.runtime.MessageSender} sender
 * @returns {Promise<unknown>}
 */
async function handleMessage(type, force, sender) {
  const internal = sender.url?.startsWith(chrome.runtime.getURL("/")) === true;
  const { server, connected } = await getConfig();
  if (
    !internal &&
    (!connected || sender.origin !== server || sender.frameId !== 0)
  ) {
    throw new Error("This page is not the configured Warp dashboard.");
  }
  switch (type) {
    case "auto-links-check":
      return runOnce(force);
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
}

// The popup pings on open so enabling the feature takes effect without
// waiting for tomorrow's alarm.
chrome.runtime.onMessage.addListener(
  (/** @type {unknown} */ msg, sender, respond) => {
    const type = isRecord(msg) ? msg.type : undefined;
    if (typeof type !== "string" || !MESSAGE_TYPES.has(type)) return false;
    const force = isRecord(msg) && msg.force === true;
    handleMessage(type, force, sender).then(
      respond,
      respondWithError(respond),
    );
    return true;
  },
);

async function extensionStatus() {
  const [historyPermission, pageFeedbackPermission, stored] = await Promise.all(
    [
      chrome.permissions.contains({ permissions: ["history"] }),
      chrome.permissions.contains({ origins: ["<all_urls>"] }),
      readLocal("autoLinksLastResult"),
    ],
  );
  const result = isRecord(stored) ? stored : {};
  return {
    installed: true,
    historyPermission,
    pageFeedbackPermission,
    lastCheckAt: typeof result.checkedAt === "number" ? result.checkedAt : null,
    lastCreated: typeof result.created === "number" ? result.created : 0,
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

/** @param {string} s */
function escapeXml(s) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * @param {unknown} body
 * @returns {chrome.omnibox.SuggestResult[]}
 */
function parseSuggestions(body) {
  const raw = isRecord(body) ? body.suggestions : undefined;
  if (!Array.isArray(raw)) return [];
  /** @type {unknown[]} */
  const items = raw;
  return items.flatMap((item) => {
    if (
      !isRecord(item) ||
      typeof item.slug !== "string" ||
      typeof item.url !== "string"
    ) {
      return [];
    }
    const org = item.org;
    const orgName =
      isRecord(org) && typeof org.name === "string" && org.name !== ""
        ? ` <dim>[${escapeXml(org.name)}]</dim>`
        : "";
    return [
      {
        content: item.slug,
        description: `<match>w/${escapeXml(item.slug)}</match>${orgName} <dim>${escapeXml(item.url)}</dim>`,
      },
    ];
  });
}

/** @type {ReturnType<typeof setTimeout> | null} */
let suggestTimer = null;
/** @type {AbortController | null} */
let suggestAbort = null;

/**
 * @param {string} slug
 * @param {(suggestions: chrome.omnibox.SuggestResult[]) => void} suggest
 */
async function suggestFor(slug, suggest) {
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
    suggest(parseSuggestions(await readJson(res)));
  } catch {
    // Aborted (newer keystroke) or offline — just drop this round.
  }
}

chrome.omnibox.onInputChanged.addListener((text, suggest) => {
  const slug = text.trim();
  if (suggestTimer !== null) clearTimeout(suggestTimer);
  if (suggestAbort !== null) suggestAbort.abort();
  if (slug === "") {
    suggest([]);
    return;
  }
  suggestTimer = setTimeout(() => {
    suggestFor(slug, suggest).catch(console.error);
  }, 120);
});

chrome.omnibox.onInputEntered.addListener((text, disposition) => {
  enterSlug(text, disposition).catch(console.error);
});

/**
 * @param {string} text
 * @param {string} disposition
 */
async function enterSlug(text, disposition) {
  const slug = text.trim();
  if (slug === "") return;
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

// Human labels for reroll_events sources, shown in the result toast.
const REROLL_SOURCE_LABELS = new Map([
  ["original", "back to the original"],
  ["shadow", "shadowed link"],
  ["neighbor", "similar slug"],
  ["history", "from your history"],
  ["ai", "AI guess"],
]);

/**
 * @param {URL} url
 * @param {string[]} parts
 * @param {Origins} origins
 * @returns {string | null}
 */
function slugSegment(url, parts, { api, server }) {
  if (aliases.has(url.hostname)) return parts[1] ?? null;
  if (url.origin !== api) return null;
  if (parts[1] === "w") return parts[2] ?? null;
  const reserved = ["api", "auth", "mcp", "health"].includes(parts[1] ?? "");
  return api !== server && !reserved ? (parts[1] ?? null) : null;
}

/**
 * @param {string} raw
 * @param {Origins} origins
 * @returns {string | null}
 */
function parseWarpSlug(raw, { api, server }) {
  const url = new URL(raw);
  if (!/^https?:$/.test(url.protocol)) return null;
  const parts = url.pathname.split("/");
  const seg = slugSegment(url, parts, { api, server });
  return seg !== null && /^[a-z0-9][a-z0-9_-]*$/i.test(seg)
    ? seg.toLowerCase()
    : null;
}

// The SPA's miss page: a warp that matched nothing 302s to /new?slug=<typed>.
// The slug param distinguishes it from a user opening /new by hand.
/** @param {string} raw */
function isMissPage(raw) {
  try {
    const url = new URL(raw);
    return url.pathname === "/new" && url.searchParams.has("slug");
  } catch {
    return false;
  }
}

/** @type {Map<number, Promise<void>>} */
const pendingWrites = new Map();
chrome.webNavigation.onBeforeNavigate.addListener(
  (details) => {
    if (details.frameId !== 0 || details.tabId < 0) return;
    const { tabId, url } = details;
    const work = (async () => {
      const config = await getConfig();
      if (!config.connected) return;
      const slug = parseWarpSlug(url, config);
      if (slug !== null)
        await chrome.storage.session.set({
          [`pending:${tabId}`]: { slug, at: Date.now(), api: config.api },
        });
    })().catch(console.error);
    pendingWrites.set(tabId, work);
    work
      .finally(() => {
        if (pendingWrites.get(tabId) === work) pendingWrites.delete(tabId);
      })
      .catch(console.error);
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
/** @type {Map<number, { slug: string, origin: string, at: number }>} */
const lastResolved = new Map();

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0) return;
    const slug =
      (details.responseHeaders ?? []).find(
        (h) => h.name.toLowerCase() === "x-warp-slug",
      )?.value ?? null;
    if (slug === null || !/^[a-z0-9][a-z0-9_-]*$/.test(slug)) return;
    lastResolved.set(details.tabId, {
      slug,
      origin: new URL(details.url).origin,
      at: Date.now(),
    });
  },
  { urls: ["http://*/*", "https://*/*"], types: ["main_frame"] },
  ["responseHeaders"],
);

/**
 * @param {number} tabId
 * @param {string} slug
 * @param {string} typedSlug
 * @param {boolean} missed
 */
function announceLanding(tabId, slug, typedSlug, missed) {
  const shown = missed
    ? showMissToast(tabId, slug)
    : showWarpToast(tabId, slug, typedSlug);
  shown.catch(ignoreFailure);
}

/** @param {chrome.webNavigation.WebNavigationTransitionCallbackDetails} details */
async function handleNavigationCommitted(details) {
  if (details.frameId !== 0 || details.tabId < 0) return;
  await pendingWrites.get(details.tabId);
  const { api, server } = await getConfig();
  const pendKey = `pending:${details.tabId}`;
  const sessKey = `reroll:${details.tabId}`;
  const store = await readSession([pendKey, sessKey]);

  const pending = parsePending(store[pendKey]);
  if (
    pending?.api === api &&
    Date.now() - pending.at < PENDING_TTL_MS
  ) {
    await chrome.storage.session.remove(pendKey);
    const resolved = lastResolved.get(details.tabId);
    lastResolved.delete(details.tabId);
    /** @type {URL | null} */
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
      (landing === null ||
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
    announceLanding(details.tabId, slug, pending.slug, missed);
    return;
  }

  const sess = parseSession(store[sessKey]);
  if (sess === undefined || sess.api !== api) return;
  if (sess.expectedAt > 0 && Date.now() - sess.expectedAt < EXPECTED_NAV_MS) {
    // Our own re-roll navigation (or a redirect it triggered) — keep going.
    // First commit after a press shows the result toast; lastResult is
    // cleared so follow-up redirects within the window don't repeat it.
    if (sess.lastResult !== null) {
      const { source, position } = sess.lastResult;
      sess.lastResult = null;
      await chrome.storage.session.set({ [sessKey]: sess });
      const label = REROLL_SOURCE_LABELS.get(source) ?? source;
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
  handleNavigationCommitted(details).catch(ignoreFailure);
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
/**
 * @param {string} slug
 * @param {string} originalUrl
 * @param {Origins} config
 */
async function slugHistoryCandidates(slug, originalUrl, config) {
  /** @type {chrome.history.HistoryItem[]} */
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
  /** @type {Map<string, { url: string, title: string, visitCount: number, lastVisit: number }>} */
  const byUrl = new Map();
  for (const item of items) {
    const url = normalizeUrl(item.url ?? "", config);
    if (url === null || url === originalUrl) continue;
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
    .toSorted((a, b) => {
      const byVisits = b.visitCount - a.visitCount;
      return byVisits !== 0 ? byVisits : b.lastVisit - a.lastVisit;
    })
    .slice(0, HISTORY_CANDIDATES)
    .map(({ url, title, visitCount }) => ({ url, title, visitCount }));
}

/** @type {Set<number>} */
const rerollInFlight = new Set();

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === "reroll") reroll(tab).catch(ignoreFailure);
});

/**
 * @param {unknown} body
 * @returns {{ url: string, source: string, position: number } | undefined}
 */
function parseRerollResponse(body) {
  if (
    isRecord(body) &&
    typeof body.url === "string" &&
    typeof body.source === "string" &&
    typeof body.position === "number"
  ) {
    return { url: body.url, source: body.source, position: body.position };
  }
  return undefined;
}

/** @param {chrome.tabs.Tab | undefined} tab */
async function reroll(tab) {
  const tabId = tab?.id;
  if (typeof tabId !== "number" || tabId < 0 || rerollInFlight.has(tabId))
    return;
  const config = await getConfig();
  const sessKey = `reroll:${tabId}`;
  const sess = parseSession((await readSession(sessKey))[sessKey]);
  if (
    sess === undefined ||
    sess.api !== config.api ||
    Date.now() - sess.createdAt > REROLL_TTL_MS
  ) {
    if (sess !== undefined) await chrome.storage.session.remove(sessKey);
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
    showToast(tabId, "re-rolling…", `w/${sess.slug} · `, {
      pulse: true,
      ttl: 10000,
    }).catch(ignoreFailure);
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
    const next = parseRerollResponse(await readJson(res));
    if (next === undefined) throw new Error("Unexpected re-roll response.");
    // The result toast renders on the landed page, once the navigation
    // commits (see onCommitted).
    sess.lastResult = { source: next.source, position: next.position };
    sess.expectedAt = Date.now();
    await chrome.storage.session.set({ [sessKey]: sess });
    await chrome.tabs.update(tabId, { url: next.url });
  } catch {
    if (!(await showToast(tabId, "re-roll failed", null)))
      flashBadge(tabId, "!");
  } finally {
    rerollInFlight.delete(tabId);
  }
}
