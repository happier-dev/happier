import * as React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { ScrollView, useWindowDimensions, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { Avatar, Collection, Icon, PageHeader, Text as CollectionText, useHappierCollection, type CollectionAnatomy, type CollectionProps } from '@happier-dev/plugin-ui';
import { PiecePicture, PiecePictureMini, type PiecePictureGroup, type PiecePictureMark } from '@happier-dev/plugin-ui/presentation';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { Text } from '@/components/ui/text/Text';

import { BIG_JOB_FIXTURE_PHASES, BIG_JOB_FIXTURE_TASKS, type BigJobFixtureTask } from './bigJobFixture';

/** Dev-only specimen of a large job's picture, drawn by the real owner from fixture data only. */

const TASKS = new Map(BIG_JOB_FIXTURE_TASKS.map(task => [task[0], task]));
const WORDS: Record<string, string> = {
    needs_you: 'Needs you', can_start: 'Can start', working: 'Working', waiting: 'Waiting', ready_for_review: 'Ready for review', done: 'Done',
};

function reach(key: string, next: (key: string) => readonly string[]): ReadonlySet<string> {
    const found = new Set<string>();
    const open = [...next(key)];
    while (open.length) {
        const at = open.pop()!;
        if (found.has(at)) continue;
        found.add(at);
        open.push(...next(at));
    }
    return found;
}

const FOLLOWERS = new Map<string, string[]>();
for (const task of BIG_JOB_FIXTURE_TASKS) for (const before of task[5]) FOLLOWERS.set(before, [...FOLLOWERS.get(before) ?? [], task[0]]);

const GROUPS: readonly PiecePictureGroup[] = BIG_JOB_FIXTURE_PHASES.map(({ key, title }, index) => {
    const tasks = BIG_JOB_FIXTURE_TASKS.filter(task => task[2] === key);
    const done = tasks.filter(task => task[3] === 'done').length;
    return {
        key, title,
        summary: done === tasks.length ? 'Done' : done ? `${done} of ${tasks.length}` : String(tasks.length),
        progress: done === tasks.length ? 'done' : done ? 'now' : 'later',
        ...(index === 4 ? { day: { title: '1 April', detail: 'Nora set this day' } } : {}),
        marks: tasks.map((task): PiecePictureMark => ({ key: task[0], state: task[3] as PiecePictureMark['state'], step: task[4] })),
    };
});

export function BigJobSpecimen(): React.ReactElement {
    const { scene } = useLocalSearchParams<{ scene?: string }>();
    return scene === 'flow' ? <BigJobFlowSpecimen /> : <BigJobPictureSpecimen />;
}

function BigJobPictureSpecimen(): React.ReactElement {
    const { width } = useWindowDimensions();
    const [opened, setOpened] = React.useState('');
    const pictures: ReadonlyArray<readonly [title: string, groups: readonly PiecePictureGroup[], openGroupKey?: string]> = [
        ['The whole job', GROUPS],
        ['One phase', GROUPS, BIG_JOB_FIXTURE_PHASES[2]?.key],
        ['With an empty phase', [...GROUPS.slice(0, 2), { key: 'empty', title: 'Clean up', summary: 'Empty', progress: 'later', marks: [] }]],
    ];
    return (
        <ScrollView style={styles.page} contentContainerStyle={{ padding: width < 600 ? 16 : 40, gap: 48 }}>
            {pictures.map(([title, groups, openGroupKey]) => (
                <View key={title} style={{ gap: 16, maxWidth: 1080 }}>
                    <Text style={styles.title}>{title}</Text>
                    <PiecePicture
                        accessibilityLabel="12 of 140 Tasks are done"
                        groups={groups}
                        openGroupKey={openGroupKey}
                        emptyLabel="Nothing in it yet"
                        describe={key => {
                            const task = TASKS.get(key);
                            const waiting = reach(key, at => FOLLOWERS.get(at) ?? []).size;
                            return { title: task?.[1] ?? key, state: WORDS[task?.[3] ?? ''] ?? '', ...(waiting ? { detail: `${waiting} wait for it` } : {}) };
                        }}
                        related={key => ({ waiting: reach(key, at => FOLLOWERS.get(at) ?? []), before: reach(key, at => TASKS.get(at)?.[5] ?? []) })}
                        onOpen={setOpened}
                        onOpenGroup={setOpened}
                        testID={`big-job-picture-${openGroupKey ?? groups.length}`}
                    />
                </View>
            ))}
            <Text style={styles.title}>{opened ? `Opened ${opened}` : ' '}</Text>
        </ScrollView>
    );
}

type FixtureEdge = Readonly<{ from: string; to: string }>;
type FlowItem = Readonly<{ key: string; title: string }> & (
    | Readonly<{ kind: 'phase'; marks: readonly PiecePictureMark[]; tally: string; note: string | undefined }>
    | Readonly<{ kind: 'task'; task: BigJobFixtureTask }>
);

const FIXTURE_EDGES: readonly FixtureEdge[] = BIG_JOB_FIXTURE_TASKS.flatMap(([to, , , , , waitsFor]) => waitsFor.map(from => ({ from, to })));
const BUILD_NEEDS: Readonly<Record<string, string>> = { b1: 'Needs a key', d1: 'Needs a program', c6: 'Needs your answer' };
const PHASE_NOTES: Readonly<Record<string, string>> = { b: 'Four need you', m: 'Begins with your yes' };
const ASSIGNEES: Readonly<Record<string, string>> = { n: 'Nora', s: 'Sam', claude: 'Claude', codex: 'Codex', flow: 'Translate and check' };

const FLOW_ITEMS: readonly FlowItem[] = GROUPS.flatMap((group): FlowItem[] => [
    {
        kind: 'phase', key: group.key, title: group.title, note: PHASE_NOTES[group.key],
        marks: group.marks.map(mark => BUILD_NEEDS[mark.key] ? { ...mark, state: 'needs_you' } : mark),
        tally: `${group.marks.filter(mark => mark.state === 'done').length} of ${group.marks.length}`,
    },
    ...BIG_JOB_FIXTURE_TASKS.filter(task => task[2] === group.key).map((task): FlowItem => ({ kind: 'task', key: task[0], title: task[1], task })),
]);

const flowKey = (item: FlowItem) => item.key;
const flowTitle = (item: FlowItem) => item.title;
const quoteTask = (title: string) => `“${title}”`;

function fixtureFlowGraph(edges: readonly FixtureEdge[]) {
    const before = new Map<string, string[]>();
    for (const { from, to } of edges) {
        const predecessors = before.get(to);
        if (predecessors) predecessors.push(from);
        else before.set(to, [from]);
    }
    const columns = new Map<string, number>();
    // Inside each phase a Task stands one step after its latest prerequisite. Links from other phases enter the phase.
    const columnFor = (id: string, phase: string): number => {
        const known = columns.get(id);
        if (known !== undefined) return known;
        let column = 0;
        for (const prior of before.get(id) ?? []) {
            if (TASKS.get(prior)?.[2] === phase) column = Math.max(column, columnFor(prior, phase) + 1);
        }
        columns.set(id, column);
        return column;
    };
    for (const [id, , phase] of BIG_JOB_FIXTURE_TASKS) columnFor(id, phase);
    return { before, columns };
}

function flowWaitNote(task: BigJobFixtureTask, before: readonly string[]): string {
    const [id, , , state, , , who] = task;
    if (BUILD_NEEDS[id]) return BUILD_NEEDS[id];
    if (state === 'working') return `${ASSIGNEES[who]} works on it`;
    if (state === 'needs_you') return 'Waits for your answer';
    if (state === 'done') return 'Done';

    const waitingOn = before.map(key => TASKS.get(key)).filter(task => task !== undefined).filter(task => task[3] !== 'done');
    const names = waitingOn.slice(0, 2).map(task => quoteTask(task[1]));
    if (names.length === 0) return 'Can start';
    return `After ${names.join(' and ')}${waitingOn.length > 2 ? ` and ${waitingOn.length - 2} more` : ''}`;
}

function flowGlyph(item: FlowItem): React.ReactNode {
    if (item.kind === 'phase') return null;
    const [id, , , state] = item.task;
    if (BUILD_NEEDS[id] || state === 'needs_you') return <Icon name="attention" tone="attention" size="small" />;
    if (state === 'done') return <Icon name="check" tone="secondary" size="small" />;
    if (state === 'working') return <Icon name="run" tone="secondary" size="small" />;
    return <Icon name={state === 'can_start' ? 'task' : 'waiting'} tone="muted" size="small" />;
}

function flowTitleMeta(item: FlowItem): React.ReactNode {
    if (item.kind === 'phase') return null;
    const who = item.task[6];
    if (who === 'claude' || who === 'codex') return <AgentIcon agentId={who} size={16} />;
    if (who === 'flow') return <Icon name="workflow" size="small" tone="secondary" />;
    return <Avatar name={ASSIGNEES[who]} size="small" />;
}

function BigJobFlowSpecimen(): React.ReactElement {
    const [edges, setEdges] = React.useState(FIXTURE_EDGES);
    const [openGroups, setOpenGroups] = React.useState<ReadonlySet<string>>(() => new Set(['b']));
    const [openKey, setOpenKey] = React.useState<string | null>(null);
    const { before, columns } = React.useMemo(() => fixtureFlowGraph(edges), [edges]);
    const model = useHappierCollection({ items: FLOW_ITEMS, keyOf: flowKey, openKey, onOpenChange: setOpenKey });
    const anatomy = React.useMemo<CollectionAnatomy<FlowItem>>(() => ({
        columnTitles: { title: 'Task' },
        title: flowTitle,
        glyph: flowGlyph,
        titleMeta: flowTitleMeta,
        accessibilityLabel: item => item.kind === 'phase'
            ? [item.title, item.tally, item.note].filter(Boolean).join(', ')
            : `${item.title}, ${flowWaitNote(item.task, before.get(item.key) ?? [])}, ${ASSIGNEES[item.task[6]]}`,
    }), [before]);

    const nodeForItem = React.useCallback((item: FlowItem) => item.kind === 'phase'
        ? { group: true }
        : { parentNodeId: item.task[2], column: columns.get(item.key) ?? 0 }, [columns]);
    const flow = React.useMemo<NonNullable<CollectionProps<FlowItem>['flow']>>(() => ({
        nodeForItem,
        edges,
        openGroupIds: openGroups,
        onToggleGroup: id => setOpenGroups(current => {
            const next = new Set(current);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        }),
        onConnect: (from, to) => setEdges(current => current.some(edge => edge.from === from && edge.to === to)
            ? current : [...current, { from, to }]),
        onDisconnect: (from, to) => setEdges(current => current.filter(edge => edge.from !== from || edge.to !== to)),
        refuse: (from, to) => {
            if (from === to || reach(from, key => before.get(key) ?? []).has(to)) return 'That would go round in a circle';
            const target = TASKS.get(to);
            return target && ['working', 'done', 'ready_for_review'].includes(target[3])
                ? `${quoteTask(target[1])} has already begun` : null;
        },
        removeLabel: 'Take this line away',
        renderDetail: item => item.kind === 'phase' ? <PiecePictureMini marks={item.marks} /> : null,
        renderSubtitle: item => {
            const note = item.kind === 'phase' ? [item.tally, item.note].filter(Boolean).join(' · ') : flowWaitNote(item.task, before.get(item.key) ?? []);
            return note && <CollectionText value={note} tone="secondary" />;
        },
    }), [before, edges, nodeForItem, openGroups]);

    return (
        <View style={styles.page}>
            <CoreCollectionScope>
                <Collection
                    title="Sub-tasks"
                    titleKind="section"
                    header={({ title }) => title}
                    accessibilityLabel="Sub-tasks"
                    model={model}
                    anatomy={anatomy}
                    presentation="flow"
                    minListWidth={340}
                    minDetailWidth={320}
                    preferredListRatio={0.65}
                    testID="big-job-flow"
                    renderDetail={key => {
                        const task = TASKS.get(key);
                        return task && <PageHeader title={task[1]} description={flowWaitNote(task, before.get(key) ?? [])} />;
                    }}
                    flow={flow}
                />
            </CoreCollectionScope>
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    page: { flex: 1, backgroundColor: theme.colors.background.canvas },
    title: { color: theme.colors.text.primary, fontSize: 17 },
}));
