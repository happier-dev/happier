import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod/mini';

import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { verifyAccountPqCurrentBinding } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openPrivateBrokerCredentialV1, sealPrivateBrokerCredentialV1, type PrivateBrokerPublicKeyV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import { PrivateProvisionBrokerEnrollmentPackageV1Schema } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';

import { findSandboxResourceTierForSize, sandboxCreditsForAwakeSeconds } from '@/app/sandboxes/sandboxLedger';
import { privateProvisionBrokerE2bPoolCredentialBinding } from './privateProvisionBrokerPoolCredential';
import { connectPrivateProvisionBrokerStore } from './privateProvisionBrokerStore';

const instructionsSchema = z.strictObject({
    kind: z.literal('managed_provision'),
    homeId: DeploymentIdentifierV1Schema,
    accountId: DeploymentIdentifierV1Schema,
    fundingGrantId: DeploymentIdentifierV1Schema,
    billingAdjustmentKey: DeploymentIdentifierV1Schema,
    providerId: z.literal('e2b'),
    e2bTemplateId: z.string().check(z.minLength(1)),
    rateMicrosPerHour: DeploymentRevisionV1Schema,
    maxLeaseSeconds: DeploymentRevisionV1Schema,
    maxSpendMicros: DeploymentRevisionV1Schema,
    purchasedCredits: DeploymentRevisionV1Schema,
    accountRecoveryPublicKey: z.string(),
    enrollment: z.unknown(),
    homeConnectionDescriptor: HomeConnectionDescriptorV1Schema,
    e2bPoolToken: z.string().check(z.minLength(1)),
});

/** The private operator attests funding and the recovery locator independently of public Home. */
export async function pinPrivateProvisionBrokerFromOperator(pool: Pool, input: Readonly<{
    brokerId: string; key: PrivateBrokerPublicKeyV1 & Readonly<{ privateKey: Uint8Array }>; instructions: unknown;
    fetchProvider?: typeof fetch;
}>) {
    const instructions = instructionsSchema.parse(input.instructions);
    const { homeId, accountId, fundingGrantId, billingAdjustmentKey, providerId, e2bPoolToken, e2bTemplateId,
        maxLeaseSeconds, maxSpendMicros, purchasedCredits, rateMicrosPerHour } = instructions;
    if (instructions.homeConnectionDescriptor.homeServerIdentityId !== homeId) {
        throw new Error('Home connection descriptor targets another Home');
    }
    const proof = await verifyAccountPqCurrentBinding(instructions.enrollment, {
        homeId, accountId, ed25519Pk: instructions.accountRecoveryPublicKey,
    });
    if (!proof) throw new Error('Invalid broker Account enrollment proof');
    // The sandbox inherits the template's size, so the template decides the billed tier.
    const { readE2bTemplateSize } = await import('@happier-dev/plugins-machine-e2b');
    const templateSize = await readE2bTemplateSize({ token: e2bPoolToken, templateId: e2bTemplateId,
        fetch: input.fetchProvider ?? globalThis.fetch });
    if (!templateSize) throw new Error('E2B template is not in the pool team');
    const resourceTier = findSandboxResourceTierForSize({ cpuCores: templateSize.cpuCount, memoryMB: templateSize.memoryMB });
    if (!resourceTier) throw new Error('E2B template size matches no hosted compute tier');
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
        ...scope, v: 1, accountSigningPublicKey, wrappingKey: { keyId, publicKey: wrappingPublicKey },
    });
    const store = await connectPrivateProvisionBrokerStore(pool);
    // The pool credential is settled first, so a refused pin leaves no enrollment or funding records.
    const binding = privateProvisionBrokerE2bPoolCredentialBinding(input.brokerId);
    const existing = await store.readProviderCredential(input.brokerId, 'e2b');
    if (existing) {
        const pinned = await openPrivateBrokerCredentialV1(input.key, binding, existing.envelope);
        if (pinned !== e2bPoolToken) throw new Error('E2B pool credential conflicts with the broker pin');
    } else {
        const envelope = await sealPrivateBrokerCredentialV1(input.key, binding, e2bPoolToken, randomBytes);
        if (!await store.pinProviderCredential({ brokerId: input.brokerId, providerId: 'e2b', envelope })) {
            const pinned = await store.readProviderCredential(input.brokerId, 'e2b');
            if (!pinned || await openPrivateBrokerCredentialV1(input.key, binding, pinned.envelope) !== e2bPoolToken) {
                throw new Error('E2B pool credential conflicts with the broker pin');
            }
        }
    }
    if (!await store.pinVerifiedEnrollment({ ...scope, accountSigningPublicKey, wrappingKeyId: keyId, wrappingPublicKey })) {
        throw new Error('Account enrollment conflicts with the broker pin');
    }
    if (!await store.pinOperatorFundingGrant({ ...scope, billingAdjustmentKey, providerId, e2bTemplateId, resourceTier,
        rateMicrosPerHour, maxLeaseSeconds, reservedCredits, maxSpendMicros })) {
        throw new Error('Funding reservation conflicts with the broker pin');
    }
    if (!await store.pinHomeConnectionDescriptor({ brokerId: input.brokerId, homeId, fundingGrantId,
        descriptor: instructions.homeConnectionDescriptor })) {
        throw new Error('Home connection descriptor conflicts with the broker pin');
    }
    return packageForInstaller;
}
