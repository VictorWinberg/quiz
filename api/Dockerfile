# Quiz API: Node + SQLite (node:sqlite, so no native modules).
# Built for linux/arm64 (Raspberry Pi) by .github/workflows/docker.yml, with the repo root as context.
# The build stage runs on the CI machine's own platform (the output is plain JavaScript),
# so only the tiny runtime stage needs arm64 emulation.
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /app
COPY api/package.json api/package-lock.json ./
RUN npm ci
COPY api/ ./
RUN npm run build

FROM node:22-alpine
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data DOCS_FILE=/app/api.md NODE_NO_WARNINGS=1
WORKDIR /app
# The bundle is self-contained: no node_modules needed at runtime.
COPY --from=build --chown=node:node /app/dist/server.cjs ./server.cjs
COPY --chown=node:node docs/api.md ./api.md
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 3000
VOLUME /data
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -q --spider http://127.0.0.1:3000/v1/health || exit 1
CMD ["node", "server.cjs"]
