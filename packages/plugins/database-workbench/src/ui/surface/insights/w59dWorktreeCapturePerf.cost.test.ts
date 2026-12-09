import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('W59-D database-workbench WorktreeCaptureQueries performance cost contracts', () => {
    it('caches Intl.NumberFormat and hoists TextDecoder out of decode and render hot paths', () => {
        const source = readFileSync(
            fileURLToPath(new URL('./WorktreeCaptureQueries.tsx', import.meta.url)),
            'utf8',
        );
        const listFnStart = source.indexOf('function CaptureQueryList');
        expect(listFnStart).toBeGreaterThan(-1);
        const listFnBody = source.slice(listFnStart);
        // On HEAD: CaptureQueryList constructs `new Intl.NumberFormat(locale)` on every render with lostObservations > 0.
        expect(listFnBody).not.toContain('new Intl.NumberFormat(');
        // On HEAD: queryListProjection.decode allocates `new TextDecoder()` on every resource update.
        const decodeStart = source.indexOf('decode({ bytes }');
        expect(decodeStart).toBeGreaterThan(-1);
        const decodeSlice = source.slice(decodeStart, listFnStart);
        expect(decodeSlice).not.toContain('new TextDecoder()');
    });
});
