import { describe, expect, it, vi } from 'vitest';

const loadedNativeStore = vi.hoisted(() => vi.fn());

vi.mock('react-native-purchases', () => {
    loadedNativeStore();
    return { default: {} };
});

describe('web purchase adapter', () => {
    it('offers no native store adapter and never loads the native SDK', async () => {
        const { default: revenueCat } = await import('./revenueCat.web');
        expect(revenueCat).toBeNull();
        expect(loadedNativeStore).not.toHaveBeenCalled();
    });
});
