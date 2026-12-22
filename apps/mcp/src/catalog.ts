import { z } from "zod";

export interface OpContext {
  /** Calls the warp API with the caller's PAT attached; throws on non-2xx. */
  call: (path: string, init?: RequestInit) => Promise<unknown>;
}

export interface Operation {
  name: string;
  description: string;
  schema: z.ZodObject<z.ZodRawShape>;
  run: (input: unknown, ctx: OpContext) => Promise<unknown>;
}

interface OperationDefinition<S extends z.ZodObject<z.ZodRawShape>> {
  name: string;
  description: string;
  schema: S;
  run: (input: z.infer<S>, ctx: OpContext) => Promise<unknown>;
}

/** Keeps `run` typed by the operation's own schema; input is parsed once more here. */
function defineOperation<S extends z.ZodObject<z.ZodRawShape>>(
  def: OperationDefinition<S>,
): Operation {
  return {
    name: def.name,
    description: def.description,
    schema: def.schema,
    run: (input, ctx) => def.run(def.schema.parse(input), ctx),
  };
}

const slugField = z
  .string()
  .describe(
    "Short name typed after w/ — lowercase letters, numbers, dashes, underscores (e.g. 'gh', 'design-doc')",
  );

const urlField = z
  .string()
  .describe(
    "Target http(s) URL. May contain %s where extra path segments are substituted (e.g. https://www.npmjs.com/package/%s); otherwise extra path is appended",
  );

export const operations: Operation[] = [
  defineOperation({
    name: "list_links",
    description:
      "List the user's warp links (slug, url, description, hit count, last used), including links shared by organizations they belong to (those carry an org field with the org's id and name). Optionally filter with a substring query.",
    schema: z.object({
      q: z
        .string()
        .optional()
        .describe(
          "Optional case-insensitive filter on slug, url, or description",
        ),
    }),
    run: (input, ctx) =>
      ctx.call(
        `/api/links${input.q !== undefined && input.q !== "" ? `?q=${encodeURIComponent(input.q)}` : ""}`,
      ),
  }),
  defineOperation({
    name: "create_link",
    description:
      "Create a new warp link so w/<slug> redirects to the URL. Fails with 409 if the slug is taken.",
    schema: z.object({
      slug: slugField,
      url: urlField,
      description: z
        .string()
        .optional()
        .describe("Optional note shown on the dashboard"),
      orgId: z
        .string()
        .optional()
        .describe(
          "Create the link in this organization's shared namespace instead of the personal one (org ids appear on org links returned by list_links). The caller must be a member.",
        ),
    }),
    run: (input, ctx) =>
      ctx.call("/api/links", { method: "POST", body: JSON.stringify(input) }),
  }),
  defineOperation({
    name: "update_link",
    description:
      "Update an existing link's slug, url, or description by link id (get ids from list_links).",
    schema: z.object({
      id: z.string().describe("Link id (uuid) from list_links"),
      slug: slugField.optional(),
      url: urlField.optional(),
      description: z.string().nullable().optional(),
    }),
    run: ({ id, ...fields }, ctx) =>
      ctx.call(`/api/links/${id}`, {
        method: "PATCH",
        body: JSON.stringify(fields),
      }),
  }),
  defineOperation({
    name: "delete_link",
    description: "Delete a link by id (get ids from list_links).",
    schema: z.object({
      id: z.string().describe("Link id (uuid) from list_links"),
    }),
    run: ({ id }, ctx) => ctx.call(`/api/links/${id}`, { method: "DELETE" }),
  }),
  defineOperation({
    name: "suggest_slugs",
    description:
      "Given a slug that may not exist, return the closest matching slugs in the user's namespace (typo forgiveness).",
    schema: z.object({
      slug: z.string().describe("The slug to find near-matches for"),
    }),
    run: (input, ctx) =>
      ctx.call(`/api/suggest?slug=${encodeURIComponent(input.slug)}`),
  }),
];
