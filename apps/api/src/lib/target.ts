/**
 * Build the final redirect target from a saved URL, the extra path typed
 * after the slug, and the raw query string (without the leading "?").
 *
 * If the saved URL contains a %s placeholder the extra path is substituted
 * there; otherwise it is appended as a path segment.
 */
export function buildTarget(
  base: string,
  rest: string,
  search: string,
): string {
  let target = base;
  const extra = rest.replace(/^\/+/, "");
  if (target.includes("%s")) {
    target = target.replace("%s", extra);
  } else if (extra) {
    target = `${target.replace(/\/+$/, "")}/${extra}`;
  }
  if (search) {
    target += (target.includes("?") ? "&" : "?") + search;
  }
  return target;
}
