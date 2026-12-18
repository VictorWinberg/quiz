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
  const sessionSecret = env.SESSION_SECRET ?? (production ? '' : 'dev-only-secret-dev-only-secret-00')
  if (sessionSecret.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters')
  return {
    production,
    port: num(env, 'PORT', 3000),
    dataDir: env.DATA_DIR ?? './data',
    docsFile: env.DOCS_FILE ?? '../docs/api.md',
    publicUrl: (env.PUBLIC_URL ?? '').replace(/\/$/, ''),
    googleClientId: env.GOOGLE_CLIENT_ID ?? '',
    allowedHd: (env.ALLOWED_HD ?? 'pinmeto.com').toLowerCase(),
    adminEmails: list(env.ADMIN_EMAILS).map((e) => e.toLowerCase()),
    allowedOrigins: list(env.ALLOWED_ORIGINS),
    sessionSecret,
    sessionHours: num(env, 'SESSION_HOURS', 8),
    // Local development only: lets POST /v1/auth/dev sign in without Google. Ignored in production.
    devAuth: !production && env.DEV_AUTH === '1',
    limits: {
      fileBytes: num(env, 'MAX_FILE_MB', 2) * MB,
      quizBytes: num(env, 'MAX_QUIZ_MB', 25) * MB,
      creatorBytes: num(env, 'MAX_CREATOR_MB', 200) * MB,
      totalBytes: num(env, 'MAX_TOTAL_MB', 5120) * MB,
      quizzesPerCreator: num(env, 'MAX_QUIZZES_PER_CREATOR', 20),
      questionsPerQuiz: num(env, 'MAX_QUESTIONS_PER_QUIZ', 50),
      titleChars: 100,
      questionChars: 300,
      optionChars: 100,
      nicknameChars: 20,
      playersPerRoom: num(env, 'MAX_PLAYERS_PER_ROOM', 200),
      rooms: num(env, 'MAX_ROOMS', 20),
      roomsPerHost: num(env, 'MAX_ROOMS_PER_HOST', 3),
      roomHours: num(env, 'ROOM_HOURS', 3),
      roundRetentionDays: num(env, 'ROUND_RETENTION_DAYS', 30),
    },
  }
}

/** Origins allowed to call the API from a browser. Localhost is allowed outside production. */
export function originAllowed(config: Config, origin: string | undefined): boolean {
  if (!origin) return false
  if (config.allowedOrigins.includes(origin)) return true
  return !config.production && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
}
