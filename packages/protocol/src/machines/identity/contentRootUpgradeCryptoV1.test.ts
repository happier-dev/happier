import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';

import { deriveAccountMachineKeyFromRecoverySecret } from '../../crypto/accountScopedCipher.js';
import { deriveEd25519KeyPair, signEd25519Message } from '../../crypto/ed25519.js';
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
import { createMachineContentRootAccountKeyProofV1, signMachineContentRootRequestV1, type MachineContentRootUpgradeRequestV1 } from './contentRootUpgradeV1.js';
import {
    openMachineContentRootDeliveryV1, prepareMissingMachineInstallationBindingV1,
    preparePendingMachineContentRootDeliveryV1, sealMachineContentRootDeliveryV1,
} from './contentRootUpgradeCryptoV1.js';
import {
    sealMachineInstallationKeySelfBindingV1, verifyMachineInstallationBindingV1,
} from './machineInstallationBindingV1.js';

async function signEnrollment(recoverySecret: Uint8Array, binding: AccountPqEnrollmentBindingV1) {
    return {
        binding,
        incumbentSignature: encodeCanonicalBase64Url(signEd25519Message(createAccountPqEnrollmentSigningInput(binding), deriveEd25519KeyPair(recoverySecret).secretKey)),
        possessionSignature: encodeCanonicalBase64Url(await signAccountMlDsa65(createAccountPqPossessionSigningInput(binding),
            deriveAccountSigningSeedV2(recoverySecret), randomBytes)),
    };
}

async function fixture(includeInstallation: boolean) {
    const recoverySecret = new Uint8Array(32).fill(1);
    // The 0.2 content key every paired computer stored; a trusted device derives the same one.
    const legacySecret = deriveAccountMachineKeyFromRecoverySecret(recoverySecret);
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
    const enrollment = await signEnrollment(recoverySecret, binding);
    const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(legacySecret).publicKey;
    return {
        recoverySecret, legacySecret, root, installationKeyPair, installationXWingSeed, expectedAccount, installed, enrollment, contentPublicKey,
        operation: {
            op: 'request' as const, request,
            installationSignature: signMachineContentRootRequestV1(request, installationKeyPair.secretKey),
            accountKeyProof: createMachineContentRootAccountKeyProofV1(request, legacySecret),
        },
    };
}

describe('Machine root BOX authenticated end to end', () => {
    it('opens the enrolled Account root only for the exact installation and the Account\'s 0.2 key', async () => {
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

    it('signs the exact installation sealed as Full with the current Account root', async () => {
        const f = await fixture(true);
        const account = f.enrollment.binding;
        const { installed: { machineId, installationId } } = f;
        const installationMlDsa65PublicKey = await deriveAccountMlDsa65PublicKey(new Uint8Array(32).fill(5));
        const installationXWingPublicKey = (await createXWingDraft11Recipient(f.installationXWingSeed)).publicKey;
        const identity = { homeId: account.homeId, accountId: account.accountId, machineId, installationId };
        const target = { ...identity, installationMlDsa65PublicKey, installationXWingPublicKey };
        const facts = {
            installationId,
            installationMlDsa65Pk: encodeCanonicalBase64Url(installationMlDsa65PublicKey),
            installationXWingPk: encodeCanonicalBase64Url(installationXWingPublicKey),
        };
        const seal = { target, contentRoot: f.root, randomBytes };
        const candidate = { ...facts, installationKeySelfBindingV1: sealMachineInstallationKeySelfBindingV1(seal) };
        const input = {
            ...identity, state: { enrollment: f.enrollment, slot: null, installationBindingCandidate: candidate },
            recoverySecret: f.recoverySecret, randomBytes,
        };

        const signed = await prepareMissingMachineInstallationBindingV1(input);
        if (!signed) throw new Error('Expected the recovery holder to sign for its Full installation');
        const verified = await verifyMachineInstallationBindingV1({
            binding: signed.binding, accountMlDsa65Pk: account.mlDsa65Pk,
            expected: { ...identity, ...facts, v: 1 },
        });
        expect(verified?.v).toBe(1);

        const otherSigningKey = await deriveAccountMlDsa65PublicKey(new Uint8Array(32).fill(6));
        const otherRecipient = (await createXWingDraft11Recipient(new Uint8Array(32).fill(7))).publicKey;
        for (const installationBindingCandidate of [
            undefined,
            { ...candidate, installationId: 'other-installation' },
            { ...candidate, installationMlDsa65Pk: encodeCanonicalBase64Url(otherSigningKey) },
            { ...candidate, installationXWingPk: encodeCanonicalBase64Url(otherRecipient) },
            { ...candidate, installationKeySelfBindingV1: sealMachineInstallationKeySelfBindingV1({ ...seal, restricted: true }) },
        ]) {
            expect(await prepareMissingMachineInstallationBindingV1({
                ...input, state: { enrollment: f.enrollment, slot: null,
                    ...(installationBindingCandidate ? { installationBindingCandidate } : {}) },
            })).toBeNull();
        }
        expect(await prepareMissingMachineInstallationBindingV1({
            ...input, recoverySecret: new Uint8Array(32).fill(28),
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

    it('gives nothing to an installation the Home added itself to the signed list', async () => {
        const f = await fixture(true);
        // The Home made this installation, listed it for signing and signs its request correctly. It never had the Account's key.
        const { accountKeyProof, ...signedByHome } = f.operation;
        const attempts = [undefined, createMachineContentRootAccountKeyProofV1(f.operation.request, new Uint8Array(32).fill(9)),
            createMachineContentRootAccountKeyProofV1(f.operation.request, f.contentPublicKey)];
        for (const forged of attempts) {
            expect(forged).not.toBe(accountKeyProof);
            expect(await sealMachineContentRootDeliveryV1({ ...f, randomBytes: tweetnacl.randomBytes,
                operation: { ...signedByHome, ...(forged ? { accountKeyProof: forged } : {}) } })).toBeNull();
        }
    });

    it('never opens a root the Home made up for a real waiting computer', async () => {
        const f = await fixture(true);
        // The Home invents an Account key, enrolls it under the real Account ID and answers the real request with its own root.
        const homeSecret = new Uint8Array(32).fill(21);
        const homeRoot = deriveAccountContentRootV2(homeSecret);
        const { publicKey: homeXWingPk } = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(homeRoot));
        const expectedAccount = { ...f.expectedAccount, ed25519Pk: encodeCanonicalBase64Url(deriveEd25519KeyPair(homeSecret).publicKey) };
        const enrollment = await signEnrollment(homeSecret, { ...f.enrollment.binding, ...expectedAccount,
            mlDsa65Pk: encodeCanonicalBase64Url(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(homeSecret))),
            xWingDraft11Pk: encodeCanonicalBase64Url(homeXWingPk) });
        const sealed = await sealMachineContentRootDeliveryV1({ ...f, enrollment, expectedAccount, recoverySecret: homeSecret,
            randomBytes: tweetnacl.randomBytes, operation: { ...f.operation, accountKeyProof: createMachineContentRootAccountKeyProofV1(
                f.operation.request, deriveAccountMachineKeyFromRecoverySecret(homeSecret)) } });
        if (!sealed) throw new Error('Expected the Home to seal its own root');
        expect(await openMachineContentRootDeliveryV1({ ...f, enrollment, expectedAccount, sealed })).toBeNull();
        // A real delivery's proof doesn't carry over to the Home's delivery either.
        const real = await sealMachineContentRootDeliveryV1({ ...f, randomBytes: tweetnacl.randomBytes });
        if (!real) throw new Error('Expected a real delivery');
        expect(await openMachineContentRootDeliveryV1({ ...f, enrollment, expectedAccount, sealed: { ...sealed,
            accountKeyProof: real.accountKeyProof } })).toBeNull();
    });

    it.each(['machine', 'X-Wing key'] as const)('refuses a real computer\'s proof copied to another %s', async changed => {
        const f = await fixture(true);
        const thief = await createXWingDraft11Recipient(new Uint8Array(32).fill(10));
        const machineId = changed === 'machine' ? 'machine-added-by-home' : f.installed.machineId;
        const request = { ...f.operation.request, machineId,
            ...(changed === 'X-Wing key' ? { xwingPk: encodeCanonicalBase64Url(thief.publicKey) } : {}) };
        // Everything else is in order: the installation signs the changed request, and the enrollment lists it.
        const { incumbentSignature: _incumbent, possessionSignature: _possession, binding } = f.enrollment;
        const listed = { ...binding, predecessorInstallations: [computeAccountPqEnrollmentPredecessorInstallationId(machineId, f.installed.publicKey)] };
        const operation = { op: 'request' as const, request, accountKeyProof: f.operation.accountKeyProof,
            installationSignature: signMachineContentRootRequestV1(request, f.installationKeyPair.secretKey) };
        const input = { ...f, operation, installed: { ...f.installed, machineId }, enrollment: await signEnrollment(f.recoverySecret, listed),
            randomBytes: tweetnacl.randomBytes };
        expect(await sealMachineContentRootDeliveryV1(input)).toBeNull();
        expect(await sealMachineContentRootDeliveryV1({ ...input, operation: { ...operation,
            accountKeyProof: createMachineContentRootAccountKeyProofV1(request, f.legacySecret) } }), 'only the copied proof was wrong').not.toBeNull();
    });

    it('refuses a correctly signed request outside the immutable cohort', async () => {
        const f = await fixture(false);
        expect(await sealMachineContentRootDeliveryV1({ ...f, randomBytes: tweetnacl.randomBytes })).toBeNull();
    });
});
