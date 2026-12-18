import { api, el, formatBytes, formatDate, getSession, guard, notice, renderSignIn, show, signOut } from './app.js'

const root = document.getElementById('root')
let session = getSession()
const call = (method, path, options = {}) => api(method, path, { ...options, token: session.token })

const table = (headers, rows) =>
  el('table', {},
    el('thead', {}, el('tr', {}, headers.map((h) => el('th', { class: h.startsWith('#') ? 'num' : '' }, h.replace(/^#/, ''))))),
    el('tbody', {}, rows.length ? rows : el('tr', {}, el('td', { colSpan: headers.length, class: 'muted' }, 'Nothing here.'))),
  )
const num = (value) => el('td', { class: 'num' }, value)
const usage = (bytes, max) => el('td', { class: 'num' }, `${formatBytes(bytes)} of ${formatBytes(max)}`, el('div', { class: 'bar' }, el('i', { style: `width:${Math.min(100, (bytes / max) * 100)}%` })))

async function start() {
  if (!session) {
    const card = el('div', { class: 'card' })
    show(root, card)
    return renderSignIn(card, (s) => { session = s; start().catch((err) => notice(err.message)) })
  }
  const nav = document.getElementById('nav')
  if (!nav.querySelector('button')) nav.append(el('span', { class: 'muted' }, session.user.email), el('button', { class: 'plain', onclick: signOut }, 'Sign out'))
  if (!session.user.isAdmin) return show(root, el('div', { class: 'card' }, el('h2', {}, 'Admins only'), el('p', {}, 'Your account cannot open this page.')))
  await load()
}

const load = guard(async () => {
  const [overview, { creators }, { quizzes }, { rounds }, { log }] = await Promise.all(
    ['overview', 'creators', 'quizzes', 'rounds', 'log'].map((path) => call('GET', `/v1/admin/${path}`)),
  )
  const tile = (label, value) => el('div', {}, el('strong', {}, value), label)
  const act = (label, kind, fn) => el('button', { class: kind, onclick: guard(async () => { await fn(); load() }) }, label)

  show(root,
    el('div', { class: 'card' },
      el('h2', {}, 'What is stored'),
      el('div', { class: 'tiles' },
        el('div', {}, el('strong', {}, formatBytes(overview.storage.bytes)), `of ${formatBytes(overview.storage.maxBytes)} images`, el('div', { class: 'bar' }, el('i', { style: `width:${Math.min(100, (overview.storage.bytes / overview.storage.maxBytes) * 100)}%` }))),
        tile('database', formatBytes(overview.databaseBytes)),
        tile('creators', overview.creators),
        tile('quizzes', overview.quizzes),
        tile('images', overview.images),
        tile('saved rounds', overview.rounds),
        tile('rounds open now', overview.openRooms),
      ),
    ),
    el('div', { class: 'card' },
      el('h2', {}, 'Creators'),
      table(['Email', '#Quizzes', '#Images', 'First sign-in', 'Last sign-in', ''], creators.map((c) =>
        el('tr', {}, el('td', {}, c.email, c.blocked && el('span', { class: 'muted' }, ' (blocked)')), num(c.quizzes), usage(c.bytes, overview.limits.creatorBytes), el('td', {}, formatDate(c.createdAt)), el('td', {}, formatDate(c.lastLoginAt)),
          el('td', {}, c.id !== session.user.id && el('div', { class: 'row' },
            act(c.blocked ? 'Unblock' : 'Block', 'plain', () => call('POST', `/v1/admin/creators/${c.id}/block`, { body: { blocked: !c.blocked } })),
            act('Delete', 'danger', async () => { if (confirm(`Delete ${c.email} with all their quizzes and images? This cannot be undone.`)) await call('DELETE', `/v1/admin/creators/${c.id}`) }),
          )),
        ))),
    ),
    el('div', { class: 'card' },
      el('h2', {}, 'Quizzes'),
      table(['Title', 'Owner', '#Questions', '#Images', '#Size', 'Created', 'Last played', '#Played', ''], quizzes.map((q) =>
        el('tr', {}, el('td', {}, q.title), el('td', {}, q.owner), num(q.questions), num(q.images), num(formatBytes(q.bytes)), el('td', {}, formatDate(q.createdAt)), el('td', {}, formatDate(q.lastPlayedAt)), num(q.timesPlayed),
          el('td', {}, el('div', { class: 'row' },
            el('button', { class: 'plain', onclick: guard(() => view(q.id)) }, 'View'),
            act('Delete', 'danger', async () => { if (confirm(`Delete "${q.title}" by ${q.owner}? This cannot be undone.`)) await call('DELETE', `/v1/admin/quizzes/${q.id}`) }),
          )),
        ))),
    ),
    el('div', { class: 'card' }, el('h2', {}, 'Recent rounds'), table(['Finished', 'Quiz', 'Host', '#Players'], rounds.map((r) => el('tr', {}, el('td', {}, formatDate(r.finishedAt)), el('td', {}, r.quizTitle), el('td', {}, r.host ?? '(deleted)'), num(r.players))))),
    el('div', { class: 'card' }, el('h2', {}, 'Admin log'), table(['When', 'Admin', 'Action', 'Target'], log.map((l) => el('tr', {}, el('td', {}, formatDate(l.at)), el('td', {}, l.admin), el('td', {}, l.action), el('td', {}, l.target))))),
  )
})

async function view(id) {
  const quiz = await call('GET', `/v1/admin/quizzes/${id}`)
  show(root, el('div', { class: 'card' },
    el('div', { class: 'row' }, el('button', { class: 'plain', onclick: load }, 'Back'), el('h2', {}, quiz.title)),
    quiz.questions.map((q, i) => el('div', { class: 'question-edit' }, el('strong', {}, `${i + 1}. ${q.text}`), el('ul', {}, q.options.map((o, oi) => el('li', {}, o, oi === q.correct && ' (correct)'))), el('p', { class: 'muted' }, `${q.timeLimit} s${q.imageId ? ' · has image' : ''}`))),
  ))
}

start().catch((err) => notice(err.message))
