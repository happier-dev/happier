import { z } from 'zod/mini';

import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { findWorkflowBlock, updateWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import type { ExperimentRun } from './experimentRun';

/** The step of the starter that settles what counts for the next try, and the input that a person can change while it runs. */
const STEP = 'what-counts-now';
const INPUT = 'updates';
/** The loop whose rounds are the tries. */
const TRIES = 'trials';

const conditionSchema = z.looseObject({ id: z.string(), comparator: z.enum(['lt', 'lte', 'gte', 'gt']), target: z.string(), precision: z.number(), unit: z.string() });
const notesSchema = {
    said: z.optional(z.array(z.object({ id: z.string(), text: z.string() }))),
    dontTryAgain: z.optional(z.array(z.object({ id: z.string(), tryName: z.string() }))),
};
/** Loose: what this page doesn't know stays as it was written. */
const updatesSchema = z.looseObject({ ...notesSchema, goodEnough: z.optional(z.unknown()) });
const ruleSchema = z.object({ ...notesSchema, goodEnough: z.optional(z.unknown()) });

/** What counts as good enough, as the evaluator reads it. */
export type ExperimentGoodEnough = z.infer<typeof conditionSchema>;
/** What the person asked of a running experiment. It counts from the next try on. */
export type ExperimentUpdates = z.infer<typeof updatesSchema>;

function readBinding(definition: WorkflowDefinitionV1 | null | undefined) {
    const step = definition ? findWorkflowBlock(definition, STEP) : null;
    const binding = step?.kind === 'action' ? step.input[INPUT] : undefined;
    return binding?.kind === 'literal' ? binding : undefined;
}

export function readExperimentUpdates(definition: WorkflowDefinitionV1 | null | undefined): ExperimentUpdates | null {
    const parsed = updatesSchema.safeParse(readBinding(definition)?.value);
    return parsed.success ? parsed.data : null;
}

/** What the latest try was already told: it stands in where the Run can't be asked for more. */
export function readAdmittedExperimentUpdates(experiment: ExperimentRun | null): ExperimentUpdates {
    for (const attempt of [...experiment?.attempts ?? []].reverse()) {
        const rule = ruleSchema.safeParse(attempt.rule?.result);
        if (rule.success) return rule.data;
    }
    return {};
}

/** Null where it goes on towards its aim: a number would make it stop. */
export function readExperimentGoodEnough(updates: ExperimentUpdates): ExperimentGoodEnough | null {
    return conditionSchema.safeParse(updates.goodEnough).data ?? null;
}

/** A target that the person typed, with as many decimals as it needs to be told apart. */
export function withExperimentTarget(condition: ExperimentGoodEnough, target: number): ExperimentGoodEnough {
    const written = String(target);
    return { ...condition, target: written, precision: Math.max(condition.precision, written.split('.')[1]?.length ?? 0) };
}

/** How many tries there may be, and for how long after the first one began a new one may begin. */
export type ExperimentLimits = Readonly<{ maxIterations: number; maxElapsedMs?: number | undefined }>;
/** Everything of a running experiment that a person can change. Limits are missing where its tries have none of their own. */
export type ExperimentAgreement = Readonly<{ updates: ExperimentUpdates; limits?: ExperimentLimits | undefined }>;

type AvailableEditor = Extract<WorkflowRunGetResultV1['editor'], { kind: 'available' }>;

export type ExperimentEditor =
    | Readonly<{ kind: 'open'; revision: number; definition: WorkflowDefinitionV1 } & ExperimentAgreement>
    /** Only who started it can change it. */
    | Readonly<{ kind: 'not_the_starter' }>
    /** It takes nothing while it waits or is paused. */
    | Readonly<{ kind: 'waiting' }>;

export function readExperimentEditor(editor: WorkflowRunGetResultV1['editor']): ExperimentEditor {
    if (editor?.kind !== 'available') return { kind: editor?.reason === 'run_access_denied' ? 'not_the_starter' : 'waiting' };
    const { revision, definition } = editor;
    const updates = editor.steps.some((step) => step.blockId === STEP && step.literalInputNames?.includes(INPUT)) ? readExperimentUpdates(definition) : null;
    return updates === null ? { kind: 'not_the_starter' } : { kind: 'open', revision, definition, updates, limits: editor.steps.find((step) => step.blockId === TRIES)?.loopLimits };
}

export function writeExperimentUpdates(definition: WorkflowDefinitionV1, updates: ExperimentUpdates): WorkflowDefinitionV1 {
    // The literal is JSON by the starter's own contract; everything in it was read from there or written above.
    const value = JSON.parse(JSON.stringify(updates));
    return updateWorkflowBlock(definition, STEP, (step) => step.kind !== 'action' ? step : { ...step, input: { ...step.input, [INPUT]: { kind: 'literal', value } } });
}

/** The editor after the Run took a change: it says what the Run has now, also before it is read again. */
export function withAcceptedExperimentAgreement(editor: AvailableEditor, revision: number, definition: WorkflowDefinitionV1, { limits }: ExperimentAgreement): AvailableEditor {
    return { ...editor, revision, definition, steps: editor.steps.map((step) => step.blockId === TRIES && step.loopLimits && limits ? { ...step, loopLimits: { ...step.loopLimits, ...limits } } : step) };
}

/** Writes only what differs from what the Run has now, so a limit that nobody touched stays as it was agreed. */
export function writeExperimentAgreement({ definition, updates: before, limits: now }: Extract<ExperimentEditor, { kind: 'open' }>, { updates, limits }: ExperimentAgreement): WorkflowDefinitionV1 {
    const written = updates === before ? definition : writeExperimentUpdates(definition, updates);
    const changed = limits && now ? {
        ...(limits.maxIterations === now.maxIterations ? {} : { maxIterations: limits.maxIterations }),
        ...(limits.maxElapsedMs === undefined || limits.maxElapsedMs === now.maxElapsedMs ? {} : { maxElapsedMs: limits.maxElapsedMs }),
    } : {};
    return Object.keys(changed).length === 0 ? written : updateWorkflowBlock(written, TRIES, (step) => step.kind === 'loop' && step.repetition.kind === 'until'
        ? { ...step, repetition: { ...step.repetition, ...changed } } : step);
}
