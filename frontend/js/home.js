// The home page: demo buttons and the host's list of quizzes.

import { openEditor } from './editor.js';
import { hostQuiz } from './host.js';
import { startPlayerDemo } from './player.js';
import { blankQuestion, isSlide, questionCount } from './quiz.js';
import { SAMPLE_QUIZ } from './sample-quiz.js';
import { platform } from './state.js';
import { presetTheme } from './themes.js';
import { $, assetUrl, escapeHtml, randomId } from './util.js';
import { shapeSvg } from './views.js';

/** Quizzes from the database, newest first. Only Editors can see them. */
let quizzes = [];

export function setQuizzes(list) {
  quizzes = list;
  renderQuizList();
}

const findQuiz = (id) => quizzes.find((quiz) => quiz.id === id);

/** The quiz picked for the demos, falling back to the built-in sample. */
const demoQuiz = () => findQuiz($('#demoQuiz').value) || findQuiz('sample') || SAMPLE_QUIZ;

function quizCardHtml(quiz) {
  const items = quiz.questions || [];
  const slides = items.filter(isSlide).length;
  const summary = `${questionCount(items)} questions` + (slides ? `, ${slides} slide${slides > 1 ? 's' : ''}` : '');
  const thumbs = items.filter((item) => item.img).slice(0, 5)
    .map((item) => `<img src="${escapeHtml(assetUrl(item.img))}" alt="">`).join('');
  const id = escapeHtml(quiz.id);

  return '<div class="qz">'
    + `<div><h3>${escapeHtml(quiz.title || 'Untitled quiz')}</h3><div class="meta">${summary}</div></div>`
    + `<div class="thumbs">${thumbs}</div>`
    + '<div class="row">'
    + `<button data-host="${id}">Host</button>`
    + `<button class="ghost" data-demo="${id}">Demo</button>`
    + `<button class="quiet" data-edit="${id}">Edit</button>`
    + `<button class="quiet" data-del="${id}" aria-label="Delete quiz">Delete</button>`
    + '</div></div>';
}

/** Draws the quiz list and fills the demo quiz picker. */
export function renderQuizList() {
  const list = $('#qzList');
  const picker = $('#demoQuiz');
  const current = picker.value;
  const hasSample = quizzes.some((quiz) => quiz.id === 'sample');

  picker.innerHTML = (hasSample ? '' : '<option value="sample">Sample quiz</option>')
    + quizzes.map((quiz) => `<option value="${escapeHtml(quiz.id)}">${escapeHtml(quiz.title || 'Untitled quiz')}</option>`).join('');
  if ([...picker.options].some((option) => option.value === current)) picker.value = current;
  else if (hasSample) picker.value = 'sample';
  picker.classList.toggle('hide', !quizzes.length);

  list.innerHTML = quizzes.length
    ? quizzes.map(quizCardHtml).join('')
    : '<div class="empty">No quizzes yet. Make one with New quiz.</div>';
}

async function onQuizListClick(event) {
  const button = event.target.closest('button');
  if (!button) return;
  const { host, demo, edit, del } = button.dataset;

  if (host) hostQuiz(findQuiz(host));
  if (demo) hostQuiz(findQuiz(demo), null, true);
  if (edit) openEditor(structuredClone(findQuiz(edit)));
  if (del) confirmDelete(button, del);
}

/** Delete asks once more; the button resets after a few seconds. */
async function confirmDelete(button, quizId) {
  if (!button.dataset.sure) {
    button.dataset.sure = '1';
    button.textContent = 'Really delete?';
    setTimeout(() => {
      if (button.isConnected) {
        delete button.dataset.sure;
        button.textContent = 'Delete';
      }
    }, 4000);
    return;
  }
  button.disabled = true;
  try {
    await platform.db.doc('quizzes/' + quizId).delete(); // the list updates by itself
  } catch {
    button.textContent = 'Failed';
    button.disabled = false;
  }
}

export function initHome() {
  // Shapes on the illustration's answer cards
  document.querySelectorAll('.art .t').forEach((card, i) => {
    card.innerHTML = shapeSvg([0, 1, 2, 4][i]);
  });

  $('#qzList').addEventListener('click', onQuizListClick);

  $('#demoBtn').addEventListener('click', () => hostQuiz(demoQuiz(), null, true));

  $('#demoPlay').addEventListener('click', () => {
    const name = ($('#jName').value.trim() || 'You').slice(0, 20);
    startPlayerDemo(demoQuiz(), name);
  });

  $('#newQuiz').addEventListener('click', () => openEditor({
    id: 'qz' + randomId(),
    title: '',
    theme: presetTheme('pinmeto'),
    questions: [blankQuestion()],
  }));
}
