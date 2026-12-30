import { ACCOUNT_ML_DSA_65_SIGNATURE_BYTES } from '../crypto/accountMlDsa65WireSizes.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { DeploymentTargetRoleResultV1Schema, type DeploymentTargetRoleResultV1 } from '../plugins/contributions/deploymentTargetRolesV1.js';
import { ScmCommitOidSchema } from '../scm/commitPublication.js';
import { ScmBranchSourceRefSchema } from '../scm/remoteNormalization.js';
import { z } from '../zodRuntimePolicy.js';
import { DeploymentBrokerGrantEffectV1Schema } from './deploymentBrokerGrantV1.js';
import { PrivateBrokerCredentialBindingV1Schema, PrivateBrokerTargetPinV1Schema } from './deploymentBrokerScopeV1.js';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema, DeploymentTimestampV1Schema } from './deploymentIdentifiersV1.js';

export const DEPLOYMENT_BROKER_PRIVATE_EFFECT_HTTP_PATH_V1 = '/v1/private/deployments/effect';
export const DEPLOYMENT_BROKER_PRIVATE_OBSERVE_HTTP_PATH_V1 = '/v1/private/deployments/observe';
export const DEPLOYMENT_BROKER_PRIVATE_CANCEL_HTTP_PATH_V1 = '/v1/private/deployments/cancel';

const target = lazyZodSchema(() => z.strictObject({
    environmentId: DeploymentIdentifierV1Schema,
    targetLinkId: DeploymentIdentifierV1Schema,
    expectedTargetLinkRevision: DeploymentRevisionV1Schema,
}));

const deploy = lazyZodSchema(() => z.strictObject({ ...target.shape, operation: z.literal('vercel.deploy'),
    branch: z.optional(ScmBranchSourceRefSchema), commitSha: z.optional(ScmCommitOidSchema),
}));
const rollback = lazyZodSchema(() => z.strictObject({ ...target.shape, operation: z.literal('vercel.rollback'),
    priorDeploymentId: z.uuid(),
}));
const hasExplicitSource = (input: z.infer<typeof deploy>) => input.branch !== undefined || input.commitSha !== undefined;

export const PrivateBrokerDeploymentEffectIntentV1Schema = lazyZodSchema(() => z.discriminatedUnion('operation', [
    deploy.check(z.refine(hasExplicitSource)), rollback,
]));
export type PrivateBrokerDeploymentEffectIntentV1 = z.infer<typeof PrivateBrokerDeploymentEffectIntentV1Schema>;

export const PrivateBrokerDeploymentEffectReviewV1Schema = lazyZodSchema(() => z.strictObject({
    target: z.omit(PrivateBrokerTargetPinV1Schema, { sourceRevision: true }),
    effect: PrivateBrokerDeploymentEffectIntentV1Schema,
}));

export const PrivateBrokerEffectRequestV1Schema = lazyZodSchema(() => {
    const scope = {
        ...PrivateBrokerCredentialBindingV1Schema.shape, ...PrivateBrokerTargetPinV1Schema.shape,
        issuedAt: DeploymentTimestampV1Schema, expiresAt: DeploymentTimestampV1Schema, operationId: z.uuid(),
    };
    return z.discriminatedUnion('operation', [z.extend(deploy, scope).check(z.refine(hasExplicitSource)),
        z.extend(rollback, scope)]);
});

export const SignedPrivateBrokerEffectV1Schema = lazyZodSchema(() => z.strictObject({
    request: PrivateBrokerEffectRequestV1Schema,
    signature: z.string().check(z.length(Math.ceil(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES * 4 / 3)), z.regex(/^[A-Za-z0-9_-]+$/u)),
}));
export type PrivateBrokerEffectRequestV1 = z.infer<typeof PrivateBrokerEffectRequestV1Schema>;
export type SignedPrivateBrokerEffectV1 = z.infer<typeof SignedPrivateBrokerEffectV1Schema>;

export const PrivateBrokerEffectResultV1Schema = lazyZodSchema(() => z.strictObject({
    ok: z.literal(true), environmentId: DeploymentIdentifierV1Schema, result: DeploymentTargetRoleResultV1Schema,
}));

export const PrivateBrokerObserveRequestV1Schema = lazyZodSchema(() => z.strictObject({
    effect: z.union([PrivateBrokerEffectRequestV1Schema, DeploymentBrokerGrantEffectV1Schema]),
    providerDeploymentId: DeploymentIdentifierV1Schema,
}));

export function isPrivateBrokerEffectPendingV1(state: DeploymentTargetRoleResultV1['state']): state is 'queued' | 'running' {
    return state === 'queued' || state === 'running';
}

export function createBrokerEffectSigningInputV1(request: PrivateBrokerEffectRequestV1): Uint8Array {
    return new TextEncoder().encode(`happier:private-deployment-broker:effect:v1\0${createCanonicalJsonSigningInput(request)}`);
}
