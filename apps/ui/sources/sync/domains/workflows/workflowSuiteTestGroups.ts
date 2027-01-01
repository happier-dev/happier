import { browserViewportEmulationForSizeV1 } from '@happier-dev/protocol/browser/input/v1';
import { readWorkflowBrowserSizeV1, WORKFLOW_BROWSER_SIZE_INPUT_V1, type WorkflowBrowserSizeV1 } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import {
    collectWorkflowBlockIds,
    copyWorkflowBlocks,
    createWorkflowBlockId,
    getWorkflowBlockList,
    updateWorkflowBlock,
    type WorkflowBlockListRef,
    type WorkflowBlockRemoval,
    removeWorkflowBlock,
    restoreWorkflowBlock,
    rewriteWorkflowBlockReferences,
    walkWorkflowBlocks,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { projectWorkflowLoopItemDisplayLabelV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { listWorkflowSuiteTestsV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

import type { WorkflowEditorDraft } from './workflowEditorDraft';

type Group = Extract<WorkflowBlock, { kind: 'group' }>;
type Loop = Extract<WorkflowBlock, { kind: 'loop' }>;
type TestLeaf = Extract<WorkflowBlock, { kind: 'workflow' }>;
export type PerTestMoment = 'beforeEach' | 'afterEach';
type Steps = Readonly<Record<PerTestMoment, readonly WorkflowBlock[]>>;
type Row = Readonly<{ index: number; list: WorkflowBlockListRef; leaf: TestLeaf; group?: Group; setup?: Group; steps: Steps }>;

const empty: Steps = { beforeEach: [], afterEach: [] };

function readRows(blocks: readonly WorkflowBlock[], list: WorkflowBlockListRef) {
    const rows: Row[] = [];
    let plain = true;
    for (const [index, block] of blocks.entries()) {
        const tests = listWorkflowSuiteTestsV1({ blocks: [block] });
        if (tests.length === 0) continue;
        if (block.kind === 'workflow') {
            rows.push({ index, list, leaf: block, steps: empty });
        } else if (block.kind === 'group' && block.purpose === undefined && block.onlyWhen === undefined &&
            tests.length === 1) {
            const afterEach = block.always ?? [];
            const [first, second] = block.body;
            if (block.body.length === 2 && first?.kind === 'group' && first.purpose === 'setup' &&
                first.onlyWhen === undefined && !first.always?.length && second?.kind === 'workflow') {
                rows.push({ index, list, leaf: second, group: block, setup: first, steps: { beforeEach: first.body, afterEach } });
            } else if (block.body.length === 1 && first?.kind === 'workflow' && afterEach.length) {
                rows.push({ index, list, leaf: first, group: block, steps: { beforeEach: [], afterEach } });
            } else {
                plain = false;
            }
        } else {
            plain = false;
        }
    }
    return { rows, plain };
}

const root = { kind: 'root' } as const;
const sizeBinding = { kind: 'item', field: 'value', path: ['emulation'] } as const;

function sizeItems(sizes: readonly WorkflowBrowserSizeV1[]) {
    return sizes.map(({ name, width, height }) => ({
        name: name?.trim() || `${width} x ${height}`,
        emulation: browserViewportEmulationForSizeV1({ width, height }),
    }));
}

function readSizeItem(item: unknown): WorkflowBrowserSizeV1 | undefined {
    if (!item || typeof item !== 'object' || Object.keys(item).length !== 2 ||
        !('name' in item) || typeof item.name !== 'string' || !item.name.trim() || !('emulation' in item)) return undefined;
    const size = readWorkflowBrowserSizeV1(item.emulation);
    return size && { ...size, name: item.name };
}

function readSizeLoop(block: WorkflowBlock) {
    if (block.kind !== 'loop' || block.body.length === 0 || block.onlyWhen || block.runWhen || block.repetition.kind !== 'items') return;
    const { items, failurePolicy, maxConcurrent } = block.repetition;
    if (items.kind !== 'literal' || !Array.isArray(items.value) || items.value.length < 1 ||
        failurePolicy !== 'collect_outcomes' || maxConcurrent !== undefined) return;
    const sizes = items.value.map(readSizeItem);
    if (sizes.some(size => !size)) return;
    const list = { kind: 'loopBody', loopId: block.id } as const;
    const { plain, rows } = readRows(block.body, list);
    if (!plain || rows.length !== block.body.length ||
        rows.some(({ leaf }) => !pluginJsonValuesEqual(leaf.input[WORKFLOW_BROWSER_SIZE_INPUT_V1], sizeBinding))) return;
    return { block, sizes: sizes.filter(size => size !== undefined), rows, list };
}

/** The sizes Loop is recognized by its items and the exact bindings on its authored tests. */
export function readSuiteTestRows(draft: Pick<WorkflowEditorDraft, 'blocks'>) {
    const candidates = draft.blocks.flatMap(block => readSizeLoop(block) ?? []);
    const sizes = candidates.length === 1 ? candidates[0] : undefined;
    if (sizes && !draft.blocks.some(block => block !== sizes.block && listWorkflowSuiteTestsV1({ blocks: [block] }).length)) {
        return { rows: sizes.rows, plain: true, list: sizes.list, sizes };
    }
    return { ...readRows(draft.blocks, root), list: root, sizes: undefined };
}

export function readWorkflowSuiteBrowserSizes(draft: WorkflowEditorDraft): readonly WorkflowBrowserSizeV1[] {
    return readSuiteTestRows(draft).sizes?.sizes ?? [];
}

/** Names a suite row from its authored size item, even before invocation details have loaded. */
export function createWorkflowSuiteSizeLabelReader(definition: Pick<WorkflowEditorDraft, 'blocks'>) {
    const loop = readSuiteTestRows(definition).sizes;
    return (row: readonly Readonly<{ blockId: string; index: number }>[] | undefined): string | undefined => {
        if (!loop) return undefined;
        const coordinate = row?.find(entry => entry.blockId === loop.block.id);
        return coordinate ? projectWorkflowLoopItemDisplayLabelV1(loop.sizes[coordinate.index]?.name) : undefined;
    };
}

function withSizeBinding(leaf: TestLeaf, enabled: boolean): TestLeaf {
    const { [WORKFLOW_BROWSER_SIZE_INPUT_V1]: _size, ...input } = leaf.input;
    return { ...leaf, input: enabled ? { ...input, [WORKFLOW_BROWSER_SIZE_INPUT_V1]: { ...sizeBinding, path: [...sizeBinding.path] } } : input };
}

function replaceRowLeaf(row: Row, leaf: TestLeaf): WorkflowBlock {
    return row.group ? { ...row.group, body: row.group.body.map(block => block === row.leaf ? leaf : block) } : leaf;
}

/** Replaces only the contiguous suite rows, keeping the surrounding once-per-Run steps in place. */
export function replaceSuiteBrowserSizes(
    draft: WorkflowEditorDraft, layout: ReturnType<typeof readSuiteTestRows>, items: ReturnType<typeof sizeItems>,
): WorkflowEditorDraft {
    const { rows, sizes } = layout;
    if (items.length < 1) {
        if (!sizes) return draft;
        const body = rows.map(row => replaceRowLeaf(row, withSizeBinding(row.leaf, false)));
        return { ...draft, blocks: draft.blocks.flatMap(block => block === sizes.block ? body : [block]) };
    }
    const itemsBinding = { kind: 'literal', value: items } as const;
    if (sizes) return updateWorkflowBlock(draft, sizes.block.id, block =>
        block.kind === 'loop' && block.repetition.kind === 'items'
            ? { ...block, repetition: { ...block.repetition, items: itemsBinding } }
            : block);
    const loop: Loop = {
        kind: 'loop',
        id: createWorkflowBlockId('browser-sizes', collectWorkflowBlockIds(draft)),
        repetition: { kind: 'items', items: itemsBinding, failurePolicy: 'collect_outcomes', execution: 'parallel' },
        body: rows.map(row => replaceRowLeaf(row, withSizeBinding(row.leaf, true))),
    };
    const first = rows[0]?.index ?? draft.blocks.length;
    return { ...draft, blocks: [...draft.blocks.slice(0, first), loop, ...draft.blocks.slice(first + rows.length)] };
}

export function prepareSuiteBrowserSizeItems(sizes: readonly WorkflowBrowserSizeV1[]) {
    const items = sizeItems(sizes);
    return items.every(readSizeItem) ? items : undefined;
}

export function updateSuiteBrowserSizeExecution(
    draft: WorkflowEditorDraft, layout: ReturnType<typeof readSuiteTestRows>, preparesSharedData: boolean,
): WorkflowEditorDraft {
    const loop = layout.sizes?.block;
    if (!loop || loop.repetition.kind !== 'items') return draft;
    const execution = preparesSharedData || layout.rows.some(({ steps }) => steps.beforeEach.length || steps.afterEach.length)
        ? 'sequential' : 'parallel';
    return loop.repetition.execution === execution ? draft : updateWorkflowBlock(draft, loop.id, block =>
        block.kind === 'loop' && block.repetition.kind === 'items'
            ? { ...block, repetition: { ...block.repetition, execution } }
            : block);
}

function writeRows(
    draft: WorkflowEditorDraft, list: WorkflowBlockListRef, blocks: readonly WorkflowBlock[],
): WorkflowEditorDraft {
    if (list.kind === 'root') return { ...draft, blocks };
    if (list.kind !== 'loopBody') return draft;
    return updateWorkflowBlock(draft, list.loopId, block => block.kind === 'loop' ? { ...block, body: blocks } : block);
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
        const scope = ref.scope.kind === 'item' ? { ...ref.scope, loopBlockId: local(ref.scope.loopBlockId) }
            : ref.scope.kind === 'previous_iteration' ? { ...ref.scope, loopBlockId: local(ref.scope.loopBlockId) } : ref.scope;
        return { ...ref, blockId: local(ref.blockId), scope };
    };
    const reference: Parameters<typeof rewriteWorkflowBlockReferences>[1]['reference'] = ref => {
        if (ref.kind === 'result' || ref.kind === 'loop_trailing_count') {
            return { ...ref, path: ref.path.map(part => typeof part === 'string' ? local(part) : part) };
        }
        return ref;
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
        const block = getWorkflowBlockList(draft, row.list)?.[row.index];
        const steps = update(row.steps, row, ids);
        for (const id of collectWorkflowBlockIds({ ...draft, onRunFailure: [], alwaysAtEnd: [], blocks: [...steps.beforeEach, ...steps.afterEach] })) ids.add(id);
        return [block?.id, buildRow(row, steps, ids)] as const;
    }));
    const list = rows[0]?.list;
    const blocks = list && getWorkflowBlockList(draft, list);
    return blocks && list ? writeRows(draft, list, blocks.map(block => replacements.get(block.id) ?? block)) : draft;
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
    const { rows, plain, list, sizes } = readSuiteTestRows(draft);
    const at = position ?? rows.length;
    const ids = new Set(collectWorkflowBlockIds(draft));
    if (!plain || !Number.isInteger(at) || at < 0 || at > rows.length ||
        listWorkflowSuiteTestsV1({ blocks: [leaf] }).length !== 1) return draft;
    const incoming = collectWorkflowBlockIds({ ...draft, onRunFailure: [], alwaysAtEnd: [], blocks: [leaf] });
    if ([...incoming].some(id => ids.has(id))) return draft;
    for (const id of incoming) ids.add(id);
    const blocks = getWorkflowBlockList(draft, list);
    if (!blocks) return draft;
    const index = rows[at]?.index ?? (rows.length === 0 ? blocks.length : rows[rows.length - 1]!.index + 1);
    const template = sharedSuiteTestSteps(rows);
    if (!template && rows.some(row => row.group)) return draft;
    const block = buildRow({ index, list, leaf: sizes ? withSizeBinding(leaf, true) : leaf, steps: empty }, template ? copySteps(template, ids) : empty, ids);
    return writeRows(draft, list, [...blocks.slice(0, index), block, ...blocks.slice(index)]);
}

/** Move a whole test row to its final index among authored suite tests. */
export function moveSuiteTest(draft: WorkflowEditorDraft, blockId: string, position: number): WorkflowEditorDraft {
    const { rows, plain, list } = readSuiteTestRows(draft);
    const from = rows.findIndex(row => row.leaf.id === blockId);
    if (!plain || from < 0 || from === position || !Number.isInteger(position) || position < 0 || position >= rows.length) return draft;
    const blocks = getWorkflowBlockList(draft, list);
    if (!blocks) return draft;
    const order = rows.map(row => blocks[row.index]!);
    order.splice(position, 0, order.splice(from, 1)[0]!);
    const at = new Map(rows.map((row, index) => [row.index, order[index]!]));
    return writeRows(draft, list, blocks.map((block, index) => at.get(index) ?? block));
}

export type WorkflowSuiteTestRemoval = WorkflowBlockRemoval & Readonly<{
    suiteTestIndex: number;
    wasSized: boolean;
    leaf: TestLeaf;
}>;

export function removeSuiteTestRow(
    draft: WorkflowEditorDraft, blockId: string,
): Readonly<{ draft: WorkflowEditorDraft; removal: WorkflowSuiteTestRemoval | null }> {
    const { rows, plain, sizes } = readSuiteTestRows(draft);
    const suiteTestIndex = rows.findIndex(({ leaf }) => leaf.id === blockId);
    const row = rows[suiteTestIndex];
    if (!plain || !row) return { draft, removal: null };

    const removed = removeWorkflowBlock(draft, row.group?.id ?? blockId);
    if (!removed.removal) return { draft, removal: null };
    const removal = { ...removed.removal, suiteTestIndex, wasSized: sizes !== undefined, leaf: row.leaf };
    if (!sizes || rows.length > 1) return { draft: removed.draft, removal };

    const loop = removeWorkflowBlock(removed.draft, sizes.block.id);
    // Keep the row snapshot. The former Loop position is useful only if no test remains at Undo time.
    return { draft: loop.draft, removal: { ...removal, list: root, index: loop.removal?.index ?? removal.index } };
}

export function restoreSuiteTestRow(draft: WorkflowEditorDraft, removal: WorkflowSuiteTestRemoval): WorkflowEditorDraft {
    const { rows, plain, list, sizes } = readSuiteTestRows(draft);
    const row = readRows([removal.block], root).rows[0];
    if (!plain || !row) return draft;
    const ids = collectWorkflowBlockIds(draft);
    const restoredIds = collectWorkflowBlockIds({ ...draft, blocks: [removal.block], onRunFailure: [], alwaysAtEnd: [] });
    if ([...restoredIds].some(id => ids.has(id))) return draft;

    const last = rows.at(-1);
    const index = rows[removal.suiteTestIndex]?.index ?? (last ? last.index + 1 : removal.index);
    const isSized = sizes !== undefined;
    const block = isSized === removal.wasSized ? removal.block : replaceRowLeaf(row, withSizeBinding(row.leaf, isSized));
    return restoreWorkflowBlock(draft, { list, index, block });
}
