# What the server allows

The app (in `frontend/`) reaches the server only through `frontend/js/api.js`, which calls `/api/`. It offers the app four things: `db` (documents), `user` (identity and sign-in), `assets` (uploads) and `room` (nudges between host and players).

The game logic runs in the browser, so the server's job is to keep data apart. The rules below are enforced in `api/src/store.ts`, never in the browser.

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

## Where the app came from

`frontend/` started as a copy of the [quiz-night](https://github.com/AmeliaLinnePin/quiz-night) app, which runs as a Claude artifact and talks to a `window.claude` object. Here that layer is the module `js/api.js`, the password box is a Google sign-in section, there is an admin page (`admin.html`, served at `/_admin/`), and the code for claude.ai and for the app's own Python server is removed. Changes from that repo can still be merged with `git subtree pull`, but expect conflicts in `js/main.js`, `js/state.js`, `js/util.js` and `index.html`.
