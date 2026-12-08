import { createHash } from 'node:crypto';
import {
  ConversationIngressObservedEntryV1Schema,
  MAX_CONVERSATION_ENDPOINT_DISPLAY_LABEL_CODE_POINTS,
} from '@happier-dev/channels-protocol/v1';

import { emailThreadKey, type ParsedEmail } from './parse.js';
import { classifyEmailActor } from './trust.js';

/** Project MIME that has already been checked by the selected receiving path. */
export function projectEmailObservation(input: {
  mail: ParsedEmail;
  mailbox: string;
  trust: Parameters<typeof classifyEmailActor>[0]['trust'];
  receivedAtMs: number;
  fallbackMessageId: string;
  transport: { kind: 'poll' } | { kind: 'webhook'; providerDeliveryId: string };
}) {
  const { mail, mailbox, receivedAtMs } = input;
  const actor = classifyEmailActor({ ...mail, mailbox, trust: input.trust });
  const identity = mail.messageId ?? input.fallbackMessageId;
  const idHash = createHash('sha256').update(identity).digest('hex');
  const providerTimestamp = mail.authoredAtMs !== null && mail.authoredAtMs >= 0 ? mail.authoredAtMs : receivedAtMs;
  const label = Array.from(mail.subject.trim()).slice(0, MAX_CONVERSATION_ENDPOINT_DISPLAY_LABEL_CODE_POINTS).join('');
  const envelope = {
    // Admission and retention follow transport receipt.
    v: 1, occurrenceId: `email:${idHash}`, occurredAt: receivedAtMs, transport: input.transport,
    endpoint: { kind: 'thread', audience: 'direct', id: emailThreadKey(mail) ?? `email-invalid:${idHash}`, parentId: mailbox,
      ...(label ? { label } : {}) }, actor,
    message: { id: identity, providerTimestamp, contentProvenance: mail.forwarded ? 'forwarded' : 'original',
      addressingEvidence: 'none', ...(mail.inReplyTo === null ? {} : { replyToMessageId: mail.inReplyTo }) },
  };
  const attachments = mail.attachments.map(({ attachmentId, name, mediaType, bytes }) => ({
    attachmentId, name, mediaType, byteLength: bytes.byteLength,
  }));
  const entry = ConversationIngressObservedEntryV1Schema.parse({ eventCandidate: null,
    observation: mail.messageId === null || (mail.text.length === 0 && attachments.length === 0)
      ? { kind: 'routableNonAdmission', shell: envelope, reason: 'unsupportedContent' }
      : { kind: 'fullText', observation: { ...envelope, message: { ...envelope.message, text: mail.text,
        ...(attachments.length === 0 ? {} : { attachments }) } } } });
  return { entry, actor, endpointId: envelope.endpoint.id };
}
