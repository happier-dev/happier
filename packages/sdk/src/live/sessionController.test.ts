import { afterEach, describe, expect, it, vi } from 'vitest';
import { Agent, createServer, type Server as HttpServer } from 'node:http';
import { Socket as NetSocket } from 'node:net';
import { Server, type Socket } from 'socket.io';
import { formatAccountApiTokenCredentialV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { deriveBoxPublicKeyFromSeed, deriveBoxSecretKeyFromSeed } from '@happier-dev/protocol/crypto/boxBundle';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { wrapApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION, CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
  parseAccountStoredContentCompatibilityHttpHeadersV1, parseAccountStoredContentCompatibilitySocketAuthV1,
  RPC_METHODS, sealEncryptedDataKeyEnvelopeV1, sealSessionDataKeyBundleV0, sealSessionMessageDataKeyBundle, wrapApiTokenEncryptionAccessV1,
  SessionSharedMetadataV1Schema, type SessionSharedMetadataV1 } from '@happier-dev/protocol';
import { ActionIdSchema, ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema, getActionSpec } from '@happier-dev/protocol/actions';
import { SessionMessageV1Schema } from '@happier-dev/protocol';
import { SessionUserActionAnswerRpcParamsV1Schema } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { projectSessionSummaryV1 } from '@happier-dev/protocol/sessions/control/contract';

import { connect } from '../index.js';
import type { HappierConnectOptions } from '../types.js';
import type { HappierSessionController } from './types.js';
import { rawRecordSchema, type AgentState } from '@happier-dev/session-core';
import { socketRpcCodec, type SocketRpcContent } from '@happier-dev/sync-client';
import { createSessionContentEncryption } from './openSessionDataKey.js';
import { resolveAgentStateRequestCoverageOptions } from '@happier-dev/agents/runtime/agent-state-request-coverage';

const TOKEN_ID = '123e4567-e89b-42d3-a456-426614174000';
const TOKEN = `hap_v1_${TOKEN_ID}_${encodeBase64(new Uint8Array(32).fill(8), 'base64url')}`;
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

function row(seq: number, text: string, updatedAt = seq) {
  const content = { t: 'plain' as const, v: rawRecordSchema.parse({ role: 'user', content: { type: 'text', text } }) };
  return { ...SessionMessageV1Schema.parse({ id: `row-${seq}`, seq, localId: null, sidechainId: null, messageRole: 'user',
    createdAt: seq, updatedAt, content }), content };
}

function streamRecord(text: string, tick: number) {
  return rawRecordSchema.parse({ role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'message', message: text } },
    meta: { happierStreamSegmentV1: { v: 1, segmentKind: 'assistant', segmentLocalId: 'segment', segmentState: 'streaming',
      startedAtMs: 1_000, updatedAtMs: 1_000 + tick } } });
}

// Rendered IDs belong to session-core; pending permissions also materialize
// canonical synthetic rows. Durable row provenance is the stable wire identity.
function durableRows(controller: HappierSessionController) {
  const transcript = controller.getSnapshot().transcript;
  return transcript.messageIdsOldestFirst.map((id) => transcript.messagesById[id]!)
    .filter((message) => message.realID?.startsWith('row-') === true);
}
function durableIds(controller: HappierSessionController) {
  return durableRows(controller).map((message) => message.realID);
}

async function fixture(encryptionMode: 'plain' | 'e2ee' = 'plain', contentCredential = false,
  initial?: Readonly<{ metadata?: unknown; agentState?: AgentState; mountPath?: string; messageTexts?: readonly string[]; stoppedMachineOnly?: boolean }>,
  pq: 'reissued' | 'predecessor' | null = null,
  protectedSuite: 'self' | 'other' = 'self') {
  const mountPath = initial?.mountPath ?? '';
  let rows = initial?.messageTexts?.map((message, index) => row(index + 1, message)) ?? [row(1, 'first')];
  let state: AgentState = initial?.agentState ?? { requests: { permission: { tool: 'Bash', arguments: { command: 'echo hi' }, createdAt: 1 } } };
  let stateVersion = 1;
  let revision = 0;
  let unrelatedChangePage = false;
  let cursorGone = false;
  let rejectRpc = false;
  let rpcResult: unknown = { ok: true };
  let offline = false;
  let requireScopedTransport = false;
  let requireScopedPolling = false;
  let scopedSocketPorts = new Set<number>();
  let active = initial?.stoppedMachineOnly !== true;
  let archivedAt: number | null = null;
  let questionTurnCancelled = false;
  let inactiveEmptyReads = 0;
  let storedFailure: 'corrupt' | 'mode_mismatch' | null = null;
  let openedFailure = false;
  let changeHint: Record<string, unknown> = {};
  let deactivateAtInitialCursor = false;
  let holdHistory = false;
  let olderPageSize = Infinity;
  let failNextFirstRowRead: (() => Promise<void>) | undefined;
  let requireCompatibility = false;
  let sharedMetadata: SessionSharedMetadataV1 | null = null;
  let sharedMetadataVersion = 1;
  const heldHistory: (() => void)[] = [];
  const rpc: unknown[] = [];
  const openedRpc: unknown[] = [];
  const actions: Readonly<{ actionId: string; input: Record<string, unknown> }>[] = [];
  const followReads: { cursor: number; leaseId: string | null; ids: string[]; nextCursor: string; at: number }[] = [];
  const sessions: Socket[] = [];
  const requests: string[] = [];
  const messageReads: { afterSeq: number | null; scope: string | null; rows: string[] }[] = [];
  const actionRevisions = new Map<string, number>();
  const waitingActions = new Set<() => void>();
  const accountSeed = new Uint8Array(32).fill(9);
  const dataKey = new Uint8Array(32).fill(17);
  const context = { serverIdentityId: 'srv_live', accountId: 'account-1', tokenId: TOKEN_ID,
    contentPublicKey: encodeBase64(deriveBoxPublicKeyFromSeed(accountSeed), 'base64') };
  const wrappingSecret = new Uint8Array(32).fill(7);
  const contentRoot = new Uint8Array(32).fill(44);
  const xWingRecipient = pq ? await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot)) : null;
  const accountXWingPublicKey = pq === 'reissued' && xWingRecipient ? encodeBase64(xWingRecipient.publicKey, 'base64url') : undefined;
  const wrapperInput = { wrappingSecret, contentPrivateKey: deriveBoxSecretKeyFromSeed(accountSeed),
    randomBytes: (length: number) => new Uint8Array(length).fill(3) };
  const encryptionAccess = accountXWingPublicKey
    ? await wrapApiTokenEncryptionAccessV2({ ...wrapperInput, context: { ...context, accountXWingPublicKey }, contentRoot })
    : wrapApiTokenEncryptionAccessV1({ ...wrapperInput, context });
  const credential = formatAccountApiTokenCredentialV1({ bearer: TOKEN, wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
    serverIdentityId: context.serverIdentityId, accountId: context.accountId, contentPublicKey: context.contentPublicKey,
    ...(accountXWingPublicKey ? { accountXWingPublicKey } : {}) });
  const randomBytes = (length: number) => new Uint8Array(length).fill(4);
  const sealViewerEnvelope = async () => {
    if (!xWingRecipient) return sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey,
      recipientPublicKey: deriveBoxPublicKeyFromSeed(accountSeed), randomBytes });
    if (protectedSuite === 'self') return sealEncryptedDataKeyEnvelopeV1({ dataKey,
      suite: 'self', contentRoot, purpose: 'session', randomBytes });
    return sealEncryptedDataKeyEnvelopeV1({ dataKey, suite: 'other', purpose: 'session',
      recipientPublicKey: xWingRecipient.publicKey, kem: await loadXWingDraft11(), randomBytes });
  };
  let dataEncryptionKey = encodeBase64(await sealViewerEnvelope(), 'base64');
  let reportedMode = encryptionMode;
  const storedState = async (value: unknown) => contentCredential
    ? encodeBase64(await sealSessionDataKeyBundleV0(value, dataKey), 'base64') : JSON.stringify(value);
  const wireRow = async (entry: ReturnType<typeof row>) => {
    if (storedFailure === 'corrupt') return { ...entry, content: { t: 'encrypted', c: encodeBase64(new Uint8Array(32), 'base64') } };
    if (storedFailure === 'mode_mismatch') return contentCredential ? entry : { ...entry, content: { t: 'encrypted', c: 'opaque-wrong-mode' } };
    return contentCredential ? { ...entry, content: { t: 'encrypted', c: encodeBase64(await sealSessionMessageDataKeyBundle(entry.content.v, dataKey), 'base64') } } : entry;
  };
  const server: HttpServer = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://test');
    if (!url.pathname.startsWith(`${mountPath}/`)) {
      response.statusCode = 404;
      response.end();
      return;
    }
    url.pathname = url.pathname.slice(mountPath.length);
    requests.push(url.pathname + url.search);
    response.setHeader('content-type', 'application/json');
    if (requireScopedTransport && request.headers['x-test-http-transport'] !== 'present') {
      response.statusCode = 403;
      response.end('{}');
      return;
    }
    if (offline) { response.statusCode = 503; response.end('{}'); return; }
    if (url.pathname === '/v2/sessions/session-1') {
      const compatibility = parseAccountStoredContentCompatibilityHttpHeadersV1(request.headers);
      if (requireCompatibility && (compatibility.status !== 'valid'
        || compatibility.declaration.protocolVersion < CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION)) {
        response.statusCode = 426; response.end(JSON.stringify({ error: 'client-update-required' })); return;
      }
      response.end(JSON.stringify({ session: { id: 'session-1', encryptionMode: reportedMode, active, archivedAt,
        ...(initial?.stoppedMachineOnly ? { currentStorageState: 'machine_only' } : {}),
        latestTurnId: 'other-turn', latestTurnStatus: 'in_progress',
        seq: rows.at(-1)?.seq ?? 0, createdAt: 1, updatedAt: 1, activeAt: 1,
        dataEncryptionKey: encryptionMode === 'e2ee' ? dataEncryptionKey : null,
        metadata: sharedMetadata ? encodeBase64(await sealSessionDataKeyBundleV0(sharedMetadata, dataKey), 'base64')
          : await storedState(initial?.metadata ?? { path: '/work', host: 'test' }), metadataVersion: sharedMetadataVersion,
        ...(sharedMetadata ? { metadataLayoutVersion: 1, share: { accessLevel: 'edit', canApprovePermissions: true } } : {}),
        agentState: sharedMetadata ? null : await storedState(state), agentStateVersion: stateVersion,
        effectiveAccess: { v: 1, level: sharedMetadata ? 'edit' : 'owner',
          sources: sharedMetadata ? [{ kind: 'direct', shareId: 'share-1' }] : [{ kind: 'owner' }], capabilities: {
          readTranscript: true, submitAgentInput: true, editSessionRecords: true, approveRuntimePermissions: true,
          manageAccess: !sharedMetadata, managePermissionDelegation: !sharedMetadata, managePublicLink: !sharedMetadata, archiveSession: !sharedMetadata,
          renameSession: !sharedMetadata, assignResponsibility: !sharedMetadata, stopSession: !sharedMetadata, deleteSession: !sharedMetadata,
        } } } }));
    } else if (url.pathname === '/v1/sessions/session-1/turns') {
      response.end(JSON.stringify({ v: 1, sessionId: 'session-1', updatedAt: 3, turns: [
        { turnId: 'archived-turn', status: questionTurnCancelled ? 'cancelled' : 'waiting', startedAt: 1, updatedAt: 3 },
        { turnId: 'other-turn', status: 'in_progress', startedAt: 2, updatedAt: 3 },
      ] }));
    } else if (url.pathname.endsWith('/encryption-access')) {
      response.end(JSON.stringify({ v: 1, accountId: context.accountId, tokenId: context.tokenId, encryptionAccess }));
    } else if (url.pathname === '/v2/cursor') {
      if (deactivateAtInitialCursor) { deactivateAtInitialCursor = false; active = false; revision++; }
      response.end(JSON.stringify({ cursor: revision, changesFloor: 0 }));
    } else if (url.pathname === '/v2/changes') {
      if (cursorGone) { cursorGone = false; response.statusCode = 410; response.end(JSON.stringify({ error: 'cursor-gone', currentCursor: revision })); return; }
      const after = Number(url.searchParams.get('after') ?? 0);
      // The server pages raw Account changes before applying the Session
      // selector: an entirely filtered page still advances its raw cursor.
      if (unrelatedChangePage && after < 200) {
        response.end(JSON.stringify({ changes: [], nextCursor: 200 })); return;
      }
      response.end(JSON.stringify({ changes: revision > after ? [{ cursor: revision, changedAt: 100, kind: 'session', entityId: 'session-1',
        hint: changeHint }] : [], nextCursor: Math.max(after, revision) }));
    } else if (url.pathname === '/v1/sessions/session-1/messages') {
      const after = Number(url.searchParams.get('afterSeq') ?? 0);
      if (url.searchParams.get('afterSeq') === '0' && failNextFirstRowRead) {
        const hold = failNextFirstRowRead;
        failNextFirstRowRead = undefined;
        await hold();
        response.statusCode = 503;
        response.end('{}');
        return;
      }
      const before = Number(url.searchParams.get('beforeSeq') ?? Infinity);
      const forward = url.searchParams.has('afterSeq');
      const limit = Math.min(Number(url.searchParams.get('limit') ?? 150), forward ? Infinity : olderPageSize);
      const matching = rows.filter((entry) => entry.seq > after && entry.seq < before);
      if (!forward) matching.reverse();
      const selected = await Promise.all(matching.slice(0, limit).map(wireRow));
      const hasMore = matching.length > limit;
      const nextSeq = hasMore ? selected.at(-1)?.seq ?? null : null;
      const send = () => {
        messageReads.push({ afterSeq: forward ? after : null, scope: url.searchParams.get('scope'),
          rows: selected.map((entry) => entry.id) });
        response.end(JSON.stringify({ messages: selected, hasMore,
          nextBeforeSeq: forward ? null : nextSeq, nextAfterSeq: forward ? nextSeq : null }));
      };
      if (holdHistory) heldHistory.push(send); else send();
    } else if (url.pathname.startsWith('/v1/actions/')) {
      let text = '';
      for await (const bytes of request) text += String(bytes);
      // This is the network producer boundary, not a replacement for SDK parsing.
      const envelope = ExternalActionRequestEnvelopeV1Schema.parse(JSON.parse(text));
      const actionId = ActionIdSchema.parse(decodeURIComponent(url.pathname.slice('/v1/actions/'.length)));
      const input: unknown = getActionSpec(actionId).inputSchema.parse(envelope.input);
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected an Action object input');
      const body = { ...envelope, input: input as Record<string, unknown> };
      actions.push({ actionId, input: body.input });
      let result: unknown = { ok: true };
      if (actionId === 'transcript.follow') {
        const after = Number(body.input.cursor ?? 0);
        const leaseId = String(body.input.leaseId);
        if (body.input.waitForChanges === true && !rows.some((entry) => entry.seq > after)
          && stateVersion <= Number(body.input.agentStateVersion ?? stateVersion)
          && (!sharedMetadata || sharedMetadataVersion <= Number(body.input.sharedMetadataVersion ?? sharedMetadataVersion))
          && revision <= (actionRevisions.get(leaseId) ?? revision)) {
          await new Promise<void>((resolve) => {
            const wake = () => { waitingActions.delete(wake); response.off('close', wake); resolve(); };
            waitingActions.add(wake);
            response.once('close', wake);
          });
          if (response.destroyed) return;
        }
        const previousRevision = actionRevisions.get(leaseId) ?? revision;
        actionRevisions.set(leaseId, revision);
        const matching = rows.filter((entry) => entry.seq > after);
        const pageSize = body.input.waitForChanges === true ? Infinity : olderPageSize;
        const items = matching.slice(0, pageSize).map((entry) => openedFailure && entry.seq === 1
          ? { ...entry, content: { t: 'plain', v: null }, openFailure: 'corrupt_or_unopenable' } : entry);
        followReads.push({ cursor: after, leaseId: typeof body.input.leaseId === 'string' ? body.input.leaseId : null,
          ids: items.map((entry) => entry.id), nextCursor: String(items.at(-1)?.seq ?? after), at: Date.now() });
        if (!active && items.length === 0) inactiveEmptyReads++;
        result = { ok: true, leaseId: body.input.leaseId, projection: 'openedMessagesV1', items,
          nextCursor: String(items.at(-1)?.seq ?? after), truncated: matching.length > pageSize,
          agentState: stateVersion > Number(body.input.agentStateVersion ?? -1) ? { version: stateVersion, value: sharedMetadata ? null : state } : null,
          sharedMetadata: sharedMetadata && sharedMetadataVersion > Number(body.input.sharedMetadataVersion ?? -1)
            ? { version: sharedMetadataVersion, value: sharedMetadata } : null,
          changes: revision > previousRevision ? changeHint.updatedMessageId
            ? [{ kind: 'revision', messageId: changeHint.updatedMessageId, seq: changeHint.updatedMessageSeq }]
            : [{ kind: 'session' }] : [] };
      } else if (actionId === 'transcript.unfollow') {
        result = { ok: true, released: true };
      } else if (actionId === 'session.turn.cancel') {
        result = { requested: true };
      } else if (actionId === 'session.status.get') {
        result = { session: projectSessionSummaryV1({ row: { id: 'session-1', active, createdAt: 1, updatedAt: 1, activeAt: 1 },
          metadata: null, encryption: null }) };
      }
      response.end(JSON.stringify(ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId,
        ...(body.requestId ? { requestId: body.requestId } : {}), execution: { ok: true, result } })));
    } else { response.statusCode = 404; response.end('{}'); }
  });
  const io = new Server(server, {
    path: `${mountPath}/v1/updates/`,
    allowRequest(request, accept) {
      const admitted = requireScopedPolling
        ? request.headers['x-test-socket-transport'] === 'present'
        : scopedSocketPorts.has(request.socket.remotePort ?? -1);
      accept(null, !requireScopedTransport || admitted);
    },
  });
  io.use((socket, next) => {
    const compatibility = parseAccountStoredContentCompatibilitySocketAuthV1(socket.handshake.auth);
    if (requireCompatibility && (compatibility.status !== 'valid'
      || compatibility.declaration.protocolVersion < CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION)) {
      next(new Error('client-update-required')); return;
    }
    next();
  });
  io.on('connection', (socket) => {
    sessions.push(socket);
    socket.on('rpc-call', async (value: { method: string; params: unknown }, ack: (value: unknown) => void) => {
      rpc.push(value);
      const content: SocketRpcContent = contentCredential
        ? { mode: 'e2ee', cipher: createSessionContentEncryption(dataKey) } : { mode: 'plain' };
      const request = await socketRpcCodec.decodeRequestParams(content, value.params, value.method);
      openedRpc.push(request.params);
      // The computer validates the answer and returns a refusal as the call's result; an applied answer has no value.
      const answered = value.method.endsWith(`:${RPC_METHODS.SESSION_USER_ACTION_ANSWER}`)
        && !SessionUserActionAnswerRpcParamsV1Schema.safeParse(request.params).success
        ? { ok: false, errorCode: 'permission_response_invalid', requestId: '' } : rpcResult;
      ack(rejectRpc ? { ok: false, error: 'permission_denied', errorCode: 'PERMISSION_DENIED' }
        : { ok: true, result: await socketRpcCodec.encodeResponse(content, answered, request.callId) });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('TCP endpoint missing');
  const endpoint = `http://127.0.0.1:${address.port}${mountPath}`;
  const token = contentCredential ? credential : TOKEN;
  const client = connect({ endpoint, token });
  cleanup.push(async () => { await client.close(); await new Promise<void>((resolve) => io.close(() => resolve())); });
  const update = (body: unknown) => {
    for (const wake of waitingActions) wake();
    io.emit('update', { id: 'update', seq: 1, createdAt: 1, body });
  };
  return { client, sessions, rpc, openedRpc, actions, requests, messageReads, followReads, update,
    connectWithTransport(transport: HappierConnectOptions['transport'], socketPorts: Set<number>, explicitPolling: boolean) {
      requireScopedTransport = true;
      requireScopedPolling = explicitPolling;
      scopedSocketPorts = socketPorts;
      const scoped = connect({ endpoint, token, transport });
      cleanup.push(() => scoped.close());
      return scoped;
    },
    setArchivedAt(value: number | null) {
      archivedAt = value;
      if (value !== null) questionTurnCancelled = true;
      revision++; changeHint = {};
      update({ t: 'update-session', id: 'session-1', archivedAt });
    },
    setPermissionTurn(turnId: string) {
      state = { ...state, requests: { ...state.requests, permission: { ...state.requests!.permission!, turnId } } };
      stateVersion++;
    },
    setSharedMetadata(value: SessionSharedMetadataV1) {
      sharedMetadata = SessionSharedMetadataV1Schema.parse(value); sharedMetadataVersion++; revision++; changeHint = {};
      update({ t: 'update-session', id: 'session-1', metadata: { value: 'opaque-ciphertext', version: sharedMetadataVersion } });
    },
    requireCurrentCompatibility() { requireCompatibility = true; },
    async persistStream(text: string, tick: number) {
      const entry = { ...row(1, '', 1_000 + tick), localId: 'segment', messageRole: 'agent' as const, createdAt: 1_000,
        content: { t: 'plain' as const, v: streamRecord(text, tick) } };
      rows[0] = entry; revision++;
      update({ t: 'message-updated', delivery: 'full' as const, sid: 'session-1', message: await wireRow(entry) });
    },
    async stream(text: string, tick: number, baseLength?: number) {
      const payload = streamRecord(text, tick);
      io.emit('ephemeral', { type: baseLength === undefined ? 'transcript-stream-segment' : 'transcript-stream-segment-delta', sessionId: 'session-1',
        message: { localId: 'segment', createdAt: 1_000, updatedAt: 1_000 + tick, tick,
          ...(baseLength === undefined ? {} : { baseLength }),
          content: contentCredential ? { t: 'encrypted', c: encodeBase64(await sealSessionMessageDataKeyBundle(payload, dataKey), 'base64') }
            : { t: 'plain', v: payload } } });
    },
    setOffline(value: boolean) { offline = value; if (value) for (const wake of waitingActions) wake(); },
    setActive(value: boolean) { active = value; revision++; changeHint = {}; update({ t: 'update-session', id: 'session-1', active }); },
    setOpenedFailure() { openedFailure = true; },
    deactivateAtCursorRead() { deactivateAtInitialCursor = true; },
    inactiveEmptyReads: () => inactiveEmptyReads,
    setStoredFailure(value: 'corrupt' | 'mode_mismatch') { storedFailure = value; },
    setSparseHistory() { rows = [row(8, 'sparse canonical history')]; },
    pageOlderOneAtATime() { olderPageSize = 1; },
    reviseHistoryRow(seq: number, text: string) {
      const updated = row(seq, text, 100 + seq);
      rows[seq - 1] = updated;
      revision++;
      changeHint = { updatedMessageId: updated.id, updatedMessageSeq: seq, updatedMessageUpdatedAt: updated.updatedAt };
      update({ t: 'message-updated', delivery: 'full' as const, sid: 'session-1', message: updated });
    },
    reportPlain() { reportedMode = 'plain'; },
    corruptDataKey() { dataEncryptionKey = encodeBase64(new Uint8Array(81), 'base64'); },
    holdFirstRowReadFailure() {
      let requested = false;
      let release!: () => void;
      const promise = new Promise<void>((resolve) => { release = resolve; });
      failNextFirstRowRead = () => { requested = true; return promise; };
      return { requested: () => requested, release };
    },
    holdHistory() { holdHistory = true; },
    releaseHistory() { holdHistory = false; for (const send of heldHistory.splice(0)) send(); },
    append(text: string) { const entry = row(rows.length + 1, text); rows.push(entry); revision++; void wireRow(entry).then((message) => update({ t: 'new-message', delivery: 'full' as const, sid: 'session-1', message })); },
    revise(text: string) { rows[0] = row(1, text, 100); revision++; changeHint = { updatedMessageId: 'row-1', updatedMessageSeq: 1 }; update({ t: 'message-updated', delivery: 'full' as const, sid: 'session-1', message: rows[0] }); },
    reviseLive(text: string, updatedAt: number) { rows[0] = row(1, text, updatedAt); revision++; changeHint = { updatedMessageId: 'row-1', updatedMessageSeq: 1, updatedMessageUpdatedAt: updatedAt }; update({ t: 'message-updated', delivery: 'full' as const, sid: 'session-1', message: rows[0] }); },
    reviseAfterUnrelatedAccountPage(text: string) { rows[0] = row(1, text, 100); unrelatedChangePage = true; revision = 201; changeHint = { updatedMessageId: 'row-1', updatedMessageSeq: 1 }; },
    reviseThenAppend(text: string, appended: string) {
      // The Home keeps one change per Session: the append's Message replaces the revised one, whose cursor stays.
      rows[0] = row(1, text, 100); const transcriptRevisedAtCursor = ++revision;
      const entry = row(rows.length + 1, appended); rows.push(entry); revision++;
      changeHint = { lastMessageId: entry.id, lastMessageSeq: entry.seq, transcriptRevisedAtCursor };
    },
    hideFirstAndReviseNeighbor(text: string) {
      rows.shift();
      rows[0] = row(rows[0]!.seq, text, 200);
    },
    removeFirst() { rows = rows.slice(1); cursorGone = true; },
    rejectPermission() { rejectRpc = true; },
    answerRpcWith(result: unknown) { rpcResult = result; },
    clearPending() {
      const request = state.requests?.permission;
      // The real permission store removes the outstanding request and writes
      // its terminal completion in the same authoritative Agent-state update.
      state = { requests: {}, completedRequests: request ? { permission: { ...request,
        status: 'approved', decision: 'approved', completedAt: 2 } } : {} };
      stateVersion++; revision++; changeHint = {}; void storedState(state).then((value) => update({ t: 'update-session', id: 'session-1',
      agentState: { value, version: stateVersion } })); },
  };
}

describe('SDK live Session over real HTTP and Socket.IO', () => {
  it.each(['auto', 'action'] as const)('reports unavailable history for a stopped Direct Session over %s', async transport => {
    const server = await fixture('plain', false, { stoppedMachineOnly: true, messageTexts: [] });
    await expect(server.client.sessions.get('session-1').live({ transport }))
      .rejects.toMatchObject({ code: 'session_transcript_stored_content_unavailable' });
  });

  it.each([false, true])('uses the supplied HTTP and socket transport through a reconnect (explicit polling: %s)', async (explicitPolling) => {
    const mountPath = '/home';
    const server = await fixture('plain', false, { mountPath });
    const socketPorts = new Set<number>();
    const agent = new Agent();
    const createConnection = agent.createConnection.bind(agent);
    agent.createConnection = (...args) => {
      const socket = createConnection(...args);
      if (socket instanceof NetSocket) socket.once('connect', () => {
        if (socket.localPort !== undefined) socketPorts.add(socket.localPort);
      });
      return socket;
    };
    const dispose = vi.fn(() => agent.destroy());
    const client = server.connectWithTransport({
      fetch: (url: URL, init: RequestInit) => {
        const headers = new Headers(init.headers);
        headers.set('x-test-http-transport', 'present');
        return fetch(url, { ...init, headers });
      },
      socketOptions: (endpoint) => {
        expect(endpoint.pathname).toBe(`${mountPath}/`);
        return explicitPolling ? {
          agent,
          pollingFetch: (url, init) => {
            const headers = new Headers(init.headers);
            headers.set('x-test-socket-transport', 'present');
            return fetch(url, { ...init, headers });
          },
        } : { agent };
      },
      dispose,
    }, socketPorts, explicitPolling);
    const live = client.sessions.get('session-1').live();
    await expect(live).resolves.toBeDefined();
    const controller = await live;
    await expect.poll(() => controller.getSnapshot().connection).toBe('online');
    await expect.poll(() => durableIds(controller)).toEqual(['row-1']);

    const first = server.sessions[0];
    first.conn.close();
    await expect.poll(() => server.sessions.some(socket => socket.id !== first.id && socket.connected)).toBe(true);
    server.append('after reconnect');
    await expect.poll(() => durableIds(controller)).toEqual(['row-1', 'row-2']);
    await client.close();
    await client.close();
    expect(controller.getSnapshot().connection).toBe('closed');
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('recovers a disconnected revision after its first repair read fails', async () => {
    const server = await fixture();
    const controller = await server.client.sessions.get('session-1').live();
    await expect.poll(() => controller.getSnapshot().connection).toBe('online');
    await expect.poll(() => durableIds(controller)).toEqual(['row-1']);
    let [firstRow] = durableRows(controller);
    let revisionPublications = 0;
    const unsubscribe = controller.subscribe(() => {
      const [current] = durableRows(controller);
      if (current === firstRow) return;
      firstRow = current;
      if (current && 'text' in current && current.text === 'revised while disconnected') revisionPublications++;
    });

    const failure = server.holdFirstRowReadFailure();
    const requestStart = server.requests.length;
    server.sessions[0]!.conn.close();
    server.reviseLive('revised while disconnected', 100);
    server.append('appended while disconnected');
    let appendedRow: typeof firstRow | undefined;
    try {
      await expect.poll(failure.requested, { timeout: 10_000 }).toBe(true);
      expect(server.requests.slice(requestStart).some((path) => path.startsWith('/v2/changes'))).toBe(true);
      await expect.poll(() => durableIds(controller)).toEqual(['row-1', 'row-2']);
      const [original, appended] = durableRows(controller);
      expect(original).toMatchObject({ text: 'first' });
      expect(appended).toMatchObject({ text: 'appended while disconnected' });
      appendedRow = appended;
    } finally { failure.release(); }

    try {
      await expect.poll(() => server.sessions.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(3);
      await expect.poll(() => durableRows(controller)[0], { timeout: 10_000 }).toMatchObject({ text: 'revised while disconnected' });
      expect(durableIds(controller)).toEqual(['row-1', 'row-2']);
      expect(durableRows(controller)[1]).toBe(appendedRow);
      expect(revisionPublications).toBe(1);
      expect(controller.getSnapshot().connection).toBe('online');
    } finally { unsubscribe(); }
  }, 30_000);

  it('does not re-read question Turns for unrelated lifecycle pushes or supplied cancellation truth', async () => {
    const server = await fixture('plain', false, { metadata: { path: '/work', host: 'test' },
      agentState: { requests: { question: { tool: 'AskUserQuestion', kind: 'user_action',
        arguments: {}, createdAt: 1, turnId: 'archived-turn' } } } });
    const controller = await server.client.sessions.get('session-1').live();
    await expect.poll(() => controller.getSnapshot().connection).toBe('online');
    await expect.poll(() => controller.getSnapshot().pendingRequests.map(request => request.id)).toEqual(['question']);
    const turnReads = () => server.requests.filter(path => path === '/v1/sessions/session-1/turns').length;
    const initialReads = turnReads();
    server.setActive(false);
    await expect.poll(() => controller.getSnapshot().actions.send).toBe(false);
    // Observe the real HTTP boundary after the socket consumer has handled the push.
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(turnReads()).toBe(initialReads);
    server.update({ t: 'update-session', id: 'session-1', latestTurnId: 'other-turn', latestTurnStatus: 'completed' });
    server.setActive(true);
    await expect.poll(() => controller.getSnapshot().actions.send).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(turnReads()).toBe(initialReads);
    server.update({ t: 'update-session', id: 'session-1', latestTurnId: 'archived-turn', latestTurnStatus: 'cancelled' });
    await expect.poll(() => controller.getSnapshot().pendingRequests).toEqual([]);
    expect(turnReads()).toBe(initialReads);
  });

  it.each([
    ['plain', 'socket'], ['e2ee', 'socket'], ['plain', 'action'], ['e2ee', 'action'],
  ] as const)('keeps archived Turn questions closed after Unarchive (%s/%s)', async (mode, transport) => {
    const question = { tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, createdAt: 1 };
    const server = await fixture(mode, mode === 'e2ee' && transport === 'socket', {
      metadata: { path: '/work', host: 'test' },
      agentState: { requests: { question: { ...question, turnId: 'archived-turn' }, lasting: question } },
    });
    server.setActive(false);
    const controller = await server.client.sessions.get('session-1').live({ transport });
    await expect.poll(() => controller.getSnapshot().pendingRequests.map(request => request.id).sort())
      .toEqual(['lasting', 'question']);
    server.setArchivedAt(123);
    await expect.poll(() => controller.getSnapshot().pendingRequests).toEqual([]);
    server.setArchivedAt(null);
    await expect.poll(() => controller.getSnapshot().pendingRequests.map(request => request.id)).toEqual(['lasting']);
  });

  it.each(['claude', 'codex'])('uses the selected %s declaration when reconciling equivalent pending requests', async (agentId) => {
    const coverage = resolveAgentStateRequestCoverageOptions({ agentId: 'claude' });
    const request = { tool: 'Shell', arguments: { command: 'pwd' }, createdAt: 10_500,
      source: coverage?.equivalentSources?.[0] };
    const server = await fixture('plain', false, {
      metadata: { path: '/work', host: 'test', flavor: agentId },
      agentState: { requests: { pending: request }, completedRequests: { pending: {
        ...request, createdAt: 1_000, completedAt: 10_000, status: 'canceled',
        reason: coverage?.equivalentCompletedReasons?.[0],
      } } },
    });
    const controller = await server.client.sessions.get('session-1').live();
    await expect.poll(() => controller.getSnapshot().history.loading).toBe(false);
    expect(controller.getSnapshot().pendingRequests.map(request => request.id)).toEqual(agentId === 'claude' ? [] : ['pending']);
  });

  it.each(['plain', 'e2ee'] as const)('rejoins a gapped live chain from a durable revision and consumes buffered deltas (%s)', async (mode) => {
    const server = await fixture(mode, mode === 'e2ee');
    await server.persistStream('Hello', 1);
    const controller = await server.client.sessions.get('session-1').live();
    const hasText = (text: string) => Object.values(controller.getSnapshot().transcript.messagesById)
      .some((message) => 'text' in message && message.text === text);
    await expect.poll(() => durableIds(controller)).toEqual(['row-1']);
    await server.stream('Hello', 1);
    await expect.poll(() => hasText('Hello')).toBe(true);
    // Tick 2 (" world") was dropped; later ticks wait for its durable prefix.
    await server.stream('!', 3, 11);
    await server.stream(' Again', 4, 12);
    await server.persistStream('Hello world', 2);
    await expect.poll(() => Object.values(controller.getSnapshot().transcript.messagesById)
      .some((message) => 'text' in message && message.text.startsWith('Hello world'))).toBe(true);
    const messageReads = server.requests.filter((path) => path.includes('/messages')).length;
    await server.stream(' live', 5, 18);
    await expect.poll(() => hasText('Hello world! Again live')).toBe(true);
    expect(server.requests.filter((path) => path.includes('/messages'))).toHaveLength(messageReads);
  });

  it.each(['plain', 'e2ee'] as const)('joins live deltas from durable history without an opening snapshot (%s)', async (mode) => {
    const server = await fixture(mode, mode === 'e2ee');
    await server.persistStream('Hello', 1);
    const controller = await server.client.sessions.get('session-1').live();
    const hasText = (text: string) => Object.values(controller.getSnapshot().transcript.messagesById)
      .some((message) => 'text' in message && message.text === text);
    await expect.poll(() => hasText('Hello')).toBe(true);
    await server.stream(' world', 2, 5);
    await expect.poll(() => hasText('Hello world')).toBe(true);
  });

  it.each(['plain', 'e2ee'] as const)('binds an omitted permission turn from the projected request without replacing explicit custody (%s)', async (mode) => {
    const server = await fixture(mode);
    server.setPermissionTurn('request-turn');
    const controller = await server.client.sessions.get('session-1').live();
    await expect.poll(() => controller.getSnapshot().pendingRequests.find((request) => request.id === 'permission')?.turnId)
      .toBe('request-turn');
    const responseAtBoundary = () => mode === 'plain' ? server.openedRpc.at(-1)
      : server.actions.filter((action) => action.actionId === 'session.permission.respond').at(-1)?.input;

    await controller.respondToPermission({ id: 'permission', approved: true });
    expect(responseAtBoundary()).toMatchObject({ turnId: 'request-turn' });
    await controller.respondToPermission({ id: 'permission', approved: false, turnId: 'explicit-older-turn' });
    expect(responseAtBoundary()).toMatchObject({ turnId: 'explicit-older-turn' });
    await controller.respondToPermission({ id: 'unknown-request', approved: false });
    expect(responseAtBoundary()).not.toHaveProperty('turnId');
    await controller.close();
  });

  it('recovers from a failed pushed Action read even when the viewer socket stays connected', async () => {
    const server = await fixture('e2ee');
    const controller = await server.client.sessions.get('session-1').live();
    await expect.poll(() => durableIds(controller)).toEqual(['row-1']);
    server.setOffline(true);
    server.append('wake the failed read');
    await expect.poll(() => controller.getSnapshot().connection).not.toBe('online');
    server.setOffline(false);
    await expect.poll(() => controller.getSnapshot().connection).toBe('online');
    await expect.poll(() => durableIds(controller)).toEqual(['row-1', 'row-2']);
  });
  it('makes no idle bearer-only E2EE requests and fetches once for a pushed change', async () => {
    const server = await fixture('e2ee');
    const controller = await server.client.sessions.get('session-1').live();
    await expect.poll(() => durableIds(controller)).toEqual(['row-1']);
    await expect.poll(() => controller.getSnapshot().connection).toBe('online');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const requestCount = server.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(server.requests, JSON.stringify(server.requests)).toHaveLength(requestCount);
    const followCount = server.followReads.length;
    server.append('pushed row');
    await expect.poll(() => durableIds(controller)).toEqual(['row-1', 'row-2']);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(server.followReads).toHaveLength(followCount + 1);
    expect(server.sessions).toHaveLength(0);
  });
  it('keeps following pushed changes past a failed-content witness and renders later rows', async () => {
    const server = await fixture('e2ee'); server.setOpenedFailure(); server.append('valid after failure');
    const controller = await server.client.sessions.get('session-1').live();
    await expect.poll(() => durableIds(controller)).toEqual(['row-1', 'row-2']);
    expect(durableRows(controller)[0]!.meta).toMatchObject({ happierUnsupportedContentV1: 'unparsed-agent-message' });
    server.append('still following');
    await expect.poll(() => durableIds(controller)).toEqual(['row-1', 'row-2', 'row-3']);
    expect(controller.getSnapshot().connection).toBe('online');
  });

  it('makes no changes-feed requests while idle, then refreshes state and rows on a pushed Session change', async () => {
    const server = await fixture('e2ee');
    const controller = await server.client.sessions.get('session-1').live();
    await expect.poll(() => durableIds(controller)).toEqual(['row-1']);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const start = server.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(server.requests.slice(start)).toEqual([]);
    server.clearPending(); server.append('changed after idle');
    await expect.poll(() => durableIds(controller)).toEqual(['row-1', 'row-2']);
    await expect.poll(() => controller.getSnapshot().pendingRequests).toEqual([]);
  });

  it('wakes public followTranscript on pushes without idle reads', async () => {
    const server = await fixture('e2ee');
    const iterable = server.client.sessions.get('session-1').followTranscript({ cursor: '0' });
    const iterator = iterable[Symbol.asyncIterator]();
    expect((await iterator.next()).value?.id).toBe('row-1');
    const next = iterator.next();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const count = server.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(server.requests).toHaveLength(count);
    const follows = server.followReads.length;
    server.append('public push');
    expect((await next).value?.id).toBe('row-2');
    expect(server.followReads).toHaveLength(follows + 1);
    expect(server.sessions).toHaveLength(0);
    await iterator.return?.();
  });

  it('drains a public follower when the Session was already inactive before subscription', async () => {
    const server = await fixture('e2ee');
    server.setActive(false);
    const iterator = server.client.sessions.get('session-1').followTranscript({ cursor: '0' })[Symbol.asyncIterator]();
    expect((await iterator.next()).value?.id).toBe('row-1');
    const done = iterator.next();
    await expect.poll(() => server.inactiveEmptyReads()).toBeGreaterThanOrEqual(2);
    await expect(done).resolves.toMatchObject({ done: true });
    expect(server.sessions).toHaveLength(0);
  });

  it('takes the initial change cursor before the snapshot so bootstrap cannot miss inactivity', async () => {
    const server = await fixture('e2ee'); server.deactivateAtCursorRead();
    const controller = await server.client.sessions.get('session-1').live();
    await expect.poll(() => controller.getSnapshot().history.loading).toBe(false);
    expect(controller.getSnapshot().actions.send).toBe(false);
  });

  it('serializes encrypted stream opening so a delta cannot overtake its snapshot', async () => {
    const server = await fixture('e2ee', true);
    const controller = await server.client.sessions.get('session-1').live();
    await expect.poll(() => durableIds(controller)).toEqual(['row-1']);
    const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
    let release: (() => void) | undefined;
    let first = true;
    const delayed = vi.spyOn(crypto.subtle, 'decrypt').mockImplementation(async (...args) => {
      if (first) { first = false; await new Promise<void>((resolve) => { release = resolve; }); }
      return decrypt(...args);
    });
    try {
      await server.stream('Hello', 1);
      await expect.poll(() => release !== undefined).toBe(true);
      await server.stream(' world', 2, 5);
      // A terminal Session state update follows both frames on the same socket.
      // Once observed, both segment events have reached the controller.
      server.setActive(false);
      await expect.poll(() => controller.getSnapshot().actions.send).toBe(false);
      release?.();
      await expect.poll(() => Object.values(controller.getSnapshot().transcript.messagesById)
        .some((message) => 'text' in message && message.text === 'Hello world')).toBe(true);
    } finally { release?.(); delayed.mockRestore(); }
  });
  it('reconciles Action confirmations from recipient-safe shared metadata only', async () => {
    const server = await fixture('e2ee');
    const request = {
      tool: 'Happier Action confirmation' as const, kind: 'user_action' as const,
      arguments: { actionId: 'session.activity.get' as const, preview: { sessionId: 'session-1' }, sessionId: 'session-1', turnId: 'turn-1' },
      createdAt: 1, turnId: 'turn-1', source: 'happier_action' as const,
      responseTarget: { kind: 'happier_action_confirmation_v1' as const, requestId: 'action:1', actionId: 'session.activity.get' as const,
        inputDigestV1: `sha256:${'0'.repeat(64)}`, runtimeAccountId: 'account-runtime', sessionId: 'session-1', turnId: 'turn-1' },
    };
    server.setSharedMetadata({ v: 1, actionConfirmationsV1: { v: 1, requests: { 'action:1': request }, completedRequests: {} } });
    const controller = await server.client.sessions.get('session-1').live();
    expect(controller.transport).toBe('action');
    await expect.poll(() => controller.getSnapshot().pendingRequests).toEqual([expect.objectContaining({
      id: 'action:1', kind: 'user_action', source: 'happier_action', responseTarget: request.responseTarget,
    })]);
    expect(controller.getSnapshot().agentState).toBeNull();
    expect(controller.getSnapshot().metadata).toMatchObject({ v: 1, actionConfirmationsV1: { requests: { 'action:1': request } } });
    await controller.respondToPermission({ id: 'action:1', turnId: 'turn-1', approved: true });
    expect(controller.getSnapshot().pendingRequests.map((pending) => pending.id)).toEqual(['action:1']);
    server.setSharedMetadata({ v: 1, actionConfirmationsV1: { v: 1, requests: {}, completedRequests: {
      'action:1': { ...request, completedAt: 2, status: 'approved', decision: 'approved' },
    } } });
    await expect.poll(() => controller.getSnapshot().pendingRequests).toEqual([]);
    expect(controller.getSnapshot().metadata).toMatchObject({ actionConfirmationsV1: { completedRequests: {
      'action:1': { status: 'approved' },
    } } });
    expect(server.sessions).toHaveLength(0);
  });

  it('declares current stored-content compatibility on snapshot HTTP and viewer socket boundaries', async () => {
    const server = await fixture();
    server.requireCurrentCompatibility();
    const controller = await server.client.sessions.get('session-1').live();
    await expect.poll(() => durableIds(controller)).toEqual(['row-1']);
    expect(parseAccountStoredContentCompatibilitySocketAuthV1(server.sessions[0]?.handshake.auth))
      .toEqual({ status: 'valid', declaration: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION });
  });

  it('loads history, preserves unchanged rows, and keeps pending truth until state reconciles', async () => {
    const server = await fixture();
    const controller = await server.client.sessions.get('session-1').live();
    await expect.poll(() => durableIds(controller)).toEqual(['row-1']);
    expect(controller.transport).toBe('socket');
    expect(server.requests).toContain('/v2/sessions/session-1?accessProjectionVersion=1');
    expect(server.sessions[0]?.handshake.auth).toMatchObject({ clientType: 'session-scoped', sessionId: 'session-1' });
    expect(server.sessions[0]?.handshake.auth.machineId).toBeUndefined();
    const first = durableRows(controller)[0]!;
    expect(controller.getSnapshot().pendingRequests.map((request) => request.id)).toContain('permission');
    await controller.respondToPermission({ id: 'permission', approved: true });
    expect(controller.getSnapshot().pendingRequests.map((request) => request.id)).toContain('permission');
    server.rejectPermission();
    await expect(controller.respondToPermission({ id: 'permission', approved: false })).rejects.toBeInstanceOf(Error);
    expect(controller.getSnapshot().pendingRequests.map((request) => request.id)).toContain('permission');
    const publishedTranscript = controller.getSnapshot().transcript;
    const publishedMessageIds = Object.keys(publishedTranscript.messagesById);
    server.append('second');
    await expect.poll(() => durableIds(controller)).toEqual(['row-1', 'row-2']);
    expect(controller.getSnapshot().transcript.messagesById[first!.id]).toBe(first);
    expect(controller.getSnapshot().transcript.messagesById).not.toBe(publishedTranscript.messagesById);
    expect(Object.keys(publishedTranscript.messagesById)).toEqual(publishedMessageIds);
    expect(publishedTranscript.messagesById[first.id]).toBe(first);
    server.clearPending();
    await expect.poll(() => controller.getSnapshot().pendingRequests.length).toBe(0);
    await controller.close();
    expect(controller.getSnapshot().connection).toBe('closed');
  });

  it.each([['plain', false], ['e2ee', true]] as const)('settles an answered question and keeps a refused one open with its cause (%s)', async (mode, contentCredential) => {
    const server = await fixture(mode, contentCredential, { metadata: { path: '/work', host: 'test' },
      agentState: { requests: { question: { tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, createdAt: 1 } } } });
    const controller = await server.client.sessions.get('session-1').live();
    expect(controller.transport).toBe('socket');
    await expect.poll(() => controller.getSnapshot().pendingRequests.map((request) => request.id)).toEqual(['question']);

    server.answerRpcWith(undefined);
    await expect(controller.answerUserAction('question', { Color: ['Blue'] })).resolves.toBeUndefined();
    expect(server.openedRpc.at(-1)).toMatchObject({ id: 'question', answers: { Color: ['Blue'] } });

    server.answerRpcWith({ ok: false, errorCode: 'permission_request_not_found', requestId: 'question' });
    await expect(controller.answerUserAction('question', { Color: ['Blue'] }))
      .rejects.toMatchObject({ name: 'HappierActionError', code: 'permission_request_not_found' });
    await expect(controller.respondToPermission({ id: 'question', approved: true }))
      .rejects.toMatchObject({ name: 'HappierActionError', code: 'permission_request_not_found' });
    server.answerRpcWith({ error: 'The Agent has ended.', errorCode: 'session_ended' });
    await expect(controller.answerUserAction('question', { Color: ['Blue'] }))
      .rejects.toMatchObject({ name: 'HappierActionError', code: 'session_ended' });
    expect(controller.getSnapshot().pendingRequests.map((request) => request.id)).toEqual(['question']);
    await controller.close();
  });

  it('reflects every credential operation from the real server projection', async () => {
    const server = await fixture();
    const controller = await server.client.sessions.get('session-1').live();
    expect(controller.getSnapshot().actions).toEqual({ send: true, respondToPermission: true, answerUserAction: true, abort: true });
  });

  it('preserves the published snapshot when a session notification changes no facts', async () => {
    const server = await fixture();
    const controller = await server.client.sessions.get('session-1').live();
    await expect.poll(() => durableIds(controller)).toEqual(['row-1']);
    await expect.poll(() => controller.getSnapshot().connection).toBe('online');
    const before = controller.getSnapshot();
    const published: ReturnType<typeof controller.getSnapshot>[] = [];
    const unsubscribe = controller.subscribe(() => published.push(controller.getSnapshot()));
    try {
      server.update({ t: 'update-session', id: 'session-1', active: true });
      server.setActive(false);
      await expect.poll(() => controller.getSnapshot().actions.send).toBe(false);
      // The real changed event is an ordering witness after the no-op event on
      // the same socket, so this does not rely on a quiet-period test timer.
      expect(published.some((snapshot) => snapshot.actions.send === before.actions.send)).toBe(false);
      expect(published.every((snapshot) => snapshot.transcript === before.transcript)).toBe(true);
    } finally {
      unsubscribe();
    }
  });

  it('opens the viewer DEK with Account material and keeps E2EE socket RPC encrypted', async () => {
    const server = await fixture('e2ee', true);
    const controller = await server.client.sessions.get('session-1').live();
    expect(controller.transport).toBe('socket');
    await expect.poll(() => Object.values(controller.getSnapshot().transcript.messagesById).some((message) => 'text' in message && message.text === 'first')).toBe(true);
    expect(controller.getSnapshot().pendingRequests.map((request) => request.id)).toContain('permission');
    await controller.respondToPermission({ id: 'permission', approved: true });
    expect(server.rpc.at(-1)).toMatchObject({ params: expect.any(String), method: `session-1:${RPC_METHODS.SESSION_PERMISSION_RESPOND}` });
    await controller.close();
  });

  it('opens a SELF Session with a reissued Account credential and reports reissue to a predecessor', async () => {
    const predecessor = await fixture('e2ee', true, undefined, 'predecessor');
    await expect(predecessor.client.sessions.get('session-1').live())
      .rejects.toMatchObject({ code: 'api_token_content_reissue_required' });
    expect(predecessor.requests.some(path => path.includes('transcript.follow'))).toBe(false);

    const sinceReissue = await fixture('e2ee', true, undefined, 'reissued');
    const controller = await sinceReissue.client.sessions.get('session-1').live();
    await expect.poll(() => Object.values(controller.getSnapshot().transcript.messagesById)
      .some(message => 'text' in message && message.text === 'first')).toBe(true);
    await controller.close();
  });

  it('opens an OTHER Session with a reissued Account credential and reports reissue to a predecessor', async () => {
    const reissued = await fixture('e2ee', true, undefined, 'reissued', 'other');
    const controller = await reissued.client.sessions.get('session-1').live();
    await expect.poll(() => Object.values(controller.getSnapshot().transcript.messagesById)
      .some(message => 'text' in message && message.text === 'first')).toBe(true);
    await controller.close();

    const predecessor = await fixture('e2ee', true, undefined, 'predecessor', 'other');
    await expect(predecessor.client.sessions.get('session-1').live())
      .rejects.toMatchObject({ code: 'api_token_content_reissue_required' });
    expect(predecessor.requests.some(path => path.includes('transcript.follow'))).toBe(false);
  });

  it('fails closed on unavailable socket content instead of falling back to Action reads', async () => {
    const bearer = await fixture('e2ee');
    await expect(bearer.client.sessions.get('session-1').live({ transport: 'socket' })).rejects.toMatchObject({ code: 'session_content_locked' });
    expect(bearer.requests.some((path) => path.includes('transcript.follow'))).toBe(false);
    const encrypted = await fixture('e2ee', true);
    encrypted.corruptDataKey();
    await expect(encrypted.client.sessions.get('session-1').live()).rejects.toMatchObject({ code: 'session_content_locked' });
    expect(encrypted.requests.some((path) => path.includes('transcript.follow'))).toBe(false);
  });

  it('refuses a Session reported as Plain while its row carries an encrypted data key', async () => {
    const server = await fixture('e2ee', true);
    server.reportPlain();
    await expect(server.client.sessions.get('session-1').live()).rejects.toMatchObject({
      name: 'HappierTransportError', code: 'account_mode_downgrade_unverified' });
    expect(server.rpc).toEqual([]);
  });

  it('preserves a rich Action permission response rather than changing abort to deny', async () => {
    const server = await fixture('e2ee');
    const controller = await server.client.sessions.get('session-1').live();
    await expect(controller.respondToPermission({ id: 'permission', approved: false, decision: 'abort', mode: 'plan', reason: 'cancel the requested operation' })).resolves.toBeUndefined();
    expect(server.actions.filter((action) => action.actionId === 'session.permission.respond').at(-1)?.input).toMatchObject({
      requestId: 'permission', approved: false, decision: 'abort', mode: 'plan', reason: 'cancel the requested operation',
    });
  });

  it('cancels the current turn through the Action transport without stopping the process', async () => {
    const server = await fixture('e2ee');
    const controller = await server.client.sessions.get('session-1').live();
    expect(controller.transport).toBe('action');
    expect(controller.getSnapshot().actions.abort).toBe(true);
    await expect(controller.abort()).resolves.toBeUndefined();
    expect(server.actions.filter((action) => action.actionId === 'session.turn.cancel')).toEqual([
      { actionId: 'session.turn.cancel', input: { sessionId: 'session-1' } },
    ]);
    expect(server.actions.some((action) => action.actionId === 'session.stop')).toBe(false);
    expect(server.rpc).toHaveLength(0);
    await controller.close();
    await expect(controller.abort()).rejects.toMatchObject({ name: 'HappierClientClosedError' });
    expect(server.actions.filter((action) => action.actionId === 'session.turn.cancel')).toHaveLength(1);
  });

  it('closes only its own viewer and root close rejects a pending history result', async () => {
    const server = await fixture();
    const first = await server.client.sessions.get('session-1').live();
    const second = await server.client.sessions.get('session-1').live();
    await expect.poll(() => durableIds(second)).toEqual(['row-1']);
    await first.close();
    server.append('sibling remains live');
    await expect.poll(() => durableIds(second)).toEqual(['row-1', 'row-2']);
    expect(first.getSnapshot().connection).toBe('closed');
    expect(durableIds(first)).toEqual(['row-1']);
    await second.close();
    server.holdHistory();
    const pending = await server.client.sessions.get('session-1').live();
    expect(pending.getSnapshot().history.loading).toBe(true);
    await server.client.close();
    server.releaseHistory();
    expect(pending.getSnapshot().connection).toBe('closed');
    expect(durableIds(pending)).toEqual([]);
  });

  it('assembles the same live delta independently for sibling controllers', async () => {
    const server = await fixture();
    const first = await server.client.sessions.get('session-1').live();
    const second = await server.client.sessions.get('session-1').live();
    const hasText = (controller: typeof first, text: string) => Object.values(controller.getSnapshot().transcript.messagesById)
      .some((message) => 'text' in message && message.text === text);
    server.stream('Hello', 1);
    await expect.poll(() => hasText(first, 'Hello') && hasText(second, 'Hello')).toBe(true);
    const beforeDelta = first.getSnapshot().transcript;
    const segmentId = beforeDelta.messageIdsOldestFirst.find((id) => {
      const message = beforeDelta.messagesById[id];
      return message && 'text' in message && message.text === 'Hello';
    });
    if (!segmentId) throw new Error('Stream snapshot did not materialize');
    server.stream(' world', 2, 5);
    await expect.poll(() => hasText(first, 'Hello world') && hasText(second, 'Hello world')).toBe(true);
    expect(first.getSnapshot().transcript.messagesById).not.toBe(beforeDelta.messagesById);
    expect(beforeDelta.messagesById[segmentId]).toMatchObject({ text: 'Hello' });
  });

  it('selects bearer-only E2EE Action reads once and repairs revisions after a real HTTP outage', async () => {
    const server = await fixture('e2ee');
    const controller = await server.client.sessions.get('session-1').live();
    expect(controller.transport).toBe('action');
    await expect.poll(() => durableIds(controller)).toEqual(['row-1']);
    expect(server.sessions).toHaveLength(0);
    expect(controller.getSnapshot().pendingRequests.map((request) => request.id)).toContain('permission');
    await controller.respondToPermission({ id: 'permission', approved: true });
    expect(controller.getSnapshot().pendingRequests.map((request) => request.id)).toContain('permission');
    server.setOffline(true);
    await expect.poll(() => controller.getSnapshot().connection).not.toBe('online');
    server.revise('repaired over Action reads'); server.append('new Action row'); server.setOffline(false);
    await expect.poll(() => Object.values(controller.getSnapshot().transcript.messagesById).some((message) => 'text' in message && message.text === 'repaired over Action reads'), { timeout: 10_000 }).toBe(true);
    try {
      await expect.poll(() => durableIds(controller), { timeout: 10_000 }).toEqual(['row-1', 'row-2']);
    } catch (error) {
      throw new Error(`Polling recovery boundary: ${JSON.stringify({
        connection: controller.getSnapshot().connection, durableIds: durableIds(controller),
        follows: server.followReads, releases: server.actions.filter((action) => action.actionId === 'transcript.unfollow')
          .map((action) => action.input.leaseId), requests: server.requests.slice(-20),
      })}`, { cause: error });
    }
    server.clearPending();
    await expect.poll(() => controller.getSnapshot().pendingRequests.length).toBe(0);
    expect(controller.getSnapshot().actions.abort).toBe(true);
    await controller.close();
  }, 20_000);

  it('repairs a pushed same-sequence revision through Actions without a viewer or changes feed', async () => {
    const server = await fixture('e2ee');
    const controller = await server.client.sessions.get('session-1').live({ transport: 'action' });
    await expect.poll(() => durableIds(controller)).toEqual(['row-1']);
    server.revise('revised through the waiting Action');
    await expect.poll(() => durableRows(controller).some((message) => 'text' in message
      && message.text === 'revised through the waiting Action')).toBe(true);
    expect(server.sessions).toHaveLength(0);
    expect(server.requests.some((path) => path.startsWith('/v2/changes') || path.startsWith('/v2/cursor'))).toBe(false);
  });

  it('keeps push observation alive across inactivity and external reactivation without idle reads', async () => {
    const server = await fixture('e2ee');
    const controller = await server.client.sessions.get('session-1').live();
    await expect.poll(() => durableIds(controller)).toEqual(['row-1']);
    server.setActive(false);
    await expect.poll(() => controller.getSnapshot().actions.send).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const requestCount = server.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(server.requests).toHaveLength(requestCount);
    server.setActive(true); server.append('external reactivation');
    await expect.poll(() => durableIds(controller)).toEqual(['row-1', 'row-2']);
    await expect.poll(() => controller.getSnapshot().actions.send).toBe(true);
  });

  it.each(['socket', 'action'] as const)('does not probe for older history at a zero boundary over %s', async (transport) => {
    const server = await fixture(); server.setSparseHistory();
    const controller = await server.client.sessions.get('session-1').live({ transport, history: { afterSeq: 0 } });
    await expect.poll(() => controller.getSnapshot().history.loading).toBe(false);
    expect(durableIds(controller)).toEqual(['row-8']);
    expect(controller.getSnapshot().history.hasMoreOlder).toBe(false);
    await expect(controller.loadOlder()).resolves.toEqual({ hasMore: false });
    expect(server.requests.some((path) => path.startsWith('/v1/sessions/session-1/messages?') && path.includes('beforeSeq='))).toBe(false);
  });

  it.each(['socket', 'action'] as const)('probes for older history with one row and loads full history on demand over %s', async (transport) => {
    const olderReads = (requests: string[]) => requests
      .filter((path) => path.startsWith('/v1/sessions/session-1/messages?'))
      .map((path) => new URLSearchParams(path.split('?')[1]))
      .filter((query) => query.has('beforeSeq'))
      .map((query) => ({ scope: query.get('scope'), beforeSeq: query.get('beforeSeq'), limit: query.get('limit') }));
    const server = await fixture();
    server.append('second');
    server.append('third');
    const controller = await server.client.sessions.get('session-1').live({ transport, history: { afterSeq: 2 } });
    await expect.poll(() => controller.getSnapshot().history.loading).toBe(false);
    expect(durableIds(controller)).toEqual(['row-3']);
    expect(controller.getSnapshot().history.hasMoreOlder).toBe(true);
    await expect(controller.loadOlder()).resolves.toEqual({ hasMore: false });
    expect(durableIds(controller)).toEqual(['row-1', 'row-2', 'row-3']);

    const sparse = await fixture(); sparse.setSparseHistory();
    const noOlder = await sparse.client.sessions.get('session-1').live({ transport, history: { afterSeq: 7 } });
    await expect.poll(() => noOlder.getSnapshot().history.loading).toBe(false);
    expect(durableIds(noOlder)).toEqual(['row-8']);
    expect(noOlder.getSnapshot().history.hasMoreOlder).toBe(false);
    await expect(noOlder.loadOlder()).resolves.toEqual({ hasMore: false });

    expect(olderReads(server.requests)).toEqual([
      { scope: 'all', beforeSeq: '3', limit: '1' },
      ...(transport === 'socket' ? [{ scope: 'all', beforeSeq: '3', limit: null }] : []),
    ]);
    expect(olderReads(sparse.requests)).toEqual([{ scope: 'all', beforeSeq: '8', limit: '1' }]);
  });

  it.each(['socket', 'action'] as const)('loads the gap after an older revision arrives over %s', async (transport) => {
    const server = await fixture('plain', false, { messageTexts: ['first', 'second', 'third'] });
    const controller = await server.client.sessions.get('session-1').live({ transport, history: { afterSeq: 2 } });
    await expect.poll(() => durableIds(controller)).toEqual(['row-3']);

    server.reviseHistoryRow(1, 'revised first');
    const texts = () => durableRows(controller).map((message) => 'text' in message && message.text);
    await expect.poll(texts).toEqual(['revised first', 'third']);
    await expect(controller.loadOlder()).resolves.toEqual({ hasMore: false });
    expect(texts()).toEqual(['revised first', 'second', 'third']);
  });

  it.each(['socket', 'action'] as const)('loads past an older page containing only an already received revision over %s', async (transport) => {
    const server = await fixture('plain', false, { messageTexts: ['first', 'second', 'third', 'fourth'] });
    server.pageOlderOneAtATime();
    const controller = await server.client.sessions.get('session-1').live({ transport, history: { afterSeq: 3 } });
    await expect.poll(() => durableIds(controller)).toEqual(['row-4']);

    const texts = () => durableRows(controller).map((message) => 'text' in message && message.text);
    server.reviseHistoryRow(1, 'revised first');
    await expect.poll(texts).toEqual(['revised first', 'fourth']);
    server.reviseHistoryRow(3, 'revised third');
    await expect.poll(texts).toEqual(['revised first', 'revised third', 'fourth']);

    if (transport === 'socket') {
      await expect(controller.loadOlder()).resolves.toEqual({ hasMore: true });
      expect(texts()).toEqual(['revised first', 'revised third', 'fourth']);
      await expect(controller.loadOlder()).resolves.toEqual({ hasMore: true });
      expect(texts()).toEqual(['revised first', 'second', 'revised third', 'fourth']);
    }
    await expect(controller.loadOlder()).resolves.toEqual({ hasMore: false });
    expect(texts()).toEqual(['revised first', 'second', 'revised third', 'fourth']);
    await expect(controller.loadOlder()).resolves.toEqual({ hasMore: false });
  });

  it.each(['corrupt', 'mode_mismatch'] as const)('keeps a visible canonical unsupported row for %s stored content', async (status) => {
    const server = await fixture('e2ee', true); server.setStoredFailure(status);
    const controller = await server.client.sessions.get('session-1').live();
    await expect.poll(() => controller.getSnapshot().history.loading).toBe(false);
    expect(durableIds(controller)).toEqual(['row-1']);
    expect(durableRows(controller)[0]!.meta).toMatchObject({ happierUnsupportedContentV1: 'unparsed-agent-message' });
  });

  it('repairs a disconnected revision and resets history on cursor-gone', async () => {
    const server = await fixture();
    const controller = await server.client.sessions.get('session-1').live();
    await expect.poll(() => controller.getSnapshot().connection).toBe('online');
    server.sessions[0]!.conn.close();
    server.revise('revised');
    server.append('while disconnected');
    await expect.poll(() => Object.values(controller.getSnapshot().transcript.messagesById).some((message) => 'text' in message && message.text === 'revised'), { timeout: 10_000 }).toBe(true);
    await expect.poll(() => durableIds(controller)).toEqual(['row-1', 'row-2']);
    server.sessions.at(-1)!.conn.close();
    server.removeFirst();
    await expect.poll(() => durableIds(controller), { timeout: 10_000 }).toEqual(['row-2']);
    await server.client.close();
    expect(controller.getSnapshot().connection).toBe('closed');
    await expect(controller.send('late')).rejects.toMatchObject({ name: 'HappierClientClosedError' });
  }, 20_000);

  it('does not re-read a revision it already applied live when the change feed names it on reconnect', async () => {
    const server = await fixture();
    const controller = await server.client.sessions.get('session-1').live();
    await expect.poll(() => controller.getSnapshot().connection).toBe('online');
    server.reviseLive('revised live', 100);
    await expect.poll(() => durableRows(controller).some((message) => 'text' in message && message.text === 'revised live')).toBe(true);
    const start = server.requests.length;
    const reconnectedSessions = server.sessions.length;
    server.sessions.at(-1)!.conn.close();
    await expect.poll(() => server.sessions.length, { timeout: 10_000 }).toBeGreaterThan(reconnectedSessions);
    await expect.poll(() => server.requests.slice(start).some((path) => path.startsWith('/v2/changes'))).toBe(true);
    await expect.poll(() => controller.getSnapshot().connection, { timeout: 10_000 }).toBe('online');
    const repairReads = () => server.requests.slice(start).filter((path) => path.startsWith('/v1/sessions/session-1/messages') && path.includes('afterSeq=0'));
    expect(repairReads(), JSON.stringify(server.requests.slice(start))).toEqual([]);
  }, 20_000);

  it.each(['plain', 'e2ee'] as const)('reads just the missed %s revision and catches up the new tail', async (mode) => {
    const retainedCount = 160;
    const texts = [
      'Check why the worktree cleanup skipped the generated config. The workspace path maps to the linked checkout but the cleanup reporter still prints the original checkout name. Keep the existing source changes and compare both paths when the report runs.',
      'The test should exercise a workspace with a package and a sibling package. Apply the same input from the terminal and after reconnecting, then inspect whether the public result still uses the expected working directory. Preserve the existing failure when the checkout was removed.',
      'Please add the observed command output to the issue after stripping the temporary prefix. First rerun the focused test from the reopened workspace and verify that the branch and file names match. Then check whether the other package changes during the action.',
    ];
    const server = await fixture(mode, mode === 'e2ee', {
      messageTexts: Array.from({ length: retainedCount }, (_, index) => `Run ${index + 1}: ${texts[index % texts.length]}`),
    });
    const controller = await server.client.sessions.get('session-1').live();
    expect(controller.transport).toBe('socket');
    await expect.poll(() => controller.getSnapshot().connection).toBe('online');
    await expect.poll(() => durableIds(controller).length).toBe(retainedCount);
    const reconnectReadStart = server.messageReads.length;

    server.sessions.at(-1)!.conn.close();
    server.revise('revised old row');
    server.append('while disconnected');
    await expect.poll(() => durableRows(controller)[0], { timeout: 10_000 }).toMatchObject({ realID: 'row-1', text: 'revised old row' });
    await expect.poll(() => durableRows(controller).at(-1)).toMatchObject({ realID: `row-${retainedCount + 1}`, text: 'while disconnected' });
    await expect.poll(() => controller.getSnapshot().connection).toBe('online');
    expect(durableIds(controller)).toEqual(Array.from({ length: retainedCount + 1 }, (_, index) => `row-${index + 1}`));

    const reads = server.messageReads.slice(reconnectReadStart);
    expect(reads.filter((read) => read.afterSeq === 0)).toEqual([{ afterSeq: 0, scope: 'all', rows: ['row-1'] }]);
    // Socket readiness may schedule an empty tail read after catch-up.
    expect(reads.filter((read) => read.afterSeq !== 0 && read.rows.length > 0)).toEqual([
      { afterSeq: retainedCount, scope: 'all', rows: [`row-${retainedCount + 1}`] },
    ]);
  }, 20_000);

  it('repairs a missed revision whose Message a later append replaced in the change feed', async () => {
    const server = await fixture();
    const controller = await server.client.sessions.get('session-1').live();
    await expect.poll(() => durableIds(controller)).toEqual(['row-1']);
    server.sessions[0]!.conn.close();
    server.reviseThenAppend('revised', 'while disconnected');
    await expect.poll(() => durableRows(controller).map((message) => 'text' in message && message.text), { timeout: 10_000 })
      .toEqual(['revised', 'while disconnected']);
    expect(durableIds(controller)).toEqual(['row-1', 'row-2']);
  }, 20_000);

  it('retains the transcript when a missed revision is no longer visible', async () => {
    const server = await fixture();
    server.append('visible neighbor');
    const controller = await server.client.sessions.get('session-1').live();
    await expect.poll(() => controller.getSnapshot().connection).toBe('online');
    await expect.poll(() => durableIds(controller)).toEqual(['row-1', 'row-2']);
    const readStart = server.messageReads.length;

    server.sessions.at(-1)!.conn.close();
    server.revise('revision hidden before read');
    server.hideFirstAndReviseNeighbor('unrelated revision outside the hint');
    await expect.poll(() => server.messageReads.slice(readStart).filter((read) => read.afterSeq === 0), { timeout: 10_000 })
      .toEqual([{ afterSeq: 0, scope: 'all', rows: ['row-2'] }]);
    await expect.poll(() => controller.getSnapshot().connection).toBe('online');
    expect(durableRows(controller)).toMatchObject([{ realID: 'row-1', text: 'first' }, { realID: 'row-2', text: 'visible neighbor' }]);
  }, 20_000);

  it('repairs a disconnected revision beyond an empty Session-filtered Account changes page', async () => {
    const server = await fixture();
    const controller = await server.client.sessions.get('session-1').live();
    await expect.poll(() => durableIds(controller)).toEqual(['row-1']);
    server.sessions[0]!.conn.close();
    server.reviseAfterUnrelatedAccountPage('revised beyond unrelated activity');
    await expect.poll(() => durableRows(controller).some((message) => 'text' in message
      && message.text === 'revised beyond unrelated activity'), { timeout: 10_000 }).toBe(true);
    expect(durableIds(controller)).toEqual(['row-1']);
    expect(controller.getSnapshot().connection).toBe('online');
  }, 20_000);
});
