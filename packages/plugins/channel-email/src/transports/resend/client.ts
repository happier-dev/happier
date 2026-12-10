import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { QualifiedConnectedAccountRefSchema, type ConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import {
  classifyConversationProviderMaterializationFailureV1, rethrowConversationProviderLifecycleFailureV1,
  ConversationProviderFailureV1Schema,
  type ConversationProviderFailureV1,
} from '@happier-dev/channels-protocol/v1';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';

import { normalizeEmailAddress } from '../../email/address.js';
import { assertEmailCoreCaller } from '../../transportInvocation.js';
import { IMAP_SMTP_CREDENTIAL_PURPOSE } from '../imapSmtp/connectedAccount.js';
import { isResendApiKey, RESEND_API_KEY_ENVIRONMENT_KEY } from './credentials.js';

export const RESEND_API_ORIGIN = 'https://api.resend.com';
export const RESEND_API_ACCESS_ID = 'resend-receiving-api';
const RECEIVING_PATH = `${RESEND_API_ORIGIN}/emails/receiving`;
const RESEND_CLIENT_UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });
const ResponseString = defineProtocolString({ minLength: 1 });
const ResendEmailId = defineProtocolString({ pattern: '^[0-9a-fA-F-]+$' });
const MessageId = defineProtocolString({ pattern: '^<[^<>\\r\\n\\x00]+>$' });
export const SignedResendReceipt = defineProtocolObject({
  type: defineProtocolLiteral('email.received'),
  data: defineProtocolObject({ email_id: ResendEmailId, message_id: MessageId }, { policy: 'additive-open/drop' }),
}, { policy: 'additive-open/drop' });
const ResponseMessage = defineProtocolObject({
  object: defineProtocolLiteral('email'),
  id: ResponseString,
  from: ResponseString,
  to: defineProtocolArray(ResponseString),
  received_for: defineProtocolArray(ResponseString).optional(),
  message_id: ResponseString,
  authentication: defineProtocolObject({ dmarc: ResponseString }, { policy: 'additive-open/drop' }).nullable().optional(),
}, { policy: 'additive-open/drop' });

const receivingInput = { credentialRef: QualifiedConnectedAccountRefSchema, recipient: ResponseString };
export const RESEND_RECEIPT_READ_INPUT = defineProtocolUnion([
  defineProtocolObject({ ...receivingInput, kind: defineProtocolLiteral('probe') }, { policy: 'closed' }),
  defineProtocolObject({ ...receivingInput, kind: defineProtocolLiteral('verify'), emailId: ResendEmailId, messageId: MessageId }, { policy: 'closed' }),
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

async function requestResend(apiKey: string, url: string, context: PluginInvocationContext) {
  try {
    const response = await context.services.http.request({
      url, method: 'GET', redirect: 'error', headers: { Authorization: `Bearer ${apiKey}` },
    }, { signal: context.signal });
    if (response.status === 200) return { kind: 'response', body: response.body } as const;
    if (response.status === 401) return { kind: 'notReady', reason: 'credentialInvalid' } as const;
    if (response.status === 403) return { kind: 'notReady', reason: 'permissionMissing' } as const;
    if (response.status === 429) return { kind: 'notReady', reason: 'rateLimited' } as const;
    if (response.status === 404) return { kind: 'notReady', reason: 'unsupported' } as const;
    return { kind: 'notReady', reason: response.status >= 500 ? 'network' : 'invalidConfiguration' } as const;
  } catch (error) {
    rethrowConversationProviderLifecycleFailureV1(error, context.signal);
    return { kind: 'notReady', reason: 'network' } as const;
  }
}

async function testResendReceivingAccess(apiKey: string, recipient: string, context: PluginInvocationContext) {
  const result = await requestResend(apiKey, `${RECEIVING_PATH}?to=${encodeURIComponent(recipient)}`, context);
  return result.kind === 'notReady' ? result : undefined;
}

async function readResendReceivedEmail(apiKey: string, emailId: string, context: PluginInvocationContext) {
  // Keep the response's inline images as CIDs; only receipt metadata is needed here.
  const result = await requestResend(apiKey, `${RECEIVING_PATH}/${encodeURIComponent(emailId)}?html_format=cid`, context);
  if (result.kind === 'notReady') return result;
  try {
    const message = ResponseMessage.safeParse(JSON.parse(RESEND_CLIENT_UTF8_FATAL_DECODER.decode(result.body)));
    if (message.success && message.data.id === emailId) return { kind: 'message', data: message.data } as const;
  } catch { /* The receiving API returned a malformed response. */ }
  return { kind: 'notReady', reason: 'invalidConfiguration' } as const;
}

/** An Action admits the paired mailbox's exact credential before accessing its receiving API. */
export async function verifyResendReceipt(input: unknown, context: PluginInvocationContext): Promise<ReturnType<typeof RESEND_RECEIPT_READ_RESULT.parse>> {
  assertEmailCoreCaller(context);
  const request = RESEND_RECEIPT_READ_INPUT.parse(input);
  const { credentialRef, recipient } = request;
  const apiKey = await readResendApiKey(credentialRef, context);
  if (typeof apiKey !== 'string') return apiKey;
  if (request.kind === 'probe') return await testResendReceivingAccess(apiKey, recipient, context) ?? { kind: 'ready' } as const;
  const { emailId, messageId } = request;
  const received = await readResendReceivedEmail(apiKey, emailId, context);
  if (received.kind === 'notReady') return received;
  const { data } = received;
  const from = normalizeEmailAddress(data.from);
  const matchesRecipient = (address: string) => normalizeEmailAddress(address) === recipient;
  if (from === null || data.authentication?.dmarc !== 'pass' || data.message_id !== messageId
    || !(data.to.some(matchesRecipient) || data.received_for?.some(matchesRecipient))) return { kind: 'ignored' } as const;
  return { kind: 'verified', from } as const;
}
