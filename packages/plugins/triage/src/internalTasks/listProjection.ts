import { TodoClaimAttemptBindingV1ProtocolSchema, TodoReadinessV1ProtocolSchema, defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { TriageEntryRefV1Schema, TriageSourceFailureV1Schema, TriageSourceInstanceIdV1Schema, TriageTaskVersionV1Schema,
  TriageReadSourceSessionLinksResultV1Schema, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { isPersonalTaskReferenceV1 } from './identity.js';

const text = defineProtocolString({ minLength: 1 });
const closed = { policy: 'closed' } as const;

/** Account identity already selected by the Task owner; shared by order projection and drop input. */
export const PersonalTaskOrderScopeSchema = defineProtocolObject({ serverId: text, accountId: text }, closed);

/** Private page projection of the inventory that supplied the scan, never a second inventory read. */
export const InternalTaskListProjectionSchema = defineProtocolObject({
  sourceInstanceId: TriageSourceInstanceIdV1Schema,
  order: defineProtocolObject({ scope: PersonalTaskOrderScopeSchema, undoneOrder: defineProtocolArray(text) }, closed).optional(),
  entries: defineProtocolArray(defineProtocolObject({
    entryRef: TriageEntryRefV1Schema,
    result: TriageReadSourceSessionLinksResultV1Schema,
    groupTask: defineProtocolLiteral(true).optional(),
    about: TriageEntryRefV1Schema.optional(),
    outsideWorkOutcome: defineProtocolUnion([defineProtocolLiteral('merged'), defineProtocolLiteral('accepted')]).optional(),
    /** The readable job this Task stands in, however many phases lie between. */
    job: TriageEntryRefV1Schema.optional(),
    /** On the job itself: its Tasks through every phase, and the Sessions that hold one now. */
    jobTasks: defineProtocolObject({
      total: defineProtocolNumber(), completed: defineProtocolNumber().optional(),
      claims: defineProtocolArray(defineProtocolObject({ sessionId: text, readiness: TodoReadinessV1ProtocolSchema.optional() }, closed)),
    }, closed).optional(),
    hasEarlierWork: defineProtocolLiteral(true).optional(),
    savedJobLeadSessionId: text.optional(),
    claim: defineProtocolObject({
      attemptBinding: TodoClaimAttemptBindingV1ProtocolSchema,
      claimedAt: defineProtocolNumber().optional(),
      version: TriageTaskVersionV1Schema,
    }, closed).optional(),
  }, closed)),
  failure: TriageSourceFailureV1Schema.optional(),
}, closed);
export type InternalTaskListProjection = ReturnType<typeof InternalTaskListProjectionSchema.parse>;
export type TriageReleasedTaskClaimV1 = NonNullable<InternalTaskListProjection['entries'][number]['claim']> & Readonly<{
  reason: 'run_terminal' | 'host_lost';
  workflowStep?: true;
}>;

/** Only entries in this Account's unfinished index have a personal order rank. */
export function indexTriagePersonalTaskOrderV1(undoneOrder: readonly string[], accountId?: string) {
  const ranks = new Map(undoneOrder.map((id, rank) => [id, rank]));
  return (entryRef: TriageEntryRefV1) => isPersonalTaskReferenceV1(entryRef, accountId) ? ranks.get(entryRef.entryId) : undefined;
}
