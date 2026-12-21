# syntax=docker/dockerfile:1
# Base image pinned to an exact digest, so a changed upstream image can't slip in.
# Dependabot proposes updates (security patches included) as pull requests.

# Build on the native platform: the output is plain JS, so it works on any CPU.
FROM --platform=$BUILDPLATFORM node:25-bookworm-slim@sha256:81db02c4b671288a03915da9534dbd54f96d0e7c24d80ccc54f5b36b2e684370 AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/
# Empty stand-ins for two Node-only packages the voices' dependencies list (see stubs/README.md).
COPY stubs/ stubs/
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# Runtime: Node + two bundles. No node_modules needed (SQLite is built into Node).
FROM node:25-bookworm-slim@sha256:81db02c4b671288a03915da9534dbd54f96d0e7c24d80ccc54f5b36b2e684370
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATABASE_PATH=/data/golden-balls.db \
    WEB_DIST=/app/web
WORKDIR /app
COPY --from=build /app/server/dist ./server
COPY --from=build /app/web/dist ./web
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "--enable-source-maps", "server/server.js"]
