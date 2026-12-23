import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { createBrokerTestDatabase } from './privateBroker.testFixture';

describe('private provision broker store', () => {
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
            providerId: 'e2b',
            e2bTemplateId: 'broker-funded-template',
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

            const first = await store.consumeProvision({
                brokerId, homeId, accountId, fundingGrantId, armId,
                automationId: 'automation-a', templateVersion: 4, triggerId: 'trigger-a',
                scheduledFor: occurrenceAt, leaseExpiresAt, operationId, digest: 'first-request', reservation,
            });
            expect(first).toMatchObject({
                kind: 'consumed',
                arm: { armId, fundingGrantId, serializedArm: JSON.stringify({ armId, private: 'broker-only' }) },
                fundingGrant: { fundingGrantId, billingAdjustmentKey: 'operator-grant-a', ...reservation },
                expiresAt: leaseExpiresAt,
            });

            await expect(store.readProvisionOperation({ brokerId, operationId })).resolves.toMatchObject({
                expiresAt: leaseExpiresAt,
                fundingGrant: { e2bTemplateId: reservation.e2bTemplateId },
            });

            // A lost broker response is the same already-admitted native operation, not a
            // fresh admission and not an absent pin. The effect owner can reconcile it with
            // the provider's existing managed-id idempotency boundary.
            await expect(store.consumeProvision({
                brokerId, homeId, accountId, fundingGrantId, armId,
                automationId: 'automation-a', templateVersion: 4, triggerId: 'trigger-a',
                scheduledFor: occurrenceAt, leaseExpiresAt, operationId, digest: 'first-request', reservation,
            })).resolves.toMatchObject({ kind: 'in_progress', arm: { armId }, fundingGrant: { fundingGrantId } });

            // A retry cannot substitute a different E2B template under the same signed
            // allocation identity: the broker-pinned catalog choice is part of admission.
            await expect(store.consumeProvision({
                brokerId, homeId, accountId, fundingGrantId, armId,
                automationId: 'automation-a', templateVersion: 4, triggerId: 'trigger-a',
                scheduledFor: occurrenceAt, leaseExpiresAt, operationId, digest: 'first-request',
                reservation: { ...reservation, e2bTemplateId: 'different-template' },
            })).resolves.toBeNull();

            // A public caller cannot turn the same signed once arm into a second provider spend.
            await expect(store.consumeProvision({
                brokerId, homeId, accountId, fundingGrantId, armId,
                automationId: 'automation-a', templateVersion: 4, triggerId: 'trigger-a',
                scheduledFor: occurrenceAt, leaseExpiresAt, operationId: randomUUID(), digest: 'competing-request', reservation,
            })).resolves.toBeNull();

            const receipt = { kind: 'bound', nativeResource: { sandboxId: 'sandbox-a' } };
            await store.settleProvision(operationId, receipt);
            await expect(store.readOutcome(operationId)).resolves.toEqual({ digest: 'first-request', result: receipt });

            // A lost response replays the durable receipt rather than issuing a new provider operation.
            await expect(store.consumeProvision({
                brokerId, homeId, accountId, fundingGrantId, armId,
                automationId: 'automation-a', templateVersion: 4, triggerId: 'trigger-a',
                scheduledFor: occurrenceAt, leaseExpiresAt, operationId, digest: 'first-request', reservation,
            })).resolves.toEqual({ kind: 'replay', result: receipt });

            // The durable receipt is scoped to the exact signed occurrence. Reusing an
            // operation id and digest cannot substitute a different scheduled Run.
            await expect(store.consumeProvision({
                brokerId, homeId, accountId, fundingGrantId, armId,
                automationId: 'automation-a', templateVersion: 4, triggerId: 'trigger-a',
                scheduledFor: occurrenceAt + 60_000, leaseExpiresAt, operationId, digest: 'first-request', reservation,
            })).resolves.toBeNull();

            // The grant is a one-reservation permit, not a private wallet/counter.
            await expect(store.consumeProvision({
                brokerId, homeId, accountId, fundingGrantId, armId,
                automationId: 'automation-a', templateVersion: 4, triggerId: 'trigger-a',
                scheduledFor: occurrenceAt + 60_000, leaseExpiresAt, operationId: randomUUID(), digest: 'second-occurrence', reservation,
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
        const reservation = { providerId: 'e2b', e2bTemplateId: 'broker-funded-template', resourceTier: 'standard_2vcpu_4gb', rateMicrosPerHour: 400_000,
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
                digest: 'withdrawn-arm', leaseExpiresAt: Date.UTC(2027, 0, 1, 0, 5), reservation })).resolves.toBeNull();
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
        const reservation = { providerId: 'e2b', e2bTemplateId: 'broker-funded-template', resourceTier: 'standard_2vcpu_4gb', rateMicrosPerHour: 400_000,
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
                leaseExpiresAt: Date.UTC(2027, 0, 1, 0, 5), reservation })).resolves.toMatchObject({ kind: 'consumed' });
            return { selector, operationId };
        };
        try {
            // The provider refused the create: nothing was allocated, and Home records the Machine confirmed-absent.
            const refused = await admit('refused');
            await store.recordNativeProvisionResult(refused.operationId, { kind: 'rejected', code: 'credential_unavailable' });
            // The create outcome is unconfirmed: a sandbox may exist, so the exact cleanup owner keeps the arm.
            const uncertain = await admit('uncertain');
            await store.recordNativeProvisionResult(uncertain.operationId, { kind: 'unknown',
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
