import * as React from 'react';

import type { ExperimentStartSeed } from '@/components/experiments/experimentStartDraft';
import { metricCheckTitle } from '@/components/projects/deployments/metricCheckRows';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { ExperimentStart } from '../run/ExperimentStart';
import { WorkflowAccountLifetimeProvider, useWorkflowAccountLifetime } from '../workflowAccountScope';
import { openCheckImproveStart } from './CheckLookInto';
import { findMonitoringMetricCheck, useMonitoringMetricChecks, type MetricCheckIdentity } from './monitoringMetricChecks';
import { readHomeCheckImproveSetup, type HomeCheckImproveSetup } from './viewCheck';

export function CheckImproveOffer(props: Readonly<{
    testID: string;
    size?: 'small';
    lifetime: ServerAccountScopeLifetime;
    setup: HomeCheckImproveSetup;
    reading?: number;
    evidence: string;
}>) {
    const [seed, setSeed] = React.useState<ExperimentStartSeed | null>(null);
    return <>
        <RoundButton testID={props.testID} size={props.size} display="secondary" title={t('experiments.improve')} onPress={() => openCheckImproveStart({
            setup: props.setup, reading: props.reading, evidence: props.evidence, onReview: setSeed,
        })} />
        {seed ? <WorkflowAccountLifetimeProvider value={props.lifetime}>
            <ExperimentStart experimentSeed={seed} serverId={props.lifetime.scope.serverId} onClose={() => setSeed(null)} />
        </WorkflowAccountLifetimeProvider> : null}
    </>;
}

export function CheckReportImprove(props: Readonly<{
    check: MetricCheckIdentity;
    serverId?: string | null;
    evidence: string;
}>) {
    const scoped = useWorkflowAccountLifetime();
    const active = useActiveServerAccountScopeLifetime(scoped === undefined);
    const lifetime = scoped === undefined ? active : scoped;
    const addressed = props.serverId == null || props.serverId === lifetime?.scope.serverId ? lifetime : null;
    const { rows } = useMonitoringMetricChecks(addressed, addressed !== null);
    const metric = findMonitoringMetricCheck(rows, props.check);
    if (!addressed || !metric || metric.sourceKind === 'list') return null;
    const limits = metric.limits.kind === 'available' ? metric.limits.value : [];
    // The report may be from an earlier crossing. Keep its exact evidence, and leave an ambiguous target editable.
    const limit = limits.length === 1 ? limits[0] : undefined;
    return <CheckImproveOffer testID="check-report.improve" lifetime={addressed} evidence={props.evidence}
        setup={readHomeCheckImproveSetup({ name: metricCheckTitle(metric), side: limit?.direction ?? 'either',
            limit: limit?.value ?? null, unit: metric.unit.kind === 'available' ? metric.unit.value : undefined })} />;
}
