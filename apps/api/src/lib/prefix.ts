import { isPresent } from "@warp/shared";
/**
 * Escape LIKE wildcards in a slug and append "%" to form a prefix pattern.
 * Slugs may contain "_" (a LIKE wildcard); Postgres' default escape
 * character for LIKE is backslash.
 */
export function likePrefixPattern(slug: string): string {
  return `${slug.replace(/[\\%_]/g, "\\$&")}%`;
}

/**
 * Pick the link a typed slug should resolve to, given the candidates whose
 * slugs start with it, drawn from the user's accessible union (personal
 * links have orgId null; org links carry the org and when the user joined
 * it):
 *
 * - an exact personal match always wins (personal shadows org),
 * - then an exact org match — several orgs defining the slug tie-break by
 *   oldest membership, so resolution is deterministic,
 * - otherwise a unique prefix expands (w/doc → w/docs); "unique" means
 *   one distinct slug — the same slug in personal and an org is one
 *   completion target, resolved by the exact-match rules above,
 * - anything else resolves to nothing (fall through to /new).
 */
export function resolvePrefixMatch<
  T extends { slug: string; orgId?: string | null; memberSince?: Date | null },
>(typed: string, candidates: T[]): T | undefined {
  const pickBySlug = (slug: string): T | undefined => {
    const matches = candidates.filter((c) => c.slug === slug);
    return (
      matches.find((c) => !isPresent(c.orgId)) ??
      matches.toSorted(
        (a, b) =>
          (a.memberSince?.getTime() ?? 0) - (b.memberSince?.getTime() ?? 0),
      )[0]
    );
  };

  if (candidates.some((c) => c.slug === typed)) return pickBySlug(typed);
  const slugs = new Set(candidates.map((c) => c.slug));
  const only = slugs.size === 1 ? candidates[0]?.slug : undefined;
  return only === undefined ? undefined : pickBySlug(only);
}
