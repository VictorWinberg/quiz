import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import type { Config } from './config.ts'
import type { Db } from './db.ts'
import { HttpError, now, type User, type Who } from './http.ts'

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

export const COOKIE = 'quiz_browser'
// Only a hash of the cookie is stored, so a copy of the database does not let anyone act as a browser.
const hash = (token: string) => createHash('sha256').update(token).digest('hex')

/** Registers a new anonymous browser and returns the cookie value for it. */
export function newBrowser(db: Db): { token: string; who: Who } {
  const token = randomBytes(32).toString('base64url')
  const uid = 'u' + randomBytes(8).toString('hex')
  const t = now()
  db.prepare('INSERT INTO browsers (token_hash, uid, created_at, last_seen_at) VALUES (?, ?, ?, ?)').run(hash(token), uid, t, t)
  return { token, who: { uid, browserUid: uid, user: null } }
}

type BrowserRow = { uid: string; user_id: string | null; user_until: number | null; last_seen_at: number; email: string | null; blocked: number | null }

/** Resolves the cookie to a caller. Blocked, deleted and expired host sign-ins fall back to an anonymous player. */
export function whoFromToken(db: Db, config: Config, token: string | undefined): Who | null {
  if (!token) return null
  const tokenHash = hash(token)
  const row = db
    .prepare(
      `SELECT b.uid, b.user_id, b.user_until, b.last_seen_at, u.email, u.blocked
       FROM browsers b LEFT JOIN users u ON u.id = b.user_id WHERE b.token_hash = ?`,
    )
    .get(tokenHash) as BrowserRow | undefined
  if (!row) return null
  const t = now()
  if (t - row.last_seen_at > 3600_000) db.prepare('UPDATE browsers SET last_seen_at = ? WHERE token_hash = ?').run(t, tokenHash)
  const signedIn = row.user_id !== null && row.email !== null && !row.blocked && (row.user_until ?? 0) > t
  const user: User | null = signedIn
    ? { id: row.user_id!, email: row.email!, isAdmin: config.adminEmails.includes(row.email!.toLowerCase()) }
    : null
  return { uid: user?.id ?? row.uid, browserUid: row.uid, user }
}

/**
 * Signs a browser in as the host behind verified Google claims. Only verified accounts of the allowed
 * Google Workspace domain get in: `hd` is set by Google, so a look-alike address cannot pass.
 */
export function signIn(db: Db, config: Config, token: string, claims: GoogleClaims): User {
  const email = claims.email.toLowerCase()
  const allowed =
    claims.sub !== '' &&
    claims.emailVerified &&
    claims.hd?.toLowerCase() === config.allowedHd &&
    email.endsWith(`@${config.allowedHd}`)
  if (!allowed) {
    throw new HttpError(403, 'domain_not_allowed', `Only @${config.allowedHd} Google accounts can host.`)
  }
  const t = now()
  const existing = db.prepare('SELECT id, blocked FROM users WHERE google_sub = ?').get(claims.sub) as
    | { id: string; blocked: number }
    | undefined
  if (existing?.blocked) throw new HttpError(403, 'blocked', 'This account is blocked.')
  const id = existing?.id ?? randomUUID()
  if (existing) db.prepare('UPDATE users SET email = ?, last_login_at = ? WHERE id = ?').run(email, t, id)
  else {
    db.prepare('INSERT INTO users (id, google_sub, email, created_at, last_login_at) VALUES (?, ?, ?, ?, ?)').run(id, claims.sub, email, t, t)
  }
  db.prepare('UPDATE browsers SET user_id = ?, user_until = ? WHERE token_hash = ?').run(id, t + config.sessionHours * 3600_000, hash(token))
  return { id, email, isAdmin: config.adminEmails.includes(email) }
}

export function signOut(db: Db, token: string) {
  db.prepare('UPDATE browsers SET user_id = NULL, user_until = NULL WHERE token_hash = ?').run(hash(token))
}
