import { describe, expect, it } from 'vitest';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';

import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { createSessionDataKeyHydrationPlan, hydrateSessionDataKeys } from '@/sync/encryption/sessionDataKeyHydration';
import { createEmbedEncryption } from './createEmbedEncryption';

const randomBytes = (length: number) => new Uint8Array(length).fill(7);

describe('ephemeral embed encryption', () => {
    it('opens the real session envelope through canonical hydration and decrypts session content', async () => {
        const root = await createEmbedEncryption();
        const dataKey = new Uint8Array(32).fill(11);
        const envelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
            purpose: 'session',
            suite: 'legacy',
            dataKey, recipientPublicKey: decodeBase64(root.embedPublicKey, 'base64url'), randomBytes,
        }), 'base64');
        const sessionDataKeys = new Map<string, Uint8Array>();
        const plan = createSessionDataKeyHydrationPlan({
            sessions: [{ id: 's', encryptionMode: 'e2ee', dataEncryptionKey: envelope, viewerRole: 'recipient' }],
            credentialKind: 'keyless', sessionDataKeys,
        });
        const result = await hydrateSessionDataKeys({ plan, encryption: root.encryption, sessionDataKeys });
        expect(result.states.get('s')).toBe('ready');
        expect(result.sessionKeys.get('s')).toEqual(dataKey);
        await root.encryption.initializeSessions(result.sessionKeys);
        const session = root.encryption.getSessionEncryption('s')!;
        const ciphertext = await session.encryptRaw({ role: 'user', content: 'hello' });
        expect(await session.decryptRaw(ciphertext)).toEqual({ role: 'user', content: 'hello' });
        root.encryption.removeSessionEncryption('s');
        for (const key of sessionDataKeys.values()) key.fill(0);
        root.dispose();
    });

    it('classifies a wrong recipient key as unopenable without the Account fallback', async () => {
        const root = await createEmbedEncryption();
        const wrongRoot = await createEmbedEncryption();
        const envelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
            purpose: 'session',
            suite: 'legacy',
            dataKey: new Uint8Array(32).fill(11),
            recipientPublicKey: decodeBase64(wrongRoot.embedPublicKey, 'base64url'), randomBytes,
        }), 'base64');
        const result = await hydrateSessionDataKeys({
            plan: createSessionDataKeyHydrationPlan({
                sessions: [{ id: 's', encryptionMode: 'e2ee', dataEncryptionKey: envelope, viewerRole: 'recipient' }],
                credentialKind: 'keyless', sessionDataKeys: new Map(),
            }),
            encryption: root.encryption, sessionDataKeys: new Map(),
        });
        expect(result.states.get('s')).toBe('unopenable_envelope');
        expect(result.sessionKeys.has('s')).toBe(false);
        root.dispose();
        wrongRoot.dispose();
    });

    it('wipes the frame key on disposal', async () => {
        const root = await createEmbedEncryption();
        const privateKey = root.encryption.getContentPrivateKey();
        root.dispose();
        expect(privateKey.every((byte) => byte === 0)).toBe(true);
    });
});
