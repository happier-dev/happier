import { describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { McpServersSettingsV1Schema } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { arePluginMachineExecutionOriginsEqual, PluginMachineExecutionOriginV1Schema } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import type { RpcHandler, RpcHandlerRegistrar } from '@/api/rpc/types';
import { buildMcpEventContributionLocalId } from '@/mcp/events/projectMcpEventsToAutomationCatalog';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { clearActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { normalizePluginUiProjection } from '../../../../ui/sources/sync/domains/plugins/ui/projection';
import { readPluginUiContributionOrigin, readPluginUiContributionSupplies, readPluginUiExecutionOriginCandidates, unionPluginUiProjections } from '../../../../ui/sources/sync/domains/plugins/ui/projectionUnion';
import { persistPluginMachineExecutionOriginSelection, readPluginMachineExecutionTargetPreference } from '../../../../ui/sources/sync/domains/machines/administration/selectionPreferences';
import { storage } from '../../../../ui/sources/sync/domains/state/storageStore';
import { resolvePluginMachineExecutionOriginState } from '../../../../ui/sources/sync/domains/machines/administration/pluginExecutionOrigin';
import { invalidateDaemonContributionRegistryProjectionCache, registerDaemonContributionRegistryProjectionHandler } from './daemonContributionRegistryProjection';

await vi.hoisted(async () => {
    const path = new URL('../../../../ui/sources/dev/vitestRnShim.ts', import.meta.url).href;
    const { installVitestRnShim } = await import(path);
    installVitestRnShim();
});

// Native theme is an external platform boundary in this cross-package source
// composition; the real Administration, schemas and projection logic stay real.
vi.mock('react-native-unistyles', async () => {
    const path = new URL('../../../../ui/sources/dev/testkit/mocks/unistyles.ts', import.meta.url).href;
    const { createUnistylesMock } = await import(path);
    return createUnistylesMock();
});
vi.mock('expo-updates', async () => {
    const path = new URL('../../../../ui/sources/dev/testkit/mocks/expoUpdates.ts', import.meta.url).href;
    const { createExpoUpdatesMock } = await import(path);
    return createExpoUpdatesMock();
});
vi.mock('@shopify/react-native-skia', async () => {
    const path = new URL('../../../../ui/sources/dev/testkit/mocks/reactNativeSkia.ts', import.meta.url).href;
    const { createReactNativeSkiaMock } = await import(path);
    return createReactNativeSkiaMock();
});
// Expo's native image view manager is absent in Node, matching the UI testkit.
vi.mock('expo-image', () => ({ Image: 'Image' }));
vi.mock('expo-file-system', async () => {
    const path = new URL('../../../../ui/sources/dev/testkit/mocks/expoFileSystem.ts', import.meta.url).href;
    const { createExpoFileSystemFileMock } = await import(path);
    return createExpoFileSystemFileMock().module;
});

describe('execution origin identity from daemon publication to Administration and surface binding', () => {
    it('selects the native MCP socket watcher published by the current Machine for history recovery', async () => {
        const pluginId = SEP3415_MCP_EVENTS_PLUGIN_ID_V1;
        const machineId = 'mcp-watcher-machine';
        const serverIdentityId = 'srv_mcp_watcher_identity';
        const mcpServerId = 'history-event-server';
        const eventName = 'workflow.history-gap';
        const settings = McpServersSettingsV1Schema.parse({ v: 1, strictMode: true, bindings: [{ id: 'everywhere', serverId: mcpServerId, target: { t: 'allMachines' },
        enabled: true, createdAt: 1, updatedAt: 1 }], servers: [{
            id: mcpServerId, name: 'history-events', transport: 'http',
            origin: { kind: 'machine', machineId, agentId: 'codex' },
            remote: { url: 'https://mcp.example.test', headers: {} }, env: {}, createdAt: 1, updatedAt: 2,
            toolsSnapshot: { checkedAt: 2, machineId, tools: [], events: { v: 1, configUpdatedAt: 2,
                descriptors: [{ name: eventName, delivery: ['push'] }],
            } },
        }] });
        // Begin at the stored Machine probe result. A projection read needs no live source connection.
        setActiveAccountSettingsSnapshot({ source: 'network', loadedAtMs: 1, settingsVersion: 1, settings: accountSettingsParse({}),
            mcpServerCatalog: { status: 'ready', authority: 'active', revision: 1, diagnostics: [],
                catalog: { v: 1, bindings: settings.bindings, servers: settings.servers },
            },
        });
        let fixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
        try {
            const admitted = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
                contributes: createResolvedContributionRegistry({}), pluginIds: [pluginId],
                resolveCurrentMachineId: () => machineId,
                async connectMcpEventServer() { throw new Error('A projection must not open the socket watcher'); },
            } });
            fixture = admitted;
            const handlers = new Map<string, RpcHandler>();
            registerDaemonContributionRegistryProjectionHandler({ registerHandler(method, handler) { handlers.set(method, handler); } }, {
                resolveRuntimeRegistry: async () => admitted.registry,
                // The live declaration is release-less. It has no install-registry row.
                resolveInstalledPackages: async () => [],
                resolvePluginProjectionExecutionOriginContext: () => ({ serverIdentityId, machineId }),
            });
            const describeProjection = handlers.get(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
            if (!describeProjection) throw new Error('Missing real projection registration');
            const response = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(await describeProjection({
                machineId, supportedEventObservationBindingVersions: [1],
            }));
            const eventLocalId = buildMcpEventContributionLocalId(mcpServerId, eventName);
            const event = response.automationEligibleEvents?.find(entry => entry.event.identity.localId === eventLocalId);
            const installed = admitted.registry.readReleaseLessMaterializations().find(entry => entry.pluginId === pluginId);
            const binding = event?.observationBinding;
            if (!event || !installed || !binding || !event.historyGapResetAction) throw new Error('Missing native socket recovery control');
            expect(event.event.automation.source.supportedObservationTransports).toEqual(['socket']);
            expect(binding.materializationRef).toEqual({ machineId, pluginId, materializationId: installed.materializationId });
            expect(binding.executionOrigin).toMatchObject({ serverIdentityId, sourceRef: { machineId, pluginId,
                sourceCustody: event.event.sourceCustody,
            } });

            const projection = normalizePluginUiProjection(response.projection);
            if (!projection) throw new Error('Real daemon projection must normalize');
            const member = { machineId, serverId: 'mcp-watcher-home', serverIdentityId, projection,
                phase: 'current' as const, interactionEnabled: true };
            const union = unionPluginUiProjections([member]);
            const candidates = readPluginUiExecutionOriginCandidates({ projection: union.pluginUiProjection,
                pluginId, members: [member] }).sourceCandidates;
            const selection = resolvePluginMachineExecutionOriginState({ pluginId, storedOrigin: binding.executionOrigin, candidates });
            expect({
                projectedVersion: projection.installedPackagesById[pluginId]?.version,
                selectedOrigin: selection.kind === 'selected' ? selection.origin : null,
            }).toEqual({ projectedVersion: installed.version, selectedOrigin: binding.executionOrigin });
        } finally {
            invalidateDaemonContributionRegistryProjectionCache();
            try {
                await fixture?.dispose();
            } finally {
                clearActiveAccountSettingsSnapshot();
            }
        }
    });

    it('binds the saved real source choice to its real supply and refuses a materialization mis-binding', async () => {
        const pluginId = 'happier.inspector';
        const githubId = 'happier.scm.forge.github';
        const machineId = 'machine-origin-identity';
        const serverIdentityId = 'srv_origin_identity';
        const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
            pluginIds: [pluginId, 'happier.scm.forge.github'], resolveCurrentMachineId: () => machineId,
        } });
        const scope = { serverId: 'home-origin-identity', accountId: 'account-origin-identity' };
        const priorScope = storage.getState().settingsScope;
        storage.setState({ settingsScope: scope });
        try {
            expect(await fixture.registry.activatePluginsForValidation?.([pluginId, 'happier.scm.forge.github'])).toEqual([
                { pluginId, diagnostics: [] },
                { pluginId: 'happier.scm.forge.github', diagnostics: [] },
            ]);
            const custody = fixture.registry.readPluginSourceCustody?.(pluginId);
            expect(custody).toBeTruthy();
            const exactOrigin = PluginMachineExecutionOriginV1Schema.parse({ serverIdentityId,
                sourceRef: { pluginId, machineId, sourceCustody: custody } });
            const handlers = new Map<string, RpcHandler>();
            const registrar: RpcHandlerRegistrar = { registerHandler(method, handler) { handlers.set(method, handler); } };
            registerDaemonContributionRegistryProjectionHandler(registrar, {
                resolveRuntimeRegistry: async () => fixture.registry,
                resolveInstalledPackages: async () => [],
                resolvePluginProjectionExecutionOriginContext: () => ({ serverIdentityId, machineId }),
            });
            const describeProjection = handlers.get(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
            if (!describeProjection) throw new Error('Missing real projection registration');
            const response = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(await describeProjection({ machineId }));
            const projection = normalizePluginUiProjection(response.projection);
            if (!projection) throw new Error('Real daemon projection must normalize');
            const member = { machineId, serverId: scope.serverId, serverIdentityId, projection,
                phase: 'current' as const, interactionEnabled: true };
            const initial = unionPluginUiProjections([member]);
            const candidates = readPluginUiExecutionOriginCandidates({ projection: initial.pluginUiProjection,
                pluginId, members: [member] }).sourceCandidates;
            expect(candidates.map(candidate => candidate.source.origin)).toContainEqual(exactOrigin);
            expect(await persistPluginMachineExecutionOriginSelection({ pluginId, origin: exactOrigin, expectedSettingsScope: scope,
                isOriginCurrent: origin => candidates.some(candidate => arePluginMachineExecutionOriginsEqual(candidate.source.origin, origin)),
            })).toEqual({ status: 'applied' });
            const selected = resolvePluginMachineExecutionOriginState({ pluginId,
                storedOrigin: null, storedTarget: readPluginMachineExecutionTargetPreference(scope, pluginId), candidates });
            expect(selected.kind).toBe('selected');
            if (selected.kind !== 'selected') throw new Error('The real source choice must be admitted');
            const githubOrigin = PluginMachineExecutionOriginV1Schema.parse({ serverIdentityId,
                sourceRef: { pluginId: githubId, machineId,
                    sourceCustody: fixture.registry.readPluginSourceCustody?.(githubId) } });
            const githubCandidates = readPluginUiExecutionOriginCandidates({ projection: initial.pluginUiProjection,
                pluginId: githubId, members: [member] }).sourceCandidates;
            expect(await persistPluginMachineExecutionOriginSelection({ pluginId: githubId, origin: githubOrigin, expectedSettingsScope: scope,
                isOriginCurrent: origin => githubCandidates.some(candidate => arePluginMachineExecutionOriginsEqual(candidate.source.origin, origin)),
            })).toEqual({ status: 'applied' });
            expect(resolvePluginMachineExecutionOriginState({ pluginId: githubId,
                storedOrigin: null, storedTarget: readPluginMachineExecutionTargetPreference(scope, githubId),
                candidates: githubCandidates }).kind).toBe('selected');
            const selectedUnion = unionPluginUiProjections([member], new Map([[pluginId, selected.origin]]));
            const pageId = `surfacePlacement:${pluginId}:inspector-page`;
            const page = selectedUnion.pluginUiProjection?.surfacePlacementsById[pageId];
            expect(readPluginUiContributionOrigin(page)?.executionOrigin).toEqual(exactOrigin);
            expect(readPluginUiContributionSupplies(page)).toEqual(expect.arrayContaining([
                expect.objectContaining({ executionOrigin: exactOrigin, interactionEnabled: true }),
            ]));

            // Mis-bind the real page to the other strict identity arm: the saved
            // source must remain exact and the surface must lose its binding.
            const materialization = fixture.registry.readReleaseLessMaterializations?.().find(entry => entry.pluginId === pluginId);
            if (!materialization) throw new Error('Missing real Availability observation');
            const wrongOrigin = PluginMachineExecutionOriginV1Schema.parse({ serverIdentityId, materializationRef: {
                pluginId, machineId, materializationId: materialization.materializationId,
            } });
            const misboundMember = { ...member, projection: { ...projection, surfacePlacementsById: {
                ...projection.surfacePlacementsById,
                [pageId]: { ...projection.surfacePlacementsById[pageId]!, executionOrigin: wrongOrigin },
            } } };
            const misbound = unionPluginUiProjections([misboundMember], new Map([[pluginId, selected.origin]]));
            expect(readPluginUiContributionOrigin(misbound.pluginUiProjection?.surfacePlacementsById[pageId])).toBeNull();
            expect(resolvePluginMachineExecutionOriginState({ pluginId, storedOrigin: wrongOrigin, candidates }).kind).toBe('unavailable');
        } finally {
            for (const id of [pluginId, githubId]) await persistPluginMachineExecutionOriginSelection({
                pluginId: id, origin: null, expectedSettingsScope: scope, isOriginCurrent: () => false,
            });
            storage.setState({ settingsScope: priorScope });
            invalidateDaemonContributionRegistryProjectionCache();
            await fixture.dispose();
        }
    }, 120_000);
});
