import {
    openPrivateBrokerCredentialV1,
    type PrivateBrokerCredentialBindingV1,
    type PrivateBrokerCredentialEnvelopeV1,
} from '@happier-dev/protocol/crypto/xWingBoxV1';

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

export async function openPrivateProvisionBrokerE2bPoolCredential(
    key: Parameters<typeof openPrivateBrokerCredentialV1>[0],
    brokerId: string,
    credential: Readonly<{ envelope: PrivateBrokerCredentialEnvelopeV1 }> | undefined,
): Promise<string | null> {
    return credential
        ? openPrivateBrokerCredentialV1(key, privateProvisionBrokerE2bPoolCredentialBinding(brokerId), credential.envelope)
        : null;
}
