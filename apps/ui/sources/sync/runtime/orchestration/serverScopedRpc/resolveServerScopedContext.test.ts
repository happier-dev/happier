import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { getActiveServerSnapshot, setActiveServer } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerRuntimeAvailability, publishAppliedActiveServerSnapshot } from '../appliedActiveServerRuntime';
import { Encryption } from '@/sync/encryption/encryption';
import { resolveServerScopedContext } from './resolveServerScopedContext';

// Home selection, credentials, Account encryption and transport run through their real owners.
// Only HTTP and the Socket.IO SDK are replaced.
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const secretOf = (byte: number) => new Uint8Array(32).fill(byte);
const credentialsOf = (accountId: string, byte: number) => ({
    token: createAccountTokenForTests(accountId), secret: Buffer.from(secretOf(byte)).toString('base64url'),
});
const accountA = credentialsOf('account-a', 1);
const accountB = credentialsOf('account-b', 2);
const acquired: Awaited<ReturnType<typeof resolveServerScopedContext>>[] = [];
let homes: Awaited<ReturnType<typeof serveAccountHomes>>;

async function resolve(params: Parameters<typeof resolveServerScopedContext>[0]) {
    const context = await resolveServerScopedContext(params);
    acquired.push(context);
    return context;
}

describe('resolveServerScopedContext', () => {
    beforeEach(async () => {
        // A background read can outlive its case. With no Home open it gets a refusal and never the real network.
        vi.stubGlobal('fetch', async () => Response.json({ error: 'not_found' }, { status: 404 }));
        homes = await serveAccountHomes({ homes: [
            { key: 'b', serverUrl: 'https://server-b.example.test', accountId: 'account-b', accountMode: 'e2ee', credentials: accountB,
                encryptionCurrentness: () => createLegacyAccountEncryptionCurrentnessFixture({ secret: secretOf(2) }) },
            // The last Home is the focused one.
            { key: 'a', serverUrl: 'https://server-a.example.test', serverIdentityId: 'srv_server_a', accountId: 'account-a',
                accountMode: 'e2ee', credentials: accountA,
                encryptionCurrentness: () => createLegacyAccountEncryptionCurrentnessFixture({ secret: secretOf(1) }) },
        ], route: () => undefined });
    });

    afterEach(async () => {
        for (const context of acquired.splice(0)) if (context.scope === 'scoped') await context.release?.();
        await homes.dispose();
    });

    it('returns active scope when serverId is missing', async () => {
        await expect(resolve({ machineId: 'machine-1' }))
            .resolves.toEqual({ scope: 'active', machineId: 'machine-1', timeoutMs: 30_000 });
    });

    it('returns active scope when the target profile id aliases the active durable server identity', async () => {
        const { id, profileId } = homes.homes.a!;
        expect(profileId).not.toBe(id);
        await expect(resolve({ machineId: 'machine-1', serverId: profileId }))
            .resolves.toEqual({ scope: 'active', machineId: 'machine-1', timeoutMs: 30_000 });
    });

    it('uses scoped credentials for the applied Home while its direct runtime is unavailable during a staged switch', async () => {
        const applied = getActiveServerSnapshot();
        publishAppliedActiveServerRuntimeAvailability(false);
        await setActiveServer({ serverId: homes.homes.b!.id });
        publishAppliedActiveServerSnapshot(applied, false);

        const [appliedContext, stagedContext] = await Promise.all([
            resolve({ machineId: 'machine-a', serverId: homes.homes.a!.id }),
            resolve({ machineId: 'machine-b', serverId: homes.homes.b!.id }),
        ]);

        expect(appliedContext).toMatchObject({ scope: 'scoped', machineId: 'machine-a',
            targetServerId: homes.homes.a!.id, targetAccountId: 'account-a', token: accountA.token });
        expect(stagedContext).toMatchObject({ scope: 'scoped', machineId: 'machine-b', targetServerId: homes.homes.b!.id,
            targetServerUrl: 'https://server-b.example.test', targetAccountId: 'account-b', token: accountB.token });
    });

    it('returns scoped context with credentials and encryption when target differs from active server', async () => {
        const context = await resolve({ machineId: 'machine-1', serverId: homes.homes.b!.id, timeoutMs: 5_000 });
        expect(context).toMatchObject({ scope: 'scoped', machineId: 'machine-1', timeoutMs: 5_000,
            targetServerId: homes.homes.b!.id, targetServerUrl: 'https://server-b.example.test',
            runtimeOrigin: 'https://server-b.example.test', targetAccountId: 'account-b', credentials: accountB });
        if (context.scope !== 'scoped' || !context.encryption) throw new Error('Expected the other Home\'s Account encryption');
        // It opens a Machine key that was sealed for this Account.
        const key = new Uint8Array(32).fill(9);
        const sealed = await (await Encryption.create(secretOf(2))).encryptEncryptionKey(key, { suite: 'legacy', purpose: 'machine' });
        expect(await context.encryption.decryptEncryptionKey(Buffer.from(sealed).toString('base64'), { dataKeyPurpose: 'machine' })).toEqual(key);
    });

    it('can force scoped context for the active server', async () => {
        const context = await resolve({ machineId: 'machine-1', forceScoped: true, timeoutMs: 5_000 });
        expect(context).toMatchObject({ scope: 'scoped', machineId: 'machine-1', timeoutMs: 5_000,
            targetServerId: homes.homes.a!.id, targetServerUrl: 'https://server-a.example.test',
            targetAccountId: 'account-a', token: accountA.token });
        expect(context.scope === 'scoped' && context.encryption).toBeTruthy();
    });

    it('fails closed when scoped credentials belong to a different Account than requested', async () => {
        await expect(resolve({ machineId: 'machine-1', serverId: homes.homes.a!.id, accountId: 'account-b', forceScoped: true }))
            .rejects.toThrow('do not match requested Account');
    });
});
