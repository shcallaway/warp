import type { Settings, UpdateSettingsInput } from "@warp/shared";
import { useEffect, useRef, useState } from "react";
import { api } from "./lib/api";

type ExtensionStatus = {
  historyPermission: boolean;
  pageFeedbackPermission: boolean;
  lastCheckAt: number | null;
  lastCreated: number;
};

function ExtensionScan() {
  const [extension, setExtension] = useState<ExtensionStatus | null>(null);
  const [scan, setScan] = useState("");
  const [pending, setPending] = useState(false);
  const request = useRef<string | null>(null);
  const timeout = useRef<number | undefined>(undefined);
  useEffect(() => {
    const handle = (event: MessageEvent) => {
      if (
        event.source !== window ||
        event.origin !== location.origin ||
        event.data?.type !== "warp:extension-status"
      )
        return;
      const { status, result, requestId, error } = event.data;
      if (status) setExtension(status);
      if (!requestId || requestId !== request.current) return;
      window.clearTimeout(timeout.current);
      request.current = null;
      setPending(false);
      setScan(
        error ||
          (result?.skipped
            ? `Scan did not run: ${result.skipped === "disabled" ? "enable auto-links and add a key first" : "check your connection and permissions"}.`
            : `Scan complete. ${result?.created ?? 0} links created.`),
      );
    };
    window.addEventListener("message", handle);
    window.postMessage({ type: "warp:web-status-request" }, location.origin);
    return () => {
      window.removeEventListener("message", handle);
      window.clearTimeout(timeout.current);
    };
  }, []);
  if (!extension)
    return (
      <p className="muted">
        Connect the Warp Chrome extension to scan browsing history.
      </p>
    );
  return (
    <>
      <p className="muted">
        {extension.historyPermission
          ? "Browsing history enabled."
          : "Browsing history not granted."}{" "}
        {extension.pageFeedbackPermission
          ? "Page feedback enabled."
          : "Page feedback not granted."}{" "}
        {extension.lastCheckAt &&
          `Last scan: ${new Date(extension.lastCheckAt).toLocaleString()} (${extension.lastCreated} created).`}
      </p>
      <div className="actions">
        {extension.historyPermission && (
          <button
            className="secondary"
            type="button"
            disabled={pending}
            onClick={() => {
              setPending(true);
              setScan("");
              request.current = crypto.randomUUID();
              window.postMessage(
                {
                  type: "warp:web-auto-links-check",
                  requestId: request.current,
                },
                location.origin,
              );
              timeout.current = window.setTimeout(() => {
                request.current = null;
                setPending(false);
                setScan(
                  "No response from the extension. Check its connection and retry.",
                );
              }, 60000);
            }}
          >
            Scan now
          </button>
        )}
        <button
          type="button"
          className="secondary"
          onClick={() =>
            window.postMessage(
              { type: "warp:web-open-extension-options" },
              location.origin,
            )
          }
        >
          Extension options
        </button>
      </div>
      {scan && <p role="status">{scan}</p>}
    </>
  );
}

export function AutoLinkSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    void api<Settings>("/api/settings")
      .then((value) => {
        if (active) setSettings(value);
      })
      .catch((err: Error) => {
        if (active) setError(err.message);
      });
    return () => {
      active = false;
    };
  }, []);

  async function save(body: UpdateSettingsInput) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await api<Settings>("/api/settings", {
        method: "PUT",
        body: JSON.stringify(body),
      });
      setSettings(next);
      setKey("");
      setNotice(
        body.removeAnthropicKey
          ? "Key removed and auto-links disabled."
          : "Settings saved.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save settings");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="auto-links-title">
      <h2 id="auto-links-title">Auto-links</h2>
      <ExtensionScan />
      {settings && (
        <form
          key={JSON.stringify(settings)}
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            void save({
              autoLinksEnabled: data.has("enabled"),
              maxAutoLinks: Number(data.get("limit")),
              ...(key.trim() ? { anthropicApiKey: key.trim() } : {}),
            });
          }}
        >
          {settings.anthropicKeyInvalid && (
            <p role="alert">
              Anthropic rejected the stored key. Replace it to resume creating
              auto-links.
            </p>
          )}
          <label>
            {settings.hasAnthropicKey
              ? "Replace Anthropic API key"
              : "Anthropic API key"}
            <input
              type="password"
              value={key}
              autoComplete="off"
              onChange={(event) => setKey(event.target.value)}
            />
          </label>
          {settings.hasAnthropicKey && (
            <small>Stored key ends in {settings.anthropicKeyLast4}.</small>
          )}
          <label className="checkbox">
            <input
              type="checkbox"
              name="enabled"
              defaultChecked={settings.autoLinksEnabled}
              disabled={!settings.hasAnthropicKey && !key.trim()}
            />
            Enable auto-links
          </label>
          <label>
            Maximum auto-links
            <input
              type="number"
              name="limit"
              min="1"
              max="100"
              step="1"
              required
              defaultValue={settings.maxAutoLinks}
            />
          </label>
          {settings.lastAutoRunAt && (
            <small>
              Last run:{" "}
              <time dateTime={settings.lastAutoRunAt}>
                {new Date(settings.lastAutoRunAt).toLocaleString()}
              </time>
            </small>
          )}
          <div className="actions">
            <button type="submit" disabled={busy}>
              Save settings
            </button>
            {settings.hasAnthropicKey && (
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => {
                  if (confirm("Remove the key and disable auto-links?"))
                    void save({ removeAnthropicKey: true });
                }}
              >
                Remove key
              </button>
            )}
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
