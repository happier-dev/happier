import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

const nobleSha256Spy = vi.hoisted(() => ({
    fn: vi.fn<(data: Uint8Array | string) => void>(),
}));

vi.mock('@noble/hashes/sha2.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@noble/hashes/sha2.js')>();
    const wrappedSha256 = Object.assign(
        (data: Parameters<typeof actual.sha256>[0]) => {
            nobleSha256Spy.fn(data);
            return actual.sha256(data);
        },
        actual.sha256,
    );
    return {
        ...actual,
        sha256: wrappedSha256,
    };
});

import {
    installOptionalNativeModuleForTests,
    requireNativeModule,
} from '@/dev/expoModulesCoreStub';
import { encodeBase64 } from '@/encryption/base64';
import {
    createBinaryContentEncryption,
    hashBinaryContent,
    openBinaryContent,
    sealBinaryContent,
} from './binaryContent';

type NativeExpoCryptoModule = Readonly<{
    digest: (algorithm: string, output: Uint8Array, data: BufferSource) => void;
    digestAsync: (algorithm: string, data: BufferSource) => Promise<ArrayBuffer>;
}>;

const realNativeExpoCrypto = requireNativeModule<NativeExpoCryptoModule>('ExpoCrypto');

const cleanups: Array<() => void> = [];

function installNativeExpoCryptoSpy() {
    const digestSpy = vi.fn((algorithm: string, output: Uint8Array, data: BufferSource) => {
        realNativeExpoCrypto.digest(algorithm, output, data);
    });
    const uninstall = installOptionalNativeModuleForTests('ExpoCrypto', { digest: digestSpy });
    cleanups.push(uninstall);
    return digestSpy;
}

function nodeSha256Hex(bytes: Uint8Array): string {
    return createHash('sha256').update(bytes).digest('hex');
}

function fillDeterministicBytes(length: number, seed: number): Uint8Array {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
        bytes[i] = (i * 31 + seed) & 0xff;
    }
    return bytes;
}

afterEach(() => {
    while (cleanups.length > 0) {
        cleanups.pop()!();
    }
    nobleSha256Spy.fn.mockClear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('binaryContent native JSI ExpoCrypto SHA-256', () => {
    it('matches node:crypto SHA-256 byte-for-byte across empty, small, multi-MB, and non-zero byteOffset subarrays via native JSI without pure-JS fallback', () => {
        vi.stubGlobal('crypto', {});
        const digestSpy = installNativeExpoCryptoSpy();

        const empty = new Uint8Array(0);
        const small = new TextEncoder().encode('abc');
        const multiMb = fillDeterministicBytes(2 * 1024 * 1024 + 137, 17);

        const paddedSmall = fillDeterministicBytes(64, 3);
        const smallSubarray = paddedSmall.subarray(13, 47);

        const paddedMultiMb = fillDeterministicBytes(2 * 1024 * 1024 + 512, 91);
        const multiMbSubarray = paddedMultiMb.subarray(173, 173 + 2 * 1024 * 1024 + 19);

        const cases: ReadonlyArray<Readonly<{ label: string; bytes: Uint8Array; expected?: string }>> = [
            {
                label: 'empty',
                bytes: empty,
                expected: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
            },
            {
                label: 'small',
                bytes: small,
                expected: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
            },
            { label: 'small-subarray', bytes: smallSubarray },
            { label: 'multi-mb', bytes: multiMb },
            { label: 'multi-mb-subarray', bytes: multiMbSubarray },
        ];

        for (const testCase of cases) {
            const actual = hashBinaryContent(testCase.bytes);
            const expected = testCase.expected ?? nodeSha256Hex(testCase.bytes);
            expect(actual, testCase.label).toBe(expected);
        }

        expect(digestSpy).toHaveBeenCalledTimes(cases.length);
        expect(nobleSha256Spy.fn).toHaveBeenCalledTimes(0);

        // Verify zero-copy view preservation for ArrayBuffer-backed subarrays (non-zero byteOffset).
        const subarrayCall = digestSpy.mock.calls[2]!;
        expect(subarrayCall[0]).toBe('SHA-256');
        expect(subarrayCall[1]).toBeInstanceOf(Uint8Array);
        expect(subarrayCall[1].byteLength).toBe(32);
        const passedSubarray = subarrayCall[2] as Uint8Array;
        expect(passedSubarray.buffer).toBe(smallSubarray.buffer);
        expect(passedSubarray.byteOffset).toBe(smallSubarray.byteOffset);
        expect(passedSubarray.byteLength).toBe(smallSubarray.byteLength);
    });

    it('isolates SharedArrayBuffer-backed subarray views into an ArrayBuffer before calling native JSI ExpoCrypto.digest', () => {
        vi.stubGlobal('crypto', {});
        const digestSpy = installNativeExpoCryptoSpy();

        const shared = new SharedArrayBuffer(40);
        const backing = new Uint8Array(shared);
        backing.set(fillDeterministicBytes(40, 5));
        const view = backing.subarray(7, 31);

        const actual = hashBinaryContent(view);
        expect(actual).toBe(nodeSha256Hex(new Uint8Array(view)));
        expect(digestSpy).toHaveBeenCalledTimes(1);
        expect(nobleSha256Spy.fn).toHaveBeenCalledTimes(0);

        const passed = digestSpy.mock.calls[0]![2] as Uint8Array;
        expect(passed.buffer).toBeInstanceOf(ArrayBuffer);
        expect(passed.byteLength).toBe(view.byteLength);
    });

    it('falls back cleanly to pure-JS SHA-256 with identical digests when native ExpoCrypto.digest is unavailable', () => {
        const payloads = [
            new Uint8Array(0),
            new TextEncoder().encode('hello happier'),
            fillDeterministicBytes(1024 + 29, 11).subarray(19, 900),
        ];

        // Case 1: optional native module returns null (Web / Node without ExpoCrypto).
        for (const payload of payloads) {
            expect(hashBinaryContent(payload)).toBe(nodeSha256Hex(payload));
        }
        expect(nobleSha256Spy.fn).toHaveBeenCalledTimes(payloads.length);

        // Case 2: ExpoCrypto exists without synchronous `digest` (e.g. Web shape exposing only `digestAsync`).
        nobleSha256Spy.fn.mockClear();
        const uninstallWebLike = installOptionalNativeModuleForTests('ExpoCrypto', {
            digestAsync: realNativeExpoCrypto.digestAsync,
        });
        cleanups.push(uninstallWebLike);

        for (const payload of payloads) {
            expect(hashBinaryContent(payload)).toBe(nodeSha256Hex(payload));
        }
        expect(nobleSha256Spy.fn).toHaveBeenCalledTimes(payloads.length);
    });

    it('uses native JSI SHA-256 inside openBinaryContent and fails closed on tampering or native digest errors', async () => {
        vi.stubGlobal('crypto', {});
        const digestSpy = installNativeExpoCryptoSpy();

        const plaintext = fillDeterministicBytes(4096 + 13, 23);
        const reference = {
            blobId: 'e8eb80ae-7e18-4bbe-8c0e-c9d762787a86',
            mime: 'application/octet-stream',
            sizeBytes: plaintext.byteLength,
            sha256: hashBinaryContent(plaintext),
        };
        const encryption = createBinaryContentEncryption(new Uint8Array(32).fill(7));
        const sealed = await sealBinaryContent(plaintext, 'e2ee', encryption);

        digestSpy.mockClear();
        nobleSha256Spy.fn.mockClear();

        const opened = await openBinaryContent({
            reference,
            content: sealed,
            mode: 'e2ee',
            encryption,
        });
        expect(opened).toEqual(plaintext);
        expect(digestSpy).toHaveBeenCalledTimes(1);
        expect(nobleSha256Spy.fn).toHaveBeenCalledTimes(0);

        // Tampered byte in plain payload fails closed with binary_content_unavailable.
        const tampered = new Uint8Array(plaintext);
        tampered[123] = (tampered[123] ?? 0) ^ 0x01;
        await expect(openBinaryContent({
            reference,
            content: { t: 'plain', v: encodeBase64(tampered) },
            mode: 'plain',
            encryption: null,
        })).rejects.toMatchObject({ code: 'binary_content_unavailable' });

        // Present native digest throwing fails closed (never returns zeroed hash or unverified bytes).
        digestSpy.mockImplementationOnce(() => {
            throw new Error('native_digest_failed');
        });
        expect(() => hashBinaryContent(plaintext)).toThrow('native_digest_failed');
        expect(nobleSha256Spy.fn).toHaveBeenCalledTimes(0);

        digestSpy.mockImplementationOnce(() => {
            throw new Error('native_digest_failed');
        });
        await expect(openBinaryContent({
            reference,
            content: { t: 'plain', v: encodeBase64(plaintext) },
            mode: 'plain',
            encryption: null,
        })).rejects.toThrow('native_digest_failed');
    });
});
