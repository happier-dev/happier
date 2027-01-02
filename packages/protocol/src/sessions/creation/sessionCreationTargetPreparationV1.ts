import { createAnswerReadSchema } from '../../json/storedReadSchema.js';
import type { SessionManagerRefusalV1 } from '../follow/sessionManagerV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { SCM_OPERATION_ERROR_CODES } from '../../scm/operationError.js';
import { ScmWorktreeIncludeSummarySchema } from '../../scm/worktrees.js';
import { z } from '../../zodRuntimePolicy.js';
import { MACHINE_OWNER_SHARE_REQUIRED, MACHINE_SHARE_SYNC_PENDING } from '../../machines/machineAccessV1.js';
import { isRpcMachineAdmissionUnavailable, readRpcMachineOfflineRefusal, readRpcErrorCode, RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '../../rpc/errors.js';
import { ActionFailureCauseV1Schema, createActionExecuteFailureError, projectActionFailureCauseV1, type ActionExecuteFailure } from '../../actions/actionExecutionResult.js';

import { SessionAuthoringCheckoutCreationDraftV1Schema } from '../authoring/creationFieldsV1.js';
import { SessionExecutionTargetV1Schema } from './sessionExecutionTargetV1.js';
import { SessionDirectoryIntentV1Schema, SessionDirectoryPathIntentV1Schema, refineSessionDirectoryIntentCheckoutV1 } from './sessionDirectoryIntentV1.js';
import { SessionCreationTagV1Schema } from './sessionCreationIdentityV1.js';
import { projectSessionWorkspaceLaunchErrorV1, SessionSpawnLaunchErrorV1Schema } from './sessionSpawnLaunchErrorV1.js';
import type { SessionSpawnNewInputV2 } from './sessionSpawnNewInputV2.js';
import type { SessionSpawnNewResultV1 } from './sessionSpawnNewResultV1.js';
import type { SessionExecutionTargetV1 } from './sessionExecutionTargetV1.js';

/**
 * Host-only evidence that a user approved creation of this exact canonical
 * target directory. It is retained with the existing Action approval artifact,
 * never accepted from the public Session-spawn input, and is discarded once
 * the daemon has consumed it to materialize the directory.
 */
export const SessionCreationDirectoryApprovalV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  executionTarget: SessionExecutionTargetV1Schema,
  directory: SessionDirectoryPathIntentV1Schema,
}));
export type SessionCreationDirectoryApprovalV1 = z.infer<
  typeof SessionCreationDirectoryApprovalV1Schema
>;

export const SessionCreationTargetPreparationRequestV1Schema = lazyZodSchema(() => z.strictObject({
  directory: SessionDirectoryIntentV1Schema,
  /** Deliberate Session creation prepares its requester before the native folder read. */
  prepareAgentIsolationMember: z.optional(z.literal(true)),
  sessionCreationTag: z.optional(SessionCreationTagV1Schema),
  checkoutCreationDraft: z.optional(z.nullable(SessionAuthoringCheckoutCreationDraftV1Schema)),
}).check(z.superRefine(refineSessionDirectoryIntentCheckoutV1), z.superRefine((request, context) => {
  if (request.prepareAgentIsolationMember === true && !needsSessionCreationDirectoryApprovalPreflightV1(request)) {
    context.addIssue({ code: 'custom', path: ['prepareAgentIsolationMember'],
      message: 'Requester preparation requires a direct directory preflight' });
  }
})));
export type SessionCreationTargetPreparationRequestV1 = z.infer<
  typeof SessionCreationTargetPreparationRequestV1Schema
>;

export function buildSessionCreationDirectoryPreflightRequestV1(
  directory: SessionCreationTargetPreparationRequestV1['directory'],
) {
  return { directory, prepareAgentIsolationMember: true as const };
}

export const SessionCreationPreparedCheckoutV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('git_worktree'),
  finalDirectory: SessionDirectoryPathIntentV1Schema,
  baseRef: z.nullable(z.string().check(z.trim(), z.minLength(1))),
  branchMode: z.enum(['new', 'existing']),
  /** Last observed actual branch; null proves detached, omission is unavailable. */
  branchName: z.optional(z.nullable(z.string())),
  worktreeInclude: z.optional(ScmWorktreeIncludeSummarySchema),
  /**
   * Target-owned materialization receipt. Only an explicit `true` proves this
   * preparation created the checkout and may authorize a compensating remove.
   * Older targets omit it and are therefore never cleaned up speculatively.
   */
  created: z.optional(z.boolean()),
}));
export type SessionCreationPreparedCheckoutV1 = z.infer<
  typeof SessionCreationPreparedCheckoutV1Schema
>;

export const SessionCreationTargetPreparationResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    directory: SessionDirectoryPathIntentV1Schema,
    directoryKind: z.enum(['path', 'managed']),
    /** The requested container project folder was unavailable and preparation used a private folder. */
    devcontainerWorkspaceUnavailable: z.optional(z.literal(true)),
    /** Whether this direct target requires user authorization before mkdir. */
    directoryCreationRequired: z.boolean(),
    checkout: z.nullable(SessionCreationPreparedCheckoutV1Schema),
  }),
  z.strictObject({
    ok: z.literal(false),
    code: z.enum([
      'invalid_directory',
      'checkout_unavailable',
      'checkout_failed',
      'agent_isolation_unavailable',
    ]),
    /** The requester's typed isolation refusal and remedy; PluginError RPC replies drop details. */
    launchError: z.optional(SessionSpawnLaunchErrorV1Schema),
  }),
])));
export type SessionCreationTargetPreparationResultV1 = z.infer<
  typeof SessionCreationTargetPreparationResultV1Schema
>;

/** One response owner for UI and CLI preparation, including pre-handler RPC refusals.
 * Only classified preparation causes are exposed; daemon error prose stays private.
 */
export function readSessionCreationTargetPreparationResultV1(raw: unknown):
  | Readonly<{ ok: true; preparedTarget: Extract<SessionCreationTargetPreparationResultV1, { ok: true }> }>
  | Readonly<{ ok: false; result: Extract<SessionSpawnNewResultV1, { type: 'error' }> }> {
  const prepared = SessionCreationTargetPreparationResultV1Schema.safeParse(raw);
  if (prepared.success) return prepared.data.ok
    ? { ok: true, preparedTarget: prepared.data }
    : { ok: false, result: projectSessionCreationTargetPreparationFailureV1(prepared.data) };
  const refusal = projectSessionCreationTargetPreparationRpcFailureV1(raw);
  if (refusal) return { ok: false, result: refusal };
  return { ok: false, result: { type: 'error', code: 'incompatible_target', retryable: false,
    incompatibleTarget: { reason: 'target_preparation_invalid_result' } } };
}

/** Distinguish a missing method from a receiver that is temporarily unavailable. */
export function projectSessionCreationRpcMethodUnavailableReasonV1(
  code: unknown,
  missingReason: 'target_preparation_rpc_unavailable' | 'spawn_rpc_unavailable',
): 'daemon_rpc_unavailable' | typeof missingReason | null {
  if (code === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE) return 'daemon_rpc_unavailable';
  if (code === RPC_ERROR_CODES.METHOD_NOT_FOUND) return missingReason;
  return null;
}

/** Raw UI replies and CLI transport exceptions carry the same classified refusal. */
export function projectSessionCreationTargetPreparationRpcFailureV1(
  error: unknown,
): Extract<SessionSpawnNewResultV1, { type: 'error' }> | null {
  const code = readRpcErrorCode(error) ?? (
    error !== null && typeof error === 'object' && !('ok' in error)
      && 'error' in error && typeof error.error === 'string' && 'errorCode' in error
      ? error.errorCode : undefined
  );
  const carriedCause = ActionFailureCauseV1Schema.safeParse(
    error !== null && typeof error === 'object' && 'failureCause' in error ? error.failureCause : undefined,
  );
  const failureEvidence = {
    ...(carriedCause.success ? { failureCause: carriedCause.data } : {}),
    ...(error !== null && typeof error === 'object' && 'effectAttempted' in error
      && typeof error.effectAttempted === 'boolean' ? { effectAttempted: error.effectAttempted } : {}),
  };
  if (code === MACHINE_OWNER_SHARE_REQUIRED || code === MACHINE_SHARE_SYNC_PENDING) {
    return { type: 'error', code: 'permission_denied', retryable: false, ...failureEvidence,
      failureCause: { phase: 'rpc.admission', errorClass: 'Error', httpStatus: null, ...failureEvidence.failureCause, errorCode: code } };
  }
  if (readRpcMachineOfflineRefusal(error, code)) {
    return { type: 'error', code: 'machine_offline', retryable: true, ...failureEvidence,
      failureCause: failureEvidence.failureCause
        ?? { ...projectActionFailureCauseV1(error, 'session.target_preparation'), errorCode: 'machine_offline' } };
  }
  const { httpStatus } = projectActionFailureCauseV1(error);
  if (isRpcMachineAdmissionUnavailable(code, failureEvidence.failureCause)) {
    return { type: 'error', code: 'target_unavailable', retryable: true, ...failureEvidence };
  }
  if (code === RPC_ERROR_CODES.FORBIDDEN || httpStatus === 401 || httpStatus === 403) {
    return { type: 'error', code: 'permission_denied', retryable: false, ...failureEvidence };
  }
  const reason = projectSessionCreationRpcMethodUnavailableReasonV1(code, 'target_preparation_rpc_unavailable');
  if (reason) {
    return { type: 'error', code: 'incompatible_target', retryable: false, ...failureEvidence,
      incompatibleTarget: { reason } };
  }
  if (code === 'checkout_failed' || code === 'checkout_unavailable') {
    const cause = failureEvidence.failureCause;
    if (code === 'checkout_failed' && cause && !('kind' in cause) && cause.phase === 'session.target_preparation'
      && cause.errorCode === SCM_OPERATION_ERROR_CODES.CONFLICTING_WORKTREE) {
      return { type: 'error', code: 'spawn_failed', retryable: false, ...failureEvidence,
        launchError: { kind: 'launch_error', code: cause.errorCode,
          message: 'The selected worktree branch or folder is already in use' } };
    }
    if (code === 'checkout_failed' && cause && !('kind' in cause)
      && cause.phase === 'session.target_preparation' && cause.errorCode === 'ENOSPC') {
      return { type: 'error', code: 'spawn_failed', retryable: true, ...failureEvidence,
        launchError: projectSessionWorkspaceLaunchErrorV1('workspace_disk_full') };
    }
    return { ...projectSessionCreationTargetPreparationFailureV1({ ok: false, code }), ...failureEvidence };
  }
  if (code === RPC_ERROR_CODES.MACHINE_KEY_UNCONFIRMED) {
    return { type: 'error', code: 'spawn_failed', retryable: true, ...failureEvidence,
      failureCause: failureEvidence.failureCause ?? projectActionFailureCauseV1(error, 'session.target_preparation'),
      launchError: { kind: 'launch_error', code, message: RPC_ERROR_MESSAGES.MACHINE_KEY_UNCONFIRMED } };
  }
  return code === 'agent_isolation_unavailable' || code === 'filesystem_identity_custody_unavailable'
    || code === 'MACHINE_ENCRYPTION_UNAVAILABLE'
    ? { type: 'error', code: 'spawn_failed', retryable: false, ...failureEvidence,
      launchError: { kind: 'launch_error', code, message: code } }
    : null;
}

/** Creation adapters preserve the target's closed refusal vocabulary identically. */
export function projectSessionCreationTargetPreparationFailureV1(
  failure: Extract<SessionCreationTargetPreparationResultV1, { ok: false }>,
): Exclude<Extract<SessionSpawnNewResultV1, { type: 'error' }>, { code: 'waiting_for_capacity' | SessionManagerRefusalV1['error'] }> {
  switch (failure.code) {
    case 'invalid_directory':
      return { type: 'error', code: 'spawn_failed', retryable: false,
        launchError: failure.launchError?.failureCause?.phase === 'workspace' ? failure.launchError
          : { kind: 'launch_error', code: failure.code,
          message: 'The working directory cannot be used. Choose an accessible folder.' } };
    case 'checkout_unavailable':
      return { type: 'error', code: 'incompatible_target', retryable: false,
        incompatibleTarget: { reason: 'checkout_unavailable' } };
    case 'checkout_failed':
      return { type: 'error', code: 'spawn_failed', retryable: true,
        launchError: { kind: 'launch_error', code: failure.code, message: failure.code } };
    case 'agent_isolation_unavailable':
      return { type: 'error', code: 'spawn_failed', retryable: false,
        launchError: failure.launchError?.code === failure.code ? failure.launchError
          : { kind: 'launch_error', code: failure.code, message: failure.code } };
  }
}

/** Worktrees and managed directories retain their separate materialization owner. */
export function needsSessionCreationDirectoryApprovalPreflightV1(
  input: Pick<SessionSpawnNewInputV2, 'directory' | 'checkoutCreationDraft'>,
): boolean {
  return input.directory.kind === 'path' && !input.checkoutCreationDraft;
}

export const SessionStartFolderMissingDetailsSchema = lazyZodSchema(() => z.object({
  missing: z.literal('directory'),
  directory: z.optional(z.string()),
}));

export function createSessionStartFolderMissingFailure(directory?: string): ActionExecuteFailure {
  const details: z.infer<typeof SessionStartFolderMissingDetailsSchema> = {
    missing: 'directory', ...(directory === undefined ? {} : { directory }),
  };
  return {
    ok: false,
    errorCode: 'invalid_parameters',
    error: 'invalid_parameters',
    details,
    effectAttempted: false,
  };
}

/** A saved Crew folder needs to exist. An ordinary new Session can ask to create its folder. */
export function projectSessionCreationDirectoryApprovalV1(
  input: Pick<SessionSpawnNewInputV2, 'executionTarget' | 'crewRowId'>,
  preparedTarget: Extract<SessionCreationTargetPreparationResultV1, { ok: true }>,
): SessionCreationDirectoryApprovalV1 | null {
  if (!preparedTarget.directoryCreationRequired) return null;
  if (input.crewRowId) {
    throw createActionExecuteFailureError(createSessionStartFolderMissingFailure(preparedTarget.directory));
  }
  return { v: 1, executionTarget: input.executionTarget, directory: preparedTarget.directory };
}
