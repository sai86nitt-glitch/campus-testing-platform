/** Collects every written answer that waits for marks, across all submitted attempts of a test. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AnswerReview,
  AttemptReport,
  Candidate,
  ResultRow,
  SubjectiveQuestion,
} from '../../../../../shared/types';
import { api } from '../../../lib/api';
import { questionLabel } from './wording';

export interface WrittenAnswer {
  answerId: number;
  attemptId: number;
  candidate: Candidate;
  question: SubjectiveQuestion;
  /** Position of the question in the report, for "Question 7". */
  questionNumber: number;
  text: string;
  timeSpentMs: number;
  /** Null until marked. */
  score: number | null;
  comment: string;
}

/** A program the grader gave up on: it needs marks too, but in the report, where its results are. */
export interface FailedProgram {
  attemptId: number;
  candidateName: string;
  title: string;
}

interface AttemptAnswers {
  written: WrittenAnswer[];
  failed: FailedProgram[];
}

export function extractAnswers(report: AttemptReport): AttemptAnswers {
  const { candidate, attempt } = report;
  const written: WrittenAnswer[] = [];
  const failed: FailedProgram[] = [];
  report.answers.forEach((answer, index) => {
    if (answer.score !== null || attempt.status !== 'submitted') return;
    const { question, response } = answer;
    if (question.type === 'subjective' && response?.type === 'subjective') {
      written.push({
        answerId: answer.answerId,
        attemptId: attempt.id,
        candidate,
        question,
        questionNumber: index + 1,
        text: response.text,
        timeSpentMs: answer.timeSpentMs,
        score: null,
        comment: answer.graderComment,
      });
    } else if (question.type === 'coding' && !answer.gradingPending) {
      failed.push({ attemptId: attempt.id, candidateName: candidate.name, title: questionLabel(question) });
    }
  });
  return { written, failed };
}

/** By question first, so that one question is marked for all candidates in a row; then in the given order. */
export function queueOrder(
  answers: readonly WrittenAnswer[],
  attemptIds: readonly number[],
): WrittenAnswer[] {
  const rank = new Map(attemptIds.map((id, index) => [id, index]));
  const candidateRank = (answer: WrittenAnswer) => rank.get(answer.attemptId) ?? Number.MAX_SAFE_INTEGER;
  return [...answers].sort(
    (a, b) => a.questionNumber - b.questionNumber || candidateRank(a) - candidateRank(b),
  );
}

/** The next answer without marks after `answerId`, starting over from the top for the ones skipped. */
export function nextUnmarked(queue: readonly WrittenAnswer[], answerId: number): WrittenAnswer | null {
  const start = queue.findIndex((answer) => answer.answerId === answerId) + 1;
  const isOpen = (answer: WrittenAnswer) => answer.score === null && answer.answerId !== answerId;
  return queue.slice(start).find(isOpen) ?? queue.slice(0, start).find(isOpen) ?? null;
}

/** Requests at a time. A drive of 300 candidates loads in seconds without holding up the server. */
const PARALLEL_REQUESTS = 4;

/**
 * There is no route that lists open answers, so the reports of all attempts with open marks are read once,
 * a few at a time. Marking can start with the first ones. Attempts submitted meanwhile are added.
 */
export function useWrittenAnswers(rows: readonly ResultRow[]) {
  const [loaded, setLoaded] = useState<ReadonlyMap<number, AttemptAnswers>>(new Map());
  const [failures, setFailures] = useState<ReadonlyMap<number, unknown>>(new Map());
  const [round, setRound] = useState(0);
  const done = useRef(new Set<number>());

  // Includes attempts whose code is still being graded: their written answers can be marked already.
  const openIds = useMemo(
    () =>
      rows.flatMap(({ attempt }) =>
        attempt?.status === 'submitted' && attempt.gradingStatus !== 'complete' ? [attempt.id] : [],
      ),
    [rows],
  );
  const idsKey = openIds.join(',');

  useEffect(() => {
    const controller = new AbortController();
    const waiting = idsKey
      .split(',')
      .filter(Boolean)
      .map(Number)
      .filter((id) => !done.current.has(id));
    const work = async () => {
      for (let id = waiting.shift(); id !== undefined; id = waiting.shift()) {
        const attemptId = id;
        try {
          const report = await api('GET /api/admin/attempts/:id', {
            params: { id: attemptId },
            signal: controller.signal,
          });
          if (controller.signal.aborted) return;
          done.current.add(attemptId);
          setLoaded((old) => new Map(old).set(attemptId, extractAnswers(report)));
        } catch (error) {
          if (controller.signal.aborted) return;
          setFailures((old) => new Map(old).set(attemptId, error));
        }
      }
    };
    for (let i = 0; i < PARALLEL_REQUESTS; i += 1) void work();
    return () => controller.abort();
  }, [idsKey, round]);

  const order = useMemo(() => rows.flatMap(({ attempt }) => attempt?.id ?? []), [rows]);
  const queue = useMemo(
    () =>
      queueOrder(
        [...loaded.values()].flatMap((answers) => answers.written),
        order,
      ),
    [loaded, order],
  );
  const failedPrograms = useMemo(() => [...loaded.values()].flatMap((answers) => answers.failed), [loaded]);

  const setMarks = useCallback((attemptId: number, answer: AnswerReview) => {
    setLoaded((old) => {
      const attempt = old.get(attemptId);
      if (!attempt) return old;
      const written = attempt.written.map((entry) =>
        entry.answerId === answer.answerId
          ? { ...entry, score: answer.score, comment: answer.graderComment }
          : entry,
      );
      return new Map(old).set(attemptId, { ...attempt, written });
    });
  }, []);

  const retry = () => {
    setFailures(new Map());
    setRound((n) => n + 1);
  };

  const settled = openIds.filter((id) => loaded.has(id) || failures.has(id)).length;
  return {
    queue,
    failedPrograms,
    setMarks,
    /** Attempts read so far out of all with open marks. */
    progress: { settled, total: openIds.length },
    loading: settled < openIds.length,
    failures,
    retry,
  };
}
