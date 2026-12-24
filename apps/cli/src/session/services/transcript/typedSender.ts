import { deriveSessionInputActionRequestAttributionV1, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { FILE_REVIEW_NOTE_KIND } from '@happier-dev/protocol/messages/structured/fileReviewNoteV1';
import { readSessionInputAuthority, readSessionMessageProvenance, SESSION_MESSAGE_PROVENANCE_META_KEY } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { deriveSessionMessageAuthorAccountIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { SessionMessageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

import { isContinuationLocalId } from '@/daemon/connectedServices/continuation/continuationLocalId';
import { fetchEncryptedTranscriptMessagesPage } from '@/session/replay/fetchEncryptedTranscriptMessages';
import { openSessionMessageContent, type SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionEncryptionContext';

/** Who typed a Session's message. `person: null` is the Session's own Account. */
export type TypedSender = Readonly<{ person: ActionRequestAttributionV1 | null }>;

const STORED_PAGE_SIZE = 50;

function readRecordProperty(value: unknown, key: string): unknown {
  return value && typeof value === 'object' && Object.hasOwn(value, key) ? (value as Readonly<Record<string, unknown>>)[key] : undefined;
}

type StoredInput = Readonly<{
  localId?: string | null;
  meta?: unknown;
  inputAdmissionReceipt: unknown;
  actionRequestAttributionV1?: ActionRequestAttributionV1;
}>;

/**
 * Null for a message nobody typed: a schedule, a followed Session, an Automation, another Session's Agent, an answer to a
 * question, or the continuation of a turn that stopped at a limit.
 */
export function readTypedSender(input: StoredInput, ownAccountId: string | null): TypedSender | null {
  const attribution = input.actionRequestAttributionV1;
  const other = attribution?.requester && attribution.requester.accountId !== ownAccountId ? attribution : null;
  // Home's receipt proves another person's own message; what that message says about itself can't undo it.
  const author = deriveSessionMessageAuthorAccountIdV1({ messageRole: 'user', inputAdmissionReceipt: input.inputAdmissionReceipt });
  if (other && author && author !== ownAccountId) return { person: other };
  if (isContinuationLocalId(input.localId)) return null;
  const participant = readRecordProperty(readRecordProperty(input.meta, 'happier'), 'kind');
  if (participant === 'participant_message.v1' || participant === FILE_REVIEW_NOTE_KIND) return null;
  const authority = readSessionInputAuthority(input.meta, 'stored');
  if (authority && (authority.v !== 1 || authority.followDeliveryV1 || authority.sourceSession || authority.automation || authority.returnedAnswer)) return null;
  const provenance = readSessionMessageProvenance(input.meta, 'stored');
  const cameFrom = provenance ? provenance.kind === 'host' ? provenance.producer : provenance.kind
    // An App from before provenance existed sends none. One this version can't read isn't taken for a person's.
    : readRecordProperty(input.meta, SESSION_MESSAGE_PROVENANCE_META_KEY) === undefined ? authority?.producer ?? 'happierApp' : 'unknown';
  return cameFrom === 'happierApp' || cameFrom === 'cli' || cameFrom === 'voice' || cameFrom === 'voiceInput' ? { person: other } : null;
}

/** A typed message, or the continuation of a stopped turn: whose turn it starts is already settled. */
export function keepsItsSender(input: StoredInput, ownAccountId: string | null): boolean {
  return isContinuationLocalId(input.localId) || readTypedSender(input, ownAccountId) !== null;
}

/** The last person who typed, from the Session's stored messages. Null when nobody typed yet. */
export async function readLastStoredTypedSender(params: SessionStoredContentCryptoContext & Readonly<{
  token: string; sessionId: string; ownAccountId: string | null; signal?: AbortSignal;
  /** Asked only for a message another person sent. Null for a Home without an identity. */
  readServerIdentityId: () => string | null | Promise<string | null>;
}>): Promise<TypedSender | null> {
  const { token, sessionId, ownAccountId, signal } = params;
  let beforeSeq: number | undefined;
  for (;;) {
    const page = await fetchEncryptedTranscriptMessagesPage({ token, sessionId, scope: 'main', role: 'user', limit: STORED_PAGE_SIZE,
      ...(beforeSeq === undefined ? {} : { beforeSeq }), ...(signal ? { signal } : {}) });
    for (const row of page.messages.map(message => SessionMessageV1Schema.parse(message)).sort((left, right) => right.seq - left.seq)) {
      // Home lists rows from before roles were stored beside the user's.
      if (row.sidechainId || row.messageRole !== 'user') continue;
      let meta: unknown;
      try { meta = readRecordProperty(openSessionMessageContent({ ...params, content: row.content }), 'meta'); }
      catch { meta = undefined; }
      const author = deriveSessionMessageAuthorAccountIdV1({ messageRole: row.messageRole, inputAdmissionReceipt: row.inputAdmissionReceipt });
      const serverId = author && author !== ownAccountId ? await params.readServerIdentityId() : null;
      const persona = serverId ? { serverId, sessionId } : null;
      const sender = readTypedSender({ localId: row.localId, meta, inputAdmissionReceipt: row.inputAdmissionReceipt,
        actionRequestAttributionV1: deriveSessionInputActionRequestAttributionV1({ requestRef: row.localId ?? null, persona,
          messageRole: row.messageRole, inputAdmissionReceipt: row.inputAdmissionReceipt, inputAuthority: readSessionInputAuthority(meta, 'stored'),
          origin: persona ? { kind: 'session', session: persona, messageId: row.id } : null }) }, ownAccountId);
      if (sender) return sender;
    }
    if (!page.hasMore || page.nextBeforeSeq === null) return null;
    beforeSeq = page.nextBeforeSeq;
  }
}
