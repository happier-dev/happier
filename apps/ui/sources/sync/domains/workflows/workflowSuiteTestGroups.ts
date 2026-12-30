import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import {
    collectWorkflowBlockIds,
    copyWorkflowBlocks,
    createWorkflowBlockId,
    removeWorkflowBlock,
    rewriteWorkflowBlockReferences,
    walkWorkflowBlocks,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { listWorkflowSuiteTestsV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

import type { WorkflowEditorDraft } from './workflowEditorDraft';

type Group = Extract<WorkflowBlock, { kind: 'group' }>;
type TestLeaf = Extract<WorkflowBlock, { kind: 'workflow' }>;
export type PerTestMoment = 'beforeEach' | 'afterEach';
type Steps = Readonly<Record<PerTestMoment, readonly WorkflowBlock[]>>;
type Row = Readonly<{ index: number; leaf: TestLeaf; group?: Group; setup?: Group; steps: Steps }>;

const empty: Steps = { beforeEach: [], afterEach: [] };

export function readSuiteTestRows(draft: WorkflowEditorDraft) {
    const rows: Row[] = [];
    let plain = true;
    for (const [index, block] of draft.blocks.entries()) {
        const tests = listWorkflowSuiteTestsV1({ blocks: [block] });
        if (tests.length === 0) continue;
        if (block.kind === 'workflow') {
            rows.push({ index, leaf: block, steps: empty });
        } else if (block.kind === 'group' && block.purpose === undefined && block.onlyWhen === undefined &&
            tests.length === 1) {
            const afterEach = block.always ?? [];
            const [first, second] = block.body;
            if (block.body.length === 2 && first?.kind === 'group' && first.purpose === 'setup' &&
                first.onlyWhen === undefined && !first.always?.length && second?.kind === 'workflow') {
                rows.push({ index, leaf: second, group: block, setup: first, steps: { beforeEach: first.body, afterEach } });
            } else if (block.body.length === 1 && first?.kind === 'workflow' && afterEach.length) {
                rows.push({ index, leaf: first, group: block, steps: { beforeEach: [], afterEach } });
            } else {
                plain = false;
            }
        } else {
            plain = false;
        }
    }
    return { rows, plain };
}

/** Compare copies in authored order, accounting for their independent block and branch IDs. */
function withLocalIds(steps: Steps): Steps {
    const ids = new Map<string, string>();
    for (const block of walkWorkflowBlocks([...steps.beforeEach, ...steps.afterEach])) {
        ids.set(block.id, String(ids.size));
        if (block.kind === 'parallel') {
            for (const branch of block.branches) ids.set(branch.id, String(ids.size));
        }
    }
    const local = (id: string) => ids.has(id) ? `local:${ids.get(id)}` : id;
    const producer: Parameters<typeof rewriteWorkflowBlockReferences>[1]['producer'] = ref => {
        const scope = ref.scope.kind === 'item' ? { ...ref.scope, loopBlockId: local(ref.scope.loopBlockId), index: reference(ref.scope.index) }
            : ref.scope.kind === 'previous_iteration' ? { ...ref.scope, loopBlockId: local(ref.scope.loopBlockId) } : ref.scope;
        return { ...ref, blockId: local(ref.blockId), scope };
    };
    const reference: Parameters<typeof rewriteWorkflowBlockReferences>[1]['reference'] = ref => {
        if (ref.kind === 'result' || ref.kind === 'loop_trailing_count') {
            return { ...ref, producer: producer(ref.producer), path: ref.path.map(part => typeof part === 'string' ? local(part) : part) };
        }
        return ref.kind === 'workspace' || ref.kind === 'session' ? { ...ref, producer: producer(ref.producer) } : ref;
    };
    const child = (block: WorkflowBlock): WorkflowBlock => {
        const next = rewriteWorkflowBlockReferences(block, { reference, producer, inputName: name => name, child });
        const id = local(next.id);
        return next.kind === 'parallel' ? { ...next, id, branches: next.branches.map(branch => ({ ...branch, id: local(branch.id) })) }
            : { ...next, id };
    };
    return { beforeEach: steps.beforeEach.map(child), afterEach: steps.afterEach.map(child) };
}

export function sharedSuiteTestSteps(rows: readonly Row[]): Steps | undefined {
    const first = rows[0]?.steps;
    if (!first || rows.length === 1) return first;
    const normalized = withLocalIds(first);
    return rows.slice(1).every(row => pluginJsonValuesEqual(normalized, withLocalIds(row.steps))) ? first : undefined;
}

function takeId(prefix: string, ids: Set<string>) {
    const id = createWorkflowBlockId(prefix, ids);
    ids.add(id);
    return id;
}

function buildRow(row: Row, steps: Steps, ids: Set<string>): WorkflowBlock {
    const { leaf, group, setup } = row;
    if (!steps.beforeEach.length && !steps.afterEach.length) return leaf;
    const id = group?.id ?? takeId('test-group', ids);
    const body: readonly WorkflowBlock[] = steps.beforeEach.length ? [{
        ...setup, kind: 'group', id: setup?.id ?? takeId('test-setup', ids), purpose: 'setup', body: steps.beforeEach,
    }, leaf] : [leaf];
    return { ...group, kind: 'group', id, body, always: steps.afterEach };
}

export function updateSuiteTestRows(
    draft: WorkflowEditorDraft,
    rows: readonly Row[],
    update: (steps: Steps, row: Row, ids: ReadonlySet<string>) => Steps,
): WorkflowEditorDraft {
    const ids = new Set(collectWorkflowBlockIds(draft));
    const replacements = new Map(rows.map(row => {
        const steps = update(row.steps, row, ids);
        for (const id of collectWorkflowBlockIds({ ...draft, onRunFailure: [], alwaysAtEnd: [], blocks: [...steps.beforeEach, ...steps.afterEach] })) ids.add(id);
        return [row.index, buildRow(row, steps, ids)] as const;
    }));
    return { ...draft, blocks: draft.blocks.map((block, index) => replacements.get(index) ?? block) };
}

function copySteps(steps: Steps, ids: ReadonlySet<string>): Steps {
    const copy = copyWorkflowBlocks([...steps.beforeEach, ...steps.afterEach], ids).blocks;
    return { beforeEach: copy.slice(0, steps.beforeEach.length), afterEach: copy.slice(steps.beforeEach.length) };
}

export function insertSuiteTestStep(
    draft: WorkflowEditorDraft, rows: readonly Row[], moment: PerTestMoment, block: WorkflowBlock, index?: number,
): WorkflowEditorDraft {
    return updateSuiteTestRows(draft, rows, (steps, _row, ids) => {
        const at = Math.max(0, Math.min(index ?? steps[moment].length, steps[moment].length));
        const [copy] = copyWorkflowBlocks([block], ids).blocks;
        return { ...steps, [moment]: [...steps[moment].slice(0, at), copy!, ...steps[moment].slice(at)] };
    });
}

/** Position is an index among authored suite tests. Omitting it appends the test. */
export function addSuiteTest(draft: WorkflowEditorDraft, leaf: TestLeaf, position?: number): WorkflowEditorDraft {
    const { rows, plain } = readSuiteTestRows(draft);
    const at = position ?? rows.length;
    const ids = new Set(collectWorkflowBlockIds(draft));
    if (!plain || !Number.isInteger(at) || at < 0 || at > rows.length ||
        listWorkflowSuiteTestsV1({ blocks: [leaf] }).length !== 1) return draft;
    const incoming = collectWorkflowBlockIds({ ...draft, onRunFailure: [], alwaysAtEnd: [], blocks: [leaf] });
    if ([...incoming].some(id => ids.has(id))) return draft;
    for (const id of incoming) ids.add(id);
    const index = rows[at]?.index ?? (rows.length === 0 ? draft.blocks.length : rows[rows.length - 1]!.index + 1);
    const template = sharedSuiteTestSteps(rows);
    if (!template && rows.some(row => row.group)) return draft;
    const block = buildRow({ index, leaf, steps: empty }, template ? copySteps(template, ids) : empty, ids);
    return { ...draft, blocks: [...draft.blocks.slice(0, index), block, ...draft.blocks.slice(index)] };
}

/** Move a whole test row to its final index among authored suite tests. */
export function moveSuiteTest(draft: WorkflowEditorDraft, blockId: string, position: number): WorkflowEditorDraft {
    const { rows, plain } = readSuiteTestRows(draft);
    const from = rows.findIndex(row => row.leaf.id === blockId);
    if (!plain || from < 0 || from === position || !Number.isInteger(position) || position < 0 || position >= rows.length) return draft;
    const order = rows.map(row => draft.blocks[row.index]!);
    order.splice(position, 0, order.splice(from, 1)[0]!);
    const at = new Map(rows.map((row, index) => [row.index, order[index]!]));
    return { ...draft, blocks: draft.blocks.map((block, index) => at.get(index) ?? block) };
}

export function removeSuiteTest(draft: WorkflowEditorDraft, blockId: string): WorkflowEditorDraft {
    const { rows, plain } = readSuiteTestRows(draft);
    const row = rows.find(({ leaf }) => leaf.id === blockId);
    return plain && row ? removeWorkflowBlock(draft, row.group?.id ?? blockId).draft : draft;
}
