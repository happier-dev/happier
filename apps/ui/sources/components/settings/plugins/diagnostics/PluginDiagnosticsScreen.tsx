import * as React from 'react';
import { useIsFocused } from '@/components/appShell/workspace/destinationRoute';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { MachineAdministrationTargetSelector } from '@/components/settings/machines/MachineAdministrationTargetSelector';

import { PluginDiagnosticsSnapshotSection } from '../PluginMarketplaceSections';
import { PluginAccountDataEraseRecoverySection } from '../PluginAccountDataEraseRecoverySection';
import { PluginReadOnlySnapshotNotice } from '../PluginReadOnlySnapshotNotice';
import { PLUGIN_EXECUTION_ORIGIN_CANDIDATE_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import { usePluginSettingsScreenState } from '../model/usePluginSettingsScreenState';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';

/**
 * Settings → Plugins → Diagnostics.
 *
 * Advanced daemon and catalog evidence for the selected machine, deliberately
 * off the discovery path so a normal install never walks past it. It consumes
 * the same canonical screen-state owner as the rest of the plugin surfaces.
 */
export const PluginDiagnosticsScreen = React.memo(function PluginDiagnosticsScreen() {
    const isFocused = useIsFocused();
    const state = usePluginSettingsScreenState({ focused: isFocused, projectionSections: PLUGIN_EXECUTION_ORIGIN_CANDIDATE_SECTIONS });

    const unselected = state.administrationTargetSelection.state.kind === 'unselected';
    return (
        <ItemList style={{ paddingTop: 0 }}>
            <SettingsPageHeader
                description={t('settingsPlugins.developerDiagnosticsSubtitle')}
                actions={(
                    /* Diagnostics are a property of one machine, so it is named first. */
                    <MachineAdministrationTargetSelector
                        selection={state.administrationTargetSelection}
                        testIDPrefix="settings.plugins.diagnostics.target"
                        groupTitle={t('settingsPlugins.administrationMachineTitle')}
                        presentation="chip"
                    />
                )}
            />
            {/* No machine chosen is not a disconnect: the chip above is the next action. */}
            {state.readOnlySnapshotNotice && !unselected ? (
                <PluginReadOnlySnapshotNotice
                    testID="settings.plugins.diagnostics.readOnlySnapshot"
                    reason={state.readOnlySnapshotNotice.reason}
                    onRetry={state.refreshPluginTruth}
                />
            ) : null}
            {/* Diagnostics belong to one Machine: until one is chosen there is nothing to say "none" about. */}
            {unselected ? (
                <ItemGroup title={t('settingsPlugins.diagnosticsSnapshotTitle')}>
                    <SurfaceStateCard testID="settings.plugins.diagnostics.noTarget" size="line" kind="empty"
                        title={t('settingsPlugins.targetSelection.chooseMachine')} />
                </ItemGroup>
            ) : <PluginDiagnosticsSnapshotSection diagnostics={state.currentDiagnostics} />}
            {/*
              * Data a removed plugin left in the Account. It needs the plugin's
              * id, which is known here from its diagnostics or from the reader,
              * and on each installed plugin's own page.
              */}
            <PluginAccountDataEraseRecoverySection testID="settings.plugins.accountDataErase" />
        </ItemList>
    );
});

export default PluginDiagnosticsScreen;
