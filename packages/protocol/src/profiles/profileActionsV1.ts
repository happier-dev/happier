import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { LaunchProfileIdV2Schema } from './v2/profileId.js';
import { LaunchProfilePlacementPreferenceV1Schema, LaunchProfileCheckoutPreferenceV1Schema } from './launchPreferencesV1.js';
import { LaunchProfileActionBodyV1Schema, LaunchProfileV2Schema } from './v2/schema.js';
import { EnvVarRequirementSchema, WITHHELD_PROFILE_ENVIRONMENT_VALUE, type EnvironmentVariable, type ProfileActionEnvironmentVariableV1 } from './environmentVariables.js';
import { isProfileSecretEnvironmentValuePresent } from './profileRequirements.js';
import { ProfileRecordIdV1Schema, ProfileRecordV1Schema, ProfileActionRecordV1Schema, ProfileReferenceGuardRevisionV1Schema, ProfileRowRevisionV1Schema,
  ProfileSecretBindingOverridesV1Schema, ProfileLegacyCloneSourceV1Schema } from './profileRecordSchemaV1.js';
import { ArtifactRevisionV1Schema, type ArtifactRevisionV1 } from '../artifacts/artifactRevisionV1.js';
import { ArtifactCallerAccessV1Schema } from '../artifacts/artifactAccessV1.js';
import { TeamPrincipalRefV1Schema } from '../teams/principal.js';
import type { createTeamLaunchProfileV1 } from '../launchProfiles/publishLaunchProfile.js';
import { readBuiltInSessionPresetOperationV1, resolveProfileEnvironmentForSaveV1, type ProfileOperations } from './profileOperations.js';
import { LaunchProfileListItemV1Schema } from './listProjection.js';
import { AiLaunchProfileSaveV1Schema, AiLaunchProfileV1Schema, AiLaunchProfileActionReadV1Schema, isHistoricalBuiltInAiLaunchProfileIdV1, isLaunchProfileV2, type AiLaunchProfileSaveV1 } from './read.js';
import type { ActionExecuteFailure, ActionExecuteResult } from '../actions/actionExecutionResult.js';
import type { ActionExecutorContext, ActionExecutorDeps } from '../actions/executor/types.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, readApprovalInvolvementChoiceV1 } from '../actions/approvalProfileIdV1.js';
import {
  DaemonProviderProfileMigrationPreviewRequestV1Schema, DaemonProviderProfileMigrationPreviewResponseV1Schema,
  DaemonProviderProfileMigrationConfirmRequestV1Schema, DaemonProviderProfileMigrationConfirmResponseV1Schema,
  DaemonProviderProfileMigrationConflictConfirmRequestV1Schema, DaemonProviderProfileMigrationConflictConfirmResponseV1Schema,
} from '../rpc/providers.js';
import { SHARED_SAVED_SECRET_REF_V1_PREFIX, formatSharedSavedSecretRefV1 } from '../account/settings/savedSecretReferenceV1.js';
import { PROFILE_ACTION_IDS_V1, PROFILE_CREATE_ACTION_ID_V1, type ProfileActionIdV1 } from './profileActionIdsV1.js';
export { PROFILE_ACTION_IDS_V1, isProfileActionIdV1, type ProfileActionIdV1 } from './profileActionIdsV1.js';

export const ProfileActionIdV1Schema = lazyZodSchema(() => z.enum(PROFILE_ACTION_IDS_V1));

const Address = lazyZodSchema(() => z.strictObject({ id: ProfileRecordIdV1Schema }));
const EditAddress = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(Address, { expectedRevision: ProfileRowRevisionV1Schema })));
const CapturedRowAddress = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(Address, { expectedRevision: ProfileReferenceGuardRevisionV1Schema })));
const EditorInput = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(CapturedRowAddress, {
  expectedArtifactRevision: z.optional(ArtifactRevisionV1Schema),
})));
const RowUpdatedResult = lazyZodSchema(() => z.strictObject({ status: z.literal('updated'), id: ProfileRecordIdV1Schema,
  revision: ProfileRowRevisionV1Schema }));
const RefusalResult = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('conflict'), id: ProfileRecordIdV1Schema, revision: z.number().check(z.int(), z.minimum(-1)) }),
  z.strictObject({ status: z.literal('unavailable'), reason: z.string().check(z.minLength(1)) }),
  z.strictObject({ status: z.literal('invalid'), reason: z.enum([
    'duplicate-id', 'duplicate-name', 'profile-not-found', 'read-only', 'legacy-creation-unsupported', 'invalid-definition',
    'entry_conflict', 'entry_not_found', 'invalid_parameters',
  ]), id: z.optional(ProfileRecordIdV1Schema) }),
]));
const MutationResult = lazyZodSchema(() => z.union([RowUpdatedResult, RefusalResult]));
// A shared body that was written names its version in `location`; `revision` is only the person's own record, when they have one.
const SaveResult = lazyZodSchema(() => z.union([MutationResult,
  z.strictObject({ status: z.literal('invalid'), reason: z.literal('withheld-value-missing'),
    id: ProfileRecordIdV1Schema, message: z.string().check(z.minLength(1)) }),
  z.strictObject({ ...RowUpdatedResult.shape, revision: z.optional(ProfileRowRevisionV1Schema), location: z.strictObject({ kind: z.literal('artifact'),
    artifactId: z.string().check(z.minLength(1)), ...ArtifactRevisionV1Schema.shape }) }),
]));
const ArtifactDeleteAddress = lazyZodSchema(() => z.strictObject({
  ...Address.shape, artifactId: z.string().check(z.minLength(1)), expectedArtifactRevision: ArtifactRevisionV1Schema,
}));
const DeleteResult = lazyZodSchema(() => {
  const authoringMemoryCleanup = z.optional(z.strictObject({
    status: z.literal('unavailable'), reason: z.literal('authoring_memory_cleanup_failed'),
  }));
  return z.union([
    z.strictObject({ ...RowUpdatedResult.shape, authoringMemoryCleanup }),
    z.strictObject({ status: z.literal('updated'), id: ProfileRecordIdV1Schema, authoringMemoryCleanup,
      location: z.strictObject({ kind: z.literal('artifact'), artifactId: ArtifactDeleteAddress.shape.artifactId }) }),
    RefusalResult,
  ]);
});
const EnabledResult = lazyZodSchema(() => z.union([RowUpdatedResult, RefusalResult,
  z.strictObject({ status: z.literal('preference-updated'), id: ProfileRecordIdV1Schema, enabled: z.boolean(),
    settingsVersion: ProfileRowRevisionV1Schema }),
]));
function buildReadResult<
  Profile extends typeof AiLaunchProfileV1Schema | typeof AiLaunchProfileActionReadV1Schema,
  Record extends typeof ProfileRecordV1Schema | typeof ProfileActionRecordV1Schema,
>(profile: Profile, record: Record) {
  const opened = z.strictObject({ status: z.literal('present'), profile });
  const membership = { record, revision: ProfileRowRevisionV1Schema };
  const artifact = (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(opened, { location: (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ArtifactRevisionV1Schema, {
    kind: z.literal('artifact'), artifactId: z.string().check(z.minLength(1)), access: ArtifactCallerAccessV1Schema,
  })) }));
  return z.union([
    RefusalResult,
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(opened, { location: z.strictObject({ kind: z.literal('builtin') }) })),
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(opened, { ...membership, location: z.strictObject({
      kind: z.literal('account_row'), revision: ProfileRowRevisionV1Schema,
    }) })),
    artifact,
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(artifact, membership)),
  ]);
}

export const ProfileOwnerReadResultV1Schema = lazyZodSchema(() => buildReadResult(AiLaunchProfileV1Schema, ProfileRecordV1Schema));
const ReadResult = lazyZodSchema(() => buildReadResult(AiLaunchProfileActionReadV1Schema, ProfileActionRecordV1Schema));

function withholdMarkedEnvironmentValue(variable: EnvironmentVariable): ProfileActionEnvironmentVariableV1 {
  return variable.isSecret === true && isProfileSecretEnvironmentValuePresent(variable.value)
    ? { ...variable, value: WITHHELD_PROFILE_ENVIRONMENT_VALUE } : variable;
}

/** Project the public read result before it reaches an Agent or credentialed caller. */
export function projectPublicLaunchProfileReadV1(result: ActionExecuteResult): ActionExecuteResult {
  if (!result.ok) return result;
  const parsed = ProfileOwnerReadResultV1Schema.safeParse(result.result);
  if (!parsed.success) return { ok: false, errorCode: 'invalid_action_result', error: 'invalid_action_result' };
  const opened = parsed.data;
  if (opened.status !== 'present') return { ok: true, result: opened };

  const profile = isLaunchProfileV2(opened.profile)
    ? { ...opened.profile, extraEnvironmentVariables: opened.profile.extraEnvironmentVariables.map(withholdMarkedEnvironmentValue) }
    : { ...opened.profile, environmentVariables: opened.profile.environmentVariables.map(withholdMarkedEnvironmentValue) };
  if (!('record' in opened)) return { ok: true, result: { ...opened, profile } };

  const { definition } = opened.record;
  const publicDefinition = definition.kind === 'inline'
    ? { ...definition, profile: { ...definition.profile,
        extraEnvironmentVariables: definition.profile.extraEnvironmentVariables.map(withholdMarkedEnvironmentValue) } }
    : definition.kind === 'legacy'
      ? { ...definition, profile: { ...definition.profile,
          environmentVariables: definition.profile.environmentVariables.map(withholdMarkedEnvironmentValue) } }
      : definition;
  return { ok: true, result: { ...opened, profile, record: { ...opened.record, definition: publicDefinition } } };
}

const SearchResult = lazyZodSchema(() => z.union([MutationResult,
  // A search lists profiles without their saved definition; launch_profiles.read opens one.
  z.strictObject({ status: z.literal('listed'), profiles: z.array(z.strictObject({
      profile: LaunchProfileListItemV1Schema,
      location: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('builtin') }),
        z.strictObject({ kind: z.literal('account_row'), revision: ProfileRowRevisionV1Schema }),
        z.strictObject({ kind: z.literal('artifact'), artifactId: z.string().check(z.minLength(1)),
          headerVersion: ProfileRowRevisionV1Schema, bodyVersion: ProfileRowRevisionV1Schema }),
      ]),
    })), complete: z.literal(true) }),
]));
const CreateInput = lazyZodSchema(() => z.strictObject({
  profile: LaunchProfileActionBodyV1Schema, expectedRevision: z.literal('absent'),
  /** Omitted keeps it in the Account. A Team's launch profile is a shared document, so its secrets stay out of it. */
  owner: z.optional(TeamPrincipalRefV1Schema),
}));
const SaveInput = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(CapturedRowAddress, {
  profile: AiLaunchProfileSaveV1Schema,
  secretBindings: z.optional(ProfileSecretBindingOverridesV1Schema),
  legacyCloneSource: z.optional(ProfileLegacyCloneSourceV1Schema),
  expectedArtifactRevision: z.optional(ArtifactRevisionV1Schema),
})).check(z.superRefine((input, context) => {
  if (input.id !== input.profile.id) context.addIssue({ code: 'custom', path: ['profile', 'id'], message: 'Profile identity must match addressed row' });
})));
const SelectInput = lazyZodSchema(() => z.strictObject({ id: z.nullable(ProfileRecordIdV1Schema) }));
// The incumbent favorites preference uses '' for the machine environment option.
const FavoriteId = lazyZodSchema(() => z.union([ProfileRecordIdV1Schema, z.literal('')]));
const FavoriteInput = lazyZodSchema(() => z.strictObject({ id: FavoriteId, favorite: z.boolean() }));
const DraftId = lazyZodSchema(() => z.string().check(z.minLength(1)));
const EditorResult = lazyZodSchema(() => z.union([MutationResult,
  z.strictObject({ status: z.literal('opened'), id: ProfileRecordIdV1Schema, draftId: DraftId }),
]));
const SelectResult = lazyZodSchema(() => z.union([MutationResult,
  z.strictObject({ status: z.literal('selected'), id: z.nullable(ProfileRecordIdV1Schema) }),
]));
const FavoriteResult = lazyZodSchema(() => z.union([MutationResult,
  z.strictObject({ status: z.literal('updated'), id: FavoriteId, favorite: z.boolean() }),
]));
const DiscardInput = lazyZodSchema(() => z.strictObject({ draftId: DraftId }));
const DiscardResult = lazyZodSchema(() => z.union([MutationResult,
  z.strictObject({ status: z.literal('discarded'), draftId: DraftId }),
]));
const ResourceId = lazyZodSchema(() => z.string().check(z.refine(resourceId => {
  // This field carries the immutable Resource id, not its encoded binding reference.
  if (resourceId.startsWith(SHARED_SAVED_SECRET_REF_V1_PREFIX)) return false;
  try { formatSharedSavedSecretRefV1(resourceId); return true; }
  catch { return false; }
}, 'Saved-secret Resource id must fit its canonical shared reference')));
const SecretSelection = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('none') }),
  z.strictObject({ kind: z.literal('resource'), resourceId: ResourceId,
    expectedResourceRevision: ProfileRowRevisionV1Schema }),
]));
const NamedSecretSelection = lazyZodSchema(() => z.strictObject({
  envName: EnvVarRequirementSchema.shape.name, selection: SecretSelection,
}));

/** Strict semantic ingress; saved credentials cross this boundary only as captured references. */
export const PROFILE_ACTION_INPUT_SCHEMAS_V1 = {
  'launch_profiles.read': Address,
  'launch_profiles.search': lazyZodSchema(() => z.strictObject({ query: z.optional(z.string()) })),
  'launch_profiles.select': SelectInput,
  'launch_profiles.create': CreateInput,
  'launch_profiles.edit': EditorInput,
  'launch_profiles.save': SaveInput,
  'launch_profiles.duplicate': lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(CapturedRowAddress, {
    placement: z.optional(LaunchProfilePlacementPreferenceV1Schema), checkout: z.optional(LaunchProfileCheckoutPreferenceV1Schema),
    newProfileId: LaunchProfileIdV2Schema, name: LaunchProfileV2Schema.shape.name,
    now: z.number().check(z.nonnegative()),
  }))),
  'launch_profiles.enabled.set': lazyZodSchema(() => z.union([
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(CapturedRowAddress, { enabled: z.boolean() })),
    z.strictObject({ subject: z.strictObject({ kind: z.literal('builtin'),
      id: ProfileRecordIdV1Schema.check(z.refine(isHistoricalBuiltInAiLaunchProfileIdV1, 'Subject must be an incumbent builtin Profile')),
    }), expectedSettingsVersion: ProfileRowRevisionV1Schema, enabled: z.boolean() }),
  ])),
  'launch_profiles.favorite.set': FavoriteInput,
  'launch_profiles.delete': lazyZodSchema(() => z.union([EditAddress, ArtifactDeleteAddress])),
  'launch_profiles.secrets.select': lazyZodSchema(() => z.union([
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(CapturedRowAddress, NamedSecretSelection.shape)),
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(CapturedRowAddress, { selections: z.array(NamedSecretSelection) })),
  ])),
  'launch_profiles.legacy.preview': DaemonProviderProfileMigrationPreviewRequestV1Schema,
  'launch_profiles.legacy.convert': DaemonProviderProfileMigrationConfirmRequestV1Schema,
  'launch_profiles.legacy.resolve_conflict': DaemonProviderProfileMigrationConflictConfirmRequestV1Schema,
  'launch_profiles.draft.discard': DiscardInput,
} as const;

export const PROFILE_ACTION_OUTPUT_SCHEMAS_V1 = {
  'launch_profiles.read': ReadResult,
  'launch_profiles.search': SearchResult,
  'launch_profiles.select': SelectResult,
  'launch_profiles.create': SaveResult,
  'launch_profiles.edit': EditorResult,
  'launch_profiles.save': SaveResult,
  'launch_profiles.duplicate': MutationResult,
  'launch_profiles.enabled.set': EnabledResult,
  'launch_profiles.favorite.set': FavoriteResult,
  'launch_profiles.delete': DeleteResult,
  'launch_profiles.secrets.select': MutationResult,
  'launch_profiles.legacy.preview': DaemonProviderProfileMigrationPreviewResponseV1Schema,
  'launch_profiles.legacy.convert': DaemonProviderProfileMigrationConfirmResponseV1Schema,
  'launch_profiles.legacy.resolve_conflict': DaemonProviderProfileMigrationConflictConfirmResponseV1Schema,
  'launch_profiles.draft.discard': DiscardResult,
} as const;

export type ProfileActionInputByIdV1 = {
  readonly [TId in ProfileActionIdV1]: z.output<(typeof PROFILE_ACTION_INPUT_SCHEMAS_V1)[TId]>;
};
export type ProfileActionOutputByIdV1 = {
  readonly [TId in ProfileActionIdV1]: z.output<(typeof PROFILE_ACTION_OUTPUT_SCHEMAS_V1)[TId]>;
};
export type ProfileActionRequestV1 = {
  [TId in ProfileActionIdV1]: Readonly<{ actionId: TId; input: ProfileActionInputByIdV1[TId] }>
    & (TId extends 'launch_profiles.read' ? Readonly<{ forSessionStart?: true }> : unknown);
}[ProfileActionIdV1] | Readonly<{
  actionId: typeof PROFILE_CREATE_ACTION_ID_V1;
  // The host can attach an acknowledged copy. Public Create still takes a Preset definition.
  artifact: Readonly<{ artifactId: string; revision: ArtifactRevisionV1 }>;
}>;

/** Pair the discriminant with its schema before crossing the host execution port. */
export function parseProfileActionRequestV1(actionId: ProfileActionIdV1, input: unknown): ProfileActionRequestV1 {
  switch (actionId) {
    case 'launch_profiles.read': return { actionId, input: PROFILE_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input) };
    case 'launch_profiles.search': return { actionId, input: PROFILE_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input) };
    case 'launch_profiles.select': return { actionId, input: PROFILE_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input) };
    case 'launch_profiles.create': return { actionId, input: PROFILE_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input) };
    case 'launch_profiles.edit': return { actionId, input: PROFILE_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input) };
    case 'launch_profiles.save': return { actionId, input: PROFILE_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input) };
    case 'launch_profiles.duplicate': return { actionId, input: PROFILE_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input) };
    case 'launch_profiles.enabled.set': return { actionId, input: PROFILE_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input) };
    case 'launch_profiles.favorite.set': return { actionId, input: PROFILE_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input) };
    case 'launch_profiles.delete': return { actionId, input: PROFILE_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input) };
    case 'launch_profiles.secrets.select': return { actionId, input: PROFILE_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input) };
    case 'launch_profiles.legacy.preview': return { actionId, input: PROFILE_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input) };
    case 'launch_profiles.legacy.convert': return { actionId, input: PROFILE_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input) };
    case 'launch_profiles.legacy.resolve_conflict': return { actionId, input: PROFILE_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input) };
    case 'launch_profiles.draft.discard': return { actionId, input: PROFILE_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input) };
  }
}

type HostOperation<TId extends ProfileActionIdV1> = (input: ProfileActionInputByIdV1[TId], context: ActionExecutorContext)
  => Promise<ProfileActionOutputByIdV1[TId] | ActionExecuteFailure>;
export type ProfileActionHostPortsV1 = Readonly<{
  operations: ProfileOperations | (() => Promise<ProfileOperations>);
  read?: HostOperation<'launch_profiles.read'>;
  readSourceSettings?: () => Promise<Readonly<Record<string, unknown>>>;
  createTeam?: (input: Parameters<typeof createTeamLaunchProfileV1>[0], context: ActionExecutorContext) => ReturnType<typeof createTeamLaunchProfileV1>;
  save?: HostOperation<'launch_profiles.save'>;
  select?: HostOperation<'launch_profiles.select'>;
  favorite?: HostOperation<'launch_profiles.favorite.set'>;
  edit?: HostOperation<'launch_profiles.edit'>;
  discardDraft?: HostOperation<'launch_profiles.draft.discard'>;
  selectSecret?: HostOperation<'launch_profiles.secrets.select'>;
  legacyPreview?: HostOperation<'launch_profiles.legacy.preview'>;
  legacyConvert?: HostOperation<'launch_profiles.legacy.convert'>;
  legacyResolveConflict?: HostOperation<'launch_profiles.legacy.resolve_conflict'>;
}>;

/** Whether a save gives a Preset another approval profile than the stored one. One that can't be read can't show that it stays the same. */
export async function savesOtherLaunchProfileApprovalV1(input: z.output<(typeof PROFILE_ACTION_INPUT_SCHEMAS_V1)['launch_profiles.save']>,
  execute: ActionExecutorDeps['profileActionExecute'], context: ActionExecutorContext): Promise<boolean> {
  // Only the current Preset form can hold an approval profile.
  const approvalOf = (profile: AiLaunchProfileSaveV1) => isLaunchProfileV2(profile) ? profile.approvalProfileId : undefined;
  const chosen = approvalOf(input.profile);
  const involvementOf = (profile: AiLaunchProfileSaveV1) =>
    isLaunchProfileV2(profile) ? readApprovalInvolvementChoiceV1(profile.settings) : undefined;
  const level = involvementOf(input.profile);
  const usesRestrictedDefault = chosen === EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID && level === undefined;
  // A fresh inline Preset cannot change an existing approval choice. The Home write still checks absence.
  if (input.expectedRevision === 'absent' && !input.profile.artifactId && usesRestrictedDefault) return false;
  const current = await execute?.({ actionId: 'launch_profiles.read', input: { id: input.id } }, { ...context, onTransportIssued: undefined });
  const opened = current?.ok ? ProfileOwnerReadResultV1Schema.safeParse(current.result) : undefined;
  if (!opened?.success || opened.data.status !== 'present') return !usesRestrictedDefault;
  const previous = opened.data.profile;
  if (usesRestrictedDefault && involvementOf(previous) === undefined) return false;
  return approvalOf(previous) !== chosen || involvementOf(previous) !== level
    || level !== undefined && isLaunchProfileV2(previous) && isLaunchProfileV2(input.profile)
      && !sameStrictJsonValue(previous.defaultPermissionModeByTargetKey ?? {}, input.profile.defaultPermissionModeByTargetKey ?? {});
}

/** Host ports perform transport/navigation; the existing domain service owns CRUD decisions. */
export function createProfileActionExecuteV1(ports: ProfileActionHostPortsV1) {
  const resolveOperations = async () => typeof ports.operations === 'function' ? await ports.operations() : ports.operations;
  return async (request: ProfileActionRequestV1, context: ActionExecutorContext): Promise<ActionExecuteResult> => {
    let result: ProfileActionOutputByIdV1[ProfileActionIdV1] | ActionExecuteFailure;
    const unsupported = (): ActionExecuteFailure => ({ ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${request.actionId}` });
    if (context.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
    switch (request.actionId) {
      case 'launch_profiles.read':
        result = readBuiltInSessionPresetOperationV1(request.input.id)
          ?? (ports.read ? await ports.read(request.input, context) : (await resolveOperations()).read(request.input));
        if (request.forSessionStart && ports.readSourceSettings && 'status' in result
          && result.status === 'invalid' && result.reason === 'profile-not-found') {
          const rawSettings = await ports.readSourceSettings();
          const upgrade = (await resolveOperations()).readMissingUpgradeRefusal(request.input.id, rawSettings);
          if (upgrade) return upgrade;
        }
        break;
      case 'launch_profiles.search': result = (await resolveOperations()).search(request.input); break;
      case PROFILE_CREATE_ACTION_ID_V1: {
        if ('artifact' in request) {
          result = await (await resolveOperations()).createArtifactReference(request.artifact);
          break;
        }
        const { owner, ...input } = request.input;
        if (!owner) { result = await (await resolveOperations()).save(input); break; }
        if (!ports.createTeam) return unsupported();
        const environment = resolveProfileEnvironmentForSaveV1(input.profile.id, input.profile.extraEnvironmentVariables);
        if (environment.status === 'invalid') { result = environment; break; }
        const { artifactId, revision } = await ports.createTeam({ owner,
          profile: { ...input.profile, extraEnvironmentVariables: environment.variables } }, context);
        result = { status: 'updated', id: input.profile.id,
          location: { kind: 'artifact', artifactId, ...revision } };
        break;
      }
      case 'launch_profiles.save': result = ports.save ? await ports.save(request.input, context) : await (await resolveOperations()).save(request.input); break;
      case 'launch_profiles.duplicate': result = await (await resolveOperations()).duplicate(request.input); break;
      case 'launch_profiles.enabled.set': result = await (await resolveOperations()).setEnabled(request.input); break;
      case 'launch_profiles.delete': result = await (await resolveOperations()).remove(request.input); break;
      case 'launch_profiles.select': result = ports.select ? await ports.select(request.input, context) : unsupported(); break;
      case 'launch_profiles.favorite.set': result = ports.favorite ? await ports.favorite(request.input, context) : unsupported(); break;
      case 'launch_profiles.edit': result = ports.edit ? await ports.edit(request.input, context) : unsupported(); break;
      case 'launch_profiles.draft.discard': result = ports.discardDraft ? await ports.discardDraft(request.input, context) : unsupported(); break;
      case 'launch_profiles.secrets.select': result = ports.selectSecret ? await ports.selectSecret(request.input, context) : unsupported(); break;
      case 'launch_profiles.legacy.preview': result = ports.legacyPreview ? await ports.legacyPreview(request.input, context) : unsupported(); break;
      case 'launch_profiles.legacy.convert': result = ports.legacyConvert ? await ports.legacyConvert(request.input, context) : unsupported(); break;
      case 'launch_profiles.legacy.resolve_conflict': result = ports.legacyResolveConflict ? await ports.legacyResolveConflict(request.input, context) : unsupported(); break;
    }
    return 'ok' in result ? result : { ok: true, result };
  };
}
