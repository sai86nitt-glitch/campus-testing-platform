import { describe, expect, it, vi } from 'vitest';
import { LIMITS } from '../shared/constants';
import { createHarness, seedCandidate, seedTest } from './testing';

const bigQuestions = () =>
  Array.from({ length: 150 }, (_, i) => ({
    type: 'subjective',
    body: `${i} ${'x'.repeat(19_000)}`,
    marks: 1,
  }));

describe('request handling', () => {
  it('keeps share links and personal links out of the error log', async () => {
    const h = await createHarness();
    const test = seedTest(h.ctx);
    const candidate = seedCandidate(h.ctx, test.id);
    const logged: unknown[] = [];
    vi.spyOn(h.ctx.logger, 'error').mockImplementation((_message, fields) => void logged.push(fields));
    vi.spyOn(h.ctx, 'now').mockImplementation(() => {
      throw new Error('the clock broke');
    });
    try {
      expect((await h.anon.get(`/api/candidate/${candidate.invite_token}`)).status).toBe(500);
      expect((await h.anon.get(`/api/public/tests/${test.share_token}`)).status).toBe(500);
    } finally {
      vi.restoreAllMocks();
    }
    // The links are credentials; the rest of the path still says which route failed.
    expect(logged).toMatchObject([{ path: '/api/candidate/…' }, { path: '/api/public/tests/…' }]);
    expect(JSON.stringify(logged)).not.toContain(candidate.invite_token);
    expect(JSON.stringify(logged)).not.toContain(test.share_token);
    await h.close();
  });

  it('answers 400, not 500, for a path that is not valid percent-encoding', async () => {
    const h = await createHarness();
    const res = await h.agent.get('/api/admin/tests/%E0%A4%A');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('bad_request');
    await h.close();
  });

  it('lets a signed-in admin send a bulk import larger than the ordinary JSON limit', async () => {
    const h = await createHarness();
    const test = seedTest(h.ctx);
    const body = { mode: 'append', questions: bigQuestions() };
    expect(Buffer.byteLength(JSON.stringify(body))).toBeGreaterThan(LIMITS.jsonBodyMaxBytes);
    const res = await h.agent.post(`/api/admin/tests/${test.id}/questions/bulk`).send(body);
    expect(res.status).toBe(201);
    const detail = await h.agent.get(`/api/admin/tests/${test.id}`);
    expect(detail.body.test.questionCounts.subjective).toBe(150);
    await h.close();
  });

  it('keeps the ordinary limit on every other route', async () => {
    const h = await createHarness();
    const test = seedTest(h.ctx);
    const res = await h.agent.post(`/api/admin/tests/${test.id}/questions`).send({
      type: 'subjective',
      body: 'x',
      marks: 1,
      modelAnswer: 'y'.repeat(LIMITS.jsonBodyMaxBytes + 1),
    });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('payload_too_large');
    await h.close();
  });

  it('turns an anonymous client away from the bulk route without accepting its body', async () => {
    const h = await createHarness();
    const test = seedTest(h.ctx);
    const res = await h.anon
      .post(`/api/admin/tests/${test.id}/questions/bulk`)
      .send({ mode: 'append', questions: bigQuestions() });
    expect([401, 403]).toContain(res.status);
    const detail = await h.agent.get(`/api/admin/tests/${test.id}`);
    expect(detail.body.test.questionCounts.total).toBe(0);
    await h.close();
  });
});
