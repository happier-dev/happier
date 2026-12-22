import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { readFiniteTransferConfig } from '@happier-dev/transfers/node/transferConfig';
import { describe, expect, it } from 'vitest';
import { decryptAsyncAES, encryptAsyncAES } from './rnEncryptionStub';

describe('Node AES string adapter', () => {
    it.each([
        ['a small payload', 4_096],
        ['the default transfer chunk', readFiniteTransferConfig({}).chunkSizeBytes],
    ] as const)('seals %s in the existing adapter format', async (_label, chunkBytes) => {
        const keyBase64 = encodeBase64(new Uint8Array(32).fill(42));
        const request = JSON.stringify({ payloadBase64: encodeBase64(new Uint8Array(chunkBytes).fill(127)) });

        const encrypted = await encryptAsyncAES(request, keyBase64);

        await expect(decryptAsyncAES(encrypted, keyBase64)).resolves.toBe(request);
    });
});
