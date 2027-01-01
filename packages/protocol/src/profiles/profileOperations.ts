import type { ProfileCatalogRecordV1, ProfileCatalogSnapshotV1 } from './profileCatalogV1.js';
import { hasRetainedProfileAttachmentsV1 } from './convertRetainedProfileAttachmentsV1.js';
import { buildProfileArtifactReferenceRecordV1, ProfileRecordV1Schema, parseProfileRecordForMutationV1, hasChangedReadonlyProfileDefinitionV1, type ProfileRecordV1, type ProfileRowMutationV1, type ProfileLegacyCloneSourceV1 } from './profileRecordSchemaV1.js';
import { createLegacyProfileCloneRecordV1, isLegacyProfileSourcePreservingCloneV1, isBuiltInAiLaunchProfileV1, isHistoricalBuiltInAiLaunchProfileIdV1, isLaunchProfileV2, readAiLaunchProfileEnabledV1, readAiLaunchProfileRecords, readEffectiveProfileSecretBindingsV1, readMissingProfileUpgradeRefusalV1, removeProfileEnabledPreferenceV1, type AiLaunchProfile, type AiLaunchProfileSaveV1 } from './read.js';
import { createStoredReadSchema, replaceStoredObject } from '../json/storedReadSchema.js';
import { projectNativeJsonValueForTransport, sameStrictJsonValue } from '../json/strictJsonValue.js';
import { LaunchProfileV2Schema, StoredLaunchProfileV2Schema, type LaunchProfileV2 } from './v2/schema.js';
import type { LaunchProfilePlacementPreferenceV1, LaunchProfileCheckoutPreferenceV1 } from './launchPreferencesV1.js';
import { LaunchProfileIdV2Schema } from './v2/profileId.js';
import { AIBackendProfileSchema } from './backendProfileSchema.js';
import type { EnvironmentVariable, ProfileActionEnvironmentVariableV1 } from './environmentVariables.js';
import { isProfileSecretEnvironmentValuePresent } from './profileRequirements.js';
import type { ArtifactSharingResourceV1 } from '../artifacts/artifactSharingV1.js';
import { formatSharedSavedSecretRefV1 } from '../account/settings/savedSecretReferenceV1.js';
import { accountSettingsParse } from '../account/settings/accountSettings.js';
import { mapAiLaunchProfileToListItemV1 } from './listProjection.js';
import { getBuiltInBackendProfile } from './builtInBackendProfiles.js';
import { BUILT_IN_SESSION_PRESETS, readBuiltInSessionPreset } from './visibilityV1.js';
import { AccountSettingsPersistedObjectSchema } from '../account/settings/accountSettingsPersistedObject.js';
import type { ArtifactRevisionV1 } from '../artifacts/artifactActionsV1.js';
import { LaunchProfileArtifactV1Schema, readLaunchProfileArtifactV1 } from '../launchProfiles/launchProfileArtifactV1.js';

/** Preserve the incumbent favorite order and the empty machine-environment identity. */
export function setProfileFavoriteIdsV1(ids: readonly string[], id: string, favorite: boolean): string[] {
  const otherIds = [...new Set(ids)].filter(current => current !== id);
  if (!favorite) return otherIds;
  return ids.includes(id) ? [...new Set(ids)] : [id, ...otherIds];
}

export function toggleFavoriteProfileId(ids: string[], id: string): string[] {
  return setProfileFavoriteIdsV1(ids, id, !ids.includes(id));
}

export function setProfileFavoritePreferenceV1(raw: Readonly<Record<string, unknown>>, id: string, favorite: boolean): Record<string, unknown> {
  return { ...raw, favoriteProfiles: setProfileFavoriteIdsV1(accountSettingsParse(raw).favoriteProfiles, id, favorite) };
}

export function setProfileEnabledOverrideV1<Value>(overrides: Readonly<Record<string, Value>> | null | undefined,
  profile: Readonly<{ id: string; defaultEnabled?: boolean }>, enabled: boolean): Record<string, Value | boolean> {
  const next: Record<string, Value | boolean> = { ...overrides };
  if (enabled === (profile.defaultEnabled !== false)) delete next[profile.id];
  else next[profile.id] = enabled;
  return next;
}

export function setBuiltinProfileEnabledPreferenceV1(raw: Readonly<Record<string, unknown>>, id: string, enabled: boolean): Record<string, unknown> {
  const profile = getBuiltInBackendProfile(id);
  if (!profile && !isHistoricalBuiltInAiLaunchProfileIdV1(id)) throw new Error('profile_enablement_invalid');
  const overrides = AccountSettingsPersistedObjectSchema.safeParse(raw.profileEnabledById ?? {});
  if (!overrides.success) throw new Error('profile_enablement_invalid');
  return { ...raw, profileEnabledById: setProfileEnabledOverrideV1(overrides.data, profile ?? { id }, enabled) };
}

/** First membership captures the no-entity preference and retires its source in the same Settings CAS. */
export function prepareBuiltinProfileAttachmentV1(record: ProfileRecordV1, raw: Readonly<Record<string, unknown>>): Readonly<{
  record: ProfileRecordV1; nextSettings: Record<string, unknown>;
}> {
  const admitted = parseProfileRecordForMutationV1({ operation: 'attach-builtin', record });
  if (admitted.definition.kind !== 'legacy') throw new Error('profile_attachment_invalid');
  const overrides = AccountSettingsPersistedObjectSchema.parse(raw.profileEnabledById ?? {});
  const override = Object.hasOwn(overrides, admitted.id) ? overrides[admitted.id] : undefined;
  const enabled = readAiLaunchProfileEnabledV1(admitted.definition.profile,
    typeof override === 'boolean' ? { [admitted.id]: override } : {});
  return { record: { ...admitted, enabled }, nextSettings: removeProfileEnabledPreferenceV1(raw, admitted.id) };
}

export type ProfileOperationResult =
  | Readonly<{ status: 'updated'; id: string; revision: number }>
  | Readonly<{ status: 'conflict'; id: string; revision: number }>
  | Readonly<{ status: 'unavailable'; reason: string }>
  | Readonly<{ status: 'invalid'; reason: 'duplicate-id' | 'duplicate-name' | 'profile-not-found' | 'read-only' | 'legacy-creation-unsupported' | 'invalid-definition' | 'entry_conflict' | 'entry_not_found' | 'invalid_parameters'; id?: string }>;
/** A save that reached a shared body names that body's version. `revision` is only ever the person's own record, so without one it is left out. */
export type ProfileSaveResultV1 = ProfileOperationResult
  | Extract<ReturnType<typeof resolveProfileEnvironmentForSaveV1>, { status: 'invalid' }>
  | Readonly<{ status: 'updated'; id: string; revision?: number; location: Readonly<{ kind: 'artifact'; artifactId: string }> & ArtifactRevisionV1 }>;
export type ProfileBuiltinEnabledInputV1 = Readonly<{ subject: Readonly<{ kind: 'builtin'; id: string }>; enabled: boolean; expectedSettingsVersion: number }>;
export type ProfileBuiltinEnabledResultV1 = Readonly<{ status: 'preference-updated'; id: string; enabled: boolean; settingsVersion: number }>;
type ProfileSecretSelectionV1 = Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'resource'; resourceId: string; expectedResourceRevision: number }>;
type ProfileArtifactRemovalAddressV1 = Readonly<{ artifactId: string; expectedArtifactRevision: ArtifactRevisionV1 }>;
type ProfileRemovalInputV1 = Readonly<{ id: string }> & (Readonly<{ expectedRevision?: number }> | ProfileArtifactRemovalAddressV1);
export type ProfileRemovalResult = Exclude<ProfileOperationResult, Readonly<{ status: 'updated' }>>
  | (Readonly<{ status: 'updated'; id: string;
    authoringMemoryCleanup?: Readonly<{ status: 'unavailable'; reason: 'authoring_memory_cleanup_failed' }> }>
    & (Readonly<{ revision: number }> | Readonly<{ location: { kind: 'artifact'; artifactId: string } }>));
export type ProfileDuplicateDraftResultV1 = Readonly<{ status: 'draft'; profile: AiLaunchProfile; secretBindings: ProfileRecordV1['secretBindings']; legacyCloneSource?: ProfileLegacyCloneSourceV1 }>
  | Readonly<{ status: 'invalid'; reason: 'legacy-creation-unsupported' | 'invalid-definition'; id: string }>;

/** The private row owns selection encoding; absence in an effective editor maps to explicit None. */
export function applyProfileSecretBindingSelectionV1(bindings: ProfileRecordV1['secretBindings'], envName: string,
  selection: Readonly<{ kind: 'none' }> | Readonly<{ kind: 'reference'; reference: string }>): ProfileRecordV1['secretBindings'] {
  return { ...bindings, [envName]: selection.kind === 'none' ? null : selection.reference };
}

/** A detached authoring draft is not a new Artifact or an acknowledged private row. */
export function createProfileDuplicateDraftV1(input: Readonly<{
  profile: AiLaunchProfile; newProfileId: string; name: string; now: number;
  placement?: LaunchProfilePlacementPreferenceV1; checkout?: LaunchProfileCheckoutPreferenceV1;
  sourceRow?: Readonly<{ record: ProfileRecordV1; revision: number }>;
  artifactsById?: ReadonlyMap<string, ArtifactSharingResourceV1>;
}>): ProfileDuplicateDraftResultV1 {
  const sourceRow = input.sourceRow;
  if (!isLaunchProfileV2(input.profile)) {
    if (!sourceRow || sourceRow.record.id !== input.profile.id
      || hasRetainedProfileAttachmentsV1(sourceRow.record)
      || (input.profile.profileRecordRevision !== undefined && input.profile.profileRecordRevision !== sourceRow.revision))
      return { status: 'invalid', reason: 'legacy-creation-unsupported', id: input.profile.id };
    const record = createLegacyProfileCloneRecordV1({ source: sourceRow.record, artifactsById: input.artifactsById,
      id: input.newProfileId, name: input.name, createdAt: input.now, updatedAt: input.now,
      placement: input.placement, checkout: input.checkout });
    if (!record || record.definition.kind !== 'legacy') return { status: 'invalid', reason: 'legacy-creation-unsupported', id: input.profile.id };
    const artifactId = sourceRow.record.definition.kind === 'artifact' ? sourceRow.record.definition.artifactId : undefined;
    const resource = artifactId ? input.artifactsById?.get(artifactId) : undefined;
    if (artifactId && !resource?.revision) return { status: 'invalid', reason: 'invalid-definition', id: input.profile.id };
    const effectiveBindings = readEffectiveProfileSecretBindingsV1(record, { artifactsById: new Map() });
    if (!effectiveBindings) return { status: 'invalid', reason: 'invalid-definition', id: input.profile.id };
    return { status: 'draft', profile: { ...record.definition.profile, enabled: record.enabled, ...record.convertedSetup,
      secretBindings: effectiveBindings },
      secretBindings: record.secretBindings, legacyCloneSource: { id: sourceRow.record.id, revision: sourceRow.revision,
        ...(artifactId && resource?.revision ? { artifactRevision: { artifactId, ...resource.revision } } : {}) } };
  }
  if ((input.profile.profileRecordRevision !== undefined && sourceRow?.revision !== input.profile.profileRecordRevision)
    || (sourceRow && (sourceRow.record.id !== input.profile.id
      || sourceRow.record.definition.kind === 'legacy'
      || (sourceRow.record.definition.kind === 'artifact' && sourceRow.record.definition.artifactId !== input.profile.artifactId)))) {
    return { status: 'invalid', reason: 'invalid-definition', id: input.profile.id };
  }
  const source = createStoredReadSchema(StoredLaunchProfileV2Schema).safeParse(input.profile);
  const newId = LaunchProfileIdV2Schema.safeParse(input.newProfileId);
  if (!source.success || !newId.success) return { status: 'invalid', reason: 'invalid-definition', id: input.newProfileId };
  const body = StoredLaunchProfileV2Schema.safeParse({ ...source.data,
    id: newId.data, createdAt: input.now, updatedAt: input.now,
    ...(input.placement !== undefined ? { placement: input.placement } : {}),
    ...(input.checkout !== undefined ? { checkout: input.checkout } : {}) });
  if (!body.success) return { status: 'invalid', reason: 'invalid-definition', id: input.newProfileId };
  const secretBindings: ProfileRecordV1['secretBindings'] = { ...input.profile.secretBindings };
  for (const [envName, binding] of Object.entries(sourceRow?.record.secretBindings ?? {})) {
    if (binding === null) secretBindings[envName] = null;
  }
  return { status: 'draft', profile: { ...body.data, name: input.name,
    ...(sourceRow ? { enabled: sourceRow.record.enabled } : {}),
    ...(input.profile.secretBindings !== undefined ? { secretBindings: { ...input.profile.secretBindings } } : {}),
  }, secretBindings };
}
export type ProfileOperationsPorts = Readonly<{
  readCatalog: () => ProfileCatalogSnapshotV1;
  writeRecord: (input: Readonly<{ record: ProfileRecordV1; expectedRevision: number | 'absent'; operation: Exclude<ProfileRowMutationV1['operation'], 'remove' | 'import'>; expectedArtifactRevision?: ArtifactRevisionV1; savedSecretRevisions?: ProfileRowMutationV1['savedSecretRevisions']; legacyCloneSource?: ProfileLegacyCloneSourceV1 }>) => Promise<ProfileOperationResult>;
  deleteRecord: (input: Readonly<{ id: string; expectedRevision: number; previousDefinition: ProfileRecordV1['definition'] }>) => Promise<ProfileOperationResult>;
  deleteArtifactProfile?: (artifactId: string, expectedRevision: ArtifactRevisionV1) =>
    Promise<Readonly<{ ok: true }> | Readonly<{ ok: false; errorCode: string }>>;
  clearRememberedProfile?: (input: Readonly<{ id: string }>) => Promise<void>;
  builtinNames?: readonly string[];
  agentIds?: readonly string[];
  readVisibleProfiles?: () => readonly AiLaunchProfile[] | Readonly<{ status: 'unavailable'; reason: string }>;
  readEnabledPreferences?: () => Readonly<Record<string, boolean>>;
  setBuiltinEnabled?: (input: ProfileBuiltinEnabledInputV1) => Promise<ProfileBuiltinEnabledResultV1 | ProfileOperationResult>;
  artifactsById?: () => ReadonlyMap<string, ArtifactSharingResourceV1>;
  writeArtifactProfile?: (input: Readonly<{ profile: AiLaunchProfile; record: ProfileRecordV1; expectedArtifactRevision: ArtifactRevisionV1 }>) =>
    Promise<Readonly<{ status: 'updated'; artifactRevision: ArtifactRevisionV1 }> | Readonly<{ status: 'conflict' }>
      | Exclude<ProfileOperationResult, { status: 'updated' | 'conflict' }>>;
}>;

function locationForProfile(profile: AiLaunchProfile, row: ProfileCatalogRecordV1 | undefined, artifactsById: ReadonlyMap<string, ArtifactSharingResourceV1>) {
  if (profile.artifactId) {
    const resource = artifactsById.get(profile.artifactId);
    if (!resource?.revision) return { status: 'unavailable' as const, reason: 'profile_artifact_revision_unavailable' };
    return { status: 'located' as const, location: { kind: 'artifact' as const, artifactId: resource.artifactId,
      headerVersion: resource.revision.headerVersion, bodyVersion: resource.revision.bodyVersion }, artifactAccess: resource.access };
  }
  if (row) return { status: 'located' as const, location: { kind: 'account_row' as const, revision: row.revision } };
  if (isBuiltInAiLaunchProfileV1(profile)) return { status: 'located' as const, location: { kind: 'builtin' as const } };
  return { status: 'unavailable' as const, reason: 'profile_definition_unavailable' };
}

function presentProfile(profile: AiLaunchProfile, row: ProfileCatalogRecordV1 | undefined, artifactsById: ReadonlyMap<string, ArtifactSharingResourceV1>) {
  const located = locationForProfile(profile, row, artifactsById);
  if (located.status !== 'located') return located;
  if (located.location.kind === 'artifact') {
    if (!located.artifactAccess) return { status: 'unavailable' as const, reason: 'profile_artifact_access_unavailable' };
    const location = { ...located.location, access: located.artifactAccess };
    return row ? { status: 'present' as const, profile, location, ...row }
      : { status: 'present' as const, profile, location };
  }
  if (located.location.kind === 'account_row') {
    if (!row) return { status: 'unavailable' as const, reason: 'profile_definition_unavailable' };
    return { status: 'present' as const, profile, location: located.location, ...row };
  }
  return { status: 'present' as const, profile, location: located.location };
}

/** Open the Profile already admitted by the addressed-row or inventory reader. */
export function readAdmittedProfileRecordV1(row: ProfileCatalogRecordV1, artifactsById: ReadonlyMap<string, ArtifactSharingResourceV1>) {
  const { id } = row.record;
  const opened = readAiLaunchProfileRecords([row.record], {
    artifactsById, recordRevisionsById: new Map([[id, row.revision]]),
  });
  if (opened.diagnostics.length > 0) return { status: 'unavailable' as const, reason: 'profile_definition_unavailable' };
  const entry = opened.entries.find(candidate => candidate.kind !== 'opaque');
  return entry ? presentProfile(entry.profile, row, artifactsById)
    : { status: 'invalid' as const, reason: 'profile-not-found' as const, id };
}

type ProfileSaveInputV1 = Readonly<{ profile: AiLaunchProfileSaveV1; secretBindings?: ProfileRecordV1['secretBindings']; expectedRevision?: number | 'absent'; expectedArtifactRevision?: ArtifactRevisionV1; savedSecretRevisions?: ProfileRowMutationV1['savedSecretRevisions']; legacyCloneSource?: ProfileLegacyCloneSourceV1 }>;

/** A withheld value carries the existing variable through an edit by name. */
export function resolveProfileEnvironmentForSaveV1(id: string, variables: readonly ProfileActionEnvironmentVariableV1[],
  previous: readonly EnvironmentVariable[] = []) {
  const resolved: EnvironmentVariable[] = [];
  let previousByName: Map<string, EnvironmentVariable> | undefined;
  for (const { name, value, ...visibility } of variables) {
    if (typeof value === 'string') {
      resolved.push({ name, value, ...visibility });
      continue;
    }
    previousByName ??= new Map(previous.map(variable => [variable.name, variable]));
    const stored = previousByName.get(name);
    if (!stored || !isProfileSecretEnvironmentValuePresent(stored.value)) {
      return { status: 'invalid' as const, reason: 'withheld-value-missing' as const, id,
        message: `There is no saved value for ${name}. Enter a value or remove the variable.` };
    }
    resolved.push(stored);
  }
  return { status: 'resolved' as const, variables: resolved };
}

function parseProfileSaveDefinition(input: ProfileSaveInputV1, existingInlineUpdate: boolean,
  previous: ProfileRecordV1['definition'] | undefined, previousArtifactPreset?: LaunchProfileV2) {
  const { profile } = input;
  const inline = isLaunchProfileV2(profile);
  const existingVariables = previous?.kind === 'inline' ? previous.profile.extraEnvironmentVariables
    : previous?.kind === 'legacy' ? previous.profile.environmentVariables : undefined;
  const environment = resolveProfileEnvironmentForSaveV1(profile.id,
    inline ? profile.extraEnvironmentVariables : profile.environmentVariables, existingVariables);
  if (environment.status === 'invalid') return environment;
  const artifactBody = profile.artifactId !== undefined;
  const previousPreset = previous?.kind === 'inline' ? previous.profile : previousArtifactPreset;
  const inlineSchema = existingInlineUpdate || artifactBody ? StoredLaunchProfileV2Schema : LaunchProfileV2Schema;
  const name = profile.name.trim();
  const source = inline
    ? createStoredReadSchema(inlineSchema).safeParse(replaceStoredObject(inlineSchema.shape, previousPreset, {
        ...profile, name: existingInlineUpdate || artifactBody ? profile.name : name,
        extraEnvironmentVariables: environment.variables,
      }, ['settings']))
    : createStoredReadSchema(AIBackendProfileSchema).safeParse({ ...profile, name: artifactBody ? profile.name : name,
        environmentVariables: environment.variables });
  if (!source.success) return { status: 'invalid' as const, reason: 'invalid-definition' as const, id: profile.id };
  const definition = inline
    ? { kind: 'inline' as const, profile: inlineSchema.parse(source.data) }
    : { kind: 'legacy' as const, profile: AIBackendProfileSchema.parse(source.data) };
  return { status: 'ready' as const, source: source.data, definition };
}

function buildSavedProfileRecord(input: ProfileSaveInputV1, definition: ProfileRecordV1['definition'], existing?: ProfileRecordV1) {
  return ProfileRecordV1Schema.parse({ v: 1, id: input.profile.id, definition,
    enabled: existing?.enabled ?? input.profile.enabled ?? true,
    promptStack: existing?.promptStack ?? [],
    skillSeeds: existing?.skillSeeds ?? [],
    ...(existing?.convertedSetup ? { convertedSetup: existing.convertedSetup } : {}),
    secretBindings: input.secretBindings ?? existing?.secretBindings ?? (definition.kind === 'artifact' ? {} : input.profile.secretBindings ?? {}) });
}

function writeSavedProfileRecord(input: ProfileSaveInputV1, record: ProfileRecordV1,
  write: ProfileOperationsPorts['writeRecord'], existing?: ProfileCatalogRecordV1): Promise<ProfileOperationResult> {
  if (existing && hasChangedReadonlyProfileDefinitionV1(existing.record, record)) {
    return Promise.resolve({ status: 'invalid', reason: 'read-only', id: record.id });
  }
  return write({ record, expectedRevision: existing?.revision ?? 'absent', operation: existing ? 'update' : 'create',
    ...(input.savedSecretRevisions ? { savedSecretRevisions: input.savedSecretRevisions } : {}) });
}

/** An existing private definition can keep its admitted name without enumerating other names. */
export async function saveExistingUnrenamedProfileV1(input: ProfileSaveInputV1, existing: ProfileCatalogRecordV1,
  write: ProfileOperationsPorts['writeRecord']): Promise<ProfileSaveResultV1 | null> {
  const { id, definition } = existing.record;
  if (input.profile.id !== id || definition.kind === 'artifact' || input.profile.artifactId !== undefined
    || input.legacyCloneSource || input.profile.name !== definition.profile.name) return null;
  const expected = input.expectedRevision ?? input.profile.profileRecordRevision;
  if (expected !== undefined && expected !== existing.revision) return { status: 'conflict', id, revision: existing.revision };
  if (!isLaunchProfileV2(input.profile) && definition.kind !== 'legacy') return { status: 'invalid', id, reason: 'legacy-creation-unsupported' };
  const parsed = parseProfileSaveDefinition(input, typeof expected === 'number', definition);
  if (parsed.status !== 'ready') return parsed;
  return writeSavedProfileRecord(input, buildSavedProfileRecord(input, parsed.definition, existing.record), write, existing);
}

/** UI and automation mutate the same opened entity inventory; persistence stays transport-owned. */
export function readBuiltInSessionPresetOperationV1(id: string) {
  const profile = readBuiltInSessionPreset(id);
  return profile ? { status: 'present' as const, profile, location: { kind: 'builtin' as const } } : undefined;
}

export function createProfileOperations(ports: ProfileOperationsPorts) {
  type InvalidResult = Extract<ProfileOperationResult, { status: 'invalid' }>;
  const invalid = (reason: InvalidResult['reason'], id?: string): InvalidResult =>
    ({ status: 'invalid', reason, ...(id ? { id } : {}) });
  const rowInventory = () => {
    const catalog = ports.readCatalog();
    if (catalog.status !== 'ready') return { status: 'unavailable' as const,
      reason: catalog.status === 'unavailable' ? catalog.reason : `profile_catalog_${catalog.status}` };
    if (catalog.source !== 'destination') return { status: 'unavailable' as const, reason: 'profile_catalog_inactive' };
    const ids = new Set<string>();
    for (const { record } of catalog.records) {
      if (ids.has(record.id)) return invalid('duplicate-id', record.id);
      ids.add(record.id);
    }
    return { status: 'ready' as const, rows: catalog.records };
  };
  const inventory = () => {
    const rows = rowInventory();
    if (rows.status !== 'ready') return rows;
    const opened = readAiLaunchProfileRecords(rows.rows.map(entry => entry.record), {
      artifactsById: ports.artifactsById?.() ?? new Map(),
      recordRevisionsById: new Map(rows.rows.map(entry => [entry.record.id, entry.revision])),
      includeShared: true,
    });
    if (opened.diagnostics.length > 0) return { status: 'unavailable' as const, reason: 'profile_definition_unavailable' };
    return { status: 'ready' as const, rows: rows.rows,
      profiles: opened.entries.flatMap(entry => entry.kind === 'opaque' ? [] : [entry.profile]) };
  };
  const current = (id: string, expectedRevision?: number | 'absent') => {
    const opened = rowInventory();
    if (opened.status !== 'ready') return opened;
    const row = opened.rows.find(entry => entry.record.id === id);
    if (!row) return invalid('profile-not-found', id);
    if (expectedRevision !== undefined && expectedRevision !== row.revision) return { status: 'conflict' as const, id, revision: row.revision };
    return { status: 'ready' as const, row };
  };
  const update = async (input: Readonly<{ id: string; expectedRevision?: number | 'absent'; savedSecretRevisions?: ProfileRowMutationV1['savedSecretRevisions'] }>, change: (record: ProfileRecordV1) => ProfileRecordV1): Promise<ProfileOperationResult> => {
    const admitted = current(input.id, input.expectedRevision);
    if (admitted.status === 'invalid' && admitted.reason === 'profile-not-found' && input.expectedRevision === 'absent') {
      const builtin = getBuiltInBackendProfile(input.id);
      if (builtin) {
        const record = ProfileRecordV1Schema.parse(change({ v: 1, id: builtin.id,
          definition: { kind: 'legacy', profile: builtin }, enabled: readAiLaunchProfileEnabledV1(builtin, ports.readEnabledPreferences?.() ?? {}),
          promptStack: [], skillSeeds: [], secretBindings: {} }));
        return ports.writeRecord({ record, expectedRevision: 'absent', operation: 'attach-builtin',
          ...(input.savedSecretRevisions ? { savedSecretRevisions: input.savedSecretRevisions } : {}) });
      }
    }
    if (admitted.status === 'invalid' && admitted.reason === 'profile-not-found'
      && (input.expectedRevision === undefined || input.expectedRevision === 'absent')) {
      const opened = inventory();
      if (opened.status !== 'ready') return opened;
      const source = opened.profiles.find(profile => profile.id === input.id && profile.artifactId);
      if (!source?.artifactId) return admitted;
      if (opened.profiles.some(profile => profile.id !== source.id && profile.name.trim() === source.name.trim())) return invalid('duplicate-name', input.id);
      const record = ProfileRecordV1Schema.parse(change({ v: 1, id: input.id,
        definition: { kind: 'artifact', artifactId: source.artifactId }, enabled: true, promptStack: [], skillSeeds: [], secretBindings: {} }));
      return ports.writeRecord({ record, expectedRevision: 'absent', operation: 'create',
        ...(input.savedSecretRevisions ? { savedSecretRevisions: input.savedSecretRevisions } : {}) });
    }
    if (admitted.status !== 'ready') return admitted;
    return ports.writeRecord({ record: ProfileRecordV1Schema.parse(change(admitted.row.record)),
      expectedRevision: admitted.row.revision, operation: 'update',
      ...(input.savedSecretRevisions ? { savedSecretRevisions: input.savedSecretRevisions } : {}) });
  };
  const read = (input: Readonly<{ id: string }>, capturedInventory?: Extract<ReturnType<typeof inventory>, { status: 'ready' }>) => {
    const builtin = readBuiltInSessionPresetOperationV1(input.id);
    if (builtin) return builtin;
    const admitted = capturedInventory ?? rowInventory();
    if (admitted.status !== 'ready') return admitted;
    const row = admitted.rows.find(row => row.record.id === input.id);
    const artifactsById = ports.artifactsById?.() ?? new Map<string, ArtifactSharingResourceV1>();
    if (row && !capturedInventory) return readAdmittedProfileRecordV1(row, artifactsById);
    let profile: AiLaunchProfile | undefined;
    if (row && capturedInventory) {
      profile = capturedInventory.profiles.find(profile => profile.id === input.id);
    } else {
      const opened = capturedInventory ?? inventory();
      if (opened.status !== 'ready') return opened;
      // Authored and granted identities are decided by the current inventory.
      // Only a builtin can exist solely through remembered visibility evidence.
      profile = opened.profiles.find(profile => profile.id === input.id && profile.artifactId);
      if (!profile && getBuiltInBackendProfile(input.id)) {
        const visible = ports.readVisibleProfiles?.();
        if (!visible || 'status' in visible) return visible ?? {
          status: 'unavailable' as const, reason: 'profile_selection_evidence_unavailable' };
        profile = visible.find(profile => profile.id === input.id);
      }
    }
    if (!profile) return invalid('profile-not-found', input.id);
    return presentProfile(profile, row, artifactsById);
  };
  return {
    readMissingUpgradeRefusal: (id: string, rawSettings: Readonly<Record<string, unknown>> | undefined) =>
      readMissingProfileUpgradeRefusalV1(id, ports.readCatalog(), rawSettings),
    validateSelection: (input: Readonly<{ id: string | null }>) => {
      if (input.id === null || readBuiltInSessionPreset(input.id)) return { status: 'selected' as const, id: input.id };
      const opened = inventory();
      if (opened.status !== 'ready') return opened;
      const visible = ports.readVisibleProfiles?.() ?? opened.profiles;
      if ('status' in visible) return visible;
      const profile = visible.find(profile => profile.id === input.id);
      if (!profile) return invalid('profile-not-found', input.id);
      if (!readAiLaunchProfileEnabledV1(profile, ports.readEnabledPreferences?.() ?? {}))
        return { status: 'unavailable' as const, reason: 'profile_disabled' };
      return { status: 'selected' as const, id: input.id };
    },
    read: (input: Readonly<{ id: string }>) => read(input),
    search: (input: Readonly<{ query?: string }> = {}) => {
      const opened = inventory();
      if (opened.status !== 'ready') return opened;
      const query = (input.query ?? '').trim().toLocaleLowerCase();
      // The hosts' visible presets already hold the built-in ones.
      const visible = ports.readVisibleProfiles?.() ?? [...Object.values(BUILT_IN_SESSION_PRESETS), ...opened.profiles];
      if ('status' in visible) return visible;
      const matches = visible.filter(profile => `${profile.name}\n${profile.description ?? ''}`.toLocaleLowerCase().includes(query));
      const profiles = [];
      for (const profile of matches) {
        const item = mapAiLaunchProfileToListItemV1(profile, { agentIds: ports.agentIds ?? [] });
        const located = locationForProfile(profile, opened.rows.find(row => row.record.id === profile.id), ports.artifactsById?.() ?? new Map());
        if (located.status !== 'located') return located;
        profiles.push({ profile: item, location: located.location });
      }
      return { status: 'listed' as const, profiles, complete: true as const };
    },
    createArtifactReference: ({ artifactId, revision }: Readonly<{ artifactId: string; revision: ArtifactRevisionV1 }>) =>
      ports.writeRecord({
        record: buildProfileArtifactReferenceRecordV1(artifactId),
        expectedRevision: 'absent', operation: 'create', expectedArtifactRevision: revision,
      }),
    save: async (input: ProfileSaveInputV1): Promise<ProfileSaveResultV1> => {
      const opened = inventory();
      if (opened.status !== 'ready') return opened;
      const id = input.profile.id;
      const existing = opened.rows.find(entry => entry.record.id === id);
      if (readBuiltInSessionPreset(id) || !existing && (getBuiltInBackendProfile(id) || isHistoricalBuiltInAiLaunchProfileIdV1(id))) return invalid('duplicate-id', id);
      if (!existing && opened.profiles.some(profile => profile.id === id
        && (!input.profile.artifactId || profile.artifactId !== input.profile.artifactId))) return invalid('duplicate-id', id);
      const expected = input.expectedRevision ?? input.profile.profileRecordRevision;
      if (expected === 'absent' ? existing !== undefined : expected !== undefined && expected !== existing?.revision)
        return { status: 'conflict', id, revision: existing?.revision ?? -1 };
      if (input.profile.viewOnly && existing?.record.definition.kind === 'artifact') return invalid('read-only', id);
      const name = input.profile.name.trim();
      const existingDefinition = existing?.record.definition;
      const existingName = existingDefinition && existingDefinition.kind !== 'artifact' ? existingDefinition.profile.name.trim() : undefined;
      if ((ports.builtinNames?.includes(name) && existingName !== name)
        || opened.profiles.some(profile => profile.id !== id && profile.name.trim() === name)) return invalid('duplicate-name', id);
      const artifactIdForEdit = existingDefinition?.kind === 'artifact' ? existingDefinition.artifactId : input.profile.artifactId;
      const shared = artifactIdForEdit === undefined ? undefined
        : opened.profiles.find(profile => profile.id === id && profile.artifactId === artifactIdForEdit);
      const previousArtifactPreset = shared && isLaunchProfileV2(shared) ? shared : undefined;
      const parsed = parseProfileSaveDefinition(input, existing !== undefined && typeof expected === 'number', existingDefinition, previousArtifactPreset);
      if (parsed.status !== 'ready') return parsed;
      const { source } = parsed;
      // Whoever may edit a shared body saves it as its members do, without needing a private record of their own first.
      let addressed: Readonly<{ record: ProfileRecordV1; revision: number | 'absent' }> | undefined = existing;
      if (!existing && input.profile.artifactId) {
        if (!shared) return invalid('invalid-definition', id);
        const sharedBody = isLaunchProfileV2(shared)
          ? createStoredReadSchema(StoredLaunchProfileV2Schema).safeParse(shared)
          : createStoredReadSchema(AIBackendProfileSchema).safeParse(shared);
        if (!sharedBody.success) return invalid('invalid-definition', id);
        if (!sameStrictJsonValue(projectNativeJsonValueForTransport(sharedBody.data), projectNativeJsonValueForTransport(source))) {
          if (shared.viewOnly) return invalid('read-only', id);
          addressed = { revision: 'absent', record: buildSavedProfileRecord({ profile: input.profile },
            { kind: 'artifact', artifactId: input.profile.artifactId }) };
        }
      }
      if (!isLaunchProfileV2(input.profile) && existing?.record.definition.kind !== 'legacy' && !input.profile.artifactId && !input.legacyCloneSource) return invalid('legacy-creation-unsupported', id);
      if (addressed?.record.definition.kind === 'artifact') {
        if (opened.profiles.find(profile => profile.id === id)?.viewOnly) return invalid('read-only', id);
        const expectedArtifactRevision = input.expectedArtifactRevision ?? input.profile.revision;
        const { artifactId } = addressed.record.definition;
        const resource = ports.artifactsById?.().get(artifactId);
        if (!expectedArtifactRevision || !resource?.revision) return { status: 'unavailable', reason: 'profile_artifact_revision_unavailable' };
        if (expectedArtifactRevision.headerVersion !== resource.revision.headerVersion
          || expectedArtifactRevision.bodyVersion !== resource.revision.bodyVersion) return { status: 'conflict', id, revision: existing?.revision ?? -1 };
        const content = readLaunchProfileArtifactV1(resource);
        if (!content) return invalid('invalid-definition', id);
        // Editor timestamps are not authored body edits. Compare the admitted
        // body, never its lifted private/effective bindings or source evidence.
        const bodyChanged = !sameStrictJsonValue(projectNativeJsonValueForTransport(content.profile),
          projectNativeJsonValueForTransport({ ...source, updatedAt: content.profile.updatedAt }));
        if (bodyChanged && !LaunchProfileArtifactV1Schema.safeParse({ ...content, profile: source }).success)
          return invalid('invalid-definition', id);
        if (bodyChanged && !ports.writeArtifactProfile) return { status: 'unavailable', reason: 'profile_artifact_edit_unavailable' };
        let record = addressed.record;
        if (input.secretBindings !== undefined) {
          const proposedBindings = input.secretBindings;
          const unchanged = (bindings: Readonly<Record<string, string | null>>) =>
            Object.keys(bindings).length === Object.keys(proposedBindings).length
            && Object.entries(proposedBindings).every(([key, value]) => Object.hasOwn(bindings, key) && bindings[key] === value);
          const effective = opened.profiles.find(profile => profile.id === id)?.secretBindings;
          if (!unchanged(addressed.record.secretBindings) && (!effective || !unchanged(effective))) {
            // Save supplies the authoritative private map, not a sparse patch.
            // Preserve unrelated None masks without resurrecting omitted refs
            // for genuinely removed requirements.
            const noneMasks = Object.fromEntries(Object.entries(record.secretBindings).filter(([, binding]) => binding === null));
            const parsed = ProfileRecordV1Schema.safeParse({ ...record,
              secretBindings: { ...noneMasks, ...proposedBindings } });
            if (!parsed.success) return invalid('invalid-definition', id);
            record = parsed.data;
          }
        }
        let { revision } = addressed;
        if (record !== addressed.record) {
          const receipt = await ports.writeRecord({ record, expectedRevision: revision, operation: existing ? 'update' : 'create', expectedArtifactRevision,
            ...(input.savedSecretRevisions ? { savedSecretRevisions: input.savedSecretRevisions } : {}) });
          if (receipt.status !== 'updated') return receipt;
          revision = receipt.revision;
          if (!bodyChanged) return receipt;
        }
        const saved = ({ headerVersion, bodyVersion }: ArtifactRevisionV1): ProfileSaveResultV1 => ({ status: 'updated', id,
          ...(revision === 'absent' ? {} : { revision }), location: { kind: 'artifact', artifactId, headerVersion, bodyVersion } });
        if (!bodyChanged) return saved(resource.revision);
        // This is intentionally two acknowledgements, not an atomic body/row
        // transaction. A body failure retains the acknowledged private row and
        // returns failure; callers reload before reapplying their retained draft.
        const written = await ports.writeArtifactProfile!({ profile: source, record, expectedArtifactRevision });
        if (written.status === 'conflict') return { status: 'conflict', id, revision: revision === 'absent' ? -1 : revision };
        return written.status === 'updated' ? saved(written.artifactRevision) : written;
      }
      const artifactId = !existing ? input.profile.artifactId : undefined;
      if (artifactId && !opened.profiles.some(profile => profile.id === id && profile.artifactId === artifactId)) return invalid('invalid-definition', id);
      const definition = artifactId ? { kind: 'artifact' as const, artifactId } : parsed.definition;
      const record = buildSavedProfileRecord(input, definition, existing?.record);
      if (input.legacyCloneSource) {
        if (existing) return invalid('invalid-definition', id);
        const source = current(input.legacyCloneSource.id, input.legacyCloneSource.revision);
        if (source.status !== 'ready') return source;
        if (hasRetainedProfileAttachmentsV1(source.row.record)) return invalid('legacy-creation-unsupported', source.row.record.id);
        const resource = source.row.record.definition.kind === 'artifact'
          ? ports.artifactsById?.().get(source.row.record.definition.artifactId) : undefined;
        const capture = input.legacyCloneSource.artifactRevision;
        if (source.row.record.definition.kind === 'artifact' && (!resource?.revision || !capture
          || capture.artifactId !== resource.artifactId || capture.headerVersion !== resource.revision.headerVersion
          || capture.bodyVersion !== resource.revision.bodyVersion)) return { status: 'conflict', id, revision: source.row.revision };
        const clone = { ...record, ...(source.row.record.convertedSetup ? { convertedSetup: source.row.record.convertedSetup } : {}) };
        if (!isLegacyProfileSourcePreservingCloneV1({ source: source.row.record, record: clone, artifactsById: ports.artifactsById?.() }))
          return invalid('legacy-creation-unsupported', id);
        return ports.writeRecord({ record: clone, expectedRevision: 'absent', operation: 'clone-legacy', legacyCloneSource: input.legacyCloneSource,
          ...(input.savedSecretRevisions ? { savedSecretRevisions: input.savedSecretRevisions } : {}) });
      }
      return writeSavedProfileRecord(input, record, ports.writeRecord, existing);
    },
    duplicate: async (input: Readonly<{ id: string; expectedRevision: number | 'absent'; newProfileId: string; name: string; now: number;
      placement?: LaunchProfilePlacementPreferenceV1; checkout?: LaunchProfileCheckoutPreferenceV1 }>): Promise<ProfileOperationResult> => {
      const opened = inventory();
      if (opened.status !== 'ready') return opened;
      const source = read({ id: input.id }, opened);
      if (source.status !== 'present') return source;
      const sourceRow = 'record' in source ? { record: source.record, revision: source.revision } : undefined;
      if (input.expectedRevision !== (sourceRow?.revision ?? 'absent'))
        return { status: 'conflict', id: input.id, revision: sourceRow?.revision ?? -1 };
      if (readBuiltInSessionPreset(input.newProfileId) || getBuiltInBackendProfile(input.newProfileId) || isHistoricalBuiltInAiLaunchProfileIdV1(input.newProfileId)
        || opened.profiles.some(profile => profile.id === input.newProfileId)) return invalid('duplicate-id', input.newProfileId);
      const name = input.name.trim();
      if (ports.builtinNames?.includes(name) || opened.profiles.some(profile => profile.name.trim() === name)) return invalid('duplicate-name', input.newProfileId);
      const draft = createProfileDuplicateDraftV1({ profile: source.profile, sourceRow,
        artifactsById: ports.artifactsById?.(), newProfileId: input.newProfileId, name, now: input.now,
        placement: input.placement, checkout: input.checkout });
      if (draft.status !== 'draft') return draft;
      if (draft.legacyCloneSource) {
        if (!sourceRow) return invalid('legacy-creation-unsupported', input.id);
        const record = createLegacyProfileCloneRecordV1({ source: sourceRow.record, artifactsById: ports.artifactsById?.(),
          id: input.newProfileId, name, createdAt: input.now, updatedAt: input.now,
          placement: input.placement, checkout: input.checkout });
        if (!record) return invalid('legacy-creation-unsupported', input.id);
        return ports.writeRecord({ record, expectedRevision: 'absent', operation: 'clone-legacy', legacyCloneSource: draft.legacyCloneSource });
      }
      const profile = createStoredReadSchema(LaunchProfileV2Schema).parse(draft.profile);
      const record = ProfileRecordV1Schema.parse({ v: 1, id: input.newProfileId, enabled: sourceRow?.record.enabled ?? true,
        definition: { kind: 'inline', profile }, promptStack: [], skillSeeds: [], secretBindings: draft.secretBindings });
      return ports.writeRecord({ record, expectedRevision: 'absent', operation: 'create' });
    },
    setEnabled: async (input: Readonly<{ id: string; enabled: boolean; expectedRevision?: number | 'absent' }> | ProfileBuiltinEnabledInputV1): Promise<ProfileOperationResult | ProfileBuiltinEnabledResultV1> => {
      if ('subject' in input) {
        if (!isHistoricalBuiltInAiLaunchProfileIdV1(input.subject.id)) return invalid('invalid-definition', input.subject.id);
        const opened = rowInventory();
        if (opened.status !== 'ready') return opened;
        if (opened.rows.some(row => row.record.id === input.subject.id)) {
          return { status: 'unavailable', reason: 'builtin_preference_requires_absent_row' };
        }
        return ports.setBuiltinEnabled ? ports.setBuiltinEnabled(input) : { status: 'unavailable', reason: 'builtin_preference_unavailable' };
      }
      const admitted = current(input.id, input.expectedRevision);
      if (admitted.status === 'invalid' && admitted.reason === 'profile-not-found') {
        const opened = inventory();
        if (opened.status !== 'ready') return opened;
        const source = opened.profiles.find(profile => profile.id === input.id);
        if (!source && getBuiltInBackendProfile(input.id)) return { status: 'unavailable', reason: 'builtin_preference_revision_required' };
      } else if (admitted.status !== 'ready') return admitted;
      return update(input, record => ({ ...record, enabled: input.enabled }));
    },
    setSecretBindings: (input: Readonly<{ id: string; expectedRevision?: number | 'absent'; savedSecretRevisions?: ProfileRowMutationV1['savedSecretRevisions'] }>
      & (Readonly<{ secretBindings: ProfileRecordV1['secretBindings']; privateOverrides?: never }>
        | Readonly<{ privateOverrides: ProfileRecordV1['secretBindings']; secretBindings?: never }>)) =>
      update(input, record => ({ ...record, secretBindings: 'privateOverrides' in input
        ? { ...record.secretBindings, ...input.privateOverrides } : { ...input.secretBindings } })),
    selectSecret: async (input: Readonly<{ id: string; expectedRevision: number | 'absent' }> & (
      Readonly<{ envName: string; selection: ProfileSecretSelectionV1 }>
      | Readonly<{ selections: readonly Readonly<{ envName: string; selection: ProfileSecretSelectionV1 }>[] }>)) => {
      const selections = 'selections' in input ? input.selections : [input];
      const resourceRevisions = new Map<string, number>();
      for (const { selection } of selections) {
        if (selection.kind !== 'resource') continue;
        const previous = resourceRevisions.get(selection.resourceId);
        if (previous !== undefined && previous !== selection.expectedResourceRevision) return invalid('invalid_parameters', input.id);
        resourceRevisions.set(selection.resourceId, selection.expectedResourceRevision);
      }
      const savedSecretRevisions = [...resourceRevisions].map(([resourceId, expectedRevision]) => ({ resourceId, expectedRevision }));
      return update({ id: input.id, expectedRevision: input.expectedRevision, savedSecretRevisions }, record => {
        let secretBindings = record.secretBindings;
        for (const { envName, selection } of selections) secretBindings = applyProfileSecretBindingSelectionV1(secretBindings, envName,
          selection.kind === 'none' ? selection : { kind: 'reference', reference: formatSharedSavedSecretRefV1(selection.resourceId) });
        return { ...record, secretBindings };
      });
    },
    remove: async (input: ProfileRemovalInputV1): Promise<ProfileRemovalResult> => {
      const { id } = input;
      let receipt: Extract<ProfileRemovalResult, { status: 'updated' }>;
      if ('artifactId' in input) {
        const resource = ports.artifactsById?.().get(input.artifactId);
        if (resource?.owner?.kind !== 'team' || readLaunchProfileArtifactV1(resource)?.profile.id !== id)
          return invalid('profile-not-found', id);
        if (!ports.deleteArtifactProfile) return { status: 'unavailable', reason: 'profile_review_unavailable' };
        const result = await ports.deleteArtifactProfile(resource.artifactId, input.expectedArtifactRevision);
        if (!result.ok) return result.errorCode === 'version_mismatch'
          ? { status: 'conflict', id, revision: -1 }
          : { status: 'unavailable', reason: result.errorCode };
        receipt = { status: 'updated', id, location: { kind: 'artifact', artifactId: resource.artifactId } };
      } else {
        const admitted = current(id, input.expectedRevision);
        if (admitted.status !== 'ready') return admitted;
        const result = await ports.deleteRecord({ id, expectedRevision: admitted.row.revision, previousDefinition: admitted.row.record.definition });
        if (result.status !== 'updated') return result;
        receipt = result;
      }
      try {
        if (!ports.clearRememberedProfile) throw new Error('authoring_memory_cleanup_unavailable');
        await ports.clearRememberedProfile({ id: input.id });
        return receipt;
      } catch {
        return { ...receipt, authoringMemoryCleanup: { status: 'unavailable', reason: 'authoring_memory_cleanup_failed' } };
      }
    },
  };
}
export type ProfileOperations = ReturnType<typeof createProfileOperations>;
