import { VoiceTrackedSessionAddressV1Schema } from '@happier-dev/protocol/sessions/follow/voiceTrackedTargetsCompatibilityV1';
import { isPluginDeclarativeDataNodeV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarativeDataV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { PluginDeclarativeNodeV2 } from '@happier-dev/protocol/plugins/contributions/ui/v2';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isSameWidgetDefinitionV1, widgetCandidateDefinitionV1, readWidgetDefinitionResourcesV1, WidgetSurfaceReadV1Schema, type WidgetSurfaceReadV1 } from '@happier-dev/protocol/widgets';
import { readInputPath } from '@happier-dev/protocol/inputs';
import { isUsageBuiltinWidgetId } from '@/components/settings/usage/widgets/usageBuiltinWidgetId';
import { readMountedUsageWidgetRefresh } from '@/sync/domains/usage/mountedUsageWidgetRefresh';
import type { PluginUiResourceEntry } from '@happier-dev/plugin-ui/advanced';
import type { PluginUiResourceSnapshot } from '@happier-dev/plugin-ui/hostApi';
import { resolveWidgetPlacementBySurface } from '@/sync/domains/plugins/ui/widgetContract';
import { readPluginUiContributionOrigin, resolvePluginUiExecutionDeclaration } from '@/sync/domains/plugins/ui/projectionUnion';
import { readCompletePluginUiResourceDeclarations, readPluginUiResourceProjection } from '@/sync/domains/plugins/ui/projection';
import { acquirePluginContextualResourceStore, createPluginDeclaredResourceStore } from '@/components/plugins/surfaces/PluginContextualResourceStoreProvider';
import { resolveDeclarativeDataResourceBinding } from '@/components/plugins/surfaces/declarativeDataSource';
import { readCurrentAppShellPluginUiExecutionOriginCandidates, readCurrentAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { describeAuthoredWidgetDefinitionV1, readWidgetDescriptor } from '@/components/widgets/widgetCatalog';
import { readWidgetActionRuntimeV1, readWidgetSurfaceActionPortV1 } from './widgetCatalogActionDeps';
import type { LazyActionAccountContext } from './actionAccountContext';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { resolveMountedWidgetAreaLayoutSelectionOwner, type WidgetAreaLayoutSelectionOwner } from '@/sync/domains/widgets/widgetAreaLayoutSelection';
import { resolveCallerHostedHtmlResourceBindingV1 } from '@/components/ui/surfaces/hostedHtml/sessionCallerHostedHtmlRequestController';

const unavailable = (errorCode = 'widget_refresh_unavailable'): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode });

/** Cancellation releases the Action's await without cancelling the mounted Resource. */
function awaitWidgetRefresh<T>(refresh: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return refresh;
    return new Promise((resolve, reject) => {
        const abort = () => { cleanup(); reject(Object.assign(new Error('Resource operation was aborted'), { code: 'plugin_resource_aborted' })); };
        const cleanup = () => signal.removeEventListener('abort', abort);
        signal.addEventListener('abort', abort, { once: true });
        refresh.then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
        if (signal.aborted) abort();
    });
}

async function refreshEntry(entry: PluginUiResourceEntry, signal?: AbortSignal): Promise<PluginUiResourceSnapshot> {
    signal?.throwIfAborted();
    // Retaining the entry after starting Refresh avoids a second baseline read.
    const refresh = entry.refresh({ supersede: true });
    const release = entry.subscribe(() => {}, false);
    try { return await awaitWidgetRefresh(refresh, signal); }
    finally { release(); }
}

function refreshEntries(entries: readonly PluginUiResourceEntry[], signal?: AbortSignal): Promise<PluginUiResourceSnapshot[]> {
    return Promise.all(Array.from(new Set(entries), entry => refreshEntry(entry, signal)));
}

/** Admit the qualified instance before reaching its native owner or declared plugin Resources. */
export function createWidgetRefreshActionDepsV1(account: LazyActionAccountContext | null | undefined, deps: ActionExecutorDeps): Pick<ActionExecutorDeps, 'widgetRefresh'> {
    if (!account) return {};
    return { widgetRefresh: async ({ ref, context, signal }) => {
        account.assertCurrent();
        const owner = ref.surface.owner;
        let mountedOwner: WidgetAreaLayoutSelectionOwner | undefined;
        const isAreaCurrent = () => mountedOwner?.isCurrent() ?? true;
        // The admitted page port already supplies its captured context. Reverse
        // dispatch has none and must resolve the same current owner as selection.
        if ((owner.kind === 'project' || owner.kind === 'corePage' || owner.kind === 'pluginArea')
            && !sameStrictJsonValue(context.widgetAreaContext?.surface, ref.surface)) {
            const mounted = resolveMountedWidgetAreaLayoutSelectionOwner(ref.surface);
            if ('ok' in mounted) return mounted;
            context = { ...context, widgetAreaContext: { surface: ref.surface, values: mounted.providedContext } };
            mountedOwner = mounted;
        }
        if (!deps.widgetInputs || !account.accountLifetime) return unavailable();
        const port = readWidgetSurfaceActionPortV1(deps, ref.surface);
        if (!port) return unavailable();
        let state: WidgetSurfaceReadV1 | ActionExecuteFailure;
        if (mountedOwner) {
            // The captured read re-admits the page's declared context and host
            // port lifetime; a mounted address alone grants neither.
            const result = await mountedOwner.read(ref.surface, signal);
            if (!result.ok) return result;
            const parsed = WidgetSurfaceReadV1Schema.safeParse(result.result);
            if (!parsed.success || !sameStrictJsonValue(parsed.data.surface, ref.surface)) return unavailable('invalid_widget_area_result');
            state = parsed.data;
        } else state = await port.read(ref.surface, context, signal);
        if (!isAreaCurrent()) return unavailable('widget_area_scope_retired');
        if ('ok' in state) return state;
        const instance = state.instances.find(row => row.instance.id === ref.instanceId)?.instance;
        if (!instance) return unavailable('widget_instance_not_found');
        const definition = instance.definition;
        if (definition.kind === 'artifact' && ref.surface.accountId !== account.accountId) return unavailable('widget_definition_unavailable');
        const authored = definition.kind === 'inline' ? definition.definition
            : definition.kind === 'artifact' ? await deps.widgetDefinitionArtifacts?.get(definition.artifactId, signal) : null;
        account.assertCurrent();
        const builtin = definition.kind === 'builtin' ? definition : authored?.body.kind === 'builtin' ? authored.body : null;
        if (builtin) {
            if (!isUsageBuiltinWidgetId(builtin.id)) return unavailable();
            if (signal?.aborted) return unavailable('cancelled');
            if (!isAreaCurrent()) return unavailable('widget_area_scope_retired');
            const usage = readMountedUsageWidgetRefresh(ref, builtin.id, account.accountLifetime.scope);
            if (!usage) return unavailable();
            const refreshed = await awaitWidgetRefresh(usage.refresh(context), signal).catch(error => {
                if (signal?.aborted) return unavailable('cancelled');
                throw error;
            });
            account.assertCurrent();
            if (!refreshed) return unavailable();
            if (!refreshed.ok) return refreshed;
            return sameStrictJsonValue(refreshed.result, { status: 'refreshed' }) && isAreaCurrent() && usage.isCurrent()
                ? { ok: true, result: { ref, status: 'refreshed' } } : unavailable();
        }
        if (definition.kind !== 'installed' && !authored) return unavailable();
        const installedDefinition = definition.kind === 'installed' ? definition : authored?.body.kind === 'installed' ? authored.body : null;
        // Currentness owns the phase: while a trusted installation's Machine
        // projection has not answered, a missing or incomplete declaration is
        // pending, not unavailable. The fact is published with declarations.
        const projectionUnavailable = () => unavailable(installedDefinition && readCurrentAppShellPluginUiExecutionOriginCandidates(
            installedDefinition.surface.pluginId, { scope: { serverId: account.serverId, accountId: account.accountId }, declarationsOnly: true },
        ).establishingTargets.length
            ? 'widget_projection_establishing' : 'widget_projection_unavailable');
        if (installedDefinition && !readWidgetDescriptor(readCurrentAppShellPluginUiProjection(), installedDefinition)) {
            const refusal = projectionUnavailable();
            if (refusal.errorCode === 'widget_projection_establishing') return refusal;
        }
        const resolved = await deps.widgetInputs.resolve({ ref, instance, context, admission: 'execution', ...(signal ? { signal } : {}) });
        account.assertCurrent();
        if (!isAreaCurrent()) return unavailable('widget_area_scope_retired');
        if (resolved.status !== 'ready') return unavailable(`widget_inputs_${resolved.status}`);
        const initial = await readWidgetActionRuntimeV1(ref.surface, account, signal, undefined, deps);
        const matches = (candidate: NonNullable<ReturnType<typeof readWidgetDescriptor>>) => installedDefinition !== null
            && isSameWidgetDefinitionV1(widgetCandidateDefinitionV1(candidate), installedDefinition);
        const installedSeed = ('ok' in initial ? undefined : initial.candidates.find(matches))
            ?? (installedDefinition ? readWidgetDescriptor(readCurrentAppShellPluginUiProjection(), installedDefinition) : null);
        const seed = authored && (definition.kind === 'artifact' || definition.kind === 'inline')
            ? describeAuthoredWidgetDefinitionV1(authored, definition, installedSeed) : installedSeed;
        if (!seed) return unavailable();
        const parsedSession = seed.sessionInputPath ? VoiceTrackedSessionAddressV1Schema.safeParse(readInputPath(resolved.input, seed.sessionInputPath)) : null;
        if (parsedSession && (!parsedSession.success || !areServerProfileIdentifiersEquivalent(parsedSession.data.serverId, account.serverId))) return unavailable();
        if (seed.target === 'session' && !parsedSession?.success) return unavailable();
        const selectedRuntime = parsedSession?.success ? await readWidgetActionRuntimeV1(ref.surface, account, signal, parsedSession.data, deps) : initial;
        if (!isAreaCurrent()) return unavailable('widget_area_scope_retired');
        if ('ok' in selectedRuntime) return selectedRuntime;
        const runtime = { ...selectedRuntime, isCurrent: () => isAreaCurrent() && selectedRuntime.isCurrent() };
        if (definition.kind === 'artifact') {
            const current = await deps.widgetDefinitionArtifacts?.get(definition.artifactId, signal);
            account.assertCurrent();
            if (!current || !sameStrictJsonValue(current, authored)) return unavailable('widget_definition_changed');
        }
        if (authored?.body.kind === 'html') {
            const declarations = readWidgetDefinitionResourcesV1(authored);
            if (!declarations.length || !runtime.projection || !runtime.isCurrent()) return unavailable();
            const target = { machineId: runtime.machineId, serverId: runtime.machineId ? account.serverId : null,
                projection: runtime.projection, isCurrent: runtime.isCurrent };
            const resources = declarations.map(reference => ({ reference, binding: resolveCallerHostedHtmlResourceBindingV1({
                target, reference, serverId: account.serverId, sessionId: parsedSession?.success ? parsedSession.data.sessionId : undefined,
                launchInput: resolved.input,
            }) }));
            // Refresh has no physical mount identity; surface-only reads remain
            // unavailable, just as they do for declarative Resource refresh.
            if (resources.some(row => !row.binding)) return unavailable();
            const leases = resources.map(row => acquirePluginContextualResourceStore({ ...row.binding!,
                pluginId: row.reference.pluginId, accountLifetime: account.accountLifetime! }));
            try {
                if (leases.some(lease => !lease)) return unavailable();
                const entries = resources.map((row, index) => leases[index]!.store.getEntry(row.reference));
                const results = await refreshEntries(entries, signal);
                account.assertCurrent();
                if (!runtime.isCurrent()) return unavailable();
                const failed = results.find(snapshot => snapshot.error || !snapshot.value);
                return failed ? unavailable(failed.error?.code ?? 'plugin_resource_unavailable')
                    : { ok: true, result: { ref, status: 'refreshed' } };
            } finally { for (const lease of leases) lease?.dispose(); }
        }
        if (authored?.body.kind === 'declarative') {
            const nodes: PluginDeclarativeNodeV2[] = [authored.body.document.root];
            const resources = [];
            while (nodes.length) {
                const node = nodes.pop()!;
                if (isPluginDeclarativeDataNodeV1(node) && node.data.kind === 'resource') {
                    const admitted = resolveDeclarativeDataResourceBinding({ projection: runtime.projection, input: resolved.input,
                        machineId: runtime.machineId, serverId: account.serverId, accountLifetime: account.accountLifetime,
                        ...(parsedSession?.success ? { sessionId: parsedSession.data.sessionId } : {}), isCurrent: runtime.isCurrent,
                        requireReadAuthority: true }, node);
                    if (!admitted.ok) return unavailable(admitted.errorCode);
                    resources.push(admitted);
                }
                if ('children' in node) nodes.push(...node.children);
            }
            if (!resources.length) return unavailable();
            // Admit every exact declaration before issuing reads. A surface-only
            // source has no Action mount identity and therefore fails closed above.
            const leases = resources.map(row => acquirePluginContextualResourceStore(row.binding));
            try {
                if (leases.some(lease => !lease)) return unavailable();
                const entries = resources.map((row, index) => leases[index]!.store.getEntry(row.resource));
                const results = await refreshEntries(entries, signal);
                account.assertCurrent();
                if (!runtime.isCurrent()) return unavailable();
                const failed = results.find(snapshot => snapshot.error || !snapshot.value);
                return failed ? unavailable(failed.error?.code ?? 'plugin_resource_unavailable')
                    : { ok: true, result: { ref, status: 'refreshed' } };
            } finally { for (const lease of leases) lease?.dispose(); }
        }
        const candidate = runtime.candidates.find(matches);
        if (!candidate?.resources?.length || candidate.sessionInputPath !== seed.sessionInputPath || !runtime.projection || !runtime.isCurrent()) return unavailable();
        if (!installedDefinition) return unavailable();
        const match = resolveWidgetPlacementBySurface(runtime.projection, installedDefinition.surface);
        if (match.kind !== 'unique') return unavailable();
        const declarations = candidate.resources.map(resource => readPluginUiResourceProjection(runtime.projection?.resourcesById, resource));
        if (declarations.some(resource => !resource)) return projectionUnavailable();
        const machineResource = declarations.find(resource => resource?.execution?.target !== 'account');
        const executionPlacement = machineResource
            ? resolvePluginUiExecutionDeclaration(match.placement, { machineResource }) : match.placement;
        if (!executionPlacement) return unavailable();
        const origin = readPluginUiContributionOrigin(executionPlacement);
        const machineId = runtime.machineId ?? (origin?.phase === 'current' && origin.interactionEnabled ? origin.machineId : null);
        if (machineResource && !machineId || (origin?.serverId && !areServerProfileIdentifiersEquivalent(origin.serverId, account.serverId))) return unavailable();
        const occurrenceId = executionPlacement.occurrenceId;
        if (typeof occurrenceId !== 'string' || !occurrenceId) return unavailable();
        const resourcesById = readCompletePluginUiResourceDeclarations(runtime.projection, installedDefinition.surface.pluginId,
            runtime.projection.installedPackagesById[installedDefinition.surface.pluginId]?.occurrenceId);
        if (resourcesById === undefined) return projectionUnavailable();
        const store = createPluginDeclaredResourceStore({ accountLifetime: account.accountLifetime,
            pluginId: installedDefinition.surface.pluginId, machineId, serverId: account.serverId,
            expectedCallerOccurrenceId: occurrenceId, resourcesById, resourceDeclarationsComplete: true,
            ...(parsedSession?.success ? { sessionId: parsedSession.data.sessionId } : {}) });
        if (!store) return unavailable();
        try {
            // Resolve every declaration/context before issuing any read. Surface
            // provenance cannot be invented from an instance ref or physical host.
            const entries = candidate.resources.map(resource => store.getEntry(resource));
            const results = await refreshEntries(entries, signal);
            account.assertCurrent();
            if (!runtime.isCurrent()) return unavailable();
            const failed = results.find(snapshot => snapshot.error || !snapshot.value);
            return failed ? unavailable(failed.error?.code ?? 'plugin_resource_unavailable')
                : { ok: true, result: { ref, status: 'refreshed' } };
        } catch (error) {
            account.assertCurrent();
            const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : undefined;
            return unavailable(code === 'plugin_resource_context_unavailable' ? undefined : code);
        } finally { store.dispose(); }
    } };
}
