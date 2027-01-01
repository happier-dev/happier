import { readBundledAgentPresentation } from '@happier-dev/agents/presentation';
import { resolveBundledAgentIdFromContributionIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { formatReasoningEffortTierLabel } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { scanInlineReferenceTokensV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { listWorkflowActionTextInputIndexesV1 } from '@happier-dev/protocol/workflows/workflowActionTextV1';
import { readWorkflowStepInputIndexV1 } from '@happier-dev/protocol/workflows/workflowComposerDocumentV1';
import { projectWorkflowResultFields } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import { listWorkflowBlockOrdinalsV1, workflowDefinitionPreviewAgentsV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';
import { readWorkflowEngineChoiceV1, resolveWorkflowStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import {
    walkWorkflowBlocks,
    workflowChildLists,
    workflowDefinitionInvocationBlocksV1,
    type WorkflowActionFieldBindingV1,
    type WorkflowActionValueReferenceV1,
    type WorkflowBlock,
    type WorkflowDefinitionV1,
    type WorkflowResultContract,
    type WorkflowStep,
} from '@happier-dev/protocol/workflows/workflowV1';

import { findRoleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { indexWorkflowProducerReferenceLabels, workflowBlockCardName, workflowBlockKindLabel, workflowBlockShownKind, type WorkflowBlockShownKind } from '@/sync/domains/workflows/workflowBlockLabel';
import { t } from '@/text';

import { formatWorkflowWaitRule } from '@/sync/domains/workflows/workflowWaitDate';
import { formatWorkflowConditionSentence } from '../presentation/workflowConditionPresentation';
import { failurePolicyLabel, formatWorkflowGroupSentence, formatWorkflowLoopSentence, formatWorkflowRoundLimit } from '../presentation/workflowContainerSentences';
import {
    formatWorkflowExecutionLiteral,
    formatWorkflowFieldLabel,
    formatWorkflowResultFieldType,
    formatWorkflowValueReference,
} from '../presentation/workflowValuePresentation';

/** `value` is empty when the label is the whole fact; `note` is a quieter second line. */
export type WorkflowStepDetailRow = Readonly<{ label: string; value: string; note?: string }>;
export type WorkflowStepTextPart = Readonly<{ text: string; reference?: true }>;
export type WorkflowStepDetailSection = Readonly<{
    id: 'runs' | 'prompt' | 'question' | 'code' | 'inputs' | 'choices' | 'when' | 'repeats' | 'returns' | 'failure';
    title: string;
    rows?: readonly WorkflowStepDetailRow[];
    /** Authored text: the parts a reader sees, and the same words as plain text to copy. */
    text?: Readonly<{ parts: readonly WorkflowStepTextPart[]; copy: string; code?: true }>;
    note?: string;
}>;
export type WorkflowStepDetails = Readonly<{
    blockId: string;
    kind: WorkflowBlockShownKind;
    kindLabel: string;
    title: string;
    /** The step's visible number and how many there are; a container (If, Repeat, lanes) has no number. */
    ordinal: number | null;
    count: number;
    sections: readonly WorkflowStepDetailSection[];
}>;

/** "6 steps · 2 agents · 1 approval · Read-only": what a reader gets before opening anything. */
export function summarizeWorkflowPreview(definition: WorkflowDefinitionV1): readonly string[] {
    const blocks = workflowDefinitionInvocationBlocksV1(definition);
    const agents = workflowDefinitionPreviewAgentsV1({ ...definition, blocks }).length;
    const approvals = walkWorkflowBlocks(blocks).filter(block => workflowBlockShownKind(block) === 'wait').length;
    return [
        t('workflowPreview.steps', { count: listWorkflowBlockOrdinalsV1(blocks).size }),
        ...(agents === 0 ? [] : [t('workflowPreview.agents', { count: agents })]),
        ...(approvals === 0 ? [] : [t('workflowPreview.approvals', { count: approvals })]),
        t('workflowPreview.readOnly'),
    ];
}

function readableText(
    definition: WorkflowDefinitionV1,
    text: string,
    input: readonly WorkflowActionValueReferenceV1[],
): NonNullable<WorkflowStepDetailSection['text']> {
    const parts: WorkflowStepTextPart[] = [];
    let offset = 0;
    for (const token of scanInlineReferenceTokensV1(text)) {
        const index = readWorkflowStepInputIndexV1(token.ref);
        const bound = index === null ? undefined : input[index];
        if (token.start > offset) parts.push({ text: text.slice(offset, token.start) });
        parts.push({ text: bound === undefined ? token.label : inputValue(definition, bound), reference: true });
        offset = token.end;
    }
    if (offset < text.length) parts.push({ text: text.slice(offset) });
    return { parts, copy: parts.map(part => part.text).join('') };
}

function roleName(definition: WorkflowDefinitionV1, roleId: string): string {
    return findRoleDisplayName(roleId, definition.roles) ?? t('roles.rail.title');
}

/** The Agent's own name, as a reader of a Workflow sees it. */
export function workflowAgentName(identity: NonNullable<WorkflowDefinitionV1['defaults']['agentTarget']>['identity']): string {
    const bundled = resolveBundledAgentIdFromContributionIdentity(identity);
    return (bundled && readBundledAgentPresentation(bundled)?.name) ?? formatWorkflowFieldLabel(identity.localId);
}

function runRows(definition: WorkflowDefinitionV1, step: WorkflowStep): WorkflowStepDetailRow[] {
    const engine = readWorkflowEngineChoiceV1(definition.defaults, step.execution);
    const participant = step.execution?.participant ?? definition.defaults.participant;
    const { selection } = resolveWorkflowStepSelectionV1({ defaults: definition.defaults, step: step.execution, purpose: 'authoring' });
    const target = step.execution?.executionTarget ?? definition.defaults.executionTarget;
    const binding = participant ?? (engine !== undefined && !('roleId' in engine) ? engine : undefined);
    const roleId = engine !== undefined && 'roleId' in engine ? engine.roleId : undefined;
    const agent = binding !== undefined ? inputValue(definition, binding)
        : roleId !== undefined ? roleName(definition, roleId)
            : selection.agentTarget ? workflowAgentName(selection.agentTarget.identity) : null;
    const model = selection.modelSelection?.ref;
    // Only the Agent's own model: one reached through a connection, an account or a Team is the author's setup.
    const ownModel = model != null && ('source' in model ? model.source === 'native' : model.providerConnectionId === null);
    const effort = selection.sessionConfigOptionOverrides?.overrides.reasoning_effort?.value;
    // The tool's name without its pattern, which can hold a path.
    const tools = [...new Set((selection.allowedTools ?? []).map(tool => tool.split('(', 1)[0]!.trim()))];
    const others = selection.unlistedTools === 'deny' ? t('workflowPreview.toolsDeny')
        : selection.unlistedTools === 'ask' ? t('workflowPreview.toolsAsk') : undefined;
    return [
        ...(agent === null ? [] : [{ label: t('workflows.page.sections.agentRow'), value: agent }]),
        ...(ownModel ? [{ label: t('workflowPreview.model'), value: model.modelId }] : []),
        ...(typeof effort === 'string' ? [{ label: t('workflowPreview.effort'), value: formatReasoningEffortTierLabel(effort) }] : []),
        ...(tools.length === 0 ? [] : [{ label: t('workflowPreview.tools'), value: tools.join(', '), ...(others === undefined ? {} : { note: others }) }]),
        ...(selection.permissionMode ? [{
            label: t('workflowPreview.permissions'),
            value: formatWorkflowExecutionLiteral(selection.permissionMode, 'permissionMode') ?? formatWorkflowFieldLabel(selection.permissionMode),
        }] : []),
        ...(target === undefined ? [] : [{
            label: t('workflows.page.inspector.runsIn'),
            value: target.kind === 'session' ? t('workflows.page.sections.aSession') : t('workflows.page.sections.aBackgroundRun'),
        }]),
    ];
}

/**
 * A fixed value can be an id, a path or an account of the author's, and no Action says which of its fields are. So a
 * reader sees that the field is set; only Yes/No and the words the editor has for a choice are safe to repeat.
 */
function inputValue(definition: WorkflowDefinitionV1, reference: WorkflowActionValueReferenceV1, field?: string): string {
    if (reference.kind !== 'literal' || reference.value === null || typeof reference.value === 'boolean') {
        return formatWorkflowValueReference(definition, reference, field);
    }
    return formatWorkflowExecutionLiteral(reference.value, field) ?? t('workflows.condition.fixedValue');
}

function bindingValue(definition: WorkflowDefinitionV1, name: string, binding: WorkflowActionFieldBindingV1): string {
    switch (binding.kind) {
        case 'list': return [...new Set(binding.items.map(item => inputValue(definition, item)))].join(', ');
        case 'object': return Object.entries(binding.fields)
            .map(([field, value]) => `${formatWorkflowFieldLabel(field)}: ${inputValue(definition, value, field)}`).join('; ');
        // Saved only when the author typed around the values, so the typed part reads like any other fixed value.
        case 'text': return [...new Set([t('workflows.condition.fixedValue'), ...listWorkflowActionTextInputIndexesV1(binding.document)
            .flatMap(index => binding.input[index] === undefined ? [] : [inputValue(definition, binding.input[index])])])].join(', ');
        default: return inputValue(definition, binding, name);
    }
}

function returnsSection(definition: WorkflowDefinitionV1, contract: WorkflowResultContract | undefined): WorkflowStepDetailSection[] {
    if (contract === undefined) return [];
    const projection = projectWorkflowResultFields(contract);
    const title = t('workflows.page.inspector.resultTitle');
    switch (projection.kind) {
        case 'text': return [];
        case 'decision': return [{ id: 'returns', title, rows: projection.decisions.map(value => ({ label: formatWorkflowFieldLabel(value), value: '' })) }];
        case 'fields': return projection.fields.length === 0 ? [] : [{ id: 'returns', title, rows: projection.fields.map(field => ({
            label: formatWorkflowFieldLabel(field.name, field.title),
            value: field.type === 'choice' && field.choices?.length ? field.choices.join(' · ') : formatWorkflowResultFieldType(field),
            ...(field.description ? { note: field.description } : {}),
        })) }];
        case 'advanced': return [{ id: 'returns', title, rows: [{ label: t('workflows.page.inspector.returnsStructured'), value: '' }] }];
    }
}

/** The lists a block sits in, outermost first, so a nested step can say what has to hold for it to run. */
type EnclosingTrail = readonly Readonly<{ block: WorkflowBlock; list: string }>[];

/** Every block's enclosing lists, from one pass over the definition. */
function indexEnclosingTrails(blocks: readonly WorkflowBlock[]): ReadonlyMap<string, EnclosingTrail> {
    const trails = new Map<string, EnclosingTrail>();
    const visit = (list: readonly WorkflowBlock[], trail: EnclosingTrail): void => {
        for (const block of list) {
            if (!trails.has(block.id)) trails.set(block.id, trail);
            for (const child of workflowChildLists(block)) visit(child.blocks, [...trail, { block, list: String(child.path[0]) }]);
            if (block.kind === 'loop' && block.repetition.kind === 'evaluate') visit([block.repetition.evaluator], [...trail, { block, list: 'body' }]);
        }
    };
    visit(blocks, []);
    return trails;
}

function whenSection(definition: WorkflowDefinitionV1, block: WorkflowBlock, enclosing: EnclosingTrail): WorkflowStepDetailSection[] {
    const fact = (label: string): WorkflowStepDetailRow => ({ label, value: '' });
    const rows: WorkflowStepDetailRow[] = [];
    if (definition.onRunFailure?.some(entry => entry.id === block.id)) rows.push(fact(t('workflows.map.whenRunFails')));
    if (definition.alwaysAtEnd?.some(entry => entry.id === block.id)) rows.push(fact(t('workflows.map.alwaysAtEnd')));
    for (const { block: parent, list } of enclosing) {
        if (list === 'onFailure') rows.push(fact(`${workflowBlockCardName(parent)} · ${t('workflows.stepFailure.title')}`));
        else if (parent.kind === 'if') {
            const condition = formatWorkflowConditionSentence(definition, parent.when);
            rows.push(fact(list === 'then' ? t('workflows.page.inspector.ifSentence', { condition })
                : `${t('workflows.page.inspector.ifSentence', { condition })} · ${t('workflows.editor.otherwise')}`));
        } else if (parent.kind === 'loop') rows.push(fact(formatWorkflowLoopSentence(definition, parent)));
    }
    if ('onlyWhen' in block && block.onlyWhen !== undefined) {
        rows.push(fact(t('workflows.page.inspector.onlyWhenSentence', { condition: formatWorkflowConditionSentence(definition, block.onlyWhen) })));
    }
    if (block.runWhen === 'failure' || block.runWhen === 'always') {
        rows.push({
            label: t(block.runWhen === 'failure' ? 'workflows.runWhen.ifFailure' : 'workflows.runWhen.regardless'),
            value: '', note: t('workflows.runWhen.previousStep'),
        });
    }
    return rows.length === 0 ? [] : [{ id: 'when', title: t('workflowPreview.conditions'), rows }];
}

function failureSection(block: WorkflowBlock): WorkflowStepDetailSection[] {
    const attempts = 'retry' in block ? block.retry?.maxAttempts : undefined;
    const failure = 'onFailure' in block ? block.onFailure : undefined;
    if (attempts === undefined && failure === undefined) return [];
    return [{ id: 'failure', title: t('workflows.stepFailure.title'), rows: [
        ...(attempts === undefined ? [] : [{ label: t('workflows.stepFailure.attempts'), value: String(attempts) }]),
        ...(failure?.steps ?? []).map(step => ({ label: workflowBlockCardName(step), value: '' })),
        ...(failure === undefined ? [] : [{ label: t(failure.then === 'stop' ? 'workflows.stepFailure.stop' : 'workflows.stepFailure.continue'), value: '' }]),
    ] }];
}

function ownSections(definition: WorkflowDefinitionV1, block: WorkflowBlock): WorkflowStepDetailSection[] {
    switch (block.kind) {
        case 'step': {
            const rows = runRows(definition, block);
            return [
                ...(rows.length === 0 ? [] : [{ id: 'runs' as const, title: t('workflowPreview.runsTitle'), rows }]),
                ...(block.document.text.trim() === '' ? [] : [{
                    id: 'prompt' as const, title: t('workflowPreview.prompt'), text: readableText(definition, block.document.text, block.input),
                }]),
                ...returnsSection(definition, block.result),
            ];
        }
        case 'wait': return [
            { id: 'question', title: t('workflowPreview.question'), text: readableText(definition, block.document.text, block.input ?? []),
                ...(block.waitEndsAt === undefined ? {} : { note: formatWorkflowWaitRule(block) ?? undefined }) },
            ...(block.choices === undefined ? [] : [{
                id: 'choices' as const, title: t('workflowPreview.choices'),
                rows: block.choices.map(choice => ({ label: choice.label, value: choice.requireNote ? t('workflowPreview.needsNote') : '' })),
                note: t('workflowPreview.whoDecides'),
            }]),
            ...returnsSection(definition, block.result),
        ];
        case 'action':
        case 'workflow': {
            const rows = Object.entries(block.input).map(([name, value]) => ({
                label: formatWorkflowFieldLabel(name), value: bindingValue(definition, name, value),
            }));
            return rows.length === 0 ? [] : [{ id: 'inputs', title: t('workflowPreview.inputs'), rows }];
        }
        case 'code': return [
            { id: 'code', title: t('workflowPreview.code'), text: { parts: [{ text: block.code }], copy: block.code, code: true } },
            ...returnsSection(definition, block.output),
        ];
        case 'loop': {
            const limit = block.repetition.kind === 'until' || block.repetition.kind === 'evaluate'
                ? formatWorkflowRoundLimit(definition, block.repetition.maxIterations) : null;
            const rows = [formatWorkflowLoopSentence(definition, block), limit,
                block.repetition.kind === 'items' ? failurePolicyLabel(block.repetition.failurePolicy) : null];
            return [{ id: 'repeats', title: t('workflows.loop.modeTitle'), rows: rows.filter(row => row !== null).map(label => ({ label, value: '' })) }];
        }
        case 'parallel': return [{ id: 'repeats', title: t('workflows.editor.addParallel'), rows: [{ label: formatWorkflowGroupSentence(block), value: '' }] }];
        case 'if': return [{ id: 'when', title: t('workflows.editor.addIf'), rows: [{ label: formatWorkflowConditionSentence(definition, block.when), value: '' }] }];
        case 'group':
        case 'finish': return [];
    }
}

export type WorkflowPreview = Readonly<{
    /** Every selectable step and container, in the order a run reaches them. */
    steps: readonly string[];
    details: ReadonlyMap<string, WorkflowStepDetails>;
}>;

/**
 * Everything each step of a Workflow does, in the words the editor uses, for a reader who cannot change it.
 * One walk, one numbering and one enclosing index serve every step, so a reader of N steps costs N.
 * Launch environment, provider Session resume, Connected Accounts and workspace paths are the author's own
 * setup and are never part of it.
 */
export function projectWorkflowPreview(definition: WorkflowDefinitionV1): WorkflowPreview {
    const blocks = workflowDefinitionInvocationBlocksV1(definition);
    const ordered = walkWorkflowBlocks(blocks, 'execution');
    const presentation = { ...definition, producerLabels: indexWorkflowProducerReferenceLabels(ordered) };
    const ordinals = listWorkflowBlockOrdinalsV1(blocks);
    const enclosing = indexEnclosingTrails(blocks);
    const details = new Map<string, WorkflowStepDetails>();
    for (const block of ordered) {
        if (details.has(block.id)) continue;
        const ordinal = ordinals.get(block.id);
        details.set(block.id, {
            blockId: block.id,
            kind: workflowBlockShownKind(block),
            kindLabel: workflowBlockKindLabel(workflowBlockShownKind(block)),
            title: workflowBlockCardName(block),
            ordinal: ordinal === undefined ? null : Number(ordinal),
            count: ordinals.size,
            sections: [
                ...ownSections(presentation, block),
                ...whenSection(presentation, block, enclosing.get(block.id) ?? []),
                ...failureSection(block),
                ...('pauseForReview' in block && block.pauseForReview ? [{
                    id: 'choices' as const, title: t('workflows.page.inspector.reviewTitle'),
                    rows: [{ label: t('workflows.page.inspector.reviewDescription'), value: '' }],
                }] : []),
            ],
        });
    }
    return { steps: ordered.map(block => block.id), details };
}
