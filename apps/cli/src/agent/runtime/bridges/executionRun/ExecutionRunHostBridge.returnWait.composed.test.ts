import { expect, it, vi } from 'vitest';

import { EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readAgentRoutingIdForContributionIdentity, indexAgentRoutingIdsByContributionIdentity } from '@/plugins/projection/registry/agentRoutingIdentity';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { readPendingExecutionRunWorkerUpdates } from '@/daemon/executionRunRegistry';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';
import { withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { createBundledPluginPublicationFsFixture } = await import('@/plugins/projection/registry/builtIn/locators.testkit');
  return createBundledPluginPublicationFsFixture(actual);
});

it.each(['answer', 'deadline', 'person-stop', 'shared-wait'] as const)('settles the worker report after a wait ends with %s', async mode => {
  using waits = vi.spyOn(ExecutionRunHostBridge.prototype, 'observeRunWait');
  const helper = createNativeSessionBoundary();
  await withAdmittedSessionRun({ parentRuntime: true, nativeParentTurn: true, resume: true,
    run: async fixture => {
      fixture.nativeOpen.mockImplementationOnce(helper.open);
      const agentId = readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(
        fixture.admittedRuntime.registry.contributes.agents), fixture.agentIdentity);
      if (!agentId) throw new Error('Fixture Agent is missing');
      await fixture.submitLeadPrompt('Ask the helper and wait for its answer.');
      const sessionId = fixture.session.sessionId;
      const result = fixture.rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1, {
        toolName: 'action_execute', toolCallId: crypto.randomUUID(),
        args: { actionId: EXECUTION_RUN_START_ACTION_ID_V1, input: {
          sessionId, intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId },
          childSelection: 'agentDefault', instructions: 'Return the answer.', permissionMode: 'read_only',
          retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
          waitForCompletion: true, ...(mode === 'deadline' ? { waitTimeoutSeconds: 1 } : {}),
        } },
      });
      await Promise.race([
        vi.waitFor(() => expect(helper.inputs).toHaveLength(1), { timeout: 15_000 }),
        result.then(value => { expect(value, JSON.stringify(value)).toMatchObject({ ok: true }); return helper.waitForInputs(1); }),
      ]);
      if (mode === 'person-stop' || mode === 'shared-wait') {
        await vi.waitFor(() => expect(waits).toHaveBeenCalledTimes(1));
        const [runId] = waits.mock.calls[0]!;
        const otherWait = mode === 'shared-wait' ? fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, {
          runId, timeoutSeconds: 30,
        }, { verifiedPeerAuthority: 'present_user' }) : undefined;
        if (otherWait) await vi.waitFor(() => expect(waits).toHaveBeenCalledTimes(2));
        const [localId] = fixture.readLeadInputs()[0]?.inputIds ?? [];
        expect(localId).toBeDefined();
        await expect(fixture.rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_INPUT_CANCEL_EXACT_TURN_V1,
          { sessionId, localId }, { verifiedPeerAuthority: 'present_user' })).resolves.toMatchObject({ ok: true });
        if (otherWait) {
          expect(helper.isDisposed()).toBe(false);
          helper.complete(JSON.stringify({ summary: 'The other waiter gets this answer', deliverables: [] }));
          await expect(otherWait).resolves.toMatchObject({ ok: true, status: 'succeeded' });
        } else {
          await vi.waitFor(() => expect(helper.isDisposed()).toBe(true), { timeout: 10_000 });
        }
        await result;
        return;
      }
      if (mode === 'deadline') {
        await expect(result).resolves.toMatchObject({ ok: true, result: { wait: { ok: false } } });
      }
      helper.complete(JSON.stringify({ summary: 'The waited-for answer', deliverables: [] }));
      if (mode === 'answer') {
        await expect(result).resolves.toMatchObject({ ok: true, result: { wait: { ok: true, status: 'succeeded' } } });
      } else {
        await vi.waitFor(async () => expect(await readPendingExecutionRunWorkerUpdates()).toHaveLength(1));
      }
      fixture.completeLeadTurn();
      await vi.waitFor(async () => expect(await readPendingExecutionRunWorkerUpdates()).toEqual([]), { timeout: 10_000 });
      expect(fixture.readLeadInputs()).toHaveLength(mode === 'answer' ? 1 : 2);
      if (mode === 'deadline') expect(JSON.stringify(fixture.readLeadInputs().at(-1))).toContain('The waited-for answer');
    },
  });
}, 60_000);
