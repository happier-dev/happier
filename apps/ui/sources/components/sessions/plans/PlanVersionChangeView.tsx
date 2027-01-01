import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierPressable, PieceMark, PiecePicture, type PiecePictureGroup, type PiecePictureMark } from '@happier-dev/plugin-ui/presentation';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useWorkTheme } from '@/components/work/workTheme';
import { useClaimedTaskGroups } from '@/components/work/status/useClaimedTaskGroups';
import { describePieceGroup } from '@/components/work/status/workStatusBuckets';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
import { refusalWords } from './PlanTaskSave';
import type { PlanVersionChange, PlanVersionPhase } from './planTaskSaveState';

/** What goes on is only said for reassurance, so a long list opens on a press. */
const SHOWN = 5;
const MARK_PX = 16;

type Task = Readonly<{ id: string; title: string; agent?: React.ReactNode }>;

function groupOf({ key, title, tasks }: PlanVersionPhase, several: boolean): PiecePictureGroup {
    // What falls away is drawn, but no longer counts.
    const stays = tasks.filter(({ state }) => state !== 'gone');
    const done = stays.filter(({ state }) => state === 'done').length;
    const begun = done > 0 || stays.some(({ state }) => state !== 'waiting' && state !== 'can_start' && state !== 'new');
    const complete = stays.length > 0 && done === stays.length;
    return {
        key, title: title || (several ? t('sessionWork.overview.others') : ''),
        summary: complete ? describePieceGroup('done') : begun ? t('workStatus.items.tally', { done: String(done), total: String(stays.length) }) : String(stays.length),
        progress: complete ? 'done' : begun ? 'now' : 'later',
        marks: tasks.map(({ id, state }) => ({ key: id, state, step: 0 })),
    };
}

/** What the new version of a plan does to its saved job, laid over the job itself. */
export function PlanVersionChangeView(props: Readonly<{
    change: PlanVersionChange;
    serverId: string | null;
    onOpenTask: (taskId: string) => void;
    renderNewTaskAgent: (taskId: string) => React.ReactNode;
    testID: string;
}>) {
    const styles = stylesheet;
    const theme = useWorkTheme();
    const { change, onOpenTask, testID } = props;
    const claims = React.useMemo(() => change.picture.flatMap(phase => phase.tasks.flatMap(({ id, claim }) =>
        claim ? [{ id, ...claim }] : [])), [change.picture]);
    const live = useClaimedTaskGroups(props.serverId, claims);
    const picture = React.useMemo(() => change.picture.map(phase => ({
        ...phase, tasks: phase.tasks.map(task => {
            const group = task.claim ? live.get(task.id) : undefined;
            return group === undefined ? task : { ...task, state: group };
        }),
    })), [change.picture, live]);
    const groups = React.useMemo(() => picture.map(phase => groupOf(phase, picture.length > 1)), [picture]);
    const tasks = React.useMemo(() => new Map(picture.flatMap(phase => phase.tasks.map(task => [task.id, task] as const))), [picture]);
    const stopped = change.goesOn.filter(({ id }) => tasks.get(id)?.state === 'stopped').length;
    const allStopped = stopped > 0 && stopped === change.goesOn.length;
    const describe = React.useCallback((key: string) => {
        const task = tasks.get(key)!;
        return { title: task.title, state: task.state === 'new' ? t('session.planOutput.versionMarkNew')
            : task.state === 'gone' ? t('session.planOutput.versionMarkGone')
            : task.state === 'unread' ? '' : describePieceGroup(task.state) };
    }, [tasks]);
    const open = React.useCallback((key: string) => { if (tasks.get(key)?.state !== 'new') onOpenTask(key); }, [onOpenTask, tasks]);
    const phases = new Set(change.added.map(task => task.phase));
    const [only] = phases;
    const added = [...change.addedPhases.map((title, index) => ({ id: `phase-${index}`, title: t('session.planOutput.versionPhase', { name: title }) })), ...change.added.map(task => ({ ...task, agent: props.renderNewTaskAgent(task.id) }))];
    return (
        <View testID={testID} style={styles.page}>
            <Unchanged change={change} testID={`${testID}-note`} />
            {tasks.size > 0 ? <PiecePicture accessibilityLabel={t('session.planOutput.versionPicture')} groups={groups} describe={describe} onOpen={open}
                emptyLabel="" theme={theme} testID={`${testID}-picture`} /> : null}
            <View style={styles.parts}>
                <Part mark="new" title={t('session.planOutput.versionNew', { count: added.length })} tasks={added} testID={`${testID}-new`}
                    note={change.addedPhases.length === 0 && phases.size === 1 && only ? t('session.planOutput.versionAllIn', { name: only }) : undefined} />
                <Part mark="gone" title={t('session.planOutput.versionGone', { count: change.gone.length })} tasks={change.gone} testID={`${testID}-gone`}
                    note={t('session.planOutput.versionNotBegun')} onOpen={onOpenTask} />
                <Part mark={allStopped ? 'stopped' : 'working'} title={t('session.planOutput.versionStays', { count: change.goesOn.length })}
                    tasks={change.goesOn} testID={`${testID}-stays`} onOpen={onOpenTask} shown={SHOWN}
                    note={allStopped ? describePieceGroup('stopped') : stopped === 0 ? t('session.planOutput.versionKept', { count: change.goesOn.length }) : undefined} />
            </View>
            {change.rearranged > 0 ? <Text style={styles.quiet}>{t('session.planOutput.versionRearranged', { count: change.rearranged })}</Text> : null}
        </View>
    );
}

/** The person pressed, and the job stayed as it was: why, and what the same press does now. */
function Unchanged({ change, testID }: Readonly<{ change: PlanVersionChange; testID: string }>) {
    const styles = stylesheet;
    const { readAgain, keeps, refused } = change;
    if (!refused && !readAgain && !keeps?.length) return null;
    const words = refused ? refusalWords(refused) : keeps?.length ? keeps.map(({ title }) => t('session.planOutput.versionKeeps', { name: title })).join(' ')
        : readAgain!.began.length === 0 ? t('session.planOutput.versionReadAgain')
        : t('session.planOutput.versionBegan', { names: joinList(readAgain!.began.map(name => t('session.planOutput.quotedTask', { name }))),
            began: readAgain!.began.length, count: change.gone.length, before: readAgain!.goneBefore });
    return (
        <View testID={testID} accessibilityLiveRegion="polite" style={styles.note}>
            <View style={styles.noteMark}><Icon name="info" size={18} color={styles.quiet.color} /></View>
            <View style={styles.noteWords}>
                <Text style={styles.title}>{t('session.planOutput.versionUnchanged')}</Text>
                <Text style={styles.quiet}>{words}</Text>
            </View>
        </View>
    );
}

function Part(props: Readonly<{
    mark: PiecePictureMark['state']; title: string; note?: string; tasks: readonly Task[]; testID: string;
    onOpen?: (taskId: string) => void; shown?: number;
}>) {
    const styles = stylesheet;
    const theme = useWorkTheme();
    const [all, setAll] = React.useState(false);
    const { onOpen } = props;
    if (props.tasks.length === 0) return null;
    const tasks = all ? props.tasks : props.tasks.slice(0, props.shown);
    const more = props.tasks.length - tasks.length;
    const name = (title: string) => <Text style={props.mark === 'gone' ? styles.gone : styles.name}>{title}</Text>;
    return (
        <View testID={props.testID} style={styles.part}>
            <View style={styles.head}>
                <PieceMark state={props.mark} size={MARK_PX} theme={theme} />
                <Text style={styles.heading}>{props.title}</Text>
            </View>
            <View style={styles.names}>
                {props.note ? <Text style={styles.quiet}>{props.note}</Text> : null}
                {tasks.map(({ id, title, agent }) => onOpen
                    ? <HappierPressable key={id} accessibilityRole="link" onPress={() => onOpen(id)} style={styles.line}>{name(title)}</HappierPressable>
                    : <View key={id} style={styles.line}>{name(title)}{agent}</View>)}
                {more > 0 ? (
                    <HappierPressable testID={`${props.testID}-more`} accessibilityRole="button" expanded={false} onPress={() => setAll(true)} style={styles.line}>
                        <Text style={styles.quiet}>{t('session.planOutput.versionMore', { count: more })}</Text>
                    </HappierPressable>
                ) : null}
            </View>
        </View>
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    page: { gap: theme.space.s32 },
    // Three columns where the page has room, one below the other on a phone.
    parts: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s32, rowGap: theme.space.s24 },
    part: { flexGrow: 1, flexShrink: 1, flexBasis: 240, minWidth: 0, gap: theme.space.s4 },
    head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    names: { paddingLeft: MARK_PX + theme.space.s8 },
    line: { minHeight: 27, justifyContent: 'center', alignSelf: 'flex-start', maxWidth: '100%' },
    heading: { flexShrink: 1, color: theme.colors.text.primary, ...Typography.variant('label', 'semiBold') },
    title: { flexShrink: 1, color: theme.colors.text.primary, ...Typography.variant('body', 'semiBold') },
    name: { color: theme.colors.text.primary, ...Typography.variant('body') },
    gone: { color: theme.colors.text.secondary, textDecorationLine: 'line-through', ...Typography.variant('body') },
    quiet: { color: theme.colors.text.secondary, ...Typography.variant('body') },
    note: { flexDirection: 'row', gap: theme.space.s10, padding: theme.space.s12, borderRadius: theme.borderRadius.md, backgroundColor: theme.colors.surface.inset },
    noteMark: { width: 18, minHeight: 20, alignItems: 'center', justifyContent: 'center' },
    noteWords: { flex: 1, minWidth: 0, gap: theme.space.s2 },
}));
