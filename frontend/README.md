# Quiz night

A live multiplayer quiz in the style of a classroom quiz show. A host shows
questions on a big screen; players join on their phones with a 6-digit code
or a QR code, and quick right answers score the most points.

It runs in two places with the same app code:

- **On your own server**, for example a Raspberry Pi on your home or office
  network. Only needs Python 3. See [Hosting on a Raspberry Pi](#hosting-on-a-raspberry-pi).
- **As a Claude artifact** on claude.ai, using Claude for sign-in and storage.

## Hosting on a Raspberry Pi

Works on any Raspberry Pi that runs Raspberry Pi OS (or any computer with
Python 3.9 or newer). Nothing to install apart from git, and it works
without internet once it's cloned.

### 1. Get the code and try it

On the Pi:

```bash
git clone https://github.com/AmeliaLinnePin/quiz-night.git ~/quiz-night
```

```bash
cd ~/quiz-night && python3 server/server.py
```

It prints the addresses to open, such as `http://192.168.1.23:8080/`, and
where the admin password is. Open that address on a laptop or phone on the
same network. If `git` is missing, install it with `sudo apt install git`.

### 2. Log in as the host

The first start makes up an admin password and saves it in
`data/admin-password.txt`. Show it with:

```bash
cat ~/quiz-night/data/admin-password.txt
```

On the home page, scroll down to **Host login** and enter it. That browser
can now make, edit and host quizzes. Players don't need a password; they
join with the game code or the QR code.

To choose your own password, edit `data/admin-password.txt` and restart,
or set `QUIZ_ADMIN_PASSWORD` (see the service file below).

### 3. Start it when the Pi boots

`server/quiz-night.service` runs the quiz in the background and restarts it
if it stops. Open it, replace `YOUR-USER` with your user name on the Pi
(`whoami` prints it), then:

```bash
sudo cp ~/quiz-night/server/quiz-night.service /etc/systemd/system/
```

```bash
sudo systemctl enable --now quiz-night
```

Check that it runs, and see its log:

```bash
systemctl status quiz-night
```

```bash
journalctl -u quiz-night -f
```

### Good to know

- **Address.** Phones can also use `http://<pi-name>.local:8080/`, for
  example `http://raspberrypi.local:8080/`. The QR code uses the address the
  host screen was opened with, so open the host screen with an address
  phones can reach (not `localhost`).
- **Port.** Change `QUIZ_PORT` in the service file. Port 80 needs extra
  setup, so the default is 8080.
- **Your data** is in `data/`: `quiz.db` (quizzes, games, players) and
  `uploads/` (pictures and songs). Back up that folder to keep your quizzes.
  Delete it to start over.
- **Updating.** `cd ~/quiz-night && git pull`, then
  `sudo systemctl restart quiz-night`. Your data stays.
- **Security.** It's made for a network you trust. Traffic is plain HTTP,
  so don't open the port to the internet.
- **Songs on iPhones** play fine: the server supports the range requests
  Safari needs for video.

## Who can do what on claude.ai

Access comes from how the artifact is shared on claude.ai:

| Access      | Can                                                        |
|-------------|------------------------------------------------------------|
| Editor      | Host games, make and edit quizzes, upload pictures and songs |
| Contributor | Join games as a player                                     |
| Viewer      | Open the page, but not join                                |

Everyone needs to be signed in to Claude.

## Files

Plain HTML, CSS and JavaScript modules. There is no build step: the files
run in the browser exactly as written.

```
index.html          markup for the four screens; loads the CSS and js/main.js
admin.html          admin page, served at /_admin/ by our API server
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
  main.js           start-up: platform connection, "continue your game"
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
  admin.js          admin page (admin.html; only on our API server)
img/                sample quiz pictures and the demo tune
fonts/              Montserrat, bundled so the app works offline
vendor/             qrcode-generator, the QR code library
server/             self-hosting (not used on claude.ai)
  server.py         the server: files, database, uploads, live updates
  platform.js       gives the app the same interface Claude does
  quiz-night.service  starts the server on boot (systemd)
data/               created by the server: database, uploads, admin password
```

### Where the app gets its database

The app talks to a `window.claude` object with four parts: `db` (a small
document database), `user` (who is viewing and whether they can host),
`assets` (uploads) and `room` (instant messages). On claude.ai, Claude
provides it. When self-hosted, `server/platform.js` provides the same thing
on top of `server/server.py`, which the server adds to the page. The rest
of the app doesn't know the difference.

The server keeps documents as JSON in SQLite and tells browsers about every
change over one Server-Sent Events connection (`/api/events`).

### The four screens

`index.html` has one `<section>` per screen. `showView()` in `state.js`
shows one and hides the rest.

- **Home** (`#vHome`): join form, avatar maker, demo buttons, and for
  hosts the list of quizzes (plus Host login when self-hosted).
- **Editor** (`#vEdit`): theme maker and question cards.
- **Host** (`#vHost`): the big screen.
- **Player** (`#vPlay`): the phone.

Screens are drawn as HTML strings. Anything that comes from a person or
the database goes through `escapeHtml()` first.

## How a game works

The host owns the game and moves it through these phases:

```
lobby → question → reveal → board → question → … → end → pick
            (or slide instead of question/reveal/board)
```

1. The host saves the game state to `games/<code>`. Players follow it.
2. Each player writes only their own record, `players/<their id>`, with
   their name, avatar and latest answer.
3. The host reads the answers, scores them on reveal, and saves the
   results back into the game.
4. The room channel sends a quick nudge each way ("game changed",
   "I answered") so nobody waits for the next poll. Both sides also poll,
   so a lost nudge only slows things down a little.

Right answers are never in the game record before the reveal (see
`publicQuestion()` in `host.js`), so players can't read them early.
Answer time is measured on the phone from when the question appeared there.

### Scoring

In `scoring.js`. A right answer scores up to 1000 points, losing up to half
for being slow. Questions with several right answers either accept any one
of them (`mode: 'one'`) or need all of them, with partial points
(`mode: 'all'`).

### Demos

Both demos use the same host code with simulated players and no database.
The player demo runs the host hidden behind the phone screen; `host.js`
exports a few `demo…` functions the phone screen calls instead of using the
database.

## Stored data

Stored in the database (the artifact's, or SQLite when self-hosted). Field names are short and are part of
the saved data: renaming one breaks existing quizzes and games.

**quizzes/<id>**: one quiz. See the comment at the top of `js/quiz.js`.

```js
{ id, title, updated, theme: { name, bg, acc, ink, tiles: [4 colours], fx },
  questions: [
    { text, img, media: { id, start, len, video }, time, mode, options: [{ text, ok }] },
    { kind: 'slide', text, body, img },
  ] }
```

**games/<code>**: the running game, written by the host. See
`gameRecord()` in `js/host.js`.

**players/<user id>**: `{ game, name, av, joined, answer: { qi, picks, ms } }`.

Avatars (`av`) are stored as numbers per part: `{ k, c, h, hc, e, m, x, b }`.
See the top of `js/avatars.js`. The player's own avatar is also kept in the
browser under the key `quizAvatar`.

Pictures and songs are uploaded to the artifact's file storage, or to
`data/uploads/` when self-hosted. A quiz keeps
the upload id; the file is served at `/_blob/<id>`. Built-in files use paths
starting with `img/` instead (see `assetUrl()` in `util.js`).

Who may read and write what. On claude.ai this is set in the artifact's
declared capabilities; when self-hosted, in `can_read()` and `can_write()`
in `server/server.py`, where "host" means logged in with the admin password:

| Path              | Read   | Write                          |
|-------------------|--------|--------------------------------|
| quizzes           | Host   | Host                           |
| games             | Anyone | Host                           |
| players           | Anyone | Host                           |
| players/<own id>  | Anyone | That player's browser          |

## Working on the code

Run the server on your own computer and edit files; reload the page to see
changes. There is no build step.

```bash
python3 server/server.py
```

Open http://localhost:8080/, log in as the host, and open a private window
(or another browser) to be a player at the same time. Each browser counts
as a different person.

## Updating the artifact

Ask Claude to update the artifact from this folder. Upload `index.html`,
`css/`, `js/`, `img/`, `fonts/` and `vendor/`. Leave out `server/` and
`data/`: on claude.ai, Claude does their job. Each update is kept as a version on the
artifact, so an earlier one can be restored.

## Brand

The PinMeTo theme uses the brand colours and Montserrat. The other theme
presets (Christmas, Halloween and so on) break the palette on purpose, so
keep the PinMeTo theme for anything customers see.
