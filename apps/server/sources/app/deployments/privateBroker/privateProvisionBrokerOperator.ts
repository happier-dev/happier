import type { Pool } from 'pg';
import { z } from 'zod/mini';

import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { verifyAccountPqCurrentBinding } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { PrivateBrokerPublicKeyV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import { HomeComputeSizeV1Schema } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { PrivateProvisionBrokerEnrollmentPackageV1Schema } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';

import { resolveSandboxResourceTier, sandboxCreditsForAwakeSeconds } from '@/app/sandboxes/sandboxLedger';
import { connectPrivateProvisionBrokerStore } from './privateProvisionBrokerStore';

const instructionsSchema = z.strictObject({
    kind: z.literal('managed_provision'),
    homeId: DeploymentIdentifierV1Schema,
    accountId: DeploymentIdentifierV1Schema,
    fundingGrantId: DeploymentIdentifierV1Schema,
    billingAdjustmentKey: DeploymentIdentifierV1Schema,
    /** One of the Home's sizes. The computer may come from any entry of the Broker's provider list. */
    size: HomeComputeSizeV1Schema,
    rateMicrosPerHour: DeploymentRevisionV1Schema,
    maxLeaseSeconds: DeploymentRevisionV1Schema,
    maxSpendMicros: DeploymentRevisionV1Schema,
    purchasedCredits: DeploymentRevisionV1Schema,
    accountRecoveryPublicKey: z.string(),
    enrollment: z.unknown(),
    homeConnectionDescriptor: HomeConnectionDescriptorV1Schema,
});

/** The private operator attests funding and the recovery locator independently of public Home. */
export async function pinPrivateProvisionBrokerFromOperator(pool: Pool, input: Readonly<{
    brokerId: string; key: PrivateBrokerPublicKeyV1 & Readonly<{ privateKey: Uint8Array }>; instructions: unknown;
}>) {
    const instructions = instructionsSchema.parse(input.instructions);
    const { homeId, accountId, fundingGrantId, billingAdjustmentKey, size,
        maxLeaseSeconds, maxSpendMicros, purchasedCredits, rateMicrosPerHour } = instructions;
    if (instructions.homeConnectionDescriptor.homeServerIdentityId !== homeId) {
        throw new Error('Home connection descriptor targets another Home');
    }
    const proof = await verifyAccountPqCurrentBinding(instructions.enrollment, {
        homeId, accountId, ed25519Pk: instructions.accountRecoveryPublicKey,
    });
    if (!proof) throw new Error('Invalid broker Account enrollment proof');
    const resourceTier = resolveSandboxResourceTier(size);
    const reservedCredits = sandboxCreditsForAwakeSeconds(maxLeaseSeconds, resourceTier);
    if (!Number.isSafeInteger(reservedCredits) || reservedCredits > purchasedCredits
        || BigInt(rateMicrosPerHour) * BigInt(maxLeaseSeconds) > BigInt(maxSpendMicros) * 3_600n) {
        throw new Error('Funding reservation does not cover the planned allocation');
    }

    const scope = { brokerId: input.brokerId, homeId, accountId, fundingGrantId };
    const accountSigningPublicKey = proof.binding.mlDsa65Pk;
    const { keyId, publicKey } = input.key;
    const wrappingPublicKey = encodeBase64(publicKey, 'base64url');
    const packageForInstaller = PrivateProvisionBrokerEnrollmentPackageV1Schema.parse({
        ...scope, v: 1, accountSigningPublicKey, wrappingKey: { keyId, publicKey: wrappingPublicKey }, maxLeaseSeconds,
    });
    const store = await connectPrivateProvisionBrokerStore(pool);
    if (!await store.pinVerifiedEnrollment({ ...scope, accountSigningPublicKey, wrappingKeyId: keyId, wrappingPublicKey })) {
        throw new Error('Account enrollment conflicts with the broker pin');
    }
    if (!await store.pinOperatorFundingGrant({ ...scope, billingAdjustmentKey, resourceTier,
        rateMicrosPerHour, maxLeaseSeconds, reservedCredits, maxSpendMicros })) {
        throw new Error('Funding reservation conflicts with the broker pin');
    }
    if (!await store.pinHomeConnectionDescriptor({ brokerId: input.brokerId, homeId, fundingGrantId,
        descriptor: instructions.homeConnectionDescriptor })) {
        throw new Error('Home connection descriptor conflicts with the broker pin');
    }
    return packageForInstaller;
}
