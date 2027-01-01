import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { AgentQuestionAnswerRefusalV1Schema, readAgentQuestionAnswerRefusalV1, SessionQuestionKindV1Schema } from '../sessions/permissions/questionV1.js';
import { type ApprovalProfileActionRowV1, type ApprovalProfileV1 } from './approvalProfileActionRowV1.js';
export { ApprovalProfileV1Schema, type ApprovalProfileV1, ApprovalProfileActionRowV1Schema, ApprovalProfileSessionAttentionBoundsV1Schema,
  type ApprovalProfileActionRowV1, type ApprovalProfileSessionAttentionBoundsV1 } from './approvalProfileActionRowV1.js';
import { isActionEnabledByActionsSettings, normalizeActionSettingsActionId, projectEffectiveEnvironmentApprovalScopeV1, setActionApprovalOverride, setScopedActionApprovalPreference, tightenActionsSettingsV1,
  type ActionSettingsActionId, type ActionSettingsOverride, type ActionsSettingsV1 } from './actionSettings.js';
import { readExplicitActionApprovalPreferenceFromSettingsV1 } from './actionApprovalPreference.js';
import { parseSessionPermissionModeAlias } from '../sessions/metadata/sessionPermissionModes.js';
import { parseAgentPermissionIntentV1Alias, type AgentPermissionIntentV1 } from '../runtime/permissionIntentV1.js';
import { isDelegatedActionRequesterV1 } from './delegatedRequesterV1.js';
import type { ActionApprovalPolicyScopeV1, readPersonsYesV1 } from './actionApprovalPolicy.js';
import type { ActionExecutorContext } from './executor/types.js';
import type { DatabaseAgentLevelV1 } from '../deployments/deploymentEnvironmentDeployerV1.js';
import type { ArtifactCallerAccessV1 } from '../artifacts/artifactAccessV1.js';
import type { ArtifactSharingResourceV1 } from '../artifacts/artifactSharingV1.js';
import { isDiscussionInviteActionIdV1 } from '../discussions/actionIds.js';
import { applySessionApprovalConsentsV1, type BoundSessionApprovalConsentsV1 } from './sessionApprovalConsentsV1.js';
import { FollowNeedsYouTypeV1Schema } from '../sessions/follow/sessionFollowPolicyV1.js';
import { SESSION_TOOLS_CALL_ACTION_ID_V1 } from './actionIds.js';
import { isActionAllowedByProfileDefaultV1, type ApprovalProfileActionDefaultV1 } from './actionReadOnlyProfile.js';

import {
  APPROVAL_PROFILE_CHOICE_FIELDS_V1,
  APPROVAL_INVOLVEMENT_SETTING_ID,
  ApprovalInvolvementV1Schema,
  ASK_ME_APPROVAL_PROFILE_ID,
  buildAskMeApprovalProfileIdV1,
  parseApprovalProfileIdV1,
  type ApprovalInvolvementV1,
  ApprovalProfileIdV1Schema,
  EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID,
  READ_ONLY_APPROVAL_PROFILE_ID,
  type WorkflowApprovalProfileSourceV1,
  type ApprovalProfileResolutionV1,
} from './approvalProfileIdV1.js';
import type { SessionInputCausalPermissionAuthorityV1 } from '../sessions/messages/sessionInputCausalPermissionAuthorityV1.js';
export {
  APPROVAL_INVOLVEMENT_SETTING_ID,
  readApprovalInvolvementChoiceV1,
  ApprovalInvolvementV1Schema,
  ASK_ME_APPROVAL_PROFILE_ID,
  buildAskMeApprovalProfileIdV1,
  parseApprovalProfileIdV1,
  type ApprovalInvolvementV1,
  ApprovalProfileIdV1ProtocolSchema,
  ApprovalProfileIdV1Schema,
  ApprovalProfileResolutionV1Schema,
  EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID,
  READ_ONLY_APPROVAL_PROFILE_ID,
  resolveDefaultSessionApprovalProfileIdForSource,
  type ApprovalProfileResolutionV1,
  type SessionOriginSourceKindV1,
} from './approvalProfileIdV1.js';
export type ApprovalProfileMergeModeV1 = 'full' | 'tighten-only';

export const EXTERNAL_RESTRICTED_APPROVAL_SURFACES = [
  'agent',
  'mcp',
  'plugin',
  'api',
  'cli',
  'voice',
] as const;

/**
 * Outbound send, memory write, approval-control, and dangerous Actions tightened to `Ask`
 * by the built-in `"External / Restricted"` preset. Dynamic/contributed mutating or
 * external-effect Actions are additionally tightened at `resolveActionApprovalRouting`
 * when this preset is active.
 */
export const EXTERNAL_RESTRICTED_APPROVAL_ACTION_IDS = [
  'session.message.send',
  'session.pending.sendNow',
  'session.pending.sendAsNew',
  'execution.run.send',
  'memory.remember',
  'memory.decision.save',
  'memory.update',
  'memory.forget',
  'memory.clear_index',
  'session.memory.set',
  'session.approval_profile.set',
  'session.spawn_new',
  'session.stop',
  'deployments.deploy',
] as const;

export const EXTERNAL_RESTRICTED_APPROVAL_PROFILE_V1: ApprovalProfileV1 = Object.freeze({
  id: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID,
  name: 'External / Restricted',
  actions: Object.freeze(
    Object.fromEntries(
      EXTERNAL_RESTRICTED_APPROVAL_ACTION_IDS.map((actionId) => [
        actionId,
        Object.freeze({
          approvalRequiredSurfaces: [...EXTERNAL_RESTRICTED_APPROVAL_SURFACES],
        }),
      ]),
    ),
  ),
});

export function isExternalRestrictedApprovalProfileIdV1(id: string | null | undefined): boolean {
  return parseApprovalProfileIdV1(id).profileId === EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID;
}

export function workflowTriggerRequiresAskV1(policy: Readonly<{
  approvalProfileSource?: WorkflowApprovalProfileSourceV1 | 'none';
  approvalProfileId?: string | null;
}> | undefined): boolean {
  return policy?.approvalProfileSource === 'trigger' && isExternalRestrictedApprovalProfileIdV1(policy.approvalProfileId);
}

/** The bundled rules a reference names. Ask me has none of its own: it goes on top of the rules it names. */
export function getBuiltInApprovalProfileV1(requestedId: string | null | undefined): ApprovalProfileV1 | null {
  if (requestedId === ASK_ME_APPROVAL_PROFILE_ID) return ASK_ME_APPROVAL_PROFILE_V1;
  const id = parseApprovalProfileIdV1(requestedId).profileId;
  if (id === EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID) {
    return EXTERNAL_RESTRICTED_APPROVAL_PROFILE_V1;
  }
  if (id === READ_ONLY_APPROVAL_PROFILE_ID) return READ_ONLY_APPROVAL_PROFILE_V1;
  return null;
}

const ASK_ME_APPROVAL_PROFILE_V1: ApprovalProfileV1 = Object.freeze({ id: ASK_ME_APPROVAL_PROFILE_ID, name: 'Ask me' });

const READ_ONLY_APPROVAL_PROFILE_V1: ApprovalProfileV1 = Object.freeze({
  id: READ_ONLY_APPROVAL_PROFILE_ID,
  name: 'Read-only actions',
  unlistedDefault: 'off',
  // See "What Read only contains" in .project/plans/2026-12-12-mcp-assistant-connect/PLAN.md.
  // Explicit Off preserves the bootstrap's declared effect for Plan and Read-only agent Sessions.
  actions: Object.freeze({ [SESSION_TOOLS_CALL_ACTION_ID_V1]: Object.freeze({ enabled: false }) }),
});

/** Reads a profile wherever an accepted input carries one: reviewers, steps, participants, Crew rows, nested starts, triggers. */
export function choosesApprovalProfileV1(value: unknown, differsFromInherited: (profileId: unknown) => boolean,
  changesInvolvement?: (level: ApprovalInvolvementV1) => boolean): boolean {
  if (Array.isArray(value)) return value.some(entry => choosesApprovalProfileV1(entry, differsFromInherited, changesInvolvement));
  if (!value || typeof value !== 'object' || ArrayBuffer.isView(value)) return false;
  return Object.entries(value).some(([key, entry]) => key === APPROVAL_PROFILE_CHOICE_FIELDS_V1.selected ? differsFromInherited(entry)
    // Asking before a trigger's Run changes something only tightens it.
    : key === APPROVAL_PROFILE_CHOICE_FIELDS_V1.trigger ? entry !== EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID && differsFromInherited(entry)
      : key === APPROVAL_INVOLVEMENT_SETTING_ID && ApprovalInvolvementV1Schema.safeParse(entry).success
        && changesInvolvement?.(ApprovalInvolvementV1Schema.parse(entry)) === true
      || choosesApprovalProfileV1(entry, differsFromInherited, changesInvolvement));
}

export type WorkflowApprovalProfileSelectionV1 = Readonly<{
  profileId: string | null | undefined;
  from: WorkflowApprovalProfileSourceV1 | 'none';
}>;

/**
 * Omission inherits. An explicit null selects Account settings. "Ask me" at a trigger is a person's answer about strangers'
 * text, so it holds against the Workflow, its steps and the trigger set; only a choice at least as careful still counts.
 * It is for the work the Run starts: in a Session that existed before, the Workflow's or step's choice stands.
 * `strangersCanWrite` asks only where nobody chose anything.
 */
export function resolveWorkflowApprovalProfileSelectionV1(input: Readonly<{
  step?: string | null;
  workflow?: string | null;
  triggerSet?: Readonly<{ approvalProfileId?: string | null; approvalProfileChosen?: true }>;
  trigger?: string | null;
  strangersCanWrite?: boolean;
  admitted?: WorkflowApprovalProfileSelectionV1;
  writesIntoExistingSession?: boolean;
}>): WorkflowApprovalProfileSelectionV1 {
  const triggerSetProfile = input.triggerSet?.approvalProfileId;
  const chosenSetProfile = input.triggerSet?.approvalProfileChosen === true ? triggerSetProfile : undefined;
  const ask = EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID;
  const trigger = input.admitted?.from === 'trigger' ? input.admitted.profileId
    : input.trigger === ask || (input.admitted === undefined && chosenSetProfile === ask) ? ask : input.trigger;
  const authored = input.step === undefined ? input.workflow : input.step;
  if (input.writesIntoExistingSession !== true && trigger === ask && authored !== trigger && authored !== READ_ONLY_APPROVAL_PROFILE_ID) {
    return { profileId: trigger, from: 'trigger' };
  }
  if (input.step !== undefined) return { profileId: input.step, from: 'step' };
  if (input.workflow !== undefined) return { profileId: input.workflow, from: 'workflow' };
  if (input.admitted) return input.admitted;
  if (chosenSetProfile !== undefined) return { profileId: chosenSetProfile, from: 'trigger' };
  if (input.trigger !== undefined) return { profileId: input.trigger, from: 'trigger' };
  if (input.strangersCanWrite) return { profileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, from: 'outside_start' };
  // Without a choice, the triggers keep the profile of whoever set them up.
  return { profileId: triggerSetProfile, from: 'none' };
}

/**
 * Whether a Workflow step writes into a Session that existed before its Run: directly, or by continuing a step that
 * does. A step continuing a Session this Run created writes into new work.
 */
export function workflowStepWritesIntoExistingSessionV1(
  conversation: Readonly<{ kind: string; producer?: Readonly<{ blockId: string }> }> | undefined,
  producerWritesIntoExistingSession: (producerBlockId: string) => boolean,
): boolean {
  switch (conversation?.kind) {
    case 'existing_session':
    case 'origin_session':
    case 'input':
      return true;
    case 'from_step':
      return conversation.producer !== undefined && producerWritesIntoExistingSession(conversation.producer.blockId);
    default:
      return false;
  }
}

/** A trigger chooses for the work its Run starts, so a Session that existed before the Run keeps its own profile. */
export function workflowApprovalProfileReachesStepV1(
  from: WorkflowApprovalProfileSelectionV1['from'],
  writesIntoExistingSession: boolean,
): boolean {
  return (from !== 'trigger' && from !== 'outside_start') || !writesIntoExistingSession;
}

export type ApprovalProfileSessionAttentionActionIdV1 = 'session.permission.respond' | 'session.user_action.answer';

export const ApprovalProfileSessionAttentionDecisionV1Schema = lazyZodSchema(() => z.discriminatedUnion('allowed', [
  z.strictObject({ allowed: z.literal(true), questionKind: z.optional(SessionQuestionKindV1Schema) }),
  z.strictObject({
    allowed: z.literal(false),
    reason: z.union([AgentQuestionAnswerRefusalV1Schema, z.enum([
      'no_profile_rule', 'action_disabled', 'danger_requires_explicit_rule', 'attention_kind_not_allowed',
      'project_not_allowed', 'question_kind_not_allowed', 'no_triggering_question',
    ])]),
  }),
]));
export type ApprovalProfileSessionAttentionDecisionV1 = z.infer<typeof ApprovalProfileSessionAttentionDecisionV1Schema>;

export function resolveInheritedApprovalProfileIdV1(
  requestedId: string | null | undefined,
  inheritedId: string | null | undefined,
): string | null {
  // Ask me never takes away the rules it is added to.
  return requestedId === undefined ? inheritedId ?? null
    : requestedId === ASK_ME_APPROVAL_PROFILE_ID ? buildAskMeApprovalProfileIdV1(inheritedId) : requestedId;
}

/** The opened Artifact catalog row; access is decided by the Artifact transport. */
export type ReadableApprovalProfileV1 = Readonly<{
  id: string;
  profile: ApprovalProfileV1;
  access: ArtifactCallerAccessV1;
  ownerAccountId?: string;
  revision: Readonly<{ headerVersion: number; bodyVersion: number }>;
}> & Pick<ArtifactSharingResourceV1, 'owner' | 'ownerDisplayName' | 'canManageGrants' | 'canDelete'>;

/** One host-bound lookup, consumed by all admission and advertisement policy readers. */
export type BoundApprovalProfileV1 = Readonly<{
  profile: ApprovalProfileV1 | null;
  resolution: ApprovalProfileResolutionV1;
}>;

/**
 * The Session's captured choice wins, including an explicit return to the
 * Account default. A Session without a captured choice inherits the current
 * turn's admitted source profile for its Actions.
 */
export function resolveSessionApprovalProfileReferenceV1(
  metadata: Readonly<{ approvalProfileId?: unknown }>,
  causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1 | null,
): string | null {
  if (metadata.approvalProfileId !== undefined) {
    const own = ApprovalProfileIdV1Schema.safeParse(metadata.approvalProfileId);
    return own.success ? own.data : null;
  }
  return causalPermissionAuthority?.sourceAuthority?.approvalProfileId ?? null;
}

type SessionApprovalMetadata = Readonly<{
  approvalProfileId?: unknown; permissionMode?: unknown; approvalProfileTeamOrGroupDerived?: unknown;
}>;

/** How much this Session asks, read from its profile and its native mode. */
export function readSessionApprovalInvolvementV1(metadata: SessionApprovalMetadata,
  sessionConsents?: Pick<BoundSessionApprovalConsentsV1, 'rows'> | null): ApprovalInvolvementV1 | 'own_rules' {
  const profile = parseApprovalProfileIdV1(typeof metadata.approvalProfileId === 'string' ? metadata.approvalProfileId : null);
  if (profile.askMe) return 'ask';
  if (profile.profileId !== null && metadata.approvalProfileTeamOrGroupDerived !== true || sessionConsents?.rows.length) return 'own_rules';
  const mode = metadata.permissionMode == null ? 'default'
    : typeof metadata.permissionMode === 'string' ? parseSessionPermissionModeAlias(metadata.permissionMode) : null;
  return mode === 'default' ? 'imp' : mode === 'safe-yolo' ? 'own' : 'own_rules';
}

/** The profile and the mode a Session gives the work started from it. */
export function projectSessionParentApprovalV1(metadata: SessionApprovalMetadata) {
  return {
    approvalProfileId: typeof metadata.approvalProfileId === 'string' ? metadata.approvalProfileId : null,
    approvalProfileTeamOrGroupDerived: metadata.approvalProfileTeamOrGroupDerived === true,
    permissionMode: typeof metadata.permissionMode === 'string'
      ? parseAgentPermissionIntentV1Alias(metadata.permissionMode) ?? undefined : undefined,
  };
}

export function isSharedApprovalSourceV1(source: string): boolean {
  return source === 'team' || source === 'group' || source === 'project';
}

/** The Agent's own permission mode that goes with each level, for every Agent. A mode somebody chose wins over it. */
export const APPROVAL_INVOLVEMENT_PERMISSION_MODES_V1: Readonly<Record<ApprovalInvolvementV1, AgentPermissionIntentV1>> = {
  ask: 'default', imp: 'default', own: 'safe-yolo',
};

const actionDefaultsByProfile = new WeakMap<ApprovalProfileV1, ApprovalProfileActionDefaultV1>();

export function isBuiltInReadOnlyProfileActionAllowedV1(actionId: string): boolean {
  return isActionAllowedByProfileDefaultV1(resolveApprovalProfileActionDefaultV1(READ_ONLY_APPROVAL_PROFILE_V1), actionId);
}

export function resolveApprovalProfileActionDefaultV1(profile: ApprovalProfileV1): ApprovalProfileActionDefaultV1 {
  const cached = actionDefaultsByProfile.get(profile);
  if (cached) return cached;
  const { actions, unlistedDefault } = profile;
  const resolved = Object.freeze({ actions, unlistedDefault,
    ...(profile.id === READ_ONLY_APPROVAL_PROFILE_ID ? { readOnly: true as const } : {}) });
  actionDefaultsByProfile.set(profile, resolved);
  return resolved;
}

const EMPTY_ACTION_ROW: ActionSettingsOverride = Object.freeze({ enabledPlacements: [], disabledPlacements: [],
  disabledSurfaces: [], approvalRequiredSurfaces: [], toolExposureModes: {} });

/**
 * For each Action the profile names, its row and waiver list replace the Account's policy for
 * that Action; Account placements, tool exposure and every other Action stay as they are.
 * The routing owner then evaluates the merged settings with its usual floors.
 */
export function applyApprovalProfileOverlayV1(settings: ActionsSettingsV1, profile: ApprovalProfileV1,
  mode: ApprovalProfileMergeModeV1 = 'full'): ActionsSettingsV1 {
  const overlaid = applyApprovalProfileActionRowsV1(settings, profile, mode);
  if (profile.unlistedDefault === 'off') {
    const defaultPolicy = resolveApprovalProfileActionDefaultV1(profile);
    return { ...overlaid, profileActionDefaults: [...overlaid.profileActionDefaults ?? [], defaultPolicy] };
  }
  return overlaid;
}

/** Apply named Action rows for consumers that only read or edit approval preferences. */
export function applyApprovalProfileActionRowsV1(settings: ActionsSettingsV1, profile: Pick<ApprovalProfileV1, 'actions' | 'approvalWaivedSurfaces'>,
  mode: ApprovalProfileMergeModeV1 = 'full'): ActionsSettingsV1 {
  const ids = new Set([...Object.keys(profile.actions ?? {}),
    ...(mode === 'full' ? Object.keys(profile.approvalWaivedSurfaces ?? {}) : [])]);
  if (ids.size === 0) return settings;
  const actions = { ...settings.actions };
  const waivers = { ...settings.approvalWaivedSurfaces };
  for (const id of ids) {
    const row = profile.actions?.[id];
    if (mode === 'tighten-only') {
      const base = settings.actions[id] ?? EMPTY_ACTION_ROW;
      const approvalRequiredSurfaces = [...new Set([...base.approvalRequiredSurfaces, ...row?.approvalRequiredSurfaces ?? []])];
      actions[id] = { ...base,
        ...(row?.enabled === false ? { enabled: false } : {}),
        disabledSurfaces: [...new Set([...base.disabledSurfaces, ...row?.disabledSurfaces ?? []])],
        approvalRequiredSurfaces };
      const waived = waivers[id]?.filter(surface => !approvalRequiredSurfaces.includes(surface));
      if (waived?.length) waivers[id] = waived;
      else delete waivers[id];
      continue;
    }
    const { enabled: _accountEnabled, ...base } = settings.actions[id] ?? EMPTY_ACTION_ROW;
    actions[id] = { ...base, ...(row?.enabled === undefined ? {} : { enabled: row.enabled }),
      disabledSurfaces: row?.disabledSurfaces ?? [], approvalRequiredSurfaces: row?.approvalRequiredSurfaces ?? [] };
    const waived = profile.approvalWaivedSurfaces?.[id];
    if (waived?.length) waivers[id] = waived;
    else delete waivers[id];
  }
  // Only the inherited profile's own Ask can suppress a scoped Allowed. Keep the
  // saved rows intact so Allowed takes effect again when that Ask no longer applies.
  const scopedApprovalPreferences = mode === 'tighten-only'
    ? settings.scopedApprovalPreferences?.map(scoped => {
      const required = profile.actions?.[scoped.actionId]?.approvalRequiredSurfaces;
      if (!required?.length || !scoped.approvalWaivedSurfaces.length) return scoped;
      const approvalWaivedSurfaces = scoped.approvalWaivedSurfaces.filter(surface => !required.includes(surface));
      return approvalWaivedSurfaces.length === scoped.approvalWaivedSurfaces.length
        ? scoped : { ...scoped, approvalWaivedSurfaces };
    }) : undefined;
  const { approvalWaivedSurfaces: _accountWaivers, ...rest } = settings;
  return { ...rest, actions, ...(Object.keys(waivers).length > 0 ? { approvalWaivedSurfaces: waivers } : {}),
    ...(scopedApprovalPreferences ? { scopedApprovalPreferences } : {}) };
}

/** A target policy already admitted by its owning domain, not a second target-access decision. */
export type ActionTargetApprovalV1 = Readonly<{
  actionId: ActionSettingsActionId;
  databaseAgentLevel: DatabaseAgentLevelV1;
  approvalScope?: ActionApprovalPolicyScopeV1;
}>;

export type ProfiledActionsSettingsOptionsV1 = Readonly<{
  actionId?: string;
  /** Already resolved by the host catalog once for this invocation. */
  boundProfile?: BoundApprovalProfileV1 | null;
  /** Produced once by the creation-default resolver; an explicit pick clears this bit. */
  approvalProfileTeamOrGroupDerived?: boolean;
  /** Carries the caller Session's own rows (`sessionApprovalConsents`), bound once by the executor at admission. */
  context?: Pick<ActionExecutorContext, 'surface' | 'callerSurface' | 'actionCaller' | 'actionsSettings' | 'authority' | 'sessionApprovalConsents' | 'externalActionExecutionAuthorization'>;
  targetApproval?: ActionTargetApprovalV1;
  credentialActionPolicy?: Readonly<Record<string, ApprovalProfileActionRowV1>>;
  /** The signed requester surface when a Workflow acts for a credential. */
  credentialSurface?: 'api' | 'mcp';
  personsYes?: ReturnType<typeof readPersonsYesV1>;
  /** True when the Action spec declares a mutating, external, or dangerous effect that the built-in External / Restricted profile must tighten. */
  restrictActionBySpec?: boolean;
  askMeActionWrites?: boolean;
  approvalScope?: ActionApprovalPolicyScopeV1;
  ignoreGlobalWaiver?: boolean;
  /** The exact preference whose Session Allow provenance the router needs. */
  sessionAllowInterest?: Readonly<{ actionId: ActionSettingsActionId; scope?: ActionApprovalPolicyScopeV1; ignoreGlobalWaiver: boolean }>;
  /** Approval routing reads only the explicit rows; enablement resolves the unlisted default separately. */
  approvalOnly?: true;
}>;

function applyAdmittedTargetApproval(account: ActionsSettingsV1, profiled: ActionsSettingsV1,
  options: ProfiledActionsSettingsOptionsV1): ActionsSettingsV1 {
  const target = options.targetApproval;
  const surface = options.context?.surface === 'agent' && options.credentialSurface ? options.credentialSurface : options.context?.surface;
  // The same delegated-requester fact the database access decider admits agents by (SEC-1117 M1).
  if (!target || !surface || !isDelegatedActionRequesterV1(options.context ?? {})
    || (target.databaseAgentLevel !== 'readWriteAsk' && target.databaseAgentLevel !== 'readWriteNoApproval')) return profiled;
  const required = target.databaseAgentLevel === 'readWriteAsk'
    || readExplicitActionApprovalPreferenceFromSettingsV1(target.actionId, profiled, options.context, target.approvalScope, false, options.personsYes) === true;
  // Project onto the same effective scope the preference reader consumes. This is
  // an invocation-local overlay; inherited template identity is never persisted
  // as part of a child preference.
  const scope = target.approvalScope?.kind === 'environment'
    ? projectEffectiveEnvironmentApprovalScopeV1(target.approvalScope)
    : target.approvalScope;
  let settings = scope
    ? setScopedActionApprovalPreference({ settings: profiled, actionId: target.actionId, scope,
      surface, mode: required ? 'required' : 'waived' })
    : setActionApprovalOverride({ settings: profiled, actionId: target.actionId, surface, approvalRequired: required });
  // A target's no-approval choice never turns on what this person explicitly turned off,
  // even when a picked profile otherwise replaces the Account's row.
  if (!isActionEnabledByActionsSettings(target.actionId, account, { surface })) {
    const row = settings.actions[target.actionId] ?? EMPTY_ACTION_ROW;
    settings = { ...settings, actions: { ...settings.actions, [target.actionId]: { ...row,
      ...(account.actions[target.actionId]?.enabled === false ? { enabled: false } : {}),
      disabledSurfaces: [...new Set([...row.disabledSurfaces, surface])] } } };
  }
  return settings;
}

/** The settings an invocation with this profile reference is decided on, and the visible resolution. */
export function resolveProfiledActionsSettingsV1(settings: ActionsSettingsV1, approvalProfileId: string | null | undefined,
  options: ProfiledActionsSettingsOptionsV1 = {}):
  Readonly<{ settings: ActionsSettingsV1; profile?: ApprovalProfileResolutionV1; credentialRequiresApproval?: true; preferenceBeforeSessionAllow?: Readonly<{ required?: boolean }> }> {
  const builtInProfile = options.boundProfile === undefined ? getBuiltInApprovalProfileV1(approvalProfileId) : null;
  const selected = options.boundProfile !== undefined ? options.boundProfile
    : builtInProfile && approvalProfileId
      ? { profile: builtInProfile, resolution: { status: 'available' as const, requestedId: approvalProfileId } }
    : approvalProfileId ? { profile: null, resolution: { status: 'missing' as const, requestedId: approvalProfileId } } : undefined;
  // Order (F-4): Account, the person's full profile, the Session rows, then the target owner's
  // Ask and the retained invitation below. An inherited Team or Group profile (and the built-in
  // External / Restricted preset) tightens last.
  const sessionConsents = options.context?.sessionApprovalConsents;
  const actionId = options.actionId;
  const policy = options.credentialActionPolicy;
  const credentialAsk = actionId && policy && Object.hasOwn(policy, actionId)
    ? policy[actionId]?.approvalRequiredSurfaces : undefined;
  if (!selected && !sessionConsents?.rows.length && !options.targetApproval && !credentialAsk?.length
    && !(options.context?.actionCaller?.kind === 'workflowRun' && options.context.actionCaller.discussionModelReservation !== undefined)) {
    return { settings };
  }
  const isExternalRestricted = selected?.profile?.id === EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID;
  const reference = parseApprovalProfileIdV1(selected?.resolution.requestedId);
  const isAskMe = reference.askMe !== undefined;
  const sharedAsk = reference.askMe === 'team'
    || isAskMe && reference.profileId === null && options.approvalProfileTeamOrGroupDerived === true;
  const askMeCandidate = isAskMe && actionId && options.askMeActionWrites && options.context?.surface === 'agent'
    ? normalizeActionSettingsActionId(actionId) : null;
  const effectiveProfile: ApprovalProfileV1 | null = isExternalRestricted && selected.profile && options.actionId && options.restrictActionBySpec === true
    && !selected.profile.actions?.[options.actionId]
    ? {
        ...selected.profile,
        actions: {
          ...selected.profile.actions,
          [options.actionId]: { approvalRequiredSurfaces: [...EXTERNAL_RESTRICTED_APPROVAL_SURFACES] },
        },
      }
    : selected?.profile ?? null;
  const isReadOnly = effectiveProfile?.id === READ_ONLY_APPROVAL_PROFILE_ID;
  const applyProfile = options.approvalOnly ? applyApprovalProfileActionRowsV1 : applyApprovalProfileOverlayV1;
  const tightens = options.approvalProfileTeamOrGroupDerived === true || isExternalRestricted || isReadOnly || isAskMe;
  const beforeSession = effectiveProfile && !tightens ? applyProfile(settings, effectiveProfile, 'full') : settings;
  const withSession = applySessionApprovalConsentsV1(beforeSession, sessionConsents);
  const tightened = effectiveProfile && tightens ? applyProfile(withSession, effectiveProfile, 'tighten-only') : withSession;
  const askMeAction = askMeCandidate
    && (sharedAsk
      || readExplicitActionApprovalPreferenceFromSettingsV1(askMeCandidate, withSession, options.context,
        options.approvalScope, options.ignoreGlobalWaiver) !== false)
    ? askMeCandidate : undefined;
  const inherited = askMeAction
    ? applyApprovalProfileActionRowsV1(tightened, { actions: { [askMeAction]: { approvalRequiredSurfaces: ['agent'] } } }, 'tighten-only')
    : tightened;
  // An effective profile can still hold the executor's Agent step when the
  // token's own Account preference is read on its signed audience.
  const credentialSurface = options.credentialSurface;
  const keepsExecutorAsk = actionId && options.context?.surface === 'agent' && credentialSurface
    && (askMeAction === actionId || effectiveProfile?.actions?.[actionId]?.approvalRequiredSurfaces?.includes('agent'));
  const withExecutorAsk = keepsExecutorAsk
    ? applyApprovalProfileActionRowsV1(inherited,
      { actions: { [actionId]: { approvalRequiredSurfaces: [credentialSurface] } } }, 'tighten-only')
    : inherited;
  const profiled = isReadOnly && sessionConsents?.rows.length ? tightenActionsSettingsV1(settings, withExecutorAsk) : withExecutorAsk;
  // The Session row answers the person's own Account Ask here too; only the target's Ask stands above it.
  const effective = options.targetApproval
    ? applyAdmittedTargetApproval(beforeSession === settings ? withSession : applySessionApprovalConsentsV1(settings, sessionConsents), profiled, options)
    : profiled;
  const interest = options.sessionAllowInterest;
  const surfaceRows = interest && sessionConsents?.rows.filter(row =>
    row.actionId === interest.actionId && row.audience === (options.credentialSurface ?? options.context?.surface));
  // Capture the preference the Session Allow can replace, below the tightening layers.
  // Those layers can still hold the effective request. They never supply a Session Allow.
  let preferenceBeforeSessionAllow: { required?: boolean } | undefined;
  if (interest && surfaceRows?.some(row => row.mode === 'allowed')) {
    const asks = surfaceRows.filter(row => row.mode === 'ask_first');
    const beforeAllow = asks.length && sessionConsents
      ? applySessionApprovalConsentsV1(beforeSession, { ...sessionConsents, rows: asks }) : beforeSession;
    const beforeTarget = options.targetApproval
      ? applyAdmittedTargetApproval(settings, beforeAllow, options)
      : beforeAllow;
    preferenceBeforeSessionAllow = { required: readExplicitActionApprovalPreferenceFromSettingsV1(
      interest.actionId, beforeTarget, options.context, interest.scope, interest.ignoreGlobalWaiver, options.personsYes) };
  }
  const context = options.context;
  const approvalSurface = credentialSurface ?? context?.surface;
  // Preserve the Plugins choice when a Workflow profile is also read for a plugin child.
  const credentialAskOnInvocation = credentialSurface === undefined ? credentialAsk
    : credentialAsk?.filter(audience => audience === credentialSurface || audience === 'plugin');
  const credentialRequiresApproval = approvalSurface != null && credentialAskOnInvocation?.includes(approvalSurface)
    || credentialSurface !== undefined && context?.surface === 'plugin' && credentialAskOnInvocation?.includes('plugin');
  const retainedInvitationPolicy = options.actionId && isDiscussionInviteActionIdV1(options.actionId)
    && context?.actionCaller?.kind === 'workflowRun' && context.actionCaller.discussionModelReservation !== undefined
    ? context.actionsSettings : undefined;
  const settingsForAction = retainedInvitationPolicy ? tightenActionsSettingsV1(retainedInvitationPolicy, effective) : effective;
  return { settings: actionId && credentialAskOnInvocation?.length
    ? applyApprovalProfileActionRowsV1(settingsForAction, { actions: { [actionId]: { approvalRequiredSurfaces: credentialAskOnInvocation } } }, 'tighten-only')
    : settingsForAction,
    ...(selected ? { profile: selected.resolution } : {}),
    ...(credentialRequiresApproval ? { credentialRequiresApproval: true } : {}),
    ...(preferenceBeforeSessionAllow ? { preferenceBeforeSessionAllow } : {}) };
}

/**
 * Canonical evaluator for scoped `ApprovalProfileV1` session-attention auto-decision bounds.
 * Fails closed when the profile, action row, or `sessionAttention` bounds are absent, when the
 * action is disabled, when `safety === 'danger'` without an explicit `allowDanger: true`, or
 * when `attentionKind` is outside `allowedAttentionKinds`.
 */
export function evaluateApprovalProfileSessionAttentionAutoDecisionV1(params: Readonly<{
  profile: ApprovalProfileV1 | null | undefined;
  actionId: ApprovalProfileSessionAttentionActionIdV1;
  attentionKind: z.infer<typeof FollowNeedsYouTypeV1Schema>;
  safety: 'safe' | 'danger';
  projectId?: string | null;
  question?: Parameters<typeof readAgentQuestionAnswerRefusalV1>[0];
}>): ApprovalProfileSessionAttentionDecisionV1 {
  const row = params.profile?.actions?.[params.actionId];
  const bounds = row?.sessionAttention;
  if (!row || !bounds) return { allowed: false, reason: 'no_profile_rule' };
  if (row.enabled === false) return { allowed: false, reason: 'action_disabled' };
  const scopedQuestion = params.question !== undefined || bounds.allowedQuestionKinds !== undefined;
  if (scopedQuestion) {
    if (!params.question || bounds.allowedQuestionKinds === undefined) {
      return { allowed: false, reason: 'no_profile_rule' };
    }
    const refusal = readAgentQuestionAnswerRefusalV1(params.question);
    if (refusal) return { allowed: false, reason: refusal };
    const questionKind = params.question.questionKind;
    if (questionKind === undefined || !bounds.allowedQuestionKinds.includes(questionKind)) {
      return { allowed: false, reason: 'question_kind_not_allowed' };
    }
  }
  if (params.safety === 'danger' && bounds.allowDanger !== true) {
    return { allowed: false, reason: 'danger_requires_explicit_rule' };
  }
  if (bounds.allowedAttentionKinds !== undefined && !bounds.allowedAttentionKinds.includes(params.attentionKind)) {
    return { allowed: false, reason: 'attention_kind_not_allowed' };
  }
  if (scopedQuestion || bounds.allowedProjectIds !== undefined) {
    const normalizedProjectId = typeof params.projectId === 'string' ? params.projectId.trim() : '';
    if (!normalizedProjectId || !bounds.allowedProjectIds?.includes(normalizedProjectId)) {
      return { allowed: false, reason: 'project_not_allowed' };
    }
  }
  return { allowed: true };
}
