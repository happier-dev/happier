import { createHash } from 'node:crypto';
import { ConversationProviderMessageIdV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';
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
  const identityActor = classifyEmailActor({ ...mail, mailbox, trust: input.trust });
  const address = identityActor.kind === 'human' ? identityActor.principalId : null;
  let senderLabel: string | undefined;
  if (address && address.length <= MAX_CONVERSATION_ENDPOINT_DISPLAY_LABEL_CODE_POINTS) {
    const suffix = ` (${address})`;
    const nameBudget = MAX_CONVERSATION_ENDPOINT_DISPLAY_LABEL_CODE_POINTS - suffix.length;
    const name = mail.fromName && nameBudget > 0
      ? Array.from(mail.fromName.replace(/\s+/g, ' ').trim()).slice(0, nameBudget).join('').trimEnd()
      : '';
    senderLabel = name ? `${name}${suffix}` : address;
  }
  const actor = senderLabel ? { ...identityActor, label: senderLabel } : identityActor;
  const identity = mail.messageId ?? input.fallbackMessageId;
  const idHash = createHash('sha256').update(identity).digest('hex');
  const providerTimestamp = mail.authoredAtMs !== null && mail.authoredAtMs >= 0 ? mail.authoredAtMs : receivedAtMs;
  const label = Array.from(mail.subject.trim()).slice(0, MAX_CONVERSATION_ENDPOINT_DISPLAY_LABEL_CODE_POINTS).join('');
  const occurrenceId = `email:${idHash}`;
  const fallbackEndpointId = `email-invalid:${idHash}`;
  const message = { id: identity, providerTimestamp, contentProvenance: mail.forwarded ? 'forwarded' : 'original',
    addressingEvidence: 'none' } as const;
  const envelope = {
    // Admission and retention follow transport receipt.
    v: 1, occurrenceId, occurredAt: receivedAtMs, transport: input.transport,
    endpoint: { kind: 'thread', audience: 'direct', id: emailThreadKey(mail) ?? fallbackEndpointId, parentId: mailbox,
      ...(label ? { label } : {}) }, actor,
    message: { ...message, ...(mail.inReplyTo === null ? {} : { replyToMessageId: mail.inReplyTo }) },
  };
  const attachments = mail.attachments.map(({ attachmentId, name, mediaType, bytes }) => ({
    attachmentId, name, mediaType, byteLength: bytes.byteLength,
  }));
  const projected = ConversationIngressObservedEntryV1Schema.safeParse({ eventCandidate: null,
    observation: mail.messageId === null || (mail.text.length === 0 && attachments.length === 0)
      ? { kind: 'routableNonAdmission', shell: envelope, reason: 'unsupportedContent' }
      : { kind: 'fullText', observation: { ...envelope, message: { ...envelope.message, text: mail.text,
        ...(attachments.length === 0 ? {} : { attachments }) } } } });
  if (projected.success) return { entry: projected.data, actor, endpointId: envelope.endpoint.id };

  // Retain a representable message ID so Channels can address an unsupported-content reply.
  const messageId = ConversationProviderMessageIdV1ProtocolSchema.safeParse(identity);
  const id = messageId.success ? messageId.data : occurrenceId;
  const shell = { ...envelope, message: { ...message, id } };
  const unsupported = { eventCandidate: null, observation: { kind: 'routableNonAdmission', shell, reason: 'unsupportedContent' } };
  const routable = ConversationIngressObservedEntryV1Schema.safeParse(unsupported);
  if (routable.success) return { entry: routable.data, actor, endpointId: envelope.endpoint.id };

  const unattributed = { principalId: null, kind: 'unknown', isIntegrationSelf: false } as const;
  const entry = ConversationIngressObservedEntryV1Schema.parse({
    ...unsupported,
    observation: { ...unsupported.observation, shell: { ...shell, actor: unattributed,
      endpoint: { kind: 'thread', audience: 'direct', id: fallbackEndpointId, parentId: mailbox } } },
  });
  return { entry, actor: unattributed, endpointId: fallbackEndpointId };
}
