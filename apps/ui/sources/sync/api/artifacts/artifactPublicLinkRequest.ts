import { createActionExecuteFailureError, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectConfirmedActionHttpRefusal } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { readArtifactPublicLinkHttpFailureV1, type ArtifactPublicLinkRequestV1 } from '@happier-dev/protocol/actions/executor/artifactPublicLinkActions';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { ServerFetch } from '@/sync/http/client';
import { readTransientAvailabilityFailure } from '@/utils/errors/transientAvailability';

/** Management and exposure admission use the same captured, authenticated transport. */
export function createArtifactPublicLinkRequest(account: Readonly<{
    credentials: AuthCredentials;
    request: ServerFetch;
    assertCurrent: () => void;
}>) {
    return async ({ method, path, body, signal }: ArtifactPublicLinkRequestV1): Promise<unknown> => {
        const createsLink = method === 'POST' && (path === '/v1/public-shares' || path === '/v1/artifact-signed-in-links');
        account.assertCurrent();
        signal?.throwIfAborted();
        const response = await account.request(path, { method, signal,
            headers: { Authorization: `Bearer ${account.credentials.token}`, 'Content-Type': 'application/json' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        account.assertCurrent();
        signal?.throwIfAborted();
        if (!response.ok) {
            const payload: unknown = await response.json().catch(() => null);
            account.assertCurrent();
            signal?.throwIfAborted();
            // Only closed codes become the cause; the Home's own availability codes keep their retry copy.
            const transient = readTransientAvailabilityFailure(payload && typeof payload === 'object' ? Reflect.get(payload, 'error') : undefined);
            if (transient) {
                const failure = projectConfirmedActionHttpRefusal<ActionExecuteFailure>(
                    { ok: false as const, errorCode: transient.code, error: transient.code }, response.status, payload);
                throw createActionExecuteFailureError(createsLink && failure.effectAttempted === undefined
                    ? { ...failure, effectAttempted: true } : failure);
            }
            const failure = readArtifactPublicLinkHttpFailureV1({ path, status: response.status, payload });
            if (createsLink && (response.status === 408 || response.status >= 500) && failure.code !== 'public_share_isolation_unavailable') {
                if (failure.code === 'public_share_review_key_required') {
                    // This code authorizes a second POST only when the first request was refused.
                    throw createActionExecuteFailureError({ ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown',
                        effectAttempted: true, failureCause: { phase: 'home.artifact.public_link.create',
                            errorClass: 'HttpStatusError', errorCode: failure.code, httpStatus: response.status } });
                }
                throw createActionExecuteFailureError({ ok: false, errorCode: failure.code, error: failure.code, effectAttempted: true });
            }
            throw Object.assign(new Error(failure.code), failure);
        }
        const result: unknown = await response.json();
        account.assertCurrent();
        signal?.throwIfAborted();
        return result;
    };
}
