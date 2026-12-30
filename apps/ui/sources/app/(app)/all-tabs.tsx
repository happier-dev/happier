import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { useWorkspaceTabSyncStatus } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { t } from '@/text';
import { SessionAllTabsPageView } from '@/components/sessions/shell/SessionAllTabsOverview';
import { useSessionAllTabsPage } from '@/components/sessions/shell/useSessionAllTabsOpener';

/** All tabs (phone): reached by pulling the session title down. `?sessionId=&serverId=` name where you came from. */
export default function AllTabsScreen() {
    const params = useLocalSearchParams<{ sessionId?: string; serverId?: string }>();
    const page = useSessionAllTabsPage({
        sessionId: typeof params.sessionId === 'string' ? params.sessionId : '',
        serverId: typeof params.serverId === 'string' && params.serverId ? params.serverId : null,
    });
    const synced = useWorkspaceTabSyncStatus() === 'synced';
    const sections = React.useMemo(() => synced
        ? page.snapshot.sections.map(section => section.key === 'openTabs'
            ? { ...section, title: t('phoneNav.allTabs.openTabsSynced') } : section)
        : page.snapshot.sections, [page.snapshot.sections, synced]);
    return (
        <SessionAllTabsPageView
            sections={sections}
            currentKey={page.snapshot.currentKey}
            onOpen={page.open}
            onDone={page.done}
        />
    );
}
