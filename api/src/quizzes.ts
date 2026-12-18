import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from './config.ts'
import { transaction, type Db } from './db.ts'
import { HttpError, now, type User } from './http.ts'

export type Question = {
  text: string
  options: string[]
  /** Index into options. Never sent to players before the question closes. */
  correct: number
  /** Seconds players get to answer. */
  timeLimit: number
  imageId: string | null
}

export type Quiz = {
  id: string
  ownerId: string
  title: string
  questions: Question[]
  createdAt: number
  updatedAt: number
  lastPlayedAt: number | null
  timesPlayed: number
}

type QuizRow = {
  id: string
  owner_id: string
  title: string
  questions: string
  created_at: number
  updated_at: number
  last_played_at: number | null
  times_played: number
}

const toQuiz = (row: QuizRow): Quiz => ({
  id: row.id,
  ownerId: row.owner_id,
  title: row.title,
  questions: JSON.parse(row.questions) as Question[],
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  lastPlayedAt: row.last_played_at,
  timesPlayed: row.times_played,
})

const bad = (message: string) => new HttpError(400, 'invalid_quiz', message)

// Control characters are dropped so text cannot break layouts or logs.
const clean = (value: unknown) =>
  typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : ''

/** Validates what a client sent as a quiz. Everything a frontend sends is treated as untrusted. */
export function parseQuizInput(config: Config, body: unknown): { title: string; questions: Question[] } {
  const limits = config.limits
  if (typeof body !== 'object' || body === null) throw bad('Send a JSON object with title and questions.')
  const input = body as { title?: unknown; questions?: unknown }
  const title = clean(input.title)
  if (!title || title.length > limits.titleChars) throw bad(`The title needs 1 to ${limits.titleChars} characters.`)
  const rawQuestions = input.questions ?? []
  if (!Array.isArray(rawQuestions)) throw bad('questions must be a list.')
  if (rawQuestions.length > limits.questionsPerQuiz) {
    throw bad(`A quiz can have at most ${limits.questionsPerQuiz} questions.`)
  }
  const questions = rawQuestions.map((raw: unknown, i): Question => {
    const where = `Question ${i + 1}`
    if (typeof raw !== 'object' || raw === null) throw bad(`${where} is not an object.`)
    const q = raw as Record<string, unknown>
    const text = clean(q.text)
    if (!text || text.length > limits.questionChars) {
      throw bad(`${where} needs 1 to ${limits.questionChars} characters of text.`)
    }
    if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 6) {
      throw bad(`${where} needs 2 to 6 options.`)
    }
    const options = q.options.map(clean)
    if (options.some((o) => !o || o.length > limits.optionChars)) {
      throw bad(`${where}: each option needs 1 to ${limits.optionChars} characters.`)
    }
    const correct = q.correct
    if (typeof correct !== 'number' || !Number.isInteger(correct) || correct < 0 || correct >= options.length) {
      throw bad(`${where}: correct must be the index of one of the options.`)
    }
    const timeLimit = q.timeLimit ?? 20
    if (typeof timeLimit !== 'number' || !Number.isInteger(timeLimit) || timeLimit < 5 || timeLimit > 120) {
      throw bad(`${where}: timeLimit must be 5 to 120 seconds.`)
    }
    const imageId = q.imageId ?? null
    if (imageId !== null && typeof imageId !== 'string') throw bad(`${where}: imageId must be a string or null.`)
    return { text, options, correct, timeLimit, imageId }
  })
  return { title, questions }
}

/** Recognises an image from its first bytes. The file name and Content-Type header are ignored. */
export function sniffImage(bytes: Uint8Array): string | null {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b)
  const ascii = (from: number, text: string) => [...text].every((ch, i) => bytes[from + i] === ch.charCodeAt(0))
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png'
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return 'image/gif'
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp'
  return null
}

export class QuizStore {
  private db: Db
  private config: Config
  private uploadsDir: string

  constructor(db: Db, config: Config, uploadsDir: string) {
    this.db = db
    this.config = config
    this.uploadsDir = uploadsDir
    mkdirSync(uploadsDir, { recursive: true })
  }

  get(id: string): Quiz | undefined {
    const row = this.db.prepare('SELECT * FROM quizzes WHERE id = ?').get(id) as QuizRow | undefined
    return row && toQuiz(row)
  }

  /** The quiz, if it exists and belongs to the user. Otherwise 404, so ids of other people's quizzes leak nothing. */
  owned(user: User, id: string): Quiz {
    const quiz = this.get(id)
    if (!quiz || quiz.ownerId !== user.id) throw new HttpError(404, 'not_found', 'No such quiz.')
    return quiz
  }

  list(user: User) {
    return this.db
      .prepare(
        `SELECT q.id, q.title, json_array_length(q.questions) AS questionCount, q.updated_at AS updatedAt,
                q.times_played AS timesPlayed, COALESCE((SELECT SUM(bytes) FROM images WHERE quiz_id = q.id), 0) AS bytes
         FROM quizzes q WHERE q.owner_id = ? ORDER BY q.updated_at DESC`,
      )
      .all(user.id)
  }

  create(user: User, body: unknown): Quiz {
    const { title, questions } = parseQuizInput(this.config, body)
    const { n } = this.db.prepare('SELECT COUNT(*) AS n FROM quizzes WHERE owner_id = ?').get(user.id) as { n: number }
    if (n >= this.config.limits.quizzesPerCreator) {
      throw new HttpError(409, 'quota_quizzes', `You can have at most ${this.config.limits.quizzesPerCreator} quizzes.`)
    }
    // A new quiz has no images yet, so image references (for example from an imported export) are dropped.
    const stored = questions.map((q) => ({ ...q, imageId: null }))
    const id = randomUUID()
    const t = now()
    this.db
      .prepare('INSERT INTO quizzes (id, owner_id, title, questions, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, user.id, title, JSON.stringify(stored), t, t)
    return this.get(id)!
  }

  /** Replaces title and questions. Images of this quiz that are no longer referenced are deleted. */
  update(user: User, id: string, body: unknown): Quiz {
    this.owned(user, id)
    const { title, questions } = parseQuizInput(this.config, body)
    const images = this.db.prepare('SELECT id FROM images WHERE quiz_id = ?').all(id) as { id: string }[]
    const known = new Set(images.map((i) => i.id))
    const used = new Set<string>()
    for (const q of questions) {
      if (q.imageId === null) continue
      if (!known.has(q.imageId)) throw bad('A question refers to an image that was not uploaded to this quiz.')
      used.add(q.imageId)
    }
    this.db
      .prepare('UPDATE quizzes SET title = ?, questions = ?, updated_at = ? WHERE id = ?')
      .run(title, JSON.stringify(questions), now(), id)
    for (const image of images) if (!used.has(image.id)) this.deleteImage(image.id)
    return this.get(id)!
  }

  delete(id: string) {
    const images = this.db.prepare('SELECT id FROM images WHERE quiz_id = ?').all(id) as { id: string }[]
    for (const image of images) this.deleteImage(image.id)
    this.db.prepare('DELETE FROM quizzes WHERE id = ?').run(id)
  }

  /** Deletes a creator with all quizzes, images and files. Past rounds keep their results without the host. */
  deleteUser(userId: string) {
    const quizzes = this.db.prepare('SELECT id FROM quizzes WHERE owner_id = ?').all(userId) as { id: string }[]
    for (const quiz of quizzes) this.delete(quiz.id)
    this.db.prepare('DELETE FROM users WHERE id = ?').run(userId)
  }

  usage() {
    const sum = (sql: string, ...args: string[]) => (this.db.prepare(sql).get(...args) as { n: number }).n
    return {
      total: () => sum('SELECT COALESCE(SUM(bytes), 0) AS n FROM images'),
      owner: (id: string) => sum('SELECT COALESCE(SUM(bytes), 0) AS n FROM images WHERE owner_id = ?', id),
      quiz: (id: string) => sum('SELECT COALESCE(SUM(bytes), 0) AS n FROM images WHERE quiz_id = ?', id),
    }
  }

  /** Stores an uploaded image for a quiz after checking its type and every storage limit. */
  addImage(user: User, quizId: string, bytes: Uint8Array) {
    const quiz = this.owned(user, quizId)
    const limits = this.config.limits
    const mime = sniffImage(bytes)
    if (!mime) throw new HttpError(415, 'unsupported_type', 'Only JPEG, PNG, WebP and GIF images are accepted.')
    if (bytes.byteLength > limits.fileBytes) {
      throw new HttpError(413, 'too_large', `An image can be at most ${limits.fileBytes} bytes.`)
    }
    const id = randomBytes(16).toString('hex')
    transaction(this.db, () => {
      const usage = this.usage()
      const { n } = this.db.prepare('SELECT COUNT(*) AS n FROM images WHERE quiz_id = ?').get(quizId) as { n: number }
      // One image per question, plus a little room for replacing images before the quiz is saved.
      if (n >= limits.questionsPerQuiz + 10) {
        throw new HttpError(409, 'quota_quiz', 'This quiz has too many unsaved images. Save the quiz first.')
      }
      const over = (used: number, max: number) => used + bytes.byteLength > max
      if (over(usage.quiz(quizId), limits.quizBytes)) {
        throw new HttpError(409, 'quota_quiz', 'This quiz has reached its image storage limit.')
      }
      if (over(usage.owner(quiz.ownerId), limits.creatorBytes)) {
        throw new HttpError(409, 'quota_creator', 'You have reached your image storage limit.')
      }
      if (over(usage.total(), limits.totalBytes)) {
        throw new HttpError(507, 'quota_total', 'The service has reached its storage limit.')
      }
      this.db
        .prepare('INSERT INTO images (id, quiz_id, owner_id, mime, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, quizId, quiz.ownerId, mime, bytes.byteLength, now())
      writeFileSync(join(this.uploadsDir, id), bytes, { mode: 0o600 })
    })
    return { id, mime, bytes: bytes.byteLength }
  }

  image(id: string) {
    if (!/^[0-9a-f]{32}$/.test(id)) return undefined
    const row = this.db.prepare('SELECT mime FROM images WHERE id = ?').get(id) as { mime: string } | undefined
    return row && { mime: row.mime, path: join(this.uploadsDir, id) }
  }

  private deleteImage(id: string) {
    this.db.prepare('DELETE FROM images WHERE id = ?').run(id)
    rmSync(join(this.uploadsDir, id), { force: true })
  }

  /**
   * Housekeeping: removes images that were uploaded but never saved into a quiz (older than a day),
   * and files on disk that the database does not know about.
   */
  sweepOrphans(): number {
    let removed = 0
    const cutoff = now() - 24 * 3600 * 1000
    const rows = this.db
      .prepare(
        `SELECT i.id FROM images i JOIN quizzes q ON q.id = i.quiz_id
         WHERE i.created_at < ? AND NOT EXISTS (
           SELECT 1 FROM json_each(q.questions) WHERE json_extract(value, '$.imageId') = i.id)`,
      )
      .all(cutoff) as { id: string }[]
    for (const row of rows) {
      this.deleteImage(row.id)
      removed++
    }
    const known = this.db.prepare('SELECT 1 FROM images WHERE id = ?')
    for (const name of readdirSync(this.uploadsDir)) {
      const path = join(this.uploadsDir, name)
      if (!known.get(name) && statSync(path).mtimeMs < cutoff) {
        rmSync(path, { force: true })
        removed++
      }
    }
    return removed
  }
}
