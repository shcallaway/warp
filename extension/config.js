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

/**
 * @typedef {{ server: string, api: string }} Connection
 * @typedef {Connection & { connected: boolean }} Config
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Sends a message to the service worker; the reply is untrusted until checked.
 * @param {Record<string, unknown>} message
 * @returns {Promise<unknown>}
 */
export async function sendMessage(message) {
  /** @type {unknown} */
  const reply = await chrome.runtime.sendMessage(message);
  return reply;
}

/**
 * Reads one chrome.storage.local value; its shape is unchecked.
 * @param {string} key
 * @returns {Promise<unknown>}
 */
export async function readLocal(key) {
  /** @type {Record<string, unknown>} */
  const stored = await chrome.storage.local.get(key);
  return stored[key];
}

/**
 * @param {unknown} value
 * @returns {string | undefined} the error message a reply carries, if any
 */
export function replyError(value) {
  if (
    isRecord(value) &&
    typeof value.error === "string" &&
    value.error !== ""
  ) {
    return value.error;
  }
  return undefined;
}

/**
 * @param {unknown} value
 * @returns {Connection | undefined}
 */
function parseConnection(value) {
  if (
    isRecord(value) &&
    typeof value.server === "string" &&
    typeof value.api === "string"
  ) {
    return { server: value.server, api: value.api };
  }
  return undefined;
}

/**
 * @param {unknown} value
 * @returns {{ origin: string, value: string } | undefined}
 */
function parseApiToken(value) {
  if (
    isRecord(value) &&
    typeof value.origin === "string" &&
    typeof value.value === "string"
  ) {
    return { origin: value.origin, value: value.value };
  }
  return undefined;
}

/** @param {string} value */
export function parseOrigin(value) {
  const url = new URL(value.trim());
  if (
    !/^https?:$/.test(url.protocol) ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== "" ||
    ["w", "go"].includes(url.hostname)
  ) {
    throw new Error(
      "Enter an HTTP(S) origin without a path, query, or credentials.",
    );
  }
  return url.origin;
}

// Chrome host match patterns do not distinguish ports. Application logic does.
/** @param {string} origin */
export function pattern(origin) {
  const url = new URL(origin);
  return `${url.protocol}//${url.hostname}/*`;
}

/** @param {Connection} connection */
export function origins({ server, api }) {
  return [...new Set([pattern(server), pattern(api)])];
}

/** @returns {Promise<Config>} */
export async function getConfig() {
  const connection = parseConnection(await readLocal("connection"));
  const config = connection ?? defaults;
  return {
    server: config.server,
    api: config.api,
    connected:
      connection !== undefined &&
      (await chrome.permissions.contains({ origins: origins(config) })),
  };
}

/**
 * @param {string} path
 * @param {RequestInit} [init]
 * @param {Connection} [config] connection the caller resolved earlier
 * @returns {Promise<Response>}
 */
export async function apiFetch(path, init = {}, config) {
  const current = await getConfig();
  if (
    !current.connected ||
    (config !== undefined &&
      (config.api !== current.api || config.server !== current.server))
  ) {
    throw new Error("Connect your Warp server in extension options.");
  }
  const headers = new Headers(init.headers);
  if (init.body !== undefined && init.body !== null) {
    headers.set("Content-Type", "application/json");
  }
  /** @type {RequestInit} */
  const request = {
    ...init,
    headers,
    credentials: "include",
    redirect: "error",
  };
  const url = current.api + path;
  const response = await fetch(url, request);
  if (response.status !== 401) return response;
  const apiToken = parseApiToken(await readLocal("apiToken"));
  if (apiToken?.origin !== current.api) return response;
  headers.set("Authorization", `Bearer ${apiToken.value}`);
  return fetch(url, { ...request, credentials: "omit" });
}

/**
 * Reads a response body whose shape is unchecked.
 * @param {Response} response
 * @returns {Promise<unknown>}
 */
export async function readJson(response) {
  /** @type {unknown} */
  const body = await response.json();
  return body;
}

/**
 * @template {HTMLElement} T
 * @param {string} id
 * @param {new () => T} kind expected element class
 * @returns {T}
 */
export function byId(id, kind) {
  const element = document.getElementById(id);
  if (!(element instanceof kind)) {
    throw new TypeError(`Missing #${id} element.`);
  }
  return element;
}
