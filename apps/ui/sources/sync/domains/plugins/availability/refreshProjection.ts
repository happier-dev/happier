import type { ActivePluginAccountAvailabilityProjectionHydrator } from '@/sync/api/plugins/availability/pluginAvailabilityProjection';
import { isTransientConnectivityError } from '@/sync/runtime/connectivity/transientConnectivityErrors';

import type { PluginHostBundledUiDeclaration } from './bundledPluginUiArtifactInventory';
import {
    BundledPluginUiArtifactsLoadError,
    isTransientBundledPluginUiArtifactsError,
    markBundledPluginUiArtifactsTerminalError,
    peekBundledPluginUiArtifactsTerminalError,
} from './bundledPluginUiArtifactsLoader';
import {
    applyPluginAccountAvailabilityProjectionRefresh,
    canMergePluginAccountAvailabilityRows,
    ensureBundledPluginUiDeclarationsLoaded,
    failPluginAccountAvailabilityProjection,
} from './projection';
import { isPluginAvailabilityResponseFailure } from './responseFailure';

/**
 * A named target's contributions come from other bundled plugins. Name those
 * suppliers too: their own intent decides whether they contribute.
 */
function withBundledTargetSuppliers(
    pluginIds: readonly string[],
    bundled: readonly PluginHostBundledUiDeclaration[],
): readonly string[] {
    const named = new Set(pluginIds);
    const suppliers = bundled.filter(bundle => !named.has(bundle.pluginId)
        && bundle.targetedPluginIds?.some(targetId => named.has(targetId)) === true);
    return suppliers.length === 0 ? pluginIds : [...pluginIds, ...suppliers.map(bundle => bundle.pluginId)];
}

function classifyDeterministicRefreshError(error: unknown): Error | null {
    if (error instanceof BundledPluginUiArtifactsLoadError) {
        return error;
    }
    if (
        isPluginAvailabilityResponseFailure(error)
        || isTransientBundledPluginUiArtifactsError(error)
        || isTransientConnectivityError(error)
    ) {
        return null;
    }
    if (error instanceof Error && error.message === 'Bundled Plugin UI declarations are not prepared') {
        return markBundledPluginUiArtifactsTerminalError(error);
    }
    if (
        error instanceof TypeError
        || error instanceof ReferenceError
        || error instanceof RangeError
        || error instanceof SyntaxError
    ) {
        return markBundledPluginUiArtifactsTerminalError(error);
    }
    return null;
}

/** One Sync attempt publishes readiness and preserves the owner's retry classification. */
export async function refreshPluginAccountAvailabilityProjection(
    hydrator: ActivePluginAccountAvailabilityProjectionHydrator,
    options: Readonly<{ onlyPending?: boolean; pluginIds?: readonly string[] }> = {},
    publication = {
        canMerge: canMergePluginAccountAvailabilityRows,
        apply: applyPluginAccountAvailabilityProjectionRefresh,
        fail: failPluginAccountAvailabilityProjection,
    },
): Promise<void> {
    const terminalBundledError = peekBundledPluginUiArtifactsTerminalError();
    if (terminalBundledError) {
        throw terminalBundledError;
    }
    try {
        const bundled = ensureBundledPluginUiDeclarationsLoaded();
        const pluginIds = options.pluginIds && withBundledTargetSuppliers(options.pluginIds, await bundled);
        const [projection] = await Promise.all([
            hydrator.refresh({ ...options, ...(pluginIds ? { pluginIds } : {}), canMergePlugins: publication.canMerge }),
            bundled,
        ]);
        if (options.pluginIds === undefined && projection?.pluginIds && !publication.canMerge(projection.scope)) {
            // The held projection changed while the row-level read was in
            // flight; the Sync owner's retry reads the whole inventory.
            hydrator.requireFullRefresh();
            throw new Error('Plugin Availability row-level read has no complete projection to merge into.');
        }
        if (projection) publication.apply(projection);
    } catch (error) {
        if (isPluginAvailabilityResponseFailure(error)) {
            publication.fail(error);
        }
        const deterministic = classifyDeterministicRefreshError(error);
        if (deterministic) {
            throw deterministic;
        }
        throw error;
    }
}
