import { afterEach, describe, expect, it } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

import {
  SessionRollbackRpcResultSchema,
  SessionSkillCatalogListResponseV1Schema,
  type SessionRollbackTarget,
  SessionUserMessageSendResponseSchema,
  readSessionRollbackRangesV1FromMetadata,
} from '@happier-dev/protocol';
import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { readAttachedSessionMetadata } from '../../src/testkit/cliAttachFile.js';
import { fetchJson } from '../../src/testkit/http.js';
import { encryptLegacyBase64 } from '../../src/testkit/messageCrypto.js';
import { enqueuePendingQueueV2 } from '../../src/testkit/pendingQueueV2.js';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';

import {
  readFakeCodexAppServerRequestLog,
  startCodexAppServerRemoteHarness,
  type StartedCodexAppServerRemoteHarness,
} from '../../src/testkit/codexAppServerRemoteHarness';
import { decryptLegacyBase64Normalized } from '../../src/testkit/decryptLegacyBase64Normalized';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchMessagesSince, fetchSessionV2, type SessionMessageRow } from '../../src/testkit/sessions';
import { callLegacyEncryptedSessionRpc } from '../../src/testkit/sessionRpc';
import { createUserScopedSocketCollector } from '../../src/testkit/socketClient';
import { waitFor, waitForApi } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

async function waitForSocketConnection(params: Readonly<{
  baseUrl: string;
  token: string;
}>): Promise<ReturnType<typeof createUserScopedSocketCollector>> {
  const socket = createUserScopedSocketCollector(params.baseUrl, params.token);
  socket.connect();
  try {
    await waitFor(async () => socket.isConnected(), { timeoutMs: 15_000, context: 'connect user-scoped socket' });
    return socket;
  } catch (error) {
    socket.close();
    throw error;
  }
}

async function sendSessionUserMessage(params: Readonly<{
  socket: Awaited<ReturnType<typeof waitForSocketConnection>>;
  sessionId: string;
  secret: Uint8Array;
  text: string;
  localId: string;
}>): Promise<void> {
  const result = await callLegacyEncryptedSessionRpc({
    ui: params.socket,
    sessionId: params.sessionId,
    method: SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND,
    req: {
      text: params.text,
      localId: params.localId,
      meta: { source: 'codex-app-server-turn-boundary-e2e' },
    },
    secret: params.secret,
    schema: SessionUserMessageSendResponseSchema,
    timeoutMs: 30_000,
  });
  expect(result).toMatchObject({ ok: true });
}

async function waitForLoggedRequest(params: Readonly<{
  requestLogPath: string;
  context: string;
  predicate: (entry: Readonly<{ method?: string; params?: Record<string, unknown> | null }>) => boolean;
}>): Promise<void> {
  await waitFor(async () => {
    const requests = await readFakeCodexAppServerRequestLog(params.requestLogPath);
    return requests.some(params.predicate);
  }, { timeoutMs: 45_000, intervalMs: 250, context: params.context });
}

async function waitForCompletedTurn(params: Readonly<{
  baseUrl: string;
  token: string;
  sessionId: string;
  startSeq: number;
  steerSeq?: number;
}>): Promise<void> {
  await waitForApi(async () => {
    const response = await fetchJson<unknown>(`${params.baseUrl}/v1/sessions/${params.sessionId}/turns`, {
      headers: { Authorization: `Bearer ${params.token}` },
    });
    expect(response.status).toBe(200);
    const turns = SessionTurnsProjectionV1Schema.parse(response.data).turns;
    return turns.some(turn => turn.status === 'completed'
      && turn.rollback?.state === 'eligible'
      && turn.transcriptAnchors?.startUserMessageSeq === params.startSeq
      && (params.steerSeq === undefined || (turn.transcriptAnchors.endSeqInclusive ?? -1) >= params.steerSeq));
  }, { timeoutMs: 45_000, context: `completed turn anchored at user seq ${params.startSeq}` });
}

async function waitForPromptTranscript(params: Readonly<{
  baseUrl: string;
  token: string;
  sessionId: string;
  secret: Uint8Array;
  afterSeq: number;
  localId: string;
  userText: string;
}>): Promise<Readonly<{
  userRow: SessionMessageRow;
  sessionSeq: number;
}>> {
  let latestRows: SessionMessageRow[] = [];
  let latestSessionSeq = params.afterSeq;

  await waitForApi(async () => {
    latestRows = await fetchMessagesSince({
      baseUrl: params.baseUrl,
      token: params.token,
      sessionId: params.sessionId,
      afterSeq: params.afterSeq,
    });
    const userRow = latestRows.find((row) => row.localId === params.localId) ?? null;
    if (!userRow) return false;
    const userRecord = decryptLegacyBase64Normalized(userRow.content.c, params.secret) as Record<string, unknown> | null;
    const userContent = userRecord?.content as Record<string, unknown> | undefined;
    if (!(userRecord?.role === 'user' && userContent?.type === 'text' && userContent.text === params.userText)) return false;

    const snap = await fetchSessionV2(params.baseUrl, params.token, params.sessionId);
    latestSessionSeq = typeof snap.seq === 'number' ? snap.seq : params.afterSeq;
    return latestRows.length > 0 && latestSessionSeq > params.afterSeq;
  }, { timeoutMs: 45_000, context: `materialize transcript for ${params.userText}` });

  const userRow = latestRows.find((row) => row.localId === params.localId);
  if (!userRow) {
    throw new Error(`missing transcript rows for ${params.userText}`);
  }

  return {
    userRow,
    sessionSeq: latestSessionSeq,
  };
}

describe('core e2e: Codex app-server latest-turn rollback', () => {
  let harness: StartedCodexAppServerRemoteHarness | null = null;

  afterEach(async () => {
    await harness?.stop().catch(() => {});
    harness = null;
  });

  it.each([
    { scenario: 'latest turn', latest: true, reopen: false },
    { scenario: 'before the first user message', latest: false, reopen: false },
    { scenario: 'before the first user message after reopening', latest: false, reopen: true },
  ])('rolls back $scenario and persists the affected range', async ({ latest, reopen }) => {
    const testName = reopen ? 'codex-app-server-reopened-rollback'
      : latest ? 'codex-app-server-latest-turn-rollback' : 'codex-app-server-first-turn-rollback';
    harness = await startCodexAppServerRemoteHarness({ testDir: run.testDir(testName), runId: run.runId, testName });
    const { auth, requestLogPath, secret, serverBaseUrl, sessionId } = harness;
    const session = { baseUrl: serverBaseUrl, token: auth.token, sessionId, secret };
    const socket = await waitForSocketConnection(session);
    try {
      const sendTurn = async (afterSeq: number) => {
        const localId = randomUUID();
        const text = `rollback-${localId}`;
        await sendSessionUserMessage({ socket, sessionId, secret, text, localId });
        const transcript = await waitForPromptTranscript({ ...session, afterSeq, localId, userText: text });
        await waitForCompletedTurn({ ...session, startSeq: transcript.userRow.seq });
        return transcript;
      };
      const first = await sendTurn(harness.readySession.seq ?? 0);
      const second = await sendTurn(first.sessionSeq);
      const requests = await readFakeCodexAppServerRequestLog(requestLogPath);
      const threadId = requests.find(request => request.method === 'turn/start')?.params?.threadId;
      if (typeof threadId !== 'string') throw new Error('Missing native thread for completed turn');
      if (reopen) {
        await harness.resumeSession(threadId);
        await waitForLoggedRequest({
          requestLogPath, context: 'Codex resumes the original thread',
          predicate: request => request.method === 'thread/resume' && request.params?.threadId === threadId,
        });
        // thread/resume is sent before the new runner binds its runtime. Wait on a read, never replay a rollback.
        await waitForApi(async () => {
          const catalog = await callLegacyEncryptedSessionRpc({
            ui: socket, sessionId, secret, method: SESSION_RPC_METHODS.SESSION_SKILL_CATALOG_LIST,
            req: {}, schema: SessionSkillCatalogListResponseV1Schema,
          });
          return catalog.skills.length > 0;
        }, { timeoutMs: 45_000, context: 'resumed Codex runtime serves its skill catalog' });
      }
      const target: SessionRollbackTarget = latest ? { type: 'latest_turn' }
        : { type: 'before_user_message', userMessageSeq: first.userRow.seq };
      const rollback = await callLegacyEncryptedSessionRpc({
        ui: socket, sessionId, secret, method: SESSION_RPC_METHODS.SESSION_ROLLBACK,
        req: { v: 1, target }, schema: SessionRollbackRpcResultSchema, timeoutMs: 30_000,
      });
      expect(rollback).toMatchObject({ ok: true, target, threadId });
      expect(await readFakeCodexAppServerRequestLog(requestLogPath)).toContainEqual(expect.objectContaining({
        method: 'thread/rollback', params: { threadId, numTurns: latest ? 1 : 2 },
      }));
      await waitForApi(async () => {
        const metadata = readAttachedSessionMetadata(await fetchSessionV2(serverBaseUrl, auth.token, sessionId), secret);
        const range = readSessionRollbackRangesV1FromMetadata(metadata)?.ranges.at(-1);
        expect(range).toMatchObject({
          target, rolledBackAt: expect.any(Number),
          startSeqInclusive: latest ? second.userRow.seq : first.userRow.seq,
        });
        expect(range?.endSeqInclusive).toBeGreaterThanOrEqual(second.userRow.seq);
        return true;
      }, { timeoutMs: 45_000, context: 'persisted rollback range' });
    } finally {
      socket.close();
    }
  });

  it('rejects a steer as a rollback boundary but accepts the start of its turn', async () => {
    const testName = 'codex-app-server-steer-turn-boundary-rollback';
    const testDir = run.testDir(testName);
    const untilFile = resolve(testDir, 'release');
    const text = `rollback-steer-start-${randomUUID()}`;
    harness = await startCodexAppServerRemoteHarness({
      testDir, runId: run.runId, testName, holdTurn: { text, untilFile },
    });
    const { auth, requestLogPath, secret, serverBaseUrl, sessionId } = harness;
    const session = { baseUrl: serverBaseUrl, token: auth.token, sessionId, secret };
    const socket = await waitForSocketConnection(session);
    try {
      const localId = randomUUID();
      await sendSessionUserMessage({ socket, sessionId, secret, text, localId });
      await waitForLoggedRequest({
        requestLogPath, context: 'Codex receives the parent turn',
        predicate: entry => entry.method === 'turn/start',
      });
      const parent = await waitForPromptTranscript({
        ...session, afterSeq: harness.readySession.seq ?? 0, localId, userText: text,
      });
      const steerLocalId = randomUUID();
      const steerText = `rollback-steer-nudge-${steerLocalId}`;
      const steer = await enqueuePendingQueueV2({
        ...session, localId: steerLocalId, messageRole: 'user', requestedAction: { v: 1, kind: 'steer_now' },
        ciphertext: encryptLegacyBase64({
          role: 'user', content: { type: 'text', text: steerText }, localId: steerLocalId, meta: { source: 'ui' },
        }, secret),
      });
      expect(steer.status).toBe(200);
      await waitForLoggedRequest({
        requestLogPath, context: 'Codex receives the steer while the parent is active',
        predicate: entry => entry.method === 'turn/steer',
      });
      await writeFile(untilFile, '');
      const nudge = await waitForPromptTranscript({
        ...session, afterSeq: parent.userRow.seq, localId: steerLocalId, userText: steerText,
      });
      await waitForCompletedTurn({ ...session, startSeq: parent.userRow.seq, steerSeq: nudge.userRow.seq });
      const rollbackBefore = (userMessageSeq: number) => callLegacyEncryptedSessionRpc({
        ui: socket, sessionId, secret, method: SESSION_RPC_METHODS.SESSION_ROLLBACK,
        req: { v: 1, target: { type: 'before_user_message', userMessageSeq } },
        schema: SessionRollbackRpcResultSchema, timeoutMs: 30_000,
      });
      await expect(rollbackBefore(nudge.userRow.seq)).rejects.toThrow('native_conversation_rollback_target_unavailable');
      const rollback = await rollbackBefore(parent.userRow.seq);
      expect(rollback).toMatchObject({
        ok: true, threadId: expect.any(String),
        target: { type: 'before_user_message', userMessageSeq: parent.userRow.seq },
      });
      expect(await readFakeCodexAppServerRequestLog(requestLogPath)).toContainEqual(expect.objectContaining({
        method: 'thread/rollback', params: { threadId: rollback.threadId, numTurns: 1 },
      }));
    } finally {
      socket.close();
    }
  });
});
