import { installationKeyPairFixture } from './installationRecipientV1.testkit.js';
import { signMachineInstallationMessage } from './installationSignature.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';

import { deriveAccountMlDsa65PublicKey } from '../../crypto/accountMlDsa65.js';
import { deriveAccountSigningSeedV2 } from '../../crypto/keyDerivation.js';
import { createXWingDraft11Recipient } from '../../crypto/xWingDraft11.js';
import { encodeCanonicalBase64Url } from '../peer/mediation/strictBase64Url.js';
import {
    computeMachineInstallationPairingAccountDigestV1,
    createMachineInstallationBindingSigningInputV1,
    readVerifiedMachineInstallationPairingCandidateV1,
    readOwnMachineExecutorKeyPinV1,
    readOwnMachineRecipientV1,
    sealMachineInstallationKeySelfBindingV1,
    signMachineInstallationBindingV1,
    signMachineInstallationBindingV3,
    tagMachineInstallationPairingCandidateV1,
    verifyMachineInstallationBindingV1,
    verifyMachineInstallationKeySelfBindingV1,
    type MachineInstallationBindingPayloadV1,
} from './machineInstallationBindingV1.js';

const fixedRandom = (length: number) => new Uint8Array(length).fill(7);

describe('own Machine installation self-binding', () => {
    const target = {
        homeId: 'srv_bindingFixture',
        accountId: 'account-fixture',
        machineId: 'machine-fixture',
        installationId: 'installation-3',
        installationMlDsa65PublicKey: installationKeyPairFixture(new Uint8Array(32).fill(3)).publicKey,
    };
    const contentRoot = new Uint8Array(32).fill(1);

    it('refuses a binding that names other keys than the row', async () => {
        const binding = 'AQcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHB2f6Gg+CXMOzyEPI45X/4qMONNipAxWhOXW9j7LHh3N1ANTTFDdjHIPoF9F8ykWyAA==';
        const { publicKey: installationXWingPublicKey } = await createXWingDraft11Recipient(new Uint8Array(32).fill(4));
        const machine = { id: target.machineId, installationId: target.installationId, installationMlDsa65PublicKey: encodeCanonicalBase64Url(target.installationMlDsa65PublicKey),
            installationKeySelfBindingV1: binding };
        for (const published of [machine, { ...machine, installationXWingPublicKey: encodeCanonicalBase64Url(installationXWingPublicKey) }]) {
            expect(readOwnMachineExecutorKeyPinV1({ homeId: target.homeId, accountId: target.accountId, contentRoot, machine: published })).toBeNull();
        }
    });

    it('opens a current binding only for its published recipient', async () => {
        const { publicKey: installationXWingPublicKey } = await createXWingDraft11Recipient(new Uint8Array(32).fill(4));
        const currentTarget = { ...target, installationXWingPublicKey };
        const binding = sealMachineInstallationKeySelfBindingV1({ target: currentTarget, contentRoot, randomBytes: fixedRandom });
        expect(verifyMachineInstallationKeySelfBindingV1({ binding, expected: currentTarget, contentRoot })).toBe(true);

        const { publicKey: otherRecipient } = await createXWingDraft11Recipient(new Uint8Array(32).fill(9));
        const otherTarget = { ...currentTarget, installationXWingPublicKey: otherRecipient };
        expect(verifyMachineInstallationKeySelfBindingV1({ binding, expected: otherTarget, contentRoot })).toBe(false);

        const row = (recipient: Uint8Array) => ({ id: target.machineId, installationId: target.installationId,
            installationMlDsa65PublicKey: encodeCanonicalBase64Url(target.installationMlDsa65PublicKey), installationXWingPublicKey: encodeCanonicalBase64Url(recipient),
            installationKeySelfBindingV1: binding });
        const read = (machine: ReturnType<typeof row>) => readOwnMachineRecipientV1({ homeId: target.homeId, accountId: target.accountId, contentRoot, machine });
        expect(read(row(installationXWingPublicKey))).toEqual({ machineId: target.machineId, installationId: target.installationId,
            installationMlDsa65PublicKey: encodeCanonicalBase64Url(target.installationMlDsa65PublicKey),
            installationXWingPublicKey: encodeCanonicalBase64Url(installationXWingPublicKey) });
        expect(read(row(otherRecipient))).toBeNull();
    });

    it('never takes a Restricted computer for one that may receive the sign-in', async () => {
        const { publicKey: installationXWingPublicKey } = await createXWingDraft11Recipient(new Uint8Array(32).fill(4));
        const currentTarget = { ...target, installationXWingPublicKey };
        const read = (restricted?: true) => {
            const binding = sealMachineInstallationKeySelfBindingV1({ target: currentTarget, contentRoot, randomBytes: fixedRandom, restricted });
            const row = { homeId: target.homeId, accountId: target.accountId, contentRoot, machine: { id: target.machineId,
                installationId: target.installationId, installationMlDsa65PublicKey: encodeCanonicalBase64Url(target.installationMlDsa65PublicKey),
                installationXWingPublicKey: encodeCanonicalBase64Url(installationXWingPublicKey), installationKeySelfBindingV1: binding } };
            return { signIn: readOwnMachineExecutorKeyPinV1(row)?.machineId, recipient: readOwnMachineRecipientV1(row)?.machineId,
                full: verifyMachineInstallationKeySelfBindingV1({ binding, expected: currentTarget, contentRoot }),
                either: verifyMachineInstallationKeySelfBindingV1({ binding, expected: currentTarget, contentRoot, acceptRestricted: true }) };
        };
        expect(read()).toEqual({ signIn: target.machineId, recipient: target.machineId, full: true, either: true });
        // Its keys are the person's own, so it can still receive work made for it.
        expect(read(true)).toEqual({ signIn: undefined, recipient: target.machineId, full: false, either: true });
    });
});

async function installation(seedByte: number) {
    const { publicKey: xwing } = await createXWingDraft11Recipient(new Uint8Array(32).fill(seedByte + 1));
    return {
        installationId: `installation-${seedByte}`,
        installationMlDsa65Pk: encodeCanonicalBase64Url(installationKeyPairFixture(new Uint8Array(32).fill(seedByte)).publicKey),
        installationXWingPk: encodeCanonicalBase64Url(xwing),
    };
}

async function fixture() {
    const recoverySecret = new Uint8Array(32).fill(1);
    const accountMlDsa65Pk = encodeCanonicalBase64Url(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)));
    const payload: MachineInstallationBindingPayloadV1 = {
        v: 1,
        homeId: 'srv_bindingFixture',
        accountId: 'account-fixture',
        machineId: 'machine-fixture',
        ...await installation(3),
    };
    return { recoverySecret, accountMlDsa65Pk, payload };
}

describe('Machine installation binding', () => {
    it('authenticates the exact installation binding under the Account signing key', async () => {
        const { recoverySecret, accountMlDsa65Pk, payload } = await fixture();
        const binding = await signMachineInstallationBindingV1({ payload, recoverySecret, accountMlDsa65Pk, randomBytes: fixedRandom });
        expect(binding).not.toBeNull();
        expect(await verifyMachineInstallationBindingV1({ binding, expected: payload, accountMlDsa65Pk })).toEqual(binding);
    });

    it('refuses a substituted recipient, another Machine, a stale installation and a foreign signer', async () => {
        const { recoverySecret, accountMlDsa65Pk, payload } = await fixture();
        const binding = await signMachineInstallationBindingV1({ payload, recoverySecret, accountMlDsa65Pk, randomBytes: fixedRandom });
        const replacement = await installation(9);
        const foreignPk = encodeCanonicalBase64Url(await deriveAccountMlDsa65PublicKey(new Uint8Array(32).fill(5)));

        // A Home that swaps in its own X-Wing key cannot reuse the signature.
        expect(await verifyMachineInstallationBindingV1({
            binding: { ...binding, installationXWingPk: replacement.installationXWingPk },
            expected: { ...payload, installationXWingPk: replacement.installationXWingPk }, accountMlDsa65Pk,
        })).toBeNull();
        // Moving a valid binding onto another Machine row fails.
        expect(await verifyMachineInstallationBindingV1({
            binding, expected: { ...payload, machineId: 'machine-other' }, accountMlDsa65Pk,
        })).toBeNull();
        // After re-pair replaces the installation, the old binding no longer matches the current facts.
        expect(await verifyMachineInstallationBindingV1({
            binding, expected: { ...payload, ...replacement }, accountMlDsa65Pk,
        })).toBeNull();
        expect(await verifyMachineInstallationBindingV1({ binding, expected: payload, accountMlDsa65Pk: foreignPk })).toBeNull();
    });

    it("accepts a Restricted computer only under the signature of the Full computer the Account signed", async () => {
        const { recoverySecret, accountMlDsa65Pk, payload } = await fixture();
        const accountSigned = async (facts: MachineInstallationBindingPayloadV1) => (await signMachineInstallationBindingV1({
            payload: facts, recoverySecret, accountMlDsa65Pk, randomBytes: fixedRandom }))!;
        const approverFacts = { ...payload, machineId: 'controller', ...await installation(5) };
        const approver = await accountSigned(approverFacts);
        const approverKey = installationKeyPairFixture(new Uint8Array(32).fill(5)).secretKey;
        const ownKey = installationKeyPairFixture(new Uint8Array(32).fill(3)).secretKey;
        const sign = (input: Partial<Parameters<typeof signMachineInstallationBindingV3>[0]> = {}) =>
            signMachineInstallationBindingV3({ payload, approver, approverInstallationSecretKey: approverKey, signMessage: signMachineInstallationMessage, ...input });
        const verify = (binding: unknown, expected = payload) => verifyMachineInstallationBindingV1({ binding, expected, accountMlDsa65Pk });
        const signed = sign();
        await expect(verify(signed)).resolves.toEqual(signed);

        const replacement = await installation(9);
        const foreignApprover = await signMachineInstallationBindingV1({ payload: approverFacts, recoverySecret: new Uint8Array(32).fill(2),
            accountMlDsa65Pk: encodeCanonicalBase64Url(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(new Uint8Array(32).fill(2)))),
            randomBytes: fixedRandom });
        const refused: Readonly<Record<string, readonly [unknown, MachineInstallationBindingPayloadV1?]>> = {
            'keys swapped by the Home': [{ ...signed, ...replacement }, { ...payload, ...replacement }],
            'another computer': [{ ...signed, machineId: 'machine-other' }, { ...payload, machineId: 'machine-other' }],
            'the new computer signed for itself': [sign({ approverInstallationSecretKey: ownKey })],
            'the approver belongs to another Account': [sign({ approver: await accountSigned({ ...approverFacts, accountId: 'account-other' }) })],
            'the approver belongs to another Home': [sign({ approver: await accountSigned({ ...approverFacts, homeId: 'srv_otherHome' }) })],
            'the approver was signed with replaced Account keys': [sign({ approver: foreignApprover! })],
            'the approver was itself approved by a computer': [{ ...signed, approver: signed }],
            'the approver was exchanged after signing': [{ ...signed, approver: await accountSigned({ ...approverFacts, machineId: 'controller-2' }) }],
        };
        for (const [reason, [binding, expected]] of Object.entries(refused)) {
            expect(await verify(binding, expected), reason).toBeNull();
        }
    });

    it('signs only with the recovery key whose signing key is the enrolled Account key', async () => {
        const { accountMlDsa65Pk, payload } = await fixture();
        expect(await signMachineInstallationBindingV1({
            payload, recoverySecret: new Uint8Array(32).fill(2), accountMlDsa65Pk, randomBytes: fixedRandom,
        })).toBeNull();
    });

    it('pins the canonical signing input and a fixed-entropy signature vector', async () => {
        const { recoverySecret, accountMlDsa65Pk, payload } = await fixture();
        const input = new TextDecoder().decode(createMachineInstallationBindingSigningInputV1(payload));
        expect(input).toBe(
            '{"binding":{"accountId":"account-fixture","homeId":"srv_bindingFixture",'
            + `"installationId":"installation-3","installationMlDsa65Pk":"${payload.installationMlDsa65Pk}",`
            + `"installationXWingPk":"${payload.installationXWingPk}","machineId":"machine-fixture","v":1},`
            + '"domain":"happier:machine-installation-binding:v1"}',
        );
        const binding = await signMachineInstallationBindingV1({ payload, recoverySecret, accountMlDsa65Pk, randomBytes: fixedRandom });
        expect(bytesToHex(sha256(new TextEncoder().encode(binding!.accountSignature)))).toBe(SIGNATURE_VECTOR_SHA256);
    });
});

describe('Machine installation pairing candidate', () => {
    const pairingSecret = new Uint8Array(32).fill(11);
    const terminalPublicKey = new Uint8Array(32).fill(12);

    async function candidate() {
        return tagMachineInstallationPairingCandidateV1({
            candidate: {
                v: 1,
                ...await installation(3),
                machineId: 'machine-new-account',
                previousAccount: {
                    accountDigest: computeMachineInstallationPairingAccountDigestV1('srv_bindingFixture', 'account-previous'),
                    machineId: 'machine-previous',
                },
            },
            pairingSecret,
            terminalPublicKey,
        });
    }

    it('yields the binding to sign for the approving Account from the authenticated transcript', async () => {
        const tagged = await candidate();
        const common = { candidate: tagged, pairingSecret, terminalPublicKey, homeId: 'srv_bindingFixture' };
        expect(readVerifiedMachineInstallationPairingCandidateV1({ ...common, accountId: 'account-previous' })).toMatchObject({
            v: 1, homeId: 'srv_bindingFixture', accountId: 'account-previous', machineId: 'machine-previous',
            installationId: 'installation-3',
        });
        expect(readVerifiedMachineInstallationPairingCandidateV1({ ...common, accountId: 'account-other' })?.machineId)
            .toBe('machine-new-account');
    });

    it('authenticates Restricted carrier support as part of the terminal candidate', async () => {
        const tagged = tagMachineInstallationPairingCandidateV1({
            candidate: {
                v: 1,
                ...await installation(3),
                machineId: 'machine-new-account',
                supportsRestrictedMachine: true,
            },
            pairingSecret,
            terminalPublicKey,
        });
        expect(tagged.supportsRestrictedMachine).toBe(true);
        const common = { pairingSecret, terminalPublicKey, homeId: 'srv_bindingFixture', accountId: 'account-other' };
        expect(readVerifiedMachineInstallationPairingCandidateV1({ ...common, candidate: tagged }))
            .toMatchObject({ machineId: 'machine-new-account' });
        const { supportsRestrictedMachine: _removed, ...downgraded } = tagged;
        expect(readVerifiedMachineInstallationPairingCandidateV1({ ...common, candidate: downgraded })).toBeNull();
    });

    it('refuses a candidate the relaying Home altered or replayed into another pairing', async () => {
        const tagged = await candidate();
        const replacement = await installation(9);
        const common = { pairingSecret, terminalPublicKey, homeId: 'srv_bindingFixture', accountId: 'account-other' };
        expect(readVerifiedMachineInstallationPairingCandidateV1({
            ...common, candidate: { ...tagged, installationXWingPk: replacement.installationXWingPk },
        })).toBeNull();
        expect(readVerifiedMachineInstallationPairingCandidateV1({
            ...common, candidate: tagged, terminalPublicKey: new Uint8Array(32).fill(13),
        })).toBeNull();
        expect(readVerifiedMachineInstallationPairingCandidateV1({
            ...common, candidate: tagged, pairingSecret: new Uint8Array(32).fill(14),
        })).toBeNull();
    });
});

// FIPS 204 hedged signing with fixed entropy is deterministic; any change to the
// signed bytes, the seed derivation or the ML-DSA provider changes this digest.
const SIGNATURE_VECTOR_SHA256 = '5ed66376a4c0aeba3621a217bf954347353959a20ed9b0b8db6e87b4df553110';
