# Quiz night on your own server: the quiz-night app (frontend/) served by a
# Node + SQLite backend (node:sqlite, so no native modules).
# Built for linux/arm64 (Raspberry Pi) by .github/workflows/docker.yml, with the repo root as context.
# The build stage runs on the CI machine's own platform (the output is plain JavaScript),
# so only the tiny runtime stage needs arm64 emulation.
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /src/api
COPY api/package.json api/package-lock.json ./
RUN npm ci
COPY api/ ./
COPY frontend/ ../frontend/
COPY platform/ ../platform/
# The server as one file, and the app as minified files with hashed names (../web-dist)
RUN npm run build && npm run build:web

FROM node:22-alpine
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data NODE_NO_WARNINGS=1 \
    FRONTEND_DIR=/app/frontend PLATFORM_DIR=/app/platform ADMIN_DIR=/app/admin
WORKDIR /app
# The bundle is self-contained: no node_modules needed at runtime.
COPY --from=build --chown=node:node /src/api/dist/server.cjs ./server.cjs
# Only the built app. Its sources and its own server/ folder are not in the image.
COPY --from=build /src/web-dist ./frontend
COPY platform ./platform
COPY admin ./admin
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 3000
VOLUME /data
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -q --spider http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "server.cjs"]
