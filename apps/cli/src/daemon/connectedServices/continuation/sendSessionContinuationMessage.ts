import { deriveSessionInputActionRequestAttributionV1, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { buildTrustedHostSessionInputAdmissionV1, readSessionInputAuthority } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { deriveSessionMessageAuthorAccountIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { SessionMessageV1Schema, type SessionMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { listPendingQueueV2DeliveryStatusesFromServer } from '@/api/session/pendingQueueV2Transport';
import { findTranscriptEncryptedMessageByLocalIdV2 } from '@/api/session/transcriptMessageLookup';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import { getDaemonMachineAdmissionTransport } from '@/daemon/machineAdmissionTransport';
import { fetchServerFeaturesSnapshot, readServerIdentityIdFromFeaturesSnapshot } from '@/features/serverFeaturesClient';
import type { StoredCredentials } from '@/persistence';
import { fetchEncryptedTranscriptMessagesPage } from '@/session/replay/fetchEncryptedTranscriptMessages';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { sendSessionMessage } from '@/session/services/sendSessionMessage';
import { openSessionMessageContent } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionTurnsProjection } from '@/session/transport/http/sessionsHttp';
import { logger } from '@/ui/logger';

type SendParams = Parameters<typeof sendSessionMessage>[0];

type ContinuedTurnRequester =
  /** The Session's own Account asked, or the input names nobody. */
  | Readonly<{ kind: 'owner' }>
  | Readonly<{ kind: 'other'; accountId: string; attribution: ActionRequestAttributionV1 }>
  | Readonly<{ kind: 'unknown' }>;

/** The inputs the Session's latest turn worked on, as its Home recorded them. */
async function readLatestTurnInputs(token: string, sessionId: string): Promise<SessionMessageV1[]> {
  const projection = await fetchSessionTurnsProjection({ token, sessionId });
  const turn = projection?.turns.find(candidate => candidate.turnId === projection.latestTurnId);
  if (!projection || !turn) return [];
  const { startUserMessageSeq, userMessageSeqs } = turn.transcriptAnchors ?? {};
  const seqs = [...new Set([...(startUserMessageSeq === undefined ? [] : [startUserMessageSeq]), ...(userMessageSeqs ?? [])])];
  // A turn records its inputs when it ends; until then its Home names the one it runs for.
  const active = projection.latestTurnAuthorityInput;
  if (seqs.length === 0 && active?.turnId === turn.turnId) {
    const lookup = await findTranscriptEncryptedMessageByLocalIdV2({ token, serverUrl: resolveServerHttpBaseUrl(), sessionId, localId: active.localId });
    if (lookup.type !== 'found') throw new Error('continued_turn_input_unavailable');
    return [SessionMessageV1Schema.parse(lookup.message)];
  }
  return await Promise.all(seqs.map(async seq => {
    const page = await fetchEncryptedTranscriptMessagesPage({ token, sessionId, scope: 'all', afterSeq: seq - 1, limit: 1 });
    return SessionMessageV1Schema.parse(page.messages.find(row => row.seq === seq));
  }));
}

async function readContinuedTurnRequester(credentials: StoredCredentials, sessionId: string): Promise<ContinuedTurnRequester> {
  const { token } = credentials;
  const ownAccountId = readAccountIdFromToken(token);
  const readRequester = async (input: SessionMessageV1): Promise<ContinuedTurnRequester> => {
    const { messageRole, inputAdmissionReceipt } = input;
    if (messageRole !== 'user') return { kind: 'unknown' };
    const authorAccountId = deriveSessionMessageAuthorAccountIdV1({ messageRole, inputAdmissionReceipt });
    if (!inputAdmissionReceipt || (authorAccountId && authorAccountId === ownAccountId)) return { kind: 'owner' };
    const session = await resolveSessionTransportContext({ reason: 'session-control', credentials, idOrPrefix: sessionId, exact: true });
    if (!session.ok) return { kind: 'unknown' };
    const body = openSessionMessageContent({ ...session, content: input.content });
    const serverId = authorAccountId ? readServerIdentityIdFromFeaturesSnapshot(await fetchServerFeaturesSnapshot({
      serverUrl: resolveServerHttpBaseUrl(), token })) : null;
    if (serverId === undefined) throw new Error('continued_turn_home_identity_unavailable');
    const persona = serverId ? { serverId, sessionId } : null;
    const attribution = deriveSessionInputActionRequestAttributionV1({ requestRef: input.localId ?? null, persona, messageRole,
      inputAdmissionReceipt, inputAuthority: readSessionInputAuthority(
        body && typeof body === 'object' && 'meta' in body ? body.meta : undefined, 'stored'),
      origin: persona ? { kind: 'session', session: persona, messageId: input.id } : null });
    const accountId = attribution?.requester?.accountId;
    if (attribution && accountId && accountId !== ownAccountId) return { kind: 'other', accountId, attribution };
    // Home named another author that this computer could not qualify.
    return authorAccountId ? { kind: 'unknown' } : { kind: 'owner' };
  };
  const [first, ...others] = await Promise.all((await readLatestTurnInputs(token, sessionId)).map(readRequester));
  const samePerson = (other: ContinuedTurnRequester) => other.kind === first?.kind
    && (other.kind !== 'other' || first.kind !== 'other' || other.accountId === first.accountId);
  // A turn several people worked on has no single requester.
  return first && others.every(samePerson) ? first : { kind: 'unknown' };
}

/**
 * Sends "Continue where you left off" for the person whose turn stopped. The owner's turn continues as
 * the owner's message; another person's names them, so what was refused to their message stays refused.
 */
export async function sendSessionContinuationMessage(params: SendParams & Readonly<{ localId: string }>): ReturnType<typeof sendSessionMessage> {
  const { idOrPrefix: sessionId, localId, credentials } = params;
  const requester = await readContinuedTurnRequester(credentials, sessionId);
  if (requester.kind === 'owner') return await sendSessionMessage(params);
  if (requester.kind === 'unknown') {
    logger.infoFile('[ConnectedServices] Continuation not sent: the stopped turn has no single known requester', { sessionId });
    return { ok: true, sessionId, localId, waited: false, suppressed: true };
  }
  const { pendingAdmissionMode, canAdmitPendingInput, ...message } = params;
  const machineAdmissionTransport = params.machineAdmissionTransport ?? getDaemonMachineAdmissionTransport(configuration.activeServerId);
  return await sendSessionMessage({
    ...message,
    inputAdmission: buildTrustedHostSessionInputAdmissionV1(null, requester.attribution),
    ...(machineAdmissionTransport ? { machineAdmissionTransport } : {}),
    // Machine admission has no "only when nothing is queued" mode, so the queue is read just before it.
    canAdmitPendingInput: async context => (!canAdmitPendingInput || await canAdmitPendingInput(context))
      && (!pendingAdmissionMode || !(await listPendingQueueV2DeliveryStatusesFromServer({ token: credentials.token, sessionId }))
        .some(entry => entry.status === 'queued' && entry.localId !== localId)),
  });
}
