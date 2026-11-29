import { join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { V2SessionRecordSchema } from '@happier-dev/protocol';

import { encodeBase64, encrypt } from '@/api/encryption';
import { withTempDir } from '@/testkit/fs/tempDir';
import { runExternalSessionIdentityBackfill } from '../linking/externalSessionIdentityBackfill';
import { resetExternalSessionIdentityBackfillMemoForTests } from '../linking/externalSessionIdentity';
import { createExternalSessionFollowInventory } from './externalSessionFollowInventory';

const home = vi.hoisted(() => ({
    fetchSessionsPage: vi.fn(),
    completedIdentity: null as unknown,
}));

vi.mock('@/session/transport/http/sessionsHttp', async (load) => ({
    ...await load<typeof import('@/session/transport/http/sessionsHttp')>(),
    fetchSessionsPage: home.fetchSessionsPage,
}));
vi.mock('@/api/client/accountKvJsonTransport', () => ({
    createCliAccountKvJsonTransport: () => ({
        read: async () => ({ value: home.completedIdentity, version: 0 }),
        compareAndSet: async (value: unknown) => {
            home.completedIdentity = value;
            return { success: true, value, version: 1 };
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
    home.fetchSessionsPage.mockReset();
    home.completedIdentity = null;
    resetExternalSessionIdentityBackfillMemoForTests();
});

it.each([false, true])('bootstraps encrypted 0.2 opted-in ids once when identity completion already exists = %s', async (identityComplete) => {
    if (identityComplete) home.completedIdentity = { v: 1, completedAtMs: 1 };
    home.fetchSessionsPage.mockImplementation(async ({ archivedOnly }: { archivedOnly: boolean }) => ({
        sessions: archivedOnly ? [] : [
            predecessorSession('legacy-follow', 'my-machine', true),
            predecessorSession('legacy-disabled', 'my-machine', false),
            predecessorSession('legacy-other-machine', 'other-machine', true),
        ],
        hasNext: false,
        nextCursor: null,
    }));
    const deps = {
        resolveSourceKeyOwner: async () => null,
        resolveHostedIdentityTag: async () => null,
    };
    await withTempDir('external-follow-bootstrap-', async (directory) => {
        const path = join(directory, 'inventory.json');
        await runExternalSessionIdentityBackfill({
            credentials, machineId: 'my-machine', followInventory: createExternalSessionFollowInventory(path),
        }, deps);
        const reopened = createExternalSessionFollowInventory(path);
        expect(reopened.capture().sessionIds).toEqual(['legacy-follow']);
        await expect(runExternalSessionIdentityBackfill({
            credentials, machineId: 'my-machine', followInventory: reopened,
        }, deps)).resolves.toEqual({ status: 'already_complete' });
        expect(home.fetchSessionsPage).toHaveBeenCalledTimes(2);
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
