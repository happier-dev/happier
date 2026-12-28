import { expect, it } from 'vitest';

import { manifest } from '../../examples/public-authoring/index.js';

it('publishes the review reference and structural attachment without Composer placements', () => {
    const { composerReferences, composerAttachments, composerControls, composerRegions } = manifest.contributes;
    expect(composerReferences?.map(reference => reference.id)).toEqual(['review-references']);
    expect(composerAttachments?.map(attachment => attachment.id)).toEqual(['review-label']);
    expect(composerAttachments?.[0]?.picker).toBeUndefined();
    expect(composerControls ?? []).toEqual([]);
    expect(composerRegions ?? []).toEqual([]);
});
