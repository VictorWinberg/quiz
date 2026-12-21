# Quiz night: the app

The pages people see: the home page, the quiz editor, the host's big screen, the player's phone and the admin page. Plain HTML, CSS and JavaScript modules, no framework. One small library, `vendor/qrcode.min.js`, draws QR codes.

It started as a copy of [quiz-night](https://github.com/AmeliaLinnePin/quiz-night) by Amelia Linné, which runs as a Claude artifact. This copy talks to our own server instead and no longer runs on claude.ai. See the root `README.md` for how to run it and `docs/api.md` for what the server allows.

## How it talks to the server

Only `js/api.js` makes requests. `main.js` calls `connectToServer()` at start and puts the result in `platform` (in `state.js`), which the other modules use:

- `platform.db`: documents. `db.doc('quizzes/<id>')` and `db.collection('players').where('game', '==', code)` with `get`, `set`, `delete` and `onSnapshot` (called again on every change).
- `platform.user`: `id()`, `canEdit()` (signed in as a host), `profile()`, `renderLogin()`, `logout()`.
- `platform.assets`: `upload(file)`, for signed-in hosts only.
- `platform.room`: `emit` and `on` for the nudges "game changed" (host) and "I answered" (player).

The game runs in the host's browser: it writes the game document, players write their own player document with their answer, and each side watches the other's documents.

## Files

```
index.html          markup for the four screens; loads the CSS and js/main.js
admin.html          admin page, served at /_admin/
css/
  fonts.css         the bundled Montserrat font
  base.css          brand colours, fonts, buttons, form fields
  home.css          home page, join form, quiz list
  admin.css         admin page
  avatars.css       avatar sizes and the avatar maker
  editor.css        quiz editor and theme maker
  stage.css         game screens: questions, answers, scoreboard, podium
  effects.css       background effects (snow, confetti and others)
js/
  main.js           start-up: server connection, host sign-in, "continue your game"
  api.js            the connection to the server: documents, live updates, sign-in, uploads
  state.js          shared state and switching screens
  util.js           small helpers (HTML escaping, ids, asset addresses)
  colors.js         contrast maths so text stays readable on any colour
  themes.js         theme presets, effects, applying a theme
  avatars.js        avatar characters, drawing and the avatar maker
  quiz.js           the quiz data model
  sample-quiz.js    the built-in sample quiz and demo player names
  scoring.js        grading answers and points
  media.js          songs: clip settings and playback
  views.js          screen parts shared by host and players
  home.js           home page quiz list and demo buttons
  editor.js         quiz editor
  host.js           running a game on the big screen
  player.js         joining and answering on a phone
  admin.js          admin page (admin.html)
img/                sample quiz pictures and the demo tune
fonts/              Montserrat, bundled so the app works offline
vendor/             qrcode-generator, the QR code library
```

In development the server serves these files as they are. For production, `api/scripts/build-web.mjs` bundles them into minified files with hashed names.
