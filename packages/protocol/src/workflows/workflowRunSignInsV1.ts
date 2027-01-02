import { WorkflowJobPresetWorkSettingsV1Schema } from '../sessions/workStartPreferencesV1.js';
import { CodingPromptBehaviorV1Schema } from '../prompts/codingPromptBehaviorV1.js';
import { RequesterRolesV1Schema, type RequesterRolesV1 } from '../prompts/roles/requesterRolesV1.js';
import type { ConnectedAccountPoolStartMemberV4, ActiveConnectedAccountPoolMemberV4, QualifiedConnectedAccountGroupRef, QualifiedConnectedAccountCredentialSnapshotV4 } from '../connect/qualifiedConnectedAccountsV4.js';
import { describePoolWithoutAccountV1, POOL_WITHOUT_ACCOUNT } from '../connect/connectedServiceAuthGroupMemberRuntimeStatePolicy.js';
export { POOL_WITHOUT_ACCOUNT };
import { StartSkillV1Schema, type StartSkillV1 } from '../deployments/machineSessionSecretGrantContentV1.js';
import { projectAgentConnectedAccountPurposeDefaultsToSessionBindings } from '../account/settings/connectedServicesSettings.js';
import { createActionExecuteFailureError, isActionExecuteFailure, type ActionExecuteFailure } from '../actions/actionExecutionResult.js';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '../actions/actionIds.js';
import { RequesterRunTeamCredentialSelectionV1Schema } from '../actions/externalActionApi.js';
import { SessionTeamCredentialProviderModelSelectionV1Schema } from '../teams/credentials/sessionBindingIntentV1.js';
import { TeamCredentialDirectMaterialPayloadV1Schema } from '../teams/credentials/directMaterialV1.js';
import { AgentExecutionTargetV1Schema, type AgentExecutionTargetV1 } from '../agents/executionTargetV1.js';
import { backendTargetKeysMatch, buildBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import { ConnectedServiceBindingsV2Schema, type ConnectedServiceBindingsV2 } from '../connect/connectedServiceBindings.js';
import { QualifiedConnectedAccountRefSchema, sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '../connect/qualifiedConnectedAccountPersistence.js';
import { QualifiedConnectedAccountGroupRefSchema } from '../connect/qualifiedConnectedAccountProjectionsV4.js';
import { readBackgroundRunAgentTargetV1, readRunConnectedServiceSelectionV1, startsRunOnAgentDefaultAccountV1 } from '../execution/runs/runPrimitives.js';
import { readRecord } from '../inputs/inputRecords.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '../plugins/contributionIdentity.js';
import { openMachineSecretGrantBoxV1, sealMachineSecretGrantBoxV1 } from '../deployments/machineSecretGrantV1.js';
import { ConnectedServiceSessionGrantContentV1Schema } from '../deployments/machineSessionSecretGrantContentV1.js';
import { CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED, CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE, resolveConnectedAccountExportDeclarationV1 } from '../connect/pluginConnectedAccountAuthenticationV2.js';
import { OpenedActionTriggerV1Schema, type OpenedActionTriggerV1 } from '../automations/automationActionTriggerV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { parseAgentPermissionIntentV1Alias } from '../runtime/permissionIntentV1.js';
import { ManagedSessionDefaultsContextV1Schema } from '../teams/managedDefaults.js';
import { RestrictedRunStartContentV1Schema, RestrictedStartLaunchProfileV1Schema, type RestrictedStartLaunchProfileV1 } from '../sessions/creation/restrictedSessionStartValuesV1.js';
import { RunOwnAgentV1Schema, type RunOwnAgentV1 } from '../sessions/creation/restrictedStartAgentV1.js';
import { projectConnectedServiceSessionGrantContentV1, readRestrictedSpawnConnectedServiceSelectionV1, type RestrictedSpawnSelectedGrantV1 } from '../sessions/creation/sessionCreationAuthorizationV1.js';
import { z } from '../zodRuntimePolicy.js';
import type { WorkflowProgressEnvelopeV1 } from './workflowProgressV1.js';
import { RunStartContentOmissionsV1Schema } from '../sessions/messages/sessionCapabilityNoticeV1.js';
import { SecretReferenceOverlayV1Schema } from '../profiles/secretReferenceOverlayV1.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { BrokeredWorkflowTeamModelSelectionV1Schema, WorkflowTeamModelSelectionV1Schema, type BrokeredWorkflowTeamModelSelectionV1,
  type DirectWorkflowTeamModelSelectionV1, type WorkflowTeamModelSelectionV1 } from '../sessions/creation/enrolledWorkflowRunStepV1.js';
import { addressRunProviderConnectionV1, listSelectedProviderSessionGrantsV1, RunProviderConnectionV1Schema, type SelectedProviderConnectionV1 } from '../providers/connections/selectedConnectionV1.js';
import { ProviderErrorCodeV1Schema } from '../providers/errors.js';
import { ProviderConnectionIdSchema, type ProviderConnectionId } from '../providers/ids.js';
import { PersonalSessionModelRefSchema, type SessionModelRef, type SessionModelSelection } from '../providers/selection/v2.js';
import { readSessionModelRefProviderConnectionId, readSessionModelSelectionProviderConnectionId } from '../providers/selection/projection.js';
import { TeamCredentialProviderModelSelectionV1Schema, type TeamCredentialProviderModelSelectionV1 } from '../teams/credentials/providerModelSelectionV1.js';
import { readAuthoredSessionModelSelection, readTeamCredentialProviderModelSelection } from '../teams/credentials/sessionBindingIntentV1.js';
import { readTeamCredentialRefusalCodeV1 } from '../teams/credentials/sessionBindingRejectionV1.js';

import { BuiltInLegacyConnectedServiceCompatibilityError } from '../connect/legacyConnectedServiceCompatibility.js';
import { QualifiedConnectedAccountCredentialSecretUnavailableError } from '../connect/qualifiedConnectedAccountContentEnvelope.js';
import { QualifiedConnectedAccountMaterialError, type QualifiedConnectedAccountCredentialPayloadV1 } from '../connect/qualifiedConnectedAccountCredentialPayloadV1.js';

/** Why a connected account could not be lent, as its export owner says it. */
const refusalSchema = lazyZodSchema(() => z.enum(['connected_account_not_lendable', 'access_only_expiry_unavailable', 'access_only_expired',
  'connected_service_credential_reconnect_required', 'hosted_worker_use_not_allowed', 'broker_operation_unavailable', CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED]));

/** One key of a named Provider connection, or why the Run goes without it. `label` is the key's own name. */
export const RunProviderKeyV1Schema = lazyZodSchema(() => z.strictObject({
  ref: z.string().check(z.minLength(1)),
  content: z.union([z.strictObject({ value: z.string().check(z.minLength(1)) }),
    z.strictObject({ refusal: z.enum(['hosted_worker_use_not_allowed', 'provider_secret_unavailable', 'broker_operation_unavailable']), label: z.optional(z.string()) })]),
}));
export type RunProviderKeyV1 = z.infer<typeof RunProviderKeyV1Schema>;

export const RunStartEnvironmentSelectorV1Schema = lazyZodSchema(() => z.strictObject({
  profileId: z.optional(z.string()),
  secretReferenceOverlay: z.optional(SecretReferenceOverlayV1Schema),
  environmentVariableNames: z.optional(z.array(z.string())),
}));

export const RunStartEnvironmentV1Schema = lazyZodSchema(() => z.strictObject({
  selection: RunStartEnvironmentSelectorV1Schema,
  values: z.record(z.string(), z.string()),
  /** The Account's receipt for this Run's own start environment. */
  receipt: z.optional(z.base64()),
  /** A person’s Run needs the Preset body too. Workflow steps already have it in their birth. */
  launchProfile: z.optional(RestrictedStartLaunchProfileV1Schema),
}));
export type RunStartEnvironmentV1 = z.infer<typeof RunStartEnvironmentV1Schema>;
const RunStartEnvironmentsV1Schema = lazyZodSchema(() => z.array(RunStartEnvironmentV1Schema));

type WorkflowStartEnvironmentScope = Readonly<{ homeId: string; accountId: string; runId: string; installationId: string }>;

function workflowStartEnvironmentContext({ homeId, accountId, runId, installationId }: WorkflowStartEnvironmentScope): Uint8Array {
  return new TextEncoder().encode(`happier:workflow-start-environment:v1\0${JSON.stringify([homeId, accountId, runId, installationId])}`);
}

export async function sealWorkflowStartEnvironmentsV1(input: Readonly<{
  environments: readonly RunStartEnvironmentV1[];
  scope: WorkflowStartEnvironmentScope;
  recipientXWingPublicKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<string> {
  const plaintext = new TextEncoder().encode(JSON.stringify(input.environments));
  try {
    return await sealMachineSecretGrantBoxV1({ plaintext, recipientXWingPublicKey: input.recipientXWingPublicKey,
      context: workflowStartEnvironmentContext(input.scope), randomBytes: input.randomBytes });
  } finally { plaintext.fill(0); }
}

export async function openWorkflowStartEnvironmentsV1(input: Readonly<{
  sealedContent: string;
  scope: WorkflowStartEnvironmentScope;
  recipientXWingSeed: Uint8Array;
}>): Promise<RunStartEnvironmentV1[] | null> {
  const plaintext = await openMachineSecretGrantBoxV1({ sealedContent: input.sealedContent,
    recipientXWingSeed: input.recipientXWingSeed, context: workflowStartEnvironmentContext(input.scope) });
  if (!plaintext) return null;
  try {
    return RunStartEnvironmentsV1Schema.safeParse(JSON.parse(new TextDecoder().decode(plaintext))).data ?? null;
  } catch { return null; }
  finally { plaintext.fill(0); }
}

export function projectRunStartEnvironmentSelectorV1(input: Readonly<{
  profileId?: string | null;
  secretReferenceOverlay?: z.infer<typeof SecretReferenceOverlayV1Schema>;
  environmentVariables?: Readonly<Record<string, string>>;
}>): RunStartEnvironmentV1['selection'] {
  const names = Object.keys(input.environmentVariables ?? {}).sort();
  return { ...(input.profileId ? { profileId: input.profileId } : {}),
    ...(input.secretReferenceOverlay ? { secretReferenceOverlay: input.secretReferenceOverlay } : {}),
    ...(names.length ? { environmentVariableNames: names } : {}) };
}

export function selectRunStartEnvironmentV1(environments: WorkflowRunSignInsV1['startEnvironments'],
  input: Parameters<typeof projectRunStartEnvironmentSelectorV1>[0]): RunStartEnvironmentV1 | undefined {
  const selection = projectRunStartEnvironmentSelectorV1(input);
  return Array.isArray(environments) ? environments.find(value => sameStrictJsonValue(value.selection, selection)) : undefined;
}

export const RunTeamConnectedAccountV1Schema = lazyZodSchema(() => z.strictObject({
  selection: RequesterRunTeamCredentialSelectionV1Schema,
  payload: TeamCredentialDirectMaterialPayloadV1Schema,
}).check(z.superRefine(({ selection, payload }, ctx) => {
  if (selection.teamId !== payload.teamId || selection.use.resourceId !== payload.resourceId
    || selection.resourceRevision !== payload.resourceRevision) {
    ctx.addIssue({ code: 'custom', path: ['payload'], message: 'Shared credential differs from the selected resource' });
  }
})));
export type RunTeamConnectedAccountV1 = z.infer<typeof RunTeamConnectedAccountV1Schema>;

export const RunTeamModelV1Schema = lazyZodSchema(() => z.strictObject({
  selection: TeamCredentialProviderModelSelectionV1Schema,
  payload: TeamCredentialDirectMaterialPayloadV1Schema,
  /** What the Home left open under the lender's rules when it opened this model. */
  directAdmission: SessionTeamCredentialProviderModelSelectionV1Schema.shape.directAdmission,
}).check(z.superRefine(({ selection, payload }, ctx) => {
  if (selection.teamId !== payload.teamId || selection.resourceId !== payload.resourceId
    || selection.expectedResourceRevision !== payload.resourceRevision) {
    ctx.addIssue({ code: 'custom', path: ['payload'], message: 'Shared model differs from the selected resource' });
  }
})));
export type RunTeamModelV1 = z.infer<typeof RunTeamModelV1Schema>;

/**
 * The connected accounts an encrypted guest's device lends one Run: those its steps name, and the guest's default for
 * each Agent they name. No device is there when a step starts, so they are kept with the Run key until the Run ends.
 */
const SessionStartRulesSchema: z.ZodMiniType<OpenedActionTriggerV1[]> = lazyZodSchema(() => z.array(OpenedActionTriggerV1Schema));

export const WorkflowRunSignInsV1Schema = lazyZodSchema(() => z.strictObject({
  defaultsByAgentTargetKey: z.record(z.string(), ConnectedServiceBindingsV2Schema),
  codingPromptBehaviorV1: z.optional(CodingPromptBehaviorV1Schema),
  /** The selected account of each named Pool. Team picks keep only their typed model selections. */
  pools: z.optional(z.array(z.union([
    z.strictObject({ ...QualifiedConnectedAccountGroupRefSchema.shape, accountId: z.string().check(z.minLength(1)) }),
    z.strictObject({ ...QualifiedConnectedAccountGroupRefSchema.shape, poolName: z.string().check(z.minLength(1)),
      models: z.array(z.strictObject({
        agentTargetKey: z.string().check(z.minLength(1)),
        requestedModelId: z.optional(z.string().check(z.minLength(1))),
        selection: TeamCredentialProviderModelSelectionV1Schema,
      })),
    }),
    /** No account in this Pool can be used, so a step that names it stops with that reason. */
    z.strictObject({ ...QualifiedConnectedAccountGroupRefSchema.shape, emptyPoolName: z.string().check(z.minLength(1)) }),
  ]))),
  accounts: z.array(z.strictObject({
    account: asProtocolZod(QualifiedConnectedAccountRefSchema),
    content: z.union([
      ConnectedServiceSessionGrantContentV1Schema,
      /** `label`: the account's own name, to say which one it was. */
      z.strictObject({ refusal: refusalSchema, label: z.optional(z.string()) }),
    ]),
  })),
  teamConnectedAccount: z.optional(RunTeamConnectedAccountV1Schema),
  /** The shared model the guest chose for this one detached start, opened by their own device. */
  teamModel: z.optional(RunTeamModelV1Schema),
  /** The Direct Team models the steps of one guest Workflow name, opened by the guest's own device at its Start. */
  teamModels: z.optional(z.array(RunTeamModelV1Schema)),
  /** Roles read by the requester and lent in a sealed plain Restricted Workflow start. */
  workflowRoles: z.optional(RequesterRolesV1Schema as z.ZodMiniType<RequesterRolesV1>),
  /** Defaults read by the requester for this scoped detached start. */
  managedDefaults: z.optional(ManagedSessionDefaultsContextV1Schema),
  /** The person's own Agents this Run names, for a start they make themselves. A saved start holds none. */
  ownAgents: z.optional(z.array(RunOwnAgentV1Schema)),
  /** A detached Review keeps the requesting App's opaque runner choice for the next press. */
  reviewChoicesReceipt: z.optional(z.base64()),
  /** Workflow starts retain an installation-sealed box. Detached starts use the in-memory envelope. */
  startEnvironments: z.optional(z.union([z.string().check(z.base64()), RunStartEnvironmentsV1Schema])),
  jobPresetWorkSettings: z.optional(WorkflowJobPresetWorkSettingsV1Schema),
  /** The requester’s Before rules from the press, inside the installation envelope. */
  sessionStartRules: z.optional(SessionStartRulesSchema),
  /** The Provider connections the steps' models name, and no other. Each names its keys by reference only. */
  providers: z.optional(z.array(z.strictObject({
    connectionId: ProviderConnectionIdSchema,
    content: z.union([RunProviderConnectionV1Schema, z.strictObject({ refusal: z.union([ProviderErrorCodeV1Schema, z.literal('placement_cannot_use_provider')]), label: z.optional(z.string()) })]),
  }))),
  /** Their keys, lent like the accounts. */
  providerKeys: z.optional(z.array(RunProviderKeyV1Schema)),
  /** Selected start content, visible only inside the admitted installation's envelope. */
  startContent: z.optional(z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('direct'), content: RestrictedRunStartContentV1Schema }),
    z.strictObject({ kind: z.literal('keep_saved') }),
    z.strictObject({ kind: z.literal('workflow'), skillFiles: z.optional(z.array(StartSkillV1Schema)), steps: z.array(z.strictObject({
      leafPath: z.array(z.string().check(z.minLength(1))).check(z.minLength(1)),
      content: RestrictedRunStartContentV1Schema,
      skillFileIndices: z.optional(z.array(z.number().check(z.int(), z.nonnegative()))),
    })) }),
  ])),
  /** Only the kinds of requester content that could not come along. */
  startContentOmissions: z.optional(RunStartContentOmissionsV1Schema),
}));
export type WorkflowRunSignInsV1 = Readonly<z.infer<typeof WorkflowRunSignInsV1Schema>>;

export type LentRunConnectedAccountV1 = WorkflowRunSignInsV1['accounts'][number] & Readonly<{ credentialRevision: string | null }>;

type CredentialSnapshot = QualifiedConnectedAccountCredentialSnapshotV4;
type CredentialMaterial = Readonly<{
  snapshot: Extract<CredentialSnapshot, { revisionSemantics: 'revisioned' }> & Readonly<{ authenticationModeId: string }>;
  credential: QualifiedConnectedAccountCredentialPayloadV1;
}>;

/** Read and project one picked account for a Run or Session, using the requester's readers. */
export async function lendRunConnectedAccountV1<Material extends CredentialMaterial>(
  account: QualifiedConnectedAccountRef,
  input: Readonly<{
    readCredential(observe: (snapshot: CredentialSnapshot) => void): Promise<Material | null>;
    readAuthenticationMode(id: string): Parameters<typeof resolveConnectedAccountExportDeclarationV1>[0] | null | undefined;
    readConfiguration(material: Material): Promise<Parameters<typeof projectConnectedServiceSessionGrantContentV1>[0]['configuration']>;
    ownMachine: boolean;
    restrictedWorkflow?: boolean;
    nowMs: () => number;
  }>,
): Promise<LentRunConnectedAccountV1> {
  let label = account.accountId;
  let credentialRevision: string | null = null;
  const observe = (snapshot: CredentialSnapshot) => {
    if (!sameQualifiedConnectedAccountRef(snapshot.ref, account)) return;
    label = snapshot.metadata.displayName?.trim() || label;
    if (snapshot.revisionSemantics === 'revisioned') credentialRevision = snapshot.credentialRevision;
  };
  const refuse = (refusal: z.infer<typeof refusalSchema>): LentRunConnectedAccountV1 =>
    ({ account, credentialRevision, content: { refusal, label } });
  try {
    const material = await input.readCredential(observe);
    if (!material) return refuse('connected_service_credential_reconnect_required');
    const { snapshot, credential } = material;
    const mode = input.readAuthenticationMode(snapshot.authenticationModeId);
    if (!mode) return refuse('connected_service_credential_reconnect_required');
    const declaration = resolveConnectedAccountExportDeclarationV1(mode, snapshot.metadata.kind);
    // A Restricted Workflow may take a static key to a colleague's Machine. Renewable sign-ins stay with their owner.
    if (input.restrictedWorkflow && !input.ownMachine && (snapshot.metadata.kind === 'oauth' || declaration.accessOnlyExport)) {
      return refuse(CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED);
    }
    const lent = projectConnectedServiceSessionGrantContentV1({
      ...declaration,
      authenticationModeId: snapshot.authenticationModeId, credentialRevision: snapshot.credentialRevision,
      credential, configuration: await input.readConfiguration(material), nowMs: input.nowMs(), ownMachine: input.ownMachine,
    });
    return lent.ok ? { account, credentialRevision, content: lent.content } : refuse(lent.code);
  } catch (error) {
    if (error instanceof QualifiedConnectedAccountCredentialSecretUnavailableError
      || error instanceof BuiltInLegacyConnectedServiceCompatibilityError && error.code === 'connected_service_credential_invalid'
      || error instanceof QualifiedConnectedAccountMaterialError && (
        error.code === 'credential_snapshot_unfenced' || error.code === 'credential_authentication_mode_unavailable'
        || error.code === 'credential_content_unavailable' || error.code === 'configuration_content_unavailable'
        || error.code === 'credential_snapshot_revision_mismatch')) {
      return refuse('connected_service_credential_reconnect_required');
    }
    throw error;
  }
}

export function withWorkflowRunPermissionDefaultsV1(signIns: WorkflowRunSignInsV1 | undefined,
  agentTargetKeys: ReadonlySet<string>, settings: Readonly<Record<string, string>> | undefined): WorkflowRunSignInsV1 | undefined {
  if (!settings) return signIns;
  const modes = [...agentTargetKeys].flatMap(key => {
    const saved = settings[key];
    const permission = saved === undefined ? null : parseAgentPermissionIntentV1Alias(saved);
    return permission ? [[key, permission] as const] : [];
  });
  if (!modes.length) return signIns;
  return { defaultsByAgentTargetKey: {}, accounts: [], ...signIns, managedDefaults: {
    ...signIns?.managedDefaults, memberDefaults: {
      ...signIns?.managedDefaults?.memberDefaults, permissionModeByAgentTargetKey: Object.fromEntries(modes),
    },
  } };
}

export const WorkflowRunProviderSignInsV1Schema = lazyZodSchema(() => z.strictObject({
  providers: WorkflowRunSignInsV1Schema.shape.providers,
  providerKeys: WorkflowRunSignInsV1Schema.shape.providerKeys,
}));
export type WorkflowRunProviderSignInsV1 = z.infer<typeof WorkflowRunProviderSignInsV1Schema>;

export type WorkflowSignInNeeds = Readonly<{
  agentTargets: ReadonlyMap<string, AgentExecutionTargetV1>;
  /** A target absent from this map requests its whole default selection. */
  defaultServiceIdsByAgentTargetKey?: ReadonlyMap<string, ReadonlySet<string>>;
  connectedServices: readonly ConnectedServiceBindingsV2[];
  fixedReadAccounts?: readonly QualifiedConnectedAccountRef[];
  providerConnectionIds: ReadonlySet<ProviderConnectionId>;
  roleIds: ReadonlySet<string>;
}>;

/** A background Run brings the sign-ins it names. A named Provider replaces an unasked Agent default. */
export function readBackgroundRunSignInNeedsV1(input: unknown): WorkflowSignInNeeds {
  const { sessionId, modelSelection, teamCredentialModel } = readRecord(input);
  const choice = readRunConnectedServiceSelectionV1(input);
  const model = PersonalSessionModelRefSchema.safeParse(modelSelection);
  const provider = model.success ? readSessionModelRefProviderConnectionId(model.data) : null;
  const providerConnectionIds = new Set(provider ? [provider] : []);
  const defaultServiceIds = choice.ok ? choice.defaultServiceIds : [];
  const wantsAllDefaults = choice.ok && choice.bindings === undefined && !provider
    && !TeamCredentialProviderModelSelectionV1Schema.safeParse(teamCredentialModel).success
    && (!sessionId || startsRunOnAgentDefaultAccountV1(EXECUTION_RUN_START_ACTION_ID_V1, input));
  const agent = defaultServiceIds.length > 0 || wantsAllDefaults ? readBackgroundRunAgentTargetV1(input) : null;
  return {
    connectedServices: choice.ok && choice.bindings ? [choice.bindings] : [],
    providerConnectionIds, roleIds: new Set(),
    agentTargets: agent ? new Map([[agent.key, agent.target]]) : new Map(),
    ...(agent && defaultServiceIds.length > 0
      ? { defaultServiceIdsByAgentTargetKey: new Map([[agent.key, new Set(defaultServiceIds)]]) } : {}),
  };
}

/** The own Agent to send along with this background Run. */
export function listBackgroundRunOwnAgentTargetsV1(input: unknown): readonly AgentExecutionTargetV1[] {
  const agent = readBackgroundRunAgentTargetV1(input);
  return agent ? [agent.target] : [];
}

/** The person's own Agent this target names, as their device sent it. */
export function selectRunOwnAgentV1(ownAgents: WorkflowRunSignInsV1['ownAgents'], agentTarget: AgentExecutionTargetV1 | null | undefined): RunOwnAgentV1 | undefined {
  return agentTarget?.definitionId ? ownAgents?.find(({ definition }) => definition.id === agentTarget.definitionId) : undefined;
}

export function withRunOwnAgentsV1(signIns: WorkflowRunSignInsV1 | undefined, ownAgents: readonly RunOwnAgentV1[]): WorkflowRunSignInsV1 | undefined {
  return ownAgents.length === 0 ? signIns : { defaultsByAgentTargetKey: {}, accounts: [], ...signIns, ownAgents: [...ownAgents] };
}

/** Why this Run can't start with its accounts, or null. Nothing runs without an account it was given. */
export function readBackgroundRunSignInRefusalV1(input: unknown, signIns: WorkflowRunSignInsV1 | undefined): Exclude<ReturnType<typeof selectWorkflowStepSignInGrantsV1>, { ok: true }> | null {
  const { connectedServices, agentTargets, defaultServiceIdsByAgentTargetKey } = readBackgroundRunSignInNeedsV1(input);
  const defaults = [...agentTargets.keys()].flatMap(key => {
    const choice = selectRunDefaultServicesV1(signIns?.defaultsByAgentTargetKey[key], defaultServiceIdsByAgentTargetKey?.get(key));
    return choice ? [choice] : [];
  });
  for (const choice of [...connectedServices, ...defaults]) {
    const lent = selectWorkflowStepSignInGrantsV1(signIns, choice);
    if (!lent.ok) return lent;
  }
  return null;
}

/** Limit this request to the services it asked to default before opening their accounts. */
function selectRunDefaultServicesV1(bindings: ConnectedServiceBindingsV2 | undefined,
  serviceIds: ReadonlySet<string> | undefined): ConnectedServiceBindingsV2 | undefined {
  if (!bindings || !serviceIds) return bindings;
  const selected = Object.entries(bindings.bindingsByServiceId).filter(([id]) => serviceIds.has(id));
  return selected.length > 0 ? { v: 2, bindingsByServiceId: Object.fromEntries(selected) } : undefined;
}

/** Start with the requested accounts, resolving their pools from the requester's lent material. */
export function readBackgroundRunAccountsV1(run: Readonly<{ agentTargetKey: string; connectedServices?: ConnectedServiceBindingsV2 | null;
  connectedServicesDefaultServiceIds?: readonly string[] }>, signIns: WorkflowRunSignInsV1 | undefined): ConnectedServiceBindingsV2 | null | undefined {
  if (!signIns || run.connectedServices === null) return run.connectedServices;
  const named = run.connectedServicesDefaultServiceIds?.length ? new Set(run.connectedServicesDefaultServiceIds) : undefined;
  const defaults = (named || run.connectedServices === undefined)
    ? selectRunDefaultServicesV1(signIns.defaultsByAgentTargetKey[run.agentTargetKey], named) : undefined;
  const chosen = defaults && run.connectedServices ? { v: 2 as const,
    bindingsByServiceId: { ...defaults.bindingsByServiceId, ...run.connectedServices.bindingsByServiceId } } : run.connectedServices ?? defaults;
  return chosen && replaceWorkflowRunPoolsV1(chosen, signIns.pools);
}

/** An account bound to the requester's Machine stops a pressed Workflow before dispatch. */
export function readPressedWorkflowOwnMachineRefusalV1(signIns: WorkflowRunSignInsV1 | undefined): ActionExecuteFailure | undefined {
  for (const { account, content } of signIns?.accounts ?? []) {
    if ('refusal' in content && content.refusal === CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED) {
      return { ok: false, errorCode: content.refusal, error: CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE,
        details: { service: account.service, accountName: content.label ?? account.accountId }, effectAttempted: false };
    }
  }
  return undefined;
}

/** Which account a step was stopped for, by its own name. */
export function describeWorkflowStepSignInRefusalV1({ code, label }: Readonly<{ code: string; label?: string }>): string {
  if (code === CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED) return CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE;
  if (code === POOL_WITHOUT_ACCOUNT && label) return describePoolWithoutAccountV1(label);
  return label ? `Connected account: ${label}` : code;
}

/** Which Provider connection or key a step was stopped for, by its own name. */
export function describeWorkflowStepProviderRefusalV1({ code, label }: Readonly<{ code: string; label?: string }>): string {
  return label ? `Provider connection: ${label}` : code;
}

/** The name either sentence above gives, for the App to say what to do about it. */
export function readWorkflowStepRefusedNameV1(recordedMessage: string | undefined): string | null {
  if (!recordedMessage) return null;
  return /^(?:Connected account|Provider connection): (.+)$/su.exec(recordedMessage)?.[1]
    ?? /^(?:The pool|Choose a Team model for the pool|You no longer have access to the shared account in the pool|The shared account in the pool|The Team model) \u201C(.+)\u201D(?=[. ]|$)/su.exec(recordedMessage)?.[1]
    ?? /^\u201C(.+)\u201D \u00B7 /su.exec(recordedMessage)?.[1]
    ?? null;
}

type WorkflowRunPoolAccounts = NonNullable<WorkflowRunSignInsV1['pools']>;

type PersonalWorkflowRunPoolAccount = Extract<WorkflowRunPoolAccounts[number], { accountId: string }>;
type SharedWorkflowRunPoolAccount = Extract<WorkflowRunPoolAccounts[number], { poolName: string }>;

type WorkflowRunPoolSelection = Readonly<{
  personal: PersonalWorkflowRunPoolAccount[];
  shared: Array<QualifiedConnectedAccountGroupRef & Extract<ActiveConnectedAccountPoolMemberV4, { kind: 'shared' }>>;
  empty: Extract<WorkflowRunPoolAccounts[number], { emptyPoolName: string }>[];
}>;

/** The active account of every selected Pool, read once, and the Pools without one. Only a Pool that isn't there is omitted. */
export async function readWorkflowRunPoolAccountsV1(choices: Iterable<ConnectedServiceBindingsV2>,
  readPoolMember: (pool: QualifiedConnectedAccountGroupRef) => Promise<ConnectedAccountPoolStartMemberV4 | null>): Promise<WorkflowRunPoolSelection> {
  const named = new Map([...choices].flatMap(({ bindingsByServiceId }) => Object.entries(bindingsByServiceId).flatMap(([serviceId, binding]) => {
    const service = parseQualifiedPluginContributionKey(serviceId);
    return service && binding.source === 'connected' && binding.selection === 'group' ? [[`${serviceId} ${binding.groupId}`,
      { service: { pluginId: service.pluginId, localId: service.localId }, groupId: binding.groupId }] as const] : [];
  })));
  const pools: WorkflowRunPoolSelection = { personal: [], shared: [], empty: [] };
  for (const pool of named.values()) {
    const member = await readPoolMember(pool);
    if (member?.kind === 'personal') pools.personal.push({ ...pool, accountId: member.accountId });
    if (member?.kind === 'shared') pools.shared.push({ ...pool, ...member });
    if (member?.kind === 'empty') pools.empty.push({ ...pool, emptyPoolName: member.poolName });
  }
  return pools;
}

function describeSharedPoolRunSignInRefusal(poolName: string): string {
  return `The pool “${poolName}” is using an account that somebody shares with you, and this start can't use it. Choose one of your own accounts.`;
}

export function createPoolWithoutAccountRefusalV1(poolName: string) {
  return createActionExecuteFailureError({ ok: false, errorCode: POOL_WITHOUT_ACCOUNT, error: describePoolWithoutAccountV1(poolName),
    details: { poolName }, effectAttempted: false });
}

export const CONNECTED_ACCOUNT_NOT_LENDABLE = 'connected_account_not_lendable';

function sharedPoolRunSignInFailure(poolName: string): ActionExecuteFailure {
  return {
    ok: false,
    errorCode: CONNECTED_ACCOUNT_NOT_LENDABLE,
    error: describeSharedPoolRunSignInRefusal(poolName),
    details: { poolName },
    effectAttempted: false,
  };
}

/** Restricted starts without a signed model cannot use an implicitly selected shared Pool. */
export async function readRestrictedWorkflowSignInChoicesV1<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (isActionExecuteFailure(error) && error.errorCode === CONNECTED_ACCOUNT_NOT_LENDABLE) {
      throw createRestrictedWorkflowUnsealedAccountRefusalV1();
    }
    throw error;
  }
}

export function createRestrictedWorkflowUnsealedAccountRefusalV1(service?: QualifiedConnectedAccountRef['service']) {
  return createActionExecuteFailureError({ ok: false, errorCode: 'hosted_worker_use_not_allowed',
    error: 'Choose your own computer with Full access to use this sign-in.', ...(service ? { details: { service } } : {}), effectAttempted: false });
}

export function createSharedPoolRunSignInRefusalV1(poolName: string) {
  return createActionExecuteFailureError(sharedPoolRunSignInFailure(poolName));
}

/** A start's model catalog can return or throw its own typed refusal. Attach the pool that supplied the account. */
export async function resolveSharedPoolStartModelV1<T>(
  poolName: string,
  select: () => Promise<T | ActionExecuteFailure>,
): Promise<T | ActionExecuteFailure> {
  const selected = await select().catch((error: unknown) => {
    if (!isActionExecuteFailure(error)) throw error;
    return error;
  });
  return isActionExecuteFailure(selected) ? nameSharedPoolStartFailureV1(poolName, selected) : selected;
}

export function nameSharedPoolStartFailureV1(poolName: string, selected: ActionExecuteFailure): ActionExecuteFailure {
  const { errorCode, error } = selected;
  const message = errorCode === 'connected_account_not_lendable' ? describeSharedPoolRunSignInRefusal(poolName)
    : errorCode === 'team_credential_model_selection_required' ? `Choose a Team model for the pool “${poolName}”.`
    : readTeamCredentialRefusalCodeV1(errorCode) === 'access_removed' ? `You no longer have access to the shared account in the pool “${poolName}”.`
    : error === errorCode ? `The shared account in the pool “${poolName}” is unavailable.` : `“${poolName}” · ${error}`;
  return { ...selected, error: message, details: { ...readRecord(selected.details), poolName } };
}

/** The same choice with each Pool replaced by the account it used when the Run started. */
export function replaceWorkflowRunPoolsV1(connectedServices: ConnectedServiceBindingsV2, pools: WorkflowRunSignInsV1['pools']): ConnectedServiceBindingsV2 {
  return { v: 2, bindingsByServiceId: Object.fromEntries(Object.entries(connectedServices.bindingsByServiceId).map(([serviceId, binding]) => {
    const pool = readBoundWorkflowPool(serviceId, binding, pools);
    return [serviceId, pool && 'accountId' in pool
      ? { source: 'connected' as const, selection: 'profile' as const, profileId: pool.accountId } : binding];
  })) };
}

function readBoundWorkflowPool<T extends QualifiedConnectedAccountGroupRef>(serviceId: string,
  binding: ConnectedServiceBindingsV2['bindingsByServiceId'][string], pools: readonly T[] | undefined): T | undefined {
  if (binding.source !== 'connected' || binding.selection !== 'group') return undefined;
  return pools?.find(pool => pool.groupId === binding.groupId && buildQualifiedPluginContributionKey(pool.service) === serviceId);
}

export type WorkflowPoolModelChoiceV1 = Readonly<{
  agentTarget: AgentExecutionTargetV1;
  connectedServices?: ConnectedServiceBindingsV2 | null;
  defaultServiceIds?: ReadonlySet<string>;
  useAgentDefault: boolean;
  modelRef?: SessionModelRef;
  teamCredentialModel?: TeamCredentialProviderModelSelectionV1;
}>;

/** The signed Workflow carrier identifies the lent model without pinning a mutable resource revision. */
export function readWorkflowLentBrokeredModelReferenceV1(
  selection: TeamCredentialProviderModelSelectionV1 | null | undefined,
): BrokeredWorkflowTeamModelSelectionV1 | undefined {
  if (!selection || selection.deliveryMode !== 'brokered') return undefined;
  const { expectedResourceRevision: _expectedResourceRevision, nativeDelivery: _nativeDelivery, ...reference } = selection;
  return BrokeredWorkflowTeamModelSelectionV1Schema.parse(reference);
}

function readWorkflowChoiceTeamModel({ modelRef, teamCredentialModel }: WorkflowPoolModelChoiceV1): TeamCredentialProviderModelSelectionV1 | undefined {
  return teamCredentialModel ?? (modelRef && 'source' in modelRef && modelRef.source === 'team_resource'
    ? readTeamCredentialProviderModelSelection({ modelSelection: { v: 2, ref: modelRef, updatedAt: 0 } }) ?? undefined : undefined);
}

export function describeUnavailableWorkflowTeamModelV1(modelId: string): string {
  return `The Team model “${modelId}” is unavailable for this step.`;
}

/**
 * The Direct Team models a guest's device opens at the Start of a Workflow on another person's Restricted computer.
 * A native sign-in, which no Session there takes either, and a personal loan refuse the Start with the step's own reason.
 */
export function readGuestWorkflowDirectModelsV1(choices: readonly WorkflowPoolModelChoiceV1[]): DirectWorkflowTeamModelSelectionV1[] {
  const result: DirectWorkflowTeamModelSelectionV1[] = [];
  for (const choice of choices) {
    const selection = readWorkflowChoiceTeamModel(choice);
    if (!selection || selection.deliveryMode === 'brokered') continue;
    const direct = WorkflowTeamModelSelectionV1Schema.safeParse(selection).data;
    if (direct?.deliveryMode !== 'direct') {
      throw createActionExecuteFailureError({ ok: false, errorCode: 'team_credential_provider_binding_unavailable',
        error: describeUnavailableWorkflowTeamModelV1(selection.modelId), effectAttempted: false });
    }
    if (!result.some(candidate => sameStrictJsonValue(candidate, direct))) result.push(direct);
  }
  return result;
}

/** The Team model one step names, as the Start confirmed it: a brokered reference, or a Direct choice with its opened key. */
export function readWorkflowStepTeamModelV1(
  selection: TeamCredentialProviderModelSelectionV1 | null | undefined,
  signIns: Pick<WorkflowRunSignInsV1, 'teamModels'> | undefined,
): Readonly<{ model: WorkflowTeamModelSelectionV1; payload?: RunTeamModelV1['payload'] }> | undefined {
  const brokered = readWorkflowLentBrokeredModelReferenceV1(selection);
  if (brokered) return { model: brokered };
  const direct = WorkflowTeamModelSelectionV1Schema.safeParse(selection).data;
  const opened = direct && signIns?.teamModels?.find(candidate => sameStrictJsonValue(candidate.selection, direct));
  return direct && opened ? { model: direct, payload: opened.payload } : undefined;
}

/** Exact brokered models the requester lends to the signed Workflow start. */
export function readWorkflowLentBrokeredModelsV1(
  choices: readonly WorkflowPoolModelChoiceV1[],
  pools?: WorkflowRunSignInsV1['pools'],
): BrokeredWorkflowTeamModelSelectionV1[] {
  const result: BrokeredWorkflowTeamModelSelectionV1[] = [];
  const add = (selection: TeamCredentialProviderModelSelectionV1 | null | undefined) => {
    const reference = readWorkflowLentBrokeredModelReferenceV1(selection);
    if (reference && !result.some(candidate => sameStrictJsonValue(candidate, reference))) result.push(reference);
  };
  for (const choice of choices) add(readWorkflowChoiceTeamModel(choice));
  for (const pool of pools ?? []) {
    if (!('models' in pool)) continue;
    for (const { selection } of pool.models) {
      if (selection.deliveryMode !== 'brokered') throw createActionExecuteFailureError(sharedPoolRunSignInFailure(pool.poolName));
      add(selection);
    }
  }
  return result;
}

type WorkflowPoolStepChoice = Pick<WorkflowPoolModelChoiceV1, 'connectedServices' | 'modelRef' | 'teamCredentialModel'> & Readonly<{
  agentTarget?: AgentExecutionTargetV1 | null;
  modelId?: string;
}>;

function readBoundWorkflowPools<T extends QualifiedConnectedAccountGroupRef>(
  services: WorkflowPoolStepChoice['connectedServices'], pools: readonly T[],
): T[] {
  return Object.entries(services?.bindingsByServiceId ?? {}).flatMap(([serviceId, binding]) => {
    const pool = readBoundWorkflowPool(serviceId, binding, pools);
    return pool ? [pool] : [];
  });
}

function hasWorkflowStepProvider({ modelRef, teamCredentialModel }: WorkflowPoolStepChoice): boolean {
  return Boolean(teamCredentialModel || modelRef && (readSessionModelRefProviderConnectionId(modelRef)
    || 'source' in modelRef && modelRef.source === 'team_resource'));
}

/** Resolve selected pools with the start model selector while the requester's sign-ins are available. */
export async function resolveWorkflowRunPoolSignInsV1(input: Readonly<{
  choices: Iterable<ConnectedServiceBindingsV2>;
  poolModelChoices?: readonly WorkflowPoolModelChoiceV1[];
  defaultsByAgentTargetKey: Readonly<Record<string, ConnectedServiceBindingsV2>>;
  readPoolMember: Parameters<typeof readWorkflowRunPoolAccountsV1>[1];
  selectBorrowedPoolModel: (credential: Extract<ActiveConnectedAccountPoolMemberV4, { kind: 'shared' }>['teamCredential'],
    agent: Readonly<{ key: string; target: AgentExecutionTargetV1 }>, modelId?: string) =>
      Promise<TeamCredentialProviderModelSelectionV1 | ActionExecuteFailure>;
}>): Promise<Readonly<{ pools: WorkflowRunPoolAccounts; personal: PersonalWorkflowRunPoolAccount[] }>> {
  const { personal, shared, empty } = await readWorkflowRunPoolAccountsV1(input.choices, input.readPoolMember);
  const [firstShared] = shared;
  if (!firstShared) return { pools: [...personal, ...empty], personal };
  if (!input.poolModelChoices) throw createSharedPoolRunSignInRefusalV1(firstShared.poolName);
  const candidates = shared.map(pool => ({ ...pool, models: [] as SharedWorkflowRunPoolAccount['models'] }));
  for (const choice of input.poolModelChoices) {
    const key = buildBackendTargetKeyV2(choice.agentTarget);
    const defaults = choice.useAgentDefault || choice.defaultServiceIds?.size
      ? selectRunDefaultServicesV1(input.defaultsByAgentTargetKey[key], choice.defaultServiceIds) : undefined;
    const services = defaults && choice.connectedServices ? { v: 2 as const,
      bindingsByServiceId: { ...defaults.bindingsByServiceId, ...choice.connectedServices.bindingsByServiceId } }
      : choice.connectedServices === undefined ? defaults : choice.connectedServices;
    const matches = readBoundWorkflowPools(services, candidates);
    const [pool] = matches;
    if (!pool) continue;
    if (matches.length > 1 || hasWorkflowStepProvider(choice)) throw createSharedPoolRunSignInRefusalV1(pool.poolName);
    const requestedModelId = choice.modelRef?.modelId;
    if (pool.models.some(candidate => candidate.agentTargetKey === key && candidate.requestedModelId === requestedModelId)) continue;
    const selection = await resolveSharedPoolStartModelV1(pool.poolName,
      () => input.selectBorrowedPoolModel(pool.teamCredential, { key, target: choice.agentTarget }, requestedModelId));
    if (isActionExecuteFailure(selection)) throw createActionExecuteFailureError(selection);
    pool.models.push({ agentTargetKey: key, ...(requestedModelId ? { requestedModelId } : {}), selection });
  }
  return { pools: [...personal, ...candidates.map(({ service, groupId, poolName, models }) => ({ service, groupId, poolName, models })), ...empty], personal };
}

export function projectWorkflowStepPoolSignInV1(signIns: Pick<WorkflowRunSignInsV1, 'pools'> | undefined, choice: WorkflowPoolStepChoice):
  Readonly<{ ok: true; connectedServices: WorkflowPoolStepChoice['connectedServices'];
    teamCredentialModel?: TeamCredentialProviderModelSelectionV1; poolName?: string; sharedPoolServiceId?: string }> | ActionExecuteFailure {
  const { connectedServices, teamCredentialModel, agentTarget } = choice;
  if (!connectedServices) return { ok: true, connectedServices, teamCredentialModel };
  const pools = signIns?.pools?.filter(pool => 'poolName' in pool) ?? [];
  const matches = readBoundWorkflowPools(connectedServices, pools);
  const [pool] = matches;
  if (!pool) return { ok: true, connectedServices: replaceWorkflowRunPoolsV1(connectedServices, signIns?.pools), teamCredentialModel };
  const requestedModelId = choice.modelRef?.modelId ?? choice.modelId;
  const selection = matches.length === 1 && !hasWorkflowStepProvider(choice) && agentTarget
    ? pool.models.find(candidate => backendTargetKeysMatch(agentTarget, candidate.agentTargetKey)
      && candidate.requestedModelId === requestedModelId)?.selection : undefined;
  if (!selection || !agentTarget || !backendTargetKeysMatch(agentTarget, selection.agentTargetKey)) {
    return sharedPoolRunSignInFailure(pool.poolName);
  }
  const bindingsByServiceId = Object.fromEntries(Object.entries(connectedServices.bindingsByServiceId)
    .filter(([serviceId, binding]) => !readBoundWorkflowPool(serviceId, binding, [pool])));
  return { ok: true, connectedServices: replaceWorkflowRunPoolsV1({ v: 2, bindingsByServiceId }, signIns?.pools),
    teamCredentialModel: selection, poolName: pool.poolName, sharedPoolServiceId: buildQualifiedPluginContributionKey(pool.service) };
}

/** The step borrows an Agent's default only when neither its account choice nor its model supplies the sign-in. */
export function readWorkflowStepDefaultAccountAgentV1({ agentTarget, connectedServices, modelRef }: Readonly<{
  agentTarget?: AgentExecutionTargetV1 | null; connectedServices?: unknown; modelRef?: SessionModelRef;
}>): AgentExecutionTargetV1 | undefined {
  if (connectedServices !== undefined || (modelRef && (readSessionModelRefProviderConnectionId(modelRef)
    || ('source' in modelRef && modelRef.source === 'team_resource')))) return undefined;
  return agentTarget ?? undefined;
}

/**
 * The accounts a step's Agent starts with: those the step names or, where it names none, the person's default for its Agent.
 * A model of the person's own Provider is that Agent's sign-in.
 */
export function readWorkflowStepAccountsV1(selection: Readonly<{ agentTarget?: AgentExecutionTargetV1 | null; connectedServices?: ConnectedServiceBindingsV2 | null;
  modelSelection?: SessionModelSelection | null; teamCredentialBindings?: Parameters<typeof readAuthoredSessionModelSelection>[0]['teamCredentialBindings'] }>,
  signIns: Pick<WorkflowRunSignInsV1, 'defaultsByAgentTargetKey'> | undefined): ConnectedServiceBindingsV2 | null | undefined {
  const agent = readWorkflowStepDefaultAccountAgentV1({ ...selection, modelRef: readAuthoredSessionModelSelection(selection)?.ref });
  return agent ? signIns?.defaultsByAgentTargetKey[buildBackendTargetKeyV2(agent)] : selection.connectedServices;
}

/** The accounts named by these choices, each once. A Team account is carried by its model selection. */
export function listWorkflowRunLentAccountsV1(
  choices: Iterable<ConnectedServiceBindingsV2>,
  pools?: WorkflowRunSignInsV1['pools'],
  fixedReadAccounts?: readonly QualifiedConnectedAccountRef[],
): QualifiedConnectedAccountRef[] {
  const accounts: QualifiedConnectedAccountRef[] = [];
  for (const account of fixedReadAccounts ?? []) {
    if (!accounts.some(known => sameQualifiedConnectedAccountRef(known, account))) accounts.push(account);
  }
  for (const connectedServices of choices) {
    for (const credential of readChosenAccounts(replaceWorkflowRunPoolsV1(connectedServices, pools))) {
      if (!credential) continue;
      const { service, accountId } = credential;
      if (!accounts.some(known => sameQualifiedConnectedAccountRef(known, { service, accountId }))) accounts.push({ service, accountId });
    }
  }
  return accounts;
}

/** Each chosen account; null where the choice isn't one account of the person. The computer's own login is no choice. */
function readChosenAccounts(connectedServices: ConnectedServiceBindingsV2) {
  return Object.entries(connectedServices.bindingsByServiceId).flatMap(([serviceId, binding]) => binding.source === 'native' ? []
    : [readRestrictedSpawnConnectedServiceSelectionV1({ connectedServices: { v: 2, bindingsByServiceId: { [serviceId]: binding } } })?.[0]?.credential ?? null]);
}

/** Refuse an empty selected pool for every runner and require saved grants when that runner needs them. */
export function selectWorkflowStepSignInGrantsV1(
  signIns: (Pick<WorkflowRunSignInsV1, 'pools'> & Partial<Pick<WorkflowRunSignInsV1, 'accounts'>>) | undefined,
  connectedServices: ConnectedServiceBindingsV2 | null | undefined,
  { requireSealedGrants = true }: Readonly<{ requireSealedGrants?: boolean }> = {},
):
  Readonly<{ ok: true; selected: RestrictedSpawnSelectedGrantV1[] }> | Readonly<{ ok: false; code: z.infer<typeof refusalSchema> | typeof POOL_WITHOUT_ACCOUNT; label?: string }> {
  const selected: RestrictedSpawnSelectedGrantV1[] = [];
  const [empty] = readBoundWorkflowPools(connectedServices, signIns?.pools?.filter(pool => 'emptyPoolName' in pool) ?? []);
  if (empty) return { ok: false, code: POOL_WITHOUT_ACCOUNT, label: empty.emptyPoolName };
  if (!requireSealedGrants) return { ok: true, selected };
  for (const credential of connectedServices ? readChosenAccounts(replaceWorkflowRunPoolsV1(connectedServices, signIns?.pools)) : []) {
    if (!credential) return { ok: false, code: 'connected_account_not_lendable' };
    const content = signIns?.accounts?.find(({ account }) => sameQualifiedConnectedAccountRef(account, credential))?.content;
    if (!content) return { ok: false, code: 'connected_account_not_lendable' };
    if ('refusal' in content) return { ok: false, code: content.refusal, ...(content.label ? { label: content.label } : {}) };
    selected.push({ credential, open: async () => content });
  }
  return { ok: true, selected };
}

/**
 * The Provider connection of one step on the computer that starts it, with its keys under the names a Session is granted
 * them. A connection or key that didn't come along stops the step with that reason; null when the step names none.
 */
export function selectWorkflowStepProviderV1(signIns: Pick<WorkflowRunSignInsV1, 'providers' | 'providerKeys'> | undefined,
  modelSelection: SessionModelSelection | null | undefined, computer: Parameters<typeof addressRunProviderConnectionV1>[1]):
  Readonly<{ ok: true; provider: SelectedProviderConnectionV1; keys: Readonly<Record<string, string>> }> | Readonly<{ ok: false; code: string; label?: string }> | null {
  const connectionId = modelSelection && readSessionModelSelectionProviderConnectionId(modelSelection);
  if (!connectionId) return null;
  const connection = signIns?.providers?.find(named => named.connectionId === connectionId)?.content;
  if (!connection) return { ok: false, code: 'placement_cannot_use_provider' };
  if ('refusal' in connection) return { ok: false, code: connection.refusal, ...(connection.label ? { label: connection.label } : {}) };
  const label = connection.catalog.connections[0]!.displayName;
  // The computer can't ask this person's Account which models it offered, so the picked one travels with it.
  const saved = connection.catalog.manualModelsByConnectionId[connectionId] ?? [];
  const provider = addressRunProviderConnectionV1({ ...connection, catalog: { ...connection.catalog, manualModelsByConnectionId: {
    [connectionId]: saved.some(({ id }) => id === modelSelection.ref.modelId) ? saved : [...saved, { id: modelSelection.ref.modelId, addedAt: 0 }] } } }, computer);
  if (!provider || provider.catalog.accountGrants.length + provider.catalog.machineGrants.length === 0) return { ok: false, code: 'provider_not_enabled_on_machine', label };
  const keys: Record<string, string> = {};
  for (const { name, ref } of listSelectedProviderSessionGrantsV1(provider)) {
    const key = signIns?.providerKeys?.find(held => held.ref === ref)?.content;
    if (!key || 'refusal' in key) return { ok: false, code: key?.refusal ?? 'provider_secret_unavailable', label: key?.label ?? label };
    keys[name] = key.value;
  }
  return { ok: true, provider, keys };
}

type WorkflowStartContent = Extract<NonNullable<WorkflowRunSignInsV1['startContent']>, { kind: 'workflow' }>;

/** Keep a copy of each Skill's files for the Workflow and put only its selected indices on each leaf. */
export function packWorkflowStartContentV1(steps: readonly Pick<WorkflowStartContent['steps'][number], 'leafPath' | 'content'>[]): WorkflowStartContent {
  const skillFiles: StartSkillV1[] = [];
  const indicesBySkill = new Map<string, number>();
  const packed = steps.map(({ leafPath, content: { startSkills, ...content } }) => {
    const skillFileIndices = startSkills?.map(skill => {
      const selected = content.skills?.find(item => item.skillId === skill.skillId);
      const key = JSON.stringify([skill.skillId, skill.sourceFolderName, selected?.digest ?? skill.files]);
      const existing = indicesBySkill.get(key);
      if (existing !== undefined) return existing;
      const index = skillFiles.push(skill) - 1;
      indicesBySkill.set(key, index);
      return index;
    });
    return { leafPath, content, ...(skillFileIndices?.length ? { skillFileIndices } : {}) };
  });
  return { kind: 'workflow', steps: packed, ...(skillFiles.length ? { skillFiles } : {}) };
}

/** Uses the admitted invocation, including the chain of nested Workflow calls. */
export function readWorkflowStepStartContentV1(signIns: WorkflowRunSignInsV1 | undefined,
  invocationPath: WorkflowProgressEnvelopeV1['invocationPath'] | undefined) {
  if (signIns?.startContent?.kind !== 'workflow' || !invocationPath) return undefined;
  const path = [...invocationPath.scope.flatMap(frame => frame.kind === 'workflow' ? [frame.blockId] : []), invocationPath.blockId];
  const { steps, skillFiles } = signIns.startContent;
  const step = steps.find(({ leafPath }) =>
    leafPath.length === path.length && leafPath.every((id, index) => id === path[index]));
  if (!step?.skillFileIndices || !skillFiles) return step?.content;
  const startSkills = step.skillFileIndices.flatMap(index => skillFiles[index] ? [skillFiles[index]] : []);
  return { ...step.content, ...(startSkills.length ? { startSkills } : {}) };
}
