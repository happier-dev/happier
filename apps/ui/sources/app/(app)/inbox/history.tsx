import * as React from 'react';

import { Stack, useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { DecisionHistoryPage } from '@/components/inbox/history/DecisionHistoryPage';
import { NavigationBackChromeProvider, useNavigationBackControl } from '@/components/ui/layout/NavigationBackChrome';
import { usePhoneDestinationBack } from '@/components/ui/layout/usePageBackControl';
import { useRequireInboxAvailable } from '@/hooks/inbox/useRequireInboxAvailable';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

/** The Inbox's History: earlier answers and approvals, readable after nothing waits any more. */
export function InboxHistoryPage() {
    const enabled = useRequireInboxAvailable();
    const inheritedBack = useNavigationBackControl();
    const phoneBack = usePhoneDestinationBack('decision-history:back', '/inbox');
    // On a phone an open decision is its own page: its head carries the way back to the list.
    const { decision } = useLocalSearchParams<{ decision?: string }>();
    const decisionIsPage = useDeviceType() === 'phone' && Boolean(decision);
    if (!enabled) return null;
    return (
        <>
            <Stack.Screen options={{ title: t('inbox.work.history.open'), headerShown: !decisionIsPage }} />
            <NavigationBackChromeProvider control={phoneBack ?? inheritedBack}>
                <DecisionHistoryPage />
            </NavigationBackChromeProvider>
        </>
    );
}
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
export { InboxHistoryPage as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={InboxHistoryPage} />; }
