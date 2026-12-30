import { ACCOUNT_JSON_KV_MODE_KEYS, classifyAccountJsonKvKey, classifyAccountJsonKvModeKey, type AccountJsonKvNamespace } from '@happier-dev/protocol/account/accountJsonKv';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { kvBulkGet, kvList, type KvItem } from '@/sync/api/account/apiKv';
import { accountEncryptionMigrationResponseError } from '@/sync/api/account/apiAccountEncryptionMigrate';
import { withHomeDomainReadRefusal } from '@/sync/api/home/homeDomainHttpFailure';
import type { ServerFetch } from '@/sync/http/client';
import { assertAccountEncryptionMigrationScopeCurrent, type AccountEncryptionMigrationScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { AccountEncryptionMigrateTodosInventoryResponseSchema, type AccountEncryptionMigrateTodosInventoryResponse } from '@happier-dev/protocol/account/encryptionMigrate';

export class AccountEncryptionMigrationKvInventoryUnavailableError extends Error {
    readonly code = 'account_encryption_migration_kv_inventory_unavailable';
    constructor() { super('Account migration KV inventory did not advance within its namespace'); }
}

export async function fetchAccountEncryptionMigrationKvInventory(params: Readonly<{
    namespace: AccountJsonKvNamespace;
    credentials: AuthCredentials;
    request: ServerFetch;
    scope: AccountEncryptionMigrationScope;
}>): Promise<readonly AccountEncryptionMigrateTodosInventoryResponse['items'][number][]> {
    if (params.namespace === 'todo') {
        assertAccountEncryptionMigrationScopeCurrent(params.scope);
        const response = await params.request('/v1/account/encryption/migrate/todos/inventory', {
            method: 'GET', headers: { Authorization: `Bearer ${params.credentials.token}` },
        });
        assertAccountEncryptionMigrationScopeCurrent(params.scope);
        if (!response.ok) {
            throw accountEncryptionMigrationResponseError(
                response.status, await response.json().catch(() => null), response.headers.get('x-request-id') ?? undefined,
            );
        }
        const inventory = AccountEncryptionMigrateTodosInventoryResponseSchema.parse(await response.json());
        assertAccountEncryptionMigrationScopeCurrent(params.scope);
        const seen = new Set<string>();
        for (const item of inventory.items) {
            if (classifyAccountJsonKvModeKey(item.key) !== 'todo' || seen.has(item.key)
                || (item.resource && (classifyAccountJsonKvKey(item.key) !== 'todo' || item.key === 'todo.index'
                    || item.resource.ownerAccountId !== params.scope.scope.accountId
                    || item.resource.access !== 'owner'))) throw new AccountEncryptionMigrationKvInventoryUnavailableError();
            seen.add(item.key);
        }
        return inventory.items;
    }
    const items: KvItem[] = [];
    const seen = new Set<string>();
    const append = (item: KvItem, prefix?: string) => {
        if (seen.has(item.key) || (prefix !== undefined && !item.key.startsWith(prefix))) {
            throw new AccountEncryptionMigrationKvInventoryUnavailableError();
        }
        seen.add(item.key);
        const namespace = classifyAccountJsonKvModeKey(item.key);
        // A public page can include the bare prefix as an opaque generic key.
        if (namespace === null && item.key === prefix) return;
        if (namespace !== params.namespace) throw new AccountEncryptionMigrationKvInventoryUnavailableError();
        items.push(item);
    };
    const { exact, prefixes } = ACCOUNT_JSON_KV_MODE_KEYS[params.namespace];
    const options = { retry: 'none' as const, request: withHomeDomainReadRefusal(params.request,
        'Account KV migration census is unavailable', { assertCurrent: () => assertAccountEncryptionMigrationScopeCurrent(params.scope) }) };
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    const controls = await kvBulkGet(params.credentials, [...exact], options);
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    for (const item of controls.values) {
        if (!exact.includes(item.key)) throw new AccountEncryptionMigrationKvInventoryUnavailableError();
        append(item);
    }
    // Reuse the public KV page boundary and its cursor separately for each prefix.
    const pageSize = 1000;
    for (const prefix of prefixes) {
        let afterKey: string | undefined;
        while (true) {
            assertAccountEncryptionMigrationScopeCurrent(params.scope);
            const response = await kvList(params.credentials, { ...options, prefix, afterKey, limit: pageSize });
            assertAccountEncryptionMigrationScopeCurrent(params.scope);
            for (const item of response.items) append(item, prefix);
            if (response.items.length < pageSize) break;
            afterKey = response.items[response.items.length - 1]!.key;
        }
    }
    return items;
}
