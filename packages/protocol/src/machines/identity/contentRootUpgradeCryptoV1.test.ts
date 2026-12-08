import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';

import { deriveEd25519KeyPair, signEd25519Message } from '../../crypto/ed25519.js';
import { signAccountContentKeyBindingV1 } from '../../crypto/accountContentKeyBindingV1.js';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '../../crypto/accountMlDsa65.js';
import {
    computeAccountPqEnrollmentPredecessorInstallationId,
    createAccountPqEnrollmentSigningInput,
    createAccountPqPossessionSigningInput,
    type AccountPqEnrollmentBindingV1,
} from '../../crypto/accountPqEnrollment.js';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '../../crypto/keyDerivation.js';
import { createXWingDraft11Recipient } from '../../crypto/xWingDraft11.js';
import { encodeCanonicalBase64Url } from '../peer/mediation/strictBase64Url.js';
import { signMachineContentRootRequestV1, type MachineContentRootUpgradeRequestV1 } from './contentRootUpgradeV1.js';
import { openMachineContentRootDeliveryV1, preparePendingMachineContentRootDeliveryV1, sealMachineContentRootDeliveryV1 } from './contentRootUpgradeCryptoV1.js';

async function fixture(includeInstallation: boolean) {
    const recoverySecret = new Uint8Array(32).fill(1);
    const legacySecret = new Uint8Array(32).fill(2);
    const accountLocatorKeyPair = deriveEd25519KeyPair(recoverySecret);
    const installationKeyPair = deriveEd25519KeyPair(new Uint8Array(32).fill(3));
    const installationXWingSeed = new Uint8Array(32).fill(4);
    const root = deriveAccountContentRootV2(recoverySecret);
    const accountSigningSeed = deriveAccountSigningSeedV2(recoverySecret);
    const { publicKey: xwingPk } = await createXWingDraft11Recipient(installationXWingSeed);
    const { publicKey: accountXWingPk } = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(root));
    const expectedAccount = {
        homeId: 'srv_upgradeFixture',
        accountId: 'account-fixture',
        ed25519Pk: encodeCanonicalBase64Url(accountLocatorKeyPair.publicKey),
    };
    const installed = {
        machineId: 'machine-fixture',
        installationId: 'installation-fixture',
        publicKey: installationKeyPair.publicKey,
    };
    const request: MachineContentRootUpgradeRequestV1 = {
        v: 1,
        homeId: expectedAccount.homeId,
        accountId: expectedAccount.accountId,
        machineId: installed.machineId,
        installationId: installed.installationId,
        installationEd25519Pk: encodeCanonicalBase64Url(installed.publicKey),
        signInId: null,
        xwingPk: encodeCanonicalBase64Url(xwingPk),
    };
    const binding: AccountPqEnrollmentBindingV1 = {
        ...expectedAccount, v: 1,
        mlDsa65Pk: encodeCanonicalBase64Url(await deriveAccountMlDsa65PublicKey(accountSigningSeed)),
        xWingDraft11Pk: encodeCanonicalBase64Url(accountXWingPk),
        predecessorInstallations: includeInstallation
            ? [computeAccountPqEnrollmentPredecessorInstallationId(installed.machineId, installed.publicKey)]
            : [],
    };
    const enrollment = {
        binding,
        incumbentSignature: encodeCanonicalBase64Url(signEd25519Message(createAccountPqEnrollmentSigningInput(binding), accountLocatorKeyPair.secretKey)),
        possessionSignature: encodeCanonicalBase64Url(await signAccountMlDsa65(createAccountPqPossessionSigningInput(binding), accountSigningSeed, randomBytes)),
    };
    const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(legacySecret).publicKey;
    const legacyBinding = {
        contentPublicKey,
        signature: signAccountContentKeyBindingV1({ accountSigningSecretKey: accountLocatorKeyPair.secretKey, contentPublicKey }),
    };
    return {
        recoverySecret, legacySecret, root, installationXWingSeed, expectedAccount, installed, enrollment, legacyBinding,
        operation: {
            op: 'request' as const, request,
            installationSignature: signMachineContentRootRequestV1(request, installationKeyPair.secretKey),
        },
    };
}

describe('Machine root BOX authenticated end to end', () => {
    it('opens the enrolled Account root only for the exact installation and matching legacy binding', async () => {
        const f = await fixture(true);
        const sealed = await sealMachineContentRootDeliveryV1({ ...f, randomBytes: tweetnacl.randomBytes });
        expect(sealed).not.toBeNull();
        if (!sealed) throw new Error('Expected authenticated delivery');
        expect(sealed.capsule).toHaveLength(1169);
        expect(await openMachineContentRootDeliveryV1({ ...f, sealed })).toEqual(f.root);
        expect(await openMachineContentRootDeliveryV1({
            ...f, sealed, legacySecret: new Uint8Array(32).fill(11),
        })).toBeNull();
        expect(await openMachineContentRootDeliveryV1({
            ...f, sealed, installationXWingSeed: new Uint8Array(32).fill(12),
        })).toBeNull();
    });

    it('prepares a wire delivery from the pending change for the exact Home, Account and Machine', async () => {
        const f = await fixture(true);
        const input = {
            state: { enrollment: f.enrollment, slot: { phase: 'pending' as const, request: f.operation } },
            ...f.expectedAccount,
            machineId: f.installed.machineId,
            recoverySecret: f.recoverySecret,
            randomBytes: tweetnacl.randomBytes,
        };
        expect(await preparePendingMachineContentRootDeliveryV1({ ...input, machineId: 'other-machine' })).toBeNull();
        expect(await preparePendingMachineContentRootDeliveryV1({ ...input, homeId: 'srv_other' })).toBeNull();
        expect(await preparePendingMachineContentRootDeliveryV1({ ...input, recoverySecret: new Uint8Array(32).fill(28) })).toBeNull();
        const delivery = await preparePendingMachineContentRootDeliveryV1(input);
        expect(delivery).toMatchObject({ op: 'deliver', sealed: { delivery: { accountXWingPk: f.enrollment.binding.xWingDraft11Pk } } });
    });

    it('refuses a correctly signed request outside the immutable cohort', async () => {
        const f = await fixture(false);
        expect(await sealMachineContentRootDeliveryV1({ ...f, randomBytes: tweetnacl.randomBytes })).toBeNull();
    });
});
