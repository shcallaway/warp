import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// --- Better Auth tables ---

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at").notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamp("created_at").notNull(),
  updatedAt: timestamp("updated_at").notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  // Added by the Better Auth organization plugin. warp ignores it on the
  // redirect path (resolution searches all memberships, not just the active
  // org); the dashboard may use it as a default only.
  activeOrganizationId: text("active_organization_id"),
});

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at"),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at").notNull(),
  updatedAt: timestamp("updated_at").notNull(),
});

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at"),
  updatedAt: timestamp("updated_at"),
});

// --- Better Auth organization plugin tables ---
// Shapes match better-auth 1.6.x (plugins/organization/organization.mjs);
// managed entirely through /auth/organization/* — warp never writes them.

export const organization = pgTable("organization", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  logo: text("logo"),
  metadata: text("metadata"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const member = pgTable(
  "member",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("member"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  // user_id is on the redirect hot path (membership subquery).
  (t) => [
    index("member_user_idx").on(t.userId),
    index("member_org_idx").on(t.organizationId),
  ],
);

export const invitation = pgTable("invitation", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  role: text("role"),
  status: text("status").notNull().default("pending"),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  inviterId: text("inviter_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
});

// --- App tables ---

export const links = pgTable(
  "links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Exactly one of user_id / org_id owns the link (see CHECK below).
    // Org links must NOT hang off user_id: removing a member or deleting a
    // user would cascade away links the org still depends on.
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    orgId: text("org_id").references(() => organization.id, {
      onDelete: "cascade",
    }),
    // Attribution on org links ("added by …"); null on personal links,
    // where user_id is the creator.
    createdBy: text("created_by").references(() => user.id, {
      onDelete: "set null",
    }),
    slug: text("slug").notNull(),
    url: text("url").notNull(),
    description: text("description"),
    // 'user' | 'auto' — auto rows were created by the auto-links pipeline.
    // Editing an auto link adopts it (origin flips to 'user'); deleting one
    // writes an auto_link_exclusions row so it is never recreated.
    origin: text("origin", { enum: ["user", "auto"] })
      .notNull()
      .default("user"),
    hits: integer("hits").notNull().default(0),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check("links_owner_check", sql`(user_id IS NULL) <> (org_id IS NULL)`),
    // Personal and org namespaces may hold the same slug on purpose
    // (a user's personal link shadows an org's at redirect time).
    uniqueIndex("links_user_slug_idx")
      .on(t.userId, t.slug)
      .where(sql`org_id IS NULL`),
    uniqueIndex("links_org_slug_idx")
      .on(t.orgId, t.slug)
      .where(sql`org_id IS NOT NULL`),
  ],
);

export const pats = pgTable("pats", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
});

export const userSettings = pgTable("user_settings", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  autoLinksEnabled: boolean("auto_links_enabled").notNull().default(false),
  maxAutoLinks: integer("max_auto_links").notNull().default(20),
  // AES-256-GCM ciphertext (see lib/crypto.ts); plaintext is never stored or
  // returned. last4 exists only so the UI can show "sk-ant-…abcd".
  anthropicKeyEncrypted: text("anthropic_key_encrypted"),
  anthropicKeyLast4: text("anthropic_key_last4"),
  anthropicKeyInvalid: boolean("anthropic_key_invalid")
    .notNull()
    .default(false),
  lastAutoRunAt: timestamp("last_auto_run_at", { withTimezone: true }),
});

// URLs the user rejected (deleted an auto link): never auto-create them again.
export const autoLinkExclusions = pgTable(
  "auto_link_exclusions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex("auto_excl_user_url_idx").on(t.userId, t.url)],
);

// --- Re-roll (docs/reroll.md) ---
// One session per go-link → hotkey-press sequence in a tab; one event per press.
// Strictly personal: offered URLs may come from org links the user belongs
// to, but the record of the re-roll belongs to the user who pressed the key.

export const rerollSessions = pgTable(
  "reroll_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Extension-generated UUID; unique per user so a forged value can't
    // collide across users. Never trusted as a PK.
    clientId: text("client_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    // The link the go-link resolved to, when identifiable; survives link
    // deletion for analysis.
    linkId: uuid("link_id").references(() => links.id, {
      onDelete: "set null",
    }),
    originalUrl: text("original_url").notNull(),
    // AI guesses, cached after the single per-session Anthropic call.
    // null = not attempted yet; [] = attempted, nothing usable.
    aiUrls: jsonb("ai_urls").$type<string[]>(),
    settledUrl: text("settled_url"),
    settledAt: timestamp("settled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("reroll_sessions_user_client_idx").on(t.userId, t.clientId),
    index("reroll_sessions_user_slug_idx").on(t.userId, t.slug),
  ],
);

export const rerollEvents = pgTable(
  "reroll_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => rerollSessions.id, { onDelete: "cascade" }),
    // Denormalized so analysis never needs the join.
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    position: integer("position").notNull(), // 1-based press count
    toUrl: text("to_url").notNull(),
    // 'original' (wrap) | 'shadow' | 'neighbor' | 'history' | 'ai'
    source: text("source").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("reroll_events_session_idx").on(t.sessionId),
    index("reroll_events_user_created_idx").on(t.userId, t.createdAt),
  ],
);

export type LinkRow = typeof links.$inferSelect;
export type NewLinkRow = typeof links.$inferInsert;
export type UserSettingsRow = typeof userSettings.$inferSelect;
