import { expect, it, vi } from 'vitest';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol';
import { SIDE_QUESTION_PROMOTE_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { SIDE_QUESTION_TRANSCRIPT_META_KEY } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { SessionTranscriptObservationInputSchema } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { resolveSocketRpcSameAccountSessionAuthorizationV1 } from '@happier-dev/protocol/rpc/socketSessionAuthorization';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { buildActionExecutorContextForRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import { captureProcessBirthWitness } from '@/daemon/processIdentity';
import { registerExecutionRunActionRpcHandlers } from '@/rpc/handlers/executionRuns/actionRpcRegistration';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { enableLocalSessionRpcCalls, registerLocalSessionRpcTarget } from '@/session/transport/rpc/localSessionRpcChannel';
import * as processCustody from '@/subprocess/supervision/processCustody';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';
import { withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';

type SessionTranscriptObservationInput = ReturnType<typeof SessionTranscriptObservationInputSchema.parse>;

it.each(['ui', 'mcp'] as const)('lets the person who asked stop a running side question from %s, and no other member', async surface => {
  await withAdmittedSessionRun({ directOwner: true, resume: true, run: async fixture => {
    const bridge = fixture.bridge!;
    const native = createNativeSessionBoundary();
    fixture.nativeOpen.mockImplementation(native.open);
    const sessionId = fixture.session.sessionId;
    const requester = fixture.requesterWorkAttributionV1;
    const run = await fixture.start({
      intent: 'side_question', instructions: 'Why?', retentionPolicy: 'resumable', ioMode: 'streaming',
      requesterWorkAttributionV1: requester, launchOrigin: { kind: 'session', sessionId },
    });
    await Promise.race([native.waitForInputs(1), bridge.waitForTerminal(run.runId)]);
    expect(native.inputs).toHaveLength(1);
    const executor = createExecutionRunRpcActionExecutor({
      manager: bridge, policy: resolveExecutionRunPolicy(), isExecutionRunsEnabled: () => true,
      context: { sessionId, cwd: fixture.directory, serverId: requester.serverId,
        runtimeAccountId: fixture.requesterWorkAttributionV1.accountId },
    });
    const input = { sessionId, runId: run.runId, sideQuestion: true };
    const target = { kind: 'machine', machineId: requester.machineId } as const;
    const stop = (accountId: string, surface: 'ui' | 'mcp') => {
      const envelope = { v: 1, requestId: 'stop-request', target, input } as const;
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-home-proof', binding: {
        accountId, custodianAccountId: fixture.requesterWorkAttributionV1.accountId,
        authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
        actionId: 'execution.run.stop', serverIdentityId: requester.serverId, machineId: requester.machineId,
        installationId: requester.installationId, target, requestId: envelope.requestId,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      } });
      return executor.execute('execution.run.stop', input, {
        surface, authority: 'present_user', callerInputAuthorization: authorization,
        externalActionExecutionAuthorization: authorization, externalActionContinuation: true,
        rpcSessionAuthorization: { kind: 'session.write', sessionId },
      });
    };
    expect(await stop('other-member', 'ui')).toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });
    expect(await stop('other-member', 'mcp')).toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });
    expect(bridge.getPublic(run.runId)).toMatchObject({ status: 'running' });
    expect(await stop(requester.accountId, surface)).toMatchObject({ ok: true });
    await bridge.waitForTerminal(run.runId);
    expect(bridge.getPublic(run.runId)).toMatchObject({ status: 'cancelled' });
    expect(await stop(requester.accountId, 'ui')).toMatchObject({ ok: true,
      result: { ok: true, status: 'cancelled', outcome: 'already_finished' } });
  } });
});

it.each(['running', 'succeeded'] as const)('reports the asker’s %s Side Question stop through the generic Session RPC', async status => {
  await withAdmittedSessionRun({ directOwner: true, resume: true, run: async fixture => {
    const bridge = fixture.bridge!;
    const native = createNativeSessionBoundary();
    fixture.nativeOpen.mockImplementation(native.open);
    const { sessionId } = fixture.session;
    const requester = fixture.requesterWorkAttributionV1;
    const { runId } = await fixture.start({
      intent: 'side_question', instructions: 'Why?', retentionPolicy: 'resumable', ioMode: 'streaming',
      requesterWorkAttributionV1: requester, launchOrigin: { kind: 'session', sessionId },
    });
    await Promise.race([native.waitForInputs(1), bridge.waitForTerminal(runId)]);
    expect(native.inputs).toHaveLength(1);
    if (status === 'succeeded') {
      native.complete('Here is why.');
      await bridge.waitForTerminal(runId);
    }
    expect(bridge.getPublic(runId)?.status).toBe(status);
    const executor = createExecutionRunRpcActionExecutor({
      manager: bridge, policy: resolveExecutionRunPolicy(), isExecutionRunsEnabled: () => true,
      context: { sessionId, cwd: fixture.directory, serverId: requester.serverId, runtimeAccountId: requester.accountId },
    });
    const input = { sessionId, runId };
    const caller = buildActionExecutorContextForRpc({ defaultSessionId: sessionId, serverId: requester.serverId,
      callerAuthority: 'present_user',
      rpcSessionAuthorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' } });
    const stopped = await executor.execute('execution.run.stop', input, caller);
    expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true, result: status === 'succeeded'
      ? { ok: true, status, outcome: 'already_finished' } : { ok: true } });
    await bridge.waitForTerminal(runId);
    expect(bridge.getPublic(runId)?.status).toBe(status === 'succeeded' ? status : 'cancelled');
  } });
});

it.each(['account', 'terminal'] as const)('lets only the signed %s asker cancel their Side Question answer', async authentication => {
  await withAdmittedSessionRun({ directOwner: true, resume: true, run: async fixture => {
    const bridge = fixture.bridge!;
    const native = createNativeSessionBoundary();
    fixture.nativeOpen.mockImplementation(native.open);
    const { sessionId } = fixture.session;
    const requester = fixture.requesterWorkAttributionV1;
    const ownerAccountId = 'session-owner';
    const { runId } = await fixture.start({
      intent: 'side_question', instructions: 'Why?', localInputId: 'side-question-input', retentionPolicy: 'resumable', ioMode: 'streaming',
      requesterWorkAttributionV1: requester, launchOrigin: { kind: 'session', sessionId },
    });
    await Promise.race([native.waitForInputs(1), bridge.waitForTerminal(runId)]);
    expect(native.inputs).toHaveLength(1);
    const inputTurns = bridge.getPublic(runId)?.inputTurns;
    expect(inputTurns?.current?.state).toBe('active');
    const input = { sessionId, runId, occurrenceId: inputTurns!.occurrenceId, turnId: inputTurns!.current!.turnId };
    const target = { kind: 'machine', machineId: requester.machineId } as const;
    const executor = createExecutionRunRpcActionExecutor({
      manager: bridge, policy: resolveExecutionRunPolicy(), isExecutionRunsEnabled: () => true,
      context: { sessionId, cwd: fixture.directory, serverId: requester.serverId, runtimeAccountId: ownerAccountId },
    });
    const cancel = (accountId: string, signed = true) => {
      const envelope = { v: 1, requestId: 'cancel-response', target, input } as const;
      // Enter at the Home-authenticated receiver context; Home's signature and grant are tested by the socket relay suite.
      const callerInputAuthorization = signed ? ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-home-proof', binding: {
        accountId, custodianAccountId: ownerAccountId, authentication: { kind: authentication, tokenEpoch: 1 }, accountEncryptionMode: 'plain',
        actionId: 'execution.run.cancel_turn', serverIdentityId: requester.serverId, machineId: requester.machineId,
        installationId: requester.installationId, target, requestId: envelope.requestId,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      } }) : undefined;
      return executor.execute('execution.run.cancel_turn', input, buildActionExecutorContextForRpc({
        defaultSessionId: sessionId, serverId: requester.serverId, callerInputAuthorization,
        callerAuthority: signed && authentication === 'terminal' ? 'account_automation' : 'present_user',
        rpcSessionAuthorization: { kind: 'session.write', sessionId, ...(accountId === ownerAccountId ? { authority: 'sessionOwner' } : {}) },
      }));
    };
    expect(await cancel('other-member')).toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });
    expect(await cancel(ownerAccountId)).toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });
    expect(await cancel(ownerAccountId, false)).toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });
    expect(bridge.getPublic(runId)?.inputTurns?.current?.turnId).toBe(input.turnId);
    expect(await cancel(requester.accountId)).toMatchObject({ ok: true,
      result: { status: 'requested', runId, occurrenceId: input.occurrenceId, turnId: input.turnId } });
    await vi.waitFor(() => expect(bridge.getPublic(runId)?.inputTurns?.last).toMatchObject({ state: 'cancelled', turnId: input.turnId }));
  } });
});

it.each(['execution.run.cancel_turn', 'execution.run.stop'] as const)('refuses a shared editor asking the Agent to call %s on the owner’s Side Question', async actionId => {
  await withAdmittedSessionRun({ directOwner: true, resume: true, parentRuntime: true, parentActive: true, run: async fixture => {
    const bridge = fixture.bridge!;
    const native = createNativeSessionBoundary();
    fixture.nativeOpen.mockImplementation(native.open);
    const { sessionId } = fixture.session;
    const owner = fixture.requesterWorkAttributionV1;
    const { runId } = await fixture.start({
      intent: 'side_question', instructions: 'Why?', localInputId: 'side-question-input', retentionPolicy: 'resumable', ioMode: 'streaming',
      requesterWorkAttributionV1: owner, launchOrigin: { kind: 'session', sessionId },
    });
    await Promise.race([native.waitForInputs(1), bridge.waitForTerminal(runId)]);
    expect(native.inputs).toHaveLength(1);
    const turns = bridge.getPublic(runId)?.inputTurns;
    expect(turns?.current?.state).toBe('active');
    const runInput = { sessionId, runId };
    const cancelInput = { ...runInput, occurrenceId: turns!.occurrenceId, turnId: turns!.current!.turnId };
    const context = { sessionId, cwd: fixture.directory, runtimeAccountId: owner.accountId,
      serverId: owner.serverId, machineId: owner.machineId };
    const rpc = new RpcHandlerManager({ scopePrefix: sessionId, scopeKind: 'session', localMachineId: owner.machineId, encryptionMode: 'plain' });
    registerExecutionRunActionRpcHandlers(rpc, { defaultSessionId: sessionId, ...context,
      executor: createExecutionRunRpcActionExecutor({ manager: bridge, context,
        policy: resolveExecutionRunPolicy({}), isExecutionRunsEnabled: () => true }) });
    vi.spyOn(processCustody, 'resolveProcessCustodyPeerIdentityExecutable').mockReturnValue('fixture-peer-identity');
    vi.spyOn(processCustody, 'observeLocalIpcPeerIdentity').mockResolvedValue({ pid: process.pid, uid: process.getuid?.() ?? null });
    const birth = await captureProcessBirthWitness(process.pid);
    enableLocalSessionRpcCalls();
    const retire = await registerLocalSessionRpcTarget({ sessionId, credentialToken: fixture.credentials.token,
      handleRequest: (request, localActionContext) => rpc.handleRequest(request, undefined, 'local_session_channel', localActionContext),
      cancelRequest: requestId => rpc.cancelTransportRequest(requestId), readTrustedCaller: async () => birth });
    try {
      const agent = createCliActionExecutor({ sessionId, mode: 'plain', ctx: null, token: fixture.credentials.token,
        credentials: fixture.credentials, serverId: owner.serverId, serverHttpBaseUrl: fixture.serverHttpBaseUrl,
        getCurrentSessionMetadata: () => fixture.session.getMetadataSnapshot(),
        actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1,
          approvalWaivedSurfaces: { [actionId]: ['agent'] },
        }) },
      });
      const refused = await agent.execute(actionId, actionId === 'execution.run.cancel_turn' ? cancelInput : runInput, {
        surface: 'agent', authority: 'account_automation', defaultSessionId: sessionId,
        actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
        actionRequestAttributionV1: { requestRef: 'shared-editor-turn', requester: { serverId: owner.serverId, accountId: 'shared-editor' },
          persona: { serverId: owner.serverId, sessionId }, origin: null },
      });
      expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });
      expect(bridge.getPublic(runId)).toMatchObject({ status: 'running', inputTurns: { current: { state: 'active', turnId: cancelInput.turnId } } });

      const method = SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1;
      const olderApp = await rpc.handleRequest({ method: `${sessionId}:${method}`, params: cancelInput,
        authorization: resolveSocketRpcSameAccountSessionAuthorizationV1(method, sessionId)!,
        callerAuthority: 'present_user' }, undefined, 'local_session_channel');
      expect(olderApp).toMatchObject({ status: 'requested', runId, occurrenceId: cancelInput.occurrenceId, turnId: cancelInput.turnId });
      await vi.waitFor(() => expect(bridge.getPublic(runId)?.inputTurns?.last).toMatchObject({ state: 'cancelled', turnId: cancelInput.turnId }));
    } finally { await retire(); }
  } });
});

it.each(['running', 'settled'] as const)('promotes a %s side question once and continues on the same Run', async phase => {
  const observations: SessionTranscriptObservationInput[] = [];
  await withAdmittedSessionRun({ directOwner: true, resume: true,
    observeTranscriptObservation: observation => observations.push(SessionTranscriptObservationInputSchema.parse(observation)),
    run: async fixture => {
      const bridge = fixture.bridge!;
      const native = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementation(native.open);
      const requester = fixture.requesterWorkAttributionV1;
      const sessionId = fixture.session.sessionId;
      const started = await fixture.start({
        intent: 'side_question', instructions: 'Why?', retentionPolicy: 'resumable', ioMode: 'streaming',
        requesterWorkAttributionV1: requester, launchOrigin: { kind: 'session', sessionId },
      });
      await Promise.race([native.waitForInputs(1), bridge.waitForTerminal(started.runId)]);
      expect(native.inputs).toHaveLength(1);
      const finish = async () => {
        native.complete('Here is why.');
        await bridge.waitForTerminal(started.runId);
        await vi.waitFor(() => expect(native.isDisposed()).toBe(true));
      };
      if (phase === 'settled') await finish();
      const executor = createExecutionRunRpcActionExecutor({
        manager: bridge, policy: resolveExecutionRunPolicy(), isExecutionRunsEnabled: () => true, context: { sessionId, cwd: fixture.directory, serverId: requester.serverId },
      });
      const promotionInput = { sessionId, runId: started.runId, actionId: SIDE_QUESTION_PROMOTE_ACTION_ID };
      const promote = (context: NonNullable<Parameters<typeof executor.execute>[2]>) =>
        executor.execute('execution.run.action', promotionInput, context);
      const person = { surface: 'ui', authority: 'present_user', requesterWorkAttributionV1: requester } as const;
      const target = { kind: 'machine', machineId: requester.machineId } as const;
      const envelope = { v: 1, requestId: 'promote-request', target, input: promotionInput } as const;
      // The composed test enters after the transport has verified Home's credential.
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-home-proof', binding: {
        accountId: requester.accountId, custodianAccountId: fixture.requesterWorkAttributionV1.accountId,
        authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
        actionId: 'execution.run.action', serverIdentityId: requester.serverId, machineId: requester.machineId,
        installationId: requester.installationId, target, requestId: envelope.requestId,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      } });
      const relayedPerson = { surface: person.surface, authority: person.authority,
        callerInputAuthorization: authorization, externalActionExecutionAuthorization: authorization, externalActionContinuation: true as const,
        rpcSessionAuthorization: { kind: 'session.write' as const, sessionId },
      };
      expect(await promote({ ...person, requesterWorkAttributionV1: { ...requester, accountId: 'other-member' } }))
        .toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });
      expect(await promote({ ...person, surface: 'agent', actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } }))
        .toMatchObject({ ok: false, errorCode: 'causal_permission_authority_invalid' });
      expect(await promote({ ...person, surface: 'mcp' }))
        .toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });
      const mainRows = () => observations.filter(row => row.sidechainId == null);
      const send = (context: Parameters<typeof executor.execute>[2] = {}) => executor.execute('execution.run.send', {
        sessionId, runId: started.runId, message: 'Elaborate', localInputId: 'side-question-follow-up', resume: true,
      }, { ...person, defaultSessionId: sessionId, ...context });
      expect(await send()).toMatchObject({ ok: false, errorCode: 'execution_run_invalid_action_input' });
      expect(mainRows()).toHaveLength(0);
      const promoted = await promote(phase === 'running' ? relayedPerson : person);
      expect(promoted, JSON.stringify(promoted)).toMatchObject({ ok: true, result: { ok: true, result: { runId: started.runId, promoted: true } } });
      expect(await promote(person)).toMatchObject({ ok: true });
      expect(bridge.getPublic(started.runId)).toMatchObject({ promoted: true });
      if (phase === 'settled') {
        // Promotion keeps the asker restriction even though the Run appears in the shared transcript.
        const cancelInput = { sessionId, runId: started.runId, occurrenceId: 'previous-occurrence', turnId: 'previous-turn' };
        const editor = buildActionExecutorContextForRpc({ defaultSessionId: sessionId, serverId: requester.serverId,
          rpcSessionAuthorization: { kind: 'session.write', sessionId } });
        expect(await executor.execute('execution.run.cancel_turn', cancelInput, editor))
          .toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });
        const cancelAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
          ...authorization,
          binding: { ...authorization.binding, actionId: 'execution.run.cancel_turn',
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ ...envelope, input: cancelInput }) },
        });
        expect(await executor.execute('execution.run.cancel_turn', cancelInput, {
          ...relayedPerson, callerInputAuthorization: cancelAuthorization,
          externalActionExecutionAuthorization: cancelAuthorization,
        })).toMatchObject({ ok: false, errorCode: 'execution_run_not_current' });
      }
      expect(fixture.readHomeBoundary().filter(row => /^GET .*\/messages /.test(row.operation))).toEqual([]);
      if (phase === 'running') {
        expect(mainRows()).toHaveLength(1);
        await finish();
      }
      const rows = mainRows();
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map(row => row.localId)).size).toBe(2);
      const stored = (row: SessionTranscriptObservationInput) => SessionStoredMessageContentSchema.parse(row.content);
      expect(rows.map(stored)).toMatchObject([
        { t: 'plain', v: { content: { data: { type: 'tool-call', name: 'SubAgentRun',
          callId: started.callId, id: started.callId } } } },
        { t: 'plain', v: { content: { data: { type: 'tool-result',
          callId: started.callId, id: started.callId } } } },
      ]);
      expect(observations.filter(row => row.sidechainId === started.sidechainId).map(stored))
        .toContainEqual(expect.objectContaining({ t: 'plain', v: expect.objectContaining({
          meta: expect.objectContaining({ [SIDE_QUESTION_TRANSCRIPT_META_KEY]: {
            runId: started.runId, askerAccountId: requester.accountId, startedAtMs: expect.any(Number), question: 'Why?',
          } }),
        }) }));
      const contributor = { requestRef: 'contributor-turn', requester: { serverId: requester.serverId, accountId: 'contributor' },
        persona: { serverId: requester.serverId, sessionId }, origin: null };
      const followUp = send({ actionRequestAttributionV1: contributor });
      await Promise.race([
        native.waitForInputs(2),
        followUp.then(result => { throw new Error(`Input settled before reaching the provider: ${JSON.stringify(result)}`); }),
      ]);
      expect(native.opens[1]).toMatchObject({ kind: 'resume', providerSessionId: 'registry-native-session' });
      native.complete('More detail.');
      expect(await followUp).toMatchObject({ ok: true });
      await bridge.waitForTerminal(started.runId);
      expect(bridge.getPublic(started.runId)).toMatchObject({ runId: started.runId, promoted: true, status: 'succeeded' });
      expect((await readRetainedExecutionRunRecord(started.runId))?.state?.launch?.actionRequestAttributionV1).toEqual(contributor);
    },
  });
});
