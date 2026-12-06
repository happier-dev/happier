import { expect, it } from 'vitest';
import { AccountScopedResealCompletionRequestSchema } from '@happier-dev/protocol/account/encryptionMode';
import { ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_HTTP_HEADER, ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_HTTP_VALUE, AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';

import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createServedHomeAccountToken, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { runSelectedAccountReseal } from './runSelectedAccountReseal';

it('re-seals one Settings snapshot, preserves its alert policy, and accepts a current CAS winner', async () => {
    const secret = new Uint8Array(32).fill(17);
    const material = { type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) } as const;
    const randomBytes = (size: number) => new Uint8Array(size).fill(31);
    const accountId = 'account-reseal';
    const currentness = { ...createLegacyAccountEncryptionCurrentnessFixture({ secret }), accountScopedWriteV2At: 12 };
    const predecessor = { sessionRemoteAlertsEnabled: true };
    const current = { ...predecessor, analyticsOptOut: true };
    const seal = (document: typeof predecessor, at?: number) => ({
        t: 'encrypted' as const,
        c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', material, payload: document,
            randomBytes, accountScopedWriteV2At: at }),
    });

    const homes = await serveAccountHomes({
        homes: [{
            key: 'target', serverUrl: 'http://reseal.test', accountId, accountMode: 'e2ee',
            credentials: { token: createServedHomeAccountToken(accountId, true), secret: Buffer.from(secret).toString('base64url') },
            encryptionCurrentness: () => currentness,
        }, {
            key: 'focused', serverUrl: 'http://focused.test', accountId: 'foreground-account',
        }],
        route: () => undefined,
    });
    try {
        const operations: string[] = [];
        setRuntimeFetch(async (url, init) => {
            const { origin, pathname: path } = new URL(String(url));
            if (origin !== 'http://reseal.test') return homes.fetch(url, init);
            if (path === '/v2/account/settings') {
                if (init?.method !== 'POST') {
                    operations.push('read');
                    return Response.json({ content: seal(predecessor), version: 5 }, {
                        headers: { [ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_HTTP_HEADER]: ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_HTTP_VALUE },
                    });
                }
                operations.push('replace');
                const body = AccountSettingsV2UpdateRequestSchema.parse(JSON.parse(String(init.body)));
                expect(body.expectedVersion).toBe(5);
                expect(body.remoteAlertPolicy?.channels.expo_push.enabled).toBe(true);
                if (body.content?.t !== 'encrypted') throw new Error('Expected encrypted Settings');
                expect(openAccountScopedBlobCiphertext({ kind: 'account_settings', material, ciphertext: body.content.c }))
                    .toMatchObject({ format: 'account_scoped_v2', value: predecessor });
                return Response.json({ success: false, error: 'version-mismatch', currentVersion: 6, currentContent: seal(current, 12) });
            }
            if (path === '/v1/account/encryption/reseal/complete') {
                operations.push('complete');
                const body = AccountScopedResealCompletionRequestSchema.parse(JSON.parse(String(init?.body)));
                expect(body).toMatchObject({ expectedSettingsVersion: 6, credentials: [] });
                return Response.json({ accountScopedResealComplete: true });
            }
            return homes.fetch(url, init);
        });
        await runSelectedAccountReseal({ serverId: homes.homes.target!.id, accountId }, []);
        expect(operations).toEqual(['read', 'replace', 'complete']);
    } finally {
        await homes.dispose();
    }
});
