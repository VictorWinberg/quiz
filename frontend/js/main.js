// Starts the app: connects to the quiz server, wires up every
// screen, and offers to continue a game after a reload.

import { initAvatarMaker } from './avatars.js';
import { initEditor } from './editor.js';
import { initHome, setQuizzes } from './home.js';
import { host, hostQuiz, initHost, setPlayers } from './host.js';
import { initPlayer, joinGame, player, setGame } from './player.js';
import { connectToServer } from './api.js';
import { platform, ui } from './state.js';
import { $ } from './util.js';

const RESUME_WINDOW_MS = 3 * 60 * 60 * 1000; // offer to continue games from the last 3 hours

// ---------- Server connection ----------

/**
 * Connects to the quiz server: the database, who is viewing, file uploads
 * (hosts only) and the room for instant nudges.
 */
async function connect() {
  const server = await connectToServer().catch(() => null);
  if (!server) {
    $('#roleNote').textContent = 'Cannot reach the quiz server. Check your connection, then reload.';
    return;
  }
  Object.assign(platform, server);

  const { db, user, room } = platform;
  platform.uid = await user.id();
  platform.canHost = await user.canEdit();

  if (db && platform.canHost) watchQuizzes();

  // Room nudges: the host says "game changed", a player says "I answered".
  // Both sides then read the database straight away instead of waiting to poll.
  if (room) {
    room.on('g', (data) => {
      if (player && data?.code === player.code) {
        db.doc('games/' + player.code).get().then((s) => s.exists && setGame(s.data())).catch(() => {});
      }
    });
    room.on('a', (data) => {
      if (host && data?.code === host.code) {
        db.collection('players').where('game', '==', host.code).get().then((s) => setPlayers(s.docs)).catch(() => {});
      }
    });
  }

  if (db && platform.uid) offerToResume();
  showHostLogin();
}

// ---------- Host sign-in ----------

/**
 * Hosts sign in with Google. user.renderLogin(slot, onStatus) draws the button
 * and reloads the page once the host is signed in, so every part of the app
 * starts again with the new access.
 */
async function showHostLogin() {
  const { user } = platform;

  if (!platform.canHost) {
    const message = $('#hostLoginMsg');
    $('#hostLogin').classList.remove('hide');
    const info = await user
      .renderLogin($('#hostLoginSlot'), (text, isError) => {
        message.className = isError ? 'msg err' : 'msg';
        message.textContent = text;
      })
      .catch(() => null);
    if (info?.note) $('#hostLoginNote').textContent = info.note;
    return;
  }

  const profile = await user.profile?.().catch(() => null);
  if (profile?.email) $('#hostWho').textContent = 'Signed in as ' + profile.email;
  if (profile?.admin) $('#hostAdmin').classList.remove('hide');
  $('#hostOut').classList.remove('hide');
  $('#logoutBtn').addEventListener('click', async () => {
    await user.logout().catch(() => {});
    location.reload();
  });
}

function watchQuizzes() {
  $('#mine').classList.remove('hide');
  const list = $('#qzList');
  const slowNotice = setTimeout(() => {
    list.innerHTML = '<div class="empty">Quizzes cannot be reached yet.</div>';
  }, 10000);

  platform.db.collection('quizzes').onSnapshot(
    (snapshot) => {
      clearTimeout(slowNotice);
      const quizzes = snapshot.docs
        .map((doc) => ({ ...doc.data(), id: doc.id }))
        .sort((a, b) => (b.updated || 0) - (a.updated || 0));
      setQuizzes(quizzes);
    },
    () => {
      clearTimeout(slowNotice);
      list.innerHTML = '<div class="empty">Could not load quizzes.</div>';
    },
  );
}

// ---------- Continue a game after a reload ----------

let resumeAction = null;

const isRecent = (time) => Date.now() - (time || 0) < RESUME_WINDOW_MS;
const isOver = (game) => ['end', 'pick'].includes(game.phase);

function showResumeBanner(text, action) {
  $('#resumeTxt').textContent = text;
  resumeAction = action;
  $('#resume').classList.remove('hide');
}

async function offerToResume() {
  const { db, uid } = platform;

  // A game this viewer is hosting
  if (platform.canHost) {
    const snapshot = await db.collection('games').where('host', '==', uid).get().catch(() => null);
    const game = snapshot?.docs
      .map((doc) => doc.data())
      .filter((g) => !isOver(g) && isRecent(g.updated))
      .sort((a, b) => b.updated - a.updated)[0];
    if (game) {
      showResumeBanner(`You are hosting "${game.title}" (code ${game.code}).`, async () => {
        const quiz = await db.doc('quizzes/' + game.quizId).get().catch(() => null);
        if (!quiz?.exists) return;
        hostQuiz(quiz.data(), {
          code: game.code,
          qi: game.qi,
          phase: game.phase,
          startAt: game.startAt,
          scores: structuredClone(game.scores || {}),
          results: structuredClone(game.results || {}),
          correct: game.correct,
          counts: game.counts,
        });
      });
      return;
    }
  }

  // A game this viewer is playing in
  const me = await db.doc('players/' + uid).get().catch(() => null);
  const myGameCode = me?.exists ? me.data().game : null;
  if (!/^\d{6}$/.test(myGameCode || '')) return;

  const game = await db.doc('games/' + myGameCode).get().catch(() => null);
  if (game?.exists && !isOver(game.data()) && isRecent(game.data().updated)) {
    showResumeBanner(`You are in game ${myGameCode} as ${me.data().name}.`, () => joinGame(myGameCode, me.data().name, true));
  }
}

// ---------- Start ----------

/** A link like ...#join-123456 fills in the game code (used by the QR code). */
function readJoinCodeFromLink() {
  const match = location.hash.match(/^#join-(\d{6})$/);
  if (!match) return;
  $('#jCode').value = ui.joinCode = match[1];
  if (ui.view === 'home') $('#jName').focus();
}

/** Runs once, when the page has loaded. */
function start() {
  initAvatarMaker();
  initHome();
  initEditor();
  initHost();
  initPlayer();

  $('#resumeGo').addEventListener('click', () => {
    $('#resume').classList.add('hide');
    resumeAction?.();
  });
  $('#resumeNo').addEventListener('click', () => $('#resume').classList.add('hide'));

  addEventListener('hashchange', readJoinCodeFromLink);
  readJoinCodeFromLink();
  connect();
}

start();
