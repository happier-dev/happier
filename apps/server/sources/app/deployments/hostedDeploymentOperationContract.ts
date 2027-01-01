import { z } from 'zod/mini';
import { BROKER_JOBS_PATH_V1, BrokerJobV1Schema, type BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import type { BrokerPersonJobV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { DeploymentRevisionV1Schema } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import { VERCEL_DEPLOYMENT_TARGET_KEY_V1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';
import { bindPlatformDeploymentReceipt } from '@happier-dev/deployments/platform';

import {
    DEPLOYMENT_CANCEL_ACTION_ID_V1, isDeploymentHostedEffectActionIdV1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import {
    DeploymentTargetDeployInputV1Schema, DeploymentTargetRollbackInputV1Schema, DeploymentTargetRoleResultV1Schema,
} from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';

import { isPlatformDeploymentTargetKey, type PlatformDeploymentTargetKey } from '@/app/workers/platformTargetRole';
import { submitPrivateBrokerRequest } from './privateBroker/submitPrivateBrokerOperation';

const receiptFields = { deploymentId: true, expectedDeploymentRevision: true } as const;
const legacyCredentialRef = z.optional(DeploymentTargetDeployInputV1Schema.shape.credentialRef);
const [deploy, rollback] = [
    z.strictObject({ role: z.literal('deploy'), operands: z.extend(z.omit(DeploymentTargetDeployInputV1Schema, receiptFields), { credentialRef: legacyCredentialRef }) }),
    z.strictObject({ role: z.literal('rollback'), operands: z.extend(z.omit(DeploymentTargetRollbackInputV1Schema, receiptFields), { credentialRef: legacyCredentialRef }) }),
] as const;
export const hostedDeploymentOperationV1 = z.discriminatedUnion('role', [deploy, rollback]);
export const hostedDeploymentTargetKeyV1 = z.custom<PlatformDeploymentTargetKey>(isPlatformDeploymentTargetKey);

export const brokerDeploymentEffectInputV1 = z.discriminatedUnion('role', [
    z.extend(deploy, { target: hostedDeploymentTargetKeyV1 }),
    z.extend(rollback, { target: hostedDeploymentTargetKeyV1 }),
]);
export { deploymentHostedEffectActionIdV1 as brokerDeploymentEffectAction } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
export const brokerDeploymentCancelRequestV1 = z.strictObject({
    job: BrokerJobV1Schema, original: BrokerJobV1Schema,
});

export function isDurableBrokerDeploymentAction(actionId: string): boolean {
    return isDeploymentHostedEffectActionIdV1(actionId) || actionId === DEPLOYMENT_CANCEL_ACTION_ID_V1;
}

export const brokerDeploymentEffectResultV1 = z.strictObject({ ok: z.literal(true), result: DeploymentTargetRoleResultV1Schema });

export function canObserveHostedDeploymentWithoutProviderId(target: PlatformDeploymentTargetKey, role: z.output<typeof hostedDeploymentOperationV1>['role']): boolean {
    return target === VERCEL_DEPLOYMENT_TARGET_KEY_V1 && role === 'deploy';
}

export function projectHostedDeploymentLifecycleOperands(
    effect: z.output<typeof hostedDeploymentOperationV1>,
    receipt: Parameters<typeof bindPlatformDeploymentReceipt>[1],
    providerDeploymentId: string | undefined,
) {
    const base = effect.role === 'deploy'
        ? (({ sourceIntent: _sourceIntent, sourceMethod: _sourceMethod, ...rest }) => rest)(effect.operands)
        : (({ priorDeployment: _priorDeployment, ...rest }) => rest)(effect.operands);
    return { ...bindPlatformDeploymentReceipt(base, receipt), operation: effect.role,
        ...(providerDeploymentId !== undefined ? { providerDeploymentId } : {}) };
}

/** Read the original admitted deployment without opening its credential at the Home. */
export function observePrivateDeploymentJob(job: BrokerJobV1 | BrokerPersonJobV1 | Readonly<{ operationId: string }>, signal: AbortSignal) {
    if ('press' in job) {
        return submitPrivateBrokerRequest(BROKER_JOBS_PATH_V1, job, brokerDeploymentEffectResultV1, signal,
            process.env, new URLSearchParams({ observe: '1' }));
    }
    return submitPrivateBrokerRequest(BROKER_JOBS_PATH_V1, {
        kind: 'deployment.push', operationId: job.operationId, observe: true,
    }, brokerDeploymentEffectResultV1, signal);
}
