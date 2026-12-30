import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { ExecutionRunStartRequestSchema, ExecutionRunStartResponseSchema, type ExecutionRunPublicState, type SessionMessageV1 } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { retainVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';
import { withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';

it('keeps side-question replay hydration out of Execution Run bridge startup', async () => {
  const repo = resolve(import.meta.dirname, '../../../../../../..');
  const script = `
    import { registerHooks } from 'node:module';
    const loaded = [];
    registerHooks({ load(url, context, next) {
      if (url.endsWith('/session/replay/resolveReplaySeedDraft.ts')) loaded.push(url);
      return next(url, context);
    } });
    const { ExecutionRunHostBridge } = await import(
      './apps/cli/src/agent/runtime/bridges/executionRun/ExecutionRunHostBridge.ts'
    );
    console.log(JSON.stringify({ bridge: typeof ExecutionRunHostBridge, loaded }));
  `;
  const { stdout } = await promisify(execFile)(process.execPath, [
    '--conditions=happier-source', '--import', resolve(repo, 'packages/cli-common/registerSourceRuntime.mjs'),
    '--input-type=module', '-e', script,
  ], { cwd: repo, env: { ...process.env, TSX_TSCONFIG_PATH: resolve(repo, 'apps/cli/tsconfig.json') } });
  expect(JSON.parse(stdout.trim())).toEqual({ bridge: 'function', loaded: [] });
}, 120_000);

it('answers a side question on the bounded path and resumes the same provider conversation with explicit input', async () => {
  const observations: unknown[] = [];
  const liveTranscript: unknown[] = [];
  const runStates: ExecutionRunPublicState[] = [];
  await withAdmittedSessionRun({ resume: true, directOwner: true,
      observePublicRunState: state => runStates.push(state),
      observeLiveTranscript: body => liveTranscript.push(body),
      observeTranscriptObservation: payload => observations.push(payload), run: async fixture => {
    const native = createNativeSessionBoundary();
    fixture.nativeOpen.mockImplementation(native.open);
    const { intent, instructions } = ExecutionRunStartRequestSchema.parse({
      intent: 'side_question',
      backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
      instructions: 'What is the current task?',
      permissionMode: 'read_only',
      runClass: 'bounded',
      ioMode: 'streaming',
      retentionPolicy: 'resumable',
      replay: { kind: 'side_question.v1', strategy: 'recent_messages', maxSeedChars: 12000, transcriptAccess: false },
    });
    const started = await fixture.start({ intent, instructions, retentionPolicy: 'resumable', ioMode: 'streaming',
      launchOrigin: { kind: 'session', sessionId: fixture.session.sessionId } });
    const bridge = fixture.bridge!;
    await Promise.race([native.waitForInputs(1), bridge.waitForTerminal(started.runId)]);
    expect(native.inputs, JSON.stringify(bridge.getPublic(started.runId).error)).toHaveLength(1);
    expect(JSON.stringify(native.inputs[0])).toContain('What is the current task?');
    await vi.waitFor(() => expect(runStates.at(-1)).toMatchObject({ turnInFlight: true }));
    const streamPublicationsBefore = runStates.length;
    for (const text of ['One ', 'two ', 'three.']) native.emit({ kind: 'message-delta', text });
    await vi.waitFor(() => expect(JSON.stringify(liveTranscript)).toContain('One two three.'));
    expect(runStates.slice(streamPublicationsBefore)).toEqual([]);

    const factPublicationsBefore = runStates.length;
    native.emit({ kind: 'tool-call', path: '/fixture-context' });
    await vi.waitFor(() => expect(JSON.stringify(observations)).toContain('/fixture-context'));
    expect(runStates.slice(factPublicationsBefore)).toEqual([]);
    native.complete('The current task is to answer this question.');
    await bridge.waitForTerminal(started.runId);
    await vi.waitFor(() => expect(native.isDisposed()).toBe(true));
    expect(observations).toContainEqual(expect.objectContaining({ sidechainId: started.sidechainId }));
    expect(observations).toEqual(observations.filter(row =>
      typeof row === 'object' && row !== null && 'sidechainId' in row && row.sidechainId === started.sidechainId));
    expect(bridge.getPublic(started.runId)).toMatchObject({
      status: 'succeeded', lifecycle: { state: 'recoverable_with_input' },
    });
    expect(await bridge.ensure(started.runId, { resume: true })).toMatchObject({
      ok: false, errorCode: 'execution_run_input_required',
    });
    const followUp = bridge.send(started.runId, { message: 'Could you elaborate?', localInputId: 'side-question-follow-up', resume: true });
    await vi.waitFor(() => expect(native.inputs).toHaveLength(2));
    expect(native.opens[1]).toMatchObject({ kind: 'resume', providerSessionId: 'registry-native-session' });
    native.complete('Yes.');
    expect(await followUp).toMatchObject({ ok: true });
    await bridge.waitForTerminal(started.runId);
    expect(bridge.getPublic(started.runId)).toMatchObject({ runId: started.runId, status: 'succeeded' });
  } });
});

it.each([
  { rowCount: 3_000, assistantOnlyWindow: false, summarize: false },
  { rowCount: 3_000, assistantOnlyWindow: true, summarize: false },
  { rowCount: 0, assistantOnlyWindow: false, summarize: false },
  { rowCount: 2, assistantOnlyWindow: false, summarize: true },
])('carries the asking Account through Start dispatch to Replay ($rowCount rows, summary $summarize)', async ({ rowCount, assistantOnlyWindow, summarize }) => {
  vi.stubEnv('EXAMPLE_HOST_VALUE', 'dummy-value');
  const question = 'What should I know?';
  const rows = Array.from({ length: rowCount }, (_, index): SessionMessageV1 => {
    const seq = rowCount - index;
    return { id: `source-${seq}`, seq, createdAt: seq, sidechainId: null,
      content: { t: 'plain', v: assistantOnlyWindow && seq > 1
        ? { role: 'agent', content: { type: 'text', text: `Source row ${seq} ${'context '.repeat(24)}` } }
        : { role: 'user', content: { type: 'text', text: `Source row ${seq} ${'context '.repeat(24)}` } } } };
  });
  const reads: Array<{ path: string; authorization: string | undefined; rows?: number }> = [];
  const observations: unknown[] = [];
  const parentTurnMutations: unknown[] = [];
  const sessionSignIn = { v: 2 as const, bindingsByServiceId: {
    'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'profile' as const, profileId: 'side-question-session-sign-in' },
  } };
  await withAdmittedSessionRun({ directOwner: true, resume: true, fork: true,
    parentModel: { modelId: 'applied-session-model' }, parentConnectedServices: sessionSignIn, agentNativeHome: true,
    connectedAccounts: request => ({ FIXTURE_SIGN_IN: JSON.stringify(request.connectedServices) }),
    ...(summarize ? { accountSettings: { sessionReplaySummaryRunnerV1: {
      v: 1, modelSelection: { agentTargetKey: 'agent:test.c42.attribution/agent', providerConnectionId: null, modelId: 'summary-model' },
      permissionMode: 'read_only',
    } } } : {}),
    ...(rowCount ? { busyParentTurn: { id: 'busy-main-turn', observeMutation: mutation => parentTurnMutations.push(mutation) } } : {}),
    replayTranscript: { guestToken: 'unused', rows, observeRead: (path, authorization, rows) => reads.push({ path, authorization, rows }) },
    observeTranscriptObservation: payload => observations.push(payload),
    run: async fixture => {
      const attribution = fixture.requesterWorkAttributionV1;
      const { accountId } = attribution;
      const { credentials } = fixture;
      const sessionId = fixture.session.sessionId;
      const target = { kind: 'machine', machineId: attribution.machineId } as const;
      const input = { sessionId, intent: 'side_question', instructions: question, retentionPolicy: 'resumable',
        runClass: 'bounded', ioMode: 'streaming', permissionMode: 'no_tools',
        replay: { kind: 'side_question.v1', strategy: summarize ? 'summary_plus_recent' : 'recent_messages', maxSeedChars: 4000, transcriptAccess: true } };
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-side-question', binding: {
        accountId, custodianAccountId: attribution.accountId, admittedMachineRole: 'use',
        authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
        serverIdentityId: 'fixture-home', machineId: attribution.machineId, installationId: attribution.installationId,
        actionId: 'execution.run.start', requestId: 'side-question',
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId: 'side-question', target, input }),
        target,
      } });
      const custody = await admitRequesterAccountActionContext({ authorization, credentials,
        serverId: attribution.serverId, serverIdentityId: 'fixture-home', serverHttpBaseUrl: fixture.serverHttpBaseUrl,
        isCurrent: async () => true });
      if (!custody) throw new Error('Guest requester custody was refused');
      try {
        const native = createNativeSessionBoundary();
        fixture.nativeOpen.mockImplementation(native.open);
        const pendingBefore = fixture.session.getPendingQueueState();
        const bridge = fixture.bridge!;
        const executor = createExecutionRunRpcActionExecutor({
          manager: bridge, policy: resolveExecutionRunPolicy(), isExecutionRunsEnabled: () => true,
          context: { sessionId, cwd: fixture.directory, machineId: attribution.machineId, serverId: attribution.serverId, runtimeAccountId: attribution.accountId,
            readHomeServerIdentityId: () => 'fixture-home' },
        });
        // The Session transport retains the signed requester it verified.
        const signed = retainVerifiedExternalActionRequester({ authorization: custody.authorization, isCurrent: custody.isCurrent });
        const start = executor.execute('execution.run.start', input, {
          surface: 'ui', authority: 'present_user', callerInputAuthorization: signed,
          externalActionExecutionAuthorization: signed, externalActionContinuation: true,
          rpcSessionAuthorization: { kind: 'session.write', sessionId, authority: 'sessionOwner' },
        });
        if (summarize) {
          await Promise.race([native.waitForInputs(1), start.then(async result => {
            if (!result.ok) throw new Error(JSON.stringify(result));
            await bridge.waitForTerminal(ExecutionRunStartResponseSchema.parse(result.result).runId);
          })]);
          expect(JSON.stringify(native.inputs[0] ?? null)).toContain('Generate a concise');
          expect(native.opens[0]?.configuration?.model.value).toBe('summary-model');
          native.complete('One summary from the selected runner.');
        }
        const result = await start;
        if (!result.ok) throw new Error(JSON.stringify(result));
        const started = ExecutionRunStartResponseSchema.parse(result.result);
        const expectedInputCount = summarize ? 2 : 1;
        await Promise.race([native.waitForInputs(expectedInputCount), bridge.waitForTerminal(started.runId)]);
        expect(native.inputs, JSON.stringify(bridge.getPublic(started.runId).error)).toHaveLength(expectedInputCount);
        expect(bridge.get(started.runId)?.admittedAccountId).toBe(accountId);
        expect(native.opens.at(-1)).toMatchObject({ configuration: { model: { value: 'applied-session-model' } },
          launchEnvironment: { values: { FIXTURE_SIGN_IN: JSON.stringify(sessionSignIn) } } });
        // The summary Run is a child of the same question.
        expect(fixture.nativeOpen.mock.calls.map(([opened]) => Object.hasOwn(opened.launchEnvironment!.values, 'EXAMPLE_HOST_VALUE')))
          .toEqual(Array.from({ length: expectedInputCount }, () => true));
        const prompt = JSON.stringify(native.inputs.at(-1));
        expect(prompt).toContain(question);
        if (summarize) expect(prompt).toContain('One summary from the selected runner.');
        expect(prompt).not.toContain('session_transcript_get');
        const pageReads = reads.filter(read => read.rows !== undefined);
        expect(pageReads, JSON.stringify(pageReads.map(({ path, rows }) => ({ path, rows })))).toHaveLength(1);
        expect(reads.filter(read => read.path.split('?')[0] === '/v2/sessions/admitted-session')).toHaveLength(1);
        expect(reads.filter(read => read.authorization !== `Bearer ${credentials.token}`).map(read => read.path)).toEqual([]);
        if (rowCount) {
          if (!summarize) {
            expect(pageReads[0]?.rows).toBeLessThan(rowCount);
            expect(prompt).not.toContain('Source row 1 ');
          }
          expect(prompt).toContain(`Source row ${rowCount} `);
          await bridge.stop(started.runId);
          await bridge.waitForTerminal(started.runId);
          expect(bridge.getPublic(started.runId)).toMatchObject({ status: 'cancelled' });
          expect(observations.filter(row => typeof row === 'object' && row !== null
            && 'sidechainId' in row && row.sidechainId === started.sidechainId)).toEqual([]);
        } else {
          expect(prompt).not.toContain('Source row');
          native.complete('There is no earlier conversation.');
          await bridge.waitForTerminal(started.runId);
          expect(bridge.getPublic(started.runId)).toMatchObject({ status: 'succeeded' });
        }
        expect(fixture.session.getPendingQueueState()).toEqual(pendingBefore);
        expect(parentTurnMutations).toEqual([]);
      } finally {
        await custody.dispose();
      }
    } });
});

it.each(['start', 'resume'] as const)('refuses to %s a side question for another Account without opening an Agent', async step => {
  await withAdmittedSessionRun({ directOwner: true, resume: true, fork: true, run: async fixture => {
    const bridge = fixture.bridge!;
    const requesterWorkAttributionV1 = { ...fixture.requesterWorkAttributionV1, accountId: 'account-b' };
    const launchOrigin = { kind: 'session' as const, sessionId: fixture.session.sessionId };
    const native = createNativeSessionBoundary();
    fixture.nativeOpen.mockImplementation(native.open);
    if (step === 'start') {
      const refused = await fixture.start({ intent: 'side_question', requesterWorkAttributionV1, launchOrigin })
        .then(() => null, error => error);
      expect(refused).toMatchObject({ rpcErrorCode: 'LLM_TASK_RUNNER_UNAVAILABLE', details: { executionRunStart: { runCreation: 'noRunCreated' } } });
      expect(native.opens).toEqual([]);
      return;
    }
    const { runId } = await fixture.start({ intent: 'side_question', retentionPolicy: 'resumable', ioMode: 'streaming',
      requesterWorkAttributionV1: fixture.requesterWorkAttributionV1, launchOrigin });
    await Promise.race([native.waitForInputs(1), bridge.waitForTerminal(runId)]);
    native.complete('An earlier answer.');
    await bridge.waitForTerminal(runId);
    // A record saved before the start was refused.
    const record = bridge.get(runId)!;
    Object.assign(record, { requesterWorkAttributionV1, admittedAccountId: undefined });
    // Recovery marks waiting input as blocked only for a permanent refusal; otherwise it waits forever.
    expect(await bridge.ensure(runId, { resume: true, admittedRun: record }))
      .toMatchObject({ ok: false, errorCode: 'LLM_TASK_RUNNER_UNAVAILABLE', resumeFailureKind: 'permanent' });
    expect(await bridge.send(runId, { message: 'More?', localInputId: 'follow-up', resume: true, admittedRun: record }))
      .toMatchObject({ ok: false, errorCode: 'LLM_TASK_RUNNER_UNAVAILABLE' });
    expect(native.opens).toHaveLength(1);
  } });
});
