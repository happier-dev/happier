import { afterEach, expect, it, vi } from 'vitest';

import { getOrCreateScopedCacheTokenKey, resetScopedCacheTokenKeysForTests } from './scopedCacheTokenKey';

afterEach(() => {
    resetScopedCacheTokenKeysForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

it('keeps bearer cache identities distinct and stable when randomUUID is unavailable', () => {
    vi.stubGlobal('crypto', {});
    vi.spyOn(Date, 'now').mockReturnValue(1000);
    const weakRandom = vi.spyOn(Math, 'random').mockReturnValue(0.5);

    const first = getOrCreateScopedCacheTokenKey('bearer-a');
    const second = getOrCreateScopedCacheTokenKey('bearer-b');

    expect(first).not.toBe(second);
    expect(getOrCreateScopedCacheTokenKey('bearer-a')).toBe(first);
    expect(first).toMatch(/^tk_rs_[0-9a-z]+$/);
    expect(weakRandom).not.toHaveBeenCalled();
});
