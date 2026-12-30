import axios from 'axios';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { SESSION_CLOUD_DISCONNECTED_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { stageObservedExit } from '@/daemon/sessions/stageObservedExit';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';
import { cloudEngines } from './cloud';
import { openCloudSession, type CloudHome } from './host';

let home: CloudHome;
beforeAll(async () => { home = await createProtectedFirstInputHomeHarness(); });
afterAll(async () => { await home?.close(); });

const engines = cloudEngines.filter(engine => !engine.unsupported.restartRunning);

it.each(engines)('$agentId distinguishes a disconnected cloud turn from an explicit Stop', async engine => {
  const cases = ['close', 'crash', 'exit', 'stop'] as const;
  const outcomes = new Map<(typeof cases)[number], SessionTurnV1 | undefined>();

  for (const cause of cases) {
    const fixture = await home.createSession('', { enqueueImmediately: false });
    const vendor = engine.createVendor();
    let runtime: Awaited<ReturnType<typeof openCloudSession>> | undefined;
    try {
      runtime = await openCloudSession(engine, vendor, fixture, engine.retainedId);
      const originalRuntime = runtime;
      originalRuntime.send('first', 'First question');
      await originalRuntime.waitForTurnPublication('first');
      await vi.waitFor(async () => expect(await originalRuntime.readTurn('first')).toMatchObject({
        status: 'in_progress', agentTurnId: expect.any(String),
      }), { timeout: 15_000 });
      const resume = originalRuntime.readProviderId();
      if (cause === 'stop') await fixture.stopMachinePublisher();
      await originalRuntime.dispose();
      runtime = undefined;
      if (cause === 'crash' || cause === 'exit') {
        expect(await stageObservedExit({
          trackedSession: { pid: 123, happySessionId: fixture.sessionId, activeTurnId: 'first' },
          hostLost: cause === 'crash',
          ...(cause === 'exit' ? { publisherDisconnected: true } : {}),
          observedAt: Date.now(),
          async enqueueExactTurnEnd(mutation) {
            const response = await axios.post(`https://first-input.example.test/v1/sessions/${fixture.sessionId}/turns/mutations`, mutation);
            expect(response.data).toMatchObject({ success: true, applied: true });
          },
          releaseMarkerEvidence: async () => {},
        })).toMatchObject({ status: 'staged' });
      }
      await fixture.restartPublisher({ retireBeforeDispatch: true });
      runtime = await openCloudSession(engine, vendor, fixture, resume);
      outcomes.set(cause, await runtime.readTurn('first'));
      if (cause === 'crash' || cause === 'exit') {
        // Leave the vendor's first task running while a fresh publisher sends another prompt.
        runtime.send('second', 'Next question');
        await vi.waitFor(() => expect(vendor.submissions).toEqual(['First question', 'Next question']), { timeout: 15_000 });
      }
    } finally {
      vendor.dispose?.();
      try { await runtime?.dispose(); } finally { await fixture.close(); }
    }
  }

  expect(outcomes.get('close')).toMatchObject({ status: 'in_progress' });
  expect(outcomes.get('stop')).toMatchObject({ status: 'cancelled' });
  expect(outcomes.get('stop')?.lastRuntimeIssue?.code).not.toBe(SESSION_CLOUD_DISCONNECTED_TURN_ISSUE_CODE);
  for (const cause of ['close', 'crash', 'exit'] as const) {
    expect(outcomes.get(cause)?.lastRuntimeIssue?.code, cause).toBe(SESSION_CLOUD_DISCONNECTED_TURN_ISSUE_CODE);
  }
}, 90_000);
