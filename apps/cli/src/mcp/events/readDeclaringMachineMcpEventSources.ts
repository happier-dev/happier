import type { McpEventDefinitionV1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { readMcpServersFromCatalogSnapshotV1 } from '@happier-dev/protocol/mcp/servers/serverCatalogV1';
import { readMachineMcpServerEventsObservationV1, readMcpServerConnectionV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

type DeclaringMachineMcpEventSource = Readonly<{
    id: string;
    title: string;
    descriptors: readonly McpEventDefinitionV1[];
    /** What a running watcher was connected with: a change here, or a new test, connects it again. */
    watched?: Readonly<{ connection: ReturnType<typeof readMcpServerConnectionV1>; foundAt: number }>;
}>;

export function readDeclaringMachineMcpEventSources(snapshot: ActiveAccountSettingsSnapshot | null, machineId: string): readonly DeclaringMachineMcpEventSource[] {
    if (!snapshot?.mcpServerCatalog) return [];
    const read = readMcpServersFromCatalogSnapshotV1({ snapshot: snapshot.mcpServerCatalog, strictMode: false });
    if (read.status !== 'ready') return [];
    return read.settings.servers.flatMap(server => {
        const observation = readMachineMcpServerEventsObservationV1(server, read.settings.bindings, machineId);
        return observation && observation.descriptors.length > 0
            ? [{ id: server.id, title: server.title ?? server.name, descriptors: observation.descriptors,
                watched: { connection: readMcpServerConnectionV1(server), foundAt: observation.configUpdatedAt } }]
            : [];
    });
}
