import { DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1 } from '../deployments/deploymentActionIdsV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { BrokerEntrySuccessV1Schema, type BrokerJobV1 } from './brokerJobV1.js';

export const BrokerSavedSecretWithdrawalInputV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('saved-secret-withdrawal'),
}));

export const BrokerSavedSecretWithdrawalSuccessV1Schema = lazyZodSchema(() => z.strictObject({
    ok: z.literal(true),
    result: z.strictObject({ entryDigest: BrokerEntrySuccessV1Schema.shape.entryDigest }),
}));

export function isBrokerSavedSecretWithdrawalV1(job: BrokerJobV1): boolean {
    return job.press.request.actionId === DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1
        && BrokerSavedSecretWithdrawalInputV1Schema.safeParse(job.input).success;
}
