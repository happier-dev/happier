import type { StoredCredentials } from '@/persistence';
import { isDeepStrictEqual } from 'node:util';
import { migrateLegacyAiLaunchProfilesV1, confirmLegacyAiLaunchProfileMigrationV1, createLegacyProfileMigrationSourceFingerprintV1 } from '@happier-dev/protocol/providers/migrations/legacyProfilesV1';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { AIBackendProfileSchema } from '@happier-dev/protocol/profiles/backendProfileSchema';
import { StoredLaunchProfileV2Schema } from '@happier-dev/protocol/profiles/v2/schema';
import { ProfileRecordV1Schema, sealProfileRecordContentV1, resolveEffectiveProfileSecretBindingsV1, type ProfileRowMutationV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { createCliProfileStore, ProfileAccountTransportError } from '@/settings/profiles/profileStore';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createProviderCatalogAdmissionError } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { createCliProviderConnectionsStore } from './catalogStore';
import { composeProviderSettingsV1, splitProviderSettingsV1, sealProviderConnectionsContentV1,
  listProviderConnectionsCatalogSavedSecretRefsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { ProviderDefaultModelSelectionsByAgentTargetKeyV1StoredSchema } from '@happier-dev/protocol/providers/selection/v1';
import type { ProviderSettingsV1 } from '@happier-dev/protocol/providers/settings/v1';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { captureSavedSecretReferencesForOperation } from '@/settings/secrets/savedSecretCatalogRead';
import {
  commitActiveAccountSettingsSnapshot,
  getActiveAccountSettingsSnapshot,
  sameAccountSettingsReadCustody,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { readAccountSettingsReadCustodyIdentity } from '@/settings/secrets/settingsSecretsKey';
import type { AccountSettings, ProviderAccountSettingsMigrationContextV1, ProviderSettingsMigrationSourceOutcomeV1, LegacyProfileReviewedMappingV1 } from '@happier-dev/protocol';

import {
  replaceAccountSettingsV2RawForOwnerCutover,
  type AccountSettingsUpdateV2Deps,
} from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import {
  readAuthoringMemoryLastUsedProfile,
  clearAuthoringMemoryLastUsedProfileIfEqual,
} from '@/settings/profiles/readAuthoringMemoryLastUsedProfile';

/** Nothing is written here, so an unreachable Home means Retry and never an uncertain outcome. */
export async function readActiveMigrationSource(credentials: StoredCredentials) {
  return await captureActiveMigrationSource(credentials).catch((error: unknown) => {
    if (error instanceof ProfileAccountTransportError && error.code === 'unreachable') {
      throw createProviderErrorV1('provider_catalog_unavailable', {
        failureCause: projectActionFailureCauseV1(error, 'profiles.catalog', { allowUnknownErrorCode: true }),
      });
    }
    throw error;
  });
}

async function captureActiveMigrationSource(credentials: StoredCredentials) {
  const store = createCliProfileStore({ credentials });
  const catalog = await store.readProfileCatalog();
  if (catalog.status !== 'ready') {
    const reason = catalog.status === 'unavailable' ? catalog.reason : catalog.status;
    const code = reason === 'unauthorized' || reason === 'forbidden' || reason === 'scope-retired'
      ? 'provider_authorization_changed'
      : reason === 'unreachable' || reason === 'unsupported' || reason === 'loading' || reason === 'failed'
        ? 'provider_catalog_unavailable' : 'provider_settings_invalid';
    throw createProviderErrorV1(code, {
      failureCause: { phase: 'profiles.catalog', errorClass: 'Error', errorCode: reason, httpStatus: null },
    });
  }
  const providerStore = createCliProviderConnectionsStore({ credentials });
  const providerCatalog = await providerStore.readCatalog();
  if (providerCatalog.status !== 'ready') throw createProviderCatalogAdmissionError(providerCatalog);
  const providerStorage = await providerStore.readStorageContext();
  const source = await store.readSourceSnapshot(providerStorage);
  store.assertCurrent();
  const providerSettings = composeProviderSettingsV1(providerCatalog.catalog,
    ProviderDefaultModelSelectionsByAgentTargetKeyV1StoredSchema.parse(source.raw.providerDefaultModelSelectionsByAgentTargetKeyV1 ?? {}));
  const ordinaryEnabledById = accountSettingsParse(source.raw).profileEnabledById;
  return { store, catalog, source, providerStore, providerCatalog, providerSettings,
    raw: {
    ...source.raw,
    profiles: catalog.records.map(({ record }) => record.definition.kind === 'artifact'
      ? { id: record.id, artifactId: record.definition.artifactId } : record.definition.profile),
    secretBindingsByProfileId: Object.fromEntries(catalog.records.map(({ record }) => [record.id, record.secretBindings])),
    profileEnabledById: { ...ordinaryEnabledById, ...Object.fromEntries(catalog.records.map(({ record }) => [record.id, record.enabled])) },
  }, recordContext: { profileRecordIds: catalog.records.map(({ record }) => record.id), records: catalog.records } };
}

type ActiveMigrationSource = NonNullable<Awaited<ReturnType<typeof readActiveMigrationSource>>>;

async function commitActiveMigrationSource(input: Readonly<{
  credentials: StoredCredentials; captured: ActiveMigrationSource;
  settings: Readonly<Record<string, unknown>>; deps?: AccountSettingsUpdateV2Deps;
  providerSettings: ProviderSettingsV1;
}>) {
  const { captured } = input;
  const profiles = Array.isArray(input.settings.profiles) ? input.settings.profiles : [];
  const byProfile = input.settings.secretBindingsByProfileId;
  const bindings = byProfile && typeof byProfile === 'object' && !Array.isArray(byProfile) ? byProfile : {};
  const mutations: ProfileRowMutationV1[] = [];
  for (const { record, revision } of captured.catalog.records) {
    if (record.definition.kind === 'artifact') continue;
    const matches = profiles.filter((profile) => profile && typeof profile === 'object' && Reflect.get(profile, 'id') === record.id);
    if (matches.length !== 1) throw new ProviderSettingsMigrationError('legacy_profile_source_changed');
    const slim = StoredLaunchProfileV2Schema.safeParse(matches[0]);
    const legacy = slim.success ? null : AIBackendProfileSchema.safeParse(matches[0]);
    if (!slim.success && !legacy?.success) throw new ProviderSettingsMigrationError('legacy_profile_source_changed');
    const nextRecord = ProfileRecordV1Schema.parse({ ...record,
      definition: slim.success ? { kind: 'inline', profile: slim.data } : { kind: 'legacy', profile: legacy?.success ? legacy.data : null },
      secretBindings: Object.hasOwn(bindings, record.id) ? Reflect.get(bindings, record.id) : {},
    });
    if (!isDeepStrictEqual(record, nextRecord)) mutations.push({ id: record.id, operation: 'update', expectedRevision: revision,
      content: sealProfileRecordContentV1({ mode: captured.source.mode, material: captured.source.material, writePolicy: captured.source.writePolicy, record: nextRecord }),
      // Artifact records are excluded above; this conversion only carries private bindings.
      referencedSavedSecretIds: [...new Set(Object.values(resolveEffectiveProfileSecretBindingsV1({}, nextRecord.secretBindings)))],
      artifactRevision: null });
  }
  // These roots existed only to feed the incumbent translator. They never
  // become a second persisted Profile catalog after the cutover.
  const nextSettings = { ...input.settings };
  for (const key of ['profiles', 'secretBindingsByProfileId', 'profileEnabledById'] as const) {
    if (Object.hasOwn(captured.source.raw, key)) nextSettings[key] = captured.source.raw[key];
    else delete nextSettings[key];
  }
  const { catalog: nextProviderCatalog, defaults } = splitProviderSettingsV1(input.providerSettings);
  // Compare the captured preference before serializing its implicit empty default.
  if (mutations.length === 0 && isDeepStrictEqual(nextSettings, captured.source.raw)
    && isDeepStrictEqual(defaults, captured.providerSettings.defaultsByAgentTargetKey)
    && isDeepStrictEqual(nextProviderCatalog, captured.providerCatalog.catalog)) {
    captured.store.assertCurrent();
    return { version: captured.source.version, settings: accountSettingsParse(nextSettings) };
  }
  nextSettings.providerDefaultModelSelectionsByAgentTargetKeyV1 = defaults;
  const providerReferences = listProviderConnectionsCatalogSavedSecretRefsV1(nextProviderCatalog).map(reference => reference.secretId);
  const allReferences = [...new Set([...providerReferences, ...mutations.flatMap(mutation => mutation.referencedSavedSecretIds)])];
  const secretCapture = await captureSavedSecretReferencesForOperation({ expectedScopeKey: resolveAccountSettingsScopeKey(input.credentials),
    references: allReferences });
  const revisionsFor = (references: readonly string[]) => {
    const ids = new Set(references.flatMap(reference => {
      const parsed = parseSavedSecretRefV1(reference);
      return parsed.kind === 'shared_resource' ? [parsed.resourceId] : [];
    }));
    return secretCapture.savedSecretRevisions.filter(resource => ids.has(resource.resourceId));
  };
  const providerMutation = { expectedRevision: captured.providerCatalog.revision,
    ...(captured.providerCatalog.revision === 'absent' ? { sourceSettingsVersion: captured.source.version } : {}),
    content: sealProviderConnectionsContentV1({ mode: captured.source.mode, material: captured.source.material, writePolicy: captured.source.writePolicy, catalog: nextProviderCatalog }),
    referencedSavedSecretIds: [...new Set(providerReferences)], savedSecretRevisions: revisionsFor(providerReferences) };
  const result = await replaceAccountSettingsV2RawForOwnerCutover({ credentials: input.credentials,
    expectedVersion: captured.source.version, envelopeKind: captured.source.envelopeKind, raw: nextSettings,
    deps: { ...input.deps, resolveAccountSettingsWriteAuthority: async () => captured.source,
      updateSettings: async ({ expectedVersion, content }) => {
        captured.store.assertCurrent();
        captured.providerStore.assertCurrent();
        let response;
        try { response = await captured.store.providerConversion({ operation: 'provider-conversion',
          expectedAccountMode: captured.source.mode, expectedSettingsVersion: expectedVersion,
          expectedProfileTransferRevision: captured.catalog.controlRevision,
          expectedReferenceGuardRevision: captured.catalog.referenceGuardRevision,
          profileCensus: [...captured.catalog.records.map(({ record, revision }) => ({ id: record.id, revision })),
            ...(captured.catalog.tombstones ?? [])],
          mutations: mutations.map(mutation => ({ ...mutation, savedSecretRevisions: revisionsFor(mutation.referencedSavedSecretIds) })),
          providerMutation, nextSettings: content }); }
        catch (error) {
          if (error instanceof ProfileAccountTransportError
            && error.code !== 'outcome_unknown' && error.code !== 'unreachable') throw error;
          throw new ProviderSettingsMigrationError('migration_outcome_unknown', { cause: error });
        }
        if (response.status === 'updated') {
          const acknowledged = new Map(response.rows.map((row) => [row.id, row]));
          if (response.providerRevision !== (captured.providerCatalog.revision === 'absent' ? 0 : captured.providerCatalog.revision + 1)
            || acknowledged.size !== response.rows.length || mutations.some((mutation) => {
            const row = acknowledged.get(mutation.id);
            return !row || row.revision !== Number(mutation.expectedRevision) + 1 || !isDeepStrictEqual(row.content, mutation.content);
          })) throw new ProviderSettingsMigrationError('migration_outcome_unknown');
          return { success: true, version: response.settingsVersion };
        }
        if (response.status === 'conflict' || response.status === 'settings-conflict' || response.status === 'reference-conflict'
          || response.status === 'provider-conflict') {
          throw new ProviderSettingsMigrationError('legacy_profile_source_changed');
        }
        throw new ProviderSettingsMigrationError('profile_catalog_unavailable');
      } },
  });
  if (!result.success) throw new ProviderSettingsMigrationError('legacy_profile_source_changed');
  const settings = accountSettingsParse(nextSettings);
  try {
    captured.store.assertCurrent();
    const scopeKey = resolveAccountSettingsScopeKey(input.credentials);
    const previous = getActiveAccountSettingsSnapshot();
    const custody = readAccountSettingsReadCustodyIdentity(input.credentials);
    if (previous?.scopeKey === scopeKey && sameAccountSettingsReadCustody(previous, custody)) {
      commitActiveAccountSettingsSnapshot({
        ...previous,
        source: 'network',
        settings,
        rawSettings: nextSettings,
        settingsVersion: result.version,
        loadedAtMs: Date.now(),
      }, captured.source.envelopeKind === 'encrypted');
    }
  } catch {
    // Committed server transactions stay authoritative even if local Account scope retired during settlement.
  }
  return { version: result.version, settings };
}

export async function previewLegacyProfileMigration(params: Readonly<{
  credentials: StoredCredentials;
  sourceProfileId: string;
  reviewedMapping: LegacyProfileReviewedMappingV1;
  deps?: AccountSettingsUpdateV2Deps;
}>): Promise<Readonly<{ version: number; sourceFingerprint: string }>> {
  const authoringMemory = { lastUsedProfile: await readAuthoringMemoryLastUsedProfile(params.credentials) };
  const captured = await readActiveMigrationSource(params.credentials);
  return { version: captured.source.version, sourceFingerprint: createLegacyProfileMigrationSourceFingerprintV1({
    rawSettings: captured.raw, authoringMemory, sourceProfileId: params.sourceProfileId,
    reviewedMapping: params.reviewedMapping, recordContext: captured.recordContext,
  }) };
}

export class ProviderSettingsMigrationError extends Error {
  readonly reason: Exclude<
    ReturnType<typeof migrateLegacyAiLaunchProfilesV1>,
    { ok: true }
  >['reason'] | 'legacy_profile_source_changed' | 'migration_conflict_changed' | 'migration_conflict_resolution_invalid'
    | 'profile_catalog_unavailable' | 'migration_outcome_unknown' | 'migration_authorization_changed';

  constructor(reason: ProviderSettingsMigrationError['reason'], options?: ErrorOptions) {
    super(`Provider settings migration refused: ${reason}`, options);
    this.name = 'ProviderSettingsMigrationError';
    this.reason = reason;
  }
}

export async function confirmLegacyProfileMigration(params: Readonly<{
  credentials: StoredCredentials;
  sourceProfileId: string;
  expectedSourceFingerprint: string;
  reviewedMapping: LegacyProfileReviewedMappingV1;
  migratedAt: number;
  deps?: AccountSettingsUpdateV2Deps;
}>): Promise<Readonly<{ version: number; settings: AccountSettings }>> {
  const authoringMemory = { lastUsedProfile: await readAuthoringMemoryLastUsedProfile(params.credentials) };
  const captured = await readActiveMigrationSource(params.credentials);
  const migrated = confirmLegacyAiLaunchProfileMigrationV1({ ...params, rawSettings: captured.raw,
    providerSettings: captured.providerSettings, authoringMemory, recordContext: captured.recordContext });
  if (!migrated.ok) throw new ProviderSettingsMigrationError(migrated.reason);
  const result = await commitActiveMigrationSource({ ...params, captured, settings: migrated.settings, providerSettings: migrated.providerSettings });
  if (migrated.lastUsedProfileClear) await clearAuthoringMemoryLastUsedProfileIfEqual(params.credentials, migrated.lastUsedProfileClear.base);
  return result;
}

/**
 * One semantic migration: the callback is evaluated once against the latest
 * fetched version and exactly one CAS is submitted. A conflict is a terminal
 * outcome, never a hidden re-run of the migration against the winner.
 */
export async function migrateProviderSettings(params: Readonly<{
  credentials: StoredCredentials;
  acquireRegistryLease: () => Promise<Readonly<{
    registry: unknown;
    release: () => Promise<void>;
  }>>;
  deriveContext: (
    latestRawSettings: Readonly<Record<string, unknown>>,
    acceptedRegistry: unknown,
    providerSettings: ProviderSettingsV1,
    authoringMemory: Readonly<{ lastUsedProfile: string | null }>,
  ) => ProviderAccountSettingsMigrationContextV1 | Promise<ProviderAccountSettingsMigrationContextV1>;
  deps?: AccountSettingsUpdateV2Deps;
}>): Promise<Readonly<{
  version: number;
  settings?: AccountSettings;
  outcomes: readonly ProviderSettingsMigrationSourceOutcomeV1[];
}>> {
  const lease = await params.acquireRegistryLease();
  try {
    const authoringMemory = { lastUsedProfile: await readAuthoringMemoryLastUsedProfile(params.credentials) };
    const captured = await readActiveMigrationSource(params.credentials);
    const context = await params.deriveContext(captured.raw, lease.registry, captured.providerSettings, authoringMemory);
    const migrated = migrateLegacyAiLaunchProfilesV1(captured.raw, captured.providerSettings, context, authoringMemory, captured.recordContext);
    if (!migrated.ok) throw new ProviderSettingsMigrationError(migrated.reason);
    const result = await commitActiveMigrationSource({ ...params, captured, settings: migrated.settings, providerSettings: migrated.providerSettings });
    if (migrated.lastUsedProfileClear) await clearAuthoringMemoryLastUsedProfileIfEqual(params.credentials, migrated.lastUsedProfileClear.base);
    return { ...result, outcomes: migrated.outcomes };
  } finally {
    await lease.release();
  }
}
