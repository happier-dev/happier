import { describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedCurrentLocalPathPluginFixture } from '@/plugins/store/registry/currentState.testkit';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { readCurrentCommittedPluginGenerations } from '@/plugins/store/registry/generationStore';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { resolveExecutablePluginRuntimeRegistry, type ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createMachineServicesRuntime } from './machineServices';
import { MachineServicesDiscoveryResultV1Schema } from '@happier-dev/protocol';

describe('Machine discovery cost contract', () => {
    it('discovers independent adapters concurrently in declaration order and releases cancelled reads', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-discovery-concurrency-'));
        const pluginRoot = join(happyHomeDir, 'plugin');
        const pluginId = 'acme.discovery';
        const ids = ['slow', 'fast', 'failed'];
        const started: string[] = [];
        let releaseSlow = () => {};
        const boundary = createServer((request, response) => {
            started.push(request.url!.slice(1));
            if (request.url === '/slow') releaseSlow = () => { if (!response.writableEnded) response.end('ready'); };
            else response.end('ready');
        });
        await new Promise<void>(resolve => boundary.listen(0, '127.0.0.1', resolve));
        const address = boundary.address();
        if (!address || typeof address === 'string') throw new Error('Missing native boundary');
        const target = { serverId: 'home', machineId: 'machine' };
        const runtime = createMachineServicesRuntime({ target,
            readMetadata: () => ({ status: 'ready', metadataVersion: 1, metadata: { serviceWatchesV1: { v: 1, watches: [] } } }),
            captureMetadataPort() { throw new Error('Discovery must not write watches'); } });
        let registry: ResolvedExecutablePluginRuntimeRegistry | undefined;
        let pending: ReturnType<typeof runtime.execute> | undefined;
        try {
            await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
            await writeFile(join(pluginRoot, '.happier-plugin', 'plugin.json'), JSON.stringify({
                schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Discovery fixture',
                engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 }, entrypoints: { daemon: './daemon.mjs' },
                contributes: { projectNativeAdapters: ids.map(id => ({ id, files: ['native.json'], roles: ['nativeServiceLifecycle'] })) },
            }));
            // Installed adapter native IO is the boundary; activation, capture, cancellation and release stay real.
            await writeFile(join(pluginRoot, 'daemon.mjs'), `export function activate(api) {
                for (const id of ${JSON.stringify(ids)}) api.projectNativeAdapters.register(id, { nativeServiceLifecycle: {
                    async discover(machine, options) {
                        await fetch('http://127.0.0.1:${address.port}/' + id, { signal: options?.signal });
                        if (id === 'failed') throw new Error('Native read failed');
                        return { kind: 'partial', candidates: [{ instance: { adapter: { pluginId: '${pluginId}', localId: id },
                            nativeResourceId: id }, name: id, observation: { phase: 'running', readiness: 'not_reported', endpoint: null } }],
                            failures: [{ kind: 'unavailable', code: id + '_partial' }] };
                    },
                    async inspect() { return { phase: 'running', readiness: 'not_reported', endpoint: null }; }
                } });
            }`);
            await seedCurrentLocalPathPluginFixture({ happyHomeDir, pluginRoot, pluginId, manifestVersion: '1.0.0' });
            const loaded = await loadInstalledPlugins({ happyHomeDir });
            const contributes = createResolvedContributionRegistry(projectLoadedPluginContributes({ loadResult: loaded,
                provenance: 'external', existingAgentIds: new Set() }));
            const generationAuthority = await readCurrentCommittedPluginGenerations(resolvePluginStorePaths({ happyHomeDir }), {});
            if (!generationAuthority) throw new Error('Missing admitted generation');
            registry = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir, contributes, generationAuthority, generation: 1 });
            expect(await pluginReloadController.adoptPreparedRuntimeRegistry({ registry, changedPluginIds: [pluginId],
                durableRevision: registry.durableRevision, runningSessionDisposition: 'retainRunningSessions' })).toMatchObject({ ok: true });
            for (const cancel of [false, true]) {
                started.length = 0;
                const controller = new AbortController();
                pending = runtime.execute({ actionId: 'machines.services.discovery', input: target,
                    context: { surface: 'cli', authority: 'present_user' }, signal: controller.signal });
                try {
                    await vi.waitFor(() => expect(started).toHaveLength(3));
                } finally {
                    if (cancel) controller.abort();
                    releaseSlow();
                }
                const result = await pending;
                if (cancel) expect(result).toMatchObject({ kind: 'unavailable', reason: 'cancelled' });
                else expect(MachineServicesDiscoveryResultV1Schema.parse(result)).toMatchObject({ kind: 'snapshot',
                    candidates: [{ nativeResourceId: 'slow' }, { nativeResourceId: 'fast' }],
                    failures: [{ code: 'slow_partial' }, { code: 'fast_partial' }, { code: 'native_adapter_unavailable' }],
                });
            }
        } finally {
            releaseSlow(); await pending;
            await runtime.dispose();
            // Retirement must settle after successful, failed and cancelled discovery leases release.
            await pluginReloadController.shutdown();
            await registry?.dispose();
            await new Promise<void>(resolve => boundary.close(() => resolve()));
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

});
