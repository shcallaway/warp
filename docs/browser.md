# Browser setup

## Chrome extension

1. With Bun and the workspace dependencies installed, run `bun run build:extension` from the checkout.
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `extension/dist`.
3. In **Options**, leave **Server URL** as `http://localhost:5173` for Compose, or enter your deployed dashboard origin. Leave **API URL** blank unless your API is on a separate origin. Click **Connect** and approve access to the configured host(s).
4. Sign in to Warp in the same Chrome profile. Try `http://go/runbook` or `http://w/runbook`; specifying `http://` the first time prevents Chrome from treating the text as a search. Type `w` then Space for autocomplete. Pin Warp to open its link-search popup.

![Warp extension options connected to the local Compose server](extension-options.png)

Optional **Browsing history** access enables daily and on-demand auto-link scans and history-assisted re-roll. Enable auto-links and add an Anthropic key in the dashboard, then use **Scan now** in the dashboard or popup. Only shortlisted candidates leave the browser. Optional **Page feedback** shows which link matched and where re-roll took you; it asks for access to all sites because links can land anywhere. The re-roll shortcut is **Control+Shift+W** on macOS and **Alt+Shift+W** elsewhere by default; change it at `chrome://extensions/shortcuts`. The popup can also re-roll the current tab.

The popup uses the signed-in browser session first, with a personal API token as a fallback for API calls. Shortcut navigation itself uses the browser session. For a custom build, set `WARP_EXTENSION_SERVER_URL` and optionally `WARP_EXTENSION_API_URL` when running `bun run build:extension`. These are public defaults embedded in the build, not credentials or permission grants. Keep personal builds with private origins private.

## Use `go` without a browser extension

**Default: use a browser keyword.** In Chrome or Edge, open **Settings → Search engine → Manage search engines and site search** (in Edge, look under **Address bar and search**). Add a site search named **warp** with shortcut `go` and URL `http://localhost:5173/w/%s`. Type `go`, press Tab, then type `runbook` and press Enter. This is `go runbook`, not literally `go/runbook`, and it needs no DNS or admin access. For a deployed instance, use your API origin in the template. Sign in in the same browser profile first.

**Optional: use a hosts entry or private DNS for literal `go/runbook`.** On a self-hosted HTTPS install, point `go` at your reverse proxy (e.g. `127.0.0.1 go` in your hosts file if the proxy runs on your machine). On that proxy, serve both web and API at `https://go`, with a certificate for `go` trusted by your browser. Set `APP_URL`, `API_URL`, and `VITE_API_URL` to `https://go` before building the web app. Route `/auth`, `/api`, `/w`, and `/mcp` to the API, `/` and dashboard assets to the web server, and rewrite bare shortcut paths such as `/runbook` to `/w/runbook` upstream. Reserve dashboard paths (e.g. `/accept-invitation/*`) from that rewrite. Use your real mail adapter and sign in at `https://go` so the browser sends the right cookie. Start by explicitly opening `https://go/runbook`; some browser setups still search for a bare `go/runbook` or disallow single-label hostnames. This option is separate from the loopback Compose quickstart.

## Manage links

Use **Personal** or **Team** to pick a scope. Search by shortcut, destination, description, or organization, and sort by shortcut, hits, or last used. Hits count redirects through warp; opening the destination directly does not count.

**Auto-links** stores the Anthropic key and limit for the authenticated candidate API (`POST /api/auto-links/candidates`). It does not collect history or run scans on its own: a separate client must submit candidates. The Chrome extension can submit shortlisted candidates when you grant history access.
