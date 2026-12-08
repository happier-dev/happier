import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { mountDesignPage } from '../ui/mountDesignPage.js';

/** Design tests provide only the surface facts and host methods their scenario uses. */
export function mountDesignPageFixture(context: unknown): Promise<void> {
    return mountDesignPage(context as RenderContext);
}
