import { DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1 } from '../deployments/deploymentActionIdsV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { brokerDigestSchemaV1 } from './brokerEntryV1.js';
import { BrokerEntrySuccessV1Schema, type BrokerJobV1 } from './brokerJobV1.js';

export const BrokerSavedSecretWithdrawalInputV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('saved-secret-withdrawal'),
    replacementEntryDigest: z.optional(brokerDigestSchemaV1),
}));

export const BrokerSavedSecretWithdrawalSuccessV1Schema = lazyZodSchema(() => z.strictObject({
    ok: z.literal(true),
    result: z.strictObject({ entryDigest: BrokerEntrySuccessV1Schema.shape.entryDigest }),
}));

export function readBrokerSavedSecretWithdrawalV1(job: BrokerJobV1) {
    if (job.press.request.actionId !== DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1) return undefined;
    const parsed = BrokerSavedSecretWithdrawalInputV1Schema.safeParse(job.input);
    return parsed.success ? parsed.data : undefined;
}

export function isBrokerSavedSecretWithdrawalV1(job: BrokerJobV1): boolean {
    return readBrokerSavedSecretWithdrawalV1(job) !== undefined;
}
