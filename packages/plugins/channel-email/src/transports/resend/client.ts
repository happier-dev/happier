import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { QualifiedConnectedAccountRefSchema, type ConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import {
  classifyConversationProviderMaterializationFailureV1,
  ConversationProviderFailureV1Schema,
  type ConversationProviderFailureV1,
} from '@happier-dev/channels-protocol/v1';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';

import { assertEmailCoreCaller } from '../../transportInvocation.js';
import { IMAP_SMTP_CREDENTIAL_PURPOSE } from '../imapSmtp/connectedAccount.js';
import { isResendApiKey, RESEND_API_KEY_ENVIRONMENT_KEY } from './credentials.js';
import {
  ResendEmailId, ResendMessageId, testResendReceivingAccess, verifyResendReceivedEmail,
} from './receipt.js';

export { RESEND_API_ORIGIN } from './receipt.js';
export const RESEND_API_ACCESS_ID = 'resend-receiving-api';
const ResponseString = defineProtocolString({ minLength: 1 });

const receivingInput = { credentialRef: QualifiedConnectedAccountRefSchema, recipient: ResponseString };
export const RESEND_RECEIPT_READ_INPUT = defineProtocolUnion([
  defineProtocolObject({ ...receivingInput, kind: defineProtocolLiteral('probe') }, { policy: 'closed' }),
  defineProtocolObject({ ...receivingInput, kind: defineProtocolLiteral('verify'), emailId: ResendEmailId, messageId: ResendMessageId }, { policy: 'closed' }),
]);
export const RESEND_RECEIPT_READ_RESULT = defineProtocolUnion([
  defineProtocolObject({ kind: defineProtocolLiteral('ready') }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('verified'), from: ResponseString }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('ignored') }, { policy: 'closed' }),
  ConversationProviderFailureV1Schema,
]);

async function readResendApiKey(
  credentialRef: ConnectedAccountRef,
  context: PluginInvocationContext,
): Promise<string | ConversationProviderFailureV1> {
  try {
    const material = await context.services.connectedAccounts.materialize(IMAP_SMTP_CREDENTIAL_PURPOSE,
      { kind: 'environment', keys: [RESEND_API_KEY_ENVIRONMENT_KEY] },
      { expectedAccount: credentialRef, signal: context.signal });
    const value = material.kind === 'environment' ? material.env[RESEND_API_KEY_ENVIRONMENT_KEY] : undefined;
    return isResendApiKey(value) ? value : { kind: 'notReady', reason: 'credentialInvalid' };
  } catch (error) {
    return classifyConversationProviderMaterializationFailureV1(error, context.signal, 'The Resend API key could not be opened.');
  }
}

/** An Action admits the paired mailbox's exact credential before accessing its receiving API. */
export async function verifyResendReceipt(input: unknown, context: PluginInvocationContext): Promise<ReturnType<typeof RESEND_RECEIPT_READ_RESULT.parse>> {
  assertEmailCoreCaller(context);
  const request = RESEND_RECEIPT_READ_INPUT.parse(input);
  const { credentialRef, recipient } = request;
  const apiKey = await readResendApiKey(credentialRef, context);
  if (typeof apiKey !== 'string') return apiKey;
  const options = {
    apiKey,
    signal: context.signal,
    request: (input: Parameters<PluginInvocationContext['services']['http']['request']>[0]) =>
      context.services.http.request(input, { signal: context.signal }),
  };
  if (request.kind === 'probe') return await testResendReceivingAccess(recipient, options) ?? { kind: 'ready' };
  const { emailId, messageId } = request;
  return verifyResendReceivedEmail({ emailId, messageId, recipient, ...options });
}
