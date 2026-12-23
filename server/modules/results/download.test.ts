/** The report.xlsx route: what it hands to the workbook builder (tested in report.test.ts) and the download. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finalizeAttempt } from '../lifecycle';
import { createHarness, seedCandidate, seedEvent, TEST_ADMIN, type Harness } from '../../testing';
import { EXAM } from '../../../shared/constants';
import { XLSX_MIME } from '../../lib/http';
import { answerMcq, answerText, auditLog, seedDrive, start } from './fixtures';
import { buildReportWorkbook } from './report';

vi.mock('./report', () => ({ buildReportWorkbook: vi.fn() }));
const build = vi.mocked(buildReportWorkbook);

let h: Harness;
beforeEach(async () => {
  h = await createHarness({ config: { defaultTimezone: 'Asia/Kolkata', appName: 'Acme Hiring' } });
  build.mockReset();
  build.mockResolvedValue(Buffer.from('workbook bytes'));
});
afterEach(() => h.close());

const lastInput = () => build.mock.lastCall![0];

describe('GET /tests/:id/report.xlsx', () => {
  it('builds the workbook from every candidate and sends it as a download', async () => {
    const drive = seedDrive(h, { title: 'Campus Drive: 2026' });
    const done = start(h, drive, 'Zoya');
    const open = start(h, drive, 'Bilal');
    seedCandidate(h.ctx, drive.test.id, { name: 'Asha' });
    answerMcq(h, drive, done.attempt.id, 1);
    answerText(h, drive, open.attempt.id);
    seedEvent(h.ctx, open.attempt.id, 'tab_switch', { durationMs: 700 });
    finalizeAttempt(h.ctx, done.attempt.id, 'candidate');

    const res = await h.agent
      .get(`/api/admin/tests/${drive.test.id}/report.xlsx?tz=America/New_York`)
      .buffer(true)
      .parse((stream, done) => {
        const chunks: Buffer[] = [];
        stream.on('data', (chunk: Buffer) => chunks.push(chunk));
        stream.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(res.headers['content-type']).toBe(XLSX_MIME);
    expect(res.headers['content-disposition']).toContain('filename="Campus-Drive-2026-results.xlsx"');
    expect((res.body as Buffer).toString()).toBe('workbook bytes');

    const input = lastInput();
    expect(input).toMatchObject({
      appName: 'Acme Hiring',
      timeZone: 'America/New_York',
      generatedAt: h.ctx.now(),
      generatedBy: TEST_ADMIN.name,
      test: { id: drive.test.id, title: 'Campus Drive: 2026' },
    });
    const questionIds = drive.questions.map((question) => question.id);
    expect(input.questions.map((question) => question.id)).toEqual(questionIds);
    expect(input.rows.map((row) => [row.candidate.name, row.attempt?.status ?? null])).toEqual([
      ['Asha', null],
      ['Bilal', 'in_progress'],
      ['Zoya', 'submitted'],
    ]);

    // Loaded in bulk, so each report must hold its own candidate's answers and events, and all questions.
    expect(input.reports).toHaveLength(2);
    const reportOf = (name: string) => input.reports.find((report) => report.candidate.name === name)!;
    for (const name of ['Bilal', 'Zoya']) {
      expect(reportOf(name).answers.map((answer) => answer.question.id)).toEqual(questionIds);
    }
    expect(reportOf('Zoya').answers.map((answer) => answer.answered)).toEqual([true, false, false, false]);
    expect(reportOf('Bilal').answers.map((answer) => answer.answered)).toEqual([false, false, true, false]);
    expect(reportOf('Zoya').events.map((event) => event.type)).toEqual(['submitted']);
    expect(reportOf('Bilal').events.map((event) => event.type)).toEqual(['tab_switch']);
    expect(reportOf('Zoya').attempt).toMatchObject({ id: done.attempt.id, score: 2 });

    // The report endpoint returns the same thing for one attempt.
    const single = await h.agent.get(`/api/admin/attempts/${open.attempt.id}`).expect(200);
    expect(JSON.parse(JSON.stringify(reportOf('Bilal')))).toEqual(single.body);

    expect(auditLog(h)).toEqual([
      {
        action: 'test.report_download',
        admin_id: h.admin.id,
        entity_type: 'test',
        entity_id: drive.test.id,
        detail: { timeZone: 'America/New_York' },
      },
    ]);
  });

  it.each(['', '?tz=', '?tz=Mars/Olympus', '?tz=Asia/Tokyo&tz=Europe/Paris'])(
    'uses the configured time zone for "%s"',
    async (query) => {
      const { test } = seedDrive(h);
      await h.agent.get(`/api/admin/tests/${test.id}/report.xlsx${query}`).expect(200);
      expect(lastInput().timeZone).toBe('Asia/Kolkata');
    },
  );

  it('finalises overdue attempts before reporting', async () => {
    const drive = seedDrive(h);
    const { attempt } = start(h, drive);
    h.clock.set(attempt.deadline_at + EXAM.submitGraceMs + 1);
    await h.agent.get(`/api/admin/tests/${drive.test.id}/report.xlsx`).expect(200);
    const expected = { status: 'submitted', submitReason: 'time_expired', submittedAt: attempt.deadline_at };
    expect(lastInput().rows[0]!.attempt).toMatchObject(expected);
    expect(lastInput().reports[0]!.attempt).toMatchObject(expected);
  });

  it('logs no download when the workbook could not be built', async () => {
    build.mockRejectedValue(new Error('boom'));
    const { test } = seedDrive(h);
    const res = await h.agent.get(`/api/admin/tests/${test.id}/report.xlsx`).expect(500);
    expect(res.body.error.code).toBe('internal_error');
    expect(auditLog(h)).toEqual([]);
  });
});
