import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { ADMIN, PNG, sampleQuiz, startTestServer } from './helpers.ts'

describe('http api', () => {
  let s: Awaited<ReturnType<typeof startTestServer>>
  before(async () => {
    s = await startTestServer({ MAX_FILE_MB: '0.001', MAX_QUIZ_MB: '0.002', MAX_QUIZZES_PER_CREATOR: '3' })
  })
  after(() => s.cleanup())

  it('answers health checks', async () => {
    const res = await s.api('GET', '/v1/health')
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  })

  it('only answers CORS for allowed origins', async () => {
    const preflight = (origin: string) =>
      s.api('OPTIONS', '/v1/quizzes', { headers: { origin, 'access-control-request-method': 'POST' } })
    assert.equal((await preflight('https://allowed.example')).headers.get('access-control-allow-origin'), 'https://allowed.example')
    assert.equal((await preflight('https://evil.example')).headers.get('access-control-allow-origin'), null)
    // Localhost is only allowed outside production.
    assert.equal((await preflight('http://localhost:5173')).headers.get('access-control-allow-origin'), null)
  })

  it('signs in Workspace accounts of the allowed domain only', async () => {
    assert.equal((await s.signIn('anna@pinmeto.com')).status, 200)
    assert.equal((await s.signIn('anna@gmail.com', { hd: undefined })).json.error.code, 'domain_not_allowed')
    // A personal account cannot pass by having the right-looking address without the hd claim.
    assert.equal((await s.signIn('fake@pinmeto.com', { hd: undefined })).status, 403)
    assert.equal((await s.signIn('x@pinmeto.com.evil.io', { hd: 'pinmeto.com' })).status, 403)
    assert.equal((await s.signIn('late@pinmeto.com', { emailVerified: false })).status, 403)
    assert.equal((await s.api('POST', '/v1/auth/google', { body: { credential: 'garbage' } })).status, 401)
    assert.equal((await s.api('POST', '/v1/auth/dev', { body: { email: 'a@pinmeto.com' } })).status, 404)
  })

  it('requires a valid session for creator endpoints', async () => {
    assert.equal((await s.api('GET', '/v1/quizzes')).status, 401)
    assert.equal((await s.api('GET', '/v1/quizzes', { token: 'nope' })).status, 401)
    assert.equal((await s.api('POST', '/v1/rooms', { body: { quizId: 'x' } })).status, 401)
  })

  it('creates, reads, updates and deletes quizzes for their owner only', async () => {
    const anna = await s.tokenFor('anna@pinmeto.com')
    const bo = await s.tokenFor('bo@pinmeto.com')
    const created = await s.api('POST', '/v1/quizzes', { token: anna, body: sampleQuiz() })
    assert.equal(created.status, 201)
    const id = created.json.id
    assert.equal((await s.api('GET', `/v1/quizzes/${id}`, { token: anna })).json.questions.length, 2)
    assert.equal((await s.api('GET', `/v1/quizzes/${id}`, { token: bo })).status, 404)
    assert.equal((await s.api('PUT', `/v1/quizzes/${id}`, { token: bo, body: sampleQuiz() })).status, 404)
    assert.equal((await s.api('DELETE', `/v1/quizzes/${id}`, { token: bo })).status, 404)
    const updated = await s.api('PUT', `/v1/quizzes/${id}`, { token: anna, body: { ...sampleQuiz(1), title: 'Renamed' } })
    assert.equal(updated.json.title, 'Renamed')
    assert.equal((await s.api('GET', '/v1/quizzes', { token: anna })).json.quizzes.length, 1)
    assert.equal((await s.api('GET', '/v1/quizzes', { token: bo })).json.quizzes.length, 0)
    assert.equal((await s.api('DELETE', `/v1/quizzes/${id}`, { token: anna })).status, 204)
  })

  it('rejects malformed quizzes', async () => {
    const token = await s.tokenFor('anna@pinmeto.com')
    const post = (body: unknown) => s.api('POST', '/v1/quizzes', { token, body })
    const q = sampleQuiz(1).questions[0]!
    assert.equal((await post({ title: '' })).status, 400)
    assert.equal((await post({ title: 'x'.repeat(101) })).status, 400)
    assert.equal((await post({ title: 'T', questions: [{ ...q, correct: 3 }] })).status, 400)
    assert.equal((await post({ title: 'T', questions: [{ ...q, options: ['only one'] }] })).status, 400)
    assert.equal((await post({ title: 'T', questions: [{ ...q, timeLimit: 1 }] })).status, 400)
    assert.equal((await post({ title: 'T', questions: Array(51).fill(q) })).status, 400)
    assert.equal((await post('just a string')).status, 400)
  })

  it('enforces upload type, size and quotas', async () => {
    const token = await s.tokenFor('cleo@pinmeto.com')
    const quiz = (await s.api('POST', '/v1/quizzes', { token, body: sampleQuiz(1) })).json
    const upload = (raw: Uint8Array) => s.api('POST', `/v1/quizzes/${quiz.id}/images`, { token, raw })

    assert.equal((await upload(new TextEncoder().encode('<svg onload=alert(1)>'))).json.error.code, 'unsupported_type')
    const big = new Uint8Array(2000)
    big.set(PNG)
    assert.equal((await upload(big)).status, 413)

    const padded = new Uint8Array(900)
    padded.set(PNG)
    const first = await upload(padded)
    assert.equal(first.status, 201)
    assert.equal(first.json.mime, 'image/png')
    const served = await s.api('GET', `/v1/images/${first.json.id}`)
    assert.equal(served.headers.get('content-type'), 'image/png')
    assert.equal((await upload(padded)).status, 201)
    // Third image would pass the per-quiz byte limit (2 x 900 of about 2097 bytes used).
    assert.equal((await upload(padded)).json.error.code, 'quota_quiz')

    // Saving the quiz with only the first image deletes the unused one.
    const body = { title: 'Q', questions: [{ ...sampleQuiz(1).questions[0], imageId: first.json.id }] }
    assert.equal((await s.api('PUT', `/v1/quizzes/${quiz.id}`, { token, body })).status, 200)
    assert.equal((await s.api('GET', '/v1/me', { token })).json.usage.bytes, 900)

    // Another creator cannot attach or upload to this quiz.
    const other = await s.tokenFor('dan@pinmeto.com')
    assert.equal((await s.api('POST', `/v1/quizzes/${quiz.id}/images`, { token: other, raw: padded })).status, 404)
    const theirs = (await s.api('POST', '/v1/quizzes', { token: other, body: sampleQuiz(1) })).json
    assert.equal((await s.api('PUT', `/v1/quizzes/${theirs.id}`, { token: other, body })).status, 400)

    await s.api('DELETE', `/v1/quizzes/${quiz.id}`, { token })
    assert.equal((await s.api('GET', `/v1/images/${first.json.id}`)).status, 404)
  })

  it('limits the number of quizzes per creator', async () => {
    const token = await s.tokenFor('eve@pinmeto.com')
    for (let i = 0; i < 3; i++) assert.equal((await s.api('POST', '/v1/quizzes', { token, body: sampleQuiz(1) })).status, 201)
    assert.equal((await s.api('POST', '/v1/quizzes', { token, body: sampleQuiz(1) })).json.error.code, 'quota_quizzes')
  })

  it('refuses oversized JSON bodies', async () => {
    const token = await s.tokenFor('anna@pinmeto.com')
    const res = await s.api('POST', '/v1/quizzes', { token, body: { title: 'x', pad: 'y'.repeat(300_000) } })
    assert.equal(res.status, 413)
  })

  it('keeps admin endpoints for admins and supports block and delete', async () => {
    const admin = await s.tokenFor(ADMIN)
    const frank = await s.tokenFor('frank@pinmeto.com')
    const quiz = (await s.api('POST', '/v1/quizzes', { token: frank, body: sampleQuiz(1) })).json

    for (const path of ['overview', 'creators', 'quizzes', 'rounds', 'log']) {
      assert.equal((await s.api('GET', `/v1/admin/${path}`, { token: frank })).status, 403, path)
      assert.equal((await s.api('GET', `/v1/admin/${path}`)).status, 401, path)
      assert.equal((await s.api('GET', `/v1/admin/${path}`, { token: admin })).status, 200, path)
    }
    assert.equal((await s.api('DELETE', `/v1/admin/quizzes/${quiz.id}`, { token: frank })).status, 403)

    const creators = (await s.api('GET', '/v1/admin/creators', { token: admin })).json.creators
    const row = creators.find((c: any) => c.email === 'frank@pinmeto.com')
    assert.equal(row.quizzes, 1)
    assert.equal((await s.api('GET', `/v1/admin/quizzes/${quiz.id}`, { token: admin })).json.title, 'Sample')

    const block = await s.api('POST', `/v1/admin/creators/${row.id}/block`, { token: admin, body: { blocked: true } })
    assert.equal(block.json.blocked, true)
    // The existing session stops working at once, and signing in again is refused.
    assert.equal((await s.api('GET', '/v1/quizzes', { token: frank })).status, 403)
    assert.equal((await s.signIn('frank@pinmeto.com')).json.error.code, 'blocked')

    assert.equal((await s.api('DELETE', `/v1/admin/creators/${row.id}`, { token: admin })).status, 204)
    assert.equal((await s.api('GET', `/v1/admin/quizzes/${quiz.id}`, { token: admin })).status, 404)
    const self = creators.find((c: any) => c.email === ADMIN)
    assert.equal((await s.api('DELETE', `/v1/admin/creators/${self.id}`, { token: admin })).status, 400)
    const log = (await s.api('GET', '/v1/admin/log', { token: admin })).json.log
    assert.deepEqual(log.map((l: any) => l.action), ['delete_creator', 'block_creator'])
  })

  it('lets creators delete their own account and data', async () => {
    const token = await s.tokenFor('gone@pinmeto.com')
    await s.api('POST', '/v1/quizzes', { token, body: sampleQuiz(1) })
    assert.equal((await s.api('DELETE', '/v1/me', { token })).status, 204)
    assert.equal((await s.api('GET', '/v1/me', { token })).status, 401)
  })

  it('slows down room code guessing', async () => {
    let last = 0
    for (let i = 0; i < 32; i++) last = (await s.api('GET', '/v1/rooms/ZZZZZZ')).status
    assert.equal(last, 429)
  })
})
