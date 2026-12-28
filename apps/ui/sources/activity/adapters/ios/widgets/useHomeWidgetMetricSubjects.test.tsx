import { afterEach, expect, it, vi } from 'vitest';

import { act, createMachineFixture, flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness,
    installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';

const routerMock = await vi.hoisted(async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => routerMock.module);

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { storage } = await import('@/sync/domains/state/storage');
const pins = new Set<string>();

afterEach(async () => { standardCleanup(); await account.reset(); rpc.reset(); });

it('rediscovers Home metrics only when the Project installation changes', async () => {
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
    const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
    const { ingestPluginManifestV2 } = await import('@happier-dev/protocol/plugins/manifest/ingest');
    const { PluginProjectedActionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const { TELEMETRY_METRICS_READ_ACTION_ID_V1, databaseActionLocalIdV1 } = await import('@happier-dev/protocol/actions/actionIdsDatabaseV1');
    const { buildQualifiedPluginContributionKey } = await import('@happier-dev/protocol/plugins/contributionIdentity');
    await import('@/sync/ops/actions/defaultActionExecutor');
    const { useHomeWidgetMetricSubjects } = await import('./useHomeWidgetMetricSubjects');
    const machine = createMachineFixture({ id: 'workbench', installationId: 'original-installation' });
    const home = await account.restore({ serverIdentityId: 'srv_widget_metric', machines: [machine],
        httpAnswers: { '/v1/deployments/environments': { body: { ok: true, items: [], runtimeTargetLinks: [],
            coverage: 'complete', nextCursor: null } } } });
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const reads = () => account.home.requests.filter(request => request.path.split('?')[0] === '/v1/deployments/environments');
    await act(async () => applyProjectAccountRowsFixture(storage, { workspaceRefs: [{ id: 'worktree',
        serverId: lifetime.scope.serverId, machineId: machine.id, createdAtMs: 1, rootPath: '/work', projectKey: 'project' }] }));

    const { PLUGIN_MANIFEST } = await import('@happier-dev/plugins-telemetry/manifest');
    const parsed = ingestPluginManifestV2(PLUGIN_MANIFEST);
    if (!parsed.ok) throw new Error('Expected bundled metric declaration');
    const pluginId = parsed.manifest.id;
    const declaration = parsed.manifest.contributes.actions.find(
        action => action.id === databaseActionLocalIdV1(TELEMETRY_METRICS_READ_ACTION_ID_V1))!;
    const { id, title, scopes, surfaces, execution, dangerLevel, widgetMetric } = declaration;
    const action = PluginProjectedActionV2Schema.parse({ id, pluginId, title, scopes, surfaces, execution,
        dangerLevel, widgetMetric, occurrenceId: 'metric-installation' });
    const key = buildQualifiedPluginContributionKey({ pluginId, localId: id });
    const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, actionsById: { [key]: action } };
    const release = publishCommittedAppShellPluginUiProjection(() => projection);
    try {
        const hook = await renderHook(() => useHomeWidgetMetricSubjects(lifetime, 'title_only', pins, 0, true));
        await vi.waitFor(() => expect(reads()).toHaveLength(1));
        await act(async () => account.publishMachines(home.serverId, [{ ...machine,
            seq: 2, updatedAt: 2, metadataVersion: 2, metadata: { ...machine.metadata!, displayName: 'Renamed' } }]));
        await flushHookEffects();
        expect(reads()).toHaveLength(1);

        await act(async () => account.publishMachines(home.serverId, [{ ...machine, seq: 3, updatedAt: 3, installationId: 'replacement-installation' }]));
        await vi.waitFor(() => expect(reads()).toHaveLength(2));
        await hook.unmount();
    } finally { release(); }
});
