import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RESULT_MATRIX_GLYPH, ResultMatrix, ResultMatrixCell, ResultMatrixDash, ResultMatrixNone, type ResultMatrixColumn } from '@/components/ui/lists/ResultMatrix';
import { Text } from '@/components/ui/text/Text';
import { WorkflowRunStateMark } from '@/components/workflows/presentation/WorkflowLifecycleStatus';

import type { WorkflowSuiteTestRow } from './WorkflowSuiteResults';
import { describeWorkflowSuiteResult, isBrokenWorkflowSuiteTest, orderWorkflowSuiteTests, type WorkflowSuiteSize, type WorkflowSuiteTestStatus } from './workflowSuiteResult';

/** Neither a plain pass nor something wrong: it says its word without the red. */
const SAYS: ReadonlySet<WorkflowSuiteTestStatus> = new Set(['flaky', 'stopped', 'uncertain']);
/** Nothing happened here, so there is nothing to draw but a dash. */
const NOTHING: ReadonlySet<WorkflowSuiteTestStatus> = new Set(['not_run', 'skipped', 'not_chosen']);

type GridRow = Readonly<{ key: string; title: string; bySize: ReadonlyMap<string, WorkflowSuiteTestRow> }>;

/** One line for each test, in the order its worst size puts it. */
function projectRows(tests: readonly WorkflowSuiteTestRow[], settled: boolean): readonly GridRow[] {
    const rows = new Map<string, Readonly<{ key: string; title: string; bySize: Map<string, WorkflowSuiteTestRow> }>>();
    for (const test of orderWorkflowSuiteTests(tests, settled)) {
        const row = rows.get(test.blockId) ?? { key: test.blockId, title: test.name, bySize: new Map<string, WorkflowSuiteTestRow>() };
        row.bySize.set(String(test.rowIndex), test);
        rows.set(test.blockId, row);
    }
    return [...rows.values()];
}

/** Every test of a suite down, the browser sizes it ran at across. A press opens that test at that size. */
export const WorkflowSuiteGrid = React.memo(function WorkflowSuiteGrid(props: Readonly<{
    tests: readonly WorkflowSuiteTestRow[];
    sizes: readonly WorkflowSuiteSize[];
    settled: boolean;
    stacked: boolean;
    isSelected: (test: WorkflowSuiteTestRow) => boolean;
    onSelect: (invocationId: string, event?: unknown) => void;
    testIDPrefix: string;
}>): React.ReactElement {
    const { settled, sizes, stacked, tests } = props;
    const columns = React.useMemo(() => sizes.map((size): ResultMatrixColumn => ({ key: String(size.index), icon: size.icon, name: size.name, detail: size.width })), [sizes]);
    const rows = React.useMemo(() => projectRows(tests, settled), [settled, tests]);
    return <ResultMatrix testID={`${props.testIDPrefix}-grid`} columns={columns} rows={rows} stacked={stacked} renderCell={(row, column) => {
        const test = row.bySize.get(column.key);
        const status = test === undefined || test.status === null ? null : describeWorkflowSuiteResult(test.status);
        const label = [status?.label, row.title, column.name, test?.elapsed, test?.cause].filter(Boolean).join(', ');
        if (test === undefined || test.status === null || status === null || NOTHING.has(test.status)) {
            const invocationId = test?.invocationId ?? null;
            // A result nobody has read yet is not a test that never ran.
            const unread = test !== undefined && test.status === null;
            if (invocationId === null) return unread ? <View accessible accessibilityRole="text" accessibilityLabel={label} style={styles.unread} />
                : <ResultMatrixNone accessibilityLabel={label} />;
            return <ResultMatrixCell testID={`${props.testIDPrefix}-test-${test!.key}`} bad={false} stacked={stacked} markOnly selected={props.isSelected(test!)}
                accessibilityLabel={label} onPress={(event) => props.onSelect(invocationId, event)}>{unread ? <View style={styles.unread} /> : <ResultMatrixDash />}</ResultMatrixCell>;
        }
        const invocationId = test.stoppedInvocationId ?? test.invocationId;
        const bad = isBrokenWorkflowSuiteTest(test.status);
        const mark = <View style={status.quiet ? styles.quiet : null}>
            <WorkflowRunStateMark presentation={status} size={RESULT_MATRIX_GLYPH} />
        </View>;
        if (invocationId === null) return <View accessible accessibilityRole="text" accessibilityLabel={label}>{mark}</View>;
        const says = !stacked && (bad || SAYS.has(test.status));
        return <ResultMatrixCell testID={`${props.testIDPrefix}-test-${test.key}`} bad={bad} stacked={stacked} markOnly={!says} selected={props.isSelected(test)}
            accessibilityLabel={label} onPress={(event) => props.onSelect(invocationId, event)}>
            {mark}
            {says ? <Text variant={bad ? 'body' : 'meta'} emphasis={bad ? 'medium' : undefined} numberOfLines={bad ? 2 : 3} style={bad ? styles.bad : styles.secondary}>{status.label}</Text> : null}
        </ResultMatrixCell>;
    }} />;
});

const styles = StyleSheet.create((theme) => ({
    /** What has not begun stays legible and stands back. */
    quiet: { opacity: 0.5 },
    unread: { width: RESULT_MATRIX_GLYPH, height: RESULT_MATRIX_GLYPH },
    bad: { color: theme.colors.state.danger.textForeground, flexShrink: 1, maxWidth: '100%', textAlign: 'center' },
    secondary: { color: theme.colors.text.secondary, flexShrink: 1 },
}));
