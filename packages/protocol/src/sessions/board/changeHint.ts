import { z } from '../../zodRuntimePolicy.js';
import { ExecutionRunIdSchema, SessionIdSchema } from '../idsV1.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { SessionSystemRecordAddressSchema } from '../system/records/sessionSystemRecordAddress.js';
import { getUsageSessionFactRecordAddress, USAGE_SESSION_FACT_KINDS } from '../../usage/usageSessionFactKinds.js';

/** A missing address revalidates the Session's records and access. No content travels here. */
export const SessionSystemRecordInvalidationV1Schema = z.strictObject({
  sessionId: asProtocolZod(SessionIdSchema),
  address: z.optional(SessionSystemRecordAddressSchema),
});
export type SessionSystemRecordInvalidationV1 = z.infer<typeof SessionSystemRecordInvalidationV1Schema>;

export const SessionSystemRecordChangeHintV1Schema = z.strictObject({
  v: z.literal(1),
  sessionRecords: z.strictObject({ sessionId: asProtocolZod(SessionIdSchema), address: SessionSystemRecordAddressSchema }),
});
const SESSION_RECORD_CHANGE_PREFIX = 'session-record:';
const USAGE_FACTS_CHANGE_PREFIX = 'usage-session-facts:';
const UsageFactsBatchHintSchema = z.strictObject({ v: z.literal(1), usageFactSessionIds: z.array(asProtocolZod(SessionIdSchema)) });

/** One retained feed entity per physical record, independent of transcript coalescing. */
export function buildSessionSystemRecordChangeV1(recordId: string, target: Required<SessionSystemRecordInvalidationV1>) {
  return { kind: 'account' as const, entityId: `${SESSION_RECORD_CHANGE_PREFIX}${recordId}`,
    hint: SessionSystemRecordChangeHintV1Schema.parse({ v: 1, sessionRecords: target }) };
}

export function isSessionSystemRecordChangeEntityV1(change: Readonly<{ kind: string; entityId: string }>) {
  return change.kind === 'account' && (change.entityId.startsWith(SESSION_RECORD_CHANGE_PREFIX)
    || change.entityId.startsWith(USAGE_FACTS_CHANGE_PREFIX));
}

export function readSessionSystemRecordChangeV1(change: Readonly<{ kind: string; entityId: string; hint?: unknown }>) {
  if (change.kind !== 'account' || !change.entityId.startsWith(SESSION_RECORD_CHANGE_PREFIX)
    || change.entityId === SESSION_RECORD_CHANGE_PREFIX) return null;
  const hint = SessionSystemRecordChangeHintV1Schema.safeParse(change.hint);
  return hint.success ? hint.data.sessionRecords : null;
}

/** One Account publication for an atomic set of viewer-owned Usage records. */
export function buildUsageFactsBatchChangeV1(batchId: string, sessionIds: string[]) {
  return { kind: 'account' as const, entityId: `${USAGE_FACTS_CHANGE_PREFIX}${batchId}`,
    hint: UsageFactsBatchHintSchema.parse({ v: 1, usageFactSessionIds: sessionIds }) };
}

export function readSessionSystemRecordChangesV1(change: Readonly<{ kind: string; entityId: string; hint?: unknown }>): readonly SessionSystemRecordInvalidationV1[] | null {
  if (change.kind === 'account' && change.entityId.startsWith(USAGE_FACTS_CHANGE_PREFIX)) {
    const hint = UsageFactsBatchHintSchema.safeParse(change.hint);
    return hint.success ? hint.data.usageFactSessionIds.flatMap(sessionId => USAGE_SESSION_FACT_KINDS.map(kind => ({
      sessionId, address: getUsageSessionFactRecordAddress(kind),
    }))) : null;
  }
  const record = readSessionSystemRecordChangeV1(change);
  return record ? [record] : null;
}

const sequence = z.number().check(z.int(), z.minimum(0));
// An already published Pending request survives coalescing on the same Account and Session.
export const SessionPendingActivationCoalescedHintV1Schema = z.strictObject({
  requestId: z.string().check(z.minLength(1)),
  pendingVersion: sequence,
  afterCursor: z.number().check(z.int(), z.minimum(1)),
});
// Publication and HTTP projection enrich known row facts without changing physical records.
const rowHintFacts = {
  pendingActivationHint: z.optional(SessionPendingActivationCoalescedHintV1Schema),
  pendingExecutionRunIds: z.optional(z.array(ExecutionRunIdSchema)),
  teamSharedResourcesAffect: z.optional(z.literal(false)),
  teamSharedResourcesUnchangedSinceCursor: z.optional(sequence),
  followSourceChanged: z.optional(z.literal(false)),
  followSourceUnchangedSinceCursor: z.optional(sequence),
  workflowOriginUnchangedSinceCursor: z.optional(sequence),
  usageAccountingChanged: z.optional(z.literal(false)),
  usageAccountingUnchangedSinceCursor: z.optional(sequence),
  memoryInputsChanged: z.optional(z.literal(false)),
  memoryInputsUnchangedSinceCursor: z.optional(sequence),
  memoryLocalityChanged: z.optional(z.literal(false)),
  memoryLocalityUnchangedSinceCursor: z.optional(sequence),
  /** The Session's current transcript seq for an unrestricted recipient (a pushed fact). */
  transcriptSeq: z.optional(sequence),
  followReceiverAvailabilityChanged: z.optional(z.boolean()),
  followReceiverAvailabilityChangedAtCursor: z.optional(sequence),
  /** The Account cursor of the latest durable transcript row revision this coalesced row retains. */
  transcriptRevisedAtCursor: z.optional(sequence),
};
/**
 * A durable Message row revised at an unchanged seq. `updatedMessageUpdatedAt` is the
 * committed row's `updatedAt` in ms, the same value its live `message-updated` frame
 * carries, so a reader already holding that revision needs no transcript read.
 */
const sessionUpdatedMessageHintFacts = {
  updatedMessageSeq: sequence,
  updatedMessageId: z.optional(z.string()),
  updatedMessageUpdatedAt: z.optional(sequence),
};
/** The keys a stored durable row-revision hint may carry, before row-fact enrichment. */
export const SESSION_UPDATED_MESSAGE_HINT_KEYS: readonly string[] = Object.keys(sessionUpdatedMessageHintFacts);
const SessionRowOnlyHintSchema = z.union([
  z.strictObject({ lastMessageSeq: sequence, lastMessageId: z.optional(z.string()), ...rowHintFacts }),
  z.strictObject({ ...sessionUpdatedMessageHintFacts, ...rowHintFacts }),
  z.strictObject({ sharedMetadataVersion: sequence, ...rowHintFacts }),
  z.strictObject({ lastViewedSessionSeq: sequence, ...rowHintFacts }),
  z.strictObject({ metadataVersion: sequence, agentStateVersion: z.optional(sequence), ...rowHintFacts }),
  z.strictObject({ agentStateVersion: sequence, ...rowHintFacts }),
  z.strictObject({ runtimeActivityRevision: sequence, ...rowHintFacts }),
  z.strictObject({ latestTurnStatusObservedAt: sequence, ...rowHintFacts }),
  z.strictObject({ latestReadyEventSeq: sequence, latestReadyEventAt: sequence, ...rowHintFacts }),
]);

const pendingSessionRowHintFacts = {
  pendingVersion: sequence,
  pendingCount: sequence,
  pendingBlockedCount: z.optional(sequence),
  meaningfulActivityAt: z.optional(sequence),
  pendingActivationRequestId: z.optional(z.string()),
};
const PendingSessionRowChangeHintV1Schema = z.strictObject(pendingSessionRowHintFacts);
export type PendingSessionRowChangeHintV1 = z.infer<typeof PendingSessionRowChangeHintV1Schema>;

/** Session list projection keys. The record-specific proof below remains shape-based. */
export const SESSION_ROW_ONLY_HINT_KEYS: ReadonlySet<string> = new Set([
  ...SessionRowOnlyHintSchema.def.options.flatMap((option) => Object.keys(option.def.shape)),
  ...Object.keys(pendingSessionRowHintFacts),
  // The exact Session row carries storage membership even when record availability changes.
  'archivedAt',
  // Version and Discussion keys previously accepted by the Session list planner.
  'v',
  'sessionDiscussions',
]);

/** Unknown and legacy hints remain conservative; only known row facts exclude record changes. */
export function isSessionSystemRecordUnchangedHintV1(hint: unknown) {
  return SessionRowOnlyHintSchema.safeParse(hint).success;
}
