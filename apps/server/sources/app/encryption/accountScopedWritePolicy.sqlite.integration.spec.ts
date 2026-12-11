import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { createAccountKvCipher } from '@happier-dev/protocol/crypto/accountKvCipher';
import { admitAccountWritePolicy, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext, sealAccountScopedJsonFrameV2, sealLegacyQuotaSnapshotAccountScopedCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ACCOUNT_SCOPED_KIND_BYTE, type AccountScopedBlobKind } from '@happier-dev/protocol/crypto/accountScopedCipherEnvelope';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openSessionDataKeyBundleV0, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';

import { acquireAccountEncryptionTransitionFenceInTx } from './accountEncryptionTransition';
import { readAccountScopedTargetWritesRejectionInTx, readAccountScopedWritePolicyRejectionInTx,
    readAccountScopedWritesRejectionInTx } from './accountScopedWritePolicy';

let harness: LightSqliteHarness;

beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-account-write-policy-', initAuth: true, initEncrypt: true });
}, 120_000);

afterAll(async () => { await harness?.close(); });

it('refuses predecessor frames for every Account ciphertext domain after rotation', async () => {
    const rotated = await createRotatedE2eeAccount();
    const stamp = new Date();
    await db.account.update({ where: { id: rotated.accountId }, data: { accountScopedWriteV2At: stamp } });

    const kinds = [...Object.keys(ACCOUNT_SCOPED_KIND_BYTE) as AccountScopedBlobKind[], 'raw_kv' as const];
    expect(kinds).toHaveLength(53);
    const previousMaterial = { type: 'dataKey', machineKey: rotated.retiredContent.secretKey } as const;
    const activeMaterial = { type: 'contentRoot', contentRoot: rotated.rotatedRoot } as const;
    const value = { test: 'Account ciphertext' };
    const predecessor = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
    const current = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: stamp.getTime() });
    const rawKv = { mode: 'e2ee' as const, randomBytes, dataKeyCipher: (key: Uint8Array) => ({
        seal: async (value: unknown) => encodeBase64(await sealSessionDataKeyBundleV0(value, key)),
        open: (ciphertext: string) => openSessionDataKeyBundleV0(decodeBase64(ciphertext), key),
    }) };
    const previousKv = createAccountKvCipher({ ...rawKv, material: previousMaterial, writePolicy: predecessor });
    const currentKv = createAccountKvCipher({ ...rawKv, material: activeMaterial, writePolicy: current });

    await inTx(async tx => {
        const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, rotated.accountId, 'serializing');
        if (fence.status !== 'ready') throw new Error('Expected the rotated Account fence');

        for (const kind of kinds) {
            // Kind 4 has retained rows but no current typed writer.
            let legacyCiphertext: string;
            let activeCiphertext: string;
            if (kind === 'raw_kv') {
                legacyCiphertext = await previousKv.sealEncrypted(value);
                activeCiphertext = await currentKv.sealEncrypted(value);
            } else if (kind === 'connected_service_quota_snapshot') {
                legacyCiphertext = sealLegacyQuotaSnapshotAccountScopedCiphertext({ material: previousMaterial, payload: value, randomBytes });
                activeCiphertext = sealAccountScopedJsonFrameV2({ kind, key: randomBytes(32), serialized: JSON.stringify(value), randomBytes });
            } else {
                legacyCiphertext = sealAccountScopedBlobCiphertext({ kind, material: previousMaterial, payload: value, randomBytes, writePolicy: predecessor });
                activeCiphertext = sealAccountScopedBlobCiphertext({ kind, material: activeMaterial, payload: value, randomBytes, writePolicy: current });
            }

            const rejected = await readAccountScopedWritePolicyRejectionInTx(tx, rotated.accountId, fence, { kind, ciphertext: legacyCiphertext });
            expect.soft(rejected, kind).toMatchObject({ status: 'account_scoped_write_policy_changed' });
            const admitted = await readAccountScopedWritePolicyRejectionInTx(tx, rotated.accountId, fence, { kind, ciphertext: activeCiphertext });
            expect.soft(admitted, kind).toBeNull();
            const opened = kind === 'raw_kv' ? await previousKv.open(legacyCiphertext)
                : openAccountScopedBlobCiphertext({ kind, material: previousMaterial, ciphertext: legacyCiphertext });
            expect.soft(opened?.value, kind).toEqual(value);
        }

        const ciphertext = sealAccountScopedBlobCiphertext({ kind: 'account_settings', material: activeMaterial, payload: value,
            randomBytes, writePolicy: current });
        await expect(readAccountScopedWritesRejectionInTx(tx, rotated.accountId, [{ kind: 'account_settings', ciphertext }])).resolves.toBeNull();
        await expect(readAccountScopedWritesRejectionInTx(tx, rotated.accountId, [
            { kind: 'account_settings', ciphertext },
            { kind: 'authoring_memory', ciphertext },
        ])).resolves.toMatchObject({ status: 'account_scoped_write_policy_changed' });
    });

    await db.account.update({ where: { id: rotated.accountId }, data: { encryptionMode: 'plain' } });
    await inTx(async tx => {
        const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, rotated.accountId, 'exclusive');
        if (fence.status !== 'ready') throw new Error('Expected the Plain Account conversion fence');
        const kind = 'authoring_memory';
        const legacy = sealAccountScopedBlobCiphertext({ kind, material: previousMaterial, payload: value, randomBytes, writePolicy: predecessor });
        const active = sealAccountScopedBlobCiphertext({ kind, material: activeMaterial, payload: value, randomBytes, writePolicy: current });
        await expect(readAccountScopedTargetWritesRejectionInTx(tx, rotated.accountId, 'e2ee', [{ kind, ciphertext: legacy }], fence))
            .resolves.toMatchObject({ status: 'account_scoped_write_policy_changed', currentness: {
                mode: 'plain', accountScopedWriteV2At: stamp.getTime(),
            } });
        await expect(readAccountScopedTargetWritesRejectionInTx(tx, rotated.accountId, 'e2ee', [{ kind, ciphertext: active }], fence))
            .resolves.toBeNull();
    });
});
