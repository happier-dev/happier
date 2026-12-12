import type { TreeRowKind } from '@/components/ui/treeDragDrop';

import type { SessionListTreeDragSource, SessionListTreeModel } from './sessionListTreeTypes';

function collectDescendantRowIds(params: Readonly<{
    tree: SessionListTreeModel;
    sourceRowId: string;
}>): Set<string> {
    const descendants = new Set<string>([params.sourceRowId]);
    const rowMetadataById = params.tree.rowMetadataById;
    const sourceMetadata = rowMetadataById.get(params.sourceRowId);
    if (sourceMetadata && sourceMetadata.kind === 'session') {
        return descendants;
    }
    const notDescendant = new Set<string>();
    const path: string[] = [];
    const maxSteps = rowMetadataById.size;
    for (const metadata of rowMetadataById.values()) {
        const rowId = metadata.rowId;
        if (!metadata.parentRowId || descendants.has(rowId) || notDescendant.has(rowId)) continue;
        path.length = 0;
        path.push(rowId);
        let cursor: string | null = metadata.parentRowId;
        let isDesc = false;
        while (cursor !== null) {
            if (descendants.has(cursor)) {
                isDesc = true;
                break;
            }
            if (notDescendant.has(cursor)) {
                break;
            }
            const parentMeta = rowMetadataById.get(cursor);
            if (!parentMeta) break;
            path.push(cursor);
            cursor = parentMeta.parentRowId;
            if (path.length > maxSteps) break;
        }
        const targetSet = isDesc ? descendants : notDescendant;
        for (let i = 0; i < path.length; i += 1) {
            targetSet.add(path[i]!);
        }
    }
    return descendants;
}

export function buildSessionListDragSource(params: Readonly<{
    tree: SessionListTreeModel;
    sourceRowId: string;
}>): SessionListTreeDragSource {
    const metadata = params.tree.rowMetadataById.get(params.sourceRowId);
    if (!metadata) {
        throw new Error(`Unknown session list drag source: ${params.sourceRowId}`);
    }
    const kind: TreeRowKind = metadata.kind === 'session' ? 'leaf' : 'container';
    return {
        id: metadata.rowId,
        kind,
        excludedDescendantIds: kind === 'container'
            ? collectDescendantRowIds(params)
            : new Set([metadata.rowId]),
        metadata,
    };
}
