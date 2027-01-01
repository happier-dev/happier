import * as React from 'react';
import { HOSTED_DATA_VIEW_DELIVERY_CHANNEL_V1, type ConversationNotificationDestinationV1 } from '@happier-dev/channels-protocol/v1';
import type { HostedWorkerSecretPinV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import {
    WorkflowSeriesConditionV1Schema,
    type WorkflowSeriesCondition,
} from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { HappierField, HappierFieldRow, HappierRadioChoiceList, happierPageTextMetrics, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { presentNotificationDestinationSelection } from '@/components/plugins/actions/presentNotificationDestinationSelection';
import { HostedWorkerSecretActionField } from '@/components/sessions/actions/HostedWorkerSecretActionField';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { HOSTED_DATA_VIEW_TELEGRAM_CONSENT, type HostedDataViewAutomationDelivery } from '@/sync/domains/workflows/hostedDataViewDeliveryBroker';
import { readHostedDataViewBacktestInput } from '@/sync/domains/workflows/hostedDataViewAutomation';
import { resolveUiAccountActionFallbackMachineId } from '@/sync/ops/actions/accountActionDeps';
import { t } from '@/text';

import { WorkflowBacktestPreview } from '../editor/WorkflowAnomalyBacktest';
import { workflowPercentChangeDirectionLabels, workflowSeriesConditionKinds, workflowSeriesConditionLabels, workflowThresholdDirectionLabels } from '../presentation/workflowConditionPresentation';
import { metricSeriesSeasonalityLabels } from '../presentation/workflowValuePresentation';
import { FieldSelect } from './TriggerPopover';

const fieldId = 'workflows-column-new-trigger';
const resultLabels = {
    read: 'workflows.bi.scheduledRead',
    alert: 'workflows.bi.scheduledAlert',
    digest: 'workflows.bi.scheduledDigest',
} as const;

export type HostedScheduleDeliveryDraft = Readonly<{
    outcome: keyof typeof resultLabels;
    destination: ConversationNotificationDestinationV1 | null;
    credential: HostedWorkerSecretPinV1 | null;
    condition: WorkflowSeriesCondition | null;
}>;

export const initialHostedScheduleDelivery = { outcome: 'read', destination: null, credential: null, condition: null } as const;

export function readHostedScheduleDelivery(draft: HostedScheduleDeliveryDraft): HostedDataViewAutomationDelivery | undefined {
    const { destination, credential, condition, outcome } = draft;
    if (outcome === 'read') return { kind: 'read' };
    if (outcome === 'alert' && condition && !destination) return { kind: 'alert', condition };
    if (!destination || !credential) return;
    if (outcome === 'alert' && condition) return { kind: 'alert', condition, destination, credential };
    if (outcome === 'digest') return { kind: 'digest', destination, credential };
}

/** What a saved schedule sends: fixed once it is saved, so a fact rather than a choice. */
export function HostedScheduleResultRow({ outcome }: Readonly<{ outcome: HostedScheduleDeliveryDraft['outcome'] }>) {
    return <Item testID={`${fieldId}-saved-result`} mode="info" title={t('workflows.bi.scheduledResult')} detail={t(resultLabels[outcome])}
        subtitle={outcome === 'digest' ? t('workflows.bi.scheduledDigestDisclosure') : undefined} showChevron={false} />;
}

/** "Send an alert · Growth team", so two saved schedules with one cadence read apart. */
export function describeHostedScheduleDelivery(delivery: HostedDataViewAutomationDelivery): string {
    return joinHappierFacts(t(resultLabels[delivery.kind]), delivery.destination?.endpoint.label);
}

export function HostedDataViewScheduleFields({ lifetime, artifactId, draft, onChange, editing }: Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    artifactId: string;
    draft: HostedScheduleDeliveryDraft;
    onChange: (draft: HostedScheduleDeliveryDraft) => void;
    editing?: true;
}>) {
    const [selecting, setSelecting] = React.useState(false);
    const [destinationUnavailable, setDestinationUnavailable] = React.useState<'machine' | 'connection' | null>(null);
    const { outcome, destination, condition } = draft;
    const selectDestination = async () => {
        if (!lifetime?.isCurrent() || selecting) return;
        setSelecting(true);
        setDestinationUnavailable(null);
        try {
            const selected = await presentNotificationDestinationSelection({
                host: {
                    serverId: lifetime.scope.serverId, accountLifetime: lifetime,
                    machineId: resolveUiAccountActionFallbackMachineId(lifetime.scope),
                },
                channelId: `${HOSTED_DATA_VIEW_DELIVERY_CHANNEL_V1.pluginId}/${HOSTED_DATA_VIEW_DELIVERY_CHANNEL_V1.localId}`,
                isCurrent: () => lifetime.isCurrent(),
            });
            if (selected.kind === 'notificationDestination') {
                if (selected.channel.destination) onChange({ ...draft, destination: selected.channel.destination, credential: null });
                else setDestinationUnavailable('connection');
            } else if (selected.kind === 'unavailable') {
                setDestinationUnavailable('machine');
            }
        } catch {
            setDestinationUnavailable('machine');
        } finally {
            setSelecting(false);
        }
    };
    return <>
        {editing ? <HostedScheduleResultRow outcome={outcome} /> : <FieldSelect testID={`${fieldId}-result`} title={t('workflows.bi.scheduledResult')}
            subtitle={outcome === 'digest'
                ? `${t('workflows.bi.scheduledDigestDisclosure')} ${t('workflows.bi.scheduledMeter')}`
                : t('workflows.bi.scheduledMeter')}
            items={Object.entries(resultLabels).map(([id, label]) => ({ id, title: t(label) }))}
            selectedId={outcome} onSelect={id => {
                if (id === 'read' || id === 'alert' || id === 'digest') onChange({ ...draft, outcome: id, condition: null });
            }} />}
        {outcome === 'alert' ? <HostedConditionFields initial={condition}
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
                title={t(destinationUnavailable === 'connection'
                    ? 'plugins.channels.surface.destinationNeedsConnection' : 'workflows.bi.scheduledDestinationUnavailable')} /> : null}
            {lifetime && destination ? <View style={styles.credential}><HostedDeliveryCredential testID={`${fieldId}-credential`} lifetime={lifetime}
                value={draft.credential} onChange={credential => onChange({ ...draft, credential })} /></View> : null}
        </>}
    </>;
}

/** The three rules as choice rows, the chosen one opening its own numbers in place (lab data-views v6). */
function HostedConditionFields({ initial, onChange }: Readonly<{
    initial: WorkflowSeriesCondition | null;
    onChange: (condition: WorkflowSeriesCondition | null) => void;
}>) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const [kind, setKind] = React.useState<WorkflowSeriesCondition['kind']>(initial?.kind ?? 'threshold');
    const [parameters, setParameters] = React.useState((): Record<string, string> => {
        if (!initial) return {};
        const cooldown = String(initial.cooldownMs / 60_000);
        if (initial.kind === 'threshold') return { value: String(initial.threshold), cooldown };
        return {
            value: String(initial.kind === 'percent_change' ? initial.percentThreshold : initial.robustScoreThreshold),
            cooldown, minAbsoluteChange: String(initial.minAbsoluteChange), minPercentChange: String(initial.minPercentChange),
        };
    });
    const [direction, setDirection] = React.useState<string>(initial && initial.kind !== 'anomaly' ? initial.direction : 'above');
    const [seasonality, setSeasonality] = React.useState<string>(initial?.seasonality ?? 'none');
    const change = (next: typeof parameters, nextDirection = direction, nextSeasonality = seasonality) => {
        const score = next.value?.trim() ? Number(next.value) : Number.NaN;
        const baseline = { minAbsoluteChange: Number(next.minAbsoluteChange ?? 0), minPercentChange: Number(next.minPercentChange ?? 0), seasonality: nextSeasonality };
        const policy = kind === 'threshold' ? { direction: nextDirection, threshold: score, seasonality: 'none' }
            : kind === 'percent_change' ? { ...baseline, direction: nextDirection, percentThreshold: score }
            : { ...baseline, robustScoreThreshold: score };
        const parsed = WorkflowSeriesConditionV1Schema.safeParse({
            ...policy, kind, cooldownMs: Number(next.cooldown ?? 0) * 60_000,
            series: { kind: 'result', producer: { blockId: 'data-view' }, path: [] },
        });
        onChange(parsed.success ? parsed.data : null);
    };
    const choose = (id: WorkflowSeriesCondition['kind']) => {
        setKind(id);
        setDirection(id === 'threshold' ? 'above' : 'increase');
        setParameters({});
        setSeasonality('none');
        onChange(null);
    };
    const field = (id: string, label: string, hint?: string) => <HappierField label={label} hint={hint} theme={pluginTheme}>
        <FieldTextInput testID={`${fieldId}-condition-${id}`} value={parameters[id] ?? ''}
            keyboardType="decimal-pad" accessibilityLabel={label} onChangeText={value => {
                const next = { ...parameters, [id]: value };
                setParameters(next);
                change(next);
            }} />
    </HappierField>;
    const labelled = (labels: Readonly<Record<string, Parameters<typeof t>[0]>>) =>
        Object.entries(labels).map(([id, label]) => ({ id, label: t(label) }));
    const setNextDirection = (id: string) => { setDirection(id); change(parameters, id); };
    const detail = kind === 'threshold' ? <>
        <View style={styles.direction}>
            <SegmentedTabBar tabs={labelled(workflowThresholdDirectionLabels)} activeTabId={direction} onSelectTab={setNextDirection}
                role="radiogroup" segmentSizing="content" accessibilityLabel={t('workflows.bi.scheduledThreshold')}
                testIDPrefix={`${fieldId}-condition-direction`} />
        </View>
        {field('value', t('workflows.bi.scheduledValue'))}
    </> : <>
        {kind === 'percent_change' ? <SegmentedChoiceItem presentation="flow" title={t('workflows.condition.percentChangeDirection')}
            options={labelled(workflowPercentChangeDirectionLabels)} value={direction} onChange={setNextDirection}
            testIDPrefix={`${fieldId}-condition-direction`} /> : null}
        {field('value', t(kind === 'percent_change' ? 'workflows.condition.percentChangeThreshold' : 'workflows.condition.anomalyScore'))}
        <SegmentedChoiceItem presentation="flow" title={t('workflows.condition.anomalySeasonality')}
            options={labelled(metricSeriesSeasonalityLabels)} value={seasonality}
            onChange={id => { setSeasonality(id); change(parameters, direction, id); }}
            testIDPrefix={`${fieldId}-condition-seasonality`} />
        <HappierFieldRow stack="narrow">
            {field('minAbsoluteChange', t('workflows.condition.anomalyMinAbsolute'))}
            {field('minPercentChange', t('workflows.condition.anomalyMinPercent'))}
        </HappierFieldRow>
    </>;
    return <CorePluginUiPresentationScope>
        <View style={styles.condition}>
            <Text style={styles.conditionTitle}>{t('workflows.bi.scheduledCondition')}</Text>
            <HappierRadioChoiceList presentation="rows" theme={pluginTheme} value={kind} onChange={choose}
                accessibilityLabel={t('workflows.bi.scheduledCondition')} testIDPrefix={`${fieldId}-condition`}
                options={workflowSeriesConditionKinds.map(id => ({ id, title: t(workflowSeriesConditionLabels[id]), detail: id === kind ? detail : undefined }))} />
            {field('cooldown', t('workflows.condition.anomalyCooldownMinutes'), t('workflows.condition.anomalyCooldownNote'))}
        </View>
    </CorePluginUiPresentationScope>;
}

const styles = StyleSheet.create((theme) => ({
    // The trigger popover owns the inset its rows and this block share.
    condition: { paddingVertical: theme.space.s8, gap: theme.space.s12 },
    credential: { paddingVertical: theme.space.s8 },
    conditionTitle: { ...Typography.default(), ...happierPageTextMetrics('rowTitle'), color: theme.colors.text.primary },
    direction: { alignItems: 'flex-start' },
}));

/** The token the Home sends to a Telegram chat with, saved here or chosen: a schedule of a Data View and a check of it both ask for it. */
export function HostedDeliveryCredential({ lifetime, value, onChange, testID }: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    value: HostedWorkerSecretPinV1 | null;
    onChange: (pin: HostedWorkerSecretPinV1) => void;
    testID: string;
}>) {
    const { theme } = useUnistyles();
    return <CorePluginUiPresentationScope><HostedWorkerSecretActionField testID={testID} lifetime={lifetime} consent={HOSTED_DATA_VIEW_TELEGRAM_CONSENT} value={value} onChange={onChange}
        field={{ path: 'credential', title: t('workflows.bi.scheduledCredential'), placeholder: t('alwaysOnLookAfter.automationResultPlaceholder'),
            widget: 'select', visible: true, required: true, disabled: false }}
        frame="field" disabled={false} theme={usePluginUiTheme(theme)} /></CorePluginUiPresentationScope>;
}
