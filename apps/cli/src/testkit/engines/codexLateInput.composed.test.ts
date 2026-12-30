import { withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { expect, it, vi } from 'vitest';

import { OTHER_DEVICE_HEADER, withAdmittedSessionRun } from '@/agent/runtime/bridges/executionRun/testkit/admittedSessionRun.composed';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';

import { withCodexEngine } from './codex';
import { openSession } from './host';

type Vendor = Parameters<Parameters<typeof withCodexEngine>[0]>[0]['vendor'];
const firstInput = 'Explain the change';
const nextInput = 'Add a test';
const firstAnswer = 'The change is explained';
const nextAnswer = 'The test is added';

async function finishWhileSteerWaits(vendor: Vendor, send: () => Promise<void>, answer: string) {
  const release = Promise.withResolvers<void>();
  const received = vendor.holdSteerBeforeHandling(release.promise);
  try {
    await send();
    await received;
    await vendor.say(answer);
    await vendor.finishTurn();
  } finally {
    release.resolve();
  }
}

async function expectNextTurn(vendor: Vendor) {
  await vi.waitFor(() => expect(vendor.prompts.map(prompt => prompt.text)).toEqual([
    expect.stringContaining(firstInput), expect.stringContaining(nextInput),
  ]), { timeout: 5_000 });
  expect(vendor.steers).toEqual([expect.stringContaining(nextInput)]);
}

it('sends an unread addition in its own Session turn', () => withCodexEngine(async engine => {
  const { vendor } = engine;
  const home = await createProtectedFirstInputHomeHarness();
  try {
    const stored = await home.createSession(firstInput, { enqueueViaAccountHttp: true, metadata: { path: engine.cwd } });
    try {
      const session = await openSession(engine, null, undefined, undefined, stored);
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
        await finishWhileSteerWaits(vendor, async () => {
          await stored.enqueueOwnerInput(nextInput, undefined, undefined, { v: 1, kind: 'steer_if_active' });
        }, firstAnswer);
        await expectNextTurn(vendor);
        await vendor.say(nextAnswer);
        await vendor.finishTurn();
        await vi.waitFor(async () => {
          const transcript = JSON.stringify(await stored.readTranscript(), (_key, value) => typeof value === 'bigint' ? String(value) : value);
          expect(transcript).toContain(firstAnswer);
          expect(transcript).toContain(nextAnswer);
          expect(await stored.readPending()).toEqual([]);
          const projection = await stored.client.readSessionTurnsProjection();
          expect(projection?.turns.map(turn => turn.status)).toEqual(['completed', 'completed']);
        }, { timeout: 5_000 });
        expect(vendor.prompts).toHaveLength(2);
      } finally {
        await session.dispose();
      }
    } finally {
      await stored.close();
    }
  } finally {
    await home.close();
  }
}), 30_000);

it.each(['background Run', 'kept Run'] as const)('sends an unread addition in its own turn in a %s', kind => withCodexEngine(async engine => {
  const { vendor } = engine;
  const kept = kind === 'kept Run';
  const transcript: unknown[] = [];
  await withAdmittedSessionRun({
    parentRuntime: true, directOwner: true, steer: true, resume: kept,
    verifiedRunPendingSender: 'authenticatedAccount',
    observeTranscriptObservation: row => transcript.push(row),
    observeLiveTranscript: () => {},
    async run({ bridge, credentials, nativeOpen, requesterWorkAttributionV1, serverHttpBaseUrl, session, start }) {
      if (!bridge) throw new Error('Missing Run host');
      nativeOpen.mockImplementation((request, context) => engine.runtime.sessions.open({
        ...request, cwd: engine.cwd, launchEnvironment: { ...request.launchEnvironment, values: { ...engine.env } },
      }, { ...context, services: { ...context.services, ...engine.services } }));

      const unsubscribe = session.subscribeExecutionRunPendingTarget(target => bridge.reconcilePendingExecutionRunTarget(target));
      const { runId } = await start({
        instructions: kept ? '' : firstInput, intent: 'delegate', ioMode: 'streaming', permissionMode: 'workspace_write',
        ...(kept ? { runClass: 'long_lived', retentionPolicy: 'resumable' } : {
          runClass: 'bounded', retentionPolicy: 'ephemeral',
          actionRequestAttributionV1: {
            requestRef: 'start', requester: { serverId: 'srv_admitted_home', accountId: 'alice' },
            persona: { serverId: 'srv_admitted_home', sessionId: session.sessionId }, origin: null,
          },
        }),
      });
      const url = `${serverHttpBaseUrl}/v2/sessions/${session.sessionId}/execution-runs/${runId}/pending`;
      const headers = { authorization: `Bearer ${credentials.token}`, 'content-type': 'application/json', [OTHER_DEVICE_HEADER]: '1' };
      async function send(text: string, kind: 'enqueue' | 'steer_if_active') {
        const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify({
          v: 1, localId: text, targetMachineId: requesterWorkAttributionV1.machineId, requestedAction: { v: 1, kind },
          content: { t: 'plain', v: { role: 'user', content: { type: 'text', text },
            meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }),
          } },
        }) });
        expect(response.status).toBe(200);
      }
      const answer = (summary: string) => kept ? summary : JSON.stringify({ summary, deliverables: [] });
      try {
        if (kept) await send(firstInput, 'enqueue');
        await vi.waitFor(() => {
          expect(vendor.prompts).toHaveLength(1);
          expect(bridge.getPublic(runId)?.turnInFlight).toBe(true);
        }, { timeout: 5_000 });
        await finishWhileSteerWaits(vendor, () => send(nextInput, 'steer_if_active'), answer(firstAnswer));
        await expectNextTurn(vendor);
        await vendor.say(answer(nextAnswer));
        await vendor.finishTurn();
        await vi.waitFor(() => {
          const state = bridge.getPublic(runId);
          expect(state).toMatchObject(kept ? {
            status: 'running', turnInFlight: false, inputTurns: { last: { state: 'completed' } },
          } : { status: 'succeeded' });
          const stored = JSON.stringify(transcript);
          expect(stored).toContain(firstAnswer);
          expect(stored).toContain(nextAnswer);
        }, { timeout: 5_000 });
        const pending = await fetch(url, { headers });
        expect(await pending.json()).toMatchObject({ pending: [] });
        expect(vendor.prompts).toHaveLength(2);
      } finally {
        unsubscribe();
        vendor.endConnection();
        await bridge.stop(runId);
      }
    },
  });
}), 30_000);
