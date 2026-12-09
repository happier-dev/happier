import type { StoredCredentials } from '@/persistence';
import { ProfileAccountTransportError } from '@/settings/profiles/profileStore';
import { projectActionFailureCauseV1, readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { LegacyProfileMigrationSourceNotFoundError } from '@happier-dev/protocol/providers/migrations/legacyProfilesV1';
import type { ProviderErrorV1 } from '@happier-dev/protocol';
import type { DaemonProviderProfileMigrationPrepareSourceRequestV1, DaemonProviderProfileMigrationPrepareSourceResponseV1 } from '@happier-dev/protocol/rpc/providers';
import type { DaemonProviderProfileMigrationConfirmRequestV1, DaemonProviderProfileMigrationConfirmResponseV1, DaemonProviderProfileMigrationPreviewRequestV1, DaemonProviderProfileMigrationPreviewResponseV1, DaemonProviderProfileMigrationConflictConfirmRequestV1, DaemonProviderProfileMigrationConflictConfirmResponseV1 } from '@happier-dev/protocol/rpc/providers';

import { ProviderSettingsMigrationError } from '../settings/migration';
import { confirmLegacyProfileMigration, confirmLegacyProfileMigrationConflict, previewLegacyProfileMigration, prepareLegacyProfileMigrationSource } from './runtime';

export function mapLegacyProfileMigrationFailure(error: unknown, sourceProfileId?: string): ProviderErrorV1 {
  if (error instanceof ProfileAccountTransportError) {
    const failureCause = projectActionFailureCauseV1(error, undefined, { allowUnknownErrorCode: true });
    switch (error.code) {
      case 'unauthorized':
      case 'forbidden':
      case 'scope-retired':
        return createProviderErrorV1('provider_authorization_changed', { sourceProfileId, failureCause });
      case 'unsupported':
        return createProviderErrorV1('provider_catalog_unavailable', { sourceProfileId, failureCause });
      case 'unreachable':
      case 'outcome_unknown':
        return createProviderErrorV1('provider_rpc_mutation_outcome_unknown', { sourceProfileId, failureCause });
    }
  }
  if (error instanceof LegacyProfileMigrationSourceNotFoundError) {
    return createProviderErrorV1('provider_profile_migration_source_not_found', { sourceProfileId });
  }
  if (error instanceof ProviderSettingsMigrationError) {
    if (error.reason === 'migration_authorization_changed') {
      return createProviderErrorV1('provider_authorization_changed', { sourceProfileId,
        failureCause: readActionFailureCauseV1(error.cause) });
    }
    if (error.reason === 'migration_outcome_unknown') {
      return createProviderErrorV1('provider_rpc_mutation_outcome_unknown', { sourceProfileId }, error.cause);
    }
    if (error.reason === 'legacy_profile_source_changed') {
      return createProviderErrorV1('provider_profile_migration_source_changed', { sourceProfileId });
    }
    if (error.reason === 'migration_conflict_changed') {
      return createProviderErrorV1('provider_profile_migration_source_changed', { sourceProfileId });
    }
    if (error.reason === 'migration_conflict_resolution_invalid') {
      return createProviderErrorV1('provider_profile_migration_conflict', { sourceProfileId });
    }
    if (error.reason === 'migration_conflict') {
      return createProviderErrorV1('provider_profile_migration_conflict', { sourceProfileId });
    }
    if (error.reason === 'provider_settings_limit_exceeded') {
      return createProviderErrorV1('provider_settings_limit_exceeded', { sourceProfileId });
    }
  }
  return createProviderErrorV1('provider_settings_invalid', { sourceProfileId });
}

export function createLegacyProfileMigrationRpcServices(input: Readonly<{
  credentials: StoredCredentials;
  now?: () => number;
}>): Readonly<{
  prepareProfileMigrationSource(request: DaemonProviderProfileMigrationPrepareSourceRequestV1, signal?: AbortSignal): Promise<DaemonProviderProfileMigrationPrepareSourceResponseV1>;
  previewProfileMigration(
    request: DaemonProviderProfileMigrationPreviewRequestV1,
  ): Promise<DaemonProviderProfileMigrationPreviewResponseV1>;
  confirmProfileMigration(
    request: DaemonProviderProfileMigrationConfirmRequestV1,
  ): Promise<DaemonProviderProfileMigrationConfirmResponseV1>;
  confirmProfileMigrationConflict(
    request: DaemonProviderProfileMigrationConflictConfirmRequestV1,
  ): Promise<DaemonProviderProfileMigrationConflictConfirmResponseV1>;
}> {
  return Object.freeze({
    prepareProfileMigrationSource: async (request, signal) => {
      try { return await prepareLegacyProfileMigrationSource({ credentials: input.credentials,
        expectedSettingsVersion: request.expectedSettingsVersion, signal }); }
      catch (error) { return { status: 'error', error: mapLegacyProfileMigrationFailure(error) }; }
    },
    previewProfileMigration: async (request) => {
      try {
        const result = await previewLegacyProfileMigration({
          credentials: input.credentials,
          sourceProfileId: request.sourceProfileId,
          reviewedMapping: request.reviewedMapping,
        });
        return {
          status: 'success',
          sourceProfileId: request.sourceProfileId,
          sourceFingerprint: result.sourceFingerprint,
        };
      } catch (error) {
        return { status: 'error', error: mapLegacyProfileMigrationFailure(error, request.sourceProfileId) };
      }
    },
    confirmProfileMigration: async (request) => {
      try {
        const result = await confirmLegacyProfileMigration({
          credentials: input.credentials,
          sourceProfileId: request.sourceProfileId,
          expectedSourceFingerprint: request.expectedSourceFingerprint,
          reviewedMapping: request.reviewedMapping,
          migratedAt: (input.now ?? Date.now)(),
        });
        return {
          status: 'success',
          sourceProfileId: request.sourceProfileId,
          connectionId: request.reviewedMapping.connection.id,
          settingsVersion: result.version,
        };
      } catch (error) {
        return { status: 'error', error: mapLegacyProfileMigrationFailure(error, request.sourceProfileId) };
      }
    },
    confirmProfileMigrationConflict: async (request) => {
      try {
        const result = await confirmLegacyProfileMigrationConflict({
          credentials: input.credentials,
          machineId: request.machineId,
          resolution: {
            sourceProfileId: request.sourceProfileId,
            expectedCandidateFingerprint: request.expectedCandidateFingerprint,
            decision: request.decision,
          },
          migratedAt: (input.now ?? Date.now)(),
        });
        const connectionId = request.decision.kind === 'keep_existing'
          ? request.decision.existingConnectionId
          : request.decision.connectionId;
        return {
          status: 'success', sourceProfileId: request.sourceProfileId,
          connectionId, settingsVersion: result.version,
        };
      } catch (error) {
        return { status: 'error', error: mapLegacyProfileMigrationFailure(error, request.sourceProfileId) };
      }
    },
  });
}
