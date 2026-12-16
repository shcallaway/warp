# Give an agent access

In the dashboard, create an **API token** and store it as `WARP_TOKEN` in the environment that starts your client. It's shown only once. The examples below use the Streamable HTTP endpoint. For hosted instances, use the HTTPS API origin instead of localhost, or the private API origin if the public host blocks `/mcp`.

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
