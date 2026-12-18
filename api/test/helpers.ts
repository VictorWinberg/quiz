import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import type { GoogleClaims } from '../src/auth.ts'
import { loadConfig } from '../src/config.ts'
import { HttpError } from '../src/http.ts'
import { start } from '../src/server.ts'

export const ADMIN = 'admin@pinmeto.com'
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])

/** A fake Google: the "credential" is the JSON of the claims Google would have signed. */
const fakeGoogle = async (credential: string): Promise<GoogleClaims> => {
  try {
    return JSON.parse(credential) as GoogleClaims
  } catch {
    throw new HttpError(401, 'invalid_credential', 'bad credential')
  }
}

export async function startTestServer(env: Record<string, string> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'quiz-test-'))
  const config = loadConfig({
    NODE_ENV: 'production',
    PORT: '0',
    DATA_DIR: dataDir,
    SESSION_SECRET: 'test-secret-test-secret-test-secret',
    ADMIN_EMAILS: ADMIN,
    ALLOWED_ORIGINS: 'https://allowed.example',
    GOOGLE_CLIENT_ID: 'test-client',
    ...env,
  })
  const running = await start(config, { verifyGoogle: fakeGoogle, inMemory: true })
  const base = `http://127.0.0.1:${running.port}`

  const api = async (method: string, path: string, opts: { token?: string; body?: unknown; raw?: Uint8Array; headers?: Record<string, string> } = {}) => {
    const headers: Record<string, string> = { ...opts.headers }
    if (opts.token) headers.authorization = `Bearer ${opts.token}`
    let body: BodyInit | undefined
    if (opts.raw) body = opts.raw as unknown as BodyInit
    else if (opts.body !== undefined) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(opts.body)
    }
    const res = await fetch(base + path, { method, headers, body })
    const text = await res.text()
    let json: any = null
    try {
      json = text ? JSON.parse(text) : null
    } catch {
      json = text
    }
    return { status: res.status, json, headers: res.headers }
  }

  const signIn = async (email: string, claims: Partial<GoogleClaims> = {}) => {
    const credential = JSON.stringify({ sub: `sub-${email}`, email, emailVerified: true, hd: email.split('@')[1], ...claims })
    return api('POST', '/v1/auth/google', { body: { credential } })
  }
  const tokenFor = async (email: string) => (await signIn(email)).json.token as string

  return {
    ...running,
    base,
    api,
    signIn,
    tokenFor,
    async cleanup() {
      await running.stop()
      rmSync(dataDir, { recursive: true, force: true })
    },
  }
}

export const sampleQuiz = (questions = 2) => ({
  title: 'Sample',
  questions: Array.from({ length: questions }, (_, i) => ({
    text: `Question ${i + 1}?`,
    options: ['A', 'B', 'C'],
    correct: 1,
    timeLimit: 5,
  })),
})

/** A WebSocket client that records every message and lets a test wait for a particular one. */
export async function connect(base: string, code: string, role: 'host' | 'player', token: string, headers: Record<string, string> = {}) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/v1/rooms/${code}/ws`, { headers })
  const messages: any[] = []
  const waiters: { test: (m: any) => boolean; resolve: (m: any) => void }[] = []
  ws.on('message', (data) => {
    const message = JSON.parse(data.toString())
    messages.push(message)
    for (const w of [...waiters]) {
      if (w.test(message)) {
        waiters.splice(waiters.indexOf(w), 1)
        w.resolve(message)
      }
    }
  })
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('error', reject)
    ws.once('unexpected-response', (_req, res) => reject(new Error(`handshake ${res.statusCode}`)))
  })
  const waitFor = (test: (m: any) => boolean, ms = 3000) =>
    new Promise<any>((resolve, reject) => {
      const found = messages.find(test)
      if (found) return resolve(found)
      const timer = setTimeout(() => reject(new Error('timed out waiting for message')), ms)
      waiters.push({ test, resolve: (m) => (clearTimeout(timer), resolve(m)) })
    })
  ws.send(JSON.stringify({ type: 'auth', role, token }))
  return {
    ws,
    messages,
    waitFor,
    /** Waits for the next message matching the test that arrives after this call. */
    next(test: (m: any) => boolean, ms = 3000) {
      const from = messages.length
      return new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timed out waiting for message')), ms)
        waiters.push({ test: (m) => messages.indexOf(m) >= from && test(m), resolve: (m) => (clearTimeout(timer), resolve(m)) })
      })
    },
    send: (message: unknown) => ws.send(JSON.stringify(message)),
    close: () => ws.close(),
  }
}
