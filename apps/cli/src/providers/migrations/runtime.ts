import { randomUUID } from 'node:crypto';

import type { StoredCredentials } from '@/persistence';
import type { AccountSettings, LegacyProfileMigrationConflictResolutionV1, LegacyProfileReviewedMappingV1, ProviderContributionV1 } from '@happier-dev/protocol';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { readAuthoringMemoryLastUsedProfile } from '@/settings/profiles/readAuthoringMemoryLastUsedProfile';
import {
  awaitWithinProviderOperation,
  createProviderOperationLifetime,
} from '@/providers/operationLifetime';

import { buildLegacyProfileMigrationContext } from './buildContext';
import { authorizeReviewedLegacyProfileMigrationContext } from './authorizeContext';
import {
  confirmLegacyProfileMigration as confirmLegacyProfileMigrationOnce,
  migrateProviderSettings,
  previewLegacyProfileMigration as previewLegacyProfileMigrationOnce,
  ProviderSettingsMigrationError,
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

export async function confirmLegacyProfileMigrationConflict(input: Readonly<{
  credentials: StoredCredentials;
  machineId: string;
  resolution: LegacyProfileMigrationConflictResolutionV1;
  migratedAt: number;
  signal?: AbortSignal;
}>) {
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
    return await migrateProviderSettings({
      credentials: input.credentials,
      acquireRegistryLease: async () => ({ registry: lease.registry, release: async () => undefined }),
      deriveContext: async (latestRawSettings, _registry, providerSettings) => {
        const baseContext = buildLegacyProfileMigrationContext({
          rawSettings: latestRawSettings,
          providerSettings,
          authoringMemory: { lastUsedProfile: await awaitWithinProviderOperation(
            readAuthoringMemoryLastUsedProfile(input.credentials, lifetime.signal), lifetime,
          ) },
          providersByContributionKey,
          allocatedConnectionIdsBySourceProfileId,
          migratedAt: input.migratedAt,
          processEnv: process.env,
        });
        const resolved = await authorizeReviewedLegacyProfileMigrationContext({
          rawSettings: latestRawSettings,
          providerSettings,
          context: baseContext,
          providersByContributionKey,
          machineId: input.machineId,
          lifetime,
          resolution: input.resolution,
        });
        if (!resolved.ok) throw new ProviderSettingsMigrationError(resolved.reason);
        return resolved.context;
      },
    });
  } finally {
    await lease.release();
  }
}
