import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';

export const DatabaseConnectionShareReadOnlyResultSchema = defineProtocolObject({
    ok: defineProtocolLiteral(true),
    omittedSchemas: defineProtocolArray(defineProtocolString({ minLength: 1 }), { minItems: 1 }).optional(),
}, { policy: 'closed' });
