import { randomBytes } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { describe, expect, it } from 'vitest';

import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';

import { openEncryptedPushContentV1, sealEncryptedPushContentV1 } from '@happier-dev/protocol/push/encryptedPushContentV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';

import { decodeBase64, encodeBase64 } from '@/encryption/base64';

import {
    applyHomeRemoteAlertPreparedContextMutation,
    buildHomeRemoteAlertPreparedCredential,
    parseHomeRemoteAlertPreparedContextEnvelope,
    type HomeRemoteAlertPreparedContextV2,
} from './homeRemoteAlertPreparedContext';

function context(overrides: Partial<HomeRemoteAlertPreparedContextV2> = {}): HomeRemoteAlertPreparedContextV2 {
    return {
        v: 2,
        serverId: 'home-a',
        apiEndpoint: 'https://a.example.test',
        accountId: 'account-a',
        credential: { token: 'token-a', encryptionMode: 'plain' },
        settingsVersion: 4,
        accountEncryptionVersion: 2,
        registrationId: 'registration-a',
        pushToken: 'ExponentPushToken[a]',
        previewCeiling: 'include_preview',
        remoteAlertsAllowed: true,
        ...overrides,
    };
}

describe('native remote-alert exact-Home prepared context', () => {
    it('atomically replaces only the matching Home and Account generation', () => {
        const first = applyHomeRemoteAlertPreparedContextMutation(null, { kind: 'upsert', context: context() });
        const second = applyHomeRemoteAlertPreparedContextMutation(first, {
            kind: 'upsert',
            context: context({
                serverId: 'home-b',
                apiEndpoint: 'https://b.example.test',
                accountId: 'account-b',
                credential: { token: 'token-b', encryptionMode: 'e2ee', sessionLegacyEnvelopeKey: 'machine-key-b' },
                settingsVersion: 9,
                registrationId: 'registration-b',
                pushToken: 'ExponentPushToken[b]',
                previewCeiling: 'status_only',
            }),
        });
        const replaced = applyHomeRemoteAlertPreparedContextMutation(second, {
            kind: 'upsert',
            context: context({ credential: { token: 'token-a-new', encryptionMode: 'plain' }, settingsVersion: 5 }),
        });

        expect(replaced?.homes).toHaveLength(2);
        expect(replaced?.homes.find((row) => row.serverId === 'home-a')).toMatchObject({
            settingsVersion: 5,
            credential: { token: 'token-a-new', encryptionMode: 'plain' },
        });
        expect(replaced?.homes.find((row) => row.serverId === 'home-b')).toMatchObject({
            accountId: 'account-b',
            credential: { token: 'token-b', encryptionMode: 'e2ee', sessionLegacyEnvelopeKey: 'machine-key-b' },
        });
    });

    it('removes revoked generations and never accepts malformed or cross-mode key material', () => {
        const prepared = applyHomeRemoteAlertPreparedContextMutation(null, { kind: 'upsert', context: context() });
        expect(applyHomeRemoteAlertPreparedContextMutation(prepared, {
            kind: 'remove', serverId: 'home-a', accountId: 'account-a', registrationId: 'stale-registration',
        })).toEqual(prepared);
        expect(applyHomeRemoteAlertPreparedContextMutation(prepared, {
            kind: 'remove', serverId: 'home-a', accountId: 'account-a', registrationId: 'registration-a',
        })).toBeNull();

        expect(parseHomeRemoteAlertPreparedContextEnvelope(JSON.stringify({
            v: 2,
            homes: [context({ credential: { token: 'token', encryptionMode: 'plain', sessionLegacyEnvelopeKey: 'leak' } as never })],
        }))).toBeNull();
        expect(parseHomeRemoteAlertPreparedContextEnvelope('{not-json')).toBeNull();
        expect(parseHomeRemoteAlertPreparedContextEnvelope({ v: 1, homes: [{ ...context(), v: 1 }] })).toBeNull();
        expect(parseHomeRemoteAlertPreparedContextEnvelope({ v: 2, homes: [context({
            remoteAlertsAllowed: false,
            credential: { token: 'token', encryptionMode: 'e2ee', sessionLegacyEnvelopeKey: 'legacy-key' },
        })] })).toBeNull();
    });

    it('revokes every Account prepared for a Home when its canonical credential changes', () => {
        const first = applyHomeRemoteAlertPreparedContextMutation(null, { kind: 'upsert', context: context() });
        const second = applyHomeRemoteAlertPreparedContextMutation(first, {
            kind: 'upsert',
            context: context({ accountId: 'account-b', registrationId: 'registration-b' }),
        });

        expect(applyHomeRemoteAlertPreparedContextMutation(second, {
            kind: 'remove_home', serverId: 'home-a',
        })).toBeNull();
    });

    it('admits encrypted custody only with exact mode-bound key material', () => {
        expect(parseHomeRemoteAlertPreparedContextEnvelope(JSON.stringify({
            v: 2,
            homes: [context({ credential: { token: 'token', encryptionMode: 'e2ee', sessionLegacyEnvelopeKey: 'machine-key' } })],
        }))?.homes[0]?.credential).toEqual({
            token: 'token', encryptionMode: 'e2ee', sessionLegacyEnvelopeKey: 'machine-key',
        });
        expect(parseHomeRemoteAlertPreparedContextEnvelope(JSON.stringify({
            v: 2,
            homes: [context({ credential: { token: 'token', encryptionMode: 'legacy_e2ee', sessionLegacyEnvelopeKey: 'legacy-seed' } })],
        }))?.homes[0]?.credential).toEqual({
            token: 'token', encryptionMode: 'legacy_e2ee', sessionLegacyEnvelopeKey: 'legacy-seed',
        });
    });

    it('hands native the Account content key that opens Session data keys for both credential forms', () => {
        const bytes = (length: number) => new Uint8Array(randomBytes(length));
        const recoverySecret = bytes(32);
        const dataKeyPair = tweetnacl.box.keyPair();
        const cases = [
            { credentials: { token: 'token', secret: encodeBase64(recoverySecret, 'base64url') },
                contentPublicKey: tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(recoverySecret)).publicKey },
            { credentials: { token: 'token', encryption: {
                publicKey: encodeBase64(dataKeyPair.publicKey), machineKey: encodeBase64(dataKeyPair.secretKey) } },
                contentPublicKey: dataKeyPair.publicKey },
        ];
        for (const { credentials, contentPublicKey } of cases) {
            const sessionDataKey = bytes(32);
            // The Home seals the viewer's Session data key to the Account content public key.
            const envelope = sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: sessionDataKey, recipientPublicKey: contentPublicKey, randomBytes: bytes });
            const credential = buildHomeRemoteAlertPreparedCredential(credentials, { mode: 'e2ee' }, { accountNotice: false, sessionPreview: true });
            if (!credential || credential.encryptionMode === 'plain' || !credential.sessionLegacyEnvelopeKey) throw new Error('expected a legacy opener');
            // Native opens with the canonical envelope codec from standard base64.
            expect(openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: decodeBase64(credential.sessionLegacyEnvelopeKey, 'base64') }))
                .toEqual(sessionDataKey);
        }
    });

    it('prepares only the derived Account-notice key needed for a no-Session push', async () => {
        const secret = new Uint8Array(32).fill(0x25);
        const contentRoot = deriveAccountContentRootV2(secret);
        const credential = buildHomeRemoteAlertPreparedCredential({
            token: 'token', secret: encodeBase64(secret, 'base64url'),
        }, { mode: 'e2ee' }, { accountNotice: true, sessionPreview: false });
        if (!credential || credential.encryptionMode === 'plain' || !credential.accountNoticeSelfWrappingKey) {
            throw new Error('expected Account-notice key');
        }
        const prepared = context({ credential, homeServerIdentityId: 'srv_home_portable', remoteAlertsAllowed: false });
        const serialized = JSON.stringify({ v: 2, homes: [prepared] });
        expect(serialized).not.toContain(encodeBase64(contentRoot));
        expect(parseHomeRemoteAlertPreparedContextEnvelope(serialized)?.homes[0]).toEqual(prepared);
        const routing = { homeServerIdentityId: prepared.homeServerIdentityId, accountId: prepared.accountId,
            registrationId: prepared.registrationId };
        const content = { title: 'Update complete', body: 'Ready to restart' };
        const sealed = await sealEncryptedPushContentV1({ content, routing, key: { kind: 'account_notice', contentRoot },
            randomBytes: (length) => Uint8Array.from({ length }, (_, index) => index) });
        expect(await openEncryptedPushContentV1({ sealed, routing, key: { kind: 'account_notice',
            selfWrappingKey: decodeBase64(credential.accountNoticeSelfWrappingKey, 'base64') } })).toEqual(content);
    });

    it('opens rotated own Session previews using only the current Session wrapping key', () => {
        const previousSecret = new Uint8Array(32).fill(0x24);
        const currentSecret = new Uint8Array(32).fill(0x25);
        const legacyKey = deriveAccountMachineKeyFromRecoverySecret(previousSecret);
        const credential = buildHomeRemoteAlertPreparedCredential({
            token: 'token',
            secret: encodeBase64(currentSecret, 'base64url'),
            recoveryLocator: encodeBase64(tweetnacl.sign.keyPair.fromSeed(previousSecret).publicKey, 'base64url'),
            legacyContentKey: encodeBase64(legacyKey, 'base64url'),
        }, { mode: 'e2ee' }, { accountNotice: false, sessionPreview: true });
        expect(credential).toEqual({
            token: 'token', encryptionMode: 'e2ee',
            sessionSelfWrappingKey: expect.any(String),
        });
        if (!credential || credential.encryptionMode === 'plain' || !credential.sessionSelfWrappingKey) {
            throw new Error('expected a prepared Session SELF wrapping key');
        }

        const dataKey = new Uint8Array(32).fill(0x14);
        const wrap = (secret: Uint8Array) => sealEncryptedDataKeyEnvelopeV1({
            suite: 'self', purpose: 'session', contentRoot: deriveAccountContentRootV2(secret), dataKey,
            randomBytes: (length) => Uint8Array.from({ length }, (_, index) => index),
        });
        expect(parseHomeRemoteAlertPreparedContextEnvelope({ v: 2, homes: [context({ credential })] })?.homes[0]?.credential)
            .toEqual(credential);
        const wrappingKey = decodeBase64(credential.sessionSelfWrappingKey);
        const open = (envelope: Uint8Array) =>
            tweetnacl.secretbox.open(envelope.subarray(25), envelope.subarray(1, 25), wrappingKey);
        expect(open(wrap(currentSecret))).toEqual(dataKey);
        expect(open(wrap(previousSecret))).toBeNull();
    });

    it('prepares only the Session SELF wrapping key for native preview and retains the legacy opener', () => {
        const contentRoot = new Uint8Array(32).fill(0x24);
        const dataKeyPair = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(0x38));
        const credential = buildHomeRemoteAlertPreparedCredential({ token: 'token', encryption: {
            publicKey: encodeBase64(dataKeyPair.publicKey),
            machineKey: encodeBase64(dataKeyPair.secretKey),
            contentRoot: encodeBase64(contentRoot),
        } }, { mode: 'e2ee' }, { accountNotice: false, sessionPreview: true });
        expect(credential).toMatchObject({ encryptionMode: 'e2ee', sessionLegacyEnvelopeKey: encodeBase64(dataKeyPair.secretKey) });
        if (!credential || !('sessionSelfWrappingKey' in credential) || typeof credential.sessionSelfWrappingKey !== 'string') {
            throw new Error('expected a prepared Session SELF wrapping key');
        }
        const sessionDataKey = new Uint8Array(32).fill(0x14);
        const envelope = sealEncryptedDataKeyEnvelopeV1({
            suite: 'self', purpose: 'session', contentRoot, dataKey: sessionDataKey,
            randomBytes: (length) => Uint8Array.from({ length }, (_, index) => index),
        });
        const wrappingKey = decodeBase64(credential.sessionSelfWrappingKey, 'base64');
        expect(tweetnacl.secretbox.open(envelope.subarray(25), envelope.subarray(1, 25), wrappingKey)).toEqual(sessionDataKey);
        const serialized = JSON.stringify({ v: 2, homes: [context({ credential })] });
        expect(serialized).not.toContain(encodeBase64(contentRoot));
        expect(parseHomeRemoteAlertPreparedContextEnvelope(serialized)?.homes[0]?.credential).toEqual(credential);
        expect(parseHomeRemoteAlertPreparedContextEnvelope(serialized.replace(credential.sessionSelfWrappingKey, 'PA=='))).toBeNull();
    });
});
