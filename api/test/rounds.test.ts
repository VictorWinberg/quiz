import assert from 'node:assert/strict'
import { after, before, describe, it, mock } from 'node:test'
import { loadConfig } from '../src/config.ts'
import { openDb } from '../src/db.ts'
import type { Quiz } from '../src/quizzes.ts'
import { RoomManager } from '../src/rooms.ts'
import { connect, sampleQuiz, startTestServer } from './helpers.ts'

const isPhase = (phase: string, index?: number) => (m: any) =>
  m.type === 'state' && m.phase === phase && (index === undefined || m.questionIndex === index)

describe('live rounds over websockets', () => {
  let s: Awaited<ReturnType<typeof startTestServer>>
  let hostToken: string
  let quizId: string
  before(async () => {
    s = await startTestServer()
    hostToken = await s.tokenFor('host@pinmeto.com')
    quizId = (await s.api('POST', '/v1/quizzes', { token: hostToken, body: sampleQuiz(2) })).json.id
  })
  after(() => s.cleanup())

  const newRoom = async () => (await s.api('POST', '/v1/rooms', { token: hostToken, body: { quizId } })).json.code as string
  const join = async (code: string, nickname: string) => (await s.api('POST', `/v1/rooms/${code}/join`, { body: { nickname } })).json

  it('plays a full round with server-side scoring', async () => {
    const code = await newRoom()
    assert.match(code, /^[A-Z2-9]{6}$/)
    const host = await connect(s.base, code, 'host', hostToken)
    await host.waitFor(isPhase('lobby'))

    const ada = await join(code, 'Ada')
    const bob = await join(code, 'Bob')
    assert.equal((await s.api('POST', `/v1/rooms/${code}/join`, { body: { nickname: 'ada' } })).json.error.code, 'nickname_taken')
    assert.equal((await s.api('POST', `/v1/rooms/${code}/join`, { body: { nickname: '' } })).status, 400)
    assert.equal((await s.api('GET', `/v1/rooms/${code.toLowerCase()}`)).json.playerCount, 2)

    const a = await connect(s.base, code, 'player', ada.token)
    const b = await connect(s.base, code, 'player', bob.token)
    await a.waitFor(isPhase('lobby'))
    await b.waitFor(isPhase('lobby'))

    // Players cannot drive the round.
    a.send({ type: 'start' })
    assert.equal((await a.waitFor((m) => m.type === 'error')).code, 'unknown_message')

    host.send({ type: 'start' })
    const q0 = await a.waitFor(isPhase('question', 0))
    assert.deepEqual(q0.question.options, ['A', 'B', 'C'])
    // Nothing in a question-phase message tells a player which option is right.
    assert.ok(!JSON.stringify(q0).includes('correct":1'))
    assert.equal(q0.reveal, undefined)
    assert.equal(q0.leaderboard, undefined)
    assert.equal((await s.api('POST', `/v1/rooms/${code}/join`, { body: { nickname: 'Late' } })).json.error.code, 'already_started')

    a.send({ type: 'answer', choice: 1 })
    const ack = await a.waitFor((m) => m.type === 'state' && m.you?.answered)
    assert.equal(ack.you.choice, 1)
    assert.equal(ack.you.correct, null)
    assert.equal(ack.you.score, 0)
    a.send({ type: 'answer', choice: 2 })
    assert.equal((await a.waitFor((m) => m.code === 'already_answered')).type, 'error')
    b.send({ type: 'answer', choice: 7 })
    assert.equal((await b.waitFor((m) => m.code === 'invalid_choice')).type, 'error')

    // Everyone has answered once Bob does, so the question closes without waiting for the timer.
    b.send({ type: 'answer', choice: 0 })
    const r0 = await a.waitFor(isPhase('reveal', 0))
    assert.equal(r0.reveal.correct, 1)
    assert.deepEqual(r0.reveal.counts, [1, 1, 0])
    assert.equal(r0.you.correct, true)
    assert.ok(r0.you.points > 500 && r0.you.points <= 1000)
    assert.equal(r0.you.rank, 1)
    const rb = await b.waitFor(isPhase('reveal', 0))
    assert.equal(rb.you.points, 0)
    assert.equal(rb.you.rank, 2)

    // Answers after the question closed are refused.
    b.send({ type: 'answer', choice: 1 })
    assert.equal((await b.waitFor((m) => m.code === 'question_closed')).type, 'error')

    host.send({ type: 'next' })
    await a.waitFor(isPhase('question', 1))

    // A player who reconnects gets the current state and keeps their score.
    a.close()
    const a2 = await connect(s.base, code, 'player', ada.token)
    const resumed = await a2.waitFor(isPhase('question', 1))
    assert.equal(resumed.you.score, r0.you.points)

    host.send({ type: 'close' })
    await a2.waitFor(isPhase('reveal', 1))
    host.send({ type: 'next' })
    const done = await host.waitFor(isPhase('finished'))
    assert.deepEqual(done.leaderboard.map((l: any) => l.nickname), ['Ada', 'Bob'])

    const admin = await s.tokenFor('admin@pinmeto.com')
    const rounds = (await s.api('GET', '/v1/admin/rounds', { token: admin })).json.rounds
    assert.equal(rounds.length, 1)
    assert.equal(rounds[0].players, 2)
    assert.equal(rounds[0].host, 'host@pinmeto.com')
    assert.ok(!JSON.stringify(rounds).includes('Ada'))
    assert.equal((await s.api('GET', `/v1/quizzes/${quizId}`, { token: hostToken })).json.timesPlayed, 1)
    for (const c of [host, a2, b]) c.close()
  })

  it('only lets the host of the round act as host, and supports kick', async () => {
    const code = await newRoom()
    const other = await s.tokenFor('other@pinmeto.com')
    const impostor = await connect(s.base, code, 'host', other)
    assert.equal((await impostor.waitFor((m) => m.type === 'error')).code, 'forbidden')
    const stranger = await connect(s.base, code, 'player', 'made-up-token')
    assert.equal((await stranger.waitFor((m) => m.type === 'error')).code, 'unauthorized')

    const host = await connect(s.base, code, 'host', hostToken)
    const rude = await join(code, 'Rude name')
    const r = await connect(s.base, code, 'player', rude.token)
    await r.waitFor(isPhase('lobby'))
    host.send({ type: 'kick', nickname: 'Rude name' })
    await r.waitFor((m) => m.type === 'kicked')
    const state = await host.next((m) => m.type === 'state' && m.playerCount === 0)
    assert.deepEqual(state.host.players, [])
    host.send({ type: 'end' })
    await host.waitFor(isPhase('finished'))
    for (const c of [host, impostor, stranger]) c.close()
  })

  it('refuses websocket handshakes from other origins and unknown rooms', async () => {
    const code = await newRoom()
    await assert.rejects(connect(s.base, code, 'host', hostToken, { origin: 'https://evil.example' }), /handshake 403/)
    await assert.rejects(connect(s.base, 'NOPE22', 'host', hostToken), /handshake 404/)
    const ok = await connect(s.base, code, 'host', hostToken, { origin: 'https://allowed.example' })
    await ok.waitFor(isPhase('lobby'))
    ok.close()
  })

  it('caps the rounds one host can have open', async () => {
    // Three rooms are open from the tests above (one finished, which does not count) plus these.
    let status = 201
    for (let i = 0; i < 4 && status === 201; i++) {
      status = (await s.api('POST', '/v1/rooms', { token: hostToken, body: { quizId } })).status
    }
    assert.equal(status, 409)
  })
})

describe('round timing', () => {
  it('closes a question at its deadline and scores by speed', () => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
    try {
      const config = loadConfig({ SESSION_SECRET: 'x'.repeat(32) })
      const db = openDb(':memory:')
      db.prepare("INSERT INTO users (id, google_sub, email, created_at, last_login_at) VALUES ('h', 's', 'h@pinmeto.com', 0, 0)").run()
      const rooms = new RoomManager(db, config, (id) => `/img/${id}`)
      const quiz = { id: 'q', ownerId: 'h', ...sampleQuiz(1), questions: [{ text: 'Q', options: ['A', 'B'], correct: 0, timeLimit: 10, imageId: null }] } as unknown as Quiz
      const room = rooms.create({ id: 'h', email: 'h@pinmeto.com', blocked: false, isAdmin: false }, quiz)
      const fast = rooms.join(room.code, 'Fast')
      const slow = rooms.join(room.code, 'Slow')
      const never = rooms.join(room.code, 'Never')
      rooms.hostAction(room, { type: 'start' })

      mock.timers.tick(1000)
      rooms.answer(room, fast.playerId, 0)
      mock.timers.tick(8000)
      rooms.answer(room, slow.playerId, 0)
      assert.equal(room.phase, 'question')
      mock.timers.tick(1000)
      assert.equal(room.phase, 'reveal')
      assert.throws(() => rooms.answer(room, never.playerId, 0), /closed/)

      const score = (id: string) => (rooms.state(room, { role: 'player', playerId: id }).you as any).score
      assert.equal(score(fast.playerId), 950)
      assert.equal(score(slow.playerId), 550)
      assert.equal(score(never.playerId), 0)

      // Rooms disappear on their own.
      rooms.hostAction(room, { type: 'next' })
      assert.equal(room.phase, 'finished')
      mock.timers.tick(11 * 60 * 1000)
      assert.equal(rooms.find(room.code), undefined)
    } finally {
      mock.timers.reset()
    }
  })
})
