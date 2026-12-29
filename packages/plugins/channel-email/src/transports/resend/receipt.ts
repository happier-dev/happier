import { rethrowConversationProviderLifecycleFailureV1 } from '@happier-dev/channels-protocol/v1';
import type { HttpRequest, HttpResponse } from '@happier-dev/plugin-sdk/http';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';

import { normalizeEmailAddress } from '../../email/address.js';

export const RESEND_API_ORIGIN = 'https://api.resend.com';
const RECEIVING_PATH = `${RESEND_API_ORIGIN}/emails/receiving`;
const RESEND_JSON_DECODER = new TextDecoder('utf-8', { fatal: true });
const ResponseString = defineProtocolString({ minLength: 1 });
export const ResendEmailId = defineProtocolString({ pattern: '^[0-9a-fA-F-]+$' });
export const ResendMessageId = defineProtocolString({ pattern: '^<[^<>\\r\\n\\x00]+>$' });
const SignedResendReceipt = defineProtocolObject({
  type: defineProtocolLiteral('email.received'),
  data: defineProtocolObject({ email_id: ResendEmailId, message_id: ResendMessageId }, { policy: 'additive-open/drop' }),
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

type ResendReceivingRequestOptions = Readonly<{
  apiKey: string;
  request: (input: HttpRequest) => Promise<Pick<HttpResponse, 'status' | 'body'>>;
  signal?: AbortSignal;
}>;

/** Reads the identifiers from a webhook whose signature the host already verified. */
export function readSignedResendReceipt(rawBody: Uint8Array): ReturnType<typeof SignedResendReceipt.parse> | null {
  try {
    const receipt = SignedResendReceipt.safeParse(JSON.parse(RESEND_JSON_DECODER.decode(rawBody)));
    return receipt.success ? receipt.data : null;
  } catch {
    return null;
  }
}

async function requestResend(url: string, { apiKey, request, signal }: ResendReceivingRequestOptions) {
  try {
    const response = await request({
      url, method: 'GET', redirect: 'error', headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (response.status === 200) return { kind: 'response', body: response.body } as const;
    if (response.status === 401) return { kind: 'notReady', reason: 'credentialInvalid' } as const;
    if (response.status === 403) return { kind: 'notReady', reason: 'permissionMissing' } as const;
    if (response.status === 429) return { kind: 'notReady', reason: 'rateLimited' } as const;
    if (response.status === 404) return { kind: 'notReady', reason: 'unsupported' } as const;
    return { kind: 'notReady', reason: response.status >= 500 ? 'network' : 'invalidConfiguration' } as const;
  } catch (error) {
    rethrowConversationProviderLifecycleFailureV1(error, signal);
    return { kind: 'notReady', reason: 'network' } as const;
  }
}

export async function testResendReceivingAccess(recipient: string, options: ResendReceivingRequestOptions) {
  const result = await requestResend(`${RECEIVING_PATH}?to=${encodeURIComponent(recipient)}`, options);
  return result.kind === 'notReady' ? result : undefined;
}

async function readResendReceivedEmail(emailId: string, options: ResendReceivingRequestOptions) {
  // Keep the response's inline images as CIDs; only receipt metadata is needed here.
  const result = await requestResend(`${RECEIVING_PATH}/${encodeURIComponent(emailId)}?html_format=cid`, options);
  if (result.kind === 'notReady') return result;
  try {
    const message = ResponseMessage.safeParse(JSON.parse(RESEND_JSON_DECODER.decode(result.body)));
    if (message.success && message.data.id === emailId) return { kind: 'message', data: message.data } as const;
  } catch { /* The receiving API returned a malformed response. */ }
  return { kind: 'notReady', reason: 'invalidConfiguration' } as const;
}

/** Fetches Resend's copy and exposes only the verified sender or a receipt failure. */
export async function verifyResendReceivedEmail({
  emailId, messageId, recipient, ...options
}: ResendReceivingRequestOptions & Readonly<{ emailId: string; messageId: string; recipient: string }>) {
  const received = await readResendReceivedEmail(emailId, options);
  if (received.kind === 'notReady') return received;
  const { data } = received;
  const from = normalizeEmailAddress(data.from);
  const matchesRecipient = (address: string) => normalizeEmailAddress(address) === recipient;
  if (from === null || data.authentication?.dmarc !== 'pass' || data.message_id !== messageId
    || !(data.to.some(matchesRecipient) || data.received_for?.some(matchesRecipient))) return { kind: 'ignored' } as const;
  return { kind: 'verified', from } as const;
}
