import { AccountEncryptionMigrateAutomationsInventoryResponseSchema, AccountEncryptionMigrateBadRequestResponseSchema,
    AccountEncryptionMigrateTooLargeResponseSchema, type AccountEncryptionMigrateAutomationsInventoryResponse } from '@happier-dev/protocol/account/encryptionMigrate';
import { accountEncryptionMigrationTooLargeError } from '@/sync/api/account/apiAccountEncryptionMigrate';
import { serverFetch } from '@/sync/http/client';
import { HappyError } from '@/utils/errors/errors';
import { t } from '@/text';

export const ACCOUNT_ENCRYPTION_MIGRATION_AUTOMATIONS_INVENTORY_PATH = '/v1/account/encryption/migrate/automations/inventory';
type MigrationInventoryRequest = (path: string, init: RequestInit,
    options: Readonly<{ includeAuth: true; retry: 'none' }>) => Promise<Response>;

export async function fetchAccountEncryptionMigrationAutomationsInventory(params: Readonly<{
    request?: MigrationInventoryRequest;
    toMode?: 'plain' | 'e2ee';
    beforeRunId?: string;
    signal?: AbortSignal;
}> = {}): Promise<AccountEncryptionMigrateAutomationsInventoryResponse> {
    const query = new URLSearchParams();
    if (params.toMode) query.set('toMode', params.toMode);
    if (params.beforeRunId !== undefined) query.set('beforeRunId', params.beforeRunId);
    const path = query.size ? `${ACCOUNT_ENCRYPTION_MIGRATION_AUTOMATIONS_INVENTORY_PATH}?${query}`
        : ACCOUNT_ENCRYPTION_MIGRATION_AUTOMATIONS_INVENTORY_PATH;
    const response = await (params.request ?? serverFetch)(path,
        { method: 'GET', ...(params.signal ? { signal: params.signal } : {}) }, { includeAuth: true, retry: 'none' });
    if (response.status === 400) {
        const refusal = AccountEncryptionMigrateBadRequestResponseSchema.safeParse(await response.json().catch(() => null));
        if (refusal.success && refusal.data.error === 'invalid-params' && refusal.data.reason === 'workflow_admission_approval_pending') {
            throw new HappyError(t('workflows.review.prAdmissionMigrationBlocked'), false, {
                status: response.status, kind: 'server', code: refusal.data.reason,
            });
        }
    }
    if (response.status === 413) {
        const refusal = AccountEncryptionMigrateTooLargeResponseSchema.safeParse(await response.json().catch(() => null));
        if (refusal.success) throw accountEncryptionMigrationTooLargeError();
    }
    if (!response.ok) throw new Error('automations_migration_inventory_fetch_failed');
    return AccountEncryptionMigrateAutomationsInventoryResponseSchema.parse(await response.json());
}
