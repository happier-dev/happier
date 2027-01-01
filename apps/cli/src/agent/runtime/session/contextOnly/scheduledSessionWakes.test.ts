import '../../../../../../ui/sources/dev/vitestSetup';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ActionRequestAttributionV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import {
  projectSettledSessionInputMeta, SESSION_MESSAGE_PROVENANCE_META_KEY, settleSessionInputRequestV1, type SessionInputAdmissionResultV1,
} from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { prepareUserTextMessageBody } from '../../../../../../ui/sources/components/sessions/transcript/messageDisplayText';
import { createScheduledSessionWakes } from './scheduledSessionWakes';

let homeDir: string;
beforeEach(async () => { homeDir = await mkdtemp(join(tmpdir(), 'happier-scheduled-wakes-')); });
afterEach(async () => {
  vi.useRealTimers();
  await rm(homeDir, { recursive: true, force: true });
});

function testConnection() {
  let epoch = 0;
  const listeners = new Set<() => void>();
  return {
    readEpoch: () => epoch,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    reconnect: () => {
      epoch++;
      for (const listener of listeners) listener();
    },
  };
}

function openWakes(sessionId = 'calling-session', connection = testConnection(),
  onRefusal: (localId: string, refusal: Extract<SessionInputAdmissionResultV1, { status: 'rejected' }>) => Promise<void> = async () => {}) {
  return createScheduledSessionWakes({ homeDir, deviceKeyFile: join(homeDir, 'device-key.json'),
    home: 'testing-home', accountId: 'owner-account', sessionId, connection, onError: vi.fn(), onRefusal });
}

it('shows a scheduled wake reason after the host admits the delivered line', async () => {
  vi.setSystemTime(new Date('2027-01-02T03:04:05.000Z'));
  const sessionId = 'calling-session';
  const accountId = 'owner-account';
  const wakes = openWakes(sessionId);
  const reason = 'Checking the migration path';
  await wakes.control({ actionId: 'session.wake.schedule', sessionId, requestId: 'wake-1',
    input: { inMinutes: 1, reason } });
  vi.setSystemTime(new Date('2027-01-02T03:05:05.000Z'));

  const delivered: Array<Parameters<Parameters<typeof wakes.flushDue>[0]>[0]> = [];
  await wakes.flushDue(async input => {
    delivered.push(input);
    return { status: 'accepted', localId: input.localId };
  }, new AbortController().signal);
  expect(delivered).toHaveLength(1);
  const { localId, text, inputAdmission: { request, provenance } } = delivered[0]!;
  const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedMachine' } as const;
  const authority = settleSessionInputRequestV1({ request, inputAdmissionReceipt, currentSessionPermissionCeiling: 'default' });
  const meta = projectSettledSessionInputMeta({
    meta: { [SESSION_MESSAGE_PROVENANCE_META_KEY]: provenance }, request, authority, inputAdmissionReceipt,
  });
  const normalized = normalizeRawMessage('committed-wake', localId, 1, { role: 'user', content: { type: 'text', text }, meta });
  if (!normalized) throw new Error('Expected the admitted wake to normalize');
  const [message] = reducer(createReducer(), [normalized]).messages;
  if (message?.kind !== 'user-text') throw new Error('Expected a committed user message');
  expect(prepareUserTextMessageBody(message, { ownerAccountId: accountId }).text).toContain(reason);
});

it('keeps the same due batch and exact Session across a restart after ambiguous admission', async () => {
  vi.setSystemTime(new Date('2027-01-02T03:04:05.000Z'));
  const sessionId = 'calling-session';
  const first = openWakes();
  await first.control({ actionId: 'session.wake.schedule', sessionId, requestId: 'one', input: { inMinutes: 1, reason: 'One' } });
  await first.control({ actionId: 'session.wake.schedule', sessionId, requestId: 'two', input: { at: '2027-01-02T04:05:05+01:00', reason: 'Two' } });
  await first.control({ actionId: 'session.wake.schedule', sessionId, requestId: 'cancel-me', input: { inMinutes: 1 } });
  await expect(first.control({ actionId: 'session.wake.cancel', sessionId, input: { wakeId: 'cancel-me' } }))
    .resolves.toEqual({ cancelled: true });
  await expect(openWakes('sibling-session').control({ actionId: 'session.wake.list', sessionId: 'sibling-session', input: {} }))
    .resolves.toEqual({ wakes: [] });

  const signal = new AbortController().signal;
  const attempted: Array<{ localId: string; text: string }> = [];
  const accept = async (input: typeof attempted[number]) => {
    attempted.push(input);
    if (attempted.length === 1) throw new Error('Connection lost after the durable admission');
    return { status: 'alreadyAccepted' as const, localId: input.localId };
  };
  await first.flushDue(accept, signal);
  expect(attempted).toEqual([]);
  await expect(first.hasScheduledWake()).resolves.toBe(true);
  vi.setSystemTime(new Date('2027-01-02T03:05:05.000Z'));
  await expect(first.waitForDue(signal)).resolves.toBe(true);
  await first.flushDue(accept, signal);

  const restarted = openWakes();
  await expect(restarted.hasScheduledWake()).resolves.toBe(true);
  await expect(restarted.waitForDue(signal)).resolves.toBe(true);
  await restarted.flushDue(accept, signal);
  expect(attempted).toEqual([expect.objectContaining({ text: expect.stringContaining('One') }), attempted[0]]);
  expect(attempted[0]?.text).toContain('Two');
  expect(attempted[0]?.text).not.toContain('cancel-me');
  await expect(restarted.control({ actionId: 'session.wake.list', sessionId, input: {} })).resolves.toEqual({ wakes: [] });
  await expect(restarted.hasScheduledWake()).resolves.toBe(false);
  await restarted.flushDue(accept, signal);
  expect(attempted).toHaveLength(2);
});

it('delivers each person’s due wakes separately and names who scheduled them, also after a restart', async () => {
  vi.setSystemTime(new Date('2027-01-02T03:04:05.000Z'));
  const sessionId = 'calling-session';
  const turnOf = (accountId: string) => ActionRequestAttributionV1Schema.parse({ requestRef: `turn-${accountId}`,
    requester: { serverId: 'home', accountId }, persona: { serverId: 'home', sessionId }, origin: null });
  const first = openWakes();
  const schedule = (requestId: string, accountId: string) => first.control({ actionId: 'session.wake.schedule', sessionId, requestId,
    input: { inMinutes: 1 }, actionRequestAttributionV1: turnOf(accountId) });
  await expect(schedule('owner-one', 'alice')).resolves.toEqual({ wakeId: 'owner-one', scheduledAt: '2027-01-02T03:05:05.000Z' });
  await schedule('contributor', 'bob');
  await schedule('owner-two', 'alice');
  const restarted = openWakes();
  await expect(restarted.control({ actionId: 'session.wake.list', sessionId, input: {} }))
    .resolves.toEqual({ wakes: ['owner-one', 'contributor', 'owner-two'].map(wakeId => ({ wakeId, scheduledAt: '2027-01-02T03:05:05.000Z' })) });
  vi.setSystemTime(new Date('2027-01-02T03:05:05.000Z'));
  const signal = new AbortController().signal;
  const delivered: Array<{ person?: string; wakes: string[] }> = [];
  while (delivered.length < 2) {
    await expect(restarted.waitForDue(signal)).resolves.toBe(true);
    await restarted.flushDue(async ({ localId, text, inputAdmission }) => {
      expect(text).not.toContain('bob');
      delivered.push({ person: inputAdmission.request.actionRequestAttributionV1?.requester?.accountId,
        wakes: JSON.parse(text.split('\n')[1]!).map((wake: { wakeId: string }) => wake.wakeId) });
      return { status: 'accepted' as const, localId };
    }, signal);
  }
  expect(delivered).toEqual([{ person: 'alice', wakes: ['owner-one', 'owner-two'] }, { person: 'bob', wakes: ['contributor'] }]);
});

it('keeps the owner’s own unnamed wake apart from one that another person set off', async () => {
  vi.setSystemTime(new Date('2027-01-02T03:04:05.000Z'));
  const sessionId = 'calling-session';
  const wakes = openWakes();
  for (const [requestId, cause] of [['own', {}], ['other', { fromAnotherPerson: true }]] as const) {
    await wakes.control({ actionId: 'session.wake.schedule', sessionId, requestId, input: { inMinutes: 1 },
      actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({ requestRef: requestId, requester: null, ...cause,
        persona: { serverId: 'home', sessionId }, origin: null }) });
  }
  vi.setSystemTime(new Date('2027-01-02T03:05:05.000Z'));
  const texts: string[] = [];
  await wakes.flushDue(async ({ localId, text }) => { texts.push(text); return { status: 'accepted' as const, localId }; }, new AbortController().signal);
  expect(texts).toHaveLength(1);
  expect(texts[0]).toContain('own');
  expect(texts[0]).not.toContain('other');
});

it('arms the idle deadline and waits for cancellation instead of waking for an edited schedule', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2027-01-02T03:04:05.000Z'));
  const sessionId = 'calling-session';
  const wakes = openWakes();
  await wakes.control({ actionId: 'session.wake.schedule', sessionId, requestId: 'wake', input: { inMinutes: 1 } });
  const cancelled = new AbortController();
  const becameDue = vi.fn();
  const first = wakes.waitForDue(cancelled.signal).then(result => { if (result) becameDue(); });
  await wakes.control({ actionId: 'session.wake.cancel', sessionId, input: { wakeId: 'wake' } });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(becameDue).not.toHaveBeenCalled();
  cancelled.abort();
  await first;

  await wakes.control({ actionId: 'session.wake.schedule', sessionId, input: { inMinutes: 1 } });
  const next = wakes.waitForDue(new AbortController().signal);
  await vi.advanceTimersByTimeAsync(60_000);
  await expect(next).resolves.toBe(true);
});


it('reoffers a due wake with the same identity when the Session reconnects', async () => {
  vi.setSystemTime(new Date('2027-01-02T03:04:05.000Z'));
  const sessionId = 'calling-session';
  const connection = testConnection();
  const wakes = openWakes(sessionId, connection);
  await wakes.control({ actionId: 'session.wake.schedule', sessionId, input: { inMinutes: 1 } });
  vi.setSystemTime(new Date('2027-01-02T03:05:05.000Z'));
  const signal = new AbortController().signal;
  const admit = vi.fn(async (input: { localId: string; text: string }) => ({ status: 'accepted' as const, localId: input.localId }));
  admit.mockRejectedValueOnce(new Error('Home is disconnected'));
  await wakes.flushDue(admit, signal);
  const due = vi.fn();
  const waiting = wakes.waitForDue(signal).then(value => { due(value); });
  await wakes.flushDue(admit, signal);
  expect(admit).toHaveBeenCalledTimes(1);
  expect(due).not.toHaveBeenCalled();
  connection.reconnect();
  await waiting;
  expect(due).toHaveBeenCalledWith(true);
  await wakes.flushDue(admit, signal);
  expect(admit.mock.calls).toEqual([admit.mock.calls[0], admit.mock.calls[0]]);
  await expect(wakes.control({ actionId: 'session.wake.list', sessionId, input: {} })).resolves.toEqual({ wakes: [] });
});

it('publishes the Home’s final refusal and retires the wake across reconnect and restart', async () => {
  vi.setSystemTime(new Date('2027-01-02T03:04:05.000Z'));
  const sessionId = 'calling-session';
  const connection = testConnection();
  const publishRefusal = vi.fn(async () => {});
  const wakes = openWakes(sessionId, connection, publishRefusal);
  await wakes.control({ actionId: 'session.wake.schedule', sessionId, requestId: 'refused-wake', input: { inMinutes: 1 } });
  vi.setSystemTime(new Date('2027-01-02T03:05:05.000Z'));
  const signal = new AbortController().signal;
  await expect(wakes.waitForDue(signal)).resolves.toBe(true);
  const refusal = { status: 'rejected', code: 'session_access_forbidden',
    failureCause: { phase: 'session.message.send', errorClass: 'Error', errorCode: 'session_access_forbidden',
      nativeErrorReason: 'session_shared_view_only', httpStatus: null } } as const;
  const admit = vi.fn(async (_input: { localId: string }) => refusal);
  await wakes.flushDue(admit, signal);
  expect(publishRefusal).toHaveBeenCalledExactlyOnceWith(admit.mock.calls[0]?.[0].localId, refusal);
  connection.reconnect();
  const restarted = openWakes(sessionId, connection, publishRefusal);
  await restarted.flushDue(admit, signal);
  expect(admit).toHaveBeenCalledTimes(1);
  await expect(restarted.control({ actionId: 'session.wake.list', sessionId, input: {} })).resolves.toEqual({ wakes: [] });
});

it('parks after a due batch cannot be persisted and recovers its wake on restart', async () => {
  vi.setSystemTime(new Date('2027-01-02T03:04:05.000Z'));
  const sessionId = 'calling-session';
  const wakes = openWakes();
  await wakes.control({ actionId: 'session.wake.schedule', sessionId, input: { inMinutes: 1 } });
  vi.setSystemTime(new Date('2027-01-02T03:05:05.000Z'));
  const controller = new AbortController();
  await expect(wakes.waitForDue(controller.signal)).resolves.toBe(true);

  const schedules = join(homeDir, 'scheduled-session-wakes');
  const saved = join(homeDir, 'retained-schedules');
  await rename(schedules, saved);
  await writeFile(schedules, 'blocks creation of a schedule file');
  const admit = vi.fn(async (input: { localId: string; text: string }) => ({ status: 'accepted' as const, localId: input.localId }));
  await wakes.flushDue(admit, controller.signal);
  expect(admit).not.toHaveBeenCalled();

  const fired = vi.fn();
  const parking = wakes.waitForDue(controller.signal).then(result => { if (result) fired(); });
  await new Promise<void>(resolve => setImmediate(resolve));
  controller.abort();
  await parking;
  expect(fired).not.toHaveBeenCalled();

  await rm(schedules);
  await rename(saved, schedules);
  const restarted = openWakes();
  const restartedSignal = new AbortController().signal;
  await expect(restarted.waitForDue(restartedSignal)).resolves.toBe(true);
  await restarted.flushDue(admit, restartedSignal);
  expect(admit).toHaveBeenCalledTimes(1);
});
