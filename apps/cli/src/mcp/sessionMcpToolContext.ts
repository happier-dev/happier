import type { AgentCompositionToolSelection } from '@/plugins/runtime/hooks/execution/dispatchAgentTurnHooks';
import type { ProjectedPluginToolCatalogEntry } from '@/plugins/runtime/toolCatalog';
import type { HappyMcpSessionClient } from './startHappyServer';
import type { createSessionMcpToolInventory } from './server/sessionMcpToolInventory';

export function filterPluginToolsForActiveAgentComposition(
    pluginToolCatalog: readonly ProjectedPluginToolCatalogEntry[],
    selection: AgentCompositionToolSelection | null | undefined,
): readonly ProjectedPluginToolCatalogEntry[] {
    if (!selection || selection.managedPluginIds.length === 0) {
        return pluginToolCatalog;
    }
    const managedPluginIds = new Set(selection.managedPluginIds);
    const selectedToolIds = new Set(selection.selectedTools.map(
        (tool) => `${tool.pluginId}/${tool.localId}`,
    ));
    const currentUnmanagedTools = pluginToolCatalog.filter((tool) => {
        const separatorIndex = tool.toolId.indexOf('/');
        const pluginId = separatorIndex > 0 ? tool.toolId.slice(0, separatorIndex) : null;
        return pluginId === null || !managedPluginIds.has(pluginId);
    });
    const selectedTurnTools = selection.selectedToolBindings.flatMap((binding) => {
        const separatorIndex = binding.tool.toolId.indexOf('/');
        const pluginId = separatorIndex > 0 ? binding.tool.toolId.slice(0, separatorIndex) : null;
        const occurrenceId = binding.expectedContributorOccurrenceId.trim();
        if (
            pluginId === null
            || !managedPluginIds.has(pluginId)
            || !selectedToolIds.has(binding.tool.toolId)
            || occurrenceId.length === 0
        ) {
            return [];
        }
        return [Object.freeze({
            ...binding.tool,
            expectedContributorOccurrenceId: occurrenceId,
        })];
    });
    // The supplied catalog remains the sole current catalog for unmanaged tools.
    // Managed selections use only the process occurrence admitted for this
    // turn; a missing/invalid binding fails closed instead of rereading a
    // replacement plugin after a reload.
    return Object.freeze([
        ...currentUnmanagedTools,
        ...selectedTurnTools,
    ].sort((left, right) => left.name.localeCompare(right.name) || left.toolId.localeCompare(right.toolId)));
}

export async function readCurrentPluginToolCatalog(
    client: HappyMcpSessionClient,
    inventory: ReturnType<typeof createSessionMcpToolInventory>,
    signal?: AbortSignal,
): Promise<readonly ProjectedPluginToolCatalogEntry[]> {
    return filterPluginToolsForActiveAgentComposition(
        await inventory.readPluginToolCatalog(signal),
        client.getActiveAgentCompositionToolSelection?.() ?? null,
    );
}

export function readMcpToolExecutionSignal(client: HappyMcpSessionClient, requestSignal?: AbortSignal): AbortSignal | undefined {
    const signals = [requestSignal, client.getHostTurnAbortSignal?.(), client.getRuntimeLifetimeSignal?.()]
        .filter((signal): signal is AbortSignal => Boolean(signal));
    return signals.length > 1 ? AbortSignal.any(signals) : signals[0];
}
