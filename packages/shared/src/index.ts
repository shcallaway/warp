import { z } from "zod";

import {
  MAX_DESCRIPTION_LENGTH,
  MAX_SLUG_LENGTH,
  MAX_TARGET_URL_LENGTH,
} from "./constants";

export * from "./constants";

export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-_]*$/;

export function normalizeSlug(raw: string): string {
  return raw.trim().toLowerCase();
}

export const slugSchema = z
  .string()
  .min(1)
  .max(MAX_SLUG_LENGTH)
  .transform(normalizeSlug)
  .refine((s) => SLUG_PATTERN.test(s), {
    message: "slug must be letters, numbers, dashes, or underscores",
  });

export const targetUrlSchema = z
  .string()
  .min(1)
  .max(MAX_TARGET_URL_LENGTH)
  .refine(
    (value) => {
      try {
        // Allow %s templates anywhere in the URL, including the host-adjacent path.
        const probe = value.replaceAll("%s", "template");
        const url = new URL(probe);
        return url.protocol === "http:" || url.protocol === "https:";
      } catch {
        return false;
      }
    },
    { message: "must be a valid http(s) URL" },
  );

export const createLinkSchema = z.object({
  slug: slugSchema,
  url: targetUrlSchema,
  description: z.string().max(MAX_DESCRIPTION_LENGTH).nullish(),
  // Omitted/null → personal link; set → owned by that org (caller must be
  // a member). Links never move between namespaces after creation.
  orgId: z.string().min(1).max(64).nullish(),
});

export const updateLinkSchema = z
  .object({
    slug: slugSchema,
    url: targetUrlSchema,
    description: z.string().max(MAX_DESCRIPTION_LENGTH).nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: "no fields to update" });

export type CreateLinkInput = z.infer<typeof createLinkSchema>;
export type UpdateLinkInput = z.infer<typeof updateLinkSchema>;

export interface Link {
  id: string;
  slug: string;
  url: string;
  description: string | null;
  origin: "user" | "auto";
  /** Owning org, or null for a personal link. */
  org: { id: string; name: string } | null;
  /** Attribution on org links; null on personal links. */
  createdBy: { id: string; name: string } | null;
  hits: number;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// --- Auto-links ---

export const updateSettingsSchema = z
  .object({
    autoLinksEnabled: z.boolean(),
    maxAutoLinks: z.number().int().min(1).max(100),
    // Write-only: accepted here, never echoed back by the API.
    anthropicApiKey: z.string().min(1).max(500),
    removeAnthropicKey: z.literal(true),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: "no fields to update" });

export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;

export interface Settings {
  autoLinksEnabled: boolean;
  maxAutoLinks: number;
  hasAnthropicKey: boolean;
  anthropicKeyLast4: string | null;
  anthropicKeyInvalid: boolean;
  lastAutoRunAt: string | null;
}

export interface LinkSuggestion {
  id: string;
  slug: string;
  url: string;
  org: { id: string; name: string } | null;
}

// --- Re-roll (docs/reroll.md) ---

export const rerollRequestSchema = z.object({
  // Extension-generated UUID; scoped (user_id, client_id) server-side.
  sessionId: z.string().min(8).max(64),
  slug: slugSchema,
  originalUrl: targetUrlSchema,
  historyCandidates: z
    .array(
      z.object({
        url: targetUrlSchema,
        title: z.string().max(300).default(""),
        visitCount: z.number().int().min(0).default(0),
      }),
    )
    .max(10)
    .default([]),
});

export type RerollRequestInput = z.infer<typeof rerollRequestSchema>;

export type RerollSource =
  | "original"
  | "shadow"
  | "neighbor"
  | "history"
  | "ai";

export interface RerollResponse {
  url: string;
  source: RerollSource;
  position: number;
}

export const autoLinkCandidatesSchema = z.object({
  candidates: z
    .array(
      z.object({
        url: targetUrlSchema,
        title: z.string().max(300).default(""),
        visitCount: z.number().int().min(0).default(0),
        distinctDays: z.number().int().min(0).default(0),
      }),
    )
    .min(1)
    .max(10),
});

export type AutoLinkCandidatesInput = z.infer<typeof autoLinkCandidatesSchema>;
