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

function unselectedState(need: Readonly<{ kind: 'choose' | 'noMachine' }>): PluginSettingsScreenState {
    const unselected = {
        installedPluginById: new Map(),
        installedPlugins: [],
        pluginProjectionById: {},
        readOnlySnapshotNotice: { reason: 'noTarget', need },
        pluginTruthSettled: true,
        refreshPluginTruth: vi.fn(async () => {}),
        administrationTargetSelection: createMachineAdministrationTargetSelectionFixture({
            machines: need.kind === 'choose' ? [{ machineId: 'studio', displayName: 'Studio' }] : [], selectedMachineId: null,
        }),
    } satisfies Pick<PluginSettingsScreenState, 'installedPluginById' | 'installedPlugins' | 'pluginProjectionById'
        | 'readOnlySnapshotNotice' | 'pluginTruthSettled' | 'refreshPluginTruth' | 'administrationTargetSelection'>;
    // Boundary fixture: this no-target arm reads only the typed fields above.
    return unselected as unknown as PluginSettingsScreenState;
}

describe('plugin detail with no Machine chosen', () => {
    it('keeps the plugin id under Technical details when the Home has no Machine to choose', async () => {
        const screen = await renderScreen(
            <ListPresentationProvider value="page" pageNoticeActive={false}>
                <PluginDetailView pluginId="happier.channels" state={unselectedState({ kind: 'noMachine' })} presentation="page" />
            </ListPresentationProvider>,
        );
        expect(screen.findByTestId('settings.plugins.detail.happier.channels.recoveryHeader')).not.toBeNull();
        expect(screen.findByTestId('settings.plugins.detail.readOnlySnapshot')).not.toBeNull();
        expect(screen.findByTestId('settings.plugins.detail.administration.target.chip')).toBeNull();
        expect(screen.getTextContent()).toContain('Channels');
        expect(screen.getTextContent()).not.toContain('happier.channels');
        await screen.pressByTestIdAsync('settings.plugins.detail.happier.channels.technicalDetails.header');
        expect(screen.getTextContent()).toContain('happier.channels');
    });

    it('keeps the plugin named and the Machine choice on the page that asks for it', async () => {
        const state = unselectedState({ kind: 'choose' });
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
