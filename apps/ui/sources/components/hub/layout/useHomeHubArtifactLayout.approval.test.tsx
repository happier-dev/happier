import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { buildHomeHubArtifactIdV1, HomeHubLayoutV1Schema } from '@happier-dev/protocol/home';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { holdNativeConfirmation } from '@/dev/testkit/harness/nativeConfirmation';
import { flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { storage } = await import('@/sync/domains/state/storage');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { useHomeHubArtifactLayout } = await import('./useHomeHubArtifactLayout');
const { retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
afterEach(async () => {
    standardCleanup();
    retirePresentationNotice();
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
});

it('confirms group removal from the real Home queue without Sections mounted', async () => {
    const serverId = await homes.addHome({ name: 'Home', serverUrl: 'https://home-group-approval.test', accountId: 'account-a' });
    connection = await restoreServerAccountForTest({ serverUrl: 'https://home-group-approval.test', accountId: 'account-a', request: homes.request });
    installHomeGovernanceBoundaries(homes);
    const scope = { serverId, accountId: 'account-a' };
    const settings = { ...storage.getState().settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
        actions: { 'widgets.item.remove': { approvalRequiredSurfaces: ['ui'] } },
    }) };
    storage.setState({ isDataReady: true, profileScope: scope, settingsScope: scope, settings });
    homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 1 } });
    const executor = createDefaultActionExecutor();
    expect(await executor.execute('home.hub.layout.update', { intent: { kind: 'group_add', group: {
        kind: 'group', id: 'own-group', title: 'Release checks', width: 'full', frameStyle: 'card', dividers: 'hairline',
        children: [{ kind: 'widget', instance: { v: 1, id: 'child', definition: { kind: 'builtin', id: 'your_home' }, bindings: {} } }],
    } } }, { surface: 'ui', authority: 'present_user', serverId, bypassApprovals: true })).toMatchObject({ ok: true });
    const hook = await renderHook(useHomeHubArtifactLayout, { wrapper: ({ children }: React.PropsWithChildren) =>
        <InjectedAuthProvider credentials={connection!.credentials}>{children}</InjectedAuthProvider> });
    await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
    const confirmation = holdNativeConfirmation();
    let pending: Promise<void> | undefined;
    try {
        await act(async () => {
            pending = hook.getCurrent().dispatch({ kind: 'remove', instanceId: 'own-group' });
        });
        expect(pending).toBeDefined();
        await vi.waitFor(() => expect(confirmation.presented).toHaveLength(1));
        expect(hook.getCurrent().layout.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'own-group' })]));
        expect(homes.artifacts(serverId).list()).toHaveLength(1);
    } finally {
        await act(async () => { confirmation.settle(false); await pending; });
    }
    expect(hook.getCurrent().layout.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'own-group' })]));
});

it('shows the saved resize and a concurrent edit from Artifact storage without rereading after acknowledgment', async () => {
    const accountId = 'layout-writer';
    const serverUrl = 'https://home-layout-writer.test';
    const serverId = await homes.addHome({ name: 'Home', serverUrl, accountId });
    const artifactId = buildHomeHubArtifactIdV1(accountId);
    const artifactPath = `/v1/artifacts/${artifactId}`;
    let acknowledgedAt: number | undefined;
    let observeResize = false;
    connection = await restoreServerAccountForTest({ serverUrl, accountId, request: async (url, init) => {
        const response = await homes.request(url, init);
        if (observeResize && init?.method === 'POST' && new URL(String(url)).pathname === artifactPath) {
            const result: unknown = await response.clone().json();
            if (result && typeof result === 'object' && 'success' in result && result.success === true) {
                acknowledgedAt = homes.requests.length;
            }
        }
        return response;
    } });
    const scope = { serverId, accountId };
    const settings = { ...storage.getState().settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'widgets.item.size.set': ['ui'] },
    }) };
    storage.setState({ isDataReady: true, profileScope: scope, settingsScope: scope, settings });
    homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 1 } });
    const executor = createDefaultActionExecutor();
    expect(await executor.execute('home.hub.layout.update', { intent: { kind: 'widget_add', instance: {
        v: 1, id: 'my-machines', definition: { kind: 'builtin', id: 'machine_fleet' }, bindings: {},
    } } }, { surface: 'ui', authority: 'present_user', serverId, bypassApprovals: true })).toMatchObject({ ok: true });

    const hook = await renderHook(useHomeHubArtifactLayout, { wrapper: ({ children }: React.PropsWithChildren) =>
        <InjectedAuthProvider credentials={connection!.credentials}>{children}</InjectedAuthProvider> });
    const machineWidget = { kind: 'widget', instance: expect.objectContaining({ id: 'my-machines' }) };
    await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'ready',
        layout: { items: expect.arrayContaining([expect.objectContaining(machineWidget)]) },
    }));

    const artifacts = homes.artifacts(serverId);
    const competingWidget = { kind: 'widget', instance: { v: 1, id: 'another-client',
        definition: { kind: 'builtin', id: 'your_home' }, bindings: {} } };
    artifacts.beforeNextUpdate(async () => {
        // Use the real writer so the competing body and its private attribution name the same revision.
        observeResize = false;
        const winner = await executor.execute('home.hub.layout.update', {
            intent: { kind: 'widget_add', instance: competingWidget.instance },
        }, { surface: 'ui', authority: 'present_user', serverId, expectedAccountId: accountId, bypassApprovals: true });
        if (!winner.ok) throw new Error(`Competing Home edit refused: ${winner.errorCode} (${winner.error})`);
        observeResize = true;
    });

    observeResize = true;
    await act(async () => { await hook.getCurrent().dispatch({ kind: 'widget_size', instanceId: 'my-machines', size: 'small' }, { rethrow: true }); });
    await flushHookEffects();
    if (acknowledgedAt === undefined) throw new Error('Expected the Home to acknowledge the resize');
    expect(homes.requests.slice(acknowledgedAt).filter(({ path, method }) =>
        path === '/v1/artifacts/read' || (method === 'GET' && path.startsWith(artifactPath)))).toEqual([]);
    const saved = HomeHubLayoutV1Schema.parse(JSON.parse(artifacts.readPlainBody(artifactId) ?? 'null'));
    expect(saved.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ ...machineWidget, size: 'small' }), expect.objectContaining(competingWidget),
    ]));
    expect(hook.getCurrent()).toMatchObject({ status: 'ready', layout: saved });
});
