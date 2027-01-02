import { describe, expect, it, vi } from 'vitest';
import { realpathSync } from 'node:fs';
import { configuration } from '@/configuration';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';

// The fixture's real publication policy imports fs; load it before replacing that boundary.
const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () => (
  import('@/plugins/projection/registry/builtIn/locators.testkit')
));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return createBundledPluginPublicationFsFixture(actual);
});

import { runRequesterAttributionCase, withAdmittedSessionRun, type AdmittedSessionRunFixture } from './testkit/admittedSessionRun.composed';

import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema,
  ReviewCommentCreateRequestV1Schema, ReviewCommentV1Schema } from '@happier-dev/protocol';
import { createActionExecutor, freezeActionCompletionContractV1, getActionSpec, prepareActionCompletionV1,
  readActionCompletionRunObservationV1, resumeActionCompletionV1 } from '@happier-dev/protocol/actions';
import { EXECUTION_RUN_START_ACTION_ID_V1, EXECUTION_RUN_WAIT_ACTION_ID_V1, REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readBackendTargetRefV2, resolveBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { AGENT_TURN_OUTPUT_LIMIT } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionTranscriptObservationInputSchema } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { renderWorkerUpdatePromptBlockV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { createExecutionRunLiveWorkProducer, listExecutionRunMarkers, readRetainedExecutionRunRecord, retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { createManagedActivityInventory } from '@/daemon/lifecycle/managedActivity';
import { createClaudeNativeRuntime } from '../../../../../../../packages/plugins/claude/src/agent/runtime/nativeRuntime';
import {
  createDetachedClaudeExec, createEventsFixture, createPluginContextFixture, createSdkExecFixture, createTerminalHostFixture,
} from '../../../../../../../packages/plugins/claude/src/agent/runtime/engine.testkit';
import { createClaudeAgentSdkTurnOperations } from '../../../../../../../packages/plugins/claude/src/agent/runtime/remote/sdk/session';
import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { SessionInputAdmissionReceiptV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { createTurnRequester } from '@/agent/runtime/session/turn/turnRequester';
import { createHostWorkerUpdatePublication } from '@/agent/runtime/session/contextOnly/hostWorkerUpdatePublication';
import { indexAgentRoutingIdsByContributionIdentity, readAgentRoutingIdForContributionIdentity } from '@/plugins/projection/registry/agentRoutingIdentity';

import { createNativeSessionBoundary } from './testkit/nativeSessionContext';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { buildActionExecutorContextForRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { createExecutionRunRpcActionDeps, createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { registerExecutionRunHandlers } from '@/rpc/handlers/executionRuns';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { acquireExecutionRunRuntimeSnapshot } from '@/rpc/handlers/executionRuns/acquireExecutionRunRuntimeSnapshot';
import type { ExecutionRunHostBridge } from './ExecutionRunHostBridge';
import { projectExecutionRunGetResponse, projectExecutionRunSessionUpdateState } from './publicState';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { createLocalScmRepositoryFixture, runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { createReviewRunCommentService } from '@/agent/executionRuns/profiles/review/reviewComments';
import type { ReviewCommentActionExecutor } from '@/agent/reviews/comments/executor';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { captureScmComparison, readCapturedScmComparison } from '@/scm/comparisons/captureScmComparison';
import { scmDiffSummaryResultStore } from '@/agent/executionRuns/tasks/scmDiffSummary/results/resultStore';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { resolveAgentCliOverrideEnvKey } from '@happier-dev/cli-common/agents/resolution';
import type {
  AgentExecutionRunConversationEventV1,
  AgentExecutionRunConversationRuntimeV1,
  AgentSessionRuntimeEvent,
  AgentSessionSendRequest,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { createInMemoryReviewRecordPortV1 } from '../../../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { CLAWPATCH_PLUGIN } from '../../../../../../../packages/plugins/review-slices/src/manifest';
import { ROBOREV_PLUGIN } from '../../../../../../../packages/plugins/review-panels/src/manifest';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';

const presentUser = { verifiedPeerAuthority: 'present_user' } as const;
const readRun = async (fixture: AdmittedSessionRunFixture, runId: string) => fixture.bridge
  ? fixture.bridge.getPublic(runId)!
  : ExecutionRunGetResponseSchema.parse(await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId }, presentUser)).run;
const wait = (fixture: AdmittedSessionRunFixture, runId: string) => fixture.bridge
  ? fixture.bridge.waitForTerminal(runId) : fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, { runId }, presentUser);
const send = (fixture: AdmittedSessionRunFixture, runId: string, message: string, resume = false) => fixture.bridge
  ? fixture.bridge.send(runId, { message, resume }) : fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_SEND, { runId, message, resume }, presentUser);
const stop = (fixture: AdmittedSessionRunFixture, runId: string) => fixture.bridge
  ? fixture.bridge.stop(runId) : fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId }, presentUser);
const rawStart = (fixture: AdmittedSessionRunFixture, input: Record<string, unknown> = {}) => fixture.rpc.invokeLocal(
  SESSION_RPC_METHODS.EXECUTION_RUN_START, {
    sessionId: fixture.session.sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
    instructions: 'Inspect.', permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded',
    ioMode: 'request_response', modelSelection: null, connectedServices: null, ...input,
  }, presentUser);

describe('ExecutionRunHostBridge admitted registry integration', () => {
  it.each(['session', 'detached'] as const)('counts a reported Claude command after the %s Run answers', async scope => {
    let holdTranscriptAck = false;
    let releaseTranscriptAck!: () => void;
    const transcriptAck = new Promise<void>(resolve => { releaseTranscriptAck = resolve; });
    await withAdmittedSessionRun({ directOwner: true, resume: true, machineRunOwner: true,
      beforeTranscriptAck: async () => { if (holdTranscriptAck) await transcriptAck; },
      machineRunAgentIsolation: requester => ({
        requesterIdentity: { kind: 'isolated', requester, separationRequired: false },
        read: () => undefined,
      }),
      run: async fixture => {
        const sdk = createSdkExecFixture();
        const boundary = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: sdk.service });
        const runtime = createClaudeNativeRuntime({
          resolveSupportsEffort: async () => false, resolveSupportsSystemPromptSnapshotOff: async () => false,
          openSession: async ({ request }) => createClaudeAgentSdkTurnOperations({
            ctx: boundary, directory: request.cwd, happierSessionId: request.sessionId, launchEnv: {},
            permissionMode: 'default', enableSessionResumability: true, publishTranscriptMessages: true,
          }),
        });
        fixture.nativeOpen.mockImplementation((request, context) => Promise.resolve(runtime.sessions.open(request, context)));
        fixture.nativeDetachedOpen.mockImplementation((request, context) => Promise.resolve(runtime.sessions.open(request, {
          ...context, services: { ...context.services, exec: createDetachedClaudeExec(sdk),
            logger: boundary.logger, settings: boundary.settings, storage: boundary.storage },
          executionRun: { ...context.executionRun, services: { ...context.executionRun.services,
            hooks: boundary.agentRuntime.sessionHooks, fileFollow: boundary.agentRuntime.transcripts.fileFollow,
          } },
        })));
        const { runId } = await fixture.start({ ...(scope === 'detached' ? { sessionId: null, intent: 'agent' } : {}), instructions: '',
          retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
          requesterWorkAttributionV1: fixture.requesterWorkAttributionV1 });
        const openInventory = () => createManagedActivityInventory({ producers: [createExecutionRunLiveWorkProducer()] });
        let inventory = openInventory();
        const providerSessionId = '20cfb13d-b6d8-4502-a28a-d54a94962b8c';
        const emit = (row: Record<string, unknown>) => sdk.emit({ session_id: providerSessionId, ...row });
        const answer = async (text: string, speedReported = false) => {
          await emit({ type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text }] } });
          await emit({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: text, queued_turn_count: 0,
            fast_mode_state: 'off', ...(speedReported ? { usage: { speed: 'standard' } } : {}) });
          await vi.waitFor(async () => expect(await readRun(fixture, runId)).toMatchObject({
            status: 'running', turnInFlight: false, inputTurns: { last: { state: 'completed', result: { kind: 'text', value: text } } },
          }));
        };
        let messageNumber = 0;
        const sendMessage = (message: string) => fixture.bridge!.send(runId, { message, localInputId: `message-${++messageNumber}` });
        const startCommand = async (taskId: string) => {
          const toolUseId = `toolu_${taskId}`;
          await emit({ type: 'assistant', uuid: `call-${taskId}`, message: { role: 'assistant', stop_reason: 'tool_use', content: [
            { type: 'tool_use', id: toolUseId, name: 'Bash', input: { command: 'sleep 120', run_in_background: true } },
          ] } });
          await emit({ type: 'system', subtype: 'task_started', task_id: taskId, tool_use_id: toolUseId,
            task_type: 'local_bash', is_backgrounded: true });
          await emit({ type: 'user', uuid: `launch-${taskId}`, message: { role: 'user', content: [
            { type: 'tool_result', tool_use_id: toolUseId, content: 'Background command started.' },
          ] }, tool_use_result: { backgroundTaskId: taskId, stdout: '', stderr: '', interrupted: false } });
        };
        try {
          expect(await readRun(fixture, runId)).not.toHaveProperty('effectiveSpeed');
          const first = await sendMessage('Answer without background work');
          expect(first, JSON.stringify(first)).toMatchObject({ ok: true });
          if (scope === 'session') await sdk.emitSessionHook(providerSessionId, { hook_event_name: 'SessionStart', source: 'startup',
            transcript_path: join(fixture.directory, 'native.jsonl') });
          await answer('No command');
          expect(await readRun(fixture, runId)).not.toHaveProperty('effectiveSpeed');
          await vi.waitFor(async () => expect(await inventory.readDecision()).toMatchObject({ kind: 'idle' }));

          await expect(sendMessage('Leave a command running')).resolves.toMatchObject({ ok: true });
          await startCommand('reported-command');
          await answer('Command is running', true);
          expect(await readRun(fixture, runId)).toMatchObject({ requestedSpeed: 'not_set', effectiveSpeed: 'standard' });
          await vi.waitFor(async () => expect(await inventory.readDecision()).toMatchObject({ kind: 'busy', reasons: ['execution_run'] }));
          inventory.dispose();
          await fixture.restartDaemon();
          inventory = openInventory();
          await expect(inventory.readDecision()).resolves.toMatchObject({ kind: 'busy', reasons: ['execution_run'] });

          await expect(sendMessage('Answer again while it runs')).resolves.toMatchObject({ ok: true });
          await answer('Still running');
          expect(await readRun(fixture, runId)).toHaveProperty('effectiveSpeed', 'standard');
          await vi.waitFor(async () => {
            expect((await readRetainedExecutionRunRecord(runId))?.state.effectiveSpeed).toBe('standard');
          });
          // The SDK announces command exit and a final tool result together. Home can acknowledge the result later.
          holdTranscriptAck = scope === 'session';
          await emit({ type: 'system', subtype: 'task_notification', uuid: 'command-completed',
            task_id: 'reported-command', tool_use_id: 'toolu_reported-command', status: 'completed', summary: 'Command finished.' });
          if (scope === 'session') {
            await vi.waitFor(async () => {
              const retained = (await readRetainedExecutionRunRecord(runId))?.state;
              expect(retained).toBeDefined();
              expect(retained?.nativeRuntimeActivity).toBeUndefined();
            });
          }
          releaseTranscriptAck();
          await vi.waitFor(async () => expect(await readRun(fixture, runId)).toMatchObject({
            status: 'running', turnInFlight: false, inputTurns: { last: { state: 'completed' } },
          }));
          await vi.waitFor(async () => expect(await inventory.readDecision()).toMatchObject({ kind: 'idle' }));

          await expect(sendMessage('Leave one more command running')).resolves.toMatchObject({ ok: true });
          await startCommand('interrupted-command');
          await answer('Second command is running');
          await vi.waitFor(async () => expect(await inventory.readDecision()).toMatchObject({ kind: 'busy', reasons: ['execution_run'] }));
          await sdk.exitWith({ exitCode: null, signal: 'SIGKILL' });
          await vi.waitFor(async () => expect(await inventory.readDecision()).toMatchObject({ kind: 'idle' }));
        } finally {
          releaseTranscriptAck();
          inventory.dispose();
          await stop(fixture, runId);
        }
      },
    });
  });

  it('settles a native input rejection on Resume through the Run host with its original cause and custody', async () => {
    await withAdmittedSessionRun({ directOwner: true, resume: true, machineRunOwner: true,
      machineRunAgentIsolation: requester => ({
        requesterIdentity: { kind: 'isolated', requester, separationRequired: false },
        read: () => undefined,
      }),
      run: async fixture => {
        const bridge = fixture.bridge!;
        const runId = 'retained-native-run';
        const providerSessionId = 'retained-provider-session';
        const localInputId = 'retained-native-input';
        const actionRequestId = 'retained-native-send';
        const agentId = readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(
          fixture.admittedRuntime.registry.contributes.agents), fixture.agentIdentity)!;
        const backendTarget = { kind: 'builtInAgent' as const, agentId };
        await retainExecutionRunState({
          runId, callId: 'retained-call', sidechainId: 'retained-sidechain', sessionId: null,
          depth: 0, intent: 'agent', backendTarget, backendId: agentId, instructions: '',
          permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
          status: 'cancelled', startedAtMs: 1, finishedAtMs: 2, launch: { cwd: fixture.directory },
          requesterWorkAttributionV1: fixture.requesterWorkAttributionV1,
          resumeHandle: { kind: 'provider_session.v1', backendTarget: readBackendTargetRefV2(backendTarget), providerSessionId },
        });
        const diagnostic = { code: 'provider_request_rejected', severity: 'error' as const, details: { failureCause: {
          phase: 'turn_start', failureReason: 'unclassified_provider_error', providerErrorCode: -32602,
          providerErrorMessage: 'The request contains an invalid input parameter',
        } } };
        const dispose = vi.fn(async () => {});
        let emit: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
        const send = vi.fn<AgentExecutionRunConversationRuntimeV1['send']>(async input => {
          emit?.({ kind: 'input-rejected', inputIds: input.inputIds, diagnostic, retryable: false });
          return { status: 'rejected', diagnostic };
        });
        fixture.nativeDetachedOpen.mockImplementation(async () => ({
          watch(listener) { emit = listener; return { dispose() {} }; },
          send, dispose,
        }));
        const rpc = createExecutionRunRpcActionDeps({ manager: bridge, context: { sessionId: null, cwd: fixture.directory },
          isExecutionRunsEnabled: () => true, policy: { boundedTimeoutMs: null,
            reviewBoundedTimeoutMs: null, maxTurns: null, allowIoModes: new Set(['streaming', 'request_response']) } });
        const caller = { requesterWorkAttributionV1: fixture.requesterWorkAttributionV1, actionRequestId };
        const result = await rpc.detachedExecutionRunSend!(null, { runId, resume: true, localInputId, message: 'Submit this input once' }, caller);
        const error = 'This message was not accepted: The request contains an invalid input parameter. Change it, then send again.';
        expect(result).toMatchObject({ ok: false, errorCode: diagnostic.code, error, failureCause: {
          phase: 'agent.turn_start', errorCode: diagnostic.code, nativeErrorCode: '-32602', httpStatus: null, requestId: actionRequestId,
        } });
        expect(ExecutionRunGetResponseSchema.parse(await rpc.executionRunGet!(null, { runId }, caller)).run)
          .toMatchObject({ status: 'failed', error: { code: diagnostic.code, message: error,
            failureCause: { phase: 'agent.turn_start', nativeErrorCode: '-32602', requestId: actionRequestId } } });
        await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
        expect(fixture.nativeDetachedOpen).toHaveBeenCalledOnce();
        expect(fixture.nativeDetachedOpen.mock.calls[0]?.[0]).toMatchObject({ kind: 'resume', checkpointId: providerSessionId });
        expect(send).toHaveBeenCalledOnce();
        expect(send.mock.calls[0]?.[0].inputIds).toEqual([localInputId]);
      },
    });
  });

  it('counts only a lead’s direct Run while its turn works', async () => {
    await withAdmittedSessionRun({ directOwner: true, resume: true, run: async fixture => {
      const direct = createNativeSessionBoundary();
      const personal = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementationOnce(direct.open).mockImplementationOnce(personal.open);
      const bridge = fixture.bridge!;
      const session = fixture.session;
      const publication = createHostWorkerUpdatePublication({ getSession: () => session, agentId: 'codex' });
      session.setExecutionRunWorkerUpdateSource(bridge);
      publication.bind(session);
      const requester = fixture.requesterWorkAttributionV1;
      const started = await fixture.start({ instructions: '', runClass: 'long_lived', retentionPolicy: 'resumable',
        launchOrigin: { kind: 'session', sessionId: session.sessionId }, requesterWorkAttributionV1: requester });
      let other: Awaited<ReturnType<AdmittedSessionRunFixture['start']>> | undefined;
      try {
        await vi.waitFor(() => expect(direct.opens, JSON.stringify(bridge.getPublic(started.runId))).toHaveLength(1));
        expect(await send(fixture, started.runId, 'Inspect.')).toMatchObject({ ok: true });
        await vi.waitFor(() => expect(direct.inputs, JSON.stringify(bridge.getPublic(started.runId))).toHaveLength(1));
        other = await fixture.start({ launchOrigin: { kind: 'session', sessionId: session.sessionId }, personStarterAccountId: 'alice' });
        const otherRunId = other.runId;
        await vi.waitFor(() => expect(personal.inputs, JSON.stringify(bridge.getPublic(otherRunId))).toHaveLength(1));
        expect(session.readActiveExecutionRunCount()).toBe(1);
        const { registerExecutionRunActionRpcHandlers } = await import('@/rpc/handlers/executionRuns/actionRpcRegistration');
        const { SESSION_RPC_METHODS } = await import('@happier-dev/protocol/rpc/methods');
        const rpc = new RpcHandlerManager({ scopePrefix: session.sessionId, encryptionMode: 'plain' });
        const executor = createExecutionRunRpcActionExecutor({ manager: bridge,
          context: { sessionId: session.sessionId, cwd: fixture.directory, serverId: requester.serverId,
            runtimeAccountId: 'installed', guestSessionRequesterAccountId: requester.accountId },
          isExecutionRunsEnabled: () => true, policy: { boundedTimeoutMs: null,
            reviewBoundedTimeoutMs: null, maxTurns: null, allowIoModes: new Set(['streaming', 'request_response']) } });
        registerExecutionRunActionRpcHandlers(rpc, { executor, defaultSessionId: session.sessionId, serverId: requester.serverId });
        const caller = { kind: 'session' as const, sessionId: session.sessionId, starterDepth: 0, turnDepth: 1 };
        const readAround = (includeRuns?: true) => rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_LIST, {}, {
          localActionContext: { surface: 'agent', authority: 'account_automation', actionCaller: caller,
            actionRequestAttributionV1: {
              requestRef: 'turn', fromAnotherPerson: true,
              requester: { serverId: requester.serverId, accountId: requester.accountId },
              persona: { serverId: requester.serverId, sessionId: session.sessionId }, origin: null,
            },
            requesterWorkAttributionV1: requester, sessionAroundRunOptions: { includeRuns } },
        });
        expect(await readAround()).toEqual({ runs: [], around: { working: 1 } });
        expect(await readAround(true)).toMatchObject({ around: { working: 1, entries: [{
          relation: 'helper', address: { sessionId: session.sessionId, runId: started.runId },
        }] } });
        direct.complete();
        await vi.waitFor(() => expect(bridge.getPublic(started.runId)).toMatchObject({ status: 'running', turnInFlight: false }));
        expect(session.readActiveExecutionRunCount()).toBe(0);
        expect(await readAround(true)).toMatchObject({ around: { working: 0, entries: [{
          relation: 'helper', state: 'running', address: { sessionId: session.sessionId, runId: started.runId },
        }] } });
        const agentId = readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(
          fixture.admittedRuntime.registry.contributes.agents), fixture.agentIdentity)!;
        const backendTarget = { kind: 'builtInAgent' as const, agentId };
        const finishedAtMs = Date.now();
        await retainExecutionRunState({
          runId: 'recoverable-neighbour', callId: 'retained-call', sidechainId: 'retained-sidechain', sessionId: session.sessionId,
          depth: 0, intent: 'agent', backendTarget, backendId: agentId, instructions: '',
          permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
          status: 'succeeded', startedAtMs: finishedAtMs - 1, finishedAtMs, launch: { cwd: fixture.directory },
          requesterWorkAttributionV1: requester,
          resumeHandle: { kind: 'provider_session.v1', backendTarget: readBackendTargetRefV2(backendTarget),
            providerSessionId: 'retained-provider-session' },
        });
        await bridge.recoverRetainedRuns();
        expect(await readAround(true)).toMatchObject({ around: { working: 0, entries: [
          { relation: 'helper', state: 'running', address: { sessionId: session.sessionId, runId: started.runId } },
          { relation: 'helper', state: 'succeeded', address: { sessionId: session.sessionId, runId: 'recoverable-neighbour' } },
        ] } });
        expect(await send(fixture, started.runId, 'Now inspect the result.')).toMatchObject({ ok: true });
        await vi.waitFor(() => expect(direct.inputs, JSON.stringify(bridge.getPublic(started.runId))).toHaveLength(2));
        expect(session.readActiveExecutionRunCount()).toBe(1);
      } finally {
        publication.dispose();
        await stop(fixture, started.runId);
        if (other) await stop(fixture, other.runId);
      }
    } });
  });

  it.each([
    { name: 'prose and fenced JSON', answer: (json: string) => `Here is the change analysis.\n\`\`\`json\n${json}\n\`\`\`` },
    { name: 'bare JSON', answer: (json: string) => json },
    { name: 'prose around an unfenced object', answer: (json: string) => `Here is the change analysis.\n${json}\nThat covers the tracked change.` },
    { name: 'plain prose on regeneration', answer: () => 'The change updates the unit conversion.', regenerates: true },
    { name: 'unknown change reference on regeneration', answer: (json: string) => {
      const output = JSON.parse(json);
      output.walkthrough.otherChangeRefs = ['outside-comparison'];
      return JSON.stringify(output);
    }, regenerates: true },
  ])('publishes the text model’s saved Walkthrough and proposal: $name', async ({ answer, regenerates }) => {
    const repo = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'text-analysis' });
    try {
      await writeFile(join(repo.rootPath, repo.trackedPath), 'updated unit conversion\n');
      await withAdmittedSessionRun({ directOwner: true, resume: true, machineRunOwner: true, sessionDirectory: repo.rootPath,
        machineRunAgentIsolation: requester => ({
          requesterIdentity: { kind: 'isolated', requester, separationRequired: false }, read: () => undefined,
        }),
        runtimePluginIds: ['happier.scm.backend.git'], run: async fixture => {
          const bridge = fixture.bridge!;
          const inputs: AgentSessionSendRequest['input'][] = [];
          let complete: ((text: string) => void) | undefined;
          fixture.nativeDetachedOpen.mockImplementation(async () => {
            let publish: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
            return {
              watch(listener) { publish = listener; return { dispose() {} }; },
              async send(request) {
                inputs.push(request.input);
                const { turnId } = request.delivery;
                publish?.({ kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
                publish?.({ kind: 'turn-start', turnId, startedBy: 'host' });
                complete = text => {
                  publish?.({ kind: 'message-delta', turnId, channel: 'assistant', text });
                  publish?.({ kind: 'turn-complete', turnId });
                };
                return { status: 'admitted' };
              },
              async cancel(request) { return { status: 'notRunning', turnId: request.turnId }; },
              async dispose() {},
            };
          });
          const requester = fixture.requesterWorkAttributionV1;
          const inRequesterAccount = <T>(effect: () => T) => runWithScmAccountScope(requester.accountId, effect);
          const { comparison } = await inRequesterAccount(() => captureScmComparison({
            cwd: repo.rootPath, source: { kind: 'workingTree' },
          }));
          const change = comparison.inventory.files[0]!.occurrences[0]!;
          const walkthrough = { title: 'Updated units', intro: 'This change updates the unit conversion.',
            stops: [], otherChangeRefs: [change.alias!] };
          const group = { id: 'units', message: 'fix: update units', rationale: 'Keep the conversion update together.',
            changeRefs: [change.alias!] };
          const json = JSON.stringify({ walkthrough, commitPlan: { groups: [group], leftOutChangeRefs: [] } });
          const start = (prior?: { resultId: string; expectedRevision: number }) => fixture.start({
            intent: 'scm_diff_summary', sessionId: null, cwd: repo.rootPath, retentionPolicy: 'resumable', runClass: 'long_lived',
            ioMode: 'streaming', requesterWorkAttributionV1: requester,
            localInputId: globalThis.crypto.randomUUID(), modelId: 'text-only',
            readNativeOfferedModel: async () => ({ id: 'text-only', name: 'Text only' }),
            intentInput: { cwd: repo.rootPath, source: comparison.source, comparisonId: comparison.id,
              outputs: ['walkthrough', 'commitPlan'], ...prior },
          });
          const readSaved = (resultId: string) => inRequesterAccount(() =>
            scmDiffSummaryResultStore.read({ cwd: repo.rootPath, resultId }));
          const first = await start();
          await vi.waitFor(() => expect(inputs, JSON.stringify(bridge.getPublic(first.runId))).toHaveLength(1));
          expect(inputs[0]?.outputSchema).toBeUndefined();
          const prompt = inputs[0]?.text;
          expect(prompt).toContain('"walkthrough":');
          expect(prompt).toContain('"otherChangeRefs":');
          expect(prompt).toContain('"commitPlan":');
          expect(prompt).toContain('"leftOutChangeRefs":');
          const provisioned = await projectExecutionRunGetResponse(bridge.get(first.runId)!, { includeStructured: true }, bridge);
          const payload = provisioned.structuredMeta?.payload;
          if (!payload || !('resultId' in payload) || typeof payload.resultId !== 'string') throw new Error('Missing saved result ID');
          const { resultId } = payload;
          const savedValue = {
            walkthrough: { ...walkthrough, otherChangeRefs: [change.id] },
            commitPlan: { groups: [{ ...group, changeRefs: [change.id] }], leftOutChangeRefs: [] },
          };
          complete!(regenerates ? json : answer(json));
          await vi.waitFor(() => expect(bridge.getPublic(first.runId)).toMatchObject({ status: 'running', turnInFlight: false }));
          await vi.waitFor(async () => expect(await readSaved(resultId)).toMatchObject({ success: true, result: { output: { outputs: {
            walkthrough: { state: 'complete', value: savedValue.walkthrough },
            commitPlan: { state: 'complete', value: savedValue.commitPlan },
          } } } }));
          if (regenerates) {
            const saved = await readSaved(resultId);
            if (!saved.success) throw new Error(saved.error);
            const next = await start({ resultId, expectedRevision: saved.result.revision });
            await vi.waitFor(() => expect(inputs, JSON.stringify(bridge.getPublic(next.runId))).toHaveLength(2));
            complete!(answer(json));
            await vi.waitFor(() => expect(bridge.getPublic(next.runId)).toMatchObject({ turnInFlight: false }));
            await vi.waitFor(async () => expect(await readSaved(resultId)).toMatchObject({ success: true, result: { output: { outputs: {
              walkthrough: { state: 'partial', reasonCode: 'invalid_output', value: savedValue.walkthrough },
              commitPlan: { state: 'partial', reasonCode: 'invalid_output', value: savedValue.commitPlan },
            } } } }));
          }
        } });
    } finally {
      await rm(repo.rootPath, { recursive: true, force: true });
    }
  });

  it('starts another round and sends a follow-up on the kept Review after the daemon is replaced', async () => {
    const repo = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'kept-review' });
    const records = createInMemoryReviewRecordPortV1();
    const reviewComments = createReviewRunCommentService({ cwd: repo.rootPath,
      scope: { workspace: { machineId: 'fixture-machine', path: repo.rootPath } }, reviewRecords: records,
      execute: async actionId => {
        if (actionId === 'reviews.comments.list') return { items: [] };
        throw new Error('Unexpected review comment operation');
      },
    });
    try {
      await writeFile(join(repo.rootPath, repo.trackedPath), 'first round evidence\n');
      await withAdmittedSessionRun({ directOwner: true, resume: true, sessionDirectory: repo.rootPath,
        runtimePluginIds: ['happier.scm.backend.git'], reviewComments, run: async fixture => {
          const native = createNativeSessionBoundary();
          fixture.nativeOpen.mockImplementation(native.open);
          const comparison = await runWithScmAccountScope(fixture.requesterWorkAttributionV1.accountId, () => captureScmComparison({
            cwd: repo.rootPath, sessionId: fixture.session.sessionId, source: { kind: 'workingTree' },
          }));
          const { reviewRound } = await records.start({ reviewId: 'kept-review', title: 'Review', subjectKind: 'comparison',
            sourceKind: 'direct', reviewerIds: ['reviewer-1'], comparisonId: comparison.comparison.id, startedAt: 1 });
          const started = await fixture.start({ intent: 'review', cwd: repo.rootPath, retentionPolicy: 'resumable',
            runClass: 'long_lived', ioMode: 'request_response', initialInput: { kind: 'deferred_session_pending' },
            requesterWorkAttributionV1: fixture.requesterWorkAttributionV1,
            intentInput: ReviewStartInputSchema.parse({ sessionId: fixture.session.sessionId, cwd: repo.rootPath,
              scope: 'changes', changeType: 'uncommitted', reviewers: [{ kind: 'engine', engineId: 'fixture' }],
              instructions: 'Review the changes.', reviewRound, reviewReviewerId: 'reviewer-1',
              comparisonId: comparison.comparison.id }) });
          const idle = async () => vi.waitFor(async () => expect(await readRun(fixture, started.runId))
            .toMatchObject({ status: 'running', turnInFlight: false }));
          const complete = () => native.complete(JSON.stringify({ summary: 'Reviewed.', findings: [] }));
          await vi.waitFor(async () => expect([native.opens.length, (await readRun(fixture, started.runId)).error])
            .toEqual([1, undefined]));
          await idle();
          await expect(send(fixture, started.runId, 'Review the first change.')).resolves.toMatchObject({ ok: true });
          await native.waitForInputs(1);
          complete();
          await idle();
          await fixture.restartDaemon();
          const replacementRequests = fixture.daemonObservations.length;
          await expect(send(fixture, started.runId, 'Which file did you review?'))
            .resolves.toMatchObject({ ok: true });
          await native.waitForInputs(2);
          expect(native.opens).toHaveLength(1);
          complete();
          await idle();

          await writeFile(join(repo.rootPath, repo.trackedPath), 'second round evidence\n');
          const result = await fixture.bridge!.applyAction(started.runId, { actionId: REVIEW_NEW_ROUND_ACTION_ID_V1, input: {} });
          expect(result).toMatchObject({ ok: true, result: { reviewRound: expect.any(Object), runId: expect.any(String) } });
          await stop(fixture, started.runId);
          await wait(fixture, started.runId);
          expect(fixture.daemonObservations.slice(replacementRequests)).toEqual(expect.arrayContaining([
            expect.objectContaining({ operation: 'execution_run.snapshot.acquire_v1', status: 200 }),
            expect.objectContaining({ operation: 'execution_run.review_scm_scope.resolve_v1', status: 200 }),
            expect.objectContaining({ operation: 'execution_run.snapshot.release_v1', status: 200 }),
          ]));
        } });
    } finally {
      await rm(repo.rootPath, { recursive: true, force: true });
    }
  });

  it.each([undefined, '   ', 'Outer instructions with Session context.'])(
    'delivers the admitted Review instructions in the first native prompt (outer: %j)', async outer => {
      const repo = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'direct-review-prompt' });
      const nested = 'Look for a stale conversion factor.';
      try {
        await writeFile(join(repo.rootPath, repo.trackedPath), 'updated conversion factor\n');
        runScmExecutable(repo.rootPath, 'git', ['commit', '-am', 'Conversion change']);
        const commit = runScmExecutable(repo.rootPath, 'git', ['rev-parse', 'HEAD']);
        await withAdmittedSessionRun({ directOwner: true, agentNativeHome: true, sessionDirectory: repo.rootPath,
          runtimePluginIds: ['happier.scm.backend.git'], run: async fixture => {
            const native = createNativeSessionBoundary();
            fixture.nativeOpen.mockImplementation(native.open);
            const sessionId = fixture.session.sessionId;
            const actions = createExecutionRunRpcActionDeps({ manager: fixture.bridge!,
              context: { sessionId, cwd: repo.rootPath,
                serverId: fixture.requesterWorkAttributionV1.serverId, serverUrl: fixture.serverHttpBaseUrl,
                runtimeAccountId: fixture.requesterWorkAttributionV1.accountId,
                readPromptCredentials: async () => fixture.credentials,
                readRequesterWorkAttributionV1: async () => fixture.requesterWorkAttributionV1 },
              isExecutionRunsEnabled: () => true,
              policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
            });
            const result = await actions.executionRunStart(sessionId, {
              intent: 'review', cwd: repo.rootPath, backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
              ...(outer === undefined ? {} : { instructions: outer }),
              permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
              modelSelection: null, connectedServices: null,
              intentInput: ReviewStartInputSchema.parse({ sessionId, cwd: repo.rootPath, scope: 'changes',
                changeType: 'committed', source: { kind: 'commit', commit },
                reviewers: [{ kind: 'engine', engineId: 'fixture' }], instructions: nested }),
            }, { runtimeAccountContext: { surface: 'rpc', authority: 'present_user',
              runtimeAccountId: fixture.requesterWorkAttributionV1.accountId } });
            expect(result, `Session Run admission: ${JSON.stringify({ result, daemon: fixture.daemonObservations })}`).toMatchObject({ runId: expect.any(String) });
            const { runId } = ExecutionRunStartResponseSchema.parse(result);
            try {
              await vi.waitFor(async () => expect([native.inputs.length, (await readRun(fixture, runId)).error])
                .toEqual([1, undefined]));
              expect(JSON.stringify(native.inputs[0])).toContain(outer?.trim() || nested);
            } finally {
              await stop(fixture, runId);
              await wait(fixture, runId);
            }
          } });
      } finally {
        await rm(repo.rootPath, { recursive: true, force: true });
      }
    },
  );

  it('starts a committed Review with fresh evidence in the shared Session requester Account', async () => {
    const repo = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'review-session' });
    const computerOwnerAccountId = 'installed-account';
    try {
      await writeFile(join(repo.rootPath, repo.trackedPath), 'committed review evidence\n');
      runScmExecutable(repo.rootPath, 'git', ['commit', '-am', 'Review target']);
      const commit = runScmExecutable(repo.rootPath, 'git', ['rev-parse', 'HEAD']);
      await withAdmittedSessionRun({ directOwner: true, computerOwnerAccountId, sessionDirectory: repo.rootPath,
        runtimePluginIds: ['happier.scm.backend.git'], run: async fixture => {
          const native = createNativeSessionBoundary();
          fixture.nativeOpen.mockImplementation(native.open);
          const started = await fixture.start({ intent: 'review', cwd: repo.rootPath,
            requesterWorkAttributionV1: fixture.requesterWorkAttributionV1,
            intentInput: ReviewStartInputSchema.parse({ sessionId: fixture.session.sessionId, cwd: repo.rootPath,
              scope: 'changes', changeType: 'committed', source: { kind: 'commit', commit },
              reviewers: [{ kind: 'engine', engineId: 'fixture' }], instructions: 'Review the commit.' }) });
          const comparison = fixture.bridge!.get(started.runId)?.intentInput as { comparisonId: string };
          expect(comparison).toMatchObject({ comparisonId: expect.any(String),
            comparison: { endpoints: { before: repo.headCommit, after: commit }, inventory: {
              files: [expect.objectContaining({ path: repo.trackedPath })],
            } } });
          await vi.waitFor(() => expect([native.opens.length, fixture.bridge?.getPublic(started.runId)?.error]).toEqual([1, undefined]));
          const readCapture = () => readCapturedScmComparison({ cwd: repo.rootPath,
            sessionId: fixture.session.sessionId, comparisonId: comparison.comparisonId });
          await expect(runWithScmAccountScope(fixture.requesterWorkAttributionV1.accountId, readCapture))
            .resolves.toMatchObject({ comparison: { endpoints: { before: repo.headCommit, after: commit } } });
          await expect(runWithScmAccountScope(computerOwnerAccountId, readCapture)).rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
          await fixture.bridge!.stop(started.runId);
          await fixture.bridge!.waitForTerminal(started.runId);
        } });
    } finally {
      await rm(repo.rootPath, { recursive: true, force: true });
    }
  });

  it.each([false, true])('delivers requester visual guidance %s when a Review starts from a Session', async enabled => {
    const repo = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'review-session' });
    const settings = (visualSuggestions: boolean) => ({ codingPromptBehaviorV1: { v: 1, visualSuggestions } });
    try {
      await writeFile(join(repo.rootPath, repo.trackedPath), 'committed review evidence\n');
      runScmExecutable(repo.rootPath, 'git', ['commit', '-am', 'Review target']);
      const commit = runScmExecutable(repo.rootPath, 'git', ['rev-parse', 'HEAD']);
      await withAdmittedSessionRun({ computerOwnerAccountId: 'installed-account', sessionDirectory: repo.rootPath,
        accountSettings: settings(enabled), computerOwnerAccountSettings: settings(!enabled),
        tools: { executeAccountAction: async () => { throw new Error('Review requested an unexpected Account Action'); } },
        runtimePluginIds: ['happier.scm.backend.git'], run: async fixture => {
          const native = createNativeSessionBoundary();
          fixture.nativeOpen.mockImplementation(native.open);
          const started = await fixture.start({ intent: 'review', cwd: repo.rootPath,
            intentInput: ReviewStartInputSchema.parse({ sessionId: fixture.session.sessionId, cwd: repo.rootPath,
              scope: 'changes', changeType: 'committed', source: { kind: 'commit', commit },
              reviewers: [{ kind: 'engine', engineId: 'fixture' }], instructions: 'Review the commit.' }) });
          try {
            await vi.waitFor(async () => expect([native.inputs.length, (await readRun(fixture, started.runId)).error])
              .toEqual([1, undefined]));
            const delivered = JSON.stringify(native.inputs[0]);
            expect(delivered).toContain('## Showing visuals');
            expect(delivered.includes('Show a chart for a trend')).toBe(enabled);
          } finally {
            await stop(fixture, started.runId);
            await wait(fixture, started.runId);
          }
        } });
    } finally {
      await rm(repo.rootPath, { recursive: true, force: true });
    }
  });

  it.each(['runner', 'provider', 'connected-account', 'team'] as const)('refuses an explicit %s on a named native RoboRev panel before creating a Run', async binding => {
    const runner = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const engine = { kind: 'agent' as const, identity: { pluginId: ROBOREV_PLUGIN.manifest.id, localId: 'roborev' } };
    await withAdmittedSessionRun({ directOwner: true,
      runtimePluginIds: [ROBOREV_PLUGIN.manifest.id, runner.identity.pluginId, 'happier.scm.backend.git'],
      run: async fixture => {
        runScmExecutable(fixture.directory, 'git', ['init']);
        await writeFile(join(fixture.directory, 'units.ts'), 'export const units = 1;\n');
        runScmExecutable(fixture.directory, 'git', ['add', 'units.ts']);
        runScmExecutable(fixture.directory, 'git', ['-c', 'user.name=Review Fixture', '-c', 'user.email=review@example.test',
          'commit', '-m', 'Initial units']);
        await writeFile(join(fixture.directory, 'units.ts'), 'export const units = 100;\n');
        const engineId = readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(
          fixture.admittedRuntime.registry.contributes.agents), engine.identity);
        if (!engineId) throw new Error('The bundled RoboRev runtime was not admitted');
        const intentInput = ReviewStartInputSchema.parse({
          sessionId: fixture.session.sessionId,
          cwd: fixture.directory,
          scope: 'changes',
          changeType: 'uncommitted',
          instructions: 'Review the units conversion.',
          reviewers: [{ kind: 'engine', engineId, options: { panel: 'checkout' } }],
        });
        const selections = {
          runner: { runnerAgentTarget: runner },
          provider: { modelSelection: { agentTargetKey: resolveBackendTargetKeyV2(engine),
            providerConnectionId: 'pc_panel_fixture', modelId: 'selected-model' } },
          'connected-account': { modelSelection: { source: 'connected_account' as const,
            purpose: { consumer: runner.identity, purpose: 'review' }, endpointTemplateId: 'fixture-responses',
            agentTargetKey: resolveBackendTargetKeyV2(engine), modelId: 'selected-model' } },
          team: { modelSelection: undefined, teamCredentialModel: { kind: 'team_credential_provider_model' as const,
            teamId: 'review-team', resourceId: 'review-model', expectedResourceRevision: 1,
            deliveryMode: 'brokered' as const, agentTargetKey: resolveBackendTargetKeyV2(engine), modelId: 'selected-model' } },
        };
        await expect(fixture.start({ intent: 'review', backendTarget: engine, intentInput, ...selections[binding] }))
          .rejects.toMatchObject({ code: 'roborev_panel_account_unsupported',
            details: { executionRunStart: { runCreation: 'noRunCreated' } } });
        expect(await listExecutionRunMarkers()).toEqual([]);
      },
    });
  });

  it('keeps findings and the model output-limit reason in the saved round and finished Review Action', async () => {
    const repo = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'limited-review' });
    const records = createInMemoryReviewRecordPortV1();
    const workspace = { machineId: 'fixture-machine', path: repo.rootPath };
    const persisted: Array<ReturnType<typeof ReviewCommentV1Schema.parse>> = [];
    const executeComments: ReviewCommentActionExecutor = async () => ({ items: persisted, cursor: null });
    executeComments.createBatch = async items => items.map(({ input, principal }) => {
      const { eventEnvelope, authorIntent, clientMutationId, appearance, ...fields } = ReviewCommentCreateRequestV1Schema.parse(input);
      if (!principal) throw new Error('Review finding lacks a principal');
      const id = `comment-${fields.findingId}`;
      const comment = ReviewCommentV1Schema.parse({ ...fields, v: 1, id, threadId: id,
        accountId: 'alice', bodyVersion: 1, author: principal.actor,
        state: 'proposed', flags: {}, dispositions: {}, edits: [], transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1 });
      persisted.push(comment);
      return { ok: true, comment, replayed: false };
    });
    const reviewComments = createReviewRunCommentService({ cwd: repo.rootPath, scope: { workspace },
      reviewRecords: records, execute: executeComments });
    try {
      await writeFile(join(repo.rootPath, repo.trackedPath), 'updated unit conversion\n');
      await withAdmittedSessionRun({ directOwner: true, sessionDirectory: repo.rootPath,
        runtimePluginIds: ['happier.scm.backend.git'], reviewComments, run: async fixture => {
          const bridge = fixture.bridge!;
          const native = createNativeSessionBoundary();
          fixture.nativeOpen.mockImplementation(native.open);
          const requester = fixture.requesterWorkAttributionV1;
          const { sessionId } = fixture.session;
          const engineId = readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(
            fixture.admittedRuntime.registry.contributes.agents), fixture.agentIdentity);
          if (!engineId) throw new Error('Missing admitted Review engine');
          let startError: unknown;
          const start = createActionExecutor({
            reviewRecords: () => records,
            reviewEnginesList: async () => ({ items: [{ value: engineId, engineId,
              label: 'Fixture review engine', enabled: true, retentionPolicy: 'ephemeral',
              capabilities: { structuredNarration: false } }] }),
            executionRunStart: async (targetSessionId, request) => {
              try {
                // The simulated Agent is registered under the fixture's runtime alias.
                return await fixture.start({ ...request, backendTarget: { kind: 'builtInAgent', agentId: engineId },
                  sessionId: targetSessionId, cwd: repo.rootPath, requesterWorkAttributionV1: requester });
              } catch (error) {
                startError = error;
                throw error;
              }
            },
            executionRunCheckProtocolV2: async () => ({ ok: true }),
          });
          const { comparison } = await runWithScmAccountScope(requester.accountId, () => captureScmComparison({
            cwd: repo.rootPath, sessionId, source: { kind: 'workingTree' },
          }));
          const { reviewRound } = await records.start({ reviewId: 'limited-review', title: 'Review', subjectKind: 'comparison',
            sourceKind: 'direct', reviewerIds: ['step-1-reviewer-1'], comparisonId: comparison.id, startedAt: 1 });
          const launch = await start.execute(REVIEW_START_ACTION_ID_V1, {
            sessionId, cwd: repo.rootPath, scope: 'changes', changeType: 'uncommitted', instructions: 'Review the unit conversion.',
            comparisonId: comparison.id, reviewRound, reviewers: [{ kind: 'engine', engineId }],
          }, { surface: 'ui', serverId: requester.serverId, runtimeAccountId: requester.accountId });
          const declaration = getActionSpec(REVIEW_START_ACTION_ID_V1).completion;
          const prepared = prepareActionCompletionV1(declaration, launch);
          if (!declaration || prepared.kind !== 'awaiting' || !prepared.state.awaitedRuns?.length) {
            throw new Error(`The Review did not start its reviewer: ${JSON.stringify({ launch, daemon: fixture.daemonObservations })}`, { cause: startError });
          }
          const [{ runId }] = prepared.state.awaitedRuns;
          await vi.waitFor(() => expect(native.inputs, JSON.stringify(bridge.getPublic(runId))).toHaveLength(1));

          const finding = { id: 'incorrect-units', title: 'Incorrect units', severity: 'high', category: 'correctness',
            filePath: repo.trackedPath, startLine: 1, summary: 'The result uses the wrong units.' };
          const errorCode = AGENT_TURN_OUTPUT_LIMIT;
          native.complete(`{"findings":[${JSON.stringify(finding)}`, undefined, { code: 'codex_output_limit', severity: 'error' });
          await bridge.waitForTerminal(runId);
          const run = await bridge.getForRequest(runId, sessionId, requester, { refreshRetained: true, scopedWorkProof: undefined });
          if (!run) throw new Error('Missing finished reviewer Run');
          const snapshot = await projectExecutionRunGetResponse(run, { includeStructured: true }, bridge);
          expect(snapshot).toMatchObject({ run: { error: { code: errorCode } },
            structuredMeta: { payload: { reviewOutcome: 'partial', findings: [{ title: finding.title }] } } });
          expect(persisted).toMatchObject([{ finding: { title: finding.title } }]);
          expect((await records.read(reviewRound.reviewId))?.rounds[0]).toMatchObject({
            state: 'partial', reviewerOutcomes: [{ runId, outcome: 'partial', reason: { run: 'completed', errorCode } }],
          });
          const completed = await resumeActionCompletionV1({ actionId: REVIEW_START_ACTION_ID_V1,
            completion: freezeActionCompletionContractV1(declaration), state: prepared.state, resolveDeclaration: () => declaration,
            observeRun: async observed => observed.runId === runId
              ? readActionCompletionRunObservationV1(snapshot) : { kind: 'outcome_uncertain', code: 'run_not_found' } });
          expect(completed).toMatchObject({ kind: 'completed', value: { commentIds: [persisted[0]?.id],
            perEngineOutcome: [{ runId, outcome: 'completed', reviewOutcome: 'partial', errorCode }] } });
        } });
    } finally {
      await rm(repo.rootPath, { recursive: true, force: true });
    }
  });

  it.each([true, false])('completes an attached execution-only Review through the public Action (explicit runner: %s)', async explicitRunner => {
    await withAdmittedSessionRun({ directOwner: true,
      prepareAccountRoleOverrides: true,
      runtimePluginIds: [CLAWPATCH_PLUGIN.manifest.id, 'happier.agent.codex', 'happier.scm.backend.git'],
      nativeToolEnvironment: { HAPPIER_JS_RUNTIME_PATH: process.execPath },
      run: async fixture => {
        runScmExecutable(fixture.directory, 'git', ['init']);
        if (explicitRunner) {
          // The reviewer launches the chosen Agent's own CLI, so this Machine has one.
          const runnerBin = join(fixture.directory, 'tools', 'runner-bin');
          await mkdir(runnerBin, { recursive: true });
          vi.stubEnv(resolveAgentCliOverrideEnvKey('codex'), writeExecutableShimSync({ dir: runnerBin, fileName: 'codex',
            contents: '#!/bin/sh\nprintf "selected-runner\\n"\n' }));
        }
        const dependency = CLAWPATCH_PLUGIN.manifest.contributes?.managedDependencies?.find(item => item.id === 'review-executable');
        const source = dependency?.sources.find(item => item.kind === 'managedJavaScriptPackage');
        if (!dependency || source?.kind !== 'managedJavaScriptPackage') throw new Error('Missing managed clawpatch package declaration');
        // Seed the installed vendor boundary. The empty map is a completed
        // native Review with no slices, so it needs no model credentials.
        const packageRoot = join(fixture.directory, 'tools', 'providers', source.installId,
          'current', 'workspace', 'node_modules', source.packageName);
        await mkdir(packageRoot, { recursive: true });
        await writeFile(join(packageRoot, 'package.json'), JSON.stringify({
          name: source.packageName, version: source.version, bin: { [dependency.executable]: 'review.cjs' },
        }));
        await writeFile(join(packageRoot, 'review.cjs'), `const fs = require('node:fs');
          const path = require('node:path');
          const args = process.argv.slice(2);
          const state = args[args.indexOf('--state-dir') + 1];
          if (args.includes('--version')) process.stdout.write(${JSON.stringify(source.version)});
          else if (args[0] === 'init') {
            fs.mkdirSync(state, { recursive: true });
            fs.writeFileSync(path.join(state, 'project.json'), '{}');
          } else if (args[0] === 'map') {
            fs.mkdirSync(path.join(state, 'features'), { recursive: true });
            process.stdout.write(JSON.stringify({ features: 0 }));
          } else process.exitCode = 1;`);
        const bridge = fixture.bridge!;
        const deps = createExecutionRunRpcActionDeps({ manager: bridge,
          context: {
            cwd: fixture.directory,
            sessionId: fixture.session.sessionId,
            serverId: fixture.requesterWorkAttributionV1.serverId,
            serverUrl: fixture.serverHttpBaseUrl,
            readPromptCredentials: async () => fixture.credentials,
            readRequesterWorkAttributionV1: async () => fixture.requesterWorkAttributionV1,
            runtimeAccountId: fixture.requesterWorkAttributionV1.accountId,
          },
          isExecutionRunsEnabled: () => true,
          policy: resolveExecutionRunPolicy({ defaults: {
            boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null,
          } }),
        });
        const records = createInMemoryReviewRecordPortV1();
        const runnerAgentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
        const execute = createActionExecutor({
          reviewRecords: () => records,
          // Supply the remote inventory result at the Action boundary. The
          // daemon still resolves and loads the real executable contribution.
          reviewEnginesList: async () => ({ items: [{ value: 'clawpatch',
            engineId: 'clawpatch', label: 'clawpatch', enabled: true, retentionPolicy: 'ephemeral' }] }),
          executionRunStart: deps.executionRunStart,
          executionRunCheckProtocolV2: deps.executionRunCheckProtocolV2,
        });
        const result = await execute.execute(REVIEW_START_ACTION_ID_V1, {
          sessionId: fixture.session.sessionId,
          cwd: fixture.directory,
          scope: 'repository',
          instructions: 'Review this repository.',
          reviewRound: { reviewId: 'attached-clawpatch-review', roundOrdinal: 1 },
          reviewers: [{ kind: 'engine', engineId: 'clawpatch', ...(explicitRunner ? { runnerAgentTarget } : {}), connectedServices: null,
            modelSelection: { agentTargetKey: resolveBackendTargetKeyV2(explicitRunner ? runnerAgentTarget
              : { kind: 'agent', identity: { pluginId: CLAWPATCH_PLUGIN.manifest.id, localId: 'clawpatch' } }),
              providerConnectionId: null, modelId: 'machine-login-model' } }],
          // The Session's RPC adapter names its own Home and Account on every Action.
        }, { surface: 'ui', serverId: fixture.requesterWorkAttributionV1.serverId,
          runtimeAccountId: fixture.requesterWorkAttributionV1.accountId });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true,
          result: { results: [{ ok: true, result: { runId: expect.any(String) } }] } });
        const payload = result.ok && result.result as { results: [{ result: { runId: string } }] };
        if (!payload) throw new Error('Missing attached Review Run');
        const { runId } = payload.results[0].result;
        try {
          await bridge.waitForTerminal(runId);
          expect(bridge.getPublic(runId), JSON.stringify({ run: bridge.getPublic(runId), daemon: fixture.daemonObservations })).toMatchObject({ status: 'succeeded', intent: 'review', profileId: `${CLAWPATCH_PLUGIN.manifest.id}/review` });
          expect(fixture.daemonObservations).toEqual(expect.arrayContaining([
            expect.objectContaining({ operation: 'execution_run.snapshot.acquire_v1', status: 200 }),
            expect.objectContaining({ operation: 'execution_run.review_scm_scope.resolve_v1', status: 200 }),
          ]));
          expect(fixture.nativeOpen).not.toHaveBeenCalled();
        } finally {
          await bridge.stop(runId);
          await bridge.waitForTerminal(runId);
        }
      } });
  });

  it('validates default contributed Review options at admission before creating a Run', async () => {
    await withAdmittedSessionRun({ directOwner: true, profile: true, profileIntent: 'review', run: async fixture => {
      const agentId = readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(
        fixture.admittedRuntime.registry.contributes.agents), fixture.agentIdentity)!;
      const profile = fixture.admittedRuntime.registry.contributes.executionRunProfiles!.find(entry => entry.definition.id === 'memory')!;
      const sourceCustody = fixture.admittedRuntime.registry.pluginFinalPolicyCurrentRuntimesById!.get(profile.pluginId!)!.sourceCustody;
      const request = { intent: 'review' as const, retentionPolicy: 'resumable' as const,
        intentInput: { engines: { [agentId]: { effort: 'invalid' } } } };
      // Explicit selection reaches profile validation before generic Review scope preparation.
      await expect(fixture.start({ ...request, profileId: `${profile.pluginId}/memory`, profileSourceCustody: sourceCustody }))
        .rejects.toMatchObject({ code: 'execution_run_profile_options_invalid' });
      await expect(fixture.start(request))
        .rejects.toMatchObject({ code: 'execution_run_profile_options_invalid' });
      expect(fixture.nativeOpen).not.toHaveBeenCalled();
      expect(await listExecutionRunMarkers()).toEqual([]);
    } });
  });
  it.each([undefined, 'builtin:apply-safe', null])('captures Session profile provenance only for an inherited choice (%s)', async selection => {
    await withAdmittedSessionRun({ directOwner: true, parentMetadata: {
      approvalProfileId: 'builtin:apply-safe', approvalProfileTeamOrGroupDerived: true,
    }, run: async fixture => {
      const started = await fixture.start({ ...(selection === undefined ? {} : { approvalProfileId: selection }) });
      try {
        expect(fixture.bridge!.get(started.runId)).toMatchObject({
          approvalProfileId: selection === undefined ? 'builtin:apply-safe' : selection,
          approvalProfileTeamOrGroupDerived: selection === undefined,
        });
      } finally { await fixture.bridge!.stop(started.runId); await fixture.bridge!.waitForTerminal(started.runId); }
    } });
  });
  it('retains the Team fixed recovery choice on a Session Run without a Preset or Bot', async () => {
    await withAdmittedSessionRun({ directOwner: true, resume: true,
      accountSettings: { usageLimitRecoverySettingsV1: { mode: 'auto_wait' } },
      parentProject: { projectKey: 'work', defaults: {}, readByLead: {
        primaryTeamId: 'team-one', teamName: 'Work',
        teamDefaults: { team: { fixedSettings: { usageLimitRecoveryPreference: 'ask' } }, groups: {} },
      } },
      run: async fixture => {
        const started = await fixture.start({ retentionPolicy: 'resumable' });
        try {
          expect(fixture.bridge!.get(started.runId)?.launch?.usageLimitRecoveryPreference).toBe('ask');
          expect((await readRetainedExecutionRunRecord(started.runId))?.state.launch?.usageLimitRecoveryPreference).toBe('ask');
        } finally {
          await stop(fixture, started.runId);
          await wait(fixture, started.runId);
        }
      },
    });
  });

  it('retains automatic recovery when an ordinary Session Run setting cannot be read', async () => {
    await withAdmittedSessionRun({ directOwner: true, resume: true,
      parentProject: { projectKey: 'work', defaults: {}, readByLead: new Error('The Home did not answer') },
      run: async fixture => {
        const started = await fixture.start({ retentionPolicy: 'resumable', tellLeadWhenQuietAfterMs: null });
        try {
          expect(fixture.bridge!.get(started.runId)?.launch?.usageLimitRecoveryPreference).toBe('inherit');
          expect((await readRetainedExecutionRunRecord(started.runId))?.state.launch?.usageLimitRecoveryPreference).toBe('inherit');
        } finally {
          await stop(fixture, started.runId);
          await wait(fixture, started.runId);
        }
      },
    });
  });

  it('retains company fixed recovery on a detached Run without requester credentials', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(configuration, 'organizationPolicy')!;
    Object.defineProperty(configuration, 'organizationPolicy', { ...descriptor, value: {
      status: 'loaded',
      policy: { schemaVersion: 2, organization: 'Example', sessionDefaults: { locked: true,
        values: { settings: { usageLimitRecoveryPreference: 'ask' } },
      } },
    } });
    try {
      await withAdmittedSessionRun({ directOwner: true, resume: true,
        accountSettings: { usageLimitRecoverySettingsV1: { mode: 'auto_wait' } },
        machineRunOwner: true, agentNativeHome: true,
        run: async fixture => {
          const started = await fixture.start({ sessionId: null, intent: 'agent', retentionPolicy: 'resumable',
            promptCredentials: undefined, requesterWorkAttributionV1: undefined });
          try {
            expect(fixture.bridge!.get(started.runId)?.launch?.usageLimitRecoveryPreference).toBe('ask');
          } finally {
            await stop(fixture, started.runId);
            await wait(fixture, started.runId);
          }
        },
      });
    } finally {
      Object.defineProperty(configuration, 'organizationPolicy', descriptor);
    }
  });

  it('retains the admitted kept Workflow choice in its detached Run', async () => {
    await withAdmittedSessionRun({ directOwner: true, resume: true, machineRunOwner: true, agentNativeHome: true,
      machineRunAgentIsolation: requester => ({
        requesterIdentity: { kind: 'isolated', requester, separationRequired: false },
        read: () => undefined,
      }),
      run: async fixture => {
        const bridge = fixture.bridge!;
        const deps = createExecutionRunRpcActionDeps({
          manager: bridge,
          context: { cwd: fixture.directory, sessionId: null, serverId: fixture.requesterWorkAttributionV1.serverId,
            serverUrl: fixture.serverHttpBaseUrl, readPromptCredentials: () => fixture.credentials },
          isExecutionRunsEnabled: () => true,
          policy: resolveExecutionRunPolicy(),
        });
        const workflowRunId = 'kept-workflow-run';
        const workflowContext = {
          surface: 'rpc',
          actionCaller: {
            kind: 'workflowRun',
            runId: workflowRunId,
            authorization: { admittedPermissionCeiling: 'yolo', principal: { kind: 'host' } },
          },
          admittedWorkflowStepStart: EXECUTION_RUN_START_ACTION_ID_V1,
          executionRunWorkflowRunId: workflowRunId,
          workflowUsageLimitRecoveryPreference: 'ask',
        } as const;
        const runtimeAccountContext = buildActionExecutorContextForRpc({
          actionId: EXECUTION_RUN_START_ACTION_ID_V1, localActionContext: workflowContext,
        });
        const started = ExecutionRunStartResponseSchema.parse(await deps.executionRunStart!(null, {
          sessionId: null, intent: 'agent', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
          instructions: 'Inspect.', permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded',
          ioMode: 'request_response', modelSelection: null, connectedServices: null, workflowOwnsRunFailure: true,
        }, { runtimeAccountContext, requesterWorkAttributionV1: fixture.requesterWorkAttributionV1 }));
        try {
          expect(bridge.get(started.runId)?.launch?.usageLimitRecoveryPreference).toBe('ask');
          expect((await readRetainedExecutionRunRecord(started.runId))?.state.launch?.usageLimitRecoveryPreference).toBe('ask');
        } finally {
          await bridge.stop(started.runId);
          await bridge.waitForTerminal(started.runId);
        }
      } });
  });

  it('reads the Machine isolation policy for a detached Run started through the registered handlers', async () => {
    await withAdmittedSessionRun({ directOwner: true, run: async fixture => {
      let manager: ExecutionRunHostBridge | undefined;
      const registration = registerExecutionRunHandlers(
        new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain' }), {
          sessionId: null, cwd: fixture.directory, machineId: fixture.requesterWorkAttributionV1.machineId,
          serverId: fixture.requesterWorkAttributionV1.serverId, serverUrl: fixture.serverHttpBaseUrl,
          parentProvider: 'claude', sendAcp: async () => {}, readPromptCredentials: async () => fixture.credentials,
          resolveExecutionRunProfileCatalog: () => acquireExecutionRunRuntimeSnapshot({ sessionId: null,
            machineId: fixture.requesterWorkAttributionV1.machineId }),
          readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {
            isolationV1: { environment: 'managed-guest', provisionerId: 'example.machine/guest' },
            isolationPolicyV1: { configuredSandboxes: {}, workKinds: {
              sessions: { kind: 'directly' }, botsChannels: { kind: 'directly' }, automationsWorkflows: { kind: 'directly' },
            }, agentNativeSandboxEnabled: true },
          } }),
          onManagerCreated: created => { manager = created; },
        });
      try {
        const agentId = readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(
          fixture.admittedRuntime.registry.contributes.agents), fixture.agentIdentity)!;
        await expect(manager!.start({ sessionId: null, intent: 'plan', backendTarget: { kind: 'builtInAgent', agentId },
          instructions: 'Inspect.', permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded',
          ioMode: 'request_response', modelSelection: null, connectedServices: null, promptCredentials: fixture.credentials,
        })).rejects.toMatchObject({ rpcErrorCode: 'target_unavailable', details: {
          issues: [{ code: 'not_available_in_sandbox_type', path: ['configuration', 'nativeSandbox'] }],
        } });
        expect(fixture.nativeDetachedOpen).not.toHaveBeenCalled();
      } finally { registration.dispose(); }
    } });
  });
  it('refuses an unavailable Machine sandbox choice before creating a detached Run', async () => {
    await withAdmittedSessionRun({ directOwner: true,
      machineMetadata: {
        isolationV1: { environment: 'managed-guest', provisionerId: 'example.machine/guest' },
        isolationPolicyV1: { configuredSandboxes: {}, workKinds: {
          sessions: { kind: 'directly' }, botsChannels: { kind: 'directly' }, automationsWorkflows: { kind: 'directly' },
        }, agentNativeSandboxEnabled: true },
      },
      run: async fixture => {
        await expect(fixture.start({ sessionId: null, intent: 'plan' })).rejects.toMatchObject({
          rpcErrorCode: 'target_unavailable', details: {
            executionRunStart: { v: 1, runCreation: 'noRunCreated' },
            issues: [{ code: 'not_available_in_sandbox_type', path: ['configuration', 'nativeSandbox'] }],
          },
        });
        expect(fixture.nativeDetachedOpen).not.toHaveBeenCalled();
        expect(await listExecutionRunMarkers()).toEqual([]);
      } });
  });

  it.each([[undefined, 'off'], ['on', 'on'], ['off', 'off']] as const)(
    'applies a qualified enrolled guest sandbox choice for a detached Run (%s)', async (nativeSandbox, expected) => {
    await withAdmittedSessionRun({ directOwner: true, nativeSandboxAvailable: true,
      machineMetadata: { isolationV1: { environment: 'managed-guest', provisionerId: 'example.machine/guest',
        supportsAgentNativeSandbox: true } },
      run: async fixture => {
        const bridge = fixture.bridge!;
        const actions = createExecutionRunRpcActionExecutor({ manager: bridge,
          context: { cwd: fixture.directory, sessionId: null, serverId: fixture.requesterWorkAttributionV1.serverId,
            serverUrl: fixture.serverHttpBaseUrl, readPromptCredentials: () => fixture.credentials },
          isExecutionRunsEnabled: () => true,
          policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null,
            reviewBoundedTimeoutMs: null, maxTurns: null } }),
        });
        const result = await actions.execute('execution.run.start', {
          sessionId: null, intent: 'plan', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
          instructions: 'Inspect.', permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded',
          ioMode: 'request_response', modelSelection: null, connectedServices: null,
          ...(nativeSandbox === undefined ? {} : { nativeSandbox }),
        }, { surface: 'rpc', authority: 'present_user', runtimeAccountId: fixture.requesterWorkAttributionV1.accountId });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
        if (!result.ok) throw new Error(result.errorCode);
        const started = ExecutionRunStartResponseSchema.parse(result.result);
        try {
          await vi.waitFor(() => expect(fixture.nativeDetachedOpen.mock.calls[0]?.[0].configuration)
            .toMatchObject({ nativeSandbox: expected, permissionIntent: { value: 'read-only' } }));
        } finally {
          await bridge.stop(started.runId);
          await bridge.waitForTerminal(started.runId);
        }
      } });
  });

  it.each(['wait', 'replace daemon', 'stop', 'one task'] as const)('handles an exact send to a busy helper (%s)', async mode => {
    await withAdmittedSessionRun({ directOwner: true, resume: true, machineRunOwner: true,
      machineRunAgentIsolation: requester => ({
        requesterIdentity: { kind: 'isolated', requester, separationRequired: false },
        read: () => undefined,
      }),
      run: async fixture => {
        const bridge = fixture.bridge!;
        const nativeInputs: AgentSessionSendRequest[] = [];
        let finishFirstTurn: (() => void) | undefined;
        fixture.nativeDetachedOpen.mockImplementation(async () => {
          let publish: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
          return {
            watch(listener) { publish = listener; return { dispose() {} }; },
            async send(input) {
              nativeInputs.push(input);
              const { turnId } = input.delivery;
              publish?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
              publish?.({ kind: 'turn-start', turnId, startedBy: 'host' });
              const complete = (text: string) => {
                publish?.({ kind: 'message-delta', turnId, channel: 'assistant', text });
                publish?.({ kind: 'turn-complete', turnId });
              };
              if (nativeInputs.length === 1) finishFirstTurn = () => complete('First answer.');
              else complete('{"answer":"ready"}');
              return { status: 'admitted' };
            },
            async dispose() {},
          };
        });
        const requester = fixture.requesterWorkAttributionV1;
        const actions = createExecutionRunRpcActionExecutor({ manager: bridge,
          context: { cwd: fixture.directory, sessionId: null, serverId: requester.serverId,
            serverUrl: fixture.serverHttpBaseUrl, readPromptCredentials: () => fixture.credentials },
          isExecutionRunsEnabled: () => true,
          policy: resolveExecutionRunPolicy(),
        });
        const caller = { surface: 'rpc', authority: 'present_user',
          authenticatedLocalRootCustody: { serverIdentityId: requester.serverId, accountId: requester.accountId,
            machineId: requester.machineId, installationId: requester.installationId },
        } as const;
        const started = await actions.execute('execution.run.start', {
          sessionId: null, intent: 'agent', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
          instructions: 'Give a first answer.', permissionMode: 'read_only',
          ...(mode === 'one task' ? { retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' }
            : { retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming' }),
        }, caller);
        if (!started.ok) throw new Error(JSON.stringify(started));
        const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
        try {
          await vi.waitFor(() => {
            expect(nativeInputs, JSON.stringify(bridge.getPublic(runId))).toHaveLength(1);
            expect(bridge.getPublic(runId)).toMatchObject({ status: 'running', turnInFlight: true });
          });
          const localInputId = 'waiting-exact-input';
          const resultContract = { kind: 'json', schema: { type: 'object',
            properties: { answer: { type: 'string' } }, required: ['answer'] } };
          const sendExact = (delivery: 'prompt' | 'steer') => actions.execute('execution.run.send', {
            sessionId: null, runId, message: 'Return the answer as JSON.', delivery, localInputId, resultContract,
          }, caller);
          const exactRefusal = { ok: false, errorCode: 'execution_run_not_allowed',
            error: 'Exact per-turn results require a new ordinary prompt turn' };
          if (mode === 'one task') {
            await expect(sendExact('prompt')).resolves.toMatchObject(exactRefusal);
            expect(nativeInputs).toHaveLength(1);
            return;
          }
          const waiting = sendExact('prompt');
          const intervention = Symbol('intervention refused');
          const refused = sendExact('steer').then(outcome => {
            expect(outcome).toMatchObject(exactRefusal);
            return intervention;
          });
          const beforeEnd = await Promise.race([waiting, refused]);
          expect(beforeEnd, JSON.stringify(beforeEnd)).toBe(intervention);
          if (mode === 'replace daemon') await fixture.restartDaemon();
          expect(nativeInputs).toHaveLength(1);
          if (mode === 'stop') {
            await expect(actions.execute('execution.run.stop', { sessionId: null, runId }, caller)).resolves.toMatchObject({ ok: true });
            await expect(waiting).resolves.toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });
            expect(nativeInputs).toHaveLength(1);
            return;
          }
          finishFirstTurn!();
          const sent = await waiting;
          expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
          await vi.waitFor(async () => {
            const read = await actions.execute('execution.run.get', { sessionId: null, runId }, caller);
            if (!read.ok) throw new Error(JSON.stringify(read));
            const { run } = ExecutionRunGetResponseSchema.parse(read.result);
            expect(run.inputTurns?.last).toMatchObject({ state: 'completed', inputIds: [localInputId],
              result: { kind: 'json', value: { answer: 'ready' } } });
          });
          expect(nativeInputs).toHaveLength(2);
          expect(nativeInputs[1]).toMatchObject({ inputIds: [localInputId], delivery: { kind: 'newTurn' } });
          expect(nativeInputs[1]?.delivery.turnId).not.toBe(nativeInputs[0]?.delivery.turnId);
        } finally {
          await bridge.stop(runId);
        }
      },
    });
  });

  it.each([
    { scope: 'detached', runClass: 'long_lived' },
    { scope: 'session', runClass: 'long_lived' },
    { scope: 'detached', runClass: 'bounded' },
    { scope: 'session', runClass: 'bounded' },
  ] as const)('takes a repeated Wait input once ($scope, $runClass)', async ({ scope, runClass }) => {
    const interleaved = scope === 'detached';
    await withAdmittedSessionRun({ directOwner: true, resume: true, machineRunOwner: true,
      machineRunAgentIsolation: requester => ({
        requesterIdentity: { kind: 'isolated', requester, separationRequired: false },
        read: () => undefined,
      }),
      run: async fixture => {
        const bridge = fixture.bridge!;
        const native = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(native.open);
        const detachedInputs: AgentSessionSendRequest[] = [];
        let finishDetached: ((text: string) => void) | undefined;
        const refusedAtProviderId = 'retry-after-provider-refusal';
        let rejectedFirstAttempt = false;
        fixture.nativeDetachedOpen.mockImplementation(async () => {
          let publish: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
          return {
            watch(listener) { publish = listener; return { dispose() {} }; },
            async send(input) {
              if (input.inputIds.includes(refusedAtProviderId) && !rejectedFirstAttempt) {
                rejectedFirstAttempt = true;
                return { status: 'rejected', retryable: true,
                  diagnostic: { code: 'agent_turn_start_failed', severity: 'error' } };
              }
              detachedInputs.push(input);
              const { turnId } = input.delivery;
              publish?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
              publish?.({ kind: 'turn-start', turnId, startedBy: 'host' });
              finishDetached = text => {
                publish?.({ kind: 'message-delta', turnId, channel: 'assistant', text });
                publish?.({ kind: 'turn-complete', turnId });
              };
              if (interleaved && runClass === 'bounded' && detachedInputs.length > 1) {
                finishDetached(JSON.stringify({ answer: input.inputIds[0] }));
              }
              return { status: 'admitted' };
            },
            async dispose() {},
          };
        });
        const inputs = scope === 'session' ? native.inputs : detachedInputs;
        const finish = (text: string) => scope === 'session' ? native.complete(text) : finishDetached!(text);
        const requester = fixture.requesterWorkAttributionV1;
        const actions = createExecutionRunRpcActionExecutor({ manager: bridge,
          context: { cwd: fixture.directory, sessionId: null, serverId: requester.serverId,
            serverUrl: fixture.serverHttpBaseUrl, readPromptCredentials: () => fixture.credentials },
          isExecutionRunsEnabled: () => true,
          policy: resolveExecutionRunPolicy(),
        });
        const caller = { surface: 'rpc', authority: 'present_user',
          authenticatedLocalRootCustody: { serverIdentityId: requester.serverId, accountId: requester.accountId,
            machineId: requester.machineId, installationId: requester.installationId },
        } as const;
        const { runId } = await fixture.start({
          ...(scope === 'detached' ? { sessionId: null } : {}),
          intent: 'agent', instructions: scope === 'session' && runClass === 'long_lived' ? '' : 'Give a first answer.',
          requesterWorkAttributionV1: requester,
          retentionPolicy: 'resumable', runClass, ioMode: runClass === 'bounded' ? 'request_response' : 'streaming',
        });
        try {
          if (scope === 'session' && runClass === 'long_lived') {
            await native.waitForOpens(1);
            await expect(bridge.send(runId, { message: 'Give a first answer.', localInputId: 'first-input' }))
              .resolves.toMatchObject({ ok: true });
          }
          await vi.waitFor(() => {
            expect(inputs).toHaveLength(1);
            expect(bridge.getPublic(runId)).toMatchObject({ status: 'running', turnInFlight: true });
          });
          const localInputId = 'waiting-exact-input';
          const resultContract = { kind: 'json' as const, schema: { type: 'object' as const,
            properties: { answer: { type: 'string' as const } }, required: ['answer'] } };
          const sendExact = (delivery: 'prompt' | 'steer', id = localInputId, signal?: AbortSignal) => {
            const input = { message: 'Return the answer as JSON.', delivery, localInputId: id, resultContract };
            // Ordinary attached action input enters via Home Pending. Exercise the
            // direct host entry for attached Runs without opening a second public route.
            return scope === 'session' ? bridge.send(runId, { ...input, signal })
              : actions.execute('execution.run.send', { sessionId: null, runId, ...input }, { ...caller, signal });
          };
          const duplicate = { ok: false, errorCode: 'execution_run_invalid_action_input',
            error: expect.stringContaining('already has this input') };
          const first = sendExact('prompt');
          // A different input ID must still get its own turn, even with exactly the same text.
          const secondId = 'distinct-waiting-input';
          const second = interleaved ? sendExact('prompt', secondId) : undefined;
          const replay = sendExact('prompt');
          const strict = sendExact('steer', 'strict-input').then(outcome => {
            expect(outcome).toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });
            return 'steer refused';
          });
          // In the interleaving case the retry may be refused while the original is queued.
          const beforeEnd = await Promise.race([first, strict]);
          expect(beforeEnd, JSON.stringify(beforeEnd)).toBe('steer refused');
          expect(inputs).toHaveLength(1);
          finish('First answer.');
          if (second && runClass === 'long_lived') {
            await vi.waitFor(() => expect(inputs[1]?.inputIds).toEqual([localInputId]));
            finish(JSON.stringify({ answer: localInputId }));
            await vi.waitFor(() => expect(inputs[2]?.inputIds).toEqual([secondId]));
            finish(JSON.stringify({ answer: secondId }));
            await expect(first).resolves.toMatchObject({ ok: true });
            await expect(second).resolves.toMatchObject({ ok: true });
            await expect(replay).resolves.toMatchObject(duplicate);
            await vi.waitFor(() => expect(bridge.getPublic(runId)?.inputTurns?.last)
              .toMatchObject({ state: 'completed', inputIds: [secondId] }));
            expect(inputs.map(input => input.inputIds).slice(1)).toEqual([[localInputId], [secondId]]);

            const freshId = 'fresh-input-with-the-same-text';
            const fresh = sendExact('prompt', freshId);
            await vi.waitFor(() => expect(inputs[3]?.inputIds).toEqual([freshId]));
            expect(inputs[3]?.input.text).toBe(inputs[1]?.input.text);
            await expect(fresh).resolves.toMatchObject({ ok: true });
            expect(inputs).toHaveLength(4);

            const cancel = new AbortController();
            const waiting = sendExact('prompt', refusedAtProviderId, cancel.signal);
            await expect(sendExact('prompt', refusedAtProviderId)).resolves.toMatchObject(duplicate);
            cancel.abort();
            await expect(waiting).resolves.toMatchObject({ ok: false, errorCode: 'cancelled' });
            expect(rejectedFirstAttempt).toBe(false);
            expect(inputs).toHaveLength(4);
            finish(JSON.stringify({ answer: freshId }));

            await expect(sendExact('prompt', refusedAtProviderId)).resolves.toMatchObject({ ok: false });
            expect(rejectedFirstAttempt).toBe(true);
            expect(inputs).toHaveLength(4);
            const retried = sendExact('prompt', refusedAtProviderId);
            await vi.waitFor(() => expect(inputs[4]?.inputIds).toEqual([refusedAtProviderId]));
            finish(JSON.stringify({ answer: refusedAtProviderId }));
            await expect(retried).resolves.toMatchObject({ ok: true });
            expect(inputs).toHaveLength(5);
            return;
          }
          if (second) {
            await bridge.waitForTerminal(runId);
            expect(inputs.map(input => input.inputIds).slice(1)).toEqual([[localInputId], [secondId]]);
            expect(inputs[0]?.input.text).toContain('Give a first answer.');
            expect(inputs[1]?.input.text).toBe(inputs[2]?.input.text);
            await expect(first).resolves.toMatchObject({ ok: true });
            await expect(second).resolves.toMatchObject({ ok: true });
            await expect(replay).resolves.toMatchObject({
              ok: false, errorCode: 'execution_run_invalid_action_input',
            });
            expect(bridge.getPublic(runId)).toMatchObject({
              status: 'succeeded',
              inputTurns: { last: { state: 'completed', inputIds: [secondId],
                result: { kind: 'json', value: { answer: secondId } } } },
            });
            return;
          }
          await vi.waitFor(() => expect(inputs).toHaveLength(2));
          const retainedInput = { ok: false, errorCode: 'execution_run_invalid_action_input' };
          await expect(sendExact('prompt')).resolves.toMatchObject(retainedInput);
          expect(inputs[1]).toMatchObject({ inputIds: [localInputId], delivery: { kind: 'newTurn' } });
          expect(inputs[1]?.delivery.turnId).not.toBe(inputs[0]?.delivery.turnId);
          expect(inputs[1]?.input.text).toContain('"answer"');
          finish('{"answer":"ready"}');

          let settled: Awaited<ReturnType<typeof sendExact>>[] | undefined;
          void Promise.all([first, replay]).then(outcomes => { settled = outcomes; });
          await vi.waitFor(() => {
            expect(inputs).toHaveLength(2);
            expect(settled).toEqual(expect.arrayContaining([expect.objectContaining({ ok: true }), expect.objectContaining(retainedInput)]));
          });
          await vi.waitFor(() => expect(bridge.getPublic(runId)?.inputTurns?.last)
            .toMatchObject({ state: 'completed', inputIds: [localInputId], result: { kind: 'json', value: { answer: 'ready' } } }));
          await expect(sendExact('prompt')).resolves.toMatchObject(retainedInput);
          expect(inputs).toHaveLength(2);
        } finally {
          await bridge.stop(runId);
        }
      },
    });
  });

  it.each(['interrupt', 'repair', 'one-off', 'length-stop', 'unavailable-approval'] as const)('settles a detached bounded Run through the registered host (%s)', async mode => {
    await withAdmittedSessionRun({ directOwner: true, machineRunOwner: true,
      machineRunAgentIsolation: requester => ({
        requesterIdentity: { kind: 'isolated', requester, separationRequired: false },
        read: () => undefined,
      }),
      run: async fixture => {
        const bridge = fixture.bridge!;
        const inputs: AgentSessionSendRequest['input'][] = [];
        const dispose = vi.fn(async () => {});
        const plan = JSON.stringify({ summary: 'Complete.', sections: [{ title: 'Steps', items: ['Review the change'] }] });
        let endCancelledTurn: (() => void) | undefined;
        let reportCancelAccepted: () => void = () => {};
        const cancelAccepted = new Promise<void>(resolve => { reportCancelAccepted = resolve; });
        fixture.nativeDetachedOpen.mockImplementation(async (_request, context) => {
          let publish: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
          return {
            watch(listener) { publish = listener; return { dispose() {} }; },
            async send(request) {
              inputs.push(request.input);
              const turnId = request.delivery.turnId;
              publish?.({ kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
              publish?.({ kind: 'turn-start', turnId, startedBy: 'host' });
              if (mode === 'unavailable-approval') {
                await context.services.interactions.requestApproval({
                  kind: 'approval', title: 'Write file',
                  subject: { kind: 'tool', name: 'Write', input: { path: 'plan.md', content: 'draft' } },
                });
              }
              if (inputs.length > 1 || mode !== 'interrupt') {
                const text = mode === 'repair' && inputs.length === 1 ? 'invalid plan' : plan;
                publish?.({ kind: 'message-delta', turnId, channel: 'assistant', text });
                publish?.({ kind: 'turn-complete', turnId,
                  ...(mode === 'length-stop' ? { lengthStop: { code: 'execution_run_output_limit_exceeded', severity: 'error' } } : {}),
                });
              }
              return { status: 'admitted' };
            },
            async cancel(request) {
              endCancelledTurn = () => publish?.({ kind: 'turn-cancelled', turnId: request.turnId, cause: request.reason });
              reportCancelAccepted();
              return { status: 'requested', turnId: request.turnId };
            },
            dispose,
          };
        });
        const actions = createExecutionRunRpcActionExecutor({ manager: bridge,
          context: { cwd: fixture.directory, sessionId: null, serverId: fixture.requesterWorkAttributionV1.serverId,
            serverUrl: fixture.serverHttpBaseUrl, readPromptCredentials: () => fixture.credentials },
          isExecutionRunsEnabled: () => true,
          policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
        });
        const requester = fixture.requesterWorkAttributionV1;
        const caller = { surface: 'rpc', authority: 'present_user',
          authenticatedLocalRootCustody: { serverIdentityId: requester.serverId, accountId: requester.accountId,
            machineId: requester.machineId, installationId: requester.installationId },
        } as const;
        const open = async () => {
          if (mode === 'unavailable-approval') {
            // A Workflow-owned Run without an interaction target must settle even
            // when its provider proceeds after the SDK denies an unavailable prompt.
            return await fixture.start({ sessionId: null, intent: 'agent', instructions: 'Update the file.',
              permissionMode: 'default', workflowRunId: 'workflow-without-interaction-target',
              requesterWorkAttributionV1: requester });
          }
          const started = await actions.execute('execution.run.start', {
            sessionId: null, intent: 'plan',
            backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, instructions: 'Draft a plan.',
            permissionMode: 'read_only', retentionPolicy: 'ephemeral',
            runClass: 'bounded', ioMode: 'request_response', modelSelection: null, connectedServices: null,
          }, caller);
          if (!started.ok) throw new Error(JSON.stringify(started));
          return ExecutionRunStartResponseSchema.parse(started.result);
        };
        const { runId } = await open();
        try {
          const update = 'Use the annotated image in the revised plan.';
          const image = { id: 'annotated-plan', kind: 'localImage', path: join(fixture.directory, 'annotated.png') };
          if (mode === 'interrupt') {
            await vi.waitFor(() => {
              expect(inputs, JSON.stringify(bridge.getPublic(runId))).toHaveLength(1);
              expect(bridge.getPublic(runId)).toMatchObject({ status: 'running', turnInFlight: true });
            });
            expect(dispose).not.toHaveBeenCalled();
            const sending = actions.execute('execution.run.send', {
              sessionId: null, runId, message: update, delivery: 'interrupt',
              structuredInput: { v: 1, imageInputs: [image] },
            }, caller);
            await Promise.race([cancelAccepted, sending.then(sent => {
              throw new Error(`Send settled before the old turn ended: ${JSON.stringify(sent)}`);
            })]);
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(endCancelledTurn).toBeDefined();
            expect(inputs).toHaveLength(1);
            endCancelledTurn?.();
            const sent = await sending;
            expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
          }
          await bridge.waitForTerminal(runId);
          const settled = bridge.getPublic(runId);
          expect(inputs, JSON.stringify(settled)).toHaveLength(mode === 'interrupt' || mode === 'repair' ? 2 : 1);
          if (mode === 'interrupt') {
            expect(inputs[1]).toMatchObject({
              text: expect.stringContaining(update),
              structuredInput: { v: 1, imageInputs: [image] },
            });
          }
          if (mode === 'repair') expect(inputs[1]?.text).toContain('invalid plan');
          if (mode === 'length-stop') {
            expect(settled).toMatchObject({ runId, status: 'failed', error: { code: 'execution_run_output_limit_exceeded' } });
          } else if (mode === 'unavailable-approval') {
            expect(settled).toMatchObject({ runId, status: 'failed', error: { code: 'execution_run_interaction_unavailable' } });
          } else {
            expect(settled).toMatchObject({ runId, status: 'succeeded' });
          }
          expect(fixture.nativeDetachedOpen).toHaveBeenCalledTimes(1);
          expect(fixture.nativeOpen).not.toHaveBeenCalled();
          await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
        } finally {
          endCancelledTurn?.();
          await bridge.stop(runId);
          await bridge.waitForTerminal(runId);
        }
      },
    });
  });

  it('publishes a detached finite reply from an installed Agent using its declared opener', async () => {
    const received: unknown[] = [];
    const plan = JSON.stringify({ summary: 'Complete.', sections: [{ title: 'Steps', items: ['Review the change'] }] });
    await withAdmittedSessionRun({ directOwner: true, machineRunOwner: true,
      machineRunAgentIsolation: requester => ({
        requesterIdentity: { kind: 'isolated', requester, separationRequired: false }, read: () => undefined,
      }),
      observeUsagePost: (_authorization, body) => received.push(body),
      run: async fixture => {
        fixture.nativeDetachedOpen.mockImplementation(async () => {
          let publish: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
          return {
            watch(listener) { publish = listener; return { dispose() {} }; },
            async send(input) {
              const turnId = input.delivery.turnId;
              publish?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
              publish?.({ kind: 'turn-start', turnId, startedBy: 'host' });
              publish?.({ kind: 'usage-observed', observationId: 'native-finite-receipt', turnId,
                source: 'provider', scope: 'turn_delta',
                tokens: { input: 8, output: 4, reasoning: null, cacheRead: null, cacheWrite: null, total: null } });
              publish?.({ kind: 'message-delta', turnId, channel: 'assistant', text: plan });
              publish?.({ kind: 'turn-complete', turnId });
              return { status: 'admitted' };
            },
            async dispose() {},
          };
        });
        const bridge = fixture.bridge!;
        const launch = { sessionId: null, intent: 'plan', requesterWorkAttributionV1: fixture.requesterWorkAttributionV1 } as const;
        const workflow: unknown[] = [];
        const child = await fixture.start({ ...launch, workflowRunId: 'fixture-workflow', localInputId: 'workflow-input',
          workflowObservationSink: { workflowRunId: 'fixture-workflow', async commit(event) {
            if (event.kind === 'usage') workflow.push(event.usage);
          } } });
        await bridge.waitForTerminal(child.runId);
        expect(bridge.getPublic(child.runId)).toMatchObject({ status: 'succeeded' });
        expect(workflow).toHaveLength(1);
        expect(received).toEqual([]);

        // A Workflow's Action step starts its Runs without a step sink: the Run itself says what it used.
        // Read as Get and Wait do: a finished Run comes back from its stored record.
        const readRun = async (runId: string) => projectExecutionRunGetResponse(
          (await bridge.getForRequest(runId, null, fixture.requesterWorkAttributionV1, { refreshRetained: true, scopedWorkProof: undefined }))!, {}, bridge);
        const actionChild = await fixture.start({ ...launch, workflowRunId: 'fixture-workflow' });
        await bridge.waitForTerminal(actionChild.runId);
        expect(await readRun(actionChild.runId)).toMatchObject({ run: { status: 'succeeded' }, usage: { inputTokens: 8, outputTokens: 4 } });
        expect(received).toEqual([]);

        const direct = await fixture.start(launch);
        await bridge.waitForTerminal(direct.runId);
        expect(bridge.getPublic(direct.runId)).toMatchObject({ status: 'succeeded' });
        expect(bridge.get(direct.runId)?.structuredMeta).toMatchObject({
          kind: 'plan_output.v1', payload: { summary: 'Complete.', sections: [{ title: 'Steps', items: ['Review the change'] }] },
        });
        expect(fixture.nativeOpen).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(received).toEqual([expect.objectContaining({
          subject: { kind: 'account_runtime', v: 1 }, tokens: expect.objectContaining({ input: 8, output: 4, reasoning: null }),
        })]));
        expect(received[0]).not.toHaveProperty('sessionId');
        expect(await readRun(direct.runId)).not.toHaveProperty('usage');
      },
    });
  });

  it('persists streamed child tool provenance from its admitted runtime through the Run scope', async () => {
    const observations: unknown[] = [];
    await withAdmittedSessionRun({ directOwner: true, observeTranscriptObservation: payload => observations.push(payload), run: async fixture => {
      fixture.nativeOpen.mockImplementation(async request => {
        let publish: ((event: AgentSessionRuntimeEvent) => void) | undefined;
        let sequence = 0;
        const base = () => ({ sessionId: request.sessionId, sequence: ++sequence, emittedAtMs: Date.now() });
        return {
          watch(listener) { publish = listener; return { dispose() {} }; },
          async send(input) {
            const turnId = input.delivery.turnId;
            publish?.({ ...base(), kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
            publish?.({ ...base(), kind: 'turn-start', turnId, startedBy: 'host' });
            publish?.({ ...base(), kind: 'tool-call', turnId, toolCallId: 'child-read', toolName: 'Read', input: { path: 'README.md' } });
            publish?.({ ...base(), kind: 'tool-result', turnId, toolCallId: 'child-read', output: { text: 'Read content' } });
            publish?.({ ...base(), kind: 'message-delta', turnId, channel: 'assistant', text: JSON.stringify({ summary: 'Read completed.', deliverables: [] }) });
            publish?.({ ...base(), kind: 'turn-complete', turnId });
            return { status: 'admitted' };
          },
          async cancel() { return { status: 'notRunning' }; },
          async dispose() {},
        };
      });
      const started = await fixture.start();
      await wait(fixture, started.runId);
      const source = { v: 3, protocol: 'native', agent: fixture.agentIdentity };
      for (const data of [
        { type: 'tool-call', callId: expect.stringMatching(/:child-read$/), input: expect.objectContaining({ _happier: expect.objectContaining(source) }) },
        { type: 'tool-result', callId: expect.stringMatching(/:child-read$/), output: expect.objectContaining({ _happier: expect.objectContaining(source) }) },
      ]) {
        expect(observations).toContainEqual(expect.objectContaining({ content: expect.objectContaining({
          t: 'plain', v: expect.objectContaining({ content: expect.objectContaining({ data: expect.objectContaining(data) }) }),
        }) }));
      }
    } });
  });

  it('keeps the original strict Session launch origin in every public Run publication', async () => {
    // The immediately previous release rejected any other field in this nested wire object.
    const previousSessionOrigin = z.strictObject({
      kind: z.literal('session'),
      sessionId: z.string(),
      draftCorrelationId: z.string().optional(),
      crewRowId: z.string().optional(),
    });
    const transcriptCalls = new Map<string, unknown>();
    const sessionUpdates = new Map<string, unknown>();
    await withAdmittedSessionRun({ directOwner: true, resume: true,
      observeTranscriptObservation: input => {
        const { content } = SessionTranscriptObservationInputSchema.parse(input);
        if (typeof content === 'string' || content.t !== 'plain') return;
        const data = readRecord(readRecord(readRecord(content.v).content).data);
        if (data.type === 'tool-call' && typeof data.callId === 'string') {
          transcriptCalls.set(data.callId, readRecord(data.input).launchOrigin);
        }
      },
      observePublicRunState: run => {
        sessionUpdates.set(run.runId, projectExecutionRunSessionUpdateState(run).launchOrigin);
      },
      run: async fixture => {
        const native = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(native.open);
        const origin = { kind: 'session' as const, sessionId: fixture.session.sessionId,
          draftCorrelationId: 'owner-draft', crewRowId: 'owner-crew-row' };
        const startedBy = { requestLocalId: 'private-original-request' };
        const { runId, callId } = await fixture.start({ launchOrigin: { ...origin, startedBy },
          retentionPolicy: 'resumable' });
        await native.waitForInputs(1);
        await vi.waitFor(() => {
          expect(transcriptCalls.has(callId)).toBe(true);
          expect(sessionUpdates.has(runId)).toBe(true);
        });
        const assertPreviousOrigin = (published: unknown, surface: string) => {
          expect.soft(previousSessionOrigin.safeParse(published), surface)
            .toMatchObject({ success: true, data: origin });
        };
        assertPreviousOrigin((await readRun(fixture, runId)).launchOrigin, 'Run Get/List state');
        assertPreviousOrigin(sessionUpdates.get(runId), 'Session Run update frame');
        assertPreviousOrigin(transcriptCalls.get(callId), 'Session transcript Run tool call');
        const readMarker = async () => (await listExecutionRunMarkers()).find(marker => marker.runId === runId);
        await vi.waitFor(async () => expect((await readMarker())?.status).toBe('running'));
        assertPreviousOrigin((await readMarker())?.launchOrigin, 'running daemon marker');
        native.complete();
        await wait(fixture, runId);
        await vi.waitFor(async () => expect((await readMarker())?.status).toBe('succeeded'));
        assertPreviousOrigin((await readMarker())?.launchOrigin, 'terminal daemon marker');
        expect((await readRetainedExecutionRunRecord(runId))?.state.launch?.launchOrigin)
          .toEqual({ ...origin, startedBy });
      },
    });
  });

  it('writes a running marker on start and a terminal marker on completion', async () => {
    await withAdmittedSessionRun({ parentRuntime: true, parentMetadata: { nativeSandbox: 'off' }, run: async fixture => {
      const native = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementation(native.open);
      const started = await fixture.start({ modelId: 'requested-child-model' });
      await native.waitForInputs(1);
      expect(native.opens).toMatchObject([{ configuration: { nativeSandbox: 'off',
        model: { value: 'requested-child-model' }, permissionIntent: { value: 'read-only' } } }]);
      await vi.waitFor(async () => expect((await listExecutionRunMarkers()).find(marker => marker.runId === started.runId))
        .toMatchObject({ status: 'running', intent: 'delegate', permissionMode: 'read_only' }));
      await vi.waitFor(() => expect(fixture.lifecycleEvents).toContainEqual(expect.objectContaining({
        eventId: 'executionRun.started', happySessionId: fixture.session.sessionId,
        payload: expect.objectContaining({ runId: started.runId, intent: 'delegate', runClass: 'bounded' }),
      })));
      native.complete();
      await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, { runId: started.runId }, { verifiedPeerAuthority: 'present_user' });
      const state = ExecutionRunGetResponseSchema.parse(await fixture.rpc.invokeLocal(
        SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId: started.runId }, { verifiedPeerAuthority: 'present_user' }));
      const agentId = readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(
        fixture.admittedRuntime.registry.contributes.agents), fixture.agentIdentity);
      expect(state.run).toMatchObject({ status: 'succeeded', backendTarget: { kind: 'builtInAgent', agentId } });
      await vi.waitFor(async () => expect((await listExecutionRunMarkers()).find(marker => marker.runId === started.runId))
        .toMatchObject({ status: 'succeeded', intent: 'delegate', permissionMode: 'read_only',
          backendTarget: { kind: 'backend', backendId: agentId },
          startedAtMs: expect.any(Number), updatedAtMs: expect.any(Number) }));
      await vi.waitFor(() => expect(fixture.lifecycleEvents).toContainEqual(expect.objectContaining({
        eventId: 'executionRun.completed', happySessionId: fixture.session.sessionId,
        payload: expect.objectContaining({ runId: started.runId, status: 'succeeded' }),
      })));
    } });
  });

  const guest = { requestRef: 'guest-start', requester: { serverId: 'home', accountId: 'guest' },
    persona: { serverId: 'home', sessionId: 'admitted-session' }, origin: null };
  it.each([
    { who: 'the owner', start: { requestedBy: 'account_owner' as const }, allowedTools: ['Read', 'Grep'] },
    { who: 'a guest', start: { requestedBy: guest }, allowedTools: ['Read', 'Grep'] },
    { who: 'a token', start: { requestedBy: 'not_named' as const }, allowedTools: ['Read', 'Grep'] },
    { who: 'the owner as a Review', start: { requestedBy: 'account_owner' as const, intent: 'review' as const,
      intentInput: ReviewStartInputSchema.parse({ reviewers: [{ kind: 'engine', engineId: 'fixture' }], instructions: 'Review it.' }) },
      allowedTools: ['Read', 'Grep'] },
    { who: 'a start with fewer tools', start: { allowedTools: ['Read'], unlistedTools: 'deny' as const }, allowedTools: ['Read'] },
    { who: 'a start with other tools', start: { allowedTools: ['Read', 'Bash'] }, allowedTools: ['Read'] },
    { who: 'a start with no common tool', start: { allowedTools: ['Bash'] }, allowedTools: [] },
  ])('a Run in a Session with a tool list gets no tool the Session lacks: $who', async ({ start, allowedTools }) => {
    await withAdmittedSessionRun({ parentRuntime: true, directOwner: true, parentMetadata: { allowedTools: ['Read', 'Grep'], unlistedTools: 'deny' }, run: async fixture => {
      const native = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementation(native.open);
      const started = await fixture.start({ modelId: 'requested-child-model', ...start });
      await vi.waitFor(() => expect([native.opens.length, fixture.bridge?.getPublic(started.runId)?.error]).toEqual([1, undefined]));
      expect(native.opens).toMatchObject([{ configuration: { allowedTools, unlistedTools: 'deny' } }]);
      // The stored start names the list a later reopening goes by.
      expect(fixture.bridge!.get(started.runId)?.launch).toMatchObject({ allowedTools, unlistedTools: 'deny' });
      await fixture.bridge!.stop(started.runId);
      await fixture.bridge!.waitForTerminal(started.runId);
    } });
  });

  it('runs a Run without any tool in Read only, whatever permission it asks for', async () => {
    await withAdmittedSessionRun({ parentRuntime: true, directOwner: true, run: async fixture => {
      const native = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementation(native.open);
      const started = await fixture.start({ modelId: 'requested-child-model', permissionMode: 'yolo', allowedTools: [], unlistedTools: 'deny' });
      await vi.waitFor(() => expect([native.opens.length, fixture.bridge?.getPublic(started.runId)?.error]).toEqual([1, undefined]));
      expect(native.opens).toMatchObject([{ configuration: { allowedTools: [], permissionIntent: { value: 'read-only' } } }]);
      expect(fixture.bridge!.getPublic(started.runId)).toMatchObject({ permissionMode: 'read_only' });
      await fixture.bridge!.stop(started.runId);
      await fixture.bridge!.waitForTerminal(started.runId);
    } });
  });

  it('consumes admitted profile launch facts and refuses replaced or removed source custody', async () => {
    await withAdmittedSessionRun({ profile: true, run: async fixture => {
      const native = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementation(native.open);
      const profile = fixture.admittedRuntime.registry.contributes.executionRunProfiles?.find(entry => entry.definition.id === 'memory');
      const current = profile?.pluginId
        ? fixture.admittedRuntime.registry.pluginFinalPolicyCurrentRuntimesById?.get(profile.pluginId) : null;
      if (!current?.applied) throw new Error('Missing admitted profile custody');
      const selection = { intent: 'memory_hints' as const, profileId: `${profile!.pluginId}/memory`, profileSourceCustody: current.sourceCustody };
      const started = await fixture.start({ ...selection, instructions: 'Recall this repository.',
        retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' });
      await native.waitForInputs(1);
      expect(JSON.stringify(native.inputs[0])).toContain('Contributed memory policy');
      expect(JSON.stringify(native.inputs[0])).toContain('Recall this repository.');
      native.complete();
      await wait(fixture, started.runId);
      expect(await readRun(fixture, started.runId)).toMatchObject({ retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'streaming' });
      await fixture.replaceAgent({ profile: true });
      expect(await rawStart(fixture, selection)).toMatchObject({ ok: false, errorCode: 'execution_run_profile_stale' });
      await fixture.replaceAgent({ profile: false });
      expect(await rawStart(fixture, selection)).toMatchObject({ ok: false, errorCode: 'execution_run_profile_stale' });
      expect(native.opens).toHaveLength(1);
    } });
  });

  it('starts a custom profile only on a Machine where its selected prompt is available', async () => {
    await withAdmittedSessionRun({ profile: true, profilePromptMachineId: 'admitted-machine', run: async fixture => {
      const native = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementation(native.open);
      const { pluginId } = fixture.agentIdentity;
      const profileSourceCustody = fixture.admittedRuntime.registry.readPluginSourceCustody!(pluginId);
      const started = await fixture.start({ intent: 'memory_hints', profileId: `${pluginId}/memory`, profileSourceCustody });
      await native.waitForInputs(1);
      expect(JSON.stringify(native.inputs[0])).toContain('Contributed memory policy');
      native.complete();
      await wait(fixture, started.runId);
    } });
  });

  it('keeps hidden optional augmentation silent and refuses a custom profile that selected it', async () => {
    const machineId = 'nonmatching-machine';
    await withAdmittedSessionRun({ machineId, profile: true, profilePromptMachineId: 'admitted-machine', run: async fixture => {
      const { pluginId } = fixture.agentIdentity;
      const registry = fixture.admittedRuntime.registry;
      const onOptionalUnavailable = vi.fn();
      await expect(registry.resolvePromptAssetBlocks({
        agentId: `${pluginId}/${fixture.agentIdentity.localId}`, machineId, onOptionalUnavailable,
      })).resolves.toEqual([]);
      expect(onOptionalUnavailable).not.toHaveBeenCalled();

      const failure = await rawStart(fixture, {
        intent: 'memory_hints', profileId: `${pluginId}/memory`, profileSourceCustody: registry.readPluginSourceCustody!(pluginId),
      });
      expect(failure).toMatchObject({ ok: false, errorCode: 'PLUGIN_PROMPT_ASSET_POLICY_DENIED' });
      expect(fixture.nativeOpen).not.toHaveBeenCalled();
    } });
  });

  it('refuses a fresh Run after its authoritative contribution snapshot is retired', async () => {
    await withAdmittedSessionRun({ run: async fixture => {
      await fixture.admittedRuntime.dispose();
      const failure = await rawStart(fixture);
      expect(failure).toMatchObject({ ok: false, errorCode: 'native_agent_privileged_effect_outcome_unknown',
        details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } },
        failureCause: { phase: 'agent_runtime.daemon_response', errorClass: 'HttpStatusError',
          errorCode: 'native_agent_privileged_effect_outcome_unknown', httpStatus: 500 } });
      expect(Object.keys(failure)).toEqual(expect.arrayContaining(['ok', 'error', 'errorCode', 'details', 'failureCause']));
      expect(failure).not.toHaveProperty('cause');
      expect(failure).not.toHaveProperty('stack');
      expect(fixture.nativeOpen).not.toHaveBeenCalled();
      expect(await listExecutionRunMarkers()).toEqual([]);
    } });
  });

  it('retains its admitted Agent across source retirement until native disposal', async () => {
    await withAdmittedSessionRun({ run: async fixture => {
      const native = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementation(native.open);
      const started = await fixture.start();
      await native.waitForInputs(1);
      await fixture.admittedRuntime.dispose();
      expect(native.isDisposed()).toBe(false);
      expect(fixture.activationDisposals).toEqual([]);
      native.complete();
      await wait(fixture, started.runId);
      await native.whenDisposed();
      expect(native.isDisposed()).toBe(true);
      await vi.waitFor(() => expect(fixture.activationDisposals).toEqual([fixture.agentIdentity.pluginId]));
      expect(await readRun(fixture, started.runId)).toMatchObject({ status: 'succeeded' });
    } });
  });

  it.each([
    { choice: undefined, launched: true, reports: true },
    { choice: false, launched: true, reports: false },
    { choice: true, launched: true, reports: true },
    { choice: undefined, launched: false, reports: false },
  ])('reports a long-lived Run to its Session by choice $choice when launched by it: $launched', async ({ choice, launched, reports }) => {
    await withAdmittedSessionRun({ directOwner: true, resume: true, run: async fixture => {
      const native = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementationOnce(native.open);
      const sessionId = fixture.session.sessionId;
      const { runId } = await fixture.start({ instructions: '', runClass: 'long_lived', retentionPolicy: 'resumable',
        ...(choice === undefined ? {} : { notifyParentOnCompletion: choice }),
        ...(launched ? { launchOrigin: { kind: 'session', sessionId } } : {}) });
      await native.waitForOpens(1);
      expect(await send(fixture, runId, 'Inspect.')).toMatchObject({ ok: true });
      await native.waitForInputs(1);
      native.end({ cause: 'processExited', retryable: false, diagnostic: {
        code: 'usage_limit', message: 'Vendor diagnostic', severity: 'error',
      } });
      await wait(fixture, runId);
      expect(await readRun(fixture, runId)).toMatchObject({ status: 'failed', error: { code: 'usage_limit' } });
      const pending = await fixture.bridge!.prepareWorkerUpdates(sessionId, { signal: new AbortController().signal });
      expect(pending.map(item => item.update.workerId)).toEqual(reports ? [runId] : []);
    } });
  });

  it('returns a completed Run to the scoped Session that launched it when its report policy is unreadable', async () => {
    const computerOwnerAccountId = 'installed-account';
    await runRequesterAttributionCase('protected child', false, {
      directOwner: true, resume: true, computerOwnerAccountId, runReportPreferencesUnavailable: 'present_user_required',
      run: async fixture => {
        const native = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementationOnce(native.open);
        const sessionId = fixture.session.sessionId;
        const { accountId } = fixture.requesterWorkAttributionV1;
        expect(accountId).not.toBe(computerOwnerAccountId);
        expect(fixture.credentials.requesterSessionCredentialScope?.requesterSession).toMatchObject({
          sessionId, attribution: { accountId }, machineAdmission: { custodianAccountId: computerOwnerAccountId },
        });
        const { runId } = await fixture.start({ instructions: '', runClass: 'long_lived', retentionPolicy: 'resumable',
          launchOrigin: { kind: 'session', sessionId } });
        await vi.waitFor(() => expect(native.opens).toHaveLength(1), { timeout: 10_000 });
        expect(await send(fixture, runId, 'Inspect.')).toMatchObject({ ok: true });
        await vi.waitFor(() => expect(native.inputs).toHaveLength(1), { timeout: 10_000 });
        native.end({ cause: 'processExited', retryable: false, diagnostic: {
          code: 'usage_limit', message: 'Vendor diagnostic', severity: 'error',
        } });
        await wait(fixture, runId);
        expect(await readRun(fixture, runId)).toMatchObject({ status: 'failed', error: { code: 'usage_limit' } });
        const pending = await fixture.bridge!.prepareWorkerUpdates(sessionId, { signal: new AbortController().signal });
        expect(pending.map(item => item.update.workerId)).toEqual([runId]);
      },
    });
  });

  it.each(['failed', 'succeeded'] as const)('delivers one %s Run notice to its launching Session when the start does not say', async status => {
    const notices: { sessionId: string; localId: string }[] = [];
    await withAdmittedSessionRun({ directOwner: true, resume: true,
      observeTranscriptObservation: input => {
        const { sessionId, localId } = SessionTranscriptObservationInputSchema.parse(input);
        if (localId.startsWith('execution-run-worker-update:')) notices.push({ sessionId, localId });
      }, run: async fixture => {
      const completed = createNativeSessionBoundary();
      const sibling = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementationOnce(completed.open).mockImplementationOnce(sibling.open);
      const sessionId = fixture.session.sessionId;
      const { accountId, serverId } = fixture.requesterWorkAttributionV1;
      const turnRequester = createTurnRequester(fixture.session);
      const actions = createExecutionRunRpcActionExecutor({ manager: fixture.bridge!,
        context: { cwd: fixture.directory, sessionId, ...fixture.requesterWorkAttributionV1, runtimeAccountId: accountId,
          readHomeServerIdentityId: () => serverId, serverUrl: fixture.serverHttpBaseUrl,
          readPromptCredentials: () => fixture.credentials,
          readRequesterWorkAttributionV1: async () => fixture.requesterWorkAttributionV1 },
        isExecutionRunsEnabled: () => true,
        policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
      });
      const result = await actions.execute(EXECUTION_RUN_START_ACTION_ID_V1, {
        sessionId, backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, intent: 'delegate',
        instructions: 'Inspect.', permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
        modelSelection: null, connectedServices: null,
        launchOrigin: { kind: 'session', sessionId, draftCorrelationId: 'owner-draft' },
      }, { surface: 'rpc', authority: 'present_user', runtimeAccountId: accountId,
        rpcSessionAuthorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' } });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
      if (!result.ok) throw new Error(result.errorCode);
      const first = ExecutionRunStartResponseSchema.parse(result.result);
      const inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.parse({ v: 1, issuer: 'authenticatedAccount',
        actorAccountId: 'contributor', sessionRelationship: 'sharedEditor' });
      turnRequester.observe({ role: 'user', localId: 'contributor-input', content: { type: 'text', text: 'Previous input' },
        inputAdmissionReceipt, actionRequestAttributionV1: deriveSessionInputActionRequestAttributionV1({
          persona: { serverId, sessionId }, requestRef: 'contributor-input', messageRole: 'user', inputAdmissionReceipt, origin: null,
        }) });
      await completed.waitForInputs(1);
      const second = await fixture.start();
      await sibling.waitForInputs(1);

      const controller = new AbortController();
      const bridge = fixture.bridge!;
      const publication = createHostWorkerUpdatePublication({ getSession: () => fixture.session, agentId: 'codex' });
      fixture.session.setExecutionRunWorkerUpdateSource(bridge);
      publication.bind(fixture.session);
      const wake = fixture.session.waitForExecutionRunWorkerUpdateChange(controller.signal);
      const terminal = actions.execute(EXECUTION_RUN_WAIT_ACTION_ID_V1, { sessionId, runId: first.runId },
        { surface: 'rpc', authority: 'present_user', signal: controller.signal });
      try {
        if (status === 'failed') {
          completed.end({ cause: 'processExited', retryable: false, diagnostic: {
            code: 'usage_limit', message: 'Vendor diagnostic with private path', severity: 'error',
          } });
        } else {
          completed.complete();
        }
        await expect(terminal).resolves.toMatchObject({ ok: true, result: { ok: true, status, result: { run: {
          runId: first.runId, status, ...(status === 'failed' ? { error: { code: 'usage_limit' } } : {}),
        } } } });
        const pending = await fixture.session.prepareExecutionRunWorkerUpdates({ signal: controller.signal });
        expect(pending.filter(item => item.update.workerId === first.runId)).toHaveLength(1);
        await expect(wake).resolves.toBe(true);
      } finally {
        controller.abort();
        publication.dispose();
      }
      await vi.waitFor(() => expect(completed.isDisposed()).toBe(true));
      const signal = new AbortController().signal;
      const notice = await fixture.session.takeExecutionRunWorkerUpdate(signal);
      expect(notice?.update.workerId).toBe(first.runId);
      if (!notice) throw new Error('Expected the finished Run wake');
      expect(await turnRequester.resolve({ text: '', localId: notice.localId,
        actionRequestAttributionV1: notice.actionRequestAttributionV1,
        hostContextOnly: { ...notice, commitHostEvent: async () => undefined } })).toMatchObject({
        requester: { serverId, accountId },
      });
      await vi.waitFor(() => expect(notices).toEqual([{ sessionId, localId: notice.localId }]));
      const update = notice?.update;
      expect(update).toMatchObject({
        ownerState: status,
        executionRunOutcome: { resumeHandle: { kind: 'provider_session.v1', providerSessionId: 'registry-native-session' },
          ...(status === 'failed' ? { error: { code: 'usage_limit', message: expect.any(String) } } : {}) },
      });
      const prompt = renderWorkerUpdatePromptBlockV1(update!);
      expect(prompt).toContain('"providerSessionId":"registry-native-session"');
      if (status === 'failed') {
        expect(prompt).toContain('"code":"usage_limit"');
        expect(prompt).not.toContain('Vendor diagnostic with private path');
      }
      expect(sibling.isDisposed()).toBe(false);
      expect(await readRun(fixture, second.runId)).toMatchObject({ status: 'running', turnInFlight: true });

      sibling.complete();
      await wait(fixture, second.runId);
      await vi.waitFor(() => expect(sibling.isDisposed()).toBe(true));
      // Report acceptance has independent custody; native cleanup cannot consume it.
      expect((await fixture.bridge!.prepareWorkerUpdates(fixture.session.sessionId, { signal }))
        .map(item => item.update.workerId)).toContain(first.runId);
    } });
  });

  it('releases a terminal child while Home holds its final transcript acknowledgement', async () => {
    let releaseAck!: () => void;
    const acknowledgement = new Promise<void>(resolve => { releaseAck = resolve; });
    let isTerminal = async () => false;
    let ackHeld = false;
    await withAdmittedSessionRun({ beforeTranscriptAck: async () => {
      if (!(await isTerminal())) return;
      ackHeld = true;
      await acknowledgement;
    }, run: async fixture => {
      const native = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementation(native.open);
      const started = await fixture.start();
      await native.waitForInputs(1);
      isTerminal = async () => (await readRun(fixture, started.runId)).status === 'succeeded';
      try {
        native.complete();
        await vi.waitFor(() => expect(ackHeld).toBe(true));
        expect(await readRun(fixture, started.runId)).toMatchObject({ status: 'succeeded' });
        await vi.waitFor(() => expect(native.isDisposed()).toBe(true));
        await wait(fixture, started.runId);
      } finally {
        isTerminal = async () => false;
        releaseAck();
        await fixture.session.flushDurableMutationDelivery();
      }
    } });
  });

  it('ACKs retained ephemeral inputs before completion, publishes activity, and emits the final tool result only on stop', async () => {
    await withAdmittedSessionRun({ resume: true, directOwner: true, run: async fixture => {
      const native = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementation(native.open);
      const transcript = vi.spyOn(fixture.session, 'enqueueAgentMessageCommitted');
      const finalResults = () => transcript.mock.calls.filter(([, body]) => body.type === 'tool-result');
      const messages = () => transcript.mock.calls.flatMap(([, body]) => body.type === 'message' ? [body.message] : []);
      const started = await fixture.start({ instructions: '', runClass: 'long_lived', retentionPolicy: 'ephemeral',
        ioMode: 'request_response', display: { title: 'Global Voice', participantLabel: 'Voice', groupId: 'group_1' } });
      await native.waitForOpens(1);
      await vi.waitFor(async () => expect(await readRun(fixture, started.runId)).toMatchObject({ status: 'running', turnInFlight: false }));
      const beforeSend = Date.now();
      expect(await send(fixture, started.runId, 'hello')).toMatchObject({ ok: true });
      await native.waitForInputs(1);
      native.complete('reply:hello');
      await vi.waitFor(() => expect(messages()).toEqual(['reply:hello']));
      await vi.waitFor(async () => expect(await readRun(fixture, started.runId)).toMatchObject({
        status: 'running', turnInFlight: false, display: { groupId: 'group_1' },
      }));
      expect(native.isDisposed()).toBe(false);
      expect(finalResults()).toHaveLength(0);
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([
          send(fixture, started.runId, 'next'),
          new Promise(resolve => { timeout = setTimeout(() => resolve({ ok: false, errorCode: 'timeout' }), 500); }),
        ]);
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
      } finally { clearTimeout(timeout); }
      await native.waitForInputs(2);
      expect(await readRun(fixture, started.runId)).toMatchObject({ status: 'running', turnInFlight: true });
      native.complete('reply:next');
      await vi.waitFor(() => expect(messages()).toEqual(['reply:hello', 'reply:next']));
      expect(finalResults()).toHaveLength(0);
      await vi.waitFor(async () => {
        const marker = (await listExecutionRunMarkers()).find(value => value.runId === started.runId);
        expect(marker).toMatchObject({ status: 'running', permissionMode: 'read_only' });
        expect(marker!.lastActivityAtMs).toBeGreaterThanOrEqual(beforeSend);
        expect(marker!.updatedAtMs).toBeGreaterThanOrEqual(beforeSend);
      });
      await vi.waitFor(() => expect(fixture.lifecycleEvents).toContainEqual(expect.objectContaining({ eventId: 'executionRun.messageSent',
        happySessionId: fixture.session.sessionId, payload: expect.objectContaining({ runId: started.runId, message: 'hello', resume: false }) })));
      expect(await stop(fixture, started.runId)).toMatchObject({ ok: true });
      await wait(fixture, started.runId);
      expect(await readRun(fixture, started.runId)).toMatchObject({ status: 'cancelled' });
      await vi.waitFor(() => expect(native.isDisposed()).toBe(true));
      await vi.waitFor(() => expect(finalResults()).toHaveLength(1));
      await vi.waitFor(() => expect(fixture.lifecycleEvents).toContainEqual(expect.objectContaining({ eventId: 'executionRun.stopped',
        payload: expect.objectContaining({ runId: started.runId, reason: 'user' }) })));
    } });
  });

  it('preserves the Run identity and native checkpoint when direct send resumes a stopped Run', async () => {
    await withAdmittedSessionRun({ resume: true, directOwner: true, run: async fixture => {
      const native = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementation(native.open);
      const started = await fixture.start({ instructions: '', runClass: 'long_lived', retentionPolicy: 'resumable' });
      await native.waitForOpens(1);
      expect(await stop(fixture, started.runId)).toMatchObject({ ok: true });
      await wait(fixture, started.runId);
      await native.whenDisposed();
      const resumed = await send(fixture, started.runId, 'resume this run', true);
      expect(resumed, JSON.stringify({ resumed, opens: native.opens.map(open => ({ kind: open.kind, sessionId: open.sessionId })) })).toMatchObject({ ok: true });
      await native.waitForInputs(1);
      expect(native.opens.at(-1)).toMatchObject({ kind: 'resume', providerSessionId: 'registry-native-session' });
      expect(await readRun(fixture, started.runId)).toMatchObject({ runId: started.runId, status: 'running' });
      expect(JSON.stringify(native.inputs.at(-1))).toContain('resume this run');
      await stop(fixture, started.runId);
      await wait(fixture, started.runId);
    } });
  });

  it('starts the plain owner’s Run with managed MCP after the daemon control server restarts', async () => {
    await withAdmittedSessionRun({
      parentRuntime: true,
      tools: { async executeAccountAction() { throw new Error('Unexpected Account Action'); } },
      async run(fixture) {
        expect(fixture.credentials.encryption).toBeNull();
        const native = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(native.open);
        const first = await fixture.start({ runClass: 'long_lived', ioMode: 'streaming' });
        await vi.waitFor(() => expect(native.opens[0]?.mcpServers?.happier).toBeDefined());
        await stop(fixture, first.runId);
        await native.whenDisposed();
        await fixture.restartDaemon();

        const second = await fixture.start({ runClass: 'long_lived', ioMode: 'streaming' });
        await vi.waitFor(() => expect(native.opens[1]?.mcpServers?.happier).toBeDefined());
        expect(await readRun(fixture, second.runId)).toMatchObject({ status: 'running' });
        await stop(fixture, second.runId);
      },
    });
  });

  it.each([
    { name: 'keeps its chosen Project', chosen: true, inProjectA: true, movedTo: null, opened: 'skill-child', reopened: 'skill-child' },
    // Its Project alone gives `skill-parent`; the Run selected the other skill instead.
    { name: 'keeps its selected skill', chosen: false, selected: 'skill-child', inProjectA: true, movedTo: null,
      opened: 'skill-child', reopened: 'skill-child' },
    { name: 'keeps the Project it inherited after its Session moves', chosen: false, inProjectA: true, movedTo: 'checkout-b',
      opened: 'skill-parent', reopened: 'skill-parent' },
    // Its retained record names no Project, the same shape as a Run saved before Projects were recorded.
    { name: 'has no recorded Project from its current Session', chosen: false, inProjectA: false, movedTo: 'checkout-a',
      opened: null, reopened: 'skill-parent' },
  ])('reopens an attached Run that $name', async ({ chosen, inProjectA, movedTo, selected, opened, reopened }) => {
    await runRequesterAttributionCase('ordinary accepted marker', true, { resume: true, parentRuntime: true,
      projectWorkspaces: ({ serverId, machineId, directory }) => ['a', 'b'].map(name => ({ id: `checkout-${name}`, serverId, machineId,
        rootPath: join(realpathSync(directory), ...(name === 'a' && inProjectA ? [] : [`elsewhere-${name}`])),
        projectKey: `project-${name}`, createdAtMs: 1 })),
      skillRules: [['skill-parent', 'project-a'], ['skill-child', 'project-b']].map(([skillId, projectKey]) => ({
        id: skillId, skillId, target: { t: 'project', projectKey }, enabled: true, createdAt: 1, updatedAt: 1 })),
      run: async fixture => {
        const native = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(native.open);
        const projectSkills = (index: number) => (native.opens[index]?.skills?.items ?? []).map(item => item.skillId)
          .filter(skillId => skillId === 'skill-parent' || skillId === 'skill-child');
        const started = await fixture.start({ runClass: 'long_lived', retentionPolicy: 'resumable',
          ...(selected ? { capabilitySelection: { skills: { forceIncludeSkillIds: [selected], forceExcludeSkillIds: ['skill-parent'] } } } : {}),
          ...(chosen ? { projectContext: { projectRef: {
            serverId: fixture.requesterWorkAttributionV1.serverId, projectKey: 'project-b',
          } } } : {}) });
        await native.waitForOpens(1);
        expect(projectSkills(0)).toEqual(opened ? [opened] : []);
        expect(await stop(fixture, started.runId)).toMatchObject({ ok: true });
        await wait(fixture, started.runId);
        await native.whenDisposed();
        if (movedTo) await fixture.session.updateMetadata(metadata => ({ ...metadata, workspaceId: movedTo }));
        const resumed = await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE, { runId: started.runId, resume: true }, presentUser);
        expect(resumed, JSON.stringify(resumed)).toMatchObject({ ok: true });
        await native.waitForOpens(2);
        expect(native.opens[1]).toMatchObject({ kind: 'resume' });
        expect(projectSkills(1)).toEqual([reopened]);
      } });
  });

  it('settles resumed bounded inputs through canonical completion without a new Run', async () => {
    await withAdmittedSessionRun({ resume: true, directOwner: true, run: async fixture => {
      const native = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementation(native.open);
      const started = await fixture.start({ retentionPolicy: 'resumable' });
      await native.waitForInputs(1);
      native.complete(JSON.stringify({ summary: 'first', deliverables: [] }));
      await wait(fixture, started.runId);
      await vi.waitFor(() => expect(native.isDisposed()).toBe(true));
      expect(await readRun(fixture, started.runId)).toMatchObject({ status: 'succeeded', lifecycle: { v: 1, state: 'recoverable_with_input' } });
      const actions = createExecutionRunRpcActionExecutor({ manager: fixture.bridge!,
        context: { cwd: fixture.directory, sessionId: fixture.session.sessionId }, isExecutionRunsEnabled: () => true,
        policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null,
          reviewBoundedTimeoutMs: null, maxTurns: null } }),
      });
      for (const actionId of ['execution.run.ensure', 'execution.run.ensure_or_start'] as const) {
        expect(await actions.execute(actionId, { sessionId: fixture.session.sessionId, runId: started.runId, resume: true },
          { surface: 'rpc', authority: 'present_user' })).toMatchObject({
          ok: false, errorCode: 'execution_run_input_required',
        });
      }
      expect(await send(fixture, started.runId, 'Ordinary input must refuse'))
        .toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });
      expect(native.opens).toHaveLength(1);
      expect(native.inputs).toHaveLength(1);
      const resumed = await send(fixture, started.runId, 'Review again.', true);
      expect(resumed, JSON.stringify({ resumed, opens: native.opens.map(open => ({ kind: open.kind, sessionId: open.sessionId })) })).toMatchObject({ ok: true });
      await native.waitForInputs(2);
      expect(native.opens.at(-1)).toMatchObject({ kind: 'resume', providerSessionId: 'registry-native-session' });
      expect(native.isDisposed()).toBe(false);
      native.complete(JSON.stringify({ summary: 'resumed', deliverables: [] }));
      await wait(fixture, started.runId);
      await vi.waitFor(() => expect(native.isDisposed()).toBe(true));
      expect(await readRun(fixture, started.runId)).toMatchObject({ runId: started.runId, status: 'succeeded' });
      expect(native.inputs).toHaveLength(2);
      expect(JSON.stringify(native.inputs[1])).toContain('Review again.');
      expect((await listExecutionRunMarkers()).filter(marker => marker.status === 'running')).toEqual([]);
    } });
  });

  it('ends an unbounded public attention wait when an ephemeral Run has finished', async () => {
    await withAdmittedSessionRun({ directOwner: true, run: async fixture => {
      const native = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementation(native.open);
      const actions = createExecutionRunRpcActionExecutor({ manager: fixture.bridge!,
        context: { cwd: fixture.directory, sessionId: fixture.session.sessionId }, isExecutionRunsEnabled: () => true,
        policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
      });
      // The registrar names the host's own Account on every call it dispatches.
      const caller = { surface: 'rpc', authority: 'present_user', runtimeAccountId: fixture.requesterWorkAttributionV1.accountId } as const;
      const started = await actions.execute('execution.run.start', {
        sessionId: fixture.session.sessionId, intent: 'agent', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
        instructions: 'Complete without an Ask.', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        permissionMode: 'read_only', modelSelection: null, connectedServices: null,
      }, caller);
      if (!started.ok) throw new Error(JSON.stringify(started));
      const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
      const address = { sessionId: fixture.session.sessionId, runId };
      await native.waitForInputs(1);
      const observed = actions.execute('execution.run.wait', { ...address, condition: 'needs_attention' },
        { ...caller, signal: AbortSignal.timeout(3_000) });
      native.complete('Finished.');
      await expect(observed).resolves
        .toMatchObject({ ok: true, result: { ok: true, status: 'succeeded' } });
      await expect(actions.execute('execution.run.wait', { ...address, condition: 'needs_attention' },
        { ...caller, signal: AbortSignal.timeout(3_000) })).resolves
        .toMatchObject({ ok: true, result: { ok: true, status: 'succeeded' } });
      await expect(actions.execute('execution.run.wait', { ...address, condition: 'needs_attention', timeoutSeconds: 1 }, caller))
        .resolves.toMatchObject({ ok: true, result: { status: 'succeeded', disposition: 'observation_timeout' } });
    } });
  });

  it('preserves the configured ACP definition id through actual subprocess execution and public state', async () => {
    await withAdmittedSessionRun({ runtimePluginIds: ['happier.agent.custom-acp'], acpCatalog(directory) {
      const script = writeAcpTestAgentScript({ dir: directory, fileName: 'registry-acp-agent.mjs', source: `
        let buffer = ''; const send = message => process.stdout.write(JSON.stringify(message) + '\\n');
        process.stdin.on('data', chunk => { buffer += chunk.toString(); let newline;
          while ((newline = buffer.indexOf('\\n')) >= 0) { const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
            if (!line.trim()) continue; const request = JSON.parse(line);
            const ok = result => send({ jsonrpc: '2.0', id: request.id, result });
            if (request.method === 'initialize') ok({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
            else if (request.method === 'session/new') ok({ sessionId: 'configured-provider-session' });
            else if (request.method === 'session/prompt') {
              send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: request.params.sessionId,
                update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text',
                  text: JSON.stringify({ summary: 'Configured ACP completed.', deliverables: [] }) } } } });
              ok({ stopReason: 'end_turn' });
            }
            else if (request.id != null) ok({});
          }
        });` });
      return AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{ id: 'review-bot', name: 'review-bot', title: 'Review Bot',
        launch: { kind: 'command', command: process.execPath, args: [script] }, env: {},
        capabilities: { supportsLoadSession: false, supportsModes: 'unknown', supportsModels: 'unknown', supportsConfigOptions: 'unknown', promptImageSupport: 'no' },
        createdAt: 1, updatedAt: 2 }] });
    }, run: async fixture => {
      const started = await fixture.start({ backendTarget: { kind: 'configuredAcpBackend', backendId: 'review-bot' } });
      await wait(fixture, started.runId);
      const run = await readRun(fixture, started.runId);
      expect(run, JSON.stringify(run.error)).toMatchObject({ status: 'succeeded', backendTarget: { kind: 'configuredAcpBackend', backendId: 'review-bot' } });
      expect(fixture.nativeOpen).not.toHaveBeenCalled();
      await vi.waitFor(async () => {
        const marker = (await listExecutionRunMarkers()).find(marker => marker.runId === started.runId);
        expect(marker).toMatchObject({ status: 'succeeded' });
        // The canonical bounded marker keeps identity, not launch selectors.
        expect(marker?.backendTarget).toEqual({ kind: 'backend', backendId: 'review-bot' });
      });
    } });
  });

  it.each([
    { scenario: 'ends a reopened reviewer process and resumes the saved conversation', shared: false },
    { scenario: 'stops a shared reviewer turn and lets the live lender keep working', shared: true },
  ])('$scenario', async ({ shared }) => {
    const repo = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'stop-continued-review' });
    const tracePath = join(repo.rootPath, '.git', 'review-agent-trace');
    const children = new Set<{ dispose(): Promise<void> }>();
    const records = createInMemoryReviewRecordPortV1();
    const reviewComments = createReviewRunCommentService({ cwd: repo.rootPath,
      scope: { workspace: { machineId: 'fixture-machine', path: repo.rootPath } }, reviewRecords: records,
      execute: async actionId => {
        if (actionId === 'reviews.comments.list') return { items: [] };
        throw new Error('Unexpected review comment operation');
      },
    });
    const trace = async () => (await readFile(tracePath, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '';
      throw error;
    })).trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as {
      pid: number; method: string; sessionId?: string;
    });
    try {
      await writeFile(join(repo.rootPath, repo.trackedPath), 'first round evidence\n');
      const script = writeAcpTestAgentScript({ dir: join(repo.rootPath, '.git'), fileName: 'continued-review-agent.mjs', source: `
        import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
        import { createInterface } from 'node:readline';
        const trace = ${JSON.stringify(tracePath)};
        const saved = trace + '-session';
        const sessionId = process.argv[2] || 'saved-review-session';
        if (process.argv[2]) {
          if (readFileSync(saved, 'utf8') !== sessionId) throw new Error('Saved conversation not found');
        } else writeFileSync(saved, sessionId);
        const record = method => appendFileSync(trace, JSON.stringify({ pid: process.pid, method, sessionId }) + '\\n');
        record(process.argv[2] ? 'resume' : 'create');
        createInterface({ input: process.stdin }).on('line', line => {
          if (line === 'cancel') {
            record('cancel');
            process.stdout.write('cancelled\\n');
            return;
          }
          record('prompt');
          const prompts = readFileSync(trace, 'utf8').split('\\n').filter(row => row.includes('"prompt"')).length;
          if (prompts !== 2) process.stdout.write(JSON.stringify({ summary: 'Reviewed round ' + prompts, findings: [] }) + '\\n');
        });
      ` });
      const agentExecutable = writeExecutableShimSync({ dir: join(repo.rootPath, '.git'),
        fileName: process.platform === 'win32' ? 'fixture-agent.cmd' : 'fixture-agent',
        contents: process.platform === 'win32'
          ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
          : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
      });
      await withAdmittedSessionRun({ directOwner: true, resume: true, sessionDirectory: repo.rootPath,
        nativeFixtureExecutableName: 'fixture-agent',
        runtimePluginIds: ['happier.scm.backend.git'], reviewComments,
        run: async fixture => {
          const bridge = fixture.bridge!;
          const native = createNativeSessionBoundary(() => 'saved-review-session');
          fixture.nativeOpen.mockImplementation(async (request, context) => {
            const exec = context.services.exec;
            const tool = await exec.systemTools.resolve({ toolId: 'fixture-agent', purpose: 'Review process fixture', preferredPath: agentExecutable });
            const child = await exec.spawn({
              executable: tool.executable,
              args: request.kind === 'resume' ? [request.providerSessionId] : [],
            }, { nativeLaunch: context.session.services.nativeLaunch });
            children.add(child);
            const session = await native.open(request);
            let acknowledgeCancel: (() => void) | undefined;
            let output = '';
            const decoder = new TextDecoder();
            const replies = child.onOutput(chunk => {
              if (chunk.stream !== 'stdout') return;
              output += decoder.decode(chunk.data, { stream: true });
              if (output.endsWith('\n')) {
                if (output.trim() === 'cancelled') acknowledgeCancel?.();
                else native.complete(output.trim());
                output = '';
              }
            });
            return { ...session,
              async send(input) {
                const result = await session.send(input);
                await child.write(Buffer.from('review\n'));
                return result;
              },
              async cancel(input) {
                if (!session.cancel) throw new Error('The reviewer cannot cancel a turn');
                const cancelled = new Promise<void>(resolve => { acknowledgeCancel = resolve; });
                await child.write(Buffer.from('cancel\n'));
                await cancelled;
                acknowledgeCancel = undefined;
                return await session.cancel(input);
              },
              async dispose() {
                replies.dispose();
                await child.dispose();
                await session.dispose();
              },
            };
          });
          const comparison = await runWithScmAccountScope(fixture.requesterWorkAttributionV1.accountId, () => captureScmComparison({
            cwd: repo.rootPath, sessionId: fixture.session.sessionId, source: { kind: 'workingTree' },
          }));
          const { reviewRound } = await records.start({ reviewId: 'continued-review', title: 'Review', subjectKind: 'comparison',
            sourceKind: 'direct', reviewerIds: ['reviewer-1'], comparisonId: comparison.comparison.id, startedAt: 1 });
          const first = await fixture.start({ intent: 'review', cwd: repo.rootPath, retentionPolicy: 'resumable',
            ...(shared ? { runClass: 'long_lived', ioMode: 'request_response', initialInput: { kind: 'deferred_session_pending' } } as const
              : { runClass: 'bounded', ioMode: 'streaming' } as const),
            requesterWorkAttributionV1: fixture.requesterWorkAttributionV1,
            intentInput: ReviewStartInputSchema.parse({ sessionId: fixture.session.sessionId, cwd: repo.rootPath,
              scope: 'changes', changeType: 'uncommitted', reviewers: [{ kind: 'engine', engineId: 'fixture' }],
              instructions: 'Review the changes.', reviewRound, reviewReviewerId: 'reviewer-1',
              comparisonId: comparison.comparison.id }) });
          const prompts = async () => (await trace()).filter(row => row.method === 'prompt');
          const startRound = async (previousRunId: string) => {
            const result = await bridge.applyAction(previousRunId, { actionId: REVIEW_NEW_ROUND_ACTION_ID_V1, input: {} });
            expect(result).toMatchObject({ ok: true, result: { runId: expect.any(String) } });
            return ExecutionRunStartResponseSchema.parse(result.ok && result.result).runId;
          };

          if (shared) {
            const idle = async () => vi.waitFor(async () => expect(await readRun(fixture, first.runId))
              .toMatchObject({ status: 'running', turnInFlight: false }));
            await vi.waitFor(async () => expect([native.opens.length, (await readRun(fixture, first.runId)).error])
              .toEqual([1, undefined]));
            await idle();
            await expect(send(fixture, first.runId, 'Review the first change.')).resolves.toMatchObject({ ok: true });
            await native.waitForInputs(1);
            await idle();
          } else {
            await wait(fixture, first.runId);
            const firstResult = await readRun(fixture, first.runId);
            expect(firstResult, JSON.stringify({ firstResult, trace: await trace() })).toMatchObject({ status: 'succeeded' });
          }
          const [originalPrompt] = await prompts();
          expect(originalPrompt).toMatchObject({ sessionId: 'saved-review-session' });
          const originalResult = await readRun(fixture, first.runId);
          if (!shared) expect(() => process.kill(originalPrompt.pid, 0)).toThrow(/ESRCH/);
          await writeFile(join(repo.rootPath, repo.trackedPath), 'second round evidence\n');
          const second = await startRound(first.runId);
          await vi.waitFor(async () => expect(await prompts()).toHaveLength(2));
          const [, activePrompt] = await prompts();
          if (shared) expect(activePrompt.pid).toBe(originalPrompt.pid);
          else {
            expect(activePrompt.pid).not.toBe(originalPrompt.pid);
            expect(await trace()).toContainEqual({ pid: activePrompt.pid, method: 'resume', sessionId: 'saved-review-session' });
          }
          expect(await bridge.stop(second, bridge.get(second) ?? undefined, { stoppedByPerson: true }))
            .toMatchObject({ ok: true, status: 'cancelled' });
          if (shared) {
            expect(await trace()).toContainEqual({ pid: activePrompt.pid, method: 'cancel', sessionId: 'saved-review-session' });
            expect(() => process.kill(activePrompt.pid, 0)).not.toThrow();
            expect(bridge.get(first.runId)).toMatchObject({ status: 'running' });
          } else {
            expect(() => process.kill(activePrompt.pid, 0), 'Stop returned while the continued reviewer was alive').toThrow(/ESRCH/);
            await vi.waitFor(async () => {
              expect((await readRetainedExecutionRunRecord(first.runId))?.state)
                .toMatchObject({ status: 'succeeded', finishedAtMs: originalResult.finishedAtMs, summary: 'Reviewed round 1',
                  resumeHandle: { providerSessionId: 'saved-review-session' } });
              expect((await listExecutionRunMarkers()).find(marker => marker.runId === first.runId))
                .toMatchObject({ status: 'succeeded', finishedAtMs: originalResult.finishedAtMs });
            });
          }
          expect(await readRun(fixture, second)).toMatchObject({ status: 'cancelled' });

          await writeFile(join(repo.rootPath, repo.trackedPath), 'third round evidence\n');
          if (shared) {
            await expect(send(fixture, first.runId, 'Review the next change.')).resolves.toMatchObject({ ok: true });
            await vi.waitFor(async () => expect((await prompts())[2]).toMatchObject({ pid: activePrompt.pid }));
            await vi.waitFor(async () => expect(await readRun(fixture, first.runId))
              .toMatchObject({ status: 'running', turnInFlight: false }));
            return;
          }
          const third = await startRound(second);
          await wait(fixture, third);
          const thirdResult = bridge.get(third);
          expect(thirdResult, JSON.stringify({ status: thirdResult?.status, error: thirdResult?.error,
            summary: thirdResult?.summary, trace: await trace(), inputs: native.inputs.map(input => input.delivery),
          })).toMatchObject({ status: 'succeeded', structuredMeta: { payload: { summary: 'Reviewed round 3' } } });
          const [, , resumedPrompt] = await prompts();
          expect(resumedPrompt.pid).not.toBe(activePrompt.pid);
          expect(await trace()).toContainEqual({ pid: resumedPrompt.pid, method: 'resume', sessionId: 'saved-review-session' });
        } });
    } finally {
      await Promise.all([...children].map(child => child.dispose()));
      await rm(repo.rootPath, { recursive: true, force: true });
    }
  });

  it('projects native SDK startup rejection as terminal failure without a usable controller', async () => {
    await withAdmittedSessionRun({ run: async fixture => {
      fixture.nativeOpen.mockRejectedValue(new Error('startup probe failed'));
      const started = await fixture.start();
      await wait(fixture, started.runId);
      const run = await readRun(fixture, started.runId);
      expect(run).toMatchObject({ status: 'failed', lifecycle: { v: 1, state: 'unavailable' },
        error: expect.objectContaining({ message: 'startup probe failed' }) });
      expect(run.interaction).toBeUndefined();
      expect(fixture.nativeOpen).toHaveBeenCalledTimes(1);
      await vi.waitFor(async () => expect((await listExecutionRunMarkers()).find(marker => marker.runId === started.runId))
        .toMatchObject({ status: 'failed' }));
    } });
  });
});
