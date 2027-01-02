import type { WorkflowRunEditorV1, WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { createWorkflowLeafBlock, findWorkflowBlock, findWorkflowBlockListRef, getWorkflowBlockList, insertWorkflowBlock, rewriteWorkflowBlocks, walkWorkflowBlocks, type WorkflowBlockListRef } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { compareWorkflowRunDefinitionRevisionV1, projectWorkflowRunDefinitionRevisionV1, projectWorkflowRunStepSettingsV1, readWorkflowRunStepSettingsV1 } from '@happier-dev/protocol/workflows/workflowRunRevisionV1';
import type { WorkflowMaterializedLeafV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { readWorkflowInvocationDefinitionPinV1, type WorkflowInvocationLifecycleV1, type WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readWorkflowEngineChoiceV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import type { WorkflowRunEditedEngineV1, WorkflowRunStepSettingsV1 } from '@happier-dev/protocol/workflows/workflowRunStepSettingsV1';
import { workflowDefinitionInvocationBlocksV1, type WorkflowBlock, type WorkflowDefinitionV1, type WorkflowStep, type WorkflowValidationIssue } from '@happier-dev/protocol/workflows/workflowV1';

const withoutUndefined = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const NOTHING_LEFT_OUT: ReadonlySet<string> = new Set();
const sameValue = (left: unknown, right: unknown): boolean =>
    pluginJsonValuesEqual(withoutUndefined({ value: left }), withoutUndefined({ value: right }));

/** A Run's steps without the ones in `leftOut`, and without everything inside those. */
export function withoutWorkflowRunSteps(definition: WorkflowDefinitionV1, leftOut: ReadonlySet<string>): WorkflowDefinitionV1 {
    return leftOut.size === 0 ? definition : rewriteWorkflowBlocks(definition, block => block,
        list => list.some(({ id }) => leftOut.has(id)) ? list.filter(({ id }) => !leftOut.has(id)) : list);
}

const blocksByIdOf = (definition: WorkflowDefinitionV1): ReadonlyMap<string, WorkflowBlock> =>
    new Map(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition)).map(block => [block.id, block]));

const blockIdsOf = (definition: WorkflowDefinitionV1): ReadonlySet<string> =>
    new Set(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition)).map(({ id }) => id));

function listsOf(definition: WorkflowDefinitionV1): ReadonlyMap<string, readonly WorkflowBlock[]> {
    const lists = new Map<string, readonly WorkflowBlock[]>();
    rewriteWorkflowBlocks(definition, block => block, (list, key) => { lists.set(key, list); return list; });
    return lists;
}

/**
 * `into` with the steps of `from` that `take` names, each in its list behind the nearest step before it that stands there.
 * One that `into` already has keeps what it says there and only changes its place.
 */
function withStepsFrom(into: WorkflowDefinitionV1, from: WorkflowDefinitionV1, take: (blockId: string) => boolean): WorkflowDefinitionV1 {
    const lists = listsOf(from);
    return rewriteWorkflowBlocks(into, block => block, (list, key) => {
        const source = lists.get(key) ?? [];
        const taken = new Set(source.flatMap(({ id }) => take(id) ? [id] : []));
        if (taken.size === 0) return list;
        const merged = list.filter(({ id }) => !taken.has(id));
        source.forEach((block, index) => {
            if (!taken.has(block.id)) return;
            let before = index - 1;
            while (before >= 0 && !merged.some(({ id }) => id === source[before]!.id)) before -= 1;
            merged.splice(before < 0 ? 0 : merged.findIndex(({ id }) => id === source[before]!.id) + 1, 0, list.find(({ id }) => id === block.id) ?? block);
        });
        return merged;
    });
}

/**
 * Which steps of `edited` stand in another place of their list than in `base`, where steps in `ignored` don't count.
 * Two steps that changed places could both be it: `touched` are the ones the person moved, the last one at the end.
 */
export function readWorkflowRunMovedSteps(
    base: WorkflowDefinitionV1,
    edited: WorkflowDefinitionV1,
    ignored: ReadonlySet<string>,
    touched: readonly string[] = [],
): readonly string[] {
    const now = listsOf(edited);
    return [...listsOf(base)].flatMap(([key, list]) => {
        const after = new Map((now.get(key) ?? []).map(({ id }, index) => [id, index]));
        const before = list.map(({ id }) => id).filter(id => after.has(id) && !ignored.has(id));
        const places = new Map(before.map((id, index) => [id, index]));
        const kept: string[] = [];
        const moved = new Set<string>();
        for (const id of [...before.filter(id => !touched.includes(id)), ...touched.filter(id => places.has(id))]) {
            const stays = kept.every(other => places.get(other)! < places.get(id)! === after.get(other)! < after.get(id)!);
            if (stays) kept.push(id); else moved.add(id);
        }
        return before.filter(id => moved.has(id));
    });
}

/** The steps a Run was started with, in the order they have now, and in their places the ones added to it while it went on. */
function withCurrentWorkflowRunSteps(started: WorkflowDefinitionV1, current: WorkflowDefinitionV1): WorkflowDefinitionV1 {
    const known = blockIdsOf(started);
    const moved = new Set(readWorkflowRunMovedSteps(started, current, NOTHING_LEFT_OUT));
    return moved.size === 0 && [...blockIdsOf(current)].every(id => known.has(id)) ? started
        : withStepsFrom(started, current, id => !known.has(id) || moved.has(id));
}

/** The steps a Run was started with, each with the words and settings that hold in `current`. */
function withCurrentWorkflowRunSettings(started: WorkflowDefinitionV1, current: WorkflowDefinitionV1, authored: WorkflowDefinitionV1): WorkflowDefinitionV1 {
    const currentById = blocksByIdOf(current);
    const authoredById = blocksByIdOf(authored);
    let changed = false;
    const shown = rewriteWorkflowBlocks(started, (block): WorkflowBlock => {
        const now = currentById.get(block.id);
        const before = readWorkflowRunStepSettingsV1(block);
        const settings = now?.kind === block.kind ? readWorkflowRunStepSettingsV1(now, block) : undefined;
        if (before === undefined || settings === undefined) return block;
        const asked = authoredById.get(block.id);
        const first = asked === undefined ? undefined : readWorkflowRunStepSettingsV1(asked);
        // A change is written against the engine as it was authored. Where that is still the same, the step keeps what the start made of it.
        const held = settings.kind === 'step' && before.kind === 'step' && first?.kind === 'step' && sameValue(settings.engine, first.engine)
            ? { ...settings, engine: before.engine } : settings;
        if (sameValue(before, held)) return block;
        changed = true;
        return projectWorkflowRunStepSettingsV1(block, held);
    });
    return changed ? shown : started;
}

/**
 * The steps a Run's page shows, also after it ended: what it was started with, with the words, settings and order that
 * hold now, and the steps added to it since. A step left out of it keeps the words it had.
 */
export function readWorkflowRunShownSteps({ definition, authoredDefinition, editor, revisedDefinition }: Pick<WorkflowRunGetResultV1, 'definition' | 'authoredDefinition' | 'editor' | 'revisedDefinition'>): WorkflowDefinitionV1 {
    const shown = revisedDefinition === undefined ? definition : withCurrentWorkflowRunSettings(definition, revisedDefinition, authoredDefinition);
    return withCurrentWorkflowRunSteps(shown, revisedDefinition ?? (editor?.kind === 'available' ? editor.definition : definition));
}

type WorkflowRunLeaves = readonly WorkflowMaterializedLeafV1[];
const isSameLeaf = (left: WorkflowMaterializedLeafV1, right: WorkflowMaterializedLeafV1): boolean =>
    left.sourceKey === right.sourceKey && left.blockId === right.blockId;

/** Which Agent each step of a Run has now: the one it was started with, the one it was given since, and those of the added steps. */
export function readWorkflowRunShownLeaves(started: WorkflowRunLeaves | undefined, recorded: WorkflowRunLeaves | undefined): WorkflowRunLeaves | undefined {
    if (!recorded?.length) return started;
    return [...(started ?? []).map(leaf => recorded.find(now => isSameLeaf(now, leaf)) ?? leaf),
        ...recorded.filter(now => !started?.some(leaf => isSameLeaf(now, leaf)))];
}

/**
 * The same for one piece that was already worked on: it keeps the Agent it began with. Between two changes of a step
 * nothing recorded says which one that was, so then none is named.
 */
export function readWorkflowRunPieceLeaves({ started, shown, history, progress, lifecycle }: Readonly<{
    started: WorkflowRunLeaves | undefined;
    shown: WorkflowRunLeaves | undefined;
    history: WorkflowRunGetResultV1['definitionRevisionHistory'];
    progress: WorkflowProgressEnvelopeV1 | null | undefined;
    lifecycle: WorkflowInvocationLifecycleV1 | undefined;
}>): WorkflowRunLeaves | undefined {
    if (!progress || lifecycle === undefined || !history?.length || shown === started) return shown;
    const { blockId, scope } = progress.invocationPath;
    const isStep = (leaf: WorkflowMaterializedLeafV1) => leaf.sourceKey === '$root' && leaf.blockId === blockId;
    const first = started?.find(isStep);
    if (first === undefined || scope.some(({ kind }) => kind === 'workflow') || shown?.find(isStep) === first) return shown;
    const begun = readWorkflowInvocationDefinitionPinV1(progress, lifecycle);
    const changes = history.filter(({ blockIds }) => blockIds.includes(blockId)).map(({ revision }) => revision);
    if (begun === undefined || changes.every(revision => revision <= begun)) return shown;
    return changes.some(revision => revision <= begun) ? shown?.filter(leaf => !isStep(leaf)) : shown?.map(leaf => isStep(leaf) ? first : leaf);
}

/**
 * A running Run's steps with only the edits its update takes, and which steps those are. What a step is told goes
 * out as it was written, so the Run's owner decides about a mention or an attachment, not this screen.
 * `onto` puts them on another revision of the same Run: each setting this person changed, and nothing else of the step.
 * The steps in `leftOut` are taken out of what is sent; `edited` still holds them, in their place.
 * A step that stands in neither `base` nor `onto` is this person's own new one (`added`): it goes along whole.
 * The steps in `moved` go to the place they have in `edited`; every other one keeps the place it has in `onto`.
 */
export function projectWorkflowRunStepEdits(
    base: WorkflowDefinitionV1,
    edited: WorkflowDefinitionV1,
    onto: WorkflowDefinitionV1 = base,
    leftOut: ReadonlySet<string> = NOTHING_LEFT_OUT,
    moved: readonly string[] = [],
): Readonly<{ definition: WorkflowDefinitionV1; blockIds: readonly string[]; added: readonly string[]; settings: readonly string[] }> {
    const baseById = blocksByIdOf(base);
    const editedById = blocksByIdOf(edited);
    const blockIds: string[] = [];
    const definition = rewriteWorkflowBlocks(onto, (current): WorkflowBlock => {
        const prior = baseById.get(current.id);
        const next = editedById.get(current.id);
        if (prior === undefined || next === undefined) return current;
        const before = readWorkflowRunStepSettingsV1(prior);
        const after = readWorkflowRunStepSettingsV1(next, prior);
        const settings = readWorkflowRunStepSettingsV1(current);
        if (before === undefined || after === undefined || settings === undefined) return current;
        const changed = Object.fromEntries(Object.entries(after)
            .filter(([field, value]) => !sameValue(value, before[field as keyof typeof before])));
        const projected = projectWorkflowRunStepSettingsV1(current, { ...settings, ...changed } as WorkflowRunStepSettingsV1);
        const told = (block: WorkflowStep) => [block.document, block.input];
        const block = withoutUndefined(projected.kind === 'step' && current.kind === 'step' && prior.kind === 'step' && next.kind === 'step'
            ? { ...projected, ...(sameValue(told(next), told(prior)) ? { document: current.document, input: current.input }
                : { document: next.document, input: next.input }) } : projected);
        if (sameValue(current, block)) return current;
        blockIds.push(current.id);
        return block;
    });
    const inRun = blockIdsOf(onto);
    const added = [...editedById.keys()].filter(blockId => !baseById.has(blockId) && !inRun.has(blockId));
    const placed = new Set([...added, ...moved.filter(blockId => inRun.has(blockId))]);
    return { definition: withoutWorkflowRunSteps(placed.size === 0 ? definition : withStepsFrom(definition, edited, id => placed.has(id)), leftOut),
        blockIds: [...new Set([...blockIds, ...placed])].filter(blockId => !leftOut.has(blockId)).concat([...leftOut]), added, settings: blockIds };
}

/** A Run's steps with the ones it left out back in their place, as the Run was started with them. */
export function restoreWorkflowRunLeftOutSteps(
    definition: WorkflowDefinitionV1,
    authored: WorkflowDefinitionV1,
    leftOut: ReadonlySet<string>,
): WorkflowDefinitionV1 {
    return leftOut.size === 0 ? definition : withStepsFrom(definition, authored, id => leftOut.has(id));
}

/** What a change of a Run's steps starts from. */
export type WorkflowRunStepsBase = Readonly<{
    revision: number;
    definition: WorkflowDefinitionV1;
    leftOut: ReadonlySet<string>;
    /** What counts now, with the left-out steps in their place. Only a person's edits go to the authored definition. */
    displayDefinition: WorkflowDefinitionV1;
}>;

export function readWorkflowRunStepsBase(
    { authoredDefinition }: Pick<WorkflowRunGetResultV1, 'authoredDefinition'>,
    editor: Extract<WorkflowRunEditorV1, { kind: 'available' }>,
): WorkflowRunStepsBase {
    const leftOut: ReadonlySet<string> = new Set(editor.omittedSteps?.map(({ blockId }) => blockId));
    const settings = editor.steps.flatMap(({ blockId, loopLimits }) => loopLimits === undefined
        ? [] : [{ kind: 'loop' as const, blockId, ...loopLimits }]);
    return { revision: editor.revision, definition: editor.definition, leftOut, displayDefinition: projectWorkflowRunDefinitionRevisionV1(
        restoreWorkflowRunLeftOutSteps(editor.definition, authoredDefinition, leftOut), settings) };
}

/** What a person made of a Run's steps: what they saw, what stands there now, and the steps they take out or moved. */
export type WorkflowRunStepChange = Readonly<{ seen: WorkflowDefinitionV1; edited: WorkflowDefinitionV1; leftOut: readonly string[]; moved: readonly string[] }>;

/** That change on what the Run has now: what goes out, and what the page shows of it. Null where the Run has all of it. */
export function putWorkflowRunStepChangeOn(change: WorkflowRunStepChange, now: WorkflowRunStepsBase): Readonly<{
    definition: WorkflowDefinitionV1; shown: WorkflowDefinitionV1; leftOut: readonly string[]; blockIds: readonly string[]; added: readonly string[]; moved: readonly string[]; settings: readonly string[];
}> | null {
    const leftOut = change.leftOut.filter(blockId => !now.leftOut.has(blockId));
    const moved = change.moved.filter(blockId => !now.leftOut.has(blockId));
    const shown = projectWorkflowRunStepEdits(change.seen, change.edited, now.displayDefinition, NOTHING_LEFT_OUT, moved);
    const { definition } = projectWorkflowRunStepEdits(change.seen, change.edited, now.definition, new Set(leftOut), moved);
    const blockIds = [...shown.blockIds, ...leftOut];
    return blockIds.length === 0 || sameValue(definition, now.definition) ? null
        : { definition, shown: shown.definition, leftOut, blockIds, added: shown.added, moved, settings: shown.settings };
}

/** Whether two changes of the same Run ask for the same steps, also when one was read back from this device. */
export function isSameWorkflowRunStepChange(left: WorkflowRunStepChange, right: WorkflowRunStepChange, now: WorkflowRunStepsBase): boolean {
    return sameValue(putWorkflowRunStepChangeOn(left, now)?.definition ?? null, putWorkflowRunStepChangeOn(right, now)?.definition ?? null);
}

/**
 * The lists of a Run that is going on that take a new step at all. The Run's owner decides that; a Wait, the step
 * everybody may add, asks it for each list, so this page holds no copy of the rule.
 */
export function readWorkflowRunListsTakingSteps(definition: WorkflowDefinitionV1, started: WorkflowDefinitionV1): (list: WorkflowBlockListRef) => boolean {
    const probe = createWorkflowLeafBlock({ kind: 'wait' }, blockIdsOf(definition));
    const known = new Map<string, boolean>();
    return list => {
        const key = JSON.stringify(list);
        const answered = known.get(key);
        if (answered !== undefined) return answered;
        const { name: _name, ...probed } = insertWorkflowBlock({ ...definition, name: '' }, { list, block: probe });
        const answer = compareWorkflowRunDefinitionRevisionV1(definition, probed, [], started);
        const takes = answer.kind === 'settings' && answer.structure !== undefined;
        known.set(key, takes);
        return takes;
    };
}

/**
 * Whether the Run takes a step in the place it has in `after` instead of the one in `before`. The Run's owner decides
 * that by the list, so one answer about a list holds for its other steps. A place that changes nothing it has is free.
 */
export function readWorkflowRunMovesTaken(started: WorkflowDefinitionV1): (
    before: () => WorkflowDefinitionV1, after: () => WorkflowDefinitionV1, lists: readonly [WorkflowBlockListRef, WorkflowBlockListRef],
) => boolean {
    const known = new Map<string, boolean>();
    return (before, after, lists) => {
        const key = JSON.stringify(lists);
        const answered = known.get(key);
        if (answered !== undefined) return answered;
        const answer = compareWorkflowRunDefinitionRevisionV1(before(), after(), [], started);
        const takes = answer.kind === 'settings';
        if (!takes || answer.structure !== undefined) known.set(key, takes);
        return takes;
    };
}

/** What a second person's new Agent step takes from a step of this Run: that step's launch choices, and every engine that goes with them. */
export function readWorkflowRunHeldLaunch(definition: WorkflowDefinitionV1): Readonly<{ execution: WorkflowStep['execution']; engines: readonly WorkflowRunStepEngine[] }> | null {
    const split = (step: WorkflowStep) => {
        const { agentTarget: _agent, modelSelection: _model, roleId: _role, ...rest } = step.execution ?? {};
        return { rest: withoutUndefined(rest), engine: readWorkflowRunStepEngine(step.execution) };
    };
    // A step that goes on with an earlier step's conversation or checkout holds nothing another one could start from.
    const donors = walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition)).filter((block): block is WorkflowStep => block.kind === 'step')
        .filter(({ execution }) => execution?.conversation?.kind !== 'from_step' && execution?.workspace?.kind !== 'from_step')
        .filter(({ execution }) => { const engine = readWorkflowEngineChoiceV1(definition.defaults, execution); return engine === undefined || 'roleId' in engine; });
    const first = donors.find(({ execution }) => execution === undefined) ?? donors[0];
    if (first === undefined) return null;
    const { rest } = split(first);
    const engines: WorkflowRunStepEngine[] = [];
    for (const donor of donors) {
        const held = split(donor);
        if (sameValue(held.rest, rest) && !engines.some(engine => sameValue(engine, held.engine))) engines.push(held.engine);
    }
    return { execution: first.execution, engines };
}

/** The lists a Workflow may hold empty; every other one keeps at least one step. */
const LISTS_THAT_MAY_EMPTY: ReadonlySet<WorkflowBlockListRef['kind']> = new Set(['onRunFailure', 'alwaysAtEnd', 'ifOtherwise', 'groupAlways', 'stepFailure']);

/**
 * Whether a Run that is going on could do without this step at all. A step a later one still reads from can be asked
 * for: the Run's owner answers with that later step, which this person may change or leave out too.
 */
export function canLeaveOutWorkflowRunStep(definition: WorkflowDefinitionV1, blockId: string, leftOut: ReadonlySet<string>): boolean {
    const block = findWorkflowBlock(definition, blockId);
    const list = findWorkflowBlockListRef(definition, blockId);
    if (block === null || list === null || block.kind === 'group' || block.kind === 'parallel' || block.kind === 'loop' || block.kind === 'if') return false;
    // What the Run itself returns or remembers can't be pointed at another step while it goes on.
    if ([definition.finalOutput, definition.observationFingerprint].some(reference => readProducerBlockId(reference) === blockId)) return false;
    return LISTS_THAT_MAY_EMPTY.has(list.kind)
        || getWorkflowBlockList(definition, list)?.some(({ id }) => id !== blockId && !leftOut.has(id)) === true;
}

/** Which steps of `sent` read from a step that is no longer in it, or that comes only `later`: each with that step. */
export function readWorkflowRunMissedResults(
    sent: WorkflowDefinitionV1,
    issues: readonly Pick<WorkflowValidationIssue, 'code' | 'path' | 'blockId'>[],
): ReadonlyMap<string, Readonly<{ blockId: string; later: boolean }>> {
    const order = walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(sent)).map(({ id }) => id);
    return new Map(issues.flatMap(({ code, path, blockId }) => {
        if (code !== 'missing_reference' && code !== 'invalid_reference_scope') return [];
        let value: unknown = sent;
        let reader = blockId;
        for (const segment of path.split('/').slice(1)) {
            value = Object(value)[segment.replace(/~1/gu, '/').replace(/~0/gu, '~')];
            const { id, kind } = Object(value) as Partial<WorkflowBlock>;
            if (blockId === undefined && id !== undefined && kind !== undefined) reader = id;
            const missed = readProducerBlockId(value);
            if (reader === undefined || missed === undefined) continue;
            const place = order.indexOf(missed);
            if (place === -1 || place > order.indexOf(reader)) return [[reader, { blockId: missed, later: place !== -1 }] as const];
        }
        return [];
    }));
}

function readProducerBlockId(reference: unknown): string | undefined {
    const blockId: unknown = Object(Object(reference).producer).blockId;
    return typeof blockId === 'string' ? blockId : undefined;
}

export type WorkflowRunStepEngine = WorkflowRunEditedEngineV1;

/** The Agent, model and Role a running Run's update carries for one step. */
export function readWorkflowRunStepEngine(execution: WorkflowStep['execution']): WorkflowRunStepEngine {
    const { agentTarget, modelSelection, roleId } = execution ?? {};
    return withoutUndefined({ agentTarget, modelSelection, roleId });
}
