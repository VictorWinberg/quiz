// Shared helpers for the three pages. The API is the authority: this code only shows what it is sent.
const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname)
export const API = LOCAL ? 'http://localhost:3000' : 'https://quiz-api.codies.se'

/** Builds a DOM element. Text always goes in as text, never as HTML. */
export function el(tag, props = {}, ...children) {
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

export const show = (root, ...children) => root.replaceChildren(...children.flat().filter(Boolean))

export async function api(method, path, { body, raw, token } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  let res
  try {
    res = await fetch(API + path, { method, headers, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined) })
  } catch {
    throw Object.assign(new Error('Could not reach the quiz server.'), { code: 'network' })
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null)
  if (!res.ok) {
    const error = data?.error ?? { code: 'http_' + res.status, message: `The server answered ${res.status}.` }
    throw Object.assign(new Error(error.message), { code: error.code, status: res.status })
  }
  return data
}

export const formatBytes = (n) =>
  n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} kB` : `${n} B`
export const formatDate = (ms) => (ms ? new Date(ms).toLocaleString('sv-SE', { dateStyle: 'short', timeStyle: 'short' }) : '-')

/** Shows a message in the page's notice area. */
export function notice(message, kind = 'error') {
  const box = document.getElementById('notice')
  if (!box) return
  box.textContent = message ?? ''
  box.className = message ? `notice ${kind}` : 'notice hidden'
}
export const guard = (fn) => async (...args) => {
  try {
    notice(null)
    return await fn(...args)
  } catch (err) {
    notice(err.message)
  }
}

// ---- Creator session (kept for the browser tab only) ----

const SESSION_KEY = 'quiz.session'
export function getSession() {
  try {
    const session = JSON.parse(sessionStorage.getItem(SESSION_KEY))
    return session && session.expiresAt > Date.now() ? session : null
  } catch {
    return null
  }
}
export const signOut = () => {
  sessionStorage.removeItem(SESSION_KEY)
  location.reload()
}

/** Renders the sign-in options into root and calls onDone(session) after a successful sign-in. */
export async function renderSignIn(root, onDone) {
  const config = await api('GET', '/v1/config')
  const done = (session) => {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session))
    onDone(session)
  }
  const googleSlot = el('div', {})
  show(
    root,
    el('h2', {}, 'Sign in'),
    el('p', {}, `Creating and hosting quizzes needs a @${config.allowedDomain} Google account.`),
    googleSlot,
  )
  if (config.googleClientId) {
    await new Promise((resolve, reject) => {
      const script = el('script', { src: 'https://accounts.google.com/gsi/client', async: true })
      script.onload = resolve
      script.onerror = () => reject(new Error('Could not load Google sign-in.'))
      document.head.append(script)
    })
    google.accounts.id.initialize({
      client_id: config.googleClientId,
      hd: config.allowedDomain,
      callback: guard(async ({ credential }) => done(await api('POST', '/v1/auth/google', { body: { credential } }))),
    })
    google.accounts.id.renderButton(googleSlot, { theme: 'outline', size: 'large' })
  } else if (!config.devAuth) {
    googleSlot.textContent = 'Google sign-in is not configured on the server yet.'
  }
  if (config.devAuth) {
    const email = el('input', { type: 'email', value: `dev@${config.allowedDomain}` })
    root.append(
      el(
        'form',
        { class: 'row', onsubmit: guard(async (e) => { e.preventDefault(); done(await api('POST', '/v1/auth/dev', { body: { email: email.value } })) }) },
        el('label', {}, 'Development sign-in ', email),
        el('button', {}, 'Sign in'),
      ),
    )
  }
}

// ---- Live connection ----

/**
 * Keeps a WebSocket to a room open, reconnecting when it drops.
 * onState gets every state message; onEvent gets 'kicked', 'closed', 'error' (with a message) and 'offline'/'online'.
 */
export function connectRoom(code, role, token, onState, onEvent) {
  let ws
  let stopped = false
  let retry = 0
  const open = () => {
    ws = new WebSocket(`${API.replace(/^http/, 'ws')}/v1/rooms/${code}/ws`)
    ws.onopen = () => {
      retry = 0
      ws.send(JSON.stringify({ type: 'auth', role, token }))
      onEvent('online')
    }
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data)
      if (message.type === 'state') return onState(message)
      if (message.type === 'kicked' || message.type === 'closed') stopped = true
      if (message.type === 'error' && ['unauthorized', 'forbidden', 'player_not_found'].includes(message.code)) stopped = true
      onEvent(message.type, message)
    }
    ws.onclose = () => {
      if (stopped) return
      onEvent('offline')
      // A room that no longer exists refuses the handshake; give up after a few tries.
      if (++retry > 8) return onEvent('closed')
      setTimeout(open, Math.min(500 * 2 ** retry, 5000))
    }
  }
  open()
  return {
    send: (message) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(message)),
    close: () => {
      stopped = true
      ws.close()
    },
  }
}

/** A countdown that follows the server's clock, so a wrong device clock does not matter. */
export function countdown(state) {
  const node = el('div', { class: 'countdown' })
  const offset = state.serverTime - Date.now()
  const tick = () => {
    if (!node.isConnected && node.dataset.started) return clearInterval(timer)
    node.dataset.started = '1'
    const left = Math.max(0, Math.ceil((state.question.endsAt - (Date.now() + offset)) / 1000))
    node.textContent = `${left} s`
  }
  const timer = setInterval(tick, 250)
  tick()
  return node
}

export const leaderboard = (entries, me) =>
  el(
    'ol',
    { class: 'leaderboard' },
    entries.map((e) => el('li', { class: e.nickname === me ? 'me' : '', value: e.rank }, el('span', {}, e.nickname), el('strong', {}, e.score))),
  )
