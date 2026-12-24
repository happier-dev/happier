import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { UsageSourcesListV1Schema } from '@happier-dev/protocol/usage/usageSources';
import { createExternalSessionObservationDaemonProjection } from '@/api/session/external/leases/createExternalSessionObservationDaemonProjection';
import { configuration } from '@/configuration';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolvePluginContributes } from '@/plugins/projection/registry/resolvePluginContributions';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createNativeUsageCollector, type NativeUsageSourceDescriptor } from './nativeUsageCollector';
import { createNativeUsageCaptureStoreFixture } from './nativeUsageCaptureStore.testkit';
import { createNativeUsageDaemonRuntime } from './nativeUsageDaemonRuntime';

describe('native Usage discovery activation', () => {
    it('serves the real Agent activation refusal in the native Usage discovery row', async () => {
        await withTempDir('happier-native-activation-refusal-', async directory => {
            const pluginId = 'acme.native-activation-refusal';
            const localId = 'agent';
            const admitted = await createAuthoredAdmittedPluginRuntimeFixture({
                controller: pluginReloadController,
                coldStart: true,
                resolveContributes: async happyHomeDir => createResolvedContributionRegistry(
                    await resolvePluginContributes({ happyHomeDir, pluginIds: [pluginId] }),
                ),
                plugins: [{
                    manifest: createPluginManifestV2Fixture({
                        id: pluginId,
                        contributes: { agents: [{
                            id: localId, title: 'Native usage fixture',
                            runtime: { kind: 'custom' }, primary: 'sessions',
                            capabilities: { surfaces: ['externalSessions'], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
                            surfaces: { externalSession: { sources: [{
                                sourceKind: 'fixture',
                                schema: { fields: [{ name: 'kind', kind: 'literal', value: 'fixture' }] },
                                key: { segments: [{ kind: 'literal', value: 'fixture' }] },
                                instances: [{ kind: 'default', constants: {} }],
                            }] } },
                        }] },
                    }),
                    files: { 'daemon.mjs': 'export function activate(api) { api.actions.register("cloud-environments", async () => ({})); }' },
                }],
            });
            const observation = createExternalSessionObservationDaemonProjection({ publishField: async () => {} });
            const runtime = createNativeUsageDaemonRuntime({
                authority: { serverId: configuration.activeServerId, accountId: 'account', machineId: 'machine' },
                installationId: 'installation', activeServerDir: directory, serverHttpBaseUrl: 'https://native-activation.test',
                token: 'fixture-token', storage: await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') }),
                observation, readCredentials: async () => null, budgetRegistry: new ExecutionBudgetRegistry(),
            });
            try {
                const inventory = UsageSourcesListV1Schema.parse({ sources: await runtime.owner.service.discover() });
                const activation = admitted.registry.targetActivationFacts.find(fact => fact.pluginId === pluginId);
                const diagnostic = activation?.diagnostics.find(item => item.code === 'plugin_activation_failed');
                expect(diagnostic).toMatchObject({
                    code: 'plugin_activation_failed',
                    message: expect.stringContaining('actions/cloud-environments'),
                });
                expect(inventory.sources).toContainEqual(expect.objectContaining({
                    agent: { pluginId, localId }, consent: 'disabled', errorCode: diagnostic?.code,
                }));
            } finally {
                await runtime.dispose();
                await observation.dispose();
                await admitted.dispose();
            }
        });
    });

    it('drops the folderless refusal once the plugin starts again, and keeps the found folder while it does not', async () => {
        await withTempDir('happier-native-activation-recovery-', async directory => {
            const authority = { serverId: 'home', accountId: 'account', machineId: 'machine' };
            const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
            const store = createNativeUsageCaptureStoreFixture({ authority, storage, path: join(directory, 'capture.sealed') });
            const agent = { pluginId: 'happier.agent.codex', localId: 'codex' };
            const refused: NativeUsageSourceDescriptor = { agent, source: { kind: 'codexHome', home: 'user' }, sourceKey: 'default',
                root: null, rootKind: 'default', supported: false, error: 'plugin_activation_failed' };
            const found: NativeUsageSourceDescriptor = { agent, source: { kind: 'codexHome', home: 'user', homePath: directory },
                sourceKey: directory, root: directory, rootKind: 'default', supported: true };
            let descriptor = refused;
            const unused = async () => { throw new Error('Unconsented accounting access'); };
            const collector = createNativeUsageCollector({ authority, storage, store, budgetRegistry: new ExecutionBudgetRegistry(),
                discoverSources: async () => [descriptor], resolveRoot: unused, readAccounting: unused, subscribeSource: unused,
                publishNativeBatch: unused, deleteHistory: unused });
            const roots = async () => (await collector.discover()).map(source => [source.root.path, source.errorCode]);
            const saved = async () => (await store.load()).sources.map(source => source.root);
            try {
                expect(await roots()).toEqual([[null, 'plugin_activation_failed']]);
                descriptor = found;
                expect(await roots()).toEqual([[directory, undefined]]);
                expect(await saved()).toEqual([directory]);
                descriptor = refused;
                expect(await roots()).toEqual([[directory, undefined], [null, 'plugin_activation_failed']]);
                // The folder was already known: a removal on its own is saved too.
                descriptor = found;
                expect(await roots()).toEqual([[directory, undefined]]);
                expect(await saved()).toEqual([directory]);
            } finally { await collector.dispose(); }
        });
    });
});
