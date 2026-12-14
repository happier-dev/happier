import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { isSessionSectionGroupKey } from '@/sync/domains/session/organization/sections';

/**
 * How many tree steps a Sessions list item stands in (owner, 2026-12-01): a section label (Needs you, Sessions, a
 * person's named section) never indents its rows; a folder does, one step per level. A Project group is the top
 * folder, so its rows stand one step in, a folder inside it one step in, that folder's rows two, and so on
 * (`folderDepth` counts from the Project's root). The row and header renderers draw `level × the tree step`
 * (`resolveHappierCollectionTreeChildIndentPx`), the same step a Settings child page or a report under its lead takes.
 */
export function resolveSessionListTreeLevel(item: SessionListIndexItem): number {
    if (item.type === 'header') {
        if (item.headerKind !== 'folder') return 0;
        // The Section is depth zero. Each folder below it uses the next tree step.
        if (isSessionSectionGroupKey(item.groupKey)) return normalizeDepth(item.folderDepth);
        if (!item.workspace) return 0;
        return 1 + normalizeDepth(item.folderDepth);
    }
    if (item.groupKind === 'project') return 1;
    if (item.groupKind !== 'folder') return 0;
    if (isSessionSectionGroupKey(item.groupKey)) {
        const depth = normalizeDepth(item.folderDepth);
        return depth <= 1 ? 0 : depth;
    }
    if (!item.workspace) return 0;
    return 1 + normalizeDepth(item.folderDepth);
}

/**
 * A heading directly under its parent's label adds no gap of its own (owner rule: directly under its section's label it
 * adds nothing): a Project label under a section label, and a folder heading under the label one tree level out.
 */
export function isSessionListHeaderDirectlyUnderParent(
    previous: SessionListIndexItem | undefined,
    item: SessionListIndexItem,
): boolean {
    if (item.type !== 'header' || previous?.type !== 'header') return false;
    if (item.headerKind === 'project') return true;
    return item.headerKind === 'folder' && resolveSessionListTreeLevel(previous) < resolveSessionListTreeLevel(item);
}

function normalizeDepth(depth: number | undefined): number {
    return typeof depth === 'number' && Number.isFinite(depth) ? Math.max(0, Math.trunc(depth)) : 0;
}
