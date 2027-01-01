import type { WorkflowSuiteMemberResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { listWorkflowSuiteTestsV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import { workflowChildLists, type WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { readSuiteTestRows, sharedSuiteTestSteps } from '@/sync/domains/workflows/workflowSuiteTestGroups';

import type { WorkflowSuiteTest } from '../run/workflowSuiteResult';

/** One line of Tests: a test, or a step of the suite that is none and stays in its place among them. */
export type SuiteTestLine = Readonly<{
    block: WorkflowBlock;
    /** Its place among the suite's tests; `null` for a step that is none. */
    testIndex: number | null;
    /** How many steps it stands inside ("Repeat for each item" holds the test it repeats). */
    depth: number;
    canMoveUp: boolean;
    canMoveDown: boolean;
}>;

/**
 * The suite's tests in authored order, and every step Starting state doesn't stand for in its place among them, so
 * nothing in the definition is ever out of sight. A step that holds tests opens up into them; the frame that gives one
 * test its own steps before and after is no step to read, so its test stands there alone.
 */
export function projectSuiteTestLines(draft: WorkflowEditorDraft, startingStepIds: ReadonlySet<string>): readonly SuiteTestLine[] {
    const order = new Map(listWorkflowSuiteTestsV1(draft).map((block, index) => [block.id, index]));
    const holdsTest = (block: WorkflowBlock): boolean => order.has(block.id)
        || workflowChildLists(block).some((list) => list.blocks.some(holdsTest));
    const lines: SuiteTestLine[] = [];
    const sizes = readSuiteTestRows(draft).sizes?.block;
    const visit = (blocks: readonly WorkflowBlock[], depth: number) => blocks.forEach((block, index) => {
        if (block === sizes) {
            visit(sizes.body, depth);
            return;
        }
        const position = order.get(block.id) ?? null;
        const holds = position === null && holdsTest(block);
        const told = position === null && startingStepIds.has(block.id);
        if (!told) lines.push({
            block, depth, testIndex: position,
            canMoveUp: position === null ? index > 0 : position > 0,
            canMoveDown: position === null ? index < blocks.length - 1 : position < order.size - 1,
        });
        if (holds) for (const list of workflowChildLists(block)) visit(list.blocks, told ? depth : depth + 1);
    });
    visit(draft.blocks, 0);
    return lines;
}

/** What can be done with the suite's tests here, as their one owner answers it. */
export function readSuiteTestEdits(draft: WorkflowEditorDraft): Readonly<{ adds: boolean; arranges: boolean }> {
    const { rows, plain } = readSuiteTestRows(draft);
    return { adds: plain && (rows.length === 0 || sharedSuiteTestSteps(rows) !== undefined), arranges: plain && rows.length > 0 };
}

export const countSuiteTests = (draft: WorkflowEditorDraft): number => listWorkflowSuiteTestsV1(draft).length;

export const SHOWN_SUITE_TESTS = 6;

/** The first tests, and every step among them that is none. One left-over test is shown rather than counted. */
export function foldSuiteTestLines(lines: readonly SuiteTestLine[]): Readonly<{ first: readonly SuiteTestLine[]; rest: readonly SuiteTestLine[]; tests: number }> {
    const tests = lines.filter((line) => line.testIndex !== null).length;
    if (tests <= SHOWN_SUITE_TESTS + 1) return { first: lines, rest: [], tests };
    let seen = 0;
    const cut = lines.findIndex((line) => line.testIndex !== null && ++seen > SHOWN_SUITE_TESTS);
    return { first: lines.slice(0, cut), rest: lines.slice(cut), tests };
}

/** Whether the test was up in that Run at all, rather than left out of it or never reached. */
const cameUp = ({ outcome }: WorkflowSuiteMemberResultV1) => outcome !== 'skipped' && outcome !== 'not_run';

export type SuiteTestLatest = Readonly<{ runId: string; results: readonly WorkflowSuiteMemberResultV1[] }>;

/**
 * Each test's own latest result, by test: what the newest Run it was up in said about it. A Run that left it out, or
 * stopped before it, says nothing about it. `runIds` go from the newest Run to the oldest.
 */
export function readLatestSuiteTestResults(
    runIds: readonly string[],
    resultsByRun: ReadonlyMap<string, readonly WorkflowSuiteMemberResultV1[]>,
): ReadonlyMap<string, SuiteTestLatest> {
    const latest = new Map<string, SuiteTestLatest>();
    for (const runId of runIds) {
        const results = resultsByRun.get(runId) ?? [];
        for (const blockId of new Set(results.filter(cameUp).map((result) => result.blockId))) {
            if (!latest.has(blockId)) latest.set(blockId, { runId, results: results.filter((result) => result.blockId === blockId) });
        }
    }
    return latest;
}

/** A finished Run's outcomes in the shape the shared counts and words read. */
export function readSuiteRunTests(results: readonly WorkflowSuiteMemberResultV1[]): readonly WorkflowSuiteTest[] {
    return results.map((result, index) => ({
        key: `${result.blockId}|${index}`, blockId: result.blockId, rowIndex: result.row?.at(-1)?.index ?? null,
        status: result.outcome, invocationId: result.invocationId ?? null, stoppedInvocationId: null,
    }));
}
