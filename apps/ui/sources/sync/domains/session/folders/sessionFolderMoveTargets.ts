import { buildSessionFolderTree, type SessionFolderTreeItem, type SessionFolderTreeNode } from './tree';
import type { SessionFoldersV1, SessionFolderWorkspaceRefV1 } from './types';

export type SessionFolderWorkspaceTarget = Readonly<{
    folderId: string;
    title: string;
    depth: number;
}>;

function pushFolderWorkspaceTargets<TItem extends SessionFolderTreeItem>(
    nodes: readonly SessionFolderTreeNode<TItem>[],
    out: SessionFolderWorkspaceTarget[],
): void {
    for (const node of nodes) {
        out.push({
            folderId: node.id,
            title: node.name,
            depth: node.depth,
        });
        pushFolderWorkspaceTargets(node.children, out);
    }
}

/**
 * The one workspace-scoped folder target projection. Consumers may adapt these
 * neutral targets into a move sheet or a creation-draft picker, but workspace
 * normalization, containment and hierarchy stay owned by the folder domain.
 */
export function buildSessionFolderWorkspaceTargets(params: Readonly<{
    folders: SessionFoldersV1;
    workspace: SessionFolderWorkspaceRefV1;
}>): readonly SessionFolderWorkspaceTarget[] {
    const targets: SessionFolderWorkspaceTarget[] = [];
    pushFolderWorkspaceTargets(buildSessionFolderTree(params.folders, params.workspace).rootNodes, targets);
    return targets;
}
