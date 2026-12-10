import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { SessionMessageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { rawRecordSchema } from '@happier-dev/session-core/raw';
import type { AgentState } from '@happier-dev/session-core/state/agentState';

import { connect } from '../index.js';

const TOKEN_ID = '123e4567-e89b-42d3-a456-426614174000';
const TOKEN = `hap_v1_${TOKEN_ID}_${encodeBase64(new Uint8Array(32).fill(8), 'base64url')}`;
const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});

function makeUserRow(seq: number) {
  const content = { t: 'plain' as const, v: rawRecordSchema.parse({ role: 'user', content: { type: 'text', text: `msg-${seq}` } }) };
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

function makeToolCallRow(seq: number, callId: string, createdAt: number) {
  const content = {
    t: 'plain' as const,
    v: rawRecordSchema.parse({
      role: 'agent',
      content: {
        type: 'output',
        data: {
          type: 'assistant',
          uuid: `u-${seq}`,
          message: {
            role: 'assistant',
            model: 'claude',
            content: [{ type: 'tool_use', id: callId, name: 'Read', input: { path: `/tmp/${callId}` } }],
          },
        },
      },
    }),
  };
  return {
    ...SessionMessageV1Schema.parse({
      id: `row-${seq}`,
      seq,
      localId: null,
      sidechainId: null,
      messageRole: 'agent',
      createdAt,
      updatedAt: createdAt,
      content,
    }),
    content,
  };
}

async function createToolCallFixture(initialUserCount: number) {
  const rows = [
    ...Array.from({ length: initialUserCount }, (_, idx) => makeUserRow(idx + 1)),
    makeToolCallRow(initialUserCount + 1, 'call-init-1', initialUserCount + 1),
    makeToolCallRow(initialUserCount + 2, 'call-init-2', initialUserCount + 2),
  ];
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
          metadata: JSON.stringify({ path: '/tmp/w75', host: 'test' }),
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
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to bind test server');
  const endpoint = `http://127.0.0.1:${address.port}`;

  cleanup.push(async () => {
    await new Promise<void>((resolve) => io.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  return { endpoint, io, startSeq: rows.length };
}

describe('W75 sessionController tool-call pending-request cost contract', () => {
  it('avoids O(T * N) full-transcript Set.has scans when tool calls arrive in a large session', async () => {
    const fixture = await createToolCallFixture(800);
    const client = connect({ endpoint: fixture.endpoint, token: TOKEN });
    cleanup.push(() => client.close());

    const live = await client.sessions.get('sess-1').live({ transport: 'socket' });
    cleanup.push(() => live.close());

    await vi.waitFor(() => {
      expect(live.getSnapshot().transcript.messageIdsOldestFirst.length).toBe(802);
    });

    const socket = fixture.io;
    const setHasSpy = vi.spyOn(Set.prototype, 'has');

    const arrivalCount = 25;
    for (let i = 1; i <= arrivalCount; i += 1) {
      const seq = fixture.startSeq + i;
      const msg = makeToolCallRow(seq, `call-live-${i}`, seq);
      socket.emit('update', {
        id: `upd-${seq}`,
        seq,
        createdAt: seq,
        body: { t: 'new-message', delivery: 'full', sid: 'sess-1', message: msg },
      });
    }

    await vi.waitFor(() => {
      expect(live.getSnapshot().transcript.messageIdsOldestFirst.length).toBe(802 + arrivalCount);
    });

    expect(setHasSpy.mock.calls.length).toBeLessThan(12_000);
  }, 30_000);
});
