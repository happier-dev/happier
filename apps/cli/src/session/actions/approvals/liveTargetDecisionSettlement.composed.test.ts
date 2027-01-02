import { createTargetActionExecutor } from '@/plugins/runtime/invocation/actionExecutor';
import { createUnavailablePluginInvocationServiceBinding } from '@/plugins/runtime/invocation/services/factory';
import { readTargetActionDiagnosticConfidentiality } from '@happier-dev/cli-common/plugins/registration';
import { PluginError } from '@happier-dev/plugin-sdk';
import { DATABASE_EDITS_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { persistTargetActionReceipt, settleTargetActionExecution } from './targetActionSettlement';
import { projectApprovalRequestForPublicRead } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { buildActionExecuteResultFromRecordedApprovalExecution } from '@happier-dev/protocol/actions/actionExecutor';
import { ApprovalRequestPublicReadSchema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { afterEach, expect, it } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createTargetActionApprovalDecision } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import { getSharedBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { admitTargetActionApprovalTransition } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createTargetActionCurrentIntentAdapter } from './targetActionCurrentIntent';

afterEach(() => getSharedBlockingApprovalCoordinator().dispose());

it.each([
  { custody: 'absent', status: 'open', decision: 'approve' },
  { custody: 'absent', status: 'approved', decision: 'approve' },
  { custody: 'present', status: 'open', decision: 'approve' },
  { custody: 'present', status: 'open', decision: 'reject' },
  { custody: 'present', status: 'open', decision: 'cancel' },
] as const)('a $status live-only CLI approval with $custody local custody settles $decision', async ({ custody, status, decision }) => {
  const artifactId = `live-target-${custody}`;
  const intent = {
    action: { qualifiedId: 'acme.tunnel/actions/configure', pluginId: 'acme.tunnel', localId: 'configure', occurrenceId: 'tunnel',
      sourceCustody: { kind: 'development' as const, registeredRootId: 'tunnel-root' }, dangerLevel: 'writesRemote' as const,
      scopes: ['global' as const], surfaces: ['cli' as const], hostAccess: [], input: { tunnelName: 'qa' },
      policyFingerprint: 'a'.repeat(64), confirmation: { title: 'Configure Tunnel' } },
    fingerprint: 'b'.repeat(64), surface: 'cli' as const, approvalInputCustody: 'live_only' as const,
  };
  let stored: TargetActionApprovalRequestV1 | null = null;
  const read = async () => stored && structuredClone(stored);
  const update = async ({ request }: { request: TargetActionApprovalRequestV1 }) => {
    if (!stored) throw new Error('Missing Artifact');
    const admitted = admitTargetActionApprovalTransition(stored, request);
    if (admitted.ok) stored = TargetActionApprovalRequestV1Schema.parse(request);
    return admitted;
  };
  let ready!: () => void;
  const created = new Promise<void>(resolve => { ready = resolve; });
  // Only the durable Artifact boundary is substituted. The CLI waiter, private
  // decision witness, public Action ingress and transition owner remain real.
  const adapter = createTargetActionCurrentIntentAdapter({ read, update,
    subscribeChanges: () => { ready(); return { dispose() {} }; },
    create: async request => {
      stored ??= request;
      return { artifactId, request: stored };
    } });
  const seed = createTargetActionCurrentIntentAdapter({ read,
    create: async request => { stored = request; return { artifactId }; } });
  // The remote decider has no process-local waiter when the original CLI is on
  // another process and the record has no replay placement, as in the incident.
  if (custody === 'absent') {
    const { approvalInputCustody: _liveOnly, ...durableIntent } = intent;
    await seed(durableIntent);
    const request = await read();
    if (!request) throw new Error('Missing approval Artifact');
    stored = TargetActionApprovalRequestV1Schema.parse({ ...request, approvalInputCustody: 'live_only', status,
      ...(status === 'approved' ? { decision: { kind: 'approve', decidedAtMs: Date.now() } } : {}) });
  }
  const pending = custody === 'present' ? adapter(intent) : null;
  if (pending) await created;
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
    targetActionApprovalReplay: createTargetActionApprovalDecision({ read, update }) });
  const decided = await executor.execute('approval.request.decide', { artifactId, decision },
    { surface: 'cli', authority: 'present_user', runtimeAccountId: 'owner' });
  if (custody === 'absent') {
    expect(stored, JSON.stringify(decided)).toMatchObject({ status: 'failed', execution: {
      ok: false, effectAttempted: false, errorCode: 'approval_origin_unavailable', details: { reason: 'live_invocation_unavailable' } } });
    expect(decided).toMatchObject({ ok: false, errorCode: 'approval_origin_unavailable' });
    expect(await adapter(intent)).toMatchObject({ status: 'unavailable', code: 'approval_origin_unavailable' });
  } else if (decision !== 'approve') {
    const status = decision === 'cancel' ? 'canceled' : 'rejected';
    const code = decision === 'cancel' ? 'approval_canceled' : 'plugin_action_current_intent_rejected';
    expect(decided).toMatchObject({ ok: true, result: { status } });
    expect(stored).toMatchObject({ status });
    expect(stored).not.toHaveProperty('execution');
    expect(await pending).toEqual({ status: 'rejected', code });
  } else {
    const admitted = await pending;
    // The person's own yes travels with the live call.
    expect(admitted).toMatchObject({ status: 'approved', approvedBy: { accountId: 'owner' } });
    expect(stored).toMatchObject({ status: 'executing' });
    if (admitted?.status !== 'approved' || !admitted.settleExecution) throw new Error('Missing live execution receipt port');
    await admitted.settleExecution({ artifactId, execution: { ok: true, effectAttempted: true } });
    expect(stored).toMatchObject({ status: 'executed', execution: { ok: true } });
  }
});


it.each(['opened', 'spawnRefused', 'privateResult', 'outcomeUnknown'] as const)('retains the live Agent Account Action $0 outcome in its approval receipt', async outcome => {
  const artifactId = 'agent-account-action';
  const input: Record<string, string> = outcome === 'privateResult' ? { privateOperand: 'private-value' } : {};
  const secretInputPaths = outcome === 'privateResult' ? ['privateOperand'] : [];
  const action = {
    qualifiedId: 'acme.triage/actions/start', pluginId: 'acme.triage', localId: 'start', occurrenceId: 'triage',
    sourceCustody: { kind: 'development' as const, registeredRootId: 'triage-root' }, dangerLevel: 'writesLocal' as const,
    scopes: ['global' as const], surfaces: ['agent' as const], hostAccess: [], input, secretInputPaths, accountId: 'owner',
    policyFingerprint: 'a'.repeat(64), confirmation: { title: 'Start Session' },
  };
  const result = { type: 'opened', sessionId: 'new-session', ...input };
  const refusal = { code: 'permission_denied', message: 'permission_denied',
    details: { requestId: 'nested-spawn-request' },
    failureCause: { phase: 'session.spawn_new', errorClass: 'RpcError', errorCode: 'permission_denied', httpStatus: 403 } } as const;
  let stored: TargetActionApprovalRequestV1 | undefined;
  const uncertain = { code: 'action_outcome_unknown', effectAttempted: true, retryable: false,
    message: 'Couldn’t check whether the change is in the file.' } as const;
  let claim: TargetActionApprovalRequestV1 | undefined;
  let ready!: () => void;
  const waiting = new Promise<void>(resolve => { ready = resolve; });
  const read = async () => stored ?? null;
  const update = async ({ request }: { request: TargetActionApprovalRequestV1 }) => {
    if (!stored) throw new Error('Missing approval Artifact');
    const transition = admitTargetActionApprovalTransition(stored, request);
    if (transition.ok) {
      stored = TargetActionApprovalRequestV1Schema.parse(request);
      if (stored.status === 'executing') claim = stored;
    }
    return transition;
  };
  const requestCurrentIntent = createTargetActionCurrentIntentAdapter({ read, update,
    create: async request => { stored = request; return { artifactId, request }; },
    subscribeChanges: () => { ready(); return { dispose() {} }; },
  });
  const executor = createTargetActionExecutor({
    resolve: () => action,
    resolveHostBinding: async action => ({
      action, serviceBinding: createUnavailablePluginInvocationServiceBinding(action.occurrenceId, 'triage-binding'),
    }),
    resolveAuthorizationFacts: () => ({ generation: {
      targetGeneration: action.occurrenceId, desiredGeneration: action.occurrenceId, appliedGeneration: action.occurrenceId,
    }, resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [] }),
    rawDiagnosticConfidentiality: readTargetActionDiagnosticConfidentiality(input, secretInputPaths),
    requestCurrentIntent: request => requestCurrentIntent({ ...request, approvalInputCustody: 'live_only' }),
    invoke: async () => {
      if (outcome === 'spawnRefused') throw new PluginError(refusal);
      if (outcome === 'outcomeUnknown') throw new PluginError(uncertain);
      return { status: 'executed', value: result };
    },
  });
  const pending = executor.execute({ pluginId: action.pluginId, localId: action.localId, input, surface: 'agent' });
  await Promise.race([waiting, pending.then(result => { throw new Error(JSON.stringify(result)); })]);
  const inbox = createActionExecutor({ ...createUnavailableActionTransportDeps(),
    targetActionApprovalReplay: createTargetActionApprovalDecision({ read, update }) });
  await inbox.execute('approval.request.decide', { artifactId, decision: 'approve' },
    { surface: 'cli', authority: 'present_user', runtimeAccountId: 'owner' });
  if (outcome === 'outcomeUnknown') {
    expect(await pending).toMatchObject({
      status: 'failed', code: uncertain.code, message: uncertain.message, retryable: false, data: { effectAttempted: true },
    });
    const retained = { ok: false as const, effectAttempted: true, errorCode: 'approval_execution_outcome_unknown',
      error: 'approval_execution_outcome_unknown' };
    expect(stored).toMatchObject({ status: 'outcome_unknown', execution: retained });
    let replay: TargetActionApprovalRequestV1 | undefined;
    await settleTargetActionExecution({
      request: claim!, result: { ...retained, errorCode: uncertain.code, error: uncertain.message },
      operationCredentialUses: [], executedAtMs: stored!.updatedAtMs,
      persist: async request => { replay = TargetActionApprovalRequestV1Schema.parse(request); return null; },
    });
    expect(replay).toMatchObject({ status: 'outcome_unknown', execution: retained });
    return;
  }
  if (outcome !== 'spawnRefused') {
    expect(await pending).toMatchObject({ status: 'executed', value: result });
  } else {
    expect(await pending).toMatchObject({ status: 'failed', code: refusal.code });
  }
  if (outcome === 'privateResult') {
    expect(stored).toMatchObject({ status: 'executed', execution: { ok: true, effectAttempted: true } });
    expect(stored!.execution).not.toHaveProperty('result');
    return;
  }
  const expected = outcome === 'opened' ? { ok: true as const, result }
    : { ok: false as const, errorCode: refusal.code, error: refusal.message, requestId: refusal.details.requestId,
        failureCause: refusal.failureCause };
  expect(buildActionExecuteResultFromRecordedApprovalExecution(stored!)).toMatchObject(expected);
  let replay: TargetActionApprovalRequestV1 | undefined;
  await settleTargetActionExecution({ request: claim!, result: expected, operationCredentialUses: [],
    executedAtMs: stored!.updatedAtMs,
    persist: async request => { replay = TargetActionApprovalRequestV1Schema.parse(request); return null; },
  });
  expect(buildActionExecuteResultFromRecordedApprovalExecution(replay!)).toMatchObject(expected);
  if (outcome === 'opened') expect(replay!.execution).toEqual(stored!.execution);
});

it.each([
  { name: 'engine refusal', value: { ok: false, status: 'failed', code: 'database_engine_error', cause: { source: 'engine', code: '23514',
    message: 'violates check constraint "orders_status_check"', statementIndex: 0 } },
    execution: { ok: false, errorCode: 'database_engine_error', error: 'violates check constraint "orders_status_check"',
      details: { databaseChange: 'not_applied' } }, status: 'failed' },
  // A MySQL trigger's writes to a table without transactions survive the rollback, so a conflict proves nothing.
  { name: 'row conflict', value: { ok: false, status: 'conflict', code: 'database_edit_conflict', changeIndex: 1, reason: 'row_changed' },
    execution: { ok: false, errorCode: 'database_edit_conflict' }, status: 'failed' },
  { name: 'MySQL refusal', value: { ok: false, status: 'failed', code: 'database_engine_error', cause: { source: 'engine',
    code: 'ER_BAD_NULL_ERROR', message: 'Column cannot be null', statementIndex: 1 } },
    execution: { ok: false, errorCode: 'database_engine_error', error: 'Column cannot be null' }, status: 'failed' },
  { name: 'refusal quoting a private value', value: { ok: false, status: 'failed', code: 'database_engine_error', cause: { source: 'engine',
    code: '22P02', message: 'invalid input: "private-value"' } },
    execution: { ok: false, errorCode: 'database_engine_error', details: { databaseChange: 'not_applied' } }, status: 'failed' },
  // A lost COMMIT may have landed: it never says that nothing changed.
  { name: 'lost commit', value: { ok: false, status: 'outcome_unknown', code: 'database_outcome_unknown' },
    execution: { ok: false, errorCode: 'approval_execution_outcome_unknown' }, status: 'outcome_unknown' },
])('records an approved database change that the database did not apply: $name', async ({ value, execution, status }) => {
  const input = { relation: { name: 'orders' }, changes: [{ kind: 'update', key: [{ value: { value: 'private-value' } }] }] };
  const secretInputPaths = ['changes.[].key.[].value.value'];
  const receipts: Array<Readonly<{ artifactId: string; execution: unknown }>> = [];
  const request = TargetActionApprovalRequestV1Schema.parse({
    v: 1, kind: 'plugin_target_action', status: 'executing', createdAtMs: 1, updatedAtMs: 2,
    createdBy: { surface: 'agent' }, requestedSurface: 'agent', qualifiedActionId: DATABASE_EDITS_APPLY_ACTION_ID_V1,
    input: {}, sourceCustody: { kind: 'development', registeredRootId: 'database-root' },
    policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary: 'Apply',
    decision: { kind: 'approve', decidedAtMs: 2 },
  });
  let stored = request;
  const executor = createTargetActionExecutor({
    resolve: () => ({ qualifiedId: DATABASE_EDITS_APPLY_ACTION_ID_V1, pluginId: 'happier.database', localId: 'edits/apply', occurrenceId: 'database',
      sourceCustody: { kind: 'development', registeredRootId: 'database-root' }, dangerLevel: 'writesRemote', scopes: ['global'], surfaces: ['agent'],
      hostAccess: [], input, secretInputPaths, accountId: 'owner', policyFingerprint: 'a'.repeat(64), confirmation: { title: 'Apply' } }),
    resolveHostBinding: async action => ({ action, serviceBinding: createUnavailablePluginInvocationServiceBinding(action.occurrenceId, 'database-binding') }),
    resolveAuthorizationFacts: () => ({ generation: { targetGeneration: 'database', desiredGeneration: 'database', appliedGeneration: 'database' },
      resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [] }),
    rawDiagnosticConfidentiality: readTargetActionDiagnosticConfidentiality(input, secretInputPaths),
    redactFailureText: (_action, text) => text.replaceAll('private-value', '[REDACTED]'),
    requestCurrentIntent: async ({ fingerprint }) => ({ status: 'approved', fingerprint, artifactId: 'edit', settleExecution: async receipt => {
      receipts.push(receipt);
      await persistTargetActionReceipt({ request, execution: receipt.execution, executedAtMs: 3,
        write: async next => { stored = TargetActionApprovalRequestV1Schema.parse(next); return true; } });
    } }),
    invoke: async () => ({ status: 'executed', value: StrictJsonValueSchema.parse(value) }),
  });
  // The Agent keeps the exact result; the person's record says that the change did not land.
  await expect(executor.execute({ pluginId: 'happier.database', localId: 'edits/apply', input, surface: 'agent' }))
    .resolves.toMatchObject({ status: 'executed', value: { ok: false, code: value.code } });
  expect(receipts).toHaveLength(1);
  expect(stored).toMatchObject({ status, execution });
  expect(JSON.stringify(stored)).not.toContain('private-value');
  if (!('details' in execution)) expect(stored.execution).not.toHaveProperty('details');
});

it('retains a contributed refusal cause and effect evidence through settlement and public receipt reads', async () => {
  const request = TargetActionApprovalRequestV1Schema.parse({
    v: 1, kind: 'plugin_target_action', status: 'executing', createdAtMs: 1, updatedAtMs: 2,
    createdBy: { surface: 'cli' }, requestedSurface: 'cli', qualifiedActionId: 'acme.tunnel/actions/configure',
    input: {}, sourceCustody: { kind: 'development', registeredRootId: 'tunnel-root' },
    policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary: 'Configure',
    decision: { kind: 'approve', decidedAtMs: 2 },
  });
  const failure = { ok: false as const, errorCode: 'credential_scope_denied', error: 'credential_scope_denied',
    effectAttempted: false, failureCause: { phase: 'execution_authorization', errorClass: 'RpcError',
      errorCode: 'credential_scope_denied', httpStatus: 403 } } as const;
  let stored = request;
  // Artifact persistence alone is substituted; settlement, strict receipt schemas,
  // public projection and the retained-result reader are the production owners.
  expect(await settleTargetActionExecution({ request, result: failure, operationCredentialUses: [], executedAtMs: 3,
    persist: async next => { stored = TargetActionApprovalRequestV1Schema.parse(next); return null; } }))
    .toMatchObject(failure);
  expect(stored).toMatchObject({ status: 'failed', execution: failure });
  expect(buildActionExecuteResultFromRecordedApprovalExecution(stored)).toMatchObject(failure);
  const publicRead = ApprovalRequestPublicReadSchema.parse(projectApprovalRequestForPublicRead(stored));
  expect(publicRead.execution).toMatchObject(failure);
  expect(buildActionExecuteResultFromRecordedApprovalExecution(publicRead)).toMatchObject(failure);
});
