import { randomUUID } from 'node:crypto';

import type { StoredCredentials } from '@/persistence';
import type { AccountSettings, LegacyProfileMigrationConflictResolutionV1, LegacyProfileReviewedMappingV1, ProviderContributionV1, ProviderSettingsV1 } from '@happier-dev/protocol';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { readAuthoringMemoryLastUsedProfile } from '@/settings/profiles/readAuthoringMemoryLastUsedProfile';
import {
  awaitWithinProviderOperation,
  createProviderOperationLifetime,
} from '@/providers/operationLifetime';

import { buildLegacyProfileMigrationContext } from './buildContext';
import { authorizeReviewedLegacyProfileMigrationContext, classifyLegacyProfileMigrationContextForMachine } from './authorizeContext';
import {
  confirmLegacyProfileMigration as confirmLegacyProfileMigrationOnce,
  migrateProviderSettings,
  previewLegacyProfileMigration as previewLegacyProfileMigrationOnce,
  ProviderSettingsMigrationError,
  readActiveMigrationSource,
} from '../settings/migration';

function allocateLegacyProfileMigrationConnectionIds(
  providersByContributionKey: ReadonlyMap<string, Readonly<{ definition: ProviderContributionV1 }>>,
): Readonly<Record<string, string>> {
  const allocated: Record<string, string> = Object.create(null);
  for (const { definition } of providersByContributionKey.values()) {
    for (const { sourceProfileId } of definition.legacyProfileMigrations ?? []) {
      allocated[sourceProfileId] ??= `pc_migration_${randomUUID()}`;
    }
  }
  return allocated;
}

export function confirmLegacyProfileMigration(input: Readonly<{
  credentials: StoredCredentials;
  sourceProfileId: string;
  expectedSourceFingerprint: string;
  reviewedMapping: LegacyProfileReviewedMappingV1;
  migratedAt: number;
}>): Promise<Readonly<{ version: number; settings: AccountSettings }>> {
  return confirmLegacyProfileMigrationOnce({
    ...input,
  });
}

export function previewLegacyProfileMigration(input: Readonly<{
  credentials: StoredCredentials;
  sourceProfileId: string;
  reviewedMapping: LegacyProfileReviewedMappingV1;
}>) {
  return previewLegacyProfileMigrationOnce({
    ...input,
  });
}

type MachineMigrationReview = Readonly<{
  credentials: StoredCredentials;
  machineId: string;
  migratedAt: number;
  signal?: AbortSignal;
}>;

async function withMachineMigrationReview<Result>(
  input: MachineMigrationReview,
  run: (review: Readonly<{
    registry: Awaited<ReturnType<typeof acquireAuthoritativePluginRuntimeRegistryLease>>['registry'];
    lifetime: ReturnType<typeof createProviderOperationLifetime>;
    authorizationInput: (
      rawSettings: Readonly<Record<string, unknown>>,
      providerSettings: ProviderSettingsV1,
      authoringMemory: Readonly<{ lastUsedProfile: string | null }>,
    ) => Parameters<typeof classifyLegacyProfileMigrationContextForMachine>[0];
  }>) => Promise<Result>,
): Promise<Result> {
  const lifetime = createProviderOperationLifetime({ signal: input.signal });
  const pendingLease = acquireAuthoritativePluginRuntimeRegistryLease();
  let lease: Awaited<typeof pendingLease>;
  try {
    lease = await awaitWithinProviderOperation(pendingLease, lifetime);
  } catch (error) {
    void pendingLease.then((lateLease) => lateLease.release(), () => {});
    throw error;
  }
  try {
    const providersByContributionKey = lease.registry.contributes.providersByContributionKey;
    const allocatedConnectionIdsBySourceProfileId = allocateLegacyProfileMigrationConnectionIds(providersByContributionKey);
    return await run({
      registry: lease.registry,
      lifetime,
      authorizationInput: (rawSettings, providerSettings, authoringMemory) => ({
        rawSettings,
        providerSettings,
        context: buildLegacyProfileMigrationContext({
          rawSettings, providerSettings, authoringMemory, providersByContributionKey,
          allocatedConnectionIdsBySourceProfileId, migratedAt: input.migratedAt, processEnv: process.env,
        }),
        providersByContributionKey,
        machineId: input.machineId,
        lifetime,
      }),
    });
  } finally {
    await lease.release();
  }
}

export function previewLegacyProfileMigrationConflict(input: MachineMigrationReview & Readonly<{ sourceProfileId: string }>) {
  return withMachineMigrationReview(input, async ({ lifetime, authorizationInput }) => {
    const [captured, lastUsedProfile] = await awaitWithinProviderOperation(Promise.all([
      readActiveMigrationSource(input.credentials),
      readAuthoringMemoryLastUsedProfile(input.credentials, lifetime.signal),
    ]), lifetime);
    const classified = await classifyLegacyProfileMigrationContextForMachine(
      authorizationInput(captured.raw, captured.providerSettings, { lastUsedProfile }),
      input.sourceProfileId,
    );
    captured.store.assertCurrent();
    const conflict = classified.pendingConflicts?.find(({ sourceProfileId }) => sourceProfileId === input.sourceProfileId);
    if (!conflict) throw new ProviderSettingsMigrationError('migration_conflict_changed');
    return conflict;
  });
}

export function confirmLegacyProfileMigrationConflict(input: MachineMigrationReview & Readonly<{
  resolution: LegacyProfileMigrationConflictResolutionV1;
}>) {
  return withMachineMigrationReview(input, ({ registry, authorizationInput }) => migrateProviderSettings({
    credentials: input.credentials,
    acquireRegistryLease: async () => ({ registry, release: async () => undefined }),
    deriveContext: async (rawSettings, _registry, providerSettings, authoringMemory) => {
      const resolved = await authorizeReviewedLegacyProfileMigrationContext({
        ...authorizationInput(rawSettings, providerSettings, authoringMemory),
        resolution: input.resolution,
      });
      if (!resolved.ok) throw new ProviderSettingsMigrationError(resolved.reason);
      return resolved.context;
    },
  }));
}
