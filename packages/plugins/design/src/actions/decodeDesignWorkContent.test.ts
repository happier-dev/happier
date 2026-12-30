import { describe, expect, it } from 'vitest';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';

import { createPricingWork } from '../testkit/pricingWork.js';
import { DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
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

    it('opens a packaged Design without a default image or mode it does not have, and keeps its pictures', () => {
        const picture = { assetId: 'picture', mime: 'image/png', bytes: Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10) };
        const hero = { kind: 'image', key: 'hero', label: 'Hero' };
        const appearance = { kind: 'mode', key: 'appearance', label: 'Appearance' };
        const work = createPricingWork();
        const snapshot = JSON.stringify({ ...work, assets: [...work.assets, picture.assetId],
            parameters: [{ ...hero, defaultAssetId: 'missing' }, { ...appearance, defaultModeId: 'missing' }] });
        const pictures = work.assets.map(assetId => ({ ...picture, assetId }));
        const opened = decodeDesignWorkContent({ header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1 }, body: { mime: DESIGN_PACKAGE_MIME_V1 } },
            encodeDesignPackageV1({ snapshot, assets: [...pictures, picture] }));
        expect(opened.work.parameters).toEqual([hero, appearance]);
        expect(JSON.parse(opened.snapshot).parameters).toEqual([hero, appearance]);
        expect(opened.media?.assets.get(picture.assetId)).toEqual(picture);
    });
});
