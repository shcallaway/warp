import { isPresent } from "@warp/shared";

import { config } from "./config";

export const tailnetAppOrigin = config.TAILNET_APP_URL;
export const tailnetApiOrigin = config.TAILNET_API_URL;

const extraAppOrigins = (config.EXTRA_APP_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim().replace(/\/$/, ""))
  .filter(Boolean);

/** Every browser origin allowed to call the API with credentials. */
export const appOrigins = [
  ...new Set([
    config.APP_URL,
    ...(isPresent(tailnetAppOrigin) ? [tailnetAppOrigin] : []),
    ...extraAppOrigins,
  ]),
];

export type Origins = { appUrl: string; apiUrl: string };

const tailnetApiHost = isPresent(tailnetApiOrigin)
  ? new URL(tailnetApiOrigin).host
  : undefined;

/** True when the request reached the API through its tailnet node. */
export function onTailnetApiHost(headers: Headers): boolean {
  return [headers.get("x-forwarded-host"), headers.get("host")].some(
    (host) => host?.split(",")[0]?.trim().toLowerCase() === tailnetApiHost,
  );
}

/** The UI and API base URLs that belong to the host this request arrived on. */
export function originsFor(headers: Headers): Origins {
  return isPresent(tailnetAppOrigin) &&
    isPresent(tailnetApiOrigin) &&
    onTailnetApiHost(headers)
    ? { appUrl: tailnetAppOrigin, apiUrl: tailnetApiOrigin }
    : { appUrl: config.APP_URL, apiUrl: config.API_URL };
}
