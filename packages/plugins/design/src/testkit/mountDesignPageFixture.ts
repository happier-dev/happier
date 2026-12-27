import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { mountDesignPage } from '../ui/mountDesignPage.js';

/** Design tests provide only the surface facts and host methods their scenario uses. */
export function mountDesignPageFixture(context: unknown): Promise<void> {
    const fixture = context as RenderContext;
    return mountDesignPage({
        ...fixture,
        hostApi: {
            // Design V2 publishes selection context (d57ceda6022); model that host boundary here.
            ...fixture.hostApi,
            publishCurrentUiContext: fixture.hostApi.publishCurrentUiContext ?? (() => {}),
            readResource: fixture.hostApi.readResource ?? (async () => { throw new Error('Unexpected Resource read'); }),
            watchResource: fixture.hostApi.watchResource ?? (async () => ({ dispose: () => {} })),
        },
    });
}
