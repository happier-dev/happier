import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { prepareWorkflowRunDataKeyV1, type WorkflowRunReadEncryptionV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { WorkflowAcceptedSnapshotV1Schema, WorkflowApprovedOperationV1Schema, type WorkflowApprovedOperationV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1, openWorkflowAcceptedSnapshotStoredEnvelopeV1, openWorkflowProgressStoredEnvelopeV1,
  parseWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { createEncryptedWorkflowRunKeyCensusFixture, createPlainWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import { buildWorkflowActionContext } from './workflowActionContext';
import { createWorkflowApprovedOperationReader, prepareWorkflowApprovedOperationSnapshot, readTriggerApprovedOperationForRun } from './workflowApprovedOperation';
import { createAccountWorkflowTriggerActions } from '@happier-dev/protocol/actions/executor/workflowTriggerAccountHost';
import { prepareWorkflowApprovedOperation } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import { AutomationStoredWorkflowDefinitionV2ReadSchema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { AutomationDefinitionDetailSchema, AutomationRunCauseSchema, AutomationScheduleTriggerInputSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { createWorkflowActionExecutor } from '@happier-dev/protocol/actions/executor/workflowAccountActions';
import { createWorkflowDefinitionActions } from '@happier-dev/protocol/actions/executor/workflowDefinitions';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { WorkflowRunSummaryV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { bindApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { ApprovalProfileV1Schema, EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';
import { createActionExecutor, readHostReviewedChildOperationV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionAutomationPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { DeploymentDeployInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createDeploymentApprovalScopeResolverV1 } from '@happier-dev/protocol';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import { DeploymentActionOutputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { WorkflowAuthoredResultReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { EXTERNAL_ACTION_WORKFLOW_RUN_HEADER_V1, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { createAutomationPluginEventTriggerDefinitionV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { isOwnWorkflowStepV1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1, AutomationTriggerIdSchema, AutomationSourceSelectorIdV1Schema, PluginJsonValueV2Schema } from '@happier-dev/protocol';
import { StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { createPromptDocInLibrary, type PromptLibraryArtifactStore, type PromptLibraryStoredArtifact } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import type { PromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { projectExternalActionRequesterHttpAuthorization, resolveExternalActionServerRequestHeaders } from '@/api/externalActionExecutionAuthorization';
import { createActionExecutorBoundaryFixture } from '../../../../../packages/tests/src/testkit/actionExecutorBoundary';
import { createScheduledMachineUpdatesRolloutWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/machineUpdatesV1';
import { createMachineSetupEffectPlan } from '@happier-dev/cli-common/machineSetup';
import { materializeWorkflowTriggerActionDefinition, projectWorkflowTriggerConsentSteps, readWorkflowTriggerActionConsent } from '@happier-dev/protocol/actions/executor/workflowTriggerConsent';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { sealWorkflowTriggerEventValuesV1 } from '@happier-dev/protocol/workflows/workflowTriggerEventReferenceV1';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';

import { WORKFLOW_TRIGGER_ADD_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';

const runId = '52bd37c4-99c6-41cf-90a5-3a1be2b1e031';
const invocationId = 'exact-child';
const accountId = 'owner';
const setupSources: JsonValue[] = [
  { kind: 'accountPresetOpaque', presetId: 'preset', presetRevision: 0, contentEncryptionMode: 'plain' },
  { kind: 'direct', setup: { scripts: [{ body: 'echo reviewed', affects: 'none' }] } },
];
const parent = { actionId: 'machines.setup.apply' as const,
  input: { homeId: 'home', machineId: 'host', targets: [{ homeId: 'home', machineId: 'host', desiredRevision: 0, recipePlans: [], sources: setupSources }] } };
const steps = [{ actionId: 'machines.setup.apply', input: { ...parent.input, machineId: 'target',
  targets: parent.input.targets.map(target => ({ ...target, machineId: 'target' })) } }];
const actionRequestId = `${runId}/${invocationId}/0`;
const definition = { version: 1, inputs: [], defaults: {}, blocks: [
  { kind: 'action', id: 'apply', actionId: 'machines.setup.apply', input: {} },
] };

function snapshot() {
  return WorkflowAcceptedSnapshotV1Schema.parse({ startedBy: 'user', authoredDefinition: definition, definition,
    materializedLeaves: [{ sourceKey: '$root', blockId: 'apply', kind: 'action', selection: {}, authoredWorkspace: { kind: 'inherit' },
      executionTarget: { kind: 'session' }, actionId: 'machines.setup.apply', actionInput: steps[0]!.input,
      actionContract: { inputSchema: { type: 'object' }, outputSchema: {} } }],
    frozenChildren: {}, workDepth: 0, metadata: null, inputs: {}, machineId: 'host', executionTarget: { kind: 'session' },
    workspaceTarget: { project: { machineId: 'host', directory: '/repo', checkoutRootPath: '/repo' } },
    source: { kind: 'inline' }, origin: { kind: 'direct', actionPolicy: { surface: 'ui', authority: 'present_user' } },
    authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } });
}

function approvedContext(): ActionExecutorContext {
  return { actionRequestId: 'parent-request', approvedActionReplay: { artifactId: 'approval' },
    presentUserApproval: { artifactId: 'approval', actionId: parent.actionId, requestId: 'parent-request',
      inputDigest: computeActionInputApprovalDigestV1(parent.actionId, parent.input), decidingAccountId: accountId } };
}

async function fixture(withApproval = true, encrypted = false, initial = snapshot(), withRoot = false) {
  const approved = withApproval
    ? await prepareWorkflowApprovedOperationSnapshot({ snapshot: initial, parent, steps, context: approvedContext() }) : initial;
  const secret = new Uint8Array(32).fill(7);
  const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
    material: { type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) } });
  const accountEncryption = { kind: 'available' as const, witness: { mode: 'e2ee' as const, version: 1,
    contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) }, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material };
  const randomBytes = (length: number) => new Uint8Array(length).fill(3);
  const preparedKey = encrypted ? await prepareWorkflowRunDataKeyV1({ accountId, encryption: accountEncryption, randomBytes,
    census: await createEncryptedWorkflowRunKeyCensusFixture({ accountId, runId, witness: accountEncryption.witness, recoverySecret: secret, randomBytes }) }) : null;
  const mode = preparedKey ? { ...preparedKey.runCrypto, randomBytes } : { mode: 'plain' as const };
  const keyCensus = createPlainWorkflowRunKeyCensusFixture({ runId, accountId });
  const encryption: WorkflowRunReadEncryptionV1 = encrypted ? accountEncryption : { witness: { mode: 'plain' } };
  const envelope = preparedKey?.recipientKeyEnvelopes[0]?.encryptedDataKey ?? null;
  const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
    ...mode, binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: approved }));
  const storage = createWorkflowRunStorageTestkit({ runId, machineId: 'host', accountId,
    state: 'running', origin: { kind: 'direct' }, acceptedEnvelope,
    keyCensus: encrypted ? { ...keyCensus, encryptionMode: 'e2ee', ownerAccountCurrentness: accountEncryption.witness,
      dataEncryptionKey: envelope, callerDataEncryptionKey: envelope } : keyCensus });
  const binding = { v: 1 as const, purpose: 'invocation_progress' as const, accountId, runId,
    recordId: invocationId, sequence: '1', parentRecordId: 'root', memberOrdinal: '0', attempt: '0' };
  const progress = { kind: 'happier.workflow-progress.v1' as const, blockKind: 'action' as const,
    invocationPath: { blockId: 'apply', scope: [] }, attempt: '0', logicalInvocationRecordId: invocationId };
  const content = (execution?: { kind: 'action'; actionId: string; actionRequestId: string; localInputId: string; input: Readonly<Record<string, JsonValue>> }) =>
    serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ ...mode, binding,
      progress: { ...progress, ...(execution ? { execution } : {}) } }));
  if (withRoot) await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: '{}', rootInvocation: {
    id: 'root', contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ ...mode,
      binding: { ...binding, recordId: 'root', sequence: '0', parentRecordId: null },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root', invocationPath: { blockId: '$root', scope: [] },
        attempt: '0', logicalInvocationRecordId: 'root' } })) } });
  await storage.execute({ operation: 'invocations.admit', runId, parentAttempt: 0,
    expectedRevision: withRoot ? 1 : 0, checkpointEnvelope: '{}', invocations: [{ id: invocationId, sequence: '1', parentRecordId: 'root',
      memberOrdinal: '0', contentEnvelope: content() }] });
  const context: ActionExecutorContext = { actionRequestId, executionRunWorkflowRunId: runId, runtimeAccountId: accountId,
    actionCaller: { kind: 'workflowRun', runId, authorization: approved.authorization } };
  const reader = createWorkflowApprovedOperationReader({ storage,
    resolveEncryption: async () => encryption });
  const admit = async (input: Readonly<Record<string, JsonValue>> = initial.materializedLeaves[0]!.actionInput!) => storage.execute({ operation: 'invocations.fact', runId,
    invocationId, invocationAttempt: '0', expectedContentRevision: '0', expectedLifecycle: 'pending', lifecycle: 'admitting',
    contentEnvelope: content({ kind: 'action', actionId: initial.materializedLeaves[0]!.actionId!, actionRequestId, localInputId: 'local', input }) });
  return { approved, storage, context, reader, admit, encryption, mode };
}

describe('Workflow approved operation private custody', () => {
  it('uses the person-approved Event to schedule a comparison and settle its incident', async () => {
    const workflow = 'bd7ee83d-32c2-4eb1-9d35-efcf5212ef98';
    const project = { machineId: 'host', directory: '/repo' };
    const compare = { pluginId: 'example.telemetry', localId: 'compare' };
    const settle = { pluginId: 'example.telemetry', localId: 'settle' };
    const next = { pluginId: 'example.telemetry', localId: 'schedule-input' };
    const { succeeded: eventRef } = DEPLOYMENT_RECEIPT_EVENT_REFS_V1;
    const event = { kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId: 'deployments', sourceContractVersion: 1,
      sourceConfig: {}, displayLabel: 'Deployment succeeded', observationTransport: { kind: 'checkpointedPull',
        watcherMaterializationRef: { machineId: 'host', materializationId: 'deployment-watcher', pluginId: eventRef.pluginId } },
      filter: null, maximumObservationAgeMs: null } as const;
    const occurrenceTime = Date.UTC(2099, 0, 1);
    const once = { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: occurrenceTime } } as const;
    const constant = (value: JsonValue) => ({ kind: 'literal' as const, value });
    const result = (blockId: string, ...path: string[]) => ({ kind: 'result' as const, producer: { blockId, scope: { kind: 'current' as const } }, path });
    const fixed = { environmentId: 'reviewed-environment' };
    const eventValue = { kind: 'trigger_event', event: eventRef, path: ['deploymentId'] } as const;
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [{
      kind: 'if', id: 'occurrence', when: { kind: 'exists', value: eventValue },
      then: [{ kind: 'action', id: 'schedule-input', actionId: formatQualifiedPluginActionId(next),
        input: { deploymentId: eventValue } },
      { kind: 'action', id: 'schedule', actionId: WORKFLOW_TRIGGER_ADD_ACTION_ID,
        input: { project: constant(project), trigger: result('schedule-input') } }],
      otherwise: [{ kind: 'action', id: 'compare', actionId: formatQualifiedPluginActionId(compare),
        input: { environmentId: constant(fixed.environmentId) } },
      { kind: 'action', id: 'settle', actionId: formatQualifiedPluginActionId(settle),
        input: { environmentId: constant(fixed.environmentId), projectSourceId: result('compare', 'projectSourceId'),
          deploymentId: result('compare', 'liveDeploymentId'), comparison: constant('regression') } }],
    }] });
    const text = { type: 'string' as const };
    const schema = (...fields: string[]) => ({ type: 'object', required: fields,
      properties: Object.fromEntries(fields.map(field => [field, text])) });
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const actionContracts = new Map(Object.entries({
      [formatQualifiedPluginActionId(next)]: { inputSchema: schema('deploymentId'), outputSchema: { type: 'object' }, secretInputPaths: [] },
      [formatQualifiedPluginActionId(compare)]: { inputSchema: schema('environmentId'), outputSchema: schema('projectSourceId', 'liveDeploymentId'), secretInputPaths: [] },
      [formatQualifiedPluginActionId(settle)]: { inputSchema: schema('environmentId', 'projectSourceId', 'deploymentId', 'comparison'),
        outputSchema: schema('settledDeploymentId'), secretInputPaths: [] },
    }));
    const materializer = { effects: { resolveTargetAvailability: async () => true,
      readActionContract: async (id: string) => id === WORKFLOW_TRIGGER_ADD_ACTION_ID
        ? freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(id)))
        : actionContracts.get(id) ?? null } };
    const unavailable = async (): Promise<never> => { throw new Error('Unexpected fixture boundary'); };
    const ids = ['deployment-event', 'regression-workflow', 'comparison-schedule'];
    let automation: ReturnType<typeof AutomationDefinitionDetailSchema.parse> | undefined;
    const savedAutomation = () => {
      if (!automation) throw new Error('The trigger owner did not write an Automation');
      return automation;
    };
    const triggers = createAccountWorkflowTriggerActions({
      automations: {
        get: async id => automation?.id === id ? automation : null,
        list: async () => ({ automations: automation ? [automation] : [], nextCursor: null }),
        listDetails: async () => ({ automations: automation ? [automation] : [], nextCursor: null }),
        create: async request => {
          const selected = request.triggers[0];
          if (selected?.trigger.kind !== 'pluginEvent' || 'triggerDefinitionEnvelope' in selected.trigger || 'homeViewCheck' in selected.trigger) {
            throw new Error('Expected a Plain deployment Event input');
          }
          // Plain Accounts put raw Event inputs on the wire. The persistence endpoint seals them for detail reads.
          const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse('00000000-0000-4000-8000-000000000001');
          const triggerDefinitionEnvelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
            binding: { v: 1, automationId: request.automationId, triggerId: AutomationTriggerIdSchema.parse(selected.triggerId),
              triggerRevision: 0, triggerKind: 'pluginEvent', eventRef, sourceSelectorId },
            definition: createAutomationPluginEventTriggerDefinitionV1(selected.trigger) });
          automation = AutomationDefinitionDetailSchema.parse({ id: request.automationId, name: request.name,
            description: null, enabled: request.enabled, targetType: null, existingSessionId: null,
            templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1, workflowDefinitionId: request.workflowDefinitionId,
            assignments: request.assignments?.map(assignment => ({ ...assignment, enabled: assignment.enabled ?? true,
              priority: assignment.priority ?? 0, updatedAt: 1 })), executionRecipe: request.executionRecipe,
            triggers: [{ kind: 'pluginEvent', id: selected.triggerId, revision: 0, createdAt: 1, updatedAt: 1,
              enabled: selected.trigger.enabled, eventRef, sourceSelectorId,
              sourceContractVersion: 1, observation: { kind: 'checkpointedPull', watcher: null },
              sourceStatus: null, sourceCatalogStatus: null, triggerDefinitionEnvelope: JSON.stringify(triggerDefinitionEnvelope) }] });
          return automation;
        },
        reconcile: async (id, request) => {
          const row = savedAutomation();
          const added = request.triggers.find(item => item.kind === 'new');
          if (id !== row.id || added?.trigger.kind !== 'schedule') throw new Error('Expected the same Workflow and its child schedule');
          automation = AutomationDefinitionDetailSchema.parse({ ...row, templateVersion: row.templateVersion + 1,
            executionRecipe: request.executionRecipe, triggers: [...row.triggers, { ...added.trigger, id: added.triggerId,
              revision: 0, createdAt: 2, updatedAt: 2, nextRunAt: occurrenceTime, remainingOccurrences: 1, triggerDefinitionEnvelope: null }] });
          return automation;
        }, delete: unavailable,
      },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      resolveWorkflow: async ref => { if (ref !== workflow) throw new Error('Expected the selected Workflow'); return { definition, revision, owner: { kind: 'account', accountId } }; },
      resolveMaterializer: async () => materializer, resolveWorkflowTeamIds: async () => [],
      randomBytes: size => new Uint8Array(size), newId: () => ids.shift() ?? 'unexpected-id',
      nativeAccount: { accountId, serverId: 'home', isCurrent: async () => true },
    });
    let approval: ApprovalRequest | null = null;
    let readApprovedOperation: ReturnType<typeof createWorkflowApprovedOperationReader> | undefined;
    const executor = createActionExecutor({
      workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, triggers,
        definitions: createWorkflowDefinitionActions({ artifactStore: { read: unavailable, list: unavailable, create: unavailable,
          update: unavailable, delete: unavailable }, encodeListCursor: row => row.artifactId }), runs: { execute: unavailable } }),
      readActionsSettings: () => normalizeActionsSettingsV1({ v: 1,
        actions: { [WORKFLOW_TRIGGER_ADD_ACTION_ID]: { approvalRequiredSurfaces: ['cli'] } } }),
      approvalsCreate: async ({ request }) => { approval = request; return { artifactId: 'regression-review' }; },
      approvalsGet: async () => approval,
      approvalsUpdate: async ({ request }) => { approval = request; return { ok: true }; },
      isApprovalExecutionOriginCurrent: async ({ origin }) => origin.serverId === 'home' && origin.accountId === accountId,
      readApprovedOperation: async request => request.runId && readApprovedOperation
        ? readApprovedOperation({ ...request, runId: request.runId }) : null,
      invokeContributedAction: async ({ action, input, context }) => {
        if (action.localId === next.localId) return { ok: true, result: once };
        if (action.localId === compare.localId) return { ok: true, result: { projectSourceId: 'project-from-comparison', liveDeploymentId: 'deployment-at-firing' } };
        const custody = readHostReviewedChildOperationV1(context, 'action.invoke', { action, input });
        return custody?.approvedBy?.accountId === accountId
          ? { ok: true, result: { settledDeploymentId: z.object({ deploymentId: z.string() }).parse(input).deploymentId } }
          : { ok: false, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required' };
      },
    });
    const person = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
      runtimeAccountId: accountId, serverId: 'home', actionRequestId: 'authorize-regression' } as const;
    const request = await executor.execute(WORKFLOW_TRIGGER_ADD_ACTION_ID, { workflow, project,
      trigger: event, actionApproval: 'automatic' }, person);
    expect(request, JSON.stringify(request)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(automation).toBeUndefined();
    await executor.execute('approval.request.decide', { artifactId: 'regression-review', decision: 'approve' }, { ...person, surface: 'ui' });
    const decision = ApprovalRequestV2Schema.parse(approval);
    expect(decision, JSON.stringify(decision)).toMatchObject({ status: 'executed', execution: { ok: true } });

    const eventRow = savedAutomation().triggers[0];
    if (eventRow?.kind !== 'pluginEvent') throw new Error('Expected the retained Event');
    const eventEvidence = { v: 1 as const, kind: 'pluginEvent' as const, eventRef, sourceSelectorId: eventRow.sourceSelectorId,
      occurrenceId: 'deployed-first', occurredAt: 1, payload: { deploymentId: 'deployment-before-firing' } };
    const eventCause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent', triggerId: eventRow.id,
      triggerRevision: 0, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: eventRow.id, evidence: eventEvidence }),
      occurredAt: 1, evidence: { eventRef, sourceSelectorId: eventRow.sourceSelectorId } });
    const openRun = async (id: string, cause: typeof eventCause, eventOccurrence?: Readonly<{ event: typeof eventRef; payload: JsonValue }>) => {
      if (cause.kind !== 'trigger') throw new Error('Expected a trigger cause');
      const row = savedAutomation();
      const recipe = row.executionRecipe;
      if (recipe?.v !== 2 || recipe.workflow?.t !== 'plain') throw new Error('Expected the stored Workflow recipe');
      const source = { kind: 'automation', automationId: row.id, definitionId: workflow, revision, savedBy: null } as const;
      const materialized = await materializeWorkflowAcceptedSnapshotV1({ definition, context: { source, inputs: {},
        machineId: project.machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { ...project, checkoutRootPath: project.directory } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
        effects: materializer.effects,
        admission: { kind: 'trigger', workDepth: 0, admitLeaf: unavailable, ...(eventOccurrence ? { eventOccurrence } : {}) } });
      if (!materialized.ok) throw new Error(materialized.error.code);
      const approvedOperation = readTriggerApprovedOperationForRun(AutomationStoredWorkflowDefinitionV2ReadSchema.parse(recipe.workflow.v), cause.triggerId, accountId);
      const accepted = WorkflowAcceptedSnapshotV1Schema.parse({ ...snapshot(), ...materialized.snapshot, approvedOperation });
      const storage = createWorkflowRunStorageTestkit({ runId: id, accountId, machineId: 'host', state: 'running',
        origin: { kind: 'automation', automationId: row.id, cause }, keyCensus: createPlainWorkflowRunKeyCensusFixture({ runId: id, accountId }),
        acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: id }, acceptedSnapshot: accepted })) });
      readApprovedOperation = createWorkflowApprovedOperationReader({ storage, resolveEncryption: async () => ({ witness: { mode: 'plain' } }) });
      const caller = (invocationId: string): ActionExecutorContext => ({ surface: 'agent', authority: 'account_automation', serverId: 'home',
        runtimeAccountId: accountId, executionRunWorkflowRunId: id, actionRequestId: `${id}/${invocationId}/0`,
        actionCaller: { kind: 'workflowRun', runId: id, authorization: accepted.authorization },
        sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        agentStartContext: { caller: { kind: 'originless', runId: id, runDepth: 0 }, baseline: project,
          callerPermissionCeiling: 'default', ledSubtreeSessionIds: [], roles: {}, workDepthLimit: 4 } });
      return { id, caller, storage };
    };
    const admitBranch = async (run: Awaited<ReturnType<typeof openRun>>, branch: 'then' | 'otherwise',
      producerId: string, consumerId: string, output: JsonValue) => {
      const seal = (id: string, sequence: string, parentRecordId: string | null, memberOrdinal: string,
        blockId: string, blockKind: 'root' | 'if' | 'action', extra: Partial<Parameters<typeof sealWorkflowProgressStoredEnvelopeV1>[0]['progress']> = {}) =>
        serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'invocation_progress', accountId, runId: run.id, recordId: id, sequence, parentRecordId, memberOrdinal, attempt: '0' },
          progress: { kind: 'happier.workflow-progress.v1', blockKind, invocationPath: { blockId, scope: [] },
            attempt: '0', logicalInvocationRecordId: id, ...extra } }));
      await run.storage.execute({ operation: 'initialize', runId: run.id, expectedRevision: 0, checkpointEnvelope: '{}',
        rootInvocation: { id: 'root', contentEnvelope: seal('root', '0', null, '0', '$root', 'root') } });
      await run.storage.execute({ operation: 'invocations.admit', runId: run.id, expectedRevision: 1, parentAttempt: 0,
        checkpointEnvelope: '{}', invocations: [{ id: 'branch', sequence: '1', parentRecordId: 'root', memberOrdinal: '0',
          lifecycle: 'running', contentEnvelope: seal('branch', '1', 'root', '0', 'occurrence', 'if', { container: { kind: 'if', selected: branch, nextBlockOrdinal: '2' } }) },
        { id: producerId, sequence: '2', parentRecordId: 'branch', memberOrdinal: '0', lifecycle: 'completed',
          contentEnvelope: seal(producerId, '2', 'branch', '0', producerId, 'action', { result: output }) },
        { id: consumerId, sequence: '3', parentRecordId: 'branch', memberOrdinal: '1',
          contentEnvelope: seal(consumerId, '3', 'branch', '1', consumerId, 'action') }] });
    };
    const eventRun = await openRun(runId, eventCause, { event: eventRef, payload: eventEvidence.payload });
    const scheduledInput = await executor.execute('action.invoke', { action: next, input: eventEvidence.payload }, eventRun.caller('schedule-input'));
    if (!scheduledInput.ok) throw new Error(scheduledInput.errorCode);
    const childTrigger = AutomationScheduleTriggerInputSchema.parse(scheduledInput.result);
    await admitBranch(eventRun, 'then', 'schedule-input', 'schedule', childTrigger);
    const added = await executor.execute(WORKFLOW_TRIGGER_ADD_ACTION_ID,
      { workflow, project, trigger: childTrigger }, eventRun.caller('schedule'));
    expect(added, JSON.stringify(added)).toMatchObject({ ok: true, result: { triggerId: 'comparison-schedule' } });
    const scheduleRow = savedAutomation().triggers.find(row => row.kind === 'schedule');
    if (scheduleRow?.kind !== 'schedule') throw new Error('Expected the persisted schedule');
    const scheduleCause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId: scheduleRow.id,
      triggerRevision: scheduleRow.revision, occurredAt: occurrenceTime, evidence: { scheduledFor: occurrenceTime },
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: scheduleRow.id,
        evidence: { v: 1, kind: 'schedule', scheduledFor: occurrenceTime } }) });
    const scheduledRun = await openRun('82ae7db7-690d-4c57-82ce-a86a2640901f', scheduleCause);
    const comparison = await executor.execute('action.invoke', { action: compare, input: fixed }, scheduledRun.caller('compare'));
    if (!comparison.ok) throw new Error(comparison.errorCode);
    const compared = z.object({ projectSourceId: z.string(), liveDeploymentId: z.string() }).parse(comparison.result);
    await admitBranch(scheduledRun, 'otherwise', 'compare', 'settle', compared);
    const effect = { ...fixed, projectSourceId: compared.projectSourceId,
      deploymentId: compared.liveDeploymentId, comparison: 'regression' };
    const settleCaller = scheduledRun.caller('settle');
    const runSettlement = (input: typeof effect, caller = settleCaller) => executor.execute('action.invoke', { action: settle, input }, caller);
    expect(await runSettlement({ ...effect, deploymentId: 'deployment-before-firing' })).toMatchObject({ ok: false });
    expect(await runSettlement(effect, { ...settleCaller, runtimeAccountId: 'another-account' })).toMatchObject({ ok: false });
    expect(await runSettlement(effect)).toMatchObject({ ok: true, result: { settledDeploymentId: 'deployment-at-firing' } });
    expect(savedAutomation().triggers.map(row => row.id)).toEqual([eventRow.id, scheduleRow.id]);
  });

  it.each([false, true])('retains scheduled rollout identity after ordinary root policy (Require=%s)', async requireApproval => {
    const h = await fixture(false);
    const actionId = 'machines.setup.updates.rollout' as const;
    const target = { homeId: 'home', machineId: 'target', scope: 'security' as const,
      plan: createMachineSetupEffectPlan({ basis: { kind: 'updates', machineId: 'target', scope: 'security' }, steps: [], nativeFacts: [] }) };
    const input = { homeId: 'home', machineId: 'host', batches: [[target]], failurePolicy: 'fail_stop' as const };
    const definition = createScheduledMachineUpdatesRolloutWorkflowV1(input);
    const triggerId = 'scheduled-rollout';
    const automationId = 'fleet-updates';
    const operation: WorkflowApprovedOperationV1 = { parent: { actionId: 'workflow.trigger.add', input: {
      target: { kind: 'inline', definition: StrictJsonValueSchema.parse(definition) }, project: { machineId: 'host', directory: '/repo' },
      trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } },
      inputs: {}, actionApproval: 'automatic',
    } }, approvedBy: { accountId }, steps: [{ actionId, input }] };
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 0,
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor: 1 } }),
      occurredAt: 1, evidence: { scheduledFor: 1 } });
    const accepted = WorkflowAcceptedSnapshotV1Schema.parse({ ...h.approved, definition, authoredDefinition: definition,
      approvedOperation: operation, materializedLeaves: [{ ...h.approved.materializedLeaves[0], blockId: 'rollout', actionId, actionInput: input }] });
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      ...h.mode, binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted }));
    const storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId: 'host', state: 'running',
      origin: { kind: 'automation', automationId, cause }, acceptedEnvelope,
      keyCensus: createPlainWorkflowRunKeyCensusFixture({ runId, accountId }) });
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ ...h.mode,
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: invocationId, sequence: '1', parentRecordId: 'root', memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'action', invocationPath: { blockId: 'rollout', scope: [] },
        attempt: '0', logicalInvocationRecordId: invocationId } }));
    await storage.execute({ operation: 'invocations.admit', runId, expectedRevision: 0, parentAttempt: 0, checkpointEnvelope: '{}',
      invocations: [{ id: invocationId, sequence: '1', parentRecordId: 'root', memberOrdinal: '0', contentEnvelope }] });
    const reader = createWorkflowApprovedOperationReader({ storage, resolveEncryption: async () => h.encryption });
    let produced: WorkflowApprovedOperationV1 | undefined;
    let starts = 0;
    const executor = createActionExecutor({ readApprovedOperation: request => request.runId ? reader({ ...request, runId: request.runId }) : Promise.resolve(null),
      // The opened Artifact is the profile boundary; admission uses its real binding.
      readApprovalProfile: id => bindApprovalProfileV1([{ id: 'ask-rollout',
        profile: ApprovalProfileV1Schema.parse({ id: 'ask-rollout', name: 'Ask before rollout',
          actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } }),
      }], id),
      machineSetupUpdatesRollout: async ({ context }) => {
        starts++;
        // This is the same root consent producer used by combined Run start.
        produced = await prepareWorkflowApprovedOperation({ parent: { actionId, input },
          steps: [{ actionId: 'machines.setup.updates.apply', input: target }], context });
        return { operationId: 'rollout', runId: 'native-updates' };
      } });
    const result = await executor.execute(actionId, input, { ...h.context, serverId: 'home', surface: 'agent',
      authority: 'account_automation', approvalProfileId: requireApproval ? 'ask-rollout' : null });
    expect(starts).toBe(requireApproval ? 0 : 1);
    expect(result.ok, JSON.stringify(result)).toBe(!requireApproval);
    if (requireApproval) expect(result).toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
    expect(produced).toEqual(requireApproval ? undefined : { parent: { actionId, input }, approvedBy: { accountId },
      steps: [{ actionId: 'machines.setup.updates.apply', input: target }] });
  });
  it('spends saved Nightly consent on the current capture and the backup settings saved at that moment, never for another Environment', async () => {
    const h = await fixture(false);
    const policy = { destinationRef: { pluginId: 'example.backups', localId: 'repository' }, occurrenceId: 'installed',
      config: { path: '/backups/app' }, credentialBindings: [],
      sources: [{ kind: 'volume', sourceId: 'data', service: 'app', volume: 'data', consistency: 'stopDuringCopy' }],
      ownership: { environmentId: 'environment', prefix: 'app' }, retention: { kind: 'keepEverything' } };
    const address = { serverId: 'home', environmentId: 'environment' };
    const references: Record<string, WorkflowAuthoredResultReference> = Object.fromEntries(
      ['serverId', 'environmentId', 'expectedRevision', 'configRevision', 'machineId', 'installationId', 'targetLinkId', 'deploymentId']
        .map(field => [field, { kind: 'result', producer: { blockId: 'current', scope: { kind: 'current' } },
          path: ['backupTarget', field] } satisfies WorkflowAuthoredResultReference]));
    const currentDefinition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, inputs: [
      { name: 'backupEnvironment', valueType: 'json', required: true },
    ], blocks: [
      { kind: 'action', id: 'current', actionId: 'deployments.environments.get', input: {
        serverId: { kind: 'input', name: 'backupEnvironment', path: ['serverId'] },
        environmentId: { kind: 'input', name: 'backupEnvironment', path: ['environmentId'] },
        includeBackupTarget: { kind: 'literal', value: 'required' },
      } },
      { kind: 'action', id: 'backup', actionId: 'deployments.backups.run', input: references },
    ] });
    const triggerId = 'nightly';
    const automationId = 'nightly-backups';
    // Persisted consent, accepted Run and invocation rows are storage boundary
    // fixtures. Their real private readers, crypto, binding and approval route run.
    const operation: WorkflowApprovedOperationV1 = { parent: { actionId: 'workflow.trigger.add', input: {
      target: { kind: 'inline', definition: StrictJsonValueSchema.parse(currentDefinition) }, project: { machineId: 'host', directory: '/repo' },
      trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } },
      inputs: { backupEnvironment: address }, actionApproval: 'automatic',
    } }, approvedBy: { accountId }, steps: [
      { actionId: 'deployments.environments.get', input: { ...address, includeBackupTarget: 'required' } },
      { actionId: 'deployments.backups.run', input: {}, binding: { kind: 'producer_result', references } },
    ] };
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 0,
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor: 1 } }),
      occurredAt: 1, evidence: { scheduledFor: 1 } });
    const { actionInput: _input, ...leaf } = h.approved.materializedLeaves[0]!;
    for (const scenario of ['capture-a', 'capture-b', 'configRevision', 'environment', 'destination', 'home', 'account', 'actions'] as const) {
      const actualPolicy = scenario === 'destination' ? { ...policy, config: { path: '/backups/changed' } } : policy;
      const inputs = { backupEnvironment: scenario === 'environment' ? { ...address, environmentId: 'other' }
        : scenario === 'home' ? { ...address, serverId: 'other-home' } : address };
      const target = { ...inputs.backupEnvironment, expectedRevision: scenario === 'capture-a' ? 4 : 5,
        configRevision: scenario === 'configRevision' ? 3 : 2,
        machineId: 'machine', installationId: 'installation', targetLinkId: 'target', deploymentId: scenario };
      const definition = scenario === 'actions' ? WorkflowDefinitionV1Schema.parse({ ...currentDefinition,
        blocks: [...currentDefinition.blocks, { kind: 'action', id: 'added', actionId: 'machines.setup.apply',
          input: Object.fromEntries(Object.entries(steps[0]!.input).map(([key, value]) => [key, { kind: 'literal', value }])) }] }) : currentDefinition;
      const accepted = WorkflowAcceptedSnapshotV1Schema.parse({ ...h.approved, definition,
        authoredDefinition: definition, inputs, approvedOperation: operation,
        materializedLeaves: [
          { ...leaf, blockId: 'current', actionId: 'deployments.environments.get', actionInput: { ...inputs.backupEnvironment, includeBackupTarget: 'required' } },
          { ...leaf, blockId: 'backup', actionId: 'deployments.backups.run', actionInput: {} },
          ...(scenario === 'actions' ? [{ ...leaf, blockId: 'added', actionId: 'machines.setup.apply', actionInput: steps[0]!.input }] : []),
        ] });
      const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        ...h.mode, binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted }));
      const storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId: 'host', state: 'running',
        origin: { kind: 'automation', automationId, cause }, acceptedEnvelope,
        keyCensus: createPlainWorkflowRunKeyCensusFixture({ runId, accountId }) });
      const seal = (id: string, sequence: string, parentRecordId: string | null, memberOrdinal: string,
        progress: Parameters<typeof sealWorkflowProgressStoredEnvelopeV1>[0]['progress']) =>
        serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ ...h.mode,
          binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: id, sequence, parentRecordId, memberOrdinal, attempt: '0' }, progress }));
      await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: '{}', rootInvocation: {
        id: 'root', contentEnvelope: seal('root', '0', null, '0', { kind: 'happier.workflow-progress.v1', blockKind: 'root',
          invocationPath: { blockId: '$root', scope: [] }, attempt: '0', logicalInvocationRecordId: 'root' }) } });
      await storage.execute({ operation: 'invocations.admit', runId, expectedRevision: 1, parentAttempt: 0, checkpointEnvelope: '{}', invocations: [
        { id: 'producer', sequence: '1', parentRecordId: 'root', memberOrdinal: '0', lifecycle: 'completed',
          contentEnvelope: seal('producer', '1', 'root', '0', { kind: 'happier.workflow-progress.v1', blockKind: 'action',
            invocationPath: { blockId: 'current', scope: [] }, attempt: '0', logicalInvocationRecordId: 'producer',
            result: { ok: true, backupTarget: target, backupPolicy: actualPolicy } }) },
        { id: invocationId, sequence: '2', parentRecordId: 'root', memberOrdinal: '1',
          contentEnvelope: seal(invocationId, '2', 'root', '1', { kind: 'happier.workflow-progress.v1', blockKind: 'action',
            invocationPath: { blockId: 'backup', scope: [] }, attempt: '0', logicalInvocationRecordId: invocationId }) },
      ] });
      const reader = createWorkflowApprovedOperationReader({ storage, resolveEncryption: async () => h.encryption });
      const proof = await reader({ runId, actionId: 'deployments.backups.run', input: target,
        context: { ...h.context, ...(scenario === 'account' ? { runtimeAccountId: 'other-account' } : {}) }, phase: 'prepare' });
      const changed = scenario !== 'capture-a' && scenario !== 'capture-b' && scenario !== 'configRevision' && scenario !== 'destination';
      expect.soft(proof?.steps ?? null, scenario).toEqual(changed ? null : [{ actionId: 'deployments.backups.run', input: target }]);
      expect.soft(resolveActionApprovalRouting({ actionId: 'deployments.backups.run', spec: getActionSpec('deployments.backups.run'), input: target,
        context: { surface: 'agent', authority: 'account_automation' }, approvedOperation: proof }).required, scenario).toBe(changed);
      expect(storage.operations()).not.toContain('invocations.list');
    }
  });
  it.each(['covered', 'target-omitted', 'other-workflow', 'recurring', 'edited-step', 'other-step'] as const)(
    'uses Automatic consent only for the saved native once-schedule declaration (%s)', async scenario => {
      const actionId = WORKFLOW_TRIGGER_ADD_ACTION_ID;
      const workflow = 'bd7ee83d-32c2-4eb1-9d35-efcf5212ef98';
      const project = { machineId: 'host', directory: '/repo' };
      const triggerId = 'deploy-observer';
      const automationId = 'deployment-regression-check';
      const parentTrigger = { kind: 'schedule', enabled: true,
        schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } } as const;
      const once = { kind: 'schedule', enabled: true,
        schedule: { kind: 'once', scheduledAt: Date.UTC(2099, 0, 1) } } as const;
      const schedule = { kind: 'action', id: 'schedule', actionId, input: {
        ...(scenario === 'target-omitted' ? {} : { workflow: { kind: 'literal', value: workflow } }),
        project: { kind: 'literal', value: project },
        trigger: { kind: 'result', producer: { blockId: 'receipt', scope: { kind: 'current' } }, path: ['trigger'] },
      } };
      const original = WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [
        { kind: 'action', id: 'receipt', actionId: 'workflow.starters.list', input: {} }, schedule,
      ] });
      const definition = WorkflowDefinitionV1Schema.parse({ ...original, blocks: [
        original.blocks[0], { ...schedule, ...(scenario === 'edited-step' ? { name: 'Edited schedule' } : {}),
          ...(scenario === 'other-step' ? { id: 'replacement' } : {}),
          ...(scenario === 'other-workflow' ? { input: { ...schedule.input,
            workflow: { kind: 'literal', value: 'b897bf71-5d73-4649-935e-a0cbd6b22f04' } } } : {}) },
      ] });
      const unavailable = async (): Promise<never> => { throw new Error('Unexpected Automation mutation or inventory'); };
      const context = { workspace: { directory: project.directory }, executionTarget: { kind: 'session' as const } };
      const saved = await readWorkflowTriggerActionConsent({ definition: original, context, project, triggerId,
        workflowRef: workflow, resolveWorkflow: unavailable });
      const operation = await prepareWorkflowApprovedOperation({ parent: { actionId,
        input: { workflow, project, trigger: parentTrigger, actionApproval: 'automatic' } },
        ...saved, context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
          runtimeAccountId: accountId, serverId: 'home', actionRequestId: 'arm-f16' },
        nativeAccount: { accountId, serverId: 'home', isCurrent: async () => true } });
      const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 0,
        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor: 1 } }),
        occurredAt: 1, evidence: { scheduledFor: 1 } });
      // Run acceptance freezes concrete execution fields into its definition;
      // the saved declaration stays the authored block.
      const source = { kind: 'automation', automationId, definitionId: workflow,
        revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: null } as const;
      const materialized = await materializeWorkflowAcceptedSnapshotV1({ definition, context: { source, inputs: {},
        machineId: project.machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { ...project, checkoutRootPath: project.directory } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
        effects: { resolveTargetAvailability: async () => true,
          readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }) },
        admission: { kind: 'trigger', workDepth: 0, admitLeaf: unavailable } });
      if (!materialized.ok) throw new Error(materialized.error.code);
      if (scenario === 'target-omitted') {
        expect(materialized.snapshot.materializedLeaves.find(leaf => leaf.blockId === 'schedule')?.actionInput)
          .toMatchObject({ workflow, project });
      }
      const accepted = WorkflowAcceptedSnapshotV1Schema.parse({ ...snapshot(), definition: materialized.snapshot.definition,
        authoredDefinition: materialized.snapshot.authoredDefinition, source,
        materializedLeaves: materialized.snapshot.materializedLeaves, approvedOperation: operation });
      const storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId: 'host', state: 'running',
        origin: { kind: 'automation', automationId, cause }, keyCensus: createPlainWorkflowRunKeyCensusFixture({ runId, accountId }),
        acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
          mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted })) });
      const seal = (id: string, sequence: string, parentRecordId: string | null, memberOrdinal: string,
        progress: Parameters<typeof sealWorkflowProgressStoredEnvelopeV1>[0]['progress']) =>
        serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: id, sequence, parentRecordId, memberOrdinal, attempt: '0' },
          progress }));
      await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: '{}', rootInvocation: {
        id: 'root', contentEnvelope: seal('root', '0', null, '0', { kind: 'happier.workflow-progress.v1', blockKind: 'root',
          invocationPath: { blockId: '$root', scope: [] }, attempt: '0', logicalInvocationRecordId: 'root' }) } });
      const produced = scenario === 'recurring' ? parentTrigger : once;
      const stepProgress = { kind: 'happier.workflow-progress.v1', blockKind: 'action',
        invocationPath: { blockId: definition.blocks[1]!.id, scope: [] }, attempt: '0', logicalInvocationRecordId: invocationId } satisfies Parameters<typeof seal>[4];
      await storage.execute({ operation: 'invocations.admit', runId, expectedRevision: 1, parentAttempt: 0, checkpointEnvelope: '{}', invocations: [
        { id: 'producer', sequence: '1', parentRecordId: 'root', memberOrdinal: '0', lifecycle: 'completed',
          contentEnvelope: seal('producer', '1', 'root', '0', { kind: 'happier.workflow-progress.v1', blockKind: 'action',
            invocationPath: { blockId: 'receipt', scope: [] }, attempt: '0', logicalInvocationRecordId: 'producer', result: { trigger: produced } }) },
        { id: invocationId, sequence: '2', parentRecordId: 'root', memberOrdinal: '1',
          contentEnvelope: seal(invocationId, '2', 'root', '1', stepProgress) },
      ] });
      const reader = createWorkflowApprovedOperationReader({ storage, resolveEncryption: async () => ({ witness: { mode: 'plain' } }) });
      const input = { workflow: scenario === 'other-workflow' ? 'b897bf71-5d73-4649-935e-a0cbd6b22f04' : workflow, project, trigger: produced };
      const caller: ActionExecutorContext = { actionRequestId, runtimeAccountId: accountId, executionRunWorkflowRunId: runId,
        actionCaller: { kind: 'workflowRun', runId, authorization: accepted.authorization } };
      const approvalContext = { surface: 'agent', authority: 'account_automation' } as const;
      for (const phase of ['prepare', 'dispatch'] as const) {
        if (phase === 'dispatch') await storage.execute({ operation: 'invocations.fact', runId, invocationId,
          invocationAttempt: '0', expectedContentRevision: '0', expectedLifecycle: 'pending', lifecycle: 'admitting',
          contentEnvelope: seal(invocationId, '2', 'root', '1', { ...stepProgress,
            execution: { kind: 'action', actionId, actionRequestId, localInputId: 'f16-step', input } }) });
        const proof = await reader({ runId, actionId, input, context: caller, phase });
        expect(resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId), input,
          context: approvalContext, approvedOperation: proof }).required).toBe(scenario !== 'covered' && scenario !== 'target-omitted');
        if (scenario === 'covered' || scenario === 'target-omitted') {
          expect(proof?.steps).toEqual([{ actionId, input }]);
          const settings = normalizeActionsSettingsV1({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } });
          expect(resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId), input,
            context: approvalContext, settings, approvedOperation: proof }).required).toBe(true);
        }
      }
      expect(storage.operations()).not.toContain('invocations.list');
    });

  it('continues an exact reviewed child with demanded work and holds a changed child', async () => {
    const h = await fixture(false);
    const actionId = 'prompt_doc.create' as const;
    const input = { title: 'Reviewed document', markdown: 'Reviewed text', folderId: 'new-folder',
      createFolder: { id: 'new-folder', name: 'Reviewed folder', expectedRevision: 3 } };
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'action', id: 'apply', actionId,
        input: Object.fromEntries(Object.entries(input).map(([key, value]) => [key, { kind: 'literal', value }])) },
    ] });
    const child = { actionId, input };
    const accepted = await prepareWorkflowApprovedOperationSnapshot({
      snapshot: WorkflowAcceptedSnapshotV1Schema.parse({ ...h.approved, definition, authoredDefinition: definition,
        materializedLeaves: [{ ...h.approved.materializedLeaves[0], actionId, actionInput: input }] }),
      parent, steps: [child], context: approvedContext() });
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted }));
    // Run storage is the boundary; retain the real custody and exact-input reader.
    const reader = createWorkflowApprovedOperationReader({ storage: { execute: async (request, options) => {
      const result = await h.storage.execute(request, options);
      return request.operation === 'get' && result && typeof result === 'object' ? { ...result, acceptedEnvelope } : result;
    } }, resolveEncryption: async () => h.encryption });
    const context: ActionExecutorContext = { ...h.context, surface: 'agent', authority: 'account_automation',
      serverId: 'home', interactivePresentation: 'unavailable', actionsSettings: normalizeActionsSettingsV1({ v: 1,
        actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] },
          'artifact.folders.create': { approvalRequiredSurfaces: ['agent'] } } }) };
    const read = (candidate = input) => reader({ runId, actionId, input: candidate, semanticInput: candidate,
      context, phase: 'prepare' });
    const admission = await read();
    expect(await admission?.invokeReviewedChild?.(async issued =>
      readHostReviewedChildOperationV1(issued, actionId, input)?.parent)).toEqual(parent);
    // Persistence is the boundary; keep the real folder and document owners.
    let record: PromptLibraryRecordV1 = { key: 'folders', value: { v: 1, folders: [] } };
    let revision = 3;
    const artifacts = new Map<string, PromptLibraryStoredArtifact>();
    const organization: NonNullable<ActionExecutorDeps['artifactFolders']> = { serverId: 'home', assertCurrent: () => {},
      ...{ listArtifactHeaders: async () => ({ items: [...artifacts.values()].flatMap(artifact => artifact.header
        ? [{ artifactId: artifact.id, header: artifact.header, owned: true }] : []), coverage: 'complete' as const }) },
      readCatalog: async () => ({ catalog: { status: 'ready', rows: [{ record, revision }], tombstones: [], diagnostics: [] } }),
      writeRecord: async request => {
        if (request.expectedRevision !== revision) return { status: 'conflict', revision };
        record = request.record; revision++;
        return { status: 'updated', revision, cursor: revision };
      },
      readArtifactHeaders: async ids => ids.flatMap(artifactId => {
        const header = artifacts.get(artifactId)?.header;
        return header ? [{ artifactId, header, owned: true }] : [];
      }),
    };
    const store: PromptLibraryArtifactStore = { organization, read: async id => artifacts.get(id) ?? null,
      update: async () => { throw new Error('unexpected artifact update'); },
      create: async request => { artifacts.set('saved', { id: 'saved', ...request,
        revision: { headerVersion: 1, bodyVersion: 1 } }); return 'saved'; } };
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({
      readApprovedOperation: request => request.runId ? reader({ ...request, runId: request.runId }) : Promise.resolve(null),
      artifactFolders: organization,
      promptDocCreate: ({ signal, ...request }) => {
        if ('starter' in request) throw new Error('Unexpected starter outside the reviewed manual document fixture');
        return createPromptDocInLibrary({ store, request, signal });
      },
    }));
    const prepared = await executor.prepare(actionId, input, context);
    expect(prepared, JSON.stringify(prepared)).toMatchObject({ kind: 'ready' });
    const changed = { ...input, markdown: 'Outside reviewed plan' };
    expect(await read(changed)).toBeNull();
    expect(await executor.prepare(actionId, changed, context)).toMatchObject({ kind: 'settled',
      result: { ok: false, errorCode: 'action_interactive_review_required' } });
    expect(record.value).toMatchObject({ folders: [] });
    expect(artifacts.size).toBe(0);
    if (prepared.kind !== 'ready') throw new Error('Expected reviewed child admission');
    expect(await prepared.invocation.run()).toMatchObject({ ok: true, result: { artifactId: 'saved' } });
    expect(record.value).toMatchObject({ folders: [{ id: 'new-folder', name: 'Reviewed folder' }] });
    expect(artifacts.get('saved')?.body).toContain('Reviewed text');
  });

  it.each([false, true])('resolves reviewed producer operands from the same persisted Run (encrypted=%s)', async encrypted => {
    const h = await fixture(false, encrypted);
    const fixed = { serverId: 'home', expectedTargetLinkRevision: 1, requestKey: 'catalog-deploy',
      contentArtifactId: 'catalog-content', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const concrete = DeploymentDeployInputV1Schema.parse({ ...fixed, environmentId: 'created-environment', targetLinkId: 'created-target', expectedRevision: 2 });
    const preparedConcrete = DeploymentDeployInputV1Schema.parse({ ...concrete, contentArtifactId: 'prepared-catalog-content' });
    const references: Record<string, WorkflowAuthoredResultReference> = Object.fromEntries(['environmentId', 'targetLinkId', 'expectedRevision'].map(name => [name, {
      kind: 'result', producer: { blockId: 'instantiate', scope: { kind: 'current' } },
      path: [name === 'expectedRevision' ? 'revision' : name],
    } satisfies WorkflowAuthoredResultReference]));
    const deferred = { actionId: 'deployments.deploy', input: fixed, binding: { kind: 'producer_result' as const, references } };
    const childDefinition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'action', id: 'instantiate', actionId: 'deployments.templates.instantiate', input: {} },
      { kind: 'action', id: 'apply', actionId: 'deployments.deploy', input: {
        ...Object.fromEntries(Object.entries(fixed).map(([name, value]) => [name, { kind: 'literal', value }])), ...references,
      } },
    ] });
    const { actionInput: _actionInput, ...materialized } = h.approved.materializedLeaves[0]!;
    const accepted = await prepareWorkflowApprovedOperationSnapshot({
      snapshot: WorkflowAcceptedSnapshotV1Schema.parse({ ...h.approved, definition: childDefinition, authoredDefinition: childDefinition,
        materializedLeaves: [{ ...materialized, actionId: 'deployments.deploy' }] }),
      parent, steps: [deferred], context: approvedContext(),
    });
    const operation = accepted.approvedOperation!;
    expect(operation.steps[0]?.binding).toEqual(deferred.binding);
    expect(resolveActionApprovalRouting({ actionId: 'deployments.deploy', spec: getActionSpec('deployments.deploy'), input: concrete,
      context: { surface: 'agent', authority: 'account_automation' }, approvedOperation: operation }).required).toBe(true);
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      ...h.mode, binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted }));
    const reopened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...h.mode,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope) });
    expect(reopened.kind).toBe('available');
    if (reopened.kind === 'available') expect(reopened.content.approvedOperation).toEqual(operation);
    const storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId: 'host', state: 'running',
      origin: { kind: 'direct' }, acceptedEnvelope,
      keyCensus: WorkflowRunRecipientCensusResponseV1Schema.parse((await h.storage.execute({ operation: 'get', runId }) as {
        keyCensus: unknown }).keyCensus) });
    const seal = (id: string, sequence: string, parentRecordId: string | null, memberOrdinal: string,
      progress: Parameters<typeof sealWorkflowProgressStoredEnvelopeV1>[0]['progress'], owner = accountId, sourceRun = runId) =>
      serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ ...h.mode,
        binding: { v: 1, purpose: 'invocation_progress', accountId: owner, runId: sourceRun,
          recordId: id, sequence, parentRecordId, memberOrdinal, attempt: '0' }, progress }));
    await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: '{}',
      rootInvocation: { id: 'root', contentEnvelope: seal('root', '0', null, '0', {
        kind: 'happier.workflow-progress.v1', blockKind: 'root', invocationPath: { blockId: '$root', scope: [] },
        attempt: '0', logicalInvocationRecordId: 'root' }) } });
    const producerResult = DeploymentActionOutputSchemasV1['deployments.templates.instantiate'].parse({ kind: 'applied', environmentId: concrete.environmentId,
      targetLinkId: concrete.targetLinkId, revision: concrete.expectedRevision,
      definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}` }, savedSecrets: [] });
    if (producerResult.kind !== 'applied') throw new Error('Expected an applied deployment fixture');
    const producerProgress = { kind: 'happier.workflow-progress.v1' as const, blockKind: 'action' as const,
      invocationPath: { blockId: 'instantiate', scope: [] }, attempt: '0', logicalInvocationRecordId: 'producer', result: producerResult };
    const childProgress = { kind: 'happier.workflow-progress.v1' as const, blockKind: 'action' as const,
      invocationPath: { blockId: 'apply', scope: [] }, attempt: '0', logicalInvocationRecordId: invocationId };
    await storage.execute({ operation: 'invocations.admit', runId, expectedRevision: 1, parentAttempt: 0, checkpointEnvelope: '{}', invocations: [
      { id: 'producer', sequence: '1', parentRecordId: 'root', memberOrdinal: '0', lifecycle: 'completed',
        contentEnvelope: seal('producer', '1', 'root', '0', producerProgress) },
      { id: invocationId, sequence: '2', parentRecordId: 'root', memberOrdinal: '1',
        contentEnvelope: seal(invocationId, '2', 'root', '1', childProgress) },
    ] });
    const storedProducer = storage.rowById('producer')!;
    expect(storedProducer.index.lifecycle).toBe('completed');
    expect(openWorkflowProgressStoredEnvelopeV1({ ...h.mode,
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: 'producer',
        sequence: '1', parentRecordId: 'root', memberOrdinal: '0', attempt: '0' },
      envelope: parseWorkflowStoredContentEnvelopeV1(storedProducer.contentEnvelope) }))
      .toMatchObject({ kind: 'available', content: { result: producerProgress.result } });
    let changed: 'input' | 'producer' | 'run' | 'account' | 'unfinished' | null = null;
    const reader = createWorkflowApprovedOperationReader({ storage: { execute: async (request, options) => {
      const response = await storage.execute(request, options);
      if (!changed || !['invocations.current', 'invocations.get'].includes(request.operation)
        || !response || typeof response !== 'object' || !('invocation' in response)) return response;
      const row = response.invocation as { index: Record<string, unknown>; contentEnvelope: string } | null;
      if (row?.index.id !== 'producer') return response;
      return { ...response, invocation: { ...row,
        index: { ...row.index, ...(changed === 'unfinished' ? { lifecycle: 'running' } : {}) },
        contentEnvelope: seal('producer', '1', 'root', '0', { ...producerProgress,
          ...(changed === 'producer' ? { result: { ...producerProgress.result, targetLinkId: 'different-target' } } : {}) },
          changed === 'account' ? 'another-owner' : accountId, changed === 'run' ? '62bd37c4-99c6-41cf-90a5-3a1be2b1e031' : runId) } };
    } }, resolveEncryption: async () => h.encryption });
    const read = (phase: 'prepare' | 'dispatch') => reader({ runId, actionId: 'deployments.deploy', input: preparedConcrete,
      semanticInput: changed === 'input' ? { ...concrete, serverId: 'another-home' } : concrete, context: h.context, phase });
    const proof = await read('prepare');
    expect(proof?.steps, storage.operations().join(',')).toEqual([{ actionId: 'deployments.deploy', input: preparedConcrete }]);
    const producerReads = storage.calls.filter(call => call.operation === 'invocations.current' && call.memberOrdinal === '0');
    expect(producerReads).toHaveLength(1); // Three operands share one exact producer read, never an inventory scan.
    expect(storage.operations()).not.toContain('invocations.list');
    let effects = 0;
    const grant = ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
      actions: { families: [], ids: ['deployments.deploy'] },
      targets: { sessions: [], machines: [], environments: [concrete.environmentId] } });
    // The signed Home authorization is an authenticated transport boundary.
    // Its canonical schema retains the independently admitted child-only grant.
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-workflow-child', binding: {
      accountId, principalId: accountId, credentialId: 'workflow-child', grant,
      serverIdentityId: 'home', custodianAccountId: accountId, machineId: 'host', installationId: 'installation',
      actionId: 'deployments.deploy', requestId: actionRequestId, requestEnvelopeDigest: 'A'.repeat(43),
      environmentId: concrete.environmentId, target: { kind: 'machine', machineId: 'host' },
      workflowActionOrigin: { runId, requestId: actionRequestId },
    } });
    const deploymentAction: NonNullable<ActionExecutorDeps['deploymentAction']> = async (actionId, input, context) => {
      if (actionId === 'deployments.deploy') {
        effects++;
        expect(readHostReviewedChildOperationV1(context, actionId, input)?.parent).toEqual(parent);
        expect(context.externalActionExecutionAuthorization).toBe(authorization);
        expect(context.externalActionExecutionAuthorization?.binding.actionId).toBe('deployments.deploy');
        expect(context.externalActionCredential?.grant).toEqual(grant);
        return { ok: true, environmentId: concrete.environmentId, revision: concrete.expectedRevision,
          deploymentId: 'created-deployment', deploymentRevision: 1, state: 'queued' };
      }
      return { ok: true,
        environment: createDeploymentEnvironmentHeaderV1({ id: concrete.environmentId, serverId: 'home' }), targetLinks: [] };
    };
    const actionAutomations = createActionAutomationPortV1({
      accountId, seed: async () => ({ v: 1, rows: [] }), settle: async () => {},
    });
    const executor = createActionExecutor({ deploymentAction, actionAutomations,
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(deploymentAction),
      readApprovedOperation: async request => request.runId ? reader({ ...request, runId: request.runId }) : null });
    const executionContext: ActionExecutorContext = { ...h.context, surface: 'agent', authority: 'account_automation',
      serverId: 'home', serverIdentityId: 'home', runtimeAccountId: accountId,
      externalActionCredential: { accountId, principalId: accountId, credentialId: 'workflow-child', grant },
      externalActionExecutionAuthorization: authorization, externalActionTarget: authorization.binding.target,
      interactivePresentation: 'unavailable', actionsSettings: normalizeActionsSettingsV1({ v: 1,
        actions: { 'deployments.deploy': { approvalRequiredSurfaces: ['agent'] } } }) };
    expect(resolveActionApprovalRouting({ actionId: 'deployments.deploy', spec: getActionSpec('deployments.deploy'),
      input: preparedConcrete, context: executionContext, settings: executionContext.actionsSettings,
      approvedOperation: proof }).required).toBe(true);
    const beforePrepare = storage.calls.length;
    const prepared = await executor.prepare('deployments.deploy', concrete, executionContext);
    expect(prepared.kind, prepared.kind === 'settled' ? JSON.stringify(prepared.result) : undefined).toBe('ready');
    expect(effects).toBe(0);
    expect(storage.calls.slice(beforePrepare).map(call => call.operation))
      .toEqual(['get', 'invocations.get', 'invocations.get', 'invocations.current']);
    for (const control of ['input', 'producer', 'run', 'account', 'unfinished'] as const) {
      changed = control;
      expect(await read('prepare'), control).toBeNull();
    }
    changed = null;
    await storage.execute({ operation: 'invocations.fact', runId, invocationId, invocationAttempt: '0',
      expectedContentRevision: '0', expectedLifecycle: 'pending', lifecycle: 'admitting',
      contentEnvelope: seal(invocationId, '2', 'root', '1', { ...childProgress, execution: {
        kind: 'action', actionId: 'deployments.deploy', actionRequestId, localInputId: 'local', input: concrete,
      } }) });
    expect((await read('dispatch'))?.steps).toEqual([{ actionId: 'deployments.deploy', input: preparedConcrete }]);
    const beforeDispatch = storage.calls.length;
    if (prepared.kind === 'ready') expect(await prepared.invocation.run()).toMatchObject({ ok: true });
    // The exact prepared child spends its retained admission without reopening Run custody.
    expect(storage.calls.slice(beforeDispatch)).toHaveLength(0);
    expect(effects).toBe(1);
    const setupOnlyGrant = ApiTokenGrantV1Schema.parse({ ...grant, actions: { families: [], ids: [parent.actionId] } });
    const setupOnlyContext: ActionExecutorContext = { ...executionContext,
      externalActionCredential: { ...executionContext.externalActionCredential!, grant: setupOnlyGrant },
      externalActionExecutionAuthorization: { ...authorization, binding: { ...authorization.binding, grant: setupOnlyGrant } } };
    expect(await executor.execute('deployments.deploy', concrete, setupOnlyContext))
      .toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
    expect(effects).toBe(1);
    let directEffects = 0;
    const directTransport: NonNullable<ActionExecutorDeps['deploymentAction']> = async (actionId, input, context) => {
      if (actionId !== 'deployments.deploy') return deploymentAction(actionId, input, context);
      directEffects++;
      expect(readHostReviewedChildOperationV1(context, actionId, input)?.parent).toEqual(parent);
      expect(context.externalActionExecutionAuthorization).toBe(authorization);
      return { ok: true, environmentId: concrete.environmentId, revision: concrete.expectedRevision,
        deploymentId: 'direct-created-deployment', deploymentRevision: 1, state: 'queued' };
    };
    const directExecutor = createActionExecutor({ deploymentAction: directTransport, actionAutomations,
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(directTransport) });
    const executeIssued = async (context: ActionExecutorContext) => {
      const admission = await reader({ runId, actionId: 'deployments.deploy', input: concrete,
        semanticInput: concrete, context, phase: 'dispatch' });
      expect(typeof admission?.invokeReviewedChild).toBe('function');
      return admission?.invokeReviewedChild?.(issued => directExecutor.execute('deployments.deploy', concrete, issued));
    };
    expect(await executeIssued(executionContext)).toMatchObject({ ok: true });
    expect(await executeIssued(setupOnlyContext)).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
    expect(directEffects).toBe(1);
    changed = 'producer';
    expect(await read('dispatch')).toBeNull();
  });

  it('binds selected trigger consent to prepared effects and checks the actual post-hook semantic input', async () => {
    const h = await fixture(false);
    const triggerId = 'selected-deployment';
    const automationId = 'deployment-automation';
    const fixed = { serverId: 'home', environmentId: 'staging', targetLinkId: 'runtime', whenBusy: 'supersede' as const };
    const semanticInput = { ...fixed, sha: 'a'.repeat(40), requestKey: 'push-one' };
    const deployDefinition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [
      { name: 'sha', valueType: 'string', required: true }, { name: 'requestKey', valueType: 'string', required: true },
    ], defaults: {}, blocks: [
      { kind: 'action', id: 'apply', actionId: 'deployments.deploy',
        input: { ...Object.fromEntries(Object.entries(fixed).map(([name, value]) => [name, { kind: 'literal', value }])),
          sha: { kind: 'input', name: 'sha' }, requestKey: { kind: 'input', name: 'requestKey' } } },
    ] });
    const preparedInput = DeploymentDeployInputV1Schema.parse({ ...fixed, expectedRevision: 3,
      expectedTargetLinkRevision: 2, requestKey: semanticInput.requestKey,
      contentArtifactId: 'reviewed-candidate', contentHeaderVersion: 1, contentBodyVersion: 1 });
    let row: ReturnType<typeof AutomationDefinitionDetailSchema.parse> | undefined;
    const unavailable = async (): Promise<never> => { throw new Error('Unexpected mutation or inventory'); };
    const triggerReads: string[] = [];
    const triggers = createAccountWorkflowTriggerActions({ automations: {
      get: async id => { triggerReads.push(id); return id === automationId ? row ?? null : null; },
      list: async () => ({ automations: [], nextCursor: null }), listDetails: async () => ({ automations: [], nextCursor: null }),
      create: async request => {
        const selected = request.triggers[0];
        if (!selected || selected.trigger.kind !== 'pluginEvent' || 'homeViewCheck' in selected.trigger) {
            throw new Error('Expected a Machine Event');
        }
        const sourceSelectorId = 'sourceSelectorId' in selected.trigger ? selected.trigger.sourceSelectorId : AutomationSourceSelectorIdV1Schema.parse('00000000-0000-4000-8000-000000000001');
        const triggerDefinitionEnvelope = 'triggerDefinitionEnvelope' in selected.trigger ? selected.trigger.triggerDefinitionEnvelope
          : sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding: { v: 1, automationId: request.automationId,
            triggerId: AutomationTriggerIdSchema.parse(selected.triggerId), triggerRevision: 0, triggerKind: 'pluginEvent',
            eventRef: selected.trigger.eventRef, sourceSelectorId }, definition: {
            v: 1, sourceInstanceId: selected.trigger.sourceInstanceId, sourceConfig: selected.trigger.sourceConfig,
            displayLabel: selected.trigger.displayLabel, filter: selected.trigger.filter, maximumObservationAgeMs: selected.trigger.maximumObservationAgeMs } });
        row = AutomationDefinitionDetailSchema.parse({ id: request.automationId, name: request.name, description: null,
          enabled: request.enabled, targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null,
          createdAt: 1, updatedAt: 1, workflowDefinitionId: null, scopeSessionId: null,
          assignments: request.assignments?.map(assignment => ({ ...assignment, enabled: assignment.enabled ?? true,
            priority: assignment.priority ?? 0, updatedAt: 1 })), executionRecipe: request.executionRecipe,
          triggers: [{ kind: 'pluginEvent', id: selected.triggerId, revision: 0, createdAt: 1, updatedAt: 1,
            enabled: selected.trigger.enabled, eventRef: selected.trigger.eventRef, sourceSelectorId,
            sourceContractVersion: selected.trigger.sourceContractVersion, observation: { kind: 'checkpointedPull', watcher: null },
            sourceStatus: null, sourceCatalogStatus: null, triggerDefinitionEnvelope: JSON.stringify(triggerDefinitionEnvelope) }] });
        return row;
      }, reconcile: unavailable, delete: unavailable },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      resolveWorkflow: unavailable, randomBytes: size => new Uint8Array(size),
      newId: (() => { let id = 0; return () => ++id === 1 ? triggerId : automationId; })(),
      nativeAccount: { accountId, serverId: 'home', isCurrent: async () => true } });
    const saved = await triggers.add({ target: { kind: 'inline', definition: deployDefinition },
      project: { machineId: 'host', directory: '/repo' }, deployment: {}, actionApproval: 'automatic',
      trigger: { kind: 'pluginEvent', enabled: true,
        eventRef: { pluginId: 'happier.scm.forge.github', localId: 'automation/repository-pushed-v1' },
        sourceInstanceId: 'repository', sourceContractVersion: 1, sourceConfig: {}, displayLabel: 'Repository',
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
          machineId: 'host', materializationId: 'github-install', pluginId: 'happier.scm.forge.github' } },
        filter: null, maximumObservationAgeMs: null },
    }, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home', runtimeAccountId: accountId,
      actionRequestId: 'real-trigger-save' });
    const savedOperation = saved.set.context?.actionApprovals?.[0]?.operation;
    if (!savedOperation || !row || !saved.set.context) throw new Error('Real Save must produce exact consent');
    const operation = savedOperation;
    const accepted = WorkflowAcceptedSnapshotV1Schema.parse({ ...h.approved, approvedOperation: operation,
      definition: deployDefinition, authoredDefinition: deployDefinition,
      inputs: { sha: semanticInput.sha, requestKey: semanticInput.requestKey },
      materializedLeaves: [{ ...h.approved.materializedLeaves[0], actionId: 'deployments.deploy', actionInput: semanticInput }] });
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted }));
    if (!row) throw new Error('Stored trigger required');
    const event = row.triggers[0];
    if (event?.kind !== 'pluginEvent') throw new Error('Stored Event required');
    const evidence = { v: 1 as const, kind: 'pluginEvent' as const, eventRef: event.eventRef,
      sourceSelectorId: event.sourceSelectorId, occurrenceId: 'delivery-one', occurredAt: 1, payload: { after: semanticInput.sha } };
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent', triggerId,
      triggerRevision: event.revision, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }), occurredAt: 1,
      evidence: { eventRef: event.eventRef, sourceSelectorId: event.sourceSelectorId } });
    const reader = createWorkflowApprovedOperationReader({ storage: { execute: async (request, options) => {
      const result = await h.storage.execute(request, options);
      return request.operation === 'get' && result && typeof result === 'object' && 'run' in result ? {
        ...result, acceptedEnvelope, run: { ...WorkflowRunSummaryV1Schema.parse(result.run),
          origin: { kind: 'automation', automationId, cause } },
      } : result;
    } }, resolveEncryption: async () => h.encryption });
    const context: ActionExecutorContext = { ...h.context, surface: 'agent', authority: 'account_automation', serverId: 'home',
      interactivePresentation: 'unavailable' };
    const read = (actualSemanticInput: unknown, input: unknown = preparedInput) => reader({ runId,
      actionId: 'deployments.deploy', input, semanticInput: actualSemanticInput, context, phase: 'prepare' });
    const proof = await read(semanticInput);
    expect(proof?.steps).toEqual([{ actionId: 'deployments.deploy', input: preparedInput }]);
    for (const changed of [{ whenBusy: 'refuse' }, { targetLinkId: 'foreign' }, { environmentId: 'foreign' },
      { sourceMethod: 'upload' }]) expect(await read({ ...semanticInput, ...changed })).toBeNull();
    expect(await read(undefined)).toBeNull();
    const deploymentAction = async () => ({ ok: true as const,
      environment: createDeploymentEnvironmentHeaderV1({ id: 'staging', serverId: 'home' }), targetLinks: [] });
    for (const changed of [null, { whenBusy: 'refuse' }, { targetLinkId: 'foreign' }, { sourceMethod: 'upload' }]) {
      // The plugin interception is an external extension boundary; the real
      // executor, private reader, codecs and selected trigger owner stay live.
      const executor = createActionExecutor({
        deploymentAction, resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(deploymentAction),
        interceptActionExecution: async () => ({ status: 'continue', input: { ...semanticInput, ...changed } }),
        readApprovedOperation: async request => request.runId ? reader({ ...request, runId: request.runId }) : null,
      });
      const result = await executor.prepare('deployments.deploy', semanticInput, context);
      if (changed === null) expect(result.kind).toBe('ready');
      else expect(result).toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'action_interactive_review_required' } });
    }
    expect(triggerReads).toEqual([]);
    await h.storage.execute({ operation: 'invocations.fact', runId, invocationId, invocationAttempt: '0',
      expectedContentRevision: '0', expectedLifecycle: 'pending', lifecycle: 'admitting',
      contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: invocationId,
          sequence: '1', parentRecordId: 'root', memberOrdinal: '0', attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', blockKind: 'action', invocationPath: { blockId: 'apply', scope: [] },
          attempt: '0', logicalInvocationRecordId: invocationId,
          execution: { kind: 'action', actionId: 'deployments.deploy', actionRequestId, localInputId: 'local', input: semanticInput } },
      })),
    });
    const dispatch = () => reader({ runId, actionId: 'deployments.deploy', input: preparedInput,
      semanticInput, context, phase: 'dispatch' });
    expect((await dispatch())?.steps).toEqual([{ actionId: 'deployments.deploy', input: preparedInput }]);
    let effects = 0;
    const childTransport: NonNullable<ActionExecutorDeps['deploymentAction']> = async (actionId, input, issued) => {
      if (actionId !== 'deployments.deploy') return deploymentAction();
      effects++;
      expect(input).toEqual(preparedInput);
      expect(readHostReviewedChildOperationV1(issued, actionId, input)?.parent).toEqual(operation.parent);
      return { ok: true, environmentId: 'staging', revision: 3, deploymentId: 'saved-trigger-deploy',
        deploymentRevision: 1, state: 'queued' };
    };
    const childExecutor = createActionExecutor({ deploymentAction: childTransport,
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(childTransport),
      readApprovalProfile: id => bindApprovalProfileV1([], id) });
    const required = await reader({ runId, actionId: 'deployments.deploy', input: preparedInput, semanticInput,
      context: { ...context, actionsSettings: normalizeActionsSettingsV1({ v: 1,
        actions: { 'deployments.deploy': { approvalRequiredSurfaces: ['agent'] } } }) }, phase: 'dispatch' });
    expect(typeof required?.invokeReviewedChild).toBe('function');
    expect(await required?.invokeReviewedChild?.(issued => childExecutor.execute('deployments.deploy', preparedInput, issued)))
      .toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
    const explicitlyRestricted = await reader({ runId, actionId: 'deployments.deploy', input: preparedInput, semanticInput,
      context: { ...context, approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, workflowApprovalProfileSource: 'step' },
      phase: 'dispatch' });
    expect(await explicitlyRestricted?.invokeReviewedChild?.(issued => childExecutor.execute('deployments.deploy', preparedInput, issued)))
      .toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
    expect(effects).toBe(0);
    const automatic = await dispatch();
    expect(await automatic?.invokeReviewedChild?.(issued => childExecutor.execute('deployments.deploy', preparedInput, issued)))
      .toMatchObject({ ok: true });
    expect(effects).toBe(1);
    if (!row) throw new Error('Stored Save required');
    row = { ...row, enabled: false };
    expect(await dispatch()).toMatchObject({ approvedBy: { accountId } });
    expect(triggerReads).toEqual([]);
  });

  it('requires exact completed parent approval rather than frozen Workflow policy or an approval bypass', async () => {
    await expect(prepareWorkflowApprovedOperationSnapshot({ snapshot: snapshot(), parent, steps,
      context: { runtimeAccountId: accountId, surface: 'ui', authority: 'present_user', bypassApprovals: true } }))
      .rejects.toMatchObject({ code: 'approval_required' });
    await expect(prepareWorkflowApprovedOperationSnapshot({ snapshot: snapshot(), parent: { ...parent,
      input: { ...parent.input, machineId: 'changed' } }, steps, context: approvedContext() }))
      .rejects.toMatchObject({ code: 'approval_required' });
    const review = approvedContext();
    await expect(prepareWorkflowApprovedOperationSnapshot({ snapshot: snapshot(), parent, steps,
      context: { ...review, presentUserApproval: { ...review.presentUserApproval!, decidingAccountId: undefined } } }))
      .rejects.toMatchObject({ code: 'approval_required' });
    const mutableParent = { ...parent, input: { ...parent.input } };
    const prepared = await prepareWorkflowApprovedOperationSnapshot({ snapshot: snapshot(), parent: mutableParent, steps, context: approvedContext() });
    expect(prepared.approvedOperation).toEqual({ parent, approvedBy: { accountId }, steps });
    mutableParent.input.machineId = 'changed-after-preparation';
    expect(prepared.approvedOperation?.parent.input.machineId).toBe('host');
  });

  it('reopens stored approval for each exact pending/admitting invocation and withdraws it on cancellation', async () => {
    const h = await fixture();
    expect(await h.reader({ runId, context: h.context, phase: 'prepare' })).toEqual(h.approved.approvedOperation);
    expect(await h.reader({ runId, context: h.context, phase: 'dispatch' })).toBeNull();
    await h.admit();
    expect(await h.reader({ runId, context: h.context, phase: 'dispatch' })).toEqual(h.approved.approvedOperation);
    const reads = h.storage.calls.filter(call => call.operation === 'get');
    expect(reads).toHaveLength(3);
    expect(h.storage.operations()).not.toContain('list');
    h.storage.requestControl('cancelled');
    expect(await h.reader({ runId, context: h.context, phase: 'dispatch' })).toBeNull();
  });

  it.each([false, true])('names the Run to Home in every request of an approved token step (encrypted: %s)', async encrypted => {
    const actionId = 'machines.command.run' as const;
    const input = { command: 'echo ready' };
    const commandDefinition = { version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'action', id: 'apply', actionId, input: { command: { kind: 'literal', value: input.command } } }] };
    const target = { kind: 'machine' as const, machineId: 'host' };
    const requestId = 'parent-request';
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted', binding: {
      serverIdentityId: 'home', accountId, principalId: accountId, credentialId: 'token', grant: API_TOKEN_FULL_GRANT_V1,
      accountEncryptionMode: encrypted ? 'e2ee' : 'plain', custodianAccountId: accountId, machineId: 'host', installationId: 'installation',
      actionId: 'workflow.run.start', requestId, requestEnvelopeDigest: 'A'.repeat(43), target } });
    const accepted = WorkflowAcceptedSnapshotV1Schema.parse({ ...snapshot(), authoredDefinition: commandDefinition, definition: commandDefinition,
      materializedLeaves: [{ ...snapshot().materializedLeaves[0], actionId, actionInput: input }],
      origin: { kind: 'direct', actionPolicy: { surface: 'agent', authority: 'account_automation' } },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'api', accountId, principalId: accountId, credentialId: 'token' },
        externalActionExecutionAuthorization: authorization } });
    const start = { actionId: 'workflow.run.start' as const, input: { runId, source: { kind: 'inline', definition: commandDefinition } } };
    const reviewed = await prepareWorkflowApprovedOperationSnapshot({ snapshot: accepted, parent: start, steps: [{ actionId, input }],
      context: { actionRequestId: requestId, approvedActionReplay: { artifactId: 'approval' },
        presentUserApproval: { artifactId: 'approval', actionId: start.actionId, requestId,
          inputDigest: computeActionInputApprovalDigestV1(start.actionId, start.input), decidingAccountId: accountId } } });
    const h = await fixture(false, encrypted, reviewed);
    await h.admit();
    const privateKey = installationKeyPairFixture(new Uint8Array(32).fill(7)).secretKey;
    const step = buildWorkflowActionContext({ runId, authorization: reviewed.authorization, origin: reviewed.origin });
    const root = await projectExternalActionRequesterHttpAuthorization({ authorization: step.externalActionExecutionAuthorization!,
      serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.test', target,
      installationId: 'installation', privateKey, rootAdmitted: true });
    const context: ActionExecutorContext = { ...step, actionRequestId, runtimeAccountId: accountId, externalActionTarget: target,
      externalActionExecutionAuthorization: root! };
    const admission = await h.reader({ runId, actionId, input, context, phase: 'dispatch' });
    const named = await admission?.invokeReviewedChild?.(async issued => {
      const request = resolveExternalActionServerRequestHeaders({ context: issued, effectActionId: actionId, method: 'GET',
        path: '/v1/machines/host', daemonToken: 'computer', serverIdentityId: 'home', installationId: 'installation', privateKey });
      return { ok: request.ok, run: request.ok ? request.headers[EXTERNAL_ACTION_WORKFLOW_RUN_HEADER_V1] : undefined };
    });
    expect(named).toEqual({ ok: true, run: runId });
  });

  it('uses exact reviewed input that first becomes available in the admitting invocation', async () => {
    const action = { pluginId: 'example.publisher', localId: 'publish' };
    const actionId = formatQualifiedPluginActionId(action);
    const input = { revision: 'reviewed' };
    const initial = snapshot();
    const leaf = { ...initial.materializedLeaves[0]!, actionId, actionInput: input,
      actionContract: { inputSchema: { type: 'object', additionalProperties: true }, outputSchema: {}, secretInputPaths: [] } };
    const otherInput = { revision: 'other' };
    const sourceKey = 'builtin:child';
    const apply = (revision: string) => ({ kind: 'action', id: leaf.blockId, actionId,
      input: { revision: { kind: 'literal', value: revision } } });
    const nested = { kind: 'workflow', id: 'nested', workflowRef: sourceKey, input: {} };
    const root = { ...initial.definition, blocks: [apply(input.revision), nested] };
    const h = await fixture(false, false, WorkflowAcceptedSnapshotV1Schema.parse({ ...initial,
      definition: root, authoredDefinition: root, frozenChildren: { [sourceKey]: { ...initial.definition, blocks: [apply(otherInput.revision)] } },
      materializedLeaves: [leaf, { sourceKey: '$root', blockId: nested.id, kind: nested.kind, authoredWorkspace: leaf.authoredWorkspace,
        selection: leaf.selection, executionTarget: leaf.executionTarget, childRef: sourceKey },
      { ...leaf, sourceKey, actionInput: otherInput }],
      approvedOperation: { parent, approvedBy: { accountId }, steps: [{ actionId, input }] },
    }));
    const context = { ...h.context, surface: 'agent' as const, authority: 'account_automation' as const };
    const executor = createActionExecutor({
      readApprovedOperation: request => request.runId ? h.reader({ ...request, runId: request.runId }) : Promise.resolve(null),
      invokeContributedAction: async request => readHostReviewedChildOperationV1(request.context, actionId, request.input)
        ? { ok: true, result: { kind: 'published' } }
        : { ok: false, errorCode: 'approval_required', error: 'approval_required' },
    });
    const envelope = { action, input };
    expect(await h.reader({ runId, actionId, input, context, phase: 'prepare' })).toBeNull();
    const prepared = await executor.prepare('action.invoke', envelope, context);
    if (prepared.kind !== 'ready') throw new Error(JSON.stringify(prepared));
    await h.admit(input);
    expect(await h.reader({ runId, actionId, input, context, phase: 'dispatch' }))
      .toMatchObject({ approvedBy: { accountId }, steps: [{ actionId, input }] });
    expect(await prepared.invocation.run()).toEqual({ ok: true, result: { kind: 'published' } });
  });

  it.each(['item', 'previous_iteration'] as const)('uses saved Automatic input from the exact %s', async selection => {
    const action = { pluginId: 'example.publisher', localId: 'publish' };
    const actionId = formatQualifiedPluginActionId(action);
    const triggerId = 'nightly';
    const automationId = 'publish';
    const definitionId = 'bd7ee83d-32c2-4eb1-9d35-efcf5212ef98';
    const reference: WorkflowAuthoredResultReference = { kind: 'result', path: ['revision'], producer: {
      blockId: 'find', scope: selection === 'item'
        ? { kind: 'item', loopBlockId: 'choices', index: { kind: 'literal', value: 0 } }
        : { kind: 'previous_iteration', loopBlockId: 'choices' },
    } };
    const find = { kind: 'action', id: 'find', actionId: formatQualifiedPluginActionId({ ...action, localId: 'find' }), input: {} };
    const publish = { kind: 'action', id: 'apply', actionId, input: { revision: reference } };
    const fromItem = selection === 'item';
    const authoredDefinition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'loop', id: 'choices', repetition: fromItem
        ? { kind: 'items', execution: 'sequential', failurePolicy: 'fail_stop', items: { kind: 'literal', value: ['first', 'second'] } }
        : { kind: 'count', count: { kind: 'literal', value: 2 } }, body: fromItem ? [find] : [find, publish] },
      ...(fromItem ? [publish] : []),
    ] });
    const base = snapshot();
    const materializedLeaves = [find, publish].map(block => ({
      ...base.materializedLeaves[0]!, blockId: block.id, actionId: block.actionId, actionInput: block.input,
      actionContract: { inputSchema: { type: 'object', additionalProperties: true }, outputSchema: {}, secretInputPaths: [] },
    }));
    const savedSteps = projectWorkflowTriggerConsentSteps({ definition: authoredDefinition, children: {},
      materializedLeaves, workflowRef: definitionId, deployment: false });
    expect(savedSteps).toContainEqual({ actionId, input: {}, binding: { kind: 'producer_result', references: { revision: reference } } });
    const accepted = WorkflowAcceptedSnapshotV1Schema.parse({ ...base, authoredDefinition, definition: authoredDefinition,
      materializedLeaves, source: { kind: 'automation', automationId, definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
        savedBy: { kind: 'person', accountId } },
      approvedOperation: { approvedBy: { accountId }, steps: savedSteps,
        parent: { actionId: 'workflow.trigger.update', input: { automationId, triggerId } } },
    });
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 0,
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor: 1 } }),
      occurredAt: 1, evidence: { scheduledFor: 1 } });
    const storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId: 'host', state: 'running',
      origin: { kind: 'automation', automationId, cause }, keyCensus: createPlainWorkflowRunKeyCensusFixture({ runId, accountId }),
      acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted })) });
    type Progress = Parameters<typeof sealWorkflowProgressStoredEnvelopeV1>[0]['progress'];
    const row = (id: string, sequence: string, parentRecordId: string | null, memberOrdinal: string,
      blockKind: Progress['blockKind'], invocationPath: Progress['invocationPath'], extra: Partial<Progress> = {}) => ({
      id, sequence, parentRecordId, memberOrdinal, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId, runId,
          recordId: id, sequence, parentRecordId, memberOrdinal, attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', blockKind, invocationPath, attempt: '0', logicalInvocationRecordId: id, ...extra },
      })),
    });
    await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: '{}',
      rootInvocation: row('root', '0', null, '0', 'root', { blockId: '$root', scope: [] }) });
    const loop = (index: number) => ({ kind: 'iteration' as const, blockId: 'choices', index });
    const body = (index: number, sequence: string) => row(`body-${index}`, sequence, 'choices', String(index), 'loop',
      { blockId: 'choices', scope: [loop(index)] },
      { frame: { ownerBlockId: 'choices', source: { kind: fromItem ? 'item' : 'iteration', index: String(index) } } });
    const input = { revision: 'same revision' };
    const result = (index: number, sequence: string) => row(`find-${index}`, sequence, `body-${index}`, '0', 'action',
      { blockId: 'find', scope: [loop(index)] }, { result: input });
    await storage.execute({ operation: 'invocations.admit', runId, expectedRevision: 1, parentAttempt: 0, checkpointEnvelope: '{}', invocations: [
      { ...row('choices', '1', 'root', '0', 'loop', { blockId: 'choices', scope: [] }), lifecycle: fromItem ? 'completed' : 'running' },
      { ...body(0, '2'), lifecycle: 'completed' },
      { ...result(0, '3'), lifecycle: 'completed' },
      { ...body(1, '4'), lifecycle: fromItem ? 'completed' : 'running' },
      { ...result(1, '5'), lifecycle: 'completed' },
      { ...row(invocationId, '6', fromItem ? 'root' : 'body-1', '1', 'action',
        { blockId: 'apply', scope: fromItem ? [] : [loop(1)] }, {
          execution: { kind: 'action', actionId, actionRequestId, localInputId: 'local', input },
        }), lifecycle: 'admitting' },
    ] });
    const context: ActionExecutorContext = { actionRequestId, executionRunWorkflowRunId: runId, runtimeAccountId: accountId,
      actionCaller: { kind: 'workflowRun', runId, authorization: accepted.authorization }, surface: 'agent', authority: 'account_automation' };
    let other: 'item' | 'slot' | 'run' | undefined;
    const reader = createWorkflowApprovedOperationReader({ storage: { execute: async (request, options) => {
      const current = await storage.execute(request, options);
      if (!other || request.operation !== 'invocations.current' || request.parentRecordId !== 'choices') return current;
      if (other === 'item') return await storage.execute({ operation: 'invocations.get', runId, invocationId: 'body-1' });
      if (other === 'slot') return await storage.execute({ operation: 'invocations.get', runId, invocationId: 'choices' });
      const { invocation } = current as { invocation: { index: Record<string, unknown>; contentEnvelope: string } };
      return { invocation: { ...invocation, index: { ...invocation.index, runId: definitionId } } };
    } }, resolveEncryption: async () => ({ witness: { mode: 'plain' } }) });
    const executor = createActionExecutor({
      readApprovedOperation: request => request.runId ? reader({ ...request, runId: request.runId }) : Promise.resolve(null),
      invokeContributedAction: async request => readHostReviewedChildOperationV1(request.context, actionId, request.input)
        ? { ok: true, result: { kind: 'published' } }
        : { ok: false, errorCode: 'approval_required', error: 'approval_required' },
    });
    const execute = () => executor.execute('action.invoke', { action, input }, context);
    expect(await execute()).toEqual({ ok: true, result: { kind: 'published' } });
    for (other of ['item', 'slot', 'run'] as const) {
      expect(await execute(), other).toMatchObject({ ok: false, errorCode: 'approval_required' });
    }
    expect(storage.operations()).not.toContain('invocations.list');
  });

  it('refuses changed durable child input and arbitrary matching-run callers', async () => {
    const h = await fixture();
    await h.admit({ ...steps[0]!.input, machineId: 'different-target' });
    expect(await h.reader({ runId, context: h.context, phase: 'dispatch' })).toBeNull();
    expect(await h.reader({ runId, context: { actionRequestId }, phase: 'prepare' })).toBeNull();
    expect(await h.reader({ runId, context: { ...h.context, actionRequestId: `${runId}/another/0` }, phase: 'prepare' })).toBeNull();
  });

  it('does not treat an ordinary Workflow start or its frozen present-user policy as approval for children', async () => {
    const h = await fixture(false);
    await h.admit();
    expect(await h.reader({ runId, context: h.context, phase: 'prepare' })).toBeNull();
    expect(await h.reader({ runId, context: h.context, phase: 'dispatch' })).toBeNull();
  });

  const ownStepRows: readonly (readonly [string, boolean, Readonly<{ trigger?: true; ask?: true; author?: Readonly<{ kind: 'person' | 'agent'; accountId: string }>;
    draft?: true; saved?: false; person?: false; asksFirst?: true; repositoryApprover?: string;
    repository?: { approvedBy?: string; inputs?: 'starter' | 'inherited' | 'default'; externalEvent?: true; browser?: true; pullRequest?: true; result?: true } }>])[] = [
    ['pressed Start, own version', true, {}],
    ['pressed Start, unsaved draft', true, { saved: false }],
    ['pressed Start, version their Agent saved', true, { author: { kind: 'agent', accountId } }],
    ["pressed Start, a colleague's version", false, { author: { kind: 'person', accountId: 'colleague' } }],
    ["pressed Start in the editor, a colleague's version", false, { author: { kind: 'person', accountId: 'colleague' }, draft: true }],
    ['pressed Start in the editor, own version', true, { draft: true }],
    ['started without a person', false, { person: false }],
    ['trigger, own version', true, { trigger: true }],
    ['schedule, repository version approved by its owner', true, { trigger: true, repositoryApprover: accountId }],
    ['schedule set to Ask, repository version approved by its owner', false, { trigger: true, repositoryApprover: accountId, ask: true }],
    ["schedule, repository version approved by someone else", false, { trigger: true, repositoryApprover: 'colleague' }],
    ['trigger set to Ask, own version', false, { trigger: true, ask: true }],
    ['trigger, version their Agent saved', true, { trigger: true, author: { kind: 'agent', accountId } }],
    ["trigger, a colleague's version", false, { trigger: true, author: { kind: 'person', accountId: 'colleague' } }],
    ['trigger that asks before it changes something, own version', false, { trigger: true, asksFirst: true }],
    ['repository version approved by this Account', true, { repository: { approvedBy: accountId } }],
    ['repository version approved by another Account', false, { repository: { approvedBy: 'colleague' } }],
    ['repository version started by an Agent without a person’s approval', false, { repository: {}, person: false }],
    ['repository version with trigger Ask', false, { repository: { approvedBy: accountId }, ask: true }],
    ['repository version uses a destination supplied at Start', true, { repository: { approvedBy: accountId, inputs: 'starter' } }],
    ['repository repair inherits somebody else’s inputs', false, { repository: { approvedBy: accountId, inputs: 'inherited' } }],
    ['repository browser step gets its invocation routing from the host', true, { repository: { approvedBy: accountId, browser: true } }],
    ['repository version receives a destination from an event', false, { repository: { approvedBy: accountId, externalEvent: true } }],
    ['pull request version with event values still runs a literal command', true, { trigger: true, repository: { approvedBy: accountId, pullRequest: true } }],
    ['pull request version uses an authored default', true, { trigger: true, repository: { approvedBy: accountId, pullRequest: true, inputs: 'default' } }],
    ['pull request version uses an input from outside the file', false, { trigger: true, repository: { approvedBy: accountId, pullRequest: true, inputs: 'inherited' } }],
    ['pull request version reads an event operand', false, { trigger: true, repository: { approvedBy: accountId, pullRequest: true, externalEvent: true } }],
    ['pull request version reads an earlier result', false, { trigger: true, repository: { approvedBy: accountId, pullRequest: true, result: true } }],
    ['pull request version with trigger Ask', false, { trigger: true, ask: true, repository: { approvedBy: accountId, pullRequest: true } }],
    ['pull request version approved by a different Account', false, { trigger: true, repository: { approvedBy: 'colleague', pullRequest: true } }],
  ];
  it.each(ownStepRows)('runs a step of the own Workflow without a second question: %s, %s', async (_row, covered, start) => {
    const actionId = 'machines.command.run';
    const input = { command: 'pnpm test' };
    const event = start.repository?.pullRequest
      ? { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-lifecycle-v1' }
      : DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded;
    const eventPath = ['target'];
    const externalEvent = start.repository?.externalEvent === true;
    const browserTarget = { kind: 'externalUrl', targetId: 'event-page', url: 'https://example.com/changed' };
    const browser = externalEvent || start.repository?.browser || start.repository?.result;
    const selectedActionId = browser ? 'browser.view.open' : actionId;
    const intendedInput = browser ? { browserSessionId: 'session', viewId: 'workflow', kind: 'openView',
      commandId: 'open-workflow', platform: 'web', target: browserTarget } : input;
    const binding = start.repository?.inputs ? { kind: 'input', name: 'command' } : { kind: 'literal', value: input.command };
    const actionInput = browser ? { ...Object.fromEntries(Object.entries(intendedInput)
      .filter(([field]) => !['browserSessionId', 'viewId', 'commandId'].includes(field))
      .map(([field, value]) => [field, { kind: 'literal', value }])),
      ...(externalEvent ? { target: { kind: 'trigger_event', event, path: eventPath } } : {}),
      ...(start.repository?.result ? { target: { kind: 'result', producer: { blockId: 'producer', scope: { kind: 'current' } }, path: ['target'] } } : {}),
    } : { command: binding };
    const currentDefinition = WorkflowDefinitionV1Schema.parse({ ...definition,
      ...(start.repository?.inputs ? { inputs: [{ name: 'command', valueType: 'string', required: start.repository.inputs !== 'default',
        ...(start.repository.inputs === 'default' ? { default: input.command } : {}) }] } : {}),
      blocks: [...(start.repository?.result ? [{ kind: 'action', id: 'producer', actionId, input: { command: { kind: 'literal', value: input.command } } }] : []),
        { kind: 'action', id: 'apply', actionId: selectedActionId, input: actionInput }] });
    const base = snapshot();
    const workflow = 'repo:.happier/workflows/start.yaml';
    const digest = 'a'.repeat(64);
    const savedBy = start.author ?? { kind: 'person' as const, accountId };
    const definitionId = 'bd7ee83d-32c2-4eb1-9d35-efcf5212ef98';
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const triggerId = 'every-night';
    const written = WorkflowAcceptedSnapshotV1Schema.parse({ ...base,
      definition: currentDefinition, authoredDefinition: currentDefinition,
      materializedLeaves: base.materializedLeaves.map(leaf => ({ ...leaf, actionId: selectedActionId, actionInput: browser ? Object.fromEntries(Object.entries(intendedInput)
        .filter(([field]) => !['browserSessionId', 'viewId', 'commandId'].includes(field))) : intendedInput })),
      ...(start.repository ? {
        repositoryDigests: { [workflow]: digest },
        triggerEventValues: externalEvent || start.repository.pullRequest ? [{ event, path: eventPath, value: browserTarget }] : [],
        ...(start.repository.inputs ? { inputs: input } : {}),
      } : {}),
      source: start.repositoryApprover
        ? { kind: 'repo', workflow, digest, versionApproval: { kind: 'schedule', accountId: start.repositoryApprover } }
        : start.repository ? { kind: 'repo', workflow, digest, ...(start.repository.approvedBy ? {
          versionApproval: { kind: start.repository.pullRequest ? 'pullRequest' : 'start', accountId: start.repository.approvedBy,
            ...(start.repository.inputs === 'starter' ? { inputNames: ['command'] } : {}) },
        } : {}) }
        : start.trigger ? { kind: 'automation', automationId: 'nightly', definitionId, revision, savedBy }
        : start.saved === false ? { kind: 'inline' }
          : start.draft ? { kind: 'inline', sourceArtifactId: definitionId, sourceSavedBy: savedBy }
            : { kind: 'saved', definitionId, revision, savedBy },
      origin: { kind: 'direct', ...(start.person === false ? {}
        : { authenticatedStarterV1: { requestRef: 'start', requester: { serverId: 'home', accountId } } }),
        ...(start.ask ? { triggerAsks: true } : {}),
      },
    });
    const h = await fixture(false, false, written, start.repository !== undefined);
    const evidence = start.repository?.pullRequest
      ? { v: 1 as const, kind: 'pluginEvent' as const, eventRef: event, occurrenceId: 'pr-17',
        sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('9d5af559-2c82-4c22-b6a0-ecabce38a631'), occurredAt: 1, payload: {} }
      : { v: 1 as const, kind: 'schedule' as const, scheduledFor: 1 };
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: evidence.kind, triggerId, triggerRevision: 0,
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }),
      occurredAt: 1, evidence: evidence.kind === 'pluginEvent' ? { eventRef: event, sourceSelectorId: evidence.sourceSelectorId } : { scheduledFor: 1 } });
    // Run storage is the boundary; it returns the Run's own admitted origin.
    const reader = createWorkflowApprovedOperationReader({ nativeAccountId: accountId, storage: { execute: async (request, options) => {
      const result = await h.storage.execute(request, options);
      return start.trigger && request.operation === 'get' && result && typeof result === 'object' && 'run' in result ? { ...result,
        run: { ...WorkflowRunSummaryV1Schema.parse(result.run), origin: { kind: 'automation', automationId: 'nightly', cause } } } : result;
    } }, resolveEncryption: async () => h.encryption });
    await h.admit(intendedInput);
    if (browser) {
      const effects: unknown[] = [];
      const executor = createActionExecutor({
        readApprovedOperation: request => request.runId ? reader({ ...request, runId: request.runId }) : Promise.resolve(null),
        runtimeActionExecute: async ({ input }) => {
          effects.push(input);
          return { v: 1, commandId: 'open-workflow', status: 'dispatched', adapterKind: 'userBrowserExtension', events: [] };
        },
      });
      const context: ActionExecutorContext = { ...h.context, serverId: 'home', surface: 'agent', authority: 'account_automation' };
      const differentInput = { ...intendedInput, target: { ...browserTarget, url: 'https://other.example.com' } };
      await executor.execute('browser.view.open', differentInput, context);
      expect(effects).toEqual([]);

      const outcome = await executor.execute('browser.view.open', intendedInput, context);
      expect(effects, JSON.stringify(outcome)).toEqual(covered ? [{ ...intendedInput, focus: true }] : []);
      if (covered) expect(outcome).toMatchObject({ ok: true, result: { status: 'dispatched' } });
      return;
    }
    const effects: unknown[] = [];
    const executor = createActionExecutor({
      readApprovedOperation: request => request.runId ? reader({ ...request, runId: request.runId }) : Promise.resolve(null),
      machineCommandRun: async actual => { effects.push(actual); return { exitCode: 0, stdout: 'passed', stderr: '' }; },
    });
    const context: ActionExecutorContext = { ...h.context, serverId: 'home', surface: 'agent', authority: 'account_automation',
      ...(start.asksFirst ? { approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, workflowApprovalProfileSource: 'trigger' } : {}) };
    if (start.repositoryApprover) {
      // The Run's review must be available to the Action host even if own-step routing could already dispatch it.
      const review = await reader({ runId, actionId, input, context, phase: 'dispatch' });
      if (covered) expect(review?.steps).toEqual([{ actionId, input }]);
      else expect(review).toBeNull();
    }
    // The person's own Ask for this Action stays in force, and only the written command is covered.
    await executor.execute(actionId, input, { ...context,
      actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } }) });
    await executor.execute(actionId, { ...input, command: 'rm -rf .' }, context);
    expect(effects).toEqual([]);
    const outcome = await executor.execute(actionId, input, context);
    expect(effects, JSON.stringify(outcome)).toEqual(covered ? [input] : []);
  });

  const reviewedStepRows = [
    { step: 'a Session deletion', actionId: 'session.delete', input: { sessionId: 'finished-session' } },
    { step: 'a cloud computer deletion', actionId: 'machines.managed.delete', input: { homeId: 'home', managedId: 'cloud-computer', when: 'now', expectedRevision: 1, intent: 'delete', reviewedDependencies: true } },
    { step: 'a computer restart', actionId: 'machines.reboot', input: { serverId: 'home', machineId: 'machine', expectedInstallationId: 'installation' } },
    { step: 'a plugin Action', actionId: 'acme.ops/actions/release', input: { version: '2' } },
  ] as const;
  it.each(reviewedStepRows)('names the Run\'s review to the host of $step, though the person\'s own step asks nothing', async ({ actionId, input }) => {
    const plugin = parseQualifiedPluginActionId(actionId);
    const currentDefinition = { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'apply', actionId,
      input: Object.fromEntries(Object.entries(input).map(([key, value]) => [key, { kind: 'literal', value }])) }] };
    const base = snapshot();
    const run = async (start: Readonly<{ savedBy?: string; person?: false; approved?: true; ask?: true; neverAsk?: true }> = {}) => {
      const written = WorkflowAcceptedSnapshotV1Schema.parse({ ...base, definition: currentDefinition, authoredDefinition: currentDefinition,
        materializedLeaves: base.materializedLeaves.map(leaf => ({ ...leaf, actionId, actionInput: input,
          actionContract: { ...leaf.actionContract, secretInputPaths: [] } })),
        source: { kind: 'saved', definitionId: 'bd7ee83d-32c2-4eb1-9d35-efcf5212ef98', revision: { headerVersion: 1, bodyVersion: 1 },
          savedBy: { kind: 'person', accountId: start.savedBy ?? accountId } },
        origin: { kind: 'direct', actionPolicy: { surface: 'ui', authority: start.person === false || start.approved ? 'account_automation' : 'present_user' },
          ...(start.person === false ? {} : start.approved ? { startApprovedBy: { accountId } } : { authenticatedStarterV1: { requestRef: 'start', requester: { serverId: 'home', accountId } } }) } });
      const h = await fixture(false, false, written);
      await h.admit(input);
      const reader = createWorkflowApprovedOperationReader({ nativeAccountId: accountId, storage: h.storage, resolveEncryption: async () => h.encryption });
      const reviews: unknown[] = [];
      const stopped: string[] = [];
      // The Home and the computer are the boundary; the reader, the approval policy and the reviewed child are real.
      const executor = createActionExecutor({
        readApprovedOperation: request => request.runId ? reader({ ...request, runId: request.runId }) : Promise.resolve(null),
        homeDomainAction: async request => {
          reviews.push(readHostReviewedChildOperationV1(request.context, actionId, request.input)?.parent);
          return stopped.length > 0 ? { success: true } : { ok: false, errorCode: 'session_active', error: 'session_active' };
        },
        sessionStop: async request => { stopped.push(request.sessionId); return { sessionId: request.sessionId, stopped: true }; },
        managedMachineAction: async request => {
          reviews.push(readHostReviewedChildOperationV1(request.context, actionId, request.input)?.parent);
          return { kind: 'accepted', managedId: 'cloud-computer', intentRevision: 2 };
        },
        machineReboot: async request => {
          reviews.push(readHostReviewedChildOperationV1(request.context, actionId, request.input)?.parent);
          return { kind: 'accepted', operation: { operationId: 'restart-operation-1' }, bootedAt: 1 };
        },
        invokeContributedAction: async request => {
          reviews.push(readHostReviewedChildOperationV1(request.context, actionId, request.input)?.parent);
          return { ok: true, result: { released: true } };
        },
      });
      const settings = normalizeActionsSettingsV1({ v: 1, actions: start.ask ? { [actionId]: { approvalRequiredSurfaces: ['agent'] } } : {},
        ...(start.neverAsk ? { approvalWaivedSurfaces: { [actionId]: ['agent'] } } : {}) });
      const context: ActionExecutorContext = { ...buildWorkflowActionContext({ runId, source: written.source, sourceKey: '$root',
        authorization: written.authorization, ...(written.origin ? { origin: written.origin } : {}) }),
        actionRequestId, runtimeAccountId: accountId, serverId: 'home', actionsSettings: settings };
      const outcome = plugin ? await executor.execute('action.invoke', { action: plugin, input }, context)
        : await executor.execute(ActionIdSchema.parse(actionId), input, context);
      return { outcome, reviews };
    };
    for (const start of [{}, { neverAsk: true }, { approved: true }] as const) {
      const own = await run(start);
      expect(own.reviews, JSON.stringify({ start, outcome: own.outcome })).toContainEqual({ actionId: 'workflow.run.start', input: {} });
      expect(own.reviews, JSON.stringify(start)).not.toContain(undefined);
      expect(own.outcome, JSON.stringify(own.outcome)).toMatchObject({ ok: true });
    }
    if (plugin) return;
    // An Ask the person set, a colleague's version and a Run an Agent started keep their question.
    for (const start of [{ ask: true }, { savedBy: 'colleague' }, { person: false }] as const) {
      const held = await run(start);
      expect(held.reviews, JSON.stringify({ start, outcome: held.outcome })).toEqual([]);
    }
  });

  const reviewRows = reviewedStepRows.filter(row => row.actionId !== 'session.delete').flatMap(row => ([
    { where: 'a trigger, own version', reviewed: true },
    { where: 'a trigger, version their Agent saved', reviewed: true, savedByAgent: true },
    { where: 'a trigger set to Ask', reviewed: false, ask: true },
    { where: 'a trigger with a review saved for an earlier version', reviewed: true, staleReview: true },
    { where: 'a trigger, value from an earlier step', reviewed: true, earlier: true },
    { where: 'a Workflow inside the own trigger\'s Workflow', reviewed: true, inside: accountId },
    { where: 'a Workflow inside that a colleague saved', reviewed: false, inside: 'colleague' },
    { where: 'a pressed Start, a Workflow inside', reviewed: true, inside: accountId, pressed: true },
    { where: 'a repository file', reviewed: false, pressed: true, repo: true },
  ] as readonly Readonly<{ where: string; reviewed: boolean; savedByAgent?: true; ask?: true; staleReview?: true; earlier?: true; inside?: string; pressed?: true; repo?: true }>[])
    .map(start => ({ ...row, ...start })));
  it.each(reviewRows)('asks about $step exactly when its host gets no review: $where', async row => {
    const { actionId, input } = row;
    const plugin = parseQualifiedPluginActionId(actionId);
    const [definitionId, childRef, triggerId] = ['bd7ee83d-32c2-4eb1-9d35-efcf5212ef98', 'builtin:child', 'every-night'];
    const field = Object.keys(input).find(key => typeof (input as Record<string, unknown>)[key] === 'string')!;
    const value = (input as Record<string, string>)[field]!;
    const find = { kind: 'action', id: 'find', actionId: 'acme.ops/actions/find', input: {} };
    const step = { kind: 'action', id: 'apply', actionId, input: { ...Object.fromEntries(Object.entries(input).map(([key, item]) => [key, { kind: 'literal', value: item }])),
      ...(row.earlier ? { [field]: { kind: 'result', producer: { blockId: 'find', scope: { kind: 'current' } }, path: ['value'] } } : {}) } };
    const own = { version: 1, inputs: [], defaults: {}, blocks: row.earlier ? [find, step] : [step] };
    const authored = row.inside ? { ...own, blocks: [{ kind: 'workflow', id: 'nested', workflowRef: childRef, input: {} }] } : own;
    const base = snapshot();
    const leaf = { ...base.materializedLeaves[0]!, actionId, actionInput: row.earlier ? { ...input, [field]: step.input[field] } : input,
      actionContract: { inputSchema: { type: 'object' }, outputSchema: {}, secretInputPaths: [] } };
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const savedBy = { kind: row.savedByAgent ? 'agent' : 'person', accountId };
    const written = WorkflowAcceptedSnapshotV1Schema.parse({ ...base, definition: authored, authoredDefinition: authored,
      ...(row.inside ? { frozenChildren: { [childRef]: own }, frozenChildrenSavedBy: { [childRef]: { kind: 'person', accountId: row.inside } } } : {}),
      materializedLeaves: row.inside ? [{ ...leaf, sourceKey: childRef }, { sourceKey: '$root', blockId: 'nested', kind: 'workflow',
        authoredWorkspace: leaf.authoredWorkspace, selection: leaf.selection, executionTarget: leaf.executionTarget, childRef }]
        : row.earlier ? [{ ...leaf, blockId: 'find', actionId: find.actionId, actionInput: {} }, leaf] : [leaf],
      source: row.repo ? { kind: 'repo', workflow: 'repo:.happier/workflows/release.yaml', digest: 'a'.repeat(64) }
        : row.pressed ? { kind: 'saved', definitionId, revision, savedBy }
          : { kind: 'automation', automationId: 'nightly', definitionId, revision, savedBy },
      origin: { kind: 'direct', ...(row.pressed ? { actionPolicy: { surface: 'ui', authority: 'present_user' } } : {}), ...(row.ask ? { triggerAsks: true } : {}),
        authenticatedStarterV1: { requestRef: 'start', requester: { serverId: 'home', accountId } } },
      ...(row.staleReview ? { approvedOperation: { approvedBy: { accountId }, steps: [{ actionId: 'machines.command.run', input: { command: 'earlier version' } }],
        parent: { actionId: 'workflow.trigger.update', input: { automationId: 'nightly', triggerId } } } } : {}) });
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 0,
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor: 1 } }),
      occurredAt: 1, evidence: { scheduledFor: 1 } });
    const h = await fixture(false, false, written);
    let storage = h.storage;
    if (row.earlier) {
      storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId: 'host', state: 'running', origin: { kind: 'direct' },
        keyCensus: createPlainWorkflowRunKeyCensusFixture({ runId, accountId }),
        acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: written })) });
      const seal = (id: string, sequence: string, parentRecordId: string | null, memberOrdinal: string, blockId: string, blockKind: 'root' | 'action',
        extra: Partial<Parameters<typeof sealWorkflowProgressStoredEnvelopeV1>[0]['progress']> = {}) => serializeWorkflowStoredContentEnvelopeV1(
        sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: id,
          sequence, parentRecordId, memberOrdinal, attempt: '0' }, progress: { kind: 'happier.workflow-progress.v1', blockKind,
          invocationPath: { blockId, scope: [] }, attempt: '0', logicalInvocationRecordId: id, ...extra } }));
      await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: '{}',
        rootInvocation: { id: 'root', contentEnvelope: seal('root', '0', null, '0', '$root', 'root') } });
      await storage.execute({ operation: 'invocations.admit', runId, expectedRevision: 1, parentAttempt: 0, checkpointEnvelope: '{}', invocations: [
        { id: 'producer', sequence: '1', parentRecordId: 'root', memberOrdinal: '0', lifecycle: 'completed',
          contentEnvelope: seal('producer', '1', 'root', '0', 'find', 'action', { result: { value } }) },
        { id: invocationId, sequence: '2', parentRecordId: 'root', memberOrdinal: '1', contentEnvelope: seal(invocationId, '2', 'root', '1', 'apply', 'action') }] });
      await storage.execute({ operation: 'invocations.fact', runId, invocationId, invocationAttempt: '0', expectedContentRevision: '0',
        expectedLifecycle: 'pending', lifecycle: 'admitting', contentEnvelope: seal(invocationId, '2', 'root', '1', 'apply', 'action', {
          execution: { kind: 'action', actionId, actionRequestId, localInputId: 'local', input } }) });
    } else await h.admit(input);
    const reader = createWorkflowApprovedOperationReader({ nativeAccountId: accountId, storage: { execute: async (request, options) => {
      const result = await storage.execute(request, options);
      return !row.pressed && request.operation === 'get' && result && typeof result === 'object' && 'run' in result ? { ...result,
        run: { ...WorkflowRunSummaryV1Schema.parse(result.run), origin: { kind: 'automation', automationId: 'nightly', cause } } } : result;
    } }, resolveEncryption: async () => h.encryption });
    const context: ActionExecutorContext = { ...buildWorkflowActionContext({ runId, source: written.source, sourceKey: row.inside ? childRef : '$root',
      ...(written.frozenChildrenSavedBy ? { frozenChildrenSavedBy: written.frozenChildrenSavedBy } : {}),
      ...(row.pressed ? {} : { automationId: 'nightly', automationCause: cause }),
      authorization: written.authorization, ...(written.origin ? { origin: written.origin } : {}) }),
      actionRequestId, runtimeAccountId: accountId, serverId: 'home' };
    const reviewed = await reader({ runId, actionId, input, semanticInput: input, context, phase: 'dispatch' });
    // The question reads the caller, the host reads the review: both say the same about one step.
    expect({ ownStep: isOwnWorkflowStepV1(context.actionCaller), reviewed: reviewed !== null }).toEqual({ ownStep: row.reviewed, reviewed: row.reviewed });
    if (!reviewed) return;
    expect(await reader({ runId, actionId, input: { ...input, [field]: 'changed' }, semanticInput: { ...input, [field]: 'changed' }, context, phase: 'dispatch' })).toBeNull();
    expect(plugin === null || reviewed.approvedBy.accountId === accountId).toBe(true);
  });

  it('does not spend copied trigger Save proof without its live selected private trigger', async () => {
    const h = await fixture(false);
    const accepted = WorkflowAcceptedSnapshotV1Schema.parse({ ...h.approved,
      approvedOperation: { approvedBy: { accountId }, steps,
        parent: { actionId: 'workflow.trigger.update', input: { automationId: 'deployment-automation', triggerId: 'deployment-trigger' } } } });
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted }));
    // Run storage is the external boundary; the real reader must not interpret
    // a copied person Save as ordinary parent consent or assume a current row.
    const reader = createWorkflowApprovedOperationReader({ storage: { execute: async (operation, options) => {
      const result = await h.storage.execute(operation, options);
      return operation.operation === 'get' && result && typeof result === 'object' ? { ...result, acceptedEnvelope } : result;
    } }, resolveEncryption: async () => h.encryption });
    expect(await reader({ runId, context: h.context, phase: 'prepare' })).toBeNull();
    await h.admit();
    expect(await reader({ runId, context: h.context, phase: 'dispatch' })).toBeNull();
  });

  it.each(['setup', 'app-command'] as const)('reopens exact scheduled %s consent and holds edited operands or stricter Ask', async kind => {
    const actionId = kind === 'setup' ? 'machines.setup.apply' : 'machines.services.exec';
    const input: Record<string, JsonValue> = kind === 'setup' ? steps[0]!.input : {
      serverId: 'home', machineId: 'host', target: { kind: 'current', serviceId: 'environment/app', expectedGeneration: 'generation-a' },
      mode: 'exec', argv: ['app', 'jobs:run'],
    };
    const currentSteps = [{ actionId, input }];
    const currentDefinition = WorkflowDefinitionV1Schema.parse({ ...definition, blocks: [{ kind: 'action', id: 'apply', actionId,
      input: Object.fromEntries(Object.entries(input).map(([key, value]) => [key, { kind: 'literal', value }])) }] });
    const initial = snapshot();
    const h = await fixture(false, false, { ...initial, definition: currentDefinition, authoredDefinition: currentDefinition,
      materializedLeaves: initial.materializedLeaves.map(leaf => ({ ...leaf, actionId, actionInput: input })) });
    const triggerId = 'exact-schedule';
    const automationId = 'exact-command-automation';
    const operation = await prepareWorkflowApprovedOperation({ parent: { actionId: 'workflow.trigger.add', input: {
      target: { kind: 'inline', definition: StrictJsonValueSchema.parse(currentDefinition) }, project: { machineId: 'host', directory: '/repo' },
      trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } },
      actionApproval: 'automatic',
    } }, steps: currentSteps, context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
      runtimeAccountId: accountId, serverId: 'home', actionRequestId: 'save-schedule' },
      nativeAccount: { accountId, serverId: 'home', isCurrent: async () => true } });
    const accepted = { ...h.approved, approvedOperation: operation };
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted }));
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId,
      triggerRevision: 0, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId,
        evidence: { v: 1, kind: 'schedule', scheduledFor: 1 } }), occurredAt: 1, evidence: { scheduledFor: 1 } });
    const reader = createWorkflowApprovedOperationReader({ storage: { execute: async (request, options) => {
      const result = await h.storage.execute(request, options);
      return request.operation === 'get' && result && typeof result === 'object' && 'run' in result ? {
        ...result, acceptedEnvelope, run: { ...WorkflowRunSummaryV1Schema.parse(result.run),
          origin: { kind: 'automation', automationId, cause } },
      } : result;
    } }, resolveEncryption: async () => h.encryption });
    for (const phase of ['prepare', 'dispatch'] as const) {
      if (kind === 'app-command') expect(await reader({ runId, actionId,
        input: { ...input, argv: ['app', 'jobs:delete'] }, context: h.context, phase })).toBeNull();
      if (phase === 'dispatch') await h.admit();
      const proof = await reader({ runId, actionId, input: input, context: h.context, phase });
      expect(proof?.steps).toEqual(currentSteps);
      expect(resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId),
        input: input, context: { surface: 'agent', authority: 'account_automation' }, approvedOperation: proof }).required).toBe(false);
      expect(resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId),
        input: { ...input, machineId: 'changed' }, context: { surface: 'agent', authority: 'account_automation' },
        approvedOperation: proof }).required).toBe(true);
      expect(resolveActionApprovalRouting({ actionId, spec: getActionSpec(actionId),
        input: input, context: { surface: 'agent', authority: 'account_automation' }, approvedOperation: proof,
        settings: normalizeActionsSettingsV1({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } }) }).required).toBe(true);
    }
    if (kind === 'app-command') {
      let effects = 0;
      const context: ActionExecutorContext = { ...h.context, surface: 'agent', authority: 'account_automation', serverId: 'home' };
      // Native exec and storage are boundaries; exact consent and Action admission stay real.
      const executor = createActionExecutor({
        machineServiceScope: async () => ({ kind: 'environment', environmentId: 'environment' }),
        machineServiceExec: async () => { effects++; return { exitCode: 0, stdout: 'completed', stderr: '' }; },
        readApprovedOperation: async request => request.runId ? reader({ ...request, runId: request.runId }) : null,
      });
      for (const changed of [
        { ...input, argv: ['app', 'jobs:delete'] }, { ...input, mode: 'run' },
        { ...input, target: { kind: 'current', serviceId: 'environment/worker', expectedGeneration: 'generation-a' } },
        { ...input, target: { kind: 'current', serviceId: 'environment/app', expectedGeneration: 'generation-b' } },
        { ...input, machineId: 'other-machine' }, { ...input, serverId: 'other-home' },
      ]) {
        expect(await reader({ runId, actionId, input: changed, context: h.context, phase: 'dispatch' })).toBeNull();
        expect(await executor.execute(actionId, changed, context)).toMatchObject({ ok: false });
        expect(effects).toBe(0);
      }
      expect(await executor.execute(actionId, input, { ...context,
        actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } }),
      })).toMatchObject({ ok: false });
      expect(effects).toBe(0);
      expect(await executor.execute(actionId, input, context)).toMatchObject({ ok: true, result: { exitCode: 0 } });
      expect(effects).toBe(1);
    }
  });

  it.each(['deploy-request-a', 'deploy-request-b'])('spends saved structured Action-event consent only on the exact accepted shell invocation (%s)', async requestId => {
    const actionId = 'machines.command.run';
    const event = { kind: 'action', phase: 'before' } as const;
    const literal = '$(touch injected); "quoted" & literal\nnext line';
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], blocks: [{
      kind: 'action', id: 'apply', actionId, input: {
        command: { kind: 'literal', value: 'cat; exit 7' },
        stdin: { kind: 'object', fields: { actionId: { kind: 'trigger_event', event, path: ['actionId'] },
          requestId: { kind: 'trigger_event', event, path: ['requestId'] },
          literal: { kind: 'literal', value: literal } } },
        env: { kind: 'object', fields: { HAPPIER_PHASE: { kind: 'trigger_event', event, path: ['phase'] } } },
      },
    }] });
    const materialized = await materializeWorkflowTriggerActionDefinition({ definition, inputs: {},
      project: { machineId: 'host', directory: '/repo' }, resolveWorkflow: async () => { throw new Error('No child Workflow'); } });
    if (!materialized.materialized.ok) throw new Error(materialized.materialized.error.code);
    const consentSteps = projectWorkflowTriggerConsentSteps({ definition, children: {},
      materializedLeaves: materialized.materialized.materializedLeaves, deployment: false });
    const trigger = { kind: 'action', enabled: true, phase: 'before', mode: 'wait', onFailure: 'refuse',
      actionIds: [DEPLOYMENT_DEPLOY_ACTION_ID_V1] } as const;
    const operation = await prepareWorkflowApprovedOperation({ parent: { actionId: 'workflow.trigger.add', input: {
      target: { kind: 'inline', definition: StrictJsonValueSchema.parse(definition) },
      project: { machineId: 'host', directory: '/repo' }, trigger: StrictJsonValueSchema.parse(trigger), actionApproval: 'automatic',
    } }, steps: consentSteps, context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
      runtimeAccountId: accountId, serverId: 'home', actionRequestId: 'save-event-check' },
      nativeAccount: { accountId, serverId: 'home', isCurrent: async () => true } });
    const evidence = { actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1, requestId, phase: 'before' } as const;
    const initial = WorkflowAcceptedSnapshotV1Schema.parse({ ...snapshot(), definition, authoredDefinition: definition,
      materializedLeaves: materialized.materialized.materializedLeaves,
      triggerEventValues: sealWorkflowTriggerEventValuesV1([definition], { event, payload: evidence }), approvedOperation: operation });
    const h = await fixture(false, false, initial, true);
    const triggerId = 'event-shell-check';
    const automationId = 'event-shell-automation';
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'action', triggerId, triggerRevision: 0,
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'action', occurredAt: 1,
        subjects: [], ...evidence } }), occurredAt: 1, evidence });
    let accepted = initial;
    const reader = createWorkflowApprovedOperationReader({ storage: { execute: async (request, options) => {
      const result = await h.storage.execute(request, options);
      return request.operation === 'get' && result && typeof result === 'object' && 'run' in result ? { ...result,
        acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
          ...h.mode, binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted })),
        run: { ...WorkflowRunSummaryV1Schema.parse(result.run), origin: { kind: 'automation', automationId, cause } },
      } : result;
    } }, resolveEncryption: async () => h.encryption, nativeAccountId: accountId });
    const input = { command: 'cat; exit 7', stdin: { actionId: evidence.actionId, requestId, literal }, env: { HAPPIER_PHASE: 'before' } };
    for (const phase of ['prepare', 'dispatch'] as const) {
      if (phase === 'dispatch') await h.admit(input);
      expect((await reader({ runId, actionId, input, context: h.context, phase }))?.steps).toEqual([{ actionId, input }]);
      const nativeContext = { ...h.context, runtimeAccountId: undefined };
      expect((await reader({ runId, actionId, input, context: nativeContext, phase }))?.steps).toEqual([{ actionId, input }]);
      expect(await reader({ runId, actionId, input, context: { ...nativeContext, runtimeAccountId: 'another-account' }, phase })).toBeNull();
      for (const changed of [{ ...input, command: 'delete files' }, { ...input, stdin: { ...input.stdin, literal: 'changed' } },
        { ...input, env: { HAPPIER_PHASE: 'after' } }]) {
        expect(await reader({ runId, actionId, input: changed, context: h.context, phase })).toBeNull();
      }
      expect(await reader({ runId, actionId, input, context: { ...h.context, actionRequestId: `${runId}/foreign/0` }, phase })).toBeNull();
      expect(await reader({ runId: 'foreign-run', actionId, input, context: h.context, phase })).toBeNull();
    }
    let effects = 0;
    const executor = createActionExecutor({
      readApprovedOperation: request => request.runId ? reader({ ...request, runId: request.runId }) : Promise.resolve(null),
      machineCommandRun: async (actual, context) => {
        expect(actual).toEqual(input);
        expect(context.authority).toBe('account_automation');
        effects++;
        return { ok: false, errorCode: 'command_failed', error: 'Command failed',
          details: { exitCode: 7, stdout: '', stderr: 'check failed' } };
      },
    });
    expect(await executor.execute(actionId, input, { ...h.context, serverId: 'home', surface: 'agent', authority: 'account_automation' }))
      .toMatchObject({ ok: false, errorCode: 'command_failed' });
    expect(effects).toBe(1);
    const changedDefinition = WorkflowDefinitionV1Schema.parse({ ...definition, blocks: [{ kind: 'action', id: 'apply', actionId,
      input: { command: { kind: 'literal', value: 'cat; exit 7' }, stdin: { kind: 'trigger_event', event, path: ['requestId'] } } }] });
    accepted = { ...initial, definition: changedDefinition };
    expect(await reader({ runId, actionId, input, context: h.context, phase: 'dispatch' })).toBeNull();
  });

  it('keeps transient input and undiscovered contributed input out of durable parent approval', async () => {
    const confidentialSteps: WorkflowApprovedOperationV1['steps'] = [
      { actionId: 'bugreport.submit', input: { pastedCliDoctorSnapshotJson: 'private diagnostic' } },
      { actionId: 'machines.setup.apply', input: { setup: { value: { _isSecretValue: true, value: 'transient' } } } },
      { actionId: 'plugin.acme.install', input: { password: 'transient' } },
    ];
    for (const step of confidentialSteps) {
      await expect(prepareWorkflowApprovedOperationSnapshot({ snapshot: snapshot(), parent,
        steps: [step], context: approvedContext() })).rejects.toMatchObject({ code: 'approval_required' });
    }
  });

  it('does no storage work for an unbound caller and reads only its selected Run and invocation when bound', async () => {
    const h = await fixture();
    const before = h.storage.calls.length;
    expect(await h.reader({ runId, context: {}, phase: 'prepare' })).toBeNull();
    expect(h.storage.calls.slice(before)).toEqual([]);
    expect(await h.reader({ runId, context: h.context, phase: 'prepare' })).toEqual(h.approved.approvedOperation);
    expect(h.storage.calls.slice(before)).toEqual([
      { operation: 'get', runId }, { operation: 'invocations.get', runId, invocationId },
    ]);
  });

  it('cannot spend one admitting invocation request on a different approved child', async () => {
    const h = await fixture();
    const multiple = await prepareWorkflowApprovedOperationSnapshot({ snapshot: snapshot(), parent,
      steps: [...steps, { actionId: steps[0]!.actionId, input: { ...steps[0]!.input, machineId: 'another-approved-target' } }],
      context: approvedContext() });
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: multiple }));
    const reader = createWorkflowApprovedOperationReader({ storage: { execute: async (operation, options) => {
      const result = await h.storage.execute(operation, options);
      return operation.operation === 'get' && result && typeof result === 'object' ? { ...result, acceptedEnvelope } : result;
    } }, resolveEncryption: async () => ({ witness: { mode: 'plain' } }) });
    expect((await reader({ runId, context: h.context, phase: 'prepare' }))?.steps).toEqual(steps);
    await h.admit();
    expect((await reader({ runId, context: h.context, phase: 'dispatch' }))?.steps).toEqual(steps);
    const context: ActionExecutorContext = { ...h.context, surface: 'agent', authority: 'account_automation' };
    const admission = await reader({ runId, context, phase: 'dispatch', actionId: 'machines.setup.apply', input: steps[0]!.input });
    expect(await admission?.invokeReviewedChild?.(async issued =>
      readHostReviewedChildOperationV1(issued, 'machines.setup.apply', steps[0]!.input)?.parent)).toEqual(parent);
    expect(await reader({ runId, context, phase: 'dispatch', actionId: 'machines.setup.apply',
      input: steps[0]!.input, semanticInput: { ...steps[0]!.input, machineId: 'another-approved-target' } })).toBeNull();
    expect(await reader({ runId, context, phase: 'dispatch', actionId: 'deployments.deploy', input: steps[0]!.input })).toBeNull();
  });

  it('fails closed on revoked reads and unavailable/mode-inconsistent private content', async () => {
    const h = await fixture();
    const revoked = createWorkflowApprovedOperationReader({ storage: { execute: async () => { throw new Error('run_not_found'); } },
      resolveEncryption: async () => ({ witness: { mode: 'plain' } }) });
    expect(await revoked({ runId, context: h.context, phase: 'prepare' })).toBeNull();
    const noKeys = createWorkflowApprovedOperationReader({ storage: h.storage, resolveEncryption: async () => null });
    expect(await noKeys({ runId, context: h.context, phase: 'prepare' })).toBeNull();
    const corrupt = createWorkflowApprovedOperationReader({ storage: { execute: async (operation, options) => {
      const result = await h.storage.execute(operation, options);
      return operation.operation === 'get' && result && typeof result === 'object'
        ? { ...result, acceptedEnvelope: JSON.stringify({ t: 'encrypted', c: 'not-plain' }) } : result;
    } }, resolveEncryption: async () => ({ witness: { mode: 'plain' } }) });
    expect(await corrupt({ runId, context: h.context, phase: 'prepare' })).toBeNull();
  });

  it('opens existing E2EE Run keys and declines unreadable Team-shared approval without preparing grants', async () => {
    const h = await fixture(true, true);
    await h.admit();
    expect(await h.reader({ runId, context: h.context, phase: 'dispatch' })).toEqual(h.approved.approvedOperation);
    const unreadable = createWorkflowApprovedOperationReader({ storage: { execute: async (operation, options) => {
      const result = await h.storage.execute(operation, options);
      if (operation.operation !== 'get' || !result || typeof result !== 'object' || !('keyCensus' in result)) return result;
      return { ...result, keyCensus: { ...WorkflowRunRecipientCensusResponseV1Schema.parse(result.keyCensus),
        access: 'view', callerDataEncryptionKey: null } };
    } }, resolveEncryption: async () => h.encryption });
    expect(await unreadable({ runId, context: h.context, phase: 'dispatch' })).toBeNull();
    expect(h.storage.operations()).not.toContain('run-key.commit');
  });

  it('W3B-02b: reuses step admission witness across createCliActionExecutorFromCredentials and readApprovedOperation (2x->1x storage/encryption/ancestry) while enforcing revocation', async () => {
    const { accountSettingsParse } = await import('@happier-dev/protocol');
    const { createCliActionExecutorFromCredentials } = await import('@/session/actions/createCliActionExecutorFromCredentials');
    const { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } = await import('@happier-dev/protocol/auth/apiTokenGrant');
    const { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, ActionAutomationIndexV1Schema } = await import('@happier-dev/protocol/automations/automationActionTriggerV1');

    const deployActionId = 'deployments.deploy';
    const producerInput = { serverId: 'home', environmentId: 'staging' };
    const deployFixedInput = {
      serverId: 'home', environmentId: 'staging',
      targetLinkId: 'target', expectedTargetLinkRevision: 1, requestKey: 'deploy-1',
      contentArtifactId: 'content-1', contentHeaderVersion: 1, contentBodyVersion: 1,
    };
    const deployInput = { ...deployFixedInput, expectedRevision: 1 };
    const producerRef = { kind: 'result' as const, producer: { blockId: 'env-read', scope: { kind: 'outer' as const, levels: 1 } }, path: ['environment', 'revision'] };
    const loopDef = WorkflowDefinitionV1Schema.parse({
      version: 1, inputs: [], defaults: {},
      blocks: [
        { kind: 'action', id: 'env-read', actionId: 'deployments.environments.get',
          input: Object.fromEntries(Object.entries(producerInput).map(([k, v]) => [k, { kind: 'literal', value: v }])) },
        {
          kind: 'loop', id: 'loop-outer',
          repetition: { kind: 'count', count: { kind: 'literal', value: 1 } },
          body: [{
            kind: 'action', id: 'apply', actionId: deployActionId,
            input: {
              ...Object.fromEntries(Object.entries(deployFixedInput).map(([k, v]) => [k, { kind: 'literal', value: v }])),
              expectedRevision: producerRef,
            },
          }],
        },
      ],
    });
    const loopSnapshot = WorkflowAcceptedSnapshotV1Schema.parse({
      ...snapshot(), authoredDefinition: loopDef, definition: loopDef,
      materializedLeaves: [
        {
          sourceKey: '$root', blockId: 'env-read', kind: 'action', selection: {}, authoredWorkspace: { kind: 'inherit' },
          executionTarget: { kind: 'session' }, actionId: 'deployments.environments.get', actionInput: producerInput,
          actionContract: { inputSchema: { type: 'object' }, outputSchema: {} },
        },
        {
          sourceKey: '$root', blockId: 'apply', kind: 'action', selection: {}, authoredWorkspace: { kind: 'inherit' },
          executionTarget: { kind: 'session' }, actionId: deployActionId, actionInput: deployInput,
          actionContract: { inputSchema: { type: 'object' }, outputSchema: {} },
        },
      ],
    });
    const h = await fixture(true, true, { ...loopSnapshot, approvedOperation: undefined }, true);
    const parentOp = await prepareWorkflowApprovedOperationSnapshot({
      snapshot: h.approved, parent, steps: [{ actionId: deployActionId, input: deployFixedInput,
        binding: { kind: 'producer_result', references: { expectedRevision: producerRef } } }],
      context: approvedContext(),
    });
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      ...h.mode, binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: parentOp,
    }));
    const envReadEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      ...h.mode,
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: 'env-read-row', sequence: '1', parentRecordId: 'root', memberOrdinal: '0', attempt: '0' },
      progress: {
        kind: 'happier.workflow-progress.v1', blockKind: 'action',
        invocationPath: { blockId: 'env-read', scope: [] }, attempt: '0', logicalInvocationRecordId: 'env-read-row',
        result: { ok: true, environment: createDeploymentEnvironmentHeaderV1({ id: 'staging', serverId: 'home', revision: 1 }), targetLinks: [] },
      },
    }));
    const loopRowEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      ...h.mode,
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: 'loop-row', sequence: '2', parentRecordId: 'root', memberOrdinal: '1', attempt: '0' },
      progress: {
        kind: 'happier.workflow-progress.v1', blockKind: 'loop',
        invocationPath: { blockId: 'loop-outer', scope: [] }, attempt: '0', logicalInvocationRecordId: 'loop-row',
      },
    }));
    const loopIterEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      ...h.mode,
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: 'loop-iter-0', sequence: '3', parentRecordId: 'loop-row', memberOrdinal: '0', attempt: '0' },
      progress: {
        kind: 'happier.workflow-progress.v1', blockKind: 'loop',
        frame: { ownerBlockId: 'loop-outer', source: { kind: 'iteration', index: '0' } },
        invocationPath: { blockId: 'loop-outer', scope: [{ kind: 'iteration', blockId: 'loop-outer', index: 0 }] },
        attempt: '0', logicalInvocationRecordId: 'loop-iter-0',
      },
    }));
    const childBinding = { v: 1 as const, purpose: 'invocation_progress' as const, accountId, runId, recordId: 'nested-child', sequence: '4', parentRecordId: 'loop-iter-0', memberOrdinal: '0', attempt: '0' };
    const nestedReqId = `${runId}/nested-child/0`;
    const childEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      ...h.mode,
      binding: childBinding,
      progress: {
        kind: 'happier.workflow-progress.v1', blockKind: 'action',
        invocationPath: { blockId: 'apply', scope: [{ kind: 'iteration', blockId: 'loop-outer', index: 0 }] },
        attempt: '0', logicalInvocationRecordId: 'nested-child',
        execution: { kind: 'action', actionId: deployActionId, actionRequestId: nestedReqId, localInputId: 'local', input: deployInput },
      },
    }));
    const nestedStorage = createWorkflowRunStorageTestkit({
      runId, machineId: 'host', accountId, state: 'running', origin: { kind: 'direct' }, acceptedEnvelope,
      keyCensus: WorkflowRunRecipientCensusResponseV1Schema.parse((await h.storage.execute({ operation: 'get', runId }) as { keyCensus: unknown }).keyCensus),
    });
    await nestedStorage.execute({
      operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: '{}',
      rootInvocation: {
        id: 'root',
        contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
          ...h.mode,
          binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: 'root', sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
          progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root', invocationPath: { blockId: '$root', scope: [] }, attempt: '0', logicalInvocationRecordId: 'root' },
        })),
      },
    });
    await nestedStorage.execute({
      operation: 'invocations.admit', runId, parentAttempt: 0, expectedRevision: 1, checkpointEnvelope: '{}',
      invocations: [
        { id: 'env-read-row', sequence: '1', parentRecordId: 'root', memberOrdinal: '0', lifecycle: 'completed', contentEnvelope: envReadEnvelope },
        { id: 'loop-row', sequence: '2', parentRecordId: 'root', memberOrdinal: '1', contentEnvelope: loopRowEnvelope },
        { id: 'loop-iter-0', sequence: '3', parentRecordId: 'loop-row', memberOrdinal: '0', contentEnvelope: loopIterEnvelope },
        { id: 'nested-child', sequence: '4', parentRecordId: 'loop-iter-0', memberOrdinal: '0', lifecycle: 'admitting', contentEnvelope: childEnvelope },
      ],
    });
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.sig`;
    const grant = ApiTokenGrantV1Schema.parse({
      ...API_TOKEN_FULL_GRANT_V1,
      actions: { families: [], ids: [deployActionId] },
      targets: { sessions: [], machines: [], environments: ['staging'] },
    });
    const authRoot = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1, token: 'home-admitted',
      binding: {
        serverIdentityId: 'home', accountId, principalId: accountId, credentialId: 'token',
        grant, custodianAccountId: accountId, machineId: 'host', installationId: 'inst',
        actionId: deployActionId, requestId: nestedReqId, requestEnvelopeDigest: 'A'.repeat(43),
        environmentId: 'staging', target: { kind: 'machine', machineId: 'host' },
        workflowActionOrigin: { runId, requestId: nestedReqId },
      },
    });
    const creds = { token, encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } };
    const axiosMod = await import('@/api/client/credentialAxios');
    let currentnessReads = 0;
    const postSpy = vi.spyOn(axiosMod.default, 'post').mockImplementation(async (url, body) => {
      if (String(url).endsWith('/v3/automations/runs/workflow-storage')) {
        return { status: 200, data: await nestedStorage.execute(body as never) };
      }
      throw new Error(`Unexpected post: ${String(url)}`);
    });
    const requestSpy = vi.spyOn(axiosMod.default, 'request').mockImplementation(async config => {
      if (new URL(String(config.url)).pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) {
        return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
      }
      throw new Error(`Unexpected request: ${String(config.url)}`);
    });
    const getSpy = vi.spyOn(axiosMod.default, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) {
        currentnessReads++;
        return { status: 200, data: { ...h.encryption.witness, signingKeyFingerprint: null, updatedAt: 1 } };
      }
      throw new Error(`Unexpected get: ${String(url)}`);
    });
    try {
      const deployActionSettings = normalizeActionsSettingsV1({
        v: 1,
        actions: { [deployActionId]: { approvalRequiredSurfaces: ['agent'] } },
      });
      const cliExecutor = createCliActionExecutorFromCredentials({
        credentials: creds,
        serverId: 'home',
        serverApiUrl: 'https://home.test',
        machineId: 'host',
        serverIdentityId: 'home',
        pluginActionExecutionOwner: 'current_process',
        resolveServerFeaturesSnapshot: async () => ({ status: 'ready', features: { features: { automations: { enabled: true } } } }) as never,
        actionsSettingsProvider: {
          getActionsSettings: () => deployActionSettings,
          getAccountSettings: () => accountSettingsParse({}),
        },
        resolveEnvironmentApprovalScope: async () => ({ scope: { kind: 'environment', environmentId: 'staging' } }),
        deploymentAction: async () => ({
          ok: true, environmentId: 'staging', revision: 1,
          deploymentId: 'created-deployment', deploymentRevision: 1, state: 'queued',
        }),
      } as never);
      const callsBefore = nestedStorage.calls.length;
      const prepared = await cliExecutor.prepare(deployActionId, deployInput, {
        surface: 'agent', authority: 'account_automation', serverId: 'home', serverIdentityId: 'home',
        runtimeAccountId: accountId, actionRequestId: nestedReqId,
        externalActionCredential: { accountId, principalId: accountId, credentialId: 'token', grant },
        externalActionTarget: { kind: 'machine', machineId: 'host' },
        externalActionExecutionAuthorization: authRoot,
        actionsSettings: deployActionSettings,
      });
      expect(prepared.kind, prepared.kind === 'settled' ? JSON.stringify(prepared.result) : undefined).toBe('ready');
      const result = prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
      const callsDuring = nestedStorage.calls.slice(callsBefore);
      // Baseline has 2x storage/encryption/ancestry reads unless step_witness reuses readAdmission & ancestry across both callers:
      // 1x in createCliActionExecutorFromCredentials + 1x in actionExecutor -> readApprovedOperation.
      expect(callsDuring.filter(c => c.operation === 'get')).toHaveLength(1);
      expect(currentnessReads).toBe(1);
      expect(callsDuring.filter(c => c.operation === 'invocations.get' && c.invocationId === 'nested-child')).toHaveLength(1);
      expect(callsDuring.filter(c => c.operation === 'invocations.get' && c.invocationId === 'loop-iter-0')).toHaveLength(1);
      expect(callsDuring.filter(c => c.operation === 'invocations.get' && c.invocationId === 'loop-row')).toHaveLength(1);
      expect(callsDuring.filter(c => c.operation === 'invocations.get' && c.invocationId === 'root')).toHaveLength(1);

      // Tampered/mismatched requestId is rejected.
      const wrongReqPrepared = await cliExecutor.prepare(deployActionId, deployInput, {
        surface: 'agent', authority: 'account_automation', serverId: 'home', serverIdentityId: 'home',
        runtimeAccountId: accountId, actionRequestId: `${runId}/wrong-leaf/0`,
        externalActionCredential: { accountId, principalId: accountId, credentialId: 'token', grant },
        externalActionTarget: { kind: 'machine', machineId: 'host' },
        externalActionExecutionAuthorization: { ...authRoot, binding: { ...authRoot.binding, requestId: `${runId}/wrong-leaf/0`, workflowActionOrigin: { runId, requestId: `${runId}/wrong-leaf/0` } } },
        actionsSettings: deployActionSettings,
      });
      expect(wrongReqPrepared.kind).toBe('ready');
      expect(wrongReqPrepared.kind === 'ready' ? await wrongReqPrepared.invocation.run() : wrongReqPrepared.result)
        .toMatchObject({ ok: false, errorCode: 'admission_unavailable' });

      // Revocation still blocks the next step.
      nestedStorage.requestControl('cancelled');
      const revoked = await cliExecutor.prepare(deployActionId, deployInput, {
        surface: 'agent', authority: 'account_automation', serverId: 'home', serverIdentityId: 'home',
        runtimeAccountId: accountId, actionRequestId: nestedReqId,
        externalActionCredential: { accountId, principalId: accountId, credentialId: 'token', grant },
        externalActionTarget: { kind: 'machine', machineId: 'host' },
        externalActionExecutionAuthorization: authRoot,
        actionsSettings: deployActionSettings,
      });
      const revokedResult = revoked.kind === 'ready' ? await revoked.invocation.run() : revoked.result;
      expect(revokedResult).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });

      // An exact step witness can reuse the loaded Run but cannot turn an ordinary
      // deployment approval into saved-trigger consent for these authored leaves.
      const { createWorkflowActionAdmissionReader, withWorkflowStepAdmissionWitness } = await import('./workflowActionAdmission');
      const { readWorkflowActionPolicyAdmissionContext } = await import('./workflowActionContext');
      const stepContext: ActionExecutorContext = {
        surface: 'agent', authority: 'account_automation', runtimeAccountId: accountId,
        actionRequestId: nestedReqId, externalActionExecutionAuthorization: authRoot,
        actionCaller: { kind: 'workflowRun', runId, authorization: parentOp.authorization },
      };
      const triggerOp = WorkflowApprovedOperationV1Schema.parse({
        parent: { actionId: 'workflow.trigger.add', input: {
          target: { kind: 'inline', definition: StrictJsonValueSchema.parse(loopDef) },
          project: { machineId: 'host', directory: '/repo' },
          trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } },
          actionApproval: 'automatic',
        } },
        approvedBy: { accountId },
        steps: parentOp.approvedOperation!.steps,
      });
      const trigAccepted = { ...parentOp, approvedOperation: triggerOp };
      const trigAcceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        ...h.mode, binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: trigAccepted,
      }));
      const trigStorage = createWorkflowRunStorageTestkit({
        runId, machineId: 'host', accountId, state: 'running', acceptedEnvelope: trigAcceptedEnvelope,
        origin: { kind: 'automation', automationId: 'auto-1', cause: AutomationRunCauseSchema.parse({
          kind: 'trigger', triggerKind: 'schedule', triggerId: 'trig-1', triggerRevision: 0,
          occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: 'trig-1', evidence: { v: 1, kind: 'schedule', scheduledFor: 1 } }),
          occurredAt: 1, evidence: { scheduledFor: 1 },
        }) },
        keyCensus: WorkflowRunRecipientCensusResponseV1Schema.parse((await h.storage.execute({ operation: 'get', runId }) as { keyCensus: unknown }).keyCensus),
      });
      await trigStorage.execute({
        operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: '{}',
        rootInvocation: { id: 'root', contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
          ...h.mode, binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: 'root', sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
          progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root', invocationPath: { blockId: '$root', scope: [] }, attempt: '0', logicalInvocationRecordId: 'root' },
        })) },
      });
      await trigStorage.execute({
        operation: 'invocations.admit', runId, parentAttempt: 0, expectedRevision: 1, checkpointEnvelope: '{}',
        invocations: [
          { id: 'env-read-row', sequence: '1', parentRecordId: 'root', memberOrdinal: '0', lifecycle: 'completed', contentEnvelope: envReadEnvelope },
          { id: 'loop-row', sequence: '2', parentRecordId: 'root', memberOrdinal: '1', contentEnvelope: loopRowEnvelope },
          { id: 'loop-iter-0', sequence: '3', parentRecordId: 'loop-row', memberOrdinal: '0', contentEnvelope: loopIterEnvelope },
          { id: 'nested-child', sequence: '4', parentRecordId: 'loop-iter-0', memberOrdinal: '0', lifecycle: 'admitting', contentEnvelope: childEnvelope },
        ],
      });
      const trigAdmission = await createWorkflowActionAdmissionReader({
        nativeAccountId: accountId, storage: trigStorage, resolveEncryption: async () => h.encryption,
      })({ runId, context: stepContext });
      const trigPolicy = await readWorkflowActionPolicyAdmissionContext({
        admission: trigAdmission!, actionId: deployActionId, input: deployInput, context: stepContext,
      });
      const trigContext = withWorkflowStepAdmissionWitness(
        { ...stepContext, ...trigPolicy!.policy, executionRunWorkflowRunId: runId },
        {
          kind: 'step_witness', runId, actionRequestId: nestedReqId, nativeAccountId: accountId,
          externalAuthorization: authRoot, actionCaller: trigPolicy!.policy.actionCaller,
          admission: trigAdmission!, actionInvocation: trigPolicy!.actionInvocation,
          structure: trigPolicy!.structure, ancestorRowsById: trigPolicy!.ancestorRowsById,
        },
      );
      const trigReader = createWorkflowApprovedOperationReader({
        storage: trigStorage, nativeAccountId: accountId, resolveEncryption: async () => h.encryption,
      });
      const trigCallsBefore = trigStorage.calls.length;
      expect(await trigReader({ runId, actionId: deployActionId, input: deployInput, semanticInput: deployInput, context: trigContext, phase: 'prepare' })).toBeNull();
      // Witness prevented redundant get / invocations.get for the admitted step:
      expect(trigStorage.calls.slice(trigCallsBefore).filter(c => c.operation === 'get' || c.operation === 'invocations.get')).toHaveLength(0);

      // Mismatched witness identity (different actionCaller instance) falls back cleanly to fresh admission read and checks the admitted invocation:
      const mismatchedCallsBefore = trigStorage.calls.length;
      const admittedCaller = trigPolicy?.policy.actionCaller;
      if (!admittedCaller) throw new Error('Expected the admitted step caller');
      expect(await trigReader({
        runId, actionId: deployActionId, input: deployInput, semanticInput: deployInput,
        context: { ...trigContext, actionCaller: { ...admittedCaller } }, phase: 'prepare',
      })).toBeNull();
      expect(trigStorage.calls.slice(mismatchedCallsBefore).some(c => c.operation === 'get')).toBe(true);
    } finally {
      postSpy.mockRestore();
      requestSpy.mockRestore();
      getSpy.mockRestore();
    }
  });
});
