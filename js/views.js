// Pieces of screen shared by the host's big screen and the players' phones.
// Each function returns an HTML string; callers put it into the page.

/* global qrcode */ // from the qrcode-generator library loaded in index.html

import { avatarSvg } from './avatars.js';
import { assetUrl, escapeHtml } from './util.js';

// ---------- Answer shapes and colours ----------

// Every answer has a shape as well as a colour, so it can be told apart
// without colour: triangle, diamond, circle, square, star, hexagon, pentagon, cross.
const SHAPE_PATHS = [
  'M12 3L22 20H2Z',
  'M12 2L22 12L12 22L2 12Z',
  'M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0Z',
  'M3 3H21V21H3Z',
  'M12 2l2.9 6.6 7.1.6-5.4 4.7 1.6 7-6.2-3.7-6.2 3.7 1.6-7L2 9.2l7.1-.6Z',
  'M7 3h10l5 9-5 9H7l-5-9Z',
  'M12 2l10 7.5-3.8 12.5H5.8L2 9.5Z',
  'M9 2h6v7h7v6h-7v7H9v-7H2V9h7Z',
];

export const shapeSvg = (index) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${SHAPE_PATHS[index % 8]}" fill="currentColor"/></svg>`;

/** Inline style giving answer `index` its theme colour (4 colours, repeating). */
export const tileStyle = (index) => `--c:var(--t${index % 4});--k:var(--k${index % 4})`;

// ---------- Questions ----------

/**
 * The answer tiles.
 *   counts     how many players picked each answer (answer screen)
 *   correct    indexes of right answers (answer screen)
 *   picks      what this player has picked so far
 *   clickable  render buttons the player can tap
 */
export function tilesHtml(question, { counts, correct, picks, clickable } = {}) {
  const maxCount = counts ? Math.max(1, ...counts) : 1;

  const tiles = question.options.map((option, i) => {
    const text = typeof option === 'string' ? option : option.text;
    const isRight = correct?.includes(i);
    const classes = [
      'tile',
      correct && !isRight ? 'dim' : '',
      correct && isRight ? 'right' : '',
      picks?.includes(i) ? 'sel' : '',
    ].join(' ');

    let inner = `${shapeSvg(i)}<span>${escapeHtml(text)}</span>`;
    if (counts) {
      inner += `<span class="cnt">${counts[i]}</span><span class="bar" style="width:${counts[i] / maxCount * 100}%"></span>`;
    }

    if (clickable) {
      return `<button class="${classes}" style="${tileStyle(i)}" data-pick="${i}" aria-pressed="${picks?.includes(i) ? 'true' : 'false'}">${inner}</button>`;
    }
    return `<div class="${classes}" style="${tileStyle(i)}">${inner}</div>`;
  });

  return `<div class="tiles">${tiles.join('')}</div>`;
}

export const pictureHtml = (item) =>
  item.img ? `<div class="qpic"><img src="${escapeHtml(assetUrl(item.img))}" alt="Question picture"></div>` : '';

export function slideHtml(slide) {
  return '<div class="slide">'
    + (slide.text ? `<h2>${escapeHtml(slide.text)}</h2>` : '')
    + pictureHtml(slide)
    + (slide.body ? `<div class="body">${escapeHtml(slide.body)}</div>` : '')
    + '</div>';
}

/**
 * Explains on the answer screen how a question with several right answers
 * was scored. Returns '' for questions with one right answer.
 */
export function scoringRuleText(question, forHost) {
  if (question?.mode === 'all') {
    return forHost
      ? 'Players needed all the right answers for full points. Picking only some gave partial points.'
      : 'You needed all the right answers for full points. Picking only some gave partial points.';
  }
  if (question?.mode === 'one' && (question.nOk || 0) > 1) {
    return 'Any one of the right answers counted for full points.';
  }
  return '';
}

// ---------- Scores ----------

const sortedScores = (scores) => Object.entries(scores).sort((a, b) => b[1].score - a[1].score);

/**
 * Scoreboard rows with a bar per player. The bar is scaled to the leader's
 * score; the last question's points show as a lighter piece at the end.
 * Pass `myId` on a phone to show every row and highlight the player's own.
 */
export function scoreboardHtml(scores, myId) {
  const rows = sortedScores(scores);
  if (!rows.length) return '<p class="hint">Nobody has scored yet.</p>';

  const topScore = Math.max(1, ...rows.map(([, s]) => +s.score || 0));
  const shown = myId ? rows : rows.slice(0, 8);

  return shown.map(([playerId, s], i) => {
    const total = +s.score || 0;
    const gained = Math.min(total, +s.last || 0);
    const earlierWidth = ((total - gained) / topScore * 100).toFixed(1);
    const gainedWidth = (gained / topScore * 100).toFixed(1);
    return `<div class="brow ${playerId === myId ? 'me' : ''}">`
      + `<span class="n">${i + 1}</span>`
      + avatarSvg(s.av, 'av sm')
      + `<span class="nm" title="${escapeHtml(s.name)}">${escapeHtml(s.name)}</span>`
      + `<span class="bar" role="img" aria-label="${total} points"><i style="width:${earlierWidth}%"></i><i style="width:${gainedWidth}%"></i></span>`
      + `<span class="up">${gained ? `+${gained}` : ''}</span>`
      + `<span>${total}</span>`
      + '</div>';
  }).join('');
}

// Podium places, shown left to right as 2nd, 1st, 3rd.
const PODIUM_ORDER = [1, 0, 2];
const PODIUM_STYLE = {
  0: { height: '200px', tile: 0 },
  1: { height: '150px', tile: 2 },
  2: { height: '110px', tile: 1 },
};

export function podiumHtml(scores) {
  const ranked = Object.values(scores).sort((a, b) => b.score - a.score);
  const places = PODIUM_ORDER.map((rank) => {
    const player = ranked[rank];
    if (!player) return '<div></div>';
    const { height, tile } = PODIUM_STYLE[rank];
    return '<div class="pod">'
      + avatarSvg(player.av, 'av pd')
      + `<b>${escapeHtml(player.name)}</b>`
      + `<span>${player.score} points</span>`
      + `<div class="blk" style="height:${height};background:var(--t${tile});color:var(--k${tile})">${rank + 1}</div>`
      + '</div>';
  });
  return `<div class="podium">${places.join('')}</div>`;
}

// ---------- Lobby ----------

export function qrCodeHtml(url) {
  try {
    const code = qrcode(0, 'M');
    code.addData(url);
    code.make();
    return `<div class="qr" role="img" aria-label="QR code to join">${code.createSvgTag(8, 2)}</div>`;
  } catch {
    return ''; // library not loaded: the code on screen is enough
  }
}

// ---------- Who hosts next ----------

/**
 * Runs the "who hosts the next quiz" draw in `container`: a reel spins
 * through the candidates and slows down on the winner, then a confetti
 * party shows. Host and players run it from the same data, so everyone
 * sees the same winner.
 *   draw     { c: candidates [{ id, name, av }], win: index, n: draw number }
 *   footer   HTML for the buttons under the party
 *   myId     the player's id, to say "You host the next quiz!"
 */
export function runHostDraw(container, draw, footer, myId) {
  const candidates = (Array.isArray(draw?.c) ? draw.c : []).slice(0, 10);
  if (!candidates.length) return;

  // Screens redraw often; only start a new spin for a new draw.
  const drawId = String(draw.n);
  if (container.dataset.pickn === drawId) return;
  container.dataset.pickn = drawId;

  const winnerIndex = Math.min(candidates.length - 1, Math.max(0, Math.floor(+draw.win) || 0));
  const stillThisDraw = () => container.dataset.pickn === drawId;

  const showParty = () => {
    if (!stillThisDraw()) return;
    const winner = candidates[winnerIndex];
    const isMe = myId && winner.id === myId;
    const confetti = Array.from({ length: 80 }, (_, i) => {
      const color = i % 5 === 4 ? 'var(--sacc)' : `var(--t${i % 4})`;
      return `<i style="left:${(Math.random() * 100).toFixed(1)}%;background:${color};--dx:${(Math.random() * 160 - 80).toFixed(0)}px;`
        + `--r:${(360 + Math.random() * 720).toFixed(0)}deg;animation-duration:${(2.6 + Math.random() * 3).toFixed(1)}s;animation-delay:-${(Math.random() * 5).toFixed(1)}s"></i>`;
    }).join('');
    container.innerHTML = `<div class="confetti">${confetti}</div>`
      + '<div class="party">'
      + avatarSvg(winner.av, 'av party')
      + `<h2>${isMe ? 'You host the next quiz!' : `${escapeHtml(winner.name)} hosts the next quiz!`}</h2>`
      + `<p>${isMe ? 'Congratulations! Time to start writing questions.' : 'Congratulations! Give them a big round of applause.'}</p>`
      + '</div>'
      + footer;
  };

  container.innerHTML = '<div class="pick"><h2 class="qtitle">Who hosts the next quiz?</h2>'
    + `<p class="hint">Drawn at random from the top ${candidates.length}</p><div class="reelcard"></div></div>`;

  const card = container.querySelector('.reelcard');
  const showCandidate = (i) => {
    const person = candidates[((i % candidates.length) + candidates.length) % candidates.length];
    card.innerHTML = avatarSvg(person.av, 'av big') + `<b>${escapeHtml(person.name)}</b>`;
  };

  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    showCandidate(winnerIndex);
    setTimeout(showParty, 1200);
    return;
  }

  // Step through enough names to spin a few rounds, ending on the winner,
  // with each step a little slower than the last.
  const steps = Math.max(22, candidates.length * 3);
  const firstIndex = winnerIndex - (steps - 1);
  let step = 0;
  const tick = () => {
    if (!stillThisDraw()) return;
    showCandidate(firstIndex + step);
    step++;
    if (step < steps) setTimeout(tick, 55 + 420 * (step / steps) ** 3);
    else setTimeout(showParty, 900);
  };
  tick();
}
