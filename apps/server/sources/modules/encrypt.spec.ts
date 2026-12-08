import { describe, expect, it } from 'vitest';
import { decryptBytes, encryptBytes, encryptBytesChunks, initEncrypt, readSealedKeyId,
    symmetricEnvelopeOverheadBytes } from './encrypt';

describe('server sealed storage key rotation', () => {
    it('opens legacy data using the exact master secret from the supplied Home environment', async () => {
        const path = ['storage', 'legacy-environment'];
        const value = new TextEncoder().encode('private value');
        const legacySecret = 'legacy storage key with trailing space ';
        await initEncrypt(legacySecret);
        const sealed = encryptBytes(path, value);

        await initEncrypt(undefined, undefined, { HANDY_MASTER_SECRET: legacySecret });
        expect(decryptBytes(path, sealed)).toEqual(value);
    });

    it('reads legacy and previous-key values across rotations and seals new values with the active key', async () => {
        const path = ['storage', 'rotation-test'];
        const value = new TextEncoder().encode('private value');
        await initEncrypt('legacy signing key');
        const legacy = encryptBytes(path, value);

        await initEncrypt('legacy signing key', {
            active: { id: 'key-a', secret: 'storage key a' }, previous: [],
        });
        expect(decryptBytes(path, legacy)).toEqual(value);
        const first = encryptBytes(path, value);
        expect(readSealedKeyId(first)).toBe('key-a');

        await initEncrypt('legacy signing key', {
            active: { id: 'key-b', secret: 'storage key b' },
            previous: [{ id: 'key-a', secret: 'storage key a' }],
        });
        expect(decryptBytes(path, legacy)).toEqual(value);
        expect(decryptBytes(path, first)).toEqual(value);
        const second = encryptBytes(path, value);
        expect(readSealedKeyId(second)).toBe('key-b');
        expect(decryptBytes(path, second)).toEqual(value);
    });

    it('refuses a sealed row whose key ID is unavailable', async () => {
        const path = ['storage', 'unavailable-key'];
        await initEncrypt('legacy signing key', {
            active: { id: 'old', secret: 'old storage key' }, previous: [],
        });
        const sealed = encryptBytes(path, new TextEncoder().encode('private value'));
        await initEncrypt('legacy signing key', {
            active: { id: 'new', secret: 'new storage key' }, previous: [],
        });
        expect(() => decryptBytes(path, sealed)).toThrow();
    });

    it('requires the active storage key to differ from the signing secret', async () => {
        await expect(initEncrypt('shared secret', {
            active: { id: 'key-a', secret: 'shared secret' }, previous: [],
        })).rejects.toThrow();
    });

    it('keeps streamed private-file size and decryption correct under a key-ID envelope', async () => {
        const path = ['storage', 'private-file'];
        const value = new TextEncoder().encode('private file content');
        await initEncrypt('legacy signing key', {
            active: { id: 'key-a', secret: 'storage key a' }, previous: [],
        });
        async function* source() { yield value.subarray(0, 7); yield value.subarray(7); }
        const chunks: Uint8Array[] = [];
        for await (const chunk of encryptBytesChunks(path, source())) chunks.push(chunk);
        const sealed = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
        let offset = 0;
        for (const chunk of chunks) { sealed.set(chunk, offset); offset += chunk.length; }
        expect(sealed.length).toBe(value.length + symmetricEnvelopeOverheadBytes);
        expect(decryptBytes(path, sealed)).toEqual(value);
    });
});
