// Scoring: how right an answer is, and how many points it earns.

import { rightAnswers } from './quiz.js';

/**
 * How right an answer is, from 0 (wrong) to 1 (fully right).
 *   mode 'one': any right pick counts as fully right.
 *   mode 'all': each right pick earns a share, each wrong pick takes one back.
 *               With 3 right answers, picking 2 right and 1 wrong gives 1/3.
 */
export function gradeAnswer(question, picks) {
  const right = new Set(rightAnswers(question));
  if (!picks?.length || !right.size) return 0;

  if (question.mode !== 'all') {
    return picks.some((i) => right.has(i)) ? 1 : 0;
  }

  const rightPicks = picks.filter((i) => right.has(i)).length;
  const wrongPicks = picks.length - rightPicks;
  return Math.max(0, (rightPicks - wrongPicks) / right.size);
}

/**
 * Points for an answer: up to 1000, losing up to half for being slow.
 * An instant right answer scores 1000; one at the last second scores 500.
 */
export function pointsFor(fraction, answerMs, limitMs) {
  if (fraction <= 0) return 0;
  const slowness = Math.min(answerMs, limitMs) / limitMs;
  return Math.round(fraction * 1000 * (1 - slowness / 2));
}

/** 'full', 'part' or 'none', used for the player's result badge. */
export const resultKind = (fraction) => (fraction >= 1 ? 'full' : fraction > 0 ? 'part' : 'none');
