# warp

warp is a go-links server for people and AI agents to save, find, and share short URLs; it's not the Warp terminal.

[![CI](https://github.com/shcallaway/warp/actions/workflows/ci.yml/badge.svg)](https://github.com/shcallaway/warp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

![The warp dashboard showing personal go-links and one redirect for w/runbook](docs/personal-and-org-links.png)

[Try it locally with Docker Compose](#quick-start).

## Quick start

From a checkout, you'll need Docker Engine 28+, Docker Compose v2, and OpenSSL. You don't need a service account, API token, or private package registry to run it locally.

```sh
# Generate local secrets without overwriting an existing .env.
(umask 077; set -C
  printf 'POSTGRES_PASSWORD=%s\nBETTER_AUTH_SECRET=%s\nSETTINGS_ENCRYPTION_KEY=%s\n' \
    "$(openssl rand -hex 24)" "$(openssl rand -hex 32)" "$(openssl rand -base64 32)" > .env
) && docker compose up --build -d --wait
```

Open <http://localhost:5173> and enter `demo@example.com`. Run `docker compose logs --tail=20 api` and open the one-time URL after `[local email] Sign in to warp` in the same browser. No mail is sent. Don't share the logs or the URL. Use `docker compose down` to stop the stack and keep its data.

## Usage

- **Open a shortcut.** Under **New link**, save `runbook` → `https://example.com/runbook`. In the same signed-in browser, open <http://localhost:5173/w/runbook>. warp returns `302` with `Location: https://example.com/runbook` and adds one hit to `w/runbook`.
- **Share a shortcut.** Create an organization, switch to **Team**, then select the organization in **New link**. A saved `handbook` link appears as `w/handbook` with the organization name in the [team view](docs/team-link-editor.png).
- **Check the API.** `curl -fsS http://localhost:5173/health` returns `{"ok":true}`. `curl -sS http://localhost:5173/api/links` without a session or token returns HTTP `401` with `{"error":"unauthorized"}`.

See [browser setup](docs/browser.md) for `go/runbook` in the address bar and [agent setup](docs/agents.md) for Claude Code, Cursor, and stdio MCP.

## How it works

The dashboard and Chrome extension use the same API, which stores personal and organization links in PostgreSQL. Browser redirects use a signed-in session. Agents use a personal API token to find, create, and update links through MCP at `/mcp`. The [browser guide](docs/browser.md#manage-links) covers search, sorting, redirect counts, and history-assisted auto-links.

## Limitations

- Browser redirects require a signed-in session. Literal `go/runbook` needs the Chrome extension or a private DNS or hosts setup. A browser keyword alone gives you `go runbook`.
- Auto-links needs an Anthropic key and a separate client to submit candidates. The server does not scan your browsing history.
- A personal API token can read and change any links its owner can. Revoke it when you're done.
- The [Compose setup](docs/deployment.md#local-compose) is for loopback only and logs live sign-in links. There is no public hosted service or support commitment. See [Tailscale golink](https://github.com/tailscale/golink) for a tailnet-first server or [Trotto](https://www.trot.to/) for a hosted option.

## Configuration

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Private PostgreSQL connection string. |
| `BETTER_AUTH_SECRET` | Random secret of at least 32 characters. |
| `SETTINGS_ENCRYPTION_KEY` | 32 random bytes, base64-encoded. |
| `APP_URL`, `API_URL`, `VITE_API_URL` | Browser-visible origins. Set `VITE_API_URL` to `API_URL` before building the web app. |
| `ALLOW_SIGNUPS` | Set `false` to close new email sign-ups. Existing email and configured OIDC sign-in still work. |
| `RESEND_API_KEY`, `EMAIL_FROM` | Delivery credentials and verified sender for email links. |

See the [deployment guide](docs/deployment.md) for migrations, TLS, OIDC, split hosting, and telemetry. Report vulnerabilities privately; see [SECURITY.md](SECURITY.md).

## Development

With Bun 1.4.4:

```sh
bun install --frozen-lockfile
bun run typecheck && bun run lint && bun run build
```

PRs welcome; open an issue first for big changes. See [CI](https://github.com/shcallaway/warp/actions/workflows/ci.yml).

## Status

Actively maintained.

---

Built by [Sherwood Callaway](https://sherwoodcallaway.com). [MIT licensed](LICENSE).
