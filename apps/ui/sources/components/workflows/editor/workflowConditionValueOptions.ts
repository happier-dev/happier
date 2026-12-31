import { WORKFLOW_SESSION_CONTEXT_FIELD_TYPES_V1 } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { declaresWorkflowReadingReportV1, WORKFLOW_READING_RESULT_FIELD_V1 } from '@happier-dev/protocol/workflows/workflowReportDeclarationV1';
import { WORKFLOW_STEP_FAILURE_FIELDS, type WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { findWorkflowBlock, findWorkflowStepFailureOwnerId, getWorkflowDraftBlockIndex, readWorkflowAuthoredComparisonField, resolveWorkflowDraftResultPathTarget, rewriteWorkflowBlockReferences } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { listWorkflowBlockOrdinalsV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';
import {
  projectWorkflowBlockResultFields,
  type WorkflowResultField,
} from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import { canWorkflowBlockProduceWorkspaceV1, workflowDefinitionInvocationBlocksV1, type WorkflowBlock, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { collectWorkflowTriggerEventReferencesV1, readWorkflowTriggerEventValueV1, type WorkflowTriggerEventValueV1 } from '@happier-dev/protocol/workflows/workflowTriggerEventReferenceV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/publicTypes';
import { resolveAutomationEventFilterScalarLeafV1 } from '@happier-dev/protocol/automations/automationEventV1';

import { listWorkflowProducerOptions, resolveWorkflowItemsReference, resolveWorkflowReferenceScopeFacts, type WorkflowProducerOption, type WorkflowReferenceConsumer, type WorkflowReferenceConsumerTarget } from '@/sync/domains/workflows/workflowAuthoring';
import { workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import type { WorkflowConditionValueFacts } from '../presentation/workflowConditionRules';
import { formatWorkflowFieldLabel, formatWorkflowReferenceScopeLabel, formatWorkflowResultFieldType, formatWorkflowStepFailureField, formatWorkflowTriggerEventLabel, formatWorkflowWorkspaceFieldLabel, workflowResultFieldText, type WorkflowValueEventDeclaration } from '../presentation/workflowValuePresentation';
import { resolveWorkflowInputTitle } from '../presentation/workflowBuiltinInputPresentation';

export type WorkflowConditionValueOption = Readonly<{
  id: string;
  title: string;
  /** Where the value comes from: the producing step's label for a result, otherwise its group. */
  category: string;
  /** Its heading in the one value list (Insert, '@', conditions): Inputs, Step results, Workspace, … */
  group: string;
  /** The value's type in words, on the option's right. */
  typeLabel: string | null;
  reference: WorkflowValueReference;
  facts: WorkflowConditionValueFacts;
  /** Choosing it opens the path field beside the picker, for a value nothing declares. */
  opensPath?: boolean;
  mayNotHaveRun?: true;
  unavailableReason?: WorkflowProducerOption['unavailableReason'];
}>;

/** One translation of the producer owner's disabled reason for every variable picker. */
export function formatWorkflowValueUnavailableReason(reason: NonNullable<WorkflowConditionValueOption['unavailableReason']>): string {
  switch (reason) {
    case 'runs_later': return t('workflows.input.scopeRunsLater');
    case 'another_lane': return t('workflows.input.scopeAnotherLane');
    case 'another_scope': return t('workflows.input.scopeUnavailable');
  }
}

const UNKNOWN: WorkflowConditionValueFacts = { type: 'unknown' };
const TEXT: WorkflowConditionValueFacts = { type: 'text' };
const NUMBER: WorkflowConditionValueFacts = { type: 'number' };

export type WorkflowValueContext = Readonly<{ triggerEvents?: readonly WorkflowValueEventDeclaration[] }>;

type EventFieldEntry = Readonly<{ path: string[]; schema: PluginJsonSchemaV2 }>;
type IndexedEventField = EventFieldEntry & Readonly<{ scalar: boolean }>;
type IndexedEventFields = Readonly<{
  fields: readonly IndexedEventField[];
  scalarFieldsByPathKey: ReadonlyMap<string, EventFieldEntry>;
}>;
const EMPTY_INDEXED_EVENT_FIELDS: IndexedEventFields = { fields: [], scalarFieldsByPathKey: new Map() };
const eventFieldsByPayloadSchema = new WeakMap<PluginJsonSchemaV2, IndexedEventFields>();

function encodePathKey(path: readonly (string | number)[]): string {
  let key = "";
  for (let i = 0; i < path.length; i += 1) {
    const raw = path[i]!;
    const segment = typeof raw === "number" ? String(raw) : raw;
    key += `${typeof raw === "number" ? "n" : "s"}${segment.length}:${segment}|`;
  }
  return key;
}

/** The Event schema owner decides which authored paths exist and which can also be used as scalars. */
function indexEventFields(payloadSchema: PluginJsonSchemaV2 | null): IndexedEventFields {
  if (payloadSchema === null) return EMPTY_INDEXED_EVENT_FIELDS;
  const cached = eventFieldsByPayloadSchema.get(payloadSchema);
  if (cached !== undefined) return cached;
  const fields = new Map<string, EventFieldEntry>();
  const visit = (schema: PluginJsonSchemaV2, path: string[]): void => {
    if (path.length > 0) fields.set(encodePathKey(path), { path, schema });
    const props = schema.properties;
    if (props !== undefined) {
      for (const [key, child] of Object.entries(props)) visit(child, [...path, key]);
    }
    if (schema.allOf !== undefined) for (const branch of schema.allOf) visit(branch, path);
    if (schema.anyOf !== undefined) for (const branch of schema.anyOf) visit(branch, path);
    if (schema.oneOf !== undefined) for (const branch of schema.oneOf) visit(branch, path);
  };
  visit(payloadSchema, []);
  const indexedFields: IndexedEventField[] = [];
  const scalarFieldsByPathKey = new Map<string, EventFieldEntry>();
  for (const [key, field] of fields) {
    const resolution = resolveAutomationEventFilterScalarLeafV1(payloadSchema,
      '/' + field.path.map(segment => segment.replace(/~/g, '~0').replace(/\//g, '~1')).join('/'));
    if (resolution.kind === 'notDeclared') continue;
    const scalar = resolution.kind === 'declared';
    indexedFields.push({ ...field, scalar });
    if (scalar) scalarFieldsByPathKey.set(key, field);
  }
  const indexed: IndexedEventFields = { fields: indexedFields, scalarFieldsByPathKey };
  eventFieldsByPayloadSchema.set(payloadSchema, indexed);
  return indexed;
}

export function listWorkflowEventPayloadFields(
  payloadSchema: PluginJsonSchemaV2 | null,
  allowStructuredTriggerEvent = false,
) {
  return indexEventFields(payloadSchema).fields.flatMap(field => {
    if (!field.scalar && !allowStructuredTriggerEvent) return [];
    const facts = field.scalar ? eventFieldFacts(field.schema) : UNKNOWN;
    return [{
      path: field.path,
      title: field.schema.title ?? field.path.map(part => formatWorkflowFieldLabel(part)).join(' · '),
      facts,
      typeLabel: typeLabelFor(facts),
    }];
  });
}

function eventFieldFacts(schema: PluginJsonSchemaV2): WorkflowConditionValueFacts {
  const choices = schema.enum ?? (typeof schema.const === 'string' ? [schema.const] : undefined);
  if (choices?.every((value): value is string => typeof value === 'string')) return { type: 'choice', choices };
  return schema.type === 'string' ? TEXT : schema.type === 'number' || schema.type === 'integer' ? NUMBER
    : schema.type === 'boolean' ? { type: 'boolean' } : UNKNOWN;
}

function factsForInput(
  input: WorkflowEditorDraft['inputs'][number],
): WorkflowConditionValueFacts {
  if (input.enum !== undefined)
    return {
      type: 'choice',
      choices: input.enum.filter(
        (value): value is string => typeof value === 'string',
      ),
    };
  return input.valueType === 'boolean'
    ? { type: 'boolean' }
    : input.valueType === 'number'
      ? NUMBER
      : input.valueType === 'string'
        ? TEXT
        : UNKNOWN;
}

function factsForField(
  field: Pick<WorkflowResultField, 'type' | 'choices'>,
): WorkflowConditionValueFacts {
  return field.type === 'choice'
    ? { type: 'choice', choices: field.choices ?? [] }
    : { type: field.type };
}

function factsForWholeResult(
  result: ReturnType<typeof projectWorkflowBlockResultFields>,
  blockKind: WorkflowBlock['kind'] | undefined,
): WorkflowConditionValueFacts {
  if (blockKind === 'loop' || blockKind === 'parallel') return { type: 'list' };
  if (result === null || result.valuePath.length > 0) return UNKNOWN;
  return factsForResultAnswer(result);
}

function factsForResultAnswer(result: NonNullable<ReturnType<typeof projectWorkflowBlockResultFields>>): WorkflowConditionValueFacts {
  if (result.kind === 'text') return TEXT;
  if (result.kind === 'decision') return { type: 'choice', choices: result.decisions };
  return UNKNOWN;
}

function resultFieldsOf(draft: WorkflowEditorDraft, blockId: string) {
  const block = findWorkflowBlock(draft, blockId);
  return block === null ? null : projectWorkflowBlockResultFields(block);
}

function factsForItem(draft: WorkflowEditorDraft, source: WorkflowValueReference | undefined): WorkflowConditionValueFacts {
  if (source?.kind === 'literal' && Array.isArray(source.value) && source.value.length > 0) {
    const [item] = source.value;
    if (source.value.every(value => typeof value === typeof item)) {
      return resolveWorkflowConditionValueFacts(draft, { kind: 'literal', value: item! });
    }
  }
  if (source?.kind === 'result') {
    const target = resolveWorkflowDraftResultPathTarget(draft, source.producer.blockId, source.path);
    const field = readWorkflowAuthoredComparisonField(source, target ?? undefined);
    if (field?.type === 'list' && field.itemType !== undefined) return { type: field.itemType };
  }
  return UNKNOWN;
}

/** The authored type of a value. Conditions allow every test for an unknown type. */
export function resolveWorkflowConditionValueFacts(
  draft: WorkflowEditorDraft,
  reference: WorkflowValueReference,
  context?: WorkflowValueContext,
  consumer?: WorkflowReferenceConsumer & Readonly<{ blockId: WorkflowReferenceConsumerTarget }>,
): WorkflowConditionValueFacts {
  switch (reference.kind) {
    case 'literal':
      return typeof reference.value === 'boolean'
        ? { type: 'boolean' }
        : typeof reference.value === 'number'
          ? NUMBER
          : typeof reference.value === 'string'
            ? TEXT
            : UNKNOWN;
    case 'input': {
      if (reference.path !== undefined && reference.path.length > 0)
        return UNKNOWN;
      const input = draft.inputs.find(
        (candidate) => candidate.name === reference.name,
      );
      return input === undefined ? UNKNOWN : factsForInput(input);
    }
    case 'loop_trailing_count': {
      const field = readWorkflowAuthoredComparisonField(reference);
      return field === undefined ? UNKNOWN : factsForField(field);
    }
    case 'result': {
      const target = resolveWorkflowDraftResultPathTarget(draft, reference.producer.blockId, reference.path);
      if (!target) return UNKNOWN;
      const { block, pathIndex } = target;
      const projection = projectWorkflowBlockResultFields(block);
      if (pathIndex === reference.path.length) return factsForWholeResult(projection, block.kind);
      const field = readWorkflowAuthoredComparisonField(reference, target, projection);
      if (field !== undefined) return factsForField(field);
      return projection !== null && sameStrictJsonValue(reference.path.slice(pathIndex), projection.valuePath)
        ? factsForResultAnswer(projection) : UNKNOWN;
    }
    case 'session_context_field':
      return WORKFLOW_SESSION_CONTEXT_FIELD_TYPES_V1[reference.field] === 'string' ? TEXT : NUMBER;
    case 'step_failure':
      return reference.field === 'errorCode' ? TEXT : UNKNOWN;
    case 'workspace':
      return TEXT;
    case 'trigger_event': {
      const triggerEvents = context?.triggerEvents;
      if (triggerEvents === undefined) return UNKNOWN;
      const targetKey = encodePathKey(reference.path);
      for (const candidate of triggerEvents) {
        if (!sameStrictJsonValue(candidate.event, reference.event)) continue;
        const field = indexEventFields(candidate.payloadSchema).scalarFieldsByPathKey.get(targetKey);
        if (field !== undefined) return eventFieldFacts(field.schema);
      }
      return UNKNOWN;
    }
    case 'iteration':
      return reference.field === 'stopReason' ? TEXT : NUMBER;
    case 'item':
      if (reference.field !== 'value') return NUMBER;
      return consumer === undefined ? UNKNOWN
        : factsForItem(draft, resolveWorkflowItemsReference(draft, consumer.blockId, consumer));
    default:
      return UNKNOWN;
  }
}

/** Whether the definition says this value is a list or a set of named fields, which no one-value field can take. */
export function workflowValueHoldsSeveral(draft: WorkflowEditorDraft, reference: WorkflowValueReference): boolean {
  if (resolveWorkflowConditionValueFacts(draft, reference).type === 'list') return true;
  if (reference.kind !== 'result') return false;
  const target = resolveWorkflowDraftResultPathTarget(draft, reference.producer.blockId, reference.path);
  if (!target || target.pathIndex !== reference.path.length) return false;
  const { block } = target;
  const contract = block.kind === 'code' ? block.output : block.kind === 'step' || block.kind === 'wait' ? block.result : undefined;
  if (contract?.kind === 'json' && (contract.schema.type === 'array' || contract.schema.type === 'object')) return true;
  const projection = projectWorkflowBlockResultFields(block);
  return projection !== null && (projection.kind === 'fields' || projection.valuePath.length > 0);
}

function typeLabelFor(facts: WorkflowConditionValueFacts): string | null {
  switch (facts.type) {
    case 'boolean':
      return t('workflows.page.inspector.resultFields.typeBoolean');
    case 'number':
      return t('workflows.page.inspector.resultFields.typeNumber');
    case 'text':
      return t('workflows.page.inspector.resultFields.typeText');
    case 'choice':
      return t('workflows.page.inspector.resultFields.typeChoice');
    case 'list':
      return t('workflows.page.inspector.resultFields.typeList');
    case 'unknown':
      return null;
  }
}

const ITEM_FIELDS = ['value', 'index', 'position', 'count'] as const;
const ITERATION_FIELDS = ['index', 'position', 'count', 'stopReason'] as const;

/**
 * Every value this block can test, one list grouped by where it comes from. The reference's kind,
 * producer and field are this list's concern; the person only ever picks a value by name.
 */
export function listWorkflowConditionValueOptions(
  draft: WorkflowEditorDraft,
  consumerBlockId: WorkflowReferenceConsumerTarget,
  consumer?: WorkflowReferenceConsumer,
  presentation?: Readonly<{
    includeUnavailable?: boolean;
    includeAuthoredItemResults?: boolean;
    allowStructuredTriggerEvent?: boolean;
    recordedTriggerEvents?: Readonly<{ definition: WorkflowDefinitionV1; values: readonly WorkflowTriggerEventValueV1[] }>;
  }> & WorkflowValueContext,
): readonly WorkflowConditionValueOption[] {
  // One list, one order (WF-REDESIGN-1116 g): inputs, earlier results, this item and round,
  // workspace, then what this block cannot read yet.
  const inputs: WorkflowConditionValueOption[] = [];
  const events: WorkflowConditionValueOption[] = [];
  const results: WorkflowConditionValueOption[] = [];
  const failure: WorkflowConditionValueOption[] = [];
  const loop: WorkflowConditionValueOption[] = [];
  const workspace: WorkflowConditionValueOption[] = [];
  const unavailable: WorkflowConditionValueOption[] = [];
  const { blocksById } = getWorkflowDraftBlockIndex(draft);
  const pushWithFacts = (
    into: WorkflowConditionValueOption[],
    group: string,
    category: string,
    title: string,
    reference: WorkflowValueReference,
    facts: WorkflowConditionValueFacts,
    typeLabelOverride?: string,
    mayNotHaveRun?: true,
  ): void => {
    into.push({
      id: JSON.stringify(reference),
      title,
      category,
      group,
      reference,
      facts,
      typeLabel: typeLabelOverride ?? typeLabelFor(facts),
      ...(mayNotHaveRun === true ? { mayNotHaveRun } : {}),
    });
  };
  const push = (
    into: WorkflowConditionValueOption[],
    group: string,
    category: string,
    title: string,
    reference: WorkflowValueReference,
    typeLabelOverride?: string,
  ): void => {
    pushWithFacts(
      into,
      group,
      category,
      title,
      reference,
      resolveWorkflowConditionValueFacts(draft, reference, presentation, { blockId: consumerBlockId, ...consumer }),
      typeLabelOverride,
    );
  };
  const stepResults = t('workflows.input.stepResults');
  const eventIds = new Set<string>();
  const pushEvent = (reference: Extract<WorkflowValueReference, { kind: 'trigger_event' }>, title: string,
    facts: WorkflowConditionValueFacts, typeLabel: string | null, eventTitle?: string): void => {
    const id = JSON.stringify(reference);
    if (eventIds.has(id)) return;
    eventIds.add(id);
    events.push({ id, title, category: formatWorkflowTriggerEventLabel(reference.event, eventTitle ?? null),
      group: t('workflows.tabs.events'), reference, facts, typeLabel });
  };
  const recordedEvents = presentation?.recordedTriggerEvents;
  if (recordedEvents !== undefined) {
    // Accepted values retain exact qualified references, not the current trigger's payload schema.
    for (const reference of collectWorkflowTriggerEventReferencesV1(recordedEvents.definition)) {
      if (readWorkflowTriggerEventValueV1(recordedEvents.values, reference) === undefined) continue;
      pushEvent(reference, reference.path.map(part => formatWorkflowFieldLabel(String(part))).join(' · '), UNKNOWN, null);
    }
  } else {
    for (const declaration of presentation?.triggerEvents ?? []) {
      for (const field of listWorkflowEventPayloadFields(declaration.payloadSchema, presentation?.allowStructuredTriggerEvent)) {
        pushEvent({ kind: 'trigger_event', event: declaration.event, path: field.path }, field.title, field.facts, field.typeLabel, declaration.title);
      }
    }
  }
  const producers = listWorkflowProducerOptions(
    draft,
    consumerBlockId,
    consumer,
    presentation,
  );
  // Two blocks can share a label ("Agent step"): the number the document shows them under tells them apart.
  const ordinals = listWorkflowBlockOrdinalsV1(workflowDefinitionInvocationBlocksV1(draft));
  const blocksByLabel = new Map<string, Set<string>>();
  for (const producer of producers) {
    blocksByLabel.set(producer.label, (blocksByLabel.get(producer.label) ?? new Set()).add(producer.blockId));
  }
  const distinctLabel = (producer: (typeof producers)[number]): string => {
    const ordinal = ordinals.get(producer.blockId);
    return (blocksByLabel.get(producer.label)?.size ?? 0) > 1 && ordinal !== undefined && ordinal !== null
      ? `${ordinal} · ${producer.label}` : producer.label;
  };
  for (const producer of producers) {
    const label = distinctLabel(producer);
    const category =
      producer.scope.kind === 'previous_iteration'
        ? `${label} · ${formatWorkflowReferenceScopeLabel(producer.scope)}`
        : label;
    const source = { blockId: producer.blockId, scope: producer.scope };
    if (producer.unavailableReason !== undefined) {
      const reference: WorkflowValueReference = { kind: 'result', producer: source, path: [] };
      unavailable.push({
        id: JSON.stringify(reference), title: label, category, group: t('workflows.input.notAvailableHere'), reference,
        facts: UNKNOWN, typeLabel: null, unavailableReason: producer.unavailableReason,
      });
      continue;
    }
    const block = producer.isBranch ? undefined : blocksById.get(producer.blockId);
    const projection = block === undefined ? null : projectWorkflowBlockResultFields(block);
    if (declaresWorkflowReadingReportV1(block)) {
      const field = WORKFLOW_READING_RESULT_FIELD_V1;
      pushWithFacts(results, stepResults, category, formatWorkflowFieldLabel(field),
        { kind: 'result', producer: source, path: [field] }, UNKNOWN, undefined, producer.mayNotHaveRun);
    }
    const declaresFields = projection?.kind === 'fields' && projection.fields.length > 0;
    if (declaresFields) {
      for (const field of projection.fields) {
        pushWithFacts(
          results,
          stepResults,
          category,
          field.title ?? formatWorkflowFieldLabel(field.name),
          { kind: 'result', producer: source, path: [...field.path] },
          factsForField(field),
          formatWorkflowResultFieldType(field),
          producer.mayNotHaveRun,
        );
      }
    }
    if (projection && projection.valuePath.length > 0 && (projection.kind === 'text' || projection.kind === 'decision')) {
      const field = projection.valuePath.at(-1)!;
      pushWithFacts(results, stepResults, category, formatWorkflowFieldLabel(field),
        { kind: 'result', producer: source, path: [...projection.valuePath] },
        factsForResultAnswer(projection), projection.kind === 'text' ? workflowResultFieldText('typeText') : undefined, producer.mayNotHaveRun);
    }
    const whole: WorkflowValueReference = { kind: 'result', producer: source, path: [] };
    const wholeFacts = factsForWholeResult(projection, block?.kind);
    // A result of named fields cannot be compared as one value, but it still says what it is.
    pushWithFacts(results, stepResults, category, t('workflows.condition.wholeResult'), whole, wholeFacts,
      projection?.kind === 'fields' ? workflowResultFieldText('named') : undefined, producer.mayNotHaveRun);
    // A step's text has no inside; anything structured or untyped can be read into.
    if ((projection?.valuePath.length ?? 0) > 0 || (projection?.kind !== 'text' && projection?.kind !== 'decision')) {
      results.push({ id: `${JSON.stringify(whole)}#path`, title: workflowResultFieldText('otherPath'), category, group: stepResults,
        reference: whole, facts: wholeFacts, typeLabel: null, opensPath: true,
        ...(producer.mayNotHaveRun === true ? { mayNotHaveRun: true } : {}) });
    }
  }
  if (presentation?.includeAuthoredItemResults && typeof consumerBlockId === 'string') {
    const block = blocksById.get(consumerBlockId);
    if (block !== undefined) {
      const seen = new Set<string>();
      rewriteWorkflowBlockReferences(block, {
        reference: reference => {
          if (reference.kind !== 'result' || reference.producer.scope.kind !== 'item') return reference;
          const source = blocksById.get(reference.producer.blockId);
          const id = JSON.stringify(reference);
          if (source === undefined || seen.has(id)) return reference;
          seen.add(id);
          const label = workflowBlockReferenceLabel(source);
          const ordinal = ordinals.get(source.id);
          const category = ordinal == null ? label : `${ordinal} · ${label}`;
          const title = reference.path.length === 0 ? t('workflows.condition.wholeResult')
            : reference.path.map(part => formatWorkflowFieldLabel(String(part))).join(' · ');
          push(results, stepResults, category, title, reference);
          return reference;
        },
        producer: producer => producer,
        inputName: name => name,
        child: child => child,
      });
    }
  }
  const inputsGroup = t('workflows.inputs.title');
  const fromRunCategory = t('workflows.condition.fromRun');
  for (const input of draft.inputs) {
    pushWithFacts(
      inputs,
      inputsGroup,
      fromRunCategory,
      resolveWorkflowInputTitle(input),
      { kind: 'input', name: input.name },
      factsForInput(input),
    );
  }
  // Non-result observations resolve before the body, so producer workspaces and invocation-local facts are unavailable.
  if (typeof consumerBlockId !== 'string') {
    // Structured values remain reachable through an explicit path.
    return [...inputs, ...events, ...results].flatMap((option): WorkflowConditionValueOption[] => {
      if (option.opensPath === true || option.facts.type === 'text' || option.facts.type === 'number'
        || option.facts.type === 'boolean'
        || (option.facts.type === 'choice' && (option.facts.choices?.length ?? 0) > 0)) return [option];
      if (option.facts.type !== 'unknown') return [];
      if (option.reference.kind === 'input') return [{ ...option, opensPath: true }];
      return (option.reference.kind === 'result' || option.reference.kind === 'trigger_event')
        && option.reference.path.length > 0 ? [option] : [];
    });
  }
  if (findWorkflowStepFailureOwnerId(draft, consumerBlockId) !== undefined) {
    const group = t('workflows.input.failedStep');
    for (const field of WORKFLOW_STEP_FAILURE_FIELDS) {
      push(failure, group, group, formatWorkflowStepFailureField(field), { kind: 'step_failure', field });
    }
  }
  const scope = resolveWorkflowReferenceScopeFacts(
    draft,
    consumerBlockId,
    consumer,
  );
  if (scope.insideItemsLoop) {
    for (const field of ITEM_FIELDS)
      push(
        loop,
        t('workflows.condition.thisItem'),
        t('workflows.condition.thisItem'),
        t(`workflows.input.itemField.${field}`),
        { kind: 'item', field },
      );
  }
  if (scope.insideLoop) {
    for (const field of ITERATION_FIELDS)
      push(
        loop,
        t('workflows.condition.thisRound'),
        t('workflows.condition.thisRound'),
        t(`workflows.input.iterationField.${field}`),
        { kind: 'iteration', field },
      );
  }
  for (const producer of producers) {
    if (producer.unavailableReason !== undefined || producer.scope.kind === 'previous_iteration'
      || !canWorkflowBlockProduceWorkspaceV1(blocksById.get(producer.blockId))) continue;
    const source = { blockId: producer.blockId, scope: producer.scope };
    pushWithFacts(
      workspace,
      t('workflows.workspace.title'),
      t('workflows.condition.whereItWorks'),
      `${distinctLabel(producer)} · ${formatWorkflowWorkspaceFieldLabel('directory')}`,
      { kind: 'workspace', producer: source, field: 'directory' },
      TEXT, undefined, producer.mayNotHaveRun,
    );
    pushWithFacts(
      workspace,
      t('workflows.workspace.title'),
      t('workflows.condition.whereItWorks'),
      `${distinctLabel(producer)} · ${formatWorkflowWorkspaceFieldLabel('checkoutRootPath')}`,
      { kind: 'workspace', producer: source, field: 'checkoutRootPath' },
      TEXT, undefined, producer.mayNotHaveRun,
    );
  }
  return [...inputs, ...events, ...results, ...failure, ...loop, ...workspace, ...unavailable];
}

/** An option's name in the one list: a result names its step ("Check the fix · Reply"); anything else its own title. */
export function formatWorkflowValueOptionLabel(option: WorkflowConditionValueOption): string {
  if (option.reference.kind === 'trigger_event') return `${option.category} · ${option.title}`;
  if (option.reference.kind !== 'result') return option.title;
  return option.opensPath !== true && (option.unavailableReason !== undefined || option.reference.path.length === 0)
    ? option.category : `${option.category} · ${option.title}`;
}

/** Whether this reference is a field its producer declares, so no path entry is needed to reach it. */
export function workflowValueIsDeclaredField(draft: WorkflowEditorDraft, reference: Extract<WorkflowValueReference, { kind: 'result' | 'input' }>): boolean {
  if (reference.kind !== 'result') return false;
  const target = resolveWorkflowDraftResultPathTarget(draft, reference.producer.blockId, reference.path);
  if (target && declaresWorkflowReadingReportV1(target.block)
    && reference.path[target.pathIndex] === WORKFLOW_READING_RESULT_FIELD_V1
    && reference.path.length === target.pathIndex + 1) return true;
  const projection = resultFieldsOf(draft, reference.producer.blockId);
  return projection?.kind === 'fields' && projection.fields.some((field) => sameStrictJsonValue(field.path, reference.path));
}
