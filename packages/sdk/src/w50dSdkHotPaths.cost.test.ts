import { createServer, type Server as HttpServer } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExternalActionTargetV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';

import { connect } from './index.js';
import {
  doesActionSpecConsumeRequesterAccountContent,
  getPublicActionInputSchema,
  loadSdkActionSpec,
} from './actions/loadPublicActionSpec.js';
import { createSessionController } from './live/sessionController.js';
import { createSessionContentEncryption } from './live/openSessionDataKey.js';

const TOKEN = 'hap_v1_123e4567-e89b-42d3-a456-426614174000_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanups.splice(0).reverse()) {
    await close();
  }
});

describe('W50-D External SDK hot-path cost contracts', () => {
  it('reuses TextDecoder, precomputed headers, and validated bare machine targets across repeated machine-bound calls', async () => {
    const server: HttpServer = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ v: 1, actionId: 'machines.list', execution: { ok: true, result: [] } }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('TCP endpoint missing');

    const client = connect({ endpoint: `http://127.0.0.1:${address.port}`, token: TOKEN });
    cleanups.push(async () => {
      await client.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const machineClient = client.machine('machine-1');

    // Warm once so lazy modules and bare target validation settle.
    expect(await machineClient.actions.execute('machines.list', {})).toEqual([]);

    const OriginalTextDecoder = globalThis.TextDecoder;
    let decoderConstructions = 0;
    class CountingTextDecoder extends OriginalTextDecoder {
      constructor(...args: ConstructorParameters<typeof TextDecoder>) {
        super(...args);
        decoderConstructions += 1;
      }
    }
    vi.stubGlobal('TextDecoder', CountingTextDecoder);

    const targetParseSpy = vi.spyOn(ExternalActionTargetV1Schema, 'safeParse');
    const uint8SetSpy = vi.spyOn(Uint8Array.prototype, 'set');

    try {
      for (let i = 0; i < 20; i += 1) {
        expect(await machineClient.actions.execute('machines.list', {})).toEqual([]);
      }

      // BEFORE: 20 TextDecoder constructions, 20 ExternalActionTargetV1Schema.safeParse calls,
      //         40 Uint8Array.prototype.set calls (20 undici internal + 20 SDK single-chunk merges).
      // AFTER: 0 TextDecoder constructions, 0 target re-parses for cached bare machine target,
      //        <= 20 Uint8Array.prototype.set calls (0 extra single-chunk copies in SDK).
      expect(decoderConstructions).toBe(0);
      expect(targetParseSpy.mock.calls.length).toBe(0);
      expect(uint8SetSpy.mock.calls.length).toBeLessThanOrEqual(20);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('skips full Zod input parsing in doesActionSpecConsumeRequesterAccountContent when spec declares no demand hook', async () => {
    const spec = await loadSdkActionSpec('machines.list');
    expect(spec).toBeDefined();
    expect(spec!.requesterAccountContentDemandForInput).toBeUndefined();

    const inputSchema = getPublicActionInputSchema(spec!);
    const safeParseSpy = vi.spyOn(inputSchema, 'safeParse');
    for (let i = 0; i < 20; i += 1) {
      expect(doesActionSpecConsumeRequesterAccountContent(spec, {})).toBe(false);
    }
    // BEFORE: 20 redundant Zod safeParse calls whose parsed output is immediately discarded.
    // AFTER: 0 safeParse calls when requesterAccountContentDemandForInput is absent.
    expect(safeParseSpy.mock.calls.length).toBe(0);
  });

  it('overlaps initial metadata + agentState decryption and skips decrypting unchanged versions on reconnect', async () => {
    const dataKey = new Uint8Array(32).fill(21);
    const realEncryption = createSessionContentEncryption(dataKey);
    const sealedMetadata = encodeBase64(await sealSessionDataKeyBundleV0({ path: '/repo', host: 'h1' }, dataKey), 'base64');
    const sealedAgentState = encodeBase64(await sealSessionDataKeyBundleV0({ requests: {} }, dataKey), 'base64');

    let inFlightDecrypts = 0;
    let maxInFlightDecrypts = 0;
    let totalDecrypts = 0;
    let releaseFirstDecrypt!: () => void;
    let holdFirst = true;
    const firstGate = new Promise<void>((resolve) => { releaseFirstDecrypt = resolve; });

    const instrumentedEncryption = {
      encryptRaw: realEncryption.encryptRaw,
      decryptRaw: async (value: string) => {
        totalDecrypts += 1;
        inFlightDecrypts += 1;
        maxInFlightDecrypts = Math.max(maxInFlightDecrypts, inFlightDecrypts);
        try {
          if (holdFirst && totalDecrypts === 1) {
            holdFirst = false;
            setTimeout(releaseFirstDecrypt, 25);
            await firstGate;
          }
          return await realEncryption.decryptRaw(value);
        } finally {
          inFlightDecrypts -= 1;
        }
      },
    };

    let active = true;
    let cursor = 1;
    let changesReadCount = 0;
    const closeController = new AbortController();

    // Use a real local HTTP server just for Socket.IO connection refusal -> wait, we can use action or real socket.
    // Simpler: test with real Socket.IO server in-process so selected === 'socket' exercises updateSnapshot on reconnect!
    const { Server } = await import('socket.io');
    const httpServer = createServer((_req, res) => { res.statusCode = 404; res.end(); });
    const io = new Server(httpServer, { path: '/v1/updates/' });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const addr = httpServer.address();
    if (!addr || typeof addr === 'string') throw new Error('TCP endpoint missing');
    cleanups.push(async () => {
      closeController.abort();
      await new Promise<void>((resolve) => io.close(() => resolve()));
    });

    const controllerPromise = createSessionController({
      endpoint: `http://127.0.0.1:${addr.port}`,
      token: TOKEN,
      sessionId: 'session-1',
      hasContentCredential: true,
      read: async (path) => {
        if (path === '/v2/cursor') return { cursor, changesFloor: 0 };
        if (path.startsWith('/v2/changes')) {
          changesReadCount += 1;
          // First connect: report a session change (active flipped) with SAME metadataVersion & agentStateVersion!
          if (changesReadCount === 1) {
            active = false;
            cursor = 2;
            return {
              changes: [{ cursor: 2, changedAt: 200, kind: 'session', entityId: 'session-1', hint: {} }],
              nextCursor: 2,
            };
          }
          return { changes: [], nextCursor: cursor };
        }
        if (path.startsWith('/v1/sessions/session-1/messages')) {
          return { messages: [], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null };
        }
        if (path.startsWith('/v2/sessions/session-1')) {
          return {
            session: {
              id: 'session-1',
              encryptionMode: 'e2ee',
              active,
              archivedAt: null,
              latestTurnId: null,
              latestTurnStatus: null,
              seq: 0,
              createdAt: 1,
              updatedAt: 2,
              activeAt: 2,
              dataEncryptionKey: 'unused-mocked-openContent',
              metadata: sealedMetadata,
              metadataVersion: 1,
              agentState: sealedAgentState,
              agentStateVersion: 1,
              effectiveAccess: {
                v: 1, level: 'owner', sources: [{ kind: 'owner' }],
                capabilities: {
                  readTranscript: true, submitAgentInput: true, editSessionRecords: true, approveRuntimePermissions: true,
                  manageAccess: true, managePermissionDelegation: true, managePublicLink: true, archiveSession: true,
                  renameSession: true, assignResponsibility: true, stopSession: true, deleteSession: true,
                },
              },
            },
          };
        }
        throw new Error(`Unexpected path: ${path}`);
      },
      execute: async () => ({ ok: true }) as never,
      release: async () => undefined,
      openContent: async () => ({
        context: { mode: 'e2ee', encryption: instrumentedEncryption },
        dispose: () => undefined,
      }),
      closeSignal: closeController.signal,
      registerCloseCleanup: () => () => undefined,
    });

    const controller = await controllerPromise;
    cleanups.push(() => controller.close());

    // Wait briefly for initial beforeConnect change-feed refresh to run updateSnapshot #2 (same versions 1 & 1).
    await new Promise((resolve) => setTimeout(resolve, 100));

    // BEFORE:
    //   - Bootstrap decrypted metadata then agentState sequentially (maxInFlightDecrypts === 1).
    //   - Second updateSnapshot (changes.changed === true, same metadataVersion=1 & agentStateVersion=1)
    //     decrypted BOTH fields again (totalDecrypts === 4)!
    // AFTER:
    //   - Bootstrap decrypts metadata & agentState concurrently (maxInFlightDecrypts === 2).
    //   - Second updateSnapshot skips unchanged versions (totalDecrypts === 2)!
    expect(maxInFlightDecrypts).toBe(2);
    expect(totalDecrypts).toBe(2);
  }, 30_000);
});
