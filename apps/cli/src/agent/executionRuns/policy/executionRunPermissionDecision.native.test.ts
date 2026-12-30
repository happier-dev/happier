import { expect, it, vi } from 'vitest';
import type { NativePermissionChoicesV1 } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import type { AgentState } from '@/api/types';
import { AgentStateRequestStore } from '@/agent/permissions/agentStateRequestStore';
import { createNativeAgentCurrentExecutionRunUiServices } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionInteractions';
import { createPluginInteractionsService } from '@/plugins/runtime/invocation/services/interactions';
import { requestNativePermissionDecision } from '@/session/services/pluginSessionHandleCapabilities';
import { createDeferred } from '@/testkit/async/deferred';
import { NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE } from '@happier-dev/protocol/sessions/permissions/v1';
import { createRunScopedExecutionPermissionHandler, buildRunScopedExecutionPermissionRequestId } from './runScopedExecutionPermissionHandler';
import { createExecutionRunPermissionHandler, resolveExecutionRunInputAuthority } from './executionRunPermissionDecision';
import { resolveExecutionRunPermissionInteractionMode } from './executionRunPermissionInteractionPolicy';

const nativeChoices: NativePermissionChoicesV1 = { source: 'native-fixture', requirementId: 'requirement-current', choices: [
  { id: 'one-native-choice', label: 'Native once', decision: 'approved', scope: 'once',
    response: { approved: true, decision: 'approved' } },
] };

it('applies the Happier Action owner decision through the exact native offer without granting shell access', () => {
  const f = fixture('read-only');
  const context = { nativeChoices, source: 'native_tool_approval_once' };
  expect(f.handler.getImmediateDecision('discovery', 'mcp__happier__action_spec_search', { query: 'scm' }, context))
    .toEqual({ decision: 'approved', nativeChoice: { requirementId: nativeChoices.requirementId, choiceId: 'one-native-choice' } });
  expect(f.handler.getImmediateDecision('write', 'mcp__happier__action_execute',
    { actionId: 'daemon.filesystem.writeFile' }, context)).toMatchObject({ decision: 'denied' });
  // A command that only reads is allowed through the same offer; any other shell command never is.
  expect(f.handler.getImmediateDecision('reading', 'Bash', { command: 'pwd' }, context))
    .toEqual({ decision: 'approved', nativeChoice: { requirementId: nativeChoices.requirementId, choiceId: 'one-native-choice' } });
  expect(f.handler.getImmediateDecision('shell', 'Bash', { command: 'touch marker' }, context)?.decision).not.toBe('approved');
});

function fixture(permissionMode = 'default', allowedTools?: string[], hasPersonRequestStore = true) {
  let state: AgentState = {};
  const store = new AgentStateRequestStore({ logPrefix: '[Run native permission test]', target: {
    scopeId: 'detached-run-native', readState: () => state,
    updateState: async update => { state = update(state); },
  } });
  const handler = createExecutionRunPermissionHandler({ backendId: 'fixture-agent', permissionMode, allowedTools,
    getPermissionRequestStore: () => hasPersonRequestStore ? store : null,
    publishPendingRequest: async request => { await store.publishRequestAndWait(request); },
  });
  return { handler, store, state: () => state };
}

it.each([true, false])('uses the person request store when a Run starts its own turn (available: %s)', async available => {
  const f = fixture('default', undefined, available);
  const authority = resolveExecutionRunInputAuthority({ permissionMode: 'default' });
  if (!authority.ok) throw new Error(authority.error);
  const scope = { runId: 'own-turn-run', controllerOccurrenceId: 'own-turn-occurrence' };
  const run = createRunScopedExecutionPermissionHandler({
    ...scope, parentSessionId: null, handler: f.handler,
    readOwnTurnWorkAuthority: turnId => turnId === 'own-turn' ? authority.causalPermissionAuthority : undefined,
    readInteractionMode: requestKind => resolveExecutionRunPermissionInteractionMode({
      intent: 'delegate', runClass: 'long_lived', ioMode: 'request_response', retentionPolicy: 'resumable',
      permissionMode: 'default', requestKind, interactionTargetAvailable: available,
      backendCapabilities: { canRespondToPermission: true, canSurfaceParentSessionPrompt: true },
    }),
  });
  const pending = run.handler.handleToolCall('native-request', 'Bash', { command: 'touch marker' }, {
    turnId: 'own-turn', source: NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE, nativeChoices,
    requireExplicitApproval: 'provider',
  });
  try {
    if (!available) {
      await expect(pending).resolves.toMatchObject({ decision: 'denied', reasonCode: 'execution_run_interaction_unavailable' });
      expect(f.state().requests).toBeUndefined();
      return;
    }
    const requestId = buildRunScopedExecutionPermissionRequestId({ ...scope, providerRequestId: 'native-request' });
    const offered = vi.waitFor(() => expect(f.state().requests?.[requestId]).toMatchObject({ nativeChoices }));
    expect(await Promise.race([offered.then(() => 'offered'), pending.then(result => result.decision)])).toBe('offered');
    const answer = { decision: 'approved' as const,
      nativeChoice: { requirementId: nativeChoices.requirementId, choiceId: nativeChoices.choices[0]!.id } };
    expect(await run.respondToPermissionRequest('native-request', answer)).toEqual(answer);
    await expect(pending).resolves.toEqual(answer);
  } finally {
    await run.dispose('test cleanup');
    await pending;
  }
});

it('keeps a native child approval pending across its Run turn and excludes it from later turn outcomes', async () => {
  const f = fixture();
  const admitted = resolveExecutionRunInputAuthority({ permissionMode: 'default' });
  if (!admitted.ok) throw new Error(admitted.error);
  const scope = { runId: 'native-permission-run', controllerOccurrenceId: 'current' };
  const run = createRunScopedExecutionPermissionHandler({
    ...scope, handler: f.handler, readInteractionMode: () => 'prompt_in_execution_scope',
  });
  const choices: NativePermissionChoicesV1 = { ...nativeChoices, choices: [...nativeChoices.choices, {
    id: 'deny', label: 'Deny', decision: 'denied', scope: 'once', response: { approved: false, decision: 'denied' },
  }] };
  const requestId = buildRunScopedExecutionPermissionRequestId({ ...scope, providerRequestId: 'child-request' });
  const pending = run.handler.handleToolCall('child-request', 'Bash', { command: 'touch marker' }, {
    turnId: 'launch-turn', lifetime: 'occurrence', causalPermissionAuthority: admitted.causalPermissionAuthority,
    source: NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE, nativeChoices: choices, requireExplicitApproval: 'provider',
  });
  try {
    await vi.waitFor(() => expect(f.state().requests?.[requestId]).toBeDefined());
    await run.settleTurnPermissions();
    expect(f.state().requests?.[requestId]).toBeDefined();
    const answer = { decision: 'denied' as const, nativeChoice: { requirementId: choices.requirementId, choiceId: 'deny' } };
    expect(await run.respondToPermissionRequest('child-request', answer)).toEqual(answer);
    await expect(pending).resolves.toEqual(answer);
    expect(run.readRefusedTool()).toBeNull();
  } finally {
    await run.dispose('test cleanup');
    await pending;
  }
});

it.each(['permissions', 'interactions'] as const)('waits for provider-required approval through Run %s', async surface => {
  const f = fixture('read-only');
  const requestId = 'provider-required-discovery';
  const input = { query: 'scm' };
  const owner = { kind: 'plugin' as const, pluginId: 'happier.agent.claude' };
  const lifetime = new AbortController();
  const currentSession = createNativeAgentCurrentExecutionRunUiServices({
    executionRunId: 'required-approval-run', pluginId: owner.pluginId, contributionId: 'native-agent',
    occurrenceId: 'required-approval-occurrence', runtimeId: 'required-approval-runtime',
    permissionHandler: f.handler, isCurrent: () => true, signal: lifetime.signal,
  });
  const interactions = createPluginInteractionsService({
    currentSession, isOccurrenceCurrent: () => true, signal: lifetime.signal,
  });
  const request = {
    requestId, toolName: 'mcp__happier__action_spec_search', input, nativeChoices,
    source: NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE, requireExplicitApproval: true as const,
  };
  const options = { signal: lifetime.signal, requireExplicitApproval: true } as const;
  const pending = surface === 'permissions'
    ? requestNativePermissionDecision({ permissionHandler: f.handler, owner, request })
    : interactions.requestApproval({
      kind: 'approval', title: 'Provider approval', nativeChoices,
      subject: { kind: 'tool', name: request.toolName, input, toolCallId: requestId },
    }, options);
  try {
    await vi.waitFor(() => expect(f.state().requests?.[requestId]).toMatchObject({ nativeChoices }));
    const oneAnswer = {
      decision: 'approved' as const,
      nativeChoice: { requirementId: nativeChoices.requirementId, choiceId: 'one-native-choice' },
    };
    expect(await f.handler.respondToPermissionRequest(requestId, oneAnswer)).toEqual(oneAnswer);
    await expect(pending).resolves.toMatchObject(surface === 'permissions'
      ? oneAnswer : { status: 'approved', persistence: 'once', nativeChoice: oneAnswer.nativeChoice });
  } finally {
    lifetime.abort();
    await f.handler.abortPendingRequestsAndFlush?.('test cleanup');
    await pending;
  }
});

it('remembers a lasting answer inside the Run, also for an equal request that was already waiting', async () => {
  const f = fixture();
  const offer = (requirementId: string, name: string): NativePermissionChoicesV1 => ({ source: 'native-fixture', requirementId, choices: [
    { id: 'once', label: 'Allow once', decision: 'approved', scope: 'once', response: { approved: true, decision: 'approved' } },
    { id: 'session', label: 'Allow for this session', decision: 'approved_for_session', scope: 'session',
      response: { approved: true, decision: 'approved_for_session', allowedTools: [name] } },
    { id: 'deny', label: 'Deny', decision: 'denied', scope: 'once', response: { approved: false, decision: 'denied' } },
  ] });
  const ask = (id: string, name: string) => f.handler.handleToolCall(id, 'Patch', { id }, { nativeChoices: offer(id, name), source: 'native_tool_approval_once' });
  const waiting = () => Object.keys(f.state().requests ?? {}).sort();
  const first = ask('first', 'Patch(/work/a.txt)');
  const equal = ask('equal', 'Patch(/work/a.txt)');
  const other = ask('other', 'Patch(/work/b.txt)');
  await vi.waitFor(() => expect(waiting()).toEqual(['equal', 'first', 'other']));

  await f.handler.respondToPermissionRequest('first', { decision: 'approved_for_session', nativeChoice: { requirementId: 'first', choiceId: 'session' } });
  await expect(first).resolves.toMatchObject({ decision: 'approved_for_session' });
  // The Run bridge closes the row a person answered; the equal one is closed here.
  await vi.waitFor(() => expect(waiting()).toEqual(['first', 'other']));
  await expect(equal).resolves.toMatchObject({ decision: 'approved', nativeChoice: { requirementId: 'equal', choiceId: 'once' } });
  await f.handler.respondToPermissionRequest('other', { decision: 'denied', nativeChoice: { requirementId: 'other', choiceId: 'deny' } });
  await expect(other).resolves.toMatchObject({ decision: 'denied' });

  await expect(ask('again', 'Patch(/work/a.txt)')).resolves.toMatchObject({ decision: 'approved', nativeChoice: { choiceId: 'once' } });
  expect(waiting()).toEqual(['first', 'other']);
});

it('publishes the exact offered native requirement through the existing Run pending owner', async () => {
  const f = fixture();
  const context = { nativeChoices, source: 'native_tool_approval_once' };
  const pending = f.handler.handleToolCall('native-approval', 'Bash', { command: 'echo harmless' }, context);
  try {
    await Promise.resolve();
    expect(f.state().requests?.['native-approval']?.nativeChoices).toEqual(nativeChoices);
    expect(await f.handler.respondToPermissionRequest('native-approval', {
      decision: 'approved',
      nativeChoice: { requirementId: nativeChoices.requirementId, choiceId: 'unoffered-persistent-choice' },
    })).toBeNull();
  } finally { await f.handler.abortPendingRequestsAndFlush?.('test cleanup'); await pending; }
});

it('delivers one native approval to both waiters for the same Run request occurrence', async () => {
  const f = fixture();
  const requestId = 'rejoined-native-request';
  const context = { nativeChoices, source: NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE };
  const input = { command: 'echo harmless' };
  const scope = { runId: 'native-permission-run', controllerOccurrenceId: 'current' };
  const run = createRunScopedExecutionPermissionHandler({ ...scope, handler: f.handler });
  const durableId = buildRunScopedExecutionPermissionRequestId({ ...scope, providerRequestId: requestId });
  const answers: unknown[] = [];
  const first = run.handler.handleToolCall(requestId, 'Bash', input, context).then(answer => answers.push(answer));
  const second = run.handler.handleToolCall(requestId, 'Bash', input, context).then(answer => answers.push(answer));
  const withdrawn = new AbortController();
  const third = run.handler.handleToolCall(requestId, 'Bash', input, { ...context, signal: withdrawn.signal });
  const answer = { decision: 'approved' as const,
    nativeChoice: { requirementId: nativeChoices.requirementId, choiceId: nativeChoices.choices[0]!.id } };
  try {
    await vi.waitFor(() => expect(f.state().requests?.[durableId]).toBeDefined());
    withdrawn.abort();
    await expect(third).resolves.toEqual({ decision: 'denied' });
    expect(await run.respondToPermissionRequest(requestId, answer)).toEqual(answer);
    await second;
    await vi.waitFor(() => expect(answers).toEqual([answer, answer]), { timeout: 250 });
    await first;
  } finally { await run.dispose('test cleanup'); }
});

it('preserves the actual offered choice when a matching native observation precedes application acknowledgement', async () => {
  const f = fixture();
  const native = createDeferred<void>();
  const observed = createDeferred<boolean>();
  const source = 'native_tool_approval_once';
  const answer = { decision: 'approved' as const,
    nativeChoice: { requirementId: nativeChoices.requirementId, choiceId: nativeChoices.choices[0]!.id } };
  const owner = { kind: 'plugin' as const, pluginId: 'native-agent-plugin' };
  const pending = f.handler.handleToolCall('native-observed', 'Bash', { command: 'echo harmless' }, {
    nativeChoices, source, owner, async acknowledgeDecisionApplication() {
      // Native notifications are read independently of the command result.
      void f.handler.settleObservedDecision({ requestId: 'native-observed', source, decision: 'approved', owner })
        .then(observed.resolve);
      await native.promise;
    },
  });
  try {
    await Promise.resolve();
    const delivered = Promise.resolve(f.handler.respondToPermissionRequest('native-observed', answer));
    await Promise.resolve();
    expect(f.state().requests?.['native-observed']).toBeDefined();
    native.resolve();
    await expect(delivered).resolves.toEqual(answer);
    await expect(pending).resolves.toEqual(answer);
    await expect(observed.promise).resolves.toBe(true);
  } finally { native.resolve(); await f.handler.abortPendingRequestsAndFlush?.('test cleanup'); await pending; }
});

it.each(['before native dispatch', 'during acknowledgement', 'after the person answered', 'without a person'] as const)(
  'settles a Claude Run approval with the native report %s', async order => {
    const f = fixture();
    const requestId = 'claude-native-observation';
    const owner = { kind: 'plugin' as const, pluginId: 'happier.agent.claude' };
    const source = NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE;
    const nativeChoice = { requirementId: nativeChoices.requirementId, choiceId: nativeChoices.choices[0]!.id };
    const actor = { kind: 'accountUser' as const, accountId: 'alice', relationship: 'owner' as const };
    const report = () => f.handler.settleObservedDecision({ requestId, source, owner, decision: 'approved' });
    let observation: Promise<boolean> | undefined;
    const pending = requestNativePermissionDecision({ permissionHandler: f.handler, owner,
      request: { requestId, toolName: 'Bash', input: { command: 'pwd' }, nativeChoices, source },
      acknowledgeDecisionApplication: async () => {
        if (order === 'during acknowledgement') observation = report();
      },
    });
    try {
      await vi.waitFor(() => expect(f.state().requests?.[requestId]).toBeDefined());
      if (order === 'without a person') {
        await expect(report()).resolves.toBe(true);
        await expect(pending).resolves.toEqual({ decision: 'approved' });
        const card = f.state().completedRequests?.[requestId];
        expect(card).toMatchObject({ decision: 'approved' });
        expect(card).not.toHaveProperty('permissionDecisionActorV1');
        expect(card).not.toHaveProperty('nativeChoice');
        return;
      }

      await expect(f.store.acquirePermissionResponseClaim({ requestId, claim: {
        version: 1, origin: 'presentUser', actor, decision: 'approved', scope: 'request', nativeChoice,
      } })).resolves.toMatchObject({ status: 'acquired' });
      if (order === 'before native dispatch') await report();
      const application = f.store.captureRequestApplication(requestId);
      expect(application).not.toBeNull();
      const answer = { decision: 'approved' as const, nativeChoice };
      await expect(f.handler.respondToPermissionRequest(requestId, answer)).resolves.toEqual(answer);
      await expect(f.store.completeRequest({ requestId, status: 'approved', decision: 'approved',
        applicationAcknowledged: application!, extraCompletedFields: { permissionDecisionActorV1: actor, nativeChoice },
      })).resolves.toBe(true);
      if (order === 'after the person answered') await report();
      await observation;
      await expect(pending).resolves.toEqual(answer);
      expect(f.state().completedRequests?.[requestId]).toMatchObject({ decision: 'approved', permissionDecisionActorV1: actor, nativeChoice });
    } finally { await f.handler.abortPendingRequestsAndFlush?.('test cleanup'); await pending; }
  },
);

it('retains structured question answers and notes instead of collapsing them into a boolean approval', async () => {
  const f = fixture();
  const pending = f.handler.handleToolCall('native-question', 'AskUserQuestion', { questions: [{
    id: 'pick', question: 'Choose a native option', selection: 'single', required: true,
    allowCustom: true, allowNote: true, options: [{ id: 'Exact, label', label: 'Exact, label' }],
  }] }, { signal: new AbortController().signal });
  const answer = { decision: 'approved' as const, answers: { pick: ['Exact, label'] },
    answerDetails: { pick: { note: 'Keep this note' } } };
  try {
    await Promise.resolve();
    expect(await f.handler.respondToPermissionRequest('native-question', answer)).toEqual(answer);
    await expect(pending).resolves.toEqual(answer);
  } finally { await f.handler.abortPendingRequestsAndFlush?.('test cleanup'); await pending; }
});

it('acknowledges native application before delivery and keeps a refused application pending for retry', async () => {
  const f = fixture();
  const native = createDeferred<void>();
  let applications = 0;
  let refuse = true;
  const context = { nativeChoices, signal: new AbortController().signal,
    async acknowledgeDecisionApplication() {
      applications++;
      if (refuse) throw new Error('Native boundary refused the decision');
      await native.promise;
    },
  };
  const pending = f.handler.handleToolCall('native-application', 'Bash', { command: 'echo harmless' }, context);
  const answer = { decision: 'approved' as const,
    nativeChoice: { requirementId: nativeChoices.requirementId, choiceId: nativeChoices.choices[0]!.id } };
  let delivered = false;
  try {
    await Promise.resolve();
    await expect(Promise.resolve(f.handler.respondToPermissionRequest('native-application', answer))).rejects.toThrow('Native boundary refused');
    expect(applications).toBe(1);
    refuse = false;
    const delivery = Promise.resolve(f.handler.respondToPermissionRequest('native-application', answer))
      .then(value => { delivered = true; return value; });
    await Promise.resolve();
    expect(applications).toBe(2);
    expect(delivered).toBe(false);
    native.resolve();
    await expect(delivery).resolves.toEqual(answer);
    await expect(pending).resolves.toEqual(answer);
  } finally { native.resolve(); await f.handler.abortPendingRequestsAndFlush?.('test cleanup'); await pending; }
});

it.each(['yolo', 'safe-yolo'])('uses the offered native choice when %s automatically approves a tool', (mode) => {
  const f = fixture(mode);
  const context = { nativeChoices, source: 'native_tool_approval_once' };
  expect(f.handler.getImmediateDecision('native-offer', 'Bash', { command: 'git add notes.txt' }, context))
    .toEqual({
      decision: 'approved',
      nativeChoice: { requirementId: nativeChoices.requirementId, choiceId: nativeChoices.choices[0]!.id },
    });
  expect(f.state().requests?.['native-offer']).toBeUndefined();
});

it.each([['Bash', { command: 'git push' }], ['think', {}]] as const)(
  'approves a listed %s once in Default and full-auto Runs', (tool, input) => {
  const once = { decision: 'approved',
    nativeChoice: { requirementId: nativeChoices.requirementId, choiceId: 'one-native-choice' } };
  const lasting: NativePermissionChoicesV1 = { ...nativeChoices, choices: [...nativeChoices.choices,
    { id: 'session-choice', label: 'Native session', decision: 'approved_for_session', scope: 'session',
      response: { approved: true, decision: 'approved_for_session' } }] };
  const decide = (mode: string, offered: NativePermissionChoicesV1) => fixture(mode, [tool]).handler
    .getImmediateDecision('listed', tool, input, { nativeChoices: offered });
  expect(decide('yolo', nativeChoices)).toEqual(once);
  expect(decide('yolo', lasting)).toEqual(once);
  expect(decide('default', nativeChoices)).toEqual(once);
  expect(decide('default', lasting)).toEqual(once);
});

it.each([
  ['Bash', { command: 'git add notes.txt' }, 'approved'],
  ['Write', { file_path: 'notes.txt', content: 'x' }, 'approved'],
  ['think', {}, 'approved'],
  ['Bash', { command: 'git push' }, undefined],
] as const)('answers %s %j in an Auto Run the same whether or not the Run lists it', (tool, input, decision) => {
  const decide = (allowedTools?: string[]) => fixture('safe-yolo', allowedTools).handler
    .getImmediateDecision('auto', tool, input, { nativeChoices });
  expect(decide([tool])?.decision).toBe(decision);
  expect(decide()?.decision).toBe(decision);
});

it('keeps native questions pending for an actual structured answer under automatic tool mode', async () => {
  const f = fixture('yolo');
  const pending = f.handler.handleToolCall('native-yolo-question', 'AskUserQuestion', { questions: [{
    id: 'pick', question: 'Choose', selection: 'single', options: [{ label: 'Exact' }],
  }] }, { origin: 'host_occurrence_question', lifetime: 'occurrence' });
  const answer = { decision: 'approved' as const, answers: { pick: ['Exact'] } };
  try {
    await Promise.resolve();
    expect(f.state().requests?.['native-yolo-question']).toMatchObject({ kind: 'user_action',
      questionV1: { mode: 'wait', lasting: false, type: 'decision' }, lifetime: 'occurrence' });
    expect(await f.handler.respondToPermissionRequest('native-yolo-question', answer)).toEqual(answer);
    await expect(pending).resolves.toEqual(answer);
  } finally { await f.handler.abortPendingRequestsAndFlush?.('test cleanup'); await pending; }
});
