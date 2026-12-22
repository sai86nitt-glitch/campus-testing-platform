import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LIMITS } from '../../../shared/constants';
import type { CandidateImportPreview, QuestionImportPreview } from '../../../shared/types';
import { XLSX_MIME } from '../../lib/http';
import {
  createHarness,
  seedAttempt,
  seedCandidate,
  seedSampleQuestions,
  seedTest,
  type Harness,
} from '../../testing';
import { parseCandidateFile } from './candidates';
import { parseQuestionFile } from './questions';
import { load, place, workbook, xlsxFile } from './testing';

let h: Harness;
let testId: number;
beforeEach(async () => {
  h = await createHarness();
  testId = seedTest(h.ctx, { title: 'Campus Drive 2026' }).id;
});
afterEach(() => h.close());

const QUESTIONS = '/api/admin/tests/ID/questions/import/preview';
const CANDIDATES = '/api/admin/tests/ID/candidates/import/preview';
const upload = (route: string, data: Buffer, name: string, id = testId) =>
  h.agent.post(route.replace('ID', String(id))).attach('file', data, name);
const download = (path: string) =>
  h.agent
    .get(path)
    .buffer(true)
    .parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    });

const MCQ_HEADER = ['Question', 'Option A', 'Option B', 'Correct Answer', 'Marks'];

describe('access', () => {
  it.each([
    ['get', '/api/admin/question-template.xlsx'],
    ['get', '/api/admin/candidate-template.xlsx'],
    ['get', '/api/admin/tests/ID/questions/export.xlsx'],
    ['get', '/api/admin/tests/ID/candidates/export.xlsx'],
    ['post', QUESTIONS],
    ['post', CANDIDATES],
  ] as const)('%s %s needs a session', async (method, path) => {
    const res = await h.anon[method](path.replace('ID', String(testId)));
    expect(res.status).toBe(401);
  });

  it.each(['questions', 'candidates'])('answers 404 for the %s of an unknown test', async (kind) => {
    const exported = await h.agent.get(`/api/admin/tests/9999/${kind}/export.xlsx`);
    expect(exported.status).toBe(404);
    const preview = await upload(
      `/api/admin/tests/ID/${kind}/import/preview`,
      Buffer.from('a,b\n'),
      'x.csv',
      9999,
    );
    expect(preview.status).toBe(404);
    expect(preview.body.error.code).toBe('not_found');
  });
});

describe.each([QUESTIONS, CANDIDATES])('POST %s with an unusable file', (route) => {
  it('answers 400 without a file or with an empty one', async () => {
    const none = await h.agent.post(route.replace('ID', String(testId)));
    expect(none.status).toBe(400);
    expect(none.body.error.message).toMatch(/Choose a file/);
    expect((await upload(route, Buffer.alloc(0), 'empty.xlsx')).status).toBe(400);
  });

  it('answers 415 for .xls files and for binary files with another extension', async () => {
    const xls = Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(600)]);
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    for (const [data, name] of [
      [xls, 'questions.xls'],
      [xls, 'renamed.xlsx'],
      [png, 'photo.xlsx'],
    ] as const) {
      const res = await upload(route, data, name);
      expect(res.status, name).toBe(415);
      expect(res.body.error.code).toBe('unsupported_file');
    }
  });

  it('answers 413 for a file above the size limit', async () => {
    const res = await upload(route, Buffer.alloc(LIMITS.uploadMaxBytes + 1, 'a'), 'big.csv');
    expect(res.status).toBe(413);
  });

  it('answers with an issue, not with an error, for a damaged workbook', async () => {
    const res = await upload(route, Buffer.from('PK\x03\x04 nothing else', 'latin1'), 'damaged.xlsx');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ fileName: 'damaged.xlsx', errorCount: 1, warningCount: 0 });
  });
});

describe('question preview', () => {
  it('returns good rows and says where the bad ones are, and saves nothing', async () => {
    const file = await workbook({
      MCQ: [MCQ_HEADER, ['Good?', 'a', 'b', 'B', 2], ['Bad?', 'a', 'b', 'Z', 2], ['Free?', 'a', 'b', 'A', 0]],
      Subjective: [
        ['Question', 'Marks'],
        ['Essay?', null],
      ],
    });
    const res = await upload(QUESTIONS, file.data, 'प्रश्न.xlsx');
    expect(res.status).toBe(200);
    const preview = res.body as QuestionImportPreview;
    expect(preview.fileName).toBe('प्रश्न.xlsx');
    expect(preview.counts).toEqual({ mcq: 1, subjective: 0, coding: 0, total: 1 });
    expect(preview.questions[0]).toMatchObject({
      source: { sheet: 'MCQ', row: 2 },
      question: { type: 'mcq', body: 'Good?', marks: 2, correctOptionIndexes: [1] },
    });
    expect(preview.issues.map(place)).toEqual([
      'error MCQ!3 Correct Answer',
      'error MCQ!4 Marks',
      'error Subjective!2 Marks',
    ]);
    expect(preview.errorCount).toBe(3);
    expect(h.ctx.db.prepare('SELECT count(*) AS n FROM questions').get()).toEqual({ n: 0 });
  });

  it('accepts CSV', async () => {
    const res = await upload(
      QUESTIONS,
      Buffer.from('Question,Option A,Option B,Correct Answer\nQ?,a,b,A\n'),
      'q.csv',
    );
    expect(res.body).toMatchObject({ counts: { mcq: 1, total: 1 }, issues: [] });
  });
});

describe('candidate preview', () => {
  it('knows who is already registered for this test, not for others', async () => {
    seedCandidate(h.ctx, testId, { email: 'here@x.com' });
    seedCandidate(h.ctx, seedTest(h.ctx).id, { email: 'elsewhere@x.com' });
    const csv = 'Name,Email\nA,Here@x.com\nB,elsewhere@x.com\nC,broken\n';
    const res = await upload(CANDIDATES, Buffer.from(csv), 'list.csv');
    expect(res.status).toBe(200);
    const preview = res.body as CandidateImportPreview;
    expect(preview.issues.map(place)).toEqual(['error CSV!4 Email', 'warning CSV!2 Email']);
    expect(preview.candidates.map((c) => c.candidate.email)).toEqual(['here@x.com', 'elsewhere@x.com']);
  });
});

describe('downloads', () => {
  it('serves both templates, which can be uploaded again as they are', async () => {
    for (const [path, fileName, route] of [
      ['/api/admin/question-template.xlsx', 'question-upload-template.xlsx', QUESTIONS],
      ['/api/admin/candidate-template.xlsx', 'candidate-upload-template.xlsx', CANDIDATES],
    ] as const) {
      const res = await download(path);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain(XLSX_MIME);
      expect(res.headers['content-disposition']).toContain(fileName);
      const again = await upload(route, res.body as Buffer, fileName);
      expect(again.body).toMatchObject({ errorCount: 0 });
      expect(again.body.questions ?? again.body.candidates).toEqual([]);
    }
  });

  it('exports the questions of a test in a form that imports again', async () => {
    const seeded = seedSampleQuestions(h.ctx, testId);
    const res = await download(`/api/admin/tests/${testId}/questions/export.xlsx`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain(XLSX_MIME);
    expect(res.headers['content-disposition']).toContain('Campus-Drive-2026-questions.xlsx');
    const preview = await parseQuestionFile(xlsxFile(res.body as Buffer));
    expect(preview.errorCount).toBe(0);
    expect(preview.questions.map((q) => [q.question.type, q.question.body, q.question.marks])).toEqual(
      seeded.map((q) => [q.type, q.body, q.marks]),
    );
  });

  it('exports the personal link and status of every candidate', async () => {
    const asha = seedCandidate(h.ctx, testId, { name: 'Asha', email: 'asha@x.com', rollNumber: '007' });
    const bala = seedCandidate(h.ctx, testId, { name: 'Bala', email: 'bala@x.com' });
    seedAttempt(h.ctx, bala);
    seedCandidate(h.ctx, seedTest(h.ctx).id, { name: 'Other test' });
    const res = await download(`/api/admin/tests/${testId}/candidates/export.xlsx`);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toContain('Campus-Drive-2026-candidate-links.xlsx');
    const ws = (await load(res.body as Buffer)).getWorksheet('Candidate Links')!;
    expect(ws.rowCount).toBe(3);
    expect(ws.getCell('H2').text).toMatch(new RegExp(`^https?://.+/c/${asha.invite_token}$`));
    expect(ws.getCell('H2').hyperlink).toBe(ws.getCell('H2').text);
    expect([ws.getCell('G2').value, ws.getCell('G3').value]).toEqual(['Not started', 'In progress']);
    const preview = await parseCandidateFile(xlsxFile(res.body as Buffer));
    expect(preview.candidates.map((c) => c.candidate.rollNumber)).toEqual(['007', '']);
  });
});
