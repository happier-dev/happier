import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { openAccountSettingsRoute } from '@/components/settings/shell/openAccountSettingsRoute';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { PageHeaderMarkSlot } from '@/components/ui/layout/PageHeaderMarkSlot';
import { ItemList } from '@/components/ui/lists/ItemList';
import { HappierBrandMark } from '@/components/ui/media/HappierBrandMark';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';

import { mcpServerDisplayName, mcpServerRoute } from '../collection/mcpServerCollectionModel';
import { useMcpServerCatalogForServer } from '../useMcpServersSettings';

/**
 * A server that another Home holds, opened from that Home's own work (a trigger's History). Settings edit the
 * focused Home's Account, so the page names the server and its Home, and only the person's press goes there.
 */
export const McpServerOtherHomePage = React.memo(function McpServerOtherHomePage(props: Readonly<{
    serverId: string;
    homeId: string;
}>) {
    const { serverId, homeId } = props;
    const router = useRouter();
    const catalog = useMcpServerCatalogForServer(homeId);
    const server = catalog.value?.servers.find(entry => entry.id === serverId);
    const home = useHomeDisplayLabel(getServerProfileById(homeId));
    const title = server ? mcpServerDisplayName(server)
        : catalog.status === 'ready' ? t('settings.mcpServersServerNotFound') : t('settings.mcpServers');
    return (
        <ItemList>
            <PageHeader
                testID="mcp.server.other-home"
                alwaysShowTitle
                markSpan="title"
                leading={server ? (
                    <PageHeaderMarkSlot>
                        <HappierBrandMark brand={catalog.brandMarks?.[serverId] ?? { displayName: title }} pixelSize={28} externallyLabelled />
                    </PageHeaderMarkSlot>
                ) : undefined}
                title={title}
                titlePending={!server && catalog.status === 'loading'}
                description={catalog.status === 'ready' && !server ? undefined : t('settings.mcpServersOtherHome')}
                meta={[{ key: 'home', text: home, icon: 'house' }]}
                primaryAction={{
                    testID: 'mcp.server.other-home.switch',
                    title: t('server.switchToServer'),
                    onPress: () => openAccountSettingsRoute(homeId, () => router.replace(mcpServerRoute(serverId) as never)),
                }}
            />
        </ItemList>
    );
});
