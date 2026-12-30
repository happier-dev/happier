import { AccountEncryptionMigratePrivateLabelInventoryV1Schema } from '@happier-dev/protocol/account/encryptionMigrate';
import * as z from 'zod/mini';

import { homeDomainReadResponseError } from '@/sync/api/home/homeDomainHttpFailure';
import type { ServerFetch } from '@/sync/http/client';
import {
    assertAccountEncryptionMigrationScopeCurrent,
    type AccountEncryptionMigrationScope,
} from '@/sync/domains/settings/scope/accountSettingsScope';
import type { AccountEncryptionMigrationPrivateLabelCandidate } from './buildAccountEncryptionPrivateLabelsDirective';

const privateLabelInventoryErrorSchema = z.strictObject({ error: z.literal('encryption_unavailable') });

/** Reads the same complete Home-owned label census used by the atomic mode transition. */
export async function fetchAccountEncryptionMigrationPrivateLabelInventory(
    params: Readonly<{
        /** The request captured for this exact Home/Account transition. */
        request: ServerFetch;
        scope: AccountEncryptionMigrationScope;
    }>,
): Promise<readonly AccountEncryptionMigrationPrivateLabelCandidate[]> {
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    const response = await params.request('/v1/account/encryption/migrate/private-labels/inventory', { method: 'GET' });
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    if (!response.ok) {
        throw await homeDomainReadResponseError(
            response, 'Private label migration census is unavailable', privateLabelInventoryErrorSchema,
        );
    }
    const payload = await response.json();
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    return AccountEncryptionMigratePrivateLabelInventoryV1Schema.parse(payload).items;
}
