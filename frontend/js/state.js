// Shared app state and switching between the four screens.

import { $ } from './util.js';

/**
 * The connection to the quiz server (see api.js), filled in by main.js at start.
 * Everything stays null if the server cannot be reached.
 */
export const platform = {
  db: null,       // documents on the server (quizzes, games, players)
  user: null,     // who is viewing
  assets: null,   // file uploads; only signed-in hosts get this
  room: null,     // instant nudges between the host and the players of a game
  uid: null,      // the viewer's id
  canHost: false, // signed-in hosts can make and host quizzes
};

/** What the viewer is doing on this page. */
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
