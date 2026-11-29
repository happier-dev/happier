import { expect, it } from 'vitest';
import { preloadHugeIconRegistry, resolveHugeIconGlyph } from './resolveHugeIconGlyph';

it('loads the real selected glyphs on demand, shares pending work and keeps family rules', async () => {
    expect(resolveHugeIconGlyph('file', 'regular', 'hugeicons')).toBeUndefined();
    const first = preloadHugeIconRegistry();
    expect(preloadHugeIconRegistry()).toBe(first);
    const registry = await first;
    expect(resolveHugeIconGlyph('file', 'regular', 'hugeicons')).toBe(registry.file);
    expect(resolveHugeIconGlyph('file', 'regular', 'hugeicons')).toBeDefined();
    expect(resolveHugeIconGlyph('file', 'fill', 'hugeicons')).toBeUndefined();
    expect(resolveHugeIconGlyph('star', 'regular', 'hugeicons')).toBeUndefined();
    expect(resolveHugeIconGlyph('file', 'regular', 'phosphor')).toBeUndefined();
});

// HugeiconsIcon draws path, circle, rect, line and g; it silently drops an `ellipse`, which cut the top off the
// database cylinder (DBW-UI-4 N4). Every glyph the app selects must reach it in elements it draws.
it('hands HugeiconsIcon only elements it draws, including the top of the database cylinder', async () => {
    const registry = await preloadHugeIconRegistry();
    const drawn = new Set(['path', 'circle', 'rect', 'line', 'g']);
    const undrawable = Object.entries(registry).flatMap(([name, glyph]) =>
        (glyph as unknown as ReadonlyArray<readonly [string, unknown]>).filter(([tag]) => !drawn.has(tag)).map(([tag]) => `${name}:${tag}`));
    expect(undrawable).toEqual([]);
    const database = resolveHugeIconGlyph('database', 'regular', 'hugeicons') as unknown as ReadonlyArray<readonly [string, { d?: string }]>;
    expect(database).toHaveLength(5);
    expect(database[0]).toEqual(['path', expect.objectContaining({ d: 'M4 5a8 3 0 1 0 16 0a8 3 0 1 0 -16 0', stroke: 'currentColor' })]);
});

type GlyphElement = readonly [string, Readonly<Record<string, string>>];

// The remote viewer's keys (DESIGN-REVIEW-GLASS-BAR-1129 F1–F4): one family, one hairline. A glyph drawn as a filled
// outline reads bold beside its stroked twin, a framed glyph reads as a button inside a button, and a cable on the
// keyboard reads as a face at 20 px.
it('draws the remote viewer keys in one hairline: End mirrors Home, no framed scissors, no keyboard cable', async () => {
    const registry = await preloadHugeIconRegistry();
    const glyph = (name: Parameters<typeof resolveHugeIconGlyph>[0]) =>
        resolveHugeIconGlyph(name, 'regular', 'hugeicons') as unknown as ReadonlyArray<GlyphElement>;
    for (const name of ['arrow-line-right', 'arrow-line-left', 'file-arrow-up', 'file-arrow-down', 'scissors', 'keyboard',
        'clipboard-arrow-out', 'clipboard-arrow-in'] as const) {
        const elements = glyph(name);
        expect(elements, name).toBeDefined();
        expect(elements.filter(([, attributes]) => attributes.fill !== undefined || attributes.stroke !== 'currentColor')
            .map(([tag]) => `${name}:${tag}`)).toEqual([]);
    }
    // End is Home turned left to right, stroke for stroke.
    const home = glyph('arrow-line-left');
    expect(glyph('arrow-line-right')).toEqual(home.map(([tag, attributes]) => [tag, { ...attributes, transform: 'matrix(-1 0 0 1 24 0)' }]));
    // The bare scissors and the page with its arrow inside, from the same set.
    expect(glyph('scissors')).toBe(registry.scissors);
    expect(glyph('scissors').some(([, attributes]) => attributes.d?.startsWith('M2.5 12C2.5 7.52166'))).toBe(false);
    expect(glyph('file-arrow-up').some(([, attributes]) => attributes.d?.includes('M12 13L12 18'))).toBe(true);
    // The keyboard is its key grid alone, centred in the box once its cable is gone.
    const keyboard = glyph('keyboard');
    expect(keyboard.some(([, attributes]) => attributes.d?.startsWith('M12 7V5'))).toBe(false);
    expect(keyboard.every(([, attributes]) => attributes.transform === 'translate(0 -2.5)')).toBe(true);
});
