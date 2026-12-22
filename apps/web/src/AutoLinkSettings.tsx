import {
  Button,
  Checkbox,
  ConfirmDialog,
  Field,
  Input,
  LoadingState,
  ActionMessage,
  SettingsSection,
} from "@shcallaway/gui";
import {
  isPresent,
  type Settings,
  settingsSchema,
  type UpdateSettingsInput,
} from "@warp/shared";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";

import { api } from "./lib/api";

const extensionStatusSchema = z.object({
  historyPermission: z.boolean(),
  pageFeedbackPermission: z.boolean(),
  lastCheckAt: z.number().nullable(),
  lastCreated: z.number(),
});

type ExtensionStatus = z.infer<typeof extensionStatusSchema>;

const extensionMessageSchema = z.object({
  type: z.literal("warp:extension-status"),
  status: extensionStatusSchema.nullish(),
  result: z
    .object({
      skipped: z.string().nullish(),
      created: z.number().nullish(),
    })
    .nullish(),
  requestId: z.string().nullish(),
  error: z.string().nullish(),
});

type ScanResult = z.infer<typeof extensionMessageSchema>["result"];

function scanSummary(error: string | null | undefined, result: ScanResult) {
  if (isPresent(error)) return error;
  if (isPresent(result?.skipped)) {
    const reason =
      result.skipped === "disabled"
        ? "enable auto-links and add a key first"
        : "check your connection and permissions";
    return `Scan did not run: ${reason}.`;
  }
  return `Scan complete. ${result?.created ?? 0} links created.`;
}

function ExtensionScan() {
  const [extension, setExtension] = useState<ExtensionStatus | null>(null);
  const [scan, setScan] = useState("");
  const [pending, setPending] = useState(false);
  const request = useRef<string | null>(null);
  const timeout = useRef<number | undefined>(undefined);
  useEffect(() => {
    const handle = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== location.origin) return;
      const message = extensionMessageSchema.safeParse(event.data);
      if (!message.success) return;
      const { status, result, requestId, error } = message.data;
      if (status) setExtension(status);
      if (!isPresent(requestId) || requestId !== request.current) return;
      window.clearTimeout(timeout.current);
      request.current = null;
      setPending(false);
      setScan(scanSummary(error, result));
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
      <p className="text-muted-foreground">
        Connect the Warp Chrome extension to scan browsing history.
      </p>
    );
  return (
    <>
      <p className="text-muted-foreground">
        {extension.historyPermission
          ? "Browsing history enabled."
          : "Browsing history not granted."}{" "}
        {extension.pageFeedbackPermission
          ? "Page feedback enabled."
          : "Page feedback not granted."}{" "}
        {typeof extension.lastCheckAt === "number" &&
          `Last scan: ${new Date(extension.lastCheckAt).toLocaleString()} (${extension.lastCreated} created).`}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {extension.historyPermission && (
          <Button
            variant="ghost"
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
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            window.postMessage(
              { type: "warp:web-open-extension-options" },
              location.origin,
            );
          }}
        >
          Extension options
        </Button>
      </div>
      {scan && <ActionMessage tone="notice">{scan}</ActionMessage>}
    </>
  );
}

export function AutoLinkSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    let active = true;
    api("/api/settings", settingsSchema)
      .then((value) => {
        if (active) setSettings(value);
      })
      .catch((err: unknown) => {
        if (active)
          setError(err instanceof Error ? err.message : "Request failed");
      });
    return () => {
      active = false;
    };
  }, []);

  async function submit(body: UpdateSettingsInput) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await api("/api/settings", settingsSchema, {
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
  function save(body: UpdateSettingsInput) {
    submit(body).catch(console.error);
  }

  return (
    <SettingsSection title="Auto-links">
      <div className="grid gap-4">
        <ExtensionScan />
        {!settings && !error && <LoadingState />}
        {settings && (
          <form
            className="grid max-w-md gap-4"
            key={JSON.stringify(settings)}
            onSubmit={(event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              save({
                autoLinksEnabled: data.has("enabled"),
                maxAutoLinks: Number(data.get("limit")),
                ...(key.trim() ? { anthropicApiKey: key.trim() } : {}),
              });
            }}
          >
            {settings.anthropicKeyInvalid && (
              <ActionMessage tone="error">
                Anthropic rejected the stored key. Replace it to resume creating
                auto-links.
              </ActionMessage>
            )}
            <Field
              label={
                settings.hasAnthropicKey
                  ? "Replace Anthropic API key"
                  : "Anthropic API key"
              }
              hint={
                settings.hasAnthropicKey
                  ? `Stored key ends in ${settings.anthropicKeyLast4}.`
                  : undefined
              }
            >
              <Input
                type="password"
                value={key}
                autoComplete="off"
                onChange={(event) => {
                  setKey(event.target.value);
                }}
              />
            </Field>
            <label
              htmlFor="auto-links-enabled"
              className="flex items-center gap-2 p-2"
            >
              <Checkbox
                id="auto-links-enabled"
                name="enabled"
                defaultChecked={settings.autoLinksEnabled}
                disabled={!settings.hasAnthropicKey && !key.trim()}
              />
              Enable auto-links
            </label>
            <Field label="Maximum auto-links">
              <Input
                type="number"
                name="limit"
                min="1"
                max="100"
                step="1"
                required
                defaultValue={settings.maxAutoLinks}
              />
            </Field>
            {isPresent(settings.lastAutoRunAt) && (
              <small className="text-muted-foreground">
                Last run:{" "}
                <time dateTime={settings.lastAutoRunAt}>
                  {new Date(settings.lastAutoRunAt).toLocaleString()}
                </time>
              </small>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" disabled={busy}>
                Save settings
              </Button>
              {settings.hasAnthropicKey && (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setRemoving(true);
                  }}
                >
                  Remove key
                </Button>
              )}
            </div>
          </form>
        )}
        <ConfirmDialog
          open={removing}
          onOpenChange={setRemoving}
          title="Remove the key and disable auto-links?"
          confirmLabel="Remove key"
          destructive
          onConfirm={() => {
            setRemoving(false);
            save({ removeAnthropicKey: true });
          }}
        />
        {error && <ActionMessage tone="error">{error}</ActionMessage>}
        {notice && <ActionMessage tone="notice">{notice}</ActionMessage>}
      </div>
    </SettingsSection>
  );
}
