import * as React from 'react';
import type { ColorValue } from 'react-native';

import { Stack, useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useDestinationInstanceKey } from '@/components/appShell/workspace/DestinationInstanceHost';
import { DefaultBackButton } from '@/components/navigation/Header';
import { useAppShellColumn } from '@/components/navigation/shell/appRail/appShellColumnContext';
import { NavigationBackChromeProvider, useNavigationBackControl } from '@/components/ui/layout/NavigationBackChrome';
import { usePageBackControl } from '@/components/ui/layout/usePageBackControl';
import { WorkflowsGate } from '@/components/workflows/gating/WorkflowsGate';
import { WorkflowsDestinationIndex } from '@/components/workflows/library/WorkflowsDestinationIndex';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';

import { WorkflowEventDetailPage } from './WorkflowEventDetail';

/**
 * `/workflows/events`: beside the column (on its Events view) main says what picking an event does; without
 * the column the destination's page opens on Events itself.
 */
export const WorkflowsEventsIndex = React.memo(function WorkflowsEventsIndex() {
    const columnVisible = useAppShellColumn().columnVisible;
    if (!columnVisible) return <WorkflowsDestinationIndex />;
    return <WorkflowsGate surface="destination"><WorkflowEventDetailPage eventKey={null} /></WorkflowsGate>;
});

/** `/workflows/events/<key>`: one observed event, in the main pane or pushed on a phone. */
export const WorkflowsEventDetail = React.memo(function WorkflowsEventDetail() {
    const router = useRouter();
    const params = useLocalSearchParams<{ eventKey?: string }>();
    const eventKey = typeof params.eventKey === 'string' && params.eventKey.length > 0 ? params.eventKey : null;
    const onBack = React.useCallback(() => safeRouterBack({ router, fallbackHref: '/workflows/events' }), [router]);
    const headerLeft = React.useCallback(({ tintColor }: Readonly<{ tintColor?: ColorValue }>) => (
        <DefaultBackButton testID="workflow-event-back" tintColor={tintColor} onPress={onBack} />
    ), [onBack]);
    const hosted = useDestinationInstanceKey() !== null;
    const inheritedBack = useNavigationBackControl();
    const pageBack = usePageBackControl('workflow-event-back', onBack);
    const columnVisible = useAppShellColumn().columnVisible;
    const options = React.useMemo(() => hosted ? {} : { headerLeft }, [headerLeft, hosted]);
    return <>
        <Stack.Screen options={options} />
        <NavigationBackChromeProvider control={columnVisible ? null : hosted ? pageBack : inheritedBack}>
            <WorkflowsGate surface="destination"><WorkflowEventDetailPage eventKey={eventKey} /></WorkflowsGate>
        </NavigationBackChromeProvider>
    </>;
});
