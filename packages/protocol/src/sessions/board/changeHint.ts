import { z } from '../../zodRuntimePolicy.js';
import { ExecutionRunIdSchema, SessionIdSchema, SessionIndexedIdentifierMaxLengthV1 } from '../idsV1.js';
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
export const SessionRetainedTranscriptRevisionTargetV1Schema = z.strictObject({
  messageId: z.string().check(z.minLength(1)),
  seq: sequence,
  updatedAt: z.optional(sequence),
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
  memoryIndexableAppendChanged: z.optional(z.boolean()),
  memoryIndexableAppendUnchangedSinceCursor: z.optional(sequence),
  memoryLocalityChanged: z.optional(z.literal(false)),
  memoryLocalityUnchangedSinceCursor: z.optional(sequence),
  /** The Session's current transcript seq for an unrestricted recipient (a pushed fact). */
  transcriptSeq: z.optional(sequence),
  followReceiverAvailabilityChanged: z.optional(z.boolean()),
  followReceiverAvailabilityChangedAtCursor: z.optional(sequence),
  /** The Account cursor of the latest durable transcript row revision this coalesced row retains. */
  transcriptRevisedAtCursor: z.optional(sequence),
  retainedTranscriptRevision: z.optional(SessionRetainedTranscriptRevisionTargetV1Schema),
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
const pendingSessionRowHintFacts = {
  pendingVersion: sequence,
  pendingCount: sequence,
  pendingBlockedCount: z.optional(sequence),
  meaningfulActivityAt: z.optional(sequence),
  pendingActivationRequestId: z.optional(z.string()),
};
const PendingSessionRowChangeHintV1Schema = z.strictObject(pendingSessionRowHintFacts);
export type PendingSessionRowChangeHintV1 = z.infer<typeof PendingSessionRowChangeHintV1Schema>;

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
  z.strictObject({ ...pendingSessionRowHintFacts, ...rowHintFacts }),
]);

/** Session list projection keys. The record-specific proof below remains shape-based. */
export const SESSION_ROW_ONLY_HINT_KEYS: ReadonlySet<string> = new Set([
  ...SessionRowOnlyHintSchema.def.options.flatMap((option) => Object.keys(option.def.shape)),
  // The exact Session row carries storage membership even when record availability changes.
  'archivedAt',
  // Version and Discussion keys previously accepted by the Session list planner.
  'v',
  'sessionDiscussions',
]);

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isValidExecutionRunId(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length >= 1 && trimmed.length <= SessionIndexedIdentifierMaxLengthV1;
}

function isValidPendingActivationHint(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  let keyCount = 0;
  for (const key in record) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
    keyCount += 1;
    if (key === 'requestId') {
      const v = record[key];
      if (typeof v !== 'string' || v.length < 1) return false;
    } else if (key === 'pendingVersion') {
      if (!isNonNegativeSafeInt(record[key])) return false;
    } else if (key === 'afterCursor') {
      if (!isPositiveSafeInt(record[key])) return false;
    } else {
      return false;
    }
  }
  return keyCount === 3;
}

// Bitmask for SessionRowOnlyHintSchema's 10 strict union arms:
// Arm 1: lastMessageSeq (1) [| lastMessageId (2)]
// Arm 2: updatedMessageSeq (4) [| updatedMessageId (8)] [| updatedMessageUpdatedAt (16)]
// Arm 3: sharedMetadataVersion (32)
// Arm 4: lastViewedSessionSeq (64)
// Arm 5: metadataVersion (128) [| agentStateVersion (256)]
// Arm 6: agentStateVersion (256, non-undefined)
// Arm 7: runtimeActivityRevision (512)
// Arm 8: latestTurnStatusObservedAt (1024)
// Arm 9: latestReadyEventSeq (2048) | latestReadyEventAt (4096)
// Arm 10: pendingVersion (8192) | pendingCount (16384) [| Pending details (32768)]
const ARM_LAST_MESSAGE_SEQ = 1;
const ARM_LAST_MESSAGE_ID = 2;
const ARM_UPDATED_MESSAGE_SEQ = 4;
const ARM_UPDATED_MESSAGE_ID = 8;
const ARM_UPDATED_MESSAGE_UPDATED_AT = 16;
const ARM_SHARED_METADATA_VERSION = 32;
const ARM_LAST_VIEWED_SESSION_SEQ = 64;
const ARM_METADATA_VERSION = 128;
const ARM_AGENT_STATE_VERSION = 256;
const ARM_RUNTIME_ACTIVITY_REVISION = 512;
const ARM_LATEST_TURN_STATUS_OBSERVED_AT = 1024;
const ARM_LATEST_READY_EVENT_SEQ = 2048;
const ARM_LATEST_READY_EVENT_AT = 4096;
const ARM_PENDING_VERSION = 8192;
const ARM_PENDING_COUNT = 16384;
const ARM_PENDING_DETAIL = 32768;

/** Unknown and legacy hints remain conservative; only known row facts exclude record changes. */
export function isSessionSystemRecordUnchangedHintV1(hint: unknown): boolean {
  if (hint === null || typeof hint !== 'object' || Array.isArray(hint)) return false;
  const record = hint as Record<string, unknown>;
  let armMask = 0;
  let agentStateVersionDefined = false;

  for (const key in record) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
    const value = record[key];
    switch (key) {
      // Union arm keys
      case 'lastMessageSeq':
        if (!isNonNegativeSafeInt(value)) return false;
        armMask |= ARM_LAST_MESSAGE_SEQ;
        break;
      case 'lastMessageId':
        if (value !== undefined && typeof value !== 'string') return false;
        armMask |= ARM_LAST_MESSAGE_ID;
        break;
      case 'updatedMessageSeq':
        if (!isNonNegativeSafeInt(value)) return false;
        armMask |= ARM_UPDATED_MESSAGE_SEQ;
        break;
      case 'updatedMessageId':
        if (value !== undefined && typeof value !== 'string') return false;
        armMask |= ARM_UPDATED_MESSAGE_ID;
        break;
      case 'updatedMessageUpdatedAt':
        if (value !== undefined && !isNonNegativeSafeInt(value)) return false;
        armMask |= ARM_UPDATED_MESSAGE_UPDATED_AT;
        break;
      case 'sharedMetadataVersion':
        if (!isNonNegativeSafeInt(value)) return false;
        armMask |= ARM_SHARED_METADATA_VERSION;
        break;
      case 'lastViewedSessionSeq':
        if (!isNonNegativeSafeInt(value)) return false;
        armMask |= ARM_LAST_VIEWED_SESSION_SEQ;
        break;
      case 'metadataVersion':
        if (!isNonNegativeSafeInt(value)) return false;
        armMask |= ARM_METADATA_VERSION;
        break;
      case 'agentStateVersion':
        if (value !== undefined) {
          if (!isNonNegativeSafeInt(value)) return false;
          agentStateVersionDefined = true;
        }
        armMask |= ARM_AGENT_STATE_VERSION;
        break;
      case 'runtimeActivityRevision':
        if (!isNonNegativeSafeInt(value)) return false;
        armMask |= ARM_RUNTIME_ACTIVITY_REVISION;
        break;
      case 'latestTurnStatusObservedAt':
        if (!isNonNegativeSafeInt(value)) return false;
        armMask |= ARM_LATEST_TURN_STATUS_OBSERVED_AT;
        break;
      case 'latestReadyEventSeq':
        if (!isNonNegativeSafeInt(value)) return false;
        armMask |= ARM_LATEST_READY_EVENT_SEQ;
        break;
      case 'latestReadyEventAt':
        if (!isNonNegativeSafeInt(value)) return false;
        armMask |= ARM_LATEST_READY_EVENT_AT;
        break;

      case 'pendingVersion':
        if (!isNonNegativeSafeInt(value)) return false;
        armMask |= ARM_PENDING_VERSION;
        break;
      case 'pendingCount':
        if (!isNonNegativeSafeInt(value)) return false;
        armMask |= ARM_PENDING_COUNT;
        break;
      case 'pendingBlockedCount':
      case 'meaningfulActivityAt':
        if (value !== undefined && !isNonNegativeSafeInt(value)) return false;
        armMask |= ARM_PENDING_DETAIL;
        break;
      case 'pendingActivationRequestId':
        if (value !== undefined && typeof value !== 'string') return false;
        armMask |= ARM_PENDING_DETAIL;
        break;

      // Shared optional rowHintFacts keys
      case 'pendingActivationHint':
        if (value !== undefined && !isValidPendingActivationHint(value)) return false;
        break;
      case 'pendingExecutionRunIds':
        if (value !== undefined) {
          if (!Array.isArray(value)) return false;
          for (let i = 0; i < value.length; i += 1) {
            if (!isValidExecutionRunId(value[i])) return false;
          }
        }
        break;
      case 'teamSharedResourcesAffect':
      case 'followSourceChanged':
      case 'usageAccountingChanged':
      case 'memoryInputsChanged':
      case 'memoryLocalityChanged':
        if (value !== undefined && value !== false) return false;
        break;
      case 'memoryIndexableAppendChanged':
      case 'followReceiverAvailabilityChanged':
        if (value !== undefined && typeof value !== 'boolean') return false;
        break;
      case 'teamSharedResourcesUnchangedSinceCursor':
      case 'followSourceUnchangedSinceCursor':
      case 'workflowOriginUnchangedSinceCursor':
      case 'usageAccountingUnchangedSinceCursor':
      case 'memoryInputsUnchangedSinceCursor':
      case 'memoryIndexableAppendUnchangedSinceCursor':
      case 'memoryLocalityUnchangedSinceCursor':
      case 'transcriptSeq':
      case 'followReceiverAvailabilityChangedAtCursor':
      case 'transcriptRevisedAtCursor':
        if (value !== undefined && !isNonNegativeSafeInt(value)) return false;
        break;
      case 'retainedTranscriptRevision':
        if (value !== undefined && !SessionRetainedTranscriptRevisionTargetV1Schema.safeParse(value).success) return false;
        break;
      default:
        return false;
    }
  }

  switch (armMask) {
    case ARM_LAST_MESSAGE_SEQ:
    case ARM_LAST_MESSAGE_SEQ | ARM_LAST_MESSAGE_ID:
    case ARM_UPDATED_MESSAGE_SEQ:
    case ARM_UPDATED_MESSAGE_SEQ | ARM_UPDATED_MESSAGE_ID:
    case ARM_UPDATED_MESSAGE_SEQ | ARM_UPDATED_MESSAGE_UPDATED_AT:
    case ARM_UPDATED_MESSAGE_SEQ | ARM_UPDATED_MESSAGE_ID | ARM_UPDATED_MESSAGE_UPDATED_AT:
    case ARM_SHARED_METADATA_VERSION:
    case ARM_LAST_VIEWED_SESSION_SEQ:
    case ARM_METADATA_VERSION:
    case ARM_METADATA_VERSION | ARM_AGENT_STATE_VERSION:
    case ARM_RUNTIME_ACTIVITY_REVISION:
    case ARM_LATEST_TURN_STATUS_OBSERVED_AT:
    case ARM_LATEST_READY_EVENT_SEQ | ARM_LATEST_READY_EVENT_AT:
    case ARM_PENDING_VERSION | ARM_PENDING_COUNT:
    case ARM_PENDING_VERSION | ARM_PENDING_COUNT | ARM_PENDING_DETAIL:
      return true;
    case ARM_AGENT_STATE_VERSION:
      return agentStateVersionDefined;
    default:
      return false;
  }
}
