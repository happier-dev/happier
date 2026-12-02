import { afterEach, expect, it, vi } from 'vitest';

import { createScopedCacheTokenKeyRegistry } from './scopedCacheTokenKey';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

it('keeps bearer credentials in separate cache scopes without Web Crypto randomUUID', () => {
    vi.stubGlobal('crypto', {});
    vi.spyOn(Date, 'now').mockReturnValue(0);
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const registry = createScopedCacheTokenKeyRegistry();

    const first = registry.getOrCreate('first-credential', 2);
    const second = registry.getOrCreate('second-credential', 2);

    expect(first).not.toBe(second);
    expect(registry.getOrCreate('first-credential', 2)).toBe(first);
});
