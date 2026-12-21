// Shared app state and switching between the four screens.

import { $ } from './util.js';

/**
 * Connections to the Claude artifact platform, filled in by main.js at start.
 * Any of them can stay null, for example when the viewer is not signed in.
 */
export const platform = {
  db: null,       // shared database (quizzes, games, players)
  user: null,     // who is viewing
  assets: null,   // file uploads; only Editors get this
  room: null,     // instant messages between people who have the page open
  uid: null,      // the viewer's user id
  canHost: false, // Editors can host and edit quizzes
  canWrite: null, // Contributors and up can write their own player record
};

/**
 * What the viewer is doing on this page. Kept across a page update
 * (see the hot-reload snapshot in main.js).
 */
export const ui = {
  view: 'home',   // 'home' | 'edit' | 'host' | 'play'
  draft: null,    // quiz being edited
  dirty: false,   // the draft has unsaved changes
  joinCode: '',
  joinName: '',
};

const VIEW_ELEMENTS = {
  home: 'vHome',
  edit: 'vEdit',
  host: 'vHost',
  play: 'vPlay',
};

/** Shows one screen and hides the others. */
export function showView(view) {
  ui.view = view;
  for (const [name, id] of Object.entries(VIEW_ELEMENTS)) {
    $('#' + id).classList.toggle('hide', name !== view);
  }
  scrollTo(0, 0);
}
