import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ActionOperationIdentifierV1Schema } from '../actions/operations/identifierV1.js';

/** Environment/receipt ids fit their actual Action operation domain association. */
export const DeploymentIdentifierV1Schema = ActionOperationIdentifierV1Schema;
export const DeploymentDigestV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^sha256:[0-9a-f]{64}$/u)));
export const DeploymentRevisionV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.minimum(1), z.maximum(Number.MAX_SAFE_INTEGER)));
export const DeploymentTimestampV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)));

export const DeploymentHostedCredentialPinV1Schema = lazyZodSchema(() => z.strictObject({
  resourceId: DeploymentIdentifierV1Schema, resourceRevision: DeploymentRevisionV1Schema,
  teamCredentialResourceId: z.optional(DeploymentIdentifierV1Schema),
}));

export type DeploymentHostedCredentialPinV1 = z.infer<typeof DeploymentHostedCredentialPinV1Schema>;

/** Broker references live outside the Home Saved Secret keyspace. */
export function isPrivateBrokerCredentialResourceId(value: string): boolean {
  return value.startsWith('broker:');
}
