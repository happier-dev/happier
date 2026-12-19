import {
    DeploymentTargetRoleFailureV1Schema, DeploymentTargetRoleResultV1Schema,
} from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { DeploymentTimestampV1Schema } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';

export function bindPlatformDeploymentReceipt<T extends object>(operands: T, receipt: Readonly<{
    id: string;
    revision: number;
    actionOperationId: string;
}>) {
    return { ...operands, deploymentId: receipt.id, expectedDeploymentRevision: receipt.revision,
        actionOperationId: receipt.actionOperationId };
}

export function readPlatformDeploymentProgress(output: unknown): ReturnType<typeof DeploymentTargetRoleResultV1Schema.safeParse> {
    return DeploymentTargetRoleResultV1Schema.safeParse(output);
}

export function readPlatformDeploymentEffectFailure(output: unknown): ReturnType<typeof DeploymentTargetRoleFailureV1Schema.safeParse> {
    return DeploymentTargetRoleFailureV1Schema.safeParse(output);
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
 * deployment (providerDeploymentId exists), shared by Home worker and Machine controller.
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
