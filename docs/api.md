# Quiz API (v1)

Base URL: `https://quiz-api.codies.se`. This document is also served at `GET /v1/docs`.

The API is the only authority. It validates everything, keeps the clock, and scores answers. A frontend only displays what it is sent, so any frontend can be built against this contract.

- Bodies and responses are JSON unless stated otherwise.
- Errors: `{ "error": { "code": "...", "message": "..." } }` with a matching HTTP status. Show `message` to people, branch on `code`.
- Times are milliseconds since the Unix epoch.
- A browser frontend's origin must be in the server's `ALLOWED_ORIGINS` and on the Google OAuth client.

## Two kinds of users

| | Proves who they are with | Can |
| --- | --- | --- |
| Creator | Google sign-in, Workspace domain `pinmeto.com` | Create quizzes, upload images, host rounds |
| Player | A room code and a nickname | Join a round and answer |

## Public endpoints

| Method | Path | Result |
| --- | --- | --- |
| GET | `/v1/health` | `{ ok: true }` |
| GET | `/v1/config` | `{ googleClientId, allowedDomain, devAuth, limits }`. Use `googleClientId` for the Google button |
| GET | `/v1/docs` | This document (Markdown) |
| GET | `/v1/images/:id` | An uploaded image |
| GET | `/v1/rooms/:code` | `{ code, phase, quizTitle, playerCount }` |
| POST | `/v1/rooms/:code/join` | Body `{ nickname }`. Returns `{ code, playerId, token, nickname }`. Only while the room is in the lobby |

Keep the player `token` (for example in `sessionStorage`): it is what lets a player reconnect.

## Sign-in

1. Load Google Identity Services with the `googleClientId` from `/v1/config` and get an ID token (the `credential` of the callback).
2. `POST /v1/auth/google` with `{ credential }`.
3. The response is `{ token, expiresAt, user: { id, email, isAdmin } }`. Send `Authorization: Bearer <token>` on creator endpoints. Sessions last 8 hours.

Accounts outside the allowed domain get `403 domain_not_allowed`. Blocked accounts get `403 blocked`.

## Creator endpoints (Bearer token)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/me` | `{ user, usage: { bytes, maxBytes } }` |
| DELETE | `/v1/me` | Deletes the account with all its quizzes and images |
| GET | `/v1/quizzes` | `{ quizzes: [{ id, title, questionCount, bytes, updatedAt, timesPlayed }] }` |
| POST | `/v1/quizzes` | Body: a quiz (below). Image references are dropped, so an exported quiz can be imported |
| GET | `/v1/quizzes/:id` | The full quiz, including correct answers. This is also the export format |
| PUT | `/v1/quizzes/:id` | Replaces title and questions. Images of the quiz that are no longer referenced are deleted |
| DELETE | `/v1/quizzes/:id` | Deletes the quiz and its images |
| POST | `/v1/quizzes/:id/images` | The raw image bytes as the body. Returns `{ id, mime, bytes, url }`. Put `id` in a question's `imageId`, then `PUT` the quiz |
| POST | `/v1/rooms` | Body `{ quizId }`. Returns `{ code }`. Opens a round in the lobby |

A quiz:

```json
{
  "title": "Friday quiz",
  "questions": [
    { "text": "2 + 2?", "options": ["3", "4", "5"], "correct": 1, "timeLimit": 20, "imageId": null }
  ]
}
```

`options`: 2 to 6. `correct`: index into `options`. `timeLimit`: 5 to 120 seconds (default 20).

### Limits

| | Default |
| --- | --- |
| Image types | JPEG, PNG, WebP, GIF (detected from the bytes) |
| Image size | 2 MB (`413 too_large`) |
| Per quiz | 50 questions, 25 MB of images (`409 quota_quiz`) |
| Per creator | 20 quizzes (`409 quota_quizzes`), 200 MB (`409 quota_creator`) |
| Whole service | 5 GB (`507 quota_total`) |
| Text | Title 100, question 300, option 100, nickname 20 characters |
| Rounds | 3 open per host, 200 players per round, a round closes after 3 hours |

`GET /v1/config` returns the limits in force.

## Live rounds (WebSocket)

Connect to `wss://quiz-api.codies.se/v1/rooms/<code>/ws` and send one message first:

```json
{ "type": "auth", "role": "player", "token": "<player token from join>" }
{ "type": "auth", "role": "host", "token": "<session token>" }
```

Only the creator who opened the room can be its host. After `auth`, the server sends a `state` message, and a new one every time something changes for you. Each `state` is complete, so a client can render from the latest one alone and reconnect at any time.

### Messages you send

| Who | Message | When |
| --- | --- | --- |
| Player | `{ "type": "answer", "choice": 1 }` | While a question is open, once |
| Host | `{ "type": "start" }` | In the lobby |
| Host | `{ "type": "close" }` | Closes the open question early |
| Host | `{ "type": "next" }` | After a reveal: next question, or the final result |
| Host | `{ "type": "end" }` | Ends the round at any point |
| Host | `{ "type": "kick", "nickname": "..." }` | Removes a player |

### Messages you receive

`state`:

```json
{
  "type": "state",
  "code": "K7QM3P",
  "phase": "lobby | question | reveal | finished",
  "quizTitle": "Friday quiz",
  "playerCount": 12,
  "questionIndex": 0,
  "questionCount": 10,
  "serverTime": 1766000000000,
  "question": { "text": "...", "options": ["..."], "imageUrl": null, "timeLimit": 20, "endsAt": 1766000020000 },
  "reveal": { "correct": 1, "counts": [3, 8, 1] },
  "leaderboard": [{ "nickname": "Ada", "score": 950, "rank": 1 }],
  "you": { "nickname": "Ada", "score": 950, "rank": 1, "answered": true, "choice": 1, "correct": true, "points": 950 },
  "host": { "answeredCount": 7, "players": [{ "nickname": "Ada", "connected": true, "score": 950 }] }
}
```

- `question` is present in `question` and `reveal`. Use `endsAt - serverTime` for a countdown, so a wrong device clock does not matter.
- `reveal` is present in `reveal` only. The correct answer is never sent earlier.
- `leaderboard` (top 10) is present in `reveal` and `finished`.
- `you` is sent to players. `correct`, `points` and `rank` are `null` until the reveal.
- `host` is sent to the host.

Other messages: `{ "type": "error", "code", "message" }`, `{ "type": "kicked" }` and `{ "type": "closed" }` (the round is gone). The server closes the socket after `kicked` and `closed`.

### Scoring

A correct answer gives 500 points plus up to 500 for speed, measured on the server. A wrong or missing answer gives 0. A question closes at its deadline, when every player has answered, or when the host closes it.

## Admin endpoints

For addresses in the server's `ADMIN_EMAILS` only (`403 forbidden` otherwise).

| Method | Path | Result |
| --- | --- | --- |
| GET | `/v1/admin/overview` | Storage used and cap, database size, counts, open rooms |
| GET | `/v1/admin/creators` | Email, quizzes, bytes, first and last sign-in, blocked |
| GET | `/v1/admin/quizzes` | Title, owner, questions, images, bytes, plays |
| GET | `/v1/admin/quizzes/:id` | The full quiz, read-only |
| GET | `/v1/admin/rounds` | The last 100 rounds: quiz, host, players (no nicknames) |
| GET | `/v1/admin/log` | Admin actions |
| DELETE | `/v1/admin/quizzes/:id` | Deletes a quiz |
| DELETE | `/v1/admin/creators/:id` | Deletes a creator with all their data |
| POST | `/v1/admin/creators/:id/block` | Body `{ blocked: true | false }` |

## What is stored

Quizzes and images, and for each creator their email and Google account ID. For finished rounds: quiz title, host, nicknames and scores, deleted after 30 days. No passwords, no Google tokens, no IP addresses.
