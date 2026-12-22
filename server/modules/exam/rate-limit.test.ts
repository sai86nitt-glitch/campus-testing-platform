import type { Server } from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Harness } from '../../testing';
import { createExamHarness, HOME_IP, OTHER_IP } from './fixtures';

/**
 * These tests really send as many requests as the limits allow (the limits are the point: a whole college
 * shares one address). One listening server and unknown tokens keep each request cheap.
 */
let h: Harness;
let server: Server;

beforeAll(async () => {
  h = await createExamHarness();
  server = h.app.listen(0);
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await h.close();
});

type Send = (ip: string) => request.Test;

/** Sends `count` requests from one address and returns how many answered with each status. */
async function statusCounts(send: Send, count: number, ip = HOME_IP): Promise<Record<number, number>> {
  const counts: Record<number, number> = {};
  for (let sent = 0; sent < count; sent += 100) {
    const batch = await Promise.all(Array.from({ length: Math.min(100, count - sent) }, () => send(ip)));
    for (const res of batch) counts[res.status] = (counts[res.status] ?? 0) + 1;
  }
  return counts;
}

const from = (test: request.Test, ip: string) => test.set('X-Forwarded-For', ip);

describe('per-address rate limits of the candidate routes (15-minute windows)', () => {
  it.each([
    [
      'public test lookup',
      3000,
      (ip: string) => from(request(server).get('/api/public/tests/no-such-token'), ip),
    ],
    [
      'registration',
      1000,
      (ip: string) => from(request(server).post('/api/public/tests/no-such-token/register'), ip).send({}),
    ],
    ['candidate home', 3000, (ip: string) => from(request(server).get('/api/candidate/no-such-token'), ip)],
    [
      'start',
      1000,
      (ip: string) => from(request(server).post('/api/candidate/no-such-token/start'), ip).send({}),
    ],
  ] as [string, number, Send][])(
    '%s: %i requests pass, the next one is refused, other addresses are unaffected',
    async (_name, max, send) => {
      // The limiter runs before the token is looked up, so every allowed request answers 404.
      expect(await statusCounts(send, max)).toEqual({ 404: max });

      const blocked = await send(HOME_IP);
      expect(blocked.status).toBe(429);
      expect(blocked.body.error.code).toBe('rate_limited');
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);

      expect((await send(OTHER_IP)).status).toBe(404);
    },
    60_000,
  );

  it('does not limit the attempt routes, which every candidate calls every few seconds', async () => {
    const sync: Send = (ip) => from(request(server).post('/api/attempt/sync'), ip).send({ clientNow: 0 });
    const exam: Send = (ip) => from(request(server).get('/api/attempt'), ip);
    const submit: Send = (ip) => from(request(server).post('/api/attempt/submit'), ip).send({ clientNow: 0 });
    // More than the largest limit above; without a token each request stops at the 401.
    expect(await statusCounts(sync, 3100)).toEqual({ 401: 3100 });
    expect(await statusCounts(exam, 1100)).toEqual({ 401: 1100 });
    expect(await statusCounts(submit, 1100)).toEqual({ 401: 1100 });
  }, 60_000);
});
