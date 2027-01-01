import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { encodeCanonicalBase64Url } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import { signMachineInstallationBindingV1, type MachineInstallationBindingPayloadV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { sealMachineInstallationDataKeyEnvelopeV1, type MachineInstallationDataKeyScopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';

import { readOrCreateInstallationIdentity, readOrCreateInstallationXWingSeed } from '@/daemon/identity/store';
import { openInstallationSealedDataKey } from './openMachineInstallationDataKey';

let counter = 0;
const randomBytes = (length: number) => new Uint8Array(length).map(() => (counter++ * 13 + 5) & 0xff);

describe('openInstallationSealedDataKey', () => {
    it('opens the Home wire envelopes only for their own Session or Machine tuple', async () => {
        // The filesystem is the boundary: a real installation identity file holds the X-Wing seed.
        const dir = mkdtempSync(join(tmpdir(), 'happier-installation-data-key-'));
        const identityPath = join(dir, 'installation-identity.json');
        try {
            const installation = await readOrCreateInstallationIdentity(identityPath);
            const seed = await readOrCreateInstallationXWingSeed(installation, identityPath);
            const xWing = await createXWingDraft11Recipient(seed);
            const recoverySecret = new Uint8Array(32).fill(1);
            const accountMlDsa65Pk = encodeCanonicalBase64Url(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)));
            const expected: MachineInstallationBindingPayloadV1 = {
                v: 1, homeId: 'srv_cliFixture', accountId: 'account-a', machineId: 'machine-a',
                installationId: installation.installationId,
                installationMlDsa65Pk: readInstallationMlDsa65PublicKey(installation),
                installationXWingPk: encodeCanonicalBase64Url(xWing.publicKey),
            };
            const binding = await signMachineInstallationBindingV1({ payload: expected, recoverySecret, accountMlDsa65Pk, randomBytes });
            const dataKey = new Uint8Array(32).fill(9);
            const sessionScope = { purpose: 'session', sessionId: 'session-a' } as const;
            const machineScope = { purpose: 'machine' } as const;
            const seal = async (scope: MachineInstallationDataKeyScopeV1) => encodeBase64((await sealMachineInstallationDataKeyEnvelopeV1({
                dataKey, binding, expected, accountMlDsa65Pk, scope, randomBytes,
            }))!);
            const open = (envelope: string | null, scope: MachineInstallationDataKeyScopeV1, homeServerIdentityId = expected.homeId) =>
                openInstallationSealedDataKey({
                    envelope, installation, identityPath, accountId: expected.accountId, machineId: expected.machineId,
                    homeServerIdentityId, scope,
                });
            const sessionEnvelope = await seal(sessionScope);
            const machineEnvelope = await seal(machineScope);

            expect(await open(sessionEnvelope, sessionScope)).toEqual(dataKey);
            expect(await open(machineEnvelope, machineScope)).toEqual(dataKey);
            expect(await open(sessionEnvelope, { ...sessionScope, sessionId: 'session-b' })).toBeNull();
            expect(await open(sessionEnvelope, sessionScope, 'srv_otherHome')).toBeNull();
            expect(await open(machineEnvelope, sessionScope)).toBeNull();
            expect(await open(null, machineScope)).toBeNull();
            expect(await open('malformed', machineScope)).toBeNull();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
