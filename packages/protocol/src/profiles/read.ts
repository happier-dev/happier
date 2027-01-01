import { actionStartTargetUnavailableV1 } from '../actions/executor/actionStartDiagnostics.js';
import { PROFILE_UPGRADE_REQUIRED_V1 } from '../workflows/workflowTargetUnavailableReasonV1.js';
import type { ProfileCatalogSnapshotV1 } from './profileCatalogV1.js';
import { hasAgentCliOverride } from '../plugins/contributions/agentCliMetadata.js';
import type { LaunchProfilePlacementPreferenceV1, LaunchProfileCheckoutPreferenceV1 } from './launchPreferencesV1.js';
import { AIBackendProfileSchema, buildBackendProfileSchema } from './backendProfileSchema.js';
import { EnvironmentVariableSchema, ProfileActionEnvironmentVariableV1Schema } from './environmentVariables.js';
import { PROVIDER_MIGRATION_SOURCE_PROFILE_IDS } from './builtInBackendProfiles.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import {
  projectHistoricalBuiltInAiLaunchProfileV1,
  getHistoricalBuiltInAiLaunchProfileV1,
  isHistoricalBuiltInAiLaunchProfileIdV1,
  type HistoricalAiBackendProfileV1,
} from './historicalCompatibilityV1.js';
export { isHistoricalBuiltInAiLaunchProfileIdV1 } from './historicalCompatibilityV1.js';
import { SESSION_PRESET_BODY_VERSION, StoredLaunchProfileV2Schema, buildStoredLaunchProfileBodySchema, type LaunchProfileV2 } from './v2/schema.js';
import type { ProviderSettingsMigrationStateV1 } from '../providers/settings/v1.js';
import type { ArtifactSharingResourceV1 } from '../artifacts/artifactSharingV1.js';
import { LaunchProfileArtifactReferenceV1Schema, readLaunchProfileArtifactV1, readLaunchProfileArtifactForReferenceCensusV1 } from '../launchProfiles/launchProfileArtifactV1.js';
import { ProfileRecordV1Schema, StoredProfileRecordV1Schema, ProfileSecretBindingsV1Schema, ProfileRowRevisionV1Schema, resolveEffectiveProfileSecretBindingsV1, type ProfileRecordV1 } from './profileRecordSchemaV1.js';
export { resolveEffectiveProfileSecretBindingsV1 } from './profileRecordSchemaV1.js';
import { PromptStackEntryV1Schema, type PromptStackEntryV1 } from '../prompts/library/promptStacksV1.js';
import { CodingPromptBehaviorOverridesV1Schema, HistoricalCodingPromptBehaviorProfileOverrideV1Schema } from '../prompts/codingPromptBehaviorV1.js';
import { ArtifactRevisionV1Schema } from '../artifacts/artifactRevisionV1.js';
import { listSavedSecretReferenceCarrierPathsV1 } from '../account/settings/savedSecretReferenceV1.js';
import type { ProfileTransferControlV1 } from './profileTransferV1.js';
import type { ProviderContributionV1 } from '../providers/contributions/v1.js';
import { listLegacyAiLaunchProfileUnpromotedCredentialEnvironmentVariableNamesV1, requiresLegacyAiLaunchProfileProviderSourcePreparationV1 } from '../providers/migrations/legacyProfilesV1.js';
import { SessionPresetStartsAsV1Schema, SessionSetupBodyV1Schema } from '../sessions/creation/sessionSetupBodyV1.js';
import { LaunchProfileIdV2Schema } from './v2/profileId.js';
import { projectNativeJsonValueForTransport, sameStrictJsonValue } from '../json/strictJsonValue.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';

export type AiLaunchProfileSourceV1 = Readonly<{
  startsAs?: NonNullable<ProfileRecordV1['convertedSetup']>['startsAs'];
  capabilitySelection?: NonNullable<ProfileRecordV1['convertedSetup']>['capabilitySelection'];
  artifactId?: string;
  secretBindings?: Readonly<Record<string, string>>;
  shared?: boolean;
  viewOnly?: boolean;
  revision?: Readonly<{ headerVersion: number; bodyVersion: number }>;
  enabled?: boolean;
  promptStack?: readonly PromptStackEntryV1[];
  skillSeeds?: readonly string[];
  profileRecordRevision?: number;
}>;
type OpenedPresetV1 = LaunchProfileV2 & AiLaunchProfileSourceV1 & Readonly<{ isBuiltIn?: true }>;
export type AiLaunchProfile = (HistoricalAiBackendProfileV1 & AiLaunchProfileSourceV1) | OpenedPresetV1;

function buildAiLaunchProfileProjectionV1<
  Variable extends typeof EnvironmentVariableSchema | typeof ProfileActionEnvironmentVariableV1Schema,
>(variable: Variable) {
  const legacy = buildBackendProfileSchema(variable);
  const preset = buildStoredLaunchProfileBodySchema(variable);
  const source = {
    artifactId: z.optional(LaunchProfileArtifactReferenceV1Schema.shape.artifactId),
    secretBindings: z.optional(z.readonly(ProfileSecretBindingsV1Schema)),
    shared: z.optional(z.boolean()), viewOnly: z.optional(z.boolean()),
    revision: z.optional(z.readonly(ArtifactRevisionV1Schema)),
    enabled: z.optional(z.boolean()),
    profileRecordRevision: z.optional(ProfileRowRevisionV1Schema),
  };
  return {
    legacy: (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.safeExtend(legacy, { ...source,
      startsAs: z.optional(SessionPresetStartsAsV1Schema),
      capabilitySelection: SessionSetupBodyV1Schema.shape.capabilitySelection,
      codingPromptBehaviorV1: z.optional((<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(HistoricalCodingPromptBehaviorProfileOverrideV1Schema._zod.def.innerType)),
      codingPromptBehaviorOverrides: z.optional(CodingPromptBehaviorOverridesV1Schema),
    })),
    preset: (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.safeExtend(preset, { ...source, isBuiltIn: z.optional(z.literal(true)) })),
  };
}

/** Opened public results are closed; retained attachments remain readable during conversion. */
function buildOpenedLaunchProfileSchema<
  Variable extends typeof EnvironmentVariableSchema | typeof ProfileActionEnvironmentVariableV1Schema,
>(variable: Variable) {
  const { legacy, preset } = buildAiLaunchProfileProjectionV1(variable);
  const retained = {
    promptStack: z.optional(z.readonly(z.array(PromptStackEntryV1Schema))),
    skillSeeds: z.optional(z.readonly(z.array(z.string().check(z.minLength(1))))),
  };
  return z.union([z.safeExtend(legacy, retained), z.safeExtend(preset, retained)]);
}

export const AiLaunchProfileV1Schema = lazyZodSchema(() =>
  buildOpenedLaunchProfileSchema(EnvironmentVariableSchema));
export const AiLaunchProfileActionReadV1Schema = lazyZodSchema(() =>
  buildOpenedLaunchProfileSchema(ProfileActionEnvironmentVariableV1Schema));

/** Existing editors can save projected bodies with their original identity and revision. */
export const AiLaunchProfileSaveV1Schema = lazyZodSchema(() => {
  const { legacy, preset } = buildAiLaunchProfileProjectionV1(ProfileActionEnvironmentVariableV1Schema);
  return z.union([legacy, preset]);
});
export type AiLaunchProfileSaveV1 = z.output<typeof AiLaunchProfileSaveV1Schema>;

export function isLaunchProfileV2<T extends AiLaunchProfile | AiLaunchProfileSaveV1>(
  profile: T,
): profile is Extract<T, { v: typeof SESSION_PRESET_BODY_VERSION }> {
  return 'v' in profile && profile.v === SESSION_PRESET_BODY_VERSION;
}

type ArtifactProfileSource = AiLaunchProfileSourceV1;
export function presetNamesAgentProgram(profile: AiLaunchProfile | undefined, agentId: string): boolean {
  if (!profile) return false;
  const entries = isLaunchProfileV2(profile) ? profile.extraEnvironmentVariables : profile.environmentVariables;
  return hasAgentCliOverride(agentId, key => {
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index]!;
      if (entry.name === key) return entry.value;
    }
    return undefined;
  });
}

export type AiLaunchProfileCollectionEntry =
  | (Readonly<{ kind: 'legacy'; profile: HistoricalAiBackendProfileV1 & AiLaunchProfileSourceV1; raw: unknown }> & ArtifactProfileSource)
  | (Readonly<{ kind: 'slim'; profile: OpenedPresetV1; raw: unknown }> & ArtifactProfileSource)
  | Readonly<{ kind: 'opaque'; raw: unknown }>;

export type AiLaunchProfileReadDiagnostic = Readonly<{
  index: number;
  reason: 'future_version' | 'malformed' | 'artifact_unavailable' | 'identity_mismatch';
}>;

export type AiLaunchProfileCollectionReadResult = Readonly<{
  raw: unknown;
  entries: readonly AiLaunchProfileCollectionEntry[];
  diagnostics: readonly AiLaunchProfileReadDiagnostic[];
}>;

/** Ownership follows the opened definition, never an identity retained through conversion. */
export function isBuiltInAiLaunchProfileV1(profile: Readonly<{
  id: string;
  isBuiltIn?: boolean;
  artifactId?: string;
}>): boolean {
  return profile.isBuiltIn === true && profile.artifactId === undefined;
}

/** These built-ins remain executable while their legacy source is still in use. */
export function readLegacyProviderBuiltInProfilesV1(
  sourceIds: ReadonlySet<string>,
  completedSourceIds?: ReadonlySet<string>,
): HistoricalAiBackendProfileV1[] {
  return PROVIDER_MIGRATION_SOURCE_PROFILE_IDS.flatMap((id) => {
    if (!sourceIds.has(id) || completedSourceIds?.has(id)) return [];
    const profile = getHistoricalBuiltInAiLaunchProfileV1(id);
    return profile ? [projectHistoricalBuiltInAiLaunchProfileV1(profile)] : [];
  });
}

/** Entity enablement owns its row; only a builtin without membership reads Settings. */
export function readAiLaunchProfileEnabledV1(
  profile: Readonly<{ id: string; isBuiltIn?: boolean; artifactId?: string; enabled?: boolean; defaultEnabled?: boolean }>,
  enabledById: Readonly<Record<string, boolean>>,
): boolean {
  return profile.enabled ?? enabledById[profile.id] ?? profile.defaultEnabled ?? true;
}

/** Presence is not emptiness: explicit empty or malformed roots still require captured transfer. */
export function hasProfileTransferSourceV1(raw: unknown): boolean {
  if (!plainRecord(raw)) return true;
  if (['profiles', 'secretBindingsByProfileId'].some((key) => Object.hasOwn(raw, key))) return true;
  if (Object.hasOwn(raw, 'profileEnabledById')) {
    const enabled = raw.profileEnabledById;
    if (!plainRecord(enabled) || Object.entries(enabled).some(([id, value]) => !isHistoricalBuiltInAiLaunchProfileIdV1(id) || typeof value !== 'boolean')) return true;
  }
  if (!Object.hasOwn(raw, 'promptStacksV1')) return false;
  const stacks = raw.promptStacksV1;
  if (!plainRecord(stacks) || stacks.v !== 1 || !plainRecord(stacks.surfaces)) return true;
  return Object.hasOwn(stacks.surfaces, 'profilesById');
}

/** Select the sole reader without mistaking a native Account for an unactivated transfer. */
export function resolveProfileCatalogAuthorityV1(input: Readonly<{
  rawSettings: unknown;
  control: ProfileTransferControlV1 | null;
}>): 'destination' | 'legacy' {
  if (input.control?.phase === 'active') return 'destination';
  if (input.control?.phase === 'prepared') return 'legacy';
  return hasProfileTransferSourceV1(input.rawSettings) ? 'legacy' : 'destination';
}

/** Retire only the addressed no-entity enablement source; other preference bytes stay owned by Settings. */
export function removeProfileEnabledPreferenceV1(raw: Readonly<Record<string, unknown>>, profileId: string): Record<string, unknown> {
  const enabled = raw.profileEnabledById;
  if (!plainRecord(enabled) || !Object.hasOwn(enabled, profileId)) return { ...raw };
  const nextEnabled = { ...enabled };
  delete nextEnabled[profileId];
  return { ...raw, profileEnabledById: nextEnabled };
}

export function removeProfilePreferenceReferencesV1(
  raw: Readonly<Record<string, unknown>>,
  profileId: string,
  _definition: ProfileRecordV1['definition'] | undefined,
): Record<string, unknown> {
  return { ...removeProfileEnabledPreferenceV1(raw, profileId),
    ...(Array.isArray(raw.favoriteProfiles) ? { favoriteProfiles: raw.favoriteProfiles.filter((entry) => entry !== profileId) } : {}),
  };
}

export const PROFILE_TRANSFERRED_SOURCE_ROOTS_V1 = ['profiles', 'secretBindingsByProfileId'] as const;

/** Only private row inventory entries name logical Profiles; Artifact ids name resources. */
export function listTransferredProfileIdsV1(control: ProfileTransferControlV1): readonly string[] {
  return control.inventory.flatMap((entry) => entry.kind === 'account_row' ? [entry.id] : []);
}

/** Source cleanup only, after the captured complete transfer has become active. */
export function removeTransferredProfileSourcesV1(raw: Readonly<Record<string, unknown>>, transferredProfileIds: readonly string[]): Record<string, unknown> {
  const next = { ...raw };
  for (const root of PROFILE_TRANSFERRED_SOURCE_ROOTS_V1) delete next[root];
  const entityIds = new Set(transferredProfileIds);
  if (plainRecord(raw.profileEnabledById)) {
    next.profileEnabledById = Object.fromEntries(Object.entries(raw.profileEnabledById)
      .filter(([id]) => !entityIds.has(id)));
  }
  if (plainRecord(raw.promptStacksV1) && plainRecord(raw.promptStacksV1.surfaces)) {
    const surfaces = { ...raw.promptStacksV1.surfaces };
    delete surfaces.profilesById;
    next.promptStacksV1 = { ...raw.promptStacksV1, surfaces };
  }
  return next;
}

export function readAiLaunchProfileCollection(raw: unknown, options?: Readonly<{
  /** Already-authorized, opened documents; this reader never fetches foreign data. */
  artifactsById: ReadonlyMap<string, ArtifactSharingResourceV1>;
  includeShared?: boolean;
}>): AiLaunchProfileCollectionReadResult {
  const entries: AiLaunchProfileCollectionEntry[] = [];
  const diagnostics: AiLaunchProfileReadDiagnostic[] = [];
  (Array.isArray(raw) ? raw : []).forEach((entry, index) => {
    const reference = createStoredReadSchema(LaunchProfileArtifactReferenceV1Schema).safeParse(entry);
    if (reference.success) {
      const resource = options?.artifactsById.get(reference.data.artifactId);
      const content = resource?.artifactId === reference.data.artifactId ? readLaunchProfileArtifactV1(resource) : null;
      if (!content) {
        diagnostics.push({ index, reason: 'artifact_unavailable' });
        entries.push({ kind: 'opaque', raw: entry });
      } else {
        const source = { artifactId: reference.data.artifactId, secretBindings: content.secretBindings,
          shared: resource?.access === 'view' || resource?.access === 'edit' || resource?.access === 'admin',
          viewOnly: resource?.access === 'view', ...(resource?.revision ? { revision: resource.revision } : {}) };
        if ('v' in content.profile) entries.push({ kind: 'slim', profile: { ...content.profile, ...source }, raw: entry, ...source });
        else entries.push({ kind: 'legacy', profile: { ...projectHistoricalBuiltInAiLaunchProfileV1(content.profile), ...source }, raw: entry, ...source });
      }
      return;
    }
    const slim = createStoredReadSchema(StoredLaunchProfileV2Schema).safeParse(entry);
    if (slim.success) {
      entries.push({ kind: 'slim', profile: slim.data, raw: entry });
      return;
    }
    const version = entry && typeof entry === 'object' && !Array.isArray(entry)
      ? Reflect.get(entry, 'v')
      : undefined;
    // A versioned row belongs to that version's schema. Never strip its version
    // and silently reinterpret malformed/future content as a legacy profile.
    const legacy = version === undefined ? createStoredReadSchema(AIBackendProfileSchema).safeParse(entry) : null;
    if (legacy?.success) {
      entries.push({
        kind: 'legacy',
        profile: projectHistoricalBuiltInAiLaunchProfileV1(legacy.data),
        raw: entry,
      });
      return;
    }
    diagnostics.push({ index, reason: typeof version === 'number' && version > SESSION_PRESET_BODY_VERSION ? 'future_version' : 'malformed' });
    entries.push({ kind: 'opaque', raw: entry });
  });
  if (options?.includeShared) {
    const referenced = new Set((Array.isArray(raw) ? raw : []).flatMap((row) => {
      const reference = createStoredReadSchema(LaunchProfileArtifactReferenceV1Schema).safeParse(row);
      return reference.success ? [reference.data.artifactId] : [];
    }));
    for (const resource of options.artifactsById.values()) {
      if (resource.header.kind !== 'launch-profile.v1' || referenced.has(resource.artifactId) || !['view', 'edit', 'admin'].includes(resource.access ?? '')) continue;
      const shared = readAiLaunchProfileCollection([{ artifactId: resource.artifactId }], { artifactsById: options.artifactsById });
      diagnostics.push(...shared.diagnostics.map(diagnostic => ({ ...diagnostic, index: entries.length })));
      entries.push(...shared.entries);
    }
  }
  return { raw, entries, diagnostics };
}

/** Effective reference admission uses the Artifact census owner, never a private-only approximation. */
export function readEffectiveProfileSecretBindingsV1(record: ProfileRecordV1, options: Readonly<{
  artifactsById: ReadonlyMap<string, ArtifactSharingResourceV1>;
}>): Readonly<Record<string, string>> | null {
  if (record.definition.kind !== 'artifact') return resolveEffectiveProfileSecretBindingsV1({}, record.secretBindings);
  const artifactId = record.definition.artifactId;
  const resource = options.artifactsById.get(artifactId);
  const artifact = resource?.artifactId === artifactId ? readLaunchProfileArtifactForReferenceCensusV1(resource) : null;
  if (!artifact || artifact.profile.id !== record.id) return null;
  return resolveEffectiveProfileSecretBindingsV1(artifact.secretBindings, record.secretBindings);
}

/** A captured legacy source retains its body and attachments while launch preferences may change. */
export function createLegacyProfileCloneRecordV1(input: Readonly<{
  source: ProfileRecordV1; id: string; name: string; createdAt: number; updatedAt: number;
  placement?: LaunchProfilePlacementPreferenceV1; checkout?: LaunchProfileCheckoutPreferenceV1;
  artifactsById?: ReadonlyMap<string, ArtifactSharingResourceV1>;
}>): ProfileRecordV1 | null {
  const artifact = input.source.definition.kind === 'artifact'
    ? input.artifactsById?.get(input.source.definition.artifactId) : undefined;
  const body = input.source.definition.kind === 'legacy' ? input.source.definition.profile
    : artifact ? readLaunchProfileArtifactV1(artifact)?.profile : undefined;
  if (!body || 'v' in body || body.id !== input.source.id
    || !(body.authMode === 'machineLogin' || body.requiresMachineLogin || body.requiresMachineLoginTargetKey)
    || requiresLegacyAiLaunchProfileProviderSourcePreparationV1(body)
    || !LaunchProfileIdV2Schema.safeParse(input.id).success || input.id === input.source.id
    || isHistoricalBuiltInAiLaunchProfileIdV1(input.id)) return null;
  const effective = readEffectiveProfileSecretBindingsV1(input.source, { artifactsById: input.artifactsById ?? new Map() });
  if (!effective) return null;
  const clone = ProfileRecordV1Schema.safeParse({ ...input.source, id: input.id,
    definition: { kind: 'legacy', profile: { ...body, id: input.id, name: input.name,
      isBuiltIn: false, createdAt: input.createdAt, updatedAt: input.updatedAt,
      ...(input.placement !== undefined ? { placement: input.placement } : {}),
      ...(input.checkout !== undefined ? { checkout: input.checkout } : {}) } },
    secretBindings: { ...effective, ...input.source.secretBindings } });
  return clone.success ? clone.data : null;
}

export function isLegacyProfileSourcePreservingCloneV1(input: Readonly<{
  source: ProfileRecordV1; record: ProfileRecordV1; artifactsById?: ReadonlyMap<string, ArtifactSharingResourceV1>;
}>): boolean {
  if (input.record.definition.kind !== 'legacy') return false;
  const body = input.record.definition.profile;
  const expected = createLegacyProfileCloneRecordV1({ ...input, id: input.record.id,
    name: body.name, createdAt: body.createdAt, updatedAt: body.updatedAt, placement: body.placement, checkout: body.checkout });
  return expected !== null && sameStrictJsonValue(projectNativeJsonValueForTransport(expected),
    projectNativeJsonValueForTransport(input.record));
}

/** One projection for opened private records; Artifact grants remain resource-owned. */
export function readAiLaunchProfileRecords(raw: readonly unknown[], options?: Readonly<{
  artifactsById: ReadonlyMap<string, ArtifactSharingResourceV1>;
  includeShared?: boolean;
  recordRevisionsById?: ReadonlyMap<string, number>;
}>): AiLaunchProfileCollectionReadResult {
  const entries: AiLaunchProfileCollectionEntry[] = [];
  const diagnostics: AiLaunchProfileReadDiagnostic[] = [];
  const referencedArtifactIds = new Set<string>();
  raw.forEach((value, index) => {
    const parsed = StoredProfileRecordV1Schema.safeParse(value);
    if (!parsed.success) {
      const version = value && typeof value === 'object' ? Reflect.get(value, 'v') : undefined;
      diagnostics.push({ index, reason: typeof version === 'number' && version > 1 ? 'future_version' : 'malformed' });
      entries.push({ kind: 'opaque', raw: value });
      return;
    }
    const record = parsed.data;
    const definition = record.definition;
    if (definition.kind === 'artifact') referencedArtifactIds.add(definition.artifactId);
    const collection = readAiLaunchProfileCollection([
      definition.kind === 'artifact' ? { artifactId: definition.artifactId } : definition.profile,
    ], options ? { artifactsById: options.artifactsById } : undefined);
    const entry = collection.entries[0];
    if (!entry || entry.kind === 'opaque') {
      entries.push({ kind: 'opaque', raw: value });
      diagnostics.push(...collection.diagnostics.map((diagnostic) => ({ ...diagnostic, index })));
      return;
    }
    if (entry.profile.id !== record.id) {
      entries.push({ kind: 'opaque', raw: value });
      diagnostics.push({ index, reason: 'identity_mismatch' });
      return;
    }
    const profileRecordRevision = options?.recordRevisionsById?.get(record.id);
    const source = { ...record.convertedSetup, enabled: record.enabled,
      ...(record.promptStack.length > 0 ? { promptStack: record.promptStack } : {}),
      ...(record.skillSeeds.length > 0 ? { skillSeeds: record.skillSeeds } : {}),
      secretBindings: resolveEffectiveProfileSecretBindingsV1(entry.profile.secretBindings ?? {}, record.secretBindings),
      ...(profileRecordRevision === undefined ? {} : { profileRecordRevision }) };
    if (entry.kind === 'legacy') entries.push({ ...entry, raw: value, profile: { ...entry.profile, ...source }, ...source });
    else entries.push({ ...entry, raw: value, profile: { ...entry.profile, ...source }, ...source });
  });
  if (options?.includeShared) {
    const artifactsById = new Map([...options.artifactsById].filter(([, resource]) => !referencedArtifactIds.has(resource.artifactId)));
    const shared = readAiLaunchProfileCollection([], { artifactsById, includeShared: true });
    diagnostics.push(...shared.diagnostics.map(diagnostic => ({ ...diagnostic, index: raw.length + diagnostic.index })));
    for (const entry of shared.entries) if (entry.kind !== 'opaque') entries.push(entry);
  }
  return { raw, entries, diagnostics };
}

export const LegacyProfileRecordPreparationDiagnosticV1Schema = lazyZodSchema(() => z.strictObject({
  profileId: z.optional(z.string()),
  index: z.optional(z.number().check(z.int(), z.nonnegative())),
  reason: z.enum(['future_version', 'malformed', 'artifact_unavailable', 'identity_mismatch',
    'duplicate_profile_id', 'unresolved_binding_profile', 'unresolved_stack_profile', 'unresolved_enabled_profile',
    'inline-secret-requires-promotion', 'unknown-secret-reference-carrier']),
}));
export type LegacyProfileRecordPreparationDiagnosticV1 = z.infer<typeof LegacyProfileRecordPreparationDiagnosticV1Schema>;

export type LegacyProfileRecordPreparationV1 = Readonly<{
  status: 'complete' | 'partial';
  records: readonly ProfileRecordV1[];
  diagnostics: readonly Readonly<LegacyProfileRecordPreparationDiagnosticV1>[];
}>;

function plainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Read the complete opened predecessor inventory through one canonical attachment projection.
 * Provider routing conversion runs through migrateLegacyAiLaunchProfilesV1 first;
 * pending profiles remain explicit legacy definitions, never guessed V2 env rows.
 * This preparation neither activates authority nor removes source/history bytes.
 */
function readLegacyProfileRecords(raw: Readonly<Record<string, unknown>>, options: Readonly<{
  artifactsById: ReadonlyMap<string, ArtifactSharingResourceV1>;
  providerContributions?: readonly Pick<ProviderContributionV1, 'legacyProfileMigrations'>[];
}> | undefined, forTransfer: boolean): LegacyProfileRecordPreparationV1 {
  const collection = readAiLaunchProfileCollection(raw.profiles, options);
  const diagnostics: Array<LegacyProfileRecordPreparationV1['diagnostics'][number]> = [...collection.diagnostics];
  if (raw.profiles !== undefined && !Array.isArray(raw.profiles)) diagnostics.push({ reason: 'malformed' });
  const bindings = raw.secretBindingsByProfileId === undefined ? {} : raw.secretBindingsByProfileId;
  if (!plainRecord(bindings)) diagnostics.push({ reason: 'malformed' });
  const enabled = raw.profileEnabledById === undefined ? {} : raw.profileEnabledById;
  if (!plainRecord(enabled)) diagnostics.push({ reason: 'malformed' });
  const stacks = raw.promptStacksV1;
  let byProfileStack: Record<string, unknown> = {};
  if (stacks !== undefined) {
    if (!plainRecord(stacks) || stacks.v !== 1 || !plainRecord(stacks.surfaces)
      || (stacks.surfaces.profilesById !== undefined && !plainRecord(stacks.surfaces.profilesById))) {
      diagnostics.push({ reason: 'malformed' });
    } else byProfileStack = stacks.surfaces.profilesById ?? {};
  }
  const records: ProfileRecordV1[] = [];
  const ids = new Set<string>();
  const rawIds = new Set(collection.entries.flatMap((entry) => {
    const id = readOwnStringId(entry.raw);
    return id ? [id] : [];
  }));
  const append = (profile: AiLaunchProfile, artifactId?: string, hasPersistedDefinition = true) => {
    if (ids.has(profile.id)) {
      diagnostics.push({ profileId: profile.id, reason: 'duplicate_profile_id' });
      return;
    }
    ids.add(profile.id);
    const rawBindings = plainRecord(bindings) && Object.hasOwn(bindings, profile.id) ? bindings[profile.id] : {};
    // Predecessor Settings only carried string references. Nullable NONE masks
    // belong to private entity overrides, not malformed retained source bytes.
    const sourceBindings = ProfileSecretBindingsV1Schema.safeParse(rawBindings);
    if (!sourceBindings.success) {
      diagnostics.push({ profileId: profile.id, reason: 'malformed' });
      return;
    }
    if (forTransfer && hasPersistedDefinition && !artifactId && listLegacyAiLaunchProfileUnpromotedCredentialEnvironmentVariableNamesV1({
      environmentVariables: isLaunchProfileV2(profile) ? profile.extraEnvironmentVariables : profile.environmentVariables,
      envVarRequirements: profile.envVarRequirements ?? [],
    }, options?.providerContributions ?? []).length > 0) {
      diagnostics.push({ profileId: profile.id, reason: 'inline-secret-requires-promotion' });
      return;
    }
    const rawStack = Object.hasOwn(byProfileStack, profile.id) ? byProfileStack[profile.id] : [];
    if (forTransfer && listSavedSecretReferenceCarrierPathsV1(rawStack).length > 0) {
      diagnostics.push({ profileId: profile.id, reason: 'unknown-secret-reference-carrier' });
      return;
    }
    const enabledValue = plainRecord(enabled) && Object.hasOwn(enabled, profile.id) ? enabled[profile.id]
      : isLaunchProfileV2(profile) ? true : profile.defaultEnabled;
    const definition = artifactId ? { kind: 'artifact' as const, artifactId }
      : isLaunchProfileV2(profile) ? { kind: 'inline' as const, profile }
        : { kind: 'legacy' as const, profile };
    const parsed = StoredProfileRecordV1Schema.safeParse({ v: 1, id: profile.id, definition,
      enabled: enabledValue, promptStack: rawStack, secretBindings: rawBindings });
    if (!parsed.success) {
      diagnostics.push({ profileId: profile.id, reason: 'malformed' });
      return;
    }
    records.push(ProfileRecordV1Schema.parse(parsed.data));
  };
  collection.entries.forEach((entry, index) => {
    if (entry.kind === 'opaque') return;
    if (forTransfer && entry.artifactId) {
      const resource = options?.artifactsById.get(entry.artifactId);
      if (!resource || !readLaunchProfileArtifactForReferenceCensusV1(resource)) {
        diagnostics.push({ profileId: entry.profile.id, index, reason: 'unknown-secret-reference-carrier' });
        return;
      }
    }
    if (forTransfer && listSavedSecretReferenceCarrierPathsV1(entry.raw).length > 0) {
      diagnostics.push({ profileId: entry.profile.id, index, reason: 'unknown-secret-reference-carrier' });
      return;
    }
    append(entry.profile, entry.artifactId);
  });
  if (plainRecord(enabled)) {
    for (const [profileId, value] of Object.entries(enabled)) {
      if (typeof value !== 'boolean') diagnostics.push({ profileId, reason: 'malformed' });
      else if (!rawIds.has(profileId) && !ids.has(profileId) && !isHistoricalBuiltInAiLaunchProfileIdV1(profileId)) {
        diagnostics.push({ profileId, reason: 'unresolved_enabled_profile' });
      }
    }
  }
  const attachedIds = new Set([
    ...Object.keys(plainRecord(bindings) ? bindings : {}),
    ...Object.keys(byProfileStack),
  ]);
  for (const profileId of attachedIds) {
    if (ids.has(profileId) || rawIds.has(profileId)) continue;
    const builtin = getHistoricalBuiltInAiLaunchProfileV1(profileId);
    // Reconstructed code-owned templates are not literal credential carriers in
    // Settings. Only the retained private bindings and stack are source bytes.
    if (builtin) append(projectHistoricalBuiltInAiLaunchProfileV1(builtin), undefined, false);
    else diagnostics.push({ profileId, reason: plainRecord(bindings) && Object.hasOwn(bindings, profileId)
      ? 'unresolved_binding_profile' : 'unresolved_stack_profile' });
  }
  return { status: diagnostics.length === 0 ? 'complete' : 'partial', records, diagnostics };
}

/** Inactive source read-through for display/repair, not destination authority. */
export function readLegacyProfileRecordsV1(raw: Readonly<Record<string, unknown>>, options?: Readonly<{
  artifactsById: ReadonlyMap<string, ArtifactSharingResourceV1>;
}>): LegacyProfileRecordPreparationV1 {
  return readLegacyProfileRecords(raw, options, false);
}

/** Complete source eligibility before a write, never activation or source cleanup. */
export function prepareLegacyProfileRecordsV1(raw: Readonly<Record<string, unknown>>, options?: Readonly<{
  artifactsById: ReadonlyMap<string, ArtifactSharingResourceV1>;
  providerContributions?: readonly Pick<ProviderContributionV1, 'legacyProfileMigrations'>[];
}>): LegacyProfileRecordPreparationV1 {
  return readLegacyProfileRecords(raw, options, true);
}

/** Fetching stays in the mode-aware, grant-authorized Artifact store; all hosts share this inventory.
 * The reference input may still be loading while the independent shared inventory is read.
 */
export async function loadAiLaunchProfileArtifacts(raw: unknown, store: Readonly<{
  read: (artifactId: string, options?: Readonly<{ signal?: AbortSignal }>) => Promise<ArtifactSharingResourceV1 | null>;
  readMany?: (artifactIds: readonly string[], options?: Readonly<{ signal?: AbortSignal }>) =>
    Promise<readonly PromiseSettledResult<ArtifactSharingResourceV1 | null>[]>;
  list?: (options: Readonly<{ limit: number; kind?: string; cursor?: string; signal?: AbortSignal }>) => Promise<Readonly<{
    items: readonly ArtifactSharingResourceV1[]; nextCursor?: string;
  }>>;
}>, signal?: AbortSignal): Promise<ReadonlyMap<string, ArtifactSharingResourceV1>> {
  const [references, sharedIds] = await Promise.all([raw, listSharedLaunchProfileIds(store, signal)]);
  const ids = new Set<string>();
  for (const row of Array.isArray(references) ? references : []) {
    const record = StoredProfileRecordV1Schema.safeParse(row);
    if (record.success) {
      if (record.data.definition.kind === 'artifact') ids.add(record.data.definition.artifactId);
      continue;
    }
    const reference = createStoredReadSchema(LaunchProfileArtifactReferenceV1Schema).safeParse(row);
    if (reference.success) ids.add(reference.data.artifactId);
  }
  for (const id of sharedIds) ids.add(id);
  const artifacts = new Map<string, ArtifactSharingResourceV1>();
  const orderedIds = [...ids];
  if (store.readMany && orderedIds.length > 0) {
    signal?.throwIfAborted();
    const rows = await store.readMany(orderedIds, signal ? { signal } : undefined);
    signal?.throwIfAborted();
    if (rows.length !== orderedIds.length) throw new Error('artifact_read_batch_invalid');
    rows.forEach((settled, index) => {
      if (settled.status === 'fulfilled' && settled.value?.artifactId === orderedIds[index]) {
        artifacts.set(orderedIds[index]!, settled.value);
      }
    });
  } else {
    for (const id of orderedIds) {
      signal?.throwIfAborted();
      const artifact = await store.read(id, signal ? { signal } : undefined);
      signal?.throwIfAborted();
      if (artifact?.artifactId === id) artifacts.set(id, artifact);
    }
  }
  return artifacts;
}

async function listSharedLaunchProfileIds(
  store: Pick<Parameters<typeof loadAiLaunchProfileArtifacts>[1], 'list'>, signal?: AbortSignal,
): Promise<readonly string[]> {
  if (!store.list) return [];
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    signal?.throwIfAborted();
    // The canonical Artifact selector owns indexed demand and witnessed legacy
    // header discovery; Profiles never needs an unrelated classified inventory.
    const page = await store.list({ kind: 'launch-profile.v1', limit: 500,
      ...(cursor ? { cursor } : {}), ...(signal ? { signal } : {}) });
    for (const item of page.items) {
      if (item.header.kind === 'launch-profile.v1' && ['view', 'edit', 'admin'].includes(item.access ?? '')) ids.push(item.artifactId);
    }
    if (page.nextCursor !== undefined && page.nextCursor === cursor) throw Object.assign(new Error('artifact_list_cursor_invalid'), { code: 'artifact_list_cursor_invalid' });
    cursor = page.nextCursor;
  } while (cursor);
  return ids;
}

/** For a reader outside the App. The App has finished the upgrade when it shows this cause, so it has its own words. */
const PROFILE_UPGRADE_REQUIRED_MESSAGE_V1 =
  'Open the Happier App once to finish the upgrade. Then this Preset works again.';

/** The caller already tried to open the Preset. Check the destination inventory before consulting retained Settings. */
export function readMissingProfileUpgradeRefusalV1(profileId: string, catalog: ProfileCatalogSnapshotV1 | undefined,
  rawSettings: Readonly<Record<string, unknown>> | null | undefined) {
  if (catalog?.status !== 'ready' || catalog.source !== 'destination'
    || catalog.records.some(({ record }) => record.id === profileId)
    || catalog.tombstones?.some(({ id }) => id === profileId)
    || catalog.diagnostics.some(({ id }) => id === profileId)
    || !Array.isArray(rawSettings?.profiles)
    || !rawSettings.profiles.some((profile: unknown) => readOwnStringId(profile) === profileId)) return undefined;
  const refusal = actionStartTargetUnavailableV1(undefined, 'agent_start_context', 'profile_unavailable', {
    phase: 'agent_start.preset', errorClass: 'Error', errorCode: 'target_unavailable', httpStatus: null,
    nativeErrorReason: PROFILE_UPGRADE_REQUIRED_V1, diagnostic: { reason: 'profile_unavailable' },
  });
  return { ...refusal, error: PROFILE_UPGRADE_REQUIRED_MESSAGE_V1,
    details: { ...refusal.details, errorCode: PROFILE_UPGRADE_REQUIRED_V1 } };
}

function readOwnStringId(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = Reflect.get(raw, 'id');
  return typeof id === 'string' && id.length > 0 ? id : null;
}

/**
 * Fail-safe UI pruning predicate. Migration completion is intentionally not a
 * deletion signal here: the daemon's whole-account CAS transform owns removal
 * of migrated bindings in the same atomic write as the provider connection.
 */
export function shouldPreserveLegacyAiLaunchProfileBindingV1(input: Readonly<{
  profileId: string;
  collection: AiLaunchProfileCollectionReadResult;
  migration?: ProviderSettingsMigrationStateV1 | null;
}>): boolean {
  if (isHistoricalBuiltInAiLaunchProfileIdV1(input.profileId)) return true;
  if (input.migration?.pendingCustomProfileIds.includes(input.profileId)) return true;
  return input.collection.entries.some((entry) => readOwnStringId(entry.raw) === input.profileId);
}
