import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { findWorkflowBlock, findWorkflowBlockListRef, getWorkflowBlockList, rewriteWorkflowBlocks, walkWorkflowBlocks, type WorkflowBlockListRef } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { projectWorkflowRunStepSettingsV1, readWorkflowRunStepSettingsV1 } from '@happier-dev/protocol/workflows/workflowRunRevisionV1';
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

/**
 * A running Run's steps with only the edits its update takes, and which steps those are. What a step is told goes
 * out as it was written, so the Run's owner decides about a mention or an attachment, not this screen.
 * `onto` puts them on another revision of the same Run: each setting this person changed, and nothing else of the step.
 * The steps in `leftOut` are taken out of what is sent; `edited` still holds them, in their place.
 */
export function projectWorkflowRunStepEdits(
    base: WorkflowDefinitionV1,
    edited: WorkflowDefinitionV1,
    onto: WorkflowDefinitionV1 = base,
    leftOut: ReadonlySet<string> = NOTHING_LEFT_OUT,
): Readonly<{ definition: WorkflowDefinitionV1; blockIds: readonly string[] }> {
    const blocksById = (definition: WorkflowDefinitionV1) =>
        new Map(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition)).map(block => [block.id, block]));
    const baseById = blocksById(base);
    const editedById = blocksById(edited);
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
    return { definition: withoutWorkflowRunSteps(definition, leftOut),
        blockIds: [...blockIds.filter(blockId => !leftOut.has(blockId)), ...leftOut] };
}

/** A Run's steps with the ones it left out back in their place, as the Run was started with them. */
export function restoreWorkflowRunLeftOutSteps(
    definition: WorkflowDefinitionV1,
    authored: WorkflowDefinitionV1,
    leftOut: ReadonlySet<string>,
): WorkflowDefinitionV1 {
    if (leftOut.size === 0) return definition;
    const authoredLists = new Map<string, readonly WorkflowBlock[]>();
    rewriteWorkflowBlocks(authored, block => block, (list, key) => { authoredLists.set(key, list); return list; });
    return rewriteWorkflowBlocks(definition, block => block, (list, key) => {
        const before = authoredLists.get(key) ?? [];
        if (!before.some(block => leftOut.has(block.id))) return list;
        const restored = [...list];
        before.forEach((block, index) => {
            if (!leftOut.has(block.id)) return;
            restored.splice(restored.findIndex(({ id }) => id === before[index - 1]?.id) + 1, 0, block);
        });
        return restored;
    });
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

/** Which steps of `sent` still read from a step that is no longer in it: each with the step it misses. */
export function readWorkflowRunMissedResults(
    sent: WorkflowDefinitionV1,
    issues: readonly Pick<WorkflowValidationIssue, 'code' | 'path' | 'blockId'>[],
): ReadonlyMap<string, string> {
    return new Map(issues.flatMap(({ code, path, blockId }) => {
        if (code !== 'missing_reference') return [];
        let value: unknown = sent;
        let reader = blockId;
        for (const segment of path.split('/').slice(1)) {
            value = Object(value)[segment.replace(/~1/gu, '/').replace(/~0/gu, '~')];
            const { id, kind } = Object(value) as Partial<WorkflowBlock>;
            if (blockId === undefined && id !== undefined && kind !== undefined) reader = id;
            const missed = readProducerBlockId(value);
            if (reader !== undefined && missed !== undefined && findWorkflowBlock(sent, missed) === null) return [[reader, missed] as const];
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
