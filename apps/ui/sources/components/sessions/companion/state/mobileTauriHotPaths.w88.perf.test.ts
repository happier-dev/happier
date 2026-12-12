import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, standardCleanup } from '@/dev/testkit';
import * as protocolSessions from '@happier-dev/protocol/sessions/presentation/currentSessionPresentationV1';

import {
    SessionCompanionPreferencesV1Schema,
    normalizeSessionCompanionPreference,
    isUnreadableSessionCompanionPreference,
} from './sessionCompanionPreference';
import {
    readSideChatDeviceState,
    saveSideChatDeviceState,
} from '@/components/sessions/sideChat/sideChatDeviceState';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import {
    createBuiltinPaneDestination,
    findSelectedPaneSlot,
    readSelectedPaneDestinationSlot,
    selectedPaneDestinationResourceId,
    selectedPaneDestinationTabKey,
} from '@/components/appShell/panes/model/selectedPaneDestination';
import { appPaneReduce, createAppPaneState } from '@/components/appShell/panes/model/appPaneReducer';
import {
    resetSessionListScrollRetentionForTests,
    useSessionListScrollRetention,
} from '@/components/sessions/shell/scroll/useSessionListScrollRetention';

afterEach(() => {
    standardCleanup();
    resetSessionListScrollRetentionForTests();
    vi.restoreAllMocks();
});

describe('W88 Mobile, Tauri & Side-Chat hot-path cost contracts', () => {
    it('W4 (sessionCompanionPreference): parses each stored entry once and caches normalized frozen preferences', () => {
        const instance = {
            v: 1 as const,
            id: 'copy-a',
            definition: { kind: 'installed' as const, surface: { pluginId: 'acme.tools', localId: 'glance' } },
            bindings: { session: { kind: 'context' as const, slot: 'session' } },
        };
        const rawEntry = {
            v: 1,
            visible: true,
            collapsed: false,
            edge: 'trailing',
            density: 'compact',
            items: [{ kind: 'builtin', id: 'session_summary' }, { kind: 'instance', instance }],
        };

        const strictItemParseSpy = vi.spyOn(protocolSessions.SessionCompanionPresentationItemRefV1Schema, 'parse');

        // 1) Schema parse of 25 stored entries must NOT double-parse each entry.
        let edgeReads = 0;
        const trackedMap: Record<string, unknown> = {};
        for (let i = 0; i < 25; i++) {
            const entry = { ...rawEntry };
            const edgeVal = 'trailing';
            Object.defineProperty(entry, 'edge', {
                enumerable: true,
                get() {
                    edgeReads += 1;
                    return edgeVal;
                },
            });
            trackedMap[`sess-${i}`] = entry;
        }
        const parsed = SessionCompanionPreferencesV1Schema.parse(trackedMap);
        expect(Object.keys(parsed)).toHaveLength(25);
        // Before: 50 reads (parsed in z.transform AND re-parsed in z.record!).
        // After: 25 reads (1 per entry)!
        expect(edgeReads).toBe(25);

        // 2) normalizeSessionCompanionPreference must NOT re-parse instance with strict schema,
        // and repeated normalize/isUnreadable on an already-normalized or deeply-frozen preference returns identical ref with 0 parses.
        strictItemParseSpy.mockClear();
        const normalized = normalizeSessionCompanionPreference(rawEntry);
        expect(normalized.items).toHaveLength(2);
        expect(strictItemParseSpy).toHaveBeenCalledTimes(0);

        const again = normalizeSessionCompanionPreference(normalized);
        expect(again).toBe(normalized);
        expect(isUnreadableSessionCompanionPreference(normalized)).toBe(false);

        const frozenInstance = Object.freeze({
            ...instance,
            definition: Object.freeze({ ...instance.definition, surface: Object.freeze({ ...instance.definition.surface }) }),
            bindings: Object.freeze({ session: Object.freeze({ ...instance.bindings.session }) }),
        });
        const frozenInput = Object.freeze({
            ...rawEntry,
            items: Object.freeze([
                Object.freeze({ kind: 'builtin', id: 'session_summary' }),
                Object.freeze({ kind: 'instance', instance: frozenInstance }),
            ]),
        });
        const firstFrozen = normalizeSessionCompanionPreference(frozenInput);
        const secondFrozen = normalizeSessionCompanionPreference(frozenInput);
        expect(secondFrozen).toBe(firstFrozen);

        strictItemParseSpy.mockRestore();
    });

    it('W5 (sideChatDeviceState): avoids redundant JSON.parse/Zod validation on unchanged reads and JSON.stringify on repeated saves', () => {
        const scope = { serverId: 'home-w88', accountId: 'acct-w88' };
        const state = {
            recents: Array.from({ length: 12 }, (_, i) => ({ serverId: 'home-w88', sessionId: `sess-${i}` })),
            placement: 'floating' as const,
            rects: Object.fromEntries(
                Array.from({ length: 8 }, (_, i) => [`sess-${i}`, { x: 40 + i * 10, y: 60 + i * 10, width: 420, height: 640 }]),
            ),
            dockWidth: 420,
        };

        saveSideChatDeviceState(scope, state);
        // Prime first read
        const first = readSideChatDeviceState(scope);
        expect(first).toEqual(state);

        const parseSpy = vi.spyOn(JSON, 'parse');
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        for (let i = 0; i < 40; i++) {
            const read = readSideChatDeviceState(scope);
            expect(read.placement).toBe('floating');
        }
        for (let i = 0; i < 40; i++) {
            saveSideChatDeviceState(scope, state);
        }
        const parseCalls = parseSpy.mock.calls.length;
        const stringifyCalls = stringifySpy.mock.calls.length;
        parseSpy.mockRestore();
        stringifySpy.mockRestore();

        // Before: 40 JSON.parse + 40 Zod parses + 40 JSON.stringify calls on unchanged state!
        // After: 0 JSON.parse and 0 JSON.stringify when raw storage / state ref is unchanged!
        expect(parseCalls).toBe(0);
        expect(stringifyCalls).toBe(0);

        // External storage mutation MUST still be observed immediately (never stale!)
        const updated = { ...state, placement: 'docked' as const };
        saveSideChatDeviceState(scope, updated);
        expect(readSideChatDeviceState(scope).placement).toBe('docked');

        // External storage clear MUST re-persist even for the same state reference
        const storage = getPersistenceStorage();
        for (const k of storage.getAllKeys()) {
            if (k.includes('side-chat-presentation-v1')) storage.delete(k);
        }
        saveSideChatDeviceState(scope, updated);
        expect(readSideChatDeviceState(scope).placement).toBe('docked');
    });

    it('W6 (selectedPaneDestination): resolves pane slot keys and finds slots in O(1) without JSON.stringify per call', () => {
        let appState = appPaneReduce(createAppPaneState({ maxScopesInMemory: 10 }), {
            type: 'openRight',
            scopeId: 's',
            tabId: 'files',
        });
        appState = appPaneReduce(appState, {
            type: 'openBottom',
            scopeId: 's',
            tabId: 'terminal',
        });
        appState = appPaneReduce(appState, {
            type: 'openDetailsOverlay',
            scopeId: 's',
            destination: { pluginId: 'acme.pane', localId: 'preview' },
        });
        const scope = appState.scopes.s;
        const rightKey = selectedPaneDestinationTabKey('right');
        const bottomKey = selectedPaneDestinationTabKey('bottom');
        const overlayKey = selectedPaneDestinationTabKey('detailsOverlay');
        const builtinDest = createBuiltinPaneDestination('terminal');
        // Prime resourceId cache for immutable destination
        const expectedResId = selectedPaneDestinationResourceId(builtinDest);

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        for (let i = 0; i < 60; i++) {
            expect(selectedPaneDestinationTabKey('right')).toBe(rightKey);
            expect(readSelectedPaneDestinationSlot(rightKey)).toBe('right');
            expect(readSelectedPaneDestinationSlot(bottomKey)).toBe('bottom');
            expect(readSelectedPaneDestinationSlot(overlayKey)).toBe('detailsOverlay');
            expect(readSelectedPaneDestinationSlot('file:/repo/src/index.ts')).toBeNull();
            expect(findSelectedPaneSlot(scope, 'file:/repo/src/index.ts')).toBeNull();
            expect(selectedPaneDestinationResourceId(builtinDest)).toBe(expectedResId);
        }
        const stringifyCalls = stringifySpy.mock.calls.length;
        stringifySpy.mockRestore();

        // Before: 60 * (1 + 1 + 2 + 3 + 3 + 6 + 1) = 1,020+ JSON.stringify calls!
        // After: 0 JSON.stringify calls!
        expect(stringifyCalls).toBe(0);

        // Functional parity check for matching slots
        expect(findSelectedPaneSlot(scope, rightKey)?.paneType).toBe('rightPane');
        expect(findSelectedPaneSlot(scope, bottomKey)?.paneType).toBe('bottomPane');
        expect(findSelectedPaneSlot(scope, overlayKey)?.paneType).toBe('detailsPane');
    });

    it('W7 (useSessionListScrollRetention): finds first visible session in O(V) without Array.sort or Array.slice', async () => {
        const scrollToIndex = vi.fn();
        const scrollToOffset = vi.fn();
        const nodeIds = Array.from({ length: 500 }, (_, i) => `session:home-1:s-${i}`);
        const hook = await renderHook(
            (props: { nodeIds: string[] }) => useSessionListScrollRetention({
                retentionKey: 'w88-scroll-test',
                scrollToOffset,
                scrollToIndex,
                nodeIds: props.nodeIds,
                surfaceActive: true,
            }),
            { initialProps: { nodeIds } },
        );

        const sortSpy = vi.spyOn(Array.prototype, 'sort');
        const sliceSpy = vi.spyOn(Array.prototype, 'slice');

        const viewableItems = Array.from({ length: 40 }, (_, i) => ({
            index: 40 - i,
            isViewable: i % 5 !== 0,
            item: { id: i % 3 === 0 ? `header:${i}` : `session:home-1:s-${40 - i}` },
        }));

        for (let tick = 0; tick < 20; tick++) {
            act(() => {
                hook.getCurrent().handleViewableItemsChanged({ viewableItems });
            });
        }
        const sortCalls = sortSpy.mock.calls.length;
        sortSpy.mockRestore();
        // Before: Array.prototype.sort called 20 times during scroll ticks!
        expect(sortCalls).toBe(0);

        // Trigger membership change below anchor: must NOT call nodeIds.slice(0, targetIndex)
        sliceSpy.mockClear();
        const nextNodeIds = [...nodeIds, 'session:home-1:s-500'];
        await hook.rerender({ nodeIds: nextNodeIds });
        const sliceCalls = sliceSpy.mock.calls.length;
        sliceSpy.mockRestore();
        // Before: previous.nodeIds.slice(0, targetIndex) allocated a copy on every membership update!
        expect(sliceCalls).toBe(0);

        await hook.unmount();
    });

    it('W8 (surface.native): tracks pending native terminal writes in O(1) via Set instead of O(W) Array.indexOf/splice', async () => {
        const listeners = new Map<string, (payload: unknown) => void>();
        const pendingResolvers: Array<(value: unknown) => void> = [];
        const mockModule = {
            createSurface: vi.fn(() => ({ available: true })),
            disposeSurface: vi.fn(),
            writeBytes: vi.fn(() => new Promise((resolve) => { pendingResolvers.push(resolve); })),
            clearSurface: vi.fn(),
            focusSurface: vi.fn(),
            copySelection: vi.fn(),
            addListener: vi.fn((eventName: string, handler: (payload: unknown) => void) => {
                listeners.set(eventName, handler);
                return { remove: () => listeners.delete(eventName) };
            }),
        };
        const MockView = (props: Record<string, unknown>) => React.createElement('View', props);
        vi.doMock('@happier-dev/terminal-native', () => ({
            TERMINAL_NATIVE_EVENT_NAMES: ['surfaceReady', 'input', 'resize', 'rendererCrash'],
            getOptionalHappierTerminalNativeModule: () => mockModule,
            getOptionalHappierTerminalNativeViewManager: () => MockView,
            normalizeTerminalNativeAvailability: () => ({ available: true }),
            normalizeTerminalNativeEvent: (_name: string, payload: unknown) => payload,
            normalizeTerminalNativeWriteResult: (_val: unknown, acked: number) => ({ accepted: true, byteOffset: acked }),
        }));

        const { NativeTerminalSurface } = await import('@/components/terminal/native/surface.native');
        const completed: number[] = [];
        const ref = React.createRef<import('@/components/terminal/embedded/embeddedTerminalRendererHandle').EmbeddedTerminalRendererHandle>();
        const { renderScreen } = await import('@/dev/testkit');
        const screen = await renderScreen(
            React.createElement(NativeTerminalSurface, {
                ref,
                surfaceId: 'surf-1',
                fontSize: 13,
                lineHeightPx: 18,
                onInput: () => {},
                onResize: () => {},
                onReady: () => {},
                onWriteComplete: (ev) => completed.push(ev.seq),
            }),
        );

        const bytes = new Uint8Array([65, 66, 67]);
        const burst = 120;
        for (let i = 0; i < burst; i++) {
            ref.current!.writeBytes!({
                terminalId: 't-1',
                seq: i + 1,
                byteOffset: i * 3,
                bytes,
                writeGeneration: 1,
            });
        }

        const indexOfSpy = vi.spyOn(Array.prototype, 'indexOf');
        const spliceSpy = vi.spyOn(Array.prototype, 'splice');
        await act(async () => {
            for (const resolve of pendingResolvers) resolve({ accepted: true });
            await Promise.resolve();
            await Promise.resolve();
        });
        const indexOfCalls = indexOfSpy.mock.calls.length;
        const spliceCalls = spliceSpy.mock.calls.length;
        indexOfSpy.mockRestore();
        spliceSpy.mockRestore();
        expect(completed).toHaveLength(burst);
        // Before: 120 Array.indexOf + 120 Array.splice calls (O(W^2) over burst drain)!
        // After: 0 Array.indexOf / Array.splice calls (O(1) Set.delete)!
        expect(indexOfCalls).toBe(0);
        expect(spliceCalls).toBe(0);

        await screen.unmount();
        vi.doUnmock('@happier-dev/terminal-native');
    });
});
