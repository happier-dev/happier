import * as React from 'react';
import { Pressable, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { formatTokenCount } from '@/utils/format/usageNumbers';

import { layoutWorkUsed, type WorkUsedFlow } from './workUsed';

const ROOMS = { payer: 58, worker: 44, picture: 236, gap: 8 } as const;

export type WorkUsedName = Readonly<{ key: string; title: string; agentId?: string | null }>;

/** One picture from who pays, at the left, to who used it, at the right. A press on a name lights its ways. */
export const WorkUsedPicture = React.memo(function WorkUsedPicture({ flows, payers, workers, testID }: Readonly<{
    testID: string;
    flows: readonly WorkUsedFlow[];
    payers: readonly WorkUsedName[];
    workers: readonly WorkUsedName[];
}>) {
    const { theme } = useUnistyles();
    const [lit, setLit] = React.useState<string | null>(null);
    const drawn = React.useMemo(() => layoutWorkUsed(flows, ROOMS), [flows]);
    const name = (side: 'payer' | 'worker', names: readonly WorkUsedName[]) => (place: (typeof drawn.payers)[number]) => {
        const shown = names.find(candidate => candidate.key === place.key);
        if (!shown) return null;
        const key = `${side}:${place.key}`, amount = formatTokenCount(place.tokens), room = ROOMS[side];
        return <Pressable key={key} testID={`${testID}:${key}`} accessibilityRole="button" accessibilityState={{ selected: lit === key }}
            accessibilityLabel={`${shown.title}, ${amount}`} onPress={() => setLit(current => current === key ? null : key)}
            style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => [styles.name, side === 'payer' ? styles.payer : styles.worker,
                { top: place.center - room / 2, height: room }, (lit === key || hovered || pressed) && styles.nameLit]}>
            {side === 'payer' ? <>
                <View style={styles.amountLine}>
                    {shown.agentId ? <AgentIcon agentId={shown.agentId} size={14} /> : null}
                    <Text style={styles.amount}>{amount}</Text>
                </View>
                <Text numberOfLines={2} style={styles.payerTitle}>{shown.title}</Text>
            </> : <>
                <Text numberOfLines={2} style={styles.workerTitle}>{shown.title}</Text>
                <Text style={styles.workerAmount}>{amount}</Text>
            </>}
        </Pressable>;
    };
    return <View testID={testID} style={[styles.picture, { height: drawn.height }]}>
        <View style={styles.side}>{drawn.payers.map(name('payer', payers))}</View>
        <View style={styles.ways} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Svg width="100%" height={drawn.height} viewBox={`0 0 100 ${drawn.height}`} preserveAspectRatio="none">
                {drawn.ways.map(way => {
                    const on = lit === `payer:${way.payerKey}` || lit === `worker:${way.workerKey}`;
                    return <Path key={`${way.payerKey}:${way.workerKey}`} d={way.path} fill={on ? theme.colors.text.primary : theme.colors.text.tertiary}
                        fillOpacity={on ? 0.85 : lit ? 0.14 : 0.32} />;
                })}
            </Svg>
        </View>
        <View style={styles.side}>{drawn.workers.map(name('worker', workers))}</View>
    </View>;
});

const styles = StyleSheet.create(theme => ({
    picture: { flexDirection: 'row', width: '100%' },
    side: { flex: 1, minWidth: 0 },
    ways: { flex: 1.1 },
    name: { position: 'absolute', justifyContent: 'center', paddingHorizontal: theme.space.s8, borderRadius: theme.borderRadius.md },
    nameLit: { backgroundColor: theme.colors.surface.selected },
    payer: { left: 0, right: theme.space.s4 },
    worker: { left: theme.space.s4, right: 0, flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    amountLine: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    amount: { ...Typography.variant('label', 'semiBold'), color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    payerTitle: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    workerTitle: { ...Typography.variant('label'), color: theme.colors.text.primary, flex: 1, minWidth: 0 },
    workerAmount: { ...Typography.variant('meta'), color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
