import { expect, it, vi } from 'vitest';

vi.unmock('./iconRegistry.generated');
vi.unmock('./iconRegistryHuge.generated');

import { isKnownIconName } from './iconNames';
import { preloadPhosphorIconRegistry, resolvePhosphorIconGlyph } from './resolvePhosphorIconGlyph';

it('loads the Phosphor fallback registry only on demand while keeping the allowlist synchronous', async () => {
    expect(isKnownIconName('file')).toBe(true);
    expect(isKnownIconName('backspace')).toBe(true);
    expect(isKnownIconName('star')).toBe(true);
    expect(isKnownIconName('not-a-real-glyph')).toBe(false);

    expect(resolvePhosphorIconGlyph('file')).toBeUndefined();
    const first = preloadPhosphorIconRegistry();
    expect(preloadPhosphorIconRegistry()).toBe(first);
    const registry = await first;
    expect(resolvePhosphorIconGlyph('file')).toBe(registry.file);
    expect(resolvePhosphorIconGlyph('backspace')).toBe(registry.backspace);
});
