import { describe, expect, it, vi } from 'vitest';
import { LEGACY_SESSION_STATE_KV_KEY, LEGACY_SESSION_STATE_PAGE_KV_PREFIX, VOICE_TRANSCRIPT_MEMORY_KV_KEY, externalSessionIdentityBackfillKvKey } from '@happier-dev/protocol/account/accountJsonKv';
import { TODO_LABEL_CATALOG_KEY_V1 } from '@happier-dev/protocol/todos/todoLabelColoursV1';
import { fetchAccountEncryptionMigrationKvInventory } from './fetchAccountEncryptionMigrationKvInventory';

describe('Account encryption migration KV inventory', () => {
    const scope = { scope: { serverId: 'home', accountId: 'account' }, isCurrent: () => true };
    it('reads the exact complete Workspace inventory beyond the existing list page boundary', async () => {
        const namespace = 'workspace';
        const prefix = 'workspace:';
        const rows = Array.from({ length: 1001 }, (_, index) => ({ key: `${prefix}${String(index).padStart(4, '0')}`, value: 'record', version: index }));
        const barePrefix = { key: prefix, value: 'opaque generic KV', version: 1 };
        const request = vi.fn(async (path: string) => {
            if (path === '/v1/kv/bulk') return Response.json({ values: [] });
            const query = new URL(path, 'https://home').searchParams;
            const prefix = query.get('prefix') ?? '';
            const afterKey = query.get('afterKey');
            return Response.json({ items: [barePrefix, ...rows].filter(row => row.key.startsWith(prefix) && (!afterKey || row.key > afterKey)).slice(0, Number(query.get('limit'))) });
        });
        await expect(fetchAccountEncryptionMigrationKvInventory({ namespace, credentials: { token: 'captured' }, request, scope })).resolves.toEqual(rows);
    });
    it('uses the owner-only complete Todo transition inventory rather than the generic KV reader', async () => {
        const rows = [{ key: TODO_LABEL_CATALOG_KEY_V1, value: 'saved-palette', version: 1 },
            { key: 'todo.index', value: 'legacy-index', version: 2 }, { key: 'todo.shared', value: 'resource-content', version: 3,
            resource: { ownerAccountId: 'account', encryptionMode: 'plain', access: 'owner', dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] } }];
        const request = vi.fn(async (path: string) => {
            expect(path).toBe('/v1/account/encryption/migrate/todos/inventory');
            return Response.json({ items: rows });
        });
        expect(await fetchAccountEncryptionMigrationKvInventory({ namespace: 'todo', credentials: { token: 'captured' }, request, scope })).toEqual(rows);
        expect(request).toHaveBeenCalledTimes(1);
    });
    it('captures persisted Voice and Session control rows through exact and batched prefix reads', async () => {
        const keys = [VOICE_TRANSCRIPT_MEMORY_KV_KEY, LEGACY_SESSION_STATE_KV_KEY,
            externalSessionIdentityBackfillKvKey('retained-machine'), `${LEGACY_SESSION_STATE_PAGE_KV_PREFIX}0`, 'workspace:tabs:v1'];
        const rows = keys.map((key, index) => ({ key, version: index, value: `stored-value-${index}` }));
        const request = vi.fn(async (path: string, init?: RequestInit) => {
            if (path === '/v1/kv/bulk') {
                const input = JSON.parse(String(init?.body)) as { keys: string[] };
                return Response.json({ values: rows.filter(row => input.keys.includes(row.key)) });
            }
            const prefix = new URL(path, 'https://home').searchParams.get('prefix') ?? '';
            const bare = { key: prefix, value: 'opaque generic KV', version: 1 };
            return Response.json({ items: [bare, ...rows.filter(row => row.key.startsWith(prefix))] });
        });
        const keysFound = fetchAccountEncryptionMigrationKvInventory({ namespace: 'workspace', credentials: { token: 'captured' }, request, scope })
            .then(inventory => inventory.map(row => row.key).sort());
        await expect(keysFound).resolves.toEqual([...keys].sort());
        expect(request.mock.calls.filter(([path]) => path === '/v1/kv/bulk')).toHaveLength(1);
    });
    it('refuses an old server that ignores the cursor before claiming complete migration inventory', async () => {
        const rows = Array.from({ length: 1000 }, (_, index) => ({ key: `workspace:${String(index).padStart(4, '0')}`, value: 'record', version: 2 }));
        const request = vi.fn(async (path: string) => path === '/v1/kv/bulk'
            ? Response.json({ values: [] }) : Response.json({ items: rows }));
        const error = await fetchAccountEncryptionMigrationKvInventory({ namespace: 'workspace', credentials: { token: 'captured' }, request, scope }).then(() => null, error => error);
        expect(error).toMatchObject({ code: 'account_encryption_migration_kv_inventory_unavailable' });
    });
    it('retires the captured Account scope while a page is pending without reading another page', async () => {
        let current = true;
        const request = vi.fn(async (path: string) => {
            current = false;
            return Response.json(path === '/v1/kv/bulk' ? { values: [] } : { items: [] });
        });
        await expect(fetchAccountEncryptionMigrationKvInventory({ namespace: 'workspace', credentials: { token: 'captured' }, request, scope: { ...scope, isCurrent: () => current } })).rejects.toThrow();
        expect(request).toHaveBeenCalledTimes(1);
    });
});
