import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierPressable, PieceMark, type PiecePictureMark } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { useWorkTheme } from '@/components/work/workTheme';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import type { PlanVersionChange } from './planTaskSaveState';

/** A long list opens on a press; the head already says how many there are. */
const SHOWN = 5;
const MARK_PX = 16;

type Name = Readonly<{ id: string; title: string }>;

/** What the new version of a plan does to its saved job, before anything is changed. */
export function PlanVersionChangeView(props: Readonly<{
    change: PlanVersionChange;
    onUse?: () => void | Promise<void>;
    onLeave?: () => void;
    testID: string;
}>) {
    const styles = stylesheet;
    const { change, testID } = props;
    const phases = new Set(change.added.map(task => task.phase));
    const [only] = phases;
    const oneNew = change.added.length + change.addedPhases.length;
    const added = [...change.addedPhases.map((title, index) => ({ id: `phase-${index}`, title: t('session.planOutput.versionPhase', { name: title }) })), ...change.added];
    return (
        <View testID={testID} style={styles.block}>
            {change.readAgain ? <Text accessibilityLiveRegion="polite" style={styles.quiet}>{t('session.planOutput.versionReadAgain')}</Text> : null}
            {(change.keeps ?? []).map(task => (
                <Text key={task.id} accessibilityLiveRegion="polite" style={styles.quiet}>{t('session.planOutput.versionKeeps', { name: task.title })}</Text>
            ))}
            <View style={styles.parts}>
                <Part mark="new" title={t('session.planOutput.versionNew', { count: oneNew })} names={added} testID={`${testID}-new`}
                    note={change.addedPhases.length === 0 && phases.size === 1 && only ? t('session.planOutput.versionAllIn', { name: only }) : undefined} />
                <Part mark="gone" title={t('session.planOutput.versionGone', { count: change.gone.length })} names={change.gone} testID={`${testID}-gone`}
                    note={t('session.planOutput.versionNotBegun')} />
                <Part mark="working" title={t('session.planOutput.versionStays', { count: change.goesOn.length })} names={change.goesOn} testID={`${testID}-stays`}
                    note={t('session.planOutput.versionKept')} />
            </View>
            {change.rearranged > 0 ? <Text style={styles.quiet}>{t('session.planOutput.versionRearranged', { count: change.rearranged })}</Text> : null}
            <View style={styles.actions}>
                {props.onUse ? <RoundButton testID={`${testID}-use`} size="small" title={t('session.planOutput.useNewPlan')} action={async () => props.onUse?.()} /> : null}
                {props.onLeave ? <RoundButton testID={`${testID}-leave`} size="small" display="secondary" title={t('session.planOutput.leaveAsIs')} onPress={props.onLeave} /> : null}
            </View>
        </View>
    );
}

function Part(props: Readonly<{ mark: PiecePictureMark['state']; title: string; note?: string; names: readonly Name[]; testID: string }>) {
    const styles = stylesheet;
    const theme = useWorkTheme();
    const [all, setAll] = React.useState(false);
    if (props.names.length === 0) return null;
    const names = all ? props.names : props.names.slice(0, SHOWN);
    const more = props.names.length - names.length;
    return (
        <View testID={props.testID} style={styles.part}>
            <View style={styles.head}>
                <PieceMark state={props.mark} size={MARK_PX} theme={theme} />
                <Text style={styles.title}>{props.title}</Text>
            </View>
            <View style={styles.names}>
                {props.note ? <Text style={styles.quiet}>{props.note}</Text> : null}
                {names.map(name => <Text key={name.id} style={props.mark === 'gone' ? styles.gone : styles.name}>{name.title}</Text>)}
                {more > 0 ? (
                    <HappierPressable testID={`${props.testID}-more`} accessibilityRole="button" expanded={false} onPress={() => setAll(true)} style={styles.more}>
                        <Text style={styles.quiet}>{t('session.planOutput.versionMore', { count: more })}</Text>
                    </HappierPressable>
                ) : null}
            </View>
        </View>
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    block: { width: '100%', gap: theme.space.s12 },
    // Three columns where the card has room, one below the other on a phone.
    parts: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s16, rowGap: theme.space.s16 },
    part: { flexGrow: 1, flexShrink: 1, flexBasis: 180, minWidth: 0, gap: theme.space.s4 },
    head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    names: { paddingLeft: MARK_PX + theme.space.s8, gap: theme.space.s4 },
    title: { flexShrink: 1, color: theme.colors.text.primary, ...Typography.variant('body', 'semiBold') },
    name: { color: theme.colors.text.primary, ...Typography.variant('body') },
    gone: { color: theme.colors.text.secondary, textDecorationLine: 'line-through', ...Typography.variant('body') },
    quiet: { color: theme.colors.text.secondary, ...Typography.variant('body') },
    more: { alignSelf: 'flex-start', minHeight: 24, justifyContent: 'center' },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
}));
