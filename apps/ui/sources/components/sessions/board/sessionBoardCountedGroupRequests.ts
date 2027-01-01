import {
    readPluginDeclarativeCountedGroupRequestIdV1,
    readPluginDeclarativeDataRowsV1,
} from '@happier-dev/protocol/plugins/contributions/ui/declarativeDataV1';
import type { PluginDeclarativeDocumentNormalizationV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarativeDocument';
import type { AgentState } from '@happier-dev/session-core/state';

export function readSessionBoardCountedGroupRequestIds(document: PluginDeclarativeDocumentNormalizationV1 | null): readonly string[] {
    const ids = new Set<string>();
    for (const node of document?.nodes ?? []) {
        if (node.kind !== 'countedGroups' || node.data.kind !== 'value' || !node.requestId) continue;
        for (const row of readPluginDeclarativeDataRowsV1(node.data.value, node.rows)) {
            const id = readPluginDeclarativeCountedGroupRequestIdV1(node, row);
            if (id !== undefined) ids.add(id);
        }
    }
    return [...ids];
}

export function readSessionBoardCountedGroupRequestStates(
    ids: readonly string[],
    agentState: AgentState | null,
) {
    return Object.fromEntries(ids.map(id => {
        const completed = agentState?.completedRequests?.[id];
        if (completed?.questionV1) return [id, completed.status === 'approved' ? 'answered' : completed.status] as const;
        return [id, agentState?.requests?.[id]?.questionV1 ? 'pending' : 'unavailable'] as const;
    }));
}
