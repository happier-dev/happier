import * as React from 'react';
import { View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { WorkflowRunStripView } from '@/components/workflows/library/WorkflowRunStripView';
import { WorkflowRunStateMark } from '@/components/workflows/presentation/WorkflowLifecycleStatus';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { CountedDisclosureItem } from '@/components/ui/lists/CountedDisclosureItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { RecordFacts, type RecordFact } from '@/components/ui/lists/RecordFacts';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { WorkflowSuiteGrid } from './WorkflowSuiteGrid';
import { WorkflowSuiteReplay, type WorkflowSuiteFilmSource, type WorkflowSuiteRecord } from './WorkflowSuiteReplay';
import {
    describeWorkflowSuiteResult,
    formatWorkflowSuiteCounts,
    isBrokenWorkflowSuiteTest,
    orderWorkflowSuiteTests,
    type WorkflowSuiteCounts,
    type WorkflowSuiteSize,
    type WorkflowSuiteTest,
    type WorkflowSuiteTestStatus,
} from './workflowSuiteResult';

/** One test as its row says it: the names and the cause come from the Run's own owners. */
export type WorkflowSuiteTestRow = WorkflowSuiteTest & Readonly<{
    name: string;
    /** Which data row it ran with, when the suite repeats the test. */
    rowName: string | null;
    /** The step that stopped it and why. */
    cause: string | null;
    elapsed: string | null;
}>;

/** Many tests that ended the same calm way read as one line; what needs reading is never folded. */
const FOLDED_STATUSES: readonly WorkflowSuiteTestStatus[] = ['passed', 'not_run', 'skipped', 'not_chosen'];
const UNFOLDED_ROWS = 6;
/** The strip shows the shape of a long suite; a short one is read whole in its rows. */
const STRIP_FROM_TESTS = 8;
/** One size is no comparison: its name stands in each line. */
const GRID_FROM_SIZES = 2;
/** The narrowest a test's name and a size's marked word keep beside each other. */
const GRID_TITLE_WIDTH = 200;
const GRID_COLUMN_WIDTH = 104;

const NO_SIZES: readonly WorkflowSuiteSize[] = [];

type Line = Readonly<{ kind: 'test'; test: WorkflowSuiteTestRow }>
    | Readonly<{ kind: 'fold'; status: WorkflowSuiteTestStatus; tests: readonly WorkflowSuiteTestRow[] }>;

function projectLines(tests: readonly WorkflowSuiteTestRow[], settled: boolean): readonly Line[] {
    const folded = new Set(FOLDED_STATUSES.filter((status) => status === 'not_chosen'
        || settled && tests.filter((test) => test.status === status).length > UNFOLDED_ROWS));
    const lines: Line[] = [];
    for (const test of tests) if (test.status === null || !folded.has(test.status)) lines.push({ kind: 'test', test });
    for (const status of FOLDED_STATUSES) {
        const group = folded.has(status) ? tests.filter((test) => test.status === status) : [];
        if (group.length > 0) lines.push({ kind: 'fold', status, tests: group });
    }
    return lines;
}

/** The bar a test takes in the strip: the shape of the whole suite, in the order it was written. */
function stripCell(test: WorkflowSuiteTest) {
    return { runId: test.key, kind: test.status === 'failed' ? 'failed' as const
        : test.status === 'passed' || test.status === 'flaky' ? 'ok' as const : 'none' as const };
}

/**
 * The tests of a suite's Run, each with its own outcome, and what they ran against. A row opens that test in the
 * Run's own detail; nothing here draws a second report of it.
 */
export const WorkflowSuiteResults = React.memo(function WorkflowSuiteResults(props: Readonly<{
    tests: readonly WorkflowSuiteTestRow[];
    counts: WorkflowSuiteCounts;
    settled: boolean;
    /** What the tests ran against, as far as the Run recorded it. */
    facts: readonly RecordFact[];
    /** The browser sizes every test runs at; two or more are compared in a grid. */
    sizes?: readonly WorkflowSuiteSize[];
    /** What the tests can be played from; absent where their films can't be read. */
    replay?: Readonly<{ record: WorkflowSuiteRecord; film: WorkflowSuiteFilmSource }> | null;
    /** The tests are played here now, so a detail beside them would show the same film twice. */
    onReplay?: () => void;
    selectedInvocationId: string | null;
    onSelect: (invocationId: string, event?: unknown) => void;
    onRetry?: () => void;
    testIDPrefix: string;
    style?: StyleProp<ViewStyle>;
}>): React.ReactElement {
    const prefix = props.testIDPrefix;
    const { theme } = useUnistyles();
    const summary = formatWorkflowSuiteCounts(props.counts);
    const chosen = props.tests.filter((test) => test.status !== 'not_chosen');
    const sizes = props.sizes ?? NO_SIZES;
    const isGrid = sizes.length >= GRID_FROM_SIZES;
    const phone = useDeviceType() === 'phone';
    const [width, setWidth] = React.useState<number | null>(null);
    const measure = (event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width);
    const stacked = width === null || width === 0 ? phone : width < GRID_TITLE_WIDTH + sizes.length * GRID_COLUMN_WIDTH;
    const [replaying, setReplaying] = React.useState<Readonly<{ from: string | null }> | null>(null);
    const isSelected = (test: WorkflowSuiteTestRow) => props.selectedInvocationId !== null
        && (props.selectedInvocationId === test.invocationId || props.selectedInvocationId === test.stoppedInvocationId);
    const row = (test: WorkflowSuiteTestRow) => {
        const status = test.status === null ? null : describeWorkflowSuiteResult(test.status);
        const invocationId = test.stoppedInvocationId ?? test.invocationId;
        const name = [test.name, test.rowName].filter(Boolean).join(' · ');
        // A pass is said by its mark and its time; every other outcome says its word.
        const detail = [test.status === 'passed' ? null : status?.label, test.elapsed].filter(Boolean).join(' · ') || undefined;
        return (
            <Item
                key={test.key}
                testID={`${prefix}-test-${test.key}`}
                title={name}
                titleStyle={status?.quiet ? { color: theme.colors.text.secondary } : undefined}
                subtitle={test.cause ?? undefined}
                subtitleLines={0}
                icon={status === null ? undefined : (
                    <View style={status.quiet ? styles.quiet : null}>
                        <WorkflowRunStateMark presentation={status} size={ICON_SIZE.sm} />
                    </View>
                )}
                detail={detail}
                detailStyle={isBrokenWorkflowSuiteTest(test.status) ? { color: theme.colors.state.danger.textForeground } : undefined}
                accessibilityLabel={[name, status?.label, test.elapsed, test.cause].filter(Boolean).join(' · ')}
                selected={isSelected(test)}
                showChevron={false}
                onPress={invocationId === null ? undefined : (event) => props.onSelect(invocationId, event)}
            />
        );
    };
    const fold = (status: WorkflowSuiteTestStatus, tests: readonly WorkflowSuiteTestRow[]) => {
        const presentation = describeWorkflowSuiteResult(status);
        return (
            <CountedDisclosureItem key={status} testID={`${prefix}-fold-${status}`}
                title={presentation.label} count={tests.length}
                icon={<View style={presentation.quiet ? styles.quiet : null}><WorkflowRunStateMark presentation={presentation} size={ICON_SIZE.sm} /></View>}>
                {tests.map(row)}
            </CountedDisclosureItem>
        );
    };
    const facts = props.facts.length === 0 ? null : (
        <ItemGroup header="none" surface="none" constrainToContentWidth={false}>
            <RecordFacts testID={`${prefix}-basis`} facts={props.facts} />
        </ItemGroup>
    );
    const unavailable = props.onRetry === undefined ? null : (
        <ItemLoadStateRows testID={`${prefix}-unavailable`}
            state={{ kind: 'failed', reason: t('workflowSuites.resultsUnavailable'), onRetry: props.onRetry }} />
    );
    if (isGrid) {
        // A test left out at every size has no place among them.
        const leftOut = props.tests.filter((test) => test.rowIndex === null);
        const compared = props.tests.filter((test) => test.rowIndex !== null);
        const { replay } = props;
        const viewSwitch = !replay || compared.length === 0 ? null : (
            <SegmentedTabBar role="radiogroup" compact={!stacked} segmentSizing={stacked ? 'equal' : 'content'} testIDPrefix={`${prefix}-view`}
                accessibilityLabel={t('reviewWalkthrough.detail.tryIt.sizes.view')} activeTabId={replaying === null ? 'grid' : 'replay'}
                onSelectTab={(id) => {
                    if (id !== 'replay') return setReplaying(null);
                    setReplaying({ from: props.selectedInvocationId });
                    props.onReplay?.();
                }}
                tabs={[{ id: 'grid', label: t('reviewWalkthrough.detail.tryIt.sizes.grid') }, { id: 'replay', label: t('reviewWalkthrough.detail.tryIt.sizes.replay') }]} />
        );
        return (
            <View testID={prefix} style={props.style} onLayout={measure}>
                <ListPresentationProvider value="page" pageInsets="contained">
                    <ItemGroup title={t('workflowSuites.tests')} description={summary === '' ? undefined : summary} constrainToContentWidth={false}
                        surface="none" action={stacked ? undefined : viewSwitch ?? undefined}>
                        {unavailable}
                        {stacked && viewSwitch ? <BareSectionContent><View style={styles.viewSwitch}>{viewSwitch}</View></BareSectionContent> : null}
                        {compared.length === 0 ? null : <BareSectionContent>
                            {replaying !== null && replay
                                ? <WorkflowSuiteReplay tests={compared} sizes={sizes} settled={props.settled} {...replay}
                                    openedInvocationId={replaying.from} stacked={stacked} testIDPrefix={prefix} />
                                : <WorkflowSuiteGrid tests={compared} sizes={sizes} settled={props.settled} stacked={stacked}
                                    isSelected={isSelected} onSelect={props.onSelect} testIDPrefix={prefix} />}
                        </BareSectionContent>}
                    </ItemGroup>
                    {leftOut.length === 0 ? null : <ItemGroup header="none" constrainToContentWidth={false}>{fold('not_chosen', leftOut)}</ItemGroup>}
                    {facts}
                </ListPresentationProvider>
            </View>
        );
    }
    return (
        <View testID={prefix} style={props.style}>
            <ListPresentationProvider value="page" pageInsets="contained">
                <ItemGroup
                    title={t('workflowSuites.tests')}
                    description={summary === '' ? undefined : summary}
                    constrainToContentWidth={false}
                    action={chosen.length < STRIP_FROM_TESTS || !props.counts.known ? undefined : (
                        <WorkflowRunStripView testID={`${prefix}-strip`} strip={{
                            cells: chosen.map(stripCell), accessibilityLabel: summary,
                        }} />
                    )}
                >
                    {unavailable}
                    {projectLines(orderWorkflowSuiteTests(props.tests, props.settled), props.settled).map((line) => line.kind === 'test' ? row(line.test) : fold(line.status, line.tests))}
                </ItemGroup>
                {facts}
            </ListPresentationProvider>
        </View>
    );
});

const styles = StyleSheet.create(() => ({
    /** What did not run stays legible and stands back. */
    quiet: { opacity: 0.5 },
    viewSwitch: { marginBottom: 12 },
}));
