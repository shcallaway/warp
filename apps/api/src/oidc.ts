import { isPresent } from "@warp/shared";
import { genericOAuth } from "better-auth/plugins";
import { createRemoteJWKSet, jwtVerify } from "jose";

import { config } from "./config";

/** Gmail ignores dots and +tags; other domains compare case-insensitively. */
function canonicalEmail(email: string): string {
  const normalized = email.trim().toLowerCase();
  const at = normalized.lastIndexOf("@");
  if (at < 0) return normalized;
  const local = normalized.slice(0, at);
  const domain = normalized.slice(at + 1);
  if (domain !== "gmail.com" && domain !== "googlemail.com") return normalized;
  return `${local.split("+")[0]?.replace(/\./g, "")}@gmail.com`;
}

const oidcOnly = new Set(
  (config.OIDC_ONLY_EMAILS ?? "")
    .split(",")
    .map(canonicalEmail)
    .filter(Boolean),
);
export const oidcOnlyEmail = (email: string) =>
  oidcOnly.has(canonicalEmail(email));

/**
 * Verifies the id_token (RS256 signature against the issuer's JWKS, issuer,
 * audience = our client id, expiry). better-auth 1.6 genericOAuth only decodes
 * it, so the app checks it itself before trusting any claim.
 */
async function verifiedClaims(
  idToken: string | undefined,
  issuer: string,
  clientId: string,
  jwks: ReturnType<typeof createRemoteJWKSet>,
): Promise<Record<string, unknown> | null> {
  if (!isPresent(idToken)) return null;
  try {
    const { payload } = await jwtVerify(idToken, jwks, {
      issuer,
      audience: clientId,
      requiredClaims: ["exp", "sub"],
    });
    return payload;
  } catch (err) {
    console.error(
      "OIDC id_token verification failed",
      err instanceof Error ? err.name : "Unknown error",
    );
    return null;
  }
}

/** Maps verified id_token claims to better-auth user info (null = refuse). */
function userInfo(claims: Record<string, unknown> | null) {
  if (
    !claims ||
    typeof claims.sub !== "string" ||
    !claims.sub ||
    typeof claims.email !== "string" ||
    claims.email_verified !== true
  )
    return null;
  const email = claims.email.trim().toLowerCase();
  if (!email) return null;
  return {
    // better-auth derives the account id from `sub` for OIDC providers; without
    // it the callback fails with unable_to_get_user_info.
    sub: claims.sub,
    id: claims.sub,
    email,
    emailVerified: true,
    name: typeof claims.name === "string" ? claims.name : claims.email,
    image: typeof claims.picture === "string" ? claims.picture : undefined,
  };
}

export function oidcPlugin() {
  const {
    OIDC_ISSUER: issuer,
    OIDC_JWKS_URL: jwksUrl,
    OIDC_CLIENT_ID: clientId,
    OIDC_CLIENT_SECRET: clientSecret,
  } = config;
  if (
    !isPresent(issuer) ||
    !isPresent(jwksUrl) ||
    !isPresent(clientId) ||
    !isPresent(clientSecret)
  )
    throw new Error("Incomplete OIDC settings");
  const jwks = createRemoteJWKSet(new URL(jwksUrl));
  return genericOAuth({
    config: [
      {
        providerId: config.OIDC_PROVIDER_ID,
        discoveryUrl: `${issuer}/.well-known/openid-configuration`,
        clientId: clientId,
        clientSecret: clientSecret,
        // Use client_secret_basic for confidential clients.
        authentication: "basic",
        scopes: ["openid", "profile", "email"],
        pkce: true,
        overrideUserInfo: false,
        getUserInfo: async (tokens) =>
          userInfo(
            await verifiedClaims(tokens.idToken, issuer, clientId, jwks),
          ),
      },
    ],
  });
}
