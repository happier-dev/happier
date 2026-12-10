import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as Monaco from 'monaco-editor';
import {
    applyWorkspaceTabIntents,
    collectWorkspaceTabIntents,
    reconcileWorkspaceSyncedTabs,
    type SharedWorkspaceTabs,
} from './workspaceSyncedTabs';
import { admitWorkspaceSingletonState } from './workspaceDestinationPolicy';
import { createWorkspaceState, reduceWorkspaceState, type WorkspaceState } from './workspaceState';
import { areSessionListIndexItemsEqual, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { createMonacoDecorations } from '@/components/ui/code/editor/surfaces/monacoDecorations';
import {
    readRunningExecutionRunRoster,
    refreshRunningExecutionRunRoster,
    subscribeRunningExecutionRunRoster,
} from '@/sync/runtime/executionRuns/executionRunActivityBus';
import type { ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';

afterEach(() => {
    vi.restoreAllMocks();
});

function makeSharedTabs(count: number): SharedWorkspaceTabs {
    const order: string[] = [];
    const tabsById: Record<string, SharedWorkspaceTabs['tabsById'][string]> = {};
    for (let i = 0; i < count; i += 1) {
        const id = `tab-${i}`;
        order.push(id);
        tabsById[id] = {
            id,
            target: { kind: 'session', params: { id: `sess-${i}`, serverId: 'home-a' } },
            pinned: i % 5 === 0,
        };
    }
    return { v: 1, tabsById, order, pairs: [['tab-0', 'tab-1'], ['tab-2', 'tab-3']] };
}

function makeWorkspaceState(count: number): WorkspaceState {
    let state = createWorkspaceState({
        id: 'tab-0',
        target: { kind: 'session', params: { id: 'sess-0', serverId: 'home-a' } },
        pinned: true,
        preview: false,
    });
    const groupId = state.focusedGroupId;
    for (let i = 1; i < count; i += 1) {
        state = reduceWorkspaceState(state, {
            type: 'openTab',
            groupId,
            tab: {
                id: `tab-${i}`,
                target: { kind: 'session', params: { id: `sess-${i}`, serverId: 'home-a' } },
                pinned: i % 5 === 0,
                preview: false,
            },
        });
    }
    return { ...state, tabPairs: [['tab-0', 'tab-1'], ['tab-2', 'tab-3']] };
}

describe('W70 UI Screens Algorithms Cost Contracts', () => {
    it('workspaceSyncedTabs compares records and orders without JSON.stringify allocations', () => {
        const base = makeSharedTabs(60);
        const state = makeWorkspaceState(60);
        const stringifySpy = vi.spyOn(JSON, 'stringify');

        const unchanged = applyWorkspaceTabIntents(base, [{ type: 'move', tabId: 'tab-0', beforeId: 'tab-1' }]);
        expect(unchanged).toBe(base);

        const nextState = reduceWorkspaceState(state, {
            type: 'setPinned',
            tabId: 'tab-5',
            pinned: !state.tabs['tab-5']!.pinned,
        });
        const intents = collectWorkspaceTabIntents(state, nextState);
        expect(intents).toHaveLength(1);

        const reconciled = reconcileWorkspaceSyncedTabs(state, base);
        expect(reconciled).toBe(state);
        expect(stringifySpy).toHaveBeenCalledTimes(0);
    });

    it('admitWorkspaceSingletonState avoids JSON.stringify when retiring duplicate singletons', () => {
        let state = createWorkspaceState({
            id: 'wf-1',
            target: { kind: 'workflows', params: { workspacePathname: '/workflows' } },
            pinned: false,
            preview: false,
        });
        const groupId = state.focusedGroupId;
        for (let i = 0; i < 40; i += 1) {
            state = reduceWorkspaceState(state, {
                type: 'openTab',
                groupId,
                tab: {
                    id: `wf-dup-${i}`,
                    target: { kind: 'workflows', params: { workspacePathname: '/workflows' } },
                    pinned: false,
                    preview: false,
                },
            });
        }
        const catalog = [{ id: 'workflows', kind: 'builtin' as const }] as unknown as Parameters<typeof admitWorkspaceSingletonState>[1];
        let idCounter = 0;
        const stringifySpy = vi.spyOn(JSON, 'stringify');

        const admitted = admitWorkspaceSingletonState(state, catalog, () => `gen-${++idCounter}`);
        expect(Object.keys(admitted.tabs)).toHaveLength(1);
        const tabPairStringifies = stringifySpy.mock.calls.filter(
            (call) => Array.isArray(call[0]) && call[0].every((entry) => Array.isArray(entry)),
        );
        expect(tabPairStringifies).toHaveLength(0);
    });

    it('areSessionListIndexItemsEqual compares header displayState and session contextualSearchReasons without JSON.stringify', () => {
        const headerA: SessionListIndexItem = {
            type: 'header',
            title: 'Workspace A',
            headerKind: 'project',
            groupKey: 'group-a',
            serverId: 'home-a',
            displayState: {
                status: 'available',
                value: 'Ready',
            },
        };
        const headerB: SessionListIndexItem = {
            ...headerA,
            displayState: {
                status: 'available',
                value: 'Ready',
            },
        };
        const sessionA: SessionListIndexItem = {
            type: 'session',
            sessionId: 'sess-1',
            serverId: 'home-a',
            contextualSearchReasons: ['transcript', 'archived'],
        };
        const sessionB: SessionListIndexItem = {
            ...sessionA,
            contextualSearchReasons: ['transcript', 'archived'],
        };

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const joinSpy = vi.spyOn(Array.prototype, 'join');

        expect(areSessionListIndexItemsEqual(headerA, headerB)).toBe(true);
        expect(areSessionListIndexItemsEqual(sessionA, sessionB)).toBe(true);
        expect(stringifySpy).toHaveBeenCalledTimes(0);
        expect(joinSpy).toHaveBeenCalledTimes(0);
    });

    it('executionRunActivityBus publishRoster retains equal runs without JSON.stringify', async () => {
        const makeRun = (index: number): ExecutionRunPublicState => ({
            runId: `run-${index}`,
            callId: `call-${index}`,
            sidechainId: `sc-${index}`,
            intent: 'review',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            permissionMode: 'read_only',
            retentionPolicy: 'ephemeral',
            runClass: 'bounded',
            ioMode: 'request_response',
            status: 'running',
            startedAtMs: 1_000 + index,
            display: { title: `Run ${index}`, groupId: 'grp-1' },
        });
        let tick = 0;
        const read = vi.fn(async () => {
            tick += 1;
            return Array.from({ length: 40 }, (_, i) => makeRun(i));
        });
        const address = { serverId: 'home-a', sessionId: 'sess-w70-bus' };
        const stop = subscribeRunningExecutionRunRoster(address, () => {}, read);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(readRunningExecutionRunRoster(address)).toHaveLength(40);
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        refreshRunningExecutionRunRoster(address);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(tick).toBeGreaterThanOrEqual(2);
        expect(stringifySpy).toHaveBeenCalledTimes(0);
        stop();
    });

    it('createMonacoDecorations navigate and keydown avoid sorting and cloning all decorations', () => {
        const count = 200;
        let position = { lineNumber: 50, column: 1 };
        let keyListener: ((event: Monaco.IKeyboardEvent) => void) | undefined;
        let mouseListener: ((event: Monaco.editor.IEditorMouseEvent) => void) | undefined;
        let getRangeCalls = 0;
        const ranges: Monaco.IRange[] = [];
        const editor = {
            getModel: () => ({
                getLineCount: () => 500,
                getLineMaxColumn: () => 80,
                validateRange: (range: Monaco.IRange) => range as Monaco.Range,
            }),
            createDecorationsCollection: () => ({
                set: (items: Monaco.editor.IModelDeltaDecoration[]) => {
                    ranges.length = 0;
                    for (const item of items) ranges.push(item.range);
                    return [];
                },
                getRange: (index: number) => {
                    getRangeCalls += 1;
                    return (ranges[index] ?? null) as Monaco.Range | null;
                },
                clear: () => { ranges.length = 0; },
            }),
            onMouseDown: (listener: (event: Monaco.editor.IEditorMouseEvent) => void) => {
                mouseListener = listener;
                return { dispose() {} };
            },
            onKeyDown: (listener: (event: Monaco.IKeyboardEvent) => void) => {
                keyListener = listener;
                return { dispose() {} };
            },
            getPosition: () => position,
            setPosition: (next: typeof position) => { position = next; },
            revealLineInCenter() {},
            focus() {},
        };
        const monacoStub = {
            editor: { TrackedRangeStickiness: { NeverGrowsWhenTypingAtEdges: 1 } },
            KeyCode: { F5: 63 },
        } as unknown as Pick<typeof Monaco, 'editor' | 'KeyCode'>;
        const presses: unknown[] = [];
        const runtime = createMonacoDecorations(editor, monacoStub, (layer, item) => presses.push({ layer, item }));
        runtime.set(
            'change',
            Array.from({ length: count }, (_, i) => ({
                id: `c-${i}`,
                key: `k-${i}`,
                kind: 'modified' as const,
                startLine: (count - i) * 2,
                endLine: (count - i) * 2,
            })),
        );

        const sortSpy = vi.spyOn(Array.prototype, 'sort');
        const reverseSpy = vi.spyOn(Array.prototype, 'reverse');
        runtime.navigate(1);
        expect(position.lineNumber).toBe(52);
        runtime.navigate(-1);
        expect(position.lineNumber).toBe(50);
        expect(sortSpy).toHaveBeenCalledTimes(0);
        expect(reverseSpy).toHaveBeenCalledTimes(0);

        getRangeCalls = 0;
        mouseListener?.({
            target: {
                position: { lineNumber: count * 2, column: 1 },
                element: { closest: (sel: string) => (sel === '.happier-editor-layer-change' ? {} : null) },
            },
        } as unknown as Monaco.editor.IEditorMouseEvent);
        expect(getRangeCalls).toBeLessThanOrEqual(2);

        getRangeCalls = 0;
        position = { lineNumber: 50, column: 1 };
        keyListener?.({
            browserEvent: { isComposing: false },
            altKey: true,
            ctrlKey: false,
            metaKey: false,
            shiftKey: false,
            keyCode: 63,
            preventDefault() {},
            stopPropagation() {},
        } as unknown as Monaco.IKeyboardEvent);
        expect(getRangeCalls).toBeLessThanOrEqual(count + 2);
        runtime.dispose();
    });
});
