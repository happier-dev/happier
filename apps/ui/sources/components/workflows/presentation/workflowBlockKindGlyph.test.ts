import { describe, expect, it } from 'vitest';

import { isKnownIconName } from '@/components/ui/icons/iconNames';

import { WORKFLOW_BLOCK_KIND_GLYPH } from './workflowBlockKindGlyph';

describe('WORKFLOW_BLOCK_KIND_GLYPH', () => {
    it('names only glyphs the icon registry draws, so no kind shows an empty mark', () => {
        const undrawn = Object.entries(WORKFLOW_BLOCK_KIND_GLYPH).filter(([, glyph]) => !isKnownIconName(glyph));
        expect(undrawn).toEqual([]);
    });
});
