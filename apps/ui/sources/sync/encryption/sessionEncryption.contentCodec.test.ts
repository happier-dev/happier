import { createDecipheriv } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { parseSerializedJsonValue } from '@happier-dev/protocol/crypto/serializedJsonValue';
import vectors from '../../../../../packages/protocol/src/crypto/fixtures/sessionMessageContentV1.json';
import { describe, expect, it, vi } from 'vitest';
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('@/encryption/aes', () => import('@/encryption/aes.web'));
import * as base64 from '@/encryption/base64';
import { decodeBase64 } from '@/encryption/base64';
import sodium from '@/encryption/libsodium.lib';
import { AES256Encryption, SecretBoxEncryption } from './encryptor';
import { EncryptionCache } from './encryptionCache';
import { Encryption } from './encryption';
import { SessionEncryption } from './sessionEncryption';

const key = new Uint8Array(32).fill(7);
const record = { role: 'user', content: { type: 'text', text: 'Repeated session content. '.repeat(80) } } as const;

describe('SessionMessage content codec boundary', () => {
    it('seals a reaction under the admitted Session key and binds its token to the message and actor', async () => {
        const firstSession = new SessionEncryption('first', new AES256Encryption(key), new EncryptionCache(), key);
        const secondSession = new SessionEncryption('second', new AES256Encryption(key), new EncryptionCache(), key);
        const reaction = { kind: 'unicode', emoji: '👍' } as const;
        const first = await firstSession.sealMessageReaction('first-message', 'reactor', reaction);
        const second = await secondSession.sealMessageReaction('second-message', 'reactor', reaction);
        expect(first?.encryptedPayload).toMatchObject({ t: 'encrypted' });
        expect(second?.encryptedPayload).toMatchObject({ t: 'encrypted' });
        expect(first?.equalityToken).not.toEqual(second?.equalityToken);
        expect((await firstSession.sealMessageReaction('first-message', 'reactor', reaction))?.equalityToken).toBe(first?.equalityToken);
        expect((await firstSession.sealMessageReaction('first-message', 'teammate', reaction))?.equalityToken).not.toBe(first?.equalityToken);
        expect((await new SessionEncryption('first', new AES256Encryption(new Uint8Array(32).fill(8)), new EncryptionCache(), new Uint8Array(32).fill(8))
            .sealMessageReaction('first-message', 'reactor', reaction))?.equalityToken).not.toBe(first?.equalityToken);
        if (!first) throw new Error('Reaction did not seal');
        const fact = { targetKind: 'session_message', targetId: 'first-message', actorId: 'reactor', ...first } as const;
        await expect(firstSession.openMessageReaction(fact)).resolves.toEqual(reaction);
        await expect(secondSession.openMessageReaction({ ...fact, targetId: 'second-message' })).resolves.toBeNull();
        await expect(firstSession.openMessageReaction({ ...fact, actorId: 'teammate' })).resolves.toBeNull();
    });
    it('opens a SecretBox reaction after Account recovery and keeps recovered custody read-only', async () => {
        const writer = await Encryption.create(key);
        await writer.initializeSessions(new Map([['legacy', null]]));
        const reaction = { kind: 'unicode', emoji: '👍' } as const;
        const sealed = await writer.getSessionEncryption('legacy')!.sealMessageReaction('message', 'reactor', reaction);
        if (!sealed) throw new Error('Legacy Session could not seal a reaction');

        const recovered = Encryption.createForRotatedAccount({
            readContentRoot: async () => new Uint8Array(32).fill(8),
            readHistory: { readContent: async () => null, readSecretbox: async () => key.slice() },
        });
        await recovered.initializeSessions(new Map([['legacy', null]]));
        const session = recovered.getSessionEncryption('legacy')!;
        const fact = { targetKind: 'session_message', targetId: 'message', actorId: 'reactor', ...sealed } as const;
        await expect(session.openMessageReaction(fact)).resolves.toEqual(reaction);
        await expect(session.sealMessageReaction('message', 'reactor', reaction)).resolves.toBeNull();
        await expect(session.openMessageReaction({ ...fact, targetId: 'other-message' })).resolves.toBeNull();
    });

    it('reuses one WebCrypto key across binary and Base64 Session batches for one key lifetime', async () => {
        const writer = new AES256Encryption(key);
        const otherKey = new Uint8Array(32).fill(8);
        const otherWriter = new AES256Encryption(otherKey);
        const [legacy] = await writer.encrypt([{ format: 'V0' }]);
        const [message] = await writer.encrypt([record], { contentCodec: 'session-message' });
        const [wrong] = await otherWriter.encrypt([null]);
        const wireBatch = [legacy!, message!].map(bytes => base64.encodeBase64(bytes));
        const first = new AES256Encryption(key);
        const second = new AES256Encryption(otherKey);
        const imports = vi.spyOn(globalThis.crypto.subtle, 'importKey');
        const encodes = vi.spyOn(base64, 'encodeBase64');
        const decodes = vi.spyOn(base64, 'decodeBase64');
        try {
            const failed: number[] = [];
            const [binary, wire, independent] = await Promise.all([
                first.decrypt([legacy!, message!, wrong!], { onAuthenticationFailure: index => failed.push(index) }),
                first.decryptBase64!(wireBatch),
                second.decrypt([wrong!], { onAuthenticationFailure: () => { throw new Error('Rejected correct key'); } }),
            ]);
            expect(binary).toEqual([{ format: 'V0' }, record, null]);
            expect(wire).toEqual([{ format: 'V0' }, record]);
            expect(independent).toEqual([null]);
            expect(failed).toEqual([2]);
            const counts = { keyImports: imports.mock.calls.length, base64Encodes: encodes.mock.calls.length,
                base64Decodes: decodes.mock.calls.length };
            console.info('WEB_AES_OPEN_COST', JSON.stringify(counts));
            expect(counts).toEqual({ keyImports: 2, base64Encodes: 0, base64Decodes: 2 });
        } finally {
            imports.mockRestore();
            encodes.mockRestore();
            decodes.mockRestore();
        }
    });

    it('opens the shared 0.2 and current byte frames through the UI session boundary', async () => {
        for (const vector of vectors.vectors) {
            const secret = decodeBase64(vectors.keyBase64);
            const cipher = vector.variant === 'dataKey' ? new AES256Encryption(secret) : new SecretBoxEncryption(secret);
            const session = new SessionEncryption('session', cipher, new EncryptionCache());
            await expect(session.decryptRaw(vector.ciphertextBase64)).resolves.toEqual(vector.value);
        }
    });
    for (const kind of ['aes', 'secretbox'] as const) {
        it(`${kind} compresses message writes and keeps generic session content historical`, async () => {
            const cipher = kind === 'aes' ? new AES256Encryption(key) : new SecretBoxEncryption(key);
            const session = new SessionEncryption('session', cipher, new EncryptionCache());
            const message = decodeBase64(await session.encryptRawRecord(record));
            const generic = decodeBase64(await session.encryptRaw(record));
            expect(message.byteLength).toBeLessThan(generic.byteLength);
            let opened: Uint8Array;
            if (kind === 'aes') {
                expect(message[0]).toBe(1);
                expect(generic[0]).toBe(0);
                const decipher = createDecipheriv('aes-256-gcm', key, message.subarray(1, 13));
                decipher.setAuthTag(message.subarray(-16));
                opened = Buffer.concat([decipher.update(message.subarray(13, -16)), decipher.final()]);
            } else {
                const secretbox = sodium.crypto_secretbox_open_easy(message.subarray(24), message.subarray(0, 24), key);
                if (!secretbox) throw new Error('secretbox content did not open with the Session key');
                opened = secretbox;
            }
            expect(opened[0]).toBe(1);
            expect(parseSerializedJsonValue(gunzipSync(opened.subarray(1)).toString('utf8'))).toEqual(record);
            expect(await cipher.decrypt([message, generic])).toEqual([record, record]);
        });
    }
});
