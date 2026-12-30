import * as React from 'react';

import { useAppShellColumn } from '@/components/navigation/shell/appRail/appShellColumnContext';
import { WorkflowsColumn } from '@/components/workflows/column/WorkflowsColumn';
import { WorkflowsGate } from '@/components/workflows/gating/WorkflowsGate';
import { Item } from '@/components/ui/lists/Item';
import { readRecurringDataViewDelivery } from '../triggers/accountTriggerRows';
import { formatTriggerSummary } from '../triggers/formatTriggerSummary';
import { useAccountWorkflowEditor } from '../triggers/useAccountWorkflowEditor';
import { useWorkflowTriggerSets } from '../triggers/useWorkflowTriggerSets';

import { WorkflowsLibraryHome } from './WorkflowsLibraryHome';
import { useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { t } from '@/text';
import { View } from 'react-native';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';

const LazyNewAccountTriggerPopover = retryableLazy(async () => ({
    default: (await import('../triggers/AccountTriggersSection')).NewAccountTriggerPopover,
}));

/** New schedule, opened from a saved Data View's own page for the Account that page showed. */
function DataViewSchedule(props: Readonly<{
    artifactId: string;
    title: string;
    anchorRef: React.RefObject<View | null>;
    onRequestClose: () => void;
}>) {
    const [lifetime] = React.useState(captureActiveServerAccountScopeLifetime);
    const { onRequestClose } = props;
    React.useEffect(() => {
        const retirement = lifetime?.onRetire(onRequestClose);
        return () => retirement?.dispose();
    }, [lifetime, onRequestClose]);
    const read = useWorkflowTriggerSets({ scope: 'account_inline' }, lifetime);
    const editor = useAccountWorkflowEditor({ read, accountLifetime: lifetime, titlesEnabled: false });
    if (!lifetime) return null;
    if (editor.popover) return editor.popover;
    const schedules = read.sets.flatMap(set => {
        if (set.hostedDataViewArtifactId !== props.artifactId) return [];
        const trigger = readRecurringDataViewDelivery(set);
        return trigger ? [<Item key={set.automationId} testID={`data-view-schedule:${set.automationId}`}
            title={formatTriggerSummary(trigger)} subtitle={set.name}
            onPress={() => { void editor.open({ automationId: set.automationId, triggerId: trigger.id }, props.anchorRef); }} />] : [];
    });
    return <React.Suspense fallback={null}>
        <LazyNewAccountTriggerPopover anchorRef={props.anchorRef} accountLifetime={lifetime} scheduleOnly
            initialDataView={{ artifactId: props.artifactId, title: props.title }} onRequestClose={onRequestClose}
            savedSchedules={schedules} />
    </React.Suspense>;
}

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
    const params = useLocalSearchParams<{ automationUnavailable?: string; scheduleView?: string; scheduleViewName?: string }>();
    const router = useRouter();
    const frame = React.useRef<View>(null);
    const closeSchedule = useEventCallback(() => router.setParams({ scheduleView: undefined, scheduleViewName: undefined }));
    // Sidebar placement changes the page's chrome, never the lifetime of its tabs or collection draft.
    const content = <WorkflowsGate surface="destination"><WorkflowsColumn surface="page"
        navigationColumnVisible={columnVisible} initialView={props.view} definitionsContent={<WorkflowsLibraryHome />} />
        {params.scheduleView && params.scheduleViewName ? <DataViewSchedule key={params.scheduleView} artifactId={params.scheduleView}
            title={params.scheduleViewName} anchorRef={frame} onRequestClose={closeSchedule} /> : null}</WorkflowsGate>;
    const main = <>{params.automationUnavailable === '1' ? <SurfaceStateCard testID="retired-automation-unavailable"
        size="line" kind="unavailable" title={t('workflows.triggers.legacy.notAvailable')} /> : null}
        <View ref={frame} style={{ flex: 1 }} collapsable={false}>{content}</View>
        </>;
    return main;
});
