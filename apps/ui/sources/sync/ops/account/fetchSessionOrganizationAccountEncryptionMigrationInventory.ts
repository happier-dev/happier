import {
    SessionOrganizationAccountEncryptionMigrationInventorySchema,
    type SessionOrganizationAccountEncryptionMigrationInventory,
} from '@happier-dev/protocol/sessions/organization/accountEncryptionMigrationInventory';

import { SessionFollowRuleErrorResponseV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';

import { serverFetch } from '@/sync/http/client';

export const SESSION_ORGANIZATION_ACCOUNT_ENCRYPTION_MIGRATION_INVENTORY_PATH =
    '/v1/account/encryption/migrate/session-organization/inventory';

type SessionOrganizationMigrationInventoryRequest = (
    path: string,
    init: RequestInit,
    options: Readonly<{ includeAuth: true; retry: 'none' }>,
) => Promise<Response>;

export async function fetchSessionOrganizationAccountEncryptionMigrationInventory(
    params: Readonly<{
        request?: SessionOrganizationMigrationInventoryRequest;
        includeFollowRules?: boolean;
    }> = {},
): Promise<SessionOrganizationAccountEncryptionMigrationInventory> {
    const request = params.request
        ?? (serverFetch as SessionOrganizationMigrationInventoryRequest);
    const response = await request(
        params.includeFollowRules
            ? `${SESSION_ORGANIZATION_ACCOUNT_ENCRYPTION_MIGRATION_INVENTORY_PATH}?includeFollowRules=true`
            : SESSION_ORGANIZATION_ACCOUNT_ENCRYPTION_MIGRATION_INVENTORY_PATH,
        { method: 'GET' },
        { includeAuth: true, retry: 'none' },
    );
    if (!response.ok) {
        if (params.includeFollowRules) {
            const failure = SessionFollowRuleErrorResponseV1Schema.safeParse(await response.json().catch(() => null));
            if (failure.success) throw new Error(failure.data.error);
        }
        throw new Error(
            'session_organization_migration_inventory_fetch_failed',
        );
    }
    return SessionOrganizationAccountEncryptionMigrationInventorySchema.parse(
        await response.json(),
    );
}
