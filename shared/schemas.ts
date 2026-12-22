/**
 * zod schemas for every request body. The server validates with these; the web app may reuse them for
 * form validation. Output types line up with the interfaces in ./types.
 */
import { z } from 'zod';
import {
  ACCESS_MODES,
  ADMIN_ROLES,
  DIFFICULTIES,
  FIELD_MODES,
  IMPORT_MODES,
  LIMITS,
  PYTHON,
  TEST_STATUSES,
} from './constants';
import { CLIENT_EVENT_TYPES } from './proctor';

// ───────────────────────────── helpers ─────────────────────────────

const utf8Length = (s: string) => new TextEncoder().encode(s).length;
const hasAtMostTwoDecimals = (n: number) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-9;
/** Normalise line endings without touching leading whitespace (code, stdin, expected output). */
const normalizeNewlines = (s: string) => s.replace(/\r\n?/g, '\n');

const text = (max: number) =>
  z
    .string()
    .max(max)
    .transform((s) => s.trim());
const requiredText = (max: number, message = 'Required') =>
  z
    .string()
    .max(max)
    .transform((s) => s.trim())
    .refine((s) => s.length > 0, message);
const rawText = (max: number) => z.string().max(max).transform(normalizeNewlines);

export const emailSchema = z
  .string()
  .max(LIMITS.emailMaxChars)
  .transform((s) => s.trim().toLowerCase())
  .pipe(z.email('Enter a valid email address'));

export const idParamSchema = z.coerce.number().int().positive();

export const marksSchema = z
  .number()
  .positive('Marks must be greater than 0')
  .max(LIMITS.maxMarks)
  .refine(hasAtMostTwoDecimals, 'Use at most 2 decimal places');

const nonNegativeMarksSchema = z
  .number()
  .min(0)
  .max(LIMITS.maxMarks)
  .refine(hasAtMostTwoDecimals, 'Use at most 2 decimal places');

const epochMs = z.number().int().min(0).max(8.64e15);

// ───────────────────────────── admin auth ─────────────────────────────

const passwordSchema = z
  .string()
  .min(LIMITS.passwordMinChars, `Password must be at least ${LIMITS.passwordMinChars} characters`)
  .max(LIMITS.passwordMaxChars);

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(LIMITS.passwordMaxChars),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(LIMITS.passwordMaxChars),
  newPassword: passwordSchema,
});

export const createAdminSchema = z.object({
  email: emailSchema,
  name: requiredText(LIMITS.nameMaxChars),
  password: passwordSchema,
  role: z.enum(ADMIN_ROLES).default('admin'),
});

export const patchAdminSchema = z
  .object({
    name: requiredText(LIMITS.nameMaxChars),
    role: z.enum(ADMIN_ROLES),
    isActive: z.boolean(),
    password: passwordSchema,
  })
  .partial();

// ───────────────────────────── tests ─────────────────────────────

export const proctoringSettingsSchema = z.object({
  detectTabSwitch: z.boolean(),
  requireFullscreen: z.boolean(),
  blockMultipleMonitors: z.boolean(),
  blockCopyPaste: z.boolean(),
  desktopOnly: z.boolean(),
  maxViolations: z.number().int().min(0).max(100),
});

export const candidateFieldSettingsSchema = z.object({
  rollNumber: z.enum(FIELD_MODES),
  college: z.enum(FIELD_MODES),
  branch: z.enum(FIELD_MODES),
  phone: z.enum(FIELD_MODES),
});

export const testSettingsSchema = z.object({
  shuffleQuestions: z.boolean(),
  shuffleOptions: z.boolean(),
  candidateFields: candidateFieldSettingsSchema,
  proctoring: proctoringSettingsSchema,
});

const accessCodeSchema = z
  .string()
  .max(LIMITS.accessCodeMaxChars)
  .transform((s) => s.trim())
  .nullable()
  .transform((s) => (s ? s : null));

const testFields = {
  title: requiredText(LIMITS.titleMaxChars, 'Title is required'),
  description: text(LIMITS.descriptionMaxChars),
  instructions: text(LIMITS.instructionsMaxChars),
  durationMinutes: z.number().int().min(LIMITS.minDurationMinutes).max(LIMITS.maxDurationMinutes),
  accessMode: z.enum(ACCESS_MODES),
  accessCode: accessCodeSchema,
  startsAt: epochMs.nullable(),
  endsAt: epochMs.nullable(),
  passPercent: z.number().min(0).max(100).nullable(),
  settings: testSettingsSchema,
};

const windowIsOrdered = (v: { startsAt?: number | null; endsAt?: number | null }) =>
  v.startsAt == null || v.endsAt == null || v.endsAt > v.startsAt;
const windowMessage = { message: 'The end of the window must be after its start', path: ['endsAt'] };

export const testInputSchema = z
  .object({
    title: testFields.title,
    description: testFields.description.optional(),
    instructions: testFields.instructions.optional(),
    durationMinutes: testFields.durationMinutes,
    accessMode: testFields.accessMode.optional(),
    accessCode: testFields.accessCode.optional(),
    startsAt: testFields.startsAt.optional(),
    endsAt: testFields.endsAt.optional(),
    passPercent: testFields.passPercent.optional(),
    settings: testFields.settings.optional(),
  })
  .refine(windowIsOrdered, windowMessage);

export const testPatchSchema = z.object(testFields).partial().refine(windowIsOrdered, windowMessage);

export const testStatusSchema = z.object({ status: z.enum(TEST_STATUSES) });

// ───────────────────────────── questions ─────────────────────────────

const questionBase = {
  section: text(LIMITS.sectionMaxChars).optional(),
  title: text(LIMITS.questionTitleMaxChars).optional(),
  body: requiredText(LIMITS.questionBodyMaxChars, 'Question text is required'),
  marks: marksSchema,
  difficulty: z.enum(DIFFICULTIES).nullable().optional(),
  explanation: text(LIMITS.explanationMaxChars).optional(),
};

export const mcqQuestionInputSchema = z
  .object({
    ...questionBase,
    type: z.literal('mcq'),
    negativeMarks: nonNegativeMarksSchema.optional(),
    options: z
      .array(
        z.object({
          id: z.string().min(1).max(40).optional(),
          text: requiredText(LIMITS.optionMaxChars, 'Option text is required'),
        }),
      )
      .min(LIMITS.minOptions, `At least ${LIMITS.minOptions} options are required`)
      .max(LIMITS.maxOptions, `At most ${LIMITS.maxOptions} options are allowed`),
    correctOptionIndexes: z.array(z.number().int().min(0)).min(1, 'Mark at least one correct option'),
    multiSelect: z.boolean().optional(),
  })
  .superRefine((q, ctx) => {
    const seen = new Set<number>();
    for (const i of q.correctOptionIndexes) {
      if (i >= q.options.length) {
        ctx.addIssue({
          code: 'custom',
          path: ['correctOptionIndexes'],
          message: 'A correct answer refers to an option that does not exist',
        });
      }
      if (seen.has(i)) {
        ctx.addIssue({ code: 'custom', path: ['correctOptionIndexes'], message: 'Duplicate correct option' });
      }
      seen.add(i);
    }
    const texts = new Set(q.options.map((o) => o.text));
    if (texts.size !== q.options.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['options'],
        message: 'Options must be different from each other',
      });
    }
    if (q.multiSelect === false && seen.size > 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['multiSelect'],
        message: 'A question with several correct options must allow multiple selections',
      });
    }
    if (q.negativeMarks != null && q.negativeMarks > q.marks) {
      ctx.addIssue({
        code: 'custom',
        path: ['negativeMarks'],
        message: 'Negative marks cannot exceed the marks of the question',
      });
    }
  });

export const subjectiveQuestionInputSchema = z.object({
  ...questionBase,
  type: z.literal('subjective'),
  maxWords: z.number().int().min(1).max(LIMITS.maxWordLimit).nullable().optional(),
  modelAnswer: text(LIMITS.modelAnswerMaxChars).optional(),
});

const codeSchema = z
  .string()
  .transform(normalizeNewlines)
  .refine(
    (s) => utf8Length(s) <= LIMITS.codeMaxBytes,
    `Code must be at most ${LIMITS.codeMaxBytes / 1024} KB`,
  );

export const testCaseInputSchema = z.object({
  input: rawText(LIMITS.testCaseInputMaxChars),
  expectedOutput: rawText(LIMITS.testCaseOutputMaxChars),
  isSample: z.boolean(),
  weight: z.number().positive().max(LIMITS.maxTestCaseWeight).optional(),
});

export const timeLimitMsSchema = z.number().int().min(PYTHON.minTimeLimitMs).max(PYTHON.maxTimeLimitMs);

export const codingQuestionInputSchema = z.object({
  ...questionBase,
  title: requiredText(LIMITS.questionTitleMaxChars, 'Title is required'),
  type: z.literal('coding'),
  starterCode: codeSchema.optional(),
  referenceSolution: codeSchema.optional(),
  timeLimitMs: timeLimitMsSchema.optional(),
  testCases: z.array(testCaseInputSchema).max(LIMITS.maxTestCases),
});

export const questionInputSchema = z.discriminatedUnion('type', [
  mcqQuestionInputSchema,
  subjectiveQuestionInputSchema,
  codingQuestionInputSchema,
]);

export const bulkQuestionsSchema = z.object({
  mode: z.enum(IMPORT_MODES).default('append'),
  questions: z.array(questionInputSchema).min(1).max(LIMITS.maxQuestionsPerImport),
});

export const reorderQuestionsSchema = z.object({
  orderedIds: z.array(z.number().int().positive()).min(1).max(LIMITS.maxQuestionsPerTest),
});

// ───────────────────────────── candidates ─────────────────────────────

const candidateField = text(LIMITS.candidateFieldMaxChars).optional();

export const candidateInputSchema = z.object({
  name: requiredText(LIMITS.nameMaxChars, 'Name is required'),
  email: emailSchema,
  rollNumber: candidateField,
  college: candidateField,
  branch: candidateField,
  phone: candidateField,
});

export const candidatePatchSchema = candidateInputSchema.partial();

export const bulkCandidatesSchema = z.object({
  candidates: z.array(candidateInputSchema).min(1).max(LIMITS.maxCandidatesPerImport),
});

export const registerSchema = candidateInputSchema.extend({
  accessCode: z.string().max(LIMITS.accessCodeMaxChars).optional(),
});

// ───────────────────────────── exam ─────────────────────────────

export const clientInfoSchema = z.object({
  userAgent: z.string().max(600),
  platform: z.string().max(100),
  language: z.string().max(40),
  timeZone: z.string().max(80),
  screenWidth: z.number().min(0).max(100_000),
  screenHeight: z.number().min(0).max(100_000),
  viewportWidth: z.number().min(0).max(100_000),
  viewportHeight: z.number().min(0).max(100_000),
  devicePixelRatio: z.number().min(0).max(100),
  isExtended: z.boolean().nullable(),
  touchPoints: z.number().int().min(0).max(100),
  uaMobile: z.boolean().nullable().optional(),
  pointerCoarse: z.boolean().optional(),
  hoverNone: z.boolean().optional(),
  browserId: z
    .string()
    .min(8)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
});

export const startSchema = z.object({ clientInfo: clientInfoSchema });

export const answerResponseSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('mcq'),
    selectedOptionIds: z.array(z.string().min(1).max(40)).max(LIMITS.maxOptions),
  }),
  z.object({ type: z.literal('subjective'), text: z.string().max(LIMITS.subjectiveMaxChars) }),
  z.object({ type: z.literal('coding'), code: codeSchema }),
]);

export const syncAnswerSchema = z.object({
  questionId: z.number().int().positive(),
  response: answerResponseSchema.nullable(),
  flagged: z.boolean(),
  visited: z.boolean(),
  seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
});

export const proctorEventInputSchema = z.object({
  id: z.string().min(8).max(64),
  type: z.enum(CLIENT_EVENT_TYPES as [string, ...string[]]),
  clientTime: z.number().finite(),
  durationMs: z
    .number()
    .int()
    .min(0)
    .max(24 * 3_600_000)
    .nullable()
    .optional(),
  questionId: z.number().int().positive().nullable().optional(),
  meta: z
    .record(z.string(), z.unknown())
    .nullable()
    .optional()
    .refine(
      (m) => m == null || utf8Length(JSON.stringify(m)) <= LIMITS.eventMetaMaxBytes,
      'Event details too large',
    ),
});

export const syncSchema = z.object({
  clientNow: z.number().finite(),
  currentQuestionId: z.number().int().positive().nullable().optional(),
  answers: z.array(syncAnswerSchema).max(LIMITS.maxQuestionsPerTest).optional(),
  timeSpentMs: z
    .record(
      z.string().regex(/^\d+$/),
      z
        .number()
        .int()
        .min(0)
        .max(48 * 3_600_000),
    )
    .optional(),
  events: z.array(proctorEventInputSchema).max(LIMITS.maxEventsPerSync).optional(),
});

// ───────────────────────────── results / grading ─────────────────────────────

export const gradeSchema = z.object({
  score: nonNegativeMarksSchema.nullable(),
  comment: text(LIMITS.graderCommentMaxChars).optional(),
});

export const minutesSchema = z.object({
  minutes: z.number().int().min(1).max(LIMITS.maxExtendMinutes),
});

export const adminRunSchema = z.object({
  code: codeSchema,
  inputs: z.array(rawText(LIMITS.testCaseInputMaxChars)).min(1).max(LIMITS.maxTestCases),
  timeLimitMs: timeLimitMsSchema.optional(),
});

export type LoginBody = z.infer<typeof loginSchema>;
export type ChangePasswordBody = z.infer<typeof changePasswordSchema>;
export type CreateAdminBody = z.infer<typeof createAdminSchema>;
export type PatchAdminBody = z.infer<typeof patchAdminSchema>;
export type TestStatusBody = z.infer<typeof testStatusSchema>;
export type BulkQuestionsBody = z.infer<typeof bulkQuestionsSchema>;
export type ReorderQuestionsBody = z.infer<typeof reorderQuestionsSchema>;
export type BulkCandidatesBody = z.infer<typeof bulkCandidatesSchema>;
export type MinutesBody = z.infer<typeof minutesSchema>;
