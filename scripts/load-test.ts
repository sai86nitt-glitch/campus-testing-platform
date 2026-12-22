/**
 * Simulates a drive against a running server and reports latencies, errors and grading time.
 *
 *   npx tsx scripts/load-test.ts --base http://localhost:3000 --email admin@example.com --password admin12345 \
 *        --candidates 300 --minutes 2 --heartbeat 15
 *
 * It signs in as an admin, creates and publishes its own test (3 MCQ, 1 written, 1 coding question), then
 * for every simulated candidate: register → start → sync on the heartbeat interval (answers, time spent and
 * an occasional proctoring event) → submit, all candidates submitting within the same few seconds. Finally
 * it waits until every coding answer has been graded.
 *
 * Everything goes through the public HTTP API, exactly as browsers do. All candidates come from one IP, so
 * the per-IP rate limits (1000 registrations / 15 min) cap a single run at about 1000 candidates.
 */
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import type { RouteBody, RouteKey, RouteResponse } from '../shared/api';
import type { ClientInfo, ExamPayload, QuestionInput, SyncRequest } from '../shared/types';

const { values: args } = parseArgs({
  options: {
    base: { type: 'string', default: 'http://localhost:3000' },
    email: { type: 'string', default: 'admin@example.com' },
    password: { type: 'string', default: 'admin12345' },
    candidates: { type: 'string', default: '100' },
    minutes: { type: 'string', default: '1' },
    heartbeat: { type: 'string', default: '15' },
    keep: { type: 'boolean', default: false },
  },
});
const BASE = args.base!.replace(/\/+$/, '');
const CANDIDATES = Number(args.candidates);
const DURATION_MS = Number(args.minutes) * 60_000;
const HEARTBEAT_MS = Number(args.heartbeat) * 1000;

const latencies = new Map<string, number[]>();
const errors = new Map<string, number>();
let cookie = '';

async function call<K extends RouteKey>(
  key: K,
  options: { params?: Record<string, string | number>; body?: RouteBody<K>; token?: string } = {},
): Promise<RouteResponse<K>> {
  const [method, template] = key.split(' ') as [string, string];
  const path = template.replace(/:(\w+)/g, (_, name: string) =>
    encodeURIComponent(String(options.params?.[name])),
  );
  const started = performance.now();
  let status = 0;
  try {
    const res = await fetch(BASE + path, {
      method,
      headers: {
        ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
        ...(cookie && path.startsWith('/api/admin') ? { cookie } : {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    status = res.status;
    const setCookie = res.headers.get('set-cookie');
    if (setCookie && path.startsWith('/api/admin')) cookie = setCookie.split(';')[0]!;
    const text = await res.text();
    if (!res.ok) throw new Error(`${key} → ${res.status} ${text.slice(0, 200)}`);
    return JSON.parse(text) as RouteResponse<K>;
  } catch (error) {
    errors.set(`${key} [${status || 'network'}]`, (errors.get(`${key} [${status || 'network'}]`) ?? 0) + 1);
    throw error;
  } finally {
    const list = latencies.get(key) ?? [];
    list.push(performance.now() - started);
    latencies.set(key, list);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const CLIENT_INFO: ClientInfo = {
  userAgent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  platform: 'Win32',
  language: 'en-IN',
  timeZone: 'Asia/Kolkata',
  screenWidth: 1920,
  screenHeight: 1080,
  viewportWidth: 1920,
  viewportHeight: 1080,
  devicePixelRatio: 1,
  isExtended: false,
  touchPoints: 0,
};

const QUESTIONS: QuestionInput[] = [
  {
    type: 'mcq',
    body: 'Load test: 2 + 2 = ?',
    marks: 1,
    options: [{ text: '3' }, { text: '4' }, { text: '5' }],
    correctOptionIndexes: [1],
  },
  {
    type: 'mcq',
    body: 'Load test: pick the even numbers',
    marks: 2,
    options: [{ text: '1' }, { text: '2' }, { text: '4' }],
    correctOptionIndexes: [1, 2],
  },
  {
    type: 'mcq',
    body: 'Load test: capital of India?',
    marks: 1,
    negativeMarks: 0.25,
    options: [{ text: 'Mumbai' }, { text: 'New Delhi' }],
    correctOptionIndexes: [1],
  },
  { type: 'subjective', body: 'Load test: describe yourself in two lines.', marks: 5 },
  {
    type: 'coding',
    title: 'Sum two numbers',
    body: 'Read two integers and print their sum.',
    marks: 10,
    starterCode: '',
    timeLimitMs: 5000,
    testCases: [
      { input: '1 2\n', expectedOutput: '3\n', isSample: true },
      { input: '5 7\n', expectedOutput: '12\n', isSample: false },
      { input: '-3 3\n', expectedOutput: '0\n', isSample: false },
      { input: '100000 1\n', expectedOutput: '100001\n', isSample: false },
    ],
  },
];

async function simulateCandidate(index: number, shareToken: string, submitAt: number): Promise<void> {
  const { inviteToken } = await call('POST /api/public/tests/:shareToken/register', {
    params: { shareToken },
    body: {
      name: `Load Candidate ${index}`,
      email: `load-${index}-${randomUUID().slice(0, 8)}@example.com`,
      rollNumber: `L${index}`,
      college: 'Load Test College',
    },
  });
  await call('GET /api/candidate/:inviteToken', { params: { inviteToken } });
  const { attemptToken, exam } = await call('POST /api/candidate/:inviteToken/start', {
    params: { inviteToken },
    body: { clientInfo: CLIENT_INFO },
  });
  const seqs = new Map<number, number>();
  const spent: Record<number, number> = {};
  let tick = 0;
  const buildSync = (payload: ExamPayload, final: boolean): SyncRequest => {
    const question = payload.questions[tick % payload.questions.length]!;
    const seq = (seqs.get(question.id) ?? 0) + 1;
    seqs.set(question.id, seq);
    spent[question.id] = (spent[question.id] ?? 0) + HEARTBEAT_MS;
    const response =
      question.type === 'mcq'
        ? {
            type: 'mcq' as const,
            selectedOptionIds: question.multiSelect
              ? question.options.slice(1).map((o) => o.id)
              : [question.options[(index + tick) % question.options.length]!.id],
          }
        : question.type === 'subjective'
          ? {
              type: 'subjective' as const,
              text: `Answer from candidate ${index}, revision ${tick}. `.repeat(8),
            }
          : {
              type: 'coding' as const,
              // One in four candidates submits a wrong program, one in twenty an endless loop.
              code:
                index % 20 === 7
                  ? 'while True:\n    pass\n'
                  : index % 4 === 3
                    ? 'a, b = map(int, input().split())\nprint(a - b)\n'
                    : `a, b = map(int, input().split())\nprint(a + b)\n# revision ${tick}\n`,
            };
    return {
      clientNow: Date.now(),
      currentQuestionId: question.id,
      answers: [{ questionId: question.id, response, flagged: false, visited: true, seq }],
      timeSpentMs: { ...spent },
      events:
        !final && tick % 7 === 3 && index % 5 === 0
          ? [
              {
                id: randomUUID(),
                type: 'tab_switch',
                clientTime: Date.now() - 4000,
                durationMs: 4000,
                questionId: question.id,
              },
            ]
          : [],
    };
  };
  // Spread candidates over the heartbeat interval like real, unsynchronised browsers.
  await sleep(Math.random() * HEARTBEAT_MS);
  while (Date.now() + HEARTBEAT_MS < submitAt) {
    const sync = await call('POST /api/attempt/sync', { token: attemptToken, body: buildSync(exam, false) });
    if (sync.status === 'submitted') return;
    tick += 1;
    await sleep(HEARTBEAT_MS);
  }
  // Make sure the coding question has an answer, then everyone submits at (almost) the same moment.
  tick = exam.questions.findIndex((q) => q.type === 'coding');
  await sleep(Math.max(0, submitAt - Date.now()) + Math.random() * 3000);
  await call('POST /api/attempt/submit', { token: attemptToken, body: buildSync(exam, true) });
}

function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;
}

console.log(
  `Load test: ${CANDIDATES} candidates, ${args.minutes} min, heartbeat ${args.heartbeat}s → ${BASE}`,
);
await call('POST /api/admin/auth/login', { body: { email: args.email!, password: args.password! } });
const { test } = await call('POST /api/admin/tests', {
  body: {
    title: `Load test ${new Date().toISOString()}`,
    durationMinutes: Math.max(5, Math.ceil(Number(args.minutes)) + 5),
  },
});
await call('POST /api/admin/tests/:id/questions/bulk', {
  params: { id: test.id },
  body: { questions: QUESTIONS },
});
await call('POST /api/admin/tests/:id/status', { params: { id: test.id }, body: { status: 'published' } });

const startedAt = Date.now();
const submitAt = startedAt + DURATION_MS;
const outcomes = await Promise.allSettled(
  Array.from({ length: CANDIDATES }, async (_, i) => {
    await sleep((i / CANDIDATES) * Math.min(20_000, DURATION_MS / 3)); // students arrive over a few seconds
    await simulateCandidate(i + 1, test.shareToken, submitAt);
  }),
);
const failed = outcomes.filter((o) => o.status === 'rejected');
console.log(`Candidates finished: ${CANDIDATES - failed.length} ok, ${failed.length} failed`);
for (const f of failed.slice(0, 5)) console.log('  ', (f as PromiseRejectedResult).reason?.message ?? f);

const gradingStarted = Date.now();
let pending = -1;
for (;;) {
  const results = await call('GET /api/admin/tests/:id/results', { params: { id: test.id } });
  pending = results.stats.gradingPending;
  if (pending === 0 && results.stats.inProgress === 0) {
    console.log(
      `All submitted: ${results.stats.submitted}; grading queue drained ${((Date.now() - gradingStarted) / 1000).toFixed(1)} s after the last submit; ` +
        `average ${results.stats.averagePercent}% ; needs review ${results.stats.needsReview}`,
    );
    break;
  }
  if (Date.now() - gradingStarted > 30 * 60_000) {
    console.log(`Gave up waiting for grading: ${pending} attempts still pending`);
    break;
  }
  await sleep(2000);
}

console.log(
  '\nRoute'.padEnd(52),
  'count'.padStart(7),
  'p50 ms'.padStart(9),
  'p95 ms'.padStart(9),
  'p99 ms'.padStart(9),
  'max ms'.padStart(9),
);
for (const [key, list] of latencies) {
  const sorted = [...list].sort((a, b) => a - b);
  console.log(
    key.padEnd(51),
    String(sorted.length).padStart(7),
    percentile(sorted, 50).toFixed(1).padStart(9),
    percentile(sorted, 95).toFixed(1).padStart(9),
    percentile(sorted, 99).toFixed(1).padStart(9),
    sorted[sorted.length - 1]!.toFixed(1).padStart(9),
  );
}
if (errors.size) {
  console.log('\nErrors:');
  for (const [key, count] of errors) console.log(`  ${key}: ${count}`);
} else {
  console.log('\nNo request errors.');
}

if (!args.keep) {
  await call('DELETE /api/admin/tests/:id', { params: { id: test.id } });
  console.log('Removed the load-test data (pass --keep to keep it).');
}
