import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { SessionMessageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { rawRecordSchema } from '@happier-dev/session-core/raw';
import type { AgentState } from '@happier-dev/session-core/state/agentState';
import * as sessionCorePending from '@happier-dev/session-core/pending';

import { connect } from '../index.js';

const TOKEN_ID = '123e4567-e89b-42d3-a456-426614174000';
const TOKEN = `hap_v1_${TOKEN_ID}_${encodeBase64(new Uint8Array(32).fill(8), 'base64url')}`;
const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});

function makeUserRow(seq: number, text: string) {
  const content = { t: 'plain' as const, v: rawRecordSchema.parse({ role: 'user', content: { type: 'text', text } }) };
  return {
    ...SessionMessageV1Schema.parse({
      id: `row-${seq}`,
      seq,
      localId: null,
      sidechainId: null,
      messageRole: 'user',
      createdAt: seq,
      updatedAt: seq,
      content,
    }),
    content,
  };
}

function makeStreamRecord(text: string, tick: number) {
  return rawRecordSchema.parse({
    role: 'agent',
    content: { type: 'acp', agentId: 'codex', data: { type: 'message', message: text } },
    meta: {
      happierStreamSegmentV1: {
        v: 1,
        segmentKind: 'assistant',
        segmentLocalId: 'w58d-segment',
        segmentState: 'streaming',
        startedAtMs: 1_000,
        updatedAtMs: 1_000 + tick,
      },
    },
  });
}

async function createStreamingFixture(initialMessageCount: number) {
  const rows = Array.from({ length: initialMessageCount }, (_, idx) => makeUserRow(idx + 1, `msg-${idx + 1}`));
  const state: AgentState = { requests: {} };
  const sockets: Socket[] = [];

  const server: HttpServer = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && url.pathname === '/v2/cursor') return json(200, { cursor: 1, changesFloor: 0 });
    if (req.method === 'GET' && url.pathname === '/v2/changes') return json(200, { changes: [], nextCursor: 1 });
    if (req.method === 'GET' && url.pathname === '/v2/sessions/sess-1') {
      return json(200, {
        session: {
          id: 'sess-1',
          seq: rows.length,
          createdAt: 1,
          updatedAt: 1,
          active: true,
          activeAt: 1,
          archivedAt: null,
          latestTurnId: 'turn-1',
          latestTurnStatus: 'in_progress',
          encryptionMode: 'plain',
          metadata: JSON.stringify({ path: '/tmp/w58d', host: 'test' }),
          metadataVersion: 1,
          agentState: JSON.stringify(state),
          agentStateVersion: 1,
          dataEncryptionKey: null,
          effectiveAccess: {
            v: 1,
            level: 'owner',
            sources: [{ kind: 'owner' }],
            capabilities: {
              readTranscript: true,
              submitAgentInput: true,
              editSessionRecords: true,
              approveRuntimePermissions: true,
              manageAccess: true,
              managePermissionDelegation: true,
              managePublicLink: true,
              archiveSession: true,
              renameSession: true,
              assignResponsibility: true,
              stopSession: true,
              deleteSession: true,
            },
          },
        },
      });
    }
    if (req.method === 'GET' && url.pathname === '/v1/sessions/sess-1/messages') {
      const afterSeq = Number(url.searchParams.get('afterSeq') ?? '0');
      const slice = rows.filter((row) => row.seq > afterSeq);
      return json(200, { messages: slice, hasMore: false, nextBeforeSeq: null, nextAfterSeq: null });
    }
    return json(404, { error: 'not_found' });
  });

  const io = new Server(server, { path: '/v1/updates/' });
  io.on('connection', (socket) => {
    sockets.push(socket);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const endpoint = `http://127.0.0.1:${port}`;
  cleanup.push(async () => {
    await new Promise<void>((resolve) => io.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  return {
    endpoint,
    emitDelta(tick: number, text: string) {
      io.emit('ephemeral', {
        type: 'transcript-stream-segment',
        sessionId: 'sess-1',
        message: {
          localId: 'w58d-segment',
          createdAt: 1_000,
          updatedAt: 1_000 + tick,
          tick,
          content: { t: 'plain', v: makeStreamRecord(text, tick) },
        },
      });
    },
    emitSessionUpdate(metadataVersion: number, agentStateVersion: number) {
      io.emit('update', {
        id: `upd-${metadataVersion}-${agentStateVersion}`,
        seq: 2,
        createdAt: Date.now(),
        body: {
          t: 'update-session',
          id: 'sess-1',
          metadata: { version: metadataVersion, value: JSON.stringify({ path: `/tmp/w58d-${metadataVersion}`, host: 'test' }) },
          agentState: { version: agentStateVersion, value: JSON.stringify({ requests: { 'req-1': { tool: 'Bash', arguments: { command: 'ls' }, createdAt: 5000 } } }) },
        },
      });
    },
  };
}

describe('W58-D SDK sessionController streaming & notification cost contract', () => {
  it('avoids O(N) full-transcript listPendingRequests scans across streamed text deltas and coalesces state-update notifications', async () => {
    const initialCount = 400;
    const deltaCount = 60;
    const fx = await createStreamingFixture(initialCount);

    let totalMessagesScannedDuringDeltas = 0;
    let countingDeltas = false;
    const origListPending = sessionCorePending.listPendingRequests;
    vi.spyOn(sessionCorePending, 'listPendingRequests').mockImplementation((facts, messages, statesCache) => {
      if (countingDeltas && messages) {
        totalMessagesScannedDuringDeltas += messages.length;
      }
      return origListPending(facts, messages, statesCache);
    });

    const client = connect({ endpoint: fx.endpoint, token: TOKEN });
    cleanup.push(() => client.close());
    const controller = await client.sessions.get('sess-1').live({ transport: 'socket' });
    cleanup.push(() => controller.close());

    // Wait for initial 400 messages to load.
    await vi.waitFor(() => {
      expect(controller.getSnapshot().history.loading).toBe(false);
      expect(controller.getSnapshot().transcript.messageIdsOldestFirst.length).toBe(initialCount);
    });

    // Measure listener notifications for a single agentState update (before: 2 back-to-back publishes).
    let notificationsOnAgentState = 0;
    const unsub = controller.subscribe(() => {
      notificationsOnAgentState += 1;
    });

    // Stream 60 text deltas while counting total messages passed to listPendingRequests.
    countingDeltas = true;
    for (let tick = 1; tick <= deltaCount; tick += 1) {
      fx.emitDelta(tick, `chunk-${tick}`);
    }
    await vi.waitFor(() => {
      const snap = controller.getSnapshot();
      const lastId = snap.transcript.messageIdsOldestFirst.at(-1);
      const lastMsg = lastId ? snap.transcript.messagesById[lastId] : undefined;
      expect(lastMsg && 'text' in lastMsg ? lastMsg.text : '').toContain(`chunk-${deltaCount}`);
    });
    countingDeltas = false;

    // Before: 60 deltas * ~401 messages = ~24,060 message visits + 60 full-array allocations.
    // After: 0 messages scanned during text deltas (O(1) incremental TranscriptRequestStatesCache).
    expect(totalMessagesScannedDuringDeltas).toBe(0);

    // Now emit a session update carrying a new agentState with a pending permission request
    // and verify pendingRequests updates accurately in <= 1 publish for agentState + <= 1 for metadata.
    notificationsOnAgentState = 0;
    fx.emitSessionUpdate(2, 2);
    await vi.waitFor(() => {
      expect(controller.getSnapshot().pendingRequests).toHaveLength(1);
      expect(controller.getSnapshot().pendingRequests[0]?.id).toBe('req-1');
      expect(controller.getSnapshot().metadata?.path).toBe('/tmp/w58d-2');
    });
    unsub();

    // Before: applyAgentState emitted 2 publishes + applyMetadata emitted 2 publishes = 4 notifications.
    // After: each state transition coalesces into 1 atomic publish <= 2 total notifications.
    expect(notificationsOnAgentState).toBeLessThanOrEqual(2);
  }, 30_000);
});
