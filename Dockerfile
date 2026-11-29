# Production image for Live T map (PLAN 6.5c, docs/DEPLOY.md).
#
# Stage "app": the API and the live workers (vehicles, alerts, predictions,
# bikes), run with tsx like in development. docker-compose.prod.yml starts one
# container per process from this image with a different command.
# Stage "web": the built web app (web/dist), copied into the Caddy image.
#
# Node 20 as pinned by package.json engines (20.19+: Vite 8 needs it); Caddy 2.8.

FROM node:20.19.5-bookworm-slim AS app
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY api/package.json api/
COPY workers/package.json workers/
COPY web/package.json web/
# Dev dependencies too: tsx runs the TypeScript sources, and the web build needs Vite.
RUN npm ci --include=dev --no-audit --no-fund
COPY tsconfig.json tsconfig.base.json ./
COPY shared shared
COPY db db
COPY api api
COPY workers workers
COPY scripts scripts
# The API listens on all interfaces inside the container; only Caddy reaches it.
ENV API_HOST=0.0.0.0 API_PORT=3000 TILES_DIR=/data/tiles
EXPOSE 3000
CMD ["npx", "tsx", "api/src/server.ts"]

FROM app AS web-build
COPY web web
RUN npm run build -w web

FROM caddy:2.8.4-alpine AS web
COPY --from=web-build /app/web/dist /srv
COPY deploy/Caddyfile /etc/caddy/Caddyfile
