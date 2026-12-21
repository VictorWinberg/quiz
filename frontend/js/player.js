// Playing: joining a game and answering on a phone.
//
// The player reads the game record the host saves (games/<code>) and writes
// only their own record (players/<their id>): name, avatar and latest answer.
// Answer time is measured on the phone, from when the question appeared there,
// so a slow connection doesn't cost points.

import { avatarSvg, getMyAvatar } from './avatars.js';
import { createSongElement, ICONS, playClip } from './media.js';
import { platform, ui, showView } from './state.js';
import { applyTheme } from './themes.js';
import { $, assetUrl, escapeHtml } from './util.js';
import {
  pictureHtml, podiumHtml, runHostDraw, scoreboardHtml, scoringRuleText, slideHtml, tilesHtml,
} from './views.js';
import {
  addDemoPlayer, demoAnswer, demoNext, demoStartNow, host, hostQuiz, sendToDemoPlayer, stopHost,
} from './host.js';

/** The game this viewer is playing, or null. */
export let player = null;

const RESULT_LABELS = {
  full: 'Correct!',
  part: 'Partly right',
  none: 'Not this time',
  late: 'No answer',
};

// ---------- Joining ----------

/**
 * Joins a game with a 6-digit code.
 * `rejoining` is true when continuing after a reload: the player's saved
 * record is kept instead of being reset.
 */
export async function joinGame(code, name, rejoining) {
  const message = $('#jMsg');
  const showError = (text) => {
    message.textContent = text;
    message.className = 'msg err';
  };
  message.className = 'msg';

  if (!/^\d{6}$/.test(code)) return showError('The game code has 6 digits.');
  if (!name) {
    $('#jName').focus();
    return showError('Pick a nickname.');
  }
  const { db, uid } = platform;
  if (!db || !uid) return showError('Still connecting. Try again in a moment.');

  message.textContent = 'Joining…';
  const game = await db.doc('games/' + code).get().catch(() => null);
  if (!game?.exists) return showError('No game with that code.');
  if (['end', 'pick'].includes(game.data().phase)) return showError('That game has ended.');

  const me = { game: code, name: name.slice(0, 20), av: getMyAvatar(), joined: Date.now(), answer: null };
  if (!rejoining) {
    try {
      await db.doc('players/' + uid).set(me);
    } catch {
      return showError('You can see this quiz but cannot join it. Ask the quiz owner to share the page with you as Contributor.');
    }
  } else {
    const saved = await db.doc('players/' + uid).get().catch(() => null);
    if (saved?.exists) Object.assign(me, saved.data());
  }
  message.textContent = '';

  stopPlaying();
  player = { id: uid, code, me, game: game.data(), seen: {}, picks: [], sent: {} };
  if (me.answer) player.sent[me.answer.qi] = me.answer;

  $('#pName').innerHTML = avatarSvg(me.av, 'av xs') + escapeHtml(me.name);
  showView('play');

  // Follow the game, with polling as a backup
  player.unsubscribe = db.doc('games/' + code).onSnapshot((snapshot) => {
    if (snapshot.exists) setGame(snapshot.data());
  }, () => {});
  player.poll = setInterval(async () => {
    const snapshot = await db.doc('games/' + code).get().catch(() => null);
    if (snapshot?.exists) setGame(snapshot.data());
  }, 4000);
  player.tick = setInterval(updateTimer, 250);
  setGame(game.data(), true);
}

/** Starts the player demo: a hidden demo host runs the game for this phone. */
export async function startPlayerDemo(quiz, name) {
  stopPlaying();
  await hostQuiz(quiz, null, true, true);
  const avatar = getMyAvatar();
  addDemoPlayer(name, avatar);
  player = { demo: true, id: 'me', code: host.code, me: { name, av: avatar }, game: null, seen: {}, picks: [], sent: {} };
  player.tick = setInterval(updateTimer, 250);
  $('#pName').innerHTML = avatarSvg(avatar, 'av xs') + escapeHtml(name) + ' <b>Demo</b>';
  showView('play');
  sendToDemoPlayer();
}

export function stopPlaying() {
  if (!player) return;
  if (player.song) {
    player.song.pause();
    player.song.remove();
  }
  player.unsubscribe?.();
  clearInterval(player.poll);
  clearInterval(player.tick);
  player = null;
}

// ---------- Following the game ----------

/**
 * Receives the latest game record. Older records are ignored, since the
 * live update and polling can arrive out of order.
 */
export function setGame(game, force) {
  if (!player) return;
  const previous = player.game;
  if (!force && previous && previous.updated > game.updated) return;
  const changed = force || !previous || previous.phase !== game.phase || previous.qi !== game.qi || previous.updated !== game.updated;
  player.game = game;

  const themeKey = JSON.stringify(game.theme || null);
  if (themeKey !== player.themeKey) {
    player.themeKey = themeKey;
    applyTheme($('#vPlay'), game.theme);
  }

  // Start this phone's clock the first time it sees the question
  if (game.phase === 'question' && player.seen[game.qi] == null) {
    player.seen[game.qi] = Date.now();
    player.picks = [];
  }
  if (changed) renderPlayer();
}

function secondsLeft() {
  const game = player.game;
  if (!game?.q) return 0;
  return Math.max(0, Math.ceil((player.seen[game.qi] + game.q.time * 1000 - Date.now()) / 1000));
}

function updateTimer() {
  if (!player || player.game?.phase !== 'question' || player.sent[player.game.qi]) return;
  const left = secondsLeft();
  const timer = $('#pTimer');
  if (timer) {
    timer.textContent = left;
    timer.classList.toggle('low', left <= 5);
  }
  if (left <= 0 && !player.timeUp) {
    player.timeUp = true;
    renderPlayer();
  }
}

// ---------- Drawing the phone screen ----------

/** The opt-in Play song button, during the question and on the answer screen. */
const songButtonHtml = (game) => (game.q?.media && ['question', 'reveal'].includes(game.phase)
  ? `<div class="psong"><button class="songbtn" id="pSong">${ICONS.play}<span>Play song</span></button><span class="mslot"></span></div>`
  : '');

function renderPlayer() {
  renderPlayerScreen();
  if (player) updateSong();
}

function renderPlayerScreen() {
  const game = player.game;
  const main = $('#pMain');
  const myScore = game.scores?.[player.id];
  const demoNextButton = player.demo ? '<button class="big" id="pNext">Next</button>' : '';

  $('#pScore').textContent = myScore ? `${myScore.score} points` : '';
  player.timeUp = game.phase === 'question' && secondsLeft() <= 0;
  if (game.phase !== 'pick') delete main.dataset.pickn;

  switch (game.phase) {
    case 'pick':
      runHostDraw(main, game.pick, '<div class="submitrow"><button class="big" id="pHome">Done</button></div>', player.id);
      return;

    case 'slide':
      main.innerHTML = slideHtml(game.q || {}) + (player.demo ? `<div class="submitrow">${demoNextButton}</div>` : '');
      return;

    case 'lobby': {
      const roster = game.roster
        ? `<div class="chips">${game.roster.map((p) => `<span class="chip">${avatarSvg(p.av, 'av xs')}${escapeHtml(p.name)}</span>`).join('')}</div>`
        : '';
      main.innerHTML = `<div class="result">${avatarSvg(player.me.av, 'av big')}<div class="badge wait">You're in!</div>`
        + `<p>${escapeHtml(game.title)}</p>`
        + `<p>${player.demo ? 'Simulated players are joining. The quiz starts by itself.' : 'Watch the host\'s screen. The first question is on its way.'}</p>`
        + roster
        + (player.demo ? '<button class="big" id="pStart">Start now</button>' : '')
        + '</div>';
      return;
    }

    case 'question': {
      if (player.sent[game.qi]) {
        main.innerHTML = `<div class="result"><div class="badge wait">Answer locked in</div><p>Waiting for the others…</p>${songButtonHtml(game)}</div>`;
        return;
      }
      if (player.timeUp) {
        main.innerHTML = `<div class="result"><div class="badge none">Time's up</div><p>Waiting for the answer…</p>${songButtonHtml(game)}</div>`;
        return;
      }
      const question = game.q;
      main.innerHTML = `<div class="qhead"><span>Question ${game.qn || game.qi + 1} of ${game.qt || game.total}</span><span class="timer" id="pTimer">${secondsLeft()}</span></div>`
        + `<h2 class="qtitle">${escapeHtml(question.text)}</h2>`
        + pictureHtml(question)
        + songButtonHtml(game)
        + (question.multi ? '<p class="hint">Pick all the right answers, then submit</p>' : '')
        + tilesHtml(question, { picks: player.picks, clickable: true })
        + (question.multi ? `<div class="submitrow"><button class="big" id="pSubmit" ${player.picks.length ? '' : 'disabled'}>Submit answer</button></div>` : '');
      return;
    }

    case 'reveal': {
      const result = game.results?.[player.id];
      const kind = result?.kind || 'late';
      const rightTexts = (game.correct || []).map((i) => game.q.options[i]);
      const rule = scoringRuleText(game.q);
      main.innerHTML = `<div class="result"><div class="badge ${kind === 'late' ? 'none' : kind}">${RESULT_LABELS[kind]}</div>`
        + (result ? `<div class="pts">+${result.pts} points</div><p>You are number ${result.rank} of ${result.of} with ${result.score} points</p>` : '')
        + `<p>Right answer${rightTexts.length > 1 ? 's' : ''}: ${rightTexts.map(escapeHtml).join(', ')}</p>`
        + (rule ? `<p><b>${rule}</b></p>` : '')
        + songButtonHtml(game)
        + demoNextButton
        + '</div>';
      return;
    }

    case 'board':
      main.innerHTML = `<div class="board"><h2>Scoreboard</h2>${scoreboardHtml(game.scores || {}, player.id)}</div>`
        + (player.demo ? `<div class="submitrow">${demoNextButton}</div>` : '');
      return;

    default: { // 'end'
      const ranked = Object.entries(game.scores || {}).sort((a, b) => b[1].score - a[1].score);
      const myPlace = ranked.findIndex(([id]) => id === player.id);
      main.innerHTML = '<div class="board"><h2>Final results</h2></div>'
        + podiumHtml(game.scores || {})
        + '<div class="result"><p>'
        + (myPlace >= 0 ? `You finished number ${myPlace + 1} of ${ranked.length} with ${ranked[myPlace][1].score} points.` : 'Thanks for playing.')
        + '</p><button class="big" id="pHome">Done</button></div>';
    }
  }
}

// ---------- Song on the phone ----------

/**
 * The phone's song stays silent until the player taps Play song, and plays
 * sound only. Like on the host, one <video> element per question is moved
 * into each new render so it keeps playing after the player answers.
 */
function updateSong() {
  const game = player.game;
  const media = game.q?.media;
  const slot = $('#pMain .mslot');

  if (!slot || !media?.id) {
    if (player.song) {
      player.song.pause();
      player.song.remove();
      player.song = null;
    }
    return;
  }

  if (!player.song || player.song.dataset.qi !== String(game.qi)) {
    player.song?.pause();
    player.song?.remove();
    player.song = createSongElement(assetUrl(String(media.id)), false);
    player.song.dataset.qi = game.qi;
    player.song.onplay = updateSongButton;
    player.song.onpause = updateSongButton;
  }
  slot.append(player.song);
  updateSongButton();
}

function updateSongButton() {
  const button = $('#pSong');
  if (!button) return;
  const playing = !!(player?.song && !player.song.paused);
  button.innerHTML = (playing ? ICONS.stop : ICONS.play) + `<span>${playing ? 'Stop song' : 'Play song'}</span>`;
}

// ---------- Answering ----------

async function sendAnswer() {
  const game = player.game;
  const answer = { qi: game.qi, picks: [...player.picks], ms: Date.now() - player.seen[game.qi] };
  player.sent[game.qi] = answer;
  renderPlayer();
  player.me = { ...player.me, answer };

  if (player.demo) {
    demoAnswer(answer);
    return;
  }

  try {
    await platform.db.doc('players/' + platform.uid).set(player.me);
    try {
      platform.room?.emit('a', { code: player.code }); // nudge the host to score sooner
    } catch {
      // The host also polls
    }
  } catch {
    delete player.sent[game.qi];
    renderPlayer();
    $('#pMain').insertAdjacentHTML('afterbegin', '<p class="hint">Your answer did not go through. Try again.</p>');
  }
}

function leaveDemo() {
  stopHost();
  stopPlaying();
  showView('home');
}

// ---------- Buttons ----------

export function initPlayer() {
  $('#joinForm').addEventListener('submit', (event) => {
    event.preventDefault();
    joinGame($('#jCode').value.trim(), $('#jName').value.trim());
  });

  $('#jCode').addEventListener('input', (event) => {
    event.target.value = event.target.value.replace(/\D/g, ''); // digits only
    ui.joinCode = event.target.value;
  });
  $('#jName').addEventListener('input', (event) => {
    ui.joinName = event.target.value;
  });

  $('#pMain').addEventListener('click', (event) => {
    if (!player) return;
    const game = player.game;
    const clicked = (selector) => event.target.closest(selector);

    if (clicked('#pHome')) {
      if (player.demo) stopHost();
      stopPlaying();
      showView('home');
      return;
    }
    if (clicked('#pStart')) return demoStartNow();
    if (clicked('#pNext')) return demoNext();
    if (clicked('#pSubmit')) return sendAnswer();
    if (clicked('#pSong')) {
      if (player.song) {
        if (player.song.paused) playClip(player.song, game.q.media).catch(() => {});
        else player.song.pause();
      }
      return;
    }

    const tile = clicked('[data-pick]');
    if (!tile || game.phase !== 'question' || player.sent[game.qi] || player.timeUp) return;
    const index = +tile.dataset.pick;

    // One-answer questions send straight away; pick-all questions wait for Submit
    if (!game.q.multi) {
      player.picks = [index];
      sendAnswer();
      return;
    }
    player.picks = player.picks.includes(index)
      ? player.picks.filter((i) => i !== index)
      : [...player.picks, index];
    tile.classList.toggle('sel');
    tile.setAttribute('aria-pressed', String(player.picks.includes(index)));
    $('#pSubmit').disabled = !player.picks.length;
  });

  $('#pLeave').addEventListener('click', async () => {
    if (player?.demo) return leaveDemo();
    if (player) {
      try {
        await platform.db.doc('players/' + platform.uid).set({ ...player.me, game: 'left' });
      } catch {
        // Leaving still works locally
      }
    }
    stopPlaying();
    showView('home');
  });
}

