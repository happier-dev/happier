import { collectWorkflowConditionValueReferences, type WorkflowCondition, type WorkflowSeriesCondition, type WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { SECOND_OPINION_RESULT_SCHEMA_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { findWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { resolveWorkflowStepResultContractV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { WorkflowLoopOutcomeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import { t } from '@/text';
import { lowerTriggerSentenceStart } from '../triggers/lowerTriggerSentenceStart';
import { isWorkflowConditionUnset, workflowComparisonFitsType, workflowValuesCompareBySize, type WorkflowConditionValueFacts } from './workflowConditionRules';
import { formatWorkflowValueReference, type WorkflowValuePresentationContext } from './workflowValuePresentation';

export const WORKFLOW_CONDITION_OPERATOR_LABEL_KEYS = {
    eq: 'workflows.condition.operatorEq',
    neq: 'workflows.condition.operatorNeq',
    lt: 'workflows.condition.operatorLt',
    lte: 'workflows.condition.operatorLte',
    gt: 'workflows.condition.operatorGt',
    gte: 'workflows.condition.operatorGte',
} as const;

const secondOpinionVerdicts = SECOND_OPINION_RESULT_SCHEMA_V1.properties.verdict.enum;
const workflowVerdictSentenceKeys = {
    agree: { eq: 'workflows.condition.verdictAgrees', neq: 'workflows.condition.verdictDoesNotAgree' },
    disagree: { eq: 'workflows.condition.verdictDisagrees', neq: 'workflows.condition.verdictDoesNotDisagree' },
    uncertain: { eq: 'workflows.condition.verdictIsUncertain', neq: 'workflows.condition.verdictIsNotUncertain' },
} as const satisfies Record<(typeof secondOpinionVerdicts)[number], Record<'eq' | 'neq', Parameters<typeof t>[0]>>;

export const workflowSeriesConditionLabels = {
    threshold: 'workflows.bi.scheduledThreshold',
    percent_change: 'workflows.condition.percentChangeAdd',
    anomaly: 'workflows.condition.anomalyAdd',
} as const satisfies Record<WorkflowSeriesCondition['kind'], Parameters<typeof t>[0]>;

export const workflowSeriesConditionKinds = Object.keys(workflowSeriesConditionLabels) as WorkflowSeriesCondition['kind'][];

export const workflowThresholdDirectionLabels = {
    above: 'workflows.bi.scheduledAbove',
    below: 'workflows.bi.scheduledBelow',
} as const satisfies Record<Extract<WorkflowSeriesCondition, { kind: 'threshold' }>['direction'], Parameters<typeof t>[0]>;

export const workflowPercentChangeDirectionLabels = {
    increase: 'workflows.condition.percentChangeIncrease',
    decrease: 'workflows.condition.percentChangeDecrease',
    absolute: 'workflows.condition.percentChangeAbsolute',
} as const satisfies Record<Extract<WorkflowCondition, { kind: 'percent_change' }>['direction'], string>;

/** The aside after a step that runs only sometimes, inside a sentence: "fix it (only when the check failed)". */
export function formatWorkflowStepGuard(draft: WorkflowValuePresentationContext, condition: WorkflowCondition): string {
    return `(${lowerTriggerSentenceStart(t('workflows.page.inspector.onlyWhenSentence', { condition: formatWorkflowConditionSentence(draft, condition) }))})`;
}

/**
 * A condition read as one sentence ("Check the build result · verdict is
 * “pass”"): Step options' Only run when row, container headings ("Repeat
 * until …", "If …") and the document's quiet "Only when …" line all read it
 * here, so a condition is never worded two ways.
 */
export function formatWorkflowConditionSentence(draft: WorkflowValuePresentationContext, authored: WorkflowCondition): string {
    const condition = foldWorkflowConditionGuards(authored);
    // Nothing chosen yet reads as a choice to make, never "Yes has a value".
    if (isWorkflowConditionUnset(condition)) return t('workflows.condition.unsetSentence');
    switch (condition.kind) {
        case 'threshold':
            return `${formatConditionValue(draft, condition.series)} · ${t(workflowThresholdDirectionLabels[condition.direction])} ${condition.threshold}`;
        case 'anomaly':
            return t('workflows.condition.anomalySentence', {
                source: formatConditionValue(draft, condition.series),
                score: condition.robustScoreThreshold,
            });
        case 'percent_change':
            return t('workflows.condition.percentChangeSentence', {
                source: formatConditionValue(draft, condition.series),
                direction: t(workflowPercentChangeDirectionLabels[condition.direction]),
                threshold: condition.percentThreshold,
            });
        case 'list_changed':
            return formatConditionValue(draft, { kind: 'result', producer: condition.producer, path: [] });
        case 'exists':
            return `${formatConditionValue(draft, condition.value)} ${t('workflows.condition.exists')}`;
        case 'compare': {
            const { left, right, operator } = condition;
            // "Round index, from 0 is more than 0" is how a machine says it; a person says "after the first round".
            if (left.kind === 'iteration' && left.field === 'index' && operator === 'gt'
                && right.kind === 'literal' && right.value === 0) return t('workflows.condition.notFirstRound');
            // How a loop ended, as the loop's own sentence: "Review until it converges ran out of rounds".
            const loopEnding = formatWorkflowLoopEndingCondition(draft, condition);
            if (loopEnding !== null) return loopEnding;
            // A run of the same verdict: "Check progress · Verdict is “no progress” 3 times in a row".
            if (left.kind === 'loop_trailing_count' && operator === 'gte') {
                return t('workflows.condition.trailingCountAtLeast', {
                    source: formatWorkflowValueReference(draft, { kind: 'result', producer: left.producer, path: left.path }),
                    value: formatConditionValue(draft, { kind: 'literal', value: left.equals }),
                    count: formatConditionValue(draft, right),
                });
            }
            const verdict = formatWorkflowVerdictCondition(draft, condition);
            return verdict ?? `${formatConditionValue(draft, left)} ${t(WORKFLOW_CONDITION_OPERATOR_LABEL_KEYS[operator])} ${formatConditionValue(draft, right)}`;
        }
        case 'not':
            // "has no value" is the rule the person chose; only other negations read as "not …".
            if (condition.condition.kind === 'exists') return `${formatConditionValue(draft, condition.condition.value)} ${t('workflows.condition.notExists')}`;
            return t('workflows.page.inspector.conditionNot', { condition: formatWorkflowConditionSentence(draft, condition.condition) });
        case 'all':
        case 'any':
            return `${condition.kind === 'all' ? t('workflows.page.inspector.conditionAll') : t('workflows.page.inspector.conditionAny')}: ${condition.conditions.map((child) => formatWorkflowConditionSentence(draft, child)).join('; ')}`;
    }
}

/**
 * Why two values cannot be compared after one of them changed type, and what to do: the one
 * sentence the condition itself and its issue both say. `null` while the values fit, or while a
 * number is still being typed.
 */
export function formatWorkflowComparisonMismatch(
    draft: WorkflowValuePresentationContext,
    comparison: Pick<Extract<WorkflowCondition, { kind: 'compare' }>, 'operator' | 'left' | 'right'>,
    readFacts: (reference: WorkflowValueReference) => WorkflowConditionValueFacts,
): string | null {
    const { left, right, operator } = comparison;
    const facts = readFacts(left);
    const ordered = operator !== 'eq' && operator !== 'neq';
    if (right.kind !== 'literal' ? !ordered || workflowValuesCompareBySize(facts, readFacts(right)) : workflowComparisonFitsType(right, facts)) return null;
    const named = { source: formatWorkflowValueReference(draft, left), value: formatWorkflowValueReference(draft, right) };
    if (right.kind !== 'literal') return t('workflows.condition.mismatchOrder', named);
    switch (facts.type) {
        case 'boolean': return t('workflows.condition.mismatchYesNo', named);
        case 'number': return typeof right.value === 'string' && /^[\s.-]*$/u.test(right.value) ? null : t('workflows.condition.mismatchNumber', named);
        case 'text': return t('workflows.condition.mismatchText', named);
        default: return null;
    }
}

function formatWorkflowVerdictCondition(draft: WorkflowValuePresentationContext, condition: Extract<WorkflowCondition, { kind: 'compare' }>): string | null {
    const { left, right, operator } = condition;
    if (operator !== 'eq' && operator !== 'neq') return null;
    const [source, literal] = left.kind === 'literal' ? [right, left] : [left, right];
    if (source.kind !== 'result' || source.path.length !== 1 || source.path[0] !== 'verdict' || literal.kind !== 'literal') return null;
    const verdict = secondOpinionVerdicts.find(value => value === literal.value);
    if (verdict === undefined) return null;

    const step = findWorkflowBlock(draft, source.producer.blockId);
    if (step?.kind !== 'step') return null;
    const result = resolveWorkflowStepResultContractV1(step);
    const field = result.kind === 'json' ? result.schema.properties?.verdict : undefined;
    const values = field?.enum;
    if (field?.type !== 'string' || values?.length !== secondOpinionVerdicts.length
        || !secondOpinionVerdicts.every(value => values.includes(value))) return null;

    return t(workflowVerdictSentenceKeys[verdict][operator], { source: formatWorkflowValueReference(draft, source) });
}

/** `loop.outcome == …` and `loop.outcome.kind == "exhausted"` read as how the loop ended, not as its wire fields. */
function formatWorkflowLoopEndingCondition(draft: WorkflowValuePresentationContext, condition: Extract<WorkflowCondition, { kind: 'compare' }>): string | null {
    const { left, right, operator } = condition;
    if (operator !== 'eq' || left.kind !== 'result' || left.producer.scope.kind !== 'current' || right.kind !== 'literal') return null;
    const loop = findWorkflowBlock(draft, left.producer.blockId);
    if (loop === null || loop.kind !== 'loop') return null;
    const name = workflowBlockReferenceLabel(loop);
    const path = left.path.join('.');
    if (path === 'outcome.kind' && right.value === 'exhausted') return t('workflows.condition.loopRanOutOfRounds', { loop: name });
    const outcome = path === 'outcome' ? WorkflowLoopOutcomeV1Schema.safeParse(right.value) : null;
    if (outcome?.success !== true) return null;
    // A stop condition reads as the condition itself: "… stopped because Check progress · Verdict is “done”".
    if (outcome.data.kind === 'stop_condition' && loop.repetition.kind === 'until') {
        const stopWhen = loop.repetition.stopWhen;
        const arm = outcome.data.arm === undefined ? stopWhen
            : stopWhen.kind === 'all' || stopWhen.kind === 'any' ? stopWhen.conditions[outcome.data.arm]
                : outcome.data.arm === 0 ? stopWhen : undefined;
        if (arm !== undefined) {
            return t('workflows.condition.loopStoppedBecause', { loop: name, condition: formatWorkflowConditionSentence(draft, arm) });
        }
    }
    return t('workflows.condition.loopEnded', { loop: name, outcome: formatWorkflowValueReference(draft, right) });
}

/**
 * A condition as a person reads it: an "all of these" that only guards its comparison's operands
 * ("Tokens used has a value", "Goal token budget has a value", "Tokens used is at least Goal token
 * budget") reads as the comparison alone — a missing value cannot satisfy it anyway. Presentation
 * only; the authored condition is untouched.
 */
export function foldWorkflowConditionGuards(condition: WorkflowCondition): WorkflowCondition {
    if (condition.kind === 'not') return { ...condition, condition: foldWorkflowConditionGuards(condition.condition) };
    if (condition.kind !== 'all' && condition.kind !== 'any') return condition;
    const arms = condition.conditions.map(foldWorkflowConditionGuards);
    if (condition.kind !== 'all') return { ...condition, conditions: arms };
    const operands = new Set(arms.flatMap((arm) => arm.kind === 'compare' ? [JSON.stringify(arm.left), JSON.stringify(arm.right)] : []));
    const kept = arms.filter((arm) => arm.kind !== 'exists' || !operands.has(JSON.stringify(arm.value)));
    return kept.length === 1 ? kept[0]! : { ...condition, conditions: kept };
}

/**
 * A value as a condition reads it. A literal that is an enum-like identifier (a verdict such as
 * `done` or `no_progress`) is a word of the sentence — "Verdict is no progress", unquoted (DESIGN-7
 * M4); free text keeps its quotes, and every other value reads as the document reads it.
 */
function formatConditionValue(draft: WorkflowValuePresentationContext, value: WorkflowValueReference): string {
    // A value not typed yet reads as the blank it is, never as empty quotes.
    if (value.kind === 'literal' && value.value === '') return '…';
    if (value.kind === 'literal' && typeof value.value === 'string' && /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/u.test(value.value)) {
        return value.value.replaceAll('_', ' ');
    }
    return formatWorkflowValueReference(draft, value);
}

/**
 * A condition as a container heading reads it (lab `editor-E1`: "If ↵ Check the fix · fixed is No"):
 * one compact sentence with its references as tokens. A compound condition reads as its first arm
 * and how many more, never a paragraph of arms under the heading; every arm is in Step options'
 * condition editor, and the accessible label carries the whole sentence.
 */
export function resolveWorkflowConditionHeadline(draft: WorkflowValuePresentationContext, authored: WorkflowCondition, presentation: 'authoring' | 'run' = 'authoring'): Readonly<{
    sentence: string;
    references: readonly WorkflowValueReference[];
    unconditional?: true;
}> {
    const condition = foldWorkflowConditionGuards(authored);
    // Nothing chosen yet: the heading says what to do, never "Yes has a value".
    if (isWorkflowConditionUnset(condition)) return presentation === 'run'
        ? { sentence: t('workflows.condition.always'), references: [], unconditional: true }
        : { sentence: t('workflows.condition.unsetSentence'), references: [] };
    if (condition.kind !== 'all' && condition.kind !== 'any') {
        return { sentence: formatWorkflowConditionSentence(draft, condition), references: collectWorkflowConditionValueReferences(condition) };
    }
    const [first, ...rest] = condition.conditions;
    if (first === undefined) {
        return { sentence: condition.kind === 'all' ? t('workflows.page.inspector.conditionAll') : t('workflows.page.inspector.conditionAny'), references: [] };
    }
    const head = resolveWorkflowConditionHeadline(draft, first, presentation);
    return rest.length === 0 ? head
        : { sentence: `${head.sentence} · ${t('workflows.page.inspector.conditionMore', { count: rest.length })}`, references: head.references };
}

/**
 * A condition read whole as one sentence, every arm in it ("Check progress · Verdict is done,
 * Tokens used is at least Goal token budget or …"), with its references as tokens. A loop's stop
 * rule reads this way (owner 2026-11-15): it sits where the round ends, so nothing hides behind "+2 more".
 */
export type WorkflowConditionProse = Readonly<{
    sentence: string;
    references: readonly WorkflowValueReference[];
}>;

export function resolveWorkflowConditionProse(draft: WorkflowValuePresentationContext, authored: WorkflowCondition): WorkflowConditionProse {
    const condition = foldWorkflowConditionGuards(authored);
    if (isWorkflowConditionUnset(condition)) return { sentence: t('workflows.condition.unsetSentence'), references: [] };
    if ((condition.kind !== 'all' && condition.kind !== 'any') || condition.conditions.length === 0) {
        return resolveWorkflowConditionHeadline(draft, condition);
    }
    const arms = condition.conditions.map((arm) => resolveWorkflowConditionProse(draft, arm));
    const sentences = arms.map((arm) => arm.sentence);
    const last = sentences.at(-1)!;
    const sentence = sentences.length === 1 ? last : t(condition.kind === 'any' ? 'workflows.condition.listOr' : 'workflows.condition.listAnd', {
        list: sentences.slice(0, -1).join(t('workflows.condition.listSeparator')), last,
    });
    return { sentence, references: arms.flatMap((arm) => arm.references) };
}
