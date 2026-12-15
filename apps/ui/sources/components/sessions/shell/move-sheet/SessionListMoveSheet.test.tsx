import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { invokeTestInstanceHandler, renderScreen } from '@/dev/testkit';
import { flattenTestStyle } from '@/dev/testkit/harness/popoverHarness';
import { createEntityDragDropRuntime } from '@/components/ui/treeDragDrop';
import { SessionListMoveSheet } from './SessionListMoveSheet';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

describe('SessionListMoveSheet runtime destinations', () => {
    it('holds the open sheet at its measured height while search hides and restores destinations', async () => {
        const runtime = createEntityDragDropRuntime();
        const scope = { serverId: 'home', accountId: 'account' };
        runtime.registerSource({ id: 'source', scope, isCurrent: () => true,
            getItem: () => ({ kind: 'session-folder', scope, folderId: 'source-folder' }) });
        const folders = ['Release', 'Follow-ups'];
        runtime.registerTarget({ id: 'tree', scope, acceptedKinds: ['session-folder'], getBounds: () => null,
            listDestinations: () => folders.map(folderId => ({ destination: { folderId }, label: folderId })),
            resolve: () => ({ status: 'allowed', effect: { actionId: 'session.folders.update', input: {},
                preview: { verb: 'Move', target: 'Folder' } } }),
            execute: async () => ({ status: 'applied' }) });
        const screen = await renderScreen(<SessionListMoveSheet sourceLabel="Hotfixes" runtime={runtime} sourceId="source"
            onCancel={vi.fn()} folderChoices={{ serverId: 'home', projectTitle: null, currentSectionIds: [null], canCreate: false,
                sections: folders.map(name => ({ address: { serverId: 'home', sectionId: name }, sortKey: null,
                    display: { status: 'available', value: { name, icon: null } } })),
                readDestination: entry => ({ folderId: (entry.destination as { folderId: string }).folderId }) }} />);

        vi.useFakeTimers();
        try {
            const sheet = () => screen.findByTestId('session-list-move-sheet');
            const input = 'session-list-move-sheet:header:input';
            const measureSheet = (height: number) => act(() => {
                invokeTestInstanceHandler(sheet(), 'onLayout', { nativeEvent: { layout: { x: 0, y: 0, width: 480, height } } });
            });
            expect(screen.getTextContent()).toContain('Follow-ups');
            measureSheet(240);
            await act(async () => screen.changeTextByTestId(input, 'Release'));
            expect(screen.getTextContent()).toContain('Release');
            expect(screen.getTextContent()).not.toContain('Follow-ups');
            measureSheet(120);
            await act(async () => vi.runOnlyPendingTimers());
            expect(flattenTestStyle(sheet()?.props.style).minHeight).toBe(240);

            await act(async () => screen.changeTextByTestId(input, ''));
            expect(screen.getTextContent()).toContain('Follow-ups');
            expect(flattenTestStyle(sheet()?.props.style).minHeight).toBe(240);
        } finally {
            vi.useRealTimers();
            await screen.unmount();
        }
    });

    it('shows the shared Folder tree for a staged folder move and executes the real admitted destination', async () => {
        const runtime = createEntityDragDropRuntime();
        const scope = { serverId: 'home', accountId: 'account' };
        runtime.registerSource({ id: 'source', scope, isCurrent: () => true,
            getItem: () => ({ kind: 'session-folder', scope, folderId: 'source-folder' }) });
        const destination = { instructionKind: 'nest-into', targetRowId: 'release' };
        const execute = vi.fn(async () => ({ status: 'applied' as const }));
        runtime.registerTarget({ id: 'tree', scope, acceptedKinds: ['session-folder'], getBounds: () => null,
            listDestinations: () => [{ destination, label: 'Move into Release' }],
            resolve: () => ({ status: 'allowed', effect: { actionId: 'session.folders.update', input: { parentId: 'release' },
                preview: { verb: 'Move into Release', target: 'Release' } } }), execute });
        const screen = await renderScreen(<SessionListMoveSheet sourceLabel="Hotfixes" runtime={runtime} sourceId="source" onCancel={vi.fn()}
            folderChoices={{ serverId: 'home', projectTitle: null, currentSectionIds: [null], canCreate: false,
                sections: [{ address: { serverId: 'home', sectionId: 'release' }, sortKey: null,
                    display: { status: 'available', value: { name: 'Release', icon: null } } }],
                readDestination: entry => entry.targetId === 'tree' ? { folderId: 'release' } : null }} />);
        const content = screen.getTextContent();
        expect(content).toContain('Sections');
        expect(screen.findByTestId('session-list-move-sheet:root:option:session.section.move:project')?.props.accessibilityState)
            .toMatchObject({ disabled: true });
        expect(content).not.toContain('Move into Release');
        await screen.pressByTestIdAsync('session-list-move-sheet:root:option:session.section.move:section:release');
        expect(execute).toHaveBeenCalledOnce();
        expect(runtime.getSnapshot().outcome).toEqual({ status: 'applied' });
        await screen.unmount();
    });

    it('opens ready to type on a desktop', async () => {
        const runtime = createEntityDragDropRuntime();
        const scope = { serverId: 'home', accountId: 'account' };
        runtime.registerSource({ id: 'source', scope, isCurrent: () => true,
            getItem: () => ({ kind: 'session-folder', scope, folderId: 'source-folder' }) });
        const focus = vi.fn();
        const screen = await renderScreen(<SessionListMoveSheet sourceLabel="Hotfixes" runtime={runtime} sourceId="source" onCancel={vi.fn()}
            folderChoices={{ serverId: 'home', projectTitle: null, currentSectionIds: [null], canCreate: false, sections: [], readDestination: () => null }} />,
        { createNodeMock: element => element.type === 'TextInput'
            ? { focus, addEventListener: () => {}, removeEventListener: () => {} } : {} });
        expect(focus).toHaveBeenCalled();
        await screen.unmount();
    });

    it('retires an open chooser when its canonical carry is cancelled externally', async () => {
        const runtime = createEntityDragDropRuntime();
        const scope = { serverId: 'home', accountId: 'account' };
        runtime.registerSource({ id: 'source', scope, getItem: () => ({ kind: 'session', scope,
            address: { serverId: 'home', sessionId: 'session' } }), isCurrent: () => true });
        const onCancel = vi.fn();
        const screen = await renderScreen(<SessionListMoveSheet sourceLabel="Session" runtime={runtime} sourceId="source" onCancel={onCancel} />);
        expect(onCancel).not.toHaveBeenCalled();
        await act(async () => runtime.cancel('account-retired'));
        expect(onCancel).toHaveBeenCalledOnce();
        await screen.unmount();
    });
    it('offers a mounted pane and its refusal, then executes the selected destination through the owner', async () => {
        const runtime = createEntityDragDropRuntime();
        const scope = { serverId: 'home', accountId: 'account' };
        const item = { kind: 'session', scope, address: { serverId: 'home', sessionId: 'session' } } as const;
        runtime.registerSource({ id: 'source', scope, getItem: () => item, isCurrent: () => true });
        let opened = false;
        runtime.registerTarget({ id: 'pane', scope, acceptedKinds: ['session'], getBounds: () => null,
            listDestinations: () => [{ destination: { zone: 'center' }, label: 'Open in pane' }],
            resolve: () => ({ status: 'allowed', effect: { actionId: 'workspace.tabs.open', input: {}, preview: { verb: 'Open', target: 'Pane' } } }),
            execute: async () => { opened = true; return { status: 'applied' }; } });
        runtime.registerTarget({ id: 'workflow', scope, acceptedKinds: ['session'], getBounds: () => null,
            listDestinations: () => [{ destination: null, label: 'Bind conversation' }],
            resolve: () => ({ status: 'refused', reason: { code: 'where-machine', message: 'Choose the matching machine' } }),
            execute: async () => { throw new Error('A refused destination cannot dispatch'); } });
        const screen = await renderScreen(<SessionListMoveSheet sourceLabel="Session" runtime={runtime} sourceId="source" onCancel={vi.fn()} />);
        const refused = screen.findByTestId('session-list-move-sheet:root:option:1');
        expect(refused?.props.disabled).toBe(true);
        await act(async () => { invokeTestInstanceHandler(refused, 'onPress'); });
        expect(opened).toBe(false);
        await act(async () => { invokeTestInstanceHandler(screen.findByTestId('session-list-move-sheet:root:option:0'), 'onPress'); });
        expect(opened).toBe(true);
        expect(runtime.getSnapshot().outcome).toEqual({ status: 'applied' });
        await screen.unmount();
    });
    it('limits Move to section to the list\'s own destinations, leaving pane placements out', async () => {
        const runtime = createEntityDragDropRuntime();
        const scope = { serverId: 'home', accountId: 'account' };
        const item = { kind: 'session', scope, address: { serverId: 'home', sessionId: 'session' } } as const;
        runtime.registerSource({ id: 'source', scope, getItem: () => item, isCurrent: () => true });
        const allowed = () => ({ status: 'allowed' as const, effect: { actionId: 'session.folder.set', input: {}, preview: { verb: 'Move', target: 'Section' } } });
        runtime.registerTarget({ id: 'pane', scope, acceptedKinds: ['session'], getBounds: () => null,
            listDestinations: () => [{ destination: { zone: 'center' }, label: 'Open here as a tab' }],
            resolve: allowed, execute: async () => ({ status: 'applied' }) });
        runtime.registerTarget({ id: 'session-list', scope, acceptedKinds: ['session'], getBounds: () => null,
            listDestinations: () => [{ destination: { folderId: 'launch' }, label: 'Launch 0.3' }],
            resolve: allowed, execute: async () => ({ status: 'applied' }) });
        const screen = await renderScreen(<SessionListMoveSheet sourceLabel="Session" runtime={runtime} sourceId="source"
            includeDestination={(entry) => entry.targetId === 'session-list'} onCancel={vi.fn()} />);
        expect(screen.getTextContent()).toContain('Launch 0.3');
        expect(screen.getTextContent()).not.toContain('Open here as a tab');
        await screen.unmount();
    });
});
