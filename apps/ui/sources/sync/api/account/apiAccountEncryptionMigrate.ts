import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  readServerHttpRequestBodyUtf8ByteLengthV1, SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1,
} from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import { ARTIFACT_KEY_HANDOFF_REQUIRED_V1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { homeAccountCredentialScope, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { invalidateAccountSecurityProjectionAfterEncryptionMigration } from '@/components/settings/account/accountSecurityProjectionStore';
import { HappyError } from '@/utils/errors/errors';
import { t } from '@/text';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';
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
  AccountEncryptionMigrateAnyErrorResponseAnswerSchema,
  AccountEncryptionMigrateNotFoundResponseAnswerSchema,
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
      throw accountEncryptionMigrationResponseError(
          response.status, await response.json().catch(() => null), response.headers.get('x-request-id') ?? undefined,
      );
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

export function accountEncryptionMigrationTooLargeError(status = 413, reason?: 'transaction_deadline', requestId?: string): HappyError {
  return new HappyError(t('settingsAccount.encryptionRequestTooLarge'), false, {
    status, kind: 'server', code: 'migration_too_large', requestId,
    ...(reason ? { details: { reason } } : {}),
  });
}

export function isAccountEncryptionMigrationTransactionDeadline(error: unknown): boolean {
  return error instanceof HappyError && error.status === 413 && error.code === 'migration_too_large'
    && typeof error.details === 'object' && error.details !== null
    && 'reason' in error.details && error.details.reason === 'transaction_deadline';
}

export function accountEncryptionMigrationResponseError(
  status: number,
  data: unknown,
  requestId?: string,
  migrationToMode?: AccountEncryptionMigrateRequest['toMode'],
): HappyError {
  if (status === 404) {
    const optOutUnavailable = migrationToMode === 'plain' && AccountEncryptionMigrateNotFoundResponseAnswerSchema.safeParse(data).success;
    const error = data !== null && typeof data === 'object' && 'error' in data ? data.error : undefined;
    const code = readActionErrorCodeV1({ code: error }) ?? readActionErrorCodeV1(data) ?? undefined;
    return new HappyError(optOutUnavailable ? 'Encryption opt-out is not enabled on this server' : t('settingsAccount.encryptionUpdateFailed'), false, {
      status, requestId, code,
      kind: optOutUnavailable ? 'config' : 'server',
    });
  }

  if (status === 403 && data !== null && typeof data === 'object'
    && 'error' in data && data.error === 'present_user_required') {
    return new HappyError(t('settingsActions.reasons.presentUserRequired'), false, {
      status, kind: 'auth', code: data.error, requestId,
    });
  }

  const parsedError = AccountEncryptionMigrateAnyErrorResponseAnswerSchema.safeParse(data);
  if (parsedError.success) {
    const err = parsedError.data;
    if (err.error === 'invalid-params' && err.reason) {
      const message = err.reason === 'workflow_admission_approval_pending' ? t('workflows.review.prAdmissionMigrationBlocked')
        : err.reason === 'home_computers_present' ? t('settingsAccount.encryptionCloudComputersBlock')
        : err.reason === 'broker_operation_unavailable' ? t('settingsAccount.encryptionCloudItemsBlock')
        : err.reason === 'migration_inventory_changed' ? t('settingsAccount.encryptionInventoryChanged') : t('settingsAccount.encryptionUpdateFailed');
      return new HappyError(message, false, {
        status, requestId,
        kind: 'server',
        code: err.reason,
      });
    }
    if (err.error === 'migration_too_large') {
      return accountEncryptionMigrationTooLargeError(status, err.reason, requestId);
    }
    if (err.error === 'quota_exceeded' && err.budget === 'account') {
      return new HappyError(t('artifacts.browser.quota.accountRefusedBody', {
        needed: formatAppDataBytes(err.usedBytes, { kind: 'storage' }),
        limit: formatAppDataBytes(err.limitBytes, { kind: 'storage' }),
      }), false, {
        status, requestId, kind: 'server', code: err.error, details: err,
      });
    }
    const message = err.error === 'invalid-params' && err.presetWithComputerToDelete !== undefined
      ? t('settingsAccount.encryptionPresetComputerBlocks', { name: err.presetWithComputerToDelete })
      : err.error === 'version-mismatch' ? t('settings.writeContextChanged')
      : err.error === 'e2ee-required' ? t('settingsAccount.encryptionRequiredByHome')
      : err.error === 'plaintext-only' ? t('settingsAccount.encryptionPlainOnlyHome')
      : err.error === 'plugin_webhooks_pending' ? t('settingsAccount.encryptionPluginWebhooksPending')
      : err.error === 'pets_not_empty' ? t('settingsAccount.encryptionPetBlocks')
      : err.error === 'artifacts_not_empty' ? t('settingsAccount.encryptionInventoryChanged')
      : t('settingsAccount.encryptionUpdateFailed');
    return new HappyError(message, false, {
      status, requestId,
      kind: 'server',
      code: err.error,
      ...(err.error === ARTIFACT_KEY_HANDOFF_REQUIRED_V1 || err.error === 'version-mismatch' ? { details: err } : {}),
    });
  }

  const responseError = data !== null && typeof data === 'object' && 'error' in data ? data.error : undefined;
  const code = typeof responseError === 'string' ? responseError : undefined;
  return new HappyError('Failed to update encryption setting', false, { status, kind: 'server', requestId, code });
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
  if (request.automations.action === 'migrate' && request.automations.retainedFinishedRuns
    && readServerHttpRequestBodyUtf8ByteLengthV1(request) > SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1) {
    throw accountEncryptionMigrationTooLargeError();
  }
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
      const accountScope = homeAccountCredentialScope(targetServerId ?? null, credentials.token);
      if (accountScope) invalidateAccountSecurityProjectionAfterEncryptionMigration(accountScope, success.data.mode);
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

    throw accountEncryptionMigrationResponseError(
      response.status, data, response.headers.get('x-request-id') ?? undefined, request.toMode,
    );
  };
  if (options.retry === 'none') {
    return await migrateOnce();
  }
  return await backoff(migrateOnce);
}
