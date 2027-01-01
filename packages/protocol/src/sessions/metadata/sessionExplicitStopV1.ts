import { SessionGuardStateV1StoredSchema } from '../../machines/guard/sessionGuardStateV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import type { ActionExecutorContext } from '../../actions/executor/types.js';
import { readSessionAccessProjectionRoleV1 } from '../access/sessionEffectiveAccessV1.js';
import { readSessionManagerSessionIdV1 } from '../follow/sessionManagerV1.js';
import { SessionSpawnLaunchErrorV1Schema } from '../creation/sessionSpawnLaunchErrorV1.js';
import { sessionUsesCloudRuntime } from './compat/runtimeDescriptorMetadata.js';

/** Resource/lifecycle Stop frees the runner; explicit Stop also holds future automatic wake. */
export type SessionStopIntent = 'explicit_stop' | 'lifecycle_control';

const OBSERVER_ONLY_STOP_REFUSAL = Object.freeze({
  ok: false,
  errorCode: 'unsupported_action',
  error: 'unsupported_action:session.stop',
} as const);

export type SessionExplicitStopRefusal = typeof OBSERVER_ONLY_STOP_REFUSAL;

/** Direct Stop requires a confirmed Session stop. Cloud observation can only retire the local observer. */
export function readSessionExplicitStopRefusal(metadata: unknown): SessionExplicitStopRefusal | null {
  return sessionUsesCloudRuntime(metadata) ? OBSERVER_ONLY_STOP_REFUSAL : null;
}

function readStopAuthorSessionId(context: ActionExecutorContext | undefined): string | undefined {
  const caller = context?.actionCaller;
  if (caller?.kind === 'session') return caller.sessionId;
  const starter = caller?.kind === 'workflowRun' ? caller.authorization.principal : undefined;
  return starter?.kind === 'session' ? starter.sessionId : undefined;
}

/** Classifies an admitted Stop author; Action dispatch and Home own target scope. */
export function resolveSessionExplicitControlIntent(input: Readonly<{
  rawSession: Readonly<{ id: string }>;
  executionAuthority?: ActionExecutorContext['authority'];
  actionContext?: ActionExecutorContext;
  /** Caller supplied by an ingress that already verified the installed Session origin. */
  admittedSessionCaller?: Readonly<{ kind: 'session'; sessionId: string }>;
}>): 'person' | 'manager' | 'automatic' | 'unauthorized' | 'self_stop_forbidden' {
  const caller = input.actionContext?.actionCaller;
  const admittedCaller = input.admittedSessionCaller ?? input.actionContext?.agentStartContext?.caller;
  if (caller?.kind === 'session') {
    if (admittedCaller?.kind !== 'session' || admittedCaller.sessionId !== caller.sessionId) return 'unauthorized';
  }
  const authorSessionId = readStopAuthorSessionId(input.actionContext);
  if (authorSessionId !== undefined) return input.rawSession.id === authorSessionId ? 'self_stop_forbidden' : 'manager';
  return (input.actionContext?.authority ?? input.executionAuthority) === 'account_automation'
    ? 'automatic' : 'person';
}

/** Resolve control intent before a Session publisher can Resume. */
export function resolveSessionResumeControlIntent(input: Parameters<typeof resolveSessionExplicitControlIntent>[0] & Readonly<{
  rawSession: Readonly<{
    id: string;
    archivedAt?: unknown;
    manager?: Readonly<{ sessionId: string }> | null;
  }> & Parameters<typeof readSessionAccessProjectionRoleV1>[0];
  metadata: unknown;
  localPersonStopAt?: number;
}>): 'person' | 'manager' | 'automatic' | 'session_archived' | 'held_by_person' | 'other_persons_session' | 'authority_unavailable' {
  if (input.rawSession.archivedAt !== null && input.rawSession.archivedAt !== undefined) return 'session_archived';
  const stop = readSessionExplicitStopV1FromMetadata(input.metadata);
  if (stop && 'status' in stop) return 'authority_unavailable';
  // An Agent resumes any Session of its own person. It starts another person's only when it leads that Session.
  const caller = input.actionContext?.actionCaller;
  if (caller?.kind === 'session' && readSessionAccessProjectionRoleV1(input.rawSession) !== 'owner'
    && readSessionManagerSessionIdV1(input.rawSession) !== caller.sessionId) return 'other_persons_session';
  const intent = resolveSessionExplicitControlIntent(input);
  if (intent === 'unauthorized' || intent === 'self_stop_forbidden') return 'authority_unavailable';
  // Only a named present user authors a Resume. Stop keeps its own default,
  // where an unnamed author errs toward recording the hold.
  const resumeIntent = intent === 'person' && (input.actionContext?.authority ?? input.executionAuthority) !== 'present_user'
    ? 'automatic' : intent;
  if ((stop || input.localPersonStopAt !== undefined)
    && (resumeIntent === 'automatic' || resumeIntent === 'manager' && !stop?.managerSessionId)) return 'held_by_person';
  return resumeIntent;
}

export const SESSION_EXPLICIT_STOP_METADATA_KEY = 'sessionExplicitStopV1' as const;

export const SessionExplicitStopV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  cause: z.literal('explicit_stop'),
  requestId: z.string().check(z.trim(), z.minLength(1)),
  requestedAtMs: z.number().check(z.int(), z.nonnegative()),
  /** Present only when an admitted managing Session authored Stop. Legacy holds are person-only. */
  managerSessionId: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));
export type SessionExplicitStopV1 = z.infer<typeof SessionExplicitStopV1Schema>;

/** Validates the admitted author before deciding whether this Stop authors a hold. */
export function buildSessionStopHoldV1(input: Parameters<typeof resolveSessionExplicitControlIntent>[0] & Readonly<{
  stopIntent: SessionStopIntent;
  requestId: string;
  requestedAtMs: number;
}>): Readonly<{ kind: 'refused'; reason: 'unauthorized' | 'self_stop_forbidden' }>
  | Readonly<{ kind: 'no_hold' }> | Readonly<{ kind: 'hold'; stop: SessionExplicitStopV1 }> {
  const author = resolveSessionExplicitControlIntent(input);
  if (author === 'unauthorized' || author === 'self_stop_forbidden') return { kind: 'refused', reason: author };
  if (input.stopIntent === 'lifecycle_control' || author === 'automatic') return { kind: 'no_hold' };
  return { kind: 'hold', stop: SessionExplicitStopV1Schema.parse({
    v: 1, cause: 'explicit_stop', requestId: input.requestId, requestedAtMs: input.requestedAtMs,
    ...(author === 'manager' ? { managerSessionId: readStopAuthorSessionId(input.actionContext) } : {}),
  }) };
}

export const SessionAutoResumeRefusalV1Schema = lazyZodSchema(() => z.enum([
  'held_by_person', 'archived', 'machine_unavailable', 'authority_unavailable',
]));
export type SessionAutoResumeRefusalV1 = z.infer<typeof SessionAutoResumeRefusalV1Schema>;
export type SessionAutoResumeAdmissionV1 = 'eligible' | SessionAutoResumeRefusalV1;

/** Read the existing presentation carrier; a refusal never grants launch or retry authority. */
export function readSessionAutoResumeRefusalV1(detail: unknown): SessionAutoResumeRefusalV1 | null {
  const launchError = SessionSpawnLaunchErrorV1Schema.safeParse(detail);
  return launchError.success ? SessionAutoResumeRefusalV1Schema.safeParse(launchError.data.code).data ?? null : null;
}

/** Shared by absent-runtime delivery and the machine's automatic launch owner. */
export function resolveSessionAutoResumeAdmissionV1(input: Readonly<{
  metadata: unknown;
  archivedAt?: unknown;
  machineAvailable: boolean;
  authorityAvailable: boolean;
  /** Stop observed by the runner's Machine when the person's Account metadata is unavailable there. */
  localPersonStopAt?: number;
  /** Acceptance time supplied by the admitted person's Pending input. */
  personMessageAt?: number;
}>): SessionAutoResumeAdmissionV1 {
  if (input.archivedAt !== null && input.archivedAt !== undefined) return 'archived';
  if (!input.authorityAvailable) return 'authority_unavailable';
  const stop = readSessionExplicitStopV1FromMetadata(input.metadata);
  if (stop && 'status' in stop) return 'authority_unavailable';
  const stopAt = stop?.requestedAtMs ?? input.localPersonStopAt;
  if (stopAt !== undefined && (input.personMessageAt === undefined || stopAt > input.personMessageAt)) return 'held_by_person';
  if (!input.machineAvailable) return 'machine_unavailable';
  return 'eligible';
}

/** Pending inputs from colleagues wake an idle-stopped Session or an admitted managed computer. */
export function resolveGuestSessionAutoResumeAdmissionV1(
  input: Parameters<typeof resolveSessionAutoResumeAdmissionV1>[0] & Readonly<{ managedWakeAdmitted: boolean }>,
): SessionAutoResumeAdmissionV1 | 'not_idle' {
  const admission = resolveSessionAutoResumeAdmissionV1(input);
  if (admission !== 'eligible' || input.managedWakeAdmitted) return admission;
  const guard = SessionGuardStateV1StoredSchema.safeParse(
    typeof input.metadata === 'object' && input.metadata && 'sessionGuardStateV1' in input.metadata
      ? input.metadata.sessionGuardStateV1 : undefined,
  ).data;
  // A requested idle Stop also counts: its record settles after the runner is gone.
  return guard?.kind === 'stopped' || guard?.kind === 'requested' ? 'eligible' : 'not_idle';
}

/** Absent means never explicitly stopped. Malformed state is not absence. */
export function readSessionExplicitStopV1FromMetadata(metadata: unknown):
  | SessionExplicitStopV1 | Readonly<{ status: 'invalid' }> | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return { status: 'invalid' };
  const raw = (metadata as Record<string, unknown>)[SESSION_EXPLICIT_STOP_METADATA_KEY];
  if (raw === undefined) return null;
  const parsed = SessionExplicitStopV1Schema.safeParse(raw);
  return parsed.success ? parsed.data : { status: 'invalid' };
}

/** The only part of a person's Stop that the owner list display needs. */
export function projectPersonExplicitStopAtMs(
  stop: ReturnType<typeof readSessionExplicitStopV1FromMetadata> | undefined,
): number | undefined {
  return stop && !('status' in stop) && stop.managerSessionId === undefined ? stop.requestedAtMs : undefined;
}

/**
 * Why a send waits under a Stop hold (its held `failureCause.errorCode`): a person's Stop, or a
 * managing Session's Stop. Readers switch over every cause through `readSessionInputHeldCauseV1`.
 */
export const SESSION_INPUT_HELD_CAUSES_V1 = ['held_by_person', 'held_by_manager'] as const;
export type SessionInputHeldCauseV1 = (typeof SESSION_INPUT_HELD_CAUSES_V1)[number];
export function readSessionInputHeldCauseV1(code: unknown): SessionInputHeldCauseV1 | null {
  return SESSION_INPUT_HELD_CAUSES_V1.find((cause) => cause === code) ?? null;
}

/** Whose Stop holds the Session; an unreadable hold or metadata reads as a person's. Null without a hold. */
export function readSessionStopHoldCauseV1(metadata: unknown): SessionInputHeldCauseV1 | null {
  const stop = readSessionExplicitStopV1FromMetadata(metadata);
  if (stop === null) return null;
  return 'status' in stop || stop.managerSessionId === undefined ? 'held_by_person' : 'held_by_manager';
}

export function writeSessionExplicitStopV1ToMetadata<M extends Record<string, unknown>>(
  metadata: M, stop: SessionExplicitStopV1,
): M & Record<typeof SESSION_EXPLICIT_STOP_METADATA_KEY, SessionExplicitStopV1> {
  return { ...metadata, [SESSION_EXPLICIT_STOP_METADATA_KEY]: SessionExplicitStopV1Schema.parse(stop) };
}

/** A managing Session's Stop never replaces a person's hold, which only a person resumes; a person's Stop replaces any hold. */
export function recordSessionStopHoldV1<M extends Record<string, unknown>>(metadata: M, stop: SessionExplicitStopV1): M {
  if (stop.managerSessionId !== undefined && readSessionStopHoldCauseV1(metadata) === 'held_by_person') return metadata;
  return writeSessionExplicitStopV1ToMetadata(metadata, stop);
}

/** A completed older resume cannot clear a newer Stop. */
export function clearSessionExplicitStopV1FromMetadata<M extends Record<string, unknown>>(
  metadata: M, expectedRequestId: string,
): M {
  const current = readSessionExplicitStopV1FromMetadata(metadata);
  if (!current || 'status' in current || current.requestId !== expectedRequestId) return metadata;
  const next: M = { ...metadata };
  const fields: Record<string, unknown> = next;
  delete fields[SESSION_EXPLICIT_STOP_METADATA_KEY];
  return next;
}
