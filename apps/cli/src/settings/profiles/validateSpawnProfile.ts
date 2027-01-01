import { isLaunchProfileV2, readMissingProfileUpgradeRefusalV1, type AiLaunchProfile } from '@happier-dev/protocol/profiles/read';
import type { ProfileCatalogSnapshotV1 } from '@happier-dev/protocol/profiles/profileCatalogV1';
import { ProfileCatalogUnavailableError, readProfileCollectionFromAccountSnapshot, readTerminalMigratedProfileIds,
  type AccountSettingsProfilesSnapshot } from './readProfilesFromAccountSettings';
import { readLaunchProfileRevisionV1, type LaunchProfileRevisionV1 } from '@happier-dev/protocol/profiles/launchProfileRevisionV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { LaunchProfileV2, AiLaunchProfileSourceV1, ArtifactSharingResourceV1, ProviderSettingsV1 } from '@happier-dev/protocol';
import { isLegacyProviderMigrationSourceProfileId, MigratedLegacyProfileError, resolveProfileForAgent } from './resolveProfileForAgent';
import { validateLaunchProfileV2ReservedEnvironment } from '@happier-dev/protocol/profiles/v2/schema';

export type SpawnProfileEnvironment =
  | Readonly<{ kind: 'legacy' }>
  | Readonly<{ kind: 'slim'; profile: Parameters<typeof validateLaunchProfileV2ReservedEnvironment>[0] }>;

type SpawnProfileValidationResult =
  | Readonly<{ ok: true; kind: 'none' | 'legacy' | 'slim' }>
  | Readonly<{ ok: false; reason: 'reserved_environment' | 'profile_changed' | 'profile_overlay_mismatch' | 'profile_resume_unavailable'; message: string }>;

const RETAINED_LEGACY_PROFILE_IDS = new Set(['azure-openai', 'gemini-api-key', 'gemini-vertex']);

export type CanonicalSpawnProfileResolution =
  | Readonly<{ ok: true; kind: 'none' }>
  | Readonly<{ ok: true; kind: 'legacy'; profile?: AiLaunchProfile }>
  | Readonly<{
      ok: true;
      kind: 'slim';
      profile: LaunchProfileV2 & AiLaunchProfileSourceV1;
    }>
  | Readonly<{ ok: false; reason: 'profile_changed' | 'profile_overlay_mismatch' | 'profile_resume_unavailable'; message: string }>;

export function isSpawnProfileRevisionCurrent(
  profile: Parameters<typeof readLaunchProfileRevisionV1>[0],
  expected: LaunchProfileRevisionV1 | undefined,
): boolean {
  return expected === undefined || sameStrictJsonValue(readLaunchProfileRevisionV1(profile), expected);
}

function rawProfileId(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const id = Reflect.get(value, 'id');
  return typeof id === 'string' ? id : null;
}

/**
 * Resolves one spawn profile from the canonical Account snapshot.
 *
 * Both daemon defaulting and the final provider overlay validation use this
 * owner so legacy migration exceptions and malformed/duplicate handling cannot
 * drift between the two admission stages.
 */
export function resolveCanonicalSpawnProfile(input: Readonly<{
  rawSettings: Readonly<Record<string, unknown>> | null | undefined;
  retainedSourceSettings?: Readonly<Record<string, unknown>> | null;
  profileId: string | null | undefined;
  artifactsById?: ReadonlyMap<string, ArtifactSharingResourceV1>;
  profileCatalog?: ProfileCatalogSnapshotV1;
  /** The same scoped, lifetime-admitted async read used to select the Profile. */
  profilesSnapshot?: AccountSettingsProfilesSnapshot;
  /** Provider facts from the same Account snapshot as an explicit foreground CLI selection. */
  explicitLegacyProviderSettings?: Pick<ProviderSettingsV1, 'migration'>;
  /** Present-but-undefined pins a predecessor or grant-only Profile, with no private membership row. */
  expectedProfileRecordRevision?: number;
  /** The version an approval showed; any other saved version is refused. */
  expectedRevision?: LaunchProfileRevisionV1;
}>): CanonicalSpawnProfileResolution {
  const profileId = input.profileId ?? '';
  if (!profileId) return { ok: true, kind: 'none' };
  if (!input.rawSettings && !input.profileCatalog) {
    return {
      ok: false,
      reason: 'profile_overlay_mismatch',
      message: 'Canonical account settings are unavailable for preset validation',
    };
  }

  const changedSinceSelection = (profile: Parameters<typeof readLaunchProfileRevisionV1>[0]): boolean =>
    (Object.hasOwn(input, 'expectedProfileRecordRevision') && profile.profileRecordRevision !== input.expectedProfileRecordRevision)
    || !isSpawnProfileRevisionCurrent(profile, input.expectedRevision);
  const refuseChanged = () => ({ ok: false, reason: 'profile_changed',
    message: `Preset '${profileId}' changed after selection` } as const);

  let collection;
  try {
    collection = readProfileCollectionFromAccountSnapshot(input.rawSettings, input.artifactsById, input.profileCatalog);
  } catch (error) {
    if (!(error instanceof ProfileCatalogUnavailableError)) throw error;
    return { ok: false, reason: 'profile_overlay_mismatch', message: error.message };
  }
  const rawProfiles = collection.raw;
  const rawMatches = (Array.isArray(rawProfiles) ? rawProfiles : [])
    .filter((entry) => rawProfileId(entry) === profileId);
  const parsedMatches = collection.entries.filter(
    (entry): entry is Extract<(typeof collection.entries)[number], { kind: 'legacy' | 'slim' }> =>
      entry.kind !== 'opaque' && entry.profile.id === profileId,
  );
  const matchingCount = rawMatches.length + parsedMatches.filter((entry) => rawProfileId(entry.raw) !== profileId).length;
  if (matchingCount === 0) {
    if (input.explicitLegacyProviderSettings && input.expectedProfileRecordRevision === undefined
      && isLegacyProviderMigrationSourceProfileId(profileId)) {
      try {
        const profile = resolveProfileForAgent({ query: profileId, customProfiles: [],
          terminalMigratedProfileIds: readTerminalMigratedProfileIds(input.explicitLegacyProviderSettings) });
        return changedSinceSelection(profile) ? refuseChanged() : { ok: true, kind: 'legacy', profile };
      } catch (error) {
        if (!(error instanceof MigratedLegacyProfileError)) throw error;
        return { ok: false, reason: 'profile_resume_unavailable', message: error.message };
      }
    }
    const destinationAuthority = input.profileCatalog?.status === 'ready' && input.profileCatalog.source === 'destination';
    if (destinationAuthority && input.expectedProfileRecordRevision === undefined && input.profilesSnapshot) {
      const visible = input.profilesSnapshot.visibleProfiles.filter(profile => profile.id === profileId);
      const profile = visible.length === 1 ? visible[0] : undefined;
      if (profile && !isLaunchProfileV2(profile) && profile.profileRecordRevision === undefined
        && profile.enabled !== false && input.profilesSnapshot.enabledByProfileId[profileId] !== false) {
        return changedSinceSelection(profile) ? refuseChanged() : { ok: true, kind: 'legacy', profile };
      }
    }
    if (!destinationAuthority && input.expectedProfileRecordRevision === undefined && RETAINED_LEGACY_PROFILE_IDS.has(profileId)) {
      // The approved version was a saved one that no longer exists; the built-in definition isn't what was shown.
      return input.expectedRevision?.record !== undefined || input.expectedRevision?.artifact ? refuseChanged() : { ok: true, kind: 'legacy' };
    }
    const completed = input.profilesSnapshot?.terminalMigratedProfileIds?.has(profileId) === true;
    return {
      ok: false,
      reason: 'profile_resume_unavailable',
      message: completed
        ? `Preset '${profileId}' was migrated; omit --profile and select its provider connection or Default Environment`
        : readMissingProfileUpgradeRefusalV1(profileId, input.profileCatalog, input.retainedSourceSettings)?.error
          ?? `Preset '${profileId}' is not present in canonical account settings`,
    };
  }
  if (matchingCount !== 1 || parsedMatches.length !== 1) {
    return {
      ok: false,
      reason: 'profile_overlay_mismatch',
      message: `Preset '${profileId}' is ambiguous or malformed`,
    };
  }
  const profile = parsedMatches[0]!.profile;
  if (changedSinceSelection(profile)) return refuseChanged();
  if (profile.enabled === false) return { ok: false, reason: 'profile_overlay_mismatch', message: `Preset '${profileId}' is disabled` };
  return isLaunchProfileV2(profile)
    ? { ok: true, kind: 'slim', profile }
    : { ok: true, kind: 'legacy', profile };
}

/**
 * Checks the selected Profile declaration against the Agent's reserved environment.
 * An admitted declaration carries the Profile format without reopening Settings.
 */
export function validateSpawnProfileEnvironment(input: Readonly<{
  reservedEnvironmentVariableNames: ReadonlySet<string>;
}> & (Pick<Parameters<typeof resolveCanonicalSpawnProfile>[0],
  'rawSettings' | 'profileId' | 'artifactsById' | 'profileCatalog' | 'profilesSnapshot'> | Readonly<{
    admittedEnvironment: SpawnProfileEnvironment;
  }>)): SpawnProfileValidationResult {
  const resolved = 'admittedEnvironment' in input
    ? { ok: true as const, ...input.admittedEnvironment }
    : resolveCanonicalSpawnProfile(input);
  if (!resolved.ok) return resolved;
  if (resolved.kind !== 'slim') return { ok: true, kind: resolved.kind };
  const { profile } = resolved;

  try {
    validateLaunchProfileV2ReservedEnvironment(profile, input.reservedEnvironmentVariableNames);
  } catch (error) {
    return {
      ok: false,
      reason: 'reserved_environment',
      message: error instanceof Error ? error.message : 'Preset contains an agent-owned environment key',
    };
  }
  return { ok: true, kind: 'slim' };
}
