import * as React from 'react';
import { View } from 'react-native';
import Reanimated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { StyleSheet } from 'react-native-unistyles';

import { motionTokens } from '@/components/ui/motion/motionTokens';
import { Text } from '@/components/ui/text/Text';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';

import type { ExperimentIdea } from './experimentView';

/** The ideas before anything is changed, by what they are about. The first ones to be made are marked once the list is final. */
export const ExperimentIdeaBoard = React.memo(function ExperimentIdeaBoard(props: Readonly<{ ideas: readonly ExperimentIdea[]; /** One on a phone. */ columns: number }>) {
    const { ideas, columns } = props;
    const reducedMotion = useReducedMotionPreference();
    const [atFirst] = React.useState(() => new Set(ideas.map((idea) => idea.name)));
    // The Agent sorts its whole list anew with each idea: what stands here keeps its place, and a new one comes after it.
    const [seen, setSeen] = React.useState<readonly string[]>(() => [...atFirst]);
    const arrived = ideas.filter((idea) => !seen.includes(idea.name));
    if (arrived.length > 0) setSeen([...seen, ...new Set(arrived.map((idea) => idea.name))]);
    const byName = new Map(ideas.map((idea) => [idea.name, idea]));
    const groups = new Map<string, ExperimentIdea[]>();
    for (const name of seen) {
        const idea = byName.get(name);
        if (!idea) continue;
        const group = groups.get(idea.group ?? '');
        if (group) group.push(idea);
        else groups.set(idea.group ?? '', [idea]);
    }
    const final = ideas.some((idea) => idea.goesFirst);
    const sections = [...groups];
    const lines = Array.from({ length: Math.ceil(sections.length / columns) }, (_, line) => sections.slice(line * columns, (line + 1) * columns));
    return (
        <View testID="experiment-ideas" style={columns === 1 ? styles.near : styles.board}>
            {lines.map((line) => (
                <View key={line[0]![0]} style={styles.line}>
                    {line.map(([group, items]) => (
                        <View key={group} style={styles.group}>
                            {group === '' ? null : <Text variant="heading" accessibilityRole="header" style={styles.title}>{group}</Text>}
                            {items.map((idea) => (
                                <Reanimated.View key={idea.name} entering={atFirst.has(idea.name) ? undefined : (reducedMotion ? FadeIn : FadeInDown).duration(motionTokens.durationMs.slow)}>
                                    <View testID="experiment-idea" accessible accessibilityLabel={[idea.goesFirst ? t('experiments.ideas.first') : null, idea.name, idea.reason].filter(Boolean).join(', ')}
                                        style={[styles.idea, columns === 1 ? null : styles.tall, idea.goesFirst ? styles.first : final ? styles.later : null]}>
                                        <Text variant="label">{idea.name}</Text>
                                        {idea.reason ? <Text variant="body" style={styles.reason}>{idea.reason}</Text> : null}
                                    </View>
                                    {idea.goesFirst ? <View style={styles.mark}><Text variant="meta" emphasis="semiBold" style={styles.markText}>{t('experiments.ideas.first')}</Text></View> : null}
                                </Reanimated.View>
                            ))}
                        </View>
                    ))}
                    {Array.from({ length: columns - line.length }, (_, index) => <View key={index} style={styles.group} />)}
                </View>
            ))}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    board: { gap: 28 },
    near: { gap: 18, paddingTop: theme.space.s4 },
    line: { flexDirection: 'row', alignItems: 'flex-start', gap: 26 },
    group: { flex: 1, minWidth: 0, gap: 8 },
    title: { marginBottom: theme.space.s6 },
    idea: { paddingVertical: 11, paddingHorizontal: 13, borderRadius: 13, borderWidth: 1, borderColor: theme.colors.edge.default, backgroundColor: theme.colors.edge.cardFill },
    tall: { minHeight: 78 },
    /** The ring lies around the card, so nothing in it moves. */
    first: { margin: -1, borderWidth: 2, borderRadius: 14, borderColor: theme.colors.text.primary },
    later: { opacity: 0.55 },
    reason: { color: theme.colors.text.secondary },
    mark: { position: 'absolute', top: -9, right: 10, height: 18, justifyContent: 'center', paddingHorizontal: theme.space.s8, borderRadius: 9, backgroundColor: theme.colors.button.primary.background },
    markText: { color: theme.colors.button.primary.tint },
}));
