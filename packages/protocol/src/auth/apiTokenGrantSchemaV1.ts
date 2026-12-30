import { ApprovalProfileActionRowV1Schema } from '../actions/approvalProfileActionRowV1.js';
import { ArtifactRevisionV1Schema } from '../artifacts/artifactRevisionV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ACTION_ID_FAMILIES_V1, ActionIdFamilyV1Schema } from '../actions/actionIds.js';
import type { ExternalActionTargetV1 } from '../actions/externalActionApi.js';
import { ApprovalProfileIdV1Schema, READ_ONLY_APPROVAL_PROFILE_ID } from '../actions/approvalProfileIdV1.js';
import { ConnectedServiceBindingsV2Schema } from '../connect/connectedServiceBindings.js';
import { DeploymentIdentifierV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { CanonicalHttpOriginSchema } from '../http/canonicalHttpOrigin.js';
import { createStoredReadSchema, defineStoredReadProjection } from '../json/storedReadSchema.js';
import { ManagedPresetSelectionV1Schema } from '../machines/managed/managedConfigurationV1.js';
import { ManagedControllerV1Schema } from '../machines/managed/managedMachineV1.js';
import { ProviderAgentTargetKeySchema } from '../providers/ids.js';
import type { ProviderBoundModelRef } from '../providers/selection/v1.js';
import { SessionSpawnNewInputV2BaseSchema } from '../sessions/creation/sessionSpawnNewInputV2.js';
import { SessionOrganizationPlacementV1Schema } from '../sessions/creation/sessionSpawnNewResultV1.js';
import { API_TOKEN_ENVIRONMENT_ACTION_IDS_V1 } from './apiTokenActionIdsV1.js';
import { CallerInputConstraintsV1Schema } from './callerInputConstraintsV1.js';

/** The preset's own computer makes the new one. */
export const SessionPresetControllerAcquisitionV1Schema = lazyZodSchema(() => z.strictObject({
  selection: ManagedPresetSelectionV1Schema,
  controller: ManagedControllerV1Schema,
}));
/** No computer manages the preset: the Home makes the new one, and the calling computer starts the Session in it. */
export const SessionPresetHomeAcquisitionV1Schema = lazyZodSchema(() => z.strictObject({
  selection: ManagedPresetSelectionV1Schema,
  madeBy: z.literal('home'),
}));
/** Exact non-content preset route captured by Session root admission. */
export const ApiTokenSessionPresetAcquisitionV1Schema = lazyZodSchema(() => z.union([
  SessionPresetControllerAcquisitionV1Schema, SessionPresetHomeAcquisitionV1Schema,
]));
export type ApiTokenSessionPresetAcquisitionV1 = z.infer<typeof ApiTokenSessionPresetAcquisitionV1Schema>;

/** The route alone, as the request carries it; the signed copy adds what admission read. */
export function readSessionPresetAcquisitionRouteV1(acquisition: ApiTokenSessionPresetAcquisitionV1): ApiTokenSessionPresetAcquisitionV1 {
  return 'controller' in acquisition ? { selection: acquisition.selection, controller: acquisition.controller }
    : { selection: acquisition.selection, madeBy: acquisition.madeBy };
}

/** The computer the preset names, or nothing when the Home makes the new one itself. */
export function readSessionPresetControllerV1(acquisition: ApiTokenSessionPresetAcquisitionV1 | undefined) {
  return acquisition && 'controller' in acquisition ? acquisition.controller : undefined;
}

/** The Home makes this start's computer itself; the computer that asked starts the Session on it. */
export function isSessionPresetMadeByHomeV1(acquisition: ApiTokenSessionPresetAcquisitionV1 | undefined): boolean {
  return acquisition !== undefined && 'madeBy' in acquisition;
}

/** Prompt-free admission projection; ordinary Session input retains private custody. */
export const ApiTokenSessionSpawnAdmissionV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(z.pick(SessionSpawnNewInputV2BaseSchema, {
  executionTarget: true, agentTarget: true, directory: true, organizationPlacement: true,
  modelSelection: true, permissionMode: true, connectedServices: true,
}), { agentTarget: z.optional(SessionSpawnNewInputV2BaseSchema.shape.agentTarget),
  // An Agent's start may leave its folder to the receiving creation owner. A creation grant still requires it.
  directory: z.optional(SessionSpawnNewInputV2BaseSchema.shape.directory),
  managedPresetAcquisition: z.optional(ApiTokenSessionPresetAcquisitionV1Schema),
  machineSetupRequested: z.optional(z.literal(true)) })));
export type ApiTokenSessionSpawnAdmissionV1 = z.infer<typeof ApiTokenSessionSpawnAdmissionV1Schema>;
export const ApiTokenGrantOriginV1Schema = lazyZodSchema(() => CanonicalHttpOriginSchema.check(z.refine((value) => {
  // Zod runs refinements after a dirty superRefine; invalid input must stay a typed refusal.
  if (!CanonicalHttpOriginSchema.safeParse(value).success) return false;
  const url = new URL(value);
  return url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}, 'Grant origins require HTTPS, except HTTP on loopback.')));

const GrantIdSchema = lazyZodSchema(() => z.string().check(z.minLength(1)));
const modelKey = (ref: ProviderBoundModelRef) => JSON.stringify([ref.agentTargetKey, ref.providerConnectionId, ref.modelId]);


/** A grant "Deploy from CI" creates: one Environment, its deploys, and what else the person let it do there. */
export function isApiTokenDeploymentGrantV1(grant: Readonly<{
  approve: boolean;
  create: unknown;
  actions: Readonly<{ families: readonly string[]; ids: readonly string[] }> | null;
  targets: Readonly<{ sessions: readonly string[]; machines: readonly string[]; environments?: readonly string[] }> | null;
}>): boolean {
  const actions = grant.actions;
  return !grant.approve && grant.create === null
    && actions !== null && actions.families.length === 0
    && actions.ids.includes(DEPLOY_ACTION_ID)
    && actions.ids.every(id => API_TOKEN_ENVIRONMENT_ACTION_IDS_V1.some(allowed => allowed === id))
    && grant.targets !== null && grant.targets.sessions.length === 0 && grant.targets.machines.length === 0
    && grant.targets.environments?.length === 1;
}

const DEPLOY_ACTION_ID = 'deployments.deploy';
type GrantActions = Readonly<{ families: readonly z.infer<typeof ActionIdFamilyV1Schema>[]; ids: readonly string[] }> | null;
const listsAction = (actions: GrantActions, actionId: string): boolean => actions !== null && (actions.ids.includes(actionId)
  || actions.families.some(family => (ACTION_ID_FAMILIES_V1[family] as readonly string[]).includes(actionId)));

/**
 * The person's Ask on the token itself: Ask first in its Action list, or a deploy it names without Automatic, because
 * the Ask next to Automatic is stored as no value. The rows of a chosen profile count too: the person chose that Ask.
 */
export function isApiTokenActionAskChosenV1(grant: ApiTokenGrantV1, actionId: string, surface: 'api' | 'mcp'): boolean {
  if (actionId === DEPLOY_ACTION_ID && listsAction(grant.actions, actionId) && grant.deployApproval !== 'automatic') return true;
  const row = grant.actionPolicy && Object.hasOwn(grant.actionPolicy, actionId) ? grant.actionPolicy[actionId] : undefined;
  return row?.approvalRequiredSurfaces?.includes(surface) === true;
}

/**
 * The person picked this Action, or its group, for this token and didn't choose Ask: that is their yes for calls made
 * with it. A full token, a chosen approval profile and a token nobody picked Actions for leave the question to the
 * settings, except for a deploy that carries Automatic.
 */
export function isApiTokenActionNamedV1(grant: ApiTokenGrantV1, actionId: string, surface: 'api' | 'mcp'): boolean {
  return listsAction(grant.actions, actionId) && !isApiTokenActionAskChosenV1(grant, actionId, surface)
    && (actionId === DEPLOY_ACTION_ID || !grant.approvalProfile && !grant.followsApprovalSettings);
}

/** The visible choice for deploys on a token that names them; null on every other token. */
export function readApiTokenDeployChoiceV1(grant: ApiTokenGrantV1): 'automatic' | 'ask' | null {
  if (!listsAction(grant.actions, DEPLOY_ACTION_ID)) return null;
  return (['api', 'mcp'] as const).some(surface => isApiTokenActionAskChosenV1(grant, DEPLOY_ACTION_ID, surface)) ? 'ask' : 'automatic';
}

/** Automatic ends only when the token no longer names the deploy. */
export function withCurrentApiTokenDeployChoiceV1(grant: ApiTokenGrantV1): ApiTokenGrantV1 {
  if (grant.deployApproval === undefined || readApiTokenDeployChoiceV1(grant) !== null) return grant;
  const { deployApproval: _ended, ...rest } = grant;
  return rest;
}

export const AccountApiTokenLabelSourceV1Schema = z.enum(['app', 'person']);
export type AccountApiTokenLabelSourceV1 = z.infer<typeof AccountApiTokenLabelSourceV1Schema>;

export const ApiTokenApprovalProfileBindingV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ profileId: z.literal(READ_ONLY_APPROVAL_PROFILE_ID) }),
  z.strictObject({
    profileId: ApprovalProfileIdV1Schema.check(z.refine(id => !id.startsWith('builtin:'))),
    profileRevision: ArtifactRevisionV1Schema,
  }),
]));

const grantActionsSchema = lazyZodSchema(() => z.nullable(z.strictObject({ families: z.array(ActionIdFamilyV1Schema), ids: z.array(GrantIdSchema) })));
const grantActionPolicySchema = lazyZodSchema(() => z.optional(z.record(GrantIdSchema, ApprovalProfileActionRowV1Schema)));
const grantDeployApprovalSchema = z.optional(z.literal('automatic'));

/** Preserve every restriction when carrying a previously stored grant. */
export const ApiTokenGrantReadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  actions: grantActionsSchema,
  approvalProfile: z.optional(ApiTokenApprovalProfileBindingV1Schema),
  actionPolicy: grantActionPolicySchema,
  /**
   * The profile's rules changed since. Home took what the change removed out of the rules above, or all of them when it
   * couldn't read the change; the rest of it waits until the owner's app applies the current revision.
   */
  approvalProfileUpdating: z.optional(z.literal(true)),
  /** Home marks this when the bound profile is deleted or someone else can edit it. Only a new binding removes it. */
  approvalProfileUnavailable: z.optional(z.enum(['deleted', 'shared'])),
  targets: z.nullable(z.strictObject({
    sessions: z.array(GrantIdSchema), machines: z.array(GrantIdSchema),
    /** Historical restricted grants without this field grant no Environment. */
    environments: z.optional(z.array(DeploymentIdentifierV1Schema)),
  })),
  /** Exact workflow.trigger.run_now operand restriction; absent/null is unrestricted. */
  automationIds: z.optional(z.nullable(z.array(GrantIdSchema).check(z.minLength(1)))),
  /** OAuth 2.1 resource/scope binding when minted through an OAuth flow; absent on ordinary PATs. */
  oauth: z.optional(z.strictObject({
    resource: GrantIdSchema,
    scope: GrantIdSchema,
    /**
     * The person lets this connection read and change their encrypted content through their Home,
     * opened by their own Machine. Written only by Connect and Manage; absent means no consent.
     */
    encryptedContent: z.optional(z.literal('via_home')),
    /**
     * The person's app proves the connection's rules with its Account content key
     * (`createRemoteAssistantConsentProofV2`). Home stores and forwards it; the daemon checks it.
     */
    encryptedContentProof: z.optional(z.string().check(z.minLength(1), z.maxLength(128))),
    /** The profile's rules before Home narrowed them. Only used to verify the previous proof. */
    profileProofRules: z.optional(z.strictObject({
      actions: grantActionsSchema,
      actionPolicy: grantActionPolicySchema,
      deployApproval: grantDeployApprovalSchema,
    })),
    labelSource: z.optional(AccountApiTokenLabelSourceV1Schema),
  })),
  approve: z.boolean(),
  /** Absent means Ask. Every grant that names the deploy, by its id or its group, may save Automatic. */
  deployApproval: grantDeployApprovalSchema,
  /** Home marks this while admitting a token whose Actions nobody picked: one made by another token, or an Embed. */
  followsApprovalSettings: z.optional(z.literal(true)),
  origins: z.array(ApiTokenGrantOriginV1Schema),
  models: CallerInputConstraintsV1Schema.shape.models,
  permissionModes: CallerInputConstraintsV1Schema.shape.permissionModes,
  create: z.nullable(z.strictObject({
    machineId: GrantIdSchema,
    agentTargetKey: ProviderAgentTargetKeySchema,
    directory: z.literal('managed'),
    placement: SessionOrganizationPlacementV1Schema,
    connectedServices: z.optional(ConnectedServiceBindingsV2Schema),
  })),
}).check(z.superRefine((value, context) => {
  const lists: ReadonlyArray<readonly [readonly string[], readonly (string | number)[]]> = [
    [value.origins, ['origins']],
    ...(value.actions ? [[value.actions.families, ['actions', 'families']], [value.actions.ids, ['actions', 'ids']]] as const : []),
    ...(value.targets ? [[value.targets.sessions, ['targets', 'sessions']], [value.targets.machines, ['targets', 'machines']]] as const : []),
    ...(value.targets?.environments ? [[value.targets.environments, ['targets', 'environments']]] as const : []),
    ...(value.models ? [[value.models.map(modelKey), ['models']]] as const : []),
    ...(value.permissionModes ? [[value.permissionModes, ['permissionModes']]] as const : []),
    ...(value.automationIds ? [[value.automationIds, ['automationIds']]] as const : []),
  ];
  for (const [list, path] of lists) if (new Set(list).size !== list.length) context.addIssue({ code: 'custom', path: [...path], message: 'Grant entries must be unique.' });
  const named = value.approvalProfile && 'profileRevision' in value.approvalProfile;
  if (value.approvalProfile && !named && (value.actions !== null || value.actionPolicy !== undefined)) {
    context.addIssue({ code: 'custom', path: ['approvalProfile'], message: 'Choose a profile or an Action list.' });
  }
  if (value.approvalProfileUpdating && !named) context.addIssue({ code: 'custom', path: ['approvalProfileUpdating'], message: 'A named profile is required.' });
  if (value.approvalProfileUnavailable && (!named || value.approvalProfileUpdating)) {
    context.addIssue({ code: 'custom', path: ['approvalProfileUnavailable'], message: 'Only a named profile is either updating or unavailable.' });
  }
  if (value.actions && !named && !value.actions.families.length && !value.actions.ids.length) context.addIssue({ code: 'custom', path: ['actions'], message: 'A restricted action grant must be nonempty.' });
  if (value.targets && !value.targets.sessions.length && !value.targets.machines.length && !value.targets.environments?.length) context.addIssue({ code: 'custom', path: ['targets'], message: 'A restricted target grant must be nonempty.' });
  if (value.deployApproval === 'automatic' && !listsAction(value.actions, DEPLOY_ACTION_ID)) {
    context.addIssue({ code: 'custom', path: ['deployApproval'], message: 'Automatic deployment requires a grant that names the deploy.' });
  }
})));
export type ApiTokenGrantV1 = z.infer<typeof ApiTokenGrantReadV1Schema>;

/** A placement can move work off its target: to a computer it names, or to one made for it, which no grant can name yet. */
export function isApiTokenPlacementWithinTargetsV1(targets: ApiTokenGrantV1['targets'], placement: unknown): boolean {
  if (targets === null || !placement || typeof placement !== 'object' || !('kind' in placement)) return true;
  if (placement.kind !== 'machine') return placement.kind !== 'preset' && placement.kind !== 'managed';
  const target = 'target' in placement ? placement.target : undefined;
  return targets.machines.some(id => !!target && typeof target === 'object' && 'machineId' in target && target.machineId === id);
}

export function isApiTokenGrantTargetMemberV1(grant: Pick<ApiTokenGrantV1, 'targets'>, target?: ExternalActionTargetV1 | null, targetMachineId?: string | null): boolean {
  if (grant.targets === null) return true;
  if (!target) return false;
  return target.kind === 'machine'
    ? grant.targets.machines.includes(target.machineId) && isApiTokenPlacementWithinTargetsV1(grant.targets, target.project?.sessionPlacement)
    : grant.targets.sessions.includes(target.sessionId) || (!!targetMachineId && grant.targets.machines.includes(targetMachineId));
}

/** A bound create Machine must cover the Sessions it will create. */
export function isApiTokenGrantCreationMachineCoveredV1(grant: Pick<ApiTokenGrantV1, 'create' | 'targets'>): boolean {
  return grant.create !== null && isApiTokenGrantTargetMemberV1(grant, { kind: 'machine', machineId: grant.create.machineId });
}

export const ApiTokenGrantV1Schema = lazyZodSchema(() => ApiTokenGrantReadV1Schema.check(z.superRefine((value, context) => {
  if (value.create && !isApiTokenGrantCreationMachineCoveredV1(value)) {
    context.addIssue({ code: 'custom', path: ['create', 'machineId'], message: 'The creation machine must belong to the grant targets.' });
  }
})));

// Grants carry authority: stored reads must not erase an unknown restriction.
defineStoredReadProjection(ApiTokenGrantReadV1Schema, () => ApiTokenGrantReadV1Schema);
export const StoredApiTokenGrantV1Schema = createStoredReadSchema(ApiTokenGrantReadV1Schema);

export const API_TOKEN_FULL_GRANT_V1: ApiTokenGrantV1 = Object.freeze({
  v: 1, actions: null, targets: null, approve: false, origins: [], models: null, permissionModes: null, create: null,
});

/** Why this credential can't act right now, whatever its stored rules allow. */
export function readApiTokenGrantAvailabilityV1(grant: ApiTokenGrantV1): 'credential_grant_updating' | 'credential_grant_unavailable' | undefined {
  if (grant.approvalProfileUnavailable) return 'credential_grant_unavailable';
  return grant.approvalProfileUpdating && grant.actions?.ids.length === 0 && grant.actions.families.length === 0
    ? 'credential_grant_updating' : undefined;
}

/** Whether the grant narrows what the credential can do within the Account. */
export function hasApiTokenGrantLimitsV1(grant: ApiTokenGrantV1): boolean {
  return grant.approvalProfile !== undefined || grant.actionPolicy !== undefined || grant.actions !== null
    || grant.targets !== null || grant.models !== null || grant.permissionModes !== null
    || grant.create !== null || grant.automationIds != null;
}

export function isApiTokenGrantRestrictedV1(grant: ApiTokenGrantV1): boolean {
  return hasApiTokenGrantLimitsV1(grant) || grant.oauth !== undefined;
}

/** App accounting can spend the parent Account scope or its named Environment scope. */
export function hasApiTokenUsageAppCallsScopeV1(grant: ApiTokenGrantV1): boolean {
  return grant.targets === null || !!grant.targets.environments?.length;
}
