import { DATABASE_FINDING_EVENT_REF, DatabaseFindingEventSourceV1Schema, databaseFindingEventSourceInstanceId,
  type ServiceDatabaseFindingSourceChange } from '../../automations/serviceDatabaseFindingEvidenceV1.js';
import { encodeWebhookSigningSecretV1 } from '../../plugins/webhooks/privateWebhookBrokerV1.js';
import { readSep3415ManagedWebhookSourceV1 } from '../../mcp/protocol2026V1.js';
import type { AutomationKeptStartGrantRequestV1 } from '../../automations/automationApiV3.js';
import type { AutomationTriggerId } from '../../automations/automationTriggerIdentity.js';
import * as z from '../../zodRuntimePolicy.js';
import { automationCreateHeaderMatches, AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1, AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS } from '../../automations/automationApiV3.js';
import { WORKFLOW_TRIGGER_SET_STORAGE_NAME } from '../../workflows/workflowStepLabel.js';
import { isHomeViewCheckReachedEventV1 } from '../../dataViews/homeViewCheckV1.js';
import type {
  AutomationDefinitionCreateRequest,
  AutomationDefinitionDetail,
  AutomationDefinitionListItem,
  AutomationDefinitionReconcileRequest,
  AutomationTriggerReconcileExistingItem,
} from '../../automations/automationApiV3.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import {
  isAvailableE2eeAutomationAccountEncryptionV1,
  sameAvailableAutomationAccountContentIdentityV1,
  type AvailableAutomationAccountEncryptionV1,
  type AdmittedAutomationAccountEncryptionV1,
} from '../../automations/automationAccountCurrentnessV1.js';
import { AutomationStoredContentEnvelopeV1Schema } from '../../automations/automationStoredContentEnvelopeV1.js';
import { AutomationSourceSelectorIdV1Schema } from '../../automations/automationEventJsonBoundsV1.js';
import { isFolderFileArrivedEventRefV1 } from '../../plugins/events/machineServiceObservationV1.js';
import { pluginJsonValuesEqual } from '../../plugins/contributions/jsonSchemaValues.js';
import { arePluginMachineMaterializationRefsEqual } from '../../machines/administration/pluginMachineExecutionOriginV1.js';
import type { PluginMachineMaterializationRefV1 } from '../../plugins/availability/materializationRefV1.js';
import { SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '../../mcp/protocol2026V1.js';
import { AutomationEventTriggerDefinitionStoredPayloadV1Schema } from '../../automations/automationEventV1.js';
import {
  convertLegacyAutomationRecipeToInlineWorkflowV1,
} from '../../automations/automationLegacyWorkflowV1.js';
import { openAutomationTemplateStoredV1, readAutomationTemplateStoredEnvelopeV1,
  type AutomationTemplateRetainedSessionV1 } from '../../automations/automationTemplateStoredV1.js';
import {
  AutomationEncryptedTriggerDefinitionEnvelopeV1Schema,
  AutomationPluginEventDefinitionTriggerInputSchema,
  AutomationTriggerDefinitionSchema,
  AutomationPullRequestTriggerSchema,
  AutomationSessionLifecycleTriggerSchema,
  projectAutomationSessionLifecycleStructuralTrigger,
  automationScheduleTriggerMatchesReplay,
  automationTriggerMatchesReplayState,
  type AutomationTriggerDefinition,
  type AutomationTriggerDefinitionInput,
} from '../../automations/automationTriggerDefinition.js';
import type { AutomationPluginEventTrigger } from '../../automations/automationTriggerProjectionV1.js';
import { automationScheduleFields } from '../../automations/automationSchedule.js';
import { projectAutomationPullRequestTriggerDefinitionV1 } from '../../automations/pullRequestTrigger.js';
import {
  AutomationTriggerDefinitionBindingV1Schema,
  AutomationTriggerDefinitionStoredPayloadV1Schema,
  automationTriggerHasPrivateDefinitionV1,
  openAutomationTriggerDefinitionStoredEnvelopeV1,
  createAutomationPluginEventTriggerDefinitionV1,
  sealAutomationPluginEventTriggerInputV1,
  sealAutomationTriggerDefinitionStoredEnvelopeV1,
  type AutomationTriggerDefinitionBindingV1,
} from '../../automations/automationTriggerDefinitionStoredContent.js';
import {
  AutomationStoredWorkflowDefinitionRecipeV2Schema,
  AutomationStoredWorkflowDefinitionV2Schema,
  AutomationStoredWorkflowDefinitionV2ReadSchema,
  openAutomationStoredWorkflowDefinitionV2,
  type AutomationDefinitionDisplayV1,
  type AutomationStoredWorkflowDefinitionV2,
  type AutomationStoredWorkflowDefinitionRecipeV2,
} from '../../automations/automationWorkflowRecipeV2.js';
import {
  AutomationStoredActionDefinitionRecipeV1Schema,
  openAutomationStoredActionDefinitionTemplateV1,
  sealAutomationStoredActionDefinitionTemplateV1,
  type AutomationStoredActionDefinitionRecipeV1,
} from '../../automations/automationRunExecutionRecipeV1.js';
import {
  type AutomationDefinitionDisplayRowV1,
  hasPrivateAutomationDefinitionDisplayCarrierV1,
  materializeAutomationDefinitionDisplaysV1,
  readAutomationDefinitionDisplayV1,
} from '../../automations/automationDefinitionDisplayReaderV1.js';
import { createRecoverySelectedResealHistoryReader, type RecoverySelectedResealHistory } from '../../auth/recoveryHistoryV1.js';
import { sealAccountScopedBlobCiphertext } from '../../crypto/accountScopedCipher.js';
import type { WorkflowDefinitionV1 } from '../../workflows/workflowV1.js';
import { readTriggerTargetV1 } from '../../workflows/triggers/triggerTargetV1.js';
import { readWorkflowTriggerSourceWatcherConflictV1 } from '../../workflows/triggers/workflowTriggerActionsV1.js';
import { readSavedCheckPresenceV1 } from '../../deployments/savedCheckPresenceV1.js';
import {
  createWorkflowTriggerActions,
  readManagedMachineTriggerAction,
  readSavedHealthCheckSourceSnapshotV1,
  readSavedEnvironmentHealthCheckDefinitionsV1,
  readTriggerWorkflowCopy,
  type WorkflowTriggerActionsDependencies,
  type WorkflowTriggerAutomationOperations,
  type WorkflowTriggerActions,
} from './workflowTriggerActions.js';
import type { WorkflowAccountRunActionDeps } from './workflowRunActions.js';
import { isConfirmedActionWriteRefusal, readActionFailureEnvelope } from './actionFailureEnvelope.js';
import { DeploymentEnvironmentGetResultV1Schema } from '../../deployments/deploymentActionsV1.js';
import { createActionExecuteFailureError } from '../actionExecutionResult.js';
import type { ActionExecutorContext, ActionExecutorDeps } from './types.js';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '../../deployments/healthCheckV1.js';
import {
  createSavedHealthTransitionSourceInstanceIdV1,
  HealthCheckSourceConfigV1Schema,
  isHomeMonitorEventSourceV1,
  isMachineHealthCheckEventSourceV1,
  SavedHealthTransitionSourceV1Schema,
} from '../../deployments/healthCheckSourceV1.js';
import { canonicalizeAutomationSessionLifecycleStructuralConfiguration, projectAutomationSessionLifecycleStructuralConfiguration } from '../../automations/automationSessionLifecycle.js';
import { AutomationActionTriggerSchema, AutomationActionTriggerDefinitionEnvelopeV1Schema, projectAutomationActionTriggerStructuralV1, type AutomationActionTrigger, type OpenedActionTriggerV1 } from '../../automations/automationActionTriggerV1.js';
import { unavailableActionAutomationMatchingV1, type ActionAutomationPrivateMatchingV1, type ActionAutomationSelectionV1 } from './actionAutomationAdmission.js';
import { actionAutomationTriggerKeyV1 } from '../../approvals/approvalAutomaticChecks.js';
import { readActionErrorCodeV1 } from '../actionErrorClassV1.js';
import { actionInputValidationFailure } from './actionInputValidation.js';
import type { AutomationStoredContentEnvelopeV1 } from '../../automations/automationStoredContentEnvelopeV1.js';
import { isRepositoryWorkflowBindingV1, parseWorkflowDefinitionRefV1, WORKFLOW_REPOSITORY_SIGN_IN_REQUIRED_V1 } from '../../workflows/workflowDefinitionRefV1.js';
import { readHeldScheduleWorkflowPlacementRefusalV1 } from '../../workflows/materializeWorkflowAcceptedSnapshotV1.js';
import { listStepsFailingWithoutAccountKeysV1, readWorkflowSessionContentPlacementRefusalV1 } from '../../workflows/workflowSessionContentPlacementV1.js';
import { readRunProviderRefusalV1 } from '../../workflows/workflowRunProvidersV1.js';
import { readArmedWorkflowFixedReadAccountsV1 } from '../../workflows/workflowRunLaunchProfilesV1.js';
import { CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED, CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE } from '../../connect/pluginConnectedAccountAuthenticationV2.js';
import { sameQualifiedConnectedAccountRef } from '../../connect/qualifiedConnectedAccountPersistence.js';
import { mayRenewArmedWorkflowV1, type ArmedWorkflowVersionsV1 } from '../../workflows/armedWorkflowCopyV1.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import type { KeptWorkflowSessionV1, KeptWorkflowStartV1, ReadKeptWorkflowSignInsV1 } from '../../automations/automationArmedWorkflowMaterialV1.js';
import { digestScopedSessionKey } from '../../crypto/scopedSessionKeyDigestV1.js';
import { deriveWorkflowDestinationsV1 } from '../../workflows/workflowDestinationsV1.js';

function unavailable(code = 'content_unavailable', details?: unknown): never {
  throw Object.assign(new Error(code), { code, ...(details === undefined ? {} : { details }) });
}

type ReadRetainedAccountHistory = (current: AvailableAutomationAccountEncryptionV1) => Promise<RecoverySelectedResealHistory | null>;

async function withRetainedAccountHistory<T>(execute: (readHistory: ReadRetainedAccountHistory) => Promise<T>): Promise<T> {
  let authority: AvailableAutomationAccountEncryptionV1 | undefined;
  const history = createRecoverySelectedResealHistoryReader(async () => await authority?.readPredecessorHistory?.() ?? null);
  try {
    return await execute(current => {
      if (!current.readPredecessorHistory) return Promise.resolve(null);
      if (authority) assertSameAccountEncryption(authority, current);
      authority ??= current;
      return history.read();
    });
  } finally {
    history.dispose();
  }
}

async function openRetainedAccountDefinition<T>(readHistory: ReadRetainedAccountHistory,
  current: AvailableAutomationAccountEncryptionV1, open: (history?: RecoverySelectedResealHistory) => T): Promise<T> {
  try {
    return open();
  } catch (error) {
    if (readActionErrorCodeV1(error) !== 'content_unavailable') throw error;
    const history = await readHistory(current);
    if (!history) throw error;
    return open(history);
  }
}

function bindSavedHealthTransitionHome<T extends AutomationTriggerDefinition>(trigger: T): T {
  if (trigger.kind !== 'pluginEvent' || !('sourceInstanceId' in trigger) || !trigger.subject
    || !isMachineHealthCheckEventSourceV1(trigger)) return trigger;
  const selected = SavedHealthTransitionSourceV1Schema.safeParse(trigger.sourceConfig);
  if (!selected.success || selected.data.serverId === trigger.subject.serverId) return trigger;
  // The watcher reads this Account's saved transitions. Its emitted subject must use the Link's portable Home.
  const sourceConfig = { ...selected.data, serverId: trigger.subject.serverId };
  return {
    ...trigger,
    sourceConfig,
    sourceInstanceId: createSavedHealthTransitionSourceInstanceIdV1(trigger.eventRef.localId, sourceConfig),
  };
}

export type WorkflowWebhookPermissionChange = Readonly<{
  previous: Pick<AutomationDefinitionListItem, 'id' | 'enabled' | 'triggers'>
    & Partial<Pick<AutomationDefinitionDetail, 'executionRecipe'>> | null;
  next: AutomationDefinitionDetail | null;
  webhookEndpointId?: string;
  caller?: Parameters<WorkflowTriggerAutomationOperations['create']>[3];
  onWithdrawalFailure?: (cause: unknown) => void;
  onManagedSep3415Webhook?: (result: NonNullable<AutomationDefinitionDetail['managedSep3415Webhooks']>[number]) => void;
  openWorkflow?: (row: AutomationDefinitionDetail) => Promise<AutomationStoredWorkflowDefinitionV2 | undefined>;
  openEvent: (row: AutomationDefinitionDetail, triggerId: string) =>
    Promise<ReturnType<typeof readAccountStoredPluginEventTriggerV1>['definition']>;
}>;

type AccountWorkflowTriggerActions = WorkflowTriggerActions & Readonly<{
  reconcileWebhookEndpointPermissions: (webhookEndpointId: string, signal?: AbortSignal) => Promise<void>;
}>;

export type WorkflowTriggerAccountHostParams = Readonly<{
  refreshServiceDatabaseFinding?: (sources: readonly ServiceDatabaseFindingSourceChange[], signal?: AbortSignal) => Promise<boolean>;
  usesPrivateWebhookVerifier?: () => boolean | Promise<boolean>;
  reconcileWebhookPermissions?: (change: WorkflowWebhookPermissionChange, signal?: AbortSignal) => Promise<void>;
  workflowRequesterCustody?: WorkflowAccountRunActionDeps['workflowRequesterCustody'];
  /** The host's Account Automation HTTP transport; the host adds no trigger semantics. */
  automations: WorkflowTriggerAutomationOperations;
  /** Current validated Account encryption; throws typed when unavailable or stale. */
  resolveEncryption: () => Promise<AdmittedAutomationAccountEncryptionV1>;
  /** Read opening may borrow the authenticated Account observation before final disclosure. */
  resolveReadEncryption?: () => Promise<AvailableAutomationAccountEncryptionV1>;
  /** Authenticated Session-mode/key custody, separate from ordinary plain Account material. */
  resolveRetainedSession?: (sessionId: string) => Promise<AutomationTemplateRetainedSessionV1 | null>;
  randomBytes: (length: number) => Uint8Array;
  newId: () => string;
  /** The identity a caller gave the trigger it adds, so adding it again after a lost answer finds the saved one. */
  newTriggerId?: AutomationTriggerId;
  deploymentAction?: ActionExecutorDeps['deploymentAction'];
  /** Set on a computer that can't open this Account's rules: those its sealed start brought along. */
  carriedActionTriggers?: readonly OpenedActionTriggerV1[];
}> & Pick<WorkflowTriggerActionsDependencies, 'readHostedPushWebhookVerifier' | 'prepareHostedCheckPress' | 'runBrokerRentalNow' | 'prepareArm' | 'registerPrivateProvisionArm' | 'withdrawPrivateProvisionArm' | 'automaticRenewal' | 'readActionsSettings' | 'readApprovalProfileVersions' | 'readProviderConnections' | 'readRequesterRoles' | 'preparePrivateGscSchedule' | 'withdrawPrivateGscSchedule' | 'nativeAccount' | 'sessionList' | 'sessionRead' | 'resolveAgentStartContext' | 'resolveWorkflow' | 'resolveWorkflows' | 'readWorkflowChildBodyVersions' | 'resolveWorkflowContent' | 'resolveWorkflowTeamIds' | 'resolveSession' | 'resolveRunTrigger' | 'resolveRunSource' | 'resolveManagedMachine' | 'readPresetOwner' | 'resolveMaterializer' | 'pullRequests' | 'listContributedActionDefinitions'>;

type RequesterScopeTrigger = Readonly<{
  id: string;
  enabled: boolean;
  definition: AutomationTriggerDefinitionInput | AutomationDefinitionListItem['triggers'][number];
}>;

type ReadKeptWorkflow = NonNullable<Parameters<NonNullable<WorkflowAccountRunActionDeps['workflowRequesterCustody']>['retain']>[1]>['readKeptWorkflow'];

type WorkflowRequesterScopeTarget = Readonly<{
  scopeId: string;
  machineId: string;
  automationId: string;
  machineInstallationId?: string;
}>;

/** A deployment health observer uses its saved watcher, while Workflows use their execution assignments. */
export function projectWorkflowRequesterScopeTargets(row: Pick<AutomationDefinitionListItem, 'id' | 'enabled' | 'observationOnly'> & Readonly<{
  assignments?: readonly Readonly<{ machineId: string; enabled?: boolean }>[];
  triggers: readonly RequesterScopeTrigger[];
}>): WorkflowRequesterScopeTarget[] {
  if (!row.enabled) return [];
  const enabled = row.triggers.filter(trigger => trigger.enabled);
  if (!row.observationOnly?.deploymentEnvironment) return (row.assignments ?? []).filter(assignment => assignment.enabled !== false)
    .flatMap(assignment => enabled.map(trigger => ({ scopeId: trigger.id, machineId: assignment.machineId, automationId: row.id })));
  return enabled.flatMap(({ id, definition }) => {
    if (definition.kind !== 'pluginEvent' || !isMachineHealthCheckEventSourceV1(definition)) return [];
    if ('observationTransport' in definition) {
      const transport = definition.observationTransport;
      return transport.kind === 'checkpointedPull' && 'watcherMaterializationRef' in transport
        ? [{ scopeId: id, machineId: transport.watcherMaterializationRef.machineId, automationId: row.id }] : [];
    }
    const watcher = definition.observation.kind === 'checkpointedPull' ? definition.observation.watcher : null;
    return watcher ? [{ scopeId: id, machineId: watcher.machineId, machineInstallationId: watcher.machineInstallationId,
      automationId: row.id }] : [];
  });
}

type FixedEnvironment = Readonly<{ serverId: string; environmentId: string }>;
type EnvironmentOwner = NonNullable<NonNullable<AutomationStoredWorkflowDefinitionV2['deploymentPreview']>['owner']>;

async function captureFixedEnvironmentOwners(params: WorkflowCodecParams, context: AutomationStoredWorkflowDefinitionV2,
  references: readonly FixedEnvironment[], caller?: ActionExecutorContext,
  openedPreview?: { reference: FixedEnvironment; owner: EnvironmentOwner }) {
  const { deploymentAction } = params;
  const unique = new Map(references.map(reference => [JSON.stringify(reference), reference]));
  const owners = (await Promise.all([...unique.values()].map(async reference => {
    const { serverId, environmentId } = reference;
    if (openedPreview?.reference.serverId === serverId && openedPreview.reference.environmentId === environmentId) {
      return [environmentId, openedPreview.owner] as const;
    }
    if (caller && deploymentAction) {
      const loaded = await deploymentAction('deployments.environments.get', reference, caller);
      const result = DeploymentEnvironmentGetResultV1Schema.safeParse(loaded);
      if (result.success && result.data.ok) {
        const { environment } = result.data;
        if (environment.id === environmentId) {
          return [environmentId, environment.owner] as const;
        }
      }
    }
    const previous = context.fixedEnvironmentOwners;
    return previous && Object.hasOwn(previous, environmentId) ? [environmentId, previous[environmentId]] as const : undefined;
  }))).filter(entry => entry !== undefined);
  if (owners.length) context.fixedEnvironmentOwners = Object.fromEntries(owners);
  else delete context.fixedEnvironmentOwners;
}

type WorkflowCodecParams = Pick<WorkflowTriggerAccountHostParams, 'resolveEncryption' | 'randomBytes' | 'deploymentAction'>;

function openWorkflowEnvelope(raw: unknown, current: AvailableAutomationAccountEncryptionV1,
  predecessorHistory?: RecoverySelectedResealHistory): AutomationStoredWorkflowDefinitionV2 {
  const opened = openAutomationStoredWorkflowDefinitionV2({ workflow: raw, encryption: current, predecessorHistory });
  if (opened.kind !== 'available') unavailable();
  return opened.definition;
}

function sealWorkflowEnvelope(
  payload: AutomationStoredWorkflowDefinitionV2,
  current: AdmittedAutomationAccountEncryptionV1,
  randomBytes: WorkflowCodecParams['randomBytes'],
) {
  return isAvailableE2eeAutomationAccountEncryptionV1(current)
    ? { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ writePolicy: current.writePolicy, kind: 'automation_template_payload',
      material: current.material.material, payload, randomBytes }) }
    : { t: 'plain' as const, v: payload };
}

/** The Account authoring hosts share this seal and relationship derivation. */
async function sealWorkflowContextWithMeta(params: WorkflowCodecParams, input: Readonly<{
  templateVersion: number; context: AutomationStoredWorkflowDefinitionV2;
  caller?: ActionExecutorContext;
  deploymentEnvironment?: AutomationStoredWorkflowDefinitionRecipeV2['deploymentEnvironment'];
  placement?: AutomationStoredWorkflowDefinitionRecipeV2['placement'];
  fixedEnvironments?: readonly FixedEnvironment[];
}>) {
  const payload = AutomationStoredWorkflowDefinitionV2Schema.parse(input.context);
  const preview = payload.deploymentPreview && { serverId: payload.deploymentPreview.serverId, environmentId: payload.deploymentPreview.environmentId };
  let deploymentEnvironment = input.deploymentEnvironment;
  let openedPreview: { reference: FixedEnvironment; owner: EnvironmentOwner } | undefined;
  const attached = preview !== undefined && deploymentEnvironment?.serverId === preview.serverId
    && deploymentEnvironment.environmentId === preview.environmentId && deploymentEnvironment.previewRole === 'preview_admission';
  if (preview && (!attached || (!payload.deploymentPreview?.owner && input.caller && params.deploymentAction))) {
    if (!input.caller || !params.deploymentAction) unavailable('target_unavailable');
    const loaded = await params.deploymentAction('deployments.environments.get', preview, input.caller);
    const failure = readActionFailureEnvelope(loaded);
    if (failure) throw createActionExecuteFailureError(failure);
    const current = DeploymentEnvironmentGetResultV1Schema.safeParse(loaded);
    if (!current.success) unavailable('invalid_action_output');
    if (!current.data.ok) unavailable(current.data.error, current.data);
    const { environment } = current.data;
    if (environment.id !== preview.environmentId || environment.serverId !== preview.serverId) unavailable('invalid_action_output');
    if (!attached) deploymentEnvironment = { ...preview, projectSourceId: environment.projectSourceId, previewRole: 'preview_admission' };
    payload.deploymentPreview = { ...preview, owner: environment.owner };
    openedPreview = { reference: preview, owner: environment.owner };
  }
  const current = await params.resolveEncryption();
  const encrypted = isAvailableE2eeAutomationAccountEncryptionV1(current);
  if (!encrypted) {
    delete payload.fixedEnvironmentOwners;
  } else if (input.fixedEnvironments !== undefined) {
    await captureFixedEnvironmentOwners(params, payload, input.fixedEnvironments, input.caller, openedPreview);
  }
  const workflow = sealWorkflowEnvelope(payload, current, params.randomBytes);
  const managed = payload.inlineDefinition && readManagedMachineTriggerAction({ kind: 'inline', definition: payload.inlineDefinition });
  const placement = payload.workspace?.sessionPlacement;
  const recipe = AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({ v: 2, templateVersion: input.templateVersion,
    workflow, triggerEvidence: null, visibleTeamId: payload.visibleTeamId ?? null,
    ...(payload.workspace === undefined ? { placement: input.placement ?? 'action_invocation' } : {}),
    ...(placement?.kind === 'preset' ? { presetTarget: { homeId: placement.homeId, presetId: placement.presetId } } : {}),
    ...(placement?.kind === 'pool' ? { poolTarget: { homeId: placement.homeId, poolId: placement.poolId } } : {}),
    ...(payload.selectedSessionId ? { selectedSessionId: payload.selectedSessionId } : {}),
    ...(payload.reportOnly ? { reportOnly: true as const } : {}),
    ...(payload.privateProvisionArm ? { privateProvisionArm: true as const } : {}),
    ...(deploymentEnvironment ? { deploymentEnvironment } : {}),
    managedTarget: managed ? { homeId: managed.input.homeId, managedId: managed.input.managedId } : null });
  return { recipe, context: payload, current };
}

async function sealWorkflowContext(params: WorkflowCodecParams, input: Readonly<{
  templateVersion: number; context: AutomationStoredWorkflowDefinitionV2;
  caller?: ActionExecutorContext;
  deploymentEnvironment?: AutomationStoredWorkflowDefinitionRecipeV2['deploymentEnvironment'];
  placement?: AutomationStoredWorkflowDefinitionRecipeV2['placement'];
}>) {
  return (await sealWorkflowContextWithMeta(params, input)).recipe;
}

const eventBinding = (automationId: string, triggerId: string, triggerRevision: number,
    eventRef: Extract<AutomationTriggerDefinitionBindingV1, { triggerKind: 'pluginEvent' }>['eventRef'], sourceSelectorId: string) => {
    const binding = AutomationTriggerDefinitionBindingV1Schema.parse({ v: 1, automationId, triggerId, triggerRevision,
      triggerKind: 'pluginEvent', eventRef, sourceSelectorId });
    if (binding.triggerKind !== 'pluginEvent') unavailable();
    return binding;
  };

type EventDefinitionSaveAccess = 'appSaveAndEnrollment' | 'saveWithoutSigner' | 'disableAndReseal';

function openBoundAccountTrigger(binding: AutomationTriggerDefinitionBindingV1, envelope: unknown,
  current: AvailableAutomationAccountEncryptionV1, predecessorHistory?: RecoverySelectedResealHistory,
  sep3415WebhookSigningSecretFor?: EventDefinitionSaveAccess) {
  const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({ binding, envelope, sep3415WebhookSigningSecretFor,
    ...(isAvailableE2eeAutomationAccountEncryptionV1(current)
      ? { mode: 'e2ee' as const, material: current.material.material, predecessorHistory } : { mode: 'plain' as const }) });
  if (opened.kind !== 'available') unavailable();
  if (opened.requiresSep3415WebhookSigner) {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'broker_signer_unavailable', error: 'broker_signer_unavailable' });
  }
  return opened.definition;
}

const openEvent = (binding: AutomationTriggerDefinitionBindingV1, envelope: unknown, current: AvailableAutomationAccountEncryptionV1,
  storedRead = false, predecessorHistory?: RecoverySelectedResealHistory, saveAccess?: EventDefinitionSaveAccess) => {
    const definition = openBoundAccountTrigger(binding, envelope, current, predecessorHistory, saveAccess);
    if (!storedRead) return AutomationEventTriggerDefinitionStoredPayloadV1Schema.parse(definition);
    const parsed = createStoredReadSchema(AutomationEventTriggerDefinitionStoredPayloadV1Schema).safeParse(definition);
    if (!parsed.success) unavailable();
    return parsed.data;
  };
const openStoredEvent = (row: AutomationDefinitionDetail, triggerId: string,
  current: AvailableAutomationAccountEncryptionV1, predecessorHistory?: RecoverySelectedResealHistory,
  saveAccess?: EventDefinitionSaveAccess) => {
    const trigger = row.triggers.find((item) => item.id === triggerId);
    if (!trigger || trigger.kind !== 'pluginEvent') unavailable();
    let envelope: unknown;
    try { envelope = JSON.parse(trigger.triggerDefinitionEnvelope); } catch { unavailable(); }
    const binding = eventBinding(row.id, trigger.id, trigger.revision, trigger.eventRef, trigger.sourceSelectorId);
    return { trigger, binding, definition: openEvent(binding, envelope, current, true, predecessorHistory, saveAccess) };
  };
export const readAccountStoredPluginEventTriggerV1 = (row: AutomationDefinitionDetail, triggerId: string,
  current: AvailableAutomationAccountEncryptionV1, predecessorHistory?: RecoverySelectedResealHistory) =>
    openStoredEvent(row, triggerId, current, predecessorHistory);

function assertStoredActionDefinitionMatches(definition: AutomationActionTrigger,
  trigger: Pick<ReturnType<typeof projectAutomationActionTriggerStructuralV1>,
    'phase' | 'actionIds' | 'subjectKey' | 'subjectKind' | 'mode' | 'onFailure'>) {
  const projected = projectAutomationActionTriggerStructuralV1(definition);
  if (projected.phase !== trigger.phase || !pluginJsonValuesEqual(projected.actionIds, trigger.actionIds)
    || projected.subjectKey !== trigger.subjectKey || projected.subjectKind !== trigger.subjectKind
    || projected.mode !== trigger.mode || projected.onFailure !== trigger.onFailure) unavailable();
}

export const readAccountStoredActionTriggerV1 = (row: Pick<AutomationDefinitionDetail, 'id' | 'triggers'>, triggerId: string,
  current: AvailableAutomationAccountEncryptionV1, predecessorHistory?: RecoverySelectedResealHistory) => {
    const trigger = row.triggers.find(item => item.id === triggerId);
    if (!trigger || trigger.kind !== 'action' || 'consentFor' in trigger) unavailable();
    const binding = AutomationTriggerDefinitionBindingV1Schema.parse({ v: 1, automationId: row.id,
      triggerId, triggerRevision: trigger.revision, triggerKind: 'action' });
    let envelope: unknown;
    try { envelope = JSON.parse(trigger.triggerDefinitionEnvelope); } catch { unavailable(); }
    const definition = openAccountActionDefinition(binding, envelope, current, predecessorHistory);
    assertStoredActionDefinitionMatches(definition, trigger);
    return { trigger, binding, definition };
  };

function openAccountActionDefinition(binding: AutomationTriggerDefinitionBindingV1, envelope: unknown,
  current: AvailableAutomationAccountEncryptionV1, predecessorHistory?: RecoverySelectedResealHistory): AutomationActionTrigger {
  return AutomationActionTriggerSchema.parse(openBoundAccountTrigger(binding, envelope, current, predecessorHistory));
}

/**
 * Every Account host (CLI/daemon and the UI front door) composes the one trigger owner through
 * this adapter: private Automation context uses Account material; saved-Workflow Action
 * definitions borrow that Artifact's associated-content codec. Hosts supply transport and crypto.
 */
function createAccountWorkflowTriggerActionOwner(
  params: WorkflowTriggerAccountHostParams,
  readHistory: ReadRetainedAccountHistory,
  onDatabaseFindingChanged?: (openSources: () => Promise<readonly ServiceDatabaseFindingSourceChange[]>,
    warnOnFailure: boolean, signal?: AbortSignal) => void,
) {
  const resolveReadEncryption = params.resolveReadEncryption ?? params.resolveEncryption;
  const openRetained = <T>(current: AvailableAutomationAccountEncryptionV1,
    open: (history?: RecoverySelectedResealHistory) => T) => openRetainedAccountDefinition(readHistory, current, open);
  const storedEvent = (row: AutomationDefinitionDetail, triggerId: string, current: AvailableAutomationAccountEncryptionV1) =>
    openRetained(current, history => openStoredEvent(row, triggerId, current, history));
  const isDatabaseFindingTrigger = (trigger: AutomationDefinitionListItem['triggers'][number]) =>
    trigger.kind === 'pluginEvent' && trigger.eventRef.pluginId === DATABASE_FINDING_EVENT_REF.pluginId
      && trigger.eventRef.localId === DATABASE_FINDING_EVENT_REF.localId;
  const recordServiceDatabaseFindingChanges = (previous: AutomationDefinitionDetail | null,
    next: AutomationDefinitionDetail | null, signal?: AbortSignal) => {
    if (!onDatabaseFindingChanged) return;
    const changed = (row: AutomationDefinitionDetail | null, counterpart: AutomationDefinitionDetail | null) =>
      row?.triggers.flatMap(trigger => isDatabaseFindingTrigger(trigger)
        && !(counterpart?.enabled === row.enabled && counterpart.triggers.some(other =>
          other.id === trigger.id && other.revision === trigger.revision && other.enabled === trigger.enabled))
        ? [{ row, id: trigger.id, enabled: row.enabled && trigger.enabled }] : []) ?? [];
    const affected = [
      ...changed(previous, next).map(change => ({ ...change, warnOnFailure: false })),
      ...changed(next, previous).map(change => ({ ...change, warnOnFailure: change.enabled })),
    ];
    if (!affected.length) return;
    onDatabaseFindingChanged(async () => {
      const current = await resolveReadEncryption();
      if (!isAvailableE2eeAutomationAccountEncryptionV1(current)) return [];
      const sources = new Map<string, ServiceDatabaseFindingSourceChange>();
      for (const { row, id, warnOnFailure } of affected) {
        const { definition } = await storedEvent(row, id, current);
        const source = DatabaseFindingEventSourceV1Schema.parse(definition.sourceConfig);
        const identity = databaseFindingEventSourceInstanceId(source);
        const previous = sources.get(identity);
        sources.set(identity, { source, warnOnFailure: warnOnFailure || previous?.warnOnFailure === true });
      }
      return [...sources.values()];
    }, affected.some(change => change.warnOnFailure), signal);
  };
  const storedEventForSave = async (row: AutomationDefinitionDetail, triggerId: string,
    current: AvailableAutomationAccountEncryptionV1, disabling = false) => {
    if (!isAvailableE2eeAutomationAccountEncryptionV1(current) || !row.triggers.some(trigger =>
      trigger.id === triggerId && trigger.kind === 'pluginEvent' && trigger.eventRef.pluginId === SEP3415_MCP_EVENTS_PLUGIN_ID_V1)) {
      return storedEvent(row, triggerId, current);
    }
    const mayEnroll = !disabling && await params.usesPrivateWebhookVerifier?.();
    const access = disabling ? 'disableAndReseal' : mayEnroll ? 'appSaveAndEnrollment' : 'saveWithoutSigner';
    return openRetained(current, history => openStoredEvent(row, triggerId, current, history, access));
  };
  const reconcileWebhookPermissions = (previous: WorkflowWebhookPermissionChange['previous'], next: AutomationDefinitionDetail | null,
    signal?: AbortSignal, webhookEndpointId?: string, caller?: WorkflowWebhookPermissionChange['caller'],
    onWithdrawalFailure?: WorkflowWebhookPermissionChange['onWithdrawalFailure'],
    onManagedSep3415Webhook?: WorkflowWebhookPermissionChange['onManagedSep3415Webhook']) =>
    params.reconcileWebhookPermissions?.({
      previous, next, webhookEndpointId, caller, onWithdrawalFailure, onManagedSep3415Webhook,
      openEvent: async (row, triggerId) => (await storedEventForSave(row, triggerId, await resolveReadEncryption())).definition,
      openWorkflow: async row => row.executionRecipe?.v === 2
        ? (await openWorkflowDefinition(row.executionRecipe)).context : undefined,
    }, signal);
  const finishWebhookSave = async (previous: WorkflowWebhookPermissionChange['previous'],
    committed: Awaited<ReturnType<WorkflowTriggerAutomationOperations['reconcile']>>,
    signal?: AbortSignal, caller?: WorkflowWebhookPermissionChange['caller']) => {
    const managedSep3415Webhooks = [...committed.managedSep3415Webhooks ?? []];
    let webhookPermissionWithdrawalFailure: { cause: unknown } | undefined;
    await reconcileWebhookPermissions(previous, committed, signal, undefined, caller, cause => {
      webhookPermissionWithdrawalFailure ??= { cause };
    }, result => managedSep3415Webhooks.push(result));
    return { ...await materializePrivateDetail(committed), brokerPermissionWithdrawal: committed.brokerPermissionWithdrawal,
      webhookPermissionWithdrawalFailure, ...(managedSep3415Webhooks.length ? { managedSep3415Webhooks } : {}) };
  };
  const storedAccountAction = (row: AutomationDefinitionDetail, triggerId: string, current: AvailableAutomationAccountEncryptionV1) =>
    openRetained(current, history => readAccountStoredActionTriggerV1(row, triggerId, current, history));
  const workflowContent = async (workflowId: string) => {
    if (!params.resolveWorkflowContent) unavailable();
    return params.resolveWorkflowContent(workflowId);
  };
  const openWorkflowAction = async (workflowId: string, binding: AutomationTriggerDefinitionBindingV1,
    content: AutomationStoredContentEnvelopeV1) => {
    const codec = await workflowContent(workflowId);
    const payload = await codec.openAssociatedContent(content);
    const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding,
      envelope: { t: 'plain', v: payload } });
    if (opened.kind !== 'available') unavailable();
    return AutomationActionTriggerSchema.parse(opened.definition);
  };
  const openOwnActionTrigger: NonNullable<WorkflowTriggerActionsDependencies['openOwnActionTrigger']> = async reference => {
    const envelope = reference.ownDefinitionEnvelope;
    if (!envelope) unavailable();
    const binding = AutomationTriggerDefinitionBindingV1Schema.parse({ v: 1, automationId: reference.automationId,
      triggerId: reference.triggerId, triggerRevision: reference.triggerRevision, triggerKind: 'action' });
    const current = await resolveReadEncryption();
    const definition = envelope.t === 'workflow' ? await openWorkflowAction(reference.workflowId, binding, envelope.content)
      : await openRetained(current, history => openAccountActionDefinition(binding, envelope, current, history));
    assertStoredActionDefinitionMatches(definition, reference);
    return definition;
  };
  const storedAction = async (row: AutomationDefinitionDetail, triggerId: string,
    current: AvailableAutomationAccountEncryptionV1) => {
    const trigger = row.triggers.find(item => item.id === triggerId);
    if (!trigger || trigger.kind !== 'action' || 'consentFor' in trigger) unavailable();
    const envelope = AutomationActionTriggerDefinitionEnvelopeV1Schema.parse(JSON.parse(trigger.triggerDefinitionEnvelope));
    if (envelope.t !== 'workflow') {
      const read = await storedAccountAction(row, triggerId, current);
      return { ...read, envelopeKind: envelope.t };
    }
    if (!row.workflowDefinitionId) unavailable();
    const binding = AutomationTriggerDefinitionBindingV1Schema.parse({ v: 1, automationId: row.id,
      triggerId, triggerRevision: trigger.revision, triggerKind: 'action' });
    const definition = await openWorkflowAction(row.workflowDefinitionId, binding, envelope.content);
    assertStoredActionDefinitionMatches(definition, trigger);
    return { trigger, binding, definition, envelopeKind: envelope.t };
  };
  const sealWorkflowAction = async (workflowId: string, binding: AutomationTriggerDefinitionBindingV1,
    definition: AutomationActionTrigger) => {
    const codec = await workflowContent(workflowId);
    const content = await codec.sealAssociatedContent(AutomationTriggerDefinitionStoredPayloadV1Schema.parse({ v: 1, binding, definition }));
    return AutomationActionTriggerDefinitionEnvelopeV1Schema.parse({ t: 'workflow', revision: codec.revision, content });
  };
  const readStoredLegacy = async (row: AutomationDefinitionDetail) => {
    if (row.templateCiphertext === undefined
      || (row.targetType !== 'newSession' && row.targetType !== 'existingSession')) unavailable('source_unavailable');
    const current = await params.resolveEncryption();
    const stored = readAutomationTemplateStoredEnvelopeV1(row.templateCiphertext);
    const retainedSession = current.witness.mode === 'plain' && row.targetType === 'existingSession' && stored?.legacyExistingSessionId
      ? await params.resolveRetainedSession?.(stored.legacyExistingSessionId) : undefined;
    const templateCiphertext = row.templateCiphertext;
    const openTemplate = (predecessorHistory?: RecoverySelectedResealHistory) => openAutomationTemplateStoredV1({ templateCiphertext,
      ...(retainedSession ? { retainedSession } : {}),
      accountMode: current.witness.mode, predecessorHistory,
      ...(isAvailableE2eeAutomationAccountEncryptionV1(current) ? { material: current.material.material } : {}) });
    let opened: ReturnType<typeof openTemplate>;
    try {
      opened = openTemplate();
      if (!opened.ok && opened.code === 'invalid_template') {
        const history = await (retainedSession?.history?.read() ?? readHistory(current));
        if (history) opened = openTemplate(history);
      }
    } finally {
      retainedSession?.history?.dispose();
    }
    if (!opened.ok) unavailable(opened.code);
    const targetType = row.targetType === 'newSession' ? 'new_session' as const : 'existing_session' as const;
    return { template: opened.template, targetType, machineId: row.assignments.length === 1 ? row.assignments[0]!.machineId : null };
  };
  const legacyContext = (definition: WorkflowDefinitionV1,
    project: { directory: string; workspaceRefId?: string; machineId?: string }) => {
    const { machineId: _machineId, ...workspace } = project;
    const context = AutomationStoredWorkflowDefinitionV2Schema.parse({ workspace,
      executionTarget: { kind: 'session' }, inlineDefinition: definition });
    return { target: { kind: 'inline' as const, definition }, context,
      ...(project.machineId === undefined ? {} : { project: { machineId: project.machineId, ...workspace } }) };
  };
  const openWorkflowDefinition = async (recipe: Pick<AutomationStoredWorkflowDefinitionRecipeV2, 'workflow'>) => {
    const current = await resolveReadEncryption();
    const context = await openRetained(current, history => openWorkflowEnvelope(recipe.workflow, current, history));
    return { current, context };
  };
  const sameEncryption = (before: AvailableAutomationAccountEncryptionV1) => async () => {
    const current = await params.resolveEncryption();
    assertSameAccountEncryption(before, current);
    return current;
  };
  const readRetainedDisplay = (definition: AutomationDefinitionDetail, current: AvailableAutomationAccountEncryptionV1) =>
    openRetained(current, predecessorHistory => {
      const opened = readAutomationDefinitionDisplayV1({ definition, encryption: current, predecessorHistory });
      if (opened.kind !== 'available') unavailable();
      return opened;
    });
  const materializePrivateDisplay = async (
    row: AutomationDefinitionDetail,
    current: AvailableAutomationAccountEncryptionV1,
  ): Promise<AutomationDefinitionDetail> => {
    if (!hasPrivateAutomationDefinitionDisplayCarrierV1(row)) return row;
    const opened = await readRetainedDisplay(row, current);
    return { ...row, name: opened.display.name, description: opened.display.description };
  };
  const materializePrivateDetail = async (row: AutomationDefinitionDetail, allowUnavailableDisplay = false):
    Promise<AutomationDefinitionDisplayRowV1<AutomationDefinitionDetail>> => {
    if (!hasPrivateAutomationDefinitionDisplayCarrierV1(row)) return row;
    const current = allowUnavailableDisplay ? undefined : await resolveReadEncryption();
    try {
      return await materializePrivateDisplay(row, current ?? await resolveReadEncryption());
    } catch (error) {
      if (readActionErrorCodeV1(error) !== 'content_unavailable') throw error;
      // The Broker's turn-off flow handles this row and its withdrawal receipt.
      if (row.executionRecipe?.v === 2 && row.executionRecipe.privateProvisionArm) return row;
      if (allowUnavailableDisplay) return { ...row, displayUnavailable: 'contentInvalid' };
      throw error;
    }
  };
  const sealPrivateDisplay = async (recipe: Pick<AutomationStoredWorkflowDefinitionRecipeV2, 'workflow' | 'deploymentEnvironment' | 'placement'>,
    templateVersion: number, display: AutomationDefinitionDisplayV1) => {
    const opened = await openWorkflowDefinition(recipe);
    return sealWorkflowContext({ ...params, resolveEncryption: sameEncryption(opened.current) }, {
      templateVersion, context: { ...opened.context, display }, placement: recipe.placement,
      deploymentEnvironment: recipe.deploymentEnvironment,
    });
  };
  const openActionDefinition = async (recipe: AutomationStoredActionDefinitionRecipeV1) => {
    const current = await resolveReadEncryption();
    const template = await openRetained(current, predecessorHistory => {
      const opened = openAutomationStoredActionDefinitionTemplateV1({ template: recipe.template, encryption: current, predecessorHistory });
      if (opened.kind !== 'available') unavailable();
      return opened.template;
    });
    return { current, template };
  };
  const sealActionPrivateDisplay = async (recipe: AutomationStoredActionDefinitionRecipeV1,
    templateVersion: number, display: AutomationDefinitionDisplayV1) => {
    const opened = await openActionDefinition(recipe);
    const current = await sameEncryption(opened.current)();
    return AutomationStoredActionDefinitionRecipeV1Schema.parse({
      ...recipe,
      templateVersion,
      template: sealAutomationStoredActionDefinitionTemplateV1({
        template: { ...opened.template, display }, encryption: current, randomBytes: params.randomBytes,
      }),
    });
  };
  function bindArmedPresetController<T extends AutomationDefinitionCreateRequest | AutomationDefinitionReconcileRequest>(input: T,
    retained?: AutomationDefinitionDetail): T {
    const grant = input.restrictedArmingGrant;
    if (grant === undefined || grant.issuerMode === 'hosted_escrow' || grant.armingDelegation === undefined) return input;
    const delegation = grant.armingDelegation;
    const recipe = input.executionRecipe ?? retained?.executionRecipe;
    const preset = recipe?.v === 2 ? recipe.presetTarget : undefined;
    if (delegation.delegate.kind !== 'teamController' || recipe?.v !== 2 || !preset
      || preset.homeId !== grant.homeId || preset.presetId !== delegation.presetId) unavailable('automation_rearm_required');
    return { ...input, executionRecipe: { ...recipe, templateVersion: grant.templateVersion,
      presetTarget: { ...preset, controllerMachineId: delegation.delegate.machineId } } };
  }
  const sealedWorkflowRecipes = new WeakMap<AutomationStoredWorkflowDefinitionRecipeV2, Readonly<{
    context: AutomationStoredWorkflowDefinitionV2;
    current: AvailableAutomationAccountEncryptionV1;
  }>>();
  const rejoinSavedWorkflowSchedule = async (
    authored: AutomationDefinitionCreateRequest,
    written: AutomationDefinitionCreateRequest,
    armedWorkflow?: ArmedWorkflowVersionsV1,
  ): Promise<AutomationDefinitionDetail | null> => {
    const recipe = authored.executionRecipe;
    // Save Workflow schedules reuse the definition ID. Independent trigger and observation
    // creates have their own identity and keep their original failure handling.
    if (authored.workflowDefinitionId !== authored.automationId || authored.scopeSessionId !== null
      || recipe?.v !== 2 || written.executionRecipe?.v !== 2
      || authored.triggers.length === 0 || !authored.triggers.every(item => item.trigger.kind === 'schedule')) return null;
    const admitted = sealedWorkflowRecipes.get(recipe);
    if (!admitted) return null;

    const row = await params.automations.get(authored.automationId);
    if (!row || !automationCreateHeaderMatches(row, written) || row.executionRecipe?.v !== 2 || row.arming !== undefined) return null;
    const storedTriggers = new Map(row.triggers.map(trigger => [trigger.id, trigger] as const));
    if (!written.triggers.every(item => {
      const stored = storedTriggers.get(item.triggerId);
      return stored?.kind === 'schedule' && item.trigger.kind === 'schedule'
        && automationTriggerMatchesReplayState(stored, item, 'create')
        && automationScheduleTriggerMatchesReplay(
          automationScheduleFields(stored.schedule), automationScheduleFields(item.trigger.schedule), stored.overlapPolicy, item.trigger.overlapPolicy,
        );
    })) return null;

    // The Home can compare stored public facts but cannot match two randomized encrypted
    // envelopes. Use the context already admitted to seal this request and the existing codec.
    const { workflow, ...storedHeader } = row.executionRecipe;
    const { workflow: _writtenWorkflow, ...writtenHeader } = written.executionRecipe;
    if (!pluginJsonValuesEqual(storedHeader, writtenHeader)) return null;
    const context = await openRetained(admitted.current, history => openWorkflowEnvelope(workflow, admitted.current, history));
    const description = authored.description ?? null;
    if (!pluginJsonValuesEqual(context, { ...admitted.context, ...(armedWorkflow ? { armedWorkflow } : {}), display: { name: authored.name, description } })) return null;
    return { ...row, name: authored.name, description };
  };
  const sealCreatePrivateDisplay = async (input: AutomationDefinitionCreateRequest, armedWorkflow?: ArmedWorkflowVersionsV1): Promise<AutomationDefinitionCreateRequest> => {
    if (input.observationOnly) {
      if (input.observationOnly.brokerDelivery && (await params.resolveEncryption()).witness.mode === 'plain') {
        return { ...input, description: null };
      }
      return { ...input, name: AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1, description: null };
    }
    if (input.executionRecipe?.v === 1 && input.executionRecipe.target.kind === 'contributedAction') {
      return {
        ...input,
        name: AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1,
        description: null,
        executionRecipe: await sealActionPrivateDisplay({ ...input.executionRecipe, target: input.executionRecipe.target }, input.executionRecipe.templateVersion, {
          name: input.name, description: input.description ?? null,
        }),
      };
    }
    if (input.executionRecipe?.v !== 2) return input;
    const display = { name: input.name, description: input.description ?? null };
    const cached = sealedWorkflowRecipes.get(input.executionRecipe);
    if (cached && !armedWorkflow && cached.context.display?.name === display.name && cached.context.display?.description === display.description) {
      return { ...input, name: AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1, description: null };
    }
    return {
      ...input,
      name: AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1,
      description: null,
      executionRecipe: cached
        ? await sealWorkflowContext({ ...params, resolveEncryption: sameEncryption(cached.current) }, {
          templateVersion: input.executionRecipe.templateVersion,
          context: { ...cached.context, display, ...(armedWorkflow ? { armedWorkflow } : {}) },
          placement: input.executionRecipe.placement,
          deploymentEnvironment: input.executionRecipe.deploymentEnvironment,
        })
        : await sealPrivateDisplay(input.executionRecipe, input.executionRecipe.templateVersion, display),
    };
  };
  const sealReconcilePrivateDisplay = async (input: AutomationDefinitionReconcileRequest,
    row: AutomationDefinitionDetail, observationDisplayStored = false, armedWorkflow?: ArmedWorkflowVersionsV1): Promise<AutomationDefinitionReconcileRequest> => {
    if (row.observationOnly) {
      const storage = await params.resolveEncryption();
      if (row.observationOnly.brokerDelivery && storage.witness.mode === 'plain') {
        return { ...input, description: null };
      }
      if (!observationDisplayStored) {
        const opened = await readRetainedDisplay(row, storage);
        if (opened.source === 'legacy') return input;
      }
      return { ...input, name: AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1, description: null };
    }
    const candidate = input.executionRecipe?.v === 1 ? input.executionRecipe
      : row.executionRecipe?.v === 1 && row.executionRecipe.target.kind === 'contributedAction'
        ? row.executionRecipe : null;
    const actionRecipe = candidate?.target.kind === 'contributedAction'
      ? { ...candidate, target: candidate.target } : null;
    if (actionRecipe) {
      const opened = await openActionDefinition(actionRecipe);
      const display = { name: input.name, description: input.description };
      if (input.executionRecipe === undefined && opened.template.display !== undefined
        && opened.template.display.name === display.name && opened.template.display.description === display.description) {
        return { ...input, name: AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1, description: null };
      }
      return {
        ...input,
        name: AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1,
        description: null,
        executionRecipe: await sealActionPrivateDisplay(actionRecipe,
          input.executionRecipe?.v === 1 ? input.executionRecipe.templateVersion : row.templateVersion + 1,
          display),
      };
    }
    const recipe = input.executionRecipe?.v === 2 ? input.executionRecipe
      : row.executionRecipe?.v === 2 ? row.executionRecipe : null;
    if (!recipe) return input;
    // This name was never opened, so the saved one stays as it is.
    const unopenedName = input.executionRecipe === undefined && input.name === AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1;
    if (unopenedName && !armedWorkflow) return input;
    const cached = input.executionRecipe?.v === 2 ? sealedWorkflowRecipes.get(input.executionRecipe) : undefined;
    const opened = cached ?? await openWorkflowDefinition(recipe);
    const sameStart = !armedWorkflow || pluginJsonValuesEqual(opened.context.armedWorkflow ?? null, armedWorkflow);
    if (unopenedName && sameStart) return input;
    const display = unopenedName && opened.context.display ? opened.context.display : { name: input.name, description: input.description };
    if (sameStart && cached && cached.context.display?.name === display.name && cached.context.display?.description === display.description) {
      return { ...input, name: AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1, description: null };
    }
    if (sameStart && input.executionRecipe === undefined && opened.context.display !== undefined
      && opened.context.display.name === display.name && opened.context.display.description === display.description) {
      return { ...input, name: AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1, description: null };
    }
    return {
      ...input,
      name: AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1,
      description: null,
      executionRecipe: await sealWorkflowContext({ ...params, resolveEncryption: sameEncryption(opened.current) }, {
        templateVersion: input.executionRecipe?.v === 2 ? input.executionRecipe.templateVersion : row.templateVersion + 1,
        context: { ...opened.context, display, ...(armedWorkflow ? { armedWorkflow } : {}) }, placement: recipe.placement,
        deploymentEnvironment: recipe.deploymentEnvironment,
      }),
    };
  };
  const pullRequestBinding = (automationId: string, triggerId: string, triggerRevision: number,
    triggerKind: 'prComment' | 'ciFailed') => AutomationTriggerDefinitionBindingV1Schema.parse({
      v: 1, automationId, triggerId, triggerRevision, triggerKind,
    });
  type ConfiguredEvent = Pick<ReturnType<typeof readAccountStoredPluginEventTriggerV1>['definition'], 'sourceInstanceId' | 'sourceConfig'> & Readonly<{
    eventRef: Extract<AutomationTriggerDefinitionBindingV1, { triggerKind: 'pluginEvent' }>['eventRef'];
    watcher: PluginMachineMaterializationRefV1 | null;
  }>;
  const retainedWatcher = (trigger: ReturnType<typeof readAccountStoredPluginEventTriggerV1>['trigger']) =>
    trigger.observation.kind === 'durablePush' ? null : trigger.observation.watcher;
  const requestedEvent = (automationId: string, triggerId: string, revision: number,
    trigger: AutomationTriggerDefinitionInput, current: AvailableAutomationAccountEncryptionV1): ConfiguredEvent | null => {
    if (trigger.kind !== 'pluginEvent' || 'homeViewCheck' in trigger) return null;
    const definition = 'triggerDefinitionEnvelope' in trigger
      ? openEvent(eventBinding(automationId, triggerId, revision, trigger.eventRef, trigger.sourceSelectorId),
          trigger.triggerDefinitionEnvelope, current)
      : trigger;
    return { eventRef: trigger.eventRef, sourceInstanceId: definition.sourceInstanceId, sourceConfig: definition.sourceConfig,
      watcher: trigger.observationTransport.kind === 'durablePush' ? null : trigger.observationTransport.watcherMaterializationRef };
  };
  // Several Event declarations can observe one native configured source.
  // A declaration's localId must not give it a competing source configuration.
  const sameSourcePlugin = (left: ConfiguredEvent['eventRef'], right: ConfiguredEvent['eventRef']) =>
    left.pluginId === right.pluginId;
  const listDefinitionDetails: WorkflowTriggerAutomationOperations['listDetails'] = async input => {
    try {
      return await params.automations.listDetails(input);
    } catch (error) {
      if (error instanceof z.core.$ZodError) unavailable();
      throw error;
    }
  };
  const assertSourceConfigurations = async (automationId: string, candidates: readonly ConfiguredEvent[],
    current: AvailableAutomationAccountEncryptionV1, reuse?: (row: AutomationDefinitionDetail,
      definition: Pick<ConfiguredEvent, 'sourceInstanceId' | 'sourceConfig'>) => boolean) => {
    if (!candidates.length) return;
    // The Home worker retains server-placed monitor state outside the Account Event definition format.
    const matchesRetainedSource = (trigger: Pick<AutomationPluginEventTrigger, 'eventRef' | 'sourceContractVersion'>) =>
      !isHomeMonitorEventSourceV1(trigger) && !isHomeViewCheckReachedEventV1(trigger.eventRef)
      && candidates.some(candidate => sameSourcePlugin(candidate.eventRef, trigger.eventRef));
    const retained: ConfiguredEvent[] = [];
    let reusable: AutomationDefinitionDetail | undefined;
    let cursor: string | undefined;
    do {
      // Source identity/config are private in E2EE Accounts. The existing
      // Account census has no source selector: inspect public Event refs first,
      // and batch-open only matching definitions under the current Account material.
      const page = await params.automations.list({ ...(cursor ? { cursor } : {}) });
      const matchingIds: string[] = [];
      for (const summary of page.automations) {
        if (summary.id === automationId || !summary.triggers.some(trigger => trigger.kind === 'pluginEvent'
          && matchesRetainedSource(trigger))) continue;
        matchingIds.push(summary.id);
      }
      for (let offset = 0; offset < matchingIds.length; offset += AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS) {
        const batch = matchingIds.slice(offset, offset + AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS);
        const batchSet = new Set(batch);
        const detailsPage = await listDefinitionDetails({ automationIds: batch });
        for (const raw of detailsPage.automations) {
          if (!batchSet.has(raw.id)) continue;
          // Current rows intentionally retain only a neutral display marker.
          // Source-consistency reuse must not later write that marker back over
          // the private display when it reconciles the retained definition.
          const row = await materializePrivateDisplay(raw, current);
          for (const trigger of row.triggers) {
            if (trigger.kind !== 'pluginEvent' || !matchesRetainedSource(trigger)) continue;
            const { definition } = await storedEvent(row, trigger.id, current);
            retained.push({ ...definition, eventRef: trigger.eventRef, watcher: retainedWatcher(trigger) });
            if (!reusable && reuse?.(row, definition)) reusable = row;
          }
        }
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    // Automatic Environment enrollment replays retain its admitted baseline.
    // Explicit source edits still pass the shared configuration consistency owner.
    // Folder Add must apply the source and watcher the person reviewed, including on reuse.
    if (reusable && !candidates.some(candidate => isFolderFileArrivedEventRefV1(candidate.eventRef))) return reusable;
    for (const candidate of candidates) {
      for (const existing of retained) {
        if (!sameSourcePlugin(existing.eventRef, candidate.eventRef)
          || existing.sourceInstanceId !== candidate.sourceInstanceId) continue;
        const issue = !pluginJsonValuesEqual(existing.sourceConfig, candidate.sourceConfig) ? {
          code: 'invalid_input', path: '/trigger/sourceConfig', severity: 'error',
          message: 'This source already has a different configuration. Edit the saved source to make this change.',
        } : readWorkflowTriggerSourceWatcherConflictV1(existing.watcher, candidate.watcher);
        if (issue) unavailable('invalid_input', { issues: [issue] });
      }
      // Compare the complete prospective set as well, without comparing a
      // replacement against its own old revision or ignoring retained siblings.
      retained.push(candidate);
    }
    return reusable;
  };
  const openPullRequest = (binding: AutomationTriggerDefinitionBindingV1, envelope: unknown,
    current: AvailableAutomationAccountEncryptionV1, storedRead = false, predecessorHistory?: RecoverySelectedResealHistory) => {
    const definition = openBoundAccountTrigger(binding, envelope, current, predecessorHistory);
    const parsed = (storedRead ? createStoredReadSchema(AutomationPullRequestTriggerSchema)
      : AutomationPullRequestTriggerSchema).safeParse(definition);
    if (!parsed.success || parsed.data.kind !== binding.triggerKind) unavailable();
    return parsed.data;
  };
  const storedPullRequest = async (row: AutomationDefinitionDetail, triggerId: string, current: AvailableAutomationAccountEncryptionV1) => {
    const trigger = row.triggers.find((item) => item.id === triggerId);
    if (!trigger || (trigger.kind !== 'prComment' && trigger.kind !== 'ciFailed')) unavailable();
    let envelope: unknown;
    try { envelope = JSON.parse(trigger.triggerDefinitionEnvelope); } catch { unavailable(); }
    const binding = pullRequestBinding(row.id, trigger.id, trigger.revision, trigger.kind);
    const definition = await openRetained(current, history => openPullRequest(binding, envelope, current, true, history));
    return { trigger, binding, definition };
  };
  /** A save that leaves the approval profile out changes something else; the one chosen on the pull request trigger stays. */
  const keepPullRequestApprovalProfile = async <Trigger extends object>(row: AutomationDefinitionDetail,
    retained: AutomationDefinitionDetail['triggers'][number], trigger: Trigger, current: AvailableAutomationAccountEncryptionV1): Promise<Trigger> => {
    if (!('pullRequest' in trigger) || 'defaultApprovalProfileId' in trigger && trigger.defaultApprovalProfileId !== undefined
      || retained.kind !== 'prComment' && retained.kind !== 'ciFailed') return trigger;
    const { defaultApprovalProfileId } = (await storedPullRequest(row, retained.id, current)).definition;
    return defaultApprovalProfileId === undefined ? trigger : { ...trigger, defaultApprovalProfileId };
  };
  const storedSessionLifecycle = async (row: AutomationDefinitionDetail, triggerId: string,
    current: AvailableAutomationAccountEncryptionV1) => {
    const trigger = row.triggers.find(item => item.id === triggerId);
    if (!trigger || trigger.kind !== 'sessionLifecycle') unavailable();
    const binding = AutomationTriggerDefinitionBindingV1Schema.parse({ v: 1, automationId: row.id,
        triggerId, triggerRevision: trigger.revision, triggerKind: 'sessionLifecycle' });
    let envelope: unknown;
    try { envelope = JSON.parse(trigger.triggerDefinitionEnvelope); } catch { unavailable(); }
    const opened = await openRetained(current, history => openBoundAccountTrigger(binding, envelope, current, history));
    const definition = createStoredReadSchema(AutomationSessionLifecycleTriggerSchema).parse(opened);
    if (!pluginJsonValuesEqual(projectAutomationSessionLifecycleStructuralConfiguration(definition),
        canonicalizeAutomationSessionLifecycleStructuralConfiguration(trigger))) unavailable();
    return { trigger, binding, definition };
  };


  /** The Environment sealed in this set's private context, repeated in the Event definition its observer opens. */
  const savedPreview = async (recipe: AutomationDefinitionDetail['executionRecipe'] | AutomationDefinitionCreateRequest['executionRecipe'],
    current: AdmittedAutomationAccountEncryptionV1 | null) => {
    if (recipe?.v !== 2 || recipe.deploymentEnvironment?.previewRole !== 'preview_admission'
      || !current || !isAvailableE2eeAutomationAccountEncryptionV1(current)) return undefined;
    const { deploymentPreview } = await openRetained(current, history => openWorkflowEnvelope(recipe.workflow, current, history));
    return deploymentPreview && { serverId: deploymentPreview.serverId, environmentId: deploymentPreview.environmentId };
  };
  const prepareEvent = async (automationId: string, triggerId: string, triggerRevision: number,
    trigger: AutomationTriggerDefinitionInput, current: AdmittedAutomationAccountEncryptionV1,
    previous?: ReturnType<typeof readAccountStoredPluginEventTriggerV1>,
    deploymentPreview?: Awaited<ReturnType<typeof savedPreview>>): Promise<AutomationTriggerDefinitionInput> => {
    if (trigger.kind !== 'pluginEvent' || 'homeViewCheck' in trigger) return trigger;
    if ('triggerDefinitionEnvelope' in trigger) {
      openEvent(eventBinding(automationId, triggerId, triggerRevision, trigger.eventRef, trigger.sourceSelectorId),
        trigger.triggerDefinitionEnvelope, current);
      return trigger;
    }
    if (!isAvailableE2eeAutomationAccountEncryptionV1(current)) return trigger;
    const sourceSelectorId = previous?.definition.sourceInstanceId === trigger.sourceInstanceId
      ? previous.trigger.sourceSelectorId : AutomationSourceSelectorIdV1Schema.parse(params.newId());
    const managedPrivate = Boolean(readSep3415ManagedWebhookSourceV1(trigger.eventRef, trigger.sourceConfig)
      && await params.usesPrivateWebhookVerifier?.());
    const retainedSecret = previous?.definition.sourceInstanceId === trigger.sourceInstanceId
      ? previous.definition.sep3415WebhookSigningSecret : undefined;
    const sep3415WebhookSigningSecret = managedPrivate
      ? retainedSecret ?? encodeWebhookSigningSecretV1('standard_webhooks_v1', params.randomBytes(32)) : undefined;
    return sealAutomationPluginEventTriggerInputV1({ trigger, enrollPrivateVerifier: managedPrivate, ...(deploymentPreview === undefined ? {} : { deploymentPreview }),
      binding: eventBinding(automationId, triggerId, triggerRevision, trigger.eventRef, sourceSelectorId),
      seal: ({ binding, definition }) => AutomationEncryptedTriggerDefinitionEnvelopeV1Schema.parse(
        sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'e2ee', material: current.material.material, writePolicy: current.writePolicy,
          randomBytes: params.randomBytes, binding, definition: {
            ...definition, ...(sep3415WebhookSigningSecret ? { sep3415WebhookSigningSecret } : {}),
          } })),
    });
  };
  /** Health observations follow both phases; labels remain with their private source facts. */
  const prepareObservationTrigger = (automationId: string, triggerId: string, triggerRevision: number,
    trigger: AutomationTriggerDefinitionInput, display: AutomationDefinitionDisplayV1,
    current: AdmittedAutomationAccountEncryptionV1): AutomationTriggerDefinitionInput => {
    if (trigger.kind !== 'pluginEvent' || 'homeViewCheck' in trigger) unavailable('invalid_input');
    const eventRef = isMachineHealthCheckEventSourceV1(trigger) ? HEALTH_CHECK_EVENT_REFS_V1.status : trigger.eventRef;
    if (!('triggerDefinitionEnvelope' in trigger)) {
      return AutomationPluginEventDefinitionTriggerInputSchema.parse({ ...trigger, eventRef, automationDisplay: display });
    }
    if (!isAvailableE2eeAutomationAccountEncryptionV1(current)) unavailable('modeMismatch');
    const binding = eventBinding(automationId, triggerId, triggerRevision, trigger.eventRef, trigger.sourceSelectorId);
    const definition = openEvent(binding, trigger.triggerDefinitionEnvelope, current);
    return AutomationPluginEventDefinitionTriggerInputSchema.parse({
      ...trigger,
      eventRef,
      triggerDefinitionEnvelope: AutomationEncryptedTriggerDefinitionEnvelopeV1Schema.parse(
        sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'e2ee', material: current.material.material, writePolicy: current.writePolicy,
          randomBytes: params.randomBytes, binding: { ...binding, eventRef },
          definition: AutomationEventTriggerDefinitionStoredPayloadV1Schema.parse({
            ...definition, automationDisplay: display,
          }) }),
      ),
    });
  };
  const resealRetainedObservationDisplay = async (row: AutomationDefinitionDetail,
    trigger: Extract<AutomationDefinitionDetail['triggers'][number], { kind: 'pluginEvent' }>,
    enabled: boolean, display: AutomationDefinitionDisplayV1,
    current: AdmittedAutomationAccountEncryptionV1): Promise<AutomationTriggerReconcileExistingItem> => {
    const previous = await storedEventForSave(row, trigger.id, current, !enabled);
    const binding = { ...previous.binding, triggerRevision: trigger.revision + 1 };
    const definition = AutomationEventTriggerDefinitionStoredPayloadV1Schema.parse({
      ...previous.definition,
      automationDisplay: display,
    });
    return {
      kind: 'existing',
      triggerId: trigger.id,
      expectedRevision: trigger.revision,
      enabled,
      triggerDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
        ...(isAvailableE2eeAutomationAccountEncryptionV1(current)
          ? { mode: 'e2ee' as const, material: current.material.material, writePolicy: current.writePolicy, randomBytes: params.randomBytes }
          : { mode: 'plain' as const }),
        binding,
        definition,
      }),
    };
  };
  const preparePrivateTrigger = async (automationId: string, triggerId: string, triggerRevision: number,
    trigger: AutomationTriggerDefinitionInput, current: AdmittedAutomationAccountEncryptionV1,
    previous?: ReturnType<typeof readAccountStoredPluginEventTriggerV1>, workflowId?: string | null,
    deploymentPreview?: Awaited<ReturnType<typeof savedPreview>>): Promise<AutomationTriggerDefinitionInput> => {
if (trigger.kind === 'sessionLifecycle') {
    const binding = AutomationTriggerDefinitionBindingV1Schema.parse({ v: 1, automationId,
        triggerId, triggerRevision, triggerKind: 'sessionLifecycle' });
    if ('triggerDefinitionEnvelope' in trigger) {
        const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({ binding, envelope: trigger.triggerDefinitionEnvelope,
            ...(isAvailableE2eeAutomationAccountEncryptionV1(current)
                ? { mode: 'e2ee' as const, material: current.material.material } : { mode: 'plain' as const }) });
        if (opened.kind !== 'available') unavailable();
        const definition = AutomationSessionLifecycleTriggerSchema.parse(opened.definition);
        if (!pluginJsonValuesEqual(projectAutomationSessionLifecycleStructuralConfiguration(definition),
            canonicalizeAutomationSessionLifecycleStructuralConfiguration(trigger))) unavailable();
        return trigger;
    }
    const { enabled: _enabled, ...definition } = trigger;
    return { ...projectAutomationSessionLifecycleStructuralTrigger(definition), enabled: trigger.enabled,
        triggerDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
            ...(isAvailableE2eeAutomationAccountEncryptionV1(current)
                ? { mode: 'e2ee' as const, material: current.material.material, writePolicy: current.writePolicy, randomBytes: params.randomBytes }
                : { mode: 'plain' as const }), binding, definition,
        }) };
}

    if (trigger.kind === 'action' && !('consentFor' in trigger)) {
      const workflowReference = parseWorkflowDefinitionRefV1(workflowId);
      const artifactId = workflowReference?.kind === 'artifact' ? workflowReference.artifactId : null;
      const binding = AutomationTriggerDefinitionBindingV1Schema.parse({ v: 1, automationId,
        triggerId, triggerRevision, triggerKind: 'action' });
      let definition: AutomationActionTrigger;
      if ('triggerDefinitionEnvelope' in trigger) {
        const envelope = trigger.triggerDefinitionEnvelope;
        if (envelope.t === 'workflow') {
          if (!artifactId) unavailable();
          definition = await openWorkflowAction(artifactId, binding, envelope.content);
        } else {
          const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({ binding, envelope,
            ...(isAvailableE2eeAutomationAccountEncryptionV1(current)
              ? { mode: 'e2ee' as const, material: current.material.material } : { mode: 'plain' as const }) });
          if (opened.kind !== 'available') unavailable();
          definition = AutomationActionTriggerSchema.parse(opened.definition);
        }
        const projected = projectAutomationActionTriggerStructuralV1(definition);
        const { enabled: _enabled, triggerDefinitionEnvelope: _envelope, reachesOthers: _reach, ...header } = trigger;
        if (!pluginJsonValuesEqual(projected, header)) unavailable();
      } else {
        const { enabled: _enabled, ...authored } = trigger;
        definition = AutomationActionTriggerSchema.parse(authored);
      }
      return { ...projectAutomationActionTriggerStructuralV1(definition), enabled: trigger.enabled,
        triggerDefinitionEnvelope: artifactId ? await sealWorkflowAction(artifactId, binding, definition)
          : sealAutomationTriggerDefinitionStoredEnvelopeV1({
            ...(isAvailableE2eeAutomationAccountEncryptionV1(current)
              ? { mode: 'e2ee' as const, material: current.material.material, writePolicy: current.writePolicy, randomBytes: params.randomBytes }
              : { mode: 'plain' as const }), binding, definition,
          }) };
    }
    if (trigger.kind !== 'prComment' && trigger.kind !== 'ciFailed') return prepareEvent(automationId, triggerId, triggerRevision, trigger, current, previous, deploymentPreview);
    const binding = pullRequestBinding(automationId, triggerId, triggerRevision, trigger.kind);
    if ('triggerDefinitionEnvelope' in trigger) {
      openPullRequest(binding, trigger.triggerDefinitionEnvelope, current);
      return trigger;
    }
    if (!isAvailableE2eeAutomationAccountEncryptionV1(current)) return trigger;
    return { kind: trigger.kind, enabled: trigger.enabled,
      ...(trigger.deadline === undefined ? {} : { deadline: trigger.deadline }),
      triggerDefinitionEnvelope: AutomationEncryptedTriggerDefinitionEnvelopeV1Schema.parse(
        sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'e2ee', material: current.material.material, writePolicy: current.writePolicy,
          randomBytes: params.randomBytes, binding, definition: projectAutomationPullRequestTriggerDefinitionV1(trigger) })) };
  };
  const isPrivateTrigger = automationTriggerHasPrivateDefinitionV1;
  // The Home reads and writes its own check, so an edit beside it neither opens nor reseals it.
  const isAccountEvent = (trigger: AutomationDefinitionDetail['triggers'][number]) =>
    trigger.kind === 'pluginEvent' && !isHomeMonitorEventSourceV1(trigger) && !isHomeViewCheckReachedEventV1(trigger.eventRef);
  const privateTriggerMatches = async (row: AutomationDefinitionDetail, retained: AutomationDefinitionDetail['triggers'][number],
    requested: AutomationTriggerDefinitionInput, current: AvailableAutomationAccountEncryptionV1,
    deploymentPreview?: Awaited<ReturnType<typeof savedPreview>>): Promise<boolean> => {
    if (retained.kind !== requested.kind || retained.enabled !== requested.enabled || 'triggerDefinitionEnvelope' in requested) return false;
    if (requested.kind === 'sessionLifecycle' && retained.kind === 'sessionLifecycle') {
      const { enabled: _enabled, ...definition } = requested;
      return pluginJsonValuesEqual((await storedSessionLifecycle(row, retained.id, current)).definition, definition);
    }
    if (requested.kind === 'action' && !('consentFor' in requested) && retained.kind === 'action' && !('consentFor' in retained)) {
      const { enabled: _enabled, ...definition } = requested;
      const stored = await storedAction(row, retained.id, current);
      // An explicit author save upgrades an older Account-sealed filter even
      // when its definition is unchanged. The actor cannot open that codec.
      const needsWorkflowReseal = stored.envelopeKind !== 'workflow'
        && parseWorkflowDefinitionRefV1(row.workflowDefinitionId)?.kind === 'artifact';
      return !needsWorkflowReseal && pluginJsonValuesEqual(stored.definition, definition);
    }
    if (requested.kind === 'prComment' || requested.kind === 'ciFailed') {
      if (retained.kind !== 'prComment' && retained.kind !== 'ciFailed') return false;
      return retained.watch?.deadline.scheduledAt === requested.deadline?.scheduledAt
        && pluginJsonValuesEqual((await storedPullRequest(row, retained.id, current)).definition,
        projectAutomationPullRequestTriggerDefinitionV1(requested));
    }
    if (requested.kind !== 'pluginEvent' || 'homeViewCheck' in requested || retained.kind !== 'pluginEvent'
      || !pluginJsonValuesEqual(retained.eventRef, requested.eventRef)
      || retained.sourceContractVersion !== requested.sourceContractVersion
      || retained.observation.kind !== requested.observationTransport.kind) return false;
    const transport = requested.observationTransport;
    if (transport.kind === 'durablePush') {
      if (retained.observation.kind !== 'durablePush' || retained.observation.webhookEndpointId !== transport.webhookEndpointId) return false;
    } else {
      const watcher = retainedWatcher(retained);
      if (!watcher || !arePluginMachineMaterializationRefsEqual(watcher, transport.watcherMaterializationRef)) return false;
    }
    if (retained.observation.kind !== 'durablePush'
      && readSep3415ManagedWebhookSourceV1(requested.eventRef, requested.sourceConfig)) return false;
    const { definition } = await storedEvent(row, retained.id, current);
    return pluginJsonValuesEqual(definition, createAutomationPluginEventTriggerDefinitionV1(requested, deploymentPreview));
  };
  const requesterScopes = (row: Pick<AutomationDefinitionListItem, 'id' | 'enabled' | 'observationOnly' | 'assignments' | 'triggers'>) => projectWorkflowRequesterScopeTargets({ ...row,
    triggers: row.triggers.map(definition => ({ id: definition.id, enabled: definition.enabled, definition })),
  });
  const requesterScopeKey = ({ scopeId, machineId }: ReturnType<typeof requesterScopes>[number]) =>
    JSON.stringify([scopeId, machineId]);
  const retireRequesterScopes = async (previous: ReturnType<typeof requesterScopes>, next: ReturnType<typeof requesterScopes>,
    signal?: AbortSignal, rollback?: ReadonlyMap<string, () => Promise<void>>) => {
    const active = new Set(next.map(requesterScopeKey));
    for (const scope of previous) {
      const key = requesterScopeKey(scope);
      if (active.has(key)) continue;
      const undo = rollback?.get(key);
      if (undo) await undo().catch(() => {});
      else await params.workflowRequesterCustody?.retire(scope, { signal });
    }
  };
  type KeptDefinition = Pick<AutomationDefinitionListItem, 'workflowDefinitionId' | 'scopeSessionId' | 'templateVersion'>
    & Readonly<{
      recipe: AutomationDefinitionCreateRequest['executionRecipe'] | AutomationDefinitionDetail['executionRecipe'];
      triggers: readonly RequesterScopeTrigger[];
      fixedMachineId?: string;
      conversationScope?: WorkflowRequesterScopeTarget;
    }>;
  const fixedMachine = (assignments: readonly Readonly<{ machineId: string; enabled?: boolean }>[]) => {
    const enabled = assignments.filter(assignment => assignment.enabled !== false);
    return enabled.length === 1 ? enabled[0]!.machineId : undefined;
  };
  /** Another person's computer needs the Workflow this Save reads from the requester's Library. */
  const keptWorkflowReader = (kept: KeptDefinition | undefined, scope: WorkflowRequesterScopeTarget,
    left: (versions: ArmedWorkflowVersionsV1) => void, signal?: AbortSignal) => {
    const recipe = kept?.recipe;
    if (!kept || recipe?.v !== 2 || recipe.visibleTeamId || recipe.placement || recipe.presetTarget || recipe.poolTarget
      || (scope !== kept.conversationScope && kept.triggers.find(({ id }) => id === scope.scopeId)?.definition.kind !== 'schedule')) return undefined;
    return async (computer: Parameters<NonNullable<ReadKeptWorkflow>>[0], readSignIns: ReadKeptWorkflowSignInsV1,
      readSessionKey: Parameters<NonNullable<ReadKeptWorkflow>>[2],
      readSavedWorkSettings: Parameters<NonNullable<ReadKeptWorkflow>>[3]): Promise<KeptWorkflowStartV1> => {
      const { context } = sealedWorkflowRecipes.get(recipe) ?? await openWorkflowDefinition(recipe);
      if (isRepositoryWorkflowBindingV1(kept.workflowDefinitionId)
        && readTriggerTargetV1(kept, context).kind !== 'available') unavailable('source_unavailable');
      const { display: _display, armedWorkflow: held, ...content } = context;
      const { workspace, inlineDefinition } = content;
      const resolveWorkflow = (ref: string) => params.resolveWorkflow(ref,
        workspace ? { project: { machineId: scope.machineId, directory: workspace.directory, workspaceRefId: workspace.workspaceRefId } } : undefined);
      const ref = content.workflowTarget?.workflowDefinitionId ?? kept.workflowDefinitionId;
      const read = inlineDefinition ? { target: { kind: 'inline' as const, definition: inlineDefinition }, source: { definition: inlineDefinition } }
        : ref ? { target: { kind: 'workflow' as const, ref }, source: await resolveWorkflow(ref) } : unavailable('source_unavailable');
      const { workflowCopy, versions: saved, definitions, roles, rolesDigest } = await readTriggerWorkflowCopy({ ...read, inputs: content.inputs,
        roleOverrides: content.roleOverrides, resolveWorkflow,
        readActionsSettings: params.readActionsSettings, readProviderConnections: params.readProviderConnections,
        readRequesterRoles: params.readRequesterRoles, signal });
      const refusal = await readHeldScheduleWorkflowPlacementRefusalV1({ root: read.source.definition,
        children: workflowCopy.children, inputs: content.inputs, machineId: scope.machineId, originSessionId: kept.scopeSessionId ?? undefined });
      if (refusal) unavailable(refusal.code, refusal);
      const holder = { kind: 'computer' as const, machineId: scope.machineId, ...computer };
      // Nobody pressed Save: only the very computer the person saved it for gets a newer copy, with a Workflow only they saved.
      if (params.automaticRenewal && !(sameStrictJsonValue(held?.holder ?? null, holder)
        && mayRenewArmedWorkflowV1(workflowCopy, held, params.automaticRenewal.accountId, rolesDigest))) unavailable('automation_rearm_required');
      const readSession = async (id: string): Promise<KeptWorkflowSessionV1 | undefined> => {
        const key = await readSessionKey(id);
        try { return key ? { id, keyDigest: digestScopedSessionKey(id, key) } : undefined; } finally { key?.fill(0); }
      };
      const session = kept.scopeSessionId ? await readSession(kept.scopeSessionId) ?? unavailable('workflow_conversation_unavailable') : undefined;
      const destinations = deriveWorkflowDestinationsV1({ definition: read.source.definition,
        children: Object.fromEntries(Object.entries(workflowCopy.children).map(([ref, child]) => [ref, child.definition])),
        inputs: content.inputs, originSessionId: kept.scopeSessionId ?? undefined });
      const namedIds = destinations.targetSessionIds.filter(id => id !== session?.id);
      const namedSessions = (await Promise.all(namedIds.map(readSession))).filter(named => named !== undefined);
      const sessionsElsewhere = namedIds.filter(id => !namedSessions.some(named => named.id === id));
      const failingSteps = listStepsFailingWithoutAccountKeysV1(definitions, content.inputs, roles, sessionsElsewhere);
      const versions = { ...saved, ...(failingSteps.length > 0 ? { failingSteps } : {}) };
      const renewal = params.automaticRenewal !== undefined;
      const keepStartContent = renewal && sameStrictJsonValue(held?.bodyVersions ?? {}, saved.bodyVersions);
      const { signIns: lent, accounts, ownAgents = [], launchPresets, launchProfiles, jobPresetWorkSettings, approvalProfiles, approvalProfileVersions } = await readSignIns(
        { triggerId: scope.scopeId, definition: content, workflowCopy, ...(roles ? { roles } : {}) }, renewal, keepStartContent);
      const signIns = keepStartContent
        ? { accounts: [], defaultsByAgentTargetKey: {}, ...lent, startContent: { kind: 'keep_saved' as const } } : lent;
      if (launchProfiles === undefined) {
        const presetRefusal = readWorkflowSessionContentPlacementRefusalV1(definitions, 'restricted');
        if (presetRefusal) unavailable(presetRefusal.code, presetRefusal);
        if (held?.launchPresets?.length) unavailable('automation_rearm_required');
      }
      // A renewal saves it anyway, so the step stops and names a connection that is gone instead of using what was saved.
      const refusedProvider = params.automaticRenewal ? undefined : readRunProviderRefusalV1(signIns?.providers, definitions);
      if (refusedProvider) unavailable(refusedProvider.code, refusedProvider.blockId ? refusedProvider : undefined);
      const refusedFixedReadAccount = !renewal && lent?.accounts.length
        ? readArmedWorkflowFixedReadAccountsV1(workflowCopy.target?.definition ?? inlineDefinition, content.actionApprovals, scope.scopeId)
          .find(fixedRead => lent.accounts.some(({ account, content: lentAccount }) => sameQualifiedConnectedAccountRef(account, fixedRead)
            && 'refusal' in lentAccount && lentAccount.refusal === CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED))
        : undefined;
      if (refusedFixedReadAccount) {
        throw createActionExecuteFailureError({ ok: false, errorCode: CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED,
          error: CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE, details: { service: refusedFixedReadAccount.service }, effectAttempted: false });
      }
      const hasSelectedStartContent = keepStartContent ? held?.hasSelectedStartContent
        : lent?.startContent?.kind === 'workflow' && lent.startContent.steps.some(({ content: selected, skillFileIndices }) =>
          skillFileIndices?.length || selected.startSkills?.length || selected.prompts?.inheritedBlocks.length
          || selected.prompts?.sessionBlocks.length || selected.mcp?.servers.some(server => server.entry) || selected.project);
      const savedWorkSettings = scope === kept.conversationScope ? undefined : renewal
        ? held?.savedWorkSettings : await readSavedWorkSettings?.(workspace && {
          machineId: scope.machineId, checkoutRootPath: workspace.directory, workspaceRefId: workspace.workspaceRefId,
        });
      left({ ...versions, holder, ...(savedWorkSettings ? { savedWorkSettings } : {}), ...(hasSelectedStartContent ? { hasSelectedStartContent: true } : {}),
        ...(accounts.length > 0 ? { accounts } : {}), ...(ownAgents.length > 0 ? { ownAgents } : {}),
        ...(launchPresets?.length ? { launchPresets } : {}), ...(approvalProfileVersions?.length ? { approvalProfiles: approvalProfileVersions } : {}) });
      return { automationId: scope.automationId, triggerId: scope.scopeId, templateVersion: kept.templateVersion, content, workflowCopy,
        ...(savedWorkSettings ? { savedWorkSettings } : {}),
        ...(jobPresetWorkSettings ? { jobPresetWorkSettings } : {}),
        ...(roles ? { roles } : {}), ...(signIns ? { signIns } : {}), ...(launchProfiles ? { launchProfiles } : {}),
        ...(approvalProfiles ? { approvalProfiles } : {}), ...(session ? { session } : {}),
        ...(namedSessions.length > 0 ? { namedSessions } : {}) };
    };
  };
  const commitRequesterScopes = async <Row extends AutomationDefinitionDetail>(
    previous: ReturnType<typeof requesterScopes>, next: ReturnType<typeof requesterScopes>,
    write: (armedWorkflow?: ArmedWorkflowVersionsV1, keptGrant?: AutomationKeptStartGrantRequestV1) => Promise<Row>, beforeWrite?: () => Promise<void>, signal?: AbortSignal,
    kept?: KeptDefinition, preserveExistingCustody = false,
  ) => {
    let armedWorkflow: ArmedWorkflowVersionsV1 | undefined;
    let keptGrant: AutomationKeptStartGrantRequestV1 | undefined;
    // A scope with an earlier kept version gets the new one after the commit; a new scope still refuses before it.
    const keptBefore = new Set(previous.map(requesterScopeKey));
    const publications: Array<(templateVersion: number) => Promise<void>> = [];
    const rollback = new Map<string, () => Promise<void>>();
    try {
      const conversationScope = kept?.conversationScope;
      for (const scope of conversationScope ? [...next, conversationScope] : next) {
        const existing = keptBefore.has(requesterScopeKey(scope));
        if (existing && preserveExistingCustody) continue;
        const readKeptWorkflow = keptWorkflowReader(kept, scope, versions => { armedWorkflow = versions; }, signal);
        if (scope === conversationScope && !readKeptWorkflow) continue;
        const keptStartKind = readKeptWorkflow && !kept?.scopeSessionId && kept?.fixedMachineId === scope.machineId
          ? scope === conversationScope ? 'conversation' : 'schedule' : undefined;
        if (keptGrant?.machineId === scope.machineId && keptStartKind) continue;
        const retained = await params.workflowRequesterCustody?.retain(scope, { signal,
          ...(isRepositoryWorkflowBindingV1(kept?.workflowDefinitionId)
            ? { keptStartRefusal: WORKFLOW_REPOSITORY_SIGN_IN_REQUIRED_V1 } : {}), ...(readKeptWorkflow ? { readKeptWorkflow,
          keptStartKind,
          ...(existing ? { publishKeptWorkflowAfterCommit: publish => { publications.push(publish); } } : {}) } : {}) });
        if (typeof retained === 'function') rollback.set(requesterScopeKey(scope), retained);
        else if (retained) {
          if (keptGrant || !keptStartKind || retained.automationId !== scope.automationId || retained.machineId !== scope.machineId
            || retained.templateVersion !== kept?.templateVersion) unavailable('automation_rearm_required');
          keptGrant = retained;
        }
      }
      await beforeWrite?.();
    } catch (error) { await retireRequesterScopes(next, previous, signal, rollback); throw error; }
    let committed: Row;
    try { committed = await write(armedWorkflow, keptGrant); }
    catch (error) {
      if (isConfirmedActionWriteRefusal(error)) await retireRequesterScopes(next, previous, signal, rollback);
      throw error;
    }
    const failures: unknown[] = [];
    for (const publish of publications) await publish(committed.templateVersion).catch(error => { failures.push(error); });
    await retireRequesterScopes(previous, requesterScopes(committed), signal).catch(error => { failures.push(error); });
    if (failures.length > 0) throw failures[0];
    return armedWorkflow ? { ...committed, savedArmedWorkflow: armedWorkflow } : committed;
  };
  const pause = params.automations.pause;
  const updateSchedulePolicy = params.automations.updateSchedulePolicy;
  const actions = createWorkflowTriggerActions({
    ...(params.readHostedPushWebhookVerifier ? { readHostedPushWebhookVerifier: params.readHostedPushWebhookVerifier } : {}),
    readAccountMode: async () => {
      const current = await resolveReadEncryption();
      if (current.kind !== 'available') unavailable('content_unavailable');
      return current.witness.mode;
    },
    automations: {
      ...(params.automations.readTriggerEventDeclarations ? { readTriggerEventDeclarations: params.automations.readTriggerEventDeclarations } : {}),
      // List consumers read structural facts. Private display is opened on detail reads.
      list: (input) => params.automations.list(input),
      listDetails: async (input) => {
        const page = await listDefinitionDetails(input);
        if (!page.automations.some(hasPrivateAutomationDefinitionDisplayCarrierV1)) return page;
        const current = await resolveReadEncryption();
        const automations = await materializeAutomationDefinitionDisplaysV1(page.automations, current, () => readHistory(current));
        return { ...page, automations };
      },
      get: async (automationId, options) => {
        const row = await params.automations.get(automationId, options);
        return row ? materializePrivateDetail(row, options !== undefined && 'allowUnavailableDisplay' in options) : null;
      },
      ...(updateSchedulePolicy ? { updateSchedulePolicy: async (automationId, input, signal) =>
        materializePrivateDetail(await updateSchedulePolicy(automationId, input, signal)) } : {}),
      ...(pause ? { pause: async (current, signal) => {
        const { row } = await pause(current, signal);
        try {
          await retireRequesterScopes(requesterScopes(current), requesterScopes(row), signal);
          return { row };
        } catch (cleanupFailure) {
          return { row, cleanupFailure };
        }
      } } : {}),
      create: async (input, beforeWrite, signal, caller) => {
        const current = input.triggers.some((item) => isPrivateTrigger(item.trigger)) ? await params.resolveEncryption() : null;
        const observationDisplay = input.observationOnly
          ? { name: input.name, description: input.description ?? null }
          : null;
        const triggers = input.triggers.map(item => {
          const trigger = bindSavedHealthTransitionHome(item.trigger);
          return { ...item, trigger: current && observationDisplay
            ? prepareObservationTrigger(input.automationId, item.triggerId, 0, trigger, observationDisplay, current)
            : trigger };
        });
        const environment = input.observationOnly?.deploymentEnvironment;
        const requested = triggers.length === 1 ? triggers[0]!.trigger : undefined;
        const savedHealthCheck = input.observationOnly !== undefined && requested?.kind === 'pluginEvent'
          && 'sourceInstanceId' in requested && isMachineHealthCheckEventSourceV1(requested)
          && HealthCheckSourceConfigV1Schema.safeParse(requested.sourceConfig).success;
        const reuse = current && environment && requested?.kind === 'pluginEvent' && 'sourceInstanceId' in requested
          ? (row: AutomationDefinitionDetail, definition: Pick<ConfiguredEvent, 'sourceInstanceId' | 'sourceConfig'>) => {
            const trigger = row.triggers[0];
            if (!pluginJsonValuesEqual(row.observationOnly?.deploymentEnvironment, environment)
              || row.triggers.length !== 1 || trigger?.kind !== 'pluginEvent'
              || !pluginJsonValuesEqual(trigger.eventRef, requested.eventRef)
              || trigger.sourceContractVersion !== requested.sourceContractVersion
              || trigger.observation.kind !== requested.observationTransport.kind) return false;
            return definition.sourceInstanceId === requested.sourceInstanceId
              && (!savedHealthCheck || pluginJsonValuesEqual(definition.sourceConfig, requested.sourceConfig));
          } : undefined;
        const existing = current ? await assertSourceConfigurations(input.automationId,
          triggers.flatMap(item => {
            const source = requestedEvent(input.automationId, item.triggerId, 0, item.trigger, current);
            return source ? [source] : [];
          }), current, reuse) : undefined;
        if (existing && requested?.kind === 'pluginEvent' && requested.enabled !== false
          && isFolderFileArrivedEventRefV1(requested.eventRef) && !existing.triggers[0]?.enabled) {
          unavailable('invalid_input', { issues: [{ code: 'invalid_input', path: '/trigger/enabled', severity: 'error',
            message: 'This saved Folder Watch is off. Edit the saved trigger to turn it on.',
          }] });
        }
        if (existing && (existing.enabled || requested?.enabled === false)) {
          if (!existing.enabled || !savedHealthCheck || !environment) {
            return finishWebhookSave(null, existing, signal, caller);
          }
          const scopes = requesterScopes(existing);
          const committed = await commitRequesterScopes(scopes, scopes, async () => existing, undefined, signal);
          recordServiceDatabaseFindingChanges(null, committed, signal);
          return finishWebhookSave(null, committed, signal, caller);
        }
        if (existing) {
          const nextScopes = requesterScopes({ ...existing, enabled: true });
          const committed = await commitRequesterScopes(requesterScopes(existing), nextScopes, async (armedWorkflow, keptGrant) =>
            await params.automations.reconcile(existing.id, await sealReconcilePrivateDisplay({
              expectedTemplateVersion: existing.templateVersion, name: existing.name, description: existing.description,
              enabled: true, assignments: [], removedTriggers: [], ...(keptGrant ? { restrictedArmingGrant: keptGrant } : {}),
              triggers: existing.triggers.map(trigger => ({
                kind: 'existing' as const, triggerId: trigger.id, expectedRevision: trigger.revision,
              })),
            }, existing, false, armedWorkflow), existing, undefined, signal, caller), beforeWrite, signal, { ...existing, recipe: existing.executionRecipe,
            templateVersion: existing.templateVersion + 1, triggers: existing.triggers.map(definition => ({ id: definition.id, enabled: definition.enabled, definition })) });
          recordServiceDatabaseFindingChanges(existing, committed, signal);
          return finishWebhookSave(existing, committed, signal, caller);
        }
        const nextTriggers = triggers.map(({ triggerId, trigger }) => ({ id: triggerId, enabled: trigger.enabled, definition: trigger }));
        const nextScopes = projectWorkflowRequesterScopeTargets({ ...input, id: input.automationId, triggers: nextTriggers });
        const deploymentPreview = await savedPreview(input.executionRecipe, current);
        const privateTriggers = await Promise.all(triggers.map(async item => current ? { ...item,
          trigger: await preparePrivateTrigger(input.automationId, item.triggerId, 0, item.trigger, current, undefined,
            input.workflowDefinitionId, deploymentPreview) } : item));
        const committed = await commitRequesterScopes([], nextScopes, async (armedWorkflow, keptGrant) => {
          const written = bindArmedPresetController(await sealCreatePrivateDisplay({ ...input, triggers: privateTriggers,
            ...(keptGrant ? { restrictedArmingGrant: keptGrant } : {}) }, armedWorkflow));
          let committed: AutomationDefinitionDetail;
          try {
            committed = await params.automations.create(written, beforeWrite, signal, caller);
          } catch (error) {
            // An invalid response after sending the request is already classified by the transport.
            if (error instanceof z.core.$ZodError) throw actionInputValidationFailure(error);
            const code = readActionErrorCodeV1(error);
            if (code === 'workflow_outcome_unresolved' || code === 'automation_create_conflict') {
              // A missing or unreadable incumbent leaves the original failure intact.
              const rejoined = await rejoinSavedWorkflowSchedule(input, written, armedWorkflow).catch(() => null);
              if (rejoined) return rejoined;
            }
            if (!savedHealthCheck || code !== 'workflow_outcome_unresolved') throw error;
            // The generated ID belongs to this Save alone. Keep an unresolved outcome
            // if the Home also cannot confirm deletion, including a too-early 404.
            try {
              await params.automations.delete(input.automationId);
            } catch {
              throw error;
            }
            throw Object.assign(new Error('storage_unavailable', { cause: error }), { code: 'storage_unavailable' });
          }
          return committed;
        }, beforeWrite, signal, { recipe: input.executionRecipe, triggers: nextTriggers, templateVersion: input.executionRecipe?.templateVersion ?? 1,
          workflowDefinitionId: input.workflowDefinitionId ?? null, scopeSessionId: input.scopeSessionId ?? null,
          fixedMachineId: fixedMachine(input.assignments ?? []) });
        recordServiceDatabaseFindingChanges(null, committed, signal);
        return finishWebhookSave(null, committed, signal, caller);
      },
      reconcile: async (automationId, request, row, beforeWrite, signal, caller, preserveExistingCustody) => {
        if (!row || row.id !== automationId || row.templateVersion !== request.expectedTemplateVersion) unavailable('currentness_conflict');
        const input: AutomationDefinitionReconcileRequest = { ...request, triggers: request.triggers.map(item => {
          if (item.kind === 'new') return { ...item, trigger: bindSavedHealthTransitionHome(item.trigger) };
          return item.trigger === undefined ? item : { ...item, trigger: bindSavedHealthTransitionHome(item.trigger) };
        }) };
        const needsPrivateWrite = input.triggers.some((item) => item.kind === 'new'
          ? isPrivateTrigger(item.trigger)
          : (item.trigger !== undefined && isPrivateTrigger(item.trigger)) || (item.enabled !== undefined && row.triggers.some((trigger) => trigger.id === item.triggerId && isPrivateTrigger(trigger))));
        const hasChangedPluginEvent = input.triggers.some(item => item.kind === 'new'
          ? item.trigger.kind === 'pluginEvent'
          : (item.trigger !== undefined && item.trigger.kind === 'pluginEvent')
            || (item.triggerDefinitionEnvelope !== undefined && row.triggers.some(trigger => trigger.id === item.triggerId && trigger.kind === 'pluginEvent')));
        // Pausing a saved observation withdraws it from the source census. A
        // retained conflict must not prevent retiring either exact definition.
        const withdrawingObservation = row.observationOnly !== undefined
          && (!input.enabled || input.triggers.some(item => item.kind === 'existing' && item.enabled === false))
          && input.triggers.every(item => item.kind === 'existing' && item.enabled !== true
            && item.trigger === undefined && item.triggerDefinitionEnvelope === undefined);
        const enablingObservation = row.observationOnly !== undefined && !withdrawingObservation && (
          (!row.enabled && input.enabled && row.triggers.some(trigger => trigger.kind === 'pluginEvent'))
          || input.triggers.some(item => item.kind === 'existing' && item.enabled === true
            && row.triggers.some(trigger => trigger.id === item.triggerId && trigger.kind === 'pluginEvent' && !trigger.enabled))
        );
        const needsSourceCheck = hasChangedPluginEvent || enablingObservation;
        const current = needsPrivateWrite || needsSourceCheck ? await params.resolveEncryption() : null;
        if (current && needsSourceCheck) {
          const candidates = await Promise.all(input.triggers.map(async item => {
            if (item.kind === 'new' || item.trigger !== undefined) {
              const trigger = item.kind === 'new' ? item.trigger : { ...item.trigger!, enabled: item.enabled ?? false };
              const source = requestedEvent(automationId, item.triggerId,
                item.kind === 'new' ? 0 : item.expectedRevision + 1, trigger, current);
              return source ? [source] : [];
            }
            const retained = row.triggers.find(trigger => trigger.id === item.triggerId);
            if (!retained || retained.revision !== item.expectedRevision) unavailable('currentness_conflict');
            if (retained.kind !== 'pluginEvent' || !isAccountEvent(retained)) return [];
            const { definition } = await storedEvent(row, retained.id, current);
            return [{ eventRef: retained.eventRef, sourceInstanceId: definition.sourceInstanceId, sourceConfig: definition.sourceConfig,
              watcher: retainedWatcher(retained) }];
          }));
          await assertSourceConfigurations(automationId, candidates.flat(), current);
        }
        const observationDisplay = row.observationOnly
          ? { name: input.name, description: input.description }
          : null;
        const observationDisplayRead = observationDisplay !== null && current !== null
          ? await readRetainedDisplay(row, current)
          : null;
        const mustStoreObservationDisplay = observationDisplay !== null && observationDisplayRead !== null
          && (observationDisplayRead.source === 'legacy'
            || observationDisplayRead.display.name !== observationDisplay.name
            || observationDisplayRead.display.description !== observationDisplay.description);
        let observationDisplayStored = false;
        const deploymentPreview = hasChangedPluginEvent
          ? await savedPreview(input.executionRecipe ?? row.executionRecipe, current) : undefined;
        const triggers = await Promise.all(input.triggers.map(async (item) => {
          if (item.kind === 'new') {
            if (!current) return item;
            const trigger = observationDisplay
              ? prepareObservationTrigger(automationId, item.triggerId, 0, item.trigger, observationDisplay, current)
              : item.trigger;
            if (observationDisplay) observationDisplayStored = true;
            return { ...item, trigger: await preparePrivateTrigger(automationId, item.triggerId, 0, trigger, current, undefined, row.workflowDefinitionId, deploymentPreview) };
          }
          const retained = row.triggers.find((trigger) => trigger.id === item.triggerId);
          if (!retained || retained.revision !== item.expectedRevision) unavailable('currentness_conflict');
          if (!current) return item;
          if (mustStoreObservationDisplay && observationDisplay !== null && retained.kind === 'pluginEvent' && isAccountEvent(retained)
            && item.trigger === undefined) {
            observationDisplayStored = true;
            return resealRetainedObservationDisplay(row, retained,
              item.enabled ?? retained.enabled, observationDisplay, current);
          }
          const authored = item.trigger && await keepPullRequestApprovalProfile(row, retained, item.trigger, current);
          const requested = authored === undefined ? undefined
            : observationDisplay
              ? prepareObservationTrigger(automationId, item.triggerId, item.expectedRevision + 1,
                { ...authored, enabled: item.enabled ?? retained.enabled }, observationDisplay, current)
              : { ...authored, enabled: item.enabled ?? retained.enabled };
          if (requested !== undefined && observationDisplay) observationDisplayStored = true;
          if ((item.trigger === undefined && (item.enabled === undefined || item.enabled === retained.enabled)
            && item.triggerDefinitionEnvelope === undefined)
            || (requested !== undefined && await privateTriggerMatches(row, retained, requested, current, deploymentPreview))) {
            // An unchanged trigger still carries its hook request (previews off, then on).
            return { kind: 'existing' as const, triggerId: item.triggerId, expectedRevision: item.expectedRevision,
              ...(item.clearSpendingLimitPause === undefined ? {} : { clearSpendingLimitPause: item.clearSpendingLimitPause }),
              ...(item.managedGithubRepositoryId === undefined ? {} : { managedGithubRepositoryId: item.managedGithubRepositoryId }) };
          }
          if (requested !== undefined) {
            const previous = retained.kind === 'pluginEvent' && !isHomeViewCheckReachedEventV1(retained.eventRef)
              ? await storedEventForSave(row, item.triggerId, current) : undefined;
            const { enabled: _enabled, ...trigger } = await preparePrivateTrigger(automationId, item.triggerId, item.expectedRevision + 1,
              requested, current, previous, row.workflowDefinitionId, deploymentPreview);
            return { ...item, trigger: AutomationTriggerDefinitionSchema.parse(trigger) };
          }
          if (item.enabled === undefined || !isPrivateTrigger(retained)
            || (retained.kind === 'pluginEvent' && !isAccountEvent(retained))) return item;
          // The Event envelope authenticates its trigger revision. A plain
          // observation-only status change therefore re-seals its incumbent
          // display carrier instead of leaving it bound to the old revision.
          if (retained.kind === 'pluginEvent' && observationDisplay !== null
            && !isAvailableE2eeAutomationAccountEncryptionV1(current)) {
            observationDisplayStored = true;
            return resealRetainedObservationDisplay(row, retained, item.enabled, observationDisplay, current);
          }
          if (retained.kind === 'sessionLifecycle') {
            const previous = await storedSessionLifecycle(row, item.triggerId, current);
            return { ...item, triggerDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
              ...(isAvailableE2eeAutomationAccountEncryptionV1(current)
                ? { mode: 'e2ee' as const, material: current.material.material, writePolicy: current.writePolicy, randomBytes: params.randomBytes }
                : { mode: 'plain' as const }),
              binding: { ...previous.binding, triggerRevision: item.expectedRevision + 1 }, definition: previous.definition,
            }) };
          }
          if (retained.kind === 'action' && !('consentFor' in retained)
            && parseWorkflowDefinitionRefV1(row.workflowDefinitionId)?.kind === 'artifact' && row.workflowDefinitionId) {
            const previous = await storedAction(row, retained.id, current);
            return { ...item, triggerDefinitionEnvelope: await sealWorkflowAction(row.workflowDefinitionId,
              { ...previous.binding, triggerRevision: item.expectedRevision + 1 }, previous.definition) };
          }
          if (!isAvailableE2eeAutomationAccountEncryptionV1(current)) return item;
          const previous = retained.kind === 'pluginEvent'
            ? await storedEventForSave(row, item.triggerId, current, item.enabled === false)
            : retained.kind === 'action' ? await storedAccountAction(row, item.triggerId, current) : await storedPullRequest(row, item.triggerId, current);
          return { ...item, triggerDefinitionEnvelope: AutomationEncryptedTriggerDefinitionEnvelopeV1Schema.parse(
            sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'e2ee', material: current.material.material, writePolicy: current.writePolicy,
              randomBytes: params.randomBytes, binding: { ...previous.binding, triggerRevision: item.expectedRevision + 1 },
              definition: previous.definition })) };
        }));
        const nextTriggers = input.triggers.map((item): RequesterScopeTrigger => {
          if (item.kind === 'new') return { id: item.triggerId, enabled: item.trigger.enabled, definition: item.trigger };
          const previous = row.triggers.find(trigger => trigger.id === item.triggerId);
          if (!previous) return unavailable('currentness_conflict');
          const enabled = item.enabled ?? previous.enabled;
          return { id: item.triggerId, enabled, definition: item.trigger === undefined ? previous : { ...item.trigger, enabled } };
        });
        const nextScopes = projectWorkflowRequesterScopeTargets({ ...input, id: automationId, observationOnly: row.observationOnly, triggers: nextTriggers });
        const fixedMachineId = fixedMachine(input.assignments);
        const scopeSessionId = input.scopeSessionId === undefined ? row.scopeSessionId : input.scopeSessionId;
        // A conversation invokes an active Workflow directly. Deleting its last schedule still withdraws the schedule's grant.
        const conversationScope = fixedMachineId && !scopeSessionId && input.enabled && row.triggers.length === 0 && nextTriggers.length === 0
          ? { scopeId: automationId, machineId: fixedMachineId, automationId } : undefined;
        const reconciled: AutomationDefinitionReconcileRequest = { ...input, triggers };
        const committed = await commitRequesterScopes(requesterScopes(row), nextScopes, async (armedWorkflow, keptGrant) =>
          await params.automations.reconcile(automationId,
            bindArmedPresetController(await sealReconcilePrivateDisplay({ ...reconciled,
              ...(keptGrant ? { restrictedArmingGrant: keptGrant } : {}) }, row, observationDisplayStored, armedWorkflow), row), row, undefined, signal, caller),
        beforeWrite, signal, { recipe: input.executionRecipe ?? row.executionRecipe, triggers: nextTriggers,
          templateVersion: input.executionRecipe?.templateVersion ?? row.templateVersion + 1,
          workflowDefinitionId: input.workflowDefinitionId === undefined ? row.workflowDefinitionId : input.workflowDefinitionId,
          scopeSessionId, fixedMachineId, conversationScope }, preserveExistingCustody);
        recordServiceDatabaseFindingChanges(row, committed, signal);
        return finishWebhookSave(row, committed, signal, caller);
      },
      delete: async (automationId, current, signal) => {
        if (!params.workflowRequesterCustody && !params.reconcileWebhookPermissions && !onDatabaseFindingChanged) return params.automations.delete(automationId, current, signal);
        // A listed row leaves the content of its triggers out; only a finding's source is needed from it.
        const detail = current && !(onDatabaseFindingChanged && current.triggers.some(isDatabaseFindingTrigger))
          ? null : await params.automations.get(automationId);
        const previous = current ?? detail;
        if (previous) await reconcileWebhookPermissions(previous, null, signal);
        const result = await params.automations.delete(automationId, previous ?? undefined, signal);
        recordServiceDatabaseFindingChanges(detail, null, signal);
        if (previous && params.workflowRequesterCustody) await retireRequesterScopes(requesterScopes(previous), [], signal);
        return result;
      },
      ...(params.automations.runNow ? { runNow: params.automations.runNow } : {}),
    },
    freezeRunNowWorkflowInputs: async ({ row, inputs, validateInputs }) => {
      if (row.executionRecipe?.v !== 2) unavailable('target_unavailable');
      const { current, context } = await openWorkflowDefinition(row.executionRecipe);
      await validateInputs(context);
      const encryption = await sameEncryption(current)();
      const envelope = AutomationStoredContentEnvelopeV1Schema.parse(
        sealWorkflowEnvelope({ ...context, inputs: { ...context.inputs, ...inputs } }, encryption, params.randomBytes),
      );
      return { templateVersion: row.templateVersion, envelope };
    },
    newId: params.newId,
    newTriggerId: params.newTriggerId,
    ...(params.runBrokerRentalNow ? { runBrokerRentalNow: params.runBrokerRentalNow } : {}),
    ...(params.prepareArm ? {
      prepareArm: params.prepareArm,
      captureArmedEnvironmentOwners: async (context, environments, caller) => {
        if (isAvailableE2eeAutomationAccountEncryptionV1(await params.resolveEncryption())) {
          await captureFixedEnvironmentOwners(params, context, environments, caller);
        } else delete context.fixedEnvironmentOwners;
      },
    } : {}),
    ...(params.prepareHostedCheckPress ? { prepareHostedCheckPress: params.prepareHostedCheckPress } : {}),
    ...(params.preparePrivateGscSchedule ? { preparePrivateGscSchedule: params.preparePrivateGscSchedule } : {}),
    ...(params.registerPrivateProvisionArm ? { registerPrivateProvisionArm: params.registerPrivateProvisionArm } : {}),
    ...(params.withdrawPrivateProvisionArm ? { withdrawPrivateProvisionArm: params.withdrawPrivateProvisionArm } : {}),
    ...(params.automaticRenewal ? { automaticRenewal: params.automaticRenewal } : {}),
    ...(params.readActionsSettings ? { readActionsSettings: params.readActionsSettings } : {}),
    ...(params.readApprovalProfileVersions ? { readApprovalProfileVersions: params.readApprovalProfileVersions } : {}),
    ...(params.readProviderConnections ? { readProviderConnections: params.readProviderConnections } : {}),
    ...(params.readRequesterRoles ? { readRequesterRoles: params.readRequesterRoles } : {}),
    ...(params.withdrawPrivateGscSchedule ? { withdrawPrivateGscSchedule: params.withdrawPrivateGscSchedule } : {}),
    ...(params.nativeAccount ? { nativeAccount: params.nativeAccount } : {}),
    ...(params.listContributedActionDefinitions ? { listContributedActionDefinitions: params.listContributedActionDefinitions } : {}),
    ...(params.sessionList ? { sessionList: params.sessionList } : {}),
    ...(params.sessionRead ? { sessionRead: params.sessionRead } : {}),
    ...(params.resolveAgentStartContext ? { resolveAgentStartContext: params.resolveAgentStartContext } : {}),
    ...(params.resolveSession ? { resolveSession: params.resolveSession } : {}),
    ...(params.resolveRunTrigger ? { resolveRunTrigger: params.resolveRunTrigger } : {}),
    ...(params.resolveRunSource ? { resolveRunSource: params.resolveRunSource } : {}),
    ...(params.resolveManagedMachine ? { resolveManagedMachine: params.resolveManagedMachine } : {}),
    ...(params.readPresetOwner ? { readPresetOwner: params.readPresetOwner } : {}),
    ...(params.resolveMaterializer ? { resolveMaterializer: params.resolveMaterializer } : {}),
    ...(params.pullRequests ? { pullRequests: params.pullRequests } : {}),
    holdsEveryAccountKey: async () => {
      try {
        const current = await resolveReadEncryption();
        // After a new Account key, content can still be under an earlier one. Without those keys nobody can say it is lost.
        return current.rotatedContentKeyFingerprint === undefined || await readHistory(current) !== null;
      } catch (error) {
        if (readActionErrorCodeV1(error) !== 'content_unavailable') throw error;
        return false;
      }
    },
    openPullRequestTrigger: async (row, trigger) => (await storedPullRequest(row, trigger.id, await resolveReadEncryption())).definition,
    openPluginEventTrigger: async (row, trigger) => (await storedEvent(row, trigger.id, await resolveReadEncryption())).definition,
    openSessionLifecycleTrigger: async (row, trigger) => (await storedSessionLifecycle(row, trigger.id, await resolveReadEncryption())).definition,
    prepareBirthTrigger: async (automationId, triggerId, trigger) => preparePrivateTrigger(automationId, triggerId, 0, trigger, await params.resolveEncryption()),
    openActionTrigger: async (row, trigger) => (await storedAction(row, trigger.id, await resolveReadEncryption())).definition,
    openOwnActionTrigger,
    ...(params.carriedActionTriggers ? { readCarriedActionTrigger: reference => {
      const carried = params.carriedActionTriggers?.find(rule => rule.automationId === reference.automationId
        && rule.triggerId === reference.triggerId && rule.triggerRevision === reference.triggerRevision);
      if (!carried) unavailable();
      assertStoredActionDefinitionMatches(carried.trigger, reference);
      return carried.trigger;
    } } : {}),
    openSharedActionTrigger: async (reference) => {
      if (!reference.sharedDefinitionEnvelope) unavailable();
      const binding = AutomationTriggerDefinitionBindingV1Schema.parse({ v: 1, automationId: reference.automationId,
        triggerId: reference.triggerId, triggerRevision: reference.triggerRevision, triggerKind: 'action' });
      return openWorkflowAction(reference.workflowId, binding, reference.sharedDefinitionEnvelope);
    },
    resolveWorkflow: params.resolveWorkflow,
    ...(params.resolveWorkflows ? { resolveWorkflows: params.resolveWorkflows } : {}),
    ...(params.readWorkflowChildBodyVersions ? { readWorkflowChildBodyVersions: params.readWorkflowChildBodyVersions } : {}),
    ...(params.resolveWorkflowTeamIds ? { resolveWorkflowTeamIds: params.resolveWorkflowTeamIds } : {}),
    openContext: async (row) => {
      if (row.executionRecipe?.v !== 2) unavailable('source_unavailable');
      const { context: { display: _display, ...context } } = await openWorkflowDefinition(row.executionRecipe);
      if ((context.workspace === undefined) !== (row.executionRecipe.placement !== undefined)) unavailable('source_unavailable');
      return context;
    },
    sealContext: async input => {
      const context = input.context.display !== undefined
        ? input.context
        : { ...input.context, display: { name: WORKFLOW_TRIGGER_SET_STORAGE_NAME, description: null } };
      const sealed = await sealWorkflowContextWithMeta(params, { ...input, context });
      sealedWorkflowRecipes.set(sealed.recipe, { context: sealed.context, current: sealed.current });
      return sealed.recipe;
    },
    requiresLegacyReview: async (row) => {
      const current = await resolveReadEncryption();
      const stored = row.templateCiphertext ? readAutomationTemplateStoredEnvelopeV1(row.templateCiphertext) : null;
      return current.witness.mode === 'plain' && Boolean(stored?.legacyExistingSessionId)
        && stored?.envelope.kind !== 'happier_automation_template_plain_v1';
    },
    convertLegacy: async (row, caller) => {
      const legacy = await readStoredLegacy(row);
      // Channel bindings address the Automation id. The canonical same-id recipe CAS
      // keeps that association and every trigger identity intact.
      const session = legacy.targetType === 'existing_session'
        ? await params.resolveSession?.(legacy.template.existingSessionId!, caller) : undefined;
      const converted = convertLegacyAutomationRecipeToInlineWorkflowV1({ legacyTemplate: legacy,
        machineId: legacy.machineId, ...(session ? { session } : {}) });
      if (converted.kind !== 'available') unavailable(converted.code, { reason: converted.reason });
      return legacyContext(converted.definition, converted.project);
    },
  });
  return Object.assign(actions, {
    async reconcileWebhookEndpointPermissions(webhookEndpointId: string, signal?: AbortSignal) {
      if (!params.reconcileWebhookPermissions) return;
      let cursor: string | null = null;
      do {
        signal?.throwIfAborted();
        const page = await listDefinitionDetails(cursor ? { cursor } : {});
        for (const row of page.automations) {
          signal?.throwIfAborted();
          if (row.enabled) await reconcileWebhookPermissions(null, row, signal, webhookEndpointId);
        }
        cursor = page.nextCursor;
      } while (cursor);
    },
  });
}

type HealthCheckSourceReaderParams = Readonly<{
  automations: Pick<WorkflowTriggerAutomationOperations, 'listDetails'>;
  resolveEncryption: WorkflowTriggerAccountHostParams['resolveEncryption'];
}>;

function assertSameAccountEncryption(opened: AvailableAutomationAccountEncryptionV1, current: AvailableAutomationAccountEncryptionV1): void {
  if (!sameAvailableAutomationAccountContentIdentityV1(opened, current)) unavailable();
}

export function createAccountSavedCheckPresenceReaderV1(params: HealthCheckSourceReaderParams) {
  return (signal?: AbortSignal) => withRetainedAccountHistory(async readHistory => {
    let encryption: Promise<AvailableAutomationAccountEncryptionV1> | undefined;
    async function* definitions() {
      let cursor: string | null = null;
      do {
        signal?.throwIfAborted();
        const page = await params.automations.listDetails({
          healthCheckSources: { includeHomeMonitors: true },
          ...(cursor ? { cursor } : { limit: 1 }),
        });
        yield* page.automations;
        cursor = page.nextCursor;
      } while (cursor);
    }
    const presence = await readSavedCheckPresenceV1(definitions(), async (definition, trigger) => {
      const current = await (encryption ??= params.resolveEncryption());
      return (await openRetainedAccountDefinition(readHistory, current,
        history => readAccountStoredPluginEventTriggerV1(definition, trigger.id, current, history))).definition;
    }, signal);
    if (presence === 'present' && encryption) {
      const opened = await encryption.catch(() => null);
      if (opened) await assertAccountDisclosureCurrent(opened, params.resolveEncryption);
    }
    return presence;
  });
}

async function assertAccountDisclosureCurrent(opened: AvailableAutomationAccountEncryptionV1,
  resolveEncryption: WorkflowTriggerAccountHostParams['resolveEncryption']) {
  const current = await resolveEncryption();
  assertSameAccountEncryption(opened, current);
}

/** Internal assembly consumers borrow the same decoded census before public selection. */
function readWithHealthCheckSourceOwner<Result>(params: HealthCheckSourceReaderParams,
  read: (deps: Parameters<typeof readSavedHealthCheckSourceSnapshotV1>[0]) => Promise<Result>) {
  return withRetainedAccountHistory(async readHistory => {
    const current = await params.resolveEncryption();
    const sources = await read({
      automations: params.automations,
      openPluginEventTrigger: async (row, trigger) => (await openRetainedAccountDefinition(readHistory, current,
        history => readAccountStoredPluginEventTriggerV1(row, trigger.id, current, history))).definition,
    });
    await assertAccountDisclosureCurrent(current, params.resolveEncryption);
    return sources;
  });
}

export function createAccountHealthCheckSourceSnapshotReaderV1(params: HealthCheckSourceReaderParams) {
  return () => readWithHealthCheckSourceOwner(params, readSavedHealthCheckSourceSnapshotV1);
}

export function createAccountSavedEnvironmentHealthCheckDefinitionsReaderV1(params: HealthCheckSourceReaderParams) {
  return (selection: Parameters<typeof readSavedEnvironmentHealthCheckDefinitionsV1>[1]) =>
    readWithHealthCheckSourceOwner(params, deps => readSavedEnvironmentHealthCheckDefinitionsV1(deps, selection));
}

export function createAccountHealthCheckSourcesReaderV1(params: HealthCheckSourceReaderParams) {
  const read = createAccountHealthCheckSourceSnapshotReaderV1(params);
  return async (sourceInstanceIds: readonly string[]) => {
    if (sourceInstanceIds.length === 0) return new Map<string, import('../../workflows/triggers/workflowTriggerActionsV1.js').WorkflowTriggerHealthSourceV1>();
    const snapshot = await read();
    return new Map(sourceInstanceIds.flatMap(id => {
      const source = snapshot.get(id);
      return source ? [[id, source] as const] : [];
    }));
  };
}

/** Scalar host callers consume the same bulk reader. */
export function createAccountHealthCheckSourceReaderV1(params: HealthCheckSourceReaderParams) {
  const read = createAccountHealthCheckSourcesReaderV1(params);
  return async (sourceInstanceId: string) => (await read([sourceInstanceId])).get(sourceInstanceId) ?? null;
}

export function createAccountWorkflowTriggerActions(params: WorkflowTriggerAccountHostParams): AccountWorkflowTriggerActions {
  const withOperationHistory = <Result>(run: (owner: AccountWorkflowTriggerActions) => Promise<Result>, scopedParams = params,
    onDatabaseFindingChanged?: Parameters<typeof createAccountWorkflowTriggerActionOwner>[2]) =>
    withRetainedAccountHistory(readHistory => run(createAccountWorkflowTriggerActionOwner(scopedParams, readHistory, onDatabaseFindingChanged)));
  const withAccountWitness = async <Result>(
    run: (owner: AccountWorkflowTriggerActions) => Promise<Result>,
    readOnly: boolean,
    refreshDatabaseFinding = false,
  ) => {
    let writeEncryption: Promise<AdmittedAutomationAccountEncryptionV1> | undefined;
    const resolveWrite = () => (writeEncryption ??= params.resolveEncryption());
    let encryption: Promise<AvailableAutomationAccountEncryptionV1> | undefined;
    const workflowContents = new Map<string, ReturnType<NonNullable<WorkflowTriggerAccountHostParams['resolveWorkflowContent']>>>();
    const resolveWorkflowContent = params.resolveWorkflowContent;
    const resolveMemoized = () => (encryption ??= readOnly && params.resolveReadEncryption
      ? params.resolveReadEncryption() : resolveWrite());
    const refreshes: Array<() => Promise<boolean>> = [];
    const result = await withOperationHistory(async owner => {
      const written = await run(owner);
      return { written, refreshed: refreshes.length ? await Promise.all(refreshes.map(refresh => refresh())) : [] };
    }, { ...params,
      resolveEncryption: resolveWrite,
      resolveReadEncryption: resolveMemoized,
      ...(resolveWorkflowContent ? { resolveWorkflowContent: (workflowId: string) => {
        let content = workflowContents.get(workflowId);
        if (!content) { content = resolveWorkflowContent(workflowId); workflowContents.set(workflowId, content); }
        return content;
      } } : {}),
    }, refreshDatabaseFinding ? (openSources, warnOnFailure, signal) => {
      refreshes.push(async () => {
        try {
          const sources = await openSources();
          if (sources.length === 0) return true;
          const delivered = await params.refreshServiceDatabaseFinding?.(sources, signal);
          return !warnOnFailure || delivered === true;
        } catch {
          return !warnOnFailure;
        }
      });
    } : undefined);
    return { result: result.written, encryption, databaseFindingAlertsInactive: result.refreshed.includes(false) };
  };
  const readWithAccountWitness = async <Result>(read: (owner: AccountWorkflowTriggerActions) => Promise<Result>) => {
    // Borrow the connection witness for opening; a fresh read still fences disclosure.
    const { result, encryption } = await withAccountWitness(read, true);
    if (encryption) {
      const opened = await encryption;
      // Mode and content-key identity govern disclosure, not a catalog revision.
      await assertAccountDisclosureCurrent(opened, params.resolveEncryption);
    }
    return result;
  };
  const writeWithAccountWitness = async <Result>(write: (owner: AccountWorkflowTriggerActions) => Promise<Result>) =>
    (await withAccountWitness(write, false)).result;
  const writeServiceDatabaseFinding = async <Result extends object>(
    write: (owner: AccountWorkflowTriggerActions) => Promise<Result>,
  ): Promise<Result & { databaseFindingAlertsInactive?: true }> => {
    const { result, databaseFindingAlertsInactive } = await withAccountWitness(write, false, true);
    return databaseFindingAlertsInactive ? { ...result, databaseFindingAlertsInactive: true } : result;
  };
  return {
    reconcileWebhookEndpointPermissions: (webhookEndpointId, signal) =>
      writeWithAccountWitness(owner => owner.reconcileWebhookEndpointPermissions(webhookEndpointId, signal)),
    prepareMutation: input => withOperationHistory(owner => owner.prepareMutation(input)),
    readActorConsent: (input, caller) => withOperationHistory(owner => owner.readActorConsent(input, caller)),
    saveActorConsent: (input, caller) => withOperationHistory(owner => owner.saveActorConsent(input, caller)),
    readWorkflowTriggerEvents: input => readWithAccountWitness(owner => owner.readWorkflowTriggerEvents(input)),
    isHostedCheckNow: (input, caller) => withOperationHistory(owner => owner.isHostedCheckNow(input, caller)),
    runNow: (input, caller) => withOperationHistory(owner => owner.runNow(input, caller)),
    readScheduledRepositoryFiles: (refs, signal) => readWithAccountWitness(owner => owner.readScheduledRepositoryFiles(refs, signal)),
    readWorkflowSummaries: ids => readWithAccountWitness(owner => owner.readWorkflowSummaries(ids)),
    removeForWorkflow: (workflow, caller) => writeWithAccountWitness(owner => owner.removeForWorkflow(workflow, caller)),
    turnOffPrivateProvisionWorkflows: caller => withOperationHistory(owner => owner.turnOffPrivateProvisionWorkflows(caller)),
    prepareSessionInitialTriggers: input => writeWithAccountWitness(owner => owner.prepareSessionInitialTriggers(input)),
    sessionList: (input, caller) => withOperationHistory(owner => owner.sessionList(input, caller)),
    sessionAdd: (input, caller) => withOperationHistory(owner => owner.sessionAdd(input, caller)),
    sessionRemove: (input, caller) => withOperationHistory(owner => owner.sessionRemove(input, caller)),
    removeSessionKeepGoingTriggers: (input, caller) => withOperationHistory(owner => owner.removeSessionKeepGoingTriggers(input, caller)),
    prepareActionMatching: accountId => async (selection, context) => {
      const prepare = async (phaseSelection: ActionAutomationSelectionV1) => {
        try { return await readWithAccountWitness(owner => owner.prepareActionMatching(accountId)(phaseSelection, context)); }
        catch (error) { return unavailableActionAutomationMatchingV1(readActionErrorCodeV1(error) ?? 'action_failed'); }
      };
      const unavailable = unavailableActionAutomationMatchingV1('content_unavailable');
      const before = selection.before.length ? await prepare({ ...selection, after: [] }) : unavailable;
      const retainedAfter = new Map(selection.after.map(ref => [actionAutomationTriggerKeyV1(ref), ref]));
      let afterMatching: Promise<ActionAutomationPrivateMatchingV1> | undefined;
      return async (evidence, selected) => {
        if (evidence.phase === 'before') return before(evidence, selected);
        const after = selected.flatMap(row => {
          const ref = retainedAfter.get(actionAutomationTriggerKeyV1(row));
          return ref?.triggerRevision === row.triggerRevision ? [ref] : [];
        });
        if (!after.length) return unavailable(evidence, selected);
        // After content opens once per admitted selection under its own disclosure witness when settlement needs it.
        const match = await (afterMatching ??= prepare({ ...selection, before: [], after: [...retainedAfter.values()] }));
        return match(evidence, selected);
      };
    },
    openOwnActionTriggers: (references, options) => readWithAccountWitness(owner => owner.openOwnActionTriggers(references, options)),
    list: (raw, caller, options) => readWithAccountWitness(owner => owner.list(raw, caller, options)),
    listSubjects: raw => readWithAccountWitness(owner => owner.listSubjects(raw)),
    saveWorkflowSchedule: (input, caller) => writeWithAccountWitness(owner => owner.saveWorkflowSchedule(input, caller)),
    add: (raw, caller, readRunActionStep) => writeServiceDatabaseFinding(owner => owner.add(raw, caller, readRunActionStep)),
    update: (raw, caller) => writeServiceDatabaseFinding(owner => owner.update(raw, caller)),
    remove: (raw, caller) => writeServiceDatabaseFinding(owner => owner.remove(raw, caller)),
  };
}
