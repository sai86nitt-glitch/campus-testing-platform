/**
 * Fills the database with a realistic demo test so the console can be explored without running a drive:
 * questions of every type, candidates in every state, proctoring events, graded code and manual marks.
 *
 *   npm run seed:demo            (uses DATA_DIR / DB_PATH like the server; safe to run more than once —
 *                                 each run adds another demo test)
 *
 * Development helper only: it reuses the seeding utilities of the test-suite.
 */
import { bootstrapAdmin } from '../server/auth/service';
import { loadConfig } from '../server/config';
import type { AppContext } from '../server/context';
import { openDatabase } from '../server/db';
import { consoleLogger } from '../server/lib/logger';
import { recomputeAttemptScore, startGrader } from '../server/modules/grading';
import { finalizeAttempt } from '../server/modules/lifecycle';
import { PythonPool } from '../server/sandbox/pool';
import { seedAnswer, seedAttempt, seedCandidate, seedEvent, seedQuestion, seedTest } from '../server/testing';
import type { SubmitReason } from '../shared/constants';
import type { ProctorEventType } from '../shared/proctor';
import type { McqQuestion, Question } from '../shared/types';

const MIN = 60_000;
const config = loadConfig();
const db = openDatabase(config.dbPath);
const pool = new PythonPool({ wasmPath: config.pythonWasmPath, size: config.graderConcurrency });
const realNow = Date.now();
let clock = realNow;
const ctx: AppContext = {
  config,
  db,
  now: () => clock,
  python: pool,
  logger: consoleLogger,
  kickGrader: () => {},
};

await bootstrapAdmin(ctx);
await pool.init();

const test = seedTest(ctx, {
  title: 'Campus Hiring 2026 — Aptitude & Python (Demo)',
  description:
    'Demo assessment: aptitude and CS fundamentals (MCQ), two short written answers and two Python problems.',
  instructions: [
    '### Before you start',
    '- The test has **10 questions** in three sections and lasts **45 minutes**.',
    '- MCQs in the Aptitude section carry **negative marks** for wrong answers.',
    '- Coding questions are in **Python 3.12**. Use **Run** to try your code against the sample cases.',
    '- You can move between questions freely and change answers until you submit.',
    '',
    'Good luck!',
  ].join('\n'),
  durationMinutes: 45,
  passPercent: 40,
  settings: { candidateFields: { rollNumber: 'required', college: 'required', branch: 'optional' } },
});

const mcq = (
  section: string,
  body: string,
  options: string[],
  correct: number[],
  marks = 2,
  negativeMarks = 0,
) =>
  seedQuestion(ctx, test.id, {
    type: 'mcq',
    section,
    body,
    marks,
    negativeMarks,
    options: options.map((text) => ({ text })),
    correctOptionIndexes: correct,
  }) as McqQuestion;

const q1 = mcq(
  'Aptitude',
  'A train 150 m long passes a pole in 15 seconds. What is its speed in km/h?',
  ['30', '36', '45', '54'],
  [1],
  2,
  0.5,
);
const q2 = mcq(
  'Aptitude',
  'If the ratio of boys to girls in a class is **3 : 2** and there are 40 students, how many girls are there?',
  ['12', '16', '20', '24'],
  [1],
  2,
  0.5,
);
const q3 = mcq(
  'Aptitude',
  'Find the next number in the series: `2, 6, 12, 20, 30, ?`',
  ['36', '40', '42', '56'],
  [2],
  2,
  0.5,
);
const q4 = mcq(
  'CS Fundamentals',
  'What is the worst-case time complexity of binary search on a sorted array of `n` elements?',
  ['O(1)', 'O(log n)', 'O(n)', 'O(n log n)'],
  [1],
);
const q5 = mcq(
  'CS Fundamentals',
  'Which of the following are **immutable** types in Python? (Select all that apply)',
  ['list', 'tuple', 'str', 'dict', 'frozenset'],
  [1, 2, 4],
  3,
);
const q6 = mcq(
  'CS Fundamentals',
  'What does this code print?\n\n```python\nx = [1, 2, 3]\ny = x\ny.append(4)\nprint(len(x))\n```',
  ['3', '4', 'It raises an error', '7'],
  [1],
);
const q7 = seedQuestion(ctx, test.id, {
  type: 'subjective',
  section: 'CS Fundamentals',
  body: 'Explain the difference between a **process** and a **thread**. When would you prefer threads?',
  marks: 5,
  maxWords: 150,
  modelAnswer:
    'A process is an independent program in execution with its own address space; threads are lightweight units inside a process that share its memory. Threads suit I/O-bound concurrency and shared state with low switching cost.',
});
const q8 = seedQuestion(ctx, test.id, {
  type: 'subjective',
  section: 'CS Fundamentals',
  body: 'What is a **primary key** in a relational database? Give one example.',
  marks: 5,
  maxWords: 100,
  modelAnswer:
    'A column (or set of columns) that uniquely identifies each row and cannot be NULL, e.g. roll_number in a students table.',
});
const sumSolution =
  'n = int(input())\nnums = list(map(int, input().split()))\nprint(sum(x for x in nums if x % 2 == 0))\n';
const q9 = seedQuestion(ctx, test.id, {
  type: 'coding',
  section: 'Coding',
  title: 'Sum of even numbers',
  body: 'The first line contains an integer `n`. The second line contains `n` space-separated integers.\n\nPrint the **sum of the even numbers**.\n\n**Example**\n\n```\nInput\n5\n1 2 3 4 6\n\nOutput\n12\n```',
  marks: 10,
  starterCode: 'n = int(input())\nnums = list(map(int, input().split()))\n# write your code here\n',
  referenceSolution: sumSolution,
  timeLimitMs: 3000,
  testCases: [
    { input: '5\n1 2 3 4 6\n', expectedOutput: '12\n', isSample: true },
    { input: '3\n1 3 5\n', expectedOutput: '0\n', isSample: true },
    { input: '4\n-2 -4 7 10\n', expectedOutput: '4\n', isSample: false },
    { input: '1\n1000000\n', expectedOutput: '1000000\n', isSample: false },
  ],
});
const palindromeSolution =
  's = input()\nt = "".join(ch.lower() for ch in s if ch.isalnum())\nprint("YES" if t == t[::-1] else "NO")\n';
const q10 = seedQuestion(ctx, test.id, {
  type: 'coding',
  section: 'Coding',
  title: 'Palindrome check',
  body: 'Read one line of text. Ignoring case and every character that is not a letter or digit, print `YES` if it reads the same forwards and backwards, otherwise `NO`.',
  marks: 15,
  starterCode: 's = input()\n',
  referenceSolution: palindromeSolution,
  timeLimitMs: 3000,
  testCases: [
    { input: 'Madam\n', expectedOutput: 'YES\n', isSample: true },
    { input: 'Hello\n', expectedOutput: 'NO\n', isSample: true },
    { input: 'A man, a plan, a canal: Panama\n', expectedOutput: 'YES\n', isSample: false, weight: 2 },
    { input: 'No lemon, no melon!\n', expectedOutput: 'YES\n', isSample: false, weight: 2 },
    { input: '12321\n', expectedOutput: 'YES\n', isSample: false },
    { input: 'ab\n', expectedOutput: 'NO\n', isSample: false },
  ],
});
const mcqs = [q1, q2, q3, q4, q5, q6];

type Level = 'strong' | 'good' | 'average' | 'weak';
interface Persona {
  name: string;
  college: string;
  branch: string;
  state: 'not_started' | 'in_progress' | 'submitted';
  level?: Level;
  /** Minutes before "now" at which the attempt started. */
  startedAgo?: number;
  /** Minutes the attempt lasted (submitted attempts). */
  took?: number;
  reason?: SubmitReason;
  events?: { type: ProctorEventType; at: number; seconds?: number | null; meta?: Record<string, unknown> }[];
  quiet?: boolean;
}

const personas: Persona[] = [
  {
    name: 'Aarav Sharma',
    college: 'NIT Trichy',
    branch: 'CSE',
    state: 'submitted',
    level: 'strong',
    startedAgo: 190,
    took: 38,
  },
  {
    name: 'Diya Nair',
    college: 'NIT Trichy',
    branch: 'ECE',
    state: 'submitted',
    level: 'good',
    startedAgo: 185,
    took: 44,
    events: [{ type: 'tab_switch', at: 12, seconds: 6 }],
  },
  {
    name: 'Kabir Mehta',
    college: 'PSG Tech',
    branch: 'IT',
    state: 'submitted',
    level: 'good',
    startedAgo: 180,
    took: 21,
    reason: 'violation_limit',
    events: [
      { type: 'tab_switch', at: 4, seconds: 35 },
      { type: 'paste_blocked', at: 5, meta: { length: 412 } },
      { type: 'fullscreen_exit', at: 9, seconds: 14 },
      { type: 'tab_switch', at: 13, seconds: 48 },
      { type: 'focus_lost', at: 17, seconds: 22 },
      { type: 'tab_switch', at: 20, seconds: 30 },
    ],
  },
  {
    name: 'Meera Iyer',
    college: 'PSG Tech',
    branch: 'CSE',
    state: 'submitted',
    level: 'average',
    startedAgo: 178,
    took: 45,
    reason: 'time_expired',
  },
  {
    name: 'Rohan Gupta',
    college: 'VIT Vellore',
    branch: 'CSE',
    state: 'submitted',
    level: 'average',
    startedAgo: 170,
    took: 40,
    events: [
      { type: 'multiple_monitors', at: 15, seconds: 40 },
      { type: 'copy_blocked', at: 22, meta: { length: 96 } },
    ],
  },
  {
    name: 'Sneha Reddy',
    college: 'VIT Vellore',
    branch: 'EEE',
    state: 'submitted',
    level: 'weak',
    startedAgo: 165,
    took: 31,
    events: [{ type: 'focus_lost', at: 8, seconds: 3 }],
  },
  {
    name: 'Vikram Singh',
    college: 'SSN College',
    branch: 'CSE',
    state: 'submitted',
    level: 'strong',
    startedAgo: 160,
    took: 35,
  },
  {
    name: 'Ananya Das',
    college: 'SSN College',
    branch: 'IT',
    state: 'in_progress',
    level: 'good',
    startedAgo: 18,
  },
  {
    name: 'Farhan Ali',
    college: 'SSN College',
    branch: 'MECH',
    state: 'in_progress',
    level: 'average',
    startedAgo: 30,
    quiet: true,
    events: [{ type: 'tab_switch', at: 10, seconds: null }],
  },
  { name: 'Lakshmi Menon', college: 'NIT Trichy', branch: 'CSE', state: 'not_started' },
  { name: 'Nikhil Joshi', college: 'PSG Tech', branch: 'ECE', state: 'not_started' },
  { name: 'Pooja Verma', college: 'VIT Vellore', branch: 'CSE', state: 'not_started' },
];

const CODE: Record<Level, [string, string]> = {
  strong: [sumSolution, palindromeSolution],
  good: [sumSolution, 's = input().lower()\nprint("YES" if s == s[::-1] else "NO")\n'],
  average: [
    'n = int(input())\nnums = list(map(int, input().split()))\nprint(sum(nums))\n',
    's = input()\nprint("YES" if s == s[::-1] else "NO")\n',
  ],
  weak: ['n = int(input())\nnums = input().split()\nprint(sum(nums))\n', ''],
};
const ESSAY: Record<Level, [string, string]> = {
  strong: [
    'A process is a running program with its own memory space and resources. A thread is a path of execution inside a process; threads of one process share memory, so they are cheaper to create and switch. I would use threads for I/O-bound work such as handling many network requests.',
    'A primary key uniquely identifies each row in a table and cannot be NULL. Example: the roll_number column in a students table.',
  ],
  good: [
    'Processes have separate memory, threads share the memory of their process. Threads are lighter and good for concurrent tasks.',
    'It is the unique identifier of a row, like an employee id.',
  ],
  average: [
    'A thread is a small process. Process is heavy and thread is light.',
    'Primary key is the main column of the table.',
  ],
  weak: ['Process and thread are both used for running programs.', ''],
};
/** How many of the six MCQs each level gets right; the rest are answered wrongly or left blank. */
const MCQ_CORRECT: Record<Level, number> = { strong: 6, good: 5, average: 3, weak: 2 };

function wrongSelection(q: McqQuestion): string[] {
  const wrong = q.config.options.find((o) => !q.config.correctOptionIds.includes(o.id));
  return wrong ? [wrong.id] : [];
}

function answerAll(attemptId: number, level: Level, upTo: number): void {
  const all: Question[] = [...mcqs, q7, q8, q9, q10];
  all.slice(0, upTo).forEach((q, index) => {
    const timeSpentMs = (60 + ((index * 37) % 150)) * 1000;
    if (q.type === 'mcq') {
      const correct = index < MCQ_CORRECT[level];
      const skip = !correct && index % 2 === 1;
      seedAnswer(
        ctx,
        attemptId,
        q.id,
        skip
          ? null
          : { type: 'mcq', selectedOptionIds: correct ? q.config.correctOptionIds : wrongSelection(q) },
        {
          timeSpentMs,
          flagged: index === 4 && level !== 'strong',
        },
      );
    } else if (q.type === 'subjective') {
      const text = ESSAY[level][q.id === q7.id ? 0 : 1];
      seedAnswer(ctx, attemptId, q.id, text ? { type: 'subjective', text } : null, {
        timeSpentMs: timeSpentMs * 2,
      });
    } else {
      const code = CODE[level][q.id === q9.id ? 0 : 1];
      seedAnswer(ctx, attemptId, q.id, code ? { type: 'coding', code } : null, {
        timeSpentMs: timeSpentMs * 4,
      });
    }
  });
}

const links: string[] = [];
const origin = config.baseUrl ?? `http://localhost:${config.port}`;
let index = 0;
for (const p of personas) {
  index += 1;
  clock = realNow - 200 * MIN;
  const candidate = seedCandidate(ctx, test.id, {
    name: p.name,
    email: `${p.name.toLowerCase().replace(/[^a-z]+/g, '.')}@example.edu`,
    rollNumber: `21${p.branch}${String(100 + index)}`,
    college: p.college,
    branch: p.branch,
    source: index % 3 === 0 ? 'invited' : 'self',
  });
  if (p.state === 'not_started') {
    links.push(`${p.name}: ${origin}/c/${candidate.invite_token}`);
    continue;
  }
  const startedAt = realNow - p.startedAgo! * MIN;
  clock = startedAt;
  const { attempt } = seedAttempt(ctx, candidate, { startedAt, ip: `10.20.${index}.${40 + index}` });
  seedEvent(ctx, attempt.id, 'started', { occurredAt: startedAt });
  for (const e of p.events ?? []) {
    seedEvent(ctx, attempt.id, e.type, {
      occurredAt: startedAt + e.at * MIN,
      durationMs: e.seconds == null ? null : e.seconds * 1000,
      questionId: mcqs[e.at % mcqs.length]!.id,
      meta: e.meta,
    });
  }
  if (p.state === 'in_progress') {
    answerAll(attempt.id, p.level!, p.quiet ? 3 : 5);
    const lastSeen = p.quiet ? startedAt + 10 * MIN : realNow - 5_000;
    db.prepare('UPDATE attempts SET last_heartbeat_at = ?, current_question_id = ? WHERE id = ?').run(
      lastSeen,
      mcqs[3]!.id,
      attempt.id,
    );
    // As a real start does: the maximum is known from the first minute, the score only after submitting.
    recomputeAttemptScore(ctx, attempt.id);
    links.push(`${p.name} (in progress): ${origin}/c/${candidate.invite_token}`);
    continue;
  }
  answerAll(attempt.id, p.level!, p.reason === 'violation_limit' ? 7 : 10);
  const submittedAt = startedAt + p.took! * MIN;
  db.prepare('UPDATE attempts SET last_heartbeat_at = ? WHERE id = ?').run(submittedAt - 4_000, attempt.id);
  clock = submittedAt;
  finalizeAttempt(ctx, attempt.id, p.reason ?? 'candidate', submittedAt);
}

clock = realNow;
console.log('Grading the submitted code (this runs real Python in the sandbox)…');
const grader = startGrader(ctx);
ctx.kickGrader();
await grader.whenIdle();
await grader.stop();

// Mark the written answers of the first four submitted candidates; the rest stay "needs review".
const admin = db.prepare('SELECT id FROM admins ORDER BY id LIMIT 1').get() as { id: number } | undefined;
const toMark = db
  .prepare(
    `SELECT a.id, a.attempt_id, q.marks, a.response FROM answers a
       JOIN questions q ON q.id = a.question_id
       JOIN attempts t ON t.id = a.attempt_id
      WHERE t.test_id = ? AND q.type = 'subjective' AND a.auto_score IS NULL AND t.status = 'submitted'
      ORDER BY t.id LIMIT 8`,
  )
  .all(test.id) as { id: number; attempt_id: number; marks: number; response: string | null }[];
for (const row of toMark) {
  const length = row.response ? ((JSON.parse(row.response) as { text?: string }).text?.length ?? 0) : 0;
  const score = Math.min(row.marks, Math.round((length / 60) * 2) / 2);
  db.prepare(
    'UPDATE answers SET manual_score = ?, graded_by = ?, graded_at = ?, grader_comment = ? WHERE id = ?',
  ).run(
    score,
    admin?.id ?? null,
    realNow,
    score >= row.marks ? 'Clear and complete.' : 'Partly correct — missing detail.',
    row.id,
  );
  recomputeAttemptScore(ctx, row.attempt_id);
}

await pool.close();
db.close();

console.log(`\nDemo test created: "${test.title}"`);
console.log(`  Admin console : ${origin}/admin  (development sign-in: admin@example.com / admin12345)`);
console.log(`  Share link    : ${origin}/t/${test.share_token}`);
console.log('  Personal links of candidates who can still take the test:');
for (const link of links) console.log(`    ${link}`);
