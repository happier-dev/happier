import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { AutomationTriggerRevisionSchema } from '../automations/automationTriggerIdentity.js';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES } from '../crypto/accountMlDsa65WireSizes.js';
import { PrivateBrokerCredentialBindingV1Schema } from '../deployments/deploymentBrokerScopeV1.js';
import { DeploymentIdentifierV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';

export const PrivateGscOAuthPropertyScopeSchema = lazyZodSchema(() => z.strictObject({
    connectedAccountId: DeploymentIdentifierV1Schema,
    property: z.string().check(z.minLength(1)),
}));

export const PrivateGscOAuthTriggerScopeSchema = lazyZodSchema(() => z.strictObject({
    siteId: DeploymentIdentifierV1Schema,
    automationId: DeploymentIdentifierV1Schema,
    triggerId: DeploymentIdentifierV1Schema,
    triggerRevision: AutomationTriggerRevisionSchema,
}));

export const PrivateGscOAuthEnrollmentSchema = lazyZodSchema(() => z.strictObject({
    binding: PrivateBrokerCredentialBindingV1Schema,
    ...PrivateGscOAuthPropertyScopeSchema.shape,
    accountSigningPublicKey: z.string().check(z.refine(
        value => decodeCanonicalBase64UrlFixedLength(value, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES) !== null,
    )),
    proofLifetimeMs: z.number().check(z.int(), z.positive()),
}));
