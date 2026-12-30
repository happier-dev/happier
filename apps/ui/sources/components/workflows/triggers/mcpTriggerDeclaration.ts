import type { AutomationPluginEventTrigger } from '@happier-dev/protocol/automations/automationTriggerProjectionV1';
import { readMcpEventTriggerSourceV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import type { McpServerCatalogValueSnapshot } from '@/sync/store/settings/mcpServerCatalogSnapshot';

export function readMcpTriggerDeclaration(
    catalog: McpServerCatalogValueSnapshot,
    trigger: Pick<AutomationPluginEventTrigger, 'observation' | 'eventRef'> | undefined,
) {
    if (!trigger || catalog.status !== 'ready' || !catalog.value) return { source: undefined, unavailable: false };
    const { observation, eventRef } = trigger;
    const machineId = observation.kind === 'durablePush' ? observation.endpointMaterializationRef?.machineId : observation.watcher?.machineId;
    const source = readMcpEventTriggerSourceV1(catalog.value, eventRef.localId, machineId ?? '');
    return { source, unavailable: source === null || Boolean(machineId && !source.offered) };
}
