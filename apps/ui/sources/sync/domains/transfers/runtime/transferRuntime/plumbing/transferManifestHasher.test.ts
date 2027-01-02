import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { installOptionalNativeModuleForTests } from '@/dev/expoModulesCoreStub';

import { createTransferManifestHasher } from './transferManifestHasher';

describe('createTransferManifestHasher', () => {
    it('uses one native SHA-256 stream and preserves the exact chunk views', () => {
        const lengths: number[] = [];
        const restore = installOptionalNativeModuleForTests('HappierCryptoWorker', {
            Sha256: class {
                private readonly hasher = createHash('sha256');
                update(bytes: Uint8Array) {
                    lengths.push(bytes.byteLength);
                    this.hasher.update(bytes);
                }
                digestHex() { return this.hasher.digest('hex'); }
            },
        });
        try {
            const stream = createTransferManifestHasher();
            stream.update(Uint8Array.of(255, 97, 98, 255).subarray(1, 3));
            stream.update(Uint8Array.of(255, 99).subarray(1));
            expect(stream.digestManifestHash()).toBe('sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
            expect(lengths).toEqual([2, 1]);
            expect(() => stream.update(new Uint8Array(0))).toThrow('Transfer manifest hasher already finalized');
        } finally {
            restore();
        }
    });

    it('computes the canonical manifest incrementally across destination-sized chunks', () => {
        const chunks = [
            new TextEncoder().encode('bounded '),
            new TextEncoder().encode('memory '),
            new TextEncoder().encode('download'),
        ];
        const hasher = createTransferManifestHasher();

        for (const chunk of chunks) {
            hasher.update(chunk);
        }

        const expected = createHash('sha256')
            .update(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))))
            .digest('hex');
        expect(hasher.digestManifestHash()).toBe(`sha256:${expected}`);
    });
});
