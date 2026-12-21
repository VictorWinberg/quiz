// The quiz editor: questions, slides, pictures, songs and the theme maker.
//
// The quiz being edited lives in ui.draft. Most changes update the draft
// directly as the person types; structural changes (adding, moving,
// deleting) redraw the list of cards. Nothing is saved until Save quiz.

import { CLIP_LENGTHS, formatTime, normalizeMedia, parseTime, playClip } from './media.js';
import {
  blankQuestion, blankSlide, isSlide, MAX_OPTIONS, MIN_OPTIONS, questionCount, questionNumber, rightAnswers,
} from './quiz.js';
import { platform, ui, showView } from './state.js';
import { applyTheme, EFFECTS, normalizeTheme, presetTheme, THEMES } from './themes.js';
import { $, assetUrl, escapeHtml } from './util.js';
import { shapeSvg, tileStyle } from './views.js';

const TIME_LIMITS = [5, 10, 15, 20, 30, 45, 60, 90, 120];
const MAX_SONG_BYTES = 32 * 1024 * 1024; // the artifact's upload limit

export function openEditor(quiz) {
  ui.draft = quiz;
  ui.dirty = false;
  $('#eTitle').value = quiz.title || '';
  $('#eMsg').textContent = '';
  showView('edit');
  renderThemeMaker();
  renderCards();
}

const setMessage = (text) => { $('#eMsg').textContent = text; };

// ---------- Theme maker ----------

const COLOR_FIELDS = [
  ['bg', 'Background'],
  ['acc', 'Accent'],
  ['t0', 'Answer 1'],
  ['t1', 'Answer 2'],
  ['t2', 'Answer 3'],
  ['t3', 'Answer 4'],
];

/** Reads a colour field: "t0" to "t3" are tile colours, the rest are theme keys. */
const isTileField = (field) => field[0] === 't' && field.length === 2;
const colorOf = (theme, field) => (isTileField(field) ? theme.tiles[+field[1]] : theme[field]);

function renderThemeMaker() {
  const theme = normalizeTheme(ui.draft.theme);

  const presets = Object.entries(THEMES).map(([name, preset]) =>
    `<button type="button" class="preset" data-preset="${name}" aria-pressed="${theme.name === name}">`
    + `<span class="sw" style="background:${preset.bg}">${preset.tiles.map((c) => `<i style="background:${c}"></i>`).join('')}</span>`
    + `${preset.label}</button>`).join('');

  const colors = COLOR_FIELDS.map(([field, label]) =>
    `<label>${label}<input type="color" data-tc="${field}" value="${colorOf(theme, field)}"></label>`).join('');

  const effects = `<option value="none" ${theme.fx === 'none' ? 'selected' : ''}>None</option>`
    + Object.entries(EFFECTS).map(([key, effect]) => `<option value="${key}" ${theme.fx === key ? 'selected' : ''}>${effect.label}</option>`).join('');

  const previewTiles = ['Anna', 'Björn', 'Cleo', 'Dev']
    .map((name, i) => `<div class="tile" style="${tileStyle(i)}">${shapeSvg(i)}<span>${name}</span></div>`).join('');

  $('#themeBox').innerHTML = '<div><h2>Theme</h2>'
    + `<div class="presets">${presets}</div>`
    + `<div class="colors">${colors}<label>Effect<select data-tc="fx">${effects}</select></label></div>`
    + '<p class="note">Pick a theme, then change any colour to make it your own. Text on each colour turns dark or light by itself so it stays readable.</p></div>'
    + '<div class="tprev" id="tPrev"><div class="row"><span class="note">Question 1 of 10</span><span class="timer">20</span></div>'
    + `<b>Who is this person?</b><div class="tiles">${previewTiles}</div></div>`;

  showThemePreview(theme);
}

function showThemePreview(theme) {
  applyTheme($('#tPrev'), theme);
  // The editor page uses the answer colours too, but without the effect
  applyTheme($('#vEdit'), { ...theme, fx: 'none' });
}

function onPresetClick(event) {
  const button = event.target.closest('[data-preset]');
  if (!button) return;
  ui.draft.theme = presetTheme(button.dataset.preset);
  ui.dirty = true;
  renderThemeMaker();
}

function onThemeInput(event) {
  const field = event.target.dataset.tc;
  if (!field) return;
  const theme = normalizeTheme(ui.draft.theme);

  if (field === 'fx') theme.fx = event.target.value;
  else if (isTileField(field)) theme.tiles[+field[1]] = event.target.value;
  else theme[field] = event.target.value;
  if (field !== 'fx') theme.name = 'custom'; // a changed colour is no longer the preset

  ui.draft.theme = theme;
  ui.dirty = true;
  document.querySelectorAll('[data-preset]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.preset === theme.name)));
  showThemePreview(theme);
}

// ---------- Cards ----------

function pictureBoxHtml(item) {
  const inside = item.img
    ? `<img src="${escapeHtml(assetUrl(item.img))}" alt="Picture"><button class="x" data-act="rmimg">Remove</button>`
    : '<div>Drop a picture here<br>or <button data-act="pickimg" style="margin-top:8px">Choose picture</button></div>';
  return `<div class="qimg" data-drop>${inside}</div>`;
}

function songBoxHtml(question) {
  const media = question.media;
  if (!media) {
    return '<div class="song add"><button class="ghost" data-act="picksong">Add a song (MP4)</button>'
      + '<span class="note">Plays on the host screen when the question starts. MP4 video file, up to 32 MB.</span></div>';
  }
  const lengths = CLIP_LENGTHS.map((s) => `<option value="${s}" ${media.len == s ? 'selected' : ''}>${s} seconds</option>`).join('');
  const explanation = media.video
    ? 'The video plays on the big screen.'
    : 'Only the sound plays. The picture shows on the big screen if you add one.';
  return '<div class="song">'
    + '<div class="songtop"><b>Song</b><button data-act="prevsong">Preview clip</button><button data-act="rmsong">Remove song</button></div>'
    + `<video class="songvid" src="${escapeHtml(assetUrl(media.id))}" preload="metadata" playsinline controls></video>`
    + '<div class="qopts">'
    + `<div><label>Start at (min:sec)</label><input data-f="mstart" value="${formatTime(media.start)}" inputmode="numeric" style="width:7em" aria-label="Clip start, minutes and seconds"></div>`
    + `<div><label>Clip length</label><select data-f="mlen">${lengths}</select></div>`
    + '</div>'
    + `<label class="chk"><input type="checkbox" data-f="mvideo" ${media.video ? 'checked' : ''}>Show the video on the host screen</label>`
    + `<p class="note">${explanation} Players can tap Play song to hear it on their phone.</p>`
    + '</div>';
}

function cardButtonsHtml(index, total) {
  return `<button data-act="upq" ${index ? '' : 'disabled'} aria-label="Move up">Up</button>`
    + `<button data-act="downq" ${index < total - 1 ? '' : 'disabled'} aria-label="Move down">Down</button>`
    + '<button data-act="dupq">Duplicate</button>'
    + `<button data-act="delq" ${total > 1 ? '' : 'disabled'}>Delete</button>`;
}

function slideCardHtml(slide, index, total) {
  return `<div class="qc slidec" data-q="${index}"><div class="head"><b>Slide</b>${cardButtonsHtml(index, total)}</div>`
    + '<div class="qbody"><div style="display:grid;gap:14px;align-content:start">'
    + `<input class="qtext" data-f="qtext" value="${escapeHtml(slide.text)}" placeholder="Heading, for example Break time!" aria-label="Slide heading">`
    + `<textarea data-f="body" rows="4" placeholder="Text on the slide (optional)" aria-label="Slide text">${escapeHtml(slide.body || '')}</textarea>`
    + '<p class="note">No answers and no points. The host moves on when ready.</p></div>'
    + pictureBoxHtml(slide)
    + '</div></div>';
}

function questionCardHtml(question, index, items) {
  const times = TIME_LIMITS.map((t) => `<option value="${t}" ${question.time == t ? 'selected' : ''}>${t} seconds</option>`).join('');

  // The scoring choice only matters with more than one right answer
  const modeChoice = rightAnswers(question).length > 1
    ? '<div><label>With several right answers</label><select data-f="mode">'
      + `<option value="one" ${question.mode !== 'all' ? 'selected' : ''}>Any one right answer gives full points</option>`
      + `<option value="all" ${question.mode === 'all' ? 'selected' : ''}>Players must pick all right answers</option>`
      + '</select></div>'
    : '';

  const answers = question.options.map((option, i) => `<div class="opt" style="${tileStyle(i)}" data-o="${i}">`
    + `<span class="sh">${shapeSvg(i)}</span>`
    + `<input type="text" data-f="otext" value="${escapeHtml(option.text)}" placeholder="Answer ${i + 1}" aria-label="Answer ${i + 1}">`
    + `<label class="ok"><input type="checkbox" data-f="ok" ${option.ok ? 'checked' : ''}>Right</label>`
    + `<button class="del" data-act="delo" ${question.options.length > MIN_OPTIONS ? '' : 'disabled'} aria-label="Remove answer ${i + 1}">×</button>`
    + '</div>').join('');

  return `<div class="qc" data-q="${index}">`
    + `<div class="head"><b>Question ${questionNumber(items, index)}</b>${cardButtonsHtml(index, items.length)}</div>`
    + '<div class="qbody"><div style="display:grid;gap:14px;align-content:start">'
    + `<input class="qtext" data-f="qtext" value="${escapeHtml(question.text)}" placeholder="Question, for example Who is this person?" aria-label="Question text">`
    + `<div class="qopts"><div><label>Time limit</label><select data-f="time">${times}</select></div>${modeChoice}</div>`
    + songBoxHtml(question)
    + '</div>'
    + pictureBoxHtml(question)
    + '</div>'
    + `<div class="opts">${answers}</div>`
    + `<div><button class="ghost" data-act="addo" ${question.options.length < MAX_OPTIONS ? '' : 'disabled'}>Add answer</button> `
    + `<span class="note">${question.options.length} of ${MAX_OPTIONS} answers. Tick every answer that is right.</span></div>`
    + '</div>';
}

function renderCards() {
  const items = ui.draft.questions;
  $('#qs').innerHTML = items.map((item, i) => (isSlide(item) ? slideCardHtml(item, i, items.length) : questionCardHtml(item, i, items))).join('')
    + '<div class="addrow"><button class="big" data-act="addq">Add question</button><button class="big ghost" data-act="addslide">Add slide</button></div>';
}

/** Scrolls to the card just added at the end of the list. */
function scrollToLastCard() {
  $('#qs').lastElementChild.previousElementSibling.scrollIntoView({ block: 'center' });
}

// ---------- Typing in fields ----------

function onEditorInput(event) {
  const field = event.target.dataset.f;
  if (!field) return;
  const draft = ui.draft;
  const card = event.target.closest('[data-q]');
  const item = card && draft.questions[+card.dataset.q];
  const optionRow = event.target.closest('[data-o]');
  const option = optionRow && item.options[+optionRow.dataset.o];
  const value = event.target.value;
  ui.dirty = true;

  switch (field) {
    case 'title': draft.title = value; break;
    case 'qtext': item.text = value; break;
    case 'body': item.body = value; break;
    case 'otext': option.text = value; break;
    case 'time': item.time = +value; break;
    case 'mode': item.mode = value; break;
    case 'ok':
      option.ok = event.target.checked;
      renderCards(); // the scoring choice may appear or disappear
      break;
    case 'mstart': if (item.media) item.media.start = parseTime(value); break;
    case 'mlen': if (item.media) item.media.len = +value; break;
    case 'mvideo':
      if (item.media) {
        item.media.video = event.target.checked;
        renderCards();
      }
      break;
  }
}

// ---------- Buttons ----------

let pictureTarget = null; // index of the card choosing a picture
let songTarget = null;    // index of the card choosing a song

async function onEditorClick(event) {
  const button = event.target.closest('[data-act]');
  if (!button) return;
  const draft = ui.draft;
  const card = button.closest('[data-q]');
  const index = card ? +card.dataset.q : -1;
  const item = draft.questions[index];
  const action = button.dataset.act;

  // Actions that don't change the quiz
  if (action === 'back') return leaveEditor(button);
  if (action === 'save') return saveQuiz();
  if (action === 'prevsong') {
    const video = card.querySelector('.songvid');
    if (video) {
      if (video.paused) playClip(video, item.media).catch(() => {});
      else video.pause();
    }
    return;
  }
  if (action === 'pickimg') {
    pictureTarget = index;
    $('#fileIn').click();
    return;
  }
  if (action === 'picksong') {
    songTarget = index;
    $('#songIn').click();
    return;
  }

  ui.dirty = true;
  switch (action) {
    case 'addq':
      draft.questions.push(blankQuestion());
      renderCards();
      scrollToLastCard();
      return;
    case 'addslide':
      draft.questions.push(blankSlide());
      renderCards();
      scrollToLastCard();
      return;
    case 'delq': draft.questions.splice(index, 1); break;
    case 'dupq': draft.questions.splice(index + 1, 0, structuredClone(item)); break;
    case 'upq': draft.questions.splice(index - 1, 0, ...draft.questions.splice(index, 1)); break;
    case 'downq': draft.questions.splice(index + 1, 0, ...draft.questions.splice(index, 1)); break;
    case 'addo': item.options.push({ text: '', ok: false }); break;
    case 'delo': item.options.splice(+button.closest('[data-o]').dataset.o, 1); break;
    case 'rmimg': item.img = null; break;
    case 'rmsong': item.media = null; break;
  }
  renderCards();
}

/** Back asks once more when there are unsaved changes. */
function leaveEditor(button) {
  if (ui.dirty && !button.dataset.sure) {
    button.dataset.sure = '1';
    button.textContent = 'Leave without saving?';
    return;
  }
  ui.draft = null;
  showView('home');
  button.textContent = 'Back';
  delete button.dataset.sure;
}

// ---------- Uploads ----------

/** Shrinks big photos to at most 1280 px before upload, to keep games fast. */
async function shrinkImage(file) {
  try {
    const bitmap = await createImageBitmap(file);
    const maxSide = 1280;
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size < 600000) return file;

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve) => canvas.toBlob((blob) => resolve(blob || file), 'image/jpeg', 0.86));
  } catch {
    return file; // not an image the browser can read; upload as it is
  }
}

async function uploadPicture(index, file) {
  if (!platform.assets) return setMessage('Picture upload needs Editor access to this page.');
  const dropZone = $(`[data-q="${index}"] [data-drop]`);
  if (dropZone) dropZone.innerHTML = 'Uploading picture…';
  try {
    const uploaded = await platform.assets.upload(await shrinkImage(file));
    ui.draft.questions[index].img = uploaded.id;
    ui.dirty = true;
    setMessage('');
  } catch (error) {
    setMessage('Could not upload that picture: ' + (error?.message || 'unknown error'));
  }
  renderCards();
}

async function uploadSong(index, file) {
  if (!platform.assets) return setMessage('Song upload needs Editor access to this page.');
  if (file.type && file.type !== 'video/mp4') return setMessage('Pick an MP4 video file.');
  if (file.size > MAX_SONG_BYTES) return setMessage('That file is over 32 MB. Trim or compress it first.');

  const box = $(`[data-q="${index}"] .song`);
  if (box) box.innerHTML = '<span class="note">Uploading song…</span>';
  try {
    const uploaded = await platform.assets.upload(file);
    const question = ui.draft.questions[index];
    // Keep the clip settings when replacing a song
    question.media = {
      id: uploaded.id,
      start: question.media?.start || 0,
      len: question.media?.len || 15,
      video: question.media?.video ?? false,
    };
    ui.dirty = true;
    setMessage('');
  } catch (error) {
    setMessage('Could not upload that song: ' + (error?.message || 'unknown error'));
  }
  renderCards();
}

// ---------- Saving ----------

/** Returns an error message for the first problem in the quiz, or ''. */
function findProblem(draft) {
  if (!draft.title) return 'Give the quiz a title.';
  if (!questionCount(draft.questions)) return 'Add at least one question.';

  for (const [i, item] of draft.questions.entries()) {
    if (isSlide(item)) {
      if (!item.text.trim() && !(item.body || '').trim() && !item.img) return `Slide ${i + 1} needs a heading, text or a picture.`;
      continue;
    }
    const name = `Question ${questionNumber(draft.questions, i)}`;
    if (!item.text.trim() && !item.img && !item.media) return `${name} needs text, a picture or a song.`;
    if (item.options.filter((o) => o.text.trim()).length < MIN_OPTIONS) return `${name} needs at least two answers with text.`;
    if (!item.options.some((o) => o.ok && o.text.trim())) return `${name} needs at least one answer ticked as right.`;
  }
  return '';
}

/** The quiz as it is saved: trimmed text, no empty answers. */
function cleanedQuiz(draft) {
  return {
    ...draft,
    updated: Date.now(),
    questions: draft.questions.map((item) => {
      if (isSlide(item)) {
        return { kind: 'slide', text: item.text.trim(), body: (item.body || '').trim(), img: item.img || null };
      }
      return {
        ...item,
        media: normalizeMedia(item.media),
        text: item.text.trim(),
        mode: rightAnswers(item).length > 1 ? item.mode : 'one',
        options: item.options.filter((o) => o.text.trim()).map((o) => ({ text: o.text.trim(), ok: !!o.ok })),
      };
    }),
  };
}

async function saveQuiz() {
  const draft = ui.draft;
  draft.title = $('#eTitle').value.trim();

  const problem = findProblem(draft);
  if (problem) {
    setMessage(problem);
    if (!draft.title) $('#eTitle').focus();
    return;
  }

  setMessage('Saving…');
  try {
    await platform.db.doc('quizzes/' + draft.id).set(cleanedQuiz(draft));
    ui.dirty = false;
    setMessage('Saved.');
  } catch (error) {
    setMessage('Could not save: ' + (error?.message || error?.code || 'unknown error'));
  }
}

// ---------- Wiring ----------

export function initEditor() {
  const editor = $('#vEdit');
  editor.addEventListener('input', onEditorInput);
  editor.addEventListener('click', onEditorClick);

  $('#themeBox').addEventListener('click', onPresetClick);
  $('#themeBox').addEventListener('input', onThemeInput);

  $('#fileIn').addEventListener('change', (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file && pictureTarget != null) uploadPicture(pictureTarget, file);
  });

  $('#songIn').addEventListener('change', (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file && songTarget != null) uploadSong(songTarget, file);
  });

  // Drag a picture onto a card's picture box
  editor.addEventListener('dragover', (event) => {
    const zone = event.target.closest('[data-drop]');
    if (zone) {
      event.preventDefault();
      zone.classList.add('over');
    }
  });
  editor.addEventListener('dragleave', (event) => {
    event.target.closest('[data-drop]')?.classList.remove('over');
  });
  editor.addEventListener('drop', (event) => {
    const zone = event.target.closest('[data-drop]');
    if (!zone) return;
    event.preventDefault();
    zone.classList.remove('over');
    const image = [...event.dataTransfer.files].find((f) => f.type.startsWith('image/'));
    if (image) uploadPicture(+zone.closest('[data-q]').dataset.q, image);
  });
}
