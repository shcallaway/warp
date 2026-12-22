import { targetUrlSchema } from "@warp/shared";
import { z } from "zod";

import { AnthropicAuthError } from "./naming";

// AI tier of the re-roll cycle (docs/reroll.md): guess the user's true
// intent for a slug after the deterministic tiers ran dry. Called at most
// once per re-roll session (the caller caches the result on the session
// row), paid for by the user's own key. Guessing, not reasoning → Haiku.
const ANTHROPIC_API = "https://api.anthropic.com/v1";
const MODEL = "claude-haiku-4-5-20251001";
const MAX_GUESSES = 3;

const anthropicResponseSchema = z.object({
  content: z.array(
    z.object({
      type: z.string(),
      input: z.object({ urls: z.unknown() }).optional(),
    }),
  ),
});

const GUESS_TOOL = {
  name: "guess_urls",
  description: "Return the most likely intended destination URLs.",
  input_schema: {
    type: "object",
    properties: {
      urls: {
        type: "array",
        items: {
          type: "string",
          description: "a complete, likely-to-exist http(s) URL",
        },
      },
    },
    required: ["urls"],
  },
} as const;

export interface GuessInput {
  slug: string;
  originalUrl: string;
  /** URLs already offered this session — the user rejected every one. */
  rejectedUrls: string[];
  /** Local-history shortlist for the slug (already offered via the history
   * tier, but their domains ground the guess). */
  historyUrls: string[];
  /** The user's saved link URLs — their world of domains. */
  userLinkUrls: string[];
}

function list(urls: string[]): string {
  return urls.length ? urls.map((u) => `- ${u}`).join("\n") : "(none)";
}

function buildPrompt(input: GuessInput): string {
  return [
    "A user of a go-links tool typed a short slug expecting to land on a",
    "specific page, but the link pointed somewhere else. They are pressing",
    '"re-roll" to cycle through guesses at their true intent. Every URL',
    "listed as rejected below was offered and re-rolled past — do NOT repeat",
    "any of them (or the original). Ground guesses in the user's own domains",
    "and history; prefer real, guessable URLs (docs.example.com, app",
    "dashboards, GitHub repos) over generic search pages.",
    "",
    `Slug typed: ${input.slug}`,
    `Original destination (wrong): ${input.originalUrl}`,
    "",
    "Rejected this session:",
    list(input.rejectedUrls),
    "",
    "From their browsing history for this slug:",
    list(input.historyUrls),
    "",
    "Their saved links (style/domain anchor):",
    list(input.userLinkUrls.slice(0, 50)),
    "",
    `Return up to ${MAX_GUESSES} URLs, most likely first.`,
  ].join("\n");
}

/** Returns up to 3 validated guesses; throws AnthropicAuthError on 401/403.
 * The caller treats any other failure as "no guesses" — a re-roll must
 * never surface an error page. */
export async function guessUrls(
  apiKey: string,
  input: GuessInput,
): Promise<string[]> {
  const res = await fetch(`${ANTHROPIC_API}/messages`, {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 512,
      tools: [GUESS_TOOL],
      tool_choice: { type: "tool", name: "guess_urls" },
      messages: [{ role: "user", content: buildPrompt(input) }],
    }),
  });
  if (res.status === 401 || res.status === 403) throw new AnthropicAuthError();
  if (!res.ok) throw new Error(`anthropic /messages failed: ${res.status}`);
  const body = anthropicResponseSchema.parse(await res.json());
  const toolUse = body.content.find((b) => b.type === "tool_use");
  const urls = toolUse?.input?.urls;
  const raw: unknown[] = Array.isArray(urls) ? urls : [];

  const rejected = new Set([input.originalUrl, ...input.rejectedUrls]);
  const guesses: string[] = [];
  for (const candidate of raw) {
    if (guesses.length >= MAX_GUESSES) break;
    const parsed = targetUrlSchema.safeParse(candidate);
    // No %s templates from the model — guesses must be concrete pages.
    if (!parsed.success || parsed.data.includes("%s")) continue;
    if (rejected.has(parsed.data) || guesses.includes(parsed.data)) continue;
    guesses.push(parsed.data);
  }
  return guesses;
}
