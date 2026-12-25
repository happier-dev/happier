import { buildRuntimeTurnFailureMarkerLocalId } from '@happier-dev/agent-session-host/projectRuntimeTranscriptEvent';
import { ActionRequestAttributionV1Schema, deriveSessionInputActionRequestAttributionV1, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { buildTrustedHostSessionInputAdmissionV1, readSessionInputAuthority, SessionInputAdmissionReceiptV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { deriveSessionMessageAuthorAccountIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { SessionMessageV1Schema, type SessionMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import type { SessionPendingQueueDeliveryTiming } from '@happier-dev/protocol/account/settings/sessionPendingQueueDeliveryTiming';
import { resolvePendingPriorityInvocation } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { readSessionRuntimeActivityProjectionForPendingDrain } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import type { SessionTurnsProjectionV1, SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';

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
import { keepsItsSender } from '@/session/services/transcript/typedSender';
import { openSessionMessageContent } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionTurnsProjection } from '@/session/transport/http/sessionsHttp';
import { logger } from '@/ui/logger';

function readRecordProperty(value: unknown, key: string): unknown {
  return value && typeof value === 'object' ? (value as Readonly<Record<string, unknown>>)[key] : undefined;
}

type SendParams = Parameters<typeof sendSessionMessage>[0];

type ContinuedTurnRequester =
  /** The Session's own Account asked, or the input names nobody. */
  | Readonly<{ kind: 'owner' }>
  | Readonly<{ kind: 'other'; accountId: string; attribution: ActionRequestAttributionV1 }>
  | Readonly<{ kind: 'unknown' }>;

/** A Session its Home doesn't show now says nothing about whom the turn worked for: the recovery tries again. */
async function openContinuedSession({ credentials, idOrPrefix }: SendParams) {
  const session = await resolveSessionTransportContext({ reason: 'session-control', credentials, idOrPrefix, exact: true });
  if (!session.ok) throw new Error(`continued_turn_session_unavailable:${session.code}`);
  return session;
}

type LatestTurn = Readonly<{ projection: SessionTurnsProjectionV1; turn: SessionTurnV1 }>;

/** The inputs the Session's latest turn worked on, as its Home recorded them. */
async function readLatestTurnInputs(token: string, sessionId: string, { projection, turn }: LatestTurn): Promise<SessionMessageV1[]> {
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

/**
 * Whom a failed turn without a person's message worked for: a background Run, a Workflow step or a turn the
 * Agent started. The Session's process says it on the row that closes the turn; no name there is its own Account.
 */
async function readFailedTurnRequester(params: SendParams, turn: SessionTurnV1,
  ownAccountId: string | null, readRequester: (input: SessionMessageV1) => Promise<ContinuedTurnRequester>): Promise<ContinuedTurnRequester> {
  const { credentials: { token }, idOrPrefix: sessionId, canAdmitPendingInput } = params;
  const session = await openContinuedSession(params);
  const { turnId, agentTurnId } = turn;
  const readRow = async (localId: string): Promise<SessionMessageV1 | null> => {
    const lookup = await findTranscriptEncryptedMessageByLocalIdV2({ token, serverUrl: resolveServerHttpBaseUrl(), sessionId, localId });
    if (lookup.type === 'not_found') return null;
    if (lookup.type !== 'found') throw new Error('continued_turn_failure_unavailable');
    return SessionMessageV1Schema.parse(lookup.message);
  };
  for (const localId of new Set([buildRuntimeTurnFailureMarkerLocalId({ turnId, ...(agentTurnId ? { agentTurnId } : {}) }),
    buildRuntimeTurnFailureMarkerLocalId({ turnId })])) {
    const row = await readRow(localId);
    if (!row) continue;
    // Home keeps a receipt on every row a collaborator sent; the process's own row has none.
    if (row.inputAdmissionReceipt) return { kind: 'unknown' };
    const meta = readRecordProperty(openSessionMessageContent({ ...session, content: row.content }), 'meta');
    if (readRecordProperty(meta, 'runtimeTurnId') !== turnId) continue;
    const named = readRecordProperty(meta, 'actionRequestAttributionV1');
    if (named === undefined) return { kind: 'owner' };
    const attribution = ActionRequestAttributionV1Schema.safeParse(named).data;
    const accountId = attribution?.requester?.accountId;
    if (!attribution) return { kind: 'unknown' };
    if (!accountId) {
      // The message that asked for it answers, as it does for a turn it started itself.
      const asked = attribution.persona.sessionId === sessionId ? await readRow(attribution.requestRef) : null;
      return asked ? await readRequester(asked) : { kind: 'unknown' };
    }
    return accountId === ownAccountId ? { kind: 'owner' } : { kind: 'other', accountId, attribution };
  }
  // The row lands before its Home shows the turn as failed. Until then the recovery's own check keeps waiting.
  await canAdmitPendingInput?.({ rawSession: session.rawSession, metadata: null });
  return { kind: 'unknown' };
}

async function readHomeIdentity(token: string): Promise<string | null> {
  const serverId = readServerIdentityIdFromFeaturesSnapshot(await fetchServerFeaturesSnapshot({ serverUrl: resolveServerHttpBaseUrl(), token }));
  if (serverId === undefined) throw new Error('continued_turn_home_identity_unavailable');
  return serverId;
}

async function readContinuedTurnRequester(params: SendParams): Promise<ContinuedTurnRequester> {
  const { credentials, idOrPrefix: sessionId } = params;
  const { token } = credentials;
  const ownAccountId = readAccountIdFromToken(token);
  const projection = await fetchSessionTurnsProjection({ token, sessionId });
  const turn = projection?.turns.find(candidate => candidate.turnId === projection.latestTurnId);
  if (!projection || !turn) return { kind: 'unknown' };
  const readRequester = async (input: SessionMessageV1): Promise<ContinuedTurnRequester> => {
    const { messageRole, inputAdmissionReceipt } = input;
    if (messageRole !== 'user') return { kind: 'unknown' };
    // An Embed's visitor has no Account to go on for, and their turn never goes on as the owner's.
    if (SessionInputAdmissionReceiptV1Schema.safeParse(inputAdmissionReceipt).data?.sentByEmbedVisitor) return { kind: 'unknown' };
    const authorAccountId = deriveSessionMessageAuthorAccountIdV1({ messageRole, inputAdmissionReceipt });
    if (!inputAdmissionReceipt || (authorAccountId && authorAccountId === ownAccountId)) return { kind: 'owner' };
    const session = await openContinuedSession(params);
    const serverId = authorAccountId ? await readHomeIdentity(token) : null;
    const persona = serverId ? { serverId, sessionId } : null;
    const attribution = deriveSessionInputActionRequestAttributionV1({ requestRef: input.localId ?? null, persona, messageRole,
      inputAdmissionReceipt, inputAuthority: readSessionInputAuthority(
        readRecordProperty(openSessionMessageContent({ ...session, content: input.content }), 'meta'), 'stored'),
      origin: persona ? { kind: 'session', session: persona, messageId: input.id } : null });
    const accountId = attribution?.requester?.accountId;
    if (attribution && accountId && accountId !== ownAccountId) return { kind: 'other', accountId, attribution };
    // Home named another author that this computer could not qualify.
    return authorAccountId ? { kind: 'unknown' } : { kind: 'owner' };
  };
  // A finished Run or a Workflow step starts its turn as an event, not as anybody's message.
  const messages = (await readLatestTurnInputs(token, sessionId, { projection, turn })).filter(input => input.messageRole !== 'event' || input.inputAdmissionReceipt);
  if (messages.length === 0) return await readFailedTurnRequester(params, turn, ownAccountId, readRequester);
  const [first, ...others] = await Promise.all(messages.map(readRequester));
  const samePerson = (other: ContinuedTurnRequester) => other.kind === first?.kind
    && (other.kind !== 'other' || first.kind !== 'other' || other.accountId === first.accountId);
  // A turn several people worked on has no single requester.
  if (!first || !others.every(samePerson)) return { kind: 'unknown' };
  if (first.kind !== 'owner') return first;
  const session = await openContinuedSession(params);
  // Work of the owner that nobody typed may have run with another person's limits (`turnRequester.ts`).
  return messages.every(({ localId, inputAdmissionReceipt, content }) => keepsItsSender({ localId, inputAdmissionReceipt,
    meta: readRecordProperty(openSessionMessageContent({ ...session, content }), 'meta') }, ownAccountId))
    ? first : await readFailedTurnRequester(params, turn, ownAccountId, readRequester);
}

/** Starts a stopped Session for the message already queued, as that message's own sender. It adds no prompt. */
async function startQueuedInput(params: SendParams & Readonly<{ localId: string }>): ReturnType<typeof sendSessionMessage> {
  const sent = await sendSessionMessage({ ...params, pendingAdmissionMode: 'queued_user_input_only' });
  // A Home without this request refuses it. The message stays queued there, and Send now sends it.
  return !sent.ok && sent.admissionResult?.status === 'rejected' && sent.admissionResult.code === 'session_input_invalid'
    ? { ok: true, sessionId: params.idOrPrefix, localId: params.localId, waited: false, suppressed: true } : sent;
}

/**
 * The person lets queued messages wait until the Session's helpers are done, and helpers still work: nothing in the
 * queue goes out now, so nothing there would start the stopped turn again. The queue keeps waiting.
 * When the last helper ends right here, the queued message goes out as well, after the turn that goes on.
 */
async function queuedInputWaitsForHelpers(params: SendParams, timing: SessionPendingQueueDeliveryTiming | undefined): Promise<boolean> {
  if (timing !== 'after_runtime_idle') return false;
  const { rawSession } = await openContinuedSession(params);
  if (rawSession.active !== true || readSessionRuntimeActivityProjectionForPendingDrain(rawSession)?.state !== 'active') return false;
  const queued = (await listPendingQueueV2DeliveryStatusesFromServer({ token: params.credentials.token, sessionId: params.idOrPrefix }))
    .filter(entry => entry.status === 'queued');
  return queued.length > 0
    && !queued.some(({ requestedAction }) => requestedAction && resolvePendingPriorityInvocation(requestedAction.kind, 'ready', true));
}

/**
 * Sends "Continue where you left off" for the person whose turn stopped. The owner's turn continues as
 * the owner's message; another person's names them, so what was refused to their message stays refused.
 */
export async function sendSessionContinuationMessage({ pendingQueueDeliveryTiming, ...params }: SendParams & Readonly<{
  localId: string;
  pendingQueueDeliveryTiming?: SessionPendingQueueDeliveryTiming;
}>): ReturnType<typeof sendSessionMessage> {
  const { idOrPrefix: sessionId, localId, credentials } = params;
  if (params.pendingAdmissionMode === 'queued_user_input_only') return await startQueuedInput(params);
  const requester = await readContinuedTurnRequester(params);
  if (requester.kind === 'unknown') {
    logger.infoFile('[ConnectedServices] Continuation not sent: the stopped turn has no single known requester', { sessionId });
    return await startQueuedInput(params);
  }
  const { pendingAdmissionMode: requestedMode, canAdmitPendingInput, ...message } = params;
  const pendingAdmissionMode = await queuedInputWaitsForHelpers(params, pendingQueueDeliveryTiming) ? undefined : requestedMode;
  if (requester.kind === 'owner') return await sendSessionMessage({ ...params, pendingAdmissionMode });
  const machineAdmissionTransport = params.machineAdmissionTransport ?? getDaemonMachineAdmissionTransport(configuration.activeServerId);
  const sent = await sendSessionMessage({
    ...message,
    inputAdmission: buildTrustedHostSessionInputAdmissionV1(null, requester.attribution),
    ...(machineAdmissionTransport ? { machineAdmissionTransport } : {}),
    // Machine admission has no "only when nothing is queued" mode, so the queue is read just before it.
    canAdmitPendingInput: async context => (!canAdmitPendingInput || await canAdmitPendingInput(context))
      && (!pendingAdmissionMode || !(await listPendingQueueV2DeliveryStatusesFromServer({ token: credentials.token, sessionId }))
        .some(entry => entry.status === 'queued' && entry.localId !== localId)),
  });
  return sent.ok && sent.suppressed ? await startQueuedInput(params) : sent;
}
