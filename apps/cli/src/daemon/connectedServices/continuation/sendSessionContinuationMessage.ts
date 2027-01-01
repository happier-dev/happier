import { buildRuntimeTurnFailureMarkerLocalId } from '@happier-dev/agent-session-host/projectRuntimeTranscriptEvent';
import { resolveSenderPermissionMode } from '@happier-dev/agent-session-host/sessionInputPermission';
import { ActionRequestAttributionV1Schema, deriveSessionInputActionRequestAttributionV1, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { resolveEffectiveApiTokenPermissionModeV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { buildTrustedHostSessionInputAdmissionV1, readSessionInputAuthority, readSessionInputCausalPermissionAuthorityV1, SessionInputAdmissionReceiptV1Schema,
  type SessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { deriveSessionMessageAuthorAccountIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { SessionMessageV1Schema, type SessionMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import type { SessionPendingQueueDeliveryTiming } from '@happier-dev/protocol/account/settings/sessionPendingQueueDeliveryTiming';
import { deriveRestrictedSessionContinuationLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { resolvePendingPriorityInvocation } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { readSessionRuntimeActivityProjectionForPendingDrain } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import type { SessionTurnsProjectionV1, SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';

import { narrowWorkAuthority } from '@/agent/runtime/bridges/executionRun/takeExecutionRunInput';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import type { ScopedSessionRequester } from '@/daemon/spawn/scopedSessionLaunch';
import { listPendingQueueV2DeliveryStatusesFromServer } from '@/api/session/pendingQueueV2Transport';
import { findTranscriptEncryptedMessageByLocalIdV2 } from '@/api/session/transcriptMessageLookup';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import { getDaemonMachineAdmissionTransport } from '@/daemon/machineAdmissionTransport';
import { fetchServerFeaturesSnapshot, readServerIdentityIdFromFeaturesSnapshot } from '@/features/serverFeaturesClient';
import type { StoredCredentials } from '@/persistence';
import { fetchEncryptedTranscriptMessagesPage } from '@/session/replay/fetchEncryptedTranscriptMessages';
import { buildWorkflowSessionInputAdmissionV2 } from '@/session/services/sessionInputAdmissionIdentity';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { sendSessionMessage } from '@/session/services/sendSessionMessage';
import { keepsItsSender } from '@/session/services/transcript/typedSender';
import {
  openSessionMessageContent,
  readSessionPresentationContentFromMaterial,
  resolveSessionTransportContextFromMaterial,
  type SessionStoredContentCryptoContext,
} from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionTurnsProjection } from '@/session/transport/http/sessionsHttp';
import { logger } from '@/ui/logger';

function readRecordProperty(value: unknown, key: string): unknown {
  return value && typeof value === 'object' ? (value as Readonly<Record<string, unknown>>)[key] : undefined;
}

type SendParams = Parameters<typeof sendSessionMessage>[0];

type ContinuedTurnRequester =
  /** The Session's own Account asked, or the input names nobody. `limit` only where that input had one of its own. */
  | Readonly<{ kind: 'owner'; limit?: SessionInputCausalPermissionAuthorityV1 }>
  | Readonly<{ kind: 'other'; accountId: string; attribution: ActionRequestAttributionV1; limit: SessionInputCausalPermissionAuthorityV1 }>
  | Readonly<{ kind: 'unknown' }>;

/** The highest mode sharing gives a person who can't approve. */
const SHARED_LIMIT: SessionInputCausalPermissionAuthorityV1 = { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'safe-yolo' };

function lowerLimit(left: SessionInputCausalPermissionAuthorityV1 | undefined, right: SessionInputCausalPermissionAuthorityV1 | undefined) {
  return left && right ? narrowWorkAuthority(left, right.admittedPermissionCeiling) : left ?? right;
}

/** The message that goes on can't carry a limit to some models, so such an input only starts what the person sent. */
function hasModelLimit(input: SessionMessageV1): boolean {
  return Boolean(SessionInputAdmissionReceiptV1Schema.safeParse(input.inputAdmissionReceipt).data?.callerInputConstraints?.models);
}

/** The highest mode the input ran in for its sender, as its own turn settled it (`bindModeQueue`). */
function readInputLimit(meta: unknown, inputAdmissionReceipt: unknown): SessionInputCausalPermissionAuthorityV1 {
  const receipt = SessionInputAdmissionReceiptV1Schema.safeParse(inputAdmissionReceipt).data;
  const admitted = readSessionInputCausalPermissionAuthorityV1(meta, 'stored', receipt)
    ?? { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'yolo' as const };
  const limit = narrowWorkAuthority(admitted, resolveSenderPermissionMode(admitted.admittedPermissionCeiling, receipt));
  const constraints = receipt?.callerInputConstraints;
  return constraints ? narrowWorkAuthority(limit, resolveEffectiveApiTokenPermissionModeV1(constraints, limit.admittedPermissionCeiling)) : limit;
}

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
    // The message that asked for it answers, as it does for a turn it started itself.
    const asked = attribution.persona.sessionId === sessionId ? await readRow(attribution.requestRef) : null;
    if (asked && hasModelLimit(asked)) return { kind: 'unknown' };
    const askedFor = asked ? await readRequester(asked) : null;
    if (!accountId) return askedFor ?? { kind: 'unknown' };
    if (accountId === ownAccountId) return askedFor?.kind === 'owner' ? askedFor : { kind: 'owner' };
    return { kind: 'other', accountId, attribution, limit: askedFor?.kind === 'other' ? askedFor.limit : SHARED_LIMIT };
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

async function readAdmittedInputRequester(
  input: SessionMessageV1,
  sessionId: string,
  ownAccountId: string | null,
  meta: unknown,
  readHomeId: () => Promise<string | null>,
): Promise<ContinuedTurnRequester> {
  const { messageRole, inputAdmissionReceipt } = input;
  const receipt = inputAdmissionReceipt;
  const authorAccountId = deriveSessionMessageAuthorAccountIdV1({ messageRole, inputAdmissionReceipt });
  if (!inputAdmissionReceipt) return { kind: 'owner' };
  const inputAuthority = readSessionInputAuthority(meta, 'stored');
  const limit = readInputLimit(meta, inputAdmissionReceipt);
  // A mode the receipt lowers, as for a followed Session another person set, isn't in what the input was admitted for.
  const lowered = limit.admittedPermissionCeiling !== (inputAuthority?.permission.admittedPermissionCeiling ?? 'yolo');
  const owner = { kind: 'owner' as const,
    ...(lowered || receipt?.callerInputConstraints?.permissionModes || inputAuthority?.permission.requestedPermissionCeiling ? { limit } : {}) };
  if (authorAccountId && authorAccountId === ownAccountId) return owner;
  const serverId = authorAccountId ? await readHomeId() : null;
  const persona = serverId ? { serverId, sessionId } : null;
  const attribution = deriveSessionInputActionRequestAttributionV1({ requestRef: input.localId ?? null, persona, messageRole,
    inputAdmissionReceipt, inputAuthority,
    origin: persona ? { kind: 'session', session: persona, messageId: input.id } : null });
  const accountId = attribution?.requester?.accountId;
  if (attribution && accountId && accountId !== ownAccountId) return { kind: 'other', accountId, attribution, limit };
  // Home named another author that this computer could not qualify.
  return authorAccountId ? { kind: 'unknown' } : owner;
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
    const receipt = SessionInputAdmissionReceiptV1Schema.safeParse(inputAdmissionReceipt).data;
    if (receipt?.sentByEmbedVisitor) return { kind: 'unknown' };
    if (hasModelLimit(input)) return { kind: 'unknown' };
    if (!inputAdmissionReceipt) return { kind: 'owner' };
    const session = await openContinuedSession(params);
    const meta = readRecordProperty(openSessionMessageContent({ ...session, content: input.content }), 'meta');
    return await readAdmittedInputRequester(input, sessionId, ownAccountId, meta, () => readHomeIdentity(token));
  };
  // A finished Run or a Workflow step starts its turn as an event, not as anybody's message.
  const messages = (await readLatestTurnInputs(token, sessionId, { projection, turn })).filter(input => input.messageRole !== 'event' || input.inputAdmissionReceipt);
  if (messages.length === 0) return await readFailedTurnRequester(params, turn, ownAccountId, readRequester);
  const requesters = await Promise.all(messages.map(readRequester));
  const [first, ...others] = requesters;
  const samePerson = (other: ContinuedTurnRequester) => other.kind === first?.kind
    && (other.kind !== 'other' || first.kind !== 'other' || other.accountId === first.accountId);
  // A turn several people worked on has no single requester.
  if (!first || first.kind === 'unknown' || !others.every(samePerson)) return { kind: 'unknown' };
  const limit = requesters.map(requester => requester.kind === 'unknown' ? undefined : requester.limit).reduce(lowerLimit);
  if (first.kind === 'other') return { ...first, limit: limit ?? first.limit };
  const owner = { kind: 'owner' as const, ...(limit ? { limit } : {}) };
  const session = await openContinuedSession(params);
  // Work of the owner that nobody typed may have run with another person's limits (`turnRequester.ts`).
  if (messages.every(({ localId, inputAdmissionReceipt, content }) => keepsItsSender({ localId, inputAdmissionReceipt,
    meta: readRecordProperty(openSessionMessageContent({ ...session, content }), 'meta') }, ownAccountId))) return owner;
  const ranFor = await readFailedTurnRequester(params, turn, ownAccountId, readRequester);
  if (ranFor.kind === 'unknown') return ranFor;
  return ranFor.kind === 'other' ? { ...ranFor, limit: lowerLimit(ranFor.limit, limit) ?? ranFor.limit } : { ...ranFor, limit: lowerLimit(ranFor.limit, limit) };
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

/** Resolves the Home authority for the running installation's retained Start. */
export async function readRestrictedQuotaContinuationAuthority({ sessionId, token, scopedRequester }: Readonly<{
  sessionId: string;
  token: string;
  scopedRequester?: ScopedSessionRequester;
}>) {
  const { readScopedSessionRequester } = await import('@/daemon/sessionRegistry');
  const { readScopedSessionHomeAuthority } = await import('@/daemon/spawn/scopedSessionHomeCalls');
  const requester = scopedRequester ?? await readScopedSessionRequester(sessionId);
  const binding = requester?.start?.binding;
  const home = { token, serverId: configuration.activeServerId, serverHttpBaseUrl: resolveServerHttpBaseUrl() };
  const signed = requester && await readScopedSessionHomeAuthority(home, requester);
  if (!binding || !signed) throw new Error('continued_turn_session_unavailable');
  return { binding, signed, home, sessionKeyDigest: requester?.sessionKeyDigest };
}

/** Uses the running installation's exact Session key for quota recovery. */
export async function openRestrictedQuotaContinuationSession({ sessionId, token, signal, scopedRequester }: Readonly<{
  sessionId: string;
  token: string;
  signal?: AbortSignal;
  scopedRequester?: ScopedSessionRequester;
}>) {
  const { openRestrictedDaemonSession } = await import('@/daemon/spawn/resolveRestrictedDaemonSessionAttach');
  const { binding, signed, home, sessionKeyDigest } = await readRestrictedQuotaContinuationAuthority({ sessionId, token, scopedRequester });
  const session = await openRestrictedDaemonSession({
    sessionId, binding, authority: signed.authority, token, sessionKeyDigest, signal,
  });
  if (!session) throw new Error('continued_turn_session_unavailable');
  const readRecoveryMetadata = () => {
    const { metadata } = readSessionPresentationContentFromMaterial(session);
    return metadata && { ...metadata, machineId: metadata.machineId ?? binding.machineId };
  };
  return { session, binding, signed, home, readRecoveryMetadata };
}

async function sendRestrictedQuotaContinuation(
  params: SendParams,
  scopedRequester: ScopedSessionRequester | undefined,
  beforeAdmission?: (localId: string) => Promise<boolean>,
): ReturnType<typeof sendSessionMessage> {
  const { idOrPrefix: sessionId, credentials: { token }, signal, canAdmitPendingInput } = params;
  const { session, binding, signed, home, readRecoveryMetadata } = await openRestrictedQuotaContinuationSession({ sessionId, token, signal, scopedRequester });
  try {
    const crypto = resolveSessionTransportContextFromMaterial(session);
    if (!crypto.ok) throw new Error('continued_turn_session_unavailable');
    const { authorizeScopedSessionRuntimeCall } = await import('@/daemon/spawn/scopedSessionHomeCalls');
    const proof = await authorizeScopedSessionRuntimeCall(signed.authority, sessionId, signal);
    const reads = { token, sessionId, signal, resolveAuthorizationHeaders: () => proof };
    return await runWithServerHttpBaseUrl(signed.authority.projection.serverHttpBaseUrl, async () => {
      const projection = await fetchSessionTurnsProjection(reads);
      const turn = projection?.turns.find(candidate => candidate.turnId === projection.latestTurnId);
      const seq = turn?.transcriptAnchors?.startUserMessageSeq ?? turn?.transcriptAnchors?.userMessageSeqs?.[0];
      if (!turn || seq === undefined) throw new Error('continued_turn_input_unavailable');
      const page = await fetchEncryptedTranscriptMessagesPage({ ...reads, scope: 'all', afterSeq: seq - 1, limit: 1 });
      // A page row may carry a receipt this version cannot read. Its restrictions are unknown, so nothing goes on.
      const original = SessionMessageV1Schema.safeParse(page.messages.find(row => row.seq === seq)).data;
      if (original?.messageRole !== 'user' || !original.localId || original.inputAdmissionReceipt?.sentByEmbedVisitor) {
        throw new Error('continued_turn_input_unavailable');
      }
      const meta = readRecordProperty(openSessionMessageContent({ ...crypto, content: original.content }), 'meta');
      const admitted = await readAdmittedInputRequester(original, sessionId, binding.accountId, meta, async () => binding.serverIdentityId);
      if (admitted.kind === 'unknown') throw new Error('continued_turn_input_unavailable');
      const originalAuthority = readSessionInputAuthority(meta, 'stored');
      const requestedPermissionCeiling = admitted.limit?.admittedPermissionCeiling;
      const actionRequestAttributionV1 = admitted.kind === 'other' ? admitted.attribution : undefined;
      const inputAdmission = originalAuthority?.v === 2
        ? buildWorkflowSessionInputAdmissionV2(originalAuthority.workflow, { requestedPermissionCeiling, actionRequestAttributionV1 })
        : buildTrustedHostSessionInputAdmissionV1(null, actionRequestAttributionV1, requestedPermissionCeiling);
      const localId = deriveRestrictedSessionContinuationLocalId(sessionId, original.localId, turn.turnId);
      const machineAdmissionTransport = params.machineAdmissionTransport ?? getDaemonMachineAdmissionTransport(home.serverId);
      const sent = await sendSessionMessage({
        ...params,
        localId,
        signedStartSession: session,
        callerInputAuthorization: signed.authorization,
        targetMachineId: binding.machineId,
        recovery: { kind: 'resume', turnId: turn.turnId, originalLocalId: original.localId },
        inputAdmission,
        ...(machineAdmissionTransport ? { machineAdmissionTransport } : {}),
        canAdmitPendingInput: async context => (!canAdmitPendingInput || await canAdmitPendingInput({
          ...context, metadata: readRecoveryMetadata(),
        })) && (!beforeAdmission || await beforeAdmission(localId)),
      });
      return sent;
    });
  } finally {
    if (session.material.mode === 'e2ee') session.material.dataEncryptionKey.fill(0);
  }
}

/**
 * Sends "Continue where you left off" for the person whose turn stopped. The owner's turn continues as
 * the owner's message; another person's names them, so what was refused to their message stays refused.
 * It runs in no higher permission mode than the stopped input did for its sender.
 */
export async function sendSessionContinuationMessage({
  pendingQueueDeliveryTiming, continueBeforeQueuedInput, beforeContinuationAdmission, onContinuationSuppressed, scopedRequester, ...params
}: SendParams & Readonly<{
  localId: string;
  pendingQueueDeliveryTiming?: SessionPendingQueueDeliveryTiming;
  continueBeforeQueuedInput?: true;
  scopedRequester?: ScopedSessionRequester;
  beforeContinuationAdmission?: (localId: string) => Promise<boolean>;
  onContinuationSuppressed?: () => Promise<void>;
}>): ReturnType<typeof sendSessionMessage> {
  const { idOrPrefix: sessionId, localId, credentials } = params;
  const scoped = scopedRequester !== undefined || readRestrictedMachineCredentialScope(credentials.token) !== undefined;
  if (params.pendingAdmissionMode === 'queued_user_input_only') {
    // The signed machine scope does not admit queue-only starts. Leave the existing input queued.
    return scoped ? { ok: true, sessionId, localId, waited: false, suppressed: true } : await startQueuedInput(params);
  }
  if (continueBeforeQueuedInput && scoped) {
    const sent = await sendRestrictedQuotaContinuation(params, scopedRequester, beforeContinuationAdmission);
    if (sent.ok && sent.suppressed) await onContinuationSuppressed?.();
    return sent;
  }
  const requester = await readContinuedTurnRequester(params);
  if (requester.kind === 'unknown') {
    logger.infoFile('[ConnectedServices] Continuation not sent: the stopped turn has no single requester it can go on for', { sessionId });
    return await startQueuedInput(params);
  }
  const { pendingAdmissionMode: requestedMode, canAdmitPendingInput, ...message } = params;
  const pendingAdmissionMode = await queuedInputWaitsForHelpers(params, pendingQueueDeliveryTiming) ? undefined : requestedMode;
  const admitContinuation: SendParams['canAdmitPendingInput'] = beforeContinuationAdmission
    ? async context => (!canAdmitPendingInput || await canAdmitPendingInput(context)) && await beforeContinuationAdmission(localId)
    : canAdmitPendingInput;
  if (requester.kind === 'owner' && !requester.limit) {
    const sent = await sendSessionMessage({ ...params, pendingAdmissionMode, canAdmitPendingInput: admitContinuation });
    if (sent.ok && sent.suppressed) await onContinuationSuppressed?.();
    return sent;
  }
  const machineAdmissionTransport = params.machineAdmissionTransport ?? getDaemonMachineAdmissionTransport(configuration.activeServerId);
  const sent = await sendSessionMessage({
    ...message,
    inputAdmission: buildTrustedHostSessionInputAdmissionV1(null, requester.kind === 'other' ? requester.attribution : undefined,
      requester.limit?.admittedPermissionCeiling),
    ...(machineAdmissionTransport ? { machineAdmissionTransport } : {}),
    // Machine admission has no "only when nothing is queued" mode, so the queue is read just before it.
    canAdmitPendingInput: async context => (!canAdmitPendingInput || await canAdmitPendingInput(context))
      && (!pendingAdmissionMode || !(await listPendingQueueV2DeliveryStatusesFromServer({ token: credentials.token, sessionId }))
        .some(entry => entry.status === 'queued' && entry.localId !== localId))
      && (!beforeContinuationAdmission || await beforeContinuationAdmission(localId)),
  });
  if (!sent.ok || !sent.suppressed) return sent;
  await onContinuationSuppressed?.();
  return await startQueuedInput(params);
}
