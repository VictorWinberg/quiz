import { randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import type { Config } from './config.ts'
import { transaction, type Db } from './db.ts'
import { HttpError, now, type User } from './http.ts'
import type { Question, Quiz } from './quizzes.ts'

// Live rounds. All state is in memory and the server is the only authority: it owns the clock,
// accepts one answer per player per question, and never sends the correct answer before a question closes.

export type Phase = 'lobby' | 'question' | 'reveal' | 'finished'
export type Send = (message: unknown) => void
export type Viewer = { role: 'host' } | { role: 'player'; playerId: string }
export type HostAction = { type: 'start' | 'next' | 'close' | 'end' } | { type: 'kick'; nickname: string }

type Answer = { choice: number; correct: boolean; points: number }

type Player = {
  id: string
  token: string
  nickname: string
  score: number
  answers: Map<number, Answer>
  connections: Set<Send>
}

export type Room = {
  code: string
  quizId: string
  quizTitle: string
  hostId: string
  questions: Question[]
  phase: Phase
  index: number
  questionStartedAt: number
  endsAt: number
  roundStartedAt: number
  createdAt: number
  players: Map<string, Player>
  hostConnections: Set<Send>
  questionTimer: ReturnType<typeof setTimeout> | undefined
  expiryTimer: ReturnType<typeof setTimeout> | undefined
}

// No 0/O, 1/I/L: codes are read aloud and typed on phones.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const CODE_LENGTH = 6
const FINISHED_ROOM_MS = 10 * 60 * 1000
const LEADERBOARD_SIZE = 10

const roomError = (status: number, code: string, message: string) => new HttpError(status, code, message)

export class RoomManager {
  private rooms = new Map<string, Room>()
  private db: Db
  private config: Config
  private imageUrl: (id: string) => string

  constructor(db: Db, config: Config, imageUrl: (id: string) => string) {
    this.db = db
    this.config = config
    this.imageUrl = imageUrl
  }

  get openRooms() {
    return this.rooms.size
  }

  find(code: string): Room | undefined {
    return this.rooms.get(code.toUpperCase())
  }

  create(host: User, quiz: Quiz): Room {
    const limits = this.config.limits
    if (quiz.questions.length === 0) throw roomError(400, 'empty_quiz', 'Add at least one question first.')
    if (this.rooms.size >= limits.rooms) throw roomError(503, 'too_many_rooms', 'Too many rounds are open. Try later.')
    const mine = [...this.rooms.values()].filter((r) => r.hostId === host.id && r.phase !== 'finished')
    if (mine.length >= limits.roomsPerHost) {
      throw roomError(409, 'too_many_rooms', `You already have ${limits.roomsPerHost} rounds open. End one first.`)
    }
    let code: string
    do {
      code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('')
    } while (this.rooms.has(code))
    const room: Room = {
      code,
      quizId: quiz.id,
      quizTitle: quiz.title,
      hostId: host.id,
      // A snapshot: editing the quiz while a round runs does not change the round.
      questions: structuredClone(quiz.questions),
      phase: 'lobby',
      index: -1,
      questionStartedAt: 0,
      endsAt: 0,
      roundStartedAt: 0,
      createdAt: now(),
      players: new Map(),
      hostConnections: new Set(),
      questionTimer: undefined,
      expiryTimer: undefined,
    }
    room.expiryTimer = setTimeout(() => this.remove(room), limits.roomHours * 3600 * 1000)
    this.rooms.set(code, room)
    return room
  }

  /** Lets anyone with the code into the lobby under a nickname. Returns the token that proves who they are. */
  join(code: string, rawNickname: unknown) {
    const room = this.find(code)
    if (!room) throw roomError(404, 'room_not_found', 'No round with that code.')
    if (room.phase !== 'lobby') throw roomError(409, 'already_started', 'This round has already started.')
    const max = this.config.limits.nicknameChars
    const nickname =
      typeof rawNickname === 'string'
        ? rawNickname
            .replace(/[\u0000-\u001f\u007f]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        : ''
    if (!nickname || nickname.length > max) throw roomError(400, 'invalid_nickname', `Pick a nickname of 1 to ${max} characters.`)
    if (room.players.size >= this.config.limits.playersPerRoom) throw roomError(409, 'room_full', 'This round is full.')
    const taken = [...room.players.values()].some((p) => p.nickname.toLowerCase() === nickname.toLowerCase())
    if (taken) throw roomError(409, 'nickname_taken', 'Someone already uses that nickname.')
    const player: Player = {
      id: randomUUID(),
      token: randomBytes(24).toString('base64url'),
      nickname,
      score: 0,
      answers: new Map(),
      connections: new Set(),
    }
    room.players.set(player.id, player)
    this.sendToHost(room)
    return { playerId: player.id, token: player.token, nickname }
  }

  playerByToken(room: Room, token: unknown): Player | undefined {
    if (typeof token !== 'string') return undefined
    const given = Buffer.from(token)
    for (const player of room.players.values()) {
      const expected = Buffer.from(player.token)
      if (given.length === expected.length && timingSafeEqual(given, expected)) return player
    }
    return undefined
  }

  /** Registers a connection and sends it the current state. Returns the function that unregisters it. */
  connect(room: Room, viewer: Viewer, send: Send): () => void {
    const set = viewer.role === 'host' ? room.hostConnections : room.players.get(viewer.playerId)?.connections
    if (!set) throw roomError(404, 'player_not_found', 'You are no longer in this round.')
    set.add(send)
    send(this.state(room, viewer))
    if (viewer.role === 'player') this.sendToHost(room)
    return () => {
      set.delete(send)
      if (viewer.role === 'player' && this.rooms.get(room.code) === room) this.sendToHost(room)
    }
  }

  hostAction(room: Room, action: HostAction) {
    switch (action.type) {
      case 'start':
        if (room.phase !== 'lobby') throw roomError(409, 'wrong_phase', 'The round has already started.')
        room.roundStartedAt = now()
        return this.openQuestion(room, 0)
      case 'close':
        if (room.phase !== 'question') throw roomError(409, 'wrong_phase', 'No question is open.')
        return this.closeQuestion(room)
      case 'next':
        if (room.phase !== 'reveal') throw roomError(409, 'wrong_phase', 'Close the current question first.')
        return room.index + 1 < room.questions.length ? this.openQuestion(room, room.index + 1) : this.finish(room)
      case 'end':
        if (room.phase === 'finished') return
        return this.finish(room)
      case 'kick': {
        const player = [...room.players.values()].find((p) => p.nickname === action.nickname)
        if (!player) throw roomError(404, 'player_not_found', 'No such player.')
        room.players.delete(player.id)
        for (const send of player.connections) send({ type: 'kicked' })
        player.connections.clear()
        return this.sendToHost(room)
      }
      default:
        throw roomError(400, 'unknown_action', 'Unknown action.')
    }
  }

  /** Records a player's answer. Late, repeated and out-of-range answers are refused. */
  answer(room: Room, playerId: string, choice: unknown) {
    const player = room.players.get(playerId)
    if (!player) throw roomError(404, 'player_not_found', 'You are no longer in this round.')
    const question = room.questions[room.index]
    const t = now()
    if (room.phase !== 'question' || !question || t >= room.endsAt) {
      throw roomError(409, 'question_closed', 'This question is closed.')
    }
    if (player.answers.has(room.index)) throw roomError(409, 'already_answered', 'You have already answered.')
    if (typeof choice !== 'number' || !Number.isInteger(choice) || choice < 0 || choice >= question.options.length) {
      throw roomError(400, 'invalid_choice', 'Pick one of the options.')
    }
    const correct = choice === question.correct
    // 500 points for a correct answer plus up to 500 for speed, measured on the server's clock.
    const remaining = (room.endsAt - t) / (room.endsAt - room.questionStartedAt)
    const points = correct ? 500 + Math.round(500 * Math.max(0, Math.min(1, remaining))) : 0
    player.answers.set(room.index, { choice, correct, points })
    player.score += points
    this.sendTo(room, { role: 'player', playerId })
    this.sendToHost(room)
    const everyoneAnswered = [...room.players.values()].every((p) => p.answers.has(room.index))
    if (everyoneAnswered) this.closeQuestion(room)
  }

  private openQuestion(room: Room, index: number) {
    const question = room.questions[index]!
    room.phase = 'question'
    room.index = index
    room.questionStartedAt = now()
    room.endsAt = room.questionStartedAt + question.timeLimit * 1000
    clearTimeout(room.questionTimer)
    room.questionTimer = setTimeout(() => this.closeQuestion(room), question.timeLimit * 1000)
    this.broadcast(room)
  }

  private closeQuestion(room: Room) {
    if (room.phase !== 'question') return
    clearTimeout(room.questionTimer)
    room.phase = 'reveal'
    this.broadcast(room)
  }

  private finish(room: Room) {
    clearTimeout(room.questionTimer)
    const played = room.phase !== 'lobby'
    room.phase = 'finished'
    if (played) this.persist(room)
    this.broadcast(room)
    clearTimeout(room.expiryTimer)
    room.expiryTimer = setTimeout(() => this.remove(room), FINISHED_ROOM_MS)
  }

  /** Keeps the result of a finished round: quiz, host, and each nickname with its score. */
  private persist(room: Room) {
    const ranked = this.ranked(room)
    const id = randomUUID()
    const t = now()
    transaction(this.db, () => {
      const hostExists = this.db.prepare('SELECT 1 FROM users WHERE id = ?').get(room.hostId)
      this.db
        .prepare(
          'INSERT INTO rounds (id, quiz_id, quiz_title, host_id, started_at, finished_at, player_count) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(id, room.quizId, room.quizTitle, hostExists ? room.hostId : null, room.roundStartedAt, t, ranked.length)
      const insert = this.db.prepare('INSERT INTO round_players (round_id, nickname, score, rank) VALUES (?, ?, ?, ?)')
      for (const entry of ranked) insert.run(id, entry.nickname, entry.score, entry.rank)
      this.db
        .prepare('UPDATE quizzes SET times_played = times_played + 1, last_played_at = ? WHERE id = ?')
        .run(t, room.quizId)
    })
  }

  private remove(room: Room) {
    clearTimeout(room.questionTimer)
    clearTimeout(room.expiryTimer)
    if (this.rooms.get(room.code) !== room) return
    this.rooms.delete(room.code)
    const closed = { type: 'closed' }
    for (const send of room.hostConnections) send(closed)
    for (const player of room.players.values()) for (const send of player.connections) send(closed)
  }

  /** Ends every round of a host, for example when the account is blocked or deleted. */
  removeByHost(hostId: string) {
    for (const room of [...this.rooms.values()]) if (room.hostId === hostId) this.remove(room)
  }

  removeByQuiz(quizId: string) {
    for (const room of [...this.rooms.values()]) if (room.quizId === quizId) this.remove(room)
  }

  shutdown() {
    for (const room of [...this.rooms.values()]) this.remove(room)
  }

  private ranked(room: Room) {
    const sorted = [...room.players.values()].sort(
      (a, b) => b.score - a.score || a.nickname.localeCompare(b.nickname),
    )
    let rank = 0
    let previous = Number.NaN
    return sorted.map((p, i) => {
      if (p.score !== previous) rank = i + 1
      previous = p.score
      return { id: p.id, nickname: p.nickname, score: p.score, rank }
    })
  }

  /** What one viewer may see right now. This is the only place that decides what leaves the server. */
  state(room: Room, viewer: Viewer) {
    const question = room.questions[room.index]
    const showQuestion = (room.phase === 'question' || room.phase === 'reveal') && question
    const revealed = room.phase === 'reveal' || room.phase === 'finished'
    const ranked = revealed ? this.ranked(room) : []
    const state: Record<string, unknown> = {
      type: 'state',
      code: room.code,
      phase: room.phase,
      quizTitle: room.quizTitle,
      playerCount: room.players.size,
      questionIndex: room.index,
      questionCount: room.questions.length,
      serverTime: now(),
    }
    if (showQuestion) {
      state.question = {
        text: question.text,
        options: question.options,
        imageUrl: question.imageId ? this.imageUrl(question.imageId) : null,
        timeLimit: question.timeLimit,
        endsAt: room.endsAt,
      }
    }
    if (room.phase === 'reveal' && question) {
      const counts = question.options.map(() => 0)
      for (const p of room.players.values()) {
        const a = p.answers.get(room.index)
        if (a) counts[a.choice]!++
      }
      state.reveal = { correct: question.correct, counts }
    }
    if (revealed) {
      state.leaderboard = ranked.slice(0, LEADERBOARD_SIZE).map(({ nickname, score, rank }) => ({ nickname, score, rank }))
    }
    if (viewer.role === 'player') {
      const player = room.players.get(viewer.playerId)
      if (player) {
        const answer = player.answers.get(room.index)
        state.you = {
          nickname: player.nickname,
          // The running score would give away whether the last answer was right, so it waits for the reveal.
          score: revealed || !answer ? player.score : player.score - answer.points,
          rank: revealed ? (ranked.find((r) => r.id === player.id)?.rank ?? null) : null,
          answered: !!answer,
          choice: answer?.choice ?? null,
          correct: revealed && answer ? answer.correct : null,
          points: revealed && answer ? answer.points : null,
        }
      }
    } else {
      const players = [...room.players.values()]
      state.host = {
        answeredCount: room.phase === 'question' ? players.filter((p) => p.answers.has(room.index)).length : null,
        players: players.map((p) => ({
          nickname: p.nickname,
          connected: p.connections.size > 0,
          score: revealed || room.phase === 'lobby' ? p.score : null,
        })),
      }
    }
    return state
  }

  private sendTo(room: Room, viewer: Viewer) {
    const set = viewer.role === 'host' ? room.hostConnections : room.players.get(viewer.playerId)?.connections
    if (!set || set.size === 0) return
    const state = this.state(room, viewer)
    for (const send of set) send(state)
  }

  private sendToHost(room: Room) {
    this.sendTo(room, { role: 'host' })
  }

  private broadcast(room: Room) {
    this.sendToHost(room)
    for (const player of room.players.values()) this.sendTo(room, { role: 'player', playerId: player.id })
  }
}
