// Starts the app: connects to the Claude artifact platform, wires up every
// screen, and offers to continue a game after a reload.

import { initAvatarMaker } from './avatars.js';
import { initEditor, openEditor } from './editor.js';
import { initHome, setQuizzes } from './home.js';
import { host, hostQuiz, initHost, setPlayers } from './host.js';
import { initPlayer, joinGame, player, setGame } from './player.js';
import { platform, ui } from './state.js';
import { $ } from './util.js';

const RESUME_WINDOW_MS = 3 * 60 * 60 * 1000; // offer to continue games from the last 3 hours

// ---------- Platform connection ----------

/**
 * Connects to the platform features this page declares: the shared database,
 * the viewer's identity, file uploads and the room for instant nudges.
 * Each one can be missing (for example when not signed in); the page then
 * explains what the viewer can't do.
 */
async function connect() {
  const names = ['db', 'user', 'assets', 'room'];
  const features = await Promise.all(names.map((name) => window.claude?.use?.(name).catch(() => null) ?? null));
  [platform.db, platform.user, platform.assets, platform.room] = features;

  const { db, user, room } = platform;
  platform.uid = (await user?.id?.()) ?? null;
  platform.canHost = !!(await user?.canEdit?.());
  platform.canWrite = (await user?.can?.('data.write')) ?? null;

  const note = $('#roleNote');
  if (!db) {
    note.textContent = window.claude?.standalone
      ? 'Cannot reach the quiz server. Check that it is running, then reload.'
      : 'Sign in to claude.ai to join or host a quiz.';
  } else if (platform.canWrite === false && !platform.canHost) {
    note.textContent = 'You can view this page but not join games. Ask the quiz owner to share it with you as Contributor.';
  }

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
  if (user?.renderLogin) showHostLogin();
}

// ---------- Host sign-in (self-hosted version only) ----------

/**
 * On claude.ai, Editors can host and nobody signs in here. When self-hosted,
 * the platform brings its own sign-in: user.renderLogin(slot, onStatus) draws
 * the sign-in button and reloads the page once the host is signed in, so
 * every part of the app starts again with the new access.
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

/**
 * Runs once the page is ready. `saved` is what the page kept from before a
 * page update (see the snapshot below), so an open editor and half-typed
 * join form survive it. The key names are kept as they were.
 */
function start(saved) {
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

  if (saved?.jCode) $('#jCode').value = ui.joinCode = saved.jCode;
  if (saved?.jName) $('#jName').value = ui.joinName = saved.jName;
  if (saved?.view === 'edit' && saved.draft) {
    openEditor(saved.draft);
    ui.dirty = !!saved.dirty;
  }

  addEventListener('hashchange', readJoinCodeFromLink);
  readJoinCodeFromLink();
  connect();
}

const hot = window.claude?.hot;
hot?.snapshot?.(() => ({
  view: ui.view,
  draft: ui.view === 'edit' ? ui.draft : null,
  dirty: ui.dirty,
  jCode: ui.joinCode,
  jName: ui.joinName,
}));

if (hot?.ready) hot.ready(start);
else start(hot?.data ?? {});
