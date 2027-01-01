import { ExecutionRunWaitInputSchema } from '../actions/specs/executionRuns.js';
import { WorkspaceSyncTargetBootstrapPrepareResultV1Schema } from '../sessions/control/handoff/workspaceSyncSchemas.js';
import { UsageModelPriceCatalogAnswerSchema, UsageModelPriceCatalogSchema } from '../usage/usageModelPriceSchemas.js';
import { UsageAnalyticsQueryResponseAnswerSchema, UsageAnalyticsQueryResponseSchema } from '../usage/usageAnalyticsContracts.js';
import { TeamSummaryV1Schema } from '../teams/projections.js';
import { TeamInvitationPostAuthContinuationV1Schema } from '../teams/invitation.js';
import { SessionViewerProjectionV1AnswerSchema, SessionViewerProjectionV1Schema } from '../sessions/personal/viewer.js';
import { SessionTeamCredentialBindingMutationRejectionV1AnswerSchema, SessionTeamCredentialBindingMutationRejectionV1Schema } from '../teams/credentials/sessionBindingRejectionV1.js';
import { SessionSpawnNewResultV1AnswerSchema, SessionSpawnNewResultV1Schema } from '../sessions/creation/sessionSpawnNewResultV1.js';
import { SessionPendingPreparedFirstWaitingV1AnswerSchema, SessionPendingPreparedFirstWaitingV1Schema } from '../sessions/pending/preparedFirstWaitingV1.js';
import { SessionListUnavailableQueryV1AnswerSchema, SessionListUnavailableQueryV1Schema } from '../sessions/listing/query.js';
import { SessionHandoffStatusAnswerSchema, SessionHandoffStatusSchema } from '../sessions/control/handoff/handoffStatus.js';
import { OperationUpdateRequiredV1AnswerSchema, OperationUpdateRequiredV1Schema } from '../compat/operationUpdateRequiredV1.js';
import { McpServerCatalogRowMutationResponseV1AnswerSchema, McpServerCatalogRowMutationResponseV1Schema } from '../mcp/servers/catalogSchemasV1.js';
import { KeyChallengeV2IssueResponseSchema } from '../auth/keyChallenge.js';
import { ExecutionRunGetResponseAnswerSchema, ExecutionRunGetResponseSchema } from '../execution/runs/responseSchemas.js';
import { PileApplyResultV1AnswerSchema, PileApplyResultV1Schema, DiskScanStateV1AnswerSchema, DiskScanStateV1Schema } from '../storage/storageV1.js';
import { DeploymentPageEditRevisionV1AnswerSchema, DeploymentPageEditRevisionV1Schema } from '../deployments/deploymentPageEditsV1.js';
import { DeploySuggestionCatalogV1AnswerSchema, DeploySuggestionCatalogV1Schema } from '../deployments/suggestions/deploySuggestionsV1.js';
import { CloudMachineDefaultAccessV1AnswerSchema, CloudMachineDefaultAccessV1Schema } from '../machines/machineAccessV1.js';
import { BrowserBridgeStatusResultV1AnswerSchema, BrowserBridgeStatusResultV1Schema } from '../actions/browserBridgeActions.js';
import { ActionFailureCauseV1AnswerSchema, ActionFailureCauseV1Schema } from '../actions/actionFailureCauseV1.js';
import { ActionExecuteFailureAnswerSchema, ActionExecuteFailureSchema } from '../actions/actionExecutionResult.js';
import { ActionApprovalRequestCreatedResultAnswerSchema, ActionApprovalRequestCreatedResultSchema } from '../actions/actionApprovalRequestCreatedResultV1.js';
import { describe, expect, it } from 'vitest';


type Parser = { safeParse: (input: unknown) => { success: boolean }; parse: (input: unknown) => unknown };

const runAnswer = {run: {runId: 'fixture', callId: 'fixture', sidechainId: 'fixture', intent: 'review', backendTarget: {kind: 'builtInAgent', agentId: 'fixture'}, permissionMode: 'fixture', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 1}, usage: {outputTokens: 1}};

const cases: readonly {
  name: string;
  exact: Parser;
  answer: Parser | undefined;
  object?: string;
  examples: Record<string, unknown>[];
}[] = [
  { name: 'ActionApprovalRequestCreatedResult', exact: ActionApprovalRequestCreatedResultSchema, answer: ActionApprovalRequestCreatedResultAnswerSchema, examples: [
    {kind: 'approval_request_created', artifactId: 'fixture', actionId: 'fixture'},
  ] },
  { name: 'ActionExecuteFailure', exact: ActionExecuteFailureSchema, answer: ActionExecuteFailureAnswerSchema, examples: [
    {ok: false, errorCode: 'fixture', error: 'fixture'},
  ] },
  { name: 'ActionFailureCauseV1', exact: ActionFailureCauseV1Schema, answer: ActionFailureCauseV1AnswerSchema, examples: [
    {phase: 'dispatch', errorClass: 'Error', errorCode: null, httpStatus: null},
    {kind: 'unknown', phase: 'dispatch', errorClass: 'UnknownThrownValue', errorCode: 'unknown_failure_cause', httpStatus: null},
  ] },
  { name: 'BrowserBridgeStatusResultV1', exact: BrowserBridgeStatusResultV1Schema, answer: BrowserBridgeStatusResultV1AnswerSchema, examples: [
    {status: 'connected', attachedTabCount: 1},
  ] },
  { name: 'CloudMachineDefaultAccessV1', exact: CloudMachineDefaultAccessV1Schema, answer: CloudMachineDefaultAccessV1AnswerSchema, examples: [
    {cloudMachineDefaultAccess: 'full'},
  ] },
  { name: 'DeploySuggestionCatalogV1', exact: DeploySuggestionCatalogV1Schema, answer: DeploySuggestionCatalogV1AnswerSchema, examples: [
    {starters: [{id: 'fixture', title: 'fixture'}], apps: [{id: 'fixture', title: 'fixture'}], targets: [{id: 'fixture', title: 'fixture', targetClass: 'ownServer', availability: 'available'}], machines: [{machineId: 'fixture', online: true, readiness: 'ready'}], stores: [{id: 'fixture', engine: 'fixture'}], forges: []},
  ] },
  { name: 'DeploymentPageEditRevisionV1', exact: DeploymentPageEditRevisionV1Schema, answer: DeploymentPageEditRevisionV1AnswerSchema, examples: [
    {v: 1, paths: ['/fixture'], edits: [{id: 'fixture', target: {kind: 'id', id: 'fixture', matchCount: 1}, kind: 'text', text: 'fixture'}], events: [{id: 'fixture', name: 'fixture', kind: 'pageOpen'}]},
  ] },
  { name: 'DiskScanStateV1', exact: DiskScanStateV1Schema, answer: DiskScanStateV1AnswerSchema, examples: [
    {scanId: 'fixture', target: {volumeId: 'fixture'}, status: 'running', progress: {sizedBytes: 1, items: 1}, startedAt: 1, unreadable: {counts: {permission: 1, os_private: 1, timeout: 1, io: 1}, examples: [{path: 'fixture', reason: 'fixture'}]}, fullDiskAccess: {state: 'granted', binary: {name: 'fixture', path: 'fixture'}}},
  ] },
  { name: 'ExecutionRunGetResponse', exact: ExecutionRunGetResponseSchema, answer: ExecutionRunGetResponseAnswerSchema, object: 'usage', examples: [
    runAnswer,
  ] },
  { name: 'KeyChallengeV2IssueResponse', exact: KeyChallengeV2IssueResponseSchema, answer: undefined, examples: [
    {challengeId: 'fixture', nonce: 'fixture', issuedAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-01T00:00:00Z', audience: {origin: 'https://example.com'}},
  ] },
  { name: 'McpServerCatalogRowMutationResponseV1', exact: McpServerCatalogRowMutationResponseV1Schema, answer: McpServerCatalogRowMutationResponseV1AnswerSchema, examples: [
    {status: 'updated', revision: 1, cursor: 1},
    {status: 'conflict', revision: 1},
    {status: 'settings-conflict', revision: 1},
    {status: 'account-not-found'},
  ] },
  { name: 'OperationUpdateRequiredV1', exact: OperationUpdateRequiredV1Schema, answer: OperationUpdateRequiredV1AnswerSchema, examples: [
    {kind: 'update_required', operation: 'fixture', component: 'server', reason: 'fixture'},
  ] },
  { name: 'PileApplyResultV1', exact: PileApplyResultV1Schema, answer: PileApplyResultV1AnswerSchema, examples: [
    {batchId: 'fixture', mode: 'trash', outcomes: [{itemId: 'fixture', status: 'moved'}], inTrashBytes: 1, freedBytes: 1},
  ] },
  { name: 'SessionHandoffStatus', exact: SessionHandoffStatusSchema, answer: SessionHandoffStatusAnswerSchema, object: 'failure', examples: [
    {handoffId: 'fixture', status: 'pending', phase: 'preparing', recoveryActions: ['restart_on_source'], failure: {code: 'target_identity_conflict', message: 'fixture'}},
  ] },
  { name: 'SessionListUnavailableQueryV1', exact: SessionListUnavailableQueryV1Schema, answer: SessionListUnavailableQueryV1AnswerSchema, examples: [
    {error: 'not_found', code: 'filtered_session_listing_unavailable', reason: 'audience'},
  ] },
  { name: 'SessionPendingPreparedFirstWaitingV1', exact: SessionPendingPreparedFirstWaitingV1Schema, answer: SessionPendingPreparedFirstWaitingV1AnswerSchema, examples: [
    {machineId: 'fixture'},
  ] },
  { name: 'SessionSpawnNewResultV1', exact: SessionSpawnNewResultV1Schema, answer: SessionSpawnNewResultV1AnswerSchema, examples: [
    {type: 'success', disposition: 'created', sessionId: 'fixture', executionTarget: {serverId: 'fixture', machineId: 'fixture'}, organizationPlacement: {folderId: null, tagIds: ['fixture']}, initialInput: {status: 'notRequested'}},
    {type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted'},
    {type: 'error', code: 'invalid_input', retryable: true},
    {type: 'error', code: 'update_required', retryable: false, details: {kind: 'update_required', operation: 'fixture', component: 'server', reason: 'fixture'}},
    {type: 'error', code: 'waiting_for_capacity', retryable: true, details: {kind: 'waiting_for_capacity', poolId: '14595dcd-5ff5-401a-8c76-69311d0defbf', blockers: [{machineId: 'fixture', reason: 'machine_busy'}]}, effectAttempted: false},
    {code: 'session_team_credential_binding_rejected', reason: 'connected_service_credential_reconnect_required', type: 'error', retryable: false},
  ] },
  { name: 'SessionTeamCredentialBindingMutationRejectionV1', exact: SessionTeamCredentialBindingMutationRejectionV1Schema, answer: SessionTeamCredentialBindingMutationRejectionV1AnswerSchema, examples: [
    {code: 'session_team_credential_binding_rejected', reason: 'connected_service_credential_reconnect_required'},
  ] },
  { name: 'SessionViewerProjectionV1', exact: SessionViewerProjectionV1Schema, answer: SessionViewerProjectionV1AnswerSchema, object: 'follow', examples: [
    {readState: {state: 'not_started'}, latestFailureSeq: null, relevance: {relevant: true, reasons: ['owned_by_me']}, attention: {needsAttention: true, reasons: ['failed'], primary: null, presentation: 'full'}, follow: {follows: true, notificationLevel: null}, notification: {level: 'none', source: 'preference'}},
  ] },
  { name: 'TeamInvitationPostAuthContinuationV1', exact: TeamInvitationPostAuthContinuationV1Schema, answer: undefined, examples: [
    {v: 1, kind: 'post_auth_invitation', reference: 'text/plain', teamId: 'fixture'},
  ] },
  { name: 'TeamSummaryV1', exact: TeamSummaryV1Schema, answer: undefined, examples: [
    {id: 'fixture', name: 'fixture', description: null, logo: null, archivedAt: null, recovery: null, policy: {v: 1, sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed', defaultSessionHistoryAccess: 'all_existing', admissionMode: 'invite_only', authenticationPolicy: null}, viewerRole: null, capabilities: {viewTeam: true, viewRoster: true, manageSettings: true, managePolicy: true, manageMembers: true, manageGroups: true, manageInvitations: true, manageOwners: true, manageAuthentication: true, archiveTeam: true, restoreTeam: true, leave: true}, admission: {historyChoice: {admin: 'choice', member: 'choice', guest: 'choice'}}, counts: null},
  ] },
  { name: 'UsageAnalyticsQueryResponse', exact: UsageAnalyticsQueryResponseSchema, answer: UsageAnalyticsQueryResponseAnswerSchema, examples: [
    {v: 1, totals: {eventCount: 1, tokens: {input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null, total: null}, cost: {reportedUsd: null, estimatedUsd: null, currency: 'fixture'}}},
  ] },
  { name: 'UsageModelPriceCatalog', exact: UsageModelPriceCatalogSchema, answer: UsageModelPriceCatalogAnswerSchema, examples: [
    {v: 1, models: {fixture: {inputUsdPerMillion: 1, outputUsdPerMillion: 1}}, provenance: {source: 'litellm', origin: 'bundled', asOfMs: 1, revision: 'fixture', fetchStatus: 'ready'}},
  ] },
  { name: 'WorkspaceSyncTargetBootstrapPrepareResultV1', exact: WorkspaceSyncTargetBootstrapPrepareResultV1Schema, answer: undefined, examples: [
    {v: 1, bootstrapOperationId: 'fixture', targetWorkspaceRefId: 'fixture', state: 'ready', created: true, rootFingerprint: '0000000000000000000000000000000000000000000000000000000000000000', policyDigest: '0000000000000000000000000000000000000000000000000000000000000000'},
  ] },
];

describe('dual-use Home answers', () => {
  it('still rejects additive usage fields in the execution.run.wait request', () => {
    const input = { runId: runAnswer.run.runId, after: runAnswer };
    expect(ExecutionRunWaitInputSchema.safeParse(input).success).toBe(true);
    expect(ExecutionRunWaitInputSchema.safeParse({
      ...input,
      after: { ...runAnswer, usage: { ...runAnswer.usage, newerHomeField: true } },
    }).success).toBe(false);
  });

  it('still requires an exact pending permission offer in a Run answer', () => {
    const permissionOffer = { requestId: 'request', tool: 'tool', createdAt: 1 };
    const accepted = { ...runAnswer, permissionOffers: [permissionOffer] };
    expect(ExecutionRunGetResponseAnswerSchema.parse(accepted)).toEqual(accepted);
    expect(ExecutionRunGetResponseAnswerSchema.safeParse({
      ...accepted,
      permissionOffers: [{ ...permissionOffer, newerHomeField: true }],
    }).success).toBe(false);
  });

  for (const { name, exact, answer, object, examples } of cases) {
    for (const [member, value] of examples.entries()) {
      it(`${name} member ${member + 1} keeps the exact form and reads the additive answer`, () => {
        const original = exact.parse(value);
        const future = object
          ? { ...value, [object]: { ...(value[object] as object), newerHomeField: true } }
          : { ...value, newerHomeField: true };
        expect(exact.safeParse(future).success).toBe(false);
        if (answer) expect(answer.parse(future)).toEqual(original);
      });
    }
  }
});
