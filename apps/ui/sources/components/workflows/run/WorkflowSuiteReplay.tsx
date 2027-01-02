import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { HappierPressable, joinHappierFacts, type HappierPressableStyleState } from '@happier-dev/plugin-ui/presentation';
import type { WorkflowProgressEnvelopeV1, WorkflowRunInvocationIndexV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { WorkflowRunStateMark } from '@/components/workflows/presentation/WorkflowLifecycleStatus';
import { formatPlaybackTime } from '@/components/workspaces/files/file/filePageMediaFacts';
import type { WorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { t } from '@/text';

import { describeWorkflowInvocationLifecycle, type WorkflowRecordedStatus } from '../presentation/workflowLifecyclePresentation';
import { useWorkflowTestFilmRead, type WorkflowTestFilmRead } from './useWorkflowTestFilm';
import type { WorkflowInvocationStructureEntry } from './workflowInvocationStructure';
import type { WorkflowSuiteTestRow } from './WorkflowSuiteResults';
import {
    countWorkflowSuiteTests, describeWorkflowSuiteResult, formatWorkflowSuiteCounts, orderWorkflowSuiteTests, type WorkflowSuiteSize,
} from './workflowSuiteResult';
import { describeMissingWorkflowTestFilm, listWorkflowTestSteps, readWorkflowTestFilmPlace } from './workflowTestFilm';
import { KeptTestFilm, type WorkflowTestFilmInput } from './WorkflowTestFilmSection';

/** How the Run page reads the film of the one test that is played. */
export type WorkflowSuiteFilmSource = Omit<WorkflowTestFilmInput, 'reading'> & Readonly<{
    actions: Pick<WorkflowRunDetailActions, 'getInvocation'>;
    /** Changes whenever the Run may have moved on. */
    revision: string;
}>;

/** What the Run's owner knows of its steps. */
export type WorkflowSuiteRecord = Readonly<{
    runId: string;
    definition: WorkflowDefinitionV1;
    invocations: readonly WorkflowRunInvocationIndexV1[];
    structure: ReadonlyMap<string, WorkflowInvocationStructureEntry>;
    progressById: ReadonlyMap<string, WorkflowProgressEnvelopeV1>;
    /** What a step says instead of its lifecycle. */
    statuses: ReadonlyMap<string, WorkflowRecordedStatus>;
    labelOf: (invocation: WorkflowRunInvocationIndexV1) => string | null;
    /** Why a step stopped. */
    causeOf: (invocationId: string) => string | null;
}>;

/** The mark and the words of a line stand in the same two columns in the list and under the player. */
const GLYPH_COLUMN = 18;
const OUTLINE = { width: '38%', maxWidth: 352 } as const;

/**
 * The tests of a suite played one at a time: a size, the film of the test at it, and its steps beside the other tests.
 * Only the chosen test's film is read.
 */
export const WorkflowSuiteReplay = React.memo(function WorkflowSuiteReplay(props: Readonly<{
    /** In the order the Run lists them. */
    tests: readonly WorkflowSuiteTestRow[];
    sizes: readonly WorkflowSuiteSize[];
    settled: boolean;
    record: WorkflowSuiteRecord;
    film: WorkflowSuiteFilmSource;
    /** The step open on the page when the person came here. */
    openedInvocationId: string | null;
    stacked: boolean;
    testIDPrefix: string;
}>): React.ReactElement | null {
    const { film, record, settled, sizes, stacked, testIDPrefix: prefix, tests } = props;
    const { theme } = useUnistyles();
    const played = React.useMemo(() => tests.filter((test) => test.status !== 'not_chosen'), [tests]);
    const [chosen, setChosen] = React.useState<Readonly<{ key: string; stepId: string | null }> | null>(() => {
        const { openedInvocationId: opened } = props;
        const place = opened === null ? null : readWorkflowTestFilmPlace({ ...record, selectedInvocationId: opened });
        const first = played.find((test) => place !== null && test.invocationId === place.invocationId)
            // Also while the Run goes on, a test that broke is the one with something to see.
            ?? orderWorkflowSuiteTests(played, true).find((test) => test.invocationId !== null) ?? played[0];
        return first === undefined ? null : { key: first.key, stepId: place !== null && first.invocationId === place.invocationId ? opened : null };
    });
    const test = played.find((item) => item.key === chosen?.key) ?? played[0];
    const standsAt = chosen?.key === test?.key ? chosen?.stepId ?? null : null;
    const invocationId = standsAt ?? test?.stoppedInvocationId ?? test?.invocationId ?? null;
    const [asked, setAsked] = React.useState(0);
    const read = useWorkflowTestFilmRead({ ...record, selectedInvocationId: invocationId, actions: film.actions, lifetime: film.lifetime,
        enabled: film.isActive, revision: `${film.revision}:${asked}` });
    const steps = React.useMemo(() => {
        const place = readWorkflowTestFilmPlace({ definition: record.definition, invocations: record.invocations, structure: record.structure, selectedInvocationId: invocationId });
        return place === null ? [] : listWorkflowTestSteps({ place, invocations: record.invocations, structure: record.structure });
    }, [invocationId, record.definition, record.invocations, record.structure]);
    if (test === undefined) return null;

    const statusOf = (row: WorkflowRunInvocationIndexV1) => record.statuses.get(row.id) ?? describeWorkflowInvocationLifecycle(row.lifecycle);
    const step = steps.find((row) => row.id === invocationId);
    const testStatus = test.status === null ? null : describeWorkflowSuiteResult(test.status);
    // The step that broke the test carries the test's own mark.
    const status = step && step.id !== test.stoppedInvocationId ? statusOf(step) : testStatus;
    const title = (step && record.labelOf(step)) ?? test.name;
    const line = [status?.label, step ? record.causeOf(step.id) : test.elapsed].filter(Boolean).join(' · ');

    const atSize = orderWorkflowSuiteTests(played.filter((item) => item.rowIndex === test.rowIndex), settled);
    // While the Run goes on no test changes its place.
    const groups = settled ? groupByStatus(atSize) : [atSize];
    const choose = (key: string) => setChosen({ key, stepId: null });
    const chooseSize = (id: string) => {
        const there = played.filter((item) => String(item.rowIndex) === id);
        const next = there.find((item) => item.blockId === test.blockId) ?? orderWorkflowSuiteTests(there, settled)[0];
        if (next) choose(next.key);
    };
    const outline = <View style={[styles.outline, stacked ? styles.outlineEdge : null]} testID={`${prefix}-replay-tests`}>
        {groups.map((group) => {
            const heading = settled ? formatWorkflowSuiteCounts(countWorkflowSuiteTests(group)) : '';
            return <View key={group[0]!.key} style={styles.group}>
                {heading === '' ? null : <Text variant="meta" emphasis="medium" accessibilityRole="header" style={styles.groupTitle}>{heading}</Text>}
                {group.map((item) => {
                    const open = item.key === test.key;
                    const own = item.status === null ? null : describeWorkflowSuiteResult(item.status);
                    return <React.Fragment key={item.key}>
                        <OutlineRow testID={`${prefix}-replay-test-${item.key}`} expanded={open} onPress={() => choose(item.key)} tall={stacked}
                            accessibilityLabel={joinHappierFacts(item.name, own?.label)}>
                            <Mark presentation={own} quiet={own?.quiet} />
                            <Text variant="body" emphasis={open ? 'semiBold' : undefined} style={[styles.words, own?.quiet ? styles.secondary : styles.primary]}>{item.name}</Text>
                            {item.elapsed === null ? null : <Text variant="meta" style={styles.time}>{item.elapsed}</Text>}
                        </OutlineRow>
                        {open && steps.length > 0 ? <View style={styles.steps}>{steps.map((row) => {
                            const current = row.id === invocationId;
                            const at = read.reading?.steps.get(row.id)?.startOffsetMs;
                            const failed = row.lifecycle === 'failed';
                            return <OutlineRow key={row.id} testID={`${prefix}-replay-step-${row.id}`} current={current} tall={stacked}
                                accessibilityLabel={joinHappierFacts(record.labelOf(row) ?? undefined, statusOf(row).label)}
                                onPress={() => setChosen({ key: item.key, stepId: row.id })}>
                                <View style={styles.glyph}>{failed ? <View style={styles.dot} /> : null}</View>
                                <Text variant="body" emphasis={current ? 'medium' : undefined} style={[styles.words, current ? styles.primary : styles.secondary, failed ? styles.failed : null]}>
                                    {record.labelOf(row)}</Text>
                                {at === undefined ? null : <Text variant="meta" style={styles.time}>{formatPlaybackTime(at / 1000)}</Text>}
                            </OutlineRow>;
                        })}</View> : null}
                    </React.Fragment>;
                })}
            </View>;
        })}
    </View>;
    const body = <View style={stacked ? null : styles.beside}>
        <View style={stacked ? null : styles.main}>
            <View style={[styles.sizes, stacked ? styles.sizesEdge : null]}>
                <SegmentedTabBar role="radiogroup" presentation="plain" segmentSizing="content" iconPlacement="leading" overflow="scroll" testIDPrefix={`${prefix}-replay-size`}
                    accessibilityLabel={t('workflowSuites.sizes.title')} activeTabId={String(test.rowIndex)} onSelectTab={chooseSize}
                    tabs={sizes.map((size) => {
                        const same = played.find((item) => item.blockId === test.blockId && item.rowIndex === size.index);
                        const own = same === undefined || same.status === null ? null : describeWorkflowSuiteResult(same.status);
                        return { id: String(size.index), label: size.name, ...(own === null ? {} : { description: own.label }),
                            icon: <View style={styles.tabMark}>
                                {own === null ? null : <Mark presentation={own} quiet={own.quiet} />}
                                <Icon name={size.icon} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                            </View> };
                    })} />
            </View>
            {read.status === 'read' && read.reading.film.status === 'kept'
                ? <KeptTestFilm key={read.reading.film.download.blobId} inCard browserWidth={sizes.find((size) => size.index === test.rowIndex)?.width} film={read.reading.film} reading={read.reading} runId={record.runId} title={title}
                    lifetime={film.lifetime} readFile={film.readFile} address={film.address} isActive={film.isActive} />
                : <NothingToPlay read={read} test={test} onRetry={() => setAsked((count) => count + 1)} testID={`${prefix}-replay-missing`} />}
            <View style={[styles.panel, stacked ? styles.panelEdge : null]} testID={`${prefix}-replay-step`}>
                <Mark presentation={status} />
                <View style={styles.words}>
                    <Text variant="body" emphasis="semiBold" style={styles.primary}>{title}</Text>
                    {line === '' ? null : <Text variant="body" style={styles.secondary}>{line}</Text>}
                </View>
            </View>
        </View>
        <View style={stacked ? styles.outlineBelow : styles.outlineBeside}>
            {stacked ? outline : <ScrollView style={StyleSheet.absoluteFill} showsVerticalScrollIndicator={false}>{outline}</ScrollView>}
        </View>
    </View>;
    // A phone gives the player its whole width; a card would take some of it.
    return stacked ? <View testID={`${prefix}-replay`}>{body}</View>
        : <SurfaceCard padding="none" style={styles.card} testID={`${prefix}-replay`}>{body}</SurfaceCard>;
});

/** Already ordered by status, so equal ones stand together. */
function groupByStatus(tests: readonly WorkflowSuiteTestRow[]): readonly (readonly WorkflowSuiteTestRow[])[] {
    const groups = new Map<WorkflowSuiteTestRow['status'], WorkflowSuiteTestRow[]>();
    for (const test of tests) groups.set(test.status, [...groups.get(test.status) ?? [], test]);
    return [...groups.values()];
}

/** The player's room stays, so the steps keep their place from test to test. */
function NothingToPlay(props: Readonly<{ read: WorkflowTestFilmRead; test: WorkflowSuiteTestRow; onRetry: () => void; testID: string }>) {
    const { read, test } = props;
    const ended = test.status !== 'running' && test.status !== 'waiting' && test.status !== null;
    const missing = read.status === 'failed' ? t('workflowSuites.recording.unreadable')
        : read.status === 'read' ? read.reading.film.status === 'dropped' ? t('workflowSuites.recording.passedNotKept')
            : t(describeMissingWorkflowTestFilm(read.reading.film) ?? 'workflowSuites.recording.notRecorded')
            : !ended ? t('workflowSuites.recording.notYet')
                : read.status === 'none' ? t('workflowSuites.recording.notRecorded') : null;
    return <View style={styles.stage}>
        {missing === null ? null : <SurfaceStateCard testID={props.testID} kind={read.status === 'failed' ? 'error' : 'empty'} size="line" title={missing}
            {...(read.status === 'failed' ? { action: { label: t('common.retry'), onPress: props.onRetry } } : {})} />}
    </View>;
}

function Mark(props: Readonly<{ presentation: React.ComponentProps<typeof WorkflowRunStateMark>['presentation'] | null; quiet?: boolean }>) {
    return <View style={[styles.glyph, props.quiet ? styles.quiet : null]}>
        {props.presentation === null ? null : <WorkflowRunStateMark presentation={props.presentation} size={ICON_SIZE.sm} />}
    </View>;
}

function OutlineRow(props: Readonly<{
    testID: string; accessibilityLabel: string; onPress: () => void; expanded?: boolean; current?: boolean; tall: boolean; children: React.ReactNode;
}>) {
    const { current, expanded } = props;
    const { theme } = useUnistyles();
    return <HappierPressable testID={props.testID} accessibilityLabel={props.accessibilityLabel} onPress={props.onPress}
        {...(expanded === undefined ? {} : { expanded })} {...(current === undefined ? {} : { selected: current, current: current ? true : undefined })}
        style={(state: HappierPressableStyleState) => [styles.row, expanded === undefined ? null : styles.testRow, props.tall ? styles.tallRow : null,
            current ? styles.current : state.hovered || state.pressed ? styles.hovered : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
        {props.children}
    </HappierPressable>;
}

const styles = StyleSheet.create((theme) => ({
    card: { width: 'auto', overflow: 'hidden' },
    beside: { flexDirection: 'row' },
    main: { flex: 1, minWidth: 0 },
    outlineBeside: { ...OUTLINE, borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: theme.colors.border.default },
    outlineBelow: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    sizes: { padding: theme.space.s8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.default },
    sizesEdge: { paddingHorizontal: 0, paddingTop: 0 },
    tabMark: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    stage: { aspectRatio: 16 / 10, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.surface.inset },
    panel: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s10, minHeight: 74, paddingHorizontal: theme.space.s16, paddingTop: theme.space.s12,
        paddingBottom: theme.space.s14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    panelEdge: { paddingHorizontal: 0 },
    outline: { padding: theme.space.s10, gap: theme.space.s8 },
    /** Its words start at the page's edge; only a row's fill stands out. */
    outlineEdge: { marginHorizontal: -theme.space.s10, paddingHorizontal: 0 },
    group: { gap: theme.space.s2 },
    groupTitle: { color: theme.colors.text.secondary, paddingHorizontal: theme.space.s10, paddingTop: theme.space.s8, paddingBottom: theme.space.s4 },
    row: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s10, paddingHorizontal: theme.space.s10, paddingVertical: theme.space.s4, borderRadius: theme.borderRadius.md },
    testRow: { paddingVertical: theme.space.s8 },
    tallRow: { paddingVertical: theme.space.s10 },
    steps: { paddingBottom: theme.space.s8 },
    hovered: { backgroundColor: theme.colors.surface.hover },
    current: { backgroundColor: theme.colors.surface.selected },
    glyph: { width: GLYPH_COLUMN, height: 20, alignItems: 'center', justifyContent: 'center' },
    quiet: { opacity: 0.5 },
    dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.state.danger.foreground },
    words: { flex: 1, minWidth: 0 },
    primary: { color: theme.colors.text.primary },
    secondary: { color: theme.colors.text.secondary },
    failed: { color: theme.colors.state.danger.textForeground },
    time: { color: theme.colors.text.tertiary, fontVariant: ['tabular-nums'], lineHeight: 20 },
}));
