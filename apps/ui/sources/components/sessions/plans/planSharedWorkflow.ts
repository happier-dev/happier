import { PLAN_SHARED_WORKFLOW_PIECES_INPUT_V1 as piecesInput } from '@happier-dev/protocol/messages/structured/planOutputV1';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { isJsonObject, type JsonObject, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
    collectWorkflowBlockIds, createWorkflowBlock, insertWorkflowBlock, moveWorkflowBlock, moveWorkflowBlockToSlot, removeWorkflowBlock, setWorkflowBlockName, setWorkflowBlockOnlyWhen,
    updateWorkflowBlock, type WorkflowBlockListRef,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowCondition } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { readWorkflowEngineChoiceV1, resolveWorkflowStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import {
    WorkflowStepSelectionV1Schema, type WorkflowBlock, type WorkflowDefinitionV1, type WorkflowStepSelectionV1,
} from '@happier-dev/protocol/workflows/workflowV1';

import type { IconName } from '@/components/ui/icons/Icon';
import { workflowBlockGlyph } from '@/components/workflows/presentation/workflowBlockKindGlyph';
import { workflowBlockCardName } from '@/sync/domains/workflows/workflowBlockLabel';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

/** Who does a step: an Agent with its model and effort, a role, or a choice the Workflow makes. */
export type PlanSharedStepAssignment = Pick<WorkflowStepSelectionV1,
    'agentTarget' | 'modelSelection' | 'sessionConfigOptionOverrides' | 'teamCredentialBindings' | 'roleId' | 'participant' | 'engine'>;
type Piece = Readonly<{ id: string; title: string }>;
type When = Readonly<{ kind: 'always' | 'editor' }> | Readonly<{ kind: 'pieces'; pieces: readonly Piece[] }>;
export type PlanSharedStep = Readonly<{
    id: string;
    name: string;
    /** The kind of step, where no Agent's own mark stands for it. */
    glyph: IconName;
    who: PlanSharedStepAssignment | null;
    when: When;
    required?: Readonly<{ reason: string }>;
}>;
export type PlanSharedOnceStep = Readonly<Omit<PlanSharedStep, 'when' | 'required' | 'who'> & {
    when: Readonly<{ kind: 'once' | 'editor' }>;
    who: PlanSharedStepAssignment | 'person' | null;
}>;

export type PlanSharedWorkflowEdit =
    | Readonly<{ kind: 'add'; afterBlockId?: string } & ({ block: WorkflowBlock } | { text: string })>
    | Readonly<{ kind: 'omit'; blockId: string }>
    | Readonly<{ kind: 'rename'; blockId: string; name: string }>
    | Readonly<{ kind: 'move'; blockId: string; direction: 'up' | 'down' }>
    /** To a place counted before the step leaves its own, as a drop says it. */
    | Readonly<{ kind: 'place'; blockId: string; index: number }>
    | Readonly<{ kind: 'who'; blockId: string; assignment: PlanSharedStepAssignment }>
    | Readonly<{ kind: 'when'; blockId: string; pieceIds?: readonly string[] }>;

export type PlanSharedWorkflowModel = ReturnType<typeof projectPlanSharedWorkflow> & Readonly<{
    /** Where its Agents and roles are read. */
    home?: Readonly<{ scope: ServerAccountScope; sessionId: string }>;
    onEdit?: (command: PlanSharedWorkflowEdit) => void;
    onOpenAsWorkflow?: () => void;
    onUseAgain?: () => void;
    onOpenRun?: () => void;
}>;

function isPiece(value: JsonObject): value is JsonObject & Piece {
    return typeof value.id === 'string' && typeof value.title === 'string';
}

function readPieceInput(definition: WorkflowDefinitionV1): readonly JsonValue[] {
    const value = definition.inputs.find(input => input.name === piecesInput && input.valueType === 'json')?.default;
    return Array.isArray(value) ? value : [];
}

function readPieces(definition: WorkflowDefinitionV1) {
    return readPieceInput(definition).filter(isJsonObject).filter(isPiece);
}

function readList(definition: WorkflowDefinitionV1) {
    const index = definition.blocks.findIndex(block => block.kind === 'loop' && block.repetition.kind === 'items'
        && block.repetition.items.kind === 'input' && block.repetition.items.name === piecesInput);
    const loop = definition.blocks[index];
    if (loop?.kind === 'loop') return {
        list: { kind: 'loopBody', loopId: loop.id } satisfies WorkflowBlockListRef,
        blocks: loop.body, before: definition.blocks.slice(0, index), after: definition.blocks.slice(index + 1),
    };
    return { list: { kind: 'root' } satisfies WorkflowBlockListRef, blocks: definition.blocks, before: [], after: [] };
}

function readPieceId(condition: WorkflowCondition) {
    if (condition.kind !== 'compare' || condition.operator !== 'eq') return undefined;
    const { left, right } = condition;
    if (left.kind === 'item' && left.field === 'value' && left.path?.length === 1 && left.path[0] === 'id'
        && right.kind === 'literal' && typeof right.value === 'string') return right.value;
}

function readWhen(block: WorkflowBlock, pieces: readonly Piece[]): When {
    if (block.kind === 'if' || block.runWhen !== undefined) return { kind: 'editor' };
    const guard = block.onlyWhen;
    if (guard === undefined) return { kind: 'always' };
    const conditions = guard.kind === 'any' ? guard.conditions : [guard];
    const guarded = conditions.map(condition => pieces.find(piece => piece.id === readPieceId(condition)));
    return guarded.every(piece => piece !== undefined)
        ? { kind: 'pieces', pieces: guarded }
        : { kind: 'editor' };
}

function readAssignment(defaults: WorkflowDefinitionV1['defaults'], step: WorkflowStepSelectionV1 | undefined): PlanSharedStepAssignment {
    const participant = step?.participant ?? defaults.participant;
    if (participant !== undefined) return { participant };
    const choice = readWorkflowEngineChoiceV1(defaults, step);
    if (choice !== undefined) return 'roleId' in choice ? { roleId: choice.roleId } : { engine: choice };
    const { agentTarget, modelSelection, sessionConfigOptionOverrides, teamCredentialBindings } = resolveWorkflowStepSelectionV1({ defaults, step, purpose: 'authoring' }).selection;
    return { agentTarget, modelSelection, sessionConfigOptionOverrides, teamCredentialBindings };
}

/** With the plan as it was offered, the steps the person left out of it can come back. */
export function projectPlanSharedWorkflow(definition: WorkflowDefinitionV1, offered: WorkflowDefinitionV1 = definition) {
    const { list, blocks, before, after } = readList(definition);
    const pieces = list.kind === 'loopBody' ? readPieces(definition).map(({ id, title }) => ({ id, title })) : [];
    const describe = ({ defaults }: WorkflowDefinitionV1, block: WorkflowBlock): Omit<PlanSharedStep, 'when'> => ({
        id: block.id,
        name: workflowBlockCardName(block),
        glyph: workflowBlockGlyph(block),
        who: block.kind === 'step' ? readAssignment(defaults, block.execution) : null,
    });
    const rows = blocks.map((block): PlanSharedStep => ({ ...describe(definition, block), when: readWhen(block, pieces) }));
    const present = new Set(rows.map(({ id }) => id));
    const leftOut = offered === definition ? [] : readList(offered).blocks.filter(({ id }) => !present.has(id))
        .map(block => ({ ...describe(offered, block), block }));
    const describeOnce = (block: WorkflowBlock): PlanSharedOnceStep => {
        const step = describe(definition, block);
        const when = block.kind === 'loop' || readWhen(block, []).kind !== 'always' ? 'editor' : 'once';
        return { ...step, who: block.kind === 'wait' && !block.dateOnly ? 'person' : step.who, when: { kind: when } };
    };
    return { rows, pieces, leftOut, before: before.map(describeOnce), after: after.map(describeOnce) };
}

/** A step a person wrote in a few words: the words are its name and what its Agent is told, with the piece beside them. */
function writeStep(draft: Parameters<typeof collectWorkflowBlockIds>[0], list: WorkflowBlockListRef, text: string): WorkflowBlock {
    const step = createWorkflowBlock('step', collectWorkflowBlockIds(draft));
    return step.kind !== 'step' ? step : {
        ...step, name: text, document: { ...step.document, text },
        ...(list.kind === 'loopBody' ? { input: [{ kind: 'item', field: 'value' }] } : {}),
    };
}

export function editPlanSharedWorkflow(definition: WorkflowDefinitionV1, command: PlanSharedWorkflowEdit): WorkflowDefinitionV1 {
    const { list, blocks } = readList(definition);
    const draft = { ...definition, name: '' };
    const edit = () => {
        if (command.kind === 'add') return insertWorkflowBlock(draft, {
            list, block: 'text' in command ? writeStep(draft, list, command.text) : command.block, afterBlockId: command.afterBlockId,
        });
        const block = blocks.find(candidate => candidate.id === command.blockId);
        if (!block) return draft;
        switch (command.kind) {
            case 'omit': return removeWorkflowBlock(draft, block.id).draft;
            case 'rename': return setWorkflowBlockName(draft, block.id, command.name);
            case 'move': return moveWorkflowBlock(draft, block.id, command.direction);
            case 'place': return moveWorkflowBlockToSlot(draft, block.id, { list, index: command.index });
            case 'who':
                return updateWorkflowBlock(draft, block.id, current => {
                    if (current.kind !== 'step') return current;
                    const {
                        agentTarget: _agent, modelSelection: _model, roleId: _role, participant: _participant, engine: _engine,
                        sessionConfigOptionOverrides: _options, teamCredentialBindings: _credentials, ...advanced
                    } = current.execution ?? {};
                    const execution = WorkflowStepSelectionV1Schema.safeParse({ ...advanced, ...command.assignment });
                    return execution.success ? { ...current, execution: execution.data } : current;
                });
            case 'when': {
                const pieces = list.kind === 'loopBody' ? readPieces(definition) : [];
                if (readWhen(block, pieces).kind === 'editor') return draft;
                if (command.pieceIds === undefined) return setWorkflowBlockOnlyWhen(draft, block.id, undefined);
                if (command.pieceIds.length === 0 || !command.pieceIds.every(id => pieces.some(piece => piece.id === id))) return draft;
                const conditions = command.pieceIds.map((value): WorkflowCondition => ({
                    kind: 'compare', operator: 'eq', left: { kind: 'item', field: 'value', path: ['id'] }, right: { kind: 'literal', value },
                }));
                return setWorkflowBlockOnlyWhen(draft, block.id, { kind: 'any', conditions });
            }
        }
    };
    const edited = edit();
    if (edited === draft) return definition;
    const { name: _name, ...result } = edited;
    return result;
}

/** The accepted items are ordered exactly as the coordinator assigns iteration scopes. */
export function readPlanSharedWorkflowPieces(definition: WorkflowDefinitionV1, inputs: JsonObject | undefined) {
    const { list } = readList(definition);
    const pieces = inputs?.[piecesInput];
    if (list.kind !== 'loopBody' || !Array.isArray(pieces)) return [];
    return pieces.flatMap((piece, index) => {
        if (!isJsonObject(piece) || !isPiece(piece) || !isJsonObject(piece.task) || typeof piece.task.taskId !== 'string') return [];
        const path: WorkflowInvocationPathV1 = { blockId: list.loopId,
            scope: [{ kind: 'iteration', blockId: list.loopId, index }] };
        return [{ taskId: piece.task.taskId, path }];
    });
}

export function planSharedWorkflowInputs(definition: WorkflowDefinitionV1, saved: readonly Readonly<{ planTaskId: string; taskId: string }>[]) {
    if (!saved.length) return undefined;
    const pieces = readPieceInput(definition);
    if (!pieces.length) return undefined;
    const taskIds = new Map(saved.map(({ planTaskId, taskId }) => [planTaskId, taskId]));
    return { [piecesInput]: pieces.map(piece => {
        if (!isJsonObject(piece) || !isPiece(piece)) return piece;
        const taskId = taskIds.get(piece.id);
        return taskId === undefined ? piece : { ...piece, task: { taskId } };
    }) };
}
