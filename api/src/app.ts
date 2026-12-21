import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { COOKIE, newBrowser, signIn, signOut, whoFromToken } from './auth.ts'
import { MAX_WATCHES, type Connection } from './events.ts'
import { safePath, sendFile } from './files.ts'
import { clientKey, HttpError, now, RateLimiter, readJson, type Ctx, type Deps, type Env, type User, type Who } from './http.ts'
import type { WatchSpec } from './store.ts'

const SMALL_JSON = 16 * 1024
// What the quiz-night app is served from. Nothing else in its repository is reachable.
// 'assets' exists in the production build only (scripts/build-web.mjs): files named after their content.
const FRONTEND_DIRS = ['css', 'js', 'img', 'fonts', 'vendor', 'assets']
const PLATFORM_TAG = '<script src="/_standalone/platform.js"></script>\n'
// The page may load its own files and Google's sign-in button, nothing else.
const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self' https://accounts.google.com",
  "style-src 'self' 'unsafe-inline' https://accounts.google.com",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self' https://accounts.google.com",
  'frame-src https://accounts.google.com',
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ')

const field = (body: unknown, name: string): unknown =>
  typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[name] : undefined

export function createApp(deps: Deps) {
  const { config, db, store, blobs, events } = deps
  const app = new Hono<Env>()
  const authLimiter = new RateLimiter(30, 60_000)
  const identityLimiter = new RateLimiter(600, 60_000)
  const gameMissLimiter = new RateLimiter(30, 60_000)

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message, code: err.code }, err.status as 400)
    console.error(err)
    return c.json({ error: 'Something went wrong on the server.', code: 'internal' }, 500)
  })
  app.notFound((c) => c.json({ error: 'Not found', code: 'not_found' }, 404))

  app.use(async (c, next) => {
    await next()
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Referrer-Policy', 'same-origin')
  })

  // ---- API: who is calling ----

  const cookieOptions = { httpOnly: true, sameSite: 'Lax', secure: config.production, path: '/', maxAge: 365 * 24 * 3600 } as const

  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    // Browsers do not let other sites add this header, so a foreign page cannot make changes with the visitor's cookie.
    if (c.req.method !== 'GET' && c.req.header('x-quiz') !== '1') throw new HttpError(403, 'forbidden', 'Not allowed')
    c.set('who', whoFromToken(db, config, getCookie(c, COOKIE)))
    await next()
  })

  const caller = (c: Ctx): Who => {
    const who = c.get('who')
    if (!who) throw new HttpError(401, 'unknown_browser', 'Unknown browser')
    return who
  }
  const host = (c: Ctx): User => {
    const user = caller(c).user
    if (!user) throw new HttpError(403, 'sign_in_required', 'Sign in as a host to do this.')
    return user
  }
  const describe = (who: Who) => ({ uid: who.uid, host: !!who.user, admin: !!who.user?.isAdmin, email: who.user?.email ?? null })

  app.get('/api/health', (c) => c.json({ ok: true }))

  app.get('/api/config', (c) =>
    c.json({
      googleClientId: config.googleClientId,
      allowedDomain: config.allowedHd,
      devAuth: config.devAuth,
      maxUploadBytes: config.limits.fileBytes,
    }),
  )

  app.post('/api/identity', (c) => {
    const existing = c.get('who')
    if (existing) return c.json(describe(existing))
    if (!identityLimiter.hit(clientKey(c))) throw new HttpError(429, 'rate_limited', 'Too many new visitors from this address. Try again in a minute.')
    const { token, who } = newBrowser(db)
    setCookie(c, COOKIE, token, cookieOptions)
    return c.json(describe(who))
  })

  app.get('/api/me', (c) => c.json(describe(caller(c))))

  const finishSignIn = (c: Ctx, user: User) => {
    events.closeUser(user.id)
    return c.json({ uid: user.id, host: true, admin: user.isAdmin, email: user.email })
  }

  app.post('/api/auth/google', async (c) => {
    caller(c)
    if (!authLimiter.hit(clientKey(c))) throw new HttpError(429, 'rate_limited', 'Too many sign-in attempts.')
    const credential = field(await readJson(c, SMALL_JSON), 'credential')
    if (typeof credential !== 'string') throw new HttpError(400, 'invalid_request', 'Send { credential }.')
    return finishSignIn(c, signIn(db, config, getCookie(c, COOKIE)!, await deps.verifyGoogle(credential)))
  })

  if (config.devAuth) {
    // Local development only (never registered in production): signs in as any address of the allowed domain.
    app.post('/api/auth/dev', async (c) => {
      caller(c)
      const email = String(field(await readJson(c, SMALL_JSON), 'email') ?? '')
      const claims = { sub: `dev:${email.toLowerCase()}`, email, emailVerified: true, hd: email.split('@')[1] }
      return finishSignIn(c, signIn(db, config, getCookie(c, COOKIE)!, claims))
    })
  }

  app.post('/api/logout', (c) => {
    const who = c.get('who')
    if (who) signOut(db, getCookie(c, COOKIE)!)
    return c.json({ ok: true })
  })

  // Lets a host remove their account with everything they stored.
  app.delete('/api/me', (c) => {
    const user = host(c)
    removeHost(user.id)
    return c.json({ ok: true })
  })

  const removeHost = (userId: string) => {
    store.deleteOwner(userId)
    blobs.deleteOwner(userId)
    db.prepare('DELETE FROM users WHERE id = ?').run(userId)
    events.closeUser(userId)
  }

  // ---- API: documents (the app's `db`) ----

  app.get('/api/doc', (c) => {
    const who = caller(c)
    const path = c.req.query('path') ?? ''
    // Game codes are six digits picked by the host's browser, so guessing them is slowed down.
    const key = clientKey(c)
    if (path.startsWith('games/') && gameMissLimiter.blocked(key)) throw new HttpError(429, 'rate_limited', 'Too many wrong codes. Wait a minute.')
    const result = store.getDoc(who, path)
    if (!result.exists && path.startsWith('games/') && !who.user) gameMissLimiter.hit(key)
    return c.json(result)
  })

  app.put('/api/doc', async (c) => {
    const who = caller(c)
    const body = await readJson(c, config.limits.gameDocBytes)
    store.setDoc(who, c.req.query('path'), body, Number(c.req.header('content-length') ?? 0) || JSON.stringify(body).length)
    return c.json({ ok: true })
  })

  app.delete('/api/doc', (c) => {
    store.deleteDoc(caller(c), c.req.query('path'))
    return c.json({ ok: true })
  })

  app.get('/api/query', (c) => {
    const raw = c.req.query('value')
    let value: unknown
    try {
      value = raw === undefined ? undefined : JSON.parse(raw)
    } catch {
      throw new HttpError(400, 'bad_query', 'Bad query')
    }
    return c.json({ docs: store.query(caller(c), c.req.query('path'), c.req.query('field'), value) })
  })

  // ---- API: uploads (the app's `assets`) ----

  app.post('/api/upload', async (c) => {
    const user = host(c)
    return c.json(await blobs.upload(user, c.req.raw.body, Number(c.req.header('content-length') ?? 0)))
  })

  // ---- API: live updates (the app's onSnapshot and `room`) ----

  app.get('/api/events', (c) => {
    const who = caller(c)
    const id = randomBytes(12).toString('hex')
    const encoder = new TextEncoder()
    let heartbeat: ReturnType<typeof setInterval>
    let controller: ReadableStreamDefaultController<Uint8Array>
    let open = true
    const close = () => {
      if (!open) return
      open = false
      clearInterval(heartbeat)
      events.remove(id)
      try {
        controller.close()
      } catch {
        // already closed by the browser
      }
    }
    const write = (text: string) => {
      if (!open) return
      try {
        // A browser that stopped reading is cut off instead of filling up memory; it reconnects and re-reads.
        if ((controller.desiredSize ?? 0) < -500) return close()
        controller.enqueue(encoder.encode(text))
      } catch {
        close()
      }
    }
    const connection: Connection = { id, who, watches: new Set(), send: (event) => write(`data: ${JSON.stringify(event)}\n\n`), close }
    const stream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        controller = ctrl
        if (!events.add(connection)) {
          open = false
          ctrl.close()
          return
        }
        write('retry: 2000\n\n')
        connection.send({ t: 'hello', id })
        // Keeps proxies and phones from closing an idle connection.
        heartbeat = setInterval(() => write(': still here\n\n'), 20_000)
      },
      cancel: close,
    })
    c.req.raw.signal.addEventListener('abort', close)
    return new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff' },
    })
  })

  // A page says what it watches. Each entry is checked with the same rules as reading it.
  app.post('/api/watch', async (c) => {
    const who = caller(c)
    const body = await readJson(c, SMALL_JSON)
    const connection = events.get(String(field(body, 'id') ?? ''))
    if (!connection || connection.who.browserUid !== who.browserUid) throw new HttpError(404, 'no_connection', 'Unknown connection')
    const specs = field(body, 'watches')
    if (!Array.isArray(specs) || specs.length > MAX_WATCHES) throw new HttpError(400, 'bad_watch', 'Bad watch list')
    const keys = new Set<string>()
    const denied: number[] = []
    specs.forEach((spec: WatchSpec, i) => {
      try {
        keys.add(store.watchKey(who, spec ?? {}))
      } catch {
        denied.push(i)
      }
    })
    connection.who = who
    connection.watches = keys
    return c.json({ ok: true, denied })
  })

  app.post('/api/room', async (c) => {
    const who = caller(c)
    const body = await readJson(c, 4 * 1024)
    store.room(who, field(body, 'topic'), field(body, 'data'))
    return c.json({ ok: true })
  })

  // ---- API: admin ----

  app.use('/api/admin/*', async (c, next) => {
    if (!host(c).isAdmin) throw new HttpError(403, 'forbidden', 'Admins only.')
    await next()
  })

  const log = (admin: string, action: string, target: string) =>
    db.prepare('INSERT INTO admin_log (admin_email, action, target, at) VALUES (?, ?, ?, ?)').run(admin, action, target, now())

  app.get('/api/admin/overview', (c) => {
    const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n
    const pragma = (name: string) => Object.values(db.prepare(`PRAGMA ${name}`).get() as object)[0] as number
    return c.json({
      storage: { bytes: blobs.usedTotal(), maxBytes: config.limits.totalBytes },
      databaseBytes: pragma('page_count') * pragma('page_size'),
      hosts: count('SELECT COUNT(*) AS n FROM users'),
      quizzes: count("SELECT COUNT(*) AS n FROM docs WHERE collection = 'quizzes'"),
      uploads: count('SELECT COUNT(*) AS n FROM blobs'),
      games: count("SELECT COUNT(*) AS n FROM docs WHERE collection = 'games'"),
      players: count("SELECT COUNT(*) AS n FROM docs WHERE collection = 'players'"),
      browsers: count('SELECT COUNT(*) AS n FROM browsers'),
      connected: events.size,
      limits: { hostBytes: config.limits.hostBytes, retentionDays: config.limits.retentionDays },
    })
  })

  app.get('/api/admin/hosts', (c) =>
    c.json({
      hosts: db
        .prepare(
          `SELECT u.id, u.email, u.blocked, u.created_at AS createdAt, u.last_login_at AS lastLoginAt,
                  (SELECT COUNT(*) FROM docs WHERE collection = 'quizzes' AND owner = u.id) AS quizzes,
                  (SELECT COUNT(*) FROM docs WHERE collection = 'games' AND owner = u.id) AS games,
                  (SELECT COUNT(*) FROM blobs WHERE owner_id = u.id) AS uploads,
                  COALESCE((SELECT SUM(bytes) FROM blobs WHERE owner_id = u.id), 0) AS bytes
           FROM users u ORDER BY bytes DESC, u.email`,
        )
        .all()
        .map((row) => ({ ...row, blocked: row.blocked === 1 })),
    }),
  )

  // Size per quiz: the quiz itself plus the uploads of its owner that it mentions.
  app.get('/api/admin/quizzes', (c) =>
    c.json({
      quizzes: db
        .prepare(
          `SELECT d.id, json_extract(d.data, '$.title') AS title, u.email AS owner,
                  json_array_length(d.data, '$.questions') AS items, length(d.data) AS docBytes,
                  (SELECT COUNT(*) FROM blobs b WHERE b.owner_id = d.owner AND instr(d.data, b.id) > 0) AS uploads,
                  COALESCE((SELECT SUM(b.bytes) FROM blobs b WHERE b.owner_id = d.owner AND instr(d.data, b.id) > 0), 0) AS bytes,
                  d.created_at AS createdAt, d.updated_at AS updatedAt
           FROM docs d LEFT JOIN users u ON u.id = d.owner WHERE d.collection = 'quizzes' ORDER BY bytes DESC, d.updated_at DESC`,
        )
        .all(),
    }),
  )

  // Player names and answers are deliberately left out of the admin view.
  app.get('/api/admin/games', (c) =>
    c.json({
      games: db
        .prepare(
          `SELECT d.id AS code, json_extract(d.data, '$.title') AS title, json_extract(d.data, '$.phase') AS phase, u.email AS host,
                  (SELECT COUNT(*) FROM docs p WHERE p.collection = 'players' AND p.ref = d.id) AS players,
                  d.created_at AS createdAt, d.updated_at AS updatedAt
           FROM docs d LEFT JOIN users u ON u.id = d.owner WHERE d.collection = 'games' ORDER BY d.updated_at DESC LIMIT 100`,
        )
        .all(),
    }),
  )

  app.get('/api/admin/log', (c) =>
    c.json({ log: db.prepare('SELECT admin_email AS admin, action, target, at FROM admin_log ORDER BY id DESC LIMIT 200').all() }),
  )

  app.get('/api/admin/quizzes/:id', (c) => {
    const row = db.prepare("SELECT data FROM docs WHERE path = ?").get(`quizzes/${c.req.param('id')}`) as { data: string } | undefined
    if (!row) throw new HttpError(404, 'not_found', 'No such quiz.')
    return c.json(JSON.parse(row.data))
  })

  app.delete('/api/admin/:kind{quizzes|games}/:id', (c) => {
    const kind = c.req.param('kind')
    const row = store.adminDelete(`${kind}/${c.req.param('id')}`)
    if (!row) throw new HttpError(404, 'not_found', 'Nothing with that id.')
    log(host(c).email, kind === 'quizzes' ? 'delete_quiz' : 'delete_game', row.id)
    return c.json({ ok: true })
  })

  const target = (id: string, self: string) => {
    const row = db.prepare('SELECT id, email FROM users WHERE id = ?').get(id) as { id: string; email: string } | undefined
    if (!row) throw new HttpError(404, 'not_found', 'No such host.')
    if (row.id === self) throw new HttpError(400, 'self', 'You cannot block or delete your own account here.')
    return row
  }

  app.delete('/api/admin/hosts/:id', (c) => {
    const admin = host(c)
    const row = target(c.req.param('id'), admin.id)
    removeHost(row.id)
    log(admin.email, 'delete_host', row.email)
    return c.json({ ok: true })
  })

  app.post('/api/admin/hosts/:id/block', async (c) => {
    const admin = host(c)
    const row = target(c.req.param('id'), admin.id)
    const blocked = field(await readJson(c, SMALL_JSON), 'blocked') === true
    db.prepare('UPDATE users SET blocked = ? WHERE id = ?').run(blocked ? 1 : 0, row.id)
    if (blocked) events.closeUser(row.id)
    log(admin.email, blocked ? 'block_host' : 'unblock_host', row.email)
    return c.json({ id: row.id, blocked })
  })

  // ---- Files ----

  app.on(['GET', 'HEAD'], '/_blob/:id', async (c) => {
    const blob = blobs.get(c.req.param('id'))
    const response =
      blob &&
      (await sendFile(c.req.raw, blob.path, {
        type: blob.mime,
        cache: 'public, max-age=31536000, immutable',
        headers: { 'Content-Security-Policy': "default-src 'none'; media-src 'self'", 'X-Content-Type-Options': 'nosniff' },
      }))
    return response || c.json({ error: 'Not found', code: 'not_found' }, 404)
  })

  const staticFile = async (c: Ctx, root: string, path: string) => {
    const file = safePath(root, path)
    // Code must be checked with the server on every load ("no-cache"; a 304 when unchanged), so a deploy
    // never leaves a browser running old scripts against a new page. "private" keeps Cloudflare from
    // caching it and from replacing this header with its own four-hour browser cache time.
    // Files of the production build carry a hash of their content in the name and never change.
    const cache = path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : /\.(js|css|html)$/.test(path) ? 'private, no-cache' : 'no-cache'
    const response = file && (await sendFile(c.req.raw, file, { cache, headers: { 'X-Content-Type-Options': 'nosniff' } }))
    return response || c.json({ error: 'Not found', code: 'not_found' }, 404)
  }

  app.on(['GET', 'HEAD'], '/_standalone/platform.js', (c) => staticFile(c, config.platformDir, '/platform.js'))
  app.on(['GET', 'HEAD'], '/_admin', (c) => c.redirect('/_admin/'))
  // The admin page is part of our copy of the app (admin.html, js/admin.js, css/admin.css). Like the app's
  // page it is never cached, so it always names the current scripts.
  app.on(['GET', 'HEAD'], '/_admin/', async (c) => {
    const html = await readFile(join(config.frontendDir, 'admin.html'), 'utf8').catch(() => null)
    if (html === null) return c.json({ error: 'Not found', code: 'not_found' }, 404)
    return c.html(html, 200, { 'Cache-Control': 'no-store', 'Content-Security-Policy': PAGE_CSP })
  })

  // The app's page, with our platform script added before the app starts (as the app's own server does).
  const index = async (c: Ctx) => {
    const html = await readFile(join(config.frontendDir, 'index.html'), 'utf8').catch(() => null)
    if (html === null) return c.json({ error: 'The quiz app is not installed on this server.', code: 'no_frontend' }, 503)
    const marker = html.includes('<!-- QR codes') ? '<!-- QR codes' : '<script'
    const at = html.indexOf(marker)
    // The production build already has platform.js in the page
    const built = html.includes('<script data-platform ')
    const page = built ? html : at < 0 ? html + PLATFORM_TAG : html.slice(0, at) + PLATFORM_TAG + html.slice(at)
    return c.html(page, 200, { 'Cache-Control': 'no-store', 'Content-Security-Policy': PAGE_CSP })
  }
  app.on(['GET', 'HEAD'], '/', index)
  app.on(['GET', 'HEAD'], '/index.html', index)

  app.on(['GET', 'HEAD'], '/:dir/*', (c) => {
    if (!FRONTEND_DIRS.includes(c.req.param('dir'))) return c.json({ error: 'Not found', code: 'not_found' }, 404)
    return staticFile(c, config.frontendDir, c.req.path)
  })

  return app
}
