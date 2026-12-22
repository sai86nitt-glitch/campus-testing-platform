/** Turns stored data into the words that appear in the cells of the Excel results report. */
import {
  SUBMIT_REASON_LABELS,
  type AttemptStatus,
  type GradingStatus,
  type QuestionType,
  type SubmitReason,
} from '../../../shared/constants';
import { optionLetter } from '../../../shared/format';
import { episodeClosedBy, eventDef, type ProctorEventType, type Severity } from '../../../shared/proctor';
import type {
  AnswerResponse,
  AnswerReview,
  AttemptSummary,
  CaseStatus,
  ProctorEvent,
  Question,
} from '../../../shared/types';

export const TYPE_LABELS: Record<QuestionType, string> = {
  mcq: 'MCQ',
  subjective: 'Subjective',
  coding: 'Coding',
};

export const STATUS_LABELS: Record<AttemptStatus | 'not_started', string> = {
  not_started: 'Not started',
  in_progress: 'In progress',
  submitted: 'Submitted',
};

export const GRADING_LABELS: Record<GradingStatus, string> = {
  pending: 'Code being graded',
  needs_review: 'Waiting for manual marks',
  complete: 'Complete',
};

export const SEVERITY_LABELS: Record<Severity, string> = {
  violation: 'Violation',
  warning: 'Warning',
  info: 'Information',
};

const CASE_LABELS: Record<CaseStatus, string> = {
  passed: 'Passed',
  wrong_answer: 'Wrong answer',
  runtime_error: 'Program error',
  timeout: 'Time limit exceeded',
  memory_limit: 'Memory limit exceeded',
  output_limit: 'Too much output',
  internal_error: 'Could not be run',
  not_run: 'Not run',
};

/** Pass / Fail / Pending, or '' when there is nothing to say (no pass mark, or not submitted yet). */
export function resultLabel(
  attempt: AttemptSummary | null,
  passPercent: number | null,
): '' | 'Pass' | 'Fail' | 'Pending' {
  if (attempt?.status !== 'submitted' || passPercent === null) return '';
  if (attempt.passed !== null) return attempt.passed ? 'Pass' : 'Fail';
  return attempt.gradingStatus === 'complete' ? '' : 'Pending';
}

export function questionText(question: Question): string {
  return [question.title, question.body].filter((part) => part.trim() !== '').join('\n\n');
}

/** One line that tells a reader which question is meant; the Questions sheet has the full text. */
export function questionPreview(question: Question, maxChars = 200): string {
  const text = (question.title.trim() || question.body)
    .replace(/^\s*```.*$/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(text.slice(0, maxChars * 2 + 2));
  return chars.length > maxChars ? `${chars.slice(0, maxChars - 1).join('')}…` : text;
}

function optionLine(question: Question & { type: 'mcq' }, index: number): string {
  return `${optionLetter(index)}. ${question.config.options[index]?.text ?? ''}`;
}

/** The named options in the order of the question paper, one per line. */
function optionLines(question: Question & { type: 'mcq' }, optionIds: readonly string[]): string {
  const lines = question.config.options.flatMap((option, index) =>
    optionIds.includes(option.id) ? [optionLine(question, index)] : [],
  );
  const known = new Set(question.config.options.map((option) => option.id));
  if (optionIds.some((id) => !known.has(id))) lines.push('(an option that is no longer in the question)');
  return lines.join('\n');
}

export function optionsText(question: Question): string {
  return question.type === 'mcq'
    ? question.config.options.map((_, index) => optionLine(question, index)).join('\n')
    : '';
}

export function answerKeyText(question: Question): string {
  switch (question.type) {
    case 'mcq':
      return optionLines(question, question.config.correctOptionIds);
    case 'subjective':
      return question.config.modelAnswer;
    case 'coding': {
      const total = question.testCases.length;
      const samples = question.testCases.filter((testCase) => testCase.isSample).length;
      const cases = `Scored by ${total} test case${total === 1 ? '' : 's'} (${samples} sample, ${total - samples} hidden).`;
      const solution = question.config.referenceSolution;
      return solution.trim() ? `${cases}\n\nReference solution:\n${solution}` : cases;
    }
  }
}

export function answerText(question: Question, response: AnswerResponse | null): string {
  if (!response) return '';
  switch (response.type) {
    case 'mcq':
      return question.type === 'mcq' ? optionLines(question, response.selectedOptionIds) : '';
    case 'subjective':
      return response.text;
    case 'coding':
      return response.code;
  }
}

/** "3 of 5 passed" and the status of every case, or why there are none. Empty for other question types. */
export function testCaseText(answer: AnswerReview, submitted: boolean): string {
  if (answer.question.type !== 'coding' || !submitted) return '';
  if (answer.gradingPending) return 'Waiting to be graded';
  const grading = answer.grading;
  if (!grading) return '';
  if (grading.error) return 'Could not be graded automatically. Give the marks by hand in the admin console.';
  const lines = grading.cases.map(
    (result, index) =>
      `Case ${index + 1}${result.isSample ? ' (sample)' : ''}: ${CASE_LABELS[result.status]}`,
  );
  return [`${grading.passedCount} of ${grading.totalCount} passed`, ...lines].join('\n');
}

const NEVER_ENDED: Partial<Record<ProctorEventType, { submitted: string; ongoing: string }>> = {
  multiple_monitors: {
    submitted: 'The monitor was not removed before the test ended.',
    ongoing: 'The monitor was still connected when this report was generated.',
  },
  connection_lost: {
    submitted: 'The connection did not come back.',
    ongoing: 'The connection had not come back when this report was generated.',
  },
  network_offline: {
    submitted: 'The computer was still offline when the test ended.',
    ongoing: 'The computer was still offline when this report was generated.',
  },
};

const DID_NOT_RETURN = {
  submitted: 'The candidate did not return before the test ended.',
  ongoing: 'The candidate had not returned when this report was generated.',
};

/**
 * An episode the candidate's browser never reported the end of. The server ends it itself when the attempt
 * is submitted or when the test is loaded again (meta.closedBy); the duration then runs up to that moment.
 */
function unfinishedEpisodeText(event: ProctorEvent, submitted: boolean): string | null {
  const closedBy = episodeClosedBy(event.meta);
  if (closedBy === 'attempt_end') return (NEVER_ENDED[event.type] ?? DID_NOT_RETURN).submitted;
  if (closedBy === 'new_session') {
    return 'Its end was never reported: the time is counted until the test was opened again through the personal link.';
  }
  if (closedBy === 'page_reload') {
    return 'Its end was never reported: the time is counted until the test page was loaded again.';
  }
  if (event.durationMs !== null) return null;
  const words = NEVER_ENDED[event.type] ?? DID_NOT_RETURN;
  return submitted ? words.submitted : words.ongoing;
}

const BROWSER_MATCH: Record<string, string> = {
  same: 'The same browser as before.',
  different: 'A different browser or device than before.',
  unknown: 'The browser sent no identifier, so it is not known whether it was the same one.',
};

/**
 * What happened, in words. Details written by the browser are not trusted to have any particular shape, so
 * only the known ones are used and everything else is left out.
 */
export function eventDetails(event: ProctorEvent, submitted: boolean): string {
  const definition = eventDef(event.type);
  const meta = event.meta ?? {};
  const text = (key: string) => {
    const value = meta[key];
    return typeof value === 'string' ? value.trim() : '';
  };
  const amount = (key: string) => {
    const value = meta[key];
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
  };
  const count = (n: number, noun: string) => `${n.toLocaleString('en-US')} ${noun}${n === 1 ? '' : 's'}`;
  const by = text('by') ? ` by ${text('by')}` : '';
  const parts: string[] = [];

  if (definition.episode) {
    const unfinished = unfinishedEpisodeText(event, submitted);
    if (unfinished) parts.push(unfinished);
  }
  switch (event.type) {
    case 'paste_blocked':
    case 'copy_blocked':
    case 'cut_blocked':
    case 'drop_blocked':
      if (amount('length')) parts.push(`Length of the text: ${count(amount('length'), 'character')}.`);
      if (amount('files')) parts.push(`Contained ${count(amount('files'), 'file')}.`);
      break;
    case 'tab_switch':
      // Sent by the browser when an episode that began as a focus loss turned out to hide the page.
      if (meta.pageHidden === true) parts.push('It began as a loss of focus; the page was then hidden.');
      break;
    case 'session_resumed':
    case 'session_takeover':
    case 'session_moved': {
      const browser = text('browser');
      if (Object.hasOwn(BROWSER_MATCH, browser)) parts.push(BROWSER_MATCH[browser]!);
      break;
    }
    case 'print_attempt':
    case 'shortcut_blocked': {
      const keys = text('combo') || text('key');
      if (keys) parts.push(`Keys: ${keys}.`);
      if (meta.prevented === false) parts.push('Browsers do not let a page block this key.');
      break;
    }
    case 'connection_lost':
      if (meta.untilSubmission === true) parts.push('The connection was still down when the test ended.');
      break;
    case 'ip_changed':
      if (text('from') && text('to')) parts.push(`From ${text('from')} to ${text('to')}.`);
      break;
    case 'submitted': {
      const reason = text('reason');
      if (Object.hasOwn(SUBMIT_REASON_LABELS, reason)) {
        return `${SUBMIT_REASON_LABELS[reason as SubmitReason]}.`;
      }
      break;
    }
    case 'time_extended':
      if (amount('minutes')) return `${count(amount('minutes'), 'minute')} added${by}.`;
      break;
    case 'reopened':
      if (amount('minutes')) return `Reopened${by} with ${count(amount('minutes'), 'minute')} to continue.`;
      break;
  }
  return [definition.description, ...parts].join(' ');
}
