import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installOptionalNativeModuleForTests } from '../dev/expoModulesCoreStub';

const nativeCrypto = { getRandomValues: vi.fn<(bytes: Uint8Array) => void>() };
const restoreNativeCrypto = installOptionalNativeModuleForTests('ExpoCrypto', nativeCrypto);
afterAll(restoreNativeCrypto);

const { getRandomBytes, getRandomBytesAsync } = await import('./cryptoRandom');

describe('platform secure random bytes', () => {
    beforeEach(() => {
        vi.stubGlobal('__DEV__', true);
        vi.stubGlobal('nativeCallSyncHook', undefined);
        nativeCrypto.getRandomValues.mockReset().mockImplementation((bytes) => {
            bytes.set([21, 107, 241]);
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('never draws from Math.random on development web without a native call hook', () => {
        const weakRandom = vi.spyOn(Math, 'random').mockReturnValue(0);
        const bytes = getRandomBytes(3);

        expect(weakRandom).not.toHaveBeenCalled();
        expect(bytes).toEqual(new Uint8Array([21, 107, 241]));
    });

    it('fails with a typed error when the secure platform source is unavailable', async () => {
        nativeCrypto.getRandomValues.mockImplementation(() => {
            throw new TypeError('secure random unavailable');
        });
        const weakRandom = vi.spyOn(Math, 'random').mockReturnValue(0);
        const error = expect.objectContaining({ code: 'secure_random_unavailable' });

        expect(() => getRandomBytes(3)).toThrow(error);
        await expect(getRandomBytesAsync(3)).rejects.toThrow(error);
        expect(weakRandom).not.toHaveBeenCalled();
    });
});
