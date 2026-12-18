import { api, connectRoom, countdown, el, guard, leaderboard, notice, show } from './app.js'

const root = document.getElementById('root')
const KEY = 'quiz.player'
let connection

const saved = () => {
  try {
    return JSON.parse(sessionStorage.getItem(KEY))
  } catch {
    return null
  }
}

function joinForm(message) {
  connection?.close()
  sessionStorage.removeItem(KEY)
  const code = el('input', { placeholder: 'Code', maxLength: 6, autocapitalize: 'characters', autocomplete: 'off', required: true, value: new URLSearchParams(location.search).get('code') ?? '' })
  const nickname = el('input', { placeholder: 'Nickname', maxLength: 20, required: true })
  const join = guard(async (e) => {
    e.preventDefault()
    const result = await api('POST', `/v1/rooms/${encodeURIComponent(code.value.trim())}/join`, { body: { nickname: nickname.value } })
    sessionStorage.setItem(KEY, JSON.stringify({ code: result.code, token: result.token }))
    play(result.code, result.token)
  })
  show(root, el('div', { class: 'card' }, el('h2', {}, 'Join a quiz'), el('form', { class: 'row', onsubmit: join }, code, nickname, el('button', {}, 'Join')), el('p', { class: 'muted' }, 'Use a nickname. No sign-in needed.')))
  if (message) notice(message, 'info')
}

function play(code, token) {
  connection = connectRoom(code, 'player', token, render, (event, detail) => {
    if (event === 'kicked') joinForm('The host removed you from the round.')
    else if (event === 'closed') joinForm('This round has ended.')
    else if (event === 'offline') notice('Connection lost. Reconnecting...', 'info')
    else if (event === 'online') notice(null)
    else if (event === 'error') {
      if (['unauthorized', 'player_not_found'].includes(detail.code)) joinForm('You are no longer in that round.')
      else notice(detail.message)
    }
  })
}

function render(state) {
  const you = state.you
  const head = el('p', { class: 'muted' }, `${state.quizTitle} · ${you.nickname} · ${you.score} points`)
  if (state.phase === 'lobby') {
    return show(root, el('div', { class: 'card' }, head, el('h2', {}, "You're in"), el('p', {}, 'Waiting for the host to start.')))
  }
  if (state.phase === 'finished') {
    return show(root, el('div', { class: 'card' }, head, el('h2', {}, you.rank ? `You finished in place ${you.rank}` : 'Finished'), leaderboard(state.leaderboard, you.nickname), el('button', { class: 'plain', onclick: () => joinForm() }, 'Join another quiz')))
  }
  const q = state.question
  const revealed = state.phase === 'reveal'
  const options = q.options.map((text, i) => {
    const classes = [you.choice === i && 'chosen', revealed && state.reveal.correct === i && 'correct', revealed && you.choice === i && !you.correct && 'wrong']
    return el('button', { class: classes.filter(Boolean).join(' '), disabled: you.answered || revealed, onclick: () => connection.send({ type: 'answer', choice: i }) }, text)
  })
  let status
  if (revealed) status = el('h3', {}, !you.answered ? 'No answer' : you.correct ? `Correct, +${you.points}` : 'Wrong')
  else status = you.answered ? el('p', {}, 'Answer locked in. Waiting for the others.') : countdown(state)
  show(
    root,
    el(
      'div',
      { class: 'card' },
      head,
      el('p', { class: 'muted' }, `Question ${state.questionIndex + 1} of ${state.questionCount}`),
      el('h2', {}, q.text),
      q.imageUrl && el('img', { class: 'question-image', src: q.imageUrl, alt: '' }),
      status,
      el('div', { class: 'options' }, options),
      revealed && el('div', {}, el('p', {}, `Your place: ${you.rank}`), leaderboard(state.leaderboard, you.nickname)),
    ),
  )
}

const existing = saved()
if (existing) play(existing.code, existing.token)
else joinForm()
