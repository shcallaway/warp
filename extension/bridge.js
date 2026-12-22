// Narrow bridge between the Warp dashboard and this extension. The page can
// request capability/status information and a user-initiated auto-link scan;
// no browsing-history records cross this boundary.
// Classic content script: it cannot import modules, so helpers live here.

/**
 * @param {unknown} error
 * @param {string | null} [requestId]
 */
function reportError(error, requestId) {
  window.postMessage(
    {
      type: "warp:extension-status",
      status: null,
      error:
        error instanceof Error ? error.message : "Extension request failed.",
      requestId: requestId ?? null,
    },
    window.location.origin,
  );
}

/**
 * @param {string | null} [requestId]
 * @returns {(error: unknown) => void}
 */
function failWith(requestId) {
  return (error) => {
    reportError(error, requestId);
  };
}

/**
 * Sends a message to the service worker; the reply is untrusted until checked.
 * @param {Record<string, unknown>} message
 * @returns {Promise<unknown>}
 */
async function send(message) {
  /** @type {unknown} */
  const reply = await chrome.runtime.sendMessage(message);
  return reply;
}

/**
 * @param {unknown} value
 * @returns {string | undefined} the reply's error message, if it carries one
 */
function errorOf(value) {
  if (
    typeof value === "object" &&
    value !== null &&
    "error" in value &&
    typeof value.error === "string" &&
    value.error !== ""
  ) {
    return value.error;
  }
  return undefined;
}

/**
 * @param {unknown} value
 * @returns {void}
 */
function throwIfError(value) {
  const message = errorOf(value);
  if (message !== undefined) throw new Error(message);
}

/**
 * @param {unknown} data
 * @returns {{ type: string, requestId: string | null }}
 */
function readRequest(data) {
  if (typeof data !== "object" || data === null) {
    return { type: "", requestId: null };
  }
  const type = "type" in data && typeof data.type === "string" ? data.type : "";
  const requestId =
    "requestId" in data && typeof data.requestId === "string"
      ? data.requestId
      : null;
  return { type, requestId };
}

/** @param {string | null} requestId */
async function checkAutoLinks(requestId) {
  const result = await send({ type: "auto-links-check", force: true });
  const status = await send({ type: "extension-status" });
  throwIfError(result);
  throwIfError(status);
  window.postMessage(
    { type: "warp:extension-status", status, result, requestId },
    window.location.origin,
  );
}

window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  const request = readRequest(event.data);
  if (request.type === "warp:web-status-request") {
    send({ type: "extension-status" })
      .then((status) => {
        throwIfError(status);
        window.postMessage(
          { type: "warp:extension-status", status },
          window.location.origin,
        );
      })
      .catch(failWith());
  }
  if (request.type === "warp:web-auto-links-check") {
    checkAutoLinks(request.requestId).catch(failWith(request.requestId));
  }
  if (request.type === "warp:web-open-extension-options") {
    send({ type: "open-extension-options" })
      .then(throwIfError)
      .catch(failWith());
  }
});
