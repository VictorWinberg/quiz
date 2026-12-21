import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { ADMIN, game, PNG, quiz, startTestServer, wait } from './helpers.ts'

type Server = Awaited<ReturnType<typeof startTestServer>>

describe('pages and files', () => {
  let s: Server
  before(async () => void (s = await startTestServer()))
  after(() => s.cleanup())

  it('serves the app with the platform script and a content security policy', async () => {
    const res = await s.raw('/')
    const html = await res.text()
    assert.equal(res.status, 200)
    assert.ok(html.indexOf('/_standalone/platform.js') < html.indexOf('js/main.js'))
    assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'self'/)
    assert.equal((await s.raw('/_standalone/platform.js')).status, 200)
    assert.equal((await s.raw('/js/main.js')).headers.get('content-type'), 'text/javascript; charset=utf-8')
    assert.equal((await s.raw('/_admin/')).status, 200)
    // Code is never served from a cache without asking the server first.
    for (const path of ['/js/main.js', '/css/base.css', '/_standalone/platform.js']) {
      assert.equal((await s.raw(path)).headers.get('cache-control'), 'private, no-cache', path)
    }
  })

  it('serves nothing outside the app folders', async () => {
    for (const path of ['/server/server.py', '/README.md', '/.git/config', '/.gitignore', '/js/%2e%2e/server/server.py', '/js/..%2fserver/server.py', '/css/.hidden', '/_admin/../api/package.json', '/data/quiz.db']) {
      const res = await s.raw(path)
      assert.equal(res.status, 404, path)
      await res.arrayBuffer()
    }
  })

  it('supports ranges and cache validation', async () => {
    const part = await s.raw('/img/tune.mp4', { headers: { range: 'bytes=0-99' } })
    assert.equal(part.status, 206)
    assert.equal((await part.arrayBuffer()).byteLength, 100)
    const full = await s.raw('/css/base.css')
    await full.arrayBuffer()
    const again = await s.raw('/css/base.css', { headers: { 'if-none-match': full.headers.get('etag')! } })
    assert.equal(again.status, 304)
  })
})

describe('production build', () => {
  let s: Server
  let out: string
  before(async () => {
    out = mkdtempSync(join(tmpdir(), 'quiz-web-'))
    execFileSync(process.execPath, ['scripts/build-web.mjs', out], { stdio: 'pipe' })
    s = await startTestServer({ FRONTEND_DIR: out })
  })
  after(async () => {
    await s.cleanup()
    rmSync(out, { recursive: true, force: true })
  })

  it('serves a page whose scripts and styles have hashed names and can be cached forever', async () => {
    const html = await (await s.raw('/')).text()
    const files = [...html.matchAll(/(?:src|href)="(assets\/[\w-]+-[A-Z0-9]{8}\.(?:js|css))"/g)].map((m) => m[1])
    assert.equal(files.length, 4, html)
    assert.ok(!html.includes('/_standalone/platform.js') && !html.includes('js/main.js') && !html.includes('css/base.css'))
    for (const file of files) {
      const res = await s.raw('/' + file)
      assert.equal(res.status, 200, file)
      assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable', file)
      await res.arrayBuffer()
    }
    // Sample pictures keep their names; the unbuilt sources are not there.
    assert.equal((await s.raw('/img/flag.svg')).status, 200)
    assert.equal((await s.raw('/js/main.js')).status, 404)
  })

  it('builds the admin page the same way', async () => {
    const res = await s.raw('/_admin/')
    assert.equal(res.headers.get('cache-control'), 'no-store')
    const html = await res.text()
    const files = [...html.matchAll(/(?:src|href)="\/(assets\/admin-[A-Z0-9]{8}\.(?:js|css))"/g)].map((m) => m[1])
    assert.equal(files.length, 2, html)
    assert.ok(!html.includes('/js/admin.js') && !html.includes('/css/admin.css'))
    for (const file of files) assert.equal((await s.raw('/' + file)).status, 200, file)
  })
})

describe('identity and sign-in', () => {
  let s: Server
  before(async () => void (s = await startTestServer()))
  after(() => s.cleanup())

  it('gives each browser an anonymous identity in an HttpOnly cookie', async () => {
    const res = await s.raw('/api/identity', { method: 'POST', headers: { 'x-quiz': '1' } })
    const cookie = res.headers.get('set-cookie') ?? ''
    assert.match(cookie, /HttpOnly/)
    assert.match(cookie, /SameSite=Lax/)
    assert.match(cookie, /Secure/)
    const body = (await res.json()) as any
    assert.equal(body.host, false)
    const a = await s.browser()
    const b = await s.browser()
    assert.notEqual(a.uid, b.uid)
    assert.equal((await a.call('GET', '/api/me')).json.uid, a.uid)
  })

  it('refuses calls without a known browser, and changes without the custom header', async () => {
    assert.equal((await s.raw('/api/me')).status, 401)
    const b = await s.browser()
    assert.equal((await b.call('PUT', `/api/doc?path=players/${b.uid}`, { body: { game: 'left' }, csrf: false })).status, 403)
    assert.equal((await b.call('POST', '/api/logout', { csrf: false })).status, 403)
  })

  it('signs in Workspace accounts of the allowed domain only', async () => {
    const b = await s.browser()
    assert.equal((await b.signIn('anna@gmail.com', { hd: undefined })).json.code, 'domain_not_allowed')
    // A personal account cannot pass by having the right-looking address without the hd claim.
    assert.equal((await b.signIn('fake@pinmeto.com', { hd: undefined })).status, 403)
    assert.equal((await b.signIn('x@pinmeto.com.evil.io', { hd: 'pinmeto.com' })).status, 403)
    assert.equal((await b.signIn('late@pinmeto.com', { emailVerified: false })).status, 403)
    assert.equal((await b.call('POST', '/api/auth/google', { body: { credential: 'garbage' } })).status, 401)
    assert.equal((await b.call('POST', '/api/auth/dev', { body: { email: 'a@pinmeto.com' } })).status, 404)
    assert.equal((await b.call('GET', '/api/me')).json.host, false)

    const ok = await b.signIn('anna@pinmeto.com')
    assert.equal(ok.status, 200)
    assert.deepEqual((await b.call('GET', '/api/me')).json, { uid: ok.json.uid, host: true, admin: false, email: 'anna@pinmeto.com' })
    // The same host on another device is the same person.
    const other = await s.hostBrowser('anna@pinmeto.com')
    assert.equal(other.uid, b.uid)

    await b.call('POST', '/api/logout')
    assert.equal((await b.call('GET', '/api/me')).json.host, false)
  })

  it('signs a host out when the session has run out', async () => {
    const short = await startTestServer({ SESSION_HOURS: '0.00001' })
    try {
      const b = await short.hostBrowser('anna@pinmeto.com')
      await wait(60)
      assert.equal((await b.call('GET', '/api/me')).json.host, false)
    } finally {
      await short.cleanup()
    }
  })
})

describe('documents', () => {
  let s: Server
  before(async () => void (s = await startTestServer({ MAX_QUIZZES_PER_HOST: '3', MAX_GAMES_PER_HOST: '2', MAX_PLAYERS_PER_GAME: '2' })))
  after(() => s.cleanup())

  it('keeps quizzes private to the host who owns them', async () => {
    const anna = await s.hostBrowser('anna@pinmeto.com')
    const bo = await s.hostBrowser('bo@pinmeto.com')
    const player = await s.browser()
    assert.equal((await anna.set('quizzes/q1', quiz('Anna 1'))).status, 200)
    assert.equal((await anna.get('quizzes/q1')).json.data.title, 'Anna 1')
    assert.deepEqual((await anna.query('quizzes')).json.docs.map((d: any) => d.id), ['q1'])

    assert.equal((await bo.get('quizzes/q1')).status, 403)
    assert.equal((await bo.set('quizzes/q1', quiz('stolen'))).status, 403)
    assert.equal((await bo.del('quizzes/q1')).status, 403)
    assert.deepEqual((await bo.query('quizzes')).json.docs, [])
    for (const call of [player.get('quizzes/q1'), player.set('quizzes/q9', quiz()), player.query('quizzes'), player.del('quizzes/q1')]) {
      assert.equal((await call).status, 403)
    }
    assert.equal((await anna.get('quizzes/q1')).json.data.title, 'Anna 1')
    assert.equal((await anna.del('quizzes/q1')).status, 200)
    assert.equal((await anna.get('quizzes/q1')).json.exists, false)
  })

  it('limits quizzes per host and the size of documents', async () => {
    const host = await s.hostBrowser('cleo@pinmeto.com')
    for (const id of ['a', 'b', 'c']) assert.equal((await host.set(`quizzes/${id}`, quiz())).status, 200)
    assert.equal((await host.set('quizzes/d', quiz())).json.code, 'quota_quizzes')
    assert.equal((await host.set('quizzes/a', quiz('edited'))).status, 200)
    assert.equal((await host.set('quizzes/a', { title: 'x'.repeat(600_000) })).status, 413)
    assert.equal((await host.set('quizzes/a', ['not', 'an', 'object'])).status, 400)
    assert.equal((await host.get('quizzes/bad id!')).status, 400)
    assert.equal((await host.get('secrets/x')).status, 400)
  })

  it('lets only its host write a game, and anyone with the code read it', async () => {
    const anna = await s.hostBrowser('anna@pinmeto.com')
    const bo = await s.hostBrowser('bo@pinmeto.com')
    const player = await s.browser()
    assert.equal((await anna.set('games/111111', game(anna.uid, '111111'))).status, 200)
    assert.equal((await player.get('games/111111')).json.data.phase, 'lobby')
    assert.equal((await player.set('games/111111', game(player.uid, '111111'))).status, 403)
    assert.equal((await player.set('games/222222', game(player.uid, '222222'))).status, 403)
    assert.equal((await bo.set('games/111111', game(bo.uid, '111111'))).status, 403)
    assert.equal((await bo.del('games/111111')).status, 403)
    // A game cannot claim another host.
    assert.equal((await bo.set('games/333333', game(anna.uid, '333333'))).status, 400)

    // Nobody can list games. A host can ask for their own.
    assert.equal((await player.query('games')).status, 403)
    assert.equal((await bo.query('games')).status, 403)
    assert.equal((await bo.query('games', 'host', anna.uid)).status, 403)
    assert.deepEqual((await anna.query('games', 'host', anna.uid)).json.docs.map((d: any) => d.id), ['111111'])
  })

  it('lets a player write only their own record, and only the host of their game read it', async () => {
    const anna = await s.hostBrowser('anna@pinmeto.com')
    const bo = await s.hostBrowser('bo@pinmeto.com')
    await anna.set('games/444444', game(anna.uid, '444444'))
    const ada = await s.browser()
    const eve = await s.browser()
    const me = { game: '444444', name: 'Ada', answer: { qi: 0, picks: [1], ms: 900 } }
    assert.equal((await ada.set(`players/${ada.uid}`, me)).status, 200)
    assert.equal((await ada.get(`players/${ada.uid}`)).json.data.name, 'Ada')

    // Another player can neither read Ada's answer nor change it, nor list the players of the game.
    assert.equal((await eve.get(`players/${ada.uid}`)).status, 403)
    assert.equal((await eve.set(`players/${ada.uid}`, { game: '444444', name: 'Eve' })).status, 403)
    assert.equal((await eve.del(`players/${ada.uid}`)).status, 403)
    assert.equal((await eve.query('players', 'game', '444444')).status, 403)
    assert.equal((await eve.query('players')).status, 403)
    // Nor can a host of some other game.
    assert.equal((await bo.query('players', 'game', '444444')).status, 403)
    assert.equal((await bo.get(`players/${ada.uid}`)).status, 403)

    const players = (await anna.query('players', 'game', '444444')).json.docs
    assert.deepEqual(players.map((p: any) => p.data.name), ['Ada'])
    assert.equal((await anna.get(`players/${ada.uid}`)).json.data.answer.ms, 900)

    assert.equal((await eve.set(`players/${eve.uid}`, { game: '999999', name: 'Eve' })).json.code, 'no_such_game')
    assert.equal((await eve.set(`players/${eve.uid}`, { game: '444444', name: 'x'.repeat(20_000) })).status, 413)

    // The game holds two players (the limit in this test); leaving frees the place.
    assert.equal((await eve.set(`players/${eve.uid}`, { game: '444444', name: 'Eve' })).status, 200)
    const third = await s.browser()
    assert.equal((await third.set(`players/${third.uid}`, { game: '444444', name: 'Zed' })).json.code, 'game_full')
    assert.equal((await eve.set(`players/${eve.uid}`, { game: 'left', name: 'Eve' })).status, 200)
    assert.equal((await third.set(`players/${third.uid}`, { game: '444444', name: 'Zed' })).status, 200)
  })

  it('makes room for a new game by dropping the same host’s oldest, with its players', async () => {
    const host = await s.hostBrowser('dan@pinmeto.com')
    await host.set('games/500001', game(host.uid, '500001'))
    const p = await s.browser()
    await p.set(`players/${p.uid}`, { game: '500001', name: 'P' })
    await wait(5)
    await host.set('games/500002', game(host.uid, '500002'))
    await wait(5)
    await host.set('games/500003', game(host.uid, '500003'))
    assert.deepEqual((await host.query('games', 'host', host.uid)).json.docs.map((d: any) => d.id).sort(), ['500002', '500003'])
    assert.equal((await p.get(`players/${p.uid}`)).json.exists, false)
  })

  it('slows down guessing of game codes', async () => {
    const guesser = await s.browser()
    let last = 0
    for (let i = 0; i < 32; i++) last = (await guesser.get(`games/${600000 + i}`)).status
    assert.equal(last, 429)
  })
})

describe('uploads', () => {
  let s: Server
  before(async () => void (s = await startTestServer({ MAX_FILE_MB: '0.001', MAX_HOST_MB: '0.002' })))
  after(() => s.cleanup())
  const padded = (bytes: number, head: Uint8Array = PNG) => {
    const data = new Uint8Array(bytes)
    data.set(head)
    return data
  }

  it('accepts pictures and MP4 from hosts only, by content, within the limits', async () => {
    const host = await s.hostBrowser('anna@pinmeto.com')
    const player = await s.browser()
    const upload = (b: typeof host, raw: Uint8Array) => b.call('POST', '/api/upload', { raw, headers: { 'content-type': 'image/png' } })
    assert.equal((await upload(player, padded(500))).status, 403)
    assert.equal((await upload(host, new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'))).json.code, 'unsupported_type')
    assert.equal((await upload(host, padded(2000))).status, 413)

    const first = await upload(host, padded(900))
    assert.equal(first.status, 200)
    assert.deepEqual(Object.keys(first.json).sort(), ['contentType', 'id', 'sizeBytes', 'url'])
    assert.equal(first.json.contentType, 'image/png')
    const mp4 = new Uint8Array(900)
    mp4.set(new TextEncoder().encode('ftypisom'), 4)
    assert.equal((await upload(host, mp4)).json.contentType, 'video/mp4')
    // 1800 of about 2097 bytes used: the next one does not fit this host's space.
    assert.equal((await upload(host, padded(900))).json.code, 'quota_host')

    const served = await s.raw(first.json.url, { headers: { range: 'bytes=0-9' } })
    assert.equal(served.status, 206)
    assert.equal(served.headers.get('content-type'), 'image/png')
    assert.equal(served.headers.get('x-content-type-options'), 'nosniff')
    assert.equal((await served.arrayBuffer()).byteLength, 10)
    assert.equal((await s.raw('/_blob/nope')).status, 404)
  })

  it('removes uploads no quiz uses after a day, and keeps the ones in use', async () => {
    const host = await s.hostBrowser('bo@pinmeto.com')
    const used = (await host.call('POST', '/api/upload', { raw: padded(400) })).json
    const unused = (await host.call('POST', '/api/upload', { raw: padded(400) })).json
    await host.set('quizzes/q', { title: 'Q', questions: [{ text: 'Who?', img: used.id, options: [] }] })
    assert.equal(s.deps.blobs.sweep(), 0)
    s.deps.db.prepare('UPDATE blobs SET created_at = created_at - ? WHERE id IN (?, ?)').run(25 * 3600 * 1000, used.id, unused.id)
    assert.equal(s.deps.blobs.sweep(), 1)
    assert.equal((await s.raw(used.url)).status, 200)
    assert.equal((await s.raw(unused.url)).status, 404)
  })
})

describe('live updates', () => {
  let s: Server
  before(async () => void (s = await startTestServer()))
  after(() => s.cleanup())

  it('tells only the people in a game about it', async () => {
    const anna = await s.hostBrowser('anna@pinmeto.com')
    const bo = await s.hostBrowser('bo@pinmeto.com')
    await anna.set('games/700001', game(anna.uid, '700001'))
    await bo.set('games/700002', game(bo.uid, '700002'))
    const ada = await s.browser()
    const eve = await s.browser()

    const hostFeed = await anna.listen([{ path: 'players', field: 'game', value: '700001' }, { path: 'quizzes' }])
    const adaFeed = await ada.listen([{ path: 'games/700001' }])
    // Eve asks for things she may not see, and for the other game, which she may.
    const eveFeed = await eve.listen([{ path: 'games/700002' }, { path: 'players', field: 'game', value: '700001' }, { path: `players/${ada.uid}` }, { path: 'quizzes' }, { path: 'games' }])
    assert.deepEqual(hostFeed.watched.denied, [])
    assert.deepEqual(eveFeed.watched.denied, [1, 2, 3, 4])

    await ada.set(`players/${ada.uid}`, { game: '700001', name: 'Ada', answer: null })
    assert.equal((await hostFeed.waitFor((e) => e.t === 'change')).path, `players/${ada.uid}`)
    await anna.set('games/700001', game(anna.uid, '700001', { phase: 'question' }))
    assert.equal((await adaFeed.waitFor((e) => e.t === 'change')).path, 'games/700001')
    await anna.set('quizzes/mine', quiz())
    assert.equal((await hostFeed.waitFor((e) => e.path === 'quizzes/mine')).t, 'change')

    // Nudges stay inside the game, and only its host or its players can send them.
    await anna.call('POST', '/api/room', { body: { topic: 'g', data: { code: '700001', phase: 'question' } } })
    assert.equal((await adaFeed.waitFor((e) => e.t === 'room')).data.code, '700001')
    await ada.call('POST', '/api/room', { body: { topic: 'a', data: { code: '700001' } } })
    assert.equal((await hostFeed.waitFor((e) => e.t === 'room')).topic, 'a')
    await eve.call('POST', '/api/room', { body: { topic: 'g', data: { code: '700001' } } })
    await eve.call('POST', '/api/room', { body: { topic: 'a', data: { code: '700001' } } })
    await bo.call('POST', '/api/room', { body: { topic: 'g', data: { code: '700001' } } })
    await eve.call('POST', '/api/room', { body: { topic: 'spam', data: { code: '700001', text: 'hello everyone' } } })

    await wait(100)
    assert.deepEqual(eveFeed.events.map((e) => e.t), ['hello'])
    assert.equal(adaFeed.events.filter((e) => e.t === 'room').length, 1)
    assert.equal(hostFeed.events.filter((e) => e.t === 'room').length, 1)
    // Events carry the path only, never the document.
    assert.deepEqual(Object.keys(hostFeed.events.find((e) => e.t === 'change')).sort(), ['path', 't'])

    // A connection belongs to the browser that opened it.
    assert.equal((await eve.call('POST', '/api/watch', { body: { id: hostFeed.id, watches: [] } })).status, 404)
    for (const feed of [hostFeed, adaFeed, eveFeed]) feed.close()
  })
})

describe('admin and housekeeping', () => {
  let s: Server
  before(async () => void (s = await startTestServer()))
  after(() => s.cleanup())

  it('keeps admin endpoints for admins and supports block and delete', async () => {
    const admin = await s.hostBrowser(ADMIN)
    const frank = await s.hostBrowser('frank@pinmeto.com')
    const player = await s.browser()
    await frank.set('quizzes/fq', quiz('Frank quiz'))
    await frank.set('games/800001', game(frank.uid, '800001'))
    await player.set(`players/${player.uid}`, { game: '800001', name: 'Secret Name' })
    const upload = (await frank.call('POST', '/api/upload', { raw: PNG })).json

    for (const path of ['overview', 'hosts', 'quizzes', 'games', 'log']) {
      assert.equal((await frank.call('GET', `/api/admin/${path}`)).status, 403, path)
      assert.equal((await player.call('GET', `/api/admin/${path}`)).status, 403, path)
      assert.equal((await admin.call('GET', `/api/admin/${path}`)).status, 200, path)
    }
    assert.equal((await frank.call('DELETE', '/api/admin/quizzes/fq')).status, 403)

    const hosts = (await admin.call('GET', '/api/admin/hosts')).json.hosts
    const row = hosts.find((h: any) => h.email === 'frank@pinmeto.com')
    assert.deepEqual([row.quizzes, row.games, row.uploads, row.bytes], [1, 1, 1, PNG.byteLength])
    assert.equal((await admin.call('GET', '/api/admin/quizzes/fq')).json.title, 'Frank quiz')
    const games = (await admin.call('GET', '/api/admin/games')).json
    assert.equal(games.games[0].players, 1)
    assert.ok(!JSON.stringify(games).includes('Secret Name'))

    // Blocking takes effect at once: the browser is an ordinary visitor again and cannot sign back in.
    assert.equal((await admin.call('POST', `/api/admin/hosts/${row.id}/block`, { body: { blocked: true } })).json.blocked, true)
    assert.equal((await frank.call('GET', '/api/me')).json.host, false)
    assert.equal((await frank.get('quizzes/fq')).status, 403)
    assert.equal((await frank.signIn('frank@pinmeto.com')).json.code, 'blocked')

    assert.equal((await admin.call('DELETE', `/api/admin/hosts/${row.id}`)).status, 200)
    assert.equal((await admin.call('GET', '/api/admin/quizzes/fq')).status, 404)
    assert.equal((await player.get('games/800001')).json.exists, false)
    assert.equal((await s.raw(upload.url)).status, 404)
    assert.equal((await admin.call('DELETE', `/api/admin/hosts/${admin.uid}`)).status, 400)
    const log = (await admin.call('GET', '/api/admin/log')).json.log
    assert.deepEqual(log.map((l: any) => l.action), ['delete_host', 'block_host'])
  })

  it('lets a host delete their own account and everything in it', async () => {
    const host = await s.hostBrowser('gone@pinmeto.com')
    await host.set('quizzes/g', quiz())
    assert.equal((await host.call('DELETE', '/api/me')).status, 200)
    assert.equal((await host.call('GET', '/api/me')).json.host, false)
    const again = await s.hostBrowser('gone@pinmeto.com')
    assert.deepEqual((await again.query('quizzes')).json.docs, [])
  })

  it('deletes games and player records after the retention period, but not quizzes', async () => {
    const host = await s.hostBrowser('old@pinmeto.com')
    await host.set('quizzes/keep', quiz())
    await host.set('games/900001', game(host.uid, '900001'))
    const p = await s.browser()
    await p.set(`players/${p.uid}`, { game: '900001', name: 'P' })
    assert.equal(s.deps.store.sweep(), 0)
    s.deps.db.prepare('UPDATE docs SET updated_at = updated_at - ?').run(31 * 24 * 3600 * 1000)
    assert.equal(s.deps.store.sweep(), 2)
    assert.equal((await host.get('quizzes/keep')).json.exists, true)
    assert.equal((await host.get('games/900001')).json.exists, false)
  })
})
