import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { WorkSpendingLimitV1 } from '@happier-dev/protocol/usage/workSpendingLimitV1';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldErrorText } from '@/components/ui/forms/FieldTextInput';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import { describeUndecidedWorkLimit, describeWorkSpendingLimit, moveWorkSpendingLimit } from './spendingLimitTerms';

const RESPONSES = [
    { id: 'tell', label: 'stayInCharge.limitTell', line: 'stayInCharge.limitTellLine' },
    { id: 'ask', label: 'stayInCharge.limitAsk', line: 'stayInCharge.limitAskLine' },
    { id: 'pause', label: 'stayInCharge.pauseNew', line: 'stayInCharge.limitPauseLine' },
] as const;

/** The amount alone, one round step at a time: the job's limit and a schedule's monthly one both change it here. */
export function WorkSpendingLimitAmount<Limit extends WorkSpendingLimitV1>({ testID, limit, words, onChange }: Readonly<{
    testID: string;
    limit: Limit;
    words: string;
    onChange: ((limit: Limit) => void) | null;
}>) {
    const lower = moveWorkSpendingLimit(limit, -1);
    const higher = moveWorkSpendingLimit(limit, 1);
    return <View style={styles.stepper}>
        {onChange ? <IconButton iconName="minus" variant="plain" size={32} iconSize={16} accessibilityLabel={t('stayInCharge.limitLess')} testID={`${testID}-less`}
            disabled={!lower} onPress={() => { if (lower) onChange(lower); }} /> : null}
        <Text testID={`${testID}-amount`} accessibilityLiveRegion="polite" style={styles.amount}>{words}</Text>
        {onChange ? <IconButton iconName="plus" variant="plain" size={32} iconSize={16} accessibilityLabel={t('stayInCharge.limitMore')} testID={`${testID}-more`}
            onPress={() => { if (higher) onChange(higher); }} /> : null}
    </View>;
}

/** How much a job may use: how far it is, the amount, and what happens when it is reached. */
export function WorkSpendingLimit({ limit, first, used, undecided = false, reached, paused, onChange, onAllow, busy = false, problem = null }: Readonly<{
    limit: WorkSpendingLimitV1 | null;
    /** The limit "Set a limit" begins with. */
    first: WorkSpendingLimitV1;
    /** What was used, counted as the limit counts it; null while it isn't known. */
    used: number | null;
    /** What was used isn't certain enough for this limit to act on. */
    undecided?: boolean;
    /** This limit was reached and acted once. */
    reached: boolean;
    /** It holds new work, and nobody has allowed it again. */
    paused: boolean;
    /** Null for anybody but the job's owner, who alone may change it: the limit is only told. */
    onChange: ((limit: WorkSpendingLimitV1 | null) => void) | null;
    onAllow: () => void;
    busy?: boolean;
    problem?: string | null;
}>) {
    if (!limit) return !onChange ? null : <View testID="session-work-limit" style={styles.body}>
        <View style={styles.row}>
            <RoundButton testID="session-work-limit-set" size="small" display="secondary" title={t('stayInCharge.limitSet')} onPress={() => onChange(first)} />
        </View>
        {problem ? <FieldErrorText>{problem}</FieldErrorText> : null}
    </View>;
    const response = RESPONSES.find(({ id }) => id === limit.response) ?? RESPONSES[1];
    // A pause that is on holds the work all the same.
    const idle = undecided && !paused;
    const share = used === null ? 0 : Math.min(100, used / Number(limit.amount) * 100);
    return <View testID="session-work-limit" style={styles.body}>
        {idle ? null : <View style={styles.track}><View testID="session-work-limit-used" style={[styles.full, { width: `${share}%` }]} /></View>}
        <View style={styles.row}>
            {onChange ? <RoundButton testID="session-work-limit-remove" size="small" display="ghost" title={t('common.remove')} style={styles.remove} onPress={() => onChange(null)} /> : null}
            <WorkSpendingLimitAmount testID="session-work-limit" limit={limit} words={describeWorkSpendingLimit(limit)} onChange={onChange} />
        </View>
        {onChange ? <SegmentedTabBar role="radiogroup" testIDPrefix="session-work-limit-when" accessibilityLabel={t('stayInCharge.limitWhen')}
            tabs={RESPONSES.map(({ id, label }) => ({ id, label: t(label) }))} activeTabId={limit.response} onSelectTab={next => onChange({ ...limit, response: next })} /> : null}
        {idle ? <Text testID="session-work-limit-undecided" accessibilityLiveRegion="polite" style={styles.line}>{describeUndecidedWorkLimit(used, limit)}</Text> : onChange ? <View>
            <Text style={styles.line}>{t(response.line)}</Text>
            <Text style={styles.line}>{t('stayInCharge.limitOver')}</Text>
        </View> : null}
        {reached ? <View testID="session-work-limit-reached" style={styles.reached}>
            <Text accessibilityLiveRegion="polite" style={styles.reachedWords}>{t(paused ? 'stayInCharge.limitPaused' : 'stayInCharge.limitReached')}</Text>
            {paused && onChange ? <RoundButton testID="session-work-limit-allow" size="small" display="secondary" title={t('stayInCharge.allowNew')} loading={busy} disabled={busy} onPress={onAllow} /> : null}
        </View> : null}
        {problem ? <FieldErrorText>{problem}</FieldErrorText> : null}
    </View>;
}

/** Work that isn't on Tasks has nothing that could carry a limit yet. */
export function WorkSpendingLimitNeedsTasks({ onSave }: Readonly<{ onSave: () => void }>) {
    return <View testID="session-work-limit-needs-tasks" style={styles.row}>
        <Text style={[styles.line, styles.needs]}>{t('stayInCharge.limitNeedsTasks')}</Text>
        <RoundButton testID="session-work-limit-save" size="small" display="secondary" title={t('session.planOutput.saveWorkAsTasks')} onPress={onSave} />
    </View>;
}

const styles = StyleSheet.create(theme => ({
    body: { gap: theme.space.s6 },
    track: { height: 8, borderRadius: 4, overflow: 'hidden', backgroundColor: theme.colors.surface.inset },
    full: { height: '100%', borderRadius: 4, backgroundColor: theme.colors.text.primary },
    row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: theme.space.s8 },
    needs: { flex: 1 },
    remove: { marginLeft: -11 },
    stepper: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 4, marginRight: -4 },
    amount: { ...Typography.variant('label', 'medium'), color: theme.colors.text.primary, minWidth: 108, flexShrink: 1, textAlign: 'center', fontVariant: ['tabular-nums'] },
    line: { ...Typography.variant('label'), lineHeight: 18, color: theme.colors.text.secondary },
    reached: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, marginTop: theme.space.s8, paddingVertical: 11, paddingHorizontal: 14, borderRadius: 12, backgroundColor: theme.colors.surface.inset },
    reachedWords: { ...Typography.variant('label', 'medium'), color: theme.colors.text.primary, flex: 1 },
}));
