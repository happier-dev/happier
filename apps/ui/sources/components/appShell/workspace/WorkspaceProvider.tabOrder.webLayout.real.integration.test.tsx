// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Dimensions, View } from 'react-native';
import { afterAll, expect, it, vi } from 'vitest';

import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createConcurrentCacheNetworkHarness } from '@/dev/testkit/harness/concurrentCacheNetworkHarness';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { encodeBase64StoredJsonContentEnvelope } from '@/sync/encryption/base64StoredJsonContent';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: () => '/' }).module);
vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const locks = installWebLockManagerMock();

const homes = await createConcurrentCacheNetworkHarness('workspace-tab-order-web-layout');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { resolveCompactAppDestinations } = await import('../destinations/compactAppDestinationCatalog');
const { WorkspaceProvider } = await import('./WorkspaceProvider');
const catalog = resolveCompactAppDestinations({ pages: [], builtins: { workflows: true, inbox: false, friends: false, externalSessions: false } });

afterAll(async () => { try { await homes.dispose(); } finally { locks.restore(); } });

it('delivers DOM drops to the mounted Workspace file tabs at desktop width', { timeout: 120_000 }, async () => {
    await homes.reset();
    await homes.startFocused();
    const viewport = { width: 1440, height: 900 };
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ ...viewport, scale: 1, fontScale: 1 });
    const host = document.createElement('div');
    document.body.appendChild(host);
    installWebLayoutBridge({ sizeChangesOnly: true });
    const root = createRoot(host);
    try {
        const { EntityDragDropLayerProvider } = await import('@/components/ui/treeDragDrop/entityDragDropHooks');
        const { createEntityDragDropRuntime } = await import('@/components/ui/treeDragDrop/entityDragDropRuntime');
        const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { workspaceLayoutsState } = await import('@/sync/domains/state/filePaneUiState');
        const { buildWorkspaceFileLink } = await import('@/utils/url/sessionFileDeepLink');
        const { resolveDestinationRefFromHref } = await import('../destinations/compactAppDestinationCatalog');
        const { WorkspaceGroupTabs } = await import('./titleBar/WorkspaceGroupTabs');
        const { serializeWorkspaceLayout, workspaceLayoutScopeKey } = await import('./workspacePersistence');
        const { createWorkspaceState, reduceWorkspaceState } = await import('./workspaceState');
        const { projectWorkspaceSharedTabs } = await import('./workspaceSyncedTabs');
        const home = homes.homeA;
        const credentials = { token: home.token };
        const scope = getActiveServerAccountScope()!;
        const sessionId = 'file-tabs-session';
        homes.setSessions(home, [homes.session({ id: sessionId })]);
        const file = (id: string) => ({ id, preview: false, pinned: false,
            target: resolveDestinationRefFromHref(catalog, buildWorkspaceFileLink({
                target: { kind: 'session', sessionId, serverId: home.id }, path: `${id}.txt`,
            }))!,
        });
        let layout = createWorkspaceState({ id: 'sessions', target: { kind: 'sessions', params: {} }, pinned: false, preview: false });
        const left = layout.focusedGroupId;
        const right = 'group:right';
        layout = reduceWorkspaceState(layout, { type: 'openTab', groupId: left, tab: file('alpha') });
        layout = reduceWorkspaceState(layout, { type: 'splitTab', tabId: 'alpha', sourceGroupId: left,
            targetGroupId: left, newGroupId: right, axis: 'row', placement: 'after', availableSizePx: 1440,
            minimumFirstSizePx: 420, minimumSecondSizePx: 420 });
        layout = reduceWorkspaceState(layout, { type: 'openTab', groupId: left, tab: file('charlie') });
        layout = reduceWorkspaceState(layout, { type: 'openTab', groupId: right, tab: file('delta') });
        layout = reduceWorkspaceState(layout, { type: 'activateTab', groupId: left, tabId: 'sessions' });
        workspaceLayoutsState.set(workspaceLayoutScopeKey({ ...scope, windowId: 'main' }), serializeWorkspaceLayout(layout));
        const record = projectWorkspaceSharedTabs(layout);
        homes.setResponder(async (input, init) => {
            if (new URL(String(input)).pathname !== '/v1/kv/bulk') return null;
            const { keys } = JSON.parse(String(init?.body)) as { keys: string[] };
            return Response.json({ values: keys.includes('workspace:tabs:v1') ? [{ key: 'workspace:tabs:v1',
                value: encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: record }), version: 1 }] : [] });
        });
        const { installEntityDragCancellation } = await import('@/components/ui/treeDragDrop/entityDragCancellation');
        const runtime = createEntityDragDropRuntime();
        const stop = installEntityDragCancellation(runtime, window);
        try {
            await act(async () => {
                root.render(<InjectedAuthProvider credentials={credentials}>
                    <WorkspaceProvider enabled catalog={catalog}>{workspace =>
                        <EntityDragDropLayerProvider runtime={runtime} layer={0}>
                            <View style={{ width: 1440, flexDirection: 'row' }}>
                                {Object.values(workspace.state.groups).map(group => <View key={group.id} style={{ width: 720 }}>
                                    <WorkspaceGroupTabs workspace={workspace} group={group} catalog={catalog}
                                        placement="bar" focused={group.id === workspace.state.focusedGroupId} />
                                </View>)}
                            </View>
                        </EntityDragDropLayerProvider>
                    }</WorkspaceProvider>
                </InjectedAuthProvider>);
            });
            const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
            const tab = (id: string) => byId(`document-tab-entity-${id}`);
            const shown = (group: string) => Array.from(
                byId(`workspace-tabs-${group.replace(':', '_')}`)?.querySelectorAll('[data-testid^="document-tab-entity-"]') ?? [],
                node => node.getAttribute('data-testid')?.slice('document-tab-entity-'.length),
            );
            await vi.waitFor(() => {
                expect(shown(left)).toEqual(['sessions', 'charlie']);
                expect(shown(right)).toEqual(['alpha', 'delta']);
            });
            const measure = () => measureWebLayout(host, { viewport, settle: async replay => { await act(replay); } });
            const dispatch = (name: string, element: HTMLElement) => {
                const { left, top, width, height } = element.getBoundingClientRect();
                expect(width).toBeGreaterThan(0);
                expect(height).toBeGreaterThan(0);
                const event = new MouseEvent(name, { bubbles: true, cancelable: true, clientX: left + width / 2, clientY: top + height / 2 });
                element.dispatchEvent(event);
                return event;
            };
            const move = async (source: string, before: string, delivery: 'dragenter' | 'dragover', expected: string[]) => {
                await measure();
                const sourceElement = tab(source);
                const anchor = tab(before);
                await act(async () => {
                    dispatch('dragstart', sourceElement);
                    expect(dispatch(delivery, anchor).defaultPrevented).toBe(true);
                });
                expect(byId(`document-tab-drop-before-${before}`)).not.toBeNull();
                // Chromium drains the drop handler's promise callbacks before it delivers dragend.
                await act(async () => { expect(dispatch('drop', anchor).defaultPrevented).toBe(true); });
                await act(async () => { dispatch('dragend', sourceElement); });
                expect(shown(right)).toEqual(expected);
            };
            await move('charlie', 'delta', 'dragover', ['alpha', 'charlie', 'delta']);
            expect(shown(left)).toEqual(['sessions']);
            // The browser can release immediately after entering a new DOM child.
            await move('delta', 'alpha', 'dragenter', ['delta', 'alpha', 'charlie']);
            await move('delta', 'charlie', 'dragenter', ['alpha', 'delta', 'charlie']);
        } finally {
            stop();
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
        dimensions.mockRestore();
        await homes.cleanup();
    }
});
