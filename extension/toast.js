import { ignoreFailure } from "./config.js";

// The toast: a shadow-DOM pill shared by warp landings and the re-roll
// lifecycle. Injecting again replaces the previous pill (same host id), so
// "re-rolling…" naturally becomes "re-roll failed" on error or is wiped by
// the navigation on success. Returns false on pages that refuse injection
// (chrome://, Web Store, PDFs) so callers can fall back to a badge flash.
/**
 * @typedef {{ pulse?: boolean, ttl?: number }} ToastOptions
 */

/**
 * @param {number} tabId
 * @param {string} text
 * @param {string | null | undefined} dimPrefix
 * @param {ToastOptions} [opts]
 * @returns {Promise<boolean>}
 */
export async function showToast(tabId, text, dimPrefix, opts) {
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

/**
 * @param {number} tabId
 * @param {string} slug
 * @param {string} typedSlug
 */
export async function showWarpToast(tabId, slug, typedSlug) {
  const dim = typedSlug !== slug ? `w/${typedSlug} → ` : null;
  if (!(await showToast(tabId, `w/${slug}`, dim))) {
    flashBadge(tabId, slug.slice(0, 4));
  }
}

// On a miss the page already explains itself; the toast just teaches that the
// re-roll hotkey works here too, using the live binding (Chrome may have
// dropped or remapped the suggested key). Unbound → no hint to give.
/**
 * @param {number} tabId
 * @param {string} slug
 */
export async function showMissToast(tabId, slug) {
  let key = null;
  try {
    const commands = await chrome.commands.getAll();
    key = commands.find((c) => c.name === "reroll")?.shortcut ?? null;
  } catch {
    // getAll unavailable — skip the hint.
  }
  if (key === null || key === "") return;
  await showToast(tabId, `${key} to re-roll`, `w/${slug} missed · `, {
    ttl: 3500,
  });
}

// Runs in the page (isolated world). Must be self-contained.
// Its visual contract matches the popup's visual style; this plain-DOM
// copy is necessary because a service worker cannot mount the React package
// into arbitrary destination pages.
/**
 * @param {string} text
 * @param {string | null} dimPrefix
 * @param {ToastOptions | null} opts
 */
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
  if (dimPrefix !== null && dimPrefix !== "") {
    const dim = document.createElement("span");
    dim.className = "dim";
    dim.textContent = dimPrefix;
    pill.append(dim, text);
  } else {
    pill.textContent = text;
  }
  if (pulse) pill.classList.add("pulse");
  shadow.append(style, pill);
  // <body> may not exist yet when injected at document start.
  (document.querySelector("body") ?? document.documentElement).appendChild(
    host,
  );
  requestAnimationFrame(() => {
    pill.classList.add("show");
  });
  setTimeout(() => {
    pill.classList.remove("show");
    setTimeout(() => {
      host.remove();
    }, 250);
  }, ttl);
}

/**
 * @param {number} tabId
 * @param {string} text
 */
export function flashBadge(tabId, text) {
  chrome.action.setBadgeText({ tabId, text }).catch(ignoreFailure);
  setTimeout(() => {
    chrome.action.setBadgeText({ tabId, text: "" }).catch(ignoreFailure);
  }, 1500);
}
