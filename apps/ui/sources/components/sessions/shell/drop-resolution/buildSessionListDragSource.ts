import type { TreeRowKind } from '@/components/ui/treeDragDrop';

import type { SessionListTreeDragSource, SessionListTreeModel } from './sessionListTreeTypes';

export function buildSessionListDragSource(params: Readonly<{
    tree: SessionListTreeModel;
    sourceRowId: string;
}>): SessionListTreeDragSource {
    const metadata = params.tree.rowMetadataById.get(params.sourceRowId);
    if (!metadata) {
        throw new Error(`Unknown session list drag source: ${params.sourceRowId}`);
    }
    const kind: TreeRowKind = metadata.kind === 'session' ? 'leaf' : 'container';
    const excludedDescendantIds = new Set([metadata.rowId]);
    let folderBranchHeight = metadata.kind === 'folder' ? 1 : 0;
    if (kind === 'container') {
        // The list projection includes collapsed descendants. The visible branch also supplies
        // geometry for callers that construct a tree directly from list rows.
        const visit = (parentRowId: string) => {
            for (const child of params.tree.childrenByParentRowId.get(parentRowId) ?? []) {
                if (excludedDescendantIds.has(child.rowId)) continue;
                excludedDescendantIds.add(child.rowId);
                if (metadata.kind === 'folder' && child.kind === 'folder') {
                    folderBranchHeight = Math.max(folderBranchHeight, child.folderDepth - metadata.folderDepth + 1);
                }
                visit(child.rowId);
            }
        };
        visit(metadata.rowId);
    }
    if (metadata.kind === 'folder' && metadata.item.type === 'header') {
        folderBranchHeight = metadata.item.folderBranchHeight ?? folderBranchHeight;
    }
    return { id: metadata.rowId, kind, excludedDescendantIds, metadata, folderBranchHeight };
}
