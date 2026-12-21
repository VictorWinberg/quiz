// The admin page (admin.html, served at /_admin/ by the API server, not part of the
// claude.ai artifact): what is stored on the server, by whom and how much.
// The server checks on every call that the signed-in host is an admin; this page
// only shows what it is given and asks the server to block or delete.
//
// Like the rest of the app, screens are built as HTML strings, so everything that
// comes from a person or the database goes through escapeHtml.

import { isSlide, questionCount, questionNumber } from './quiz.js';
import { $, assetUrl, escapeHtml } from './util.js';
import { shapeSvg, tileStyle } from './views.js';

// ---------- Talking to the server ----------

/** Calls the API. Changes need the X-Quiz header, which the server checks. */
async function api(method, path, body) {
  const headers = { 'X-Quiz': '1' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `The server answered ${res.status}.`);
  return data;
}

// ---------- Formatting ----------

const MB = 1024 * 1024;
const bytes = (n = 0) => (n >= 1024 * MB ? `${(n / 1024 / MB).toFixed(1)} GB` : n >= MB ? `${(n / MB).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} kB` : `${n} B`);
const count = (n = 0) => Number(n).toLocaleString('en');
const percent = (used, max) => (max > 0 ? Math.min(100, (used / max) * 100) : 0);

/** A date as day with the time under it (beside it on phones). */
function whenHtml(ms) {
  if (!ms) return '-';
  const date = new Date(ms);
  return `<time datetime="${date.toISOString()}">${date.toLocaleDateString('sv-SE')}<small>${date.toLocaleTimeString('sv-SE', { timeStyle: 'short' })}</small></time>`;
}

/** An email address that may wrap before the @. */
function emailHtml(email) {
  const at = email.lastIndexOf('@');
  return at < 0 ? escapeHtml(email) : `${escapeHtml(email.slice(0, at))}<wbr>${escapeHtml(email.slice(at))}`;
}

/** A thin bar for how much of a limit is used; orange from 70%, red from 90%. */
function meterHtml(used, max) {
  const p = percent(used, max);
  return `<div class="meter${p >= 90 ? ' full' : p >= 70 ? ' high' : ''}"><i style="width:${p.toFixed(1)}%"></i></div>`;
}

/** One table cell. `label` shows in front of the value when the table turns into cards on a phone. */
const cell = (label, html, cls = '') => `<td${cls ? ` class="${cls}"` : ''} data-label="${escapeHtml(label)}">${html}</td>`;

/** Pictures shipped with the app are relative paths ("img/..."); this page lives at /_admin/. */
const pictureUrl = (id) => {
  const url = assetUrl(id);
  return url.startsWith('/') ? url : '/' + url;
};

const deletedHost = '<span class="note">Deleted host</span>';

const LOG_ACTIONS = {
  delete_quiz: 'Deleted quiz',
  delete_game: 'Deleted game',
  delete_host: 'Deleted host',
  block_host: 'Blocked host',
  unblock_host: 'Unblocked host',
};

// ---------- State ----------

let me = null;
/** The last answers from /api/admin/*. */
let data = null;

/** Status line under the top bar. Errors stay until the next action; other messages fade. */
let msgTimer = 0;
function say(text, isError = false) {
  for (const box of [$('#aMsg'), $('#qMsg')]) {
    box.textContent = text || '';
    box.classList.toggle('err', isError);
  }
  clearTimeout(msgTimer);
  if (text && !isError) msgTimer = setTimeout(() => say(''), 4000);
}

async function load() {
  $('#aReload').disabled = true;
  try {
    const [overview, { hosts }, { quizzes }, { games }, { log }] = await Promise.all(
      ['overview', 'hosts', 'quizzes', 'games', 'log'].map((path) => api('GET', `/api/admin/${path}`)),
    );
    data = { overview, hosts, quizzes, games, log };
    renderAdmin();
  } catch (err) {
    say(err.message, true);
  } finally {
    $('#aReload').disabled = false;
  }
}

/** Runs a change on the server, says how it went and loads everything again. */
async function change(button, run, done) {
  button.disabled = true;
  try {
    await run();
    say(done);
  } catch (err) {
    say(err.message, true);
  }
  await load();
  return true;
}

/**
 * Asks once more on the button itself, like the quiz list on the home page.
 * Returns true on the second click; the button resets after a few seconds.
 */
function sure(button, question, explain) {
  if (button.dataset.sure) return true;
  const label = button.textContent;
  button.dataset.sure = '1';
  button.textContent = question;
  if (explain) say(explain);
  setTimeout(() => {
    if (button.isConnected && button.dataset.sure) {
      delete button.dataset.sure;
      button.textContent = label;
    }
  }, 4000);
  return false;
}

// ---------- The overview and the tables ----------

function renderOverview({ storage, limits, ...totals }) {
  $('#aSpace').textContent = bytes(storage.bytes);
  $('#aSpaceOf').textContent = `of ${bytes(storage.maxBytes)} (${Math.round(percent(storage.bytes, storage.maxBytes))}%)`;
  $('#aSpaceBar').style.width = `${percent(storage.bytes, storage.maxBytes).toFixed(1)}%`;
  $('#aSpaceBar').parentElement.className = 'meter' + (percent(storage.bytes, storage.maxBytes) >= 90 ? ' full' : '');

  const stats = [
    ['Database', bytes(totals.databaseBytes)],
    ['Hosts', count(totals.hosts)],
    ['Quizzes', count(totals.quizzes)],
    ['Pictures and songs', count(totals.uploads)],
    ['Games', count(totals.games)],
    ['Player records', count(totals.players)],
    ['Browsers seen', count(totals.browsers)],
    ['Connected now', count(totals.connected)],
  ];
  $('#aStats').innerHTML = stats.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('');
  $('#aRetention').textContent = `Games and player records are deleted ${limits.retentionDays} days after their last change. Uploads no quiz uses are deleted after a day.`;
  $('#aQuota').textContent = `Each host can store ${bytes(limits.hostBytes)} of pictures and songs.`;
}

function hostRow(host, quota) {
  const id = escapeHtml(host.id);
  const self = host.id === me.uid;
  const actions = self ? '' : '<div class="row">'
    + (host.blocked
      ? `<button class="ghost" data-unblock="${id}">Unblock</button>`
      : `<button class="ghost" data-block="${id}">Block</button>`)
    + `<button class="danger" data-del-host="${id}">Delete</button></div>`;
  return `<tr data-find="${escapeHtml(host.email.toLowerCase())}">`
    + cell('Email', `<b>${emailHtml(host.email)}</b>${self ? ' <span class="tag">You</span>' : ''}${host.blocked ? ' <span class="tag bad">Blocked</span>' : ''}`, 'main')
    + cell('Quizzes', count(host.quizzes), 'num')
    + cell('Games', count(host.games), 'num')
    + cell('Uploads', count(host.uploads), 'num')
    + cell('Upload space', `<span>${bytes(host.bytes)} <span class="note">${Math.round(percent(host.bytes, quota))}%</span></span>${meterHtml(host.bytes, quota)}`, 'num')
    + cell('First sign-in', whenHtml(host.createdAt), 'when')
    + cell('Last sign-in', whenHtml(host.lastLoginAt), 'when')
    + cell('Actions', actions, 'act')
    + '</tr>';
}

function quizRow(quiz) {
  const id = escapeHtml(quiz.id);
  const link = `#quiz/${encodeURIComponent(quiz.id)}`;
  return `<tr data-find="${escapeHtml(`${quiz.title ?? ''} ${quiz.owner ?? ''}`.toLowerCase())}">`
    + cell('Title', `<a href="${escapeHtml(link)}"><b>${escapeHtml(quiz.title || 'Untitled quiz')}</b></a>`, 'main')
    + cell('Owner', quiz.owner ? emailHtml(quiz.owner) : deletedHost)
    + cell('Items', count(quiz.items ?? 0), 'num')
    + cell('Uploads', count(quiz.uploads), 'num')
    + cell('Upload size', bytes(quiz.bytes), 'num')
    + cell('Created', whenHtml(quiz.createdAt), 'when')
    + cell('Changed', whenHtml(quiz.updatedAt), 'when')
    + cell('Actions', `<div class="row"><a class="btnlink ghost" href="${escapeHtml(link)}">View</a><button class="danger" data-del-quiz="${id}">Delete</button></div>`, 'act')
    + '</tr>';
}

function gameRow(game) {
  const code = escapeHtml(game.code);
  const phase = game.phase ? `<span class="tag${game.phase === 'end' ? '' : ' live'}">${escapeHtml(game.phase)}</span>` : '';
  return `<tr data-find="${escapeHtml(`${game.code} ${game.title ?? ''} ${game.host ?? ''} ${game.phase ?? ''}`.toLowerCase())}">`
    + cell('Code', `<b class="code">${code}</b>`, 'main')
    + cell('Quiz', escapeHtml(game.title ?? ''))
    + cell('Host', game.host ? emailHtml(game.host) : deletedHost)
    + cell('Phase', phase)
    + cell('Players', count(game.players), 'num')
    + cell('Started', whenHtml(game.createdAt), 'when')
    + cell('Last change', whenHtml(game.updatedAt), 'when')
    + cell('Actions', `<button class="danger" data-del-game="${code}">Delete</button>`, 'act')
    + '</tr>';
}

function logRow(entry) {
  const action = LOG_ACTIONS[entry.action] ?? entry.action;
  return `<tr data-find="${escapeHtml(`${entry.admin} ${action} ${entry.target}`.toLowerCase())}">`
    + cell('When', whenHtml(entry.at), 'when')
    + cell('Admin', emailHtml(entry.admin))
    + cell('Action', `<span class="tag${entry.action.startsWith('delete') ? ' bad' : ''}">${escapeHtml(action)}</span>`)
    + cell('Target', `<b>${escapeHtml(entry.target)}</b>`, 'main')
    + '</tr>';
}

/** Fills a table body, or says it is empty. */
function fillTable(tbodyId, rows, empty) {
  const columns = $(`#${tbodyId}`).closest('table').querySelectorAll('thead th').length;
  $(`#${tbodyId}`).innerHTML = rows.length ? rows.join('') : `<tr class="none"><td colspan="${columns}">${empty}</td></tr>`;
}

function renderAdmin() {
  const { overview, hosts, quizzes, games, log } = data;
  renderOverview(overview);
  fillTable('tHosts', hosts.map((host) => hostRow(host, overview.limits.hostBytes)), 'No hosts yet.');
  fillTable('tQuizzes', quizzes.map(quizRow), 'No quizzes yet.');
  fillTable('tGames', games.map(gameRow), 'No games yet.');
  fillTable('tLog', log.map(logRow), 'Nothing yet.');
  $('#nHosts').textContent = count(hosts.length);
  $('#nQuizzes').textContent = count(quizzes.length);
  $('#nGames').textContent = count(games.length);
  document.querySelectorAll('[data-filter]').forEach(applyFilter);
  if (route().quiz) showQuiz(route().quiz);
}

/** Hides the rows of a table that do not contain what was typed in its search box. */
function applyFilter(input) {
  const query = input.value.trim().toLowerCase();
  const tbody = input.closest('section').querySelector('tbody');
  let shown = 0;
  for (const row of tbody.querySelectorAll('tr[data-find]')) {
    const match = !query || row.dataset.find.includes(query);
    row.classList.toggle('hide', !match);
    if (match) shown++;
  }
  tbody.querySelector('tr.nomatch')?.remove();
  if (query && !shown) {
    const columns = tbody.closest('table').querySelectorAll('thead th').length;
    tbody.insertAdjacentHTML('beforeend', `<tr class="none nomatch"><td colspan="${columns}">Nothing matches.</td></tr>`);
  }
}

// ---------- One quiz ----------

const route = () => {
  const match = location.hash.match(/^#quiz\/(.+)$/);
  return { quiz: match ? decodeURIComponent(match[1]) : null };
};

let shownQuizId = null;
/** The quiz on screen, once loaded. */
let shownQuiz = null;

async function showQuiz(id) {
  const summary = data?.quizzes.find((quiz) => quiz.id === id);
  if (shownQuizId === id) {
    renderQuizMeta(summary);
    return;
  }
  shownQuizId = id;
  shownQuiz = null;
  $('#qTitle').textContent = 'Loading…';
  $('#qMeta').textContent = '';
  $('#qItems').innerHTML = '';
  $('#qDel').classList.add('hide');
  try {
    const quiz = await api('GET', `/api/admin/quizzes/${encodeURIComponent(id)}`);
    if (shownQuizId !== id) return;
    shownQuiz = quiz;
    $('#qTitle').textContent = quiz.title || 'Untitled quiz';
    renderQuizMeta(data?.quizzes.find((q) => q.id === id));
    const items = quiz.questions || [];
    $('#qItems').innerHTML = items.length ? items.map((item, i) => itemHtml(items, item, i)).join('') : '<li class="empty">This quiz has no items.</li>';
  } catch (err) {
    $('#qTitle').textContent = 'Quiz not found';
    say(err.message, true);
  }
}

/** The line under the quiz title. `summary` is the quiz's row in the quiz list, once loaded. */
function renderQuizMeta(summary) {
  $('#qDel').classList.toggle('hide', !summary);
  if (!shownQuiz) return;
  const items = shownQuiz.questions || [];
  const slides = items.filter(isSlide).length;
  $('#qMeta').textContent = [
    summary ? `By ${summary.owner ?? 'a deleted host'}` : '',
    `${questionCount(items)} questions` + (slides ? `, ${slides} slide${slides > 1 ? 's' : ''}` : ''),
    summary ? `changed ${new Date(summary.updatedAt).toLocaleString('sv-SE', { dateStyle: 'short', timeStyle: 'short' })}` : '',
  ].filter(Boolean).join(' · ');
}

function itemHtml(items, item, i) {
  const picture = item.img ? `<img class="pic" src="${escapeHtml(pictureUrl(item.img))}" alt="Picture" loading="lazy">` : '';
  if (isSlide(item)) {
    return '<li class="item slidec">'
      + '<div class="ihead"><span class="tag">Slide</span></div>'
      + `<div class="ibody"><div>${item.text ? `<h3>${escapeHtml(item.text)}</h3>` : ''}${item.body ? `<p class="body">${escapeHtml(item.body)}</p>` : ''}</div>${picture}</div>`
      + '</li>';
  }
  const options = item.options || [];
  const rightCount = options.filter((option) => option.ok).length;
  const tags = [
    item.time ? `<span class="tag">${escapeHtml(item.time)} s</span>` : '',
    item.media ? '<span class="tag">Song</span>' : '',
    rightCount > 1 ? `<span class="tag">${item.mode === 'all' ? 'Pick all right ones' : 'Any right one'}</span>` : '',
  ].join('');
  const tiles = options.map((option, j) =>
    `<li class="${option.ok ? 'right' : ''}" style="${tileStyle(j)}">${shapeSvg(j)}<span>${escapeHtml(option.text)}</span>${option.ok ? '<b>Right</b>' : ''}</li>`).join('');
  return '<li class="item">'
    + `<div class="ihead"><span class="qnum">${questionNumber(items, i)}</span><span class="tags">${tags}</span></div>`
    + `<div class="ibody"><div><h3>${escapeHtml(item.text || 'No question text')}</h3><ul class="answers">${tiles}</ul></div>${picture}</div>`
    + '</li>';
}

// ---------- Screens and clicks ----------

function showRoute() {
  const { quiz } = route();
  $('#vAdmin').classList.toggle('hide', !!quiz);
  $('#vQuiz').classList.toggle('hide', !quiz);
  if (quiz) {
    scrollTo(0, 0);
    showQuiz(quiz);
  } else {
    shownQuizId = null;
    shownQuiz = null;
  }
}

async function onClick(event) {
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  const { block, unblock, delHost, delQuiz, delGame } = button.dataset;
  const hostEmail = (id) => data.hosts.find((host) => host.id === id)?.email ?? 'this host';

  if (unblock) {
    await change(button, () => api('POST', `/api/admin/hosts/${encodeURIComponent(unblock)}/block`, { blocked: false }), `${hostEmail(unblock)} can sign in again.`);
  }
  if (block && sure(button, 'Really block?', `${hostEmail(block)} will be signed out and cannot sign in until unblocked. Their quizzes stay.`)) {
    await change(button, () => api('POST', `/api/admin/hosts/${encodeURIComponent(block)}/block`, { blocked: true }), `${hostEmail(block)} is blocked.`);
  }
  if (delHost && sure(button, 'Really delete?', `Deletes ${hostEmail(delHost)} with all their quizzes, games, pictures and songs. This cannot be undone.`)) {
    await change(button, () => api('DELETE', `/api/admin/hosts/${encodeURIComponent(delHost)}`), `${hostEmail(delHost)} is deleted.`);
  }
  if (delQuiz && sure(button, 'Really delete?', 'Deletes the quiz. This cannot be undone.')) {
    await change(button, () => api('DELETE', `/api/admin/quizzes/${encodeURIComponent(delQuiz)}`), 'The quiz is deleted.');
  }
  if (delGame && sure(button, 'Really delete?', `Deletes game ${delGame} and its player records.`)) {
    await change(button, () => api('DELETE', `/api/admin/games/${encodeURIComponent(delGame)}`), `Game ${delGame} is deleted.`);
  }
}

async function onDeleteShownQuiz() {
  const button = $('#qDel');
  const id = shownQuizId;
  if (!id || !sure(button, 'Really delete?', 'Deletes the quiz. This cannot be undone.')) return;
  button.disabled = true;
  try {
    await api('DELETE', `/api/admin/quizzes/${encodeURIComponent(id)}`);
    location.hash = '#quizzes';
    say('The quiz is deleted.');
  } catch (err) {
    say(err.message, true);
  }
  button.disabled = false;
  button.textContent = 'Delete quiz';
  delete button.dataset.sure;
  await load();
}

async function start() {
  me = await api('GET', '/api/me').catch(() => null);
  if (!me?.admin) {
    $('#gateTxt').textContent = me?.host ? 'Your account cannot open this page.' : 'Sign in as a host on the quiz page first, then come back.';
    $('#vGate').classList.remove('hide');
    return;
  }
  $('#aWho').textContent = me.email;
  document.addEventListener('click', onClick);
  $('#qDel').addEventListener('click', onDeleteShownQuiz);
  $('#aReload').addEventListener('click', () => {
    say('');
    load();
  });
  document.querySelectorAll('[data-filter]').forEach((input) => input.addEventListener('input', () => applyFilter(input)));
  addEventListener('hashchange', showRoute);
  showRoute();
  await load();
}

start().catch((err) => {
  $('#gateTxt').textContent = err.message;
  $('#vGate').classList.remove('hide');
});
