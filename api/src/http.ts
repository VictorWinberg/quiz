import type { Context } from 'hono'
import type { GoogleVerifier } from './auth.ts'
import type { Blobs } from './blobs.ts'
import type { Config } from './config.ts'
import type { Db } from './db.ts'
import type { Events } from './events.ts'
import type { Store } from './store.ts'

export type User = { id: string; email: string; isAdmin: boolean }

/**
 * Who is calling. Every browser has an anonymous id (players). A browser that signed in with Google
 * also has a user (hosts); its id is then the user's id, so a host is the same on every device.
 */
export type Who = { uid: string; browserUid: string; user: User | null }

export type Deps = {
  config: Config
  db: Db
  store: Store
  blobs: Blobs
  events: Events
  verifyGoogle: GoogleVerifier
}

export type Env = { Variables: { who: Who | null } }
export type Ctx = Context<Env>

/** An error the client caused or can act on. Sent as { error, code }. */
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
  const tooLarge = () => new HttpError(413, 'too_large', 'That is too much data.')
  if (Number(c.req.header('content-length') ?? 0) > maxBytes) throw tooLarge()
  const chunks: Uint8Array[] = []
  let size = 0
  if (c.req.raw.body) {
    for await (const chunk of c.req.raw.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength
      if (size > maxBytes) throw tooLarge()
      chunks.push(chunk)
    }
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpError(400, 'invalid_json', 'The request body is not valid JSON.')
  }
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
