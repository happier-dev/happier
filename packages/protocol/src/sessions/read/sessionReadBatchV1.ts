import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { createAnswerReadSchema, exactAnswerPart } from '../../json/storedReadSchema.js';
import { AnyClientUpgradeRequiredV1Schema, type AnyClientUpgradeRequiredV1 } from '../../clientCompatibility/upgradeRequiredV1.js';
import { OperationUpdateRequiredV1Schema, type OperationUpdateRequiredV1 } from '../../compat/operationUpdateRequiredV1.js';
import { V2SessionByIdResponseSchema, type V2SessionByIdResponse } from '../control/contract.js';
import { SESSION_TRANSCRIPT_MAX_PAGE_ROWS_V1 } from '../messages/sessionTranscriptPageLimits.js';
import { SessionMessageV1Schema, SessionMessagesPageV1Schema, type SessionMessagesPageV1 } from '../messages/sessionMessagesPageV1.js';
import { SessionRuntimeIssueV1Schema, SessionRuntimeIssueSourceV1Schema, type SessionRuntimeIssueSourceV1 } from '../control/runtimeIssueV1.js';
import { SessionTurnsProjectionV1Schema, type SessionTurnsProjectionV1, type SessionTurnV1 } from '../turns/sessionTurnV1.js';
import { SESSION_HOST_LOST_TURN_ISSUE_CODE, SessionTurnInitiatorV1Schema } from '../turns/sessionTurnMutationV1.js';
import { SessionTurnLifecycleStatusV1Schema, type SessionTurnLifecycleStatusV1 } from '../turns/sessionTurnLifecycleStatusV1.js';

/** Old Homes ignore the query preference and send ordinary admitted Session detail. */
export const SESSION_READ_BATCH_OWNER_METADATA_PROJECTION = 'owner-metadata';
export const SESSION_READ_BATCH_DECISION_HISTORY_PROJECTION = 'decision-history';

const SessionQuestionCorrectionInputV1Schema = lazyZodSchema(() => z.extend(SessionMessageV1Schema, {
  localId: z.string().check(z.minLength(1)),
  turnStartWitnessId: z.optional(z.string().check(z.minLength(1))),
  inputDeliveryIssue: z.optional(SessionRuntimeIssueV1Schema),
}));
export type SessionQuestionCorrectionInputV1 = z.infer<typeof SessionQuestionCorrectionInputV1Schema>;

const allowedActionTime = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(),
  z.refine(value => Number.isFinite(new Date(value).getTime()))));

const AllowedActionCursorV1Schema = lazyZodSchema(() => z.strictObject({
  createdAtMs: allowedActionTime,
  rowId: z.string().check(z.minLength(1)),
}));
export type AllowedActionCursorV1 = z.infer<typeof AllowedActionCursorV1Schema>;

const AllowedActionRequestV1Schema = lazyZodSchema(() => z.strictObject({
  before: z.optional(AllowedActionCursorV1Schema),
  limit: z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(SESSION_TRANSCRIPT_MAX_PAGE_ROWS_V1))),
}));

const AllowedActionReadRowV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: z.string().check(z.minLength(1)),
  id: z.string().check(z.minLength(1)),
  seq: z.number().check(z.int(), z.nonnegative()),
  localId: z.string().check(z.minLength(1)),
  createdAt: allowedActionTime,
  updatedAt: allowedActionTime,
  encryptionMode: z.enum(['plain', 'e2ee']),
  // The key is addressed to this admitted viewer, just as on a Session snapshot.
  opening: z.optional(z.strictObject({
    viewerRole: z.enum(['owner', 'recipient']),
    dataEncryptionKey: z.nullable(z.string()),
  })),
  // Invalid envelopes still advance the cursor. Only the Session opener admits content.
  content: z.unknown(),
}));
export type AllowedActionReadRowV1 = z.infer<typeof AllowedActionReadRowV1Schema>;

const AllowedActionPageV1Schema = lazyZodSchema(() => z.strictObject({
  rows: z.array(AllowedActionReadRowV1Schema),
  nextCursor: z.nullable(AllowedActionCursorV1Schema),
}));
export type AllowedActionPageV1 = z.infer<typeof AllowedActionPageV1Schema>;

export type SessionReadBatchRequestV1 = {
  sessionIds: string[];
  accessProjectionVersion?: 1;
  /** List-document hydration remains confined to the current managed subtree. */
  underSessionId?: string;
  includeSnapshot: boolean;
  includeTurns?: boolean;
  /** Optional targeted turnIds when reading snapshot turns without full history. */
  turnIds?: string[];
  includeMessages: boolean;
  latestMessageOnly?: true;
  /** Positional forward frontier for each Session in a messages-only batch. */
  messageAfterSeqs?: number[];
  allowedActions?: z.infer<typeof AllowedActionRequestV1Schema>;
};

/** The application HTTP body limit owns request size; there is no competing id cap. */
export const SessionReadBatchRequestV1Schema: z.ZodMiniType<SessionReadBatchRequestV1> = lazyZodSchema(() => z.strictObject({
  sessionIds: z.array(z.string().check(z.minLength(1))),
  accessProjectionVersion: z.optional(z.literal(1)),
  underSessionId: z.optional(z.string().check(z.minLength(1))),
  includeSnapshot: z._default(z.boolean(), true),
  /** Omission keeps the full snapshot contract; context-only readers explicitly omit turns. */
  includeTurns: z.optional(z.boolean()),
  turnIds: z.optional(z.array(z.string().check(z.trim(), z.minLength(1))).check(z.minLength(1))),
  includeMessages: z._default(z.boolean(), false),
  latestMessageOnly: z.optional(z.literal(true)),
  messageAfterSeqs: z.optional(z.array(z.number().check(z.int(), z.minimum(0)))),
  allowedActions: z.optional(AllowedActionRequestV1Schema),
}).check(z.refine(value => value.includeSnapshot || value.includeMessages || value.allowedActions !== undefined, {
  message: 'At least one Session read part is required',
})).check(z.refine(value => value.allowedActions === undefined
  || (!value.includeSnapshot && !value.includeMessages && value.underSessionId === undefined), {
  message: 'Allowed Actions require a dedicated batch projection',
})).check(z.refine(value => value.includeTurns !== true || value.includeSnapshot, {
  message: 'Session turns require a snapshot demand',
})).check(z.refine(value => value.turnIds === undefined || (value.includeSnapshot && value.includeTurns !== false), {
  message: 'Targeted turn demand requires snapshot turns',
})).check(z.refine(value => !value.latestMessageOnly || (value.includeMessages && !value.includeSnapshot), {
  message: 'Latest-message demand requires a messages-only batch',
})).check(z.refine(value => value.messageAfterSeqs === undefined || (value.includeMessages && !value.includeSnapshot
  && !value.latestMessageOnly && value.messageAfterSeqs.length === value.sessionIds.length
  && new Set(value.sessionIds).size === value.sessionIds.length), {
  message: 'Forward message demand requires one frontier per Session in a messages-only batch',
})).check(z.refine(value => value.underSessionId === undefined
  || (value.includeSnapshot && value.includeTurns === false && !value.includeMessages), {
  message: 'Managed-subtree demand requires snapshot-only reads without turns',
})));
type SessionReadFailureV1 = {
  status: 400 | 401 | 403 | 404 | 409 | 426 | 429 | 500 | 503;
  body: {
    error: string;
    code?: string;
    /** The Team whose own sign-in opens this Session, when that is what the refusal asks for. */
    signInTeamId?: string;
  } | AnyClientUpgradeRequiredV1 | OperationUpdateRequiredV1;
};

/** Read the Home's structured cause while excluding human-readable error text. */
export function readSessionReadBatchFailureCodeV1(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  if ('code' in body && typeof body.code === 'string') return body.code;
  if ('error' in body && typeof body.error === 'string' && /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(body.error)) {
    return body.error;
  }
  return undefined;
}

const SessionReadFailureV1Schema: z.ZodMiniType<SessionReadFailureV1> = lazyZodSchema(() => z.strictObject({
  status: z.union([z.literal(400), z.literal(401), z.literal(403), z.literal(404),
    z.literal(409), z.literal(426), z.literal(429), z.literal(500), z.literal(503)]),
  body: z.union([
    // Exact: without its other fields, a route's own 404 would read as an absent Session.
    exactAnswerPart(z.strictObject({ error: z.string(), code: z.optional(z.string()), signInTeamId: z.optional(z.string()) })),
    AnyClientUpgradeRequiredV1Schema,
    OperationUpdateRequiredV1Schema,
  ]),
}));

export type SessionReadBatchDetailV1 = { status: 200; body: V2SessionByIdResponse } | SessionReadFailureV1;
export type SessionReadBatchTurnsV1 = { status: 200; body: SessionTurnsProjectionV1 } | SessionReadFailureV1;
export type SessionReadBatchMessagesV1 = { status: 200; body: SessionMessagesPageV1 } | SessionReadFailureV1;

export const SessionReadBatchDetailV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ status: z.literal(200), body: V2SessionByIdResponseSchema }),
  SessionReadFailureV1Schema,
])) satisfies z.ZodMiniType<SessionReadBatchDetailV1>;
export const SessionReadBatchTurnsV1Schema: z.ZodMiniType<SessionReadBatchTurnsV1> = lazyZodSchema(() => z.union([
  z.strictObject({ status: z.literal(200), body: SessionTurnsProjectionV1Schema }),
  SessionReadFailureV1Schema,
]));
export const SessionReadBatchMessagesV1Schema: z.ZodMiniType<SessionReadBatchMessagesV1> = lazyZodSchema(() => z.union([
  z.strictObject({ status: z.literal(200), body: SessionMessagesPageV1Schema }),
  SessionReadFailureV1Schema,
]));

export type SessionReadBatchResultV1 = {
  sessionId: string;
  detail?: SessionReadBatchDetailV1;
  turns?: SessionReadBatchTurnsV1;
  messages?: SessionReadBatchMessagesV1;
  questionCorrections?: SessionQuestionCorrectionInputV1[];
};
export type SessionReadBatchResponseV1 = { results: SessionReadBatchResultV1[]; allowedActions?: AllowedActionPageV1 };

/** Components retain single-read admission failures; clients open their normal envelopes. */
// Bound declaration emission while preserving object identity for safeExtend consumers.
export const SessionReadBatchResultV1Schema: z.ZodMiniObject<{
  sessionId: z.ZodMiniString<string>;
  detail: z.ZodMiniOptional<typeof SessionReadBatchDetailV1Schema>;
  turns: z.ZodMiniOptional<typeof SessionReadBatchTurnsV1Schema>;
  messages: z.ZodMiniOptional<typeof SessionReadBatchMessagesV1Schema>;
  questionCorrections: z.ZodMiniOptional<z.ZodMiniArray<typeof SessionQuestionCorrectionInputV1Schema>>;
}, z.core.$strict> = lazyZodSchema(() => z.strictObject({
  sessionId: z.string().check(z.minLength(1)),
  detail: z.optional(SessionReadBatchDetailV1Schema),
  turns: z.optional(SessionReadBatchTurnsV1Schema),
  messages: z.optional(SessionReadBatchMessagesV1Schema),
  questionCorrections: z.optional(z.array(SessionQuestionCorrectionInputV1Schema)),
})) satisfies z.ZodMiniType<SessionReadBatchResultV1>;
export const SessionReadBatchResponseV1Schema: z.ZodMiniObject<{
  results: z.ZodMiniArray<typeof SessionReadBatchResultV1Schema>;
  allowedActions: z.ZodMiniOptional<typeof AllowedActionPageV1Schema>;
}, z.core.$strict> = lazyZodSchema(() => z.strictObject({
  results: z.array(SessionReadBatchResultV1Schema),
  allowedActions: z.optional(AllowedActionPageV1Schema),
})) satisfies z.ZodMiniType<SessionReadBatchResponseV1>;

export function sessionWorkTimelinePathV1(sessionId: string): string {
  return `/v2/sessions/${encodeURIComponent(sessionId)}/work-timeline`;
}

export type SessionWorkTimelineLocatorV1 = { sessionId: string; messageId: string; seq: number };

const SESSION_WORK_TIMELINE_MESSAGE_KINDS = ['ask', 'answer', 'report'] as const;
export type SessionWorkTimelineMessageKindV1 = typeof SESSION_WORK_TIMELINE_MESSAGE_KINDS[number];

const SESSION_WORK_TIMELINE_NOTICES = ['helper_quiet', 'failed_or_stopped'] as const;
export type SessionWorkTimelineNoticeV1 = typeof SESSION_WORK_TIMELINE_NOTICES[number];

/** A published turn's failure category and time. Only recognized cause codes are exposed. */
type SessionWorkTimelineRuntimeIssueV1 = {
  source: SessionRuntimeIssueSourceV1;
  code?: 'usage_limit' | typeof SESSION_HOST_LOST_TURN_ISSUE_CODE;
  occurredAt: number;
};

export type SessionWorkTimelinePageV1 = {
  nextCursor: string | null;
  members: {
    sessionId: string;
    starterSessionId: string | null;
    startedAt: number;
    endedAt: number | null;
    turns: {
      turnId: string;
      agentId: string | null;
      initiator: NonNullable<SessionTurnV1['initiator']> | null;
      status: SessionTurnLifecycleStatusV1;
      startedAt: number;
      endedAt: number | null;
      lastRuntimeIssue?: SessionWorkTimelineRuntimeIssueV1;
    }[];
    models: { modelId: string; agentId: string; observedAt: number }[];
  }[];
  exchanges: ({ kind: 'withheld'; sessionId: string } | {
    kind: 'delivered'; senderSessionId: string; recipient: SessionWorkTimelineLocatorV1; observedAt: number; returned: boolean;
    /** A Happier notice about the source Session, whose identity is the subject of the exchange. */
    notice?: SessionWorkTimelineNoticeV1;
    messageKind?: SessionWorkTimelineMessageKindV1;
  })[];
  workflowReturns?: {
    runId: string;
    starterSessionId: string;
    startedAt: number;
    recipientSessionId: string;
    observedAt: number;
  }[];
  personInputs: { locator: SessionWorkTimelineLocatorV1; at: number }[];
};

export const SessionWorkTimelinePageV1Schema: z.ZodMiniType<SessionWorkTimelinePageV1> = createAnswerReadSchema(lazyZodSchema(() => {
  const timestamp = z.number().check(z.int(), z.nonnegative());
  const locator = z.strictObject({
    sessionId: z.string(),
    messageId: z.string(),
    seq: z.number().check(z.int(), z.nonnegative()),
  });
  return z.strictObject({
    nextCursor: z.nullable(z.string()),
    members: z.array(z.strictObject({
      sessionId: z.string(),
      starterSessionId: z.nullable(z.string()),
      startedAt: timestamp,
      endedAt: z.nullable(timestamp),
      turns: z.array(z.strictObject({
        turnId: z.string(),
        agentId: z.nullable(z.string()),
        initiator: z.nullable(SessionTurnInitiatorV1Schema),
        status: SessionTurnLifecycleStatusV1Schema,
        startedAt: timestamp,
        endedAt: z.nullable(timestamp),
        lastRuntimeIssue: z.optional(z.strictObject({
          source: SessionRuntimeIssueSourceV1Schema,
          code: z.optional(z.enum(['usage_limit', SESSION_HOST_LOST_TURN_ISSUE_CODE])),
          occurredAt: timestamp,
        })),
      })),
      models: z.array(z.strictObject({ modelId: z.string(), agentId: z.string(), observedAt: timestamp })),
    })),
    exchanges: z.array(z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('withheld'), sessionId: z.string() }),
      z.strictObject({
        kind: z.literal('delivered'),
        senderSessionId: z.string(),
        recipient: locator,
        observedAt: timestamp,
        returned: z.boolean(),
        notice: z.optional(z.enum(SESSION_WORK_TIMELINE_NOTICES)),
        messageKind: z.optional(z.enum(SESSION_WORK_TIMELINE_MESSAGE_KINDS)),
      }),
    ])),
    workflowReturns: z.optional(z.array(z.strictObject({
      runId: z.string(),
      starterSessionId: z.string(),
      startedAt: timestamp,
      recipientSessionId: z.string(),
      observedAt: timestamp,
    }))),
    personInputs: z.array(z.strictObject({ locator, at: timestamp })),
  });
}));
