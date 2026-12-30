import * as React from 'react';
import renderer, { act } from 'react-test-renderer';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import type { SessionTerminalActionId } from '@happier-dev/protocol/actions/sessionTerminalActionFamily';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionScreenTestIdsProvider } from '../../shell/sessionScreenTestIds';
import { createMachineFixture, createSessionFixture, renderScreen } from '@/dev/testkit';
import { installSessionDetailsPanelCommonModuleMocks } from '../sessionDetailsPanelTestHelpers';
import { appPaneReduce, createAppPaneState } from '@/components/appShell/panes/model/appPaneReducer';
import { registerSessionTerminalWorkspaceOwner } from '@/components/sessions/terminal/sessionTerminalWorkspaceRuntime';
import { publishTerminalSurfaceSummary, forgetTerminalSurfaceSummary } from '@/components/sessions/terminal/terminalSurfaceSummary';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let bottomActiveTabIdMock: string | null = 'terminal';
let terminalWorkspaceMock: unknown = undefined;

installSessionDetailsPanelCommonModuleMocks();

const terminalPaneSpy = vi.fn();
vi.mock('@/components/sessions/terminal/SessionEmbeddedTerminalPane', () => ({
    SessionEmbeddedTerminalPane: (props: any) => {
        terminalPaneSpy(props);
        return React.createElement('SessionEmbeddedTerminalPane');
    },
}));

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: any) => React.createElement('DropdownMenu', props),
}));

// The daemon's terminal list is reached over machine RPC.
const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>(),
    machineRpcWithServerScope: machineRpc,
}));
// Account admission is not this pane's: the front door hands the verb to its real owner.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', () => ({
    createFrontDoorActionExecute: () => async (actionId: SessionTerminalActionId, input: unknown, context: ActionExecutorContext) => {
        const { invokeSessionTerminalAction } = await import('@/components/sessions/terminal/sessionTerminalActions');
        const result = await invokeSessionTerminalAction({ actionId, input, context });
        return result.ok ? { ok: true, result } : result;
    },
}));
let machineTargetMock: { machineId: string; basePath: string } | null = null;
vi.mock('@/components/sessions/model/useSessionMachineTarget', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/components/sessions/model/useSessionMachineTarget')>(),
    useSessionMachineTarget: () => machineTargetMock,
}));

const closeBottomSpy = vi.fn();
const openRightSpy = vi.fn();
function scopeState() {
    return {
        right: { isOpen: false, activeTabId: null, tabState: {} },
        details: { isOpen: false, tabs: [], activeTabKey: null, tabState: {} },
        bottom: { isOpen: true, activeTabId: bottomActiveTabIdMock,
            selectedDestination: bottomActiveTabIdMock ? { kind: 'builtin', id: bottomActiveTabIdMock } : null,
            tabState: { terminal: terminalWorkspaceMock } },
    };
}
vi.mock('@/components/appShell/panes/hooks/useAppPaneScope', () => ({
    useAppPaneScope: (scopeId: string, selector?: (scope: ReturnType<typeof scopeState>) => unknown) => ({
        scopeId,
        scopeState: selector ? selector(scopeState()) : scopeState(),
        closeBottom: closeBottomSpy,
        openRight: openRightSpy,
        openDetailsTab: vi.fn(),
        openBottom: vi.fn(),
        setBottomTab: vi.fn(),
    }),
}));
vi.mock('@/components/appShell/panes/AppPaneProvider', () => ({
    useAppPaneContext: (select = (value: unknown) => value) => select({ state: { scopes: { 'session:s1': scopeState(), 'session:address:home-1:s1': scopeState() } }, dispatch: vi.fn() }),
    useOptionalAppPaneContext: (select = (value: unknown) => value) => select({ state: { scopes: { 'session:s1': scopeState(), 'session:address:home-1:s1': scopeState() } }, dispatch: vi.fn() }),
}));

import { UniversalSearchRuntimeProvider } from '@/components/appShell/search/UniversalSearchRuntimeContext';

const shell = (id: string, title?: string) => ({ id, target: { kind: 'workspace_shell' }, ...(title ? { title } : {}) });

describe('SessionBottomPanel', () => {
    beforeEach(() => {
        terminalPaneSpy.mockClear();
        closeBottomSpy.mockClear();
        openRightSpy.mockClear();
        bottomActiveTabIdMock = 'terminal';
        terminalWorkspaceMock = undefined;
        machineTargetMock = null;
        machineRpc.mockReset();
    });

    it('opens Jump for the detached terminal workspace', async () => {
        const { SessionBottomPanel } = await import('./SessionBottomPanel');
        const scopeId = 'session:address:home-1:s1:detached';
        const open = vi.fn();
        const screen = await renderScreen(<UniversalSearchRuntimeProvider value={{ open, buildCommands: () => [] }}>
            <SessionBottomPanel sessionId="s1" scopeId={scopeId} />
        </UniversalSearchRuntimeProvider>);
        try {
            const menu = screen.root.findAll(node => Array.isArray(node.props.items)
                && node.props.items.some((item: { id: string }) => item.id === 'jump'))[0];
            expect(menu).toBeDefined();
            await act(async () => menu.props.onSelect('jump'));
            expect(open).toHaveBeenCalledWith(undefined, undefined, { terminals: { scopeId } });
        } finally {
            await screen.unmount();
        }
    });

    it('offers a terminal the session’s Agent opened under its own name in +, and shows it as a tab', async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        const previous = storage.getState();
        const machine = createMachineFixture({ id: 'machine-1', active: true });
        storage.setState({ machineListByServerId: { ...previous.machineListByServerId, 'home-1': [machine] } });
        machineTargetMock = { machineId: machine.id, basePath: '/repo/happier' };
        const entry = { terminalId: 'pty-1', terminalKey: 'dev-server', cwd: '/repo/happier', sessionId: 's1', ended: false, exit: null };
        machineRpc.mockImplementation(async ({ method }: { method: string }) => {
            if (method !== RPC_METHODS.DAEMON_TERMINAL_LIST) throw new Error(`unexpected ${method}`);
            return { ok: true, terminals: [entry, { ...entry, terminalId: 'pty-2', terminalKey: 'other', sessionId: 's2' }] };
        });
        const scopeId = 'session:address:home-1:s1';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId });
        const retire = registerSessionTerminalWorkspaceOwner({ getState: () => state, dispatch: (action) => { state = appPaneReduce(state, action); } });
        const { SessionBottomPanel } = await import('./SessionBottomPanel');
        const screen = await renderScreen(<SessionBottomPanel sessionId="s1" scopeId={scopeId} />);
        try {
            const newMenu = () => screen.tree.findAll((node) => (node.type as unknown) === 'DropdownMenu' && node.props.maxWidthCap === 320)[0]!;
            const listReads = () => machineRpc.mock.calls.filter(([call]) => call.method === RPC_METHODS.DAEMON_TERMINAL_LIST).length;
            expect(listReads()).toBe(0);
            await act(async () => { newMenu().props.onOpenChange(true); });
            await vi.waitFor(() => expect(newMenu().props.items.map((item: { id: string }) => item.id)).toContain('running:pty-1'));
            expect(listReads()).toBe(1);
            const rows = newMenu().props.items as readonly { id: string; title: string; category: string }[];
            expect(rows.find((item) => item.id === 'running:pty-1')).toMatchObject({ title: 'dev-server', category: rows[0]!.category });
            expect(rows.some((item) => item.id === 'shell')).toBe(true);
            expect(rows.some((item) => item.id === 'running:pty-2')).toBe(false);

            await act(async () => { newMenu().props.onSelect('running:pty-1'); });
            await vi.waitFor(() => expect(state.scopes[scopeId]?.bottom.tabState.terminal).toMatchObject({ tabs: [{ id: 'embedded' }, { terminals: [{
                title: 'dev-server',
                target: { kind: 'terminal_view', machineId: 'machine-1', terminalId: 'pty-1', terminalKey: 'dev-server', sessionId: 's1', interactive: true },
            }] }] }));
        } finally {
            await screen.unmount();
            retire();
            storage.setState(previous);
        }
    });

    it.each([
        { place: 'a Project', inProject: true, title: 'terminalWorkspace.newMenu.allScripts', tabId: 'scripts' },
        { place: 'another folder', inProject: false, title: 'localServices.inventory.title', tabId: 'services' },
    ])('names in + the page it opens after the scripts, in $place', async ({ inProject, title, tabId }) => {
        const { storage } = await import('@/sync/domains/state/storage');
        const { t } = await import('@/text');
        const previous = storage.getState();
        const scope = { serverId: 'home-1', accountId: 'account' };
        machineTargetMock = { machineId: 'machine-1', basePath: '/repo/happier' };
        machineRpc.mockResolvedValue({ ok: true, terminals: [] });
        const session = createSessionFixture({ id: 's1', serverId: 'home-1', metadata: { machineId: 'machine-1', path: '/repo/happier', host: 'machine-1' } });
        storage.setState({ profileScope: scope, sessions: { s1: session }, projectAccountRows: { scope, status: 'ready', coverage: 'complete', relationships: [], organizations: [], revisionsByPhysicalKey: {},
            workspaceRefs: inProject ? [{ id: 'accepted', serverId: 'home-1', machineId: 'machine-1', rootPath: '/repo/happier', createdAtMs: 1 }] : [] } });
        try {
            const { SessionBottomPanel } = await import('./SessionBottomPanel');
            const screen = await renderScreen(<SessionBottomPanel sessionId="s1" scopeId="session:address:home-1:s1" />);
            const newMenu = () => screen.tree.findAll((node) => (node.type as unknown) === 'DropdownMenu' && node.props.maxWidthCap === 320)[0]!;
            await act(async () => { newMenu().props.onOpenChange(true); });
            const page = (newMenu().props.items as readonly { id: string; testID: string; title: string }[]).find((item) => item.testID === 'terminal-new-menu-all-scripts')!;
            expect(page.title).toBe(t(title as Parameters<typeof t>[0]));
            await act(async () => { newMenu().props.onSelect(page.id); });
            expect(openRightSpy).toHaveBeenCalledWith({ tabId });
        } finally { storage.setState(previous); }
    });

    it('draws one strip tab per terminal tab and mounts only the visible tab, without the frame’s own chrome (lab B1)', async () => {
        terminalWorkspaceMock = {
            v: 1,
            tabs: [
                { id: 'embedded', terminals: [shell('embedded')], focusedTerminalId: 'embedded', root: { kind: 'leaf', terminalId: 'embedded' } },
                { id: 'vite', terminals: [shell('vite', 'vite')], focusedTerminalId: 'vite', root: { kind: 'leaf', terminalId: 'vite' } },
            ],
            activeTabId: 'vite',
            showList: false,
        };
        const { SessionBottomPanel } = await import('./SessionBottomPanel');
        const screen = await renderScreen(<SessionBottomPanel sessionId="s1" scopeId="session:s1" />);

        expect(screen.findByTestId('session-bottompanel-terminals-strip-tab-embedded')).toBeTruthy();
        expect(screen.findByTestId('session-bottompanel-terminals-strip-tab-vite')).toBeTruthy();
        expect(new Set(terminalPaneSpy.mock.calls.map((call) => call[0]?.terminal?.id))).toEqual(new Set(['vite']));
        const leaf = terminalPaneSpy.mock.calls[0]?.[0];
        expect(leaf?.chrome).toBe('none');
        expect(leaf?.currentDockLocation).toBe('bottom');
        expect(leaf?.title).toBe('vite');

        leaf?.onRequestClose();
        expect(closeBottomSpy).toHaveBeenCalledTimes(1);
    });

    it('shows both halves of a split tab side by side (lab B2)', async () => {
        terminalWorkspaceMock = {
            v: 1,
            tabs: [{
                id: 'group',
                terminals: [shell('zsh'), shell('vite', 'vite')],
                focusedTerminalId: 'zsh',
                root: { kind: 'split', id: 'split-1', ratio: 0.5, first: { kind: 'leaf', terminalId: 'zsh' }, second: { kind: 'leaf', terminalId: 'vite' } },
            }],
            activeTabId: 'group',
            showList: false,
        };
        const { SessionBottomPanel } = await import('./SessionBottomPanel');
        await renderScreen(<SessionBottomPanel sessionId="s1" scopeId="session:s1" />);

        const mounted = new Set(terminalPaneSpy.mock.calls.map((call) => call[0]?.terminal?.id));
        expect(mounted).toEqual(new Set(['zsh', 'vite']));
        const focused = terminalPaneSpy.mock.calls.filter((call) => call[0]?.focused).map((call) => call[0]?.terminal?.id);
        expect(new Set(focused)).toEqual(new Set(['zsh']));
    });

    it('shows the list view beside the terminal only when the pane is wide enough (lab B3)', async () => {
        terminalWorkspaceMock = {
            v: 1,
            tabs: [{ id: 'embedded', terminals: [shell('embedded')], focusedTerminalId: 'embedded', root: { kind: 'leaf', terminalId: 'embedded' } }],
            activeTabId: 'embedded',
            showList: true,
        };
        const { SessionBottomPanel } = await import('./SessionBottomPanel');
        const screen = await renderScreen(<SessionBottomPanel sessionId="s1" scopeId="session:s1" />);
        const root = screen.findByTestId('session-bottompanel-terminals-root');

        await act(async () => { root?.props.onLayout({ nativeEvent: { layout: { width: 420, height: 300 } } }); });
        expect(screen.findByTestId('session-bottompanel-terminals-list-root')).toBeFalsy();
        expect(screen.findByTestId('session-bottompanel-terminals-strip-tab-embedded')).toBeTruthy();

        await act(async () => { root?.props.onLayout({ nativeEvent: { layout: { width: 1200, height: 300 } } }); });
        expect(screen.findByTestId('session-bottompanel-terminals-list-root')).toBeTruthy();
        expect(screen.findByTestId('session-bottompanel-terminals-strip-tab-embedded')).toBeFalsy();
    });

    it('keeps the running address in the list-view strip while a different shell is focused', async () => {
        terminalWorkspaceMock = {
            v: 1,
            tabs: ['embedded', 'vite'].map((id) => ({ id, terminals: [shell(id)], focusedTerminalId: id, root: { kind: 'leaf', terminalId: id } })),
            activeTabId: 'embedded', showList: true,
        };
        const key = 'session:s1:terminal:vite';
        publishTerminalSurfaceSummary(key, { title: null, bell: null, status: 'connected', error: null, failure: null, url: 'http://localhost:5173/' });
        try {
            const { SessionBottomPanel } = await import('./SessionBottomPanel');
            const screen = await renderScreen(<SessionBottomPanel sessionId="s1" scopeId="session:s1" />);
            await act(async () => { screen.findByTestId('session-bottompanel-terminals-root')?.props.onLayout({ nativeEvent: { layout: { width: 1200, height: 300 } } }); });
            expect(screen.findByTestId('session-bottompanel-terminals-strip-live-pill')).toBeTruthy();
        } finally { await act(async () => { forgetTerminalSurfaceSummary(key); }); }
    });

    it('does not render terminal when a different bottom tab is active', async () => {
        bottomActiveTabIdMock = 'files';
        const { SessionBottomPanel } = await import('./SessionBottomPanel');

        await renderScreen(<SessionBottomPanel sessionId="s1" scopeId="session:s1" />);

        expect(terminalPaneSpy).not.toHaveBeenCalled();
    });

    it('suppresses bottom-panel testIDs when the session screen is hidden', async () => {
        const { SessionBottomPanel } = await import('./SessionBottomPanel');

        let tree: renderer.ReactTestRenderer | null = null;
        tree = (await renderScreen(<SessionScreenTestIdsProvider enabled={false}>
                    <SessionBottomPanel sessionId="s1" scopeId="session:s1" />
                </SessionScreenTestIdsProvider>)).tree;

        expect(tree!.findAllByTestId('session-bottom-panel-root')).toHaveLength(0);
        expect(tree!.findAllByTestId('session-bottompanel-surface-terminal')).toHaveLength(0);
        expect(terminalPaneSpy.mock.calls[0]?.[0]?.testIdPrefix).toBeNull();
    });
});
