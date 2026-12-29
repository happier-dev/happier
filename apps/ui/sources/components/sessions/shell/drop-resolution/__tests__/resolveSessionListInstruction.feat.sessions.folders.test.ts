import { describe, expect, it } from 'vitest';

import type { WindowBounds, WindowPointer } from '@/components/ui/treeDragDrop';
import { areSessionListIndexItemsEqual, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { PINNED_GROUP_KEY_V1 } from '@/sync/domains/session/listing/sessionListOrderingStateV1';
import type { SessionFolderWorkspaceRefV1 } from '@/sync/domains/session/folders';
import { SESSION_FOLDER_MAX_DEPTH } from '@/sync/domains/session/folders/constants';
import { applySessionFolderTreeToSessionListIndex } from '@/sync/domains/session/folders/sessionListFolders';
import { buildSessionFolderCollapseKey } from '@/sync/domains/session/folders/collapseKeys';

import { buildSessionListDragSource } from '../buildSessionListDragSource';
import { buildSessionListTreeRows } from '../buildSessionListTreeRows';
import { resolveSessionListInstruction } from '../resolveSessionListInstruction';
import { treeRowId } from '../treeRowId';
import { isSessionTreeRowId } from '../treeRowId';

const workspaceA: SessionFolderWorkspaceRefV1 = {
    t: 'workspaceScope',
    serverId: 'server-a',
    machineId: 'machine-a',
    rootPath: '/repo/a',
};

const workspaceB: SessionFolderWorkspaceRefV1 = {
    t: 'workspaceScope',
    serverId: 'server-a',
    machineId: 'machine-b',
    rootPath: '/repo/b',
};

function bounds(y: number): WindowBounds {
    return { x: 0, y, width: 320, height: 40 };
}

function pointer(y: number): WindowPointer {
    return { x: 160, y };
}

function projectHeader(groupKey: string, workspace: SessionFolderWorkspaceRefV1): Extract<SessionListIndexItem, { type: 'header' }> {
    return {
        type: 'header',
        title: groupKey,
        headerKind: 'project',
        groupKey,
        workspaceKey: groupKey,
        workspace,
        serverId: 'server-a',
    };
}

function folderHeader(params: Readonly<{
    id: string;
    groupKey: string;
    depth: number;
    workspace: SessionFolderWorkspaceRefV1;
}>): Extract<SessionListIndexItem, { type: 'header' }> {
    return {
        type: 'header',
        title: params.id,
        headerKind: 'folder',
        folderId: params.id,
        folderDepth: params.depth,
        groupKey: params.groupKey,
        workspace: params.workspace,
        serverId: 'server-a',
    };
}

function sessionItem(params: Readonly<{
    id: string;
    groupKey: string;
    folderId: string | null;
    depth: number;
    workspace: SessionFolderWorkspaceRefV1;
    storageKind?: 'persisted' | 'direct';
}>): Extract<SessionListIndexItem, { type: 'session' }> {
    return {
        type: 'session',
        sessionId: params.id,
        serverId: 'server-a',
        storageKind: params.storageKind ?? 'persisted',
        groupKey: params.groupKey,
        groupKind: params.folderId ? 'folder' : 'project',
        folderId: params.folderId,
        folderDepth: params.depth,
        workspace: params.workspace,
    };
}

function mixedWorkspaceItems(): SessionListIndexItem[] {
    return [
        projectHeader('project-a', workspaceA),
        folderHeader({ id: 'folder-a', groupKey: 'project-a:folder:folder-a', depth: 0, workspace: workspaceA }),
        sessionItem({ id: 'inside-a', groupKey: 'project-a:folder:folder-a', folderId: 'folder-a', depth: 1, workspace: workspaceA }),
        folderHeader({ id: 'child-a', groupKey: 'project-a:folder:child-a', depth: 1, workspace: workspaceA }),
        folderHeader({ id: 'folder-b', groupKey: 'project-a:folder:folder-b', depth: 0, workspace: workspaceA }),
        sessionItem({ id: 'root-a', groupKey: 'project-a', folderId: null, depth: 0, workspace: workspaceA }),
        projectHeader('project-b', workspaceB),
        folderHeader({ id: 'folder-c', groupKey: 'project-b:folder:folder-c', depth: 0, workspace: workspaceB }),
    ];
}

it('retains the parent of a nested folder and admits dropping a sibling folder inside it', () => {
    const root = treeRowId.folder('server-a', 'folder-a');
    const child = treeRowId.folder('server-a', 'child-a');
    const sibling = treeRowId.folder('server-a', 'folder-b');
    const tree = buildSessionListTreeRows({ items: mixedWorkspaceItems(), rowBoundsById: {
        [root]: bounds(0), [child]: bounds(40), [sibling]: bounds(80),
    } });
    expect(tree.rowMetadataById.get(child)).toMatchObject({ parentRowId: root, folderDepth: 1 });
    const result = resolveSessionListInstruction({ tree, source: buildSessionListDragSource({ tree, sourceRowId: sibling }),
        pointer: pointer(60), foldersFeatureEnabled: true });
    expect(result.instruction).toMatchObject({ kind: 'nest-into', targetId: child });
});

function pinnedItems(): SessionListIndexItem[] {
    return [
        { type: 'header', title: 'Pinned', headerKind: 'pinned', groupKey: PINNED_GROUP_KEY_V1 },
        {
            type: 'session',
            sessionId: 'pinned-a',
            serverId: 'server-a',
            storageKind: 'persisted',
            groupKey: PINNED_GROUP_KEY_V1,
            groupKind: 'pinned',
            pinned: true,
            workspace: workspaceA,
        },
        {
            type: 'session',
            sessionId: 'pinned-b',
            serverId: 'server-a',
            storageKind: 'persisted',
            groupKey: PINNED_GROUP_KEY_V1,
            groupKind: 'pinned',
            pinned: true,
            workspace: workspaceA,
        },
    ];
}

function buildTree(items = mixedWorkspaceItems()) {
    const rowBoundsById = new Map<string, WindowBounds>([
        [treeRowId.workspaceRoot('project-a'), bounds(0)],
        [treeRowId.folder('server-a', 'folder-a'), bounds(40)],
        [treeRowId.session('server-a', 'inside-a'), bounds(80)],
        [treeRowId.folder('server-a', 'child-a'), bounds(120)],
        [treeRowId.folder('server-a', 'folder-b'), bounds(160)],
        [treeRowId.session('server-a', 'root-a'), bounds(200)],
        [treeRowId.workspaceRoot('project-b'), bounds(300)],
        [treeRowId.folder('server-a', 'folder-c'), bounds(340)],
    ]);
    return buildSessionListTreeRows({
        items,
        rowBoundsById,
        dropZoneBounds: [
            {
                containerId: treeRowId.workspaceRoot('project-a'),
                role: 'root-after-last',
                bounds: { x: 0, y: 244, width: 320, height: 16 },
            },
        ],
    });
}

// F15: an empty folder's row also holds its hint. A folder dropped on its heading's upper half went before it.
it('puts a folder inside an empty folder from its heading, keeping the edge above it and every Session drop', () => {
    const empty = treeRowId.folder('server-a', 'folder-b');
    const dragged = treeRowId.folder('server-a', 'folder-a');
    const session = treeRowId.session('server-a', 'root-a');
    // The gap above the label (12), the label (28), then the hint under it.
    const tree = buildSessionListTreeRows({ items: mixedWorkspaceItems(), rowBoundsById: {
        [dragged]: bounds(0), [empty]: { x: 0, y: 100, width: 320, height: 72 }, [session]: bounds(200),
    } });
    const kindAt = (sourceRowId: string, y: number) => resolveSessionListInstruction({ tree,
        source: buildSessionListDragSource({ tree, sourceRowId }), pointer: pointer(y), foldersFeatureEnabled: true }).instruction.kind;
    expect(kindAt(dragged, 104)).toBe('reorder-before');
    expect(kindAt(dragged, 115)).toBe('nest-into');
    expect(kindAt(dragged, 150)).toBe('nest-into');
    expect(kindAt(dragged, 170)).toBe('reorder-after');
    expect([101, 115, 150, 171].map(y => kindAt(session, y))).toEqual(['nest-into', 'nest-into', 'nest-into', 'nest-into']);
});

describe('resolveSessionListInstruction', () => {
    describe('moving a folder with children', () => {
        function tryMove(sourceId: string, targetId: string) {
            const folders = [
                { id: 'release', depth: 0 },
                { id: 'notes', depth: 1 },
                ...Array.from({ length: SESSION_FOLDER_MAX_DEPTH }, (_, depth) => ({ id: `target-${depth}`, depth })),
            ];
            const rowId = (id: string) => treeRowId.folder('server-a', id);
            const tree = buildSessionListTreeRows({
                items: [projectHeader('project-a', workspaceA), ...folders.map(({ id, depth }) => folderHeader({
                    id, groupKey: `project-a:folder:${id}`, depth, workspace: workspaceA,
                }))],
                rowBoundsById: new Map(folders.map(({ id }, index) => [rowId(id), bounds(index * 40)])),
            });
            return resolveSessionListInstruction({
                tree,
                source: buildSessionListDragSource({ tree, sourceRowId: rowId(sourceId) }),
                pointer: pointer(folders.findIndex(({ id }) => id === targetId) * 40 + 20),
                foldersFeatureEnabled: true,
            }).instruction;
        }

        it('offers nesting when the entire branch fits and refuses its own descendant', () => {
            expect(tryMove('release', 'target-1')).toMatchObject({ kind: 'nest-into' });
            expect(tryMove('release', 'notes')).toMatchObject({ kind: 'blocked', reason: 'descendant-cycle' });
        });

        it('counts the branch depth before offering a nested destination', () => {
            expect(tryMove('release', `target-${SESSION_FOLDER_MAX_DEPTH - 3}`)).toMatchObject({ kind: 'nest-into' });
            expect(tryMove('release', `target-${SESSION_FOLDER_MAX_DEPTH - 2}`)).toMatchObject({
                kind: 'blocked', reason: 'max-depth-exceeded',
            });
        });
    });

    it('counts descendants from the folder projection even while the moved branch is collapsed', () => {
        const serverId = 'server-a';
        const makeFolder = (id: string, parentId: string | null) => ({
            id, parentId, serverId, workspace: workspaceA, renderWorkspaceKey: 'project-a', name: id,
            createdAt: 1, updatedAt: 1,
        });
        const destinationDepth = SESSION_FOLDER_MAX_DEPTH - 2;
        const folderId = `target-${destinationDepth}`;
        const { items } = applySessionFolderTreeToSessionListIndex({
            source: [projectHeader('project-a', workspaceA)],
            folders: { v: 1, folders: [makeFolder('release', null), makeFolder('notes', 'release'),
                ...Array.from({ length: destinationDepth + 1 }, (_, depth) =>
                    makeFolder(`target-${depth}`, depth ? `target-${depth - 1}` : null))] },
            assignmentsBySessionKey: {},
            collapsedGroupKeys: { [buildSessionFolderCollapseKey({ serverId, workspace: workspaceA, folderId: 'release' })]: true },
        });
        expect(items.some(item => item.type === 'header' && item.folderId === 'notes')).toBe(false);
        const sourceRowId = treeRowId.folder(serverId, 'release');
        const targetRowId = treeRowId.folder(serverId, folderId);
        const tree = buildSessionListTreeRows({ items, rowBoundsById: new Map([[sourceRowId, bounds(40)], [targetRowId, bounds(80)]]) });
        expect(resolveSessionListInstruction({ tree, source: buildSessionListDragSource({ tree, sourceRowId }),
            pointer: pointer(100), foldersFeatureEnabled: true }).instruction)
            .toMatchObject({ kind: 'blocked', reason: 'max-depth-exceeded' });
    });

    it('counts a child folder created since the previous list, though its parent heading looks the same', () => {
        const serverId = 'server-a';
        const makeFolder = (id: string, parentId: string | null) => ({
            id, parentId, serverId, workspace: workspaceA, renderWorkspaceKey: 'project-a', name: id,
            createdAt: 1, updatedAt: 1,
        });
        const targets = Array.from({ length: SESSION_FOLDER_MAX_DEPTH - 1 }, (_, depth) =>
            makeFolder(`target-${depth}`, depth ? `target-${depth - 1}` : null));
        const list = (folders: ReturnType<typeof makeFolder>[]) => applySessionFolderTreeToSessionListIndex({
            source: [projectHeader('project-a', workspaceA)], folders: { v: 1, folders }, assignmentsBySessionKey: {}, collapsedGroupKeys: {},
        }).items;
        const heading = (items: ReturnType<typeof list>) => items.find(item => item.type === 'header' && item.folderId === 'release');
        const before = heading(list([makeFolder('release', null), ...targets]));
        const after = heading(list([makeFolder('release', null), makeFolder('notes', 'release'), ...targets]));
        // The list keeps the previous heading object only when nothing a drop reads has changed.
        expect(areSessionListIndexItemsEqual(before, before && { ...before })).toBe(true);
        expect(areSessionListIndexItemsEqual(before, after)).toBe(false);
    });

    it('keeps mirror geometry separate while drag metadata retains one Session address', () => {
        const base = sessionItem({ id: 'mirrored', groupKey: 'project-a', folderId: null, depth: 0, workspace: workspaceA });
        const shelf = { ...base, occurrenceRole: 'needsYou' as const, groupKey: 'attention' };
        const baseId = treeRowId.session('server-a', 'mirrored');
        const shelfId = treeRowId.session('server-a', 'mirrored', undefined, 'needsYou');
        const tree = buildSessionListTreeRows({
            items: [projectHeader('attention', workspaceA), shelf, projectHeader('project-a', workspaceA), base],
            rowBoundsById: new Map([[shelfId, bounds(40)], [baseId, bounds(160)]]),
        });
        const sessionRows = [...tree.rowMetadataById.values()].filter(item => item.kind === 'session');
        expect(sessionRows).toHaveLength(2);
        expect(tree.rows.filter(item => isSessionTreeRowId(item.id)).map(item => item.bounds.y)).toEqual([40, 160]);
        expect(sessionRows.map(item => [item.serverId, item.sessionId])).toEqual([
            ['server-a', 'mirrored'], ['server-a', 'mirrored'],
        ]);
        expect(buildSessionListDragSource({ tree, sourceRowId: shelfId }).metadata).toMatchObject({ serverId: 'server-a', sessionId: 'mirrored' });
    });

    it('keeps delimiter-bearing qualified Session tree rows distinct', () => {
        const first = treeRowId.session('https://home.example/a', 'b:c');
        const second = treeRowId.session('https://home.example/a:b', 'c');

        expect(first).not.toBe(second);
    });

    it('keeps equal Home-local folder ids distinct across Homes in the live drag tree', () => {
        const workspaceB = {
            ...workspaceA,
            serverId: 'server-b',
            rootPath: '/repo-b',
        } as const;
        const tree = buildSessionListTreeRows({
            items: [
                projectHeader('project-a', workspaceA),
                folderHeader({ id: 'same-folder', groupKey: 'project-a:folder:same-folder', depth: 0, workspace: workspaceA }),
                projectHeader('project-b', workspaceB),
                {
                    ...folderHeader({ id: 'same-folder', groupKey: 'project-b:folder:same-folder', depth: 0, workspace: workspaceB }),
                    serverId: 'server-b',
                },
            ],
        });
        const folderRows = [...tree.rowMetadataById.values()]
            .filter((metadata) => metadata.kind === 'folder');

        expect(folderRows).toHaveLength(2);
        expect(new Set(folderRows.map((metadata) => metadata.rowId)).size).toBe(2);
        expect(folderRows.map((metadata) => metadata.serverId)).toEqual(['server-a', 'server-b']);
        expect(new Set(folderRows.map((metadata) => metadata.orderKey)).size).toBe(2);
    });

    it('moves external and persisted sessions through the same folder instruction owner', () => {
        const items = [
            projectHeader('project-a', workspaceA),
            sessionItem({
                id: 'direct-a',
                groupKey: 'project-a',
                folderId: null,
                depth: 0,
                workspace: workspaceA,
                storageKind: 'direct',
            }),
            folderHeader({ id: 'folder-a', groupKey: 'project-a:folder:folder-a', depth: 0, workspace: workspaceA }),
        ];
        const tree = buildSessionListTreeRows({
            items,
            rowBoundsById: new Map([
                [treeRowId.workspaceRoot('project-a'), bounds(0)],
                [treeRowId.session('server-a', 'direct-a'), bounds(40)],
                [treeRowId.folder('server-a', 'folder-a'), bounds(80)],
            ]),
        });

        const result = resolveSessionListInstruction({
            tree,
            source: buildSessionListDragSource({ tree, sourceRowId: treeRowId.session('server-a', 'direct-a') }),
            pointer: pointer(100),
            foldersFeatureEnabled: true,
        });

        expect(result.instruction).toMatchObject({
            kind: 'nest-into',
            targetId: treeRowId.folder('server-a', 'folder-a'),
        });
        expect(result.sessionListBlockReason).toBeUndefined();
    });

    it('puts a Session under another Session on a middle drop, independent of folders and ordering', () => {
        const items = [
            projectHeader('project-a', workspaceA),
            sessionItem({ id: 'lead-a', groupKey: 'project-a', folderId: null, depth: 0, workspace: workspaceA }),
            sessionItem({ id: 'worker-a', groupKey: 'project-a', folderId: null, depth: 0, workspace: workspaceA }),
        ];
        const tree = buildSessionListTreeRows({
            items,
            rowBoundsById: new Map([
                [treeRowId.workspaceRoot('project-a'), bounds(0)],
                [treeRowId.session('server-a', 'lead-a'), bounds(40)],
                [treeRowId.session('server-a', 'worker-a'), bounds(80)],
            ]),
        });
        const source = buildSessionListDragSource({ tree, sourceRowId: treeRowId.session('server-a', 'worker-a') });
        const resolve = (y: number, canPutSessionUnder?: (sessionId: string, managerSessionId: string) => boolean) => resolveSessionListInstruction({
            tree,
            source,
            pointer: pointer(y),
            foldersFeatureEnabled: false,
            canReorderSessionSiblings: false,
            ...(canPutSessionUnder ? { canPutSessionUnder } : {}),
        });
        const onlyUnderLead = (sessionId: string, managerSessionId: string) => sessionId === 'worker-a' && managerSessionId === 'lead-a';

        const underLead = resolve(60, onlyUnderLead);
        expect(underLead.instruction).toMatchObject({
            kind: 'nest-into',
            targetId: treeRowId.session('server-a', 'lead-a'),
        });
        expect(underLead.visual).toEqual({ kind: 'outline', targetId: treeRowId.session('server-a', 'lead-a') });
        expect(underLead.sessionListBlockReason).toBeUndefined();

        // The edges still mean reorder, which this layout does not allow.
        expect(resolve(42, onlyUnderLead).instruction.kind).toBe('blocked');
        // Without the manager rule a Session row is never a drop target.
        expect(resolve(60).instruction.kind).toBe('blocked');
        expect(resolve(60, () => false).instruction.kind).toBe('blocked');
    });

    it('blocks all folder moves when the sessions.folders feature is disabled', () => {
        const tree = buildTree();

        const result = resolveSessionListInstruction({
            tree,
            source: buildSessionListDragSource({ tree, sourceRowId: treeRowId.session('server-a', 'inside-a') }),
            pointer: pointer(180),
            foldersFeatureEnabled: false,
        });

        expect(result.instruction.kind).toBe('blocked');
        expect(result.sessionListBlockReason).toBe('feature-disabled');
    });

    it('keeps same-container custom session reorder available without a durable folder scope', () => {
        const items: SessionListIndexItem[] = [
            { type: 'header', title: 'Pinned', headerKind: 'pinned', groupKey: PINNED_GROUP_KEY_V1 },
            {
                type: 'session',
                sessionId: 'unscoped-a',
                serverId: 'server-a',
                storageKind: 'persisted',
                groupKey: PINNED_GROUP_KEY_V1,
                groupKind: 'pinned',
                pinned: true,
            },
            {
                type: 'session',
                sessionId: 'unscoped-b',
                serverId: 'server-a',
                storageKind: 'persisted',
                groupKey: PINNED_GROUP_KEY_V1,
                groupKind: 'pinned',
                pinned: true,
            },
        ];
        const tree = buildSessionListTreeRows({
            items,
            rowBoundsById: new Map([
                [treeRowId.session('server-a', 'unscoped-a'), bounds(40)],
                [treeRowId.session('server-a', 'unscoped-b'), bounds(80)],
            ]),
        });

        const result = resolveSessionListInstruction({
            tree,
            source: buildSessionListDragSource({
                tree,
                sourceRowId: treeRowId.session('server-a', 'unscoped-a'),
            }),
            pointer: pointer(90),
            foldersFeatureEnabled: true,
        });

        expect(result.instruction).toMatchObject({
            kind: 'reorder-before',
            targetId: treeRowId.session('server-a', 'unscoped-b'),
        });
        expect(result.sessionListBlockReason).toBeUndefined();
    });

    it('keeps same-container custom session reorder available when folders are disabled', () => {
        const tree = buildSessionListTreeRows({
            items: pinnedItems(),
            rowBoundsById: new Map([
                [treeRowId.session('server-a', 'pinned-a'), bounds(40)],
                [treeRowId.session('server-a', 'pinned-b'), bounds(80)],
            ]),
        });

        const result = resolveSessionListInstruction({
            tree,
            source: buildSessionListDragSource({
                tree,
                sourceRowId: treeRowId.session('server-a', 'pinned-a'),
            }),
            pointer: pointer(90),
            foldersFeatureEnabled: false,
        });

        expect(result.instruction).toMatchObject({
            kind: 'reorder-before',
            targetId: treeRowId.session('server-a', 'pinned-b'),
        });
        expect(result.sessionListBlockReason).toBeUndefined();
    });

    it('blocks an ineligible sibling reorder without blocking valid folder containment', () => {
        const pinnedTree = buildSessionListTreeRows({
            items: pinnedItems(),
            rowBoundsById: new Map([
                [treeRowId.session('server-a', 'pinned-a'), bounds(40)],
                [treeRowId.session('server-a', 'pinned-b'), bounds(80)],
            ]),
        });

        const reorder = resolveSessionListInstruction({
            tree: pinnedTree,
            source: buildSessionListDragSource({
                tree: pinnedTree,
                sourceRowId: treeRowId.session('server-a', 'pinned-a'),
            }),
            pointer: pointer(90),
            foldersFeatureEnabled: true,
            canReorderSessionSiblings: false,
        });

        expect(reorder.instruction.kind).toBe('blocked');
        expect(reorder.visual).toEqual({ kind: 'none' });
        expect(reorder.sessionListBlockReason).toBe('ordering-mode');

        const mixedTree = buildTree();
        const folderHeadingEdge = resolveSessionListInstruction({
            tree: mixedTree,
            source: buildSessionListDragSource({
                tree: mixedTree,
                sourceRowId: treeRowId.session('server-a', 'root-a'),
            }),
            pointer: pointer(42),
            foldersFeatureEnabled: true,
            canReorderSessionSiblings: false,
        });

        expect(folderHeadingEdge.instruction).toMatchObject({ kind: 'nest-into', targetId: treeRowId.folder('server-a', 'folder-a') });

        const folderTree = buildTree();
        const containment = resolveSessionListInstruction({
            tree: folderTree,
            source: buildSessionListDragSource({
                tree: folderTree,
                sourceRowId: treeRowId.session('server-a', 'inside-a'),
            }),
            pointer: pointer(180),
            foldersFeatureEnabled: true,
            canReorderSessionSiblings: false,
        });

        expect(containment.instruction).toMatchObject({
            kind: 'nest-into',
            targetId: treeRowId.folder('server-a', 'folder-b'),
        });
        expect(containment.sessionListBlockReason).toBeUndefined();
    });

    it('admits same-Home section membership without a workspace scope', () => {
        const items: SessionListIndexItem[] = [
            projectHeader('project-a', workspaceA),
            {
                type: 'session',
                sessionId: 'unscoped',
                serverId: 'server-a',
                storageKind: 'persisted',
                groupKey: 'project-a',
                groupKind: 'project',
            },
            { type: 'header', headerKind: 'folder', title: 'Section A', folderId: 'folder-a',
                groupKey: 'section-a', folderDepth: 0, serverId: 'server-a' },
        ];
        const tree = buildSessionListTreeRows({
            items,
            rowBoundsById: new Map([
                [treeRowId.workspaceRoot('project-a'), bounds(0)],
                [treeRowId.session('server-a', 'unscoped'), bounds(40)],
                [treeRowId.folder('server-a', 'folder-a'), bounds(80)],
            ]),
        });

        const result = resolveSessionListInstruction({
            tree,
            source: buildSessionListDragSource({
                tree,
                sourceRowId: treeRowId.session('server-a', 'unscoped'),
            }),
            pointer: pointer(100),
            foldersFeatureEnabled: true,
        });

        expect(result.instruction).toMatchObject({ kind: 'nest-into', targetId: treeRowId.folder('server-a', 'folder-a') });
        expect(result.sessionListBlockReason).toBeUndefined();
    });

    it.each([162, 180, 198])('takes a Session anywhere on a folder heading (y %i)', y => {
        const tree = buildTree();
        const result = resolveSessionListInstruction({ tree, pointer: pointer(y), foldersFeatureEnabled: true,
            source: buildSessionListDragSource({ tree, sourceRowId: treeRowId.session('server-a', 'root-a') }) });
        expect(result.instruction).toMatchObject({ kind: 'nest-into', targetId: treeRowId.folder('server-a', 'folder-b') });
    });

    it.each([2, 20, 38])('takes a Session back to its Project anywhere on the Project heading (y %i)', y => {
        const tree = buildTree();
        const result = resolveSessionListInstruction({ tree, pointer: pointer(y), foldersFeatureEnabled: true,
            source: buildSessionListDragSource({ tree, sourceRowId: treeRowId.session('server-a', 'inside-a') }) });
        expect(result.instruction).toMatchObject({ kind: 'nest-into', targetId: treeRowId.workspaceRoot('project-a') });
    });

    it.each([342, 360, 378])('refuses another Project’s folder on the same Home anywhere on its heading (y %i)', y => {
        const tree = buildTree();

        const result = resolveSessionListInstruction({
            tree,
            source: buildSessionListDragSource({ tree, sourceRowId: treeRowId.session('server-a', 'inside-a') }),
            pointer: pointer(y),
            foldersFeatureEnabled: true,
        });

        expect(result.instruction.kind).toBe('blocked');
        expect(result.sessionListBlockReason).toBe('folder_project_mismatch');
    });

    it('takes a Session from another checkout into a folder shown under the same Project', () => {
        const projectKey = { serverId: 'server-a', projectKey: 'shared-project' };
        const target = treeRowId.folder('server-a', 'checkout-a');
        const tree = buildSessionListTreeRows({
            items: [
                { ...projectHeader('shared', workspaceB), projectKey },
                { ...folderHeader({ id: 'checkout-a', groupKey: 'shared:checkout-a', depth: 0, workspace: workspaceB }),
                    folderWorkspace: workspaceA },
                { ...sessionItem({ id: 'checkout-b', groupKey: 'shared', folderId: null, depth: 0, workspace: workspaceB }), projectKey },
            ],
            rowBoundsById: new Map([
                [treeRowId.workspaceRoot('shared'), bounds(0)],
                [target, bounds(40)],
                [treeRowId.session('server-a', 'checkout-b'), bounds(80)],
            ]),
        });

        const result = resolveSessionListInstruction({ tree,
            source: buildSessionListDragSource({ tree, sourceRowId: treeRowId.session('server-a', 'checkout-b') }),
            pointer: pointer(60), foldersFeatureEnabled: true });

        expect(result.instruction).toMatchObject({ kind: 'nest-into', targetId: target });
    });

    it('resolves a session drop into a sibling folder as a nest instruction', () => {
        const tree = buildTree();

        const result = resolveSessionListInstruction({
            tree,
            source: buildSessionListDragSource({ tree, sourceRowId: treeRowId.session('server-a', 'inside-a') }),
            pointer: pointer(180),
            foldersFeatureEnabled: true,
        });

        expect(result.instruction).toEqual({
            kind: 'nest-into',
            targetId: treeRowId.folder('server-a', 'folder-b'),
            containerId: treeRowId.folder('server-a', 'folder-b'),
            parentId: treeRowId.folder('server-a', 'folder-b'),
            depth: 1,
        });
        expect(result.visual).toEqual({ kind: 'outline', targetId: treeRowId.folder('server-a', 'folder-b') });
    });

    it('resolves a session drop onto workspace-root whitespace as a scoped root move', () => {
        const tree = buildSessionListTreeRows({
            items: [
                projectHeader('project-a', workspaceA),
                sessionItem({ id: 'root-a', groupKey: 'project-a', folderId: null, depth: 0, workspace: workspaceA }),
                projectHeader('project-b', workspaceB),
                folderHeader({ id: 'folder-a', groupKey: 'section-a', depth: 0, workspace: workspaceA }),
                sessionItem({ id: 'inside-a', groupKey: 'section-a', folderId: 'folder-a', depth: 1, workspace: workspaceA }),
            ],
            rowBoundsById: new Map([
                [treeRowId.workspaceRoot('project-a'), bounds(0)],
                [treeRowId.session('server-a', 'root-a'), bounds(40)],
                [treeRowId.workspaceRoot('project-b'), bounds(120)],
                [treeRowId.folder('server-a', 'folder-a'), bounds(200)],
                [treeRowId.session('server-a', 'inside-a'), bounds(240)],
            ]),
            dropZoneBounds: [{ containerId: treeRowId.workspaceRoot('project-a'), role: 'root-after-last',
                bounds: { x: 0, y: 84, width: 320, height: 16 } }],
        });

        const result = resolveSessionListInstruction({
            tree,
            source: buildSessionListDragSource({ tree, sourceRowId: treeRowId.session('server-a', 'inside-a') }),
            pointer: pointer(90),
            foldersFeatureEnabled: true,
        });

        expect(result.instruction).toEqual({
            kind: 'move-to-root',
            containerId: treeRowId.workspaceRoot('project-a'),
            rootId: treeRowId.workspaceRoot('project-a'),
            depth: 0,
        });
    });

    it('resolves workspace-root whitespace using implicit production drop zones', () => {
        const tree = buildSessionListTreeRows({
            items: [
                projectHeader('project-a', workspaceA),
                sessionItem({ id: 'root-a', groupKey: 'project-a', folderId: null, depth: 0, workspace: workspaceA }),
                projectHeader('project-b', workspaceB),
                folderHeader({ id: 'folder-a', groupKey: 'section-a', depth: 0, workspace: workspaceA }),
                sessionItem({ id: 'inside-a', groupKey: 'section-a', folderId: 'folder-a', depth: 1, workspace: workspaceA }),
            ],
            rowBoundsById: new Map<string, WindowBounds>([
                [treeRowId.workspaceRoot('project-a'), bounds(0)],
                [treeRowId.session('server-a', 'root-a'), bounds(40)],
                [treeRowId.workspaceRoot('project-b'), bounds(120)],
                [treeRowId.folder('server-a', 'folder-a'), bounds(200)],
                [treeRowId.session('server-a', 'inside-a'), bounds(240)],
            ]),
        });

        const result = resolveSessionListInstruction({
            tree,
            source: buildSessionListDragSource({ tree, sourceRowId: treeRowId.session('server-a', 'inside-a') }),
            pointer: pointer(90),
            foldersFeatureEnabled: true,
        });

        expect(result.instruction).toEqual({
            kind: 'move-to-root',
            containerId: treeRowId.workspaceRoot('project-a'),
            rootId: treeRowId.workspaceRoot('project-a'),
            depth: 0,
        });
        expect(result.visual).toEqual({
            kind: 'line',
            targetId: treeRowId.workspaceRoot('project-a'),
            edge: 'bottom',
            depth: 0,
            dropZoneRole: 'root-after-last',
        });
    });

    it('resolves pinned session reordering within the pinned group', () => {
        const tree = buildSessionListTreeRows({
            items: pinnedItems(),
            rowBoundsById: new Map<string, WindowBounds>([
                [treeRowId.session('server-a', 'pinned-a'), bounds(40)],
                [treeRowId.session('server-a', 'pinned-b'), bounds(80)],
            ]),
        });

        const result = resolveSessionListInstruction({
            tree,
            source: buildSessionListDragSource({ tree, sourceRowId: treeRowId.session('server-a', 'pinned-a') }),
            pointer: pointer(82),
            foldersFeatureEnabled: true,
        });

        expect(result.instruction).toEqual({
            kind: 'reorder-before',
            targetId: treeRowId.session('server-a', 'pinned-b'),
            containerId: PINNED_GROUP_KEY_V1,
            parentId: null,
            depth: 0,
        });
        expect(result.visual).toEqual({
            kind: 'line',
            targetId: treeRowId.session('server-a', 'pinned-b'),
            edge: 'top',
            depth: 0,
        });
    });

    it('does not mix Session rows into the section header order', () => {
        const tree = buildSessionListTreeRows({
            items: mixedWorkspaceItems(),
            rowBoundsById: new Map<string, WindowBounds>([
                [treeRowId.workspaceRoot('project-a'), bounds(0)],
                [treeRowId.folder('server-a', 'folder-a'), bounds(40)],
                [treeRowId.session('server-a', 'inside-a'), bounds(80)],
                [treeRowId.folder('server-a', 'child-a'), bounds(120)],
                [treeRowId.folder('server-a', 'folder-b'), bounds(170)],
                [treeRowId.session('server-a', 'root-a'), bounds(210)],
                [treeRowId.workspaceRoot('project-b'), bounds(300)],
                [treeRowId.folder('server-a', 'folder-c'), bounds(340)],
            ]),
        });

        const result = resolveSessionListInstruction({
            tree,
            source: buildSessionListDragSource({ tree, sourceRowId: treeRowId.session('server-a', 'inside-a') }),
            pointer: pointer(165),
            foldersFeatureEnabled: true,
        });

        expect(result.instruction).toMatchObject({ kind: 'nest-into', targetId: treeRowId.folder('server-a', 'folder-b') });
        expect(result.visual).toEqual({ kind: 'outline', targetId: treeRowId.folder('server-a', 'folder-b') });
    });

    it('says why a Session cannot go among another Project’s rows, and not that of a folder', () => {
        const tree = buildTree();
        const over = (sourceRowId: string, y: number) => resolveSessionListInstruction({ tree, pointer: pointer(y),
            foldersFeatureEnabled: true, source: buildSessionListDragSource({ tree, sourceRowId }) });
        expect(over(treeRowId.session('server-a', 'root-a'), 320)).toMatchObject({
            instruction: { kind: 'blocked' }, sessionListBlockReason: 'folder_project_mismatch' });
        const folder = over(treeRowId.folder('server-a', 'folder-b'), 320);
        expect(folder.instruction.kind).toBe('blocked');
        expect(folder.sessionListBlockReason).toBe('folder_scope_mismatch');
    });

    it('marks the folder, not a slot, when a Session lands between another folder’s Sessions', () => {
        const tree = buildTree();
        const result = resolveSessionListInstruction({ tree, pointer: pointer(82), foldersFeatureEnabled: true,
            source: buildSessionListDragSource({ tree, sourceRowId: treeRowId.session('server-a', 'root-a') }) });
        expect(result.instruction).toMatchObject({ containerId: treeRowId.folder('server-a', 'folder-a') });
        expect(result.visual).toEqual({ kind: 'outline', targetId: treeRowId.folder('server-a', 'folder-a') });
    });

    it('marks the Project, not a slot, when a Session leaves its folder between the Project’s own rows', () => {
        const tree = buildTree();
        const over = (sourceRowId: string, y: number) => resolveSessionListInstruction({ tree, pointer: pointer(y),
            foldersFeatureEnabled: true, source: buildSessionListDragSource({ tree, sourceRowId }) });
        const project = { kind: 'outline', targetId: treeRowId.workspaceRoot('project-a') };
        const session = treeRowId.session('server-a', 'inside-a');
        expect(over(session, 202)).toMatchObject({ instruction: { kind: 'reorder-before' }, visual: project });
        expect(over(session, 238)).toMatchObject({ instruction: { kind: 'reorder-after' }, visual: project });
        expect(over(treeRowId.folder('server-a', 'child-a'), 162)).toMatchObject({
            instruction: { kind: 'reorder-before' }, visual: project });
        // A folder already at that level keeps the slot, because its order is saved.
        expect(over(treeRowId.folder('server-a', 'folder-b'), 42).visual).toMatchObject({ kind: 'line' });
    });

    it('keeps imported folders nested and refuses a move into their descendants', () => {
        const tree = buildTree();

        const source = buildSessionListDragSource({ tree, sourceRowId: treeRowId.folder('server-a', 'folder-a') });
        expect(source.excludedDescendantIds.has(treeRowId.folder('server-a', 'child-a'))).toBe(true);

        const result = resolveSessionListInstruction({
            tree,
            source,
            pointer: pointer(140),
            foldersFeatureEnabled: true,
        });

        expect(result.instruction).toEqual({
            kind: 'blocked',
            reason: 'descendant-cycle',
            hintTargetId: treeRowId.folder('server-a', 'child-a'),
        });
    });
});
