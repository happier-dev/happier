import { AGENT_IDS, type AgentId } from '@happier-dev/agents';
import { readBackendTargetKeyV2, type BackendTargetRefV2Input } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isLaunchProfileV2, readAiLaunchProfileCollection, readLegacyProviderBuiltInProfilesV1, readMissingProfileUpgradeRefusalV1 } from '@happier-dev/protocol/profiles/read';
import { isProfileCompatibleWithAgent, isProfileCompatibleWithBackendTarget } from '@happier-dev/protocol/profiles/profileCompatibility';
import { PROVIDER_MIGRATION_SOURCE_PROFILE_IDS } from '@happier-dev/protocol/profiles/builtInBackendProfiles';
import { resolveBackendProfile } from '@happier-dev/protocol/profiles/resolveBackendProfile';
import type { AIBackendProfile, LaunchProfileV2 } from '@happier-dev/protocol';
import type { CliAiLaunchProfile } from './readProfilesFromAccountSettings';

const REMOVED_LEGACY_PROFILE_ALIASES = new Map<string, string>([
  ['anthropic', 'anthropic'],
  ['anthropic (default)', 'anthropic'],
  ['codex', 'codex'],
  ['codex (default)', 'codex'],
  ['gemini', 'gemini'],
  ['gemini (default)', 'gemini'],
]);

/** The person's own command named a preset it can't start; every command prints this text as it is. */
class ProfileArgumentError extends Error {
  readonly code = 'invalid_arguments' as const;
}

class UnknownProfileArgumentError extends ProfileArgumentError {}

export class RemovedLegacyProfileError extends ProfileArgumentError {
  readonly profileId: string;

  constructor(profileId: string) {
    super(`Profile "${profileId}" now uses Default Environment. Re-run the command and omit --profile.`);
    this.name = 'RemovedLegacyProfileError';
    this.profileId = profileId;
  }
}

export class MigratedLegacyProfileError extends ProfileArgumentError {
  readonly profileId: string;

  constructor(profileId: string) {
    super(`Profile "${profileId}" was migrated. Select its provider connection, or omit --profile for Default Environment.`);
    this.name = 'MigratedLegacyProfileError';
    this.profileId = profileId;
  }
}

export class ProviderProfileMigrationFactsUnavailableError extends Error {
  readonly code = 'provider_settings_invalid' as const;

  constructor(readonly profileId: string) {
    super(`Provider migration facts are unavailable for retained profile "${profileId}".`);
    this.name = 'ProviderProfileMigrationFactsUnavailableError';
  }
}

const PROVIDER_MIGRATION_SOURCE_IDS = new Set<string>(PROVIDER_MIGRATION_SOURCE_PROFILE_IDS);

export function isLegacyProviderMigrationSourceProfileId(profileId: string): boolean {
  return PROVIDER_MIGRATION_SOURCE_IDS.has(profileId);
}

function formatCandidatesList(candidates: ReadonlyArray<Readonly<{ id: string; name: string }>>): string {
  return candidates.map((c) => `${c.id} (${c.name})`).join(', ');
}

export function assertProfileCompatibleWithBackendTarget(profile: CliAiLaunchProfile, backendTarget: BackendTargetRefV2Input): void {
  if (!isProfileCompatibleWithBackendTarget(profile, backendTarget)) {
    throw new ProfileArgumentError(`Profile "${profile.name}" (${profile.id}) is not compatible with ${readBackendTargetKeyV2(backendTarget)}.`);
  }
}

export function resolveProfileForAgent(params: Readonly<{
  agentId?: AgentId;
  backendTarget?: BackendTargetRefV2Input;
  query: string;
  customProfiles: ReadonlyArray<CliAiLaunchProfile>;
  terminalMigratedProfileIds?: ReadonlySet<string>;
}>): CliAiLaunchProfile {
  const backendTarget = params.backendTarget ?? (params.agentId
    ? { kind: 'builtInAgent' as const, agentId: params.agentId } : null);
  const assertEnabled = (profile: CliAiLaunchProfile): void => {
    if (profile.enabled === false) {
      throw new ProfileArgumentError(`Profile "${profile.name}" (${profile.id}) is disabled.`);
    }
  };
  const assertSelectableSlim = (profile: LaunchProfileV2): LaunchProfileV2 => {
    assertEnabled(profile);
    if (backendTarget) assertProfileCompatibleWithBackendTarget(profile, backendTarget);
    return profile;
  };
  const slimProfiles = params.customProfiles.filter((profile): profile is LaunchProfileV2 => isLaunchProfileV2(profile));
  const exactSlim = slimProfiles.find((profile) => profile.id === params.query);
  const legacyProfiles = params.customProfiles.filter((profile): profile is AIBackendProfile => !isLaunchProfileV2(profile));
  const historical = readLegacyProviderBuiltInProfilesV1(PROVIDER_MIGRATION_SOURCE_IDS)
    .filter(({ id }) => !params.customProfiles.some((profile) => profile.id === id));
  const resolved = resolveBackendProfile({ query: params.query, customProfiles: [...legacyProfiles, ...historical] });
  // An exact id is the person's choice; a name is only looked up without one.
  const slimNameMatches = exactSlim || (resolved.ok && resolved.resolvedBy === 'id') ? [] : slimProfiles.filter((profile) => profile.name.toLocaleLowerCase() === params.query.toLocaleLowerCase());
  if (slimNameMatches.length > 1) {
    throw new ProfileArgumentError(`Ambiguous profile name "${params.query}". Matches: ${formatCandidatesList(slimNameMatches)}. Use --profile <id>.`);
  }
  const slim = exactSlim ?? slimNameMatches[0];
  const terminalSourceProfileId = slim?.id ?? params.query.trim();
  if (params.terminalMigratedProfileIds?.has(terminalSourceProfileId)) {
    if (!slim) throw new MigratedLegacyProfileError(params.query.trim());
    return assertSelectableSlim(slim);
  }
  const legacyNameMatches = resolved.ok
    ? resolved.resolvedBy === 'name' ? [resolved.profile] : []
    : resolved.reason === 'ambiguous_name' ? resolved.candidates : [];
  const nameMatches = [...slimNameMatches, ...legacyNameMatches];
  if (!exactSlim && nameMatches.length > 1) {
    throw new ProfileArgumentError(`Ambiguous profile name "${params.query}". Matches: ${formatCandidatesList(nameMatches)}. Use --profile <id>.`);
  }
  if (slim) return assertSelectableSlim(slim);

  if (!resolved.ok) {
    const removedLegacyProfileId = REMOVED_LEGACY_PROFILE_ALIASES.get(params.query.trim().toLocaleLowerCase());
    if (removedLegacyProfileId) throw new RemovedLegacyProfileError(removedLegacyProfileId);
    throw new UnknownProfileArgumentError(`Unknown profile "${params.query}". Run "happier profiles list" to see available profiles.`);
  }

  const profile = resolved.profile;
  assertEnabled(profile);
  if (isLegacyProviderMigrationSourceProfileId(profile.id) && params.terminalMigratedProfileIds === undefined) {
    throw new ProviderProfileMigrationFactsUnavailableError(profile.id);
  }
  if (params.terminalMigratedProfileIds?.has(profile.id)) {
    throw new MigratedLegacyProfileError(profile.id);
  }
  if (!backendTarget || isProfileCompatibleWithBackendTarget(profile, backendTarget)) {
    return profile;
  }

  const supportedAgentIds = AGENT_IDS.filter((agentId) => isProfileCompatibleWithAgent(profile, agentId));
  const supportedList = supportedAgentIds.length > 0 ? supportedAgentIds.join(', ') : '(none)';
  throw new ProfileArgumentError(`Profile "${profile.name}" (${profile.id}) is not compatible with ${readBackendTargetKeyV2(backendTarget)}. Supported agents: ${supportedList}.`);
}

/** Resolves one Account Profile through the canonical catalog and migration-facts owners. */
export async function resolveAccountProfileForSessionStart(params: Readonly<{
  query: string;
  credentials: import('@/persistence').StoredCredentials;
  accountSettingsContext: import('@/settings/accountSettings/bootstrapAccountSettingsContext').AccountSettingsContext;
  backendTarget?: BackendTargetRefV2Input;
}>): Promise<Readonly<{ profile: CliAiLaunchProfile; accountSettingsContext: import('@/settings/accountSettings/bootstrapAccountSettingsContext').AccountSettingsContext }>> {
  const { readAccountLaunchProfiles, ProfileCatalogUnavailableError } = await import('./readProfilesFromAccountSettings');
  const { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
  const { resolveAccountSettingsScopeKey } = await import('@/settings/accountSettings/accountSettingsScopeKey');
  const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
  const scopeKey = resolveAccountSettingsScopeKey(params.credentials);
  const readCapturedSettings = () => {
    const active = getActiveAccountSettingsSnapshot();
    if (active?.scopeKey !== scopeKey || getActiveAccountSettingsSnapshotLifetimeToken() !== lifetimeToken) {
      throw new ProfileCatalogUnavailableError('unavailable');
    }
    return active;
  };
  const resolve = (snapshot: Awaited<ReturnType<typeof readAccountLaunchProfiles>>) => {
    const active = readCapturedSettings();
    const query = params.query.trim();
    const rejectIfPendingUpgrade = (id: string) => {
      const upgrade = readMissingProfileUpgradeRefusalV1(id, snapshot.profileCatalog, active.rawSettings);
      if (upgrade) throw createActionExecuteFailureError(upgrade);
    };
    let profile: CliAiLaunchProfile;
    try {
      profile = resolveProfileForAgent({
        query: params.query, backendTarget: params.backendTarget,
        customProfiles: snapshot.visibleProfiles, terminalMigratedProfileIds: snapshot.terminalMigratedProfileIds,
      });
    } catch (error) {
      if (!(error instanceof UnknownProfileArgumentError)) throw error;
      rejectIfPendingUpgrade(query);
      const retained = resolveBackendProfile({
        query: params.query,
        customProfiles: readAiLaunchProfileCollection(active.rawSettings?.profiles).entries
          .flatMap((entry) => entry.kind === 'legacy' ? [entry.profile] : []),
      });
      if (retained.ok && retained.resolvedBy === 'name') rejectIfPendingUpgrade(retained.profile.id);
      throw error;
    }
    // A retained exact id takes precedence over a name match such as the built-in Work Preset.
    if (profile.id !== query) rejectIfPendingUpgrade(query);
    return { profile, accountSettingsContext: { ...params.accountSettingsContext, ...active, whenRefreshed: null } };
  };
  try {
    return resolve(await readAccountLaunchProfiles(params.accountSettingsContext.settings, params.credentials));
  } catch (error) {
    if (!(error instanceof ProviderProfileMigrationFactsUnavailableError)) throw error;
    const { prepareProviderConnectionsCatalogForCli } = await import('@/providers/settings/hydrate');
    const catalog = await prepareProviderConnectionsCatalogForCli({ expectedScopeKey: resolveAccountSettingsScopeKey(params.credentials) });
    if (catalog.status !== 'ready') throw error;
    return resolve(await readAccountLaunchProfiles(getActiveAccountSettingsSnapshot()?.settings, params.credentials));
  }
}
