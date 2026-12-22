import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineAdministrationTargetSelectionFixture } from '@/dev/testkit/fixtures/machineAdministrationTargetSelectionFixtures';
import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import type { PluginSettingsScreenState } from '../model/usePluginSettingsScreenState';

installSettingsViewCommonModuleMocks();
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
afterEach(standardCleanup);

const { PluginDetailView } = await import('./PluginDetailScreen');

describe('plugin detail with no Machine chosen', () => {
    it('keeps the plugin named and the Machine choice on the page that asks for it', async () => {
        const unselected = {
            installedPluginById: new Map(),
            installedPlugins: [],
            pluginProjectionById: {},
            readOnlySnapshotNotice: { reason: 'noTarget', need: { kind: 'choose' } },
            pluginTruthSettled: true,
            refreshPluginTruth: vi.fn(async () => {}),
            administrationTargetSelection: createMachineAdministrationTargetSelectionFixture({
                machines: [{ machineId: 'studio', displayName: 'Studio' }], selectedMachineId: null,
            }),
        } satisfies Pick<PluginSettingsScreenState, 'installedPluginById' | 'installedPlugins' | 'pluginProjectionById'
            | 'readOnlySnapshotNotice' | 'pluginTruthSettled' | 'refreshPluginTruth' | 'administrationTargetSelection'>;
        // Boundary fixture: this no-target arm reads only the typed fields above.
        const state = unselected as unknown as PluginSettingsScreenState;
        const screen = await renderScreen(
            <ListPresentationProvider value="page" pageNoticeActive={false}>
                <PluginDetailView pluginId="happier.channels" state={state} presentation="page" />
            </ListPresentationProvider>,
        );
        expect(screen.findByTestId('settings.plugins.detail.happier.channels.recoveryHeader')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Channels');
        expect(screen.findByTestId('settings.plugins.detail.administration.target.chip')).not.toBeNull();
    });
});
