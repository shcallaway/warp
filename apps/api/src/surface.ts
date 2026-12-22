import { isPresent } from "@warp/shared";
import { createMiddleware } from "hono/factory";

import { config } from "./config";

function list(value?: string) {
  return (value ?? "")
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
}

export function blockSurface() {
  const hosts = list(config.BLOCKED_HOSTS);
  const paths = list(config.BLOCKED_PATHS);
  if (
    Boolean(hosts.length) !== Boolean(paths.length) ||
    hosts.some((host) => !/^(\*\.)?[a-z0-9][a-z0-9.-]*$/.test(host)) ||
    paths.some(
      (path) => !/^\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*(?:\/\*)?$/.test(path),
    )
  ) {
    throw new Error("Configure valid BLOCKED_HOSTS and BLOCKED_PATHS together");
  }
  return createMiddleware(async (c, next) => {
    if (!hosts.length) return next();
    const host = (c.req.header("host") ?? "")
      .toLowerCase()
      .replace(/:\d+$/, "")
      .replace(/\.$/, "");
    if (
      !hosts.some(
        (entry) =>
          entry === host ||
          (entry.startsWith("*.") && host.endsWith(entry.slice(1))),
      )
    )
      return next();
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(c.req.url).pathname)
        .toLowerCase()
        .replace(/\\/g, "/");
    } catch {
      return c.body(null, 404);
    }
    const normalized: string[] = [];
    for (const part of pathname.split("/")) {
      if (part === "..") normalized.pop();
      else if (part && part !== ".") normalized.push(part);
    }
    const path = `/${normalized.join("/")}`;
    if (
      paths.some((entry) => {
        const prefix = entry.endsWith("/*") ? entry.slice(0, -2) : undefined;
        return isPresent(prefix)
          ? path === prefix || path.startsWith(`${prefix}/`)
          : path === entry;
      })
    )
      return c.body(null, 404);
    return next();
  });
}
