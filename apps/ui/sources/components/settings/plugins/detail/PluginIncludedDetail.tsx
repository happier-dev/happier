import * as React from 'react';
import type { PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';

import { ItemList } from '@/components/ui/lists/ItemList';
import { usePageNoticeActive } from '@/components/ui/lists/listPresentation';
import { t } from '@/text';

import type { PluginReadOnlySnapshotNoticeState } from '../model/pluginMarketplaceModel';
import { pluginNeedsMachine } from '../model/pluginNeedsMachine';
import { PluginReadOnlySnapshotNotice } from '../PluginReadOnlySnapshotNotice';
import { PluginDetailConnectedServiceDiagnosticsSection } from './PluginDetailConnectedServiceDiagnosticsSection';
import { PluginDetailTechnicalDetails } from './PluginDetailDiagnosticsSection';
import { PluginDetailRecoveryHeader, usePluginOpenDestination } from './PluginDetailHeader';

/**
 * A plugin that ships with Happier, in a Home where no computer has reported it: it is part of the App already, so the
 * page says what it does and leads to it. There is no installation to list, follow or remove, and a computer is asked
 * for only when the plugin does nothing without one.
 */
export const PluginIncludedDetail = React.memo(function PluginIncludedDetail(props: Readonly<{
    pluginId: string;
    title: string;
    notice: PluginReadOnlySnapshotNoticeState;
    /** Null while the App still loads what it ships; the page then claims nothing about a computer. */
    declaration: PluginPortableReleaseManifestV1 | null;
    /** The plugin's Account settings, which hold without a computer. */
    children?: React.ReactNode;
}>) {
    const pageNoticeActive = usePageNoticeActive();
    const needsMachine = props.declaration ? pluginNeedsMachine(props.declaration) : null;
    const { destination, open } = usePluginOpenDestination(props.pluginId);
    return (
        <ItemList style={{ paddingTop: 0 }}>
            <PluginDetailRecoveryHeader
                pluginId={props.pluginId}
                title={props.title}
                // A page that needs the computer would only ask for the same one; a contextual page shows what was
                // chosen elsewhere.
                primaryAction={needsMachine === false && destination && !destination.contextual ? {
                    title: t('homeWidgets.open', { destination: destination.title }),
                    testID: `settings.plugins.detail.${props.pluginId}.open`,
                    onPress: open,
                } : undefined}
            />
            {needsMachine && !pageNoticeActive ? (
                <PluginReadOnlySnapshotNotice testID="settings.plugins.detail.readOnlySnapshot" notice={props.notice} />
            ) : null}
            {props.children}
            <PluginDetailTechnicalDetails pluginId={props.pluginId} offersErase />
            <PluginDetailConnectedServiceDiagnosticsSection pluginId={props.pluginId} />
        </ItemList>
    );
});
