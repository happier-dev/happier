import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import type { SessionPendingEnqueueByMachineRequestV1, SessionPendingExecutionRunEnqueueByMachineRequestV2 } from '@happier-dev/protocol';
import { buildCausalSessionInputAdmissionV1 } from './sessionInputAdmissionIdentity';
import { buildProtectedSessionInputTextRecordV1, buildTrustedHostSessionInputAdmissionV1, readSessionInputRequest, settleSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { encodeBase64, encrypt } from '@/api/encryption';
import { deriveCliX25519PublicKey } from '@/api/encryption/native25519';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { bindRequesterSessionCredentialScope } from '@/persistence';
import { openSessionStoredContent, sealSessionStoredContent } from '@/session/transport/encryption/sessionStoredContentCodec';
import { UserMessageSchema } from '@/api/types';
import { bindPeerSessionReturn, deriveSessionMessageReplyReturnLocalIdV1, PEER_SESSION_RETURN_BINDING_META_KEY,
  type SessionMessageReplyProgressV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { projectSessionMessageReplyOutcome, readSessionMessageReplyCapability, recoverSessionMessageRepliesForMachine,
  type DiscussionReplyReturnPublisher } from './sessionMessageReply';

import { resolveAccountProofKeys } from '@/auth/accountProofKeys';

afterEach(() => vi.restoreAllMocks());

it.each(['with an older and a data-key sign-in', 'after the Account replaced its recovery key'])('recognizes its own question on another computer %s', (form) => {
  const secret = new Uint8Array(32).fill(5);
  const contentRoot = new Uint8Array(32).fill(7);
  const machineKey = deriveAccountMachineKeyFromRecoverySecret(secret);
  const rotated = (legacyContentKey?: Uint8Array) => ({ type: 'rotatedContent' as const, contentRoot, recoveryLocator: new Uint8Array(32).fill(8),
    ...(legacyContentKey ? { legacyContentKey } : {}) });
  const [asking, checking] = form === 'after the Account replaced its recovery key' ? [rotated(), rotated(machineKey)] as const
    : [{ type: 'legacy' as const, secret }, { type: 'dataKey' as const, machineKey, publicKey: new Uint8Array(32) }] as const;
  const kept = structuredClone([asking, checking]);
  const source = { sourceSessionId: 'asking', sourceTurnId: 'turn', via: 'action' as const };
  const mark = bindPeerSessionReturn(resolveAccountProofKeys({ token: 'token', encryption: asking }), 'colleague', 'question', { kind: 'session', address: source });
  expect(mark).toEqual(expect.any(String));
  const check = { token: 'other computer', encryption: checking };
  expect(bindPeerSessionReturn(resolveAccountProofKeys(check), 'colleague', 'question', { kind: 'session', address: source })).toBe(mark);
  expect(bindPeerSessionReturn(resolveAccountProofKeys(check), 'colleague', 'question', { kind: 'session', address: { ...source, sourceSessionId: 'other' } })).not.toBe(mark);
  expect([asking, checking]).toEqual(kept);
});

function readPlainReplySource(url: string, sessionId: string) {
  if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
    mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
  } };
  if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
    id: sessionId, active: false, encryptionMode: 'plain',
  }) } };
  return null;
}

it('settles a refused Discussion publication once without replacing its native outcome', async () => {
  const discussion = { discussionId: 'discussion', messageId: 'question', throughSeq: 2, participantSessionId: 'participant' };
  let progress: SessionMessageReplyProgressV1 = { v: 1, mode: 'return', disposition: 'return_pending',
    acceptedTurnId: 'turn', discussion, outcome: { kind: 'pass' } };
  vi.spyOn(axios, 'get').mockImplementation(async url => readPlainReplySource(url, 'participant') ?? ({ status: 200, data: url.includes('/session-message-replies/pending')
    ? { v: 1, entries: progress.disposition === 'return_pending' ? [{ requestSessionId: 'participant', requestLocalId: 'original', progress }] : [], nextAfter: null }
    : { v: 1, status: 'available', progress } }));
  const settlements: unknown[] = [];
  vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
    settlements.push(body);
    progress = { ...progress, disposition: 'released', returnPublication: { kind: 'failed',
      failure: { code: 'action_disabled', phase: 'action_admission', retryable: false } } };
    return { status: 200, data: { v: 1, ok: true, progress } };
  });
  let publications = 0;
  const input = { machineId: 'machine', serverId: 'home', credentials: { token: 'token', encryption: null },
    signal: new AbortController().signal, isCurrent: async () => true,
    machineAdmissionTransport: async () => { throw new Error('unexpected Session return'); },
    markReturned: async () => { throw new Error('unexpected Session ACK'); },
    publishDiscussionReply: async () => { publications++; return { v: 1 as const, ok: false as const,
      error: 'discussion_post_denied' as const, failure: { code: 'action_disabled' as const, phase: 'action_admission' as const, retryable: false } }; } };
  await recoverSessionMessageRepliesForMachine(input);
  await recoverSessionMessageRepliesForMachine(input);
  expect(publications).toBe(1);
  expect(settlements).toEqual([{ kind: 'discussion_publication', discussionId: 'discussion', messageId: 'question', acceptedTurnId: 'turn',
    publication: { kind: 'failed', failure: { code: 'action_disabled', phase: 'action_admission', retryable: false } } }]);
  expect(progress.outcome).toEqual({ kind: 'pass' });
});

it('retains private approval custody and does not republish it for repeated recovery hints', async () => {
  const discussion = { discussionId: 'discussion', messageId: 'question', throughSeq: 2, participantSessionId: 'participant' };
  const progress = { v: 1, mode: 'return', disposition: 'return_pending', acceptedTurnId: 'turn', discussion,
    outcome: { kind: 'pass' }, returnPublication: { kind: 'approval_pending', artifactId: 'approval' } };
  vi.spyOn(axios, 'get').mockImplementation(async url => readPlainReplySource(url, 'participant') ?? ({ status: 200, data: url.includes('/session-message-replies/pending')
    ? { v: 1, entries: [{ requestSessionId: 'participant', requestLocalId: 'original', progress }], nextAfter: null }
    : { v: 1, status: 'available', progress } }));
  let publications = 0;
  const input = { machineId: 'machine', serverId: 'home', credentials: { token: 'token', encryption: null },
    signal: new AbortController().signal, isCurrent: async () => true,
    machineAdmissionTransport: async () => { throw new Error('unexpected Session return'); },
    markReturned: async () => { throw new Error('unexpected Session ACK'); },
    publishDiscussionReply: async () => { publications++; return { v: 1 as const, ok: false as const, error: 'discussion_post_denied' as const }; } };
  await recoverSessionMessageRepliesForMachine(input);
  await recoverSessionMessageRepliesForMachine(input);
  expect(publications).toBe(0);
});

it('retries a retained transient return only when the transport state advances', async () => {
  const discussion = { discussionId: 'discussion', messageId: 'question', throughSeq: 2, participantSessionId: 'participant' };
  let progress: SessionMessageReplyProgressV1 = { v: 1, mode: 'return', disposition: 'return_pending', acceptedTurnId: 'turn', discussion, outcome: { kind: 'pass' } };
  const failure = { code: 'discussions_unavailable' as const, phase: 'session_transport' as const, retryable: true };
  vi.spyOn(axios, 'get').mockImplementation(async url => readPlainReplySource(url, 'participant') ?? ({ status: 200, data: url.includes('/session-message-replies/pending')
    ? { v: 1, entries: [{ requestSessionId: 'participant', requestLocalId: 'original', progress }], nextAfter: null }
    : { v: 1, status: 'available', progress } }));
  vi.spyOn(axios, 'post').mockImplementation(async () => {
    progress = { ...progress, returnPublication: { kind: 'failed', failure } };
    return { status: 200, data: { v: 1, ok: true, progress } };
  });
  let publications = 0;
  const input = { machineId: 'machine', serverId: 'home', credentials: { token: 'token', encryption: null },
    signal: new AbortController().signal, isCurrent: async () => true,
    machineAdmissionTransport: async () => { throw new Error('unexpected Session return'); },
    markReturned: async () => { throw new Error('unexpected Session ACK'); },
    publishDiscussionReply: async () => { publications++; return { v: 1 as const, ok: false as const,
      error: 'discussions_unavailable' as const, failure }; } };
  await recoverSessionMessageRepliesForMachine(input);
  await recoverSessionMessageRepliesForMachine(input);
  expect(publications).toBe(1);
  expect(progress.disposition).toBe('return_pending');
  await recoverSessionMessageRepliesForMachine({ ...input, retryFailedPublications: true });
  expect(publications).toBe(2);
});

it('holds a missing scoped capability authorization without falling back to the Account bearer', async () => {
  const read = vi.spyOn(axios, 'get');
  expect(await readSessionMessageReplyCapability({ credentials: { token: 'account-token' }, sessionId: 'target',
    resolveAuthorizationHeaders: () => null })).toBe('unavailable');
  expect(read).not.toHaveBeenCalled();
});

it('never projects a declined private Discussion draft into public return text', async () => {
  expect(await projectSessionMessageReplyOutcome({ credentials: { token: 'token', encryption: null },
    serverId: 'home', sessionId: 'draft-session', localId: 'original', outcome: { kind: 'declined' } })).toBeNull();
});

it('recovers a human-origin return through the original reply owner without a source turn', async () => {
  const requestSessionId = 'c' + 'c'.repeat(24);
  const destinationId = 'c' + 'd'.repeat(24);
  const progress = { v: 1, mode: 'return', disposition: 'return_pending', acceptedTurnId: 'accepted-turn',
    humanOrigin: { sessionId: destinationId }, outcome: { kind: 'pass' } };
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.includes('/session-message-replies/pending')) return { status: 200, data: { v: 1,
      entries: [{ requestSessionId, requestLocalId: 'human-ask', progress }], nextAfter: null } };
    if (url.endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (url.endsWith(`/v2/sessions/${destinationId}`)) return { status: 200, data: { session: createSessionRecordFixture({
      id: destinationId, encryptionMode: 'plain', active: true, metadata: JSON.stringify({ machineId: 'machine-source' }),
    }) } };
    const source = readPlainReplySource(url, requestSessionId);
    if (source) return source;
    throw new Error(`unexpected_human_return_read:${url}`);
  });
  const sent: unknown[] = [];
  const returned: unknown[] = [];
  await recoverSessionMessageRepliesForMachine({ machineId: 'machine-target', serverId: 'home',
    credentials: { token: 'token', encryption: null }, signal: new AbortController().signal, isCurrent: async () => true,
    machineAdmissionTransport: async request => { sent.push(request); return { status: 'accepted', localId: request.localId }; },
    markReturned: async request => { returned.push(request); return { v: 1, ok: true, progress: { ...progress,
      v: 1, mode: 'return', disposition: 'returned', outcome: { kind: 'pass' } } }; },
  });
  const localId = deriveSessionMessageReplyReturnLocalIdV1({ sessionId: requestSessionId, localId: 'human-ask', acceptedTurnId: 'accepted-turn' });
  expect(sent).toEqual([expect.objectContaining({ sessionId: destinationId, localId,
    content: { t: 'plain', v: expect.objectContaining({ meta: expect.objectContaining({
      happierInputRequestV1: expect.objectContaining({ returnedAnswer: expect.objectContaining({
        requestSessionId, requestLocalId: 'human-ask', outcome: 'pass', senderSessionId: requestSessionId,
      }) }),
    }) }) },
  })]);
  expect(returned).toEqual([{ requestSessionId, requestLocalId: 'human-ask', returnedInputLocalId: localId }]);
  expect(vi.mocked(axios.get).mock.calls.filter(([url]) => url.endsWith('/by-local-id/human-ask/reply'))).toHaveLength(0);
});

it.each(['pass', 'failed', 'cancelled', 'terminal_no_result'] as const)('returns a Discussion %s through its resource publisher without sending to the causal Session', async kind => {
  const requestSessionId = 'participant';
  const discussion = { discussionId: 'discussion', messageId: 'question', throughSeq: 2, participantSessionId: requestSessionId };
  const actionRequestAttributionV1 = { requestRef: 'original-cause', requester: { serverId: 'home', accountId: 'person' },
    persona: { serverId: 'home', sessionId: requestSessionId }, origin: null };
  const progress = { v: 1, mode: 'return', disposition: 'return_pending', acceptedTurnId: 'turn', discussion,
    sourceSession: { sourceSessionId: 'asker', sourceTurnId: 'source-turn', via: 'action' }, outcome: { kind }, actionRequestAttributionV1 };
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.includes('/session-message-replies/pending')) return { status: 200, data: { v: 1,
      entries: [{ requestSessionId, requestLocalId: 'original', progress }], nextAfter: null } };
    const source = readPlainReplySource(url, requestSessionId);
    if (source) return source;
    throw new Error(`unexpected_discussion_return_read:${url}`);
  });
  const { recoverSessionMessageRepliesForMachine } = await import('./sessionMessageReply');
  vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { v: 1, ok: true, progress: { ...progress,
    disposition: 'released' } } });
  const input = { machineId: 'machine', serverId: 'home', credentials: { token: 'token', encryption: null },
    signal: new AbortController().signal, isCurrent: async () => true,
    machineAdmissionTransport: async () => { throw new Error('A Discussion return must not enter a Session'); },
    markReturned: async () => { throw new Error('Only the atomic Discussion writer acknowledges this return'); } };
  await recoverSessionMessageRepliesForMachine(input); // Unavailable publisher leaves original custody pending.
  const publications: unknown[] = [];
  await recoverSessionMessageRepliesForMachine({ ...input, publishDiscussionReply: async request => {
    publications.push(request);
    return { v: 1, ok: false, error: 'discussion_post_denied' };
  } });
  expect(publications).toEqual([expect.objectContaining({ serverId: 'home', requestSessionId, requestLocalId: 'original',
    acceptedTurnId: 'turn', discussion, outcome: { kind }, actionRequestAttributionV1 })]);
  if (kind === 'pass') {
    await expect(recoverSessionMessageRepliesForMachine({ ...input, publishDiscussionReply: async () => {
      throw new Error('publication_acknowledgement_lost');
    } })).rejects.toThrow('publication_acknowledgement_lost');
  }
});

it.each([
  { replyMode: undefined, accountId: 'bob' },
  { replyMode: 'wait', accountId: 'bob' },
  { replyMode: 'return', accountId: null },
] as const)('retains the original cause and immediate sender (reply $replyMode, requester $accountId)', async ({ replyMode, accountId }) => {
  const sessionId = 'c' + 'e'.repeat(24);
  const cause = { requestRef: 'bob-input', requester: accountId ? { serverId: 'home', accountId } : null,
    persona: { serverId: 'home', sessionId: 'release-bot' },
    origin: { kind: 'session' as const, session: { serverId: 'home', sessionId: 'release-bot' }, messageId: 'bob-message' } };
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/reply-capability')) return { status: 200, data: { v: 1, protocolVersions: [1] } };
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    } };
    if (url.includes(`/v2/sessions/${sessionId}/delivery-mutes`)) return { status: 200, data: { scopes: [] } };
    if (url.includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
      id: sessionId, encryptionMode: 'plain', active: true, metadata: JSON.stringify({ machineId: 'machine-a', path: '/repo' }),
    }) } };
    throw new Error(`unexpected_forward_http:${url}`);
  });
  const inputAdmission = buildCausalSessionInputAdmissionV1({ sourceSessionId: 'sender-bot', sourceTurnId: 'sender-turn',
    sourceInputId: 'sender-input', via: 'action', callerDepth: 1, actionRequestAttributionV1: cause,
    causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } });
  const { sendSessionMessage } = await import('./sendSessionMessage');
  let delivered: unknown;
  let replyCarrier: unknown;
  await expect(sendSessionMessage({ credentials: { token: 'bot-token', encryption: null },
    idOrPrefix: sessionId, message: 'Investigate', localId: 'forwarded-input', wait: false, timeoutMs: 30000, inputAdmission,
    ...(replyMode ? { replyIntent: { mode: replyMode } } : {}),
    machineAdmissionTransport: async request => {
      replyCarrier = request.reply;
      if (request.content.t !== 'plain') throw new Error('missing_forwarded_plain_input');
      const body = UserMessageSchema.parse(request.content.v);
      const protectedInput = readSessionInputRequest(body.meta);
      if (!protectedInput || protectedInput.v !== 1) throw new Error('missing_forwarded_request');
      const authority = settleSessionInputRequestV1({ request: protectedInput,
        currentSessionPermissionCeiling: 'default', inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' } });
      expect(authority.sourceSession).toEqual({ sourceSessionId: 'sender-bot', sourceTurnId: 'sender-turn', sourceInputId: 'sender-input', via: 'action' });
      delivered = deriveSessionInputActionRequestAttributionV1({ requestRef: request.localId,
        persona: { serverId: 'home', sessionId }, origin: null, messageRole: 'user',
        inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' }, inputAuthority: authority });
      return { status: 'accepted', localId: request.localId };
    },
  })).resolves.toMatchObject({ ok: true });
  expect(delivered).toEqual(cause);
  if (replyMode) expect(replyCarrier).toMatchObject({ mode: replyMode, actionRequestAttributionV1: cause });
});

it('fails closed before a non-ignorable ask on an older host and preserves reply custody on a supported host', async () => {
  const sessionId = 'c' + 'b'.repeat(24);
  let supported = false;
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/reply-capability')) return { status: supported ? 200 : 404,
      data: supported ? { v: 1, protocolVersions: [1] } : {} };
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
    if (url.includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session:
      createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', active: true, metadata: '{}' }) } };
    throw new Error(`unexpected_ask_http:${url}`);
  });
  const write = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { didWrite: true } });
  const { sendSessionMessage } = await import('./sendSessionMessage');
  const send = () => sendSessionMessage({ credentials: { token: 'token', encryption: null },
    idOrPrefix: sessionId, message: 'Which revision?', localId: 'ask-1', wait: false, timeoutMs: 30000,
    replyIntent: { mode: 'wait' } });
  await expect(send()).resolves.toMatchObject({ ok: false, code: 'unsupported' });
  expect(write).not.toHaveBeenCalled();
  supported = true;
  await expect(send()).resolves.toMatchObject({ ok: true, localId: 'ask-1' });
  expect(write).toHaveBeenCalledWith(expect.stringContaining('/pending'), expect.objectContaining({
    reply: { mode: 'wait' }, content: { t: 'plain', v: expect.objectContaining({ meta: expect.objectContaining({
      happierInputRequestV1: expect.objectContaining({ replyIntent: { mode: 'wait' } }),
    }) }) },
  }), expect.anything());
});

it.each([
  { mode: 'wait', active: true }, { mode: 'continue', active: true },
  { mode: 'continue', active: false },
] as const)('returns a $mode question answer with an active=$active asker through receiver admission', async ({ mode, active }) => {
  const sessionId = 'c' + 'a'.repeat(24);
  let observedActive = active;
  const sent: Array<SessionPendingEnqueueByMachineRequestV1 | SessionPendingExecutionRunEnqueueByMachineRequestV2> = [];
  vi.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url.endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
    } };
    if (url.includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
      id: sessionId, encryptionMode: 'plain', active: observedActive, latestTurnStatus: 'in_progress',
      pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
      metadata: JSON.stringify({ machineId: 'machine-a', path: '/repo', claudeSessionId: 'native-1',
        runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } }),
    }) } };
    throw new Error(`unexpected_reply_http:${url}`);
  });
  const { deliverSessionMessageReply } = await import('./sessionMessageReply');
  const actionRequestAttributionV1 = { requestRef: 'bob-input', requester: { serverId: 'home', accountId: 'bob' },
    persona: { serverId: 'home', sessionId: 'release-bot' }, origin: null };
  const machineResumeTransport = vi.fn(async () => {
    observedActive = true;
    return { type: 'success' as const, sessionId };
  });
  const deliver = () => deliverSessionMessageReply({
    credentials: { token: 'token', encryption: null }, sessionId,
    requestSessionId: sessionId, requestLocalId: 'question-1',
    message: 'Use the existing database', outcome: 'answer', mode,
    senderSessionId: 'manager',
    answeredBy: { v: 1, kind: 'happierSession', sourceSessionId: 'manager', via: 'action' },
    actionRequestAttributionV1,
    machineAdmissionTransport: async request => { sent.push(request); return { status: 'accepted', localId: request.localId }; },
    machineResumeTransport,
  });
  await expect(deliver()).resolves.toMatchObject({ ok: true, waited: false,
    receiverDelivery: { disposition: active ? 'next_turn' : 'wake' } });
  await expect(deliver()).resolves.toMatchObject({ ok: true, localId: sent[0]?.localId });
  expect(sent).toHaveLength(2);
  expect(sent[1]?.localId).toBe(sent[0]?.localId);
  const envelope = sent[0]?.content;
  if (!envelope || envelope.t !== 'plain') throw new Error('missing_plain_reply');
  expect(envelope.v).toMatchObject({ meta: {
    happierProvenanceV1: { v: 1, kind: 'host', producer: 'sessionAction' },
    happierInputRequestV1: { producer: 'sessionAction', actionRequestAttributionV1, returnedAnswer: {
      requestSessionId: sessionId, requestLocalId: 'question-1', outcome: 'answer',
      delivery: 'wake',
      senderSessionId: 'manager',
      answeredBy: { kind: 'happierSession', sourceSessionId: 'manager' },
    } },
  } });
  expect(sent[0]?.requestedAction).toEqual({ v: 1, kind: 'enqueue' });
  // Only an answer to a stopped Session asks for its start.
  expect(sent[0] && 'resumeWhenAvailable' in sent[0] ? sent[0].resumeWhenAvailable : undefined).toBe(active ? undefined : true);
  if (active) expect(machineResumeTransport).not.toHaveBeenCalled();
  else expect(machineResumeTransport).toHaveBeenCalled();
});

it('recovers the original pending return after a lost receipt without a second answer identity', async () => {
  const requestSessionId = 'c' + 'c'.repeat(24);
  const sourceSessionId = 'c' + 'd'.repeat(24);
  const admitted: string[] = [];
  const admittedCauses: unknown[] = [];
  const originalCause = { requestRef: 'bob-input', requester: { serverId: 'home', accountId: 'bob' },
    persona: { serverId: 'home', sessionId: requestSessionId }, origin: null };
  let disposition: 'return_pending' | 'returned' = 'return_pending';
  const progress = (): SessionMessageReplyProgressV1 => ({ v: 1, mode: 'return', disposition, acceptedTurnId: 'accepted-turn',
    sourceSession: { sourceSessionId, sourceTurnId: 'source-turn', via: 'action' }, outcome: { kind: 'pass' },
    actionRequestAttributionV1: originalCause });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.includes('/session-message-replies/pending')) return { status: 200, data: { v: 1,
      entries: [{ requestSessionId, requestLocalId: 'original-ask', progress: progress() }], nextAfter: null } };
    if (url.endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
    if (url.includes(`/v2/sessions/${sourceSessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
      id: sourceSessionId, encryptionMode: 'plain', active: true, metadata: JSON.stringify({ machineId: 'machine-source', path: '/repo' }),
    }) } };
    const source = readPlainReplySource(url, requestSessionId);
    if (source) return source;
    throw new Error(`unexpected_recovery_read:${url}`);
  });
  const { recoverSessionMessageRepliesForMachine } = await import('./sessionMessageReply');
  let receipts = 0;
  const recover = () => recoverSessionMessageRepliesForMachine({ machineId: 'machine-target', serverId: 'home',
    credentials: { token: 'token', encryption: null }, signal: new AbortController().signal, isCurrent: async () => true,
    machineAdmissionTransport: async request => {
      admitted.push(request.localId);
      if (request.content.t !== 'plain') throw new Error('missing_recovered_plain_input');
      admittedCauses.push(readSessionInputRequest(UserMessageSchema.parse(request.content.v).meta)?.actionRequestAttributionV1);
      return { status: 'accepted', localId: request.localId };
    },
    markReturned: async () => {
      if (++receipts === 1) throw new Error('lost_socket_receipt');
      disposition = 'returned';
      return { v: 1, ok: true, progress: progress() };
    },
  });
  await expect(recover()).rejects.toThrow('lost_socket_receipt');
  await recover();
  await recover();
  expect(admitted).toHaveLength(2);
  expect(admitted[0]).toBe(admitted[1]);
  expect(receipts).toBe(2);
  expect(admittedCauses).toEqual([originalCause, originalCause]);
});

it('uses admitted native return custody and stops before admission after local Machine activity retires', async () => {
  const requestSessionId = 'c' + 'f'.repeat(24);
  const sourceSessionId = 'c' + '1'.repeat(24);
  const returnRecipient = { kind: 'execution_run', runId: 'run-source' } as const;
  const progress = { v: 1, mode: 'return', disposition: 'return_pending', acceptedTurnId: 'turn',
    sourceSession: { sourceSessionId, sourceTurnId: 'turn-source', via: 'action' }, outcome: { kind: 'pass' } };
  let live = true;
  let revoke = false;
  const sent: Array<SessionPendingEnqueueByMachineRequestV1 | SessionPendingExecutionRunEnqueueByMachineRequestV2> = [];
  const marked: string[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.includes('/session-message-replies/pending')) return { status: 200, data: { v: 1,
      entries: [{ requestSessionId, requestLocalId: 'ask', progress, returnRecipient }], nextAfter: null } };
    if (url.endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (url.includes(`/v2/sessions/${sourceSessionId}`)) {
      if (revoke) live = false;
      return { status: 200, data: { session: createSessionRecordFixture({ id: sourceSessionId,
        encryptionMode: 'plain', active: true, metadata: JSON.stringify({ machineId: 'machine-source', path: '/repo' }) }) } };
    }
    const source = readPlainReplySource(url, requestSessionId);
    if (source) return source;
    throw new Error(`unexpected_native_recovery_read:${url}`);
  });
  const { recoverSessionMessageRepliesForMachine } = await import('./sessionMessageReply');
  const recover = () => recoverSessionMessageRepliesForMachine({ machineId: 'target-machine', serverId: 'home',
    credentials: { token: 'token', encryption: null }, signal: new AbortController().signal,
    isCurrent: async () => live, machineAdmissionTransport: async request => {
      sent.push(request); return { status: 'accepted', localId: request.localId };
    }, markReturned: async request => {
      marked.push(request.returnedInputLocalId);
      return { v: 1, ok: true, progress: { v: 1, mode: 'return', disposition: 'returned',
        acceptedTurnId: 'turn', sourceSession: { sourceSessionId, sourceTurnId: 'turn-source', via: 'action' }, outcome: { kind: 'pass' } } };
    } });
  await recover();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ v: 2, recipient: { kind: 'execution_run', runId: 'run-source' } });
  expect(marked).toEqual([sent[0]!.localId]);
  revoke = true;
  await recover();
  expect(sent).toHaveLength(1);
  expect(marked).toHaveLength(1);
});

it('does not read content or publish when the next admitted inventory has no eligible originals', async () => {
  const effects = vi.fn();
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.includes('/session-message-replies/pending')) return { status: 200, data: { v: 1,
      entries: [], nextAfter: null } };
    throw new Error('Unexpected content read after original custody became unavailable');
  });
  const { recoverSessionMessageRepliesForMachine } = await import('./sessionMessageReply');
  await recoverSessionMessageRepliesForMachine({ machineId: 'machine', serverId: 'home', credentials: { token: 'token', encryption: null },
    signal: new AbortController().signal, isCurrent: async () => true,
    machineAdmissionTransport: async request => { effects(); return { status: 'accepted', localId: request.localId }; },
    markReturned: async () => { effects(); return { v: 1, ok: false, error: 'unavailable' }; } });
  expect(effects).not.toHaveBeenCalled();
});

it('rechecks installed custody before waking an inactive requester after Pending admission', async () => {
  const requestSessionId = 'c' + '5'.repeat(24);
  const sourceSessionId = 'c' + '6'.repeat(24);
  const progress = { v: 1, mode: 'return', disposition: 'return_pending', acceptedTurnId: 'turn',
    sourceSession: { sourceSessionId, sourceTurnId: 'source-turn', via: 'action' }, outcome: { kind: 'pass' } };
  let live = true;
  let revokeAfterAdmission = false;
  const resumed: string[] = [];
  let receipts = 0;
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.includes('/session-message-replies/pending')) return { status: 200, data: { v: 1,
      entries: [{ requestSessionId, requestLocalId: 'ask', progress }], nextAfter: null } };
    if (url.endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (url.includes(`/v2/sessions/${sourceSessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
      id: sourceSessionId, encryptionMode: 'plain', active: false, metadata: JSON.stringify({ machineId: 'source-machine',
        path: '/repo', claudeSessionId: 'native', runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } }),
    }) } };
    const source = readPlainReplySource(url, requestSessionId);
    if (source) return source;
    throw new Error(`unexpected_resume_recovery_read:${url}`);
  });
  const { recoverSessionMessageRepliesForMachine } = await import('./sessionMessageReply');
  const recover = () => recoverSessionMessageRepliesForMachine({ machineId: 'target-machine', serverId: 'home',
    credentials: { token: 'token', encryption: null }, signal: new AbortController().signal, isCurrent: async () => live,
    machineAdmissionTransport: async request => {
      if (revokeAfterAdmission) live = false;
      return { status: 'accepted', localId: request.localId };
    }, machineResumeTransport: async method => { resumed.push(method); return { type: 'success', sessionId: sourceSessionId }; },
    markReturned: async () => { receipts++; return { v: 1, ok: true, progress: { ...progress,
      v: 1, mode: 'return', disposition: 'returned', sourceSession: { sourceSessionId, sourceTurnId: 'source-turn', via: 'action' },
      outcome: { kind: 'pass' } } }; },
  });
  await recover();
  expect(resumed).toHaveLength(1);
  expect(receipts).toBe(1);
  revokeAfterAdmission = true;
  await recover();
  expect(resumed).toHaveLength(1);
  expect(receipts).toBe(1);
});

it('keeps pre-provider cancellation in original input identity without inventing an accepted turn', async () => {
  const sessionId = 'c' + '7'.repeat(24);
  const requestSessionId = 'c' + '8'.repeat(24);
  const admitted: string[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (url.includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
      id: sessionId, encryptionMode: 'plain', active: true, metadata: JSON.stringify({ machineId: 'source-machine', path: '/repo' }),
    }) } };
    throw new Error(`unexpected_cancel_return_read:${url}`);
  });
  const { deliverSessionMessageReply } = await import('./sessionMessageReply');
  await deliverSessionMessageReply({ credentials: { token: 'token', encryption: null }, sessionId,
    requestSessionId, requestLocalId: 'cancelled-before-provider', requestKind: 'session_input',
    outcome: 'cancelled', message: 'The requested work was cancelled.', mode: 'wait',
    machineAdmissionTransport: async request => { admitted.push(request.localId); return { status: 'accepted', localId: request.localId }; } });
  expect(admitted).toEqual([deriveSessionMessageReplyReturnLocalIdV1({ sessionId: requestSessionId, localId: 'cancelled-before-provider' })]);
});

it.each([
  { name: 'missing destination', address: 'missing', retained: false, outcome: { kind: 'pass' } },
  { name: 'different destination', address: 'different', retained: false, outcome: { kind: 'pass' } },
  { name: 'matching destination', address: 'matching', retained: false, outcome: { kind: 'pass' } },
  { name: 'requester scope with a binding', address: 'bound', retained: false, outcome: { kind: 'pass' } },
  { name: 'matching sealed destination with a different proof', address: 'different-proof', retained: false, outcome: { kind: 'pass' } },
  { name: 'withdrawn Pending original', address: 'matching', retained: true, outcome: { kind: 'cancelled' } },
  { name: 'refused execution Run original', address: 'matching', retained: true, outcome: { kind: 'failed' } },
  { name: 'externally linked provider-accepted original', address: 'matching', retained: true, outcome: { kind: 'pass' } },
] as const)('recovers a sealed Discussion return only to the original destination ($name)', async ({ address, retained, outcome }) => {
  const requestSessionId = 'c' + '9'.repeat(24);
  const localId = 'original';
  const machineKey = new Uint8Array(32).fill(7);
  const accountCredentials = { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(8) } };
  const requesterScoped = address !== 'different-proof';
  const credentials = requesterScoped
    ? bindRequesterSessionCredentialScope({ token: 'token', encryption: {
      type: 'dataKey', machineKey, publicKey: deriveCliX25519PublicKey(machineKey),
    } }, { serverId: 'home', serverHttpBaseUrl: 'https://home.test', requesterSession: {
      sessionId: requestSessionId, attribution: { serverId: 'home', accountId: 'person', machineId: 'machine', installationId: 'install' },
    } })
    : accountCredentials;
  const key = await createResourceDataKey({ credentials, mode: 'e2ee', suite: 'legacy', purpose: 'session' });
  if (key.mode !== 'e2ee') throw new Error('Expected an encrypted Session');
  const discussion = { discussionId: 'discussion', messageId: 'question', throughSeq: 2, participantSessionId: requestSessionId };
  const binding = address === 'bound'
    ? bindPeerSessionReturn(resolveAccountProofKeys(accountCredentials), requestSessionId, localId, { kind: 'discussion', address: discussion })
    : address === 'different-proof' ? 'different-proof' : undefined;
  const host = buildTrustedHostSessionInputAdmissionV1('ui');
  const content = sealSessionStoredContent({
    mode: 'e2ee', ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' },
    payload: buildProtectedSessionInputTextRecordV1({
      text: 'Original request',
      ...(binding ? { meta: { [PEER_SESSION_RETURN_BINDING_META_KEY]: binding } } : {}),
      admission: {
        ...host, request: address !== 'missing'
          ? { ...host.request, producer: 'sessionAction', replyIntent: { mode: 'return' },
            discussionAddressing: address === 'different' ? { ...discussion, messageId: 'original-question' } : discussion }
          : host.request,
      },
    }),
  });
  const get = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    if (url.endsWith('/session-message-replies/pending')) return { status: 200, data: { v: 1, nextAfter: null, entries: [{
      requestSessionId, requestLocalId: localId, progress: { v: 1, mode: 'return', disposition: 'return_pending',
        discussion, outcome },
    }] } };
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'e2ee', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    } };
    if (url.endsWith(`/v2/sessions/${requestSessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
      id: requestSessionId, encryptionMode: 'e2ee', active: false, dataEncryptionKey: key.dataEncryptionKey,
    }) } };
    if (url.endsWith(`/messages/by-local-id/${localId}`)) {
      const params = config?.params;
      const includesRetainedInput = typeof params === 'object' && params !== null
        && 'include' in params && params.include === 'retainedInput';
      if (retained && !includesRetainedInput) {
        throw new axios.AxiosError('Message not found', undefined, undefined, undefined, {
          status: 404, data: { error: 'Message not found' },
        } as ConstructorParameters<typeof axios.AxiosError>[4]);
      }
      return { status: 200, data: {
        message: { id: 'original-message', localId, seq: retained ? 0 : 1, content, createdAt: 1, updatedAt: 1 },
      } };
    }
    if (url.endsWith('/pending')) return { status: 200, data: { pending: [] } };
    throw new Error(`Unexpected Home read ${url}`);
  });
  const publishDiscussionReply = vi.fn<DiscussionReplyReturnPublisher>(async publication => {
    if (!('message' in publication)) throw new Error('Expected a Session reply');
    return { v: 1, ok: true, value: { messageSeq: 3, message: {
      id: 'answer', discussionId: publication.discussion.discussionId, localId: 'reply', seq: 3,
      authorAccountId: 'account', accountActor: { v: 1, accountId: 'account', profile: null }, producerV1: null,
      content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: publication.message }] } },
      mentionedAccountIds: [], createdAt: 2,
    } } };
  });
  const settled: unknown[] = [];
  vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
    settled.push(body);
    return { status: 200, data: { v: 1, ok: true, progress: { v: 1, mode: 'return', disposition: 'released', discussion, outcome } } };
  });
  await recoverSessionMessageRepliesForMachine({
    credentials, machineId: 'machine', serverId: 'home',
    ...(requesterScoped ? { requesterSessionId: requestSessionId } : {}),
    signal: new AbortController().signal, isCurrent: async () => true, publishDiscussionReply,
    machineAdmissionTransport: async () => { throw new Error('unexpected Session return'); },
    markReturned: async () => { throw new Error('unexpected Session ACK'); },
  });
  if (address === 'matching' || address === 'bound') expect(publishDiscussionReply).toHaveBeenCalledWith(expect.objectContaining({ discussion, outcome }), expect.anything());
  else expect(publishDiscussionReply).not.toHaveBeenCalled();
  // Only a computer with the Account's key can end the question; a requester's computer compares the sealed destination.
  expect(settled).toEqual(address === 'different-proof' ? [{ kind: 'discussion_publication', discussionId: 'discussion', messageId: 'question',
    publication: { kind: 'failed', failure: { code: 'discussion_data_key_changed', phase: 'machine_publisher', retryable: false } } }] : []);
  if (retained) expect(get.mock.calls.map(([url]) => url)).not.toContainEqual(expect.stringMatching(/\/v2\/sessions\/[^/]+\/pending$/));
});

it.each([
  { name: 'active keys, matching binding', custody: 'active', answering: 'plain', proof: 'matching', returned: 'pass' },
  { name: 'active keys, different binding', custody: 'active', answering: 'plain', proof: 'different', returned: 'failed' },
  { name: 'active keys, missing binding', custody: 'active', answering: 'plain', proof: 'missing', returned: 'failed' },
  { name: 'active keys, encrypted shared Session with no binding', custody: 'active', answering: 'e2ee', proof: 'missing', returned: 'failed' },
  { name: 'historical keys, plain Account and Session with no binding', custody: 'historical', answering: 'plain', proof: 'missing', returned: 'pass' },
  { name: 'historical keys, plain Account and Session with a different binding', custody: 'historical', answering: 'plain', proof: 'different', returned: 'pass' },
] as const)('recovers a Session return ($name)', async ({ custody, answering, proof, returned }) => {
  const requestSessionId = 'c' + '9'.repeat(24);
  const localId = 'original';
  const destinationId = 'c' + '7'.repeat(24);
  const sourceSession = { sourceSessionId: destinationId, sourceTurnId: 'original-turn', via: 'action' } as const;
  const credentials = { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) },
    ...(custody === 'historical' ? { accountE2eeCustody: custody } : {}) };
  const accountMode = custody === 'historical' ? 'plain' : 'e2ee';
  const expectedSource = proof === 'different' ? { ...sourceSession, sourceSessionId: 'c' + '8'.repeat(24) } : sourceSession;
  const binding = proof === 'missing' ? undefined : bindPeerSessionReturn(resolveAccountProofKeys(credentials, custody), requestSessionId, localId, { kind: 'session', address: expectedSource });
  const key = await createResourceDataKey({ credentials, mode: answering, suite: 'legacy', purpose: 'session' });
  const host = answering === 'e2ee' ? buildCausalSessionInputAdmissionV1({ ...sourceSession,
    causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
  }) : buildTrustedHostSessionInputAdmissionV1('agent');
  const payload = buildProtectedSessionInputTextRecordV1({
    text: 'Original request',
    meta: binding ? { [PEER_SESSION_RETURN_BINDING_META_KEY]: binding } : {},
    admission: { ...host, request: { ...host.request, replyIntent: { mode: 'return' } } },
  });
  const content = key.mode === 'e2ee'
    ? sealSessionStoredContent({ mode: 'e2ee', ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' }, payload })
    : sealSessionStoredContent({ mode: 'plain', ctx: null, payload });
  const progress = { v: 1, mode: 'return', disposition: 'return_pending', sourceSession, outcome: { kind: 'pass' } } as const;
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/session-message-replies/pending')) return { status: 200, data: { v: 1, nextAfter: null, entries: [{
      requestSessionId, requestLocalId: localId, progress,
    }] } };
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: accountMode, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    } };
    if (url.endsWith(`/v2/sessions/${requestSessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
      id: requestSessionId, encryptionMode: answering, active: false, dataEncryptionKey: key.dataEncryptionKey,
      ...(answering === 'e2ee' ? { share: { accessLevel: 'edit', canApprovePermissions: false } } : {}),
    }) } };
    if (url.endsWith(`/messages/by-local-id/${localId}`)) return { status: 200, data: {
      message: { id: 'original-message', localId, seq: 1, content, createdAt: 1, updatedAt: 1 },
    } };
    if (url.endsWith(`/v2/sessions/${destinationId}`)) return { status: 200, data: { session: createSessionRecordFixture({
      id: destinationId, encryptionMode: accountMode, dataEncryptionKey: null, active: true,
      metadata: accountMode === 'e2ee'
        ? encodeBase64(encrypt(credentials.encryption.secret, 'legacy', { machineId: 'machine-source', path: '/repo' }))
        : JSON.stringify({ machineId: 'machine-source', path: '/repo' }),
    }) } };
    if (url.endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
    throw new Error(`Unexpected Home read ${url}`);
  });
  const admitted: unknown[] = [];
  const acknowledged: string[] = [];
  await recoverSessionMessageRepliesForMachine({ credentials, machineId: 'machine', serverId: 'home',
    signal: new AbortController().signal, isCurrent: async () => true,
    machineAdmissionTransport: async request => {
      admitted.push([request.sessionId, readReturned(request, accountMode === 'e2ee' ? credentials.encryption.secret : null).outcome]);
      return { status: 'accepted', localId: request.localId };
    },
    markReturned: async request => {
      acknowledged.push(request.returnedInputLocalId);
      return { v: 1, ok: true, progress: { ...progress, disposition: 'returned' } };
    },
  });
  // Without a confirmed binding the asking Session learns that the answer stays where it is.
  expect(admitted).toEqual([[destinationId, returned]]);
  expect(acknowledged).toHaveLength(1);
});

function readReturned(request: Readonly<{ content?: unknown; ciphertext?: string }>, secret: Uint8Array | null) {
  const { content, ciphertext } = request;
  const opened = openSessionStoredContent({ ...(secret
    ? { mode: 'e2ee' as const, ctx: { encryptionKey: secret, encryptionVariant: 'legacy' as const } } : { mode: 'plain' as const, ctx: null }),
    content: content ?? { t: 'encrypted', c: ciphertext } });
  const record = UserMessageSchema.parse(opened);
  const admitted = readSessionInputRequest(record.meta, 'stored');
  return { text: record.content.text, outcome: admitted?.v === 1 ? admitted.returnedAnswer?.outcome : undefined };
}

it.each([
  { name: 'a new recovery key', asked: 'earlier key', holds: 'current key', ended: true },
  { name: 'the first upgrade of an older sign-in', asked: 'older sign-in', holds: 'current key', ended: true },
  { name: 'turning encryption on', asked: 'no key', holds: 'current key', ended: true },
  { name: 'a new recovery key this computer does not have yet', asked: 'current key', holds: 'earlier key', ended: false },
] as const)('tells the asking Session that its answer was not returned after $name', async ({ asked, holds, ended }) => {
  const requestSessionId = 'c' + '9'.repeat(24), destinationId = 'c' + '7'.repeat(24), localId = 'original';
  const root = (fill: number) => ({ token: 'token', encryption: { type: 'rotatedContent' as const,
    contentRoot: new Uint8Array(32).fill(fill), recoveryLocator: new Uint8Array(32).fill(fill + 1) } });
  const signIns = { 'earlier key': root(3), 'current key': root(5),
    'older sign-in': { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } },
    'no key': { token: 'token', encryption: null } };
  const rotatedContentKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(
    await deriveAccountXWingDraft11PublicKey(signIns['current key'].encryption.contentRoot));
  const sourceSession = { sourceSessionId: destinationId, sourceTurnId: 'asking-turn', via: 'action' } as const;
  const binding = bindPeerSessionReturn(resolveAccountProofKeys(signIns[asked]), requestSessionId, localId, { kind: 'session', address: sourceSession });
  expect(Boolean(binding)).toBe(asked !== 'no key');
  const host = buildTrustedHostSessionInputAdmissionV1('agent');
  const content = sealSessionStoredContent({ mode: 'plain', ctx: null, payload: buildProtectedSessionInputTextRecordV1({
    text: 'Original request', meta: binding ? { [PEER_SESSION_RETURN_BINDING_META_KEY]: binding } : {},
    admission: { ...host, request: { ...host.request, replyIntent: { mode: 'return' } } },
  }) });
  let progress: SessionMessageReplyProgressV1 = { v: 1, mode: 'return', disposition: 'return_pending', acceptedTurnId: 'answering-turn',
    sourceSession, outcome: { kind: 'answer', result: { sessionId: requestSessionId, messageId: 'answer' } } };
  const reads: string[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    reads.push(url);
    if (url.endsWith('/session-message-replies/pending')) return { status: 200, data: { v: 1, nextAfter: null,
      entries: progress.disposition === 'return_pending' ? [{ requestSessionId, requestLocalId: localId, progress }] : [] } };
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'e2ee', version: 2,
      signingKeyFingerprint: null, contentKeyFingerprint: null, rotatedContentKeyFingerprint, accountScopedWriteV2At: 1, updatedAt: 1 } };
    for (const id of [requestSessionId, destinationId]) if (url.endsWith(`/v2/sessions/${id}`)) return { status: 200, data: {
      session: createSessionRecordFixture({ id, encryptionMode: 'plain', active: true, dataEncryptionKey: null,
        metadata: JSON.stringify({ machineId: 'machine', path: '/repo' }) }) } };
    if (url.endsWith(`/messages/by-local-id/${localId}`)) return { status: 200, data: {
      message: { id: 'original-message', localId, seq: 1, content, createdAt: 1, updatedAt: 1 } } };
    if (url.endsWith(`/v2/sessions/${destinationId}/pending`)) return { status: 200, data: { pending: [] } };
    if (url.endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
    throw new Error(`Unexpected Home read ${url}`);
  });
  const kept = new Map<string, ReturnType<typeof readReturned>>();
  let acknowledgements = 0;
  const recover = () => recoverSessionMessageRepliesForMachine({ credentials: signIns[holds], machineId: 'machine', serverId: 'home',
    signal: new AbortController().signal, isCurrent: async () => true,
    machineAdmissionTransport: async request => {
      expect(request.sessionId).toBe(destinationId);
      const status = kept.has(request.localId) ? 'alreadyAccepted' : 'accepted';
      if (status === 'accepted') kept.set(request.localId, readReturned(request, null));
      return { status, localId: request.localId };
    },
    markReturned: async request => {
      // The computer stops before Home records the first return.
      if (++acknowledgements === 1) return { v: 1, ok: false, error: 'unavailable' };
      progress = { ...progress, disposition: 'returned', returnedInputLocalId: request.returnedInputLocalId };
      return { v: 1, ok: true, progress };
    },
  });
  if (!ended) {
    await recover();
    expect({ kept: kept.size, acknowledgements, progress: progress.disposition }).toEqual({ kept: 0, acknowledgements: 0, progress: 'return_pending' });
    return;
  }
  await expect(recover()).rejects.toThrow('unavailable');
  await recover();
  await recover();
  expect([...kept]).toEqual([[deriveSessionMessageReplyReturnLocalIdV1({ sessionId: requestSessionId, localId, acceptedTurnId: 'answering-turn' }),
    { outcome: 'failed', text: expect.stringContaining('could not be returned') }]]);
  expect({ acknowledgements, disposition: progress.disposition }).toEqual({ acknowledgements: 2, disposition: 'returned' });
  // The answer itself isn't even read.
  expect(reads.filter(url => url.endsWith('/reply') || url.endsWith('/messages'))).toEqual([]);
});
