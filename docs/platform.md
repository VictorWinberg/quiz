# How the server stands in for the Claude artifact platform

The quiz-night app (in `frontend/`) talks to one object, `window.claude`, with four parts: `db`, `user`, `assets` and `room`. On claude.ai, Claude provides it. Here, `platform/platform.js` provides it on top of this server's `/api/` calls. The app's code is the same in both places, apart from the host sign-in section described at the end.

The app trusts the platform to keep data apart. On this server those rules are enforced in `api/src/store.ts`, never in the browser.

## Who is who

- **Every browser** gets an anonymous id in an HttpOnly cookie on its first visit. That is all a player needs.
- **Hosts** sign in with Google. Only verified accounts of the Workspace domain in `ALLOWED_HD` get in. A signed-in browser's id is the host's id, so a host is the same person on every device.
- **Admins** are the hosts listed in `ADMIN_EMAILS`.

## Documents (`db`)

| Path | Read | Write |
| --- | --- | --- |
| `quizzes/<id>` | The host who owns it | The host who owns it |
| `games/<code>` | Anyone who has the code | The host who created it. Its `host` field must be that host's id |
| `players/<id>` | That player, and the host of the game in its `game` field | That player only |

Queries: a host can list their own quizzes, their own games (`where('host', '==', <own id>)`) and the players of a game they host (`where('game', '==', <code>)`). Nothing else can be listed.

A player record must name an existing game (or `'left'`). Sizes are capped: 512 kB per quiz, 1 MB per game, 16 kB per player.

## Live updates (`onSnapshot`, `room`)

One Server-Sent Events connection per page (`/api/events`). The page tells the server what it watches (`/api/watch`); each entry is checked with the read rules above. A change is announced, by path only, to the connections watching it. The page then reads the document through the normal, checked call.

Room messages travel inside one game: `g` from the game's host to its players, `a` from a player of the game to its host. Anything else is dropped.

## Uploads (`assets`)

Hosts only. JPEG, PNG, GIF, WebP and MP4, recognised from the file's bytes. Served at `/_blob/<id>` with range support. An upload is kept while one of its owner's quizzes mentions its id; otherwise it is removed after a day.

## What the server cannot check

The app scores games in the host's browser and measures answer time on each phone. A player can therefore send a faster time than the truth. Right answers and other players' answers are not readable by players.

## Differences from the quiz-night repo

`frontend/` is a copy of the quiz-night app with two changes. First, the "Host login" box with an admin password is replaced by a host sign-in section (`#hostLogin` and `#hostOut` in `index.html`, `showHostLogin()` in `js/main.js`, styles in `css/home.css`). The page calls two extra functions on `user`:

- `user.renderLogin(slot, onStatus)` draws the Google button and reloads the page after sign-in.
- `user.profile()` returns `{ email, admin }` for the signed-in host.

Second, it has an admin page: `admin.html`, `js/admin.js` and `css/admin.css`. The API server serves it at `/_admin/`; it is not part of the claude.ai artifact. It calls `/api/admin/*` directly and reuses the app's `base.css`, `util.js`, `quiz.js` and `views.js`.

Compared with the app's own `server/platform.js` (not used here):

- Cookie identity instead of a token in `localStorage`.
- Google sign-in instead of a shared admin password.
- Watches are registered with the server, instead of every browser hearing about every change.
