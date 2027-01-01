import { describe, expect, it, vi } from 'vitest';
import { appPaneReduce, createAppPaneState } from '@/components/appShell/panes/model/appPaneReducer';
import { PANE_SIZING_DEFAULTS } from '@/components/appShell/panes/layout/paneSizing';
import { invokeSessionTerminalAction } from './sessionTerminalActions';
import { registerSessionTerminalWorkspaceOwner, registerSessionTerminalSplitMeasurements } from './sessionTerminalWorkspaceRuntime';
import { createEmptyTerminalSurfaceState, readTerminalSurfaceState, replaceTerminalSurfaceState } from './terminalSurfaceStateCache';
import { resolveSessionTerminalIdentity } from './sessionTerminalMode';
import { EMPTY_TERMINAL_WORKSPACE } from './sessionTerminalWorkspace';
import { machineTerminalEnsure, machineTerminalRestart } from '@/sync/ops/machineTerminal';
import { buildDetailsWorkspaceStateView } from '@/components/appShell/panes/details/workspace/detailsWorkspaceSelectors';
import { createSessionTerminalLeafHandles } from './strip/sessionTerminalLeafHandles';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { readCurrentProjectAccountRows } from '@/sync/store/domains/projectAccountRows';
import { storage } from '@/sync/domains/state/storage';
import { buildProjectPaneScopeId } from '@/components/projects/detail/projectPaneScope';
import { buildProjectTerminalKey } from '@/components/projects/detail/projectTerminalScope';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit';
import { createServedTerminalActionRelay, servedMachineActionRelayInstallationPublicKey } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';

// Machine transport is outside the deterministic pane/Action ownership boundary.
const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: machineRpc }));

describe('mounted terminal Actions', () => {
    it('closes only the shell of its own computer and cwd even when another process copies its terminal key', async () => {
        const scopeId = 'session:address:home-identity:session-a';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId });
        state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'open', terminal: {
            id: 'owned', target: { kind: 'machine_shell', machineId: 'machine', cwd: '/repo' },
        } } });
        const retire = registerSessionTerminalWorkspaceOwner({ getState: () => state, dispatch: action => { state = appPaneReduce(state, action); } });
        const terminalKey = `${scopeId}:terminal:owned`;
        const processes = [
            { terminalId: 'other-session', terminalKey, sessionId: 'session-b', cwd: '/repo', ended: false, exit: null },
            { terminalId: 'other-root', terminalKey, cwd: '/other', ended: false, exit: null },
            // A plain shell on a chosen computer belongs to that computer, which lists it without a Session.
            { terminalId: 'owned-process', terminalKey, cwd: '/repo', ended: false, exit: null },
        ];
        const running = new Set(processes.map(process => process.terminalId));
        machineRpc.mockImplementation(async ({ method, payload }: { method: string; payload: { terminalId?: string } }) => {
            if (method === 'daemon.terminal.list') return { ok: true, terminals: processes.filter(process => running.has(process.terminalId)) };
            if (payload.terminalId) running.delete(payload.terminalId);
            return { ok: true };
        });
        try {
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.close', input: { scopeId, terminalId: 'owned' } })).toEqual({ ok: true });
            expect([...running]).toEqual(['other-session', 'other-root']);
        } finally { retire(); machineRpc.mockReset(); }
    });
    it('removes each stopped shell from Close others while retaining a shell that refused to close', async () => {
        const scopeId = 'session:address:home-close-others:session-close-others';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId });
        state = appPaneReduce(state, { type: 'setBottomTabState', scopeId, tabId: 'terminal', nextState: EMPTY_TERMINAL_WORKSPACE });
        const ids = ['keep', 'stopped', 'busy'];
        for (const id of ids) {
            state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'open', terminal: {
                id, target: { kind: 'machine_shell', machineId: 'machine', cwd: '/repo' },
            } } });
        }
        const stop = registerSessionTerminalWorkspaceOwner({ getState: () => state, dispatch: action => { state = appPaneReduce(state, action); } });
        const running = new Set(ids);
        machineRpc.mockImplementation(async ({ method, payload }: { method: string; payload: { terminalId: string } }) => {
            if (method === 'daemon.terminal.list') return { ok: true, terminals: [...running].map(terminalId => ({
                terminalId, terminalKey: `${scopeId}:terminal:${terminalId}`, cwd: '/repo', ended: false, exit: null,
            })) };
            if (payload.terminalId === 'busy') return { ok: false, errorCode: 'terminal_busy', error: 'terminal_busy' };
            running.delete(payload.terminalId);
            return { ok: true };
        });
        try {
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.close_others', input: { scopeId, tabId: 'keep' } }))
                .toMatchObject({ ok: false, errorCode: 'terminal_busy' });
            expect([...running]).toEqual(['keep', 'busy']);
            const result = await invokeSessionTerminalAction({ actionId: 'session.terminals.list', input: { scopeId } });
            if (!result.ok || !('workspace' in result) || !result.workspace) throw new Error('Workspace unavailable');
            expect(result.workspace.tabs.map(tab => tab.id)).toEqual(['keep', 'busy']);
        } finally { stop(); machineRpc.mockReset(); }
    });

    it('stops the script of the closed tab, and nothing a Session runs under the same key', async () => {
        const scopeId = 'session:address:home-identity:session-script';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId });
        state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'open', terminal: {
            id: 'dev', target: { kind: 'machine_shell', machineId: 'machine', cwd: '/repo', launch: { kind: 'package_script', runTargetId: 'dev' } },
        } } });
        const retire = registerSessionTerminalWorkspaceOwner({ getState: () => state, dispatch: action => { state = appPaneReduce(state, action); } });
        const terminalKey = `${scopeId}:terminal:dev`;
        const running = [
            { terminalId: 'agent-shell', terminalKey, sessionId: 'session-script', cwd: '/repo', ended: false, exit: null },
            // The Project owns a script's process, so the computer names no Session for it.
            { terminalId: 'script', terminalKey, cwd: '/repo', ended: false, exit: null },
        ];
        machineRpc.mockImplementation(async ({ method, payload }: { method: string; payload: { terminalId?: string } }) => {
            if (method === 'daemon.terminal.list') return { ok: true, terminals: [...running] };
            const index = running.findIndex(process => process.terminalId === payload.terminalId);
            if (index >= 0) running.splice(index, 1);
            return { ok: true };
        });
        try {
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.close', input: { scopeId, terminalId: 'dev' } })).toEqual({ ok: true });
            expect(running.map(process => process.terminalId)).toEqual(['agent-shell']);
        } finally { retire(); machineRpc.mockReset(); }
    });
    it('opens and closes requester-owned Project members at their exact accepted roots without a Session', async () => {
        const serverId = 'srv_project_terminal';
        const first = { id: 'accepted', serverId, machineId: 'machine', rootPath: '/accepted', projectKey: 'project', createdAtMs: 1 };
        const second = { ...first, id: 'worktree', rootPath: '/worktree' };
        const worker = { ...first, id: 'worker', machineId: 'worker-machine', rootPath: '/worker' };
        const serverUrl = 'https://project-actions.test';
        const machine = createPlainMachineRowFixture({ id: 'machine', accountId: 'bob', machine: createMachineFixture({ id: 'machine',
            activeAt: Date.now(), installationMlDsa65PublicKey: await servedMachineActionRelayInstallationPublicKey() }) });
        const relay = await createServedTerminalActionRelay({ machineIds: ['machine'], machineRpc: request => machineRpc(request),
            homes: [{ serverId, serverUrl, serverIdentityId: serverId, accountId: 'bob' }] });
        const home = await serveActionHomes({ homes: [{ key: 'project', serverUrl, accountId: 'bob', currentAccount: true,
            serverIdentityId: serverId,
            settings: { actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'machines.terminal.close': ['ui'] } } } }],
            route: async request => {
                if (request.path === '/v1/machines') return Response.json([machine]);
                // A Machine terminal Action reads the one Machine it names, and the Home relays it.
                if (request.path === '/v1/machines/machine') return Response.json({ machine });
                if (request.path === '/v1/account/project-rows/list')
                    return Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs: [first, second, worker] }));
                return await relay.handle(request) ?? undefined;
            } });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const scopeId = buildProjectPaneScopeId(first.id, serverId, 'destination');
        const workspace = { serverId, workspaceId: first.id, machineId: first.machineId, rootPath: first.rootPath };
        const nextWorkspace = { ...workspace, workspaceId: second.id, rootPath: second.rootPath };
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId });
        const retire = registerSessionTerminalWorkspaceOwner({ getState: () => state, dispatch: action => { state = appPaneReduce(state, action); } });
        const retireMeasurement = registerSessionTerminalSplitMeasurements(scopeId, () => ({ availableWidthPx: 1000, minimumTerminalWidthPx: 320 }));
        try {
            // Home restoration starts Settings sync; wait for its real policy
            // projection before invoking the waived Close instead of opening a dialog.
            await expect.poll(() => storage.getState().settings.actionsSettingsV1?.approvalWaivedSurfaces?.['machines.terminal.close'])
                .toEqual(['ui']);
            await expect.poll(() => readCurrentProjectAccountRows(storage.getState()))
                .toMatchObject({ status: 'ready', workspaceRefs: [first, second, worker] });
            const unchanged = state;
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.list', input: { scopeId } }))
                .toMatchObject({ ok: true, workspace: { tabs: [], activeTabId: null } });
            expect(state).toBe(unchanged);
            const opened = await invokeSessionTerminalAction({ actionId: 'session.terminals.open', input: { scopeId, target: { kind: 'workspace_shell', workspace } } });
            if (!('terminalId' in opened) || !opened.terminalId) throw new Error('Project shell did not open');
            const split = await invokeSessionTerminalAction({ actionId: 'session.terminals.split', input: { scopeId, target: { kind: 'workspace_shell', workspace: nextWorkspace } } });
            expect(split).toMatchObject({ ok: true });
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.list', input: { scopeId } }))
                .toMatchObject({ workspace: { tabs: [{ terminals: [{ target: { workspace } }, { target: { workspace: nextWorkspace } }] }] } });
            const terminalKey = buildProjectTerminalKey({ serverId, accountId: 'bob' }, workspace, opened.terminalId);
            let running = true;
            machineRpc.mockImplementation(async (request: { method: string; payload: unknown }) => {
                if (request.method === 'daemon.terminal.list') return { ok: true, terminals: [{ terminalId: 'project-pty', terminalKey, cwd: workspace.rootPath, ended: false, exit: null }] };
                expect(request.payload).toEqual({ terminalId: 'project-pty' });
                running = false;
                return { ok: true };
            });
            const closed = await invokeSessionTerminalAction({ actionId: 'session.terminals.close', input: { scopeId, terminalId: opened.terminalId } });
            expect(closed, JSON.stringify({ closed, requests: home.requests, machineCalls: machineRpc.mock.calls })).toEqual({ ok: true });
            expect(running).toBe(false);
            const workerWorkspace = { serverId, workspaceId: worker.id, machineId: worker.machineId, rootPath: worker.rootPath };
            const borrowed = await invokeSessionTerminalAction({ actionId: 'session.terminals.open', input: { scopeId,
                target: { kind: 'terminal_view', workspace: workerWorkspace, machineId: worker.machineId,
                    terminalId: 'worker-pty', terminalKey: 'worker-output', cwd: '/worker/packages/check' } } });
            expect(borrowed).toMatchObject({ ok: true });
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.list', input: { scopeId } }))
                .toMatchObject({ workspace: { tabs: expect.arrayContaining([expect.objectContaining({ terminals: [expect.objectContaining({
                    target: { kind: 'terminal_view', workspace: workerWorkspace, machineId: worker.machineId,
                        terminalId: 'worker-pty', terminalKey: 'worker-output', cwd: '/worker/packages/check' },
                })] })]) } });
            const beforeRetirement = state;
            storage.getState().activateProfileScope({ serverId, accountId: 'cara' });
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.list', input: { scopeId } }))
                .toMatchObject({ ok: false, errorCode: 'terminal_scope_unavailable' });
            expect(state).toBe(beforeRetirement);
        } finally { retireMeasurement(); retire(); machineRpc.mockReset(); await home.dispose(); }
    });
    it('opens the exact retained member in pinned Details through the same Action owner', async () => {
        const scopeId = 'session:address:home-details:session-details';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'openBottom', scopeId, tabId: 'terminal' });
        const retire = registerSessionTerminalWorkspaceOwner({ getState: () => state, dispatch: (action) => { state = appPaneReduce(state, action); } });
        try {
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.open_in_details', input: { scopeId, terminalId: 'embedded' } })).toEqual({ ok: true });
            expect(buildDetailsWorkspaceStateView(state.scopes[scopeId].details).tabs).toMatchObject([{ key: 'terminal:embedded', isPinned: true }]);
            expect(state.scopes[scopeId].bottom.isOpen).toBe(false);
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.open_in_details', input: { scopeId, terminalId: 'missing' } })).toMatchObject({ ok: false, errorCode: 'terminal_not_found' });
        } finally { retire(); }
    });
    it('restarts only the exact mounted owned member and reports unavailable/read-only admission', async () => {
        const scopeId = 'session:address:home-restart:session-restart';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId });
        state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'open', terminal: { id: 'borrowed', target: { kind: 'terminal_view', machineId: 'm', terminalId: 'other', terminalKey: 'other-key', cwd: '/repo' } } } });
        const retire = registerSessionTerminalWorkspaceOwner({ getState: () => state, dispatch: (action) => { state = appPaneReduce(state, action); } });
        const handles = createSessionTerminalLeafHandles(scopeId);
        let attempts = 0;
        const unregister = handles.register('embedded', { copySelection: null, paste: () => {}, clear: () => {}, restart: () => { attempts += 1; } });
        try {
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.restart', input: { scopeId, terminalId: 'embedded' } })).toEqual({ ok: true });
            expect(attempts).toBe(1);
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.restart', input: { scopeId, terminalId: 'borrowed' } })).toMatchObject({ ok: false, errorCode: 'terminal_restart_unavailable' });
            let detailsAttempts = 0;
            const unregisterDetails = handles.register('embedded', { copySelection: null, paste: () => {}, clear: () => {}, restart: () => { detailsAttempts += 1; } });
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.restart', input: { scopeId, terminalId: 'embedded' } })).toEqual({ ok: true });
            expect(detailsAttempts).toBe(1);
            expect(attempts).toBe(1);
            unregisterDetails();
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.restart', input: { scopeId, terminalId: 'embedded' } })).toEqual({ ok: true });
            expect(attempts).toBe(2);
            unregister();
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.restart', input: { scopeId, terminalId: 'embedded' } })).toMatchObject({ ok: false, errorCode: 'terminal_restart_unavailable' });
        } finally { unregister(); retire(); }
    });
    it.each(['ensure', 'restart'] as const)('stops a connecting shell whose %s finishes after close was requested', async (operation) => {
        vi.useFakeTimers();
        const scopeId = `session:address:home-connect:session-connect-${operation}`;
        const terminalKey = `${scopeId}:terminal:connecting`;
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId });
        state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'open', terminal: {
            id: 'connecting', target: { kind: 'machine_shell', machineId: 'machine-connect', cwd: '/repo' },
        } } });
        const retire = registerSessionTerminalWorkspaceOwner({ getState: () => state, dispatch: (action) => { state = appPaneReduce(state, action); } });
        let running = false;
        machineRpc.mockImplementation(async (request: { method: string }) => {
            if (request.method === `daemon.terminal.${operation}`) return await new Promise((resolve) => {
                setTimeout(() => { running = true; resolve({ ok: true, terminalId: 'connecting-pty', reused: false }); }, 25);
            });
            if (request.method === 'daemon.terminal.list') return { ok: true, terminals: running ? [{ terminalId: 'connecting-pty', terminalKey, cwd: '/repo', ended: false, exit: null }] : [] };
            running = false;
            return { ok: true };
        });
        try {
            const ensuring = (operation === 'ensure' ? machineTerminalEnsure : machineTerminalRestart)('machine-connect', { terminalKey, cwd: '/repo' }, { serverId: 'home-connect' });
            const closing = invokeSessionTerminalAction({ actionId: 'session.terminals.close', input: { scopeId, terminalId: 'connecting' } });
            // Delay belongs to the simulated network boundary. Drain earlier
            // microtasks before its response so a no-op async yield cannot pass.
            await vi.advanceTimersByTimeAsync(25);
            await ensuring;
            expect(await closing).toEqual({ ok: true });
            expect(running).toBe(false);
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.list', input: { scopeId } })).toMatchObject({ workspace: { tabs: [{ id: 'embedded' }] } });
        } finally { retire(); machineRpc.mockReset(); vi.useRealTimers(); }
    });
    it('detaches the original shell without changing its PTY identity and reorders the real tabs', async () => {
        const scopeId = 'session:address:home-drag:session-drag';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId });
        const retire = registerSessionTerminalWorkspaceOwner({ getState: () => state, dispatch: (action) => { state = appPaneReduce(state, action); } });
        const retireMeasurement = registerSessionTerminalSplitMeasurements(scopeId, () => ({ availableWidthPx: 1000, minimumTerminalWidthPx: 320 }));
        try {
            await invokeSessionTerminalAction({ actionId: 'session.terminals.split', input: { scopeId, target: { kind: 'terminal_view', machineId: 'machine', terminalId: 'borrowed-drag', terminalKey: 'other', cwd: '/repo' } } });
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.detach', input: { scopeId, terminalId: 'embedded' } })).toEqual({ ok: true });
            const detached = await invokeSessionTerminalAction({ actionId: 'session.terminals.list', input: { scopeId } });
            if (!('workspace' in detached) || !detached.workspace) throw new Error('No workspace');
            expect(detached.workspace.tabs).toHaveLength(2);
            const shellTab = detached.workspace.tabs.find((tab) => tab.terminals[0]?.id === 'embedded');
            expect(shellTab?.id).not.toBe('embedded');
            if (!shellTab) throw new Error('Shell was not detached');
            expect(resolveSessionTerminalIdentity({ scopeId, sessionId: 'session-drag', terminal: shellTab.terminals[0] }).terminalKey).toBe(`${scopeId}:terminal`);
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.reorder', input: { scopeId, tabId: shellTab.id, index: 0 } })).toEqual({ ok: true });
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.list', input: { scopeId } })).toMatchObject({ workspace: { tabs: [{ id: shellTab.id }, { id: 'embedded' }] } });
            expect(machineRpc).not.toHaveBeenCalled();
        } finally { retireMeasurement(); retire(); }
    });
    it('does not remove newly opened shells while close-others is waiting for its PTY stop', async () => {
        const scopeId = 'session:address:home-race:session-race';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId });
        state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'close', terminalId: 'embedded' } });
        for (const id of ['keep', 'stop']) state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'open', terminal: {
            id, target: { kind: 'machine_shell', machineId: 'machine-race', cwd: '/repo' },
        } } });
        const retire = registerSessionTerminalWorkspaceOwner({ getState: () => state, dispatch: (action) => { state = appPaneReduce(state, action); } });
        let completeClose: (() => void) | undefined;
        let closeStarted: (() => void) | undefined;
        const started = new Promise<void>((resolve) => { closeStarted = resolve; });
        machineRpc.mockImplementation(async (request: { method: string }) => {
            if (request.method === 'daemon.terminal.list') return { ok: true, terminals: [{ terminalId: 'pty-stop', terminalKey: `${scopeId}:terminal:stop`, cwd: '/repo', ended: false, exit: null }] };
            return await new Promise<{ ok: true }>((resolve) => { completeClose = () => resolve({ ok: true }); closeStarted?.(); });
        });
        try {
            const closing = invokeSessionTerminalAction({ actionId: 'session.terminals.close_others', input: { scopeId, tabId: 'keep' } });
            await started;
            await invokeSessionTerminalAction({ actionId: 'session.terminals.open', input: { scopeId, target: { kind: 'machine_shell', machineId: 'machine-race', cwd: '/new' } } });
            completeClose?.();
            expect(await closing).toEqual({ ok: true });
            const listed = await invokeSessionTerminalAction({ actionId: 'session.terminals.list', input: { scopeId } });
            expect(listed).toMatchObject({ workspace: { tabs: [{ id: 'keep' }, { terminals: [{ target: { cwd: '/new' } }] }] } });
        } finally { retire(); machineRpc.mockReset(); }
    });
    it('stops owned shell PTYs before removing a tab and preserves the tab when close is denied', async () => {
        const scopeId = 'session:address:home-close:session-close';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId });
        state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'open', terminal: {
            id: 'owned-shell', target: { kind: 'machine_shell', machineId: 'machine-close', cwd: '/repo' },
        } } });
        const retire = registerSessionTerminalWorkspaceOwner({ getState: () => state, dispatch: (action) => { state = appPaneReduce(state, action); } });
        const process = { terminalId: 'pty-owned', terminalKey: `${scopeId}:terminal:owned-shell`, cwd: '/repo', ended: false, exit: null };
        let deny = true;
        machineRpc.mockImplementation(async (request: { method: string }) => {
            if (request.method === 'daemon.terminal.list') return { ok: true, terminals: [process] };
            return deny ? { ok: false, errorCode: 'terminal_disabled', error: 'terminal_disabled' } : { ok: true };
        });
        try {
            const before = state;
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.close_tab', input: { scopeId, tabId: 'owned-shell' } }))
                .toMatchObject({ ok: false, errorCode: 'terminal_disabled' });
            expect(state).toBe(before);
            deny = false;
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.close_tab', input: { scopeId, tabId: 'owned-shell' } })).toEqual({ ok: true });
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.list', input: { scopeId } }))
                .toMatchObject({ workspace: { tabs: [{ id: 'embedded' }] } });
            expect(machineRpc).toHaveBeenCalledWith(expect.objectContaining({ machineId: 'machine-close', serverId: 'home-close',
                method: 'daemon.terminal.close', payload: { terminalId: 'pty-owned' } }));
            await invokeSessionTerminalAction({ actionId: 'session.terminals.open', input: { scopeId, target: { kind: 'machine_shell', machineId: 'machine-close', cwd: '/empty' } } });
            const listed = await invokeSessionTerminalAction({ actionId: 'session.terminals.list', input: { scopeId } });
            if (!('workspace' in listed) || !listed.workspace) throw new Error('No workspace');
            const empty = listed.workspace.tabs.at(-1)!.terminals[0];
            const emptyKey = `${scopeId}:terminal:${empty.id}`;
            replaceTerminalSurfaceState(emptyKey, { ...createEmptyTerminalSurfaceState(), terminalId: 'stale-cache-id', output: 'old output' });
            machineRpc.mockImplementation(async () => ({ ok: true, terminals: [] }));
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.close', input: { scopeId, terminalId: empty.id } })).toEqual({ ok: true });
            expect(readTerminalSurfaceState(emptyKey)?.terminalId).toBeNull();
        } finally { retire(); machineRpc.mockReset(); }
    });
    it('requires authoritative ownership on old daemons and only falls back to an observed PTY id', async () => {
        const scopeId = 'session:address:home-legacy:session-legacy';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId });
        state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'open', terminal: {
            id: 'legacy-owned', target: { kind: 'machine_shell', machineId: 'machine-legacy', cwd: '/repo' },
        } } });
        const retire = registerSessionTerminalWorkspaceOwner({ getState: () => state, dispatch: (action) => { state = appPaneReduce(state, action); } });
        machineRpc.mockImplementation(async (request: { method: string }) => {
            if (request.method === 'daemon.terminal.list') throw { rpcErrorCode: 'RPC_METHOD_NOT_AVAILABLE' };
            return { ok: true };
        });
        try {
            const before = state;
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.close', input: { scopeId, terminalId: 'legacy-owned' } }))
                .toMatchObject({ ok: false, errorCode: 'terminal_close_identity_unavailable' });
            expect(state).toBe(before);
            replaceTerminalSurfaceState(`${scopeId}:terminal:legacy-owned`, { ...createEmptyTerminalSurfaceState(), terminalId: 'observed-pty' });
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.close', input: { scopeId, terminalId: 'legacy-owned' } })).toEqual({ ok: true });
            expect(machineRpc).toHaveBeenCalledWith(expect.objectContaining({ method: 'daemon.terminal.close', payload: { terminalId: 'observed-pty' } }));
        } finally { retire(); machineRpc.mockReset(); }
    });
    it('uses the real AppPane layout for opening, splitting, focusing and closing borrowed views', async () => {
        const scopeId = 'session:address:home-a:session-a';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId });
        const retire = registerSessionTerminalWorkspaceOwner({ getState: () => state, dispatch: (action) => { state = appPaneReduce(state, action); } });
        let width = 500;
        const retireMeasurement = registerSessionTerminalSplitMeasurements(scopeId, () => ({ availableWidthPx: width, minimumTerminalWidthPx: PANE_SIZING_DEFAULTS.mainMinPx }));
        try {
            const opened = await invokeSessionTerminalAction({ actionId: 'session.terminals.open', input: { scopeId,
                target: { kind: 'terminal_view', machineId: 'machine', terminalId: 'borrowed-pty', terminalKey: 'another-session', cwd: '/repo', sessionId: 'another-session' } } });
            expect(opened).toMatchObject({ ok: true });
            if (!('terminalId' in opened) || !opened.terminalId) throw new Error('No opened terminal view');
            const terminalId = opened.terminalId;
            const narrowBefore = state;
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.split', input: { scopeId, target: { kind: 'workspace_shell' } } }))
                .toMatchObject({ ok: false, errorCode: 'terminal_split_unavailable' });
            expect(state).toBe(narrowBefore);
            // R374's dock was 1060 px wide. Its two canonical terminal minima fit;
            // a refusal at this size is not explained by the width policy alone.
            width = 1060;
            const split = await invokeSessionTerminalAction({ actionId: 'session.terminals.split', input: { scopeId, target: { kind: 'workspace_shell' } } });
            expect(split).toMatchObject({ ok: true });
            const current = await invokeSessionTerminalAction({ actionId: 'session.terminals.list', input: { scopeId } });
            if (!('workspace' in current) || !current.workspace) throw new Error('No workspace');
            const root = current.workspace.tabs.find((tab) => tab.id === terminalId)?.root;
            if (root?.kind !== 'split') throw new Error('No split');
            const beforeResize = state;
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.resize', input: { scopeId, tabId: terminalId, splitId: root.id, ratio: 0.8 } }))
                .toMatchObject({ ok: false, errorCode: 'terminal_layout_unmeasured' });
            expect(state).toBe(beforeResize);
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.rename', input: { scopeId, terminalId, title: 'Borrowed' } })).toEqual({ ok: true });
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.focus', input: { scopeId, terminalId } })).toEqual({ ok: true });
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.list_view', input: { scopeId, showList: true } })).toEqual({ ok: true });
            const listed = await invokeSessionTerminalAction({ actionId: 'session.terminals.list', input: { scopeId } });
            expect(listed).toMatchObject({ ok: true, workspace: { showList: true, activeTabId: terminalId, tabs: [
                { id: 'embedded' }, { id: terminalId, focusedTerminalId: terminalId, terminals: [{ id: terminalId, title: 'Borrowed' }, { target: { kind: 'workspace_shell' } }] },
            ] } });
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.close', input: { scopeId, terminalId } })).toEqual({ ok: true });
            const afterClose = await invokeSessionTerminalAction({ actionId: 'session.terminals.list', input: { scopeId } });
            expect(afterClose).toMatchObject({ workspace: { tabs: [{ id: 'embedded' }, { terminals: [{ target: { kind: 'workspace_shell' } }] }] } });
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.close', input: { scopeId, terminalId: 'missing' } }))
                .toMatchObject({ ok: false, errorCode: 'terminal_not_found' });
        } finally { retireMeasurement(); retire(); }
        expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.list', input: { scopeId } }))
            .toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    });
    it('runs a script in a fresh tab using only the daemon-owned selection intent', async () => {
        const scopeId = 'session:address:home-a:session-a';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId });
        const retire = registerSessionTerminalWorkspaceOwner({ getState: () => state, dispatch: (action) => { state = appPaneReduce(state, action); } });
        try {
            const result = await invokeSessionTerminalAction({ actionId: 'session.terminals.run_script', input: { scopeId, machineId: 'machine', cwd: '/repo', runTargetId: 'web:dev' } });
            expect(result).toMatchObject({ ok: true });
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.list', input: { scopeId } })).toMatchObject({ workspace: { tabs: [
                { id: 'embedded' }, { terminals: [{ target: { kind: 'machine_shell', machineId: 'machine', cwd: '/repo', launch: { kind: 'package_script', runTargetId: 'web:dev' } } }] },
            ] } });
            const before = state;
            expect(await invokeSessionTerminalAction({ actionId: 'session.terminals.open', input: { scopeId: 'session:unqualified', target: { kind: 'workspace_shell' } } }))
                .toMatchObject({ ok: false, errorCode: 'terminal_scope_unavailable' });
            expect(state).toBe(before);
        } finally { retire(); }
    });
});
