import {
    ACCOUNT_ERASURE_CONFIRMATION_V1,
    ACCOUNT_ERASURE_HTTP_PATH_V1,
    AccountErasureErrorV1AnswerSchema,
    AccountErasureRequestV1Schema,
    AccountErasureResponseV1Schema,
    type AccountErasureResponseV1,
    type AccountErasureRequestV1,
} from '@happier-dev/protocol/auth/accountErasure';
import { ARTIFACT_KEY_HANDOFF_REQUIRED_V1, readArtifactKeyHandoffItemsV1, type TeamArtifactCustodyLossV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { projectAccountErasureDeploymentActionDetailsV1 } from '@happier-dev/protocol/home/governance';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ManagedResourceDependencyV1 } from '@happier-dev/protocol/machines/managed/managedDependencyV1';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { serverFetch, type ServerFetch } from '@/sync/http/client';
import { HappyError } from '@/utils/errors/errors';
import { readTransientAvailabilityFailure } from '@/utils/errors/transientAvailability';

export class AccountErasureManagedResourcesReviewRequiredError extends HappyError {
    readonly resources: readonly ManagedResourceDependencyV1[];
    constructor(resources: readonly ManagedResourceDependencyV1[]) {
        super('account_erasure_managed_resources_review_required', true, { status: 409, kind: 'server', code: 'account_erasure_managed_resources_review_required' });
        this.resources = resources;
        Object.setPrototypeOf(this, AccountErasureManagedResourcesReviewRequiredError.prototype);
    }
}
export class AccountErasureTeamItemsReviewRequiredError extends HappyError {
    constructor(readonly items: readonly TeamArtifactCustodyLossV1[]) {
        super(ARTIFACT_KEY_HANDOFF_REQUIRED_V1, true, { status: 409, kind: 'server', code: ARTIFACT_KEY_HANDOFF_REQUIRED_V1 });
        Object.setPrototypeOf(this, AccountErasureTeamItemsReviewRequiredError.prototype);
    }
}
export type DeleteCurrentAccountOptions = Readonly<{
    managedResourceDispositions?: AccountErasureRequestV1['managedResourceDispositions'];
    rentalPress?: AccountErasureRequestV1['rentalPress'];
    storeCancellationAcknowledged?: true;
    reviewedTeamArtifactIds?: readonly string[];
    signal?: AbortSignal;
    request?: ServerFetch;
}>;
export async function deleteCurrentAccount(credentials: Pick<AuthCredentials, 'token'>, options?: DeleteCurrentAccountOptions): Promise<AccountErasureResponseV1> {
    const input = AccountErasureRequestV1Schema.parse({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1,
        ...(options?.reviewedTeamArtifactIds?.length ? { reviewedTeamArtifactIds: options.reviewedTeamArtifactIds } : {}),
        ...(options?.storeCancellationAcknowledged ? { storeCancellationAcknowledged: true } : {}),
        ...(options?.managedResourceDispositions ? { managedResourceDispositions: options.managedResourceDispositions } : {}),
        ...(options?.rentalPress ? { rentalPress: options.rentalPress } : {}) });
    const response = await (options?.request ?? serverFetch)(
        ACCOUNT_ERASURE_HTTP_PATH_V1,
        {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${credentials.token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(input),
            ...(options?.signal ? { signal: options.signal } : {}),
        },
        { includeAuth: false },
    );
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
        const parsed = AccountErasureErrorV1AnswerSchema.safeParse(payload);
        if (response.status === 409 && parsed.success && parsed.data.error === 'account_erasure_managed_resources_review_required') {
            throw new AccountErasureManagedResourcesReviewRequiredError(parsed.data.resources);
        }
        if (response.status === 409 && parsed.success && parsed.data.error === ARTIFACT_KEY_HANDOFF_REQUIRED_V1) {
            const items = readArtifactKeyHandoffItemsV1(parsed.data.error, parsed.data);
            if (items.length) throw new AccountErasureTeamItemsReviewRequiredError(items);
        }
        const transient = readTransientAvailabilityFailure(payload && typeof payload === 'object' ? Reflect.get(payload, 'error') : undefined);
        const deploymentConflict = response.status === 409
            && payload && typeof payload === 'object' && Reflect.get(payload, 'error') === 'account_erasure_deployment_cleanup_required';
        const code = parsed.success ? parsed.data.error : deploymentConflict
            ? 'account_erasure_deployment_cleanup_required' : transient?.code ?? 'account_delete_failed';
        if (parsed.success && parsed.data.error === 'account_erasure_deployment_cleanup_required' && 'blocker' in parsed.data) {
            throw Object.assign(createActionExecuteFailureError({
                ok: false, error: code, errorCode: code, effectAttempted: false,
                details: projectAccountErasureDeploymentActionDetailsV1(parsed.data.blocker),
            }), { status: response.status });
        }
        throw new HappyError(code, true, {
            status: response.status,
            kind: response.status === 403 ? 'auth' : 'server',
            code,
            ...(parsed.success ? { details: parsed.data } : {}),
        });
    }
    const parsed = AccountErasureResponseV1Schema.safeParse(payload);
    if (!parsed.success) {
        throw new HappyError('account_delete_invalid_response', true, {
            status: response.status,
            kind: 'server',
            code: 'account_delete_invalid_response',
        });
    }
    return parsed.data;
}
