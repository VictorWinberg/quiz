import type { Server } from 'node:http'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { createApp } from './app.ts'
import { createGoogleVerifier, type GoogleVerifier } from './auth.ts'
import type { Config } from './config.ts'
import { openDb } from './db.ts'
import type { Deps } from './http.ts'
import { QuizStore } from './quizzes.ts'
import { RoomManager } from './rooms.ts'
import { attachWebSockets } from './ws.ts'

const HOUR = 3600 * 1000

/** Starts the whole service. Tests call this with an in-memory database and a fake Google verifier. */
export async function start(config: Config, overrides: { verifyGoogle?: GoogleVerifier; inMemory?: boolean } = {}) {
  const db = openDb(overrides.inMemory ? ':memory:' : config.dataDir)
  const quizzes = new QuizStore(db, config, join(config.dataDir, 'uploads'))
  const rooms = new RoomManager(db, config, (id) => `${config.publicUrl}/v1/images/${id}`)
  const deps: Deps = {
    config,
    db,
    quizzes,
    rooms,
    verifyGoogle: overrides.verifyGoogle ?? createGoogleVerifier(config.googleClientId),
  }
  const app = createApp(deps)

  const server = await new Promise<Server>((resolve) => {
    const s = serve({ fetch: app.fetch, port: config.port, hostname: '0.0.0.0' }, () => resolve(s as Server))
  })
  const sockets = attachWebSockets(server, deps)

  // Housekeeping: finished rounds are kept for a limited time, unsaved uploads for a day.
  const housekeeping = () => {
    try {
      const cutoff = Date.now() - config.limits.roundRetentionDays * 24 * HOUR
      db.prepare('DELETE FROM rounds WHERE finished_at < ?').run(cutoff)
      quizzes.sweepOrphans()
    } catch (err) {
      console.error(err)
    }
  }
  housekeeping()
  const timer = setInterval(housekeeping, 6 * HOUR)
  timer.unref()

  const address = server.address()
  return {
    deps,
    port: typeof address === 'object' && address ? address.port : config.port,
    async stop() {
      clearInterval(timer)
      rooms.shutdown()
      sockets.close()
      await new Promise((resolve) => server.close(resolve))
      db.close()
    },
  }
}
