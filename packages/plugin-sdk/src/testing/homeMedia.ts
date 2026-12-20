/** @moduleRealm daemon */
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { createHomeMediaService } from '@happier-dev/cli-common/plugins/registration';
import { PluginError } from '../errors.js';

/** Substitute Home discovery/HTTP boundaries while retaining real media admission. */
export function createPluginHomeMediaFixture(boundary: Readonly<{
    surface: Parameters<typeof createHomeMediaService>[0]['surface'];
    readAskBeforeLoadingExternalGifs(): boolean;
    isBundled: boolean;
    features: unknown;
    request: Parameters<typeof createHomeMediaService>[0]['request'];
}>) {
    const features = boundary.features == null ? undefined : FeaturesResponseSchema.parse(boundary.features);
    return createHomeMediaService({ surface: boundary.surface,
        readAskBeforeLoadingExternalGifs: boundary.readAskBeforeLoadingExternalGifs, isBundled: boundary.isBundled, readFeatures: () => features,
        request: boundary.request, fail(code): never { throw new PluginError({ code }); } });
}
