import type { HappierStagedMoveKeyIntent } from '@happier-dev/plugin-ui/presentation';
import {
    beginTreeStagedMove, stepTreeStagedMove, treeStagedPlace,
    type TreeStagedMoveState as SessionListStagedMoveState, type TreeStagedPlace as SessionListStagedPlace,
} from '@/components/ui/treeDragDrop/treeStagedMove';
export type { SessionListStagedMoveState, SessionListStagedPlace };
import type { SessionListFolderAssignmentDestination } from '../drag/_types';
import { buildSessionListIndexNodeId } from '@/sync/domains/sessionList/sessionListIndex';

import type {
    SessionListTreeDragSource,
    SessionListTreeDropResult,
    SessionListTreeModel,
    SessionListTreeRowMetadata,
} from '../drop-resolution/sessionListTreeTypes';

/**
 * The staged keyboard move of a Session-list row (DnD lab KS), as a pure walk over the list's own
 * tree: ↑/↓ choose the gap above or below a neighbouring row, → puts it under the row just above
 * the chosen gap, ← steps back out and, from a line, to the top level. It only proposes a place;
 * the same domain resolver that admits a pointer drop admits or refuses it, and the docked release
 * preview says which.
 */
type Input = Readonly<{
    tree: SessionListTreeModel;
    source: SessionListTreeDragSource;
    displayedIds?: ReadonlySet<string>;
}>;

function candidateRows(input: Input): SessionListTreeRowMetadata[] {
    const sourceMetadata = input.source.metadata as SessionListTreeRowMetadata;
    return Array.from(input.tree.rowMetadataById.values())
        .filter((row) => row.rowId !== input.source.id
            && !input.source.excludedDescendantIds.has(row.rowId)
            && row.kind !== 'workspace-root'
            && (input.displayedIds?.has(buildSessionListIndexNodeId(row.item)) ?? true)
            && (sourceMetadata.kind !== 'folder' || row.kind === 'folder')
            && row.serverId === sourceMetadata.serverId
            && !(sourceMetadata.kind === 'session' && row.kind === 'session' && row.sessionId === sourceMetadata.sessionId))
        .sort((a, b) => a.itemIndex - b.itemIndex);
}

export function beginSessionListStagedMove(input: Input) {
    return beginTreeStagedMove(candidateRows(input), (input.source.metadata as SessionListTreeRowMetadata).itemIndex);
}

export function stepSessionListStagedMove(input: Input & Readonly<{
    state: SessionListStagedMoveState;
    intent: Extract<HappierStagedMoveKeyIntent, 'previous' | 'next' | 'in' | 'out'>;
}>) {
    return stepTreeStagedMove(candidateRows(input), input.state, input.intent,
        input.source.metadata.kind === 'session' || rootContainer(input) !== null);
}

function rootContainer(input: Input) {
    const rootId = (input.source.metadata as SessionListTreeRowMetadata).rootId;
    return input.tree.containerMetadataById.get(rootId) ?? null;
}

/** The tree instruction for the staged place, or `null` while it is where it started. */
export function resolveSessionListStagedMoveResult(input: Input & Readonly<{ state: SessionListStagedMoveState }>): SessionListTreeDropResult | SessionListFolderAssignmentDestination | null {
    const rows = candidateRows(input);
    const place = treeStagedPlace(rows, input.state);
    switch (place.kind) {
        case 'origin':
            return null;
        case 'blocked':
            return { instruction: { kind: 'blocked', reason: 'no-target' },
                sessionListBlockReason: place.reason, visual: { kind: 'none' } };
        case 'top-level': {
            if (input.source.metadata.kind === 'session') return { kind: 'folder-assignment', folderId: null };
            const container = rootContainer(input);
            return container
                ? { instruction: { kind: 'move-to-root', containerId: container.containerId, rootId: container.rootId, depth: container.depth }, visual: { kind: 'none' } }
                : null;
        }
        case 'under': {
            const row = input.tree.rowMetadataById.get(place.rowId);
            if (!row) return null;
            return {
                instruction: {
                    kind: 'nest-into',
                    targetId: row.rowId,
                    containerId: row.childContainerId ?? row.containerId,
                    parentId: row.rowId,
                    depth: row.folderDepth + 1,
                },
                visual: { kind: 'outline', targetId: row.rowId },
            };
        }
        case 'line': {
            // Read the gap from the side the person travelled: "below Relay" going down, "above Fix" going up.
            const below = place.slot > input.state.originSlot;
            const row = below ? rows[place.slot - 1] : rows[place.slot];
            if (!row) return null;
            return {
                instruction: {
                    kind: below ? 'reorder-after' : 'reorder-before',
                    targetId: row.rowId,
                    containerId: row.containerId,
                    parentId: row.parentRowId,
                    depth: row.folderDepth,
                },
                visual: { kind: 'line', targetId: row.rowId, edge: below ? 'bottom' : 'top', depth: row.folderDepth },
            };
        }
    }
}
