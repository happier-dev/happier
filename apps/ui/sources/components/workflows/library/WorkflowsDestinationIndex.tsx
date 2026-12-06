import * as React from 'react';

import { useAppShellColumn } from '@/components/navigation/shell/appRail/appShellColumnContext';
import { WorkflowsColumn } from '@/components/workflows/column/WorkflowsColumn';
import { WorkflowsGate } from '@/components/workflows/gating/WorkflowsGate';

import { WorkflowsLibraryHome } from './WorkflowsLibraryHome';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { t } from '@/text';
import { View } from 'react-native';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';

/**
 * `/workflows`. Beside the Workflows column, main shows the library home, which carries only what the
 * column lacks. Without the column — a phone, or a collapsed column — the column is the destination's
 * Definitions carries the same complete home with descriptions, counts and examples. Runs and
 * Account triggers remain reachable through the existing view and trigger owners.
 */
export const WorkflowsDestinationIndex = React.memo(function WorkflowsDestinationIndex(props: Readonly<{
    /** `/workflows/runs`: beside the column, main holds the Runs table (scene 8 D2); without it the column page opens on Runs. */
    view?: 'runs';
}>) {
    const columnVisible = useAppShellColumn().columnVisible;
    const params = useLocalSearchParams<{ automationUnavailable?: string }>();
    // Sidebar placement changes the page's chrome, never the lifetime of its tabs or collection draft.
    const content = <WorkflowsGate surface="destination"><WorkflowsColumn surface="page"
        navigationColumnVisible={columnVisible} initialView={props.view} definitionsContent={<WorkflowsLibraryHome />} /></WorkflowsGate>;
    const main = <>{params.automationUnavailable === '1' ? <SurfaceStateCard testID="retired-automation-unavailable"
        size="line" kind="unavailable" title={t('workflows.triggers.legacy.notAvailable')} /> : null}
        <View style={{ flex: 1 }} collapsable={false}>{content}</View>
        </>;
    return main;
});
