import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import type { WorkflowActionValueReferenceV1 } from '@happier-dev/protocol/workflows/workflowLeafV1';
import type { WorkflowTriggerEventDeclarationV1 } from '@happier-dev/protocol/workflows/workflowTriggerEventReferenceV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowReferenceScope, WorkflowStepFailureReferenceV1, WorkflowTriggerEventIdentityV1 } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { parsePermissionIntentAlias } from '@happier-dev/agents/permissions';
import type { WorkflowResultField, WorkflowResultFieldType, WorkflowResultListItemType } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import { WorkflowLoopOutcomeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { humanizeIdentifier } from '@/components/settings/home/governance/homeFeatureLabels';
import { workflowProducerReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import { describeBrowserSize } from '@/components/browser/browserSizePresentation';
import { readWorkflowBrowserSizeV1, WORKFLOW_BROWSER_SIZE_INPUT_V1 } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';
import { t } from '@/text';
import { en } from '@/text/translations/en';
import { readOfflineTriggerEventName } from '@/components/workflows/triggers/readOfflineTriggerEventName';
import { resolveWorkflowInputTitle } from './workflowBuiltinInputPresentation';

export type WorkflowValueEventDeclaration = WorkflowTriggerEventDeclarationV1 & Readonly<{ title?: string }>;
export type WorkflowValuePresentationContext = Pick<WorkflowDefinitionV1, 'blocks'> & Readonly<{
    inputs?: WorkflowDefinitionV1['inputs'];
    triggerEvents?: readonly WorkflowValueEventDeclaration[];
    producerLabels?: ReadonlyMap<string, string>;
}>;

export const metricSeriesSeasonalityLabels = {
    none: 'workflows.condition.anomalyNoSeasonality',
    weekday: 'workflows.condition.anomalyWeekday',
    hour: 'workflows.condition.anomalyHour',
    weekday_hour: 'workflows.condition.anomalyWeekdayHour',
} as const;

/** The same human field name reads an Action row, a child input and a reference. */
export function formatWorkflowFieldLabel(name: string, title?: string): string {
    if (name === WORKFLOW_BROWSER_SIZE_INPUT_V1) return t('workflowSuites.sizes.size');
    if (Object.hasOwn(en.workflows.page.fields, name)) {
        return t(`workflows.page.fields.${name as keyof typeof en.workflows.page.fields}`);
    }
    // An extension's declared title is presentation metadata; preserve it.
    // Undeclared bindings still need a readable label while staying repairable.
    const label = (title ?? name).replace(/\s*\((?:json|string|number|boolean|object|array)\)\s*$/iu, '').trim()
        .replace(/([a-z\d])([A-Z])/gu, '$1 $2').replace(/[_\-.]+/gu, ' ');
    return label.length === 0 ? t('workflows.input.label') : label[0]!.toLocaleUpperCase() + label.slice(1);
}

export function formatWorkflowReferenceScopeLabel(scope: WorkflowReferenceScope): string {
    if (scope.kind === 'outer') return t('workflows.input.scopeOuter', { levels: scope.levels });
    if (scope.kind === 'item') return formatWorkflowFieldLabel(scope.loopBlockId);
    if (scope.kind === 'previous_iteration') return t('workflows.input.scopePreviousIteration');
    return t('workflows.input.scopeCurrent');
}

/** An explicit name comes from loaded event facts; null keeps an unread Event neutral.
 * Omitted names preserve the condition category caller's existing wording until it supplies its loaded title. */
export function formatWorkflowTriggerEventLabel(event: WorkflowTriggerEventIdentityV1, name?: string | null): string {
    if ('kind' in event) {
        return event.kind === 'action' ? humanizeIdentifier(`${event.phase}Action`) : t('workflows.triggers.kind.needsYou');
    }
    const title = name?.trim();
    if (title) return title;
    return name === undefined ? humanizeIdentifier(event.localId)
        : readOfflineTriggerEventName(event) ?? t(event.pluginId === SEP3415_MCP_EVENTS_PLUGIN_ID_V1
            ? 'workflows.events.mcpEvent' : 'automations.detail.runMeta.cause.pluginEvent');
}

/** A step's workspace field in words: its folder, or the project folder its checkout starts at. */
export function formatWorkflowWorkspaceFieldLabel(field: 'directory' | 'checkoutRootPath'): string {
    return field === 'directory' ? t('workflows.input.workspaceFolder') : t('workflows.workspace.projectCheckout');
}

/**
 * A reference read as words ("Workflow input files", "Check the build result ·
 * verdict", "Item value"): the one reading Step options sentences, container
 * headings and condition summaries share, so a reference is never worded two
 * ways.
 */
export function formatWorkflowValueReference(draft: WorkflowValuePresentationContext, reference: WorkflowActionValueReferenceV1, fieldName?: string): string {
    const blockLabel = (blockId: string) => (
        draft.producerLabels ? draft.producerLabels.get(blockId) : workflowProducerReferenceLabel(draft, blockId)
    ) ?? t('workflows.contentUnavailable');
    const withPath = (label: string, path: readonly (string | number)[] | undefined) => (
        path === undefined || path.length === 0 ? label : `${label} · ${path.map(part => typeof part === 'number' ? String(part) : formatWorkflowFieldLabel(part)).join(' · ')}`
    );
    // A step's name already names one step, so a result read from an enclosing list reads as that
    // step ("Gather changes · Issues", lab E1); only the previous round is another value of it. The
    // producer select still says each scope (its option subtitles), where the choice is made.
    const producerLabel = ({ blockId, scope }: Readonly<{ blockId: string; scope: WorkflowReferenceScope }>) => {
        if (scope.kind === 'item') {
            return `${blockLabel(blockId)} · ${blockLabel(scope.loopBlockId)} · ${formatWorkflowValueReference(draft, scope.index)}`;
        }
        return scope.kind === 'previous_iteration' ? `${blockLabel(blockId)} · ${formatWorkflowReferenceScopeLabel(scope)}` : blockLabel(blockId);
    };
    // A field reads as its step and field ("Check the fix · Fixed", lab E1); the whole result keeps its noun.
    const resultLabel = ({ producer, path }: Readonly<{ producer: Parameters<typeof producerLabel>[0]; path: readonly (string | number)[] }>) => (
        path.length === 0 ? t('workflows.input.previousResult', { block: producerLabel(producer) }) : withPath(producerLabel(producer), path)
    );
    switch (reference.kind) {
        case 'origin_session_id':
            return t('workflows.page.inspector.originSession');
        case 'literal':
            return formatWorkflowExecutionLiteral(reference.value, fieldName) ?? formatWorkflowLiteralValue(reference.value);
        case 'input': {
            const input = draft.inputs?.find(candidate => candidate.name === reference.name);
            const name = input ? resolveWorkflowInputTitle(input) : formatWorkflowFieldLabel(reference.name);
            return withPath(t('workflows.input.workflowInput', { name }), reference.path);
        }
        case 'trigger_event': {
            const declaration = draft.triggerEvents?.find(candidate => sameStrictJsonValue(candidate.event, reference.event));
            return withPath(formatWorkflowTriggerEventLabel(reference.event, declaration?.title ?? null), reference.path);
        }
        case 'result':
            return resultLabel(reference);
        case 'loop_trailing_count':
            return t('workflows.input.trailingCount', {
                source: resultLabel(reference),
                value: formatWorkflowLiteralValue(reference.equals),
            });
        case 'step_failure':
            return `${t('workflows.input.failedStep')} · ${formatWorkflowStepFailureField(reference.field)}`;
        case 'session':
            return withPath(`${t('workflows.events.session')} · ${producerLabel(reference.producer)}`,
                reference.field === undefined ? [] : [reference.field]);
        case 'workspace':
            return `${t('workflows.workspace.title')} · ${producerLabel(reference.producer)} · ${formatWorkflowWorkspaceFieldLabel(reference.field)}`;
        case 'item':
            return withPath(t(`workflows.input.itemField.${reference.field}`), reference.path);
        case 'iteration':
            return t(`workflows.input.iterationField.${reference.field}`);
        case 'session_context': {
            const label = t('workflows.input.sessionContext', { turns: reference.recentTurns });
            return reference.session ? `${label} · ${formatWorkflowValueReference(draft, reference.session)}` : label;
        }
        case 'session_context_field':
            switch (reference.field) {
                case 'usage.tokensUsed': return t('workflows.input.tokensUsed');
                case 'goal.tokenBudget': return t('workflows.input.goalTokenBudget');
                case 'goal.currentRevision':
                case 'goal.revision': return t('workflows.input.goalRevision');
            }
        default:
            return t('workflows.input.unavailableValue');
    }
}

export function formatWorkflowStepFailureField(field: WorkflowStepFailureReferenceV1['field']): string {
    return t(field === 'errorCode' ? 'workflows.input.failureErrorCode' : 'workflows.input.failureCause');
}

/**
 * A declared execution field's literal in words ("A background run", "Read-only"),
 * or null when the value carries no execution meaning. Only a declared Action field
 * gives a literal that meaning; an arbitrary authored string or object keeps its own value.
 * This wins over an Action spec's static option labels, which may be the wire value itself.
 */
export function formatWorkflowExecutionLiteral(value: JsonValue, fieldName: string | undefined): string | null {
    if (fieldName === 'target' && value !== null && typeof value === 'object'
        && !Array.isArray(value) && Object.keys(value).length === 1
        && Reflect.get(value, 'kind') === 'detached') return t('workflows.page.sections.aBackgroundRun');
    if (fieldName === 'permissionMode' && typeof value === 'string') {
        const mode = parsePermissionIntentAlias(value);
        if (mode === 'read-only') return t('executionRuns.newRun.permissionModes.readOnly');
        if (mode === 'default') return t('executionRuns.newRun.permissionModes.default');
    }
    if (fieldName === WORKFLOW_BROWSER_SIZE_INPUT_V1) {
        const size = readWorkflowBrowserSizeV1(value);
        if (size !== undefined) return describeBrowserSize(size).name;
    }
    return null;
}

/** How a loop ended, in words; null for anything else. */
export function formatWorkflowLoopOutcome(value: JsonValue): string | null {
    const outcome = WorkflowLoopOutcomeV1Schema.safeParse(value);
    if (!outcome.success) return null;
    switch (outcome.data.kind) {
        case 'stop_condition': return outcome.data.arm === undefined ? t('workflows.input.stopCondition')
            : t('workflows.input.stopConditionArm', { arm: outcome.data.arm + 1 });
        case 'exhausted': return t('workflows.input.roundLimit', { rounds: outcome.data.rounds });
        case 'decision': return `${t('workflows.input.decision')} · ${outcome.data.value}${outcome.data.reason ? ` · ${outcome.data.reason}` : ''}`;
        case 'time_limit': return t('experiments.endTime');
    }
}

/** Literal data is readable too; typed loop outcomes never leak their wire objects. */
function formatWorkflowLiteralValue(value: JsonValue): string {
    const outcome = formatWorkflowLoopOutcome(value);
    if (outcome !== null) return outcome;
    if (typeof value === 'string') return `“${value}”`;
    if (typeof value === 'boolean') return t(value ? 'common.yes' : 'common.no');
    if (value === null) return t('workflows.page.inspector.none');
    if (typeof value === 'number') return String(value);
    if (Array.isArray(value)) return value.length === 0 ? t('workflows.page.inspector.none') : value.map(formatWorkflowLiteralValue).join(', ');
    const entries = Object.entries(value);
    return entries.length === 0 ? t('workflows.page.inspector.none')
        : entries.map(([name, nested]) => `${formatWorkflowFieldLabel(name)}: ${formatWorkflowLiteralValue(nested)}`).join('; ');
}

export const WORKFLOW_RESULT_FIELD_TYPE_LABEL_KEY = {
  boolean: 'typeBoolean',
  text: 'typeText',
  number: 'typeNumber',
  choice: 'typeChoice',
  list: 'typeList',
} as const satisfies Record<WorkflowResultFieldType, string>;
const ITEMS_LABEL_KEY = {
  text: 'itemsText',
  number: 'itemsNumber',
  boolean: 'itemsBoolean',
} as const satisfies Record<WorkflowResultListItemType, string>;

export function workflowResultFieldText(key: string, params?: Record<string, string | number>): string {
  // The key is chosen at runtime from one known group; `t`'s per-key parameter typing cannot follow it.
  const translate = t as unknown as (key: string, params?: Record<string, string | number>) => string;
  return translate(`workflows.page.inspector.resultFields.${key}`, params);
}

/** "Yes/No", "Choice", "List of text": the type a field returns, in words. */
export function formatWorkflowResultFieldType(
  field: WorkflowResultField,
): string {
  return field.type === 'list'
    ? workflowResultFieldText('listOf', { items: workflowResultFieldText(ITEMS_LABEL_KEY[field.itemType ?? 'text']) })
    : workflowResultFieldText(WORKFLOW_RESULT_FIELD_TYPE_LABEL_KEY[field.type]);
}
