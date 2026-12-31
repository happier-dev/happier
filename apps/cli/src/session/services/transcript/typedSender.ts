import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { deriveSessionInputActionRequestAttributionV1, isFromAnotherPersonV1, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { readParticipantRecipientRoutingIdentityV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import { FILE_REVIEW_NOTE_KIND } from '@happier-dev/protocol/messages/structured/fileReviewNoteV1';
import { readSessionInputAuthority, readSessionMessageProvenance, readSessionPermissionSourceAuthorityV1, SESSION_MESSAGE_PROVENANCE_META_KEY,
  SessionInputAdmissionReceiptV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { deriveSessionMessageAuthorAccountIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { SessionMessageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

import { isContinuationLocalId } from '@/daemon/connectedServices/continuation/continuationLocalId';
import { fetchEncryptedTranscriptMessagesPage } from '@/session/replay/fetchEncryptedTranscriptMessages';
import { openSessionMessageContent, type SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionEncryptionContext';

/** Who typed a Session's message. `person: null` is the Session's own Account. */
export type TypedSender = Readonly<{ person: ActionRequestAttributionV1 | null }>;

/**
 * What the stored messages say. `person` is absent when nobody typed yet. `relayed` is another person for whom an Agent
 * sent something after that, such as the first message of a Session their Agent started.
 */
export type StoredSender = Readonly<{ person?: ActionRequestAttributionV1 | null; relayed?: ActionRequestAttributionV1 }>;

const STORED_PAGE_SIZE = 50;
const sessionMessageAnswer = answerReader(SessionMessageV1Schema);

function readRecordProperty(value: unknown, key: string): unknown {
  return value && typeof value === 'object' && Object.hasOwn(value, key) ? (value as Readonly<Record<string, unknown>>)[key] : undefined;
}

/** Whether Home's receipt proves another person's own message: a collaborator's, or an Embed visitor's who has no Account. */
export function isSentByAnotherPerson(inputAdmissionReceipt: unknown, ownAccountId: string | null): boolean {
  if (SessionInputAdmissionReceiptV1Schema.safeParse(inputAdmissionReceipt).data?.sentByEmbedVisitor) return true;
  const author = deriveSessionMessageAuthorAccountIdV1({ messageRole: 'user', inputAdmissionReceipt });
  return author !== null && author !== ownAccountId;
}

type StoredInput = Readonly<{
  localId?: string | null;
  meta?: unknown;
  inputAdmissionReceipt?: unknown;
  actionRequestAttributionV1?: ActionRequestAttributionV1;
}>;

/**
 * Null for a message nobody typed: a schedule, a followed Session, an Automation, another Session's Agent, an answer to a
 * question, or the continuation of a turn that stopped at a limit.
 */
export function readTypedSender(input: StoredInput, ownAccountId: string | null): TypedSender | null {
  const attribution = input.actionRequestAttributionV1;
  const other = attribution && isFromAnotherPersonV1(attribution, ownAccountId) ? attribution : null;
  // Home's receipt proves another person's own message; what that message says about itself can't undo it.
  if (other && isSentByAnotherPerson(input.inputAdmissionReceipt, ownAccountId)) return { person: other };
  if (isContinuationLocalId(input.localId)) return null;
  const participant = readRecordProperty(readRecordProperty(input.meta, 'happier'), 'kind');
  if (participant === FILE_REVIEW_NOTE_KIND) return null;
  if (participant === 'participant_message.v1') {
    const recipient = readParticipantRecipientRoutingIdentityV1(input.meta, 'stored');
    if (!recipient || recipient.kind === 'execution_run') return null;
  }
  const authority = readSessionInputAuthority(input.meta, 'stored');
  if (authority && (authority.v !== 1 || authority.followDeliveryV1 || authority.sourceSession || authority.automation || authority.returnedAnswer)) return null;
  const provenance = readSessionMessageProvenance(input.meta, 'stored');
  const cameFrom = provenance ? provenance.kind === 'host' ? provenance.producer : provenance.kind
    // An App from before provenance existed sends none. One this version can't read isn't taken for a person's.
    : readRecordProperty(input.meta, SESSION_MESSAGE_PROVENANCE_META_KEY) === undefined ? authority?.producer ?? 'happierApp' : 'unknown';
  return cameFrom === 'happierApp' || cameFrom === 'cli' || cameFrom === 'voice' || cameFrom === 'voiceInput' ? { person: other } : null;
}

/** Another person who sent the message, or for whom an Agent did. The owner's Agents don't take a guest's work over; only typing does. */
export function readRelayedSender({ actionRequestAttributionV1: attribution }: StoredInput, ownAccountId: string | null): ActionRequestAttributionV1 | undefined {
  return isFromAnotherPersonV1(attribution, ownAccountId) ? attribution : undefined;
}

/**
 * Whether somebody other than the Session's own Account is behind a message. Also true for a Channel's sender, whom nobody
 * can name: their work has the limit the owner chose for that Channel.
 */
export function isWrittenByAnother(input: StoredInput, ownAccountId: string | null): boolean {
  return readRelayedSender(input, ownAccountId) !== undefined
    || isSentByAnotherPerson(input.inputAdmissionReceipt, ownAccountId)
    || SessionInputAdmissionReceiptV1Schema.safeParse(input.inputAdmissionReceipt).data?.followSetByAnotherPerson === true
    || readSessionPermissionSourceAuthorityV1(input.meta, 'stored') !== null;
}

/** A typed message, or the continuation of a stopped turn: whose turn it starts is already settled. */
export function keepsItsSender(input: StoredInput, ownAccountId: string | null): boolean {
  return isContinuationLocalId(input.localId) || readTypedSender(input, ownAccountId) !== null;
}

type StoredMessagesReadParams = SessionStoredContentCryptoContext & Readonly<{
  token: string; sessionId: string; ownAccountId: string | null; signal?: AbortSignal;
}>;

type StoredMessagesParams = StoredMessagesReadParams & Readonly<{
  /** Asked only for a message another person sent or caused. Null for a Home without an identity. */
  readServerIdentityId: () => string | null | Promise<string | null>;
}>;

/** Every message to the Session's Agent, newest first. */
async function* readStoredInputs(params: StoredMessagesParams): AsyncGenerator<StoredInput> {
  const { token, sessionId, ownAccountId, signal } = params;
  let beforeSeq: number | undefined;
  for (;;) {
    const page = await fetchEncryptedTranscriptMessagesPage({ token, sessionId, scope: 'main', role: 'user', limit: STORED_PAGE_SIZE,
      ...(beforeSeq === undefined ? {} : { beforeSeq }), ...(signal ? { signal } : {}) });
    for (const row of page.messages.map(message => sessionMessageAnswer.parse(message)).sort((left, right) => right.seq - left.seq)) {
      // Home lists rows without a role beside the user's. Another person's receipt makes such a row their message.
      const sentByAnother = isSentByAnotherPerson(row.inputAdmissionReceipt, ownAccountId);
      if (row.sidechainId || row.messageRole !== 'user' && !sentByAnother) continue;
      let meta: unknown;
      try { meta = readRecordProperty(openSessionMessageContent({ ...params, content: row.content }), 'meta'); }
      catch { meta = undefined; }
      const caused = SessionInputAdmissionReceiptV1Schema.safeParse(row.inputAdmissionReceipt).data?.followSetByAnotherPerson;
      const serverId = sentByAnother || caused ? await params.readServerIdentityId() : null;
      const persona = serverId ? { serverId, sessionId } : null;
      yield { localId: row.localId, meta, inputAdmissionReceipt: row.inputAdmissionReceipt,
        actionRequestAttributionV1: deriveSessionInputActionRequestAttributionV1({ requestRef: row.localId ?? null, persona,
          messageRole: row.messageRole, inputAdmissionReceipt: row.inputAdmissionReceipt, inputAuthority: readSessionInputAuthority(meta, 'stored'),
          origin: persona ? { kind: 'session', session: persona, messageId: row.id } : null }) };
    }
    if (!page.hasMore || page.nextBeforeSeq === null) return;
    beforeSeq = page.nextBeforeSeq;
  }
}

/** The last person who typed, from the Session's stored messages. Null when nobody typed yet and no other person's Agent sent anything. */
export async function readLastStoredTypedSender(params: StoredMessagesParams): Promise<StoredSender | null> {
  let relayed: ActionRequestAttributionV1 | undefined;
  for await (const input of readStoredInputs(params)) {
    const sender = readTypedSender(input, params.ownAccountId);
    if (sender) return relayed ? { ...sender, relayed } : sender;
    relayed ??= readRelayedSender(input, params.ownAccountId);
  }
  return relayed ? { relayed } : null;
}

/** The last other person who wrote in the Session, however long ago. For work whose own person isn't stored. */
export async function readLastStoredOtherSender(params: StoredMessagesParams): Promise<ActionRequestAttributionV1 | undefined> {
  for await (const input of readStoredInputs(params)) {
    const other = readRelayedSender(input, params.ownAccountId);
    if (other) return other;
  }
  return undefined;
}


/** Whether anybody but the Session's own Account ever wrote in the Session. */
export async function readWhetherOthersWrote(params: StoredMessagesReadParams): Promise<boolean> {
  // The receipts and relayed authority establish this even when the Home cannot qualify an Account.
  for await (const input of readStoredInputs({ ...params, readServerIdentityId: () => null })) {
    if (isWrittenByAnother(input, params.ownAccountId)) return true;
  }
  return false;
}
