import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1, DEPLOYMENT_BROKER_PRIVATE_INSPECT_HTTP_PATH_V1,
    DeploymentBrokerCredentialResultV1Schema, DeploymentTargetCheckResultV1Schema, type SignedPrivateBrokerOperationV1Schema,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { z } from 'zod/mini';

const unavailable = { ok: false, errorCode: 'broker_operation_unavailable', error: 'broker_operation_unavailable' } as const;
const uncertain = { ok: false, errorCode: 'broker_operation_outcome_uncertain', error: 'broker_operation_outcome_uncertain' } as const;

/** This process authenticates only to the private transport. The worker decides broker authority. */
export async function submitPrivateBrokerOperation<T extends typeof DeploymentBrokerCredentialResultV1Schema | typeof DeploymentTargetCheckResultV1Schema>(
    signed: z.infer<typeof SignedPrivateBrokerOperationV1Schema>,
    resultSchema: T,
    signal: AbortSignal,
): Promise<z.output<T> | z.output<typeof ActionExecuteFailureSchema>> {
    const origin = process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN?.trim();
    const token = process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN?.trim();
    if (!origin || !token || signal.aborted) return unavailable;
    let url: URL;
    const inspection = signed.request.operation === 'vercel.inspect';
    try {
        url = new URL(origin);
        if (url.protocol !== 'https:' || url.username || url.password || url.origin !== origin) return unavailable;
        url.pathname = inspection ? DEPLOYMENT_BROKER_PRIVATE_INSPECT_HTTP_PATH_V1 : DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1;
    } catch {
        return unavailable;
    }
    let body: unknown;
    try {
        const response = await fetch(url, { method: 'POST', redirect: 'error', signal,
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(signed) });
        body = await response.json();
    } catch {
        return inspection ? uncertain : unavailable;
    }
    const parsed = resultSchema.safeParse(body);
    if (parsed.success) return parsed.data as z.output<T>;
    const failure = ActionExecuteFailureSchema.safeParse(body);
    return failure.success ? failure.data : inspection ? uncertain : unavailable;
}
