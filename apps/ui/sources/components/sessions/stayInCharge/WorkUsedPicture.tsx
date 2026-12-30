import * as React from 'react';
import { Pressable, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

import { layoutWorkUsed, type WorkUsedFlow } from './workUsed';

const ROOMS = { payer: 74, worker: 38, picture: 236, gap: 7 } as const;

export type WorkUsedName = Readonly<{ key: string; title: string; agentId?: string | null; line?: string }>;

/** One picture from who pays, at the left, to who used it, at the right. A press on a name lights its ways. */
export const WorkUsedPicture = React.memo(function WorkUsedPicture({ flows, payers, workers, formatAmount, testID }: Readonly<{
    testID: string;
    flows: readonly WorkUsedFlow[];
    payers: readonly WorkUsedName[];
    workers: readonly WorkUsedName[];
    formatAmount: (tokens: number) => string;
}>) {
    const { theme } = useUnistyles();
    const [lit, setLit] = React.useState<string | null>(null);
    const drawn = React.useMemo(() => layoutWorkUsed(flows, ROOMS), [flows]);
    const name = (side: 'payer' | 'worker', names: readonly WorkUsedName[]) => (place: (typeof drawn.payers)[number]) => {
        const shown = names.find(candidate => candidate.key === place.key);
        if (!shown) return null;
        const key = `${side}:${place.key}`, amount = formatAmount(place.tokens), room = ROOMS[side];
        return <Pressable key={key} testID={`${testID}:${key}`} accessibilityRole="button" accessibilityState={{ selected: lit === key }}
            accessibilityLabel={`${shown.title}, ${amount}`} onPress={() => setLit(current => current === key ? null : key)}
            style={[styles.seat, side === 'payer' ? styles.payerSeat : styles.workerSeat, { top: place.center - room / 2, height: room }]}>
            {({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => <View style={[styles.name, side === 'worker' && styles.worker,
                (hovered || pressed) && styles.nameHovered, lit === key && styles.nameLit]}>{side === 'payer' ? <>
                <View style={styles.amountLine}>
                    {shown.agentId ? <AgentIcon agentId={shown.agentId} size={14} /> : null}
                    <Text style={styles.amount}>{amount}</Text>
                </View>
                <Text numberOfLines={2} style={styles.payerTitle}>{shown.title}</Text>
                {shown.line ? <Text numberOfLines={1} style={styles.payerLine}>{shown.line}</Text> : null}
            </> : <>
                <Text numberOfLines={2} style={styles.workerTitle}>{shown.title}</Text>
                <Text style={styles.workerAmount}>{amount}</Text>
            </>}</View>}
        </Pressable>;
    };
    return <View testID={testID} style={[styles.picture, { height: drawn.height }]}>
        {drawn.payers.map(name('payer', payers))}
        <View style={styles.ways} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Svg width="100%" height={drawn.height} viewBox={`0 0 100 ${drawn.height}`} preserveAspectRatio="none">
                {drawn.ways.map(way => {
                    const on = lit === `payer:${way.payerKey}` || lit === `worker:${way.workerKey}`;
                    return <Path key={`${way.payerKey}:${way.workerKey}`} d={way.path} fill={theme.colors.text.primary}
                        fillOpacity={on ? 0.88 : lit ? 0.07 : 0.16} />;
                })}
            </Svg>
        </View>
        {drawn.workers.map(name('worker', workers))}
    </View>;
});

const styles = StyleSheet.create(theme => ({
    picture: { width: '100%' },
    // The names keep their room on both sides and the ways take the rest, so the words never move with the amounts.
    ways: { position: 'absolute', top: 0, bottom: 0, left: 148, right: 120 },
    seat: { position: 'absolute', justifyContent: 'center' },
    payerSeat: { left: -8, width: 154 },
    workerSeat: { right: -8, width: 124 },
    name: { paddingHorizontal: 8, paddingVertical: 5, borderRadius: 9 },
    nameHovered: { backgroundColor: theme.colors.surface.hover },
    nameLit: { backgroundColor: theme.colors.surface.selected },
    worker: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    amountLine: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    amount: { ...Typography.variant('label', 'semiBold'), color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    payerTitle: { ...Typography.variant('meta'), color: theme.colors.text.primary },
    payerLine: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    workerTitle: { ...Typography.variant('label', 'medium'), color: theme.colors.text.primary, flex: 1, minWidth: 0 },
    workerAmount: { ...Typography.variant('label'), color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
