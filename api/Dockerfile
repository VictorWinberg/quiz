# Quiz night on your own server: the quiz-night app (frontend/, a pinned git submodule) served by a
# Node + SQLite backend (node:sqlite, so no native modules).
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
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data NODE_NO_WARNINGS=1 \
    FRONTEND_DIR=/app/frontend PLATFORM_DIR=/app/platform ADMIN_DIR=/app/admin
WORKDIR /app
# The bundle is self-contained: no node_modules needed at runtime.
COPY --from=build --chown=node:node /app/dist/server.cjs ./server.cjs
# Only what the browser needs from the app. Its own server/ folder is not copied.
COPY frontend/index.html ./frontend/index.html
COPY frontend/css ./frontend/css
COPY frontend/js ./frontend/js
COPY frontend/img ./frontend/img
COPY frontend/fonts ./frontend/fonts
COPY frontend/vendor ./frontend/vendor
COPY platform ./platform
COPY admin ./admin
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 3000
VOLUME /data
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -q --spider http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "server.cjs"]
