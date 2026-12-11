# warp

**Go-links your AI agents can manage.** Save a URL as `go/runbook`, share it with an organization, or ask an agent to create, find, and update shortcuts over MCP. Browser redirects use your signed-in session; agents use their own token.

This project is not the Warp terminal. If you want a tailnet-first go-links server, see [Tailscale golink](https://github.com/tailscale/golink). For a hosted option, see [Trotto](https://www.trot.to/).

## Quickstart

You need Docker Engine 28+ with Docker Compose v2 and OpenSSL. From a fresh clone, run:

```sh
# Generate local secrets. This refuses to overwrite an existing .env.
(umask 077; set -C
  printf 'POSTGRES_PASSWORD=%s\nBETTER_AUTH_SECRET=%s\nSETTINGS_ENCRYPTION_KEY=%s\n' \
    "$(openssl rand -hex 24)" "$(openssl rand -hex 32)" "$(openssl rand -base64 32)" > .env
)
docker compose up --build -d --wait
```

1. Open <http://localhost:5173> and enter an email address (e.g. `demo@example.com`). No mail is sent. Run `docker compose logs --tail=20 api` and open the one-time URL after `[local email] Sign in to warp` in that same browser. Don't share the logs or the URL.
2. Under **New link**, create `runbook` → `https://example.com/runbook`. For a shared link, first create an organization, then switch to **Team** and select the organization in the **New link** dialog.
3. With that browser session, open <http://localhost:5173/w/runbook>. To use `go` in the address bar, see below.

![Local magic-link sign-in](docs/sign-in.png)

![Personal links with search, sorting, and redirect activity](docs/personal-and-org-links.png)

![Team links with the edit dialog open](docs/team-link-editor.png)

Compose runs PostgreSQL, the API (including HTTP MCP at `/mcp`), and the web dashboard. The API applies migrations before it starts. Only the web port is published to your machine, on loopback. The local mail adapter prints live sign-in links; do not expose this stack or ship these logs. `docker compose down` stops it without removing your database volume.

## Chrome extension

1. With Bun installed, run `bun run build:extension` from the checkout.
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `extension/dist`.
3. In **Options**, leave **Server URL** as `http://localhost:5173` for Compose, or enter your deployed dashboard origin. Leave **API URL** blank unless your API is on a separate origin. Click **Connect** and approve access to the configured host(s).
4. Sign in to Warp in the same Chrome profile. Try `http://go/runbook` or `http://w/runbook`; specifying `http://` the first time prevents Chrome from treating the text as a search. Type `w` then Space for autocomplete. Pin Warp to open its link-search popup.

![Warp extension options connected to the local Compose server](docs/extension-options.png)

Optional **Browsing history** access enables daily and on-demand auto-link scans and history-assisted re-roll. Enable auto-links and add an Anthropic key in the dashboard, then use **Scan now** in the dashboard or popup. Only shortlisted candidates leave the browser. Optional **Page feedback** shows which link matched and where re-roll took you; it asks for access to all sites because links can land anywhere. The re-roll shortcut is **Control+Shift+W** on macOS and **Alt+Shift+W** elsewhere by default; change it at `chrome://extensions/shortcuts`. The popup can also re-roll the current tab.

The popup uses the signed-in browser session first, with a personal API token as a fallback for API calls. Shortcut navigation itself uses the browser session. For a custom build, set `WARP_EXTENSION_SERVER_URL` and optionally `WARP_EXTENSION_API_URL` when running `bun run build:extension`. These are public defaults embedded in the build, not credentials or permission grants. Keep personal builds with private origins private.

## Use `go` without a browser extension

**Default: use a browser keyword.** In Chrome or Edge, open **Settings → Search engine → Manage search engines and site search** (in Edge, look under **Address bar and search**). Add a site search named **warp** with shortcut `go` and URL `http://localhost:5173/w/%s`. Type `go`, press Tab, then type `runbook` and press Enter. This is `go runbook`, not literally `go/runbook`, and it needs no DNS or admin access. For a deployed instance, use your API origin in the template. Sign in in the same browser profile first.

**Optional: use a hosts entry or private DNS for literal `go/runbook`.** On a self-hosted HTTPS install, point `go` at your reverse proxy (e.g. `127.0.0.1 go` in your hosts file if the proxy runs on your machine). On that proxy, serve both web and API at `https://go`, with a certificate for `go` trusted by your browser. Set `APP_URL`, `API_URL`, and `VITE_API_URL` to `https://go` before building the web app. Route `/auth`, `/api`, `/w`, and `/mcp` to the API, `/` and dashboard assets to the web server, and rewrite bare shortcut paths such as `/runbook` to `/w/runbook` upstream. Reserve dashboard paths (e.g. `/accept-invitation/*`) from that rewrite. Use your real mail adapter and sign in at `https://go` so the browser sends the right cookie. Start by explicitly opening `https://go/runbook`; some browser setups still search for a bare `go/runbook` or disallow single-label hostnames. This option is separate from the loopback Compose quickstart.

## Manage links

Use **Personal** or **Team** to pick a scope. Search by shortcut, destination, description, or organization, and sort by shortcut, hits, or last used. Hits count redirects through warp; opening the destination directly does not count.

**Auto-links** stores the Anthropic key and limit for the authenticated candidate API (`POST /api/auto-links/candidates`). It does not collect history or run scans on its own: a separate client must submit candidates. The Chrome extension can submit shortlisted candidates when you grant history access.

## Give an agent access

In the dashboard, create an **API token** and store it as `WARP_TOKEN` in the environment that starts your client. It's shown only once. The examples below use the Streamable HTTP endpoint. For hosted instances use the HTTPS API origin instead of localhost.

**Claude Code**

```sh
claude mcp add --transport http --scope user warp http://localhost:5173/mcp \
  --header 'Authorization: Bearer ${WARP_TOKEN}'
```

**Cursor** — add to `~/.cursor/mcp.json`, then restart Cursor with `WARP_TOKEN` in its environment:

```json
{
  "mcpServers": {
    "warp": {
      "url": "http://localhost:5173/mcp",
      "headers": { "Authorization": "Bearer ${env:WARP_TOKEN}" }
    }
  }
}
```

Try: **“Create a personal go-link called `docs` for `https://example.com/docs`, then look it up.”** Use `search` to find operations, then `execute` with `create_link`, `list_links`, or `update_link`. To create a shared link, pass `orgId` for an organization you're a member of. For a stdio client, run `bun /absolute/path/to/warp/apps/mcp/src/index.ts` after installing dependencies. Set `WARP_TOKEN` and `WARP_API_URL=http://localhost:5173` in the child process environment.

A token can read and change whatever links its owner can. Treat it like a password; revoke it in the dashboard when done.

## Host it yourself

For production, run the API and web separately behind a TLS reverse proxy. The quickstart's loopback proxy is local-only; leave `LOCAL_API_PROXY` unset.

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

With Bun 1.4.4 installed, run `bun install --frozen-lockfile` and `bun run build`. Launch `bun apps/api/src/index.ts` and `bun apps/web/serve.ts` with the appropriate environment for each process. Set `ALLOW_SIGNUPS=false` before exposing an instance that should not enroll new users by email. Restrict enrollment at your OIDC provider if configured, rate-limit at the proxy, and restrict `/mcp` at the proxy where practical.

When email sign-ups are closed, Warp shows the same notice and returns the same successful link-request response for both existing and unknown addresses. Only existing users are sent a link. This avoids an explicit account-existence response, but email delivery (and its timing) can still differ. Links issued before closure cannot create accounts after closure.

## Checks

```sh
bun install --frozen-lockfile
bun run typecheck
bun run lint
bun run build
```

## License

[MIT](LICENSE). Provided as-is, without warranty or support. There is no hosted service or maintenance commitment. See [SECURITY.md](SECURITY.md) for private vulnerability reports.

### Optional OIDC, split hosting and telemetry

Magic-link sign-in is the default. To also enable OIDC, configure `OIDC_ISSUER`, `OIDC_JWKS_URL`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`. Register `<API_URL>/auth/callback/<OIDC_PROVIDER_ID>` with your provider (`OIDC_PROVIDER_ID` defaults to `oidc`). Use Authorization Code with PKCE, `client_secret_basic`, and an ID token with a verified email. On an existing installation, keep the provider ID and issuer unchanged so existing accounts continue to match. `OIDC_ONLY_EMAILS` is an optional, comma-separated list of addresses that must use SSO; it is not an enrollment allowlist.

For a second origin pair, set `TAILNET_APP_URL` and `TAILNET_API_URL` on the API and the corresponding `VITE_TAILNET_APP_URL` and `VITE_TAILNET_API_URL` at web build time. `BLOCKED_HOSTS` and `BLOCKED_PATHS` can keep a route (such as `/mcp` or `/mcp/*`) off specific ingress hosts; enforce the same policy at your reverse proxy. Set `HOST=0.0.0.0` for the API behind a production reverse proxy. Never enable `LOCAL_EMAIL_LOG` in production.

Telemetry is off by default. Configure `OTEL_EXPORTER_OTLP_ENDPOINT` or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` to send request status, method and timing as OTLP/HTTP traces. No link targets, headers or request bodies are exported.

The optional deployment workflow is off unless the repository Actions variable `DEPLOY_WARP` is `true`. The Vercel build reads `VITE_API_URL`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, and `VERCEL_TOKEN` from Actions secrets. The Railway services use the `railway-bundle` branch without checking in compiled assets. The web service selects `Dockerfile.web` with `RAILWAY_DOCKERFILE_PATH` and builds with its own `VITE_*` service variables. Local Compose does not use this workflow.
