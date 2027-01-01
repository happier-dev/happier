import { z } from '../zodRuntimePolicy.js';
import type { ActionExecuteFailure } from '../actions/executor/types.js';
import { databaseAccessRefusalMessageV1, type DatabaseAccessSummaryV1 } from '../databases/databaseAccessSummaryV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { DeploymentIdentifierV1Schema as id, DeploymentRevisionV1Schema as revision } from './deploymentIdentifiersV1.js';
import { DeploymentHealthReadInputV1Schema, DeploymentHealthCurrentInputV1Schema,
  DeploymentDriftReadInputV1Schema, DeploymentLogsReadInputV1Schema, DeploymentReferenceFactsReadInputV1Schema,
  DeploymentStageLogsReadInputV1Schema } from './deploymentReadsV1.js';

import { DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1,
  DEPLOYMENT_DATA_SIZE_ACTION_ID_V1, isDeploymentReadActionIdV1, isDeploymentReadAdmissionActionIdV1 } from './deploymentActionIdsV1.js';
import { ProjectReadinessReadInputV1Schema } from '../projects/readinessInputV1.js';
import { PROJECT_READINESS_ACTION_IDS_V1 } from '../actions/projectReadinessActionIdsV1.js';
import { ACTION_INVOKE_ACTION_ID_V1, ACTION_OPTIONS_RESOLVE_ACTION_ID_V1 } from '../actions/actionIds.js';
import { readDeploymentReviewedChildV1 } from '../actions/specs/deploymentPreparationScope.js';
import type { DeploymentReviewedChildPlanEntryV1 } from '../actions/externalActionApi.js';
import { DeploymentDataSizeInputV1Schema } from './deploymentReadsV1.js';
import { ActionInvokeInputSchema } from '../actions/actionInvokeInput.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { PluginContributionIdentityV1Schema } from '../plugins/contributionIdentity.js';
import { DatabaseDeploymentServiceTargetV1Schema, DatabaseManagedDeploymentTargetV1Schema, DatabaseTargetV1Schema } from '../databases/databaseTargetIdentityV1.js';
import { DATABASE_INSIGHTS_SOURCES_READ_ACTION_ID_V1, DATABASE_READ_ACCESS_ATTACH_ACTION_ID_V1, DATABASE_READ_ACCESS_CREATE_ACTION_ID_V1, DATABASE_STATS_ENABLE_ACTION_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1, TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1,
  isDatabaseActionIdV1, isTelemetrySavedCheckReadActionIdV1, TELEMETRY_ENVIRONMENT_ISSUES_READ_ACTION_ID_V1,
  TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1, TELEMETRY_EXCEPTION_STATUS_TRANSITIONS_V1,
  TELEMETRY_REGRESSIONS_COMPARE_COLLECTOR_ACTION_ID_V1, telemetryCollectorActionSourceV1 } from '../actions/actionIdsDatabaseV1.js';
import { DeploymentEnvironmentRefV1Schema } from './deploymentEnvironmentRefV1.js';
import { databaseActionMetadata, databaseActionOperationClass } from '../actions/databaseActionMetadata.js';
import { formatQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { QualifiedConnectedAccountPurposeV1Schema } from '../connect/connectedAccountPurposes.js';
import { DeploymentTargetCredentialPrincipalV1Schema } from '../plugins/contributions/deploymentTargetRolesV1.js';
import { ConnectedAccountActionFormTeamSelectionV1Schema } from '../connect/connectedAccountPurposeBindings.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { readRecord } from '../inputs/inputRecords.js';
import { DeploymentTelemetryCapabilitiesV1Schema } from './deploymentTelemetryV1.js';
import { DeploymentArtifactContentReferenceV1Schema } from './deploymentArtifactContentReferenceV1.js';
import { ENVIRONMENT_SAVED_HEALTH_READ_ACTION_REF_V1, EnvironmentSavedHealthReadInputV1Schema } from './healthCheckV1.js';
export { isDeploymentReadActionIdV1, isDeploymentNativeReadActionIdV1, isDeploymentReadAdmissionActionIdV1 } from './deploymentActionIdsV1.js';

const references = { environmentId: id, deploymentId: id, targetLinkId: id, machineId: id, installationId: id };
const deploymentDatabaseTarget = z.union([DatabaseDeploymentServiceTargetV1Schema, DatabaseManagedDeploymentTargetV1Schema]);

const teamPicker = z.strictObject({
  serverId: id, fieldPath: id, teamId: id, resourceId: id, purpose: QualifiedConnectedAccountPurposeV1Schema,
});

const telemetryCollector = z.strictObject({ serverId: id, environmentIds: z.array(id).check(z.minLength(1)) });
const savedHealthWatcher = EnvironmentSavedHealthReadInputV1Schema;
const savedHealthReadActionId = formatQualifiedPluginActionId(ENVIRONMENT_SAVED_HEALTH_READ_ACTION_REF_V1);
const telemetryEnvironment = z.object({ serverId: id, environmentId: id });
export function readDeploymentTelemetryEnvironmentAddressV1(input: unknown) {
  return telemetryEnvironment.safeParse(input);
}

const telemetryEnvironmentSource = z.extend(telemetryEnvironment, { kind: z.literal('environment') });

/** The same selected Environment operand drives collector placement and Clear approval scope. */
export function readDeploymentTelemetryEnvironmentSourceV1(input: unknown) {
  return telemetryEnvironmentSource.safeParse(readRecord(input).source);
}

/** Home's accepted metadata for the sealed collector Action. No Environment content crosses this carrier. */
export const DeploymentTelemetryReadFactsV1Schema = lazyZodSchema(() => z.array(z.strictObject({
  environmentId: id, revision, capabilities: DeploymentTelemetryCapabilitiesV1Schema,
  environmentContent: z.optional(DeploymentArtifactContentReferenceV1Schema),
  /** For compare, the deployment on the selected runtime Link. Null means nothing is serving. */
  servingDeploymentId: z.optional(z.nullable(id)),
  /** Only capture.status receives the assignment marker. The digest stays with the assignment owner. */
  assignmentStamped: z.optional(z.boolean()),
  clearApproval: z.optional(z.strictObject({
    purpose: z.enum(['standard', 'preview']), previewTemplateEnvironmentId: z.optional(id),
    previewCompanionOfEnvironmentId: z.optional(id),
  })),
})).check(z.minLength(1)));

/** Structural credential scope only; SQL, search inputs and parameters remain sealed. */
export const DeploymentReadAdmissionV1Schema = lazyZodSchema(() => z.union([z.discriminatedUnion('actionId', [
  z.strictObject({ actionId: z.literal(PROJECT_READINESS_ACTION_IDS_V1[0]), projectId: id, machineId: id,
    environments: z.array(z.strictObject({ environmentId: id, expectedRevision: revision })) }),
  z.strictObject({ actionId: z.literal('deployments.health.current'), environmentId: id, targetLinkId: id, machineId: id }),
  z.strictObject({ actionId: z.literal('deployments.health.read'), ...references }),
  z.strictObject({ actionId: z.literal('deployments.drift.read'), ...references, expectedRevision: revision,
    projection: z.optional(DeploymentReferenceFactsReadInputV1Schema.shape.projection) }),
  z.extend(z.omit(DeploymentStageLogsReadInputV1Schema, { serverId: true, ref: true, tail: true, cursor: true, kind: true }),
    { actionId: z.literal('deployments.logs.read'), kind: z.enum(['build', 'runtime']) }),
  z.extend(z.omit(DeploymentDataSizeInputV1Schema, { serverId: true, previous: true }),
    { actionId: z.literal(DEPLOYMENT_DATA_SIZE_ACTION_ID_V1) }),
]), z.strictObject({ actionId: z.literal(ACTION_OPTIONS_RESOLVE_ACTION_ID_V1), teamPicker }),
  z.strictObject({ actionId: z.literal(ACTION_INVOKE_ACTION_ID_V1), action: asProtocolZod(PluginContributionIdentityV1Schema).check(
    z.refine(action => isDatabaseActionIdV1(formatQualifiedPluginActionId(action)))),
  environmentId: id, targetLinkId: id, databaseTarget: deploymentDatabaseTarget, access: z.enum(['read', 'write']),
  databaseReadAccessMode: z.optional(z.enum(['preview', 'apply'])) }).check(z.refine(scope => {
    const qualifiedId = formatQualifiedPluginActionId(scope.action);
    if (qualifiedId === DATABASE_READ_ACCESS_CREATE_ACTION_ID_V1) {
      return scope.databaseTarget.kind === 'managed_deployment' && scope.access === 'write' && scope.databaseReadAccessMode !== undefined;
    }
    return scope.databaseReadAccessMode === undefined && (qualifiedId !== DATABASE_READ_ACCESS_ATTACH_ACTION_ID_V1
      || scope.databaseTarget.kind === 'managed_deployment' && scope.access === 'write');
  })),
  z.strictObject({ actionId: z.literal(ACTION_INVOKE_ACTION_ID_V1), action: asProtocolZod(PluginContributionIdentityV1Schema).check(
    z.refine(action => telemetryCollectorActionSourceV1(formatQualifiedPluginActionId(action)) !== undefined)),
    telemetryCollector }),
  z.strictObject({ actionId: z.literal(ACTION_INVOKE_ACTION_ID_V1), action: asProtocolZod(PluginContributionIdentityV1Schema).check(
    z.refine(action => formatQualifiedPluginActionId(action) === TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1)),
    telemetryComparison: z.strictObject(telemetryEnvironment.shape) }),
  z.strictObject({ actionId: z.literal(ACTION_INVOKE_ACTION_ID_V1), action: asProtocolZod(PluginContributionIdentityV1Schema).check(
    z.refine(action => formatQualifiedPluginActionId(action) === savedHealthReadActionId)), savedHealthWatcher }),
  // The Environment database listing (mounted Data page) reads one Environment before any target is chosen.
  z.strictObject({ actionId: z.literal(ACTION_INVOKE_ACTION_ID_V1), action: asProtocolZod(PluginContributionIdentityV1Schema).check(
    z.refine(action => formatQualifiedPluginActionId(action) === DATABASE_TARGETS_LIST_ACTION_ID_V1)),
    environmentId: id, databaseEnvironment: DeploymentEnvironmentRefV1Schema }).check(z.refine(scope =>
    scope.databaseEnvironment.environmentId === scope.environmentId))]));

export type DeploymentReadAdmissionV1 = z.infer<typeof DeploymentReadAdmissionV1Schema>;

export type DeploymentTeamPickerAdmissionV1 = Extract<DeploymentReadAdmissionV1, { teamPicker: unknown }>;

export type DeploymentTelemetryReadAdmissionV1 = Extract<DeploymentReadAdmissionV1, { telemetryCollector: unknown }>;
export type DeploymentSavedHealthReadAdmissionV1 = Extract<DeploymentReadAdmissionV1, { savedHealthWatcher: unknown }>;
export type DeploymentEnvironmentMachineReadAdmissionV1 = DeploymentTelemetryReadAdmissionV1 | DeploymentSavedHealthReadAdmissionV1;

export function isDeploymentTelemetryCompareAdmissionV1(admission: DeploymentReadAdmissionV1 | undefined): boolean {
  return admission !== undefined && ('telemetryComparison' in admission || 'telemetryCollector' in admission
    && formatQualifiedPluginActionId(admission.action) === TELEMETRY_REGRESSIONS_COMPARE_COLLECTOR_ACTION_ID_V1);
}

/** These Environment reads use the signed codec with no requester Account custody transfer. */
export function isDeploymentEnvironmentMachineReadAdmissionV1(admission: DeploymentReadAdmissionV1 | undefined):
  admission is DeploymentEnvironmentMachineReadAdmissionV1 {
  return admission !== undefined && ('telemetryCollector' in admission || 'savedHealthWatcher' in admission);
}

/** The Triage source reads one admitted Environment's native issue projection. */
export function isEnvironmentIssuesReadAdmissionV1(admission: DeploymentReadAdmissionV1 | undefined): boolean {
  return admission !== undefined && 'telemetryCollector' in admission && admission.telemetryCollector.environmentIds.length === 1
    && formatQualifiedPluginActionId(admission.action) === TELEMETRY_ENVIRONMENT_ISSUES_READ_ACTION_ID_V1;
}

/** Terminal finite telemetry reads are scoped to one selected Environment. */
export function isTerminalDeploymentTelemetryReadAdmissionV1(admission: DeploymentReadAdmissionV1 | undefined): boolean {
  if (!admission || !('telemetryCollector' in admission) || admission.telemetryCollector.environmentIds.length !== 1) return false;
  return isEnvironmentIssuesReadAdmissionV1(admission)
    || isTelemetrySavedCheckReadActionIdV1(formatQualifiedPluginActionId(admission.action));
}

/** An Agent Session reaches an Environment's collector only for an Action declared read-only. Writes keep their own path. */
export function isSessionDeploymentTelemetryReadAdmissionV1(
  admission: DeploymentReadAdmissionV1 | undefined,
): admission is DeploymentTelemetryReadAdmissionV1 {
  if (!admission || !('telemetryCollector' in admission)) return false;
  const actionId = formatQualifiedPluginActionId(admission.action);
  return isDatabaseActionIdV1(actionId) && databaseActionMetadata[actionId].readOnly === true;
}

/**
 * One decision for Machine Use: an admission that reads or writes an Environment's database
 * (a database Action on `databaseTarget`, the Environment listing, or a service size read). Home
 * admits the person through the Environment owner, so the Machine carries it with Use.
 */
export function isEnvironmentDatabaseAdmissionV1(admission: DeploymentReadAdmissionV1 | undefined): boolean {
  return admission !== undefined && ('databaseTarget' in admission || 'databaseEnvironment' in admission
    || admission.actionId === DEPLOYMENT_DATA_SIZE_ACTION_ID_V1);
}

/**
 * One canonical decision for Link-scoped deployment read carriers: an Environment database
 * admission or a Link-scoped deployment read (`health.current`, `health.read`, `drift.read`,
 * `logs.read`). Excludes `projects.readiness.read` and `telemetryCollector` admissions.
 */
export function isDeploymentReadCarrierAdmissionV1(
  admission: DeploymentReadAdmissionV1 | undefined,
): admission is Exclude<DeploymentReadAdmissionV1, DeploymentTeamPickerAdmissionV1> {
  if (!admission) return false;
  if (isEnvironmentDatabaseAdmissionV1(admission)) return true;
  return isDeploymentReadActionIdV1(admission.actionId);
}

/** Only Console statements use the bounded database write role through a Restricted installation. */
export function isDeploymentDatabaseStatementWriteAdmissionV1(admission: DeploymentReadAdmissionV1 | undefined):
    admission is Extract<DeploymentReadAdmissionV1, { databaseTarget: unknown }> & { access: 'write' } {
  return admission !== undefined && 'databaseTarget' in admission && admission.access === 'write'
    && formatQualifiedPluginActionId(admission.action) === DATABASE_STATEMENT_RUN_ACTION_ID_V1;
}

/** Native build-log references name the installed carrier. Platform references may omit it. */
export function isExactDeploymentBuildLogCarrierAdmissionV1(admission: DeploymentReadAdmissionV1 | undefined, machineId: string):
    admission is Extract<DeploymentReadAdmissionV1, { actionId: 'deployments.logs.read' }>
      & { kind: 'build'; machineId: string; installationId: string; targetLinkId: string } {
  return admission?.actionId === 'deployments.logs.read' && admission.kind === 'build'
    && admission.machineId === machineId && admission.installationId !== undefined && admission.targetLinkId !== undefined;
}

/** The Home an admitted read names, which the receiving daemon matches to its own Home identity. */
export function readDeploymentReadAdmissionHomeIdV1(admission: DeploymentReadAdmissionV1, input: unknown): string | null {
  if ('databaseTarget' in admission) return admission.databaseTarget.environment.serverId;
  if ('databaseEnvironment' in admission) return admission.databaseEnvironment.serverId;
  if ('telemetryCollector' in admission) return admission.telemetryCollector.serverId;
  if ('telemetryComparison' in admission) return admission.telemetryComparison.serverId;
  if ('savedHealthWatcher' in admission) return admission.savedHealthWatcher.serverId;
  if ('teamPicker' in admission) return admission.teamPicker.serverId;
  const serverId = readRecord(input).serverId;
  return typeof serverId === 'string' ? serverId : null;
}

/** Native statistics setup has its own Home admission, independent of ordinary SQL editing. */
export function isNativeDeploymentDatabaseStatisticsSetupV1(admission: DeploymentReadAdmissionV1 | undefined): boolean {
  return !!admission && 'databaseTarget' in admission && admission.databaseTarget.kind === 'deployment_service'
    && admission.access === 'write' && formatQualifiedPluginActionId(admission.action) === DATABASE_STATS_ENABLE_ACTION_ID_V1;
}

/** Setup authority is separate from the Action approval class and ordinary SQL edit authority. */
export function readDeploymentDatabaseReadAccessSetupV1(admission: DeploymentReadAdmissionV1 | undefined) {
  if (!admission || !('databaseTarget' in admission) || admission.databaseTarget.kind !== 'managed_deployment') return undefined;
  const action = formatQualifiedPluginActionId(admission.action);
  const create = action === DATABASE_READ_ACCESS_CREATE_ACTION_ID_V1;
  if (!create && action !== DATABASE_READ_ACCESS_ATTACH_ACTION_ID_V1) return undefined;
  return {
    environmentId: admission.environmentId, targetLinkId: admission.targetLinkId,
    requiresDatabaseWriter: create, allowsBindingWrite: !create || admission.databaseReadAccessMode === 'apply',
  };
}

export function readAdmittedDeploymentDatabaseAccessFailureV1(
  admission: Extract<DeploymentReadAdmissionV1, { databaseTarget: unknown }>,
  access: DatabaseAccessSummaryV1,
): ActionExecuteFailure | null {
  if (access.canRead && (admission.access !== 'write' || access.canWrite
    || readDeploymentDatabaseReadAccessSetupV1(admission)?.requiresDatabaseWriter === false)) return null;
  const errorCode = access.reason ?? 'deployment_target_role_unavailable';
  return { ok: false, errorCode, error: access.reason ? databaseAccessRefusalMessageV1(access.reason) : errorCode };
}

export function readDeploymentDatabaseReadAccessBindingChildV1(root: Readonly<{
  deploymentReadAdmission?: DeploymentReadAdmissionV1;
  deploymentReviewedChildPlan?: readonly DeploymentReviewedChildPlanEntryV1[];
}> | undefined,
  reviewedChild: Readonly<{ actionId: string; role: string }> | undefined,
) {
  // A database read admission is the signed root of its own `action.invoke`, whose plan names this child.
  if (!readDeploymentReviewedChildV1(root, reviewedChild, DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1)) return undefined;
  const setup = readDeploymentDatabaseReadAccessSetupV1(root?.deploymentReadAdmission);
  return setup?.allowsBindingWrite ? setup : undefined;
}

/** Recognize the Environment collector transport for a contributed Action. */
export function projectDeploymentTelemetryReadAdmissionV1(actionId: string, input: unknown): DeploymentTelemetryReadAdmissionV1 | undefined {
  if (actionId !== ACTION_INVOKE_ACTION_ID_V1) return undefined;
  const read = projectDeploymentReadAdmissionV1(actionId, input);
  return read && 'telemetryCollector' in read ? read : undefined;
}

/** Home sees the ordinary database target for a protected mounted read. */
export function projectPrivateMountedDatabaseReadInputV1(input: unknown) {
  const sourceRead = ActionInvokeInputSchema.safeParse(input);
  if (sourceRead.success && formatQualifiedPluginActionId(sourceRead.data.action) === DATABASE_INSIGHTS_SOURCES_READ_ACTION_ID_V1) {
    const target = DatabaseTargetV1Schema.safeParse(readRecord(sourceRead.data.input).target);
    if (target.success) return { action: sourceRead.data.action, input: { target: target.data } };
  }
  const admission = projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, input);
  return isSelectedDeploymentDatabaseReadV1(admission)
    ? { action: admission.action, input: { target: admission.databaseTarget } } : undefined;
}

export function isSelectedDeploymentDatabaseReadV1(admission: DeploymentReadAdmissionV1 | undefined):
  admission is Extract<DeploymentReadAdmissionV1, { databaseTarget: unknown }> & { access: 'read' } {
  return admission !== undefined && 'databaseTarget' in admission && admission.access === 'read';
}

export function projectDeploymentReadAdmissionV1(actionId: string, input: unknown): DeploymentReadAdmissionV1 | undefined {
  if (actionId === ACTION_OPTIONS_RESOLVE_ACTION_ID_V1) {
    const request = readRecord(input);
    if (request.consumer !== undefined || request.sessionId !== undefined) return undefined;
    const draft = readRecord(request.draftInput);
    const principal = DeploymentTargetCredentialPrincipalV1Schema.safeParse(draft.credentialPrincipal);
    if (!principal.success || principal.data.kind !== 'team' || principal.data.selection.deliveryMode !== 'brokered'
      || request.actionId !== formatQualifiedPluginActionId(principal.data.purpose.consumer)) return undefined;
    const ref = ConnectedAccountActionFormTeamSelectionV1Schema.safeParse(draft.credentialRef);
    if (!ref.success || ref.data.teamId !== principal.data.teamId || !sameStrictJsonValue(ref.data.selection, principal.data.selection)) return undefined;
    const scope = teamPicker.safeParse({ serverId: draft.serverId, fieldPath: request.fieldPath,
      teamId: principal.data.teamId, resourceId: principal.data.selection.resourceId, purpose: principal.data.purpose });
    return scope.success ? { actionId, teamPicker: scope.data } : undefined;
  }
  if (actionId === ACTION_INVOKE_ACTION_ID_V1) {
    const invoked = ActionInvokeInputSchema.safeParse(input);
    if (!invoked.success || invoked.data.input === undefined) return undefined;
    const qualifiedId = formatQualifiedPluginActionId(invoked.data.action);
    if (qualifiedId === TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1) {
      const selected = readDeploymentTelemetryEnvironmentAddressV1(invoked.data.input);
      return selected.success ? { actionId, action: invoked.data.action, telemetryComparison: selected.data } : undefined;
    }
    if (qualifiedId === savedHealthReadActionId) {
      const selected = savedHealthWatcher.safeParse(invoked.data.input);
      return selected.success ? { actionId, action: invoked.data.action, savedHealthWatcher: {
        ...selected.data, triggerIds: [...new Set(selected.data.triggerIds)],
      } } : undefined;
    }
    const sourceKind = telemetryCollectorActionSourceV1(qualifiedId);
    // Home admits issue status for Environment members and deployers. Assignment and tracker edits use their existing authorization.
    if (qualifiedId === TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1) {
      const transition = readRecord(invoked.data.input).action;
      if (!TELEMETRY_EXCEPTION_STATUS_TRANSITIONS_V1.some(status => status === transition)) return undefined;
    }
    if (sourceKind && !(sourceKind === 'sourceOrDatabaseTarget' && 'target' in readRecord(invoked.data.input))) {
      const operands = invoked.data.input;
      if (sourceKind === 'metrics' && operands && typeof operands === 'object' && 'environmentIds' in operands) {
        const batch = z.object(telemetryCollector.shape).safeParse(operands);
        return batch.success ? { actionId, action: invoked.data.action, telemetryCollector: {
          serverId: batch.data.serverId, environmentIds: [...new Set(batch.data.environmentIds)],
        } } : undefined;
      }
      const selected = sourceKind === 'source' || sourceKind === 'sourceOrDatabaseTarget'
        ? readDeploymentTelemetryEnvironmentSourceV1(operands)
        : readDeploymentTelemetryEnvironmentAddressV1(operands);
      return selected.success ? { actionId, action: invoked.data.action,
        telemetryCollector: { serverId: selected.data.serverId, environmentIds: [selected.data.environmentId] } } : undefined;
    }
    if (qualifiedId === DATABASE_TARGETS_LIST_ACTION_ID_V1) {
      const scope = readRecord(invoked.data.input).scope;
      if (readRecord(scope).kind !== 'environment') return undefined;
      const environment = DeploymentEnvironmentRefV1Schema.safeParse(readRecord(scope).environment);
      return environment.success ? { actionId: ACTION_INVOKE_ACTION_ID_V1, action: invoked.data.action,
        environmentId: environment.data.environmentId, databaseEnvironment: environment.data } : undefined;
    }
    if (isDatabaseActionIdV1(qualifiedId)) {
      const operands = invoked.data.input;
      if (!operands || typeof operands !== 'object' || !('target' in operands)) return undefined;
      const target = deploymentDatabaseTarget.safeParse(operands.target);
      if (!target.success) return undefined;
      const attach = qualifiedId === DATABASE_READ_ACCESS_ATTACH_ACTION_ID_V1;
      const create = qualifiedId === DATABASE_READ_ACCESS_CREATE_ACTION_ID_V1;
      if ((create || attach) && target.data.kind !== 'managed_deployment') return undefined;
      const mode = 'mode' in operands ? operands.mode : undefined;
      if (create && mode !== 'preview' && mode !== 'apply') return undefined;
      return { actionId: ACTION_INVOKE_ACTION_ID_V1, action: invoked.data.action,
        environmentId: target.data.environment.environmentId, targetLinkId: target.data.targetLinkId, databaseTarget: target.data,
        access: create || attach ? 'write' : databaseActionOperationClass(qualifiedId, operands),
        ...(create && (mode === 'preview' || mode === 'apply') ? { databaseReadAccessMode: mode } : {}) };
    }
    return undefined;
  }
  if (!isDeploymentReadAdmissionActionIdV1(actionId)) return undefined;
  if (actionId === DEPLOYMENT_DATA_SIZE_ACTION_ID_V1) {
    const { serverId: _serverId, previous: _previous, ...scope } = DeploymentDataSizeInputV1Schema.parse(input);
    return { actionId, ...scope };
  }
  if (actionId === PROJECT_READINESS_ACTION_IDS_V1[0]) {
    const { projectId, machineId, environments } = ProjectReadinessReadInputV1Schema.parse(input);
    return { actionId, projectId, machineId,
      environments: environments.map(({ environmentId, expectedRevision }) => ({ environmentId, expectedRevision })) };
  }

  if (actionId === 'deployments.health.current') {
    const { environmentId, targetLinkId, machineId } = DeploymentHealthCurrentInputV1Schema.parse(input);
    return { actionId, environmentId, targetLinkId, machineId };
  }
  if (actionId === 'deployments.drift.read') {
    const parsed = DeploymentDriftReadInputV1Schema.parse(input);
    const { environmentId, deploymentId, targetLinkId, machineId, installationId, expectedRevision } = parsed;
    return { actionId, environmentId, deploymentId, targetLinkId, machineId, installationId, expectedRevision,
      ...('projection' in parsed ? { projection: parsed.projection } : {}) };
  }
  if (actionId === 'deployments.logs.read') {
    const { environmentId, deploymentId, targetLinkId, machineId, installationId, kind } = DeploymentLogsReadInputV1Schema.parse(input);
    return { actionId, environmentId, deploymentId, kind, ...(targetLinkId ? { targetLinkId } : {}),
      ...(machineId ? { machineId } : {}), ...(installationId ? { installationId } : {}) };
  }
  if (actionId === 'deployments.health.read') {
    const { environmentId, deploymentId, targetLinkId, machineId, installationId } = DeploymentHealthReadInputV1Schema.parse(input);
    return { actionId, environmentId, deploymentId, targetLinkId, machineId, installationId };
  }
  return undefined;
}
