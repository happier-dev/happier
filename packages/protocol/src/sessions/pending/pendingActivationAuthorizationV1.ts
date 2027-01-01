import { answerReader, exactAnswerPart } from '../../json/storedReadSchema.js';
import { SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } from '../../auth/restrictedMachineCredentialScope.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { MANAGED_RENTAL_OWNER_WAKE_REQUIRED } from '../../machines/managed/managedRefusalCodeV1.js';
import { ManagedWakeTargetV1Schema } from '../../machines/managed/managedIntentV1.js';
import { SessionInputMachineTargetV1Schema } from '../messages/sessionInputAdmission.js';
import { SpawnSessionErrorCodeSchema } from '../creation/spawnSessionErrorCode.js';
import { TEAM_CREDENTIAL_SHARED_RECONNECT_CODE_V1 } from '../../teams/credentials/sessionBindingRejectionV1.js';
import { SESSION_WORKSPACE_FAILURE_PREVIEWS, type SessionWorkspaceFailureCodeV1 } from '../control/runtimeIssueV1.js';

export const PendingActivationFailureCodeV1Schema = lazyZodSchema(() => z.enum([
  'runtime_start_failed', 'managed_start_refused', 'managed_start_denied', 'managed_start_expired', 'managed_start_failed',
]));
export type PendingActivationFailureCodeV1 = z.infer<typeof PendingActivationFailureCodeV1Schema>;

/** Optional read-only queue diagnostics. Unknown reasons are ignored, never activation authority. */
export const PendingActivationHoldReasonV1Schema = lazyZodSchema(() => z.enum([
  'resume_not_requested', 'managed_power_required', MANAGED_RENTAL_OWNER_WAKE_REQUIRED, SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1,
  /** All an Embed's visitor is told: nobody can answer right now. It names no computer and no cause. */
  'waits_for_person',
  /** A Team Preset made the computer for this member, who may no longer start from it. */
  'managed_preset_access_ended',
]));
export type PendingActivationHoldReasonV1 = z.infer<typeof PendingActivationHoldReasonV1Schema>;

const TEAM_MODEL_ACCESS_FAILURE_REASONS_V1 = ['team_credential_disabled', 'team_credential_access_removed'] as const;

export function isPendingActivationTeamModelFailureReasonV1(code: unknown): code is 'team_credential_provider_binding_unavailable' | typeof TEAM_MODEL_ACCESS_FAILURE_REASONS_V1[number] {
  return code === 'team_credential_provider_binding_unavailable' || TEAM_MODEL_ACCESS_FAILURE_REASONS_V1.some(reason => reason === code);
}

export const PendingActivationRuntimeFailureReasonV1Schema = lazyZodSchema(() => z.enum([
  ...TEAM_MODEL_ACCESS_FAILURE_REASONS_V1, TEAM_CREDENTIAL_SHARED_RECONNECT_CODE_V1,
  'runner_authority_unavailable', 'runner_presence_unproven', 'no_token', 'shutdown',
  'transport_unavailable', 'encryption_material_unavailable', 'runtime_upgrade_required',
  'machine_isolation_policy_unreadable', 'SOURCE_RUNTIME_RELOAD_REQUIRED',
  'malformed_response', 'rpc_method_unavailable', 'rpc_failed', 'no_eligible_member',
  'connected_service_auth_group_authority_group_missing',
  'connected_service_credential_reconnect_required', 'connected_service_credential_refresh_unavailable',
  'provider_connection_disabled', 'provider_account_grant_stale', 'provider_not_enabled_on_machine', 'provider_machine_grant_stale',
  'provider_connection_not_found', 'provider_model_not_found', 'provider_gateway_machine_offline',
  'provider_binding_changed', 'codex_continuation_unreachable', 'AGENT_RESUME_PROVIDER_STATE_MISSING', 'agent_isolation_unavailable', 'plugin_disabled', 'saved_secret_unavailable',
  'team_credential_provider_binding_unavailable', 'held_by_person',
  ...(Object.keys(SESSION_WORKSPACE_FAILURE_PREVIEWS) as SessionWorkspaceFailureCodeV1[]),
]));

/** Diagnostic facts only: no native prose, paths, input content or credential material. */
export const PendingActivationFailureDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  reason: z.enum(['ineligible', 'identity-unavailable', 'takeover-required', 'session-directory-missing', 'spawn-rejected']),
  spawnErrorCode: z.optional(SpawnSessionErrorCodeSchema),
  runtimeReason: z.optional(PendingActivationRuntimeFailureReasonV1Schema),
}));
export type PendingActivationFailureDetailsV1 = z.infer<typeof PendingActivationFailureDetailsV1Schema>;

/** A Session collaborator can see the failed start without learning the sharer's sign-in state. */
export function projectPendingActivationFailureDetailsForRecipient(
  details: PendingActivationFailureDetailsV1 | undefined, isOwner: boolean,
): PendingActivationFailureDetailsV1 | undefined;
export function projectPendingActivationFailureDetailsForRecipient(
  details: PendingActivationFailureDetailsV1 | null | undefined, isOwner: boolean,
): PendingActivationFailureDetailsV1 | null | undefined;
export function projectPendingActivationFailureDetailsForRecipient(
  details: PendingActivationFailureDetailsV1 | null | undefined, isOwner: boolean,
): PendingActivationFailureDetailsV1 | null | undefined {
  if (isOwner || details?.runtimeReason !== TEAM_CREDENTIAL_SHARED_RECONNECT_CODE_V1) return details;
  const { runtimeReason: _credentialDetails, ...failure } = details;
  return failure;
}


// The predecessor ignores query diagnostics and still accepts the unchanged CAS body.
export const PendingActivationFailureQueryV1Schema = lazyZodSchema(() => z.strictObject({
  failureDetails: z.optional((<I extends z.core.$ZodType, O extends z.core.$ZodType>(input: I, output: O) => new z.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as z.ZodMiniPipe<I, O>)(z.transform(value => {
    if (typeof value !== 'string') return value;
    try { return JSON.parse(value); } catch { return null; }
  }), PendingActivationFailureDetailsV1Schema)),
}));

const PendingActivationAuthorizationBaseV1Schema = lazyZodSchema(() => z.object({
  requestId: z.string().check(z.trim(), z.minLength(1)),
  requestedAt: z.number().check(z.int(), z.nonnegative()),
  managedWakeTargetV1: z.optional(exactAnswerPart(ManagedWakeTargetV1Schema)),
  admittedTarget: z.optional(SessionInputMachineTargetV1Schema),
}));

export const PendingActivationAuthorizationV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(PendingActivationAuthorizationBaseV1Schema, { status: z.literal('waiting') })),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(PendingActivationAuthorizationBaseV1Schema, {
    status: z.literal('failed'),
    failureCode: PendingActivationFailureCodeV1Schema,
  })),
]));
export const pendingActivationAuthorizationAnswer = answerReader(PendingActivationAuthorizationV1Schema);
export type PendingActivationAuthorizationV1 = z.infer<typeof PendingActivationAuthorizationV1Schema>;

export const PendingActivationFailureRequestV1Schema = lazyZodSchema(() => z.strictObject({
  requestId: z.string().check(z.trim(), z.minLength(1)),
  requestedAt: z.number().check(z.int(), z.nonnegative()),
  failureCode: PendingActivationFailureCodeV1Schema,
}));
export type PendingActivationFailureRequestV1 = z.infer<typeof PendingActivationFailureRequestV1Schema>;

/** Installation-signed controller report; the target reference is not bearer authority. */
export const ManagedPendingActivationFailureRequestV1Schema = lazyZodSchema(() => z.strictObject({
  target: ManagedWakeTargetV1Schema,
  failureCode: PendingActivationFailureCodeV1Schema,
}).check(z.refine(value => value.target.origin.kind === 'session-input')));
export type ManagedPendingActivationFailureRequestV1 = z.infer<typeof ManagedPendingActivationFailureRequestV1Schema>;

export const PendingActivationFailureResponseV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true),
  didFail: z.boolean(),
}));
export type PendingActivationFailureResponseV1 = z.infer<typeof PendingActivationFailureResponseV1Schema>;

/** Only a confirmed owner removal permits restoring the original input as a draft. */
export const PendingMessageWithdrawOutcomeV1Schema = lazyZodSchema(() => z.enum([
  'removed', 'already_delivered', 'delivery_unknown',
]));
export type PendingMessageWithdrawOutcomeV1 = z.infer<typeof PendingMessageWithdrawOutcomeV1Schema>;
