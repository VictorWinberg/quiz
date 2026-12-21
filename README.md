# Quiz

Runs [quiz-night](https://github.com/AmeliaLinnePin/quiz-night), a live multiplayer quiz, on a Raspberry Pi at `https://quiz.codies.se`.

- `frontend/`: our copy of the quiz-night app (a git subtree of that repo), with our own host sign-in section and the admin page (`/_admin/`: what is stored and by whom). Its `server/` folder is not used here.
- `platform/platform.js`: gives the app the interface it gets from Claude on claude.ai, backed by this server.
- `api/`: the server. Node 22, TypeScript, SQLite. Documents with access rules, Google sign-in for hosts, uploads with limits, live updates.
- `docs/platform.md`: the access rules and how the pieces fit.
- `deploy/pi/`: the Pi stack and how to set it up.

Hosting needs a Google sign-in with a `@pinmeto.com` account. Joining a game needs only the code.

## Run locally

```bash
cd api && cp .env.example .env && npm install && npm run dev
```

Open http://localhost:3000. With `DEV_AUTH=1` the "Host login" box offers a sign-in without Google.

## Production build

In development the server serves `frontend/` as it is. The Docker image instead holds a built copy, made by `api/scripts/build-web.mjs` with esbuild: one minified script and one stylesheet for the app and the same for the admin page, each with a hash of its content in the file name (`assets/main-3F9A1C2B.js`). Those files are cached forever, and the page itself is never cached, so a deploy cannot mix old scripts with a new page.

```bash
cd api && npm run build:web
```

writes the build to `web-dist/`. To run the server on it: `FRONTEND_DIR=../web-dist npm run dev`.

## Test

```bash
cd api && npm run typecheck && npm test
```

## Deploy

Pushing to `main` builds the image. The Pi pulls it itself; this repository holds no credentials for it. See `deploy/pi/README.md`.

## Taking in changes from the quiz-night repo

`frontend/` was copied in with `git subtree`, so later changes there can be merged:

```bash
git subtree pull --prefix=frontend https://github.com/AmeliaLinnePin/quiz-night.git main --squash
```

Expect conflicts in the files changed here: `frontend/index.html`, `frontend/js/main.js` (`showHostLogin`) and `frontend/css/home.css` (host sign-in).

Commits and pull request titles follow Conventional Commits (`feat:`, `fix:`, `chore:`).
