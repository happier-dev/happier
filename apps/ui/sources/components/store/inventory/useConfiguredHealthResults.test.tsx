import { afterEach, expect, it, vi } from 'vitest';
import { act, flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { createEmptyPluginAccountKvRowV1, setPluginAccountKvEntryV1 } from '@happier-dev/protocol/plugins/data/accountKvV1';
import { PluginAccountAvailabilityIntentReadResponseV1Schema, createPackageAssetArchiveV1 } from '@happier-dev/protocol/plugins/availability';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest/ingest';
import { healthResultCheckpointKey, healthResultProjectionSchema } from '@happier-dev/plugins-machine-services/health-results';
import { plugin } from '../../../../../../packages/plugins/machine-services/src/manifest';
import { replacePluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';
import { storage } from '@/sync/domains/state/storage';
import * as kvClient from '@/sync/api/plugins/data/activePluginAccountKvClient';
import * as watches from '@/sync/api/plugins/data/pluginCollectionChangeWatch';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { useConfiguredHealthResults } from './useConfiguredHealthResults';
import { configuredHealthResultKey } from './configuredHealthResults';

const account = createProviderSettingsAccountHarness();
afterEach(async () => { standardCleanup(); await account.reset(); vi.restoreAllMocks(); });

it('keeps existing source watches and results through the 205-Check progressive publication', async () => {
    await account.restore({ serverIdentityId: 'srv_health_incremental', machines: [] });
    const scope = storage.getState().settingsScope!;
    const parsed = ingestPluginManifestV2(plugin.manifest);
    if (!parsed.ok) throw new Error('Expected bundled health plugin manifest');
    const archive = createPackageAssetArchiveV1({ manifest: parsed.manifest,
        files: parsed.manifest.contributes.resources.flatMap(resource => resource.kind === 'asset' && 'path' in resource
            ? [{ path: resource.path, bytes: new TextEncoder().encode('{}') }] : []) });
    if (!archive) throw new Error('Expected bundled plugin assets');
    const response = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ availabilityCursor: 1,
        hostingCapability: { enabled: false },
        intent: { pluginId: plugin.manifest.id, desiredVersion: plugin.manifest.version, enabled: true,
            offlineUiHosting: 'disabled', writableCollections: [], revision: 'health-incremental' },
        release: { ref: { pluginId: plugin.manifest.id, version: plugin.manifest.version },
            archiveDigestSha256: `sha256:${'a'.repeat(64)}`, normalizedManifest: plugin.manifest,
            collectionContracts: [], uiSlots: [], packageAssetArchive: archive.descriptor },
        packageAssets: [], uiArtifacts: [] });
    await act(async () => replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1,
        intentReads: [{ pluginId: plugin.manifest.id, response }], materializations: [], snapshots: [] } }));
    // The acceptance Account held 205 Checks, published in pages of 100, 100 and 5.
    const sources = Array.from({ length: 205 }, (_, index) => `health-${index}`);
    const row = createEmptyPluginAccountKvRowV1();
    for (const id of sources) setPluginAccountKvEntryV1(row, healthResultCheckpointKey(id), {
        current: healthResultProjectionSchema.parse({ v: 1,
            members: [{ automationId: id, triggerId: id, triggerRevision: 1, sourceSelectorId: id }],
            checks: [{ checkId: 'http', result: { status: 'up', observedAt: 1, evidence: { v: 1, items: [{
                source: { kind: 'alert', label: 'HTTP' }, author: { kind: 'process' }, text: 'Ready' }] } } }],
        }),
    }, undefined);
    account.home.answer(scope.serverId, `GET /v1/account/plugin-storage/${HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1}`,
        { body: { status: 'present', revision: 1, content: { t: 'plain', v: row } } });
    // Measure real registrations while retaining the actual push owner and Account lifetime.
    const registrations = vi.spyOn(watches, 'registerActivePluginCollectionChangeWatch');
    const sourceWatches = () => registrations.mock.calls.filter(([input]) => input.kvKey?.startsWith('health:'));
    let sourceIds: readonly string[] = sources.slice(0, 100);
    const hook = await renderHook(() => useConfiguredHealthResults(useActiveServerAccountScopeLifetime(), true, sourceIds));
    const results = () => {
        const value = hook.getCurrent()?.value;
        return value && !('kind' in value) ? value.results : undefined;
    };
    await vi.waitFor(() => expect(results()?.size).toBe(100));
    expect(sourceWatches()).toHaveLength(100);
    const retained = results()!.get(configuredHealthResultKey(sources[0]!, sources[0]!));
    expect(retained?.state.kind).toBe('available');
    for (const size of [200, 205]) {
        sourceIds = sources.slice(0, size);
        await hook.rerender();
        await vi.waitFor(() => expect(results()?.size).toBe(size));
        expect(results()!.get(configuredHealthResultKey(sources[0]!, sources[0]!))).toBe(retained);
        expect(sourceWatches()).toHaveLength(size);
    }
    const settled = results();
    await hook.rerender(); await flushHookEffects();
    expect(results()).toBe(settled);
    expect(sourceWatches()).toHaveLength(205);
    await account.restore({ accountId: 'other-health-account', serverIdentityId: 'srv_health_incremental', machines: [] });
    await hook.rerender(); await flushHookEffects();
    expect(results()).toBeUndefined();
    await hook.unmount();
});

it('shares 1 KV client and 1 checkpoint watch across M concurrent useConfiguredHealthResults hooks for the same source', async () => {
    await account.restore({ serverIdentityId: 'srv_health_shared_watch', machines: [] });
    const scope = storage.getState().settingsScope!;
    const parsed = ingestPluginManifestV2(plugin.manifest);
    if (!parsed.ok) throw new Error('Expected bundled health plugin manifest');
    const archive = createPackageAssetArchiveV1({ manifest: parsed.manifest,
        files: parsed.manifest.contributes.resources.flatMap(resource => resource.kind === 'asset' && 'path' in resource
            ? [{ path: resource.path, bytes: new TextEncoder().encode('{}') }] : []) });
    if (!archive) throw new Error('Expected bundled plugin assets');
    const response = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ availabilityCursor: 1,
        hostingCapability: { enabled: false },
        intent: { pluginId: plugin.manifest.id, desiredVersion: plugin.manifest.version, enabled: true,
            offlineUiHosting: 'disabled', writableCollections: [], revision: 'health-shared-watch' },
        release: { ref: { pluginId: plugin.manifest.id, version: plugin.manifest.version },
            archiveDigestSha256: `sha256:${'b'.repeat(64)}`, normalizedManifest: plugin.manifest,
            collectionContracts: [], uiSlots: [], packageAssetArchive: archive.descriptor },
        packageAssets: [], uiArtifacts: [] });
    await act(async () => replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1,
        intentReads: [{ pluginId: plugin.manifest.id, response }], materializations: [], snapshots: [] } }));
    const sharedId = 'health-shared-1';
    const row = createEmptyPluginAccountKvRowV1();
    setPluginAccountKvEntryV1(row, healthResultCheckpointKey(sharedId), {
        current: healthResultProjectionSchema.parse({ v: 1,
            members: [{ automationId: sharedId, triggerId: sharedId, triggerRevision: 1, sourceSelectorId: sharedId }],
            checks: [{ checkId: 'http', result: { status: 'up', observedAt: 1, evidence: { v: 1, items: [{
                source: { kind: 'alert', label: 'HTTP' }, author: { kind: 'process' }, text: 'Ready' }] } } }],
        }),
    }, undefined);
    account.home.answer(scope.serverId, `GET /v1/account/plugin-storage/${HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1}`,
        { body: { status: 'present', revision: 1, content: { t: 'plain', v: row } } });
    const kvSpy = vi.spyOn(kvClient, 'createActivePluginAccountKvClient');
    const watchSpy = vi.spyOn(watches, 'registerActivePluginCollectionChangeWatch');
    const sharedIds = [sharedId];
    const useResults = () => useConfiguredHealthResults(useActiveServerAccountScopeLifetime(), true, sharedIds);
    const hooks = await Promise.all([
        renderHook(useResults),
        renderHook(useResults),
        renderHook(useResults),
    ]);
    try {
        for (const hook of hooks) {
            await vi.waitFor(() => {
                const value = hook.getCurrent()?.value;
                expect(value && !('kind' in value) ? value.results.size : 0).toBe(1);
            });
        }
        const sharedWatches = watchSpy.mock.calls.filter(([input]) => input.kvKey === healthResultCheckpointKey(sharedId));
        expect(sharedWatches).toHaveLength(1);
        expect(kvSpy).toHaveBeenCalledTimes(1);
    } finally {
        for (const hook of hooks) await hook.unmount();
    }
});
