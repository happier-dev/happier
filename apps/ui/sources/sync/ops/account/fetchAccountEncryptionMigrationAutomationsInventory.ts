import { AccountEncryptionMigrateAutomationsInventoryResponseSchema,
    type AccountEncryptionMigrateAutomationsInventoryResponse } from '@happier-dev/protocol/account/encryptionMigrate';
import { accountEncryptionMigrationResponseError } from '@/sync/api/account/apiAccountEncryptionMigrate';
import { serverFetch } from '@/sync/http/client';

export const ACCOUNT_ENCRYPTION_MIGRATION_AUTOMATIONS_INVENTORY_PATH = '/v1/account/encryption/migrate/automations/inventory';
type MigrationInventoryRequest = (path: string, init: RequestInit,
    options: Readonly<{ includeAuth: true; retry: 'none' }>) => Promise<Response>;

export async function fetchAccountEncryptionMigrationAutomationsInventory(params: Readonly<{
    request?: MigrationInventoryRequest;
    toMode?: 'plain' | 'e2ee';
    beforeRunId?: string;
    includeRunFilms?: true;
    signal?: AbortSignal;
}> = {}): Promise<AccountEncryptionMigrateAutomationsInventoryResponse> {
    const query = new URLSearchParams();
    if (params.toMode) query.set('toMode', params.toMode);
    if (params.beforeRunId !== undefined) query.set('beforeRunId', params.beforeRunId);
    if (params.includeRunFilms) query.set('runFilms', '1');
    const path = query.size ? `${ACCOUNT_ENCRYPTION_MIGRATION_AUTOMATIONS_INVENTORY_PATH}?${query}`
        : ACCOUNT_ENCRYPTION_MIGRATION_AUTOMATIONS_INVENTORY_PATH;
    const response = await (params.request ?? serverFetch)(path,
        { method: 'GET', ...(params.signal ? { signal: params.signal } : {}) }, { includeAuth: true, retry: 'none' });
    if (!response.ok) {
        throw accountEncryptionMigrationResponseError(
            response.status, await response.json().catch(() => null), response.headers.get('x-request-id') ?? undefined,
        );
    }
    return AccountEncryptionMigrateAutomationsInventoryResponseSchema.parse(await response.json());
}
