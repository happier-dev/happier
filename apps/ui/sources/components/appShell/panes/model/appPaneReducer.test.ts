import { describe, expect, it } from 'vitest';
import { appPaneReduce, createAppPaneState, type AppPaneAction } from './appPaneReducer';
import { buildDetailsWorkspaceStateView } from '../details/workspace/detailsWorkspaceSelectors';
import { SessionTerminalWorkspaceV1Schema } from '@happier-dev/protocol/terminal';
import { EMPTY_TERMINAL_WORKSPACE, readSessionTerminalWorkspace } from '@/components/sessions/terminal/sessionTerminalWorkspace';
import { createSessionBoardDetailsTab } from '@/components/sessions/panes/details/sessionDetailsTabBuilders';
import { createProjectCommitDetailsTab } from '@/components/projects/detail/projectDetailsTabBuilders';
import { qualifyPaneScopeId } from '../paneScopeIdentity';
import { createBotTemplateEditorDetailsTab } from '@/components/sessions/bots/templates/botTemplateEditorDestination';
import { normalizePersistedPaneScopes, serializePersistedPaneScope } from './paneScopePersistence';
import { PersistedPaneScopeSchema } from './paneScopePersistenceSchema';

function createFileTab(path: string) {
    return { key: `file:${path}`, kind: 'file', title: path.split('/').at(-1) ?? path, resource: { path } };
}

function createTerminalTab(params: Readonly<{
    key: string;
    cwd: string;
}>) {
    return {
        key: params.key,
        kind: 'terminal',
        title: 'Terminal',
        resource: {
            kind: 'terminal',
            terminalInstanceId: params.key.replace(/^terminal:/, ''),
            cwd: params.cwd,
        },
    };
}

function getDetailsView(state: ReturnType<typeof createAppPaneState>, scopeId: string) {
    const details = state.scopes[scopeId]?.details;
    if (!details) {
        throw new Error(`Missing details state for ${scopeId}`);
    }
    return buildDetailsWorkspaceStateView(details);
}

describe('appPaneReduce', () => {
    it.each(['reload', 'navigation', 'selection'] as const)('places a restored template beside chat instead of over Info after %s', path => {
        const scopeId = 'session:restored-template';
        const template = createBotTemplateEditorDetailsTab({ serverId: 'home', artifactId: 'draft' });
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), {
            type: 'openDetailsTab', scopeId, tab: template, openAs: 'pinned',
        });
        state = appPaneReduce(state, { type: 'openRight', scopeId, tabId: 'info' });
        expect(state.scopes[scopeId].right.isOpen).toBe(true);
        const scope = state.scopes[scopeId];
        if (path === 'reload') {
            const saved = PersistedPaneScopeSchema.parse(serializePersistedPaneScope(scope, { preserveDesktopVisibility: false }));
            state = createAppPaneState({ maxScopesInMemory: 3,
                persistedScopes: normalizePersistedPaneScopes({ [scopeId]: saved }, true) });
        } else if (path === 'navigation') {
            state = appPaneReduce(state, { type: 'restoreScope', scopeId, scope });
        } else {
            state = appPaneReduce(state, { type: 'setActiveDetailsTab', scopeId, tabKey: template.key });
        }
        expect(getDetailsView(state, scopeId).activeTabKey).toBe(template.key);
        expect(state.scopes[scopeId].details.isOpen).toBe(true);
        expect(state.scopes[scopeId].right.isOpen).toBe(false);
        expect(state.scopes[scopeId].right.activeTabId).toBe('info');
        expect(state.scopes[scopeId].mainHidden).toBe(false);
    });

    it('checkpoints the desktop main page independently and leaves it intact on phone writes', async () => {
        const { serializePersistedPaneScope, normalizePersistedPaneScopes } = await import('./paneScopePersistence');
        const { PersistedPaneScopeSchema } = await import('./paneScopePersistenceSchema');
        const scopeId = 'session:main-checkpoint';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'setMainTab', scopeId, tabId: 'info' });
        state = appPaneReduce(state, { type: 'openRight', scopeId, tabId: 'files' });
        const previous = PersistedPaneScopeSchema.parse(serializePersistedPaneScope(state.scopes[scopeId], { preserveDesktopVisibility: false }));
        const phone = { ...state.scopes[scopeId], mainTabId: 'agents' };
        const saved = serializePersistedPaneScope(phone, { preserveDesktopVisibility: true, previous });
        const restored = normalizePersistedPaneScopes({ [scopeId]: PersistedPaneScopeSchema.parse(saved) }, true)[scopeId];
        expect(restored.mainTabId).toBe('info');
        expect(restored.right.activeTabId).toBe('files');
        expect(restored.right.isOpen).toBe(true);
    });
    it('keeps the main page independent from companion selection and close, including a retained checkpoint', () => {
        const scopeId = 'session:independent-navigation';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId });
        state = appPaneReduce(state, { type: 'setMainTab', scopeId, tabId: 'info' });
        state = appPaneReduce(state, { type: 'openRight', scopeId, tabId: 'files' });
        expect(state.scopes[scopeId].mainTabId).toBe('info');
        expect(state.scopes[scopeId].right.activeTabId).toBe('files');
        const companion = state.scopes[scopeId].right;
        state = appPaneReduce(state, { type: 'setMainTab', scopeId, tabId: 'agents' });
        expect(state.scopes[scopeId].right).toBe(companion);
        expect(appPaneReduce(state, { type: 'setMainTab', scopeId, tabId: 'agents' })).toBe(state);
        state = appPaneReduce(state, { type: 'closeRight', scopeId });
        expect(state.scopes[scopeId].mainTabId).toBe('agents');
        const restored = createAppPaneState({ maxScopesInMemory: 3, persistedScopes: state.scopes });
        expect(restored.scopes[scopeId].mainTabId).toBe('agents');
        state = appPaneReduce(restored, { type: 'setMainTab', scopeId, tabId: null });
        expect(state.scopes[scopeId].mainTabId).toBeNull();
        expect(state.scopes[scopeId].right.activeTabId).toBe('files');
    });
    it('moves an app selection staged before navigation into its first destination instance', () => {
        const scopeId = qualifyPaneScopeId('app', 'panels-tab');
        const staged = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'openRight', scopeId: 'app', tabId: 'plugins' });
        const original = staged.scopes.app;
        const activated = appPaneReduce(staged, { type: 'activateScope', scopeId });
        expect(activated.scopes[scopeId]).toBe(original);
        expect(activated.scopes.app).toBeUndefined();
        expect(activated.scopeLru).not.toContain('app');
        expect(activated.activeScopeId).toBe(scopeId);
    });
    it('keeps a focused Terminal page as the host through New, split, detach and focus', () => {
        const scopeId = 'session:terminal-page-owner';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId });
        state = appPaneReduce(state, { type: 'setTerminalPageActive', scopeId, active: true });
        const commands: Extract<AppPaneAction, { type: 'terminalWorkspace' }>['command'][] = [
            { type: 'open', terminal: { id: 'page-shell', target: { kind: 'workspace_shell' } } },
            { type: 'split', terminal: { id: 'page-split', target: { kind: 'workspace_shell' } }, availableWidthPx: 1000, minimumTerminalWidthPx: 320 },
            { type: 'detach', terminalId: 'page-split', newTabId: 'detached-page' },
            { type: 'focus', terminalId: 'page-shell' },
        ];
        for (const command of commands) {
            state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command });
            expect(state.scopes[scopeId].bottom.isOpen).toBe(false);
            expect(state.scopes[scopeId].right.isOpen).toBe(false);
            expect(readSessionTerminalWorkspace(state.scopes[scopeId].bottom.tabState.terminal).tabs.flatMap(tab => tab.terminals.map(member => member.id)))
                .toContain('page-shell');
        }
    });

    it('moves restored overlapping readers to the page once, preserving Shells and unrelated Details', () => {
        const scopeId = 'session:terminal-page-restore';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId });
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId, tab: createTerminalTab({ key: 'terminal:embedded', cwd: '/repo' }), openAs: 'pinned' });
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId, tab: createTerminalTab({ key: 'terminal:other', cwd: '/other' }), openAs: 'pinned' });
        const workspace = state.scopes[scopeId].bottom.tabState.terminal;
        const page = appPaneReduce(state, { type: 'setTerminalPageActive', scopeId, active: true });
        expect(getDetailsView(page, scopeId).tabs.map(tab => tab.key)).toEqual(['terminal:other']);
        expect(page.scopes[scopeId].bottom.tabState.terminal).toBe(workspace);
        const dock = appPaneReduce(page, { type: 'openBottom', scopeId, tabId: 'terminal' });
        expect(appPaneReduce(dock, { type: 'setTerminalPageActive', scopeId, active: true })).toBe(dock);
        const away = appPaneReduce(dock, { type: 'setTerminalPageActive', scopeId, active: false });
        const returned = appPaneReduce(away, { type: 'setTerminalPageActive', scopeId, active: true });
        expect(returned.scopes[scopeId].bottom.isOpen).toBe(false);
        expect(returned.scopes[scopeId].bottom.tabState.terminal).toBe(workspace);
    });

    it('keeps focused Details ownership but reveals a new split on the page so both members are reachable', () => {
        const scopeId = 'session:terminal-page-split-details';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId });
        state = appPaneReduce(state, { type: 'setTerminalPageActive', scopeId, active: true });
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId, tab: createTerminalTab({ key: 'terminal:embedded', cwd: '/repo' }), openAs: 'pinned' });
        const focused = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'focus', terminalId: 'embedded' } });
        expect(focused).toBe(state);
        state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'split',
            terminal: { id: 'details-split', target: { kind: 'workspace_shell' } }, availableWidthPx: 1000, minimumTerminalWidthPx: 320 } });
        expect(state.scopes[scopeId].bottom.isOpen).toBe(false);
        expect(getDetailsView(state, scopeId).tabs).toEqual([]);
        expect(readSessionTerminalWorkspace(state.scopes[scopeId].bottom.tabState.terminal).tabs[0].terminals.map(member => member.id))
            .toEqual(['embedded', 'details-split']);
    });

    it('normalizes a late retained pane hydration into the already focused Terminal page', () => {
        const scopeId = 'session:terminal-page-late-hydration';
        const retained = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'openBottom', scopeId, tabId: 'terminal' });
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'setTerminalPageActive', scopeId, active: true });
        state = appPaneReduce(state, { type: 'mergePersistedScopes', scopes: retained.scopes });
        expect(state.scopes[scopeId].bottom.isOpen).toBe(false);
        expect(state.scopes[scopeId].bottom.tabState).toBe(retained.scopes[scopeId].bottom.tabState);
    });

    it.each(['right', 'bottom'] as const)('hides the terminal workspace in its %s host without discarding output state or closing another destination', host => {
        const scopeId = 'project:terminal-hide-host';
        const other = host === 'right' ? 'bottom' : 'right';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), {
            type: 'terminalWorkspace', scopeId, command: { type: 'open', terminal: { id: 'retained-shell', target: { kind: 'workspace_shell' } } },
        });
        state = appPaneReduce(state, { type: host === 'right' ? 'openRight' : 'openBottom', scopeId, tabId: 'terminal' });
        state = appPaneReduce(state, { type: other === 'right' ? 'openRight' : 'openBottom', scopeId, tabId: 'git' });
        const before = state.scopes[scopeId];
        const hidden = appPaneReduce(state, { type: 'hideTerminalWorkspace', scopeId });
        expect(hidden.scopes[scopeId][host].isOpen).toBe(false);
        expect(hidden.scopes[scopeId][other]).toBe(before[other]);
        expect(hidden.scopes[scopeId].bottom.tabState).toBe(before.bottom.tabState);
        expect(appPaneReduce(hidden, { type: 'hideTerminalWorkspace', scopeId })).toBe(hidden);
        const reopened = appPaneReduce(hidden, { type: host === 'right' ? 'openRight' : 'openBottom', scopeId, tabId: 'terminal' });
        expect(reopened.scopes[scopeId].bottom.tabState.terminal).toBe(before.bottom.tabState.terminal);
    });

    it.each(['right', 'bottom', 'unhosted'] as const)('keeps terminal workspace commands in the %s host, using bottom only when unhosted', host => {
        const scopeId = 'project:terminal-reveal-host';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), {
            type: 'openRight', scopeId, tabId: host === 'right' ? 'terminal' : 'git',
        });
        if (host !== 'right') state = appPaneReduce(state, { type: 'openBottom', scopeId, tabId: host === 'bottom' ? 'terminal' : 'tasks' });
        const commands: Extract<AppPaneAction, { type: 'terminalWorkspace' }>['command'][] = [
            { type: 'open', terminal: { id: 'new-shell', target: { kind: 'workspace_shell' } } },
            { type: 'split', terminal: { id: 'split-shell', target: { kind: 'workspace_shell' } }, availableWidthPx: 1000, minimumTerminalWidthPx: 320 },
            { type: 'detach', terminalId: 'split-shell', newTabId: 'detached-shell' },
            { type: 'focus', terminalId: 'new-shell' },
        ];
        const targetPane = host === 'right' ? 'right' : 'bottom';
        for (const command of commands) {
            state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command });
            const scope = state.scopes[scopeId];
            expect(scope[targetPane]).toMatchObject({ isOpen: true, selectedDestination: { kind: 'builtin', id: 'terminal' } });
            if (host === 'right') expect(scope.bottom.isOpen).toBe(false);
            else expect(scope.right).toMatchObject({ isOpen: true, selectedDestination: { kind: 'builtin', id: 'git' } });
            const workspace = readSessionTerminalWorkspace(scope.bottom.tabState.terminal);
            expect(workspace.tabs.flatMap(tab => tab.terminals.map(terminal => terminal.id))).toContain('new-shell');
            if (command.type !== 'open') expect(workspace.tabs.flatMap(tab => tab.terminals.map(terminal => terminal.id))).toContain('split-shell');
        }
        expect(appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'focus', terminalId: 'new-shell' } })).toBe(state);
    });
    it.each(['right', 'bottom'] as const)('moves an active workspace Shell from %s into Details without closing unrelated destinations', pane => {
        const scopeId = 'project:terminal-details-owner';
        for (const tabId of ['terminal', 'git']) {
            let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), {
                type: pane === 'right' ? 'openRight' : 'openBottom', scopeId, tabId,
            });
            const workspace = state.scopes[scopeId].bottom.tabState.terminal;
            state = appPaneReduce(state, { type: 'openDetailsTab', scopeId,
                tab: createTerminalTab({ key: 'terminal:embedded', cwd: '/repo' }), openAs: 'pinned' });
            expect(state.scopes[scopeId][pane].isOpen).toBe(tabId !== 'terminal');
            expect(state.scopes[scopeId].bottom.tabState.terminal).toBe(workspace);
            expect(getDetailsView(state, scopeId).tabs.map(tab => tab.key)).toEqual(['terminal:embedded']);
        }
    });
    it.each(['openBottom', 'selectBottomDestination', 'setBottomTab', 'openRight', 'selectRightDestination', 'setRightTab'] as const)(
        'gives the shared terminal workspace one pane on %s and preserves other destinations', type => {
            const scopeId = 'project:terminal-pane-owner';
            const targetPane = type.includes('Bottom') ? 'bottom' : 'right';
            const otherPane = targetPane === 'bottom' ? 'right' : 'bottom';
            for (const otherTabId of ['terminal', 'git']) {
                let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), {
                    type: 'terminalWorkspace', scopeId, command: { type: 'focus', terminalId: 'embedded' },
                });
                state = appPaneReduce(state, {
                    type: targetPane === 'bottom' ? 'openBottom' : 'openRight', scopeId, tabId: 'tasks',
                });
                state = appPaneReduce(state, { type: otherPane === 'bottom' ? 'openBottom' : 'openRight', scopeId, tabId: otherTabId });
                const workspace = state.scopes[scopeId].bottom.tabState.terminal;
                const action: AppPaneAction = type === 'selectBottomDestination' || type === 'selectRightDestination'
                    ? { type, scopeId, destination: { kind: 'builtin', id: 'terminal' } }
                    : { type, scopeId, tabId: 'terminal' };
                state = appPaneReduce(state, action);
                expect(state.scopes[scopeId][targetPane]).toMatchObject({ isOpen: true, activeTabId: 'terminal' });
                expect(state.scopes[scopeId][otherPane].isOpen).toBe(otherTabId !== 'terminal');
                expect(state.scopes[scopeId].bottom.tabState.terminal).toBe(workspace);
                expect(appPaneReduce(state, action)).toBe(state);
            }
        },
    );
    it.each(['openBottom', 'selectBottomDestination', 'setBottomTab', 'terminalWorkspace'] as const)(
        'transfers the active split terminals from Details on %s without losing other Details or terminals', type => {
            const scopeId = 'project:terminal-redock';
            let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'openBottom', scopeId, tabId: 'terminal' });
            state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'split', terminal: {
                id: 'split-shell', target: { kind: 'workspace_shell' },
            }, availableWidthPx: 1000, minimumTerminalWidthPx: 320 } });
            state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'open', terminal: {
                id: 'other-shell', target: { kind: 'workspace_shell' },
            } } });
            state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'focus', terminalId: 'embedded' } });
            for (const id of ['embedded', 'split-shell', 'other-shell']) {
                state = appPaneReduce(state, { type: 'openDetailsTab', scopeId,
                    tab: createTerminalTab({ key: `terminal:${id}`, cwd: '/repo' }), openAs: 'pinned' });
            }
            state = appPaneReduce(state, { type: 'openDetailsTab', scopeId, tab: createFileTab('README.md'), openAs: 'pinned' });
            state = appPaneReduce(state, { type: 'closeBottom', scopeId });
            if (type === 'setBottomTab') state = appPaneReduce(state, { type: 'openBottom', scopeId, tabId: 'tasks' });
            const retainedWorkspace = state.scopes[scopeId].bottom.tabState.terminal;
            const action: AppPaneAction = type === 'selectBottomDestination'
                ? { type, scopeId, destination: { kind: 'builtin', id: 'terminal' } }
                : type === 'terminalWorkspace'
                    ? { type, scopeId, command: { type: 'focus', terminalId: 'embedded' } }
                    : { type, scopeId, tabId: 'terminal' };
            state = appPaneReduce(state, action);
            expect(state.scopes[scopeId].bottom.isOpen).toBe(true);
            expect(state.scopes[scopeId].bottom.tabState.terminal).toBe(retainedWorkspace);
            expect(getDetailsView(state, scopeId).tabs.map(tab => tab.key)).toEqual(['terminal:other-shell', 'file:README.md']);
            expect(appPaneReduce(state, action)).toBe(state);
        },
    );
    it('applies an explicit file turn opener over the retained scope without replacing editor or reading state', () => {
        const scopeId = 'session:turn-file';
        const tab = createFileTab('src/a.ts');
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'openDetailsTab', scopeId, tab, openAs: 'pinned' });
        const draft = { text: 'my unsaved edit' };
        state = appPaneReduce(state, { type: 'setDetailsTabState', scopeId, tabKey: tab.key,
            nextState: { draft, view: { changesScope: { kind: 'workingTree' }, findQuery: 'needle', scrollLine: 8 } } });
        const explicit = { ...tab, resource: { ...tab.resource, changes: { kind: 'turnCheckpoint', turnId: 'turn-original' } } };
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId, tab: explicit, openAs: 'pinned' });
        expect(getDetailsView(state, scopeId).tabState[tab.key]).toEqual({ draft,
            view: { changesScope: { kind: 'turn', turnId: 'turn-original' }, findQuery: 'needle', scrollLine: 8 } });
        const openedState = state;
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId, tab: explicit, openAs: 'pinned' });
        expect(state).toBe(openedState);
        // Ordinary file activation carries no selector and preserves the person's chosen scope.
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId, tab, openAs: 'pinned' });
        expect(getDetailsView(state, scopeId).tabState[tab.key]).toEqual(getDetailsView(openedState, scopeId).tabState[tab.key]);
    });

    it('reapplies raw View to an existing file without replacing its editor or reading state', () => {
        const scopeId = 'project:raw-file';
        const tab = createFileTab('work.json');
        const draft = { text: 'unsaved' };
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'openDetailsTab', scopeId, tab, openAs: 'pinned' });
        state = appPaneReduce(state, { type: 'setDetailsTabState', scopeId, tabKey: tab.key,
            nextState: { draft, view: { viewer: 'default', mode: 'diff', findQuery: 'needle', scrollLine: 8 } } });
        const raw = { ...tab, resource: { ...tab.resource, fileViewer: 'text', fileView: 'view' } };
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId, tab: raw, openAs: 'pinned' });
        expect(getDetailsView(state, scopeId).tabs).toHaveLength(1);
        expect(getDetailsView(state, scopeId).tabs[0].resource).toMatchObject({ fileViewer: 'text' });
        expect(getDetailsView(state, scopeId).tabState[tab.key]).toEqual({ draft,
            view: { viewer: 'text', mode: 'file', findQuery: 'needle', scrollLine: 8 } });
        state = appPaneReduce(state, { type: 'setDetailsTabState', scopeId, tabKey: tab.key,
            nextState: { draft, view: { viewer: 'default', mode: 'file' } } });
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId, tab: raw, openAs: 'pinned' });
        expect(getDetailsView(state, scopeId).tabState[tab.key]).toMatchObject({ draft, view: { viewer: 'text', mode: 'file' } });
    });

    it('hands the sidebar Board to its Details tab without closing a different sidebar destination', () => {
        const scopeId = 'session:board-handoff';
        for (const tabId of ['board', 'git']) {
            let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'openRight', scopeId, tabId });
            const rightState = state.scopes[scopeId].right;
            state = appPaneReduce(state, { type: 'openDetailsTab', scopeId, tab: createSessionBoardDetailsTab(), openAs: 'pinned' });
            expect(state.scopes[scopeId].details.isOpen).toBe(true);
            expect(state.scopes[scopeId].right.isOpen).toBe(tabId !== 'board');
            expect(state.scopes[scopeId].right.tabState).toBe(rightState.tabState);
        }
    });

    it('applies a right-pane default only when activation creates the scope', () => {
        const scopeId = 'project:fresh';
        const activation = { type: 'activateScope' as const, scopeId,
            initialRight: { isOpen: true, activeTabId: 'git' } };
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), activation);
        expect(state.scopes[scopeId].right).toMatchObject({
            isOpen: true, activeTabId: 'git', selectedDestination: { kind: 'builtin', id: 'git' },
        });
        state = appPaneReduce(state, { type: 'closeRight', scopeId });
        const right = state.scopes[scopeId].right;
        state = appPaneReduce(state, { type: 'releaseScope', scopeId });
        state = appPaneReduce(state, activation);
        expect(state.scopes[scopeId].right).toBe(right);
        expect(right.isOpen).toBe(false);
    });

    it('does not apply activation defaults to an existing empty restored scope', () => {
        const scopeId = 'project:restored';
        const previous = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId });
        const restored = createAppPaneState({ maxScopesInMemory: 3, persistedScopes: previous.scopes });
        const next = appPaneReduce(restored, { type: 'activateScope', scopeId,
            initialRight: { isOpen: true, activeTabId: 'git' } });
        expect(next.scopes[scopeId]).toBe(restored.scopes[scopeId]);
        expect(next.scopes[scopeId].right.isOpen).toBe(false);
    });

    it('reads additive persisted terminal fields without losing Project approval custody or layout', () => {
        const canonical = SessionTerminalWorkspaceV1Schema.parse({
            v: 1,
            ownerScope: { serverId: 'home', accountId: 'bob' },
            activeTabId: 'project-shell',
            showList: true,
            tabs: [{
                id: 'project-shell',
                focusedTerminalId: 'pending-shell',
                terminals: [{
                    id: 'project-shell',
                    target: { kind: 'workspace_shell', workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'accepted', rootPath: '/accepted' } },
                }, {
                    id: 'pending-shell',
                    title: 'Pending checkout shell',
                    target: { kind: 'workspace_shell', workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'checkout', rootPath: '/checkout' } },
                    pendingActionApproval: { scope: { serverId: 'home', accountId: 'bob' }, artifactId: 'approval', actionId: 'machines.terminal.open' },
                }],
                root: { kind: 'split', id: 'split', ratio: 0.4,
                    first: { kind: 'leaf', terminalId: 'project-shell' },
                    second: { kind: 'leaf', terminalId: 'pending-shell' } },
            }],
        });
        const persisted = {
            ...canonical,
            futureWorkspacePresentation: { expanded: true },
            tabs: canonical.tabs.map(tab => ({
                ...tab,
                futureTabPresentation: 'retained by a newer client',
                terminals: tab.terminals.map(member => ({
                    ...member,
                    futureMemberPresentation: true,
                    target: { ...member.target, futureTargetPresentation: 'shell detail' },
                })),
            })),
        };

        expect(readSessionTerminalWorkspace(persisted)).toEqual(canonical);
        expect(readSessionTerminalWorkspace(canonical)).toBe(canonical);
        expect(SessionTerminalWorkspaceV1Schema.safeParse(persisted).success).toBe(false);
        // Tolerance must not turn malformed known layout references into accepted state.
        expect(readSessionTerminalWorkspace({ ...persisted, activeTabId: 'missing-tab' }))
            .toBe(readSessionTerminalWorkspace(undefined));
    });

    it('removes only Details references to closed terminal members, including hidden Details', () => {
        const scopeId = 'session:terminal-details-close';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'openBottom', scopeId, tabId: 'terminal' });
        state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'open', terminal: { id: 'keep', target: { kind: 'workspace_shell' } } } });
        for (const id of ['embedded', 'keep']) state = appPaneReduce(state, { type: 'openDetailsTab', scopeId, tab: createTerminalTab({ key: `terminal:${id}`, cwd: '/repo' }), openAs: 'pinned' });
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId, tab: createFileTab('README.md'), openAs: 'pinned' });
        state = appPaneReduce(state, { type: 'closeDetails', scopeId });
        state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'close', terminalId: 'embedded' } });
        expect(getDetailsView(state, scopeId).tabs.map((tab) => tab.key)).toEqual(['terminal:keep', 'file:README.md']);
        expect(state.scopes[scopeId].details.isOpen).toBe(false);
    });
    it('admits another measured split without a terminal-count ceiling', () => {
        const scopeId = 'session:many-splits';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'openBottom', scopeId, tabId: 'terminal' });
        for (const id of ['second', 'third']) {
            state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'split', terminal: { id, target: { kind: 'workspace_shell' } }, availableWidthPx: 1000, minimumTerminalWidthPx: 320 } });
        }
        expect(state.scopes[scopeId].bottom.tabState.terminal).toMatchObject({ tabs: [{ terminals: [{ id: 'embedded' }, { id: 'second' }, { id: 'third' }] }] });
        state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'detach', terminalId: 'embedded', newTabId: 'detached-shell' } });
        expect(state.scopes[scopeId].bottom.tabState.terminal).toMatchObject({ activeTabId: 'detached-shell', tabs: [
            { id: 'embedded', terminals: [{ id: 'second' }, { id: 'third' }] },
            { id: 'detached-shell', terminals: [{ id: 'embedded' }] },
        ] });
    });
    it('refuses unmeasured or narrow terminal splits and preserves the sibling when closing a split member', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        const scopeId = 'session:terminal-split';
        state = appPaneReduce(state, { type: 'openBottom', scopeId, tabId: 'terminal' });
        const terminal = { id: 'split-shell', target: { kind: 'workspace_shell' as const } };
        const before = state;
        state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'split', terminal, availableWidthPx: 500, minimumTerminalWidthPx: 320 } });
        expect(state).toBe(before);
        state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'split', terminal, availableWidthPx: 1000, minimumTerminalWidthPx: 320 } });
        expect(state.scopes[scopeId].bottom.tabState.terminal).toMatchObject({ activeTabId: 'embedded', tabs: [{ terminals: [{ id: 'embedded' }, { id: 'split-shell' }] }] });
        state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'close', terminalId: 'split-shell' } });
        expect(state.scopes[scopeId].bottom.tabState.terminal).toMatchObject({ tabs: [{ focusedTerminalId: 'embedded', terminals: [{ id: 'embedded' }] }] });
    });

    it('retains separate shell and agent terminal tabs, a split and list preference through hide/reopen', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        const scopeId = 'session:address:home-a:session-a';
        state = appPaneReduce(state, { type: 'activateScope', scopeId });
        state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'open', terminal: { id: 'agent', target: { kind: 'session_attach' } } } });
        expect(state.scopes[scopeId]?.bottom.tabState.terminal).toMatchObject({ activeTabId: 'agent' });
        state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'split', terminal: { id: 'shell-2', target: { kind: 'workspace_shell' } }, availableWidthPx: 1200, minimumTerminalWidthPx: 320 } });
        state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'showList', showList: true } });
        const layout = state.scopes[scopeId].bottom.tabState.terminal;
        expect(layout).toMatchObject({ showList: true, tabs: [
            { id: 'embedded', terminals: [{ id: 'embedded', target: { kind: 'workspace_shell' } }] },
            { id: 'agent', focusedTerminalId: 'shell-2', terminals: [{ id: 'agent' }, { id: 'shell-2' }] },
        ] });
        state = appPaneReduce(state, { type: 'closeBottom', scopeId });
        state = appPaneReduce(state, { type: 'openBottom', scopeId, tabId: 'terminal' });
        expect(state.scopes[scopeId].bottom.tabState.terminal).toBe(layout);
        expect(state.scopes[scopeId].bottom.isOpen).toBe(true);
        expect(state.scopes['session:address:home-b:session-a']).toBeUndefined();
        state = appPaneReduce(state, { type: 'closeBottom', scopeId });
        state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'focus', terminalId: 'shell-2' } });
        expect(state.scopes[scopeId].bottom.isOpen).toBe(true);
    });

    it('does not close another bottom destination when the last hidden terminal view is closed', () => {
        const scopeId = 'session:hidden-terminal';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'openBottom', scopeId, tabId: 'files' });
        state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId, command: { type: 'close', terminalId: 'embedded' } });
        expect(state.scopes[scopeId].bottom).toMatchObject({ isOpen: true, activeTabId: 'files' });
    });

    it('creates and activates scopes, keeping an LRU order', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:2' });
        expect(state.activeScopeId).toBe('session:2');
        expect(state.scopeLru).toEqual(['session:2', 'session:1']);
    });

    it('releases the active scope only for the page that owned it, keeping its state', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, { type: 'openRight', scopeId: 'session:1', tabId: 'files' });
        // A page left behind (another page on screen now) no longer owns the active scope.
        state = appPaneReduce(state, { type: 'releaseScope', scopeId: 'session:1' });
        expect(state.activeScopeId).toBeNull();
        expect(state.scopes['session:1']?.right.isOpen).toBe(true);
        // A stale release from a page that is not the active one changes nothing.
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'app' });
        const before = state;
        state = appPaneReduce(state, { type: 'releaseScope', scopeId: 'session:1' });
        expect(state).toBe(before);
        expect(state.activeScopeId).toBe('app');
    });

    it('does not clear details tabs when closing the details pane', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('README.md'), openAs: 'pinned' });
        state = appPaneReduce(state, { type: 'closeDetails', scopeId: 'session:1' });
        expect(state.scopes['session:1']?.details.isOpen).toBe(false);
        expect(getDetailsView(state, 'session:1').tabs.map((t) => t.key)).toEqual(['file:README.md']);
    });

    it('supports preview-tab behavior (single preview slot) and pinning', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });

        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('a.txt'), openAs: 'preview' });
        expect(getDetailsView(state, 'session:1').tabs.map((t) => [t.key, t.isPreview, t.isPinned])).toEqual([
            ['file:a.txt', true, false],
        ]);

        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('b.txt'), openAs: 'preview' });
        expect(getDetailsView(state, 'session:1').tabs.map((t) => t.key)).toEqual(['file:b.txt']);
        expect(getDetailsView(state, 'session:1').tabs[0]?.isPreview).toBe(true);

        state = appPaneReduce(state, { type: 'pinDetailsTab', scopeId: 'session:1', tabKey: 'file:b.txt' });
        expect(getDetailsView(state, 'session:1').tabs.map((t) => [t.key, t.isPreview, t.isPinned])).toEqual([
            ['file:b.txt', false, true],
        ]);

        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('c.txt'), openAs: 'preview' });
        expect(getDetailsView(state, 'session:1').tabs.map((t) => [t.key, t.isPreview, t.isPinned])).toEqual([
            ['file:b.txt', false, true],
            ['file:c.txt', true, false],
        ]);

        // Opening an existing preview tab as pinned should pin it (no duplicates).
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('c.txt'), openAs: 'pinned' });
        expect(getDetailsView(state, 'session:1').tabs.map((t) => [t.key, t.isPreview, t.isPinned])).toEqual([
            ['file:b.txt', false, true],
            ['file:c.txt', false, true],
        ]);
    });

    it('supports unpinning a details tab back into the preview slot', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });

        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('a.txt'), openAs: 'pinned' });
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('b.txt'), openAs: 'preview' });
        expect(getDetailsView(state, 'session:1').tabs.map((t) => [t.key, t.isPreview, t.isPinned])).toEqual([
            ['file:a.txt', false, true],
            ['file:b.txt', true, false],
        ]);

        state = appPaneReduce(state, { type: 'unpinDetailsTab', scopeId: 'session:1', tabKey: 'file:a.txt' });

        // Unpinned tab becomes the sole preview; existing preview is removed.
        expect(getDetailsView(state, 'session:1').tabs.map((t) => [t.key, t.isPreview, t.isPinned])).toEqual([
            ['file:a.txt', true, false],
        ]);
        expect(getDetailsView(state, 'session:1').activeTabKey).toBe('file:a.txt');
    });

    it('refreshes an existing details tab resource when reopening the same keyed tab', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, {
            type: 'openDetailsTab',
            scopeId: 'session:1',
            tab: createTerminalTab({
                key: 'terminal:project:wr_1:terminal',
                cwd: '/repo/.worktrees/feature-a',
            }),
            openAs: 'pinned',
        });
        state = appPaneReduce(state, {
            type: 'setDetailsTabState',
            scopeId: 'session:1',
            tabKey: 'terminal:project:wr_1:terminal',
            nextState: { scrollbackCursor: 42 },
        });

        state = appPaneReduce(state, {
            type: 'openDetailsTab',
            scopeId: 'session:1',
            tab: createTerminalTab({
                key: 'terminal:project:wr_1:terminal',
                cwd: '/repo/.worktrees/feature-b',
            }),
            openAs: 'pinned',
        });

        const terminalTab = getDetailsView(state, 'session:1').tabs.find((tab) => tab.key === 'terminal:project:wr_1:terminal');
        expect(terminalTab).toMatchObject({
            isPinned: true,
            isPreview: false,
            resource: {
                kind: 'terminal',
                cwd: '/repo/.worktrees/feature-b',
            },
        });
        expect(state.scopes['session:1']?.details.tabState['terminal:project:wr_1:terminal']).toEqual({
            scrollbackCursor: 42,
        });
        expect(getDetailsView(state, 'session:1').activeTabKey).toBe('terminal:project:wr_1:terminal');
    });

    it('replaces a details tab in place while preserving tab-local state and group position', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, {
            type: 'openDetailsTab',
            scopeId: 'session:1',
            tab: createTerminalTab({
                key: 'terminal:project:wr_1:terminal',
                cwd: '/repo/.worktrees/feature-a',
            }),
            openAs: 'pinned',
        });
        state = appPaneReduce(state, {
            type: 'setDetailsTabState',
            scopeId: 'session:1',
            tabKey: 'terminal:project:wr_1:terminal',
            nextState: { scrollbackCursor: 42 },
        });

        state = appPaneReduce(state, {
            type: 'replaceDetailsTab',
            scopeId: 'session:1',
            tabKey: 'terminal:project:wr_1:terminal',
            tab: createTerminalTab({
                key: 'terminal:project:wr_1:terminal-retargeted',
                cwd: '/repo/.worktrees/feature-b',
            }),
            openAs: 'pinned',
        });

        const details = state.scopes['session:1']?.details;
        expect(details?.tabsByKey['terminal:project:wr_1:terminal']).toBeUndefined();
        expect(details?.tabState['terminal:project:wr_1:terminal']).toBeUndefined();
        expect(details?.tabsByKey['terminal:project:wr_1:terminal-retargeted']).toMatchObject({
            isPinned: true,
            isPreview: false,
            resource: {
                kind: 'terminal',
                cwd: '/repo/.worktrees/feature-b',
            },
        });
        expect(details?.tabState['terminal:project:wr_1:terminal-retargeted']).toEqual({
            scrollbackCursor: 42,
        });
        expect(getDetailsView(state, 'session:1').tabs.map((tab) => tab.key)).toEqual([
            'terminal:project:wr_1:terminal-retargeted',
        ]);
        expect(getDetailsView(state, 'session:1').activeTabKey).toBe('terminal:project:wr_1:terminal-retargeted');
    });

    it('replaces an active preview details tab without falling back to the pinned launchpad tab', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, {
            type: 'openDetailsTab',
            scopeId: 'session:1',
            tab: { key: 'browser:launchpad', kind: 'browser-view', title: 'Open Browser', resource: { kind: 'browser-view', mode: 'launchpad' } },
            openAs: 'pinned',
        });
        state = appPaneReduce(state, {
            type: 'openDetailsTab',
            scopeId: 'session:1',
            tab: { key: 'browser:view:preview', kind: 'browser-view', title: 'Session Inspector', resource: { kind: 'browser-view', target: 'preview' } },
            openAs: 'preview',
        });

        state = appPaneReduce(state, {
            type: 'replaceDetailsTab',
            scopeId: 'session:1',
            tabKey: 'browser:view:preview',
            tab: { key: 'browser:view:preview', kind: 'browser-view', title: 'example.com', resource: { kind: 'browser-view', target: 'external' } },
            openAs: 'preview',
        });

        expect(getDetailsView(state, 'session:1').tabs.map((tab) => [tab.key, tab.title, tab.isPreview, tab.isPinned])).toEqual([
            ['browser:launchpad', 'Open Browser', false, true],
            ['browser:view:preview', 'example.com', true, false],
        ]);
        expect(getDetailsView(state, 'session:1').activeTabKey).toBe('browser:view:preview');
    });

    it('supports split-capable details workspaces with focused groups', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('a.txt'), openAs: 'pinned' });

        state = appPaneReduce(state, {
            type: 'splitDetailsGroup',
            scopeId: 'session:1',
            axis: 'vertical',
        });

        expect(state.scopes['session:1']?.details.root).toEqual({
            kind: 'split',
            id: expect.any(String),
            axis: 'row',
            ratio: 0.5,
            first: {
                id: 'group:1',
                kind: 'leaf',
                leafKind: 'details-group',
                payload: { groupId: 'group:1' },
            },
            second: {
                id: 'group:2',
                kind: 'leaf',
                leafKind: 'details-group',
                payload: { groupId: 'group:2' },
            },
        });
        expect(state.scopes['session:1']?.details.focusedGroupId).toBe('group:2');
        expect(state.scopes['session:1']?.details.groupsById['group:1']?.tabKeys).toEqual(['file:a.txt']);
        expect(state.scopes['session:1']?.details.groupsById['group:2']?.tabKeys).toEqual([]);

        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('b.txt'), openAs: 'preview' });

        expect(state.scopes['session:1']?.details.groupsById['group:1']?.tabKeys).toEqual(['file:a.txt']);
        expect(state.scopes['session:1']?.details.groupsById['group:2']?.tabKeys).toEqual(['file:b.txt']);
        expect(state.scopes['session:1']?.details.tabsByKey['file:b.txt']).toMatchObject({
            isPinned: false,
            isPreview: true,
        });

        state = appPaneReduce(state, { type: 'setActiveDetailsTab', scopeId: 'session:1', tabKey: 'file:a.txt' });
        expect(state.scopes['session:1']?.details.focusedGroupId).toBe('group:1');
        expect(state.scopes['session:1']?.details.groupsById['group:1']?.activeTabKey).toBe('file:a.txt');

        state = appPaneReduce(state, { type: 'closeDetailsTab', scopeId: 'session:1', tabKey: 'file:b.txt' });
        expect(state.scopes['session:1']?.details.root).toEqual({
            id: 'group:1',
            kind: 'leaf',
            leafKind: 'details-group',
            payload: { groupId: 'group:1' },
        });
        expect(state.scopes['session:1']?.details.focusedGroupId).toBe('group:1');
        expect(state.scopes['session:1']?.details.groupsById['group:2']).toBeUndefined();
    });

    it('opens a qualified details overlay above the retained workspace and restores its prior focus/maximize state on close', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('a.txt'), openAs: 'pinned' });
        state = appPaneReduce(state, {
            type: 'splitDetailsGroup',
            scopeId: 'session:1',
            axis: 'vertical',
        });
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('b.txt'), openAs: 'pinned' });
        state = appPaneReduce(state, { type: 'setActiveDetailsTab', scopeId: 'session:1', tabKey: 'file:a.txt' });
        state = appPaneReduce(state, { type: 'setMaximizedDetailsGroup', scopeId: 'session:1', groupId: 'group:1' });

        const rootBeforeOverlay = state.scopes['session:1']?.details.root;
        state = appPaneReduce(state, {
            type: 'openDetailsOverlay',
            scopeId: 'session:1',
            destination: {
                pluginId: 'acme.review',
                localId: 'activity-log',
            },
            instanceKey: 'activity:run-1',
        });

        expect(state.scopes['session:1']?.details).toMatchObject({
            isOpen: true,
            overlay: {
                destination: { pluginId: 'acme.review', localId: 'activity-log' },
                instanceKey: 'activity:run-1',
                returnFocusedGroupId: 'group:1',
                returnMaximizedGroupId: 'group:1',
                returnIsOpen: true,
            },
            root: rootBeforeOverlay,
        });
        expect(state.scopes['session:1']?.details.groupsById['group:1']?.tabKeys).toEqual(['file:a.txt']);
        expect(state.scopes['session:1']?.details.groupsById['group:2']?.tabKeys).toEqual(['file:b.txt']);

        state = appPaneReduce(state, { type: 'closeDetailsOverlay', scopeId: 'session:1' });
        expect(state.scopes['session:1']?.details).toMatchObject({
            isOpen: true,
            overlay: null,
            focusedGroupId: 'group:1',
            maximizedGroupId: 'group:1',
            root: rootBeforeOverlay,
        });
    });

    it('restores an overlay return group before a full details close', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('a.txt'), openAs: 'pinned' });
        state = appPaneReduce(state, {
            type: 'splitDetailsGroup',
            scopeId: 'session:1',
            axis: 'vertical',
        });
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('b.txt'), openAs: 'pinned' });
        state = appPaneReduce(state, { type: 'setActiveDetailsTab', scopeId: 'session:1', tabKey: 'file:a.txt' });
        state = appPaneReduce(state, { type: 'setMaximizedDetailsGroup', scopeId: 'session:1', groupId: 'group:1' });
        state = appPaneReduce(state, {
            type: 'openDetailsOverlay',
            scopeId: 'session:1',
            destination: {
                pluginId: 'acme.review',
                localId: 'activity-log',
            },
        });

        // A full-bleed plugin can open an existing Details tab through the
        // canonical host handler while the overlay is retained. That changes
        // the hidden workspace's current focus, but it must not replace the
        // overlay's captured Back/return destination.
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('b.txt'), openAs: 'pinned' });
        state = appPaneReduce(state, { type: 'setMaximizedDetailsGroup', scopeId: 'session:1', groupId: 'group:2' });

        state = appPaneReduce(state, { type: 'closeDetails', scopeId: 'session:1' });

        expect(state.scopes['session:1']?.details).toMatchObject({
            isOpen: false,
            overlay: null,
            focusedGroupId: 'group:1',
            maximizedGroupId: 'group:1',
        });
        expect(state.scopes['session:1']?.details.groupsById['group:1']?.tabKeys).toEqual(['file:a.txt']);
        expect(state.scopes['session:1']?.details.groupsById['group:2']?.tabKeys).toEqual(['file:b.txt']);
    });

    it('preserves requested split placement for details groups', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('a.txt'), openAs: 'pinned' });

        const splitBeforeAction = {
            type: 'splitDetailsGroup' as const,
            scopeId: 'session:1',
            axis: 'vertical' as const,
            placement: 'before' as const,
        };

        state = appPaneReduce(state, splitBeforeAction);

        expect(state.scopes['session:1']?.details.root).toEqual({
            kind: 'split',
            id: expect.any(String),
            axis: 'row',
            ratio: 0.5,
            first: {
                id: 'group:2',
                kind: 'leaf',
                leafKind: 'details-group',
                payload: { groupId: 'group:2' },
            },
            second: {
                id: 'group:1',
                kind: 'leaf',
                leafKind: 'details-group',
                payload: { groupId: 'group:1' },
            },
        });
        expect(state.scopes['session:1']?.details.focusedGroupId).toBe('group:2');
    });

    it('retains each main column hide preference across navigation and pane closure', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'app' });
        state = appPaneReduce(state, { type: 'setMainHidden', scopeId: 'app', hidden: true });
        expect(state.scopes.app.mainHidden).toBe(true);
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'workflow:1' });
        expect(state.scopes['workflow:1'].mainHidden).toBe(false);
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'app' });
        state = appPaneReduce(state, { type: 'openRight', scopeId: 'app' });
        state = appPaneReduce(state, { type: 'closeRight', scopeId: 'app' });
        // The host sees route-owned details and reconciles availability; the reducer cannot.
        expect(state.scopes.app.mainHidden).toBe(true);
        state = appPaneReduce(state, { type: 'setMainHidden', scopeId: 'app', hidden: false });
        expect(state.scopes.app.mainHidden).toBe(false);
        expect(appPaneReduce(state, { type: 'setMainHidden', scopeId: 'app', hidden: false })).toBe(state);
    });

    it('keeps the main hide preference across details workspace changes', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('a.txt'), openAs: 'pinned' });
        state = appPaneReduce(state, { type: 'setMainHidden', scopeId: 'session:1', hidden: true });

        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('b.txt'), openAs: 'pinned' });
        expect(state.scopes['session:1'].mainHidden).toBe(true);

        state = appPaneReduce(state, { type: 'setActiveDetailsTab', scopeId: 'session:1', tabKey: 'file:a.txt' });
        expect(state.scopes['session:1'].mainHidden).toBe(true);

        state = appPaneReduce(state, { type: 'pinDetailsTab', scopeId: 'session:1', tabKey: 'file:a.txt' });
        expect(state.scopes['session:1'].mainHidden).toBe(true);

        state = appPaneReduce(state, { type: 'unpinDetailsTab', scopeId: 'session:1', tabKey: 'file:a.txt' });
        expect(state.scopes['session:1'].mainHidden).toBe(true);

        state = appPaneReduce(state, { type: 'splitDetailsGroup', scopeId: 'session:1', axis: 'vertical' });
        expect(state.scopes['session:1'].mainHidden).toBe(true);

        const splitRoot = state.scopes['session:1']?.details.root;
        if (!splitRoot || splitRoot.kind !== 'split') {
            throw new Error('Expected details workspace to be split');
        }

        state = appPaneReduce(state, { type: 'setDetailsSplitRatio', scopeId: 'session:1', splitId: splitRoot.id, ratio: 0.35 });
        expect(state.scopes['session:1'].mainHidden).toBe(true);

        state = appPaneReduce(state, { type: 'moveDetailsTabToGroup', scopeId: 'session:1', tabKey: 'file:a.txt', targetGroupId: 'group:2' });
        expect(state.scopes['session:1'].mainHidden).toBe(true);

        state = appPaneReduce(state, { type: 'focusDetailsGroup', scopeId: 'session:1', groupId: 'group:2' });
        expect(state.scopes['session:1'].mainHidden).toBe(true);

        state = appPaneReduce(state, { type: 'setMaximizedDetailsGroup', scopeId: 'session:1', groupId: 'group:2' });
        expect(state.scopes['session:1'].mainHidden).toBe(true);
    });

    it('reveals a reopened commit across split groups and keeps its own group maximized on reopen', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        const scopeId = 'project:repo';
        const commit = createProjectCommitDetailsTab('0123456789abcdef')!;
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId, tab: commit, openAs: 'preview' });
        state = appPaneReduce(state, { type: 'splitDetailsGroup', scopeId, axis: 'vertical' });
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId, tab: createFileTab('sibling.txt'), openAs: 'pinned' });
        state = appPaneReduce(state, { type: 'setMaximizedDetailsGroup', scopeId, groupId: 'group:2' });

        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId, tab: commit, openAs: 'preview' });
        const reopened = buildDetailsWorkspaceStateView(state.scopes[scopeId].details);
        expect(reopened).toMatchObject({ maximizedGroupId: null, focusedGroupId: 'group:1', activeTabKey: commit.key });
        expect(reopened.groups.flatMap(group => group.tabKeys).filter(key => key === commit.key)).toEqual([commit.key]);

        state = appPaneReduce(state, { type: 'setMaximizedDetailsGroup', scopeId, groupId: 'group:1' });
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId, tab: commit, openAs: 'pinned' });
        expect(buildDetailsWorkspaceStateView(state.scopes[scopeId].details)).toMatchObject({
            maximizedGroupId: 'group:1', activeTabKey: commit.key, tabs: [{ ...commit, isPinned: true, isPreview: false }],
        });
    });

    it('retains the main hide preference when navigation activates a different scope', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, { type: 'openRight', scopeId: 'session:1', tabId: 'files' });
        state = appPaneReduce(state, { type: 'setMainHidden', scopeId: 'session:1', hidden: true });

        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:2' });

        expect(state.scopes['session:1']?.mainHidden).toBe(true);
    });

    it('leaves neighbour reconciliation to the host that can see route-owned details', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, { type: 'openRight', scopeId: 'session:1', tabId: 'files' });
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('a.txt'), openAs: 'pinned' });
        state = appPaneReduce(state, { type: 'setMainHidden', scopeId: 'session:1', hidden: true });

        state = appPaneReduce(state, { type: 'closeDetailsTab', scopeId: 'session:1', tabKey: 'file:a.txt' });
        expect(state.scopes['session:1'].mainHidden).toBe(true);

        state = appPaneReduce(state, { type: 'closeRight', scopeId: 'session:1' });
        expect(state.scopes['session:1']?.mainHidden).toBe(true);
    });

    it('evicts a hidden main preference with its scope', () => {
        let state = createAppPaneState({ maxScopesInMemory: 2 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, { type: 'openRight', scopeId: 'session:1', tabId: 'files' });
        state = appPaneReduce(state, { type: 'setMainHidden', scopeId: 'session:1', hidden: true });

        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:2' });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:3' });

        expect(state.scopes['session:1']).toBeUndefined();
    });

    it('evicts least-recently-used scopes beyond the max', () => {
        let state = createAppPaneState({ maxScopesInMemory: 2 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('a.txt'), openAs: 'pinned' });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:2' });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:3' });

        expect(Object.keys(state.scopes).sort()).toEqual(['session:2', 'session:3']);
        expect(state.scopes['session:1']).toBeUndefined();
    });

    it.each(['cold', 'late'] as const)('retains more Shell inventories than the pane budget through %s hydration, until their last member closes', hydration => {
        const maxScopesInMemory = 12;
        const inventoryScopeIds = Array.from({ length: maxScopesInMemory + 1 }, (_, index) => `session:retained-shell-${index}`);
        let retained = createAppPaneState({ maxScopesInMemory });
        for (const scopeId of inventoryScopeIds) {
            retained = appPaneReduce(retained, { type: 'setBottomTabState', scopeId, tabId: 'terminal', nextState: EMPTY_TERMINAL_WORKSPACE });
            retained = appPaneReduce(retained, { type: 'terminalWorkspace', scopeId, command: { type: 'open',
                terminal: { id: scopeId, target: { kind: 'workspace_shell' } },
            } });
            retained = appPaneReduce(retained, { type: 'hideTerminalWorkspace', scopeId });
        }
        let state = hydration === 'cold'
            ? createAppPaneState({ maxScopesInMemory, persistedScopes: retained.scopes })
            : appPaneReduce(createAppPaneState({ maxScopesInMemory }), { type: 'mergePersistedScopes', scopes: retained.scopes });
        for (const scopeId of inventoryScopeIds) state = appPaneReduce(state, { type: 'activateScope', scopeId });
        for (let index = 0; index <= maxScopesInMemory; index += 1) {
            state = appPaneReduce(state, { type: 'activateScope', scopeId: `session:ordinary-${index}` });
        }
        for (const scopeId of inventoryScopeIds) {
            expect(state.scopes[scopeId]?.bottom.tabState.terminal).toEqual(retained.scopes[scopeId].bottom.tabState.terminal);
        }
        expect(Object.keys(state.scopes)).toHaveLength(inventoryScopeIds.length + maxScopesInMemory);
        expect(state.scopes['session:ordinary-0']).toBeUndefined();

        const closedScope = inventoryScopeIds[0];
        state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId: closedScope, command: { type: 'close', terminalId: closedScope } });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:ordinary-after-close' });
        expect(state.scopes[closedScope]).toBeUndefined();
        expect(Object.keys(state.scopes)).toHaveLength(inventoryScopeIds.length - 1 + maxScopesInMemory);
    });

    it('retains right tab state across open/close cycles', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, { type: 'openRight', scopeId: 'session:1', tabId: 'git' });
        state = appPaneReduce(state, {
            type: 'setRightTabState',
            scopeId: 'session:1',
            tabId: 'git',
            nextState: { commitMessageDraft: 'wip: draft' },
        });
        state = appPaneReduce(state, { type: 'closeRight', scopeId: 'session:1' });
        state = appPaneReduce(state, { type: 'openRight', scopeId: 'session:1', tabId: 'git' });

        expect(state.scopes['session:1']?.right.tabState.git).toEqual({ commitMessageDraft: 'wip: draft' });
    });

    it('keeps the incumbent right-tab selection while a qualified plugin pane destination is selected', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, { type: 'openRight', scopeId: 'session:1', tabId: 'git' });

        state = appPaneReduce(state, {
            type: 'selectRightDestination',
            scopeId: 'session:1',
            destination: {
                kind: 'plugin',
                destination: { pluginId: 'acme.review', localId: 'review' },
                instanceKey: 'selected-review',
            },
        });

        expect(state.scopes['session:1']?.right).toEqual(expect.objectContaining({
            isOpen: true,
            // The legacy tab is the return selection; a plugin pane must not
            // replace it with a lossy local id.
            activeTabId: 'git',
            selectedDestination: {
                kind: 'plugin',
                destination: { pluginId: 'acme.review', localId: 'review' },
                instanceKey: 'selected-review',
            },
        }));
        expect(state.scopes['session:1']?.right.selectedDestination).not.toHaveProperty('input');
    });

    it('treats repeated right tab state writes with the same serializable value as a no-op', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, { type: 'openRight', scopeId: 'session:1', tabId: 'git' });
        state = appPaneReduce(state, {
            type: 'setRightTabState',
            scopeId: 'session:1',
            tabId: 'git',
            nextState: { activeSubTabId: 'commit', commitMessageDraft: 'wip: draft' },
        });

        const repeated = appPaneReduce(state, {
            type: 'setRightTabState',
            scopeId: 'session:1',
            tabId: 'git',
            nextState: { activeSubTabId: 'commit', commitMessageDraft: 'wip: draft' },
        });

        expect(repeated).toBe(state);
    });

    it('does not treat inherited prototype entries as existing right or bottom tab state', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });

        state = appPaneReduce(state, {
            type: 'setRightTabState',
            scopeId: 'session:1',
            tabId: '__proto__',
            nextState: Object.prototype,
        });
        state = appPaneReduce(state, {
            type: 'setBottomTabState',
            scopeId: 'session:1',
            tabId: 'constructor',
            nextState: Object,
        });

        expect(Object.prototype.hasOwnProperty.call(state.scopes['session:1']?.right.tabState, '__proto__')).toBe(true);
        expect(Object.prototype.hasOwnProperty.call(state.scopes['session:1']?.bottom.tabState, 'constructor')).toBe(true);
    });

    it('treats reopening the same right tab as a no-op', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, { type: 'openRight', scopeId: 'session:1', tabId: 'files' });

        const reopened = appPaneReduce(state, { type: 'openRight', scopeId: 'session:1', tabId: 'files' });

        expect(reopened).toBe(state);
    });

    it('treats reopening the same active pinned details tab as a no-op', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        const tab = createTerminalTab({
            key: 'terminal:project:wr_1:terminal',
            cwd: '/repo',
        });
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab, openAs: 'pinned' });

        const reopened = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab, openAs: 'pinned' });

        expect(reopened).toBe(state);
    });

    it('treats repeated details tab state writes with the same serializable value as a no-op', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, {
            type: 'openDetailsTab',
            scopeId: 'session:1',
            tab: createTerminalTab({
                key: 'terminal:project:wr_1:terminal',
                cwd: '/repo',
            }),
            openAs: 'pinned',
        });
        state = appPaneReduce(state, {
            type: 'setDetailsTabState',
            scopeId: 'session:1',
            tabKey: 'terminal:project:wr_1:terminal',
            nextState: { panel: { scrollbackCursor: 42 }, history: ['echo hello'] },
        });

        const repeated = appPaneReduce(state, {
            type: 'setDetailsTabState',
            scopeId: 'session:1',
            tabKey: 'terminal:project:wr_1:terminal',
            nextState: { panel: { scrollbackCursor: 42 }, history: ['echo hello'] },
        });

        expect(repeated).toBe(state);
    });

    it('merges independent review presentation patches against current pane state without opening Details', () => {
        const scopeId = 'project:review';
        const tabKey = 'scmReview:working';
        let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'activateScope', scopeId });
        state = appPaneReduce(state, { type: 'setDetailsTabState', scopeId, tabKey, nextState: { scrollTop: 42 } });
        // Both mounted review writers issue patches in one event, before either receives a render.
        state = appPaneReduce(state, { type: 'patchDetailsTabState', scopeId, tabKey, patch: { reviewRunIds: ['run-1'] } });
        state = appPaneReduce(state, { type: 'patchDetailsTabState', scopeId, tabKey, patch: { workspaceReviewTarget: { view: 'walkthrough' } } });
        expect(state.scopes[scopeId].details.tabState[tabKey]).toEqual({ scrollTop: 42, reviewRunIds: ['run-1'], workspaceReviewTarget: { view: 'walkthrough' } });
        expect(state.scopes[scopeId].details.isOpen).toBe(false);
        expect(Object.keys(state.scopes[scopeId].details.tabsByKey)).toEqual([]);
        const previous = state;
        state = appPaneReduce(state, { type: 'patchDetailsTabState', scopeId, tabKey, patch: { reviewRunIds: ['run-1'] } });
        expect(state).toBe(previous);
    });

    it('retains bottom tab state across open/close cycles', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });

        state = appPaneReduce(state, { type: 'openBottom', scopeId: 'session:1', tabId: 'terminal' });

        state = appPaneReduce(state, { type: 'setBottomTabState', scopeId: 'session:1', tabId: 'terminal', nextState: { history: ['echo hello'] } });

        state = appPaneReduce(state, { type: 'closeBottom', scopeId: 'session:1' });
        state = appPaneReduce(state, { type: 'openBottom', scopeId: 'session:1', tabId: 'terminal' });

        expect(state.scopes['session:1']?.bottom.tabState.terminal).toEqual({ history: ['echo hello'] });
    });

    it('treats repeated bottom tab state writes with the same serializable value as a no-op', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, { type: 'openBottom', scopeId: 'session:1', tabId: 'terminal' });
        state = appPaneReduce(state, {
            type: 'setBottomTabState',
            scopeId: 'session:1',
            tabId: 'terminal',
            nextState: { history: ['echo hello'] },
        });

        const repeated = appPaneReduce(state, {
            type: 'setBottomTabState',
            scopeId: 'session:1',
            tabId: 'terminal',
            nextState: { history: ['echo hello'] },
        });

        expect(repeated).toBe(state);
    });

    it('ignores semantically identical persisted empty scopes when merging after activation', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });

        const merged = appPaneReduce(state, {
            type: 'mergePersistedScopes',
            scopes: {
                'session:1': {
                    mainHidden: false,
                    right: { isOpen: false, activeTabId: null, selectedDestination: null, tabState: {} },
                    details: {
                        isOpen: false,
                        tabState: {},
                        tabsByKey: {},
                        groupsById: {},
                        root: null,
                        focusedGroupId: null,
                        maximizedGroupId: null,
                        nextGroupOrdinal: 1,
                        overlay: null,
                    },
                    bottom: { isOpen: false, activeTabId: null, selectedDestination: null, tabState: {} },
                },
            },
        });

        expect(merged).toBe(state);
    });

    it('remembers which region opened Details, and keeps it when Details opens its own tabs', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'session:1' });
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('a.txt'), openAs: 'pinned', origin: 'side' });
        expect(state.scopes['session:1']?.details.openedFrom).toBe('side');
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('b.txt'), openAs: 'pinned', origin: 'details' });
        expect(state.scopes['session:1']?.details.openedFrom).toBe('side');
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'session:1', tab: createFileTab('c.txt'), openAs: 'pinned', origin: 'main' });
        expect(state.scopes['session:1']?.details.openedFrom).toBe('main');
    });

    it('records where a file was opened from when the open travels through the route (the shared opener)', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'project:1' });
        state = appPaneReduce(state, { type: 'recordDetailsOpener', scopeId: 'project:1', origin: 'main' });
        // The route admission opens the tab without a region; the recorded opener stands.
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'project:1', tab: createFileTab('a.ts'), openAs: 'preview' });
        expect(state.scopes['project:1']?.details.openedFrom).toBe('main');
        // A scope that is not mounted is not created by a stray record.
        const unchanged = appPaneReduce(state, { type: 'recordDetailsOpener', scopeId: 'project:other', origin: 'side' });
        expect(unchanged).toBe(state);
    });

    it('unfolds the side column when it is opened after Details opened from main (Find references)', () => {
        let state = createAppPaneState({ maxScopesInMemory: 3 });
        state = appPaneReduce(state, { type: 'activateScope', scopeId: 'project:1' });
        state = appPaneReduce(state, { type: 'openRight', scopeId: 'project:1', tabId: 'references' });
        state = appPaneReduce(state, { type: 'openDetailsTab', scopeId: 'project:1', tab: createFileTab('a.ts'), openAs: 'pinned', origin: 'main' });
        expect(state.scopes['project:1']?.details.openedFrom).toBe('main');
        // Already open on that tab but folded to its rail: asking for it again shows it.
        state = appPaneReduce(state, { type: 'openRight', scopeId: 'project:1', tabId: 'references' });
        expect(state.scopes['project:1']?.details.openedFrom).toBeUndefined();
        expect(Object.keys(state.scopes['project:1']?.details.tabsByKey ?? {})).toEqual(['file:a.ts']);
    });
});
