import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { expect, it, vi } from 'vitest';

import { EXECUTION_RUN_GET_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readAgentRoutingIdForContributionIdentity, indexAgentRoutingIdsByContributionIdentity } from '@/plugins/projection/registry/agentRoutingIdentity';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { sessionMcpTestTransport } from '@/mcp/runtime/sessionMcpClient.testkit';
import { cancelSessionInput } from '@/session/services/cancelSessionInput';
import { startHappyServer } from '@/mcp/startHappyServer';
import { readPendingExecutionRunWorkerUpdates } from '@/daemon/executionRunRegistry';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';
import { withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { createBundledPluginPublicationFsFixture } = await import('@/plugins/projection/registry/builtIn/locators.testkit');
  return createBundledPluginPublicationFsFixture(actual);
});

it.each(['answer', 'deadline', 'person-stop', 'shared-wait', 'session-stop'] as const)('settles the worker report after a wait ends with %s', async mode => {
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
      const args = { actionId: EXECUTION_RUN_START_ACTION_ID_V1, input: {
        sessionId, intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId },
        childSelection: 'agentDefault', instructions: 'Return the answer.', permissionMode: 'read_only',
        retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        waitForCompletion: true, ...(mode === 'deadline' ? { waitTimeoutSeconds: 1 } : {}),
      } };
      if (mode === 'session-stop') {
        const server = await startHappyServer(fixture.session, {
          sessionCredentials: fixture.credentials,
          pluginRuntimeRegistryLease: fixture.admittedRuntime.lease,
        });
        const client = new Client({ name: 'session-stop-wait', version: '1' });
        try {
          await client.connect(sessionMcpTestTransport(server));
          const result = client.callTool({ name: 'action_execute', arguments: args });
          // Stop as soon as the wait is registered, while the helper is still starting.
          await Promise.race([
            vi.waitFor(() => expect(waits).toHaveBeenCalledOnce(), { timeout: 15_000 }),
            result.then(value => { throw new Error(JSON.stringify(value)); }),
          ]);
          await fixture.rpc.invokeLocal('abort', {}, { verifiedPeerAuthority: 'present_user' });
          await result;
          await vi.waitFor(() => expect(helper.isDisposed()).toBe(true));
        } finally {
          await client.close();
          server.stop();
        }
        return;
      }
      const result = fixture.rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1, {
        toolName: 'action_execute', toolCallId: crypto.randomUUID(), args,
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

it.each(['starting', 'reopened'] as const)('settles the captured wait when the helper is %s', async mode => {
  const helper = createNativeSessionBoundary();
  const reopened = createNativeSessionBoundary();
  let captureAtRegistration: ((runId: string) => void) | undefined;
  await withAdmittedSessionRun({ directOwner: true, parentActive: true, resume: true,
    observePublicRunState(run) { captureAtRegistration?.(run.runId); },
    run: async fixture => {
      const bridge = fixture.bridge;
      if (!bridge) throw new Error('Expected the direct Run host');
      fixture.nativeOpen.mockImplementationOnce(helper.open).mockImplementationOnce(reopened.open);
      const starter = { kind: 'session' as const, sessionId: fixture.session.sessionId, requestLocalId: 'stopped-input' };
      let settle: ReturnType<ExecutionRunHostBridge['captureExclusivelyWaitedRuns']> | undefined;
      captureAtRegistration = runId => {
        captureAtRegistration = undefined;
        // The initial publication happens synchronously after Run registration, before controller registration.
        const releaseWait = bridge.observeRunWait(runId, starter);
        settle = bridge.captureExclusivelyWaitedRuns(starter);
        releaseWait();
      };
      const { runId } = await fixture.start({ retentionPolicy: 'resumable',
        ...(mode === 'reopened' ? { runClass: 'long_lived' as const, instructions: '' } : {}),
        requesterWorkAttributionV1: fixture.requesterWorkAttributionV1,
        launchOrigin: { kind: 'session', sessionId: starter.sessionId, startedBy: { requestLocalId: starter.requestLocalId } } });
      if (!settle) throw new Error('Expected to capture the wait at Run registration');
      if (mode === 'reopened') {
        await helper.waitForOpens(1);
        expect(await bridge.stop(runId)).toMatchObject({ ok: true });
        await bridge.waitForTerminal(runId);
        await helper.whenDisposed();
        const finished = bridge.get(runId);
        expect(finished).toMatchObject({ status: 'cancelled', terminalOccurrenceId: expect.any(String) });
        const sent = await bridge.send(runId, { message: 'Look again.', resume: true });
        expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
        await reopened.waitForInputs(1);
        expect(settle()).toBeUndefined();
        expect(bridge.get(runId)).toMatchObject({ status: 'running', terminalOccurrenceId: finished?.terminalOccurrenceId });
        expect(reopened.isDisposed()).toBe(false);
        expect(await bridge.stop(runId)).toMatchObject({ ok: true });
        await bridge.waitForTerminal(runId);
        return;
      }
      await helper.waitForInputs(1);
      expect(settle()).toEqual(new Set([runId]));
      await vi.waitFor(() => expect(helper.isDisposed()).toBe(true), { timeout: 10_000 });
      expect(bridge.getPublic(runId)?.status).toBe('cancelled');
    },
  });
}, 60_000);

it.each(['session-stop', 'workflow-input-stop', 'shared-wait'] as const)(
  'stops only exclusive Run output waits on %s', async mode => {
    const background = createNativeSessionBoundary();
    const foreground = createNativeSessionBoundary();
    using reads = vi.spyOn(ExecutionRunHostBridge.prototype, 'waitForOutput');
    await withAdmittedSessionRun({
      parentRuntime: true,
      nativeParentTurn: true,
      resume: true,
      registerHomeRoutes(home) {
        home.post('/v2/sessions/admitted-session/pending/:id/discard', async (_request, reply) =>
          reply.code(404).send({ error: 'not-found' }));
      },
      run: async fixture => {
        await fixture.submitLeadPrompt('Start independent work and wait for the other helper.');
        fixture.nativeOpen.mockImplementationOnce(background.open);
        const backgroundRun = await fixture.startAttachedFromLead();
        await background.waitForInputs(1);
        fixture.nativeOpen.mockImplementationOnce(foreground.open);
        const { runId: foregroundRunId } = await fixture.startAttachedFromLead();
        await foreground.waitForInputs(1);

        const waitForOutput = { kind: 'review_walkthrough', comparisonId: 'comparison' };
        const waiting = fixture.rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1, {
          toolName: 'action_execute',
          toolCallId: crypto.randomUUID(),
          args: { actionId: EXECUTION_RUN_GET_ACTION_ID_V1,
            input: { sessionId: fixture.session.sessionId, runId: foregroundRunId, waitForOutput } },
        });
        await Promise.race([
          vi.waitFor(() => expect(reads).toHaveBeenCalledWith(foregroundRunId, waitForOutput, expect.anything()),
            { timeout: 12_000 }),
          waiting.then(() => { throw new Error('The Run output wait ended before Stop.'); }),
        ]);
        const otherWait = mode === 'shared-wait' ? fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET,
          { runId: foregroundRunId, waitForOutput }, { verifiedPeerAuthority: 'present_user' }) : undefined;
        if (otherWait) await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(2));

        if (mode === 'workflow-input-stop') {
          const [localId] = fixture.readLeadInputs()[0]?.inputIds ?? [];
          if (!localId) throw new Error('Missing admitted step input');
          await expect(cancelSessionInput({ credentials: fixture.credentials, sessionId: fixture.session.sessionId, localId }))
            .resolves.toMatchObject({ kind: 'turn_cancel_requested' });
        } else {
          await fixture.rpc.invokeLocal('abort', {}, { verifiedPeerAuthority: 'present_user' });
        }

        await waiting;
        background.complete(JSON.stringify({ summary: 'Background work completed', deliverables: [] }));
        const observeRun = (runId: string) => fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_WAIT,
          { runId, timeoutSeconds: 10 }, { verifiedPeerAuthority: 'present_user' });
        await expect(observeRun(backgroundRun.runId)).resolves.toMatchObject({ ok: true, status: 'succeeded' });
        if (otherWait) {
          expect(foreground.isDisposed()).toBe(false);
          foreground.complete(JSON.stringify({ summary: 'Shared work completed', deliverables: [] }));
          await expect(otherWait).resolves.toMatchObject({ run: { status: 'succeeded' } });
        } else {
          await vi.waitFor(() => expect(foreground.isDisposed()).toBe(true), { timeout: 5_000 });
          await expect(observeRun(foregroundRunId)).resolves.toMatchObject({ ok: true, status: 'cancelled' });
        }
      },
    });
  }, 60_000,
);
