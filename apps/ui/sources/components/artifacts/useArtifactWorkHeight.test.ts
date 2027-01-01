import { expect, it } from 'vitest';

import { artifactFrameHeight } from './useArtifactWorkHeight';

it('ends a hosted page above the phone bar and never makes it too small to use', () => {
    const phone = { most: 543, windowHeight: 844, covered: 90 };
    expect(275 + artifactFrameHeight({ ...phone, top: 275 })).toBeLessThan(844 - 90);
    expect(artifactFrameHeight({ ...phone, top: 60 })).toBe(543);
    expect(artifactFrameHeight({ ...phone, top: 700 })).toBe(320);
    expect(artifactFrameHeight({ ...phone, top: null })).toBe(543);
    expect(artifactFrameHeight({ most: 675, windowHeight: 900, covered: 0, top: 400 })).toBe(675);
});
