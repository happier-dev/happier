import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { deriveAccountMlDsa65PublicKey } from '../../crypto/accountMlDsa65.js';
import { encodeBase64 } from '../../crypto/base64.js';
import {
    derivePrivateProvisionBrokerIdsV1,
    PrivateProvisionBrokerLifecycleRequestV1Schema,
    PrivateProvisionBrokerLifecycleResultV1Schema,
    PrivateProvisionBrokerOperationCompletionAcceptedV1Schema,
    PrivateProvisionBrokerOperationCompletionV1Schema,
    PrivateProvisionBrokerOperationRequestV1Schema,
    PrivateProvisionBrokerOperationResultV1Schema,
    signPrivateProvisionBrokerArmWithdrawalV1,
    verifyPrivateProvisionBrokerArmWithdrawalV1,
    type PrivateProvisionBrokerArmReferenceV1,
    type PrivateProvisionBrokerArmV1,
} from './privateProvisionBrokerV1.js';

describe('private provision broker protocol', () => {
    it('admits only the opaque Home bootstrap completion for an exact broker operation', () => {
        const completion = {
            v: 1,
            operation: 'managed.provision.complete',
            brokerId: 'private-broker',
            armId: 'arm-a',
            scheduledFor: 1,
            token: 'opaque-restricted-enrollment-token',
            intentRevision: 7,
        } as const;

        expect(PrivateProvisionBrokerOperationCompletionV1Schema.safeParse(completion).success).toBe(true);
        // The broker already retains and verifies the native receipt; Home may return
        // only its scoped bearer and the enrollment currentness revision.
        expect(PrivateProvisionBrokerOperationCompletionV1Schema.safeParse({
            ...completion,
            installationBinding: { substituted: true },
        }).success).toBe(false);
        expect(PrivateProvisionBrokerOperationCompletionV1Schema.safeParse({
            ...completion,
            homeId: 'home-selected-by-relay',
        }).success).toBe(false);
        expect(PrivateProvisionBrokerOperationCompletionV1Schema.safeParse({
            ...completion,
            token: '',
        }).success).toBe(false);
    });

    it('lets the Home name a provider entry and nothing about it, and hears only that nothing was made', () => {
        const request = { v: 1, operation: 'managed.provision', brokerId: 'private-broker', armId: 'arm-a', provider: 'first',
            scheduledFor: 1, leaseExpiresAt: 2 } as const;
        const { provider: _provider, ...withoutEntry } = request;
        expect(PrivateProvisionBrokerOperationRequestV1Schema.safeParse(request).success).toBe(true);
        for (const refused of [withoutEntry, { ...request, launch: { choices: {} } }, { ...request, key: 'k' }, { ...request, region: 'eu' }, { ...request, runId: 'run-a' },
            { ...withoutEntry, operation: 'managed.provision.funding' }]) {
            expect(PrivateProvisionBrokerOperationRequestV1Schema.safeParse(refused).success, JSON.stringify(refused)).toBe(false);
        }
        expect(PrivateProvisionBrokerOperationResultV1Schema.safeParse({ state: 'nothing_made', code: 'credential_unavailable' }).success).toBe(true);
    });

    it('keeps Home lifecycle input to an exact pinned operation and exposes no early-delete authority', () => {
        const lifecycle = {
            v: 1,
            operation: 'managed.lifecycle',
            brokerId: 'private-broker',
            armId: 'arm-a',
            scheduledFor: 1,
            intent: 'cleanup',
        } as const;

        expect(PrivateProvisionBrokerLifecycleRequestV1Schema.safeParse(lifecycle).success).toBe(true);
        expect(PrivateProvisionBrokerLifecycleRequestV1Schema.safeParse({
            ...lifecycle,
            nativeResource: { selectedBy: 'home' },
        }).success).toBe(false);
        expect(PrivateProvisionBrokerLifecycleRequestV1Schema.safeParse({
            ...lifecycle,
            intent: 'delete',
        }).success).toBe(false);
        // Only a renewal says until when there are hours, and it always does.
        expect(PrivateProvisionBrokerLifecycleRequestV1Schema.safeParse({ ...lifecycle, intent: 'renew', leaseExpiresAt: 2 }).success).toBe(true);
        expect(PrivateProvisionBrokerLifecycleRequestV1Schema.safeParse({ ...lifecycle, intent: 'renew' }).success).toBe(false);
        expect(PrivateProvisionBrokerLifecycleRequestV1Schema.safeParse({ ...lifecycle, intent: 'start', leaseExpiresAt: 2 }).success).toBe(false);
        expect(PrivateProvisionBrokerLifecycleResultV1Schema.safeParse({
            state: 'cleanup_pending', reason: 'private_allocation_active',
        }).success).toBe(true);
        expect(PrivateProvisionBrokerLifecycleResultV1Schema.safeParse({
            state: 'cleanup_pending', reason: 'home_requested_delete',
        }).success).toBe(false);
        expect(PrivateProvisionBrokerOperationCompletionAcceptedV1Schema.safeParse({ state: 'completed' }).success).toBe(true);
    });

    it('names the Run, the computer and the work of one due time once, so no second one can be asked for', () => {
        const form = { homeId: 'home-a', accountId: 'account-a', armId: 'arm-a' };
        const first = derivePrivateProvisionBrokerIdsV1(form, 1_000);
        expect(derivePrivateProvisionBrokerIdsV1({ ...form }, 1_000)).toEqual(first);
        const others = [first, derivePrivateProvisionBrokerIdsV1(form, 2_000), derivePrivateProvisionBrokerIdsV1({ ...form, armId: 'arm-b' }, 1_000)];
        expect(new Set(others.flatMap(ids => Object.values(ids))).size).toBe(9);
    });

    it('is turned off with the key kept in its own Workflow, and by nobody else', async () => {
        const seed = randomBytes(32);
        const withdrawalPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url');
        const scope = { v: 1, brokerId: 'broker-a', homeId: 'home-a', accountId: 'account-a', armId: 'arm-a',
            automationId: 'automation-a', templateVersion: 3, triggerId: 'trigger-a' as PrivateProvisionBrokerArmV1['triggerId'] } as const;
        const reference: PrivateProvisionBrokerArmReferenceV1 = { ...scope, delegatePublicKey: withdrawalPublicKey,
            withdrawalSigningSeed: encodeBase64(seed, 'base64url'), withdrawalPending: true };
        // The arm fields a withdrawal is held against; none of them is the Account's key.
        const arm = { ...scope, withdrawalPublicKey } as PrivateProvisionBrokerArmV1;

        const withdrawal = await signPrivateProvisionBrokerArmWithdrawalV1(reference, 5, randomBytes);
        expect(withdrawal).not.toHaveProperty('withdrawalSigningSeed');
        await expect(verifyPrivateProvisionBrokerArmWithdrawalV1(withdrawal, arm)).resolves.toBe(true);
        await expect(verifyPrivateProvisionBrokerArmWithdrawalV1(withdrawal, { ...arm, armId: 'arm-b' })).resolves.toBe(false);
        const stranger = await signPrivateProvisionBrokerArmWithdrawalV1(
            { ...reference, withdrawalSigningSeed: encodeBase64(randomBytes(32), 'base64url') }, 5, randomBytes);
        await expect(verifyPrivateProvisionBrokerArmWithdrawalV1(stranger, arm)).resolves.toBe(false);
    });
});
