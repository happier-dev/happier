import type { WorkflowValidationIssue } from '@happier-dev/protocol/workflows/workflowV1';

import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { isWorkflowConversationAgentIssueV1 } from '@happier-dev/protocol/workflows/workflowValidationIssueV1';
import { collectWorkflowConditionValueReferences, WorkflowConditionSchema, WorkflowValueReferenceSchema, type WorkflowCondition, type WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { findWorkflowBlock, findWorkflowBlockListRef, workflowListOwnerId } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { resolveWorkflowIssueBlockId, workflowDefaultsChooseAgent } from '@/sync/domains/workflows/workflowAuthoring';
import { workflowBlockCardName } from '@/sync/domains/workflows/workflowBlockLabel';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';
import { localizeBuiltinInputFieldTitle } from '@/text/builtinInputPrompts';

import { formatWorkflowComparisonMismatch } from '../presentation/workflowConditionPresentation';
import { formatWorkflowFieldLabel } from '../presentation/workflowValuePresentation';
import { resolveWorkflowConditionValueFacts } from './workflowConditionValueOptions';
import type { WorkflowSettingsPart } from './workflowSettingsReveal';

/** An inherited Agent choice is repaired once in Defaults, even when several steps need it. */
export function isWorkflowDefaultAgentIssue(
    issue: Pick<WorkflowValidationIssue, 'code' | 'path'>,
    draft: Pick<WorkflowEditorDraft, 'defaults'>,
): boolean {
    return issue.code === 'target_unavailable' && issue.path.endsWith('/execution/agentTarget')
        && !workflowDefaultsChooseAgent(draft.defaults);
}

/** Where Workflow settings repairs an issue that belongs to no step; `null` when a step or the page itself does. */
export function readWorkflowIssueSettingsPart(
    issue: Pick<WorkflowValidationIssue, 'code' | 'path'>,
    draft: Pick<WorkflowEditorDraft, 'defaults'>,
): WorkflowSettingsPart | null {
    if (isWorkflowDefaultAgentIssue(issue, draft)) return 'agent';
    switch (issue.path.split('/').find((segment) => segment.length > 0)) {
        case 'inputs': return 'inputs';
        case 'defaults': return 'defaults';
        case 'roles': return 'roles';
        case 'finalOutput': return 'reports';
        default: return null;
    }
}

/**
 * One validation issue as a person reads it: the thing to fix, named (DESIGN-4 P3). An empty
 * prompt says to write it; a field that is missing or not valid says which field; every other
 * issue keeps its code's sentence. The document, the import review and the Flow pane all word an
 * issue here, so one issue is never worded two ways.
 */
export function formatWorkflowIssueText(
    issue: Pick<WorkflowValidationIssue, 'code' | 'path'> & Partial<Pick<WorkflowValidationIssue, 'blockId'>>,
    /** The draft the issue's path walks, so a Wait for you's empty prompt reads as its own question. */
    draft?: WorkflowEditorDraft,
): string {
    const segments = issue.path.split('/').filter((segment) => segment.length > 0);
    const last = segments.at(-1);
    if (issue.code === 'target_unavailable' && draft !== undefined && segments.includes('input')) {
        const blockId = resolveWorkflowIssueBlockId(draft, issue);
        if (blockId !== null && findWorkflowBlock(draft, blockId)?.kind === 'action') {
            return t('workflows.problem.preExecution.actionUnavailable');
        }
    }
    if (isWorkflowConversationAgentIssueV1(issue)) {
        const blockId = draft === undefined ? issue.blockId : resolveWorkflowIssueBlockId(draft, issue);
        const block = draft === undefined || blockId == null ? null : findWorkflowBlock(draft, blockId);
        return t('workflows.issue.conversationAgentDiffers', { step: block === null ? blockId ?? '' : workflowBlockCardName(block) });
    }
    if (draft !== undefined && issue.code === 'missing_required_input' && last === 'event') {
        const [reference] = readDraftReferences(draft, issue.path.slice(0, -'/event'.length));
        if (reference?.kind === 'trigger_event' && reference.path.length > 0) {
            const field = reference.path.map(segment => formatWorkflowFieldLabel(String(segment))).join(' · ');
            return t('workflows.issue.triggerFieldMissing', { field });
        }
    }
    const goneInput = draft === undefined ? null : readGoneInput(draft, issue);
    if (goneInput !== null) return t('workflows.issue.inputGone', { input: goneInput });
    // The whole list is refused only while it is empty: a workflow has at least one step.
    if (issue.code === 'invalid_input' && segments.length === 1 && last === 'blocks') return t('workflows.editor.stepsRequired');
    if (issue.code === 'invalid_input' || issue.code === 'missing_required_input') {
        if (last === 'text' && segments.at(-2) === 'document') {
            const blockId = draft === undefined ? null : resolveWorkflowIssueBlockId(draft, issue);
            const block = blockId === null || draft === undefined ? null : findWorkflowBlock(draft, blockId);
            return t(block?.kind === 'wait' ? 'workflows.issue.emptyWaitPrompt' : 'workflows.issue.emptyPrompt');
        }
        // The field's own name: an input's key, else the nearest segment that names rather than places.
        const inputAt = segments.lastIndexOf('input');
        const inputKey = inputAt >= 0 ? segments[inputAt + 1] : undefined;
        // A workflow input's own default names the input ("Rounds needs a valid value").
        const workflowInput = segments[0] === 'inputs' ? draft?.inputs[Number(segments[1])]?.name : undefined;
        const field = workflowInput ?? (inputKey !== undefined && !/^\d+$/u.test(inputKey) ? inputKey
            : [...segments].reverse().find((segment) => !/^\d+$/u.test(segment) && !STRUCTURAL_SEGMENTS.has(segment)));
        if (field !== undefined) {
            const label = inputKey === undefined && last === 'timeoutMs'
                ? t('workflows.editor.timeoutTitle')
                : formatWorkflowFieldLabel(field, inputKey === undefined ? undefined : readActionFieldTitle(draft, issue, field));
            return issue.code === 'missing_required_input'
                ? t('workflows.issue.fieldMissing', { field: label })
                : t('workflows.issue.fieldInvalid', { field: label });
        }
    }
    const mismatch = draft !== undefined && issue.code === 'invalid_condition' ? readComparisonMismatch(draft, issue) : null;
    if (mismatch !== null) return mismatch;
    const gone = draft !== undefined && issue.code === 'missing_reference' ? readGoneResultField(draft, issue.path) : null;
    if (gone !== null) return t('workflows.issue.fieldGone', gone);
    if (draft !== undefined && (issue.code === 'invalid_reference_scope' || issue.code === 'missing_reference')) {
        const inputSlot = /\/input\/(0|[1-9]\d*)\/producer\/(?:blockId|scope)$/u.exec(issue.path)?.[1];
        const consumerId = inputSlot === undefined ? null : resolveWorkflowIssueBlockId(draft, issue);
        const consumer = consumerId === null ? null : findWorkflowBlock(draft, consumerId);
        if (consumer?.kind === 'step') {
            const reference = consumer.input[Number(inputSlot)];
            if (reference?.kind !== 'result') return t(`workflows.issue.${issue.code}`);
            let list = findWorkflowBlockListRef(draft, reference.producer.blockId);
            while (list !== null && list.kind !== 'loopBody') {
                const ownerId = workflowListOwnerId(list);
                list = ownerId === undefined ? null : findWorkflowBlockListRef(draft, ownerId);
            }
            const repeat = list?.kind === 'loopBody' ? findWorkflowBlock(draft, list.loopId) : null;
            if (repeat?.kind === 'loop' && findWorkflowBlock({ blocks: repeat.body }, consumer.id) === null) {
                const source = findWorkflowBlock(draft, reference.producer.blockId);
                if (source !== null) return t('workflows.issue.resultInsideRepeat', {
                    step: workflowBlockCardName(source), repeat: workflowBlockCardName(repeat),
                });
            }
        }
    }
    return t(`workflows.issue.${issue.code}`);
}

/** An Action's field as its own row names it, in the person's language. */
function readActionFieldTitle(draft: WorkflowEditorDraft | undefined, issue: Parameters<typeof resolveWorkflowIssueBlockId>[1], field: string): string | undefined {
    const blockId = draft === undefined ? null : resolveWorkflowIssueBlockId(draft, issue);
    const block = draft === undefined || blockId === null ? null : findWorkflowBlock(draft, blockId);
    const title = block?.kind !== 'action' ? undefined
        : findActionSpec(block.actionId)?.inputHints?.fields.find(({ path }) => path === field)?.title;
    return title === undefined ? undefined : localizeBuiltinInputFieldTitle(title);
}

/** What the draft holds where an issue's path points. */
function readDraftValue(draft: WorkflowEditorDraft, path: string): unknown {
    let value: unknown = draft;
    for (const segment of path.split('/').slice(1)) {
        value = Object(value)[segment.replace(/~1/gu, '/').replace(/~0/gu, '~')];
        // A step takes what it doesn't choose itself from Defaults.
        if (segment === 'execution') value = { ...draft.defaults, ...Object(value) };
    }
    return value;
}

/** The values read where an issue's path points: the one value there, or every value its condition compares. */
function readDraftReferences(draft: WorkflowEditorDraft, path: string): readonly WorkflowValueReference[] {
    const value = readDraftValue(draft, path);
    const reference = WorkflowValueReferenceSchema.safeParse(value).data;
    if (reference !== undefined) return [reference];
    const condition = WorkflowConditionSchema.safeParse(value).data;
    return condition === undefined ? [] : collectWorkflowConditionValueReferences(condition);
}

/** Why the condition at the issue's path cannot be compared, when its values no longer fit each other's type. */
function readComparisonMismatch(draft: WorkflowEditorDraft, issue: Parameters<typeof resolveWorkflowIssueBlockId>[1]): string | null {
    const blockId = resolveWorkflowIssueBlockId(draft, issue);
    const consumer = blockId === null ? undefined : { blockId, continuation: issue.path.includes('/stopWhen') };
    const read = (condition: WorkflowCondition): string | null => {
        switch (condition.kind) {
            case 'compare': return formatWorkflowComparisonMismatch(draft, condition,
                reference => resolveWorkflowConditionValueFacts(draft, reference, undefined, consumer));
            case 'not': return read(condition.condition);
            case 'all':
            case 'any':
                for (const child of condition.conditions) {
                    const text = read(child);
                    if (text !== null) return text;
                }
                return null;
            default: return null;
        }
    };
    const condition = WorkflowConditionSchema.safeParse(readDraftValue(draft, issue.path)).data;
    return condition === undefined ? null : read(condition);
}

/** The workflow input still read where the issue points, after its declaration was removed. */
function readGoneInput(draft: WorkflowEditorDraft, issue: Pick<WorkflowValidationIssue, 'code' | 'path'>): string | null {
    // A Repeat's own limits report a removed input as an invalid value.
    if (issue.code !== 'missing_reference' && issue.code !== 'invalid_input') return null;
    for (const reference of readDraftReferences(draft, issue.path.replace(/\/name$/u, ''))) {
        if (reference.kind === 'input' && !draft.inputs.some(({ name }) => name === reference.name)) return formatWorkflowFieldLabel(reference.name);
    }
    return null;
}

/** The field a value reads from a step that still exists but no longer returns it: the issue's path ends at that field. */
function readGoneResultField(draft: WorkflowEditorDraft, path: string): Readonly<{ field: string; step: string }> | null {
    const [, at, index] = /^(.*)\/path\/(\d+)$/u.exec(path) ?? [];
    if (at === undefined || index === undefined) return null;
    const [reference] = readDraftReferences(draft, at);
    if (reference?.kind !== 'result') return null;
    const source = findWorkflowBlock(draft, reference.producer.blockId);
    const field = reference.path[Number(index)];
    return source === null || field === undefined ? null
        : { field: formatWorkflowFieldLabel(String(field)), step: workflowBlockCardName(source) };
}

/** Path segments that place a field rather than name it. */
const STRUCTURAL_SEGMENTS: ReadonlySet<string> = new Set([
    'blocks', 'branches', 'body', 'then', 'otherwise', 'input', 'inputs', 'repetition', 'evaluator', 'execution',
    'when', 'onlyWhen', 'stopWhen',
]);

/**
 * A typed card's issues by field ("message" → "Message is required."), so the offending row is
 * marked where it is, not only counted in the header (DESIGN-6 P3). The first issue per field wins.
 */
export function collectWorkflowFieldIssueTexts(
    issues: readonly Pick<WorkflowValidationIssue, 'code' | 'path'>[],
    draft?: WorkflowEditorDraft,
): Readonly<Record<string, string>> {
    const byField: Record<string, string> = {};
    for (const issue of issues) {
        const segments = issue.path.split('/').filter((segment) => segment.length > 0);
        const at = segments.lastIndexOf('input');
        const field = at >= 0 ? segments[at + 1] : undefined;
        if (field === undefined || byField[field] !== undefined) continue;
        byField[field] = formatWorkflowIssueText(issue, draft);
    }
    return byField;
}
