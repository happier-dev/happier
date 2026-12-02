import { describe, expect, it } from 'vitest';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import { createPricingWork } from '../testkit/pricingWork.js';
import { decodeDesignWorkContent } from './designActions.js';

describe('decodeDesignWorkContent', () => {
    const body = JSON.stringify(createPricingWork());

    it('opens a Design work, and refuses a frozen preview unless the reader admits previews', () => {
        expect(decodeDesignWorkContent({ header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1 }, body }).work.roots).toEqual(['pricing', 'onboarding', 'components']);
        // Every writer reads through the default: a frozen preview is never a Work it can change.
        expect(() => decodeDesignWorkContent({ header: { kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1 }, body })).toThrow(/not a Design work/u);
        // The viewer admits the preview's frozen snapshot, the same Work shape.
        expect(decodeDesignWorkContent({ header: { kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1 }, body }, undefined, { admit: 'work-or-preview' }).work.roots)
            .toEqual(['pricing', 'onboarding', 'components']);
    });
});
