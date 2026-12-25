import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';

import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { z } from 'zod';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountXWingSeedV1, deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';

import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { clearAuthoringMemoryLastUsedProfileIfEqual } from '@/settings/profiles/readAuthoringMemoryLastUsedProfile';
import type { StoredCredentials } from '@/persistence';
import { createAuthoringMemoryClient } from './createAuthoringMemoryClient';

afterEach(() => vi.restoreAllMocks());

it('round trips a write from a rotated recovery credential through the Account authoring-memory route', async () => {
    const secret = new Uint8Array(32).fill(23);
    const recoveryLocator = new Uint8Array(32).fill(24);
    const legacyContentKey = new Uint8Array(32).fill(25);
    const root = deriveAccountContentRootV2(secret);
    const { publicKey, secretKey } = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(root));
    secretKey.fill(0);
    const currentness = createAccountEncryptionCurrentnessFixture({
        mode: 'e2ee', accountScopedWriteV2At: 8,
        rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey),
    });
    let revision = 1;
    let stored: unknown = { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
        kind: 'authoring_memory',
        material: { type: 'dataKey', machineKey: legacyContentKey },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        payload: { key: 'lastUsedProfile', value: 'profile-before-rotation' },
        randomBytes: length => new Uint8Array(length).fill(3),
    }) };
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
        if (url.endsWith('/currentness')) return { status: 200, data: currentness };
        if (url.endsWith('/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 8 } };
        return { status: 200, data: { status: 'present', revision, content: stored } };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
        const request = z.looseObject({ expectedRevision: z.number().nullable(), content: z.unknown() }).parse(body);
        if (request.expectedRevision !== revision) return { status: 409, data: { status: 'conflict' } };
        stored = request.content;
        revision += 1;
        return { status: 200, data: { status: 'updated', revision, cursor: revision } };
    });
    const credentials: StoredCredentials = {
        token: 'authoring-rotation-token', encryption: { type: 'legacy', secret, recoveryLocator, legacyContentKey },
    };
    await clearAuthoringMemoryLastUsedProfileIfEqual(credentials, 'profile-before-rotation');
    expect(stored).toMatchObject({ t: 'encrypted', c: expect.stringMatching(/^pqc2:/) });
    const client = await createAuthoringMemoryClient({ credentials });
    const row = await client.read('lastUsedProfile');
    expect(row.status).toBe('present');
    if (row.status !== 'present') return;
    await expect(client.open('lastUsedProfile', row.content)).resolves.toBeNull();
});
