import { isPresent } from "@warp/shared";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { magicLink, organization } from "better-auth/plugins";
import { Resend } from "resend";
import { z } from "zod";

import { config, oidcEnabled } from "./config";
import { db } from "./db/client";
import * as schema from "./db/schema";
import { oidcPlugin, oidcOnlyEmail } from "./oidc";
import {
  appOrigins,
  onTailnetApiHost,
  tailnetApiOrigin,
  tailnetAppOrigin,
} from "./tailnet";

const signInBodySchema = z.object({ email: z.string() });

const resend = isPresent(config.RESEND_API_KEY)
  ? new Resend(config.RESEND_API_KEY)
  : null;
if (resend !== null && !isPresent(config.EMAIL_FROM))
  throw new Error("EMAIL_FROM is required with Resend");
if (
  config.LOCAL_EMAIL_LOG &&
  (config.HOST !== "127.0.0.1" ||
    [config.APP_URL, config.API_URL].some(
      (url) => !["localhost", "127.0.0.1"].includes(new URL(url).hostname),
    ))
) {
  throw new Error("LOCAL_EMAIL_LOG is only for local loopback development");
}

async function sendEmail(to: string, subject: string, text: string) {
  if (resend !== null && isPresent(config.EMAIL_FROM)) {
    const { error } = await resend.emails.send({
      from: config.EMAIL_FROM,
      to,
      subject,
      text,
    });
    if (error) throw new Error(`resend: ${error.message}`);
  } else if (config.LOCAL_EMAIL_LOG) {
    console.log(`[local email] ${subject}\n${text}`);
  } else {
    throw new Error("Email delivery is not configured");
  }
}

type AuthHost = {
  apiUrl: string;
  appUrl: string;
  cookieDomain?: string | undefined;
};

/**
 * One better-auth instance per API host. The public host sets a COOKIE_DOMAIN cookie, which a
 * browser drops when the API is reached on the tailnet host, so the tailnet instance uses
 * host-only cookies. Both share the DB and secret: a session from either validates in both.
 */
function createAuth(host: AuthHost) {
  return betterAuth({
    baseURL: host.apiUrl,
    basePath: "/auth",
    secret: config.BETTER_AUTH_SECRET,
    database: drizzleAdapter(db, { provider: "pg", schema }),
    trustedOrigins: [
      ...appOrigins,
      host.apiUrl,
      config.API_URL,
      ...(isPresent(tailnetApiOrigin) ? [tailnetApiOrigin] : []),
    ],
    session: {
      // Signed cookie cache keeps the redirect hot path off the database.
      cookieCache: { enabled: true, maxAge: 60 * 5 },
    },
    advanced: {
      useSecureCookies: host.apiUrl.startsWith("https"),
      ...(isPresent(host.cookieDomain)
        ? {
            crossSubDomainCookies: {
              enabled: true,
              domain: host.cookieDomain,
            },
          }
        : {}),
    },
    account: {
      accountLinking: {
        enabled: true,
        trustedProviders: oidcEnabled ? [config.OIDC_PROVIDER_ID] : [],
        requireLocalEmailVerified: false,
      },
    },
    hooks: {
      before: createAuthMiddleware((ctx) => {
        const signIn = signInBodySchema.safeParse(ctx.body);
        if (
          ctx.path === "/sign-in/magic-link" &&
          signIn.success &&
          oidcEnabled &&
          oidcOnlyEmail(signIn.data.email)
        )
          return Promise.reject(
            new APIError("FORBIDDEN", {
              message: "Use SSO to sign in with this address.",
            }),
          );
        return Promise.resolve();
      }),
    },
    plugins: [
      ...(oidcEnabled ? [oidcPlugin()] : []),
      organization({
        allowUserToCreateOrganization: true,
        organizationLimit: 5,
        cancelPendingInvitationsOnReInvite: true,
        sendInvitationEmail: async ({
          id,
          email,
          organization: org,
          inviter,
        }) => {
          const url = `${host.appUrl}/accept-invitation/${id}`;
          await sendEmail(
            email,
            `Join ${org.name} on Warp`,
            `${inviter.user.name || inviter.user.email} invited you to the ${org.name} organization on Warp.\n\nAccept the invitation:\n\n${url}\n\nThis invitation expires in 48 hours.`,
          );
        },
      }),
      magicLink({
        expiresIn: 60 * 15,
        disableSignUp: !config.ALLOW_SIGNUPS,
        sendMagicLink: async ({ email, url }, ctx) => {
          // Keep the request response the same for known and unknown addresses.
          // disableSignUp also protects verification of links issued before closure.
          if (!config.ALLOW_SIGNUPS) {
            const existing =
              await ctx?.context.internalAdapter.findUserByEmail(email);
            if (!existing) return;
          }
          await sendEmail(email, "Sign in to warp", url);
        },
      }),
    ],
  });
}

const auth = createAuth({
  apiUrl: config.API_URL,
  appUrl: config.APP_URL,
  cookieDomain: config.COOKIE_DOMAIN,
});
const tailnetAuth =
  isPresent(tailnetApiOrigin) && isPresent(tailnetAppOrigin)
    ? createAuth({ apiUrl: tailnetApiOrigin, appUrl: tailnetAppOrigin })
    : undefined;

/** The instance whose base URL and cookie scope match the host the request arrived on. */
export function authForRequest(headers: Headers) {
  return tailnetAuth && onTailnetApiHost(headers) ? tailnetAuth : auth;
}
