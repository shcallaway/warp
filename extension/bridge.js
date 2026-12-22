// Narrow bridge between the Warp dashboard and this extension. The page can
// request capability/status information and a user-initiated auto-link scan;
// no browsing-history records cross this boundary.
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

window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  if (event.data?.type === "warp:web-status-request") {
    chrome.runtime
      .sendMessage({ type: "extension-status" })
      .then((status) => {
        if (status?.error) throw new Error(status.error);
        window.postMessage(
          { type: "warp:extension-status", status },
          window.location.origin,
        );
      })
      .catch((error) => reportError(error));
  }
  if (event.data?.type === "warp:web-auto-links-check") {
    chrome.runtime
      .sendMessage({ type: "auto-links-check", force: true })
      .then((result) =>
        chrome.runtime
          .sendMessage({ type: "extension-status" })
          .then((status) => {
            if (result?.error) throw new Error(result.error);
            if (status?.error) throw new Error(status.error);
            window.postMessage(
              {
                type: "warp:extension-status",
                status,
                result,
                requestId: event.data.requestId ?? null,
              },
              window.location.origin,
            );
          }),
      )
      .catch((error) => reportError(error, event.data.requestId));
  }
  if (event.data?.type === "warp:web-open-extension-options") {
    chrome.runtime
      .sendMessage({ type: "open-extension-options" })
      .then((result) => {
        if (result?.error) throw new Error(result.error);
      })
      .catch((error) => reportError(error));
  }
});
