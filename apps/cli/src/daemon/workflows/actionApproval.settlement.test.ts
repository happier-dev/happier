import { describe, expect, it } from 'vitest';
import { ApprovalRequestPublicReadSchema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { GITHUB_CONVERSATION_COMMENT_CREATE_ACTION_ID_V1 } from '../../../../../packages/protocol/src/workflows/workflowEffectActionIdsV1';
import { readWorkflowActionApprovalSettlement } from './actionApproval';

describe('admitted Workflow receipt settlement', () => {
  it.each([
    { changed: 'none' }, { changed: 'run' }, { changed: 'invocation' }, { changed: 'receipt' },
    { changed: 'none', comment: 'applied' }, { changed: 'none', comment: 'failed' },
    { changed: 'none', comment: 'uncertain' },
  ] as const)('settles the admitted receipt ($changed changed, comment=$comment)', async ({ changed, ...variant }) => {
    const comment = 'comment' in variant ? variant.comment : undefined;
    const actionId = comment ? GITHUB_CONVERSATION_COMMENT_CREATE_ACTION_ID_V1 : 'example.workflow/actions/update';
    const failure = { class: 'permission', code: 'github_request_denied', detail: 'GitHub refused access' };
    const result = comment === undefined ? { updated: true }
      : comment === 'applied' ? { kind: comment, effect: 'changed', comment: { id: 'comment-id', body: 'posted' } }
        : { kind: comment, failure };
    const runId = 'admitted-run';
    const actionRequestId = `${runId}/admitted-invocation/0`;
    // Public Artifact reads carry recorded outcome and attribution, without private replay custody.
    const request = ApprovalRequestPublicReadSchema.parse({ v: 1, kind: 'plugin_target_action',
      status: 'executed', createdAtMs: 1, updatedAtMs: 3, createdBy: { surface: 'agent' },
      requestedSurface: 'agent', summary: 'Update', qualifiedActionId: actionId,
      input: {}, secretInputPaths: [], sourceCustody: { kind: 'development', registeredRootId: 'root' },
      policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64),
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
        serverId: 'home', serverIdentityId: 'home-identity', accountId: 'owner', machineId: 'machine',
        actionId: 'action.invoke', requestId: changed === 'invocation' ? `${runId}/other/0` : actionRequestId,
        caller: { kind: 'workflowRun', runId: changed === 'run' ? 'other-run' : runId,
          authorization: { principal: { kind: 'api', accountId: 'owner', principalId: 'owner', credentialId: 'old-pat' },
            admittedPermissionCeiling: 'default' } } },
      decision: { kind: 'approve', decidedAtMs: 2 },
      execution: { executedAtMs: 3, ok: true, effectAttempted: true, result },
    });
    const settled = await readWorkflowActionApprovalSettlement({ runId, execution: {
      kind: 'action', actionId, actionRequestId,
      localInputId: 'input', input: {}, output: {
        kind: 'approval_request_created', artifactId: 'admitted-receipt', actionId: 'action.invoke' },
    }, read: async () => ({ artifactId: changed === 'receipt' ? 'other-receipt' : 'admitted-receipt', request }) });
    expect(settled).toEqual(changed !== 'none' ? { kind: 'unresolved', code: 'approval_unavailable' }
      : comment === 'failed' ? { kind: 'failed', code: failure.code, message: failure.detail, result }
        : comment === 'uncertain' ? { kind: 'outcome_uncertain', code: failure.code }
          : { kind: 'completed', result });
  });
});
