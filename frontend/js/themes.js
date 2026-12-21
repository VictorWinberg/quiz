// Quiz themes: colour presets, background effects, and applying a theme to a screen.
//
// A theme as stored on a quiz:
//   { name, bg, acc, ink, tiles: [4 colours], fx }
//   name   preset key, or 'custom' once a colour has been changed
//   bg     stage background         acc    accent (timer, buttons)
//   ink    dark text colour to use where dark text reads better than white
//   tiles  the four answer tile colours (answers 5 to 8 reuse them)
//   fx     background effect key from EFFECTS, or 'none'

import { isHexColor, readableInk } from './colors.js';
import { pickRandom, randomBetween, repeatHtml } from './util.js';

// ---------- Background effects ----------

const HEART_SVG = '<svg viewBox="0 0 24 24"><path d="M12 21C5 15.5 2 12.5 2 8.5A4.5 4.5 0 0 1 12 6a4.5 4.5 0 0 1 10 2.5c0 4-3 7-10 12.5z" fill="currentColor"/></svg>';
const LEAF_SVG = '<svg viewBox="0 0 24 24"><path d="M12 2C6 6 4 12 6 18c2 2 4 3 6 4 2-1 4-2 6-4 2-6 0-12-6-16z" fill="currentColor"/><path d="M12 5v17" stroke="rgba(0,0,0,.25)" stroke-width="1.2"/></svg>';
const STAR_SVG = '<svg viewBox="0 0 24 24"><path d="M12 0C13 8 16 11 24 12C16 13 13 16 12 24C11 16 8 13 0 12C8 11 11 8 12 0Z" fill="currentColor"/></svg>';

/**
 * Each effect builds a set of particles (<i> elements). Their look and
 * animation live in css/effects.css; here we only randomise position,
 * size, speed and drift so the particles don't move in step.
 * A negative animation-delay starts each particle part-way through its path.
 */
export const EFFECTS = {
  snow: {
    label: 'Snow',
    particles: () => repeatHtml(44, () => {
      const size = randomBetween(3, 9);
      return `<i style="left:${randomBetween(0, 100)}%;width:${size}px;height:${size}px;--dx:${randomBetween(-40, 40)}px;animation-duration:${randomBetween(7, 16)}s;animation-delay:-${randomBetween(0, 16)}s"></i>`;
    }),
  },
  confetti: {
    label: 'Confetti',
    particles: (theme) => repeatHtml(50, () =>
      `<i class="cf" style="left:${randomBetween(0, 100)}%;width:${randomBetween(5, 9)}px;height:${randomBetween(9, 14)}px;background:${pickRandom(theme.tiles)};--dx:${randomBetween(-60, 60)}px;--r:${randomBetween(360, 1080)}deg;animation-duration:${randomBetween(5, 10)}s;animation-delay:-${randomBetween(0, 10)}s"></i>`),
  },
  hearts: {
    label: 'Hearts',
    particles: () => repeatHtml(22, () => {
      const size = randomBetween(12, 26);
      const color = pickRandom(['#FF5C8A', '#FF8FAB', '#E0245E', '#FFD1DC']);
      return `<i class="up" style="left:${randomBetween(0, 100)}%;width:${size}px;height:${size}px;color:${color};--dx:${randomBetween(-50, 50)}px;animation-duration:${randomBetween(8, 15)}s;animation-delay:-${randomBetween(0, 15)}s">${HEART_SVG}</i>`;
    }),
  },
  leaves: {
    label: 'Autumn leaves',
    particles: () => repeatHtml(22, () => {
      const size = randomBetween(14, 26);
      const color = pickRandom(['#D9541E', '#F28C28', '#F2C14E', '#B5462E', '#8B5A2B']);
      return `<i class="lf" style="left:${randomBetween(0, 100)}%;width:${size}px;height:${size}px;color:${color};--dx:${randomBetween(-70, 70)}px;animation-duration:${randomBetween(10, 18)}s;animation-delay:-${randomBetween(0, 18)}s">${LEAF_SVG}</i>`;
    }),
  },
  bubbles: {
    label: 'Bubbles',
    particles: () => repeatHtml(26, () => {
      const size = randomBetween(10, 36);
      return `<i class="bb" style="left:${randomBetween(0, 100)}%;width:${size}px;height:${size}px;--dx:${randomBetween(-30, 30)}px;animation-duration:${randomBetween(9, 18)}s;animation-delay:-${randomBetween(0, 18)}s"></i>`;
    }),
  },
  stars: {
    label: 'Twinkling stars',
    particles: (theme) => repeatHtml(40, () => {
      const size = randomBetween(6, 16);
      const color = pickRandom(['#FFFFFF', '#FFF1B8', theme.acc]);
      return `<i class="st" style="left:${randomBetween(0, 100)}%;top:${randomBetween(0, 100)}%;width:${size}px;height:${size}px;color:${color};animation-duration:${randomBetween(2, 5)}s;animation-delay:-${randomBetween(0, 5)}s">${STAR_SVG}</i>`;
    }),
  },
};

// ---------- Presets ----------

// PinMeTo is the brand theme. Use it for anything customers see;
// the others break the brand palette on purpose.
export const THEMES = {
  pinmeto:   { label: 'PinMeTo',   bg: '#000050', acc: '#FF8854', tiles: ['#FF8854', '#3399FF', '#BBD9FA', '#FFFFFF'], ink: '#000050', fx: 'none' },
  christmas: { label: 'Christmas', bg: '#0E3B2C', acc: '#D7263D', tiles: ['#D7263D', '#F2C14E', '#FFFFFF', '#5FAD56'], ink: '#14140F', fx: 'snow' },
  winter:    { label: 'Winter',    bg: '#10264A', acc: '#8FD3FF', tiles: ['#8FD3FF', '#FFFFFF', '#B9C7FF', '#5B8DEF'], ink: '#0B1A33', fx: 'snow' },
  halloween: { label: 'Halloween', bg: '#1A1024', acc: '#FF7A1A', tiles: ['#FF7A1A', '#9B5DE5', '#C6F432', '#FFFFFF'], ink: '#1A1024', fx: 'leaves' },
  summer:    { label: 'Summer',    bg: '#0D5C91', acc: '#FFD23F', tiles: ['#FFD23F', '#FF8FAB', '#7BD389', '#FFFFFF'], ink: '#10202E', fx: 'bubbles' },
  party:     { label: 'Party',     bg: '#2B0A3D', acc: '#FF3CAC', tiles: ['#FF3CAC', '#2BD2FF', '#FAFF00', '#FFFFFF'], ink: '#1C0828', fx: 'confetti' },
};

/** A fresh copy of a preset, ready to store on a quiz. */
export function presetTheme(name) {
  const { label, ...theme } = THEMES[name];
  return { ...theme, tiles: [...theme.tiles], name };
}

/**
 * Returns a complete, valid theme from whatever is stored.
 * Themes come from the database, so every value is checked and
 * anything missing or malformed falls back to the preset.
 */
export function normalizeTheme(stored) {
  const base = THEMES[stored?.name] || THEMES.pinmeto;
  const theme = {
    name: THEMES[stored?.name] || stored?.name === 'custom' ? stored.name : 'pinmeto',
  };
  for (const key of ['bg', 'acc', 'ink']) {
    theme[key] = isHexColor(stored?.[key]) ? stored[key] : base[key];
  }
  theme.tiles = [0, 1, 2, 3].map((i) => (isHexColor(stored?.tiles?.[i]) ? stored.tiles[i] : base.tiles[i]));
  const fx = stored?.fx;
  theme.fx = fx === 'none' || Object.hasOwn(EFFECTS, fx ?? '') ? fx : base.fx;
  return theme;
}

/**
 * Sets a theme's colours on an element (a game screen or the preview)
 * as CSS variables, and adds its background effect.
 */
export function applyTheme(element, storedTheme) {
  const theme = normalizeTheme(storedTheme);

  const variables = {
    '--sbg': theme.bg,
    '--sink': readableInk(theme.bg, theme.ink),
    '--sacc': theme.acc,
    '--sacck': readableInk(theme.acc, theme.ink),
  };
  theme.tiles.forEach((color, i) => {
    variables['--t' + i] = color;
    variables['--k' + i] = readableInk(color, theme.ink);
  });
  for (const [name, value] of Object.entries(variables)) {
    element.style.setProperty(name, value);
  }

  // Rebuild the effect layer only when the effect or colours changed,
  // so particles don't jump back to the start on every redraw.
  const effectKey = theme.fx + theme.tiles.join();
  let layer = element.querySelector(':scope > .fx');
  if (layer && layer.dataset.k === effectKey) return;
  layer?.remove();

  if (theme.fx !== 'none' && EFFECTS[theme.fx]) {
    layer = document.createElement('div');
    layer.className = 'fx';
    layer.dataset.k = effectKey;
    layer.innerHTML = EFFECTS[theme.fx].particles(theme);
    element.prepend(layer);
  }
}
