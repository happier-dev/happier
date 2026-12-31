import { brokerDigestSchemaV1, brokerIdentifierSchemaV1, brokerScopeFieldsV1 } from '../broker/brokerEntryV1.js';
import { BrokerSignInBindingV1Schema } from '../broker/brokerOAuthV1.js';
import { BrokerPermissionRefV1Schema } from '../broker/brokerPermissionReferenceV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const OidcBrokerCredentialV1Schema = lazyZodSchema(() => z.strictObject({
    ...brokerScopeFieldsV1(),
    owner: z.strictObject({ kind: z.literal('team'), teamId: brokerIdentifierSchemaV1 }),
    entryDigest: brokerDigestSchemaV1,
    permission: BrokerPermissionRefV1Schema,
    returnUrl: BrokerSignInBindingV1Schema.shape.returnUrl,
    callbackUrl: BrokerSignInBindingV1Schema.shape.returnUrl,
}));
export type OidcBrokerCredentialV1 = z.output<typeof OidcBrokerCredentialV1Schema>;
