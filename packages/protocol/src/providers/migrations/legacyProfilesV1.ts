import { getProfileDefaultBackendTarget } from '../../profiles/profileCompatibility.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { buildBackendTargetKeyV2, readBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { AIBackendProfileSchema, type AIBackendProfile } from '../../profiles/backendProfileSchema.js';
import { LEGACY_AI_LAUNCH_RESERVED_ENV_NAMES_V1, SESSION_PRESET_BODY_VERSION, StoredLaunchProfileV2Schema, type LaunchProfileV2 } from '../../profiles/v2/schema.js';
import { SessionModelSelectionV1Schema, type SessionModelSelectionV1 } from '../selection/v1.js';
import { createProviderFingerprintV1 } from '../fingerprints.js';
import { ProviderConnectionV1Schema } from '../connections/v1.js';
import { ProviderAgentTargetKeySchema, ProviderLocalIdSchema, ProviderModelIdSchema } from '../ids.js';
import { isCanonicalProviderSavedSecretIdV1, type ProviderSettingsV1 } from '../settings/v1.js';
import { canonicalizeProviderContributionKeyV1 } from '../contributionIdentityV1.js';
import type { ProviderContributionV1 } from '../contributions/v1.js';
import type { ProfileCatalogRecordV1 } from '../../profiles/profileCatalogV1.js';
import { resolveVisibleBuiltInAiLaunchProfilesV1 } from '../../profiles/visibilityV1.js';
import { projectHistoricalCodingPromptBehaviorProfileOverrideV1 } from '../../prompts/codingPromptBehaviorV1.js';
import {
  migrateProviderAccountSettingsV1,
  reconcileProviderMigrationSourcesV1,
  type ProviderAccountSettingsMigrationCandidateV1,
  type ProviderAccountSettingsMigrationContextV1,
  type ProviderAccountSettingsMigrationResultV1,
} from './accountSettingsV1.js';

type RecordValue = Record<string, unknown>;

function isRecord(value: unknown): value is RecordValue {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isLegacyAiLaunchReferencedModelV1({ name, value }: Readonly<{ name: string; value: string }>): boolean {
  return /(?:^|_)MODEL(?:_|$)/u.test(name) && value.includes('${');
}

export function isLegacyAiLaunchEndpointLikeEnvironmentNameV1(name: string): boolean {
  return /(?:^|_)(?:BASE_URL|ENDPOINT|API_URL)$/u.test(name);
}

/** Credential facts come from the accepted contribution descriptors, never the reserved routing-name set. */
export function listLegacyAiLaunchProfileCredentialEnvironmentVariableNamesV1(
  profile: Pick<AIBackendProfile, 'environmentVariables' | 'envVarRequirements'>,
  contributions: readonly Pick<ProviderContributionV1, 'legacyProfileMigrations'>[],
): readonly string[] {
  const names = new Set(profile.environmentVariables.filter((entry) => entry.isSecret === true).map((entry) => entry.name));
  for (const requirement of profile.envVarRequirements) if (requirement.kind === 'secret') names.add(requirement.name);
  for (const contribution of contributions) {
    for (const descriptor of contribution.legacyProfileMigrations ?? []) {
      const credential = descriptor.credentialBinding;
      if (!credential) continue;
      names.add(credential.legacyEnvVarName);
      for (const environment of descriptor.migratedEnvironmentVariables) {
        if (environment.value === '${' + credential.legacyEnvVarName + '}') names.add(environment.name);
      }
    }
  }
  return [...names];
}

/** A bare `${NAME}` names a variable resolved elsewhere (0.2's daemon environment); it carries no secret text. */
const BARE_ENVIRONMENT_REFERENCE_RE = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/u;

/**
 * Inline material is any non-empty credential value other than a bare reference. A bare
 * reference is either bound to a SavedSecret or an unbound requirement for launch to
 * resolve; neither is secret text, so neither blocks a Profile's transfer.
 */
export function listLegacyAiLaunchProfileUnpromotedCredentialEnvironmentVariableNamesV1(
  profile: Pick<AIBackendProfile, 'environmentVariables' | 'envVarRequirements'>,
  contributions: readonly Pick<ProviderContributionV1, 'legacyProfileMigrations'>[],
): readonly string[] {
  const credentialNames = new Set(listLegacyAiLaunchProfileCredentialEnvironmentVariableNamesV1(profile, contributions));
  return profile.environmentVariables.filter((entry) => credentialNames.has(entry.name)
    && entry.value.length > 0 && !BARE_ENVIRONMENT_REFERENCE_RE.test(entry.value)).map((entry) => entry.name);
}

/** Public environment rows do not need Machine-only Provider descriptors. */
export function requiresLegacyAiLaunchProfileProviderSourcePreparationV1(
  profile: Pick<AIBackendProfile, 'environmentVariables' | 'envVarRequirements'>,
): boolean {
  return profile.environmentVariables.some((entry) => LEGACY_AI_LAUNCH_RESERVED_ENV_NAMES_V1.has(entry.name))
    || profile.envVarRequirements.some((entry) => LEGACY_AI_LAUNCH_RESERVED_ENV_NAMES_V1.has(entry.name))
    || listLegacyAiLaunchProfileUnpromotedCredentialEnvironmentVariableNamesV1(profile, []).length > 0;
}

function candidateContributionKey(candidate: ProviderAccountSettingsMigrationCandidateV1): string | null {
  return candidate.kind === 'connection'
    && candidate.connection.source.kind === 'contribution'
    && candidate.connection.role === 'default'
    ? canonicalizeProviderContributionKeyV1(candidate.connection.source.contributionKey)
    : null;
}

function hasConflictingConnectionCandidates(candidates: readonly ProviderAccountSettingsMigrationCandidateV1[]): boolean {
  const byContribution = new Map<string, Extract<ProviderAccountSettingsMigrationCandidateV1, { kind: 'connection' }>[]>();
  for (const candidate of candidates) {
    const contributionKey = candidateContributionKey(candidate);
    if (contributionKey === null || candidate.kind !== 'connection') continue;
    const group = byContribution.get(contributionKey) ?? [];
    group.push(candidate);
    byContribution.set(contributionKey, group);
  }
  for (const group of byContribution.values()) {
    const slotValues = new Map<string, string>();
    const modelValues = new Map<string, string>();
    for (const candidate of group) {
      for (const [slot, secretId] of Object.entries(candidate.secretBindings?.account ?? {})) {
        const prior = slotValues.get(slot);
        if (prior !== undefined && prior !== secretId) return true;
        slotValues.set(slot, secretId);
      }
      for (const model of candidate.manualModels ?? []) {
        const value = JSON.stringify({ id: model.id, name: model.name ?? null });
        const prior = modelValues.get(model.id);
        if (prior !== undefined && prior !== value) return true;
        modelValues.set(model.id, value);
      }
    }
  }
  return false;
}

function toSelection(
  candidate: Extract<ProviderAccountSettingsMigrationCandidateV1, { kind: 'connection' }>,
  connectionId: string,
  updatedAt: number,
): SessionModelSelectionV1 | null {
  if (!candidate.selectedModel) return null;
  return SessionModelSelectionV1Schema.parse({
    v: 1,
    ref: {
      agentTargetKey: candidate.selectedModel.agentTargetKey,
      providerConnectionId: connectionId,
      modelId: candidate.selectedModel.modelId,
    },
    updatedAt,
  });
}

function hasSameAgentTargetIdentity(left: string, right: string): boolean {
  const key = readBackendTargetKeyV2(left);
  return key !== null && key === readBackendTargetKeyV2(right);
}

function repairSelectionForKnownMigration(
  value: unknown,
  canonical: SessionModelSelectionV1,
): SessionModelSelectionV1 | null {
  const parsed = SessionModelSelectionV1Schema.safeParse(value);
  if (!parsed.success
    || parsed.data.ref.providerConnectionId !== canonical.ref.providerConnectionId
    || parsed.data.ref.modelId !== canonical.ref.modelId
    || !hasSameAgentTargetIdentity(parsed.data.ref.agentTargetKey, canonical.ref.agentTargetKey)) {
    return null;
  }
  return SessionModelSelectionV1Schema.parse({
    ...parsed.data,
    ref: { ...parsed.data.ref, agentTargetKey: canonical.ref.agentTargetKey },
  });
}

type LegacySourceDispositionV1 = 'migrate_legacy_state' | 'repair_provider_outputs_only';

function readCompletedConnectionOutcome(
  settings: ProviderSettingsV1,
  sourceProfileId: string,
) {
  for (const outcome of settings.migration?.completedSources ?? []) {
    if (outcome.sourceProfileId === sourceProfileId && outcome.kind === 'connection') return outcome;
  }
  return null;
}

function legacySourceDisposition(
  settings: ProviderSettingsV1,
  candidate: ProviderAccountSettingsMigrationCandidateV1,
): LegacySourceDispositionV1 {
  if (candidate.kind !== 'connection' || !candidate.selectedModel) return 'migrate_legacy_state';
  const completed = readCompletedConnectionOutcome(settings, candidate.sourceProfileId);
  if (completed?.connectionId !== candidate.connection.id
    || !completed.modelSelection
    || completed.modelSelection.modelId !== candidate.selectedModel.modelId
    || !hasSameAgentTargetIdentity(
      completed.modelSelection.agentTargetKey,
      candidate.selectedModel.agentTargetKey,
    )) {
    return 'migrate_legacy_state';
  }
  return 'repair_provider_outputs_only';
}

export function slimLegacyProfile(
  profile: AIBackendProfile,
  preferredModelSelection: SessionModelSelectionV1 | null,
  movedEnvironmentVariableNames: readonly string[],
  preserveIdentity = false,
): LaunchProfileV2 | AIBackendProfile | null {
  const removed = new Set(movedEnvironmentVariableNames);
  const extraEnvironmentVariables = profile.environmentVariables.filter(
    (entry) => !removed.has(entry.name),
  );
  const envVarRequirements = profile.envVarRequirements.filter(
    (entry) => !removed.has(entry.name),
  );
  const codingPromptBehaviorOverrides = projectHistoricalCodingPromptBehaviorProfileOverrideV1(profile.codingPromptBehaviorV1);
  if (profile.authMode === 'machineLogin' || profile.requiresMachineLoginTargetKey !== undefined || profile.requiresMachineLogin !== undefined
    || profile.compatibilityByTargetKey['agent:custom-acp'] !== undefined
    || profile.compatibilityByTargetKey['agent:customAcp'] !== undefined
    || profile.compatibility.customAcp !== undefined || profile.compatibility['custom-acp'] !== undefined) {
    return profile;
  }
  const preferredTarget = getProfileDefaultBackendTarget(profile);
  // A retained row can still depend on a value that the Provider would take out of the launch environment.
  if (extraEnvironmentVariables.some(({ value }) => Array.from(value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?=[:}])/gu))
    .some(([, name]) => removed.has(name!)))) return profile;
  const hasPreferences = preferredTarget !== null || extraEnvironmentVariables.length > 0
    || envVarRequirements.length > 0
    || Object.keys(profile.defaultPermissionModeByTargetKey).length > 0
    || Object.keys(profile.defaultPersistenceModeByTargetKey).length > 0
    || Object.keys(profile.compatibilityByTargetKey).length > 0
    || codingPromptBehaviorOverrides !== undefined
    || profile.placement !== undefined || profile.checkout !== undefined
    || Boolean(profile.description);
  if (!hasPreferences && !preserveIdentity) return null;
  const projected = StoredLaunchProfileV2Schema.safeParse({
    v: SESSION_PRESET_BODY_VERSION,
    id: profile.id,
    name: profile.name,
    ...(profile.description ? { description: profile.description } : {}),
    extraEnvironmentVariables,
    envVarRequirements,
    defaultPermissionModeByTargetKey: profile.defaultPermissionModeByTargetKey,
    defaultPersistenceModeByTargetKey: profile.defaultPersistenceModeByTargetKey,
    compatibilityByTargetKey: profile.compatibilityByTargetKey,
    ...(preferredTarget ? { preferredAgentTargetKey: buildBackendTargetKeyV2(preferredTarget) } : {}),
    ...(profile.placement === undefined ? {} : { placement: profile.placement }),
    ...(profile.checkout === undefined ? {} : { checkout: profile.checkout }),
    ...(codingPromptBehaviorOverrides ? { codingPromptBehaviorOverrides } : {}),
    ...(preferredModelSelection ? { preferredModelSelection } : {}),
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  });
  return projected.success ? projected.data : profile;
}

export type LegacyProfileAuthoringMemoryV1 = Readonly<{ lastUsedProfile: string | null }>;
export type LegacyProfileAuthoringMemoryClearV1 = Readonly<{ base: string; proposed: null }>;
/** Private records keep their identity and attachments even when routing was their only preference. */
export type LegacyProfileRecordMigrationContextV1 = Readonly<{
  profileRecordIds: readonly string[];
  records?: readonly ProfileCatalogRecordV1[];
}>;
export type LegacyAiLaunchProfilesMigrationResultV1 =
  | (Extract<ProviderAccountSettingsMigrationResultV1, { ok: true }> & Readonly<{
      settings: Record<string, unknown>;
      lastUsedProfileClear?: LegacyProfileAuthoringMemoryClearV1;
    }>)
  | (Extract<ProviderAccountSettingsMigrationResultV1, { ok: false }> & Readonly<{ settings: unknown }>);

function withAuthoringMemoryClear(
  result: Extract<LegacyAiLaunchProfilesMigrationResultV1, { ok: true }>,
  authoringMemory: LegacyProfileAuthoringMemoryV1,
): LegacyAiLaunchProfilesMigrationResultV1 {
  const sourceId = authoringMemory.lastUsedProfile;
  if (sourceId === null || (Array.isArray(result.settings.profiles)
    && result.settings.profiles.some((profile) => isRecord(profile) && profile.id === sourceId))) return result;
  const outcome = result.outcomes.find((entry) => entry.sourceProfileId === sourceId)
    ?? result.providerSettings.migration?.completedSources.find((entry) => entry.sourceProfileId === sourceId);
  if (!outcome || outcome.kind === 'skipped_disabled') return result;
  return { ...result, lastUsedProfileClear: { base: sourceId, proposed: null } };
}

export function migrateLegacyAiLaunchProfilesV1(
  raw: unknown,
  providerSettings: ProviderSettingsV1,
  context: ProviderAccountSettingsMigrationContextV1,
  authoringMemory: LegacyProfileAuthoringMemoryV1,
  recordContext?: LegacyProfileRecordMigrationContextV1,
): LegacyAiLaunchProfilesMigrationResultV1 {
  const profileRecordIds = new Set(recordContext?.profileRecordIds ?? []);
  if (!isRecord(raw)) return { ok: false, changed: false, settings: raw, providerSettings, reason: 'account_settings_invalid' };
  const rawProfiles = Array.isArray(raw.profiles) ? raw.profiles : [];
  const projections = new Map<string, LaunchProfileV2 | null>();
  const candidates = context.candidates.filter((candidate) => {
    if (candidate.kind !== 'connection' || legacySourceDisposition(providerSettings, candidate) === 'repair_provider_outputs_only') return true;
    const source = rawProfiles.find(entry => isRecord(entry) && entry.id === candidate.sourceProfileId);
    if (source === undefined || createStoredReadSchema(StoredLaunchProfileV2Schema).safeParse(source).success) return true;
    const legacy = AIBackendProfileSchema.safeParse(source);
    if (!legacy.success) return false;
    const projected = slimLegacyProfile(legacy.data, toSelection(candidate, candidate.connection.id, context.migratedAt),
      candidate.removedEnvironmentVariableNames ?? [],
      profileRecordIds.has(candidate.sourceProfileId) || (candidate.connection.source.kind === 'custom' && Boolean(candidate.selectedModel)));
    if (projected && !('v' in projected)) return false;
    projections.set(candidate.sourceProfileId, projected);
    return true;
  });
  if (hasConflictingConnectionCandidates(candidates)) {
    return { ok: false, changed: false, settings: raw, providerSettings, reason: 'migration_conflict' };
  }
  const migrated = migrateProviderAccountSettingsV1(providerSettings, { ...context, candidates });
  if (!migrated.ok) return { ...migrated, settings: raw };

  const outcomeBySource = new Map(migrated.outcomes.map((outcome) => [outcome.sourceProfileId, outcome]));
  const candidateBySource = new Map(candidates.map((candidate) => [candidate.sourceProfileId, candidate]));
  const dispositionBySource = new Map(candidates.map((candidate) => [
    candidate.sourceProfileId,
    legacySourceDisposition(providerSettings, candidate),
  ] as const));
  const selectionsBySource = new Map<string, SessionModelSelectionV1>();
  for (const outcome of migrated.outcomes) {
    const candidate = candidateBySource.get(outcome.sourceProfileId);
    if (candidate?.kind !== 'connection' || outcome.kind !== 'connection') continue;
    const selection = toSelection(candidate, outcome.connectionId, context.migratedAt);
    if (selection) selectionsBySource.set(outcome.sourceProfileId, selection);
  }

  const retainedProfiles: unknown[] = [];
  const retainedProfileIds = new Set<string>();
  for (const entry of rawProfiles) {
    const id = isRecord(entry) && typeof entry.id === 'string' ? entry.id : null;
    const outcome = id ? outcomeBySource.get(id) : undefined;
    const disposition = id ? dispositionBySource.get(id) : undefined;
    if (!id || !outcome || !disposition || outcome.kind === 'skipped_disabled') {
      retainedProfiles.push(entry);
      if (id) retainedProfileIds.add(id);
      continue;
    }
    const parsedSlim = createStoredReadSchema(StoredLaunchProfileV2Schema).safeParse(entry);
    if (parsedSlim.success) {
      const canonical = selectionsBySource.get(id) ?? null;
      const repairedSelection = canonical
        ? repairSelectionForKnownMigration(parsedSlim.data.preferredModelSelection, canonical)
        : null;
      retainedProfiles.push(repairedSelection
        ? StoredLaunchProfileV2Schema.parse({
            ...parsedSlim.data,
            preferredAgentTargetKey: undefined,
            preferredModelSelection: repairedSelection,
          })
        : parsedSlim.data);
      retainedProfileIds.add(id);
      continue;
    }
    if (disposition === 'repair_provider_outputs_only') {
      retainedProfiles.push(entry);
      retainedProfileIds.add(id);
      continue;
    }
    const parsedLegacy = AIBackendProfileSchema.safeParse(entry);
    if (!parsedLegacy.success) {
      retainedProfiles.push(entry);
      retainedProfileIds.add(id);
      continue;
    }
    if (outcome.kind === 'connection') {
      const slim = projections.get(id);
      if (slim) {
        const preferredModelSelection = selectionsBySource.get(id);
        retainedProfiles.push(preferredModelSelection ? { ...slim, preferredModelSelection } : slim);
        retainedProfileIds.add(id);
      }
    } else if (profileRecordIds.has(id)) {
      // Machine-login prerequisites have no V2 equivalent. Retain the genuine
      // compatibility definition at the same record rather than dropping it.
      retainedProfiles.push(parsedLegacy.data);
      retainedProfileIds.add(id);
    }
  }
  for (const outcome of migrated.outcomes) {
    if (outcome.kind !== 'connection' || retainedProfileIds.has(outcome.sourceProfileId)) continue;
    if (dispositionBySource.get(outcome.sourceProfileId) !== 'migrate_legacy_state') continue;
    const candidate = candidateBySource.get(outcome.sourceProfileId);
    if (candidate?.kind !== 'connection' || !candidate.retainedLaunchProfile) continue;
    const selection = selectionsBySource.get(outcome.sourceProfileId);
    const retained = StoredLaunchProfileV2Schema.parse({
      ...candidate.retainedLaunchProfile,
      ...(selection ? { preferredModelSelection: selection } : {}),
    });
    retainedProfiles.push(retained);
    retainedProfileIds.add(outcome.sourceProfileId);
  }

  const favoriteProfiles = Array.isArray(raw.favoriteProfiles)
    ? raw.favoriteProfiles.filter((id): id is string => typeof id === 'string')
    : [];
  const favoriteModelSelections = Array.isArray(raw.favoriteModelSelectionsV1)
    ? raw.favoriteModelSelectionsV1.map((entry) => {
        if (!isRecord(entry)) return entry;
        for (const canonical of selectionsBySource.values()) {
          const repaired = repairSelectionForKnownMigration(entry.selection, canonical);
          if (repaired) return { ...entry, selection: repaired };
        }
        return entry;
      })
    : [];
  for (const sourceId of favoriteProfiles) {
    if (dispositionBySource.get(sourceId) !== 'migrate_legacy_state') continue;
    const selection = selectionsBySource.get(sourceId);
    const favorite = selection ? { selection, addedAtMs: context.migratedAt } : null;
    if (favorite && !favoriteModelSelections.some((entry) =>
      isRecord(entry) && JSON.stringify(entry.selection) === JSON.stringify(selection))) {
      favoriteModelSelections.push(favorite);
    }
  }

  const nextBindings: Record<string, unknown> = Object.create(null);
  if (isRecord(raw.secretBindingsByProfileId)) {
    for (const [profileId, bindings] of Object.entries(raw.secretBindingsByProfileId)) {
      const outcome = outcomeBySource.get(profileId);
      if (!outcome
        || (profileRecordIds.has(profileId) && outcome.kind === 'default_environment')
        || dispositionBySource.get(profileId) !== 'migrate_legacy_state'
        || outcome.kind === 'skipped_disabled') {
        nextBindings[profileId] = bindings;
        continue;
      }
      const candidate = candidateBySource.get(profileId);
      if (outcome.kind !== 'connection' || candidate?.kind !== 'connection' || !retainedProfileIds.has(profileId) || !isRecord(bindings)) {
        continue;
      }
      const moved = new Set(candidate.movedSecretBindingEnvironmentVariableNames ?? []);
      const remaining: Record<string, unknown> = Object.create(null);
      for (const [environmentVariableName, savedSecretId] of Object.entries(bindings)) {
        if (!moved.has(environmentVariableName)) remaining[environmentVariableName] = savedSecretId;
      }
      if (Object.keys(remaining).length > 0) {
        nextBindings[profileId] = remaining;
      }
    }
  }
  const nextEnabled: Record<string, unknown> = Object.create(null);
  if (isRecord(raw.profileEnabledById)) {
    for (const [profileId, value] of Object.entries(raw.profileEnabledById)) {
      if (!outcomeBySource.has(profileId)
        || profileRecordIds.has(profileId)
        || dispositionBySource.get(profileId) !== 'migrate_legacy_state'
        || outcomeBySource.get(profileId)?.kind === 'skipped_disabled') {
        nextEnabled[profileId] = value;
      }
    }
  }

  const settings: RecordValue = {
    ...raw,
    ...(retainedProfiles.length > 0 || raw.profiles !== undefined ? { profiles: retainedProfiles } : {}),
    ...(raw.secretBindingsByProfileId !== undefined ? { secretBindingsByProfileId: nextBindings } : {}),
    ...(raw.profileEnabledById !== undefined ? { profileEnabledById: nextEnabled } : {}),
    ...(raw.favoriteProfiles !== undefined
      ? {
          favoriteProfiles: favoriteProfiles.filter((id) => {
            const outcome = outcomeBySource.get(id);
            return outcome === undefined
              || profileRecordIds.has(id)
              || dispositionBySource.get(id) !== 'migrate_legacy_state'
              || outcome.kind === 'skipped_disabled';
          }),
        }
      : {}),
    ...(favoriteModelSelections.length > 0 ? { favoriteModelSelectionsV1: favoriteModelSelections } : {}),
  };
  const retainedSources = retainedProfiles.flatMap(profile => {
    if (StoredLaunchProfileV2Schema.safeParse(profile).success) return [];
    const legacy = AIBackendProfileSchema.safeParse(profile);
    // An opaque retained source is not evidence that its migration input disappeared.
    if (!legacy.success) return isRecord(profile) && typeof profile.id === 'string' ? [profile.id] : [];
    return requiresLegacyAiLaunchProfileProviderSourcePreparationV1(legacy.data)
      || outcomeBySource.get(legacy.data.id)?.kind === 'skipped_disabled' ? [legacy.data.id] : [];
  });
  const remembered = authoringMemory.lastUsedProfile;
  const sourceBindings = Object.fromEntries(Object.entries(nextBindings).flatMap(([id, value]) => isRecord(value)
    ? [[id, Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))]] : []));
  const selectableBuiltins = resolveVisibleBuiltInAiLaunchProfilesV1({
    evidence: { lastUsedProfile: remembered,
      favoriteProfileIds: Array.isArray(settings.favoriteProfiles) ? settings.favoriteProfiles.filter((id): id is string => typeof id === 'string') : [],
      profileEnabledById: Object.fromEntries(Object.entries(nextEnabled).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean')),
      secretBindingsByProfileId: sourceBindings },
    migration: migrated.providerSettings.migration,
  });
  // A private converted row shadows its builtin; only an actually selectable routing source can recreate entities.
  for (const profile of selectableBuiltins) {
    if (!retainedProfileIds.has(profile.id)
      && requiresLegacyAiLaunchProfileProviderSourcePreparationV1(profile)) retainedSources.push(profile.id);
  }
  if (remembered !== null && !retainedProfileIds.has(remembered)
    && migrated.outcomes.some(outcome => outcome.sourceProfileId === remembered && outcome.kind === 'connection')) {
    // The still-open authoring-memory source can re-enter the incumbent builtin translator until its conditional clear succeeds.
    retainedSources.push(remembered);
  }
  // A retained genuine source, not the converted private identity, justifies recreation guards.
  const reconciled = reconcileProviderMigrationSourcesV1(migrated.providerSettings, retainedSources);
  return withAuthoringMemoryClear({ ...migrated, settings, providerSettings: reconciled,
    changed: JSON.stringify(settings) !== JSON.stringify(raw)
      || JSON.stringify(reconciled) !== JSON.stringify(providerSettings) }, authoringMemory);
}

export const LegacyProfileCredentialStyleV1Schema = lazyZodSchema(() => z.enum(['bearer', 'x-api-key', 'api-key']));
export type LegacyProfileCredentialStyleV1 = z.infer<typeof LegacyProfileCredentialStyleV1Schema>;

export const LegacyProfileReviewedMappingV1Schema = lazyZodSchema(() => z.strictObject({
  connection: ProviderConnectionV1Schema.check(z.refine((connection) => connection.source.kind === 'custom' && connection.role === 'named', 'Guided legacy migration creates a named custom connection')),
  credentialMoves: z.array(z.strictObject({
    legacyEnvVarName: z.string().check(z.regex(/^[A-Z_][A-Z0-9_]*$/u), z.maxLength(128)),
    credentialSlotId: ProviderLocalIdSchema,
    credentialStyle: LegacyProfileCredentialStyleV1Schema,
  })).check(z.maxLength(1)),
  routingEnvironmentVariableNames: z._default(z.array(z.string().check(z.regex(/^[A-Z_][A-Z0-9_]*$/u), z.maxLength(128))).check(z.maxLength(32)), []),
  manualModelIds: z.array(ProviderModelIdSchema),
  selectedModel: z.optional(z.strictObject({
    agentTargetKey: ProviderAgentTargetKeySchema,
    modelId: ProviderModelIdSchema,
  })),
}).check(z.superRefine((mapping, ctx) => {
  if (mapping.credentialMoves.length === 0) return;
  if (mapping.connection.source.kind !== 'custom') return;
  const credential = mapping.connection.source.template.credential;
  for (const [index, move] of mapping.credentialMoves.entries()) {
    if (!credential || move.credentialSlotId !== credential.slotId) {
      ctx.addIssue({ code: 'custom', path: ['credentialMoves', index, 'credentialSlotId'], message: 'Credential move must target the reviewed custom credential slot' });
      continue;
    }
    const expected = move.credentialStyle === 'bearer'
      ? { name: 'authorization', format: 'bearer' as const }
      : { name: move.credentialStyle, format: 'raw' as const };
    if (!credential.transports.some((transport) =>
      transport.destination.kind === 'httpHeader'
      && transport.destination.name === expected.name
      && transport.destination.format === expected.format)) {
      ctx.addIssue({ code: 'custom', path: ['credentialMoves', index, 'credentialStyle'], message: 'Credential style must match a reviewed custom credential transport' });
    }
    if (move.legacyEnvVarName === 'ANTHROPIC_API_KEY' && move.credentialStyle !== 'x-api-key') {
      ctx.addIssue({ code: 'custom', path: ['credentialMoves', index, 'credentialStyle'], message: 'ANTHROPIC_API_KEY requires x-api-key style' });
    }
    if (/(?:AUTH|OAUTH)_TOKEN$/u.test(move.legacyEnvVarName) && move.credentialStyle !== 'bearer') {
      ctx.addIssue({ code: 'custom', path: ['credentialMoves', index, 'credentialStyle'], message: 'Authentication token variables require bearer style' });
    }
  }
})));
export type LegacyProfileReviewedMappingV1 = z.infer<typeof LegacyProfileReviewedMappingV1Schema>;

function findRawProfile(rawSettings: Readonly<Record<string, unknown>>, sourceProfileId: string): unknown {
  const matches = (Array.isArray(rawSettings.profiles) ? rawSettings.profiles : []).filter((entry) =>
    isRecord(entry) && entry.id === sourceProfileId);
  if (matches.length !== 1) throw new LegacyProfileMigrationSourceNotFoundError(sourceProfileId);
  return matches[0];
}

export class LegacyProfileMigrationSourceNotFoundError extends Error {
  readonly sourceProfileId: string;

  constructor(sourceProfileId: string) {
    super('Legacy source profile must exist exactly once');
    this.name = 'LegacyProfileMigrationSourceNotFoundError';
    this.sourceProfileId = sourceProfileId;
  }
}

function readRawProfileBindings(
  rawSettings: Readonly<Record<string, unknown>>,
  sourceProfileId: string,
): Readonly<Record<string, unknown>> {
  const byProfile = rawSettings.secretBindingsByProfileId;
  if (!isRecord(byProfile)) return {};
  const bindings = byProfile[sourceProfileId];
  return isRecord(bindings) ? bindings : {};
}

export function createLegacyProfileMigrationSourceFingerprintV1(input: Readonly<{
  rawSettings: Readonly<Record<string, unknown>>;
  authoringMemory: LegacyProfileAuthoringMemoryV1;
  sourceProfileId: string;
  reviewedMapping: LegacyProfileReviewedMappingV1;
  recordContext?: LegacyProfileRecordMigrationContextV1;
}>): string {
  const mapping = LegacyProfileReviewedMappingV1Schema.parse(input.reviewedMapping);
  const rawProfile = findRawProfile(input.rawSettings, input.sourceProfileId);
  const rawBindings = readRawProfileBindings(input.rawSettings, input.sourceProfileId);
  const relevantBindingIds = mapping.credentialMoves.map((move) => ({
    envVarName: move.legacyEnvVarName,
    savedSecretId: typeof rawBindings[move.legacyEnvVarName] === 'string' ? rawBindings[move.legacyEnvVarName] : null,
  }));
  const enabled = isRecord(input.rawSettings.profileEnabledById)
    && Object.prototype.hasOwnProperty.call(input.rawSettings.profileEnabledById, input.sourceProfileId)
    ? input.rawSettings.profileEnabledById[input.sourceProfileId]
    : null;
  return createProviderFingerprintV1('legacy-profile-migration-source', {
    sourceProfileId: input.sourceProfileId,
    rawProfile,
    relevantBindingIds,
    evidence: {
      lastUsed: input.authoringMemory.lastUsedProfile === input.sourceProfileId,
      favorite: Array.isArray(input.rawSettings.favoriteProfiles) && input.rawSettings.favoriteProfiles.includes(input.sourceProfileId),
      enabled: typeof enabled === 'boolean' ? enabled : null,
    },
    reviewedMapping: mapping,
    ...(input.recordContext?.records ? { privateProfileSource:
      input.recordContext.records.find(({ record }) => record.id === input.sourceProfileId) ?? null } : {}),
  });
}

export function confirmLegacyAiLaunchProfileMigrationV1(input: Readonly<{
  rawSettings: Readonly<Record<string, unknown>>;
  providerSettings: ProviderSettingsV1;
  authoringMemory: LegacyProfileAuthoringMemoryV1;
  sourceProfileId: string;
  expectedSourceFingerprint: string;
  reviewedMapping: LegacyProfileReviewedMappingV1;
  migratedAt: number;
  recordContext?: LegacyProfileRecordMigrationContextV1;
}>): LegacyAiLaunchProfilesMigrationResultV1 | Readonly<{
  ok: false;
  changed: false;
  settings: unknown;
  reason: 'legacy_profile_source_changed';
}> {
  let fingerprint: string;
  let mapping: LegacyProfileReviewedMappingV1;
  let referencedModels: Set<string>;
  try {
    mapping = LegacyProfileReviewedMappingV1Schema.parse(input.reviewedMapping);
    fingerprint = createLegacyProfileMigrationSourceFingerprintV1(input);
    const source = AIBackendProfileSchema.parse(findRawProfile(input.rawSettings, input.sourceProfileId));
    referencedModels = new Set(source.environmentVariables.filter(isLegacyAiLaunchReferencedModelV1).map(({ name }) => name));
  } catch {
    return { ok: false, changed: false, settings: input.rawSettings, reason: 'legacy_profile_source_changed' };
  }
  if (fingerprint !== input.expectedSourceFingerprint) {
    return { ok: false, changed: false, settings: input.rawSettings, reason: 'legacy_profile_source_changed' };
  }
  const rawBindings = readRawProfileBindings(input.rawSettings, input.sourceProfileId);
  const accountBindings: Record<string, string> = {};
  for (const move of mapping.credentialMoves) {
    const savedSecretId = rawBindings[move.legacyEnvVarName];
    if (!isCanonicalProviderSavedSecretIdV1(savedSecretId)) {
      return { ok: false, changed: false, settings: input.rawSettings, reason: 'legacy_profile_source_changed' };
    }
    accountBindings[move.credentialSlotId] = savedSecretId;
  }
  // The chosen model is what routes the next launch through the named connection.
  if (!mapping.selectedModel) {
    return { ok: false, changed: false, settings: input.rawSettings, providerSettings: input.providerSettings, reason: 'migration_conflict' };
  }
  const migrated = migrateLegacyAiLaunchProfilesV1(input.rawSettings, input.providerSettings, {
    migratedAt: input.migratedAt,
    pendingCustomProfileIds: [],
    candidates: [{
      kind: 'connection',
      sourceProfileId: input.sourceProfileId,
      connection: mapping.connection,
      ...(Object.keys(accountBindings).length > 0 ? { secretBindings: { account: accountBindings } } : {}),
      manualModels: mapping.manualModelIds.map((id) => ({ id, addedAt: input.migratedAt })),
      selectedModel: mapping.selectedModel,
      removedEnvironmentVariableNames: [
        ...mapping.routingEnvironmentVariableNames.filter((name) => !referencedModels.has(name)),
        ...mapping.credentialMoves.map((move) => move.legacyEnvVarName),
      ],
      movedSecretBindingEnvironmentVariableNames: mapping.credentialMoves.map((move) => move.legacyEnvVarName),
    }],
  }, input.authoringMemory, input.recordContext);
  if (migrated.ok && !migrated.outcomes.some(({ sourceProfileId }) => sourceProfileId === input.sourceProfileId)) {
    return { ok: false, changed: false, settings: input.rawSettings, providerSettings: input.providerSettings, reason: 'migration_conflict' };
  }
  return migrated;
}
