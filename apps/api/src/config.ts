import { z } from "zod";

const origin = z.url().transform((url) => new URL(url).origin);
const env = z.object({
  DATABASE_URL: z.url(),
  HOST: z.string().default("127.0.0.1"),
  COOKIE_DOMAIN: z.string().optional(),
  TAILNET_APP_URL: origin.optional(),
  TAILNET_API_URL: origin.optional(),
  EXTRA_APP_ORIGINS: z.string().optional(),
  BLOCKED_HOSTS: z.string().optional(),
  BLOCKED_PATHS: z.string().optional(),
  OIDC_ISSUER: origin.optional(),
  OIDC_JWKS_URL: z.url().optional(),
  OIDC_CLIENT_ID: z.string().min(1).optional(),
  OIDC_CLIENT_SECRET: z.string().min(1).optional(),
  OIDC_PROVIDER_ID: z
    .string()
    .regex(/^[a-z0-9_-]+$/)
    .default("oidc"),
  OIDC_LABEL: z.string().default("Continue with SSO"),
  OIDC_ONLY_EMAILS: z.string().optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  API_URL: origin.default("http://localhost:3001"),
  APP_URL: origin.default("http://localhost:5173"),
  BETTER_AUTH_SECRET: z.string().min(32),
  SETTINGS_ENCRYPTION_KEY: z
    .string()
    .refine(
      (value) => Buffer.from(value, "base64").length === 32,
      "Use 32 base64-encoded bytes",
    ),
  RESEND_API_KEY: z.string().min(1).optional(),
  EMAIL_FROM: z.string().min(1).optional(),
  ALLOW_SIGNUPS: z.stringbool().default(true),
  LOCAL_EMAIL_LOG: z.stringbool().default(false),
});

export const config = env.parse(process.env);

const oidc = [
  config.OIDC_ISSUER,
  config.OIDC_JWKS_URL,
  config.OIDC_CLIENT_ID,
  config.OIDC_CLIENT_SECRET,
];
if (oidc.some(Boolean) && !oidc.every(Boolean)) {
  throw new Error("Configure all four OIDC connection settings, or none");
}
if (Boolean(config.TAILNET_APP_URL) !== Boolean(config.TAILNET_API_URL)) {
  throw new Error("Configure both tailnet origins, or neither");
}
export const oidcEnabled = oidc.every(Boolean);
