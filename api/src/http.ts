import type { Context } from 'hono'
import type { Config } from './config.ts'
import type { Db } from './db.ts'
import type { GoogleVerifier } from './auth.ts'
import type { RoomManager } from './rooms.ts'
import type { QuizStore } from './quizzes.ts'

export type User = { id: string; email: string; blocked: boolean; isAdmin: boolean }

export type Deps = {
  config: Config
  db: Db
  quizzes: QuizStore
  verifyGoogle: GoogleVerifier
  rooms: RoomManager
}

export type Env = { Variables: { user: User } }
export type Ctx = Context<Env>

/** An error the client caused or can act on. Sent as { error: { code, message } }. */
export class HttpError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export const now = () => Date.now()

/** Reads a JSON body of at most maxBytes. */
export async function readJson(c: Ctx, maxBytes: number): Promise<unknown> {
  const buf = await readBody(c, maxBytes)
  try {
    return JSON.parse(new TextDecoder().decode(buf))
  } catch {
    throw new HttpError(400, 'invalid_json', 'The request body is not valid JSON.')
  }
}

/** Reads the raw body, refusing early (Content-Length) and while streaming if it exceeds maxBytes. */
export async function readBody(c: Ctx, maxBytes: number): Promise<Uint8Array> {
  const tooLarge = () => new HttpError(413, 'too_large', `The request body is larger than ${maxBytes} bytes.`)
  if (Number(c.req.header('content-length') ?? 0) > maxBytes) throw tooLarge()
  const body = c.req.raw.body
  if (!body) return new Uint8Array()
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength
    if (size > maxBytes) throw tooLarge()
    chunks.push(chunk)
  }
  const out = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

/** Fixed-window counter kept in memory. Keys are never written to disk or logs. */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>()
  private max: number
  private windowMs: number
  constructor(max: number, windowMs: number) {
    this.max = max
    this.windowMs = windowMs
  }
  /** Counts one hit. Returns false when the key is over its limit. */
  hit(key: string): boolean {
    const t = now()
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.resetAt <= t) this.hits.delete(k)
    const entry = this.hits.get(key)
    if (!entry || entry.resetAt <= t) {
      this.hits.set(key, { count: 1, resetAt: t + this.windowMs })
      return true
    }
    entry.count++
    return entry.count <= this.max
  }
  blocked(key: string): boolean {
    const entry = this.hits.get(key)
    return !!entry && entry.resetAt > now() && entry.count >= this.max
  }
}

/** The caller's address as Cloudflare reports it. Used only as an in-memory rate-limit key. */
export const clientKey = (c: Ctx) => c.req.header('cf-connecting-ip') ?? 'direct'
