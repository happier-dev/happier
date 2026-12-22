import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { seedCurrentLocalPathPluginFixture } from '@/plugins/store/registry/currentState.testkit';
import { readCurrentCommittedPluginGenerations } from '@/plugins/store/registry/generationStore';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createPluginReloadController } from '../../reload/controller';
import { resolveExecutablePluginRuntimeRegistry } from '../../resolveExecutablePluginRuntimeRegistry';

async function loadDemandAdapterFixture(input: Readonly<{
    happyHomeDir: string;
    pluginId: string;
    daemonSource: string;
}>) {
    const pluginRoot = join(input.happyHomeDir, 'plugin');
    await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
    await writeFile(join(pluginRoot, '.happier-plugin', 'plugin.json'), JSON.stringify({
        schemaVersion: 2,
        id: input.pluginId,
        version: '1.0.0',
        displayName: input.pluginId,
        engines: { happier: '^0.3.0' },
        runtime: { apiVersion: 1 },
        entrypoints: { daemon: './daemon.mjs' },
        activation: { events: [] },
        contributes: {
            projectNativeAdapters: [{ id: 'systemd', files: [], roles: ['nativeServiceLifecycle'] }],
        },
    }));
    await writeFile(join(pluginRoot, 'daemon.mjs'), input.daemonSource);
    await seedCurrentLocalPathPluginFixture({
        happyHomeDir: input.happyHomeDir,
        pluginRoot,
        pluginId: input.pluginId,
        manifestVersion: '1.0.0',
    });
    const loaded = await loadInstalledPlugins({ happyHomeDir: input.happyHomeDir });
    expect(loaded.diagnosticsByPluginId[input.pluginId] ?? []).toEqual([]);
    const contributes = createResolvedContributionRegistry(projectLoadedPluginContributes({
        loadResult: loaded,
        provenance: 'external',
        existingAgentIds: new Set(),
    }));
    const generationAuthority = await readCurrentCommittedPluginGenerations(
        resolvePluginStorePaths({ happyHomeDir: input.happyHomeDir }),
        {},
    );
    if (!generationAuthority) throw new Error('Expected committed fixture generation');
    return { contributes, generationAuthority };
}

describe('resolveProjectNativeAdapter through real resolveExecutablePluginRuntimeRegistry', () => {
    it('returns native_adapter_activation_failed (not native_adapter_retired) when demand activation fails terminally and fences the plugin', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-native-adapter-fail-'));
        const pluginId = 'acme.failing-demand-adapter';
        const controller = createPluginReloadController({ happyHomeDir });
        let registry: Awaited<ReturnType<typeof resolveExecutablePluginRuntimeRegistry>> | undefined;
        try {
            const { contributes, generationAuthority } = await loadDemandAdapterFixture({
                happyHomeDir,
                pluginId,
                daemonSource: `export function activate() { throw new Error('simulated terminal activation failure'); }`,
            });
            registry = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir,
                contributes,
                generationAuthority,
                scopedActionRuntime: { credentials: null, actionsSettingsProvider: createActionSettingsProvider() },
                currentGlobalExternalSessionsRouter: controller.currentGlobalExternalSessions,
                targetedContributions: controller.getTargetedContributionsOwner(),
            });
            const first = await registry.resolveProjectNativeAdapter(
                { pluginId, localId: 'systemd' },
                'nativeServiceLifecycle',
            );
            expect(first).toEqual({ kind: 'refused', code: 'native_adapter_activation_failed' });
            // Subsequent calls after onTerminalActivationFailure has fenced consumerAssembly
            // must keep reporting native_adapter_activation_failed rather than native_adapter_retired.
            const second = await registry.resolveProjectNativeAdapter(
                { pluginId, localId: 'systemd' },
                'nativeServiceLifecycle',
            );
            expect(second).toEqual({ kind: 'refused', code: 'native_adapter_activation_failed' });
        } finally {
            await registry?.dispose();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

    it('activates a healthy demand-loaded native adapter on real resolveExecutablePluginRuntimeRegistry and returns native_adapter_retired only after genuine retirement', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-native-adapter-healthy-'));
        const pluginId = 'acme.healthy-demand-adapter';
        const controller = createPluginReloadController({ happyHomeDir });
        let registry: Awaited<ReturnType<typeof resolveExecutablePluginRuntimeRegistry>> | undefined;
        try {
            const { contributes, generationAuthority } = await loadDemandAdapterFixture({
                happyHomeDir,
                pluginId,
                daemonSource: `
                    export function activate(api) {
                        api.projectNativeAdapters.register('systemd', {
                            nativeServiceLifecycle: {
                                async discover() {
                                    return {
                                        kind: 'ready',
                                        failures: [],
                                        candidates: [{
                                            instance: { adapter: { pluginId: '${pluginId}', localId: 'systemd' }, nativeResourceId: 'user/worker.service' },
                                            name: 'worker.service',
                                            observation: { phase: 'running', readiness: 'not_reported', endpoint: null },
                                        }],
                                    };
                                },
                                async inspect() {
                                    return { phase: 'running', readiness: 'not_reported', endpoint: null };
                                },
                                async stop() {
                                    return { status: 'stopped' };
                                },
                            },
                        });
                    }
                `,
            });
            registry = await resolveExecutablePluginRuntimeRegistry({
                happyHomeDir,
                contributes,
                generationAuthority,
                scopedActionRuntime: { credentials: null, actionsSettingsProvider: createActionSettingsProvider() },
                currentGlobalExternalSessionsRouter: controller.currentGlobalExternalSessions,
                targetedContributions: controller.getTargetedContributionsOwner(),
            });
            const resolved = await registry.resolveProjectNativeAdapter(
                { pluginId, localId: 'systemd' },
                'nativeServiceLifecycle',
            );
            expect(resolved).toMatchObject({ kind: 'ready' });
            if (resolved.kind !== 'ready') return;
            const machine = { serverId: 'srv-1', machineId: 'machine-1' };
            const captured = resolved.lease.captureNativeServiceLifecycle(null, { machine });
            expect(captured).toMatchObject({ kind: 'ready' });
            if (captured.kind !== 'ready') return;
            try {
                const discovered = await captured.lifecycle.discover?.(machine);
                expect(discovered).toMatchObject({
                    kind: 'ready',
                    candidates: [{ name: 'worker.service', instance: { nativeResourceId: 'user/worker.service' } }],
                });
            } finally {
                await captured.release();
            }
            await registry.dispose();
            const afterDispose = await registry.resolveProjectNativeAdapter(
                { pluginId, localId: 'systemd' },
                'nativeServiceLifecycle',
            );
            expect(afterDispose).toEqual({ kind: 'refused', code: 'native_adapter_retired' });
        } finally {
            await registry?.dispose();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });
});
