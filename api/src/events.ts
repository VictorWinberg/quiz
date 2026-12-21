import type { Who } from './http.ts'

// Live updates over Server-Sent Events. Each browser tab holds one connection and tells the server
// which documents it watches (after the server has checked it may read them). A change is then
// announced only to the connections watching it, never to everyone.

export type Connection = {
  id: string
  who: Who
  /** Watch keys: "games/123456", "quizzes?owner=<id>", "players?game=123456", "games?host=<id>". */
  watches: Set<string>
  send: (event: unknown) => void
  close: () => void
}

export const MAX_WATCHES = 30
const MAX_CONNECTIONS = 3000
const MAX_PER_BROWSER = 6

export class Events {
  private connections = new Map<string, Connection>()

  get size() {
    return this.connections.size
  }

  add(connection: Connection): boolean {
    if (this.connections.size >= MAX_CONNECTIONS) return false
    const sameBrowser = [...this.connections.values()].filter((c) => c.who.browserUid === connection.who.browserUid)
    // A browser that keeps opening tabs loses its oldest connection; that tab reconnects by itself later.
    if (sameBrowser.length >= MAX_PER_BROWSER) sameBrowser[0]!.close()
    this.connections.set(connection.id, connection)
    return true
  }

  remove(id: string) {
    this.connections.delete(id)
  }

  get(id: string) {
    return this.connections.get(id)
  }

  /** Tells every connection watching one of the keys. */
  publish(keys: string[], event: unknown, filter?: (connection: Connection) => boolean) {
    for (const connection of this.connections.values()) {
      if (!keys.some((key) => connection.watches.has(key))) continue
      if (filter && !filter(connection)) continue
      connection.send(event)
    }
  }

  /** Drops the connections of a host, for example when the account is blocked. They reconnect as players. */
  closeUser(userId: string) {
    for (const connection of [...this.connections.values()]) if (connection.who.user?.id === userId) connection.close()
  }

  closeAll() {
    for (const connection of [...this.connections.values()]) connection.close()
  }
}
