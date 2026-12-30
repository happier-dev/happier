import type { WorkflowSuiteMemberResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { listWorkflowSuiteTestsV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import { workflowChildLists, type WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { addSuiteTest, readSuiteStartingState, removeSuiteTest } from '@/sync/domains/workflows/workflowSuiteStartingState';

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
    const visit = (blocks: readonly WorkflowBlock[], depth: number) => blocks.forEach((block, index) => {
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

/** A step around the tests, and when it runs: before or after all of them, once the Run failed, at the end, or with one test. */
export type SuiteStartingStep = Readonly<{ block: WorkflowBlock; when: 'before' | 'after' | 'failed' | 'end' | WorkflowBlock }>;

/** Every step Starting state stands for, in the order the suite runs them; a frame around steps is only told by its steps. */
export function listSuiteStartingSteps(draft: WorkflowEditorDraft): readonly SuiteStartingStep[] {
    const { stepIds } = readSuiteStartingState(draft);
    const tests = new Set(listWorkflowSuiteTestsV1(draft).map((block) => block.id));
    const steps: SuiteStartingStep[] = [];
    const testIn = (block: WorkflowBlock): WorkflowBlock | undefined => tests.has(block.id) ? block
        : workflowChildLists(block).flatMap((list) => list.blocks).map(testIn).find((found) => found !== undefined);
    const visit = (block: WorkflowBlock, when: SuiteStartingStep['when']) => {
        if (tests.has(block.id)) return;
        const held = testIn(block);
        const frame = held !== undefined || block.kind === 'group' && block.purpose === 'setup' && block.body.length > 0;
        if (!frame && stepIds.has(block.id)) steps.push({ block, when });
        if (frame) for (const list of workflowChildLists(block)) for (const child of list.blocks) visit(child, held ?? when);
    };
    const firstTest = draft.blocks.findIndex((block) => testIn(block) !== undefined);
    draft.blocks.forEach((block, index) => visit(block, firstTest < 0 || index < firstTest ? 'before' : 'after'));
    for (const block of draft.onRunFailure ?? []) steps.push({ block, when: 'failed' });
    for (const block of draft.alwaysAtEnd ?? []) steps.push({ block, when: 'end' });
    return steps;
}

const PROBE = { kind: 'workflow', id: 'suite-page-probe', workflowRef: 'suite-page-probe', input: {} } as const;

/** What can be done with the suite's tests here, as their one owner answers it. */
export function readSuiteTestEdits(draft: WorkflowEditorDraft): Readonly<{ adds: boolean; arranges: boolean }> {
    const first = listWorkflowSuiteTestsV1(draft)[0];
    return { adds: addSuiteTest(draft, PROBE) !== draft, arranges: first !== undefined && removeSuiteTest(draft, first.id) !== draft };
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
