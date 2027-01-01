import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { CHANNELS_PLUGIN_ID } from '@happier-dev/channels-protocol/v1';
import { PluginAvailabilityActionHttpPathsV1, PluginMachineMaterializationV1Schema } from '@happier-dev/protocol/plugins/availability';

import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { clearPluginAccountAvailabilityProjection, readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { PLUGIN_MANIFEST } from '../../../../../packages/plugins/channels/src/manifest';

installApprovalCommonModuleMocks({ text: async () => vi.importActual<typeof import('@/text')>('@/text') });
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { useLeveledSettingsPicker } = await import('./useLeveledSettingsPicker');

beforeEach(async () => { await harness.reset(); });
afterEach(async () => {
    standardCleanup();
    clearPluginAccountAvailabilityProjection();
    await harness.reset();
});

it('offers a plugin’s setting at Home before any page of that plugin was opened, and asks for nothing before a start', async () => {
    const { projectBundledPluginUiDeclaration, projectBundledPluginUiFirstPaintDeclaration } = await import(
        '../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs');
    const full = await projectBundledPluginUiDeclaration({ packageName: '@happier-dev/plugins-channels',
        packageVersion: PLUGIN_MANIFEST.version, manifest: PLUGIN_MANIFEST, artifactGraphs: [] });
    const firstPaint = await projectBundledPluginUiFirstPaintDeclaration(full);
    const loadDeclaration = vi.fn(async () => full);
    onTestFinished(installBundledPluginUiDeclarationsForTests([{ ...firstPaint, loadDeclaration }]));

    const serverIdentityId = 'srv_kiln';
    const accountId = 'owner';
    const serverId = await harness.addHome({ name: 'Kiln', serverUrl: 'https://kiln.example', serverIdentityId, accountId, currentAccount: true, active: false });
    const materialization = PluginMachineMaterializationV1Schema.parse({ serverIdentityId, machineId: 'studio',
        materializationId: 'channels', pluginId: CHANNELS_PLUGIN_ID, version: PLUGIN_MANIFEST.version,
        sourceClass: 'bundledFirstParty', portableRelease: false, uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: Date.now() });
    const paths = PluginAvailabilityActionHttpPathsV1;
    harness.answer(serverId, `POST ${paths['account.plugins.availability.intents.list']}`, {
        body: { availabilityCursor: 1, pluginIds: [], intentReads: [], failedPluginIds: [], nextCursor: null } });
    harness.answer(serverId, `POST ${paths['account.plugins.availability.materializations.read']}`, { body: { availabilityCursor: 1,
        inventoryComplete: true, releases: [], snapshots: [{ serverIdentityId, machineId: 'studio', materializations: [materialization] }] } });
    const choices = {};

    const start = await renderHook(() => useLeveledSettingsPicker({ serverId, choices, target: 'request', agent: null }));
    await vi.waitFor(() => expect(readPluginAccountAvailability({ serverId: serverIdentityId, accountId }).readInstalledPlugins()).toMatchObject({ plugins: [{ pluginId: CHANNELS_PLUGIN_ID }] }));
    expect(loadDeclaration).not.toHaveBeenCalled();
    await start.unmount();

    const home = await renderHook(() => useLeveledSettingsPicker({ serverId, choices, target: 'home' }));
    await vi.waitFor(() => expect(home.getCurrent().owners.find(({ owner }) => owner.kind === 'plugin')?.settings
        .map(({ field }) => field.key)).toEqual(['pr-watch-archive-after-merge']));
    await home.unmount();
});
