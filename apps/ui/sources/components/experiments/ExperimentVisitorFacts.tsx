import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { ExperimentVisitorNow } from './experimentVisitorView';

type Kept = Extract<ExperimentVisitorNow, { kind: 'kept' }>;
type Mark = 'done' | 'works' | 'open';

/** After Keep, or by the results: chosen, seen by everybody, out of the code. Three facts, and never one word for them. */
export function ExperimentVisitorFacts(props: Readonly<{ kept: Kept; codeAction?: React.ReactNode; /** Inside a card, which has the frame already. */ plain?: boolean }>) {
    const { kept } = props;
    const { theme } = useUnistyles();
    const mark = (state: Mark) => state === 'works' ? <ActivitySpinner size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
        : <Icon name={state === 'done' ? 'check' : 'circle'} size={ICON_SIZE.sm} color={state === 'done' ? theme.colors.state.success.foreground : theme.colors.text.secondary} />;
    const facts: readonly Readonly<{ id: string; mark: Mark; title: string; line?: string; action?: React.ReactNode }>[] = [
        { id: 'chosen', mark: 'done', title: t(kept.by === 'person' ? 'experimentVisitors.kept.you' : 'experimentVisitors.kept.results', { name: kept.name }),
            line: kept.by === 'person' ? kept.line : `${t('experimentVisitors.kept.resultsLine')} ${kept.line}` },
        kept.state === 'confirmed' ? { id: 'everybody', mark: 'done', title: t('experimentVisitors.kept.everybody'), line: t('experimentVisitors.kept.everybodyLine') }
            : kept.state === 'asked' ? { id: 'everybody', mark: 'works', title: t('experimentVisitors.kept.showing') }
            : { id: 'everybody', mark: 'open', title: t('experimentVisitors.kept.refused'), line: kept.problem },
        ...(kept.code === undefined ? [] : [kept.code === 'out' ? { id: 'code', mark: 'done' as const, title: t('experimentVisitors.kept.outOfCode') }
            : { id: 'code', mark: 'open' as const, title: t('experimentVisitors.kept.inCode'), line: t('experimentVisitors.kept.inCodeLine'), action: props.codeAction }]),
    ];
    return (
        <View testID="experiment-visitor-facts" style={props.plain ? undefined : styles.root}>
            {facts.map((fact, index) => (
                <View key={fact.id} style={[styles.fact, index === 0 ? null : styles.next, props.plain ? styles.plain : null, props.plain && index === 0 ? styles.first : null]}>
                    <View style={styles.mark}>{mark(fact.mark)}</View>
                    <View style={styles.words}>
                        <Text variant="body" emphasis="semiBold">{fact.title}</Text>
                        {fact.line ? <Text variant="body" style={styles.quiet}>{fact.line}</Text> : null}
                    </View>
                    {fact.action}
                </View>
            ))}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border.default },
    fact: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, paddingVertical: theme.space.s10, paddingHorizontal: theme.space.s14 },
    next: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    plain: { paddingHorizontal: 0 },
    first: { paddingTop: 0 },
    mark: { width: ICON_SIZE.sm, alignItems: 'center' },
    words: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
