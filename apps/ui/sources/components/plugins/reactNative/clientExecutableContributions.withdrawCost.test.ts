import { describe, expect, it, vi } from 'vitest';
import { PluginContributesV2Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import { createPluginReactNativeBundleCache } from './bundleCache';
import { createPluginUiCommonJsLoaderBackend } from './commonJsLoaderBackend';
import { createPluginUiClientExecutableComposition } from './clientExecutableContributions';

describe('clientExecutableContributions withdrawal batching cost contract', () => {
    it('emits 1 revision bump and 1 listener notification when unloading N=50 active plugin contributions', async () => {
        const N = 50;
        const cache = createPluginReactNativeBundleCache();
        const backend = createPluginUiCommonJsLoaderBackend();
        const composition = createPluginUiClientExecutableComposition();
        const accountAuthority = Object.freeze({
            kind: 'account' as const,
            serverId: 'home-a',
            accountId: 'account-a',
            custodyId: 'release-1',
        });

        const activations = Array.from({ length: N }, (_, index) => {
            const pluginId = `acme.batchplugin${index}`;
            const localId = `action-${index}`;
            const artifactId = `artifact-${index}`;
            const exportName = 'activate';
            const target = Object.freeze({
                realm: 'account' as const,
                artifactId,
                exportName,
                platform: 'web' as const,
            });
            const identity = Object.freeze({
                pluginId,
                contributionId: artifactId,
                artifactId,
                artifactDigest: `sha256:${String(index).padStart(64, '0')}`,
                platform: 'web' as const,
            });
            const contributes = PluginContributesV2Schema.parse({
                actions: [{
                    id: localId,
                    title: `Action ${index}`,
                    scopes: ['session'],
                    surfaces: ['ui'],
                    placementBindings: [],
                    dangerLevel: 'safe',
                    execution: {
                        target: 'account',
                        account: { artifactId, exportName },
                    },
                }],
            });
            cache.putInstalledArtifact({
                identity,
                format: 'plainJs',
                bytes: new TextEncoder().encode(
                    `exports.${exportName} = function(api) { api.actions.register(${JSON.stringify(localId)}, async function() { return { ok: true }; }); };`,
                ),
            });
            return {
                pluginId,
                contributes,
                target,
                executionOrigin: null,
                occurrenceId: accountAuthority.custodyId,
                hostUiApiRange: '^1.0.0',
                pluginVersion: '1.0.0',
                cache,
                identity,
                moduleReference: Object.freeze({ exportName }),
                backend,
                authority: accountAuthority,
                isCurrent: () => true,
            };
        });

        const adopted = await composition.reconcile(activations);
        expect(adopted.every(entry => entry.result.ok)).toBe(true);
        for (let index = 0; index < N; index += 1) {
            expect(composition.read({
                family: 'actions',
                pluginId: `acme.batchplugin${index}`,
                localId: `action-${index}`,
                target: activations[index]!.target,
                executionOrigin: null,
                occurrenceId: accountAuthority.custodyId,
            })).not.toBeNull();
        }

        const listener = vi.fn();
        const unsubscribe = composition.subscribe(listener);
        const revisionBeforeUnload = composition.revision();

        await composition.unload();
        unsubscribe();

        for (let index = 0; index < N; index += 1) {
            expect(composition.read({
                family: 'actions',
                pluginId: `acme.batchplugin${index}`,
                localId: `action-${index}`,
                target: activations[index]!.target,
                executionOrigin: null,
                occurrenceId: accountAuthority.custodyId,
            })).toBeNull();
        }

        // Cost contract: unloading N active contributions coalesces withdrawals into
        // 1 revision bump and 1 listener notification instead of N full-snapshot clones.
        expect(composition.revision() - revisionBeforeUnload).toBe(1);
        expect(listener).toHaveBeenCalledTimes(1);
    });
});
