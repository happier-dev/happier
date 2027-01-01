import { createAnswerReadSchema, exactAnswerPart } from '../json/storedReadSchema.js';
import type { ActionExecutorContext, ActionExecutorDeps, ActionExecuteFailure } from '../actions/executor/types.js';
import type { ActionEnvironmentApprovalScopeAdmissionV1 } from '../actions/actionApprovalPolicy.js';
import type { ActionId } from '../actions/actionIds.js';
import { readActionFailureEnvelope } from '../actions/executor/actionFailureEnvelope.js';
import { artifactSavedByFromActionContextV1 } from '../artifacts/artifactBinaryV1.js';
import { readRecord } from '../inputs/inputRecords.js';
import { DATABASE_CAPTURE_CLEAR_ACTION_ID_V1, isDatabaseActionIdV1, isTelemetryCollectorDestructiveActionV1, type DatabaseActionIdV1 } from '../actions/actionIdsDatabaseV1.js';
import { databaseActionOperationClass, isSavedDatabaseQueryReadActionV1 } from '../actions/databaseActionMetadata.js';
import { readAdmittedDeploymentDatabaseAccessFailureV1, readDeploymentTelemetryEnvironmentAddressV1, readDeploymentTelemetryEnvironmentSourceV1 } from './deploymentReadAdmissionV1.js';
import { formatQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { isDelegatedActionRequesterV1 } from '../actions/delegatedRequesterV1.js';
import { DatabaseTargetV1Schema } from '../databases/databaseTargetIdentityV1.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { databaseAccessRefusalMessageV1, type DatabaseAccessRefusalV1, type DatabaseAccessSummaryV1 } from '../databases/databaseAccessSummaryV1.js';
import type { DatabaseAgentLevelV1 } from './deploymentEnvironmentDeployerV1.js';
import { z } from '../zodRuntimePolicy.js';
import { DeploymentIdentifierV1Schema } from './deploymentIdentifiersV1.js';
import { DeploymentActionFailureV1Schema } from './deploymentActionsV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ProjectSourceOwnerV1Schema } from '../projects/sources/projectSourceIdentityV1.js';

export const VERSION_DRAFT_SOURCE_PROJECTION_V1 = 'source';
import { DeploymentEnvironmentGetResultV1Schema, DeploymentReceiptGetResultV1Schema,
  type DeploymentActionFailureV1 } from './deploymentActionsV1.js';

export const DeploymentApprovalEnvironmentInputV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: DeploymentIdentifierV1Schema, environmentId: DeploymentIdentifierV1Schema,
  projection: z.literal('approvalScope'), versionDraft: z.optional(z.enum(['true', VERSION_DRAFT_SOURCE_PROJECTION_V1])),
}));
export const DeploymentApprovalEnvironmentResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({ ok: z.literal(true), environment: exactAnswerPart(z.strictObject({
    id: DeploymentIdentifierV1Schema, projectSourceId: DeploymentIdentifierV1Schema,
    projectOwner: z.optional(ProjectSourceOwnerV1Schema),
    purpose: z.enum(['standard', 'preview']), previewTemplateEnvironmentId: z.optional(DeploymentIdentifierV1Schema),
    previewCompanionOfEnvironmentId: z.optional(DeploymentIdentifierV1Schema),
  })) }), DeploymentActionFailureV1Schema,
])));
export type DeploymentApprovalEnvironmentResultV1 = z.infer<typeof DeploymentApprovalEnvironmentResultV1Schema>;
type ApprovalMetadataRead = (input: Readonly<{ serverId: string; environmentId: string; context: ActionExecutorContext }>) =>
  Promise<DeploymentApprovalEnvironmentResultV1 | ActionExecuteFailure>;

/** Shared by execution and policy presenters after the Environment owner admits its header. */
export function readDeploymentEnvironmentApprovalScopeV1(environment: Readonly<{
  id: string; purpose: 'standard' | 'preview'; previewTemplateEnvironmentId?: string;
  previewCompanionOfEnvironmentId?: string;
}>): ActionEnvironmentApprovalScopeAdmissionV1 | ActionExecuteFailure {
  const inheritsTemplate = environment.purpose === 'preview' || Boolean(environment.previewCompanionOfEnvironmentId);
  if (inheritsTemplate && !environment.previewTemplateEnvironmentId) return failure('deployment_unavailable');
  return { scope: { kind: 'environment', environmentId: environment.id,
    ...(inheritsTemplate ? { inheritedEnvironmentId: environment.previewTemplateEnvironmentId } : {}) } };
}

type EnvironmentApprovalRead = Readonly<{
  serverId: string; environmentId: string; context: ActionExecutorContext;
  read: NonNullable<ActionExecutorDeps['deploymentAction']>;
}>;

type FullApprovalReadResult = Extract<z.infer<typeof DeploymentEnvironmentGetResultV1Schema>, { ok: true }>
  | ActionExecuteFailure;
function readApprovalEnvironment(input: EnvironmentApprovalRead): Promise<FullApprovalReadResult>;
function readApprovalEnvironment(input: EnvironmentApprovalRead & Readonly<{ readMetadata?: ApprovalMetadataRead }>):
  Promise<FullApprovalReadResult | Extract<DeploymentApprovalEnvironmentResultV1, { ok: true }>>;
async function readApprovalEnvironment(input: EnvironmentApprovalRead & Readonly<{ readMetadata?: ApprovalMetadataRead }>) {
  const loaded = input.readMetadata ? await input.readMetadata(input)
    : await input.read('deployments.environments.get', { serverId: input.serverId, environmentId: input.environmentId }, input.context);
  const transportFailure = readActionFailureEnvelope(loaded);
  if (transportFailure) return transportFailure;
  const current = (input.readMetadata ? DeploymentApprovalEnvironmentResultV1Schema : DeploymentEnvironmentGetResultV1Schema).safeParse(loaded);
  if (!current.success) return failure('invalid_action_output');
  if (!current.data.ok) return failure(current.data.error, current.data);
  if (input.context.signal?.aborted) return failure('cancelled');
  if (current.data.environment.id !== input.environmentId) return failure('deployment_unavailable');
  return current.data;
}

/** Initial authoring choice only; saved consent and its readers never call this. */
export function resolveInitialDeploymentApprovalV1(context: ActionExecutorContext, actionId: ActionId): 'automatic' | 'ask' {
  // A person who sets up the deploy has said yes to it, whichever Environment it names. So has the person who said yes
  // to an Agent's request to create it, because that question says so; an Agent's update has to name Automatic.
  // `prepareWorkflowApprovedOperation` checks that yes before it is saved.
  const { approvedActionReplay: replay, presentUserApproval: approval } = context;
  return artifactSavedByFromActionContextV1(context)?.kind === 'person'
    || (actionId === 'workflow.trigger.add' || actionId === 'account.apiTokens.create')
      && replay && approval && approval.artifactId === replay.artifactId && approval.actionId === actionId ? 'automatic' : 'ask';
}

/** The same exact admitted metadata read serves CLI, daemon and UI policy preparation. */
export function createDeploymentApprovalScopeResolverV1(
  read: NonNullable<ActionExecutorDeps['deploymentAction']>,
  readMetadata?: ApprovalMetadataRead,
  checkEnvironmentGetResultCurrent?: (context: ActionExecutorContext, serverId: string) =>
    void | ActionExecuteFailure | Promise<void | ActionExecuteFailure>,
): NonNullable<ActionExecutorDeps['resolveEnvironmentApprovalScope']> {
  return async ({ actionId, input, context }): Promise<ActionEnvironmentApprovalScopeAdmissionV1 | ActionExecuteFailure> => {
    if (isTelemetryCollectorDestructiveActionV1(actionId)) return resolveCollectorClearApprovalScope(read, actionId, input, context);
    if (isDatabaseActionIdV1(actionId)) return resolveDatabaseTargetApprovalScope(read, actionId, input, context);
    const target = readRecord(input);
    // Prepare names its Home only in the checkout; the context's own id can be this computer's local name for it.
    const serverId = actionId === 'deployments.prepare' ? readRecord(target.workspace).serverId : target.serverId;
    if (typeof serverId !== 'string') return failure('invalid_parameters');
    let environmentId = typeof target.environmentId === 'string' ? target.environmentId : undefined;
    if (actionId === 'deployments.environments.create') {
      const preview = readRecord(target.preview);
      environmentId = typeof preview.templateEnvironmentId === 'string' ? preview.templateEnvironmentId : undefined;
    }
    if (actionId === 'deployments.templates.instantiate') {
      const environment = readRecord(target.environment);
      if (environment.kind === 'create') return { scope: null };
      environmentId = typeof environment.environmentId === 'string' ? environment.environmentId : undefined;
    }
    if (actionId === 'deployments.prepare' && !environmentId) {
      const deploymentTarget = readRecord(target.target);
      environmentId = typeof deploymentTarget.environmentId === 'string' ? deploymentTarget.environmentId : undefined;
    }
    if (actionId === 'deployments.prepare' && !environmentId) return { scope: null };
    if (actionId === 'deployments.receipts.get' || !environmentId && typeof target.deploymentId === 'string') {
      if (typeof target.deploymentId !== 'string') return failure('invalid_parameters');
      const loaded = await read('deployments.receipts.get', { serverId, deploymentId: target.deploymentId,
        ...(environmentId === undefined ? {} : { environmentId }) }, context);
      const transportFailure = readActionFailureEnvelope(loaded);
      if (transportFailure) return transportFailure;
      const receipt = DeploymentReceiptGetResultV1Schema.safeParse(loaded);
      if (!receipt.success) return failure('invalid_action_output');
      if (!receipt.data.ok) return failure(receipt.data.error, receipt.data);
      if (receipt.data.deployment.id !== target.deploymentId
        || environmentId && receipt.data.deployment.environmentId !== environmentId) return failure('deployment_unavailable');
      environmentId = receipt.data.deployment.environmentId;
    }
    if (!environmentId) return failure('invalid_parameters');
    const current = await readApprovalEnvironment({ read, readMetadata, serverId, environmentId, context });
    if (!current.ok) return current;
    const environment = current.environment;
    if ((actionId === 'deployments.prepare' || actionId === 'deployments.templates.instantiate'
      || actionId === 'deployments.environments.create')
      && environment.projectSourceId !== target.projectSourceId) return failure('deployment_access_denied');
    const admission = readDeploymentEnvironmentApprovalScopeV1(environment);
    // Only the plain GET shares the full preflight response. Other Actions and
    // requested projections still obtain their result from their effect transport.
    if ('ok' in admission || !checkEnvironmentGetResultCurrent || actionId !== 'deployments.environments.get'
      || !('targetLinks' in current) || !sameStrictJsonValue(target, { serverId, environmentId })) return admission;
    return { ...admission, readAdmittedEnvironment: async effectContext =>
      (await checkEnvironmentGetResultCurrent(effectContext, serverId)) ?? current };
  };
}

function isWorktreeCaptureClear(actionId: string, input: unknown): boolean {
  return actionId === DATABASE_CAPTURE_CLEAR_ACTION_ID_V1 && readRecord(readRecord(input).source).kind === 'worktree';
}

type DatabaseTargetV1 = z.infer<typeof DatabaseTargetV1Schema>;
export type DatabaseMachineLocalTargetV1 = Extract<DatabaseTargetV1, Readonly<{ kind: 'worktree' | 'connection' | 'session_file' }>>;

function readMachineLocalDatabaseTarget(input: unknown): DatabaseMachineLocalTargetV1 | null {
  const target = DatabaseTargetV1Schema.safeParse(readRecord(input).target);
  if (!target.success) return null;
  return target.data.kind === 'worktree' || target.data.kind === 'connection' || target.data.kind === 'session_file'
    ? target.data : null;
}

/** The database plugin's own answer for the asking Agent: the level, whether a person chose it, and what it allows. */
export type DatabaseMachineLocalAgentAccessV1 = Readonly<{
  agentAccess: DatabaseAgentLevelV1; agentAccessIsDefault?: true; access: DatabaseAccessSummaryV1;
}>;

/**
 * The executing Machine's approval scope (F10, D13). A Machine-local database keeps its agent level in that
 * Machine's database plugin, so the daemon reads it there and hands it to the applier as the same Action-time
 * target input an Environment supplies. A delegated write must have a readable level before approval routing, and
 * one the plugin already rules out is refused there: nobody is asked about a change that cannot run.
 * Person Actions and database reads do not use the agent write level. The database owner still admits the effect.
 */
export function withMachineLocalDatabaseAgentLevelV1(
  resolveEnvironment: NonNullable<ActionExecutorDeps['resolveEnvironmentApprovalScope']>,
  readLevel: (target: DatabaseMachineLocalTargetV1, context: ActionExecutorContext) => Promise<DatabaseMachineLocalAgentAccessV1 | ActionExecuteFailure | undefined>,
): NonNullable<ActionExecutorDeps['resolveEnvironmentApprovalScope']> {
  return async args => {
    if (!isDatabaseActionIdV1(args.actionId)) return await resolveEnvironment(args);
    if (isWorktreeCaptureClear(args.actionId, args.input) || isSavedDatabaseQueryReadActionV1(args.actionId, args.input)) return { scope: null };
    const target = readMachineLocalDatabaseTarget(args.input);
    if (!target) return await resolveEnvironment(args);
    if (databaseActionOperationClass(args.actionId, args.input) === 'read') return { scope: null };
    if (!isDelegatedActionRequesterV1(args.context)) return { scope: null };
    const level = await readLevel(target, args.context);
    if (!level) return failure('database_target_unavailable');
    if ('ok' in level) return level;
    if (!level.access.canWrite) return databaseAccessFailure(level.access.reason, 'database_target_unavailable');
    // A starting level nobody chose is no rule of theirs: the person's own Action approval decides.
    if (level.agentAccessIsDefault) return { scope: null };
    return { scope: null, targetApproval: { databaseAgentLevel: level.agentAccess } };
  };
}

async function resolveCollectorClearApprovalScope(read: NonNullable<ActionExecutorDeps['deploymentAction']>,
  actionId: DatabaseActionIdV1, input: unknown, context: ActionExecutorContext): Promise<ActionEnvironmentApprovalScopeAdmissionV1 | ActionExecuteFailure> {
  if (isWorktreeCaptureClear(actionId, input)) return { scope: null };
  const source = actionId === DATABASE_CAPTURE_CLEAR_ACTION_ID_V1
    ? readDeploymentTelemetryEnvironmentSourceV1(input)
    : readDeploymentTelemetryEnvironmentAddressV1(input);
  if (!source.success) return failure('invalid_parameters');
  const { serverId, environmentId } = source.data;
  const binding = context.externalActionExecutionAuthorization?.binding;
  const relay = binding?.deploymentReadAdmission;
  if (relay && 'telemetryCollector' in relay && formatQualifiedPluginActionId(relay.action) === actionId) {
    const fact = relay.telemetryCollector.serverId === serverId
      ? binding?.deploymentTelemetryRead?.find(row => row.environmentId === environmentId)?.clearApproval : undefined;
    if (!fact) return failure('source_access_denied');
    return readDeploymentEnvironmentApprovalScopeV1({ id: environmentId, ...fact });
  }
  const current = await readApprovalEnvironment({ read, serverId, environmentId, context });
  if (!current.ok) return current;
  return readDeploymentEnvironmentApprovalScopeV1(current.environment);
}

/** A database Action names its Environment inside its target; Machine-local databases have no Environment scope. */
async function resolveDatabaseTargetApprovalScope(read: NonNullable<ActionExecutorDeps['deploymentAction']>, actionId: DatabaseActionIdV1, input: unknown,
  context: ActionExecutorContext): Promise<ActionEnvironmentApprovalScopeAdmissionV1 | ActionExecuteFailure> {
  if (isSavedDatabaseQueryReadActionV1(actionId, input)) return { scope: null };
  const target = DatabaseTargetV1Schema.safeParse(readRecord(input).target);
  if (!target.success) return failure('invalid_parameters');
  if (target.data.kind !== 'deployment_service' && target.data.kind !== 'managed_deployment') return { scope: null };
  const { serverId, environmentId, projectSourceId } = target.data.environment;
  const binding = context.externalActionExecutionAuthorization?.binding;
  const signedScope = binding?.deploymentReadAdmission;
  if (signedScope && 'databaseTarget' in signedScope) {
    const admitted = binding?.deploymentDatabaseAccess;
    if (!admitted || !sameStrictJsonValue(signedScope.databaseTarget, target.data)) return failure('deployment_access_denied');
    const refusal = readAdmittedDeploymentDatabaseAccessFailureV1(signedScope, admitted.summary);
    if (refusal) return refusal;
    const inherited = admitted.policyEnvironmentId !== environmentId;
    return resolveAdmittedDatabaseApprovalScope(actionId, input, { id: environmentId, purpose: inherited ? 'preview' : 'standard',
      ...(inherited ? { previewTemplateEnvironmentId: admitted.policyEnvironmentId } : {}), dataAgentAccess: admitted.agentLevel });
  }
  const current = await readApprovalEnvironment({ read, serverId, environmentId, context });
  if (!current.ok) return current;
  if (current.environment.projectSourceId !== projectSourceId) return failure('deployment_access_denied');
  return resolveAdmittedDatabaseApprovalScope(actionId, input, current.environment);
}

function resolveAdmittedDatabaseApprovalScope(actionId: DatabaseActionIdV1, input: unknown,
  environment: Parameters<typeof readDeploymentEnvironmentApprovalScopeV1>[0] & Readonly<{ dataAgentAccess: DatabaseAgentLevelV1 }>) {
  const admitted = readDeploymentEnvironmentApprovalScopeV1(environment);
  return 'ok' in admitted || databaseActionOperationClass(actionId, input) === 'read' ? admitted
    : { ...admitted, targetApproval: { databaseAgentLevel: environment.dataAgentAccess } };
}

function databaseAccessFailure(reason: DatabaseAccessRefusalV1 | undefined, fallback: string): ActionExecuteFailure {
  return reason ? { ok: false, errorCode: reason, error: databaseAccessRefusalMessageV1(reason) } : failure(fallback);
}

function failure(errorCode: string, refusal?: DeploymentActionFailureV1): ActionExecuteFailure {
  return { ok: false, errorCode, error: errorCode,
    ...(refusal?.error === 'deployment_invalid' && refusal.diagnostic ? { details: refusal } : {}) };
}
