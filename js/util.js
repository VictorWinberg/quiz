// Small helpers used across the app.

/** Shorthand for document.querySelector. */
export const $ = (selector) => document.querySelector(selector);

/**
 * Makes text safe to put inside an HTML string.
 * Use this for anything that comes from a person or the database
 * (quiz text, names, ids), since the app builds most screens as HTML strings.
 */
export function escapeHtml(value) {
  const replacements = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, (char) => replacements[char]);
}

/** A short random id, for example for a new quiz. */
export const randomId = () => Math.random().toString(36).slice(2, 10);

/** A random number between min and max, as a string with one decimal (for inline CSS). */
export const randomBetween = (min, max) => (min + Math.random() * (max - min)).toFixed(1);

export const pickRandom = (list) => list[Math.floor(Math.random() * list.length)];

/** Builds `count` HTML snippets with `makeOne` and joins them. */
export const repeatHtml = (count, makeOne) => Array.from({ length: count }, makeOne).join('');

/**
 * Pictures and songs are either files shipped with the app (paths starting
 * with "img/") or files uploaded to the artifact's asset store (an asset id).
 */
export const assetUrl = (id) => (/^img\//.test(id) ? id : '/_blob/' + id);

/**
 * The page's public address. Join links and QR codes point here.
 * The self-hosted server sets QUIZ_PAGE_URL to its own address; on claude.ai
 * it is the artifact's link.
 */
export const PAGE_URL = window.QUIZ_PAGE_URL || 'https://claude.ai/artifact/Jyzn8m7rn83Wad7EpaCRf5';

/** A link that opens the page with the game code already filled in. */
export const joinUrl = (code) => PAGE_URL + '#join-' + code;
