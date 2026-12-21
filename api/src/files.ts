import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
}

/** Resolves a URL path inside root. Returns null for anything that tries to leave it or names a hidden file. */
export function safePath(root: string, urlPath: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(urlPath)
  } catch {
    return null
  }
  if (decoded.includes('\0') || decoded.split('/').some((part) => part.startsWith('.'))) return null
  const base = resolve(root)
  const file = resolve(base, '.' + (decoded.startsWith('/') ? decoded : '/' + decoded))
  return file.startsWith(base + sep) ? file : null
}

/**
 * Sends a file with caching validators and Range support (iPhones need ranges to play video).
 * Returns null when the file does not exist.
 */
export async function sendFile(
  request: Request,
  path: string,
  options: { type?: string; cache?: string; headers?: Record<string, string> } = {},
): Promise<Response | null> {
  const info = await stat(path).catch(() => null)
  if (!info?.isFile()) return null
  const size = info.size
  const etag = `"${size.toString(36)}-${Math.round(info.mtimeMs).toString(36)}"`
  const headers = new Headers({
    'Content-Type': options.type ?? TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream',
    'Cache-Control': options.cache ?? 'no-cache',
    'Accept-Ranges': 'bytes',
    ETag: etag,
    ...options.headers,
  })
  if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers })

  let start = 0
  let end = size - 1
  let status = 200
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '')
  if (range && size > 0 && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1])
      end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
    } else {
      start = Math.max(0, size - Number(range[2]))
    }
    if (start > end || start >= size) {
      headers.set('Content-Range', `bytes */${size}`)
      return new Response(null, { status: 416, headers })
    }
    status = 206
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`)
  }
  headers.set('Content-Length', String(size ? end - start + 1 : 0))
  if (request.method === 'HEAD' || size === 0) return new Response(null, { status, headers })
  const body = Readable.toWeb(createReadStream(path, { start, end })) as unknown as ReadableStream
  return new Response(body, { status, headers })
}
