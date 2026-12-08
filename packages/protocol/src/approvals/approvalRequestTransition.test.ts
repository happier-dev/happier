import { describe, expect, it } from 'vitest';

import { ApprovalRequestV2Schema, HistoricalPublishApprovalRequestV2Schema, StoredApprovalRequestSchema, type ApprovalRequestV2 } from './approvalRequestV1.js';
import { RETIRED_DEPLOYMENT_PUBLISH_ACTION_ID_V1 } from '../deployments/deploymentActionIdsV1.js';
import { createApprovalAutomaticChecksV1 } from '../actions/executor/automaticApprovalContinuation.js';
import { projectSettledApprovalExecution } from '../actions/executor/approvalResults.js';
import { decideApprovalRequestTransition, isApprovalResultRouteUnavailableV1, resolveApprovalRequestExecutionInput, settleApprovalRequestReplayInputs } from './approvalRequestTransition.js';
import { formatSharedSavedSecretRefV1 } from '../account/settings/savedSecretReferenceV1.js';
import { PileApplyResultV1Schema } from '../storage/storageV1.js';
import { computeExternalActionRequestEnvelopeDigestV1 } from '../actions/externalActionExecutionAuthorization.js';
import { deriveWorkspaceSyncRelationshipId, projectWorkspaceSyncAdmissionInputV1 } from '../workspaces/workspaceSyncAdmissionV1.js';
import { SECRET_REQUEST_ACTION_ID_V1 } from '../actions/actionIds.js';

describe('approval result delivery route availability', () => {
  it.each([
    ['target_unavailable', true],
    ['machine_offline', true],
    ['machine_unavailable', true],
    ['server_unreachable', true],
    ['RPC_TRANSPORT_UNAVAILABLE', true],
    ['RPC_METHOD_NOT_AVAILABLE', false],
    ['permission_denied', false],
    [undefined, false],
  ] as const)('classifies %s as replayable=%s', (code, expected) => {
    expect(isApprovalResultRouteUnavailableV1(code)).toBe(expected);
  });
});

const target = { kind: 'window', displayId: ':73', pid: 42, windowId: 123 } as const;

describe('admitted workspace link read-back settlement', () => {
  it('allows unknown links to settle once without granting another execution claim or changing their admitted subject', () => {
    const base = openRequest();
    const existing = ApprovalRequestV2Schema.parse({ ...base, actionId: 'workspace.sync.relationship.create',
      executionOriginV1: { ...base.executionOriginV1, actionId: 'workspace.sync.relationship.create' },
      status: 'outcome_unknown', decision: { kind: 'approve', decidedAtMs: 1 },
      execution: { executedAtMs: 2, ok: false, effectAttempted: true, errorCode: 'RPC_OUTCOME_UNKNOWN' } });
    const next = ApprovalRequestV2Schema.parse({ ...existing, status: 'failed', updatedAtMs: 3,
      execution: { executedAtMs: 2, ok: false, effectAttempted: true, errorCode: 'workspace_sync_copy_absent' } });
    expect(decideApprovalRequestTransition(existing, next)).toEqual({ ok: true, changed: true });
    expect(decideApprovalRequestTransition(existing, { ...next, status: 'executed',
      execution: { executedAtMs: 2, ok: true, effectAttempted: true, result: { relationshipId: 'link' } } })).toEqual({ ok: true, changed: true });
    expect(decideApprovalRequestTransition(existing, { ...existing, status: 'executing', execution: undefined }))
      .toMatchObject({ ok: false, errorCode: 'invalid_transition' });
    expect(decideApprovalRequestTransition(existing, { ...next, actionArgs: { changed: true } }))
      .toMatchObject({ ok: false, errorCode: 'subject_mismatch' });
    expect(decideApprovalRequestTransition(next, { ...next, status: 'outcome_unknown' }))
      .toMatchObject({ ok: false, errorCode: 'invalid_transition' });
  });
});

describe('finite original envelope settlement', () => {
  it.each(['rejected', 'canceled', 'executed', 'failed'] as const)('removes the replay envelope only on %s settlement', status => {
    const actionId = 'projects.compute.exec';
    const target = { kind: 'machine' as const, machineId: 'worker' };
    const input = { workspace: { serverId: 'home', workspaceId: 'source-ref', machineId: 'source', rootPath: '/source' },
      executable: 'echo', argv: ['private-value'], cwd: '.' };
    const envelope = { v: 1 as const, requestId: 'finite-request', target, input };
    const source = projectWorkspaceSyncAdmissionInputV1(actionId, input);
    if (!source) throw new Error('Expected the command workspace source admission');
    const open = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId, actionArgs: input, summary: 'Run command',
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
        serverId: 'home-profile', serverIdentityId: 'home', accountId: 'requester', machineId: 'worker', actionId,
        requestId: envelope.requestId, target, originalActionEnvelope: envelope,
        externalActionExecutionAuthorization: { v: 1, token: 'root', binding: { accountId: 'requester',
          authentication: { kind: 'terminal', tokenEpoch: 1 }, custodianAccountId: 'owner', serverIdentityId: 'home',
          machineId: 'worker', installationId: 'worker-installation', accountEncryptionMode: 'plain', actionId,
          requestId: envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), target,
          workspaceSyncAdmission: { relationshipId: deriveWorkspaceSyncRelationshipId(envelope.requestId),
            sourceWorkspaceRefId: source.sourceWorkspaceRefId, source: { machineId: source.sourceMachineId,
              actorAccountId: 'requester', custodianAccountId: 'requester', installationId: 'source-installation',
              role: 'manage', encryptionMode: 'plain' } },
        } } } });
    const { originalActionEnvelope: _envelope, ...settledOrigin } = open.executionOriginV1;
    expect(decideApprovalRequestTransition(open, { ...open, status: 'approved', updatedAtMs: 2,
      decision: { kind: 'approve', decidedAtMs: 2 }, executionOriginV1: settledOrigin }))
      .toMatchObject({ ok: false, errorCode: 'subject_mismatch' });
    const existing = status === 'executed' || status === 'failed' ? ApprovalRequestV2Schema.parse({ ...open,
      status: 'executing', decision: { kind: 'approve', decidedAtMs: 1 } }) : open;
    const next = ApprovalRequestV2Schema.parse({ ...settleApprovalRequestReplayInputs(existing), status, updatedAtMs: 2,
      decision: status === 'rejected' ? { kind: 'reject', decidedAtMs: 2 }
        : status === 'canceled' ? undefined : existing.decision,
      ...(status === 'executed' ? { execution: { executedAtMs: 2, ok: true, result: {} } }
        : status === 'failed' ? { execution: { executedAtMs: 2, ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' } } : {}),
    });
    expect(decideApprovalRequestTransition(existing, next)).toEqual({ ok: true, changed: true });
    expect(decideApprovalRequestTransition(existing, { ...next, executionOriginV1: existing.executionOriginV1 }))
      .toMatchObject({ ok: false, errorCode: 'subject_mismatch' });
  });
});

function openRequest(): ApprovalRequestV2 {
  return ApprovalRequestV2Schema.parse({
    v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
    createdBy: { surface: 'agent', sessionId: 'session' }, requestedSurface: 'agent',
    actionId: 'computer.target.select',
    actionArgs: { machineId: 'machine', target, access: 'use', requestedTarget: 'Editor' },
    summary: 'Choose Editor',
    executionOriginV1: {
      v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'host' },
      serverId: 'home', sessionId: 'session', actionId: 'computer.target.select', requestId: 'request',
    },
  });
}

describe('Environment binding person selection approval transition', () => {
  // A Workflow's data-role grant Ask (SEC-WORKFLOW-STEP-AUTHZ-1125, 12:15Z): the choice cannot leave the reviewed selection.
  it('refuses a data-role choice outside the reviewed binding selection', () => {
    const actionId = 'deployments.bindings.set';
    const actionArgs = { serverId: 'home', environmentId: 'environment', expectedRevision: 7,
      set: [{ purpose: 'dataRole', targetLinkId: 'data-link', role: 'write', source: { kind: 'secret', ref: 'person_selects' } }], remove: [] };
    const source = { kind: 'secret', ref: formatSharedSavedSecretRefV1('credential'), resourceRevision: 3 };
    const chosen = { ...actionArgs, set: [{ ...actionArgs.set[0]!, source }] };
    const original = openRequest();
    const existing = ApprovalRequestV2Schema.parse({ ...original, actionId, actionArgs,
      executionOriginV1: { ...original.executionOriginV1, actionId } });
    const approved = ApprovalRequestV2Schema.parse({ ...existing, status: 'approved', updatedAtMs: 2,
      decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2, narrowedInput: chosen } });
    expect(decideApprovalRequestTransition(existing, approved)).toEqual({ ok: true, changed: true });
    for (const narrowedInput of [{ ...chosen, set: [{ ...chosen.set[0]!, targetLinkId: 'other-data-link' }] },
      { ...chosen, set: [{ ...chosen.set[0]!, role: 'readOnlyPassword' }] },
      { ...chosen, set: [...chosen.set, { ...chosen.set[0]!, targetLinkId: 'other-data-link' }] }]) {
      expect(decideApprovalRequestTransition(existing, { ...approved,
        decision: { ...approved.decision!, narrowedInput } })).toMatchObject({ ok: false, errorCode: 'subject_mismatch' });
    }
  });

  it('admits only exact present-user choices without replacing the original binding patch', () => {
    const actionId = 'deployments.bindings.set';
    const actionArgs = { serverId: 'home', environmentId: 'environment', expectedRevision: 7,
      set: [{ purpose: 'variable', name: 'API_TOKEN', phase: 'runtime',
        source: { kind: 'secret', ref: 'person_selects' } }], remove: [] };
    const source = { kind: 'secret', ref: formatSharedSavedSecretRefV1('credential'), resourceRevision: 3 };
    const chosen = { ...actionArgs, set: [{ ...actionArgs.set[0]!, source }] };
    const original = openRequest();
    const existing = ApprovalRequestV2Schema.parse({ ...original, actionId, actionArgs,
      executionOriginV1: { ...original.executionOriginV1, actionId } });
    const approved = ApprovalRequestV2Schema.parse({ ...existing, status: 'approved', updatedAtMs: 2,
      decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2, narrowedInput: chosen } });
    expect(decideApprovalRequestTransition(existing, approved)).toEqual({ ok: true, changed: true });
    expect(resolveApprovalRequestExecutionInput(approved)).toEqual({ ok: true, input: chosen });
    expect(approved.actionArgs).toEqual(actionArgs);
    const invalidChoices = [actionArgs, { ...chosen, environmentId: 'foreign' },
      { ...chosen, expectedRevision: 8 }, { ...chosen, remove: [{ purpose: 'variable', name: 'OTHER', phase: 'runtime' }] },
      { ...chosen, set: [{ ...chosen.set[0]!, name: 'OTHER' }] },
      { ...chosen, set: [{ ...chosen.set[0]!, source: { ...source, ref: 'personal-secret' } }] },
      { ...chosen, set: [{ ...chosen.set[0]!, source: { ...source, resourceRevision: 0 } }] }];
    for (const narrowedInput of invalidChoices) {
      expect(decideApprovalRequestTransition(existing, { ...approved,
        decision: { ...approved.decision!, narrowedInput } })).toMatchObject({ ok: false, errorCode: 'subject_mismatch' });
    }
    expect(decideApprovalRequestTransition(existing, { ...approved,
      decision: { ...approved.decision!, authority: undefined } })).toMatchObject({ ok: false, errorCode: 'subject_mismatch' });
    expect(decideApprovalRequestTransition(approved, { ...approved, status: 'executing', updatedAtMs: 3,
      decision: { ...approved.decision!, narrowedInput: { ...chosen, expectedRevision: 8 } } }))
      .toMatchObject({ ok: false, errorCode: 'subject_mismatch' });
  });
});

describe('open decision readability', () => {
  it('settles a contributed Session approval using its bound target without retaining the invocation', () => {
    const base = openRequest();
    const actionId = 'action.invoke';
    const open = ApprovalRequestV2Schema.parse({ ...base, actionId,
      actionArgs: { action: { pluginId: 'example.links', localId: 'link' },
        input: { sessionId: 'reviewed-session', description: 'Private invocation description' } },
      executionOriginV1: { ...base.executionOriginV1, actionId, sessionTargetsV1: {
        actionId, field: 'input.sessionId', targets: [{ serverId: 'home', sessionId: 'reviewed-session' }], selector: false,
      } } });
    const receipt = ApprovalRequestV2Schema.parse({ ...settleApprovalRequestReplayInputs(open),
      status: 'rejected', updatedAtMs: 2, decision: { kind: 'reject', decidedAtMs: 2 } });
    expect(receipt.executionOriginV1.sessionTargetsV1).toEqual(open.executionOriginV1.sessionTargetsV1);
    expect(decideApprovalRequestTransition(open, receipt)).toEqual({ ok: true, changed: true });
    expect(JSON.stringify(receipt)).not.toContain('Private invocation description');
    expect(ApprovalRequestV2Schema.safeParse({ ...open, actionArgs: receipt.actionArgs }).success).toBe(false);
  });

  it('keeps only the runner binding in an unanswered Session-secret receipt', () => {
    const base = openRequest();
    const actionId = SECRET_REQUEST_ACTION_ID_V1;
    const actionArgs = { purpose: 'Private request purpose', delivery: { kind: 'session_commands', variable: 'API_TOKEN' } };
    const open = ApprovalRequestV2Schema.parse({ ...base, actionId, actionArgs, preview: {
      actionId, actionArgs, sessionSecretRequestInstance: 'runner',
    }, approval: { flow: 'deferred', result: 'required' },
      executionOriginV1: { ...base.executionOriginV1, actionId, accountId: 'account', machineId: 'machine' } });
    const failed = { ...settleApprovalRequestReplayInputs(open), status: 'failed', updatedAtMs: 2,
      execution: { executedAtMs: 2, ok: false, effectAttempted: false,
        errorCode: 'target_unavailable', error: 'target_unavailable' } } as const;
    expect(ApprovalRequestV2Schema.parse(JSON.parse(JSON.stringify(failed)))).toEqual(failed);
    expect(decideApprovalRequestTransition(open, failed, { expectedStatus: 'open' })).toEqual({ ok: true, changed: true });
    expect(JSON.stringify(failed)).not.toContain('Private request purpose');
    expect(JSON.stringify(failed)).toContain('runner');
  });

  it('settles only the exact, still-open Session secret request without an approval decision', () => {
    const actionId = SECRET_REQUEST_ACTION_ID_V1;
    const actionArgs = { purpose: 'Read an authorized test value', delivery: { kind: 'session_commands', variable: 'API_TOKEN' } };
    const preview = { actionId, actionArgs, confidentialInputs: { kind: 'action_inputs', paths: ['value'] }, sessionSecretRequestInstance: 'runner' };
    const base = openRequest();
    const open = ApprovalRequestV2Schema.parse({ ...base, actionId, actionArgs,
      approval: { flow: 'deferred', result: 'required' }, preview,
      executionOriginV1: { ...base.executionOriginV1, actionId, accountId: 'account', machineId: 'machine' } });
    const failed = { ...settleApprovalRequestReplayInputs(open), status: 'failed', updatedAtMs: 2,
      execution: { executedAtMs: 2, ok: false, effectAttempted: false, errorCode: 'target_unavailable', error: 'target_unavailable' } } as const;
    const options = { expectedStatus: 'open' } as const;
    expect(ApprovalRequestV2Schema.safeParse(failed).success).toBe(true);
    expect(decideApprovalRequestTransition(open, failed, options)).toEqual({ ok: true, changed: true });
    expect(decideApprovalRequestTransition(open, { ...failed, preview: { ...preview, sessionSecretRequestInstance: 'other-runner' } }, options))
      .toMatchObject({ ok: false, errorCode: 'subject_mismatch' });
    expect(ApprovalRequestV2Schema.safeParse({ ...base, status: failed.status, execution: failed.execution }).success).toBe(false);
    const approved = ApprovalRequestV2Schema.parse({ ...open, status: 'approved', updatedAtMs: 2,
      decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2 } });
    expect(decideApprovalRequestTransition(approved, failed, options)).toMatchObject({ ok: false, errorCode: 'invalid_transition' });
  });

  it('refuses an Approve that the stored-request reader would reject, such as one claimed past pending checks', () => {
    const existing = ApprovalRequestV2Schema.parse({ ...openRequest(),
      automaticChecks: createApprovalAutomaticChecksV1({ status: 'ready', subjects: [], before: [], after: [] }, true) });
    const decision = { kind: 'approve', authority: 'present_user', decidedAtMs: 2 } as const;
    const pastPendingChecks = { ...existing, status: 'approved', updatedAtMs: 2, decision } as const;
    expect(ApprovalRequestV2Schema.safeParse(pastPendingChecks).success).toBe(false);
    expect(decideApprovalRequestTransition(existing, pastPendingChecks)).toMatchObject({ ok: false, errorCode: 'invalid_transition' });
    const settled = ApprovalRequestV2Schema.parse({ ...pastPendingChecks,
      automaticChecks: { ...existing.automaticChecks!, phase: 'passed', humanDecision: decision } });
    expect(decideApprovalRequestTransition(existing, settled)).toEqual({ ok: true, changed: true });
  });

  it.each(['rejected', 'canceled'] as const)('lets a person settle an open retired Publish Ask as %s', status => {
    const original = openRequest();
    const existing = HistoricalPublishApprovalRequestV2Schema.parse({ ...original, actionId: RETIRED_DEPLOYMENT_PUBLISH_ACTION_ID_V1,
      executionOriginV1: { ...original.executionOriginV1, actionId: RETIRED_DEPLOYMENT_PUBLISH_ACTION_ID_V1 } });
    const next = { ...existing, status, updatedAtMs: 2,
      ...(status === 'rejected' ? { decision: { kind: 'reject', decidedAtMs: 2 } } : {}) } as const;
    expect(StoredApprovalRequestSchema.safeParse(next).success).toBe(true);
    expect(decideApprovalRequestTransition(existing, next)).toEqual({ ok: true, changed: true });
  });
});

describe('computer selection approval transition', () => {
  it('does not widen see-only access while approving a target choice', () => {
    const existing = openRequest();
    existing.actionArgs = { machineId: 'machine', target, access: 'see', requestedTarget: 'Editor' };
    expect(decideApprovalRequestTransition(existing, {
      ...existing, status: 'approved', updatedAtMs: 2,
      decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user',
        narrowedInput: { ...existing.actionArgs as object, access: 'use' } },
    })).toMatchObject({ ok: false, errorCode: 'subject_mismatch' });
  });
  it.each([
    { target: { ...target, windowId: 456 }, access: 'use' },
    { target, access: 'see' },
  ])('admits only the human target/access edit at open -> approved: %j', selection => {
    const existing = openRequest();
    const approved: ApprovalRequestV2 = {
      ...existing, status: 'approved', updatedAtMs: 2,
      decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user',
        narrowedInput: { ...existing.actionArgs as object, ...selection } },
    };
    expect(decideApprovalRequestTransition(existing, approved)).toEqual({ ok: true, changed: true });
    expect(decideApprovalRequestTransition(existing, {
      ...approved, decision: { ...approved.decision!, authority: undefined },
    })).toMatchObject({ ok: false, errorCode: 'subject_mismatch' });
    for (const edit of [
      { machineId: 'foreign' }, { requestedTarget: 'Forged suggestion' }, { access: 'all' },
    ]) {
      expect(decideApprovalRequestTransition(existing, {
        ...approved, decision: { ...approved.decision!,
          narrowedInput: { ...approved.decision!.narrowedInput as object, ...edit } },
      })).toMatchObject({ ok: false, errorCode: 'subject_mismatch' });
    }
    expect(decideApprovalRequestTransition(approved, {
      ...approved, status: 'executing', updatedAtMs: 3,
      decision: { ...approved.decision!, narrowedInput: {
        ...approved.decision!.narrowedInput as object, target: { ...target, windowId: 789 },
      } },
    })).toMatchObject({ ok: false, errorCode: 'subject_mismatch' });
    expect(decideApprovalRequestTransition(existing, {
      ...approved, actionArgs: { ...existing.actionArgs as object, ...selection },
    })).toMatchObject({ ok: false, errorCode: 'subject_mismatch' });
  });
});

describe('settled storage proposal retry receipts', () => {
  const first = PileApplyResultV1Schema.parse({ batchId: 'first', mode: 'trash', inTrashBytes: 0,
    freedBytes: 0, trashEntryIds: [], outcomes: [{ itemId: 'item', status: 'failed', reason: { code: 'operation_failed' } }] });
  const retry = PileApplyResultV1Schema.parse({ batchId: 'retry', mode: 'trash', inTrashBytes: 4096,
    freedBytes: 0, trashEntryIds: ['retry-entry'], outcomes: [{ itemId: 'item', status: 'moved' }] });
  function executed(): ApprovalRequestV2 {
    const base = openRequest();
    const actionId = 'machines.storage.trash.move' as const;
    return ApprovalRequestV2Schema.parse({ ...base, actionId,
      actionArgs: { machineId: 'machine', items: [{ ref: { itemId: 'item', path: '/cache/item',
        identity: { dev: '1', ino: '2', kind: 'file' }, collectedAt: 1,
        collectedBy: { accountId: 'account', kind: 'agent' } }, expect: 'checked', claimedVerdict: 'safe' }] },
      executionOriginV1: { ...base.executionOriginV1, actionId }, status: 'executed', updatedAtMs: 3,
      decision: { kind: 'approve', decidedAtMs: 2 }, execution: { executedAtMs: 3, ok: true, result: first } });
  }
  it('keeps only failed Storage references and refuses unrelated retry receipts', () => {
    const historical = executed();
    const requested = historical.actionArgs as { machineId: string; items: readonly { ref: { itemId: string; path: string } }[] };
    const original = requested.items[0]!;
    const unrelated = { ...original, ref: { ...original.ref, itemId: 'unselected', path: '/private/unselected' } };
    const moved = { ...original, ref: { ...original.ref, itemId: 'moved', path: '/private/moved' } };
    const executing = ApprovalRequestV2Schema.parse({ ...historical, status: 'executing', execution: undefined,
      actionArgs: { ...requested, items: [original, unrelated, moved], goalBytes: 100 },
      executionOriginV1: { ...historical.executionOriginV1, machineId: requested.machineId },
      preview: { note: 'private preview' },
      decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user',
        narrowedInput: { machineId: requested.machineId, items: [original, moved], goalBytes: 100 } } });
    const result = PileApplyResultV1Schema.parse({ ...first, outcomes: [...first.outcomes,
      { itemId: 'moved', status: 'moved' }, { itemId: 'unselected', status: 'failed' }] });
    const receipt = ApprovalRequestV2Schema.parse(projectSettledApprovalExecution({
      request: executing, actionId: 'machines.storage.trash.move', exec: { ok: true, result },
      dispatchEffectAttempted: true, executedAtMs: 3,
    }).request);
    expect(decideApprovalRequestTransition(executing, receipt)).toEqual({ ok: true, changed: true });
    expect(receipt.settledReceiptV1).toEqual({ storageRetryRefs: [{ itemId: 'item', path: '/cache/item' }] });
    expect(receipt.actionArgs).toBeNull();
    expect(receipt.decision?.narrowedInput).toBeNull();
    expect(receipt.preview).toBeUndefined();
    expect(decideApprovalRequestTransition(receipt, { ...receipt, updatedAtMs: 4, storageRetryResults: [retry] }))
      .toEqual({ ok: true, changed: true });
    expect(decideApprovalRequestTransition(receipt, { ...receipt, updatedAtMs: 4, storageRetryResults: [
      { ...retry, outcomes: [{ itemId: 'unselected', status: 'moved' }] },
    ] })).toMatchObject({ ok: false, errorCode: 'subject_mismatch' });
  });
  it('admits an append-only strict retry result for an initially failed item without rewriting the execution', () => {
    const existing = executed();
    const next = { ...existing, updatedAtMs: 4, storageRetryResults: [retry] };
    expect(ApprovalRequestV2Schema.safeParse(next).success).toBe(true);
    expect(decideApprovalRequestTransition(existing, next)).toEqual({ ok: true, changed: true });
    expect(decideApprovalRequestTransition(next, next)).toEqual({ ok: true, changed: false });
    for (const edit of [{ actionArgs: {} }, { execution: { ...existing.execution!, result: retry } },
      { status: 'executing' as const }, { storageRetryResults: [] }]) {
      expect(decideApprovalRequestTransition(next, { ...next, ...edit }).ok).toBe(false);
    }
  });
  it('rejects malformed, unrelated, duplicate and already-successful retry correlation', () => {
    const existing = executed();
    for (const result of [
      { ...retry, batchId: first.batchId },
      { ...retry, outcomes: [{ itemId: 'foreign', status: 'moved' }] },
      { ...retry, trashEntryIds: undefined },
      { ...retry, extraAuthority: true },
    ]) {
      const next = { ...existing, updatedAtMs: 4, storageRetryResults: [result] };
      expect(ApprovalRequestV2Schema.safeParse(next).success).toBe(false);
      expect(decideApprovalRequestTransition(existing, next as ApprovalRequestV2).ok).toBe(false);
    }
    const settled = { ...existing, updatedAtMs: 4, storageRetryResults: [retry] };
    expect(decideApprovalRequestTransition(settled, { ...settled, updatedAtMs: 5,
      storageRetryResults: [retry, { ...retry, batchId: 'another', trashEntryIds: ['another-entry'] }] }).ok).toBe(false);
    expect(ApprovalRequestV2Schema.safeParse({ ...openRequest(), storageRetryResults: [retry] }).success).toBe(false);
  });
  it('retains a failed retry before admitting a later successful retry for the same item', () => {
    const existing = executed();
    const failedRetry = PileApplyResultV1Schema.parse({ ...first, batchId: 'retry-failed' });
    const failed = ApprovalRequestV2Schema.parse({ ...existing, updatedAtMs: 4, storageRetryResults: [failedRetry] });
    const succeeded = ApprovalRequestV2Schema.parse({ ...failed, updatedAtMs: 5, storageRetryResults: [failedRetry, retry] });
    expect(decideApprovalRequestTransition(existing, failed)).toEqual({ ok: true, changed: true });
    expect(decideApprovalRequestTransition(failed, succeeded)).toEqual({ ok: true, changed: true });
    expect(decideApprovalRequestTransition(failed, { ...succeeded, storageRetryResults: [retry] }).ok).toBe(false);
  });
});
