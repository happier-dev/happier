import { createAnswerReadSchema } from '../../json/storedReadSchema.js';
import * as zMini from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { SessionIdSchema } from '../idsV1.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { SessionFollowSourceKeyPreparationResultV1Schema, type SessionFollowSourceKeyPreparationResultV1 } from './sessionFollowSourceKeyPreparationV1.js';
import { FollowPolicyV1Schema } from './sessionFollowPolicyV1.js';
import { SessionAwarenessPresentationStateV1Schema } from '../awareness/presentationV1.js';

const SessionIdV1Schema = asProtocolZod(SessionIdSchema);

/** V1 identity and mutation envelopes are closed; relation membership grants no rights. */
export const SessionManagerV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: SessionIdV1Schema,
  /** Only on a creation request: the daemon started the Session for another person than its owner. */
  setByAnotherPerson: zMini.optional(z.literal(true)),
  /** Only on a creation request: how much the lead hears. Without it the Account's level for leads applies. */
  policy: zMini.optional(FollowPolicyV1Schema),
}));
export type SessionManagerV1 = z.infer<typeof SessionManagerV1Schema>;

/** Creation-only manager facts. The daemon sets `setByAnotherPerson`, so it is not an authored field. */
export const SessionSpawnManagerV1Schema = lazyZodSchema(() => zMini.omit(SessionManagerV1Schema, { setByAnotherPerson: true }));
export type SessionSpawnManagerV1 = z.infer<typeof SessionSpawnManagerV1Schema>;

export const SessionManagedSessionsV1Schema = lazyZodSchema(() => z.strictObject({
  total: z.number().check(z.int(), z.nonnegative()),
  working: z.number().check(z.int(), z.nonnegative()),
  needsYou: z.number().check(z.int(), z.nonnegative()),
  stalled: z.number().check(z.int(), z.nonnegative()),
  /** Completed settlements among live authorized direct reports; never completion by subtraction. */
  finished: z.number().check(z.int(), z.nonnegative()),
  /** Strongest live report display state; failure attention is independent of the Needs-you count. */
  attentionPrimary: z.nullable(SessionAwarenessPresentationStateV1Schema),
  /** How many of `total` are archived: still the lead's record, no longer sub-sessions anyone is running. */
  archived: zMini.optional(z.number().check(z.int(), z.nonnegative())),
}));
export type SessionManagedSessionsV1 = z.infer<typeof SessionManagedSessionsV1Schema>;

/** Sub-sessions a lead still has: `total` without the archived reports. The one reader behind every "N sub-sessions" count. */
export function readSessionLiveManagedSessionCountV1(reports: Readonly<{ total: number; archived?: number }> | null | undefined): number {
  return reports ? Math.max(0, reports.total - (reports.archived ?? 0)) : 0;
}

export const SessionManagerSetRequestV1Schema = lazyZodSchema(() => z.strictObject({
  managerSessionId: zMini.nullable(SessionIdV1Schema),
  expectedManagerSessionId: zMini.nullable(SessionIdV1Schema),
}));
export type SessionManagerSetRequestV1 = z.infer<typeof SessionManagerSetRequestV1Schema>;

/** What a host sends to Home: the Action's request, and whether it ran for another person than the Account's own. */
export const SessionManagerSetBodyV1Schema = lazyZodSchema(() => z.strictObject({
  ...SessionManagerSetRequestV1Schema.shape,
  setByAnotherPerson: SessionManagerV1Schema.shape.setByAnotherPerson,
}));

export const SessionManagerSetActionInputV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(SessionManagerSetRequestV1Schema, {
  sessionId: SessionIdV1Schema,
})));
export type SessionManagerSetActionInputV1 = z.infer<typeof SessionManagerSetActionInputV1Schema>;

export const SessionManagerRefusalV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({ ok: z.literal(false), error: z.literal('manager_cycle') }),
  z.strictObject({ ok: z.literal(false), error: z.literal('manager_cas_conflict') }),
  z.strictObject({
    ok: z.literal(false), error: z.literal('manager_forbidden'),
    reason: z.enum(['read', 'input', 'pairwise']),
  }),
])));
export type SessionManagerRefusalV1 = z.infer<typeof SessionManagerRefusalV1Schema>;
export const SessionManagerRefusalCodeV1Schema = lazyZodSchema(() => z.union([
  SessionManagerRefusalV1Schema._zod.def.options[0].shape.error,
  SessionManagerRefusalV1Schema._zod.def.options[1].shape.error,
  SessionManagerRefusalV1Schema._zod.def.options[2].shape.error,
]));

export const SessionManagerSetResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  (<T extends zMini.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(z.strictObject({
    ok: z.literal(true), sessionId: SessionIdV1Schema,
    managerSessionId: SessionIdV1Schema,
    attachedAt: z.number().check(z.int(), z.nonnegative()),
    sourceKeyPreparation: zMini.optional(SessionFollowSourceKeyPreparationResultV1Schema),
  })),
  z.strictObject({
    ok: z.literal(true), sessionId: SessionIdV1Schema,
    managerSessionId: z.null(), attachedAt: z.null(),
    sourceKeyPreparation: zMini.optional(SessionFollowSourceKeyPreparationResultV1Schema),
  }),
  SessionManagerRefusalV1Schema,
])));
export type SessionManagerSetResultV1 = z.infer<typeof SessionManagerSetResultV1Schema>;

/** Key readiness is retryable delivery state, never a refusal of an already committed relation. */
export function projectSessionManagerSourceKeyPreparationV1(
  committed: Extract<SessionManagerSetResultV1, Readonly<{ ok: true }>>,
  preparation: SessionFollowSourceKeyPreparationResultV1,
): Extract<SessionManagerSetResultV1, Readonly<{ ok: true }>> {
  return preparation.kind === 'waiting' ? { ...committed, sourceKeyPreparation: preparation } : committed;
}

/** Read-only, request-scoped admission evidence; it never grants write authority. */
export const SessionManagerOptionsRequestV1Schema = lazyZodSchema(() => z.strictObject({
  candidateSessionIds: z.array(SessionIdV1Schema),
}));
export const SessionManagerEligibilityV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ sessionId: SessionIdV1Schema, allowed: z.literal(true) }),
  z.strictObject({ sessionId: SessionIdV1Schema, allowed: z.literal(false), reason: z.enum(['read', 'input', 'pairwise', 'cycle']) }),
]));
export const SessionManagerOptionsV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  sessionId: SessionIdV1Schema,
  currentManagerSessionId: zMini.nullable(SessionIdV1Schema),
  candidates: z.array(SessionManagerEligibilityV1Schema),
})));
export type SessionManagerOptionsV1 = z.infer<typeof SessionManagerOptionsV1Schema>;

/** Read identity from the admitted Session projection; membership grants no authority. */
export function readSessionManagerSessionIdV1(session: Readonly<{ manager?: Readonly<{ sessionId: string }> | null }> | null | undefined): string | null {
  return session?.manager?.sessionId ?? null;
}


export const SESSION_MANAGER_NOTICE_HTTP_PATH_V1 = '/v1/sessions/manager-notices';

export function sessionManagerNoticeAcknowledgementPathV1(sessionId: string): string {
  return `/v1/sessions/${encodeURIComponent(sessionId)}/manager-notices/ack`;
}

export const SessionManagerNoticeAcknowledgementV1Schema = lazyZodSchema(() => z.strictObject({
  revision: z.number().check(z.int(), z.minimum(1)),
}));

export const SessionManagerPendingNoticeV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: SessionIdV1Schema,
  revision: SessionManagerNoticeAcknowledgementV1Schema.shape.revision,
  state: z.literal('pending'),
}));
export type SessionManagerPendingNoticeV1 = z.infer<typeof SessionManagerPendingNoticeV1Schema>;

export const SessionManagerPendingNoticesPageV1Schema = lazyZodSchema(() => z.strictObject({
  notices: z.array(SessionManagerPendingNoticeV1Schema),
  nextCursor: z.nullable(SessionIdV1Schema),
}));
