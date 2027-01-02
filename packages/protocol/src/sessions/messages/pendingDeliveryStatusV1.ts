import { SESSION_PENDING_PREPARED_FIRST_RESEND_REQUIRED_REASONS_V1 } from '../pending/preparedFirstWaitingV1.js';
import { SPAWN_SESSION_ERROR_DETAIL_KINDS, readSpawnSessionRefusalCode, type SpawnSessionErrorDetail, type SpawnSessionErrorDetailKind } from '../spawnSession.js';
import { SessionSpawnChildExitV1Schema, SessionSpawnLaunchErrorV1Schema } from '../creation/sessionSpawnLaunchErrorV1.js';
import { SessionRuntimeFailureCauseV1Schema, SessionRuntimeIssueV1Schema, type SessionRuntimeIssueV1 } from '../control/runtimeIssueV1.js';
import { readUnsentDirectShareWithdrawalV1 } from '../control/runtimeIssueMetadataV1.js';
import { SpawnFailureV1Schema } from '../../machines/processes/spawnFailureV1.js';
import { ProviderErrorV1Schema } from '../../providers/errors.js';
import { ConnectedServiceUxDiagnosticCurrentV1Schema, type ConnectedServiceUxDiagnosticV1 } from '../../connect/connectedServiceUxDiagnostics.js';
import { readTeamCredentialRefusalCodeV1 } from '../../teams/credentials/sessionBindingRejectionV1.js';
import type { PendingDeliveryBlockedReason } from './pendingDeliveryBlockedReason.js';
import { DIRECT_SIGN_IN_RESTART_FAILURE_PHASE, normalizePendingDeliveryBlockedReason } from './pendingDeliveryBlockedReason.js';
import { PendingLocalIdSchema } from '../pending/pendingLocalId.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';

const K = SPAWN_SESSION_ERROR_DETAIL_KINDS;
const DETAILED_FAILURE_CAUSE_KINDS = [K.LAUNCH_ERROR, K.SPAWN_FAILURE, K.PROVIDER_ERROR,
  K.CONNECTED_SERVICE_RESUME_UNREACHABLE, K.CONNECTED_SERVICE_UX_DIAGNOSTIC] as const;
type KindOnlyFailureCauseKind = Exclude<SpawnSessionErrorDetailKind, (typeof DETAILED_FAILURE_CAUSE_KINDS)[number]>;
const KIND_ONLY_FAILURE_CAUSE_KINDS = Object.values(K).filter((kind): kind is KindOnlyFailureCauseKind =>
  !(DETAILED_FAILURE_CAUSE_KINDS as readonly string[]).includes(kind));

/** The UI-actionable part of a connected-service diagnostic; free-form `diagnostics` and ids stay local. */
const PendingDeliveryFailureUxDiagnosticV1Schema = lazyZodSchema(() => {
  const { code, failurePhase, source, retryable, suggestedActions } = ConnectedServiceUxDiagnosticCurrentV1Schema.shape;
  return z.strictObject({ code, failurePhase, source, retryable, suggestedActions });
});

/** Native provider codes are kept only when they are code-shaped, never prose. */
const PROVIDER_ERROR_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u;
const PendingDeliveryFailureRuntimeCauseV1Schema = lazyZodSchema(() => {
  const { providerErrorMessage: _message, providerErrorCode: _code, ...typed } = SessionRuntimeFailureCauseV1Schema.shape;
  return z.strictObject({ ...typed,
    providerErrorCode: z.optional(z.union([z.string().check(z.regex(PROVIDER_ERROR_CODE_PATTERN)), z.number().check(z.int())])) });
});

/**
 * Content-free cause of a refused resume, stored in plaintext beside the Pending input.
 * The server never holds E2EE Session content: no message prose, child stderr, cwd,
 * profile ids or free-form diagnostics. The full spawn detail stays on the requesting CLI.
 */
export const PendingDeliveryFailureCauseV1Schema = lazyZodSchema(() => {
  const launch = SessionSpawnLaunchErrorV1Schema.shape;
  const childExit = SessionSpawnChildExitV1Schema.shape;
  const spawnFailure = SpawnFailureV1Schema.shape;
  const typedSpawnFailure = z.strictObject({ reason: spawnFailure.reason, errno: spawnFailure.errno });
  return z.union([
    z.strictObject({
      kind: z.literal(K.LAUNCH_ERROR), code: launch.code, subtype: launch.subtype, rpcErrorCode: launch.rpcErrorCode,
      connectionPhase: launch.connectionPhase, currentnessFailure: launch.currentnessFailure,
      childExit: z.optional(z.strictObject({ code: childExit.code, signal: childExit.signal })),
      spawnFailure: z.optional(typedSpawnFailure),
      failureCause: z.optional(PendingDeliveryFailureRuntimeCauseV1Schema),
      uxDiagnostic: z.optional(PendingDeliveryFailureUxDiagnosticV1Schema),
    }),
    z.strictObject({ kind: z.literal(K.SPAWN_FAILURE), reason: spawnFailure.reason, errno: spawnFailure.errno }),
    z.strictObject({ kind: z.literal(K.PROVIDER_ERROR), providerError: ProviderErrorV1Schema }),
    z.strictObject({
      kind: z.enum([K.CONNECTED_SERVICE_RESUME_UNREACHABLE, K.CONNECTED_SERVICE_UX_DIAGNOSTIC]),
      uxDiagnostic: PendingDeliveryFailureUxDiagnosticV1Schema,
    }),
    z.strictObject({ kind: z.enum(KIND_ONLY_FAILURE_CAUSE_KINDS as [KindOnlyFailureCauseKind, ...KindOnlyFailureCauseKind[]]) }),
  ]);
});
export type PendingDeliveryFailureCauseV1 = z.infer<typeof PendingDeliveryFailureCauseV1Schema>;

function projectUxDiagnostic(diagnostic: ConnectedServiceUxDiagnosticV1): z.infer<typeof PendingDeliveryFailureUxDiagnosticV1Schema> {
  const { code, failurePhase, source, retryable, suggestedActions } = diagnostic;
  return { code, failurePhase, source, retryable, suggestedActions };
}

/** The one projection from a local spawn detail into the server-stored cause. */
export function projectPendingDeliveryFailureCauseV1(detail: SpawnSessionErrorDetail): PendingDeliveryFailureCauseV1 {
  switch (detail.kind) {
    case K.SESSION_CREATION_TEAM_CREDENTIAL_REFUSED:
      return { kind: K.LAUNCH_ERROR, code: readSpawnSessionRefusalCode(detail) ?? detail.code };
    case K.LAUNCH_ERROR: {
      const failureCause = detail.failureCause;
      const providerErrorCode = failureCause?.providerErrorCode;
      const { providerErrorMessage: _message, providerErrorCode: _code, ...typedFailureCause } = failureCause ?? {};
      return {
        kind: detail.kind, code: detail.teamCredential ? readSpawnSessionRefusalCode(detail) ?? detail.code : detail.code,
        ...(detail.subtype ? { subtype: detail.subtype } : {}),
        ...(detail.rpcErrorCode ? { rpcErrorCode: detail.rpcErrorCode } : {}),
        ...(detail.connectionPhase ? { connectionPhase: detail.connectionPhase } : {}),
        ...(detail.currentnessFailure ? { currentnessFailure: detail.currentnessFailure } : {}),
        ...(detail.childExit ? { childExit: { code: detail.childExit.code, signal: detail.childExit.signal } } : {}),
        ...(detail.spawnFailure ? { spawnFailure: { reason: detail.spawnFailure.reason,
          ...(detail.spawnFailure.errno ? { errno: detail.spawnFailure.errno } : {}) } } : {}),
        ...(failureCause ? { failureCause: { ...typedFailureCause, phase: failureCause.phase, failureReason: failureCause.failureReason,
          ...(typeof providerErrorCode === 'number' || (typeof providerErrorCode === 'string' && PROVIDER_ERROR_CODE_PATTERN.test(providerErrorCode))
            ? { providerErrorCode } : {}) } } : {}),
        ...(detail.uxDiagnostic ? { uxDiagnostic: projectUxDiagnostic(detail.uxDiagnostic) } : {}),
      };
    }
    case K.SPAWN_FAILURE:
      return { kind: detail.kind, reason: detail.reason, ...(detail.errno ? { errno: detail.errno } : {}) };
    case K.PROVIDER_ERROR: {
      const { sourceProfileId: _sourceProfileId, ...providerError } = detail.providerError;
      return { kind: detail.kind, providerError };
    }
    case K.CONNECTED_SERVICE_RESUME_UNREACHABLE:
    case K.CONNECTED_SERVICE_UX_DIAGNOSTIC:
      return { kind: detail.kind, uxDiagnostic: projectUxDiagnostic(detail.uxDiagnostic) };
    default:
      return { kind: detail.kind };
  }
}

/** Definite pre-runner refusal retained with the original Pending input. */
export const PendingDeliveryFailureV1Schema = lazyZodSchema(() => z.strictObject({
  code: z.literal('resume_failed'),
  errorDetail: z.optional(PendingDeliveryFailureCauseV1Schema),
}));
export type PendingDeliveryFailureV1 = z.infer<typeof PendingDeliveryFailureV1Schema>;

/** The retained cause as the issue that readers of the refused input's outcome present. */
export function projectPendingDeliveryFailureRuntimeIssueV1(
  cause: PendingDeliveryFailureV1['errorDetail'], occurredAt: number,
): SessionRuntimeIssueV1 | undefined {
  if (cause?.kind !== K.LAUNCH_ERROR) return undefined;
  const { code, failureCause } = cause;
  // A runner that ended before it was ready can carry the refusal that ended it.
  const refusalCode = readSpawnSessionRefusalCode({
    kind: K.LAUNCH_ERROR, code, message: code, ...(failureCause ? { failureCause } : {}),
  }) ?? code;
  return { v: 1, scope: 'primary_session', status: 'failed',
    source: readTeamCredentialRefusalCodeV1(refusalCode) ? 'team_credential' : 'dependency_failure',
    occurredAt, code: refusalCode, ...(failureCause ? { failureCause } : {}) };
}

/** Read-only custody eligibility; recovery mutations still check current server state. */
export const PendingDeliveryRecoveryV1Schema = lazyZodSchema(() => z.strictObject({
  canSendAsNew: z.boolean(),
  restoreBlocked: z.optional(z.literal(true)),
}));
export type PendingDeliveryRecoveryV1 = z.infer<typeof PendingDeliveryRecoveryV1Schema>;

export type PendingDeliveryDetailV1 = 'custody_observed' | 'awaiting_acceptance';

export type PendingDeliveryStatusV1 =
  | Readonly<{ status: 'queued'; runtimeIssueV1?: SessionRuntimeIssueV1 }>
  | Readonly<{ status: 'delivering'; detail?: PendingDeliveryDetailV1; runtimeIssueV1?: SessionRuntimeIssueV1 }>
  | Readonly<{ status: 'external_handoff' }>
  | Readonly<{ status: 'blocked'; reason: PendingDeliveryBlockedReason; disposition?: 'rejected_before_effect'; runtimeIssueV1?: SessionRuntimeIssueV1 }>
  | Readonly<{ status: 'discarded'; reason: string | null; runtimeIssueV1?: SessionRuntimeIssueV1 }>;

const PENDING_DELIVERY_RESOLVED_REASONS_V1 = ['provider_accepted', 'materialized', 'manual_handled'] as const;
export type PendingDeliveryResolvedReasonV1 = (typeof PENDING_DELIVERY_RESOLVED_REASONS_V1)[number];
export type PendingDeliveryArchivedUncertaintyReasonV1 = 'dismissed_uncertain' | 'resent_as_new';

export const PENDING_DELIVERY_HIDDEN_DISCARDED_REASONS_V1 = ['resent_as_new', 'session_input_muted',
  ...SESSION_PENDING_PREPARED_FIRST_RESEND_REQUIRED_REASONS_V1, ...PENDING_DELIVERY_RESOLVED_REASONS_V1] as const;
const pendingDeliveryHiddenDiscardedReasonsV1 = new Set<string>(PENDING_DELIVERY_HIDDEN_DISCARDED_REASONS_V1);

/** Home releases these foreground blocks to the Session's next publisher. */
export function isPendingDeliveryAwaitingSuccessorV1(status: PendingDeliveryStatusV1): boolean {
  return status.status === 'blocked' && (status.reason === 'host_retired_before_dispatch'
    || (status.reason === 'runtime_config_blocked'
      && status.runtimeIssueV1?.failureCause?.actionCause?.phase === DIRECT_SIGN_IN_RESTART_FAILURE_PHASE));
}

export type PendingDeliveryStatusTransitionTargetV1 =
  | PendingDeliveryStatusV1
  | Readonly<{
      status: 'resolved';
      reason: 'provider_accepted';
    }>
  | Readonly<{
      status: 'resolved';
      reason: Exclude<PendingDeliveryResolvedReasonV1, 'provider_accepted'>;
    }>;

export type PendingDeliveryStatusPersistedFieldsV1 = Readonly<{
  status?: unknown;
  deliveryState?: unknown;
  deliveryBlockedReason?: unknown;
  discardedReason?: unknown;
  deliveryFailure?: unknown;
}>;

export type PendingDeliveryStatusPersistedProjectionV1 = Readonly<{
  status: 'queued' | 'discarded';
  deliveryState: 'delivering' | 'external_handoff' | 'blocked' | null;
  deliveryBlockedReason: PendingDeliveryBlockedReason | null;
  discardedReason: string | null;
}>;

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function readPendingDeliveryDetailV1(value: unknown): PendingDeliveryDetailV1 | null {
  return value === 'custody_observed' || value === 'awaiting_acceptance' ? value : null;
}

function readPendingDeliveryRuntimeIssue(issueValue: unknown): { runtimeIssueV1?: SessionRuntimeIssueV1 } {
  if (issueValue == null) return {};
  const issue = SessionRuntimeIssueV1Schema.safeParse(issueValue);
  return issue.success ? { runtimeIssueV1: issue.data } : {};
}

function readPendingDeliveryDisposition(
  value: unknown, issue: SessionRuntimeIssueV1 | undefined,
): { disposition?: 'rejected_before_effect' } {
  return (value && typeof value === 'object' && 'disposition' in value && value.disposition === 'rejected_before_effect')
    || readUnsentDirectShareWithdrawalV1(issue) ? { disposition: 'rejected_before_effect' } : {};
}

export function normalizePendingDeliveryStatusV1(fields: PendingDeliveryStatusPersistedFieldsV1): PendingDeliveryStatusV1 {
  if (fields.status === 'discarded') {
    const reason = readNonEmptyString(fields.discardedReason);
    return {
      status: 'discarded', reason,
      ...(reason === 'attachment_unavailable' ? readPendingDeliveryRuntimeIssue(fields.deliveryFailure) : {}),
    };
  }

  if (fields.status !== 'queued') {
    return { status: 'queued' };
  }

  if (fields.deliveryState === 'delivering') {
    return { status: 'delivering', detail: 'awaiting_acceptance', ...readPendingDeliveryRuntimeIssue(fields.deliveryFailure) };
  }
  if (fields.deliveryState === 'external_handoff') {
    return { status: 'external_handoff' };
  }

  if (fields.deliveryState === 'blocked') {
    const failure = readPendingDeliveryRuntimeIssue(fields.deliveryFailure);
    return { status: 'blocked', reason: normalizePendingDeliveryBlockedReason(fields.deliveryBlockedReason) ?? 'unknown',
      ...failure, ...readPendingDeliveryDisposition(fields.deliveryFailure, failure.runtimeIssueV1) };
  }

  return { status: 'queued', ...readPendingDeliveryRuntimeIssue(fields.deliveryFailure) };
}

export function parsePendingDeliveryStatusV1(value: unknown): PendingDeliveryStatusV1 | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.status === 'queued') {
    return { status: 'queued', ...readPendingDeliveryRuntimeIssue(record.runtimeIssueV1) };
  }
  if (record.status === 'delivering') {
    const detail = readPendingDeliveryDetailV1(record.detail);
    return { status: 'delivering', ...(detail ? { detail } : {}), ...readPendingDeliveryRuntimeIssue(record.runtimeIssueV1) };
  }
  if (record.status === 'external_handoff') {
    return { status: 'external_handoff' };
  }
  if (record.status === 'blocked') {
    const failure = readPendingDeliveryRuntimeIssue(record.runtimeIssueV1);
    return { status: 'blocked', reason: normalizePendingDeliveryBlockedReason(record.reason) ?? 'unknown',
      ...failure, ...readPendingDeliveryDisposition(record, failure.runtimeIssueV1) };
  }
  if (record.status === 'discarded') {
    return { status: 'discarded', reason: readNonEmptyString(record.reason),
      ...readPendingDeliveryRuntimeIssue(record.runtimeIssueV1) };
  }
  return null;
}

export function pendingDeliveryStatusV1ToPersistedFields(
  status: PendingDeliveryStatusV1,
): PendingDeliveryStatusPersistedProjectionV1 {
  switch (status.status) {
    case 'queued':
      return { status: 'queued', deliveryState: null, deliveryBlockedReason: null, discardedReason: null };
    case 'delivering':
      return { status: 'queued', deliveryState: 'delivering', deliveryBlockedReason: null, discardedReason: null };
    case 'external_handoff':
      return { status: 'queued', deliveryState: 'external_handoff', deliveryBlockedReason: null, discardedReason: null };
    case 'blocked':
      return {
        status: 'queued',
        deliveryState: 'blocked',
        deliveryBlockedReason: status.reason,
        discardedReason: null,
      };
    case 'discarded':
      return { status: 'discarded', deliveryState: null, deliveryBlockedReason: null, discardedReason: status.reason };
  }
}

export function isPendingDeliveryProviderEffectPossibleV1(status: PendingDeliveryStatusV1): boolean {
  if (status.status === 'delivering' || status.status === 'external_handoff') return true;
  if (status.status !== 'blocked') return false;
  return status.reason === 'ambiguous_terminal_delivery'
    || status.reason === 'delivery_outcome_uncertain'
    || status.reason === 'team_access_removed'
    || status.reason === 'unknown';
}

export function isPendingDeliveryArchivedUncertaintyReasonV1(
  value: unknown,
): value is PendingDeliveryArchivedUncertaintyReasonV1 {
  return value === 'dismissed_uncertain' || value === 'resent_as_new';
}

/** A handled entry that stays, without its text, where the Home keeps no message row to prove the delivery. */
export function isPendingDeliveryRetainedResolutionV1(
  fields: PendingDeliveryStatusPersistedFieldsV1 | null | undefined,
): boolean {
  return fields?.status === 'discarded'
    && (PENDING_DELIVERY_RESOLVED_REASONS_V1 as readonly unknown[]).includes(fields.discardedReason);
}

export function shouldExposePendingDeliveryInDiscardedHistoryV1(status: PendingDeliveryStatusV1): boolean {
  return status.status === 'discarded'
    && !pendingDeliveryHiddenDiscardedReasonsV1.has(status.reason ?? '');
}

export function isPendingDeliveryStatusTransitionAllowedV1(
  from: PendingDeliveryStatusV1,
  to: PendingDeliveryStatusTransitionTargetV1,
): boolean {
  if (to.status === 'resolved') {
    if (to.reason === 'provider_accepted') {
      return from.status === 'delivering'
        || from.status === 'external_handoff'
        || from.status === 'blocked'
        || (from.status === 'discarded' && isPendingDeliveryArchivedUncertaintyReasonV1(from.reason));
    }
    if (to.reason === 'manual_handled') {
      return from.status === 'delivering' || from.status === 'external_handoff' || from.status === 'blocked';
    }
    return from.status === 'queued';
  }

  if (from.status === to.status) {
    return true;
  }

  if (from.status === 'queued') {
    return to.status === 'delivering' || to.status === 'blocked' || to.status === 'discarded';
  }

  if (from.status === 'delivering') {
    return to.status === 'blocked' || to.status === 'discarded';
  }
  if (from.status === 'external_handoff') {
    return to.status === 'blocked' || to.status === 'discarded';
  }

  if (from.status === 'blocked') {
    return to.status === 'queued' || to.status === 'discarded';
  }

  if (from.status === 'discarded' && (isPendingDeliveryArchivedUncertaintyReasonV1(from.reason)
    || isPendingDeliveryRetainedResolutionV1(pendingDeliveryStatusV1ToPersistedFields(from)))) {
    return false;
  }
  return to.status === 'queued';
}

/** A durable Pending row keeps its committed transcript twin provisional until delivery starts. */
export function doesPendingDeliveryOwnTranscriptV1(status: Pick<PendingDeliveryStatusV1, 'status'>): boolean {
    return status.status !== 'delivering' && status.status !== 'external_handoff';
}

export type PendingClaimCustody = Readonly<{
  custodyLocalIds?: readonly string[];
  acceptedCustodyLocalIds?: readonly string[];
}>;

export const PendingTogetherClaimSchema = lazyZodSchema(() => z.object({
  togetherWithLocalId: z.optional(PendingLocalIdSchema),
  togetherSessionPeersOnly: z.optional(z.literal(true)),
}));

export type PendingTogetherClaim = z.infer<typeof PendingTogetherClaimSchema>;

export const PendingClaimCustodySchema = lazyZodSchema(() => z.object({
  custodyLocalIds: z.optional(z.array(PendingLocalIdSchema)),
  acceptedCustodyLocalIds: z.optional(z.array(PendingLocalIdSchema)),
}).check(z.refine(({ custodyLocalIds, acceptedCustodyLocalIds }) => {
  if (!acceptedCustodyLocalIds?.length) return true;
  const held = new Set(custodyLocalIds);
  return acceptedCustodyLocalIds.every(localId => held.has(localId));
}, { path: ['acceptedCustodyLocalIds'], message: 'Accepted localIds must be held by the claiming publisher' })));
