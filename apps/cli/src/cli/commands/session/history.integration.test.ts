import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { Server as SocketServer } from 'socket.io';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { createAccountEncryptionCurrentnessFixture, createCompactSessionListQueryResponseFixture, createCurrentSessionProjectionRecordFixture, createSessionNotificationContextFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { SessionLookupByTagsResponseV2Schema } from '@happier-dev/protocol/sessions/control/contract';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { prepareAccountSettingsV2Content } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { OLDER_HOME_CODE, OLDER_HOME_MESSAGE } from '@/features/serverFeaturesClient';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';

import {
  deriveBoxPublicKeyFromSeed,
  sealEncryptedDataKeyEnvelopeV1,
} from '@happier-dev/protocol';

describe('happier session history (integration)', () => {
  const memberToken = 'team_recipient';
  const memberMachineKey = new Uint8Array(32).fill(11);
  const memberPublicKey = deriveBoxPublicKeyFromSeed(memberMachineKey);
  const sessionId = 'sess_integration_history_123';
  const envKeys = ['HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_HOME_DIR'] as const;
  let envScope = createEnvKeyScope(envKeys);
  let server: Server | null = null;
  let happyHomeDir = '';
  let currentnessHttpStatus = 200;
  let olderHome = false;
  let homeAway = false;
  let gatewayRequests = 0;
  let followOutage: 'typed-target' | 'closed-connection' | 'inactive-session' | null;
  let followCursors: string[];
  let transcriptSocket: SocketServer;
  let finishStreamedRow: (() => void) | null;
  let loseStreamedAnswerHost: (() => void) | null;
  let streamedFollow: boolean;
  let partialRowRead: PromiseWithResolvers<void>;

  beforeEach(async () => {
    currentnessHttpStatus = 200;
    olderHome = false;
    homeAway = false;
    gatewayRequests = 0;
    followOutage = null;
    followCursors = [];
    finishStreamedRow = null;
    loseStreamedAnswerHost = null;
    streamedFollow = false;
    partialRowRead = Promise.withResolvers<void>();
    happyHomeDir = await createTempDir('happier-cli-session-history-');

    const dek = new Uint8Array(32).fill(3);
    const machineKeySeed = new Uint8Array(32).fill(8);
    const recipientPublicKey = deriveBoxPublicKeyFromSeed(machineKeySeed);
    const settingsContent = prepareAccountSettingsV2Content({
      credentials: {
        token: 'token_test',
        encryption: { type: 'dataKey', publicKey: recipientPublicKey, machineKey: machineKeySeed },
      },
      raw: {},
      envelopeKind: 'encrypted',
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
    });
    const envelope = sealEncryptedDataKeyEnvelopeV1({
      purpose: 'session',
      suite: 'legacy',
      dataKey: dek,
      recipientPublicKey,
      randomBytes: (length) => new Uint8Array(length).fill(5),
    });

    const { encodeBase64: encodeBase64Session, encryptWithDataKey } = await import('@/api/encryption');
    const metadataCiphertext = encodeBase64Session(
      encryptWithDataKey(
        {
          path: '/tmp/happier-session-control-integration',
          flavor: 'claude',
        },
        dek,
      ),
      'base64',
    );
    const dataEncryptionKeyBase64 = encodeBase64Session(envelope, 'base64');

    const msg1Ciphertext = encodeBase64Session(
      encryptWithDataKey(
        {
          role: 'agent',
          content: { type: 'text', text: 'hello' },
          meta: {
            happier: {
              kind: 'review_findings.v1',
              payload: { findings: [{ id: 'f1', title: 't', severity: 'warning' }] },
            },
          },
        },
        dek,
      ),
      'base64',
    );

    const memoryArtifactCiphertext = encodeBase64Session(
      encryptWithDataKey(
        {
          role: 'agent',
          content: { type: 'text', text: 'should stay hidden' },
          meta: {
            happier: {
              kind: 'session_synopsis.v1',
              payload: { v: 1, seqTo: 2, updatedAtMs: 3, synopsis: 'Cached summary' },
            },
          },
        },
        dek,
      ),
      'base64',
    );

    const acpMessageCiphertext = encodeBase64Session(
      encryptWithDataKey(
        {
          role: 'agent',
          content: {
            type: 'acp',
            agentId: 'opencode',
            data: {
              type: 'message',
              message: 'provider compact text',
            },
          },
        },
        dek,
      ),
      'base64',
    );

    const acpTextCiphertext = encodeBase64Session(
      encryptWithDataKey(
        {
          role: 'agent',
          content: {
            type: 'acp',
            agentId: 'agent',
            data: {
              type: 'text',
              text: 'CODEX_LUNA_LOW_READY',
            },
          },
        },
        dek,
      ),
      'base64',
    );

    const sessionRow = createSessionRecordFixture({
      ...createSessionNotificationContextFixture(sessionId),
      id: sessionId,
      seq: 1,
      createdAt: 1,
      updatedAt: 2,
      active: false,
      activeAt: 0,
      archivedAt: null,
      metadata: metadataCiphertext,
      metadataVersion: 0,
      agentState: null,
      agentStateVersion: 0,
      pendingCount: 0,
      pendingVersion: 0,
      dataEncryptionKey: dataEncryptionKeyBase64,
      share: null,
    });
    const sessionListResponse = createCompactSessionListQueryResponseFixture({
      sessions: [sessionRow], nextCursor: null, hasNext: false,
      attentionNextCursor: null, attentionHasNext: false,
    });

    const teamSession = createCurrentSessionProjectionRecordFixture({
      ...sessionRow,
      encryptionMode: 'e2ee',
      metadataLayoutVersion: 1,
      share: undefined,
      dataEncryptionKey: encodeBase64Session(sealEncryptedDataKeyEnvelopeV1({
        purpose: 'session',
        suite: 'legacy',
        dataKey: dek,
        recipientPublicKey: memberPublicKey,
        randomBytes: length => new Uint8Array(length).fill(12),
      }), 'base64'),
      effectiveAccess: {
        v: 1, level: 'edit', sources: [{ kind: 'team', teamId: 'team', requiredByTeamPolicy: false }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: false,
          grants: [{ accessLevel: 'edit', canApprovePermissions: false }] }),
      },
    });

    let segmentComplete = false;
    const hostLostIssue = {
      v: 1, scope: 'primary_session', status: 'failed', source: 'stream_error',
      code: 'session_host_lost', occurredAt: 8,
    };
    const acceptedTurn = {
      v: 1, turnId: 'native-turn-1', startedAt: 5, transcriptAnchors: { startUserMessageSeq: 5, userMessageSeqs: [5] },
    };
    let hostLost = false;
    const streamedRow = () => ({
      id: 'streamed-answer', localId: 'segment-6', seq: 6, createdAt: 6, updatedAt: segmentComplete ? 7 : 6,
      content: { t: 'encrypted' as const, c: encodeBase64Session(encryptWithDataKey({
        role: 'agent',
        content: { type: 'text', text: segmentComplete ? 'First piece and the complete answer' : 'GUESTBED piece one.' },
        meta: { happierStreamSegmentV1: {
          v: 1, segmentKind: 'assistant', segmentLocalId: 'segment-6',
          segmentState: segmentComplete ? 'complete' : 'streaming',
        } },
      }, dek), 'base64') },
    });
    finishStreamedRow = () => {
      segmentComplete = true;
      transcriptSocket.emit('update', UpdateContainerSchema.parse({
        id: 'streamed-answer-revision', seq: 1, createdAt: 7,
        body: { t: 'message-updated', sid: sessionId, delivery: 'full', message: streamedRow() },
      }));
    };
    loseStreamedAnswerHost = () => {
      hostLost = true;
      transcriptSocket.emit('update', UpdateContainerSchema.parse({
        id: 'streamed-answer-host-exit', seq: 2, createdAt: 8,
        body: { t: 'update-session', id: sessionId, active: false, latestTurnId: acceptedTurn.turnId,
          latestTurnStatus: 'failed', latestTurnStatusObservedAt: 8, lastRuntimeIssue: hostLostIssue },
      }));
    };
    const pushTranscriptChange = (sequence: number) => {
      transcriptSocket.emit('update', UpdateContainerSchema.parse({
        id: `transcript-change-${sequence}`, seq: sequence, createdAt: sequence,
        body: { t: 'update-session', id: sessionId, ...(sequence === 6 && followOutage === 'inactive-session' ? { active: false } : {}) },
      }));
    };
    server = createServer((req, res) => {
      if (homeAway) {
        gatewayRequests += 1;
        res.writeHead(502).end('Bad Gateway');
        return;
      }
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
      const teamMember = req.headers.authorization === `Bearer ${memberToken}`;
      if (req.method === 'GET' && url.pathname === '/v2/account/settings' && (followOutage || streamedFollow)) {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ content: settingsContent, version: 1 }));
        return;
      }
      if (olderHome && req.method === 'GET' && url.pathname === '/v1/features') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_older_home' } },
        }));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/features/authenticated' && teamMember) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ features: { sharing: { session: { enabled: true } } }, capabilities: {} }));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v2/sessions/lookup-by-tags') {
        req.resume();
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(SessionLookupByTagsResponseV2Schema.parse({ sessions: [] })));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/account/encryption/currentness') {
        if (currentnessHttpStatus !== 200) {
          res.writeHead(currentnessHttpStatus).end();
          return;
        }
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' })));
        return;
      }
      if (req.method === 'GET' && url.pathname === `/v2/sessions`) {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify(teamMember ? { ...sessionListResponse, sessions: [] } : sessionListResponse),
        );
        return;
      }
      if (req.method === 'GET' && url.pathname === `/v2/sessions/archived`) {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(createCompactSessionListQueryResponseFixture({ sessions: [], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false })));
        return;
      }
      if (req.method === 'GET' && url.pathname === `/v2/sessions/${sessionId}`) {
        if (olderHome) {
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(sessionRow));
          return;
        }
        if (teamMember && url.searchParams.get('accessProjectionVersion') !== '1') {
          res.statusCode = 404;
          res.end();
          return;
        }
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            session: teamMember ? teamSession : streamedFollow ? { ...sessionRow, active: true } : followOutage
              ? { ...sessionRow, active: followOutage !== 'inactive-session' || !followCursors.includes('6') }
              : sessionRow,
          }),
        );
        return;
      }

      if (req.method === 'GET' && url.pathname === `/v1/sessions/${sessionId}/turns` && streamedFollow) {
        const turn = hostLost
          ? { ...acceptedTurn, status: 'failed', updatedAt: 8, terminalAt: 8, lastRuntimeIssue: hostLostIssue }
          : { ...acceptedTurn, status: 'in_progress', updatedAt: 5 };
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ v: 1, sessionId, updatedAt: turn.updatedAt, turns: [turn] }));
        return;
      }

      if (req.method === 'GET' && url.pathname === `/v1/sessions/${sessionId}/messages`) {
        if (streamedFollow) {
          const after = url.searchParams.get('afterSeq');
          const exact = url.searchParams.get('messageId');
          if (exact === 'streamed-answer') res.once('finish', partialRowRead.resolve);
          if (after === null && exact === null) res.once('finish', () => pushTranscriptChange(5));
          const messages = exact === 'streamed-answer' || after === '5' ? [streamedRow()]
            : after === null && exact === null ? [{
              id: 'before-follow', seq: 5, createdAt: 5, content: { t: 'encrypted', c: acpTextCiphertext },
            }] : [];
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
            messages, hasMore: false, nextBeforeSeq: null,
            nextAfterSeq: exact === null ? messages.at(-1)?.seq ?? null : null,
          }));
          return;
        }
        if (followOutage) {
          const cursor = url.searchParams.get('afterSeq') ?? 'tail';
          followCursors.push(cursor);
          if (cursor === '6' && followCursors.filter(value => value === cursor).length === 1) {
            if (followOutage === 'typed-target') {
              res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'target_unavailable' }));
            } else if (followOutage === 'closed-connection') {
              res.destroy();
            } else {
              res.writeHead(502).end('Bad Gateway');
            }
            return;
          }
          const seq = cursor === 'tail' ? 5 : cursor === '5' ? 6 : cursor === '6' ? 7 : null;
          if (seq === 5 || seq === 6) res.once('finish', () => pushTranscriptChange(seq));
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
            messages: seq === null ? [] : [{
              id: `follow-${seq}`, seq, createdAt: seq,
              content: { t: 'encrypted', c: seq === 6 ? acpMessageCiphertext : acpTextCiphertext },
            }],
            hasMore: false,
            nextBeforeSeq: null,
            nextAfterSeq: seq,
          }));
          return;
        }
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify(SessionMessagesPageV1Schema.parse({
            messages: [
              {
                id: 'message-2',
                seq: 2,
                createdAt: 1690000000000,
                content: { t: 'encrypted', c: memoryArtifactCiphertext },
              },
              {
                id: 'message-3',
                seq: 3,
                createdAt: 1700000000000,
                content: { t: 'encrypted', c: msg1Ciphertext },
              },
              {
                id: 'message-4',
                seq: 4,
                createdAt: 1700000001000,
                content: { t: 'encrypted', c: acpMessageCiphertext },
              },
              {
                id: 'message-5',
                seq: 5,
                createdAt: 1700000002000,
                content: { t: 'encrypted', c: acpTextCiphertext },
              },
            ],
            hasMore: false,
            nextBeforeSeq: null,
            nextAfterSeq: null,
          })),
        );
        return;
      }

      res.statusCode = 404;
      res.end();
    });

    transcriptSocket = new SocketServer(server, { path: '/v1/updates/' });
    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to resolve session control integration test server address');
    }
    process.env.HAPPIER_SERVER_URL = `http://127.0.0.1:${address.port}`;
    process.env.HAPPIER_WEBAPP_URL = 'http://127.0.0.1:3000';
    process.env.HAPPIER_HOME_DIR = happyHomeDir;

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        transcriptSocket.close((error) => (error ? reject(error) : resolve()));
      });
    }
    server = null;
    if (happyHomeDir) {
      await removeTempDir(happyHomeDir);
      happyHomeDir = '';
    }

    envScope.restore();
    envScope = createEnvKeyScope(envKeys);

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
  });

  it.each([
    { command: 'list', args: ['list'] },
    { command: 'history', args: ['history', sessionId] },
  ])('shows the shared refusal for an older Home on session $command', async ({ args }) => {
    olderHome = true;
    currentnessHttpStatus = 404;
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand([...args, '--json'], {
        readCredentialsFn: async () => ({ token: 'token_test', encryption: null }),
      });
      expect(output.json()).toMatchObject({
        ok: false,
        error: { code: OLDER_HOME_CODE, message: OLDER_HOME_MESSAGE },
      });
    } finally {
      output.restore();
    }
  });

  it.each([
    ['compact', 'completed'], ['jsonl', 'completed'], ['compact', 'host lost'], ['jsonl', 'host lost'],
  ] as const)('prints one %s streamed answer when the turn is %s', async (format, outcome) => {
    streamedFollow = true;
    const { handleSessionCommand } = await import('./index');
    const controller = new AbortController();
    onTestFinished(() => controller.abort());
    const output = captureConsoleJsonOutput();
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const previousExitCode = process.exitCode;
    const follow = handleSessionCommand(['history', sessionId, '--follow', ...(format === 'jsonl' ? ['--jsonl'] : [])], {
      signal: controller.signal,
      readCredentialsFn: async () => {
        const machineKey = new Uint8Array(32).fill(8);
        return { token: 'token_test', credentialProvenance: 'stored_session', encryption: {
          type: 'dataKey', machineKey, publicKey: deriveBoxPublicKeyFromSeed(machineKey),
        } };
      },
    });
    try {
      await Promise.race([partialRowRead.promise, follow.then(() => {
        throw new Error('History follow ended before it read the partial row');
      })]);
      expect([...output.logs]).toEqual([]);
      const expectedText = outcome === 'completed' ? 'First piece and the complete answer' : 'GUESTBED piece one.';
      if (outcome === 'completed') finishStreamedRow?.();
      else loseStreamedAnswerHost?.();
      await expect.poll(() => output.logs.filter(line => line.includes(expectedText)), { timeout: 3_000 }).toHaveLength(1);
      if (outcome === 'host lost') {
        await expect.poll(() => output.logs.filter(line => line.includes('the session stopped unexpectedly'))).toHaveLength(1);
        expect(output.logs.at(0)).toContain(expectedText);
        expect(output.logs.at(1)).toContain('the session stopped unexpectedly');
        if (format === 'jsonl') expect(JSON.parse(output.logs[1]!)).toMatchObject({ runtimeIssueV1: { code: 'session_host_lost' } });
      }
      controller.abort();
      await follow;
      expect(output.logs.filter(line => line.includes(expectedText))).toHaveLength(1);
      if (format === 'jsonl') expect(JSON.parse(output.logs[0]!)).toMatchObject({
        seq: 6, text: expectedText,
      });
    } finally {
      controller.abort();
      await follow.catch(() => undefined);
      process.exitCode = previousExitCode;
      stderr.mockRestore();
      output.restore();
    }
  });

  it.each(['typed-target', 'closed-connection', 'inactive-session'] as const)(
    'follows through a Home outage and %s using the last visible sequence',
    async (outage) => {
      followOutage = outage;
      const { handleSessionCommand } = await import('./index');
      const controller = new AbortController();
      const output = captureConsoleJsonOutput();
      const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
      const previousExitCode = process.exitCode;
      const follow = handleSessionCommand(['history', sessionId, '--follow', '--jsonl'], {
        signal: controller.signal,
        readCredentialsFn: async () => ({
          token: 'token_test',
          credentialProvenance: 'stored_session',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(8)),
            machineKey: new Uint8Array(32).fill(8),
          },
        }),
      });
      void follow.catch(() => undefined);
      try {
        await expect.poll(() => output.logs.some(line => line.includes('CODEX_LUNA_LOW_READY')), { timeout: 4_000 }).toBe(true);
        controller.abort();
        await follow;
        const lines = output.logs.map((line) => JSON.parse(line));
        expect(lines, JSON.stringify({ cursors: followCursors, stderr: stderr.mock.calls })).toEqual([
          expect.objectContaining({ seq: 6, text: 'provider compact text' }),
          expect.objectContaining({ seq: 7, text: 'CODEX_LUNA_LOW_READY' }),
          expect.objectContaining({ error: { code: 'cancelled' } }),
        ]);
        expect(followCursors).toEqual(['tail', '5', '6', '6']);
        expect(stderr.mock.calls.map(([line]) => line)).toEqual([
          expect.stringMatching(/waiting.*Home/i), expect.stringMatching(/Home.*back/i),
        ]);
      } finally {
        controller.abort();
        await follow.catch(() => undefined);
        process.exitCode = previousExitCode;
        stderr.mockRestore();
        output.restore();
      }
    },
  );

  it.each(['abort', 'sign-in refusal'] as const)('ends an encrypted Home outage wait on %s', async (ending) => {
    const { handleSessionCommand } = await import('./index');
    homeAway = true;
    const controller = new AbortController();
    const previousExitCode = process.exitCode;
    let gatewayRequestsAtAbort = 0;
    const stderr = vi.spyOn(console, 'error').mockImplementation((message) => {
      if (typeof message === 'string' && /waiting.*Home/i.test(message)) {
        if (ending === 'abort') {
          gatewayRequestsAtAbort = gatewayRequests;
          controller.abort();
        } else {
          homeAway = false;
          currentnessHttpStatus = 401;
        }
      }
    });
    try {
      const follow = handleSessionCommand(['history', sessionId, '--follow'], {
        signal: controller.signal,
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(8)),
            machineKey: new Uint8Array(32).fill(8),
          },
        }),
      });
      if (ending === 'abort') {
        await follow;
        expect(process.exitCode).toBe(1);
        expect(gatewayRequestsAtAbort).toBeGreaterThan(0);
        expect(gatewayRequests).toBe(gatewayRequestsAtAbort);
      } else {
        await expect(follow).rejects.toMatchObject({ actionFailure: { errorCode: 'not_authenticated' } });
      }
      expect(stderr.mock.calls.map(([line]) => line)).toEqual([
        expect.stringMatching(/waiting.*Home/i),
        ...(ending === 'abort' ? [expect.stringMatching(/interrupted/i)] : []),
      ]);
    } finally {
      process.exitCode = previousExitCode;
      stderr.mockRestore();
    }
  });

  it('returns compact history with structuredKind hints', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(
        ['history', 'sess_integration_history_123', '--limit', '10', '--json'],
        {
          readCredentialsFn: async () => ({
            token: 'token_test',
            encryption: {
              type: 'dataKey',
              publicKey: deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(8)),
              machineKey: new Uint8Array(32).fill(8),
            },
          }),
        },
      );
      const parsedDefault = output.json();
      expect(parsedDefault.v).toBe(1);
      expect(parsedDefault.ok, JSON.stringify(parsedDefault)).toBe(true);
      expect(parsedDefault.kind).toBe('session_history');
      expect(parsedDefault.data?.format).toBe('compact');
      expect(parsedDefault.data?.sessionId).toBe('sess_integration_history_123');
      expect(parsedDefault.data?.messages?.some((message: any) => message.text === 'should stay hidden')).toBe(false);
      const structuredMessage = parsedDefault.data?.messages?.find((message: any) => message.structuredKind === 'review_findings.v1');
      expect(structuredMessage).toEqual(expect.objectContaining({
        role: 'agent',
        kind: 'text',
        text: 'hello',
      }));
    } finally {
      output.restore();
    }
  });

  it('returns compact text for provider ACP message rows', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(
        ['history', 'sess_integration_history_123', '--limit', '10', '--json'],
        {
          readCredentialsFn: async () => ({
            token: 'token_test',
            encryption: {
              type: 'dataKey',
              publicKey: deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(8)),
              machineKey: new Uint8Array(32).fill(8),
            },
          }),
        },
      );
      const parsed = output.json();
      expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
      expect(parsed.kind).toBe('session_history');
      const acpMessage = parsed.data?.messages?.find((message: any) => message.kind === 'acp');
      expect(acpMessage).toEqual(expect.objectContaining({
        role: 'agent',
        kind: 'acp',
        text: 'provider compact text',
      }));
    } finally {
      output.restore();
    }
  });

  it('returns compact semantic text for current native ACP text rows', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(
        ['history', 'sess_integration_history_123', '--limit', '10', '--format', 'compact', '--json'],
        {
          readCredentialsFn: async () => ({
            token: 'token_test',
            encryption: {
              type: 'dataKey',
              publicKey: deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(8)),
              machineKey: new Uint8Array(32).fill(8),
            },
          }),
        },
      );
      const parsed = output.json();
      expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
      const acpText = parsed.data?.messages?.find(
        (message: any) => message.text === 'CODEX_LUNA_LOW_READY',
      );
      expect(acpText).toEqual(expect.objectContaining({
        seq: 5,
        role: 'agent',
        kind: 'acp',
        text: 'CODEX_LUNA_LOW_READY',
      }));
    } finally {
      output.restore();
    }
  });

  it('skips memory artifact transcript rows in raw history output', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(
        ['history', 'sess_integration_history_123', '--limit', '10', '--format', 'raw', '--include-meta', '--json'],
        {
          readCredentialsFn: async () => ({
            token: 'token_test',
            encryption: {
              type: 'dataKey',
              publicKey: deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(8)),
              machineKey: new Uint8Array(32).fill(8),
            },
          }),
        },
      );
      const parsed = output.json();
      expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
      expect(parsed.kind).toBe('session_history');
      expect(parsed.data?.format).toBe('raw');
      expect(parsed.data?.messages?.some((message: any) => message.raw?.content?.text === 'should stay hidden')).toBe(false);
      const structuredMessage = parsed.data?.messages?.find((message: any) => message.raw?.meta?.happier?.kind === 'review_findings.v1');
      expect(structuredMessage).toEqual(expect.objectContaining({
        role: 'agent',
      }));
      const acpText = parsed.data?.messages?.find(
        (message: any) => message.raw?.content?.data?.type === 'text',
      );
      expect(acpText).toEqual(expect.objectContaining({
        seq: 5,
        role: 'agent',
        raw: expect.objectContaining({
          content: expect.objectContaining({
            data: {
              type: 'text',
              text: 'CODEX_LUNA_LOW_READY',
            },
          }),
        }),
      }));
    } finally {
      output.restore();
    }
  });

  it('decrypts history when a Team grant is the only Session access', async () => {
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['history', sessionId, '--limit', '10', '--json'], {
        readCredentialsFn: async () => ({
          token: memberToken,
          encryption: { type: 'dataKey', machineKey: memberMachineKey, publicKey: memberPublicKey },
        }),
      });
      const parsed = output.json();
      expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
      expect(parsed.data?.messages).toContainEqual(expect.objectContaining({
        seq: 5, role: 'agent', text: 'CODEX_LUNA_LOW_READY',
      }));
    } finally {
      output.restore();
    }
  });

  it('accepts <session-id-or-prefix>', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(
        ['history', 'sess_inte', '--limit', '10', '--json'],
        {
          readCredentialsFn: async () => ({
            token: 'token_test',
            encryption: {
              type: 'dataKey',
              publicKey: deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(8)),
              machineKey: new Uint8Array(32).fill(8),
            },
          }),
        },
      );
      const parsed = output.json();
      expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
      expect(parsed.kind).toBe('session_history');
      expect(parsed.data?.sessionId).toBe('sess_integration_history_123');
    } finally {
      output.restore();
    }
  });
});

describe('happier session history (plaintext integration)', () => {
  const envKeys = ['HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_HOME_DIR'] as const;
  let envScope = createEnvKeyScope(envKeys);
  let server: Server | null = null;
  let happyHomeDir = '';
  const sessionId = 'sess_integration_history_plain_123';
  const childId = 'c1234567890123456789012345';
  let publishedRollback = false;
  let parentUnavailable = false;

  beforeEach(async () => {
    happyHomeDir = await createTempDir('happier-cli-session-history-plain-');

    const metadataPlaintext = JSON.stringify({
      path: '/tmp/happier-session-control-integration',
      flavor: 'claude',
    });

    const sessionRow = createSessionRecordFixture({
      ...createSessionNotificationContextFixture(sessionId),
      id: sessionId,
      seq: 1,
      createdAt: 1,
      updatedAt: 2,
      active: false,
      activeAt: 0,
      archivedAt: null,
      encryptionMode: 'plain',
      metadata: metadataPlaintext,
      metadataVersion: 0,
      agentState: null,
      agentStateVersion: 0,
      pendingCount: 0,
      pendingVersion: 0,
      dataEncryptionKey: null,
      share: null,
    });
    const childRow = {
      ...sessionRow,
      id: childId,
      seq: 1,
      metadata: JSON.stringify({
        ...JSON.parse(metadataPlaintext),
        forkV1: { v: 1, parentSessionId: sessionId, parentCutoffSeqInclusive: 3, createdAtMs: 1700000000500, strategy: 'native' },
      }),
    };
    const sessionListResponse = createCompactSessionListQueryResponseFixture({
      sessions: [sessionRow], nextCursor: null, hasNext: false,
      attentionNextCursor: null, attentionHasNext: false,
    });

    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
      if (req.method === 'POST' && url.pathname === '/v2/sessions/lookup-by-tags') {
        req.resume();
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(SessionLookupByTagsResponseV2Schema.parse({ sessions: [] })));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/account/encryption/currentness') {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' })));
        return;
      }
      if (req.method === 'GET' && url.pathname === `/v2/sessions`) {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify(sessionListResponse),
        );
        return;
      }
      if (req.method === 'GET' && url.pathname === `/v2/sessions/${sessionId}`) {
        if (parentUnavailable) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            session: publishedRollback ? {
              ...sessionRow,
              metadata: JSON.stringify({
                ...JSON.parse(metadataPlaintext),
                sessionRollbackRangesV1: {
                  v: 1, updatedAt: 1700000001500,
                  ranges: [{ startSeqInclusive: 4, endSeqInclusive: 4, rolledBackAt: 1700000001500,
                    target: { type: 'before_user_message', userMessageSeq: 4 } }],
                },
              }),
            } : sessionRow,
          }),
        );
        return;
      }

      if (req.method === 'GET' && url.pathname === `/v2/sessions/${childId}`) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ session: childRow }));
        return;
      }
      if (req.method === 'GET' && url.pathname === `/v1/sessions/${childId}/messages`) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(SessionMessagesPageV1Schema.parse({
          messages: [{
            id: 'child-message-1', seq: 1, createdAt: 1700000002000,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Child continuation' } } },
          }],
          hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
        })));
        return;
      }

      if (req.method === 'GET' && url.pathname === `/v1/sessions/${sessionId}/messages`) {
        const beforeSeq = url.searchParams.get('beforeSeq');
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify(SessionMessagesPageV1Schema.parse({
            messages: [
              {
                id: 'message-3',
                seq: 3,
                createdAt: 1700000000000,
                content: {
                  t: 'plain',
                  v: {
                    role: 'agent',
                    content: { type: 'text', text: 'hello' },
                    meta: {
                      happier: {
                        kind: 'review_findings.v1',
                        payload: { findings: [{ id: 'f1', title: 't', severity: 'warning' }] },
                      },
                    },
                  },
                },
              },
              {
                id: 'message-4',
                seq: 4,
                createdAt: 1700000001000,
                content: {
                  t: 'plain',
                  v: {
                    role: 'agent',
                    content: {
                      type: 'acp',
                      agentId: 'agent',
                      data: {
                        type: 'text',
                        text: 'PLAINTEXT_NATIVE_READY',
                      },
                    },
                  },
                },
              },
            ].filter(({ seq }) => beforeSeq === null || seq < Number(beforeSeq)),
            hasMore: false,
            nextBeforeSeq: null,
            nextAfterSeq: null,
          })),
        );
        return;
      }

      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to resolve session control integration test server address');
    }
    process.env.HAPPIER_SERVER_URL = `http://127.0.0.1:${address.port}`;
    process.env.HAPPIER_WEBAPP_URL = 'http://127.0.0.1:3000';
    process.env.HAPPIER_HOME_DIR = happyHomeDir;

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => (error ? reject(error) : resolve()));
      });
    }
    server = null;
    if (happyHomeDir) {
      await removeTempDir(happyHomeDir);
      happyHomeDir = '';
    }

    envScope.restore();
    envScope = createEnvKeyScope(envKeys);

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
  });

  it('shows the retained conversation when reopening after rollback', async () => {
    publishedRollback = true;
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['history', sessionId, '--limit', '10', '--json'], {
        readCredentialsFn: async () => ({ token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } }),
      });
      const result = output.json();
      expect(result.ok, JSON.stringify(result)).toBe(true);
      expect(result.data?.messages?.map((message: { text?: string }) => message.text)).toEqual(['hello']);
    } finally {
      publishedRollback = false;
      output.restore();
    }
  });

  it('shows the inherited prefix before the child continuation without showing the parent suffix', async () => {
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['history', childId, '--limit', '10', '--json'], {
        readCredentialsFn: async () => ({ token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } }),
      });
      const result = output.json();
      expect(result.ok, JSON.stringify(result)).toBe(true);
      expect(result.data?.sessionId).toBe(childId);
      expect(result.data?.messages?.map((message: { text?: string }) => message.text)).toEqual(['hello', 'Child continuation']);
    } finally {
      output.restore();
    }
  });

  it('keeps the child history and reports the missing inherited prefix when its parent returns 404', async () => {
    parentUnavailable = true;
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['history', childId, '--limit', '10', '--json'], {
        readCredentialsFn: async () => ({ token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } }),
      });
      const result = output.json();
      expect(result.ok, JSON.stringify(result)).toBe(true);
      expect(result.data?.messages?.map((message: { text?: string }) => message.text)).toEqual(['Child continuation']);
      expect(result.data?.inheritedHistoryIncomplete).toBe(true);
    } finally {
      output.restore();
      parentUnavailable = false;
    }
  });

  it('returns compact history for plaintext sessions', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(
        ['history', 'sess_integration_history_plain_123', '--limit', '10', '--json'],
        {
          readCredentialsFn: async () => ({
            token: 'token_test',
            encryption: {
              type: 'legacy',
              secret: new Uint8Array(32).fill(1),
            },
          }),
        },
      );
      const parsedDefault = output.json();
      expect(parsedDefault.ok, JSON.stringify(parsedDefault)).toBe(true);
      expect(parsedDefault.kind).toBe('session_history');
      expect(parsedDefault.data?.format).toBe('compact');
      expect(parsedDefault.data?.sessionId).toBe('sess_integration_history_plain_123');
      expect(parsedDefault.data?.messages?.[0]?.structuredKind).toBe('review_findings.v1');
      expect(parsedDefault.data?.messages).toContainEqual(expect.objectContaining({
        seq: 4,
        role: 'agent',
        kind: 'acp',
        text: 'PLAINTEXT_NATIVE_READY',
      }));
    } finally {
      output.restore();
    }
  });
});
