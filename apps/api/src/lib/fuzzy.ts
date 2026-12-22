function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const curr = Array.from({ length: b.length + 1 }, () => 0);
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        (curr[j - 1] ?? 0) + 1,
        (prev[j] ?? 0) + 1,
        (prev[j - 1] ?? 0) + cost,
      );
    }
    prev = curr;
  }
  return prev[b.length] ?? 0;
}

/**
 * Score every slug against the typed input and return the ones within the
 * similarity threshold, best-first. Substring matches rank ahead of small
 * edit distances. Shared by `closestSlugs` (suggestion lists) and
 * `bestConfidentMatch` (auto-redirect).
 */
export function scoredSlugs(
  input: string,
  slugs: string[],
): { slug: string; score: number }[] {
  const needle = input.toLowerCase();
  return slugs
    .map((slug) => {
      const hay = slug.toLowerCase();
      let score: number;
      if (hay === needle) score = -1;
      else if (hay.startsWith(needle) || needle.startsWith(hay)) score = 0;
      else if (hay.includes(needle)) score = 0.5;
      else score = editDistance(needle, hay);
      return { slug, score };
    })
    .filter(({ score }) => score <= Math.max(2, Math.floor(needle.length / 2)))
    .toSorted((x, y) => x.score - y.score || x.slug.localeCompare(y.slug));
}

/**
 * Rank a user's slugs by similarity to the typed input. Substring matches
 * rank first, then small edit distances. Returns at most `limit` slugs.
 */
export function closestSlugs(
  input: string,
  slugs: string[],
  limit = 5,
): string[] {
  return scoredSlugs(input, [...new Set(slugs)])
    .slice(0, limit)
    .map(({ slug }) => slug);
}

/**
 * A single, unambiguous near-match for auto-redirect on the miss path. Only
 * returns a slug when the top match is a small typo (edit-distance score ≤ 1)
 * AND it is strictly better than the runner-up, so we never silently redirect
 * away from a genuinely new slug the user meant to create. Prefix/substring
 * completions (score ≤ 0.5) are already handled by the SQL prefix query
 * upstream, so in practice this fires on one-character typos (blg→blog).
 */
export function bestConfidentMatch(
  input: string,
  slugs: string[],
): string | null {
  const scored = scoredSlugs(input, slugs);
  const top = scored[0];
  if (!top || top.score > 1) return null;
  const runnerUp = scored[1];
  if (runnerUp && runnerUp.score - top.score < 1) return null;
  return top.slug;
}
