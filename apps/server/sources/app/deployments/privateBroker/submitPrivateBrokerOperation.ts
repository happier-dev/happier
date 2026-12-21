import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1, DEPLOYMENT_BROKER_PRIVATE_INSPECT_HTTP_PATH_V1,
    type SignedPrivateBrokerOperationV1Schema,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import {
    PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1, PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import {
    MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1, MACHINE_REPAIR_BROKER_PRIVATE_OPERATION_HTTP_PATH_V1,
} from '@happier-dev/protocol/machines/managed/repairBrokerV1';
import {
    DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1, DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1,
    DEPLOYMENT_BROKER_PRIVATE_CANCEL_HTTP_PATH_V1, type SignedPrivateBrokerEffectV1,
} from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';
import {
    PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1, PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1,
    PRIVATE_BROKER_DATA_VIEW_PRIVATE_CANCEL_HTTP_PATH_V1, type SignedPrivateBrokerDataViewArmV1,
    type SignedPrivateBrokerDataViewCancelV1Schema,
} from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import { PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1, PRIVATE_WEBHOOK_VERIFICATION_PATH_V1 }
    from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { PRIVATE_BROKER_GSC_EFFECT_PATH } from '@happier-dev/protocol/growth/privateGscOAuth';
import { PRIVATE_BROKER_GSC_RUN_PATH } from '@/app/growth/privateGscScheduledContract';
import type { DeploymentCredentialCustodyV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import type { DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import type { z } from 'zod/mini';

/** Configured custody stays with the Broker when the transport is unavailable. */
export function readPrivateDeploymentBrokerOrigin(env: NodeJS.ProcessEnv = process.env): string | undefined {
    return env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN?.trim() || undefined;
}

export function readDeploymentCredentialCustody(): DeploymentCredentialCustodyV1 {
    return readPrivateDeploymentBrokerOrigin() ? 'broker' : 'home';
}

const unavailable = { ok: false, errorCode: 'broker_operation_unavailable', error: 'broker_operation_unavailable' } as const;
const uncertain = { ok: false, errorCode: 'broker_operation_outcome_uncertain', error: 'broker_operation_outcome_uncertain' } as const;

/** This process authenticates only to the private transport. The worker decides broker authority. */
export async function submitPrivateBrokerOperation<T extends z.ZodMiniType>(
    signed: z.infer<typeof SignedPrivateBrokerOperationV1Schema> | SignedPrivateBrokerEffectV1 | SignedPrivateBrokerDataViewArmV1
        | z.output<typeof SignedPrivateBrokerDataViewCancelV1Schema>,
    resultSchema: T,
    signal: AbortSignal,
): Promise<z.output<T> | z.output<typeof ActionExecuteFailureSchema>> {
    if (!('operation' in signed.request)) {
        return submitPrivateBrokerRequest(PRIVATE_BROKER_DATA_VIEW_PRIVATE_CANCEL_HTTP_PATH_V1, signed, resultSchema, signal);
    }
    const operation = signed.request.operation;
    const path = operation === 'vercel.inspect' ? DEPLOYMENT_BROKER_PRIVATE_INSPECT_HTTP_PATH_V1
        : operation === 'vercel.deploy' || operation === 'vercel.rollback' ? DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1
            : operation.startsWith('dataView.') ? PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1
                : DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1;
    return submitPrivateBrokerRequest(path, signed, resultSchema, signal);
}

type PrivateBrokerPath = typeof DEPLOYMENT_BROKER_PRIVATE_INSPECT_HTTP_PATH_V1 | typeof DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1
    | typeof PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1 | typeof PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1
    | typeof MACHINE_REPAIR_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1 | typeof MACHINE_REPAIR_BROKER_PRIVATE_OPERATION_HTTP_PATH_V1
    | typeof DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1 | typeof DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1
    | typeof DEPLOYMENT_BROKER_PRIVATE_CANCEL_HTTP_PATH_V1
    | typeof DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1
    | typeof PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1
    | typeof PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1 | typeof PRIVATE_BROKER_DATA_VIEW_PRIVATE_CANCEL_HTTP_PATH_V1
    | typeof PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1 | typeof PRIVATE_WEBHOOK_VERIFICATION_PATH_V1
    | typeof PRIVATE_BROKER_GSC_RUN_PATH | typeof PRIVATE_BROKER_GSC_EFFECT_PATH;

/** Fixed private broker routes share origin pinning and typed transport outcomes. */
export async function submitPrivateBrokerRequest<T extends z.ZodMiniType>(
    path: PrivateBrokerPath, input: unknown, resultSchema: T, signal: AbortSignal,
    env: NodeJS.ProcessEnv = process.env,
): Promise<z.output<T> | z.output<typeof ActionExecuteFailureSchema>> {
    const origin = readPrivateDeploymentBrokerOrigin(env);
    const token = env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN?.trim();
    if (!origin || !token || signal.aborted) return unavailable;
    let url: URL;
    try {
        url = new URL(origin);
        if (url.protocol !== 'https:' || url.username || url.password || url.origin !== origin) return unavailable;
        url.pathname = path;
    } catch {
        return unavailable;
    }
    let body: unknown;
    try {
        const response = await fetch(url, { method: 'POST', redirect: 'error', signal,
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(input) });
        body = await response.json();
    } catch {
        return uncertain;
    }
    const parsed = resultSchema.safeParse(body);
    if (parsed.success) return parsed.data as z.output<T>;
    const failure = ActionExecuteFailureSchema.safeParse(body);
    return failure.success ? failure.data : uncertain;
}
