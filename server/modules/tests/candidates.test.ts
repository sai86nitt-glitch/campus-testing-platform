import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { auditLog, count } from './fixtures';
import { createHarness, seedAttempt, seedCandidate, seedTest, TEST_EPOCH, type Harness } from '../../testing';
import { getCandidateRow } from '../../db/queries';
import type { TestRow } from '../../db/rows';
import { LIMITS } from '../../../shared/constants';
import type { Candidate } from '../../../shared/types';

let h: Harness;
let test: TestRow;
beforeEach(async () => {
  h = await createHarness();
  test = seedTest(h.ctx, { accessMode: 'invite' });
});
afterEach(() => h.close());

const add = (body: object, testId = test.id) =>
  h.agent.post(`/api/admin/tests/${testId}/candidates`).send(body);
const addBulk = (candidates: object[], testId = test.id) =>
  h.agent.post(`/api/admin/tests/${testId}/candidates/bulk`).send({ candidates });
const emails = () =>
  h.ctx.db.prepare('SELECT email FROM candidates WHERE test_id = ? ORDER BY id').pluck().all(test.id);

describe('POST /tests/:id/candidates', () => {
  it('adds an invited candidate with a personal link', async () => {
    const res = await add({
      name: ' Asha Rao ',
      email: ' Asha@Example.com ',
      rollNumber: 'R1',
      branch: 'CSE',
    });
    expect(res.status).toBe(201);
    const candidate = res.body.candidate as Candidate;
    const row = getCandidateRow(h.ctx.db, candidate.id)!;
    expect(candidate).toEqual({
      id: row.id,
      testId: test.id,
      name: 'Asha Rao',
      email: 'asha@example.com',
      rollNumber: 'R1',
      college: '',
      branch: 'CSE',
      phone: '',
      source: 'invited',
      inviteUrl: `http://test.local/c/${row.invite_token}`,
      createdAt: TEST_EPOCH,
    });
    expect(row.invite_token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(row.invite_token, 'base64url').length).toBeGreaterThanOrEqual(16);
    expect(auditLog(h)).toMatchObject([
      { action: 'candidate.create', admin_id: h.admin.id, entity_type: 'candidate', entity_id: row.id },
    ]);
  });

  it('refuses an email the test already has, ignoring case, but not one of another test', async () => {
    await add({ name: 'A', email: 'a@example.com' }).expect(201);
    const res = await add({ name: 'B', email: 'A@EXAMPLE.com' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('conflict');
    expect(count(h, 'candidates')).toBe(1);
    await add({ name: 'A', email: 'a@example.com' }, seedTest(h.ctx).id).expect(201);
  });

  it.each([
    [{ email: 'a@example.com' }, 'name'],
    [{ name: '  ', email: 'a@example.com' }, 'name'],
    [{ name: 'A' }, 'email'],
    [{ name: 'A', email: 'not-an-email' }, 'email'],
    [{ name: 'A', email: 'a@example.com', phone: '1'.repeat(LIMITS.candidateFieldMaxChars + 1) }, 'phone'],
  ])('rejects %j', async (body, path) => {
    const res = await add(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'validation_error', details: { issues: [{ path }] } });
  });

  it('answers 404 for an unknown test', async () => {
    const res = await add({ name: 'A', email: 'a@example.com' }, 999);
    expect(res.status).toBe(404);
    expect(res.body.error.message).toBe('Test not found');
  });
});

describe('POST /tests/:id/candidates/bulk', () => {
  it('skips existing emails and repeats without changing the first', async () => {
    const existing = seedCandidate(h.ctx, test.id, { name: 'Original', email: 'old@example.com' });
    const res = await addBulk([
      { name: 'One', email: 'one@example.com', college: 'C1' },
      { name: 'Changed', email: 'OLD@example.com' },
      { name: 'Two', email: 'two@example.com' },
      { name: 'One again', email: 'One@Example.com', college: 'C2' },
    ]);
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ created: 2, skippedExisting: 2 });
    expect(emails()).toEqual(['old@example.com', 'one@example.com', 'two@example.com']);
    expect(getCandidateRow(h.ctx.db, existing.id)).toEqual(existing);
    const rows = h.ctx.db
      .prepare('SELECT name, college, source, invite_token FROM candidates WHERE id > ? ORDER BY id')
      .all(existing.id) as { invite_token: string }[];
    expect(rows).toMatchObject([
      { name: 'One', college: 'C1', source: 'invited' },
      { name: 'Two', college: '', source: 'invited' },
    ]);
    expect(rows[0]!.invite_token).not.toBe(rows[1]!.invite_token);
    expect(auditLog(h)).toMatchObject([
      { action: 'candidate.bulk_create', entity_id: test.id, detail: { created: 2, skippedExisting: 2 } },
    ]);
  });

  it('stores nothing when one row is invalid', async () => {
    const res = await addBulk([
      { name: 'One', email: 'one@example.com' },
      { name: 'Two', email: 'nope' },
    ]);
    expect(res.status).toBe(400);
    expect(res.body.error.details.issues).toMatchObject([{ path: 'candidates.1.email' }]);
    expect(count(h, 'candidates')).toBe(0);
  });

  it('accepts a full-size import and rejects an empty or larger one', async () => {
    const rows = Array.from({ length: LIMITS.maxCandidatesPerImport }, (_, i) => ({
      name: `Student ${i}`,
      email: `student${i}@example.com`,
    }));
    const res = await addBulk(rows);
    expect(res.body).toEqual({ created: LIMITS.maxCandidatesPerImport, skippedExisting: 0 });
    await addBulk([...rows, { name: 'X', email: 'x@example.com' }]).expect(400);
    await addBulk([]).expect(400);
  });

  it('answers 404 for an unknown test', async () => {
    await addBulk([{ name: 'A', email: 'a@example.com' }], 999).expect(404);
  });
});

describe('PATCH /candidates/:id', () => {
  const patch = (id: number, body: object) => h.agent.patch(`/api/admin/candidates/${id}`).send(body);

  it('changes only the fields present and keeps the personal link', async () => {
    const row = seedCandidate(h.ctx, test.id, {
      name: 'Old',
      email: 'a@example.com',
      college: 'C',
      phone: '1',
    });
    const res = await patch(row.id, { name: 'New', phone: '' });
    expect(res.status).toBe(200);
    expect(res.body.candidate).toMatchObject({
      name: 'New',
      email: 'a@example.com',
      college: 'C',
      phone: '',
      inviteUrl: `http://test.local/c/${row.invite_token}`,
    });
    expect(getCandidateRow(h.ctx.db, row.id)).toEqual({ ...row, name: 'New', phone: '' });
    expect(auditLog(h)).toMatchObject([
      { action: 'candidate.update', entity_id: row.id, detail: { fields: ['name', 'phone'] } },
    ]);
  });

  it('refuses the email of another candidate of the test, ignoring case', async () => {
    seedCandidate(h.ctx, test.id, { email: 'taken@example.com' });
    const row = seedCandidate(h.ctx, test.id, { email: 'mine@example.com' });
    const res = await patch(row.id, { name: 'X', email: 'Taken@Example.com' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('conflict');
    expect(getCandidateRow(h.ctx.db, row.id)).toEqual(row);
  });

  it('accepts the own email, a new one, and one used only in another test', async () => {
    const row = seedCandidate(h.ctx, test.id, { email: 'mine@example.com' });
    seedCandidate(h.ctx, seedTest(h.ctx).id, { email: 'elsewhere@example.com' });
    await patch(row.id, { email: 'MINE@example.com' }).expect(200);
    const res = await patch(row.id, { email: 'elsewhere@example.com' }).expect(200);
    expect(res.body.candidate.email).toBe('elsewhere@example.com');
  });

  it('works when the candidate has an attempt', async () => {
    const row = seedCandidate(h.ctx, test.id);
    seedAttempt(h.ctx, row);
    const res = await patch(row.id, { name: 'Corrected' }).expect(200);
    expect(res.body.candidate.name).toBe('Corrected');
  });

  it('rejects invalid fields and unknown candidates', async () => {
    const row = seedCandidate(h.ctx, test.id);
    await patch(row.id, { email: 'nope' }).expect(400);
    await patch(row.id, { name: ' ' }).expect(400);
    const res = await patch(999, { name: 'X' });
    expect(res.status).toBe(404);
    expect(res.body.error.message).toBe('Candidate not found');
  });
});

describe('DELETE /candidates/:id', () => {
  it('deletes a candidate who has not started', async () => {
    const row = seedCandidate(h.ctx, test.id, { email: 'a@example.com' });
    const res = await h.agent.delete(`/api/admin/candidates/${row.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(count(h, 'candidates')).toBe(0);
    expect(auditLog(h)).toMatchObject([{ action: 'candidate.delete', entity_id: row.id }]);
    await h.agent.delete(`/api/admin/candidates/${row.id}`).expect(404);
  });

  it('refuses while the candidate has an attempt', async () => {
    const row = seedCandidate(h.ctx, test.id);
    seedAttempt(h.ctx, row);
    const res = await h.agent.delete(`/api/admin/candidates/${row.id}`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('has_attempt');
    expect(count(h, 'candidates')).toBe(1);
    expect(count(h, 'attempts')).toBe(1);
  });
});
