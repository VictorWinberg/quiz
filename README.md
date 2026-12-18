# Quiz

A live quiz service: a backend API that any frontend can use, and a small reference frontend.

- `api/`: the backend. Node 22, TypeScript, SQLite. Runs on a Raspberry Pi at `https://quiz-api.codies.se`.
- `web/`: a plain HTML frontend, deployed to GitHub Pages.
- `docs/api.md`: the API contract. Build other frontends against this.
- `deploy/pi/`: the Pi stack and how to set it up.

Creating and hosting a quiz needs a Google sign-in with a `@pinmeto.com` account. Joining a round needs only the room code and a nickname.

## Run locally

```bash
cd api
cp .env.example .env
npm install
npm run dev
```

```bash
cd web
python3 -m http.server 5173
```

Open http://localhost:5173. With `DEV_AUTH=1` the host page offers a sign-in without Google.

## Test

```bash
cd api
npm run typecheck
npm test
```

## Deploy

Pushing to `main` builds the API image (changes under `api/`) and publishes the frontend (changes under `web/`). The Pi pulls the image itself; this repository holds no credentials for it. See `deploy/pi/README.md`.

Commits and pull request titles follow Conventional Commits (`feat:`, `fix:`, `chore:`).
