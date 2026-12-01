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
        if (item.headerKind !== 'folder' || !item.workspace || isSessionSectionGroupKey(item.groupKey)) return 0;
        return 1 + normalizeDepth(item.folderDepth);
    }
    if (item.groupKind === 'project') return 1;
    if (item.groupKind !== 'folder' || !item.workspace || isSessionSectionGroupKey(item.groupKey)) return 0;
    return 1 + normalizeDepth(item.folderDepth);
}

function normalizeDepth(depth: number | undefined): number {
    return typeof depth === 'number' && Number.isFinite(depth) ? Math.max(0, Math.trunc(depth)) : 0;
}
