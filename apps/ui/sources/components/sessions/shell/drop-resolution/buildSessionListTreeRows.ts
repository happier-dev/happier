import type { TreeContainerDropZone, TreeRow, WindowBounds } from '@/components/ui/treeDragDrop';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { resolveSessionListGroupOrderScope } from '@/sync/domains/session/organization/sections';
import { buildSessionListFolderOrderItemKey } from '@/sync/domains/session/listing/sessionListOrderingStateV1';
import {
    buildSessionWorkspaceOrderItemKey,
    buildSessionWorkspaceOrderScopeKey,
} from '@/sync/domains/session/listing/sessionWorkspaceOrderStateV1';

import type {
    SessionListTreeContainerMetadata,
    SessionListTreeDropZoneBounds,
    SessionListTreeModel,
    SessionListTreeRowMetadata,
} from './sessionListTreeTypes';
import { resolveWorkspaceRootTreeRowId, treeRowId } from './treeRowId';
import { readSessionListItemProjectKey } from './sessionListDestinationScope';

export type BuildSessionListTreeRowsParams = Readonly<{
    items: ReadonlyArray<SessionListIndexItem>;
    rowBoundsById?: ReadonlyMap<string, WindowBounds> | Readonly<Record<string, WindowBounds | undefined>>;
    dropZoneBounds?: ReadonlyArray<SessionListTreeDropZoneBounds>;
}>;

function readBounds(
    source: BuildSessionListTreeRowsParams['rowBoundsById'],
    rowId: string,
): WindowBounds | null {
    if (!source) return null;
    const mapLikeSource = source as ReadonlyMap<string, WindowBounds>;
    if (typeof mapLikeSource.get === 'function') return mapLikeSource.get(rowId) ?? null;
    const recordSource = source as Readonly<Record<string, WindowBounds | undefined>>;
    return recordSource[rowId] ?? null;
}

function normalizeDepth(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

function readHeaderWorkspaceKey(item: Extract<SessionListIndexItem, { type: 'header' }>): string {
    return String(item.groupKey ?? item.workspaceKey ?? item.title ?? '').trim();
}

function readWorkspaceOrderContainerId(item: Extract<SessionListIndexItem, { type: 'header' }>): string {
    const serverId = String(item.serverId ?? '').trim() || null;
    const section = String(item.headerKind ?? 'default').trim() || 'default';
    return JSON.stringify(['workspace-order-container', serverId, section]);
}

function readDirectSessionGroupKey(item: Extract<SessionListIndexItem, { type: 'header' }>): string {
    return String(item.groupKey ?? item.title ?? '').trim();
}

function buildSessionOrderKey(item: Extract<SessionListIndexItem, { type: 'session' }>): string | null {
    const serverId = String(item.serverId ?? '').trim();
    const sessionId = String(item.sessionId ?? '').trim();
    return serverId && sessionId ? sessionAddressKey({ serverId, sessionId }) : null;
}

function registerContainer(
    containers: Map<string, SessionListTreeContainerMetadata>,
    metadata: SessionListTreeContainerMetadata,
): void {
    containers.set(metadata.containerId, metadata);
}

function buildTreeRow(metadata: SessionListTreeRowMetadata, bounds: WindowBounds | null): TreeRow | null {
    if (!bounds) return null;
    return {
        id: metadata.rowId,
        parentId: metadata.parentRowId,
        containerId: metadata.containerId,
        depth: metadata.folderDepth,
        kind: metadata.kind === 'session' ? 'leaf' : 'container',
        bounds,
    };
}

function buildImplicitDropZoneBounds(anchor: WindowBounds, edge: 'top' | 'bottom'): WindowBounds {
    const height = Math.max(16, Math.min(anchor.height, 40));
    return {
        x: anchor.x,
        y: edge === 'top' ? anchor.y - height : anchor.y + anchor.height,
        width: anchor.width,
        height,
    };
}

function appendImplicitRootDropZones(params: Readonly<{
    rows: ReadonlyArray<TreeRow>;
    dropZones: TreeContainerDropZone[];
    rowMetadataById: ReadonlyMap<string, SessionListTreeRowMetadata>;
    containers: ReadonlyMap<string, SessionListTreeContainerMetadata>;
    childrenByParentRowId: SessionListTreeModel['childrenByParentRowId'];
}>): void {
    const rowsById = new Map<string, TreeRow>();
    for (const row of params.rows) rowsById.set(row.id, row);

    const directRowsByContainerId = new Map<string, Array<{ metadata: SessionListTreeRowMetadata; row: TreeRow }>>();

    for (const metadata of params.rowMetadataById.values()) {
        const container = params.containers.get(metadata.containerId);
        if (!container) continue;
        const matchesKind = container.kind === 'workspace-order'
            ? metadata.kind === 'workspace-root'
            : metadata.kind !== 'workspace-root';
        if (!matchesKind) continue;
        const row = rowsById.get(metadata.rowId);
        if (!row) continue;
        let bucket = directRowsByContainerId.get(metadata.containerId);
        if (!bucket) {
            bucket = [];
            directRowsByContainerId.set(metadata.containerId, bucket);
        }
        bucket.push({ metadata, row });
    }

    const subtreeBottomByRowId = new Map<string, number>();
    const resolveSubtreeBottom = (rowId: string, visiting: Set<string>): number => {
        const cached = subtreeBottomByRowId.get(rowId);
        if (cached !== undefined) return cached;
        const row = rowsById.get(rowId);
        let bottom = row ? row.bounds.y + row.bounds.height : -Infinity;
        if (visiting.has(rowId)) return bottom;
        visiting.add(rowId);
        const children = params.childrenByParentRowId.get(rowId);
        if (children) {
            for (const child of children) {
                const childBottom = resolveSubtreeBottom(child.rowId, visiting);
                if (childBottom > bottom) bottom = childBottom;
            }
        }
        visiting.delete(rowId);
        subtreeBottomByRowId.set(rowId, bottom);
        return bottom;
    };

    const visiting = new Set<string>();
    for (const container of params.containers.values()) {
        const directRows = directRowsByContainerId.get(container.containerId);
        if (!directRows || directRows.length === 0) continue;
        if (directRows.length > 1) {
            directRows.sort((left, right) => left.metadata.itemIndex - right.metadata.itemIndex);
        }
        const first = directRows[0].row;
        const last = directRows[directRows.length - 1].row;

        params.dropZones.push({
            containerId: container.containerId,
            rootId: container.rootId,
            parentId: container.parentRowId,
            depth: container.depth,
            bounds: buildImplicitDropZoneBounds(first.bounds, 'top'),
            role: 'root-before-first',
        });
        params.dropZones.push({
            containerId: container.containerId,
            rootId: container.rootId,
            parentId: container.parentRowId,
            depth: container.depth,
            bounds: buildImplicitDropZoneBounds(last.bounds, 'bottom'),
            role: 'root-after-last',
        });
        if (container.kind === 'workspace-order') continue;

        for (let index = 0; index < directRows.length - 1; index += 1) {
            const current = directRows[index];
            const next = directRows[index + 1];
            const subtreeBottom = Math.max(
                current.row.bounds.y + current.row.bounds.height,
                resolveSubtreeBottom(current.metadata.rowId, visiting),
            );
            const gapHeight = next.row.bounds.y - subtreeBottom;
            if (gapHeight <= 0) continue;
            params.dropZones.push({
                containerId: container.containerId,
                rootId: container.rootId,
                parentId: container.parentRowId,
                depth: container.depth,
                bounds: {
                    x: next.row.bounds.x,
                    y: subtreeBottom,
                    width: next.row.bounds.width,
                    height: gapHeight,
                },
                role: 'sibling-before',
                targetId: next.metadata.rowId,
            });
        }
    }
}

export function buildSessionListTreeRows(params: BuildSessionListTreeRowsParams): SessionListTreeModel {
    const rowMetadataById = new Map<string, SessionListTreeRowMetadata>();
    const unrootedSessionsByRowId = new Map<string, Extract<SessionListIndexItem, { type: 'session' }>>();
    const containerMetadataById = new Map<string, SessionListTreeContainerMetadata>();
    const sectionContainerByGroupKey = new Map<string, SessionListTreeContainerMetadata>();
    const rows: TreeRow[] = [];
    const dropZones: TreeContainerDropZone[] = [];

    let activeRoot: SessionListTreeContainerMetadata | null = null;
    let activeWorkspaceOrderContainer: SessionListTreeContainerMetadata | null = null;
    const folderContainersByDepth: SessionListTreeContainerMetadata[] = [];

    params.items.forEach((item, itemIndex) => {
        if (item.type === 'header' && item.headerKind !== 'project' && item.headerKind !== 'folder') {
            folderContainersByDepth.length = 0;
            const containerId = readWorkspaceOrderContainerId(item);
            activeWorkspaceOrderContainer = {
                containerId,
                kind: 'workspace-order',
                rootId: containerId,
                groupKey: buildSessionWorkspaceOrderScopeKey(item.serverId),
                parentRowId: null,
                folderId: null,
                depth: 0,
                workspace: null,
            };
            registerContainer(containerMetadataById, activeWorkspaceOrderContainer);
            const directGroupKey = readDirectSessionGroupKey(item);
            if (directGroupKey) {
                activeRoot = {
                    containerId: directGroupKey,
                    kind: 'children',
                    rootId: directGroupKey,
                    groupKey: directGroupKey,
                    parentRowId: null,
                    folderId: null,
                    depth: 0,
                    workspace: item.workspace ?? null,
                    serverId: item.serverId ?? null,
                    destinationKind: item.headerKind === 'pinned' ? 'pinned' : 'other',
                };
                registerContainer(containerMetadataById, activeRoot);
            } else {
                activeRoot = null;
            }
            return;
        }

        if (item.type === 'header' && item.headerKind === 'project') {
            folderContainersByDepth.length = 0;
            const workspaceKey = readHeaderWorkspaceKey(item);
            if (!workspaceKey) {
                activeRoot = null;
                return;
            }
            const groupKey = readHeaderWorkspaceKey(item);
            const rowId = resolveWorkspaceRootTreeRowId(item);
            // Each Home keeps its own Project order, while a group above (Pinned, Needs you) can span every Home.
            const workspaceOrderScope = buildSessionWorkspaceOrderScopeKey(item.serverId);
            if (activeWorkspaceOrderContainer?.groupKey !== workspaceOrderScope) {
                const serverId = String(item.serverId ?? '').trim() || null;
                const containerId = JSON.stringify(['workspace-order-container', serverId, 'default']);
                activeWorkspaceOrderContainer = {
                    containerId,
                    kind: 'workspace-order',
                    rootId: containerId,
                    groupKey: workspaceOrderScope,
                    parentRowId: null,
                    folderId: null,
                    depth: 0,
                    workspace: null,
                };
                registerContainer(containerMetadataById, activeWorkspaceOrderContainer);
            }
            activeRoot = {
                containerId: rowId,
                kind: 'children',
                rootId: rowId,
                groupKey,
                parentRowId: null,
                folderId: null,
                depth: 0,
                workspace: item.workspace ?? null,
                serverId: item.serverId ?? item.workspace?.serverId ?? null,
                destinationKind: 'project',
                projectKey: readSessionListItemProjectKey(item),
            };
            registerContainer(containerMetadataById, activeRoot);

            const metadata: SessionListTreeRowMetadata = {
                rowId,
                item,
                itemIndex,
                kind: 'workspace-root',
                rootId: rowId,
                containerId: activeWorkspaceOrderContainer.containerId,
                containerGroupKey: activeWorkspaceOrderContainer.groupKey,
                parentRowId: null,
                orderKey: buildSessionWorkspaceOrderItemKey(item.workspaceKey ?? workspaceKey),
                serverId: typeof item.serverId === 'string' ? item.serverId : null,
                sessionId: null,
                folderId: null,
                folderDepth: 0,
                workspace: item.workspace ?? null,
                childContainerId: rowId,
                childGroupKey: groupKey,
                storageKind: null,
            };
            rowMetadataById.set(rowId, metadata);
            const row = buildTreeRow(metadata, readBounds(params.rowBoundsById, rowId));
            if (row) rows.push(row);
            return;
        }

        if (item.type === 'header' && item.headerKind === 'folder' && item.folderId) {
            const serverId = String(item.serverId ?? item.workspace?.serverId ?? '').trim();
            if (!serverId) return;
            const depth = normalizeDepth(item.folderDepth);
            const sectionRootId = JSON.stringify(['session-sections', serverId]);
            const root: SessionListTreeContainerMetadata = item.workspace && activeRoot?.destinationKind === 'project' ? activeRoot : {
                containerId: sectionRootId, kind: 'children' as const, rootId: sectionRootId, groupKey: sectionRootId,
                parentRowId: null, folderId: null, depth: 0, workspace: null, serverId, destinationKind: 'section-order' as const,
            };
            registerContainer(containerMetadataById, root);
            activeRoot ??= root;
            const parent = depth > 0 ? folderContainersByDepth[depth - 1] : undefined;
            const container = parent?.rootId === root.rootId ? parent : root;
            const rowId = treeRowId.folder(serverId, item.folderId);
            const groupKey = String(item.groupKey ?? '').trim();
            const folderWorkspace = item.folderWorkspace === undefined ? item.workspace ?? null : item.folderWorkspace;

            const metadata: SessionListTreeRowMetadata = {
                rowId,
                item,
                itemIndex,
                kind: 'folder',
                rootId: root.rootId,
                containerId: container.containerId,
                containerGroupKey: container.groupKey,
                parentRowId: container.parentRowId,
                orderKey: buildSessionListFolderOrderItemKey({
                    serverId: item.serverId ?? item.workspace?.serverId ?? null,
                    folderId: item.folderId,
                }),
                serverId,
                sessionId: null,
                folderId: item.folderId,
                folderDepth: depth,
                workspace: folderWorkspace,
                childContainerId: rowId,
                childGroupKey: groupKey || null,
                storageKind: null,
            };
            rowMetadataById.set(rowId, metadata);
            const sectionContainer: SessionListTreeContainerMetadata = {
                containerId: rowId,
                kind: 'children',
                rootId: root.rootId,
                groupKey: groupKey ? resolveSessionListGroupOrderScope({ groupKey }) : container.groupKey,
                parentRowId: rowId,
                folderId: item.folderId,
                depth: depth + 1,
                workspace: folderWorkspace,
                serverId,
                ...(root.destinationKind === 'project'
                    ? { destinationKind: 'project' as const, projectKey: root.projectKey } : { destinationKind: 'section' as const }),
            };
            folderContainersByDepth.length = depth;
            folderContainersByDepth.push(sectionContainer);
            registerContainer(containerMetadataById, sectionContainer);
            if (groupKey) sectionContainerByGroupKey.set(groupKey, sectionContainer);
            const row = buildTreeRow(metadata, readBounds(params.rowBoundsById, rowId));
            if (row) rows.push(row);
            return;
        }

        if (item.type === 'session') {
            const sessionId = String(item.sessionId ?? '').trim();
            if (!sessionId) return;
            const serverId = typeof item.serverId === 'string'
                ? item.serverId.trim()
                : item.workspace?.serverId?.trim() ?? '';
            const rowId = serverId
                ? treeRowId.session(serverId, sessionId, item.keyParts, item.occurrenceRole)
                : JSON.stringify(['session', null, sessionId]);
            if (!activeRoot) {
                if (item.serverId) unrootedSessionsByRowId.set(rowId, item);
                return;
            }
            const folderId = typeof item.folderId === 'string' && item.folderId.trim() ? item.folderId.trim() : null;
            // The list projection owns the order scope. Without folder projection, Project rows
            // keep their Project group key; inventing a folder-root key writes an invisible order.
            const groupKey = typeof item.groupKey === 'string' ? item.groupKey.trim() : '';
            if (!folderId && groupKey) {
                const orderScope = resolveSessionListGroupOrderScope({ groupKey, folderProjectGroupKey: item.folderProjectGroupKey });
                if (activeRoot.groupKey !== orderScope) {
                    activeRoot = { ...activeRoot, groupKey: orderScope };
                    registerContainer(containerMetadataById, activeRoot);
                }
            }
            // Membership and visible placement differ for pins and filed children under a lead.
            // The list's projected group owns geometry; folderId remains the stored assignment.
            const presentationSection = item.groupKind === 'folder' ? sectionContainerByGroupKey.get(groupKey) : null;
            const parentRowId = presentationSection?.containerId ?? null;
            const containerId = parentRowId ?? activeRoot.containerId;
            const container = presentationSection ?? containerMetadataById.get(containerId) ?? activeRoot;
            const metadata: SessionListTreeRowMetadata = {
                rowId,
                item,
                itemIndex,
                kind: 'session',
                rootId: container.rootId,
                containerId,
                containerGroupKey: container.groupKey,
                parentRowId,
                orderKey: buildSessionOrderKey(item),
                serverId: serverId || null,
                sessionId,
                folderId,
                folderDepth: normalizeDepth(item.folderDepth),
                workspace: item.workspace ?? container.workspace,
                childContainerId: null,
                childGroupKey: null,
                storageKind: item.storageKind ?? 'persisted',
            };
            rowMetadataById.set(rowId, metadata);
            const row = buildTreeRow(metadata, readBounds(params.rowBoundsById, rowId));
            if (row) rows.push(row);
        }
    });

    const childrenByParentRowId = new Map<string, SessionListTreeRowMetadata[]>();
    for (const row of rowMetadataById.values()) {
        if (!row.parentRowId) continue;
        const siblings = childrenByParentRowId.get(row.parentRowId);
        if (siblings) siblings.push(row);
        else childrenByParentRowId.set(row.parentRowId, [row]);
    }
    appendImplicitRootDropZones({
        childrenByParentRowId,
        rows,
        dropZones,
        rowMetadataById,
        containers: containerMetadataById,
    });

    for (const zone of params.dropZoneBounds ?? []) {
        const container = containerMetadataById.get(zone.containerId);
        if (!container) continue;
        dropZones.push({
            containerId: container.containerId,
            rootId: container.rootId,
            parentId: container.parentRowId,
            depth: container.depth,
            bounds: zone.bounds,
            role: zone.role,
        });
    }

    return {
        items: params.items,
        rows,
        dropZones,
        rowMetadataById,
        containerMetadataById,
        childrenByParentRowId,
        unrootedSessionsByRowId,
    };
}
