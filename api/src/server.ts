import type { Server } from 'node:http'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { createApp } from './app.ts'
import { createGoogleVerifier, type GoogleVerifier } from './auth.ts'
import { Blobs } from './blobs.ts'
import type { Config } from './config.ts'
import { openDb } from './db.ts'
import { Events } from './events.ts'
import type { Deps } from './http.ts'
import { Store } from './store.ts'

const HOUR = 3600 * 1000

/** Starts the whole service. Tests call this with an in-memory database and a fake Google verifier. */
export async function start(config: Config, overrides: { verifyGoogle?: GoogleVerifier; inMemory?: boolean } = {}) {
  const db = openDb(overrides.inMemory ? ':memory:' : config.dataDir)
  const events = new Events()
  const store = new Store(db, config, events)
  const blobs = new Blobs(db, config, join(config.dataDir, 'uploads'))
  const deps: Deps = { config, db, store, blobs, events, verifyGoogle: overrides.verifyGoogle ?? createGoogleVerifier(config.googleClientId) }
  const app = createApp(deps)

  const server = await new Promise<Server>((resolve) => {
    const s = serve({ fetch: app.fetch, port: config.port, hostname: '0.0.0.0' }, () => resolve(s as Server))
  })

  // Housekeeping: old games and player records, uploads no quiz uses, browsers not seen for a year.
  const housekeeping = () => {
    try {
      store.sweep()
      blobs.sweep()
      db.prepare('DELETE FROM browsers WHERE last_seen_at < ?').run(Date.now() - 365 * 24 * HOUR)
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
      events.closeAll()
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
      db.close()
    },
  }
}
