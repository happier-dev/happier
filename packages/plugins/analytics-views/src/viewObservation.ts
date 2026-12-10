import type { SavedDatabaseQueryRefV1 } from '@happier-dev/database-protocol/v1';
import type { Disposable, PluginContributionRef, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginActionReadInvalidation } from '@happier-dev/plugin-sdk/actions';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';

import { readAnalyticsView } from './viewStorage.js';

export async function observeAnalyticsView(
    artifactId: string,
    queryReadAction: PluginContributionRef,
    invalidate: PluginActionReadInvalidation,
    context: PluginInvocationContext,
): Promise<Disposable> {
    const { signal, services: { actions, logger } } = context;
    let active = true;
    const isActive = () => active && !signal.aborted;
    let source: { ref: SavedDatabaseQueryRefV1; watch: Disposable } | undefined;
    let artifact: Disposable | undefined;

    async function bindSource() {
        const view = await readAnalyticsView(context, artifactId);
        if (!isActive()) return;
        const ref = view.source.kind === 'database-query' ? view.source.savedQuery : undefined;
        if (pluginJsonValuesEqual(source?.ref ?? null, ref ?? null)) return;
        const previous = source;
        source = undefined;
        await previous?.watch.dispose();
        if (!ref || !isActive()) return;
        const watch = await actions.observe(queryReadAction, ref, notify, { signal });
        if (isActive()) source = { ref, watch };
        else await watch.dispose();
    }

    // The host keeps this observer across document reads. An exact Artifact
    // change can repin the source, so settle the watch before waking the read.
    let pending = Promise.resolve();
    const notify = () => { if (isActive()) invalidate(); };
    const onArtifact = () => {
        pending = pending.then(() => isActive() ? bindSource() : undefined)
            // The read Action delivers the source owner's typed refusal.
            .then(notify, notify);
    };

    async function dispose() {
        active = false;
        await Promise.all([artifact?.dispose(), source?.watch.dispose()]);
    }

    try {
        artifact = await actions.observe('artifact.get', { artifactId }, onArtifact, { signal });
        const ready = pending.then(bindSource);
        pending = ready.catch(() => {});
        await ready;
        return { dispose };
    } catch (error) {
        try {
            await dispose();
        } catch {
            logger.warn('Failed to release Analytics View observation after admission failed.');
        }
        throw error;
    }
}
