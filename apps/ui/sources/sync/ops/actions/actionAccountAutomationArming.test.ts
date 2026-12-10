import { describe, expect, it, vi } from 'vitest';
import { enrollAccountFromRecoverySecretV1, type AccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import {
    attestTeamControllerArmingKeyV1, verifyRestrictedArmingDelegationV1,
    type TeamControllerArmingScopeV1,
} from '@happier-dev/protocol/deployments/machineSecretGrantV1';

import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { signScopedAutomationArmingDelegation } from './actionAccountAutomationArming';

const entropy = vi.hoisted(() => vi.fn((length: number) => new Uint8Array(length).fill(91)));
vi.mock('@/platform/cryptoRandom', () => ({ getRandomBytes: entropy }));

const homeId = 'srv_arm-test';
const accountId = 'author';
const recoverySecret = new Uint8Array(32).fill(23);
const randomBytes = (length: number) => new Uint8Array(length).fill(41);

async function fixture() {
    const ed25519Pk = encodeBase64(deriveEd25519KeyPair(recoverySecret).publicKey, 'base64url');
    const facts = { homeId, accountId, ed25519Pk, predecessorInstallations: [] };
    let requesterBinding: AccountPqEnrollmentV1 | undefined;
    await enrollAccountFromRecoverySecretV1({
        homeId, accountId, recoverySecret, randomBytes, credentialIsCurrent: async () => true,
        mutate: async request => {
            if (request.operation === 'prepare_pq_enrollment') return { status: 'ready', ...facts };
            const { operation: _operation, mlDsa65Pk, xWingDraft11Pk, ...proofs } = request;
            requesterBinding = { binding: { v: 1, ...facts, mlDsa65Pk, xWingDraft11Pk }, ...proofs };
            return { status: 'enrolled', enrollment: requesterBinding };
        },
    });
    if (!requesterBinding) throw new Error('Expected the Account enrollment fixture to produce a signed binding');
    const authority = { homeId, accountId, isCurrent: () => true,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(recoverySecret, 'base64url') } };
    const expectedScope = {
        homeId, accountId, automationId: 'auto_00000000000000000000000000', templateVersion: 4,
        armingGrantId: '70111ae5-2285-4afe-b100-1521de365aae', presetId: 'preset',
    };
    const selector = { kind: 'teamController', accountId: 'controller', machineId: 'machine', installationId: 'installation' } as const;
    const controller = deriveEd25519KeyPair(new Uint8Array(32).fill(24));
    const installation = { homeId, accountId: selector.accountId, machineId: selector.machineId, installationId: selector.installationId,
        installationEd25519Pk: encodeBase64(controller.publicKey, 'base64url') };
    const unsignedScope = { ...expectedScope, v: 1, resources: [], expiresAtMs: 2000, capability: 'restrictedEnrollmentAndFirstRun',
        sealedContentDigest: 'a'.repeat(64), delegate: selector } satisfies TeamControllerArmingScopeV1;
    const expected = { scope: expectedScope, resources: unsignedScope.resources, expiresAtMs: 2000, nowMs: 1000, requesterBinding, installation };
    return { authority, expected, unsignedScope, controller };
}

describe('scoped Account Automation arming signer', () => {
    it('refuses another arm before signing even when the expected installation signed it', async () => {
        const { authority, expected, unsignedScope, controller } = await fixture();
        const other = await attestTeamControllerArmingKeyV1({ scope: { ...unsignedScope, templateVersion: 5 }, installationSecretKey: controller.secretKey });
        entropy.mockClear();
        await expect(signScopedAutomationArmingDelegation(authority, expected, other.scope,
            { installation: expected.installation, signature: other.installationSignature })).resolves.toBeNull();
        expect(entropy).not.toHaveBeenCalled();
    });

    it('refuses a valid signature from a substituted installation key before signing', async () => {
        const { authority, expected, unsignedScope, controller } = await fixture();
        const substitute = deriveEd25519KeyPair(new Uint8Array(32).fill(25));
        const other = await attestTeamControllerArmingKeyV1({ scope: unsignedScope, installationSecretKey: substitute.secretKey });
        entropy.mockClear();
        await expect(signScopedAutomationArmingDelegation(authority, expected, other.scope, {
            installation: { ...expected.installation, installationEd25519Pk: encodeBase64(substitute.publicKey, 'base64url') },
            signature: other.installationSignature,
        })).resolves.toBeNull();
        expect(entropy).not.toHaveBeenCalled();

        const admitted = await attestTeamControllerArmingKeyV1({ scope: unsignedScope, installationSecretKey: controller.secretKey });
        const delegation = await signScopedAutomationArmingDelegation(authority, expected, admitted.scope,
            { installation: expected.installation, signature: admitted.installationSignature });
        expect(delegation).toMatchObject(admitted.scope);
        await expect(verifyRestrictedArmingDelegationV1({ delegation,
            accountMlDsa65Pk: expected.requesterBinding.binding.mlDsa65Pk })).resolves.toBe(true);
    });
});
