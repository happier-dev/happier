import { QualifiedConnectedAccountRefSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import {
  createProtocolStoredReadSchema, defineProtocolArray, defineProtocolJsonValue,
  defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion,
} from '@happier-dev/plugin-sdk/protocol';

const text = defineProtocolString({ minLength: 1 });
const transport = defineProtocolObject({ pluginId: text, contributionId: text }, { policy: 'closed' });
const exchangeTrustFields = { kind: defineProtocolLiteral('exchangeOrganization'), authSource: text };
const authenticationResultsTrustFields = { kind: defineProtocolLiteral('authenticationResults'), authservId: text };
const inactiveTrustInput = defineProtocolString().optional();
const configurationFields = {
  mailbox: text,
  trustStrategy: defineProtocolUnion([
    defineProtocolObject(exchangeTrustFields, { policy: 'closed' }),
    defineProtocolObject(authenticationResultsTrustFields, { policy: 'closed' }),
  ]),
  allowedDomains: defineProtocolArray(text).optional(),
  quotedHistory: defineProtocolUnion([
    defineProtocolLiteral('stripKnown'), defineProtocolLiteral('always'), defineProtocolLiteral('never'),
  ]).optional(),
  stripSignatures: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]).optional(),
  bodyFormat: defineProtocolUnion([defineProtocolLiteral('markdown'), defineProtocolLiteral('text')]).optional(),
  resendInbound: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]).optional(),
  resendReceivingAddress: text.optional(),
};

export const EMAIL_SETUP_INPUT_SCHEMA = defineProtocolObject({
  ...configurationFields,
  trustStrategy: defineProtocolUnion([
    defineProtocolObject({ ...exchangeTrustFields, authservId: inactiveTrustInput }, { policy: 'closed' }),
    defineProtocolObject({ ...authenticationResultsTrustFields, authSource: inactiveTrustInput }, { policy: 'closed' }),
  ]),
  transport: transport.optional(),
  transportConfig: defineProtocolJsonValue().optional(),
  credentialRef: QualifiedConnectedAccountRefSchema,
  resendReceivingAddress: defineProtocolString().optional(),
}, { policy: 'closed' });

export const EMAIL_CONFIG_SCHEMA = defineProtocolObject({
  ...configurationFields, transport, transportConfig: defineProtocolJsonValue(),
}, { policy: 'closed' });
export const EMAIL_STORED_CONFIG_SCHEMA = createProtocolStoredReadSchema(EMAIL_CONFIG_SCHEMA);
export type EmailConfig = ReturnType<typeof EMAIL_CONFIG_SCHEMA.parse>;
