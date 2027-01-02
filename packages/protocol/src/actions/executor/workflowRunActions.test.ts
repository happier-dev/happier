import { computeSha256HexDigest } from '../../crypto/canonicalDigest.js';
import { serializeWorkflowDocumentYamlV1 } from '../../workflows/workflowDocumentV1.js';
import { editWorkflowYamlLocatorsV1 } from '../../workflows/workflowDocumentYaml.js';
import { createHash } from 'node:crypto';
import { formatWorkflowDefinitionRefV1 } from '../../workflows/workflowDefinitionRefV1.js';
import { parseActionExecuteFailure } from '../actionExecutionResult.js';
import { WorkflowActionFailureV1Schema } from '../../workflows/workflowProgressV1.js';
import { ASSIGNED_ISSUE_INPUT_V1 } from '../../workflows/builtins/examples.js';
import { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } from '../../workflows/workflowStarterOriginV1.js';
import { ReviewStartInputSchema } from '../../reviews/reviewStart.js';
import {
  WORKFLOW_DEFINITION_GET_ACTION_ID_V1, WORKFLOW_DEFINITION_UPDATE_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1,
  WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1, WORKFLOW_RUN_HANDOVER_ACTION_ID_V1,
} from '../actionIds.js';
import { BROWSER_REQUEST_RULES_ACTION_IDS_V1, BROWSER_VIEW_OPEN_ACTION_ID_V1 } from '../actionIdsBrowser.js';
import { ExternalActionTargetV1Schema } from '../externalActionTargetV1.js';
import { admitPresentUserConfirmationV1, bindPresentUserActionConfirmationV1 } from './approvalReview.js';
import { WorkflowDefinitionUpdateRequestV1Schema, WorkflowRepositoryDefinitionUpdateRequestV1Schema, WorkflowRunStartResultV1Schema } from '../../workflows/actionsV1.js';
import { ARTIFACT_GET_ACTION_ID_V1 } from '../../artifacts/artifactActionIdsV1.js';
import { ArtifactActionInputSchemasV1 } from '../../artifacts/artifactActionsV1.js';
import { PROMPT_DOC_ARTIFACT_KIND_V2 } from '../../artifacts/artifactKindV1.js';
import { WorkflowDefinitionV1Schema, type WorkflowDefinitionV1 } from '../../workflows/workflowV1.js';
import { readWorkflowLocatorRepairSearchStepV1, workflowLocatorRepairSearchRunIdV1 } from '../../workflows/workflowLocatorRepairV1.js';
import { storeWorkflowStepResult } from '../../workflows/workflowResultFieldsV1.js';
import { readIndexedBundledDeclarationManifest } from '../../../../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { PluginManifestV2LoadSchema } from '../../plugins/manifest/load.js';
import { formatQualifiedPluginActionId } from '../../plugins/actions/qualifiedActionId.js';
import { readWorkflowRunSignInNeedsV1 } from '../../workflows/workflowRunLaunchProfilesV1.js';
import { projectRequesterRolesV1, readRequesterRoleSourcesV1, readRequesterWorkflowRoleSelectionV1 } from '../../prompts/roles/requesterRolesV1.js';
import { roleInstructionsFromTextV1 } from '../../prompts/roles/roleInstructionsV1.js';
import { describe, expect, it, vi } from 'vitest';
import { formatInlineReferenceTokenV1 } from '../../runtime/input/inlineReferenceTokenV1.js';
import { buildMentionRefForKindV1, MENTION_KIND_V1 } from '../../runtime/input/mentionRefV1.js';
import { sealAutomationRunFailureDetailStoredEnvelopeV1 } from '../../automations/automationRunFailureDetailStoredContent.js';
import { invokeHostAdmittedSignedReviewedChildV1 } from './deploymentRoleChild.js';
import { deriveBackupReceiverSetupRunIdV1, deriveWorkflowReplacementId } from '../../workflows/workflowInvocationIdentityV1.js';
import { BACKUP_RECEIVER_SETUP_CHILDREN_V1, MACHINE_SETUP_APPLY_ACTION_ID_V1, MACHINE_SETUP_PLAN_ACTION_ID_V1 } from '../../machines/managed/actionIdsV1.js';
import { MACHINE_VITALS_GET_ACTION_ID_V1 } from '../specs/machineVitalsActionIdsV1.js';
import { projectDeploymentNativeAdmissionV1 } from '../../deployments/deploymentCandidatePublicationV1.js';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 } from '../../deployments/deploymentActionIdsV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { normalizeWorkflowActionTextBindingV1 } from '../../workflows/workflowActionTextV1.js';
import { createSessionMembershipReadFixture } from '../../sessions/read/sessionReadBatchV1.testkit.js';
import { randomBytes } from 'node:crypto';
import { sealBrokerAnswerV1 } from '../../broker/brokerOAuthV1.js';
import { BROKER_DATA_VIEW_DELIVERY_SCHEDULE_PRESS_ANSWER_KIND_V1 } from '../../broker/brokerPermissionV1.js';
import { BROKER_DATA_VIEW_DELIVERY_SCHEDULED_READING_ANSWER_KIND_V1 } from '../../dataViews/brokerDataViewDeliveryV1.js';
import { deriveBrokerScheduledJobOperationIdV1 } from '../../broker/brokerScheduledJobOperationIdV1.js';
import { HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1 } from '../../dataViews/hostedDataViewActionIdsV1.js';
import { x25519 } from '@noble/curves/ed25519';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '../../crypto/accountPqEnrollment.js';
import { deriveAccountContentRootV2, deriveRepositoryWorkflowLookupKeyV1 } from '../../crypto/keyDerivation.js';
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from '../../teams/resourceRecipientKeyPreparationV1.js';
import * as base64 from '../../crypto/base64.js';
import { createAccountScopedCryptoMaterialSnapshotV1, resolveAccountContentSecretKey, type AccountScopedCryptoMaterial } from '../../crypto/accountScopedCipher.js';
import { sealEncryptedDataKeyEnvelopeV1, sealOwnResourceDataKeyEnvelopeV1 } from '../../crypto/encryptedDataKeyEnvelopeV1.js';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '../../account/encryptionKeyFingerprintV1.js';
import type { AvailableAutomationAccountEncryptionV1 } from '../../automations/automationAccountCurrentnessV1.js';
import {
  admitHeldWorkflowRunEncryptionV1, prepareWorkflowRunDataKeyV1, resolveWorkflowRunDataKeyV1, type WorkflowRunAccountEncryptionV1,
} from '../../workflows/workflowRunDataKeyV1.js';

import { bindManagedRunStartV1 } from '../../machines/managed/agentStartV1.js';
import { prepareWorkflowRunStartV1, resolveWorkflowRunTestSelectionV1 } from '../../workflows/workflowStartPreparationV1.js';
import { preparePrivateWorkflowRunStartV1 } from '../../workflows/workflowPrivateReuseV1.js';
import { DISCUSSION_CREATE_ACTION_ID_V1 } from '../../discussions/idsV1.js';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '../notificationConfigurationActionIds.js';
import { validateWorkflowDefinition } from '../../workflows/workflowValidationV1.js';
import { parseWorkflowDocumentYamlIngressV1 } from '../../workflows/workflowDocumentV1.js';
import { readActionErrorCodeV1 } from '../actionErrorClassV1.js';
import { bindWorkflowLeafInputsV1, materializeWorkflowAcceptedSnapshotV1 } from '../../workflows/materializeWorkflowAcceptedSnapshotV1.js';
import { WorkflowActionInputSchemasV1, WorkflowActionOutputSchemasV1, WorkflowRunGetRequestV1Schema, WorkflowRunGetResultV1Schema, WorkflowRunStartRequestV1Schema, type WorkflowRunStartRequestV1, WorkflowRunWaitRequestV1Schema, WorkflowRunListRequestV1Schema, WorkflowRunListResultV1Schema, WorkflowRunSummariesRequestV1Schema, projectWorkflowRunMembershipV1 } from '../../workflows/actionsV1.js';
import { sealWorkflowRunAcceptedEnvelopesV1, projectWorkflowRunDisplaySummaryV1, sealWorkflowRunDisplaySummaryStoredEnvelopeV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, sealWorkflowFinalResultStoredEnvelopeV1, openWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '../../workflows/workflowStoredContentV1.js';
import { WorkflowRunSummaryV1Schema, WorkflowRunInvocationIndexV1Schema, WorkflowProgressEnvelopeV1Schema, WorkflowInvocationFilmV1Schema, type WorkflowRunInvocationIndexV1 } from '../../workflows/workflowProgressV1.js';
import * as workflowStoredContent from '../../workflows/workflowStoredContentV1.js';
import { openWorkflowAcceptedSnapshotStoredEnvelopeV1, openWorkflowResultRecipientStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, sealWorkflowInvocationFilmStoredEnvelopeV1 } from '../../workflows/workflowStoredContentV1.js';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, SessionAgentSpawnPolicyV1StrictSchema } from '../../account/settings/sessionAgentSpawnPolicyV1.js';
import { DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '../../account/settings/sessionAgentStartAllowListsV1.js';
import { createWorkflowAccountRunActionOwner, prepareWorkflowReplaySourceV1, prepareWorkflowReplayStartV1, prepareWorkflowApprovedOperation, prepareWorkflowApprovedOperationSnapshot, type WorkflowAccountRunActionDeps, type WorkflowCombinedRunStartV1 } from './workflowRunActions.js';
import type { ActionExecuteResult } from '../actionExecutionResult.js';
import { projectExternalActionRequesterInvocationContextV1, type ExternalActionRequesterInvocationV1 } from '../../sessions/creation/sessionRequesterBootstrapV1.js';
import { projectWorkflowTriggerConsentSteps } from './workflowTriggerConsent.js';
import { createWorkflowActionExecutor, normalizeWorkflowActionThrownError } from './workflowAccountActions.js';
import { createWorkflowDefinitionActions } from './workflowDefinitions.js';
import { createActionExecuteFailureError, SAVED_CONTENT_AUTHORSHIP_REQUIRED } from '../actionExecutionResult.js';
import { WorkflowRunRecipientCensusResponseV1Schema, WorkflowRunRecipientKeyEnvelopesV1Schema } from '../../workflows/workflowRunKeyV1.js';
import { WorkflowAcceptedDirectSourceV1Schema, WorkflowAcceptedSnapshotV1Schema, type WorkflowAcceptedSnapshotV1 } from '../../workflows/workflowDefinitionV1.js';
import { measureExternalActionResultResponseEnvelopeUtf8BytesV1 } from '../externalActionLimits.js';
import { ActionRequestAttributionV1Schema } from '../actionRequestAttributionV1.js';
import { buildReviewStepsWorkflowV1, REVIEW_AND_CONVERGE_WORKFLOW_V1 } from '../../workflows/builtins/reviewAndConverge.js';
import { PLAN_WITH_A_PANEL_WORKFLOW_V1 } from '../../workflows/builtins/planWithAPanel.js';
import { FRESH_OPINIONS_WORKFLOW_V1 } from '../../workflows/builtins/freshOpinions.js';
import { morningDigest } from '../../workflows/builtins/morningDigest.js';
import { createEmptyActionAutomationPortV1 } from './actionAutomationAdmission.testkit.js';
import { API_TOKEN_FULL_GRANT_V1 } from '../../auth/apiTokenGrant.js';
import { ApiTokenGrantV1Schema } from '../../auth/apiTokenGrantSchemaV1.js';
import { getActionSpec } from '../actionSpecs.js';
import { projectSessionAllowedOutcome } from './sessionAllowedOutcome.js';
import { BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID } from '../../account/notifications/notifyMeV1.js';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '../actionCatalog.js';
import { ActionIdSchema, type ActionId } from '../actionIds.js';
import { resolveActionCurrentSessionScopeFailure } from './sessionListAccess.js';
import { ActionSessionAddressV1Schema } from '../sessionTargetV1.js';
import type { ActionExecutorContext, ActionExecutorDeps } from './types.js';
import { readActionFailureEnvelope } from './actionFailureEnvelope.js';
import { markSessionListQueryResultV1 } from '../../sessions/awareness/action.js';
import { createActionExecutor } from '../actionExecutor.js';
import { resolveWorkflowAcceptedStepSelectionV1 } from '../../workflows/workflowStepSelectionV1.js';
import { ActionsSettingsV1Schema } from '../actionSettings.js';
import { createProjectAccountRowCipherV1 } from '../../projects/projectAccountRowCipherV1.js';
import { ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '../externalActionApi.js';
import { computeActionInputApprovalDigestV1, computeActionReviewDigestV1 } from '../decisionAuthority.js';
import { describeApprovalActionFields } from '../actionApprovalPresentation.js';
import { prepareApprovalRequest, readDeploymentPreparation, readWorkflowRunUpdateApprovalRevision } from './approvalPreparation.js';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '../../approvals/approvalRequestV1.js';
import { decideApprovalRequestTransition } from '../../approvals/approvalRequestTransition.js';
import { readWorkflowRunDisplayMetadataV1, readWorkflowRunSourceSavedByV1 } from '../../workflows/workflowRunDisplayMetadataV1.js';
import { captureWorkflowDefinitionV1 } from './workflowDefinitionCapture.js';
import { WorkflowDefinitionCaptureResultV1Schema, type WorkflowDefinitionCaptureRequestV1 } from '../../workflows/workflowDiscussionCaptureV1.js';
import { DiscussionOpenedMessageV1Schema, DiscussionReadInputV1Schema } from '../../discussions/actions.js';
import { createInMemoryReviewRecordPortV1 } from '../../reviews/reviewArtifactV1.testkit.js';
import type { ReviewRoundBindingV1 } from '../../reviews/reviewArtifactV1.js';
import type { ScmComparisonCaptureOutput } from '../../scm/diffSummary.js';
import { readReviewStartActionResultV1 } from '../specs/executionRunCompletion.js';
import { REVIEW_HUMAN_ACTION_IDS_V1 } from '../actionIdsReviewHumanV1.js';
import { ReviewHumanActionStateV1Schema, ReviewReviewersSetInputV1Schema } from '../../reviews/reviewHumanV1.js';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '../actionIds.js';

import { createActionAutomationPortV1 } from './actionAutomationAdmission.js';
import { resolveApprovalRequesterConfirmationV1 } from '../../approvals/approvalRequestV1.js';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '../../tasks/entryRefV1.js';
import {
  projectTriageEntryAutomationSubjectV1,
  WorkflowRunTriageSubjectIndexV1Schema,
  type WorkflowRunTriageSubjectIndexV1,
} from '../../automations/automationSubjectV1.js';

const runId = '11111111-1111-4111-8111-111111111111';
it('admits a private Project files default only with the exact host-issued Workflow continuation', async () => {
  let acceptedEnvelope = '';
  const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
    if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
    if (operation.operation === 'admit') {
      acceptedEnvelope = String(operation.acceptedEnvelope);
      return { ...runSnapshot(), kind: 'created' };
    }
    throw new Error('unexpected_storage_operation');
  } }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async ({ projectTarget }) => {
      const { sessionPlacement, ...project } = projectTarget;
      return { ok: true, workspaceTarget: { project: { ...project, checkoutRootPath: project.directory }, sessionPlacement } };
    },
  });
  const original = WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition } });
  const input = { ...original,
    managedCreation: { homeId: 'home', managedId: 'managed', controller: { machineId: 'controller', installationId: 'installation' } },
    managedProjectFiles: { kind: 'copy_once' as const } };
  const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', callerPermissionMode: 'default',
    actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'workflow.run.start': ['cli'] } }),
    externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo',
      sessionPlacement: { kind: 'preset', homeId: 'home', presetId: 'private-preset' } } },
  };
  const executor = createActionExecutor({ workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs: owner }) });
  await expect(executor.execute('workflow.run.start', input, context)).resolves.toMatchObject({ ok: false, errorCode: 'run_access_denied' });
  expect(acceptedEnvelope).toBe('');
  const { invokeHostReviewedChildV1 } = await import('./deploymentRoleChild.js');
  const admitted = await invokeHostReviewedChildV1({ parent: { actionId: 'workflow.run.start', input: original }, context,
    child: { action: 'workflow.run.start', role: 'workflow.run.start', input }, reviewAdmitted: true,
    execute: (value, issued) => executor.execute('workflow.run.start', value, issued) });
  expect(admitted).toMatchObject({ ok: true, result: { admission: 'created' } });
  const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
    envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope) });
  expect(opened).toMatchObject({ kind: 'available', content: { workspaceTarget: {
    sessionPlacement: context.externalActionTarget?.kind === 'machine' ? context.externalActionTarget.project?.sessionPlacement : undefined,
  } } });
  expect(opened).not.toHaveProperty('content.workspaceTarget.projectFiles');
});

it.each([
  { size: 'small', expected: { admission: 'created' } },
  { size: '2 vCPU', expected: { ok: false, errorCode: 'invalid_input',
    details: { issues: expect.arrayContaining([expect.objectContaining({ blockId: 'options', path: '/blocks/options/input/size' })]) } } },
])('starts encrypted saved E2B options with a Report or identifies an invalid size ($size)', async ({ size, expected }) => {
  const manifest = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(
    new URL('../../../../../apps/cli/assets/bundled-plugin-manifests/machine-e2b.json', import.meta.url)));
  const action = manifest.contributes.actions.find(item => item.id === manifest.contributes.machineProvisioners[0]?.actions.options);
  if (!action?.inputSchema || !action.resultSchema) throw new Error('Expected the published E2B options contract');
  const actionId = formatQualifiedPluginActionId({ pluginId: manifest.id, localId: action.id });
  const contract = freezeWorkflowActionContractV1({ id: actionId, inputSchema: action.inputSchema, outputSchema: action.resultSchema });
  if (!contract) throw new Error('Expected a materializable E2B options contract');
  const checked = validateWorkflowDefinition({ version: 1, blocks: [{ kind: 'action', id: 'options', name: 'Read E2B sandbox options',
    actionId, input: { templateId: { kind: 'literal', value: 'base' }, size: { kind: 'literal', value: size } } }],
    finalOutput: { kind: 'result', producer: { blockId: 'options' }, path: ['base'] } });
  if (!checked.valid || !checked.normalizedDefinition) throw new Error(JSON.stringify(checked.issues));
  const definition = checked.normalizedDefinition;
  const { encryption, census } = await currentE2eeRunAccountFixture();
  const deps = ownerDeps({ execute: async operation => {
    if (operation.operation === 'get' && operation.prepareAdmission) return { run: null, keyCensus: census };
    if (operation.operation === 'admit') return { kind: 'created', run: { ...runSnapshot().run, sourceArtifactId: 'def-1' } };
    throw new Error('unexpected_storage_operation');
  } });
  const runs = createWorkflowAccountRunActionOwner({ ...deps,
    definitions: { get: async input => ({ ...await deps.definitions.get(input), definition }) },
    resolveEncryption: async () => encryption,
    randomBytes,
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
      readActionContract: async id => id === actionId ? contract : null } }),
    prepareWorkspace: async ({ projectTarget }) => {
      const { sessionPlacement, ...project } = projectTarget;
      return { ok: true, workspaceTarget: { project: { ...project, checkoutRootPath: project.directory },
        ...(sessionPlacement === undefined ? {} : { sessionPlacement }) } };
    },
  });
  const executor = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs });
  const result = await executor({ actionId: 'workflow.run.start',
    input: { runId, source: { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 } } },
    context: { surface: 'cli', authority: 'present_user', serverId: 'home',
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/guest/work' } } },
  });
  expect(result).toMatchObject(expected);
});

it('retains validation field paths when admission storage throws a schema error', async () => {
  const validation = z.object({ actionContract: z.object({ inputSchema: z.string() }) }).safeParse({ actionContract: { inputSchema: 7 } });
  if (validation.success) throw new Error('invalid_fixture');
  const deps = ownerDeps({ execute: async (operation) => {
    if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
    throw validation.error;
  } });
  const owner = createWorkflowAccountRunActionOwner({ ...deps,
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
  });
  const executor = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs: owner });
  await expect(executor({ actionId: 'workflow.run.start', input: { runId, source: { kind: 'inline', definition } },
    context: { surface: 'cli', authority: 'present_user', serverId: 'home', externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } },
  })).resolves.toMatchObject({ ok: false, errorCode: 'invalid_input', details: { issues: [{ path: '/actionContract/inputSchema' }] } });
});
it.each([['codex', 'happier.agent.codex'], ['claude', 'happier.agent.claude']])('names a step with %s before a Start that shares a Claude conversation', async (localId, pluginId) => {
  const agent = (local: string, plugin: string) => ({ agentTarget: { kind: 'agent', identity: { pluginId: plugin, localId: local } } });
  const work = (id: string, extra: object) => ({ kind: 'step', id, document: { text: id }, ...extra });
  const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
    if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
    if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
    return { ...runSnapshot(), kind: 'created' };
  } }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
  });
  const started = owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline',
    definition: { version: 1, defaults: agent('claude', 'happier.agent.claude'), blocks: [
      work('plan', {}), work('review', { name: 'Review', execution: agent(localId, pluginId) }),
    ] } } }), context: { surface: 'cli', authority: 'present_user', callerPermissionMode: 'default', serverId: 'home',
    externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } } });
  if (localId === 'claude') await expect(started).resolves.toMatchObject({ admission: 'created' });
  else await expect(started).rejects.toMatchObject({ code: 'invalid_input', details: { blockId: 'review', blockTitle: 'Review' } });
});
it.each([false, true])('keeps what the parent Workflow asks for in the admitted child (replay: %s)', async (replay) => {
  const childRunId = replay ? '22222222-2222-4222-8222-222222222222' : runId;
  let acceptedEnvelope = '';
  const caller = { kind: 'workflowRun' as const, runId: 'parent-run', authorization: {
    principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const,
  } };
  const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
    if (replay && operation.operation === 'get' && operation.runId === runId) return runSnapshot();
    if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
    if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
    acceptedEnvelope = String(operation.acceptedEnvelope);
    return { kind: 'created', run: { ...runSnapshot().run, id: childRunId } };
  } }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
  });
  const context = {
    surface: 'agent' as const, authority: 'account_automation' as const, actionCaller: caller,
    callerPermissionMode: 'default', executionRunWorkflowRunId: caller.runId, agentStartWorkDepth: 0,
    externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } },
    sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({}),
    agentStartContext: { caller: { kind: 'originless' as const, runId: caller.runId, runDepth: 0 },
      baseline: { machineId: 'machine-a', directory: '/repo' }, roles: {}, ledSubtreeSessionIds: [],
      workDepthLimit: 4, callerPermissionCeiling: 'default' as const },
    approvalProfileId: 'builtin:external_restricted',
  };
  const input = WorkflowRunStartRequestV1Schema.parse({ runId: childRunId,
    source: { kind: 'inline', definition, ...(replay ? { replay: { runId } } : {}) },
  });
  await expect(owner.execute({ actionId: 'workflow.run.start', input, context }))
    .resolves.toMatchObject({ admission: 'created' });
  const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: childRunId },
    envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope) });
  expect(opened).toMatchObject({ kind: 'available', content: { origin: { actionPolicy: {
    approvalProfileId: 'builtin:external_restricted',
  } } } });
});

it('names the new Run where the old inputs named theirs, and keeps the old one where this start points at it', async () => {
  const repeatedId = '22222222-2222-4222-8222-222222222222';
  const stored = new Map<string, ReturnType<typeof runSnapshot>>();
  const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
    if (operation.operation === 'get') {
      const snapshot = stored.get(String(operation.runId));
      if (!snapshot) throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      return snapshot;
    }
    if (operation.operation === 'invocations.list') return { invocations: [] };
    if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
    const base = runSnapshot();
    const id = String(operation.runId);
    stored.set(id, { ...base, run: { ...base.run, id }, keyCensus: { ...base.keyCensus, runId: id }, acceptedEnvelope: String(operation.acceptedEnvelope) });
    return { kind: 'created', run: stored.get(id)!.run };
  } }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
  });
  const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', callerPermissionMode: 'default', serverId: 'home',
    externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } };
  const authored = { ...definition, inputs: [{ name: 'card', valueType: 'string' as const, required: true }, { name: 'measured', valueType: 'string' as const, required: true }] };
  const start = async (id: string, source: Record<string, unknown>, inputs: Record<string, string>) => {
    await owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({ runId: id, source: { kind: 'inline', definition: authored, ...source }, inputs }), context });
    return WorkflowRunGetResultV1Schema.parse(await owner.execute({ actionId: 'workflow.run.get', input: { runId: id }, context })).acceptedContext.inputs;
  };
  await start(runId, {}, { card: runId, measured: 'nothing yet' });
  expect(await start(repeatedId, { replay: { runId } }, { card: runId, measured: runId })).toEqual({ card: repeatedId, measured: runId });
});

it('admits recording answers only on Start with changes from a saved suite', async () => {
  const savedId = 'c0bf104e-a7f3-490e-ab44-e92f352e9531';
  const record = { file: 'answers.har', expectedHash: 'absent' };
  const authored = WorkflowDefinitionV1Schema.parse({ version: 1, purpose: 'suite', blocks: [
    { kind: 'group', id: 'setup', purpose: 'setup', body: [{
      kind: 'action', id: 'rules', actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, input: { rules: { kind: 'literal', value: {
        v: 1, services: [{ id: 'outside', name: 'Outside', mode: 'passThrough', origins: ['https://outside.test'], record }],
      } } },
    }] },
  ] });
  let admitted: string | undefined;
  const deps = ownerDeps({ execute: async operation => {
    if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
    if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
    admitted = String(operation.acceptedEnvelope);
    return { ...runSnapshot(), kind: 'created' };
  } });
  const owner = createWorkflowAccountRunActionOwner({ ...deps,
    definitions: { get: async input => {
      expect(input.definitionId).toBe(savedId);
      return { definitionId: savedId, revision: { headerVersion: 1, bodyVersion: 1 },
        definition: { ...authored, blocks: [] }, metadata: { title: 'Saved suite' } };
    } },
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
      readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
    } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
  });
  const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default', serverId: 'home',
    externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } };
  const start = (sourceArtifactId?: string) => owner.execute({ actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
    input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition: authored, sourceArtifactId } }), context });
  await expect(start()).rejects.toMatchObject({ code: 'invalid_input' });
  await expect(start(savedId)).resolves.toMatchObject({ admission: 'created' });
  const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
    envelope: parseWorkflowStoredContentEnvelopeV1(admitted!) });
  expect(accepted).toMatchObject({ kind: 'available', content: { authoredDefinition: { blocks: [
    { body: [{ input: { rules: { kind: 'literal', value: { services: [{ record }] } } } }] },
  ] } } });
});

it.each(['literal', 'text'] as const)('admits a real machines.command.run leaf through the current Action contract (%s)', async (bindingKind) => {
  const deps = ownerDeps({ execute: async (op) => {
    if (op.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
    if (op.operation === 'admit') return { ...runSnapshot(), kind: 'created' };
    throw new Error('unexpected_storage_operation');
  } });
  const owner = createWorkflowAccountRunActionOwner({ ...deps,
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
      readActionContract: async (id) => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
    } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
  });
  const input = WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition: { version: 1,
    blocks: [{ kind: 'action', id: 'command', actionId: 'machines.command.run', input: { command: bindingKind === 'literal'
      ? { kind: 'literal', value: 'echo release' }
      // The text owner produces literal command bindings when no values are inserted.
      : normalizeWorkflowActionTextBindingV1({ kind: 'text', document: { text: 'echo release', references: [] }, input: [] }) } }],
  } } });
  await expect(owner.execute({ actionId: 'workflow.run.start', input, context: { surface: 'cli', authority: 'present_user',
    callerPermissionMode: 'default', serverId: 'home', externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } },
  } })).resolves.toMatchObject({ admission: 'created' });
});
it.each([
  { state: 'failed' },
  { state: 'running' },
  { state: 'failed', intent: 'another_round' },
  { state: 'succeeded', intent: 'another_round', field: 'continuation' },
  { state: 'succeeded', intent: 'another_round', field: 'replacement' },
] as const)('starts a full replay on the newly acquired computer only after the source Run ends (%j)', async (scenario) => {
  const { state } = scenario;
  const intent = 'intent' in scenario ? scenario.intent : undefined;
  const newRunId = '22222222-2222-4222-8222-222222222222';
  const field = 'field' in scenario ? scenario.field : undefined;
  const kept = 'b'.repeat(40);
  const stored = new Map<string, Omit<ReturnType<typeof runSnapshot>, 'resultEnvelope'> & { resultEnvelope: string | null }>();
  const owner = createWorkflowAccountRunActionOwner({
    ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') {
        const snapshot = stored.get(operation.runId);
        if (!snapshot) throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        return snapshot;
      }
      if (operation.operation === 'invocations.list') return { invocations: [] };
      if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
      if (stored.has(operation.runId)) throw Object.assign(new Error('currentness_conflict'), { code: 'currentness_conflict', status: 409 });
      const fixture = runSnapshot();
      const snapshot = {
        ...fixture,
        run: WorkflowRunSummaryV1Schema.parse({ ...fixture.run, id: operation.runId, machineId: operation.machineId }),
        acceptedEnvelope: String(operation.acceptedEnvelope),
        managedCreationId: WorkflowRunStartRequestV1Schema.shape.managedCreation.parse(operation.managedCreation)?.managedId ?? null,
        keyCensus: { ...fixture.keyCensus, runId: operation.runId },
      };
      stored.set(operation.runId, snapshot);
      return { kind: 'created', run: snapshot.run };
    } }),
    resolveMaterializationContext: async () => ({ effects: {
      resolveTargetAvailability: async () => true,
      readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
    } }),
    normalizeAbsolutePath: directory => directory === '~' ? '/new/workspace' : directory,
    prepareWorkspace: async ({ projectTarget: { machineId, directory, sessionPlacement } }) => {
      const resolved = directory === '~' ? '/new/workspace' : directory;
      return { ok: true, workspaceTarget: { project: { machineId, directory: resolved, checkoutRootPath: resolved },
        ...(sessionPlacement === undefined ? {} : { sessionPlacement }) } };
    },
  });
  const start = (placement: ReturnType<typeof bindManagedRunStartV1>) => owner.execute({
    actionId: 'workflow.run.start', input: placement.input,
    context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine', machineId: placement.project.machineId, project: placement.project } },
  });
  const first = bindManagedRunStartV1({ ownComputer: true, directory: '/old/workspace',
    workflowRun: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition: { version: 1,
      inputs: [{ name: 'previousRoundContext', valueType: 'json', required: false }],
      blocks: [{ kind: 'code', id: 'script', input: field
        ? [{ kind: 'input', name: 'previousRoundContext', path: [field, 'revision'] }] : [], code: 'throw new Error("SCRIPT-FAIL");' }],
    } } }),
  }, { homeId: 'home', managedId: 'deleted-computer', machineId: 'old-guest' });
  await expect(start(first)).resolves.toMatchObject({ admission: 'created', run: { id: runId, machineId: 'old-guest' } });
  const prior = stored.get(runId)!;
  // The storage boundary reports the finished Run after its guest is deleted. Replay opens the envelope from Start.
  prior.run = { ...prior.run, state, ...(state !== 'running' ? { workflowCustodyState: 'settled', finishedAt: prior.run.updatedAt } : {}) };
  if (field) {
    prior.resultEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'final_result', accountId: 'account-1', runId },
      finalResult: { kind: 'happier.workflow-final-result.v1', result: { kind: 'json',
        value: { continuationRevision: kept, privateOutput: 'Only the committed revision is a replay operand' } },
        producerInvocation: { recordId: 'historical-step' } },
    }));
  }
  const oldEnvelope = prior.acceptedEnvelope;
  const opened = WorkflowRunGetResultV1Schema.parse(await owner.execute({
    actionId: 'workflow.run.get', input: { runId }, context: { surface: 'ui' },
  }));
  const again = prepareWorkflowRunStartV1({
    definition: opened.definition, acceptedContext: opened.acceptedContext, replay: { runId: opened.run.id, ...(intent === undefined ? {} : { intent }) },
  });
  const run = WorkflowRunStartRequestV1Schema.parse({ runId: newRunId, source: again.source, inputs: again.inputs });
  const second = field ? bindManagedRunStartV1({ ownComputer: true, directory: '/old/workspace', workflowRun: run },
    { homeId: 'home', managedId: 'deleted-computer', machineId: 'old-guest' })
    : bindManagedRunStartV1({ ownComputer: true, workflowRun: run },
      { homeId: 'home', managedId: 'replacement-computer', machineId: 'new-guest' });
  const mismatch = { code: 'target_unavailable', details: { reason: 'target_binding_mismatch' } };
  if (state === 'running') {
    await expect(start(second)).rejects.toMatchObject(mismatch);
    await expect(owner.execute({ actionId: 'workflow.run.cancel', input: { runId, expectedRevision: prior.run.revision },
      context: { surface: 'ui', authority: 'present_user', externalActionTarget: { kind: 'machine', machineId: second.project.machineId } },
    })).rejects.toMatchObject(mismatch);
    expect(stored.has(newRunId)).toBe(false);
  } else if (field) {
    await expect(start(second)).resolves.toMatchObject({ admission: 'created', run: { id: newRunId, machineId: 'old-guest' } });
    const reopened = WorkflowRunGetResultV1Schema.parse(await owner.execute({
      actionId: 'workflow.run.get', input: { runId: newRunId }, context: { surface: 'ui' },
    }));
    expect(reopened.authoredDefinition).toEqual(opened.authoredDefinition);
    expect(reopened.acceptedContext.inputs.previousRoundContext).toEqual({
      runId, state, outcomes: [], continuation: { revision: kept, replacementComputer: false },
      ...(field === 'replacement' ? { replacement: { revision: kept } } : {}),
    });
  } else {
    await expect(start({ ...second, input: { ...second.input, managedCreation: undefined } })).rejects.toMatchObject(mismatch);
    await expect(start(second)).resolves.toMatchObject({ admission: 'created', run: { id: newRunId, machineId: 'new-guest' } });
    const reopened = await owner.execute({ actionId: 'workflow.run.get', input: { runId: newRunId }, context: { surface: 'ui' } });
    expect(reopened).toMatchObject({
      authoredDefinition: opened.authoredDefinition,
      acceptedContext: { workspaceTarget: { project: { machineId: 'new-guest', directory: '/new/workspace', checkoutRootPath: '/new/workspace' } } },
    });
    await expect(start(second)).resolves.toMatchObject({ admission: 'existing', run: { id: newRunId } });
  }
  expect(stored.get(runId)?.acceptedEnvelope).toBe(oldEnvelope);
});

it('classifies a readable stored snapshot rejected by the current schema as unreadable history', async () => {
  const snapshot = runSnapshot();
  const envelope = JSON.parse(snapshot.acceptedEnvelope);
  envelope.v.content.workDepth = 'obsolete-development-shape';
  snapshot.acceptedEnvelope = JSON.stringify(envelope);
  const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async () => snapshot }));
  await expect(owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: { surface: 'cli' } }))
    .rejects.toMatchObject({ code: 'history_not_readable' });
});
it.each([true, false])('reads a pre-execution invocation refusal only for the matching Run (%s)', async (matchingRun) => {
  const automationId = 'automation-1';
  const invocationId = '22222222-2222-4222-8222-222222222222';
  const failureCause = { phase: 'workflow.trigger_admission', errorClass: 'Error',
    errorCode: 'target_unavailable', httpStatus: null, diagnostic: { reason: 'detached_execution_unavailable' } } as const;
  const raw = sealAutomationRunFailureDetailStoredEnvelopeV1({ mode: 'plain',
    correspondence: { automationId, runId: matchingRun ? runId : invocationId }, detail: 'Private detail', failureCause });
  const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async () => {
    throw Object.assign(new Error('HTTP 422'), { response: { status: 422, data: { error: 'target_unavailable',
      preExecutionFailure: { automationId, envelope: JSON.stringify(raw) } } } });
  } }));
  const action = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs: owner });
  const context = { surface: 'cli' as const };
  for (const call of [
    action({ actionId: 'workflow.run.invocations.get', input: { runId, invocationId }, context }),
    action({ actionId: 'workflow.run.invocations.list', input: { runId, includeContent: true }, context }),
  ]) {
    const outcome = await call;
    expect(outcome).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    if (matchingRun) expect(outcome).toMatchObject({ failureCause, details: { reason: 'detached_execution_unavailable' } });
    else expect(outcome).not.toMatchObject({ failureCause: { diagnostic: expect.anything() } });
  }
});

it.each([true, false])('opens the typed input refusal only for the matching Run (%s)', async (matchingRun) => {
  const automationId = 'automation-1';
  const failureCause = { phase: 'workflow.trigger_admission', errorClass: 'Error',
    errorCode: 'invalid_input', httpStatus: null, workflowInputReason: 'unknown_field' } as const;
  const envelope = sealAutomationRunFailureDetailStoredEnvelopeV1({ mode: 'plain', detail: 'Private detail',
    correspondence: { automationId, runId: matchingRun ? runId : `${runId}-other` }, failureCause });
  const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async () => {
    throw Object.assign(new Error('HTTP 422'), { response: { status: 422, data: { error: 'invalid_input',
      preExecutionFailure: { automationId, envelope: JSON.stringify(envelope) } } } });
  } }));
  const outcome = await createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs: owner })({
    actionId: 'workflow.run.get', input: { runId }, context: { surface: 'cli' },
  });
  expect(outcome).toMatchObject({ ok: false, errorCode: 'invalid_input' });
  if (matchingRun) expect(outcome).toMatchObject({ failureCause });
  else expect(outcome).not.toMatchObject({ failureCause: { workflowInputReason: expect.anything() } });
});

it.each([true, false])('opens the saved item refusal only for the matching Run (%s)', async (matchingRun) => {
  const automationId = 'automation-1';
  const errorCode = SAVED_CONTENT_AUTHORSHIP_REQUIRED;
  const details = { savedContentKind: 'preset' } as const;
  const failureCause = { phase: 'workflow.trigger_admission', errorClass: 'Error', errorCode, httpStatus: null, details } as const;
  const detail = 'Private detail from the saved item';
  const envelope = sealAutomationRunFailureDetailStoredEnvelopeV1({ mode: 'plain', detail,
    correspondence: { automationId, runId: matchingRun ? runId : `${runId}-other` }, failureCause });
  const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async () => {
    throw Object.assign(new Error('HTTP 422'), { response: { status: 422, data: { error: errorCode,
      preExecutionFailure: { automationId, envelope: JSON.stringify(envelope) } } } });
  } }));
  const outcome = await createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs: owner })({
    actionId: 'workflow.run.get', input: { runId }, context: { surface: 'cli' },
  });
  expect(outcome).toMatchObject({ ok: false, errorCode });
  if (matchingRun) expect(outcome).toMatchObject({ error: detail, details, failureCause });
  else {
    expect(outcome).not.toHaveProperty('failureCause.details');
    expect(outcome).not.toHaveProperty('details');
    expect(outcome).not.toHaveProperty('error', detail);
  }
});

it.each([
  { run: { state: 'failed', errorCode: 'provider_unavailable' }, details: { reason: 'ended_before_start', state: 'failed', errorCode: 'provider_unavailable' }, says: 'provider_unavailable' },
  { run: { state: 'cancelled' }, details: { reason: 'ended_before_start', state: 'cancelled' }, says: 'cancelled' },
  { run: { state: 'failed', errorCode: 'provider_unavailable' }, sealed: true, details: undefined, says: 'unavailable' },
  { run: { state: 'queued' }, details: undefined, says: 'unavailable' },
  { run: null, details: undefined, says: 'unavailable' },
] as const)('says why a Run ended before its start, from the row its reader may list (%j)', async ({ run, details, says, ...row }) => {
  const { run: base, keyCensus, displayEnvelope } = runSnapshot();
  const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
    if (operation.operation === 'list') return { runs: run ? [{ ...base, workflowCustodyState: 'settled', ...run }] : [],
      displayEnvelopesByRunId: 'sealed' in row ? { [runId]: displayEnvelope } : {}, keyCensusByRunId: { [runId]: keyCensus } };
    throw Object.assign(new Error('HTTP 422'), { response: { status: 422, data: { error: 'content_unavailable' } } });
  } }));
  const outcome = await createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs: owner })({
    actionId: 'workflow.run.get', input: { runId }, context: { surface: 'agent' },
  });
  expect(outcome).toMatchObject({ ok: false, errorCode: 'content_unavailable', error: expect.stringContaining(says) });
  if (details) expect(outcome).toMatchObject({ details });
  else expect(outcome).not.toHaveProperty('details');
});

it.each([
  { errorCode: 'source_unavailable', file: 'nightly.yaml' },
  { errorCode: 'approval_required', file: 'nightly.yaml' },
  { errorCode: 'invalid_input', file: 'nightly.yaml' },
  { errorCode: 'source_unavailable', file: null },
  { errorCode: 'source_unavailable', file: 'nightly.yaml', pullRequest: true },
  { errorCode: 'approval_required', file: null },
  { errorCode: 'approval_required', file: 'nightly.yaml', byHand: true },
  { errorCode: 'approval_required', file: null, byHand: true },
] as const)('names the refused repository Run from its exact source, when still saved (%j)', async ({ errorCode, file, ...start }) => {
  const { run: base, keyCensus } = runSnapshot();
  const automationId = 'automation-1';
  const triggerId = 'byHand' in start ? null : 'schedule-1';
  const at = Date.parse(base.createdAt);
  const origin = WorkflowRunSummaryV1Schema.shape.origin.parse({
    kind: 'automation', automationId,
    cause: triggerId === null ? { kind: 'manual', invokedAt: at } : { kind: 'trigger', triggerId, triggerRevision: 0, occurredAt: at, occurrenceKey: 'A'.repeat(43),
      ...('pullRequest' in start ? { triggerKind: 'pluginEvent', evidence: {
        eventRef: { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-lifecycle-v1' },
        sourceSelectorId: 'c0569064-d4f5-4efb-9fee-8cc23c4036ff' } }
        : { triggerKind: 'schedule', evidence: { scheduledFor: at } }) },
  });
  const deps = ownerDeps({ execute: async operation => {
    if (operation.operation === 'list') return {
      runs: [{ ...base, origin, state: 'failed', workflowCustodyState: 'settled', errorCode }],
      acceptedEnvelopesByRunId: {}, keyCensusByRunId: { [runId]: keyCensus },
    };
    throw Object.assign(new Error('HTTP 422'), { code: 'content_unavailable', status: 422 });
  } });
  const readScheduledRepositoryFiles = vi.fn(async () => file ? [{ automationId, triggerId, file }] : []);
  const owner = createWorkflowAccountRunActionOwner({ ...deps, readScheduledRepositoryFiles });
  const action = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs: owner });
  const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;

  const page = await action({ actionId: 'workflow.run.list', input: { runId }, context });
  expect(page).toMatchObject({ runs: [{ id: runId, errorCode }], metadataByRunId: {
    [runId]: { kind: 'repository_source_refusal', file },
  } });
  expect(readScheduledRepositoryFiles).toHaveBeenCalledExactlyOnceWith([{ automationId, triggerId }], undefined);
  const detail = await action({ actionId: 'workflow.run.get', input: { runId }, context });
  expect(detail).toMatchObject({ ok: false, details: { reason: 'ended_before_start', errorCode } });
});

const definition = validateWorkflowDefinition({
  version: 1,
  defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
  blocks: ['work'],
}).normalizedDefinition!;

const acceptedSnapshotResult = await materializeWorkflowAcceptedSnapshotV1({
  definition,
  context: {
    source: { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: null },
    inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' },
    workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
    origin: { kind: 'direct', originSessionId: 'origin-1' },
    authorization: { principal: { kind: 'host' } },
  },
  admission: { kind: 'user' },
  effects: { resolveTargetAvailability: async () => true },
});

const locatorRepairDefinitions = createWorkflowDefinitionActions({
  artifactStore: {
    read: async () => { throw new Error('ordinary definition read was not routed'); },
    update: async () => { throw new Error('ordinary definition write was not routed'); },
    list: async () => { throw new Error('unexpected definition list'); },
    create: async () => { throw new Error('unexpected definition create'); },
    delete: async () => { throw new Error('unexpected definition delete'); },
  },
  encodeListCursor: () => { throw new Error('unexpected definition cursor'); },
});

it('refuses locator repair before the original Run has settled', async () => {
  const snapshot = runSnapshot();
  const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
    expect(operation).toMatchObject({ operation: 'get', runId });
    return snapshot;
  } }));
  const executor = createActionExecutor({
    workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions: locatorRepairDefinitions, runs: owner }),
  });
  const result = await executor.execute('workflow.run.locator_repair.search', {
    runId, occurrences: ['22222222-2222-4222-8222-222222222222'],
  }, { surface: 'cli', authority: 'present_user' });
  expect(result).toMatchObject({ ok: false, errorCode: 'invalid_input' });
});

it('refuses locator repair search by another person', async () => {
  const snapshot = runSnapshot();
  const owner = createWorkflowAccountRunActionOwner({
    ...ownerDeps({ execute: async operation => {
      expect(operation).toMatchObject({ operation: 'get', runId });
      return { ...snapshot, run: { ...snapshot.run, state: 'failed', workflowCustodyState: 'settled' } };
    } }),
    resolveAccountId: async () => 'another-account',
  });
  const executor = createActionExecutor({
    workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions: locatorRepairDefinitions, runs: owner }),
  });
  expect(await executor.execute('workflow.run.locator_repair.search', {
    runId, occurrences: ['22222222-2222-4222-8222-222222222222'],
  }, { surface: 'cli', authority: 'present_user' })).toMatchObject({ ok: false, errorCode: 'run_access_denied' });
});

let receiveLocatorRepairStart: ((input: unknown, invocation: ExternalActionRequesterInvocationV1,
  context: Pick<ActionExecutorContext, 'actionRequestId' | 'externalActionTarget'>,
  start: (input: unknown, context: ActionExecutorContext) => Promise<ActionExecuteResult>) => Promise<ActionExecuteResult>) | undefined;

export function useLocatorRepairStartReceiver(receiver: NonNullable<typeof receiveLocatorRepairStart>) {
  receiveLocatorRepairStart = receiver;
}

it.each([{ mode: 'plain', scenario: 'accept' }, { mode: 'plain', scenario: 'conflict' }, { mode: 'e2ee', scenario: 'accept' }, { mode: 'plain', scenario: 'group_conflict' }, { mode: 'plain', scenario: 'start_throws' }, { mode: 'plain', scenario: 'changed_child' }, { mode: 'plain', scenario: 'duplicate_leaf' }, { mode: 'plain', scenario: 'child_only' }, { mode: 'plain', scenario: 'removed_child_execution' }, { mode: 'plain', scenario: 'already_updated_changed_leaf' }, { mode: 'plain', scenario: 'suite_engine' }, { mode: 'plain', scenario: 'input_engine' }, { mode: 'plain', scenario: 'child_engine' }, { mode: 'plain', scenario: 'agent_unavailable' },
  { mode: 'plain', scenario: 'suite_loop' }, { mode: 'plain', scenario: 'suite_loop_reordered' }, { mode: 'plain', scenario: 'suite_branch' }, { mode: 'plain', scenario: 'token_suite' }, { mode: 'e2ee', scenario: 'token_suite' }, { mode: 'plain', scenario: 'suite_shared_setup' },
  { mode: 'plain', scenario: 'unreadable_child' }, { mode: 'plain', scenario: 'second_saved_control' },
  { mode: 'plain', scenario: 'review_saved_root' }, { mode: 'plain', scenario: 'review_repository_root' },
  { mode: 'plain', scenario: 'second_repository_control' }, { mode: 'plain', scenario: 'repository_accept' }, { mode: 'plain', scenario: 'repository_input_consent' },
  { mode: 'plain', scenario: 'repository_unapproved_before_accept' }, { mode: 'plain', scenario: 'repository_grant_unavailable' },
  { mode: 'plain', scenario: 'repository_proof_failed_run_unavailable' },
  { mode: 'plain', scenario: 'repository_proof_search_unavailable' },
  { mode: 'plain', scenario: 'repository_repair_of_repeat' },
  { mode: 'plain', scenario: 'repository_repair_of_repair' },
  { mode: 'plain', scenario: 'repository_relay_unrelated_yaml_edit' },
  { mode: 'plain', scenario: 'repository_relay_changed_value' },
  { mode: 'plain', scenario: 'repository_relay_agent' }, { mode: 'plain', scenario: 'repository_relay_plugin' },
  { mode: 'plain', scenario: 'repository_relay_trigger' }, { mode: 'plain', scenario: 'repository_relay_assistant' },
  { mode: 'plain', scenario: 'repository_relay_other_account' },
  { mode: 'plain', scenario: 'repository_edited_before_accept' }, { mode: 'plain', scenario: 'repository_edited_after_write' },
  { mode: 'plain', scenario: 'repository_other_requester' }, { mode: 'plain', scenario: 'repository_agent_accept' }, { mode: 'plain', scenario: 'token_repository' }, { mode: 'e2ee', scenario: 'token_repository' }, { mode: 'e2ee', scenario: 'captured_browser_open' }, { mode: 'e2ee', scenario: 'captured_browser_profile_only' },
  { mode: 'e2ee', scenario: 'project_with_owed_team_key' }, { mode: 'plain', scenario: 'suite_loop_rebound' },
  { mode: 'plain', scenario: 'suite_loop_rebound_shared_setup' }, { mode: 'plain', scenario: 'superseded_search' }, { mode: 'plain', scenario: 'superseded_accept' }] as const)(
  'reopens the $mode search for repair $scenario', async ({ mode, scenario: requestedScenario }) => {
  const reboundWithSetup = requestedScenario === 'suite_loop_rebound_shared_setup';
  const reboundChild = requestedScenario === 'suite_loop_rebound' || reboundWithSetup;
  const scenario = requestedScenario === 'suite_loop_rebound' || requestedScenario === 'suite_loop_rebound_shared_setup'
    ? 'suite_loop' : requestedScenario;
  const superseded = scenario === 'superseded_search' || scenario === 'superseded_accept';
  const replacementChildId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const occurrence = '22222222-2222-4222-8222-222222222222';
  const stepId = '33333333-3333-4333-8333-333333333333';
  const definitionId = '44444444-4444-4444-8444-444444444444';
  const childOccurrence = '55555555-5555-4555-8555-555555555555';
  const childId = '66666666-6666-4666-8666-666666666666';
  const captureBrowserOpen = scenario === 'captured_browser_open' || scenario === 'captured_browser_profile_only';
  const secondControl = scenario === 'second_saved_control' || scenario === 'second_repository_control';
  const fromReview = scenario === 'review_saved_root' || scenario === 'review_repository_root';
  const alternateCaller = scenario.startsWith('repository_relay_');
  const secondRepair = scenario === 'repository_repair_of_repair';
  const searchId = workflowLocatorRepairSearchRunIdV1(runId);
  const proofReadFailure = scenario === 'repository_proof_failed_run_unavailable' ? { runId, code: 'waiting_for_keys' }
    : scenario === 'repository_proof_search_unavailable' ? { runId: searchId, code: 'storage_unavailable' } : undefined;
  const repositoryInputConsent = proofReadFailure !== undefined || alternateCaller || secondRepair || scenario === 'repository_repair_of_repeat' || scenario === 'repository_input_consent' || scenario === 'repository_edited_before_accept'
    || scenario === 'repository_edited_after_write' || scenario === 'repository_other_requester' || scenario === 'repository_agent_accept'
    || scenario === 'repository_unapproved_before_accept' || scenario === 'repository_grant_unavailable';
  const repository = repositoryInputConsent || scenario === 'repository_accept' || scenario === 'token_repository' || scenario === 'second_repository_control' || scenario === 'review_repository_root';
  const repoPath = '.happier/workflows/ledger.yaml';
  const repoRef = `repo:${repoPath}`;
  let repairedDigest = 'a'.repeat(64);
  let originalDigest = 'a'.repeat(64);
  let repositoryYaml = '';
  let digest = originalDigest;
  let trustedDigest = scenario === 'repository_unapproved_before_accept' ? undefined : originalDigest;
  const repositoryConsent = () => digest === trustedDigest ? 'trusted' as const
    : trustedDigest === undefined ? 'review_required' as const : 'changed_since_approved' as const;
  const duplicateLeaf = scenario === 'duplicate_leaf';
  // A Full token started this suite. Home lets its settled Run start the search, but read no Workflow.
  const byToken = scenario === 'token_suite' || scenario === 'token_repository';
  const suiteBranch = scenario === 'suite_branch' || scenario === 'token_suite';
  const reorderedSizes = scenario === 'suite_loop_reordered';
  const loopSuite = scenario === 'suite_loop' || reorderedSizes;
  const scopedSuiteTest = loopSuite || suiteBranch;
  const sharedSetup = scenario === 'suite_shared_setup';
  const suite = scopedSuiteTest || sharedSetup;
  const testScope = loopSuite ? [{ kind: 'iteration' as const, blockId: 'repeat', index: 1 }]
    : suiteBranch ? [{ kind: 'branch' as const, blockId: 'matrix', branchId: 'second' }] : [];
  const childOnly = scenario === 'child_only' || scopedSuiteTest;
  const changedChild = scenario === 'changed_child' || scenario === 'removed_child_execution';
  const unreadableChild = scenario === 'unreadable_child';
  const hasChild = scenario === 'group_conflict' || changedChild || childOnly || scenario === 'already_updated_changed_leaf'
    || scenario === 'suite_engine' || scenario === 'child_engine' || unreadableChild || sharedSetup;
  const grouped = hasChild || duplicateLeaf || secondControl;
  const requestId = 'repair-search-request';
  const occurrences = reboundWithSetup ? [occurrence, childOccurrence] : childOnly ? [childOccurrence] : sharedSetup ? [occurrence] : grouped ? [occurrence, childOccurrence] : [occurrence];
  const oldLocator = 'role=button[name="Save filter"]';
  const newLocator = 'role=button[name="Keep filter"]';
  const literalBindings = (input: Record<string, unknown>) => Object.fromEntries(
    Object.entries(input).map(([name, value]) => [name, { kind: 'literal', value }]));
  const browserView = { browserSessionId: 'ledger', viewId: 'ledger' };
  const failedInput = { v: 1, automationRequestId: 'click', ...browserView, navigationGeneration: 0,
    requestedBy: 'user', requesterRef: { kind: 'user', id: 'account-1' }, actionKind: 'click',
    payload: { locator: oldLocator, button: 'left' } };
  function browserInput(actionKind: 'click' | 'check') {
    return literalBindings({ ...failedInput, actionKind, automationRequestId: actionKind });
  }
  const startingAddress = scenario === 'captured_browser_profile_only'
    ? 'https://user:password@ledger.example.test/settings' : 'https://ledger.example.test/settings';
  const openTarget = { kind: 'externalUrl', targetId: 'app-under-test', url: startingAddress };
  const savedProfileId = 'starting-profile';
  const openInput = { commandId: 'open', kind: 'openView', platform: 'web', ...browserView,
    target: openTarget, profileId: savedProfileId };
  const unrelatedOpenInput = { ...openInput, commandId: 'other-open', viewId: 'other-view',
    target: { ...openTarget, url: 'https://other.example.test/' }, profileId: 'other-profile' };
  const emulation = { kind: 'preset', presetId: 'phone' };
  const viewportInput = { commandId: 'viewport', kind: 'setViewport', ...browserView, emulation };
  const codexTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
  const codexChoice = { agentTarget: codexTarget, modelSelection: { v: 1, updatedAt: 4,
    ref: { agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'chosen-model', providerConnectionId: 'chosen-account' } } };
  const legacySuiteChoice = { agentTarget: codexTarget, modelSelection: null, teamCredentialBindings: [{
    v: 1, slot: { kind: 'provider_model' }, teamId: 'team-a', resourceId: 'resource-a', expectedResourceRevision: 1,
    deliveryMode: 'brokered',
    providerModelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'chosen-model' },
  }] };
  const childChoice = scenario === 'suite_engine'
    ? { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } }
    : scenario === 'child_engine' || scenario === 'agent_unavailable' ? codexChoice : undefined;
  const selectInput = { ...failedInput, actionKind: 'select', automationRequestId: 'select',
    payload: { locator: '#invoice-status', value: 'paid' } };
  const childAuthored = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: childChoice,
    ...(suite || repositoryInputConsent ? { purpose: 'test' } : {}),
    ...(captureBrowserOpen ? { purpose: 'test', inputs: [{ name: 'app_url', valueType: 'string', required: true }] } : {}),
    ...(repositoryInputConsent ? { inputs: [{ name: 'app_url', valueType: 'string', required: true },
      { name: 'step_2_operand', valueType: 'string', required: false, default: 'paid' }] } : {}),
    blocks: [
    ...(captureBrowserOpen ? [
      { kind: 'action', id: 'open-page', actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1, input: { ...literalBindings(openInput),
        target: { kind: 'object', fields: { ...literalBindings(openTarget), url: { kind: 'input', name: 'app_url' } } } } },
      { kind: 'action', id: 'set-viewport', actionId: 'browser.view.setViewport', input: literalBindings(viewportInput) },
      { kind: 'action', id: 'open-other', actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1, input: literalBindings(unrelatedOpenInput) },
    ] : []),
    { kind: 'action', id: 'save-filter', actionId: 'browser.automation.click',
      execution: { workspace: { kind: 'inherit' } },
      input: { ...browserInput('click'), payload: { kind: 'literal', value: { locator: oldLocator, button: 'left' } } } },
    { kind: 'action', id: 'verify-filter', actionId: secondControl ? 'browser.automation.click' : 'browser.automation.check',
      input: secondControl ? { ...browserInput('click'), payload: { kind: 'literal', value: { locator: oldLocator, button: 'left' } } }
        : { ...browserInput('check'), payload: { kind: 'literal', value: { locator: oldLocator, expect: { kind: 'visible' } } } } },
    ...(repositoryInputConsent ? [
      { kind: 'action', id: 'open-page', actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1, input: { ...literalBindings(openInput),
        target: { kind: 'object', fields: { ...literalBindings(openTarget), url: { kind: 'input', name: 'app_url' } } } } },
          { kind: 'action', id: 'select-status', actionId: 'browser.automation.select', input: { ...literalBindings(selectInput),
        payload: { kind: 'object', fields: { locator: { kind: 'literal', value: '#invoice-status' },
          value: { kind: 'input', name: 'step_2_operand' } } } } },
      { kind: 'action', id: 'open-from-result', actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1, input: { ...literalBindings(openInput),
        target: { kind: 'object', fields: { ...literalBindings(openTarget),
          url: { kind: 'result', producer: { blockId: 'verify-filter' }, path: ['url'] } } } } },
    ] : []),
  ] });
  const testCall = { kind: 'workflow', id: 'child-test', workflowRef: childId, input: {} };
  const siblingTest = { ...testCall, id: 'other-test' };
  const root = suite ? WorkflowDefinitionV1Schema.parse({ version: 1, purpose: 'suite', blocks: [
    ...(sharedSetup || reboundWithSetup ? [{ kind: 'group', id: 'setup', purpose: 'setup', body: childAuthored.blocks }] : []),
    loopSuite ? { kind: 'loop', id: 'repeat',
      repetition: { kind: 'items', items: { kind: 'literal', value: ['Phone', 'Desktop'] }, execution: 'sequential', failurePolicy: 'collect_outcomes' },
      body: [testCall] }
      : suiteBranch ? { kind: 'parallel', id: 'matrix', failurePolicy: 'collect_outcomes',
        branches: [{ id: 'first', blocks: [siblingTest] }, { id: 'second', blocks: [testCall] }] } : testCall,
    ...(suiteBranch ? [] : [siblingTest]),
  ] }) : duplicateLeaf
    ? WorkflowDefinitionV1Schema.parse({ ...childAuthored, blocks: [{ kind: 'loop', id: 'repeat',
      repetition: { kind: 'items', items: { kind: 'literal', value: [1, 2] }, execution: 'sequential', failurePolicy: 'collect_outcomes' },
      body: childAuthored.blocks }] })
    : hasChild ? WorkflowDefinitionV1Schema.parse({ ...childAuthored, defaults: scenario === 'suite_engine' ? legacySuiteChoice : {},
    blocks: [...childAuthored.blocks, { kind: 'workflow', id: 'child-test', workflowRef: childId, input: {} }] }) : childAuthored;
  const authored = repository && !repositoryInputConsent ? WorkflowDefinitionV1Schema.parse({ ...root,
    inputs: [{ name: 'app_url', valueType: 'string', required: true }] })
    : scenario === 'input_engine' ? WorkflowDefinitionV1Schema.parse({ ...root,
    inputs: [{ name: 'engine', valueType: 'json', required: true }],
    blocks: [{ kind: 'step', id: 'choose-agent', execution: { engine: { kind: 'input', name: 'engine' } },
      document: { text: 'Prepare the test.', references: [], attachments: [] } }, ...root.blocks] }) : root;
  if (repositoryInputConsent) {
    repositoryYaml = await serializeWorkflowDocumentYamlV1({ kind: 'happier.workflow', version: 1, definition: authored });
    originalDigest = computeSha256HexDigest(repositoryYaml);
    digest = originalDigest;
    if (trustedDigest !== undefined) trustedDigest = digest;
  }
  const workspaceTarget = { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } };
  const initialRevision = { headerVersion: 1, bodyVersion: 1 };
  const savedRoot = fromReview ? WorkflowDefinitionV1Schema.parse({ ...authored, purpose: 'test',
    savedFrom: { reviewId: 'review-1', expectationId: 'a'.repeat(64) } }) : authored;
  let saved = { definitionId, revision: initialRevision, definition: savedRoot, metadata: { title: 'Ledger' }, access: 'owner' as const };
  let savedChild = { ...saved, definitionId: childId, definition: childAuthored };
  const replacementChild = { ...savedChild, definitionId: replacementChildId,
    definition: WorkflowDefinitionV1Schema.parse({ ...childAuthored, blocks: [{ ...childAuthored.blocks[0], id: 'different-step' }] }) };
  const base = runSnapshot();
  const { encryption, census } = await currentRunAccountFixture(mode);
  const teamCensus = scenario === 'project_with_owed_team_key' ? { visibleTeamId: 'team-a', recipients: [await waitingMember()] } : {};
  const keys = new Map<string, Awaited<ReturnType<typeof prepareWorkflowRunDataKeyV1>>>();
  const snapshots = new Map<string, typeof base>();
  const recordRun = async (id: string, request: ReturnType<typeof WorkflowRunStartRequestV1Schema.parse>, state: 'failed' | 'succeeded') => {
    const source = request.source.kind === 'inline' ? { kind: 'inline' as const }
      : request.source.kind === 'repo' ? { kind: 'repo' as const, workflow: repoRef, digest }
      : { kind: 'saved' as const, definitionId, revision: request.source.kind === 'saved' ? request.source.revision ?? saved.revision : saved.revision, savedBy: null };
    const definition = request.source.kind === 'inline' ? request.source.definition : saved.definition;
    const testSelection = request.testSelection ? await resolveWorkflowRunTestSelectionV1({
      definition, request: request.testSelection, readDefinition: async () => ({ definition: savedChild.definition }),
      matchesChangedPaths: () => false,
    }) : undefined;
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
      context: { source, inputs: request.inputs ?? {}, machineId: 'machine-a', executionTarget: { kind: 'session' }, workspaceTarget,
        ...(testSelection ? { testSelection } : {}),
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async ({ selection }) => {
        if (scenario !== 'agent_unavailable' || id !== searchId) return true;
        expect(selection.agentTarget).toEqual(codexTarget);
        return { code: 'target_unavailable', reason: 'agent_not_installed', agentId: 'codex' };
      },
        readScheduledRoleAgentInventory: async () => [{ target: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, title: 'Codex' }],
        readWorkflowDefinition: async ref => ref.kind === 'artifact' && ref.artifactId === childId ? { definition: savedChild.definition, sourceKey: childId } : null,
        readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))) },
    });
    if (!accepted.ok) throw createActionExecuteFailureError({ ok: false, errorCode: accepted.error.code,
      error: accepted.error.code, details: accepted.error, effectAttempted: false });
    const keyCensus = { ...census, runId: id };
    const key = await prepareWorkflowRunDataKeyV1({ accountId: 'account-1', encryption, census: keyCensus, randomBytes });
    keys.set(id, key);
    const wrapped = key.recipientKeyEnvelopes[0]?.encryptedDataKey ?? null;
    snapshots.set(id, { ...base, run: { ...base.run, id, state, workflowCustodyState: 'settled' }, keyCensus: { ...keyCensus, ...teamCensus, callerDataEncryptionKey: wrapped, dataEncryptionKey: wrapped },
      acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        ...key.runCrypto, randomBytes, binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: id }, acceptedSnapshot: source.kind === 'repo' ? { ...accepted.snapshot, repositoryDigests: { [repoRef]: digest } }
          : { ...accepted.snapshot, ...(scenario === 'project_with_owed_team_key' ? { visibleTeamId: 'team-a' } : {}) },
      })) });
    return accepted.snapshot.testSelection;
  };
  const recordProgress = (id: string, rowId: string, progressValues: Record<string, unknown>, lifecycle: 'completed' | 'failed' | 'superseded',
    { parentRecordId, sequence, memberOrdinal, attempt = '0' }: {
      parentRecordId: string | null; sequence: string; memberOrdinal: string; attempt?: string;
    } = { parentRecordId: null, sequence: '1', memberOrdinal: '0' }) => {
    const index = WorkflowRunInvocationIndexV1Schema.parse({ id: rowId, runId: id, sequence, parentRecordId,
      memberOrdinal, attempt, contentRevision: '0', lifecycle,
      createdAt: base.run.createdAt, updatedAt: base.run.updatedAt });
    const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
      logicalInvocationRecordId: rowId, attempt, ...progressValues });
    const key = keys.get(id);
    if (!key) throw new Error('expected_run_key');
    return { index, parentRevision: 0, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      ...key.runCrypto, randomBytes, binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId: id,
        recordId: rowId, sequence, parentRecordId, memberOrdinal, attempt }, progress,
    })) };
  };
  const setupSelection = { kind: 'exact' as const, tests: [{ blockId: 'child-test' }, { blockId: 'other-test' }] };
  await recordRun(runId, WorkflowRunStartRequestV1Schema.parse({ runId,
    ...(sharedSetup ? { testSelection: setupSelection } : {}),
    source: repository ? { kind: 'repo', workflow: repoRef } : { kind: 'saved', definitionId, revision: initialRevision },
    ...(scenario === 'input_engine' ? { inputs: { engine: codexChoice } } : {}),
    ...(captureBrowserOpen || repository ? { inputs: { app_url: startingAddress } } : {}) }), 'failed');
  const rootRecordId = '77777777-7777-4777-8777-777777777777';
  const placement = (sequence: number) => ({
    parentRecordId: rootRecordId, sequence: String(sequence), memberOrdinal: String(sequence - 1),
  });
  const retainedAction = (actionId: string, input: Record<string, unknown>) => ({
    kind: 'action', actionId, actionRequestId: String(input.commandId ?? input.automationRequestId), localInputId: actionId, input,
  });
  const redProgress = recordProgress(runId, occurrence, { blockKind: 'action',
    invocationPath: { blockId: 'save-filter', scope: duplicateLeaf ? [{ kind: 'iteration', blockId: 'repeat', index: 0 }] : [] },
    reason: { code: 'selector_not_found' },
    ...(captureBrowserOpen ? { execution: retainedAction('browser.automation.click', failedInput) } : {}),
  }, 'failed', placement(captureBrowserOpen ? 4 : 1));
  const completedAction = (id: string, blockId: string, sequence: number, actionId: string, input: Record<string, unknown>) =>
    recordProgress(runId, id, { blockKind: 'action', invocationPath: { blockId, scope: [] },
      execution: retainedAction(actionId, input),
      result: { v: 1, commandId: input.commandId, status: 'dispatched', adapterKind: 'chromiumSidecar', events: [] },
    }, 'completed', placement(sequence));
  const rootProgress = (replaced: boolean) => recordProgress(runId, rootRecordId,
    { blockKind: 'root', invocationPath: { blockId: '$root', scope: [] } }, replaced ? 'superseded' : 'failed',
    { parentRecordId: null, sequence: '0', memberOrdinal: '0' });
  let replaced = scenario === 'superseded_search';
  const nextRootId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const replacementProgress = superseded ? [
    recordProgress(runId, nextRootId, { blockKind: 'root', invocationPath: { blockId: '$root', scope: [] },
      logicalInvocationRecordId: rootRecordId, previousAttemptRecordId: rootRecordId }, 'failed',
    { parentRecordId: null, sequence: '2', memberOrdinal: '0', attempt: '1' }),
    recordProgress(runId, 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', { blockKind: 'action',
      invocationPath: { blockId: 'save-filter', scope: [] }, logicalInvocationRecordId: occurrence,
      previousAttemptRecordId: occurrence }, 'completed',
    { parentRecordId: nextRootId, sequence: '3', memberOrdinal: '0', attempt: '1' }),
  ] : [];
  const retainedBrowserRows = captureBrowserOpen ? [
    completedAction('88888888-8888-4888-8888-888888888888', 'open-page', 1, BROWSER_VIEW_OPEN_ACTION_ID_V1, openInput),
    completedAction('99999999-9999-4999-8999-999999999999', 'set-viewport', 2, 'browser.view.setViewport', viewportInput),
    completedAction('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'open-other', 3, BROWSER_VIEW_OPEN_ACTION_ID_V1, unrelatedOpenInput),
    redProgress,
  ] : [];

  const childProgress = grouped ? recordProgress(runId, childOccurrence, { blockKind: 'action',
    invocationPath: { blockId: secondControl ? 'verify-filter' : 'save-filter', scope: secondControl ? []
      : duplicateLeaf ? [{ kind: 'iteration', blockId: 'repeat', index: 1 }] : [...testScope, { kind: 'workflow', blockId: 'child-test' }] },
    reason: { code: 'selector_ambiguous' } }, 'failed', placement(2)) : undefined;

  const originalRows = () => [rootProgress(replaced), ...(captureBrowserOpen ? retainedBrowserRows : [redProgress]),
    ...(childProgress ? [childProgress] : []), ...(replaced ? replacementProgress : [])];
  const observed: { searchStep?: ReturnType<typeof readWorkflowLocatorRepairSearchStepV1> } = {};
  let searchProgress: ReturnType<typeof recordProgress>;
  let secondFailedRunId: string | undefined;
  let secondSearchId: string | undefined;
  let secondRows: ReturnType<typeof recordProgress>[] = [];
  let secondSearchStep: ReturnType<typeof readWorkflowLocatorRepairSearchStepV1>;
  let secondSearchProgress: ReturnType<typeof recordProgress> | undefined;
  const rowsFor = (id: string) => id === runId ? originalRows() : secondRows;
  let rerunId: string | undefined;
  let proofReadFailed = false;
  let admittedRerun = false;
  let racedChild = false;
  const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
    if (operation.operation === 'get') {
      if (rerunId && proofReadFailure?.runId === operation.runId) {
        proofReadFailed = true;
        throw Object.assign(new Error(proofReadFailure.code), { code: proofReadFailure.code });
      }
      const snapshot = snapshots.get(operation.runId);
      if (snapshot) return snapshot;
      throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
    }
    if (operation.operation === 'list') {
      const listed = operation.request.runId ? snapshots.get(operation.request.runId) : undefined;
      return { runs: listed ? [listed.run] : [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} };
    }
    if (operation.operation === 'invocations.get' && (operation.runId === runId || operation.runId === secondFailedRunId)) {
      const invocation = rowsFor(operation.runId).find(row => row.index.id === operation.invocationId);
      if (!invocation) throw Object.assign(new Error('invocation_not_found'), { code: 'invocation_not_found' });
      return { invocation };
    }
    if (operation.operation === 'invocations.list' && (operation.runId === runId || operation.runId === secondFailedRunId)) {
      const current = rowsFor(operation.runId).filter(({ index }) =>
        (!Object.hasOwn(operation, 'parentRecordId') || index.parentRecordId === operation.parentRecordId)
        && (operation.memberOrdinal === undefined || index.memberOrdinal === operation.memberOrdinal));
      return { parentRevision: 0, keyCensus: snapshots.get(operation.runId)?.keyCensus, invocations: current.map(row => row.index),
        progressEnvelopesByInvocationId: Object.fromEntries(current.map(row => [row.index.id, row.contentEnvelope])) };
    }
    if (operation.operation === 'invocations.list' && operation.runId === searchId) {
      return { parentRevision: 0, invocations: [searchProgress.index], progressEnvelopesByInvocationId: { [stepId]: searchProgress.contentEnvelope } };
    }
    if (operation.operation === 'invocations.list' && operation.runId === secondSearchId && secondSearchProgress) {
      return { parentRevision: 0, invocations: [secondSearchProgress.index],
        progressEnvelopesByInvocationId: { [stepId]: secondSearchProgress.contentEnvelope } };
    }
    if ((loopSuite || repositoryInputConsent) && operation.operation === 'admit') {
      admittedRerun = true;
      const id = String(operation.runId);
      const run = id === runId ? { ...base.run, id, state: 'failed' as const, workflowCustodyState: 'settled' as const } : { ...base.run, id };
      snapshots.set(id, { ...base, run, keyCensus: { ...census, runId: id }, acceptedEnvelope: String(operation.acceptedEnvelope) });
      return { run, kind: 'created' };
    }
    // The Home refuses run-key.commit here too: a search only reads.
    throw new Error(`unexpected_storage_operation:${operation.operation}`);
  } }), resolveEncryption: async () => encryption,
    ...(repositoryInputConsent ? {
      resolveLocalAuthenticatedStarter: async context => ({ requestRef: 'original-press',
        requester: { accountId: context.runtimeAccountId ?? 'account-1', serverId: 'home' } }),
      admitProjectWorkspace: async () => ({
        ok: true as const, checkoutRootPath: '/repo',
        prepareWorkspace: async () => ({ ok: true as const, workspaceTarget }),
        openRepository: async () => ({ get: async () => ({ workflow: repoRef, path: repoPath, digest, consent: repositoryConsent(), yaml: repositoryYaml,
          document: { kind: 'happier.workflow' as const, version: 1 as const, definition: saved.definition } }) }),
      }),
    } : {}),
    ...(loopSuite || repositoryInputConsent ? {
      definitions: { get: async ({ definitionId: id }) => id === childId ? savedChild : id === replacementChildId ? replacementChild : saved },
      prepareWorkspace: async () => ({ ok: true as const, workspaceTarget }),
      resolveMaterializationContext: async () => ({ effects: {
        resolveTargetAvailability: async () => true,
        readWorkflowDefinition: async ref => ref.kind !== 'artifact' ? null : ref.artifactId === childId
          ? { definition: savedChild.definition, sourceKey: childId } : ref.artifactId === replacementChildId
            ? { definition: replacementChild.definition, sourceKey: replacementChildId } : null,
        readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
      } }),
    } : {}),
    ...(scenario === 'project_with_owed_team_key' ? { resolveSubjectServerId: async () => runFixtureHomeId, randomBytes } : {}),
  });
  const workflowAction = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions: locatorRepairDefinitions, runs: owner });
  const startAction = createActionExecutor({ workflowAction, actionAutomations: createEmptyActionAutomationPortV1() });
  const executor = createActionExecutor({
    workflowAction,
    ...(byToken ? { actionAutomations: createEmptyActionAutomationPortV1() } : {}),
    // The target Machine is an external Action transport. Storage and dispatch above use the Run owner.
    executeOrdinaryChildAction: async ({ actionId, input, context }) => {
      // The transport accepts only the public target, never the accepted Run's fuller workspace facts.
      ExternalActionTargetV1Schema.parse(context.externalActionTarget);
      if (actionId === WORKFLOW_DEFINITION_GET_ACTION_ID_V1) {
        if (byToken && context.authority !== 'present_user') return { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied' };
        if (repository) return { ok: true, result: { workflow: repoRef, path: repoPath, digest, consent: repositoryConsent(),
          document: { kind: 'happier.workflow', version: 1, definition: saved.definition }, yaml: repositoryYaml } };
        if (unreadableChild && 'definitionId' in input && input.definitionId === childId) {
          return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
        }
        return { ok: true, result: 'definitionId' in input && input.definitionId === childId ? savedChild : saved };
      }
      if (actionId === WORKFLOW_DEFINITION_UPDATE_ACTION_ID_V1) {
        if (repository) {
          const request = WorkflowRepositoryDefinitionUpdateRequestV1Schema.parse(input);
          if (!('definition' in request) || request.expectedHash !== digest) return {
            ok: false, errorCode: 'currentness_conflict', error: 'currentness_conflict',
          };
          if (secondControl) {
            expect(admitPresentUserConfirmationV1(actionId, { ...request, expectedHash: 'f'.repeat(64) }, context)).toBeNull();
          }
          const approval = admitPresentUserConfirmationV1(actionId, request, context);
          if (approval?.decidingAccountId !== 'account-1') return {
            ok: false, errorCode: 'approval_required', error: 'approval_required',
          };
          const updated = WorkflowDefinitionV1Schema.parse(request.definition);
          if (repositoryInputConsent) {
            const edited = await editWorkflowYamlLocatorsV1(repositoryYaml, saved.definition, updated, request.locatorEdits ?? []);
            if (edited === null) throw new Error('locator edit did not match the YAML');
            repositoryYaml = edited;
            repairedDigest = computeSha256HexDigest(edited);
          } else {
            repairedDigest = digest === 'a'.repeat(64) ? 'b'.repeat(64) : 'c'.repeat(64);
          }
          saved = { ...saved, definition: updated };
          digest = repairedDigest;
          if (scenario !== 'repository_grant_unavailable') trustedDigest = digest;
          const written = { workflow: repoRef, path: repoPath, digest, consent: repositoryConsent() };
          if (scenario === 'repository_edited_after_write') digest = 'd'.repeat(64);
          return { ok: true, result: written };
        }
        const request = WorkflowDefinitionUpdateRequestV1Schema.parse(input);
        if (scenario === 'group_conflict' && request.definitionId === childId && !racedChild) {
          racedChild = true;
          savedChild = { ...savedChild, revision: { headerVersion: 1, bodyVersion: 3 } };
        }
        const current = request.definitionId === childId ? savedChild : saved;
        if (request.expectedRevision.bodyVersion !== current.revision.bodyVersion) {
          return { ok: false, errorCode: 'currentness_conflict', error: 'currentness_conflict' };
        }
        const updated = { ...current, revision: { ...current.revision, bodyVersion: current.revision.bodyVersion + 1 },
          definition: WorkflowDefinitionV1Schema.parse(request.definition) };
        if (request.definitionId === childId) savedChild = updated;
        else saved = updated;
        return { ok: true, result: updated };
      }
      if (actionId !== WORKFLOW_RUN_START_ACTION_ID_V1) throw new Error('unexpected_child');
      const request = WorkflowRunStartRequestV1Schema.parse(input);
      if (!request.runId) throw new Error('expected_run_id');
      if (request.source.kind === 'inline') {
        const step = readWorkflowLocatorRepairSearchStepV1(request.source.definition);
        const previousSearchRunId = step?.marker.previousSearchRunId;
        expect(request.inputs).toEqual({ repair: { runId: step?.marker.runId, occurrences,
          ...(previousSearchRunId ? { previousSearchRunId } : {}) } });
        if (request.runId === searchId) observed.searchStep = step;
        if (request.runId === secondSearchId) secondSearchStep = step;
        await recordRun(request.runId, request, 'succeeded');
      } else {
        if (rerunId && !secondControl && !secondRepair) return { ok: false, errorCode: 'currentness_conflict', error: 'currentness_conflict' };
        if (repository) {
          expect(request.source).toMatchObject({ kind: 'repo', workflow: repoRef, locatorRepairDigests: { [repoRef]: repairedDigest } });
          expect(request.inputs).toEqual({ app_url: startingAddress,
            ...(repositoryInputConsent ? { step_2_operand: 'paid' } : {}) });
        } else if (request.source.kind !== 'saved' || request.source.definitionId !== definitionId
          || request.source.revision?.headerVersion !== saved.revision.headerVersion
          || request.source.revision.bodyVersion !== saved.revision.bodyVersion) {
          return { ok: false, errorCode: 'currentness_conflict', error: 'currentness_conflict' };
        }
        rerunId = request.runId;
        if (alternateCaller) {
          expect(request.source).toMatchObject({ locatorRepair: { failedRunId: runId, searchRunId: searchId, occurrence } });
          const base: ActionExecutorContext = { ...freshContext, actionRequestId: 'other-start' };
          const callers: Record<string, ActionExecutorContext> = {
            repository_relay_agent: { ...base, surface: 'agent', authority: 'account_automation',
              actionCaller: { kind: 'session', sessionId: 'a-session' } },
            repository_relay_plugin: { ...base, surface: 'plugin',
              actionCaller: { kind: 'plugin', pluginId: 'example.plugin', startedBy: 'user' } },
            repository_relay_trigger: { ...base, workflowTriggerAsk: true },
            repository_relay_assistant: { ...base, surface: 'api', authority: 'account_automation',
              externalActionCredential: { accountId: 'account-1', principalId: 'assistant', credentialId: 'assistant-token',
                parentTokenId: null, grant: API_TOKEN_FULL_GRANT_V1 } },
            repository_relay_other_account: { ...base, runtimeAccountId: 'account-2' },
          };
          if (scenario === 'repository_relay_changed_value') {
            const attempted = await startAction.execute(WORKFLOW_RUN_START_ACTION_ID_V1, {
              ...request, inputs: { ...request.inputs, app_url: 'https://other.example.test/' },
            }, base);
            expect(attempted).toMatchObject({ ok: true, result: { admission: 'created' } });
            const actual = acceptedRun(request.runId);
            expect(actual.source).toMatchObject({ versionApproval: { inputNames: ['step_2_operand'] } });
            expect(openConsent(actual, 'select-status')).toMatchObject([{ actionId: 'browser.automation.select' }]);
            return attempted;
          }
          let attempted;
          if (scenario === 'repository_relay_unrelated_yaml_edit') {
            repositoryYaml += '# another approved change\n';
            digest = computeSha256HexDigest(repositoryYaml);
            trustedDigest = digest;
            attempted = await startAction.execute(WORKFLOW_RUN_START_ACTION_ID_V1, {
              ...request, source: { ...request.source, locatorRepairDigests: { [repoRef]: digest } },
            }, base);
            expect(attempted).toMatchObject({ ok: true, result: { admission: 'created' } });
            expect(snapshots.has(request.runId)).toBe(true);
          } else {
            attempted = await startAction.execute(WORKFLOW_RUN_START_ACTION_ID_V1, request, callers[scenario]!);
          }
          if (attempted.ok && snapshots.has(request.runId)) {
            const actual = acceptedRun(request.runId);
            expect(openConsent(actual)).toEqual([]);
            expect(openConsent(actual, 'select-status')).toEqual([]);
          } else {
            expect(snapshots.has(request.runId)).toBe(false);
          }
          return attempted;
        }
        if (repositoryInputConsent && receiveLocatorRepairStart) {
          const invocation = projectExternalActionRequesterInvocationContextV1({ ...context, surface: 'ui',
            actionCaller: context.actionCaller ?? { kind: 'host' } });
          if (!invocation) throw new Error('locator repair requester did not project');
          return receiveLocatorRepairStart(request, invocation, context, (input, computerContext) =>
            startAction.execute(WORKFLOW_RUN_START_ACTION_ID_V1, input, computerContext));
        }
        if (repositoryInputConsent) return startAction.execute(WORKFLOW_RUN_START_ACTION_ID_V1, request,
          { ...freshContext, actionRequestId: context.actionRequestId });
        if (loopSuite) return startAction.execute(WORKFLOW_RUN_START_ACTION_ID_V1, request, context);
        const testSelection = await recordRun(request.runId, request, 'succeeded');
        if (scenario === 'start_throws') throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
        return { ok: true, result: { run: { ...base.run, id: request.runId }, admission: 'created',
          ...(testSelection ? { testSelection } : {}) } };
      }
      return { ok: true, result: { run: { ...base.run, id: request.runId }, admission: 'created' } };
    },
  });
  const context = { surface: 'cli' as const, authority: 'present_user' as const, actionRequestId: requestId };
  const freshContext = { ...context, actionCaller: { kind: 'host' as const }, runtimeAccountId: 'account-1', serverId: 'home',
    callerPermissionMode: 'default' as const, externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a',
      project: { machineId: 'machine-a', directory: '/repo' } } };
  const acceptedRun = (id: string) => {
    const stored = snapshots.get(id);
    if (!stored?.acceptedEnvelope) throw new Error('expected_accepted_run');
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: id },
      envelope: parseWorkflowStoredContentEnvelopeV1(stored.acceptedEnvelope) });
    if (opened.kind !== 'available') throw new Error('expected_available_run');
    return opened.content;
  };
  const openConsent = (run: WorkflowAcceptedSnapshotV1, blockId = 'open-page') => {
    const approval = run.source.kind === 'repo' ? run.source.versionApproval : undefined;
    if (approval?.kind !== 'start') return [];
    const select = blockId === 'select-status';
    return projectWorkflowTriggerConsentSteps({
      definition: run.authoredDefinition, children: run.frozenChildren, deployment: false, unreviewedValues: true,
      materializedLeaves: run.materializedLeaves.filter(leaf => leaf.blockId === blockId),
      repository: { execution: { kind: 'action', actionId: select ? 'browser.automation.select' : BROWSER_VIEW_OPEN_ACTION_ID_V1,
        actionRequestId: 'browser-action', localInputId: 'browser-action', input: select ? selectInput : openInput },
        inputs: run.inputs, approvedInputs: new Set(approval.inputNames) },
    });
  };
  if (repositoryInputConsent) {
    // The failed occurrence is supplied by the storage boundary. The fresh Start produces its own approval.
    snapshots.delete(runId);
    const freshInput = WorkflowRunStartRequestV1Schema.parse({
      runId, source: { kind: 'repo', workflow: repoRef }, inputs: { app_url: startingAddress },
    });
    if (scenario === 'repository_repair_of_repeat') {
      const firstRunId = 'adaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      await expect(startAction.execute(WORKFLOW_RUN_START_ACTION_ID_V1, { ...freshInput, runId: firstRunId }, freshContext))
        .resolves.toMatchObject({ ok: true, result: { admission: 'created' } });
      await expect(startAction.execute(WORKFLOW_RUN_START_ACTION_ID_V1, {
        runId, source: { kind: 'inline', definition: acceptedRun(firstRunId).authoredDefinition, replay: { runId: firstRunId } },
      }, freshContext)).resolves.toMatchObject({ ok: true, result: { admission: 'created' } });
    } else if (scenario === 'repository_unapproved_before_accept') {
      // The Project grant store is unavailable. The exact reviewed Start itself can still be admitted.
      const request = { actionId: WORKFLOW_RUN_START_ACTION_ID_V1, input: freshInput, context: freshContext };
      const proposal = await owner.prepareStartApproval(request, {});
      const preview = proposal.approvalPreview;
      const review = preview && typeof preview === 'object' && !Array.isArray(preview) ? preview.repositoryWorkflowReview : undefined;
      expect(review).toBeDefined();
      const approved = { ...request, context: { ...freshContext,
        approvedActionReplay: { artifactId: 'original-approval', repositoryWorkflowReview: review },
        presentUserApproval: { actionId: request.actionId, requestId, artifactId: 'original-approval', decidingAccountId: 'account-1',
          inputDigest: computeActionInputApprovalDigestV1(request.actionId, freshInput) },
      } };
      const admission = await owner.prepareStartApproval(approved, {});
      await expect(admission.executeAdmittedAction!({ ...approved,
        execute: async () => { throw new Error('unexpected_generic_execution'); } })).resolves.toMatchObject({ ok: true, result: { admission: 'created' } });
      expect(trustedDigest).toBeUndefined();
    } else {
      await expect(startAction.execute(WORKFLOW_RUN_START_ACTION_ID_V1, freshInput, freshContext))
        .resolves.toMatchObject({ ok: true, result: { admission: 'created' } });
    }
    expect(openConsent(acceptedRun(runId))).toMatchObject([{ actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1, input: { target: openTarget } }]);
    expect(openConsent(acceptedRun(runId), 'select-status')).toMatchObject([
      { actionId: 'browser.automation.select', input: { payload: selectInput.payload } },
    ]);
    expect(openConsent(acceptedRun(runId), 'open-from-result')).toEqual([]);
    if (scenario === 'repository_input_consent') {
      const repeatedRunId = 'adaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      await expect(startAction.execute(WORKFLOW_RUN_START_ACTION_ID_V1, {
        runId: repeatedRunId, source: { kind: 'inline', definition: acceptedRun(runId).authoredDefinition, replay: { runId } },
      }, freshContext)).resolves.toMatchObject({ ok: true, result: { admission: 'created' } });
      expect(openConsent(acceptedRun(repeatedRunId))).toMatchObject([{ actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1, input: { target: openTarget } }]);
    }
  }
  if (changedChild) {
    savedChild = { ...savedChild, definition: WorkflowDefinitionV1Schema.parse({ ...childAuthored, blocks: [
      { ...childAuthored.blocks[0], ...(scenario === 'changed_child' ? { onFailure: { then: 'continue' } } : { execution: undefined }) }, childAuthored.blocks[1],
    ] }) };
    await expect(executor.execute(WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, { runId, occurrences: [childOccurrence] }, context))
      .resolves.toMatchObject({ ok: false, errorCode: 'currentness_conflict' });
  }
  const input = { runId, occurrences };
  if (fromReview) {
    // Change a different step so the failing locator and its fingerprint are still identical.
    saved = { ...saved, definition: WorkflowDefinitionV1Schema.parse({ ...savedRoot, blocks: [...savedRoot.blocks,
      { kind: 'wait', id: 'real-edit', document: { text: 'New step', references: [], attachments: [] } }] }) };
    await expect(executor.execute(WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, input, context))
      .resolves.toMatchObject({ ok: false, errorCode: 'currentness_conflict' });
    expect(snapshots.has(searchId)).toBe(false);
    saved = { ...saved, definition: savedRoot };
    const admitted = await executor.execute(WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, input, context);
    expect(admitted, JSON.stringify(admitted)).toMatchObject({ ok: true, result: { run: { id: searchId } } });
    expect(snapshots.has(searchId)).toBe(true);
    return;
  }
  if (scenario === 'superseded_search') {
    await expect(executor.execute(WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, input, context))
      .resolves.toMatchObject({ ok: false, errorCode: 'currentness_conflict' });
    expect(snapshots.has(searchId)).toBe(false);
    await expect(executor.execute('workflow.run.invocations.list', { runId, includeContent: true }, context))
      .resolves.toMatchObject({ ok: true, result: { invocations: expect.arrayContaining([
        expect.objectContaining({ id: occurrence, lifecycle: 'failed' }),
        expect.objectContaining({ id: replacementProgress[1]?.index.id, lifecycle: 'completed' }),
      ]) } });
    return;
  }

  if (scenario === 'project_with_owed_team_key') {
    await expect(executor.execute(WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, input, { ...context,
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } }))
      .resolves.toMatchObject({ ok: true, result: { run: { id: searchId } } });
    expect(snapshots.has(searchId)).toBe(true);
    return;
  }
  const admitted = await executor.execute(WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, input, byToken
    ? { surface: 'api', authority: 'account_automation', externalActionExecutionAuthorization: {
      v: 1, token: 'suite-start', binding: { serverIdentityId: 'home', accountId: 'account-1', principalId: 'account-1',
        credentialId: 'token-1', grant: API_TOKEN_FULL_GRANT_V1, custodianAccountId: 'account-1', machineId: 'machine-a',
        installationId: 'installed-machine', actionId: WORKFLOW_RUN_START_ACTION_ID_V1, requestId: 'suite-start',
        requestEnvelopeDigest: 'd'.repeat(43), target: { kind: 'machine', machineId: 'machine-a' } } } }
    : { surface: 'cli', authority: 'present_user' });
  if (scenario === 'agent_unavailable') {
    expect(admitted).toMatchObject({ ok: false, errorCode: 'target_unavailable',
      details: { reason: 'agent_not_installed', agentId: 'codex' } });
    expect(snapshots.has(searchId)).toBe(false);
    return;
  }
  if (!admitted.ok) throw new Error(JSON.stringify(admitted));
  expect(admitted).toMatchObject({
    ok: true, result: { run: { id: searchId } },
  });
  if (scenario === 'accept' && mode === 'plain') {
    await expect(executor.execute(WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, input, context))
      .resolves.toMatchObject({ ok: true, result: { run: { id: searchId } } });
    await expect(executor.execute(WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, input, { ...context, actionRequestId: 'new-search-request' }))
      .resolves.toMatchObject({ ok: true, result: { run: { id: searchId }, admission: 'existing' } });
    const next = { ...input, previousSearchRunId: searchId };
    const nextId = workflowLocatorRepairSearchRunIdV1(runId, searchId);
    await expect(executor.execute(WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, next, context))
      .resolves.toMatchObject({ ok: true, result: { run: { id: nextId }, admission: 'created' } });
    await expect(executor.execute(WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, next, { ...context, actionRequestId: 'another-device' }))
      .resolves.toMatchObject({ ok: true, result: { run: { id: nextId }, admission: 'existing' } });
    await expect(executor.execute(WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, { ...input, previousSearchRunId: runId }, context))
      .resolves.toMatchObject({ ok: false, errorCode: 'currentness_conflict' });
    const reopened = { surface: 'ui' as const, authority: 'present_user' as const };
    await expect(executor.execute('workflow.run.list', { runId: workflowLocatorRepairSearchRunIdV1(runId) }, reopened))
      .resolves.toMatchObject({ ok: true, result: { runs: [{ id: searchId }] } });
    await expect(executor.execute('workflow.run.list', { runId: workflowLocatorRepairSearchRunIdV1(runId, searchId) }, reopened))
      .resolves.toMatchObject({ ok: true, result: { runs: [{ id: nextId }] } });
    await expect(executor.execute('workflow.run.list', { runId: workflowLocatorRepairSearchRunIdV1(runId, nextId) }, reopened))
      .resolves.toMatchObject({ ok: true, result: { runs: [] } });
  }
  const searchStep = observed.searchStep;
  if (!searchStep) throw new Error('expected_search_step');
  if (changedChild || unreadableChild) {
    expect(searchStep.marker.targets).toMatchObject([{ occurrence }]);
    expect(searchStep.marker.refusals).toEqual([{ kind: 'no_repair', occurrence: childOccurrence, oldLocator,
      reason: 'source_refused', errorCode: unreadableChild ? 'target_unavailable' : 'currentness_conflict' }]);
    return;
  }
  if (captureBrowserOpen) {
    expect(searchStep.marker.targets).toMatchObject([{ occurrence,
      browserOpen: { targetId: openTarget.targetId, profileId: savedProfileId,
        ...(scenario === 'captured_browser_open' ? { url: startingAddress } : {}) },
      browserViewport: emulation,
    }]);
    if (scenario === 'captured_browser_profile_only') expect(searchStep.marker.targets[0]?.browserOpen).not.toHaveProperty('url');
    return;
  }
  if (scenario === 'suite_engine') {
    expect(searchStep.step.execution).toEqual({ agentTarget: codexTarget, modelSelection: { v: 2, updatedAt: 0, ref: {
      source: 'team_resource', teamId: 'team-a', resourceId: 'resource-a', expectedResourceRevision: 1,
      deliveryMode: 'brokered', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'chosen-model',
    } }, conversation: { kind: 'fresh' }, permissionMode: 'read-only' });
    return;
  }
  if (scenario === 'input_engine' || scenario === 'child_engine') {
    expect(searchStep.step.execution).toEqual({ ...codexChoice, conversation: { kind: 'fresh' }, permissionMode: 'read-only' });
    return;
  }
  // The Session materializer owns the Browser fact join. Transport it through the ordinary stored progress envelope.
  searchProgress = recordProgress(searchId, stepId, {
    blockKind: 'step', invocationPath: { blockId: searchStep.step.id, scope: [] },
    execution: { kind: 'session', sessionId: 'search-session', localInputId: 'search-input' },
    result: storeWorkflowStepResult(searchStep.step, { kind: 'locator_repair.v1',
      repairs: searchStep.marker.targets.map(source => ({
        kind: 'verified', occurrence: source.occurrence, source,
        locator: (duplicateLeaf || secondControl) && source.occurrence === childOccurrence ? '#other-button' : newLocator, reason: 'Button renamed.',
      })) }),
  }, 'completed');
  if (mode === 'e2ee') {
    const stored = JSON.stringify([snapshots.get(searchId)?.acceptedEnvelope, searchProgress.contentEnvelope]);
    expect(stored).not.toContain('Save filter');
    expect(stored).not.toContain('Keep filter');
  }
  if (scenario === 'conflict') saved = { ...saved, definition: WorkflowDefinitionV1Schema.parse({ ...authored, blocks: [
    { ...authored.blocks[0], onFailure: { then: 'continue' } }, authored.blocks[1],
  ] }), revision: { headerVersion: 1, bodyVersion: 3 } };
  const editedRoot = reboundWithSetup ? WorkflowDefinitionV1Schema.parse({ ...authored, blocks: authored.blocks.map(block =>
    block.kind === 'loop' && block.id === 'repeat' ? { ...block, body: [{ ...testCall, workflowRef: replacementChildId }] } : block) })
    : childOnly ? WorkflowDefinitionV1Schema.parse({ ...authored, blocks: [
    { ...authored.blocks[0], name: 'Edited root step',
      ...(reboundChild ? { body: [{ ...testCall, workflowRef: replacementChildId }] } : {}),
      ...(reorderedSizes ? { repetition: { kind: 'items', items: { kind: 'literal', value: ['Desktop', 'Phone'] },
        execution: 'sequential', failurePolicy: 'collect_outcomes' } } : {}) },
    ...authored.blocks.slice(1),
  ] }) : authored;
  if (childOnly) saved = { ...saved, definition: editedRoot, revision: { headerVersion: 2, bodyVersion: 2 }, metadata: { title: 'Edited root' } };
  if (scenario === 'already_updated_changed_leaf') {
    savedChild = { ...savedChild, definition: WorkflowDefinitionV1Schema.parse({ ...childAuthored, blocks: [
      { ...childAuthored.blocks[0], onFailure: { then: 'continue' }, input: { ...browserInput('click'),
        payload: { kind: 'literal', value: { locator: newLocator, button: 'left' } } } }, childAuthored.blocks[1],
    ] }) };
  }
  const accept = (selected = occurrences, completedSearchId = searchId) => {
    const input = { runId: completedSearchId, occurrences: selected };
    const acceptedContext = repository
      ? bindPresentUserActionConfirmationV1(WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1, input, {
        ...context, surface: 'ui', actionCaller: { kind: 'host' }, runtimeAccountId: 'account-1', serverId: 'home',
      }) : context;
    return executor.execute(WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1, input, acceptedContext);
  };
  if (secondControl) {
    await expect(accept([occurrence])).resolves.toMatchObject({ ok: true, result: {
      writes: [{ outcome: { kind: 'updated' } }], rerun: { admission: 'created' },
    } });
    await expect(accept([childOccurrence])).resolves.toMatchObject({ ok: true, result: {
      writes: [{ outcome: { kind: 'updated' } }], rerun: { admission: 'created' },
    } });
    expect(saved.definition.blocks).toMatchObject([
      { input: { payload: { value: { locator: newLocator, button: 'left' } } } },
      { input: { payload: { value: { locator: '#other-button', button: 'left' } } } },
    ]);
    expect(snapshots.get(runId)?.run.state).toBe('failed');
    return;
  }
  if (scenario === 'superseded_accept') replaced = true;
  if (scenario === 'repository_edited_before_accept') {
    saved = { ...saved, definition: WorkflowDefinitionV1Schema.parse({ ...saved.definition,
      blocks: [...saved.definition.blocks, { kind: 'wait', id: 'outside-edit', document: { text: 'Edited by another person.' } }] }) };
    digest = 'e'.repeat(64);
  }
  if (scenario === 'repository_other_requester') {
    await expect(executor.execute(WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1, { runId: searchId, occurrences },
      { ...context, runtimeAccountId: 'account-2' })).resolves.toMatchObject({ ok: false, errorCode: 'run_access_denied' });
    expect(saved.definition).toEqual(authored);
    expect(rerunId).toBeUndefined();
    return;
  }
  if (scenario === 'repository_agent_accept') {
    const result = await executor.execute(WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1, { runId: searchId, occurrences }, {
      ...context, surface: 'agent', actionCaller: { kind: 'session', sessionId: 'agent-session' },
      runtimeAccountId: 'account-1', callerPermissionMode: 'default', authority: 'account_automation',
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
    expect(saved.definition).toEqual(authored);
    expect(rerunId).toBeUndefined();
    return;
  }
  const result = await accept();
  if (proofReadFailure) {
    expect(proofReadFailed).toBe(true);
    expect(result).toMatchObject({ ok: true, result: { writes: [{ outcome: { kind: 'updated' } }], rerun: { admission: 'created' } } });
    const repaired = acceptedRun(rerunId!);
    expect(repaired.inputs).toEqual({ app_url: startingAddress, step_2_operand: 'paid' });
    expect(trustedDigest).toBe(repairedDigest);
    expect(openConsent(repaired)).toEqual([]);
    expect(openConsent(repaired, 'select-status')).toEqual([]);
    return;
  }
  if (alternateCaller) {
    expect(result).toMatchObject({ ok: true, result: { writes: [{ outcome: { kind: 'updated' } }] } });
    return;
  }
  if (scenario === 'repository_edited_after_write' || scenario === 'repository_grant_unavailable') {
    expect(result).toMatchObject({ ok: true, result: { writes: [{ outcome: { kind: 'updated' } }],
      rerun: { errorCode: scenario === 'repository_edited_after_write' ? 'currentness_conflict' : 'approval_required' },
    } });
    expect(snapshots.has(rerunId!)).toBe(false);
    return;
  }
  if (scenario === 'repository_edited_before_accept') {
    expect(result).toMatchObject({ ok: true, result: { writes: [{ outcome: { kind: 'updated' } }], rerun: { admission: 'created' } } });
    expect(acceptedRun(rerunId!).source).toMatchObject({ digest: repairedDigest });
    expect(openConsent(acceptedRun(rerunId!))).toEqual([]);
    expect(saved.definition.blocks.some(block => block.id === 'outside-edit')).toBe(true);
    return;
  }
  if (superseded || reboundChild || reorderedSizes) {
    expect(result).toMatchObject({ ok: false, errorCode: 'currentness_conflict' });
    expect(savedChild.definition).toEqual(childAuthored);
    expect(savedChild.revision).toEqual(initialRevision);
    expect(saved.definition).toEqual(editedRoot);
    expect(rerunId).toBeUndefined();
    expect(admittedRerun).toBe(false);
    expect(snapshots.get(runId)?.run.state).toBe('failed');
    return;
  }
  if (duplicateLeaf) {
    expect(result).toMatchObject({ ok: false, errorCode: 'invalid_input', details: { code: 'conflicting_locator_proposals', blockId: 'save-filter' } });
    expect(saved.definition).toEqual(authored);
    expect(rerunId).toBeUndefined();
    return;
  }
  if (!result.ok) throw new Error(JSON.stringify(result));
  if (suite) {
    const expected = sharedSetup ? setupSelection : { kind: 'exact', tests: [{ blockId: 'child-test', scope: testScope }] };
    expect(result).toMatchObject({ ok: true, result: {
      writes: [{ definitionRef: sharedSetup ? definitionId : childId, outcome: { kind: 'updated' } }],
      rerun: { run: { id: rerunId }, admission: 'created', testSelection: { request: expected, tests: expected.tests } },
    } });
    await expect(accept()).resolves.toMatchObject({ ok: true, result: {
      writes: [{ outcome: { kind: 'already_updated' } }],
      rerun: { run: { id: rerunId }, admission: 'existing', testSelection: { request: expected, tests: expected.tests } },
    } });
  } else if (scenario === 'conflict') {
    expect(result).toMatchObject({ ok: true, result: { writes: [{ outcome: { errorCode: 'currentness_conflict' } }] } });
    expect(saved.definition.blocks[0]).toMatchObject({ onFailure: { then: 'continue' }, input: { payload: { value: { locator: oldLocator } } } });
    expect(rerunId).toBeUndefined();
  } else if (childOnly) {
    expect(result).toMatchObject({ ok: true, result: { writes: [{ definitionRef: childId, outcome: { kind: 'updated' } }],
      rerun: { admission: 'created' } } });
    expect(saved.definition).toEqual(editedRoot);
  } else if (scenario === 'already_updated_changed_leaf') {
    expect(result).toMatchObject({ ok: true, result: { writes: [
      { definitionRef: definitionId, outcome: { kind: 'updated' } },
      { definitionRef: childId, outcome: { errorCode: 'currentness_conflict' } },
    ] } });
    expect(rerunId).toBeUndefined();
  } else if (grouped) {
    expect(result).toMatchObject({ ok: true, result: { writes: [
      { definitionRef: definitionId, outcome: { kind: 'updated' } },
      { definitionRef: childId, outcome: { errorCode: 'currentness_conflict' } },
    ] } });
    expect(saved.definition.blocks).toMatchObject([
      { input: { payload: { value: { locator: newLocator, button: 'left' } } } }, authored.blocks[1], authored.blocks[2],
    ]);
    expect(savedChild.definition).toEqual(childAuthored);
    expect(rerunId).toBeUndefined();

    savedChild = { ...savedChild, definition: WorkflowDefinitionV1Schema.parse({ ...childAuthored, blocks: [
      { ...childAuthored.blocks[0], input: { ...browserInput('click'),
        payload: { kind: 'literal', value: { locator: newLocator, button: 'left' } } } }, childAuthored.blocks[1],
    ] }) };
    await expect(accept()).resolves.toMatchObject({ ok: true, result: { writes: [
      { definitionRef: definitionId, outcome: { kind: 'already_updated' } },
      { definitionRef: childId, outcome: { kind: 'already_updated' } },
    ], rerun: { admission: 'created' } } });
  } else if (scenario === 'start_throws') {
    expect(result).toMatchObject({ ok: true, result: { writes: [{ outcome: { kind: 'updated' } }],
      rerun: { ok: false, errorCode: 'target_unavailable' } } });
    saved = { ...saved, revision: { ...saved.revision, headerVersion: 2 }, metadata: { title: 'Retitled after acceptance' } };
    await expect(accept()).resolves.toMatchObject({ ok: true, result: {
      writes: [{ outcome: { kind: 'already_updated' } }], rerun: { run: { id: rerunId }, admission: 'existing' },
    } });
  } else {
    expect(result).toMatchObject({ ok: true, result: { writes: [{ outcome: { kind: 'updated' } }], rerun: { admission: 'created' } } });
    expect(saved.definition.blocks).toMatchObject([
      { input: { payload: { value: { locator: newLocator, button: 'left' } } } },
      ...authored.blocks.slice(1),
    ]);
    expect(rerunId).toEqual(expect.any(String));
    expect(rerunId).not.toBe(runId);
    if (repositoryInputConsent) {
      const repaired = acceptedRun(rerunId!);
      expect(trustedDigest).toBe(repairedDigest);
      const laterRunId = 'abaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      await expect(startAction.execute(WORKFLOW_RUN_START_ACTION_ID_V1, {
        runId: laterRunId, source: { kind: 'repo', workflow: repoRef }, inputs: { app_url: startingAddress },
      }, freshContext)).resolves.toMatchObject({ ok: true, result: { admission: 'created' } });
      expect(openConsent(acceptedRun(laterRunId))).toMatchObject([{ actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1,
        input: { target: openTarget } }]);
      const laterRepeatId = 'acaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      await expect(startAction.execute(WORKFLOW_RUN_START_ACTION_ID_V1, {
        runId: laterRepeatId, source: { kind: 'inline', definition: acceptedRun(laterRunId).authoredDefinition,
          replay: { runId: laterRunId } },
      }, freshContext)).resolves.toMatchObject({ ok: true, result: { admission: 'created' } });
      expect(openConsent(acceptedRun(laterRepeatId))).toMatchObject([{ actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1,
        input: { target: openTarget } }]);
      // An outside edit creates a digest that neither Accept nor the subsequent Start reviewed.
      digest = 'f'.repeat(64);
      await expect(startAction.execute(WORKFLOW_RUN_START_ACTION_ID_V1, {
        runId: 'afaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', source: { kind: 'repo', workflow: repoRef },
        inputs: { app_url: startingAddress },
      }, freshContext)).resolves.toMatchObject({ ok: false, errorCode: 'approval_required' });
      digest = repairedDigest;
      expect(repaired.source).toMatchObject({
        digest: repairedDigest, versionApproval: { accountId: 'account-1', inputNames: ['app_url', 'step_2_operand'] },
      });
      expect(openConsent(repaired)).toMatchObject([{ actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1, input: { target: openTarget } }]);
      expect(openConsent(repaired, 'select-status')).toMatchObject([
        { actionId: 'browser.automation.select', input: { payload: selectInput.payload } },
      ]);
      expect(repaired.origin?.authenticatedStarterV1?.requester.accountId).toBe('account-1');
      expect(openConsent(repaired, 'open-from-result')).toEqual([]);
      const repairRepeatId = 'aeaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      await expect(startAction.execute(WORKFLOW_RUN_START_ACTION_ID_V1, {
        runId: repairRepeatId, source: { kind: 'inline', definition: repaired.authoredDefinition, replay: { runId: rerunId! } },
      }, freshContext)).resolves.toMatchObject({ ok: true, result: { admission: 'created' } });
      expect(openConsent(acceptedRun(repairRepeatId))).toMatchObject([
        { actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1, input: { target: openTarget } },
      ]);
      expect(openConsent(acceptedRun(repairRepeatId), 'select-status')).toMatchObject([
        { actionId: 'browser.automation.select', input: { payload: selectInput.payload } },
      ]);
      if (secondRepair) {
        const failedAgain = rerunId!;
        const stored = snapshots.get(failedAgain)!;
        snapshots.set(failedAgain, { ...stored, run: { ...stored.run, state: 'failed', workflowCustodyState: 'settled' } });
        secondFailedRunId = failedAgain;
        secondSearchId = workflowLocatorRepairSearchRunIdV1(failedAgain);
        keys.set(failedAgain, await prepareWorkflowRunDataKeyV1({
          accountId: 'account-1', encryption, census: { ...census, runId: failedAgain }, randomBytes,
        }));
        secondRows = [
          recordProgress(failedAgain, rootRecordId, { blockKind: 'root', invocationPath: { blockId: '$root', scope: [] } }, 'failed',
            { parentRecordId: null, sequence: '0', memberOrdinal: '0' }),
          recordProgress(failedAgain, occurrence, { blockKind: 'action', invocationPath: { blockId: 'save-filter', scope: [] },
            reason: { code: 'selector_not_found' } }, 'failed', placement(1)),
        ];
        await expect(executor.execute(WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, { runId: failedAgain, occurrences }, context))
          .resolves.toMatchObject({ ok: true, result: { run: { id: secondSearchId } } });
        const search = secondSearchStep!;
        secondSearchProgress = recordProgress(secondSearchId, stepId, {
          blockKind: 'step', invocationPath: { blockId: search.step.id, scope: [] },
          execution: { kind: 'session', sessionId: 'next-search-session', localInputId: 'next-search-input' },
          result: storeWorkflowStepResult(search.step, { kind: 'locator_repair.v1',
            repairs: search.marker.targets.map(source => ({
              kind: 'verified', occurrence: source.occurrence, source, locator: '#second-fix', reason: 'Button renamed again.',
            })) }),
        }, 'completed');
        await expect(accept(occurrences, secondSearchId)).resolves.toMatchObject({ ok: true, result: {
          writes: [{ outcome: { kind: 'updated' } }], rerun: { admission: 'created' },
        } });
        expect(rerunId).not.toBe(failedAgain);
        const repairedAgain = acceptedRun(rerunId!);
        expect(repairedAgain.origin?.authenticatedStarterV1?.requester.accountId).toBe('account-1');
        expect(openConsent(repairedAgain)).toMatchObject([{ actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1, input: { target: openTarget } }]);
        expect(openConsent(repairedAgain, 'select-status')).toMatchObject([
          { actionId: 'browser.automation.select', input: { payload: selectInput.payload } },
        ]);
        await expect(accept()).resolves.toMatchObject({ ok: true, result: {
          writes: [{ outcome: { ok: false, errorCode: 'currentness_conflict' } }],
        } });
        return;
      }
    }
    await expect(accept()).resolves.toMatchObject({ ok: true, result: {
      writes: [{ outcome: { kind: 'already_updated' } }], rerun: { run: { id: rerunId }, admission: 'existing' },
    } });
  }
  expect(snapshots.get(runId)?.run.state).toBe('failed');
});

function sealPlainRunDisplay(acceptedSnapshot: WorkflowAcceptedSnapshotV1, id = runId): string {
  return serializeWorkflowStoredContentEnvelopeV1(sealWorkflowRunDisplaySummaryStoredEnvelopeV1({
    mode: 'plain', binding: { v: 1, purpose: 'display_summary', accountId: 'account-1', runId: id },
    displaySummary: projectWorkflowRunDisplaySummaryV1(acceptedSnapshot),
  }));
}

function runSnapshot() {
  if (!acceptedSnapshotResult.ok) throw new Error(`snapshot_fixture_failed: ${acceptedSnapshotResult.error.code}`);
  const run = WorkflowRunSummaryV1Schema.parse({ sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
    id: runId, origin: { kind: 'direct' }, state: 'queued', revision: 0,
    machineId: 'machine-a', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
    finishedAt: null, attentionSeenFailureAt: null, failureUnseen: false, invocationAttentionRequired: false, attentionRequired: false,
    availability: { pause: true, resumeBoundary: false,
       restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  });
  return {
    run,
    managedCreationId: null as string | null,
    ...sealWorkflowRunAcceptedEnvelopesV1({
      mode: 'plain', accountId: 'account-1', runId, acceptedSnapshot: acceptedSnapshotResult.snapshot,
    }),
    checkpointEnvelope: null, resultEnvelope: null,
    keyCensus: WorkflowRunRecipientCensusResponseV1Schema.parse({
      runId, ownerAccountId: 'account-1', visibleTeamId: null, encryptionMode: 'plain', access: 'owner',
      ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
    }),
  };
}

const runFixtureHomeId = 'srv_00000000-0000-4000-8000-000000000001';

function runFixtureEncryption(material: AccountScopedCryptoMaterial) {
  const snapshot = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material });
  return { kind: 'available', material: snapshot, witness: { mode: 'e2ee', version: 1,
    contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(snapshot.contentPublicKeyFingerprint) } } satisfies AvailableAutomationAccountEncryptionV1;
}

async function currentE2eeRunAccountFixture() {
  const census = runSnapshot().keyCensus;
  const recoverySecret = randomBytes(32);
  const encryption = runFixtureEncryption({
    type: 'legacy', secret: recoverySecret, contentRoot: deriveAccountContentRootV2(recoverySecret),
  });
  const { binding } = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
    homeId: runFixtureHomeId, accountId: census.ownerAccountId, recoverySecret, randomBytes,
  });
  const recipient = projectVerifiedOtherResourceRecipientV1(binding);
  return { encryption, census: WorkflowRunRecipientCensusResponseV1Schema.parse({
    ...census, encryptionMode: 'e2ee', ownerAccountCurrentness: encryption.witness,
    ownerWriteRecipient: { kind: 'other', publicKey: base64.encodeBase64(recipient.publicKey),
      bindingFingerprint: recipient.bindingFingerprint },
  }) };
}

it('rejoins a lost Another round reply for an encrypted Workflow Run', async () => {
  const { encryption, census } = await currentE2eeRunAccountFixture();
  const continuationId = '22222222-2222-4222-8222-222222222222';
  const stored = new Map<string, ReturnType<typeof runSnapshot>>();
  const admit = vi.fn();
  const owner = createWorkflowAccountRunActionOwner({
    ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') {
        const existing = stored.get(operation.runId);
        if (existing) return existing;
        if (operation.prepareAdmission) return { run: null, keyCensus: { ...census, runId: operation.runId } };
        throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      }
      if (operation.operation === 'run-key.census') {
        return stored.get(operation.runId)?.keyCensus ?? { ...census, runId: operation.runId };
      }
      if (operation.operation !== 'admit') throw new Error(`Unexpected storage operation: ${operation.operation}`);
      admit(operation.runId);
      const { ownerWriteRecipient: _prospective, ...keyCensus } = census;
      const ownerEnvelope = operation.recipientKeyEnvelopes?.[0]?.encryptedDataKey ?? null;
      const snapshot = runSnapshot();
      const run = { ...snapshot.run, id: operation.runId };
      stored.set(run.id, { ...snapshot, run, acceptedEnvelope: String(operation.acceptedEnvelope),
        keyCensus: { ...keyCensus, runId: run.id, dataEncryptionKey: ownerEnvelope, callerDataEncryptionKey: ownerEnvelope } });
      return { kind: 'created', run };
    } }),
    resolveEncryption: async () => encryption,
    randomBytes,
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async ({ projectTarget }) => ({
      ok: true, workspaceTarget: { project: { ...projectTarget, checkoutRootPath: projectTarget.directory } },
    }),
  });
  const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
    externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } };
  const definition = {
    version: 1,
    inputs: [{ name: 'previousRoundContext', valueType: 'json', required: false }],
    blocks: [{ kind: 'code', id: 'check', input: [], code: 'return true;' }],
  };
  const start = (input: unknown) => owner.execute({ actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
    input: WorkflowRunStartRequestV1Schema.parse(input), context });
  await expect(start({ runId, source: { kind: 'inline', definition } })).resolves.toMatchObject({ admission: 'created' });
  stored.get(runId)!.run.state = 'succeeded';

  const source = { kind: 'inline', definition, replay: { runId, intent: 'another_round' } };
  const retry = { runId: continuationId, source };
  await expect(start(retry)).resolves.toMatchObject({ admission: 'created', run: { id: continuationId } });
  await expect(start(retry)).resolves.toMatchObject({ admission: 'existing', run: { id: continuationId } });
  expect(admit.mock.calls).toEqual([[runId], [continuationId]]);
});

it('prepares a plaintext replay source only for a plain requester', async () => {
  const snapshot = runSnapshot();
  const storage = { execute: async () => snapshot };
  const secret = randomBytes(32);
  const encryption = runFixtureEncryption({ type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) });
  const params = { runId, targetMachineId: 'machine-a', storage };
  await expect(prepareWorkflowReplaySourceV1({ ...params, encryption })).resolves.toBeUndefined();
  await expect(prepareWorkflowReplaySourceV1({ ...params, encryption: { witness: { mode: 'plain' } } }))
    .resolves.toMatchObject({ stepActionIds: expect.any(Array) });
});

it('names the Discussion the earlier Run answered when its replay is prepared', async () => {
  const discussion = { serverId: runFixtureHomeId, discussionId: '7a7b8f43-55c8-4a7b-9f0c-6d2f7e1f4b10' };
  const snapshot = runSnapshot();
  if (!acceptedSnapshotResult.ok) throw new Error('Expected the accepted Run fixture');
  const accepted = acceptedSnapshotResult.snapshot;
  const prepare = (origin: typeof accepted.origin) => prepareWorkflowReplaySourceV1({ runId, targetMachineId: 'machine-a',
    storage: { execute: async () => ({ ...snapshot, acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId }, acceptedSnapshot: { ...accepted, origin },
    })) }) }, encryption: { witness: { mode: 'plain' } } });
  await expect(prepare({ kind: 'direct', discussion: { discussion, messageId: 'message-1', throughSeq: 1 } }))
    .resolves.toMatchObject({ discussionId: discussion.discussionId });
  await expect(prepare({ kind: 'direct' })).resolves.toMatchObject({ discussionId: undefined });
});

it.each(['Agent', 'personal Role', 'personal Role in a nested Workflow'] as const)(
  'sends the accepted sign-ins for a Workflow replay with another %s', async choice => {
  const { encryption, census } = await currentE2eeRunAccountFixture();
  const key = await prepareWorkflowRunDataKeyV1({ accountId: census.ownerAccountId, encryption, census, randomBytes });
  const engine = (id: string, providerConnectionId: string) => ({
    agentTarget: { kind: 'agent' as const, identity: { pluginId: `happier.agent.${id}`, localId: id } },
    modelSelection: { v: 1 as const, updatedAt: 1, ref: { agentTargetKey: `agent:happier.agent.${id}/${id}`, modelId: 'default', providerConnectionId } },
  });
  const roleId = 'personal-reviewer';
  const replacement = engine('claude', 'replacement');
  const roleSources = readRequesterRoleSourcesV1({ changes: { status: 'ready', overrides: {} }, leftOut: [],
    own: { status: 'ready', entries: [{ roleId, role: { name: 'Personal reviewer', instructions: roleInstructionsFromTextV1('Review'),
      enabled: true, engine: replacement.modelSelection.ref, runsAs: { kind: 'session' }, workspaceWrites: 'allow', secondOpinion: 'off' } }] } });
  const nested = choice === 'personal Role in a nested Workflow';
  const work = { kind: 'step', id: 'work', document: { text: 'Work' }, execution: engine('codex', 'authored') };
  const roles = [{ roleId, engine: engine('codex', 'workflow-pin').modelSelection.ref }];
  const child = { version: 1, defaults: {}, roles, blocks: [work] };
  const childRef = 'builtin:child';
  const definition = { version: 1, defaults: {}, ...(nested ? {} : { roles }), blocks: [
    nested ? { kind: 'workflow', id: 'nested', workflowRef: childRef, input: {} } : work,
    { kind: 'step', id: 'keep', document: { text: 'Keep' }, execution: engine('codex', 'untouched') },
  ] };
  const options = { definition, admission: { kind: 'user' as const }, effects: { resolveTargetAvailability: async () => true,
      readWorkflowDefinition: async () => ({ definition: child, sourceKey: childRef }) },
    context: { source: { kind: 'inline' as const }, inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' as const },
      workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
      origin: { kind: 'direct' as const }, authorization: { principal: { kind: 'host' as const } } } };
  const original = await materializeWorkflowAcceptedSnapshotV1(options);
  if (!original.ok || key.runCrypto.mode !== 'e2ee') throw new Error(JSON.stringify(original));
  const agentOverride = { sourceKey: nested ? childRef : '$root', blockId: 'work', ...(choice === 'Agent' ? replacement : { roleId }) };
  const ownRoles = (roleIds: ReadonlySet<string>) => projectRequesterRolesV1({ roleIds, inventory: roleSources,
    overrides: { status: 'ready', overrides: {} } });
  const replay = await materializeWorkflowAcceptedSnapshotV1({ ...options, replay: { snapshot: original.snapshot, agentOverride },
    roleSelection: readRequesterWorkflowRoleSelectionV1(ownRoles(new Set([roleId]))) });
  if (!replay.ok) throw new Error(JSON.stringify(replay.error));
  const stored = runSnapshot();
  const ownKey = key.recipientKeyEnvelopes[0]?.encryptedDataKey ?? null;
  stored.keyCensus = { ...census, dataEncryptionKey: ownKey, callerDataEncryptionKey: ownKey };
  stored.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
    ...key.runCrypto, randomBytes, binding: { v: 1, purpose: 'accepted_snapshot', accountId: census.ownerAccountId, runId },
    acceptedSnapshot: original.snapshot,
  }));
  const sent = await prepareWorkflowReplaySourceV1({ runId, targetMachineId: 'machine-a',
    request: { source: { kind: 'inline', definition, replay: { runId, agentOverride } } },
    storage: { execute: async () => stored }, encryption,
    openOwnerKey: async () => key.runCrypto.mode === 'e2ee' ? key.runCrypto.runDataKey : null,
  });
  const expected = readWorkflowRunSignInNeedsV1({ acceptedStarts: replay.agentStartLeaves });
  expect(expected.providerConnectionIds).toEqual(new Set(['replacement', 'untouched']));
  if (!sent?.signInChoices) throw new Error('Expected the replay start choices');
  const { roleIds } = readWorkflowRunSignInNeedsV1(sent.signInChoices);
  expect(roleIds).toEqual(new Set(choice === 'Agent' ? [] : [roleId]));
  const needs = readWorkflowRunSignInNeedsV1({ ...sent.signInChoices, roles: ownRoles(roleIds) });
  expect(needs.providerConnectionIds).toEqual(expected.providerConnectionIds);
  expect(needs.startAgentTargets).toEqual(expected.startAgentTargets);
});

/** Somebody the Home lists for a Run, without a key yet. */
async function waitingMember() {
  const { binding, ...proof } = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
    homeId: runFixtureHomeId, accountId: 'member', recoverySecret: randomBytes(32), randomBytes });
  return { recipientAccountId: 'member', contentKey: { status: 'unavailable' as const, reason: 'encryption_setup_required' as const },
    signedXWingRecipient: { ...proof, binding }, recipientEd25519Pk: binding.ed25519Pk, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null,
    contentPublicKeyFingerprint: projectVerifiedOtherResourceRecipientV1(binding).bindingFingerprint };
}

async function currentRunAccountFixture(mode: 'plain' | 'e2ee') {
  if (mode === 'e2ee') return currentE2eeRunAccountFixture();
  return { encryption: { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } } satisfies AvailableAutomationAccountEncryptionV1, census: runSnapshot().keyCensus };
}

function retainedRunKeyFixture(encryption: ReturnType<typeof runFixtureEncryption>, dataKey = randomBytes(32)) {
  return { runCrypto: { mode: 'e2ee' as const, runDataKey: dataKey },
    encryptedDataKey: base64.encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'workflow-run', suite: 'legacy', dataKey, randomBytes,
      recipientPublicKey: x25519.getPublicKey(resolveAccountContentSecretKey(encryption.material.material)),
    })) };
}

function ownerDeps(storage: WorkflowAccountRunActionDeps['storage']): WorkflowAccountRunActionDeps {
  return {
    resolveAccountId: async () => 'account-1', storage: { ...storage, execute: async (operation, options) => {
      try { return await storage.execute(operation, options); }
      catch (error) {
        // The storage boundary's prepared get returns a typed missing Run;
        // ordinary get retains the fixture's original not-found behavior.
        if (operation.operation === 'get' && operation.prepareAdmission && error instanceof Error
          && 'code' in error && error.code === 'run_not_found') {
          return { run: null, keyCensus: { ...runSnapshot().keyCensus, runId: operation.runId } };
        }
        throw error;
      }
    } },
    definitions: { get: async () => ({ definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 }, definition, metadata: { title: 'Work' } }) },
    resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
    resolveRunReportPolicy: async () => ({ preset: 'important' }),
    normalizeAbsolutePath: (directory) => directory.startsWith('/') ? directory : null,
    randomBytes: () => { throw new Error('plain_account_does_not_need_keys'); },
  };
}

it.each(['person', 'own Agent', 'another person', 'Run-started', 'archived recipient', 'lost reply'] as const)(
  'hands over an encrypted Workflow result only for the owner and outside a Run (%s)', async caller => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const snapshot = runSnapshot();
    const { encryption, census } = await currentE2eeRunAccountFixture();
    const key = await prepareWorkflowRunDataKeyV1({ accountId: census.ownerAccountId, encryption, census, randomBytes });
    const dataEncryptionKey = key.recipientKeyEnvelopes[0]!.encryptedDataKey;
    snapshot.keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({
      ...census, dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey,
    });
    const origin = { kind: 'direct' as const, originSessionId: 'session-a',
      ...(caller === 'Run-started' ? { executionRunStarter: { kind: 'execution_run' as const, runId, sessionId: 'session-a' } } : {}) };
    snapshot.run.origin = { kind: 'direct', originSessionId: origin.originSessionId };
    Object.assign(snapshot, sealWorkflowRunAcceptedEnvelopesV1({
      ...key.runCrypto, randomBytes, accountId: census.ownerAccountId, runId,
      acceptedSnapshot: { ...acceptedSnapshotResult.snapshot, origin },
    }));
    let recipientSessionId = 'session-a';
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') return snapshot;
      if (operation.operation === 'list') return { runs: [snapshot.run],
        displayEnvelopesByRunId: { [runId]: snapshot.displayEnvelope }, keyCensusByRunId: { [runId]: snapshot.keyCensus } };
      if (operation.operation === 'delivery.handover') {
        if (caller === 'archived recipient') throw Object.assign(new Error('ineligible_state'), { code: 'ineligible_state' });
        if (operation.recipientSessionId === 'legacy-session') {
          const reason = { reason: 'recipient_session_not_encrypted' };
          if (caller === 'person') throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable', details: reason });
          throw Object.assign(new Error('Home refused the recipient'), { response: { status: 422, data: {
            error: 'content_unavailable', details: reason,
          } } });
        }
        expect(openWorkflowResultRecipientStoredEnvelopeV1({
          ...key.runCrypto, binding: { v: 1, purpose: 'result_recipient', accountId: census.ownerAccountId, runId },
          envelope: parseWorkflowStoredContentEnvelopeV1(operation.recipientEnvelope),
        })).toEqual({ kind: 'available', recipientSessionId: 'session-b' });
        recipientSessionId = operation.recipientSessionId;
        if (caller === 'lost reply') throw new TypeError('Failed to fetch');
        return { runId: operation.runId, recipientSessionId };
      }
      throw new Error(`unexpected_storage_operation:${operation.operation}`);
    } }), resolveEncryption: async () => encryption, randomBytes });
    const context: ActionExecutorContext = caller === 'person' || caller === 'Run-started' || caller === 'archived recipient' || caller === 'lost reply' ? { authority: 'present_user' } : {
      surface: 'cli', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'account-1',
      actionCaller: { kind: 'session', sessionId: 'session-a', starterDepth: 0, turnDepth: 0 },
      actionRequestAttributionV1: { requestRef: 'turn', requester: {
        serverId: 'home', accountId: caller === 'own Agent' ? 'account-1' : 'account-2',
      }, persona: { serverId: 'home', sessionId: 'session-a' }, origin: null },
    };
    if (caller === 'person' || caller === 'Run-started') {
      const work = await owner.execute({ actionId: 'workflow.run.list', input: { originSessionId: 'session-a' }, context });
      expect(work.runs).toMatchObject([{ id: runId, resultFollowsRun: caller === 'Run-started' }]);
    }
    const effect = owner.execute({ actionId: WORKFLOW_RUN_HANDOVER_ACTION_ID_V1,
      input: { runId, expectedRecipientSessionId: 'session-a', recipientSessionId: 'session-b' }, context });
    if (caller === 'Run-started' || caller === 'another person' || caller === 'archived recipient') {
      await expect(effect.catch(readActionErrorCodeV1)).resolves.toBe(caller === 'another person' ? 'permission_denied' : 'ineligible_state');
      expect(recipientSessionId).toBe('session-a');
    } else if (caller === 'lost reply') {
      const error = await effect.catch(error => error);
      expect(recipientSessionId).toBe('session-b');
      expect(error).toMatchObject({ code: 'workflow_outcome_unresolved', cause: { message: 'Failed to fetch' } });
    } else {
      await expect(effect).resolves.toEqual({ runId, recipientSessionId: 'session-b' });
      expect(recipientSessionId).toBe('session-b');
      const refusal = owner.execute({ actionId: WORKFLOW_RUN_HANDOVER_ACTION_ID_V1,
        input: { runId, expectedRecipientSessionId: 'session-b', recipientSessionId: 'legacy-session' }, context });
      await expect(refusal.catch(error => normalizeWorkflowActionThrownError(error))).resolves.toMatchObject({
        errorCode: 'content_unavailable', details: { reason: 'recipient_session_not_encrypted' },
        error: 'This result is end-to-end encrypted. Choose one of your own end-to-end encrypted Sessions.',
      });
      expect(recipientSessionId).toBe('session-b');
    }
  },
);

it.each(['scheduled', 'manual'] as const)('opens a retained %s number with its own grant review in batch history and the number page', async kind => {
  const accountId = 'account-1';
  const triggerId = 'check-trigger';
  const automationId = 'check-automation';
  const permissionId = '31313131-3131-4131-8131-313131313131';
  const brokerId = 'check-broker';
  const homeId = 'check-home';
  const triggerRevision = 3;
  const plannedAt = 1_800_000_000_000;
  const at = plannedAt + 10_000;
  const key = randomBytes(32);
  const grant = { answerKey: base64.encodeBase64(key, 'base64url'), brokerId, homeId, triggerRevision };
  const told = kind === 'scheduled';
  const fullReading = { at, period: { from: at - 100, to: at }, outcome: 'crossed', value: 721, limits: [500] };
  const publicReading = { at: at - 20_000, period: { from: at - 200, to: at - 100 }, outcome: 'good', told };
  const operationId = deriveBrokerScheduledJobOperationIdV1({ accountId, brokerId, homeId, permissionId,
    triggerId, triggerRevision, actionId: HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1, scheduledFor: plannedAt });
  const manualOperationId = '24242424-2424-4242-8242-242424242424';
  const replyWith = (sealedAnswer: string) => ({
    readingsByTriggerId: { [triggerId]: [{ runId, automationId, reading: publicReading,
      sealedReading: kind === 'scheduled' ? { kind, permissionId, plannedAt, sealedAnswer }
        : { kind, permissionId, operationId: manualOperationId, sealedAnswer } }] },
  });
  const answerKind = kind === 'scheduled' ? BROKER_DATA_VIEW_DELIVERY_SCHEDULED_READING_ANSWER_KIND_V1 : BROKER_DATA_VIEW_DELIVERY_SCHEDULE_PRESS_ANSWER_KIND_V1;
  const answerOperationId = kind === 'scheduled' ? operationId : manualOperationId;
  const sealedAnswer = sealBrokerAnswerV1(key, answerOperationId, answerKind, { reading: { ...fullReading, told: !told } }, randomBytes);
  const ownerWith = (reviewRevision: number, reply = replyWith(sealedAnswer)) => createWorkflowAccountRunActionOwner({
    ...ownerDeps({ execute: async () => reply }),
    readHostedDataViewReadingGrants: async checks => {
      if (!checks.some(check => check.automationId === automationId && check.triggerId === triggerId)) return new Map();
      return new Map([[triggerId, new Map([[permissionId, { ...grant, triggerRevision: reviewRevision }]])]]);
    },
  });
  const sameAccountOtherDevice = ownerWith(triggerRevision);
  await expect(sameAccountOtherDevice.readCheckHistory([triggerId]))
    .resolves.toEqual(new Map([[triggerId, [{ runId, ...fullReading, told }]]]));
  await expect(sameAccountOtherDevice.readCheckHistoryPage(triggerId))
    .resolves.toEqual({ readings: [{ runId, ...fullReading, told }] });
  if (kind === 'scheduled') {
    await expect(ownerWith(triggerRevision + 1).readCheckHistoryPage(triggerId))
      .resolves.toEqual({ readings: [{ runId, ...publicReading }] });
  }
  const anotherOperationId = '28282828-2828-4282-8282-282828282828';
  const wrongOperation = sealBrokerAnswerV1(key, anotherOperationId, answerKind, { reading: fullReading }, randomBytes);
  await expect(ownerWith(triggerRevision, replyWith(wrongOperation)).readCheckHistoryPage(triggerId))
    .resolves.toEqual({ readings: [{ runId, ...publicReading }] });

  const otherAnswer = sealBrokerAnswerV1(key, answerOperationId, 'unrelated-answer-kind', { reading: fullReading }, randomBytes);
  await expect(ownerWith(triggerRevision, replyWith(otherAnswer)).readCheckHistoryPage(triggerId))
    .resolves.toEqual({ readings: [{ runId, ...publicReading }] });
});

it.each(['replace editions', 'keep reader', 'live files', 'outward handler', 'omit file reads', 'keep file reader'] as const)('prepares private Team Run reuse with a called Workflow: %s', async mode => {
  const notice = {
    kind: 'action' as const, id: 'personal-notice', actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID,
    input: {
      message: { kind: 'literal' as const, value: 'Finished' },
      channels: { kind: 'literal' as const, value: ['old-webhook'] },
      open: { kind: 'literal' as const, value: { kind: 'session', sessionId: 'original-session' } },
    },
  };
  const path = 'reports/current.csv';
  const file = { kind: MENTION_KIND_V1.file, ref: buildMentionRefForKindV1(MENTION_KIND_V1.file, path), label: 'Current export' };
  const token = formatInlineReferenceTokenV1(file);
  const document = { text: token, references: [{ ...file, token }] };
  const liveSteps = mode === 'live files' ? [
    { kind: 'step' as const, id: 'read-live-file', document },
    { kind: 'wait' as const, id: 'review-live-file', document },
  ] : [];
  const publish = {
    kind: 'action' as const, id: 'publish-to-club', name: 'Post the report to the club', actionId: DISCUSSION_CREATE_ACTION_ID_V1,
    input: {
      title: { kind: 'literal' as const, value: 'Shared report' },
      firstMessage: { kind: 'literal' as const, value: { content: { v: 1, parts: [{ t: 'text', text: 'Finished' }] } } },
    },
  };
  const childRef = '0dd83290-97d7-460c-a0a2-50221c416500';
  const grandchildRef = '7c203d57-d23d-4c8f-a565-590c9c390d89';
  const grandchildPublish = { ...publish, id: 'publish-from-finalizer',
    ...(mode === 'outward handler' ? { onFailure: { then: 'continue' as const, steps: [{ ...publish, id: 'publish-failure' }] } } : {}),
  };
  const grandchild = { ...definition,
    defaults: { ...definition.defaults, allowedTools: [DISCUSSION_CREATE_ACTION_ID_V1, ARTIFACT_GET_ACTION_ID_V1] },
    alwaysAtEnd: [grandchildPublish],
  };
  const nestedCall = { kind: 'workflow' as const, id: 'summarize', workflowRef: grandchildRef, input: {} };
  const effectsRef = '6dcba694-983f-49e3-84ac-2adc9d19a704';
  const effectsCall = { kind: 'workflow' as const, id: 'publish-only-call', name: 'Publish the report', workflowRef: effectsRef, input: {} };
  const closedPublish = { ...publish, id: 'publish-only' };
  const omitFileReads = mode === 'omit file reads' || mode === 'keep file reader';
  const keepReader = mode === 'keep reader' || mode === 'keep file reader';
  const childRead = {
    kind: 'action' as const, id: 'read-child-export', name: 'Read the child export', actionId: ARTIFACT_GET_ACTION_ID_V1,
    input: {
      artifactId: { kind: 'literal' as const, value: 'child-export' },
      revision: { kind: 'literal' as const, value: { headerVersion: 4, bodyVersion: 2 } },
    },
  };
  const publishChild = { ...definition, blocks: [{ kind: 'group' as const, id: 'deliver',
    body: [closedPublish, ...(omitFileReads ? [childRead] : [])] }] };
  const effectsResult = { kind: 'result' as const, producer: { blockId: effectsCall.id, scope: { kind: 'current' as const } }, path: [] };
  const reader = { kind: 'step' as const, id: 'read-published-result', document: { text: 'Read the previous result.' }, input: [effectsResult] };
  const childDefinition = { ...definition, blocks: [...definition.blocks, nestedCall, publish, effectsCall,
    ...(keepReader ? [reader] : []), ...liveSteps], finalOutput: effectsResult };
  const sharedDefinition = {
    ...definition,
    inputs: [
      { name: 'fileEdition', valueType: 'json' as const, required: true },
      { name: 'nestedEdition', valueType: 'json' as const, required: true },
      { name: 'fileProject', valueType: 'json' as const, required: true },
    ],
    blocks: [...definition.blocks, {
      kind: 'workflow' as const, id: 'billing', workflowRef: childRef, input: {},
    }, {
      kind: 'action' as const, id: 'read-kept-file', name: 'Read the billing export', actionId: ARTIFACT_GET_ACTION_ID_V1,
      input: {
        artifactId: { kind: 'literal' as const, value: 'kept-billing-export' },
        revision: { kind: 'input' as const, name: 'fileEdition' },
        projectSourceId: { kind: 'input' as const, name: 'fileProject' },
      },
    }, {
      kind: 'action' as const, id: 'read-nested-file', actionId: ARTIFACT_GET_ACTION_ID_V1,
      input: {
        artifactId: { kind: 'input' as const, name: 'nestedEdition', path: ['artifactId'] },
        revision: { kind: 'input' as const, name: 'nestedEdition', path: ['revision'] },
      },
    }],
    alwaysAtEnd: [notice],
    onRunFailure: [{ kind: 'group' as const, id: 'cleanup', body: [{ ...definition.blocks[0]!, id: 'clean' }] }],
  };
  const priorRunId = runId;
  const nextRunId = 'ec0ba551-6680-4bdb-b7ec-ecaddca15bec';
  const discussion = { serverId: 'home', discussionId: 'original-discussion' };
  const admitted: Array<Readonly<Record<string, unknown>>> = [];
  let previous: ReturnType<typeof runSnapshot> | undefined;
  let next: ReturnType<typeof runSnapshot> | undefined;
  let savedChildrenChanged = false;
  const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
    if (operation.operation === 'get') {
      const stored = operation.runId === priorRunId ? previous : next;
      if (stored) return stored;
      throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
    }
    if (operation.operation === 'invocations.list') return { invocations: [] };
    if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
    admitted.push(operation);
    const stored = { ...runSnapshot(), acceptedEnvelope: String(operation.acceptedEnvelope),
      run: { ...runSnapshot().run, id: String(operation.runId) },
      keyCensus: { ...runSnapshot().keyCensus, runId: String(operation.runId) } };
    if (operation.runId === priorRunId) previous = {
      ...stored,
      run: { ...stored.run, state: 'succeeded', sourceArtifactId: 'def-1', visibleTeamId: 'team-a' },
      keyCensus: { ...stored.keyCensus, visibleTeamId: 'team-a' },
    };
    else next = stored;
    return { kind: 'created', run: stored.run };
  } }),
    prepareWorkspace: async ({ projectTarget }) => ({ ok: true, workspaceTarget: { project: {
      ...projectTarget, checkoutRootPath: projectTarget.directory,
    } } }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
      readWorkflowDefinition: async ref => {
        if (savedChildrenChanged || ref.kind !== 'artifact') return null;
        if (ref.artifactId === childRef) return { definition: childDefinition, sourceKey: childRef };
        if (ref.artifactId === grandchildRef) return { definition: grandchild, sourceKey: grandchildRef };
        return ref.artifactId === effectsRef ? { definition: publishChild, sourceKey: effectsRef } : null;
      },
      readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
    } }),
    resolveDiscussionOrigin: async () => ({ discussion, messageId: 'question', throughSeq: 7 }),
  });
  const context = (directory: string) => ({ surface: 'ui' as const, serverId: 'home', authority: 'present_user' as const,
    callerPermissionMode: 'default' as const,
    externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory } } });
  const previousNested = { artifactId: 'scheduled-export', revision: { headerVersion: 1, bodyVersion: 3 } };
  const previousInputs = { fileEdition: { headerVersion: 2, bodyVersion: 4 }, nestedEdition: previousNested, fileProject: 'original-project' };
  await owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({
    runId: priorRunId, source: { kind: 'inline', definition: sharedDefinition, sourceArtifactId: 'def-1', visibleTeamId: 'team-a' },
    inputs: previousInputs,
    origin: { kind: 'discussion', discussion, addressingMessageId: 'question' }, onComplete: { kind: 'originating_discussion' },
  }), context: context('/original') });
  const { acceptedContext, authoredDefinition } = WorkflowActionOutputSchemasV1['workflow.run.get'].parse(await owner.execute({
    actionId: 'workflow.run.get', input: { runId: priorRunId }, context: context('/original'),
  }));
  if (!acceptedContext) throw new Error('expected_accepted_context');
  expect(admitted[0]).toMatchObject({ sourceArtifactId: 'def-1', visibleTeamId: 'team-a' });
  expect(acceptedContext.frozenChildren[childRef]?.blocks.map(block => block.id))
    .toEqual([...definition.blocks.map(block => block.id), nestedCall.id, publish.id, effectsCall.id,
      ...(keepReader ? [reader.id] : []), ...liveSteps.map(block => block.id)]);
  expect(acceptedContext.frozenChildren[effectsRef]?.blocks).toMatchObject([{ id: 'deliver',
    body: [{ id: closedPublish.id }, ...(omitFileReads ? [{ id: childRead.id }] : [])] }]);
  expect(acceptedContext.frozenChildren[grandchildRef]?.alwaysAtEnd?.map(block => block.id))
    .toEqual([grandchildPublish.id]);
  savedChildrenChanged = true;

  const review = preparePrivateWorkflowRunStartV1({ definition: authoredDefinition, acceptedContext });
  if (mode === 'keep reader') {
    expect(review).toMatchObject({ kind: 'unavailable', reason: 'invalid_definition', blockId: reader.id });
    expect(admitted).toHaveLength(1);
    return;
  }
  expect(review).toMatchObject({ kind: 'ready' });
  if (review.kind !== 'ready') throw new Error('expected_private_review');
  expect(review.omittedBlocks).toEqual(expect.arrayContaining(
    [publish, grandchildPublish, closedPublish, ...(omitFileReads ? [] : [effectsCall])]
      .map(block => ({ blockId: block.id, name: block.name })),
  ));
  const confirmed = {
    'read-kept-file': { artifactId: 'verified-billing-export', revision: { headerVersion: 3, bodyVersion: 5 } },
    'read-nested-file': { artifactId: 'user-selected-export', revision: { headerVersion: 7, bodyVersion: 6 } },
  };
  const preparation = { definition: authoredDefinition, acceptedContext };
  if (mode === 'replace editions') {
    for (const [sourceKey, blockId] of [['unknown-source', 'read-kept-file'], ['$root', 'unknown-block']] as const) {
      expect.soft(preparePrivateWorkflowRunStartV1({ ...preparation,
        artifactReplacements: { [sourceKey]: { [blockId]: confirmed['read-kept-file'] } },
      })).toMatchObject({ kind: 'unavailable', reason: 'file_edition_unavailable', sourceKey, blockId });
    }
  }
  if (omitFileReads) {
    expect(review.acceptedFileEditions).toContainEqual({
      sourceKey: effectsRef, blockId: childRead.id, name: childRead.name,
      request: { artifactId: childRead.input.artifactId.value, revision: childRead.input.revision.value },
    });
    expect(preparePrivateWorkflowRunStartV1({ ...preparation, artifactReplacements: { '$root': { [childRead.id]: null } } }))
      .toEqual({ kind: 'unavailable', reason: 'file_edition_unavailable', sourceKey: '$root', blockId: childRead.id });
  }
  let repeat = review;
  if (omitFileReads) {
    const confirmedReview = preparePrivateWorkflowRunStartV1({ ...preparation, artifactReplacements: {
      '$root': { 'read-kept-file': null, 'read-nested-file': confirmed['read-nested-file'] },
      [effectsRef]: { [childRead.id]: null },
    } });
    if (mode === 'keep file reader') {
      expect(confirmedReview).toMatchObject({ kind: 'unavailable', reason: 'invalid_definition', blockId: reader.id });
      expect(admitted).toHaveLength(1);
      return;
    }
    expect(confirmedReview).toMatchObject({ kind: 'ready' });
    if (confirmedReview.kind !== 'ready') throw new Error('expected_omitting_private_review');
    expect(confirmedReview.omittedBlocks).toEqual(expect.arrayContaining([
      { blockId: 'read-kept-file', name: 'Read the billing export' },
      { blockId: childRead.id, name: childRead.name },
      { blockId: effectsCall.id, name: effectsCall.name },
    ]));
    expect(confirmedReview.acceptedFileEditions).toEqual([
      { sourceKey: '$root', blockId: 'read-nested-file', name: 'user-selected-export', request: confirmed['read-nested-file'] },
    ]);
    repeat = confirmedReview;
  } else if (mode === 'replace editions' || mode === 'live files') {
    const confirmedReview = preparePrivateWorkflowRunStartV1(mode === 'replace editions'
      ? { ...preparation, artifactReplacements: { '$root': confirmed } }
      : { ...preparation, inputs: { fileEdition: { headerVersion: 8, bodyVersion: 9 }, fileProject: 'other-project' } });
    if (confirmedReview.kind !== 'ready') throw new Error('expected_confirmed_private_review');
    repeat = confirmedReview;
  }
  if (mode === 'replace editions') {
    expect(repeat.acceptedFileEditions).toEqual([
      { sourceKey: '$root', blockId: 'read-kept-file', name: 'Read the billing export', request: confirmed['read-kept-file'] },
      { sourceKey: '$root', blockId: 'read-nested-file', name: 'user-selected-export', request: confirmed['read-nested-file'] },
    ]);
  }
  if (!omitFileReads) {
    expect(review.acceptedFileEditions).toMatchObject([
      { sourceKey: '$root', blockId: 'read-kept-file',
        request: { artifactId: 'kept-billing-export', revision: previousInputs.fileEdition, projectSourceId: previousInputs.fileProject } },
      { sourceKey: '$root', blockId: 'read-nested-file', request: previousNested },
    ]);
  }
  expect(review.liveFiles).toEqual(liveSteps.map(block => ({ blockId: block.id, name: file.label, path })));
  const { prepared } = repeat;
  expect(prepared.inputs).toEqual(mode === 'live files'
    ? { ...previousInputs, fileEdition: { headerVersion: 8, bodyVersion: 9 }, fileProject: 'other-project' } : previousInputs);
  const request = WorkflowRunStartRequestV1Schema.parse({ runId: nextRunId,
    source: prepared.source, inputs: prepared.inputs, origin: prepared.origin });
  await expect(owner.execute({ actionId: 'workflow.run.start', input: request, context: context('/december') }))
    .resolves.toMatchObject({ admission: 'created', run: { id: nextRunId } });
  const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
    envelope: parseWorkflowStoredContentEnvelopeV1(next!.acceptedEnvelope)!,
    binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: nextRunId } });
  expect(opened).toMatchObject({ kind: 'available', content: { origin: { kind: 'direct' } } });
  expect(opened).not.toHaveProperty('content.origin.discussion');
  expect(opened).not.toHaveProperty('content.origin.originSessionId');
  expect(opened).not.toHaveProperty('content.resultDelivery');
  expect(opened).toHaveProperty('content.authoredDefinition.alwaysAtEnd.0', {
    kind: 'action', id: 'personal-notice', actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID,
    input: { message: { kind: 'literal', value: 'Finished' },
      channels: { kind: 'literal', value: [BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID] } },
  });
  expect(opened).toMatchObject({ content: { frozenChildren: {
    [childRef]: { blocks: [...definition.blocks, nestedCall, ...liveSteps] },
    [grandchildRef]: { blocks: definition.blocks, defaults: { allowedTools: [ARTIFACT_GET_ACTION_ID_V1] } },
  } } });
  expect(opened).not.toHaveProperty(['content', 'frozenChildren', grandchildRef, 'alwaysAtEnd', '0']);
  expect(opened).not.toHaveProperty(['content', 'frozenChildren', childRef, 'finalOutput']);
  expect(opened).not.toHaveProperty(['content', 'frozenChildren', effectsRef]);
  expect(opened).not.toHaveProperty('content.visibleTeamId');
  expect(admitted[1]).toHaveProperty('sourceArtifactId', null);
  expect(opened).toHaveProperty('content.workspaceTarget.project.directory', '/december');
  expect(opened).toMatchObject({ content: { materializedLeaves: expect.arrayContaining(
    repeat.acceptedFileEditions.map(({ blockId, request: actionInput }) => expect.objectContaining({ blockId, actionInput })),
  ) } });
  if (omitFileReads && opened.kind === 'available') {
    const admittedBlocks = opened.content.materializedLeaves.map(leaf => leaf.blockId);
    expect(admittedBlocks).not.toContain('read-kept-file');
    expect(admittedBlocks).not.toContain(childRead.id);
  }
  await expect(owner.execute({ actionId: 'workflow.run.start', input: request, context: context('/december') }))
    .resolves.toMatchObject({ admission: 'existing', run: { id: nextRunId } });
  expect(admitted).toHaveLength(2);
});

it('starts a private Morning Digest with fresh lead authority and an inbox-only notice', async () => {
  const priorLead = { serverId: 'home', sessionId: 'prior-lead' };
  const chosenLead = { serverId: 'home', sessionId: 'chosen-lead' };
  const admit = (definition: WorkflowDefinitionV1, leads: readonly (typeof priorLead)[]) => materializeWorkflowAcceptedSnapshotV1({
    definition,
    admission: { kind: 'user' },
    effects: {
      resolveTargetAvailability: async () => true,
      resolveSessionTarget: async value => {
        const address = ActionSessionAddressV1Schema.safeParse(value);
        return address.success ? { address: address.data, machineId: 'machine-a' } : null;
      },
      readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
    },
    context: {
      source: { kind: 'inline' }, inputs: { leads: [...leads] }, machineId: 'machine-a',
      executionTarget: { kind: 'detached_run' },
      workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
      authorization: { principal: { kind: 'host' } },
    },
  });
  const first = await admit(morningDigest, [priorLead]);
  if (!first.ok) throw new Error(`Morning Digest admission failed: ${first.error.code}`);
  const review = preparePrivateWorkflowRunStartV1({ definition: morningDigest, acceptedContext: first.snapshot });
  expect(review).toMatchObject({ kind: 'ready' });
  if (review.kind !== 'ready') throw new Error(review.reason);
  expect(review.prepared.inputs).not.toHaveProperty('leads');
  await expect(admit(review.prepared.definition, [])).resolves.toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  const fresh = await admit(review.prepared.definition, [chosenLead]);
  if (!fresh.ok) throw new Error(`Private Morning Digest admission failed: ${fresh.error.code}`);
  expect(fresh.snapshot.inputs.leads).toEqual([chosenLead]);
  expect(fresh.snapshot.materializedLeaves.map(leaf => leaf.blockId)).toEqual(first.snapshot.materializedLeaves.map(leaf => leaf.blockId));
  expect(fresh.snapshot.materializedLeaves.find(({ blockId }) => blockId === 'recap')?.sessionAuthorityBindings).toEqual([
    { inputName: 'leads', targets: [{ address: chosenLead, machineId: 'machine-a' }] },
  ]);
  expect(fresh.snapshot.materializedLeaves.find(({ actionId }) => actionId === NOTIFICATION_NOTIFY_ME_ACTION_ID)?.actionInput?.channels)
    .toEqual([BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID]);
});

it.each([
  { name: 'starts a Morning Digest after an unreadable brief and freezes the older span for reopening', saved: true },
  { name: 'starts an unsaved Morning Digest without reading past Runs', saved: false },
])('$name', async ({ saved }) => {
  const previousId = 'cda512cf-0a7d-4863-8161-fd3fe71469e9';
  const unreadableId = 'a4d5fb35-be34-4049-965e-217079bff5e7';
  const sourceArtifactId = 'def-1';
  const firstCreatedAt = '2026-01-02T08:30:00.000Z';
  const firstFinishedAt = '2026-01-02T08:35:00.000Z';
  const fixture = runSnapshot();
  const snapshots = new Map<string, ReturnType<typeof runSnapshot>>();
  const inputs = { leads: [{ serverId: 'home', sessionId: 'lead-a' }, { serverId: 'home', sessionId: 'lead-b' }] };
  let historyAvailable = true;
  let readsAfterHistoryDisabled = 0;
  const rejectHistoryRead = () => {
    readsAfterHistoryDisabled += 1;
    throw new Error('Run history is unavailable');
  };
  let historicalReadError: Error | undefined;
  let listsRuns = true;
  const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
    if (operation.operation === 'get') {
      if (!historyAvailable && operation.runId !== runId) rejectHistoryRead();
      if (operation.runId === unreadableId && historicalReadError) throw historicalReadError;
      const stored = snapshots.get(String(operation.runId));
      if (stored) return stored;
      throw Object.assign(new Error('missing Run'), { code: 'run_not_found' });
    }
    if (operation.operation === 'list') {
      if (!historyAvailable) rejectHistoryRead();
      if (!listsRuns) throw Object.assign(new Error('forbidden'), { response: { status: 403, data: { error: 'run_access_denied' } } });
      const request = WorkflowRunListRequestV1Schema.parse(operation.request);
      expect(request).toMatchObject({ origin: 'direct', starter: 'current_account', states: ['succeeded'], sourceArtifactId });
      const rows = [...snapshots.values()].filter(snapshot => snapshot.run.state === 'succeeded').reverse();
      const page = request.cursor === undefined ? rows.slice(0, 1) : rows.slice(1);
      return { runs: page.map(snapshot => projectWorkflowRunMembershipV1(snapshot.run)),
        ...(request.projection === undefined ? {} : { projection: request.projection }),
        ...(rows.length > 1 && request.cursor === undefined ? { nextCursor: 'older-completed-runs' } : {}),
        acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} };
    }
    if (operation.operation === 'invocations.list') return { invocations: [], parentRevision: 0 };
    if (operation.operation !== 'admit') throw new Error('Unexpected Run storage operation');
    const id = String(operation.runId);
    const succeeded = id !== runId;
    const run = WorkflowRunSummaryV1Schema.parse({ ...fixture.run, id, sourceArtifactId: operation.sourceArtifactId,
      state: succeeded ? 'succeeded' : 'queued', workflowCustodyState: succeeded ? 'settled' : 'pending',
      createdAt: id === previousId ? firstCreatedAt : id === unreadableId ? '2026-01-02T09:00:00.000Z' : '2026-01-03T08:30:00.000Z',
      finishedAt: id === previousId ? firstFinishedAt : id === unreadableId ? '2026-01-02T09:05:00.000Z' : null,
    });
    snapshots.set(id, { ...fixture, run, keyCensus: { ...fixture.keyCensus, runId: id },
      acceptedEnvelope: String(operation.acceptedEnvelope) });
    return { kind: 'created', run };
  } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
      resolveSessionTarget: async value => {
        const selected = ActionSessionAddressV1Schema.safeParse(value);
        return selected.success && inputs.leads.some(({ sessionId }) => selected.data.serverId === 'home' && selected.data.sessionId === sessionId)
          ? { address: selected.data, machineId: 'machine-a' } : null;
      },
      readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
    } }),
  });
  const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
    externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } };
  const press = (id: string, savedSource = true, pressContext = context) => owner.execute({
    actionId: 'workflow.run.start', context: pressContext, input: WorkflowRunStartRequestV1Schema.parse({
      runId: id, source: { kind: 'inline', definition: morningDigest, ...(savedSource ? { sourceArtifactId } : {}) }, inputs,
    }),
  });
  await expect(press(previousId)).resolves.toMatchObject({ admission: 'created' });
  await expect(press(unreadableId)).resolves.toMatchObject({ admission: 'created' });
  if (saved) {
    historicalReadError = Object.assign(new Error('forbidden'), { response: { status: 403, data: { error: 'run_access_denied' } } });
    await expect(press(runId)).rejects.toMatchObject({ code: 'run_access_denied' });
    historicalReadError = Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
    await expect(press(runId)).rejects.toMatchObject({ code: 'storage_unavailable' });
    historicalReadError = undefined;

    // Restricted work on another person's computer can't list this person's Runs. Its digest starts without the earlier one.
    const guestRunId = crypto.randomUUID();
    listsRuns = false;
    const target = { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } };
    const guestContext: ActionExecutorContext = { ...context, externalActionExecutionAuthorization:
      ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'guest-start', binding: { serverIdentityId: 'home',
        accountId: 'account-1', custodianAccountId: 'colleague', restrictedTarget: true, authentication: { kind: 'account', tokenEpoch: 0 },
        machineId: 'machine-a', installationId: 'installed-machine', actionId: 'workflow.run.start', requestId: 'guest-start',
        requestEnvelopeDigest: 'd'.repeat(43), accountEncryptionMode: 'plain', target } }) };
    await expect(press(runId)).rejects.toMatchObject({ code: 'run_access_denied' });
    await expect(press(guestRunId, true, guestContext)).resolves.toMatchObject({ admission: 'created' });
    await expect(owner.execute({ actionId: 'workflow.run.get', input: { runId: guestRunId, includeUsage: false }, context }))
      .resolves.toMatchObject({ acceptedContext: { morningDigestSpan: { kind: 'first', periodMs: 24 * 60 * 60 * 1000 } } });
    listsRuns = true;
    snapshots.delete(guestRunId);

    const unreadable = snapshots.get(unreadableId)!;
    snapshots.set(unreadableId, { ...unreadable, acceptedEnvelope: 'missing accepted content' });
  } else {
    historyAvailable = false;
  }
  await expect(press(runId, saved)).resolves.toMatchObject({ admission: 'created' });

  historyAvailable = false;
  snapshots.delete(previousId);
  snapshots.delete(unreadableId);
  const morningDigestSpan = saved ? { kind: 'previous_run', since: Date.parse(firstCreatedAt) } : { kind: 'first', periodMs: 24 * 60 * 60 * 1000 };
  await expect(owner.execute({ actionId: 'workflow.run.get', input: { runId, includeUsage: false }, context }))
    .resolves.toMatchObject({ acceptedContext: { morningDigestSpan } });
  expect(readsAfterHistoryDisabled).toBe(0);
});

it.each([true, false])('keeps passed test films only when the Home supports the explicit request (%s)', async supported => {
  let stored: unknown;
  const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({
    supportsTestFilms: async () => supported,
    execute: async operation => {
      if (operation.operation !== 'admit') throw Object.assign(new Error('missing'), { code: 'run_not_found' });
      stored = operation.acceptedEnvelope;
      return { kind: 'created', run: runSnapshot().run };
    },
  }), resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async ({ projectTarget }) => ({ ok: true, workspaceTarget: { project: {
      machineId: projectTarget.machineId, directory: projectTarget.directory, checkoutRootPath: projectTarget.directory } } }),
  });
  const request = { actionId: 'workflow.run.start' as const,
    input: { runId, source: { kind: 'inline' as const, definition }, keepPassedTestFilms: true as const },
    context: { surface: 'cli' as const, authority: 'present_user' as const, callerPermissionMode: 'default' as const,
      externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a',
        project: { machineId: 'machine-a', directory: '/repo' } } } };
  if (!supported) {
    await expect(owner.execute(request)).rejects.toMatchObject({ code: 'target_unavailable' });
    expect(stored).toBeUndefined();
    return;
  }
  await expect(owner.execute(request)).resolves.toMatchObject({ admission: 'created' });
  expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
    envelope: parseWorkflowStoredContentEnvelopeV1(String(stored)),
  })).toMatchObject({ kind: 'available', content: { keepPassedTestFilms: true } });
});

it.each(['unavailable', 'unresolved', 'foreign-ref', 'placement-unavailable', 'settings-withheld', 'available', 'personal-task', 'withheld', 'withheld-foreign-ref'] as const)('admits a manual Run subject only for an exact Triage result (%s)', async (result) => {
  const withheld = result === 'withheld' || result === 'withheld-foreign-ref';
  const entryRef = result === 'personal-task' || withheld ? { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task-exact') }
    : { source: { pluginId: 'happier.scm.github', localId: 'github-forge' }, kindId: 'pull-request', collisionScope: 'github:42', entryId: '17' };
  const sourceInstanceId = 'c0bf104e-a7f3-490e-ab44-e92f352e9531';
  const start = WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition }, subject: { entryRef, sourceInstanceId } });
  let admitted: Readonly<Record<string, unknown>> | undefined;
  const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
    if (operation.operation === 'get') {
      if (!admitted) throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      return { ...runSnapshot(), acceptedEnvelope: admitted.acceptedEnvelope };
    }
    if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
    admitted = operation;
    return { kind: 'created', run: runSnapshot().run };
  } }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async ({ projectTarget }) => {
      const { sessionPlacement, ...project } = projectTarget;
      return { ok: true, workspaceTarget: { project: { ...project, checkoutRootPath: project.directory },
        ...(sessionPlacement === undefined ? {} : { sessionPlacement }) } };
    },
  });
  // The retargeted Account Action is the cross-process Triage read boundary;
  // the Run owner, strict DTO and accepted snapshot encryption remain real.
  const settingsRefusal = {
    ok: false as const, errorCode: 'requester_account_material_unavailable', error: 'requester_account_material_unavailable',
    details: { requirement: 'requester_account_settings' }, effectAttempted: false,
    failureCause: { phase: 'requester.settings', errorClass: 'Error', errorCode: 'requester_account_material_unavailable',
      httpStatus: null, nativeErrorReason: 'requester_settings_withheld' },
  };
  const observe: NonNullable<ActionExecutorContext['executeOrdinaryChildAction']> = async (_actionId, request) => {
    expect(request).toMatchObject({ input: { v: 1, entryRef, sourceInstanceId } });
    if (result === 'settings-withheld') return settingsRefusal;
    if (result === 'placement-unavailable') {
      return { ok: false, errorCode: 'plugin_action_execution_placement_unavailable',
        error: 'plugin_action_execution_placement_unavailable', effectAttempted: false };
    }
    if (withheld) return { ok: true, result: { kind: 'present_content_withheld',
      entryRef: result === 'withheld-foreign-ref' ? { ...entryRef, entryId: 'other-task' } : entryRef,
      reason: 'resource_encryption_material_unavailable' } };
    const failure = { class: 'authentication', code: 'source-disconnected' };
    return { ok: true, result: result === 'unavailable'
      ? { kind: 'unavailable', failure } : {
      kind: 'observed', entryRef: result === 'foreign-ref' ? { ...entryRef, collisionScope: 'github:99' } : entryRef,
      observation: { outcome: result === 'unresolved' ? { kind: 'unresolved', failure } : { kind: 'present' } },
    } };
  };
  const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
    serverIdentityId: 'home', executeOrdinaryChildAction: observe,
    externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } };
  const args = { actionId: 'workflow.run.start' as const, input: start, context };
  const execute = () => owner.execute(args);
  if (result === 'placement-unavailable' || result === 'settings-withheld') {
    const unexpected = (): never => { throw new Error('unexpected_definition_operation'); };
    const definitions = createWorkflowDefinitionActions({
      artifactStore: { read: unexpected, list: unexpected, create: unexpected, update: unexpected, delete: unexpected },
      encodeListCursor: unexpected,
    });
    const dispatch = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions, runs: owner });
    const dispatched = await dispatch(args);
    if (result === 'settings-withheld') {
      const { error: _code, ...expected } = settingsRefusal;
      expect(dispatched).toMatchObject(expected);
    } else expect(dispatched).toMatchObject({
      ok: false, errorCode: 'target_unavailable', effectAttempted: false,
      details: { code: 'target_unavailable', reason: 'action_unavailable', errorCode: 'plugin_action_execution_placement_unavailable' },
    });
    expect(admitted).toBeUndefined();
    return;
  }
  if (result !== 'available' && result !== 'personal-task' && result !== 'withheld') {
    await expect(execute()).rejects.toMatchObject({ code: 'source_unavailable', ...(result === 'unavailable' || result === 'unresolved'
      ? { failureCause: { nativeErrorCode: 'source-disconnected', nativeErrorReason: 'authentication' } } : {}) });
    expect(admitted).toBeUndefined();
    return;
  }
  await expect(execute()).resolves.toMatchObject({ admission: 'created' });
  expect(admitted).toMatchObject({ subjectIndex: { subjectKind: 'plugin', subjectKey: expect.any(String) } });
  expect(admitted).not.toHaveProperty('subject');
  const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
    envelope: parseWorkflowStoredContentEnvelopeV1(String(admitted?.acceptedEnvelope)) });
  expect(opened).toMatchObject({ kind: 'available', content: { subject: entryRef } });
  const detail = WorkflowRunGetResultV1Schema.parse(await owner.execute({
    actionId: 'workflow.run.get', input: { runId, includeUsage: false }, context,
  }));
  expect(detail.acceptedContext).toMatchObject({
    subject: result === 'personal-task' || withheld ? { ...entryRef, collisionScope: 'account:account-1' } : entryRef,
  });
});

function storedRootInvocation(snapshot: ReturnType<typeof runSnapshot>, workspace?: ReturnType<typeof WorkflowProgressEnvelopeV1Schema.parse>['workspace']) {
  const id = '66666666-6666-4666-8666-666666666666';
  const index = WorkflowRunInvocationIndexV1Schema.parse({ id, runId, sequence: '0', parentRecordId: null,
    memberOrdinal: '0', attempt: '0', contentRevision: '0', lifecycle: 'completed',
    createdAt: snapshot.run.createdAt, updatedAt: snapshot.run.updatedAt });
  const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
    blockKind: 'root', invocationPath: { blockId: '$root', scope: [] }, attempt: '0', logicalInvocationRecordId: id,
    ...(workspace ? { workspace } : {}) });
  return { index, progress, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
    mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
      recordId: id, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' }, progress })) };
}

describe('shared Account workflow run owner', () => {
  it('opens the Run and leaves its editor fields available when invocation progress cannot be opened', async () => {
    const blockId = definition.blocks[0]!.id;
    const snapshot = runSnapshot();
    snapshot.run = { ...snapshot.run, state: 'running' };
    const root = storedRootInvocation(snapshot);
    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId: 'account-1', runId },
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: root.index.id, nextSequence: '2',
        frontier: { nextBlockOrdinal: 0, paused: false } },
    }));
    const id = '33333333-3333-4333-8333-333333333333';
    const index = WorkflowRunInvocationIndexV1Schema.parse({ ...root.index, id, sequence: '1',
      parentRecordId: root.index.id, lifecycle: 'running' });
    const row = { index, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
        recordId: id, sequence: '1', parentRecordId: root.index.id, memberOrdinal: '0', attempt: '0' },
      progress: WorkflowProgressEnvelopeV1Schema.parse({ ...root.progress, blockKind: 'step',
        invocationPath: { blockId, scope: [] }, logicalInvocationRecordId: id }),
    })) };
    let unreadable = false;
    const abort = new AbortController();
    const cancelled = new DOMException('Count read cancelled', 'AbortError');
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async (operation, options) => {
      if (operation.operation === 'get') return { ...snapshot, checkpointEnvelope };
      if (operation.operation === 'invocations.get' && operation.invocationId === root.index.id) {
        return { invocation: { ...root, parentRevision: snapshot.run.revision }, keyCensus: snapshot.keyCensus };
      }
      if (operation.operation === 'invocations.current' && operation.parentRecordId === root.index.id && operation.memberOrdinal === '0') {
        if (options?.signal === abort.signal) {
          abort.abort(cancelled);
          throw cancelled;
        }
        return { invocation: unreadable ? { ...row, contentEnvelope: root.contentEnvelope } : row,
          parentRevision: snapshot.run.revision };
      }
      throw new Error(`unexpected_storage_operation:${operation.operation}`);
    } }));
    const open = (signal?: AbortSignal) => owner.execute({
      actionId: 'workflow.run.get', input: { runId, includeEditableSteps: true, includeUsage: false },
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default', ...(signal ? { signal } : {}) },
    });
    await expect(open()).resolves.toMatchObject({ run: { id: runId }, editor: { kind: 'available',
      steps: [{ blockId, remainingPieces: 0, fields: [] }],
    } });
    for (const state of ['queued', 'claimed', 'waiting_for_review', 'pause_requested', 'paused'] as const) {
      snapshot.run = { ...snapshot.run, state };
      await expect(open(), state).resolves.toMatchObject({ run: { state }, editor: { kind: 'available', steps: [{ blockId }] } });
    }
    snapshot.run = { ...snapshot.run, state: 'interrupted' };
    await expect(open()).resolves.toMatchObject({ editor: { kind: 'unavailable', reason: 'ineligible_state' } });
    snapshot.run = { ...snapshot.run, state: 'running' };
    unreadable = true;
    await expect(open()).resolves.toMatchObject({ run: { id: runId }, editor: { kind: 'available',
      steps: [{ blockId, remainingPieces: null, fields: expect.arrayContaining(['timeLimit', 'retryLimit']) }],
    } });
    await expect(open(abort.signal)).rejects.toBe(cancelled);
  });
  it.each([
    { kind: 'catalog', marked: true, objective: '  Reduce time to first paint  ', expected: 'Reduce time to first paint' },
    { kind: 'catalog', marked: true, objective: 'Reduce time to first paint', title: 'Improve through Experiments', expected: 'Reduce time to first paint' },
    { kind: 'inline', marked: true, objective: 'Improve dashboard throughput', expected: 'Improve dashboard throughput' },
    { kind: 'inline', marked: true, objective: 'Improve dashboard throughput', title: 'The title I chose', expected: 'The title I chose' },
    { kind: 'inline', marked: true, objective: '   ', expected: 'work' },
    { kind: 'inline', marked: false, objective: 'This is an unrelated workflow', expected: 'work' },
    { kind: 'inline', marked: true, objective: 'Already admitted', legacy: true, expected: 'work' },
  ] as const)('uses the sealed Run title for $expected in list and detail', async test => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const { snapshot } = acceptedSnapshotResult;
    const starter = IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN;
    const authoredDefinition = test.marked ? { ...snapshot.authoredDefinition, starterOrigin: starter } : snapshot.authoredDefinition;
    const acceptedSnapshot = {
      ...snapshot,
      authoredDefinition,
      source: test.kind === 'catalog' ? { kind: 'catalog' as const, ref: starter, version: 1 } : { kind: 'inline' as const },
      inputs: { objective: test.objective },
      ...('title' in test ? { metadata: { title: test.title } } : {}),
    };
    const envelope = sealWorkflowRunAcceptedEnvelopesV1({ mode: 'plain', accountId: 'account-1', runId, acceptedSnapshot });
    const displayEnvelope = 'legacy' in test
      ? serializeWorkflowStoredContentEnvelopeV1(sealWorkflowRunDisplaySummaryStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'display_summary', accountId: 'account-1', runId },
        displaySummary: { ...projectWorkflowRunDisplaySummaryV1(acceptedSnapshot), metadata: null },
      }))
      : envelope.displayEnvelope;
    const stored = runSnapshot();
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      if (operation.operation === 'list') return { runs: [stored.run],
        acceptedEnvelopesByRunId: {}, displayEnvelopesByRunId: { [runId]: displayEnvelope }, keyCensusByRunId: { [runId]: stored.keyCensus } };
      if (operation.operation === 'get') return { ...stored, acceptedEnvelope: envelope.acceptedEnvelope, displayEnvelope };
      throw new Error('unexpected_storage_operation');
    } }));
    const page = await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} });
    expect.soft(page.metadataByRunId[runId]).toEqual({ kind: 'available', value: { title: test.expected } });
    const detail = await owner.execute({ actionId: 'workflow.run.get',
      input: { runId, includeUsage: false, includeDisplayMetadata: true }, context: {} });
    expect(detail.displayMetadata ?? readWorkflowRunDisplayMetadataV1(detail.acceptedContext, () => detail.authoredDefinition))
      .toMatchObject({ title: test.expected });
    expect(detail.acceptedContext.metadata ?? null).toEqual('title' in test ? { title: test.title } : null);
  });

  it('refuses creating an Environment before an encrypted guest approves Start on a shared computer', async () => {
    const { encryption, census } = await currentE2eeRunAccountFixture();
    const retained = retainedRunKeyFixture(encryption);
    const held = admitHeldWorkflowRunEncryptionV1({ kind: 'retry', witness: encryption.witness }, {
      runId, birth: { runDataKey: base64.encodeBase64(retained.runCrypto.runDataKey), dataEncryptionKey: retained.encryptedDataKey,
        launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3,
          allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } },
    });
    if (held.kind !== 'available') throw new Error('shared_run_fixture_key_unavailable');
    const start = (runEncryption: WorkflowRunAccountEncryptionV1, actionId: string, values: Record<string, unknown>) => {
      const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get' && operation.prepareAdmission) return { run: null, keyCensus: census };
        throw new Error(`unexpected_storage_operation:${operation.operation}`);
      } }), resolveEncryption: async () => runEncryption, randomBytes,
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'steering-machine', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
        readActionContract: async (id) => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
      } }) });
      const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
        externalActionTarget: { kind: 'machine', machineId: 'steering-machine', project: { machineId: 'steering-machine', directory: '/repo' } } };
      const input = WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition: { version: 1,
        blocks: [{ kind: 'action', id: 'release', actionId, input: Object.fromEntries(Object.entries(values)
          .map(([key, value]) => [key, { kind: 'literal', value }])) }],
      } } });
      return owner.prepareStartApproval({ actionId: 'workflow.run.start', input, context }, {});
    };
    const newEnvironment = { serverId: 'home', requestKey: 'new-app', name: 'Test app', controllerMachineId: 'step-machine',
      protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
      definition: { from: 'image', image: 'docker.io/library/nginx:alpine', port: 80 }, buildMachineId: 'steering-machine',
      newProject: { name: 'Test app', requestKey: 'new-project', owner: { kind: 'account', accountId: census.ownerAccountId } } };
    await expect(start(encryption, DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, { ...newEnvironment, mode: 'preview' })).resolves.toBeDefined();
    await expect(start(held, DEPLOYMENT_DEPLOY_ACTION_ID_V1,
      { serverId: 'home', environmentId: 'existing', targetLinkId: 'runtime' })).resolves.toBeDefined();
    for (const mode of ['preview', 'apply']) {
      await expect(start(held, DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, { ...newEnvironment, mode })).rejects.toMatchObject({
        code: 'placement_cannot_create_deployment_environment', details: { blockId: 'release' },
      });
    }
  });

  it.each([
    { actionId: MACHINE_VITALS_GET_ACTION_ID_V1, targetMachine: 'step-machine', sharedStart: 'allowed' },
    { actionId: MACHINE_SETUP_PLAN_ACTION_ID_V1, targetMachine: 'steering-machine', sharedStart: 'refused' },
    { actionId: MACHINE_SETUP_APPLY_ACTION_ID_V1, targetMachine: 'step-machine', sharedStart: 'refused' },
  ])('marks $actionId on $targetMachine as $sharedStart before Start on a Run-only coordinator', async ({ actionId, targetMachine, sharedStart }) => {
    const { encryption, census } = await currentE2eeRunAccountFixture();
    const plain = await currentRunAccountFixture('plain');
    const retained = retainedRunKeyFixture(encryption);
    const held = admitHeldWorkflowRunEncryptionV1({ kind: 'retry', witness: encryption.witness }, {
      runId, birth: { runDataKey: base64.encodeBase64(retained.runCrypto.runDataKey), dataEncryptionKey: retained.encryptedDataKey,
        launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3,
          allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } },
    });
    if (held.kind !== 'available') throw new Error('shared_run_fixture_key_unavailable');

    const start = (account: { encryption: WorkflowRunAccountEncryptionV1; census: typeof census },
      machineId: { kind: string; value?: string; [field: string]: unknown },
      from?: { inputs?: unknown; blocks?: unknown[]; values?: Record<string, unknown> }) => {
      const project = { machineId: 'steering-machine', directory: '/repo' };
      const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') {
          if (operation.prepareAdmission) return { run: null, keyCensus: account.census };
          throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        }
        throw new Error(`unexpected_storage_operation:${operation.operation}`);
      } }), resolveEncryption: async () => account.encryption, randomBytes,
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { ...project, checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
        readActionContract: async (id) => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
      } }) });
      const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
        externalActionTarget: { kind: 'machine', machineId: project.machineId, project } };
      const fields = actionId === MACHINE_VITALS_GET_ACTION_ID_V1 ? { machineId }
        : { homeId: { kind: 'literal', value: 'home' }, machineId };
      const targetId = machineId.kind === 'literal' ? machineId.value : from?.values?.computer;
      const applyTargets = { kind: 'literal', value: [{ homeId: 'home', machineId: targetId,
        desiredRevision: 0, recipePlans: [], sources: [{ kind: 'direct', setup: {} }],
      }] };
      const input = WorkflowRunStartRequestV1Schema.parse({ runId, inputs: from?.values,
        source: { kind: 'inline', definition: { version: 1, inputs: from?.inputs, blocks: [
          ...(from?.blocks ?? []),
          { kind: 'action', id: 'machine-action', actionId, input: { ...fields,
            ...(actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1 ? { targets: applyTargets } : {}) } },
        ] } } });
      return owner.prepareStartApproval({ actionId: 'workflow.run.start', input, context }, {});
    };
    const shared = { encryption: held, census };
    const literal = (value: string) => ({ kind: 'literal', value });
    await expect(start(plain, literal('step-machine'))).resolves.toBeDefined();
    if (actionId !== MACHINE_SETUP_PLAN_ACTION_ID_V1) {
      await expect(start(shared, literal('steering-machine'))).resolves.toBeDefined();
    }
    if (actionId === MACHINE_VITALS_GET_ACTION_ID_V1) {
      await expect(start(shared, { kind: 'result', producer: { blockId: 'pick', scope: { kind: 'current' } }, path: [] }, {
        blocks: [{ kind: 'wait', id: 'pick', document: { text: 'Which computer?' },
          result: { kind: 'json', schema: { type: 'string' } } }],
      })).resolves.toBeDefined();
    }
    const direct = start(shared, literal(targetMachine));
    const fromInput = () => start(shared, { kind: 'input', name: 'computer' }, {
      inputs: [{ name: 'computer', valueType: 'string', required: true }], values: { computer: targetMachine },
    });
    if (sharedStart === 'allowed') {
      await expect(direct).resolves.toBeDefined();
      await expect(fromInput()).resolves.toBeDefined();
    } else {
      const error = { code: 'placement_requires_own_computer', details: { blockId: 'machine-action' } };
      await expect(direct).rejects.toMatchObject(error);
      await expect(fromInput()).rejects.toMatchObject(error);
    }
  });

  it.each([
    { mode: 'plain', computer: 'own' },
    { mode: 'e2ee', computer: 'own' },
    { mode: 'e2ee', computer: 'shared', lendsSource: false },
    { mode: 'e2ee', computer: 'shared', lendsSource: true },
    { mode: 'e2ee', computer: 'shared', lendsSource: true, member: true },
  ] as const)('Run again anyway after a CI event on a $computer computer with a $mode Account (source key: $lendsSource, member: $member)', async (variant) => {
    const { mode, computer } = variant;
    const lendsSource = 'lendsSource' in variant && variant.lendsSource;
    const { prepareWorkflowRunStartV1 } = await import('../../workflows/workflowStartPreparationV1.js');
    const { encryption, census } = await currentRunAccountFixture(mode);
    const originalKey = await prepareWorkflowRunDataKeyV1({ accountId: census.ownerAccountId, encryption, census, randomBytes });
    const originalKeyEnvelope = originalKey.recipientKeyEnvelopes[0]?.encryptedDataKey ?? null;
    const member = 'member' in variant ? 'team-editor' : undefined;
    const accountId = member ?? census.ownerAccountId;
    let requesterEncryption = encryption;
    let requesterCensus = census;
    let callerDataEncryptionKey = originalKeyEnvelope;
    if (member) {
      if (originalKey.runCrypto.mode !== 'e2ee') throw new Error('Expected an encrypted source Run');
      const recoverySecret = randomBytes(32);
      requesterEncryption = runFixtureEncryption({ type: 'legacy', secret: recoverySecret,
        contentRoot: deriveAccountContentRootV2(recoverySecret) });
      const { binding } = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
        homeId: runFixtureHomeId, accountId: member, recoverySecret, randomBytes,
      });
      const recipient = projectVerifiedOtherResourceRecipientV1(binding);
      callerDataEncryptionKey = (await sealAccountRecipientDataKey({ purpose: 'workflow-run',
        dataKey: originalKey.runCrypto.runDataKey, randomBytes, recipient: { kind: 'other', recipient } })).encryptedDataKey;
      requesterCensus = { ...census, ownerAccountId: member, ownerAccountCurrentness: requesterEncryption.witness,
        ownerWriteRecipient: { kind: 'other', publicKey: base64.encodeBase64(recipient.publicKey),
          bindingFingerprint: recipient.bindingFingerprint } };
    }
    const event = { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-checks-completed-v1' };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
      definition: { version: 1, defaults: {}, blocks: [
        { kind: 'loop', id: 'checks', repetition: { kind: 'items', execution: 'sequential', failurePolicy: 'fail_stop',
          items: { kind: 'literal', value: ['first', 'second'] } },
          body: [{ kind: 'code', id: 'check', code: 'return input[0];', input: [{ kind: 'item', field: 'value' }] }] },
        { kind: 'code', id: 'check-ci', code: 'return input;', input: [
          { kind: 'result', path: [], producer: { blockId: 'check', scope: { kind: 'item', loopBlockId: 'checks',
            index: { kind: 'trigger_event', event, path: ['checks', 'pullRequestNumber'] } } } },
        ] },
      ] },
      effects: { resolveTargetAvailability: async () => true },
      context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'trigger', workDepth: 0, admitLeaf: async () => { throw new Error('unexpected_leaf_admission'); },
        eventOccurrence: { event, payload: { checks: { pullRequestNumber: 1, headSha: 'a'.repeat(40), state: 'failed' } } } },
    });
    if (!accepted.ok) throw new Error(`trigger_fixture_failed:${accepted.error.code}`);
    const original = runSnapshot();
    original.run.state = 'skipped';
    original.keyCensus = { ...census, dataEncryptionKey: originalKeyEnvelope, callerDataEncryptionKey,
      ...(member ? { access: 'edit' as const, visibleTeamId: 'team-a' } : {}) };
    if (member) original.run.visibleTeamId = 'team-a';
    original.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      ...originalKey.runCrypto, randomBytes, binding: { v: 1, purpose: 'accepted_snapshot', accountId: census.ownerAccountId, runId },
      acceptedSnapshot: accepted.snapshot,
    }));

    const replayRunId = '22222222-2222-4222-8222-222222222222';
    let runEncryption: WorkflowRunAccountEncryptionV1 = encryption;
    if (computer === 'shared') {
      const contentRoot = 'material' in requesterEncryption ? requesterEncryption.material.material.contentRoot : undefined;
      if (!contentRoot || requesterEncryption.witness.mode !== 'e2ee') throw new Error('shared_run_fixture_has_no_encrypted_key');
      const runDataKey = randomBytes(32);
      const dataEncryptionKey = base64.encodeBase64(sealOwnResourceDataKeyEnvelopeV1({
        purpose: 'workflow-run', contentRoot, dataKey: runDataKey, randomBytes,
      }));
      if (originalKey.runCrypto.mode !== 'e2ee') throw new Error('shared_run_source_key_unavailable');
      const replaySource = lendsSource ? await prepareWorkflowReplaySourceV1({
        runId, targetMachineId: 'machine-a', encryption: requesterEncryption,
        storage: { execute: async () => original },
      }) : undefined;
      const held = admitHeldWorkflowRunEncryptionV1({ kind: 'retry', witness: requesterEncryption.witness }, {
        ...(replaySource ? { replaySourceKey: replaySource.key } : {}),
        runId: replayRunId, birth: { runDataKey: base64.encodeBase64(runDataKey), dataEncryptionKey,
          launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3,
            allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } },
      });
      if (held.kind !== 'available') throw new Error('shared_run_fixture_key_unavailable');
      runEncryption = held;
    }
    let replay: ReturnType<typeof runSnapshot> | undefined;
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') {
          if (operation.runId === runId) return original;
          if (replay && operation.runId === replayRunId) return replay;
          if (operation.prepareAdmission) return { run: null, keyCensus: { ...requesterCensus, runId: operation.runId } };
        }
        if (operation.operation === 'run-key.census') return { ...requesterCensus, runId: operation.runId };
        if (operation.operation === 'admit') {
          const keyEnvelope = operation.recipientKeyEnvelopes?.[0]?.encryptedDataKey ?? null;
          if (member) expect(operation.recipientKeyEnvelopes?.map(envelope => envelope.recipientAccountId)).toEqual([member]);
          replay = { ...runSnapshot(), run: { ...runSnapshot().run, id: operation.runId, ownerAccountId: accountId },
            acceptedEnvelope: String(operation.acceptedEnvelope), keyCensus: { ...requesterCensus, runId: operation.runId,
              dataEncryptionKey: keyEnvelope, callerDataEncryptionKey: keyEnvelope } };
          return { kind: 'created', run: replay.run };
        }
        throw new Error(`unexpected_storage_operation:${operation.operation}`);
      } }),
      resolveAccountId: async () => accountId,
      resolveEncryption: async () => runEncryption, randomBytes,
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    const prepared = prepareWorkflowRunStartV1({ definition: accepted.snapshot.authoredDefinition,
      acceptedContext: accepted.snapshot, replay: { runId } });
    const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } };
    const input = WorkflowRunStartRequestV1Schema.parse({ runId: replayRunId, source: prepared.source,
      inputs: prepared.inputs, executionTarget: prepared.executionTarget });
    const start = owner.execute({ actionId: 'workflow.run.start', input, context });
    if (computer === 'shared' && !lendsSource) {
      await expect(start).rejects.toMatchObject({ code: 'waiting_for_keys' });
      expect(replay).toBeUndefined();
      return;
    }
    await expect(start).resolves.toMatchObject({ admission: 'created', run: { ownerAccountId: accountId } });
    const detail = WorkflowRunGetResultV1Schema.parse(await owner.execute({ actionId: 'workflow.run.get',
      input: { runId: replayRunId, includeUsage: false, includeTriggerEventValues: true }, context }));
    expect(detail.triggerEventValues).toEqual([
      { event, path: ['checks', 'pullRequestNumber'], value: 1 },
    ]);
  });

  it.each(['plain', 'e2ee'] as const)('opens only the demanded trigger values on an opted-in %s Run detail read', async mode => {
    const snapshot = runSnapshot();
    const { encryption, census } = await currentRunAccountFixture(mode);
    const key = await prepareWorkflowRunDataKeyV1({ accountId: census.ownerAccountId, encryption, census, randomBytes });
    const encryptedDataKey = key.recipientKeyEnvelopes[0]?.encryptedDataKey ?? null;
    snapshot.keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({
      ...census, dataEncryptionKey: encryptedDataKey, callerDataEncryptionKey: encryptedDataKey,
    });
    const event = { pluginId: 'example.events', localId: 'check' };
    const authored = { version: 1, defaults: {}, blocks: [
      { kind: 'wait', id: 'release', document: { text: 'Wait', references: [], attachments: [] },
        onlyWhen: { kind: 'exists', value: { kind: 'trigger_event', event, path: ['status'] } } },
    ] };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
      definition: authored, effects: { resolveTargetAvailability: async () => true },
      context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'trigger', workDepth: 0, admitLeaf: async () => { throw new Error('unexpected_leaf_admission'); },
        eventOccurrence: { event, payload: { status: 'passed-on-selected-run', unreferenced: 'do-not-project' } } },
    });
    if (!accepted.ok) throw new Error(`trigger_fixture_failed:${accepted.error.code}`);
    snapshot.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      ...key.runCrypto, randomBytes, binding: { v: 1, purpose: 'accepted_snapshot', accountId: census.ownerAccountId, runId },
      acceptedSnapshot: accepted.snapshot,
    }));
    const storage = vi.fn<WorkflowAccountRunActionDeps['storage']['execute']>(async operation => {
      if (operation.operation !== 'get') throw new Error(`unexpected_storage_operation:${operation.operation}`);
      return snapshot;
    });
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: storage }), resolveEncryption: async () => encryption, randomBytes,
    });
    const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user' };
    const input = { runId, includeUsage: false };
    const ordinary = WorkflowRunGetResultV1Schema.parse(await owner.execute({ actionId: 'workflow.run.get', input, context }));
    expect(ordinary).not.toHaveProperty('triggerEventValues');
    const inspection = WorkflowRunGetRequestV1Schema.parse({ ...input, includeTriggerEventValues: true });
    const opened = WorkflowRunGetResultV1Schema.parse(await owner.execute({ actionId: 'workflow.run.get', input: inspection, context }));
    expect(opened.triggerEventValues).toEqual([{ event, path: ['status'], value: 'passed-on-selected-run' }]);
    expect(JSON.stringify(opened)).not.toContain('do-not-project');
    expect(storage).toHaveBeenCalledTimes(2);
  });

  it.each([
    { workflow: 'builtin:review-and-converge', inputs: {}, missing: 'reviewers' },
    { workflow: 'builtin:review-pull-request', inputs: { quickReview: { reviewers: [{ kind: 'engine', engineId: 'engine-a' }], instructions: 'Review this PR' } }, missing: 'pullRequest' },
  ])('names the missing $missing input before creating a catalog Run', async ({ workflow, inputs, missing }) => {
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        throw new Error('Missing required catalog input must not write a Run');
      } }),
      resolveMaterializationContext: async () => ({ effects: {
        resolveTargetAvailability: async () => true,
        resolveSessionTarget: async value => value === 'origin-1'
          ? { address: { serverId: 'home', sessionId: value }, machineId: 'machine-a' } : null,
      } }),
    });
    const execute = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs: owner });
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const result = await execute({
      actionId: 'workflow.run.start',
      input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'catalog', workflow }, inputs }),
      context: { callerPermissionMode: 'default', defaultSessionId: 'origin-1', externalActionTarget: { kind: 'machine', machineId: 'machine-a',
        project: { machineId: 'machine-a', directory: '/repo' } } },
    }, { agentTarget, machineId: 'machine-a', directory: '/repo' });
    expect(result).toMatchObject({
      ok: false,
      errorCode: 'invalid_input',
      error: expect.stringContaining(missing),
      details: { issues: [{ code: 'missing_reference', path: `/inputs/${missing}` }] },
    });
  });

  it.each(['typed', 'typed_wrong_session', 'builtin', 'converge', 'converge_explicit_steps', 'converge_people_only_improve', 'literal', 'builtin_wrong_session', 'root_wrong_session',
    'literal_transcript', 'literal_transcript_source_only', 'literal_transcript_foreign_session', 'literal_transcript_foreign_home',
    'literal_source_without_transcript'] as const)(
    'retains the accepted Review Session scope in its child Workflow: %s', async scenario => {
      // Q10's actual catalog definition has plain JSON reviewers, with no extra
      // typed Session input. Its root admission must freeze the selected corpus.
      const address = { serverId: 'home', sessionId: 'review-target' };
      const transcript = scenario.startsWith('literal_transcript');
      const sourceSession = { ...address, sessionId: scenario === 'literal_transcript_source_only' ? 'transcript-source' : address.sessionId };
      const reviewer = { kind: 'session' as const, session: address, ...(transcript ? { includeSessionTranscript: true } : {}) };
      const selection = { target: { kind: 'detached' as const }, cwd: '/repo', scope: 'repository' as const,
        reviewers: [reviewer], instructions: 'Inspect the complete isolated repository. Preserve files.',
        ...(transcript || scenario === 'literal_source_without_transcript' ? { sourceSession: {
          ...sourceSession, ...(scenario === 'literal_source_without_transcript' ? { sessionId: 'unread-source' } : {}),
        } } : {}) };
      const typed = scenario.startsWith('typed');
      const converge = scenario.startsWith('converge');
      const peopleOnlyImprove = scenario === 'converge_people_only_improve';
      const reviewed = { ...address, sessionId: 'reviewed-source' };
      const steps = [{ kind: 'review' as const, reviewers: [reviewer], instructions: selection.instructions }];
      const builtin = !typed && !scenario.startsWith('literal');
      const authored = { version: 1, defaults: {}, inputs: typed ? [{ name: 'reviewSession', valueType: 'json', required: true,
        inputType: { hostType: 'session' } }] : [], blocks: [{ kind: 'action', id: 'review', actionId: 'review.start',
        input: Object.fromEntries(Object.entries(selection).map(([key, value]) => [key, { kind: 'literal', value }])) }] };
      const rootId = '22222222-2222-4222-8222-222222222222';
      const invocationId = '33333333-3333-4333-8333-333333333333';
      const conditionId = '44444444-4444-4444-8444-444444444444';
      const rows: Array<{ index: WorkflowRunInvocationIndexV1; contentEnvelope: string }> = [];
      const snapshots = new Map<string, ReturnType<typeof runSnapshot>>();
      const resolveAgentStartContext: NonNullable<ActionExecutorDeps['resolveAgentStartContext']> = async () => ({
        caller: scenario === 'root_wrong_session' ? { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 }
          : { kind: 'originless', runId, runDepth: 0, runOriginSessionId: 'origin-1' },
        baseline: { machineId: 'machine-a', directory: '/repo' }, roles: {}, callerPermissionCeiling: 'yolo',
        ledSubtreeSessionIds: [], workDepthLimit: 4,
      });
      const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') {
          const stored = snapshots.get(operation.runId);
          if (stored) return stored;
          throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        }
        if (operation.operation === 'invocations.list') {
          const selected = rows.filter(row => (operation.invocationId === undefined || operation.invocationId === row.index.id)
            && (operation.parentRecordId === undefined || operation.parentRecordId === row.index.parentRecordId)
            && (operation.memberOrdinal === undefined || operation.memberOrdinal === row.index.memberOrdinal));
          return { invocations: selected.map(row => row.index), parentRevision: 0, keyCensus: snapshots.get(runId)!.keyCensus,
            progressEnvelopesByInvocationId: Object.fromEntries(selected.map(row => [row.index.id, row.contentEnvelope])) };
        }
        if (operation.operation === 'admit') {
          const snapshot = runSnapshot();
          snapshot.run.id = operation.runId;
          snapshot.keyCensus.runId = operation.runId;
          snapshot.acceptedEnvelope = String(operation.acceptedEnvelope);
          snapshots.set(operation.runId, snapshot);
          return { kind: 'created', run: snapshot.run };
        }
        throw new Error('unexpected_storage_operation');
      } }), prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
        machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
        resolveAgentStartContext,
        resolveDiscussionOrigin: async () => ({ discussion: { serverId: 'home', discussionId: 'discussion-1' },
          messageId: 'question-1', throughSeq: 1 }),
        sessionList: async () => { throw new Error('accepted_scope_must_not_recheck_session_list'); },
        resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
          resolveSessionTarget: async value => ({ address: ActionSessionAddressV1Schema.parse(value), machineId: 'machine-a' }),
          readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } }),
      });
      const rootInput = WorkflowRunStartRequestV1Schema.parse({ runId,
        source: builtin ? { kind: 'catalog', workflow: converge ? 'builtin:review-and-converge' : 'builtin:repository-review' }
          : { kind: 'inline', definition: authored },
        inputs: converge ? { reviewSession: reviewed,
          reviewers: peopleOnlyImprove ? [{ kind: 'person', principal: { kind: 'account', accountId: 'reviewer' }, required: true }] : [reviewer],
          focus: selection.instructions, ...(peopleOnlyImprove ? { then: 'improve', automaticFixRounds: 2 } : {}),
          ...(scenario === 'converge_explicit_steps' ? { steps } : {}) }
          : builtin ? { cwd: selection.cwd, reviewers: selection.reviewers, instructions: selection.instructions }
            : typed ? { reviewSession: address } : {},
        ...(converge ? { origin: { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'discussion-1' },
          addressingMessageId: 'question-1' } } : {}),
        executionTarget: { kind: converge ? 'session' : 'detached_run' } });
      const machineTarget = { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } };
      const rootContext: ActionExecutorContext = scenario === 'root_wrong_session'
        ? { surface: 'agent', authority: 'account_automation', serverId: 'home', defaultSessionId: 'origin-1',
          callerPermissionMode: 'yolo', sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({}),
          actionCaller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 }, externalActionTarget: machineTarget }
        : { surface: 'cli', authority: 'present_user', serverId: 'home', callerPermissionMode: 'yolo', externalActionTarget: machineTarget };
      const rootResult = await owner.execute({ actionId: 'workflow.run.start', input: rootInput, context: rootContext })
        .catch(normalizeWorkflowActionThrownError);
      if (scenario === 'root_wrong_session') {
        expect(rootResult).toMatchObject({ ok: false, errorCode: 'subtree_denied' });
        expect(snapshots.has(runId)).toBe(false);
        return;
      }
      expect(rootResult).toMatchObject({ admission: 'created' });
      const snapshot = snapshots.get(runId)!;
      const open = (id: string, stored: ReturnType<typeof runSnapshot>) => {
        const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
          envelope: parseWorkflowStoredContentEnvelopeV1(stored.acceptedEnvelope)!,
          binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: id } });
        if (opened.kind !== 'available') throw new Error('accepted_snapshot_unavailable');
        return opened.content;
      };
      const accepted = open(runId, snapshot);
      const explicitSteps = scenario === 'converge_explicit_steps';
      if (converge && !peopleOnlyImprove) {
        expect(accepted.materializedLeaves.find(leaf => leaf.blockId === (explicitSteps ? 'review-steps' : 'review')))
          .toMatchObject({ sessionAuthorityBindings: expect.arrayContaining([
            { targets: [{ address, machineId: 'machine-a' }] },
          ]) });
      }
      const path = [rootId, ...(builtin ? [conditionId] : []), invocationId];
      for (const [position, id] of path.entries()) {
        const action = id === invocationId;
        const index = WorkflowRunInvocationIndexV1Schema.parse({ id, runId, parentRecordId: path[position - 1] ?? null,
          sequence: String(position), memberOrdinal: '0', attempt: '0', contentRevision: '0', lifecycle: 'running',
          createdAt: snapshot.run.createdAt, updatedAt: snapshot.run.updatedAt });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
          blockKind: action ? 'action' : position ? 'if' : 'root',
          invocationPath: { blockId: action ? (explicitSteps ? 'review-steps' : 'review') : position ? 'review-composition' : '$root', scope: [] },
          attempt: '0', logicalInvocationRecordId: id,
          ...(id === conditionId ? { container: { kind: 'if', selected: explicitSteps ? 'then' : 'otherwise', nextBlockOrdinal: '0' } } : {}) });
        rows.push({ index, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
            recordId: id, sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: '0', attempt: '0' }, progress,
        })) });
      }
      const records = createInMemoryReviewRecordPortV1();
      const scopeReads: string[] = [];
      const transcriptReads: string[] = [];
      const executor = createActionExecutor({ resolveAgentStartContext, reviewRecords: () => records,
        ...(peopleOnlyImprove ? {
          scmActionExecute: async () => {
            const source = { kind: 'workingTree', area: 'pending' } as const;
            const sourceKey = 'c'.repeat(64);
            return { success: true, comparison: { id: sourceKey, source, repository: { rootPath: '/repo' },
              endpoints: { before: '1'.repeat(40), after: '2'.repeat(40) }, inventory: { state: 'complete',
                files: [{ path: 'a.ts', changeKind: 'modified', binary: false, generated: false, lockfile: false,
                  evidence: { state: 'available', unifiedDiff: '' }, occurrences: [] }], reasons: [] } },
              metadata: { source, sourceKey } } satisfies ScmComparisonCaptureOutput;
          },
          homeDomainAction: async ({ actionId, input }) => {
            expect(actionId).toBe(REVIEW_HUMAN_ACTION_IDS_V1.setReviewers);
            const { reviewId, roundOrdinal } = ReviewReviewersSetInputV1Schema.parse(input);
            return ReviewHumanActionStateV1Schema.parse({ reviewId, roundOrdinal, requests: [], verdicts: [],
              needsYou: { reviewId, roundOrdinal, reason: 'review_needs_you', needsYou: true, requestedVerdict: true,
                pendingDecisions: false, canSubmitVerdict: true } });
          },
        } satisfies Partial<ActionExecutorDeps> : {}),
        sessionStatusGet: async ({ sessionId }) => ({ session: { id: sessionId, title: 'Reviewer', createdAt: 1, updatedAt: 1,
          active: true, activeAt: 1, encryption: null, path: '/repo', machineId: 'machine-a' } }),
        workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs: owner }),
        sessionTranscriptGet: async ({ sessionId }) => {
          transcriptReads.push(sessionId);
          return { ok: true, sessionId, items: [{ id: 'source-message', createdAt: 1, semanticRole: 'assistant',
            role: 'assistant', kind: 'text', text: 'Expected total([2,3]) is 5.' }],
            nextCursor: null, hasMore: false, diagnostics: { rawRowsScanned: 1, pagesFetched: 1, scanLimitReached: false, payloadTruncations: 0 } };
        },
        resolveSessionReference: async ({ sessionId }) => {
          scopeReads.push(sessionId ?? '');
          return { kind: 'unique', address: { ...address, sessionId: sessionId! } };
        },
      });
      const callerContext: ActionExecutorContext = {
        surface: 'agent', serverId: 'home', defaultSessionId: 'origin-1', callerPermissionMode: 'yolo',
        actionRequestId: `${runId}/${invocationId}/0`,
        actionCaller: { kind: 'workflowRun', runId, authorization: accepted.authorization }, externalActionTarget: machineTarget,
      };
      if (peopleOnlyImprove) {
        const composition = accepted.authoredDefinition.blocks.find(block => block.id === 'review-composition');
        if (composition?.kind !== 'if') throw new Error('Review composition is missing');
        const leaf = composition.otherwise?.find(block => block.id === 'review');
        if (leaf?.kind !== 'action') throw new Error('Review Action is missing');
        const admittedLeaf = accepted.materializedLeaves.find(candidate => candidate.blockId === leaf.id);
        if (admittedLeaf?.kind !== 'action' || !admittedLeaf.actionContract) throw new Error('Review Action contract is missing');
        const [bound] = bindWorkflowLeafInputsV1(accepted.authoredDefinition, leaf,
          { inputs: accepted.inputs }, 'run', admittedLeaf.actionContract.inputSchema);
        const result = await executor.execute('review.start', bound, callerContext);
        expect(result, JSON.stringify({ result, counts: records.readTransportCounts() })).toMatchObject({
          ok: false, errorCode: 'invalid_parameters', details: { issues: [expect.objectContaining({ path: ['then'] })] },
        });
        expect(records.readTransportCounts().creates).toBe(0);
        expect(snapshots.size).toBe(1);
        return;
      }
      const wrongSelection = scenario.endsWith('wrong_session');
      const result = await executor.execute('review.start', wrongSelection ? { ...selection,
        reviewers: [{ ...reviewer, session: { ...address, sessionId: 'unrelated-session' } }] } : {
          ...(converge ? { sessionId: reviewed.sessionId, cwd: selection.cwd, scope: selection.scope, instructions: selection.instructions,
            reviewers: selection.reviewers, steps, then: 'report' } : selection),
          ...(scenario === 'literal_transcript_foreign_session' ? { sourceSession: { ...sourceSession, sessionId: 'foreign-session' } } : {}),
          ...(scenario === 'literal_transcript_foreign_home' ? { sourceSession: { ...sourceSession, serverId: 'foreign-home' } } : {}) },
      callerContext);
      if (scenario === 'literal_transcript_foreign_session' || scenario === 'literal_transcript_foreign_home') {
        expect(result).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
        expect(transcriptReads).toEqual([]);
        expect(snapshots.size).toBe(1);
      } else if (wrongSelection) {
        expect(result).toMatchObject({ ok: false, errorCode: 'unsupported_action', details: { cause: 'action_scope_restricted' } });
        expect(snapshots.size).toBe(1);
      } else {
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
        const child = [...snapshots.entries()].find(([id]) => id !== runId)!;
        expect(open(...child).materializedLeaves.find(leaf => leaf.blockId === 'step-1-reviewer-1'))
          .toMatchObject({ participantBindings: { selections: [{ participant: { kind: 'session', session: address } }] } });
      }
      expect(scopeReads).toEqual(converge ? [reviewed.sessionId, address.sessionId] : scenario === 'literal_transcript_source_only' ? [address.sessionId, sourceSession.sessionId] : [address.sessionId]);
      if (!transcript) expect(transcriptReads).toEqual([]);
      if (transcript && !scenario.includes('foreign')) {
        expect(transcriptReads).toEqual([sourceSession.sessionId]);
        const child = [...snapshots.entries()].find(([id]) => id !== runId)!;
        expect(JSON.stringify(open(...child))).toContain('Expected total([2,3]) is 5.');
      }
    });

  it.each([
    { outcome: 'refused', scope: 'repository', title: 'repo' },
    { outcome: 'unresolved', scope: 'repository', title: 'repo' },
    { outcome: 'accepted', scope: 'repository', title: 'repo' },
    { outcome: 'accepted', scope: 'changes', title: 'repo · Working tree changes' },
    { outcome: 'accepted', scope: 'changes', title: '#1 · acme/reviews', pullRequest: true },
  ] as const)('keeps a composed Review running only when its Workflow admission was accepted: $outcome ($title)', async scenario => {
    const { outcome, scope, title } = scenario;
    const pullRequestSource = 'pullRequest' in scenario
      ? { kind: 'pullRequest' as const, locator: { providerId: 'github', repository: 'acme/reviews', number: 1 } }
      : undefined;
    const records = createInMemoryReviewRecordPortV1();
    let workflowWrites = 0;
    let nativeStarts = 0;
    let binding: ReviewRoundBindingV1 | undefined;
    let admitted: ReturnType<typeof runSnapshot> | undefined;
    let displayEnvelope: string | undefined;
    const storageOperations: string[] = [];
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        storageOperations.push(operation.operation);
        if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        if (operation.operation === 'admit') {
          workflowWrites += 1;
          if (outcome === 'unresolved') throw new Error('lost_admission_reply');
          admitted = runSnapshot();
          admitted.run.id = operation.runId;
          admitted.keyCensus.runId = operation.runId;
          admitted.acceptedEnvelope = operation.acceptedEnvelope;
          displayEnvelope = operation.displayEnvelope;
          return { kind: 'created', run: admitted.run };
        }
        if (operation.operation === 'list' && admitted) return { runs: [admitted.run], acceptedEnvelopesByRunId: {},
          displayEnvelopesByRunId: { [admitted.run.id]: displayEnvelope },
          keyCensusByRunId: { [admitted.run.id]: admitted.keyCensus } };
        throw new Error('unexpected_storage_operation');
      } }),
      prepareWorkspace: async () => outcome === 'refused' ? { ok: false, code: 'workspace_unavailable' }
        : { ok: true, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } },
      resolveMaterializationContext: async () => ({
        roleSelection: { defaultEngine: { agentTargetKey: 'agent:happier.agent.codex/codex' },
          availableAgentTargetKeys: ['agent:happier.agent.codex/codex'] },
        effects: { resolveTargetAvailability: async () => true,
          readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }) },
      }),
    });
    const executor = createActionExecutor({
      sessionStatusGet: async ({ sessionId }) => ({ session: { id: sessionId, createdAt: 1, updatedAt: 1,
        active: true, activeAt: 1, encryption: null, path: '/repo', machineId: 'machine-a' } }),
      reviewRecords: () => ({ ...records, start: async input => {
        const started = await records.start(input);
        binding = started.reviewRound;
        return started;
      } }),
      workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs: owner }),
      // SCM capture is an external Machine boundary; Review composition and sealed admission stay real.
      scmActionExecute: async ({ actionId }) => {
        expect(actionId).toBe('scm.diffSummary.capture');
        const source = pullRequestSource ?? { kind: 'workingTree', area: 'pending' } as const;
        return { success: true, comparison: { id: 'c'.repeat(64), source,
          repository: { rootPath: '/repo' }, endpoints: pullRequestSource ? { before: 'base-oid', after: 'head-oid' } : {},
          inventory: { state: 'complete', files: [{ path: 'a.ts', changeKind: 'modified', binary: false, generated: false, lockfile: false,
            evidence: { state: 'available', unifiedDiff: '' }, occurrences: [] }], reasons: [] } },
          metadata: { sourceKey: 'c'.repeat(64), source } } satisfies ScmComparisonCaptureOutput;
      },
      executionRunStart: async () => {
        nativeStarts += 1;
        throw new Error('Composed Review must launch through its admitted Workflow');
      },
    });
    const selection = { sessionId: 'origin-1', reviewers: [{ kind: 'engine' as const, engineId: 'agent:happier.agent.codex/codex' },
      { kind: 'engine' as const, engineId: 'agent:happier.agent.codex/codex' }], instructions: 'Review independently.', scope, cwd: '/repo',
      ...(pullRequestSource ? { source: pullRequestSource } : {}) };
    const result = await executor.execute('review.start', selection, { surface: 'ui', defaultSessionMachineId: 'machine-a',
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } });
    expect(result, JSON.stringify(result)).toMatchObject(outcome === 'accepted' ? { ok: true }
      : { ok: false, errorCode: outcome === 'refused' ? 'target_unavailable' : 'workflow_outcome_unresolved' });
    expect(nativeStarts).toBe(0);
    if (outcome === 'refused') expect(workflowWrites).toBe(0);
    expect(binding).toBeDefined();
    const record = await records.read(binding!.reviewId);
    expect(record?.rounds[0]?.state).toBe(outcome === 'accepted' ? 'running' : 'failed');
    if (outcome === 'accepted') {
      expect(storageOperations).toEqual(['admit']);
      if (pullRequestSource) {
        expect(result).toMatchObject({ ok: true, result: { reviewTarget: {
          locator: pullRequestSource.locator, headOid: 'head-oid',
        } } });
      }
      if (!admitted) throw new Error('review_workflow_not_admitted');
      expect(readReviewStartActionResultV1(result, selection)).toMatchObject({
        kind: 'workflow', workflow: { runId: admitted.run.id }, reviewRound: binding,
      });
      const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: admitted.run.id },
        envelope: parseWorkflowStoredContentEnvelopeV1(admitted.acceptedEnvelope) });
      expect(opened).toMatchObject({ kind: 'available', content: { metadata: { title }, origin: { originSessionId: 'origin-1' } } });
      storageOperations.length = 0;
      expect(await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} }))
        .toMatchObject({ metadataByRunId: { [admitted.run.id]: { kind: 'available', value: { title } } } });
      expect(storageOperations).toEqual(['list']);
      expect(record?.title).toBe(title);
    }
  });

  it.each(['saved', 'catalog'] as const)('reviews %s cloud Workflow effects without preparing or admitting a controller workspace', async sourceKind => {
    const cloudDefinition = validateWorkflowDefinition({ version: 1, defaults: definition.defaults,
      blocks: [{ kind: 'action', id: 'command', actionId: 'machines.command.run',
        input: { command: { kind: 'literal', value: 'echo reviewed' } } }, 'work'],
    }).normalizedDefinition!;
    const workspaceEffects: string[] = [];
    const storageEffects: string[] = [];
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      storageEffects.push(operation.operation);
      throw Object.assign(new Error('missing'), { code: 'run_not_found' });
    } }), definitions: { get: async () => ({ definitionId: 'def-1',
      revision: { headerVersion: 1, bodyVersion: 1 }, definition: cloudDefinition, metadata: { title: 'Cloud review' } }) },
      readPluginWorkflows: () => [{ workflow: 'plugin:example.workflows/cloud', pluginId: 'example.workflows',
        version: '1', title: 'Cloud review', definition: cloudDefinition }],
      prepareWorkspace: async ({ projectTarget }) => {
        workspaceEffects.push(projectTarget.machineId);
        throw new Error('controller_workspace_must_not_be_prepared');
      },
    });
    const input = WorkflowRunStartRequestV1Schema.parse({ runId,
      source: sourceKind === 'saved'
        ? { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 } }
        : { kind: 'catalog', workflow: 'plugin:example.workflows/cloud', pluginVersion: '1' } });
    const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', serverId: 'home',
      externalActionTarget: { kind: 'machine', machineId: 'controller', project: { machineId: 'controller',
        directory: '/repo', sessionPlacement: { kind: 'preset', homeId: 'home', presetId: 'preset' } } } };
    const prepared = await owner.prepareStartApproval({ actionId: 'workflow.run.start', input, context }, {});
    expect(prepared.children).toEqual([{ action: 'machines.command.run', role: 'command', input: { command: 'echo reviewed' } }]);
    expect(prepared.newComputerRole).toBe('acquire-workflow-placement');
    expect(workspaceEffects).toEqual([]);
    expect(storageEffects).toEqual([]);
    await expect(prepared.executeAdmittedAction!({ actionId: 'workflow.run.start', input, context,
      execute: async () => { throw new Error('cloud_placement_must_not_launch_on_controller'); },
    })).rejects.toMatchObject({ code: 'target_unavailable' });
    expect(workspaceEffects).toEqual([]);
    expect(storageEffects).toEqual([]);
  });

  it.each(['session', 'detached_run'] as const)('reviews a Team model for preset placement with the requested %s target', async kind => {
    const acquireWorkflowPlacement = vi.fn<NonNullable<WorkflowAccountRunActionDeps['acquireWorkflowPlacement']>>()
      .mockResolvedValue({ ok: true, result: { admission: 'created', run: runSnapshot().run } });
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async () => {
      throw new Error('preset_review_must_not_write_run_storage');
    } }), acquireWorkflowPlacement });
    const project = { machineId: 'controller', directory: '/repo',
      sessionPlacement: { kind: 'preset' as const, homeId: 'home', presetId: 'preset' } };
    const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', serverId: 'home',
      externalActionTarget: { kind: 'machine', machineId: project.machineId, project } };
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const input = WorkflowRunStartRequestV1Schema.parse({ runId, executionTarget: { kind }, source: { kind: 'inline',
      definition: { version: 1, blocks: [{ kind: 'step', id: 'ask',
        document: { text: 'Check the guest', references: [], attachments: [] }, execution: { agentTarget,
          teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: 'team-credential',
            expectedResourceRevision: 0, deliveryMode: 'brokered', teamId: 'team',
            providerModelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model' } }],
        },
      }] },
    } });
    const request = { actionId: 'workflow.run.start' as const, input, context };
    const prepared = await owner.prepareStartApproval(request, {});
    expect(acquireWorkflowPlacement).not.toHaveBeenCalled();
    await expect(prepared.executeAdmittedAction!({ ...request,
      execute: async () => { throw new Error('preset_run_must_not_launch_on_controller'); },
    })).resolves.toMatchObject({ ok: true, result: { admission: 'created' } });
    expect(acquireWorkflowPlacement).toHaveBeenCalledOnce();
    expect(acquireWorkflowPlacement).toHaveBeenCalledWith({ start: input, project, context });
  });

  it('reviews a selected suite test before acquiring its preset computer', async () => {
    const testId = '11111111-1111-4111-8111-111111111111';
    const testDefinition = validateWorkflowDefinition({ version: 1, purpose: 'test', defaults: definition.defaults,
      blocks: [{ kind: 'action', id: 'command', actionId: 'machines.command.run',
        input: { command: { kind: 'literal', value: 'echo selected' } } }],
    }).normalizedDefinition!;
    const suite = validateWorkflowDefinition({ version: 1, purpose: 'suite', defaults: definition.defaults,
      blocks: [{ kind: 'workflow', id: 'check', workflowRef: testId, input: {} }],
    }).normalizedDefinition!;
    const prepareWorkspace = vi.fn();
    const acquireWorkflowPlacement = vi.fn();
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'admit') throw new Error('approval_must_not_admit_a_run');
      throw Object.assign(new Error('missing'), { code: 'run_not_found' });
    } }), prepareWorkspace, acquireWorkflowPlacement,
      definitions: { get: async () => ({ definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 },
        definition: suite, metadata: { title: 'Suite' } }) },
      resolveMaterializationContext: async () => ({ effects: {
        readWorkflowDefinition: async ref => ref.kind === 'artifact' && ref.artifactId === testId
          ? { definition: testDefinition, sourceKey: testId } : null,
      } }),
    });
    const project = { machineId: 'controller', directory: '/repo',
      sessionPlacement: { kind: 'preset' as const, homeId: 'home', presetId: 'preset' } };
    const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', serverId: 'home',
      externalActionTarget: { kind: 'machine', machineId: project.machineId, project } };
    const input = WorkflowRunStartRequestV1Schema.parse({ runId,
      source: { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 } },
      testSelection: { kind: 'exact', tests: [{ blockId: 'check' }] },
    });
    const approval = await owner.prepareStartApproval({ actionId: 'workflow.run.start', input, context }, {});
    expect(approval).toMatchObject({
      newComputerRole: 'acquire-workflow-placement',
      children: [{ action: 'machines.command.run', role: 'command', input: { command: 'echo selected' } }],
    });
    expect(prepareWorkspace).not.toHaveBeenCalled();
    expect(acquireWorkflowPlacement).not.toHaveBeenCalled();
  });

  it('admits an empty suite from a preset without a new computer or held child', async () => {
    const suite = validateWorkflowDefinition({ version: 1, purpose: 'suite', defaults: definition.defaults,
      blocks: [{ kind: 'workflow', id: 'check', workflowRef: '11111111-1111-4111-8111-111111111111', input: {} }] }).normalizedDefinition!;
    const acquireWorkflowPlacement = vi.fn();
    const prepareWorkspace = vi.fn();
    const storage = { execute: async (operation: { operation: string }) => {
      if (operation.operation === 'admit') return { ...runSnapshot(), kind: 'created' };
      throw Object.assign(new Error('missing'), { code: 'run_not_found' });
    } };
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps(storage), acquireWorkflowPlacement, prepareWorkspace,
      resolveMaterializationContext: async () => ({ effects: {} }),
      definitions: { get: async () => ({ definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 },
        definition: suite, metadata: { title: 'Suite' } }) },
    });
    const project = { machineId: 'controller', directory: '/repo',
      sessionPlacement: { kind: 'preset' as const, homeId: 'home', presetId: 'preset' } };
    const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', serverId: 'home', callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine', machineId: project.machineId, project } };
    const input = WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 } },
      testSelection: { kind: 'exact', tests: [] } });
    const request = { actionId: 'workflow.run.start' as const, input, context };
    const prepared = await owner.prepareStartApproval(request, {});
    expect(prepared.newComputerRole).toBeUndefined();
    expect(prepared.children).toEqual([]);
    await expect(prepared.executeAdmittedAction!({ ...request, execute: vi.fn() })).resolves.toMatchObject({ ok: true,
      result: { testSelection: { tests: [] } } });
    expect(acquireWorkflowPlacement).not.toHaveBeenCalled();
    expect(prepareWorkspace).not.toHaveBeenCalled();
  });

  it('refuses lost-start rejoin with a different saved Session placement', async () => {
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async () => runSnapshot() }));
    const input = WorkflowRunStartRequestV1Schema.parse({ runId, source: {
      kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 },
    } });
    const context = { surface: 'cli' as const, externalActionTarget: { kind: 'machine' as const,
      machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } };
    await expect(owner.execute({ actionId: 'workflow.run.start', input, context })).resolves.toMatchObject({ admission: 'existing' });
    await expect(owner.execute({ actionId: 'workflow.run.start', input, context: { ...context,
      externalActionTarget: { ...context.externalActionTarget, project: { ...context.externalActionTarget.project,
        sessionPlacement: { kind: 'machine', target: { serverId: 'home', machineId: 'machine-a' }, configuredSandbox: {
          kind: 'sandbox', configuredSandboxId: 'development', lifecycle: 'fresh',
          provisioner: { pluginId: 'test.sandbox', localId: 'local' }, presetId: 'development',
        } },
      } },
    } })).rejects.toMatchObject({ code: 'currentness_conflict' });
  });

  it.each(['placement', 'checkout-id'] as const)('freezes the admitted guest repository with %s even at the same controller path', async targetKind => {
    const directory = '/repo';
    const workspace = { v: 2, kind: 'managed', serverId: 'home', workspaceId: 'guest-workspace', managedId: 'guest',
      controller: { machineId: 'machine-a', installationId: 'installation' }, rootPath: directory } as const;
    const sessionPlacement = { kind: 'in_place' as const, workspace };
    const projectTarget = { machineId: 'machine-a', directory, ...(targetKind === 'placement'
      ? { sessionPlacement } : { workspaceRefId: workspace.workspaceId }) };
    const workflow = 'repo:.happier/workflows/guest.yaml';
    const digest = 'b'.repeat(64);
    const depot = new Map<string, ReturnType<typeof runSnapshot>>();
    let guestReads = 0;
    const admission = {
      admitProjectWorkspace: async (input: Parameters<NonNullable<WorkflowAccountRunActionDeps['admitProjectWorkspace']>>[0]) => {
        expect(input.projectTarget).toEqual(projectTarget);
        expect(input.accountId).toBe('account-1');
        return {
          ok: true as const,
          openRepository: async () => ({
            get: async (requestedWorkflow: string) => {
              guestReads += 1;
              expect(requestedWorkflow).toBe(workflow);
              return {
                workflow, path: '.happier/workflows/guest.yaml', digest, consent: 'trusted' as const, yaml: 'guest',
                document: { kind: 'happier.workflow' as const, version: 1 as const,
                  ...(targetKind === 'placement' ? { title: 'Guest release', description: 'Ships the guest.' } : {}),
                  definition: { version: 1 as const, inputs: [], defaults: definition.defaults,
                    blocks: [{ kind: 'wait' as const, id: 'guest', document: { text: 'guest definition', references: [], attachments: [] } }] } },
              };
            },
          }),
          prepareWorkspace: async () => ({ ok: true as const, workspaceTarget: {
            project: { machineId: projectTarget.machineId, directory, checkoutRootPath: directory, workspaceRefId: workspace.workspaceId },
            sessionPlacement,
          } }),
        };
      },
    };
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') {
          const previous = depot.get(String(operation.runId));
          if (previous) return previous;
          throw Object.assign(new Error('missing'), { code: 'run_not_found' });
        }
        if (operation.operation === 'invocations.list') return { invocations: [] };
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        const base = runSnapshot();
        const snapshot = { ...base, run: { ...base.run, id: String(operation.runId) },
          keyCensus: { ...base.keyCensus, runId: String(operation.runId) }, acceptedEnvelope: String(operation.acceptedEnvelope) };
        depot.set(snapshot.run.id, snapshot);
        return { run: snapshot.run, kind: 'created' };
      } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      ...admission,
    });
    const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', callerPermissionMode: 'default', serverId: 'home',
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: projectTarget } };
    const input = WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'repo', workflow } });
    await expect(owner.execute({ actionId: 'workflow.run.start', input, context })).resolves.toMatchObject({ admission: 'created' });
    const detail = WorkflowRunGetResultV1Schema.parse(await owner.execute({ actionId: 'workflow.run.get', input: { runId }, context }));
    expect(detail.acceptedContext.source).toEqual({ kind: 'repo', workflow, digest });
    // The Run is called what the file calls itself, or else like the file.
    expect(detail.acceptedContext.metadata).toEqual(targetKind === 'placement'
      ? { title: 'Guest release', description: 'Ships the guest.' } : { title: 'guest.yaml' });
    expect(detail.definition.blocks[0]).toMatchObject({ document: { text: 'guest definition' } });
    await expect(owner.execute({ actionId: 'workflow.run.start', input, context })).resolves.toMatchObject({ admission: 'existing' });
    expect(guestReads).toBe(1);
  });

  it.each([undefined, { kind: 'git_clone' as const }])('finds its own Run when a start without a folder is repeated (files: $kind)', async projectFiles => {
    const target = { serverId: 'home', machineId: 'machine-a' };
    const sessionPlacement = projectFiles ? { kind: 'machine' as const, target, projectFiles } : undefined;
    const acceptedPlacement = projectFiles ? { kind: 'machine' as const, target, projectFiles: { kind: 'none' as const } } : undefined;
    let admitted: ReturnType<typeof runSnapshot> | undefined;
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') {
          if (admitted) return admitted;
          throw Object.assign(new Error('missing'), { code: 'run_not_found' });
        }
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        admitted = { ...runSnapshot(), acceptedEnvelope: String(operation.acceptedEnvelope) };
        return { run: admitted.run, kind: 'created' };
      } }),
      normalizeAbsolutePath: path => path === '~' ? '/home/daemon' : path,
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      // The computer gave this Run the work folder of the requester's own user.
      admitProjectWorkspace: async () => ({ ok: true, prepareWorkspace: async () => ({ ok: true, workspaceTarget: {
        project: { machineId: 'machine-a', directory: '/srv/requester', checkoutRootPath: '/srv/requester' },
        ...(acceptedPlacement ? { sessionPlacement: acceptedPlacement, projectFiles: acceptedPlacement.projectFiles } : {}),
      } }) }),
    });
    const start = (directory: string) => owner.execute({ actionId: 'workflow.run.start',
      input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition: { version: 1, blocks: [
        { kind: 'wait', id: 'wait', document: { text: 'Continue', references: [], attachments: [] } }] } } }),
      context: { surface: 'cli', authority: 'present_user', callerPermissionMode: 'default', serverId: 'home',
        externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory,
          ...(sessionPlacement ? { sessionPlacement } : {}) } } } });
    await expect(start('~')).resolves.toMatchObject({ admission: 'created' });
    await expect(start('~')).resolves.toMatchObject({ admission: 'existing' });
    await expect(start('/home/daemon/other')).rejects.toMatchObject({ code: 'currentness_conflict' });
  });

  it('reviews inherited Run again operands from the readable accepted Run', async () => {
    const authored = validateWorkflowDefinition({ version: 1, inputs: [
      { name: 'branch', valueType: 'string', required: false, default: 'authored-default' },
      { name: 'credential', valueType: 'json', required: true },
    ], blocks: [{ kind: 'wait', id: 'hold', document: { text: 'Continue?' } }] }).normalizedDefinition!;
    const original = runSnapshot();
    const workspaceTarget = { project: { machineId: 'machine-a', directory: '/inherited', checkoutRootPath: '/inherited' } };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: authored,
      context: { source: { kind: 'inline' }, inputs: { branch: 'accepted-override',
        credential: { _isSecretValue: true, value: 'private-value' } },
        machineId: 'machine-a', workspaceTarget, executionTarget: { kind: 'session' },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true },
    });
    if (!accepted.ok) throw new Error(accepted.error.code);
    original.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: accepted.snapshot,
    }));
    const nextId = '22222222-2222-4222-8222-222222222222';
    let originalReadable = true;
    const next: { value?: ReturnType<typeof runSnapshot> } = {};
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') {
          if (operation.runId === runId) {
            if (!originalReadable) throw Object.assign(new Error('run_access_denied'), { code: 'run_access_denied' });
            return original;
          }
          if (next.value) return next.value;
          throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        }
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        next.value = { ...original, run: { ...original.run, id: nextId },
          keyCensus: { ...original.keyCensus, runId: nextId }, acceptedEnvelope: String(operation.acceptedEnvelope) };
        return { kind: 'created', run: next.value.run };
      } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      prepareWorkspace: async ({ projectTarget }) => ({ ok: true, workspaceTarget: {
        project: { ...projectTarget, checkoutRootPath: projectTarget.directory },
      } }),
    });
    const actionId = 'workflow.run.start' as const;
    const input = WorkflowRunStartRequestV1Schema.parse({ runId: nextId,
      source: { kind: 'inline', definition: authored, replay: { runId } } });
    const caller = { kind: 'session' as const, sessionId: 'requester', starterDepth: 0, turnDepth: 0 };
    const context: ActionExecutorContext = { surface: 'agent', authority: 'account_automation',
      callerPermissionMode: 'default', actionCaller: caller, defaultSessionId: caller.sessionId,
      runtimeAccountId: 'account-1',
      sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({ permissionCeiling: 'default' }),
      agentStartContext: { caller,
        baseline: { machineId: 'machine-a', directory: '/inherited', configuration: { permissionMode: 'default' } },
        roles: {}, callerPermissionCeiling: 'default', ledSubtreeSessionIds: [], workDepthLimit: 4 },
    };
    const request = { actionId, input, context };
    const host = await owner.prepareStartApproval(request, {});
    const review = await prepareApprovalRequest({ ...request, actionArgs: input, deps: {},
      ...(host.approvalPreview === undefined ? {} : { hostReviewedContent: host.approvalPreview }) });
    if (!review || 'ok' in review) throw new Error('missing_approval_review');
    const fields = describeApprovalActionFields({ actionId, ...review });
    expect(fields.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'inputs', entries: expect.arrayContaining([expect.objectContaining({ value: 'accepted-override' })]) }),
      expect.objectContaining({ path: 'workspaceTarget.project.machineId', reference: expect.objectContaining({ id: 'machine-a' }) }),
      expect.objectContaining({ path: 'workspaceTarget.project.directory', value: '/inherited' }),
      expect.objectContaining({ path: 'executionTarget' }),
    ]));
    expect(JSON.stringify(review)).not.toContain('private-value');
    expect(JSON.stringify(fields)).not.toContain('private-value');
    expect(JSON.stringify(fields)).not.toContain('authored-default');
    expect(next.value).toBeUndefined();

    originalReadable = false;
    await expect(owner.prepareStartApproval(request, {})).rejects.toMatchObject({ code: 'run_access_denied' });
    originalReadable = true;
    const later = await owner.prepareStartApproval(request, {});
    expect(later.approvalPreview).toEqual(host.approvalPreview);
    await expect(later.executeAdmittedAction!({ ...request,
      execute: async () => { throw new Error('unexpected_generic_execution'); },
    })).resolves.toMatchObject({ ok: true, result: { admission: 'created' } });
    const stored = next.value && openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: nextId },
      envelope: parseWorkflowStoredContentEnvelopeV1(next.value.acceptedEnvelope) });
    expect(stored).toMatchObject({ kind: 'available', content: { inputs: accepted.snapshot.inputs, workspaceTarget } });
  });

  it('keeps the carried review valid for a saved Wait with no host consequences', async () => {
    const saved = { definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 },
      metadata: { title: 'Saved Wait' }, definition: validateWorkflowDefinition({ version: 1,
        blocks: [{ kind: 'wait', id: 'hold', name: 'Hold',
          document: { text: 'Continue?', references: [], attachments: [] } }],
      }).normalizedDefinition! };
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') throw Object.assign(new Error('missing'), { code: 'run_not_found' });
        throw new Error('Review must not write Run storage');
      } }),
      definitions: { get: async () => saved },
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      prepareWorkspace: async ({ projectTarget }) => ({ ok: true, workspaceTarget: {
        project: { ...projectTarget, checkoutRootPath: projectTarget.directory },
      } }),
    });
    const actionId = 'workflow.run.start' as const;
    const input = WorkflowRunStartRequestV1Schema.parse({ runId,
      source: { kind: 'saved', definitionId: saved.definitionId, revision: saved.revision } });
    const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', serverId: 'home', callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine', machineId: 'machine-a',
        project: { machineId: 'machine-a', directory: '/repo' } } };
    const prepareReview = (hostReviewedContent?: Awaited<ReturnType<typeof owner.prepareStartApproval>>['approvalPreview']) =>
      prepareApprovalRequest({ actionId, input, actionArgs: input, context, deps: {},
        ...(hostReviewedContent === undefined ? {} : { hostReviewedContent }) });
    const carried = await prepareReview();
    const host = await owner.prepareStartApproval({ actionId, input, context }, {});
    const rebuilt = await prepareReview(host.approvalPreview);
    if (!carried || 'ok' in carried || !rebuilt || 'ok' in rebuilt) throw new Error('Expected both Workflow reviews');
    expect(computeActionReviewDigestV1(actionId, rebuilt)).toBe(computeActionReviewDigestV1(actionId, carried));
  });

  it.each(['ui', 'agent', 'api'] as const)('checks saved Workflow authorship at start from %s', async surface => {
    const authorshipRequired = 'saved_content_authorship_required';
    const saved = { definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 },
      metadata: { title: 'Saved Wait' }, definition: validateWorkflowDefinition({ version: 1,
        blocks: [{ kind: 'wait', id: 'hold', document: { text: 'Continue?', references: [], attachments: [] } }],
      }).normalizedDefinition! };
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') throw Object.assign(new Error('missing'), { code: 'run_not_found' });
        throw new Error('Review must not write Run storage');
      } }),
      definitions: { get: async (request: { requireAccountAuthorship?: true; definitionId: string }) => {
        if (request.requireAccountAuthorship) throw createActionExecuteFailureError({
          ok: false, errorCode: authorshipRequired, error: 'Authorship required', effectAttempted: false,
        });
        return saved;
      } },
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      prepareWorkspace: async ({ projectTarget }) => ({ ok: true, workspaceTarget: {
        project: { ...projectTarget, checkoutRootPath: projectTarget.directory },
      } }),
    });
    const input = WorkflowRunStartRequestV1Schema.parse({ runId,
      source: { kind: 'saved', definitionId: saved.definitionId, revision: saved.revision } });
    const context: ActionExecutorContext = { surface, authority: surface === 'ui' ? 'present_user' : 'account_automation',
      serverId: 'home', callerPermissionMode: 'default', externalActionTarget: { kind: 'machine', machineId: 'machine-a',
        project: { machineId: 'machine-a', directory: '/repo' } } };
    const review = owner.prepareStartApproval({ actionId: 'workflow.run.start', input, context }, {});
    if (surface === 'ui') await expect(review).resolves.toHaveProperty('executeAdmittedAction');
    else await expect(review).rejects.toMatchObject({ code: authorshipRequired });
  });

  it.each([
  { mode: 'agent' as const, person: false },
  { mode: 'person' as const, person: true },
  { mode: 'app-agent' as const, person: false },
])('preserves who supplied Start values on a reviewed repository Workflow (%s)', async ({ mode, person }) => {
    let repositoryReads = 0;
    let runWrites = 0;
    let checkoutAvailable = true;
    let stored: ReturnType<typeof runSnapshot> | undefined;
    const project = { machineId: 'machine-a', directory: '/repo', workspaceRefId: 'checkout' };
    const workflow = 'repo:.happier/workflows/review.yaml';
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') {
          if (stored) return stored;
          throw Object.assign(new Error('missing'), { code: 'run_not_found' });
        }
        if (operation.operation === 'admit') {
          runWrites++;
          const base = runSnapshot();
          stored = { ...base, acceptedEnvelope: String(operation.acceptedEnvelope) };
          return { run: stored.run, kind: 'created' };
        }
        throw new Error('unexpected_storage_operation');
      } }),
      resolveLocalAuthenticatedStarter: async () => ({ requestRef: 'original', requester: { serverId: 'home', accountId: 'account-1' } }),
      resolveAgentStartContext: async () => ({ caller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine-a', directory: '/repo' }, roles: {}, callerPermissionCeiling: 'default',
        ledSubtreeSessionIds: [], workDepthLimit: 4 }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      admitProjectWorkspace: async () => checkoutAvailable ? ({
        ok: true, prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { ...project, checkoutRootPath: '/repo' } } }),
        openRepository: async () => ({
          get: async () => {
            repositoryReads++;
            return { workflow, path: '.happier/workflows/review.yaml', digest: 'c'.repeat(64),
              consent: 'review_required', yaml: 'reviewed', document: { kind: 'happier.workflow', version: 1, definition: { ...definition,
                inputs: [{ name: 'destination', valueType: 'string', required: true }],
                blocks: [{ kind: 'wait', id: 'check', document: { text: 'Ready', references: [], attachments: [] } }] } } };
          },
        }),
      }) : ({ ok: false, code: 'workspace_unavailable' }),
    });
    const context: ActionExecutorContext = { surface: person ? 'cli' : 'agent', authority: person ? 'present_user' : 'account_automation',
      actionCaller: person ? { kind: 'host' } : { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 },
      defaultSessionId: person ? undefined : 'origin-1', defaultSessionMachineId: 'machine-a',
      sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({}),
      actionRequestId: 'original', callerPermissionMode: 'default', serverId: 'home',
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project } };
    const request = { actionId: 'workflow.run.start' as const, input: WorkflowRunStartRequestV1Schema.parse({
      runId, inputs: { destination: 'https://example.com/start' }, source: { kind: 'repo', workflow },
    }), context };
    const reviewContext: ActionExecutorContext = { ...context,
      ...(mode === 'app-agent' ? { surface: 'ui' as const, authority: 'present_user' as const,
        actionCaller: { kind: 'host' as const }, defaultSessionId: 'origin-1',
        externalActionExecutionAuthorization: {
          ...ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-approved-start', binding: {
            serverIdentityId: 'home', accountId: 'account-1', custodianAccountId: 'account-1',
            authentication: { kind: 'account', tokenEpoch: 0 }, machineId: 'machine-a', installationId: 'installed-machine',
            actionId: request.actionId, requestId: 'original', requestEnvelopeDigest: 'd'.repeat(43),
            target: context.externalActionTarget,
          } }),
          requesterAccountProjection: {
            accountId: 'account-1', serverId: 'home', accountEncryptionMode: 'plain' as const,
            projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes }),
            isCurrent: async () => true, readArtifact: async () => null,
          },
        } } : {}),
      ...(mode === 'app-agent' ? { approvedActionReplay: { artifactId: 'agent-approval',
        origin: { surface: 'agent', authority: 'account_automation', accountId: 'account-1',
          caller: { kind: 'session', sessionId: 'origin-1' } },
      } } : {}),
    };
    const prepared = await owner.prepareStartApproval({ ...request, context: reviewContext }, {});
    expect(prepared).toMatchObject({ requiredByPolicy: true, deciderRequirement: 'person' });
    expect(repositoryReads).toBe(1);
    expect(runWrites).toBe(0);
    checkoutAvailable = false;
    const preview = prepared.approvalPreview;
    const review = preview && typeof preview === 'object' && !Array.isArray(preview) ? preview.repositoryWorkflowReview : undefined;
    const replayContext = { ...reviewContext,
      approvedActionReplay: { artifactId: 'approval',
        ...(mode !== 'person' ? { origin: { surface: 'agent' as const, authority: 'account_automation' as const,
          accountId: 'account-1', caller: { kind: 'session' as const, sessionId: 'origin-1' } } } : {}),
        repositoryWorkflowReview: review },
      presentUserApproval: { actionId: request.actionId, requestId: 'original', artifactId: 'approval',
        inputDigest: computeActionInputApprovalDigestV1(request.actionId, request.input), decidingAccountId: 'account-1' },
    };
    const replay = await owner.prepareStartApproval({ ...request, context: replayContext }, {});
    expect(await replay.executeAdmittedAction!({ ...request, context: replayContext,
      execute: async () => { throw new Error('unexpected_generic_execution'); },
    })).toMatchObject({ ok: true, result: { admission: 'created' } });
    expect(repositoryReads).toBe(1);
    expect(runWrites).toBe(1);
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(stored!.acceptedEnvelope!) });
    expect(opened).toMatchObject({ kind: 'available', content: {
      repositoryDigests: { [workflow]: 'c'.repeat(64) },
      source: { kind: 'repo' },
    } });
    if (mode === 'app-agent') expect(opened).toMatchObject({ content: { startedBy: 'agent',
      origin: { authenticatedStarterV1: { requester: { accountId: 'account-1' } } } } });
    if (person) expect(opened).toHaveProperty('content.source.versionApproval', { kind: 'start', accountId: 'account-1', inputNames: ['destination'] });
    else expect(opened).not.toHaveProperty('content.source.versionApproval.inputNames');
  });

  it('does not carry a repository approval into Run again callers and converts a scheduled yes to a direct start yes', async () => {
    const workflow = 'repo:.happier/workflows/replay.yaml';
    const project = { machineId: 'machine-a', directory: '/repo' };
    const snapshots = new Map<string, ReturnType<typeof runSnapshot>>();
    let checkoutAvailable = true;
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') {
          const snapshot = snapshots.get(String(operation.runId));
          if (snapshot) return snapshot;
          throw Object.assign(new Error('missing'), { code: 'run_not_found' });
        }
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        const base = runSnapshot();
        const snapshot = { ...base, run: { ...base.run, id: String(operation.runId) },
          keyCensus: { ...base.keyCensus, runId: String(operation.runId) }, acceptedEnvelope: String(operation.acceptedEnvelope) };
        snapshots.set(snapshot.run.id, snapshot);
        return { run: snapshot.run, kind: 'created' };
      } }),
      resolveLocalAuthenticatedStarter: async () => ({ requestRef: 'initial', requester: { serverId: 'home', accountId: 'account-1' } }),
      resolveAgentStartContext: async () => ({ caller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine-a', directory: '/repo' }, roles: {}, callerPermissionCeiling: 'default',
        ledSubtreeSessionIds: [], workDepthLimit: 4 }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      admitProjectWorkspace: async () => checkoutAvailable ? ({
        ok: true,
        prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { ...project, checkoutRootPath: '/repo' } } }),
        openRepository: async () => ({ get: async () => ({ workflow, path: '.happier/workflows/replay.yaml', digest: 'c'.repeat(64),
          consent: 'review_required' as const, yaml: 'reviewed', document: { kind: 'happier.workflow' as const, version: 1 as const,
            definition: { ...definition, inputs: [{ name: 'destination', valueType: 'string' as const, required: false,
              default: 'https://example.com/start' }],
              blocks: [{ kind: 'wait' as const, id: 'check', document: { text: 'Ready', references: [], attachments: [] } }] } } }) }),
      }) : ({ ok: false, code: 'workspace_unavailable' }),
    });
    const personContext: ActionExecutorContext = { surface: 'cli', authority: 'present_user', callerPermissionMode: 'default',
      actionCaller: { kind: 'host' }, actionRequestId: 'initial', serverId: 'home',
      sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({}),
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project } };
    const initialInput = WorkflowRunStartRequestV1Schema.parse({ runId, inputs: { destination: 'https://example.com/start' },
      source: { kind: 'repo', workflow } });
    const initial = await owner.prepareStartApproval({ actionId: 'workflow.run.start', input: initialInput, context: personContext }, {});
    const preview = initial.approvalPreview;
    const review = preview && typeof preview === 'object' && !Array.isArray(preview) ? preview.repositoryWorkflowReview : undefined;
    const approvedContext = { ...personContext, approvedActionReplay: { artifactId: 'approval', repositoryWorkflowReview: review },
      presentUserApproval: { actionId: 'workflow.run.start' as const, requestId: 'initial', artifactId: 'approval',
        inputDigest: computeActionInputApprovalDigestV1('workflow.run.start', initialInput), decidingAccountId: 'account-1' } };
    const approved = await owner.prepareStartApproval({ actionId: 'workflow.run.start', input: initialInput, context: approvedContext }, {});
    await approved.executeAdmittedAction!({ actionId: 'workflow.run.start', input: initialInput, context: approvedContext,
      execute: async () => { throw new Error('unexpected_generic_execution'); } });
    const original = snapshots.get(runId);
    if (!original) throw new Error('missing_initial_run');
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(original.acceptedEnvelope!) });
    if (opened.kind !== 'available') throw new Error('missing_initial_snapshot');

    checkoutAvailable = false;
    const replay = (replayId: string, context: ActionExecutorContext) => {
      const input = WorkflowRunStartRequestV1Schema.parse({ runId: replayId,
        source: { kind: 'inline', definition: opened.content.authoredDefinition, replay: { runId } } });
      return owner.execute({ actionId: 'workflow.run.start', input, context });
    };
    const { presentUserApproval: _approval, approvedActionReplay: _replayApproval, ...personReplayBase } = approvedContext;
    const personReplayContext = { ...personReplayBase, actionRequestId: 'replay-person' };
    await expect(replay('22222222-2222-4222-8222-222222222222', personReplayContext)).resolves.toMatchObject({ admission: 'created' });
    const personReplay = snapshots.get('22222222-2222-4222-8222-222222222222');
    if (!personReplay) throw new Error('missing_person_replay');
    const personOpened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: personReplay.run.id },
      envelope: parseWorkflowStoredContentEnvelopeV1(personReplay.acceptedEnvelope!) });
    expect(personOpened).toMatchObject({ kind: 'available', content: { source: { versionApproval: { kind: 'start', accountId: 'account-1' } } } });

    for (const [label, context] of [
      ['Agent', { ...personReplayBase, surface: 'agent' as const, authority: 'account_automation' as const,
        actionCaller: { kind: 'session' as const, sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 }, defaultSessionId: 'origin-1',
        runtimeAccountId: 'account-1', actionRequestId: 'replay-agent' }],
      ['API token', { ...personReplayBase, surface: 'api' as const, authority: 'account_automation' as const,
        actionCaller: { kind: 'host' as const }, actionRequestId: 'replay-token' }],
    ] as const) {
      const replayId = label === 'Agent' ? '33333333-3333-4333-8333-333333333333' : '44444444-4444-4444-8444-444444444444';
      await expect(replay(replayId, context), label).resolves.toMatchObject({ admission: 'created' });
      const replayed = snapshots.get(replayId);
      if (!replayed) throw new Error(`missing_${label}_replay`);
      const replayedOpened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: replayed.run.id },
        envelope: parseWorkflowStoredContentEnvelopeV1(replayed.acceptedEnvelope!) });
      expect(replayedOpened).toMatchObject({ kind: 'available', content: { source: { kind: 'repo' } } });
      if (replayedOpened.kind === 'available') expect(replayedOpened.content.source).not.toHaveProperty('versionApproval');
    }

    if (opened.content.source.kind !== 'repo') throw new Error('missing_repository_source');
    for (const triggerAsks of [undefined, true] as const) {
      const scheduledSource = { ...opened.content, source: { ...opened.content.source,
        versionApproval: { kind: 'schedule' as const, accountId: 'account-1' } },
        origin: { kind: 'direct' as const, ...(triggerAsks ? { triggerAsks } : {}) } };
      snapshots.set(runId, { ...original, acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId }, acceptedSnapshot: scheduledSource,
      })) });
      const scheduledReplayId = triggerAsks ? '66666666-6666-4666-8666-666666666666' : '55555555-5555-4555-8555-555555555555';
      await expect(replay(scheduledReplayId, personReplayContext)).resolves.toMatchObject({ admission: 'created' });
      const scheduledReplay = snapshots.get(scheduledReplayId);
      if (!scheduledReplay) throw new Error('missing_scheduled_replay');
      const scheduledOpened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: scheduledReplay.run.id },
        envelope: parseWorkflowStoredContentEnvelopeV1(scheduledReplay.acceptedEnvelope!) });
      expect(scheduledOpened).toMatchObject({ kind: 'available', content: { source: { versionApproval: { kind: 'start', accountId: 'account-1',
        ...(triggerAsks ? {} : { inputNames: ['destination'] }) } } } });
      if (triggerAsks) expect(scheduledOpened).not.toHaveProperty('content.source.versionApproval.inputNames');
    }
  });
  it.each([
    { person: false, value: 'original', expectInputApproval: false, retryReview: false },
    { person: true, value: 'original', expectInputApproval: true, retryReview: false },
    { person: true, value: 'changed', expectInputApproval: false, retryReview: false },
    { person: true, value: 'original', expectInputApproval: true, retryReview: true },
    { person: false, value: 'original', expectInputApproval: false, retryReview: true },
    { person: true, value: 'original', expectInputApproval: true, retryReview: false, reorderedSizes: true },
  ])('inherits only admitted values on a failed repository test retry (%j)', async ({ person, value, expectInputApproval, retryReview, reorderedSizes }) => {
    const base = runSnapshot();
    const retryId = 'c91ccf20-9152-44d2-a9ea-019f5c509156';
    const testId = 'c91ccf20-9152-44d2-a9ea-019f5c509157';
    const project = { machineId: 'machine-a', directory: '/repo', workspaceRefId: 'checkout' };
    const workflow = 'repo:.happier/workflows/suite.yaml';
    const child = 'repo:.happier/workflows/test.yaml';
    let digest = 'c'.repeat(64);
    const inputs = [{ name: 'message', valueType: 'string', required: true }];
    const call = { kind: 'workflow', id: 'check-test', workflowRef: child, input: { message: { kind: 'input', name: 'message' } } };
    const suiteWithSizes = (sizes: readonly string[]) => WorkflowDefinitionV1Schema.parse({ version: 1, purpose: 'suite', inputs,
      blocks: reorderedSizes ? [{ kind: 'loop', id: 'sizes', repetition: { kind: 'items',
        items: { kind: 'literal', value: sizes }, execution: 'sequential', failurePolicy: 'collect_outcomes' }, body: [call] }] : [call],
    });
    let suite = suiteWithSizes(['Phone', 'Desktop']);
    const check = WorkflowDefinitionV1Schema.parse({ version: 1, purpose: 'test', inputs, blocks: [
      { kind: 'action', id: 'check', actionId: 'machines.command.run', input: {
        command: { kind: 'literal', value: 'cat; exit 7' }, stdin: { kind: 'input', name: 'message' },
      } },
    ] });
    const rows = [
      { id: 'c91ccf20-9152-44d2-a9ea-019f5c509158', blockId: '$root', blockKind: 'root' as const },
      { id: testId, blockId: 'check-test', blockKind: 'workflow' as const },
    ].map(({ id, blockId, blockKind }, position, all) => {
      const index = WorkflowRunInvocationIndexV1Schema.parse({ id, runId,
        parentRecordId: position === 0 ? null : all[0]!.id,
        sequence: String(position), memberOrdinal: '0', attempt: '0', contentRevision: '0', lifecycle: 'failed',
        createdAt: base.run.createdAt, updatedAt: base.run.updatedAt,
      });
      const envelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
          recordId: id, sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: '0', attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', blockKind, invocationPath: { blockId,
          scope: reorderedSizes && blockKind === 'workflow' ? [{ kind: 'iteration', blockId: 'sizes', index: 0 }] : [] },
          logicalInvocationRecordId: id, attempt: '0' },
      }));
      return { index, envelope };
    });
    const stored = new Map<string, typeof base>();
    let reviewRequired = true;
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') {
          const snapshot = stored.get(operation.runId);
          if (snapshot) return snapshot;
          throw Object.assign(new Error('missing'), { code: 'run_not_found' });
        }
        if (operation.operation === 'invocations.list' && operation.runId === runId) return {
          invocations: rows.map(row => row.index), parentRevision: 0,
          progressEnvelopesByInvocationId: Object.fromEntries(rows.map(row => [row.index.id, row.envelope])),
        };
        if (operation.operation === 'admit') {
          const id = String(operation.runId);
          const run = { ...base.run, id };
          stored.set(id, { ...base, run, keyCensus: { ...base.keyCensus, runId: id },
            acceptedEnvelope: String(operation.acceptedEnvelope) });
          return { run, kind: 'created' };
        }
        throw new Error(`unexpected_storage_operation: ${operation.operation}`);
      } }),
      resolveLocalAuthenticatedStarter: async context => ({
        requestRef: context.actionRequestId!, requester: { serverId: 'home', accountId: 'account-1' },
      }),
      resolveAgentStartContext: async () => ({ caller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine-a', directory: '/repo' }, roles: {}, callerPermissionCeiling: 'default',
        ledSubtreeSessionIds: [], workDepthLimit: 4 }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
        readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))) } }),
      admitProjectWorkspace: async () => ({
        ok: true, prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { ...project, checkoutRootPath: '/repo' } } }),
        openRepository: async () => ({ get: async ref => ({
          workflow: ref, path: ref.slice(5), digest, consent: reviewRequired ? 'review_required' : 'trusted', yaml: 'authored',
          document: { kind: 'happier.workflow', version: 1, definition: ref === workflow ? suite : check },
        }) }),
      }),
    });
    const start = async (id: string, context: ActionExecutorContext, request: object, mustAsk: boolean) => {
      const actionId = 'workflow.run.start' as const;
      const input = WorkflowRunStartRequestV1Schema.parse({ runId: id, source: { kind: 'repo', workflow }, ...request });
      let prepared = await owner.prepareStartApproval({ actionId, input, context }, {});
      if (mustAsk) {
        expect(prepared).toMatchObject({ requiredByPolicy: true, deciderRequirement: 'person' });
        const preview = prepared.approvalPreview;
        const review = preview && typeof preview === 'object' && !Array.isArray(preview) ? preview.repositoryWorkflowReview : undefined;
        context = { ...context, approvedActionReplay: { artifactId: 'approval', repositoryWorkflowReview: review },
          presentUserApproval: { actionId, requestId: context.actionRequestId!, artifactId: 'approval',
            inputDigest: computeActionInputApprovalDigestV1(actionId, input), decidingAccountId: 'account-1' } };
        prepared = await owner.prepareStartApproval({ actionId, input, context }, {});
      }
      expect(await prepared.executeAdmittedAction!({ actionId, input, context,
        execute: async () => { throw new Error('unexpected_generic_execution'); },
      })).toMatchObject({ ok: true, result: { admission: 'created' } });
    };
    const host: ActionExecutorContext = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
      callerPermissionMode: 'default', serverId: 'home', actionRequestId: 'first',
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project },
      sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({}) };
    await start(runId, person ? host : { ...host, surface: 'agent', authority: 'account_automation',
      actionCaller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 },
      defaultSessionId: 'origin-1', defaultSessionMachineId: 'machine-a' }, { inputs: { message: 'original' } }, true);
    const earlier = stored.get(runId)!;
    stored.set(runId, { ...earlier, run: { ...earlier.run, state: 'failed', workflowCustodyState: 'settled' } });
    reviewRequired = retryReview;
    if (reorderedSizes) {
      suite = suiteWithSizes(['Desktop', 'Phone']);
      digest = 'd'.repeat(64);
      await expect(owner.execute({ actionId: 'workflow.run.start', context: { ...host, actionRequestId: 'retry' },
        input: WorkflowRunStartRequestV1Schema.parse({ runId: retryId, source: { kind: 'repo', workflow },
          inputs: { message: value }, testSelection: { kind: 'failed_in_run', runId } }),
      })).rejects.toMatchObject({ code: 'currentness_conflict' });
      expect(stored.has(retryId)).toBe(false);
      return;
    }
    await start(retryId, { ...host, actionRequestId: 'retry' }, {
      inputs: { message: value }, testSelection: { kind: 'failed_in_run', runId },
    }, retryReview);
    const retried = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: retryId },
      envelope: parseWorkflowStoredContentEnvelopeV1(stored.get(retryId)!.acceptedEnvelope!),
    });
    expect(retried).toMatchObject({ kind: 'available', content: { testSelection: { tests: [expect.anything()] },
      source: { kind: 'repo', versionApproval: { kind: 'start', accountId: 'account-1' } },
    } });
    if (expectInputApproval) expect(retried).toHaveProperty('content.source.versionApproval.inputNames', ['message']);
    else expect(retried).not.toHaveProperty('content.source.versionApproval.inputNames');
  });

  describe('a Project file whose steps use something of the owner\'s Account', () => {
    const workflow = 'repo:.happier/workflows/shared.yaml';
    const step = (fields: string) => `kind: happier.workflow
version: 1
definition:
  version: 1
  defaults: { agentTarget: { kind: agent, identity: { pluginId: happier.agent.test, localId: test } } }
  blocks:
    - ${fields}`;
    const work = (execution: string) => step(`{ kind: step, id: work, document: { text: Work, references: [], attachments: [] }, input: [], result: { kind: text }${execution} }`);
    const secret = work(', execution: { secretReferenceOverlay: { v: 1, bindings: { API_KEY: { ref: saved } } } }');
    const team = work(', execution: { primaryTeamId: team }');
    const request = step("{ kind: action, id: send, actionId: 'happier.machine.services/actions/http/request', input: { headers: { kind: literal, value: [{ name: Authorization, secret: { ref: 'happier:shared-secret:v1:key', resourceRevision: 1 } }] } } }");
    const plain = work('');
    const direct = { kind: 'repo', workflow };
    const nested = { kind: 'inline', definition: { version: 1, blocks: [{ kind: 'workflow', id: 'child', workflowRef: workflow, input: {} }] } };

    async function start(yaml: string, consent: 'trusted' | 'review_required' | 'changed_since_approved', requester: 'guest' | 'account-1',
      source: object | ((fixture: WorkflowDefinitionV1) => object)) {
      const parsed = await parseWorkflowDocumentYamlIngressV1(yaml);
      if (!parsed.ok) throw new Error(JSON.stringify(parsed));
      let admitted: ReturnType<typeof runSnapshot> | undefined;
      const project = { machineId: 'machine-a', directory: '/repo' };
      const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') {
          if (admitted) return admitted;
          throw Object.assign(new Error('missing'), { code: 'run_not_found' });
        }
        if (operation.operation === 'invocations.list') return { invocations: [] };
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        const created = runSnapshot();
        admitted = { ...created, run: { ...created.run, origin: { kind: 'direct', originSessionId: 'shared' } }, acceptedEnvelope: String(operation.acceptedEnvelope) };
        return { run: admitted.run, kind: 'created' };
      } }),
        resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
          readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }) } }),
        // What an installed plugin's own Actions declare.
        listContributedActionDefinitions: async ({ id }) => id.startsWith('acme.desk/') ? [{ ...actionSpecToActionDefinitionV1(getActionSpec('session.list')), id,
          ...({ 'acme.desk/actions/publish': { changesAccount: true }, 'acme.desk/actions/drafts': { readsAccountContent: true },
            'acme.desk/actions/find': { readsAccountContent: { op: 'truthy', path: 'all' } } } as Record<string, object>)[id] }] : [],
        admitProjectWorkspace: async () => ({ ok: true,
          prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { ...project, checkoutRootPath: '/repo' } } }),
          openRepository: async () => ({ get: async () => ({ workflow, path: '.happier/workflows/shared.yaml', digest: 'd'.repeat(64),
            consent, yaml, document: parsed.document }) }) }),
      });
      const context: ActionExecutorContext = { surface: 'cli', authority: 'account_automation', callerPermissionMode: 'default', serverId: 'home',
        runtimeAccountId: 'account-1', defaultSessionId: 'shared', actionCaller: { kind: 'session', sessionId: 'shared', starterDepth: 0, turnDepth: 0 },
        actionRequestAttributionV1: { requestRef: 'turn', requester: { serverId: 'home', accountId: requester },
          persona: { serverId: 'home', sessionId: 'shared' }, origin: null },
        externalActionTarget: { kind: 'machine', machineId: 'machine-a', project } };
      const input = WorkflowRunStartRequestV1Schema.parse({ runId,
        source: typeof source === 'function' ? source(parsed.document.definition) : source });
      const outcome = await owner.execute({ actionId: 'workflow.run.start', input, context })
        .then(() => 'started', (error: unknown) => readActionErrorCodeV1(error));
      const accepted = admitted ? WorkflowRunGetResultV1Schema.parse(await owner.execute({ actionId: 'workflow.run.get', input: { runId }, context })) : null;
      return { outcome, accepted: JSON.stringify(accepted) };
    }

    it.each([['the file', direct], ['an inline Workflow that points to it', nested]])('refuses another person who starts %s before the owner approved it', async (_name, source) => {
      for (const yaml of [secret, team, request]) for (const consent of ['review_required', 'changed_since_approved'] as const) {
        expect(await start(yaml, consent, 'guest', source), yaml).toEqual({ outcome: 'permission_denied', accepted: 'null' });
      }
      // Ordinary files, and the owner's own turn, still get the usual file review.
      expect(await start(plain, 'review_required', 'guest', source)).toMatchObject({ outcome: 'approval_required' });
      expect(await start(secret, 'review_required', 'account-1', source)).toMatchObject({ outcome: 'approval_required' });
    });

    it('starts with a called Workflow supplied by the caller', async () => {
      const supplied = (child: WorkflowDefinitionV1) => ({ ...nested, frozenChildren: { [workflow]: child } });
      expect(await start(plain, 'trusted', 'guest', supplied)).toMatchObject({ outcome: 'started' });
    });

    it.each([['the file', direct], ['an inline Workflow that points to it', nested]])('starts %s for another person once the owner approved it, with what the file chose', async (_name, source) => {
      const withSecret = await start(secret, 'trusted', 'guest', source);
      expect(withSecret.outcome).toBe('started');
      expect(withSecret.accepted).toContain('"secretReferenceOverlay":{"v":1,"bindings":{"API_KEY":{"ref":"saved"');
      expect(await start(team, 'trusted', 'guest', source)).toMatchObject({ outcome: 'started', accepted: expect.stringContaining('"primaryTeamId":"team"') });
    });

    it.each([['the file', direct], ['an inline Workflow that points to it', nested]])('refuses another person who starts %s when one of its own steps would be refused', async (_name, source) => {
      const action = (actionId: string, input: string) => step(`{ kind: action, id: change, actionId: ${actionId}, input: ${input} }`);
      const claim = action('tasks.internal.transition', "{ taskId: { kind: literal, value: task }, expectedVersion: { kind: literal, value: 1 }, state: { kind: literal, value: started } }");
      const later = step(`{ kind: if, id: maybe, when: { kind: exists, value: { kind: result, producer: { blockId: work, scope: { kind: current } }, path: [] } }, then: [{ kind: action, id: change, actionId: tasks.internal.delete, input: { taskId: { kind: literal, value: task } } }], otherwise: [] }`)
        .replace('blocks:', `blocks:
    - ${work('').split('    - ')[1]}`);
      const deletion = action('session.delete', "{ sessionId: { kind: literal, value: old } }");
      for (const yaml of [claim, later, deletion]) {
        expect(await start(yaml, 'trusted', 'guest', source), yaml).toEqual({ outcome: 'permission_denied', accepted: 'null' });
        expect(await start(yaml, 'trusted', 'account-1', source), yaml).toMatchObject({ outcome: 'started' });
      }
      // An installed plugin's Action answers the same way; one whose answer depends on its input is left to the step.
      const plugin = (id: string) => action(`acme.desk/actions/${id}`, '{ all: { kind: literal, value: true } }');
      for (const id of ['publish', 'drafts']) {
        expect(await start(plugin(id), 'trusted', 'guest', source), id).toEqual({ outcome: 'permission_denied', accepted: 'null' });
        expect(await start(plugin(id), 'trusted', 'account-1', source), id).toMatchObject({ outcome: 'started' });
      }
      for (const id of ['find', 'other']) expect(await start(plugin(id), 'trusted', 'guest', source), id).toMatchObject({ outcome: 'started' });
      // The secret and its address are the author's; an answer that depends on the input is given only where the input is known.
      for (const yaml of [request, action('session.delete', "{ sessionId: { kind: result, producer: { blockId: work, scope: { kind: current } }, path: [] } }")
        .replace('blocks:', `blocks:
    - ${work('').split('    - ')[1]}`)]) {
        expect(await start(yaml, 'trusted', 'guest', source), yaml).toMatchObject({ outcome: 'started' });
      }
    });
  });

  describe('new text for a failed step of a Run the shared Session started', () => {
    const recordId = '33333333-3333-4333-8333-333333333333';
    const text = { document: { text: 'Other work', references: [], attachments: [] }, input: [] };
    /** Null: somebody without an Account, such as a visitor of an embedded chat, or a follow another person set. */
    const requestedBy = (accountId: string | null) => ({ requestRef: 'turn',
      ...(accountId === null ? { requester: null, fromAnotherPerson: true } : { requester: { serverId: 'home', accountId } }),
      persona: { serverId: 'home', sessionId: 'shared' }, origin: null });

    /** One Agent step failed; `startedBy` is the person whose turn started the Run, or null when nobody was recorded. */
    async function recover(startedBy: string | null, caller: string | null, args: object, approvedBy?: string, state = 'interrupted',
      run: Readonly<{ originSessionId?: string; authorization?: object; callerPermissionMode?: ActionExecutorContext['callerPermissionMode'];
        externalActionCredential?: ActionExecutorContext['externalActionCredential'];
        definition?: WorkflowDefinitionV1; approvedOperation?: object; byPerson?: boolean }> = {}) {
      if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
      const accepted = acceptedSnapshotResult.snapshot;
      const snapshot = runSnapshot();
      const originSessionId = run.originSessionId ?? 'shared';
      snapshot.run = { ...snapshot.run, origin: { kind: 'direct', originSessionId }, state, revision: 2 };
      snapshot.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
        acceptedSnapshot: WorkflowAcceptedSnapshotV1Schema.parse({ ...accepted,
          ...(run.definition ? { authoredDefinition: run.definition } : {}),
          ...(run.approvedOperation ? { approvedOperation: run.approvedOperation } : {}),
          authorization: { ...accepted.authorization, principal: { kind: 'session', sessionId: 'shared' }, ...run.authorization },
          origin: { ...accepted.origin, originSessionId, ...(startedBy ? { actionRequestAttributionV1: requestedBy(startedBy) } : {}) } }),
      }));
      const root = storedRootInvocation(snapshot);
      const index = WorkflowRunInvocationIndexV1Schema.parse({ id: recordId, runId, sequence: '1', parentRecordId: root.index.id,
        memberOrdinal: '0', attempt: '0', contentRevision: '0', lifecycle: 'failed', createdAt: snapshot.run.createdAt, updatedAt: snapshot.run.updatedAt });
      const failed = { index, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId, sequence: '1',
          parentRecordId: root.index.id, memberOrdinal: '0', attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'work', scope: [] }, attempt: '0',
          logicalInvocationRecordId: recordId, execution: { kind: 'session', sessionId: 'stopped', localInputId: 'original-input' },
          input: { document: { text: 'Work', references: [], attachments: [] }, input: [], renderedText: 'Work' } },
      })) };
      const rows = [root, failed];
      const stored = { ...snapshot, checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId: 'account-1', runId },
        checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: root.index.id, nextSequence: '2', frontier: { nextBlockOrdinal: 0, paused: false } },
      })) };
      const recovered: string[] = [];
      // Only storage and the live observation are substituted; authority, recovery and sealing are the real owners.
      const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') return stored;
        if (operation.operation === 'invocations.get') return { invocation: { ...rows.find(row => row.index.id === operation.invocationId), parentRevision: 2 } };
        if (operation.operation === 'invocations.list') return { invocations: rows.map(row => row.index), parentRevision: 2, keyCensus: snapshot.keyCensus,
          progressEnvelopesByInvocationId: Object.fromEntries(rows.map(row => [row.index.id, row.contentEnvelope])) };
        if (operation.operation === 'run-revisions.read') return { revisionRecord: null };
        if (operation.operation === 'run-revisions.submit') {
          recovered.push((operation.revisionRecord as { contentEnvelope: string }).contentEnvelope);
          return { kind: 'accepted', revision: 1 };
        }
        if (operation.operation !== 'invocations.recover') throw new Error('unexpected_storage_operation');
        const [recovery] = operation.recoveries as { newInvocationId: string; contentEnvelope: string }[];
        recovered.push(recovery!.contentEnvelope);
        return { disposition: 'accepted', run: { ...snapshot.run, state: 'queued', revision: 3 },
          invocations: [{ ...index, id: recovery!.newInvocationId, attempt: '1', sequence: '2', lifecycle: 'pending' }] };
      } }), observeRecovery: async () => ({ activity: 'not_active', canReattach: false, canContinueConversation: false }) });
      const context: ActionExecutorContext = { surface: 'cli', authority: 'account_automation',
        callerPermissionMode: run.callerPermissionMode ?? 'yolo', serverId: 'home',
        runtimeAccountId: 'account-1', defaultSessionId: 'shared', actionCaller: { kind: 'session', sessionId: 'shared', starterDepth: 0, turnDepth: 0 },
        actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse(requestedBy(caller)),
        ...(run.externalActionCredential ? { externalActionCredential: run.externalActionCredential } : {}),
        ...(approvedBy ? { presentUserApproval: { decidingAccountId: approvedBy } as ActionExecutorContext['presentUserApproval'] } : {}),
        ...(run.byPerson ? { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } : {}) };
      const result = await owner.execute({ ...args, context } as Parameters<typeof owner.execute>[0])
        .then(value => ({ outcome: 'accepted', ...(run.definition && value && typeof value === 'object' && 'kind' in value ? { kind: value.kind } : {}),
          ...(value && typeof value === 'object' && 'editor' in value ? { editor: value.editor } : {}) }),
          (error: unknown) => ({ outcome: readActionErrorCodeV1(error) }));
      return { ...result, changed: recovered.map(envelope => envelope.includes('Other work')) };
    }
    const target = { runId, invocation: { recordId } };
    const retry = (input: object) => ({ actionId: 'workflow.run.invocations.retry', input: { ...target, expectedRevision: 2,
      causalInvocationIds: [recordId], conversation: 'fresh_agent', input } });
    const replaced = retry({ kind: 'replacement', value: text });
    const continued = { actionId: 'workflow.run.resume', input: { mode: 'recover', runId, expectedRevision: 2,
      invocations: [{ kind: 'continue', invocation: { recordId }, conversation: 'fresh_agent', input: text }] } };
    const refused = { outcome: 'permission_denied', changed: [] };

    it.each([['a retry', replaced], ['a resume', continued]])('takes it in %s only for the person the Run was started for', async (_name, args) => {
      const accepted = { outcome: 'accepted', changed: [true] };
      for (const startedBy of ['account-1', 'other-guest', null]) expect(await recover(startedBy, 'guest', args), String(startedBy)).toEqual(refused);
      expect(await recover('guest', 'guest', args)).toEqual(accepted);
      for (const startedBy of ['account-1', 'guest', null]) expect(await recover(startedBy, 'account-1', args), String(startedBy)).toEqual(accepted);
      expect(await recover('account-1', 'guest', args, 'account-1')).toEqual(accepted);
    });

    it('changes the next steps of a running Run only for the person it was started for', async () => {
      if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
      const { authoredDefinition } = acceptedSnapshotResult.snapshot;
      const args = { actionId: 'workflow.run.update', input: { runId, requestId: '44444444-4444-4444-8444-444444444444', expectedRevision: 0,
        definition: { ...authoredDefinition, blocks: authoredDefinition.blocks.map(block => block.kind === 'step' ? { ...block, document: text.document } : block) } } };
      const accepted = { outcome: 'accepted', changed: [true] };
      for (const caller of [null, 'guest']) expect(await recover('account-1', caller, args, undefined, 'running'), String(caller)).toEqual(refused);
      expect(await recover('account-1', 'account-1', args, undefined, 'running')).toEqual(accepted);
      expect(await recover('account-1', null, args, 'account-1', 'running')).toEqual(accepted);
    });

    describe('a Run its person started themselves', () => {
      const person = { authorization: { principal: { kind: 'host' } } };
      const original = retry({ kind: 'original' });
      const editor = { actionId: 'workflow.run.get', input: { runId, includeEditableSteps: true, includeUsage: false } };
      const steps = () => {
        if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
        const { authoredDefinition } = acceptedSnapshotResult.snapshot;
        return { actionId: 'workflow.run.update', input: { runId, requestId: '44444444-4444-4444-8444-444444444444', expectedRevision: 0,
          definition: { ...authoredDefinition, blocks: authoredDefinition.blocks.map(block => block.kind === 'step' ? { ...block, document: text.document } : block) } } };
      };
      const denied = { outcome: 'run_access_denied', changed: [] };

      it('is tried again and continued by the Agent of its Session in that person\u2019s turn', async () => {
        for (const startedBy of ['account-1', null]) {
          expect(await recover(startedBy, 'account-1', original, undefined, 'interrupted', person)).toEqual({ outcome: 'accepted', changed: [false] });
          expect(await recover(startedBy, 'account-1', continued, undefined, 'interrupted', person)).toEqual({ outcome: 'accepted', changed: [true] });
        }
      });

      const sourceAuthority = { mediatorPluginId: 'acme.chat', sourceRef: 'chat-1', sourceRevisionOrEpoch: '1', remoteApprovalMaxScope: 'request' };
      const key = { accountId: 'account-1', principalId: 'key', credentialId: 'key-1' };
      it.each([
        ['from another of their Sessions', 'account-1', 'account-1', { ...person, originSessionId: 'other' }],
        ['in another person\u2019s turn', 'account-1', 'guest', person],
        ['in a turn nobody is named for', 'account-1', null, person],
        ['another person started', 'guest', 'account-1', person],
        ['a connection started', 'account-1', 'account-1', { authorization: { principal: { kind: 'host' }, sourceAuthority } }],
        ['a token started', 'account-1', 'account-1', { authorization: { principal: { kind: 'api', ...key } } }],
        ['with more rights than its Session has', 'account-1', 'account-1', { ...person, callerPermissionMode: 'read-only' as const }],
        ['when the caller holds a token instead of the Session', 'account-1', 'account-1', { ...person, externalActionCredential: key as never }],
      ] as const)('stays refused to an Agent: %s', async (_name, startedBy, caller, run) => {
        expect((await recover(startedBy, caller, steps(), undefined, 'running', run)).changed).toEqual([]);
        const editorResult = await recover(startedBy, caller, editor, undefined, 'running', run);
        if (editorResult.outcome === 'accepted') {
          expect(editorResult).toMatchObject({ editor: { kind: 'unavailable', reason: 'run_access_denied' } });
        } else {
          expect(editorResult).toEqual(denied);
        }
        expect(await recover(startedBy, caller, original, undefined, 'interrupted', run)).toEqual(denied);
      });

      it('lets the Agent in that person’s turn read and edit the next steps', async () => {
        expect(await recover('account-1', 'account-1', steps(), undefined, 'running', person))
          .toEqual({ outcome: 'accepted', changed: [true] });
        expect(await recover('account-1', 'account-1', editor, undefined, 'running', person))
          .toMatchObject({ outcome: 'accepted', editor: { kind: 'available' } });
      });

      it('leaves the person’s steps, their order and their stops as they are', async () => {
        if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
        const { authoredDefinition } = acceptedSnapshotResult.snapshot;
        const first = authoredDefinition.blocks[0]!;
        const wait = { kind: 'wait', id: 'ok-to-deploy', document: text.document } as const;
        const deploy = { kind: 'code', id: 'deploy', code: 'return 1;' } as const;
        const definition = (blocks: readonly unknown[]) => WorkflowDefinitionV1Schema.parse({ ...authoredDefinition, blocks });
        const update = (blocks: readonly unknown[]) => ({ actionId: 'workflow.run.update', input: { runId,
          requestId: '44444444-4444-4444-8444-444444444444', expectedRevision: 0, definition: definition(blocks) } });
        const run = { ...person, definition: definition([first, wait, deploy]) };
        for (const blocks of [[first, deploy], [first, deploy, wait], [wait, first, deploy], [first, wait]]) {
          expect(await recover('account-1', 'account-1', update(blocks), undefined, 'running', run)).toEqual(denied);
          expect(await recover('account-1', 'account-1', update(blocks), undefined, 'running', { ...run, byPerson: true }))
            .toEqual({ outcome: 'accepted', kind: 'accepted', changed: [false] });
        }
        expect(await recover('account-1', 'account-1', update([first, { ...deploy, id: 'added' }, wait, deploy]), undefined, 'running', run))
          .toEqual({ outcome: 'accepted', kind: 'accepted', changed: [false] });
        // A Run the Agent started: once the person approved its steps, they stay together there too.
        const approvedOperation = { parent: { actionId: 'workflow.run.start', input: {} }, approvedBy: { accountId: 'account-1' }, steps: [] };
        for (const [approved, outcome] of [[{ approvedOperation }, 'run_access_denied'], [{}, 'accepted']] as const) {
          expect(await recover('account-1', 'account-1', update([first, deploy]), undefined, 'running',
            { definition: run.definition, ...approved })).toMatchObject({ outcome });
        }
      });

      it('still leaves the answer a step waits for to the person', async () => {
        const step = { ...target, expectedContentRevision: '0' };
        expect(await recover('account-1', 'account-1', { actionId: 'workflow.run.invocations.complete_review',
          input: { ...step, mode: 'use_result' } }, undefined, 'interrupted', person)).toEqual(denied);
      });
    });

    it('lets another person retry with the original text', async () => {
      expect(await recover('account-1', 'guest', retry({ kind: 'original' }))).toEqual({ outcome: 'accepted', changed: [false] });
    });

    it('takes no result or note of another person for a step either', async () => {
      const step = { ...target, expectedContentRevision: '0' };
      for (const args of [{ actionId: 'workflow.run.invocations.publish_draft', input: { ...step, value: 'Other result' } },
        { actionId: 'workflow.run.invocations.complete_review', input: { ...step, mode: 'use_result', value: 'Other result' } },
        // Confirming a waiting step or a held draft without words lets the next steps run too.
        { actionId: 'workflow.run.invocations.complete_review', input: { ...step, mode: 'use_result' } },
        { actionId: 'workflow.run.invocations.complete_review', input: { ...step, mode: 'use_result', note: 'Other note' } }]) {
        expect(await recover('account-1', 'guest', args)).toEqual(refused);
        expect((await recover('guest', 'guest', args)).outcome).not.toBe('permission_denied');
      }
    });
  });

  it('rejects retired repo_file start requests and accepted sources in favor of digest-reviewed repo sources', () => {
    expect(WorkflowRunStartRequestV1Schema.safeParse({
      runId, source: { kind: 'repo_file', path: 'workflow.json' },
    }).success).toBe(false);
    expect(WorkflowAcceptedDirectSourceV1Schema.safeParse({
      kind: 'repo_file', path: 'workflow.json', commit: 'a'.repeat(40),
    }).success).toBe(false);
  });

  it('records the real checkout when no repository suite tests were selected', async () => {
    const checkoutRootPath = '/repo';
    const directory = '/repo/subfolder';
    const workflow = 'repo:.happier/workflows/check.yaml';
    const prepareWorkspace = vi.fn();
    const captureTrust = vi.fn();
    let envelope: string | undefined;
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation !== 'admit') throw Object.assign(new Error('missing'), { code: 'run_not_found' });
      envelope = String(operation.acceptedEnvelope);
      return { ...runSnapshot(), kind: 'created' };
    } }), prepareWorkspace, resolveMaterializationContext: async () => ({ effects: {} }),
      admitProjectWorkspace: async () => ({ ok: true, checkoutRootPath, prepareWorkspace,
      openRepository: async () => ({ captureTrust, get: async () => ({ workflow, path: '.happier/workflows/check.yaml',
        digest: 'a'.repeat(64), consent: 'review_required', yaml: 'check',
        document: { kind: 'happier.workflow', version: 1, definition: { version: 1, purpose: 'suite',
          inputs: [], defaults: definition.defaults, blocks: [{ kind: 'workflow', id: 'check', workflowRef: 'repo:.happier/workflows/test.yaml', input: {} }] } },
      }) }),
    }) });
    const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory } } };
    const input = WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'repo', workflow }, testSelection: { kind: 'exact', tests: [] } });
    await expect(owner.execute({ actionId: 'workflow.run.start', input, context })).resolves.toMatchObject({ admission: 'created' });
    expect(prepareWorkspace).not.toHaveBeenCalled();
    expect(captureTrust).not.toHaveBeenCalled();
    expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(envelope!) })).toMatchObject({ kind: 'available',
      content: { workspaceTarget: { project: { directory, checkoutRootPath } } },
    });
  });

  it.each([false, true])('starts a trusted repository workflow document and rejoins its frozen source without rereading the file (Discussion=%s)', async fromDiscussion => {
    const stored = new Map<string, ReturnType<typeof runSnapshot>>();
    let fileReads = 0;
    let fileAvailable = true;
    const workflow = 'repo:.happier/workflows/check.yaml';
    const digest = 'a'.repeat(64);
    const discussion = { serverId: 'home', discussionId: 'discussion' };
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') {
          const snapshot = stored.get(String(operation.runId));
          if (!snapshot) throw Object.assign(new Error('missing'), { code: 'run_not_found' });
          return snapshot;
        }
        if (operation.operation === 'invocations.list') return { invocations: [] };
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        const base = runSnapshot();
        const snapshot = { ...base, run: { ...base.run, id: String(operation.runId) },
          keyCensus: { ...base.keyCensus, runId: String(operation.runId) }, acceptedEnvelope: String(operation.acceptedEnvelope) };
        stored.set(snapshot.run.id, snapshot);
        return { run: snapshot.run, kind: 'created' };
      } }),
      // Repository bytes and Run storage are external host/persistence boundaries.
      admitProjectWorkspace: async ({ projectTarget, signal }) => {
        expect(projectTarget).toEqual({ machineId: 'machine-a', directory: '/repo' });
        expect(signal).toBe(controller.signal);
        return {
          ok: true as const,
          prepareWorkspace: async () => ({ ok: true as const, workspaceTarget: {
            project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
          openRepository: async () => ({
            get: async (requestedWorkflow: string) => {
              fileReads += 1;
              if (!fileAvailable) throw Object.assign(new Error('file_deleted'), { code: 'source_unavailable' });
              expect(requestedWorkflow).toBe(workflow);
              return {
                workflow, path: '.happier/workflows/check.yaml', digest, consent: 'trusted' as const, yaml: 'check',
                document: { kind: 'happier.workflow' as const, version: 1 as const,
                  definition: { version: 1 as const, inputs: [], defaults: definition.defaults,
                    blocks: [{ kind: 'wait' as const, id: 'from-repo', document: { text: 'from repository', references: [], attachments: [] } }] } },
              };
            },
          }),
        };
      },
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      resolveDiscussionOrigin: async () => ({ discussion, messageId: 'question', throughSeq: 1 }),
    });
    const controller = new AbortController();
    const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', callerPermissionMode: 'default', signal: controller.signal, serverId: 'home',
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } };
    const input = WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'repo', workflow },
      ...(fromDiscussion ? { origin: { kind: 'discussion', discussion, addressingMessageId: 'question' } } : {}) });
    await expect(owner.execute({ actionId: 'workflow.run.start', input, context })).resolves.toMatchObject({ admission: 'created' });
    const detail = WorkflowRunGetResultV1Schema.parse(await owner.execute({ actionId: 'workflow.run.get', input: { runId }, context }));
    expect(detail.acceptedContext.source).toEqual({ kind: 'repo', workflow, digest });
    expect(detail.definition.blocks[0]).toMatchObject({ document: { text: 'from repository' } });
    expect(readWorkflowRunDisplayMetadataV1(detail.acceptedContext, () => detail.definition)?.title).toBe('check.yaml');
    expect(readWorkflowRunSourceSavedByV1(detail.acceptedContext)).toBeNull();
    fileAvailable = false;
    await expect(owner.execute({ actionId: 'workflow.run.start', input, context })).resolves.toMatchObject({ admission: 'existing' });
    const replayId = '22222222-2222-4222-8222-222222222222';
    await expect(owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({
      runId: replayId, source: { kind: 'inline', definition: detail.authoredDefinition, replay: { runId } },
    }), context })).resolves.toMatchObject({ admission: 'created', run: { id: replayId } });
    const replay = WorkflowRunGetResultV1Schema.parse(await owner.execute({ actionId: 'workflow.run.get', input: { runId: replayId }, context }));
    expect(replay.acceptedContext.source).toEqual(detail.acceptedContext.source);
    expect(fileReads).toBe(1);
    if (fromDiscussion) {
      const otherRunId = '33333333-3333-4333-8333-333333333333';
      const otherDefinition = { ...detail.authoredDefinition, blocks: [{ kind: 'wait' as const, id: 'other-answer',
        document: { text: 'Other work', references: [], attachments: [] } }] };
      await expect(owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({
        runId: otherRunId, source: { kind: 'inline', definition: otherDefinition },
        origin: { kind: 'discussion', discussion, addressingMessageId: 'question' },
      }), context })).resolves.toMatchObject({ admission: 'created' });
      const answer = (id: string, seq: number, producerRunId: string) => DiscussionOpenedMessageV1Schema.parse({
        id, seq, discussionId: discussion.discussionId, localId: null, authorAccountId: null, accountActor: null,
        producerV1: { v: 1, kind: 'workflow', runId: producerRunId,
          invocationRecordId: 'invocation', invocationAttempt: '0', execution: { kind: 'action', actionId: 'plugin:external/check' }, outcome: 'answer' },
        content: { v: 1, parts: [{ t: 'text', text: 'Workflow result' }] }, mentionedAccountIds: [], createdAt: seq,
        messageRef: { kind: 'discussion', discussion, messageId: id } });
      const omitted = answer('omitted-answer', 2, otherRunId);
      const kept = answer('repository-answer', 3, runId);
      const other = answer('other-answer', 4, otherRunId);
      const messages = [omitted, kept, other];
      const choices = [{ messageId: omitted.id, role: 'exclude' as const }];
      const capture = async (messageIds: WorkflowDefinitionCaptureRequestV1['messageIds']) =>
        WorkflowDefinitionCaptureResultV1Schema.parse(await captureWorkflowDefinitionV1({ discussion, messageIds, choices }, context, {
          discussionAction: async ({ input }) => {
            const { messageId } = DiscussionReadInputV1Schema.parse(input);
            return { v: 1, serverId: 'home', discussionId: discussion.discussionId,
              messages: messages.filter(message => message.id === messageId), hasMoreOlder: false, messageSeq: other.seq, incomplete: false };
          },
          workflowAction: async ({ input, context }) => owner.execute({ actionId: 'workflow.run.get',
            input: WorkflowRunGetRequestV1Schema.parse(input), context }),
        }));
      const captured = await capture([omitted.id, kept.id]);
      expect.soft(captured).toMatchObject({ status: 'ready', definition: detail.authoredDefinition,
        provenance: { workflow: { runId, source: { kind: 'repo', ref: workflow } } } });
      expect.soft(captured.provenance.messages.map(message => message.source)).toEqual([omitted.messageRef, kept.messageRef]);
      const excluded = await capture([omitted.id]);
      expect.soft(excluded).toMatchObject({ status: 'needs_review', definition: null,
        unresolved: [{ messageId: omitted.id, reason: 'no_steps' }] });
      expect.soft(excluded.provenance.workflow).toBeUndefined();
      const ambiguous = await capture([omitted.id, kept.id, other.id]);
      expect.soft(ambiguous).toMatchObject({ status: 'needs_review', definition: null,
        unresolved: [{ messageId: kept.id, reason: 'ambiguous_workflow' }] });
    }
  });

  it.each([false, true])('defers existing Run recipient-key writes until admitted continuation (cancel=%s)', async cancel => {
    const snapshot = runSnapshot();
    const { encryption, census } = await currentE2eeRunAccountFixture();
    const key = await prepareWorkflowRunDataKeyV1({ accountId: census.ownerAccountId, encryption, census, randomBytes });
    const peer = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
      homeId: runFixtureHomeId, accountId: 'peer', recoverySecret: randomBytes(32), randomBytes,
    });
    snapshot.keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({ ...census, visibleTeamId: 'team-a',
      dataEncryptionKey: key.recipientKeyEnvelopes[0]!.encryptedDataKey,
      callerDataEncryptionKey: key.recipientKeyEnvelopes[0]!.encryptedDataKey,
      recipients: [{ recipientAccountId: 'peer', contentKey: { status: 'unavailable', reason: 'encryption_setup_required' },
        signedXWingRecipient: peer, recipientEd25519Pk: peer.binding.ed25519Pk,
        contentPublicKeyFingerprint: projectVerifiedOtherResourceRecipientV1(peer.binding).bindingFingerprint,
        encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }],
    });
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    snapshot.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      ...key.runCrypto, randomBytes, binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: { ...acceptedSnapshotResult.snapshot, visibleTeamId: 'team-a' },
    }));
    const writes: string[] = [];
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') return snapshot;
      if (operation.operation === 'run-key.census') return snapshot.keyCensus;
      if (operation.operation === 'run-key.commit') { writes.push(operation.operation);
        return { appliedRecipientAccountIds: ['peer'], skippedRecipientAccountIds: [] }; }
      throw new Error(`unexpected_storage_operation:${operation.operation}`);
    } }), resolveEncryption: async () => encryption, resolveSubjectServerId: async () => runFixtureHomeId, randomBytes });
    const controller = new AbortController();
    const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', defaultSessionId: 'origin-1',
      signal: controller.signal, externalActionTarget: { kind: 'machine', machineId: 'machine-a',
        project: { machineId: 'machine-a', directory: '/repo' } } };
    const input = WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'saved', definitionId: 'def-1',
      revision: { headerVersion: 1, bodyVersion: 1 } } });
    const prepared = await owner.prepareStartApproval({ actionId: 'workflow.run.start', input, context }, {});
    expect(writes).toEqual([]);
    if (cancel) controller.abort();
    const execution = prepared.executeAdmittedAction!({ actionId: 'workflow.run.start', input, context,
      execute: async () => { throw new Error('prepared_rejoin_must_not_restart'); } });
    if (cancel) { await expect(execution).rejects.toMatchObject({ name: 'AbortError' }); expect(writes).toEqual([]); }
    else { await expect(execution).resolves.toMatchObject({ ok: true, result: { admission: 'existing' } });
      expect(writes).toEqual(['run-key.commit']); }
  });

  it.each([true, false])("refreshes a member's own Run copy only to the key this device holds (named by the Home=%s)", async held => {
    const snapshot = runSnapshot(), recoverySecret = randomBytes(32);
    const { census } = await currentE2eeRunAccountFixture();
    const encryption = runFixtureEncryption({ type: 'legacy', secret: recoverySecret, contentRoot: deriveAccountContentRootV2(recoverySecret) });
    const enroll = (secret: Uint8Array) => createFirstAccountPqEnrollmentFromRecoverySecretV1({ homeId: runFixtureHomeId, accountId: 'member',
      recoverySecret: secret, randomBytes });
    const own = await enroll(recoverySecret), named = held ? own : await enroll(randomBytes(32));
    const runDataKey = randomBytes(32);
    const copy = await sealAccountRecipientDataKey({ purpose: 'workflow-run', dataKey: runDataKey, randomBytes,
      recipient: { kind: 'other', recipient: projectVerifiedOtherResourceRecipientV1(own.binding) } });
    snapshot.keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({ ...census, access: 'view', visibleTeamId: 'team-a',
      dataEncryptionKey: retainedRunKeyFixture(encryption).encryptedDataKey, callerDataEncryptionKey: copy.encryptedDataKey,
      recipients: [{ recipientAccountId: 'member', contentKey: { status: 'unavailable', reason: 'encryption_setup_required' },
        signedXWingRecipient: named, recipientEd25519Pk: named.binding.ed25519Pk,
        contentPublicKeyFingerprint: projectVerifiedOtherResourceRecipientV1(named.binding).bindingFingerprint,
        encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }],
    });
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    snapshot.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'e2ee', runDataKey, randomBytes, binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: { ...acceptedSnapshotResult.snapshot, visibleTeamId: 'team-a' },
    }));
    const sent: string[] = [];
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') return snapshot;
      if (operation.operation === 'invocations.list') return { invocations: [] };
      if (operation.operation === 'run-key.commit') {
        sent.push(...operation.recipientKeyEnvelopes.map(envelope => envelope.recipientAccountId));
        return { appliedRecipientAccountIds: ['member'], skippedRecipientAccountIds: [] };
      }
      throw new Error(`unexpected_storage_operation:${operation.operation}`);
    } }), resolveAccountId: async () => 'member', resolveEncryption: async () => encryption,
      resolveSubjectServerId: async () => runFixtureHomeId, randomBytes });
    const read = owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: {} });
    if (held) await expect(read).resolves.toMatchObject({ run: { id: runId } });
    else await expect(read).rejects.toMatchObject({ code: 'recipient_key_unavailable' });
    expect(sent).toEqual(held ? ['member'] : []);
  });

  it('reads and cancels a retained combined Publish Run without executing its retired parent', async () => {
    const snapshot = runSnapshot();
    if (!acceptedSnapshotResult.ok) throw new Error('accepted_snapshot_fixture_required');
    // Historical parent shape from publishProject.testkit.ts (2026-11-06),
    // retained as opaque approval data rather than parsed against the live registry.
    const parent = { actionId: 'deployments.publish', input: { serverId: 'home', requestKey: 'publish-reviewed',
      hostMachineId: 'machine-a', project: { kind: 'existing', projectSourceId: 'source', sourceRevision: 1 },
      definition: { kind: 'stored', contentRevision: 1, composeDigest: 'sha256:' + 'a'.repeat(64) },
      destination: { kind: 'ownServer', machines: [{ machineId: 'machine-a', installationId: 'installed' }],
        controllerMachineId: 'machine-a', buildMachineId: 'machine-a' },
      environment: { kind: 'existing', environmentId: 'environment', expectedRevision: 1 },
      preparedChildren: { deploy: { serverId: 'home', environmentId: 'environment', expectedRevision: 1,
        targetLinkId: 'target', expectedTargetLinkRevision: 1, requestKey: 'deploy-reviewed',
        contentArtifactId: 'candidate', contentHeaderVersion: 1, contentBodyVersion: 1 } } } };
    snapshot.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: { ...acceptedSnapshotResult.snapshot,
        approvedOperation: { parent, approvedBy: { accountId: 'account-1' }, steps: [] } },
    }));
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') return snapshot;
      if (operation.operation === 'invocations.list') return { invocations: [] };
      if (operation.operation === 'cancel') return { run: { ...snapshot.run, state: 'cancelled' }, intent: 'cancel_requested' };
      throw new Error(`unexpected_legacy_run_effect:${operation.operation}`);
    } }));
    const detail = WorkflowRunGetResultV1Schema.parse(await owner.execute({
      actionId: 'workflow.run.get', input: { runId }, context: {} }));
    expect(detail.run).toMatchObject({ id: runId, state: 'queued' });
    expect(detail.definition).toEqual(acceptedSnapshotResult.snapshot.definition);
    await expect(owner.execute({ actionId: 'workflow.run.cancel', input: { runId, expectedRevision: 0 }, context: {} }))
      .resolves.toMatchObject({ run: { state: 'cancelled' }, intent: 'cancel_requested' });
  });

  it.each(['accepted', 'refused', 'unconfirmed'] as const)('retains direct Run requester custody before admission and handles %s admission', async outcome => {
    // Custody and Run storage are persistent host/network boundaries; admission stays real.
    const retained = new Set<string>();
    const snapshot = runSnapshot();
    const deps = ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') throw Object.assign(new Error('missing'), { code: 'run_not_found' });
      if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
      expect(retained.has(runId)).toBe(true);
      if (outcome === 'refused') throw Object.assign(new Error('denied'), { response: { status: 403 } });
      if (outcome === 'unconfirmed') throw new Error('connection_lost');
      return { run: snapshot.run, kind: 'created' };
    } });
    const owner = createWorkflowAccountRunActionOwner({ ...deps,
      workflowRequesterCustody: {
        retain: async ({ scopeId, machineId }) => { expect(machineId).toBe('machine-a'); retained.add(scopeId); },
        retire: async ({ scopeId }) => { retained.delete(scopeId); },
      },
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
    });
    const start = owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({
      runId, source: { kind: 'inline', definition },
    }), context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } },
    } });
    if (outcome === 'accepted') await expect(start).resolves.toMatchObject({ run: { id: runId } });
    else if (outcome === 'refused') await expect(start).rejects.toMatchObject({ code: 'run_access_denied' });
    else await expect(start).rejects.toBeDefined();
    expect(retained.has(runId)).toBe(outcome !== 'refused');
  });

  it.each((['running', 'succeeded'] as const).flatMap(state => [false, true].map(replay => ({ state, replay }))))(
    'settles requester custody when a competing admission already reached $state (replay: $replay)', async ({ state, replay }) => {
    const retained = new Set<string>();
    const requestedRunId = replay ? '22222222-2222-4222-8222-222222222222' : runId;
    let committed: ReturnType<typeof runSnapshot> | undefined;
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') {
        if (replay && operation.runId === runId) return runSnapshot();
        if (committed) return committed;
        throw Object.assign(new Error('missing'), { code: 'run_not_found' });
      }
      if (operation.operation === 'run-key.commit') return { kind: 'unchanged' };
      if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
      expect(retained.has(requestedRunId)).toBe(true);
      committed = { ...runSnapshot(), acceptedEnvelope: String(operation.acceptedEnvelope),
        keyCensus: { ...runSnapshot().keyCensus, runId: requestedRunId },
        run: { ...runSnapshot().run, id: requestedRunId, state, workflowCustodyState: 'settled',
          finishedAt: state === 'succeeded' ? '2026-01-01T00:01:00.000Z' : null } };
      throw Object.assign(new Error('competing_admission'), { code: 'currentness_conflict', status: 409 });
    } }), workflowRequesterCustody: {
      retain: async ({ scopeId }) => { retained.add(scopeId); },
      retire: async ({ scopeId }) => { retained.delete(scopeId); },
    }, resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async () => ({ ok: true, workspaceTarget: {
      project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
    });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({
      runId: requestedRunId, source: { kind: 'inline', definition, ...(replay ? { replay: { runId } } : {}) },
    }), context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } },
    } })).resolves.toMatchObject({ admission: 'existing', run: { state } });
    expect(retained.has(requestedRunId)).toBe(state === 'running');
  });

  it.each(['owner', 'action', 'action-retired-field', 'action-e2ee-retired-field', 'action-decision-replacement', 'approve-interrupted', 'stop-before-approval', 'code-runtime-probe'] as const)(
    'retries without changing stored original input through %s', async entry => {
      const probeRefused = entry === 'code-runtime-probe';
      const stopped = entry === 'stop-before-approval';
      const usesApproval = stopped || entry === 'approve-interrupted';
      const decision = entry === 'action-decision-replacement';
      const expectedRevision = usesApproval ? 6 : 2;
      const base = runSnapshot();
      base.run = { ...base.run, state: stopped ? 'running' : 'interrupted', revision: stopped ? 5 : expectedRevision };
      const { encryption, census: accountCensus } = await currentRunAccountFixture(entry === 'action-e2ee-retired-field' ? 'e2ee' : 'plain');
      const prepared = await prepareWorkflowRunDataKeyV1({ accountId: 'account-1', encryption, census: accountCensus, randomBytes });
      const crypto = { ...prepared.runCrypto, randomBytes };
      if (decision) {
        const acceptedDecision = await materializeWorkflowAcceptedSnapshotV1({
          definition: { ...definition, blocks: definition.blocks.map(block => block.kind === 'step'
            ? { ...block, id: 'work', decisionMode: { kind: 'yesno' } } : block) },
          context: {
            source: { kind: 'inline' }, inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct', originSessionId: 'origin-1' }, authorization: { principal: { kind: 'host' } },
          },
          admission: { kind: 'user' },
          effects: { resolveTargetAvailability: async () => true },
        });
        if (!acceptedDecision.ok) throw new Error(JSON.stringify(acceptedDecision.error));
        expect(acceptedDecision.snapshot.definition.blocks[0]).toMatchObject({
          kind: 'step', id: 'work', decisionMode: { kind: 'yesno' },
        });
        base.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
          ...crypto, binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
          acceptedSnapshot: acceptedDecision.snapshot,
        }));
      }
      if (prepared.runCrypto.mode === 'e2ee') {
        if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
        base.keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({ ...base.keyCensus,
          encryptionMode: 'e2ee', ownerAccountCurrentness: encryption.witness,
          dataEncryptionKey: prepared.recipientKeyEnvelopes[0]!.encryptedDataKey,
          callerDataEncryptionKey: prepared.recipientKeyEnvelopes[0]!.encryptedDataKey });
        base.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
          ...crypto, binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
          acceptedSnapshot: acceptedSnapshotResult.snapshot,
        }));
      }
      if (probeRefused) {
        const accepted = await materializeWorkflowAcceptedSnapshotV1({
          definition: { ...definition, blocks: [{ kind: 'code', id: 'work', input: [], code: 'return {};' }] },
          context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
          admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true },
        });
        if (!accepted.ok) throw new Error('Code snapshot was not admitted');
        base.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
          ...crypto, binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
          acceptedSnapshot: accepted.snapshot,
        }));
      }
      const root = storedRootInvocation(base);
      root.contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        ...crypto, binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
          recordId: root.index.id, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' }, progress: root.progress,
      }));
      const snapshot = { ...base, checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
        ...crypto, binding: { v: 1, purpose: 'checkpoint', accountId: 'account-1', runId },
        checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: root.index.id, nextSequence: '2',
          frontier: { nextBlockOrdinal: 0, paused: false } },
      })) };
      const recordId = '33333333-3333-4333-8333-333333333333';
      const index = WorkflowRunInvocationIndexV1Schema.parse({ id: recordId, runId, sequence: '1',
        parentRecordId: root.index.id, memberOrdinal: '0', attempt: '0', contentRevision: '0', lifecycle: 'failed',
        createdAt: base.run.createdAt, updatedAt: base.run.updatedAt });
      const original = { document: { text: 'Authored work', references: [], attachments: [] },
        input: [{ body: 'Admitted origin' }], renderedText: 'Frozen admitted input' };
      const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
        invocationPath: { blockId: 'work', scope: [] }, attempt: '0', logicalInvocationRecordId: recordId,
        ...(probeRefused ? { blockKind: 'code', reason: { code: 'provider_unavailable', failureCause: {
          phase: 'workflow.code.runtime_probe', errorClass: 'Error', errorCode: 'provider_unavailable', httpStatus: null,
        } } } : { blockKind: 'step', execution: { kind: 'session', sessionId: 'stopped-session', localInputId: 'original-input' },
          input: { ...original, ...(entry.includes('retired-field') ? { retiredProjection: true } : {}) } }) });
      const rows = new Map([[root.index.id, { index: root.index, contentEnvelope: root.contentEnvelope }],
        [recordId, { index, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
          ...crypto, binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
            recordId, sequence: '1', parentRecordId: root.index.id, memberOrdinal: '0', attempt: '0' }, progress,
        })) }]]);
      let approvalStateReads = 0;
      const owner = createWorkflowAccountRunActionOwner({
        ...ownerDeps({ execute: async operation => {
          if (operation.operation === 'get') {
            if (operation.projection === 'revision') {
              approvalStateReads++;
              return { run: { state: snapshot.run.state, revision: snapshot.run.revision } };
            }
            return snapshot;
          }
          if (operation.operation === 'cancel' && stopped) {
            snapshot.run = { ...snapshot.run, state: 'cancelled', revision: 6, workflowCustodyState: 'settled' };
            rows.set(root.index.id, { ...rows.get(root.index.id)!, index: { ...root.index, lifecycle: 'cancelled' } });
            return { run: snapshot.run, intent: 'cancel_requested' };
          }
          if (operation.operation === 'invocations.list') return {
            invocations: [...rows.values()].map(row => row.index),
            parentRevision: snapshot.run.revision,
            keyCensus: snapshot.keyCensus,
            progressEnvelopesByInvocationId: Object.fromEntries([...rows].map(([id, row]) => [id, row.contentEnvelope])),
          };
          if (operation.operation === 'invocations.get') {
            return { invocation: { ...rows.get(String(operation.invocationId)), parentRevision: snapshot.run.revision } };
          }
          if (operation.operation !== 'invocations.recover') throw new Error('unexpected_storage_operation');
          // Only the persistent storage transport is substituted. Opening,
          // causal recovery, normalization and sealing use production owners.
          expect(operation.recoveries).toHaveLength(1);
          const recovery = (operation.recoveries as { invocationId: string; newInvocationId: string; contentEnvelope: string }[])[0]!;
          expect(recovery.invocationId).toBe(recordId);
          const replacement = { ...index, id: recovery.newInvocationId, attempt: '1', sequence: '2', lifecycle: 'pending' as const };
          rows.set(recordId, { ...rows.get(recordId)!, index: { ...index, lifecycle: 'superseded' } });
          rows.set(replacement.id, { index: replacement, contentEnvelope: recovery.contentEnvelope });
          snapshot.run = { ...snapshot.run, state: 'queued', revision: expectedRevision + 1 };
          return { disposition: 'accepted', run: snapshot.run, invocations: [replacement] };
        } }),
        resolveEncryption: async () => encryption,
        randomBytes,
        ...(probeRefused ? {} : { observeRecovery: async () => ({ activity: 'not_active' as const, canReattach: false, canContinueConversation: false }) }),
      });
      const input = { runId, invocation: { recordId }, expectedRevision, causalInvocationIds: [recordId],
        conversation: 'fresh_agent' as const, input: { kind: 'original' as const } };
      const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo', actionRequestId: 'retry-original' } as const;
      const accepted = { disposition: 'accepted', run: { state: 'queued', revision: expectedRevision + 1 }, invocation: { attempt: '1', lifecycle: 'pending' } };
      if (entry === 'owner') {
        await expect(owner.execute({ actionId: 'workflow.run.invocations.retry', input, context })).resolves.toMatchObject(accepted);
      } else {
        const unexpected = (): never => { throw new Error('retry_must_not_access_definitions'); };
        const definitions = createWorkflowDefinitionActions({ encodeListCursor: unexpected, assertDefinitionWriteAllowed: unexpected,
          artifactStore: { read: unexpected, list: unexpected, create: unexpected, update: unexpected, delete: unexpected } });
        const workflowAction = createWorkflowActionExecutor({ definitions, runs: owner, isWorkflowFeatureEnabled: () => true });
        if (probeRefused) {
          await expect(createActionExecutor({ workflowAction }).execute('workflow.run.invocations.get', { runId, invocationId: recordId }, context))
            .resolves.toMatchObject({ ok: true, result: { invocation: {
              recoveryAvailability: { retry: { kind: 'available', causalInvocationIds: [recordId] } },
            } } });
        }
        if (usesApproval) {
          const cliContext = { ...context, surface: 'cli' as const, callerPermissionMode: 'default' as const,
            serverId: 'home', serverIdentityId: 'home-identity', actionCaller: { kind: 'host' as const },
            runtimeAccountId: 'account-1', actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
              'workflow.run.invocations.retry': { approvalRequiredSurfaces: ['cli'] },
            } }) };
          const artifactId = 'retry-approval';
          let approval: ApprovalRequest | null = null;
          const actions = createActionExecutor({ workflowAction,
            approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { artifactId }; },
            approvalsGet: async () => approval,
            approvalsUpdate: async ({ request, expectedStatus }) => {
              if (!approval) throw new Error('missing_approval');
              const next = ApprovalRequestV2Schema.parse(request);
              const transition = decideApprovalRequestTransition(approval, next, { expectedStatus });
              if (!transition.ok) return transition;
              approval = next;
              return { ok: true };
            },
            isApprovalExecutionOriginCurrent: async () => true,
          });
          if (stopped) {
            await expect(actions.execute('workflow.run.cancel', { runId, expectedRevision: 0 }, cliContext))
              .resolves.toMatchObject({ ok: true });
            expect(snapshot.run).toMatchObject({ state: 'cancelled', revision: 6, workflowCustodyState: 'settled' });
          }
          const retry = await actions.execute('workflow.run.invocations.retry', input, cliContext);
          if (stopped) {
            // On regression, exercise the erroneous approval so RED captures
            // the failure at the original approval decision boundary.
            const decision = approval && await actions.execute('approval.request.decide', { artifactId, decision: 'approve' }, cliContext);
            expect(retry, JSON.stringify({ retry, decision })).toMatchObject({ ok: false, errorCode: 'ineligible_state' });
            expect(approval).toBeNull();
            expect(rows.get(recordId)?.index.lifecycle).toBe('failed');
            expect(snapshot.run.revision).toBe(6);
            expect(approvalStateReads).toBe(1);
            return;
          }
          expect(retry).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId } });
          await expect(actions.execute('approval.request.decide', { artifactId, decision: 'approve' }, cliContext))
            .resolves.toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true, result: accepted } } });
          expect(approvalStateReads).toBe(1);
        } else {
          const actions = createActionExecutor({ workflowAction });
          if (decision) {
            const raw = { ...original, document: { ...original.document, text: 'Is {{inputs.status}} ready?' } };
            await expect(actions.execute('workflow.run.invocations.retry', { ...input, input: { kind: 'replacement', value: raw } }, context))
              .resolves.toMatchObject({ ok: false, errorCode: 'invalid_input' });
            expect(rows.get(recordId)?.index.lifecycle).toBe('failed');
            expect(snapshot.run.revision).toBe(expectedRevision);
          }
          await expect(actions.execute('workflow.run.invocations.retry', decision
            ? { ...input, input: { kind: 'replacement', value: original } } : input, context))
            .resolves.toMatchObject({ ok: true, result: accepted });
        }
      }
      const replacement = [...rows.values()].find(row => row.index.attempt === '1')!;
      const envelope = parseWorkflowStoredContentEnvelopeV1(replacement.contentEnvelope)!;
      const opened = openWorkflowProgressStoredEnvelopeV1({ ...crypto, envelope,
        binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId: replacement.index.id,
          sequence: '2', parentRecordId: root.index.id, memberOrdinal: '0', attempt: '1' } });
      expect(opened).toMatchObject({ kind: 'available', content: { attempt: '1', previousAttemptRecordId: recordId } });
      if (opened.kind !== 'available') throw new Error('replacement_not_readable');
      if (probeRefused) {
        expect(opened.content).toMatchObject({ blockKind: 'code' });
        expect(opened.content).not.toHaveProperty('reason');
      } else {
        expect(opened.content.input).toEqual(original);
        expect(opened.content.recovery).toMatchObject({ conversation: 'fresh_agent', input: { kind: 'replacement', value: original } });
      }
      expect(opened.content.execution).toBeUndefined();
      expect(rows.size).toBe(3);
      expect(rows.get(recordId)?.index.lifecycle).toBe('superseded');
    });

  it.each(['receiver', 'root', 'no child', 'wrong action', 'wrong role', 'wrong receiver', 'wrong installation',
    'wrong Environment', 'missing Environment', 'wrong input', 'third Machine', 'other Project', 'different Run'] as const)(
    'binds combined Backup Setup placement and observation to the admitted receiver (%s)', async scenario => {
      const receiver = { machineId: 'receiver', installationId: 'receiver-installation', orchestrationDirectory: '/receiver-home' };
      const sourceMachine = scenario === 'root' ? receiver.machineId : 'source';
      const backupAction = 'deployments.backups.configure';
      const backupInput = { serverId: 'home', environmentId: 'production', expectedRevision: 1, intent: 'test',
        destinationSetup: { kind: 'anotherMachine', machineId: receiver.machineId, expectedInstallationId: receiver.installationId,
          receiverInputs: {}, senderIdentity: { publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h',
            sshPrivateKey: { kind: 'secret', ref: 'happier:shared-secret:v1:sender-key', resourceRevision: 1 } } },
        configuration: { configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 'sftp' },
          occurrenceId: 'reviewed', config: {}, credentialBindings: [],
          ownership: { environmentId: 'production', prefix: 'owned' },
          sources: [{ kind: 'dump', sourceId: 'data', service: 'database', consistency: 'logical' }] } };
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'backup-root-fixture',
        binding: { serverIdentityId: 'home', accountId: 'account-1', custodianAccountId: 'account-1',
        authentication: { kind: 'account' as const, tokenEpoch: 0 }, machineId: sourceMachine, installationId: 'source-installation',
        requestId: 'backup-request', requestEnvelopeDigest: 'd'.repeat(43), accountEncryptionMode: 'plain',
        target: { kind: 'machine', machineId: sourceMachine }, admittedMachineRole: 'manage',
        ...(scenario === 'root' ? { actionId: BACKUP_RECEIVER_SETUP_CHILDREN_V1.apply.action } : {
          actionId: backupAction, environmentId: backupInput.environmentId,
          deploymentNativeAdmission: projectDeploymentNativeAdmissionV1(backupAction, backupInput),
        }),
      } });
      const { binding } = authorization;
      const setup = BACKUP_RECEIVER_SETUP_CHILDREN_V1.apply;
      const machineId = scenario === 'third Machine' ? 'third-machine' : receiver.machineId;
      const directory = scenario === 'other Project' ? '/another-project' : receiver.orchestrationDirectory;
      const parent = { actionId: setup.action, input: { homeId: 'home', machineId, targets: [
        { homeId: 'home', machineId, desiredRevision: 0, recipePlans: [], sources: [{ kind: 'direct' as const, setup: {} }] },
      ] } };
      const child = { actionId: scenario === 'wrong action' ? BACKUP_RECEIVER_SETUP_CHILDREN_V1.plan.action : setup.action,
        role: scenario === 'wrong role' ? BACKUP_RECEIVER_SETUP_CHILDREN_V1.plan.role : setup.role,
        input: scenario === 'wrong input' ? { ...parent.input, homeId: 'another-home' } : parent.input,
        ...(scenario === 'missing Environment' ? {} : { environmentId: scenario === 'wrong Environment' ? 'preview' : 'production' }),
        inputDigest: computeActionInputApprovalDigestV1(setup.action, parent.input) };
      const startRunId = scenario === 'different Run' || scenario === 'root' ? runId
        : deriveBackupReceiverSetupRunIdV1(binding, { ...child, actionId: setup.action, role: setup.role, environmentId: 'production' });
      if (!startRunId) throw new Error('Missing Backup Setup Run identity in the fixture');
      const start = WorkflowRunStartRequestV1Schema.parse({ runId: startRunId, source: { kind: 'inline', definition: {
        version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'setup', actionId: parent.actionId,
          input: Object.fromEntries(Object.entries(parent.input).map(([key, value]) => [key, { kind: 'literal', value }])) }],
      } } });
      const rootContext: ActionExecutorContext = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
        actionRequestId: binding.requestId, callerPermissionMode: 'default', approvedActionReplay: { artifactId: 'setup-approval' },
        presentUserApproval: { artifactId: 'setup-approval', actionId: parent.actionId, requestId: binding.requestId,
          inputDigest: computeActionInputApprovalDigestV1(parent.actionId, parent.input), decidingAccountId: binding.accountId },
        externalActionTarget: binding.target, externalActionExecutionAuthorization: authorization };
      const snapshot = runSnapshot();
      const run = { ...snapshot.run, id: startRunId, machineId, state: 'succeeded', workflowCustodyState: 'settled' };
      const admissions: unknown[] = [];
      let acceptedEnvelope: unknown;
      const storage = vi.fn<WorkflowAccountRunActionDeps['storage']['execute']>(async operation => {
        if (operation.operation === 'get' && acceptedEnvelope && operation.runId === startRunId) {
          return { ...snapshot, run, acceptedEnvelope, keyCensus: { ...snapshot.keyCensus, runId: startRunId } };
        }
        if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        if (operation.operation === 'wait') return { observation: 'terminal', matchedCondition: 'terminal', run };
        if (operation.operation === 'invocations.list') return { invocations: [], parentRevision: run.revision };
        if (operation.operation !== 'admit') throw new Error(`unexpected_storage_operation:${operation.operation}`);
        admissions.push(operation);
        acceptedEnvelope = operation.acceptedEnvelope;
        return { kind: 'created', run };
      });
      const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: storage }), readCombinedRunHost: async () => receiver,
        prepareWorkspace: async ({ projectTarget }) => ({ ok: true, workspaceTarget: { project: {
          machineId: projectTarget.machineId, directory: projectTarget.directory, checkoutRootPath: projectTarget.directory } } }),
        resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
          readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } }),
      });
      const execute = async (context: ActionExecutorContext) => {
        const request: WorkflowCombinedRunStartV1 = { parent, start, context, orchestrationTarget: { machineId, directory } };
        const read = { actionId: 'workflow.run.invocations.list' as const, input: { runId: startRunId, includeContent: true }, context };
        const mismatch = { code: 'target_unavailable', details: { reason: 'target_binding_mismatch' } };
        if (scenario !== 'receiver' && scenario !== 'root') {
          await expect(owner.startCombined(request)).rejects.toMatchObject(mismatch);
          if (scenario !== 'no child') {
            await expect(owner.waitCombined(request)).rejects.toMatchObject(mismatch);
            await expect(owner.readCombinedInvocations(request, read)).rejects.toMatchObject(mismatch);
          }
          expect(admissions).toEqual([]);
          return;
        }
        expect(await owner.startCombined(request)).toMatchObject({ admission: 'created', run: { id: startRunId, machineId } });
        expect(admissions).toEqual([expect.objectContaining({ runId: startRunId, machineId })]);
        const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'accepted_snapshot', accountId: binding.accountId, runId: startRunId },
          envelope: parseWorkflowStoredContentEnvelopeV1(String(acceptedEnvelope)) });
        expect(accepted).toMatchObject({ kind: 'available', content: { workspaceTarget: { project: { machineId, directory } } } });
        expect(await owner.waitCombined(request)).toMatchObject({ run: { id: startRunId, state: 'succeeded' } });
        expect(await owner.readCombinedInvocations(request, read)).toMatchObject({ invocationDetails: [] });
        if (scenario === 'receiver') {
          storage.mockClear();
          await expect(owner.readCombinedInvocations(request, { ...read, input: { ...read.input, runId } })).rejects.toMatchObject(mismatch);
          await expect(owner.waitCombined({ ...request, start: { ...start, runId } })).rejects.toMatchObject(mismatch);
          expect(storage).not.toHaveBeenCalled();
          await expect(owner.execute(read)).rejects.toMatchObject(mismatch);
          await expect(owner.waitCombined({ ...request, context: rootContext })).rejects.toMatchObject(mismatch);
          await expect(owner.readCombinedInvocations({ ...request, context: rootContext }, { ...read, context: rootContext }))
            .rejects.toMatchObject(mismatch);
        }
      };
      if (scenario === 'root' || scenario === 'no child') await execute(rootContext);
      else await invokeHostAdmittedSignedReviewedChildV1({ context: rootContext, child,
        receivingAdmission: { actorAccountId: binding.accountId, custodianAccountId: 'receiver-owner',
          machineId: scenario === 'wrong receiver' ? 'another-receiver' : receiver.machineId,
          installationId: scenario === 'wrong installation' ? 'other-installation' : receiver.installationId,
          role: 'manage', encryptionMode: 'plain' }, execute: (_input, context) => execute(context) });
    });

  it.each([
    { label: 'RPC host context without actionCaller', surface: 'ui' as const, actionCaller: undefined },
    { label: 'CLI host context with actionCaller', surface: 'cli' as const, actionCaller: { kind: 'host' as const } },
  ])('admits and rejoins combined Backup receiver Setup Apply without local approval replay ($label)', async ({ surface, actionCaller }) => {
    const receiver = { machineId: 'receiver', installationId: 'receiver-installation', orchestrationDirectory: '/receiver-home' };
    const backupAction = 'deployments.backups.configure';
    const backupInput = { serverId: 'home', environmentId: 'production', expectedRevision: 1, intent: 'test',
      destinationSetup: { kind: 'anotherMachine', machineId: receiver.machineId, expectedInstallationId: receiver.installationId,
        receiverInputs: {}, senderIdentity: { publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h',
          sshPrivateKey: { kind: 'secret', ref: 'happier:shared-secret:v1:sender-key', resourceRevision: 1 } } },
      configuration: { configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 'sftp' },
        occurrenceId: 'reviewed', config: {}, credentialBindings: [],
        ownership: { environmentId: 'production', prefix: 'owned' },
        sources: [{ kind: 'dump', sourceId: 'data', service: 'database', consistency: 'logical' }] } };
    const parsedAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'backup-root-fixture',
      binding: { serverIdentityId: 'home', accountId: 'account-1', custodianAccountId: 'account-1',
        authentication: { kind: 'account' as const, tokenEpoch: 0 }, machineId: 'source', installationId: 'source-installation',
        requestId: 'backup-request', requestEnvelopeDigest: 'd'.repeat(43), accountEncryptionMode: 'plain',
        target: { kind: 'machine', machineId: 'source' }, admittedMachineRole: 'manage',
        actionId: backupAction, environmentId: backupInput.environmentId,
        deploymentNativeAdmission: projectDeploymentNativeAdmissionV1(backupAction, backupInput) } });
    const authorization: ExternalActionExecutionAuthorizationV1 = {
      ...parsedAuthorization,
      requesterAccountProjection: {
        accountId: 'account-1', serverId: 'home', accountEncryptionMode: 'plain',
        projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes }),
        isCurrent: async () => true, readArtifact: async () => null,
      },
    };
    const { binding } = authorization;
    const setup = BACKUP_RECEIVER_SETUP_CHILDREN_V1.apply;
    const parent = { actionId: setup.action, input: { homeId: 'home', machineId: receiver.machineId, targets: [
      { homeId: 'home', machineId: receiver.machineId, desiredRevision: 0, recipePlans: [], sources: [{ kind: 'direct' as const, setup: {} }] },
    ] } };
    const child = { actionId: setup.action, role: setup.role, input: parent.input, environmentId: 'production',
      inputDigest: computeActionInputApprovalDigestV1(setup.action, parent.input) };
    const startRunId = deriveBackupReceiverSetupRunIdV1(binding, child);
    if (!startRunId) throw new Error('Missing Backup Setup Run identity in the fixture');
    const start = WorkflowRunStartRequestV1Schema.parse({ runId: startRunId, source: { kind: 'inline', definition: {
      version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'setup-0', actionId: parent.actionId,
        input: Object.fromEntries(Object.entries(parent.input).map(([key, value]) => [key, { kind: 'literal', value }])) }],
    } } });
    const snapshot = runSnapshot();
    const run = { ...snapshot.run, id: startRunId, machineId: receiver.machineId, state: 'succeeded' as const, workflowCustodyState: 'settled' as const };
    let acceptedEnvelope: string | undefined;
    const admissions: unknown[] = [];
    const storage = vi.fn<WorkflowAccountRunActionDeps['storage']['execute']>(async operation => {
      if (operation.operation === 'get' && acceptedEnvelope && operation.runId === startRunId) {
        return { ...snapshot, run, acceptedEnvelope, keyCensus: { ...snapshot.keyCensus, runId: startRunId } };
      }
      if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      if (operation.operation !== 'admit') throw new Error(`unexpected_storage_operation:${operation.operation}`);
      admissions.push(operation);
      acceptedEnvelope = String(operation.acceptedEnvelope);
      return { kind: 'created', run };
    });
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: storage }), readCombinedRunHost: async () => receiver,
      prepareWorkspace: async ({ projectTarget }) => ({ ok: true, workspaceTarget: { project: {
        machineId: projectTarget.machineId, directory: projectTarget.directory, checkoutRootPath: projectTarget.directory } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } }),
    });
    const receiverContext: ActionExecutorContext = { surface, authority: 'present_user',
      ...(actionCaller ? { actionCaller } : {}),
      actionRequestId: binding.requestId, runtimeAccountId: binding.accountId, serverId: 'home', serverIdentityId: 'home',
      callerPermissionMode: 'default', externalActionTarget: binding.target, externalActionExecutionAuthorization: authorization };
    await invokeHostAdmittedSignedReviewedChildV1({
      context: receiverContext, child,
      receivingAdmission: { actorAccountId: binding.accountId, custodianAccountId: 'receiver-owner',
        machineId: receiver.machineId, installationId: receiver.installationId, role: 'manage', encryptionMode: 'plain' },
      execute: async (_input, admittedContext) => {
        const request: WorkflowCombinedRunStartV1 = { parent, start, context: admittedContext,
          orchestrationTarget: { machineId: receiver.machineId, directory: receiver.orchestrationDirectory } };
        expect(await owner.startCombined(request)).toMatchObject({ admission: 'created', run: { id: startRunId, machineId: receiver.machineId } });
        expect(admissions).toHaveLength(1);
        const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'accepted_snapshot', accountId: binding.accountId, runId: startRunId },
          envelope: parseWorkflowStoredContentEnvelopeV1(String(acceptedEnvelope)) });
        expect(accepted).toMatchObject({ kind: 'available', content: { approvedOperation: {
          parent, approvedBy: { accountId: 'account-1' }, steps: [{ actionId: setup.action, input: parent.input }],
        } } });
        // Idempotent rejoin through projectExisting must also verify the same admitted Backup receiver proof.
        expect(await owner.startCombined(request)).toMatchObject({ admission: 'existing', run: { id: startRunId, machineId: receiver.machineId } });
        expect(admissions).toHaveLength(1);
        // Standalone workflow.run.start under the same context must still fail closed.
        await expect(prepareWorkflowApprovedOperation({
          parent: { actionId: 'workflow.run.start', input: start },
          steps: [{ actionId: setup.action, input: parent.input }],
          context: admittedContext,
        })).rejects.toMatchObject({ code: 'approval_required' });
      },
    });
  });

  it('fails closed in prepareWorkflowApprovedOperation on any forged, downgraded, revoked, or mismatched Backup receiver Setup proof', async () => {
    const receiver = { machineId: 'receiver', installationId: 'receiver-installation' };
    const backupAction = 'deployments.backups.configure';
    const backupInput = { serverId: 'home', environmentId: 'production', expectedRevision: 1, intent: 'test',
      destinationSetup: { kind: 'anotherMachine', machineId: receiver.machineId, expectedInstallationId: receiver.installationId,
        receiverInputs: {}, senderIdentity: { publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h',
          sshPrivateKey: { kind: 'secret', ref: 'happier:shared-secret:v1:sender-key', resourceRevision: 1 } } },
      configuration: { configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 'sftp' },
        occurrenceId: 'reviewed', config: {}, credentialBindings: [],
        ownership: { environmentId: 'production', prefix: 'owned' },
        sources: [{ kind: 'dump', sourceId: 'data', service: 'database', consistency: 'logical' }] } };
    const setup = BACKUP_RECEIVER_SETUP_CHILDREN_V1.apply;
    const parentInput = { homeId: 'home', machineId: receiver.machineId, targets: [
      { homeId: 'home', machineId: receiver.machineId, desiredRevision: 0, recipePlans: [], sources: [{ kind: 'direct' as const, setup: {} }] },
    ] };
    const baseBinding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'backup-root-fixture',
      binding: { serverIdentityId: 'home', accountId: 'account-1', custodianAccountId: 'account-1',
        authentication: { kind: 'account' as const, tokenEpoch: 0 }, machineId: 'source', installationId: 'source-installation',
        requestId: 'backup-request', requestEnvelopeDigest: 'd'.repeat(43), accountEncryptionMode: 'plain',
        target: { kind: 'machine', machineId: 'source' }, admittedMachineRole: 'manage',
        actionId: backupAction, environmentId: backupInput.environmentId,
        deploymentNativeAdmission: projectDeploymentNativeAdmissionV1(backupAction, backupInput) } }).binding;
    const makeProjection = (accountId = 'account-1', current = true) => ({
      accountId, serverId: 'home', accountEncryptionMode: 'plain' as const,
      projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes }),
      isCurrent: async () => current, readArtifact: async () => null,
    });
    const baseAuthorization = (overrides?: Partial<ExternalActionExecutionAuthorizationV1>,
      bindingOverrides?: Record<string, unknown>): ExternalActionExecutionAuthorizationV1 => ({
      v: 1, token: 'backup-root-fixture',
      binding: { ...baseBinding, ...bindingOverrides } as ExternalActionExecutionAuthorizationV1['binding'],
      requesterAccountProjection: makeProjection(),
      ...overrides,
    });
    const baseChild = { actionId: setup.action, role: setup.role, input: parentInput, environmentId: 'production',
      inputDigest: computeActionInputApprovalDigestV1(setup.action, parentInput) };
    const baseReceiving = { actorAccountId: 'account-1', custodianAccountId: 'receiver-owner',
      machineId: receiver.machineId, installationId: receiver.installationId, role: 'manage' as const, encryptionMode: 'plain' as const };
    const baseContext = (overrides?: Partial<ActionExecutorContext>): ActionExecutorContext => ({
      surface: 'ui', authority: 'present_user', actionRequestId: 'backup-request', runtimeAccountId: 'account-1',
      serverId: 'home', serverIdentityId: 'home', externalActionTarget: baseBinding.target,
      externalActionExecutionAuthorization: baseAuthorization(),
      ...overrides,
    });
    const runCase = async (options?: {
      wrapChild?: boolean;
      withReceiving?: boolean;
      child?: typeof baseChild;
      receiving?: typeof baseReceiving;
      context?: ActionExecutorContext;
      parent?: { actionId: ActionId; input: Record<string, unknown> };
      steps?: readonly { actionId: ActionId; input: Record<string, unknown>; binding?: unknown }[];
    }) => {
      const targetParent = options?.parent ?? { actionId: setup.action, input: parentInput };
      const targetSteps = (options?.steps ?? [{ actionId: setup.action, input: parentInput }]) as Parameters<typeof prepareWorkflowApprovedOperation>[0]['steps'];
      const ctx = options?.context ?? baseContext();
      if (options?.wrapChild === false) {
        return await prepareWorkflowApprovedOperation({ parent: targetParent, steps: targetSteps, context: ctx });
      }
      return await invokeHostAdmittedSignedReviewedChildV1({
        context: ctx,
        child: options?.child ?? baseChild,
        ...(options?.withReceiving === false ? {} : { receivingAdmission: options?.receiving ?? baseReceiving }),
        execute: (_input, admitted) => prepareWorkflowApprovedOperation({ parent: targetParent, steps: targetSteps, context: admitted }),
      });
    };

    // Baseline passes for both host and omitted actionCaller.
    expect(await runCase()).toEqual({ parent: { actionId: setup.action, input: parentInput },
      approvedBy: { accountId: 'account-1' }, steps: [{ actionId: setup.action, input: parentInput }] });
    expect(await runCase({ context: baseContext({ surface: 'cli', actionCaller: { kind: 'host' } }) })).toEqual({
      parent: { actionId: setup.action, input: parentInput }, approvedBy: { accountId: 'account-1' },
      steps: [{ actionId: setup.action, input: parentInput }] });

    const grantBinding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'grant-fixture',
      binding: { serverIdentityId: 'home', accountId: 'account-1', custodianAccountId: 'account-1',
        principalId: 'principal-1', credentialId: 'cred-1', grant: { v: 1 as const, actions: { families: [], ids: [backupAction] }, targets: null, approve: false, origins: [], models: null, permissionModes: null, create: null },
        machineId: 'source', installationId: 'source-installation', requestId: 'backup-request',
        requestEnvelopeDigest: 'd'.repeat(43), accountEncryptionMode: 'plain', target: { kind: 'machine', machineId: 'source' },
        admittedMachineRole: 'manage', actionId: backupAction, environmentId: backupInput.environmentId,
        deploymentNativeAdmission: projectDeploymentNativeAdmissionV1(backupAction, backupInput) } }).binding;

    const tamperedInput = { ...parentInput, homeId: 'other-home' };
    const tamperedTargetsInput = { ...parentInput, targets: [{ ...parentInput.targets[0], desiredRevision: 99 }] };
    const negativeCases: ReadonlyArray<readonly [string, Parameters<typeof runCase>[0]]> = [
      ['no host-admitted reviewed child proof', { wrapChild: false }],
      ['missing receivingAdmission proof', { withReceiving: false }],
      ['standalone workflow.run.start parent', { parent: { actionId: 'workflow.run.start', input: { runId, source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: {}, blocks: [] } } } } }],
      ['wrong child role (plan)', { child: { ...baseChild, role: BACKUP_RECEIVER_SETUP_CHILDREN_V1.plan.role } }],
      ['wrong child actionId', { child: { ...baseChild, actionId: BACKUP_RECEIVER_SETUP_CHILDREN_V1.plan.action } }],
      ['wrong child environmentId', { child: { ...baseChild, environmentId: 'staging' } }],
      ['missing child environmentId', { child: { actionId: setup.action, role: setup.role, input: parentInput, inputDigest: baseChild.inputDigest } as typeof baseChild }],
      ['tampered child input', { child: { ...baseChild, input: tamperedTargetsInput } }],
      ['tampered parent input', { parent: { actionId: setup.action, input: tamperedInput }, steps: [{ actionId: setup.action, input: tamperedInput }] }],
      ['receivingAdmission role is use instead of manage', { receiving: { ...baseReceiving, role: 'use' as unknown as 'manage' } }],
      ['receivingAdmission actorAccountId mismatch', { receiving: { ...baseReceiving, actorAccountId: 'foreign-account' } }],
      ['receivingAdmission installationId mismatch', { receiving: { ...baseReceiving, installationId: 'other-installation' } }],
      ['receivingAdmission machineId mismatch', { receiving: { ...baseReceiving, machineId: 'other-machine' } }],
      ['wrong binding.actionId', { context: baseContext({ externalActionExecutionAuthorization: baseAuthorization({}, { actionId: 'deployments.deploy' }) }) }],
      ['missing binding.deploymentNativeAdmission', { context: baseContext({ externalActionExecutionAuthorization: baseAuthorization({}, { deploymentNativeAdmission: undefined }) }) }],
      ['wrong binding.environmentId', { context: baseContext({ externalActionExecutionAuthorization: baseAuthorization({}, { environmentId: 'staging' }) }) }],
      ['binding.requestId mismatch', { context: baseContext({ actionRequestId: 'other-request' }) }],
      ['binding.sessionActionOrigin present', { context: baseContext({ externalActionExecutionAuthorization: baseAuthorization({}, { sessionActionOrigin: { caller: { kind: 'session', sessionId: 'sess-1' }, permissionMode: 'default', surface: 'agent' } }) }) }],
      ['binding.workflowActionOrigin present', { context: baseContext({ externalActionExecutionAuthorization: baseAuthorization({}, { workflowActionOrigin: { runId, requestId: 'backup-request' } }) }) }],
      ['API-token grant binding without account authentication', { context: baseContext({ externalActionExecutionAuthorization: { v: 1, token: 'grant-fixture', binding: grantBinding, requesterAccountProjection: makeProjection() } }) }],
      ['missing requesterAccountProjection', { context: baseContext({ externalActionExecutionAuthorization: baseAuthorization({ requesterAccountProjection: undefined }) }) }],
      ['forged requesterAccountProjection accountId', { context: baseContext({ externalActionExecutionAuthorization: baseAuthorization({ requesterAccountProjection: makeProjection('foreign-account', true) }) }) }],
      ['revoked requesterAccountProjection (isCurrent=false)', { context: baseContext({ externalActionExecutionAuthorization: baseAuthorization({ requesterAccountProjection: makeProjection('account-1', false) }) }) }],
      ['downgraded authority (account_automation)', { context: baseContext({ authority: 'account_automation' }) }],
      ['disallowed surface (agent)', { context: baseContext({ surface: 'agent' }) }],
      ['disallowed surface (api)', { context: baseContext({ surface: 'api' }) }],
      ['non-host actionCaller (session)', { context: baseContext({ actionCaller: { kind: 'session', sessionId: 'sess-1' } }) }],
      ['non-host actionCaller (plugin)', { context: baseContext({ actionCaller: { kind: 'plugin', pluginId: 'ext.plugin' } }) }],
      ['mismatched runtimeAccountId', { context: baseContext({ runtimeAccountId: 'foreign-account' }) }],
      ['sessionInputSource present', { context: baseContext({ sessionInputSource: { kind: 'session', sessionId: 'sess-1' } as never }) }],
      ['causalPermissionAuthority present', { context: baseContext({ causalPermissionAuthority: 'session' as never }) }],
      ['rpcSessionAuthorization present', { context: baseContext({ rpcSessionAuthorization: { sessionId: 'sess-1' } as never }) }],
      ['empty steps', { steps: [] }],
      ['extra step appended', { steps: [{ actionId: setup.action, input: parentInput }, { actionId: setup.action, input: parentInput }] }],
      ['unrelated step actionId', { steps: [{ actionId: 'machines.setup.plan', input: { homeId: 'home', machineId: receiver.machineId } }] }],
      ['step input differs from parent input', { steps: [{ actionId: setup.action, input: tamperedTargetsInput }] }],
    ];
    for (const [label, opts] of negativeCases) {
      await expect(runCase(opts), label).rejects.toMatchObject({ code: 'approval_required' });
    }
  });

  it('takes a token that names the setup of a computer as its person\'s yes for that setup alone, and records the token', async () => {
    const actionId = 'machines.setup.apply' as const;
    const input = { homeId: 'home', machineId: 'machine-a', targets: [
      { homeId: 'home', machineId: 'machine-a', desiredRevision: 0, recipePlans: [], sources: [{ kind: 'direct' as const, setup: {} }] },
    ] };
    const withApp = { ...input, targets: [{ ...input.targets[0]!, appChildren: [{ actionId: 'deployments.deploy', input: {} }] }] };
    type Call = Parameters<typeof prepareWorkflowApprovedOperation>[0];
    const prepare = async (options: { grant?: object; projectedAccountId?: string; current?: boolean; parent?: Call['parent']; steps?: Call['steps'] } = {}) => {
      const grant = ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, approve: false,
        actions: { families: [], ids: [actionId] }, targets: { sessions: [], machines: ['machine-a'] }, ...options.grant });
      const principal = { accountId: 'account-1', principalId: 'account-1', credentialId: 'token-1', grant };
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'token-root', binding: {
        serverIdentityId: 'home', custodianAccountId: 'account-1', ...principal, machineId: 'machine-a', installationId: 'installation-a',
        requestId: 'token-request', requestEnvelopeDigest: 'd'.repeat(43), accountEncryptionMode: 'plain',
        target: { kind: 'machine', machineId: 'machine-a' }, admittedMachineRole: 'manage', actionId } });
      return await prepareWorkflowApprovedOperation({ parent: options.parent ?? { actionId, input }, steps: options.steps ?? [{ actionId, input }],
        context: { surface: 'api', authority: 'account_automation', actionCaller: { kind: 'host' }, actionRequestId: 'token-request',
          runtimeAccountId: 'account-1', serverId: 'home', externalActionCredential: { ...principal, authority: 'account_automation' },
          externalActionExecutionAuthorization: { ...authorization, requesterAccountProjection: {
            accountId: options.projectedAccountId ?? 'account-1', serverId: 'home', accountEncryptionMode: 'plain',
            projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes }),
            isCurrent: async () => options.current ?? true, readArtifact: async () => null } } } });
    };
    expect(await prepare()).toEqual({ parent: { actionId, input }, approvedBy: { accountId: 'account-1', tokenId: 'token-1' }, steps: [{ actionId, input }] });
    const both = { grant: { actions: { families: [], ids: [actionId, 'workflow.trigger.add', 'workflow.run.start', 'deployments.deploy'] } } };
    for (const [name, options] of [
      ['a full token', { grant: { actions: null, targets: null } }],
      ['a token that asks first', { grant: { actionPolicy: { [actionId]: { approvalRequiredSurfaces: ['api'] } } } }],
      ['a token without this Action', { grant: { actions: { families: [], ids: ['machines.setup.plan'] } } }],
      ['another person\'s Account', { projectedAccountId: 'another-person' }],
      ['a token that ended', { current: false }],
      ['a saved trigger', { ...both, parent: { actionId: 'workflow.trigger.add', input: {} } }],
      ['a started Workflow', { ...both, parent: { actionId: 'workflow.run.start', input: {} } }],
      ['a setup with an app', { ...both, parent: { actionId, input: withApp } }],
      ['another Action among the steps', { ...both, steps: [{ actionId, input }, { actionId: 'deployments.deploy', input: {} }] }],
    ] satisfies readonly (readonly [string, NonNullable<Parameters<typeof prepare>[0]>])[]) {
      await expect(prepare(options), name).rejects.toMatchObject({ code: 'approval_required' });
    }
  });

  it.each(['the host', 'a Run another person\'s turn started'])('retains the original Account grant only through the reviewed combined Run entry, called by %s', async calledBy => {
    const parent = { actionId: 'machines.setup.apply' as const, input: { homeId: 'home', machineId: 'machine-a', targets: [
      { homeId: 'home', machineId: 'machine-a', desiredRevision: 0, recipePlans: [], sources: [{ kind: 'direct' as const, setup: {} }] },
    ] } };
    const authored = { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'setup',
      actionId: parent.actionId, input: Object.fromEntries(Object.entries(parent.input)
        .map(([key, value]) => [key, { kind: 'literal', value }])) }] };
    let acceptedEnvelope = '';
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      if (operation.operation !== 'admit') throw new Error(`unexpected_storage_operation:${operation.operation}`);
      acceptedEnvelope = String(operation.acceptedEnvelope);
      return { kind: 'created', run: runSnapshot().run };
    } }), prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
      machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } }),
    });
    const artifactId = 'setup-approval';
    const requestId = 'setup-request';
    const original: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'original-captured-setup', binding: {
      serverIdentityId: 'home', accountId: 'account-1', custodianAccountId: 'custodian',
      authentication: { kind: 'account', tokenEpoch: 0 }, machineId: 'machine-a', installationId: 'installed-machine',
      actionId: 'machines.setup.apply', requestId, requestEnvelopeDigest: 'd'.repeat(43),
      target: { kind: 'machine', machineId: 'machine-a' }, admittedMachineRole: 'manage',
    } };
    const turnStart: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'turn', binding: { ...original.binding,
      actionId: 'workflow.run.start', requestId: 'start', sessionActionSource: { machineId: 'machine-a', installationId: 'installed-machine' },
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'shared', starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'turn', callerPermissionMode: 'default', requestId: 'start' } } };
    const actionCaller = calledBy === 'the host' ? { kind: 'host' as const } : { kind: 'workflowRun' as const, runId: 'calling-run',
      authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const,
        externalActionExecutionAuthorization: turnStart } };
    const combined = { parent,
      start: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition: authored } }),
      orchestrationTarget: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' },
      context: { surface: 'ui', authority: 'present_user', actionCaller, actionRequestId: requestId,
        externalActionExecutionAuthorization: original, externalActionTarget: original.binding.target,
        callerPermissionMode: 'default', approvedActionReplay: { artifactId }, presentUserApproval: {
          artifactId, actionId: parent.actionId, requestId, decidingAccountId: 'account-1',
          inputDigest: computeActionInputApprovalDigestV1(parent.actionId, parent.input) } },
    } satisfies WorkflowCombinedRunStartV1;
    expect(await owner.startCombined(combined)).toMatchObject({ admission: 'created' });
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope) });
    expect(opened.kind).toBe('available');
    if (opened.kind !== 'available') return;
    expect(opened.content.authorization.externalActionExecutionAuthorization).toEqual(original);
  });

  it.each([
    { settlement: 'succeeded', loseObservation: false },
    { settlement: 'succeeded', loseObservation: true },
    { settlement: 'interrupted', loseObservation: false },
    { settlement: 'cancelled', loseObservation: false },
  ] as const)('retains authored producer-result operands through combined start and $settlement settlement (observer lost: $loseObservation)', async ({ settlement, loseObservation }) => {
    const parent = { actionId: 'machines.setup.apply' as const, input: { homeId: 'home', machineId: 'machine-a', targets: [
      { homeId: 'home', machineId: 'machine-a', desiredRevision: 0, recipePlans: [], sources: [{ kind: 'direct' as const, setup: {} }] },
    ] } };
    const instantiate = getActionSpec('deployments.templates.instantiate').inputSchema.parse({
      mode: 'apply', serverId: 'home', machineId: 'machine-a', projectSourceId: 'source',
      templateRef: { sourceId: 'apps', itemId: 'database', version: '1', ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
      environment: { kind: 'create', name: 'Database', requestKey: 'create-database', protection: 'nonProduction',
        purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'machine-a' },
      target: { kind: 'new', installationId: 'installed' }, destination: { kind: 'stored' }, bindings: [],
    });
    const fixed = { serverId: 'home', expectedTargetLinkRevision: 1, requestKey: 'deploy-created',
      contentArtifactId: 'stored-compose', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const references = Object.fromEntries(['environmentId', 'targetLinkId', 'expectedRevision'].map(field => [field, {
      kind: 'result', producer: { blockId: 'instantiate', scope: { kind: 'current' } },
      path: [field === 'expectedRevision' ? 'revision' : field],
    }]));
    const literalInput = (value: unknown) => Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .map(([field, value]) => [field, { kind: 'literal', value }]));
    const authored = { version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'action', id: 'instantiate', actionId: 'deployments.templates.instantiate', input: literalInput(instantiate) },
      { kind: 'action', id: 'deploy', actionId: 'deployments.deploy', input: { ...literalInput(fixed), ...references } },
    ] };
    let acceptedEnvelope = '';
    let terminal = false;
    let cancelledSettled = false;
    let observedCancellation: (() => void) | undefined;
    let observedPending: (() => void) | undefined;
    let wake: (() => void) | undefined;
    let failObservation: ((error: Error) => void) | undefined;
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') {
        if (!acceptedEnvelope || operation.runId !== runId) throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        return { ...runSnapshot(), acceptedEnvelope };
      }
      if (operation.operation === 'invocations.list') return { invocations: [] };
      if (operation.operation === 'wait') {
        if (!terminal) observedPending?.();
        const attention = operation.conditions?.includes('attention') && !terminal;
        const completed = terminal && settlement !== 'interrupted';
        if (terminal && settlement === 'cancelled' && !cancelledSettled) observedCancellation?.();
        if (completed && loseObservation) failObservation?.(new Error('connection lost during terminal read'));
        return { observation: attention ? 'needs_attention' : completed ? 'terminal' : 'waiting',
          ...(attention ? { matchedCondition: 'attention' } : completed ? { matchedCondition: 'terminal' } : {}),
          run: { ...runSnapshot().run, state: terminal ? settlement : 'running', attentionRequired: Boolean(attention),
            workflowCustodyState: terminal && (settlement === 'succeeded' || cancelledSettled) ? 'settled' : 'pending' } };
      }
      if (operation.operation !== 'admit') throw new Error(`unexpected_storage_operation:${operation.operation}`);
      acceptedEnvelope = String(operation.acceptedEnvelope);
      return { kind: 'created', run: runSnapshot().run };
    }, observeChanges: (_runId, onChange, onError) => {
      wake = onChange;
      failObservation = onError;
      return { dispose: () => { wake = undefined; } };
    } }), prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
      machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } }),
    });
    const artifactId = 'setup-approval';
    const requestId = 'setup-request';
    const original: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'original-captured-setup', binding: {
      serverIdentityId: 'home', accountId: 'account-1', custodianAccountId: 'custodian',
      authentication: { kind: 'account', tokenEpoch: 0 }, machineId: 'machine-a', installationId: 'installed-machine',
      actionId: 'machines.setup.apply', requestId, requestEnvelopeDigest: 'd'.repeat(43),
      target: { kind: 'machine', machineId: 'machine-a' }, admittedMachineRole: 'manage',
    } };
    const combined = { parent,
      start: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition: authored } }),
      orchestrationTarget: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' },
      context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: requestId,
        externalActionExecutionAuthorization: original, externalActionTarget: original.binding.target,
        callerPermissionMode: 'default', approvedActionReplay: { artifactId }, presentUserApproval: {
          artifactId, actionId: parent.actionId, requestId, decidingAccountId: 'account-1',
          inputDigest: computeActionInputApprovalDigestV1(parent.actionId, parent.input) } },
    } satisfies WorkflowCombinedRunStartV1;
    expect(await owner.startCombined(combined)).toMatchObject({ admission: 'created' });
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope) });
    expect(opened.kind).toBe('available');
    if (opened.kind !== 'available') return;
    expect(opened.content.authorization.externalActionExecutionAuthorization).toEqual(original);
    expect(opened.content.approvedOperation).toEqual({ parent, approvedBy: { accountId: 'account-1' }, steps: [
      { actionId: 'deployments.templates.instantiate', input: instantiate },
      { actionId: 'deployments.deploy', input: fixed, binding: { kind: 'producer_result', references } },
    ] });
    const waiting = { ...combined, context: { ...combined.context, surface: 'agent' as const, defaultSessionId: 'origin-1' } };
    await expect(owner.execute({ actionId: 'workflow.run.wait', input: { runId, conditions: ['terminal'] }, context: waiting.context }))
      .rejects.toMatchObject({ code: 'invalid_input' });
    const pendingObserved = new Promise<void>(resolve => { observedPending = resolve; });
    const cancellationObserved = new Promise<void>(resolve => { observedCancellation = resolve; });
    const controller = new AbortController();
    let settled: unknown;
    const unexpected = (): never => { throw new Error('combined_wait_must_not_access_definitions'); };
    const definitions = createWorkflowDefinitionActions({ encodeListCursor: unexpected, assertDefinitionWriteAllowed: unexpected,
      artifactStore: { read: unexpected, list: unexpected, create: unexpected, update: unexpected, delete: unexpected } });
    let enabled = false;
    const gateway = createWorkflowActionExecutor({ definitions, isWorkflowFeatureEnabled: () => enabled,
      runs: { ...owner, waitCombinedAction: (args, ingress) => owner.waitCombined({ ...waiting,
        start: { ...waiting.start, runId: args.input.runId }, context: args.context }, ingress) } });
    const waitArgs = { actionId: 'workflow.run.wait' as const, input: { runId },
      context: { ...waiting.context, signal: controller.signal } };
    await expect(gateway.waitCombined(waitArgs)).resolves.toMatchObject({ ok: false, errorCode: 'content_unavailable' });
    enabled = true;
    const pending = gateway.waitCombined(waitArgs).then(value => { settled = value; });
    try {
      await pendingObserved;
      terminal = true;
      wake?.();
      if (settlement === 'cancelled') {
        await cancellationObserved;
        cancelledSettled = true;
        wake?.();
      }
      await pending;
      expect(settled).toMatchObject({
        run: { state: settlement, attentionRequired: false,
          workflowCustodyState: settlement === 'interrupted' ? 'pending' : 'settled' } });
    } finally {
      controller.abort();
      await pending.catch(() => undefined);
    }
    await expect(owner.waitCombined({ ...waiting, parent: { ...parent, input: { ...parent.input, machineId: 'different-machine' } } }))
      .rejects.toMatchObject({ code: 'run_access_denied' });
    await expect(owner.waitCombined({ ...waiting, start: { ...waiting.start, runId: '22222222-2222-4222-8222-222222222222' } }))
      .rejects.toMatchObject({ code: 'run_not_found' });
  });

  it('admits only the listed facts of each accepted program on a Run list page', async () => {
    // Every list page and background Run refresh re-reads every listed Run's
    // accepted snapshot. The page shows names, origin, place and starter, so
    // the work must not scale with the frozen program's size.
    const objectsAdmittedForListing = async (steps: number) => {
      const sized = validateWorkflowDefinition({ ...definition, blocks: Array.from({ length: steps }, (_, index) => `work ${index}`) })
        .normalizedDefinition!;
      const materialized = await materializeWorkflowAcceptedSnapshotV1({ definition: sized, context: {
        source: { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: null },
        inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct', originSessionId: 'origin-1' }, authorization: { principal: { kind: 'host' } },
      }, admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
      if (!materialized.ok) throw new Error('snapshot_fixture_failed');
      // E2EE is the product read: the stored envelope is one opaque string.
      const { encryption, census: accountCensus } = await currentE2eeRunAccountFixture();
      const prepared = await prepareWorkflowRunDataKeyV1({ accountId: 'account-1', encryption, census: accountCensus, randomBytes });
      if (prepared.runCrypto.mode !== 'e2ee') throw new Error('run_key_fixture_failed');
      const snapshot = runSnapshot();
      snapshot.keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({ ...snapshot.keyCensus,
        encryptionMode: 'e2ee', ownerAccountCurrentness: encryption.witness,
        dataEncryptionKey: prepared.recipientKeyEnvelopes[0]!.encryptedDataKey,
        callerDataEncryptionKey: prepared.recipientKeyEnvelopes[0]!.encryptedDataKey });
      Object.assign(snapshot, sealWorkflowRunAcceptedEnvelopesV1({
        mode: 'e2ee', runDataKey: prepared.runCrypto.runDataKey, randomBytes,
        accountId: 'account-1', runId, acceptedSnapshot: materialized.snapshot,
      }));
      const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async () => ({ runs: [snapshot.run],
        displayEnvelopesByRunId: { [runId]: snapshot.displayEnvelope }, keyCensusByRunId: { [runId]: snapshot.keyCensus } }) }),
      resolveEncryption: async () => encryption });
      await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} });
      // Every structural JSON walk and strict copy registers each object it
      // visits in a WeakSet, so this counts the objects a page admits.
      const add = vi.spyOn(WeakSet.prototype, 'add');
      try {
        const page = await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} });
        expect(page.runs[0]).toMatchObject({ id: runId, startedBy: 'user', where: { machineId: 'machine-a', directory: '/repo' },
          origin: { kind: 'direct', originSessionId: 'origin-1' } });
        return add.mock.calls.length;
      } finally {
        add.mockRestore();
      }
    };
    expect(await objectsAdmittedForListing(40)).toBe(await objectsAdmittedForListing(1));
  });

  it('projects frozen source authorship without reading the current definition or Run detail', async () => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    for (const savedBy of [
      { kind: 'person', accountId: 'account-1' },
      { kind: 'person', accountId: 'earlier-editor' },
      { kind: 'agent', accountId: 'account-1', sessionId: 'author-session' },
      null,
    ] as const) {
      const snapshot = runSnapshot();
      const accepted = WorkflowAcceptedSnapshotV1Schema.parse({ ...acceptedSnapshotResult.snapshot,
        source: { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 }, savedBy } });
      Object.assign(snapshot, sealWorkflowRunAcceptedEnvelopesV1({
        mode: 'plain', accountId: 'account-1', runId, acceptedSnapshot: accepted,
      }));
      const reads: string[] = [];
      const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
        reads.push(operation.operation);
        if (operation.operation !== 'list') throw new Error('unexpected_detail_read');
        return { runs: [snapshot.run], displayEnvelopesByRunId: { [runId]: snapshot.displayEnvelope },
          keyCensusByRunId: { [runId]: snapshot.keyCensus } };
      } }), definitions: { get: async () => { throw new Error('mutable_source_read'); } } });
      const page = await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} });
      expect(page.runs[0]).toMatchObject(savedBy === null ? { id: runId }
        : { sourceSavedBy: { kind: savedBy.kind, accountId: savedBy.accountId } });
      if (savedBy === null) expect(page.runs[0]).not.toHaveProperty('sourceSavedBy');
      expect(reads).toEqual(['list']);
    }
  });

  it('uses the same approved-operation producer for a captured native person token save', async () => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const parent = { actionId: 'account.apiTokens.create' as const, input: {
      tokenId: '11111111-1111-4111-8111-111111111111', label: { content: { t: 'plain', v: 'CI' }, recipients: [] },
      deployment: { serverId: 'home', environmentId: 'staging', deployApproval: 'automatic' },
    } };
    const context: ActionExecutorContext = { authority: 'present_user', surface: 'cli',
      actionCaller: { kind: 'host' }, runtimeAccountId: 'account-1', serverId: 'home', actionRequestId: 'save-token' };
    const prepare = (caller = context, current = true) => prepareWorkflowApprovedOperationSnapshot(Object.assign({
      snapshot: acceptedSnapshotResult.snapshot, parent, steps: [], context: caller,
    }, { nativeAccount: { accountId: 'account-1', serverId: 'home', isCurrent: async () => current } }));
    expect((await prepare()).approvedOperation).toEqual({ parent, approvedBy: { accountId: 'account-1' }, steps: [] });
    for (const caller of [
      { ...context, runtimeAccountId: 'foreign' }, { ...context, serverId: 'other-home' },
      { ...context, authority: 'account_automation' as const },
      { ...context, actionCaller: { kind: 'session' as const, sessionId: 'agent' } },
    ]) await expect(prepare(caller)).rejects.toMatchObject({ code: 'approval_required' });
    await expect(prepare(context, false)).rejects.toMatchObject({ code: 'approval_required' });
  });
  it('reuses one Review continuation across simultaneous starts, a lost reply and another Account', async () => {
    const snapshots = new Map<string, ReturnType<typeof runSnapshot>>();
    const records = createInMemoryReviewRecordPortV1();
    const firstPublished = Promise.withResolvers<void>();
    const releaseReplies = Promise.withResolvers<void>();
    const bothArrived = Promise.withResolvers<void>();
    let simultaneousAdmissions = 0;
    let holdReplies = false;
    let loseReply = false;
    let sharedSourceId: string | undefined;
    let unreadableSourceId: string | undefined;
    let sourceRefusal = 'run_not_found';
    const client = (accountId: string) => {
      const storageError = (code: string) => Object.assign(new Error(code), { code });
      const owner = createWorkflowAccountRunActionOwner({
        ...ownerDeps({ execute: async operation => {
          if (operation.operation === 'get') {
            const snapshot = snapshots.get(operation.runId);
            if (operation.runId === unreadableSourceId) throw storageError(sourceRefusal);
            if (!snapshot) throw storageError('run_not_found');
            if (snapshot.run.ownerAccountId === accountId) return snapshot;
            if (snapshot.run.id !== sharedSourceId) throw storageError('run_not_found');
            return { ...snapshot, keyCensus: { ...snapshot.keyCensus, access: 'view' } };
          }
          if (operation.operation === 'invocations.list') return { invocations: [] };
          if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
          if (holdReplies) {
            simultaneousAdmissions += 1;
            if (simultaneousAdmissions === 2) bothArrived.resolve();
            await bothArrived.promise;
          }
          // Home atomically claims each Run id across Accounts. A different
          // accepted envelope or owner gets the existing typed conflict.
          if (snapshots.has(operation.runId)) throw storageError('currentness_conflict');
          const snapshot = runSnapshot();
          snapshot.run = { ...snapshot.run, id: operation.runId, ownerAccountId: accountId };
          snapshot.keyCensus = { ...snapshot.keyCensus, runId: operation.runId, ownerAccountId: accountId };
          snapshot.acceptedEnvelope = String(operation.acceptedEnvelope);
          snapshots.set(operation.runId, snapshot);
          if (holdReplies) {
            firstPublished.resolve();
            await releaseReplies.promise;
          }
          if (loseReply) {
            loseReply = false;
            throw storageError('ETIMEDOUT');
          }
          return { kind: 'created', run: snapshot.run };
        } }),
        resolveAccountId: async () => accountId,
        prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
          machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo',
        } } }),
        resolveMaterializationContext: async () => ({ effects: {
          resolveTargetAvailability: async () => true,
          resolveSessionTarget: async value => ({ address: ActionSessionAddressV1Schema.parse(value), machineId: 'machine-a' }),
          readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
        } }),
      });
      const executor = createActionExecutor({
        reviewRecords: () => records,
        artifactAction: async ({ input }) => {
          const { artifactId, revision } = ArtifactActionInputSchemasV1[ARTIFACT_GET_ACTION_ID_V1].parse(input);
          const bodyVersion = revision?.bodyVersion ?? 1;
          return { artifact: {
            artifactId, ownerAccountId: accountId, access: 'owner', publicAudience: 'none',
            header: { v: 1, title: 'Release notes', kind: PROMPT_DOC_ARTIFACT_KIND_V2 },
            body: JSON.stringify({ v: 1, markdown: `Edition ${bodyVersion}.`, createdAtMs: 1, updatedAtMs: 2 }),
            revision: { headerVersion: 1, bodyVersion }, seq: 1, createdAt: 1, updatedAt: 2,
          } };
        },
        sessionStatusGet: async ({ sessionId }) => ({ session: { id: sessionId, createdAt: 1, updatedAt: 1,
          active: true, activeAt: 1, encryption: null, path: '/repo', machineId: 'machine-a' } }),
        workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs: owner }),
      });
      const context: ActionExecutorContext = {
        surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, callerPermissionMode: 'default',
        serverId: 'home', serverIdentityId: 'home', runtimeAccountId: accountId,
        defaultSessionId: 'origin-1', defaultSessionMachineId: 'machine-a',
        externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } },
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
          'review.start': ['cli'], 'review.new_round': ['cli'], 'workflow.run.start': ['cli'],
        } }),
      };
      return { executor, context };
    };
    const author = client('account-1');
    const start = await author.executor.execute('review.start', { sessionId: 'origin-1', cwd: '/repo',
      scope: 'repository', instructions: 'Review the changes.', reviewers: [
        { kind: 'engine', engineId: 'codex' }, { kind: 'session', session: { sessionId: 'origin-1', serverId: 'home' } },
      ],
    }, author.context);
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true });
    const [source] = snapshots.values();
    if (!source) throw new Error('source_review_missing');
    source.run.state = 'succeeded';
    sharedSourceId = source.run.id;
    const expectedId = deriveWorkflowReplacementId(['review.new_round', source.run.id]);
    const read = ({ executor, context }: ReturnType<typeof client>, id: string) =>
      executor.execute('workflow.run.get', { runId: id, includeUsage: false }, context);
    const again = ({ executor, context }: ReturnType<typeof client>, id: string, scope?: 'new_commits') =>
      executor.execute('review.new_round', { runId: id, ...(scope ? { scope } : {}) }, context);

    await expect(read(author, expectedId)).resolves.toMatchObject({ ok: false, errorCode: 'run_not_found' });
    holdReplies = true;
    const concurrent = Promise.all([again(author, source.run.id), again(client('account-1'), source.run.id, 'new_commits')]);
    try {
      await Promise.race([firstPublished.promise, concurrent]);
      expect.soft(await read(author, expectedId)).toMatchObject({ ok: true, result: { run: { id: expectedId, state: 'queued' } } });
    } finally { releaseReplies.resolve(); }
    const results = await concurrent;
    holdReplies = false;
    for (const result of results) expect.soft(result).toMatchObject({ ok: true, result: { run: { id: expectedId } } });
    expect.soft([...snapshots.keys()]).toEqual([source.run.id, expectedId]);

    const guest = client('guest');
    await expect(read(guest, source.run.id)).resolves.toMatchObject({ ok: true, result: { run: { id: source.run.id } } });
    await expect(read(guest, expectedId)).resolves.toMatchObject({ ok: false, errorCode: 'run_not_found' });
    expect.soft(await again(guest, source.run.id)).toMatchObject({ ok: false, errorCode: 'currentness_conflict' });
    expect.soft([...snapshots.keys()]).toEqual([source.run.id, expectedId]);

    const continuation = snapshots.get(expectedId);
    if (!continuation) throw new Error('derived_continuation_missing');
    continuation.run.state = 'succeeded';
    await expect(read(author, expectedId)).resolves.toMatchObject({ ok: true, result: { run: { id: expectedId, state: 'succeeded' } } });
    await expect(again(client('account-1'), source.run.id)).resolves.toMatchObject({
      ok: true, result: { run: { id: expectedId, state: 'succeeded' }, admission: 'existing' },
    });
    const childId = deriveWorkflowReplacementId(['review.new_round', expectedId]);
    loseReply = true;
    await expect(again(author, expectedId)).resolves.toMatchObject({ ok: false, errorCode: 'workflow_outcome_unresolved' });
    await expect(read(author, childId)).resolves.toMatchObject({ ok: true, result: { run: { id: childId, state: 'queued' } } });
    unreadableSourceId = expectedId;
    await expect.soft(again(client('account-1'), expectedId)).resolves.toMatchObject({
      ok: true, result: { run: { id: childId }, admission: 'existing' },
    });

    const caller = { kind: 'session' as const, sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 };
    const guestTurn: ActionExecutorContext = {
      ...author.context, surface: 'agent', authority: 'account_automation',
      agentStartContext: { caller,
        baseline: { machineId: 'machine-a', directory: '/repo', configuration: { permissionMode: 'default' } },
        roles: {}, callerPermissionCeiling: 'default', ledSubtreeSessionIds: [], workDepthLimit: 4 },
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
        'review.new_round': ['agent'], 'workflow.run.start': ['agent'],
      } }),
      actionCaller: caller,
      actionRequestAttributionV1: { requestRef: 'turn', requester: { serverId: 'home', accountId: 'guest' },
        persona: { serverId: 'home', sessionId: 'origin-1' }, origin: null },
    };
    for (const refusal of [undefined, 'content_unavailable', 'storage_unavailable']) {
      unreadableSourceId = refusal === undefined ? undefined : expectedId;
      sourceRefusal = refusal ?? 'run_not_found';
      const result = await again({ executor: author.executor, context: guestTurn }, expectedId);
      expect.soft(result, `${refusal ?? 'source readable'}: ${result.ok ? 'accepted' : result.errorCode}`)
        .toMatchObject({ ok: true, result: { run: { id: childId }, admission: 'existing' } });
    }

    const child = snapshots.get(childId);
    if (!child) throw new Error('continued_review_missing');
    child.run.state = 'succeeded';
    sharedSourceId = childId;
    const guestFirstId = deriveWorkflowReplacementId(['review.new_round', childId]);
    await expect(again(guest, childId)).resolves.toMatchObject({
      ok: true, result: { run: { id: guestFirstId, ownerAccountId: 'guest' }, admission: 'created' },
    });
    await expect(again(author, childId)).resolves.toMatchObject({ ok: false, errorCode: 'currentness_conflict' });
    expect([...snapshots.keys()]).toEqual([source.run.id, expectedId, childId, guestFirstId]);

    const subject = { kind: 'document', artifactId: 'release-notes', bodyVersion: 1 };
    const reviewDocument = (then: 'report' | 'improve') => author.executor.execute('review.start', { sessionId: 'origin-1', cwd: '/repo',
      scope: 'document', subject, then, instructions: 'Review the Document.', reviewers: [
        { kind: 'engine', engineId: 'codex' }, { kind: 'session', session: { sessionId: 'origin-1', serverId: 'home' } },
      ],
    }, author.context);
    const refused = await reviewDocument('improve');
    expect.soft(refused).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect.soft(snapshots.size).toBe(4);
    const documentStart = await reviewDocument('report');
    expect(documentStart, JSON.stringify(documentStart)).toMatchObject({ ok: true });
    const documentRun = [...snapshots.values()].at(-1)!.run;
    documentRun.state = 'succeeded';
    const readEdition = async (bodyVersion: number) => {
      const next = await author.executor.execute('review.new_round',
        { runId: documentRun.id, subject: { ...subject, bodyVersion } }, author.context);
      if (!next.ok) throw new Error(JSON.stringify(next));
      const { run } = WorkflowRunStartResultV1Schema.parse(next.result);
      expect.soft(snapshots.get(run.id)?.acceptedEnvelope).toContain(`Edition ${bodyVersion}.`);
      return run.id;
    };
    const secondEdition = await readEdition(2);
    expect(await readEdition(2)).toBe(secondEdition);
    expect(await readEdition(3)).not.toBe(secondEdition);
  });

  it.each(['person', 'absent', 'forged-projection', 'expired', 'agent'] as const)(
    'retains only the authenticated person through a composed Review for contained approvals (%s)', async caller => {
    let acceptedEnvelope = '';
    let childRunId = '';
    const storageReads: string[] = [];
    const snapshots = new Map<string, ReturnType<typeof runSnapshot>>();
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') {
        storageReads.push(operation.runId);
        const snapshot = snapshots.get(operation.runId);
        if (snapshot) return snapshot;
        throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      }
      if (operation.operation === 'invocations.list') { storageReads.push('invocations.list'); return { invocations: [] }; }
      if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
      acceptedEnvelope = String(operation.acceptedEnvelope);
      childRunId = operation.runId;
      const snapshot = runSnapshot();
      snapshot.run.id = childRunId;
      snapshot.run.state = 'succeeded';
      snapshot.keyCensus.runId = childRunId;
      snapshot.acceptedEnvelope = acceptedEnvelope;
      snapshots.set(childRunId, snapshot);
      return { kind: 'created', run: snapshot.run };
    } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
        machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
        resolveSessionTarget: async value => ({ address: ActionSessionAddressV1Schema.parse(value), machineId: 'machine-a' }),
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
      } }),
    });
    const records = createInMemoryReviewRecordPortV1();
    // Home's signed admission, Account projection and storage are boundaries;
    // the public Review, its child Workflow and immutable origin stay real.
    const authorization: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'admitted-review', binding: {
      serverIdentityId: 'home', accountId: 'account-1', custodianAccountId: 'account-1',
      authentication: { kind: 'account', tokenEpoch: 0 }, machineId: 'machine-a', installationId: 'installed-machine',
      actionId: 'review.start', requestId: 'person-review', requestEnvelopeDigest: 'd'.repeat(43),
      target: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } },
    }, requesterAccountProjection: {
      accountId: caller === 'forged-projection' ? 'foreign-account' : 'account-1', serverId: 'home', accountEncryptionMode: 'plain',
      projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes }),
      isCurrent: async () => caller !== 'expired', readArtifact: async () => null,
    } };
    const automation = createActionAutomationPortV1({ accountId: 'account-1',
      seed: async () => ({ v: 1, rows: [] }), settle: async () => [] });
    const executor = createActionExecutor({ reviewRecords: () => records, actionAutomations: automation,
      sessionStatusGet: async ({ sessionId }) => ({ session: { id: sessionId, createdAt: 1, updatedAt: 1,
        active: true, activeAt: 1, encryption: null, path: '/repo', machineId: 'machine-a' } }),
      workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs: owner }),
    });
    const result = await executor.execute('review.start', { sessionId: 'origin-1', cwd: '/repo', scope: 'repository',
      sessionConfigOptionOverrides: { v: 1, updatedAt: 1, overrides: { verbosity: { value: 'low', updatedAt: 1 } } },
      instructions: 'Review without modifying files.', reviewers: [
        { kind: 'engine', engineId: 'codex', modelId: 'first-model',
          sessionConfigOptionOverrides: { v: 1, updatedAt: 2, overrides: { reasoning_effort: { value: 'high', updatedAt: 2 } } } },
        { kind: 'session', session: { sessionId: 'origin-1', serverId: 'home' } },
      ],
    }, { surface: caller === 'agent' ? 'agent' : 'cli',
      authority: caller === 'agent' ? 'account_automation' : 'present_user', actionCaller: { kind: 'host' }, callerPermissionMode: 'default',
      serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account-1', defaultSessionMachineId: 'machine-a',
      defaultSessionId: 'origin-1',
      ...(caller === 'agent' ? { sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({}),
        agentStartContext: { caller: { kind: 'session' as const, sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 },
          baseline: { machineId: 'machine-a', directory: '/repo', configuration: { permissionMode: 'read-only' as const } },
          roles: {}, callerPermissionCeiling: 'read-only' as const, ledSubtreeSessionIds: [], workDepthLimit: 4 },
      } : {}),
      ...(caller === 'absent' ? {} : { externalActionExecutionAuthorization: authorization }), externalActionTarget: authorization.binding.target,
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'review.start': ['cli', 'agent'], 'workflow.run.start': ['cli', 'agent'] } }),
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope),
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: childRunId } });
    if (opened.kind !== 'available') throw new Error('accepted_snapshot_unavailable');
    const origin = opened.content.origin;
    const confirmation = resolveApprovalRequesterConfirmationV1({ actionId: 'reviews.comments.setDisposition', input: {}, required: false,
      context: { surface: 'agent', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account-1',
        defaultSessionId: 'origin-1', actionCaller: { kind: 'workflowRun', runId: childRunId,
          authorization: opened.content.authorization,
          ...(origin?.authenticatedStarterV1 ? { authenticatedStarterV1: origin.authenticatedStarterV1 } : {}),
        } } });
    if (caller === 'person') {
      expect({ origin, confirmation }).toMatchObject({ origin: { authenticatedStarterV1: {
        requestRef: 'person-review', requester: { serverId: 'home', accountId: 'account-1' },
      } }, confirmation: { ok: true, requesterConfirmation: null } });
      const priorRunId = childRunId;
      const roundContext: ActionExecutorContext = {
        surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, callerPermissionMode: 'default',
        serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account-1', defaultSessionId: 'origin-1',
        externalActionTarget: authorization.binding.target, externalActionExecutionAuthorization: {
          ...authorization, binding: { ...authorization.binding, actionId: 'review.new_round', requestId: 'person-new-round' },
        }, actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
          'review.new_round': ['cli'], 'workflow.run.start': ['cli'],
        } }),
      };
      await expect(executor.execute('review.new_round', { runId: priorRunId, reviewerIds: ['step-1-reviewer-99'] }, roundContext))
        .resolves.toMatchObject({ ok: false, errorCode: 'review_reviewer_retry_unavailable' });
      storageReads.length = 0;
      const replay = await executor.execute('review.new_round', { runId: priorRunId, reviewerIds: ['step-1-reviewer-1'] }, roundContext);
      expect(replay, JSON.stringify(replay)).toMatchObject({ ok: true });
      expect(childRunId).not.toBe(priorRunId);
      // The Run this same press may already have started is looked up first, then its source once.
      expect(storageReads).toEqual([childRunId, priorRunId]);
      const next = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope),
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: childRunId } });
      expect(next).toMatchObject({ kind: 'available', content: { origin: { authenticatedStarterV1: {
        requestRef: 'person-new-round', requester: { serverId: 'home', accountId: 'account-1' },
      } }, inputs: { previousRoundContext: { reviewerIds: ['step-1-reviewer-1'] } } } });
      await expect(executor.execute('review.new_round', {
        runId: priorRunId, scope: 'new_commits', reviewerIds: ['step-1-reviewer-1'],
      }, roundContext)).resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
      const delta = await executor.execute('review.new_round', { runId: priorRunId, scope: 'new_commits' }, roundContext);
      expect(delta, JSON.stringify(delta)).toMatchObject({ ok: true });
      const deltaContext = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope),
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: childRunId } });
      expect(deltaContext).toMatchObject({ kind: 'available', content: { inputs: {
        previousRoundContext: { scope: 'new_commits', runId: priorRunId },
      } } });
      const writesBefore = childRunId;
      await expect(executor.execute('review.new_round', { runId: writesBefore,
        reviewers: { 'step-1-reviewer-99': { kind: 'engine', engineId: 'opencode' } } }, roundContext))
        .resolves.toMatchObject({ ok: false, errorCode: 'invalid_input' });
      expect(childRunId).toBe(writesBefore);
      const kept = await executor.execute('review.new_round', { runId: writesBefore,
        reviewers: { 'step-1-reviewer-1': { kind: 'options', options: {} } } }, roundContext);
      expect(kept, JSON.stringify(kept)).toMatchObject({ ok: true });
      const keptRound = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope),
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: childRunId } });
      if (keptRound.kind !== 'available') throw new Error('accepted_snapshot_unavailable');
      const reviewer = keptRound.content.definition.blocks
        .flatMap(block => block.kind === 'parallel' ? block.branches.flatMap(branch => branch.blocks) : [])
        .find(block => block.id === 'step-1-reviewer-1');
      expect(reviewer).toMatchObject({
        kind: 'action', actionId: 'review.start',
        input: { reviewers: { kind: 'literal', value: [{
          engineId: 'codex', sessionConfigOptionOverrides: { overrides: {
            verbosity: { value: 'low' }, reasoning_effort: { value: 'high' },
          } },
        }] } },
      });
      const changed = await executor.execute('review.new_round', { runId: priorRunId, reviewerIds: ['step-1-reviewer-1'],
        reviewers: { 'step-1-reviewer-1': { kind: 'engine', engineId: 'opencode', modelId: 'second-model' } } }, roundContext);
      expect(changed, JSON.stringify(changed)).toMatchObject({ ok: true });
      const changedRound = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope),
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: childRunId } });
      if (changedRound.kind !== 'available') throw new Error('accepted_snapshot_unavailable');
      expect(changedRound.content).toMatchObject({ workspaceTarget: opened.content.workspaceTarget,
        metadata: opened.content.metadata, origin: { originSessionId: 'origin-1' }, inputs: {
          reviewRound: opened.content.inputs.reviewRound,
          reviewInput: { instructions: 'Review without modifying files.', reviewers: [
            { kind: 'engine', engineId: 'opencode', modelId: 'second-model' }, { kind: 'session' }] },
          previousRoundContext: { runId: priorRunId, reviewerIds: ['step-1-reviewer-1'] },
        } });
      // The program itself runs the new reviewer; the engine it replaces is in no block.
      expect(JSON.stringify(changedRound.content.definition)).not.toContain('"engineId":"codex"');
      // The App prepares the round itself; the computer is asked for the start alone, under that Action's own name.
      const startRound = async (replayInput: Record<string, unknown>) => {
        const result = await executor.execute('workflow.run.start', { runId: globalThis.crypto.randomUUID(),
          source: { kind: 'inline', definition: { blocks: ['replay'] }, replay: { runId: priorRunId, intent: 'another_round', ...replayInput } },
        }, { ...roundContext, surface: 'ui', externalActionExecutionAuthorization: { ...authorization,
          binding: { ...authorization.binding, actionId: 'workflow.run.start', requestId: 'app-new-round' } },
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'workflow.run.start': ['ui'] } }) });
        const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
          envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope),
          binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: childRunId } });
        return { result, inputs: accepted.kind === 'available' ? accepted.content.inputs : null };
      };
      const appChange = await startRound({ reviewers: { 'step-1-reviewer-1': { kind: 'engine', engineId: 'opencode', modelId: 'app-model' } } });
      expect.soft(appChange, JSON.stringify(appChange.result)).toMatchObject({ result: { ok: true },
        inputs: { reviewInput: { reviewers: [{ engineId: 'opencode', modelId: 'app-model' }, { kind: 'session' }] } } });
      const appDelta = await startRound({ scope: 'new_commits' });
      expect.soft(appDelta, JSON.stringify(appDelta.result)).toMatchObject({ result: { ok: true },
        inputs: { previousRoundContext: { scope: 'new_commits' } } });
      expect.soft((await startRound({ reviewerIds: ['step-1-reviewer-99'] })).result)
        .toMatchObject({ ok: false, errorCode: 'review_reviewer_retry_unavailable' });
    } else {
      expect(origin).not.toHaveProperty('authenticatedStarterV1');
      expect(confirmation).toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
    }
  });

  it.each([
    { name: 'the owner', decidingAccountId: 'account-1', repeats: false, recorded: true },
    { name: 'another person in a shared Session', decidingAccountId: 'guest', repeats: false, recorded: false },
    { name: 'nobody for a repeated Run', decidingAccountId: undefined, repeats: true, recorded: false },
  ])('records who approved a start an Agent asked for: $name', async ({ decidingAccountId, repeats, recorded }) => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const binding = { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1' } as const;
    const prior = runSnapshot();
    prior.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { ...binding, runId }, acceptedSnapshot: { ...acceptedSnapshotResult.snapshot,
        origin: { kind: 'direct', originSessionId: 'origin-1', startApprovedBy: { accountId: 'account-1' }, invokedByOwner: true } } }));
    const admittedRunId = repeats ? '22222222-2222-4222-8222-222222222222' : runId;
    let acceptedEnvelope = '';
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (repeats && operation.operation === 'get' && operation.runId === runId) return prior;
        if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        acceptedEnvelope = String(operation.acceptedEnvelope);
        return { kind: 'created', run: { ...runSnapshot().run, id: admittedRunId } };
      } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
        machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    const input = WorkflowRunStartRequestV1Schema.parse({ runId: admittedRunId, source: { kind: 'inline', definition, ...(repeats ? { replay: { runId } } : {}) } });
    expect(await owner.execute({ actionId: 'workflow.run.start', input, context: { surface: 'agent', authority: 'account_automation',
      actionCaller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 }, defaultSessionId: 'origin-1',
      runtimeAccountId: 'account-1', callerPermissionMode: 'default', actionRequestId: 'request',
      sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({ permissionCeiling: 'default' }),
      agentStartContext: { caller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine-a', directory: '/repo', configuration: { permissionMode: 'default',
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } } },
        roles: {}, callerPermissionCeiling: 'default', ledSubtreeSessionIds: [], workDepthLimit: 4 },
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } },
      ...(decidingAccountId ? { approvedActionReplay: { artifactId: 'question' }, presentUserApproval: { artifactId: 'question',
        actionId: 'workflow.run.start', requestId: 'request', decidingAccountId,
        inputDigest: computeActionInputApprovalDigestV1('workflow.run.start', input) } } : {}) } })).toMatchObject({ admission: 'created' });
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope), binding: { ...binding, runId: admittedRunId } });
    if (opened.kind !== 'available') throw new Error('accepted_snapshot_unavailable');
    expect(opened.content.origin?.startApprovedBy).toEqual(recorded ? { accountId: 'account-1' } : undefined);
    expect(opened.content.origin).not.toHaveProperty('invokedByOwner');
  });

  it.each(['Weigh the harvest', undefined])('names a deleted called Workflow on a fresh start (%s)', async (name) => {
    const childId = '33333333-3333-4333-8333-333333333333';
    const newRunId = '22222222-2222-4222-8222-222222222222';
    const blockId = 'weigh-harvest';
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const parent = WorkflowDefinitionV1Schema.parse({ ...definition, blocks: [
      { kind: 'workflow', id: blockId, name, workflowRef: childId, input: {} },
    ] });
    let childExists = true;
    const admittedRunIds: string[] = [];
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        admittedRunIds.push(operation.runId);
        return { kind: 'created', run: { ...runSnapshot().run, id: operation.runId } };
      } }),
      definitions: { get: async () => ({ definitionId: 'def-1', revision, definition: parent,
        metadata: { title: 'Look after the bed' } }) },
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
        machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo',
      } } }),
      resolveMaterializationContext: async () => ({ effects: {
        readWorkflowDefinition: async ref => childExists && ref.kind === 'artifact' && ref.artifactId === childId
          ? { definition, sourceKey: childId } : null,
        resolveTargetAvailability: async () => true,
      } }),
    });
    const unexpected = (): never => { throw new Error('unexpected_artifact_operation'); };
    const definitions = createWorkflowDefinitionActions({
      encodeListCursor: unexpected, assertDefinitionWriteAllowed: unexpected,
      artifactStore: { read: unexpected, list: unexpected, create: unexpected, update: unexpected, delete: unexpected },
    });
    const executor = createActionExecutor({
      workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions, runs: owner }),
    });
    const project = { machineId: 'machine-a', directory: '/repo' };
    const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine', machineId: project.machineId, project } };
    const source = { kind: 'saved' as const, definitionId: 'def-1', revision };
    await expect(executor.execute('workflow.run.start', { runId, source }, context)).resolves.toMatchObject({
      ok: true, result: { admission: 'created' },
    });

    childExists = false;
    const refusal = await executor.execute('workflow.run.start', { runId: newRunId, source }, context);
    expect(admittedRunIds).toEqual([runId]);
    expect(refusal).toMatchObject({
      ok: false, errorCode: 'source_unavailable', effectAttempted: false,
      details: { blockId, blockTitle: name ?? blockId },
    });
  });

  it('repeats a changed Run with chosen steps only as they were shown and where they can be read', async () => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const binding = { v: 1, accountId: 'account-1' } as const;
    const newRunId = '22222222-2222-4222-8222-222222222222';
    const other = { ...definition, blocks: definition.blocks.map(block => block.kind === 'step'
      ? { ...block, document: { text: 'Harmless work', references: [], attachments: [] } } : block) };
    const caller = { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 } as const;
    const repeat = async (scenario: Readonly<{ from: string | null; asks: string | null; submitted?: typeof definition; missingChild?: true }>) => {
      if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
      const saved = acceptedSnapshotResult.snapshot;
      const withChild: typeof definition = { ...saved.authoredDefinition, blocks: [...saved.authoredDefinition.blocks,
        { kind: 'workflow', id: 'missing-child', name: 'Named retained child', workflowRef: 'builtin:missing-child', input: {} }] };
      const prior = { ...runSnapshot(), acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { ...binding, purpose: 'accepted_snapshot', runId }, acceptedSnapshot: scenario.missingChild ? { ...saved, definition: withChild, authoredDefinition: withChild } : saved })),
      checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
        mode: 'plain', binding: { ...binding, purpose: 'checkpoint', runId },
        checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: '33333333-3333-4333-8333-333333333333', nextSequence: '2',
          definitionRevision: 1, frontier: { nextBlockOrdinal: 1, paused: false } } })) };
      prior.run = WorkflowRunSummaryV1Schema.parse({ ...prior.run, state: 'succeeded', workflowCustodyState: 'settled', finishedAt: prior.run.updatedAt,
        origin: { kind: 'direct', ...(scenario.from ? { originSessionId: scenario.from } : {}) } });
      let acceptedEnvelope = '';
      const prepareWorkspace = vi.fn(async () => ({ ok: true as const, workspaceTarget: { project: {
        machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }));
      const owner = createWorkflowAccountRunActionOwner({
        ...ownerDeps({ execute: async operation => {
          if (operation.operation === 'get' && operation.runId === runId) return prior;
          if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
          if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
          acceptedEnvelope = String(operation.acceptedEnvelope);
          return { kind: 'created', run: { ...runSnapshot().run, id: newRunId } };
        } }),
        sessionRead: async ({ sessionIds }) => createSessionMembershipReadFixture(sessionIds, ['origin-1']),
        prepareWorkspace,
        resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      });
      const input = WorkflowRunStartRequestV1Schema.parse({ runId: newRunId,
        source: { kind: 'inline', definition: scenario.submitted ?? definition, replay: { runId, steps: 'first' } } });
      const context: ActionExecutorContext = { surface: 'agent', authority: 'account_automation', serverId: 'home',
        actionCaller: caller, defaultSessionId: 'origin-1', runtimeAccountId: 'account-1', callerPermissionMode: 'default', actionRequestId: 'request',
        sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({ permissionCeiling: 'default' }),
        agentStartContext: { caller, baseline: { machineId: 'machine-a', directory: '/repo', configuration: { permissionMode: 'default',
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } } },
        roles: {}, callerPermissionCeiling: 'default', ledSubtreeSessionIds: [], workDepthLimit: 4 },
        externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } },
        ...(scenario.asks ? { actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({ requestRef: 'turn',
          requester: { serverId: 'home', accountId: scenario.asks }, persona: { serverId: 'home', sessionId: 'origin-1' }, origin: null }) } : {}) };
      const approved: ActionExecutorContext = scenario.asks ? context : { ...context, approvedActionReplay: { artifactId: 'question' },
        presentUserApproval: { artifactId: 'question', actionId: 'workflow.run.start', requestId: 'request', decidingAccountId: 'account-1',
          inputDigest: computeActionInputApprovalDigestV1('workflow.run.start', input) } };
      let failure: unknown;
      const outcome = await owner.execute({ actionId: 'workflow.run.start', input, context: approved })
        .then(() => 'started', (error: unknown) => { failure = parseActionExecuteFailure(error); return readActionErrorCodeV1(error); });
      const opened = acceptedEnvelope ? openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope), binding: { ...binding, purpose: 'accepted_snapshot', runId: newRunId } }) : undefined;
      const accepted = opened?.kind === 'available' ? opened.content : undefined;
      return { outcome, failure, workspaceCalls: prepareWorkspace.mock.calls.length, steps: accepted?.authoredDefinition, approvedBy: accepted?.origin?.startApprovedBy?.accountId,
        shown: scenario.asks ? undefined : (await owner.prepareStartApproval({ actionId: 'workflow.run.start', input, context }, {})).approvalPreview };
    };
    const shown = { actionArgs: { source: { definition } } };
    expect(await repeat({ from: 'origin-1', asks: null })).toMatchObject({ outcome: 'started', steps: definition, approvedBy: 'account-1', shown });
    const swapped = await repeat({ from: 'origin-1', asks: null, submitted: other });
    expect(swapped).toMatchObject({ outcome: 'started', steps: definition, shown });
    expect(swapped.approvedBy).toBeUndefined();
    expect(await repeat({ from: 'origin-1', asks: 'guest' })).toMatchObject({ outcome: 'started', steps: definition });
    const missing = await repeat({ from: 'origin-1', asks: 'guest', missingChild: true });
    expect(missing).toMatchObject({ outcome: 'source_unavailable', workspaceCalls: 0, steps: undefined });
    expect(WorkflowActionFailureV1Schema.parse(missing.failure)).toMatchObject({
      errorCode: 'source_unavailable', effectAttempted: false,
      details: { blockId: 'missing-child', blockTitle: 'Named retained child' },
    });
    for (const from of ['other-session', null]) {
      expect(await repeat({ from, asks: 'guest' }), String(from)).toMatchObject({ outcome: 'permission_denied', steps: undefined });
    }
  });

  it.each(['person', 'replay-person', 'replay-autonomous', 'replay-attributed', 'autonomous', 'wire-only', 'revoked'] as const)('records only the authenticated direct person starter (%s)', async caller => {
    let acceptedEnvelope = '';
    const replay = caller === 'replay-person' || caller === 'replay-autonomous' || caller === 'replay-attributed';
    const admittedRunId = replay ? '22222222-2222-4222-8222-222222222222' : runId;
    const prior = runSnapshot();
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const priorCause = { requestRef: 'prior-person', requester: { serverId: 'home', accountId: 'prior-requester' },
      persona: { serverId: 'home', sessionId: 'origin-1' }, origin: null };
    const currentCause = { ...priorCause, requestRef: 'current-input', requester: { serverId: 'home', accountId: 'account-1' } };
    const priorSettings = ActionsSettingsV1Schema.parse({ v: 1 });
    const currentSettings = ActionsSettingsV1Schema.parse({ v: 1, actions: { 'discussion.invite': { approvalRequiredSurfaces: ['ui'] } } });
    const personalTask = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task-exact') };
    const expectedTask = { ...personalTask, collisionScope: 'account:prior-requester' };
    const acceptedRuns = new Map<string, ReturnType<typeof runSnapshot>>();
    const subjectIndexes = new Map<string, WorkflowRunTriageSubjectIndexV1>();
    prior.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: { ...acceptedSnapshotResult.snapshot, ...(caller === 'replay-person' ? { subject: personalTask } : {}),
        origin: { kind: 'direct', originSessionId: 'origin-1',
        authenticatedStarterV1: { requestRef: 'prior-person', requester: priorCause.requester },
        actionPolicy: { surface: 'cli', authority: 'present_user', actionsSettings: priorSettings },
        actionRequestAttributionV1: priorCause } },
    }));
    if (replay) acceptedRuns.set(runId, prior);
    if (caller === 'replay-person') subjectIndexes.set(runId, projectTriageEntryAutomationSubjectV1('home', expectedTask));
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') {
          const stored = acceptedRuns.get(String(operation.runId));
          if (stored) return stored;
          throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        }
        if (operation.operation === 'list') {
          const index = WorkflowRunTriageSubjectIndexV1Schema.parse(operation.subjectIndex);
          const runs = [...acceptedRuns.values()].filter(({ run }) => subjectIndexes.get(run.id)?.subjectKey === index.subjectKey);
          return { runs: runs.map(snapshot => snapshot.run),
            displayEnvelopesByRunId: Object.fromEntries(runs.map(snapshot => [snapshot.run.id, snapshot.displayEnvelope])),
            keyCensusByRunId: Object.fromEntries(runs.map(snapshot => [snapshot.run.id, snapshot.keyCensus])) };
        }
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        const id = String(operation.runId);
        if (acceptedRuns.has(id)) throw Object.assign(new Error('currentness_conflict'), { code: 'currentness_conflict' });
        acceptedEnvelope = String(operation.acceptedEnvelope);
        const snapshot = runSnapshot();
        const stored = { ...snapshot, acceptedEnvelope, displayEnvelope: String(operation.displayEnvelope), run: { ...snapshot.run, id },
          keyCensus: { ...snapshot.keyCensus, runId: id } };
        acceptedRuns.set(id, stored);
        if (operation.subjectIndex !== undefined) {
          subjectIndexes.set(id, WorkflowRunTriageSubjectIndexV1Schema.parse(operation.subjectIndex));
        }
        return { kind: 'created', run: stored.run };
      } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
        machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    // Home authentication and private Account I/O are system boundaries. The
    // actual admission, immutable snapshot producer and strict reader stay real.
    const proof: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'home-admitted-root', binding: {
      serverIdentityId: 'home', accountId: 'account-1', custodianAccountId: 'account-1',
      authentication: { kind: 'account', tokenEpoch: 0 }, machineId: 'machine-a', installationId: 'installed-machine',
      actionId: 'workflow.run.start', requestId: 'person-start', requestEnvelopeDigest: 'd'.repeat(43),
      target: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } },
    }, ...(caller === 'wire-only' ? {} : { requesterAccountProjection: {
      accountId: 'account-1', serverId: 'local-home-profile', accountEncryptionMode: 'plain',
      projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes }),
      isCurrent: async () => caller !== 'revoked', readArtifact: async () => null,
    } }) };
    const context: ActionExecutorContext = { surface: 'ui',
      authority: caller === 'autonomous' || caller === 'replay-autonomous' ? 'account_automation' : 'present_user',
      actionCaller: { kind: 'host' }, callerPermissionMode: 'default', externalActionExecutionAuthorization: proof,
      externalActionTarget: proof.binding.target, ...(replay ? { defaultSessionId: 'origin-1', actionsSettings: currentSettings } : {}),
      ...(caller === 'replay-attributed' ? { actionRequestAttributionV1: currentCause } : {}) };
    const start = (id: string, replayRunId?: string) => owner.execute({
      actionId: 'workflow.run.start', context, input: WorkflowRunStartRequestV1Schema.parse({
        runId: id, source: { kind: 'inline', definition, ...(replayRunId ? { replay: { runId: replayRunId } } : {}) },
      }),
    });
    const result = await start(admittedRunId, replay ? runId : undefined);
    expect(result).toMatchObject({ admission: 'created' });
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope),
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: admittedRunId } });
    if (opened.kind !== 'available') throw new Error('accepted_snapshot_unavailable');
    expect(opened.content.origin).toEqual(caller === 'person' || caller === 'replay-person'
      ? expect.objectContaining({ authenticatedStarterV1: { requestRef: 'person-start',
        requester: { serverId: 'home', accountId: 'account-1' } } })
      : expect.not.objectContaining({ authenticatedStarterV1: expect.anything() }));
    if (replay) {
      if (caller === 'replay-attributed') expect(opened.content.origin).toMatchObject({ actionRequestAttributionV1: currentCause });
      else expect(opened.content.origin).not.toHaveProperty('actionRequestAttributionV1');
      expect(opened.content.origin).toMatchObject({ kind: 'direct', originSessionId: 'origin-1' });
      // A person who presses "Run again" gets the approvals they chose for where they press.
      expect(opened.content.origin?.actionPolicy).toMatchObject(caller === 'replay-person'
        ? { surface: 'ui', actionsSettings: currentSettings } : { surface: 'cli', actionsSettings: priorSettings });
      expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        envelope: parseWorkflowStoredContentEnvelopeV1(prior.acceptedEnvelope),
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId } }))
        .toMatchObject({ kind: 'available', content: { origin: { actionRequestAttributionV1: priorCause } } });
    }
    if (caller === 'replay-person') {
      const readSubject = async (id: string) => WorkflowRunGetResultV1Schema.parse(await owner.execute({
        actionId: 'workflow.run.get', input: { runId: id, includeUsage: false }, context,
      })).acceptedContext;
      await expect(readSubject(runId)).resolves.toMatchObject({ subject: expectedTask });
      await expect(readSubject(admittedRunId)).resolves.toMatchObject({ subject: expectedTask });
      expect(opened.content.subject).toEqual(expectedTask);
      await expect(start(admittedRunId, runId)).resolves.toMatchObject({ admission: 'existing' });
      const repeatedRunId = '33333333-3333-4333-8333-333333333333';
      await expect(start(repeatedRunId, admittedRunId)).resolves.toMatchObject({ admission: 'created' });
      await expect(readSubject(repeatedRunId)).resolves.toMatchObject({ subject: expectedTask });
      const listSubject = async (collisionScope: string) => WorkflowActionOutputSchemasV1['workflow.run.list'].parse(await owner.execute({
        actionId: 'workflow.run.list', input: WorkflowActionInputSchemasV1['workflow.run.list'].parse({ subject: { ...expectedTask, collisionScope } }), context,
      })).runs.map(run => run.id).sort();
      await expect(listSubject(expectedTask.collisionScope)).resolves.toEqual([runId, admittedRunId, repeatedRunId]);
      await expect(listSubject('personal')).resolves.toEqual([]);
      await expect(listSubject('account:account-1')).resolves.toEqual([]);

      // Repeating your own Run for your own Task stays in that Task's list.
      const ownRunId = '44444444-4444-4444-8444-444444444444';
      const storedReplay = acceptedRuns.get(admittedRunId)!;
      acceptedRuns.set(ownRunId, { ...storedReplay, run: { ...storedReplay.run, id: ownRunId },
        keyCensus: { ...storedReplay.keyCensus, runId: ownRunId },
        ...sealWorkflowRunAcceptedEnvelopesV1({ mode: 'plain', accountId: 'account-1', runId: ownRunId,
          acceptedSnapshot: { ...opened.content, subject: personalTask },
        }) });
      subjectIndexes.set(ownRunId, projectTriageEntryAutomationSubjectV1('home', { ...personalTask, collisionScope: 'account:account-1' }));
      const ownRepeatId = '55555555-5555-4555-8555-555555555555';
      await expect(start(ownRepeatId, ownRunId)).resolves.toMatchObject({ admission: 'created' });
      await expect(listSubject('personal')).resolves.toEqual([ownRunId, ownRepeatId]);
    }
    expect(WorkflowRunStartRequestV1Schema.safeParse({ runId, source: { kind: 'inline', definition },
      authenticatedStarterV1: { requestRef: 'forged', requester: { serverId: 'home', accountId: 'victim' } } }).success).toBe(false);
  });

  it.each([
    { name: 'a limited token and a step it sends that starts a Session', limited: true, step: true, own: true, accepted: false },
    { name: 'a limited token and a Workflow its person saved', limited: true, step: true, own: true, accepted: true, saved: {} },
    { name: 'a limited token and a saved Workflow that runs without a Session', limited: true, step: true, own: true, accepted: true, saved: {}, background: true },
    { name: 'a limited token that fills in a field of a saved Workflow', limited: true, step: true, own: true, accepted: true, saved: { inputs: { topic: 'Mine' } } },
    { name: 'a limited token that changes a role of a saved Workflow', limited: true, step: true, own: true, accepted: false,
      saved: { roleOverrides: [{ roleId: 'writer', engine: { agentTargetKey: 'happier.agent.test/test', modelId: 'other' } }] } },
    { name: 'a limited token and a background step', limited: true, step: true, own: true, accepted: false, background: true },
    { name: 'a limited token and no Agent step', limited: true, step: false, own: true, accepted: true },
    { name: 'a limited token and steps that continue the Session it came from', limited: true, step: true, own: true, accepted: true, continues: true },
    { name: 'a full token and a step that starts a Session', limited: false, step: true, own: true, accepted: true },
    { name: 'a limited token on another person’s computer', limited: true, step: true, own: false, accepted: true },
  ])('decides at the start for $name', async ({ limited, step, own, accepted, background, continues, saved }) => {
    const grant = limited ? { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['workflow.run.start' as const] }, approve: false }
      : API_TOKEN_FULL_GRANT_V1;
    const token = { accountId: 'account-1', principalId: 'account-1', credentialId: 'token-1' };
    const root: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'token-root', binding: { serverIdentityId: 'home', ...token, grant,
      custodianAccountId: own ? 'account-1' : 'machine-owner', machineId: 'machine-a', installationId: 'installed-machine',
      actionId: 'workflow.run.start', requestId: 'token-start', requestEnvelopeDigest: 'd'.repeat(43),
      target: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } } };
    const admitted: unknown[] = [];
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        admitted.push(operation.runId);
        return { kind: 'created', run: runSnapshot().run };
      } }),
      definitions: { get: async () => ({ definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Work' },
        definition: { ...definition, inputs: [{ name: 'topic', valueType: 'json', required: false }],
          ...(saved && 'roleOverrides' in saved ? { defaults: { roleId: 'writer' }, roles: [{ roleId: 'writer', name: 'Writer', instructions: roleInstructionsFromTextV1('Write carefully'),
            engine: { agentTargetKey: 'happier.agent.test/test', modelId: 'pinned' }, runsAs: { kind: 'session' }, workspaceWrites: 'allow', secondOpinion: 'off' }] } : {}) } }) },
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
        machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    const outcome = await owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({ runId, ...saved,
      source: saved ? { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 } } : { kind: 'inline', definition: continues ? { ...definition, blocks: [
        { ...definition.blocks[0], id: 'ask', execution: { conversation: { kind: 'origin_session' } } },
        { ...definition.blocks[0], id: 'again', execution: { conversation: { kind: 'from_step', producer: { blockId: 'ask', scope: { kind: 'current' } } } } },
      ] } : step ? definition
        : { version: 1, blocks: [{ kind: 'wait', id: 'wait', document: { text: 'Continue' } }] } },
      ...(background ? { executionTarget: { kind: 'detached_run' } } : {}),
    }), context: { surface: 'api', authority: 'account_automation', actionCaller: { kind: 'host' }, callerPermissionMode: 'default', ...(continues ? { defaultSessionId: 'origin-1' } : {}),
      externalActionCredential: { ...token, grant }, externalActionExecutionAuthorization: root, externalActionTarget: root.binding.target },
    }).catch((error: unknown) => normalizeWorkflowActionThrownError(error));
    if (accepted) expect(outcome).toMatchObject({ admission: 'created' });
    else expect(outcome).toMatchObject({ ok: false, errorCode: 'run_access_denied', effectAttempted: false,
      details: { reason: 'run_agent_start_not_granted' } });
    expect(admitted).toHaveLength(accepted ? 1 : 0);
  });

  it.each(['created', 'existing', 'refused'] as const)('tells the host what a %s start leaves for the follow-ups of its Run', async outcome => {
    const kept = new Map<string, string | undefined>();
    const root: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'token-root', binding: { serverIdentityId: 'home',
      accountId: 'account-1', principalId: 'account-1', credentialId: 'token-1', grant: API_TOKEN_FULL_GRANT_V1,
      custodianAccountId: 'account-1', machineId: 'machine-a', installationId: 'installed-machine',
      actionId: 'workflow.run.start', requestId: 'token-start', requestEnvelopeDigest: 'd'.repeat(43),
      target: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } } };
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        // The computer may claim the Run before this reply arrives.
        expect(kept.get(runId)).toBe('token-root');
        if (outcome === 'refused') throw Object.assign(new Error('run_access_denied'), { code: 'run_access_denied' });
        return { kind: outcome, run: runSnapshot().run };
      } }),
      keepRunFollowUpContent: ({ runId: admittedRunId, accepted, authorization }) => {
        expect(accepted.authoredDefinition).toEqual(definition);
        kept.set(admittedRunId, authorization?.token);
        return () => { kept.delete(admittedRunId); };
      },
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
        machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    const started = owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({ runId,
      source: { kind: 'inline', definition } }), context: { surface: 'api', authority: 'account_automation', actionCaller: { kind: 'host' },
      callerPermissionMode: 'default', externalActionExecutionAuthorization: root, externalActionTarget: root.binding.target } });
    if (outcome === 'refused') await expect(started).rejects.toMatchObject({ code: 'run_access_denied' });
    else await expect(started).resolves.toMatchObject({ admission: outcome });
    expect([...kept.keys()]).toEqual(outcome === 'created' ? [runId] : []);
  });

  it.each(['agent', 'ui', 'signed nested agent'] as const)('admits an unprivileged Wait-only run for a read-only %s caller without widening its stamped ceiling', async scenario => {
    const surface = scenario === 'ui' ? 'ui' : 'agent';
    const signed = scenario === 'signed nested agent';
    const sessionCaller = { kind: 'session' as const, sessionId: 'origin-1', starterDepth: signed ? 1 : 0, turnDepth: signed ? 2 : 0 };
    const causalPermissionAuthority = { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'read-only' as const };
    const externalActionTarget = { kind: 'machine' as const, machineId: 'machine-a',
      project: { machineId: 'machine-a', directory: '/repo' } };
    // The Home transport has already authenticated this exact Session turn and source installation.
    const homeReceipt: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'home-admitted-agent-start', binding: {
      serverIdentityId: 'home', accountId: 'account-1', custodianAccountId: 'account-1',
      authentication: { kind: 'account', tokenEpoch: 0 }, machineId: 'machine-a', installationId: 'installed-machine',
      actionId: 'workflow.run.start', requestId: 'nested-agent-start', requestEnvelopeDigest: 'd'.repeat(43),
      target: externalActionTarget, sessionActionSource: { machineId: 'machine-a', installationId: 'installed-machine' },
      sessionActionOrigin: { v: 1, caller: sessionCaller, sourceTurnId: 'origin-turn-2', sourceInputId: 'origin-input-2',
        callerPermissionMode: 'default', causalPermissionAuthority, requestId: 'nested-agent-start' },
    } };
    let acceptedEnvelope: string | undefined;
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        acceptedEnvelope = String(operation.acceptedEnvelope);
        return { kind: 'created', run: runSnapshot().run };
      } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
        machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    const result = await owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({
      runId, source: { kind: 'inline', definition: { version: 1,
        blocks: [{ kind: 'wait', id: 'wait', document: { text: 'Continue' } }] } },
    }), context: {
      surface, authority: surface === 'ui' ? 'present_user' : 'account_automation', callerPermissionMode: signed ? 'default' : 'read-only',
      ...(signed ? { actionCaller: sessionCaller, defaultSessionId: sessionCaller.sessionId, causalPermissionAuthority,
        externalActionExecutionAuthorization: homeReceipt } : {}),
      sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({}),
      agentStartContext: { caller: sessionCaller,
        baseline: { machineId: 'machine-a', directory: '/repo', configuration: { permissionMode: 'read-only' } },
        roles: {}, callerPermissionCeiling: 'read-only', ledSubtreeSessionIds: [], workDepthLimit: 4 },
      externalActionTarget,
    } });
    expect(result).toMatchObject({ admission: 'created', run: { id: runId } });
    const envelope = acceptedEnvelope && parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope);
    expect(envelope).toBeTruthy();
    if (!envelope) throw new Error('accepted_envelope_missing');
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain', envelope,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId } });
    expect(opened).toMatchObject({ kind: 'available', content: {
      authorization: { admittedPermissionCeiling: 'read-only',
        ...(signed ? { principal: { kind: 'session', sessionId: sessionCaller.sessionId } } : {}) },
      workDepth: signed ? 3 : surface === 'agent' ? 1 : 0,
      ...(signed ? { origin: { kind: 'direct', originSessionId: sessionCaller.sessionId } } : {}),
    } });
  });

  it.each(['catalog', 'inline'] as const)('binds Discussion list outcomes only to an accepted builtin catalog source (%s)', async kind => {
    let admitted: Readonly<Record<string, unknown>> | undefined;
    const discussion = { serverId: 'home', discussionId: 'discussion-1' };
    const participants = ['first', 'second'].map(sessionId => ({ kind: 'session' as const, session: { serverId: 'home', sessionId } }));
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        admitted = operation;
        return { kind: 'created', run: runSnapshot().run };
      } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
        machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveDiscussionOrigin: async () => ({ discussion, messageId: 'question', throughSeq: 1 }),
      resolveMaterializationContext: async () => ({ effects: {
        resolveTargetAvailability: async () => true,
        resolveSessionTarget: async address => ({ address, machineId: 'machine-a' }),
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
      } }),
    });
    await owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({ runId,
      source: kind === 'catalog' ? { kind, workflow: 'builtin:fresh-opinions' } : { kind, definition: FRESH_OPINIONS_WORKFLOW_V1 },
      inputs: { question: 'Private question', participants }, origin: { kind: 'discussion', discussion, addressingMessageId: 'question' },
      onComplete: { kind: 'originating_discussion' },
    }), context: { surface: 'ui', authority: 'present_user', serverId: 'home', callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } } });
    expect(admitted).toBeDefined();
    expect(admitted?.discussionRoundPattern).toEqual(kind === 'catalog' ? 'fresh_opinions' : undefined);
    expect(admitted?.discussionRound).toBeUndefined();
  });
  it.each(['mixed', 'mixed_ceiling', 'allowed', 'inaccessible'] as const)(
    'admits an agent Panel through the real Action path with %s authority', async scenario => {
      const target = { kind: 'agent' as const, identity: { pluginId: 'external.agent', localId: 'planner' } };
      const operations: string[] = [];
      let committed: ReturnType<typeof runSnapshot> | undefined;
      const owner = createWorkflowAccountRunActionOwner({
        ...ownerDeps({ execute: async operation => {
          operations.push(String(operation.operation));
          if (operation.operation === 'get') {
            if (scenario === 'inaccessible') throw Object.assign(new Error('forbidden'), {
              response: { status: 403, data: { error: 'run_access_denied' } },
            });
            if (committed) return committed;
            throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
          }
          if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
          committed = { ...runSnapshot(), acceptedEnvelope: String(operation.acceptedEnvelope) };
          return { kind: 'created', run: committed.run };
        } }),
        prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
          machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
        resolveMaterializationContext: async () => ({
          roleSelection: { defaultEngine: { agentTargetKey: 'agent:external.agent/planner' },
            availableAgentTargetKeys: ['agent:external.agent/planner'] },
          effects: { resolveTargetAvailability: async () => true,
            readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) },
        }),
      });
      const unused = (): never => { throw new Error('inline_start_must_not_write_a_definition'); };
      const definitions = createWorkflowDefinitionActions({ encodeListCursor: unused, assertDefinitionWriteAllowed: unused,
        artifactStore: { read: unused, list: unused, create: unused, update: unused, delete: unused } });
      const executor = createActionExecutor({ workflowAction: createWorkflowActionExecutor({ definitions, runs: owner,
        isWorkflowFeatureEnabled: () => true }) });
      const authored = { version: 1 as const, defaults: {},
        inputs: [{ name: 'engines', valueType: 'json' as const, required: false }],
        blocks: [
          { kind: 'loop' as const, id: 'planners', onlyWhen: { kind: 'exists' as const, value: { kind: 'input' as const, name: 'engines' } },
            repetition: { kind: 'items' as const, items: { kind: 'input' as const, name: 'engines' },
              execution: 'parallel' as const, failurePolicy: 'collect_outcomes' as const },
            body: [{ kind: 'action' as const, id: 'plan', actionId: 'subagents.plan.start', input: {
              target: { kind: 'literal' as const, value: { kind: 'detached' } },
              backendTargetKeys: { kind: 'list' as const, items: [{ kind: 'item' as const, field: 'value' as const }] },
              instructions: { kind: 'literal' as const, value: 'Plan only' },
              permissionMode: { kind: 'literal' as const, value: 'read_only' },
            } }] },
          { kind: 'step' as const, id: 'synthesis', document: { text: 'Synthesize', references: [], attachments: [] },
            execution: { roleId: 'planner', executionTarget: { kind: 'detached_run' as const },
              permissionMode: scenario.startsWith('mixed') ? 'yolo' : 'read-only' } },
        ] };
      const context: ActionExecutorContext = {
        surface: 'agent', authority: 'account_automation', callerPermissionMode: 'default', defaultSessionId: 'origin-1',
        actionCaller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 },
        sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({
          permissionCeiling: scenario === 'mixed_ceiling' ? null : 'default' }),
        agentStartContext: { caller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 },
          baseline: { machineId: 'machine-a', directory: '/repo', configuration: { agentTarget: target, permissionMode: 'default' } },
          roles: {}, callerPermissionCeiling: 'default', ledSubtreeSessionIds: [], workDepthLimit: 4 },
        externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } },
      };
      const result = await executor.execute('workflow.run.start', { runId,
        source: { kind: 'inline', definition: authored }, onComplete: { kind: 'originating_session' } }, context);
      if (scenario === 'allowed') {
        expect(result).toMatchObject({ ok: true, result: { admission: 'created' } });
        expect(committed).toBeDefined();
      } else {
        expect(result).toMatchObject({ ok: false,
          errorCode: scenario.startsWith('mixed') ? 'definition_exceeds_authority' : 'run_access_denied' });
        if (scenario.startsWith('mixed')) expect(result).toMatchObject({ details: {
          code: 'definition_exceeds_authority', blockId: 'synthesis',
          cause: { code: scenario === 'mixed' ? 'policy_denied_field' : 'permission_exceeds_ceiling' },
        } });
        expect(committed).toBeUndefined();
        expect(operations).toEqual(['get']);
      }
    });

  it.each([
    ['fix', 'read-only', false], ['report', 'read-only', true], ['fix', 'default', true],
  ] as const)('lets an Agent start a Review with then "%s" from a %s turn: %s', async (then, permission, allowed) => {
    let committed: ReturnType<typeof runSnapshot> | undefined;
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') {
          if (committed) return committed;
          throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        }
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        committed = { ...runSnapshot(), acceptedEnvelope: String(operation.acceptedEnvelope) };
        return { kind: 'created', run: committed.run };
      } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
        machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
        resolveSessionTarget: async value => ({ address: typeof value === 'string' ? { serverId: 'home', sessionId: value } : value, machineId: 'machine-a' }),
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } }),
    });
    const unused = (): never => { throw new Error('inline_start_must_not_write_a_definition'); };
    const definitions = createWorkflowDefinitionActions({ encodeListCursor: unused, assertDefinitionWriteAllowed: unused,
      artifactStore: { read: unused, list: unused, create: unused, update: unused, delete: unused } });
    const executor = createActionExecutor({ workflowAction: createWorkflowActionExecutor({ definitions, runs: owner,
      isWorkflowFeatureEnabled: () => true }) });
    const result = await executor.execute('workflow.run.start', { runId, source: { kind: 'inline', definition: { version: 1, defaults: {}, blocks: [
      { kind: 'action', id: 'review', actionId: 'review.start', input: { then: { kind: 'literal', value: then },
        sessionId: { kind: 'literal', value: 'origin-1' }, instructions: { kind: 'literal', value: 'Review once' },
        reviewers: { kind: 'literal', value: ['one', 'two'].map(name => ({ kind: 'engine', engineId: `agent:external.agent/${name}` })) } } },
    ] } } }, {
      surface: 'agent', authority: 'account_automation', serverId: 'home', callerPermissionMode: permission, defaultSessionId: 'origin-1',
      actionCaller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 },
      sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({}),
      agentStartContext: { caller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine-a', directory: '/repo', configuration: { permissionMode: permission } },
        roles: {}, callerPermissionCeiling: permission, ledSubtreeSessionIds: [], workDepthLimit: 4 },
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } },
    });
    expect(result, JSON.stringify(result)).toMatchObject(allowed ? { ok: true, result: { admission: 'created' } }
      : { ok: false, errorCode: 'permission_exceeds_ceiling' });
    expect(committed !== undefined).toBe(allowed);
  });

  it('names an untitled accepted built-in without definition reads or rewriting accepted metadata', async () => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    let metadata: { title: string } | null = null;
    const operations: string[] = [];
    const stored = () => ({ ...runSnapshot(), ...sealWorkflowRunAcceptedEnvelopesV1({
      mode: 'plain', accountId: 'account-1', runId,
      acceptedSnapshot: { ...acceptedSnapshotResult.snapshot,
        source: { kind: 'catalog', ref: 'builtin:fresh-opinions', version: 1 }, metadata },
    }) });
    const deps = ownerDeps({ execute: async operation => {
      operations.push(operation.operation);
      const snapshot = stored();
      if (operation.operation === 'list') return { runs: [snapshot.run],
        displayEnvelopesByRunId: { [runId]: snapshot.displayEnvelope },
        keyCensusByRunId: { [runId]: snapshot.keyCensus } };
      if (operation.operation === 'get') return snapshot;
      if (operation.operation === 'invocations.list') return { invocations: [] };
      throw new Error('unexpected_storage_operation');
    } });
    const owner = createWorkflowAccountRunActionOwner({ ...deps,
      definitions: { get: async () => { throw new Error('a_run_name_must_not_read_a_definition'); } } });
    expect(await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} }))
      .toMatchObject({ metadataByRunId: { [runId]: { kind: 'available', value: { title: 'Fresh opinions' } } } });
    expect(operations).toEqual(['list']);
    const detail = await owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: {} });
    expect(detail.acceptedContext.metadata).toBeUndefined();
    expect(detail.acceptedContext.source).toMatchObject({ kind: 'catalog', ref: 'builtin:fresh-opinions', version: 1 });
    metadata = { title: 'Reviewed name' };
    expect(await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} }))
      .toMatchObject({ metadataByRunId: { [runId]: { kind: 'available', value: metadata } } });
  });

  it.each(['queued', 'new_state'])('reads a newer Home admission with state %s before listing the Run', async state => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const admitted: Record<string, unknown> = {};
    const operations: string[] = [];
    const started = runSnapshot();
    const unsealedRunId = '33333333-3333-4333-8333-333333333333';
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      operations.push(String(operation.operation));
      if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      if (operation.operation === 'admit') {
        Object.assign(admitted, operation);
        return { kind: 'created', run: { ...started.run, state, newField: true,
          availability: { ...started.run.availability, newControl: true } } };
      }
      if (operation.operation === 'list') return {
        runs: [started.run, { ...started.run, id: unsealedRunId }],
        acceptedEnvelopesByRunId: { [runId]: 'unreadable-program' },
        displayEnvelopesByRunId: { [runId]: admitted.displayEnvelope },
        keyCensusByRunId: { [runId]: started.keyCensus, [unsealedRunId]: { ...started.keyCensus, runId: unsealedRunId } },
      };
      throw new Error('unexpected_storage_operation');
    } }), prepareWorkspace: async () => ({ ok: true, workspaceTarget: {
      project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    const result = owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({ runId,
      source: { kind: 'inline', definition } }), context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } } });
    if (state === 'new_state') {
      await expect(result).rejects.toMatchObject({ issues: expect.arrayContaining([expect.objectContaining({ path: ['state'] })]) });
      expect(operations).toContain('admit');
      return;
    }
    await expect(result).resolves.toMatchObject({ admission: 'created', run: { id: runId, state: 'queued' } });
    expect((await result).run.availability).toEqual(started.run.availability);
    expect((await result).run).not.toHaveProperty('newField');
    expect(typeof admitted.displayEnvelope).toBe('string');
    expect(String(admitted.displayEnvelope).length).toBeLessThan(String(admitted.acceptedEnvelope).length);
    operations.length = 0;
    const page = await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} });
    expect(page.metadataByRunId).toEqual({
      [runId]: { kind: 'available', value: { title: 'work' } },
    });
    expect(page.runs.map(run => [run.id, run.where, run.startedBy])).toEqual([
      [runId, { machineId: 'machine-a', directory: '/repo' }, 'user'],
      [unsealedRunId, null, null],
    ]);
    expect(page.supportsAnotherRoundByRunId).toEqual({ [runId]: false });
    expect(operations).toEqual(['list']);
  });

  it.each(['get', 'wait', 'cancel'] as const)('reads a newer Home Run on %s', async operation => {
    const snapshot = runSnapshot();
    const run = { ...snapshot.run, state: 'cancelled', workflowCustodyState: 'settled' };
    const newerRun = { ...run, newField: true, availability: { ...run.availability, newControl: true } };
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async request => {
      if (request.operation !== operation) throw new Error(`unexpected_storage_operation:${request.operation}`);
      if (operation === 'get') return { ...snapshot, run: newerRun };
      if (operation === 'wait') return { observation: 'terminal', matchedCondition: 'terminal', run: newerRun, newField: true };
      return { run: newerRun, intent: 'cancelled', newField: true };
    } }));
    const context = {};
    const output = await (operation === 'get'
      ? owner.execute({ actionId: 'workflow.run.get', input: { runId, includeUsage: false }, context })
      : operation === 'wait'
      ? owner.execute({ actionId: 'workflow.run.wait', input: { runId }, context })
      : owner.execute({ actionId: 'workflow.run.cancel', input: { runId, expectedRevision: 0 }, context }));
    expect(output).toMatchObject({ run: { id: runId, state: 'cancelled', availability: run.availability } });
    expect(output).not.toHaveProperty('run.newField');
    expect(output).not.toHaveProperty('run.availability.newControl');
    expect(output).not.toHaveProperty('newField');
    if (operation === 'cancel') expect(output).toHaveProperty('intent', 'cancelled');
  });

  it('reads the short Stop answer when the Home adds a field', async () => {
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({
      execute: async () => ({ intent: 'cancel_requested', newField: true }),
    }));
    await expect(owner.execute({
      actionId: 'workflow.run.cancel', input: { runId, expectedRevision: 0 }, context: {},
    })).resolves.toEqual({ intent: 'cancel_requested' });
  });

  it('refuses an unknown state in a full Stop answer', async () => {
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({
      execute: async () => ({ intent: 'cancelled', run: { ...runSnapshot().run, state: 'new_state' }, newField: true }),
    }));
    await expect(owner.execute({
      actionId: 'workflow.run.cancel', input: { runId, expectedRevision: 0 }, context: {},
    })).rejects.toMatchObject({ code: 'content_unavailable' });
  });

  it('names an unnamed Run from its frozen step without extra storage or mutable definition reads (FIN M3)', async () => {
    const operations: string[] = [];
    const snapshot = runSnapshot();
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      operations.push(operation.operation);
      if (operation.operation === 'list') return { runs: [snapshot.run],
        displayEnvelopesByRunId: { [runId]: snapshot.displayEnvelope },
        keyCensusByRunId: { [runId]: snapshot.keyCensus } };
      throw new Error('run_name_must_use_the_listed_snapshot');
    } }), definitions: { get: async () => { throw new Error('run_name_must_not_read_a_mutable_definition'); } } });
    expect(await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} }))
      .toMatchObject({ metadataByRunId: { [runId]: { kind: 'available', value: { title: 'work' } } } });
    expect(operations).toEqual(['list']);
  });

  it('keeps listed facts readable when the first authored block cannot supply a title (FIN M3)', async () => {
    const snapshot = runSnapshot();
    const envelope = JSON.parse(snapshot.displayEnvelope);
    envelope.v.content.authoredDefinition.displayTitle = null;
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async () => ({ runs: [snapshot.run],
      displayEnvelopesByRunId: { [runId]: JSON.stringify(envelope) }, keyCensusByRunId: { [runId]: snapshot.keyCensus } }) }));
    expect(await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} })).toMatchObject({
      runs: [{ id: runId, startedBy: 'user', where: { machineId: 'machine-a', directory: '/repo' } }], metadataByRunId: {},
    });
  });

  it('names a multi-step unnamed Run from its frozen program in the lean list (FIN F9)', async () => {
    const snapshot = runSnapshot();
    const envelope = JSON.parse(snapshot.acceptedEnvelope);
    const first = envelope.v.content.authoredDefinition.blocks[0];
    envelope.v.content.authoredDefinition.blocks = [
      { ...first, id: 'inspect', name: 'Inspect the release' },
      { ...first, id: 'publish', name: 'Publish the summary' },
    ];
    const operations: string[] = [];
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      operations.push(operation.operation);
      if (operation.operation !== 'list') throw new Error('run_title_must_stay_lean');
      return { runs: [snapshot.run], displayEnvelopesByRunId: { [runId]: sealPlainRunDisplay(envelope.v.content) },
        keyCensusByRunId: { [runId]: snapshot.keyCensus } };
    } }));
    expect(await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} }))
      .toMatchObject({ metadataByRunId: { [runId]: { kind: 'available', value: { title: 'Inspect the release and 1 more' } } } });
    expect(operations).toEqual(['list']);
  });

  it('names the first unnamed Action before a later named step in the lean list (FIN F9)', async () => {
    const snapshot = runSnapshot();
    const envelope = JSON.parse(snapshot.acceptedEnvelope);
    const step = envelope.v.content.authoredDefinition.blocks[0];
    envelope.v.content.authoredDefinition.blocks = [
      { kind: 'action', id: 'unnamed', actionId: 'notifications.notify_me',
        input: { message: { kind: 'literal', value: 'Ready' } } },
      { ...step, id: 'named', name: 'Inspect the parser' },
    ];
    snapshot.acceptedEnvelope = JSON.stringify(envelope);
    snapshot.displayEnvelope = sealPlainRunDisplay(envelope.v.content);
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      if (operation.operation === 'list') return { runs: [snapshot.run],
        displayEnvelopesByRunId: { [runId]: snapshot.displayEnvelope }, keyCensusByRunId: { [runId]: snapshot.keyCensus } };
      if (operation.operation === 'get') return snapshot;
      if (operation.operation === 'invocations.list') return { invocations: [] };
      throw new Error('unexpected_storage_operation');
    } }));
    expect(await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} }))
      .toMatchObject({ metadataByRunId: { [runId]: { kind: 'available', value: { title: 'Do an action and 1 more' } } } });
    expect(await owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: {} }))
      .toMatchObject({ authoredDefinition: { blocks: [{ id: 'unnamed' }, { id: 'named', name: 'Inspect the parser' }] } });
  });

  it('acknowledges the exact rendered failure through both front-door dispatchers without opening content', async () => {
    const input = { runId, revision: 2, failedAt: '2026-10-23T10:00:00.000Z' };
    const operations: unknown[] = [];
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      operations.push(operation);
      return { runId, attentionSeenFailureAt: input.failedAt };
    } }));
    const unexpected = (): never => { throw new Error('acknowledgement_must_not_open_artifacts'); };
    const definitions = createWorkflowDefinitionActions({ encodeListCursor: unexpected, assertDefinitionWriteAllowed: unexpected,
      artifactStore: { read: unexpected, list: unexpected, create: unexpected, update: unexpected, delete: unexpected } });
    const executor = createActionExecutor({ workflowAction: createWorkflowActionExecutor({ definitions, runs: owner,
      isWorkflowFeatureEnabled: () => true }) } as unknown as ActionExecutorDeps);
    expect(await executor.execute('workflow.run.read_state.set', input, { surface: 'ui', authority: 'present_user' }))
      .toEqual({ ok: true, result: { runId, attentionSeenFailureAt: input.failedAt } });
    expect(operations).toEqual([{ operation: 'read_state.set', ...input }]);
  });
  it('opens the repository file from the sealed Run display summary only for a full list row', async () => {
    const snapshot = runSnapshot();
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const workflow = 'repo:.happier/workflows/release.yaml';
    const accepted = WorkflowAcceptedSnapshotV1Schema.parse({ ...acceptedSnapshotResult.snapshot,
      source: { kind: 'repo', workflow, digest: 'a'.repeat(64) },
    });
    const displayEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowRunDisplaySummaryStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'display_summary', accountId: 'account-1', runId },
      displaySummary: projectWorkflowRunDisplaySummaryV1(accepted),
    }));
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      if (operation.operation !== 'list') throw new Error('list_must_not_read_run_detail');
      return { runs: [snapshot.run], acceptedEnvelopesByRunId: {}, displayEnvelopesByRunId: { [runId]: displayEnvelope },
        keyCensusByRunId: { [runId]: snapshot.keyCensus } };
    } }));
    const full = WorkflowRunListResultV1Schema.parse(await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} }));
    expect(full.runs).toMatchObject([{ id: runId,
      sourceWorkflow: { workflow, path: '.happier/workflows/release.yaml', digest: 'a'.repeat(64) },
      where: { machineId: 'machine-a', directory: '/repo' },
    }]);
    expect(full.runs[0]?.sourceWorkflow).not.toHaveProperty('branch');
    const contaminated = { projection: 'membership', metadataByRunId: {}, runs: full.runs.map(run => ({ ...run, where: undefined, startedBy: undefined,
      stepProgress: undefined, stepProgressCurrentness: undefined, startWaitReason: undefined, heldStep: undefined })) };
    expect(WorkflowRunListResultV1Schema.safeParse(contaminated).success).toBe(false);
    const runs = full.runs.map(projectWorkflowRunMembershipV1);
    expect(runs[0]).not.toHaveProperty('sourceWorkflow');
    expect(WorkflowRunListResultV1Schema.parse({ projection: 'membership', metadataByRunId: {}, runs }).runs).toEqual(runs);
  });

  it('opens the issue address from admission and adds the exact assignment link after success', async () => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const { run, keyCensus } = runSnapshot();
    const workflowId = '11111111-1111-4111-8111-111111111111';
    const entry = { source: { pluginId: 'happier.scm.forge.github', localId: 'github-issues' }, kindId: 'issue',
      collisionScope: 'github:123', entryId: '100' };
    const session = { serverId: runFixtureHomeId, sessionId: 'working-session' };
    const accepted = { ...acceptedSnapshotResult.snapshot,
      inputs: { ...acceptedSnapshotResult.snapshot.inputs, [ASSIGNED_ISSUE_INPUT_V1]: { entryRef: entry } } };
    const { displayEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({
      mode: 'plain', accountId: keyCensus.ownerAccountId, runId, acceptedSnapshot: accepted,
    });
    function sealResult(id: string) {
      return serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'final_result', accountId: keyCensus.ownerAccountId, runId: id },
        finalResult: { kind: 'happier.workflow-final-result.v1', result: { kind: 'json',
          value: { v: 1, handoff: { kind: 'sendResult', session, result: { status: 'accepted', localId: 'sent' } } } },
        producerInvocation: { recordId: 'handoff-step' } },
      }));
    }
    const oldDisplayEnvelope = sealWorkflowRunAcceptedEnvelopesV1({
      mode: 'plain', accountId: keyCensus.ownerAccountId, runId, acceptedSnapshot: acceptedSnapshotResult.snapshot,
    }).displayEnvelope;
    let state: 'queued' | 'failed' | 'succeeded' = 'queued';
    let displayed = displayEnvelope;
    let resultEnvelope: string | undefined;
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      if (operation.operation !== 'list') throw new Error('list_must_not_read_run_detail');
      return { runs: [{ ...run, sourceArtifactId: workflowId, origin: { kind: 'automation', automationId: 'factory' },
        state, ...(state === 'queued' ? {} : { finishedAt: run.updatedAt, workflowCustodyState: 'settled' }) }],
        ...(operation.request.projection ? { projection: operation.request.projection } : {}),
        acceptedEnvelopesByRunId: {}, displayEnvelopesByRunId: { [runId]: displayed },
        keyCensusByRunId: { [runId]: keyCensus }, assignmentResultEnvelopesByRunId: { [runId]: resultEnvelope } };
    } }));
    const selection = { sourceArtifactId: workflowId, triggerId: 'new-issue', origin: 'automation' as const };
    const list = async (input: typeof selection & { includeAssignmentLinks?: true; projection?: 'membership' }) =>
      WorkflowRunListResultV1Schema.parse(await owner.execute({ actionId: 'workflow.run.list', input, context: { surface: 'ui', authority: 'present_user' } })).runs[0];
    const request = { ...selection, includeAssignmentLinks: true as const };
    for (const phase of ['queued', 'failed'] as const) {
      state = phase;
      const issue = await list(request);
      expect(issue).toMatchObject({ id: runId, state: phase, assignmentEntry: entry });
      expect(issue).not.toHaveProperty('assignmentLink');
    }
    state = 'succeeded';
    resultEnvelope = sealResult(runId);
    expect(await list(request)).toMatchObject({ id: runId, assignmentEntry: entry, assignmentLink: { entry, session } });
    expect(await list(selection)).not.toHaveProperty('assignmentEntry');
    expect(await list({ ...selection, projection: 'membership' })).not.toHaveProperty('assignmentEntry');
    expect(await list(selection)).not.toHaveProperty('assignmentLink');
    expect(await list({ ...selection, projection: 'membership' })).not.toHaveProperty('assignmentLink');
    resultEnvelope = sealResult('another-run');
    expect(await list(request)).toMatchObject({ id: runId });
    expect(await list(request)).not.toHaveProperty('assignmentLink');
    resultEnvelope = sealResult(runId);
    displayed = oldDisplayEnvelope;
    expect(await list(request)).not.toHaveProperty('assignmentEntry');
    expect(await list(request)).not.toHaveProperty('assignmentLink');
    displayed = displayEnvelope;
    resultEnvelope = undefined;
    expect(await list(request)).not.toHaveProperty('assignmentLink');
  });

  it('keeps membership private facts unrequested and rejects mismatched storage projection modes', async () => {
    const snapshot = runSnapshot();
    let projection: unknown = 'membership';
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async () => ({
      runs: [snapshot.run], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {}, rootProgressByRunId: {},
      heldProgressByRunId: {}, ...(projection === undefined ? {} : { projection }), nextCursor: 'next',
    }) }), resolveEncryption: async () => { throw new Error('membership_must_not_resolve_private_encryption'); } });
    const input = WorkflowRunListRequestV1Schema.parse({ attention: 'required', projection: 'membership' });
    expect(await owner.execute({ actionId: 'workflow.run.list', input, context: {} })).toEqual({
      projection: 'membership', runs: [snapshot.run], metadataByRunId: {}, nextCursor: 'next',
    });
    for (const invalid of [undefined, 'full', null]) {
      projection = invalid;
      await expect(owner.execute({ actionId: 'workflow.run.list', input, context: {} }))
        .rejects.toMatchObject({ code: 'content_unavailable' });
    }
    projection = 'membership';
    await expect(owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} }))
      .rejects.toMatchObject({ code: 'content_unavailable' });
    await expect(owner.execute({ actionId: 'workflow.run.list', input, context: {
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } },
    } })).rejects.toMatchObject({ code: 'target_unavailable' });
  });

  it('keeps Stop authority on an unclaimed occurrence whose Machine has not published content', async () => {
    const snapshot = runSnapshot();
    const run = WorkflowRunSummaryV1Schema.parse({ ...snapshot.run, origin: { kind: 'automation', automationId: 'automation-1',
      cause: { kind: 'manual', invokedAt: Date.parse(snapshot.run.createdAt) } } });
    let access: 'owner' | 'view' = 'owner';
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      if (operation.operation !== 'list') throw new Error('unexpected_storage_operation');
      return { runs: [run], acceptedEnvelopesByRunId: {},
        keyCensusByRunId: { [run.id]: { ...snapshot.keyCensus, access } }, rootProgressByRunId: {} };
    } }));
    const list = () => owner.execute({ actionId: 'workflow.run.list', input: { runIds: [run.id] }, context: {} });
    await expect(list()).resolves.toMatchObject({ runs: [{ id: run.id, state: 'queued', availability: { cancel: true } }],
      callerAccessByRunId: { [run.id]: { canEdit: true } } });
    access = 'view';
    await expect(list()).resolves.toMatchObject({ callerAccessByRunId: { [run.id]: { canEdit: false } } });
  });

  it('does not call a Run unreadable while it waits for its commit to be approved', async () => {
    const snapshot = runSnapshot();
    const run = WorkflowRunSummaryV1Schema.parse({ ...snapshot.run, state: 'waiting_for_review', workflowCustodyState: 'pending' });
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async () => ({ runs: [run],
      acceptedEnvelopesByRunId: {}, keyCensusByRunId: { [run.id]: snapshot.keyCensus }, rootProgressByRunId: {} }) }));
    const page = await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} });
    expect(page).toMatchObject({ runs: [{ id: run.id, state: 'waiting_for_review' }] });
    expect(page).toHaveProperty('metadataByRunId', {});
  });

  it.each([401, 403])('preserves an untyped HTTP %s history refusal as access denied during Another round', async status => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const rounds = { ...definition, inputs: [{ name: 'previousRoundContext', valueType: 'json' as const, required: false }],
      blocks: definition.blocks.map(block => block.kind === 'step'
        ? { ...block, input: [{ kind: 'input' as const, name: 'previousRoundContext' }] } : block) };
    const original = runSnapshot();
    original.run.state = 'cancelled';
    original.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: { ...acceptedSnapshotResult.snapshot, definition: rounds, authoredDefinition: rounds },
    }));
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') return original;
      if (operation.operation === 'invocations.list') throw Object.assign(new Error('HTTP refusal'), {
        code: 'ERR_BAD_REQUEST', response: { status, data: null },
      });
      throw new Error('refused_history_must_not_admit');
    } }));
    try {
      await owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({
        runId: '22222222-2222-4222-8222-222222222222', source: { kind: 'inline', definition: rounds,
          replay: { runId, intent: 'another_round' } },
      }), context: { surface: 'ui', authority: 'present_user' } });
      expect.fail('The refused source history must prevent admission');
    } catch (error) {
      expect(normalizeWorkflowActionThrownError(error)).toMatchObject({ ok: false, errorCode: 'run_access_denied' });
    }
  });
  it('discovers Discussion runs through one exact storage page with an indexed origin selector', async () => {
    const first = runSnapshot();
    const targetId = '22222222-2222-4222-8222-222222222222';
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const continuationDefinition = validateWorkflowDefinition({ ...definition, inputs: [
      { name: 'previousRoundContext', valueType: 'json', required: false },
    ] }).normalizedDefinition!;
    const accepted = WorkflowAcceptedSnapshotV1Schema.parse({ ...acceptedSnapshotResult.snapshot,
      definition: continuationDefinition, authoredDefinition: continuationDefinition,
      origin: { kind: 'direct', discussion: { discussion: { serverId: 'home', discussionId: 'discussion-1' },
        messageId: 'question-1', throughSeq: 7 } } });
    const targetEnvelope = sealPlainRunDisplay(accepted, targetId);
    const requests: unknown[] = [];
    let contentAvailable = true;
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      if (operation.operation !== 'list') throw new Error('unexpected_storage_operation');
      requests.push(operation.request);
      const next = (operation.request as { originDiscussionId?: string; cursor?: string }).originDiscussionId === 'discussion-1'
        || (operation.request as { cursor?: string }).cursor === 'next-page';
      const run = next ? { ...first.run, id: targetId } : first.run;
      return { runs: [run], displayEnvelopesByRunId: contentAvailable ? { [run.id]: next ? targetEnvelope : first.displayEnvelope } : {},
        keyCensusByRunId: { [run.id]: { ...first.keyCensus, runId: run.id } }, ...(next ? {} : { nextCursor: 'next-page' }) };
    } }));
    const page = await owner.execute({ actionId: 'workflow.run.list', input: { originDiscussionId: 'discussion-1' },
      context: { surface: 'ui', serverId: 'home' } });
    expect(page).toMatchObject({ runs: [{ id: targetId, origin: accepted.origin }], supportsAnotherRoundByRunId: { [targetId]: true },
      callerAccessByRunId: { [targetId]: { canEdit: true } } });
    expect(requests).toEqual([{ originDiscussionId: 'discussion-1' }]);
    contentAvailable = false;
    requests.length = 0;
    expect(await owner.execute({ actionId: 'workflow.run.list', input: { originDiscussionId: 'discussion-1' },
      context: { surface: 'ui', serverId: 'home' } })).toMatchObject({ runs: [{ id: targetId }] });
    expect(requests).toEqual([{ originDiscussionId: 'discussion-1' }]);
  });
  it.each([
    { name: 'a lost admission reply', failure: Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' }), code: 'workflow_outcome_unresolved' },
    { name: 'a received storage refusal', failure: Object.assign(new Error('HTTP 503'), { response: { status: 503, data: { error: 'storage_unavailable' } } }), code: 'storage_unavailable' },
    { name: 'a received Team selection refusal',
      failure: Object.assign(new Error('HTTP 422'), { response: { status: 422, data: { error: 'visible_team_not_granted' } } }),
      code: 'visible_team_not_granted' },
  ])('reports $name as $code, so only an unconfirmed admission is rejoined instead of claiming failure', async ({ failure, code }) => {
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
      throw failure;
    } }), prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
      machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    await expect(owner.execute({ actionId: 'workflow.run.start',
      input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition } }),
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
        externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } },
    })).rejects.toMatchObject({ code });
  });
  it.each([
    { delivers: true, home: 'home', bound: false, contextBinding: false },
    { delivers: false, home: 'home', bound: false, contextBinding: false },
    { delivers: true, home: 'stack_qa', bound: true, contextBinding: false },
    { delivers: false, home: 'stack_qa', bound: true, contextBinding: true },
  ])('freezes an authorized Discussion question across lost-start rejoin and accepted projection ($home, delivery: $delivers)', async ({ delivers, home, bound, contextBinding }) => {
    const discussion = { serverId: bound ? 'srv_qa' : 'home', discussionId: 'discussion-1' };
    const origin = { kind: 'discussion' as const, discussion, addressingMessageId: 'question-1' };
    let mayRead = true;
    let committed: ReturnType<typeof runSnapshot> | undefined;
    const invocationId = '33333333-3333-4333-8333-333333333333';
    const admitted: Array<Readonly<Record<string, unknown>>> = [];
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') {
        if (committed) return committed;
        throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      }
      if (operation.operation === 'list' && committed) return { runs: [committed.run],
        displayEnvelopesByRunId: { [runId]: committed.displayEnvelope },
        keyCensusByRunId: { [runId]: committed.keyCensus } };
      if (operation.operation === 'invocations.list') return { invocations: [] };
      if (operation.operation === 'invocations.get') {
        const index = { id: invocationId, runId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0',
          contentRevision: '0', lifecycle: 'completed', createdAt: runSnapshot().run.createdAt, updatedAt: runSnapshot().run.updatedAt };
        return { invocation: { index, parentRevision: 0, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(
          sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: { v: 1, purpose: 'invocation_progress',
            accountId: 'account-1', runId, recordId: invocationId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
          progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'work', scope: [] },
            blockKind: 'step', attempt: '0', logicalInvocationRecordId: invocationId } })) } };
      }
      if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
      admitted.push(operation);
      committed = { ...runSnapshot(), acceptedEnvelope: String(operation.acceptedEnvelope),
        displayEnvelope: String(operation.displayEnvelope) };
      return { kind: 'created', run: committed.run };
    } }), prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
      machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
        readActionContract: async actionId => {
          const spec = getActionSpec(ActionIdSchema.parse(actionId));
          return freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(spec));
        } } }),
      // The host's established local-profile/portable-Home binding.
      resolveServerProfileScopeId: identifier => !contextBinding && ['stack_qa', 'srv_qa'].includes(identifier) ? 'srv_qa' : null,
      // Authorized Discussion transport is the genuine resource boundary.
      resolveDiscussionOrigin: async () => {
        if (!mayRead) throw Object.assign(new Error('run_access_denied'), { code: 'run_access_denied' });
        return { discussion, messageId: 'question-1', throughSeq: 7 };
      },
    });
    const authored = { ...definition, blocks: [...definition.blocks, { kind: 'action', id: 'read-source',
      actionId: 'reviews.comments.list', input: { sessionId: { kind: 'literal', value: 'source-session' } },
      execution: { conversation: { kind: 'existing_session', sessionId: 'source-session', machineId: 'machine-a' } } }] };
    const request = WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition: authored },
      origin, ...(delivers ? { onComplete: { kind: 'originating_discussion' } } : {}) });
    const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: home, callerPermissionMode: 'default',
      ...(contextBinding ? { serverIdentityId: 'srv_qa' } : {}),
      externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } };
    const projectedOrigin = { kind: 'direct', discussion: { discussion, messageId: 'question-1', throughSeq: 7 } };
    await expect(owner.execute({ actionId: 'workflow.run.start', input: request, context }))
      .resolves.toMatchObject({ admission: 'created', run: { origin: projectedOrigin } });
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      envelope: parseWorkflowStoredContentEnvelopeV1(committed!.acceptedEnvelope)!,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId } });
    expect(opened).toMatchObject({ kind: 'available', content: {
      origin: { kind: 'direct', discussion: { discussion, messageId: 'question-1', throughSeq: 7 } },
      ...(delivers ? { resultDelivery: { kind: 'originating_discussion', discussion, messageId: 'question-1', throughSeq: 7 } } : {}),
    } });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: request, context }))
      .resolves.toMatchObject({ admission: 'existing', run: { origin: projectedOrigin } });
    expect(admitted).toHaveLength(1);
    expect(admitted[0]).toMatchObject({ discussionTargetSessionIds: [] });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: { ...request,
      origin: { ...origin, addressingMessageId: 'different-question' } }, context })).rejects.toMatchObject({ code: 'currentness_conflict' });
    const get = await owner.execute({ actionId: 'workflow.run.get', input: { runId }, context });
    expect(get).toMatchObject({ run: { origin: projectedOrigin }, acceptedContext: { origin: { kind: 'direct', discussion: {
      discussion, messageId: 'question-1', throughSeq: 7,
    } } } });
    const discussionList = { actionId: 'workflow.run.list' as const,
      input: WorkflowRunListRequestV1Schema.parse({ originDiscussionId: discussion.discussionId }) };
    await expect(owner.execute({ ...discussionList, context }))
      .resolves.toMatchObject({ runs: [{ id: runId, origin: projectedOrigin }] });
    const unused = (): never => { throw new Error('capture_must_not_save_or_start'); };
    const definitions = createWorkflowDefinitionActions({ artifactStore: { read: unused, list: unused, create: unused, update: unused, delete: unused },
      encodeListCursor: unused, assertDefinitionWriteAllowed: unused });
    let captureAttachment = false;
    const capture = createActionExecutor({ workflowAction: createWorkflowActionExecutor({ definitions, runs: owner, isWorkflowFeatureEnabled: () => true }),
      discussionAction: async () => ({ v: 1, serverId: discussion.serverId, discussionId: discussion.discussionId,
        messageSeq: 8, incomplete: false, hasMoreOlder: false, messages: [{ id: 'published-answer', discussionId: discussion.discussionId,
          seq: 8, localId: null, authorAccountId: null, accountActor: null, mentionedAccountIds: [], createdAt: 8,
          messageRef: { kind: 'discussion', discussion, messageId: 'published-answer' },
          producerV1: delivers ? { v: 1, kind: 'agent', sessionId: 'participant', replyReturn: { serverId: discussion.serverId, requestLocalId: 'original-input',
            workflow: { runId, invocationRecordId: invocationId, invocationAttempt: '0' }, outcome: 'answer' } }
            : { v: 1, kind: 'workflow', runId, invocationRecordId: invocationId, invocationAttempt: '0',
              execution: { kind: 'action', actionId: 'reviews.comments.list' }, outcome: 'answer' },
          content: { v: 1, parts: [{ t: 'text', text: 'NATIVE_RESULT_MUST_NOT_BECOME_A_PROMPT' },
            ...(captureAttachment ? [{ t: 'attachment', attachment: { kind: 'folder', id: '7578de54-3f59-4d6d-8293-ff6e4682fd11', name: 'project', entries: [], directories: [] } }] : []),
          ] },
        }] }),
    } as unknown as ActionExecutorDeps);
    expect(await capture.execute('workflow.definition.capture', { discussion, messageIds: ['published-answer'], choices: [] },
      { ...context, serverId: discussion.serverId }))
      .toMatchObject({ ok: true, result: { status: 'ready', definition: authored, provenance: { workflow: { runId, source: { kind: 'inline' } } } } });
    captureAttachment = true;
    expect(await capture.execute('workflow.definition.capture', { discussion, messageIds: ['published-answer'], choices: [] },
      { ...context, serverId: discussion.serverId })).toMatchObject({ ok: true, result: { status: 'needs_review', definition: null,
        unresolved: expect.arrayContaining([{ messageId: 'published-answer', reason: 'unsupported_content' }]) } });
    const invocation = await owner.execute({ actionId: 'workflow.run.invocations.get', input: { runId, invocationId }, context });
    if (delivers) expect(invocation).toMatchObject({ discussionResultDelivery: { kind: 'originating_discussion', discussion,
      messageId: 'question-1', throughSeq: 7 } });
    else expect(invocation).not.toHaveProperty('discussionResultDelivery');
    mayRead = false;
    await expect(owner.execute({ actionId: 'workflow.run.start', input: request, context })).rejects.toMatchObject({ code: 'run_access_denied' });
  });
  it.each(['srv_foreign', 'stack_unknown'])('refuses an unbound Discussion Home %s before disclosure or admission', async serverId => {
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      throw new Error('foreign_home_must_not_admit');
    } }), resolveMaterializationContext: async () => { throw new Error('foreign_home_must_not_materialize'); },
      resolveServerProfileScopeId: identifier => ['stack_qa', 'srv_qa'].includes(identifier) ? 'srv_qa' : null,
      resolveDiscussionOrigin: async () => { throw new Error('foreign_home_must_not_read'); },
    });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({
      runId, source: { kind: 'inline', definition }, origin: { kind: 'discussion',
        discussion: { serverId, discussionId: 'discussion-1' }, addressingMessageId: 'question-1' },
    }), context: { surface: 'ui', authority: 'present_user', serverId: 'stack_qa', callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } },
    } })).rejects.toMatchObject({ code: 'run_access_denied' });
  });
  it.each(['self', 'other'] as const)('bounds native active waits and immediately observes settled terminal Runs (%s target)', async scenario => {
    const address = { serverId: 'home', sessionId: 'self' };
    const authored = { version: 1, defaults: {}, inputs: [{ name: 'chosen', valueType: 'json', required: true,
      inputType: { hostType: 'agentParticipant' } }], blocks: [{ kind: 'step', id: 'work',
      document: { text: 'Work', references: [], attachments: [] },
      execution: { participant: { kind: 'input', name: 'chosen' } } }] };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: authored,
      context: { source: { kind: 'inline' }, inputs: { chosen: { kind: 'session', session: address } },
        machineId: 'machine-a', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
        resolveSessionTarget: async () => ({ address, machineId: 'machine-a' }) } });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    const base = runSnapshot();
    const snapshot = { ...base, acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: accepted.snapshot,
    })) };
    let terminal = false;
    let custody: 'pending' | 'settled' = 'pending';
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') return snapshot;
      if (operation.operation === 'invocations.list') return { invocations: [] };
      if (operation.operation === 'wait' && terminal) return { observation: 'terminal', matchedCondition: 'terminal',
        run: { ...snapshot.run, state: 'failed', workflowCustodyState: custody } };
      if (operation.operation === 'wait') return { observation: 'paused', matchedCondition: 'paused',
        run: { ...snapshot.run, state: 'paused' } };
      throw new Error('unexpected_storage_operation');
    } }), doesImmediateEligibleStepTargetSession: ({ materializedLeaves, inputs, sessionId }) => {
      const conversation = resolveWorkflowAcceptedStepSelectionV1(materializedLeaves[0]!, undefined, inputs).selection.conversation;
      return conversation?.kind === 'existing_session' && conversation.sessionId === sessionId;
    } });
    const unexpected = (): never => { throw new Error('unexpected_artifact_operation'); };
    const definitions = createWorkflowDefinitionActions({
      encodeListCursor: unexpected, assertDefinitionWriteAllowed: unexpected,
      artifactStore: { read: unexpected, list: unexpected, create: unexpected, update: unexpected, delete: unexpected },
    });
    // Only persistence is a boundary: exercise the shared Action adapter and
    // Run owner together, enforcing caller lifetime before target safety.
    const actions = createActionExecutor({ workflowAction: createWorkflowActionExecutor({
      isWorkflowFeatureEnabled: () => true, definitions, runs: owner,
    }) } as unknown as ActionExecutorDeps);
    for (const surface of ['ui', 'agent', 'mcp'] as const) {
      for (const timeoutSeconds of [undefined, 120]) {
        const pending = actions.execute('workflow.run.wait', {
          runId, ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
        }, { surface, defaultSessionId: scenario, callerPermissionMode: 'yolo' });
        // API-WF §4/§9: the immediate-target check cannot prove that a
        // future branch never needs this occupied calling Session.
        if (surface !== 'ui' && timeoutSeconds === undefined) {
          await expect(pending).resolves.toMatchObject({ ok: false, errorCode: 'invalid_input' });
        } else if (surface !== 'ui' && scenario === 'self') {
          await expect(pending).resolves.toMatchObject({ ok: false, errorCode: 'workflow_wait_self_dependency' });
        } else await expect(pending).resolves.toMatchObject({ ok: true, result: { observation: 'paused' } });
      }
    }
    for (const surface of ['agent', 'mcp'] as const) {
      await expect(actions.execute('workflow.run.wait', { runId }, { surface, callerPermissionMode: 'yolo' }))
        .resolves.toMatchObject({ ok: true, result: { observation: 'paused' } });
    }
    for (const surface of ['agent', 'mcp'] as const) {
      await expect(actions.execute('wait', {
        target: { kind: 'workflow_run', serverId: 'home', runId },
        condition: { kind: 'terminal' },
        timeout: { durationMs: 1000 },
      }, { surface, serverId: 'home', defaultSessionId: scenario, callerPermissionMode: 'yolo' }))
        .resolves.toMatchObject(scenario === 'self'
          ? { ok: false, errorCode: 'workflow_wait_self_dependency', details: { runId } }
          : { ok: true, result: { disposition: 'unsupported_condition' } });
    }
    // A terminal observation returns immediately, even if a retained accepted
    // input names the occupied caller: it cannot wait on a future branch.
    terminal = true;
    for (const surface of ['agent', 'mcp'] as const) {
      await expect(actions.execute('workflow.run.wait', { runId, conditions: ['terminal'] }, {
        surface, defaultSessionId: scenario, callerPermissionMode: 'yolo',
      })).resolves.toMatchObject({ ok: false, errorCode: 'invalid_input' });
    }
    custody = 'settled';
    for (const surface of ['ui', 'agent', 'mcp'] as const) {
      await expect(actions.execute('workflow.run.wait', { runId, conditions: ['terminal'] }, {
        surface, defaultSessionId: scenario, callerPermissionMode: 'yolo',
      })).resolves.toMatchObject({ ok: true, result: { observation: 'terminal', run: { state: 'failed' } } });
    }
    for (const surface of ['agent', 'mcp'] as const) {
      await expect(actions.execute('workflow.run.wait', { runId }, {
        surface, defaultSessionId: scenario, callerPermissionMode: 'yolo',
        onWaitSnapshot: () => { throw new Error('unbounded_native_sink_must_not_run'); },
      })).resolves.toMatchObject({ ok: false, errorCode: 'invalid_input' });
    }
  });
  it.each(['own', 'led', 'host', 'current_only', 'read_identity', 'revoked', 'cross_machine'] as const)('retains current Session authority for an Action-only %s start and rejoin', async scenario => {
    const address = { serverId: 'home', sessionId: scenario === 'own' ? 'origin-1' : 'review-target' };
    const authored = { version: 1, defaults: {}, inputs: [{ name: 'reviewSession', valueType: 'json', required: true,
      inputType: { hostType: 'session' } }], blocks: [{ kind: 'action', id: 'comments', actionId: 'reviews.comments.list',
      input: { sessionId: { kind: 'input', name: 'reviewSession', path: ['sessionId'] } } }] };
    let committed: ReturnType<typeof runSnapshot> | undefined;
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') {
        if (committed) return committed;
        throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      }
      if (operation.operation === 'invocations.list') return { invocations: [] };
      if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
      committed = { ...runSnapshot(), acceptedEnvelope: String(operation.acceptedEnvelope) };
      return { kind: 'created', run: committed.run };
    } }), prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
      machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      sessionRead: async ({ sessionIds }) => createSessionMembershipReadFixture(sessionIds, [address.sessionId]),
      sessionList: async () => markSessionListQueryResultV1({ sessions: [{ id: address.sessionId, active: false, presence: 'offline', updatedAt: 1 }],
        nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
        resolveSessionTarget: async () => scenario === 'revoked' ? null : { address, machineId: scenario === 'cross_machine' ? 'machine-b' : 'machine-a' },
        readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }) } }),
      resolveAgentStartContext: async () => ({ caller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine-a', directory: '/repo' }, roles: {}, callerPermissionCeiling: 'default',
        ledSubtreeSessionIds: [], workDepthLimit: 4 }),
    });
    const args = { actionId: 'workflow.run.start' as const,
      input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition: authored }, inputs: { reviewSession: address } }),
      context: { surface: scenario === 'host' ? 'ui' as const : 'agent' as const,
        authority: scenario === 'host' ? 'present_user' as const : 'account_automation' as const,
        serverId: 'home', callerPermissionMode: 'default',
        sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({}),
        ...(scenario === 'cross_machine' ? { machineDriveReach: { kind: 'own_machine' as const } } : {}),
        ...(scenario === 'current_only' || scenario === 'read_identity' ? { sessionListAccess: 'current_session' as const } : {}),
        ...(scenario === 'host' ? {} : { actionCaller: { kind: 'session' as const, sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 } }),
        defaultSessionId: 'origin-1', externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } } };
    if (scenario === 'read_identity') {
      // A real read grant must not become the producer of a starter's frozen
      // Session authority. Keep both policies real to catch read-identity wiring.
      await expect(resolveActionCurrentSessionScopeFailure('reviews.comments.list', address, args.context,
        { sessionId: 'current_session' }, {
          resolveAgentStartContext: async () => ({ caller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 },
            baseline: { machineId: 'machine-a', directory: '/repo' }, roles: {}, callerPermissionCeiling: 'default',
            ledSubtreeSessionIds: [], workDepthLimit: 4 }),
          sessionRead: async ({ sessionIds }) => createSessionMembershipReadFixture(sessionIds, [address.sessionId]),
          sessionList: async () => markSessionListQueryResultV1({ sessions: [{ id: address.sessionId, active: false, presence: 'offline', updatedAt: 1 }],
            nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false }),
        })).resolves.toBeNull();
      const unexpected = (): never => { throw new Error('unexpected_artifact_operation'); };
      const definitions = createWorkflowDefinitionActions({ encodeListCursor: unexpected, assertDefinitionWriteAllowed: unexpected,
        artifactStore: { read: unexpected, list: unexpected, create: unexpected, update: unexpected, delete: unexpected } });
      const actions = createActionExecutor({ workflowAction: createWorkflowActionExecutor({
        isWorkflowFeatureEnabled: () => true, definitions, runs: owner,
      }), resolveAgentStartContext: async () => ({ caller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine-a', directory: '/repo' }, roles: {}, callerPermissionCeiling: 'default',
        ledSubtreeSessionIds: [], workDepthLimit: 4 }) });
      await expect(actions.execute('workflow.run.start', args.input, args.context)).resolves.toMatchObject({
        ok: false, errorCode: 'subtree_denied',
      });
      expect(committed).toBeUndefined();
    } else if (scenario === 'current_only' || scenario === 'revoked' || scenario === 'cross_machine') {
      await expect(owner.execute(args).catch(normalizeWorkflowActionThrownError)).resolves.toMatchObject({ ok: false,
        errorCode: scenario === 'revoked' ? 'invalid_input' : scenario === 'cross_machine' ? 'machine_reach_denied' : 'subtree_denied' });
      expect(committed).toBeUndefined();
    } else {
      await expect(owner.execute(args)).resolves.toMatchObject({ admission: 'created' });
      const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        envelope: parseWorkflowStoredContentEnvelopeV1(committed!.acceptedEnvelope)!,
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId } });
      expect(opened).toMatchObject({ kind: 'available', content: { materializedLeaves: [{ sessionAuthorityBindings: [
        { inputName: 'reviewSession', targets: [{ address, machineId: 'machine-a' }] },
      ] }] } });
      await expect(owner.execute(args)).resolves.toMatchObject({ admission: 'existing' });
    }
  });
  it.each(['root', 'nested', 'plugin', 'mcp', 'foreign_home'] as const)('refuses a Session starter laundering an unrelated typed Session in an Action-only %s Workflow', async scenario => {
    const address = { serverId: scenario === 'foreign_home' ? 'other-home' : 'home',
      sessionId: scenario === 'foreign_home' ? 'origin-1' : 'unrelated-session' };
    const child = { version: 1, defaults: {}, inputs: [{ name: 'reviewSession', valueType: 'json', required: true,
      inputType: { hostType: 'session' } }], blocks: [{ kind: 'action', id: 'comments', actionId: 'reviews.comments.list',
      input: { sessionId: { kind: 'input', name: 'reviewSession', path: ['sessionId'] } } }] };
    const authored = scenario === 'nested' ? { version: 1, defaults: {}, blocks: [{ kind: 'workflow', id: 'child',
      workflowRef: 'plugin:external.workflow/review', input: { reviewSession: { kind: 'literal', value: address } } }] } : child;
    let admitted = false;
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
      admitted = true;
      return { kind: 'created', run: runSnapshot().run };
    } }), prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
      machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      readPluginWorkflows: () => [{ workflow: 'plugin:external.workflow/review', pluginId: 'external.workflow', version: '1', title: 'Review', definition: child }],
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
        resolveSessionTarget: async () => ({ address, machineId: 'machine-a' }),
        readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: { type: 'object' } }) } }),
      resolveAgentStartContext: async () => ({ caller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine-a', directory: '/repo' }, roles: {}, callerPermissionCeiling: 'default',
        ledSubtreeSessionIds: [], workDepthLimit: 4 }),
    });
    const source = scenario === 'plugin' ? { kind: 'catalog' as const, workflow: 'plugin:external.workflow/review' }
      : { kind: 'inline' as const, definition: authored };
    const executor = createActionExecutor({ workflowAction: async args => {
      if (args.actionId !== 'workflow.run.start') throw new Error('unexpected_workflow_action');
      try { return { ok: true, result: await owner.execute(args) }; }
      catch (error) { return normalizeWorkflowActionThrownError(error); }
    }, resolveAgentStartContext: async () => ({ caller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 },
      baseline: { machineId: 'machine-a', directory: '/repo' }, roles: {}, callerPermissionCeiling: 'default',
      ledSubtreeSessionIds: [], workDepthLimit: 4 }) });
    await expect(executor.execute('workflow.run.start', WorkflowRunStartRequestV1Schema.parse({ runId, source,
      ...(scenario === 'nested' ? {} : { inputs: { reviewSession: address } }) }), {
      surface: scenario === 'mcp' ? 'mcp' : 'agent', authority: 'account_automation', serverId: 'home', callerPermissionMode: 'default',
      sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({}),
      actionCaller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 }, defaultSessionId: 'origin-1',
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } },
    })).resolves.toMatchObject({ ok: false, errorCode: 'subtree_denied' });
    expect(admitted).toBe(false);
  });
  it.each(['admitted', 'scale', 'originless', 'retry', 'recovered_parent', 'revoked_recovered_parent', 'wrong_attempt', 'other_slot', 'different', 'revoked', 'miswired', 'foreign_home', 'session_caller', 'untyped', 'unreadable', 'no_witness'] as const)(
    'restricts Workflow Action scope to the current accepted typed reviewSession: %s', async scenario => {
      const address = { serverId: 'home', sessionId: 'review-target' };
      const scopedActionId = 'reviews.comments.list';
      const action = {
        kind: 'action' as const, id: 'read', actionId: scopedActionId, input: {
          sessionId: { kind: 'input' as const, name: 'reviewSession', path: ['sessionId'] },
        },
      };
      const unrelated = scenario === 'scale' ? Array.from({ length: 500 }, (_, index) => ({ ...action, id: `unrelated-${index}` })) : [];
      const recoveredParent = scenario === 'recovered_parent' || scenario === 'revoked_recovered_parent';
      const scopedDefinition = { ...definition, inputs: [{ name: 'reviewSession', valueType: 'json' as const, required: true,
        ...(scenario === 'untyped' ? {} : { inputType: { hostType: 'session' as const } }) }], blocks: recoveredParent ? [{
          kind: 'if' as const, id: 'selected', when: { kind: 'compare' as const, operator: 'eq' as const,
            left: { kind: 'literal' as const, value: true }, right: { kind: 'literal' as const, value: true } },
          then: [action], otherwise: [],
        }] : [action, ...unrelated] };
      const materialized = await materializeWorkflowAcceptedSnapshotV1({ definition: scopedDefinition,
        context: { source: { kind: 'inline' }, inputs: { reviewSession: address }, machineId: 'machine-a',
          executionTarget: { kind: 'session' }, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
          origin: { kind: 'direct', originSessionId: 'origin-1' }, authorization: { principal: { kind: 'host' } } },
        admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
          resolveSessionTarget: async () => ({ address, machineId: 'machine-a' }),
          readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: { type: 'object' } }) } });
      if (!materialized.ok) throw new Error(JSON.stringify(materialized.error));
      if (scenario === 'no_witness') {
        for (const leaf of materialized.snapshot.materializedLeaves) delete leaf.sessionAuthorityBindings;
      }
      const snapshot = { ...runSnapshot(), acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId }, acceptedSnapshot: materialized.snapshot,
      })) };
      const reads: string[] = [];
      const rootId = '22222222-2222-4222-8222-222222222222';
      const actionId = '33333333-3333-4333-8333-333333333333';
      const physicalId = '44444444-4444-4444-8444-444444444444';
      const retry = recoveredParent || scenario === 'retry' || scenario === 'wrong_attempt' || scenario === 'other_slot';
      const invocations = [rootId, actionId, ...(retry ? [physicalId] : [])].map((id, position) => {
        const index = WorkflowRunInvocationIndexV1Schema.parse({ id, runId, parentRecordId: position ? rootId : null,
          sequence: String(position), memberOrdinal: position === 2 && scenario === 'other_slot' ? '1' : '0',
          attempt: position === 2 ? '1' : '0', contentRevision: '0', lifecycle: position === 1 && retry ? 'superseded' : 'running',
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
          blockKind: position ? 'action' : 'root', invocationPath: { blockId: position ? 'read' : '$root', scope: [] },
          attempt: index.attempt, logicalInvocationRecordId: position === 2 && scenario !== 'wrong_attempt' ? actionId : id,
          ...(position === 2 ? { previousAttemptRecordId: actionId } : {}) });
        return { index, parentRevision: 0, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
            recordId: id, sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt }, progress,
        })) };
      });
      if (recoveredParent) {
        const parentIds = ['66666666-6666-4666-8666-666666666666', '77777777-7777-4777-8777-777777777777', '88888888-8888-4888-8888-888888888888'];
        for (const [attempt, id] of parentIds.entries()) {
          const index = WorkflowRunInvocationIndexV1Schema.parse({ ...invocations[0]!.index, id, parentRecordId: rootId,
            sequence: String(invocations.length), attempt: String(attempt), lifecycle: attempt === 2 ? 'running' : 'superseded' });
          const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'if', invocationPath: { blockId: 'selected', scope: [] }, attempt: index.attempt,
            logicalInvocationRecordId: parentIds[0], ...(attempt ? { previousAttemptRecordId: parentIds[attempt - 1] } : {}),
            container: { kind: 'if', selected: 'then', nextBlockOrdinal: '0' } });
          invocations.push({ index, parentRevision: 0, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
              recordId: id, sequence: index.sequence, parentRecordId: rootId, memberOrdinal: index.memberOrdinal, attempt: index.attempt }, progress })) });
        }
        for (const position of [1, 2]) {
          const item = invocations[position]!;
          item.index.parentRecordId = position === 1 ? parentIds[0]! : parentIds[2]!;
          item.contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId: item.index.id,
              sequence: item.index.sequence, parentRecordId: item.index.parentRecordId, memberOrdinal: item.index.memberOrdinal, attempt: item.index.attempt },
            progress: { kind: 'happier.workflow-progress.v1', blockKind: 'action', invocationPath: { blockId: 'read', scope: [] },
              attempt: item.index.attempt, logicalInvocationRecordId: actionId, ...(position === 2 ? { previousAttemptRecordId: actionId } : {}) } }));
        }
      }
      for (let ordinal = 0; ordinal < unrelated.length; ordinal += 1) {
        const id = `55555555-5555-4555-8555-${String(ordinal).padStart(12, '0')}`;
        const index = WorkflowRunInvocationIndexV1Schema.parse({ ...invocations[1]!.index,
          id, sequence: String(ordinal + 2), memberOrdinal: String(ordinal + 1), lifecycle: 'completed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
          blockKind: 'action', invocationPath: { blockId: unrelated[ordinal]!.id, scope: [] },
          attempt: '0', logicalInvocationRecordId: id });
        invocations.push({ index, parentRevision: 0, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
            recordId: id, sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt }, progress,
        })) });
      }
      const cost = { pages: 0, historyPages: 0, envelopes: 0, bytes: 0 };
      const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
        if (scenario === 'unreadable') throw new Error('storage_unavailable');
        if (operation.operation === 'get') return snapshot;
        // The public history-content transport supplies the complete ancestry
        // across pages; scope admission must not reopen the Run per ancestor.
        if (operation.operation === 'invocations.get') throw new Error('individual_scope_detail_read');
        if (operation.operation === 'invocations.list') {
          const selected = invocations.filter(row =>
            (operation.invocationId === undefined || row.index.id === operation.invocationId)
            && (operation.parentRecordId === undefined || row.index.parentRecordId === operation.parentRecordId)
            && (operation.memberOrdinal === undefined || row.index.memberOrdinal === operation.memberOrdinal));
          const exact = operation.invocationId !== undefined || operation.parentRecordId !== undefined;
          const rows = exact ? selected : operation.cursor === 'action-page' ? selected.slice(1) : selected.slice(0, 1);
          cost.pages += 1;
          if (!exact) cost.historyPages += 1;
          if (operation.progressEnvelopes === true) {
            cost.envelopes += rows.length;
            cost.bytes += rows.reduce((sum, row) => sum + Buffer.byteLength(row.contentEnvelope), 0);
          }
          return { invocations: rows.map(row => row.index), parentRevision: 0,
            ...(!exact && operation.cursor === undefined ? { nextCursor: 'action-page' } : {}),
            ...(operation.progressEnvelopes === true ? { keyCensus: snapshot.keyCensus,
              progressEnvelopesByInvocationId: Object.fromEntries(rows.map(row => [row.index.id, row.contentEnvelope])) } : {}) };
        }
        throw new Error('unexpected_storage_operation');
      } }));
      const context: ActionExecutorContext = { surface: 'agent', serverId: 'home',
        actionRequestId: `${runId}/${actionId}/${retry ? '1' : '0'}`,
        ...(scenario === 'originless' ? {} : { defaultSessionId: 'origin-1' }),
        ...(scenario === 'session_caller' ? { sessionListAccess: 'current_session' as const } : {}),
        actionCaller: scenario === 'session_caller' ? { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 }
          : { kind: 'workflowRun', runId, authorization: materialized.snapshot.authorization } };
      const deps = { sessionList: async () => ({ sessions: [] }),
        workflowAction: async args => {
          return owner.execute(args);
        },
        resolveSessionReference: async ({ sessionId }) => {
          reads.push(sessionId ?? '');
          return scenario === 'revoked' || scenario === 'revoked_recovered_parent' ? { kind: 'none' as const } : { kind: 'unique' as const,
            address: scenario === 'miswired' ? { ...address, sessionId: 'other' } : address };
        },
      } satisfies Pick<ActionExecutorDeps, 'sessionList' | 'workflowAction' | 'resolveSessionReference'>;
      const result = resolveActionCurrentSessionScopeFailure(scopedActionId, {
        sessionId: scenario === 'different' ? 'other' : address.sessionId,
        ...(scenario === 'foreign_home' ? { serverId: 'other-home' } : {}),
      }, context, { sessionId: 'current_session' }, deps);
      if (scenario === 'unreadable') {
        await expect(result).rejects.toMatchObject({ code: 'storage_unavailable' });
        expect(reads).toEqual([]);
        return;
      }
      const failure = await result;
      if (scenario === 'admitted' || scenario === 'scale' || scenario === 'originless' || scenario === 'retry' || scenario === 'recovered_parent') {
        expect(failure).toBeNull();
        expect(reads).toEqual([address.sessionId]);
      } else expect(failure).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
      if (scenario === 'revoked_recovered_parent') expect(reads).toEqual([address.sessionId]);
      if (recoveredParent) expect(cost.historyPages).toBe(0);
      if (scenario === 'scale') {
        console.info('PERF-FIN-RT scope cost', JSON.stringify(cost));
        expect(cost.historyPages).toBe(0);
        expect(cost.envelopes).toBe(2);
      }
    });

  it.each(['source', 'explicit', 'originless'] as const)('admits the exact %s reviewSession through the public start owner and rejoins it', async scenario => {
    const source = { serverId: 'home', sessionId: 'origin-1' };
    const target = scenario === 'source' ? source : { serverId: 'home', sessionId: 'review-target' };
    let committed: ReturnType<typeof runSnapshot> | undefined;
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') {
        if (committed) return committed;
        throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      }
      if (operation.operation === 'invocations.list') return { invocations: [] };
      if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
      committed = { ...runSnapshot(), acceptedEnvelope: String(operation.acceptedEnvelope) };
      return { kind: 'created', run: committed.run };
    } }), prepareWorkspace: async () => ({ ok: true, workspaceTarget: {
      project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ roleSelection: { defaultEngine: { agentTargetKey: 'agent:happier.agent.codex/codex' },
        availableAgentTargetKeys: ['agent:happier.agent.codex/codex'] }, effects: {
        resolveTargetAvailability: async () => true, // Machine/native availability boundary
        resolveSessionTarget: async value => value === source.sessionId || JSON.stringify(value) === JSON.stringify(source)
          ? { address: source, machineId: 'machine-a' }
          : JSON.stringify(value) === JSON.stringify(target) ? { address: target, machineId: 'review-machine' } : null,
        readActionContract: async id => {
          const parsed = ActionIdSchema.safeParse(id);
          if (!parsed.success) return null;
          const spec = getActionSpec(parsed.data);
          return freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(spec));
        },
      } }),
    });
    const args = { actionId: 'workflow.run.start' as const,
      input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition: REVIEW_AND_CONVERGE_WORKFLOW_V1 },
        inputs: { reviewers: [{ kind: 'engine', engineId: 'agent:happier.agent.codex/codex' }], ...(scenario === 'source' ? {} : { reviewSession: target }) } }),
      context: { surface: 'ui' as const, authority: 'present_user' as const, callerPermissionMode: 'default',
        ...(scenario === 'originless' ? {} : { defaultSessionId: source.sessionId }),
        externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } } };
    await expect(owner.execute(args)).resolves.toMatchObject({ admission: 'created' });
    const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      envelope: parseWorkflowStoredContentEnvelopeV1(committed!.acceptedEnvelope)!,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId } });
    expect(accepted).toMatchObject({ kind: 'available', content: { inputs: { reviewSession: target },
      materializedLeaves: expect.arrayContaining([
        expect.objectContaining({ blockId: 'review', actionInput: expect.objectContaining({ sessionId: target.sessionId }) }),
      ]) } });
    await expect(owner.execute(args)).resolves.toMatchObject({ admission: 'existing' });
  });
  it('starts an input-bound engine roster through the ordinary Action and rejoins its accepted snapshot', async () => {
    const engines = [
      { agentTarget: { kind: 'agent', identity: { pluginId: 'external.agent', localId: 'answerer' } } },
      { agentTarget: { kind: 'agent', identity: { pluginId: 'external.agent', localId: 'reviewer' } } },
    ];
    const authored = { version: 1, inputs: [{ name: 'engines', valueType: 'json', required: true }], defaults: {}, blocks: [{
      kind: 'loop', id: 'panel', repetition: { kind: 'items', items: { kind: 'input', name: 'engines' },
        execution: 'parallel', failurePolicy: 'collect_outcomes' }, body: [{
        kind: 'step', id: 'answer', document: { text: 'Answer independently.', references: [], attachments: [] },
        execution: { engine: { kind: 'item', field: 'value' }, conversation: { kind: 'fresh' } },
      }],
    }] };
    let committed: ReturnType<typeof runSnapshot> | undefined;
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') {
        if (committed) return committed;
        throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      }
      if (operation.operation === 'invocations.list') return { invocations: [] };
      if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
      committed = { ...runSnapshot(), acceptedEnvelope: String(operation.acceptedEnvelope) };
      return { kind: 'created', run: committed.run };
    } }), prepareWorkspace: async () => ({ ok: true, workspaceTarget: {
      project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    const input = WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition: authored }, inputs: { engines } });
    const actionRequestAttributionV1 = { requestRef: 'accepted-input', requester: { serverId: 'home', accountId: 'bob' },
      persona: { serverId: 'home', sessionId: 'release-bot' }, origin: null };
    const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
      'discussion.invite': { approvalRequiredSurfaces: ['ui'] },
    } });
    const context = { surface: 'ui' as const, authority: 'present_user' as const, callerPermissionMode: 'default', defaultSessionId: 'origin-1',
      actionRequestAttributionV1, actionsSettings, approvalProfileId: 'profile:review', approvalProfileTeamOrGroupDerived: true,
      externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } };
    await expect(owner.execute({ actionId: 'workflow.run.start', input, context })).resolves.toMatchObject({ admission: 'created' });
    const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      envelope: parseWorkflowStoredContentEnvelopeV1(committed!.acceptedEnvelope)!,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId } });
    expect(accepted).toMatchObject({ kind: 'available', content: { origin: { kind: 'direct', originSessionId: 'origin-1', actionRequestAttributionV1,
      actionPolicy: { surface: 'ui', authority: 'present_user', actionsSettings: { v: 1, actions: actionsSettings.actions },
        approvalProfileId: 'profile:review', approvalProfileTeamOrGroupDerived: true } },
      materializedLeaves: [{ engineBindings: { selections: engines.map(value => ({ value, selection: { agentTarget: value.agentTarget } })) } }] } });
    // The start's profile stays with the Run; each new Session picks its own defaults.
    if (accepted.kind !== 'available') throw new Error('accepted_snapshot_unavailable');
    const { selections } = accepted.content.materializedLeaves[0]!.engineBindings!;
    expect(selections.map(({ selection }) => selection.approvalProfileId)).toEqual([undefined, undefined]);
    await expect(owner.execute({ actionId: 'workflow.run.start', input, context })).resolves.toMatchObject({ admission: 'existing' });
  });
  it.each(['plain', 'e2ee'] as const)('decodes each large accepted snapshot once per Run list open (%s)', async mode => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const { encryption, census: accountCensus } = await currentRunAccountFixture(mode);
    const largeDefinition = { ...definition, blocks: Array.from({ length: 100 }, (_, i) => ({
      kind: 'wait' as const, id: `review-${i}`, document: { text: 'Review the proposed implementation. '.repeat(30), references: [], attachments: [] },
      result: { kind: 'text' as const },
    })) };
    const acceptedResult = await materializeWorkflowAcceptedSnapshotV1({ definition: largeDefinition,
      context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct', originSessionId: 'origin-1' }, authorization: { principal: { kind: 'host' } },
        metadata: { title: 'Large accepted Run' } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
    if (!acceptedResult.ok) throw new Error(`large_snapshot_fixture_failed: ${acceptedResult.error.code}`);
    // Keep the regression small; the opt-in benchmark exercises the captured
    // representative page size without making every suite run a CPU benchmark.
    const snapshots = await Promise.all(Array.from({ length: process.env.HAPPIER_PERF_C24_MEASURE === '1' ? 43 : 2 }, async (_, i) => {
      const snapshot = runSnapshot();
      const id = `perf-c24-run-${i}`;
      const prepared = await prepareWorkflowRunDataKeyV1({ accountId: 'account-1', encryption, census: accountCensus, randomBytes });
      const key = prepared.recipientKeyEnvelopes[0]?.encryptedDataKey ?? null;
      return { ...snapshot, run: { ...snapshot.run, id },
        keyCensus: WorkflowRunRecipientCensusResponseV1Schema.parse({ ...snapshot.keyCensus, runId: id,
          encryptionMode: mode, ownerAccountCurrentness: encryption.witness, dataEncryptionKey: key, callerDataEncryptionKey: key }),
        ...sealWorkflowRunAcceptedEnvelopesV1({
          ...prepared.runCrypto, randomBytes, accountId: 'account-1', runId: id,
          acceptedSnapshot: acceptedResult.snapshot,
        }),
      };
    }));
    const page = { runs: snapshots.map(snapshot => snapshot.run),
      displayEnvelopesByRunId: Object.fromEntries(snapshots.map(snapshot => [snapshot.run.id, snapshot.displayEnvelope])),
      keyCensusByRunId: Object.fromEntries(snapshots.map(snapshot => [snapshot.run.id, snapshot.keyCensus])) };
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation !== 'list') throw new Error('list_must_use_batched_page');
      return page;
    } }), resolveEncryption: async () => encryption, randomBytes });
    const ciphertexts = new Set(snapshots.flatMap(snapshot => {
      const envelope = parseWorkflowStoredContentEnvelopeV1(snapshot.displayEnvelope);
      return envelope?.t === 'encrypted' ? [envelope.c.slice('wfr1:'.length)] : [];
    }));
    // Instrumentation only: both spies call the real codec. Filter out the
    // independent recipient-key codec so this measures accepted-snapshot work.
    const decode = vi.spyOn(base64, 'decodeBase64');
    const encode = vi.spyOn(base64, 'encodeBase64');
    const measurements: { ms: number; decodes: number; encodes: number }[] = [];
    try {
      for (let demand = 0; demand < 3; demand++) {
        decode.mockClear(); encode.mockClear();
        const started = performance.now();
        const result = await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} });
        const ms = performance.now() - started;
        expect(result).toMatchObject({ runs: snapshots.map(snapshot => ({ id: snapshot.run.id,
          startedBy: 'user', where: { machineId: 'machine-a', directory: '/repo' } })),
          metadataByRunId: Object.fromEntries(snapshots.map(snapshot => [snapshot.run.id,
            { kind: 'available', value: { title: 'Large accepted Run' } }])) });
        measurements.push({ ms,
          decodes: decode.mock.calls.filter(([value]) => ciphertexts.has(value)).length,
          encodes: encode.mock.results.filter(result => result.type === 'return' && ciphertexts.has(result.value)).length });
      }
      if (process.env.HAPPIER_PERF_C24_MEASURE === '1') console.info('PERF-C24', JSON.stringify({
        mode, runs: snapshots.length, steps: largeDefinition.blocks.length,
        envelopeUtf8Bytes: new TextEncoder().encode(snapshots[0]!.acceptedEnvelope).byteLength, measurements,
      }));
      expect(measurements.map(({ decodes, encodes }) => ({ decodes, encodes })))
        .toEqual(Array.from({ length: 3 }, () => ({
          decodes: mode === 'e2ee' ? snapshots.length : 0, encodes: 0,
        })));
    } finally { decode.mockRestore(); encode.mockRestore(); }
  });

  it('returns only admitted-Machine trigger History when the caller omits machineId', async () => {
    const triggerId = crypto.randomUUID();
    const history = ['machine-a', 'machine-b'].map(machineId => ({
      machineId,
      entry: { v: 1, id: `outcome-${machineId}`, triggerId, automationId: 'automation-1',
        disposition: 'filter_rejected', observedAt: 1, contentLocked: true },
    }));
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      if (operation.operation !== 'list') throw new Error('expected_workflow_run_list');
      const { machineId } = WorkflowRunListRequestV1Schema.parse(operation.request);
      return {
        runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {},
        triggerDispositions: history.filter(row => machineId === undefined || row.machineId === machineId).map(row => row.entry),
      };
    } }));
    const input = { triggerId, includeTriggerDispositions: true };
    const externalActionTarget = { kind: 'machine', machineId: 'machine-a' } as const;
    await expect(owner.execute({ actionId: 'workflow.run.list', input, context: { externalActionTarget } }))
      .resolves.toMatchObject({ triggerDispositions: [history[0]!.entry] });
    await expect(owner.execute({ actionId: 'workflow.run.list', input, context: {} }))
      .resolves.toMatchObject({ triggerDispositions: history.map(row => row.entry) });
    await expect(owner.execute({
      actionId: 'workflow.run.list', input, context: {
        externalActionTarget: { ...externalActionTarget, project: { machineId: externalActionTarget.machineId, directory: '/repo' } },
      },
    })).rejects.toMatchObject({ code: 'target_unavailable' });
    await expect(owner.execute({
      actionId: 'workflow.run.list', input, context: { externalActionTarget: { kind: 'session', sessionId: 'session-a' } },
    })).rejects.toMatchObject({ code: 'target_unavailable' });
  });

  it('lets automatic work act on Run content only under a key the Account made', async () => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const acceptedSnapshot = acceptedSnapshotResult.snapshot;
    const { encryption, census } = await currentE2eeRunAccountFixture();
    const ownerPublicKey = census.ownerWriteRecipient;
    if (ownerPublicKey?.kind !== 'other') throw new Error('expected the Account public key');
    const read = async (madeBy: 'account' | 'home') => {
      // Home knows only the Account's public key.
      const key = await prepareWorkflowRunDataKeyV1({ accountId: census.ownerAccountId, randomBytes, ...(madeBy === 'account'
        ? { encryption, census } : { targetAccountRecipient: { recipientAccountId: census.ownerAccountId,
          publicKey: base64.decodeBase64(ownerPublicKey.publicKey), bindingFingerprint: ownerPublicKey.bindingFingerprint } }) });
      const encryptedDataKey = key.recipientKeyEnvelopes[0]!.encryptedDataKey;
      const snapshot = runSnapshot();
      snapshot.keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({ ...census,
        dataEncryptionKey: encryptedDataKey, callerDataEncryptionKey: encryptedDataKey });
      snapshot.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        ...key.runCrypto, randomBytes, binding: { v: 1, purpose: 'accepted_snapshot', accountId: census.ownerAccountId, runId }, acceptedSnapshot }));
      const result = { title: 'The ordinary root result' };
      const suiteAnswerRecording = { kind: 'suite-answer-recording.v1' as const, serviceId: 'maps', answers: [
        { method: 'GET', path: '/maps', headers: {}, status: 200 },
      ] };
      const index = WorkflowRunInvocationIndexV1Schema.parse({ id: 'root', runId, sequence: '0', parentRecordId: null, memberOrdinal: '0',
        attempt: '0', contentRevision: '1', lifecycle: 'completed', createdAt: snapshot.run.createdAt, updatedAt: snapshot.run.updatedAt });
      const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        ...key.runCrypto, randomBytes, binding: { v: 1, purpose: 'invocation_progress', accountId: census.ownerAccountId, runId,
          recordId: index.id, sequence: index.sequence, parentRecordId: null, memberOrdinal: '0', attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root', attempt: '0', logicalInvocationRecordId: index.id,
          invocationPath: { blockId: '$root', scope: [] }, result } }));
      const filmEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowInvocationFilmStoredEnvelopeV1({
        ...key.runCrypto, randomBytes, binding: { v: 1, purpose: 'invocation_film', accountId: census.ownerAccountId, runId, recordId: index.id },
        film: { status: 'suite_answers', recording: suiteAnswerRecording }, }));
      const resultEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
        ...key.runCrypto, randomBytes, binding: { v: 1, purpose: 'final_result', accountId: census.ownerAccountId, runId },
        finalResult: { kind: 'happier.workflow-final-result.v1', result: { kind: 'text', value: 'Fix this' }, producerInvocation: { recordId: index.id } } }));
      // Storage is the system boundary; every key and content codec stays real.
      const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') return snapshot;
        if (operation.operation === 'wait') return { observation: 'terminal', matchedCondition: 'terminal',
          run: { ...snapshot.run, state: 'succeeded' }, resultEnvelope, keyCensus: snapshot.keyCensus };
        if (operation.operation === 'invocations.get') return { invocation: { index, contentEnvelope, filmEnvelope, parentRevision: 1 } };
        if (operation.operation === 'invocations.list') return { invocations: [index], parentRevision: 1,
          keyCensus: snapshot.keyCensus, progressEnvelopesByInvocationId: { [index.id]: contentEnvelope } };
        throw new Error(`unexpected_storage_operation:${operation.operation}`);
      } }), resolveEncryption: async () => encryption, resolveSubjectServerId: async () => runFixtureHomeId, randomBytes });
      const exact = (context: ActionExecutorContext) => owner.execute({
        actionId: 'workflow.run.invocations.get', input: { runId, invocationId: index.id }, context,
      });
      await expect(exact({ surface: 'ui' })).resolves.toMatchObject({ invocation: { progress: { result } }, suiteAnswerRecording });
      for (const context of [{ surface: 'agent' }, { surface: 'mcp' },
        { surface: 'ui', actionCaller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 } }] as const) {
        const response = await exact(context);
        expect(response).toMatchObject({ invocation: { progress: { result } } });
        expect(response).not.toHaveProperty('suiteAnswerRecording');
      }
      const list = await owner.execute({
        actionId: 'workflow.run.invocations.list', input: { runId, includeContent: true }, context: { surface: 'ui' },
      });
      expect(JSON.stringify(list)).not.toContain('suiteAnswerRecording');
      const outcome = async (work: Promise<unknown>) => await work.then(() => 'read', error => readActionErrorCodeV1(error));
      const direct = async (context: ActionExecutorContext) => [
        await outcome(owner.execute({ actionId: 'workflow.run.get', input: { runId }, context })),
        await outcome(owner.execute({ actionId: 'workflow.run.invocations.list', input: { runId, includeContent: true }, context })),
        await outcome(owner.execute({ actionId: 'workflow.run.invocations.get', input: { runId, invocationId: index.id }, context })),
        await outcome(owner.execute({ actionId: 'workflow.run.wait', input: { runId, conditions: ['terminal'] }, context })),
      ];
      // Closing a preview reads its creating Run a second time while the teardown is prepared.
      const teardown = async (authority: 'present_user' | 'account_automation') => {
        let settled = 'not_read';
        await readDeploymentPreparation({
          workflowAction: args => owner.execute({ actionId: 'workflow.run.invocations.get',
            input: { runId, invocationId: index.id }, context: args.context }),
          prepareDeploymentTeardown: async request => {
            settled = await outcome(request.readWorkflowInvocation({ runId, invocationId: index.id }));
            return { ok: false, errorCode: 'deployment_unavailable', error: 'deployment_unavailable' };
          },
        }, 'deployments.teardown', { serverId: 'home', environmentId: 'environment', targetLinkId: 'data', expectedRevision: 1,
          expectedTargetLinkRevision: 1, requestKey: 'close', reason: 'previewClosed', dataCreation: { runId, invocationId: index.id } },
        { surface: 'cli', authority, actionCaller: { kind: 'host' } });
        return settled;
      };
      return { person: await direct({}), automatic: await direct({ accountMadeRunContentOnly: true }),
        teardown: [await teardown('present_user'), await teardown('account_automation')] };
    };
    await expect(read('account')).resolves.toEqual({ person: ['read', 'read', 'read', 'read'], automatic: ['read', 'read', 'read', 'read'], teardown: ['read', 'read'] });
    await expect(read('home')).resolves.toEqual({ person: ['read', 'read', 'read', 'read'],
      automatic: ['waiting_for_keys', 'waiting_for_keys', 'waiting_for_keys', 'waiting_for_keys'], teardown: ['read', 'waiting_for_keys'] });
  });

  it('opens an E2EE Run page from its batched census without depending on per-Run census reads', async () => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const { encryption, census: accountCensus } = await currentE2eeRunAccountFixture();
    const snapshots = await Promise.all([runId, '22222222-2222-4222-8222-222222222222'].map(async id => {
      const snapshot = runSnapshot();
      const prepared = await prepareWorkflowRunDataKeyV1({ accountId: 'account-1', encryption, census: accountCensus, randomBytes });
      const key = prepared.recipientKeyEnvelopes[0]!.encryptedDataKey;
      return { ...snapshot, run: { ...snapshot.run, id },
        keyCensus: WorkflowRunRecipientCensusResponseV1Schema.parse({ ...snapshot.keyCensus, runId: id,
          encryptionMode: 'e2ee', ownerAccountCurrentness: encryption.witness, dataEncryptionKey: key, callerDataEncryptionKey: key }),
        ...sealWorkflowRunAcceptedEnvelopesV1({
          ...prepared.runCrypto, randomBytes, accountId: 'account-1', runId: id,
          acceptedSnapshot: { ...acceptedSnapshotResult.snapshot, metadata: { title: 'Readable from the page' } },
        }),
      };
    }));
    // Storage is the system boundary. The authorized page already carries each
    // census; an unavailable redundant endpoint must not lock readable content.
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation !== 'list') throw new Error('redundant_census_unavailable');
      return { runs: snapshots.map(snapshot => snapshot.run),
        displayEnvelopesByRunId: Object.fromEntries(snapshots.map(snapshot => [snapshot.run.id, snapshot.displayEnvelope])),
        keyCensusByRunId: Object.fromEntries(snapshots.map(snapshot => [snapshot.run.id, snapshot.keyCensus])) };
    } }), resolveEncryption: async () => encryption, randomBytes });
    await expect(owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} })).resolves.toMatchObject({
      runs: snapshots.map(snapshot => ({ id: snapshot.run.id, where: { machineId: 'machine-a', directory: '/repo' }, startedBy: 'user' })),
      metadataByRunId: Object.fromEntries(snapshots.map(snapshot => [snapshot.run.id,
        { kind: 'available', value: { title: 'Readable from the page' } }])),
    });
  });

  it.each([
    { nested: false, waitOnly: false, carrier: 'snapshot' },
    { nested: true, waitOnly: false, carrier: 'snapshot' },
    { nested: false, waitOnly: true, carrier: 'snapshot' },
    { nested: false, waitOnly: true, carrier: 'snapshot', dated: true },
    // An attention page ships row-sized display summaries; the held step's authored name travels in the summary.
    { nested: false, waitOnly: false, carrier: 'summary' },
    { nested: true, waitOnly: false, carrier: 'summary' },
    { nested: false, waitOnly: true, carrier: 'summary' },
    { nested: true, waitOnly: false, carrier: 'snapshot', endLists: true },
    { nested: true, waitOnly: false, carrier: 'summary', endLists: true },
  ] as const)('projects held step identity independently of its authored label ($nested, $waitOnly, $carrier, $endLists, dated: $dated)', async test => {
    const { nested, waitOnly, carrier } = test;
    const endLists = 'endLists' in test;
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const childResult = validateWorkflowDefinition({ version: 1, defaults: {}, blocks: waitOnly ? [{ kind: 'wait', id: 'review',
      document: { text: 'Review it', references: [], attachments: [] }, result: { kind: 'text' } }] : [{ kind: 'parallel', id: 'lanes', failurePolicy: 'collect_outcomes',
      branches: [{ id: 'changelog', name: 'Changelog', blocks: [{ kind: 'wait', id: 'review', name: 'Review the changelog',
        document: { text: 'Review it', references: [], attachments: [] }, result: { kind: 'text' } }] }] }] });
    if (!childResult.normalizedDefinition) throw new Error(JSON.stringify(childResult.issues));
    const prelude = { kind: 'wait', id: 'prelude', document: { text: 'Ready?', references: [], attachments: [] } } as const;
    const child = endLists
      ? { ...childResult.normalizedDefinition, blocks: [prelude], alwaysAtEnd: childResult.normalizedDefinition.blocks }
      : childResult.normalizedDefinition;
    const call = { kind: 'workflow', id: 'child', workflowRef: 'builtin:child', input: {} } as const;
    const accepted = WorkflowAcceptedSnapshotV1Schema.parse({ ...acceptedSnapshotResult.snapshot,
      definition: nested ? { version: 1, inputs: [], defaults: {},
        ...(endLists ? { blocks: [prelude], alwaysAtEnd: [call] } : { blocks: [call] }) } : child,
      frozenChildren: nested ? { 'builtin:child': child } : {},
    });
    const snapshot = runSnapshot();
    snapshot.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId }, acceptedSnapshot: accepted,
    }));
    const heldCount = waitOnly ? 1 : 5;
    const index = { id: 'held-review', runId, sequence: '4', parentRecordId: waitOnly ? 'root-frame' : 'branch-frame', memberOrdinal: '0', attempt: '0',
      contentRevision: '7', lifecycle: 'waiting_for_review' as const, createdAt: snapshot.run.createdAt, updatedAt: snapshot.run.updatedAt };
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
        recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'wait', attempt: '0', logicalInvocationRecordId: index.id,
        invocationPath: { blockId: 'review', scope: [...(nested ? [{ kind: 'workflow' as const, blockId: 'child' }] : []),
          ...(waitOnly ? [] : [{ kind: 'branch' as const, blockId: 'lanes', branchId: 'changelog' }])] } },
    }));
    const addStoredWaitDate = (encoded: string): string => {
      const envelope = JSON.parse(encoded);
      envelope.v.content.wait = { waitEndsAt: new Date(1_798_500_000_000).toISOString() };
      return JSON.stringify(envelope);
    };
    let heldFact: unknown = 'dated' in test
      ? {
          index: { ...index, waitEndsAt: 1_798_500_000_000 },
          contentEnvelope: addStoredWaitDate(contentEnvelope),
        }
      : { index, contentEnvelope };
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      if (operation.operation === 'get' && carrier === 'snapshot') {
        return { ...snapshot, run: { ...snapshot.run, state: 'waiting_for_review', heldCount }, heldProgress: heldFact };
      }
      if (operation.operation !== 'list') throw new Error('attention_must_not_read_per_run_detail');
      const request = WorkflowRunListRequestV1Schema.parse(operation.request);
      const carriesHold = request.attention === 'required' || request.runIds?.includes(runId);
      return { runs: [{ ...snapshot.run, state: 'waiting_for_review', attentionRequired: true, invocationAttentionRequired: true, heldCount }],
        displayEnvelopesByRunId: { [runId]: sealPlainRunDisplay(accepted) },
        keyCensusByRunId: { [runId]: snapshot.keyCensus },
        ...(carriesHold ? { heldProgressByRunId: { [runId]: heldFact } } : {}) };
    } }));
    const expectedHeldStep = waitOnly ? { invocationId: index.id, label: 'wait' }
      : { invocationId: index.id, label: 'Review the changelog', laneLabel: 'Changelog' };
    const result = await owner.execute({ actionId: 'workflow.run.list', input: { attention: 'required' }, context: {} });
    expect(result).toMatchObject({ runs: [{ heldCount, heldStep: expectedHeldStep }] });
    expect(await owner.execute({ actionId: 'workflow.run.list', input: { runIds: [runId] }, context: {} }))
      .toMatchObject({ runs: [{ heldCount, heldStep: expectedHeldStep }] });
    const get = () => owner.execute({ actionId: 'workflow.run.get', input: { runId, includeUsage: false }, context: {} });
    if (carrier === 'snapshot') expect(WorkflowRunGetResultV1Schema.parse(await get()).run.heldStep).toEqual({ ...expectedHeldStep, attempt: index.attempt });
    for (const unavailable of [null, { index: { ...index, lifecycle: 'completed' }, contentEnvelope },
      { index: { ...index, runId: 'other-run' }, contentEnvelope }, { index: { ...index, id: 'other-record' }, contentEnvelope }]) {
      heldFact = unavailable;
      expect(await owner.execute({ actionId: 'workflow.run.list', input: { attention: 'required' }, context: {} }))
        .toMatchObject({ runs: [{ heldCount, heldStep: null, startedBy: 'user', where: { directory: '/repo' } }] });
      if (carrier === 'snapshot') expect(WorkflowRunGetResultV1Schema.parse(await get()).run.heldStep).toBeNull();
    }
    expect(await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} }))
      .toMatchObject({ runs: [{ heldStep: undefined }] });
  });
  it('opens only the bound child permission hold on exact reads and attention pages', async () => {
    const snapshot = runSnapshot();
    const sessionId = 'child-session';
    const index = { id: 'held-child', runId, sequence: '4', parentRecordId: 'root-frame', memberOrdinal: '0', attempt: '0',
      contentRevision: '7', lifecycle: 'waiting_for_approval' as const, createdAt: snapshot.run.createdAt, updatedAt: snapshot.run.updatedAt };
    const contentEnvelope = (pending: boolean) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
        recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: '0', logicalInvocationRecordId: index.id,
        invocationPath: { blockId: 'work', scope: [] }, execution: { kind: 'session', sessionId, localInputId: 'local-input' },
        ...pending ? { sessionPermissionPending: true } : {} },
    }));
    let first: unknown = [];
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') return { ...snapshot, heldProgress: first };
      if (operation.operation !== 'list') throw new Error('attention_must_not_read_per_run_detail_or_session');
      return { runs: [snapshot.run], displayEnvelopesByRunId: { [runId]: snapshot.displayEnvelope },
        keyCensusByRunId: { [runId]: snapshot.keyCensus }, heldProgressByRunId: { [runId]: first } };
    } }));
    const expected = { kind: 'child_session_permission', sessionId, invocationId: index.id, label: 'step' };
    const get = async () => WorkflowRunGetResultV1Schema.parse(await owner.execute({
      actionId: 'workflow.run.get', input: { runId, includeUsage: false }, context: {},
    })).run.heldStep;
    const list = async () => owner.execute({ actionId: 'workflow.run.list', input: { attention: 'required' }, context: {} });
    first = [{ index, contentEnvelope: contentEnvelope(false) }, { index, contentEnvelope: contentEnvelope(true) }];
    expect(await get()).toEqual(expected);
    expect(await list()).toMatchObject({ runs: [{ heldStep: expected }] });
    for (const unavailable of [{ ...index, lifecycle: 'running' }, { ...index, id: 'unbound-invocation' }, { ...index, runId: 'other-run' }]) {
      first = [{ index: unavailable, contentEnvelope: contentEnvelope(true) }];
      expect(await get()).toBeNull();
      expect(await list()).toMatchObject({ runs: [{ heldStep: null }] });
    }
  });

  it('says that no folder was named, and how to name one', async () => {
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async () => { throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' }); } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: { runId, source: { kind: 'inline', definition } },
      context: { surface: 'cli', externalActionTarget: { kind: 'machine', machineId: 'machine-a' } },
    }).catch(normalizeWorkflowActionThrownError)).resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable',
      error: expect.stringMatching(/folder.*--project-directory <path>.*--machine-id <id>/),
      details: { code: 'target_unavailable', reason: 'workspace_unavailable' } });
  });

  it.each(['workspace_unavailable', 'workspace_conflict', 'committed_revision_unavailable'] as const)(
    'preserves the workspace preparation refusal %s before admission', async (code) => {
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async () => { throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' }); } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      prepareWorkspace: async () => ({ ok: false, code }),
    });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: { runId, source: { kind: 'inline', definition } },
      context: { surface: 'ui', externalActionTarget: { kind: 'machine', machineId: 'machine-a',
        project: { machineId: 'machine-a', directory: '/repo' } } },
    }).catch(normalizeWorkflowActionThrownError)).resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable',
      details: { code: 'target_unavailable', reason: 'workspace_unavailable', errorCode: code } });
  });
  it.each([
    ['Review & converge', REVIEW_AND_CONVERGE_WORKFLOW_V1, { reviewers: [{ kind: 'engine', engineId: 'agent:happier.agent.codex/codex' }] }, 4, undefined],
    ['Plan with a panel', PLAN_WITH_A_PANEL_WORKFLOW_V1, { request: 'Plan the change', engines: ['agent:happier.agent.codex/codex'] }, 4, undefined],
    ...(['review.start', 'subagents.plan.start'] as const).map(actionId => [actionId, {
      version: 1, defaults: {}, blocks: [
        { kind: 'wait', id: 'choose', document: { text: 'Choose engines', references: [], attachments: [] },
          result: { kind: 'json', schema: { type: 'array', items: actionId === 'review.start'
            ? { type: 'object', properties: { kind: { const: 'engine' }, engineId: { type: 'string' } }, required: ['kind', 'engineId'] }
            : { type: 'string' } } } },
        { kind: 'action', id: 'panel', actionId, input: {
          [actionId === 'review.start' ? 'reviewers' : 'backendTargetKeys']: {
            kind: 'result', producer: { blockId: 'choose', scope: { kind: 'current' } }, path: [],
          },
          ...(actionId === 'review.start' ? { sessionId: { kind: 'origin_session_id' } }
            : { target: { kind: 'literal', value: { kind: 'detached' } } }),
          instructions: { kind: 'literal', value: 'Plan or review the change' },
        } },
      ],
    }, {}, 2, actionId === 'review.start' ? 'reviewers' : 'backendTargetKeys'] as const),
  ] as const)('preserves proved authority for agent-started %s with invoke-time choices', async (name, authored, inputs, workDepthLimit, deferredInputField) => {
    let committed: ReturnType<typeof runSnapshot> | undefined;
    const target = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') {
          if (!committed) throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
          return committed;
        }
        if (operation.operation === 'invocations.list') return { invocations: [] };
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        committed = { ...runSnapshot(), acceptedEnvelope: String(operation.acceptedEnvelope) };
        return { kind: 'created', run: committed.run };
      } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
        machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({
        roleSelection: { defaultEngine: { agentTargetKey: 'agent:happier.agent.codex/codex' },
          availableAgentTargetKeys: ['agent:happier.agent.codex/codex'] },
        effects: { resolveTargetAvailability: async () => true,
          resolveSessionTarget: async value => typeof value === 'string'
            ? { address: { serverId: 'home', sessionId: value }, machineId: 'machine-a' }
            : value && typeof value === 'object' && !Array.isArray(value) && value.serverId === 'home' && typeof value.sessionId === 'string'
              ? { address: { serverId: value.serverId, sessionId: value.sessionId }, machineId: 'machine-a' } : null,
          readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) },
      }),
      resolveAgentStartContext: async () => ({ caller: { kind: 'session', sessionId: 'origin-1', starterDepth: 1, turnDepth: 1 },
        baseline: { machineId: 'machine-a', directory: '/repo', configuration: { agentTarget: target, permissionMode: 'default' } },
        roles: {}, callerPermissionCeiling: 'default', ledSubtreeSessionIds: [], workDepthLimit }),
    });
    const args = { actionId: 'workflow.run.start' as const, input: { runId, source: { kind: 'inline' as const, definition: authored }, inputs },
      context: { surface: 'agent' as const, authority: 'account_automation' as const, callerPermissionMode: 'default',
        sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({}),
        actionCaller: { kind: 'session' as const, sessionId: 'origin-1', starterDepth: 1, turnDepth: 1 }, defaultSessionId: 'origin-1',
        externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } } };
    // R2-02 admits the Run at its own depth; future Wait-picked engines remain
    // unresolved until each concrete child passes invoke-time admission.
    expect(validateWorkflowDefinition(authored).valid).toBe(true);
    await expect(owner.execute(args)).resolves.toMatchObject({ admission: 'created' });
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      envelope: parseWorkflowStoredContentEnvelopeV1(committed!.acceptedEnvelope)!,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId } });
    expect(opened).toMatchObject({ kind: 'available', content: { workDepth: 2 } });
    if (deferredInputField) {
      expect(opened).toMatchObject({ kind: 'available', content: { materializedLeaves: expect.arrayContaining([
        expect.objectContaining({ blockId: 'panel', kind: 'action', actionId: name,
          actionInput: expect.objectContaining({ [deferredInputField]: { kind: 'unresolved' } }) }),
      ]) } });
    }
    await expect(owner.execute(args)).resolves.toMatchObject({ admission: 'existing' });
  });

  it.each([false, true])('starts a catalog Panel with real Action contracts and Session ingress (panel engines: %s)', async withEngines => {
    let committed: ReturnType<typeof runSnapshot> | undefined;
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') {
          if (committed) return committed;
          throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        }
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        committed = { ...runSnapshot(), acceptedEnvelope: String(operation.acceptedEnvelope) };
        return { kind: 'created', run: committed.run };
      } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
        machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({
        roleSelection: { defaultEngine: { agentTargetKey: 'agent:happier.agent.codex/codex' },
          availableAgentTargetKeys: ['agent:happier.agent.codex/codex'] },
        effects: { resolveTargetAvailability: async () => true,
          readActionContract: async id => {
            const parsed = ActionIdSchema.safeParse(id);
            if (!parsed.success) return null;
            const spec = getActionSpec(parsed.data);
            return freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(spec));
          } },
      }),
    });
    const executor = createActionExecutor({ workflowAction: async args => {
      if (args.actionId !== 'workflow.run.start') throw new Error('unexpected_workflow_action');
      try { return await owner.execute(args, { agentTarget, machineId: 'machine-a', directory: '/repo' }); }
      catch (error) { return normalizeWorkflowActionThrownError(error); }
    } });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default', defaultSessionId: 'origin-1',
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } },
    } as const;
    await expect(executor.execute('workflow.run.start', { runId,
      source: { kind: 'catalog', workflow: 'builtin:plan-with-a-panel' },
      inputs: { request: 'Plan the change', machineId: 'Machine-other', directory: '/other' },
    }, context)).resolves.toMatchObject({ ok: false, errorCode: 'invalid_input' });
    expect(committed).toBeUndefined();
    const result = await executor.execute('workflow.run.start', { runId,
      source: { kind: 'catalog', workflow: 'builtin:plan-with-a-panel' },
      inputs: { request: 'Plan the change', ...(withEngines ? { engines: ['agent:happier.agent.codex/codex'] } : {}) },
      roleOverrides: [{ roleId: 'planner', engine: { agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'gpt-6.1-sol', effort: 'low' } }],
      onComplete: { kind: 'originating_session' },
    }, context);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { admission: 'created' } });
    expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      envelope: parseWorkflowStoredContentEnvelopeV1(committed!.acceptedEnvelope),
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId } }))
      .toMatchObject({ kind: 'available', content: {
        machineId: 'machine-a',
        workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct', originSessionId: 'origin-1' },
        inputs: { request: 'Plan the change' },
        materializedLeaves: expect.arrayContaining([
        expect.objectContaining({ blockId: 'synthesis', selection: expect.objectContaining({ agentTarget,
          modelSelection: expect.objectContaining({ ref: expect.objectContaining({ modelId: 'gpt-6.1-sol' }) }) }) }),
      ]) } });
  });

  it('admits a Wait run after the slower independent Account read, without serial round trips', async () => {
    vi.useFakeTimers();
    try {
      const encryptionDelayMs = 120;
      const accountIdDelayMs = 80;
      const owner = createWorkflowAccountRunActionOwner({
        ...ownerDeps({ execute: async operation => {
          if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
          if (operation.operation === 'admit') return { kind: 'created', run: runSnapshot().run };
          throw new Error('unexpected_storage_operation');
        } }),
        // Account HTTP reads and the clock are genuine boundaries. Validation,
        // materialization, key preparation and sealing remain real.
        resolveEncryption: () => new Promise(resolve => setTimeout(() => resolve({ kind: 'available',
          witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }), encryptionDelayMs)),
        resolveAccountId: () => new Promise(resolve => setTimeout(() => resolve('account-1'), accountIdDelayMs)),
        prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
          machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
        resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      });
      const startedAt = Date.now();
      let elapsedMs: number | undefined;
      const result = owner.execute({ actionId: 'workflow.run.start', input: { runId,
        source: { kind: 'inline', definition: { version: 1, blocks: [{ kind: 'wait', id: 'wait',
          document: { text: 'Choose', references: [], attachments: [] } }] } },
      }, context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
        externalActionTarget: { kind: 'machine', machineId: 'machine-a',
          project: { machineId: 'machine-a', directory: '/repo' } } },
      }).then(value => { elapsedMs = Date.now() - startedAt; return value; });
      await vi.advanceTimersByTimeAsync(encryptionDelayMs + accountIdDelayMs);
      await expect(result).resolves.toMatchObject({ admission: 'created', run: { id: runId } });
      expect(elapsedMs).toBe(Math.max(encryptionDelayMs, accountIdDelayMs));
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['encryption', 'account-id'] as const)('does not admit after the independent %s read fails', async failingRead => {
    const failure = new Error('account_read_unavailable');
    let admitted = false;
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        admitted = true;
        throw new Error('must_not_write_after_failed_account_read');
      } }),
      resolveEncryption: async () => {
        if (failingRead === 'encryption') throw failure;
        return { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } };
      },
      resolveAccountId: async () => {
        if (failingRead === 'account-id') throw failure;
        return 'account-1';
      },
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
        machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: { runId,
      source: { kind: 'inline', definition: { version: 1, blocks: [{ kind: 'wait', id: 'wait',
        document: { text: 'Choose', references: [], attachments: [] } }] } },
    }, context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine', machineId: 'machine-a',
        project: { machineId: 'machine-a', directory: '/repo' } } },
    })).rejects.toBe(failure);
    expect(admitted).toBe(false);
  });

  it.each(['plain', 'e2ee'] as const)('lists admitted %s Runs and empty invocation content before the daemon seals their snapshot', async mode => {
    const snapshot = runSnapshot();
    const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: new Uint8Array(32).fill(7) } });
    const encryption: AvailableAutomationAccountEncryptionV1 = mode === 'plain'
      ? { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }
      : { kind: 'available', material, witness: { mode: 'e2ee', version: 1, contentKeyFingerprint: material.contentPublicKeyFingerprint } };
    const census = { ...snapshot.keyCensus, encryptionMode: mode, ownerAccountCurrentness: encryption.witness };
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'list') return {
        runs: [snapshot.run], acceptedEnvelopesByRunId: {}, keyCensusByRunId: { [runId]: census },
      };
      if (operation.operation === 'invocations.list') return { invocations: [], parentRevision: 0,
        keyCensus: census, progressEnvelopesByInvocationId: {} };
      throw new Error(`unexpected_storage_operation:${String(operation.operation)}`);
    } }), resolveEncryption: async () => encryption });
    const result = await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} });
    expect(result).toMatchObject({ runs: [{ id: runId, state: 'queued' }] });
    expect(result).not.toHaveProperty(`metadataByRunId.${runId}`);
    await expect(owner.execute({ actionId: 'workflow.run.invocations.list',
      input: { runId, includeContent: true }, context: {} }))
      .resolves.toEqual({ invocations: [], parentRevision: 0, invocationDetails: [] });
  });

  it.each(['plain', 'e2ee'] as const)('opens retained %s Run history only for an Account app display', async storedMode => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const base = runSnapshot();
    const current = await currentRunAccountFixture(storedMode === 'plain' ? 'e2ee' : 'plain');
    const oldEncryption = runFixtureEncryption({ type: 'legacy', secret: randomBytes(32) });
    const retained = retainedRunKeyFixture(oldEncryption);
    const runCrypto = storedMode === 'plain' ? { mode: 'plain' as const } : retained.runCrypto;
    const run = { ...base.run, state: 'succeeded', workflowCustodyState: 'settled', finishedAt: base.run.updatedAt };
    const census = { ...base.keyCensus, encryptionMode: storedMode, ownerAccountCurrentness: current.encryption.witness,
      callerDataEncryptionKey: storedMode === 'e2ee' ? retained.encryptedDataKey : null };
    const binding = { v: 1 as const, accountId: base.keyCensus.ownerAccountId, runId };
    const { acceptedEnvelope, displayEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({
      ...runCrypto, randomBytes, ...binding,
      acceptedSnapshot: acceptedSnapshotResult.snapshot,
    });
    const index = WorkflowRunInvocationIndexV1Schema.parse({ id: 'historical-step', runId, sequence: '1',
      parentRecordId: null, memberOrdinal: '0', attempt: '0', contentRevision: '1', lifecycle: 'completed',
      createdAt: run.createdAt, updatedAt: run.updatedAt });
    const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
      attempt: '0', logicalInvocationRecordId: index.id, invocationPath: { blockId: definition.blocks[0]!.id, scope: [] } });
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      ...runCrypto, randomBytes, binding: { ...binding, purpose: 'invocation_progress', recordId: index.id,
        sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt }, progress,
    }));
    const resultEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
      ...runCrypto, randomBytes, binding: { ...binding, purpose: 'final_result' },
      finalResult: { kind: 'happier.workflow-final-result.v1', result: { kind: 'text', value: 'Kept Run result' },
        producerInvocation: { recordId: index.id } },
    }));
    const resolveRetainedRunDataKeyOpener = vi.fn(async () => async (envelope: string) =>
      envelope === retained.encryptedDataKey ? retained.runCrypto.runDataKey : null);
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'wait') return { observation: 'terminal', matchedCondition: 'terminal',
          run, resultEnvelope, keyCensus: census };
        if (operation.operation === 'get' || operation.operation === 'list'
          || operation.operation === 'invocations.list' || operation.operation === 'invocations.get') {
          if (!('retainedHistory' in operation) || operation.retainedHistory !== true) {
            throw Object.assign(new Error('waiting_for_keys'), { code: 'waiting_for_keys' });
          }
          if (operation.operation === 'get') return { ...base, run, keyCensus: census, acceptedEnvelope, resultEnvelope };
          if (operation.operation === 'list') return { runs: [run],
            displayEnvelopesByRunId: { [runId]: displayEnvelope }, keyCensusByRunId: { [runId]: census } };
          if (operation.operation === 'invocations.list') return { invocations: [index], parentRevision: 1,
            keyCensus: census, progressEnvelopesByInvocationId: { [index.id]: contentEnvelope } };
          return { invocation: { index, contentEnvelope, parentRevision: 1 } };
        }
        throw new Error(`unexpected_storage_operation:${operation.operation}`);
      } }), resolveEncryption: async () => current.encryption, resolveRetainedRunDataKeyOpener,
    });
    const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user' };
    await expect(owner.execute({ actionId: 'workflow.run.list', input: {}, context })).resolves.toMatchObject({
      runs: [{ id: runId, state: 'succeeded' }],
      metadataByRunId: { [runId]: { kind: 'available' } },
      supportsAnotherRoundByRunId: { [runId]: false },
      callerAccessByRunId: { [runId]: { canEdit: false, historyOnly: true } },
    });
    await expect(owner.execute({ actionId: 'workflow.run.get', input: { runId, includeUsage: false }, context }))
      .resolves.toMatchObject({ result: 'Kept Run result', finalOutputInvocationId: index.id,
        callerAccess: { canEdit: false, historyOnly: true } });
    const exact = await owner.execute({ actionId: 'workflow.run.invocations.get', input: { runId, invocationId: index.id }, context });
    expect(exact).toMatchObject({ invocation: { index, progress, parentRevision: 1 } });
    expect(exact).not.toHaveProperty('invocation.recoveryAvailability');
    await expect(owner.execute({ actionId: 'workflow.run.invocations.list', input: { runId, includeContent: true }, context }))
      .resolves.toMatchObject({ invocationDetails: [{ index, progress }] });
    await expect(owner.execute({ actionId: 'workflow.run.wait', input: { runId, conditions: ['terminal'] }, context }))
      .rejects.toMatchObject({ code: 'waiting_for_keys' });
    await expect(owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: { surface: 'agent' } }))
      .rejects.toMatchObject({ code: 'waiting_for_keys' });
    expect(resolveRetainedRunDataKeyOpener).toHaveBeenCalledTimes(storedMode === 'e2ee' ? 4 : 0);
  });

  it.each(['history_not_readable', 'encryption_setup_required', 'waiting_for_keys'] as const)(
    'preserves %s through accepted detail, exact invocation, content list and result reads', async reason => {
      const snapshot = runSnapshot();
      const encryption = runFixtureEncryption({ type: 'legacy', secret: randomBytes(32) });
      snapshot.keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({ ...snapshot.keyCensus,
        encryptionMode: 'e2ee', ownerAccountCurrentness: encryption.witness,
        dataEncryptionKey: reason === 'history_not_readable' ? null : retainedRunKeyFixture(encryption).encryptedDataKey,
        callerDataEncryptionKey: null,
      });
      const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') return snapshot;
        if (operation.operation === 'list') return { runs: [snapshot.run],
          displayEnvelopesByRunId: { [runId]: snapshot.displayEnvelope },
          keyCensusByRunId: { [runId]: snapshot.keyCensus } };
        if (operation.operation === 'invocations.list') return { invocations: [{ id: 'held', runId,
          sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0', contentRevision: '1',
          lifecycle: 'running', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }], parentRevision: 0,
          keyCensus: snapshot.keyCensus, progressEnvelopesByInvocationId: {} };
        if (operation.operation === 'wait') return { observation: 'terminal', run: { ...snapshot.run, state: 'succeeded' },
          resultEnvelope: 'unopened-result', keyCensus: snapshot.keyCensus };
        throw new Error(`unexpected_storage_operation:${String(operation.operation)}`);
      } }), resolveEncryption: async () => reason === 'encryption_setup_required'
        ? { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }
        : encryption,
      });
      const reads = [
        owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: {} }),
        owner.execute({ actionId: 'workflow.run.invocations.get', input: { runId, invocationId: 'held' }, context: {} }),
        owner.execute({ actionId: 'workflow.run.invocations.list', input: { runId, includeContent: true }, context: {} }),
        owner.execute({ actionId: 'workflow.run.wait', input: { runId }, context: {} }),
      ];
      const failures = await Promise.all(reads.map(read => read.catch(normalizeWorkflowActionThrownError)));
      for (const failure of failures) {
        expect(failure).toMatchObject({ ok: false, errorCode: reason });
      }
      await expect(owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} }))
        .resolves.toMatchObject({ runs: [{ id: runId }], metadataByRunId: { [runId]: { kind: 'unavailable', reason } } });
    },
  );

  it.each([
    { error: Object.assign(new Error('HTTP 500'), { response: { status: 500, data: { error: 'internal_server_error' } } }), code: 'storage_unavailable' },
    { error: Object.assign(new Error('HTTP 500'), { response: { status: 500, data: '<html>failure</html>' } }), code: 'storage_unavailable' },
    { error: Object.assign(new Error('connection reset'), { code: 'ECONNRESET' }), code: 'storage_unavailable' },
    { error: new Error('transport failed'), code: 'storage_unavailable' },
    { error: Object.assign(new Error('stale'), { code: 'currentness_conflict' }), code: 'currentness_conflict' },
    { error: Object.assign(new Error('forbidden'), { response: { status: 403, data: { error: 'run_access_denied' } } }), code: 'run_access_denied' },
  ])('distinguishes storage failure from typed currentness/access failure ($code)', async ({ error, code }) => {
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async () => { throw error; } }));
    const failures = await Promise.all([
      owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: {} }),
      owner.execute({ actionId: 'workflow.run.cancel', input: { runId, expectedRevision: 0 }, context: {} }),
    ].map(result => result.catch(normalizeWorkflowActionThrownError)));
    for (const failure of failures) {
      expect(failure).toMatchObject({ ok: false, errorCode: code });
    }
  });

  it('keeps malformed storage projections distinct from transport failures', async () => {
    const snapshot = runSnapshot();
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async () => ({ ...snapshot, run: { id: runId } }) }));
    await expect(owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: {} })
      .catch(normalizeWorkflowActionThrownError)).resolves.toMatchObject({ ok: false, errorCode: 'content_unavailable' });
  });

  it.each([
    Object.assign(new Error('cancelled'), { code: 'ERR_CANCELED' }),
    new DOMException('cancelled', 'AbortError'),
  ])('preserves native storage cancellation', async error => {
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async () => { throw error; } }));
    await expect(owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: {} })).rejects.toBe(error);
  });

  it('lists exact transcript provenance from sealed progress without the accepted program', async () => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const snapshot = runSnapshot();
    const { displayEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({
      mode: 'plain', accountId: 'account-1', runId, acceptedSnapshot: acceptedSnapshotResult.snapshot,
    });
    const id = 'transcript-step';
    const index = { id, runId, sequence: '87', parentRecordId: null, memberOrdinal: '8', attempt: '0',
      contentRevision: '1', lifecycle: 'completed' as const,
      createdAt: snapshot.run.createdAt, updatedAt: snapshot.run.updatedAt };
    const envelopeFor = (id: string, stepOrdinal?: string) =>
      serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
          recordId: id, sequence: index.sequence, parentRecordId: null, memberOrdinal: index.memberOrdinal, attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step',
          invocationPath: { blockId: definition.blocks[0]!.id, scope: [] }, attempt: '0', logicalInvocationRecordId: id,
          ...(stepOrdinal ? { stepOrdinal } : {}) },
      }));
    const rootIndex = { ...index, id: 'root', sequence: '0', memberOrdinal: '0', lifecycle: 'running' as const };
    const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
        recordId: rootIndex.id, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root', invocationPath: { blockId: '$root', scope: [] },
        attempt: '0', logicalInvocationRecordId: 'root', resultProvenance: { [id]: { notificationCondition: 'suppressed' } } },
    }));
    const requests: unknown[] = [];
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      if (operation.operation !== 'list') throw new Error('transcript_must_not_read_detail_or_history');
      requests.push(operation.request);
      return { runs: [snapshot.run], acceptedEnvelopesByRunId: {},
        displayEnvelopesByRunId: { [runId]: displayEnvelope }, keyCensusByRunId: { [runId]: snapshot.keyCensus },
        rootProgressByRunId: { [runId]: { index: rootIndex, contentEnvelope: rootEnvelope } },
        invocationProgressByRunId: { [runId]: [
          { index, contentEnvelope: envelopeFor(id, '2') },
          { index: { ...index, id: 'legacy' }, contentEnvelope: envelopeFor('legacy') },
          { index: { ...index, id: 'unrequested' }, contentEnvelope: envelopeFor('unrequested', '3') },
          { index: { ...index, runId: 'foreign-run' }, contentEnvelope: envelopeFor(id, '4') },
        ] } };
    } }));
    const input = { runIds: [runId], invocationProvenance: [{ runId, invocationRecordIds: [id, 'legacy'] }] };
    const result = await owner.execute({ actionId: 'workflow.run.list', input, context: {} });
    expect(result).toMatchObject({ invocationProvenance: [{ index, stepOrdinal: '2', notificationCondition: 'suppressed' }] });
    expect(result).toHaveProperty('invocationProvenance.length', 1);
    expect(requests).toEqual([input]);
  });

  it('gives another person\u2019s work only the Runs of its own Session, before anything is stopped or opened', async () => {
    const attempt = async (requester: 'owner' | 'guest', originSessionId: string | undefined, actionId: 'workflow.run.get' | 'workflow.run.cancel' | 'workflow.run.invocations.list',
      actionCaller: ActionExecutorContext['actionCaller'] = { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 }) => {
      const snapshot = runSnapshot();
      const operations: string[] = [];
      const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
        operations.push(operation.operation);
        if (operation.operation === 'get') return { ...snapshot, run: { ...snapshot.run, origin: { kind: 'direct', ...(originSessionId ? { originSessionId } : {}) } } };
        throw new Error('unexpected_storage_operation');
      } }), sessionRead: async ({ sessionIds, underSessionId }) => createSessionMembershipReadFixture(sessionIds, underSessionId === 'origin-1' ? ['origin-1', 'led'] : []) });
      const outcome = await owner.execute({ actionId, input: { runId }, context: { surface: 'agent', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'account-1',
        defaultSessionId: 'origin-1', actionCaller, actionRequestAttributionV1: { requestRef: 'turn', requester: { serverId: 'home', accountId: requester === 'owner' ? 'account-1' : 'guest' },
          persona: { serverId: 'home', sessionId: 'origin-1' }, origin: null } } } as Parameters<typeof owner.execute>[0])
        .then(() => 'done', error => String(readActionFailureEnvelope(error)?.errorCode ?? error));
      return { refused: outcome === 'permission_denied', operations };
    };
    for (const actionId of ['workflow.run.get', 'workflow.run.cancel', 'workflow.run.invocations.list'] as const) {
      for (const own of ['origin-1', 'led']) expect((await attempt('guest', own, actionId)).refused, `${actionId} ${own}`).toBe(false);
      for (const foreign of ['private', undefined]) {
        expect(await attempt('guest', foreign, actionId), actionId).toEqual({ refused: true, operations: ['get'] });
        expect((await attempt('owner', foreign, actionId)).refused, actionId).toBe(false);
      }
    }
    // A Workflow the guest started reads its own Run, wherever that Run came from.
    expect((await attempt('guest', undefined, 'workflow.run.get', { kind: 'workflowRun', runId,
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'safe-yolo' } })).refused).toBe(false);
  });

  it('refuses assignment links before listing for an agent acting for another person', async () => {
    const requests: string[] = [];
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        requests.push(operation.operation);
        return { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} };
      } }),
      sessionRead: async ({ sessionIds }) => createSessionMembershipReadFixture(sessionIds, ['shared']),
    });

    await expect(owner.execute({
      actionId: 'workflow.run.list',
      input: { sourceArtifactId: '11111111-1111-4111-8111-111111111111', triggerId: 'assigned', origin: 'automation',
        targetSessionId: 'shared', includeAssignmentLinks: true },
      context: { surface: 'agent', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'account-1',
        defaultSessionId: 'shared', actionCaller: { kind: 'session', sessionId: 'shared', starterDepth: 0, turnDepth: 0 },
        actionRequestAttributionV1: { requestRef: 'turn', requester: { serverId: 'home', accountId: 'guest' },
          persona: { serverId: 'home', sessionId: 'shared' }, origin: null } },
    })).rejects.toMatchObject({ code: 'present_user_required' });
    expect(requests).toEqual([]);
  });

  it.each(['plain', 'e2ee'] as const)('lists %s answered reviews from sealed progress only for the signed-in person’s own app', async mode => {
    const snapshot = runSnapshot();
    const definition = validateWorkflowDefinition({ version: 1, blocks: [{ kind: 'wait', id: 'approval',
      document: { text: 'Which answer stands?' }, result: { kind: 'text' } }] }).normalizedDefinition!;
    const index = { id: 'answered-wait', runId, sequence: '1', parentRecordId: null, memberOrdinal: '1',
      attempt: '0', contentRevision: '1', lifecycle: 'completed' as const,
      createdAt: snapshot.run.createdAt, updatedAt: snapshot.run.updatedAt };
    const encryptedAccount = mode === 'e2ee' ? await currentE2eeRunAccountFixture() : undefined;
    const prepared = encryptedAccount && await prepareWorkflowRunDataKeyV1({
      accountId: 'account-1', encryption: encryptedAccount.encryption, census: encryptedAccount.census, randomBytes,
    });
    const crypto = prepared ? { ...prepared.runCrypto, randomBytes } : { mode: 'plain' as const };
    const ownKey = prepared?.recipientKeyEnvelopes[0]?.encryptedDataKey;
    const keyCensus = encryptedAccount ? WorkflowRunRecipientCensusResponseV1Schema.parse({
      ...encryptedAccount.census, dataEncryptionKey: ownKey, callerDataEncryptionKey: ownKey,
    }) : snapshot.keyCensus;
    const seal = (kind: 'answer' | 'continue' | 'missing') => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      ...crypto, binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
        recordId: index.id, sequence: index.sequence, parentRecordId: null, memberOrdinal: index.memberOrdinal, attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'wait', invocationPath: { blockId: 'approval', scope: [] },
        attempt: '0', logicalInvocationRecordId: index.id, result: 'Cup',
        ...(kind === 'missing' ? {} : { input: { document: { text: 'Which answer stands?', references: [], attachments: [] }, input: [] } }),
        ...(kind === 'continue' ? {} : { wait: { choices: [{ id: 'cup', label: 'Cup' }, { id: 'bowl', label: 'Bowl' }] } }),
        timing: { startedAt: index.createdAt, finishedAt: index.updatedAt },
        review: { resultSource: { kind: 'human', accountId: 'account-1' },
          decision: { kind: 'use_result', requestedFromContentRevision: '0' } } },
    }));
    const originSessionId = 'shared';
    let lists = 0;
    const attempt = async (context: ActionExecutorContext, facts: unknown = [{ index, contentEnvelope: seal('answer') }]) => {
      const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
        context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' },
          workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
          origin: { kind: 'direct', originSessionId }, authorization: { principal: { kind: 'host' } } },
        admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
      if (!accepted.ok) throw new Error(accepted.error.code);
      const { displayEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({
        ...crypto, accountId: 'account-1', runId, acceptedSnapshot: { ...accepted.snapshot, targetSessionIds: ['shared'] },
      });
      const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
        if (operation.operation !== 'list') throw new Error('unexpected_storage_operation');
        lists += 1;
        return { runs: [{ ...snapshot.run, origin: { kind: 'direct', originSessionId } }],
          acceptedEnvelopesByRunId: {}, displayEnvelopesByRunId: { [runId]: displayEnvelope },
          keyCensusByRunId: { [runId]: keyCensus }, invocationProgressByRunId: { [runId]: facts } };
      } }), ...(encryptedAccount ? { resolveEncryption: async () => encryptedAccount.encryption, randomBytes } : {}), sessionRead: async ({ sessionIds, underSessionId }) => createSessionMembershipReadFixture(sessionIds,
        underSessionId === 'shared' ? ['shared', 'led'] : []) });
      return owner.execute({ actionId: 'workflow.run.list', input: { targetSessionId: 'shared', includeAnsweredReviews: true },
        context: { serverId: 'home', runtimeAccountId: 'account-1', ...context } });
    };
    const agent = (accountId: string): ActionExecutorContext => ({ surface: 'agent', authority: 'account_automation', defaultSessionId: 'shared',
      actionCaller: { kind: 'session', sessionId: 'shared', starterDepth: 0, turnDepth: 0 }, actionRequestAttributionV1: { requestRef: 'turn',
        requester: { serverId: 'home', accountId }, persona: { serverId: 'home', sessionId: 'shared' }, origin: null } });
    const app: ActionExecutorContext = { surface: 'ui', authority: 'present_user' };
    const refused: Readonly<Record<string, ActionExecutorContext>> = {
      guest: agent('guest'),
      agent: agent('account-1'),
      run: { ...agent('account-1'), actionCaller: { kind: 'workflowRun', runId,
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'safe-yolo' } } },
      token: { surface: 'api', authority: 'account_automation',
        externalActionCredential: { accountId: 'account-1', principalId: 'account-1', credentialId: 'token-1' } },
    };
    for (const [who, context] of Object.entries(refused)) {
      await expect(attempt(context), who).rejects.toMatchObject({ code: 'present_user_required' });
    }
    expect(lists).toBe(0);
    const current = await attempt(app);
    expect(current).toMatchObject({ runs: [{ id: runId }], answeredReviews: [{ question: 'Which answer stands?',
      choices: [{ id: 'cup', label: 'Cup' }, { id: 'bowl', label: 'Bowl' }], answer: 'Cup' }] });
    expect(current).not.toHaveProperty('answeredReviewsIncomplete');
    await expect(attempt(app, [{ index, contentEnvelope: seal('missing') }])).resolves.toMatchObject({
      runs: [{ id: runId }], answeredReviews: [], answeredReviewsIncomplete: true,
    });
    const continueOnly = await attempt(app, [{ index, contentEnvelope: seal('continue') }]);
    expect(continueOnly).toMatchObject({ answeredReviews: [] });
    expect(continueOnly).not.toHaveProperty('answeredReviewsIncomplete');
    // The Home couldn't fit this Run's reviews into one response: the Run stays listed and the page says so.
    await expect(attempt(app, null)).resolves.toMatchObject({ runs: [{ id: runId }], answeredReviews: [], answeredReviewsIncomplete: true });
  });

  it('opens only parked waits in the existing Session Run page', async () => {
    const snapshot = runSnapshot();
    const originSessionId = 'origin-1';
    const sessionRun = { ...snapshot.run, state: 'running', origin: { kind: 'direct', originSessionId } };
    const activeId = 'active-wait';
    const index = { id: activeId, runId, sequence: '1', parentRecordId: null, memberOrdinal: '1',
      attempt: '0', contentRevision: '1', lifecycle: 'waiting_for_review' as const,
      createdAt: snapshot.run.createdAt, updatedAt: snapshot.run.updatedAt };
    const progress = { kind: 'happier.workflow-progress.v1' as const, blockKind: 'wait' as const,
      invocationPath: { blockId: 'approval', scope: [] }, attempt: '0', logicalInvocationRecordId: activeId,
      input: { document: { text: 'Can we merge this change?', references: [], attachments: [] }, input: [] },
      wait: { waitKind: 'Merge approval' } };
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
        recordId: activeId, sequence: index.sequence, parentRecordId: null, memberOrdinal: index.memberOrdinal, attempt: '0' }, progress,
    }));
    const requests: unknown[] = [];
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      if (operation.operation !== 'list') throw new Error('Wait projection must stay in the Session Run page');
      requests.push(operation.request);
      return { runs: [sessionRun], displayEnvelopesByRunId: { [runId]: snapshot.displayEnvelope },
        keyCensusByRunId: { [runId]: snapshot.keyCensus },
        invocationProgressByRunId: { [runId]: [
          { index, contentEnvelope },
          { index: { ...index, id: 'terminal', lifecycle: 'cancelled' }, contentEnvelope },
          { index: { ...index, runId: 'another-run' }, contentEnvelope },
        ] } };
    } }));
    const input = { originSessionId, includeActiveWaits: true } as const;
    await expect(owner.execute({ actionId: 'workflow.run.list', input, context: {} }))
      .resolves.toMatchObject({ activeWaits: [{ index, progress, parentRevision: snapshot.run.revision }] });
    expect(requests).toEqual([input]);
    await expect(owner.execute({ actionId: 'workflow.run.list', input: { originSessionId }, context: {} }))
      .resolves.not.toHaveProperty('activeWaits');
  });

  it('opens requested invocation content from the same paged storage response', async () => {
    const waitEndsAt = '2026-01-02T00:00:00.000Z';
    const ids = ['22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
    const rows = ids.map((id, ordinal) => {
      const dated = ordinal === 1;
      const index = { id, runId, sequence: String(ordinal), parentRecordId: null, memberOrdinal: String(ordinal),
        attempt: '0', contentRevision: '1', lifecycle: dated ? 'waiting_for_review' as const : 'completed' as const,
        ...(dated ? { waitDateOnly: true as const } : {}),
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:01.000Z' };
      const progress = { kind: 'happier.workflow-progress.v1' as const, blockKind: dated ? 'wait' as const : 'step' as const,
        invocationPath: { blockId: 'work', scope: [] }, attempt: '0', logicalInvocationRecordId: id,
         ...(dated ? { wait: { waitEndsAt, dateOnly: true as const } } : { result: { kind: 'value' as const, value: { output: `page-${ordinal}` } } }) };
      const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
          recordId: id, sequence: index.sequence, parentRecordId: null, memberOrdinal: index.memberOrdinal, attempt: '0' }, progress,
      }));
      return { index, progress, contentEnvelope };
    });
    const operations: string[] = [];
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      operations.push(String(operation.operation));
      if (operation.operation !== 'invocations.list') throw new Error('Content list must not read individual details or accepted snapshots');
      const row = operation.cursor ? rows[1]! : rows[0]!;
      const known = operation.knownProgressRevisions as Record<string, string> | undefined;
      return { invocations: [row.index], parentRevision: 4, keyCensus: runSnapshot().keyCensus,
        ...(operation.cursor ? {} : { nextCursor: 'page-2' }),
        ...(operation.progressEnvelopes ? { progressEnvelopesByInvocationId:
          known?.[row.index.id] === row.index.contentRevision ? {} : { [row.index.id]: row.contentEnvelope } } : {}) };
    } }));
    for (const ordinal of [0, 1]) {
      const row = rows[ordinal]!;
      await expect(owner.execute({ actionId: 'workflow.run.invocations.list',
        input: { runId, includeContent: true, ...(ordinal === 1 ? { cursor: 'page-2' } : {}) }, context: {} }))
        .resolves.toEqual({ invocations: [row.index], parentRevision: 4,
          invocationDetails: [{ index: row.index, progress: row.progress, parentRevision: 4 }],
          ...(ordinal === 0 ? { nextCursor: 'page-2' } : {}) });
    }
    const retained = rows[0]!.index;
    await expect(owner.execute({ actionId: 'workflow.run.invocations.list',
      input: { runId, includeContent: true, knownProgressRevisions: { [retained.id]: retained.contentRevision } }, context: {} }))
      .resolves.toEqual({ invocations: [retained], parentRevision: 4, invocationDetails: [], nextCursor: 'page-2' });
    expect(operations).toEqual(['invocations.list', 'invocations.list', 'invocations.list']);
    await expect(owner.execute({ actionId: 'workflow.run.invocations.list', input: { runId }, context: {} }))
      .resolves.toEqual({ invocations: [rows[0]!.index], parentRevision: 4, nextCursor: 'page-2' });
  });

  it.each(['missing', 'malformed', 'rebound', 'mode_mismatch', 'foreign_run'] as const)('fails requested invocation content closed for %s envelopes', async failure => {
    const id = '22222222-2222-4222-8222-222222222222';
    const index = { id, runId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0',
      contentRevision: '1', lifecycle: 'completed' as const,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:01.000Z' };
    const envelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
        recordId: failure === 'rebound' ? '33333333-3333-4333-8333-333333333333' : id,
        sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step',
        invocationPath: { blockId: 'work', scope: [] }, attempt: '0',
        logicalInvocationRecordId: failure === 'rebound' ? '33333333-3333-4333-8333-333333333333' : id },
    }));
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      if (operation.operation !== 'invocations.list') throw new Error('No per-row fallback');
      return { invocations: [{ ...index, ...(failure === 'foreign_run' ? { runId: '33333333-3333-4333-8333-333333333333' } : {}) }], parentRevision: 4, keyCensus: runSnapshot().keyCensus,
        progressEnvelopesByInvocationId: failure === 'missing' ? {} : {
          [id]: failure === 'malformed' ? 'invalid' : failure === 'mode_mismatch' ? JSON.stringify({ t: 'encrypted', c: 'invalid' }) : envelope,
        } };
    } }));
    await expect(owner.execute({ actionId: 'workflow.run.invocations.list', input: { runId, includeContent: true }, context: {} }))
      .rejects.toMatchObject({ code: 'content_unavailable' });
  });

  it('keeps opened invocation details within the stored page byte boundary', async () => {
    const id = '22222222-2222-4222-8222-222222222222';
    // The index duplicates in the opened projection. Maximal database decimal
    // fields and revision, short private content and the smallest owner binding
    // exercise the margin supplied by the existing serialized-envelope budget.
    const decimal = '9223372036854775807';
    const index = { id, runId, sequence: decimal, parentRecordId: null, memberOrdinal: decimal,
      attempt: decimal, contentRevision: decimal, lifecycle: 'waiting_for_capacity' as const,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:01.000Z' };
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'a', runId,
        recordId: id, sequence: decimal, parentRecordId: null, memberOrdinal: decimal, attempt: decimal },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root',
        invocationPath: { blockId: '$root', scope: [] }, attempt: decimal,
        logicalInvocationRecordId: id, previousAttemptRecordId: '33333333-3333-4333-8333-333333333333' },
    }));
    const page = { invocations: [index], parentRevision: Number.MAX_SAFE_INTEGER,
      keyCensus: { ...runSnapshot().keyCensus, ownerAccountId: 'a' },
      progressEnvelopesByInvocationId: { [id]: contentEnvelope } };
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      if (operation.operation !== 'invocations.list') throw new Error('No per-row reads');
      return page;
    } }));
    const opened = await owner.execute({ actionId: 'workflow.run.invocations.list', input: { runId, includeContent: true }, context: {} });
    expect(opened).toMatchObject({ invocationDetails: [{ index }] });
    expect(measureExternalActionResultResponseEnvelopeUtf8BytesV1(opened))
      .toBeLessThanOrEqual(measureExternalActionResultResponseEnvelopeUtf8BytesV1(page));
  });

  it('admits the reviewed inline draft with authorized Artifact lineage and rejoins its frozen Team choice', async () => {
    const reviewed = validateWorkflowDefinition({ ...definition, blocks: ['Reviewed unsaved work'] }).normalizedDefinition!;
    const metadata = { title: 'Reviewed title' };
    let committed: ReturnType<typeof runSnapshot> | undefined;
    let admitted: Readonly<Record<string, unknown>> | undefined;
    let sourceAvailable = true;
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') {
        if (committed) return committed;
        throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      }
      if (operation.operation === 'admit') {
        admitted = operation;
        committed = { ...runSnapshot(), acceptedEnvelope: String(operation.acceptedEnvelope),
          managedCreationId: 'managed-birth',
          run: { ...runSnapshot().run, sourceArtifactId: 'def-1', visibleTeamId: 'team-a' },
          keyCensus: { ...runSnapshot().keyCensus, visibleTeamId: 'team-a' } };
        return { kind: 'created', run: committed.run };
      }
      if (operation.operation === 'invocations.list') return { invocations: [] };
      throw new Error('unexpected_storage_operation');
    } }), definitions: { get: async ({ definitionId }) => {
      expect(definitionId).toBe('def-1');
      if (!sourceAvailable) throw new Error('must_not_read_mutable_source_on_rejoin');
      return { definitionId, revision: { headerVersion: 2, bodyVersion: 2 }, definition, metadata: { title: 'Old saved content' },
        savedBy: { kind: 'person', accountId: 'colleague' } };
    } }, prepareWorkspace: async () => ({ ok: true, workspaceTarget: {
      project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    const managedCreation = { homeId: 'home-1', managedId: 'managed-birth', controller: { machineId: 'controller-1', installationId: 'installation-1' } };
    const input = WorkflowRunStartRequestV1Schema.parse({ runId, metadata, managedCreation,
      source: { kind: 'inline', definition: reviewed, sourceArtifactId: 'def-1', visibleTeamId: 'team-a' } });
    const context = { surface: 'ui' as const, authority: 'present_user' as const, callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } };
    await expect(owner.execute({ actionId: 'workflow.run.start', input, context })).resolves.toMatchObject({ admission: 'created' });
    expect(admitted).toMatchObject({ sourceArtifactId: 'def-1', visibleTeamId: 'team-a', recipientKeyEnvelopes: [], managedCreation });
    const opened = await owner.execute({ actionId: 'workflow.run.get', input: { runId }, context });
    expect(opened).toMatchObject({ definition: reviewed, authoredDefinition: reviewed,
      acceptedContext: { metadata, source: { kind: 'inline', sourceArtifactId: 'def-1',
        sourceSavedBy: { kind: 'person', accountId: 'colleague' } } } });
    sourceAvailable = false;
    await expect(owner.execute({ actionId: 'workflow.run.start', input, context })).resolves.toMatchObject({ admission: 'existing' });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: { ...input,
      managedCreation: { ...managedCreation, managedId: 'different-birth' } }, context }))
      .rejects.toMatchObject({ code: 'currentness_conflict' });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: { ...input,
      source: { kind: 'inline', definition: reviewed, sourceArtifactId: 'different-source', visibleTeamId: 'team-a' } }, context }))
      .rejects.toMatchObject({ code: 'currentness_conflict' });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: { ...input,
      source: { kind: 'inline', definition: reviewed, sourceArtifactId: 'def-1', visibleTeamId: 'team-b' } }, context }))
      .rejects.toMatchObject({ code: 'currentness_conflict' });
  });

  it('refuses an inaccessible inline Artifact binding before preparing a workspace or admitting a Run', async () => {
    const operations: unknown[] = [];
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      operations.push(operation.operation);
      if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      throw new Error('must_not_admit_inaccessible_binding');
    } }), definitions: { get: async () => { throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' }); } },
      prepareWorkspace: async () => { throw new Error('must_not_prepare_inaccessible_binding'); },
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    const input = WorkflowRunStartRequestV1Schema.parse({ runId,
      source: { kind: 'inline', definition, sourceArtifactId: 'def-1', visibleTeamId: 'team-a' } });
    await expect(owner.execute({ actionId: 'workflow.run.start', input, context: { callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } } }))
      .rejects.toMatchObject({ code: 'source_unavailable' });
    expect(operations).not.toContain('admit');
  });

  it('uses the same bound inline grant audience for E2EE census, keys and accepted content', async () => {
    const { encryption, census: accountCensus } = await currentE2eeRunAccountFixture();
    const census = { ...accountCensus, visibleTeamId: 'team-a' };
    const reviewed = validateWorkflowDefinition({ ...definition, blocks: ['Encrypted reviewed draft'] }).normalizedDefinition!;
    let admitted: Readonly<Record<string, unknown>> | undefined;
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') {
        expect(operation).toMatchObject({ prepareAdmission: { sourceArtifactId: 'def-1', visibleTeamId: 'team-a' } });
        return { run: null, keyCensus: census };
      }
      if (operation.operation === 'admit') {
        admitted = operation;
        return { kind: 'created', run: { ...runSnapshot().run, sourceArtifactId: 'def-1', visibleTeamId: 'team-a' } };
      }
      throw new Error('unexpected_storage_operation');
    } }), resolveEncryption: async () => encryption, randomBytes,
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: {
        project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    await owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({ runId,
      source: { kind: 'inline', definition: reviewed, sourceArtifactId: 'def-1', visibleTeamId: 'team-a' } }),
      context: { callerPermissionMode: 'default', externalActionTarget: { kind: 'machine', machineId: 'machine-a',
        project: { machineId: 'machine-a', directory: '/repo' } } } });
    expect(admitted).toMatchObject({ sourceArtifactId: 'def-1', visibleTeamId: 'team-a' });
    const envelopes = WorkflowRunRecipientKeyEnvelopesV1Schema.parse(admitted?.recipientKeyEnvelopes);
    const ownerEnvelope = envelopes.find(row => row.recipientAccountId === 'account-1')!.encryptedDataKey;
    const key = await resolveWorkflowRunDataKeyV1({ encryption,
      census: { ...census, dataEncryptionKey: ownerEnvelope, callerDataEncryptionKey: ownerEnvelope } });
    if (key.kind !== 'available' || key.encryption.runCrypto.mode !== 'e2ee') throw new Error('run_key_fixture_failed');
    expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'e2ee', runDataKey: key.encryption.runCrypto.runDataKey,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(String(admitted?.acceptedEnvelope)) })).toMatchObject({ kind: 'available', content: {
        source: { kind: 'inline', sourceArtifactId: 'def-1' }, authoredDefinition: reviewed,
      } });
  });
  it.each([
    ['named by the start', 'team-a', async () => false, true],
    ["known from the Workflow's own share", undefined, async (workflowId: string, teamId: string) => workflowId === 'def-1' && teamId === 'team-a', true],
    ['that nobody on this device chose', undefined, async () => false, false],
    ['whose share could not be read', undefined, async () => { throw new Error('home_unreachable'); }, false],
    ['on a device that cannot read shares', undefined, undefined, false],
    ['other than the one the start names', 'team-b', async () => true, false],
  ] as const)('starts an encrypted Run the Home shows to a Team %s', async (_name, named, isWorkflowSharedWithTeam, shared) => {
    const { encryption, census: accountCensus } = await currentE2eeRunAccountFixture();
    const census = { ...accountCensus, visibleTeamId: 'team-a', recipients: [await waitingMember()] };
    let admitted: Readonly<Record<string, unknown>> | undefined;
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') return { run: null, keyCensus: census };
      if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
      admitted = operation;
      return { kind: 'created', run: { ...runSnapshot().run, sourceArtifactId: 'def-1', visibleTeamId: 'team-a' } };
    } }), resolveEncryption: async () => encryption, resolveSubjectServerId: async () => runFixtureHomeId, randomBytes,
      ...(isWorkflowSharedWithTeam ? { isWorkflowSharedWithTeam } : {}),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: {
        project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({ runId,
      source: { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 }, ...(named === undefined ? {} : { visibleTeamId: named }) } }),
      context: { callerPermissionMode: 'default', externalActionTarget: { kind: 'machine', machineId: 'machine-a',
        project: { machineId: 'machine-a', directory: '/repo' } } } })).resolves.toMatchObject({ admission: 'created' });
    const envelopes = WorkflowRunRecipientKeyEnvelopesV1Schema.parse(admitted?.recipientKeyEnvelopes);
    expect(envelopes.map(row => row.recipientAccountId)).toEqual(shared ? ['account-1', 'member'] : ['account-1']);
    const key = await resolveWorkflowRunDataKeyV1({ encryption, census: { ...census,
      dataEncryptionKey: envelopes[0]!.encryptedDataKey, callerDataEncryptionKey: envelopes[0]!.encryptedDataKey } });
    if (key.kind !== 'available') throw new Error('run_key_fixture_failed');
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...key.encryption.runCrypto,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(String(admitted?.acceptedEnvelope)) });
    expect(opened.kind === 'available' && opened.content.visibleTeamId).toBe(shared ? 'team-a' : undefined);
  });

  it("keeps the source Run's Team when somebody runs again from a step with the saved version", async () => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const { snapshot } = acceptedSnapshotResult;
    const { encryption, census: accountCensus } = await currentE2eeRunAccountFixture();
    const source = await prepareWorkflowRunDataKeyV1({ accountId: 'account-1', encryption, census: accountCensus, randomBytes });
    const sourceKey = source.recipientKeyEnvelopes[0]!.encryptedDataKey;
    const sourceCensus = { ...accountCensus, visibleTeamId: 'team-a', ownerWriteRecipient: undefined,
      dataEncryptionKey: sourceKey, callerDataEncryptionKey: sourceKey };
    const { acceptedEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({ ...source.runCrypto, randomBytes, accountId: 'account-1', runId,
      acceptedSnapshot: { ...snapshot, visibleTeamId: 'team-a' } });
    const root = storedRootInvocation(runSnapshot());
    const fromOccurrencePath = { scope: [], blockId: snapshot.authoredDefinition.blocks[0]!.id };
    const attempt = WorkflowRunInvocationIndexV1Schema.parse({ ...root.index, id: 'work-attempt', parentRecordId: root.index.id,
      sequence: '1', lifecycle: 'failed' });
    const rows = [root, { index: attempt, progress: WorkflowProgressEnvelopeV1Schema.parse({ ...root.progress, blockKind: 'step',
      invocationPath: fromOccurrencePath, logicalInvocationRecordId: attempt.id }) }].map(({ index, progress }) => ({ index,
      contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ ...source.runCrypto, randomBytes, progress,
        binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId: index.id, sequence: index.sequence,
          parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt } })) }));
    const nextRunId = '99999999-9999-4999-8999-999999999999';
    const targetRevision = { headerVersion: 2, bodyVersion: 2 };
    let admitted: Readonly<Record<string, unknown>> | undefined;
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') {
        if (operation.runId === runId) return { ...runSnapshot(), acceptedEnvelope, keyCensus: sourceCensus,
          run: { ...runSnapshot().run, state: 'failed', sourceArtifactId: 'def-1', visibleTeamId: 'team-a' } };
        return { run: null, keyCensus: { ...accountCensus, runId: nextRunId, visibleTeamId: 'team-a', recipients: [await waitingMember()] } };
      }
      if (operation.operation === 'invocations.list') return { invocations: rows.map(row => row.index), parentRevision: 0, keyCensus: sourceCensus,
        progressEnvelopesByInvocationId: Object.fromEntries(rows.map(row => [row.index.id, row.contentEnvelope])) };
      if (operation.operation === 'invocations.get') return { keyCensus: sourceCensus,
        invocation: { ...rows.find(row => row.index.id === operation.invocationId)!, parentRevision: 0 } };
      if (operation.operation !== 'admit') throw new Error(`unexpected_storage_operation:${operation.operation}`);
      admitted = operation;
      return { kind: 'created', run: { ...runSnapshot().run, id: nextRunId, sourceArtifactId: 'def-1', visibleTeamId: 'team-a' } };
    } }), resolveEncryption: async () => encryption, resolveSubjectServerId: async () => runFixtureHomeId, randomBytes,
      definitions: { get: async () => ({ definitionId: 'def-1', revision: targetRevision, definition, metadata: { title: 'Work' } }) },
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: snapshot.workspaceTarget }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({ runId: nextRunId,
      source: { kind: 'inline', sourceArtifactId: 'def-1', definition, replay: { runId, intent: 'from_occurrence', fromOccurrencePath,
        sourceAttemptId: attempt.id, targetRevision } } }),
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default', externalActionTarget: { kind: 'machine',
        machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } } })).resolves.toMatchObject({ admission: 'created' });
    expect(WorkflowRunRecipientKeyEnvelopesV1Schema.parse(admitted?.recipientKeyEnvelopes).map(row => row.recipientAccountId))
      .toEqual(['account-1', 'member']);
  });

  it.each([
    ['replay', 'allowed'], ['replay', 'source_denied'], ['replay', 'machine_mismatch'], ['replay', 'artifact_mismatch'],
    ['replay', 'destination_denied'], ['replay', 'sealed_machine_mismatch'],
    ['test_step', 'allowed'], ['test_step', 'source_denied'], ['test_step', 'sealed_machine_mismatch'],
  ] as const)('starts %s on a shared Machine only with source and destination access (%s)', async (kind, scenario) => {
    const canReadSource = scenario !== 'source_denied';
    const { encryption: ownerEncryption, census: ownerCensus } = await currentE2eeRunAccountFixture();
    const ownerAccountId = ownerCensus.ownerAccountId;
    const requesterAccountId = 'team-editor';
    const machineId = scenario === 'machine_mismatch' ? 'machine-b' : 'machine-a';
    const sealedMachineId = scenario === 'sealed_machine_mismatch' ? 'machine-b' : 'machine-a';
    const target = { kind: 'machine', machineId,
      ...(scenario === 'sealed_machine_mismatch' ? {} : { project: { machineId, directory: '/repo' } }) } as const;
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-workflow-start',
      binding: { serverIdentityId: runFixtureHomeId, accountId: requesterAccountId, custodianAccountId: 'machine-owner',
        authentication: { kind: 'account', tokenEpoch: 0 }, machineId: target.machineId, installationId: 'installed-machine',
        admittedMachineRole: 'use', actionId: 'workflow.run.start', requestId: 'step-replay', requestEnvelopeDigest: 'd'.repeat(43),
        accountEncryptionMode: 'e2ee', target },
    });
    const recoverySecret = randomBytes(32);
    const requesterEncryption = runFixtureEncryption({ type: 'legacy', secret: recoverySecret,
      contentRoot: deriveAccountContentRootV2(recoverySecret) });
    const { binding: requesterBinding } = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
      homeId: runFixtureHomeId, accountId: requesterAccountId, recoverySecret, randomBytes,
    });
    const requesterRecipient = projectVerifiedOtherResourceRecipientV1(requesterBinding);
    const sourceKey = await prepareWorkflowRunDataKeyV1({
      accountId: ownerAccountId, encryption: ownerEncryption, census: ownerCensus, randomBytes,
    });
    if (sourceKey.runCrypto.mode !== 'e2ee' || !acceptedSnapshotResult.ok) throw new Error('encrypted_source_fixture_unavailable');
    const { normalizedDefinition: sourceDefinition } = validateWorkflowDefinition({ version: 1, defaults: {}, blocks: [
      { kind: 'code', id: 'prepare', code: 'return input;' },
      { kind: 'code', id: 'deliver', code: 'return input;' },
    ] });
    if (!sourceDefinition) throw new Error('source_definition_fixture_unavailable');
    const materialized = await materializeWorkflowAcceptedSnapshotV1({ definition: sourceDefinition,
      context: { ...acceptedSnapshotResult.snapshot, machineId: sealedMachineId,
        workspaceTarget: { project: { ...acceptedSnapshotResult.snapshot.workspaceTarget.project, machineId: sealedMachineId } } },
      admission: { kind: 'user' },
      effects: { resolveTargetAvailability: async () => true },
    });
    if (!materialized.ok) throw new Error(`source_fixture_materialization:${materialized.error.code}`);
    const source = runSnapshot();
    source.run = { ...source.run, state: 'failed', sourceArtifactId: 'def-1', visibleTeamId: 'team-a' };
    source.acceptedEnvelope = sealWorkflowRunAcceptedEnvelopesV1({ ...sourceKey.runCrypto, randomBytes, accountId: ownerAccountId, runId,
      acceptedSnapshot: { ...materialized.snapshot, visibleTeamId: 'team-a' } }).acceptedEnvelope;
    source.keyCensus = { ...ownerCensus, access: 'edit', visibleTeamId: 'team-a',
      dataEncryptionKey: sourceKey.recipientKeyEnvelopes[0]!.encryptedDataKey,
      callerDataEncryptionKey: canReadSource ? (await sealAccountRecipientDataKey({ purpose: 'workflow-run',
        dataKey: sourceKey.runCrypto.runDataKey, randomBytes, recipient: { kind: 'other', recipient: requesterRecipient },
      })).encryptedDataKey : null,
    };
    const root = storedRootInvocation(source);
    const fromOccurrencePath = { scope: [], blockId: 'prepare' };
    const step = (id: string, blockId: string, sequence: string, memberOrdinal: string, lifecycle: 'completed' | 'failed') => ({
      index: WorkflowRunInvocationIndexV1Schema.parse({ ...root.index, id, parentRecordId: root.index.id, sequence, memberOrdinal, lifecycle }),
      progress: WorkflowProgressEnvelopeV1Schema.parse({ ...root.progress, blockKind: 'code',
        invocationPath: { scope: [], blockId }, logicalInvocationRecordId: id }),
    });
    const earlier = step('prepare-attempt', fromOccurrencePath.blockId, '1', '0', 'completed');
    const later = step('deliver-attempt', 'deliver', '2', '1', 'failed');
    const rows = [root, earlier, later].map(({ index, progress }) => ({ index,
      contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        ...sourceKey.runCrypto, randomBytes, progress, binding: { v: 1, purpose: 'invocation_progress', accountId: ownerAccountId,
          runId, recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
          memberOrdinal: index.memberOrdinal, attempt: index.attempt },
      })),
    }));
    const nextRunId = '99999999-9999-4999-8999-999999999999';
    const targetRevision = { headerVersion: 2, bodyVersion: 2 };
    const input = WorkflowRunStartRequestV1Schema.parse({
      runId: nextRunId, source: { kind: 'inline', sourceArtifactId: scenario === 'artifact_mismatch' ? 'other-def' : 'def-1',
        definition: sourceDefinition, ...(kind === 'replay'
          ? { replay: { runId, intent: 'from_occurrence', fromOccurrencePath, sourceAttemptId: earlier.index.id, targetRevision } }
          : { testStep: { fromOccurrencePath, seed: { seededFromRunId: runId, sourceAttemptId: earlier.index.id } } }),
      },
    });
    const replaySource = canReadSource ? await prepareWorkflowReplaySourceV1({
      runId, targetMachineId: sealedMachineId, encryption: requesterEncryption, storage: { execute: async () => source },
    }) : undefined;
    if (canReadSource && !replaySource) throw new Error('authorized_source_fixture_unavailable');
    const destinationKey = retainedRunKeyFixture(requesterEncryption);
    const held = admitHeldWorkflowRunEncryptionV1({ kind: 'retry', witness: requesterEncryption.witness }, {
      runId: nextRunId, ...(replaySource ? { replaySourceKey: replaySource.key } : {}),
      birth: { runDataKey: base64.encodeBase64(destinationKey.runCrypto.runDataKey), dataEncryptionKey: destinationKey.encryptedDataKey,
        launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3,
          allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } },
    });
    if (held.kind !== 'available') throw new Error('destination_key_fixture_unavailable');
    const destinationCensus = { ...ownerCensus, runId: nextRunId, ownerAccountId: requesterAccountId,
      ...(kind === 'test_step' ? { visibleTeamId: null } : {}),
      ownerAccountCurrentness: requesterEncryption.witness, ownerWriteRecipient: { kind: 'other' as const,
        publicKey: base64.encodeBase64(requesterRecipient.publicKey), bindingFingerprint: requesterRecipient.bindingFingerprint } };
    const executeStorage = vi.fn<WorkflowAccountRunActionDeps['storage']['execute']>(async operation => {
      if (operation.operation === 'get') {
        if (operation.runId === runId) {
          if (!canReadSource) throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
          return source;
        }
        if (operation.runId === nextRunId && !operation.prepareAdmission) {
          throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        }
        if (operation.runId === nextRunId && operation.prepareAdmission) {
          if (scenario === 'destination_denied') throw Object.assign(new Error('run_access_denied'), { code: 'run_access_denied' });
          return { run: null, keyCensus: destinationCensus };
        }
      }
      if (operation.operation === 'run-key.census') return destinationCensus;
      if (operation.operation === 'invocations.list') {
        const ids = Array.isArray(operation.invocationIds) ? new Set(operation.invocationIds) : null;
        const selected = rows.filter(row => ids === null || ids.has(row.index.id));
        return { invocations: selected.map(row => row.index), parentRevision: 0, keyCensus: source.keyCensus,
          progressEnvelopesByInvocationId: Object.fromEntries(selected.map(row => [row.index.id, row.contentEnvelope])) };
      }
      if (operation.operation === 'invocations.get') return { keyCensus: source.keyCensus,
        invocation: { ...rows.find(row => row.index.id === operation.invocationId)!, parentRevision: 0 } };
      if (operation.operation === 'admit') return { kind: 'created',
        run: { ...source.run, id: nextRunId, ownerAccountId: requesterAccountId, state: 'queued' } };
      throw new Error(`unexpected_storage_operation:${operation.operation}`);
    });
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: executeStorage }),
      resolveAccountId: async () => authorization.binding.accountId, resolveEncryption: async () => held,
      resolveSubjectServerId: async () => runFixtureHomeId, randomBytes,
      definitions: { get: async () => ({ definitionId: 'def-1', revision: targetRevision, definition: sourceDefinition }) },
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: materialized.snapshot.workspaceTarget }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    const openAccepted = vi.spyOn(workflowStoredContent, 'openWorkflowRunAcceptedContentStoredEnvelopeV1');
    try {
      if (kind === 'replay' && (scenario === 'allowed' || scenario === 'machine_mismatch' || scenario === 'artifact_mismatch')) {
        const prepare = prepareWorkflowReplayStartV1({
          runId, targetMachineId: target.machineId, request: input, destinationRunId: nextRunId,
          requesterAccountId, encryption: requesterEncryption, storage: { execute: executeStorage },
        });
        if (scenario === 'allowed') {
          await expect(prepare).resolves.toMatchObject({ kind: 'source', source: { key: replaySource?.key } });
          expect(openAccepted).toHaveBeenCalledTimes(1);
        } else {
          const outcome = await prepare.catch(error => error);
          expect(openAccepted.mock.calls).toHaveLength(0);
          expect(outcome).toMatchObject({ code: scenario === 'machine_mismatch' ? 'target_unavailable' : 'invalid_input' });
        }
        openAccepted.mockClear();
        executeStorage.mockClear();
      }
      const start = owner.execute({ actionId: 'workflow.run.start', input,
        context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
          externalActionTarget: target, externalActionExecutionAuthorization: authorization } });
      if (scenario === 'allowed') {
        await expect(start).resolves.toMatchObject({ admission: 'created', run: { id: nextRunId, ownerAccountId: requesterAccountId } });
        const admits = executeStorage.mock.calls.filter(([operation]) => operation.operation === 'admit');
        expect(admits).toHaveLength(1);
        const admitted = admits[0]?.[0];
        if (kind === 'test_step') {
          expect(admitted).toMatchObject({
            visibleTeamId: null, executionAdmission: { kind: 'test_step', seed: { seededFromRunId: runId, sourceAttemptId: earlier.index.id } },
          });
        }
      } else {
        const code = { source_denied: 'run_not_found', machine_mismatch: 'target_unavailable',
          artifact_mismatch: 'invalid_input', destination_denied: 'run_access_denied',
          sealed_machine_mismatch: 'target_unavailable' }[scenario];
        await expect(start).rejects.toMatchObject({ code,
          ...(scenario === 'sealed_machine_mismatch' ? { details: { reason: 'target_binding_mismatch' } } : {}) });
        if (scenario === 'source_denied') {
          expect(executeStorage.mock.calls.map(([operation]) => operation)).toEqual([
            { operation: 'get', runId }, { operation: 'get', runId: nextRunId },
          ]);
        }
      }
      const sourceOpens = openAccepted.mock.calls.filter(([params]) => params.binding.runId === runId);
      expect(sourceOpens).toHaveLength(scenario === 'allowed' || scenario === 'sealed_machine_mismatch' ? 1 : 0);
    } finally {
      openAccepted.mockRestore();
    }
  });

  it.each([
    ['the Team its start chose', 'team-a', 'team-a', true],
    ['another Team', 'team-a', 'team-b', false],
    ['a Team, while an earlier Run names none', undefined, 'team-a', false],
  ] as const)("gives a Run's key to a later member when the Home names %s", async (_name, sealedTeamId, visibleTeamId, delivered) => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const { encryption, census: accountCensus } = await currentE2eeRunAccountFixture();
    const prepared = await prepareWorkflowRunDataKeyV1({ accountId: 'account-1', encryption, census: accountCensus, randomBytes });
    const ownKey = prepared.recipientKeyEnvelopes[0]!.encryptedDataKey;
    const member = await waitingMember();
    const { acceptedEnvelope, displayEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({ ...prepared.runCrypto, randomBytes, accountId: 'account-1', runId,
      acceptedSnapshot: { ...acceptedSnapshotResult.snapshot, ...(sealedTeamId ? { visibleTeamId: sealedTeamId } : {}) } });
    const { index, progress } = storedRootInvocation(runSnapshot());
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ ...prepared.runCrypto, randomBytes,
      binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId: index.id, sequence: '0', parentRecordId: null,
        memberOrdinal: '0', attempt: '0' }, progress }));
    const operations: string[] = [], sent: string[] = [];
    let waiting = true;
    const census = () => WorkflowRunRecipientCensusResponseV1Schema.parse({ ...accountCensus, visibleTeamId, ownerWriteRecipient: undefined,
      dataEncryptionKey: ownKey, callerDataEncryptionKey: ownKey, recipients: waiting ? [member] : [] });
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      operations.push(operation.operation);
      const run = { ...runSnapshot().run, visibleTeamId };
      if (operation.operation === 'get') return { ...runSnapshot(), run, acceptedEnvelope, keyCensus: census() };
      if (operation.operation === 'list') return { runs: [run], keyCensusByRunId: { [runId]: census() },
        acceptedEnvelopesByRunId: {}, displayEnvelopesByRunId: { [runId]: displayEnvelope } };
      if (operation.operation === 'invocations.list') return { invocations: [index], parentRevision: 0, keyCensus: census(),
        progressEnvelopesByInvocationId: { [index.id]: contentEnvelope } };
      if (operation.operation === 'run-key.census') return census();
      if (operation.operation === 'run-key.commit') {
        sent.push(...operation.recipientKeyEnvelopes.map(row => row.recipientAccountId));
        return { appliedRecipientAccountIds: ['member'], skippedRecipientAccountIds: [] };
      }
      throw new Error(`unexpected_storage_operation:${operation.operation}`);
    } }), resolveEncryption: async () => encryption, resolveSubjectServerId: async () => runFixtureHomeId, randomBytes });
    for (const [actionId, input, reads] of [['workflow.run.get', { runId }, 1], ['workflow.run.list', {}, 0], ['workflow.run.invocations.list', { runId, includeContent: true }, 1]] as const) {
      operations.length = 0; sent.length = 0; waiting = true;
      await owner.execute({ actionId, input, context: {} });
      expect.soft(sent, actionId).toEqual(delivered ? ['member'] : []);
      expect.soft(operations.filter(operation => operation === 'get').length, actionId).toBe(reads);
      if (actionId !== 'workflow.run.invocations.list') continue;
      // The Run is only read for its Team when somebody waits.
      operations.length = 0; waiting = false;
      await owner.execute({ actionId, input, context: {} });
      expect.soft(operations).toEqual(['invocations.list']);
    }
  });

  it('refuses invalid typed Workflow input before workspace preparation or Run admission', async () => {
    const inputType = { pluginId: 'com.acme.inputs', localId: 'repository' };
    const prepareWorkspace = vi.fn(async () => ({ ok: true as const, workspaceTarget: {
      project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }));
    const operations: string[] = [];
    const deps = { ...ownerDeps({ execute: async operation => {
      operations.push(String(operation.operation));
      if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      if (operation.operation === 'admit') return { kind: 'created', run: runSnapshot().run };
      return { invocations: [] };
    } }), prepareWorkspace,
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      inputTypeDeps: { resolveInputType: async () => ({ identity: inputType, occurrenceId: 'current', definition: {
        id: inputType.localId, title: 'Repository', semantic: 'repository', valueSchema: { type: 'object' as const,
          properties: { repositoryId: { type: 'string' as const } }, required: ['repositoryId'], additionalProperties: false },
      } }) },
    };
    const owner = createWorkflowAccountRunActionOwner(deps);
    await expect(owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({ runId,
      source: { kind: 'inline', definition: { ...definition, inputs: [{ name: 'repository', valueType: 'json', required: true, inputType }] } },
      inputs: { repository: { repositoryId: 42 } },
    }), context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default', externalActionTarget: { kind: 'machine', machineId: 'machine-a',
      project: { machineId: 'machine-a', directory: '/repo' } } } })).rejects.toMatchObject({ code: 'input_type_value_invalid' });
    expect(prepareWorkspace).not.toHaveBeenCalled();
    expect(operations).not.toContain('admit');
  });
  it('admits host Session input without plugin discovery and rejects malformed values before Run admission', async () => {
    const operations: string[] = [];
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      operations.push(String(operation.operation));
      if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      if (operation.operation === 'admit') return { kind: 'created', run: runSnapshot().run };
      throw new Error('unexpected_storage_operation');
    } }), prepareWorkspace: async () => ({ ok: true, workspaceTarget: {
      project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
        resolveSessionTarget: async () => ({ address: { serverId: 'home', sessionId: 'B' }, machineId: 'machine-a' }) } }),
      inputTypeDeps: { resolveInputType: async () => { throw new Error('Host input must not acquire a plugin identity'); } },
    });
    const input = WorkflowRunStartRequestV1Schema.parse({ runId,
      source: { kind: 'inline', definition: { ...definition, inputs: [{ name: 'session', valueType: 'json',
        required: true, inputType: { hostType: 'session' } }] } }, inputs: { session: { serverId: 'home', sessionId: 'B' } },
    });
    const checkedDefinition = validateWorkflowDefinition(input.source.kind === 'inline' ? input.source.definition : {});
    expect(checkedDefinition.valid, JSON.stringify(checkedDefinition.issues)).toBe(true);
    const context = { surface: 'ui' as const, authority: 'present_user' as const, callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } };
    await expect(owner.execute({ actionId: 'workflow.run.start', input, context })).resolves.toMatchObject({ admission: 'created' });
    operations.length = 0;
    await expect(owner.execute({ actionId: 'workflow.run.start', input: { ...input, inputs: { session: { sessionId: 'B' } } }, context }))
      .rejects.toMatchObject({ code: 'input_type_value_invalid' });
    expect(operations).not.toContain('admit');
  });
  it('returns the frozen child definitions with authorized Run detail rather than resolving current library content', async () => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const frozenChildren = { 'builtin:review': definition };
    const nestedDefinition = { ...definition, blocks: [{ kind: 'workflow' as const, id: 'nested', workflowRef: 'builtin:review', input: {} }] };
    const snapshot = { ...runSnapshot(), acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: { ...acceptedSnapshotResult.snapshot, definition: nestedDefinition, authoredDefinition: nestedDefinition, frozenChildren },
    })) };
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async () => snapshot }));
    const opened = await owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: {} });
    expect(opened).toMatchObject({ definition: nestedDefinition, acceptedContext: { frozenChildren } });
  });

  it.each([
    { conditions: ['terminal'] as const, observation: 'terminal', matchedCondition: 'terminal' },
    { conditions: ['attention'] as const, observation: 'needs_attention', matchedCondition: 'attention' },
  ])('waits through a pause for $matchedCondition on the existing feed', async ({ conditions, observation, matchedCondition }) => {
    vi.useFakeTimers();
    const controller = new AbortController();
    try {
      let change: (() => void) | undefined;
      let paused = true;
      const reads: Readonly<Record<string, unknown>>[] = [];
      const owner = createWorkflowAccountRunActionOwner(ownerDeps({
        execute: async operation => {
          reads.push(operation);
          const selected = operation.conditions as readonly string[] | undefined;
          return { observation: paused ? (!selected || selected.includes('paused') ? 'paused' : 'waiting') : observation,
            ...(!paused ? { matchedCondition } : {}),
            run: { ...runSnapshot().run, state: paused ? 'paused' : matchedCondition === 'terminal' ? 'succeeded' : 'waiting_for_review',
              attentionRequired: !paused && matchedCondition === 'attention' } };
        },
        observeChanges: (_runId, onChange) => { change = onChange; return { dispose() {} }; },
      }));
      const input = WorkflowRunWaitRequestV1Schema.parse({ runId, conditions });
      let settled = false;
      const pending = owner.execute({ actionId: 'workflow.run.wait', input, context: { signal: controller.signal } });
      const result = expect(pending).resolves.toMatchObject({ observation, matchedCondition });
      void pending.then(() => { settled = true; }, () => { settled = true; });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(settled).toBe(false);
      expect(reads).toHaveLength(1);
      expect(reads[0]).toMatchObject({ conditions });
      paused = false;
      change?.();
      await result;
      expect(reads).toHaveLength(2);
    } finally { controller.abort(); vi.useRealTimers(); }
  });

  it('requests suppressProgressOnly on workflow.run.wait when not streaming passive snapshots or checking target-conversation self-dependency', async () => {
    const observeOptions: Array<unknown> = [];
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({
      execute: async () => ({
        observation: 'terminal',
        matchedCondition: 'terminal',
        run: { ...runSnapshot().run, state: 'succeeded', workflowCustodyState: 'settled' },
      }),
      observeChanges: (_runId, _onChange, _onError, options) => {
        observeOptions.push(options);
        return { dispose() {} };
      },
    }));
    await owner.execute({
      actionId: 'workflow.run.wait',
      input: WorkflowRunWaitRequestV1Schema.parse({ runId }),
      context: {},
    });
    expect(observeOptions).toEqual([{ suppressProgressOnly: true }]);

    observeOptions.length = 0;
    const passiveAbort = new AbortController();
    await expect(owner.execute({
      actionId: 'workflow.run.wait',
      input: WorkflowRunWaitRequestV1Schema.parse({ runId, timeoutSeconds: 1 }),
      context: { signal: passiveAbort.signal, onWaitSnapshot: async () => { passiveAbort.abort(new Error('done')); } },
    })).rejects.toThrow('done');
    expect(observeOptions).toEqual([undefined]);
  });

  it('returns typed unmatched terminal evidence for an attention-only wait', async () => {
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async () => ({
      observation: 'not_matched_terminal', run: { ...runSnapshot().run, state: 'cancelled', attentionRequired: false },
    }) }));
    await expect(owner.execute({ actionId: 'workflow.run.wait',
      input: WorkflowRunWaitRequestV1Schema.parse({ runId, conditions: ['attention'] }), context: {} }))
      .resolves.toMatchObject({ observation: 'not_matched_terminal', run: { state: 'cancelled' } });
  });

  it.each(['failed', 'interrupted'] as const)('uses the authoritative %s automatic check state without reopening failed-child progress', async state => {
    const snapshot = runSnapshot();
    const observedRun = { ...snapshot.run, state };
    const root = storedRootInvocation(snapshot);
    const progress = WorkflowProgressEnvelopeV1Schema.parse({
      ...root.progress,
      stepProgress: {
        completed: 0, total: 1,
        destinations: [{ sourceKey: '$root', blockId: 'check', sessionIds: [],
          observation: { recordId: '77777777-7777-4777-8777-777777777777', sequence: '1', attempt: '0',
            contentRevision: '0', lifecycle: 'failed' as const, blockKind: 'action' as const } }],
      },
    });
    const rootProgress = { index: root.index, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(
      sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: {
        v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
        recordId: root.index.id, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0',
      }, progress })) };
    let privateProgressReads = 0;
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      if (operation.operation === 'wait') return { observation: state === 'failed' ? 'terminal' : 'waiting', run: observedRun };
      if (operation.operation === 'get') {
        privateProgressReads += 1;
        return { ...snapshot, run: observedRun, rootProgress };
      }
      throw new Error(`unexpected_storage_operation:${operation.operation}`);
    } }));
    await expect(owner.waitAutomaticCheck({
      run: { automationId: 'automation', triggerId: 'check', triggerRevision: 3, ownerAccountId: 'account-1',
        workflowId: 'workflow', workflowRevision: 7, actionIds: ['session.title.set'], phase: 'before', mode: 'wait',
        onFailure: 'ask', runId },
      context: { surface: 'agent', authority: 'present_user' },
    })).resolves.toMatchObject({ state });
    expect(privateProgressReads).toBe(0);
  });

  it('cancels an admitted queued automatic check before its content custody is available', async () => {
    let run = { ...runSnapshot().run, state: 'queued', revision: 4 };
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') throw Object.assign(new Error('custody_pending'), { code: 'custody_pending' });
      if (operation.operation === 'cancel' && typeof operation.expectedRevision === 'number'
        && operation.expectedRevision <= run.revision) {
        run = { ...run, state: 'cancelled', revision: run.revision + 1 };
        return { run, intent: 'cancelled' };
      }
      throw new Error(`unexpected_storage_operation:${operation.operation}`);
    } }));
    await owner.cancelAutomaticCheck({
      run: { automationId: 'automation', triggerId: 'check', triggerRevision: 3, ownerAccountId: 'account-1',
        workflowId: 'workflow', workflowRevision: 7, actionIds: ['session.title.set'], phase: 'before', mode: 'wait',
        onFailure: 'ask', runId },
      context: { surface: 'agent', authority: 'present_user',
        externalActionTarget: { kind: 'machine', machineId: 'parent-action-machine' } },
    });
    expect(run).toMatchObject({ state: 'cancelled', revision: 5 });
  });

  it('keeps an interrupted automatic check unavailable without failed-child evidence', async () => {
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      const snapshot = runSnapshot();
      const run = { ...snapshot.run, state: 'interrupted' as const };
      if (operation.operation === 'wait') return { observation: 'terminal', run };
      if (operation.operation === 'get') return { ...snapshot, run };
      throw new Error(`unexpected_storage_operation:${operation.operation}`);
    } }));
    await expect(owner.waitAutomaticCheck({
      run: { automationId: 'automation', triggerId: 'check', triggerRevision: 3, ownerAccountId: 'account-1',
        workflowId: 'workflow', workflowRevision: 7, actionIds: ['session.title.set'], phase: 'before', mode: 'wait',
        onFailure: 'ask', runId },
      context: { surface: 'agent', authority: 'present_user' },
    })).resolves.toMatchObject({ state: 'interrupted' });
  });

  it('streams ordered summary snapshots, catches up reconnects, and cancels only the observer without idle reads', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    try {
      let change: (() => void) | undefined;
      let current = { ...runSnapshot().run, attentionRequired: false };
      let reads = 0;
      let disposed = false;
      const snapshots: unknown[] = [];
      let release: (() => void) | undefined;
      const firstDelivery = new Promise<void>(resolve => { release = resolve; });
      const owner = createWorkflowAccountRunActionOwner(ownerDeps({
        execute: async () => { reads += 1; return { observation: current.state === 'succeeded' ? 'terminal' : 'waiting', run: current }; },
        observeChanges: (_runId, onChange) => { change = onChange; return { dispose: () => { disposed = true; } }; },
      }));
      const pending = owner.execute({ actionId: 'workflow.run.wait', input: { runId }, context: {
        signal: controller.signal,
        onWaitSnapshot: async snapshot => { snapshots.push(snapshot); if (snapshots.length === 1) await firstDelivery; },
      } });
      const cancelled = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(snapshots).toEqual([{ run: current }]);
      expect(reads).toBe(1);
      // A change during output backpressure must be delivered after the first snapshot.
      current = { ...current, state: 'running', revision: 1 };
      change?.();
      release?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(snapshots).toHaveLength(2);
      expect(snapshots[1]).toMatchObject({ run: { state: 'running', revision: 1 } });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(reads).toBe(2);
      // Invocation-only attention must publish even at the same parent revision.
      current = { ...current, attentionRequired: true, invocationAttentionRequired: true };
      change?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(snapshots[2]).toMatchObject({ run: { state: 'running', revision: 1, attentionRequired: true } });
      // Reconnect invalidates once and catches up the current terminal projection.
      current = { ...current, state: 'succeeded', revision: 2, attentionRequired: false, invocationAttentionRequired: false };
      change?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(snapshots[3]).toMatchObject({ run: { state: 'succeeded', revision: 2 } });
      expect(disposed).toBe(false);
      // An unchanged invalidation may read, but must not duplicate output.
      change?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(snapshots).toHaveLength(4);
      controller.abort();
      await cancelled;
      expect(disposed).toBe(true);
      const finalReads = reads;
      change?.();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(reads).toBe(finalReads);
      expect(current.state).toBe('succeeded');
    } finally { controller.abort(); vi.useRealTimers(); }
  });
  it.each(['cancel', 'timeout', 'feed_error'] as const)('releases a passive observer on %s even while its snapshot sink is backpressured', async (stop) => {
    vi.useFakeTimers();
    const controller = new AbortController();
    let release: (() => void) | undefined;
    try {
      let disposed = false;
      let delivered = false;
      let onError: ((error: unknown) => void) | undefined;
      const owner = createWorkflowAccountRunActionOwner(ownerDeps({
        execute: async () => ({ observation: 'waiting', run: runSnapshot().run }),
        observeChanges: (_runId, _onChange, fail) => { onError = fail; return { dispose: () => { disposed = true; } }; },
      }));
      const pending = owner.execute({ actionId: 'workflow.run.wait', input: { runId, ...(stop === 'timeout' ? { timeoutSeconds: 1 } : {}) }, context: {
        signal: controller.signal,
        onWaitSnapshot: () => { delivered = true; return new Promise<void>(resolve => { release = resolve; }); },
      } });
      void pending.catch(() => {});
      await vi.advanceTimersByTimeAsync(0);
      expect(delivered).toBe(true);
      if (stop === 'cancel') controller.abort();
      if (stop === 'feed_error') onError?.(Object.assign(new Error('observer_disconnected'), { code: 'observer_disconnected' }));
      await vi.advanceTimersByTimeAsync(stop === 'timeout' ? 1000 : 0);
      expect(disposed).toBe(true);
      if (stop === 'cancel') await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      else if (stop === 'timeout') await expect(pending).resolves.toMatchObject({ observation: 'timeout', run: { state: 'queued' } });
      else await expect(pending).rejects.toMatchObject({ code: 'observer_disconnected' });
    } finally { controller.abort(); release?.(); vi.useRealTimers(); }
  });
  it.each(['ui', 'agent'] as const)('freezes a version-pinned plugin workflow for %s and rejoins it after the plugin changes or disappears', async (surface) => {
    const workflow = 'plugin:com.acme.workflows/review';
    let plugin = { workflow, pluginId: 'com.acme.workflows', version: '1.2.3', title: 'Plugin review', definition };
    let available = true;
    let committed: ReturnType<typeof runSnapshot> | undefined;
    let writes = 0;
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') {
        if (committed) return committed;
        throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      }
      if (operation.operation === 'admit') {
        writes += 1;
        committed = { ...runSnapshot(), acceptedEnvelope: String(operation.acceptedEnvelope) };
        return { kind: 'created', run: committed.run };
      }
      if (operation.operation === 'invocations.list') return { invocations: [] };
      throw new Error('unexpected_storage_operation');
    } }), readPluginWorkflows: () => available ? [plugin] : [],
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      resolveAgentStartContext: async () => ({ caller: {
        kind: 'session', sessionId: 'caller-session', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine-a', directory: '/repo', configuration: {
          agentTarget: definition.defaults!.agentTarget!, permissionMode: 'default' } },
        roles: {}, callerPermissionCeiling: 'default', ledSubtreeSessionIds: [], workDepthLimit: 4 }),
    });
    const input = WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'catalog', workflow, pluginVersion: '1.2.3' } });
    const context = { surface, authority: surface === 'ui' ? 'present_user' as const : 'account_automation' as const, callerPermissionMode: 'default',
      sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({}),
      ...(surface === 'agent' ? { actionCaller: { kind: 'session' as const, sessionId: 'caller-session', starterDepth: 0, turnDepth: 0 }, defaultSessionId: 'caller-session' } : {}),
      externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } };
    await expect(owner.execute({ actionId: 'workflow.run.start',
      input: { ...input, source: { kind: 'catalog', workflow, pluginVersion: '0.9.0' } }, context }))
      .rejects.toMatchObject({ code: 'currentness_conflict' });
    expect(writes).toBe(0);
    await expect(owner.execute({ actionId: 'workflow.run.start', input, context })).resolves.toMatchObject({ admission: 'created' });
    plugin = { ...plugin, version: '2.0.0', definition: validateWorkflowDefinition({ blocks: ['Different instructions'] }).normalizedDefinition! };
    available = false;
    await expect(owner.execute({ actionId: 'workflow.run.start', input, context })).resolves.toMatchObject({ admission: 'existing' });
    const opened = await owner.execute({ actionId: 'workflow.run.get', input: { runId }, context });
    expect(opened).toMatchObject({ definition, acceptedContext: { source: { kind: 'catalog', ref: workflow, version: '1.2.3' } } });
    expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      envelope: parseWorkflowStoredContentEnvelopeV1(committed!.acceptedEnvelope),
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
    })).toMatchObject({ kind: 'available', content: { definition, source: { kind: 'catalog', ref: workflow, version: '1.2.3' } } });
    expect(writes).toBe(1);
  });
  it('waits on Account changes without periodic reads and catches up a missed change on reconnect', async () => {
    vi.useFakeTimers();
    try {
      let invalidate: (() => void) | undefined;
      let observation = 'waiting';
      let reads = 0;
      let disposed = false;
      const owner = createWorkflowAccountRunActionOwner(ownerDeps({
        execute: async () => { reads += 1; return { observation, ...(observation === 'paused' ? { matchedCondition: 'paused' } : {}), run: runSnapshot().run }; },
        observeChanges: (_runId: string, onChange: () => void) => {
          invalidate = onChange;
          return { dispose: () => { disposed = true; } };
        },
      }));
      const pending = owner.execute({ actionId: 'workflow.run.wait', input: { runId }, context: {} });
      // Attach immediately: the incumbent owner fails on the new nonterminal storage observation.
      const result = expect(pending).resolves.toMatchObject({ observation: 'paused' });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(reads).toBe(1);
      // A reconnect invalidation rereads current facts, including a change missed offline.
      observation = 'paused';
      invalidate?.();
      await result;
      expect(reads).toBe(2);
      expect(disposed).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it.each([2, 2_147_484])('expires observationally at the caller deadline (%s seconds) without changing or polling the Run', async (timeoutSeconds) => {
    vi.useFakeTimers();
    try {
      const operations: unknown[] = [];
      const owner = createWorkflowAccountRunActionOwner(ownerDeps({
        execute: async (operation) => { operations.push(operation.operation); return { observation: 'waiting', run: runSnapshot().run }; },
        observeChanges: () => ({ dispose() {} }),
      }));
      const pending = owner.execute({ actionId: 'workflow.run.wait', input: { runId, timeoutSeconds }, context: {} });
      const result = expect(pending).resolves.toMatchObject({ observation: 'timeout', run: { state: 'queued' } });
      await vi.advanceTimersByTimeAsync(timeoutSeconds * 1_000 - 1);
      expect(operations).toEqual(['wait']);
      await vi.advanceTimersByTimeAsync(1);
      await result;
      // One final current observation at the deadline; no cancel/pause/transition write.
      expect(operations).toEqual(['wait', 'wait']);
    } finally { vi.useRealTimers(); }
  });

  it('uses the completed source Run Session and project for a private Test step', async () => {
    const session = { serverId: 'home', sessionId: 'source-session' };
    const draft = { ...definition, defaults: { ...definition.defaults, conversation: { kind: 'input', name: 'target' } },
      inputs: [{ name: 'target', valueType: 'json', required: true, inputType: { hostType: 'session' }, defaultFrom: 'origin_session' }] };
    const source = runSnapshot();
    source.run = { ...source.run, state: 'succeeded', sourceArtifactId: 'def-1' };
    const workspaceTarget = { project: { machineId: 'machine-a', directory: '/source-project', checkoutRootPath: '/source-project' } };
    const original = await materializeWorkflowAcceptedSnapshotV1({
      definition: draft, admission: { kind: 'user' },
      context: { source: { kind: 'inline', sourceArtifactId: 'def-1' }, inputs: {},
        machineId: 'machine-a', workspaceTarget, executionTarget: { kind: 'session' },
        origin: { kind: 'direct', originSessionId: 'source-session' }, authorization: { principal: { kind: 'host' } } },
      effects: { resolveSessionTarget: async () => ({ address: session, machineId: 'machine-a' }),
        resolveTargetAvailability: async () => true },
    });
    if (!original.ok) throw new Error(JSON.stringify(original.error));
    source.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId }, acceptedSnapshot: original.snapshot,
    }));
    const root = storedRootInvocation(source);
    const fromOccurrencePath = { blockId: original.snapshot.authoredDefinition.blocks[0]!.id, scope: [] };
    const id = '77777777-7777-4777-8777-777777777777';
    const index = WorkflowRunInvocationIndexV1Schema.parse({ ...root.index, id, parentRecordId: root.index.id, sequence: '1' });
    const envelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
        recordId: id, sequence: index.sequence, parentRecordId: root.index.id, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
      progress: WorkflowProgressEnvelopeV1Schema.parse({ ...root.progress, blockKind: 'step',
        invocationPath: fromOccurrencePath, logicalInvocationRecordId: id, result: 'original result' }),
    }));
    const destinationRunId = '88888888-8888-4888-8888-888888888888';
    let sessionPresent = false;
    let sessionOnMachine = false;
    let sourceReadable = true;
    const admissions: string[] = [];
    let admitted: Readonly<Record<string, unknown>> | undefined;
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get' && operation.runId === runId && sourceReadable) return source;
        if (operation.operation === 'get' && operation.runId === destinationRunId && admitted) {
          return { ...source, run: { ...source.run, id: destinationRunId }, acceptedEnvelope: String(admitted.acceptedEnvelope),
            keyCensus: { ...source.keyCensus, runId: destinationRunId } };
        }
        if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        if (operation.operation === 'invocations.list') return { invocations: [root.index, index], parentRevision: 0,
          ...(operation.progressEnvelopes ? { progressEnvelopesByInvocationId: { [root.index.id]: root.contentEnvelope, [id]: envelope } } : {}) };
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        admissions.push(operation.runId);
        admitted = operation;
        throw new Error('lost response');
      } }),
      prepareWorkspace: async ({ projectTarget }) => ({ ok: true, workspaceTarget: { project: {
        machineId: projectTarget.machineId, directory: projectTarget.directory, checkoutRootPath: projectTarget.directory,
      } } }),
      resolveMaterializationContext: async () => ({ effects: {
        resolveSessionTarget: async () => sessionPresent ? { address: session, machineId: 'machine-a' } : null,
        resolveTargetAvailability: async (_leaf, { sessionIds }) => sessionOnMachine && sessionIds.includes(session.sessionId)
          ? true : { code: 'target_unavailable', reason: 'session_unavailable' },
      } }),
    });
    const execute = (directory?: string, sourceAttemptId = id) => owner.execute({ actionId: 'workflow.run.start',
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
        ...(directory ? { externalActionTarget: { kind: 'machine', machineId: 'machine-a',
          project: { machineId: 'machine-a', directory } } } : {}) },
      input: WorkflowRunStartRequestV1Schema.parse({ runId: destinationRunId,
        source: { kind: 'inline', sourceArtifactId: 'def-1', definition: draft,
          testStep: { fromOccurrencePath, seed: { seededFromRunId: runId, sourceAttemptId } } },
      }),
    });

    await expect(execute()).rejects.toMatchObject({ code: 'target_unavailable', details: { reason: 'session_unavailable' } });
    sessionPresent = true;
    await expect(execute('/source-project')).rejects.toMatchObject({ code: 'target_unavailable', details: { reason: 'session_unavailable' } });
    sessionOnMachine = true;
    await expect(execute('/editor-project')).rejects.toMatchObject({
      code: 'target_unavailable', details: { reason: 'target_binding_mismatch' },
    });
    expect(admitted).toBeUndefined();
    await expect(execute('/source-project')).rejects.toMatchObject({ code: 'workflow_outcome_unresolved' });
    expect(admitted).toMatchObject({ visibleTeamId: null });
    expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: destinationRunId },
      envelope: parseWorkflowStoredContentEnvelopeV1(String(admitted?.acceptedEnvelope)),
    })).toMatchObject({ kind: 'available', content: { origin: { originSessionId: 'source-session' }, workspaceTarget } });
    const reopened = WorkflowRunGetResultV1Schema.parse(await owner.execute({ actionId: 'workflow.run.get',
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default' },
      input: WorkflowRunGetRequestV1Schema.parse({ runId: destinationRunId, includeUsage: false }),
    }));
    expect(reopened).toMatchObject({
      testStep: { fromOccurrencePath, seed: { seededFromRunId: runId, sourceAttemptId: id } },
    });
    sourceReadable = false;
    await expect(execute('/source-project')).resolves.toMatchObject({ admission: 'existing', run: { id: destinationRunId } });
    await expect.soft(execute('/source-project', '99999999-9999-4999-8999-999999999999'), 'changed seed attempt')
      .rejects.toMatchObject({ code: 'currentness_conflict' });
    expect(admissions).toEqual([destinationRunId]);
  });

  it('matches the Code Test destination before opening its recorded Event', async () => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const { workspaceTarget } = acceptedSnapshotResult.snapshot;
    const draft = { version: 1, defaults: {}, blocks: [{ kind: 'code', id: 'check', code: 'return input;' }] };
    const source = runSnapshot();
    const destinationRunId = '88888888-8888-4888-8888-888888888888';
    let accepted: ReturnType<typeof runSnapshot> | undefined;
    const reads: string[] = [];
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') {
          reads.push(operation.runId);
          if (operation.runId === destinationRunId && accepted) return accepted;
          if (operation.runId === runId) return source;
          throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        }
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        const run = { ...source.run, id: destinationRunId };
        accepted = { ...source, run, acceptedEnvelope: String(operation.acceptedEnvelope),
          keyCensus: { ...source.keyCensus, runId: destinationRunId } };
        return { kind: 'created', run };
      } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    const execute = () => owner.execute({ actionId: 'workflow.run.start',
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
        externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } },
      input: WorkflowRunStartRequestV1Schema.parse({ runId: destinationRunId, source: { kind: 'inline', definition: draft,
        testStep: { fromOccurrencePath: { blockId: 'check', scope: [] }, eventSourceRunId: runId } } }),
    });
    await expect(execute()).resolves.toMatchObject({ admission: 'created' });
    expect(reads).toEqual([destinationRunId, runId]);
  });

  it.each(['plain', 'e2ee'] as const)('rejoins only the accepted %s recorded Event Test after losing its reply', async mode => {
    const { encryption, census } = await currentRunAccountFixture(mode);
    const destinationRunId = '88888888-8888-4888-8888-888888888888';
    const equalEventRunId = '99999999-9999-4999-8999-999999999999';
    const differentEventRunId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const workspaceTarget = { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } };
    const event = { pluginId: 'example.events', localId: 'check' };
    const block = { kind: 'code', id: 'check', code: 'return input;', input: [
      { kind: 'trigger_event', event, path: ['status'] }, { kind: 'input', name: 'label' },
    ] };
    const draft = { version: 1, defaults: {}, inputs: [{ name: 'label', valueType: 'string', required: true }], blocks: [block] };
    const snapshots = new Map<string, ReturnType<typeof runSnapshot>>();
    for (const [id, status] of [[runId, 'passed'], [equalEventRunId, 'passed'], [differentEventRunId, 'failed']] as const) {
      const recorded = await materializeWorkflowAcceptedSnapshotV1({
        definition: draft, effects: { resolveTargetAvailability: async () => true },
        context: { source: { kind: 'inline' }, inputs: { label: 'original' }, machineId: 'machine-a',
          executionTarget: { kind: 'session' }, workspaceTarget, origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
        admission: { kind: 'trigger', workDepth: 0, admitLeaf: async () => { throw new Error('unexpected_leaf_admission'); },
          eventOccurrence: { event, payload: { status } } },
      });
      if (!recorded.ok) throw new Error(JSON.stringify(recorded.error));
      const keyCensus = { ...census, runId: id };
      const key = await prepareWorkflowRunDataKeyV1({ accountId: census.ownerAccountId, encryption, census: keyCensus, randomBytes });
      const dataEncryptionKey = key.recipientKeyEnvelopes[0]?.encryptedDataKey ?? null;
      const snapshot = runSnapshot();
      snapshots.set(id, { ...snapshot, run: { ...snapshot.run, id, state: 'succeeded' },
        ...sealWorkflowRunAcceptedEnvelopesV1({ ...key.runCrypto, randomBytes, accountId: census.ownerAccountId,
          runId: id, acceptedSnapshot: recorded.snapshot }),
        keyCensus: { ...keyCensus, dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey } });
    }
    const admissions: string[] = [];
    let sourceReadable = true;
    const storage: WorkflowAccountRunActionDeps['storage'] = { execute: async operation => {
      if (operation.operation === 'get') {
        const snapshot = snapshots.get(operation.runId);
        if (snapshot && (sourceReadable || operation.runId === destinationRunId)) return snapshot;
        if (operation.prepareAdmission) return { run: null, keyCensus: { ...census, runId: operation.runId } };
        throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      }
      if (operation.operation !== 'admit') throw new Error(`unexpected_storage_operation:${operation.operation}`);
      admissions.push(operation.runId);
      const dataEncryptionKey = operation.recipientKeyEnvelopes?.[0]?.encryptedDataKey ?? null;
      const snapshot = runSnapshot();
      snapshots.set(operation.runId, { ...snapshot, run: { ...snapshot.run, id: operation.runId },
        acceptedEnvelope: String(operation.acceptedEnvelope),
        keyCensus: { ...census, runId: operation.runId, dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey } });
      throw new Error('lost response');
    } };
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps(storage), resolveEncryption: async () => encryption, randomBytes,
      prepareWorkspace: async ({ projectTarget }) => ({
        ok: true, workspaceTarget: { project: { ...projectTarget, checkoutRootPath: projectTarget.directory } },
      }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    const testStep = { fromOccurrencePath: { blockId: 'check', scope: [] }, eventSourceRunId: runId };
    const source = { kind: 'inline' as const, definition: draft, testStep };
    const request = { runId: destinationRunId, source, inputs: { label: 'original' } };
    const execute = (candidate: typeof request & Pick<WorkflowRunStartRequestV1, 'roleOverrides'> = request,
      directory = '/repo') => owner.execute({
      actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse(candidate),
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
        externalActionTarget: { kind: 'machine', machineId: 'machine-a' }, workflowStartProject: { machineId: 'machine-a', directory } },
    });
    const withEvent = (eventSourceRunId: string) => ({ ...request, source: { ...source, testStep: { ...testStep, eventSourceRunId } } });
    const changedEvent = withEvent(equalEventRunId);
    const changedScript = { ...request, source: { ...source, definition: { ...draft, blocks: [{ ...block, code: 'return 42;' }] } } };
    const accepted = { admission: 'existing', run: { id: destinationRunId } };
    const conflict = { code: 'currentness_conflict' };
    await expect(execute()).rejects.toMatchObject({ code: 'workflow_outcome_unresolved' });
    expect(admissions).toEqual([destinationRunId]);
    await expect(execute()).resolves.toMatchObject(accepted);
    await expect(execute(changedEvent), 'distinct readable Event with equal values').resolves.toMatchObject(accepted);
    await expect(execute(withEvent(differentEventRunId)), 'distinct readable Event with different values').rejects.toMatchObject(conflict);

    sourceReadable = false;
    await expect(execute()).resolves.toMatchObject(accepted);
    await expect.soft(execute(changedScript), 'changed script').rejects.toMatchObject(conflict);
    await expect.soft(execute({ ...request, inputs: { label: 'changed' } }), 'changed input').rejects.toMatchObject(conflict);
    await expect.soft(execute(request, '/other-project'), 'changed Project').rejects.toMatchObject(conflict);
    await expect(execute(changedEvent), 'source address alone does not change the Test').resolves.toMatchObject(accepted);
    await expect.soft(execute({ ...request, roleOverrides: [{ roleId: 'writer', workspaceWrites: 'deny' }] }),
      'changed Role').rejects.toMatchObject(conflict);

    if (mode === 'e2ee') {
      const prepare = (candidate: typeof request) => prepareWorkflowReplayStartV1({
        runId: candidate.source.testStep.eventSourceRunId, targetMachineId: 'machine-a',
        request: WorkflowRunStartRequestV1Schema.parse(candidate), destinationRunId,
        requesterAccountId: census.ownerAccountId, encryption, storage,
      });
      await expect(prepare(request)).resolves.toMatchObject({ kind: 'existing', existing: accepted });
      await expect.soft(prepare(changedScript), 'encrypted preparation of changed script').rejects.toMatchObject(conflict);
      await expect(prepare(changedEvent)).resolves.toMatchObject({ kind: 'existing', existing: accepted });
      await expect.soft(prepare({ ...request, inputs: { label: 'changed' } }), 'encrypted preparation of changed input')
        .rejects.toMatchObject(conflict);
    }
    expect(admissions).toEqual([destinationRunId]);
  });

  it.each(['ordinary', 'repeat', 'event'] as const)(
    'recovers a committed %s start after its reply is lost', async kind => {
      const prior = runSnapshot();
      const destinationRunId = '88888888-8888-4888-8888-888888888888';
      const otherRunId = '99999999-9999-4999-8999-999999999999';
      const reads: string[] = [];
      let sourceAvailable = true;
      let sourceErrorCode = 'run_not_found';
      let requesterAccountId = 'account-1';
      let admission: ReturnType<typeof runSnapshot> | undefined;
      let admits = 0;
      const owner = createWorkflowAccountRunActionOwner({
        ...ownerDeps({ execute: async operation => {
          if (operation.operation === 'get') {
            reads.push(operation.runId);
            if (operation.runId === destinationRunId && admission) {
              return requesterAccountId === 'account-1' ? admission
                : { ...admission, keyCensus: { ...admission.keyCensus, access: 'view' } };
            }
            if (operation.runId === runId && sourceAvailable && requesterAccountId === 'account-1') return prior;
            throw Object.assign(new Error('unavailable Run'), { code: sourceErrorCode });
          }
          if (operation.operation !== 'admit') throw new Error('unexpected storage operation');
          admits += 1;
          expect(admission).toBeUndefined();
          admission = { ...prior, run: { ...prior.run, id: destinationRunId, state: 'running' },
            acceptedEnvelope: String(operation.acceptedEnvelope),
            keyCensus: { ...prior.keyCensus, runId: destinationRunId } };
          throw new Error('lost response');
        } }),
        resolveAccountId: async () => requesterAccountId,
        prepareWorkspace: async () => ({ ok: true, workspaceTarget: {
          project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' },
        } }),
        resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      });
      const draft = { version: 1, defaults: {}, blocks: [{ kind: 'code', id: 'check', code: 'return input;' }] };
      const input = WorkflowRunStartRequestV1Schema.parse({ runId: destinationRunId, source: kind === 'repeat'
        ? { kind: 'inline', definition, replay: { runId } }
        : { kind: 'inline', definition: draft, ...(kind === 'event' ? {
          testStep: { fromOccurrencePath: { blockId: 'check', scope: [] }, eventSourceRunId: runId },
        } : {}) },
      });
      const execute = (request = input, directory = '/repo', startDirectory = directory) => owner.execute({
        actionId: 'workflow.run.start', input: request,
        context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
          externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory } },
          workflowStartProject: { machineId: 'machine-a', directory: startDirectory } },
      });

      await expect(execute()).rejects.toMatchObject({ code: 'workflow_outcome_unresolved' });
      expect(admission?.run).toMatchObject({ id: destinationRunId, state: 'running' });
      if (kind === 'ordinary') expect(reads).toEqual([destinationRunId]);
      sourceAvailable = false;

      if (kind !== 'ordinary') {
        await expect(execute({ ...input, runId: otherRunId })).rejects.toMatchObject({ code: 'run_not_found' });
        requesterAccountId = 'account-2';
        await expect(execute()).rejects.toMatchObject({ code: 'run_not_found' });
        requesterAccountId = 'account-1';
        sourceErrorCode = 'run_access_denied';
      }

      reads.length = 0;
      await expect(execute()).resolves.toMatchObject({ admission: 'existing', run: { id: destinationRunId, state: 'running' } });
      expect(reads).toEqual(kind === 'ordinary' ? [destinationRunId]
        : kind === 'repeat' ? [runId, destinationRunId] : [destinationRunId, runId]);
      if (kind === 'repeat' && input.source.kind === 'inline') {
        await expect.soft(execute(input, '/other-project')).rejects.toMatchObject({ code: 'run_access_denied' });
        await expect(execute({ ...input, source: { ...input.source, replay: { runId: otherRunId } } }))
          .resolves.toMatchObject({ admission: 'existing', run: { id: destinationRunId } });
        const differentSteps = { ...input.source, definition: draft, replay: { runId, steps: 'last' as const } };
        await expect.soft(execute({ ...input, source: differentSteps }),
          'changed Repeat steps and their submitted definition').rejects.toMatchObject({ code: 'currentness_conflict' });
        await expect.soft(execute(input, '/repo', '/other-project'),
          'changed Repeat Project within the same request scope').rejects.toMatchObject({ code: 'currentness_conflict' });
      }
      expect(admits).toBe(1);
    },
  );

  it('refuses a Test step container or failure handler before admitting a Run', async () => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const { workspaceTarget } = acceptedSnapshotResult.snapshot;
    const leaf = (id: string) => ({ kind: 'step', id, document: { text: id, references: [], attachments: [] },
      input: [], result: { kind: 'text' } });
    const draft = { ...definition, blocks: [{ kind: 'group', id: 'group', body: [leaf('work')] }],
      onRunFailure: [{ kind: 'group', id: 'failure', body: [leaf('notify')] }] };
    const admitted: string[] = [];
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      if (operation.operation === 'admit') {
        admitted.push(operation.runId);
        return { kind: 'created', run: { ...runSnapshot().run, id: operation.runId } };
      }
      throw new Error('unexpected_storage_operation');
    } }), prepareWorkspace: async () => ({ ok: true, workspaceTarget }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } };
    const testStep = (blockId: string) => owner.execute({ actionId: 'workflow.run.start', context,
      input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition: draft,
        testStep: { fromOccurrencePath: { blockId, scope: [] } } } }),
    });
    await expect(testStep('work')).resolves.toMatchObject({ admission: 'created' });
    await expect(testStep('group')).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(testStep('notify')).rejects.toMatchObject({ code: 'invalid_input' });
    expect(admitted).toEqual([runId]);
  });

  it.each(['inline', 'saved', 'catalog', 'plugin', 'automation'] as const)('repeats through inline start from the authenticated snapshot and retains %s lineage', async kind => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const discussion = { discussion: { serverId: 'home', discussionId: 'discussion-1' }, messageId: 'question-1', throughSeq: 7 };
    const savedBy = { kind: 'person' as const, accountId: 'editor' };
    const source = kind === 'inline' ? { kind, sourceArtifactId: 'def-1' } : kind === 'catalog' || kind === 'plugin'
      ? { kind: 'catalog', ref: kind === 'plugin' ? 'plugin:com.acme.workflows/review' : 'builtin:child', version: kind === 'plugin' ? '1.2.3' : 7 }
      : { kind, ...(kind === 'automation' ? { automationId: 'automation-1' } : {}),
        definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 }, savedBy };
    const originalAccepted = WorkflowAcceptedSnapshotV1Schema.parse({ ...acceptedSnapshotResult.snapshot,
      source, origin: { ...acceptedSnapshotResult.snapshot.origin, discussion },
    });
    const original = { ...runSnapshot(), acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(
      sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId }, acceptedSnapshot: originalAccepted }),
    ) };
    if (kind === 'inline') original.keyCensus.visibleTeamId = 'team-a';
    const newRunId = '22222222-2222-4222-8222-222222222222';
    let committed: ReturnType<typeof runSnapshot> | undefined;
    let admittedSourceArtifactId: unknown;
    let admittedVisibleTeamId: unknown;
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') {
        if (operation.runId === runId) return original;
        if (committed) return committed;
        throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      }
      if (operation.operation === 'admit') {
        if (committed) throw Object.assign(new Error('already_admitted'), { code: 'currentness_conflict', status: 409 });
        admittedSourceArtifactId = operation.sourceArtifactId;
        admittedVisibleTeamId = operation.visibleTeamId;
        const visibleTeamId = typeof operation.visibleTeamId === 'string' ? operation.visibleTeamId : null;
        const sourceArtifactId = typeof operation.sourceArtifactId === 'string' ? operation.sourceArtifactId : null;
        committed = { ...runSnapshot(), run: { ...runSnapshot().run, id: newRunId, sourceArtifactId, visibleTeamId },
          keyCensus: { ...runSnapshot().keyCensus, runId: newRunId, visibleTeamId }, acceptedEnvelope: String(operation.acceptedEnvelope) };
        return { kind: 'created', run: committed.run };
      }
      if (operation.operation === 'invocations.list') return { invocations: [] };
      throw new Error('unexpected_storage_operation');
    } }), definitions: { get: async () => { throw new Error('saved_definition_was_deleted'); } },
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: originalAccepted.workspaceTarget }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      resolveDiscussionOrigin: async () => discussion,
    });
    const input = WorkflowRunStartRequestV1Schema.parse({ runId: newRunId, source: { kind: 'inline',
      definition: { blocks: ['This carrier must not replace the accepted graph'] },
      replay: { runId } } });
    const actionContext = { surface: 'ui' as const, authority: 'present_user' as const, callerPermissionMode: 'default', serverId: 'home',
      approvalProfileId: 'profile:current-review',
      defaultSessionId: 'origin-1', externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a',
        project: { machineId: 'machine-a', directory: '/repo' } } };
    await expect(owner.execute({ actionId: 'workflow.run.start', input, context: actionContext }))
      .resolves.toMatchObject({ admission: 'created' });
    const opened = await owner.execute({ actionId: 'workflow.run.get', input: { runId: newRunId }, context: actionContext });
    expect(opened).toMatchObject({ definition: originalAccepted.definition,
      acceptedContext: { source: originalAccepted.source, materializedLeaves: originalAccepted.materializedLeaves } });
    if (!committed) throw new Error('replay_not_committed');
    const replayed = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: newRunId },
      envelope: parseWorkflowStoredContentEnvelopeV1(committed.acceptedEnvelope) });
    expect(replayed).toMatchObject({ kind: 'available', content: { origin: { discussion,
      actionPolicy: { approvalProfileId: 'profile:current-review' } } } });
    expect(admittedSourceArtifactId).toBe(kind === 'catalog' || kind === 'plugin' ? null : 'def-1');
    if (kind === 'inline') expect(admittedVisibleTeamId).toBe('team-a');
    await expect(owner.execute({ actionId: 'workflow.run.start', input, context: actionContext }))
      .resolves.toMatchObject({ admission: 'existing' });
    if (replayed.kind !== 'available') throw new Error('replay_snapshot_unavailable');
    committed.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: newRunId },
      acceptedSnapshot: { ...replayed.content, workspaceTarget: { ...replayed.content.workspaceTarget,
        project: { ...replayed.content.workspaceTarget.project, directory: '/different-repository' } } },
    }));
    await expect(owner.execute({ actionId: 'workflow.run.start', input, context: actionContext }))
      .rejects.toMatchObject({ code: 'currentness_conflict' });
  });
  it.each(([undefined, false, true] as const).flatMap(consent => (['plain', 'e2ee'] as const).map(mode => ({ consent, mode }))))(
    'accepts legacy consent without writing it into Another round ($consent, $mode)', async ({ consent, mode }) => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const { encryption, census } = await currentRunAccountFixture(mode);
    const priorKey = await prepareWorkflowRunDataKeyV1({ accountId: 'account-1', encryption, census, randomBytes });
    const priorOwnerEnvelope = priorKey.recipientKeyEnvelopes.find(row => row.recipientAccountId === 'account-1')?.encryptedDataKey ?? null;
    const rounds = { ...definition, inputs: [
      { name: 'reviewInput', valueType: 'json' as const, required: false },
      { name: 'runPointer', valueType: 'json' as const, required: false },
      { name: 'previousRoundContext', valueType: 'json' as const, required: false },
    ] };
    const reviewInput = { scope: 'repository', instructions: 'Review.', profileId: 'paid-profile',
      profileSourceCustody: { kind: 'development', registeredRootId: 'paid-root' },
      acceptCharge: true, engines: { paid: { acceptCharge: true, effort: 'high' } }, reviewers: [
      { kind: 'engine', engineId: 'paid', options: { acceptCharge: true, effort: 'high' } },
      { kind: 'engine', engineId: 'free', profileId: 'free-profile',
        profileSourceCustody: { kind: 'development', registeredRootId: 'free-root' }, options: { effort: 'low' } },
    ] };
    const accepted = WorkflowAcceptedSnapshotV1Schema.parse({ ...acceptedSnapshotResult.snapshot,
      definition: rounds, authoredDefinition: rounds, inputs: { reviewInput, runPointer: { references: [runId, 'stable'] } }, metadata: { title: 'Code review · Repository' } });
    const original = { ...runSnapshot(), run: { ...runSnapshot().run, state: 'succeeded' },
      keyCensus: { ...census, dataEncryptionKey: priorOwnerEnvelope, callerDataEncryptionKey: priorOwnerEnvelope },
      acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        ...priorKey.runCrypto, randomBytes,
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId }, acceptedSnapshot: accepted,
      })) };
    let writes = 0;
    let admitted = '';
    let admittedKeys: unknown;
    const reads: string[] = [];
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') {
        if (operation.prepareAdmission) return { run: null, keyCensus: { ...census, runId: operation.runId } };
        reads.push(operation.runId);
        if (operation.runId === runId) return original;
        throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      }
      if (operation.operation === 'invocations.list') { reads.push('invocations.list'); return { invocations: [] }; }
      if (operation.operation === 'run-key.census') return { ...census, runId: operation.runId };
      if (operation.operation === 'admit') {
        writes++; admitted = String(operation.acceptedEnvelope); admittedKeys = operation.recipientKeyEnvelopes;
        return { ...runSnapshot(), kind: 'created' };
      }
      throw new Error('unexpected_storage_operation');
    } }),
      resolveEncryption: async () => encryption, randomBytes,
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    const request = { actionId: 'workflow.run.start' as const, input: WorkflowRunStartRequestV1Schema.parse({
      runId: '22222222-2222-4222-8222-222222222222', source: { kind: 'inline', definition: rounds,
        replay: { runId, intent: 'another_round', ...(consent === undefined ? {} : { costConsent: consent }) } },
    }), context: { surface: 'ui' as const, authority: 'present_user' as const, callerPermissionMode: 'default', serverId: 'home',
      externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } } };
    await expect(owner.execute(request)).resolves.toMatchObject({ admission: 'created' });
    expect(writes).toBe(1);
    expect(reads).toEqual([runId]);
    const admittedOwnerEnvelope = WorkflowRunRecipientKeyEnvelopesV1Schema.parse(admittedKeys)
      .find(row => row.recipientAccountId === 'account-1')?.encryptedDataKey ?? null;
    const admittedKey = await resolveWorkflowRunDataKeyV1({ encryption,
      census: { ...census, dataEncryptionKey: admittedOwnerEnvelope, callerDataEncryptionKey: admittedOwnerEnvelope } });
    if (admittedKey.kind !== 'available') throw new Error('admitted_key_unavailable');
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...admittedKey.encryption.runCrypto,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: request.input.runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(admitted) });
    expect(opened).toMatchObject({ kind: 'available', content: { metadata: { title: 'Code review · Repository' }, inputs: { reviewInput,
      runPointer: { references: [request.input.runId, 'stable'] },
      previousRoundContext: { runId },
    } } });
    if (opened.kind !== 'available') throw new Error('admitted_snapshot_unavailable');
    expect(opened.content.inputs.previousRoundContext).not.toHaveProperty('costConsent');
  });
  it('admits a new Document round using the current edition opened by the requester', async () => {
    const oldSubject = { kind: 'document' as const, artifactId: 'notes', bodyVersion: 1 };
    const newSubject = { ...oldSubject, bodyVersion: 3 };
    const oldEdition = { ref: { kind: 'doc' as const, artifactId: oldSubject.artifactId, serverId: 'home' },
      revision: { headerVersion: 1, bodyVersion: 1 }, title: 'Release notes', markdown: 'Previous text.' };
    const newEdition = { ...oldEdition, revision: { headerVersion: 1, bodyVersion: 3 }, markdown: 'Current text.' };
    const program = buildReviewStepsWorkflowV1(ReviewStartInputSchema.parse({
      scope: 'document', subject: oldSubject, instructions: 'Review.', reviewers: [
        { kind: 'engine', engineId: 'codex' }, { kind: 'engine', engineId: 'opencode' },
      ],
    }), { reviewId: 'document-review', roundOrdinal: 1 }, undefined, undefined, undefined, oldEdition.title, oldEdition);
    const effects = {
      resolveTargetAvailability: async () => true,
      readActionContract: async (id: string) => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
    };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
      definition: program.definition, admission: { kind: 'user' }, effects,
      context: {
        source: { kind: 'inline' }, inputs: program.inputs, machineId: 'machine-a', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct', originSessionId: 'origin-1', reviewRoundAdmitted: true },
        authorization: { principal: { kind: 'host' } },
      },
    });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const original = { ...runSnapshot(), run: { ...runSnapshot().run, state: 'succeeded' },
      acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId }, acceptedSnapshot: accepted.snapshot,
      })) };
    let admitted = '';
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') {
        if (operation.runId === runId) return original;
        throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      }
      if (operation.operation === 'invocations.list') return { invocations: [] };
      if (operation.operation === 'admit') {
        admitted = String(operation.acceptedEnvelope);
        return { ...runSnapshot(), kind: 'created' };
      }
      throw new Error('unexpected_storage_operation');
    } }),
      resolveMaterializationContext: async () => ({ effects }),
      prepareWorkspace: async ({ projectTarget: { sessionPlacement, ...project } }) => ({
        ok: true, workspaceTarget: { project: { ...project, checkoutRootPath: project.directory }, ...(sessionPlacement ? { sessionPlacement } : {}) },
      }),
    });
    const request = { actionId: 'workflow.run.start' as const, input: WorkflowRunStartRequestV1Schema.parse({
      runId: '22222222-2222-4222-8222-222222222222', source: { kind: 'inline', definition: program.definition,
        replay: { runId, intent: 'another_round' } },
    }), context: { surface: 'ui' as const, authority: 'present_user' as const, callerPermissionMode: 'default', serverId: 'home',
      externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a' } },
      readReviewDocumentEdition: async (request: Readonly<{ artifactId: string; bodyVersion?: number }>) => {
        expect(request).toEqual({ artifactId: oldSubject.artifactId });
        return { ok: true as const, subject: newSubject, edition: newEdition };
      },
    };
    await expect(owner.execute(request)).resolves.toMatchObject({ admission: 'created' });
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: request.input.runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(admitted) });
    expect(opened).toMatchObject({ kind: 'available', content: { inputs: { reviewInput: { subject: newSubject } } } });
    expect(JSON.stringify(opened)).toContain(newEdition.markdown);
    expect(JSON.stringify(opened)).not.toContain(oldEdition.markdown);
  });
  it('reuses accepted placement for a Machine-only reviewer retry and carries the selected reviewers', async () => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const rounds = { ...definition, inputs: [
      { name: 'reviewInput', valueType: 'json' as const, required: false },
      { name: 'previousRoundContext', valueType: 'json' as const, required: false },
    ], blocks: [{ kind: 'parallel' as const, id: 'step-1', name: 'Review the code', failurePolicy: 'collect_outcomes' as const,
      // A reviewer that can be asked again alone.
      branches: [{ id: 'branch-work', blocks: [{ ...definition.blocks[0]!, onlyWhen: { kind: 'exists' as const,
        value: { kind: 'input' as const, name: 'reviewInput' } } }] }] }] };
    const reviewInput = { scope: 'repository', instructions: 'Review.', profileId: 'paid-profile',
      profileSourceCustody: { kind: 'development', registeredRootId: 'paid-root' },
      acceptCharge: true, engines: { paid: { acceptCharge: true, effort: 'high' } }, reviewers: [
      { kind: 'engine', engineId: 'paid', options: { acceptCharge: true, effort: 'high' } },
      { kind: 'engine', engineId: 'free', profileId: 'free-profile',
        profileSourceCustody: { kind: 'development', registeredRootId: 'free-root' }, options: { effort: 'low' } },
    ] };
    const accepted = WorkflowAcceptedSnapshotV1Schema.parse({ ...acceptedSnapshotResult.snapshot,
      definition: rounds, authoredDefinition: rounds, inputs: { reviewInput } });
    const original = { ...runSnapshot(), run: { ...runSnapshot().run, state: 'succeeded' },
      acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId }, acceptedSnapshot: accepted,
      })) };
    let writes = 0;
    let admitted = '';
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') {
        if (operation.runId === runId) return original;
        throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      }
      if (operation.operation === 'invocations.list') return { invocations: [] };
      if (operation.operation === 'admit') { writes++; admitted = String(operation.acceptedEnvelope); return { ...runSnapshot(), kind: 'created' }; }
      throw new Error('unexpected_storage_operation');
    } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    const request = { actionId: 'workflow.run.start' as const, input: WorkflowRunStartRequestV1Schema.parse({
      runId: '22222222-2222-4222-8222-222222222222', source: { kind: 'inline', definition: rounds,
        replay: { runId, intent: 'another_round', reviewerIds: [definition.blocks[0]!.id] } },
    }), context: { surface: 'ui' as const, authority: 'present_user' as const, callerPermissionMode: 'default', serverId: 'home',
      externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a' } } };
    await expect(owner.execute({ ...request, context: { ...request.context,
      externalActionTarget: { kind: 'machine', machineId: 'other-machine' },
    } })).rejects.toMatchObject({ code: 'target_unavailable', details: { reason: 'target_binding_mismatch' } });
    expect(writes).toBe(0);
    await expect(owner.execute(request)).resolves.toMatchObject({ admission: 'created' });
    expect(writes).toBe(1);
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: request.input.runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(admitted) });
    expect(opened).toMatchObject({ kind: 'available', content: { workspaceTarget: accepted.workspaceTarget, inputs: { reviewInput,
      previousRoundContext: { reviewerIds: [definition.blocks[0]!.id] },
    } } });
  });
  it.each(['succeeded', 'cancelled', 'interrupted'] as const)('starts Another round from a %s source with accepted inputs and durable outcomes, and rejoins the same new Run', async state => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const discussion = { discussion: { serverId: 'home', discussionId: 'discussion-1' }, messageId: 'question-1', throughSeq: 7 };
    const roundDefinition = { ...definition, inputs: [
      { name: 'question', valueType: 'string' as const, required: true },
      { name: 'participants', valueType: 'json' as const, required: true },
      { name: 'previousRoundContext', valueType: 'json' as const, required: false },
    ], blocks: definition.blocks.map(block => block.kind === 'step'
      ? { ...block, input: [{ kind: 'input' as const, name: 'previousRoundContext' }] } : block) };
    const originalAccepted = WorkflowAcceptedSnapshotV1Schema.parse({ ...acceptedSnapshotResult.snapshot,
      authoredDefinition: roundDefinition, definition: roundDefinition,
      origin: { ...acceptedSnapshotResult.snapshot.origin, discussion },
      inputs: { question: 'What should we do?', participants: ['original-session', 'original-model'] },
      authorization: { ...acceptedSnapshotResult.snapshot.authorization,
        principal: { kind: 'session', sessionId: 'retired-starter' } },
    });
    const original = { ...runSnapshot(), run: { ...runSnapshot().run, state },
      acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
        acceptedSnapshot: originalAccepted,
      })) };
    const nextId = '22222222-2222-4222-8222-222222222222';
    const root = storedRootInvocation(original);
    const rows = ['completed', 'failed'].map((lifecycle, ordinal) => {
      const id = ordinal === 0 ? '33333333-3333-4333-8333-333333333333' : '44444444-4444-4444-8444-444444444444';
      const index = { id, runId, sequence: String(ordinal + 1), parentRecordId: root.index.id, memberOrdinal: String(ordinal),
        attempt: '0', contentRevision: '1', lifecycle, createdAt: original.run.createdAt, updatedAt: original.run.updatedAt };
      const progress = { kind: 'happier.workflow-progress.v1' as const, blockKind: 'step' as const,
        invocationPath: { blockId: 'work', scope: [] }, attempt: '0', logicalInvocationRecordId: id,
        ...(ordinal === 0 ? { result: { answer: 'Previous answer', pass: false } } : { reason: { code: 'target_unavailable' } }) };
      return { index, progress, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId: id,
          sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: '0' }, progress,
      })) };
    });
    let committed: ReturnType<typeof runSnapshot> | undefined;
    let writes = 0;
    let priorContext: 'available' | 'revoked' | 'misbound' = 'available';
    let targetAvailable = true;
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') {
        if (operation.runId === runId) return original;
        if (committed && operation.runId === nextId) return committed;
        throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      }
      if (operation.operation === 'invocations.list') {
        if (operation.runId !== runId) return { invocations: [] };
        if (priorContext === 'revoked') throw Object.assign(new Error('run_access_denied'), { code: 'run_access_denied' });
        const page = operation.cursor ? [rows[1]!] : [root, rows[0]!];
        return { invocations: page.map(row => row.index), parentRevision: 1, keyCensus: original.keyCensus,
          ...(operation.cursor ? {} : { nextCursor: 'second-page' }),
          progressEnvelopesByInvocationId: Object.fromEntries(page.map(row => [row.index.id, priorContext === 'misbound'
            ? rows.find(candidate => candidate !== row)!.contentEnvelope : row.contentEnvelope])) };
      }
      if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
      if (committed) throw Object.assign(new Error('already_admitted'), { code: 'currentness_conflict', status: 409 });
      writes++;
      committed = { ...runSnapshot(), run: { ...runSnapshot().run, id: nextId },
        keyCensus: { ...runSnapshot().keyCensus, runId: nextId }, acceptedEnvelope: String(operation.acceptedEnvelope) };
      return { kind: 'created', run: committed.run };
    } }), resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => targetAvailable } }),
      resolveDiscussionOrigin: async () => discussion,
      // The current person can still read this historical Run. A new start is
      // admitted as that person, not under its retired original starter.
      isAcceptedAuthorizationCurrent: async ({ authorization }) => authorization.principal.kind === 'host',
    });
    const input = WorkflowRunStartRequestV1Schema.parse({ runId: nextId, source: { kind: 'inline',
      definition: { blocks: ['This carrier is not execution authority'] }, replay: { runId, intent: 'another_round' } } });
    const context = { surface: 'voice' as const, authority: 'present_user' as const, callerPermissionMode: 'default', serverId: 'home',
      externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } };
    await expect(owner.execute({ actionId: 'workflow.run.start', input, context })).resolves.toMatchObject({ admission: 'created' });
    const opened = await owner.execute({ actionId: 'workflow.run.get', input: { runId: nextId }, context });
    expect(opened).toMatchObject({ acceptedContext: { origin: { discussion }, inputs: {
      ...originalAccepted.inputs, previousRoundContext: { runId, state, outcomes: rows.map(({ index, progress }) => ({
        invocationRecordId: index.id, attempt: '0', blockId: 'work', lifecycle: index.lifecycle,
        ...(progress.result ? { result: progress.result } : { reason: progress.reason }),
      })) },
    }, materializedLeaves: originalAccepted.materializedLeaves } });
    await expect(owner.execute({ actionId: 'workflow.run.start', input, context })).resolves.toMatchObject({ admission: 'existing' });
    expect(writes).toBe(1);
    await expect(owner.execute({ actionId: 'workflow.run.start', input: { ...input,
      inputs: { ...originalAccepted.inputs, participants: ['silently-substituted'] } }, context }))
      .rejects.toMatchObject({ code: 'invalid_input' });
    const another = { ...input, runId: '55555555-5555-4555-8555-555555555555' };
    priorContext = 'revoked';
    await expect(owner.execute({ actionId: 'workflow.run.start', input: another, context }))
      .rejects.toMatchObject({ code: 'run_access_denied' });
    priorContext = 'misbound';
    await expect(owner.execute({ actionId: 'workflow.run.start', input: another, context }))
      .rejects.toMatchObject({ code: 'content_unavailable' });
    priorContext = 'available';
    targetAvailable = false;
    await expect(owner.execute({ actionId: 'workflow.run.start', input: another, context }))
      .rejects.toMatchObject({ code: 'target_unavailable' });
    expect(writes).toBe(1);
  });

  it.each([false, true])('refuses a replay under current Agent-start policy before admitting another Run (parent stamped: %s)', async stamped => {
    let writes = 0;
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get' && operation.runId === runId) return runSnapshot();
      if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      writes += 1;
      throw new Error('denied_replay_must_not_write');
    } }), resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      resolveAgentStartContext: async () => ({ caller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine-a', directory: '/repo', configuration: {
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.other', localId: 'other' } }, permissionMode: 'default' } },
        roles: {}, callerPermissionCeiling: 'default', ledSubtreeSessionIds: [], workDepthLimit: 4 }),
    });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({
      runId: '22222222-2222-4222-8222-222222222222', source: { kind: 'inline', definition, replay: { runId } },
    }), context: { surface: 'agent', authority: 'account_automation', callerPermissionMode: 'default',
      defaultSessionId: 'origin-1', actionCaller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 },
      ...(stamped ? { executionRunWorkflowRunId: 'parent-run', agentStartWorkDepth: 0,
        actionCaller: { kind: 'workflowRun' as const, runId: 'parent-run', authorization: {
          principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const } } } : {}),
      sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({ allowBackendTargetOverride: false }),
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } },
    } })).rejects.toMatchObject({ code: 'definition_exceeds_authority', details: { cause: {
      code: 'policy_denied_field', field: 'agentTarget' } } });
    expect(writes).toBe(0);
  });
  it.each(['direct', 'prepare_approval', 'replay_approval'] as const)(
    'applies Agent-start admission to a Run edit at the right boundary (%s)', async mode => {
    const snapshot = runSnapshot();
    const [work] = definition.blocks;
    if (work?.kind !== 'step' || !definition.defaults.agentTarget) throw new Error('Missing agent step fixture');
    const changed = { ...definition, blocks: [{ ...work, execution: { modelSelection: {
      v: 1 as const, updatedAt: 0, ref: { agentTargetKey: 'happier.agent.test/test', providerConnectionId: null, modelId: 'other-model' },
    } } }] };
    let submitted: unknown;
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') return snapshot;
        if (operation.operation === 'run-revisions.read') return 'recordId' in operation.selector ? { revisionRecord: null } : { revisionRecords: [] };
        if (operation.operation === 'run-revisions.submit') {
          submitted = operation.revisionRecord;
          return { kind: 'accepted', revision: 1 };
        }
        throw new Error('unexpected_storage_operation');
      } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      resolveAgentStartContext: async () => ({
        caller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine-a', directory: '/repo',
          configuration: { agentTarget: definition.defaults.agentTarget, permissionMode: 'default' } },
        roles: {}, callerPermissionCeiling: 'default', ledSubtreeSessionIds: [], workDepthLimit: 4,
      }),
    });
    const request = { actionId: 'workflow.run.update', input: {
      runId, requestId: 'new-model', expectedRevision: 0, definition: changed,
    }, context: { surface: 'agent', authority: 'account_automation', callerPermissionMode: 'default',
      defaultSessionId: 'origin-1',
      sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({ allowModelOverride: false }),
    } } as const;
    const prepare = (context: ActionExecutorContext) => prepareApprovalRequest({
      ...request, context, actionArgs: request.input, deps: {
        workflowAction: Object.assign(async () => { throw new Error('Expected preparation only'); }, {
          prepareRunUpdateApproval: owner.prepareRunUpdateApproval,
        }),
      },
    });
    if (mode === 'replay_approval') {
      const review = await prepare({
        ...request.context,
        sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({ allowModelOverride: true }),
      });
      if (!review || 'ok' in review) throw new Error('Expected approval preview');
      const revision = readWorkflowRunUpdateApprovalRevision(request.actionId, review.preview);
      expect(revision).toBeDefined();
      expect(review.actionArgs).toEqual(request.input);
      expect(submitted).toBeUndefined();
      await expect(owner.execute({ ...request, context: { ...request.context, approvedActionReplay: {
        artifactId: 'approved-edit', workflowRunUpdateRevision: revision,
      } } })).resolves.toEqual({ kind: 'accepted', revision: 1 });
      expect(submitted).toEqual(revision);
      return;
    }
    const result = mode === 'direct' ? owner.execute(request) : prepare(request.context);
    await expect(result).rejects.toMatchObject({ code: 'definition_exceeds_authority', details: { cause: {
      code: 'policy_denied_field', field: 'modelSelection',
    } } });
    expect(submitted).toBeUndefined();
  });

  it('admits a portable workflow role through the same inline start producer', async () => {
    let committed: ReturnType<typeof runSnapshot> | undefined;
    const portableDefinition = { version: 1 as const, inputs: [], defaults: { roleId: 'portable_builder' },
      blocks: definition.blocks,
      roles: [{ roleId: 'portable_builder', name: 'Portable Builder', instructions: roleInstructionsFromTextV1('Build carefully'),
        runsAs: { kind: 'session' as const }, engine: { agentTargetKey: 'happier.agent.test/test' } }],
    };
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') {
        if (!committed) throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        return committed;
      }
      if (operation.operation === 'admit') {
        committed = { ...runSnapshot(), acceptedEnvelope: String(operation.acceptedEnvelope) };
        return { kind: 'created', run: committed.run };
      }
      if (operation.operation === 'invocations.list') return { invocations: [] };
      throw new Error('unexpected_storage_operation');
    } }), prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });
    await owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition: portableDefinition } }),
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default', externalActionTarget: { kind: 'machine', machineId: 'machine-a',
        project: { machineId: 'machine-a', directory: '/repo' } } } });
    const opened = await owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: { surface: 'ui', authority: 'present_user' } });
    expect(opened).toMatchObject({ acceptedContext: { materializedLeaves: [{ role: { name: 'Portable Builder' } }] } });
  });
  it('opens the accepted role overrides and per-step targets without re-resolving them', async () => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const roleOverrides = [{ roleId: 'builder', runsAs: { kind: 'background_run' as const, intent: 'delegate' as const } }];
    const accepted = { ...acceptedSnapshotResult.snapshot, roleOverrides };
    const snapshot = { ...runSnapshot(), acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(
      sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId }, acceptedSnapshot: accepted }),
    ) };
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') return snapshot;
      if (operation.operation === 'invocations.list') return { invocations: [] };
      throw new Error('unexpected_storage_operation');
    } }));
    const opened = await owner.execute({ actionId: 'workflow.run.get', input: { runId },
      context: { surface: 'ui', authority: 'present_user' } });
    expect(opened).toMatchObject({ acceptedContext: {
      roleOverrides, materializedLeaves: accepted.materializedLeaves,
    } });
  });
  it.each([
    { saved: 'the owner', savedBy: 'account-1', steps: undefined },
    { saved: 'another person', savedBy: 'guest', steps: { kind: 'own_machine' } },
    { saved: 'nobody we know', savedBy: null, steps: { kind: 'own_machine' } },
    { saved: 'the owner, as was the one inside it', savedBy: 'account-1', inside: 'account-1', steps: undefined },
    { saved: 'the owner, with one inside it by another person', savedBy: 'account-1', inside: 'guest', steps: { kind: 'own_machine' } },
    { saved: 'the owner, with a Project file inside it', savedBy: 'account-1', inside: null, steps: { kind: 'own_machine' } },
  ])('lets a guest start a Workflow whose steps go where its owner sent them, when it was saved by $saved', async ({ savedBy, inside, steps }) => {
    const author = (accountId: string | null) => accountId === null ? null : { kind: 'person' as const, accountId };
    let committed: ReturnType<typeof runSnapshot> | undefined;
    const base = ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') {
        if (!committed) throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        return committed;
      }
      if (operation.operation === 'invocations.list') return { invocations: [] };
      if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
      committed = { ...runSnapshot(), acceptedEnvelope: String(operation.acceptedEnvelope) };
      return { kind: 'created', run: committed.run };
    } });
    const owner = createWorkflowAccountRunActionOwner({ ...base,
      definitions: { get: async input => ({ ...await base.definitions.get(input), savedBy: author(savedBy),
        ...(inside === undefined ? {} : { definition: { version: 1, inputs: [], defaults: {}, blocks: [
          { kind: 'workflow' as const, id: 'child', workflowRef: '22222222-2222-4222-8222-222222222222', input: {} }] } }) }) },
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
        machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
        readWorkflowDefinition: async () => ({ definition, savedBy: author(inside ?? null) }) } }),
      resolveAgentStartContext: async () => ({ caller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine-a', directory: '/repo' }, roles: {}, callerPermissionCeiling: 'default',
        ledSubtreeSessionIds: [], workDepthLimit: 4 }),
    });
    await owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({ runId,
      source: { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 } } }),
      context: { surface: 'agent', authority: 'account_automation', callerPermissionMode: 'default', serverId: 'home',
        runtimeAccountId: 'account-1', defaultSessionId: 'origin-1', defaultSessionMachineId: 'machine-a',
        actionCaller: { kind: 'session', sessionId: 'origin-1', starterDepth: 0, turnDepth: 0 },
        actionRequestAttributionV1: { requestRef: 'message', requester: { serverId: 'home', accountId: 'guest' },
          persona: { serverId: 'home', sessionId: 'origin-1' }, origin: null },
        sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({}),
        externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } } });
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      envelope: parseWorkflowStoredContentEnvelopeV1(committed!.acceptedEnvelope)!,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId } });
    if (opened.kind !== 'available') throw new Error('accepted_snapshot_unavailable');
    expect(opened.content.authorization.machineDriveReach).toEqual(steps);
  });
  it('retains an accepted Session principal without tying the Run to origin liveness', async () => {
    let committed: ReturnType<typeof runSnapshot> | undefined;
    let originExists = true;
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async (operation) => {
        if (operation.operation === 'get') {
          if (!committed) throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
          return committed;
        }
        if (operation.operation === 'invocations.list') return { invocations: [] };
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        committed = { ...runSnapshot(), acceptedEnvelope: String(operation.acceptedEnvelope) };
        return { kind: 'created', run: committed.run };
      } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: {
        machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      resolveAgentStartContext: async () => originExists ? { caller: {
        kind: 'session', sessionId: 'caller-session', starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine-a', directory: '/repo', configuration: {
          agentTarget: definition.defaults!.agentTarget!, permissionMode: 'default' } },
        roles: {}, callerPermissionCeiling: 'default', ledSubtreeSessionIds: [], workDepthLimit: 4 } : null,
    });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: { runId, source: { kind: 'inline',
      definition } },
      context: { surface: 'agent', authority: 'account_automation', callerPermissionMode: 'default',
        sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({}),
        actionCaller: { kind: 'session', sessionId: 'caller-session', starterDepth: 0, turnDepth: 0 }, defaultSessionId: 'caller-session',
        externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } },
    })).resolves.toMatchObject({ admission: 'created' });
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      envelope: parseWorkflowStoredContentEnvelopeV1(committed!.acceptedEnvelope)!,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId } });
    if (opened.kind !== 'available') throw new Error('accepted_snapshot_unavailable');
    expect(opened.content.authorization).toMatchObject({ principal: { kind: 'session', sessionId: 'caller-session' } });
    originExists = false;
    await expect(owner.execute({ actionId: 'workflow.run.get', input: { runId },
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'default' } }))
      .resolves.toMatchObject({ run: { id: runId } });
  });
  it.each(['agent', 'ui'] as const)('admits a Wait-only %s run without an Agent leaf and stamps its actual Run depth', async (surface) => {
    let writes = 0;
    let runDepth = 1;
    let envelope: unknown;
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async (operation) => {
        if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        envelope = operation.acceptedEnvelope;
        writes += 1;
        return { kind: 'created', run: runSnapshot().run };
      } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      resolveAgentStartContext: async () => ({ caller: { kind: 'originless', runId: 'calling-run', runDepth },
        baseline: { machineId: 'machine-a', directory: '/repo' },
        roles: {}, callerPermissionCeiling: 'safe-yolo', ledSubtreeSessionIds: [], workDepthLimit: 4 }),
    });
    const args = { actionId: 'workflow.run.start' as const, input: { runId, source: { kind: 'inline' as const, definition: {
      version: 1, blocks: [{ kind: 'wait', id: 'wait', document: { text: 'Choose', references: [], attachments: [] } }],
    } } }, context: { surface, ...(surface === 'ui' ? { authority: 'present_user' as const } : {}), callerPermissionMode: 'safe-yolo' as const,
      externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } } };
    await expect(owner.execute(args)).resolves.toMatchObject({ admission: 'created' });
    expect(writes).toBe(1);
    expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      envelope: parseWorkflowStoredContentEnvelopeV1(envelope),
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId } }))
      .toMatchObject({ kind: 'available', content: { workDepth: surface === 'agent' ? 2 : 0,
        materializedLeaves: [{ kind: 'wait' }] } });
    runDepth = 4;
    if (surface === 'agent') {
      await expect(owner.execute(args)).rejects.toMatchObject({ code: 'work_depth_exceeded' });
      expect(writes).toBe(1);
    } else await expect(owner.execute(args)).resolves.toMatchObject({ admission: 'created' });
  });

  it('records boundary Resume without opening encrypted content or checking private authority', async () => {
    const calls: string[] = [];
    const resumed = { ...runSnapshot().run, state: 'queued' as const, revision: 4 };
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async (operation) => {
        calls.push(String(operation.operation));
        if (operation.operation !== 'resume') throw new Error('key_free_resume_cannot_read_private_content');
        return { run: resumed, intent: 'resumed' };
      } }),
      resolveEncryption: async () => { throw new Error('encrypted_run_key_not_available'); },
      isAcceptedAuthorizationCurrent: async () => { throw new Error('worker_checks_private_authority'); },
    });
    const input = { mode: 'boundary', runId, expectedRevision: 3 } as const;
    const result = await owner.execute({ actionId: 'workflow.run.resume', input,
      context: { surface: 'ui', authority: 'present_user' } });
    expect(result).toEqual({ run: resumed, intent: 'resumed' });
    expect(projectSessionAllowedOutcome(getActionSpec('workflow.run.resume'), {
      ok: true, allowedInSession: true, result,
    }, input)).toBe('done');
    expect(calls).toEqual(['resume']);
  });

  it('preserves the typed Can-edit refusal from key-free boundary Resume', async () => {
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async (operation) => {
      if (operation.operation !== 'resume') throw new Error('key_free_resume_cannot_read_private_content');
      throw Object.assign(new Error('run_access_denied'), { response: { status: 403, data: { error: 'run_access_denied' } } });
    } }));
    await expect(owner.execute({ actionId: 'workflow.run.resume',
      input: { mode: 'boundary', runId, expectedRevision: 3 },
      context: { surface: 'ui', authority: 'present_user' } })).rejects.toMatchObject({ code: 'run_access_denied' });
  });

  it.each([
    { target: { kind: 'machine' as const, machineId: 'machine-a' }, allowed: true },
    { target: { kind: 'machine' as const, machineId: 'machine-b' }, allowed: false },
    { target: { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } }, allowed: true },
    { target: { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/other' } }, allowed: false },
  ])('enforces resource restrictions when resuming an approval-paused Run ($target)', async ({ target, allowed }) => {
    let resumed = false;
    const snapshot = runSnapshot();
    snapshot.run = { ...snapshot.run, state: 'paused', revision: 6,
      availability: { ...snapshot.run.availability, pause: false, resumeBoundary: true } };
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get') return 'project' in target ? snapshot : { ...snapshot, acceptedEnvelope: 'unreadable' };
        if (operation.operation === 'resume') { resumed = true; return { run: { ...snapshot.run, state: 'queued' }, intent: 'resumed' }; }
        throw new Error('unexpected_storage_operation');
      } }),
      ...(!('project' in target) ? { resolveEncryption: async (): Promise<never> => { throw new Error('key_free_resume_must_not_resolve_keys'); } } : {}),
    });
    const result = owner.execute({ actionId: 'workflow.run.resume', input: { mode: 'boundary', runId, expectedRevision: 6 },
      context: { surface: 'ui', authority: 'present_user', externalActionTarget: target } });
    if (allowed) await expect(result).resolves.toMatchObject({ intent: 'resumed' });
    else await expect(result).rejects.toMatchObject({ code: 'target_unavailable' });
    expect(resumed).toBe(allowed);
  });

  it.each([
    Object.assign(new Error('run_access_denied'), { code: 'run_access_denied' }),
    Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' }),
    new Error('preferences_unavailable'),
  ])('preserves the originating report-policy read failure: %s', async (failure) => {
    const execute = vi.fn<WorkflowAccountRunActionDeps['storage']['execute']>(async () => {
      throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
    });
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      resolveRunReportPolicy: async () => { throw failure; },
    });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: { runId,
      source: { kind: 'inline', definition }, onComplete: { kind: 'originating_session' } },
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo', defaultSessionId: 'origin-1',
        externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } },
    })).rejects.toBe(failure);
    expect(execute.mock.calls.every(([operation]) => operation.operation === 'get')).toBe(true);
  });

  it.each([
    { surface: 'agent', authority: 'account_automation', originSessionId: 'origin-1', explicit: false, delivery: true },
    { surface: 'agent', authority: 'present_user', originSessionId: 'origin-1', explicit: false, delivery: false },
    { surface: 'ui', authority: 'present_user', originSessionId: 'origin-1', explicit: false, delivery: false },
    { surface: 'ui', authority: 'present_user', originSessionId: 'origin-1', explicit: false, delivery: true, approvedSessionId: 'origin-1' },
    { surface: 'ui', authority: 'present_user', originSessionId: 'origin-1', explicit: false, delivery: false, approvedSessionId: 'another-session' },
    { surface: 'ui', authority: 'present_user', originSessionId: 'origin-1', explicit: true, delivery: true },
    { surface: 'agent', authority: 'account_automation', originSessionId: undefined, explicit: false, delivery: false },
    // A Workflow's step starts as an Agent too, but the Session's own Agent didn't ask for it.
    { surface: 'agent', authority: 'account_automation', originSessionId: 'origin-1', explicit: false, delivery: false, step: true },
    { surface: 'agent', authority: 'account_automation', originSessionId: 'origin-1', explicit: true, delivery: true, step: true },
  ] as const)('normalizes direct origin delivery once for $surface/$authority/$explicit/$originSessionId/step $step and rejoin', async (scenario) => {
    let committed: ReturnType<typeof runSnapshot> | undefined;
    let writes = 0;
    let deliveryRequest: unknown;
    const readReportPolicy = vi.fn(async () => ({ preset: 'quiet' as const }));
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async (operation) => {
        if (operation.operation === 'get') {
          if (!committed) throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
          return committed;
        }
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        writes += 1;
        deliveryRequest = operation.resultDelivery;
        committed = { ...runSnapshot(), acceptedEnvelope: String(operation.acceptedEnvelope) };
        return { kind: 'created', run: committed.run };
      } }),
      resolveRunReportPolicy: readReportPolicy,
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      resolveAgentStartContext: async () => ({ caller: { kind: 'originless', runId, runDepth: 0,
        ...(scenario.originSessionId ? { runOriginSessionId: scenario.originSessionId } : {}) },
        baseline: { machineId: 'machine-a', directory: '/repo', configuration: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } }, permissionMode: 'default' } },
        roles: {}, callerPermissionCeiling: 'safe-yolo', ledSubtreeSessionIds: [], workDepthLimit: 4 }),
    });
    const args = { actionId: 'workflow.run.start' as const,
      input: { runId, source: { kind: 'inline' as const, definition },
        ...(scenario.explicit ? { onComplete: { kind: 'originating_session' as const } } : {}) },
      context: { surface: scenario.surface, authority: scenario.authority, callerPermissionMode: 'safe-yolo',
        ...('approvedSessionId' in scenario ? { approvedActionReplay: { origin: {
          authority: 'account_automation' as const, surface: 'agent' as const, accountId: 'account-1',
          caller: { kind: 'session' as const, sessionId: scenario.approvedSessionId },
        } } } : {}),
        ...('step' in scenario ? { actionCaller: { kind: 'workflowRun' as const, runId: 'parent-run', authorization: {
          principal: { kind: 'host' as const }, admittedPermissionCeiling: 'safe-yolo' as const } } } : {}),
        ...(scenario.originSessionId ? { defaultSessionId: scenario.originSessionId } : {}),
        externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } } };
    await expect(owner.execute(args)).resolves.toMatchObject({ admission: 'created' });
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      envelope: parseWorkflowStoredContentEnvelopeV1(committed!.acceptedEnvelope)!,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId } });
    if (opened.kind !== 'available') throw new Error('accepted_snapshot_unavailable');
    expect(opened.content).toMatchObject({ startedBy: 'step' in scenario
      || ('approvedSessionId' in scenario && scenario.delivery) ? 'agent' : 'user' });
    const acceptedDelivery = 'resultDelivery' in opened.content ? opened.content.resultDelivery : undefined;
    expect(acceptedDelivery).toEqual(scenario.delivery
      ? { kind: 'originating_session', originSessionId: scenario.originSessionId, reportPolicy: { preset: 'quiet' } } : undefined);
    expect(deliveryRequest).toEqual(scenario.delivery ? { kind: 'originating_session' } : undefined);
    await expect(owner.execute(args)).resolves.toMatchObject({ admission: 'existing' });
    expect(writes).toBe(1);
    expect(readReportPolicy).toHaveBeenCalledTimes(scenario.delivery ? 1 : 0);
  });

  it.each(['restore_action', 'restore_sandbox', 'retry_action', 'restore_parallel', 'restore_parallel_inherited', 'restore_denied', 'restore_cancelled', 'restore_unknown',
    'retry_rejoin_unavailable', 'restore_rejoin_unavailable', 'retry_rejoin_cancelled', 'restore_rejoin_cancelled',
    'retry_token_start', 'retry_assistant_start', 'restore_token_start', 'restore_assistant_start'] as const)(
    'preserves non-Agent recovery outcomes and response-loss causes (%s)', async testCase => {
    const runSandbox = testCase === 'restore_sandbox';
    const rejoinFailure = testCase.includes('_rejoin_');
    const restoreFailure = testCase === 'restore_denied' || testCase === 'restore_cancelled' || testCase === 'restore_unknown';
    const scenario = testCase.startsWith('retry_') ? 'retry_action' : testCase.startsWith('restore_parallel') ? 'restore_parallel' : 'restore_action';
    const inherited = testCase === 'restore_parallel_inherited';
    const failure = testCase.endsWith('_cancelled') ? Object.assign(new Error('cancelled'), { name: 'AbortError' })
      : testCase === 'restore_denied' ? Object.assign(new Error('run_access_denied'), { code: 'run_access_denied' })
      : testCase === 'restore_unknown' ? new Error('restore_observation_failed')
      : Object.assign(new Error('storage_unavailable'), { code: 'storage_unavailable' });
    const snapshot = runSnapshot();
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
      definition: validateWorkflowDefinition({ version: 1, inputs: [], defaults: scenario === 'restore_parallel'
        ? { workspace: { kind: 'new_worktree', source: { kind: 'original' } } } : {},
        blocks: scenario === 'restore_parallel'
          ? [{ kind: 'action', id: 'boundary', actionId: 'machines.command.run', input: { command: { kind: 'literal', value: 'pwd' } } },
            { kind: 'parallel', id: 'work', maxConcurrent: 1, failurePolicy: 'collect_outcomes', branches: [{ id: 'branch', blocks: [
            ...(inherited ? [{ kind: 'action' as const, id: 'done', actionId: 'machines.command.run', input: { command: { kind: 'literal' as const, value: 'pwd' } } }] : []),
            { kind: 'action', id: 'command', actionId: 'machines.command.run', input: { command: { kind: 'literal', value: 'pwd' } } },
          ] }] }]
          : [{ kind: 'action', id: 'work', actionId: 'machines.command.run', input: { command: { kind: 'literal', value: 'pwd' } } }] }).normalizedDefinition!,
      context: {
        source: { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: null },
        inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' },
          ...(runSandbox ? { sessionPlacement: { kind: 'machine', target: { serverId: 'home', machineId: 'machine-a' },
            configuredSandbox: { kind: 'sandbox', configuredSandboxId: 'development', lifecycle: 'shared-kept',
              provisioner: { pluginId: 'test.sandbox', localId: 'local' }, presetId: 'development' },
          } } : {}) },
        origin: { kind: 'direct', originSessionId: 'origin-1' }, authorization: !testCase.endsWith('_start') ? { principal: { kind: 'host' } } : {
          principal: { kind: 'api', accountId: 'account-1', principalId: 'account-1', credentialId: 'token-1' },
          ...(testCase.endsWith('_assistant_start') ? { sourceAuthority: { mediatorPluginId: 'com.happier.assistant', sourceRef: 'message-1',
            sourceRevisionOrEpoch: '1', remoteApprovalMaxScope: 'request' as const } } : {}) },
      }, admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) },
    });
    if (!accepted.ok) throw new Error(`snapshot_fixture_failed:${accepted.error.code}`);
    snapshot.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId }, acceptedSnapshot: accepted.snapshot,
    }));
    snapshot.run = { ...snapshot.run, state: 'interrupted', revision: 2 };
    const workspace = {
      creationIntent: { kind: 'git_worktree', sourceDirectory: '/repo', baseRef: 'a'.repeat(40), displayName: 'work', branchMode: 'new' },
      descriptor: { machineId: 'machine-a', directory: '/repo/work', checkoutRootPath: '/repo/work',
        checkout: { kind: 'git_worktree', branchName: 'work' } },
    } as const;
    const root = storedRootInvocation(snapshot, scenario === 'restore_parallel' ? workspace : undefined);
    const recordId = '33333333-3333-4333-8333-333333333333';
    const parallel = scenario === 'restore_parallel';
    const predecessorId = '88888888-8888-4888-8888-888888888888';
    const index = WorkflowRunInvocationIndexV1Schema.parse({ id: recordId, runId, sequence: parallel ? inherited ? '3' : '2' : '1',
      parentRecordId: root.index.id, memberOrdinal: parallel ? '1' : '0', attempt: inherited ? '1' : '0', contentRevision: '1', lifecycle: scenario === 'retry_action' ? 'failed' : 'needs_attention',
      createdAt: snapshot.run.createdAt, updatedAt: snapshot.run.updatedAt });
    const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
      blockKind: scenario === 'restore_parallel' ? 'parallel' : 'action',
      ...(scenario === 'restore_parallel' ? { container: { kind: 'parallel', nextBranchOrdinal: '1' } } : {}), invocationPath: { blockId: 'work', scope: [] }, attempt: index.attempt, logicalInvocationRecordId: inherited ? predecessorId : recordId,
      ...(inherited ? { previousAttemptRecordId: predecessorId } : {}),
      ...(scenario === 'retry_action' ? { execution: { kind: 'action', actionId: 'machines.command.run',
        localInputId: 'failed-command-input', actionRequestId: 'failed-command', input: { command: 'pwd' } } } : {}),
      ...(scenario === 'retry_action' ? {} : { reason: { code: 'workspace_unavailable' } }),
      ...(scenario === 'restore_parallel' ? {} : { workspace }) });
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId,
        sequence: index.sequence, parentRecordId: root.index.id, memberOrdinal: index.memberOrdinal, attempt: index.attempt }, progress,
    }));
    const heldRows = [{ index, contentEnvelope, parentRevision: 2 }];
    const { previousAttemptRecordId: _previousAttemptRecordId, ...predecessorProgress } = progress;
    const predecessor = { index: { ...index, id: predecessorId, sequence: '2', attempt: '0', lifecycle: 'superseded' as const }, parentRevision: 2,
      contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId: predecessorId,
          sequence: '2', parentRecordId: root.index.id, memberOrdinal: '1', attempt: '0' },
        progress: { ...predecessorProgress, attempt: '0', logicalInvocationRecordId: predecessorId },
      })) };
    const boundaryId = '44444444-4444-4444-8444-444444444444';
    const boundaryIndex = { ...index, id: boundaryId, sequence: '1', memberOrdinal: '0', attempt: '0', lifecycle: 'completed' as const };
    const boundaryProgress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'action',
      invocationPath: { blockId: 'boundary', scope: [] }, attempt: '0', logicalInvocationRecordId: boundaryId,
      execution: { kind: 'action', actionId: 'machines.command.run', localInputId: 'boundary-input',
        actionRequestId: 'boundary-request', input: { command: 'pwd' } }, result: { ok: true } });
    const boundary = { index: boundaryIndex, parentRevision: 2, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(
      sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
        recordId: boundaryId, sequence: '1', parentRecordId: root.index.id, memberOrdinal: '0', attempt: '0' }, progress: boundaryProgress })) };
    if (parallel) {
      let parentRecordId = inherited ? predecessorId : recordId;
      for (const [offset, blockKind] of ['parallel', 'action'].entries()) {
        const id = offset === 0 ? '55555555-5555-4555-8555-555555555555' : '77777777-7777-4777-8777-777777777777';
        const childIndex = { ...index, id, parentRecordId, memberOrdinal: inherited && offset === 1 ? '1' : '0', attempt: '0',
          sequence: String(offset + (inherited ? offset === 1 ? 6 : 4 : 3)) };
        const childProgress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind,
          invocationPath: { blockId: offset === 0 ? 'work' : 'command', scope: [{ kind: 'branch', blockId: 'work', branchId: 'branch' }] },
          attempt: '0', logicalInvocationRecordId: id, reason: { code: 'workspace_unavailable' },
          ...(offset === 0 ? { frame: { ownerBlockId: 'work', source: { kind: 'branch', branchId: 'branch' } },
            container: { kind: 'body', nextBlockOrdinal: inherited ? '1' : '0' } } : {}) });
        heldRows.push({ index: childIndex, parentRevision: 2, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(
          sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
            recordId: id, sequence: childIndex.sequence, parentRecordId, memberOrdinal: childIndex.memberOrdinal, attempt: '0' }, progress: childProgress })) });
        parentRecordId = id;
      }
    }
    // An earlier recovered child is already complete. Rejoining this Restore
    // must retain it rather than following its historical predecessor again.
    const retainedRows = inherited ? ['superseded', 'completed'].map((lifecycle, attempt) => {
      const id = attempt === 0 ? 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' : '99999999-9999-4999-8999-999999999999';
      const parentRecordId = heldRows[1]!.index.id;
      const index = WorkflowRunInvocationIndexV1Schema.parse({ ...boundaryIndex, id, sequence: String(5 + attempt), parentRecordId,
        memberOrdinal: '0', attempt: String(attempt), lifecycle });
      const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'action',
        invocationPath: { blockId: 'done', scope: [{ kind: 'branch', blockId: 'work', branchId: 'branch' }] },
        attempt: String(attempt), logicalInvocationRecordId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        ...(attempt === 0 ? { reason: { code: 'workspace_unavailable' } }
          : { previousAttemptRecordId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', execution: boundaryProgress.execution, result: { ok: true } }) });
      return { index, parentRevision: 2, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId: id,
          sequence: index.sequence, parentRecordId, memberOrdinal: '0', attempt: index.attempt }, progress })) };
    }) : [];
    const firstReplacementSequence = parallel ? inherited ? 8 : 5 : 2;
    let checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId: 'account-1', runId },
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: root.index.id, nextSequence: String(firstReplacementSequence),
        frontier: { nextBlockOrdinal: 0, paused: false } },
    }));
    let replacementProgress: unknown;
    let restorations = 0;
    let admissions = 0;
    let recoveryIssued = false;
    let recoveredIds: string[] = [];
    let recoveredRows: WorkflowRunInvocationIndexV1[] = [];
    const recoveryReadSelections: string[][] = [];
    let rootReadsBeforeRestore = 0;
    const rows = new Map([[root.index.id, { index: root.index, contentEnvelope: root.contentEnvelope, parentRevision: 2 }],
      ...heldRows.map(row => [row.index.id, row] as const), ...(parallel ? [[boundaryId, boundary] as const] : []),
      ...(inherited ? [[predecessorId, predecessor] as const] : []), ...retainedRows.map(row => [row.index.id, row] as const)]);
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') {
        if (recoveryIssued && rejoinFailure) throw failure;
        return { ...snapshot, checkpointEnvelope };
      }
      if (operation.operation === 'invocations.get') {
        const id = String(operation.invocationId);
        if (recoveryIssued) recoveryReadSelections.push([id]);
        else if (id === root.index.id) rootReadsBeforeRestore++;
        return { invocation: rows.get(id) };
      }
      if (operation.operation === 'invocations.list' && Array.isArray(operation.invocationIds)) {
        const selected = operation.invocationIds.map(String);
        recoveryReadSelections.push(selected);
        const ordered = selected.flatMap(id => rows.get(id) ?? []).reverse();
        const page = inherited ? ordered.slice(operation.cursor ? 2 : 0, operation.cursor ? undefined : 2) : ordered;
        return { invocations: page.map(row => row.index), parentRevision: snapshot.run.revision, keyCensus: snapshot.keyCensus,
          progressEnvelopesByInvocationId: Object.fromEntries(page.map(row => [row.index.id, row.contentEnvelope])),
          ...(inherited && !operation.cursor && ordered.length > 2 ? { nextCursor: 'exact-selection-page-2' } : {}) };
      }
      if (operation.operation === 'invocations.list') return { invocations: [...rows.values()].map(row => row.index),
        parentRevision: 2, keyCensus: snapshot.keyCensus,
        progressEnvelopesByInvocationId: Object.fromEntries([...rows.values()].map(row => [row.index.id, row.contentEnvelope])) };
      if (operation.operation !== 'invocations.recover') throw new Error('unexpected_storage_operation');
      recoveryIssued = true;
      if (rejoinFailure) throw Object.assign(new Error('connection_lost'), { code: 'ECONNRESET' });
      // Substitute only persistent storage; recovery opens and seals the real envelopes.
      const recoveries = operation.recoveries as { invocationId: string; newInvocationId: string; contentEnvelope: string }[];
      recoveredIds = recoveries.map(recovery => recovery.invocationId);
      const replacements = new Map<string, WorkflowRunInvocationIndexV1>();
      for (const [ordinal, recovery] of recoveries.entries()) {
        const prior = rows.get(recovery.invocationId)!;
        const parentRecordId = replacements.get(prior.index.parentRecordId!)?.id ?? prior.index.parentRecordId;
        const sequence = String(firstReplacementSequence + ordinal);
        const attempt = (BigInt(prior.index.attempt) + 1n).toString();
        const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
          envelope: parseWorkflowStoredContentEnvelopeV1(recovery.contentEnvelope)!,
          binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
            recordId: recovery.newInvocationId, sequence, parentRecordId, memberOrdinal: prior.index.memberOrdinal, attempt } });
        expect(opened.kind).toBe('available');
        if (opened.kind === 'available') {
          expect(opened.content.previousAttemptRecordId).toBe(prior.index.id);
          expect(opened.content).not.toHaveProperty('execution');
          expect(opened.content).not.toHaveProperty('reason');
          if (ordinal === 0) replacementProgress = opened.content;
        }
        const replacement = { ...prior.index, id: recovery.newInvocationId, sequence, parentRecordId, attempt, lifecycle: 'pending' as const };
        rows.set(prior.index.id, { ...prior, index: { ...prior.index, lifecycle: 'superseded' } });
        rows.set(replacement.id, { index: replacement, contentEnvelope: recovery.contentEnvelope, parentRevision: 3 });
        replacements.set(prior.index.id, replacement);
      }
      recoveredRows = [...replacements.values()];
      if (parallel) expect(rows.get(boundaryId)).toEqual(boundary);
      snapshot.run = { ...snapshot.run, state: 'queued', revision: 3 };
      checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId: 'account-1', runId },
        checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: root.index.id, nextSequence: String(firstReplacementSequence + recoveries.length),
          frontier: { nextBlockOrdinal: 0, paused: false } },
      }));
      admissions++;
      if (parallel) throw Object.assign(new Error('connection_lost_after_commit'), { code: 'ECONNRESET' });
      return { disposition: 'accepted', run: snapshot.run, invocations: [...replacements.values()] };
    } }), observeRecovery: async () => ({ activity: 'not_active', canReattach: false, canContinueConversation: false }),
      restoreWorkspace: async request => {
        expect(request).toEqual(workspace);
        restorations++;
        if (runSandbox) return { ok: false, code: 'workflow_workspace_restore_unavailable' };
        if (restoreFailure) throw failure;
        return { ok: true };
      } });
    const context = { ...(testCase.endsWith('_start') ? { surface: 'ui' as const } : {}), authority: 'present_user', callerPermissionMode: 'safe-yolo', actionRequestId: 'recover-non-agent',
      externalActionTarget: { kind: 'machine', machineId: 'machine-a' } } as const;
    const args = scenario === 'retry_action'
      ? { actionId: 'workflow.run.invocations.retry' as const, input: { runId, expectedRevision: 2,
        invocation: { recordId }, causalInvocationIds: [recordId], conversation: 'fresh_agent' as const, input: { kind: 'original' as const } }, context }
      : { actionId: 'workflow.run.resume' as const, input: { mode: 'recover' as const, runId, expectedRevision: 2,
        invocations: [{ kind: 'restore_workspace' as const, invocation: { recordId }, conversation: 'fresh_agent' as const, input: { kind: 'original' as const } }] }, context };
    if (testCase.endsWith('_start')) await expect(owner.execute({ ...args, context: { ...context, authority: 'account_automation' } }))
      .rejects.toMatchObject({ code: 'run_access_denied' });
    const expected = { run: { state: 'queued', revision: 3 },
      ...(scenario === 'retry_action' ? { disposition: 'accepted' } : { intent: 'resumed' }) };
    if (restoreFailure || rejoinFailure) {
      const result = owner.execute(args);
      if (rejoinFailure && !testCase.endsWith('_cancelled')) {
        await expect(result).rejects.toMatchObject({ code: 'storage_unavailable' });
      } else await expect(result).rejects.toBe(failure);
      expect(admissions).toBe(0);
      expect(replacementProgress).toBeUndefined();
      return;
    }
    const first = await owner.execute(args);
    expect(first).toMatchObject(expected);
    expect(recoveredIds).toEqual(heldRows.map(row => row.index.id));
    if (parallel) {
      expect(rootReadsBeforeRestore).toBe(1);
      const selected = [...recoveredIds, ...recoveredRows.map(row => row.id)].sort();
      expect(recoveryReadSelections.map(ids => [...ids].sort())).toEqual(inherited ? [selected, selected] : [selected]);
      recoveryReadSelections.length = 0;
    }
    const replay = await owner.execute(args);
    expect(replay).toMatchObject(expected);
    const projectOutcome = (result: typeof first) => projectSessionAllowedOutcome(getActionSpec(args.actionId), {
      ok: true, allowedInSession: true, result,
    }, args.input);
    expect([projectOutcome(first), projectOutcome(replay)]).toEqual(['done', undefined]);
    expect(admissions).toBe(1);
    expect(restorations).toBe(runSandbox || scenario === 'retry_action' ? 0 : 1);
    expect(replacementProgress).toMatchObject({ blockKind: progress.blockKind, attempt: inherited ? '2' : '1', previousAttemptRecordId: recordId,
      logicalInvocationRecordId: inherited ? predecessorId : recordId, ...(progress.workspace ? { workspace: progress.workspace } : {}) });
    if (scenario === 'restore_parallel') {
      expect(replacementProgress).toMatchObject({ container: { kind: 'parallel', nextBranchOrdinal: '0' } });
      expect(replacementProgress).not.toHaveProperty('workspace');
    }
    expect(replacementProgress).not.toHaveProperty('recovery');
    expect(replacementProgress).not.toHaveProperty('input');
    expect(replacementProgress).not.toHaveProperty('reason');
    if (parallel) {
      const replacementIds = recoveredRows.map(row => row.id).sort();
      // Replaying the admitted restore still reads the original selection to join the correct attempt.
      expect(recoveryReadSelections.filter(ids => ids.some(id => replacementIds.includes(id))).map(ids => [...ids].sort()))
        .toEqual(inherited ? [replacementIds, replacementIds] : [replacementIds]);
      await expect(owner.execute({ ...args, context: { ...context, actionRequestId: 'other-recovery-request' } }))
        .rejects.toMatchObject({ code: 'run_not_found' });
      expect(admissions).toBe(1);
      // A reply-loss rejoin must verify every replacement, including a child
      // that has since started. It cannot accept only the still-pending parent.
      const started = recoveredRows.at(-1)!;
      rows.set(started.id, { ...rows.get(started.id)!, index: { ...started, lifecycle: 'running' } });
      await expect(owner.execute(args)).rejects.toMatchObject({ code: 'currentness_conflict' });
      expect(admissions).toBe(1);
      expect(restorations).toBe(1);
      expect(rows.get(boundaryId)).toEqual(boundary);
      if (inherited) expect(rows.get(predecessorId)).toEqual(predecessor);
      for (const row of retainedRows) expect(rows.get(row.index.id)).toEqual(row);
    }
  });

  it.each([
    { activity: 'active', lifecycle: 'failed', same: false, fresh: false, reattach: false, continuation: true },
    { activity: 'not_active', lifecycle: 'failed', same: true, fresh: true, reattach: false, continuation: true },
    { activity: 'not_active', lifecycle: 'failed', same: false, fresh: true, reattach: false, continuation: false },
    { activity: 'not_active', lifecycle: 'failed', same: false, fresh: true, reattach: false, continuation: true, noExecution: true, largeHistory: true },
    { activity: 'unknown', lifecycle: 'needs_attention', same: false, fresh: false, reattach: true, continuation: true },
    { activity: 'not_active', lifecycle: 'needs_attention', same: false, fresh: false, reattach: true, continuation: false, unsettledResult: true },
    { activity: 'unknown', lifecycle: 'running', same: false, fresh: false, reattach: false, continuation: true, stopReason: 'workflow_step_stopped_with_daemon' },
    { activity: 'unknown', lifecycle: 'running', same: false, fresh: false, reattach: false, continuation: true, stopReason: 'session_host_lost' },
    { activity: 'unknown', lifecycle: 'running', same: false, fresh: false, reattach: false, continuation: true, stopReason: 'stopped_by_person' },
    { activity: 'not_active', lifecycle: 'needs_attention', same: true, fresh: true, reattach: false, continuation: true, stopped: true, recordedExit: true },
    { activity: 'active', lifecycle: 'cancel_requested', same: false, fresh: false, reattach: true, continuation: true },
    { activity: 'unknown', lifecycle: 'failed', same: false, fresh: false, reattach: false, continuation: false },
    { activity: 'unobserved', lifecycle: 'failed', same: false, fresh: false, reattach: false, continuation: false, noExecution: true },
    { activity: 'unobserved', lifecycle: 'cancelled', same: false, fresh: false, reattach: false, continuation: false, noExecution: true },
    { activity: 'unobserved', lifecycle: 'failed', same: false, fresh: true, reattach: false, continuation: false, noExecution: true, stopped: true },
    { activity: 'not_active', lifecycle: 'needs_attention', same: true, fresh: true, reattach: false, continuation: true },
    { activity: 'not_active', lifecycle: 'needs_attention', same: true, fresh: true, reattach: false, continuation: true, usageLimit: true },
    { activity: 'active', lifecycle: 'needs_attention', same: false, fresh: false, reattach: true, continuation: true, usageLimit: true },
    { activity: 'not_active', lifecycle: 'failed', same: false, fresh: false, reattach: false, continuation: true, stale: true },
    { activity: 'not_active', lifecycle: 'failed', same: false, fresh: false, reattach: false, continuation: false, workspace: true, restore: true },
    { activity: 'active', lifecycle: 'failed', same: false, fresh: false, reattach: false, continuation: false, workspace: true, restore: false },
    { activity: 'unknown', lifecycle: 'needs_attention', same: false, fresh: false, reattach: false, continuation: false, workspace: true, restore: false },
    { activity: 'unknown', lifecycle: 'needs_attention', same: false, fresh: false, reattach: false, continuation: false, workspace: true, restore: true, noExecution: true },
  ] as const)('uses exact observation for offered and enforced recovery: $activity/$lifecycle', async (scenario) => {
    const recordId = '33333333-3333-4333-8333-333333333333';
    const snapshot = runSnapshot();
    snapshot.run.state = 'interrupted';
    snapshot.run.revision = 2;
    // These are initially stored envelope snapshots, matching the persisted
    // WorkflowRunInvocation default and canonical storage testkit admission.
    const root = storedRootInvocation(snapshot);
    const stopReason = 'stopReason' in scenario ? scenario.stopReason : undefined;
    const stopped = stopReason !== undefined || 'recordedExit' in scenario;
    const index = { id: recordId, runId, sequence: '1', parentRecordId: root.index.id, memberOrdinal: '0', attempt: '0', contentRevision: '0',
      lifecycle: scenario.lifecycle, createdAt: snapshot.run.createdAt, updatedAt: snapshot.run.updatedAt };
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId,
        sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'work', scope: [] },
        blockKind: 'step', attempt: '0', logicalInvocationRecordId: recordId,
        ...('noExecution' in scenario ? {} : { execution: { kind: 'session' as const, sessionId: 'session-1', localInputId: 'input-1' } }),
        ...('workspace' in scenario ? { reason: { code: 'workspace_unavailable' }, workspace: {
          creationIntent: { kind: 'git_worktree' as const, sourceDirectory: '/repo', baseRef: 'a'.repeat(40), displayName: 'work', branchMode: 'new' as const },
          descriptor: { machineId: 'machine-a', directory: '/repo/work', checkoutRootPath: '/repo/work', checkout: { kind: 'git_worktree' as const, branchName: 'work' } },
        } } : {}),
        ...('usageLimit' in scenario ? { reason: { code: 'usage_limit', runtimeIssueV1: { v: 1 as const, scope: 'primary_session' as const,
          status: 'failed' as const, code: 'usage_limit', source: 'usage_limit' as const, occurredAt: 100 } } } : {}),
        ...(stopReason === undefined ? {} : { reason: { code: stopReason } }),
        ...(('stopped' in scenario || (scenario.activity === 'not_active' && scenario.lifecycle === 'needs_attention'
          && !('usageLimit' in scenario) && !('unsettledResult' in scenario)))
          ? { uncertainPriorEffects: { activity: 'stopped' as const } } : {}),
        recovery: { conversation: 'same_conversation', input: { kind: 'replacement', value: { document: { text: 'prepared', references: [], attachments: [] }, input: [] } } } },
    }));
    const latestId = '44444444-4444-4444-8444-444444444444';
    const latestIndex = { ...index, id: latestId, attempt: '1', sequence: '2', lifecycle: 'pending' };
    const latestEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId: latestId,
        sequence: latestIndex.sequence, parentRecordId: latestIndex.parentRecordId, memberOrdinal: '0', attempt: '1' },
      progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'work', scope: [] },
        blockKind: 'step', attempt: '1', logicalInvocationRecordId: recordId, previousAttemptRecordId: recordId },
    }));
    const history = Array.from({ length: 'largeHistory' in scenario ? 128 : 0 }, (_, offset) => {
      const id = `55555555-5555-4555-8555-${String(offset).padStart(12, '0')}`;
      const historical = { ...index, id, lifecycle: 'completed', sequence: String(offset + 2), memberOrdinal: String(offset + 1) };
      const { sequence, parentRecordId, memberOrdinal, attempt } = historical;
      return { index: historical, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
          recordId: id, sequence, parentRecordId, memberOrdinal, attempt },
        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'work', scope: [] },
          blockKind: 'step', attempt, logicalInvocationRecordId: id },
      })) };
    });
    const rows = [root, { index, contentEnvelope }, ...('stale' in scenario ? [{ index: latestIndex, contentEnvelope: latestEnvelope }] : []), ...history];
    const reads = { exact: 0, indexPages: 0, contentPages: 0 };
    let reattachments = 0;
    const reattachedRun = { ...snapshot.run, revision: 3, state: 'running' as const };
    let replacements = 0;
    let observations = 0;
    let restorations = 0;
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async (operation) => {
        if (operation.operation === 'get') return reattachments ? { ...snapshot, run: reattachedRun } : snapshot;
        if (operation.operation === 'invocations.get') {
          reads.exact++;
          return { invocation: { ...rows.find(row => row.index.id === operation.invocationId), parentRevision: 2 } };
        }
        if (operation.operation === 'invocations.list') {
          reads[operation.progressEnvelopes ? 'contentPages' : 'indexPages']++;
          const hasParentFilter = Object.hasOwn(operation, 'parentRecordId');
          const lifecycles = Array.isArray(operation.lifecycles) ? new Set(operation.lifecycles) : undefined;
          const matching = rows.filter(row => {
            if (hasParentFilter && row.index.parentRecordId !== operation.parentRecordId) return false;
            if (operation.memberOrdinal !== undefined && row.index.memberOrdinal !== operation.memberOrdinal) return false;
            if (lifecycles && !lifecycles.has(row.index.lifecycle)) return false;
            return true;
          });
          const start = Number(operation.cursor ?? 0);
          const page = matching.slice(start, start + 64);
          return { invocations: page.map(row => row.index), parentRevision: 2, keyCensus: snapshot.keyCensus,
            ...(start + page.length < matching.length ? { nextCursor: String(start + page.length) } : {}),
            ...(operation.progressEnvelopes ? { progressEnvelopesByInvocationId:
              Object.fromEntries(page.map(row => [row.index.id, row.contentEnvelope])) } : {}) };
        }
        replacements += 1;
        throw new Error('unexpected_replacement');
      } }),
      ...(scenario.activity === 'unobserved' ? {} : {
        observeRecovery: async () => {
          observations++;
          return { activity: scenario.activity, canReattach: scenario.reattach || stopped, canContinueConversation: scenario.continuation };
        },
      }),
      reattachInvocation: async () => { reattachments += 1; },
      restoreWorkspace: async () => { restorations++; return { ok: false, code: 'workflow_workspace_restore_failed' }; },
    });
    const detail = await owner.execute({ actionId: 'workflow.run.invocations.get', input: { runId, invocationId: recordId }, context: {} });
    expect.soft(detail).toMatchObject({ invocation: { recoveryAvailability: {
      reattach: stopped ? { kind: 'unavailable', reason: 'invocation_not_recoverable' }
        : { kind: scenario.reattach ? 'available' : 'unavailable' },
      continueSameConversation: { kind: scenario.same ? 'available' : 'unavailable' },
      continueFreshAgent: { kind: scenario.fresh ? 'available' : 'unavailable' },
      retry: { kind: scenario.fresh ? 'available' : 'unavailable' },
      ...('restore' in scenario ? { restoreWorkspace: { kind: scenario.restore ? 'available' : 'unavailable' } } : {}),
    } } });
    if ('largeHistory' in scenario) {
      expect(reads).toEqual({ exact: 1, indexPages: 0, contentPages: 2 });
      const ineligible = await owner.execute({ actionId: 'workflow.run.invocations.get',
        input: { runId, invocationId: history.at(-1)!.index.id }, context: {} });
      expect(ineligible).toMatchObject({ invocation: { recoveryAvailability: { retry: { kind: 'unavailable' } } } });
      expect(reads).toEqual({ exact: 2, indexPages: 0, contentPages: 2 });
    }
    if ('workspace' in scenario && scenario.restore) {
      // The SCM boundary remains unavailable; reaching it proves admission
      // agrees with the offer without manufacturing an unavailable choice.
      await expect(owner.execute({ actionId: 'workflow.run.resume', input: { mode: 'recover', runId, expectedRevision: 2,
        invocations: [{ kind: 'restore_workspace', invocation: { recordId }, conversation: 'fresh_agent', input: { kind: 'original' } }] },
        context: { authority: 'present_user', callerPermissionMode: 'safe-yolo',
          externalActionTarget: { kind: 'machine', machineId: 'machine-a' } } })).rejects.toMatchObject({
        code: 'noExecution' in scenario ? 'workflow_workspace_restore_failed' : 'workflow_outcome_unresolved',
        ...('noExecution' in scenario ? {} : { message: expect.stringContaining('acknowledgeUncertainPriorEffects') }),
      });
      expect(restorations).toBe('noExecution' in scenario ? 1 : 0);
      if ('noExecution' in scenario) expect(observations).toBe(0);
    }
    if ('workspace' in scenario && scenario.activity === 'active') {
      await expect(owner.execute({ actionId: 'workflow.run.resume', input: { mode: 'recover', runId, expectedRevision: 2,
        invocations: [{ kind: 'restore_workspace', invocation: { recordId }, conversation: 'fresh_agent', input: { kind: 'original' } }] },
        context: { authority: 'present_user', callerPermissionMode: 'safe-yolo',
          externalActionTarget: { kind: 'machine', machineId: 'machine-a' } } })).rejects.toMatchObject({ code: 'ineligible_state' });
      expect(restorations).toBe(0);
      expect(replacements).toBe(0);
    }
    if (!scenario.same) {
      await expect(owner.execute({ actionId: 'workflow.run.resume', input: { mode: 'recover', runId, expectedRevision: 2,
        invocations: [{ kind: 'continue', invocation: { recordId }, conversation: 'same_conversation', input: { document: { text: 'new', references: [], attachments: [] }, input: [] } }] },
        context: { authority: 'present_user', callerPermissionMode: 'safe-yolo' } })).rejects.toMatchObject({ code: 'ineligible_state' });
    }
    if (!scenario.fresh) {
      await expect(owner.execute({ actionId: 'workflow.run.resume', input: { mode: 'recover', runId, expectedRevision: 2,
        invocations: [{ kind: 'continue', invocation: { recordId }, conversation: 'fresh_agent', document: { text: 'new', references: [], attachments: [] }, input: [] }] },
        context: { authority: 'present_user', callerPermissionMode: 'safe-yolo' } })).rejects.toMatchObject({ code: 'ineligible_state' });
    }
    if (scenario.activity === 'not_active' && scenario.lifecycle === 'needs_attention'
      && !('usageLimit' in scenario) && !('unsettledResult' in scenario)) {
      await expect(owner.execute({ actionId: 'workflow.run.resume', input: { mode: 'recover', runId, expectedRevision: 2,
        invocations: [{ kind: 'continue', invocation: { recordId }, conversation: 'fresh_agent', input: { document: { text: 'new', references: [], attachments: [] }, input: [] } }] },
        context: { authority: 'present_user', callerPermissionMode: 'safe-yolo' } })).rejects.toMatchObject({ code: 'workflow_outcome_unresolved' });
    }
    if (scenario.reattach) {
      const result = await owner.execute({ actionId: 'workflow.run.resume', input: { mode: 'recover', runId, expectedRevision: 2,
        invocations: [{ kind: 'reattach', invocation: { recordId } }] }, context: {} });
      expect(reattachments).toBe(1);
      expect(result).toMatchObject({ run: reattachedRun, intent: 'recovery_required' });
    }
    if (stopped) {
      const executor = createActionExecutor({
        workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs: owner }),
      });
      await expect.soft(executor.execute('workflow.run.resume', {
        mode: 'recover', runId, expectedRevision: 2, invocations: [{ kind: 'reattach', invocation: { recordId } }],
      }, { surface: 'cli', authority: 'present_user' })).resolves.toMatchObject({ ok: false, errorCode: 'invocation_not_recoverable' });
      expect(reattachments).toBe(0);
    }
    expect(replacements).toBe(0);
  });

  it.each(['inline', 'saved'] as const)('materializes run overrides before authority and freezes them across %s admission rejoin', async (sourceKind) => {
    const authored = {
      version: 1,
      defaults: { roleId: 'writer' },
      roles: [{ roleId: 'writer', name: 'Writer', instructions: roleInstructionsFromTextV1('Write carefully'),
        engine: { agentTargetKey: 'happier.agent.test/test', modelId: 'pinned' },
        runsAs: { kind: 'session' }, workspaceWrites: 'allow', secondOpinion: 'off' }],
      blocks: ['work'],
    };
    const roleOverrides = [{ roleId: 'writer', engine: { agentTargetKey: 'happier.agent.test/test', modelId: 'override' } }];
    let committed: ReturnType<typeof runSnapshot> | undefined;
    let writes = 0;
    let resolutions = 0;
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async (operation) => {
        if (operation.operation === 'get') {
          if (!committed) throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
          return committed;
        }
        if (operation.operation !== 'admit') throw new Error('unexpected_storage_operation');
        writes += 1;
        committed = { ...runSnapshot(), acceptedEnvelope: String(operation.acceptedEnvelope) };
        return { kind: 'created', run: committed.run };
      } }),
      definitions: { get: async () => ({ definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 },
        definition: validateWorkflowDefinition(authored).normalizedDefinition!, metadata: { title: 'Saved roles' },
        savedBy: { kind: 'agent', accountId: 'editor-account', sessionId: 'editor-session' } }) },
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => {
        resolutions += 1;
        return { effects: { resolveTargetAvailability: async () => true } };
      },
    });
    const source = sourceKind === 'inline' ? { kind: 'inline' as const, definition: authored }
      : { kind: 'saved' as const, definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 } };
    const args = { actionId: 'workflow.run.start' as const, input: { runId, source, roleOverrides },
      context: { authority: 'present_user' as const, callerPermissionMode: 'safe-yolo', defaultSessionId: 'origin-1',
        externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } } };
    await expect(owner.execute(args)).resolves.toMatchObject({ admission: 'created' });
    const envelope = parseWorkflowStoredContentEnvelopeV1(committed!.acceptedEnvelope)!;
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain', envelope,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId } });
    expect(opened).toMatchObject({ kind: 'available', content: { roleOverrides, workDepth: 0,
      definition: { blocks: [{ execution: { modelSelection: { ref: { modelId: 'override' } } } }] } } });
    if (sourceKind === 'saved') expect(opened).toMatchObject({ content: { source: {
      savedBy: { kind: 'agent', accountId: 'editor-account', sessionId: 'editor-session' },
    } } });
    if (opened.kind === 'available') expect(opened.content.authoredDefinition)
      .toEqual(validateWorkflowDefinition(authored).normalizedDefinition);
    await expect(owner.execute(args)).resolves.toMatchObject({ admission: 'existing' });
    expect(writes).toBe(1);
    expect(resolutions).toBe(1);
    await expect(owner.execute({ ...args, input: { ...args.input, roleOverrides: [] } })).rejects.toMatchObject({ code: 'currentness_conflict' });
  });

  it('keeps the calling Run write and tool limits on the Workflow it starts', async () => {
    let envelope: unknown;
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.test', localId: 'test' } };
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async (operation) => {
        if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        envelope = operation.acceptedEnvelope;
        return { kind: 'created', run: runSnapshot().run };
      } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      resolveAgentStartContext: async () => ({ caller: { kind: 'originless', runId: 'calling-run', runDepth: 0 },
        baseline: { machineId: 'machine-a', directory: '/repo' }, roles: {}, callerPermissionCeiling: 'default',
        callerLimits: { workspaceWrites: 'deny', onlyTools: ['Read'] }, ledSubtreeSessionIds: [], workDepthLimit: 4 }),
    });
    await owner.execute({ actionId: 'workflow.run.start', input: { runId, source: { kind: 'inline', definition: {
      version: 1, defaults: { agentTarget }, blocks: [
        { kind: 'step', id: 'plain', document: { text: 'Work', references: [], attachments: [] } },
      ],
    } } }, context: { surface: 'agent', callerPermissionMode: 'default',
      sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({}),
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } } });
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(envelope),
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId } });
    if (opened.kind !== 'available') throw new Error('accepted_snapshot_unavailable');
    expect(opened.content.authorization).toMatchObject({ callerLimits: { workspaceWrites: 'deny', onlyTools: ['Read'] } });
  });
  it.each(['availability', 'depth', 'model_policy'] as const)('refuses %s before writing a direct Run', async (scenario) => {
    let writes = 0;
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async (operation) => {
        if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        writes += 1;
        throw new Error('must_not_write_refused_run');
      } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } } }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => scenario !== 'availability' } }),
      resolveAgentStartContext: async () => ({ caller: { kind: 'session', sessionId: 'origin-1', starterDepth: scenario === 'depth' ? 4 : 1, turnDepth: 0 },
        baseline: { machineId: 'machine-a', directory: '/repo', configuration: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } }, permissionMode: 'default' } },
        roles: {}, callerPermissionCeiling: 'safe-yolo', ledSubtreeSessionIds: [], workDepthLimit: 4 }),
    });
    const result = owner.execute({ actionId: 'workflow.run.start', input: { runId, source: { kind: 'inline', definition: {
      version: 1, defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
        modelSelection: { v: 1, updatedAt: 0, ref: { agentTargetKey: 'happier.agent.test/test', providerConnectionId: null, modelId: 'override' } } }, blocks: ['work'],
    } } }, context: { surface: scenario === 'availability' ? 'cli' : 'agent', authority: scenario === 'availability' ? 'present_user' : undefined,
      callerPermissionMode: 'safe-yolo', defaultSessionId: 'origin-1',
      sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1StrictSchema.parse({ allowModelOverride: scenario !== 'model_policy' }),
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } } });
    await expect(result).rejects.toMatchObject({ code: scenario === 'availability' ? 'target_unavailable' : scenario === 'depth' ? 'work_depth_exceeded' : 'definition_exceeds_authority' });
    expect(writes).toBe(0);
  });
  it('reads one lean summary batch without resolving definitions or Account keys', async () => {
    const result = { summaries: [{ sourceArtifactId: 'def-1', lastRun: null, recent: [], needsYouCount: 0, needsYouRunId: null }], remainingSourceArtifactIds: ['def-2'] };
    const deps = ownerDeps({ execute: async (operation, options) => {
      if (operation.operation !== 'summaries' || options?.publisherMachineId) throw new Error('unexpected_storage_boundary');
      return result;
    } });
    const owner = createWorkflowAccountRunActionOwner({
      ...deps,
      definitions: { get: async () => { throw new Error('must_not_read_definition'); } },
      resolveEncryption: async () => { throw new Error('must_not_resolve_private_keys'); },
    });
    await expect(owner.execute({ actionId: 'workflow.run.summaries', input: { sourceArtifactIds: ['def-1', 'def-2'], recent: 3 }, context: {} })).resolves.toEqual(result);
  });
  it('reads public Automation statuses without opening accepted private content and refuses the wrong summary family', async () => {
    const result = { automationSummaries: [{ automationId: 'habit-a', lastRun: {
      id: runId, state: 'succeeded', workflowCustodyState: 'settled', attentionRequired: false,
      failureUnseen: false, invocationAttentionRequired: false,
      createdAt: '2026-10-21T00:00:00.000Z',
      startedAt: '2026-10-21T00:00:00.000Z',
    } }], remainingAutomationIds: [] };
    let response: unknown = result;
    const deps = ownerDeps({ execute: async (operation, options) => {
      if (operation.operation !== 'summaries' || options?.publisherMachineId) throw new Error('unexpected_storage_boundary');
      return response;
    } });
    const owner = createWorkflowAccountRunActionOwner(deps);
    const input = WorkflowRunSummariesRequestV1Schema.parse({ automationIds: ['habit-a'] });
    await expect(owner.execute({ actionId: 'workflow.run.summaries', input, context: {} })).resolves.toEqual(result);
    response = { summaries: [], remainingSourceArtifactIds: [] };
    await expect(owner.execute({ actionId: 'workflow.run.summaries', input, context: {} }))
      .rejects.toMatchObject({ code: 'content_unavailable' });
    response = result;
    await expect(owner.execute({ actionId: 'workflow.run.summaries', input: { sourceArtifactIds: ['def-a'], recent: 1 }, context: {} }))
      .rejects.toMatchObject({ code: 'content_unavailable' });
  });
  it('reads combined source and Automation summaries in one call and refuses partial summary replies', async () => {
    const combinedResult = {
      summaries: [{ sourceArtifactId: 'def-1', lastRun: null, recent: [], needsYouCount: 0, needsYouRunId: null }],
      remainingSourceArtifactIds: [],
      automationSummaries: [{ automationId: 'habit-a', lastRun: null }],
      remainingAutomationIds: [],
    };
    let response: unknown = combinedResult;
    const execute = vi.fn(async (operation: Readonly<Record<string, unknown>>) => {
      if (operation.operation !== 'summaries') throw new Error('unexpected_storage_boundary');
      return response;
    });
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute }));
    const combinedInput = { sourceArtifactIds: ['def-1'], recent: 3, automationIds: ['habit-a'] };
    await expect(owner.execute({ actionId: 'workflow.run.summaries', input: combinedInput, context: {} })).resolves.toEqual(combinedResult);
    expect(execute).toHaveBeenCalledTimes(1);
    response = { summaries: combinedResult.summaries, remainingSourceArtifactIds: [] };
    await expect(owner.execute({ actionId: 'workflow.run.summaries', input: combinedInput, context: {} })).rejects.toMatchObject({ code: 'content_unavailable' });
    response = { automationSummaries: combinedResult.automationSummaries, remainingAutomationIds: [] };
    await expect(owner.execute({ actionId: 'workflow.run.summaries', input: combinedInput, context: {} })).rejects.toMatchObject({ code: 'content_unavailable' });
  });
  it('refuses unaccepted plugin catalog sources before any run effect', async () => {
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async () => { throw new Error('must_not_access_run'); } }));
    await expect(owner.execute({ actionId: 'workflow.run.start', input: {
      runId, source: { kind: 'catalog', workflow: 'plugin:happier.test/workflow' },
    }, context: {} })).rejects.toMatchObject({ code: 'source_unavailable' });
  });

  it('fails role admission closed when the materialization host is unavailable', async () => {
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async (operation) => {
      if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
      throw new Error('must_not_write_unavailable_run');
    } }));
    await expect(owner.execute({ actionId: 'workflow.run.start', input: {
      runId, source: { kind: 'inline', definition }, roleOverrides: [{ roleId: 'reviewer', workspaceWrites: 'deny' }],
    }, context: { externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } } })).rejects.toMatchObject({ code: 'target_unavailable' });
  });
  it.each(['revision_changed', 'source_deleted', 'run_absent', 'different_origin'] as const)(
    'rechecks the exact immutable admission after mutable source failure: %s', async (scenario) => {
      const snapshot = runSnapshot();
      let reads = 0;
      const deps = ownerDeps({ execute: async (operation) => {
        if (operation.operation !== 'get') throw new Error('must_not_repeat_effect');
        reads += 1;
        if (reads === 1 || scenario === 'run_absent') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        return snapshot;
      } });
      const prepareWorkspace = vi.fn();
      const owner = createWorkflowAccountRunActionOwner({
        ...deps, prepareWorkspace,
        definitions: { get: async () => {
          if (scenario === 'source_deleted') throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
          return { definitionId: 'def-1', revision: { headerVersion: 2, bodyVersion: 2 }, definition, metadata: { title: 'Changed' } };
        } },
      });
      const result = owner.execute({ actionId: 'workflow.run.start', input: {
        runId, source: { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 } },
      }, context: {
        callerPermissionMode: 'safe-yolo',
        defaultSessionId: scenario === 'different_origin' ? 'origin-2' : 'origin-1',
        externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } },
      } });
      if (scenario === 'run_absent' || scenario === 'different_origin') {
        await expect(result).rejects.toMatchObject({ code: 'currentness_conflict' });
      } else {
        await expect(result).resolves.toMatchObject({ admission: 'existing', run: { id: runId } });
      }
      expect(reads).toBe(2);
      expect(prepareWorkspace).not.toHaveBeenCalled();
    },
  );

  it.each([null, { kind: 'person' as const, accountId: 'editor' }])('retains saved authorship in authenticated detail while wait and cancellation remain boundary-only (%j)', async (savedBy) => {
    const snapshot = runSnapshot();
    if (!acceptedSnapshotResult.ok || acceptedSnapshotResult.snapshot.source.kind !== 'saved') throw new Error('saved_snapshot_fixture_required');
    snapshot.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
      acceptedSnapshot: { ...acceptedSnapshotResult.snapshot, source: { ...acceptedSnapshotResult.snapshot.source, savedBy } },
    }));
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async (operation, options) => {
      expect(options?.publisherMachineId).toBeUndefined();
      if (operation.operation === 'get') return snapshot;
      if (operation.operation === 'invocations.list') return { invocations: [] };
      if (operation.operation === 'wait') return { run: snapshot.run, observation: 'timeout' };
      if (operation.operation === 'cancel') return { run: { ...snapshot.run, state: 'cancelled' }, intent: 'cancel_requested' };
      throw new Error(`unexpected:${String(operation.operation)}`);
    } }));
    const detail = WorkflowRunGetResultV1Schema.parse(await owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: {} }));
    expect(detail).toMatchObject({ definition });
    expect(detail.acceptedContext.source).toEqual({ kind: 'saved', definitionId: 'def-1',
      revision: { headerVersion: 1, bodyVersion: 1 }, savedBy });
    await expect(owner.execute({ actionId: 'workflow.run.wait', input: { runId, timeoutSeconds: 1 }, context: {} })).resolves.toMatchObject({ observation: 'timeout' });
    await expect(owner.execute({ actionId: 'workflow.run.cancel', input: { runId, expectedRevision: 0 }, context: {} })).resolves.toMatchObject({ run: { state: 'cancelled' }, intent: 'cancel_requested' });
  });

  it.each(['workflow.run.get', 'workflow.run.cancel', 'workflow.run.invocations.list'] as const)(
    'rejects an explicit resource restriction that disagrees with the retained Run for %s', async (actionId) => {
      const snapshot = runSnapshot();
      const operations: string[] = [];
      const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async (operation) => {
        operations.push(String(operation.operation));
        if (operation.operation === 'get') return snapshot;
        if (operation.operation === 'invocations.list') return { invocations: [] };
        if (operation.operation === 'cancel') return { run: snapshot.run, intent: 'cancel_requested' };
        throw new Error('unexpected_storage_operation');
      } }));
      const context = { authority: 'present_user' as const,
        externalActionTarget: { kind: 'machine' as const, machineId: 'another-machine' } };
      const pending = actionId === 'workflow.run.cancel'
        ? owner.execute({ actionId, input: { runId, expectedRevision: 0 }, context })
        : owner.execute({ actionId, input: { runId }, context });
      await expect(pending).rejects.toMatchObject({ code: 'target_unavailable' });
      expect(operations).not.toContain('cancel');
      expect(operations).not.toContain('invocations.list');
    },
  );

  it('uses the accepted project restriction for reads and never substitutes the relay project', async () => {
    const snapshot = runSnapshot();
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async (operation) => {
      if (operation.operation === 'get') return snapshot;
      if (operation.operation === 'invocations.list') return { invocations: [] };
      throw new Error('unexpected_storage_operation');
    } }));
    await expect(owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: {
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/other-project' } },
    } })).rejects.toMatchObject({ code: 'target_unavailable' });
    await expect(owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: {
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } },
    } })).resolves.toMatchObject({ definition });
  });

  it('projects the required frozen admitting starter in the lean list', async () => {
    const snapshot = runSnapshot();
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async (operation) => {
      if (operation.operation !== 'list') throw new Error('lean_list_must_not_read_detail');
      return { runs: [snapshot.run], displayEnvelopesByRunId: { [runId]: snapshot.displayEnvelope },
        keyCensusByRunId: { [runId]: snapshot.keyCensus } };
    } }));
    // The snapshot fixture is admitted by the real user materializer, not an origin/depth guess.
    await expect(owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} }))
      .resolves.toMatchObject({ runs: [{ startedBy: 'user' }] });
  });

  it.each([{}, { machineId: 'machine-a' }, { runId }, { runIds: [runId] }])(
    'lists only Runs proven to match the accepted Project restriction (%j)', async input => {
      const snapshot = runSnapshot();
      const requests: unknown[] = [];
      let listing = false;
      const target = { kind: 'machine' as const, machineId: 'machine-a',
        project: { machineId: 'machine-a', directory: '/repo' } };
      const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
        if (operation.operation === 'get' && !listing) return snapshot;
        if (operation.operation === 'invocations.list') return { invocations: [] };
        if (operation.operation !== 'list') throw new Error('project_list_must_stay_lean');
        requests.push(operation.request);
        // The first page contains another Project and an unreadable snapshot.
        // Neither public row may escape a private Project restriction.
        if (requests.length === 1) {
          if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
          const otherId = 'other-project-run';
          const otherEnvelope = sealPlainRunDisplay({ ...acceptedSnapshotResult.snapshot,
            workspaceTarget: { project: { machineId: 'machine-a', directory: '/other-project', checkoutRootPath: '/other-project' } },
          }, otherId);
          return { runs: [{ ...snapshot.run, id: otherId }, { ...snapshot.run, id: 'unreadable-run' }],
            displayEnvelopesByRunId: { [otherId]: otherEnvelope, 'unreadable-run': 'not-an-envelope' },
            keyCensusByRunId: Object.fromEntries([otherId, 'unreadable-run'].map(id => [id, { ...snapshot.keyCensus, runId: id }])),
            nextCursor: 'matching-project-page' };
        }
        return { runs: [snapshot.run], displayEnvelopesByRunId: { [runId]: snapshot.displayEnvelope },
          keyCensusByRunId: { [runId]: snapshot.keyCensus } };
      } }));
      await expect(owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: { externalActionTarget: target } }))
        .resolves.toMatchObject({ run: { id: runId } });
      listing = true;
      await expect(owner.execute({ actionId: 'workflow.run.list', input, context: { externalActionTarget: target } }))
        .resolves.toMatchObject({ runs: [{ id: runId, where: target.project }] });
      expect(requests).toEqual([{ ...input, machineId: 'machine-a' },
        { ...input, machineId: 'machine-a', cursor: 'matching-project-page' }]);
    },
  );

  it('opens a Run whose steps the person wrote straight into its trigger', async () => {
    const snapshot = runSnapshot();
    const source = { kind: 'automation' as const, automationId: 'nightly', inlineSavedBy: { kind: 'person' as const, accountId: 'account-1' } };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, context: { source, inputs: {}, machineId: 'machine-a',
      executionTarget: { kind: 'session' }, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
      authorization: { principal: { kind: 'host' } } },
    admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
    if (!accepted.ok) throw new Error('inline_trigger_fixture_failed');
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId }, acceptedSnapshot: accepted.snapshot }));
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async () => ({ ...snapshot, acceptedEnvelope }) }));
    await expect(owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: {} }))
      .resolves.toMatchObject({ acceptedContext: { source } });
  });

  it('finds destination writes after nonmatching pages for both Account and Session triggers', async () => {
    const snapshot = runSnapshot();
    const scoped = await materializeWorkflowAcceptedSnapshotV1({ definition: { ...definition,
      defaults: { ...definition.defaults, conversation: { kind: 'origin_session' } } },
      context: {
        source: { kind: 'automation', automationId: 'habit' }, inputs: {}, machineId: 'machine-a',
        executionTarget: { kind: 'session' }, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct', originSessionId: 'destination' }, authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
    const account = await materializeWorkflowAcceptedSnapshotV1({ definition: { ...definition,
      defaults: { ...definition.defaults, conversation: { kind: 'existing_session', sessionId: 'destination', machineId: 'machine-a' } } },
      context: { source: { kind: 'automation', automationId: 'account-trigger' }, inputs: {}, machineId: 'machine-a',
        executionTarget: { kind: 'session' }, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
        authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
    if (!scoped.ok || !account.ok) throw new Error('destination_fixture_failed');
    // Accepted 0.3 snapshots before HB did not carry the stored projection.
    const beforeHb = { ...account.snapshot };
    delete beforeHb.targetSessionIds;
    const requested: unknown[] = [];
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      if (operation.operation !== 'list') throw new Error('destination_filter_must_stay_lean');
      requested.push(operation.request);
      if (requested.length === 1) return { runs: [snapshot.run],
        displayEnvelopesByRunId: { [runId]: snapshot.displayEnvelope },
        keyCensusByRunId: { [runId]: snapshot.keyCensus }, nextCursor: 'next-page' };
      return { runs: ['habit-run', 'account-run'].map(id => ({ ...snapshot.run, id })),
        displayEnvelopesByRunId: { 'habit-run': sealPlainRunDisplay(scoped.snapshot, 'habit-run'),
          'account-run': sealPlainRunDisplay(beforeHb, 'account-run') },
        keyCensusByRunId: Object.fromEntries(['habit-run', 'account-run'].map(id => [id, { ...snapshot.keyCensus, runId: id }])) };
    } }));
    const result = await owner.execute({ actionId: 'workflow.run.list', input: { targetSessionId: 'destination' }, context: {} });
    expect(result).toMatchObject({ runs: [{ id: 'habit-run' }, { id: 'account-run' }] });
    expect(requested).toEqual([{ targetSessionId: 'destination' }, { targetSessionId: 'destination', cursor: 'next-page' }]);
  });

  it('lists Under Runs from complete server subtree membership across Session and Run pages', async () => {
    const base = runSnapshot();
    if (!acceptedSnapshotResult.ok) throw new Error('base_fixture_failed');
    const target = await materializeWorkflowAcceptedSnapshotV1({ definition: { ...definition,
      defaults: { ...definition.defaults, conversation: { kind: 'existing_session', sessionId: 'leaf', machineId: 'machine-a' } } },
      context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
        authorization: { principal: { kind: 'host' } } },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
    if (!target.ok) throw new Error('target_fixture_failed');
    const originId = '22222222-2222-4222-8222-222222222222';
    const targetId = '33333333-3333-4333-8333-333333333333';
    const listSessions = vi.fn(async ({ query }: Parameters<NonNullable<WorkflowAccountRunActionDeps['sessionList']>>[0]) =>
      markSessionListQueryResultV1({ sessions: query?.cursor ? [{ id: 'leaf', active: false, presence: 'offline', updatedAt: 1 }]
        : [{ id: 'lead', active: false, presence: 'offline', updatedAt: 1 }],
      nextCursor: query?.cursor ? null : 'next-session-page', hasNext: !query?.cursor,
      attentionNextCursor: null, attentionHasNext: false }));
    const storage = vi.fn(async (operation: Parameters<WorkflowAccountRunActionDeps['storage']['execute']>[0]) => {
      if (operation.operation !== 'list') throw new Error('unexpected_storage_operation');
      if (!operation.request?.cursor) return { runs: [base.run], displayEnvelopesByRunId: { [runId]: base.displayEnvelope },
        keyCensusByRunId: { [runId]: base.keyCensus }, nextCursor: 'next-run-page' };
      return { runs: [{ ...base.run, id: originId, origin: { kind: 'direct', originSessionId: 'leaf' } },
          { ...base.run, id: targetId }],
        displayEnvelopesByRunId: { [originId]: sealPlainRunDisplay({ ...acceptedSnapshotResult.snapshot, origin: { kind: 'direct', originSessionId: 'leaf' } }, originId),
          [targetId]: sealPlainRunDisplay(target.snapshot, targetId) },
        keyCensusByRunId: { [originId]: { ...base.keyCensus, runId: originId }, [targetId]: { ...base.keyCensus, runId: targetId } } };
    });
    const owner = createWorkflowAccountRunActionOwner({ ...ownerDeps({ execute: storage }), sessionList: listSessions });
    const page = await owner.execute({ actionId: 'workflow.run.list', input: { underSessionId: 'lead' }, context: { serverId: 'home' } });
    expect(page).toMatchObject({ runs: [{ id: originId }, { id: targetId }] });
    expect(listSessions).toHaveBeenCalledTimes(4); // active and archived, each through its continuation
    expect(listSessions.mock.calls.every(([input]) => input.query?.underSessionId === 'lead')).toBe(true);
    expect(storage.mock.calls.map(([operation]) => operation.request)).toEqual([
      { underSessionId: 'lead' }, { underSessionId: 'lead', cursor: 'next-run-page' },
    ]);
  });

  it.each([
    undefined,
    { kind: 'preset', homeId: 'home', presetId: 'sandbox' },
    { kind: 'machine', target: { serverId: 'home', machineId: 'machine-a' } },
  ] as const)('opens the same authored progress and accepted placement in direct Run detail and the lean list (%j)', async sessionPlacement => {
    const snapshot = runSnapshot();
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    Object.assign(snapshot, sealWorkflowRunAcceptedEnvelopesV1({
      mode: 'plain', accountId: 'account-1', runId,
      acceptedSnapshot: { ...acceptedSnapshotResult.snapshot,
        workspaceTarget: { ...acceptedSnapshotResult.snapshot.workspaceTarget,
          ...(sessionPlacement === undefined ? {} : { sessionPlacement }) } },
    }));
    const unreadableId = '22222222-2222-4222-8222-222222222222';
    const rootId = 'root-list-progress';
    const index = { id: rootId, runId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0',
      contentRevision: '4', lifecycle: 'running', createdAt: snapshot.run.createdAt, updatedAt: snapshot.run.updatedAt };
    // Storage returns opaque bytes; the real opener and exact binding run in the list owner.
    const contentEnvelope = JSON.stringify({ t: 'plain', v: {
      v: 2, binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
        recordId: rootId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      content: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
        blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId,
        outsideServiceOrigins: ['https://outside.example:8443'],
        stepProgress: { completed: 1, total: 3, currentLoop: { completed: 1, total: 4 } } },
    } });
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async (operation) => {
      if (operation.operation === 'get') return { ...snapshot, rootProgress: { index, contentEnvelope } };
      if (operation.operation === 'invocations.list') return { invocations: [] };
      if (operation.operation !== 'list') throw new Error('lean_list_must_not_read_detail_or_invocations');
      return {
        runs: [snapshot.run, { ...snapshot.run, id: unreadableId }],
        displayEnvelopesByRunId: { [runId]: snapshot.displayEnvelope, [unreadableId]: snapshot.displayEnvelope },
        keyCensusByRunId: { [runId]: snapshot.keyCensus, [unreadableId]: { ...snapshot.keyCensus, runId: unreadableId } },
        rootProgressByRunId: { [runId]: { index, contentEnvelope }, [unreadableId]: { index, contentEnvelope } },
      };
    } }));
    const result = await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} });
    expect(result).toMatchObject({ runs: [{ id: runId,
      where: { machineId: 'machine-a', directory: '/repo',
        ...(sessionPlacement === undefined ? {} : { sessionPlacement }) }, startedBy: 'user',
      outsideServiceOrigins: ['https://outside.example:8443'],
      stepProgressCurrentness: { recordId: rootId, attempt: '0', contentRevision: '4' },
      stepProgress: { completed: 1, total: 3, currentLoop: { completed: 1, total: 4 } } },
      { id: unreadableId, where: null, startedBy: null, stepProgress: null, stepProgressCurrentness: null, outsideServiceOrigins: null }],
      metadataByRunId: { [unreadableId]: { kind: 'unavailable', reason: 'content_unavailable' } } });
    // FIN M3: a readable unnamed snapshot uses its frozen step, while Where remains available.
    expect(result.metadataByRunId[runId]).toMatchObject({ kind: 'available', value: { title: 'work' } });
    const detail = await owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: {} });
    expect(detail.run.outsideServiceOrigins).toEqual(['https://outside.example:8443']);
    expect(detail.run.stepProgress).toEqual(result.runs[0]?.stepProgress);
    expect(detail.run.stepProgressCurrentness).toEqual(result.runs[0]?.stepProgressCurrentness);
  });

  it('returns a failed Run’s saved item cause from its existing root read', async () => {
    const snapshot = runSnapshot();
    const root = storedRootInvocation(snapshot);
    const errorCode = SAVED_CONTENT_AUTHORSHIP_REQUIRED;
    const failureCause = { phase: 'dispatch', errorClass: 'Error', errorCode, httpStatus: null,
      details: { savedContentKind: 'preset' } } as const;
    const progress = WorkflowProgressEnvelopeV1Schema.parse({ ...root.progress, reason: { code: errorCode, failureCause } });
    const rootProgress = { index: { ...root.index, lifecycle: 'failed' }, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(
      sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: {
        v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
        recordId: root.index.id, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0',
      }, progress })) };
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      if (operation.operation !== 'get') throw new Error('unexpected_storage_read');
      return { ...snapshot, run: { ...snapshot.run, state: 'failed', errorCode, finishedAt: snapshot.run.updatedAt }, rootProgress };
    } }));
    const read = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs: owner });
    await expect(read({ actionId: 'workflow.run.get', input: { runId, includeUsage: false }, context: { surface: 'cli' } }))
      .resolves.toMatchObject({ run: { state: 'failed', errorCode }, failureCause });
  });

  it.each(['plain', 'e2ee'] as const)('projects only the no-work summary from the existing %s root read', async mode => {
    const snapshot = runSnapshot();
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const { encryption, census } = await currentRunAccountFixture(mode);
    const key = await prepareWorkflowRunDataKeyV1({ accountId: census.ownerAccountId, encryption, census, randomBytes });
    const dataKey = key.recipientKeyEnvelopes[0]?.encryptedDataKey ?? null;
    snapshot.keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({
      ...census, dataEncryptionKey: dataKey, callerDataEncryptionKey: dataKey,
    });
    Object.assign(snapshot, sealWorkflowRunAcceptedEnvelopesV1({
      ...key.runCrypto, randomBytes, accountId: census.ownerAccountId, runId,
      acceptedSnapshot: acceptedSnapshotResult.snapshot,
    }));
    const root = storedRootInvocation(snapshot);
    const authoredSummary = 'All deployment checks passed';
    for (const reason of ['no_work', 'unchanged'] as const) {
      const run = { ...snapshot.run, state: 'skipped' as const, skippedReason: reason };
      const progress = WorkflowProgressEnvelopeV1Schema.parse({
        ...root.progress, reason: { code: reason, message: reason === 'no_work' ? authoredSummary : 'Internal unchanged diagnostic' },
      });
      const rootProgress = { index: { ...root.index, lifecycle: 'skipped' }, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(
        sealWorkflowProgressStoredEnvelopeV1({ ...key.runCrypto, randomBytes, binding: {
          v: 1, purpose: 'invocation_progress', accountId: census.ownerAccountId, runId,
          recordId: root.index.id, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0',
        }, progress })) };
      const reads: string[] = [];
      const owner = createWorkflowAccountRunActionOwner({
        ...ownerDeps({ execute: async operation => {
          reads.push(operation.operation);
          if (operation.operation === 'get') return { ...snapshot, run, rootProgress };
          if (operation.operation !== 'list') throw new Error('unexpected_storage_read');
          return {
            runs: [run], displayEnvelopesByRunId: { [runId]: snapshot.displayEnvelope },
            keyCensusByRunId: { [runId]: snapshot.keyCensus }, rootProgressByRunId: { [runId]: rootProgress },
          };
        } }), resolveEncryption: async () => encryption, randomBytes,
      });
      const list = await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} });
      const detail = await owner.execute({ actionId: 'workflow.run.get', input: { runId, includeUsage: false }, context: {} });
      const expected = reason === 'no_work' ? authoredSummary : undefined;
      expect([list.runs[0]?.skippedSummary, detail.run.skippedSummary]).toEqual([expected, expected]);
      expect(reads).toEqual(['list', 'get']);
    }
  });

  it.each(['unreadable', 'child', 'foreign-envelope', 'missing'] as const)
  ('binds root count currentness independently of private readability (%s)', async (scenario) => {
    const snapshot = runSnapshot();
    const rootId = 'root-list-token';
    const index = { id: rootId, runId, sequence: scenario === 'child' ? '1' : '0',
      parentRecordId: scenario === 'child' ? 'another-root' : null, memberOrdinal: '0', attempt: '0',
      contentRevision: '9', lifecycle: 'running', createdAt: snapshot.run.createdAt, updatedAt: snapshot.run.updatedAt };
    const contentEnvelope = JSON.stringify({ t: 'plain', v: { v: 2,
      binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1',
        runId: scenario === 'foreign-envelope' ? 'other-run' : runId, recordId: rootId,
        sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' }, content: scenario === 'foreign-envelope'
          ? { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
            blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId }
          : { malformed: true } } });
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async (operation) => {
      if (operation.operation === 'get') return { ...snapshot,
        ...(scenario === 'missing' ? {} : { rootProgress: { index, contentEnvelope } }) };
      if (operation.operation === 'invocations.list') return { invocations: [] };
      if (operation.operation !== 'list') throw new Error('lean_list_must_not_read_detail');
      return { runs: [snapshot.run], displayEnvelopesByRunId: { [runId]: snapshot.displayEnvelope },
        keyCensusByRunId: { [runId]: snapshot.keyCensus },
        rootProgressByRunId: scenario === 'missing' ? {} : { [runId]: { index, contentEnvelope } } };
    } }));
    await expect(owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} }))
      .resolves.toMatchObject({ runs: [{ startedBy: 'user', where: { machineId: 'machine-a', directory: '/repo' },
        stepProgress: scenario === 'missing' ? undefined : null, stepProgressCurrentness: scenario === 'unreadable'
          ? { recordId: rootId, attempt: '0', contentRevision: '9' } : scenario === 'missing' ? undefined : null }] });
    const direct = await owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: {} });
    expect(direct.run).toMatchObject({ stepProgress: scenario === 'missing' ? undefined : null, stepProgressCurrentness: scenario === 'unreadable'
      ? { recordId: rootId, attempt: '0', contentRevision: '9' } : scenario === 'missing' ? undefined : null });
  });

  it('narrows a listed resource to the explicit Machine and refuses restrictions the batch cannot represent', async () => {
    const snapshot = runSnapshot();
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async (operation) => {
      if (operation.operation !== 'list') throw new Error('must_not_read_unrestricted_summary_batch');
      const request = operation.request as Readonly<{ machineId?: string }>;
      return {
        runs: request.machineId === 'machine-a' ? [snapshot.run] : [],
        displayEnvelopesByRunId: { [runId]: snapshot.displayEnvelope },
        keyCensusByRunId: { [runId]: snapshot.keyCensus },
      };
    } }));
    const target = { kind: 'machine' as const, machineId: 'machine-a' };
    await expect(owner.execute({ actionId: 'workflow.run.list', input: {}, context: { externalActionTarget: target } }))
      .resolves.toMatchObject({ runs: [{ id: runId }] });
    await expect(owner.execute({ actionId: 'workflow.run.list', input: { machineId: 'machine-b' }, context: { externalActionTarget: target } }))
      .rejects.toMatchObject({ code: 'target_unavailable' });
    await expect(owner.execute({ actionId: 'workflow.run.summaries', input: { sourceArtifactIds: ['def-1'] }, context: { externalActionTarget: target } }))
      .rejects.toMatchObject({ code: 'target_unavailable' });
  });

  it.each(['plain', 'e2ee'] as const)('reads addressed suite results from one retained page (%s)', async mode => {
    const stored = runSnapshot();
    const { encryption, census } = await currentRunAccountFixture(mode);
    const key = await prepareWorkflowRunDataKeyV1({ accountId: census.ownerAccountId, encryption, census, randomBytes });
    const envelope = key.recipientKeyEnvelopes[0]?.encryptedDataKey ?? null;
    const keyCensus = { ...census, dataEncryptionKey: envelope, callerDataEncryptionKey: envelope };
    const childRefs = ['builtin:bad', 'builtin:unavailable', 'builtin:good', 'builtin:unreached'];
    const suite = await materializeWorkflowAcceptedSnapshotV1({
      definition: { version: 1, purpose: 'suite', blocks: childRefs.map((workflowRef, position) => ({
        kind: 'workflow', id: `test-${position}`, workflowRef, input: {}, onFailure: { then: 'continue' },
      })) },
      admission: { kind: 'user' },
      effects: { resolveTargetAvailability: async () => true,
        readWorkflowDefinition: async workflowRef => ({ definition: { ...definition, purpose: 'test' }, sourceKey: workflowRef }) },
      context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    });
    if (!suite.ok) throw new Error(JSON.stringify(suite.error));
    const runCrypto = { ...key.runCrypto, randomBytes };
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      ...runCrypto, binding: { v: 1, purpose: 'accepted_snapshot', accountId: census.ownerAccountId, runId },
      acceptedSnapshot: suite.snapshot,
    }));
    const root = storedRootInvocation(stored);
    const invocation = (index: typeof root.index, progress: typeof root.progress) => ({
      index,
      contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        ...runCrypto, binding: { v: 1, purpose: 'invocation_progress', accountId: census.ownerAccountId, runId,
          recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
          memberOrdinal: index.memberOrdinal, attempt: index.attempt }, progress,
      })),
    });
    const rootProgress = invocation({ ...root.index, lifecycle: 'failed' },
      { ...root.progress, reason: { code: 'workflow_tests_failed' } });
    const members = ['failed', 'failed', 'completed'] as const;
    const memberRows = members.map((lifecycle, position) => {
      const id = `member-${position}`;
      return invocation({ ...root.index, id, lifecycle, parentRecordId: root.index.id,
        sequence: String(position + 1), memberOrdinal: String(position) },
      { ...root.progress, logicalInvocationRecordId: id, blockKind: 'workflow',
        invocationPath: { blockId: `test-${position}`, scope: [] },
        ...(position === 1 ? { reason: { code: 'workflow_not_set_up' } } : {}) });
    });
    const reads: string[] = [];
    const run = { ...stored.run, state: 'failed' as const, finishedAt: stored.run.updatedAt };
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        reads.push(operation.operation);
        return { runs: [run], acceptedEnvelopesByRunId: { [runId]: acceptedEnvelope },
          keyCensusByRunId: { [runId]: keyCensus }, rootProgressByRunId: { [runId]: rootProgress },
          invocationProgressByRunId: { [runId]: [rootProgress, ...memberRows] } };
      } }),
      resolveEncryption: async () => encryption, randomBytes,
    });
    const input = WorkflowRunSummariesRequestV1Schema.parse({ runIds: [runId] });
    expect(await owner.execute({ actionId: 'workflow.run.summaries', input, context: {} })).toEqual({
      runSummaries: [{ runId, purpose: 'suite', outcome: 'failed', errorCode: 'workflow_tests_failed', at: run.finishedAt,
        memberResults: ['failed', 'not_set_up', 'passed', 'not_run'].map((outcome, position) => ({
          workflowRef: childRefs[position], blockId: `test-${position}`, outcome, at: run.finishedAt,
          ...(outcome === 'not_set_up' ? { errorCode: 'workflow_not_set_up' } : {}),
          ...(outcome === 'not_run' ? {} : { invocationId: `member-${position}` }),
        })),
      }],
    });
    expect(reads).toEqual(['summaries']);
  });

  it('preserves the Run bytes outside repository Tests inside saved Suites and measures 100 member addresses', async () => {
    const stored = runSnapshot();
    const repoRef = 'repo:.happier/workflows/payment.yaml';
    const savedRef = 'bbb97ead-1bd4-4010-863b-6e8acceb41b7';
    const source = { kind: 'repo' as const, workflow: repoRef, digest: 'a'.repeat(64), branch: 'main',
      checkout: { projectKey: 'project', workspace: { serverId: 'home', workspaceId: 'checkout',
        machineId: 'machine-a', rootPath: '/private/folder' } } };
    const saved = { kind: 'saved' as const, definitionId: 'c30d9c4c-e422-4730-b9e5-5da4d4a0cdc2',
      revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: null };
    const automation = { kind: 'automation' as const, automationId: 'automation' };
    const context = { inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' as const },
      workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
      origin: { kind: 'direct' as const }, authorization: { principal: { kind: 'host' as const } } };
    const root = storedRootInvocation(stored);
    const execute = async (acceptedEnvelope: string) => {
      const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async () => ({
        runs: [{ ...stored.run, state: 'succeeded', finishedAt: stored.run.updatedAt }],
        acceptedEnvelopesByRunId: { [runId]: acceptedEnvelope }, keyCensusByRunId: { [runId]: stored.keyCensus },
        invocationProgressByRunId: { [runId]: [root] },
      }) }));
      return JSON.stringify(await owner.execute({ actionId: 'workflow.run.summaries', input: { runIds: [runId] }, context: {} }));
    };
    const record = async (rootSource: typeof source | typeof saved | typeof automation, ref: string, count: number,
      observation?: Omit<typeof source, 'branch'> & { branch: string | null }) => {
      const accepted = await materializeWorkflowAcceptedSnapshotV1({
        definition: count === 0 ? { ...definition, purpose: 'test' } : { version: 1, purpose: 'suite',
          blocks: Array.from({ length: count }, (_, position) => ({ kind: 'workflow', id: `test-${position}`, workflowRef: ref,
            input: {}, onFailure: { then: 'continue' } })) },
        admission: { kind: 'user' },
        effects: { resolveTargetAvailability: async () => true,
          readWorkflowDefinition: async child => ({ definition: { ...definition, purpose: 'test' },
            sourceKey: formatWorkflowDefinitionRefV1(child), ...(observation ? { acceptedSource: observation } : {}) }) },
        context: { ...context, source: rootSource },
      });
      if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
      const envelopes = sealWorkflowRunAcceptedEnvelopesV1({ mode: 'plain', accountId: stored.keyCensus.ownerAccountId,
        runId, acceptedSnapshot: accepted.snapshot });
      return { envelopes, summary: await execute(envelopes.acceptedEnvelope) };
    };
    for (const [label, rootSource, ref, count] of [
      ['direct repository Test', source, repoRef, 0],
      ['repository Suite', { ...source, workflow: 'repo:.happier/workflows/release.yaml' }, repoRef, 1],
      ['saved Suite with saved members', saved, savedRef, 1],
      ['automation Run', automation, repoRef, 1],
    ] as const) {
      const before = await record(rootSource, ref, count);
      const after = await record(rootSource, ref, count, source);
      expect(after, label).toEqual(before);
      expect(after.envelopes.acceptedEnvelope, label).not.toContain('frozenRepositoryTestSources');
      expect(after.summary, label).not.toContain('repositorySource');
      const hash = (value: string) => createHash('sha256').update(value).digest('hex');
      console.info(`Unchanged Run bytes (${label}): ${hash(JSON.stringify(after.envelopes))} ${hash(after.summary)}`);
    }
    const before = await record(saved, repoRef, 100);
    const after = await record(saved, repoRef, 100, source);
    expect(JSON.parse(before.summary).runSummaries[0].memberResults).toHaveLength(100);
    expect(JSON.parse(after.summary).runSummaries[0].memberResults).toHaveLength(100);
    const sizes = [Buffer.byteLength(before.summary), Buffer.byteLength(after.summary)];
    console.info(`Addressed summary, 100 members: ${sizes[0]} → ${sizes[1]} bytes`);
    const oldMembers = JSON.parse(before.summary).runSummaries[0].memberResults;
    const newMembers = JSON.parse(after.summary).runSummaries[0].memberResults;
    const detached = await record(saved, repoRef, 1, { ...source, branch: null });
    expect(detached.summary).not.toContain('/private/folder');
    expect(JSON.parse(detached.summary).runSummaries[0].memberResults[0]).toHaveProperty('repositorySource.branch', null);
    expect(oldMembers[0]).not.toHaveProperty('repositorySource');
    expect(newMembers[0]).toHaveProperty('repositorySource.branch', 'main');
  });

  it.each(['plain', 'e2ee'] as const)('retains only repository Test source in addressed saved Suites (%s)', async mode => {
    const stored = runSnapshot();
    const { encryption, census } = await currentRunAccountFixture(mode);
    const key = await prepareWorkflowRunDataKeyV1({ accountId: census.ownerAccountId, encryption, census, randomBytes });
    const envelope = key.recipientKeyEnvelopes[0]?.encryptedDataKey ?? null;
    const keyCensus = { ...census, dataEncryptionKey: envelope, callerDataEncryptionKey: envelope };
    const childRefs = ['repo:.happier/workflows/bad.yaml', 'bbb97ead-1bd4-4010-863b-6e8acceb41b7', 'builtin:good', 'builtin:unreached'];
    const definitionId = 'c30d9c4c-e422-4730-b9e5-5da4d4a0cdc2';
    const workspace = { serverId: 'home', workspaceId: 'checkout', machineId: 'machine-a', rootPath: '/private/folder' };
    const branch = 'original-branch';
    const suite = await materializeWorkflowAcceptedSnapshotV1({
      definition: { version: 1, purpose: 'suite', blocks: childRefs.map((workflowRef, position) => ({
        kind: 'workflow', id: `test-${position}`, workflowRef, input: {}, onFailure: { then: 'continue' },
      })) },
      admission: { kind: 'user' },
      effects: { resolveTargetAvailability: async () => true,
        readWorkflowDefinition: async ref => ({ definition: { ...definition, purpose: 'test' }, sourceKey: formatWorkflowDefinitionRefV1(ref),
          ...(ref.kind === 'repo' ? { acceptedSource: { kind: 'repo' as const, workflow: childRefs[0]!, digest: 'a'.repeat(64),
            branch, checkout: { projectKey: 'project', workspace } } } : {}) }) },
      context: { source: { kind: 'saved', definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: null }, inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    });
    if (!suite.ok) throw new Error(JSON.stringify(suite.error));
    const runCrypto = { ...key.runCrypto, randomBytes };
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      ...runCrypto, binding: { v: 1, purpose: 'accepted_snapshot', accountId: census.ownerAccountId, runId },
      acceptedSnapshot: suite.snapshot,
    }));
    if (mode === 'e2ee') {
      expect(acceptedEnvelope).not.toContain(branch);
      expect(acceptedEnvelope).not.toContain(workspace.rootPath);
    }
    const root = storedRootInvocation(stored);
    const invocation = (index: typeof root.index, progress: typeof root.progress) => ({
      index,
      contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        ...runCrypto, binding: { v: 1, purpose: 'invocation_progress', accountId: census.ownerAccountId, runId,
          recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
          memberOrdinal: index.memberOrdinal, attempt: index.attempt }, progress,
      })),
    });
    const rootProgress = invocation({ ...root.index, lifecycle: 'failed' },
      { ...root.progress, reason: { code: 'workflow_tests_failed' } });
    const members = ['failed', 'failed', 'completed'] as const;
    const memberRows = members.map((lifecycle, position) => {
      const id = `member-${position}`;
      return invocation({ ...root.index, id, lifecycle, parentRecordId: root.index.id,
        sequence: String(position + 1), memberOrdinal: String(position) },
      { ...root.progress, logicalInvocationRecordId: id, blockKind: 'workflow',
        invocationPath: { blockId: `test-${position}`, scope: [] },
        ...(position === 1 ? { reason: { code: 'workflow_not_set_up' } } : {}) });
    });
    const reads: string[] = [];
    const run = { ...stored.run, state: 'failed' as const, finishedAt: stored.run.updatedAt };
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        reads.push(operation.operation);
        return { runs: [run], acceptedEnvelopesByRunId: { [runId]: acceptedEnvelope },
          keyCensusByRunId: { [runId]: keyCensus }, rootProgressByRunId: { [runId]: rootProgress },
          invocationProgressByRunId: { [runId]: [rootProgress, ...memberRows] } };
      } }),
      resolveEncryption: async () => encryption, randomBytes,
    });
    const input = WorkflowRunSummariesRequestV1Schema.parse({ runIds: [runId] });
    const result = await owner.execute({ actionId: 'workflow.run.summaries', input, context: {} });
    expect(JSON.stringify(result)).not.toContain(workspace.rootPath);
    expect(result).toEqual({
      runSummaries: [{ runId, purpose: 'suite', outcome: 'failed', errorCode: 'workflow_tests_failed', at: run.finishedAt,
        memberResults: ['failed', 'not_set_up', 'passed', 'not_run'].map((outcome, position) => ({
          ...(position === 0 ? { repositorySource: { branch, checkout: {
            projectKey: 'project', workspace: { serverId: 'home', workspaceId: 'checkout' },
          } } } : {}),
          workflowRef: childRefs[position], blockId: `test-${position}`, outcome, at: run.finishedAt,
          ...(outcome === 'not_set_up' ? { errorCode: 'workflow_not_set_up' } : {}),
          ...(outcome === 'not_run' ? {} : { invocationId: `member-${position}` }),
        })),
      }],
    });
    expect(reads).toEqual(['summaries']);
  });

  it.each(['plain', 'e2ee'] as const)('names the control a failed test missed, and keeps it from the Home (%s)', async mode => {
    const stored = runSnapshot();
    const { encryption, census } = await currentRunAccountFixture(mode);
    const locator = 'role=button[name="Save filter"]';
    const literal = (value: unknown) => ({ kind: 'literal', value });
    const click = { kind: 'action', id: 'save', name: 'Save the filter', actionId: 'browser.automation.click', input: {
      v: literal(1), automationRequestId: literal('click'), browserSessionId: literal('ledger'), viewId: literal('ledger'),
      navigationGeneration: literal(0), requestedBy: literal('user'), requesterRef: literal({ kind: 'user', id: census.ownerAccountId }),
      actionKind: literal('click'), payload: literal({ locator, button: 'left' }) } };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
      definition: { version: 1, purpose: 'test', blocks: [click] }, admission: { kind: 'user' },
      effects: { resolveTargetAvailability: async () => true, readActionContract: async actionId =>
        freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))) },
      context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const finishedAt = stored.run.updatedAt;
    const reasons = ['selector_not_found', 'selector_ambiguous', 'navigation_failed'];
    const origin = { kind: 'automation', automationId: 'automation-1' } as const;
    const page = { runs: [] as unknown[], acceptedEnvelopesByRunId: {} as Record<string, unknown>, keyCensusByRunId: {} as Record<string, unknown>,
      rootProgressByRunId: {} as Record<string, unknown>, invocationProgressByRunId: {} as Record<string, unknown> };
    for (const id of reasons) {
      const key = await prepareWorkflowRunDataKeyV1({ accountId: census.ownerAccountId, encryption, census: { ...census, runId: id }, randomBytes });
      const wrapped = key.recipientKeyEnvelopes[0]?.encryptedDataKey ?? null;
      const row = (rowId: string, parentRecordId: string | null, sequence: string, progress: object) => {
        const index = WorkflowRunInvocationIndexV1Schema.parse({ id: rowId, runId: id, sequence, parentRecordId, memberOrdinal: '0',
          attempt: '0', contentRevision: '0', lifecycle: 'failed', createdAt: finishedAt, updatedAt: finishedAt });
        return { index, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
          ...key.runCrypto, randomBytes, binding: { v: 1, purpose: 'invocation_progress', accountId: census.ownerAccountId, runId: id,
            recordId: rowId, sequence, parentRecordId, memberOrdinal: '0', attempt: '0' },
          progress: WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', attempt: '0', logicalInvocationRecordId: rowId, ...progress }),
        })) };
      };
      const root = row(`${id}-root`, null, '0', { blockKind: 'root', invocationPath: { blockId: '$root', scope: [] }, reason: { code: 'workflow_tests_failed' } });
      page.runs.push({ ...stored.run, id, state: 'failed', finishedAt, ...(id === 'navigation_failed' ? { origin } : {}) });
      page.acceptedEnvelopesByRunId[id] = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        ...key.runCrypto, randomBytes, binding: { v: 1, purpose: 'accepted_snapshot', accountId: census.ownerAccountId, runId: id },
        acceptedSnapshot: accepted.snapshot }));
      page.keyCensusByRunId[id] = { ...census, runId: id, dataEncryptionKey: wrapped, callerDataEncryptionKey: wrapped };
      page.rootProgressByRunId[id] = root;
      page.invocationProgressByRunId[id] = [root, row(`${id}-step`, `${id}-root`, '1', { blockKind: 'action',
        invocationPath: { blockId: 'save', scope: [] }, reason: { code: id } })];
    }
    const requests: unknown[] = [];
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => { requests.push(operation); return page; } }),
      resolveEncryption: async () => encryption, randomBytes,
    });
    const failed = { purpose: 'test', outcome: 'failed', errorCode: 'workflow_tests_failed', failedStepTitle: 'Save the filter', at: finishedAt };
    expect(await owner.execute({ actionId: 'workflow.run.summaries', input: { runIds: reasons }, context: {} })).toEqual({ runSummaries: [
      { runId: 'selector_not_found', ...failed, failedStepInvocationId: 'selector_not_found-step', missingControl: { locator, ambiguous: false } },
      { runId: 'selector_ambiguous', ...failed, failedStepInvocationId: 'selector_ambiguous-step', missingControl: { locator, ambiguous: true } },
      { runId: 'navigation_failed', ...failed, failedStepInvocationId: 'navigation_failed-step', origin, ownerAccountId: census.ownerAccountId },
    ] });
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests)).not.toContain('Save filter');
    if (mode === 'e2ee') expect(JSON.stringify(page)).not.toContain('Save filter');
  });

  it.each(['plain', 'e2ee', 'e2ee without its key material'] as const)('finds the newest Run of named repository files without naming them to the Home (%s)', async mode => {
    const { encryption } = await currentRunAccountFixture(mode === 'plain' ? 'plain' : 'e2ee');
    const file = (name: string, branch: string | null = 'feature-coupon') => ({ projectIdentity: 'acme/shop', branch, normalizedRef: `repo:.happier/workflows/${name}.yaml` });
    const [cart, coupon, detached] = [file('cart'), file('coupon'), file('cart', null)];
    const red = { runId: 'run-coupon', state: 'failed', errorCode: 'workflow_tests_failed' };
    const requests: string[] = [];
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        requests.push(JSON.stringify(operation));
        if (operation.operation !== 'summaries' || !('repositoryWorkflowLookupKeys' in operation.request)) throw new Error('unexpected_storage_operation');
        // One answer per page: the reader follows what is left. The second file asked is the red one.
        const [first, ...rest] = operation.request.repositoryWorkflowLookupKeys;
        return { repositorySummaries: [{ repositoryWorkflowLookupKey: first, lastRun: rest.length === 0 ? red : null }],
          remainingRepositoryWorkflowLookupKeys: rest };
      } }),
      resolveEncryption: async () => mode === 'e2ee without its key material' ? { kind: 'available', witness: encryption.witness } : encryption,
    });
    const read = (context: ActionExecutorContext) => owner.execute({ actionId: 'workflow.run.summaries', input: { repositoryWorkflows: [cart, detached, coupon] }, context });
    const locked = mode === 'e2ee without its key material';
    expect(await read({ serverIdentityId: runFixtureHomeId })).toEqual({ repositoryWorkflowSummaries: [
      { ...cart, lastRun: null }, { ...detached, lastRun: null }, { ...coupon, lastRun: locked ? null : red } ] });
    expect(requests).toHaveLength(locked ? 0 : 2);
    for (const request of requests) expect(request).not.toMatch(/acme|coupon|cart/);

    requests.length = 0;
    expect(await read({})).toMatchObject({ repositoryWorkflowSummaries: [{ lastRun: null }, { lastRun: null }, { lastRun: null }] });
    expect(requests).toEqual([]);
    expect(WorkflowRunSummariesRequestV1Schema.safeParse({ repositoryWorkflows: [cart] }).success).toBe(false);
  });

  it.each(['plain', 'e2ee'] as const)('lists repository Workflow history using opaque current and predecessor keys (%s)', async mode => {
    const { encryption } = mode === 'e2ee' ? await currentE2eeRunAccountFixture() : await currentRunAccountFixture('plain');
    const cart = { projectIdentity: 'acme/shop', branch: 'feature-cart', normalizedRef: 'repo:.happier/workflows/cart.yaml' };
    const coupon = { ...cart, normalizedRef: 'repo:.happier/workflows/coupon.yaml' };
    const detached = { ...cart, branch: null };
    const previousRoot = new Uint8Array(32).fill(153);
    const scope = { homeId: runFixtureHomeId, accountId: 'account-1' };
    const previousAccount = { mode, contentRoot: previousRoot };
    const cartKey = deriveRepositoryWorkflowLookupKeyV1({ ...scope, ...cart }, previousAccount);
    const couponKey = deriveRepositoryWorkflowLookupKeyV1({ ...scope, ...coupon }, previousAccount);
    if (!cartKey || !couponKey) throw new Error('Invalid repository Workflow key fixture');
    const row = projectWorkflowRunMembershipV1(runSnapshot().run);
    const rows = [{ ...row, id: 'run-cart', state: 'failed' }, { ...row, id: 'run-coupon', state: 'succeeded' }];
    const requests: string[] = [];
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        requests.push(JSON.stringify(operation));
        if (operation.operation !== 'list' || !('repositoryWorkflowLookupKeys' in operation.request)
          || !Array.isArray(operation.request.repositoryWorkflowLookupKeys)) throw new Error('expected_opaque_repository_list');
        const requestedKeys: readonly unknown[] = operation.request.repositoryWorkflowLookupKeys;
        const selected = rows.filter((_, index) => requestedKeys.includes(index === 0 ? cartKey : couponKey));
        return { projection: 'membership', runs: selected, nextCursor: 'next-page',
          repositoryWorkflowLookupKeyByRunId: { 'run-cart': cartKey, 'run-coupon': couponKey } };
      } }),
      resolveReadEncryption: async () => ({ ...encryption, readPredecessorHistory: async () => ({
        legacyContentKey: new Uint8Array(32), predecessorContentRoots: [previousRoot.slice()],
      }) }),
    });
    const input = WorkflowActionInputSchemasV1['workflow.run.list'].parse({
      projection: 'membership', repositoryWorkflows: [coupon, detached, cart], states: ['succeeded', 'failed'], cursor: 'before', limit: 8,
    });
    const result = await owner.execute({ actionId: 'workflow.run.list', input, context: { serverIdentityId: runFixtureHomeId } });
    expect(result).toEqual({ projection: 'membership', runs: rows, metadataByRunId: {}, nextCursor: 'next-page',
      repositoryWorkflowIndexByRunId: { 'run-cart': 2, 'run-coupon': 0 } });
    expect(requests).toHaveLength(1);
    const request = JSON.parse(requests[0]).request;
    expect(request).toMatchObject({
      states: ['succeeded', 'failed'], cursor: 'before', limit: 8,
      repositoryWorkflowLookupKeys: expect.arrayContaining([cartKey, couponKey]),
    });
    expect(request.repositoryWorkflowLookupKeys).toHaveLength(mode === 'e2ee' ? 4 : 2);
    expect(requests[0]).not.toMatch(/acme|coupon|cart/);
    const detachedInput = WorkflowActionInputSchemasV1['workflow.run.list'].parse({ projection: 'membership', repositoryWorkflows: [detached] });
    expect(await owner.execute({ actionId: 'workflow.run.list', input: detachedInput, context: { serverIdentityId: runFixtureHomeId } }))
      .toEqual({ projection: 'membership', runs: [], metadataByRunId: {}, repositoryWorkflowIndexByRunId: {} });
    expect(requests).toHaveLength(1);
    expect(WorkflowRunListRequestV1Schema.safeParse(input).success).toBe(false);
    expect(WorkflowActionInputSchemasV1['workflow.run.list'].safeParse({ projection: 'membership', repositoryWorkflowLookupKeys: [cartKey] }).success).toBe(false);
  });

  it.each([
    { response: { status: 400, data: { error: 'invalid-params' } } },
    { status: 400, code: 'invalid-params' },
  ])('preserves the older Home rejection of extended Run list selections', async nativeRefusal => {
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async () => {
      throw Object.assign(new Error('Home refused the list request'), nativeRefusal);
    } }));
    for (const selection of [
      { repositoryWorkflows: [{ projectIdentity: 'acme/shop', branch: 'main', normalizedRef: 'repo:.happier/workflows/cart.yaml' }] },
      { order: 'finished_at', states: ['succeeded', 'failed'], sourceArtifactIds: ['saved-workflow'] },
    ]) {
      const input = WorkflowActionInputSchemasV1['workflow.run.list'].parse({ projection: 'membership', ...selection });
      await expect(owner.execute({ actionId: 'workflow.run.list', input, context: { serverIdentityId: runFixtureHomeId } }))
        .rejects.toMatchObject({ errorCode: 'invalid_input',
          failureCause: { phase: 'workflow.run.list', errorCode: 'invalid-params', httpStatus: 400 } });
    }
    await expect(owner.execute({ actionId: 'workflow.run.list', input: { projection: 'membership' }, context: { serverIdentityId: runFixtureHomeId } }))
      .rejects.toMatchObject({ code: 'storage_unavailable' });
  });

  it('allows host-owned Workflow Runs to read automation summaries while keeping API-restricted targets refused', async () => {
    const emptyResult = { automationSummaries: [], remainingAutomationIds: [] };
    const nonEmptyResult = { automationSummaries: [{ automationId: 'auto-1', lastRun: null }], remainingAutomationIds: [] };
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async (operation) => {
      expect(operation.operation).toBe('summaries');
      const request = operation.request as Readonly<{ automationIds?: readonly string[] }>;
      return request.automationIds?.length ? nonEmptyResult : emptyResult;
    } }));
    const workspaceTarget = { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } };
    const hostWorkflowContext = {
      externalActionTarget: workspaceTarget,
      actionCaller: {
        kind: 'workflowRun' as const,
        runId,
        authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const },
      },
    };
    await expect(owner.execute({ actionId: 'workflow.run.summaries', input: { automationIds: [] }, context: hostWorkflowContext }))
      .resolves.toEqual(emptyResult);
    await expect(owner.execute({ actionId: 'workflow.run.summaries', input: { automationIds: ['auto-1'] }, context: hostWorkflowContext }))
      .resolves.toEqual(nonEmptyResult);
    await expect(owner.execute({
      actionId: 'workflow.run.summaries',
      input: { automationIds: ['auto-1'] },
      context: {
        externalActionTarget: workspaceTarget,
        actionCaller: {
          kind: 'workflowRun' as const,
          runId,
          authorization: {
            principal: { kind: 'api' as const, principalId: 'principal-1', credentialId: 'cred-1' },
            admittedPermissionCeiling: 'default' as const,
          },
        },
      },
    })).rejects.toMatchObject({ code: 'target_unavailable' });
  });

  it('rejoins the frozen Team choice but rejects a different explicit admission audience', async () => {
    const snapshot = runSnapshot();
    snapshot.keyCensus.visibleTeamId = 'team-a';
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation !== 'get') throw new Error('must_not_repeat_admission');
        return snapshot;
      } }),
      definitions: { get: async () => { throw new Error('must_not_read_mutable_grants_on_rejoin'); } },
    });
    const source = { kind: 'saved' as const, definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 } };
    const context = { callerPermissionMode: 'safe-yolo', defaultSessionId: 'origin-1',
      externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } } };
    await expect(owner.execute({ actionId: 'workflow.run.start', input: { runId, source }, context }))
      .resolves.toMatchObject({ admission: 'existing' });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: { runId, source: { ...source, visibleTeamId: 'team-a' } }, context }))
      .resolves.toMatchObject({ admission: 'existing' });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: { runId, source: { ...source, visibleTeamId: 'team-b' } }, context }))
      .rejects.toMatchObject({ code: 'currentness_conflict' });
  });

  it('does not rejoin an exact accepted admission after its authorization is revoked', async () => {
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async () => runSnapshot() }),
      isAcceptedAuthorizationCurrent: async () => false,
    });
    await expect(owner.execute({ actionId: 'workflow.run.start', input: {
      runId, source: { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 } },
    }, context: {
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } },
    } })).rejects.toMatchObject({ code: 'run_access_denied' });
  });

  it('discloses nothing from an asynchronous read after Account retirement and performs no later mutation', async () => {
    const snapshot = runSnapshot();
    let retired = false;
    let writes = 0;
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async (operation) => {
        if (operation.operation === 'get') { retired = true; return snapshot; }
        if (operation.operation === 'invocations.list') return { invocations: [] };
        writes += 1;
        return { run: snapshot.run, intent: 'cancel_requested' };
      } }),
      assertCurrent: () => { if (retired) throw Object.assign(new Error('account_retired'), { code: 'account_retired' }); },
    });
    await expect(owner.execute({ actionId: 'workflow.run.get', input: { runId }, context: {} })).rejects.toMatchObject({ code: 'account_retired' });
    await expect(owner.execute({ actionId: 'workflow.run.cancel', input: { runId, expectedRevision: 0 }, context: {} })).rejects.toMatchObject({ code: 'account_retired' });
    expect(writes).toBe(0);
  });

  it.each([false, true])('NDP-04: reads each causal leaf once and blocks group Retry with an active Action child (%s)', async (activeActionChild) => {
    const parallelId = '22222222-2222-4222-8222-222222222222';
    const causalSteps = [
      { id: '33333333-3333-4333-8333-333333333333', ordinal: '0', seq: '2', lifecycle: 'failed' as const, blockId: 'a' },
      { id: '44444444-4444-4444-8444-444444444444', ordinal: '1', seq: '3', lifecycle: 'cancelled' as const, blockId: 'b' },
      { id: '55555555-5555-4555-8555-555555555555', ordinal: '2', seq: '4', lifecycle: 'needs_attention' as const, blockId: 'c' },
    ];
    const snapshot = runSnapshot();
    snapshot.run.state = 'interrupted';
    snapshot.run.revision = 4;
    const root = storedRootInvocation(snapshot);
    const parallelIndex = {
      id: parallelId, runId, sequence: '1', parentRecordId: root.index.id, memberOrdinal: '0', attempt: '0', contentRevision: '0',
      lifecycle: 'failed' as const, createdAt: snapshot.run.createdAt, updatedAt: snapshot.run.updatedAt,
    };
    const parallelEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId: parallelId,
        sequence: parallelIndex.sequence, parentRecordId: parallelIndex.parentRecordId, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'group', scope: [] },
        blockKind: 'parallel', container: { kind: 'parallel', nextBranchOrdinal: '3' }, attempt: '0', logicalInvocationRecordId: parallelId,
        reason: { code: `container_fail_stop:${parallelId}` } },
    }));
    const leafRows = causalSteps.map((step) => {
      const actionChild = activeActionChild && step.blockId === 'c';
      const index = {
        id: step.id, runId, sequence: step.seq, parentRecordId: parallelId, memberOrdinal: step.ordinal, attempt: '0', contentRevision: '0',
        lifecycle: actionChild ? 'failed' as const : step.lifecycle, createdAt: snapshot.run.createdAt, updatedAt: snapshot.run.updatedAt,
      };
      const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId, recordId: step.id,
          sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: '0' },
        progress: {
          kind: 'happier.workflow-progress.v1', invocationPath: { blockId: step.blockId, scope: [{ kind: 'branch', blockId: 'group', branchId: `br-${step.blockId}` }] },
          attempt: '0', logicalInvocationRecordId: step.id,
          ...(actionChild ? {
            blockKind: 'action' as const,
            execution: { kind: 'action' as const, actionId: EXECUTION_RUN_START_ACTION_ID_V1, actionRequestId: 'start-child',
              localInputId: 'start-child', input: { waitForCompletion: true } },
            reason: { code: 'observation_timeout' },
          } : {
            blockKind: 'step' as const,
            execution: { kind: 'session' as const, sessionId: `sess-${step.blockId}`, localInputId: `input-${step.blockId}` },
            recovery: { conversation: 'same_conversation' as const, input: { kind: 'replacement' as const,
              value: { document: { text: 'retry', references: [], attachments: [] }, input: [] } } },
            ...(step.lifecycle === 'needs_attention' ? { uncertainPriorEffects: { activity: 'stopped' as const } } : {}),
          }),
          ...(step.lifecycle === 'cancelled' ? { reason: { code: `container_fail_stop:${parallelId}` } } : {}),
        },
      }));
      return { index, contentEnvelope };
    });
    const rows = [root, { index: parallelIndex, contentEnvelope: parallelEnvelope }, ...leafRows];
    const startedOps: string[] = [];
    const settledOps: string[] = [];
    let getCalls = 0;
    const observeCalls = new Map<string, number>();
    let releaseGet!: () => void;
    const getGate = new Promise<void>(resolve => { releaseGet = resolve; });
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async (operation) => {
        startedOps.push(operation.operation);
        if (operation.operation === 'get') {
          getCalls += 1;
          await getGate;
          settledOps.push('get');
          return snapshot;
        }
        if (operation.operation === 'invocations.get') {
          settledOps.push('invocations.get');
          return { invocation: { ...rows.find(row => row.index.id === operation.invocationId)!, parentRevision: 4 } };
        }
        if (operation.operation === 'invocations.list') {
          settledOps.push('invocations.list');
          return {
            invocations: rows.map(row => row.index), parentRevision: 4, keyCensus: snapshot.keyCensus,
            ...(operation.progressEnvelopes ? { progressEnvelopesByInvocationId: Object.fromEntries(rows.map(row => [row.index.id, row.contentEnvelope])) } : {}),
          };
        }
        throw new Error(`unexpected_storage_operation:${operation.operation}`);
      } }),
      observeRecovery: async ({ index }) => {
        observeCalls.set(index.id, (observeCalls.get(index.id) ?? 0) + 1);
        if (activeActionChild && index.id === causalSteps[2]!.id) return { activity: 'active', canReattach: false, canContinueConversation: false };
        return { activity: 'not_active', canReattach: false, canContinueConversation: true };
      },
    });
    const pending = owner.execute({
      actionId: 'workflow.run.invocations.get',
      input: { runId, invocationId: leafRows[0]!.index.id },
      context: { externalActionTarget: { kind: 'machine', machineId: 'machine-a' } },
    });
    await vi.waitFor(() => expect(startedOps).toContain('get'));
    await Promise.resolve();
    const concurrentBeforeGet = startedOps.includes('invocations.get');
    releaseGet();
    const result = await pending;
    expect(result).toMatchObject({
      invocation: {
        recoveryAvailability: {
          retry: activeActionChild ? { kind: 'unavailable', reason: 'invocation_not_recoverable' }
            : { kind: 'available', causalInvocationIds: expect.arrayContaining(causalSteps.map(s => s.id)) },
          continueSameConversation: { kind: activeActionChild ? 'unavailable' : 'available' },
        },
      },
    });
    expect(getCalls).toBe(1);
    expect(concurrentBeforeGet).toBe(true);
    for (const step of causalSteps) {
      expect(observeCalls.get(step.id)).toBe(1);
    }
    expect([...observeCalls.values()].reduce((sum, n) => sum + n, 0)).toBe(causalSteps.length);
  });

  it('NDP-05: workflow.run.wait uses progressEnvelopes list, one openAccepted, and skips terminal/unchanged post-wait re-scan', async () => {
    const stepCount = 10;
    const childDefinition = validateWorkflowDefinition({
      version: 1,
      defaults: {
        conversation: { kind: 'existing_session', sessionId: 'other-session', machineId: 'machine-a' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
      },
      blocks: ['work'],
    }).normalizedDefinition!;
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
      definition: childDefinition,
      context: {
        source: { kind: 'inline' }, inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct', originSessionId: 'origin-1' }, authorization: { principal: { kind: 'host' } },
      },
      admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true },
    });
    if (!accepted.ok) throw new Error('expected_accepted');
    const base = runSnapshot();
    const snapshot = {
      ...base,
      run: { ...base.run, state: 'running' as const, revision: 3 },
      acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
        acceptedSnapshot: accepted.snapshot,
      })),
    };
    const invocations = Array.from({ length: stepCount }, (_, i) => {
      const id = `99999999-9999-4999-8999-${String(i + 1).padStart(12, '0')}`;
      const index = {
        id, runId, sequence: String(i + 1), parentRecordId: '00000000-0000-4000-8000-000000000001',
        memberOrdinal: String(i), attempt: '0', contentRevision: '0', lifecycle: 'running' as const,
        createdAt: snapshot.run.createdAt, updatedAt: snapshot.run.updatedAt,
      };
      const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
          recordId: id, sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: '0' },
        progress: {
          kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'work', scope: [] },
          blockKind: 'step', attempt: '0', logicalInvocationRecordId: id,
          execution: { kind: 'session', sessionId: 'other-session', localInputId: `in-${i}` },
        },
      }));
      return { index, contentEnvelope };
    });
    const counts = { get: 0, list: 0, listWithEnvelopes: 0, invGet: 0, wait: 0 };
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({
        execute: async (operation) => {
          if (operation.operation === 'get') {
            counts.get += 1;
            return snapshot;
          }
          if (operation.operation === 'invocations.list') {
            counts.list += 1;
            if (operation.progressEnvelopes) counts.listWithEnvelopes += 1;
            return {
              invocations: invocations.map(r => r.index), parentRevision: 3, keyCensus: snapshot.keyCensus,
              ...(operation.progressEnvelopes ? {
                progressEnvelopesByInvocationId: Object.fromEntries(invocations.map(r => [r.index.id, r.contentEnvelope])),
              } : {}),
            };
          }
          if (operation.operation === 'invocations.get') {
            counts.invGet += 1;
            const found = invocations.find(r => r.index.id === operation.invocationId)!;
            return { invocation: { ...found, parentRevision: 3 } };
          }
          if (operation.operation === 'wait') {
            counts.wait += 1;
            return { observation: 'terminal', matchedCondition: 'terminal', run: { ...snapshot.run, state: 'succeeded', revision: 4, workflowCustodyState: 'settled' } };
          }
          throw new Error(`unexpected_storage_operation:${operation.operation}`);
        },
      }),
      doesImmediateEligibleStepTargetSession: ({ materializedLeaves, inputs, sessionId }) => {
        const conversation = resolveWorkflowAcceptedStepSelectionV1(materializedLeaves[0]!, undefined, inputs).selection.conversation;
        return conversation?.kind === 'existing_session' && conversation.sessionId === sessionId;
      },
    });
    await expect(owner.execute({
      actionId: 'workflow.run.wait',
      input: { runId, conditions: ['terminal'], timeoutSeconds: 120 },
      context: { surface: 'agent', defaultSessionId: 'caller-session', callerPermissionMode: 'yolo' },
    })).resolves.toMatchObject({ observation: 'terminal' });
    expect(counts).toEqual({ get: 1, list: 1, listWithEnvelopes: 1, invGet: 0, wait: 1 });
  });

  it('W3U-02: consumes server usageSummary with 0 invocation-page reads, honors summary_only, and preserves client fallback when omitted', async () => {
    const baseSnapshot = runSnapshot();
    const page1Id = '77777777-7777-4777-8777-000000000001';
    const page2Id = '77777777-7777-4777-8777-000000000002';
    const progressRow = (id: string, sequence: string, ordinal: string, inputTokens: number) => {
      const index = {
        id, runId, sequence, parentRecordId: '00000000-0000-4000-8000-000000000001',
        memberOrdinal: ordinal, attempt: '0', contentRevision: '1', lifecycle: 'completed' as const,
        createdAt: baseSnapshot.run.createdAt, updatedAt: baseSnapshot.run.updatedAt,
      };
      const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
          recordId: id, sequence, parentRecordId: index.parentRecordId, memberOrdinal: ordinal, attempt: '0' },
        progress: {
          kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'work', scope: [] },
          blockKind: 'step', attempt: '0', logicalInvocationRecordId: id,
          execution: { kind: 'detached_run', runId: 'exec-usage', localInputId: `in-${id}`, runtimeSelection: {} },
          usage: { inputTokens, outputTokens: 10 },
        },
      }));
      return { index, contentEnvelope };
    };
    const first = progressRow(page1Id, '1', '0', 100);
    const second = progressRow(page2Id, '2', '1', 50);

    const observedGetOps: Array<Record<string, unknown>> = [];
    let invocationListCalls = 0;
    let serveSummary = true;
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({
      execute: async (operation) => {
        if (operation.operation === 'get') {
          observedGetOps.push({ ...operation });
          return serveSummary
            ? { ...baseSnapshot, run: { ...baseSnapshot.run, usageSummary: { inputTokens: 150, outputTokens: 20, costUsd: 0.25 } } }
            : baseSnapshot;
        }
        if (operation.operation === 'invocations.list') {
          invocationListCalls += 1;
          const row = operation.cursor === 'page-2' ? second : first;
          return {
            invocations: [row.index],
            parentRevision: baseSnapshot.run.revision,
            keyCensus: baseSnapshot.keyCensus,
            progressEnvelopesByInvocationId: { [row.index.id]: row.contentEnvelope },
            ...(operation.cursor === 'page-2' ? {} : { nextCursor: 'page-2' }),
          };
        }
        throw new Error(`unexpected_storage_operation:${operation.operation}`);
      },
    }));

    // 1) Server-provided usageSummary avoids invocations.list completely.
    const fromServer = WorkflowRunGetResultV1Schema.parse(await owner.execute({
      actionId: 'workflow.run.get', input: { runId }, context: { surface: 'ui' },
    }));
    expect(observedGetOps.at(-1)).toEqual({ operation: 'get', runId, includeUsage: true });
    expect(invocationListCalls).toBe(0);
    expect(fromServer.usage).toEqual({ inputTokens: 150, outputTokens: 20, costUsd: 0.25 });
    expect(fromServer.run.usageSummary).toEqual({ inputTokens: 150, outputTokens: 20, costUsd: 0.25 });

    // 2) Omitted usageSummary with summary_only (E2EE or older Home UI open) skips client multi-page drain.
    serveSummary = false;
    invocationListCalls = 0;
    const summaryOnly = WorkflowRunGetResultV1Schema.parse(await owner.execute({
      actionId: 'workflow.run.get', input: { runId }, context: { surface: 'ui', workflowRunUsageMode: 'summary_only' },
    }));
    expect(observedGetOps.at(-1)).toEqual({ operation: 'get', runId, includeUsage: true });
    expect(invocationListCalls).toBe(0);
    expect(summaryOnly.usage).toBeUndefined();

    // 3) Omitted usageSummary without summary_only preserves complete client pagination fallback.
    const fallback = WorkflowRunGetResultV1Schema.parse(await owner.execute({
      actionId: 'workflow.run.get', input: { runId }, context: { surface: 'cli' },
    }));
    expect(observedGetOps.at(-1)).toEqual({ operation: 'get', runId, includeUsage: true });
    expect(invocationListCalls).toBe(2);
    expect(fallback.usage).toEqual({ inputTokens: 150, outputTokens: 20 });

    // 4) Explicit includeUsage: false omits storage includeUsage and reads 0 invocation pages.
    serveSummary = true;
    invocationListCalls = 0;
    const excluded = WorkflowRunGetResultV1Schema.parse(await owner.execute({
      actionId: 'workflow.run.get', input: { runId, includeUsage: false }, context: { surface: 'cli' },
    }));
    expect(observedGetOps.at(-1)).toEqual({ operation: 'get', runId });
    expect(invocationListCalls).toBe(0);
    expect(excluded.usage).toBeUndefined();
  });

  it('replays an edited step in its source Session while retaining a completed parallel sibling', async () => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const snapshot = acceptedSnapshotResult.snapshot;
    const leaf = (id: string, text = id) => ({
      kind: 'step', id, document: { text, references: [], attachments: [] }, input: [], result: { kind: 'text' },
    });
    const parallel = {
      kind: 'parallel', id: 'release', failurePolicy: 'collect_outcomes',
      branches: [
        { id: 'notes', blocks: [leaf('write-notes')] },
        { id: 'ci', blocks: [leaf('check-ci')] },
      ],
    };
    const normalize = (blocks: readonly unknown[]) => {
      const { normalizedDefinition } = validateWorkflowDefinition({ ...definition, blocks });
      if (!normalizedDefinition) throw new Error('parallel_definition_fixture_invalid');
      return normalizedDefinition;
    };
    const draft = normalize([parallel, leaf('publish')]);
    const revised = normalize([{ ...parallel, branches: [
      { id: 'notes', blocks: [{ ...leaf('write-notes', 'Release notes with exclusions'),
        execution: { conversation: { kind: 'origin_session' } } }] }, parallel.branches[1],
    ] }, leaf('publish')]);
    const sourceSessionId = 'source-session';
    const source = runSnapshot();
    source.run = { ...source.run, state: 'failed', sourceArtifactId: 'def-1' };
    const setSourceOrigin = async (originSessionId?: string) => {
      const original = await materializeWorkflowAcceptedSnapshotV1({
        definition: draft, admission: { kind: 'user' },
        context: { source: { kind: 'inline', sourceArtifactId: 'def-1' }, inputs: {},
          machineId: 'machine-a', workspaceTarget: snapshot.workspaceTarget, executionTarget: { kind: 'session' },
          origin: { kind: 'direct', ...(originSessionId ? { originSessionId } : {}) }, authorization: { principal: { kind: 'host' } } },
        effects: { resolveTargetAvailability: async () => true },
      });
      if (!original.ok) throw new Error(JSON.stringify(original.error));
      source.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId },
        acceptedSnapshot: original.snapshot,
      }));
    };
    await setSourceOrigin(sourceSessionId);
    const root = storedRootInvocation(source);
    type Progress = ReturnType<typeof WorkflowProgressEnvelopeV1Schema.parse>;
    const rows = new Map([[root.index.id, root]]);
    const add = (
      id: string, parentRecordId: string, memberOrdinal: string, lifecycle: WorkflowRunInvocationIndexV1['lifecycle'],
      progress: Pick<Progress, 'invocationPath' | 'blockKind' | 'frame' | 'container' | 'result'>,
    ) => {
      const index = WorkflowRunInvocationIndexV1Schema.parse({
        ...root.index, id, parentRecordId, memberOrdinal, lifecycle, sequence: String(rows.size),
      });
      const fact = WorkflowProgressEnvelopeV1Schema.parse({
        ...progress, kind: 'happier.workflow-progress.v1', logicalInvocationRecordId: id, attempt: index.attempt,
      });
      const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
          recordId: id, parentRecordId, memberOrdinal, sequence: index.sequence, attempt: index.attempt },
        progress: fact,
      }));
      rows.set(id, { index, progress: fact, contentEnvelope });
    };
    add('parallel', root.index.id, '0', 'failed', {
      invocationPath: { blockId: 'release', scope: [] }, blockKind: 'parallel',
      container: { kind: 'parallel', nextBranchOrdinal: '2' },
    });
    const branch = (branchId: string) => [{ kind: 'branch' as const, blockId: 'release', branchId }];
    const fromOccurrencePath = { blockId: 'write-notes', scope: branch('notes') };
    for (const [ordinal, branchId, lifecycle] of [['0', 'notes', 'failed'], ['1', 'ci', 'completed']] as const) {
      add(branchId, 'parallel', ordinal, lifecycle, {
        invocationPath: { blockId: 'release', scope: branch(branchId) }, blockKind: 'parallel',
        frame: { ownerBlockId: 'release', source: { kind: 'branch', branchId } },
        container: { kind: 'body', nextBlockOrdinal: lifecycle === 'completed' ? '1' : '0' },
      });
    }
    add('notes-attempt', 'notes', '0', 'failed', { invocationPath: fromOccurrencePath, blockKind: 'step' });
    add('ci-attempt', 'ci', '0', 'completed', {
      invocationPath: { blockId: 'check-ci', scope: branch('ci') }, blockKind: 'step', result: 'CI passed',
    });
    add('publish-attempt', root.index.id, '1', 'completed', {
      invocationPath: { blockId: 'publish', scope: [] }, blockKind: 'step', result: 'published',
    });
    const destinationRunId = '77777777-7777-4777-8777-777777777777';
    const openedIds: string[] = [];
    let indexPages = 0;
    let progressPages = 0;
    let pointReads = 0;
    let mayOpenSourceSession = true;
    let admittedStepSessionIds: readonly string[] | undefined;
    let written: Readonly<Record<string, unknown>> | undefined;
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({ execute: async operation => {
        if (operation.operation === 'get' && operation.runId === runId) return source;
        if (operation.operation === 'get') throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        if (operation.operation === 'invocations.list') {
          if (!operation.progressEnvelopes) {
            indexPages += 1;
            return { invocations: [...rows.values()].map(row => row.index), parentRevision: 0 };
          }
          progressPages += 1;
          const ids = new Set(Array.isArray(operation.invocationIds) ? operation.invocationIds : []);
          const selected = [...rows.values()].filter(row => ids.has(row.index.id));
          openedIds.push(...selected.map(row => row.index.id));
          return { invocations: selected.map(row => row.index), parentRevision: 0,
            progressEnvelopesByInvocationId: Object.fromEntries(selected.map(row => [row.index.id, row.contentEnvelope])) };
        }
        if (operation.operation === 'invocations.get') {
          pointReads += 1;
          openedIds.push(operation.invocationId);
          const row = rows.get(operation.invocationId);
          if (!row) throw new Error('unknown_fixture_invocation');
          return { invocation: { index: row.index, contentEnvelope: row.contentEnvelope, parentRevision: 0 } };
        }
        if (operation.operation === 'admit') {
          written = operation;
          return { kind: 'created', run: { ...source.run, id: destinationRunId } };
        }
        throw new Error('unexpected_storage_operation');
      } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: snapshot.workspaceTarget }),
      resolveMaterializationContext: async () => ({ effects: {
        resolveTargetAvailability: async (leaf, { sessionIds }) => {
          if (leaf.blockId === 'write-notes') admittedStepSessionIds = sessionIds;
          return !sessionIds.includes(sourceSessionId) || mayOpenSourceSession
            ? true : { code: 'target_unavailable', reason: 'session_unavailable' };
        },
      } }),
    });
    const input = WorkflowRunStartRequestV1Schema.parse({
      runId: destinationRunId,
      source: { kind: 'inline', sourceArtifactId: 'def-1', definition: revised,
        replay: { intent: 'from_occurrence', runId, sourceAttemptId: 'notes-attempt', fromOccurrencePath } },
    });
    const execute = (defaultSessionId?: string) => owner.execute({ actionId: 'workflow.run.start', input, context: {
      surface: 'ui', authority: 'present_user', callerPermissionMode: 'default', defaultSessionId,
      externalActionTarget: { kind: 'machine', machineId: 'machine-a', project: { machineId: 'machine-a', directory: '/repo' } },
    } });
    mayOpenSourceSession = false;
    await expect(execute('other-session')).rejects.toMatchObject({
      code: 'target_unavailable', details: { reason: 'session_unavailable' },
    });
    expect(written).toBeUndefined();

    mayOpenSourceSession = true;
    openedIds.length = indexPages = progressPages = pointReads = 0;
    await expect(execute()).resolves.toMatchObject({ admission: 'created' });
    expect(admittedStepSessionIds).toEqual([sourceSessionId]);
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: destinationRunId },
      envelope: parseWorkflowStoredContentEnvelopeV1(String(written?.acceptedEnvelope)),
    });
    if (opened.kind !== 'available' || !('executionSeed' in opened.content) || !opened.content.executionSeed?.source) {
      throw new Error('destination_seed_unavailable');
    }
    expect(opened.content.origin?.originSessionId).toBe(sourceSessionId);
    expect(opened.content.materializedLeaves.find(leaf => leaf.blockId === 'write-notes')).toMatchObject({
      selection: { conversation: { kind: 'origin_session' } },
    });
    const facts = opened.content.executionSeed.source.facts;
    expect(facts.find(fact => fact.index.id === 'ci')).toMatchObject({ index: { lifecycle: 'completed' } });
    expect(facts.find(fact => fact.index.id === 'ci-attempt')).toMatchObject({ progress: { result: 'CI passed' } });
    expect(openedIds).not.toContain('publish-attempt');
    expect({ indexPages, progressPages, pointReads }).toEqual({ indexPages: 1, progressPages: 1, pointReads: 0 });

    // An originless Run cannot turn the new caller's ambient Session into its origin.
    await setSourceOrigin();
    written = undefined;
    await expect(execute('other-session')).rejects.toMatchObject({ code: 'invalid_input' });
    expect(written).toBeUndefined();
  });

  it.each(['inline', 'inline_unchanged', 'saved_changed', 'saved_unchanged', 'saved_same_revision', 'saved_stale_revision'] as const)(
    'carries forward inherited prefix outputs when replaying a Run that was itself a replay (R11; target: %s)', async target => {
    if (!acceptedSnapshotResult.ok) throw new Error('snapshot_fixture_failed');
    const snapshot = acceptedSnapshotResult.snapshot;
    const draft = validateWorkflowDefinition({ ...definition, blocks: ['Prepare', 'Evaluate', 'Report'] }).normalizedDefinition!;
    const [prepare, evaluate, report] = draft.blocks;
    const revisedDraft = validateWorkflowDefinition({
      ...draft,
      blocks: [prepare!, evaluate!, { ...report!, document: { text: 'Report revised', references: [], attachments: [] } }],
    }).normalizedDefinition!;

    const replayBId = '88888888-8888-4888-8888-888888888888';
    const replayCId = '99999999-9999-4999-8999-999999999999';

    // Run A's facts embedded in Replay B's accepted executionSeed (B started at `evaluate`, skipping `prepare`).
    const rootAIndex = WorkflowRunInvocationIndexV1Schema.parse({
      id: 'a-root', runId, parentRecordId: null, memberOrdinal: '0', attempt: '0',
      contentRevision: '1', sequence: '0', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', lifecycle: 'completed',
    });
    const prepareAIndex = WorkflowRunInvocationIndexV1Schema.parse({
      ...rootAIndex, id: 'a-prepare', parentRecordId: rootAIndex.id, memberOrdinal: '0', sequence: '1',
    });
    const evaluateAIndex = WorkflowRunInvocationIndexV1Schema.parse({
      ...rootAIndex, id: 'a-evaluate', parentRecordId: rootAIndex.id, memberOrdinal: '1', sequence: '2',
    });

    const replayBSource = runSnapshot();
    const savedRevision = { headerVersion: 2, bodyVersion: 2 };
    let selectedSavedRevision = savedRevision;
    let selectedSavedDefinition = draft;
    replayBSource.run = { ...replayBSource.run, id: replayBId, state: 'failed', sourceArtifactId: 'def-1' };
    replayBSource.keyCensus = { ...replayBSource.keyCensus, runId: replayBId };
    replayBSource.acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: replayBId },
      acceptedSnapshot: WorkflowAcceptedSnapshotV1Schema.parse({
        ...snapshot,
        source: target === 'saved_same_revision'
          ? { kind: 'saved', definitionId: 'def-1', revision: savedRevision, savedBy: null }
          : { kind: 'inline', sourceArtifactId: 'def-1' },
        definition: draft,
        authoredDefinition: draft,
        executionSeed: {
          kind: 'replay',
          fromOccurrencePath: { scope: [], blockId: evaluate!.id },
          source: {
            seededFromRunId: runId,
            sourceAttemptId: evaluateAIndex.id,
            definition: draft,
            frozenChildren: {},
            inputs: snapshot.inputs,
            facts: [
              { index: rootAIndex, progress: { invocationPath: { scope: [], blockId: '$root' }, attempt: '0', blockKind: 'root' } },
              { index: prepareAIndex, progress: { invocationPath: { scope: [], blockId: prepare!.id }, attempt: '0', blockKind: 'step', result: 'prepare-from-A' } },
              { index: evaluateAIndex, progress: { invocationPath: { scope: [], blockId: evaluate!.id }, attempt: '0', blockKind: 'step' } },
            ],
          },
        },
      }),
    }));

    // Replay B physically executed only $root, evaluate (ordinal 1), and report (ordinal 2).
    const rootB = storedRootInvocation(replayBSource);
    const rootBIndex = WorkflowRunInvocationIndexV1Schema.parse({ ...rootB.index, id: 'b-root', runId: replayBId });
    const evaluateBIndex = WorkflowRunInvocationIndexV1Schema.parse({
      ...rootBIndex, id: 'b-evaluate', parentRecordId: rootBIndex.id, memberOrdinal: '1', sequence: '1', lifecycle: 'completed',
    });
    const reportBIndex = WorkflowRunInvocationIndexV1Schema.parse({
      ...rootBIndex, id: 'b-report', parentRecordId: rootBIndex.id, memberOrdinal: '2', sequence: '2', lifecycle: 'failed',
    });
    const replayBRows = [
      { index: rootBIndex, progress: { ...rootB.progress, logicalInvocationRecordId: rootBIndex.id } },
      {
        index: evaluateBIndex,
        progress: WorkflowProgressEnvelopeV1Schema.parse({
          kind: 'happier.workflow-progress.v1', invocationPath: { scope: [], blockId: evaluate!.id }, attempt: '0',
          blockKind: 'step', logicalInvocationRecordId: evaluateBIndex.id, result: 'evaluate-from-B',
        }),
      },
      {
        index: reportBIndex,
        progress: WorkflowProgressEnvelopeV1Schema.parse({
          kind: 'happier.workflow-progress.v1', invocationPath: { scope: [], blockId: report!.id }, attempt: '0',
          blockKind: 'step', logicalInvocationRecordId: reportBIndex.id,
        }),
      },
    ];
    const progressEnvelopesByInvocationId = Object.fromEntries(replayBRows.map(({ index, progress }) => [
      index.id,
      serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId: replayBId,
          recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
          memberOrdinal: index.memberOrdinal, attempt: index.attempt },
        progress,
      })),
    ]));

    let written: Readonly<Record<string, unknown>> | undefined;
    const owner = createWorkflowAccountRunActionOwner({
      ...ownerDeps({
        execute: async operation => {
          if (operation.operation === 'get') {
            if (operation.runId === replayBId) return replayBSource;
            throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
          }
          if (operation.operation === 'invocations.list') {
            const ids = Array.isArray(operation.invocationIds) ? new Set(operation.invocationIds) : null;
            const selected = replayBRows.filter(row => ids === null || ids.has(row.index.id));
            return {
              invocations: selected.map(row => row.index),
              ...(operation.progressEnvelopes ? { progressEnvelopesByInvocationId: Object.fromEntries(
                selected.map(row => [row.index.id, progressEnvelopesByInvocationId[row.index.id]]),
              ) } : {}),
              parentRevision: 0,
            };
          }
          if (operation.operation === 'invocations.get') {
            const index = replayBRows.find(row => row.index.id === operation.invocationId)?.index;
            if (!index) throw new Error('unknown_fixture_invocation');
            return { invocation: { index, contentEnvelope: progressEnvelopesByInvocationId[index.id], parentRevision: 0 } };
          }
          if (operation.operation === 'admit') {
            written = operation;
            return { kind: 'created', run: { ...runSnapshot().run, id: replayCId, sourceArtifactId: 'def-1' } };
          }
          throw new Error('unexpected_storage_operation');
        },
      }),
      definitions: { get: async () => ({ definitionId: 'def-1', revision: selectedSavedRevision,
        definition: selectedSavedDefinition, metadata: { title: 'Release notes' } }) },
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: snapshot.workspaceTarget }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });

    const input = WorkflowRunStartRequestV1Schema.parse({
      runId: replayCId,
      source: {
        kind: 'inline',
        sourceArtifactId: 'def-1',
        definition: target === 'inline_unchanged' ? draft : revisedDraft,
        replay: {
          runId: replayBId,
          intent: 'from_occurrence',
          fromOccurrencePath: { scope: [], blockId: report!.id },
          sourceAttemptId: reportBIndex.id,
        },
      },
    });
    const context = {
      surface: 'ui' as const, authority: 'present_user' as const, callerPermissionMode: 'default',
      externalActionTarget: { kind: 'machine' as const, machineId: 'machine-a',
        project: { machineId: 'machine-a', directory: '/repo' } },
    };

    let selectedInput = input;
    if (target !== 'inline' && target !== 'inline_unchanged') {
      selectedSavedDefinition = target === 'saved_unchanged' || target === 'saved_same_revision' ? draft : revisedDraft;
      if (target === 'saved_stale_revision') selectedSavedRevision = { headerVersion: 3, bodyVersion: 3 };
      selectedInput = WorkflowRunStartRequestV1Schema.parse({ ...input, source: {
        ...input.source,
        // Target revision selects the authorized saved definition, not these inline bytes.
        definition: draft,
        replay: { runId: replayBId, intent: 'from_occurrence', fromOccurrencePath: { scope: [], blockId: report!.id },
          sourceAttemptId: reportBIndex.id, targetRevision: savedRevision },
      } });
    }
    if (target === 'saved_stale_revision') {
      await expect(owner.execute({ actionId: 'workflow.run.start', input: selectedInput, context }))
        .rejects.toMatchObject({ code: 'currentness_conflict' });
      expect(written).toBeUndefined();
      return;
    }
    await expect(owner.execute({ actionId: 'workflow.run.start', input: selectedInput, context }))
      .resolves.toMatchObject({ admission: 'created' });
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: replayCId },
      envelope: parseWorkflowStoredContentEnvelopeV1(String(written?.acceptedEnvelope)),
    });
    if (opened.kind !== 'available' || !('executionSeed' in opened.content) || !opened.content.executionSeed?.source) {
      throw new Error('destination_seed_unavailable');
    }
    const seedFacts = opened.content.executionSeed.source.facts;
    expect(seedFacts.map(({ index, progress }) => ({
      runId: index.runId,
      parentRecordId: index.parentRecordId,
      blockId: progress.invocationPath.blockId,
      result: progress.result,
    }))).toEqual(expect.arrayContaining([
      { runId: replayBId, parentRecordId: null, blockId: '$root', result: undefined },
      { runId, parentRecordId: rootBIndex.id, blockId: prepare!.id, result: 'prepare-from-A' },
      { runId: replayBId, parentRecordId: rootBIndex.id, blockId: evaluate!.id, result: 'evaluate-from-B' },
      { runId: replayBId, parentRecordId: rootBIndex.id, blockId: report!.id, result: undefined },
    ]));
  });
});

it('opens the exact refused key from a Workflow step only for the requester', async () => {
  const snapshot = runSnapshot();
  const root = storedRootInvocation(snapshot);
  const index = WorkflowRunInvocationIndexV1Schema.parse({ ...root.index, sequence: '1',
    id: '77777777-7777-4777-8777-777777777777', parentRecordId: root.index.id, lifecycle: 'failed' });
  const failureCause = { phase: 'execution.run.start', errorClass: 'Error', errorCode: null, httpStatus: null,
    nativeErrorCode: 'provider_endpoint_unauthorized', connectedAccountTarget: {
      kind: 'account', account: { service: { pluginId: 'acme.provider', localId: 'vendor' }, accountId: 'private-refused-account' },
    } } as const;
  const progress = WorkflowProgressEnvelopeV1Schema.parse({ ...root.progress, blockKind: 'step',
    invocationPath: { blockId: 'one', scope: [] }, logicalInvocationRecordId: index.id,
    execution: { kind: 'detached_run', runId: 'child-run', localInputId: 'failed-input', runtimeSelection: {} },
    reason: { code: 'provider_endpoint_unauthorized', failureCause } });
  const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
    mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: 'account-1', runId,
      recordId: index.id, sequence: index.sequence, parentRecordId: root.index.id, memberOrdinal: index.memberOrdinal,
      attempt: index.attempt }, progress,
  }));
  expect(contentEnvelope).not.toContain('private-refused-account');
  const owner = createWorkflowAccountRunActionOwner({
    ...ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') return snapshot;
      if (operation.operation === 'invocations.get') return { invocation: { index, contentEnvelope, parentRevision: 0 } };
      throw new Error('unexpected_storage_operation');
    } }),
    observeRecovery: async ({ includeRequesterFailureCause }) => ({
      activity: 'not_active', canReattach: false, canContinueConversation: false,
      ...(includeRequesterFailureCause ? { requesterFailureCause: failureCause } : {}),
    }),
  });
  const get = (runtimeAccountId: string) => owner.execute({
    actionId: 'workflow.run.invocations.get', input: { runId, invocationId: index.id }, context: { runtimeAccountId },
  });
  await expect(get('account-1')).resolves.toMatchObject({ invocation: { progress: { reason: { failureCause } } } });
  const viewer = await get('read-only-viewer');
  expect(viewer).toMatchObject({ invocation: { progress: { reason: { code: 'provider_endpoint_unauthorized' } } } });
  expect(viewer).not.toHaveProperty('invocation.progress.reason.failureCause.connectedAccountTarget');
});

describe('exact Workflow invocation film detail', () => {
  it.each([
    { status: 'saving' },
    { status: 'dropped', reason: 'passed' },
    { status: 'not_kept', reason: 'quota_exceeded' },
    { status: 'kept', chapters: [{ v: 1, chapterId: 'chapter-a', startOffsetMs: 200, endOffsetMs: 600,
      actionKind: 'click', status: 'failed', requesterClass: 'agent', diagnosticsRefs: [] }],
      download: { blobId: '77777777-7777-4777-8777-777777777777', mime: 'video/webm', sizeBytes: 3,
        sha256: 'a'.repeat(64) } },
  ] as const)('opens a Run film receipt with status $status', async (film) => {
    const snapshot = runSnapshot();
    const root = storedRootInvocation(snapshot);
    const filmEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowInvocationFilmStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'invocation_film', accountId: 'account-1', runId, recordId: root.index.id },
      film: WorkflowInvocationFilmV1Schema.parse(film),
    }));
    const owner = createWorkflowAccountRunActionOwner(ownerDeps({ execute: async operation => {
      if (operation.operation === 'get') return snapshot;
      if (operation.operation === 'invocations.get') return { invocation: {
        index: root.index, contentEnvelope: root.contentEnvelope, parentRevision: 0, filmEnvelope,
      } };
      throw new Error('unexpected_storage_operation');
    } }));
    const result = await owner.execute({
      actionId: 'workflow.run.invocations.get', input: { runId, invocationId: root.index.id }, context: {},
    });
    expect(result).toMatchObject({ film });
  });
});
