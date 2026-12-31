import * as React from 'react';
import { View } from 'react-native';
import type { WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { WorkSpendingLimitAmount } from '@/components/sessions/stayInCharge/WorkSpendingLimit';
import { describeMonthlySpendingLimit, firstMonthlySpendingLimit } from '@/components/sessions/stayInCharge/spendingLimitTerms';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { RepeatResultOptions } from '@/components/workflows/repeat/RepeatResultOptions';
import { t } from '@/text';

import type { TriggerWhenValue } from './sessionTriggerForm';
import { useComputerLimitRoute } from './useComputerLimitRoute';
import { FieldSelect } from './TriggerPopover';

export type ScheduleLimit = NonNullable<NonNullable<WorkflowTriggerSetV1['context']>['spendingLimits']>[string];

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

/** What a schedule may use in a month, under Options: rarely set, so closed until somebody looks. */
export function ScheduleSpendingLimit(props: Readonly<{
    testID: string;
    when: TriggerWhenValue;
    placement?: WorkflowRunsOnTargetV1['sessionPlacement'];
    limit: ScheduleLimit | null;
    onChange: (limit: ScheduleLimit | null) => void;
}>) {
    const { limit, onChange } = props;
    const { theme } = useUnistyles();
    const router = useRouter();
    const computerLimit = useComputerLimitRoute(props.placement);
    const computerTime = React.useMemo(() => [{ key: 'computer-time', icon: <Icon name="clock" size={18} color={theme.colors.text.secondary} />, short: '',
        title: t('stayInCharge.limitComputerTime'), body: t('stayInCharge.limitComputerTimeBody'),
        ...(computerLimit ? { link: { label: t('stayInCharge.limitComputerLimit'), onPress: () => router.pushRetainingCurrent(computerLimit) } } : {}) }],
    [computerLimit, router, theme]);
    if (!canLimitWhen(props.when)) return null;
    const words = limit ? describeMonthlySpendingLimit(limit) : null;
    // The trigger editor is no modal card, so nothing above it brings the shared disclosure its theme.
    return <CorePluginUiPresentationScope inherit><View style={styles.options}>
        <RepeatResultOptions testID={props.testID} facts={computerTime} moreSummary={words} more={<View>
            <FieldSelect testID={`${props.testID}-limit`} title={t('stayInCharge.limitMonthly')} selectedId={limit?.basis ?? 'none'}
                items={[{ id: 'none', title: t('stayInCharge.limitMonthlyNone') },
                    ...BASES.map(basis => ({ id: basis.id, title: t(basis.title), ...('what' in basis ? { subtitle: t(basis.what) } : {}) }))]}
                onSelect={id => {
                    const basis = BASES.find(candidate => candidate.id === id)?.id;
                    if (basis === limit?.basis) return;
                    onChange(basis === undefined ? null : firstMonthlySpendingLimit(basis, -new Date().getTimezoneOffset()));
                }} />
            {limit ? <>
                <WorkSpendingLimitAmount testID={`${props.testID}-limit`} limit={limit} words={words ?? ''} onChange={onChange} />
                <Text style={styles.line}>{t('stayInCharge.limitMonthlyLine')}</Text>
            </> : null}
        </View>} />
    </View></CorePluginUiPresentationScope>;
}

const styles = StyleSheet.create(theme => ({
    // On the edge its neighbours' rows start on.
    options: { paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s8 },
    line: { color: theme.colors.text.secondary },
}));
