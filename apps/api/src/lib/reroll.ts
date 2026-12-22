import { type RerollSource, isPresent } from "@warp/shared";

import { closestSlugs } from "./fuzzy";

// Candidate ordering for a re-roll session (docs/reroll.md). The cycle is
// deterministic for stable inputs, so the cursor can simply be the count of
// events already recorded in the session:
//
//   original → shadow (same slug, other namespaces, resolution order minus
//   the winner) → neighbor (fuzzy/prefix slugs) → history (client shortlist)
//   → ai (cached per-session guesses) → wrap back to original.
//
// Deduped by URL, first occurrence wins — original at index 0 makes the
// wrap-home free and means re-rolling is always safe.

export interface RerollLink {
  slug: string;
  url: string;
  orgId: string | null;
  memberSince: Date | null;
}

export interface RerollCycleEntry {
  url: string;
  source: RerollSource;
}

const NEIGHBOR_LIMIT = 8;

/** Redirect-resolution order for one slug: personal first, then orgs by
 * oldest membership — mirrors resolvePrefixMatch's tie-break. */
function resolutionOrder(matches: RerollLink[]): RerollLink[] {
  return matches.toSorted((a, b) => {
    if (isPresent(a.orgId) !== isPresent(b.orgId))
      return isPresent(a.orgId) ? 1 : -1;
    return (a.memberSince?.getTime() ?? 0) - (b.memberSince?.getTime() ?? 0);
  });
}

export function buildRerollCycle(input: {
  slug: string;
  originalUrl: string;
  links: RerollLink[];
  historyUrls: string[];
  aiUrls: string[];
}): RerollCycleEntry[] {
  const cycle: RerollCycleEntry[] = [];
  const seen = new Set<string>();
  const push = (url: string, source: RerollSource) => {
    if (seen.has(url)) return;
    seen.add(url);
    cycle.push({ url, source });
  };

  push(input.originalUrl, "original");

  // Shadow: exact-slug links the resolver had to pick between. The first in
  // resolution order is what the redirect chose (its URL usually dedupes
  // against the original anyway); the rest were shadowed — strongest signal.
  const exact = resolutionOrder(
    input.links.filter((l) => l.slug === input.slug),
  );
  for (const l of exact) push(l.url, "shadow");

  // Neighbor: near-miss slugs, ranked by the same scoring as /api/suggest.
  // Multiple namespaces can hold a ranked slug; emit in resolution order.
  const bySlug = new Map<string, RerollLink[]>();
  for (const l of input.links) {
    if (l.slug === input.slug) continue;
    const group = bySlug.get(l.slug) ?? [];
    group.push(l);
    bySlug.set(l.slug, group);
  }
  for (const slug of closestSlugs(
    input.slug,
    [...bySlug.keys()],
    NEIGHBOR_LIMIT,
  )) {
    for (const l of resolutionOrder(bySlug.get(slug) ?? []))
      push(l.url, "neighbor");
  }

  for (const url of input.historyUrls) push(url, "history");
  for (const url of input.aiUrls) push(url, "ai");

  return cycle;
}
