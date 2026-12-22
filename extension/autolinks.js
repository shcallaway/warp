// Auto-links miner. Runs ~daily (and when the popup opens, throttled): reads
// Chrome history locally, shortlists frequently visited pages, and POSTs the
// candidates to the API, which names them with the user's Anthropic key and
// creates origin='auto' links. Raw history never leaves the browser — only
// the shortlist below. The server enforces its own filters, caps, and a 20h
// rate limit, so this worker can afford to be dumb.

import {
  apiFetch,
  getConfig,
  ignoreFailure,
  isRecord,
  readJson,
  readLocal,
} from "./config.js";

/** @typedef {{ skipped?: string, created?: number }} AutoLinksResult */

export const aliases = new Set(["w", "go"]);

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

/**
 * @param {string} raw
 * @param {{ server: string, api: string }} origins
 * @returns {string | null}
 */
export function normalizeUrl(raw, { server, api }) {
  /** @type {URL} */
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
  for (const param of Array.from(url.searchParams.keys())) {
    if (TRACKING_PARAMS.test(param)) url.searchParams.delete(param);
  }
  const normalized = url.toString();
  if (normalized.length > 2048 || SEARCH_PAGES.test(normalized)) return null;
  return normalized;
}

/** @type {Promise<AutoLinksResult> | null} */
let runInFlight = null;

/**
 * @param {boolean} [force]
 * @returns {Promise<AutoLinksResult>}
 */
export function runOnce(force = false) {
  if (runInFlight !== null) return runInFlight;
  runInFlight = run(force).finally(() => {
    runInFlight = null;
  });
  return runInFlight;
}

/**
 * Shortlists frequently visited pages from local history.
 * @param {{ server: string, api: string }} config
 * @param {number} now
 */
async function collectCandidates(config, now) {
  const items = await chrome.history.search({
    text: "",
    startTime: now - LOOKBACK_MS,
    maxResults: 10000,
  });

  // Merge history entries by normalized URL, keeping the freshest title.
  /** @type {Map<string, { url: string, title: string, rawUrls: string[], lastVisit: number }>} */
  const pages = new Map();
  for (const item of items) {
    const url = normalizeUrl(item.url ?? "", config);
    if (url === null) continue;
    const page = pages.get(url) ?? {
      url,
      title: "",
      rawUrls: [],
      lastVisit: 0,
    };
    page.rawUrls.push(item.url ?? "");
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
  /** @type {{ url: string, title: string, visitCount: number, distinctDays: number }[]} */
  const candidates = [];
  for (const page of top) {
    /** @type {chrome.history.VisitItem[]} */
    let visits = [];
    for (const raw of page.rawUrls) {
      const v = await chrome.history
        .getVisits({ url: raw })
        .catch(() => /** @type {chrome.history.VisitItem[]} */ ([]));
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
        title: page.title.slice(0, 300),
        visitCount: recent.length,
        distinctDays: days.size,
      });
    }
  }
  return candidates;
}

/**
 * @param {boolean} force
 * @returns {Promise<AutoLinksResult>}
 */
async function run(force) {
  const config = await getConfig();
  if (!config.connected) return { skipped: "server-permission" };
  const now = Date.now();
  const lastAttempt = await readLocal("autoLinksLastAttempt");
  if (
    !force &&
    typeof lastAttempt === "number" &&
    now - lastAttempt < ATTEMPT_THROTTLE_MS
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
  if (settingsRes?.ok !== true) return { skipped: "settings-unavailable" };
  const settings = await readJson(settingsRes);
  if (
    !isRecord(settings) ||
    settings.autoLinksEnabled !== true ||
    settings.hasAnthropicKey !== true
  ) {
    return { skipped: "disabled" };
  }

  const candidates = await collectCandidates(config, now);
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
  if (res?.ok !== true) {
    await chrome.storage.local.set({
      autoLinksLastResult: { checkedAt: now, created: 0 },
    });
    return { created: 0 };
  }

  const body = await readJson(res);
  const created = isRecord(body) ? body.created : undefined;
  if (Array.isArray(created) && created.length > 0) {
    // A subtle "something new" nudge; the popup clears it on open.
    chrome.action
      .setBadgeText({ text: String(created.length) })
      .catch(ignoreFailure);
    chrome.action
      .setBadgeBackgroundColor({ color: "#71717a" })
      .catch(ignoreFailure);
  }
  const createdCount = Array.isArray(created) ? created.length : 0;
  await chrome.storage.local.set({
    autoLinksLastResult: { checkedAt: now, created: createdCount },
  });
  return { created: createdCount };
}
