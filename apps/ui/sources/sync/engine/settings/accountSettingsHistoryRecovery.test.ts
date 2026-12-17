import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION } from '@happier-dev/protocol/account/settings/accountSettings';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { admitAccountWritePolicy, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import tweetnacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';

import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createRotatedRecoveryAccountFixture } from '@/dev/testkit/fixtures/rotatedRecoveryAccount';
import { createAccountSettingsHttpBoundary } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { encodeBase64 } from '@/encryption/base64';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readScopedAccountEncryption } from '@/sync/encryption/scopedAccountEncryption';

import { restoreAccountSettingsFromHistorySnapshot } from './accountSettingsHistoryRestore';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

installDisconnectedServerSocketBoundary();

it.each(['current', 'retained'] as const)('restores %s Settings using only the necessary history reads', async (source) => {
    const homeId = source === 'current' ? 'srv_01jbr9mpvxt8a3h4nq6y7k5w2z' : 'srv_01jbr9mpvxt8a3h4nq6y7k5w3z';
    const sourceUrl = `https://settings-history-${source}.example.test`;
    const accountId = `settings-history-${source}`;
    const previousSecret = new Uint8Array(32).fill(41);
    const intermediateRoot = deriveAccountContentRootV2(new Uint8Array(32).fill(42));
    const currentSecret = new Uint8Array(32).fill(43);
    const currentRoot = deriveAccountContentRootV2(currentSecret);
    const rotated = await createRotatedRecoveryAccountFixture({
        homeId, accountId, previousSecret, currentSecret, additionalPredecessorRoots: [intermediateRoot],
    });
    const credentials = {
        token: createAccountTokenForTests(accountId), secret: encodeBase64(currentSecret, 'base64url'),
        recoveryLocator: rotated.recoveryLocator, legacyContentKey: rotated.legacyContentKey,
    };
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 12 });
    const sealSettings = (contentRoot: Uint8Array, payload: Record<string, unknown>) => ({
        t: 'encrypted' as const,
        c: sealAccountScopedBlobCiphertext({
            kind: 'account_settings', material: { type: 'contentRoot', contentRoot }, payload, writePolicy,
            randomBytes: tweetnacl.randomBytes,
        }),
    });
    const revision = sealSettings(source === 'current' ? currentRoot : deriveAccountContentRootV2(previousSecret), {
        preferredLanguage: 'de', profiles: [{ id: 'old-profile' }], schemaVersion: ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION,
    });
    const baseline = { preferredLanguage: 'en', profiles: [{ id: 'kept-profile' }], schemaVersion: ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION };
    const settings = createAccountSettingsHttpBoundary({ serverUrl: sourceUrl,
        initialAccounts: [{ accountId, snapshot: { content: null, version: 0 } }],
    });
    let version = 0;
    let historyReads = 0;
    let revisionReads = 0;
    let settingsWrites = 0;
    const fixture = await restoreServerAccountForTest({
        serverUrl: sourceUrl, serverIdentityId: homeId, accountId, credentials,
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') {
                return Response.json({ ...rotated.currentness, accountScopedWriteV2At: 12, settingsVersion: version });
            }
            if (path === '/v1/account/profile') return Response.json(AccountProfileSchema.parse({ id: accountId }));
            if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json({ status: 'absent' });
            if (path === ACCOUNT_RECOVERY_HISTORY_PATH_V1) {
                historyReads += 1;
                expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${credentials.token}`);
                expect(JSON.parse(String(init?.body))).toEqual({ homeId, accountId, locator: rotated.recoveryLocator });
                return Response.json(rotated.historyResponse);
            }
            if (path === '/v2/account/settings/history/3') {
                revisionReads += 1;
                expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${credentials.token}`);
                return Response.json({ content: revision, version: 3, createdAt: '2026-01-01T00:00:00.000Z' });
            }
            const response = settings.handle(url, init);
            if (response?.ok && init?.method === 'POST' && path === '/v2/account/settings') {
                settingsWrites += 1;
            }
            return response ?? null;
        },
    });
    try {
        const settingsScope = { serverId: fixture.serverId, accountId };
        await vi.waitFor(() => expect(captureActiveServerAccountScopeLifetime()?.scope).toEqual(settingsScope));
        const encryption = readScopedAccountEncryption(fixture.serverId);
        if (!encryption) throw new Error('Expected the applied Account cipher');
        await expect(encryption.borrowAdmittedRotatedContentRoot(rotated.currentness.rotatedContentKeyFingerprint)).resolves.toEqual(currentRoot);
        expect(historyReads).toBe(0);

        version = 7;
        settings.replaceAccountSettings(accountId, {
            version, content: sealSettings(source === 'current' ? currentRoot : intermediateRoot, baseline),
        });
        const previousSettingsWrites = settingsWrites;
        await expect(restoreAccountSettingsFromHistorySnapshot({
            credentials: fixture.credentials, encryption, settingsScope,
            historyVersion: 3, expectedSettingsVersion: version,
        })).resolves.toEqual({ status: 'applied', settingsVersion: 8 });
        expect(revisionReads).toBe(1);
        expect(historyReads).toBe(source === 'retained' ? 1 : 0);
        expect(settingsWrites - previousSettingsWrites).toBe(1);

        const saved = settings.handle(`${sourceUrl}/v2/account/settings`, {
            headers: { authorization: `Bearer ${credentials.token}` },
        });
        const snapshot = AccountSettingsV2GetResponseSchema.parse(await saved?.json());
        expect(snapshot.version).toBe(8);
        if (snapshot.content?.t !== 'encrypted') throw new Error('Expected an encrypted Settings write');
        expect(openAccountScopedBlobCiphertext({
            kind: 'account_settings', ciphertext: snapshot.content.c, material: { type: 'contentRoot', contentRoot: currentRoot },
        })).toMatchObject({ format: 'account_scoped_v2', value: { ...baseline, preferredLanguage: 'de' } });
    } finally {
        await fixture.dispose();
    }
});
