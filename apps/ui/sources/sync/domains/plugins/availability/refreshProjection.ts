import type { ActivePluginAccountAvailabilityProjectionHydrator } from '@/sync/api/plugins/availability/pluginAvailabilityProjection';

import {
    applyPluginAccountAvailabilityProjectionRefresh,
    canMergePluginAccountAvailabilityRows,
    ensureBundledPluginUiDeclarationsLoaded,
    failPluginAccountAvailabilityProjection,
} from './projection';
import { isPluginAvailabilityResponseFailure } from './responseFailure';

/** One Sync attempt publishes readiness and preserves the owner's retry classification. */
export async function refreshPluginAccountAvailabilityProjection(
    hydrator: ActivePluginAccountAvailabilityProjectionHydrator,
    options: Readonly<{ onlyPending?: boolean; pluginIds?: readonly string[] }> = {},
): Promise<void> {
    try {
        const [projection] = await Promise.all([
            hydrator.refresh({ ...options, canMergePlugins: canMergePluginAccountAvailabilityRows }),
            ensureBundledPluginUiDeclarationsLoaded(),
        ]);
        if (options.pluginIds === undefined && projection?.pluginIds && !canMergePluginAccountAvailabilityRows(projection.scope)) {
            // The held projection changed while the row-level read was in
            // flight; the Sync owner's retry reads the whole inventory.
            hydrator.requireFullRefresh();
            throw new Error('Plugin Availability row-level read has no complete projection to merge into.');
        }
        if (projection) applyPluginAccountAvailabilityProjectionRefresh(projection);
    } catch (error) {
        if (isPluginAvailabilityResponseFailure(error)) {
            failPluginAccountAvailabilityProjection(error);
        }
        throw error;
    }
}
