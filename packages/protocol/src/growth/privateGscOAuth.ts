import { AutomationScheduleSchema } from '../automations/automationSchedule.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { SignedPrivateBrokerOperationV1Schema } from '../deployments/deploymentActionsV1.js';
import { PrivateBrokerCredentialBindingV1Schema } from '../deployments/deploymentBrokerScopeV1.js';
import { DeploymentTimestampV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import {
    PrivateGscOAuthEnrollmentSchema,
    PrivateGscOAuthPropertyScopeSchema,
    PrivateGscOAuthTriggerScopeSchema,
} from './privateGscOAuthEnrollment.js';
export {
    PrivateGscOAuthEnrollmentSchema,
    PrivateGscOAuthPropertyScopeSchema,
    PrivateGscOAuthTriggerScopeSchema,
} from './privateGscOAuthEnrollment.js';

export const PRIVATE_BROKER_GSC_EFFECT_PATH = '/v1/private/growth/search-console';
export const HOSTED_GSC_BROKER_CONSENT_PATH = '/v3/growth/search-console/broker-consent';

export const PrivateGscArmConsentSchema = lazyZodSchema(() => z.strictObject({
    ...PrivateBrokerCredentialBindingV1Schema.shape,
    ...PrivateGscOAuthPropertyScopeSchema.shape,
    ...PrivateGscOAuthTriggerScopeSchema.shape,
    operation: z.literal('gsc.arm'),
    startsAt: DeploymentTimestampV1Schema,
    schedule: AutomationScheduleSchema,
}));

/** The schedule is gone, but the Broker did not confirm withdrawal of its stored access. */
export const GSC_ACCESS_WITHDRAWAL_UNCONFIRMED = 'gsc_access_withdrawal_unconfirmed';

export const PrivateGscWithdrawalResultSchema = lazyZodSchema(() => z.strictObject({
    ok: z.literal(true),
}));

export const PrivateGscConsentResultSchema = lazyZodSchema(() => z.union([
    z.strictObject({ ok: z.literal(true), startsAt: DeploymentTimestampV1Schema }),
    PrivateGscWithdrawalResultSchema,
]));

export const SignedPrivateGscOAuthIntentSchema = lazyZodSchema(() => {
    const signedCommon = {
        ...PrivateBrokerCredentialBindingV1Schema.shape,
        operationId: z.uuid(), issuedAt: DeploymentTimestampV1Schema, expiresAt: DeploymentTimestampV1Schema,
    };
    return z.strictObject({
        request: z.discriminatedUnion('operation', [
            z.strictObject({ ...signedCommon, ...PrivateGscOAuthPropertyScopeSchema.shape,
                operation: z.literal('gsc.sync'), latestFinalDate: z.optional(z.iso.date()) }),
            z.strictObject({ ...PrivateGscArmConsentSchema.shape, ...signedCommon }),
            z.strictObject({ ...signedCommon, ...PrivateGscOAuthTriggerScopeSchema.shape, operation: z.literal('gsc.disarm') }),
            z.strictObject({ ...signedCommon, operation: z.literal('gsc.withdraw') }),
        ]),
        signature: SignedPrivateBrokerOperationV1Schema.shape.signature,
    });
});

export type PrivateGscOAuthIntent = z.output<typeof SignedPrivateGscOAuthIntentSchema>['request'];
export type PrivateGscOAuthEnrollment = z.output<typeof PrivateGscOAuthEnrollmentSchema>;
type UnsignedPrivateGscIntent<Operation extends PrivateGscOAuthIntent['operation']> = Omit<
    Extract<PrivateGscOAuthIntent, { operation: Operation }>,
    keyof PrivateGscOAuthEnrollment['binding'] | 'operationId' | 'issuedAt' | 'expiresAt'>;
export type PrivateGscConsentIntent = UnsignedPrivateGscIntent<'gsc.arm'> | UnsignedPrivateGscIntent<'gsc.disarm'>
    | UnsignedPrivateGscIntent<'gsc.withdraw'>;

export function createPrivateGscOAuthSigningInput(intent: PrivateGscOAuthIntent): Uint8Array {
    return new TextEncoder().encode(`happier:private-deployment-broker:search-console:v1\0${createCanonicalJsonSigningInput(intent)}`);
}
