import { afterEach, describe, expect, it, vi } from 'vitest';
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
    mountedPluginUiSections,
    pluginDetailSections,
    pluginUiSections,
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

import {
    machineCapabilitiesDescribe,
    machineCapabilitiesDetect,
    machineCapabilitiesInvoke,
} from './capabilities';
import { machinePluginSettingsGet } from './machineContributionRegistryProjection';

function buildMultiPluginProjectionFixture(pluginCount: number, targetPluginId: string) {
    const pluginIds = [targetPluginId, ...Array.from({ length: pluginCount - 1 }, (_, i) => `qa.plugin-${i}`)];
    const installedPackagesById = Object.fromEntries(pluginIds.map((id) => [
        id,
        { id, displayName: id, enabled: true, source: { kind: 'local', locator: `/plugins/${id}` } },
    ]));
    const actionsById = Object.fromEntries(pluginIds.flatMap((pluginId) =>
        Array.from({ length: 6 }, (_, idx) => {
            const id = `action-${idx}`;
            return [`${pluginId}/${id}`, {
                id,
                pluginId,
                occurrenceId: `${pluginId}:1`,
                title: `${pluginId} action ${idx}`,
                description: `Detailed declaration for ${pluginId} action ${idx} `.repeat(48),
                scopes: ['global'],
                surfaces: ['ui'],
                placementBindings: [],
                execution: { target: 'daemon' },
                dangerLevel: 'safe',
                available: true,
            }];
        }),
    ));
    const pluginUiEntries = Object.fromEntries(pluginIds.map((pluginId) => [
        `translations:${pluginId}`,
        {
            id: `translations:${pluginId}`,
            pluginId,
            occurrenceId: `${pluginId}:1`,
            contributionKind: 'translations',
            locales: ['en'],
            bundles: { en: { description: `Translations bundle for ${pluginId} `.repeat(48) } },
        },
    ]));
    const connectedAccountsEntries = Object.fromEntries(pluginIds.slice(0, 20).map((pluginId) => [
        `${pluginId}/account`,
        {
            id: 'account',
            serviceId: 'account',
            pluginId,
            title: `Account for ${pluginId} ${'x'.repeat(2400)}`,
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
        agentsById: {
            codex: {
                id: 'codex',
                title: 'Codex',
                identity: { pluginId: targetPluginId, localId: 'codex' },
                capabilities: { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
            },
        },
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

describe('W71 PERF-CAPTURE-PROVIDERS-1209 RPC cost contracts', () => {
    afterEach(() => {
        rpcHarness.calls.length = 0;
        rpcHarness.impl = null;
        resetAdmittedMachineRpcReadsForTests();
    });

    it('Item 1 (plugins-3/4): pluginDetailSections reads only the target plugin slice instead of complete 60-plugin inventory', async () => {
        const targetPluginId = 'happier.document-previews';
        const snapshot = buildMultiPluginProjectionFixture(60, targetPluginId);
        const hydrate = async (sections?: readonly string[]) => {
            let pages = 0;
            let bytes = 0;
            const result = await readDeferredProjection({
                manifest: snapshot.manifest,
                ...(sections ? { sections } : {}),
                held: new Map(),
                read: async (digest, offset, includeDigests) => {
                    const reply = snapshot.read(digest, offset, includeDigests);
                    pages += 1;
                    bytes += new TextEncoder().encode(JSON.stringify(reply)).length;
                    return reply;
                },
            });
            return { pages, bytes, result };
        };

        const complete = await hydrate(undefined);
        const detail = await hydrate(pluginDetailSections(targetPluginId));
        console.info('W71_PLUGIN_DETAIL_COST', JSON.stringify({
            completePages: complete.pages,
            completeBytes: complete.bytes,
            detailPages: detail.pages,
            detailBytes: detail.bytes,
        }));

        expect(pluginDetailSections(targetPluginId)).toBe(pluginDetailSections(targetPluginId));
        expect(Object.keys(detail.result.projection.actionsById)).toHaveLength(6);
        expect(Object.keys(detail.result.projection.familiesById.pluginUi?.entriesById ?? {})).toHaveLength(1);
        expect(Object.keys(detail.result.projection.agentsById)).toHaveLength(1);
        expect(Object.keys(detail.result.projection.familiesById.connectedAccounts?.entriesById ?? {})).toHaveLength(20);
        expect(detail.result.projection.familiesById.composerControls).toBeUndefined();
        expect(detail.pages * 4).toBeLessThan(complete.pages);
        expect(detail.bytes * 4).toBeLessThan(complete.bytes);
    });

    it('Item 4 (channels-1): mountedPluginUiSections skips unrelated whole-catalog families vs pluginUiSections', async () => {
        const targetPluginId = 'happier.channels';
        const snapshot = buildMultiPluginProjectionFixture(30, targetPluginId);
        const hydrate = async (sections: readonly string[]) => {
            let pages = 0;
            let bytes = 0;
            const result = await readDeferredProjection({
                manifest: snapshot.manifest,
                sections,
                held: new Map(),
                read: async (digest, offset, includeDigests) => {
                    const reply = snapshot.read(digest, offset, includeDigests);
                    pages += 1;
                    bytes += new TextEncoder().encode(JSON.stringify(reply)).length;
                    return reply;
                },
            });
            return { pages, bytes, result };
        };

        const broad = await hydrate(pluginUiSections(targetPluginId));
        const mounted = await hydrate(mountedPluginUiSections(targetPluginId));
        console.info('W71_CHANNELS_PAGE_COST', JSON.stringify({
            broadPages: broad.pages,
            broadBytes: broad.bytes,
            mountedPages: mounted.pages,
            mountedBytes: mounted.bytes,
        }));

        expect(Object.keys(mounted.result.projection.actionsById)).toHaveLength(6);
        expect(Object.keys(mounted.result.projection.familiesById.pluginUi?.entriesById ?? {})).toHaveLength(1);
        expect(mounted.result.projection.familiesById.connectedAccounts).toBeUndefined();
        expect(mounted.pages).toBeLessThan(broad.pages);
        expect(mounted.bytes).toBeLessThan(broad.bytes);
    });

    it('Item 5 (new-session/native-fork): concurrent capability & plugin-settings reads coalesce 2 -> 1 while preserving bypassCache and mutation isolation', async () => {
        const createGate = () => {
            let release!: () => void;
            const promise = new Promise<void>((resolve) => { release = resolve; });
            return { promise, release };
        };

        // 1. machineCapabilitiesDescribe coalesces concurrent calls 2 -> 1
        {
            const gate = createGate();
            rpcHarness.impl = async () => {
                await gate.promise;
                return { protocolVersion: 1, capabilities: [], checklists: {} };
            };
            const p1 = machineCapabilitiesDescribe('machine-1', { serverId: 'server-a' });
            const p2 = machineCapabilitiesDescribe('machine-1', { serverId: 'server-a' });
            await Promise.resolve();
            gate.release();
            const [r1, r2] = await Promise.all([p1, p2]);
            expect(r1.supported).toBe(true);
            expect(r2.supported).toBe(true);
            expect(rpcHarness.calls.filter((c) => c.method === RPC_METHODS.CAPABILITIES_DESCRIBE)).toHaveLength(1);
        }

        // 2. machineCapabilitiesDetect coalesces 2 -> 1 when !bypassCache, stays 2 when bypassCache: true
        {
            rpcHarness.calls.length = 0;
            const gate = createGate();
            rpcHarness.impl = async () => {
                await gate.promise;
                return { protocolVersion: 1, results: {} };
            };
            const p1 = machineCapabilitiesDetect('machine-1', { requests: [{ id: 'cli.opencode' }] }, { serverId: 'server-a' });
            const p2 = machineCapabilitiesDetect('machine-1', { requests: [{ id: 'cli.opencode' }] }, { serverId: 'server-a' });
            await Promise.resolve();
            gate.release();
            const [r1, r2] = await Promise.all([p1, p2]);
            expect(r1.supported).toBe(true);
            expect(r2.supported).toBe(true);
            expect(rpcHarness.calls.filter((c) => c.method === RPC_METHODS.CAPABILITIES_DETECT)).toHaveLength(1);

            rpcHarness.calls.length = 0;
            const bypassGate = createGate();
            rpcHarness.impl = async () => {
                await bypassGate.promise;
                return { protocolVersion: 1, results: {} };
            };
            const b1 = machineCapabilitiesDetect('machine-1', { requests: [{ id: 'cli.opencode' }], bypassCache: true }, { serverId: 'server-a' });
            const b2 = machineCapabilitiesDetect('machine-1', { requests: [{ id: 'cli.opencode' }], bypassCache: true }, { serverId: 'server-a' });
            await Promise.resolve();
            bypassGate.release();
            await Promise.all([b1, b2]);
            expect(rpcHarness.calls.filter((c) => c.method === RPC_METHODS.CAPABILITIES_DETECT)).toHaveLength(2);
        }

        // 3. machineCapabilitiesInvoke coalesces preflight probes 2 -> 1 (canonical key order), never bypassCache or mutations
        {
            rpcHarness.calls.length = 0;
            const gate = createGate();
            rpcHarness.impl = async () => {
                await gate.promise;
                return { ok: true, result: { models: [] } };
            };
            const p1 = machineCapabilitiesInvoke('machine-1', { id: 'cli.opencode', method: 'probeModels', params: { cwd: '/repo', timeoutMs: 5000 } }, { serverId: 'server-a' });
            const p2 = machineCapabilitiesInvoke('machine-1', { id: 'cli.opencode', method: 'probeModels', params: { timeoutMs: 5000, cwd: '/repo' } }, { serverId: 'server-a' });
            await Promise.resolve();
            gate.release();
            const [r1, r2] = await Promise.all([p1, p2]);
            expect(r1.supported).toBe(true);
            expect(r2.supported).toBe(true);
            expect(rpcHarness.calls.filter((c) => c.method === RPC_METHODS.CAPABILITIES_INVOKE)).toHaveLength(1);

            rpcHarness.calls.length = 0;
            const mutGate = createGate();
            rpcHarness.impl = async () => {
                await mutGate.promise;
                return { ok: true, result: {} };
            };
            const m1 = machineCapabilitiesInvoke('machine-1', { id: 'tool.systemTasks', method: 'start', params: { name: 'x' } }, { serverId: 'server-a' });
            const m2 = machineCapabilitiesInvoke('machine-1', { id: 'tool.systemTasks', method: 'start', params: { name: 'x' } }, { serverId: 'server-a' });
            await Promise.resolve();
            mutGate.release();
            await Promise.all([m1, m2]);
            expect(rpcHarness.calls.filter((c) => c.method === RPC_METHODS.CAPABILITIES_INVOKE)).toHaveLength(2);
        }

        // 4. machinePluginSettingsGet coalesces concurrent reads 2 -> 1
        {
            rpcHarness.calls.length = 0;
            const gate = createGate();
            rpcHarness.impl = async () => {
                await gate.promise;
                return {
                    protocolVersion: 1,
                    pluginId: 'happier.channels',
                    scope: { kind: 'daemon' },
                    revision: '1',
                    values: {},
                    redactedKeys: [],
                };
            };
            const p1 = machinePluginSettingsGet('machine-1', { serverId: 'server-a', serverIdentityId: 'srv_home', pluginId: 'happier.channels' });
            const p2 = machinePluginSettingsGet('machine-1', { serverId: 'server-a', serverIdentityId: 'srv_home', pluginId: 'happier.channels' });
            await Promise.resolve();
            gate.release();
            const [s1, s2] = await Promise.all([p1, p2]);
            console.info('W71_SETTINGS_GET_RESULT', JSON.stringify({ s1, calls: rpcHarness.calls.length }));
            expect(s1.supported).toBe(true);
            expect(s2.supported).toBe(true);
            expect(rpcHarness.calls.filter((c) => c.method === RPC_METHODS.DAEMON_PLUGIN_SETTINGS_GET)).toHaveLength(1);
        }
    });
});
