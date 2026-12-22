# Deploy warp

## Local Compose

Follow the [README quick start](../README.md#quick-start).

Compose runs PostgreSQL, the API (including HTTP MCP at `/mcp`), and the web dashboard. The API applies migrations before it starts. Only the web port is published to your machine, on loopback. The local mail adapter prints live sign-in links; do not expose this stack or ship these logs. `docker compose down` stops it without removing your database volume.

## Production

For production, run the API and web separately behind a TLS reverse proxy. The quick start's loopback proxy is local-only; leave `LOCAL_API_PROXY` unset.

| Setting | Purpose |
| --- | --- |
| `DATABASE_URL` | Private PostgreSQL connection string. Before starting the API, run `bun apps/api/src/db/migrate.ts` against the empty database. Back it up regularly. |
| `BETTER_AUTH_SECRET` | At least 32 characters, randomly generated. |
| `SETTINGS_ENCRYPTION_KEY` | 32 random bytes, base64-encoded. Back it up separately. |
| `APP_URL`, `API_URL` | Browser-visible HTTPS origins. Use one origin or sibling subdomains on the same site for session cookies. |
| `VITE_API_URL` | Same origin as `API_URL`, set **before** building the web app. |
| `ALLOW_SIGNUPS` | Boolean, defaults to `true`. Set `false` to prevent new accounts via email links. Existing users can still sign in by email, and the configured OIDC provider can still admit and provision users. |
| `RESEND_API_KEY`, `EMAIL_FROM` | Resend API key and a verified sender. Keep `LOCAL_EMAIL_LOG` off. |
| `HOST`, `PORT` | Set per process. API and web bind to loopback by default, on 3001 and 8080 respectively. |

With Bun 1.4.4 installed, run `bun install --frozen-lockfile` and `bun run build`. Launch `bun apps/api/src/index.ts` and `bun apps/web/server/serve.ts` with the appropriate environment for each process. Set `ALLOW_SIGNUPS=false` before exposing an instance that should not enroll new users by email. Restrict enrollment at your OIDC provider if configured, rate-limit at the proxy, and restrict `/mcp` at the proxy where practical.

When email sign-ups are closed, Warp shows the same notice and returns the same successful link-request response for both existing and unknown addresses. Only existing users are sent a link. This avoids an explicit account-existence response, but email delivery (and its timing) can still differ. Links issued before closure cannot create accounts after closure.

## Optional OIDC, split hosting and telemetry

Magic-link sign-in is the default. To also enable OIDC, configure `OIDC_ISSUER`, `OIDC_JWKS_URL`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`. Register `<API_URL>/auth/callback/<OIDC_PROVIDER_ID>` with your provider (`OIDC_PROVIDER_ID` defaults to `oidc`). Use Authorization Code with PKCE, `client_secret_basic`, and an ID token with a verified email. On an existing installation, keep the provider ID and issuer unchanged so existing accounts continue to match. `OIDC_ONLY_EMAILS` is an optional, comma-separated list of addresses that must use SSO; it is not an enrollment allowlist.

For a second origin pair, set `TAILNET_APP_URL` and `TAILNET_API_URL` on the API and the corresponding `VITE_TAILNET_APP_URL` and `VITE_TAILNET_API_URL` at web build time. `BLOCKED_HOSTS` and `BLOCKED_PATHS` can keep a route (such as `/mcp` or `/mcp/*`) off specific ingress hosts; enforce the same policy at your reverse proxy. Set `HOST=0.0.0.0` for the API behind a production reverse proxy. Never enable `LOCAL_EMAIL_LOG` in production.

Telemetry is off by default. Configure `OTEL_EXPORTER_OTLP_ENDPOINT` or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` to send request status, method and timing as OTLP/HTTP traces. No link targets, headers or request bodies are exported.

The optional deployment workflow is off unless the repository Actions variable `DEPLOY_WARP` is `true`. The Vercel build reads `VITE_API_URL`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, and `VERCEL_TOKEN` from Actions secrets. The Railway services use the `railway-bundle` branch without checking in compiled assets. The web service selects `Dockerfile.web` with `RAILWAY_DOCKERFILE_PATH` and builds with its own `VITE_*` service variables. Local Compose does not use this workflow.
