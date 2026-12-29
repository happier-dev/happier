import * as React from 'react';
import { View } from 'react-native';
import type { WorkerDeliverableReferenceV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { presentReturnedResult } from './returnedResult';

export type WhatCameBackItem = Readonly<{
    key: string;
    testID: string;
    reference: WorkerDeliverableReferenceV1;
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
    return <View testID={props.testID} style={styles.sheet}>
        {results.map((item, index) => <ReturnedResultRow key={item.key} item={item} divided={index > 0} />)}
        {checks.length ? <View style={[styles.checks, results.length ? styles.divided : null]}>
            {checks.map(item => <CheckLine key={item.key} item={item} />)}
        </View> : null}
    </View>;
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

function ReturnedResultRow({ item, divided }: Readonly<{ item: WhatCameBackItem; divided: boolean }>) {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const [unavailable, setUnavailable] = React.useState(false);
    const { reference, onOpen } = item;
    const { icon, title, fact, open, problem } = presentReturnedResult(reference);
    const second = unavailable ? t('common.unavailable') : problem ?? fact;
    const press = onOpen && open ? async () => {
        setUnavailable(false);
        const opened = await Promise.resolve().then(onOpen).catch(() => false);
        if (!opened) setUnavailable(true);
    } : undefined;
    const content = <>
        <View style={styles.mark}>
            <Icon name={problem ? 'warning-circle' : icon} size={MARK_SIZE}
                color={problem ? theme.colors.state.attention.textForeground : theme.colors.text.secondary} />
        </View>
        <View style={styles.words}>
            <Text variant="label" style={styles.title}>{title}</Text>
            {second ? <Text testID={problem ? `${item.testID}:problem` : `${item.testID}:fact`} variant="meta" style={styles.fact}>{second}</Text> : null}
        </View>
        {press ? <View style={styles.open}>
            {phone ? null : <Text variant="body" emphasis="medium" style={styles.openWords}>{open}</Text>}
            <Icon name="caret-right" size={14} color={theme.colors.text.tertiary} />
        </View> : null}
    </>;
    const rule = divided ? styles.divided : null;
    if (!press) return <View testID={item.testID} style={[styles.row, rule]}>{content}</View>;
    return <HappierPressable testID={item.testID} accessibilityRole="link"
        accessibilityLabel={[title, second, open].filter(Boolean).join('. ')} onPress={press}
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
