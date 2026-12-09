import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';

import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { deriveEd25519KeyPair } from '../../crypto/ed25519.js';
import {
    MachineContentRootUpgradeRequestOperationV1Schema,
    MachineContentRootUpgradeRequestV1Schema,
    computeMachineContentRootCapsuleDigestV1,
    computeMachineContentRootRequestIdV1,
    createMachineContentRootAcknowledgementInputV1,
    createMachineContentRootDeliveryInputV1,
    createMachineContentRootDirectAcknowledgementInputV1,
    createMachineContentRootRequestInputV1,
    signMachineContentRootRequestV1,
    verifyMachineContentRootRequestV1,
} from './contentRootUpgradeV1.js';

const request = {
    v: 1,
    homeId: 'srv_fixtureHome',
    accountId: 'account-fixture',
    machineId: 'machine-fixture',
    installationId: 'installation-fixture',
    installationEd25519Pk: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo',
    signInId: null,
    xwingPk: encodeBase64(new Uint8Array(1216).fill(5), 'base64url'),
} as const;

const delivery = {
    v: 1,
    requestId: '4Z4QC-UmVXKpWk3YHjjHZV3dvIkyCtTpo-a5J7I7pXA',
    accountXWingPk: encodeBase64(new Uint8Array(1216).fill(6), 'base64url'),
    capsuleSha256: 'VH_kPnuQ5JdbKyn7dTzNQsupenR2lbeZMqKoG6TgzDo',
} as const;

describe('Machine content-root upgrade transcripts', () => {
    it('matches independently generated SHA-256 vectors for request, delivery and both ACKs', () => {
        const capsule = new Uint8Array(1169).fill(7);
        capsule[0] = 2;
        expect(computeMachineContentRootRequestIdV1(request)).toBe(delivery.requestId);
        expect(computeMachineContentRootCapsuleDigestV1(capsule)).toBe(delivery.capsuleSha256);
        expect(bytesToHex(sha256(createMachineContentRootRequestInputV1(request))))
            .toBe('2996d75a5afbb9ee9a8ea807829c1da56d06406923291981658ecfd9f9f7084d');
        expect(bytesToHex(sha256(createMachineContentRootDeliveryInputV1(delivery))))
            .toBe('92e2a87db1f56ae2d93747e518c236f44d40d0a737776dbd6bdaa14094ba70a3');
        expect(bytesToHex(sha256(createMachineContentRootAcknowledgementInputV1(delivery))))
            .toBe('3896846b4a53b08fb390210504338aaec8bc929b2be2c000677cb7b12b433dd3');
        expect(bytesToHex(sha256(createMachineContentRootDirectAcknowledgementInputV1({
            v: 1, requestId: delivery.requestId, accountXWingPk: delivery.accountXWingPk, source: 'paired',
        })))).toBe('447f7c072b1438046b9d4be3b67501953e96abc3665d4a67cddb52d5167ce54e');
    });

    it('requires an explicit selector and one spelling per encoded key', () => {
        expect(MachineContentRootUpgradeRequestV1Schema.safeParse(request).success).toBe(true);
        expect(MachineContentRootUpgradeRequestV1Schema.safeParse({ ...request, signInId: undefined }).success).toBe(false);
        expect(MachineContentRootUpgradeRequestV1Schema.safeParse({
            ...request, installationEd25519Pk: request.installationEd25519Pk.slice(0, -1) + 'p',
        }).success).toBe(false);
        expect(MachineContentRootUpgradeRequestV1Schema.safeParse({ ...request, xwingPk: request.xwingPk + '=' }).success).toBe(false);
        expect(MachineContentRootUpgradeRequestV1Schema.safeParse({ ...request, mode: 'plain' }).success).toBe(false);
    });

    it('matches and verifies an installation signature and rejects a different tuple', () => {
        const seed = decodeBase64('nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A', 'base64url');
        const key = deriveEd25519KeyPair(seed);
        const installationSignature = signMachineContentRootRequestV1(request, key.secretKey);
        expect(installationSignature).toBe('sg0p6-XFQ1otulf6oZEt-MZESQOz6jhzeEigp1fHCpJZd6giVqjVnog_j9bto6x6rkXtFqmkFz-QLOHr0B1iCw');
        expect(verifyMachineContentRootRequestV1({ op: 'request', request, installationSignature }, key.publicKey))
            .toBe(true);
        expect(verifyMachineContentRootRequestV1({
            op: 'request', request: { ...request, signInId: 'modern-sign-in' }, installationSignature,
        }, key.publicKey)).toBe(false);
        expect(verifyMachineContentRootRequestV1({ op: 'request', request, installationSignature }, new Uint8Array(32)))
            .toBe(false);
    });

    it('rejects unknown operation fields and requires installation proof on automatic requests', () => {
        const operation = { op: 'request', request, installationSignature: 'A'.repeat(86) };
        expect(MachineContentRootUpgradeRequestOperationV1Schema.safeParse(operation).success).toBe(true);
        expect(MachineContentRootUpgradeRequestOperationV1Schema.safeParse({
            ...operation, installationSignature: undefined,
        }).success).toBe(false);
        expect(MachineContentRootUpgradeRequestOperationV1Schema.safeParse({
            ...operation, accountId: request.accountId,
        }).success).toBe(false);
    });
});
