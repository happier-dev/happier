import * as React from 'react';
import { View } from 'react-native';
import { deserializeUsageCostUsd, usageMoneyToNumber } from '@happier-dev/protocol/usage/usageMoney';
import type { UsageCoverageTotalBound } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { AutomationTriggerId } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { WorkSpendingLimitAmount } from '@/components/sessions/stayInCharge/WorkSpendingLimit';
import { describeMonthlySpendingLimit, describeMonthlySpendingUsed, firstMonthlySpendingLimit } from '@/components/sessions/stayInCharge/spendingLimitTerms';
import { Icon } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { Text } from '@/components/ui/text/Text';
import { RepeatResultOptions } from '@/components/workflows/repeat/RepeatResultOptions';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readWorkflowScheduleSpendingUsage } from '@/sync/domains/workflows/workflowTriggerActions';
import { t } from '@/text';
import { admitInternalRouteHref } from '@/utils/path/routeUtils';

import type { TriggerWhenValue } from './sessionTriggerForm';
import { useComputerLimitRoute } from './useComputerLimitRoute';
import { FieldSelect } from './TriggerPopover';

export type ScheduleLimit = NonNullable<NonNullable<WorkflowTriggerSetV1['context']>['spendingLimits']>[AutomationTriggerId];

export type ScheduleSpendingUsageSource = Readonly<{
    automationId: string;
    triggerId: string;
    accountLifetime?: ServerAccountScopeLifetime | null;
    savedLimit: ScheduleLimit;
}>;

type ScheduleSpendingUsageState =
    | Readonly<{ status: 'loading' | 'unavailable' }>
    | Readonly<{ status: 'ready'; used: number | null; bound: UsageCoverageTotalBound }>;

const BASES = [
    { id: 'money_billed', title: 'stayInCharge.limitMonthlyMoney', what: 'stayInCharge.limitMonthlyMoneyWhat' },
    { id: 'value_at_api_prices', title: 'stayInCharge.limitMonthlyValue', what: 'stayInCharge.limitMonthlyValueWhat' },
    { id: 'tokens', title: 'stayInCharge.limitMonthlyTokenUnit' },
] as const satisfies readonly Readonly<{ id: ScheduleLimit['basis']; title: string; what?: string }>[];

/** A schedule that comes again; one that runs once has no second month to hold back. */
export function canLimitWhen(when: TriggerWhenValue): boolean {
    return when.kind === 'schedule' && when.once === undefined;
}

/** A schedule in a Session's own chat, and one its Home runs itself, don't count towards a limit of their own. */
export function canLimitScheduleSpending(set: WorkflowTriggerSetV1): boolean {
    return set.health === 'available' && !set.scopeSessionId && set.executionPlacement !== 'cloud' && !set.legacy;
}

/** What this schedule used this month, read once while Options is open. */
function OpenScheduleSpendingUsage({
    testID, automationId, triggerId, accountLifetime, basis, timeZoneOffsetMinutes, limit,
}: Omit<ScheduleSpendingUsageSource, 'savedLimit'> & Readonly<{
    testID: string;
    basis: ScheduleLimit['basis'];
    timeZoneOffsetMinutes: number;
    /** The amount as the person has it now, saved or not. */
    limit: ScheduleLimit;
}>) {
    const [lifetime] = React.useState(() => accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : accountLifetime);
    const [state, setState] = React.useState<ScheduleSpendingUsageState>({ status: 'loading' });

    React.useEffect(() => {
        if (!lifetime?.isCurrent()) {
            setState({ status: 'unavailable' });
            return;
        }
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => {
            controller.abort();
            setState({ status: 'unavailable' });
        });
        void readWorkflowScheduleSpendingUsage({ automationId, triggerId, basis, timeZoneOffsetMinutes }, lifetime, controller.signal)
            .then(({ amount, bound }) => {
                if (!controller.signal.aborted) setState({ status: 'ready', bound,
                    used: amount === null ? null : usageMoneyToNumber(deserializeUsageCostUsd(amount)) });
            }, () => {
                if (!controller.signal.aborted) setState({ status: 'unavailable' });
            });
        return () => {
            retirement.dispose();
            controller.abort();
        };
    }, [lifetime, automationId, triggerId, basis, timeZoneOffsetMinutes]);

    const words = state.status === 'ready' ? describeMonthlySpendingUsed(state.used, state.bound, limit)
        : t(state.status === 'loading' ? 'common.loading' : 'stayInCharge.limitUsedUnread');
    const notCounted = t('stayInCharge.limitMonthlyNotCounted');
    // The longest answer holds the place, so nothing below moves when the read settles.
    const longest = [`${t('stayInCharge.limitUsedUnread')}\n${notCounted}`, `${t('stayInCharge.limitUsedUnknown')}\n${notCounted}`,
        describeMonthlySpendingUsed(Number(limit.amount), 'partial', limit)]
        .reduce((a, b) => b.length > a.length ? b : a);
    return <View>
        <Text variant="body" style={[styles.line, styles.place]} aria-hidden>{longest}</Text>
        <View style={styles.used}>
            <Text testID={`${testID}-used`} variant="body" style={styles.line}>{words}</Text>
            {state.status === 'ready' && state.bound === 'partial' ? null
                : <Text testID={`${testID}-not-counted`} variant="body" style={styles.line}>{notCounted}</Text>}
        </View>
    </View>;
}

/** What a schedule may use in a month, under Options: rarely set, so closed until somebody looks. */
export function ScheduleSpendingLimit(props: Readonly<{
    testID: string;
    when: TriggerWhenValue;
    placement?: WorkflowRunsOnTargetV1['sessionPlacement'];
    limit: ScheduleLimit | null;
    onChange: (limit: ScheduleLimit | null) => void;
    usageSource?: ScheduleSpendingUsageSource;
    /** On a page whose rows start on its own edge. */
    flush?: boolean;
}>) {
    const { limit, onChange, usageSource } = props;
    const { theme } = useUnistyles();
    const router = useRouter();
    const computerLimit = useComputerLimitRoute(props.placement);
    const computerTime = React.useMemo(() => [{ key: 'computer-time', icon: <Icon name="clock" size={18} color={theme.colors.text.secondary} />, short: '',
        title: t('stayInCharge.limitComputerTime'), body: t('stayInCharge.limitComputerTimeBody'),
        ...(computerLimit ? { link: { label: t('stayInCharge.limitComputerLimit'), onPress: () => router.pushRetainingCurrent(admitInternalRouteHref(computerLimit)) } } : {}) }],
    [computerLimit, router, theme]);
    if (!canLimitWhen(props.when)) return null;
    const words = limit ? describeMonthlySpendingLimit(limit) : null;
    const savedLimit = usageSource?.savedLimit;
    const usageScope = usageSource?.accountLifetime?.scope;
    const usage = usageSource && savedLimit?.period.kind === 'month' && savedLimit.basis === limit?.basis ? <OpenScheduleSpendingUsage
        key={JSON.stringify([usageScope?.serverId, usageScope?.accountId, usageSource.automationId, usageSource.triggerId,
            savedLimit.basis, savedLimit.period.timeZoneOffsetMinutes])}
        automationId={usageSource.automationId} triggerId={usageSource.triggerId} accountLifetime={usageSource.accountLifetime}
        basis={savedLimit.basis} timeZoneOffsetMinutes={savedLimit.period.timeZoneOffsetMinutes}
        testID={`${props.testID}-limit`} limit={limit} /> : null;
    const field = <FieldSelect listsNames testID={`${props.testID}-limit`} title={t('stayInCharge.limitMonthly')} selectedId={limit?.basis ?? 'none'}
        items={[{ id: 'none', title: t('stayInCharge.limitMonthlyNone') },
            ...BASES.map(basis => ({ id: basis.id, title: t(basis.title), ...('what' in basis ? { subtitle: t(basis.what) } : {}) }))]}
        onSelect={id => {
            const basis = BASES.find(candidate => candidate.id === id)?.id;
            if (basis === limit?.basis) return;
            onChange(basis === undefined ? null : firstMonthlySpendingLimit(basis, -new Date().getTimezoneOffset()));
        }} />;
    // The trigger editor is no modal card, so nothing above it brings the shared disclosure its theme.
    return <CorePluginUiPresentationScope inherit><View style={props.flush ? styles.flush : styles.options}>
        <RepeatResultOptions testID={props.testID} facts={computerTime} moreSummary={words} more={<View>
            {props.flush ? <ListPresentationProvider value="page" pageInsets="contained"><ItemGroup surface="none">{field}</ItemGroup></ListPresentationProvider> : field}
            {limit ? <>
                <WorkSpendingLimitAmount testID={`${props.testID}-limit`} limit={limit} words={words ?? ''} onChange={onChange} />
                <View style={styles.notes}>
                    <Text variant="body" style={styles.line}>{t('stayInCharge.limitMonthlyLine')}</Text>
                    {usage ?? <Text variant="body" style={styles.line}>{t('stayInCharge.limitMonthlyNotCounted')}</Text>}
                </View>
            </> : null}
        </View>} />
    </View></CorePluginUiPresentationScope>;
}

const styles = StyleSheet.create(theme => ({
    options: { paddingBottom: theme.space.s8 },
    // Its host's own row gap stands above it already; as wide as in the trigger window, so the field stays by its label.
    flush: { marginTop: -theme.space.s12, maxWidth: 440 },
    notes: { gap: theme.space.s8 },
    line: { color: theme.colors.text.secondary },
    place: { opacity: 0 },
    used: { position: 'absolute', top: 0, left: 0, right: 0 },
}));
