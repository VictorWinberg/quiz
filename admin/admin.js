// The admin page: what is stored on the server, by whom and how much. The server checks on every
// call that the signed-in host is an admin; this page only displays what it is given.

const root = document.getElementById('root')

/** Builds a DOM element. Text always goes in as text, never as HTML. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'class') node.className = value
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
    else if (key in node) node[key] = value
    else node.setAttribute(key, value)
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) continue
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return node
}
const show = (...children) => root.replaceChildren(...children.flat().filter(Boolean))

async function api(method, path, body) {
  const headers = { 'X-Quiz': '1' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(data.error || `The server answered ${res.status}.`), { status: res.status })
  return data
}

function notice(message, kind = 'error') {
  const box = document.getElementById('notice')
  box.textContent = message ?? ''
  box.className = message ? `notice ${kind}` : 'notice hidden'
}
const guard = (fn) => async (...args) => {
  try {
    notice(null)
    return await fn(...args)
  } catch (err) {
    notice(err.message)
  }
}

const bytes = (n) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} kB` : `${n} B`)
const date = (ms) => (ms ? new Date(ms).toLocaleString('sv-SE', { dateStyle: 'short', timeStyle: 'short' }) : '-')
const num = (value) => el('td', { class: 'num' }, value)
const bar = (used, max) => el('div', { class: 'bar' }, el('i', { style: `width:${Math.min(100, (used / max) * 100)}%` }))
const table = (headers, rows) =>
  el('table', {},
    el('thead', {}, el('tr', {}, headers.map((h) => el('th', { class: h.startsWith('#') ? 'num' : '' }, h.replace(/^#/, ''))))),
    el('tbody', {}, rows.length ? rows : el('tr', {}, el('td', { colSpan: headers.length, class: 'muted' }, 'Nothing here.'))),
  )

let me

const load = guard(async () => {
  const [overview, { hosts }, { quizzes }, { games }, { log }] = await Promise.all(
    ['overview', 'hosts', 'quizzes', 'games', 'log'].map((path) => api('GET', `/api/admin/${path}`)),
  )
  const tile = (label, value) => el('div', {}, el('strong', {}, value), label)
  const act = (label, kind, fn) => el('button', { class: kind, onclick: guard(async () => { if ((await fn()) !== false) load() }) }, label)
  const sure = (question) => confirm(question) || false

  show(
    el('div', { class: 'card' },
      el('h2', {}, 'What is stored'),
      el('div', { class: 'tiles' },
        el('div', {}, el('strong', {}, bytes(overview.storage.bytes)), `of ${bytes(overview.storage.maxBytes)} uploads`, bar(overview.storage.bytes, overview.storage.maxBytes)),
        tile('database', bytes(overview.databaseBytes)),
        tile('hosts', overview.hosts),
        tile('quizzes', overview.quizzes),
        tile('pictures and songs', overview.uploads),
        tile('games', overview.games),
        tile('player records', overview.players),
        tile('browsers seen', overview.browsers),
        tile('connected now', overview.connected),
      ),
      el('p', { class: 'muted' }, `Games and player records are deleted ${overview.limits.retentionDays} days after their last change. Uploads no quiz uses are deleted after a day.`),
    ),
    el('div', { class: 'card' },
      el('h2', {}, 'Hosts'),
      table(['Email', '#Quizzes', '#Games', '#Uploads', '#Upload space', 'First sign-in', 'Last sign-in', ''], hosts.map((h) =>
        el('tr', {},
          el('td', {}, h.email, h.blocked && el('span', { class: 'muted' }, ' (blocked)')), num(h.quizzes), num(h.games), num(h.uploads),
          el('td', { class: 'num' }, `${bytes(h.bytes)} of ${bytes(overview.limits.hostBytes)}`, bar(h.bytes, overview.limits.hostBytes)),
          el('td', {}, date(h.createdAt)), el('td', {}, date(h.lastLoginAt)),
          el('td', {}, h.id !== me.uid && el('div', { class: 'row' },
            act(h.blocked ? 'Unblock' : 'Block', 'plain', () => api('POST', `/api/admin/hosts/${h.id}/block`, { blocked: !h.blocked })),
            act('Delete', 'danger', () => sure(`Delete ${h.email} with all their quizzes, games, pictures and songs? This cannot be undone.`) && api('DELETE', `/api/admin/hosts/${h.id}`)),
          )),
        ))),
    ),
    el('div', { class: 'card' },
      el('h2', {}, 'Quizzes'),
      table(['Title', 'Owner', '#Items', '#Uploads', '#Upload size', 'Created', 'Changed', ''], quizzes.map((q) =>
        el('tr', {}, el('td', {}, q.title || '(no title)'), el('td', {}, q.owner ?? '(deleted)'), num(q.items ?? 0), num(q.uploads), num(bytes(q.bytes)), el('td', {}, date(q.createdAt)), el('td', {}, date(q.updatedAt)),
          el('td', {}, el('div', { class: 'row' },
            el('button', { class: 'plain', onclick: guard(() => view(q.id)) }, 'View'),
            act('Delete', 'danger', () => sure(`Delete "${q.title}" by ${q.owner}? This cannot be undone.`) && api('DELETE', `/api/admin/quizzes/${q.id}`)),
          )),
        ))),
    ),
    el('div', { class: 'card' },
      el('h2', {}, 'Games'),
      el('p', { class: 'muted' }, 'The last 100. Player names and answers are not shown here.'),
      table(['Code', 'Quiz', 'Host', 'Phase', '#Players', 'Started', 'Last change', ''], games.map((g) =>
        el('tr', {}, el('td', {}, g.code), el('td', {}, g.title ?? ''), el('td', {}, g.host ?? '(deleted)'), el('td', {}, g.phase ?? ''), num(g.players), el('td', {}, date(g.createdAt)), el('td', {}, date(g.updatedAt)),
          el('td', {}, act('Delete', 'danger', () => sure(`Delete game ${g.code} and its player records?`) && api('DELETE', `/api/admin/games/${g.code}`))),
        ))),
    ),
    el('div', { class: 'card' }, el('h2', {}, 'Admin log'), table(['When', 'Admin', 'Action', 'Target'], log.map((l) => el('tr', {}, el('td', {}, date(l.at)), el('td', {}, l.admin), el('td', {}, l.action), el('td', {}, l.target))))),
  )
})

async function view(id) {
  const quiz = await api('GET', `/api/admin/quizzes/${id}`)
  show(el('div', { class: 'card' },
    el('div', { class: 'row' }, el('button', { class: 'plain', onclick: load }, 'Back'), el('h2', {}, quiz.title || '(no title)')),
    (quiz.questions ?? []).map((q, i) =>
      el('div', { class: 'question-edit' },
        el('strong', {}, `${i + 1}. ${q.kind === 'slide' ? 'Slide: ' : ''}${q.text ?? ''}`),
        q.body && el('p', {}, q.body),
        q.options && el('ul', {}, q.options.map((o) => el('li', {}, o.text, o.ok && ' (right)'))),
        el('p', { class: 'muted' }, [q.time && `${q.time} s`, q.img && 'has picture', q.media && 'has song'].filter(Boolean).join(' · ')),
      )),
  ))
}

async function start() {
  me = await api('GET', '/api/me').catch(() => null)
  if (!me?.admin) {
    return show(el('div', { class: 'card' }, el('h2', {}, 'Admins only'), el('p', {}, me?.host ? 'Your account cannot open this page.' : 'Sign in as a host on the quiz page first, then come back.'), el('a', { href: '/' }, 'Go to the quiz')))
  }
  document.getElementById('who').textContent = me.email
  await load()
}
start().catch((err) => notice(err.message))
