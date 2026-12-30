import * as React from 'react';
import { View } from 'react-native';
import type { WorkerDeliverableReferenceV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { HappierPressable, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useWorkRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';
import { useConversationName } from '@/components/sessions/presentation/useConversationName';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { presentReturnedResult } from './returnedResult';

export type WhatCameBackItem = Readonly<{
    key: string;
    testID: string;
    reference: WorkerDeliverableReferenceV1;
    /** When it came back, and to which conversation where several can be meant: they tell results of one name apart. */
    cameBack?: Readonly<{ at: number; to?: Readonly<{ serverId: string; sessionId: string | null }> }>;
    /** Opens it where it lives. False or a failure: it could not be opened. Absent: this place can't open anything. */
    onOpen?: () => Promise<boolean> | boolean;
}>;

const MARK_SIZE = 18;

/**
 * What came back, small: each returned thing as one line that says what it is and opens it (lab agents-at-work
 * `CAME.back`, small). It draws only what the report says, reads nothing and has no empty places. A lead's
 * conversation uses it first; every other place that shows a result small uses this same part.
 */
export const WhatCameBack = React.memo(function WhatCameBack(props: Readonly<{ items: readonly WhatCameBackItem[]; testID?: string }>) {
    // What can be opened comes first; what was checked stands below it.
    const checks = props.items.filter(item => item.reference.kind === 'check_outcome');
    const results = props.items.filter(item => item.reference.kind !== 'check_outcome');
    return <ResultSheet testID={props.testID}>
        {results.map((item, index) => item.cameBack
            ? <DatedResultRow key={item.key} item={item} cameBack={item.cameBack} divided={index > 0} />
            : <ReturnedResultRow key={item.key} item={item} divided={index > 0} />)}
        {checks.length ? <View style={[styles.checks, results.length ? styles.divided : null]}>
            {checks.map(item => <CheckLine key={item.key} item={item} />)}
        </View> : null}
    </ResultSheet>;
});

/** What was checked: a quiet line; one that failed says so in the tone of a failure. */
function CheckLine({ item }: Readonly<{ item: WhatCameBackItem }>) {
    const { theme } = useUnistyles();
    const { icon, title, fact } = presentReturnedResult(item.reference);
    const failed = item.reference.kind === 'check_outcome' && item.reference.outcome === 'failed';
    const color = failed ? theme.colors.state.danger.textForeground : theme.colors.text.secondary;
    return <View testID={item.testID} style={styles.check}>
        <View style={styles.mark}><Icon name={icon} size={15} color={color} /></View>
        <Text variant="body" style={[styles.words, styles.fact]}>
            {title}{fact ? <Text variant="body" emphasis={failed ? 'medium' : undefined} style={{ color }}>{` · ${fact}`}</Text> : null}
        </Text>
    </View>;
}

function DatedResultRow({ item, cameBack, divided }: Readonly<{
    item: WhatCameBackItem;
    cameBack: NonNullable<WhatCameBackItem['cameBack']>;
    divided: boolean;
}>) {
    const conversation = useConversationName(cameBack.to?.serverId ?? '', cameBack.to?.sessionId);
    const age = useWorkRelativeTime(cameBack.at);
    return <ReturnedResultRow item={item} divided={divided} origin={joinHappierFacts(conversation, age)} />;
}

function ReturnedResultRow({ item, divided, origin }: Readonly<{ item: WhatCameBackItem; divided: boolean; origin?: string | null }>) {
    const [unavailable, setUnavailable] = React.useState(false);
    const { reference, onOpen } = item;
    const { icon, title, fact, open, problem } = presentReturnedResult(reference);
    const press = onOpen && open ? async () => {
        setUnavailable(false);
        const opened = await Promise.resolve().then(onOpen).catch(() => false);
        if (!opened) setUnavailable(true);
    } : undefined;
    return <ResultRow testID={item.testID} icon={icon} title={title} divided={divided} problem={Boolean(problem)}
        fact={unavailable ? t('common.unavailable') : problem ?? joinHappierFacts(fact, origin)} open={press && open ? { label: open, onPress: press } : undefined} />;
}

/** The bordered sheet rows of results stand on. */
export function ResultSheet(props: React.PropsWithChildren<Readonly<{ testID?: string }>>) {
    return <View testID={props.testID} style={styles.sheet}>{props.children}</View>;
}

/** One thing somebody made, small: its mark, its name, one fact, and the way to it. */
export function ResultRow(props: Readonly<{
    testID: string;
    icon: IconName;
    title: string;
    fact?: string | null;
    /** The fact says what stands in the way: the mark warns. */
    problem?: boolean;
    divided?: boolean;
    open?: Readonly<{ label: string; onPress: () => void }>;
    /** What can be done when it can't be opened. */
    trailing?: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const { testID, title, fact, problem, open } = props;
    const content = <>
        <View style={styles.mark}>
            <Icon name={problem ? 'warning-circle' : props.icon} size={MARK_SIZE}
                color={problem ? theme.colors.state.attention.textForeground : theme.colors.text.secondary} />
        </View>
        <View style={styles.words}>
            <Text variant="label" style={styles.title}>{title}</Text>
            {fact ? <Text testID={problem ? `${testID}:problem` : `${testID}:fact`} variant="meta" style={styles.fact}>{fact}</Text> : null}
        </View>
        {open ? <View style={styles.open}>
            {phone ? null : <Text variant="body" emphasis="medium" style={styles.openWords}>{open.label}</Text>}
            <Icon name="caret-right" size={14} color={theme.colors.text.tertiary} />
        </View> : props.trailing}
    </>;
    const rule = props.divided ? styles.divided : null;
    if (!open) return <View testID={testID} style={[styles.row, rule]}>{content}</View>;
    return <HappierPressable testID={testID} accessibilityRole="link"
        accessibilityLabel={[title, fact, open.label].filter(Boolean).join('. ')} onPress={open.onPress}
        style={({ hovered, pressed }) => [styles.row, rule, pressed ? styles.pressed : hovered ? styles.hovered : null]}>
        {content}
    </HappierPressable>;
}

const styles = StyleSheet.create((theme) => ({
    sheet: {
        alignSelf: 'stretch',
        marginTop: theme.space.s12,
        overflow: 'hidden',
        borderRadius: theme.borderRadius.lg,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.edge.cardFill,
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
        minHeight: 52,
        paddingVertical: theme.space.s8,
        paddingHorizontal: theme.space.s14,
    },
    checks: { gap: theme.space.s6, paddingVertical: theme.space.s10, paddingHorizontal: theme.space.s14 },
    check: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    divided: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    hovered: { backgroundColor: theme.colors.surface.pressed },
    pressed: { backgroundColor: theme.colors.surface.selected },
    mark: { width: MARK_SIZE, flexShrink: 0, alignItems: 'center' },
    words: { flex: 1, minWidth: 0 },
    title: { color: theme.colors.text.primary },
    fact: { color: theme.colors.text.secondary },
    open: { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    openWords: { color: theme.colors.text.primary },
}));
