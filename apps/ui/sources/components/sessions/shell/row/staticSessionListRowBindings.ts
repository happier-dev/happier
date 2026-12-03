import { TREE_DROP_OVERLAY_KIND_NONE, type TreeDropOverlaySharedValues } from '@/components/ui/treeDragDrop';

import { IDLE_RESOLVED_DROP } from '../useSessionInlineDrag';
import type { SessionListRowModelBoundaryProps } from './SessionListRowModelBoundary';

/**
 * Drag, drop and tree-geometry bindings for a surface that renders session-list rows without
 * reordering them (the archived screen). Rows there pass `dragEnabled={false}`, so the drag
 * gesture never starts and none of these are invoked; they exist only to satisfy the row's
 * contract with one module-scope identity, so memoized rows never re-render because of them.
 */
const INERT_OVERLAY_SHARED: TreeDropOverlaySharedValues = Object.freeze({
    overlayVisible: { value: 0 },
    overlayKind: { value: TREE_DROP_OVERLAY_KIND_NONE },
    overlayTop: { value: 0 },
    overlayHeight: { value: 0 },
    overlayLeft: { value: 0 },
    overlayRight: { value: 0 },
    overlayDepth: { value: 0 },
});

const NO_MOVE_ACTION_HANDLERS = Object.freeze({});

function noop(): void {}

export const STATIC_SESSION_LIST_ROW_BINDINGS = Object.freeze({
    dragEnabled: false,
    draggingSessionKey: null,
    folderActionsEnabled: false,
    folderViewEnabled: false,
    getRowMoveActionHandlers: () => NO_MOVE_ACTION_HANDLERS,
    onDragCancel: noop,
    onDragStart: noop,
    onDropResult: noop,
    onRegisterTreeRowBounds: noop,
    onUnregisterTreeRowBounds: noop,
    overlayShared: INERT_OVERLAY_SHARED,
    resolveDropResult: () => IDLE_RESOLVED_DROP,
}) satisfies Partial<SessionListRowModelBoundaryProps>;
