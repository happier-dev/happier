import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ActionOperationAddressV1Schema } from '../actions/operations/addressV1.js';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema, DeploymentTimestampV1Schema } from './deploymentIdentifiersV1.js';
import { DeploymentStateV1Schema } from './deploymentStateV1.js';
import { DeploymentFailureRecoveryV1Schema } from './deploymentFailureFactsV1.js';
import { DeploymentPreviewCleanupV1Schema } from './deploymentTeardownVolumesV1.js';

/** Native cleanup is secondary to the operation outcome and names the affected Machine. */
export const DeploymentNativeCleanupWarningV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: DeploymentIdentifierV1Schema,
  code: z.enum(['container_observation_unavailable', 'container_removal_failed', 'image_observation_unavailable',
    'image_removal_failed', 'image_archive_removal_failed', 'firewall_permit_removal_failed']),
}));
export type DeploymentNativeCleanupWarningV1 = z.infer<typeof DeploymentNativeCleanupWarningV1Schema>;

/** Opt in to the Home's Machine-admission projection on the existing receipt POST. */
export const DEPLOYMENT_VISITOR_VERSION_ADMISSION_PROJECTION_V1 = 'application/vnd.happier.deployment-visitor-versions.v1+json';

const visitorVersionIdentity = { key: z.string().check(z.minLength(1)), versionId: z.string().check(z.minLength(1)) };
export const DeploymentVisitorVersionEvidenceV1Schema = lazyZodSchema(() => z.strictObject({
  ...visitorVersionIdentity, contained: z.boolean(),
}));
export type DeploymentVisitorVersionEvidenceV1 = z.infer<typeof DeploymentVisitorVersionEvidenceV1Schema>;
export const DeploymentVisitorVersionCandidateV1Schema = lazyZodSchema(() => z.strictObject({
  ...visitorVersionIdentity,
  content: z.strictObject({
    artifactId: DeploymentIdentifierV1Schema, headerVersion: DeploymentRevisionV1Schema, bodyVersion: DeploymentRevisionV1Schema,
  }),
}));
export type DeploymentVisitorVersionCandidateV1 = z.infer<typeof DeploymentVisitorVersionCandidateV1Schema>;

/** Accepted deployment outcomes shared by semantic parents and storage transports. */
export const DeploymentReceiptAcceptedResultV1Schema = lazyZodSchema(() => {
  const result = { ok: z.literal(true), environmentId: DeploymentIdentifierV1Schema, revision: DeploymentRevisionV1Schema };
  return z.union([
    z.strictObject({ ...result, deploymentId: DeploymentIdentifierV1Schema,
      deploymentRevision: DeploymentRevisionV1Schema, state: DeploymentStateV1Schema,
      createdByRequest: z.optional(z.literal(true)),
      environmentRemoved: z.optional(z.literal(true)), previewCleanup: z.optional(DeploymentPreviewCleanupV1Schema),
      visitorVersionCandidates: z.optional(z.array(DeploymentVisitorVersionCandidateV1Schema)),
      nativeCleanupWarnings: z.optional(z.array(DeploymentNativeCleanupWarningV1Schema)) }),
    z.strictObject({ ...result, kind: z.literal('pending'), actionOperationId: DeploymentIdentifierV1Schema,
      operation: z.optional(ActionOperationAddressV1Schema) }),
  ]);
});
export type DeploymentReceiptAcceptedResultV1 = z.infer<typeof DeploymentReceiptAcceptedResultV1Schema>;

/** The receipt owner decides how a terminal state maps to its public Action failure. */
export function readDeploymentReceiptFailureCodeV1(
  state: z.infer<typeof DeploymentStateV1Schema>,
): 'deployment_failed' | 'cancelled' | 'outcome_unknown' | null {
  return state === 'failed' ? 'deployment_failed' : state === 'cancelled' ? 'cancelled'
    : state === 'outcome_unknown' ? 'outcome_unknown' : null;
}

/** Public settlement retains only the accepted receipt coordinates and recovery. */
export const DeploymentReceiptSettlementFailureDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  ...DeploymentReceiptAcceptedResultV1Schema._zod.def.options[0].shape,
  ...DeploymentFailureRecoveryV1Schema.shape,
}).check(z.refine(value => readDeploymentReceiptFailureCodeV1(value.state) !== null)));

/** Retain receipt identity without copying settlement-only recovery into a strict receipt. */
export function projectDeploymentReceiptSettlementAcceptedResultV1(
  details: z.infer<typeof DeploymentReceiptSettlementFailureDetailsV1Schema>,
): DeploymentReceiptAcceptedResultV1 {
  const { requiredFact: _requiredFact, remedy: _remedy, ...receipt } = details;
  return receipt;
}

export type AcceptedDeploymentObservationFailureInputV1 = Readonly<{
  code: string;
  httpStatus?: number | null | undefined;
  retryable?: boolean | undefined;
  details?: unknown;
}>;

export type AcceptedDeploymentObservationFailureDispositionV1 =
  | Readonly<{ kind: 'retry'; retryAtMs?: number }>
  | Readonly<{ kind: 'settle'; state: 'outcome_unknown' }>;

/**
 * Canonical disposition for an observation failure on an already-accepted provider
 * deployment (providerDeploymentId exists), shared by Home worker, Machine controller,
 * and deployment event observers.
 *
 * Losing the ability to observe an accepted build never asserts that the build failed:
 * transient transport/rate-limit/availability errors retry, and terminal observation
 * refusals (401/403/404/400, revoked/unavailable credential, etc.) settle as
 * `outcome_unknown`. Authoritative provider build rejections arrive as a valid
 * DeploymentTargetRoleResultV1 with `state: 'failed'`, not an observation failure.
 */
export function classifyAcceptedDeploymentObservationFailureV1(
  input: AcceptedDeploymentObservationFailureInputV1,
): AcceptedDeploymentObservationFailureDispositionV1 {
  const { code, httpStatus, retryable, details } = input;
  const transientHttp = httpStatus === 408 || httpStatus === 429 || (typeof httpStatus === 'number' && httpStatus >= 500);
  const transientCode = code === 'broker_operation_outcome_uncertain'
    || code === 'machine_offline'
    || code === 'machine_unavailable'
    || code === 'server_unavailable'
    || code === 'home_unreachable'
    || code === 'project_transport_unavailable'
    || code === 'ECONNRESET'
    || code === 'ECONNREFUSED'
    || code === 'ETIMEDOUT'
    || code === 'outcome_unknown'
    || (code === 'target_unavailable' && !!details && typeof details === 'object' && 'reason' in details && details.reason === 'machine_offline');
  const transientTransport = httpStatus == null
    && (code === 'provider_request_failed' || code === 'provider_outcome_unknown');
  if (retryable === true || transientHttp || transientCode || transientTransport) {
    const reset = httpStatus === 429 && details && typeof details === 'object' && 'resetAtMs' in details
      ? DeploymentTimestampV1Schema.safeParse(details.resetAtMs)
      : undefined;
    return reset?.success ? { kind: 'retry', retryAtMs: reset.data } : { kind: 'retry' };
  }
  return { kind: 'settle', state: 'outcome_unknown' };
}
