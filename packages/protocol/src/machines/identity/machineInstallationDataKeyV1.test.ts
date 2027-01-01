import { installationKeyPairFixture } from './installationRecipientV1.testkit.js';
import { describe, expect, it } from 'vitest';

import { deriveAccountMlDsa65PublicKey } from '../../crypto/accountMlDsa65.js';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '../../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { deriveAccountSigningSeedV2 } from '../../crypto/keyDerivation.js';
import { createXWingDraft11Recipient } from '../../crypto/xWingDraft11.js';
import { encodeCanonicalBase64Url } from '../peer/mediation/strictBase64Url.js';
import { signMachineInstallationBindingV1, type MachineInstallationBindingPayloadV1 } from './machineInstallationBindingV1.js';
import {
    openMachineInstallationDataKeyEnvelopeV1,
    sealMachineInstallationDataKeyEnvelopeV1,
    type MachineInstallationDataKeyScopeV1,
} from './machineInstallationDataKeyV1.js';

let counter = 0;
const randomBytes = (length: number) => new Uint8Array(length).map(() => (counter++ * 31 + 7) & 0xff);

async function fixture() {
    const recoverySecret = new Uint8Array(32).fill(1);
    const accountMlDsa65Pk = encodeCanonicalBase64Url(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)));
    const installationXWing = await createXWingDraft11Recipient(new Uint8Array(32).fill(4));
    const expected: MachineInstallationBindingPayloadV1 = {
        v: 1,
        homeId: 'srv_dataKeyFixture',
        accountId: 'account-a',
        machineId: 'machine-a',
        installationId: 'installation-a',
        installationMlDsa65Pk: encodeCanonicalBase64Url(installationKeyPairFixture(new Uint8Array(32).fill(3)).publicKey),
        installationXWingPk: encodeCanonicalBase64Url(installationXWing.publicKey),
    };
    const binding = await signMachineInstallationBindingV1({ payload: expected, recoverySecret, accountMlDsa65Pk, randomBytes });
    const { homeId, accountId, machineId, installationId } = expected;
    return { accountMlDsa65Pk, installationXWing, expected, binding, recipient: { homeId, accountId, machineId, installationId } };
}

const dataKey = new Uint8Array(32).fill(9);
const sessionScope: MachineInstallationDataKeyScopeV1 = { purpose: 'session', sessionId: 'session-a' };

describe('Machine installation data key envelope', () => {
    it('opens only for the exact Home, Account, Machine, installation and Session it was sealed to', async () => {
        const { accountMlDsa65Pk, installationXWing, expected, binding, recipient } = await fixture();
        const envelope = await sealMachineInstallationDataKeyEnvelopeV1({
            dataKey, binding, expected, accountMlDsa65Pk, scope: sessionScope, randomBytes,
        });
        expect(envelope?.[0]).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
        const open = (overrides: Partial<typeof recipient>, scope: MachineInstallationDataKeyScopeV1 = sessionScope) =>
            openMachineInstallationDataKeyEnvelopeV1({
                envelope: envelope!, recipient: { ...recipient, ...overrides }, installationXWing, scope,
            });

        expect(await open({})).toEqual(dataKey);
        expect(await open({ homeId: 'srv_otherHome' })).toBeNull();
        expect(await open({ accountId: 'account-b' })).toBeNull();
        expect(await open({ machineId: 'machine-b' })).toBeNull();
        expect(await open({ installationId: 'installation-b' })).toBeNull();
        expect(await open({}, { purpose: 'session', sessionId: 'session-b' })).toBeNull();
        expect(await open({}, { purpose: 'machine' })).toBeNull();
    });

    it('keeps the Machine data key apart from every Session key', async () => {
        const { accountMlDsa65Pk, installationXWing, expected, binding, recipient } = await fixture();
        const envelope = await sealMachineInstallationDataKeyEnvelopeV1({
            dataKey, binding, expected, accountMlDsa65Pk, scope: { purpose: 'machine' }, randomBytes,
        });
        expect(await openMachineInstallationDataKeyEnvelopeV1({
            envelope: envelope!, recipient, installationXWing, scope: { purpose: 'machine' },
        })).toEqual(dataKey);
        expect(await openMachineInstallationDataKeyEnvelopeV1({
            envelope: envelope!, recipient, installationXWing, scope: sessionScope,
        })).toBeNull();
    });

    it('refuses to seal to an installation the Account has not signed', async () => {
        const { accountMlDsa65Pk, expected, binding } = await fixture();
        const substitute = await createXWingDraft11Recipient(new Uint8Array(32).fill(8));
        const foreignSigner = encodeCanonicalBase64Url(await deriveAccountMlDsa65PublicKey(new Uint8Array(32).fill(5)));
        const seal = (input: Partial<Parameters<typeof sealMachineInstallationDataKeyEnvelopeV1>[0]>) =>
            sealMachineInstallationDataKeyEnvelopeV1({
                dataKey, binding, expected, accountMlDsa65Pk, scope: sessionScope, randomBytes, ...input,
            });

        // A Home that substitutes its own X-Wing key cannot reuse the Account signature.
        expect(await seal({ expected: { ...expected, installationXWingPk: encodeCanonicalBase64Url(substitute.publicKey) } })).toBeNull();
        expect(await seal({ accountMlDsa65Pk: foreignSigner })).toBeNull();
        expect(await seal({ binding: { ...binding, accountSignature: undefined } })).toBeNull();
    });
});
