import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import type { SavedDatabaseQueryRefV1 } from '@happier-dev/database-protocol/v1';
import type { Disposable, PluginContributionRef, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ActionsService, PluginActionReadInvalidation } from '@happier-dev/plugin-sdk/actions';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';

import { readAnalyticsView } from './viewStorage.js';
import { isDatabaseQueryAnalyticsViewV1, type AnalyticsViewDefinitionV1 } from './viewContract.js';
import { collectorViewIsRemote, productAnalyticsSource } from './viewProductAnalytics.js';

type ViewSource = { kind: 'database'; ref: SavedDatabaseQueryRefV1 } | ReturnType<typeof productAnalyticsSource>;

function observeViewSource(source: ViewSource, queryReadAction: PluginContributionRef,
    actions: Pick<ActionsService, 'observe'>, invalidate: Parameters<ActionsService['observe']>[2],
    signal: AbortSignal, machineId?: string) {
    return source.kind === 'database'
        ? actions.observe(queryReadAction, source.ref, invalidate, { signal })
        : actions.observe(source.action, source.input, invalidate, { signal, ...(machineId ? { machineId } : {}) });
}

export async function observePinnedAnalyticsViewSource(view: AnalyticsViewDefinitionV1 & { artifactId: string },
    queryReadAction: PluginContributionRef, actions: Pick<ActionsService, 'observe'>,
    invalidate: PluginActionReadInvalidation, signal: AbortSignal): Promise<Disposable> {
    if (isDatabaseQueryAnalyticsViewV1(view)) {
        return observeViewSource({ kind: 'database', ref: view.source.savedQuery }, queryReadAction, actions, invalidate, signal);
    }
    const source = productAnalyticsSource(view);
    // Product series are revision-pinned. A changed Artifact can also invalidate that pin.
    const artifact = await actions.observe('artifact.get', { artifactId: view.artifactId }, invalidate, { signal });
    if (source.kind === 'collector' && view.source.query.operation === 'breakdown') return artifact;
    try {
        const machineId = source.kind === 'collector' ? source.machineId : undefined;
        const watch = await observeViewSource(source, queryReadAction, actions, invalidate, signal, machineId);
        return { async dispose() { await Promise.all([artifact.dispose(), watch.dispose()]); } };
    } catch (error) {
        try { await artifact.dispose(); } catch { /* Preserve the source's admission failure. */ }
        throw error;
    }
}

type AnalyticsViewObservationContext = Pick<PluginInvocationContext, 'signal' | 'chosenMachine' | 'caller' | 'requesterAccount'> & {
    services: {
        actions: Pick<ActionsService, 'execute' | 'observe'>;
        logger?: PluginInvocationContext['services']['logger'];
    };
};

export async function observeAnalyticsView(
    artifactId: string,
    queryReadAction: PluginContributionRef,
    invalidate: PluginActionReadInvalidation,
    context: AnalyticsViewObservationContext,
    hostedOnly = false,
): Promise<Disposable> {
    const { signal, services: { actions, logger } } = context;
    if (hostedOnly) {
        // Both App mounts already re-evaluate placement when this Artifact changes.
        // The Account Resource observes the hosted data source for this placement.
        const view = await readAnalyticsView(context, artifactId);
        if (!isDatabaseQueryAnalyticsViewV1(view)) {
            const source = productAnalyticsSource(view);
            if (source.kind === 'hosted') return observeViewSource(source, queryReadAction, actions, invalidate, signal);
        }
        return { dispose() {} };
    }
    let active = true;
    const isActive = () => active && !signal.aborted;
    let source: { value: ViewSource; watch: Disposable } | undefined;
    let artifact: Disposable | undefined;

    async function bindSource() {
        const view = await readAnalyticsView(context, artifactId);
        if (!isActive()) return;
        const placement = isDatabaseQueryAnalyticsViewV1(view)
            ? { kind: 'database' as const, ref: view.source.savedQuery }
            : productAnalyticsSource(view);
        const value = placement.kind !== 'database' && collectorViewIsRemote(placement, context.chosenMachine?.machineId)
            ? undefined
            : placement;
        if (pluginJsonValuesEqual(source?.value ?? null, value ?? null)) return;
        const previous = source;
        source = undefined;
        await previous?.watch.dispose();
        if (!value || !isActive()) return;
        const watch = await observeViewSource(value, queryReadAction, actions, notify, signal);
        if (isActive()) source = { value, watch };
        else await watch.dispose();
    }

    // The host keeps this observer across document reads. An exact Artifact
    // change can repin the source, so settle the watch before waking the read.
    let pending = Promise.resolve();
    const notify = Object.assign(() => { if (isActive()) invalidate(); }, {
        retire(error?: Parameters<PluginActionReadInvalidation['retire']>[0]) {
            if (isActive()) invalidate.retire(error);
        },
    });
    const onArtifact = () => {
        pending = pending.then(() => isActive() ? bindSource() : undefined)
            .then(notify, error => notify.retire(isPluginError(error) ? error : undefined));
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
            logger?.warn('Failed to release Analytics View observation after admission failed.');
        }
        throw error;
    }
}
