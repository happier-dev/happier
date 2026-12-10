import assert from 'node:assert/strict';
import test from 'node:test';
import { createGlyphFieldSampler } from './glyph-field.mjs';
import { PLANET_PALETTES } from './planet.mjs';

test('W80-WEB-A17 F2: equivalent quiet-zone rect arrays reuse the cached field mask without bumping revision', () => {
    const sampleField = createGlyphFieldSampler();
    const palette = PLANET_PALETTES.dark;
    const planet = { cx: 720, cy: 320, R: 180 };
    const first = sampleField(
        { mode: 'still', strength: 0.6, seed: 7, planet, quiet: [{ x: 0, y: 120, width: 640, height: 120, level: 0, feather: 120 }] },
        0, 1280, 240, 2, 'dark', palette,
    );
    const rev1 = first.revision;
    const second = sampleField(
        { mode: 'still', strength: 0.6, seed: 7, planet, quiet: [{ x: 0, y: 120, width: 640, height: 120, level: 0, feather: 120 }] },
        0, 1280, 240, 2, 'dark', palette,
    );
    assert.equal(second, first);
    assert.equal(second.revision, rev1, 'equal quiet-zone rects must not recompute field mask');

    // Changing any quiet-zone field MUST invalidate and bump revision.
    const third = sampleField(
        { mode: 'still', strength: 0.6, seed: 7, planet, quiet: [{ x: 0, y: 140, width: 640, height: 120, level: 0, feather: 120 }] },
        0, 1280, 240, 2, 'dark', palette,
    );
    assert.equal(third.revision, rev1 + 1);
});
