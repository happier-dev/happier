// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';

// The primary pointer is a finger: Organize exists and headings and rows carry by their grips.
vi.hoisted(() => vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: coarse)' || query === '(hover: none)',
    media: query, addEventListener: () => {}, removeEventListener: () => {},
})));
installSessionShellCommonModuleMocks({ reactNative: () => vi.importActual('react-native-web') });
vi.mock('react-native-reanimated', async () => {
    const { View, ScrollView, Text } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
// The gesture runtime is native; its detector draws no box of its own.
vi.mock('react-native-gesture-handler', async () => ({
    ...(await import('@/dev/testkit/mocks/gestureHandler')).createGestureHandlerMock(),
    GestureDetector: (props: { children?: React.ReactNode }) => props.children,
}));

const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
vi.doUnmock('@/agents/registry/registryUiBehavior');
vi.doUnmock('@/hooks/session/useDraft');

const { createSessionFixture } = await import('@/dev/testkit');
const { Gesture } = await import('react-native-gesture-handler');
const { createModelBackedSessionItemTestComponent } = await import('./sessionItemRowViewModelTestFixture');
const { SessionItem } = await import('./SessionItem');
const { SessionListHeaderItem } = await import('./sessionListHeaderItem');
const { SessionListOrganizeModeProvider, useSessionListOrganizeMode } = await import('./organize/SessionListOrganizeMode');
const { buildSessionSectionGroupKey } = await import('@/sync/domains/session/organization/sections');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { storage } = await import('@/sync/domains/state/storage');
const Row = createModelBackedSessionItemTestComponent(SessionItem);

const ignore = () => {};

function EnterOrganize() {
    const { enter } = useSessionListOrganizeMode();
    React.useEffect(() => enter(), [enter]);
    return null;
}

it('stands every Organize grip in one column, level with the title of its own heading or row', async () => {
    installWebLayoutBridge();
    const previous = storage.getState();
    await home.reset();
    const serverId = await home.addHome({ name: 'Organize Home', serverUrl: 'https://organize-grips.test', accountId: 'u1' });
    const scope = { serverId, machineId: 'machine_a', rootPath: '/repo' };
    const workspace = { t: 'workspaceScope' as const, ...scope };
    const header = (title: string, headerKind: 'folder' | 'project', folderId?: string) => ({
        type: 'header' as const, title, headerKind, groupKey: `${headerKind}:${title}`, serverId, workspaceKey: 'workspace_a',
        workspace, workspaceScopeHint: scope, ...(folderId ? { folderId } : {}),
    });
    const headers = [header('Reviews', 'folder', 'reviews'), header('Planning', 'project'),
        { ...header('Spikes', 'folder', 'spikes'), folderDepth: 1 }];
    // Reviews and Spikes hold nothing, so each draws its hint under the label.
    const facts = new Map(['reviews', 'spikes'].map(sectionId => [
        buildSessionSectionGroupKey({ serverId, sectionId }), { icon: null, memberCount: 0 }]));
    const overlayShared = { overlayVisible: { value: 0 }, overlayKind: { value: 0 }, overlayTop: { value: 0 },
        overlayHeight: { value: 0 }, overlayLeft: { value: 0 }, overlayRight: { value: 0 }, overlayDepth: { value: 0 } } as never;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(
            <InjectedAuthProvider credentials={{ token: 'organize-grips' }}>
                <SessionListOrganizeModeProvider>
                    <EnterOrganize />
                    {headers.map(item => <SessionListHeaderItem key={item.groupKey} item={item} collapsedKeys={{}}
                        projectHeaderViewModelByGroupKey={new Map()} sectionFactsByGroupKey={facts}
                        onOpenProject={ignore} onCreateSessionFromWorkspaceScope={ignore} onCreateSessionInSection={ignore}
                        onAddFolderToWorkspace={ignore} onRenameWorkspace={ignore} onResetWorkspaceName={ignore} onToggleCollapse={ignore}
                        overlayShared={overlayShared} onFolderDropResult={ignore}
                        resolveDropResult={() => ({ result: { instruction: { kind: 'idle' }, visual: { kind: 'none' } }, geometry: { kind: 'none' } })} />)}
                    <Row session={createSessionFixture({ id: 'alpha', metadata: { name: 'Alpha one', host: 'dev', path: '/repo' } })}
                        serverId={serverId} dragEnabled organizeMode dragGripGesture={Gesture.Pan()} />
                </SessionListOrganizeModeProvider>
            </InjectedAuthProvider>,
        ));
        const layout = await measureWebLayout(container, { viewport: { width: 390, height: 844 }, settle: act,
            texts: ['Reviews', 'Planning', 'Spikes', 'Alpha one'] });
        const grips = [...layout.rects].filter(([id]) => id.startsWith('session-list-header-drag-grip:')
            || id.startsWith('session-item-drag-grip-')).flatMap(([, rects]) => rects);
        const titles = ['Reviews', 'Planning', 'Spikes', 'Alpha one'].map(title => layout.textRects(title)[0]!);
        const middle = (rect: { top: number; bottom: number }) => (rect.top + rect.bottom) / 2;
        expect(layout.rect('session-folder-header-reviews:drop-hint').top).toBeGreaterThan(middle(titles[0]!));
        expect(grips).toHaveLength(titles.length);
        console.info('[organize-grips]', JSON.stringify(grips.map((grip, index) => ({
            x: (grip.left + grip.right) / 2, y: middle(grip), title: middle(titles[index]!) }))));
        for (const [index, grip] of grips.entries()) {
            expect.soft(Math.abs((grip.left + grip.right) / 2 - (grips[0]!.left + grips[0]!.right) / 2)).toBeLessThan(1);
            expect.soft(Math.abs(middle(grip) - middle(titles[index]!))).toBeLessThanOrEqual(1);
        }
    } finally {
        await act(async () => root.unmount());
        container.remove();
        await home.reset();
        storage.setState(previous, true);
    }
});
