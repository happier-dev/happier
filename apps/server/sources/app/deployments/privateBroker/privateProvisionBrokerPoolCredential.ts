import type { PrivateBrokerCredentialBindingV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';

/**
 * This is a fixed broker-local E2B pool identity, not a Home-selected
 * credential scope. It authenticates the ciphertext to the one funded pool
 * that Family 4 is allowed to operate.
 */
export function privateProvisionBrokerE2bPoolCredentialBinding(brokerId: string): PrivateBrokerCredentialBindingV1 {
    return {
        brokerId,
        homeId: 'broker:private-provision',
        accountId: 'broker:private-provision',
        tenantId: 'happier',
        projectId: 'funded-e2b',
        resourceId: 'broker:private-provision:e2b-pool',
        resourceRevision: 1,
    };
}
