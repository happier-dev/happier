import type { SavedDatabaseQueryRefV1 } from '@happier-dev/database-protocol/v1';
import type { Disposable, PluginContributionRef, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ActionsService, PluginActionReadInvalidation } from '@happier-dev/plugin-sdk/actions';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';

import { readAnalyticsView } from './viewStorage.js';
import { isDatabaseQueryAnalyticsViewV1, type AnalyticsViewDefinitionV1 } from './viewContract.js';
import { readHostedProductAnalyticsSource } from './viewProductAnalytics.js';

type ViewSource = { kind: 'database'; ref: SavedDatabaseQueryRefV1 }
    | { kind: 'hosted'; operand: NonNullable<ReturnType<typeof readHostedProductAnalyticsSource>> };

function readViewSource(view: AnalyticsViewDefinitionV1): ViewSource | undefined {
    if (isDatabaseQueryAnalyticsViewV1(view)) return { kind: 'database', ref: view.source.savedQuery };
    const operand = readHostedProductAnalyticsSource(view);
    return operand && { kind: 'hosted', operand };
}

function observeViewSource(source: ViewSource, queryReadAction: PluginContributionRef,
    actions: Pick<ActionsService, 'observe'>, invalidate: Parameters<ActionsService['observe']>[2], signal: AbortSignal) {
    return source.kind === 'database'
        ? actions.observe(queryReadAction, source.ref, invalidate, { signal })
        : actions.observe(source.operand.action, source.operand.input, invalidate, { signal });
}

export async function observePinnedAnalyticsViewSource(view: AnalyticsViewDefinitionV1 & { artifactId: string },
    queryReadAction: PluginContributionRef, actions: Pick<ActionsService, 'observe'>,
    invalidate: PluginActionReadInvalidation, signal: AbortSignal): Promise<Disposable> {
    const source = readViewSource(view);
    if (source?.kind === 'database') return observeViewSource(source, queryReadAction, actions, invalidate, signal);
    // Product series are revision-pinned. A changed Artifact can also invalidate that pin.
    const artifact = await actions.observe('artifact.get', { artifactId: view.artifactId }, invalidate, { signal });
    if (!source) return artifact;
    try {
        const watch = await observeViewSource(source, queryReadAction, actions, invalidate, signal);
        return { async dispose() { await Promise.all([artifact.dispose(), watch.dispose()]); } };
    } catch (error) {
        try { await artifact.dispose(); } catch { /* Preserve the source's admission failure. */ }
        throw error;
    }
}

export async function observeAnalyticsView(
    artifactId: string,
    queryReadAction: PluginContributionRef,
    invalidate: PluginActionReadInvalidation,
    context: PluginInvocationContext,
): Promise<Disposable> {
    const { signal, services: { actions, logger } } = context;
    let active = true;
    const isActive = () => active && !signal.aborted;
    let source: { value: ViewSource; watch: Disposable } | undefined;
    let artifact: Disposable | undefined;

    async function bindSource() {
        const view = await readAnalyticsView(context, artifactId);
        if (!isActive()) return;
        const value = readViewSource(view);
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
