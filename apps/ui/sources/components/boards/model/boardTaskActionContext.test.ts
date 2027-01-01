import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PluginContributesV2Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import { InternalTaskListOutputSchema, TaskResourceV1Schema, TaskResourcesListResponseV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';
import type { PluginClientApi } from '@happier-dev/plugin-sdk';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-triage/manifest';
import { renderHook } from '@/dev/testkit';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
beforeEach(async () => { await homes.reset(); await loadSyncSingletonForTests(); });
afterEach(async () => { vi.restoreAllMocks(); await homes.reset(); });

it.each([
    { surface: 'Board', presentedSession: false },
    { surface: 'Session Work', presentedSession: true },
])('$surface reads linked tasks through the dispatcher with its own scope', async ({ presentedSession }) => {
    const dispatch = vi.spyOn(await import('@/components/plugins/surfaces/pluginSurfaceActionDispatch'), 'dispatchPluginSurfaceAction');
    const { getInstalledPluginUiClientExecutableComposition } = await import('@/components/plugins/reactNative/clientExecutableContributions');
    const { createPluginReactNativeBundleCache } = await import('@/components/plugins/reactNative/bundleCache');
    const { EMPTY_PLUGIN_UI_PROJECTION, resolvePluginUiClientExecutablePlatform } = await import('@/sync/domains/plugins/ui/projection');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { readBoardTaskItems } = await import('./boardTaskItems');
    const serverUrl = 'https://board-task-actions.test';
    const serverId = await homes.addHome({ name: 'Board Home', serverUrl, accountId: 'owner', currentAccount: true });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
    if (!credentials) throw new Error('Expected fixture Home credentials');
    await restoreConnectionToActiveServer(credentials);
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) throw new Error('Expected fixture Account lifetime');
    const { storage } = await import('@/sync/domains/state/storage');
    const lead = { sessionId: 'lead-session', machineId: 'lead-computer' };
    const report = { sessionId: 'report-session', machineId: 'report-computer' };
    await publishMachineInventoryForTest(accountLifetime.scope, [report, lead].map(({ machineId }) =>
        createHydratedPlainMachineFixture({ id: machineId, accountId: accountLifetime.scope.accountId,
            machine: { activeAt: Date.now() } })));
    const metadata = createSessionFixture().metadata!;
    storage.getState().applySessions([report, lead].map(({ sessionId, machineId }) => createSessionFixture({
        id: sessionId, serverId, ownerAccountId: accountLifetime.scope.accountId, metadata: { ...metadata, machineId },
    })));
    const task = { id: 'linked-task', title: 'Readable linked task', done: false, createdAt: 1, updatedAt: 1 };
    homes.answer(serverId, 'GET /v1/tasks', { body: TaskResourcesListResponseV1Schema.parse({ tasks: [TaskResourceV1Schema.parse({
        ownerAccountId: 'owner', taskId: task.id, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null,
        version: 1, content: { t: 'plain', v: task },
    })] }) });
    homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
    // This authored test client implements Work Items only, rather than the production drag/drop client.
    const contributes = PluginContributesV2Schema.parse({ ...PLUGIN_MANIFEST.contributes, dragSources: [], dropTargets: [] });
    const definition = contributes.workItems[0]!;
    const controller = new AbortController();
    const sourceCustody = { kind: 'bundled_first_party' as const,
        packagedRuntime: { kind: 'source_declaration' as const, packageName: '@happier-dev/plugins-triage' } };
    const occurrenceId = 'board-account-triage';
    const platform = resolvePluginUiClientExecutablePlatform();
    const target = { ...definition.client, platform };
    const composition = getInstalledPluginUiClientExecutableComposition();
    const cache = createPluginReactNativeBundleCache();
    const identity = { pluginId: PLUGIN_MANIFEST.id, contributionId: target.artifactId, artifactId: target.artifactId,
        artifactDigest: `sha256:${'b'.repeat(64)}` as const, platform };
    cache.putInstalledArtifact({ identity, format: 'plainJs', bytes: new TextEncoder().encode('// authored fixture') });
    let actionFailure: unknown;
    const activate = (api: PluginClientApi) => api.workItems.register(definition.id, {
        findLinked: async (_selection, context) => {
            const result = await context.services.actions.execute('tasks.internal.list', {}).catch(error => {
                actionFailure = error;
                throw error;
            });
            const listed = InternalTaskListOutputSchema.parse(result);
            if (listed.status !== 'ok') {
                actionFailure = listed;
                throw new Error('Expected Task list');
            }
            return { itemIds: listed.todos.map(todo => todo.id), complete: true };
        },
        resolve: async ({ itemIds }) => Object.fromEntries(itemIds.map(id => [id, { title: task.title, category: 'unstarted' as const,
            linkedSessions: [lead, report].map(({ sessionId }) => ({ serverId, sessionId })) }])),
    });
    const disposeLoader = await installRealActionExecutorModuleLoader();
    try {
        expect(await composition.reconcile([{
            pluginId: PLUGIN_MANIFEST.id, pluginVersion: PLUGIN_MANIFEST.version, contributes, target, occurrenceId,
            executionOrigin: null, hostUiApiRange: '^1.0.0', accountLifetime, cache, identity,
            moduleReference: { exportName: target.exportName },
            backend: { backendId: 'commonJs', available: true, loadInstalledBundle: async () => activate },
            authority: { kind: 'account', ...accountLifetime.scope, custodyId: occurrenceId },
            isCurrent: accountLifetime.isCurrent,
        }])).toMatchObject([{ result: { ok: true } }]);

        const source = { id: `${PLUGIN_MANIFEST.id}/${definition.id}`, pluginId: PLUGIN_MANIFEST.id,
            pluginVersion: PLUGIN_MANIFEST.version, definition, occurrenceId,
            hostAccountOrigin: { ...accountLifetime.scope, custodyId: occurrenceId, sourceCustody } };

        const read = async () => {
            if (!presentedSession) return readBoardTaskItems({ serverId, refs: [],
                sessions: [{ serverId, sessionId: report.sessionId }], sources: [source],
                platform, signal: controller.signal, accountLifetime });

            const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
            const { SessionSurfacePresenceProvider } = await import('@/components/sessions/shell/sessionSurfacePresence');
            const { usePresentedSessionTaskItems } = await import('@/components/sessions/work/sessionWorkTaskItems');
            const reportIds = [report.sessionId];
            const hook = await renderHook(() => usePresentedSessionTaskItems(accountLifetime.scope, lead.sessionId, reportIds, true), {
                wrapper: ({ children }) => React.createElement(AppShellPluginUiProjectionValueProvider, {
                    value: { pluginUiProjection: { ...EMPTY_PLUGIN_UI_PROJECTION, workItemsById: { [source.id]: source } },
                        pluginBrowserProjection: null, phase: 'current', interactionEnabled: true, machineId: null,
                        serverId, platform, accountLifetime, clientExecutableActivation: { status: 'ready' },
                        reloadConnectedAccountProjection: () => {}, reloadClientExecutables: () => {} },
                    children: React.createElement(SessionSurfacePresenceProvider, {
                        sessionId: lead.sessionId, focusedOverride: true, visibleOverride: true, sceneActive: null,
                        routeAnchorOverride: false, presentedWhileVisible: true, children,
                    }),
                }),
            });
            try {
                await vi.waitFor(() => expect(hook.getCurrent()?.items.linkedRefs).toHaveLength(1));
                return hook.getCurrent()!.items;
            } finally {
                await hook.unmount();
            }
        };
        const result = await read();
        expect(actionFailure).toBeUndefined();
        expect(result.complete).toBe(true);
        expect(result.linkedRefs).toEqual([{ kind: 'task', pluginId: PLUGIN_MANIFEST.id, qualifiedId: { serverId, id: task.id } }]);
        expect([...result.items.values()]).toMatchObject([{ title: task.title }]);

        const call = dispatch.mock.calls.find(([input]) => input.action === 'tasks.internal.list');
        expect(call?.[0].hostAction?.context).toMatchObject({
            serverId, expectedAccountId: accountLifetime.scope.accountId,
        });
        expect({
            sessionId: call?.[0].hostAction?.context?.defaultSessionId,
            machineId: call?.[0].hostAction?.context?.defaultSessionMachineId,
        }).toEqual(presentedSession ? lead : { sessionId: undefined, machineId: undefined });
    } finally {
        controller.abort();
        disposeLoader();
        await composition.unload();
    }
});
