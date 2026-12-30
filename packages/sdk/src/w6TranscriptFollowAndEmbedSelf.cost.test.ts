import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { createServer, type IncomingMessage, type RequestListener, type Server } from 'node:http';
import type { Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ExternalActionRequestEnvelopeV2Schema,
  openExternalActionRequestV2,
  prepareExternalActionResponseV2,
  V2SessionByIdResponseSchema,
  wrapApiTokenEncryptionAccessV1,
} from '@happier-dev/protocol';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { formatAccountApiTokenCredentialV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { projectSessionSummaryV1 } from '@happier-dev/protocol/sessions/control/contract';

import { connect } from './index.js';

const TOKEN_ID = '123e4567-e89b-42d3-a456-426614174000';
const PLAIN_TOKEN = `hap_v1_${TOKEN_ID}_${encodeBase64(new Uint8Array(32).fill(8), 'base64url')}`;
const EMBED_PUBLIC_KEY = encodeBase64(new Uint8Array(XWING_DRAFT11_PUBLIC_KEY_BYTES), 'base64url');

const EMBED_CONFIG = {
  v: 1 as const,
  ui: { attachments: true },
  newChat: { enabled: true },
  organization: { folderId: 'leads', tagIds: ['inbound', 'hot'] },
  style: null,
};

const EMBED_GRANT = {
  v: 1 as const,
  actions: {
    families: ['session_transcripts', 'session_targeting', 'messaging'] as const,
    ids: ['session.spawn_new', 'session.model.set'] as const,
  },
  targets: null,
  approve: true,
  origins: ['https://crm.example'],
  models: null,
  permissionModes: ['default'],
  create: {
    machineId: 'machine-1',
    agentTargetKey: 'agent:happier.agent.claude/claude',
    directory: 'managed' as const,
    placement: EMBED_CONFIG.organization,
  },
};

const PLAIN_SESSION = V2SessionByIdResponseSchema.parse({
  session: {
    id: 'session-1',
    seq: 0,
    createdAt: 0,
    updatedAt: 0,
    active: false,
    activeAt: 0,
    encryptionMode: 'plain',
    metadata: '{}',
    metadataVersion: 0,
    agentState: null,
    agentStateVersion: 0,
    dataEncryptionKey: null,
  },
}).session;

const servers: Server[] = [];
const sockets = new Set<Socket>();

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  servers.length = 0;
  sockets.clear();
});

async function startEndpoint(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP test endpoint.');
  return `http://127.0.0.1:${address.port}`;
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString('utf8');
  return text.length === 0 ? undefined : JSON.parse(text);
}

function mintChildResponse(body: Record<string, unknown>) {
  const id = String(body.tokenId);
  return {
    token: `hap_v1_${id}_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb`,
    apiToken: {
      tokenId: id,
      label: { content: (body.label as { content: unknown }).content, recipientEnvelope: null },
      displayPrefix: `hap_v1_${id.slice(0, 8)}`,
      createdAt: '2026-09-30T00:00:00.000Z',
      lastUsedAt: null,
      expiresAt: body.expiresAt,
      hasEncryptionAccess: false,
      hasUnattendedTeamAccess: false,
      grant: body.grant,
      parentTokenId: TOKEN_ID,
      activeChildCount: 0,
      embedConfig: null,
    },
  };
}

describe('SDK transcript follow & embed self-dedup cost contracts (W6-7)', () => {
  it.each([
    { change: undefined, truncated: false },
    { change: 'session', truncated: false },
    { change: 'reset', truncated: true },
  ] as const)('drains and releases after closure with change=$change, truncated=$truncated', async ({ change, truncated }) => {
    const actionTrace: string[] = [];
    const followInputs: Array<Record<string, unknown>> = [];
    const releasedLeaseIds: string[] = [];
    let followCount = 0;
    let sessionActive = true;
    const finalItem = { id: 't-final', seq: 1, text: 'trailing-after-end' };

    const endpoint = await startEndpoint(async (request, response) => {
      const path = new URL(request.url ?? '/', 'http://fixture').pathname;
      const body = await readJsonBody(request) as { requestId?: string; input?: Record<string, unknown> } | undefined;
      const requestIdField = typeof body?.requestId === 'string' ? { requestId: body.requestId } : {};
      response.setHeader('content-type', 'application/json');
      if (!path.startsWith('/v1/actions/')) {
        response.writeHead(404).end('{}');
        return;
      }
      const actionId = decodeURIComponent(path.slice('/v1/actions/'.length));
      actionTrace.push(actionId);

      if (actionId === 'session.status.get') {
        response.end(JSON.stringify({
          v: 1,
          actionId,
          ...requestIdField,
          execution: {
            ok: true,
            result: {
              session: projectSessionSummaryV1({
                row: { id: 'session-1', active: sessionActive, createdAt: 1, updatedAt: 1, activeAt: 1 },
                metadata: null,
                encryption: null,
              }),
            },
          },
        }));
        return;
      }

      if (actionId === 'transcript.follow') {
        followCount += 1;
        followInputs.push(body?.input ?? {});
        if (!sessionActive && body?.input?.waitForChanges === true) {
          // A closed Session has no next event to wake this read. Fail the
          // request explicitly so the regression can fail without a timeout.
          response.writeHead(500).end(JSON.stringify({ error: 'Unexpected waiting read after Session closure' }));
          return;
        }
        if (followCount <= 2) {
          // Empty polls 1 & 2 while session remains active.
          response.end(JSON.stringify({
            v: 1,
            actionId,
            ...requestIdField,
            execution: { ok: true, result: { items: [], nextCursor: '0', truncated: false } },
          }));
          return;
        }
        if (followCount === 3) {
          // The Session closes with either an empty page or the final row.
          sessionActive = false;
          response.end(JSON.stringify({
            v: 1,
            actionId,
            ...requestIdField,
            execution: { ok: true, result: change === undefined
              ? { items: [], nextCursor: '0', truncated: false }
              : { items: [finalItem], nextCursor: '1', truncated, changes: [{ kind: change }] } },
          }));
          return;
        }
        if (followCount === 4) {
          // A finite read delivers the trailing message if it wasn't in the closing page.
          response.end(JSON.stringify({
            v: 1,
            actionId,
            ...requestIdField,
            execution: {
              ok: true,
              result: {
                items: change === undefined ? [finalItem] : [],
                nextCursor: '1',
                truncated: false,
              },
            },
          }));
          return;
        }
        // Final drain confirms no further items -> clean termination.
        response.end(JSON.stringify({
          v: 1,
          actionId,
          ...requestIdField,
          execution: { ok: true, result: { items: [], nextCursor: '1', truncated: false } },
        }));
        return;
      }

      if (actionId === 'transcript.unfollow') {
        releasedLeaseIds.push(String(body?.input?.leaseId ?? ''));
        response.end(JSON.stringify({
          v: 1,
          actionId,
          ...requestIdField,
          execution: { ok: true, result: { ok: true, released: true } },
        }));
        return;
      }

      response.writeHead(404).end('{}');
    });

    const client = connect({ endpoint, token: PLAIN_TOKEN });
    try {
      const received: unknown[] = [];
      for await (const item of client.sessions.get('session-1').followTranscript({ cursor: '0' })) {
        received.push(item);
      }

      expect(received).toEqual([finalItem]);
      expect(followInputs.map((input) => input.waitForChanges)).toEqual([true, true, true, false, false]);
      // Initial status, two empty active polls, and one refresh after closure.
      // A populated closing page also refreshes status before the next read.
      const statusCalls = actionTrace.filter((actionId) => actionId === 'session.status.get');
      expect(statusCalls).toHaveLength(change === undefined ? 4 : 5);
      // Zero back-to-back duplicate session.status.get calls without an intervening transcript.follow.
      for (let i = 1; i < actionTrace.length; i += 1) {
        expect(actionTrace[i] === 'session.status.get' && actionTrace[i - 1] === 'session.status.get').toBe(false);
      }
      expect(releasedLeaseIds).toHaveLength(1);
      expect(releasedLeaseIds[0]).toBe(followInputs[0]?.leaseId);
    } finally {
      await client.close();
    }
  });

  it('reuses active status across N=5 multi-page E2EE streaming/drain pages (N -> 1) and preserves E2EE decryption, abort, and failure handling', async () => {
    const material = { type: 'dataKey' as const, machineKey: Uint8Array.from({ length: 32 }, (_, i) => i + 1) };
    const pins = {
      serverIdentityId: 'srv_sdk',
      accountId: 'account-1',
      tokenId: TOKEN_ID,
      contentPublicKey: 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9/AsrhtHHw=',
    };
    const wrappingSecret = new Uint8Array(32).fill(7);
    const encryptionAccess = wrapApiTokenEncryptionAccessV1({
      context: pins,
      wrappingSecret,
      contentPrivateKey: material.machineKey,
      randomBytes: (length) => new Uint8Array(length).fill(3),
    });
    const e2eeToken = formatAccountApiTokenCredentialV1({
      bearer: PLAIN_TOKEN,
      serverIdentityId: pins.serverIdentityId,
      accountId: pins.accountId,
      contentPublicKey: pins.contentPublicKey,
      wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
    });

    const pages = [
      { items: [{ id: 'm-1', seq: 1, text: 'secret-page-1' }], nextCursor: '1', truncated: false },
      { items: [{ id: 'm-2', seq: 2, text: 'secret-page-2' }], nextCursor: '2', truncated: true },
      { items: [{ id: 'm-3', seq: 3, text: 'secret-page-3' }], nextCursor: '3', truncated: false },
      { items: [{ id: 'm-4', seq: 4, text: 'secret-page-4' }], nextCursor: '4', truncated: false },
      { items: [{ id: 'm-5', seq: 5, text: 'secret-page-5' }], nextCursor: '5', truncated: false },
    ];
    let pageIndex = 0;
    let statusCalls = 0;
    let followCalls = 0;
    let unfollowCalls = 0;
    const rawWireBodies: string[] = [];

    const e2eeEndpoint = await startEndpoint(async (request, response) => {
      const path = new URL(request.url ?? '/', 'http://fixture').pathname;
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const rawBody = Buffer.concat(chunks).toString('utf8');
      response.setHeader('content-type', 'application/json');

      if (path === '/v1/auth/api-tokens/encryption-access') {
        response.end(JSON.stringify({ v: 1, accountId: pins.accountId, tokenId: pins.tokenId, encryptionAccess }));
        return;
      }
      if (path === '/v1/machines') {
        response.end(JSON.stringify([]));
        return;
      }
      if (path === '/v1/account/encryption/currentness') {
        response.end(JSON.stringify({
          mode: 'e2ee',
          version: 1,
          updatedAt: 1,
          accountScopedWriteV2At: null,
          signingKeyFingerprint: null,
          contentKeyFingerprint: null,
        }));
        return;
      }
      if (!path.startsWith('/v1/actions/')) {
        response.writeHead(404).end('{}');
        return;
      }

      const envelope = ExternalActionRequestEnvelopeV2Schema.parse(JSON.parse(rawBody));
      if (!envelope.target) throw new Error('Expected target');
      const actionId = decodeURIComponent(path.slice('/v1/actions/'.length));
      const binding = {
        serverIdentityId: pins.serverIdentityId,
        accountId: pins.accountId,
        credentialId: pins.tokenId,
        actionId,
        requestId: envelope.requestId,
        target: envelope.target,
      };
      const opened = openExternalActionRequestV2({
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        envelope,
        binding,
        material,
      });
      if (!opened) throw new Error('Request did not authenticate');

      let result: unknown;
      if (actionId === 'session.status.get') {
        statusCalls += 1;
        result = {
          session: projectSessionSummaryV1({
            row: { id: 'session-1', active: true, createdAt: 1, updatedAt: 1, activeAt: 1 },
            metadata: null,
            encryption: null,
          }),
        };
      } else if (actionId === 'transcript.follow') {
        followCalls += 1;
        result = pages[pageIndex++] ?? { items: [], nextCursor: '5', truncated: false };
      } else if (actionId === 'transcript.unfollow') {
        unfollowCalls += 1;
        result = { ok: true, released: true };
      } else {
        response.writeHead(404).end('{}');
        return;
      }

      const sealed = prepareExternalActionResponseV2({
        binding,
        request: envelope,
        material,
        executedMachineId: 'machine-1',
        randomBytes: (length) => new Uint8Array(length).fill(4),
        execution: { ok: true, result },
      }).response;
      const serialized = JSON.stringify(sealed);
      rawWireBodies.push(serialized);
      response.end(serialized);
    });

    const e2eeClient = connect({ endpoint: e2eeEndpoint, token: e2eeToken });
    try {
      const iterator = e2eeClient.machine('machine-1').sessions.get('session-1').followTranscript({ cursor: '0' })[Symbol.asyncIterator]();
      const texts: string[] = [];
      for (let i = 0; i < pages.length; i += 1) {
        const next = await iterator.next();
        expect(next.done).toBe(false);
        texts.push(String((next.value as { text?: unknown }).text));
      }
      await iterator.return?.();

      expect(texts).toEqual(['secret-page-1', 'secret-page-2', 'secret-page-3', 'secret-page-4', 'secret-page-5']);
      // E2EE wire payload never leaks plaintext.
      for (const secret of texts) {
        expect(rawWireBodies.join('')).not.toContain(secret);
      }
      // 5 streaming/drain pages -> 1 session.status.get (not 5).
      expect(followCalls).toBe(5);
      expect(statusCalls).toBe(1);
      expect(unfollowCalls).toBe(1);
    } finally {
      await e2eeClient.close();
    }

    // Failure propagation: a failing session.status.get rejects with the typed error and still releases the lease.
    let failureUnfollowCalls = 0;
    const failingEndpoint = await startEndpoint(async (request, response) => {
      const path = new URL(request.url ?? '/', 'http://fixture').pathname;
      const body = await readJsonBody(request) as { requestId?: string } | undefined;
      const requestIdField = typeof body?.requestId === 'string' ? { requestId: body.requestId } : {};
      response.setHeader('content-type', 'application/json');
      const actionId = decodeURIComponent(path.slice('/v1/actions/'.length));
      if (actionId === 'session.status.get') {
        response.end(JSON.stringify({
          v: 1,
          actionId,
          ...requestIdField,
          execution: { ok: false, errorCode: 'session_not_found', error: 'Session not found' },
        }));
        return;
      }
      if (actionId === 'transcript.unfollow') {
        failureUnfollowCalls += 1;
        response.end(JSON.stringify({
          v: 1,
          actionId,
          ...requestIdField,
          execution: { ok: true, result: { ok: true, released: true } },
        }));
        return;
      }
      response.writeHead(404).end('{}');
    });
    const failingClient = connect({ endpoint: failingEndpoint, token: PLAIN_TOKEN });
    try {
      const iter = failingClient.sessions.get('session-1').followTranscript({ cursor: '0' })[Symbol.asyncIterator]();
      await expect(iter.next()).rejects.toMatchObject({ code: 'session_not_found' });
      expect(failureUnfollowCalls).toBe(1);
    } finally {
      await failingClient.close();
    }
  });

  it('issues 1 GET /v1/auth/api-tokens/self per embed.createCredential (2 -> 1) while preserving standalone apiTokens.createChild and fail-closed refusal', async () => {
    let accountEncryptionMode: 'plain' | 'e2ee' = 'plain';
    const requests: Array<{ method: string; path: string; body?: Record<string, unknown> }> = [];

    const endpoint = await startEndpoint(async (request, response) => {
      const path = new URL(request.url ?? '/', 'http://fixture').pathname;
      const body = request.method === 'POST' ? await readJsonBody(request) as Record<string, unknown> : undefined;
      requests.push({ method: request.method ?? '', path, ...(body ? { body } : {}) });
      response.setHeader('content-type', 'application/json');

      if (path === '/v1/auth/api-tokens/self') {
        response.end(JSON.stringify({
          accountId: 'account-1',
          accountEncryptionMode,
          credentialId: TOKEN_ID,
          parentTokenId: null,
          expiresAt: null,
          grant: EMBED_GRANT,
          embedConfig: EMBED_CONFIG,
        }));
        return;
      }
      if (path === '/v1/auth/api-tokens/children/create') {
        response.end(JSON.stringify(mintChildResponse(body ?? {})));
        return;
      }
      if (path === '/v2/sessions/session-1') {
        response.end(JSON.stringify({ session: PLAIN_SESSION }));
        return;
      }
      response.writeHead(404).end('{}');
    });

    const client = connect({ endpoint, token: PLAIN_TOKEN });
    try {
      // 1) Session embed credential -> exactly 1 GET /self before POST /children/create (not 2).
      const sessionCred = await client.embed.createCredential({
        sessionId: 'session-1',
        embedPublicKey: EMBED_PUBLIC_KEY,
        expiresInSeconds: 900,
        requireCreatedBy: TOKEN_ID,
      });
      expect(sessionCred).toEqual({
        token: expect.stringContaining('hap_v1_'),
        tokenId: expect.any(String),
        expiresAt: expect.any(String),
      });
      expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
        'GET /v1/auth/api-tokens/self',
        'POST /v1/auth/api-tokens/children/create',
        'GET /v2/sessions/session-1',
      ]);
      const sessionCreateBody = requests[1]?.body;
      expect(sessionCreateBody?.requireCreatedByChildTokenId).toBe(TOKEN_ID);
      expect(sessionCreateBody?.label).toEqual({
        content: { t: 'plain', v: 'Embed session' },
        recipients: [],
      });

      // 2) New-chat embed credential -> 1 fresh GET /self (zero cross-call cache, still 2 -> 1 per call).
      requests.length = 0;
      const newChatCred = await client.embed.createCredential({
        embedPublicKey: EMBED_PUBLIC_KEY,
        expiresInSeconds: 900,
      });
      expect(newChatCred.tokenId).toEqual(expect.any(String));
      expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
        'GET /v1/auth/api-tokens/self',
        'POST /v1/auth/api-tokens/children/create',
      ]);
      expect(requests[1]?.body?.label).toEqual({
        content: { t: 'plain', v: 'Embed new chat' },
        recipients: [],
      });

      // 3) Fail-closed E2EE account refusal -> 1 GET /self, 0 POST /children/create.
      requests.length = 0;
      accountEncryptionMode = 'e2ee';
      await expect(client.embed.createCredential({
        embedPublicKey: EMBED_PUBLIC_KEY,
        expiresInSeconds: 900,
      })).rejects.toMatchObject({ code: 'session_key_not_transferable' });
      expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
        'GET /v1/auth/api-tokens/self',
      ]);

      // 4) Pre-aborted signal -> 0 HTTP requests.
      requests.length = 0;
      accountEncryptionMode = 'plain';
      const aborted = new AbortController();
      aborted.abort(new Error('caller_aborted'));
      await expect(client.embed.createCredential({
        embedPublicKey: EMBED_PUBLIC_KEY,
        expiresInSeconds: 900,
      }, { signal: aborted.signal })).rejects.toThrow();
      expect(requests).toHaveLength(0);

      // 5) Standalone apiTokens.createChild still reads GET /self independently (plain & E2EE).
      requests.length = 0;
      const directChild = await client.apiTokens.createChild({
        label: 'Standalone Child',
        expiresAt: '2030-01-01T00:00:00.000Z',
        grant: {
          v: 1,
          actions: { families: [], ids: ['session.message.send'] },
          targets: { sessions: ['session-1'], machines: [] },
          approve: false,
          origins: ['https://crm.example'],
          models: null,
          permissionModes: null,
          create: null,
        },
      });
      expect(directChild.apiToken.tokenId).toEqual(expect.any(String));
      expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
        'GET /v1/auth/api-tokens/self',
        'POST /v1/auth/api-tokens/children/create',
      ]);

      requests.length = 0;
      accountEncryptionMode = 'e2ee';
      await expect(client.apiTokens.createChild({
        label: 'Blocked E2EE Child',
        expiresAt: '2030-01-01T00:00:00.000Z',
        grant: {
          v: 1,
          actions: { families: [], ids: ['session.message.send'] },
          targets: { sessions: ['session-1'], machines: [] },
          approve: false,
          origins: ['https://crm.example'],
          models: null,
          permissionModes: null,
          create: null,
        },
      })).rejects.toMatchObject({ code: 'private_label_unavailable' });
      expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
        'GET /v1/auth/api-tokens/self',
      ]);
    } finally {
      await client.close();
    }
  });
});
