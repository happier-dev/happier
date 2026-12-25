import { describe, expect, it } from 'vitest';

import { buildActionExecuteResultFromRecordedApprovalExecution, buildApprovalOriginSettlement, classifyApprovalExecutionOriginCurrentness, projectSettledApprovalExecution } from './approvalResults.js';
import { ApprovalRequestV2Schema } from '../../approvals/approvalRequestV1.js';
import type { ActionExecuteResult } from './types.js';
import { ApprovalRequestPublicReadSchema } from '../../approvals/approvalRequestPublicRead.js';
import { projectApprovalRequestForPublicRead } from '../actionApprovalPresentation.js';

describe('recorded target Action results', () => {
  it('names unavailable live-only custody instead of returning a redacted receipt as Action output', () => {
    const actionId = 'connectedServices.authentication.beginConnect';
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'executed', createdAtMs: 1, updatedAtMs: 2,
      createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId, actionArgs: {}, summary: 'Connect',
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
        serverId: 'home', actionId, requestId: 'connect' },
      decision: { kind: 'approve', decidedAtMs: 2 },
      execution: { executedAtMs: 2, ok: true, result: { redacted: true } } });
    expect(buildActionExecuteResultFromRecordedApprovalExecution(request))
      .toMatchObject({ ok: false, errorCode: 'approval_result_held' });
    const publicRead = ApprovalRequestPublicReadSchema.parse(projectApprovalRequestForPublicRead(request));
    expect(buildActionExecuteResultFromRecordedApprovalExecution(publicRead))
      .toMatchObject({ ok: false, errorCode: 'approval_result_held' });
    expect(buildActionExecuteResultFromRecordedApprovalExecution({ ...request, status: 'failed',
      execution: { executedAtMs: 2, ok: false, errorCode: 'connected_account_service_unavailable', error: 'unavailable' } }))
      .toMatchObject({ ok: false, errorCode: 'connected_account_service_unavailable' });
  });

  it.each([true, false])('retains credential-use evidence from a public target receipt (ok: %s)', ok => {
    const operationCredentialUses = [{ v: 1, kind: 'connected_account', label: 'Personal GitHub',
      owner: { kind: 'account', accountId: 'alice' }, service: { pluginId: 'example.service', localId: 'github' },
      why: { kind: 'purpose_binding', purpose: { consumer: { pluginId: 'example.worker', localId: 'publish' },
        purpose: 'repository-write' }, target: 'account' }, currentness: { kind: 'current_at_materialization' } }];
    const outcome = ok ? { ok: true, result: { published: true } }
      : { ok: false, errorCode: 'publish_failed', error: 'publish_failed' };
    const request = ApprovalRequestPublicReadSchema.parse({ v: 1, kind: 'plugin_target_action',
      qualifiedActionId: 'example.worker/actions/publish', input: {}, status: ok ? 'executed' : 'failed',
      createdAtMs: 1, updatedAtMs: 2, createdBy: { surface: 'cli' }, requestedSurface: 'cli',
      sourceCustody: { kind: 'development', registeredRootId: 'fixture-root' },
      policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary: 'Publish',
      decision: { kind: 'approve', decidedAtMs: 2 },
      execution: { ...outcome, executedAtMs: 2, effectAttempted: true, operationCredentialUses } });
    expect(buildActionExecuteResultFromRecordedApprovalExecution(request))
      .toEqual({ ...outcome, ...(!ok ? { effectAttempted: true } : {}), operationCredentialUses });
  });
});

describe('approval origin currentness diagnostics', () => {
  it('does not turn a checker without a reason into an origin-not-current fact', async () => {
    expect(await classifyApprovalExecutionOriginCurrentness({ check: async () => false }))
      .toMatchObject({ status: 'read_failed', failure: { errorCode: 'approval_context_unavailable' } });
    expect(await classifyApprovalExecutionOriginCurrentness({ check: async report => {
      report('credential_changed'); return false;
    } })).toEqual({ status: 'stale', reason: 'credential_changed' });
    expect(await classifyApprovalExecutionOriginCurrentness({ check: async () => true }))
      .toEqual({ status: 'current' });
  });

  it('keeps secrets out of the failure a refused or failed read stores', async () => {
    const secret = 'made-up-token-0123456789abcdef';
    const currentness = await classifyApprovalExecutionOriginCurrentness({
      check: async () => { throw new Error(`Home read failed: Authorization: Bearer ${secret}`); } });
    if (currentness.status !== 'read_failed') throw new Error(`Unexpected ${currentness.status}`);
    const failure = buildApprovalOriginSettlement({ currentness, hasRequesterConfirmation: false, endsWhenStale: () => true });
    expect(failure.error).toContain('Home read failed');
    expect(JSON.stringify(failure)).not.toContain(secret);
  });
});


describe('settled approval effect evidence', () => {
  it('retains a pixel-free Computer capture receipt while returning the live frame', () => {
    const actionId = 'computer.capture';
    const target = { kind: 'display', displayId: 'display-1' };
    const actionArgs = { machineId: 'machine', target, sourceId: 'source' };
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'executing', createdAtMs: 1, updatedAtMs: 2,
      createdBy: { surface: 'system' }, requestedSurface: 'voice', actionId, actionArgs, summary: 'Capture',
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'voice', caller: { kind: 'host' },
        serverId: 'home', accountId: 'requester', actionId, requestId: 'capture' },
      decision: { kind: 'approve', decidedAtMs: 2 } });
    const receipt = { status: 'captured', target, sourceId: 'source', captureId: 'capture',
      geometry: { captureWidth: 40, captureHeight: 30, nativeWidth: 80, nativeHeight: 60,
        originX: 0, originY: 0, scaleX: 2, scaleY: 2, crop: { x: 0, y: 0, width: 80, height: 60 } } };
    const exec = { ok: true as const, result: { ...receipt, frame: { mimeType: 'image/png', base64: 'cG5n' } } };
    const settled = projectSettledApprovalExecution({ request, actionId, exec, dispatchEffectAttempted: true, executedAtMs: 3 });
    expect(settled.exec).toEqual(exec);
    expect(settled.request.execution).toEqual({ ok: true, executedAtMs: 3, result: receipt });
    expect(buildActionExecuteResultFromRecordedApprovalExecution(settled.request)).toEqual({ ok: true, result: receipt });
  });

  it('retains the native resize outcome through approval settlement and recorded replay', () => {
    const actionId = 'machines.managed.resize';
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'executing', createdAtMs: 1, updatedAtMs: 2,
      createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId,
      actionArgs: { homeId: 'home', managedId: 'managed', size: { memoryBytes: 4 * 1024 ** 3 } }, summary: 'Resize',
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
        serverId: 'home', accountId: 'owner', actionId, requestId: 'resize' },
      decision: { kind: 'approve', decidedAtMs: 2 } });
    // Replay150 reached the requested size but Lima restart exited nonzero.
    const exec: ActionExecuteResult = { ok: true, result: {
      result: { kind: 'unknown', code: 'lima_start_failed', nativeCause: {
        localCause: 'native_command_failed', command: 'restart', exitCode: 1, stderr: 'Guest agent unavailable',
      } },
      observation: { observedAt: 3, availability: 'present', power: 'running', storage: 'retained',
        size: { memoryBytes: 4 * 1024 ** 3 } },
    } };
    const settled = projectSettledApprovalExecution({ request, actionId, exec, dispatchEffectAttempted: true, executedAtMs: 3 });
    expect(settled.exec).toEqual(exec);
    expect(settled.request.status).toBe('executed');
    expect(buildActionExecuteResultFromRecordedApprovalExecution(settled.request)).toEqual(exec);
  });

  it('names why an approved second opinion asked nobody and keeps what it already did', () => {
    const actionId = 'discussion.second_opinion.start';
    const source = { kind: 'session', message: { kind: 'session', session: { serverId: 'home', sessionId: 'source' }, messageId: 'answer' } };
    const discussion = { serverId: 'home', discussionId: 'discussion' };
    const preview = { source, sourceContentReady: true, sourceAudienceAccountIds: ['owner'], discussionAudienceAccountIds: ['owner'],
      missingDiscussionSourceAccountIds: [], discussionDisclosure: { ok: true }, canGrantSource: true, reviewers: [] };
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'executing', createdAtMs: 1, updatedAtMs: 2,
      createdBy: { surface: 'agent' }, requestedSurface: 'agent', actionId, summary: 'Ask', actionArgs: { intent: 'ask', title: 'Release',
        question: 'Is this right?', source, reviewers: [{ selection: { kind: 'session', session: { serverId: 'home', sessionId: 'reviewer' } } }],
        retry: { creationLocalId: 'create', quoteLocalId: 'quote', questionLocalId: 'ask' }, confirmedPreview: preview },
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'agent', caller: { kind: 'host' },
        serverId: 'home', accountId: 'owner', actionId, requestId: 'ask' },
      decision: { kind: 'approve', decidedAtMs: 2 } });
    const settle = (result: unknown) => {
      const { request: settled } = projectSettledApprovalExecution({ request, actionId, exec: { ok: true, result }, dispatchEffectAttempted: true, executedAtMs: 3 });
      return { status: settled.status, recorded: buildActionExecuteResultFromRecordedApprovalExecution(ApprovalRequestV2Schema.parse(settled)) };
    };
    const changed = { status: 'preview_changed', preview, grantedAccountIds: [] };
    expect(settle(changed)).toMatchObject({ status: 'failed',
      recorded: { ok: false, errorCode: 'preview_changed', effectAttempted: false, details: changed } });
    const stopped = { status: 'pending', stage: 'ask', errorCode: 'discussion_post_denied', grantedAccountIds: ['helper'], discussion };
    expect(settle(stopped)).toMatchObject({ status: 'failed', recorded: { ok: false, errorCode: 'discussion_post_denied', details: stopped } });
    expect(settle({ status: 'pending', stage: 'create', errorCode: 'outcome_unknown', grantedAccountIds: [] })).toMatchObject({
      status: 'outcome_unknown', recorded: { ok: false, errorCode: 'outcome_unknown' } });
    const asked = { status: 'asked', mode: 'ask', discussion, messageRef: { kind: 'discussion', discussion, messageId: 'message' }, grantedAccountIds: [] };
    expect(settle(asked)).toEqual({ status: 'executed', recorded: { ok: true, result: asked } });
  });

  it.each([
    { exec: { ok: true, result: { ok: false, error: 'source_unavailable', effectAttempted: false } }, status: 'failed', attempted: false },
    { exec: { ok: true, result: { ok: false, error: 'source_conflict' } }, status: 'failed', attempted: undefined },
    { exec: { ok: true, result: { ok: true, sourceId: 'source', revision: 2 } }, status: 'executed', attempted: undefined },
    { exec: { ok: false, errorCode: 'source_unavailable', error: 'source_unavailable', effectAttempted: true }, status: 'failed', attempted: true },
    { exec: { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' }, status: 'outcome_unknown', attempted: undefined },
    { actionId: 'settings.get', exec: { ok: true, result: { ok: false, error: 'opaque-setting-value' } }, status: 'executed', attempted: undefined },
  ] satisfies ReadonlyArray<{ actionId?: 'settings.get'; exec: ActionExecuteResult; status: string; attempted: boolean | undefined }>)
  ('retains $status with effectAttempted=$attempted', ({ exec, status, attempted, ...testCase }) => {
    const actionId = ('actionId' in testCase ? testCase.actionId : undefined) ?? 'projects.sources.delete';
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'executing', createdAtMs: 1, updatedAtMs: 2,
      createdBy: { surface: 'system' }, requestedSurface: 'ui', actionId,
      actionArgs: actionId === 'settings.get' ? {} : { serverId: 'home', sourceId: 'source', expectedRevision: 1 }, summary: 'Review action',
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'ui', caller: { kind: 'host' },
        serverId: 'home', accountId: 'owner', actionId, requestId: 'delete' },
      decision: { kind: 'approve', decidedAtMs: 2 } });
    const settled = projectSettledApprovalExecution({ request, actionId, exec, dispatchEffectAttempted: true, executedAtMs: 3 });
    expect(settled.request).toMatchObject({ status, execution: { ok: status === 'executed' } });
    if (attempted === undefined) expect(settled.request.execution).not.toHaveProperty('effectAttempted');
    else expect(settled.request.execution).toHaveProperty('effectAttempted', attempted);
    expect(settled.exec.ok).toBe(status === 'executed');
  });
});
