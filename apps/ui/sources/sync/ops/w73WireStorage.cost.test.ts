import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    PluginProjectionV2Schema,
    buildDeferredDaemonProjectionSections,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
    resetAdmittedMachineRpcReadsForTests,
    runAdmittedMachineRpcRead,
    type MachineRpcReadAdmission,
} from '@/sync/runtime/orchestration/serverScopedRpc/machineRpcReadAdmission';
import {
    LIST_EXTENSION_PROJECTION_SECTIONS,
    MOUNTED_PLUGIN_UI_SECTIONS,
    PLUGIN_EVENT_AUTOMATION_SECTIONS,
    PLUGIN_EXECUTION_ORIGIN_CANDIDATE_SECTIONS,
    PLUGIN_UI_SECTIONS,
    mountedPluginUiSections,
    pluginUiSections,
    slicePluginSections,
} from '@/sync/domains/plugins/ui/projectionSections';
import { readDeferredProjection } from './machineProjectionSections';

const rpcHarness = vi.hoisted(() => ({
    calls: [] as Array<Readonly<{ method: string; payload: unknown }>>,
    impl: null as ((params: Readonly<{ method: string; payload: unknown }>) => Promise<unknown>) | null,
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: vi.fn(async (params: Readonly<{
        machineId: string;
        serverId?: string | null;
        accountId?: string | null;
        method: string;
        payload: unknown;
        signal?: AbortSignal;
        readAdmission?: MachineRpcReadAdmission;
    }>) => {
        const binding = {
            key: JSON.stringify([params.serverId ?? 'server-a', params.accountId ?? 'account-a', params.machineId]),
            scope: [params.serverId ?? 'server-a', params.machineId],
            assertCurrent() {},
        };
        return await runAdmittedMachineRpcRead({
            admission: params.readAdmission,
            binding,
            signal: params.signal,
            onPhysicalAcquire: () => () => {},
            resolve: async () => {
                rpcHarness.calls.push({ method: params.method, payload: params.payload });
                if (!rpcHarness.impl) throw new Error('rpcHarness.impl not configured');
                return await rpcHarness.impl({ method: params.method, payload: params.payload });
            },
        });
    }),
}));

import { fetchDaemonMemorySettings } from '@/sync/domains/memory/fetchDaemonMemorySettings';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { fetchDaemonMemoryStatus } from '@/sync/domains/memory/fetchDaemonMemoryStatus';
import { DEFAULT_MEMORY_SETTINGS } from '@happier-dev/protocol/memory/memorySettings';

function buildMultiPluginProjectionFixture(pluginCount: number, targetPluginId: string) {
    const pluginIds = [targetPluginId, ...Array.from({ length: pluginCount - 1 }, (_, i) => `qa.plugin-${i}`)];
    const installedPackagesById = Object.fromEntries(pluginIds.map((id) => [
        id,
        { id, displayName: id, enabled: true, source: { kind: 'local', locator: `/plugins/${id}` } },
    ]));
    const actionsById = Object.fromEntries(pluginIds.flatMap((pluginId) =>
        Array.from({ length: 4 }, (_, idx) => {
            const id = `action-${idx}`;
            return [`${pluginId}/${id}`, {
                id,
                pluginId,
                occurrenceId: `${pluginId}:1`,
                title: `${pluginId} action ${idx}`,
                description: `Detailed declaration for ${pluginId} action ${idx} `.repeat(32),
                scopes: ['global'],
                surfaces: ['ui'],
                placementBindings: [],
                execution: { target: 'daemon' },
                dangerLevel: 'safe',
                available: true,
            }];
        }),
    ));
    const pluginUiEntries = Object.fromEntries<unknown>(pluginIds.map((pluginId) => [
        `translations:${pluginId}`,
        {
            id: `translations:${pluginId}`,
            pluginId,
            occurrenceId: `${pluginId}:1`,
            contributionKind: 'translations',
            locales: ['en'],
            bundles: { en: { description: `Translations bundle for ${pluginId} `.repeat(32) } },
        },
    ]));
    const listExtensionId = `listExtension:${targetPluginId}:stage`;
    pluginUiEntries[listExtensionId] = {
        id: listExtensionId, pluginId: targetPluginId, occurrenceId: `${targetPluginId}:1`, contributionKind: 'listExtension',
        identity: { pluginId: targetPluginId, localId: 'stage' },
        listExtension: { id: 'stage', entity: 'sessionWork', filterFields: [{
            id: 'stage', title: 'Stage', source: { factKey: 'stage' }, value: { kind: 'set' },
        }] },
    };
    const connectedAccountsEntries = Object.fromEntries(pluginIds.slice(0, 20).map((pluginId) => [
        `${pluginId}/account`,
        {
            id: 'account',
            serviceId: 'account',
            pluginId,
            title: `Account for ${pluginId} ${'x'.repeat(2000)}`,
            provenance: 'external',
            sourceKind: 'installed',
            authentication: {
                defaultModeId: 'oauth',
                modes: [{
                    id: 'oauth',
                    kind: 'oauthAuthorizationCode',
                    callbackUrl: 'http://127.0.0.1:4000/auth/callback',
                    pkce: 'required',
                    outcomeReconciliation: 'providerCheck',
                }],
            },
            capabilities: [],
            availability: { state: 'available', reason: 'resolved' },
            diagnostics: [],
        },
    ]));
    const composerControlsEntries = Object.fromEntries(pluginIds.slice(0, 20).map((pluginId) => [
        `${pluginId}/control`,
        {
            id: `${pluginId}/control`,
            pluginId,
            identity: { pluginId, localId: 'control' },
            occurrenceId: `${pluginId}:1`,
            definition: {
                id: 'control',
                label: `Control ${'y'.repeat(2400)}`,
                icon: 'preview',
                interaction: { kind: 'action', action: 'action-0' },
            },
        },
    ]));
    const projection = PluginProjectionV2Schema.parse({
        v: 2,
        generation: 1,
        installedPackagesById,
        actionsById,
        familiesById: {
            pluginUi: { family: 'pluginUi', entriesById: pluginUiEntries },
            connectedAccounts: { family: 'connectedAccounts', entriesById: connectedAccountsEntries },
            composerControls: { family: 'composerControls', entriesById: composerControlsEntries },
        },
    });
    return buildDeferredDaemonProjectionSections({
        protocolVersion: 1,
        projectionDigest: 'a'.repeat(64),
        projection,
    });
}

async function measureDeferredHydration(
    snapshot: ReturnType<typeof buildDeferredDaemonProjectionSections>,
    sections: readonly string[] | undefined,
    initialReply?: ReturnType<typeof snapshot.describe>,
) {
    const manifest = initialReply ?? snapshot.manifest;
    let rpcPages = initialReply ? 1 : 0;
    let wireBytes = initialReply ? Buffer.byteLength(JSON.stringify(initialReply), 'utf8') : 0;
    const hydrated = await readDeferredProjection({
        manifest,
        ...(sections !== undefined ? { sections } : {}),
        held: new Map(),
        read: async (digest, offset, includeDigests) => {
            const reply = snapshot.read(digest, offset, includeDigests);
            rpcPages += 1;
            wireBytes += Buffer.byteLength(JSON.stringify(reply), 'utf8');
            return reply;
        },
    });
    return { rpcPages, wireBytes, hydrated };
}

describe('W73-NETWORK-WIRE-STORAGE-P2: UI network wire-size & RPC coalescing cost contracts', () => {
    afterEach(() => {
        rpcHarness.calls.length = 0;
        rpcHarness.impl = null;
        resetAdmittedMachineRpcReadsForTests();
    });

    it('coalesces concurrent identical daemon memory read RPCs while issuing each write without read admission', async () => {
        let releaseGate!: () => void;
        const gate = new Promise<void>((resolveGate) => { releaseGate = resolveGate; });
        rpcHarness.impl = async ({ method }) => {
            await gate;
            if (method === RPC_METHODS.DAEMON_MEMORY_SETTINGS_GET || method === RPC_METHODS.DAEMON_MEMORY_SETTINGS_SET) {
                return DEFAULT_MEMORY_SETTINGS;
            }
            if (method === RPC_METHODS.DAEMON_MEMORY_STATUS) {
                return {
                    v: 1,
                    enabled: true,
                    indexMode: 'hints',
                    hintsIndexReady: true,
                    deepIndexReady: false,
                    activeIndexReady: true,
                    embeddingsEnabled: false,
                    embeddingsMode: 'disabled',
                    embeddingsPresetId: null,
                    embeddingsProviderKind: null,
                    embeddingsModelId: null,
                    embeddingsRuntimeState: 'unavailable',
                    embeddingsUsingFallback: false,
                    tier1DbPath: null,
                    deepDbPath: null,
                    tier1DbBytes: null,
                    deepDbBytes: null,
                };
            }
            throw new Error(`unexpected method ${method}`);
        };

        const reads = Promise.all([
            fetchDaemonMemorySettings({ serverId: 'srv-1', machineId: 'm-1' }),
            fetchDaemonMemorySettings({ serverId: 'srv-1', machineId: 'm-1' }),
            fetchDaemonMemorySettings({ serverId: 'srv-1', machineId: 'm-1' }),
            fetchDaemonMemorySettings({ serverId: 'srv-1', machineId: 'm-1' }),
            fetchDaemonMemoryStatus({ serverId: 'srv-1', machineId: 'm-1' }),
            fetchDaemonMemoryStatus({ serverId: 'srv-1', machineId: 'm-1' }),
            fetchDaemonMemoryStatus({ serverId: 'srv-1', machineId: 'm-1' }),
            fetchDaemonMemoryStatus({ serverId: 'srv-1', machineId: 'm-1' }),
        ]);
        const write = {
            serverId: 'srv-1',
            machineId: 'm-1',
            method: RPC_METHODS.DAEMON_MEMORY_SETTINGS_SET,
            payload: DEFAULT_MEMORY_SETTINGS,
        };
        const writes = Promise.all([machineRpcWithServerScope(write), machineRpcWithServerScope(write)]);
        releaseGate();
        await Promise.all([reads, writes]);

        const settingsReads = rpcHarness.calls.filter((c) => c.method === RPC_METHODS.DAEMON_MEMORY_SETTINGS_GET);
        const statusReads = rpcHarness.calls.filter((c) => c.method === RPC_METHODS.DAEMON_MEMORY_STATUS);
        const settingsWrites = rpcHarness.calls.filter((c) => c.method === RPC_METHODS.DAEMON_MEMORY_SETTINGS_SET);
        expect(settingsReads).toHaveLength(1);
        expect(statusReads).toHaveLength(1);
        expect(settingsWrites).toHaveLength(2);
    });

    it('receives the Sessions list declarations in one cold Describe without unrelated UI entries', async () => {
        const pluginId = 'happier.triage';
        const built = buildMultiPluginProjectionFixture(60, pluginId);
        const { rpcPages, hydrated } = await measureDeferredHydration(built, LIST_EXTENSION_PROJECTION_SECTIONS,
            built.describe(LIST_EXTENSION_PROJECTION_SECTIONS));
        expect(rpcPages).toBe(1);
        expect(Object.keys(hydrated?.projection.familiesById.pluginUi?.entriesById ?? {})).toEqual([
            `listExtension:${pluginId}:stage`,
        ]);
    });

    it('reads list extensions from the full UI family when the answering Machine has an older manifest', async () => {
        const pluginId = 'happier.triage';
        const built = buildMultiPluginProjectionFixture(3, pluginId);
        const legacy = { ...built.describe(['familiesById.pluginUi']) };
        Reflect.deleteProperty(legacy, 'listExtensions');
        const { hydrated } = await measureDeferredHydration(built, LIST_EXTENSION_PROJECTION_SECTIONS,
            legacy);
        expect(hydrated?.projection.familiesById.pluginUi?.entriesById[`listExtension:${pluginId}:stage`]).toBeDefined();
    });

    it('proves narrowed projection sections slash cold RPC wire bytes on 60-plugin fixtures and are wired on all target surfaces', async () => {
        const built = buildMultiPluginProjectionFixture(60, 'happier.triage');
        const complete = await measureDeferredHydration(built, undefined);
        const diagnostics = await measureDeferredHydration(built, PLUGIN_EXECUTION_ORIGIN_CANDIDATE_SECTIONS);
        const fullUi = await measureDeferredHydration(built, PLUGIN_UI_SECTIONS);
        const listExt = await measureDeferredHydration(built, LIST_EXTENSION_PROJECTION_SECTIONS);
        const widePluginUi = await measureDeferredHydration(built, pluginUiSections('happier.triage'));
        const narrowMountedUi = await measureDeferredHydration(built, mountedPluginUiSections('happier.triage'));
        const wideAutoEvent = await measureDeferredHydration(built, PLUGIN_EVENT_AUTOMATION_SECTIONS);
        const narrowAutoEvent = await measureDeferredHydration(
            built,
            slicePluginSections([...MOUNTED_PLUGIN_UI_SECTIONS, 'automationEligibleEvents'], 'happier.triage'),
        );

        expect(diagnostics.wireBytes).toBeLessThan(complete.wireBytes * 0.15);
        expect(listExt.wireBytes).toBeLessThan(fullUi.wireBytes * 0.5);
        expect(narrowMountedUi.wireBytes).toBeLessThan(widePluginUi.wireBytes * 0.6);
        expect(narrowAutoEvent.wireBytes).toBeLessThan(wideAutoEvent.wireBytes * 0.25);

        // Verify each targeted clean UI surface passes its narrowed projection/exact demand (no unprojected defaults).
        const uiRoot = resolve(__dirname, '../..');
        const readUi = (rel: string) => readFileSync(resolve(uiRoot, rel), 'utf8');

        expect(readUi('components/settings/plugins/diagnostics/PluginDiagnosticsScreen.tsx')).toContain('projectionSections: PLUGIN_EXECUTION_ORIGIN_CANDIDATE_SECTIONS');
        expect(readUi('components/settings/plugins/development/PluginDevelopmentScreen.tsx')).toContain('projectionSections: PLUGIN_EXECUTION_ORIGIN_CANDIDATE_SECTIONS');
        expect(readUi('components/projects/deployments/DeploymentEnvironmentRows.tsx')).toContain('sections={LIST_EXTENSION_PROJECTION_SECTIONS}');
        expect(readUi('components/plugins/surfaces/MountedPluginActionControls.tsx')).toContain('sections={mountedPluginUiSections(contributedPluginId)}');
        expect(readUi('components/sessions/reviews/findings/ReviewFindingRow.tsx')).toContain('sections={mountedPluginUiSections(TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1)}');
        const widgetSrc = readUi('components/widgets/surface/WidgetSurface.tsx');
        expect(widgetSrc.match(/sections=\{mountedPluginUiSections\(/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
        const gapSrc = readUi('components/automations/screens/AutomationHistoryGapRecoveryAction.tsx');
        expect(gapSrc).toContain('exact:');
        expect(gapSrc).toContain('slicePluginSections(');
        expect(readUi('components/settings/connectedServices/setup/useConnectedAccountPurposeSetup.ts')).toContain('exact:');
        expect(readUi('components/settings/machines/managed/useManagedProvisioners.ts')).toContain('exact:');
        expect(readUi('components/settings/teams/shared/TeamSharedKindScreen.tsx')).toContain('exact: true');
    });
});
