import * as React from 'react';
import { View, useWindowDimensions, type TextProps } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

/** In the Flow so many of them, and the rest behind one word, so the other steps stay in view. */
const SHOWN_IN_FLOW = 8;
const FLOW_ROW_PX = 20;
const FLOW_MORE_PX = 26;
const FLOW_BELOW_PX = 10;
const PHONE_WIDTH_PX = 600;

/** "12 parts", which opens them under their step. */
export function PlanPartsToggle({ stepId, count, open, onPress }: Readonly<{ stepId: string; count: number; open: boolean; onPress: () => void }>) {
    const { theme } = useUnistyles();
    return <View style={styles.anchor}>
        <RoundButton testID={`plan-step-parts:${stepId}`} size="small" display="inverted" title={t('session.planOutput.partsCount', { count })} textStyle={styles.words}
            trailing={<Icon name={open ? 'caret-down' : 'caret-right'} size={11} color={theme.colors.text.secondary} />} expanded={open} onPress={onPress} />
    </View>;
}

/** The names of a step's parts, one level in: two beside each other on a computer, one under the other on a phone. */
export function PlanPartsList({ parts, renderPart }: Readonly<{
    parts: readonly string[];
    renderPart?: (index: number, text: string, textProps: TextProps) => React.ReactNode;
}>) {
    const phone = useWindowDimensions().width < PHONE_WIDTH_PX;
    return <View accessibilityRole="list" style={styles.list}>
        {parts.map((part, index) => <View key={index} style={[styles.part, phone ? styles.alone : styles.beside]}>
            <View style={styles.dotColumn}><View style={styles.dot} /></View>
            {renderPart ? renderPart(index, part, { selectable: true, style: [styles.words, styles.grow] })
                : <Text selectable style={[styles.words, styles.grow]}>{part}</Text>}
        </View>)}
    </View>;
}

/** What the open parts add to their card in the Flow. */
export function planFlowPartsHeight(count: number, all: boolean): number {
    const more = count > SHOWN_IN_FLOW;
    return Math.ceil((more && !all ? SHOWN_IN_FLOW : count) / 2) * FLOW_ROW_PX + (more ? FLOW_MORE_PX : 0) + FLOW_BELOW_PX;
}

/** The number at the end of a step's card in the Flow. Its card is what is pressed. */
export function PlanFlowPartsCount({ count, open }: Readonly<{ count: number; open: boolean }>) {
    const { theme } = useUnistyles();
    return <View style={styles.count}>
        <Text style={styles.small}>{count}</Text>
        <Icon name={open ? 'caret-down' : 'caret-right'} size={12} color={theme.colors.text.secondary} />
    </View>;
}

export function PlanFlowParts({ stepId, parts, all, onToggleAll }: Readonly<{
    stepId: string; parts: readonly string[]; all: boolean; onToggleAll: () => void;
}>) {
    const more = parts.length - SHOWN_IN_FLOW;
    return <View style={styles.flow}>
        <View accessibilityRole="list" style={styles.flowList}>
            {(all ? parts : parts.slice(0, SHOWN_IN_FLOW)).map((part, index) => <View key={index} style={styles.flowPart}>
                <View style={styles.dot} />
                <Text numberOfLines={1} style={[styles.small, styles.grow]}>{part}</Text>
            </View>)}
        </View>
        {more > 0 ? <View style={styles.more}>
            <RoundButton testID={`plan-step-parts-more:${stepId}`} size="small" display="inverted" textStyle={styles.small} expanded={all} onPress={onToggleAll}
                title={all ? t('session.planOutput.fewerParts') : t('session.planOutput.moreParts', { count: more })} />
        </View> : null}
    </View>;
}

const styles = StyleSheet.create(theme => ({
    // As tall as the quiet line it stands in; the press area reaches past it.
    anchor: { alignSelf: 'flex-start', marginVertical: -5 },
    words: { color: theme.colors.text.secondary, ...Typography.variant('body') },
    small: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'], ...Typography.variant('meta') },
    grow: { flex: 1, minWidth: 0 },
    list: { flexDirection: 'row', flexWrap: 'wrap', paddingTop: theme.space.s6, paddingBottom: theme.space.s2 },
    part: { flexDirection: 'row', alignItems: 'flex-start', gap: 9, minHeight: 26, paddingVertical: 3 },
    beside: { width: '50%', paddingRight: theme.space.s10 },
    alone: { width: '100%' },
    dotColumn: { width: 16, height: 20, alignItems: 'center', justifyContent: 'center' },
    dot: { width: 4, height: 4, borderRadius: 2, backgroundColor: theme.colors.text.tertiary },
    count: { flexDirection: 'row', alignItems: 'center', gap: 3 },
    flow: { paddingLeft: 12, paddingRight: 4, paddingBottom: FLOW_BELOW_PX },
    flowList: { flexDirection: 'row', flexWrap: 'wrap' },
    flowPart: { width: '50%', height: FLOW_ROW_PX, flexDirection: 'row', alignItems: 'center', gap: 5, paddingRight: 4 },
    more: { height: FLOW_MORE_PX, alignItems: 'flex-start', justifyContent: 'center' },
}));
