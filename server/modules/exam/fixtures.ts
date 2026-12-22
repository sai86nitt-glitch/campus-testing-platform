/** Helpers shared by the exam module's tests: a harness with a controllable client address and a tiny client. */
import { getAttemptRow, listProctorEventRows } from '../../db/queries';
import type { AttemptRow, ProctorEventRow } from '../../db/rows';
import { createHarness, TEST_CLIENT_INFO, type Harness, type TestContextOptions } from '../../testing';
import type { ClientInfo, ProctorEventInput, SyncRequest } from '../../../shared/types';

/** The address `seedAttempt` stores by default, so a seeded attempt and the test client agree. */
export const HOME_IP = '203.0.113.7';
export const OTHER_IP = '198.51.100.23';

/** A harness whose app trusts X-Forwarded-For, so each request can choose the address it comes from. */
export function createExamHarness(options: TestContextOptions = {}): Promise<Harness> {
  return createHarness({ ...options, config: { trustProxy: true, ...options.config } });
}

export type SyncParts = Partial<SyncRequest>;

/** The candidate's browser: every call is anonymous and comes from `ip`. */
export function examClient(h: Harness, ip: string = HOME_IP) {
  const get = (path: string) => h.anon.get(path).set('X-Forwarded-For', ip);
  const post = (path: string) => h.anon.post(path).set('X-Forwarded-For', ip);
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  // The browser's clock agrees with the server's unless a test says otherwise.
  const syncBody = (parts: SyncParts): SyncRequest => ({ clientNow: h.clock.now(), ...parts });
  return {
    publicTest: (shareToken: string) => get(`/api/public/tests/${shareToken}`),
    register: (shareToken: string, body: object) =>
      post(`/api/public/tests/${shareToken}/register`).send(body),
    home: (inviteToken: string) => get(`/api/candidate/${inviteToken}`),
    start: (inviteToken: string, clientInfo: Partial<ClientInfo> = {}) =>
      post(`/api/candidate/${inviteToken}/start`).send({
        clientInfo: { ...TEST_CLIENT_INFO, ...clientInfo },
      }),
    exam: (token: string) => get('/api/attempt').set(bearer(token)),
    sync: (token: string, parts: SyncParts = {}) =>
      post('/api/attempt/sync').set(bearer(token)).send(syncBody(parts)),
    submit: (token: string, parts: SyncParts = {}) =>
      post('/api/attempt/submit').set(bearer(token)).send(syncBody(parts)),
  };
}

let eventCounter = 0;

/** A client event that happened "now" on the test clock unless `clientTime` says otherwise. */
export function clientEvent(
  h: Harness,
  type: ProctorEventInput['type'],
  overrides: Partial<ProctorEventInput> = {},
): ProctorEventInput {
  eventCounter += 1;
  return {
    id: `event-${String(eventCounter).padStart(6, '0')}`,
    type,
    clientTime: h.clock.now(),
    ...overrides,
  };
}

export function attemptRow(h: Harness, attemptId: number): AttemptRow {
  return getAttemptRow(h.ctx.db, attemptId)!;
}

export function eventRows(h: Harness, attemptId: number): ProctorEventRow[] {
  return listProctorEventRows(h.ctx.db, attemptId);
}

export function eventTypes(h: Harness, attemptId: number): string[] {
  return eventRows(h, attemptId).map((event) => event.type);
}
