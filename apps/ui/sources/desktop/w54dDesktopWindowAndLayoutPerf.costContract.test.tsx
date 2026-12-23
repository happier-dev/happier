import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { workspaceLayoutsState } from '@/sync/domains/state/filePaneUiState';
import {
    createWorkspaceState,
    reduceWorkspaceState,
    type WorkspaceState,
    type WorkspaceTab,
} from '@/components/appShell/workspace/workspaceState';
import {
    serializeWorkspaceLayout,
    workspaceLayoutScopeKey,
} from '@/components/appShell/workspace/workspacePersistence';

const makeTab = (id: string): WorkspaceTab => ({
    id,
    target: { kind: 'session', params: { id, serverId: 'home-a' } },
    pinned: true,
    preview: false,
});

function buildLayout(tabCount: number, prefix: string): WorkspaceState {
    let state = createWorkspaceState(makeTab(`${prefix}-0`));
    for (let i = 1; i < tabCount; i += 1) {
        state = reduceWorkspaceState(state, {
            type: 'openTab',
            groupId: 'group:1',
            tab: makeTab(`${prefix}-${i}`),
            fallbackTitle: `Session ${prefix}-${i}`,
        });
    }
    return state;
}

describe('W54-D Tauri Desktop Window Rerender & Layout Persistence Cost Contracts', () => {
    const createdLayoutKeys: string[] = [];
    const createdNoiseKeys: string[] = [];

    afterEach(() => {
        standardCleanup();
        vi.restoreAllMocks();
        for (const key of createdLayoutKeys.splice(0)) {
            workspaceLayoutsState.remove(key);
        }
        const storage = getPersistenceStorage();
        for (const key of createdNoiseKeys.splice(0)) {
            storage.delete(key);
        }
        vi.doUnmock('@/utils/platform/desktopHost');
        vi.doUnmock('@/desktop/window/AppWindowRecordContext');
        vi.doUnmock('@/desktop/window/appWindowRuntime');
        vi.doUnmock('@/desktop/window/DesktopWindowBotRail');
        vi.doUnmock('@/sync/ops/actions/desktopAppWindowActionDispatch');
        vi.doUnmock('@/sync/ops/sessionDrafts/sessionDraftWindowTransfer');
        vi.doUnmock('@/sync/ops/sessionDrafts/sessionDraftRepository');
        vi.doUnmock('@/utils/navigation/runGuardedNavigation');
        vi.doUnmock('@/components/navigation/shell/desktopChrome/DesktopShellWindowControlsHost');
        vi.doUnmock('@/components/navigation/shell/desktopChrome/useResolvedDesktopWindowControls');
        vi.doUnmock('@/components/navigation/desktopWindowChrome/DesktopWindowDragRegion');
        vi.doUnmock('@/components/appShell/workspace/WorkspaceShell');
        vi.doUnmock('@/components/appShell/workspace/WorkspaceWindowTitle');
        vi.doUnmock('@/components/appShell/panes/PaneTabDestinationHost');
        vi.doUnmock('@/components/ui/panels/PaneLoadingFallback');
        vi.doUnmock('@/components/ui/surfaces/SurfaceStateCard');
        vi.doUnmock('@/components/ui/buttons/IconButton');
        vi.doUnmock('@/sync/store/settingsReadHooks');
        vi.resetModules();
    });

    it('eliminates O(L * K_storage) full-store getAllKeys scans on unchanged workspaceLayoutsState.readStrict while reloading immediately after a head revision write', () => {
        const storage = getPersistenceStorage();
        for (let i = 0; i < 150; i += 1) {
            const k = `w54d-unrelated-key-${i}`;
            storage.set(k, '1');
            createdNoiseKeys.push(k);
        }

        const key = workspaceLayoutScopeKey({
            serverId: 'home-a',
            accountId: 'alice',
            windowId: 'w54d-secondary-layout',
        });
        createdLayoutKeys.push(key);
        const initial = buildLayout(20, 'tab');
        workspaceLayoutsState.set(key, serializeWorkspaceLayout(initial));

        // First readStrict after write loads the real persisted layout once.
        const firstRead = workspaceLayoutsState.readStrict(key, (value) => value);
        expect(firstRead).toBeDefined();

        const getAllKeysSpy = vi.spyOn(storage, 'getAllKeys');
        const jsonParseSpy = vi.spyOn(JSON, 'parse');

        // 15 repeated unchanged readStrict calls must execute 0 getAllKeys() scans and return stable object identity.
        const reads: unknown[] = [];
        for (let i = 0; i < 15; i += 1) {
            reads.push(workspaceLayoutsState.readStrict(key, (value) => value));
        }
        expect(getAllKeysSpy).toHaveBeenCalledTimes(0);
        expect(jsonParseSpy).toHaveBeenCalledTimes(0);
        for (const nextRead of reads) {
            expect(nextRead).toBe(firstRead);
        }

        // Real-change control: writing a new head revision invalidates the stored snapshot and reloads fresh data.
        const updated = reduceWorkspaceState(initial, {
            type: 'activateTab',
            groupId: 'group:1',
            tabId: 'tab-7',
        });
        workspaceLayoutsState.set(key, serializeWorkspaceLayout(updated));
        const afterWrite = workspaceLayoutsState.readStrict(key, (value) => value) as {
            groups?: Record<string, { activeTabId?: string }>;
        };
        expect(afterWrite).not.toBe(firstRead);
        expect(afterWrite?.groups?.['group:1']?.activeTabId).toBe('tab-7');
    });

    it('isolates DesktopDestinationWindow NativeAppWindowLifecycle and DesktopWindowBotRail from workspace tab/split/history state churn', async () => {
        vi.resetModules();

        let capturedReturnHandler: ((intent: 'return' | 'close') => Promise<boolean>) | null = null;
        let botRailRenders = 0;
        let fullChildRenders = 0;

        const record = Object.freeze({
            windowId: 'win-dest-1',
            homeId: 'home-a',
            accountId: 'alice',
            layoutId: 'layout-dest-1',
            chrome: 'destination' as const,
            selectedAddress: { kind: 'session' as const, sessionId: 'sess-1' },
        });

        vi.doMock('@/utils/platform/desktopHost', async importOriginal => ({
            ...await importOriginal<typeof import('@/utils/platform/desktopHost')>(),
            isDesktopHost: () => true,
        }));
        vi.doMock('@/desktop/window/AppWindowRecordContext', () => ({
            useDesktopAppWindowRecord: () => record,
        }));
        const EMPTY_PLACED: readonly never[] = Object.freeze([]);
        const EMPTY_TRANSFERS: readonly never[] = Object.freeze([]);
        vi.doMock('@/desktop/window/appWindowRuntime', () => ({
            failDesktopAppWindow: vi.fn(async () => {}),
            readyDesktopAppWindow: vi.fn(async () => {}),
            getDesktopAppWindowPlacedTabs: () => EMPTY_PLACED,
            getDesktopAppWindowTransfers: () => EMPTY_TRANSFERS,
            subscribeDesktopAppWindows: () => () => {},
            subscribeDesktopAppWindowTransfers: () => () => {},
        }));
        vi.doMock('@/desktop/window/DesktopWindowBotRail', () => ({
            DesktopWindowBotRail: React.memo(function MockBotRail() {
                botRailRenders += 1;
                return null;
            }),
            openSessionInHappier: vi.fn(),
        }));
        vi.doMock('@/sync/ops/actions/desktopAppWindowActionDispatch', () => ({
            registerDesktopAppWindowActionResponder: vi.fn(async () => () => {}),
            registerDesktopAppWindowReturnHandler: vi.fn((onReturn: (intent: 'return' | 'close') => Promise<boolean>) => {
                capturedReturnHandler = onReturn;
                return () => {};
            }),
        }));
        vi.doMock('@/sync/ops/sessionDrafts/sessionDraftWindowTransfer', () => ({
            prepareSessionDraftWindowTransfer: vi.fn(async () => {}),
            resumeSessionDraftWindowPresentation: vi.fn(async () => () => {}),
        }));
        vi.doMock('@/sync/ops/sessionDrafts/sessionDraftRepository', () => ({
            flushSessionDraftLocally: vi.fn(async () => {}),
        }));
        vi.doMock('@/utils/navigation/runGuardedNavigation', () => ({
            prepareMountedTabPresentationTransfer: vi.fn(async () => true),
            prepareMountedWindowPresentationTransfer: vi.fn(async () => true),
        }));
        vi.doMock('@/components/navigation/shell/desktopChrome/DesktopShellWindowControlsHost', () => ({
            DesktopShellWindowControlsHost: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
        }));
        vi.doMock('@/components/navigation/shell/desktopChrome/useResolvedDesktopWindowControls', () => ({
            useResolvedDesktopWindowControls: () => null,
        }));
        vi.doMock('@/components/navigation/desktopWindowChrome/DesktopWindowDragRegion', () => ({
            useDesktopWindowDragMouseProps: () => ({}),
        }));
        vi.doMock('@/components/appShell/workspace/WorkspaceShell', () => ({
            WorkspaceShell: React.memo(function MockWorkspaceShell() {
                fullChildRenders += 1;
                return null;
            }),
        }));
        vi.doMock('@/components/appShell/workspace/WorkspaceWindowTitle', () => ({
            useWorkspaceFocusedDestinationTitle: () => 'Session 1',
        }));
        vi.doMock('@/components/appShell/panes/PaneTabDestinationHost', () => ({
            PaneTabDestination: () => null,
        }));
        vi.doMock('@/components/ui/panels/PaneLoadingFallback', () => ({
            PaneLoadingFallback: () => null,
        }));
        vi.doMock('@/components/ui/surfaces/SurfaceStateCard', () => ({
            SurfaceStateCard: () => null,
        }));
        vi.doMock('@/components/ui/buttons/IconButton', () => ({
            IconButton: () => null,
        }));
        vi.doMock('@/sync/store/settingsReadHooks', () => ({
            useLocalSetting: () => true,
        }));

        const { WorkspaceNavigationProvider } = await import('@/components/appShell/workspace/WorkspaceNavigationContext');
        const { DesktopDestinationWindow } = await import('@/desktop/window/DesktopDestinationWindow');

        const stableCatalog = Object.freeze([]);
        const noop = () => {};
        const openHref = () => false;
        const navForTab = () => ({ push: noop, replace: noop, back: noop, forward: noop, canGoBack: false, canGoForward: false }) as never;

        let workspaceState = buildLayout(5, 'dest');
        const makeValue = (state: WorkspaceState) => ({
            active: true,
            state,
            catalog: stableCatalog,
            canGoBack: false,
            canGoForward: false,
            openHref,
            activateTab: noop,
            closeTab: noop,
            closeTabs: noop,
            dispatch: noop,
            navigationForTab: navForTab,
            registerBackStep: () => noop,
            back: noop,
            forward: noop,
        });

        let setWorkspaceState!: (next: WorkspaceState) => void;
        function DestinationHarness() {
            const [state, updateState] = React.useState<WorkspaceState>(workspaceState);
            setWorkspaceState = updateState;
            const value = React.useMemo(() => makeValue(state), [state]);
            return (
                <WorkspaceNavigationProvider value={value}>
                    <DesktopDestinationWindow />
                </WorkspaceNavigationProvider>
            );
        }

        await renderScreen(<DestinationHarness />);

        // Flush async mount preparation.
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(capturedReturnHandler).not.toBeNull();
        const shellRendersAfterMount = fullChildRenders;
        const botRailRendersAfterMount = botRailRenders;

        // Publish 15 tab switches / workspace state mutations while active + catalog remain stable.
        for (let i = 0; i < 15; i += 1) {
            workspaceState = reduceWorkspaceState(workspaceState, {
                type: 'activateTab',
                groupId: 'group:1',
                tabId: `dest-${i % 5}`,
            });
            await act(async () => {
                setWorkspaceState(workspaceState);
            });
        }

        // NativeAppWindowLifecycle must NOT re-render the destination shell or BotRail on tab switches.
        expect(fullChildRenders - shellRendersAfterMount).toBe(0);
        expect(botRailRenders - botRailRendersAfterMount).toBe(0);
    });
});
