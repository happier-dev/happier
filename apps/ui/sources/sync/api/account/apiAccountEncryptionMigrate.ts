import { ARTIFACT_KEY_HANDOFF_REQUIRED_V1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { HappyError } from '@/utils/errors/errors';
import { t } from '@/text';
import { backoff } from '@/utils/timing/time';
import { createServerFetchAtEndpoint, createServerFetchForActiveServer, type ServerFetch } from '@/sync/http/client';
import { homeTransportFields, type HomeTransportFields } from '@/sync/runtime/homeCarrier';
import { invalidateAccountEncryptionModeCache } from './apiAccountEncryptionMode';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import {
  assertAccountEncryptionMigrationScopeCurrent,
  type AccountEncryptionMigrationScope,
} from '@/sync/domains/settings/scope/accountSettingsScope';
import {
  AccountEncryptionMigrateSuccessResponseSchema,
  AccountEncryptionMigrateBlockersResponseSchema,
  AccountEncryptionMigrateCollectionRowInventorySchema,
  AccountEncryptionMigratePluginRecordsSchema,
  AccountEncryptionMigrateAnyErrorResponseSchema,
  type AccountEncryptionMigrateRequest,
} from '@happier-dev/protocol/account/encryptionMigrate';

export { AccountEncryptionMigrateRequestSchema, type AccountEncryptionMigrateRequest } from '@happier-dev/protocol/account/encryptionMigrate';

export type AccountEncryptionMigrationTarget = Omit<HomeTransportFields, 'runtimeOrigin'> & Readonly<{
  serverUrl: string;
  serverId: string;
  runtimeOrigin?: string | null;
}>;

export async function readAccountEncryptionMigrationBlockers(request: ServerFetch, signal?: AbortSignal) {
  const response = await request('/v1/account/encryption/migrate/blockers', { signal }, { retry: 'none' });
  if (!response.ok) return null;
  const parsed = AccountEncryptionMigrateBlockersResponseSchema.safeParse(await response.json().catch(() => null));
  return parsed.success ? parsed.data : null;
}

/** Read both plugin inventories from the same captured Home used for the switch. */
export async function readAccountEncryptionMigrationPluginDataInventory(request: ServerFetch, signal?: AbortSignal) {
  const read = async (path: string): Promise<unknown> => {
    const response = await request(path, { signal }, { retry: 'none' });
    if (!response.ok) {
      throw new HappyError('Plugin data migration inventory is unavailable', false, {
        status: response.status, kind: 'server', code: 'plugin_data_migration_inventory_unavailable',
      });
    }
    return await response.json();
  };
  const [records, rows] = await Promise.all([
    read('/v1/account/encryption/migrate/plugin-records/inventory'),
    read('/v1/account/encryption/migrate/collections/inventory'),
  ]);
  return {
    pluginRecords: AccountEncryptionMigratePluginRecordsSchema.parse(records),
    collections: AccountEncryptionMigrateCollectionRowInventorySchema.parse(rows).items,
  };
}

export function accountEncryptionMigrationTooLargeError(status = 413): HappyError {
  return new HappyError(t('settingsAccount.encryptionRequestTooLarge'), false, {
    status, kind: 'server', code: 'migration_too_large',
  });
}

export function accountEncryptionMigrationResponseError(status: number, data: unknown): HappyError {
  if (status === 403 && data !== null && typeof data === 'object'
    && 'error' in data && data.error === 'present_user_required') {
    return new HappyError(t('settingsActions.reasons.presentUserRequired'), false, {
      status, kind: 'auth', code: data.error,
    });
  }

  const parsedError = AccountEncryptionMigrateAnyErrorResponseSchema.safeParse(data);
  if (parsedError.success) {
    const err = parsedError.data;
    if (err.error === 'not_found') {
      return new HappyError('Encryption opt-out is not enabled on this server', false, {
        status,
        kind: 'config',
        code: err.error,
      });
    }
    if (err.error === 'invalid-params' && err.reason) {
      const message = err.reason === 'workflow_admission_approval_pending' ? t('workflows.review.prAdmissionMigrationBlocked')
        : err.reason === 'home_computers_present' ? t('settingsAccount.encryptionCloudComputersBlock')
        : err.reason === 'migration_inventory_changed' ? t('settingsAccount.encryptionInventoryChanged') : t('settingsAccount.encryptionUpdateFailed');
      return new HappyError(message, false, {
        status,
        kind: 'server',
        code: err.reason,
      });
    }
    if (err.error === 'migration_too_large') {
      return accountEncryptionMigrationTooLargeError(status);
    }
    const message = err.error === 'invalid-params' && err.presetWithComputerToDelete !== undefined
      ? t('settingsAccount.encryptionPresetComputerBlocks', { name: err.presetWithComputerToDelete })
      : err.error === 'e2ee-required' ? t('settingsAccount.encryptionRequiredByHome')
      : err.error === 'plaintext-only' ? t('settingsAccount.encryptionPlainOnlyHome')
      : err.error === 'plugin_webhooks_pending' ? t('settingsAccount.encryptionPluginWebhooksPending')
      : err.error === 'pets_not_empty' ? t('settingsAccount.encryptionPetBlocks')
      : err.error === 'artifacts_not_empty' ? t('settingsAccount.encryptionInventoryChanged')
      : t('settingsAccount.encryptionUpdateFailed');
    return new HappyError(message, false, {
      status,
      kind: 'server',
      code: err.error,
      ...(err.error === ARTIFACT_KEY_HANDOFF_REQUIRED_V1 ? { details: err } : {}),
    });
  }

  if (status === 404) {
    return new HappyError('Encryption opt-out is not enabled on this server', false, {
      status,
      kind: 'config',
    });
  }

  return new HappyError('Failed to update encryption setting', false, { status, kind: 'server' });
}

export async function migrateAccountEncryptionMode(
  credentials: AuthCredentials,
  request: AccountEncryptionMigrateRequest,
  options: Readonly<{
    retry?: 'default' | 'none';
    request?: ServerFetch;
    target?: AccountEncryptionMigrationTarget;
    scope?: AccountEncryptionMigrationScope;
  }> = {},
): Promise<import('@happier-dev/protocol/account/encryptionMigrate').AccountEncryptionMigrateSuccessResponse> {
  if (options.scope) assertAccountEncryptionMigrationScopeCurrent(options.scope);
  const targetServerId = options.scope?.scope.serverId ?? options.target?.serverId
    ?? (!options.request ? getActiveServerSnapshot().serverId : undefined);
  const targetRequest = options.request ?? (options.target
      ? createServerFetchAtEndpoint({
          endpointUrl: options.target.serverUrl,
          ...homeTransportFields(options.target),
          credentials,
          serverId: options.target.serverId,
        })
      : createServerFetchForActiveServer());
  const migrateOnce = async () => {
    if (options.scope) assertAccountEncryptionMigrationScopeCurrent(options.scope);
    const response = await targetRequest(
      '/v1/account/encryption/migrate',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${credentials.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(request),
      },
      options.retry === 'none'
        ? { includeAuth: false, retry: 'none' }
        : { includeAuth: false },
    );
    // A POST acknowledgement is an external fact; the caller still gates
    // projection/adoption on the same captured scope after this returns.

    const data: unknown = await response.json().catch(() => null);
    const success = AccountEncryptionMigrateSuccessResponseSchema.safeParse(data);
    if (response.ok && success.success) {
      invalidateAccountEncryptionModeCache({ serverId: targetServerId });
      return success.data;
    }
    if (response.ok) {
      throw new HappyError(
        'This server returned an incompatible account encryption migration response',
        false,
        {
          status: response.status,
          kind: 'server',
          code:
            'account-encryption-migration-response-incompatible',
        },
      );
    }

    throw accountEncryptionMigrationResponseError(response.status, data);
  };
  if (options.retry === 'none') {
    return await migrateOnce();
  }
  return await backoff(migrateOnce);
}
