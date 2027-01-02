import { parseApprovalProfileIdV1 } from '../../actions/approvalProfileIdV1.js';
import { readSessionWorkCapacityV1, SessionWorkCapacityLimitV1Schema } from '../work/workCapacityV1.js';
import { ConnectedServiceBindingsV2Schema, type ConnectedServiceBindingsV2 } from '../../connect/connectedServiceBindings.js';
import { CodingPromptBehaviorV1Schema } from '../../prompts/codingPromptBehaviorV1.js';
import { RoleWorkspaceWritesV1Schema } from '../../prompts/roles/roleWorkspaceWritesV1.js';
import { ProviderDefaultModelSelectionsByAgentTargetKeyV1Schema } from '../../providers/selection/v1.js';
import type { ConnectedAccountPoolStartMemberV4, ActiveConnectedAccountPoolMemberV4, QualifiedConnectedAccountGroupRef } from '../../connect/qualifiedConnectedAccountsV4.js';
import { createPoolWithoutAccountRefusalV1, createSharedPoolRunSignInRefusalV1, packWorkflowStartContentV1, resolveSharedPoolStartModelV1, type WorkflowRunSignInsV1 } from '../../workflows/workflowRunSignInsV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { AdmittedSessionBirthSettingsV1Schema, type SessionStartSettingsV1 } from './sessionStartProvenanceV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { projectSessionApprovalProfilePolicyV1, SessionApprovalProfilePolicyV1Schema, type ApprovalProfileV1, type SessionApprovalProfilePolicyV1 } from '../../actions/approvalProfileActionRowV1.js';
import { HELPER_QUIET_REPORT_SETTING_ID, SessionMessageCollectBirthV1Schema, type LeveledSettingChoicesV1 } from '../../teams/leveledSettingsV1.js';
import type { ActionExecuteFailure } from '../../actions/actionExecutionResult.js';
import { SessionOwnerMetadataV1Schema, type SessionSentSecretsV1 } from '../metadata/sessionMetadataSchemasV1.js';
import { parseSavedSecretRefV1 } from '../../account/settings/savedSecretReferenceV1.js';
import type { AcpCatalogDefinitionV1 } from '../../acp/catalog/catalogSchemasV1.js';
import { listSelectedProviderSessionGrantsV1, SelectedProviderConnectionWithoutCredentialsV1Schema, type selectProviderConnectionForActionV1 } from '../../providers/connections/selectedConnectionV1.js';
import { areConnectedAccountSessionModelRefsEqual, type ConnectedAccountSessionModelRefV2, type SessionModelSelectionV2, type SessionModelSelection } from '../../providers/selection/v2.js';
import type { DaemonProviderModelProjectionGroupV1, DaemonProviderModelProjectionResponseV1 } from '../../rpc/providers.js';
import type { ConnectedServiceCredentialKind } from '../../connect/connectedServiceCredentialKind.js';
import { ProviderModelDescriptorV1Schema } from '../../models/descriptor.js';
import { ConnectedServiceCredentialKindSchema } from '../../connect/connectedServiceCredentialKind.js';
import { readSessionModelSelectionProviderConnectionId } from '../../providers/selection/v2.js';
import type { AgentExecutionTargetV1 } from '../../agents/executionTargetV1.js';
import { AiLaunchProfileV1Schema, isLaunchProfileV2, type AiLaunchProfile } from '../../profiles/read.js';
import { listSecretReferenceOverlayV1BindingNames, readLaunchValuesPresetIdV1, readSecretReferenceOverlayV1Reference,
  type AdmittedPresetSecretBindingsV1, type SavedSecretReferenceV1, type SecretReferenceOverlayV1 } from '../../profiles/secretReferenceOverlayV1.js';
import { mergeSessionBirthMemoryV1, type SessionBirthMemoryV1 } from '../context/sessionContextV1.js';
import { HappierReplayWritableMaxSeedCharsSchema } from '../replaySeedBudget.js';
import { SessionRollbackRangesV1Schema } from '../metadata/sessionRollbackRangesV1.js';
import { decodeBase64 } from '../../crypto/base64.js';
import { digestScopedSessionKey } from '../../crypto/scopedSessionKeyDigestV1.js';
import { FIRST_PROMPT_FORK_STRATEGY, readSessionInheritedTranscriptEdge } from '../metadata/sessionForkV1.js';
import { SECRET_ENVIRONMENT_VARIABLE_NAME_PATTERN } from '../../profiles/environmentVariables.js';
import { listRequesterRoleIdsV1, RequesterRolesV1Schema } from '../../prompts/roles/requesterRolesV1.js';
import { PromptStackPreparationError } from '../../prompts/library/promptStackArtifactHeaderV1.js';
import { PromptStackEntryV1Schema, type PromptStackEntryV1 } from '../../prompts/library/promptStacksV1.js';
import { resolveWorkspaceSyncExecutionMachineIdV1 } from '../../workspaces/workspaceSyncTopology.js';
import { ManagedMachineForegroundCreationSetupV1Schema } from '../../machines/managed/managedMachinePresetV1.js';
import { normalizeWorkspaceRootPathV1 } from '../../workspaces/workspaceRefResolutionV1.js';
import { REVIEW_INSTRUCTIONS_PROJECT_CONTEXT_ENTRY_ID_V1, StartProjectV1Schema, type StartProjectV1 } from '../../projects/projectAccountRowsV1.js';
import type { PreparedStartProjectV1 } from '../../projects/projectRequestRowsV1.js';
import { PROJECT_SETUP_REVIEW_UNAVAILABLE_V1 } from '../../projects/projectSetupV1.js';
import { prepareRestrictedStartPromptsV1, RestrictedStartPromptsV1Schema, type RestrictedStartPromptPortsV1, type RestrictedStartPromptsV1 } from './restrictedStartPromptsV1.js';
import type { AdmittedAgentAccountSettingsV1 } from './sessionStartProvenanceV1.js';
import { readStartAgentSecretsV1, refuseStartAgentV1, RestrictedStartAgentV1Schema, splitStartAgentSecretsV1, type RunOwnAgentV1 } from './restrictedStartAgentV1.js';
import { listStartToolKeysV1, prepareRestrictedStartToolServersV1, RestrictedStartToolServersV1Schema, type RestrictedStartToolServersInputV1 } from './restrictedStartToolServersV1.js';
import type { SessionTeamCredentialBindingIntentListV1 } from '../../teams/credentials/sessionBindingIntentV1.js';
import type { QualifiedConnectedAccountRef } from '../../connect/qualifiedConnectedAccountPersistence.js';
import { parseQualifiedPluginContributionKey } from '../../plugins/contributionIdentity.js';
import { buildQualifiedPluginContributionKey } from '../../plugins/contributionKey.js';
import { StartSkillV1Schema, type StartSkillV1 } from '../../deployments/machineSessionSecretGrantContentV1.js';
import type { SessionCapabilitySelectionV1 } from '../../reach/sessionCapabilitySelectionV1.js';
import { listSessionSkillCandidatesV1, resolveSessionCapabilitiesV1 } from '../../reach/resolveSessionCapabilitiesV1.js';
import { isReachPlaceApplicableV1, isReachRuleAgentApplicableV1, type ReachContextV1 } from '../../reach/resolveReachV1.js';
import type { StoredSkillRuleV1 } from '../../reach/reachRuleV1.js';
import type { FeatureId } from '../../features/catalog.js';
import { readKeptOwnAgentVersionV1, type KeptOwnAgentVersionV1, type OwnAgentVersionSourceV1 } from '../../workflows/armedWorkflowCopyV1.js';
import { ScmGitIdentitySchema, type ScmGitIdentity } from '../../scm/gitIdentity.js';
import { readSessionStartSourceV1 } from './sessionStartConnectedServicesV1.js';
import type { SessionSpawnNewSelectionV2 } from './sessionSpawnNewSelectionV2.js';
import type { SessionDirectoryIntentV1 } from './sessionDirectoryIntentV1.js';
import { SessionWorkDepthV1Schema } from './sessionWorkDepthV1.js';
import { DiscussionReservedParticipantLaunchV1Schema, type DiscussionReservedParticipantLaunchV1 } from '../../discussions/modelParticipantLaunch.js';
import { projectPromptBundleActionEntriesV1, readSkillBundleContentV1, readSkillBundleMarkdownV1 } from '../../prompts/library/promptBundleShapeV1.js';
import { readBackgroundRunAgentTargetV1 } from '../../execution/runs/runPrimitives.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { SessionCapabilitySelectionV1Schema, setSessionCapabilitySelectionItemV1 } from '../../reach/sessionCapabilitySelectionV1.js';
import { isCrewRowPresetEligibleV1 } from '../crews/openCrewStartDocumentsV1.js';
import type { RunStartContentOmissionsV1 } from '../messages/sessionCapabilityNoticeV1.js';
import { FIRST_PARTY_SKILL_METADATA_V1 } from '../../prompts/library/skills/firstPartySkillReachV1.js';
import { isPluginSkillIdV1, readSkillLockV1, readStoredSkillFrontmatterV1, type SkillLockV1 } from '../../prompts/library/skills/skillLibraryItemV1.js';

type ProfileEnvironmentVariable = Readonly<{ name: string; value: string; isSecret?: boolean | undefined }>;

function listProfileEnvironmentVariables(profile: AiLaunchProfile): readonly ProfileEnvironmentVariable[] {
  return isLaunchProfileV2(profile) ? profile.extraEnvironmentVariables : profile.environmentVariables;
}

/** A `${NAME}` reference names where a value comes from; only a literal is a secret value. */
function isLiteralSecret(variable: ProfileEnvironmentVariable): boolean {
  return (variable.isSecret ?? SECRET_ENVIRONMENT_VARIABLE_NAME_PATTERN.test(variable.name)) && variable.value !== '' && !/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/u.test(variable.value);
}

/** Facts of the requester's own catalog row. They address that Account, so they stay on its device. */
const PROFILE_SOURCE_FIELDS = ['artifactId', 'secretBindings', 'shared', 'viewOnly', 'revision', 'enabled',
  'promptStack', 'skillSeeds', 'profileRecordRevision'] as const satisfies readonly (keyof AiLaunchProfile)[];

export const RestrictedStartLaunchProfileV1Schema = lazyZodSchema(() => AiLaunchProfileV1Schema.check(
  z.refine(profile => PROFILE_SOURCE_FIELDS.every(field => profile[field] === undefined), 'Start values carry only the profile body'),
  z.refine(profile => !listProfileEnvironmentVariables(profile).some(isLiteralSecret), 'Start values carry no secret value')));
export type RestrictedStartLaunchProfileV1 = z.infer<typeof RestrictedStartLaunchProfileV1Schema>;

export async function prepareRestrictedStartLaunchProfileV1(profileId: string,
  read: (id: string) => Promise<AiLaunchProfile | null>, crew?: Readonly<{ roleId?: string }>) {
  const selected = await read(profileId);
  if (!selected || selected.id !== profileId || (crew && !isCrewRowPresetEligibleV1(selected, crew.roleId))) {
    return refuse('profile_launch_unavailable', `Preset '${profileId}' is unavailable.`, { profileId });
  }
  const libraryParts = [...(selected.promptStack?.length ? ['instructions'] : []), ...(selected.skillSeeds?.length ? ['skills'] : [])];
  if (!crew && libraryParts.length > 0) {
    return refuse('profile_launch_unavailable',
      `Preset '${selected.name}' adds ${libraryParts.join(' and ')} from your library, which that Machine can't read.`, { profileId });
  }
  const literals = listProfileEnvironmentVariables(selected).filter(isLiteralSecret);
  const body = Object.fromEntries(Object.entries(selected).filter(([field]) =>
    !PROFILE_SOURCE_FIELDS.some(source => source === field))) as AiLaunchProfile;
  const launchProfile = literals.length === 0 ? body : isLaunchProfileV2(body)
    ? { ...body, extraEnvironmentVariables: body.extraEnvironmentVariables.filter(variable => !isLiteralSecret(variable)) }
    : { ...body, environmentVariables: body.environmentVariables.filter(variable => !isLiteralSecret(variable)) };
  return { ok: true as const, launchProfile, literals, secretBindings: selected.secretBindings,
    ...(crew ? { crewContent: { promptStack: selected.promptStack, skillSeeds: selected.skillSeeds } } : {}) };
}

type StartEnvironmentInput = Readonly<{
  secretReferenceOverlay?: SecretReferenceOverlayV1;
  environmentVariables?: Readonly<Record<string, string>>;
}>;
type PreparedLaunchProfile = Extract<Awaited<ReturnType<typeof prepareRestrictedStartLaunchProfileV1>>, { ok: true }>;
type StartSecretRefusal = Parameters<typeof refuseSavedSecret>[1];

function selectExplicitStartSecrets(input: StartEnvironmentInput) {
  const bindings = new Map<string, SavedSecretReferenceV1>();
  const { secretReferenceOverlay: overlay } = input;
  if (overlay) for (const name of listSecretReferenceOverlayV1BindingNames(overlay)) {
    const reference = readSecretReferenceOverlayV1Reference(overlay, name)!;
    if (reference.revision === undefined || parseSavedSecretRefV1(reference.ref).kind !== 'shared_resource') {
      return refuseSavedSecret(name, 'not_shareable');
    }
    bindings.set(name, reference);
  }
  return { ok: true as const, bindings };
}

function selectPresetStartSecrets(profile: PreparedLaunchProfile | undefined, input: StartEnvironmentInput,
  hasReference: (name: string) => boolean, select: (name: string, ref: string) => ActionExecuteFailure | null) {
  for (const { name, kind, required } of profile?.launchProfile.envVarRequirements ?? []) {
    if ((kind ?? 'secret') !== 'secret' || hasReference(name)) continue;
    const ref = profile?.secretBindings?.[name];
    const refusal = ref ? select(name, ref) : required && !input.environmentVariables?.[name]
      && !profile?.literals.some(variable => variable.name === name) ? refuseSavedSecret(name, 'missing') : null;
    if (refusal) return refusal;
  }
  return null;
}

function readPresetStartLiterals(literals: readonly ProfileEnvironmentVariable[], input: StartEnvironmentInput,
  hasReference: (name: string) => boolean): Record<string, string> {
  return Object.fromEntries(literals.filter(({ name }) => !hasReference(name)
    && !Object.hasOwn(input.environmentVariables ?? {}, name)).map(({ name, value }) => [name, value]));
}

function selectRunStartSecretBindings(input: StartEnvironmentInput, profile: PreparedLaunchProfile | undefined) {
  const selected = selectExplicitStartSecrets(input);
  if (!selected.ok) return selected;
  const { bindings } = selected;
  const refusal = selectPresetStartSecrets(profile, input, name => bindings.has(name), (name, ref) => {
    if (parseSavedSecretRefV1(ref).kind !== 'shared_resource') return refuseSavedSecret(name, 'not_shareable');
    bindings.set(name, { ref });
    return null;
  });
  return refusal ?? selected;
}

export type RestrictedWorkflowOwnAgentStartV1 = StartEnvironmentInput & Readonly<{ definitionId: string; profileId?: string | null }>;

export type WorkflowOwnAgentPresetCheckV1 = (
  definitionId: string, secrets: ReturnType<typeof splitStartAgentSecretsV1>['secrets'],
) => Promise<ActionExecuteFailure | null>;

/** Compare the Preset and the Agent's bindings using the profiles already read for this launch. */
export function createWorkflowOwnAgentPresetCheckV1(starts: readonly RestrictedWorkflowOwnAgentStartV1[],
  readProfile: (id: string) => Promise<PreparedLaunchProfile | undefined>): WorkflowOwnAgentPresetCheckV1 {
  return async (definitionId, secrets) => {
    for (const start of starts) {
      if (start.definitionId !== definitionId || !(start.profileId || start.secretReferenceOverlay)) continue;
      const profile = start.profileId ? await readProfile(start.profileId) : undefined;
      const selected = selectRunStartSecretBindings(start, profile);
      if (!selected.ok) return selected;
      for (const [name, value] of secrets) {
        const ref = selected.bindings.get(name)?.ref;
        if (value.t === 'savedSecret' && ref !== undefined && ref !== value.secretId) return refuseSavedSecret(name, 'conflict');
      }
    }
    return null;
  };
}

/** A remote Run opens the same explicit and Preset choices as a Session before sending the sealed start. */
export async function prepareRestrictedRunStartEnvironmentV1(input: StartEnvironmentInput,
  profile: PreparedLaunchProfile | undefined,
  read: (binding: SavedSecretReferenceV1) => Promise<{ value: string } | { reason: StartSecretRefusal }>,
  expectedSources?: Readonly<Record<string, string | null>>,
  checkSavedSecrets?: (bindings: ReadonlyMap<string, SavedSecretReferenceV1>) => Promise<ActionExecuteFailure | null>) {
  const selected = selectRunStartSecretBindings(input, profile);
  if (!selected.ok) return selected;
  const { bindings } = selected;
  const values = new Map(Object.entries(readPresetStartLiterals(profile?.literals ?? [], input, name => bindings.has(name))));
  const sources = Object.fromEntries<string | null>([
    ...[...values.keys()].map(name => [name, null] as const),
    ...[...bindings].map(([name, { ref }]) => [name, ref] as const),
  ]);
  if (expectedSources) {
    for (const name of new Set([...Object.keys(expectedSources), ...Object.keys(sources)])) {
      if (!Object.hasOwn(sources, name) || !Object.hasOwn(expectedSources, name) || sources[name] !== expectedSources[name]) {
        return refuseSavedSecret(name, 'unavailable');
      }
    }
  }
  if (checkSavedSecrets && bindings.size) {
    const failure = await checkSavedSecrets(bindings);
    if (failure) return failure;
  }
  const opened = new Map<string, Awaited<ReturnType<typeof read>>>();
  for (const [name, binding] of bindings) {
    const key = JSON.stringify([binding.ref, binding.revision]);
    const secret = opened.get(key) ?? await read(binding);
    opened.set(key, secret);
    if ('reason' in secret) return refuseSavedSecret(name, secret.reason);
    values.set(name, secret.value);
  }
  return { ok: true as const, environment: Object.fromEntries(values), sources };
}

/**
 * What a Session on another person's Machine can't read from its requester's Account: the selected custom
 * Agent's catalog entry, the selected launch profile, the selected Provider connection, the person's Roles, and the
 * picked model of their own AI account with the kind of that account. None carries a secret value; the connection
 * names its keys by reference, and selected secrets reach the Session as its own grants.
 * The Machine keeps these values to run the Session again.
 */
export type SessionHelperConnectedAccountDefaultsV1 = Record<string, ConnectedServiceBindingsV2>;
export const SessionHelperConnectedAccountDefaultsV1Schema: z.ZodMiniType<SessionHelperConnectedAccountDefaultsV1> =
  lazyZodSchema(() => z.record(z.string(), ConnectedServiceBindingsV2Schema));

/** The attached Run shape evaluated by the guest's approval and Agent-start settings. */
export const SESSION_HELPER_RUN_CHOICE_V1 = {
  intent: 'delegate', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
  runClass: 'bounded', ioMode: 'request_response',
} as const;

export type SessionHelperAdmissionV1 = Readonly<{
  workDepth: number;
  agentTargetKeys: readonly string[];
}>;
export const SessionHelperAdmissionV1Schema: z.ZodMiniType<SessionHelperAdmissionV1> = lazyZodSchema(() => z.strictObject({
  workDepth: SessionWorkDepthV1Schema,
  agentTargetKeys: z.array(z.string().check(z.minLength(1))).check(z.minLength(1)),
}));

export type BoundSessionHelperAdmissionV1 = Readonly<{
  accountId: string;
  sessionId: string;
  evaluated: SessionHelperAdmissionV1;
}>;
export const BoundSessionHelperAdmissionV1Schema: z.ZodMiniType<BoundSessionHelperAdmissionV1> = lazyZodSchema(() => z.strictObject({
  accountId: z.string().check(z.minLength(1)),
  sessionId: z.string().check(z.minLength(1)),
  evaluated: SessionHelperAdmissionV1Schema,
}));

/** Host-private projection of the decision consumed by the attached Run owner. */
export type AdmittedRestrictedSessionRunStartV1 = Readonly<{
  accountId: string;
  sessionId: string;
  targetKey: string;
  inheritsSessionAgent?: true;
  agentStartAdmission: Pick<import('../../account/settings/admitAgentStartV1.js').StampedStartV1, 'workDepth' | 'workspaceWrites'>;
}>;
export const AdmittedRestrictedSessionRunStartV1Schema: z.ZodMiniType<AdmittedRestrictedSessionRunStartV1> = lazyZodSchema(() => z.strictObject({
  accountId: z.string().check(z.minLength(1)),
  sessionId: z.string().check(z.minLength(1)),
  targetKey: z.string().check(z.minLength(1)),
  inheritsSessionAgent: z.optional(z.literal(true)),
  agentStartAdmission: z.strictObject({
    workDepth: SessionWorkDepthV1Schema,
    workspaceWrites: z.optional(RoleWorkspaceWritesV1Schema),
  }),
}));

/** The one Discussion a Session takes part in and its key: all that its computer gets of the person's Discussions. */
export type HeldDiscussionV1 = Readonly<{ discussionId: string; dataKey: string }>;
export const HeldDiscussionV1Schema: z.ZodMiniType<HeldDiscussionV1> = lazyZodSchema(() => z.strictObject({
  discussionId: z.string().check(z.minLength(1)),
  dataKey: z.string().check(z.base64(), z.refine(value => decodeBase64(value).length === 32)),
}));

const StartedParticipantLaunchV1Schema: z.ZodMiniType<DiscussionReservedParticipantLaunchV1> = lazyZodSchema(() => DiscussionReservedParticipantLaunchV1Schema);

const RestrictedSessionStartValuesObjectV1Schema = lazyZodSchema(() => z.strictObject({
  agent: z.optional(RestrictedStartAgentV1Schema),
  /** The admitted child depth for a scoped Agent start whose parent stays on the requester's device. */
  agentStartWorkDepth: z.optional(SessionWorkDepthV1Schema),
  codingPromptBehaviorV1: z.optional(CodingPromptBehaviorV1Schema),
  launchProfile: z.optional(RestrictedStartLaunchProfileV1Schema),
  approvalProfile: z.optional(SessionApprovalProfilePolicyV1Schema),
  automaticUsageLimitWait: z.optional(z.boolean()),
  sessionHelperAdmissionV1: z.optional(SessionHelperAdmissionV1Schema),
  defaultsByAgentTargetKey: z.optional(SessionHelperConnectedAccountDefaultsV1Schema),
  providerDefaultModelSelectionsByAgentTargetKeyV1: z.optional(ProviderDefaultModelSelectionsByAgentTargetKeyV1Schema),
  sessionMessageCollect: z.optional(SessionMessageCollectBirthV1Schema),
  sessionStartSettings: z.optional(AdmittedSessionBirthSettingsV1Schema),
  provider: z.optional(SelectedProviderConnectionWithoutCredentialsV1Schema),
  /** The tool servers this start would use. */
  mcp: z.optional(RestrictedStartToolServersV1Schema),
  /** Without its person's sign-in a start carries at most the one Role it starts with. */
  roles: z.optional(RequesterRolesV1Schema),
  bringsCrewStarts: z.optional(z.literal(true)),
  /** Other own Agents named by retained Crew rows travel in the Session's start-environment grant. */
  bringsRunOwnAgents: z.optional(z.literal(true)),
  /** Only the selected Agent's secret variables, including those brought by individual Saved Secret grants. */
  agentSecretEnvironmentNames: z.optional(z.array(z.string().check(z.minLength(1))).check(z.minLength(1))),
  /** Which variables the Session's `startEnvironment` grant brings. */
  secretEnvironmentNames: z.optional(z.array(z.string().check(z.minLength(1))).check(z.minLength(1))),
  /** The Skills chosen for this Session and those its person's rules add (`rule`). One with a version comes with its files in the
   *  Session's `startSkills` grant. */
  skills: z.optional(z.array(z.strictObject({ skillId: z.string().check(z.minLength(1)), name: z.string().check(z.minLength(1)),
    digest: z.optional(z.string().check(z.minLength(1))), rule: z.optional(z.literal(true)) })).check(z.minLength(1))),
  /** The rules may add more than `skills` names: the person's device could not judge every one of them. */
  skillsIncomplete: z.optional(z.literal(true)),
  /** The person's own prompts. Absent when they have none. */
  prompts: z.optional(RestrictedStartPromptsV1Schema),
  /** The lead's owner captured the Crew's birth memory. Its usable text is part of prompts. */
  crewLeadMemoryEnabled: z.optional(z.boolean()),
  /** The person's own name for commits. A name set in the repository still wins. */
  gitIdentity: z.optional(ScmGitIdentitySchema),
  /** The Session's `startProject` grant brings the person's own Project in its folder. */
  project: z.optional(z.literal(true)),
  /** The Discussion this Session answers in, for a participant that starts without its person's sign-in. */
  discussion: z.optional(HeldDiscussionV1Schema),
  /** What the person's device reserved in that Discussion. The start itself names accounts and secrets in another form. An encrypted start seals it. */
  discussionParticipantLaunch: z.optional(StartedParticipantLaunchV1Schema),
  /** Setup for the newly rented computer, carried only inside the sealed first start. */
  creationSetup: z.optional(ManagedMachineForegroundCreationSetupV1Schema),
  /** The already-effective quiet report interval of the same encrypted Session being moved. */
  tellLeadWhenQuietAfterMs: SessionOwnerMetadataV1Schema.shape.runtime._zod.def.innerType.shape.tellLeadWhenQuietAfterMs,
  /** For a Session that moves here, or copies another one's conversation: what its person's own computer would know when it writes the Agent's recap. */
  recap: z.optional(z.strictObject({
    maxSeedChars: z.optional(HappierReplayWritableMaxSeedCharsSchema),
    sessionRollbackRangesV1: z.optional(SessionRollbackRangesV1Schema),
    /** The Session is a fork. The messages it took over belong to another Session, whose key stays with its person. */
    beganAsFork: z.optional(z.literal(true)),
    /** This start creates a new Session that goes on from the same person's other Session here, up to and including this message. */
    copies: z.optional(z.strictObject({ sessionId: z.string().check(z.minLength(1)), upToSeqInclusive: z.number().check(z.int(), z.nonnegative()),
      /** `digestScopedSessionKey` of that other Session. */
      sessionKeyDigest: z.string().check(z.regex(/^[a-f0-9]{64}$/)) })),
  })),
  connectedAccountModel: z.optional(z.strictObject({ descriptor: ProviderModelDescriptorV1Schema,
    credentialKind: z.optional(ConnectedServiceCredentialKindSchema) })),
}));
function helperLoanTargetsWereEvaluated(values: Readonly<{
  sessionHelperAdmissionV1?: SessionHelperAdmissionV1 | undefined;
  defaultsByAgentTargetKey?: SessionHelperConnectedAccountDefaultsV1 | undefined;
  providerDefaultModelSelectionsByAgentTargetKeyV1?: z.infer<typeof ProviderDefaultModelSelectionsByAgentTargetKeyV1Schema> | undefined;
}>): boolean {
  const loanTargets = [
    ...Object.keys(values.defaultsByAgentTargetKey ?? {}),
    ...Object.keys(values.providerDefaultModelSelectionsByAgentTargetKeyV1 ?? {}),
  ];
  return loanTargets.every(target => values.sessionHelperAdmissionV1?.agentTargetKeys.includes(target));
}
const helperLoanEvaluationError = 'Helper account choices require evaluation for the same Agent';

export const RestrictedSessionStartValuesV1Schema = lazyZodSchema(() => RestrictedSessionStartValuesObjectV1Schema.check(
  z.refine(helperLoanTargetsWereEvaluated, helperLoanEvaluationError),
));
export type RetainedRestrictedSessionStartValuesV1 = Omit<RestrictedSessionStartValuesV1, 'creationSetup' | 'tellLeadWhenQuietAfterMs'>;
export const RetainedRestrictedSessionStartValuesV1Schema: z.ZodMiniType<RetainedRestrictedSessionStartValuesV1> =
  lazyZodSchema(() => z.omit(RestrictedSessionStartValuesObjectV1Schema, { creationSetup: true, tellLeadWhenQuietAfterMs: true })
    .check(z.refine(helperLoanTargetsWereEvaluated, helperLoanEvaluationError)));

export type RestrictedSessionStartValuesV1 = Readonly<z.infer<typeof RestrictedSessionStartValuesV1Schema>>;

/** The receiver can settle inherited quiet policy for an opaque Session. Its owner envelope cannot record that choice yet. */
export function projectSealedSessionStartSettingsV1(
  applied: SessionStartSettingsV1 | undefined, authored: LeveledSettingChoicesV1 | undefined,
): SessionStartSettingsV1 | undefined {
  if (!applied || Object.keys(applied).length === 0) return undefined;
  if (authored?.[HELPER_QUIET_REPORT_SETTING_ID]) return applied;
  const { [HELPER_QUIET_REPORT_SETTING_ID]: _quiet, ...record } = applied;
  return Object.keys(record).length > 0 ? record : undefined;
}

export type RestrictedRunStartContentV1 = Readonly<Pick<RestrictedSessionStartValuesV1, 'skills' | 'skillsIncomplete' | 'prompts' | 'mcp'> & {
  startSkills?: StartSkillV1[] | undefined;
  toolKeys?: Record<string, string> | undefined;
  project?: { directory: string; grant: StartProjectV1 } | undefined;
}>;

/** Selected content held inside the installation's sealed Run material. */
export const RestrictedRunStartContentV1Schema: z.ZodMiniType<RestrictedRunStartContentV1> = lazyZodSchema(() => z.strictObject({
  skills: RestrictedSessionStartValuesV1Schema.shape.skills,
  skillsIncomplete: RestrictedSessionStartValuesV1Schema.shape.skillsIncomplete,
  startSkills: z.optional(z.array(StartSkillV1Schema).check(z.minLength(1))),
  prompts: RestrictedSessionStartValuesV1Schema.shape.prompts,
  mcp: RestrictedSessionStartValuesV1Schema.shape.mcp,
  toolKeys: z.optional(z.record(z.string(), z.string())),
  project: z.optional(z.strictObject({ directory: z.string().check(z.minLength(1)), grant: StartProjectV1Schema })),
}));
export function readRestrictedRunStartProjectV1(content: RestrictedRunStartContentV1 | undefined, cwd: string): StartProjectV1 | undefined {
  const project = content?.project;
  if (!project) return undefined;
  const root = normalizeWorkspaceRootPathV1(cwd);
  return root !== null && root === normalizeWorkspaceRootPathV1(project.directory) ? project.grant : undefined;
}

type SessionRecap = NonNullable<RestrictedSessionStartValuesV1['recap']>;
type RecapSource = Readonly<{
  maxSeedChars?: number;
  sessionRollbackRangesV1?: SessionRecap['sessionRollbackRangesV1'];
  forkV1?: unknown;
}>;

export function projectSessionStartRecap(source: RecapSource): SessionRecap {
  const { maxSeedChars, sessionRollbackRangesV1 } = source;
  return {
    ...(maxSeedChars === undefined ? {} : { maxSeedChars }),
    ...(sessionRollbackRangesV1 ? { sessionRollbackRangesV1 } : {}),
    ...(readSessionInheritedTranscriptEdge(source.forkV1) ? { beganAsFork: true } : {}),
  };
}

/** The private operand of a scoped child start. The copy gets its own id and key. */
export type CopiedSessionStart = ReturnType<typeof projectCopiedSessionStart>;

export function projectCopiedSessionStart(source: RecapSource & Readonly<{
  sessionId: string;
  sourceMetadata: unknown;
  upToSeqInclusive: number;
  requestId: string;
  createdAtMs: number;
  draft?: Readonly<{ text: string; sourceMessageId?: string }>;
  agentAccountSettings?: AdmittedAgentAccountSettingsV1;
}> & (Readonly<{ firstPrompt: true }> | Readonly<{ firstPrompt: false; dataKey: Uint8Array }>)) {
  const { sessionId, upToSeqInclusive, requestId, createdAtMs, firstPrompt, draft } = source;
  const workCapacityLimit = readSessionWorkCapacityV1(source.sourceMetadata)?.limit;
  const recap: SessionRecap | undefined = firstPrompt ? undefined : {
    ...projectSessionStartRecap(source),
    copies: { sessionId, upToSeqInclusive, sessionKeyDigest: digestScopedSessionKey(sessionId, source.dataKey) },
  };
  return {
    ...(recap ? { recap } : {}),
    ...(source.agentAccountSettings ? { agentAccountSettings: source.agentAccountSettings } : {}),
    ...(workCapacityLimit === undefined ? {} : { workCapacityLimit }),
    ownerMetadata: {
      forkV1: { v: 1 as const, parentSessionId: sessionId, parentCutoffSeqInclusive: upToSeqInclusive, createdAtMs,
        strategy: firstPrompt ? FIRST_PROMPT_FORK_STRATEGY : 'replay', requestId },
      ...(draft ? { forkInitialPromptV1: { v: 1 as const, createdAtMs, ...draft } } : {}),
    },
  };
}

/** A readable start carries one Role and tool-server names, with no sealed handoff data. */
export const ReadableRestrictedSessionStartValuesV1Schema = lazyZodSchema(() => z.strictObject({
  ...RestrictedSessionStartValuesObjectV1Schema.shape,
  accountMode: z.optional(z.literal('plain')),
}).check(
  z.refine(values => values.recap === undefined && values.tellLeadWhenQuietAfterMs === undefined, 'A readable start carries no sealed handoff data'),
  z.refine(values => values.agentStartWorkDepth === undefined, 'A readable start carries no scoped Agent depth'),
  z.refine(values => values.creationSetup === undefined, 'A readable start carries no private creation setup'),
  z.refine(values => values.discussion === undefined, 'A readable start carries no Discussion key'),
  z.refine(values => (values.accountMode === 'plain') === (values.sessionHelperAdmissionV1 !== undefined),
    'A readable helper answer names its plain Account mode'),
  z.refine(helperLoanTargetsWereEvaluated, helperLoanEvaluationError),
  z.refine(values => !values.mcp?.servers.some(server => server.entry !== undefined), 'A readable start carries only tool-server names'),
  z.refine(values => !values.roles || listRequesterRoleIdsV1(values.roles).length <= 1, 'Such a start brings only the Role it starts with'),
));

export type ReadableRestrictedSessionStartValuesV1 = z.infer<typeof ReadableRestrictedSessionStartValuesV1Schema>;

export type PreparedRestrictedSessionStartV1 = Readonly<{
  ok: true;
  crewBirthMemory?: ReturnType<typeof mergeSessionBirthMemoryV1>;
  startValues?: RestrictedSessionStartValuesV1;
  /** The complete secret selection of this start, with the defaults its profile and Agent name. */
  secretReferenceOverlay?: SecretReferenceOverlayV1;
  /** Secret values that are not one saved secret of their own. They leave this device only as the Session's `startEnvironment` grant. */
  secretEnvironment?: Readonly<Record<string, string>>;
  /** The files of the Skills in `startValues.skills` that have a version. They leave this device only as the Session's `startSkills` grant. */
  startSkills?: readonly StartSkillV1[];
  /** The person's own Project in the start's folder. It leaves this device only as the Session's `startProject` grant. */
  startProject?: StartProjectV1;
  /** The start's account choices with each Pool replaced by the account it uses now. Present only when it named a Pool, or no
   *  account and the person has a default for this Agent. */
  connectedServices?: ConnectedServiceBindingsV2;
  modelSelection?: SessionModelSelectionV2;
}>;

function refuse(errorCode: string, error: string, details: Readonly<Record<string, unknown>>): ActionExecuteFailure {
  return { ok: false, errorCode, error, effectAttempted: false, details };
}

export function refuseSavedSecret(name: string, reason: 'not_shareable' | 'belongs_to_somebody_else' | 'unavailable' | 'linked_to_vault' | 'conflict' | 'missing'): ActionExecuteFailure {
  const errors = {
    not_shareable: `The saved secret for '${name}' can't be sent to that Machine. In Saved Secrets, save a secret you own as Shared, then select it.`,
    belongs_to_somebody_else: `The saved secret for '${name}' belongs to somebody else and can't be sent to another person's computer. Choose a Shared secret you own.`,
    unavailable: `The saved secret for '${name}' is unavailable.`,
    linked_to_vault: `The saved secret for '${name}' is linked to a vault, which can't be read on that Machine. Save the value itself in Saved Secrets, or start on another Machine of your own.`,
    conflict: `The preset and the Agent select different saved secrets for '${name}'.`,
    missing: `Select a saved secret for '${name}' to start on that Machine.`,
  };
  return refuse('saved_secret_unavailable', errors[reason], { name, reason: reason === 'belongs_to_somebody_else' ? 'not_shareable' : reason });
}

export { refuseStartAgentV1 };

/**
 * This person's own Agents among those a Run uses, as they go along with it. A background Run names one Agent, which must exist.
 * A Workflow may name one that is gone for a step it never reaches, so there only that step stops.
 */
export async function prepareRunOwnAgentsV1(agentTargets: Iterable<AgentExecutionTargetV1>, input: Readonly<{
  required: boolean;
  skipUnavailableSecrets?: true;
  checkPresetBindings?: WorkflowOwnAgentPresetCheckV1;
  readAgentDefinition(definitionId: string): Promise<AcpCatalogDefinitionV1 | null>;
  readSavedSecretValues: Parameters<typeof readStartAgentSecretsV1>[1];
}>): Promise<Readonly<{ ok: true; ownAgents: RunOwnAgentV1[] }> | ActionExecuteFailure> {
  const ownAgents: RunOwnAgentV1[] = [];
  for (const definitionId of new Set([...agentTargets].flatMap(target => target.definitionId ? [target.definitionId] : []))) {
    const definition = await input.readAgentDefinition(definitionId);
    if (!definition) {
      if (input.required) return refuseStartAgentV1(definitionId);
      continue;
    }
    const { agent, secrets } = splitStartAgentSecretsV1(definition);
    if (input.checkPresetBindings) {
      const conflict = await input.checkPresetBindings(definitionId, secrets);
      if (conflict) return conflict;
    }
    const values = await readStartAgentSecretsV1(secrets, input.readSavedSecretValues);
    if (!values.ok) {
      if (input.skipUnavailableSecrets) continue;
      return refuseSavedSecret(values.name, values.reason);
    }
    ownAgents.push({ definition: agent, ...(secrets.size > 0 ? { secretEnvironment: values.environment } : {}) });
  }
  return { ok: true, ownAgents };
}

/**
 * The own Agents a schedule on another person's computer keeps, and which version of each that is.
 * An explicit save requires the definitions it can resolve for fixed Agent steps. During renewal or for a deferred start,
 * a deleted Agent stays out, so its step can say so.
 * A deleted saved key stays out. A key that's still there but can't be read fails instead, preserving the existing copy.
 */
export async function prepareKeptOwnAgentsV1(agentTargets: Iterable<AgentExecutionTargetV1>, input: Readonly<{
  requiredDefinitionIds?: ReadonlySet<string>;
  readOwnAgentVersionSource(definitionIds: readonly string[]): Promise<OwnAgentVersionSourceV1>;
  readSavedSecretValues: Parameters<typeof readStartAgentSecretsV1>[1];
}>): Promise<Readonly<{ ok: true; ownAgents: RunOwnAgentV1[]; versions: KeptOwnAgentVersionV1[] }> | ActionExecuteFailure> {
  const own = new Map([...agentTargets].flatMap(target => target.definitionId ? [[target.definitionId, target] as const] : []));
  if (own.size === 0) return { ok: true, ownAgents: [], versions: [] };
  // The versions are read first: what changes in between is only saved once more.
  const source = await input.readOwnAgentVersionSource([...own.keys()]);
  const versions = [...own.keys()].map(definitionId => readKeptOwnAgentVersionV1(definitionId, source));
  const missing = versions.find(({ definitionId, updatedAt }) => updatedAt === null && input.requiredDefinitionIds?.has(definitionId));
  if (missing) return refuse('target_unavailable', 'target_unavailable', { code: 'target_unavailable', reason: 'engine_unavailable' });
  const there = versions.filter(({ updatedAt, secrets }) => updatedAt !== null && secrets.every(({ revision }) => revision !== null));
  const prepared = await prepareRunOwnAgentsV1(there.map(({ definitionId }) => own.get(definitionId)!), { required: true,
    readAgentDefinition: async definitionId => source.definitions.find(({ id }) => id === definitionId) ?? null,
    readSavedSecretValues: input.readSavedSecretValues });
  return prepared.ok ? { ...prepared, versions } : prepared;
}

export type RestrictedStartSecretRevisionsV1 = ReadonlyMap<string, number | 'linked_to_vault'>;

/** This person's own rules for where a Skill is on, and what this device knows about the start they apply to. */
export type RestrictedStartSkillRulesV1 = Readonly<{
  rules: readonly StoredSkillRuleV1[];
  machineId: string;
  /** The Project of the start's folder, null for none and undefined while that is unknown. Asked only for a rule that names a Project. */
  readProjectKey(directory: string): Promise<string | null | undefined>;
  isFeatureEnabled(featureId: FeatureId): boolean;
}>;

type StoredSkillV1 = Readonly<{ header: unknown; body?: unknown }>;

function projectStartSkill(skillId: string, artifact: StoredSkillV1) {
  const content = readSkillBundleContentV1(artifact);
  if (!content) return null;
  const { sourceFolderName } = readSkillLockV1(artifact.header);
  return { name: content.frontmatter.name, digest: content.digest, skill: { skillId, ...(sourceFolderName ? { sourceFolderName } : {}),
    files: projectPromptBundleActionEntriesV1(content.agentBody.entries) } satisfies StartSkillV1 };
}

/** The stored form every Skill reader opens, made again from the files a start brought. */
export function readStartSkillArtifactV1({ skillId, sourceFolderName, files }: StartSkillV1): Readonly<{ header: Readonly<Record<string, unknown>>; body: string }> {
  const skillLock: SkillLockV1 = { provenance: { kind: 'written' }, updatePolicy: 'manual', ...(sourceFolderName ? { sourceFolderName } : {}) };
  return { header: { v: 1, kind: 'prompt_bundle.v2', title: readStoredSkillFrontmatterV1(readSkillBundleMarkdownV1(files) ?? '').name ?? skillId, bundleSchemaId: 'skills.skill_md_v1', skillLock },
    body: JSON.stringify({ v: 1, entries: files, createdAtMs: 0, updatedAtMs: 0 }) };
}

/**
 * The Skills this Session gets by its person's own choice and rules, as their own Machine would decide it. `incomplete` when a rule
 * could add more and only the other Machine or a later read can tell. While no rule can be judged, only the chosen ones go.
 */
export async function selectStartSkills({ spawnInput, readSkillRules }: Pick<Parameters<typeof prepareRestrictedSessionStartV1>[0], 'spawnInput' | 'readSkillRules'>,
): Promise<Readonly<{ selected: readonly Readonly<{ skillId: string; rule?: true }>[]; incomplete?: true }>> {
  const chosen = spawnInput.capabilitySelection?.skills;
  const directory = spawnInput.directory?.kind === 'path' ? spawnInput.directory.path : null;
  try {
    const known = await readSkillRules();
    const projectKey = known && directory !== null && known.rules.some(rule => rule.target.t === 'project') ? await known.readProjectKey(directory) : null;
    if (known && projectKey !== undefined) {
      const { rules, machineId, isFeatureEnabled } = known;
      const identity = spawnInput.agentTarget?.identity;
      const context: ReachContextV1 = { machineId, machinePlatform: null, directory, projectKey, agentId: identity ? buildQualifiedPluginContributionKey(identity) : null };
      const { items } = resolveSessionCapabilitiesV1({ context, mcp: null, agentAcceptsUserMcp: false, isFeatureEnabled, selection: chosen ? { skills: chosen } : {},
        skills: { items: listSessionSkillCandidatesV1(rules, chosen).map(skillId => ({ skillId, name: skillId })), rules } }).skills;
      const settled = new Set(items.filter(item => item.selected || item.sessionOverride === 'removed').map(item => item.id));
      // Its Machine follows links and `~` when it compares folders. This device only has the text.
      const undecided = directory !== null && rules.some(rule => rule.enabled && !settled.has(rule.skillId) && rule.target.t === 'workspace'
        && rule.target.machineId === machineId && isReachRuleAgentApplicableV1(rule, context.agentId) && !isReachPlaceApplicableV1(rule.target, context));
      return { selected: items.filter(item => item.selected).map(item => ({ skillId: item.id,
        ...(item.sessionOverride === 'added' ? {} : { rule: true as const }) })),
        ...(undecided ? { incomplete: true } : {}) };
    }
  } catch {
    // Rules that can't be read don't stop the Session, as on the person's own Machine.
  }
  return { selected: (chosen?.forceIncludeSkillIds ?? []).filter(id => !chosen!.forceExcludeSkillIds.includes(id)).map(skillId => ({ skillId })), incomplete: true };
}

async function prepareStartSkills(input: Pick<Parameters<typeof prepareRestrictedSessionStartV1>[0],
  'spawnInput' | 'readSkillRules' | 'readSkillArtifact'>) {
  const { selected, incomplete: skillsIncomplete } = await selectStartSkills(input);
  const packed = await Promise.all(selected.map(async ({ skillId, ...origin }) => {
    const builtIn = FIRST_PARTY_SKILL_METADATA_V1.find(skill => skill.skillId === skillId);
    if (builtIn) return { skillId, name: builtIn.name, skill: undefined, ...origin };
    try {
      const stored = isPluginSkillIdV1(skillId) ? null : await input.readSkillArtifact(skillId);
      return { skillId, name: skillId, skill: undefined, ...(stored ? projectStartSkill(skillId, stored) : {}), ...origin };
    } catch {
      // As on the person's own Machine, a Skill that can't be read doesn't stop the Session, which names it.
      return { skillId, name: skillId, skill: undefined, ...origin };
    }
  }));
  const skills = packed.map(({ skill: _files, ...entry }) => entry);
  const startSkills = packed.flatMap(({ skill }) => skill ? [skill] : []);
  return { skills, skillsIncomplete, startSkills };
}

/** The Session selector also owns which servers the start names as unavailable. */
export function hasRestrictedRunStartToolServerOmissionV1(tools: RestrictedStartToolServersInputV1,
  directory: string | null, projectKey: Parameters<typeof prepareRestrictedStartToolServersV1>[1]['projectKey'],
  selection?: SessionCapabilitySelectionV1): Promise<boolean> {
  return prepareRestrictedStartToolServersV1(tools, {
    selection: selection ?? {}, directory, projectKey,
    selectedSecrets: [], readSavedSecretRevisions: async () => new Map(), readSavedSecretValues: async () => new Map(),
  }).then(result => result !== undefined, () => true);
}

type StartContentProbeV1 = Readonly<{
  agentTarget?: AgentExecutionTargetV1 | undefined;
  cwd?: string | null | undefined;
  capabilitySelection?: SessionCapabilitySelectionV1 | undefined;
  promptStack?: readonly PromptStackEntryV1[] | undefined;
  session?: true;
  lateFolder?: true;
}>;

type StartContentPortsV1 = RestrictedStartPromptPortsV1 & Readonly<{
  readSkillRules(): Promise<RestrictedStartSkillRulesV1 | null>;
  readProjectKey(directory: string): Promise<string | null | undefined>;
  readGitIdentity(): Promise<ScmGitIdentity | null>;
  toolServers(agentTarget: AgentExecutionTargetV1 | undefined): RestrictedStartToolServersInputV1;
  readProjectContent?(directory: string): Promise<boolean>;
  readStartProject?(directory: string): Promise<PreparedStartProjectV1>;
}>;

// Review instructions are read on the reviewing computer using its admitted sign-in.
async function readRunProjectPrompts(read: () => ReturnType<StartContentPortsV1['readProjectPrompts']>) {
  const project = await read();
  return { ...project, entries: project.entries.filter(entry => entry.id !== REVIEW_INSTRUCTIONS_PROJECT_CONTEXT_ENTRY_ID_V1) };
}

type StartContentLendingPortsV1 = Readonly<{
  readSkillArtifact: Parameters<typeof prepareRestrictedSessionStartV1>[0]['readSkillArtifact'];
  readSavedSecretRevisions: NonNullable<Parameters<typeof prepareRestrictedSessionStartV1>[0]['readSavedSecretRevisions']>;
  readSavedSecretValues(refs: readonly string[]): Promise<ReadonlyMap<string, Readonly<{ value: string; sendable: boolean }>>>;
}>;

async function prepareRunStartTools(tools: RestrictedStartToolServersInputV1,
  context: Pick<Parameters<typeof prepareRestrictedStartToolServersV1>[1], 'selection' | 'directory' | 'projectKey'>,
  lending: StartContentLendingPortsV1) {
  let values: Awaited<ReturnType<StartContentLendingPortsV1['readSavedSecretValues']>> | undefined;
  const prepared = await prepareRestrictedStartToolServersV1(tools, {
    ...context, selectedSecrets: [], readSavedSecretRevisions: lending.readSavedSecretRevisions,
    readSavedSecretValues: async refs => values = await lending.readSavedSecretValues(refs),
  }).catch(() => ({ mcp: { servers: [] as [], unreadable: true as const } }));
  const toolKeys = prepared && Object.fromEntries(listStartToolKeysV1(prepared.mcp).flatMap(({ name, ref }) => {
    const value = values?.get(ref);
    return value?.sendable ? [[name, value.value]] : [];
  }));
  return { mcp: prepared?.mcp, toolKeys: toolKeys && Object.keys(toolKeys).length ? toolKeys : undefined };
}

/** The kinds left behind by these starts. Read each Account-wide source once for the launch. */
export async function prepareRestrictedStartContentOmissionsV1(starts: readonly StartContentProbeV1[], machineId: string,
  ports: StartContentPortsV1): Promise<RunStartContentOmissionsV1 | undefined> {
  if (starts.length === 0) return undefined;
  const directories = new Map<string, {
    key?: ReturnType<typeof ports.readProjectKey>;
    prompts?: ReturnType<typeof ports.readProjectPrompts>;
    content?: Promise<boolean>;
  }>();
  let rules: ReturnType<typeof ports.readSkillRules> | undefined;
  let accountPrompts: ReturnType<typeof ports.readAccountPrompts> | undefined;
  const [results, gitUnreadable] = await Promise.all([
    Promise.all(starts.map(async ({ agentTarget, cwd, capabilitySelection, promptStack, session, lateFolder }) => {
      const folder = cwd ? directories.get(cwd) ?? {} : undefined;
      if (cwd && folder) directories.set(cwd, folder);
      const readProjectKey = cwd && folder ? () => folder.key ??= ports.readProjectKey(cwd) : null;
      const [skills, prompts, tools, project] = await Promise.all([
        selectStartSkills({ spawnInput: { agentTarget, capabilitySelection, ...(cwd ? { directory: { kind: 'path', path: cwd } } : {}) },
          readSkillRules: async () => {
            const known = await (rules ??= ports.readSkillRules());
            return known && readProjectKey ? { ...known, readProjectKey } : known;
          } }),
        prepareRestrictedStartPromptsV1({ ...ports, promptStack,
          readAccountPrompts: () => accountPrompts ??= ports.readAccountPrompts(),
          readProjectPrompts: input => readRunProjectPrompts(
            () => folder ? folder.prompts ??= ports.readProjectPrompts(input) : ports.readProjectPrompts(input)),
          projectFolder: cwd ? { machineId, path: cwd } : undefined,
        }).then(result => result !== undefined, () => true),
        hasRestrictedRunStartToolServerOmissionV1(ports.toolServers(agentTarget), cwd ?? null,
          readProjectKey, capabilitySelection),
        lateFolder || (session && cwd && folder && ports.readProjectContent ? folder.content ??= ports.readProjectContent(cwd).catch(() => true) : false),
      ]);
      return { skill: skills.incomplete || skills.selected.some(({ skillId }) => !FIRST_PARTY_SKILL_METADATA_V1.some(skill => skill.skillId === skillId)),
        prompts, tools, project };
    })),
    ports.readGitIdentity().then(() => false, () => true),
  ]);
  const kinds: RunStartContentOmissionsV1 = [];
  if (results.some(result => result.skill)) kinds.push('skill');
  if (results.some(result => result.prompts)) kinds.push('prompt_library');
  if (results.some(result => result.tools)) kinds.push('mcp_server');
  if (gitUnreadable) kinds.push('git_identity');
  if (results.some(result => result.project)) kinds.push('project_setup');
  return kinds.length ? kinds : undefined;
}

/** What this person's background Run leaves on their own Account. A failed read contributes its kind. */
export function prepareRestrictedRunStartContentOmissionsV1(input: unknown, machineId: string, ports: StartContentPortsV1) {
  const probe = readRestrictedRunStartContentProbeV1(input);
  return prepareRestrictedStartContentOmissionsV1([probe], machineId, ports);
}

function readRestrictedRunStartContentProbeV1(input: unknown) {
  const agentTarget = readBackgroundRunAgentTargetV1(input)?.target;
  const start = readRecord(input);
  const review = readRecord(start.intentInput);
  const cwd = typeof start.cwd === 'string' ? start.cwd
    : start.intent === 'review' && typeof review.cwd === 'string' ? review.cwd : null;
  const capabilitySelection = SessionCapabilitySelectionV1Schema.safeParse(start.capabilitySelection).data;
  const promptStack = z.array(PromptStackEntryV1Schema).safeParse(start.promptStack).data;
  return { agentTarget, cwd, capabilitySelection, promptStack };
}

export function prepareRestrictedRunStartContentV1(input: unknown, machineId: string,
  ports: StartContentPortsV1 & StartContentLendingPortsV1, crewContent?: PreparedLaunchProfile['crewContent']) {
  const probe = readRestrictedRunStartContentProbeV1(input);
  let capabilitySelection = probe.capabilitySelection;
  for (const skillId of crewContent?.skillSeeds ?? []) {
    capabilitySelection = setSessionCapabilitySelectionItemV1(capabilitySelection ?? {}, 'skill', skillId, 'on');
  }
  return prepareSelectedRunStartContentV1({ ...probe, capabilitySelection, promptStack: crewContent?.promptStack ?? probe.promptStack }, machineId, ports);
}

async function prepareSelectedRunStartContentV1({ agentTarget, cwd, capabilitySelection, promptStack, lateFolder }: StartContentProbeV1,
  machineId: string, ports: StartContentPortsV1 & StartContentLendingPortsV1): Promise<Readonly<{
    content?: RestrictedRunStartContentV1; omissions?: RunStartContentOmissionsV1;
  }>> {
  let project: ReturnType<typeof ports.readProjectKey> | undefined;
  const readProjectKey = cwd ? () => project ??= ports.readProjectKey(cwd) : null;
  const [skills, prompts, tools, unreadableGit, preparedProject] = await Promise.all([
    prepareStartSkills({ spawnInput: { agentTarget, capabilitySelection, ...(cwd ? { directory: { kind: 'path', path: cwd } } : {}) },
      readSkillArtifact: ports.readSkillArtifact,
      readSkillRules: async () => {
        const known = await ports.readSkillRules();
        return known && readProjectKey ? { ...known, readProjectKey } : known;
      } }),
    prepareRestrictedStartPromptsV1({ ...ports, promptStack,
      readProjectPrompts: input => readRunProjectPrompts(() => ports.readProjectPrompts(input)),
      projectFolder: cwd ? { machineId, path: cwd } : undefined,
    })
      .catch(() => ({ inheritedBlocks: [], sessionBlocks: [], incomplete: true as const })),
    prepareRunStartTools(ports.toolServers(agentTarget), {
      directory: cwd ?? null, projectKey: readProjectKey, selection: capabilitySelection ?? {},
    }, ports),
    ports.readGitIdentity().then(() => false, () => true),
    cwd ? ports.readStartProject?.(cwd).catch(() => null) : undefined,
  ]);
  const omissions: RunStartContentOmissionsV1 = [];
  if (skills.skillsIncomplete || skills.skills.some(skill => !('digest' in skill) && !FIRST_PARTY_SKILL_METADATA_V1.some(first => first.skillId === skill.skillId))) omissions.push('skill');
  if (prompts?.incomplete) omissions.push('prompt_library');
  if (tools.mcp && ('unreadable' in tools.mcp || tools.mcp.servers.some(server => !server.entry))) omissions.push('mcp_server');
  if (unreadableGit) omissions.push('git_identity');
  if (lateFolder || preparedProject === null || preparedProject?.missingSecrets.length) omissions.push('project_setup');
  const startProject = cwd && preparedProject?.project.rows.workspaceRefs.length
    ? { directory: cwd, grant: preparedProject.project } : undefined;
  const content = skills.skills.length || skills.skillsIncomplete || prompts || tools.mcp || startProject
    ? { ...(skills.skills.length ? { skills: skills.skills } : {}), ...(skills.startSkills.length ? { startSkills: skills.startSkills } : {}),
      ...(skills.skillsIncomplete ? { skillsIncomplete: true as const } : {}), ...(prompts ? { prompts } : {}),
      ...(tools.mcp ? { mcp: tools.mcp } : {}), ...(tools.toolKeys ? { toolKeys: tools.toolKeys } : {}),
      ...(startProject ? { project: startProject } : {}) }
    : undefined;
  return { ...(content ? { content } : {}), ...(omissions.length ? { omissions } : {}) };
}

/** A held Run can give each child only the choices known for its authored leaf. */
export async function prepareRestrictedWorkflowStartContentV1(
  starts: readonly (StartContentProbeV1 & Readonly<{ leafPath?: readonly string[] }>)[],
  machineId: string,
  ports: StartContentPortsV1 & StartContentLendingPortsV1,
  keepStartContent = false,
): Promise<Pick<WorkflowRunSignInsV1, 'startContent' | 'startContentOmissions'>> {
  if (keepStartContent) {
    const startContentOmissions = await prepareRestrictedStartContentOmissionsV1(starts, machineId, {
      ...ports, toolServers: target => ({ ...ports.toolServers(target), canStart: false }),
    });
    return { startContentOmissions };
  }
  const choicesByLeaf = new Map<string, { first: typeof starts[number]; mixed: boolean }>();
  for (const start of starts) {
    if (!start.leafPath) continue;
    const key = JSON.stringify(start.leafPath);
    const choice = choicesByLeaf.get(key);
    if (!choice) choicesByLeaf.set(key, { first: start, mixed: !start.agentTarget });
    else if (!start.agentTarget || JSON.stringify(choice.first) !== JSON.stringify(start)) choice.mixed = true;
  }
  const exact = (start: typeof starts[number]) => start.leafPath
    && !choicesByLeaf.get(JSON.stringify(start.leafPath))?.mixed;
  function shareRead<Args extends unknown[], Value>(read: (...args: Args) => Promise<Value>) {
    const reads = new Map<string, Promise<Value>>();
    return (...args: Args) => {
      const key = JSON.stringify(args);
      const value = reads.get(key) ?? Promise.resolve().then(() => read(...args));
      reads.set(key, value);
      return value;
    };
  }
  function shareReferences<Value>(read: (refs: readonly string[]) => Promise<ReadonlyMap<string, Value>>) {
    const reads = new Map<string, Promise<Value | undefined>>();
    return async (refs: readonly string[]) => {
      const missing = [...new Set(refs.filter(ref => !reads.has(ref)))];
      if (missing.length) {
        const batch = Promise.resolve().then(() => read(missing));
        for (const ref of missing) reads.set(ref, batch.then(values => values.get(ref)));
      }
      const entries = await Promise.all(refs.map(async ref => [ref, await reads.get(ref)] as const));
      const values = new Map<string, Value>();
      for (const [ref, value] of entries) if (value !== undefined) values.set(ref, value);
      return values;
    };
  }
  let catalog: ReturnType<RestrictedStartToolServersInputV1['readCatalog']> | undefined;
  const sharedPorts = {
    ...ports,
    readSkillRules: shareRead(ports.readSkillRules),
    readProjectKey: shareRead(ports.readProjectKey),
    readGitIdentity: shareRead(ports.readGitIdentity),
    readAccountPrompts: shareRead(ports.readAccountPrompts),
    readProjectPrompts: shareRead(ports.readProjectPrompts),
    renderPrompts: shareRead(ports.renderPrompts),
    readSkillArtifact: shareRead(ports.readSkillArtifact),
    ...(ports.readProjectContent ? { readProjectContent: shareRead(ports.readProjectContent) } : {}),
    ...(ports.readStartProject ? { readStartProject: shareRead(ports.readStartProject) } : {}),
    readSavedSecretRevisions: shareReferences(ports.readSavedSecretRevisions),
    readSavedSecretValues: shareReferences(ports.readSavedSecretValues),
    toolServers: (target: AgentExecutionTargetV1 | undefined) => {
      const tools = ports.toolServers(target);
      return { ...tools, readCatalog: () => catalog ??= tools.readCatalog() };
    },
  };
  const [unresolved, resolved] = await Promise.all([
    prepareRestrictedStartContentOmissionsV1(starts.filter(start => !exact(start)), machineId, {
      ...sharedPorts, toolServers: target => ({ ...sharedPorts.toolServers(target), canStart: false }),
    }),
    Promise.all([...choicesByLeaf.values()].filter(choice => !choice.mixed).map(async ({ first }) => ({
      leafPath: first.leafPath!, ...await prepareSelectedRunStartContentV1(first, machineId, sharedPorts),
    }))),
  ]);
  const steps = resolved.flatMap(({ leafPath, content }) => content ? [{ leafPath: [...leafPath], content }] : []);
  const omissions = [...new Set([...(unresolved ?? []), ...resolved.flatMap(result => result.omissions ?? [])])];
  return { ...(steps.length ? { startContent: packWorkflowStartContentV1(steps) } : {}),
    ...(omissions.length ? { startContentOmissions: omissions } : {}) };
}

export function projectRestrictedStartProviderV1(
  selected: NonNullable<RestrictedSessionStartValuesV1['provider']>, modelId: string,
): NonNullable<RestrictedSessionStartValuesV1['provider']> {
  const connectionId = selected.catalog.connections[0]!.id;
  // The target cannot ask the requester's Account which models it offered.
  const saved = selected.catalog.manualModelsByConnectionId[connectionId] ?? [];
  return { ...selected, catalog: { ...selected.catalog, manualModelsByConnectionId: {
    [connectionId]: saved.some(row => row.id === modelId) ? saved : [...saved, { id: modelId, addedAt: 0 }] } } };
}

export function listRestrictedStartProviderSessionGrantsV1(provider: RestrictedSessionStartValuesV1['provider']) {
  return provider?.catalog.machineGrants.length ? listSelectedProviderSessionGrantsV1(provider) : [];
}

/** Replaces the Provider's part of the list and keeps keys used by other launch inputs. */
export function projectPickedSessionProviderSecretsV1(
  sent: SessionSentSecretsV1, provider: RestrictedSessionStartValuesV1['provider'],
): SessionSentSecretsV1 {
  const { providerOnlyResourceIds: previous, ...placement } = sent;
  const resourceIds = new Set(sent.resourceIds.filter(id => !previous?.includes(id)));
  const providerOnlyResourceIds: string[] = [];
  for (const { ref } of listRestrictedStartProviderSessionGrantsV1(provider)) {
    const parsed = parseSavedSecretRefV1(ref);
    if (parsed.kind !== 'shared_resource' || resourceIds.has(parsed.resourceId)) continue;
    resourceIds.add(parsed.resourceId);
    providerOnlyResourceIds.push(parsed.resourceId);
  }
  return { ...placement, resourceIds: [...resourceIds], ...(providerOnlyResourceIds.length ? { providerOnlyResourceIds } : {}) };
}

/**
 * Prepares one start on another person's Machine, on the requester's device and before anything is created
 * or sealed. It reads a catalog only for a start that selected something from it.
 */
export async function prepareRestrictedSessionStartV1(input: Readonly<{
  spawnInput: Readonly<{
    agentTarget?: AgentExecutionTargetV1 | undefined;
    profileId?: string | null | undefined;
    approvalProfileId?: string | null | undefined;
    secretReferenceOverlay?: SecretReferenceOverlayV1 | undefined;
    environmentVariables?: Readonly<Record<string, string>> | undefined;
    modelSelection?: SessionModelSelection | undefined;
    connectedServices?: ConnectedServiceBindingsV2 | null | undefined;
    teamCredentialBindings?: SessionTeamCredentialBindingIntentListV1 | undefined;
    capabilitySelection?: SessionCapabilitySelectionV1 | null | undefined;
    directory?: SessionDirectoryIntentV1 | undefined;
    promptStack?: readonly PromptStackEntryV1[] | undefined;
    memoryEnabled?: boolean | undefined;
    /** Says whether the Agent runs in its vendor's cloud. */
    configuration?: SessionSpawnNewSelectionV2['configuration'];
  }>;
  /** The admitted Crew lead's Memory Docs and memory choice, opened by the requester. */
  readCrewLeadMemory?: () => Promise<SessionBirthMemoryV1 | undefined>;
  /** The references this start was admitted with. They name the Preset when it is a Crew row's. */
  admittedPreset?: AdmittedPresetSecretBindingsV1 | undefined;
  readAgentDefinition(definitionId: string): Promise<AcpCatalogDefinitionV1 | null>;
  readLaunchProfile(profileId: string): Promise<AiLaunchProfile | null>;
  readApprovalProfile?(profileId: string): Promise<ApprovalProfileV1 | null>;
  /** The requester's own connection as the addressed Machine may see it. */
  selectProviderConnection?(connectionId: string): Promise<ReturnType<typeof selectProviderConnectionForActionV1>>;
  /** The models of the requester's own picked accounts, listed by a computer that holds those accounts. */
  readConnectedAccountModels?(ref: ConnectedAccountSessionModelRefV2, connectedServices: ConnectedServiceBindingsV2 | undefined):
    Promise<Extract<DaemonProviderModelProjectionResponseV1, { status: 'error' }> | Readonly<{ status: 'success';
      groups: readonly (Pick<DaemonProviderModelProjectionGroupV1, 'connectedAccountTarget'>
        & Readonly<{ rows: readonly Pick<DaemonProviderModelProjectionGroupV1['rows'][number], 'ref' | 'descriptor'>[] }>)[] }>>;
  /** Null when the Home never recorded the account's kind, undefined when the requester has no such account. */
  readConnectedAccountKind?(account: QualifiedConnectedAccountRef): Promise<ConnectedServiceCredentialKind | null | undefined>;
  /** One fresh observation of the selected Profile and Agent defaults. Unavailable resources are absent. Only a Machine with
   *  this person's own sign-in to a vault can read a value that stays there. */
  readSavedSecretRevisions(resourceIds: readonly string[]): Promise<RestrictedStartSecretRevisionsV1>;
  /** The values of saved secrets that the Agent uses inside a longer value. `sendable`: `maySendSavedSecretToComputerV1`. Unavailable ones are absent. */
  readSavedSecretValues(refs: readonly string[]): Promise<ReadonlyMap<string, Readonly<{ value: string; sendable: boolean }>>>;
  /** This person's default accounts for the Agent, which that Machine can't read. */
  readAgentSignInDefault(agentTarget: AgentExecutionTargetV1, sessionSource: 'local' | 'cloud'): Promise<ConnectedServiceBindingsV2 | null>;
  /** The account a Pool of this person uses now. */
  readPoolMember(pool: QualifiedConnectedAccountGroupRef): Promise<ConnectedAccountPoolStartMemberV4 | null>;
  resolvePoolTeamModel?(teamCredential: Extract<ActiveConnectedAccountPoolMemberV4, { kind: 'shared' }>['teamCredential'],
    target: AgentExecutionTargetV1, modelId?: string): Promise<SessionModelSelectionV2 | ActionExecuteFailure>;
  /** One Skill of this person's own library as it is stored. */
  readSkillArtifact(skillId: string): Promise<StoredSkillV1 | null>;
  readSkillRules(): Promise<RestrictedStartSkillRulesV1 | null>;
  readGitIdentity(): Promise<ScmGitIdentity | null>;
  /** This person's own Project in this folder of the addressed Machine. */
  readStartProject(directory: string): Promise<PreparedStartProjectV1>;
  /** Present when the Machine can't read this person's tool servers. */
  toolServers?: RestrictedStartToolServersInputV1;
} & RestrictedStartPromptPortsV1>): Promise<PreparedRestrictedSessionStartV1 | ActionExecuteFailure> {
  const { spawnInput } = input;
  const explicit = selectExplicitStartSecrets(spawnInput);
  if (!explicit.ok) return explicit;
  const bindings: Record<string, SavedSecretReferenceV1> = Object.fromEntries(explicit.bindings);
  /** The Agent's values that hold a secret without being one saved secret. Their plaintext is read below, at once. */
  const agentSecrets = new Map<string, AcpCatalogDefinitionV1['env'][string]>();
  let profileSecrets: readonly ProfileEnvironmentVariable[] = [];
  const defaults = new Map<string, { ref: string; resourceId: string }>();
  const selectDefault = (name: string, ref: string): ActionExecuteFailure | null => {
    const parsed = parseSavedSecretRefV1(ref);
    if (parsed.kind !== 'shared_resource') return refuseSavedSecret(name, 'not_shareable');
    defaults.set(name, { ref, resourceId: parsed.resourceId });
    return null;
  };
  const readSelectedRef = (name: string): string | undefined => (Object.hasOwn(bindings, name) ? bindings[name]!.ref : undefined)
    ?? defaults.get(name)?.ref;

  let refusal: ActionExecuteFailure | null = null;
  let launchProfile: AiLaunchProfile | undefined;
  const profileId = readLaunchValuesPresetIdV1({ admittedPreset: input.admittedPreset, profileId: spawnInput.profileId });
  if (profileId) {
    const prepared = await prepareRestrictedStartLaunchProfileV1(profileId, input.readLaunchProfile);
    if (!prepared.ok) return prepared;
    launchProfile = prepared.launchProfile;
    profileSecrets = prepared.literals;
    refusal = selectPresetStartSecrets(prepared, spawnInput, name => readSelectedRef(name) !== undefined, selectDefault);
  }

  const approvalProfileId = parseApprovalProfileIdV1(spawnInput.approvalProfileId).profileId;
  let approvalProfile: SessionApprovalProfilePolicyV1 | undefined;
  if (!refusal && approvalProfileId) {
    const { getBuiltInApprovalProfileV1 } = await import('../../actions/approvalProfiles.js');
    if (!getBuiltInApprovalProfileV1(approvalProfileId)) {
      const profile = await input.readApprovalProfile?.(approvalProfileId);
      if (!profile || profile.id !== approvalProfileId) {
        return { ok: false, error: 'approval_context_unavailable', errorCode: 'approval_context_unavailable', effectAttempted: false };
      }
      approvalProfile = projectSessionApprovalProfilePolicyV1(profile);
    }
  }

  let agent: AcpCatalogDefinitionV1 | undefined;
  let agentSecretEnvironmentNames: string[] | undefined;
  const definitionId = spawnInput.agentTarget?.definitionId;
  // Read the selected Agent before the batch so a shared default is observed only once.
  // Earlier Profile defaults retain their refusal precedence over the Agent lookup.
  let agentReadFailure: { error: unknown } | undefined;
  if (definitionId && !refusal) {
    try {
      const definition = await input.readAgentDefinition(definitionId);
      if (!definition || definition.id !== definitionId) {
        refusal = refuseStartAgentV1(definitionId);
      } else {
        const split = splitStartAgentSecretsV1(definition);
        for (const [name, value] of split.secrets) {
          if (value.t !== 'savedSecret') { agentSecrets.set(name, value); continue; }
          const existingRef = readSelectedRef(name);
          if (existingRef) {
            if (existingRef !== value.secretId) { refusal = refuseSavedSecret(name, 'conflict'); break; }
            continue;
          }
          refusal = selectDefault(name, value.secretId);
          if (refusal) break;
        }
        agent = split.agent;
        if (split.secrets.size > 0) agentSecretEnvironmentNames = [...split.secrets.keys()];
      }
    } catch (error) {
      agentReadFailure = { error };
    }
  }

  let provider: RestrictedSessionStartValuesV1['provider'];
  const model = spawnInput.modelSelection?.ref;
  const connectionId = spawnInput.modelSelection && readSessionModelSelectionProviderConnectionId(spawnInput.modelSelection);
  if (model && connectionId && !refusal && input.selectProviderConnection) {
    const selection = await input.selectProviderConnection(connectionId);
    if (!selection.ok) return refuse(selection.error.code, selection.error.code, selection.error);
    provider = projectRestrictedStartProviderV1(selection.selectedProviderConnection, model.modelId);
    // Its key goes only where this person enabled it. Elsewhere the Machine refuses the start and says so.
    for (const { name, ref } of listRestrictedStartProviderSessionGrantsV1(provider)) {
      refusal ??= selectDefault(name, ref);
    }
  }

  // A reviewed selection supplies the revision wherever the same resource is used.
  const reviewedRevisions = new Map<string, number>();
  for (const binding of Object.values(bindings)) {
    if (!reviewedRevisions.has(binding.ref)) reviewedRevisions.set(binding.ref, binding.revision!);
  }
  const unresolved = new Set<string>();
  for (const { ref, resourceId } of defaults.values()) {
    if (!reviewedRevisions.has(ref)) unresolved.add(resourceId);
  }
  const revisions = unresolved.size > 0 ? await input.readSavedSecretRevisions([...unresolved]) : null;
  for (const [name, { ref, resourceId }] of defaults) {
    const revision = reviewedRevisions.get(ref) ?? revisions?.get(resourceId);
    if (revision === undefined) return refuseSavedSecret(name, 'unavailable');
    if (revision === 'linked_to_vault') return refuseSavedSecret(name, revision);
    bindings[name] = { ref, revision };
  }
  if (refusal) return refusal;
  if (agentReadFailure) throw agentReadFailure.error;

  const secretEnvironment = readPresetStartLiterals(profileSecrets, spawnInput, name => readSelectedRef(name) !== undefined);
  const agentValues = await readStartAgentSecretsV1(agentSecrets, input.readSavedSecretValues);
  if (!agentValues.ok) return refuseSavedSecret(agentValues.name, agentValues.reason);
  Object.assign(secretEnvironment, agentValues.environment);
  const secretEnvironmentNames = Object.keys(secretEnvironment);

  // A picked Provider or Team model is the Agent's sign-in. A Team's default needs this person's own pick, so it stays behind.
  const defaultAccounts = spawnInput.agentTarget && spawnInput.connectedServices === undefined && !connectionId
    && !(model && 'source' in model && model.source === 'team_resource')
    && !spawnInput.teamCredentialBindings?.some(({ slot }) => slot.kind === 'provider_model')
    ? Object.entries((await input.readAgentSignInDefault(spawnInput.agentTarget, readSessionStartSourceV1(spawnInput)))?.bindingsByServiceId ?? {}).filter(([, binding]) => binding.source === 'connected')
    : [];
  let connectedServices: ConnectedServiceBindingsV2 | undefined = defaultAccounts.length > 0
    ? { v: 2, bindingsByServiceId: Object.fromEntries(defaultAccounts) } : undefined;
  let modelSelection: SessionModelSelectionV2 | undefined;
  for (const [serviceId, binding] of Object.entries((connectedServices ?? spawnInput.connectedServices)?.bindingsByServiceId ?? {})) {
    if (binding.source !== 'connected' || binding.selection !== 'group') continue;
    const service = parseQualifiedPluginContributionKey(serviceId);
    const member = service && await input.readPoolMember({ service: { pluginId: service.pluginId, localId: service.localId }, groupId: binding.groupId });
    if (!member) return refuse('connected_account_not_lendable', 'The selected Pool has no account to use now.', { serviceId });
    if (member.kind === 'empty') {
      const failure = createPoolWithoutAccountRefusalV1(member.poolName);
      return refuse(failure.errorCode, failure.error, { serviceId, poolName: member.poolName });
    }
    const bindingsByServiceId = { ...(connectedServices ?? spawnInput.connectedServices!).bindingsByServiceId };
    if (member.kind === 'personal') {
      bindingsByServiceId[serviceId] = { source: 'connected', selection: 'profile', profileId: member.accountId };
    } else {
      const { resolvePoolTeamModel } = input;
      const { agentTarget } = spawnInput;
      if (!resolvePoolTeamModel || !agentTarget || modelSelection || connectionId
        || model && 'source' in model && model.source === 'team_resource'
        || spawnInput.teamCredentialBindings?.some(({ slot }) => slot.kind === 'provider_model')) {
        const failure = createSharedPoolRunSignInRefusalV1(member.poolName);
        return refuse(failure.errorCode, failure.error, { serviceId, poolName: member.poolName });
      }
      const selected = await resolveSharedPoolStartModelV1(member.poolName, () =>
        resolvePoolTeamModel(member.teamCredential, agentTarget, model?.modelId === 'default' ? undefined : model?.modelId));
      if ('ok' in selected) return selected;
      modelSelection = selected;
      delete bindingsByServiceId[serviceId];
    }
    connectedServices = { v: 2, bindingsByServiceId };
  }

  let connectedAccountModel: RestrictedSessionStartValuesV1['connectedAccountModel'];
  if (!modelSelection && model && 'source' in model && model.source === 'connected_account') {
    const listed = await input.readConnectedAccountModels?.(model, connectedServices ?? spawnInput.connectedServices ?? undefined);
    if (listed?.status === 'error') return refuse(listed.error.code, listed.error.code, listed.error);
    for (const { connectedAccountTarget: source, rows } of listed?.groups ?? []) {
      const offered = rows.find(({ ref }) => 'source' in ref && areConnectedAccountSessionModelRefsEqual(ref, model));
      const credentialKind = offered && source?.kind === 'account' ? await input.readConnectedAccountKind?.(source.account) : undefined;
      if (offered && credentialKind !== undefined) connectedAccountModel = { descriptor: offered.descriptor, ...(credentialKind ? { credentialKind } : {}) };
    }
    if (!connectedAccountModel) return refuse('provider_catalog_unavailable', 'The models of this account are unavailable.', { modelId: model.modelId });
  }

  const { skills, skillsIncomplete, startSkills } = await prepareStartSkills(input);
  // Without it the Session starts all the same, and Git asks for a name at the first commit.
  const gitIdentity = await input.readGitIdentity().catch(() => null);
  let startProject: StartProjectV1 | undefined;
  let projectFolder: StartProjectV1['rows']['workspaceRefs'][number] | undefined;
  if (spawnInput.directory?.kind === 'path') {
    let prepared: PreparedStartProjectV1;
    try {
      prepared = await input.readStartProject(spawnInput.directory.path);
    } catch (error) {
      const unopened = error instanceof Error && 'code' in error && error.code === PROJECT_SETUP_REVIEW_UNAVAILABLE_V1;
      return refuse(unopened ? PROJECT_SETUP_REVIEW_UNAVAILABLE_V1 : 'project_account_rows_unavailable',
        "Your Project in this folder can't be read now, so the Session wasn't started.", {});
    }
    // What this start selects for a variable goes before the Project's own secret.
    const undelivered = prepared.missingSecrets.find(({ name }) => readSelectedRef(name) === undefined
      && !Object.hasOwn(secretEnvironment, name) && !Object.hasOwn(spawnInput.environmentVariables ?? {}, name));
    if (undelivered) return refuseSavedSecret(undelivered.name, undelivered.reason);
    if (prepared.project.rows.workspaceRefs.length > 0) startProject = prepared.project;
    projectFolder = prepared.project.rows.workspaceRefs[0];
  }
  let prompts: RestrictedStartPromptsV1 | undefined;
  let crewBirthMemory: PreparedRestrictedSessionStartV1['crewBirthMemory'];
  try {
    const inherited = await input.readCrewLeadMemory?.();
    crewBirthMemory = inherited ? mergeSessionBirthMemoryV1(inherited, spawnInput) : undefined;
    const { promptStack, memoryEnabled } = crewBirthMemory ?? spawnInput;
    prompts = await prepareRestrictedStartPromptsV1({ readAccountPrompts: input.readAccountPrompts, readProjectPrompts: input.readProjectPrompts,
      renderPrompts: input.renderPrompts, promptStack, memoryEnabled,
      ...(projectFolder ? { projectFolder: { machineId: resolveWorkspaceSyncExecutionMachineIdV1(projectFolder), path: projectFolder.rootPath } } : {}) });
  } catch (error) {
    if (!(error instanceof PromptStackPreparationError)) throw error;
    return refuse(error.code, "One of your prompts can't be read now, so the Session wasn't started.", { reason: error.reason });
  }
  const tools = input.toolServers && await prepareRestrictedStartToolServersV1(input.toolServers, { selection: spawnInput.capabilitySelection ?? {},
    directory: spawnInput.directory?.kind === 'path' ? spawnInput.directory.path : null, projectKey: projectFolder?.projectKey ?? null,
    selectedSecrets: Object.values(bindings), readSavedSecretRevisions: input.readSavedSecretRevisions, readSavedSecretValues: input.readSavedSecretValues });
  Object.assign(bindings, tools?.secrets);

  return { ok: true,
    ...(crewBirthMemory ? { crewBirthMemory } : {}),
    ...(startSkills.length > 0 ? { startSkills } : {}),
    ...(startProject ? { startProject } : {}),
    ...(connectedServices ? { connectedServices } : {}),
    ...(modelSelection ? { modelSelection } : {}),
    ...(secretEnvironmentNames.length > 0 ? { secretEnvironment } : {}),
    ...(agent || launchProfile || approvalProfile || provider || connectedAccountModel || secretEnvironmentNames.length > 0 || skills.length > 0 || skillsIncomplete || prompts || gitIdentity || startProject || tools ? { startValues: RestrictedSessionStartValuesV1Schema.parse({
      ...(agent ? { agent } : {}), ...(launchProfile ? { launchProfile } : {}), ...(provider ? { provider } : {}),
      ...(approvalProfile ? { approvalProfile } : {}),
      ...(connectedAccountModel ? { connectedAccountModel } : {}),
      ...(secretEnvironmentNames.length > 0 ? { secretEnvironmentNames } : {}),
      ...(agentSecretEnvironmentNames ? { agentSecretEnvironmentNames } : {}),
      ...(tools ? { mcp: tools.mcp } : {}),
      ...(prompts ? { prompts } : {}),
      ...(gitIdentity ? { gitIdentity } : {}),
      ...(startProject ? { project: true } : {}),
      ...(skills.length > 0 ? { skills: skills.map(({ skillId, name, rule, ...item }) => ({ skillId, name, ...('digest' in item ? { digest: item.digest } : {}), ...(rule ? { rule } : {}) })) } : {}),
      ...(skillsIncomplete ? { skillsIncomplete } : {}) }) } : {}),
    ...(Object.keys(bindings).length > 0 ? { secretReferenceOverlay: { v: 1, bindings } } : {}) };
}
