FROM oven/bun:1.4.4 AS dependencies
WORKDIR /app
COPY --chown=bun:bun . .
RUN chown bun:bun /app
USER bun
RUN bun install --frozen-lockfile

FROM dependencies AS api
ENV HOST=0.0.0.0
CMD ["sh", "-ec", "bun apps/api/src/db/migrate.ts && exec bun apps/api/src/index.ts"]

FROM api AS railway

FROM dependencies AS web-build
ARG VITE_API_URL=http://localhost:5173
RUN bun run --filter web build

FROM oven/bun:1.4.4 AS web
WORKDIR /app
COPY --from=web-build /app/apps/web/server/serve.ts /app/apps/web/server/serve.ts
COPY --from=web-build /app/apps/web/dist /app/apps/web/dist
USER bun
CMD ["bun", "apps/web/server/serve.ts"]

# Railway uses the final stage unless a target is specified.
FROM railway AS production
