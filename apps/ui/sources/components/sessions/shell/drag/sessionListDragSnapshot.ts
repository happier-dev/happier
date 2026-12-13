/**
 * Builds the FROZEN drag snapshot once at drag start.
 *
 * Phase 2 of the session-list drag geometry & performance unification
 * (`.project/plans/session-list-drag-geometry-performance-unification.md`,
 * sections 3.2, 3.3). The snapshot freezes TREE TOPOLOGY and the visible render
 * ORDER only. It carries NO pixel geometry: every row/header has a stable
 * content-Y because the drag surface is frozen, and that geometry is owned by
 * the live content-coordinate registry (`treeDragDrop/registry`, section 3.1),
 * queried at resolve time and never frozen here.
 *
 * The topology is derived from `buildSessionListTreeRows`'s structural metadata
 * (`rowMetadataById`/`containerMetadataById`), NOT from its measured `rows`,
 * because those only exist when pixel bounds are supplied. Drop-resolution reads
 * row geometry live and uses these structural facts once a row id is hit.
 *
 * Section headers use their record order. Session sibling order remains a
 * separate projection; the snapshot carries neither persisted order map.
 */

import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { TreeContainerDropZoneRole } from '@/components/ui/treeDragDrop';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';

import type {
    SessionListDragSnapshot,
    SessionListDragSnapshotInput,
    SessionListDragSnapshotSource,
    SessionListDragTopology,
    SessionListDragTopologyDropZone,
    SessionListDragTopologyRow,
} from './_types';
import { buildSessionListDragSource } from '../drop-resolution/buildSessionListDragSource';
import { buildSessionListTreeRows } from '../drop-resolution/buildSessionListTreeRows';
import type {
    SessionListTreeContainerMetadata,
    SessionListTreeModel,
    SessionListTreeRowMetadata,
} from '../drop-resolution/sessionListTreeTypes';
import { isFolderTreeRowId, isSessionTreeRowId, isWorkspaceRootTreeRowId } from '../drop-resolution/treeRowId';

let snapshotSequence = 0;

/**
 * Resolves a `useSessionInlineDrag` key against the frozen tree. Folder and
 * workspace-root keys are already row ids. Session list keys are compatibility
 * values and remain opaque here: compare them by construction against structured
 * row metadata instead of parsing a Home id that may itself contain delimiters.
 */
function resolveSourceRowIdFromDragKey(
    sessionKey: string,
    tree: SessionListTreeModel,
): string {
    if (isFolderTreeRowId(sessionKey) || isSessionTreeRowId(sessionKey) || isWorkspaceRootTreeRowId(sessionKey)) return sessionKey;
    const matches = Array.from(tree.rowMetadataById.values()).filter((metadata) =>
        metadata.kind === 'session'
        && metadata.serverId
        && metadata.sessionId
        && sessionAddressKey({ serverId: metadata.serverId, sessionId: metadata.sessionId }) === sessionKey
    );
    if (matches.length === 1) return matches[0]!.rowId;
    const base = matches.find(metadata => metadata.item.type === 'session'
        && (!metadata.item.occurrenceRole || metadata.item.occurrenceRole === 'base'));
    if (base) return base.rowId;
    if (matches.length > 1 && matches.every((metadata) => metadata.rowId === matches[0]!.rowId)) {
        return matches[0]!.rowId;
    }
    return JSON.stringify(['session', null, sessionKey]);
}

/**
 * Derives the structural topology rows from the tree's row metadata. Sorted by
 * `itemIndex` so the frozen rows mirror the visible order.
 */
function buildTopologyRows(rowMetadataById: ReadonlyMap<string, SessionListTreeRowMetadata>): SessionListDragTopologyRow[] {
    const ordered: SessionListTreeRowMetadata[] = [];
    let prevIndex = -Infinity;
    let sorted = true;
    for (const metadata of rowMetadataById.values()) {
        if (metadata.itemIndex < prevIndex) sorted = false;
        prevIndex = metadata.itemIndex;
        ordered.push(metadata);
    }
    if (!sorted) {
        ordered.sort((left, right) => left.itemIndex - right.itemIndex);
    }
    const rows: SessionListDragTopologyRow[] = new Array(ordered.length);
    for (let i = 0; i < ordered.length; i += 1) {
        const metadata = ordered[i]!;
        rows[i] = {
            rowId: metadata.rowId,
            parentRowId: metadata.parentRowId,
            containerId: metadata.containerId,
            depth: metadata.folderDepth,
            kind: metadata.kind === 'session' ? 'leaf' : 'container',
        };
    }
    return rows;
}

type OrderedChildrenBucket = {
    rows: SessionListTreeRowMetadata[];
    lastItemIndex: number;
    sorted: boolean;
};

/**
 * Derives the structural container drop zones from the tree's container/row
 * metadata in a single O(N + C) pass rather than scanning all rows per container.
 */
function buildTopologyDropZones(
    containerMetadataById: ReadonlyMap<string, SessionListTreeContainerMetadata>,
    rowMetadataById: ReadonlyMap<string, SessionListTreeRowMetadata>,
): SessionListDragTopologyDropZone[] {
    const workspaceRootByContainer = new Map<string, OrderedChildrenBucket>();
    const nonWorkspaceRootByContainer = new Map<string, OrderedChildrenBucket>();
    for (const metadata of rowMetadataById.values()) {
        const map = metadata.kind === 'workspace-root' ? workspaceRootByContainer : nonWorkspaceRootByContainer;
        let bucket = map.get(metadata.containerId);
        if (!bucket) {
            bucket = { rows: [metadata], lastItemIndex: metadata.itemIndex, sorted: true };
            map.set(metadata.containerId, bucket);
        } else {
            if (metadata.itemIndex < bucket.lastItemIndex) bucket.sorted = false;
            bucket.lastItemIndex = metadata.itemIndex;
            bucket.rows.push(metadata);
        }
    }

    const dropZones: SessionListDragTopologyDropZone[] = [];
    for (const container of containerMetadataById.values()) {
        const bucket = (container.kind === 'workspace-order' ? workspaceRootByContainer : nonWorkspaceRootByContainer)
            .get(container.containerId);
        if (!bucket || bucket.rows.length === 0) continue;
        if (!bucket.sorted) {
            bucket.rows.sort((left, right) => left.itemIndex - right.itemIndex);
            bucket.sorted = true;
        }
        const children = bucket.rows;
        const first = children[0]!;
        const last = children[children.length - 1]!;

        dropZones.push({
            containerId: container.containerId,
            rootId: container.rootId,
            parentRowId: container.parentRowId,
            depth: container.depth,
            role: 'root-before-first',
            anchorRowId: first.rowId,
        });
        dropZones.push({
            containerId: container.containerId,
            rootId: container.rootId,
            parentRowId: container.parentRowId,
            depth: container.depth,
            role: 'root-after-last',
            anchorRowId: last.rowId,
        });

        if (container.kind === 'workspace-order') continue;

        for (let index = 0; index < children.length - 1; index += 1) {
            const preceding = children[index]!;
            const next = children[index + 1]!;
            dropZones.push({
                containerId: container.containerId,
                rootId: container.rootId,
                parentRowId: container.parentRowId,
                depth: container.depth,
                role: 'sibling-before',
                targetRowId: next.rowId,
                anchorRowId: preceding.rowId,
            });
        }
    }
    return dropZones;
}

const topologyByTree = new WeakMap<SessionListTreeModel, SessionListDragTopology>();

function readTopology(tree: SessionListTreeModel): SessionListDragTopology {
    const cached = topologyByTree.get(tree);
    if (cached) return cached;
    const topology: SessionListDragTopology = {
        childrenByParentRowId: tree.childrenByParentRowId,
        unrootedSessionsByRowId: tree.unrootedSessionsByRowId,
        rowsById: new Map(buildTopologyRows(tree.rowMetadataById).map((row) => [row.rowId, row])),
        dropZones: buildTopologyDropZones(tree.containerMetadataById, tree.rowMetadataById),
        rowMetadataById: tree.rowMetadataById,
        containerMetadataById: tree.containerMetadataById,
    };
    topologyByTree.set(tree, topology);
    return topology;
}

function buildSignature(params: Readonly<{
    sourceRowId: string;
    items: ReadonlyArray<SessionListIndexItem>;
}>): string {
    return [params.sourceRowId, params.items.length].join('');
}

export function buildSessionListDragSnapshot(input: SessionListDragSnapshotInput): SessionListDragSnapshot {
    const tree = 'tree' in input ? input.tree : buildSessionListTreeRows({ items: input.items });
    const sourceRowId = resolveSourceRowIdFromDragKey(input.sessionDragKey, tree);
    const treeSource = buildSessionListDragSource({ tree, sourceRowId });

    const source: SessionListDragSnapshotSource = {
        sourceRowId,
        sessionDragKey: input.sessionDragKey,
        kind: treeSource.kind,
        treeSource,
    };

    snapshotSequence += 1;

    return {
        snapshotId: `session-drag-${snapshotSequence}`,
        signature: buildSignature({
            sourceRowId,
            items: tree.items,
        }),
        frozenItems: tree.items,
        frozenViewItems: input.viewItems,
        topology: readTopology(tree),
        source,
        foldersFeatureEnabled: input.foldersFeatureEnabled,
    };
}
