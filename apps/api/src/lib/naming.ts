import { z } from "zod";
import { normalizeSlug, slugSchema } from "@warp/shared";

// Slug + description generation for auto-links. One batched call per run,
// paid for by the user's own Anthropic key. Naming, not reasoning → Haiku.
const ANTHROPIC_API = "https://api.anthropic.com/v1";
const MODEL = "claude-haiku-4-5-20251001";

export class AnthropicAuthError extends Error {
  constructor() {
    super("anthropic key rejected");
  }
}

export interface NamingCandidate {
  url: string;
  title: string;
  visitCount: number;
}

export interface NamedLink {
  url: string;
  slug: string;
  description: string;
}

export async function validateAnthropicKey(key: string): Promise<boolean> {
  const res = await fetch(`${ANTHROPIC_API}/models?limit=1`, {
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
  });
  if (res.status === 401 || res.status === 403) return false;
  if (!res.ok) throw new Error(`anthropic /models failed: ${res.status}`);
  return true;
}

const NAMING_TOOL = {
  name: "name_links",
  description: "Return a slug and description for each page.",
  input_schema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          properties: {
            url: { type: "string", description: "the page URL, verbatim" },
            slug: {
              type: "string",
              description:
                "lowercase, [a-z0-9-_], 2-12 chars, memorable — a word a human would guess",
            },
            description: {
              type: "string",
              description: "one short line, max 100 chars",
            },
          },
          required: ["url", "slug", "description"],
        },
      },
    },
    required: ["items"],
  },
} as const;

function buildPrompt(
  candidates: NamingCandidate[],
  existingSlugs: string[],
): string {
  const taken = existingSlugs.length ? existingSlugs.join(", ") : "(none yet)";
  const pages = candidates
    .map(
      (c, i) =>
        `${i + 1}. ${c.url}${c.title ? ` — "${c.title}"` : ""} — ${c.visitCount} visits`,
    )
    .join("\n");
  return [
    "You name short-link slugs for a personal go-links tool. The user types",
    "w/<slug> in their browser to open the page. Existing slugs — match their",
    `style and NEVER reuse or prefix-collide with them: ${taken}`,
    "",
    "For each page below, produce a slug (lowercase, letters/numbers/dashes/",
    "underscores, 2-12 chars, memorable — a word a human would guess, not an",
    "abbreviation dump) and a one-line description. Slugs must be unique",
    "within your answer.",
    "",
    pages,
  ].join("\n");
}

// Returns one entry per candidate the model named successfully; invalid or
// colliding slugs are dropped, not repaired — the next daily run retries.
const responseSchema = z.object({
  content: z.array(
    z.object({
      type: z.string(),
      input: z.object({ items: z.array(z.unknown()).optional() }).optional(),
    }),
  ),
});

const itemSchema = z.object({
  url: z.string(),
  slug: z.unknown(),
  description: z.unknown(),
});

export async function nameLinks(
  apiKey: string,
  candidates: NamingCandidate[],
  existingSlugs: string[],
): Promise<NamedLink[]> {
  const res = await fetch(`${ANTHROPIC_API}/messages`, {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 1024,
      tools: [NAMING_TOOL],
      tool_choice: { type: "tool", name: "name_links" },
      messages: [
        { role: "user", content: buildPrompt(candidates, existingSlugs) },
      ],
    }),
  });
  if (res.status === 401 || res.status === 403) throw new AnthropicAuthError();
  if (!res.ok) {
    throw new Error(`anthropic /messages failed: ${res.status}`);
  }
  const body = responseSchema.parse(await res.json());
  const toolUse = body.content.find((b) => b.type === "tool_use");
  const items = toolUse?.input?.items ?? [];

  const byUrl = new Map(candidates.map((c) => [c.url, c]));
  const taken = new Set(existingSlugs.map(normalizeSlug));
  const named: NamedLink[] = [];
  for (const item of items) {
    const parsed = itemSchema.safeParse(item);
    if (!parsed.success) continue;
    const raw = parsed.data;
    if (!byUrl.has(raw.url)) continue;
    const slug = slugSchema.safeParse(raw.slug);
    if (!slug.success || slug.data.length > 12 || taken.has(slug.data))
      continue;
    taken.add(slug.data);
    byUrl.delete(raw.url);
    named.push({
      url: raw.url,
      slug: slug.data,
      description:
        typeof raw.description === "string"
          ? raw.description.slice(0, 100)
          : "",
    });
  }
  return named;
}
