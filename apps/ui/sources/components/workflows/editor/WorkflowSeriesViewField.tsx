import * as React from 'react';
import { View } from 'react-native';

import { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/invocation';
import type { WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows/workflowLeafV1';

import { useArtifactTitleProjections } from '@/components/artifacts/useArtifactTitleProjections';
import { Text } from '@/components/ui/text/Text';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readDataViewSeriesSource } from '@/sync/domains/workflows/hostedDataViewAutomation';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { HostedDataViewPicker } from '../triggers/HostedDataViewPicker';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';
import { workflowEditorStyles } from './workflowEditorStyles';

type ActionInput = WorkflowActionLeafV1['input'];

const seriesActionId = formatQualifiedPluginActionId(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1);
const PERIODS = [['hour', 3_600_000], ['day', 86_400_000], ['week', 604_800_000]] as const;

/** The inputs one Data View choice fills in. */
export const WORKFLOW_SERIES_VIEW_FIELDS: readonly string[] = ['viewRef', 'range'];

/** Whether a series step's View is chosen here; a View or period taken from another step keeps its own fields. */
export function choosesWorkflowSeriesView({ actionId, input }: WorkflowActionLeafV1): boolean {
    return actionId === seriesActionId
        && (input.viewRef === undefined || input.viewRef.kind === 'literal')
        && (input.range === undefined || input.range.kind === 'metric_series_range');
}

function readArtifactId(viewRef: ActionInput[string] | undefined): string | null {
    const value = viewRef?.kind === 'literal' ? viewRef.value : null;
    return typeof value === 'object' && value !== null && 'artifactId' in value && typeof value.artifactId === 'string'
        ? value.artifactId : null;
}

/** The Data View a series step reads, chosen by name: its exact version and period length come with it. */
export function WorkflowSeriesViewField(props: Readonly<{
    testID: string;
    input: ActionInput;
    editable: boolean;
    /** The step's revealed issue about its View, in the editor's words. */
    issue?: string;
    onChange: (bindings: ActionInput) => void;
}>): React.ReactElement {
    const editorLifetime = useWorkflowAccountLifetime();
    const lifetime = React.useMemo(() => editorLifetime === undefined ? captureActiveServerAccountScopeLifetime() : editorLifetime, [editorLifetime]);
    const artifactId = readArtifactId(props.input.viewRef);
    const [title] = useArtifactTitleProjections(lifetime?.scope ?? null, artifactId === null ? [] : [artifactId]);
    const [problem, setProblem] = React.useState<string | null>(null);
    const activeRead = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => activeRead.current?.abort(), [lifetime]);
    // The read finishes after the press: it writes onto the step as it is then.
    const onChange = React.useRef(props.onChange);
    onChange.current = props.onChange;

    const choose = async (chosenId: string) => {
        if (!lifetime?.isCurrent()) return;
        activeRead.current?.abort();
        const controller = new AbortController();
        activeRead.current = controller;
        setProblem(null);
        try {
            const { viewRef, granularity: period } = await readDataViewSeriesSource(chosenId, { accountLifetime: lifetime, signal: controller.signal });
            if (controller.signal.aborted) return;
            const granularity = PERIODS.find(([name, ms]) => period === name || period === ms)?.[0];
            if (granularity === undefined) { setProblem(t('workflows.bi.seriesViewNoPeriod')); return; }
            onChange.current({
                viewRef: { kind: 'literal', value: viewRef },
                range: { kind: 'metric_series_range', granularity, seasonality: 'none', previewDays: 30 },
            });
        } catch (error) {
            if (controller.signal.aborted) return;
            const noPeriod = error instanceof WorkflowActionError
                && (error.code === 'period_measure_mapping_required' || error.code === 'series_unavailable');
            setProblem(t(noPeriod ? 'workflows.bi.seriesViewNoPeriod' : 'common.requestFailed'));
        }
    };

    const notice = problem ?? props.issue;
    return <View>
        {props.editable ? <HostedDataViewPicker testID={props.testID} accountLifetime={lifetime}
            selected={artifactId === null ? null : { artifactId, title: title ?? t('workflows.triggers.hosted.view') }}
            onChange={view => fireAndForget(choose(view.artifactId), { tag: 'workflows.seriesView.choose' })} />
            : <Text testID={props.testID} style={workflowEditorStyles.actionFieldLabel}>{title ?? t('workflows.triggers.hosted.view')}</Text>}
        {notice === undefined ? null : <Text accessibilityRole="alert" style={workflowEditorStyles.metaText}>{notice}</Text>}
    </View>;
}
