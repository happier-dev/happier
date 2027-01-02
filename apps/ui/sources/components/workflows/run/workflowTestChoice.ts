import type { WorkflowSuiteMemberResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { listWorkflowSuiteTestsV1, workflowSuiteTestRowsMatchV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import type { WorkflowSelectedTestV1, WorkflowTestSelectionRequestV1 } from '@happier-dev/protocol/workflows/workflowTestSelectionV1';
import { workflowChildLists, workflowDefinitionInvocationBlocksV1, type WorkflowBlock, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { createWorkflowSuiteSizeLabelReader } from '@/sync/domains/workflows/workflowSuiteTestGroups';
import { workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';

/** The suite's newest verdicts, with the historical definitions needed to check failed row identities. */
export type WorkflowSuiteLastRun = Readonly<{
    results: readonly WorkflowSuiteMemberResultV1[];
    failedRowDefinitions: ReadonlyMap<WorkflowSuiteMemberResultV1, WorkflowDefinitionV1>;
}>;

/** One thing the person can tick: a test, or one of the rows its last Run had. */
export type WorkflowTestOption = Readonly<{
    id: string;
    test: WorkflowSelectedTestV1;
    /** Zero-based data row; absent for the whole test. */
    rowIndex?: number;
    rowLabel?: string;
}>;

/** What a start asks for. Absent is every test, so a start nobody narrowed says nothing about tests. */
export type WorkflowTestChoice = WorkflowTestSelectionRequestV1 | undefined;

type Scope = WorkflowInvocationPathV1['scope'];

export function workflowTestOptionId(test: WorkflowSelectedTestV1): string {
    return JSON.stringify([test.blockId, ...(test.scope ?? []).map(marker => marker.kind === 'iteration' ? [marker.blockId, marker.index]
        : marker.kind === 'branch' ? [marker.blockId, marker.branchId] : [marker.blockId])]);
}

/** "Checkout", and "Checkout (2)" for the second of two tests with one name; in authored order. */
export function nameWorkflowTests(definition: Pick<WorkflowDefinitionV1, 'blocks'>, calledNames: Readonly<Record<string, string>>): ReadonlyMap<string, string> {
    const seen = new Map<string, number>();
    return new Map(listWorkflowSuiteTestsV1(definition).map((block) => {
        const name = workflowBlockReferenceLabel(block, calledNames[block.id]);
        const count = (seen.get(name) ?? 0) + 1;
        seen.set(name, count);
        return [block.id, count === 1 ? name : `${name} (${count})`];
    }));
}

/** Where the test with this data row stands in the suite: the loops give the row, the parallel steps their branch. */
function rowScope(blocks: readonly WorkflowBlock[], blockId: string, row: ReadonlyMap<string, number>): Scope | null {
    for (const block of blocks) {
        if (block.id === blockId) return [];
        for (const list of workflowChildLists(block)) {
            const inner = rowScope(list.blocks, blockId, row);
            if (inner === null) continue;
            if (block.kind === 'loop') {
                const index = row.get(block.id);
                return index === undefined ? null : [{ kind: 'iteration', blockId: block.id, index }, ...inner];
            }
            const branch = block.kind === 'parallel' ? block.branches[Number(list.path[1])] : undefined;
            return branch === undefined ? inner : [{ kind: 'branch', blockId: block.id, branchId: branch.id }, ...inner];
        }
    }
    return null;
}

/** Whether the steps repeat this test: then its last Run had a row for each size or value, and every one can run alone. */
function repeatsTest(blocks: readonly WorkflowBlock[], blockId: string): boolean {
    return blocks.some(block => workflowChildLists(block).some(list => {
        if (!listWorkflowSuiteTestsV1({ blocks: list.blocks }).some(test => test.id === blockId)) return false;
        const items = block.kind === 'loop' && block.repetition.kind === 'items' ? block.repetition.items : undefined;
        const once = block.kind !== 'loop' || (items?.kind === 'literal' && Array.isArray(items.value) && items.value.length < 2);
        return !once || repeatsTest(list.blocks, blockId);
    }));
}

/**
 * Whether a start of this suite has tests to choose from: several, or one that repeats. The suite itself says so, so the
 * choice stands in its place from the start and the rows of the last Run join its list once they are read.
 */
export function offersWorkflowTestChoice(definition: WorkflowDefinitionV1, readsLastRun: boolean): boolean {
    const tests = listWorkflowSuiteTestsV1(definition);
    return tests.length > 1 || (readsLastRun && tests.length === 1 && repeatsTest(definition.blocks, tests[0]!.id));
}

/** Every test in authored order, each followed by the data rows its last Run had. */
export function listWorkflowTestOptions(definition: WorkflowDefinitionV1, lastRun: WorkflowSuiteLastRun | null): readonly WorkflowTestOption[] {
    const blocks = workflowDefinitionInvocationBlocksV1(definition);
    const sizeLabelOf = lastRun?.results.length ? createWorkflowSuiteSizeLabelReader(definition) : undefined;
    return listWorkflowSuiteTestsV1(definition).flatMap((block): WorkflowTestOption[] => {
        const rows = (lastRun?.results ?? []).flatMap((result): WorkflowTestOption[] => {
            if (result.blockId !== block.id || result.workflowRef !== block.workflowRef || !result.row?.length) return [];
            const scope = rowScope(blocks, block.id, new Map(result.row.map(row => [row.blockId, row.index])));
            if (scope === null) return [];
            const test = { blockId: block.id, scope };
            const rowLabel = sizeLabelOf?.(result.row);
            return [{ id: workflowTestOptionId(test), test, rowIndex: result.row.at(-1)!.index,
                ...(rowLabel === undefined ? {} : { rowLabel }) }];
        });
        return [{ id: workflowTestOptionId({ blockId: block.id }), test: { blockId: block.id } }, ...rows];
    });
}

export function readFailedWorkflowTests(definition: WorkflowDefinitionV1, lastRun: WorkflowSuiteLastRun | null): WorkflowSelectedTestV1[] {
    const blocks = workflowDefinitionInvocationBlocksV1(definition);
    return listWorkflowSuiteTestsV1(definition).flatMap(block => (lastRun?.results ?? []).flatMap(member => {
        if (member.blockId !== block.id || member.workflowRef !== block.workflowRef
            || (member.outcome !== 'failed' && member.outcome !== 'not_set_up')) return [];
        if (!member.row?.length) return rowScope(blocks, block.id, new Map()) === null ? [] : [{ blockId: block.id }];
        const scope = rowScope(blocks, block.id, new Map(member.row.map(row => [row.blockId, row.index])));
        if (scope === null || scope.filter(marker => marker.kind === 'iteration').length !== member.row.length) return [];
        const previous = lastRun?.failedRowDefinitions.get(member);
        if (previous === undefined) return [];
        const test = { blockId: block.id, scope };
        return workflowSuiteTestRowsMatchV1(previous, definition, [test]) ? [test] : [];
    }));
}

/** A press on a test: from "all" or "failed" it starts a choice of its own; a test and its single rows replace each other. */
export function toggleWorkflowTest(choice: WorkflowTestChoice, test: WorkflowSelectedTestV1): WorkflowTestChoice {
    const chosen = choice?.kind === 'exact' ? choice.tests : [];
    const id = workflowTestOptionId(test);
    const others = chosen.filter(candidate => workflowTestOptionId(candidate) !== id);
    if (others.length < chosen.length) return { kind: 'exact', tests: others };
    return { kind: 'exact', tests: [...others.filter(candidate => candidate.blockId !== test.blockId
        || (candidate.scope !== undefined && test.scope !== undefined)), test] };
}
