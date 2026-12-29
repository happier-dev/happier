import { describe, expect, it } from "vitest";

import { resolveFeaturesFromEnv } from "./registry";
import { featuresSchema } from "./types";

describe("features/attachmentsUploadsFeature", () => {
    it.each([
        ['default', {}, true, true],
        ['upload policy disabled', { HAPPIER_FEATURE_ATTACHMENTS_UPLOADS__ENABLED: '0' }, false, false],
        ['uploads denied at build time', { HAPPIER_BUILD_FEATURES_DENY: 'attachments.uploads' }, false, false],
        ['Home pictures denied at build time', { HAPPIER_BUILD_FEATURES_DENY: 'attachments.homeSessionPictures' }, true, false],
    ] as const)('publishes the Home picture upload capability with %s', (_case, env, uploads, homePictures) => {
        expect(resolveFeaturesFromEnv(env).features.attachments).toMatchObject({
            uploads: { enabled: uploads }, homeSessionPictures: { enabled: homePictures },
        });
    });

    it.each([undefined, { enabled: 'true' }])('keeps Home picture uploads disabled when a Home sends %j', homeSessionPictures => {
        const features = featuresSchema.parse({ features: {
            attachments: { uploads: { enabled: true }, homeSessionPictures },
        } });
        expect(features.features.attachments).toMatchObject({
            uploads: { enabled: true }, homeSessionPictures: { enabled: false },
        });
    });

    it("defaults attachments uploads to enabled", () => {
        const result: any = resolveFeaturesFromEnv({} as any);
        expect(result.features?.attachments?.uploads?.enabled).toBe(true);
    });

    it("respects explicit env overrides", () => {
        const result: any = resolveFeaturesFromEnv({
            HAPPIER_FEATURE_ATTACHMENTS_UPLOADS__ENABLED: "1",
        } as any);
        expect(result.features?.attachments?.uploads?.enabled).toBe(true);
    });

    it("hard-disables attachments uploads when build policy denies the feature", () => {
        const result: any = resolveFeaturesFromEnv({
            HAPPIER_BUILD_FEATURES_DENY: "attachments.uploads",
            HAPPIER_FEATURE_ATTACHMENTS_UPLOADS__ENABLED: "1",
        } as any);
        expect(result.features?.attachments?.uploads?.enabled).toBe(false);
    });
});
