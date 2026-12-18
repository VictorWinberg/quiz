import { randomUUID } from 'node:crypto'
import { createRemoteJWKSet, jwtVerify, SignJWT } from 'jose'
import type { MiddlewareHandler } from 'hono'
import type { Config } from './config.ts'
import type { Db } from './db.ts'
import { HttpError, now, type Deps, type Env, type User } from './http.ts'

export type GoogleClaims = { sub: string; email: string; emailVerified: boolean; hd: string | undefined }
export type GoogleVerifier = (credential: string) => Promise<GoogleClaims>

/** Verifies a Google ID token (signature, issuer, audience, expiry) against Google's public keys. */
export function createGoogleVerifier(clientId: string): GoogleVerifier {
  const jwks = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))
  return async (credential) => {
    if (!clientId) throw new HttpError(503, 'sign_in_not_configured', 'Google sign-in is not configured on the server.')
    try {
      const { payload } = await jwtVerify(credential, jwks, {
        issuer: ['https://accounts.google.com', 'accounts.google.com'],
        audience: clientId,
      })
      return {
        sub: String(payload.sub ?? ''),
        email: String(payload.email ?? ''),
        emailVerified: payload.email_verified === true,
        hd: typeof payload.hd === 'string' ? payload.hd : undefined,
      }
    } catch {
      throw new HttpError(401, 'invalid_credential', 'The Google sign-in could not be verified.')
    }
  }
}

const key = (config: Config) => new TextEncoder().encode(config.sessionSecret)

export async function signSession(config: Config, userId: string): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(`${config.sessionHours}h`)
    .sign(key(config))
}

type UserRow = { id: string; email: string; blocked: number }

const toUser = (config: Config, row: UserRow): User => ({
  id: row.id,
  email: row.email,
  blocked: row.blocked === 1,
  isAdmin: config.adminEmails.includes(row.email.toLowerCase()),
})

/** Resolves a session token to a user, or throws 401/403. Blocked and deleted users lose access at once. */
export async function userFromToken(deps: Pick<Deps, 'config' | 'db'>, token: string | undefined): Promise<User> {
  const unauthorized = new HttpError(401, 'unauthorized', 'Sign in to do this.')
  if (!token) throw unauthorized
  let userId: string | undefined
  try {
    userId = (await jwtVerify(token, key(deps.config), { algorithms: ['HS256'] })).payload.sub
  } catch {
    throw unauthorized
  }
  const row = deps.db.prepare('SELECT id, email, blocked FROM users WHERE id = ?').get(userId ?? '') as
    | UserRow
    | undefined
  if (!row) throw unauthorized
  if (row.blocked) throw new HttpError(403, 'blocked', 'This account is blocked.')
  return toUser(deps.config, row)
}

/**
 * Creates or updates the user behind verified Google claims. Only verified accounts of the allowed
 * Google Workspace domain get in: `hd` is set by Google, so a look-alike address cannot pass.
 */
export function signIn(db: Db, config: Config, claims: GoogleClaims): User {
  const email = claims.email.toLowerCase()
  const allowed =
    claims.sub !== '' &&
    claims.emailVerified &&
    claims.hd?.toLowerCase() === config.allowedHd &&
    email.endsWith(`@${config.allowedHd}`)
  if (!allowed) {
    throw new HttpError(403, 'domain_not_allowed', `Only @${config.allowedHd} Google accounts can sign in.`)
  }
  const t = now()
  const existing = db.prepare('SELECT id, email, blocked FROM users WHERE google_sub = ?').get(claims.sub) as
    | UserRow
    | undefined
  if (existing?.blocked) throw new HttpError(403, 'blocked', 'This account is blocked.')
  const id = existing?.id ?? randomUUID()
  if (existing) db.prepare('UPDATE users SET email = ?, last_login_at = ? WHERE id = ?').run(email, t, id)
  else {
    db.prepare('INSERT INTO users (id, google_sub, email, created_at, last_login_at) VALUES (?, ?, ?, ?, ?)').run(
      id,
      claims.sub,
      email,
      t,
      t,
    )
  }
  return toUser(config, { id, email, blocked: 0 })
}

export function requireUser(deps: Deps): MiddlewareHandler<Env> {
  return async (c, next) => {
    const header = c.req.header('authorization') ?? ''
    const token = header.startsWith('Bearer ') ? header.slice(7) : undefined
    c.set('user', await userFromToken(deps, token))
    await next()
  }
}

export function requireAdmin(): MiddlewareHandler<Env> {
  return async (c, next) => {
    if (!c.get('user').isAdmin) throw new HttpError(403, 'forbidden', 'Admins only.')
    await next()
  }
}
