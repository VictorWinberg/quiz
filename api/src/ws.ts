import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import { userFromToken } from './auth.ts'
import { originAllowed } from './config.ts'
import { HttpError, type Deps } from './http.ts'
import type { HostAction, Room, Viewer } from './rooms.ts'

const PATH = /^\/v1\/rooms\/([A-Za-z0-9]{1,12})\/ws$/
const AUTH_TIMEOUT_MS = 10_000
const PING_MS = 30_000
// More than any honest client sends: one answer per question, a few host clicks.
const MAX_MESSAGES_PER_10S = 30

/**
 * WebSocket endpoint: /v1/rooms/<code>/ws
 * The first message must be { type: "auth", role: "player" | "host", token }. Tokens are not put in
 * the URL, where proxies would log them.
 */
export function attachWebSockets(server: Server, deps: Deps) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 })
  const alive = new WeakSet<WebSocket>()

  const reject = (socket: Duplex, status: number, text: string) => {
    socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  }

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const match = PATH.exec((req.url ?? '').split('?')[0] ?? '')
    if (!match) return reject(socket, 404, 'Not Found')
    // Browsers always send Origin on WebSocket handshakes. Tools without one (scripts, tests) are let through,
    // because the origin check only protects browser users, it is not authentication.
    const origin = req.headers.origin
    if (origin && !originAllowed(deps.config, origin)) return reject(socket, 403, 'Forbidden')
    const room = deps.rooms.find(match[1]!)
    if (!room) return reject(socket, 404, 'Not Found')
    wss.handleUpgrade(req, socket, head, (ws) => handle(ws, room))
  })

  function handle(ws: WebSocket, room: Room) {
    alive.add(ws)
    ws.on('pong', () => alive.add(ws))
    const send = (message: unknown) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message))
      if (typeof message === 'object' && message !== null && 'type' in message) {
        if (message.type === 'kicked' || message.type === 'closed') ws.close(1000)
      }
    }
    const fail = (err: unknown) => {
      if (err instanceof HttpError) send({ type: 'error', code: err.code, message: err.message })
      else {
        console.error(err)
        send({ type: 'error', code: 'internal', message: 'Something went wrong on the server.' })
      }
    }

    let viewer: Viewer | undefined
    let disconnect: (() => void) | undefined
    let windowStart = Date.now()
    let count = 0
    const authTimer = setTimeout(() => ws.close(4001, 'auth timeout'), AUTH_TIMEOUT_MS)

    ws.on('close', () => {
      clearTimeout(authTimer)
      disconnect?.()
    })
    ws.on('error', () => ws.terminate())

    ws.on('message', (data, isBinary) => {
      if (Date.now() - windowStart > 10_000) {
        windowStart = Date.now()
        count = 0
      }
      if (++count > MAX_MESSAGES_PER_10S || isBinary) return ws.close(4008, 'too many messages')
      let message: Record<string, unknown>
      try {
        message = JSON.parse(data.toString()) as Record<string, unknown>
        if (typeof message !== 'object' || message === null) throw new Error('not an object')
      } catch {
        return send({ type: 'error', code: 'invalid_json', message: 'Messages must be JSON objects.' })
      }
      void onMessage(message).catch(fail)
    })

    async function onMessage(message: Record<string, unknown>) {
      if (!viewer) {
        if (message.type !== 'auth') throw new HttpError(401, 'unauthorized', 'Send an auth message first.')
        if (message.role === 'host') {
          const user = await userFromToken(deps, typeof message.token === 'string' ? message.token : undefined)
          if (user.id !== room.hostId) throw new HttpError(403, 'forbidden', 'Only the host of this round can do that.')
          viewer = { role: 'host' }
        } else {
          const player = deps.rooms.playerByToken(room, message.token)
          if (!player) throw new HttpError(401, 'unauthorized', 'Unknown player token.')
          viewer = { role: 'player', playerId: player.id }
        }
        clearTimeout(authTimer)
        disconnect = deps.rooms.connect(room, viewer, send)
        return
      }
      if (message.type === 'auth') return
      if (viewer.role === 'player') {
        if (message.type !== 'answer') throw new HttpError(400, 'unknown_message', 'Unknown message type.')
        return deps.rooms.answer(room, viewer.playerId, message.choice)
      }
      deps.rooms.hostAction(room, message as HostAction)
    }
  }

  // Keeps connections alive through proxies that drop idle ones, and clears out dead peers.
  const pinger = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) {
        ws.terminate()
        continue
      }
      alive.delete(ws)
      ws.ping()
    }
  }, PING_MS)
  pinger.unref()

  return {
    close() {
      clearInterval(pinger)
      for (const ws of wss.clients) ws.terminate()
      wss.close()
    },
  }
}
