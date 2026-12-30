import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { SessionManagerV1Schema, SessionManagedSessionsV1Schema } from '../follow/sessionManagerV1.js';
import { SessionOriginKindV1Schema } from '../creation/sessionCreateOriginV1.js';
import { SessionDiscussionParticipantV1Schema } from '../creation/sessionDiscussionParticipantV1.js';
import { NonBlankOpaqueIdentifierSchema } from '../../strings/opaqueIdentifier.js';
import { ExecutionRunIdSchema } from '../idsV1.js';
import { SessionStatusProgressV1Schema, SessionTaskProgressV1Schema } from '../work/state/sessionWorkStatePrimary.js';
import { AgentSessionRuntimeRetryV1Schema } from '../../runtime/agentSessionRuntimeRetryV1.js';
import { SessionRuntimeScheduledWakeOutcomeSchema } from '../runtime/activity/sessionRuntimeActivity.js';

import {
  SessionWorkStateItemKindV1Schema,
  SessionWorkStateStatusV1Schema,
} from '../work/state/sessionWorkStateV1.js';

/**
 * The one bounded, transcript-free current view of a Session (Lane 09A, AWR-01).
 *
 * Awareness answers "what is this Session doing right now", not "should this viewer care".
 * Unread, personal urgency, My Work inclusion, badge eligibility and notification candidacy are
 * a DIFFERENT owner's decision (09B) and are composed BESIDE this result by the presentation
 * host — never folded into it. That separation is why every result schema here is `.strict()`:
 * a viewer-personal field smuggled into an awareness payload is a contract violation, not an
 * additive extension.
 *
 * Transcript-free is not content-free: `title`, `currentWork` and `workspace` can carry private
 * user content, so they are omitted whenever the caller could not open the Session's content.
 */
export const SESSION_AWARENESS_PROJECTION_VERSION_V1 = 1 as const;

/** Optional presentation detail; unknown details leave the generic runtime state usable. */
export const SessionRuntimeWorkStatusV1Schema = lazyZodSchema(() => z.union([
  z.literal('waiting_for_startup_lock'),
  z.strictObject({
    kind: z.literal('waiting_for_mcp_servers'),
    serverNames: z.array(NonBlankOpaqueIdentifierSchema).check(z.minLength(1)),
  }),
]));
export type SessionRuntimeWorkStatusV1 = z.infer<typeof SessionRuntimeWorkStatusV1Schema>;

export function readSessionRuntimeWorkStatusV1(agentState: unknown): SessionRuntimeWorkStatusV1 | null {
  if (!agentState || typeof agentState !== 'object') return null;
  const status = SessionRuntimeWorkStatusV1Schema.safeParse(Reflect.get(agentState, 'workStatus'));
  return status.success ? status.data : null;
}

export const SessionPeerWakePayerV1Schema = lazyZodSchema(() => z.enum(['team_connection', 'owner_account']));
export const SessionPeerWakeV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ kind: z.enum(['running', 'wakes_on_send']), payer: z.optional(SessionPeerWakePayerV1Schema) }),
  z.strictObject({ kind: z.literal('held_by_person') }),
]));
export type SessionPeerWakeV1 = z.infer<typeof SessionPeerWakeV1Schema>;

/** Whole-Session lifecycle, independent of whether its runtime process is reachable. */
export const SessionAwarenessLifecycleV1Schema = lazyZodSchema(() => z.enum([
  'active',
  'ready',
  'failed',
  'cancelled',
  'archived',
  'unknown',
]));
export type SessionAwarenessLifecycleV1 = z.infer<typeof SessionAwarenessLifecycleV1Schema>;

/**
 * What the Session's runtime is doing. `background_active` is deliberately distinct from
 * `working`: provider background activity must never be presented as an active primary turn
 * (AWI-15). `unknown` means we have no runtime evidence and is never collapsed to `idle`.
 */
export const SessionAwarenessRuntimeV1Schema = lazyZodSchema(() => z.enum([
  'working',
  'background_active',
  'waiting',
  'idle',
  'offline',
  'unknown',
]));
export type SessionAwarenessRuntimeV1 = z.infer<typeof SessionAwarenessRuntimeV1Schema>;

/** How current the runtime evidence itself is, orthogonal to what that evidence says. */
export const SessionAwarenessFreshnessV1Schema = lazyZodSchema(() => z.enum(['live', 'stale', 'offline', 'unknown']));
export type SessionAwarenessFreshnessV1 = z.infer<typeof SessionAwarenessFreshnessV1Schema>;

/**
 * The single operational state a compact surface shows. Concurrent facts survive in `reasons`;
 * this field only says which one wins one row of space.
 */
export const SESSION_AWARENESS_OPERATIONAL_PRIMARY_PRECEDENCE_V1 = [
  'failed',
  'permission_required',
  'action_required',
  'usage_limited',
  'working',
  'ready',
  'pending_input',
  'none',
] as const;
export const SessionAwarenessOperationalPrimaryV1Schema = lazyZodSchema(() => z.enum(
  SESSION_AWARENESS_OPERATIONAL_PRIMARY_PRECEDENCE_V1,
));
export type SessionAwarenessOperationalPrimaryV1 = z.infer<
  typeof SessionAwarenessOperationalPrimaryV1Schema
>;

/** Canonical compact-surface ordering; consumers must not restate this ladder. */
export function readSessionAwarenessOperationalPrimaryRankV1(
  primary: SessionAwarenessOperationalPrimaryV1,
): number {
  return SESSION_AWARENESS_OPERATIONAL_PRIMARY_PRECEDENCE_V1.length
    - SESSION_AWARENESS_OPERATIONAL_PRIMARY_PRECEDENCE_V1.indexOf(primary);
}

/**
 * Closed set of concurrent operational facts. This is a bounded product domain, not a generic
 * `Condition[]` framework: adding a member is a deliberate contract change.
 */
export const SessionOperationalReasonV1Schema = lazyZodSchema(() => z.enum([
  'failed',
  'usage_limited',
  'permission_required',
  'action_required',
  'blocked_input',
  'working',
  'resuming',
  'background_activity',
  'ready',
  'pending_input',
  'runtime_offline',
  'runtime_stale',
  'runtime_unservable',
  'cloud_disconnected',
  'archived',
  'content_locked',
]));
export type SessionOperationalReasonV1 = z.infer<typeof SessionOperationalReasonV1Schema>;

/**
 * Content-key state as reported by the incumbent decryption owner. `ready` may only be supplied
 * by a caller that actually opened the envelope — key presence is not proof of decryption, and a
 * mode/content inconsistency reports `repair_needed` rather than degrading to `plain`.
 */
export const SessionAwarenessEncryptionV1Schema = lazyZodSchema(() => z.enum([
  'plain',
  'ready',
  'preparing',
  'repair_needed',
  'locked',
  'access_pending',
  'setup_required',
  'content_unavailable',
  'unknown',
]));
export type SessionAwarenessEncryptionV1 = z.infer<typeof SessionAwarenessEncryptionV1Schema>;

/** Whether this projection could see everything it describes. */
export const SessionAwarenessAvailabilityV1Schema = lazyZodSchema(() => z.enum(['complete', 'partial', 'locked']));
export type SessionAwarenessAvailabilityV1 = z.infer<typeof SessionAwarenessAvailabilityV1Schema>;

export const SessionAwarenessWorkHeadlineV1Schema = lazyZodSchema(() => z.strictObject({
    title: z.string().check(z.minLength(1)),
    itemId: z.optional(z.string().check(z.minLength(1))),
    kind: z.optional(SessionWorkStateItemKindV1Schema),
    status: z.optional(SessionWorkStateStatusV1Schema),
    activeWorkflowRunCount: z.optional(z.number().check(z.int(), z.nonnegative())),
  }));
export type SessionAwarenessWorkHeadlineV1 = z.infer<typeof SessionAwarenessWorkHeadlineV1Schema>;

/**
 * Lineage stays discriminated. A fork origin, a subagent custody record and an intentional
 * inter-Session message provenance are different facts, and collapsing them into `parent` would
 * make a subagent record look like a child Session.
 */
export const SessionAwarenessLineageV1Schema = lazyZodSchema(() => z.strictObject({
    relation: z.enum(['fork', 'replay']),
    sourceSessionId: z.optional(z.string().check(z.minLength(1))),
  }));
export type SessionAwarenessLineageV1 = z.infer<typeof SessionAwarenessLineageV1Schema>;

/** Immutable creation provenance is control data, independent of private lineage. */
export const SessionAwarenessOriginV1Schema = lazyZodSchema(() => z.strictObject({
  kind: SessionOriginKindV1Schema,
  runId: z.optional(ExecutionRunIdSchema),
  discussionParticipant: z.optional(SessionDiscussionParticipantV1Schema),
}).check(z.superRefine((origin, context) => {
  if ((origin.kind === 'discussion') !== (origin.discussionParticipant !== undefined)) {
    context.addIssue({ code: 'custom', path: ['discussionParticipant'], message: 'Discussion origin requires its exact participant slot' });
  }
  if (origin.runId !== undefined && origin.kind !== 'run_step') {
    context.addIssue({ code: 'custom', path: ['runId'], message: 'Only workflow steps name a server Run' });
  }
})));
export type SessionAwarenessOriginV1 = z.infer<typeof SessionAwarenessOriginV1Schema>;

export const SessionAwarenessWorkspaceV1Schema = lazyZodSchema(() => z.strictObject({
    machineId: z.optional(z.string().check(z.minLength(1))),
    projectName: z.optional(z.string().check(z.minLength(1))),
    path: z.optional(z.string().check(z.minLength(1))),
    worktreeName: z.optional(z.string().check(z.minLength(1))),
  }));
export type SessionAwarenessWorkspaceV1 = z.infer<typeof SessionAwarenessWorkspaceV1Schema>;

export const SessionAwarenessOperationalV1Schema = lazyZodSchema(() => z.strictObject({
    primary: SessionAwarenessOperationalPrimaryV1Schema,
    reasons: z.array(SessionOperationalReasonV1Schema),
  }));
export type SessionAwarenessOperationalV1 = z.infer<typeof SessionAwarenessOperationalV1Schema>;

export const SessionAwarenessProjectionV1Schema = lazyZodSchema(() => z.strictObject({
  peerWake: z.optional(SessionPeerWakeV1Schema),
    v: z.literal(SESSION_AWARENESS_PROJECTION_VERSION_V1),
    sessionId: z.string().check(z.minLength(1)),
    origin: z.optional(SessionAwarenessOriginV1Schema),
    title: z.optional(z.string().check(z.minLength(1))),
    statusReason: z.optional(z.string()),
    nowLine: z.optional(z.string()),
    nowLineKind: z.optional(z.enum(['note', 'task', 'goal'])),
    statusReasonSetAt: z.optional(z.number().check(z.int(), z.positive())),
    staleSinceObservationAtMs: z.optional(z.number().check(z.int(), z.positive())),
    turnRetry: z.optional(AgentSessionRuntimeRetryV1Schema),
    progress: z.optional(z.strictObject({
      ...SessionStatusProgressV1Schema.shape,
      dim: z.boolean(),
      complete: z.boolean(),
    })),
    lifecycle: SessionAwarenessLifecycleV1Schema,
    processTerminalState: z.optional(z.literal('stopped')),
    scheduledWakeOutcome: z.optional(SessionRuntimeScheduledWakeOutcomeSchema),
    runtime: SessionAwarenessRuntimeV1Schema,
    workStatus: z.optional(z.literal('waiting_for_startup_lock')),
    freshness: SessionAwarenessFreshnessV1Schema,
    operational: SessionAwarenessOperationalV1Schema,
    currentWork: z.optional(SessionAwarenessWorkHeadlineV1Schema),
    taskProgress: z.optional(SessionTaskProgressV1Schema),
    runningWorkCount: z.optional(z.number().check(z.int(), z.positive())),
    lineage: z.optional(SessionAwarenessLineageV1Schema),
    workspace: z.optional(SessionAwarenessWorkspaceV1Schema),
    encryption: SessionAwarenessEncryptionV1Schema,
    availability: SessionAwarenessAvailabilityV1Schema,
    manager: z.optional(SessionManagerV1Schema),
    managedSessions: z.optional(SessionManagedSessionsV1Schema),
    pendingReviewRuns: z.optional(z.number().check(z.int(), z.nonnegative())),
  }));
export type SessionAwarenessProjectionV1 = z.infer<typeof SessionAwarenessProjectionV1Schema>;
