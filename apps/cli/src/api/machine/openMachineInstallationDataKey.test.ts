import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { encodeCanonicalBase64Url } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import { signMachineInstallationBindingV1, type MachineInstallationBindingPayloadV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { sealMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';

import { readOrCreateInstallationIdentity, readOrCreateInstallationXWingSeed } from '@/daemon/identity/store';
import { openInstallationSealedDataKey } from './openMachineInstallationDataKey';

let counter = 0;
const randomBytes = (length: number) => new Uint8Array(length).map(() => (counter++ * 13 + 5) & 0xff);

describe('openInstallationSealedDataKey', () => {
    it('opens a Session key sealed to this installation and nothing sealed for another Session or Home', async () => {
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
                installationEd25519Pk: installation.publicKey,
                installationXWingPk: encodeCanonicalBase64Url(xWing.publicKey),
            };
            const binding = await signMachineInstallationBindingV1({ payload: expected, recoverySecret, accountMlDsa65Pk, randomBytes });
            const dataKey = new Uint8Array(32).fill(9);
            const envelope = (await sealMachineInstallationDataKeyEnvelopeV1({
                dataKey, binding, expected, accountMlDsa65Pk, scope: { purpose: 'session', sessionId: 'session-a' }, randomBytes,
            }))!;
            const open = (overrides: Partial<{ homeServerIdentityId: string; sessionId: string }>) => openInstallationSealedDataKey({
                envelope, installation, identityPath, accountId: 'account-a', machineId: 'machine-a',
                homeServerIdentityId: overrides.homeServerIdentityId ?? 'srv_cliFixture',
                scope: { purpose: 'session', sessionId: overrides.sessionId ?? 'session-a' },
            });

            expect(await open({})).toEqual(dataKey);
            expect(await open({ sessionId: 'session-b' })).toBeNull();
            expect(await open({ homeServerIdentityId: 'srv_otherHome' })).toBeNull();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
