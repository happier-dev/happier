import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { PLUGIN_MANIFEST } from '../../../../../../../packages/plugins/klipy/src/manifest';

const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
const bundle = { pluginId: manifest.id, pluginVersion: manifest.version, packageName: '@happier-dev/plugins-klipy',
    displayName: 'KLIPY', entriesById: {}, normalizedManifest: manifest };
// As in the App: first paint has the presentation alone, and the full declaration loads when somebody asks.
afterAll(installBundledPluginUiDeclarationsForTests([{ ...bundle, normalizedManifest: undefined,
    presentationManifest: { ...manifest, contributes: { ...manifest.contributes, settings: [] } }, loadDeclaration: async () => bundle }]));

const { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection, usePluginAccountAvailabilityReader } =
    await import('@/sync/domains/plugins/availability/projection');
const { usePluginSetupSettingsDeclaration } = await import('./useInstalledPluginSetup');

afterEach(async () => { await standardCleanup(); clearPluginAccountAvailabilityProjection(); });

it('finds the settings of a plugin that comes with the App while no computer reports it', async () => {
    const scope = { serverId: 'home', accountId: 'owner' };
    replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    const hook = await renderHook(() => usePluginSetupSettingsDeclaration(manifest.id, null,
        usePluginAccountAvailabilityReader(scope, manifest.id, { observeOnly: true })));
    await vi.waitFor(() => expect(hook.getCurrent()?.contributes.settings).toMatchObject([
        { scope: 'account', fields: [{ id: 'app-key', secret: true }] },
    ]));
});
