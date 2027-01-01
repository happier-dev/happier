import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { DiscussionAddressV1Schema, DiscussionMessageIdSchema, DiscussionMessageRefV1Schema } from '../discussions/references.js';
import type { DiscussionOpenedMessageV1 } from '../discussions/actions.js';
import { StrictJsonValueSchema, type JsonValue } from '../json/strictJsonValue.js';
import { WorkflowDefinitionV1Schema, type WorkflowDefinitionV1, type WorkflowInputDefinition } from './workflowV1.js';
import { expandWorkflowCaptureDependenciesV1, projectWorkflowCaptureBlocksV1 } from './workflowCaptureGraphV1.js';
import { WorkflowSessionCaptureRequestV1Schema, WorkflowSessionCaptureResultV1Schema } from './workflowSessionCaptureV1.js';
import { WorkflowSessionCaptureSourcesV1Schema } from './workflowSessionCaptureSourcesV1.js';
import { WorkflowDefinitionCaptureProvenanceV1Schema } from './workflowDefinitionV1.js';
import { AuthoredExecutableParticipantSelectionV1Schema } from '../discussions/executableParticipants.js';
import { normalizeDiscussionForwardedGuestDisplayNameV1, readDiscussionAttachmentPayloadsV1,
  readDiscussionForwardedGuestFromMessageV1 } from '../discussions/content.js';

/** Closed, read-only capture operands. Source text is always read under the caller's authority. */
export const WorkflowDefinitionCaptureRequestV1Schema = lazyZodSchema(() => z.strictObject({
  discussion: DiscussionAddressV1Schema,
  messageIds: z.array(DiscussionMessageIdSchema).check(z.minLength(1), z.refine(ids => new Set(ids).size === ids.length)),
  name: z.optional(z.string().check(z.trim(), z.minLength(1))),
  choices: z.optional(z.array(z.strictObject({
    messageId: DiscussionMessageIdSchema,
    role: z.enum(['input', 'step', 'exclude']),
    dependsOnMessageIds: z.optional(z.array(DiscussionMessageIdSchema)),
    instruction: z.optional(z.string().check(z.minLength(1))),
    perRun: z.optional(z.boolean()),
    participant: z.optional(AuthoredExecutableParticipantSelectionV1Schema),
  })).check(z.refine(choices => new Set(choices.map(choice => choice.messageId)).size === choices.length))),
}));
export type WorkflowDefinitionCaptureRequestV1 = z.infer<typeof WorkflowDefinitionCaptureRequestV1Schema>;

const CaptureStepSchema = lazyZodSchema(() => z.strictObject({
  messageId: DiscussionMessageIdSchema, source: DiscussionMessageRefV1Schema,
  role: z.enum(['input', 'step', 'exclude']), text: z.string(),
  dependsOnMessageIds: z.array(DiscussionMessageIdSchema),
  inputName: z.optional(z.string()), instruction: z.optional(z.string()),
  perRun: z.boolean(), participantInputName: z.optional(z.string()),
  participant: z.optional(AuthoredExecutableParticipantSelectionV1Schema),
}));
export const WorkflowDefinitionCaptureResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  status: z.enum(['ready', 'needs_review']), name: z.string(),
  definition: z.nullable(WorkflowDefinitionV1Schema),
  steps: z.array(CaptureStepSchema),
  inputs: z.record(z.string(), StrictJsonValueSchema),
  unresolved: z.array(z.strictObject({ messageId: DiscussionMessageIdSchema,
    reason: z.enum(['unlinked_message', 'missing_dependency', 'participant_required', 'no_steps', 'unsupported_content', 'ambiguous_workflow']) })),
  provenance: WorkflowDefinitionCaptureProvenanceV1Schema,
}).check(z.refine(value => value.status === 'ready'
  ? value.definition !== null && value.unresolved.length === 0
  : value.definition === null && value.unresolved.length > 0,
  'Only a resolved capture has an executable draft'))));
export type WorkflowDefinitionCaptureResultV1 = z.infer<typeof WorkflowDefinitionCaptureResultV1Schema>;

const reviewCaptureId = () => z.string().check(z.minLength(1));
const reviewCaptureOrdinal = () => z.number().check(z.int(), z.minimum(1));
const reviewCaptureScenario = () => z.strictObject({
  scenarioId: reviewCaptureId(), targetId: reviewCaptureId(),
  row: z.optional(reviewCaptureId()), attempt: reviewCaptureOrdinal(),
});
export const WorkflowReviewCaptureRequestV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('review'), reviewId: reviewCaptureId(),
  roundOrdinal: reviewCaptureOrdinal(), reviewerId: reviewCaptureId(),
  scenarios: z.array(reviewCaptureScenario()).check(z.minLength(1)),
}));
export type WorkflowReviewCaptureRequestV1 = z.infer<typeof WorkflowReviewCaptureRequestV1Schema>;
export const WorkflowReviewCaptureReasonV1Schema = lazyZodSchema(() => z.enum([
  'unsupported_target', 'missing_steps', 'needs_agent', 'needs_saved_secret',
  'protected_operand', 'session_operand_unavailable', 'needs_check',
]));

export const WorkflowReviewCaptureResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  kind: z.literal('review'),
  drafts: z.array(z.strictObject({
    scenario: reviewCaptureScenario(),
    name: z.string(),
    definition: z.nullable(WorkflowDefinitionV1Schema),
    /** Ephemeral values for the person to review before setting defaults on the kept definition. */
    proposedOperands: z.optional(z.array(z.strictObject({
      stepId: reviewCaptureId(), occurrence: reviewCaptureOrdinal(), requestId: reviewCaptureId(),
      inputName: reviewCaptureId(), value: z.string(),
      inputValue: z.optional(StrictJsonValueSchema),
    }))),
    unresolved: z.array(z.strictObject({
      stepId: z.optional(reviewCaptureId()), occurrence: z.optional(reviewCaptureOrdinal()),
      name: z.string(),
      reason: WorkflowReviewCaptureReasonV1Schema,
      suggestedInput: z.optional(z.string()),
      /** Zero-based position in the Review step's recorded Actions. */
      actionIndex: z.optional(z.number().check(z.int(), z.nonnegative())),
      /** Expectation from the Review when there is no replayable proof. */
      expected: z.optional(z.string()),
    })),
  })),
})));
export type WorkflowReviewCaptureResultV1 = z.infer<typeof WorkflowReviewCaptureResultV1Schema>;

export const WorkflowCaptureActionRequestV1Schema = lazyZodSchema(() => z.union([
  WorkflowDefinitionCaptureRequestV1Schema, WorkflowReviewCaptureRequestV1Schema, WorkflowSessionCaptureRequestV1Schema,
]));
export const WorkflowCaptureActionResultV1Schema = lazyZodSchema(() => z.union([
  WorkflowDefinitionCaptureResultV1Schema, WorkflowReviewCaptureResultV1Schema,
  WorkflowSessionCaptureSourcesV1Schema, WorkflowSessionCaptureResultV1Schema,
]));

/** One draft graph producer for UI, Agents and plugins. Answer prose is review data, never a prompt. */
export function captureWorkflowDiscussionV1(request: WorkflowDefinitionCaptureRequestV1,
  messages: readonly DiscussionOpenedMessageV1[]): WorkflowDefinitionCaptureResultV1 {
  const selectedIds = new Set(request.messageIds);
  const selected = messages.filter(message => selectedIds.has(message.id)).sort((a, b) => a.seq - b.seq);
  const byId = new Map(selected.map(message => [message.id, message]));
  const choices = new Map(request.choices?.map(choice => [choice.messageId, choice]));
  if (request.messageIds.some(id => !byId.has(id)) || [...choices.keys()].some(id => !byId.has(id))) {
    throw Object.assign(new Error('capture_source_unavailable'), { code: 'content_unavailable' });
  }
  const unresolved: WorkflowDefinitionCaptureResultV1['unresolved'] = [];
  const inputs: Record<string, JsonValue> = {};
  let inputIndex = 0;
  const steps = selected.map((message): WorkflowDefinitionCaptureResultV1['steps'][number] => {
    const choice = choices.get(message.id);
    const parent = message.replyTarget?.kind === 'message' ? message.replyTarget.messageId : undefined;
    const role = choice?.role ?? (message.producerV1 ? 'step' : 'input');
    const perRun = choice?.perRun !== false;
    const participant = choice?.participant ?? (message.producerV1?.kind === 'agent'
      ? { kind: 'session' as const, session: { serverId: request.discussion.serverId, sessionId: message.producerV1.sessionId } } : undefined);
    const dependsOnMessageIds = role === 'exclude' ? [] : choice?.dependsOnMessageIds ?? (parent ? [parent] : []);
    if (!message.content) throw Object.assign(new Error('capture_source_unavailable'), { code: 'content_unavailable' });
    const body = 'parts' in message.content
      ? message.content.parts.filter(part => part.t === 'text').map(part => part.text).join('') : '';
    const guest = readDiscussionForwardedGuestFromMessageV1(message);
    // Workflow prompt compaction retains the tail of long inputs.
    const text = guest ? `${body}\n${JSON.stringify({ forwardedGuest: {
      name: normalizeDiscussionForwardedGuestDisplayNameV1(guest.name), unverified: true,
    } })}` : body;
    if (role !== 'exclude' && (!('parts' in message.content)
      || readDiscussionAttachmentPayloadsV1(message.content).length > 0
      || (role === 'input' && !perRun && message.content.parts.some(part => part.t === 'reference' || part.t === 'triage_entry')))) {
      unresolved.push({ messageId: message.id, reason: 'unsupported_content' });
    }
    if (role === 'step' && !choice && !parent) unresolved.push({ messageId: message.id, reason: 'unlinked_message' });
    if (role === 'step' && !participant) unresolved.push({ messageId: message.id, reason: 'participant_required' });
    for (const id of dependsOnMessageIds) {
      const dependency = byId.get(id);
      if (!dependency || dependency.seq >= message.seq || choices.get(id)?.role === 'exclude') {
        unresolved.push({ messageId: message.id, reason: 'missing_dependency' });
      }
    }
    const inputName = role === 'input' ? inputIndex++ === 0 ? 'question' : `context_${inputIndex}` : undefined;
    if (inputName) inputs[inputName] = text;
    return { messageId: message.id, source: message.messageRef, role, text, dependsOnMessageIds, perRun,
      ...(inputName ? { inputName } : {}),
      ...(participant ? { participant } : {}),
      ...(role === 'step' ? { instruction: choice?.instruction ?? (parent && byId.get(parent)?.producerV1
        ? 'Review the exact supplied result. Explain corrections, missing evidence and disagreements.'
        : 'Respond to the supplied question and context.') } : {}),
    };
  });
  // Follow-ups can depend both on a person's input and the exact answer it replies to.
  expandWorkflowCaptureDependenciesV1(steps);
  const executable = steps.filter(step => step.role === 'step');
  const executableDependencies = new Set(executable.flatMap(step => step.dependsOnMessageIds));
  for (const step of steps) {
    if (step.role === 'input' && !choices.has(step.messageId) && !executableDependencies.has(step.messageId)) {
      unresolved.push({ messageId: step.messageId, reason: 'unlinked_message' });
    }
  }
  if (!executable.length) unresolved.push({ messageId: selected[0]!.id, reason: 'no_steps' });
  const inputDefinitions: WorkflowInputDefinition[] = steps.filter(step => step.inputName).map(step => ({
    name: step.inputName!, valueType: 'string', required: step.perRun,
    ...(!step.perRun ? { default: inputs[step.inputName!]! } : {}),
  }));
  const blocks = projectWorkflowCaptureBlocksV1(steps, inputDefinitions, inputs);
  const definition: WorkflowDefinitionV1 | null = unresolved.length ? null : { version: 1, defaults: {}, inputs: inputDefinitions, blocks };
  return WorkflowDefinitionCaptureResultV1Schema.parse({ status: definition ? 'ready' : 'needs_review',
    name: request.name ?? 'Untitled pattern', definition, steps, inputs, unresolved,
    provenance: { discussion: request.discussion, messages: selected.map(message => ({ source: message.messageRef,
      authorAccountId: message.authorAccountId, ...(message.producerV1?.kind === 'agent' ? { participantSessionId: message.producerV1.sessionId } : {}) })) },
  });
}
