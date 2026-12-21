# Quiz

Runs [quiz-night](https://github.com/AmeliaLinnePin/quiz-night), a live multiplayer quiz, on a Raspberry Pi at `https://quiz.codies.se`.

- `frontend/`: the quiz-night app, a git submodule pinned to one commit. It is served unchanged.
- `platform/platform.js`: gives the app the interface it gets from Claude on claude.ai, backed by this server.
- `api/`: the server. Node 22, TypeScript, SQLite. Documents with access rules, Google sign-in for hosts, uploads with limits, live updates.
- `admin/`: a page showing what is stored and by whom (`/_admin/`).
- `docs/platform.md`: the access rules and how the pieces fit.
- `deploy/pi/`: the Pi stack and how to set it up.

Hosting needs a Google sign-in with a `@pinmeto.com` account. Joining a game needs only the code.

## Run locally

```bash
git submodule update --init
```

```bash
cd api && cp .env.example .env && npm install && npm run dev
```

Open http://localhost:3000. With `DEV_AUTH=1` the "Host login" box offers a sign-in without Google.

## Test

```bash
cd api && npm run typecheck && npm test
```

## Deploy

Pushing to `main` builds the image. The Pi pulls it itself; this repository holds no credentials for it. See `deploy/pi/README.md`, also for how to take in a new version of the app.

Commits and pull request titles follow Conventional Commits (`feat:`, `fix:`, `chore:`).
