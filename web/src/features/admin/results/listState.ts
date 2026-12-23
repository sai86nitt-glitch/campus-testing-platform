/**
 * What the results list shows and in which order. The state lives in the address, so that the candidate
 * report can walk through the same list and the way back leads to the same view.
 */
import {
  ATTEMPT_STATUSES,
  GRADING_STATUSES,
  type AttemptStatus,
  type GradingStatus,
} from '../../../../../shared/constants';
import type { IntegrityRating, ResultRow } from '../../../../../shared/types';
import { attemptResult, RESULTS, type AttemptResult } from './wording';

export type StatusFilter = 'all' | 'not_started' | AttemptStatus;
export type IntegrityFilter = 'all' | IntegrityRating;
export type GradingFilter = 'all' | GradingStatus;
export type ResultFilter = 'all' | AttemptResult;

const RATINGS: readonly IntegrityRating[] = ['clean', 'review', 'suspicious'];

type SortValue = string | number | null | undefined;

const RESULT_RANK: Record<AttemptResult, number> = { fail: 0, pending: 1, pass: 2 };

/** Later than any epoch time, so the state decides and the time only orders rows within one state. */
const STATE_STEP = 1e14;

/** What each sortable column compares. Empty values go to the end in both directions. */
const COLUMNS = {
  name: (r: ResultRow) => r.candidate.name,
  status: ({ attempt }: ResultRow) =>
    !attempt
      ? 0
      : attempt.status === 'in_progress'
        ? STATE_STEP + attempt.deadlineAt
        : 2 * STATE_STEP + (attempt.submittedAt ?? 0),
  score: (r: ResultRow) => r.attempt?.score,
  result: ({ attempt }: ResultRow) => {
    const result = attempt && attemptResult(attempt);
    return result && RESULT_RANK[result];
  },
  mcq: (r: ResultRow) => typeScore(r, 'mcq'),
  subjective: (r: ResultRow) => typeScore(r, 'subjective'),
  coding: (r: ResultRow) => typeScore(r, 'coding'),
  time: (r: ResultRow) => r.attempt?.timeTakenMs,
  violations: (r: ResultRow) => r.attempt?.violationCount,
  away: (r: ResultRow) => r.attempt?.awayMs,
  integrity: (r: ResultRow) => r.attempt && RATINGS.indexOf(r.attempt.integrity),
} satisfies Record<string, (row: ResultRow) => SortValue>;

export type SortKey = keyof typeof COLUMNS;
export type Direction = 'asc' | 'desc';

function typeScore({ attempt }: ResultRow, type: 'mcq' | 'subjective' | 'coding'): number | null {
  // The API reports 0 while the attempt is in progress; that is not a score yet.
  return attempt?.status === 'submitted' ? attempt.scoreByType[type].score : null;
}

export interface ListState {
  q: string;
  status: StatusFilter;
  integrity: IntegrityFilter;
  grading: GradingFilter;
  result: ResultFilter;
  sort: SortKey;
  dir: Direction;
  /** 1-based. */
  page: number;
}

export const DEFAULT_LIST: ListState = {
  q: '',
  status: 'all',
  integrity: 'all',
  grading: 'all',
  result: 'all',
  sort: 'name',
  dir: 'asc',
  page: 1,
};

const LIST_KEYS = Object.keys(DEFAULT_LIST) as (keyof ListState)[];

/** Reads the state from an address. Unknown values fall back to the default instead of hiding every row. */
export function parseListState(params: URLSearchParams): ListState {
  const pick = <T extends string>(key: keyof ListState, allowed: readonly T[]): T | null => {
    const value = params.get(key) as T | null;
    return value !== null && allowed.includes(value) ? value : null;
  };
  const page = Number(params.get('page'));
  return {
    q: params.get('q') ?? DEFAULT_LIST.q,
    status: pick('status', ['not_started', ...ATTEMPT_STATUSES]) ?? 'all',
    integrity: pick('integrity', RATINGS) ?? 'all',
    grading: pick('grading', GRADING_STATUSES) ?? 'all',
    result: pick('result', RESULTS) ?? 'all',
    sort: pick('sort', Object.keys(COLUMNS) as SortKey[]) ?? DEFAULT_LIST.sort,
    dir: pick('dir', ['asc', 'desc']) ?? DEFAULT_LIST.dir,
    page: Number.isInteger(page) && page > 0 ? page : 1,
  };
}

/** Writes the state into a copy of `params`, leaving out defaults so that a plain list has a plain address. */
export function withListState(params: URLSearchParams, state: ListState): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const key of LIST_KEYS) {
    if (state[key] === DEFAULT_LIST[key]) next.delete(key);
    else next.set(key, String(state[key]));
  }
  return next;
}

/** "?status=submitted&sort=score", or "" for the plain list. */
export function listSearch(state: ListState): string {
  const text = withListState(new URLSearchParams(), state).toString();
  return text && `?${text}`;
}

export function hasFilters(state: ListState): boolean {
  return (
    state.q.trim() !== '' ||
    state.status !== 'all' ||
    state.integrity !== 'all' ||
    state.grading !== 'all' ||
    state.result !== 'all'
  );
}

const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Every word must appear in the name, the email or the roll number, in any order and without accents. */
export function filterRows(rows: readonly ResultRow[], state: ListState): ResultRow[] {
  const words = fold(state.q).split(/\s+/).filter(Boolean);
  return rows.filter(({ candidate, attempt }) => {
    if (state.status !== 'all' && (attempt?.status ?? 'not_started') !== state.status) return false;
    if (state.integrity !== 'all' && attempt?.integrity !== state.integrity) return false;
    // Attempts in progress carry the grading status "pending", but nothing is being graded yet.
    if (
      state.grading !== 'all' &&
      (attempt?.status !== 'submitted' || attempt.gradingStatus !== state.grading)
    )
      return false;
    if (state.result !== 'all' && (!attempt || attemptResult(attempt) !== state.result)) return false;
    if (words.length === 0) return true;
    const text = fold(`${candidate.name}\n${candidate.email}\n${candidate.rollNumber}`);
    return words.every((word) => text.includes(word));
  });
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Ties keep the order of the API, which is by name. */
export function sortRows(rows: readonly ResultRow[], key: SortKey, dir: Direction): ResultRow[] {
  const valueOf: (row: ResultRow) => SortValue = COLUMNS[key];
  const sign = dir === 'asc' ? 1 : -1;
  return rows
    .map((row) => ({ row, value: valueOf(row) ?? null }))
    .sort((a, b) => {
      if (a.value === null || b.value === null) return Number(a.value === null) - Number(b.value === null);
      return (
        sign *
        (typeof a.value === 'string' || typeof b.value === 'string'
          ? collator.compare(String(a.value), String(b.value))
          : a.value - b.value)
      );
    })
    .map((entry) => entry.row);
}

export function listRows(rows: readonly ResultRow[], state: ListState): ResultRow[] {
  return sortRows(filterRows(rows, state), state.sort, state.dir);
}

/** First click on a number shows the highest first, which is what people look for; names start at A. */
export function nextSort(state: ListState, key: SortKey): Pick<ListState, 'sort' | 'dir' | 'page'> {
  if (state.sort === key) return { sort: key, dir: state.dir === 'asc' ? 'desc' : 'asc', page: 1 };
  return { sort: key, dir: key === 'name' || key === 'status' ? 'asc' : 'desc', page: 1 };
}

/**
 * The attempts to step through from a candidate report: the filtered list in its order. When the open
 * attempt is not part of it (an old link, or its state changed), the whole list is used instead.
 */
export function attemptOrder(rows: readonly ResultRow[], state: ListState, attemptId: number): number[] {
  const ids = (list: ResultRow[]) => list.flatMap((row) => row.attempt?.id ?? []);
  const filtered = ids(listRows(rows, state));
  return filtered.includes(attemptId) ? filtered : ids(sortRows(rows, state.sort, state.dir));
}
