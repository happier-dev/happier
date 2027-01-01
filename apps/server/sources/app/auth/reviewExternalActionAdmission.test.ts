import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readRestrictedRequesterAccountRefusalV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { verifyRestrictedSpawnSessionRecipientV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { readSessionStartOnMachine } from '@/app/machines/machineAccess';
import { installedSessionExternalActionStorage as storage } from '../api/testkit/installedSessionExternalActionStorage';
import { auth } from './auth';

// Keep Home signing and the caller's recipient verification real.
vi.mock('@/storage/db', async importOriginal => ({
    ...await importOriginal<typeof import('@/storage/db')>(),
    db: (await import('../api/testkit/installedSessionExternalActionStorage')).installedSessionExternalActionStorage.db,
}));

describe('Home admission for an encrypted guest Review', () => {
    beforeAll(async () => {
        vi.stubEnv('HANDY_MASTER_SECRET', 'review-admission-test-secret');
        vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
        vi.stubEnv('AUTH_REQUIRED_LOGIN_PROVIDERS', '');
        storage.otherAccount.encryptionMode = 'e2ee';
        await auth.init();
    });
    afterAll(() => {
        storage.otherAccount.encryptionMode = 'plain';
        vi.unstubAllEnvs();
    });

    async function signReview(accessClass: 'full' | 'restricted', effectiveAccessClass = accessClass) {
        const { id: actorAccountId, tokenEpoch } = storage.otherAccount;
        const { accountId: custodianAccountId, machineId, installationId } = storage.state;
        const machine = { actorAccountId, custodianAccountId, machineId, installationId };
        const authorization = await auth.mintExternalActionExecutionAuthorization({
            serverIdentityId: 'srv_review_admission', actionId: REVIEW_START_ACTION_ID_V1,
            accountId: actorAccountId, authentication: { kind: 'account', tokenEpoch },
            admittedMachineRole: 'use', machineId, accountEncryptionMode: 'e2ee',
            requestId: 'guest-review', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId },
            restrictedReviewStartCodec: true,
        }, {
            httpMintSelection: { ...machine, accountMode: 'e2ee', accessClass, effectiveAccessClass },
            managedMachineAdmission: { ...machine, role: 'use', encryptionMode: 'e2ee', requesterStart: {
                effectiveAccessClass,
                placement: readSessionStartOnMachine({ requesterAccountId: actorAccountId, custodianAccountId,
                    effectiveAccessClass, installationAccessClass: accessClass, postQuantumRequester: true,
                    bringsSignIn: true, madeForOneRun: false }),
            } },
        });
        const binding = await auth.verifyExternalActionExecutionAuthorization(authorization.token);
        if (!binding) throw new Error('Expected the signed Review admission');
        const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(4));
        const installation = { installationId, accessClass,
            installationMlDsa65PublicKey: Buffer.alloc(32, 3).toString('base64url'),
            installationXWingPublicKey: Buffer.from(recipient.publicKey).toString('base64url') };
        return { binding, installation };
    }

    it('lets a guest seal a Review to a Full installation without sharing their account sign-in', async () => {
        const admission = await signReview('full');
        await expect(verifyRestrictedSpawnSessionRecipientV1(admission)).resolves.not.toBeNull();
        expect(admission.binding.restrictedTarget).toBeUndefined();
        expect(admission.binding.restrictedReviewStartCodec).toBe(true);
        expect(readRestrictedRequesterAccountRefusalV1(admission.binding, 'forwarded_context')).toBeNull();
        expect(readRestrictedRequesterAccountRefusalV1(admission.binding, 'account_credentials')).not.toBeNull();
    });

    it.each([
        ['a Restricted installation', 'restricted', 'restricted'],
        ['a Restricted share', 'full', 'restricted'],
    ] as const)('requires a signed installation binding for %s', async (_placement, accessClass, effectiveAccessClass) => {
        const admission = await signReview(accessClass, effectiveAccessClass);
        expect(admission.binding.restrictedTarget).toBe(true);
        await expect(verifyRestrictedSpawnSessionRecipientV1(admission)).resolves.toBeNull();
    });
});
