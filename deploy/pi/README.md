# Quiz API on the Raspberry Pi

One container, `quiz-api`, behind Traefik at `https://quiz-api.codies.se`. Traffic arrives through the Cloudflare Tunnel, so no DNS or Cloudflare change is needed.

Data: `/srv/data/quiz/quiz.db` (SQLite) and `/srv/data/quiz/uploads/` (images), both on the SSD and covered by the Restic job.

## One-time setup

1. **Google sign-in.** In Google Cloud Console, create an OAuth client ID of type "Web application". Authorized JavaScript origins: `https://victorwinberg.github.io`, `https://app.codies.se`, `http://localhost:5173`. No redirect URI and no client secret are needed. Set the consent screen to External and publish it (scopes: `openid email profile`).
2. **Image.** Push to `main` and wait for "Build and push API image". It publishes `ghcr.io/victorwinberg/quiz-api`. Arcane's GHCR credential can pull the private package.
3. **On the Pi:**

   ```bash
   sudo mkdir -p /opt/stacks/quiz /srv/data/quiz
   sudo chown -R 1000:1000 /srv/data/quiz
   ```

   Copy `compose.yaml` and `.env.example` (as `.env`) from this folder into `/opt/stacks/quiz/`, fill in `.env`, then `chmod 600 .env`.
4. **Start:** `docker compose up -d` in `/opt/stacks/quiz` (or from Arcane).
5. **Monitoring.** Add an HTTP check for `https://quiz-api.codies.se/v1/health`.

## Updates and rollback

- Every push to `main` that touches `api/` builds a new `latest` image. Arcane auto-update installs it. By hand: `docker compose pull && docker compose up -d`.
- Rollback: set the image to a commit tag, for example `ghcr.io/victorwinberg/quiz-api:sha-<commit>`, add the label `com.getarcaneapp.arcane.updater=false` while it is pinned, and run `docker compose up -d`.
- Before a schema migration the service copies `quiz.db` to `quiz.db.bak-v<n>`.
- A restart ends rounds that are in progress (they live in memory). Deploy outside quiz time.

## Adding another frontend

Add its origin to `ALLOWED_ORIGINS` in `.env` and to the Google OAuth client's JavaScript origins, then `docker compose up -d`. No code change. The frontend's contributors get no access to this stack.

## Rate limiting

Traefik limits each visitor address (as reported by Cloudflare) to 50 requests per second with a burst of 400. It is generous because a whole office shares one address. The app adds its own caps: sign-in attempts, wrong room codes, players per round, open rounds, messages per connection, and upload quotas.

## Looking inside

The admin page of the frontend shows what is stored and by whom. For anything else:

```bash
docker logs quiz-api --tail 50
sudo sqlite3 /srv/data/quiz/quiz.db '.tables'
```
