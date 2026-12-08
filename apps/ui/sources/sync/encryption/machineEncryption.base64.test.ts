import { describe, expect, it, vi } from 'vitest';

import * as base64 from '@/encryption/base64';
import { createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';

import { EncryptionCache } from './encryptionCache';
import { AES256Encryption, SecretBoxEncryption } from './encryptor';
import { MachineEncryption } from './machineEncryption';
import { createFakeCryptoWorker } from './nativeCryptoWorker/fakeCryptoWorker';

describe('machine ciphertext on the native crypto worker path', () => {
    it.each([
        ['AES-GCM', AES256Encryption, 'decryptAesGcmJson'],
        ['legacy secretbox', SecretBoxEncryption, 'decryptSecretboxJson'],
    ] as const)('opens %s metadata, daemon state and RPC data without a redundant ciphertext conversion', async (_name, Cipher, operation) => {
        const key = new Uint8Array(32).fill(17);
        const worker = createFakeCryptoWorker();
        const dispatch = vi.spyOn(worker, operation);
        const reference = new MachineEncryption('machine', new Cipher(key), new EncryptionCache());
        const native = new MachineEncryption('machine', new Cipher(key, {
            nativeCryptoWorker: {
                getWorker: () => worker,
                getScope: () => ({ serverId: 'home', accountId: 'account', generation: 1 }),
                getRouting: () => ({ mode: 'require', minPayloadBytes: 0 }),
            },
        }), new EncryptionCache());
        const metadata = createMachineMetadataFixture();
        const daemonState = { status: 'running' };
        const payload = { message: 'machine RPC' };
        const ciphertexts = [
            await reference.encryptMetadata(metadata),
            await reference.encryptDaemonState(daemonState),
            await native.encryptRaw(payload),
        ];
        await expect(reference.decryptRaw(ciphertexts[2])).resolves.toEqual(payload);
        const decode = vi.spyOn(base64, 'decodeBase64');
        const encode = vi.spyOn(base64, 'encodeBase64');
        try {
            await expect(native.decryptMetadata(1, ciphertexts[0])).resolves.toEqual(metadata);
            await expect(native.decryptDaemonState(1, ciphertexts[1])).resolves.toEqual(daemonState);
            await expect(native.decryptRaw(ciphertexts[2])).resolves.toEqual(payload);
            expect(dispatch).toHaveBeenCalledTimes(3);
            // The test worker decodes once at the native boundary. The JS caller has no reason to decode the same string.
            const redundantDecodes = ciphertexts.map(ciphertext =>
                decode.mock.calls.filter(([input]) => input === ciphertext).length - 1);
            const redundantEncodes = ciphertexts.map(ciphertext =>
                encode.mock.results.filter(result => result.type === 'return' && result.value === ciphertext).length);
            expect({ redundantDecodes, redundantEncodes }).toEqual({
                redundantDecodes: [0, 0, 0], redundantEncodes: [0, 0, 0],
            });
        } finally {
            decode.mockRestore();
            encode.mockRestore();
        }

        // Retained readers accept decorated Base64. The native bridge should still receive canonical ciphertext.
        await expect(native.decryptRaw(` \n${ciphertexts[2]}\n`)).resolves.toEqual(payload);
        const sentItem = dispatch.mock.lastCall?.[0].items[0];
        expect(sentItem && ('encryptedPayloadBase64' in sentItem ? sentItem.encryptedPayloadBase64 : sentItem.ciphertextBase64))
            .toBe(ciphertexts[2]);
    });
});
