import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GoogleClaims } from '../src/auth.ts'
import { loadConfig } from '../src/config.ts'
import { HttpError } from '../src/http.ts'
import { start } from '../src/server.ts'

export const ADMIN = 'admin@pinmeto.com'
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(24).fill(7)])

/** A fake Google: the "credential" is the JSON of the claims Google would have signed. */
const fakeGoogle = async (credential: string): Promise<GoogleClaims> => {
  try {
    return JSON.parse(credential) as GoogleClaims
  } catch {
    throw new HttpError(401, 'invalid_credential', 'bad credential')
  }
}

type Options = { body?: unknown; raw?: Uint8Array; headers?: Record<string, string>; csrf?: boolean }

export async function startTestServer(env: Record<string, string> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'quiz-test-'))
  const config = loadConfig({ NODE_ENV: 'production', PORT: '0', DATA_DIR: dataDir, ADMIN_EMAILS: ADMIN, GOOGLE_CLIENT_ID: 'test-client', ...env })
  const running = await start(config, { verifyGoogle: fakeGoogle, inMemory: true })
  const base = `http://127.0.0.1:${running.port}`

  /** One browser: keeps its cookie between calls, like a real one. */
  const browser = async () => {
    let cookie = ''
    const call = async (method: string, path: string, opts: Options = {}) => {
      const headers: Record<string, string> = { ...opts.headers }
      if (cookie) headers.cookie = cookie
      if (opts.csrf !== false) headers['x-quiz'] = '1'
      let body: BodyInit | undefined
      if (opts.raw) body = opts.raw as unknown as BodyInit
      else if (opts.body !== undefined) {
        headers['content-type'] = 'application/json'
        body = JSON.stringify(opts.body)
      }
      const res = await fetch(base + path, { method, headers, body, redirect: 'manual' })
      const set = res.headers.get('set-cookie')
      if (set) cookie = set.split(';')[0]!
      const text = await res.text()
      let json: any = null
      try {
        json = text ? JSON.parse(text) : null
      } catch {
        json = text
      }
      return { status: res.status, json, headers: res.headers, setCookie: set }
    }
    const identity = await call('POST', '/api/identity')
    const self = {
      call,
      uid: identity.json.uid as string,
      cookie: () => cookie,
      get: (path: string) => call('GET', `/api/doc?path=${path}`),
      set: (path: string, body: unknown) => call('PUT', `/api/doc?path=${path}`, { body }),
      del: (path: string) => call('DELETE', `/api/doc?path=${path}`),
      query: (path: string, field?: string, value?: unknown) =>
        call('GET', `/api/query?path=${path}` + (field ? `&field=${field}&value=${encodeURIComponent(JSON.stringify(value))}` : '')),
      /** Signs this browser in as a host. Its uid becomes the host's id. */
      signIn: async (email: string, claims: Partial<GoogleClaims> = {}) => {
        const credential = JSON.stringify({ sub: `sub-${email}`, email, emailVerified: true, hd: email.split('@')[1], ...claims })
        const res = await call('POST', '/api/auth/google', { body: { credential } })
        if (res.status === 200) self.uid = res.json.uid
        return res
      },
      /** Opens the live connection and collects what arrives. */
      listen: async (watches: unknown[]) => {
        const abort = new AbortController()
        const res = await fetch(`${base}/api/events`, { headers: { cookie }, signal: abort.signal })
        const events: any[] = []
        const waiters: { test: (e: any) => boolean; resolve: (e: any) => void }[] = []
        const reader = res.body!.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        void (async () => {
          try {
            for (;;) {
              const { value, done } = await reader.read()
              if (done) break
              buffer += decoder.decode(value, { stream: true })
              let at: number
              while ((at = buffer.indexOf('\n\n')) >= 0) {
                const block = buffer.slice(0, at)
                buffer = buffer.slice(at + 2)
                if (!block.startsWith('data: ')) continue
                const event = JSON.parse(block.slice(6))
                events.push(event)
                for (const w of [...waiters]) if (w.test(event)) (waiters.splice(waiters.indexOf(w), 1), w.resolve(event))
              }
            }
          } catch {
            // closed
          }
        })()
        const waitFor = (test: (e: any) => boolean, ms = 2000) =>
          new Promise<any>((resolve, reject) => {
            const found = events.find(test)
            if (found) return resolve(found)
            const timer = setTimeout(() => reject(new Error('timed out waiting for event')), ms)
            waiters.push({ test, resolve: (e) => (clearTimeout(timer), resolve(e)) })
          })
        const hello = await waitFor((e) => e.t === 'hello')
        const watched = await call('POST', '/api/watch', { body: { id: hello.id, watches } })
        return { events, waitFor, watched: watched.json, id: hello.id as string, status: res.status, close: () => abort.abort() }
      },
    }
    return self
  }

  const hostBrowser = async (email: string) => {
    const b = await browser()
    const res = await b.signIn(email)
    if (res.status !== 200) throw new Error(`sign-in failed: ${res.status}`)
    return b
  }

  return {
    ...running,
    base,
    browser,
    hostBrowser,
    raw: (path: string, init?: RequestInit) => fetch(base + path, init),
    async cleanup() {
      await running.stop()
      rmSync(dataDir, { recursive: true, force: true })
    },
  }
}

export const quiz = (title = 'Sample') => ({
  title,
  questions: [{ text: 'Who?', img: null, time: 20, mode: 'one', options: [{ text: 'A', ok: true }, { text: 'B', ok: false }] }],
})
export const game = (hostUid: string, code: string, extra: Record<string, unknown> = {}) => ({ code, host: hostUid, phase: 'lobby', title: 'Sample', qi: 0, updated: Date.now(), ...extra })
export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
