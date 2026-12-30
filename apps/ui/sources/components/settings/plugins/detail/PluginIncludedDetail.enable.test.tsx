import * as React from 'react';
import { resolve } from 'node:path';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { PLUGIN_PROJECT_SCOPE_SET_ACTION_ID } from '@happier-dev/protocol/actions/pluginAccountAdministrationActionIds';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentReadActionOutputV1Schema,
    PluginAvailabilityIntentSetActionInputV1Schema, PluginAvailabilityIntentSetActionOutputV1Schema,
    PluginAvailabilityIntentsListActionOutputV1Schema, PluginAvailabilityMaterializationsReadActionOutputV1Schema,
    type PluginAvailabilityIntentSetActionInputV1 } from '@happier-dev/protocol/plugins/availability';
import type { PluginAccountPluginIntentV1 } from '@happier-dev/protocol/plugins/availability/v1';
import { projectBundledPluginUiDeclaration } from '../../../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs';
import { readIndexedBundledDeclarationManifest } from '../../../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineAdministrationTargetSelectionFixture } from '@/dev/testkit/fixtures/machineAdministrationTargetSelectionFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installBundledPluginUiDeclarationsForTest } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import type { PluginSettingsScreenState } from '../model/usePluginSettingsScreenState';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/settings/plugins/happier.telemetry' }).module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
const { PluginDetailView } = await import('./PluginDetailScreen');
const { retirePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');

afterEach(async () => { await standardCleanup(); await account.reset(); });

/** A Home with no computer, as the settings screen state describes it. */
function noMachineState(): PluginSettingsScreenState {
    const state = {
        installedPluginById: new Map(),
        installedPlugins: [],
        pluginProjectionById: {},
        readOnlySnapshotNotice: { reason: 'noTarget', need: { kind: 'noMachine' } },
        pluginTruthSettled: true,
        refreshPluginTruth: vi.fn(async () => {}),
        administrationTargetSelection: createMachineAdministrationTargetSelectionFixture({ machines: [], selectedMachineId: null }),
    } satisfies Pick<PluginSettingsScreenState, 'installedPluginById' | 'installedPlugins' | 'pluginProjectionById'
        | 'readOnlySnapshotNotice' | 'pluginTruthSettled' | 'refreshPluginTruth' | 'administrationTargetSelection'>;
    // Boundary fixture: this no-target arm reads only the typed fields above.
    return state as unknown as PluginSettingsScreenState;
}

const renderDetail = (pluginId: string) => renderScreen(
    <ListPresentationProvider value="page" pageNoticeActive={false}>
        <PluginDetailView pluginId={pluginId} state={noMachineState()} presentation="page" />
    </ListPresentationProvider>,
);

it('enables an included plugin through the Home while the Account has no computer, and shows it enabled when reopened', async () => {
    const declaration = await projectBundledPluginUiDeclaration({ packageName: '@happier-dev/plugins-telemetry', packageVersion: '0.0.0',
        manifest: readIndexedBundledDeclarationManifest(
            resolve(import.meta.dirname, '../../../../../../cli/assets/bundled-plugin-manifests/telemetry.json')), artifactGraphs: [] });
    installBundledPluginUiDeclarationsForTest([declaration]);
    const { pluginId } = declaration;
    await account.restore({ accountId: 'account-a', currentAccount: true, serverIdentityId: 'srv_included_enable', machines: [] });

    // The Home, as it answers an Account that has enabled nothing yet.
    let intent: PluginAccountPluginIntentV1 | null = null;
    const attempts: PluginAvailabilityIntentSetActionInputV1[] = [];
    const answer = (path: string, response: Parameters<typeof account.home.answer>[2]) => account.home.answer(account.serverId, path, response);
    answer(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'],
        { body: PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse({ availabilityCursor: 4, snapshots: [] }) });
    answer(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'], {
        select: () => ({ body: PluginAvailabilityIntentsListActionOutputV1Schema.parse({ availabilityCursor: 4,
            pluginIds: intent ? [pluginId] : [], failedPluginIds: [], intentReads: [{ pluginId, response:
                PluginAvailabilityIntentReadActionOutputV1Schema.parse({ availabilityCursor: 4, hostingCapability: { enabled: false },
                    intent, release: null, uiArtifacts: [], packageAssets: [] }) }] }) }),
    });
    answer(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.release.read'],
        { status: 404, body: { error: 'plugin_release_not_found' } });
    answer(PluginAvailabilityActionHttpPathsV1[PLUGIN_PROJECT_SCOPE_SET_ACTION_ID], { select: body => {
        const input = PluginAvailabilityIntentSetActionInputV1Schema.parse(body);
        attempts.push(input);
        if (input.expectedRevision !== (intent?.revision ?? null)) return { status: 409, body: { error: 'plugin_intent_revision_conflict' } };
        const response = PluginAvailabilityIntentSetActionOutputV1Schema.parse({ intent: { pluginId, desiredVersion: input.desiredVersion,
            enabled: input.enabled, offlineUiHosting: input.offlineUiHosting,
            writableCollections: declaration.collectionContracts, revision: intent?.revision ?? 'intent-1' } });
        intent = response.intent;
        return { body: response };
    } });
    await getSyncSingleton().refreshPluginAccountAvailability();

    const rowId = `settings.plugins.detail.${pluginId}.accountRelease`;
    const open = async () => {
        const screen = await renderDetail(pluginId);
        await waitForHomeGovernance(() => expect(screen.findByTestId(rowId)).not.toBeNull());
        return screen;
    };
    const first = await open();
    expect(first.getTextContent()).not.toContain('common.enabled');
    // "0.0.0" is a placeholder, not something to choose.
    expect(first.getTextContent()).not.toContain('0.0.0');
    await first.pressByTestIdAsync(rowId);
    await waitForHomeGovernance(() => expect(first.getTextContent()).toContain('common.enabled'));
    expect(attempts).toEqual([{ pluginId, desiredVersion: null, enabled: true, offlineUiHosting: 'disabled',
        writableCollections: [], expectedRevision: null }]);
    await first.unmount();

    const again = await open();
    await waitForHomeGovernance(() => expect(again.getTextContent()).toContain('common.enabled'));
    await again.pressByTestIdAsync(rowId);
    await waitForHomeGovernance(() => expect(attempts).toHaveLength(2));
    expect(attempts[1]).toMatchObject({ enabled: true, desiredVersion: null, expectedRevision: 'intent-1' });
    await waitForHomeGovernance(() => expect(again.getTextContent()).toContain('common.enabled'));

    // Every change withdraws the Account's answer until the Home is read again; the page keeps what it said.
    await act(async () => { retirePluginAccountAvailabilityProjection([pluginId]); await new Promise(settled => setTimeout(settled, 0)); });
    expect(again.findByTestId(rowId)).not.toBeNull();
    expect(again.getTextContent()).toContain('common.enabled');
});

it('says that a plugin Happier does not ship needs a computer that has it', async () => {
    await account.restore({ accountId: 'account-a', currentAccount: true, serverIdentityId: 'srv_private_enable', machines: [] });
    const screen = await renderDetail('example.private');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('settingsPlugins.targetSelection.noMachineWithPlugin'));
    expect(screen.findByTestId('settings.plugins.detail.example.private.accountRelease')).toBeNull();
});
