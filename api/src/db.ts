import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

// Forward-only migrations. Never edit a published entry: add a new one.
const MIGRATIONS: string[] = [
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    google_sub TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL,
    blocked INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    last_login_at INTEGER NOT NULL
  );
  CREATE TABLE quizzes (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    questions TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_played_at INTEGER,
    times_played INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX quizzes_owner ON quizzes(owner_id);
  CREATE TABLE images (
    id TEXT PRIMARY KEY,
    quiz_id TEXT NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mime TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX images_quiz ON images(quiz_id);
  CREATE INDEX images_owner ON images(owner_id);
  CREATE TABLE rounds (
    id TEXT PRIMARY KEY,
    quiz_id TEXT,
    quiz_title TEXT NOT NULL,
    host_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    started_at INTEGER NOT NULL,
    finished_at INTEGER NOT NULL,
    player_count INTEGER NOT NULL
  );
  CREATE TABLE round_players (
    round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
    nickname TEXT NOT NULL,
    score INTEGER NOT NULL,
    rank INTEGER NOT NULL
  );
  CREATE INDEX round_players_round ON round_players(round_id);
  CREATE TABLE admin_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_email TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  `,
  // v2: the service now stores the quiz-night app's documents instead of its own quiz model.
  `
  DROP TABLE IF EXISTS round_players;
  DROP TABLE IF EXISTS rounds;
  DROP TABLE IF EXISTS images;
  DROP TABLE IF EXISTS quizzes;
  CREATE TABLE browsers (
    token_hash TEXT PRIMARY KEY,
    uid TEXT NOT NULL UNIQUE,
    -- Set while this browser is signed in as a host.
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    user_until INTEGER,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL
  );
  CREATE TABLE docs (
    path TEXT PRIMARY KEY,
    collection TEXT NOT NULL,
    id TEXT NOT NULL,
    -- Who may change it: a user id for quizzes and games, the player's own id for players.
    owner TEXT NOT NULL,
    -- The field the app filters on: the game code for players, the host for games.
    ref TEXT,
    data TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX docs_collection_owner ON docs(collection, owner);
  CREATE INDEX docs_collection_ref ON docs(collection, ref);
  CREATE TABLE blobs (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mime TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX blobs_owner ON blobs(owner_id);
  `,
]

export type Db = DatabaseSync

/** Opens (and migrates) the database. Pass ':memory:' as dataDir for tests. */
export function openDb(dataDir: string): Db {
  const inMemory = dataDir === ':memory:'
  let file = ':memory:'
  if (!inMemory) {
    mkdirSync(dataDir, { recursive: true })
    file = join(dataDir, 'quiz.db')
  }
  const existed = !inMemory && existsSync(file)
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
  const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number }
  if (version < MIGRATIONS.length) {
    if (existed && version > 0) {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      copyFileSync(file, `${file}.bak-v${version}`)
    }
    for (let v = version; v < MIGRATIONS.length; v++) {
      db.exec('BEGIN')
      try {
        db.exec(MIGRATIONS[v]!)
        db.exec(`PRAGMA user_version = ${v + 1}`)
        db.exec('COMMIT')
      } catch (err) {
        db.exec('ROLLBACK')
        throw err
      }
    }
  }
  return db
}

export function transaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}
