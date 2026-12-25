import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { widgetExecutionOrigin, widgetInstalledPackage } from '@/dev/testkit/fixtures/pluginWidgetProjectionFixtures';
import { SelectionList } from '@/components/ui/selectionList';
import { Icon } from '@/components/ui/icons/Icon';
import { getInstalledPluginUiClientExecutableComposition } from '@/components/plugins/reactNative/clientExecutableContributions';
import { resolveProjectedPluginUiClientExecutables } from '@/components/plugins/reactNative/clientExecutableProjection';
import { createPluginReactNativeBundleCache } from '@/components/plugins/reactNative/bundleCache';
import type { PluginSurfaceOpenHandler } from '@/components/plugins/surfaces/openPluginSurface';
import type { PluginSurfaceContributedActionTransport } from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY } from '@/sync/domains/plugins/ui/projectionUnion';
import {
    DATABASE_PLUGIN_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1, UI_DATABASE_OPEN_ACTION_ID_V1,
    databaseActionLocalIdV1,
} from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PluginUiArtifactsManifestEntryV2Schema } from '@happier-dev/protocol/plugins/ui';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/public-types';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-database-workbench/manifest';
import { invokeOpenWorkbench } from '../../../../../../packages/plugins/database-workbench/src/ui/surface/openWorkbench';
import { decodeWorkbenchSubPath } from '../../../../../../packages/plugins/database-workbench/src/ui/surface/subPath';
import { ENVIRONMENT_WORKBENCH_PAGE_VIEW_ID } from '../../../../../../packages/plugins/database-workbench/src/ui/surface/views';
import { buildUniversalSearchSections } from './buildUniversalSearchSections';
import { buildPluginSearchProviderSections, type PluginSearchActivationOutcome } from './pluginSearchProviderSections';

const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpc,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

it('lists saved and linked databases under Databases with their engine and origin, and opens the keyboard-selected duplicate', async () => {
    const pluginId = DATABASE_PLUGIN_ID_V1;
    const machineId = 'machine-1';
    const serverId = 'server-1';
    const occurrenceId = 'workbench-occurrence';
    const executionOrigin = widgetExecutionOrigin(pluginId, machineId);
    const origin = { phase: 'current' as const, serverId, machineId, interactionEnabled: true, executionOrigin };
    const openLocalId = databaseActionLocalIdV1(UI_DATABASE_OPEN_ACTION_ID_V1);
    const openDeclaration = PLUGIN_MANIFEST.contributes.actions!.find(action => action.id === openLocalId)!;
    const openKey = buildQualifiedPluginContributionKey({ pluginId, localId: openLocalId });
    const authorization = {
        generation: { targetGeneration: occurrenceId, desiredGeneration: occurrenceId, appliedGeneration: occurrenceId },
        resourceSelections: [], scopedGrants: [], serviceAvailability: [], operatingSystemAuthorization: [],
    };
    // The Machine projects authorization facts and answers the exact client Action's schema read.
    machineRpc.mockImplementation(async ({ method, payload }) => {
        if (method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ
            && payload.qualifiedActionId === openKey && payload.expectedOccurrenceId === occurrenceId) {
            return { ok: true, inputSchema: openDeclaration.inputSchema };
        }
        throw new Error(`Unexpected Machine RPC: ${method}`);
    });
    const actions = Object.fromEntries([DATABASE_TARGETS_LIST_ACTION_ID_V1, UI_DATABASE_OPEN_ACTION_ID_V1].map(id => {
        const localId = databaseActionLocalIdV1(id);
        const declaration = PLUGIN_MANIFEST.contributes.actions!.find(action => action.id === localId)!;
        return [`${pluginId}/${localId}`, {
            ...PluginProjectedActionV2Schema.parse({ id: localId, pluginId, occurrenceId, executionOrigin,
                title: declaration.title, scopes: declaration.scopes, surfaces: declaration.surfaces,
                execution: declaration.execution, dangerLevel: declaration.dangerLevel, readOnly: declaration.readOnly,
                placementBindings: declaration.placementBindings, available: true,
                ...(localId === openLocalId ? { authorization } : {}) }),
            [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: origin,
        }];
    }));
    const open = actions[`${pluginId}/${openLocalId}`]!;
    if (open.execution.target !== 'client') throw new Error('Expected the Workbench client Action');
    const { artifactId, exportName } = open.execution.client;
    const digest = `sha256:${'a'.repeat(64)}`;
    const graph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId, tier: 'reactNative',
        entry: `react-native/${artifactId}/entry.cjs.bundle`, digest,
        files: [{ relativePath: `react-native/${artifactId}/entry.cjs.bundle`, digest, byteSize: 2 }],
        builtWith: { bundler: 'esbuild', version: '0.27.2' }, executable: { exports: [exportName] }, hostUiApiRange: '^1.0.0' });
    const bundleId = `reactNativeBundle:${pluginId}:${openLocalId}`;
    const projection: PluginUiProjectionModel = {
        ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1, actionsById: actions,
        installedPackagesById: { [pluginId]: { ...widgetInstalledPackage(pluginId, 'Database Workbench'),
            version: PLUGIN_MANIFEST.version, occurrenceId, executionOrigin } },
        reactNativeBundlesById: { [bundleId]: { id: bundleId, pluginId, contributionKind: 'reactNativeBundle',
            contributionId: openLocalId, generatedOwnerKind: 'clientContribution', artifactGraph: graph,
            runtime: { decision: { state: 'load' }, loadPolicy: { source: 'installedArtifact' },
                cacheIdentity: { artifactDigest: graph.digest } }, [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: origin } },
    };
    const targets = resolveProjectedPluginUiClientExecutables({ actionProjection: { projection }, platform: 'web' });
    expect(targets).toHaveLength(1);
    const cache = createPluginReactNativeBundleCache();
    const composition = getInstalledPluginUiClientExecutableComposition();
    for (const target of targets) cache.putInstalledArtifact({
        identity: target.cacheIdentity, bytes: new Uint8Array([47, 47]), format: 'plainJs',
    });
    // The artifact loader is a system boundary. The registration, Action dispatcher and Workbench handler are real.
    try {
        const placement = { accountId: 'current-account', serverId, machineId, installationId: 'installation-1' };
        const linked = [
            { projectName: 'North Project', environmentName: 'First Environment', id: 'preview-1' },
            { projectName: 'South Project', environmentName: 'Second Environment', id: 'preview-2' },
        ].map(({ projectName, environmentName, id }) => ({
            target: { kind: 'managed_deployment', environment: { serverId, projectSourceId: `source-${id}`, environmentId: id },
                targetLinkId: `link-${id}`, contribution: { pluginId: 'happier.deploy.supabase', contributionId: 'supabase' },
                platformProjectId: 'provider-project', branchId: `branch:${id}`, database: 'Orders' },
            label: 'Orders', engine: 'postgresql', origin: { label: 'Supabase', projectName, environmentName },
            placement, capabilities: [],
        }));
        const otherLinked = [
            { id: 'neon', label: 'Neon accounting', provider: 'Neon', pluginId: 'happier.deploy.neon', contributionId: 'database', engine: 'postgresql' },
            { id: 'railway-pg', label: 'Railway invoices', provider: 'Railway', pluginId: 'happier.deploy.railway-data', contributionId: 'postgresql', engine: 'postgresql' },
            { id: 'railway-mysql', label: 'Railway shipments', provider: 'Railway', pluginId: 'happier.deploy.railway-data', contributionId: 'mysql', engine: 'mysql' },
        ].map(({ id, label, provider, pluginId: providerId, contributionId, engine }) => ({
            target: { kind: 'managed_deployment', environment: { serverId, projectSourceId: `source-${id}`, environmentId: id },
                targetLinkId: `link-${id}`, contribution: { pluginId: providerId, contributionId },
                platformProjectId: `project-${id}`, branchId: `branch:${id}`, database: label },
            label, engine, origin: { label: provider, environmentName: `Environment ${id}` }, placement, capabilities: [],
        }));
        const saved = { target: { kind: 'connection', ownerAccountId: placement.accountId, connectionId: 'local-stock' },
            label: 'Stockroom', engine: 'postgresql', origin: { label: 'Saved connection' }, placement, capabilities: [] };
        const reply = createDeferred<Awaited<ReturnType<PluginSurfaceContributedActionTransport>>>();
        const execute = vi.fn<PluginSurfaceContributedActionTransport>(() => reply.promise);
        const openSurface = vi.fn<PluginSurfaceOpenHandler>(async () => ({ ok: true }));
        let activate: (() => Promise<PluginSearchActivationOutcome>) | undefined;
        let activation: Promise<PluginSearchActivationOutcome> | undefined;
        const pluginSections = buildPluginSearchProviderSections({
            projection, scopedLaunchFacts: origin, execute, openSurface, onCommitActivation: next => { activate = next; },
        }).map(section => ({ ...section, debounceMs: 0 }));
        const commands = [{ id: 'help', title: 'Help', emptyQuerySuggested: true, action: vi.fn() }];
        const palette = (query: string) => <SelectionList testID="workbench-search" inputValue={query}
            autoFocusInputOnWeb disableTransitions rootStep={{ id: 'root', inputPlaceholder: 'Search', sections: buildUniversalSearchSections({
                query, commands, sessions: [], projects: [], searchSettingsPages: () => [],
                transcript: { status: 'absent' }, files: { status: 'absent' }, commits: { status: 'absent' },
                pluginSections, onCommitResult: vi.fn(),
            }) }} onSelect={() => { activation = activate?.(); }} onRequestClose={vi.fn()} />;
        await Promise.all([
            import('@happier-dev/plugin-sdk/database'),
            import('@happier-dev/plugins-database-workbench/navigation'),
        ]);
        const screen = await renderScreen(palette(''));
        const type = (query: string) => screen.update(palette(query));
        const press = async (key: string) => {
            const header = screen.tree.root.findAll(node => node.props?.testID === 'workbench-search:header'
                && typeof node.props?.onKeyPress === 'function')[0]!;
            await act(async () => header.props.onKeyPress({ key, nativeEvent: { key }, preventDefault() {}, stopPropagation() {} }));
        };
        try {
            expect(screen.getTextContent()).toContain('Help');
            expect(pluginSections).toHaveLength(1);
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
            expect(execute).not.toHaveBeenCalled();
            await type('or');
            await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
            expect(execute.mock.calls[0]?.[1]).toMatchObject({
                qualifiedActionId: buildQualifiedPluginContributionKey({
                    pluginId, localId: databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1),
                }),
                input: { scope: { kind: 'catalog' } },
            });
            await type('ord');
            await act(async () => { reply.resolve({ supported: true, result: { ok: true,
                result: PluginJsonValueV2Schema.parse({ targets: [...linked, ...otherLinked, saved], completeness: { complete: true } }),
            } }); });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('South Project · Second Environment'));
            expect(screen.getTextContent()).toContain('North Project · First Environment');
            await type('stockroom');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Stockroom'));
            expect.soft(screen.getTextContent()).toContain('Databases');
            expect.soft(screen.getTextContent()).toContain('PostgreSQL · Saved connection');
            expect.soft(screen.tree.root.findAllByType(Icon).some(node => node.props.name === 'database')).toBe(true);
            for (const [query, label] of [['accounting', 'Neon accounting'],
                ['invoices', 'Railway invoices'], ['shipments', 'Railway shipments']] as const) {
                await type(query);
                await vi.waitFor(() => expect(screen.getTextContent()).toContain(label));
                expect(screen.getTextContent()).not.toContain('South Project · Second Environment');
            }
            await type('');
            expect(screen.getTextContent()).not.toContain('Railway shipments');
            await type('orders');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('South Project · Second Environment'));
            expect(execute).toHaveBeenCalledTimes(1);

            const committed = await composition.reconcile(targets.map(target => ({
                pluginId, pluginVersion: target.pluginVersion, hostUiApiRange: target.hostUiApiRange,
                contributes: target.contributes, target: target.target, executionOrigin: target.executionOrigin, authority: target.authority,
                occurrenceId: target.occurrenceId, isCurrent: () => true, cache, identity: target.cacheIdentity,
                moduleReference: target.moduleReference,
                backend: { backendId: 'commonJs', available: true, loadInstalledBundle: async () => (
                    (api: import('@happier-dev/plugin-sdk').PluginClientApi) => api.actions.register(openLocalId, invokeOpenWorkbench)
                ) as import('@/components/plugins/reactNative/loader').PluginReactNativeExecutableExport },
            })));
            expect(committed).toMatchObject([{ result: { ok: true } }]);
            await press('ArrowDown');
            await press('Enter');
            expect(activation).toBeDefined();
            const outcome = await activation;
            expect(outcome?.ok, JSON.stringify(outcome)).toBe(true);
            const request = openSurface.mock.calls[0]?.[0];
            expect(request?.destination).toEqual({ pluginId, localId: ENVIRONMENT_WORKBENCH_PAGE_VIEW_ID });
            expect(decodeWorkbenchSubPath(request?.subPath ?? '').target).toEqual(linked[1]!.target);
        } finally {
            await screen.unmount();
        }
    } finally {
        await composition.invalidatePlugin(pluginId);
    }
});
