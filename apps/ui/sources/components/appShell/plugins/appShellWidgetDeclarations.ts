import { loadDaemonMergedProjectionCacheEntry, type DaemonProjectionSectionDemand } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { matchesProjectionCurrentness } from '@/agents/backendCatalog/projectionCurrentness';
import { createPluginConnectionSettlement } from '@/components/plugins/surfaces/connectionSettlement';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { MOUNTED_PLUGIN_UI_SECTIONS, mountedPluginUiSections, PRESENTED_PLUGIN_SLICE_SECTIONS, slicePluginSections } from '@/sync/domains/plugins/ui/projectionSections';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { getMachineContributionRegistryProjectionRevision, subscribeMachineContributionRegistryProjectionInvalidation } from '@/sync/ops/machineContributionRegistryProjectionRevision';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { getPreferredLanguage } from '@/text';

import type { AppShellPluginProjectionTarget, AppShellPluginUiProjectionPublication } from './appShellPluginUiProjectionPublication';
import type { AppShellMachineActionPreparation, AppShellMachineActionRequest, AppShellWidgetDeclarationRequest } from './committedPluginUiProjection';

/**
 * Asks one Machine for these sections and waits until AppShell, which only observes answers, has published them.
 * A registry change retires an answer that AppShell will never publish, so the question is asked again. The wait
 * ends on the Machine's own report too: away, refused or removed. Returns the last answer.
 */
async function readMachineUntilPublished(
    publication: Pick<AppShellPluginUiProjectionPublication, 'getSnapshot' | 'subscribe'>,
    lifetime: ActiveServerAccountScopeLifetime,
    target: AppShellPluginProjectionTarget,
    sections: DaemonProjectionSectionDemand,
    { signal, isCurrent, isPublished }: Readonly<{ signal: AbortSignal; isCurrent(): boolean; isPublished(): boolean }>,
) {
    const { machineId } = target;
    const settlement = createPluginConnectionSettlement();
    // Every Machine report, not only the 'committed' ones: another Machine still establishing would hide this one leaving.
    const unsubscribeReports = publication.subscribe(settlement.notify);
    const unsubscribeRegistry = subscribeMachineContributionRegistryProjectionInvalidation(target, settlement.notify);
    const retirement = lifetime.onRetire(settlement.notify);
    try {
        for (;;) {
            const answer = await loadDaemonMergedProjectionCacheEntry({ ...target, accountLifetime: lifetime, sections, reuseFreshReady: true, signal });
            if (!isCurrent() || answer?.kind !== 'ready') return answer;
            const isRetired = () => !matchesProjectionCurrentness(answer, { locale: getPreferredLanguage(), accountScope: lifetime.scope,
                projectionRevision: getMachineContributionRegistryProjectionRevision(target) });
            await settlement.wait({ signal, isCurrent, isPending: () => {
                const snapshot = publication.getSnapshot();
                const phase = snapshot.currentnessForActiveAccountByMachineId.get(machineId)?.phase;
                return !isPublished() && !isRetired() && phase !== 'unavailable' && phase !== 'retainedOffline'
                    && snapshot.projectionTargets.some(candidate => candidate.machineId === machineId);
            } });
            if (!isCurrent() || isPublished() || !isRetired()) return answer;
        }
    } finally {
        retirement.dispose();
        unsubscribeRegistry();
        unsubscribeReports();
    }
}

export async function prepareAppShellWidgetDeclarations(
    publication: Pick<AppShellPluginUiProjectionPublication, 'getSnapshot' | 'subscribe'>,
    lifetime: ActiveServerAccountScopeLifetime,
    request: AppShellWidgetDeclarationRequest,
    signal: AbortSignal,
): Promise<boolean> {
    if (!areServerAccountScopesEqual(request.scope, lifetime.scope)) return false;
    const isCurrent = () => !signal.aborted && lifetime.isCurrent() && publication.getSnapshot().accountLifetime === lifetime;
    if (!isCurrent()) return false;
    await getSyncSingleton().ensurePluginAccountAvailability(signal);
    if (!isCurrent()) return false;
    const installed = readPluginAccountAvailability(lifetime.scope).readInstalledPlugins();
    if (installed.kind !== 'available') return false;

    // Account declarations already supply the bundled and portable UI. A Machine
    // census alone can name an outside-author install without its UI declaration.
    const machineIds = new Set<string>();
    for (const plugin of installed.plugins) {
        if (request.pluginId !== undefined && plugin.pluginId !== request.pluginId) continue;
        for (const installation of plugin.installations) {
            if (installation.uiDeclarationState !== 'known') machineIds.add(installation.materialization.machineId);
        }
    }
    const isCovered = (id: string) => {
        const report = publication.getSnapshot().currentnessForActiveAccountByMachineId.get(id);
        return report?.phase === 'current' || (report?.phase === 'establishing' && (
            MOUNTED_PLUGIN_UI_SECTIONS.every(section => report.currentPresentationSections?.includes(section))
            || (request.pluginId !== undefined && report.mountedPresentationPluginIds?.has(request.pluginId) === true
                && report.currentPresentationSections?.includes('familiesById.subjectKinds') === true)));
    };
    if (!machineIds.size) return false;

    const settlement = createPluginConnectionSettlement();
    const unsubscribe = publication.subscribe(settlement.notify, 'committed');
    const retirement = lifetime.onRetire(settlement.notify);
    try {
        // The Availability answer can supply targets that were absent before the first census.
        await settlement.wait({ signal, isCurrent, isPending: () => publication.getSnapshot().accountCensusPending });
        if (!isCurrent()) return false;
        const relevant = publication.getSnapshot().projectionTargets.filter(({ machineId }) => machineIds.has(machineId));
        const targets = relevant.filter(({ machineId }) =>
            !isCovered(machineId) && publication.getSnapshot().currentnessForActiveAccountByMachineId.get(machineId)?.phase !== 'retainedOffline');
        const hasCoverage = () => relevant.some(target => isCovered(target.machineId));
        if (!targets.length) return hasCoverage();

        const sections = request.pluginId === undefined ? MOUNTED_PLUGIN_UI_SECTIONS : mountedPluginUiSections(request.pluginId);
        await Promise.all(targets.map(target => readMachineUntilPublished(publication, lifetime, target, sections,
            { signal, isCurrent, isPublished: () => isCovered(target.machineId) })));
        return isCurrent() && hasCoverage();
    } finally {
        retirement.dispose();
        unsubscribe();
    }
}

/**
 * An agent, the CLI or a Workflow can address a Machine's client Action while no surface presents that
 * plugin. Reads its slices from the calling Machine and holds its executable demand until `release`.
 * A Machine that is away or refuses keeps its own reason.
 */
export async function prepareAppShellMachineAction(
    publication: Pick<AppShellPluginUiProjectionPublication, 'getSnapshot' | 'subscribe' | 'readMachineActionProjection' | 'publishMountedActions'>,
    lifetime: ActiveServerAccountScopeLifetime,
    { scope, machineId, identity }: AppShellMachineActionRequest,
    signal: AbortSignal,
): Promise<AppShellMachineActionPreparation | null> {
    const isCurrent = () => !signal.aborted && lifetime.isCurrent() && publication.getSnapshot().accountLifetime === lifetime;
    if (!areServerAccountScopesEqual(scope, lifetime.scope) || !isCurrent()) return null;
    // The Account census creates the Machine's publication target.
    if (publication.getSnapshot().accountCensusPending) {
        await getSyncSingleton().ensurePluginAccountAvailability(signal);
        if (!isCurrent()) return null;
    }
    const readReport = () => publication.getSnapshot().currentnessForActiveAccountByMachineId.get(machineId);
    const { pluginId } = identity;
    const isPresented = () => {
        const report = readReport();
        return report?.phase === 'current' || report?.presentedPluginIds?.has(pluginId) === true
            || report?.mountedPresentationPluginIds?.has(pluginId) === true;
    };
    if (!isPresented()) {
        const answer = await readMachineUntilPublished(publication, lifetime, { machineId, serverId: lifetime.scope.serverId },
            slicePluginSections(PRESENTED_PLUGIN_SLICE_SECTIONS, pluginId), { signal, isCurrent, isPublished: isPresented });
        if (!isCurrent()) return null;
        if (answer?.kind === 'error') return { reasonCode: answer.reason };
        if (answer?.kind === 'unsupported') return { reasonCode: 'plugin_daemon_unsupported' };
        if (answer?.kind !== 'ready') return null;
        if (!isPresented()) {
            const reasonCode = readReport()?.unavailableReasonCode;
            return reasonCode ? { reasonCode } : null;
        }
    }
    const projection = publication.readMachineActionProjection({ machineId, identity });
    if (!projection || !isCurrent()) return null;
    const owner = Symbol('routed client Action');
    publication.publishMountedActions(owner, lifetime, { projection });
    return { projection, release: () => publication.publishMountedActions(owner, lifetime, null) };
}
