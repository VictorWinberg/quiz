import { randomBytes } from 'node:crypto'
import { createWriteStream, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { Config } from './config.ts'
import type { Db } from './db.ts'
import { HttpError, now, type User } from './http.ts'

/** Recognises a picture or MP4 from its first bytes. File names and Content-Type headers are ignored. */
export function sniff(bytes: Uint8Array): string | null {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b)
  const ascii = (from: number, text: string) => [...text].every((ch, i) => bytes[from + i] === ch.charCodeAt(0))
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png'
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return 'image/gif'
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp'
  if (ascii(4, 'ftyp')) return 'video/mp4'
  return null
}

/** Uploaded pictures and songs: files on disk, with owner and size in the database. */
export class Blobs {
  private db: Db
  private config: Config
  private dir: string

  constructor(db: Db, config: Config, dir: string) {
    this.db = db
    this.config = config
    this.dir = dir
    mkdirSync(dir, { recursive: true })
  }

  private sum(where = '', ...args: string[]) {
    return (this.db.prepare(`SELECT COALESCE(SUM(bytes), 0) AS n FROM blobs ${where}`).get(...args) as { n: number }).n
  }
  usedBy(userId: string) {
    return this.sum('WHERE owner_id = ?', userId)
  }
  usedTotal() {
    return this.sum()
  }

  /** Streams an upload to disk, stopping as soon as it breaks a limit. */
  async upload(user: User, body: ReadableStream<Uint8Array> | null, declaredLength: number) {
    const limits = this.config.limits
    const check = (size: number) => {
      if (size > limits.fileBytes) throw new HttpError(413, 'too_large', `Files can be up to ${Math.round(limits.fileBytes / 1048576)} MB.`)
      if (this.usedBy(user.id) + size > limits.hostBytes) throw new HttpError(409, 'quota_host', 'You have used all your upload space. Delete a quiz or its pictures and songs first.')
      if (this.usedTotal() + size > limits.totalBytes) throw new HttpError(507, 'quota_total', 'The quiz server is out of upload space.')
    }
    check(declaredLength)
    if (!body) throw new HttpError(400, 'empty', 'The upload was empty.')

    const id = randomBytes(10).toString('hex')
    const temp = join(this.dir, `.tmp-${id}`)
    let size = 0
    let mime: string | null = null
    const head: Uint8Array[] = []
    const source = Readable.fromWeb(body as never)
    try {
      await pipeline(
        source,
        async function* (chunks: AsyncIterable<Uint8Array>) {
          for await (const chunk of chunks) {
            if (size < 16) head.push(chunk)
            size += chunk.byteLength
            if (size > limits.fileBytes) throw new HttpError(413, 'too_large', `Files can be up to ${Math.round(limits.fileBytes / 1048576)} MB.`)
            if (mime === null && size >= 16) {
              mime = sniff(Buffer.concat(head))
              if (!mime) throw new HttpError(415, 'unsupported_type', 'Pictures (JPEG, PNG, GIF, WebP) and MP4 videos only.')
            }
            yield chunk
          }
        },
        createWriteStream(temp, { mode: 0o600 }),
      )
      mime ??= sniff(Buffer.concat(head))
      if (!mime) throw new HttpError(415, 'unsupported_type', 'Pictures (JPEG, PNG, GIF, WebP) and MP4 videos only.')
      check(size)
      renameSync(temp, join(this.dir, id))
    } catch (err) {
      rmSync(temp, { force: true })
      if (err instanceof HttpError) throw err
      throw new HttpError(400, 'upload_failed', 'The upload was cut off.')
    }
    this.db.prepare('INSERT INTO blobs (id, owner_id, mime, bytes, created_at) VALUES (?, ?, ?, ?, ?)').run(id, user.id, mime, size, now())
    return { id, url: `/_blob/${id}`, sizeBytes: size, contentType: mime as string }
  }

  get(id: string) {
    if (!/^[0-9a-f]{20}$/.test(id)) return undefined
    const row = this.db.prepare('SELECT mime FROM blobs WHERE id = ?').get(id) as { mime: string } | undefined
    return row && { mime: row.mime, path: join(this.dir, id) }
  }

  private delete(id: string) {
    this.db.prepare('DELETE FROM blobs WHERE id = ?').run(id)
    rmSync(join(this.dir, id), { force: true })
  }

  deleteOwner(userId: string) {
    const rows = this.db.prepare('SELECT id FROM blobs WHERE owner_id = ?').all(userId) as { id: string }[]
    for (const row of rows) this.delete(row.id)
  }

  /**
   * Housekeeping. An upload is kept for as long as one of its owner's quizzes mentions it. Uploads that
   * no quiz uses (the quiz was deleted, the picture replaced, the editor closed without saving) are
   * removed after a day, and so are files on disk that the database does not know.
   */
  sweep(): number {
    let removed = 0
    const cutoff = now() - 24 * 3600 * 1000
    const unused = this.db
      .prepare(
        `SELECT b.id FROM blobs b WHERE b.created_at < ? AND NOT EXISTS (
           SELECT 1 FROM docs d WHERE d.collection = 'quizzes' AND d.owner = b.owner_id AND instr(d.data, b.id) > 0)`,
      )
      .all(cutoff) as { id: string }[]
    for (const row of unused) {
      this.delete(row.id)
      removed++
    }
    const known = this.db.prepare('SELECT 1 FROM blobs WHERE id = ?')
    for (const name of readdirSync(this.dir)) {
      const path = join(this.dir, name)
      if (!known.get(name) && statSync(path).mtimeMs < cutoff) {
        rmSync(path, { force: true, recursive: true })
        removed++
      }
    }
    return removed
  }
}
