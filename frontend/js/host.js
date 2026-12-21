// Hosting a game: the big screen that runs the quiz.
//
// The host owns the game. It writes the game's state to the database
// (games/<code>), and players read it. Players write their answers to their
// own record (players/<their id>), and the host reads those and scores them.
// The room channel sends a quick nudge each way so nobody waits for polling.
//
// A game moves through these phases:
//   lobby -> (question -> reveal -> board | slide) ... -> end -> pick
//
// Demo modes run the same code with simulated players ("bots") and no
// database. In the player demo the host runs hidden behind the phone screen.

import { avatarSvg, normalizeAvatar, randomAvatar } from './avatars.js';
import { createSongElement, ICONS, normalizeMedia, playClip } from './media.js';
import { isSlide, questionCount, questionNumber, rightAnswers } from './quiz.js';
import { BOT_NAMES } from './sample-quiz.js';
import { gradeAnswer, pointsFor, resultKind } from './scoring.js';
import { platform, showView } from './state.js';
import { applyTheme, normalizeTheme } from './themes.js';
import { $, assetUrl, escapeHtml, joinUrl, PAGE_URL } from './util.js';
import {
  pictureHtml, podiumHtml, qrCodeHtml, runHostDraw, scoreboardHtml, scoringRuleText, slideHtml, tilesHtml,
} from './views.js';
import { player, setGame } from './player.js';

/** The game being hosted, or null. */
export let host = null;

let saveQueue = Promise.resolve();

// ---------- What players get to see ----------

/**
 * The question as sent to players: no right answers, so they can't be
 * read from the database before the reveal.
 */
export function publicQuestion(item) {
  if (isSlide(item)) {
    return { kind: 'slide', text: String(item.text || ''), body: String(item.body || ''), img: item.img || null };
  }
  const rightCount = rightAnswers(item).length;
  const media = normalizeMedia(item.media);
  return {
    text: item.text,
    img: item.img || null,
    media: media && { id: media.id, start: media.start, len: media.len },
    time: item.time,
    mode: rightCount > 1 ? (item.mode || 'one') : 'one',
    multi: item.mode === 'all' && rightCount > 1,
    nOk: rightCount,
    options: item.options.map((option) => option.text),
  };
}

/** The game record that players read. Field names are part of the saved data. */
function gameRecord() {
  const items = host.quiz.questions;
  const current = items[host.qi];
  return {
    code: host.code,
    quizId: host.quiz.id,
    title: host.quiz.title,
    total: items.length,
    host: platform.uid,
    phase: host.phase,
    qi: host.qi,
    startAt: host.startAt || 0,
    q: current && !['end', 'pick'].includes(host.phase) ? publicQuestion(current) : null,
    correct: host.correct || null,
    counts: host.counts || null,
    results: host.results || {},
    scores: host.scores,
    qn: questionNumber(items, host.qi),
    qt: questionCount(items),
    pick: host.pick || null,
    theme: normalizeTheme(host.quiz.theme),
    updated: Date.now(),
    // In demos the player's phone shows who has joined
    ...(host.demo ? { roster: Object.values(host.players).map((p) => ({ name: p.name, av: p.av })) } : {}),
  };
}

/** Saves the game for players. Saves run one after another, in order. */
function saveGame() {
  if (host.demo) {
    sendToDemoPlayer();
    scheduleDemoStep();
    return Promise.resolve();
  }
  const record = gameRecord();
  saveQueue = saveQueue
    .then(() => platform.db.doc('games/' + host.code).set(record))
    .then(() => sendNudge('g', { code: record.code, phase: record.phase, qi: record.qi }))
    .catch((error) => {
      $('#hTitle').textContent = 'Could not save game state: ' + (error?.message || error?.code);
    });
  return saveQueue;
}

function sendNudge(topic, data) {
  try {
    platform.room?.emit(topic, data);
  } catch {
    // Players also poll, so a lost nudge only slows things a little.
  }
}

// ---------- Demo helpers ----------

/** In the player demo, the phone screen gets the game straight from here. */
export function sendToDemoPlayer() {
  if (host?.pdemo && player?.demo) setGame(gameRecord(), true);
}

/** In the player demo nobody presses Next on the host, so it moves on by itself. */
function scheduleDemoStep() {
  if (!host?.pdemo) return;
  clearTimeout(host.auto);
  const phase = host.phase;
  const index = host.qi;
  const stillAt = (p) => host?.phase === p && host.qi === index;

  if (phase === 'reveal') host.auto = setTimeout(() => { if (stillAt('reveal')) showScores(); }, 5000);
  if (phase === 'board') host.auto = setTimeout(() => { if (stillAt('board')) nextItem(); }, 4500);
  if (phase === 'slide') host.auto = setTimeout(() => { if (stillAt('slide')) nextItem(); }, 7000);
  if (phase === 'end') host.auto = setTimeout(() => { if (host?.phase === 'end') drawNextHost(); }, 6000);
}

/** Simulated players join one by one during the lobby. */
function botsJoin() {
  BOT_NAMES.forEach((name, i) => {
    later(700 + i * 550 + Math.random() * 300, () => {
      if (!host || host.phase !== 'lobby') return;
      host.players['bot' + i] = {
        name,
        av: randomAvatar(),
        bot: true,
        game: host.code,
        skill: 0.45 + Math.random() * 0.5, // chance of answering right
        speed: 0.25 + Math.random() * 0.6, // share of the time limit they tend to use
      };
      renderHost();
      sendToDemoPlayer();
    });
  });

  // In the player demo, start once everyone has joined
  if (host.pdemo) {
    later(700 + BOT_NAMES.length * 550 + 1800, () => {
      if (host?.phase === 'lobby') nextItem();
    });
  }
}

/** Simulated players answer after a random delay, right according to their skill. */
function botsAnswer() {
  const question = host.quiz.questions[host.qi];
  const right = rightAnswers(question);
  const wrong = question.options.map((_, i) => i).filter((i) => !right.includes(i));
  const mustPickAll = publicQuestion(question).multi;
  const index = host.qi;
  const anyOf = (list) => list[Math.floor(Math.random() * list.length)];

  for (const [id, bot] of Object.entries(host.players)) {
    if (!bot.bot) continue;
    const ms = Math.min(question.time * 1000 * 0.92, 1200 + question.time * 1000 * bot.speed * Math.random() * 1.2);

    later(600 + ms, () => {
      if (!host || host.phase !== 'question' || host.qi !== index) return;
      const getsItRight = Math.random() < bot.skill;
      let picks;
      if (!mustPickAll) {
        picks = [getsItRight || !wrong.length ? anyOf(right) : anyOf(wrong)];
      } else {
        picks = [...right];
        if (!getsItRight) {
          // Either add a wrong answer or miss a right one
          if (wrong.length && Math.random() < 0.5) picks.push(anyOf(wrong));
          else if (picks.length > 1) picks.splice(Math.floor(Math.random() * picks.length), 1);
        }
      }
      host.players[id] = { ...bot, answer: { qi: index, picks, ms: Math.round(ms) } };
      if (everyoneAnswered()) reveal();
      else updateAnswerCount();
    });
  }
}

/** Called by the player demo when the phone joins. */
export function addDemoPlayer(name, avatar) {
  host.players.me = { name, av: avatar, game: host.code };
}

/** Called by the player demo's Start now button. */
export function demoStartNow() {
  if (host?.pdemo && host.phase === 'lobby') nextItem();
}

/** Called by the player demo's Next button. */
export function demoNext() {
  if (!host?.pdemo) return;
  if (host.phase === 'reveal') showScores();
  else if (host.phase === 'board' || host.phase === 'slide') nextItem();
}

/** Called when the player in the demo answers. */
export function demoAnswer(answer) {
  if (!host?.pdemo || host.qi !== answer.qi) return;
  host.players.me = { ...host.players.me, answer };
  if (everyoneAnswered()) reveal();
}

// ---------- Starting and stopping ----------

/**
 * Starts hosting a quiz.
 *   resume      saved state to continue a game after a reload
 *   demo        run with simulated players and no database
 *   playerDemo  the host runs hidden behind the player's demo screen
 */
export async function hostQuiz(quiz, resume, demo, playerDemo) {
  if (!quiz || (!platform.db && !demo)) return;
  stopHost();

  const fresh = { qi: -1, phase: 'lobby', startAt: 0, scores: {}, players: {}, results: {}, timers: [] };
  if (demo) {
    host = { ...fresh, code: newGameCode(), quiz, demo: true, pdemo: !!playerDemo };
  } else if (resume) {
    host = { ...fresh, ...resume, quiz, players: {} };
  } else {
    host = { ...fresh, code: await unusedGameCode(), quiz };
    await saveGame();
  }

  $('#hCode').innerHTML = host.demo ? '<b>Demo</b> simulated players' : `Code <b>${escapeHtml(host.code)}</b>`;
  $('#hTitle').textContent = quiz.title;
  applyTheme($('#vHost'), quiz.theme);
  if (!playerDemo) showView('host');
  host.tick = setInterval(updateTimer, 250);

  if (host.demo) {
    botsJoin();
    renderHost();
    return;
  }

  // Watch players joining and answering, with polling as a backup
  const playersInGame = () => platform.db.collection('players').where('game', '==', host.code);
  host.unsubscribe = playersInGame().onSnapshot((snapshot) => setPlayers(snapshot.docs), () => {});
  host.poll = setInterval(async () => {
    if (host?.phase === 'question' || host?.phase === 'lobby') {
      const snapshot = await playersInGame().get().catch(() => null);
      if (snapshot) setPlayers(snapshot.docs);
    }
  }, 3000);
  renderHost();
}

const newGameCode = () => String(100000 + Math.floor(Math.random() * 900000));

async function unusedGameCode() {
  let code;
  for (let attempt = 0; attempt < 5; attempt++) {
    code = newGameCode();
    const existing = await platform.db.doc('games/' + code).get().catch(() => null);
    if (!existing?.exists) break;
  }
  return code;
}

export function stopHost() {
  if (!host) return;
  if (host.song) {
    host.song.pause();
    host.song.remove();
  }
  clearTimeout(host.auto);
  (host.timers || []).forEach(clearTimeout);
  host.unsubscribe?.();
  clearInterval(host.poll);
  clearInterval(host.tick);
  host = null;
}

/** Runs `fn` after `ms`, unless the game is stopped first. */
function later(ms, fn) {
  host.timers.push(setTimeout(fn, ms));
}

// ---------- Players and answers ----------

/** Receives the current player records from the database. */
export function setPlayers(docs) {
  if (!host) return;
  host.players = Object.fromEntries(docs.map((doc) => [doc.id, doc.data()]));
  if (host.phase === 'question' && everyoneAnswered()) reveal();
  else if (host.phase !== 'question') renderHost();
  else updateAnswerCount();
}

const answeredNow = () => Object.entries(host.players).filter(([, p]) => p.answer && p.answer.qi === host.qi);

function everyoneAnswered() {
  const playerCount = Object.keys(host.players).length;
  return playerCount > 0 && answeredNow().length >= playerCount;
}

function updateAnswerCount() {
  const counter = $('#hCount');
  if (counter) counter.textContent = `${answeredNow().length} of ${Object.keys(host.players).length} answered`;
}

function updateTimer() {
  if (!host || host.phase !== 'question') return;
  const question = host.quiz.questions[host.qi];
  const secondsLeft = Math.max(0, Math.ceil((host.startAt + question.time * 1000 - Date.now()) / 1000));
  const timer = $('#hTimer');
  if (timer) {
    timer.textContent = secondsLeft;
    timer.classList.toggle('low', secondsLeft <= 5);
  }
  if (secondsLeft <= 0) reveal();
}

// ---------- Moving through the game ----------

/** Goes to the next question or slide, or to the end. */
function nextItem() {
  host.qi++;
  host.correct = null;
  host.counts = null;
  if (host.qi >= host.quiz.questions.length) {
    host.phase = 'end';
  } else if (isSlide(host.quiz.questions[host.qi])) {
    host.phase = 'slide';
  } else {
    host.phase = 'question';
    host.startAt = Date.now() + 600; // a moment to read before the clock runs
    host.results = {};
  }
  saveGame();
  renderHost();
  if (host.demo && host.phase === 'question') botsAnswer();
}

/** Scores everyone's answer and shows the right answers. */
function reveal() {
  if (!host || host.phase !== 'question') return;
  const question = host.quiz.questions[host.qi];
  const limitMs = question.time * 1000;
  // With one right answer, 'all' and 'one' mean the same; grade as 'one'.
  const graded = { ...question, mode: publicQuestion(question).mode === 'one' ? 'one' : 'all' };

  host.counts = question.options.map(() => 0);
  host.results = {};

  for (const [playerId, p] of Object.entries(host.players)) {
    const score = host.scores[playerId] || (host.scores[playerId] = { name: p.name, score: 0 });
    score.name = p.name;
    score.av = normalizeAvatar(p.av);

    const answer = p.answer && p.answer.qi === host.qi ? p.answer : null;
    (answer?.picks || []).forEach((i) => {
      if (host.counts[i] != null) host.counts[i]++;
    });

    const fraction = answer ? gradeAnswer(graded, answer.picks) : 0;
    const points = answer ? pointsFor(fraction, +answer.ms || limitMs, limitMs) : 0;
    score.score += points;
    score.last = points;
    host.results[playerId] = { pts: points, kind: answer ? resultKind(fraction) : 'late' };
  }

  const ranked = Object.entries(host.scores).sort((a, b) => b[1].score - a[1].score);
  ranked.forEach(([playerId], i) => {
    const result = host.results[playerId];
    if (result) Object.assign(result, { rank: i + 1, of: ranked.length, score: host.scores[playerId].score });
  });

  host.correct = rightAnswers(question);
  host.phase = 'reveal';
  saveGame();
  renderHost();
}

function showScores() {
  host.phase = 'board';
  saveGame();
  renderHost();
}

/** Draws who hosts the next quiz, at random from the top 10. */
function drawNextHost() {
  if (!host) return;
  const candidates = Object.entries(host.scores)
    .sort((a, b) => b[1].score - a[1].score)
    .slice(0, 10)
    .map(([id, s]) => ({ id, name: s.name, av: normalizeAvatar(s.av) }));
  if (!candidates.length) return;

  host.pick = {
    c: candidates,
    win: Math.floor(Math.random() * candidates.length),
    n: (host.pick?.n || 0) + 1, // lets screens tell a new draw from a redraw
  };
  host.phase = 'pick';
  saveGame();
  renderHost();
}

// ---------- Drawing the big screen ----------

/** Where a question's song goes: the video, or the picture or a music note. */
function songAreaHtml(question) {
  const media = normalizeMedia(question.media);
  if (!media) return pictureHtml(question);
  if (media.video) return '<div class="mslot"></div>';
  const visual = question.img ? pictureHtml(question) : `<div class="mnote" id="hNote">${ICONS.note}</div>`;
  return '<div class="mslot"></div>' + visual;
}

export function renderHost() {
  renderHostScreen();
  if (host) updateSong();
}

function renderHostScreen() {
  if (!host) return;
  const main = $('#hMain');
  const items = host.quiz.questions;
  const item = items[host.qi];
  const playerCount = Object.keys(host.players).length;
  const heading = `Question ${questionNumber(items, host.qi)} of ${questionCount(items)}`;
  const isLast = host.qi >= items.length - 1;

  if (host.phase !== 'pick') delete main.dataset.pickn;

  switch (host.phase) {
    case 'pick':
      runHostDraw(main, host.pick, '<div class="stfoot"><button data-h="pick">Draw again</button>'
        + `<button class="big" data-h="close">${host.demo ? 'Close demo' : 'Finish'}</button></div>`);
      return;

    case 'slide':
      main.innerHTML = slideHtml(item)
        + `<div class="stfoot"><button class="big" data-h="next">${isLast ? 'Final results' : 'Next'}</button></div>`;
      return;

    case 'lobby': {
      const joinLink = host.demo ? PAGE_URL : joinUrl(host.code);
      const chips = Object.values(host.players)
        .map((p) => `<span class="chip">${avatarSvg(p.av, 'av xs')}${escapeHtml(p.name)}</span>`).join('');
      main.innerHTML = '<div class="lobby">'
        + '<div class="joinbox"><div><p>Scan to join, or open this page and enter the code</p>'
        + `<div class="bigcode">${escapeHtml(host.code)}</div></div>${qrCodeHtml(joinLink)}</div>`
        + (host.demo ? '<p>Demo game: the players below are simulated</p>' : '')
        + `<p>${playerCount ? `${playerCount} player${playerCount > 1 ? 's' : ''} in` : 'Waiting for players…'}</p>`
        + `<div class="chips">${chips}</div></div>`
        + '<div class="stfoot"><button class="big" data-h="start">Start quiz</button></div>';
      return;
    }

    case 'question': {
      const question = publicQuestion(item);
      main.innerHTML = `<div class="qhead"><span>${heading}</span><span id="hCount"></span><span class="timer" id="hTimer">${item.time}</span></div>`
        + `<h2 class="qtitle">${escapeHtml(item.text)}</h2>`
        + songAreaHtml(item)
        + (question.multi ? '<p class="hint">Pick all the right answers</p>' : '')
        + tilesHtml(question)
        + '<div class="stfoot">'
        + (item.media ? '<button data-h="song" id="hSong">Stop song</button>' : '')
        + '<button data-h="reveal">Show answer now</button></div>';
      updateAnswerCount();
      updateTimer();
      return;
    }

    case 'reveal': {
      const question = publicQuestion(item);
      const rule = scoringRuleText(question, true);
      main.innerHTML = `<div class="qhead"><span>${heading}</span><span>${answeredNow().length} of ${playerCount} answered</span></div>`
        + `<h2 class="qtitle">${escapeHtml(item.text)}</h2>`
        + songAreaHtml(item)
        + tilesHtml(question, { counts: host.counts, correct: host.correct })
        + (rule ? `<p class="hint">${rule}</p>` : '')
        + '<div class="stfoot">'
        + (item.media ? '<button data-h="song" id="hSong">Play song</button>' : '')
        + '<button class="big" data-h="board">Show scores</button></div>';
      return;
    }

    case 'board':
      main.innerHTML = `<div class="board"><h2>Scoreboard</h2>${scoreboardHtml(host.scores)}</div>`
        + `<div class="stfoot"><button class="big" data-h="next">${isLast ? 'Final results' : 'Next'}</button></div>`;
      return;

    default: { // 'end'
      const anyScores = Object.keys(host.scores).length > 0;
      main.innerHTML = '<div class="board"><h2>Final results</h2></div>'
        + podiumHtml(host.scores)
        + `<div class="board">${scoreboardHtml(host.scores)}</div>`
        + '<div class="stfoot">'
        + (anyScores ? '<button class="big" data-h="pick">Who hosts next?</button>' : '')
        + `<button ${anyScores ? '' : 'class="big"'} data-h="close">${host.demo ? 'Close demo' : 'Back to quizzes'}</button></div>`;
    }
  }
}

// ---------- Song on the big screen ----------

/**
 * Keeps the question's song playing across redraws. The <video> element is
 * created once per question and moved into each new render's slot; moving
 * it within the same moment doesn't stop it. It starts by itself when the
 * question appears. In the player demo the host is hidden, so it stays silent.
 */
function updateSong() {
  const media = normalizeMedia(host.quiz.questions[host.qi]?.media);
  const slot = $('#hMain .mslot');

  if (!slot || !media || host.pdemo) {
    if (host.song) {
      host.song.pause();
      host.song.remove();
      host.song = null;
    }
    return;
  }

  if (!host.song || host.song.dataset.qi !== String(host.qi)) {
    host.song?.pause();
    host.song?.remove();
    host.song = createSongElement(assetUrl(media.id), media.video);
    host.song.dataset.qi = host.qi;
    host.song.onplay = updateSongButton;
    host.song.onpause = updateSongButton;
  }
  slot.append(host.song);

  if (host.phase === 'question' && !host.song.dataset.started) {
    host.song.dataset.started = '1';
    // If the browser blocks sound, the button below still starts it
    playClip(host.song, media).catch(updateSongButton);
  }
  updateSongButton();
}

function updateSongButton() {
  const playing = !!(host?.song && !host.song.paused);
  const button = $('#hSong');
  if (button) button.textContent = playing ? 'Stop song' : 'Play song';
  $('#hNote')?.classList.toggle('on', playing);
}

function toggleSong() {
  if (!host.song) return;
  if (host.song.paused) {
    playClip(host.song, normalizeMedia(host.quiz.questions[host.qi].media)).catch(updateSongButton);
  } else {
    host.song.pause();
  }
}

// ---------- Buttons ----------

export function initHost() {
  $('#hMain').addEventListener('click', (event) => {
    const action = event.target.closest('[data-h]')?.dataset.h;
    if (!action || !host) return;
    if (action === 'start' || action === 'next') nextItem();
    if (action === 'reveal') reveal();
    if (action === 'song') toggleSong();
    if (action === 'pick') drawNextHost();
    if (action === 'board') showScores();
    if (action === 'close') {
      stopHost();
      showView('home');
    }
  });

  // End game asks once more before ending it for everyone
  $('#hEnd').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    if (!host) return;
    if (!button.dataset.sure) {
      button.dataset.sure = '1';
      button.textContent = 'End for everyone?';
      setTimeout(() => {
        delete button.dataset.sure;
        button.textContent = 'End game';
      }, 4000);
      return;
    }
    delete button.dataset.sure;
    button.textContent = 'End game';
    (host.timers || []).forEach(clearTimeout);
    host.phase = 'end';
    await saveGame();
    renderHost();
  });
}
