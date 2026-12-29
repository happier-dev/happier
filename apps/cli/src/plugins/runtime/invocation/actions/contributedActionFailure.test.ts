import { describe, expect, it } from 'vitest';
import { projectContributedActionFailure } from './contributedActionFailure';

describe('projectContributedActionFailure', () => {
  it('preserves host schema diagnostics across the public failure boundary', () => {
    const failure = {
      errorCode: 'plugin_action_input_schema_invalid',
      error: 'plugin_action_input_schema_invalid',
      details: { issues: [{ path: ['resource'], code: 'const' }] },
    };
    expect(projectContributedActionFailure(failure).details).toEqual(failure.details);
  });
});

import { projectStructuredMessageActionFailure, contributedActionFailureResult } from './contributedActionFailure';
it('retains authored cause and correlation through immediate and retained daemon refusals', () => {
  const failure = { errorCode: 'credential_scope_denied', error: 'Choose another credential',
    data: { details: { requestId: 'daemon-refusal', effectAttempted: false },
      failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: null, httpStatus: null },
      remediation: { kind: 'retry' } } } as const;
  const projected = projectStructuredMessageActionFailure(failure);
  expect(projected).toMatchObject({ ok: false, code: failure.errorCode, requestId: 'daemon-refusal', effectAttempted: false,
    failureCause: failure.data.failureCause, remediation: failure.data.remediation });
  const retained = contributedActionFailureResult.read(projected);
  expect(retained).toMatchObject({ errorCode: failure.errorCode, data: failure.data });
});

it.each<Readonly<Record<string, string>>>([
  { code: 'target_unavailable', reason: 'caller_workspace_unavailable' },
  { code: 'target_unavailable', reason: 'profile_unavailable', name: 'Release checklist' },
  // Platform refusals also name the Agent and platform fact; the reason stays.
  { code: 'target_unavailable', reason: 'platform_unsupported', agentId: 'codex', platformReason: 'os' },
])('carries a nested Start refusal reason to the approval record (%o)', async (refusal) => {
  const { projectApprovalExecutionFailureV2 } = await import('@happier-dev/protocol/approvals/approvalExecutionFailure');
  // The nested workflow.run.start refusal, as the plugin services rethrow it to the handler.
  const failure = projectContributedActionFailure({ errorCode: 'target_unavailable', error: 'target_unavailable',
    data: { details: refusal } });
  expect(failure.details).toEqual(refusal);
  const { ApprovalRequestV2Schema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
  const actionId = 'teams.credentials.create';
  const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
    createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId, actionArgs: {}, summary: 'Start',
    executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
      serverId: 'home', accountId: 'owner', machineId: 'machine', actionId, requestId: 'panel-start' } });
  const { name: _name, ...storedDetails } = refusal;
  expect(projectApprovalExecutionFailureV2({ request, failure, executedAtMs: 2 }).details).toEqual(storedDetails);
});
