import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { PluginJsonSchemaV2Schema } from '../plugins/contributions/publicTypes.js';
import { zodSchemaToJsonSchemaObject } from '../actions/actionInputJsonSchema.js';
import { AutomationActionRunEvidenceV1Schema, type AutomationActionRunEvidenceV1 } from '../automations/automationActionOccurrenceV1.js';
import { AutomationOccurredAtV1Schema } from '../automations/automationOccurrenceV1.js';
import { AutomationSessionLifecycleRequestKindSchema } from '../automations/automationSessionLifecycle.js';
import { readSessionAttentionRunCauseV1, type AutomationRunCause } from '../automations/automationRunCause.js';
import { WORKFLOW_SESSION_ATTENTION_EVENT_V1, WorkflowTriggerEventReferenceV1Schema } from './workflowReferenceV1.js';
import type { PluginJsonSchemaV2 } from '../plugins/contributions/publicTypes.js';
import type { JsonValue } from '../json/strictJsonValue.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { readWorkflowValuePathV1, type WorkflowTriggerEventReferenceV1, type WorkflowTriggerEventIdentityV1 } from './workflowReferenceV1.js';
import { workflowDefinitionInvocationBlocksV1, type WorkflowBlock, type WorkflowDefinitionV1 } from './workflowV1.js';
import { createWorkflowReferenceMapper, rewriteWorkflowBlockReferences } from './workflowDefinitionEditV1.js';
import { listWorkflowActionFieldReferencesV1 } from './workflowActionTextV1.js';

export const WorkflowTriggerEventDeclarationV1Schema = lazyZodSchema(() => z.strictObject({
  event: WorkflowTriggerEventReferenceV1Schema.shape.event,
  payloadSchema: z.nullable(PluginJsonSchemaV2Schema),
  strangersCanWrite: z.optional(z.literal(true)),
}));

export type WorkflowTriggerEventDeclarationV1 = Readonly<{
  event: WorkflowTriggerEventIdentityV1;
  payloadSchema: PluginJsonSchemaV2 | null;
  /** The Event's own declaration: people nobody let in write its text. */
  strangersCanWrite?: true | undefined;
}>;
export type WorkflowTriggerEventOccurrenceV1 = Readonly<{
  event: WorkflowTriggerEventIdentityV1;
  payload: JsonValue;
}>;
export type WorkflowTriggerEventValueV1 = Readonly<{
  event: WorkflowTriggerEventIdentityV1;
  path: (string | number)[];
  value: JsonValue;
}>;

/** An accepted value belongs to both its qualified Event and exact authored field. */
export function readWorkflowTriggerEventValueV1(
  values: readonly WorkflowTriggerEventValueV1[] | undefined,
  reference: WorkflowTriggerEventReferenceV1,
): JsonValue | undefined {
  return values?.find(value => sameStrictJsonValue(value.event, reference.event)
    && sameStrictJsonValue(value.path, reference.path))?.value;
}

/** Both Action phases expose the same canonical safe evidence fields. */
export function createWorkflowActionTriggerEventDeclarationV1(phase: AutomationActionRunEvidenceV1['phase']): WorkflowTriggerEventDeclarationV1 {
  return { event: { kind: 'action', phase }, payloadSchema: PluginJsonSchemaV2Schema.parse(
    zodSchemaToJsonSchemaObject(AutomationActionRunEvidenceV1Schema, { target: 'draft-7' }),
  ) };
}

/** The cause was parsed at Run admission; raw Action operands never enter this projection. */
export function projectWorkflowActionTriggerEventOccurrenceV1(evidence: AutomationActionRunEvidenceV1): WorkflowTriggerEventOccurrenceV1 {
  return { event: { kind: 'action', phase: evidence.phase }, payload: evidence };
}

const workflowSessionAttentionPayloadSchema = lazyZodSchema(() => z.strictObject({
  sourceSessionId: z.string(),
  sourceTurnId: z.string(),
  requestId: z.string(),
  requestKind: AutomationSessionLifecycleRequestKindSchema,
  occurredAt: AutomationOccurredAtV1Schema,
}));

type WorkflowSessionAttentionPayload = z.infer<typeof workflowSessionAttentionPayloadSchema>;

type WorkflowSessionAttentionTrigger = Readonly<{ kind: string; events?: readonly string[] }>;

export function isWorkflowSessionAttentionTriggerV1(trigger: WorkflowSessionAttentionTrigger | null | undefined): boolean {
  return trigger?.kind === WORKFLOW_SESSION_ATTENTION_EVENT_V1.kind
    && trigger.events?.includes(WORKFLOW_SESSION_ATTENTION_EVENT_V1.event) === true;
}

export function readWorkflowSessionAttentionEventDeclarationV1(trigger: WorkflowSessionAttentionTrigger
  | null | undefined): WorkflowTriggerEventDeclarationV1 | undefined {
  if (!isWorkflowSessionAttentionTriggerV1(trigger)) return undefined;
  return { event: WORKFLOW_SESSION_ATTENTION_EVENT_V1, payloadSchema: PluginJsonSchemaV2Schema.parse(
    zodSchemaToJsonSchemaObject(workflowSessionAttentionPayloadSchema, { target: 'draft-7' }),
  ) };
}

export function workflowSessionAttentionFieldV1(field: keyof WorkflowSessionAttentionPayload): WorkflowTriggerEventReferenceV1 {
  return { kind: 'trigger_event', event: WORKFLOW_SESSION_ATTENTION_EVENT_V1, path: [field] };
}

export function projectWorkflowSessionAttentionEventOccurrenceV1(cause: AutomationRunCause): WorkflowTriggerEventOccurrenceV1 | undefined {
  const attention = readSessionAttentionRunCauseV1(cause);
  if (!attention) return undefined;
  const { sourceSessionId, sourceTurnId, requestId, requestKind } = attention.evidence;
  return { event: WORKFLOW_SESSION_ATTENTION_EVENT_V1, payload: {
    sourceSessionId, sourceTurnId, requestId, requestKind, occurredAt: attention.occurredAt,
  } satisfies WorkflowSessionAttentionPayload };
}

export function formatWorkflowTriggerEventIdentityV1(event: WorkflowTriggerEventIdentityV1): string {
  if (!('kind' in event)) return `${event.pluginId}/${event.localId}`;
  return event.kind === 'action' ? `action/${event.phase}` : `sessionLifecycle/${event.event}`;
}

/** Reference eligibility follows its authored operand, never the incoming payload's shape. */
function visitWorkflowTriggerEventReferencesV1(
  definition: WorkflowDefinitionV1,
  consume: (reference: WorkflowTriggerEventReferenceV1, allowStructured: boolean) => void,
): void {
  const keep = <T>(value: T): T => value;
  const visit = (block: WorkflowBlock): WorkflowBlock => {
    const jsonOperands = block.kind === 'action' ? new Set(Object.values(block.input).flatMap(binding =>
      binding.kind === 'text' ? [] : listWorkflowActionFieldReferencesV1(binding)))
      : block.kind === 'code' ? new Set(block.input) : undefined;
    return rewriteWorkflowBlockReferences(block, {
      producer: keep, inputName: keep, child: visit,
      reference: reference => {
        if (reference.kind === 'trigger_event') consume(reference, jsonOperands?.has(reference) === true);
        return reference;
      },
    });
  };
  for (const block of workflowDefinitionInvocationBlocksV1(definition)) visit(block);
  const observation = definition.observationFingerprint;
  if (observation !== undefined) createWorkflowReferenceMapper({
    producer: keep,
    reference: reference => {
      if (reference.kind === 'trigger_event') consume(reference, reference === observation);
      return reference;
    },
  }).reference(observation);
}

/** Uses the definition owner's reference map, including nested control-flow operands. */
export function collectWorkflowTriggerEventReferencesV1(definition: WorkflowDefinitionV1): readonly WorkflowTriggerEventReferenceV1[] {
  const references: WorkflowTriggerEventReferenceV1[] = [];
  visitWorkflowTriggerEventReferencesV1(definition, reference => references.push(reference));
  return references;
}

/** Copies demanded scalars and selected JSON operands into the private accepted snapshot. */
export function sealWorkflowTriggerEventValuesV1(
  definitions: Iterable<WorkflowDefinitionV1>, occurrence: WorkflowTriggerEventOccurrenceV1 | undefined,
): readonly WorkflowTriggerEventValueV1[] {
  if (!occurrence) return [];
  return selectWorkflowTriggerEventValues(definitions, reference =>
    sameStrictJsonValue(reference.event, occurrence.event) ? readWorkflowValuePathV1(occurrence.payload, reference.path) : undefined);
}

/** Reuse only exact fields already accepted for the selected Run. */
export function projectRecordedWorkflowTriggerEventValuesV1(
  definitions: Iterable<WorkflowDefinitionV1>, recorded: readonly WorkflowTriggerEventValueV1[] | undefined,
): readonly WorkflowTriggerEventValueV1[] {
  if (!recorded?.length) return [];
  return selectWorkflowTriggerEventValues(definitions, reference => readWorkflowTriggerEventValueV1(recorded, reference));
}

function selectWorkflowTriggerEventValues(
  definitions: Iterable<WorkflowDefinitionV1>,
  readValue: (reference: WorkflowTriggerEventReferenceV1) => JsonValue | undefined,
): readonly WorkflowTriggerEventValueV1[] {
  const values = new Map<string, WorkflowTriggerEventValueV1>();
  for (const definition of definitions) visitWorkflowTriggerEventReferencesV1(definition, (reference, allowStructured) => {
    const key = JSON.stringify([reference.event, reference.path]);
    if (values.has(key)) return;
    const value = readValue(reference);
    if (value !== undefined && (allowStructured || value === null || typeof value !== 'object')) {
      values.set(key, { event: reference.event, path: reference.path, value: structuredClone(value) });
    }
  });
  return [...values.values()];
}
