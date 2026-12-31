import { expect, it } from 'vitest';
import { readApprovalExecutionFailure } from '../approvals/approvalExecutionFailure.js';
import { ApprovalRequestV2Schema, StoredApprovalRequestSchema } from '../approvals/approvalRequestV1.js';
import { projectSettledApprovalExecution } from './executor/approvalResults.js';
import { isApiTokenGrantActionAllowedV1 } from '../auth/apiTokenGrant.js';
import { API_TOKEN_FULL_GRANT_V1 } from '../auth/apiTokenGrantSchemaV1.js';
import { readWorkflowActionOutputRefusalV1 } from '../workflows/workflowActionOutputRefusalV1.js';
import { readExplicitActionApprovalPreferenceFromSettingsV1 } from './actionApprovalPreference.js';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from './actionSettings.js';
import { getActionSpec } from './actionSpecs.js';
import { buildApprovalPreviewSummary } from './executor/approvalPreparation.js';
import { SCM_COMMIT_CREATE_FOR_FILES_ACTION_ID_V1, SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1, writesScmPersonNameV1 } from './actionIds.js';

const prId = SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1;
const commitId = SCM_COMMIT_CREATE_FOR_FILES_ACTION_ID_V1;
const request = {
  cwd: '/repo', baseCommit: 'a'.repeat(40), baseBranch: 'reviewed-branch', title: 'Update map',
  files: [{ path: 'added.md', content: 'new', expectedHash: null },
    { path: 'obsolete.md', content: null, expectedHash: 'b'.repeat(64) }],
};

it('keeps current-branch file writes out of a pull-request token', () => {
  const grant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: ['scm_pull_request' as const], ids: [] } };
  expect(isApiTokenGrantActionAllowedV1(grant, prId)).toBe(true);
  expect(getActionSpec(prId).inputSchema.safeParse({ ...request, destination: 'currentBranch' }).success).toBe(false);
  expect(isApiTokenGrantActionAllowedV1(grant, commitId)).toBe(false);
  expect(isApiTokenGrantActionAllowedV1({ ...grant, actions: { families: ['scm_git'], ids: [] } }, commitId)).toBe(true);
});

it('keeps a saved pull-request waiver separate from approval for current-branch writes', () => {
  const saved = setActionApprovalOverride({
    settings: normalizeActionsSettingsV1({ v: 1 }), actionId: prId, surface: 'mcp', approvalRequired: false,
  });
  const settings = normalizeActionsSettingsV1(saved);
  expect(readExplicitActionApprovalPreferenceFromSettingsV1(prId, settings, { surface: 'mcp' })).toBe(false);
  const commit = getActionSpec(commitId);
  const ordinary = getActionSpec('scm.commit.create');
  expect(commit).toMatchObject({
    approval: ordinary.approval, approvalPolicy: ordinary.approvalPolicy, safety: ordinary.safety,
    workspaceWrite: ordinary.workspaceWrite, surfaces: ordinary.surfaces, sideEffectClass: ordinary.sideEffectClass,
    localRepository: ordinary.localRepository, memberFolderWrite: ordinary.memberFolderWrite,
  });
  expect(commit.hostingCredentials).toBe(ordinary.hostingCredentials);
  expect(writesScmPersonNameV1(commit.id, request)).toBe(true);
  expect(readExplicitActionApprovalPreferenceFromSettingsV1(commit.id, settings, { surface: 'mcp' })).toBeUndefined();
});

it('previews the target branch, file count and removal count of a direct commit', () => {
  const commit = getActionSpec(commitId);
  expect(buildApprovalPreviewSummary(commit, request)).toMatch(/2 files.*reviewed-branch.*1 file/);
});

it('includes the number of files and removals in a pull-request review', () => {
  const input = { ...request, branchName: 'changes', files: request.files.map(({ path, content }) => ({ path, content })) };
  expect(buildApprovalPreviewSummary(getActionSpec(prId), input)).toMatch(/2 files.*1 file/);
});

it('accepts commit identity through both Action input contracts', () => {
  const gitIdentity = { name: 'Map Author', email: 'map@example.invalid' };
  const input = { ...request, gitIdentity, branchName: 'changes',
    files: request.files.map(({ path, content }) => ({ path, content })) };
  expect(getActionSpec(prId).inputSchema.parse(input)).toMatchObject({ gitIdentity });
  expect(getActionSpec(commitId).inputSchema.parse({ ...request, gitIdentity })).toMatchObject({ gitIdentity });
});

it.each([
  { actionId: commitId, stage: 'commit', errorCode: 'COMMIT_HOOK_FAILED' },
  { actionId: prId, stage: 'pullRequest', errorCode: 'FEATURE_UNSUPPORTED' },
])('settles an approved $actionId partial result as failed and retains the written paths', ({ actionId, stage, errorCode }) => {
  const actionArgs = actionId === commitId ? request : { ...request, branchName: 'changes',
    files: request.files.map(({ path, content }) => ({ path, content })) };
  const approval = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
    createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId, actionArgs, summary: 'Save reviewed files',
    executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
      serverId: 'home', accountId: 'account', machineId: 'machine', actionId, requestId: 'request' } });
  const result = { kind: 'partial', stage, errorCode, writtenPaths: ['added.md', 'obsolete.md'] };
  const settled = projectSettledApprovalExecution({ request: approval, actionId, exec: { ok: true, result },
    dispatchEffectAttempted: true, executedAtMs: 3 });
  expect(settled.request.status).toBe('failed');
  const stored = StoredApprovalRequestSchema.parse(JSON.parse(JSON.stringify({
    ...settled.request, decision: { kind: 'approve', decidedAtMs: 2 },
  })));
  expect(readApprovalExecutionFailure(stored)).toMatchObject({ ok: false, errorCode, details: { writtenPaths: result.writtenPaths } });
  expect(readWorkflowActionOutputRefusalV1(actionId, result)).toEqual({ code: errorCode, writtenPaths: result.writtenPaths });
});
