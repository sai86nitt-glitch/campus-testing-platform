/**
 * The localStorage mirror of work the server has not confirmed yet: changed answers, time per question and
 * proctor events. A reload, a crash or an accidental tab close then loses nothing.
 *
 * One key per attempt. What comes back from storage is treated as untrusted input: anything that the server
 * would reject (and that would therefore stop the session) is dropped while loading.
 *
 * The attempt token is never written here.
 */
import { LIMITS } from '../../../../../../shared/constants';
import { isClientEventType } from '../../../../../../shared/proctor';
import type { AnswerResponse, ExamQuestion, ProctorEventInput } from '../../../../../../shared/types';
import type { StorageLike } from './types';

const KEY_PREFIX = 'ctp:exam:';
const VERSION = 1;
/** Mirrors of other attempts are removed after this long: no attempt runs longer, and a shared lab computer
 * must not keep a previous candidate's unsent answers around. */
const STALE_AFTER_MS = 48 * 3_600_000;
/** The schema's upper bounds. */
const MAX_TIME_MS = 48 * 3_600_000;
const MAX_DURATION_MS = 24 * 3_600_000;

export interface MirrorAnswer {
  response: AnswerResponse | null;
  flagged: boolean;
  visited: boolean;
  seq: number;
}

export interface MirrorEvent {
  event: ProctorEventInput;
  /** The server has stored an earlier record of this event (it has been counted already). */
  stored: boolean;
}

export interface MirrorData {
  currentQuestionId: number | null;
  /** By question id: only states the server has not acknowledged. */
  answers: Record<number, MirrorAnswer>;
  /** By question id: cumulative totals. */
  timeSpentMs: Record<number, number>;
  events: MirrorEvent[];
}

export interface Mirror {
  /** Null when there is nothing usable (no mirror, another attempt's mirror, corrupt data, no storage). */
  load(): MirrorData | null;
  /** False when the write failed (storage full, blocked or missing). */
  save(data: MirrorData, now: number): boolean;
  clear(): void;
}

export function mirrorKey(attemptId: number): string {
  return `${KEY_PREFIX}${attemptId}`;
}

const utf8 = new TextEncoder();
export function utf8Length(text: string): number {
  return utf8.encode(text).length;
}

/** Why a response cannot be sent for this question, or null when it can. */
export function responseProblem(
  question: ExamQuestion,
  response: AnswerResponse,
): 'type' | 'too_long' | null {
  if (response.type !== question.type) return 'type';
  if (response.type === 'mcq') {
    if (question.type !== 'mcq' || !Array.isArray(response.selectedOptionIds)) return 'type';
    const known = new Set(question.options.map((option) => option.id));
    const ids = response.selectedOptionIds;
    if (ids.some((id) => typeof id !== 'string' || !known.has(id))) return 'type';
    if (new Set(ids).size !== ids.length) return 'type';
    if (!question.multiSelect && ids.length > 1) return 'type';
    return null;
  }
  if (response.type === 'subjective') {
    if (typeof response.text !== 'string') return 'type';
    return response.text.length > LIMITS.subjectiveMaxChars ? 'too_long' : null;
  }
  if (typeof response.code !== 'string') return 'type';
  return utf8Length(response.code) > LIMITS.codeMaxBytes ? 'too_long' : null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isCount = (value: unknown, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max;

function cleanEvent(raw: unknown, questionIds: Set<number>): MirrorEvent | null {
  if (!isRecord(raw) || !isRecord(raw.event)) return null;
  const event = raw.event;
  if (typeof event.id !== 'string' || event.id.length < 8 || event.id.length > 64) return null;
  if (typeof event.type !== 'string' || !isClientEventType(event.type)) return null;
  if (typeof event.clientTime !== 'number' || !Number.isFinite(event.clientTime)) return null;
  const durationMs = isCount(event.durationMs, MAX_DURATION_MS) ? event.durationMs : null;
  const questionId =
    typeof event.questionId === 'number' && questionIds.has(event.questionId) ? event.questionId : null;
  let meta: Record<string, unknown> | null = null;
  if (isRecord(event.meta) && utf8Length(JSON.stringify(event.meta)) <= LIMITS.eventMetaMaxBytes) {
    meta = event.meta;
  }
  return {
    event: { id: event.id, type: event.type, clientTime: event.clientTime, durationMs, questionId, meta },
    stored: raw.stored === true,
  };
}

function clean(raw: Record<string, unknown>, questions: ExamQuestion[]): MirrorData {
  const byId = new Map(questions.map((question) => [question.id, question]));
  const questionIds = new Set(byId.keys());
  const data: MirrorData = { currentQuestionId: null, answers: {}, timeSpentMs: {}, events: [] };

  if (typeof raw.currentQuestionId === 'number' && questionIds.has(raw.currentQuestionId)) {
    data.currentQuestionId = raw.currentQuestionId;
  }
  if (isRecord(raw.answers)) {
    for (const [key, value] of Object.entries(raw.answers)) {
      const question = byId.get(Number(key));
      if (!question || !isRecord(value)) continue;
      if (!isCount(value.seq, Number.MAX_SAFE_INTEGER) || value.seq < 1) continue;
      const response = (value.response ?? null) as AnswerResponse | null;
      if (response !== null && (!isRecord(response) || responseProblem(question, response) !== null))
        continue;
      data.answers[question.id] = {
        response,
        flagged: value.flagged === true,
        visited: value.visited === true,
        seq: value.seq,
      };
    }
  }
  if (isRecord(raw.timeSpentMs)) {
    for (const [key, value] of Object.entries(raw.timeSpentMs)) {
      const id = Number(key);
      if (questionIds.has(id) && isCount(value, MAX_TIME_MS)) data.timeSpentMs[id] = value;
    }
  }
  if (Array.isArray(raw.events)) {
    const seen = new Set<string>();
    for (const item of raw.events.slice(-LIMITS.maxEventsPerAttempt)) {
      const event = cleanEvent(item, questionIds);
      if (!event || seen.has(event.event.id)) continue;
      seen.add(event.event.id);
      data.events.push(event);
    }
  }
  return data;
}

function parse(text: string | null): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

/** Removes mirrors of other attempts that are older than two days or unreadable. */
function sweep(storage: StorageLike, ownKey: string, now: number): void {
  try {
    const keys: string[] = [];
    for (let index = 0; index < (storage.length ?? 0); index += 1) {
      const key = storage.key?.(index);
      if (key && key.startsWith(KEY_PREFIX) && key !== ownKey) keys.push(key);
    }
    for (const key of keys) {
      const raw = parse(storage.getItem(key));
      const savedAt = raw && typeof raw.savedAt === 'number' ? raw.savedAt : null;
      if (savedAt === null || now - savedAt > STALE_AFTER_MS) storage.removeItem(key);
    }
  } catch {
    // Housekeeping only.
  }
}

export function createMirror(
  storage: StorageLike | null,
  attemptId: number,
  questions: ExamQuestion[],
  now: number,
): Mirror {
  const key = mirrorKey(attemptId);
  if (storage) sweep(storage, key, now);

  return {
    load() {
      if (!storage) return null;
      let text: string | null;
      try {
        text = storage.getItem(key);
      } catch {
        return null;
      }
      if (text === null) return null;
      const raw = parse(text);
      // A mirror that is unreadable, from another version or from another attempt is of no use to anyone.
      if (!raw || raw.v !== VERSION || raw.attemptId !== attemptId) {
        try {
          storage.removeItem(key);
        } catch {
          // Storage is read-only or gone.
        }
        return null;
      }
      return clean(raw, questions);
    },
    save(data, savedAt) {
      if (!storage) return false;
      try {
        storage.setItem(key, JSON.stringify({ v: VERSION, attemptId, savedAt, ...data }));
        return true;
      } catch {
        // Full, blocked by the browser's privacy settings, or gone: the session keeps working from memory.
        return false;
      }
    },
    clear() {
      try {
        storage?.removeItem(key);
      } catch {
        // Nothing to clean up then.
      }
    },
  };
}
