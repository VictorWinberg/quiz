import { API, api, connectRoom, countdown, el, formatBytes, getSession, guard, leaderboard, notice, renderSignIn, show, signOut } from './app.js'

const root = document.getElementById('root')
let session = getSession()
let config
let connection

const call = (method, path, options = {}) => api(method, path, { ...options, token: session.token })

async function start() {
  if (!session) {
    const card = el('div', { class: 'card' })
    show(root, card)
    return renderSignIn(card, (s) => { session = s; start().catch((err) => notice(err.message)) })
  }
  config = await api('GET', '/v1/config')
  const nav = document.getElementById('nav')
  if (session.user.isAdmin && !nav.querySelector('[href="admin.html"]')) nav.append(el('a', { href: 'admin.html' }, 'Admin'))
  if (!nav.querySelector('button')) nav.append(el('span', { class: 'muted' }, session.user.email), el('button', { class: 'plain', onclick: signOut }, 'Sign out'))
  await list()
}

// ---- Quiz list ----

const list = guard(async () => {
  connection?.close()
  const [{ quizzes }, me] = await Promise.all([call('GET', '/v1/quizzes'), call('GET', '/v1/me')])
  const importInput = el('input', { type: 'file', accept: 'application/json', class: 'hidden', onchange: guard(async () => {
    const quiz = JSON.parse(await importInput.files[0].text())
    await call('POST', '/v1/quizzes', { body: { title: quiz.title, questions: quiz.questions } })
    list()
  }) })
  const rows = quizzes.map((q) =>
    el('tr', {},
      el('td', {}, q.title),
      el('td', { class: 'num' }, q.questionCount),
      el('td', { class: 'num' }, formatBytes(q.bytes)),
      el('td', { class: 'num' }, q.timesPlayed),
      el('td', {}, el('div', { class: 'row' },
        el('button', { disabled: q.questionCount === 0, onclick: guard(async () => host((await call('POST', '/v1/rooms', { body: { quizId: q.id } })).code)) }, 'Host'),
        el('button', { class: 'plain', onclick: () => edit(q.id) }, 'Edit'),
        el('button', { class: 'plain', onclick: guard(() => exportQuiz(q.id)) }, 'Export'),
        el('button', { class: 'danger', onclick: guard(async () => { if (confirm(`Delete "${q.title}"? This cannot be undone.`)) { await call('DELETE', `/v1/quizzes/${q.id}`); list() } }) }, 'Delete'),
      )),
    ),
  )
  show(root,
    el('div', { class: 'card' },
      el('h2', {}, 'Your quizzes'),
      quizzes.length ? el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'Title'), el('th', { class: 'num' }, 'Questions'), el('th', { class: 'num' }, 'Images'), el('th', { class: 'num' }, 'Played'), el('th', {}))), el('tbody', {}, rows)) : el('p', {}, 'No quizzes yet.'),
      el('div', { class: 'row' },
        el('button', { onclick: guard(async () => edit((await call('POST', '/v1/quizzes', { body: { title: 'New quiz', questions: [] } })).id)) }, 'New quiz'),
        el('button', { class: 'plain', onclick: () => importInput.click() }, 'Import'),
        importInput,
      ),
      el('p', { class: 'muted' }, `${quizzes.length} of ${config.limits.quizzesPerCreator} quizzes · ${formatBytes(me.usage.bytes)} of ${formatBytes(me.usage.maxBytes)} image storage used`),
    ),
  )
})

async function exportQuiz(id) {
  const quiz = await call('GET', `/v1/quizzes/${id}`)
  const data = { title: quiz.title, questions: quiz.questions.map(({ imageId, ...q }) => q) }
  const link = el('a', { href: URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })), download: `${quiz.title}.json` })
  link.click()
  URL.revokeObjectURL(link.href)
}

// ---- Editor ----

const edit = guard(async (id) => {
  const quiz = await call('GET', `/v1/quizzes/${id}`)
  const draft = { title: quiz.title, questions: quiz.questions }
  const limits = config.limits
  const render = () => {
    const questions = draft.questions.map((q, qi) => {
      const fileInput = el('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp,image/gif', class: 'hidden', onchange: guard(async () => {
        const file = fileInput.files[0]
        if (file.size > limits.fileBytes) throw new Error(`Images can be at most ${formatBytes(limits.fileBytes)}.`)
        q.imageId = (await call('POST', `/v1/quizzes/${id}/images`, { raw: file })).id
        render()
      }) })
      return el('div', { class: 'question-edit' },
        el('div', { class: 'row' }, el('strong', {}, `Question ${qi + 1}`), el('button', { class: 'danger', onclick: () => { draft.questions.splice(qi, 1); render() } }, 'Remove')),
        el('textarea', { rows: 2, maxLength: limits.questionChars, value: q.text, placeholder: 'Question', oninput: (e) => (q.text = e.target.value) }),
        q.options.map((option, oi) =>
          el('div', { class: 'row' },
            el('input', { type: 'radio', name: `correct-${qi}`, checked: q.correct === oi, title: 'Correct answer', onchange: () => (q.correct = oi) }),
            el('input', { value: option, maxLength: limits.optionChars, placeholder: `Option ${oi + 1}`, oninput: (e) => (q.options[oi] = e.target.value) }),
            q.options.length > 2 && el('button', { class: 'plain', onclick: () => { q.options.splice(oi, 1); q.correct = Math.min(q.correct, q.options.length - 1); render() } }, 'x'),
          ),
        ),
        el('div', { class: 'row' },
          q.options.length < 6 && el('button', { class: 'plain', onclick: () => { q.options.push(''); render() } }, 'Add option'),
          el('label', {}, 'Seconds ', el('input', { type: 'number', min: 5, max: 120, value: q.timeLimit, style: 'width:5rem', oninput: (e) => (q.timeLimit = Number(e.target.value)) })),
          q.imageId && el('img', { class: 'thumb', src: imageUrl(q.imageId), alt: '' }),
          el('button', { class: 'plain', onclick: () => fileInput.click() }, q.imageId ? 'Replace image' : 'Add image'),
          q.imageId && el('button', { class: 'plain', onclick: () => { q.imageId = null; render() } }, 'Remove image'),
          fileInput,
        ),
      )
    })
    show(root,
      el('div', { class: 'card' },
        el('div', { class: 'row' }, el('button', { class: 'plain', onclick: list }, 'Back'), el('h2', {}, 'Edit quiz')),
        el('p', { class: 'muted' }, 'Mark the correct option with the radio button. Do not put customer data or anything confidential in questions: players see them on a public site.'),
        el('input', { class: 'wide', value: draft.title, maxLength: limits.titleChars, placeholder: 'Title', oninput: (e) => (draft.title = e.target.value) }),
        questions,
        el('div', { class: 'row' },
          draft.questions.length < limits.questionsPerQuiz && el('button', { class: 'plain', onclick: () => { draft.questions.push({ text: '', options: ['', ''], correct: 0, timeLimit: 20, imageId: null }); render() } }, 'Add question'),
          el('button', { onclick: guard(async () => { await call('PUT', `/v1/quizzes/${id}`, { body: draft }); notice('Saved.', 'info') }) }, 'Save'),
        ),
      ),
    )
  }
  render()
})

const imageUrl = (id) => `${API}/v1/images/${id}`

// ---- Hosting a round ----

function host(code) {
  connection?.close()
  const send = (type, extra = {}) => connection.send({ type, ...extra })
  connection = connectRoom(code, 'host', session.token, render, (event, detail) => {
    if (event === 'closed') { notice('The round has closed.', 'info'); list() }
    else if (event === 'offline') notice('Connection lost. Reconnecting...', 'info')
    else if (event === 'online') notice(null)
    else if (event === 'error') notice(detail.message)
  })

  function render(state) {
    const joinUrl = `${location.origin}${location.pathname.replace(/host\.html$/, '')}?code=${state.code}`
    const head = el('p', { class: 'muted' }, `${state.quizTitle} · ${state.playerCount} players`)
    if (state.phase === 'lobby') {
      return show(root, el('div', { class: 'card' }, head,
        el('p', {}, 'Join at ', el('a', { href: joinUrl, target: '_blank' }, joinUrl.replace(/^https?:\/\//, '').replace(/\?.*/, '')), ' with code'),
        el('div', { class: 'code' }, state.code),
        el('ul', { class: 'chips' }, state.host.players.map((p) => el('li', { class: p.connected ? '' : 'offline' }, p.nickname, el('button', { title: 'Remove player', onclick: () => send('kick', { nickname: p.nickname }) }, 'x')))),
        el('div', { class: 'row' }, el('button', { disabled: state.playerCount === 0, onclick: () => send('start') }, 'Start'), el('button', { class: 'plain', onclick: () => send('end') }, 'Cancel')),
      ))
    }
    if (state.phase === 'finished') {
      return show(root, el('div', { class: 'card' }, head, el('h2', {}, 'Final result'), leaderboard(state.leaderboard), el('button', { onclick: list }, 'Back to quizzes')))
    }
    const q = state.question
    const revealed = state.phase === 'reveal'
    const last = state.questionIndex + 1 === state.questionCount
    show(root, el('div', { class: 'card' }, head,
      el('p', { class: 'muted' }, `Question ${state.questionIndex + 1} of ${state.questionCount}`),
      el('h2', {}, q.text),
      q.imageUrl && el('img', { class: 'question-image', src: q.imageUrl, alt: '' }),
      !revealed && el('div', { class: 'row' }, countdown(state), el('span', {}, `${state.host.answeredCount} of ${state.playerCount} answered`)),
      el('div', { class: 'options' }, q.options.map((text, i) => el('button', { disabled: true, class: revealed && state.reveal.correct === i ? 'correct' : '' }, revealed ? `${text} (${state.reveal.counts[i]})` : text))),
      revealed && leaderboard(state.leaderboard),
      el('div', { class: 'row' },
        revealed ? el('button', { onclick: () => send('next') }, last ? 'Show final result' : 'Next question') : el('button', { onclick: () => send('close') }, 'Close question'),
        el('button', { class: 'danger', onclick: () => confirm('End the round now?') && send('end') }, 'End round'),
      ),
    ))
  }
}

start().catch((err) => notice(err.message))
