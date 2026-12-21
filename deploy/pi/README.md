# Quiz night on the Raspberry Pi

One container, `quiz`, behind Traefik at `https://quiz.codies.se`. It serves the quiz-night app and its API from the same address. Traffic arrives through the Cloudflare Tunnel, so no DNS or Cloudflare change is needed.

Data: `/srv/data/quiz/quiz.db` (SQLite) and `/srv/data/quiz/uploads/` (pictures and songs), both on the SSD and covered by the Restic job.

## One-time setup

1. **Google sign-in.** In Google Cloud Console, an OAuth client ID of type "Web application" with `https://quiz.codies.se` (and `http://localhost:3000` for development) under Authorized JavaScript origins. No redirect URI and no client secret are needed.
2. **Image.** Push to `main` and wait for "Build and push image". It publishes `ghcr.io/victorwinberg/quiz`. Arcane's GHCR credential can pull the private package.
3. **On the Pi:**

   ```bash
   sudo mkdir -p /opt/stacks/quiz /srv/data/quiz
   sudo chown -R 1000:1000 /srv/data/quiz
   ```

   Copy `compose.yaml`, `update.sh` and `.env.example` (as `.env`) from this folder into `/opt/stacks/quiz/`, fill in `.env`, then `chmod 600 .env`.
4. **Start:** `docker compose up -d` in `/opt/stacks/quiz` (or from Arcane).
5. **Monitoring.** Add an HTTP check for `https://quiz.codies.se/api/health`.

### Replacing the earlier `quiz-api` stack

The first version ran as container `quiz-api` at `quiz-api.codies.se`. Replace its `compose.yaml` with this one and run `docker compose up -d --remove-orphans`. The database migrates itself (a copy is kept as `quiz.db.bak-v1`); its old quiz tables held test data only and are dropped. `SESSION_SECRET` and `ALLOWED_ORIGINS` in `.env` are no longer used.

## Updates and rollback

- Every push to `main` that touches the server or the app builds a new `latest` image. Nothing installs it by itself (Arcane auto-update does not pick this stack up). When the "Build and push image" workflow is green, run `ssh dev@ssh.codies.se /opt/stacks/quiz/update.sh`.
- `update.sh` (in this folder, copied to `/opt/stacks/quiz/`) pulls the image, restarts the container, waits up to three minutes for it to be healthy and removes old unused image layers. If the container does not come up, it prints the logs and fails.
- Rollback: set the image to a commit tag, for example `ghcr.io/victorwinberg/quiz:sha-<commit>`, add the label `com.getarcaneapp.arcane.updater=false` while it is pinned, and run `docker compose up -d`.
- A restart drops the live connections for a moment. Phones reconnect by themselves and games continue, since all game state is in the database.

## Rate limiting

Traefik limits each visitor address (as reported by Cloudflare) to 200 requests per second with a burst of 1000. It is generous because a whole office shares one address. The app adds its own caps: sign-in attempts, wrong game codes, new browsers per address, players per game, document sizes and upload space.

## Looking inside

The admin page at `https://quiz.codies.se/_admin/` shows what is stored and by whom. For anything else:

```bash
docker logs quiz --tail 50
```

```bash
sudo sqlite3 /srv/data/quiz/quiz.db '.tables'
```
