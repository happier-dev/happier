import { loadDaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { createPluginConnectionSettlement } from '@/components/plugins/surfaces/connectionSettlement';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { MOUNTED_PLUGIN_UI_SECTIONS, mountedPluginUiSections } from '@/sync/domains/plugins/ui/projectionSections';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';

import type { AppShellPluginUiProjectionPublication } from './appShellPluginUiProjectionPublication';
import type { AppShellWidgetDeclarationRequest } from './committedPluginUiProjection';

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
        const answered = await Promise.all(targets.map(async target => {
            const input = await loadDaemonMergedProjectionInputs({ ...target, accountLifetime: lifetime, sections, signal });
            return input?.pluginProjectionV2 ? target.machineId : null;
        }));
        if (!isCurrent()) return false;

        // The passive AppShell reader must publish the answer before the catalogue can use it.
        await settlement.wait({ signal, isCurrent, isPending: () => {
            const snapshot = publication.getSnapshot();
            return answered.some(id => {
                if (!id || isCovered(id) || !snapshot.projectionTargets.some(target => target.machineId === id)) return false;
                const phase = snapshot.currentnessForActiveAccountByMachineId.get(id)?.phase;
                return phase !== 'unavailable' && phase !== 'retainedOffline';
            });
        } });
        return isCurrent() && hasCoverage();
    } finally {
        retirement.dispose();
        unsubscribe();
    }
}
