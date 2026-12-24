import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import type { HomeComputerLaunch } from '@/app/sandboxes/homeComputeProviders';

import { createBrokerTestDatabase } from './privateBroker.testFixture';

const entry = (provider: string) => ({ provider,
    launch: { provider: { pluginId: 'happier.machine.boat', localId: 'boat' }, schemaVersion: 1, choices: { at: provider } } }) as const;
const first = entry('first');

describe('private provision broker store', () => {
    it('gives a computer to another entry only after the first one refused it, and never twice', async () => {
        const storage = await createBrokerTestDatabase();
        const pool = new Pool({ connectionString: storage.url });
        const { connectPrivateProvisionBrokerStore } = await import('./privateProvisionBrokerStore');
        const store = await connectPrivateProvisionBrokerStore(pool);
        const reservation = { resourceTier: 'standard_2vcpu_4gb', rateMicrosPerHour: 400_000, maxLeaseSeconds: 3_600,
            reservedCredits: 1_000, maxSpendMicros: 400_000 } as const;
        const admit = async (name: string) => {
            const selector = { brokerId: 'private-broker', homeId: `srv_${'d'.repeat(32)}`, accountId: 'account-d', fundingGrantId: `funding-${name}`,
                armId: randomUUID(), automationId: `automation-${name}`, templateVersion: 1, triggerId: `trigger-${name}` } as const;
            await store.pinVerifiedEnrollment({ ...selector, wrappingKeyId: 'private-provision-key',
                wrappingPublicKey: 'broker-wrapping-key', accountSigningPublicKey: 'account-signing-key' });
            await store.pinOperatorFundingGrant({ ...selector, billingAdjustmentKey: `operator-grant-${name}`, ...reservation });
            await store.pinVerifiedArm({ ...selector, serializedArm: JSON.stringify({ name }) });
            const operationId = randomUUID();
            const scheduledFor = Date.now();
            const ask = (at: { provider: string; launch: HomeComputerLaunch | null }) => store.consumeProvision({ ...selector, scheduledFor,
                operationId, digest: name, leaseExpiresAt: Date.now() + 300_000, reservation, ...at });
            return { selector, operationId, ask };
        };
        const refusal = { kind: 'rejected', code: 'credential_unavailable' } as const;
        try {
            const { ask, operationId, selector } = await admit('moves');
            await expect(ask({ provider: 'first', launch: null }), 'nothing starts at an entry the Broker does not offer').resolves.toBeNull();
            await expect(ask(first)).resolves.toMatchObject({ kind: 'admitted', launch: first.launch });
            await expect(ask(entry('second')), 'the first entry has not answered').resolves.toBeNull();
            await store.recordNativeProvisionResult(operationId, 'first', refusal);
            const moved = await Promise.all([ask(entry('second')), ask(entry('third'))]);
            expect(moved.filter(Boolean)).toEqual([expect.objectContaining({ kind: 'admitted' })]);
            const at = moved[0] ? 'second' : 'third';
            await expect(store.recordNativeProvisionResult(operationId, 'first', refusal), 'an entry that was left has no say').rejects.toThrow();
            // A lost answer: from here on this entry may hold the computer, so its refusal frees nothing.
            await expect(ask(entry(at))).resolves.toMatchObject({ kind: 'admitted', nativeResult: { kind: 'unknown' } });
            await expect(store.recordNativeProvisionResult(operationId, at, refusal)).rejects.toThrow();
            await expect(ask(entry('fourth'))).resolves.toBeNull();
            await expect(store.readProvisionOperation({ brokerId: selector.brokerId, operationId })).resolves.toMatchObject(entry(at));
            // The operator took the entry off the list: what is there goes on with the launch it was made with.
            await expect(ask({ provider: at, launch: null })).resolves.toMatchObject({ kind: 'admitted', launch: entry(at).launch });

            const withdrawn = await admit('withdrawn');
            await withdrawn.ask(first);
            await store.recordNativeProvisionResult(withdrawn.operationId, 'first', refusal);
            await store.consumeWithdrawal(withdrawn.selector);
            await expect(withdrawn.ask(entry('second'))).resolves.toBeNull();
        } finally {
            await pool.end();
            await storage.close();
        }
    });

    it('consumes an operator-funded once allocation exactly once and preserves its native receipt', async () => {
        const storage = await createBrokerTestDatabase();
        const pool = new Pool({ connectionString: storage.url });
        const { connectPrivateProvisionBrokerStore } = await import('./privateProvisionBrokerStore');
        const admittedAt = Date.UTC(2027, 0, 1, 0, 0, 1);
        const store = await connectPrivateProvisionBrokerStore(pool, { now: () => admittedAt });
        const brokerId = 'private-broker';
        const homeId = `srv_${'a'.repeat(32)}`;
        const accountId = 'account-a';
        const fundingGrantId = 'funding-once-a';
        const armId = randomUUID();
        const occurrenceAt = Date.UTC(2027, 0, 1, 0, 0, 0);
        const operationId = randomUUID();
        const leaseExpiresAt = admittedAt + 90_000;
        const reservation = {
            resourceTier: 'standard_2vcpu_4gb',
            rateMicrosPerHour: 400_000,
            maxLeaseSeconds: 3_600,
            reservedCredits: 1_000,
            maxSpendMicros: 400_000,
        } as const;

        try {
            await store.pinVerifiedEnrollment({
                brokerId, homeId, accountId, fundingGrantId,
                wrappingKeyId: 'private-provision-key',
                wrappingPublicKey: 'broker-wrapping-key',
                accountSigningPublicKey: 'account-signing-key',
            });
            await store.pinOperatorFundingGrant({
                brokerId, homeId, accountId, fundingGrantId,
                billingAdjustmentKey: 'operator-grant-a',
                ...reservation,
            });
            await store.pinVerifiedArm({
                brokerId, homeId, accountId, fundingGrantId, armId,
                automationId: 'automation-a', templateVersion: 4, triggerId: 'trigger-a',
                serializedArm: JSON.stringify({ armId, private: 'broker-only' }),
            });

            const admitted = await store.consumeProvision({
                brokerId, homeId, accountId, fundingGrantId, armId,
                automationId: 'automation-a', templateVersion: 4, triggerId: 'trigger-a',
                scheduledFor: occurrenceAt, leaseExpiresAt, operationId, digest: 'first-request', reservation, ...first,
            });
            expect(admitted).toMatchObject({
                kind: 'admitted', launch: first.launch,
                fundingGrant: { fundingGrantId, billingAdjustmentKey: 'operator-grant-a', ...reservation },
                expiresAt: leaseExpiresAt,
            });

            await expect(store.readProvisionOperation({ brokerId, operationId })).resolves.toMatchObject({
                expiresAt: leaseExpiresAt,
                ...first,
            });

            // A lost broker response is the same already-admitted native operation, not a
            // fresh admission and not an absent pin. The effect owner can reconcile it with
            // the provider's existing managed-id idempotency boundary.
            await expect(store.consumeProvision({
                brokerId, homeId, accountId, fundingGrantId, armId,
                automationId: 'automation-a', templateVersion: 4, triggerId: 'trigger-a',
                scheduledFor: occurrenceAt, leaseExpiresAt, operationId, digest: 'first-request', reservation, ...first,
            })).resolves.toMatchObject({ kind: 'admitted', nativeResult: { kind: 'unknown' }, launch: first.launch, fundingGrant: { fundingGrantId } });

            // A public caller cannot turn the same signed once arm into a second provider spend.
            await expect(store.consumeProvision({
                brokerId, homeId, accountId, fundingGrantId, armId,
                automationId: 'automation-a', templateVersion: 4, triggerId: 'trigger-a',
                scheduledFor: occurrenceAt, leaseExpiresAt, operationId: randomUUID(), digest: 'competing-request', reservation, ...first,
            })).resolves.toBeNull();

            const nativeResult = { kind: 'bound' as const, resource: { contributionRef: first.launch.provider, schemaVersion: 1, value: { sandboxId: 'sandbox-a' } } };
            await store.recordNativeProvisionResult(operationId, 'first', nativeResult);
            const receipt = { nativeResult };
            await store.settleProvision(operationId, receipt);
            await expect(store.readOutcome(operationId)).resolves.toEqual({ digest: 'first-request', result: receipt });

            // A lost response replays the durable receipt rather than issuing a new provider operation.
            await expect(store.consumeProvision({
                brokerId, homeId, accountId, fundingGrantId, armId,
                automationId: 'automation-a', templateVersion: 4, triggerId: 'trigger-a',
                scheduledFor: occurrenceAt, leaseExpiresAt, operationId, digest: 'first-request', reservation, ...first,
            })).resolves.toEqual({ kind: 'replay', result: receipt });

            // The durable receipt is scoped to the exact signed occurrence. Reusing an
            // operation id and digest cannot substitute a different scheduled Run.
            await expect(store.consumeProvision({
                brokerId, homeId, accountId, fundingGrantId, armId,
                automationId: 'automation-a', templateVersion: 4, triggerId: 'trigger-a',
                scheduledFor: occurrenceAt + 60_000, leaseExpiresAt, operationId, digest: 'first-request', reservation, ...first,
            })).resolves.toBeNull();

            // The grant is a one-reservation permit, not a private wallet/counter.
            await expect(store.consumeProvision({
                brokerId, homeId, accountId, fundingGrantId, armId,
                automationId: 'automation-a', templateVersion: 4, triggerId: 'trigger-a',
                scheduledFor: occurrenceAt + 60_000, leaseExpiresAt, operationId: randomUUID(), digest: 'second-occurrence', reservation, ...first,
            })).resolves.toBeNull();
        } finally {
            await pool.end();
            await storage.close();
        }
    });

    it('withdraws an exact arm before the next provider admission and replays its durable receipt', async () => {
        const storage = await createBrokerTestDatabase();
        const pool = new Pool({ connectionString: storage.url });
        const sql = vi.spyOn(pool, 'query');
        const { connectPrivateProvisionBrokerStore } = await import('./privateProvisionBrokerStore');
        const store = await connectPrivateProvisionBrokerStore(pool);
        const brokerId = 'private-broker';
        const homeId = `srv_${'b'.repeat(32)}`;
        const accountId = 'account-b';
        const fundingGrantId = 'funding-once-b';
        const armId = randomUUID();
        const selector = { brokerId, homeId, accountId, fundingGrantId, armId,
            automationId: 'automation-b', templateVersion: 5, triggerId: 'trigger-b' } as const;
        const reservation = { resourceTier: 'standard_2vcpu_4gb', rateMicrosPerHour: 400_000,
            maxLeaseSeconds: 3_600, reservedCredits: 1_000, maxSpendMicros: 400_000 } as const;
        try {
            expect.soft(sql.mock.calls, 'one private schema bootstrap round trip').toHaveLength(1);
            sql.mockRestore();
            await store.pinVerifiedEnrollment({ ...selector, wrappingKeyId: 'private-provision-key',
                wrappingPublicKey: 'broker-wrapping-key', accountSigningPublicKey: 'account-signing-key' });
            await store.pinOperatorFundingGrant({ ...selector, billingAdjustmentKey: 'operator-grant-b', ...reservation });
            await store.pinVerifiedArm({ ...selector, serializedArm: JSON.stringify({ armId, private: 'broker-only' }) });

            await expect(store.consumeWithdrawal(selector)).resolves.toMatchObject({ kind: 'withdrawn', arm: { armId } });
            const receipt = { state: 'withdrawn', armId, receiptSignature: 'delegate-signed' };
            await store.settleWithdrawal({ brokerId, armId }, receipt);
            await expect(store.consumeWithdrawal(selector)).resolves.toEqual({ kind: 'replay', result: receipt });
            await expect(store.consumeProvision({ ...selector, scheduledFor: Date.UTC(2027, 0, 1), operationId: randomUUID(),
                digest: 'withdrawn-arm', leaseExpiresAt: Date.UTC(2027, 0, 1, 0, 5), reservation, ...first })).resolves.toBeNull();
        } finally {
            await pool.end();
            await storage.close();
        }
    });

    it('shreds on Account close every arm whose operations can no longer hold a provider resource', async () => {
        const storage = await createBrokerTestDatabase();
        const pool = new Pool({ connectionString: storage.url });
        const { connectPrivateProvisionBrokerStore } = await import('./privateProvisionBrokerStore');
        const store = await connectPrivateProvisionBrokerStore(pool);
        const brokerId = 'private-broker';
        const homeId = `srv_${'c'.repeat(32)}`;
        const accountId = 'account-c';
        const reservation = { resourceTier: 'standard_2vcpu_4gb', rateMicrosPerHour: 400_000,
            maxLeaseSeconds: 3_600, reservedCredits: 1_000, maxSpendMicros: 400_000 } as const;
        const admit = async (name: string) => {
            const selector = { brokerId, homeId, accountId, fundingGrantId: `funding-${name}`, armId: randomUUID(),
                automationId: `automation-${name}`, templateVersion: 1, triggerId: `trigger-${name}` } as const;
            await store.pinVerifiedEnrollment({ ...selector, wrappingKeyId: 'private-provision-key',
                wrappingPublicKey: 'broker-wrapping-key', accountSigningPublicKey: 'account-signing-key' });
            await store.pinOperatorFundingGrant({ ...selector, billingAdjustmentKey: `operator-grant-${name}`, ...reservation });
            await store.pinVerifiedArm({ ...selector, serializedArm: JSON.stringify({ armId: selector.armId, private: `sealed-${name}` }) });
            const operationId = randomUUID();
            await expect(store.consumeProvision({ ...selector, scheduledFor: Date.UTC(2027, 0, 1), operationId, digest: name,
                leaseExpiresAt: Date.UTC(2027, 0, 1, 0, 5), reservation, ...first })).resolves.toMatchObject({ kind: 'admitted' });
            return { selector, operationId };
        };
        try {
            // The provider refused the create: nothing was allocated, and Home records the Machine confirmed-absent.
            const refused = await admit('refused');
            await store.recordNativeProvisionResult(refused.operationId, 'first', { kind: 'rejected', code: 'credential_unavailable' });
            // The create outcome is unconfirmed: a sandbox may exist, so the exact cleanup owner keeps the arm.
            const uncertain = await admit('uncertain');
            await store.recordNativeProvisionResult(uncertain.operationId, 'first', { kind: 'unknown',
                recovery: { reference: 'sandbox-uncertain', reason: 'e2b_acquisition_unconfirmed' } });

            await store.closeAccountArms(homeId, accountId);

            const refusedArm = await store.readPinnedArm(refused.selector);
            expect.soft(refusedArm?.withdrawn, 'a provider-refused arm admits nothing after Account close').toBe(true);
            expect.soft(refusedArm?.arm.serializedArm, 'a provider-refused arm keeps no sealed content after Account close').toBe('');
            const uncertainArm = await store.readPinnedArm(uncertain.selector);
            expect(uncertainArm?.arm.serializedArm, 'an arm whose allocation may exist stays for its exact cleanup').toContain('sealed-uncertain');
        } finally {
            await pool.end();
            await storage.close();
        }
    });
});
