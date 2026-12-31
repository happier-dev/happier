import { lazyZodSchema } from '../lazyZodSchema.js';
import type { WorkflowMaterializedLeafV1 } from './workflowDefinitionV1.js';
import type { WorkflowActionFieldBindingV1, WorkflowDefinitionV1, WorkflowLeafV1, WorkflowStepExecutionSelection } from './workflowV1.js';
import { workflowBlockReferenceLabel } from './workflowStepLabel.js';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1 } from './workflowV1.js';
import { z } from '../zodRuntimePolicy.js';
import { listWorkflowAcceptedLeafSelectionsV1 } from './workflowStepSelectionV1.js';
import { ActionSessionAddressV1Schema } from '../actions/sessionTargetV1.js';
import { isJsonObject, type JsonValue } from '../json/strictJsonValue.js';
import { readWorkflowValuePathV1 } from './workflowReferenceV1.js';
import { isWorkflowSessionListInputV1, readWorkflowInputSessionListV1 } from './workflowInputSessionV1.js';
import { readNamedSessionIdsV1 } from './workflowNamedSessionIdsV1.js';
import { DiscussionAddressV1Schema, DiscussionAddressingV1Schema } from '../discussions/references.js';
import { FollowPolicyV1Schema } from '../sessions/follow/sessionFollowPolicyV1.js';
import { preservedBoundedNfcString } from '../strings/preservedBoundedNfcString.js';

/** A committed C3 frontier, frozen inside the existing accepted Run envelope. */
export const WorkflowDiscussionOriginV1Schema = lazyZodSchema(() => z.strictObject({
  discussion: DiscussionAddressV1Schema,
  messageId: DiscussionAddressingV1Schema.shape.messageId,
  throughSeq: DiscussionAddressingV1Schema.shape.throughSeq,
}));
export type WorkflowDiscussionOriginV1 = z.infer<typeof WorkflowDiscussionOriginV1Schema>;

export const WorkflowRunOnCompleteV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('originating_session') }),
  z.strictObject({ kind: z.literal('originating_discussion') }),
]));

export const WorkflowDiscussionResultDeliveryV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('originating_discussion'), ...WorkflowDiscussionOriginV1Schema.shape,
}));

export const WorkflowResultDeliveryV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('originating_session'),
    originSessionId: preservedBoundedNfcString(191, 'Session ids'), reportPolicy: z.optional(FollowPolicyV1Schema) }),
  WorkflowDiscussionResultDeliveryV1Schema,
]));

/** Authored structure has one leaf traversal for admission and destination projections. */
export function collectWorkflowLeavesV1(definition: Parameters<typeof workflowDefinitionInvocationBlocksV1>[0]): WorkflowLeafV1[] {
  return collectWorkflowLeafPositionsV1(definition).map(entry => entry.leaf);
}

function collectWorkflowLeafPositionsV1(definition: Parameters<typeof workflowDefinitionInvocationBlocksV1>[0]): Array<{ leaf: WorkflowLeafV1; ordinal: number }> {
  const leaves: Array<{ leaf: WorkflowLeafV1; ordinal: number }> = [];
  for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition), 'execution')) {
    if (block.kind === 'step' || block.kind === 'wait' || block.kind === 'action' || block.kind === 'workflow' || block.kind === 'code' || block.kind === 'finish') {
      leaves.push({ leaf: block, ordinal: leaves.length + 1 });
    }
  }
  return leaves;
}

function actionInputNames(leaf: WorkflowLeafV1): Set<string> {
  if (leaf.kind !== 'action') return new Set<string>();
  const references = Object.values(leaf.input).flatMap(binding => binding.kind === 'list' ? binding.items
    : binding.kind === 'object' ? Object.values(binding.fields) : binding.kind === 'text' ? binding.input : [binding]);
  return new Set(references.flatMap(reference => reference.kind === 'input' ? [reference.name] : []));
}

function readActionSessionValueIds(value: JsonValue): string[] {
  const address = ActionSessionAddressV1Schema.safeParse(value);
  if (address.success) return [address.data.sessionId];
  if (typeof value === 'string' && value.length > 0) return [value];
  if (Array.isArray(value)) return value.flatMap(readActionSessionValueIds);
  if (isJsonObject(value) && typeof value.sessionId === 'string' && value.sessionId.length > 0) {
    return [value.sessionId];
  }
  return [];
}

function readActionSessionBindingIds(binding: WorkflowActionFieldBindingV1, values: Readonly<Record<string, JsonValue>>): string[] {
  if (binding.kind === 'input') {
    const value = values[binding.name];
    return readActionSessionValueIds(readWorkflowValuePathV1(value ?? null, binding.path ?? []) ?? null);
  }
  if (binding.kind === 'literal') return readActionSessionValueIds(binding.value);
  if (binding.kind === 'list') return binding.items.flatMap(item => readActionSessionBindingIds(item, values));
  if (binding.kind === 'object') return Object.values(binding.fields).flatMap(item => readActionSessionBindingIds(item, values));
  return [];
}

function readActionSessionIds(leaf: WorkflowLeafV1, values: Readonly<Record<string, JsonValue>>): string[] {
  if (leaf.kind !== 'action') return [];
  return Object.entries(leaf.input)
    .filter(([name]) => name === 'sessionId' || name === 'sessionIds')
    .flatMap(([, binding]) => readActionSessionBindingIds(binding, values));
}

/** The materializer's existing per-leaf Session availability relation. */
export function readWorkflowLeafTargetSessionIdsV1(selection: Pick<WorkflowStepExecutionSelection, 'conversation'>,
  originSessionId?: string): string[] {
  return [...new Set([
    ...(originSessionId ? [originSessionId] : []),
    ...(selection.conversation?.kind === 'existing_session' ? [selection.conversation.sessionId] : []),
  ])];
}

/**
 * `usesOriginSession`: an unbound definition can still describe its origin destination.
 * `unresolvedWorkflowRefs`: a reference cannot be projected until its current definition has been read.
 * The type is the wire schema's, so a projection result is assignable wherever the schema's shape is.
 */
export const WorkflowDestinationsV1Schema = lazyZodSchema(() => z.strictObject({
  targetSessionIds: z.array(z.string().check(z.minLength(1))), usesOriginSession: z.boolean(),
  unresolvedWorkflowRefs: z.array(z.string().check(z.minLength(1))),
  leaves: z.array(z.strictObject({ sourceKey: z.string().check(z.minLength(1)), blockId: z.string().check(z.minLength(1)),
    ordinal: z.optional(z.number().check(z.int(), z.positive())), name: z.optional(z.string()),
    sessionIds: z.array(z.string().check(z.minLength(1))) })),
}));

export type WorkflowDestinationsV1 = z.infer<typeof WorkflowDestinationsV1Schema>;

/** A Workflow with a separate report address needs a fully resolved graph without Session destinations. */
export function isReportOnlyWorkflowV1(destinations: WorkflowDestinationsV1): boolean {
  return !destinations.usesOriginSession && destinations.targetSessionIds.length === 0
    && destinations.unresolvedWorkflowRefs.length === 0;
}

/** A scheduled Session destination must stay bound to the exact Session the requester picked. */
export function isExactSelectedSessionWorkflowV1(destinations: WorkflowDestinationsV1, sessionId: string): boolean {
  return !destinations.usesOriginSession && destinations.unresolvedWorkflowRefs.length === 0
    && destinations.targetSessionIds.length === 1 && destinations.targetSessionIds[0] === sessionId;
}

/** Loading uses the caller's authorized reader, not a second definition catalog. */
export async function resolveWorkflowDestinationsV1(input: Parameters<typeof deriveWorkflowDestinationsV1>[0],
  read: (ref: string) => Promise<WorkflowDefinitionV1 | null>): Promise<WorkflowDestinationsV1> {
  const children = { ...input.children };
  const attempted = new Set<string>();
  let destinations = deriveWorkflowDestinationsV1({ ...input, children });
  while (destinations.unresolvedWorkflowRefs.some(ref => !attempted.has(ref))) {
    const pending = [...new Set(destinations.unresolvedWorkflowRefs.filter(ref => !attempted.has(ref)))];
    for (const ref of pending) attempted.add(ref);
    const resolved = await Promise.all(pending.map(async (ref) => [ref, await read(ref)] as const));
    for (const [ref, child] of resolved) {
      if (child) children[ref] = child;
    }
    destinations = deriveWorkflowDestinationsV1({ ...input, children });
  }
  return destinations;
}

/** Pure projection of current definitions or the already-resolved accepted graph. */
export function deriveWorkflowDestinationsV1(input: Readonly<{
  definition: WorkflowDefinitionV1;
  children?: Readonly<Record<string, WorkflowDefinitionV1>>;
  materializedLeaves?: readonly WorkflowMaterializedLeafV1[];
  originSessionId?: string;
  inputs?: Readonly<Record<string, JsonValue>>;
  /** Read editable bindings from the accepted leaves using this repeat's requested inputs. */
  changedRepeatInputs?: Readonly<Record<string, JsonValue>>;
}>): WorkflowDestinationsV1 {
  const leaves: WorkflowDestinationsV1['leaves'] = [];
  const targetSessionIds = new Set<string>();
  const unresolved = new Set<string>();
  let usesOriginSession = false;
  const visit = (sourceKey: string, blockId: string, selection: Pick<WorkflowStepExecutionSelection, 'conversation'>,
    position?: { leaf: WorkflowLeafV1; ordinal: number }, boundInput?: Readonly<{ sessionIds: string[]; usesOriginSession: boolean }>) => {
    usesOriginSession ||= boundInput?.usesOriginSession === true || selection.conversation?.kind === 'origin_session';
    const sessionIds = boundInput?.sessionIds ?? readWorkflowLeafTargetSessionIdsV1(selection,
      selection.conversation?.kind === 'origin_session' ? input.originSessionId : undefined);
    for (const sessionId of sessionIds) targetSessionIds.add(sessionId);
    leaves.push({ sourceKey, blockId, sessionIds, ...(position ? { ordinal: position.ordinal,
      name: workflowBlockReferenceLabel(position.leaf) } : {}) });
  };
  if (input.materializedLeaves && input.changedRepeatInputs === undefined) {
    const positions = new Map<string, ReturnType<typeof collectWorkflowLeafPositionsV1>>();
    positions.set('$root', collectWorkflowLeafPositionsV1(input.definition));
    for (const [key, definition] of Object.entries(input.children ?? {})) positions.set(key, collectWorkflowLeafPositionsV1(definition));
    for (const leaf of input.materializedLeaves.flatMap(listWorkflowAcceptedLeafSelectionsV1)) {
      const position = positions.get(leaf.sourceKey)?.find(position => position.leaf.id === leaf.blockId);
      const action = position?.leaf.kind === 'action' ? position.leaf : undefined;
      const names = action ? actionInputNames(action) : new Set<string>();
      const explicitTargets = new Set(action ? readNamedSessionIdsV1({}, [action.input]) : []);
      const actionTargets = leaf.sessionAuthorityBindings?.flatMap(binding => {
        if (binding.inputName !== undefined && !names.has(binding.inputName)) return [];
        return binding.targets.map(target => target.address.sessionId)
          .filter(sessionId => binding.inputName !== undefined || leaf.actionId === 'review.start' || explicitTargets.has(sessionId));
      });
      const selectedTargets = readWorkflowLeafTargetSessionIdsV1(leaf.selection,
        leaf.selection.conversation?.kind === 'origin_session' ? input.originSessionId : undefined);
      visit(leaf.sourceKey, leaf.blockId, leaf.selection, position,
        actionTargets?.length ? { sessionIds: [...new Set([...selectedTargets, ...actionTargets])], usesOriginSession: false } : undefined);
    }
  } else {
    const pending = [{ sourceKey: '$root', definition: input.definition, inputs: input.changedRepeatInputs ?? input.inputs ?? {},
      originInputs: new Set<string>() }];
    const acceptedBySource = new Map<string, Map<string, WorkflowMaterializedLeafV1>>();
    for (const leaf of input.materializedLeaves ?? []) {
      const byBlock = acceptedBySource.get(leaf.sourceKey) ?? new Map<string, WorkflowMaterializedLeafV1>();
      byBlock.set(leaf.blockId, leaf);
      acceptedBySource.set(leaf.sourceKey, byBlock);
    }
    const visited = new Set<string>();
    while (pending.length > 0) {
      const frame = pending.pop()!;
      const frameKey = JSON.stringify([frame.sourceKey, frame.inputs, [...frame.originInputs]]);
      if (visited.has(frameKey)) continue;
      visited.add(frameKey);
      const effectiveInput = (name: string) => {
        const field = frame.definition.inputs.find(field => field.name === name);
        const supplied = Object.hasOwn(frame.inputs, name);
        return { value: supplied ? frame.inputs[name] : field?.default, field,
          fromOrigin: frame.originInputs.has(name) || !supplied && field?.defaultFrom === 'origin_session' };
      };
      const sessionInput = (name: string) => {
        const { value, field, fromOrigin } = effectiveInput(name);
        if (field && isWorkflowSessionListInputV1(field)) {
          return { sessionIds: readWorkflowInputSessionListV1(value, field)?.map(address => address.sessionId) ?? [], usesOriginSession: false };
        }
        const address = ActionSessionAddressV1Schema.safeParse(value);
        return { sessionIds: address.success ? [address.data.sessionId] : fromOrigin && input.originSessionId ? [input.originSessionId] : [],
          usesOriginSession: fromOrigin };
      };
      for (const position of collectWorkflowLeafPositionsV1(frame.definition)) {
        const leaf = position.leaf;
        if (leaf.kind === 'finish') {
          visit(frame.sourceKey, leaf.id, {}, position);
          continue;
        }
        const accepted = acceptedBySource.get(frame.sourceKey)?.get(leaf.id);
        const conversation = leaf.execution?.conversation ?? frame.definition.defaults.conversation;
        let boundInput: Parameters<typeof visit>[4];
        const editableSession = accepted?.sessionBindings?.inputName
          ?? (conversation?.kind === 'input' ? conversation.name : undefined);
        if (editableSession !== undefined) boundInput = sessionInput(editableSession);
        if (leaf.kind === 'action') {
          const names = actionInputNames(leaf);
          const values: Record<string, JsonValue> = Object.fromEntries(
            [...names].flatMap(name => {
              const value = effectiveInput(name).value;
              return value === undefined ? [] : [[name, value] as const];
            }),
          );
          const namedTargets = readActionSessionIds(leaf, values);
          const sessionIds = [...(boundInput?.sessionIds ?? readWorkflowLeafTargetSessionIdsV1({ conversation },
            conversation?.kind === 'origin_session' ? input.originSessionId : undefined)), ...namedTargets];
          let usesOriginSession = boundInput?.usesOriginSession ?? false;
          const fields = frame.definition.inputs.filter(field => names.has(field.name) && field.inputType
            && 'hostType' in field.inputType && field.inputType.hostType === 'session');
          for (const field of fields) {
            const target = sessionInput(field.name);
            sessionIds.push(...target.sessionIds);
            usesOriginSession ||= target.usesOriginSession;
          }
          if (fields.length || namedTargets.length) boundInput = { sessionIds: [...new Set(sessionIds)], usesOriginSession };
        }
        visit(frame.sourceKey, leaf.id, { conversation }, position, boundInput);
        if (leaf.kind !== 'workflow') continue;
        const child = input.children?.[leaf.workflowRef];
        if (child) {
          const childInputs: Record<string, JsonValue> = Object.fromEntries(child.inputs
            .filter(field => field.default !== undefined).map(field => [field.name, field.default!]));
          const childOriginInputs = new Set<string>();
          for (const [name, reference] of Object.entries(leaf.input)) {
            if (reference.kind !== 'input') {
              childInputs[name] = reference.kind === 'literal' ? reference.value : null;
              continue;
            }
            const { value, fromOrigin } = effectiveInput(reference.name);
            if (fromOrigin && !reference.path?.length) childOriginInputs.add(name);
            if (value !== undefined || fromOrigin) {
              childInputs[name] = readWorkflowValuePathV1(value ?? null, reference.path ?? []) ?? null;
            }
          }
          pending.push({ sourceKey: leaf.workflowRef, definition: child, inputs: childInputs, originInputs: childOriginInputs });
        }
        else unresolved.add(leaf.workflowRef);
      }
    }
  }
  return { targetSessionIds: [...targetSessionIds], usesOriginSession, unresolvedWorkflowRefs: [...unresolved], leaves };
}
