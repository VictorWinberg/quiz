import type { Config } from './config.ts'
import { transaction, type Db } from './db.ts'
import type { Events } from './events.ts'
import { HttpError, now, type Who } from './http.ts'

// The document store behind the quiz-night app's `db` interface, with the access rules the app
// relies on enforced here rather than in the browser:
//
//   quizzes/<id>    read and written by the host who owns it (contains the right answers)
//   games/<code>    read by anyone who has the code, written only by the host who created it
//   players/<id>    written by that player alone; read by that player and by the host of their game
//
// Nobody can list games or players. A host can query their own games and the players in them.

const COLLECTIONS = ['quizzes', 'games', 'players'] as const
type Collection = (typeof COLLECTIONS)[number]
const DOC_ID = /^[A-Za-z0-9_-]{1,64}$/

type Row = { path: string; id: string; owner: string; ref: string | null; data: string }
export type WatchSpec = { path?: unknown; field?: unknown; value?: unknown }

const forbidden = () => new HttpError(403, 'forbidden', 'Not allowed')
const signInFirst = () => new HttpError(403, 'sign_in_required', 'Sign in as a host to do this.')

function parse(path: unknown, wantDoc: boolean): { collection: Collection; id: string } {
  const parts = typeof path === 'string' ? path.split('/') : []
  const collection = parts[0] as Collection
  const ok = COLLECTIONS.includes(collection) && (wantDoc ? parts.length === 2 && DOC_ID.test(parts[1]!) : parts.length === 1)
  if (!ok) throw new HttpError(400, 'bad_path', 'Bad path')
  return { collection, id: parts[1] ?? '' }
}

export class Store {
  private db: Db
  private config: Config
  private events: Events

  constructor(db: Db, config: Config, events: Events) {
    this.db = db
    this.config = config
    this.events = events
  }

  private row(path: string): Row | undefined {
    return this.db.prepare('SELECT path, id, owner, ref, data FROM docs WHERE path = ?').get(path) as Row | undefined
  }

  private ownsGame(who: Who, code: string): boolean {
    return !!who.user && this.row(`games/${code}`)?.owner === who.user.id
  }

  // ---- Reading ----

  getDoc(who: Who, path: unknown): { exists: boolean; data: unknown } {
    const { collection, id } = parse(path, true)
    const row = this.row(`${collection}/${id}`)
    if (collection === 'quizzes') {
      if (!who.user) throw signInFirst()
      if (row && row.owner !== who.user.id) throw forbidden()
    } else if (collection === 'players') {
      const mine = id === who.uid || id === who.browserUid
      if (!mine && !(row?.ref && this.ownsGame(who, row.ref))) throw forbidden()
    }
    return { exists: !!row, data: row ? JSON.parse(row.data) : null }
  }

  query(who: Who, path: unknown, field: unknown, value: unknown): { id: string; data: unknown }[] {
    const { collection } = parse(path, false)
    let rows: Row[]
    const select = 'SELECT path, id, owner, ref, data FROM docs WHERE collection = ?'
    if (collection === 'quizzes') {
      if (!who.user) throw signInFirst()
      rows = this.db.prepare(`${select} AND owner = ?`).all('quizzes', who.user.id) as Row[]
    } else if (collection === 'games') {
      // Only "my games": where('host', '==', <my own id>).
      if (field !== 'host' || value !== who.uid) throw forbidden()
      rows = this.db.prepare(`${select} AND ref = ?`).all('games', who.uid) as Row[]
      field = undefined
    } else {
      // Only "the players of a game I host": where('game', '==', <code>).
      if (field !== 'game' || typeof value !== 'string') throw forbidden()
      if (!who.user) throw signInFirst()
      const game = this.row(`games/${value}`)
      if (game && game.owner !== who.user.id) throw forbidden()
      rows = game ? (this.db.prepare(`${select} AND ref = ?`).all('players', value) as Row[]) : []
      field = undefined
    }
    let docs = rows.map((r) => ({ id: r.id, data: JSON.parse(r.data) as unknown }))
    if (typeof field === 'string') {
      docs = docs.filter((d) => typeof d.data === 'object' && d.data !== null && (d.data as Record<string, unknown>)[field as string] === value)
    }
    return docs
  }

  // ---- Writing ----

  setDoc(who: Who, path: unknown, data: unknown, bytes: number) {
    const { collection, id } = parse(path, true)
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      throw new HttpError(400, 'bad_document', 'A document must be a JSON object.')
    }
    const record = data as Record<string, unknown>
    const limits = this.config.limits
    const full = `${collection}/${id}`
    const tooBig = (max: number) => {
      if (bytes > max) throw new HttpError(413, 'too_large', 'That is too much data to save.')
    }
    const count = (sql: string, ...args: string[]) => (this.db.prepare(sql).get(...args) as { n: number }).n

    transaction(this.db, () => {
      const existing = this.row(full)
      let owner: string
      let ref: string | null = null
      const removed: Row[] = []

      if (collection === 'quizzes') {
        if (!who.user) throw signInFirst()
        tooBig(limits.quizDocBytes)
        if (existing && existing.owner !== who.user.id) throw forbidden()
        if (!existing && count("SELECT COUNT(*) AS n FROM docs WHERE collection = 'quizzes' AND owner = ?", who.user.id) >= limits.quizzesPerHost) {
          throw new HttpError(409, 'quota_quizzes', `You can have at most ${limits.quizzesPerHost} quizzes. Delete one first.`)
        }
        owner = who.user.id
      } else if (collection === 'games') {
        if (!who.user) throw signInFirst()
        tooBig(limits.gameDocBytes)
        if (existing && existing.owner !== who.user.id) throw forbidden()
        // The app finds "my games" by this field, so it has to be true.
        if (record.host !== who.uid) throw new HttpError(400, 'bad_document', 'A game must name its own host.')
        owner = who.user.id
        ref = who.uid
        if (!existing) {
          // Old games of the same host make room for the new one.
          const old = this.db
            .prepare("SELECT path, id, owner, ref, data FROM docs WHERE collection = 'games' AND owner = ? ORDER BY updated_at DESC LIMIT -1 OFFSET ?")
            .all(owner, Math.max(0, limits.gamesPerHost - 1)) as Row[]
          for (const game of old) {
            this.db.prepare("DELETE FROM docs WHERE collection = 'players' AND ref = ?").run(game.id)
            this.db.prepare('DELETE FROM docs WHERE path = ?').run(game.path)
            removed.push(game)
          }
        }
      } else {
        if (id !== who.uid) throw forbidden()
        tooBig(limits.playerDocBytes)
        owner = who.uid
        const game = typeof record.game === 'string' ? record.game : null
        // 'left' is what the app writes when a player leaves a game.
        if (game !== null && game !== 'left') {
          if (!DOC_ID.test(game) || !this.row(`games/${game}`)) throw new HttpError(404, 'no_such_game', 'No game with that code.')
          const joining = existing?.ref !== game
          if (joining && count("SELECT COUNT(*) AS n FROM docs WHERE collection = 'players' AND ref = ?", game) >= limits.playersPerGame) {
            throw new HttpError(409, 'game_full', 'This game is full.')
          }
        }
        ref = game
      }

      const t = now()
      this.db
        .prepare(
          `INSERT INTO docs (path, collection, id, owner, ref, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(path) DO UPDATE SET ref = excluded.ref, data = excluded.data, updated_at = excluded.updated_at`,
        )
        .run(full, collection, id, owner, ref, JSON.stringify(record), t, t)
      this.announce({ path: full, id, owner, ref, data: '' }, collection, existing?.ref)
      for (const game of removed) this.announce(game, 'games')
    })
  }

  deleteDoc(who: Who, path: unknown) {
    const { collection, id } = parse(path, true)
    const row = this.row(`${collection}/${id}`)
    if (collection === 'players' ? id !== who.uid : !who.user || (row && row.owner !== who.user.id)) throw forbidden()
    if (!row) return
    this.remove(row, collection)
  }

  private remove(row: Row, collection: Collection) {
    this.db.prepare('DELETE FROM docs WHERE path = ?').run(row.path)
    if (collection === 'games') this.db.prepare("DELETE FROM docs WHERE collection = 'players' AND ref = ?").run(row.id)
    this.announce(row, collection)
  }

  /** Tells the connections watching a document, or a query it belongs to, that it changed. Only the path is sent. */
  private announce(row: Row, collection: Collection, previousRef?: string | null) {
    const keys = [row.path]
    if (collection === 'quizzes') keys.push(`quizzes?owner=${row.owner}`)
    if (collection === 'games') keys.push(`games?host=${row.ref ?? ''}`)
    if (collection === 'players') {
      if (row.ref) keys.push(`players?game=${row.ref}`)
      if (previousRef && previousRef !== row.ref) keys.push(`players?game=${previousRef}`)
    }
    this.events.publish(keys, { t: 'change', path: row.path })
  }

  // ---- Live updates ----

  /** Checks that the caller may watch what it asks for and returns the key to listen on. */
  watchKey(who: Who, spec: WatchSpec): string {
    if (typeof spec.path === 'string' && spec.path.includes('/')) {
      const { collection, id } = parse(spec.path, true)
      if (collection === 'quizzes' || collection === 'players') this.getDoc(who, spec.path)
      return `${collection}/${id}`
    }
    const { collection } = parse(spec.path, false)
    if (collection === 'quizzes') {
      if (!who.user) throw signInFirst()
      return `quizzes?owner=${who.user.id}`
    }
    if (collection === 'games') {
      if (spec.field !== 'host' || spec.value !== who.uid) throw forbidden()
      return `games?host=${who.uid}`
    }
    if (spec.field !== 'game' || typeof spec.value !== 'string' || !DOC_ID.test(spec.value)) throw forbidden()
    if (!who.user) throw signInFirst()
    // A host starts watching just before saving a new game, so a code nobody uses yet is fine.
    // Watching only ever yields "something changed"; reading the players is checked again each time.
    const game = this.row(`games/${spec.value}`)
    if (game && game.owner !== who.user.id) throw forbidden()
    return `players?game=${spec.value}`
  }

  /**
   * The app's instant nudges. They only travel inside one game: the host's "game changed" reaches that
   * game's players, a player's "I answered" reaches that game's host. Anything else is dropped.
   */
  room(who: Who, topic: unknown, data: unknown) {
    const code = typeof data === 'object' && data !== null ? (data as Record<string, unknown>).code : undefined
    if (typeof code !== 'string' || !DOC_ID.test(code)) return
    if (topic === 'g' && this.ownsGame(who, code)) {
      this.events.publish([`games/${code}`], { t: 'room', topic, data })
    } else if (topic === 'a' && this.row(`players/${who.uid}`)?.ref === code) {
      this.events.publish([`players?game=${code}`], { t: 'room', topic, data })
    }
  }

  // ---- Housekeeping and admin ----

  /** Deletes games and player records that have not changed for the retention period. */
  sweep(): number {
    const cutoff = now() - this.config.limits.retentionDays * 24 * 3600 * 1000
    const result = this.db.prepare("DELETE FROM docs WHERE collection IN ('games', 'players') AND updated_at < ?").run(cutoff)
    return Number(result.changes)
  }

  adminDelete(path: string): Row | undefined {
    const { collection, id } = parse(path, true)
    const row = this.row(`${collection}/${id}`)
    if (row) this.remove(row, collection)
    return row
  }

  /** Removes everything a host owns: quizzes, games and the players in them. */
  deleteOwner(userId: string) {
    const rows = this.db.prepare("SELECT path, id, owner, ref, data FROM docs WHERE owner = ? AND collection IN ('quizzes', 'games')").all(userId) as Row[]
    for (const row of rows) this.remove(row, row.path.split('/')[0] as Collection)
  }
}
