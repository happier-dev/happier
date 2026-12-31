import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { DeploymentIdentifierV1Schema } from './deploymentIdentifiersV1.js';

/** Account erasure: Home asks its Broker to withdraw every credential and Data View arm it holds for the Account. */
export const DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1 = '/v1/private/deployments/account/close';
export const DeploymentBrokerAccountCloseV1Schema = lazyZodSchema(() => z.strictObject({
    operation: z.literal('account.close'), homeId: DeploymentIdentifierV1Schema, accountId: DeploymentIdentifierV1Schema,
}));
export const DeploymentBrokerAccountCloseResultV1Schema = lazyZodSchema(() => z.strictObject({ ok: z.literal(true) }));
export type DeploymentBrokerAccountCloseV1 = z.output<typeof DeploymentBrokerAccountCloseV1Schema>;
