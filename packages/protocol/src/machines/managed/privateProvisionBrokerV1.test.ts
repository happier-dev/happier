import { describe, expect, it } from 'vitest';

import {
    PrivateProvisionBrokerLifecycleRequestV1Schema,
    PrivateProvisionBrokerLifecycleResultV1Schema,
    PrivateProvisionBrokerOperationCompletionAcceptedV1Schema,
    PrivateProvisionBrokerOperationCompletionV1Schema,
} from './privateProvisionBrokerV1.js';

describe('private provision broker protocol', () => {
    it('admits only the opaque Home bootstrap completion for an exact broker operation', () => {
        const completion = {
            v: 1,
            operation: 'managed.provision.complete',
            brokerId: 'private-broker',
            armId: 'arm-a',
            operationId: '0deaa1a9-7ad4-41d8-a113-669e34a90233',
            runId: 'run-a',
            managedId: '4ea89c44-895f-47a0-a30d-7dc1b67c1266',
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

    it('keeps Home lifecycle input to an exact pinned operation and exposes no early-delete authority', () => {
        const lifecycle = {
            v: 1,
            operation: 'managed.lifecycle',
            brokerId: 'private-broker',
            armId: 'arm-a',
            operationId: '0deaa1a9-7ad4-41d8-a113-669e34a90233',
            runId: 'run-a',
            managedId: '4ea89c44-895f-47a0-a30d-7dc1b67c1266',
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
        expect(PrivateProvisionBrokerLifecycleResultV1Schema.safeParse({
            state: 'cleanup_pending', reason: 'private_allocation_active',
        }).success).toBe(true);
        expect(PrivateProvisionBrokerLifecycleResultV1Schema.safeParse({
            state: 'cleanup_pending', reason: 'home_requested_delete',
        }).success).toBe(false);
        expect(PrivateProvisionBrokerOperationCompletionAcceptedV1Schema.safeParse({ state: 'completed' }).success).toBe(true);
    });
});
