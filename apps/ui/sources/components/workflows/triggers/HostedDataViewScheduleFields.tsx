import * as React from 'react';
import type { ConversationNotificationDestinationV1 } from '@happier-dev/channels-protocol/v1';
import type { HostedWorkerSecretPinV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import {
    WorkflowHostedSeriesConditionV1Schema,
    type WorkflowHostedSeriesCondition,
} from '@happier-dev/protocol/workflows/workflowReferenceV1';

import { presentNotificationDestinationSelection } from '@/components/plugins/actions/presentNotificationDestinationSelection';
import { useHostedWorkerSecretChoice } from '@/components/secrets/useHostedWorkerSecretChoice';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readHostedDataViewBacktestInput } from '@/sync/domains/workflows/hostedDataViewAutomation';
import { resolveUiAccountActionFallbackMachineId } from '@/sync/ops/actions/accountActionDeps';
import { t } from '@/text';

import { WorkflowBacktestPreview } from '../editor/WorkflowAnomalyBacktest';
import { workflowPercentChangeDirectionLabels } from '../presentation/workflowConditionPresentation';
import { metricSeriesSeasonalityLabels } from '../presentation/workflowValuePresentation';
import { FieldSelect } from './TriggerPopover';

const fieldId = 'workflows-column-new-trigger';
const resultLabels = {
    read: 'workflows.bi.scheduledRead',
    alert: 'workflows.bi.scheduledAlert',
    digest: 'workflows.bi.scheduledDigest',
} as const;
const conditionLabels = {
    threshold: 'workflows.bi.scheduledThreshold',
    percent_change: 'workflows.condition.percentChangeAdd',
    anomaly: 'workflows.condition.anomalyAdd',
} as const;
const thresholdLabels = { above: 'workflows.bi.scheduledAbove', below: 'workflows.bi.scheduledBelow' } as const;
const TELEGRAM_DELIVERY_CONSENT = { service: 'always_on', purpose: 'telegram_automation_result' } as const;

export type HostedScheduleDeliveryDraft = Readonly<{
    outcome: keyof typeof resultLabels;
    destination: ConversationNotificationDestinationV1 | null;
    credential: HostedWorkerSecretPinV1 | null;
    condition: WorkflowHostedSeriesCondition | null;
}>;

export const initialHostedScheduleDelivery = { outcome: 'read', destination: null, credential: null, condition: null } as const;

export function HostedDataViewScheduleFields({ lifetime, artifactId, draft, onChange }: Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    artifactId: string;
    draft: HostedScheduleDeliveryDraft;
    onChange: (draft: HostedScheduleDeliveryDraft) => void;
}>) {
    const [selecting, setSelecting] = React.useState(false);
    const [destinationUnavailable, setDestinationUnavailable] = React.useState(false);
    const { outcome, destination, condition } = draft;
    const selectDestination = async () => {
        if (!lifetime?.isCurrent() || selecting) return;
        setSelecting(true);
        setDestinationUnavailable(false);
        try {
            const selected = await presentNotificationDestinationSelection({
                host: {
                    serverId: lifetime.scope.serverId, accountLifetime: lifetime,
                    machineId: resolveUiAccountActionFallbackMachineId(lifetime.scope),
                },
                isCurrent: () => lifetime.isCurrent(),
            });
            if (selected.kind === 'notificationDestination' && selected.channel.destination) {
                onChange({ ...draft, destination: selected.channel.destination, credential: null });
            } else if (selected.kind === 'unavailable') {
                setDestinationUnavailable(true);
            }
        } catch {
            setDestinationUnavailable(true);
        } finally {
            setSelecting(false);
        }
    };
    return <>
        <FieldSelect testID={`${fieldId}-result`} title={t('workflows.bi.scheduledResult')}
            items={Object.entries(resultLabels).map(([id, label]) => ({ id, title: t(label) }))}
            selectedId={outcome} onSelect={id => {
                if (id === 'read' || id === 'alert' || id === 'digest') onChange({ ...draft, outcome: id, condition: null });
            }} />
        {outcome === 'alert' ? <HostedConditionFields
            onChange={condition => onChange({ ...draft, condition })} /> : null}
        {outcome === 'alert' && condition ? <WorkflowBacktestPreview
            key={JSON.stringify([artifactId, condition])} conditionKind={condition.kind}
            testID={`${fieldId}-backtest`} accountLifetime={lifetime}
            resolveInput={(accountLifetime, signal) => readHostedDataViewBacktestInput(artifactId, condition, { accountLifetime, signal })} /> : null}
        {outcome === 'read' ? null : <>
            <Item testID={`${fieldId}-destination`} title={t('workflows.bi.scheduledDestination')}
                subtitle={destination ? destination.endpoint.label ?? destination.endpoint.id : t('workflows.bi.scheduledChooseDestination')}
                disabled={!lifetime || selecting} onPress={() => { void selectDestination(); }} />
            {destinationUnavailable ? <SurfaceStateCard size="line" kind="unavailable"
                title={t('workflows.bi.scheduledDestinationUnavailable')} /> : null}
            {lifetime && destination ? <HostedDeliveryCredential lifetime={lifetime}
                value={draft.credential} onChange={credential => onChange({ ...draft, credential })} /> : null}
            <Item title={t(outcome === 'digest' ? 'workflows.bi.scheduledDigestDisclosure' : 'workflows.bi.scheduledMeter')}
                subtitle={outcome === 'digest' ? t('workflows.bi.scheduledMeter') : undefined} showChevron={false} />
        </>}
    </>;
}

function HostedConditionFields({ onChange }: Readonly<{ onChange: (condition: WorkflowHostedSeriesCondition | null) => void }>) {
    const [kind, setKind] = React.useState<WorkflowHostedSeriesCondition['kind']>('threshold');
    const [parameters, setParameters] = React.useState<Record<string, string>>({});
    const [direction, setDirection] = React.useState<string>('above');
    const [seasonality, setSeasonality] = React.useState<string>('none');
    const change = (next: typeof parameters, nextDirection = direction, nextSeasonality = seasonality) => {
        const score = next.value?.trim() ? Number(next.value) : Number.NaN;
        const baseline = { minAbsoluteChange: Number(next.minAbsoluteChange ?? 0), minPercentChange: Number(next.minPercentChange ?? 0), seasonality: nextSeasonality };
        const policy = kind === 'threshold' ? { direction: nextDirection, threshold: score, seasonality: 'none' }
            : kind === 'percent_change' ? { ...baseline, direction: nextDirection, percentThreshold: score }
            : { ...baseline, robustScoreThreshold: score };
        const parsed = WorkflowHostedSeriesConditionV1Schema.safeParse({
            ...policy, kind, cooldownMs: Number(next.cooldown ?? 0) * 60_000,
            series: { kind: 'result', producer: { blockId: 'data-view' }, path: [] },
        });
        onChange(parsed.success ? parsed.data : null);
    };
    const numeric = (id: string, label: string) => <Item title={label} showChevron={false}
        rightElement={<FieldTextInput testID={`${fieldId}-condition-${id}`} value={parameters[id] ?? ''}
            keyboardType="decimal-pad" accessibilityLabel={label} onChangeText={value => {
                const next = { ...parameters, [id]: value };
                setParameters(next);
                change(next);
            }} />} />;
    const directions = kind === 'threshold' ? thresholdLabels : workflowPercentChangeDirectionLabels;
    return <>
        <FieldSelect testID={`${fieldId}-condition`} title={t('workflows.bi.scheduledCondition')}
            items={Object.entries(conditionLabels).map(([id, label]) => ({ id, title: t(label) }))}
            selectedId={kind} onSelect={id => {
                if (id !== 'threshold' && id !== 'percent_change' && id !== 'anomaly') return;
                setKind(id);
                setDirection(id === 'threshold' ? 'above' : 'increase');
                setParameters({});
                setSeasonality('none');
                onChange(null);
            }} />
        {kind === 'anomaly' ? null : <FieldSelect testID={`${fieldId}-condition-direction`}
            title={t(kind === 'threshold' ? 'workflows.bi.scheduledThreshold' : 'workflows.condition.percentChangeDirection')}
            items={Object.entries(directions).map(([id, label]) => ({ id, title: t(label) }))}
            selectedId={direction} onSelect={id => { setDirection(id); change(parameters, id); }} />}
        {numeric('value', t(kind === 'threshold' ? 'workflows.bi.scheduledValue'
            : kind === 'percent_change' ? 'workflows.condition.percentChangeThreshold' : 'workflows.condition.anomalyScore'))}
        {kind !== 'threshold' ? <>
            <FieldSelect testID={`${fieldId}-condition-seasonality`} title={t('workflows.condition.anomalySeasonality')}
                items={Object.entries(metricSeriesSeasonalityLabels).map(([id, label]) => ({ id, title: t(label) }))}
                selectedId={seasonality} onSelect={id => { setSeasonality(id); change(parameters, direction, id); }} />
            {numeric('minAbsoluteChange', t('workflows.condition.anomalyMinAbsolute'))}
            {numeric('minPercentChange', t('workflows.condition.anomalyMinPercent'))}
        </> : null}
        {numeric('cooldown', t('workflows.condition.anomalyCooldownMinutes'))}
        <Item title={t('workflows.condition.anomalyCooldownNote')} showChevron={false} />
    </>;
}

function HostedDeliveryCredential({ lifetime, value, onChange }: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    value: HostedWorkerSecretPinV1 | null;
    onChange: (pin: HostedWorkerSecretPinV1) => void;
}>) {
    const { read, retry, choose } = useHostedWorkerSecretChoice({
        lifetime, value, onChange, consent: TELEGRAM_DELIVERY_CONSENT,
    });
    if (read.status === 'failed') return <SurfaceStateCard size="line" kind="unavailable"
        title={t('projects.deployments.platformLink.homeTokensFailed')} diagnosticCode={read.code}
        action={{ label: t('common.retry'), onPress: retry }} />;
    const choices = read.status === 'ready' ? read.choices : [];
    return <FieldSelect testID={`${fieldId}-credential`} title={t('workflows.bi.scheduledCredential')}
        items={choices.map(choice => ({ id: choice.resourceId, title: choice.name }))}
        selectedId={value?.resourceId ?? null} onSelect={id => {
            const choice = choices.find(entry => entry.resourceId === id);
            if (choice) choose(choice);
        }} />;
}
