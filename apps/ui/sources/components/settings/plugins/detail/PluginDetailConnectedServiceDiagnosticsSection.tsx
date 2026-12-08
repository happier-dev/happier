import * as React from 'react';

import {
    useProjectedConnectedServicesRegistry,
    useProjectedPluginLocalizedTextResolver,
} from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { presentConnectedServiceIndexDiagnostics } from '@/components/settings/connectedServices/model/presentConnectedServiceIndexDiagnostics';
import { resolveConnectedServiceRegistryEntryDisplayName } from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

/** Details from Credentials use the current Account's published service data. */
export function PluginDetailConnectedServiceDiagnosticsSection({ pluginId }: Readonly<{ pluginId: string }>) {
    const registry = useProjectedConnectedServicesRegistry();
    const localizePluginText = useProjectedPluginLocalizedTextResolver();
    const rows = registry.entries.flatMap(entry => {
        if (entry.service?.pluginId !== pluginId) return [];
        const { supportDetails } = presentConnectedServiceIndexDiagnostics({ entry });
        if (!supportDetails) return [];
        const testID = `settings.plugins.detail.${pluginId}.connectedServiceDiagnostic.${entry.service.localId}`;
        return [
            <Item
                key={entry.service.localId}
                testID={testID}
                title={resolveConnectedServiceRegistryEntryDisplayName(entry, t, localizePluginText)}
                subtitle={<Text testID={`${testID}.message`} selectable>{supportDetails}</Text>}
                subtitleLines={0}
                mode="info"
                showChevron={false}
            />,
        ];
    });

    return rows.length > 0 ? <ItemGroup title={t('connectedServicesSettings.servicesTitle')}>{rows}</ItemGroup> : null;
}
