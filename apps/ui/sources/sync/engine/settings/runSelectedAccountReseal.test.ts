import { BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID } from '@happier-dev/protocol';
import { expect, it } from 'vitest';
import { AccountScopedResealCompletionRequestSchema } from '@happier-dev/protocol/account/encryptionMode';
import { ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_HTTP_HEADER, ACCOUNT_SETTINGS_REMOTE_ALERT_POLICY_HTTP_VALUE, AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { QualifiedConnectedAccountCredentialHealthPatchV4Schema, QualifiedConnectedAccountCredentialWriteV4Schema, QualifiedConnectedAccountCredentialSnapshotV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { admitAccountWritePolicy, openAccountScopedBlobCiphertext, resolveAccountContentSecretKey, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';

import { Encryption } from '@/sync/encryption/encryption';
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
            randomBytes, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: at ?? null }) }),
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

it.each([
    { predecessorFormat: 'outgoing C2', unreadableCredential: false },
    { predecessorFormat: 'released raw Settings', unreadableCredential: false },
    { predecessorFormat: 'outgoing C2', unreadableCredential: true },
    { predecessorFormat: 'outgoing C2', unreadableCredential: true, legacyUnfenced: true },
    { predecessorFormat: 'outgoing C2', unreadableCredential: false, legacyUnfenced: true },
    { predecessorFormat: 'current C2', unreadableCredential: true, missingHistory: true },
    { predecessorFormat: 'outgoing C2', unreadableCredential: false, legacyUnfenced: true, missingMode: true },
    { predecessorFormat: 'outgoing C2', unreadableCredential: false, missingMode: true, connectedHealth: true },
] as const)('resumes selected re-seal for $predecessorFormat (unreadable credential: $unreadableCredential)', async scenario => {
    const { predecessorFormat, unreadableCredential } = scenario;
    const legacyUnfenced = 'legacyUnfenced' in scenario;
    const missingHistory = 'missingHistory' in scenario;
    const authenticationModeId = 'missingMode' in scenario ? null : 'manual';
    const retiredSignIn = 'missingMode' in scenario && !('connectedHealth' in scenario);
    const original = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
    const outgoing = { type: 'legacy', secret: original, contentRoot: deriveAccountContentRootV2(original) } as const;
    const secret = new Uint8Array(32).fill(19);
    const root = deriveAccountContentRootV2(secret);
    const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(root));
    const rotatedContentKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(recipient.publicKey);
    const writePolicy = { accountScopedWriteV2At: 12 };
    const currentness = { ...createLegacyAccountEncryptionCurrentnessFixture({ secret: original }),
        ...writePolicy, rotatedContentKeyFingerprint };
    const current = { type: 'contentRoot', contentRoot: root } as const;
    const document = { current: true };
    const ciphertext = predecessorFormat === 'released raw Settings'
        ? 'ogECAwQFBgcICQoLDA0ODxAREhMUFRYXpaOeso2+fVt2pYSto8FEj4v2/XsrX5YZV2jWDQRTUAs='
        : sealAccountScopedBlobCiphertext({
            kind: 'account_settings', material: missingHistory ? current : outgoing, payload: document, ...writePolicy, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: writePolicy.accountScopedWriteV2At ?? null }),
            randomBytes: length => new Uint8Array(length).fill(23),
        });
    const ref = { service: 'missingMode' in scenario
        ? BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID.gemini.service
        : { pluginId: 'happier', localId: 'mcp-sign-in' }, accountId: 'credential-a' };
    const previousRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    const currentRevision = 'csr_1123456789ABCDEFGHJKMNPQRS';
    const credential = { v: 1, values: { token: 'fixture-only-credential' } };
    const credentialMaterial = unreadableCredential
        ? { type: 'contentRoot' as const, contentRoot: new Uint8Array(32).fill(99) }
        : outgoing;
    const credentialCiphertext = sealAccountScopedBlobCiphertext({
        kind: 'connected_service_credential', material: credentialMaterial, payload: credential, ...writePolicy, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: writePolicy.accountScopedWriteV2At ?? null }),
        randomBytes: length => new Uint8Array(length).fill(24),
    });
    const trace: string[] = [];
    const encryption = Encryption.createForRotatedAccount({
        readContentRoot: async () => root.slice(),
        contentKeyFingerprint: rotatedContentKeyFingerprint,
        readHistory: {
            readContent: async () => { throw new Error('This job needs both predecessor representations'); },
            readSelected: async borrowedRoot => {
                trace.push('history');
                expect(borrowedRoot).toEqual(root);
                if (missingHistory) return null;
                return { legacyContentKey: resolveAccountContentSecretKey(outgoing),
                    predecessorContentRoots: [outgoing.contentRoot.slice()], legacySecretboxKey: original.slice() };
            },
        },
    });
    const accountId = 'rotated-reseal';
    const homes = await serveAccountHomes({
        homes: [{
            key: 'target', serverUrl: 'http://rotated-reseal.test', accountId, accountMode: 'e2ee',
            credentials: { token: createServedHomeAccountToken(accountId, true), secret: Buffer.from(secret).toString('base64url') },
            encryptionCurrentness: () => currentness,
        }, {
            key: 'focused', serverUrl: 'http://focused.test', accountId: 'foreground-account',
        }],
        route: () => undefined,
    });
    try {
        setRuntimeFetch(async (url, init) => {
            const { origin, pathname: path } = new URL(String(url));
            if (origin === 'http://rotated-reseal.test' && path === '/v2/account/settings') {
                if (init?.method !== 'POST') {
                    trace.push('read');
                    return Response.json({ content: { t: 'encrypted', c: ciphertext }, version: 5 });
                }
                trace.push('replace');
                const body = AccountSettingsV2UpdateRequestSchema.parse(JSON.parse(String(init.body)));
                expect(body.expectedVersion).toBe(5);
                if (body.content?.t !== 'encrypted') throw new Error('Expected encrypted Settings');
                expect(openAccountScopedBlobCiphertext({ kind: 'account_settings', material: current, ciphertext: body.content.c }))
                    .toMatchObject({ format: 'account_scoped_v2', value: document });
                return Response.json({ success: true, version: 6 });
            }
            if (origin === 'http://rotated-reseal.test' && path === '/v4/connect/qualified/credential') {
                if (init?.method !== 'POST') {
                    trace.push('credential-read');
                    return Response.json(QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
                        ref, authenticationModeId,
                        revisionSemantics: legacyUnfenced ? 'legacy_unfenced' : 'revisioned',
                        credentialRevision: legacyUnfenced ? null : previousRevision,
                        configurationRevision: null, content: { t: 'encrypted', c: credentialCiphertext }, metadata: { scopes: [] },
                        ...(retiredSignIn || ('connectedHealth' in scenario)
                            ? { health: { v: 1, status: retiredSignIn ? 'needs_reauth' as const : 'connected' as const, reconnectRequired: retiredSignIn } }
                            : {}),
                    }));
                }
                trace.push('credential-replace');
                const mutation = JSON.parse(String(init.body)) as ReturnType<typeof QualifiedConnectedAccountCredentialWriteV4Schema.parse>;
                expect(mutation).toMatchObject({ ref, expectedCredentialRevision: legacyUnfenced ? null : previousRevision,
                    ...(legacyUnfenced ? { expectedLegacyCiphertext: credentialCiphertext } : {}),
                    authenticationModeId: 'manual', metadata: { scopes: [] } });
                if (mutation.content.t !== 'encrypted') throw new Error('Expected encrypted credential');
                expect(openAccountScopedBlobCiphertext({ kind: 'connected_service_credential', material: current, ciphertext: mutation.content.c }))
                    .toMatchObject({ format: 'account_scoped_v2', value: credential });
                return Response.json({ success: true, credentialRevision: currentRevision, configurationRevision: null });
            }
            if (origin === 'http://rotated-reseal.test' && path === '/v4/connect/qualified/credential/health') {
                trace.push('credential-reconnect');
                expect(init?.method).toBe('PATCH');
                const patch = QualifiedConnectedAccountCredentialHealthPatchV4Schema.parse(JSON.parse(String(init?.body)));
                expect(patch).toEqual({ ref, expectedCredentialRevision: legacyUnfenced ? null : previousRevision,
                    ...(legacyUnfenced ? { expectedLegacyCiphertext: credentialCiphertext } : {}), expectedConfigurationRevision: null,
                    health: { v: 1, status: 'needs_reauth', reconnectRequired: true } });
                return Response.json({ success: true, credentialRevision: previousRevision, configurationRevision: null });
            }
            if (origin === 'http://rotated-reseal.test' && path === '/v1/account/encryption/reseal/complete') {
                trace.push('complete');
                const body = AccountScopedResealCompletionRequestSchema.parse(JSON.parse(String(init?.body)));
                expect(body).toMatchObject({ expectedSettingsVersion: 6,
                    credentials: authenticationModeId === null ? [] : [{ ref, revision: currentRevision }],
                    accountXWingPk: Buffer.from(recipient.publicKey).toString('base64url') });
                return Response.json({ accountScopedResealComplete: true });
            }
            return homes.fetch(url, init);
        });
        const attempt = runSelectedAccountReseal({ serverId: homes.homes.target!.id, accountId }, [ref], encryption);
        if (unreadableCredential) {
            await expect(attempt).rejects.toThrow('account_scoped_reseal_credential_unreadable');
            expect(trace).toEqual(missingHistory
                ? ['credential-read', 'history', 'credential-reconnect', 'read']
                : authenticationModeId === null
                    ? ['credential-read', 'credential-reconnect', 'read', 'history', 'replace']
                    : ['credential-read', 'history', 'credential-reconnect', 'read', 'replace']);
        } else if ('connectedHealth' in scenario) {
            await expect(attempt).rejects.toThrow('account_scoped_reseal_credential_unreadable');
            expect(trace).toEqual(['credential-read', 'credential-reconnect', 'read', 'history', 'replace']);
        } else {
            await attempt;
            expect(trace).toEqual(authenticationModeId === null
                ? ['credential-read', 'read', 'history', 'replace', 'complete']
                : ['credential-read', 'history', 'credential-replace', 'read', 'replace', 'complete']);
        }
    } finally {
        encryption.retireAccountMaterial();
        recipient.secretKey.fill(0);
        await homes.dispose();
    }
});
