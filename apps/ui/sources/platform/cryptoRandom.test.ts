import { afterEach, describe, expect, it, vi } from 'vitest';

import { getRandomBytes, getRandomBytesAsync } from './cryptoRandom';

const { nativeGetRandomValues } = vi.hoisted(() => ({
    nativeGetRandomValues: vi.fn((bytes: Uint8Array) => bytes.fill(0xa5)),
}));

// Vite can load the SDK source with its extensionless imports. Only its native module is stubbed.
vi.mock('expo-crypto', () => import('expo-crypto/src/Crypto'));
vi.mock('expo-crypto/src/ExpoCrypto', () => ({
    default: { getRandomValues: nativeGetRandomValues },
}));

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('platform/cryptoRandom', () => {
    it('uses secure bytes in development without a native sync hook', async () => {
        vi.stubGlobal('__DEV__', true);
        vi.stubGlobal('nativeCallSyncHook', undefined);
        const mathRandom = vi.spyOn(Math, 'random').mockReturnValue(0);

        const syncBytes = getRandomBytes(3);
        const syncRandomCalls = mathRandom.mock.calls.length;
        const asyncBytes = await getRandomBytesAsync(2);

        expect(syncRandomCalls).toBe(0);
        expect(mathRandom).not.toHaveBeenCalled();
        expect(syncBytes).toEqual(new Uint8Array([0xa5, 0xa5, 0xa5]));
        expect(asyncBytes).toEqual(new Uint8Array([0xa5, 0xa5]));
    });

    it('preserves the byte-count bounds and floors fractional counts', async () => {
        expect(getRandomBytes(0)).toEqual(new Uint8Array());
        await expect(getRandomBytesAsync(1024.5)).resolves.toHaveLength(1024);
        for (const invalid of [-0.5, 1025, NaN, Infinity]) {
            expect(() => getRandomBytes(invalid)).toThrow(TypeError);
            await expect(getRandomBytesAsync(invalid)).rejects.toThrow(TypeError);
        }
    });

    it('reports an unavailable secure source without falling back', async () => {
        const cause = new TypeError('Secure random source unavailable');
        nativeGetRandomValues.mockImplementationOnce(() => { throw cause; });
        nativeGetRandomValues.mockImplementationOnce(() => { throw cause; });
        const mathRandom = vi.spyOn(Math, 'random').mockReturnValue(0);
        const error = expect.objectContaining({ name: 'SecureRandomUnavailableError', cause });

        expect(() => getRandomBytes(3)).toThrow(error);
        await expect(getRandomBytesAsync(2)).rejects.toThrow(error);
        expect(mathRandom).not.toHaveBeenCalled();
    });
});
