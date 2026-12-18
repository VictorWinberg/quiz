import { readFile } from 'node:fs/promises'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { requireAdmin, requireUser, signIn, signSession } from './auth.ts'
import { originAllowed } from './config.ts'
import { clientKey, HttpError, now, RateLimiter, readBody, readJson, type Deps, type Env } from './http.ts'

const JSON_LIMIT = 16 * 1024
// 50 questions with 6 options at the maximum text lengths stay well under this.
const QUIZ_JSON_LIMIT = 256 * 1024

const field = (body: unknown, name: string): unknown =>
  typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[name] : undefined

export function createApp(deps: Deps) {
  const { config, db, quizzes, rooms } = deps
  const app = new Hono<Env>()
  const authLimiter = new RateLimiter(30, 60_000)
  const roomMissLimiter = new RateLimiter(30, 60_000)

  app.use(
    cors({
      origin: (origin) => (originAllowed(config, origin) ? origin : null),
      allowMethods: ['GET', 'POST', 'PUT', 'DELETE'],
      allowHeaders: ['Authorization', 'Content-Type'],
      maxAge: 600,
    }),
  )
  app.use(async (c, next) => {
    await next()
    c.header('X-Content-Type-Options', 'nosniff')
    if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store')
  })

  app.onError((err, c) => {
    if (err instanceof HttpError) {
      return c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
    }
    console.error(err)
    return c.json({ error: { code: 'internal', message: 'Something went wrong on the server.' } }, 500)
  })
  app.notFound((c) => c.json({ error: { code: 'not_found', message: 'No such endpoint.' } }, 404))

  // ---- Public ----

  app.get('/v1/health', (c) => c.json({ ok: true }))

  app.get('/v1/config', (c) =>
    c.json({
      googleClientId: config.googleClientId,
      allowedDomain: config.allowedHd,
      devAuth: config.devAuth,
      limits: {
        fileBytes: config.limits.fileBytes,
        quizBytes: config.limits.quizBytes,
        creatorBytes: config.limits.creatorBytes,
        quizzesPerCreator: config.limits.quizzesPerCreator,
        questionsPerQuiz: config.limits.questionsPerQuiz,
        titleChars: config.limits.titleChars,
        questionChars: config.limits.questionChars,
        optionChars: config.limits.optionChars,
        nicknameChars: config.limits.nicknameChars,
      },
    }),
  )

  app.get('/v1/docs', async (c) => {
    const text = await readFile(config.docsFile, 'utf8').catch(() => null)
    if (text === null) throw new HttpError(404, 'not_found', 'The API documentation is not bundled with this build.')
    return c.body(text, 200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'public, max-age=300' })
  })

  app.get('/v1/images/:id', async (c) => {
    const image = quizzes.image(c.req.param('id'))
    const bytes = image && (await readFile(image.path).catch(() => null))
    if (!image || !bytes) throw new HttpError(404, 'not_found', 'No such image.')
    return c.body(bytes, 200, {
      'Content-Type': image.mime,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Content-Security-Policy': "default-src 'none'",
      'Cross-Origin-Resource-Policy': 'cross-origin',
    })
  })

  // ---- Sign-in ----

  const session = async (user: ReturnType<typeof signIn>) => ({
    token: await signSession(config, user.id),
    expiresAt: now() + config.sessionHours * 3600 * 1000,
    user: { id: user.id, email: user.email, isAdmin: user.isAdmin },
  })

  app.post('/v1/auth/google', async (c) => {
    if (!authLimiter.hit(clientKey(c))) throw new HttpError(429, 'rate_limited', 'Too many sign-in attempts.')
    const credential = field(await readJson(c, JSON_LIMIT), 'credential')
    if (typeof credential !== 'string') throw new HttpError(400, 'invalid_request', 'Send { credential }.')
    return c.json(await session(signIn(db, config, await deps.verifyGoogle(credential))))
  })

  if (config.devAuth) {
    // Local development only (never registered in production): signs in as any address of the allowed domain.
    app.post('/v1/auth/dev', async (c) => {
      const email = String(field(await readJson(c, JSON_LIMIT), 'email') ?? '')
      const claims = { sub: `dev:${email.toLowerCase()}`, email, emailVerified: true, hd: email.split('@')[1] }
      return c.json(await session(signIn(db, config, claims)))
    })
  }

  // ---- Players (no sign-in: the room code is the key) ----

  const findRoom = (c: Parameters<typeof clientKey>[0]) => {
    const key = clientKey(c)
    if (roomMissLimiter.blocked(key)) throw new HttpError(429, 'rate_limited', 'Too many wrong codes. Wait a minute.')
    const room = rooms.find(c.req.param('code') ?? '')
    if (!room) {
      roomMissLimiter.hit(key)
      throw new HttpError(404, 'room_not_found', 'No round with that code.')
    }
    return room
  }

  app.get('/v1/rooms/:code', (c) => {
    const room = findRoom(c)
    return c.json({ code: room.code, phase: room.phase, quizTitle: room.quizTitle, playerCount: room.players.size })
  })

  app.post('/v1/rooms/:code/join', async (c) => {
    const room = findRoom(c)
    const nickname = field(await readJson(c, JSON_LIMIT), 'nickname')
    return c.json({ code: room.code, ...rooms.join(room.code, nickname) })
  })

  // ---- Creators (signed in) ----

  const auth = requireUser(deps)
  app.use('/v1/me', auth)
  app.use('/v1/quizzes/*', auth)
  app.use('/v1/quizzes', auth)
  app.use('/v1/rooms', auth)
  app.use('/v1/admin/*', auth, requireAdmin())

  app.get('/v1/me', (c) => {
    const user = c.get('user')
    return c.json({
      user: { id: user.id, email: user.email, isAdmin: user.isAdmin },
      usage: { bytes: quizzes.usage().owner(user.id), maxBytes: config.limits.creatorBytes },
    })
  })

  app.delete('/v1/me', (c) => {
    const user = c.get('user')
    rooms.removeByHost(user.id)
    quizzes.deleteUser(user.id)
    return c.body(null, 204)
  })

  app.get('/v1/quizzes', (c) => c.json({ quizzes: quizzes.list(c.get('user')) }))

  app.post('/v1/quizzes', async (c) => c.json(quizzes.create(c.get('user'), await readJson(c, QUIZ_JSON_LIMIT)), 201))

  app.get('/v1/quizzes/:id', (c) => c.json(quizzes.owned(c.get('user'), c.req.param('id'))))

  app.put('/v1/quizzes/:id', async (c) =>
    c.json(quizzes.update(c.get('user'), c.req.param('id'), await readJson(c, QUIZ_JSON_LIMIT))),
  )

  app.delete('/v1/quizzes/:id', (c) => {
    const quiz = quizzes.owned(c.get('user'), c.req.param('id'))
    rooms.removeByQuiz(quiz.id)
    quizzes.delete(quiz.id)
    return c.body(null, 204)
  })

  // The image is the raw request body. Its type is detected from the bytes.
  app.post('/v1/quizzes/:id/images', async (c) => {
    const user = c.get('user')
    quizzes.owned(user, c.req.param('id'))
    const bytes = await readBody(c, config.limits.fileBytes)
    const image = quizzes.addImage(user, c.req.param('id'), bytes)
    return c.json({ ...image, url: `${config.publicUrl}/v1/images/${image.id}` }, 201)
  })

  app.post('/v1/rooms', async (c) => {
    const user = c.get('user')
    const quizId = field(await readJson(c, JSON_LIMIT), 'quizId')
    const room = rooms.create(user, quizzes.owned(user, String(quizId ?? '')))
    return c.json({ code: room.code }, 201)
  })

  // ---- Admin ----

  const log = (admin: string, action: string, target: string) =>
    db.prepare('INSERT INTO admin_log (admin_email, action, target, at) VALUES (?, ?, ?, ?)').run(admin, action, target, now())

  app.get('/v1/admin/overview', (c) => {
    const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n
    const pragma = (name: string) => Object.values(db.prepare(`PRAGMA ${name}`).get() as object)[0] as number
    return c.json({
      storage: { bytes: quizzes.usage().total(), maxBytes: config.limits.totalBytes },
      databaseBytes: pragma('page_count') * pragma('page_size'),
      creators: count('users'),
      quizzes: count('quizzes'),
      images: count('images'),
      rounds: count('rounds'),
      openRooms: rooms.openRooms,
      limits: { creatorBytes: config.limits.creatorBytes, quizBytes: config.limits.quizBytes },
    })
  })

  app.get('/v1/admin/creators', (c) =>
    c.json({
      creators: db
        .prepare(
          `SELECT u.id, u.email, u.blocked, u.created_at AS createdAt, u.last_login_at AS lastLoginAt,
                  (SELECT COUNT(*) FROM quizzes WHERE owner_id = u.id) AS quizzes,
                  COALESCE((SELECT SUM(bytes) FROM images WHERE owner_id = u.id), 0) AS bytes
           FROM users u ORDER BY bytes DESC, u.email`,
        )
        .all()
        .map((row) => ({ ...row, blocked: row.blocked === 1 })),
    }),
  )

  app.get('/v1/admin/quizzes', (c) =>
    c.json({
      quizzes: db
        .prepare(
          `SELECT q.id, q.title, u.email AS owner, json_array_length(q.questions) AS questions,
                  (SELECT COUNT(*) FROM images WHERE quiz_id = q.id) AS images,
                  COALESCE((SELECT SUM(bytes) FROM images WHERE quiz_id = q.id), 0) AS bytes,
                  q.created_at AS createdAt, q.last_played_at AS lastPlayedAt, q.times_played AS timesPlayed
           FROM quizzes q JOIN users u ON u.id = q.owner_id ORDER BY bytes DESC, q.created_at DESC`,
        )
        .all(),
    }),
  )

  // Player nicknames are deliberately left out of the admin view.
  app.get('/v1/admin/rounds', (c) =>
    c.json({
      rounds: db
        .prepare(
          `SELECT r.id, r.quiz_title AS quizTitle, u.email AS host, r.started_at AS startedAt,
                  r.finished_at AS finishedAt, r.player_count AS players
           FROM rounds r LEFT JOIN users u ON u.id = r.host_id ORDER BY r.finished_at DESC LIMIT 100`,
        )
        .all(),
    }),
  )

  app.get('/v1/admin/log', (c) =>
    c.json({
      log: db
        .prepare('SELECT admin_email AS admin, action, target, at FROM admin_log ORDER BY id DESC LIMIT 200')
        .all(),
    }),
  )

  app.get('/v1/admin/quizzes/:id', (c) => {
    const quiz = quizzes.get(c.req.param('id'))
    if (!quiz) throw new HttpError(404, 'not_found', 'No such quiz.')
    return c.json(quiz)
  })

  app.delete('/v1/admin/quizzes/:id', (c) => {
    const quiz = quizzes.get(c.req.param('id'))
    if (!quiz) throw new HttpError(404, 'not_found', 'No such quiz.')
    rooms.removeByQuiz(quiz.id)
    quizzes.delete(quiz.id)
    log(c.get('user').email, 'delete_quiz', `${quiz.id} "${quiz.title}"`)
    return c.body(null, 204)
  })

  const creator = (id: string, self: string) => {
    const row = db.prepare('SELECT id, email FROM users WHERE id = ?').get(id) as { id: string; email: string } | undefined
    if (!row) throw new HttpError(404, 'not_found', 'No such creator.')
    if (row.id === self) throw new HttpError(400, 'self', 'You cannot block or delete your own account here.')
    return row
  }

  app.delete('/v1/admin/creators/:id', (c) => {
    const admin = c.get('user')
    const target = creator(c.req.param('id'), admin.id)
    rooms.removeByHost(target.id)
    quizzes.deleteUser(target.id)
    log(admin.email, 'delete_creator', target.email)
    return c.body(null, 204)
  })

  app.post('/v1/admin/creators/:id/block', async (c) => {
    const admin = c.get('user')
    const target = creator(c.req.param('id'), admin.id)
    const blocked = field(await readJson(c, JSON_LIMIT), 'blocked') === true
    db.prepare('UPDATE users SET blocked = ? WHERE id = ?').run(blocked ? 1 : 0, target.id)
    if (blocked) rooms.removeByHost(target.id)
    log(admin.email, blocked ? 'block_creator' : 'unblock_creator', target.email)
    return c.json({ id: target.id, blocked })
  })

  return app
}
