import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import {
    SessionOrganizationAccountEncryptionMigrationInventorySchema,
    type SessionOrganizationAccountEncryptionMigrationInventory,
} from '@happier-dev/protocol/sessions/organization/accountEncryptionMigrationInventory';

import { SessionFollowRuleErrorResponseV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';

import { accountEncryptionMigrationResponseError } from '@/sync/api/account/apiAccountEncryptionMigrate';
import { homeDomainReadError } from '@/sync/api/home/homeDomainHttpFailure';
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
        const body: unknown = await response.json().catch(() => null);
        const requestId = response.headers?.get?.('x-request-id') ?? undefined;
        if (params.includeFollowRules && answerReader(SessionFollowRuleErrorResponseV1Schema).safeParse(body).success) {
            throw homeDomainReadError(response.status, body, requestId, 'Session Follow rule migration census is unavailable',
                SessionFollowRuleErrorResponseV1Schema);
        }
        throw accountEncryptionMigrationResponseError(response.status, body, requestId);
    }
    return SessionOrganizationAccountEncryptionMigrationInventorySchema.parse(
        await response.json(),
    );
}
