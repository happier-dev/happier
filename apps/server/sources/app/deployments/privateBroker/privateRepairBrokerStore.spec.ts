import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterEach, describe, expect, it } from 'vitest';

import type { PrivateRepairBrokerBinding } from './privateRepairBrokerStore';
import { createBrokerTestDatabase } from './privateBroker.testFixture';

const brokerId = 'private-broker';
const homeId = 'srv_home';
const accountId = 'account-a';
const machineId = 'machine-a';
const installationId = 'installation-a';

function binding(input: Readonly<{
    bindingId: string;
    credentialRevision?: number;
    hostKey?: string;
    repairPublicKey?: string;
}>): PrivateRepairBrokerBinding {
    const credentialRevision = input.credentialRevision ?? 1;
    const target = {
        address: 'repair.example.test',
        port: 2202,
        hostKey: input.hostKey ?? 'ssh-ed25519 Zml4dHVyZS1ob3N0LWtleQ==',
    };
    return {
        bindingId: input.bindingId,
        brokerId,
        homeId,
        accountId,
        machineId,
        installationId,
        credentialRevision,
        accountSigningPublicKey: 'pinned-account-key',
        installationPublicKey: 'pinned-installation-key',
        enrollment: {
            v: 1,
            brokerId,
            bindingId: input.bindingId,
            homeId,
            accountId,
            machineId,
            installationId,
            credentialRevision,
            proofLifetimeMs: 60_000,
            repairPublicKey: input.repairPublicKey ?? 'ssh-ed25519 Zml4dHVyZS1yZXBhaXIta2V5',
            repairTarget: target,
            dispatchKeyId: 'repair-dispatch-1',
            brokerDispatchPublicKey: 'A'.repeat(43),
            signature: 'A'.repeat(86),
        },
        target,
    };
}

describe('private repair broker occurrence store', () => {
    const closers: Array<() => Promise<void>> = [];

    afterEach(async () => {
        await Promise.all(closers.splice(0).map(close => close()));
    });

    async function createStore() {
        const database = await createBrokerTestDatabase();
        // The deterministic PGlite protocol fixture owns one connection for its
        // lifetime, so concurrent callers must share this single real SQL client.
        const pool = new Pool({ connectionString: database.url, max: 1 });
        const { connectPrivateRepairBrokerStore } = await import('./privateRepairBrokerStore');
        const store = await connectPrivateRepairBrokerStore(pool);
        closers.push(async () => {
            await pool.end();
            await database.close();
        });
        return store;
    }

    it('spends a signed occurrence before either competing transport can dispatch it', async () => {
        const store = await createStore();
        const bindingId = randomUUID();
        const occurrenceStartDate = '2026-12-11';
        await expect(store.pin(binding({ bindingId }))).resolves.toBe('pinned');
        await expect(store.activate({ bindingId, credentialRevision: 1 })).resolves.toBe(true);

        const [live, ssh] = await Promise.all([
            store.consume({ bindingId, credentialRevision: 1, occurrenceStartDate, operationId: randomUUID(), digest: 'signed-live' }),
            store.consume({ bindingId, credentialRevision: 1, occurrenceStartDate, operationId: randomUUID(), digest: 'signed-ssh' }),
        ]);
        const consumed = [live, ssh].filter((result): result is Extract<typeof result, { kind: 'consumed' }> => result.kind === 'consumed');
        expect(consumed).toHaveLength(1);
        expect([live, ssh].find(result => result.kind !== 'consumed')).toMatchObject({ kind: 'conflict' });

        const winner = consumed[0]!;
        await store.settle({ bindingId, occurrenceStartDate, result: { ok: true, path: 'daemon_reboot' } });
        await expect(store.consume({ bindingId, credentialRevision: 1, occurrenceStartDate, operationId: winner.operationId, digest: winner.digest }))
            .resolves.toEqual({ kind: 'settled', result: { ok: true, path: 'daemon_reboot' } });
    });

    it('retains an uncertain spent occurrence after a response is lost and refuses an old pin after rotation', async () => {
        const store = await createStore();
        const bindingId = randomUUID();
        const occurrenceStartDate = '2026-12-11';
        await store.pin(binding({ bindingId }));
        await store.activate({ bindingId, credentialRevision: 1 });
        const operationId = randomUUID();
        const first = await store.consume({ bindingId, credentialRevision: 1, occurrenceStartDate, operationId, digest: 'signed-occurrence' });
        expect(first).toMatchObject({ kind: 'consumed' });
        await expect(store.consume({ bindingId, credentialRevision: 1, occurrenceStartDate, operationId, digest: 'signed-occurrence' }))
            .resolves.toEqual({ kind: 'uncertain' });

        const keyRemovalCheckId = randomUUID();
        await store.beginWithdrawal({ bindingId, credentialRevision: 1, keyRemovalCheckId });
        await store.setCleanupResult({ bindingId, keyRemovalCheckId, result: { kind: 'removed' } });
        await expect(store.enroll(binding({ bindingId, credentialRevision: 2,
            hostKey: 'ssh-ed25519 Zml4dHVyZS1yb3RhdGVkLWhvc3Qta2V5' }))).resolves.toBe('rotated');
        await expect(store.consume({ bindingId, credentialRevision: 1, occurrenceStartDate: '2026-12-18', operationId: randomUUID(), digest: 'old-pin' }))
            .resolves.toEqual({ kind: 'unavailable' });
    });

    it('refuses a delayed withdrawal after rotation and preserves the current removal check', async () => {
        const store = await createStore();
        const bindingId = randomUUID();
        const staleWithdrawal = { bindingId, credentialRevision: 1, keyRemovalCheckId: randomUUID() };
        await store.pin(binding({ bindingId }));
        await store.beginWithdrawal(staleWithdrawal);
        await store.setCleanupResult({ bindingId, keyRemovalCheckId: staleWithdrawal.keyRemovalCheckId,
            result: { kind: 'removed' } });
        await expect(store.enroll(binding({ bindingId, credentialRevision: 2 }))).resolves.toBe('rotated');
        await expect(store.activate({ bindingId, credentialRevision: 2 })).resolves.toBe(true);

        await expect(store.beginWithdrawal(staleWithdrawal)).resolves.toBeUndefined();
        await expect(store.consume({ bindingId, credentialRevision: 2, occurrenceStartDate: '2026-12-18',
            operationId: randomUUID(), digest: 'current-pin' })).resolves.toMatchObject({ kind: 'consumed' });

        const currentWithdrawal = { bindingId, credentialRevision: 2, keyRemovalCheckId: randomUUID() };
        await expect(store.beginWithdrawal(currentWithdrawal)).resolves.toMatchObject({ began: true });
        await expect(store.beginWithdrawal(staleWithdrawal)).resolves.toBeUndefined();
        await expect(store.read(bindingId)).resolves.toMatchObject({ credentialRevision: 2,
            cleanupCheckId: currentWithdrawal.keyRemovalCheckId, cleanupResult: { kind: 'pending' } });
    });

    it('never overwrites a possibly installed repair key until owner withdrawal has a signed removal result', async () => {
        const store = await createStore();
        const bindingId = randomUUID();
        const old = binding({ bindingId, repairPublicKey: 'ssh-ed25519 old-repair-key' });
        const replacement = binding({
            bindingId,
            credentialRevision: 2,
            repairPublicKey: 'ssh-ed25519 replacement-repair-key',
        });
        await expect(store.pin(old)).resolves.toBe('pinned');
        await expect(store.activate({ bindingId, credentialRevision: 1 })).resolves.toBe(true);

        await expect(store.enroll(replacement)).resolves.toBe('conflict');
        await expect(store.read(bindingId)).resolves.toMatchObject({
            credentialRevision: 1,
            enrollment: { repairPublicKey: 'ssh-ed25519 old-repair-key' },
            activated: true,
            withdrawn: false,
        });

        const keyRemovalCheckId = randomUUID();
        await store.beginWithdrawal({ bindingId, credentialRevision: 1, keyRemovalCheckId });
        await expect(store.enroll(replacement)).resolves.toBe('conflict');
        await store.setCleanupResult({ bindingId, keyRemovalCheckId, result: { kind: 'removed' } });
        await expect(store.read(bindingId)).resolves.toMatchObject({
            credentialRevision: 1,
            withdrawn: true,
            cleanupResult: { kind: 'removed' },
            enrollment: { repairPublicKey: 'ssh-ed25519 old-repair-key' },
        });

        await expect(store.enroll(replacement)).resolves.toBe('rotated');
        await expect(store.read(bindingId)).resolves.toMatchObject({
            credentialRevision: 2,
            enrollment: { repairPublicKey: 'ssh-ed25519 replacement-repair-key' },
            activated: false,
            withdrawn: false,
            cleanupResult: null,
            cleanupCheckId: null,
        });
    });

    it('refuses a second active operator binding for one machine and preserves the original occurrence namespace across rotation', async () => {
        const store = await createStore();
        const bindingId = randomUUID();
        await expect(store.pin(binding({ bindingId }))).resolves.toBe('pinned');
        await expect(store.pin(binding({ bindingId: randomUUID() }))).resolves.toBe('conflict');
        await store.activate({ bindingId, credentialRevision: 1 });

        const occurrenceStartDate = '2026-12-11';
        const first = await store.consume({ bindingId, credentialRevision: 1,
            occurrenceStartDate, operationId: randomUUID(), digest: 'first-occurrence' });
        expect(first).toMatchObject({ kind: 'consumed' });
        const keyRemovalCheckId = randomUUID();
        await store.beginWithdrawal({ bindingId, credentialRevision: 1, keyRemovalCheckId });
        await store.setCleanupResult({ bindingId, keyRemovalCheckId, result: { kind: 'removed' } });
        await expect(store.enroll(binding({ bindingId, credentialRevision: 2,
            hostKey: 'ssh-ed25519 Zml4dHVyZS1yb3RhdGVkLWhvc3Qta2V5' }))).resolves.toBe('rotated');
        await store.activate({ bindingId, credentialRevision: 2 });
        await expect(store.consume({ bindingId, credentialRevision: 2,
            occurrenceStartDate, operationId: randomUUID(), digest: 'replacement-occurrence' }))
            .resolves.toEqual({ kind: 'conflict' });
    });

    it('requires a verified setup activation and keeps remote cleanup pending after withdrawal', async () => {
        const store = await createStore();
        const bindingId = randomUUID();
        await store.pin(binding({ bindingId }));
        await expect(store.consume({ bindingId, credentialRevision: 1, occurrenceStartDate: '2026-12-11',
            operationId: randomUUID(), digest: 'before-setup' })).resolves.toEqual({ kind: 'unavailable' });

        await expect(store.activate({ bindingId, credentialRevision: 1 })).resolves.toBe(true);
        const keyRemovalCheckId = randomUUID();
        const withdrawn = await store.beginWithdrawal({ bindingId, credentialRevision: 1, keyRemovalCheckId });
        expect(withdrawn).toMatchObject({ began: true, binding: {
            withdrawn: true, cleanupResult: { kind: 'pending' }, cleanupCheckId: keyRemovalCheckId,
        } });
        await expect(store.consume({ bindingId, credentialRevision: 1, occurrenceStartDate: '2026-12-11',
            operationId: randomUUID(), digest: 'after-withdrawal' })).resolves.toEqual({ kind: 'unavailable' });
        await expect(store.beginWithdrawal({ bindingId, credentialRevision: 1, keyRemovalCheckId })).resolves.toMatchObject({ began: false,
            binding: { withdrawn: true, cleanupResult: { kind: 'pending' } } });
    });

    it('never gives a withdrawn scope a second binding namespace and preserves an already admitted replay', async () => {
        const store = await createStore();
        const bindingId = randomUUID();
        const occurrenceStartDate = '2026-12-11';
        await store.pin(binding({ bindingId }));
        await store.activate({ bindingId, credentialRevision: 1 });
        const operationId = randomUUID();
        const consumed = await store.consume({ bindingId, credentialRevision: 1, occurrenceStartDate,
            operationId, digest: 'in-flight-before-withdrawal' });
        expect(consumed).toMatchObject({ kind: 'consumed' });
        await store.settle({ bindingId, occurrenceStartDate, result: { ok: true, path: 'daemon_reboot' } });
        await store.beginWithdrawal({ bindingId, credentialRevision: 1, keyRemovalCheckId: randomUUID() });

        await expect(store.pin(binding({ bindingId: randomUUID() }))).resolves.toBe('conflict');
        await expect(store.consume({ bindingId, credentialRevision: 1, occurrenceStartDate,
            operationId, digest: 'in-flight-before-withdrawal' })).resolves.toEqual({
            kind: 'settled', result: { ok: true, path: 'daemon_reboot' },
        });
    });

    it('settles withdrawal cleanup only for the current signed absence check', async () => {
        const store = await createStore();
        const bindingId = randomUUID();
        const firstCheckId = randomUUID();
        const currentCheckId = randomUUID();
        await store.pin(binding({ bindingId }));

        await store.beginWithdrawal({ bindingId, credentialRevision: 1, keyRemovalCheckId: firstCheckId });
        await store.beginWithdrawal({ bindingId, credentialRevision: 1, keyRemovalCheckId: currentCheckId });

        await expect(store.setCleanupResult({ bindingId, keyRemovalCheckId: firstCheckId,
            result: { kind: 'removed', receipt: { from: 'stale-check' } } })).resolves.toBeUndefined();
        await expect(store.read(bindingId)).resolves.toMatchObject({
            cleanupCheckId: currentCheckId,
            cleanupResult: { kind: 'pending' },
        });
        await expect(store.setCleanupResult({ bindingId, keyRemovalCheckId: currentCheckId,
            result: { kind: 'removed', receipt: { from: 'current-check' } } })).resolves.toMatchObject({
                cleanupCheckId: currentCheckId,
                cleanupResult: { kind: 'removed', receipt: { from: 'current-check' } },
            });
    });
});
