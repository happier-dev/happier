import { createServer, type Server as HttpServer } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Server, type Socket } from 'socket.io';
import { formatAccountApiTokenCredentialV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import * as base64Mod from '@happier-dev/protocol/crypto/base64';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { SessionMessageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { rawRecordSchema } from '@happier-dev/session-core/raw';
import type { AgentState } from '@happier-dev/session-core/state/agentState';

import { createClientCredential } from './clientCredential.js';
import { connect } from './index.js';

const TOKEN_ID = '123e4567-e89b-42d3-a456-426614174000';
const BEARER = `hap_v1_${TOKEN_ID}_${encodeBase64(new Uint8Array(32).fill(9), 'base64url')}`;

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanups.splice(0).reverse()) {
    await close();
  }
});

describe('W66-PKGS-SDK-MCP-P5 External SDK cost contracts', () => {
  it('memoizes rotatedContentKeyFingerprint across repeated calls for an immutable X-Wing credential', async () => {
    const contentRoot = new Uint8Array(32).fill(28);
    const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
    const accountXWingPublicKey = encodeBase64(recipient.publicKey, 'base64url');
    const token = formatAccountApiTokenCredentialV1({
      bearer: BEARER,
      wrappingSecret: encodeBase64(new Uint8Array(32).fill(7), 'base64url'),
      serverIdentityId: 'srv_sdk',
      accountId: 'account-1',
      contentPublicKey: 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9/AsrhtHHw=',
      accountXWingPublicKey,
    });
    const credential = createClientCredential(token);
    cleanups.push(async () => credential.dispose());
    expect(credential.encryption).toBeDefined();

    // Warm once so dynamic import settles
    const first = await credential.encryption!.rotatedContentKeyFingerprint();
    expect(typeof first).toBe('string');
    expect(first!.length).toBeGreaterThan(0);

    const decodeSpy = vi.spyOn(base64Mod, 'decodeBase64');
    const results: Array<string | undefined> = [];
    for (let i = 0; i < 20; i += 1) {
      results.push(await credential.encryption!.rotatedContentKeyFingerprint());
    }
    expect(results.every((value) => value === first)).toBe(true);
    // BEFORE: 20 redundant decodeBase64(1216B) + SHA-256 hashes per credential.
    // AFTER: 0 repeated base64 decodes (memoized immutable promise).
    expect(decodeSpy.mock.calls.length).toBe(0);
  });

  it('avoids redundant rawRecordSchema.safeParse on non-stream-segment rows carrying localId in sessionController', async () => {
    const rowCount = 40;
    const rows = Array.from({ length: rowCount }, (_, idx) => {
      const seq = idx + 1;
      const content = {
        t: 'plain' as const,
        v: rawRecordSchema.parse({ role: 'user', content: { type: 'text', text: `hello-${seq}` } }),
      };
      return {
        ...SessionMessageV1Schema.parse({
          id: `msg-${seq}`,
          seq,
          localId: `local-${seq}`,
          sidechainId: null,
          messageRole: 'user',
          createdAt: seq,
          updatedAt: seq,
          content,
        }),
        content,
      };
    });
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
      if (req.method === 'GET' && url.pathname === '/v2/sessions/sess-w66') {
        return json(200, {
          session: {
            id: 'sess-w66',
            seq: rows.length,
            createdAt: 1,
            updatedAt: 1,
            active: true,
            activeAt: 1,
            archivedAt: null,
            latestTurnId: null,
            latestTurnStatus: null,
            encryptionMode: 'plain',
            metadata: JSON.stringify({ path: '/tmp/w66', host: 'test' }),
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
      if (req.method === 'GET' && url.pathname === '/v1/sessions/sess-w66/messages') {
        const afterSeq = Number(url.searchParams.get('afterSeq') ?? '0');
        return json(200, { messages: rows.filter((r) => r.seq > afterSeq), hasMore: false, nextBeforeSeq: null, nextAfterSeq: null });
      }
      return json(404, { error: 'not_found' });
    });
    const io = new Server(server, { path: '/v1/updates/' });
    io.on('connection', (socket) => { sockets.push(socket); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('TCP endpoint missing');

    const client = connect({ endpoint: `http://127.0.0.1:${address.port}`, token: BEARER });
    cleanups.push(async () => {
      await client.close();
      for (const s of sockets) s.disconnect(true);
      await new Promise<void>((resolve) => io.close(() => resolve()));
      if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const safeParseSpy = vi.spyOn(rawRecordSchema, 'safeParse');
    const controller = await client.sessions.get('sess-w66').live({ transport: 'socket' });
    cleanups.push(async () => { await controller.close(); });

    await vi.waitFor(() => {
      expect(controller.getSnapshot().history.loading).toBe(false);
      expect(controller.getSnapshot().transcript.messageIdsOldestFirst.length).toBe(rowCount);
    });

    // BEFORE: 2 * rowCount = 80 rawRecordSchema.safeParse calls (normalizeRawMessageInSequence + redundant applyRows parse).
    // AFTER: <= rowCount = 40 (0 redundant parses in sessionController applyRows for non-stream-segment rows).
    expect(safeParseSpy.mock.calls.length).toBeLessThanOrEqual(rowCount);
  }, 20_000);
});
