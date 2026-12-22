/// <reference types="chrome" />
import { defaults } from "./defaults.js";

/** Rejection handler for best-effort calls whose failure needs no handling. */
export function ignoreFailure() {
  return undefined;
}

/**
 * Wraps an async event listener so a rejection is logged, never left unhandled.
 * @template {Event} E
 * @param {(event: E) => Promise<void>} listener
 * @returns {(event: E) => void}
 */
export function handle(listener) {
  return (event) => {
    listener(event).catch(console.error);
  };
}

/**
 * @param {(response: { error: string }) => void} respond
 * @returns {(error: unknown) => void}
 */
export function respondWithError(respond) {
  return (error) => {
    respond({ error: errorMessage(error) });
  };
}

/** @param {unknown} error */
export function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

export function parseOrigin(value) {
  const url = new URL(value.trim());
  if (
    !/^https?:$/.test(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    ["w", "go"].includes(url.hostname)
  ) {
    throw new Error(
      "Enter an HTTP(S) origin without a path, query, or credentials.",
    );
  }
  return url.origin;
}

// Chrome host match patterns do not distinguish ports. Application logic does.
export function pattern(origin) {
  const url = new URL(origin);
  return `${url.protocol}//${url.hostname}/*`;
}

export function origins({ server, api }) {
  return [...new Set([pattern(server), pattern(api)])];
}

export async function getConfig() {
  const { connection } = await chrome.storage.local.get("connection");
  const config = connection ?? defaults;
  return {
    ...config,
    connected:
      Boolean(connection) &&
      (await chrome.permissions.contains({ origins: origins(config) })),
  };
}

export async function apiFetch(path, init = {}, config) {
  const current = await getConfig();
  if (
    !current.connected ||
    (config && (config.api !== current.api || config.server !== current.server))
  ) {
    throw new Error("Connect your Warp server in extension options.");
  }
  const headers = new Headers(init.headers);
  if (init.body) headers.set("Content-Type", "application/json");
  const request = {
    ...init,
    headers,
    credentials: "include",
    redirect: "error",
  };
  const url = current.api + path;
  const response = await fetch(url, request);
  if (response.status !== 401) return response;
  const { apiToken } = await chrome.storage.local.get("apiToken");
  if (apiToken?.origin !== current.api) return response;
  headers.set("Authorization", `Bearer ${apiToken.value}`);
  return fetch(url, { ...request, credentials: "omit" });
}
