// The quiz data model and helpers for working with it.
//
// A quiz as stored in the database (collection "quizzes"):
//   { id, title, theme, updated, questions: [ ... ] }
//
// Each item in `questions` is either a question:
//   { text, img, media, time, mode, options: [{ text, ok }] }
//   img    picture: an asset id or "img/..." path, or null
//   media  song: { id, start, len, video } or null (see media.js)
//   time   seconds to answer
//   mode   'one': any right answer gives full points
//          'all': players must pick every right answer (partial points)
//   ok     true for right answers; one or more can be right
//
// or an info slide, with no answers and no points:
//   { kind: 'slide', text, body, img }

export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 8;

export const isSlide = (item) => item?.kind === 'slide';

/** The question number of item `index`, counting questions only (not slides). */
export const questionNumber = (items, index) => items.slice(0, index + 1).filter((item) => !isSlide(item)).length;

/** How many questions (not slides) a quiz has. */
export const questionCount = (items) => items.filter((item) => !isSlide(item)).length;

export function blankQuestion() {
  return {
    text: 'Who is this person?',
    img: null,
    time: 20,
    mode: 'one',
    options: [
      { text: '', ok: true },
      { text: '', ok: false },
      { text: '', ok: false },
      { text: '', ok: false },
    ],
  };
}

export function blankSlide() {
  return { kind: 'slide', text: '', body: '', img: null };
}

/** Indexes of the right answers. */
export const rightAnswers = (question) => question.options.map((option, i) => (option.ok ? i : -1)).filter((i) => i >= 0);
