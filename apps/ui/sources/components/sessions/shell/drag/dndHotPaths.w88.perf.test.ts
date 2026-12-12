import { describe, expect, it, vi } from 'vitest';
import * as workBoardProtocol from '@happier-dev/protocol/boards/workBoardV1';

import {
    resolveWorkBoardAdd,
    resolveWorkBoardEntityDrop,
    type WorkBoardEntityContext,
} from '@/components/boards/model/workBoardEntityDrop';
import { buildSessionListDragSnapshot } from './sessionListDragSnapshot';
import { buildSessionListDragSource } from '../drop-resolution/buildSessionListDragSource';
import { resolveSessionListDragPointer } from './resolveSessionListDragPointer';
import { resolveTreeInstruction } from '@/components/ui/treeDragDrop/resolveTreeInstruction';
import { resolveTreeDropVisualGeometry } from '@/components/ui/treeDragDrop/geometry/resolveTreeDropVisualGeometry';
import type { TreeContainerDropZone, TreeRow, TreeDropResult } from '@/components/ui/treeDragDrop';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import type { SessionListTreeModel, SessionListTreeRowMetadata } from '../drop-resolution/sessionListTreeTypes';

describe('W88 DnD hot-path cost contracts', () => {
    it('W1 (workBoardEntityDrop): avoids repeated Zod parsing on pointer-move frames and caches canvas/picked keys per board snapshot', () => {
        const scope = { serverId: 'home-1', accountId: 'acct-1' };
        const memberCount = 120;
        const widgetCount = 40;
        const members = Array.from({ length: memberCount }, (_, i) => {
            const ref = { kind: 'session' as const, qualifiedId: { serverId: 'home-1', id: `sess-${i}` } };
            return { key: workBoardProtocol.buildWorkBoardItemKeyV1(ref), ref };
        });
        const widgets = Array.from({ length: widgetCount }, (_, i) => ({
            kind: 'widget' as const,
            ref: {
                surface: { serverId: 'home-1', accountId: 'acct-1', owner: { kind: 'workBoard' as const, boardId: 'board-1' } },
                instanceId: `inst-${i}`,
            },
            instance: {
                v: 1 as const,
                id: `inst-${i}`,
                definition: { kind: 'builtin' as const, id: 'session_summary' },
                bindings: {},
            },
            size: { w: 4, h: 4 },
        }));
        const board = {
            v: 1 as const,
            id: 'board-1',
            name: 'Main Board',
            mode: 'canvas' as const,
            source: {
                kind: 'picked' as const,
                picked: members.map((m) => m.ref),
            },
            positionsByItemRef: {},
            pinnedInSessions: false,
            widgets,
        };
        const measuredPositions = new Map(
            members.map((m, i) => [m.key, { x: (i % 10) * 260, y: Math.floor(i / 10) * 180, width: 220, height: 140 }]),
        );
        const context: WorkBoardEntityContext = {
            scope,
            board: board as unknown as WorkBoardEntityContext['board'],
            membership: { members } as unknown as WorkBoardEntityContext['membership'],
            isHomeMounted: () => true,
            measuredPositions,
        };

        const positionSpy = vi.spyOn(workBoardProtocol.WorkBoardPositionV1Schema, 'safeParse');
        const widgetKeySpy = vi.spyOn(workBoardProtocol, 'buildWorkBoardWidgetKeyV1');
        const itemKeySpy = vi.spyOn(workBoardProtocol, 'buildWorkBoardItemKeyV1');

        const draggedItem = {
            kind: 'work-board-item' as const,
            scope,
            boardId: 'board-1',
            item: members[0]!.ref,
        };

        for (let frame = 0; frame < 60; frame++) {
            const admission = resolveWorkBoardEntityDrop({
                item: draggedItem,
                context,
                destination: { x: 400 + frame * 3, y: 300 + frame * 2 },
                canvasAvailable: true,
            });
            expect(admission.status).toBe('allowed');
        }

        // Before: WorkBoardPositionV1Schema.safeParse ran 60 times (once per frame)
        // and buildWorkBoardWidgetKeyV1 ran 60 * 40 = 2,400 times!
        expect(positionSpy).toHaveBeenCalledTimes(0);
        expect(widgetKeySpy.mock.calls.length).toBeLessThanOrEqual(widgetCount);

        // Hovering a new candidate over the board 50 times must not rescan picked[] O(N) per hover.
        itemKeySpy.mockClear();
        for (let frame = 0; frame < 50; frame++) {
            const addAdmission = resolveWorkBoardAdd(
                { kind: 'session', qualifiedId: { serverId: 'home-1', id: `new-sess-${frame}` } },
                context,
            );
            expect(addAdmission.status).toBe('allowed');
        }
        // Before: 50 * (1 + 120) = 6,050 buildWorkBoardItemKeyV1 calls!
        // After: <= 120 (index built once) + 50 (1 per candidate) = 170.
        expect(itemKeySpy.mock.calls.length).toBeLessThanOrEqual(memberCount + 50);

        positionSpy.mockRestore();
        widgetKeySpy.mockRestore();
        itemKeySpy.mockRestore();
    });

    it('W2 (sessionListDragSnapshot & buildSessionListDragSource): builds topology drop zones and descendants in O(N), never O(C*N) or O(D*N)', () => {
        // 1) buildSessionListDragSource deep nesting chain: depth=40 across 400 rows.
        const rowMetadataById = new Map<string, SessionListTreeRowMetadata>();
        for (let i = 0; i < 400; i++) {
            const isFolder = i < 40;
            rowMetadataById.set(`row:${i}`, {
                rowId: `row:${i}`,
                kind: isFolder ? 'folder' : 'session',
                parentRowId: i === 0 ? null : i < 40 ? `row:${i - 1}` : `row:${i % 40}`,
                containerId: `c:${i % 40}`,
                containerGroupKey: 'g:1',
                rootId: 'root:1',
                serverId: 'home-1',
                sessionId: isFolder ? null : `s-${i}`,
                folderId: isFolder ? `f-${i}` : `f-${i % 40}`,
                folderDepth: isFolder ? i : (i % 40) + 1,
                itemIndex: i,
                item: { type: 'session' } as unknown as SessionListIndexItem,
                orderKey: `k:${i}`,
                childContainerId: isFolder ? `c:${i}` : null,
                childGroupKey: null,
                workspace: null,
                storageKind: null,
            });
        }
        let valuesScans = 0;
        const origValues = rowMetadataById.values.bind(rowMetadataById);
        rowMetadataById.values = () => {
            valuesScans += 1;
            return origValues();
        };
        const tree: SessionListTreeModel = {
            items: [],
            rows: [],
            dropZones: [],
            rowMetadataById,
            containerMetadataById: new Map(),
        };
        const source = buildSessionListDragSource({ tree, sourceRowId: 'row:0' });
        expect(source.excludedDescendantIds.size).toBe(400);
        // Before: 41 full Map scans (while changed loop). After: 1 single pass!
        expect(valuesScans).toBeLessThanOrEqual(2);

        // 2) buildSessionListDragSnapshot with 60 folders x 5 sessions = 300 rows:
        // Verify Map.prototype.values is NOT called O(C) times.
        const ws = { t: 'workspaceScope' as const, serverId: 'home-1', machineId: 'm1', rootPath: '/repo/a' };
        const items: SessionListIndexItem[] = [
            { type: 'header', title: 'project-a', headerKind: 'project', groupKey: 'project-a', workspaceKey: 'project-a', workspace: ws, serverId: 'home-1' },
        ];
        for (let f = 0; f < 60; f++) {
            const folderId = `folder-${f}`;
            const groupKey = `project-a:folder:${folderId}`;
            items.push({
                type: 'header', title: folderId, headerKind: 'folder', folderId, folderDepth: 0,
                groupKey, workspace: ws, serverId: 'home-1',
            });
            for (let s = 0; s < 5; s++) {
                items.push({
                    type: 'session', sessionId: `sess-${f}-${s}`, serverId: 'home-1', storageKind: 'persisted',
                    groupKey, groupKind: 'folder', folderId, folderDepth: 1, workspace: ws,
                });
            }
        }
        const mapValuesSpy = vi.spyOn(Map.prototype, 'values');
        const snap = buildSessionListDragSnapshot({
            items,
            viewItems: items as never,
            sessionDragKey: sessionAddressKey({ serverId: 'home-1', sessionId: 'sess-0-0' }),
            foldersFeatureEnabled: true,
        });
        const totalMapValuesCalls = mapValuesSpy.mock.calls.length;
        mapValuesSpy.mockRestore();
        expect(snap.topology.dropZones.length).toBeGreaterThan(60);
        // Before: >= 65 Map.values() calls (1 per container in orderedContainerChildren!).
        // After: <= 12 total Map.values() calls independent of container count!
        expect(totalMapValuesCalls).toBeLessThanOrEqual(15);
    });

    it('W3 (resolveTreeInstruction & resolveTreeDropVisualGeometry & resolveSessionListDragPointer): indexes frozen dropZones & rows in O(log Z) / O(1) instead of O(N+Z) per frame', () => {
        const count = 400;
        let rowReads = 0;
        let zoneReads = 0;
        const rawRows: TreeRow[] = [];
        const rawZones: TreeContainerDropZone[] = [];
        for (let i = 0; i < count; i++) {
            const rowId = `row-${i}`;
            const baseY = i * 50;
            rawRows.push({
                id: rowId,
                parentId: 'root',
                containerId: 'root',
                depth: 0,
                kind: 'leaf',
                bounds: { x: 0, y: baseY, width: 300, height: 36 },
            });
            rawZones.push({
                containerId: 'root',
                rootId: 'root',
                parentId: 'root',
                depth: 0,
                role: 'sibling-before',
                targetId: rowId,
                bounds: { x: 0, y: baseY + 36, width: 300, height: 14 },
            });
        }
        const frozenRows = Object.freeze(rawRows);
        const frozenZones = Object.freeze(rawZones);
        const trackedRows = new Proxy(frozenRows, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && /^\d+$/.test(prop)) rowReads += 1;
                return Reflect.get(target, prop, receiver);
            },
        });
        const trackedZones = new Proxy(frozenZones, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && /^\d+$/.test(prop)) zoneReads += 1;
                return Reflect.get(target, prop, receiver);
            },
        });
        const source = { id: 'row-0', kind: 'leaf' as const, excludedDescendantIds: new Set(['row-0']) };
        const rules = {
            canReorderAround: () => true,
            canNestInto: () => true,
            canMoveToRoot: () => true,
        };
        const viewport = { viewportWindowY: 0, viewportWindowX: 0, viewportHeight: 800, scrollOffsetY: 0 };

        // Warm once to build WeakMap indices
        const first: TreeDropResult = resolveTreeInstruction({
            rows: trackedRows,
            dropZones: trackedZones,
            source,
            pointer: { x: 100, y: 200 * 50 + 40 },
            rules,
        });
        expect(first.instruction.kind).toBe('reorder-before');
        resolveTreeDropVisualGeometry({
            visual: first.visual,
            rows: trackedRows,
            dropZones: trackedZones,
            viewport,
        });

        rowReads = 0;
        zoneReads = 0;
        // 80 pointer-move frames hitting gap drop zones across the list
        for (let f = 0; f < 80; f++) {
            const idx = 50 + f * 3;
            const res = resolveTreeInstruction({
                rows: trackedRows,
                dropZones: trackedZones,
                source,
                pointer: { x: 100, y: idx * 50 + 40 },
                rules,
            });
            expect(res.instruction).toMatchObject({ kind: 'reorder-before', targetId: `row-${idx}` });
            const geom = resolveTreeDropVisualGeometry({
                visual: res.visual,
                rows: trackedRows,
                dropZones: trackedZones,
                viewport,
            });
            expect(geom.kind).toBe('line');
        }

        // Before: zoneReads >= 80 * 400 = 32,000 and rowReads >= 80 * 150 = 12,000!
        // After: index hits in WeakMap => 0 direct Proxy element scans after warm!
        expect(zoneReads).toBe(0);
        expect(rowReads).toBe(0);

        // Also check resolveSessionListDragPointer freezes its derived dropZones array
        const ws3 = { t: 'workspaceScope' as const, serverId: 'home-1', machineId: 'm1', rootPath: '/repo/a' };
        const dragItems: SessionListIndexItem[] = [
            { type: 'header', title: 'project-a', headerKind: 'project', groupKey: 'project-a', workspaceKey: 'project-a', workspace: ws3, serverId: 'home-1' },
            ...Array.from({ length: 25 }, (_, i) => ({
                type: 'session' as const, sessionId: `s-${i}`, serverId: 'home-1', storageKind: 'persisted' as const,
                groupKey: 'project-a', groupKind: 'project' as const, folderId: null, folderDepth: 0, workspace: ws3,
            })),
        ];
        const snap = buildSessionListDragSnapshot({
            items: dragItems,
            viewItems: dragItems as never,
            sessionDragKey: sessionAddressKey({ serverId: 'home-1', sessionId: 's-0' }),
            foldersFeatureEnabled: false,
        });
        const geometry = Object.freeze({
            rows: Object.freeze(Array.from(snap.topology.rowMetadataById.values()).map((m, i) => ({
                id: m.rowId,
                parentId: m.parentRowId,
                containerId: m.containerId,
                depth: m.folderDepth,
                kind: (m.kind === 'session' ? 'leaf' : 'container') as 'leaf' | 'container',
                bounds: { x: 0, y: i * 50, width: 300, height: 36 },
            }))),
            dropZones: Object.freeze([]),
        });
        const res = resolveSessionListDragPointer({
            snapshot: snap,
            registry: { getContentGeometry: () => geometry },
            pointer: { x: 100, y: 102 },
            viewport,
        });
        expect(res.result.instruction.kind).toBe('reorder-before');
    });
});
