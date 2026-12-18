import { workflowInputToFieldHint, type WorkflowBlock, type WorkflowDefinitionV1, type WorkflowFailurePolicy, type WorkflowMaxIterationsV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { t } from '@/text';

import { formatWorkflowConditionSentence } from './workflowConditionPresentation';
import { formatWorkflowFieldLabel, formatWorkflowValueReference } from './workflowValuePresentation';

type LoopBlock = Extract<WorkflowBlock, Readonly<{ kind: 'loop' }>>;
type ParallelBlock = Extract<WorkflowBlock, Readonly<{ kind: 'parallel' }>>;
type LoopContext = Pick<WorkflowDefinitionV1, 'blocks' | 'inputs'>;

/**
 * The loop read as one sentence on the rail: "Repeat 3 times", "For each item
 * in ← Plan result · 3 at a time", "Repeat until ← … is Yes", "Repeat until a
 * step says stop".
 */
export function formatWorkflowLoopSentence(draft: LoopContext, block: LoopBlock): string {
    const repetition = block.repetition;
    switch (repetition.kind) {
        case 'count': {
            const count = repetition.count;
            return t('workflows.page.inspector.repeatTimes', {
                count: count.kind === 'literal' && typeof count.value === 'number'
                    ? count.value
                    : formatWorkflowValueReference(draft, count),
            });
        }
        case 'items': {
            const parts = [t('workflows.page.inspector.forEachIn', { source: formatWorkflowValueReference(draft, repetition.items) })];
            if (repetition.execution === 'parallel' && repetition.maxConcurrent !== undefined && Number.isFinite(repetition.maxConcurrent)) {
                parts.push(t('workflows.page.inspector.atATime', { count: repetition.maxConcurrent }));
            }
            return parts.join(' · ');
        }
        case 'until':
            return t('workflows.page.inspector.repeatUntil', { condition: formatWorkflowConditionSentence(draft, repetition.stopWhen) });
        case 'evaluate':
            return t('workflows.page.inspector.repeatUntilDecided');
    }
}

/**
 * The round guard as a reader says it: a number, or the run input that supplies it, read by its
 * default when it has one ("At most 4 rounds") and otherwise by its title. A cleared field says
 * nothing while the validator asks for a number.
 */
export function formatWorkflowRoundLimit(draft: LoopContext, maxIterations: WorkflowMaxIterationsV1): string | null {
    if (typeof maxIterations !== 'number') {
        const input = draft.inputs.find((candidate) => candidate.name === maxIterations.name);
        if (typeof input?.default === 'number' && Number.isFinite(input.default)) return t('workflows.loop.atMostRounds', { count: input.default });
        const name = input === undefined ? maxIterations.name : formatWorkflowFieldLabel(input.name, workflowInputToFieldHint(input).title);
        return t('workflows.loop.atMostRoundsInput', { name });
    }
    return Number.isFinite(maxIterations) ? t('workflows.loop.atMostRounds', { count: maxIterations }) : null;
}

export function failurePolicyLabel(policy: WorkflowFailurePolicy): string {
    return policy === 'fail_stop' ? t('workflows.failurePolicy.failStop') : t('workflows.failurePolicy.collectOutcomes');
}

/** "Side by side · 2 lanes · Stop this group on failure · 3 at a time". */
export function formatWorkflowGroupSentence(block: ParallelBlock): string {
    const parts = [
        t('workflows.page.inspector.lanes', { count: block.branches.length }),
        failurePolicyLabel(block.failurePolicy),
    ];
    if (block.maxConcurrent !== undefined && Number.isFinite(block.maxConcurrent)) {
        parts.push(t('workflows.page.inspector.atATime', { count: block.maxConcurrent }));
    }
    return parts.join(' · ');
}
