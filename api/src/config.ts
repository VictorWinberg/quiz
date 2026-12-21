// All settings come from environment variables, so the Pi's .env decides them (see deploy/pi/.env.example).
const MB = 1024 * 1024

function num(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]
  if (raw === undefined || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number`)
  return n
}

function list(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

export type Config = ReturnType<typeof loadConfig>

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const production = env.NODE_ENV === 'production'
  return {
    production,
    port: num(env, 'PORT', 3000),
    dataDir: env.DATA_DIR ?? './data',
    // Amelia's quiz-night app (the git submodule), our platform.js and the admin page.
    frontendDir: env.FRONTEND_DIR ?? '../frontend',
    platformDir: env.PLATFORM_DIR ?? '../platform',
    adminDir: env.ADMIN_DIR ?? '../admin',
    googleClientId: env.GOOGLE_CLIENT_ID ?? '',
    allowedHd: (env.ALLOWED_HD ?? 'pinmeto.com').toLowerCase(),
    adminEmails: list(env.ADMIN_EMAILS).map((e) => e.toLowerCase()),
    // How long a browser stays signed in as a host.
    sessionHours: num(env, 'SESSION_HOURS', 12),
    // Local development only: lets POST /api/auth/dev sign in without Google. Ignored in production.
    devAuth: !production && env.DEV_AUTH === '1',
    limits: {
      fileBytes: num(env, 'MAX_FILE_MB', 32) * MB,
      hostBytes: num(env, 'MAX_HOST_MB', 500) * MB,
      totalBytes: num(env, 'MAX_TOTAL_MB', 10240) * MB,
      quizzesPerHost: num(env, 'MAX_QUIZZES_PER_HOST', 50),
      gamesPerHost: num(env, 'MAX_GAMES_PER_HOST', 20),
      playersPerGame: num(env, 'MAX_PLAYERS_PER_GAME', 300),
      quizDocBytes: 512 * 1024,
      gameDocBytes: 1024 * 1024,
      playerDocBytes: 16 * 1024,
      // Games and player records are deleted this long after their last change.
      retentionDays: num(env, 'RETENTION_DAYS', 30),
    },
  }
}
