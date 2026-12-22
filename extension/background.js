// Auto-links miner. Runs ~daily (and when the popup opens, throttled): reads
// Chrome history locally, shortlists frequently visited pages, and POSTs the
// candidates to the API, which names them with the user's Anthropic key and
// creates origin='auto' links. Raw history never leaves the browser — only
// the shortlist below. The server enforces its own filters, caps, and a 20h
// rate limit, so this worker can afford to be dumb.

import { apiFetch, getConfig, pattern } from "./config.js";

const aliases = new Set(["w", "go"]);
let configuring = Promise.resolve();
function syncConfig() {
  configuring = configuring
    .catch(() => {})
    .then(async () => {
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

const LOOKBACK_MS = 30 * 24 * 3600 * 1000;
const MIN_VISITS = 10; // in the lookback window
const MIN_DISTINCT_DAYS = 4;
const MAX_CANDIDATES = 5;
const ATTEMPT_THROTTLE_MS = 60 * 60 * 1000; // local politeness; server has 20h

const TRACKING_PARAMS = /^(utm_|gclid$|fbclid$|ref$|si$|igsh)/;
const JUNK_PATHS =
  /\/(login|logout|signin|signup|sign-in|sign-up|oauth|callback|auth)(\/|$)/i;
const SEARCH_PAGES =
  /^https:\/\/(www\.)?(google\.[a-z.]+\/search|bing\.com\/search|duckduckgo\.com\/|kagi\.com\/search)/i;

chrome.runtime.onInstalled.addListener((details) => {
  void chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  sync();
  chrome.alarms.create("auto-links", {
    periodInMinutes: 1440,
    delayInMinutes: 1,
  });
  if (details.reason === "install")
    chrome.runtime.openOptionsPage().catch(() => {});
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "auto-links") void runOnce().catch(() => {});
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
    return;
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
    }
  })().then(respond, (error) => respond({ error: error.message }));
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

chrome.omnibox.setDefaultSuggestion({
  description: "Warp to a saved link — start typing a slug",
});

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
      if (!res.ok) return suggest([]);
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

chrome.omnibox.onInputEntered.addListener(async (text, disposition) => {
  const slug = text.trim();
  if (!slug) return;
  const { api, connected } = await getConfig();
  if (!connected) return chrome.runtime.openOptionsPage();
  const url = `${api}/w/${encodeURIComponent(slug)}`;
  if (disposition === "newForegroundTab") {
    chrome.tabs.create({ url }).catch(() => {});
  } else if (disposition === "newBackgroundTab") {
    chrome.tabs.create({ url, active: false }).catch(() => {});
  } else {
    chrome.tabs.update({ url }).catch(() => {});
  }
});

function normalizeUrl(raw, { server, api }) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase();
  if (
    aliases.has(host) ||
    host === "localhost" ||
    [server, api].some((origin) => new URL(origin).hostname === host) ||
    /^[\d.:]+$/.test(host)
  )
    return null;
  if (JUNK_PATHS.test(url.pathname)) return null;
  url.hash = "";
  for (const param of [...url.searchParams.keys()]) {
    if (TRACKING_PARAMS.test(param)) url.searchParams.delete(param);
  }
  const normalized = url.toString();
  if (normalized.length > 2048 || SEARCH_PAGES.test(normalized)) return null;
  return normalized;
}

let runInFlight = null;

function runOnce(force = false) {
  if (runInFlight) return runInFlight;
  runInFlight = run(force).finally(() => {
    runInFlight = null;
  });
  return runInFlight;
}

async function run(force = false) {
  const config = await getConfig();
  if (!config.connected) return { skipped: "server-permission" };
  const now = Date.now();
  const { autoLinksLastAttempt } = await chrome.storage.local.get(
    "autoLinksLastAttempt",
  );
  if (
    !force &&
    autoLinksLastAttempt &&
    now - autoLinksLastAttempt < ATTEMPT_THROTTLE_MS
  ) {
    return { skipped: "local-throttle" };
  }
  const hasHistory = await chrome.permissions.contains({
    permissions: ["history"],
  });
  if (!hasHistory) return { skipped: "history-permission" };
  await chrome.storage.local.set({ autoLinksLastAttempt: now });

  // Bail quietly unless the feature is on (401 = signed out — also quiet).
  const settingsRes = await apiFetch("/api/settings", {}, config).catch(
    () => null,
  );
  if (!settingsRes?.ok) return { skipped: "settings-unavailable" };
  const settings = await settingsRes.json();
  if (!settings.autoLinksEnabled || !settings.hasAnthropicKey) {
    return { skipped: "disabled" };
  }

  const items = await chrome.history.search({
    text: "",
    startTime: now - LOOKBACK_MS,
    maxResults: 10000,
  });

  // Merge history entries by normalized URL, keeping the freshest title.
  const pages = new Map();
  for (const item of items) {
    const url = normalizeUrl(item.url ?? "", config);
    if (!url) continue;
    const page = pages.get(url) ?? {
      url,
      title: "",
      rawUrls: [],
      lastVisit: 0,
    };
    page.rawUrls.push(item.url);
    if ((item.lastVisitTime ?? 0) >= page.lastVisit) {
      page.lastVisit = item.lastVisitTime ?? 0;
      page.title = item.title ?? page.title;
    }
    pages.set(url, page);
  }

  // chrome.history visitCount is all-time; compute windowed visits and
  // distinct days via getVisits, but only for a rough top slice so we don't
  // hammer the API with thousands of calls.
  const top = [...pages.values()].slice(0, 200);
  const candidates = [];
  for (const page of top) {
    let visits = [];
    for (const raw of page.rawUrls) {
      const v = await chrome.history.getVisits({ url: raw }).catch(() => []);
      visits = visits.concat(v);
    }
    const recent = visits.filter(
      (v) => (v.visitTime ?? 0) >= now - LOOKBACK_MS,
    );
    const days = new Set(
      recent.map((v) => Math.floor((v.visitTime ?? 0) / 86400000)),
    );
    if (recent.length >= MIN_VISITS && days.size >= MIN_DISTINCT_DAYS) {
      candidates.push({
        url: page.url,
        title: (page.title ?? "").slice(0, 300),
        visitCount: recent.length,
        distinctDays: days.size,
      });
    }
  }
  if (candidates.length === 0) {
    await chrome.storage.local.set({
      autoLinksLastResult: { checkedAt: now, created: 0 },
    });
    return { created: 0 };
  }

  candidates.sort((a, b) => b.visitCount - a.visitCount);
  const res = await apiFetch(
    "/api/auto-links/candidates",
    {
      method: "POST",
      body: JSON.stringify({ candidates: candidates.slice(0, MAX_CANDIDATES) }),
    },
    config,
  ).catch(() => null);
  if (!res?.ok) {
    await chrome.storage.local.set({
      autoLinksLastResult: { checkedAt: now, created: 0 },
    });
    return { created: 0 };
  }

  const { created } = await res.json();
  if (Array.isArray(created) && created.length > 0) {
    // A subtle "something new" nudge; the popup clears it on open.
    chrome.action
      .setBadgeText({ text: String(created.length) })
      .catch(() => {});
    chrome.action.setBadgeBackgroundColor({ color: "#71717a" }).catch(() => {});
  }
  const createdCount = Array.isArray(created) ? created.length : 0;
  await chrome.storage.local.set({
    autoLinksLastResult: { checkedAt: now, created: createdCount },
  });
  return { created: createdCount };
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

function parseWarpSlug(raw, { api, server }) {
  const url = new URL(raw);
  if (!/^https?:$/.test(url.protocol)) return null;
  const parts = url.pathname.split("/");
  const seg = aliases.has(url.hostname)
    ? parts[1]
    : url.origin === api && parts[1] === "w"
      ? parts[2]
      : url.origin === api &&
          api !== server &&
          !["api", "auth", "mcp", "health"].includes(parts[1])
        ? parts[1]
        : null;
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
  void handleNavigationCommitted(details).catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session
    .remove([`pending:${tabId}`, `reroll:${tabId}`])
    .catch(() => {});
});

// The toast: a shadow-DOM pill shared by warp landings and the re-roll
// lifecycle. Injecting again replaces the previous pill (same host id), so
// "re-rolling…" naturally becomes "re-roll failed" on error or is wiped by
// the navigation on success. Returns false on pages that refuse injection
// (chrome://, Web Store, PDFs) so callers can fall back to a badge flash.
async function showToast(tabId, text, dimPrefix, opts) {
  try {
    if (!(await chrome.permissions.contains({ origins: ["<all_urls>"] })))
      return false;
    await chrome.scripting.executeScript({
      target: { tabId },
      injectImmediately: true,
      func: renderWarpToast,
      args: [text, dimPrefix ?? null, opts ?? null],
    });
    return true;
  } catch {
    return false;
  }
}

async function showWarpToast(tabId, slug, typedSlug) {
  const dim = typedSlug !== slug ? `w/${typedSlug} → ` : null;
  if (!(await showToast(tabId, `w/${slug}`, dim))) {
    flashBadge(tabId, slug.slice(0, 4));
  }
}

// On a miss the page already explains itself; the toast just teaches that the
// re-roll hotkey works here too, using the live binding (Chrome may have
// dropped or remapped the suggested key). Unbound → no hint to give.
async function showMissToast(tabId, slug) {
  let key = null;
  try {
    const commands = await chrome.commands.getAll();
    key = commands.find((c) => c.name === "reroll")?.shortcut || null;
  } catch {
    // getAll unavailable — skip the hint.
  }
  if (!key) return;
  void showToast(tabId, `${key} to re-roll`, `w/${slug} missed · `, {
    ttl: 3500,
  });
}

// Runs in the page (isolated world). Must be self-contained.
// Its visual contract matches the popup's visual style; this plain-DOM
// copy is necessary because a service worker cannot mount the React package
// into arbitrary destination pages.
function renderWarpToast(text, dimPrefix, opts) {
  const { pulse = false, ttl = 2200 } = opts ?? {};
  const ID = "__warp_toast_host";
  document.getElementById(ID)?.remove();
  const host = document.createElement("div");
  host.id = ID;
  // An empty fixed-position host never affects page layout, even when
  // injected before <body> exists.
  host.style.cssText = "all:initial;position:fixed;z-index:2147483647;";
  const shadow = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = [
    ".pill{box-sizing:border-box;position:fixed;bottom:max(16px,env(safe-area-inset-bottom));left:50%;transform:translate(-50%,8px);",
    "background:#18181b;color:#fafafa;border:1px solid #3f3f46;",
    "font:500 13px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace;",
    "padding:9px 16px;border-radius:999px;box-shadow:0 4px 24px rgba(0,0,0,.35);",
    "opacity:0;transition:opacity .18s ease,transform .18s ease;",
    "max-width:calc(100vw - 32px);text-align:center;overflow-wrap:anywhere;pointer-events:none}",
    ".pill.show{opacity:1;transform:translate(-50%,0)}",
    ".pill.pulse{animation:warp-pulse 1.1s ease-in-out infinite}",
    "@keyframes warp-pulse{50%{opacity:.45}}",
    "@media(prefers-reduced-motion:reduce){.pill{transition:none}.pill.pulse{animation:none}}",
    ".dim{color:#a1a1aa}",
  ].join("");
  const pill = document.createElement("div");
  pill.className = "pill";
  pill.setAttribute("role", "status");
  pill.setAttribute("aria-live", "polite");
  pill.setAttribute("aria-atomic", "true");
  if (dimPrefix) {
    const dim = document.createElement("span");
    dim.className = "dim";
    dim.textContent = dimPrefix;
    pill.append(dim, text);
  } else {
    pill.textContent = text;
  }
  if (pulse) pill.classList.add("pulse");
  shadow.append(style, pill);
  (document.body ?? document.documentElement).appendChild(host);
  requestAnimationFrame(() => pill.classList.add("show"));
  setTimeout(() => {
    pill.classList.remove("show");
    setTimeout(() => host.remove(), 250);
  }, ttl);
}

function flashBadge(tabId, text) {
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  setTimeout(() => {
    chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
  }, 1500);
}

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
    .sort((a, b) => b.visitCount - a.visitCount || b.lastVisit - a.lastVisit)
    .slice(0, HISTORY_CANDIDATES)
    .map(({ url, title, visitCount }) => ({ url, title, visitCount }));
}

const rerollInFlight = new Set();

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === "reroll") void reroll(tab).catch(() => {});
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
