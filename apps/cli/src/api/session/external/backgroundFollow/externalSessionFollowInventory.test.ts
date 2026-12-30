import { join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { V2SessionRecordSchema } from '@happier-dev/protocol';

import { encodeBase64, encrypt } from '@/api/encryption';
import { withTempDir } from '@/testkit/fs/tempDir';
import { runExternalSessionIdentityBackfill } from '../linking/externalSessionIdentityBackfill';
import { createExternalSessionFollowInventory } from './externalSessionFollowInventory';

const home = vi.hoisted(() => {
    const rows = new Map<string, { value: unknown; version: number }>();
    return {
        fetchSessionsPage: vi.fn(),
        peek: vi.fn(),
        read: vi.fn((key: string) => rows.get(key) ?? { value: null, version: -1 }),
        batch: vi.fn(),
        rows,
    };
});

vi.mock('@/session/transport/http/sessionsHttp', async (load) => ({
    ...await load<typeof import('@/session/transport/http/sessionsHttp')>(),
    fetchSessionsPage: home.fetchSessionsPage,
    fetchSessionRecordsBatch: home.batch,
}));
vi.mock('@/session/transport/http/sessionLegacyStateHttp', () => ({
    fetchOwnedSessionLegacyStateIds: home.peek,
}));
vi.mock('@/api/client/accountKvJsonTransport', async (load) => ({
    ...await load<typeof import('@/api/client/accountKvJsonTransport')>(),
    createCliAccountKvJsonTransport: ({ key }: { key: string }) => ({
        read: async () => home.read(key),
        compareAndSet: async (value: unknown) => {
            home.rows.set(key, { value, version: (home.rows.get(key)?.version ?? -1) + 1 });
            return { success: true, version: home.rows.get(key)!.version };
        },
    }),
    createCliAccountKvJsonCollectionTransport: () => ({
        read: async (key: string) => home.read(key),
        list: async (prefix: string) => [...home.rows].filter(([key]) => key.startsWith(prefix)).map(([key, row]) => ({ key, ...row })),
        mutate: async (writes: readonly { key: string; value: unknown; version: number }[]) => {
            const conflict = writes.find(({ key, version }) => (home.rows.get(key)?.version ?? -1) !== version);
            if (conflict) return { success: false, errors: [{ key: conflict.key, ...home.rows.get(conflict.key) }] };
            return { success: true, results: writes.map(({ key, value, version }) => {
                home.rows.set(key, { value, version: version + 1 });
                return { key, version: version + 1 };
            }) };
        },
    }),
}));
vi.mock('@/api/client/connectedServiceCredentialApi', () => ({
    fetchAccountEncryptionCurrentness: async () => ({
        mode: 'e2ee', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    }),
}));

const credentials = { token: 'test-account', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(17) } };

function predecessorSession(id: string, machineId: string, enabled: boolean) {
    return V2SessionRecordSchema.parse({
        id,
        seq: 1,
        createdAt: 1_000,
        updatedAt: 1_000,
        active: false,
        activeAt: 1_000,
        encryptionMode: 'e2ee',
        metadataVersion: 1,
        metadata: encodeBase64(encrypt(credentials.encryption.secret, 'legacy', {
            machineId,
            directSessionV1: {
                v: 1,
                providerId: 'codex',
                machineId,
                remoteSessionId: id,
                source: { kind: 'codexHome', home: 'user' },
                linkedAtMs: 1_000,
                followPolicyV1: { v: 1, policy: enabled ? 'background_follow' : 'attached_only', updatedAtMs: 1_500 },
            },
        })),
        share: null,
        agentState: null,
        agentStateVersion: 1,
        dataEncryptionKey: null,
    });
}

beforeEach(() => {
    home.fetchSessionsPage.mockReset().mockRejectedValue(new Error('Unscoped account inventory requested'));
    home.rows.clear();
    home.peek.mockReset();
    home.read.mockClear();
    home.batch.mockReset();
});

it('discovers legacy rows once for the Account and restores each Machine’s own Follow IDs', async () => {
    const rows = new Map([
        ['legacy-follow', predecessorSession('legacy-follow', 'my-machine', true)],
        ['legacy-disabled', predecessorSession('legacy-disabled', 'my-machine', false)],
        ['legacy-other-machine', predecessorSession('legacy-other-machine', 'other-machine', true)],
    ]);
    home.peek.mockResolvedValue({ sessionIds: [...rows.keys()].sort(), nextCursor: null });
    home.batch.mockImplementation(async ({ sessionIds }: { sessionIds: string[] }) =>
        new Map(sessionIds.map(id => [id, rows.get(id)])));
    const deps = {
        resolveSourceKeyOwner: async () => null,
        resolveHostedIdentityTag: async () => null,
    };
    await withTempDir('external-follow-bootstrap-', async (directory) => {
        const path = join(directory, 'inventory.json');
        await runExternalSessionIdentityBackfill({
            credentials, machineId: 'my-machine', followInventory: createExternalSessionFollowInventory(path),
        }, deps);
        expect(createExternalSessionFollowInventory(path).capture().sessionIds).toEqual(['legacy-follow']);
        const other = createExternalSessionFollowInventory(join(directory, 'other.json'));
        await runExternalSessionIdentityBackfill({ credentials, machineId: 'other-machine', followInventory: other }, deps);
        expect(other.capture().sessionIds).toEqual(['legacy-other-machine']);
        expect(home.peek).toHaveBeenCalledTimes(1);
        expect(home.batch.mock.calls.at(-1)?.[0].sessionIds).toEqual(['legacy-other-machine']);
        expect(home.fetchSessionsPage).not.toHaveBeenCalled();
    });
});

it('stages an enable durably before publication and protects it from concurrent restore cleanup', async () => {
    await withTempDir('external-follow-policy-', async (directory) => {
        const path = join(directory, 'inventory.json');
        const inventory = createExternalSessionFollowInventory(path);
        inventory.completeBootstrap([]);
        const published = Promise.withResolvers<void>();
        const staged = Promise.withResolvers<void>();
        const cleanupError = vi.fn();
        const enabling = inventory.writePolicy('new-follow', true, async () => {
            staged.resolve();
            await published.promise;
        }, cleanupError);
        try {
            await staged.promise;
            expect(createExternalSessionFollowInventory(path).capture().sessionIds).toEqual(['new-follow']);
            // A restore can still see attached_only while the enable is in flight.
            inventory.capture().prune(new Set(['new-follow']));
        } finally {
            published.resolve();
            await enabling;
        }
        expect(inventory.capture().sessionIds).toEqual(['new-follow']);
        await inventory.writePolicy('new-follow', false, async () => {}, cleanupError);
        expect(createExternalSessionFollowInventory(path).capture().sessionIds).toEqual([]);
        expect(cleanupError).not.toHaveBeenCalled();
    });
});

it('reuses committed page progress and performs no Home reads after reopening a completed migration', async () => {
    home.peek
        .mockResolvedValueOnce({ sessionIds: [], nextCursor: 'second-page' })
        .mockResolvedValueOnce({ sessionIds: [], nextCursor: null });
    home.batch.mockResolvedValue(new Map());
    const deps = {
        resolveSourceKeyOwner: async () => null,
        resolveHostedIdentityTag: async () => null,
    };
    await withTempDir('external-migration-completion-', async directory => {
        const path = join(directory, 'inventory.json');
        const run = () => runExternalSessionIdentityBackfill({
            credentials, machineId: 'machine', followInventory: createExternalSessionFollowInventory(path),
        }, deps);

        expect(await run()).toMatchObject({ status: 'completed', unresolved: [] });
        const checkpointReads = home.read.mock.calls.filter(([key]) => key === 'session-legacy-state:v1').length;
        const readsAfterCompletion = home.read.mock.calls.length;
        expect(await run()).toEqual({ status: 'already_complete' });

        expect({
            checkpointReads,
            inventoryReads: home.peek.mock.calls.length,
            readsOnRestart: home.read.mock.calls.length - readsAfterCompletion,
        }).toEqual({ checkpointReads: 1, inventoryReads: 2, readsOnRestart: 0 });
    });
});
