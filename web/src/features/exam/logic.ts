/**
 * What the exam screens derive from the engine's snapshot: palette states, counts, labels. Pure functions,
 * so the rules can be tested without rendering anything. Nothing here changes state: that is the engine's job.
 */
import { EXAM } from '../../../../shared/constants';
import { formatScore } from '../../../../shared/format';
import { countWords } from '../../../../shared/scoring';
import type { CaseStatus, ExamQuestion } from '../../../../shared/types';
import { plural } from '../../lib/format';
import type { AnswerState, ExamSnapshot, SaveState } from './engine';

// ───────────────────────────── palette ─────────────────────────────

/** The three fills of a palette button. "Marked for review" is a flag on top of any of them. */
export type QuestionProgress = 'not_visited' | 'not_answered' | 'answered';

export interface PaletteItem {
  id: number;
  /** Position in the test, starting at 1: the number the candidate sees everywhere. */
  number: number;
  progress: QuestionProgress;
  flagged: boolean;
}

export interface PaletteSection {
  name: string;
  items: PaletteItem[];
}

export function progressOf(answer: AnswerState | undefined): QuestionProgress {
  if (answer?.answered) return 'answered';
  return answer?.visited ? 'not_answered' : 'not_visited';
}

/** Questions without a section are grouped under this heading. */
export const UNNAMED_SECTION = 'Questions';

/**
 * Sections in the order they first appear. Numbers follow the order of the test, so Next and Previous walk
 * the numbers in sequence even when a shuffled test mixes sections.
 */
export function buildPalette(
  questions: readonly ExamQuestion[],
  answers: Readonly<Record<number, AnswerState>>,
): PaletteSection[] {
  const sections = new Map<string, PaletteItem[]>();
  questions.forEach((question, index) => {
    const name = question.section.trim() || UNNAMED_SECTION;
    const answer = answers[question.id];
    const items = sections.get(name) ?? [];
    items.push({
      id: question.id,
      number: index + 1,
      progress: progressOf(answer),
      flagged: answer?.flagged ?? false,
    });
    sections.set(name, items);
  });
  return [...sections].map(([name, items]) => ({ name, items }));
}

export const PROGRESS_LABEL: Record<QuestionProgress, string> = {
  answered: 'Answered',
  not_answered: 'Not answered',
  not_visited: 'Not visited',
};

/** The accessible name of a palette button: "Question 3, answered, marked for review". */
export function paletteItemLabel(item: PaletteItem, current: boolean): string {
  const parts = [`Question ${item.number}`, PROGRESS_LABEL[item.progress].toLowerCase()];
  if (item.flagged) parts.push('marked for review');
  if (current) parts.push('on screen now');
  return parts.join(', ');
}

export interface ExamSummary {
  total: number;
  answered: number;
  /** Opened but left without an answer. */
  notAnswered: number;
  notVisited: number;
  /** Everything without an answer: notAnswered + notVisited. */
  unanswered: number;
  flagged: number;
}

export function summarise(
  questions: readonly ExamQuestion[],
  answers: Readonly<Record<number, AnswerState>>,
): ExamSummary {
  const summary: ExamSummary = {
    total: questions.length,
    answered: 0,
    notAnswered: 0,
    notVisited: 0,
    unanswered: 0,
    flagged: 0,
  };
  for (const question of questions) {
    const answer = answers[question.id];
    const progress = progressOf(answer);
    if (progress === 'answered') summary.answered += 1;
    else if (progress === 'not_answered') summary.notAnswered += 1;
    else summary.notVisited += 1;
    if (answer?.flagged) summary.flagged += 1;
  }
  summary.unanswered = summary.total - summary.answered;
  return summary;
}

/** Where "Go to the first unanswered question" leads; null when every question has an answer. */
export function firstUnansweredId(
  questions: readonly ExamQuestion[],
  answers: Readonly<Record<number, AnswerState>>,
): number | null {
  return questions.find((question) => !answers[question.id]?.answered)?.id ?? null;
}

/** Marked questions come second in the submit dialog: the candidate asked to see them again. */
export function firstFlaggedId(
  questions: readonly ExamQuestion[],
  answers: Readonly<Record<number, AnswerState>>,
): number | null {
  return questions.find((question) => answers[question.id]?.flagged)?.id ?? null;
}

// ───────────────────────────── question header ─────────────────────────────

export const QUESTION_TYPE_LABEL: Record<ExamQuestion['type'], string> = {
  mcq: 'Multiple choice',
  subjective: 'Written answer',
  coding: 'Coding',
};

/** "2 marks", "0.5 marks", "1 mark". */
export function marksLabel(marks: number): string {
  return `${formatScore(marks)} ${marks === 1 ? 'mark' : 'marks'}`;
}

/** What a wrong choice costs; null when the question has no negative marking. */
export function negativeMarksLabel(question: ExamQuestion): string | null {
  if (question.type !== 'mcq' || question.negativeMarks <= 0) return null;
  return `${marksLabel(question.negativeMarks)} deducted for a wrong answer`;
}

// ───────────────────────────── written answers ─────────────────────────────

export interface WordCount {
  words: number;
  /** "132 words", or "132 of 150 words" when the question has a limit. */
  label: string;
  /** Over the limit. The limit is advice: nothing is cut off and nothing is refused. */
  over: boolean;
  /** Fixed text while over the limit (no number in it, so a screen reader hears it once, not per word). */
  warning: string | null;
}

export function wordCount(text: string, maxWords: number | null): WordCount {
  const words = countWords(text);
  if (maxWords == null || maxWords <= 0) {
    return { words, label: plural(words, 'word'), over: false, warning: null };
  }
  const over = words > maxWords;
  return {
    words,
    label: `${words} of ${plural(maxWords, 'word')}`,
    over,
    warning: over
      ? `Your answer is longer than the suggested ${plural(maxWords, 'word')}. Nothing is cut off, but a shorter answer is expected.`
      : null,
  };
}

// ───────────────────────────── time and saving ─────────────────────────────

export type CountdownTone = 'normal' | 'warning' | 'danger';

const [WARN_MS, LAST_MS] = [Math.max(...EXAM.warnAtMs), Math.min(...EXAM.warnAtMs)];

/** The countdown changes its look at the same moments the engine announces (5 minutes, 1 minute). */
export function countdownTone(remainingMs: number): CountdownTone {
  if (remainingMs <= LAST_MS) return 'danger';
  return remainingMs <= WARN_MS ? 'warning' : 'normal';
}

const clockTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

export type SaveTone = 'saved' | 'saving' | 'retrying' | 'offline';

export interface SaveLabel {
  tone: SaveTone;
  label: string;
  /** Second line: when the server last had everything. */
  detail: string;
}

/**
 * One label for the two things the candidate cares about: is my work safe, and since when. Offline wins
 * over the save state, because "saving" would promise something the browser cannot do right now.
 */
export function saveLabel(
  save: SaveState,
  connection: ExamSnapshot['connection'],
  localBackup: boolean,
): SaveLabel {
  const lastSaved = save.lastSavedAt == null ? null : clockTime.format(save.lastSavedAt);
  const since = lastSaved ? `Last saved at ${lastSaved}` : 'Not sent to the server yet';
  const kept = localBackup ? 'Kept on this computer' : 'Kept in this window';
  if (connection === 'offline') {
    return { tone: 'offline', label: 'Offline', detail: save.unsavedCount > 0 ? kept : since };
  }
  if (connection === 'reconnecting' || save.state === 'retrying') {
    return {
      tone: 'retrying',
      label: 'Not saved yet, retrying',
      detail: save.unsavedCount > 0 ? kept : since,
    };
  }
  if (save.state === 'saved') {
    return { tone: 'saved', label: 'All answers saved', detail: since };
  }
  return { tone: 'saving', label: 'Saving…', detail: since };
}

// ───────────────────────────── coding ─────────────────────────────

/** "2 of 3 sample tests passed", for the tab and the summary line. */
export function sampleSummary(results: readonly { status: CaseStatus }[], total: number): string {
  const passed = results.filter((result) => result.status === 'passed').length;
  return `${passed} of ${plural(total, 'sample test')} passed`;
}

/** How long a run took: "42 ms", "1.3 s". */
export function runTimeLabel(ms: number): string {
  return ms < 1000 ? `${Math.max(0, Math.round(ms))} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** The code shown in the editor: the saved answer, or the starter code while nothing was written. */
export function codeOf(answer: AnswerState | undefined, starterCode: string): string {
  return answer?.response?.type === 'coding' ? answer.response.code : starterCode;
}

/** True when resetting would throw work away, so it deserves a confirmation. */
export function hasOwnCode(answer: AnswerState | undefined, starterCode: string): boolean {
  const normal = (code: string) => code.replace(/\r\n?/g, '\n').trim();
  return answer?.response?.type === 'coding' && normal(answer.response.code) !== normal(starterCode);
}

// ───────────────────────────── keyboard ─────────────────────────────

/**
 * True when a key press belongs to text entry: a text field, the code editor, or anything editable. The
 * next / previous shortcuts stay out of the way there (Option+N types a dead key on a Mac).
 */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.closest('[contenteditable="true"], .cm-editor')) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) {
    return !['radio', 'checkbox', 'button', 'submit', 'reset', 'range', 'file'].includes(target.type);
  }
  return false;
}

export type ExamShortcut = 'next' | 'previous';

/** Alt+N and Alt+P, by physical key, with no other modifier. Neither is a browser shortcut the engine blocks. */
export function shortcutOf(event: {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  code: string;
  target: EventTarget | null;
}): ExamShortcut | null {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  if (isTypingTarget(event.target)) return null;
  if (event.code === 'KeyN') return 'next';
  if (event.code === 'KeyP') return 'previous';
  return null;
}

// ───────────────────────────── endings ─────────────────────────────

/** The heading of the final screen. The engine's message below it gives the details. */
export function endedTitle(
  reason: NonNullable<ExamSnapshot['ended']>['reason'],
  trigger: ExamSnapshot['submit']['trigger'],
): string {
  // The server records the page's own submit at zero as the candidate's; the trigger knows better.
  if (trigger === 'time_expired' || reason === 'time_expired') return 'Time is up';
  switch (reason) {
    case 'candidate':
      return 'Your test has been submitted';
    case 'violation_limit':
      return 'Your test was submitted automatically';
    case 'admin':
      return 'Your test was ended by the organisers';
    default:
      return 'This test has ended';
  }
}
