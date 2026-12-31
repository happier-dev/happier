import { settleLazyImports } from '@/testkit/async/settleLazyImports';
import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import tweetnacl from 'tweetnacl';

import type { StoredCredentials } from '@/persistence';
import type { RawSessionListRow, RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { createAuthenticationHttpStatusError } from '@/api/client/httpStatusError';
import { decryptSessionPayload, encryptSessionPayload, openSessionEncryptionContextFromCredentials } from '@/session/transport/encryption/sessionEncryptionContext';
import { SessionPendingEnqueueByMachineRequestV1Schema } from '@happier-dev/protocol';
import { buildTrustedHostSessionInputAdmissionV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { sendSessionMessage } from './sendSessionMessage';
import {
  createAccountEncryptionCurrentnessFixture,
  createAccountEncryptionCurrentnessRequestFixture,
  createEncryptedSessionContentFixture,
  createCompactSessionListRowFixture,
  createSessionReadBatchResponseFixture,
} from '@/testkit/backends/sessionFixtures';
import {
  FeaturesResponseSchema,
  type AccountEncryptionCurrentnessResponse,
  createPlainSessionOwnerMetadataEnvelopeV1,
  SessionOwnerMetadataV1Schema,
  SessionSharedMetadataV1Schema,
} from '@happier-dev/protocol';
import {
  createPluginSessionsInventory,
  readPluginSessionsSubagentObservation,
  type PluginSessionHandleCapabilities,
  type PluginSessionsInventoryParams,
} from './pluginSessionsInventory';
import { logger } from '@/ui/logger';
import type { PluginSubagentsHostService } from '@/session/subagents/pluginSubagentsService';
import type { HostExternalSessionsAuthorService } from '@/session/external/privateContract';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import type { SessionWatchEvent } from '@happier-dev/plugin-sdk/sessions';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import type { Disposable, PluginInvocationContext, TargetedContributionSnapshot, TargetedContributionsService } from '@happier-dev/plugin-sdk';
import type { ChangeEntry } from '@happier-dev/protocol/changes';
import type { ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import * as sessionSockets from '@/api/session/sockets';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createPluginInvocationServiceBinding, createPluginInvocationServicesFactory } from '@/plugins/runtime/invocation/services/factory';
import { composeSeoProjectContext } from '../../../../../packages/plugins/seo/src/projectContext';
import {
  CHANNEL_DELIVERIES_COLLECTION,
  CHANNEL_STATE_COLLECTION,
} from '../../../../../packages/plugins/channels/src/collections';
import { createConversationOutwardDeliverySupervisor } from '../../../../../packages/plugins/channels/src/outwardDeliverySupervisor';
import { createConversationSessionProjectionFrontierRow } from '../../../../../packages/plugins/channels/src/sessionProjection';
import { createCurrentConversationConnectionFixture } from '../../../../../packages/plugins/channels/src/testkit/currentConnectionFixture';
import { MemoryCollection } from '../../../../../packages/plugins/channels/src/testkit/memoryCollection';

const socketBoundary = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@/api/session/sockets', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/session/sockets')>(),
  createSessionScopedSocketConnection: (options: { sessionId: string }) => {
    const socket = socketBoundary.create(options);
    return { socket, transport: createSocketTransportAdapter(socket) };
  },
}));

function createWatchSocket() {
  const socket = Object.assign(new EventEmitter(), {
    connected: false, connect: vi.fn(), disconnect: vi.fn(), close: vi.fn(),
  });
  socket.connect.mockImplementation(() => { socket.connected = true; socket.emit('connect'); });
  socket.disconnect.mockImplementation(() => { socket.connected = false; });
  return socket;
}

const credentials = {
  token: 'account-token',
  encryption: null,
} satisfies StoredCredentials;

const plainAccountEncryptionCurrentness = Object.freeze(
  createAccountEncryptionCurrentnessFixture({ version: 1, updatedAt: 1 }),
) satisfies AccountEncryptionCurrentnessResponse;

function createTestPluginSessionsInventory(
  params: Omit<
    PluginSessionsInventoryParams,
    'signal' | 'external' | 'sessionScopes' | 'executeMessageAction' | 'createHandleCapabilities'
  > & {
    signal?: AbortSignal;
    external?: HostExternalSessionsAuthorService;
    sessionScopes?: readonly Readonly<{
      access: readonly ('read' | 'write' | 'control')[];
      machineIds?: readonly string[];
      projectIds?: readonly string[];
      sessionIds?: readonly string[];
    }>[];
    executeMessageAction?: PluginSessionsInventoryParams['executeMessageAction'];
    createHandleCapabilities?: (
      context: Parameters<PluginSessionsInventoryParams['createHandleCapabilities']>[0],
    ) => Partial<PluginSessionHandleCapabilities>;
  },
) {
  const unavailable = Object.freeze({ status: 'unavailable' as const, code: 'test_unavailable' });
  const external = params.external ?? Object.freeze({
    capabilities: async () => Object.freeze({
      list: unavailable,
      attach: unavailable,
      takeover: unavailable,
      transcript: unavailable,
      follow: unavailable,
    }),
    list: vi.fn(async () => ({ items: [], nextCursor: null })),
    closeList: async () => {},
    attach: vi.fn(async () => { throw new Error('test_unavailable'); }),
    readTranscript: vi.fn(async () => { throw new Error('test_unavailable'); }),
    followTranscript: vi.fn(async () => ({ status: 'unavailable' as const, code: 'test_unavailable' })),
    takeover: vi.fn(async () => { throw new Error('test_unavailable'); }),
  }) satisfies HostExternalSessionsAuthorService;
  const unavailableSystemRecords = Object.freeze({
    async listSystemRecords() {
      throw new Error('test_system_records_not_used');
    },
    async upsertSystemRecord() {
      throw new Error('test_system_records_not_used');
    },
    async readSystemRecord() {
      throw new Error('test_system_records_not_used');
    },
    async deleteSystemRecord() {
      throw new Error('test_system_records_not_used');
    },
  }) satisfies Pick<
    PluginSessionHandleCapabilities,
    | 'listSystemRecords'
    | 'upsertSystemRecord'
    | 'readSystemRecord'
    | 'deleteSystemRecord'
  >;
  const createHandleCapabilities: PluginSessionsInventoryParams['createHandleCapabilities'] = (context) => (
    Object.freeze({
      ...unavailableSystemRecords,
      ...(params.createHandleCapabilities?.(context) ?? {}),
    })
  );
  const { fetchById } = params;
  return createPluginSessionsInventory({
    ...params,
    // Fixtures that only model per-id reads serve the watch's batch read from that same seam.
    ...(!params.fetchByIds && fetchById ? { fetchByIds: async ({ sessionIds, ...request }) => new Map(await Promise.all(
      sessionIds.map(async sessionId => [sessionId, await fetchById({ ...request, sessionId })] as const))) } : {}),
    createHandleCapabilities,
    external,
    executeMessageAction: params.executeMessageAction ?? (async ({ request }) => ({
      status: 'accepted' as const,
      localId: `plugin-input-v1:${request.idempotencyKey}`,
    })),
    signal: params.signal ?? new AbortController().signal,
    sessionScopes: params.sessionScopes ?? Object.freeze([Object.freeze({
      access: Object.freeze(['read', 'write', 'control'] as const),
    })]),
    readAccountEncryptionCurrentness: Object.hasOwn(params, 'readAccountEncryptionCurrentness')
      ? params.readAccountEncryptionCurrentness : (async () => plainAccountEncryptionCurrentness),
  });
}

it('the daemon plugin invocation decodes an inline raster without a Session read and rejects malformed or mislabeled uploads', async () => {
  const readCredentials = vi.fn(async () => credentials);
  const sessions = createTestPluginSessionsInventory({
    credentials, readCredentials, currentSessionId: null, isCurrent: () => true,
  });
  const sharp = (await import('sharp')).default;
  const png = await sharp({ create: { width: 80, height: 40, channels: 3, background: '#112233' } }).png().toBuffer();
  const base64 = png.toString('base64');
  const createServices = createPluginInvocationServicesFactory({ loggerSink: { write() {} }, sessions: { bind: () => sessions } });
  const services = createServices({
    plugin: { id: 'test.inline-image', version: '1.0.0' },
    contribution: { id: 'extract', qualifiedId: 'test.inline-image/actions/extract' },
    occurrenceId: 'inline-image',
    correlationId: 'extract-screenshot',
    surface: 'cli',
    signal: new AbortController().signal,
    isOccurrenceCurrent: () => true,
  }, createPluginInvocationServiceBinding('inline-image', 'inline-image-binding'));
  expect(services.availability('sessions')).toEqual({ status: 'available' });
  expect(services.sessions.current).toBeNull();
  const decode = services.sessions.decodeImagePixels;
  expect(decode).toBeTypeOf('function');
  if (!decode) throw new Error('Public Sessions service dropped the inline image decoder');
  const preview = await decode({ mimeType: 'image/png', base64 });
  expect(preview).toMatchObject({ width: 64, height: 32 });
  expect([...preview.rgba.subarray(0, 4)]).toEqual([17, 34, 51, 255]);
  await expect(decode({ mimeType: 'image/jpeg', base64 })).rejects.toMatchObject({ code: 'plugin_session_media_unavailable' });
  await expect(decode({ mimeType: 'image/png', base64: 'AA=A' })).rejects.toMatchObject({ code: 'plugin_session_media_unavailable' });
  await expect(decode({ mimeType: 'image/png', base64: png.subarray(0, 12).toString('base64') }))
    .rejects.toMatchObject({ code: 'plugin_session_media_unavailable' });
  expect(readCredentials).not.toHaveBeenCalled();
});

it.each([
  { turn: 'a guest', requester: { serverId: 'home', accountId: 'guest' } },
  { turn: 'a turn that starts by itself after a guest', requester: null, fromAnotherPerson: true as const },
])('keeps a plugin Action in $turn to its own Session', async ({ requester, fromAnotherPerson }) => {
  const rows = ['shared', 'private'].map(id => rawSession({ id }));
  const createServices = createPluginInvocationServicesFactory({ loggerSink: { write() {} }, sessions: { bind: (seed, binding) => createTestPluginSessionsInventory({
    credentials, currentSessionId: seed.session?.id ?? null, isCurrent: () => true, readStoragePolicy: async () => 'optional',
    ...(binding.sessionScopes ? { sessionScopes: binding.sessionScopes } : {}),
    fetchPage: async ({ archivedOnly }) => ({ sessions: archivedOnly ? [] : rows, nextCursor: null, hasNext: false }),
    fetchById: async ({ sessionId }) => rows.find(row => row.id === sessionId) ?? null,
  }) } });
  const sessionsFor = (cause: Pick<ActionRequestAttributionV1, 'requester' | 'fromAnotherPerson'>) => createServices({
    plugin: { id: 'acme.sessions', version: '1.0.0' }, contribution: { id: 'read', qualifiedId: 'acme.sessions/actions/read' },
    occurrenceId: 'read', correlationId: 'read', surface: 'agent', session: { id: 'shared' },
    signal: new AbortController().signal, isOccurrenceCurrent: () => true,
    approvalContext: { surface: 'agent', runtimeAccountId: 'owner', actionCaller: { kind: 'session', sessionId: 'shared', starterDepth: 0, turnDepth: 0 },
      actionRequestAttributionV1: { requestRef: 'turn', persona: { serverId: 'home', sessionId: 'shared' }, origin: null, ...cause } },
  }, { ...createPluginInvocationServiceBinding('read', 'read-binding'), sessionScopes: [{ access: ['read'] }] }).sessions;

  const guest = sessionsFor({ requester, ...(fromAnotherPerson ? { fromAnotherPerson } : {}) });
  expect((await guest.list()).items.map(item => item.id)).toEqual(['shared']);
  expect(await guest.get('private')).toBeNull();
  expect(await guest.get('shared')).not.toBeNull();
  await expect((async () => await guest.external.list({ agentId: 'acme/agent' }))()).rejects.toMatchObject({ code: 'permission_denied' });

  const owner = sessionsFor({ requester: { serverId: 'home', accountId: 'owner' } });
  expect((await owner.list()).items.map(item => item.id)).toEqual(['shared', 'private']);
  expect(await owner.get('private')).not.toBeNull();
  await expect((async () => await owner.external.list({ agentId: 'acme/agent' }))()).resolves.toMatchObject({ items: [] });
});

describe('Plugin Sessions External Sessions binding', () => {
  it('publishes the injected author service unchanged', () => {
    const unavailable = Object.freeze({ status: 'unavailable' as const, code: 'not_ready' });
    const external = Object.freeze({
      capabilities: vi.fn(async () => Object.freeze({
        list: unavailable,
        attach: unavailable,
        takeover: unavailable,
        transcript: unavailable,
        follow: unavailable,
      })),
      list: vi.fn(async () => ({ items: [], nextCursor: null })),
      closeList: async () => {},
      attach: vi.fn(async () => ({ sessionId: 'session-1' })),
      readTranscript: vi.fn(async () => ({
        mode: 'page' as const,
        items: [],
        nextCursor: null,
      })),
      followTranscript: vi.fn(async () => ({
        status: 'unavailable' as const,
        code: 'not_ready',
      })),
      takeover: vi.fn(async () => ({
        sessionId: 'session-1',
        operationId: 'operation-1',
        revision: 1,
      })),
    }) satisfies HostExternalSessionsAuthorService;

    const sessions = createTestPluginSessionsInventory({
      credentials,
      currentSessionId: null,
      isCurrent: () => true,
      external,
    });

    expect(sessions.external).toBe(external);
    expect(Reflect.ownKeys(sessions.external).sort()).toEqual([
      'attach',
      'capabilities',
      'closeList',
      'followTranscript',
      'list',
      'readTranscript',
      'takeover',
    ]);
  });
});

it('opens a verified image on the current Session and refuses a different Session reference', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'plugin-session-image-'));
  try {
    const sharp = (await import('sharp')).default;
    const bytes = await sharp({ create: { width: 1, height: 1, channels: 4, background: '#ee4411' } }).png().toBuffer();
    const { buildSessionMediaCategoryDirectory, buildSessionMediaSessionDirectory } = await import('@happier-dev/protocol/sessions/messages/sessionMediaV1');
    const directory = buildSessionMediaSessionDirectory(buildSessionMediaCategoryDirectory('artifacts'), 'session-image');
    const path = `${directory}/image.png`;
    await mkdir(join(cwd, directory), { recursive: true });
    await writeFile(join(cwd, path), bytes);
    const inventory = createTestPluginSessionsInventory({
      credentials, isCurrent: () => true, currentSessionId: 'session-image',
      readStoragePolicy: async () => 'optional',
      fetchById: async ({ sessionId }) => rawSession({ id: sessionId, metadata: JSON.stringify({ path: cwd }) }),
      sessionScopes: [{ access: ['read'], sessionIds: ['session-image'] }],
    });
    const media = { mediaId: 'image', mediaKind: 'image' as const, sizeBytes: bytes.length, width: 1, height: 1,
      file: { path, sha256: createHash('sha256').update(bytes).digest('hex'), sessionId: 'session-image', storage: 'session' as const, mimeType: 'image/png' as const } };
    const read = inventory.current?.media.readImagePixels;
    expect(read).toBeTypeOf('function');
    await expect(read!(media)).resolves.toMatchObject({ width: 1, height: 1, rgba: new Uint8Array([238, 68, 17, 255]) });
    await expect(read!({ ...media, file: { ...media.file, sessionId: 'different-session' } }))
      .rejects.toMatchObject({ code: 'plugin_session_media_unavailable' });
  } finally { await rm(cwd, { force: true, recursive: true }); }
});

it('opens a selected uploaded screenshot from the admitted Session message', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'plugin-uploaded-image-'));
  const sessionId = 'c1234567890123456789012345';
  const message = { v: 1 as const, sessionId, messageId: 'message-image', observedRevision: 'message-updated-at:10' };
  const directory = '.happier/uploads/messages/message-image';
  const path = `${directory}/image.png`;
  try {
    const sharp = (await import('sharp')).default;
    const bytes = await sharp({ create: { width: 1, height: 1, channels: 4, background: '#ee4411' } }).png().toBuffer();
    await mkdir(join(cwd, directory), { recursive: true });
    await writeFile(join(cwd, path), bytes);
    const session = rawSession({ id: sessionId, metadata: JSON.stringify({ path: cwd }) });
    const record = { id: 'selected-image', path, sha256: createHash('sha256').update(bytes).digest('hex'), sizeBytes: bytes.length, mimeType: 'image/png' };
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { status: 'available',
      message: { sessionId, messageId: message.messageId, observedRevision: message.observedRevision, seq: 7, messageRole: 'user' } } });
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const requestPath = new URL(String(url)).pathname;
      if (requestPath === '/v1/account/encryption/currentness') return { status: 200, data: plainAccountEncryptionCurrentness };
      if (requestPath === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
      if (requestPath === `/v1/sessions/${sessionId}/messages`) return { status: 200, data: { hasMore: false, messages: [{
        id: message.messageId, seq: 7, createdAt: 10, updatedAt: 10, messageRole: 'user', messageActionReference: message,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Reference screenshot' },
          meta: { happier: { kind: 'attachments.v1', payload: { attachments: [record] } } } } },
      }] } };
      throw new Error(`Unexpected HTTP request: ${requestPath}`);
    });
    const inventory = createTestPluginSessionsInventory({ credentials, isCurrent: () => true, currentSessionId: sessionId,
      readStoragePolicy: async () => 'optional', fetchById: async () => session,
      sessionScopes: [{ access: ['read'], sessionIds: [sessionId] }] });
    const read = inventory.current?.media.readImagePixels;
    expect(read).toBeTypeOf('function');
    await expect(read!({ message, attachmentId: record.id })).resolves.toMatchObject({ rgba: new Uint8Array([238, 68, 17, 255]) });
    await expect(read!({ message, attachmentId: 'unlisted' })).rejects.toMatchObject({ code: 'plugin_session_media_unavailable' });
  } finally { vi.restoreAllMocks(); await rm(cwd, { force: true, recursive: true }); }
});

function rawSession(overrides: Partial<RawSessionRecord> & Pick<RawSessionRecord, 'id'>): RawSessionRecord {
  return {
    seq: 1,
    createdAt: 10,
    updatedAt: 20,
    active: false,
    activeAt: 15,
    archivedAt: null,
    encryptionMode: 'plain',
    metadata: JSON.stringify({
      machineId: 'machine-a',
      projectId: 'project-a',
      summary: { text: `Title ${overrides.id}` },
      flavor: 'claude',
    }),
    metadataVersion: 1,
    agentState: null,
    agentStateVersion: 1,
    dataEncryptionKey: null,
    ...overrides,
  };
}

function encryptedChannelSessionFixture() {
  const sessionId = 'c123456789012345678901234';
  const machineKey = new Uint8Array(32).fill(41);
  const contentRoot = new Uint8Array(32).fill(42);
  const encryptedCredentials = {
    token: `header.${Buffer.from(JSON.stringify({ sub: 'account-owner' })).toString('base64url')}.signature`,
    encryption: { type: 'dataKey', machineKey, contentRoot, publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey },
  } satisfies StoredCredentials;
  const readCurrentness = createAccountEncryptionCurrentnessRequestFixture(encryptedCredentials);
  const row = (keyMadeByAccount: boolean) => rawSession({
    id: sessionId,
    ...createEncryptedSessionContentFixture({ sessionId, machineKey, contentRoot, keyMadeByAccount,
      metadata: { summary: { text: 'Channel conversation', updatedAt: 20 } } }),
  });
  return { sessionId, encryptedCredentials, readCurrentness, row };
}

it('opens an existing Channel Session only under its owner and the key that owner named', async () => {
  const { sessionId, encryptedCredentials, row } = encryptedChannelSessionFixture();
  const inventory = (session: RawSessionRecord, channelIngressSessionId?: string, credentials: StoredCredentials = encryptedCredentials) =>
    createTestPluginSessionsInventory({
      credentials, currentSessionId: null, isCurrent: () => true,
      readStoragePolicy: async () => 'optional',
      readAccountEncryptionCurrentness: async () => (await createAccountEncryptionCurrentnessRequestFixture(credentials)()).data,
      fetchById: async () => session,
      ...(channelIngressSessionId ? { channelIngressSessionId } : {}),
    });

  const owned = row(true);
  const unnamed = row(false);
  await expect((await inventory(owned, sessionId).get(sessionId))?.summary()).resolves
    .toMatchObject({ title: 'Channel conversation' });
  await expect((await inventory(unnamed).get(sessionId))?.summary()).resolves
    .toMatchObject({ title: 'Channel conversation' });
  await expect(inventory(unnamed, sessionId).get(sessionId)).resolves.toBeNull();
  await expect(inventory({ ...owned, share: { accessLevel: 'view', canApprovePermissions: false } }, sessionId)
    .get(sessionId)).resolves.toBeNull();
  await expect(inventory({ ...owned, id: 'another-session' }, sessionId).get(sessionId)).resolves.toBeNull();
  const downgraded = { ...owned, encryptionMode: 'plain' as const };
  await expect(inventory(downgraded, sessionId).get(sessionId)).resolves.toBeNull();
  await expect(inventory({ ...downgraded, dataEncryptionKey: null }, sessionId).get(sessionId)).resolves.toBeNull();
  await expect(inventory(rawSession({ id: sessionId }), sessionId).get(sessionId)).resolves.not.toBeNull();

  const secret = new Uint8Array(32).fill(45);
  const legacyCredentials = { token: encryptedCredentials.token, encryption: { type: 'legacy', secret } } satisfies StoredCredentials;
  const legacy = rawSession({ id: sessionId, encryptionMode: 'e2ee', dataEncryptionKey: null, metadata: encryptSessionPayload({
    ctx: { encryptionKey: secret, encryptionVariant: 'legacy' }, payload: { summary: { text: 'Older Session', updatedAt: 20 } },
  }) });
  await expect((await inventory(legacy, sessionId, legacyCredentials).get(sessionId))?.summary()).resolves
    .toMatchObject({ title: 'Older Session' });
});

it.each([null, 100])('authors input for an existing Channel Session with its admitted key (archivedAt=%s)', async (initialArchiveTime) => {
  const { sessionId, encryptedCredentials, readCurrentness, row } = encryptedChannelSessionFixture();
  const owned = { ...row(true), archivedAt: initialArchiveTime };
  let archivedAt = initialArchiveTime;
  let archiveRestored = false;
  const ctx = await openSessionEncryptionContextFromCredentials(encryptedCredentials, owned);
  if (!ctx) throw new Error('Expected the Account to open its own Session key');
  const authored: unknown[] = [];
  const http = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return await readCurrentness();
    if (path.endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
    if (path === `/v2/sessions/${sessionId}`) {
      return { status: 200, data: { session: { ...owned, dataEncryptionKey: 'unopenable-envelope' } } };
    }
    throw new Error(`Unexpected HTTP request: ${path}`);
  });
  try {
    const inventory = createTestPluginSessionsInventory({
      credentials: encryptedCredentials, currentSessionId: null, channelIngressSessionId: sessionId,
      isCurrent: () => true, readStoragePolicy: async () => 'optional',
      readAccountEncryptionCurrentness: async () => (await readCurrentness()).data,
      fetchById: async () => archiveRestored
        ? { ...owned, archivedAt, dataEncryptionKey: 'unopenable-envelope' }
        : owned,
      executeMessageAction: async ({ request, sessionId, signal }) => {
        if (request.kind !== 'userText') throw new Error('Expected a user-text send');
        const sent = await sendSessionMessage({
          credentials: encryptedCredentials, idOrPrefix: sessionId, message: request.text,
          wait: false, localId: request.idempotencyKey, timeoutMs: 1000, signal, targetMachineId: 'machine-a',
          executionAuthority: 'account_automation', resumeInactiveSession: false, serverIdentityId: 'srv_channel_fixture',
          inputAdmission: buildTrustedHostSessionInputAdmissionV1('ui'),
          machineAdmissionTransport: async raw => {
            const input = SessionPendingEnqueueByMachineRequestV1Schema.parse(raw);
            if (input.content.t !== 'encrypted') throw new Error('Expected encrypted Pending content');
            authored.push({ sessionId: input.sessionId,
              content: decryptSessionPayload({ ctx, ciphertextBase64: input.content.c }) });
            return { status: 'accepted', localId: input.localId };
          },
        });
        if (!sent.admissionResult) throw new Error('Expected a protected admission result');
        return sent.admissionResult;
      },
    });
    const handle = await inventory.get(sessionId);
    if (initialArchiveTime !== null) {
      await expect(handle?.summary()).resolves.toMatchObject({ state: 'archived' });
      // A successful native Unarchive Action changes Home's archive state before Channels sends.
      archivedAt = null;
      archiveRestored = true;
    }
    await expect(handle?.send({ kind: 'userText', text: 'Keep the admitted key', idempotencyKey: 'channel-send' })).resolves
      .toMatchObject({ status: 'accepted' });
    expect(authored).toMatchObject([{ sessionId, content: { role: 'user', content: { type: 'text', text: 'Keep the admitted key' } } }]);
  } finally { http.mockRestore(); }
});

function createInventory(params?: {
  pages?: Readonly<Record<string, readonly RawSessionListRow[]>>;
  archivedPages?: Readonly<Record<string, readonly RawSessionListRow[]>>;
  currentSessionId?: string;
  isCurrent?: () => boolean;
}) {
  const pages = params?.pages ?? {
    first: [rawSession({ id: 'session-current', active: true })],
  };
  const fetchPage = vi.fn(async ({ cursor, archivedOnly }: { cursor?: string; archivedOnly?: boolean }) => {
    const selectedPages = archivedOnly ? (params?.archivedPages ?? {}) : pages;
    const key = cursor ?? 'first';
    const items = [...(selectedPages[key] ?? [])];
    const keys = Object.keys(selectedPages);
    const index = keys.indexOf(key);
    const next = index >= 0 && index + 1 < keys.length ? keys[index + 1] : null;
    return { sessions: items, nextCursor: next, hasNext: next !== null };
  });
  const all = [...Object.values(pages).flat(), ...Object.values(params?.archivedPages ?? {}).flat()];
  const fetchById = vi.fn(async ({ sessionId }: { sessionId: string }) =>
    all.find((item) => item.id === sessionId) as RawSessionRecord | undefined ?? null);

  return {
    fetchPage,
    fetchById,
    inventory: createTestPluginSessionsInventory({
      credentials,
      currentSessionId: params?.currentSessionId ?? 'session-current',
      isCurrent: params?.isCurrent ?? (() => true),
      readStoragePolicy: async () => 'optional',
      fetchPage,
      fetchById,
      messageWatchRetryIntervalMs: 5,
    }),
  };
}

describe('plugin sessions inventory public service boundary', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('lists and watches all ordinary pages when the oldest Session is pinned', async () => {
    const channel = await createRequesterCurrentnessSocketHarness();
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'pinned-inventory' })).toString('base64url')}.signature`;
    const rows = Array.from({ length: 101 }, (_, index) => rawSession({
      id: `session-${index}`, updatedAt: 200 - index,
    }));
    const pinned = rows[100]!;
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const request = new URL(url);
      if (request.pathname === '/v1/account/encryption/currentness') {
        return { status: 200, data: plainAccountEncryptionCurrentness };
      }
      if (request.pathname === '/v2/changes') {
        return { status: 200, data: { changes: [], nextCursor: 1 } };
      }
      if (request.pathname === '/v2/sessions/archived') {
        return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
      }
      if (request.pathname === '/v2/sessions') {
        const offset = Number(request.searchParams.get('cursor') ?? 0);
        const limit = Number(request.searchParams.get('limit'));
        const ordinaryPage = rows.slice(offset, offset + limit);
        const nextOffset = offset + ordinaryPage.length;
        const hasNext = nextOffset < rows.length;
        // The Home prepends an off-page pin without moving the ordinary cursor.
        const sessions = offset === 0 && request.searchParams.get('includePinned') !== 'false'
          ? [pinned, ...ordinaryPage] : ordinaryPage;
        return { status: 200, data: {
          sessions: sessions.map(createCompactSessionListRowFixture),
          nextCursor: hasNext ? String(nextOffset) : null,
          hasNext,
        } };
      }
      throw new Error(`Unexpected inventory HTTP ${url}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url: string, request) => {
      if (new URL(url).pathname !== '/v2/sessions/read-batch') throw new Error(`Unexpected inventory HTTP ${url}`);
      return { status: 200, data: createSessionReadBatchResponseFixture({ request, sessions: rows }) };
    });

    const inventory = createTestPluginSessionsInventory({
      credentials: { token, encryption: null }, currentSessionId: null, isCurrent: () => true,
      readStoragePolicy: async () => 'optional', readAccountEncryptionCurrentness: undefined,
    });
    const firstEvent = Promise.withResolvers<SessionWatchEvent>();
    const subscription = inventory.watch({}, firstEvent.resolve);
    try {
      await expect.soft(inventory.list({ limit: 1 })).resolves.toMatchObject({
        items: [{ id: rows[0]!.id }], nextCursor: expect.any(String),
      });
      const snapshot = await firstEvent.promise;
      expect(snapshot.kind).toBe('snapshot');
      if (snapshot.kind === 'snapshot') expect(snapshot.items.map(item => item.id)).toEqual(rows.map(row => row.id));
    } finally {
      subscription.dispose();
      await channel.close();
    }
  });

  it('parks 4 independent watches over 1,000 Sessions for 300 seconds with no inventory reads or stringify passes', async () => {
    const channel = await createRequesterCurrentnessSocketHarness();
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'l2a-idle' })).toString('base64url')}.signature`;
    const rows = Array.from({ length: 1_000 }, (_, index) => rawSession({ id: `session-${index}` }));
    const fetchPage = vi.fn(async ({ archivedOnly, cursor, limit = 100 }: { archivedOnly?: boolean; cursor?: string; limit?: number }) => {
      const offset = Number(cursor ?? 0);
      const next = !archivedOnly && offset + limit < rows.length ? String(offset + limit) : null;
      return { sessions: archivedOnly ? [] : rows.slice(offset, offset + limit), nextCursor: next, hasNext: next !== null };
    });
    const fetchById = vi.fn(async ({ sessionId }: { sessionId: string }) => rows.find(row => row.id === sessionId) ?? null);
    const http = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const requestUrl = new URL(url);
      if (requestUrl.pathname === '/v1/account/encryption/currentness') return { status: 200, data: plainAccountEncryptionCurrentness };
      if (requestUrl.pathname === '/v2/changes') return { status: 200, data: { changes: [], nextCursor: 1 } };
      throw new Error(`Unexpected inventory HTTP ${url}`);
    });
    const events: SessionWatchEvent[][] = Array.from({ length: 4 }, () => []);
    // The daemon's incumbent transport uses real liveness time. Fake only timers
    // installed by watches, so 300 virtual seconds cannot manufacture a lost connection.
    const holder = acquireRequesterAccountEncryptionCurrentness({ accountId: 'l2a-idle', token,
      serverBaseUrl: resolveServerHttpBaseUrl() });
    const subscriptions: Disposable[] = [];
    try {
      await holder.read();
      await channel.settleTransport();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      for (const output of events) subscriptions.push(createTestPluginSessionsInventory({
        credentials: { token, encryption: null }, currentSessionId: null, isCurrent: () => true,
        readStoragePolicy: async () => 'optional', fetchPage, fetchById,
        readAccountEncryptionCurrentness: undefined,
      }).watch({}, event => output.push(event)));
      await vi.waitFor(() => expect(events.map(output => output[0]?.kind)).toEqual(Array(4).fill('snapshot')));
      if (channel.clients.length) await channel.settleTransport();
      fetchPage.mockClear(); http.mockClear();
      let summaryStringifies = 0;
      const serialize = JSON.stringify;
      const stringify = vi.spyOn(JSON, 'stringify').mockImplementation((...args: Parameters<typeof JSON.stringify>) => {
        if (args[0] !== null && typeof args[0] === 'object' && 'runtimeAvailability' in args[0]) summaryStringifies++;
        stringify.mockClear();
        return serialize(...args);
      });
      // Refute the polling implementation at its first tick; GREEN still proves the full five-minute contract.
      await vi.advanceTimersByTimeAsync(1_000);
      expect({ inventoryPages: fetchPage.mock.calls.length, httpReads: http.mock.calls.length, summaryStringifies })
        .toEqual({ inventoryPages: 0, httpReads: 0, summaryStringifies: 0 });
      await vi.advanceTimersByTimeAsync(299_000);
      const cost = { inventoryPages: fetchPage.mock.calls.length,
        currentnessReads: http.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v1/account/encryption/currentness').length,
        httpReads: http.mock.calls.length, summaryStringifies };
      vi.useRealTimers(); stringify.mockRestore();
      expect(cost).toEqual({ inventoryPages: 0, currentnessReads: 0, httpReads: 0, summaryStringifies: 0 });
      expect(events.map(output => output.length)).toEqual([1, 1, 1, 1]);
      expect(channel.clients).toHaveLength(1);
      expect(channel.clients.every(client => client.connected)).toBe(true);
    } finally {
      vi.useRealTimers(); subscriptions.forEach(subscription => subscription.dispose()); await holder.dispose(); await channel.close();
    }
  });

  it('reads only the selected Session at baseline and on changes, ignoring other Session bodies', async () => {
    const channel = await createRequesterCurrentnessSocketHarness();
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'exact-session-inventory' })).toString('base64url')}.signature`;
    let row = rawSession({ id: 'held-bot', updatedAt: 10 });
    const unrelated = rawSession({ id: 'unrelated-session' });
    let cursor = 1;
    const changes: ChangeEntry[] = [];
    const fetchPage = vi.fn(async ({ archivedOnly }: { archivedOnly?: boolean }) => ({
      sessions: archivedOnly ? [] : [row, unrelated], nextCursor: null, hasNext: false,
    }));
    const fetchById = vi.fn(async ({ sessionId }: { sessionId: string }) => sessionId === row.id ? row : unrelated);
    const feedReads: number[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const requestUrl = new URL(url);
      if (requestUrl.pathname === '/v1/account/encryption/currentness') return { status: 200, data: plainAccountEncryptionCurrentness };
      if (requestUrl.pathname === '/v2/changes') {
        const after = Number(requestUrl.searchParams.get('after') ?? 0);
        feedReads.push(after);
        return { status: 200, data: { changes: changes.filter(change => change.cursor > after), nextCursor: cursor } };
      }
      throw new Error(`Unexpected inventory HTTP ${url}`);
    });
    const events: SessionWatchEvent[] = [];
    const subscription = createTestPluginSessionsInventory({
      credentials: { token, encryption: null }, currentSessionId: null, isCurrent: () => true,
      readStoragePolicy: async () => 'optional', fetchPage, fetchById,
      readAccountEncryptionCurrentness: undefined,
    }).watch({ sessionId: row.id }, event => events.push(event));
    const change = async (entityId: string) => {
      const before = feedReads.length;
      changes.push({ kind: 'session', entityId, cursor: ++cursor, changedAt: cursor });
      await channel.hintAccountChange(cursor);
      await vi.waitFor(() => expect(feedReads.length).toBeGreaterThan(before));
    };
    try {
      await vi.waitFor(() => expect(events[0]?.kind).toBe('snapshot'));
      expect(fetchPage).not.toHaveBeenCalled();
      expect(events[0]).toMatchObject({ kind: 'snapshot', items: [{ id: row.id }] });
      await change(unrelated.id);
      row = rawSession({ id: row.id, updatedAt: 20 });
      await change(row.id);
      await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ kind: 'upserted', item: { updatedAtMs: 20 } }));
      expect(fetchById.mock.calls.map(([request]) => request.sessionId)).toEqual([row.id, row.id]);
      expect(events.map(event => event.kind)).toEqual(['snapshot', 'upserted']);
    } finally {
      subscription.dispose();
      await channel.close();
    }
  });

  it('shares exact Session changes and one reconnect catch-up while preserving filters and credential retirement', async () => {
    const channel = await createRequesterCurrentnessSocketHarness();
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'l2a-changes' })).toString('base64url')}.signature`;
    let row: RawSessionRecord | null = rawSession({ id: 'changing-session' });
    let cursor = 1;
    let authenticated = true;
    const changes: ChangeEntry[] = [];
    const fetchPage = vi.fn(async ({ archivedOnly }: { archivedOnly?: boolean }) => ({
      sessions: !archivedOnly && row ? [row] : [], nextCursor: null, hasNext: false,
    }));
    const fetchById = vi.fn(async () => row);
    const feedReads: number[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const requestUrl = new URL(url);
      if (requestUrl.pathname === '/v1/account/encryption/currentness') return { status: 200, data: plainAccountEncryptionCurrentness };
      if (requestUrl.pathname === '/v2/changes') {
        const after = Number(requestUrl.searchParams.get('after') ?? 0);
        feedReads.push(after);
        return { status: 200, data: { changes: changes.filter(change => change.cursor > after), nextCursor: cursor } };
      }
      throw new Error(`Unexpected inventory HTTP ${url}`);
    });
    const events: SessionWatchEvent[][] = Array.from({ length: 4 }, () => []);
    const queries = [{}, { machineId: 'machine-a' }, { state: 'stopped' as const }, {}];
    const subscriptions = events.map((output, index) => createTestPluginSessionsInventory({
      credentials: { token, encryption: null }, currentSessionId: null, isCurrent: () => true,
      ...(index === 1 ? { readCredentials: async () => authenticated ? { token, encryption: null } : null } : {}),
      ...(index === 3 ? { sessionScopes: [{ access: ['read'] as const, machineIds: ['machine-b'] }] } : {}),
      readStoragePolicy: async () => 'optional', fetchPage, fetchById,
      readAccountEncryptionCurrentness: undefined,
    }).watch(queries[index], event => output.push(event)));
    const change = async () => {
      changes.push({ kind: 'session', entityId: 'changing-session', cursor: ++cursor, changedAt: cursor });
      await channel.hintAccountChange(cursor);
    };
    try {
      await vi.waitFor(() => expect(events.map(output => output[0]?.kind)).toEqual(Array(4).fill('snapshot')));
      await channel.settleTransport();
      expect(channel.clients).toHaveLength(1);
      expect(fetchPage).toHaveBeenCalledTimes(2);
      expect(events[3][0]).toMatchObject({ kind: 'snapshot', items: [] });
      fetchById.mockClear();
      row = rawSession({ id: 'changing-session', active: true, updatedAt: 40 });
      await change();
      await vi.waitFor(() => expect(events.map(output => output.at(-1)?.kind)).toEqual(['upserted', 'upserted', 'removed', 'snapshot']));
      expect(fetchById).toHaveBeenCalledTimes(1);
      expect(events.map(output => output.length)).toEqual([2, 2, 2, 1]);
      await change();
      await vi.waitFor(() => expect(fetchById).toHaveBeenCalledTimes(2));
      expect(events.map(output => output.length)).toEqual([2, 2, 2, 1]);
      await channel.disconnect();
      await vi.waitFor(() => expect(events.map(output => output.at(-1)?.kind)).toEqual(Array(4).fill('resyncRequired')));
      row = rawSession({ id: 'changing-session', active: true, updatedAt: 60 });
      changes.push({ kind: 'session', entityId: row.id, cursor: ++cursor, changedAt: cursor });
      const readsBeforeReconnect = feedReads.length;
      await channel.reconnect();
      await vi.waitFor(() => expect(events[0].at(-1)).toMatchObject({ kind: 'upserted', item: { updatedAtMs: 60 } }));
      expect(feedReads.length - readsBeforeReconnect).toBe(1);
      expect(events.map(output => output.length)).toEqual([4, 4, 3, 2]);
      authenticated = false;
      row = rawSession({ id: 'changing-session', active: true, updatedAt: 80 });
      await change();
      await vi.waitFor(() => expect(events[0].at(-1)).toMatchObject({ item: { updatedAtMs: 80 } }));
      expect(events[1].at(-1)).toMatchObject({ kind: 'resyncRequired' });
      expect(events[1]).not.toContainEqual(expect.objectContaining({ item: expect.objectContaining({ updatedAtMs: 80 }) }));
      row = null;
      await change();
      await vi.waitFor(() => expect(events[0].at(-1)).toMatchObject({ kind: 'removed', id: 'changing-session' }));
      expect(events[0].map(event => event.revision)).toEqual(['1', '2', '3', '4', '5', '6']);
    } finally { subscriptions.forEach(subscription => subscription.dispose()); await channel.close(); }
  });

  it('shares cursor-gap recovery and keeps other watchers alive when the first occurrence aborts during the snapshot', async () => {
    const channel = await createRequesterCurrentnessSocketHarness();
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'l2a-gap' })).toString('base64url')}.signature`;
    let row = rawSession({ id: 'gap-session' });
    let gap = false;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const fetchPage = vi.fn(async ({ archivedOnly }: { archivedOnly?: boolean }) => {
      await held;
      return { sessions: archivedOnly ? [] : [row], nextCursor: null, hasNext: false };
    });
    let feedReads = 0;
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const requestUrl = new URL(url);
      if (requestUrl.pathname === '/v1/account/encryption/currentness') return { status: 200, data: plainAccountEncryptionCurrentness };
      if (requestUrl.pathname === '/v2/changes') {
        feedReads++;
        if (gap) { gap = false; return { status: 410, data: { error: 'cursor-gone', currentCursor: 9 } }; }
        return { status: 200, data: { changes: [], nextCursor: 1 } };
      }
      throw new Error(`Unexpected inventory HTTP ${url}`);
    });
    const firstLifetime = new AbortController();
    const first: SessionWatchEvent[] = [];
    const second: SessionWatchEvent[] = [];
    const watches = [first, second].map((events, index) => createTestPluginSessionsInventory({
      credentials: { token, encryption: null }, currentSessionId: null, isCurrent: () => true,
      ...(index === 0 ? { signal: firstLifetime.signal } : {}),
      readStoragePolicy: async () => 'optional', fetchPage, fetchById: async () => row,
    }).watch({}, event => events.push(event)));
    try {
      await vi.waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(1));
      firstLifetime.abort(); release();
      await vi.waitFor(() => expect(second[0]).toMatchObject({ kind: 'snapshot', items: [{ id: row.id }] }));
      expect(first).toEqual([]);
      expect(channel.clients).toHaveLength(1);
      fetchPage.mockClear();
      const beforeGap = feedReads;
      row = rawSession({ id: row.id, updatedAt: 70 }); gap = true;
      await channel.hintAccountChange(9);
      await vi.waitFor(() => expect(second.at(-1)).toMatchObject({ kind: 'upserted', item: { updatedAtMs: 70 } }));
      expect(feedReads - beforeGap).toBe(1);
      expect(fetchPage).toHaveBeenCalledTimes(2);
      expect(second.map(event => event.revision)).toEqual(['1', '2']);
    } finally { release(); watches.forEach(watch => watch.dispose()); await channel.close(); }
  });

  it('keeps a pushed offline transition when an equal-clock Session read completes later', async () => {
    const channel = await createRequesterCurrentnessSocketHarness();
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'l2a-presence' })).toString('base64url')}.signature`;
    const row = rawSession({ id: 'presence-session', active: true, activeAt: 100 });
    let cursor = 1;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const fetchById = vi.fn(async () => { await held; return { ...row, updatedAt: 40 }; });
    const http = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const requestUrl = new URL(url);
      if (requestUrl.pathname === '/v1/account/encryption/currentness') return { status: 200, data: plainAccountEncryptionCurrentness };
      if (requestUrl.pathname === '/v2/changes') return { status: 200, data: {
        changes: cursor > Number(requestUrl.searchParams.get('after') ?? 0) && cursor > 1
          ? [{ cursor, kind: 'session', entityId: row.id, changedAt: cursor }] : [], nextCursor: cursor,
      } };
      throw new Error(`Unexpected inventory HTTP ${url}`);
    });
    const events: SessionWatchEvent[] = [];
    const watch = createTestPluginSessionsInventory({ credentials: { token, encryption: null }, currentSessionId: null,
      isCurrent: () => true, readStoragePolicy: async () => 'optional', fetchById,
      fetchPage: async ({ archivedOnly }) => ({ sessions: archivedOnly ? [] : [row], nextCursor: null, hasNext: false }),
    }).watch({}, event => events.push(event));
    const activity = async (active: boolean) => {
      for (const peer of channel.server.sockets.sockets.values()) peer.emit('ephemeral', { type: 'activity', id: row.id, active, activeAt: 100 });
      await channel.pushProfile('l2a-presence');
    };
    try {
      await vi.waitFor(() => expect(events[0]).toMatchObject({ kind: 'snapshot' }));
      await activity(false);
      await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ kind: 'upserted', item: { state: 'stopped' } }));
      const reads = http.mock.calls.length;
      for (let beat = 0; beat < 20; beat++) await activity(false);
      expect(events).toHaveLength(2);
      expect(http).toHaveBeenCalledTimes(reads);
      cursor = 2; await channel.hintAccountChange(cursor);
      await vi.waitFor(() => expect(fetchById).toHaveBeenCalledTimes(1));
      release();
      await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ kind: 'upserted', item: { updatedAtMs: 40 } }));
      expect(events.at(-1)).toMatchObject({ item: { state: 'stopped', runtimeAvailability: { status: 'unavailable', code: 'session_runtime_inactive' } } });
    } finally { release(); watch.dispose(); await channel.close(); }
  });

  it('fences a held disclosure after Account currentness changes and recovers through the same feed', async () => {
    const channel = await createRequesterCurrentnessSocketHarness();
    const accountId = 'l2a-disclosure';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    let row = rawSession({ id: 'disclosure-session' });
    let fact = plainAccountEncryptionCurrentness;
    let cursor = 1;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const fetchById = vi.fn(async () => { const captured = row; await held; return captured; });
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const requestUrl = new URL(url);
      if (requestUrl.pathname === '/v1/account/encryption/currentness') return { status: 200, data: fact };
      if (requestUrl.pathname === '/v2/changes') return { status: 200, data: {
        changes: cursor > Number(requestUrl.searchParams.get('after') ?? 0) && cursor > 1
          ? [{ cursor, kind: 'session', entityId: row.id, changedAt: cursor }] : [], nextCursor: cursor,
      } };
      throw new Error(`Unexpected inventory HTTP ${url}`);
    });
    const events: SessionWatchEvent[] = [];
    const watch = createTestPluginSessionsInventory({ credentials: { token, encryption: null }, currentSessionId: null,
      isCurrent: () => true, readStoragePolicy: async () => 'optional', fetchById,
      fetchPage: async ({ archivedOnly }) => ({ sessions: archivedOnly ? [] : [row], nextCursor: null, hasNext: false }),
    }).watch({}, event => events.push(event));
    try {
      await vi.waitFor(() => expect(events[0]).toMatchObject({ kind: 'snapshot' }));
      row = rawSession({ id: row.id, updatedAt: 40 }); cursor = 2;
      await channel.hintAccountChange(cursor);
      await vi.waitFor(() => expect(fetchById).toHaveBeenCalledTimes(1));
      row = rawSession({ id: row.id, updatedAt: 80 });
      fact = { ...fact, updatedAt: 2 };
      await channel.push(accountId, fact);
      await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ kind: 'upserted', item: { updatedAtMs: 80 } }));
      release();
      await channel.pushProfile(accountId);
      expect(events).toHaveLength(2);
      expect(events).not.toContainEqual(expect.objectContaining({ item: expect.objectContaining({ updatedAtMs: 40 }) }));
    } finally { release(); watch.dispose(); await channel.close(); }
  });

  it('reads every Session changed by one feed delivery through one batch read', async () => {
    const channel = await createRequesterCurrentnessSocketHarness();
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'l2a-batch' })).toString('base64url')}.signature`;
    let rows = ['batch-a', 'batch-b', 'batch-c'].map(id => rawSession({ id }));
    let cursor = 1;
    const fetchById = vi.fn(async ({ sessionId }: { sessionId: string }) => rows.find(row => row.id === sessionId) ?? null);
    const fetchByIds = vi.fn(async ({ sessionIds }: { sessionIds: readonly string[] }) =>
      new Map(sessionIds.map(id => [id, rows.find(row => row.id === id) ?? null] as const)));
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const requestUrl = new URL(url);
      if (requestUrl.pathname === '/v1/account/encryption/currentness') return { status: 200, data: plainAccountEncryptionCurrentness };
      if (requestUrl.pathname === '/v2/changes') {
        const after = Number(requestUrl.searchParams.get('after') ?? 0);
        return { status: 200, data: { nextCursor: cursor, changes: cursor > 1 && after < cursor
          ? rows.map((row, index) => ({ kind: 'session', entityId: row.id, cursor: cursor - 2 + index, changedAt: cursor })) : [] } };
      }
      throw new Error(`Unexpected inventory HTTP ${url}`);
    });
    const events: SessionWatchEvent[] = [];
    const watch = createTestPluginSessionsInventory({ credentials: { token, encryption: null }, currentSessionId: null,
      isCurrent: () => true, readStoragePolicy: async () => 'optional', fetchById, fetchByIds,
      fetchPage: async ({ archivedOnly }) => ({ sessions: archivedOnly ? [] : rows, nextCursor: null, hasNext: false }),
    }).watch({}, event => events.push(event));
    try {
      await vi.waitFor(() => expect(events[0]).toMatchObject({ kind: 'snapshot' }));
      rows = rows.map(row => ({ ...row, updatedAt: 50 }));
      cursor = 4; await channel.hintAccountChange(cursor);
      await vi.waitFor(() => expect(events.filter(event => event.kind === 'upserted')).toHaveLength(3));
      expect({ singleReads: fetchById.mock.calls.length, batchReads: fetchByIds.mock.calls.length })
        .toEqual({ singleReads: 0, batchReads: 1 });
      expect(fetchByIds.mock.calls[0]?.[0].sessionIds).toEqual(['batch-a', 'batch-b', 'batch-c']);
    } finally { watch.dispose(); await channel.close(); }
  });

  it('reports a terminal watch authentication failure and settles without re-polling', async () => {
    const socket = createWatchSocket();
    socket.connect.mockImplementation(() => {
      socket.emit('connect_error', createAuthenticationHttpStatusError(401, 'Rejected credential'));
    });
    vi.spyOn(sessionSockets, 'createUserScopedSocketConnection').mockImplementation(() => {
      // Genuine network boundary: exercise the real socket adapter and connection supervisor.
      return { socket, transport: createSocketTransportAdapter(socket) } as unknown as ReturnType<typeof sessionSockets.createUserScopedSocketConnection>;
    });
    const http = vi.spyOn(axios, 'get').mockRejectedValue(new Error('Unauthenticated watch must not disclose inventory'));
    const fetchPage = vi.fn(async () => ({ sessions: [], nextCursor: null, hasNext: false }));
    const events: SessionWatchEvent[] = [];
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'l2a-rejected' })).toString('base64url')}.signature`;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const watch = createTestPluginSessionsInventory({ credentials: { token, encryption: null }, currentSessionId: null,
      isCurrent: () => true, fetchPage, fetchById: async () => null,
    }).watch({}, event => events.push(event));
    try {
      await vi.waitFor(() => expect(events.map(event => event.kind)).toEqual(['resyncRequired']));
      await vi.advanceTimersByTimeAsync(300_000);
      expect(socket.connect).toHaveBeenCalledTimes(1);
      expect(fetchPage).not.toHaveBeenCalled();
      expect(http).not.toHaveBeenCalled();
      expect(events).toHaveLength(1);
    } finally { watch.dispose(); vi.useRealTimers(); }
  });

  it('projects attested-context presence only from opened protected Session facts', async () => {
    const attestedContext = { externalPrincipalId: 'sales@batiplus.ch', sourceMessageId: '<birth@example.test>' };
    const ownerMetadata = (attested: boolean) => createPlainSessionOwnerMetadataEnvelopeV1(
      SessionOwnerMetadataV1Schema.parse({
        v: 1, workspace: { path: '/repo', host: 'host' },
        system: attested ? { attestedContext } : {},
      }),
    );
    const harness = createInventory({ pages: { first: [
      rawSession({ id: 'attested', metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }), ownerMetadata: ownerMetadata(true) }),
      rawSession({ id: 'unattested', metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }), ownerMetadata: ownerMetadata(false) }),
      rawSession({ id: 'unknown', metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }), ownerMetadata: null }),
    ] } });
    const page = await harness.inventory.list();
    expect(page.items).toEqual([
      expect.objectContaining({ id: 'attested', hasAttestedContext: true }),
      expect.objectContaining({ id: 'unattested', hasAttestedContext: false }),
      expect.objectContaining({ id: 'unknown' }),
    ]);
    expect(page.items[2]).not.toHaveProperty('hasAttestedContext');
    const session = await harness.inventory.get('attested');
    expect(await session?.summary()).toMatchObject({ hasAttestedContext: true });
  });

  it('cancels the SDK Session detail request with a typed abort', async () => {
    const request = Promise.withResolvers<never>();
    const started = Promise.withResolvers<void>();
    const controller = new AbortController();
    const inventory = createTestPluginSessionsInventory({
      credentials, isCurrent: () => true, currentSessionId: null,
      readStoragePolicy: async () => 'optional',
      fetchById: async ({ signal }) => {
        signal?.addEventListener('abort', () => request.reject(new axios.CanceledError()), { once: true });
        started.resolve();
        return await request.promise;
      },
    });
    let outcome: unknown;
    const read = inventory.get('session-bound', { signal: controller.signal }).then(
      result => { outcome = result; },
      error => { outcome = error; },
    );
    try {
      await started.promise;
      controller.abort();
      await expect.poll(() => outcome).toMatchObject({ code: 'plugin_operation_aborted' });
    } finally {
      request.reject(new Error('Test request released'));
      await read;
    }
  });

  it('represents an invocation without a bound Session as current null', () => {
    const inventory = createTestPluginSessionsInventory({
      credentials,
      currentSessionId: null,
      isCurrent: () => true,
      readStoragePolicy: async () => 'optional',
      fetchPage: async () => ({ sessions: [], nextCursor: null, hasNext: false }),
      fetchById: async () => null,
    });

    expect(inventory.current).toBeNull();
  });

  it('projects the exact bound Session destination without inventory or extra Session reads, and retains context when Home evidence is unavailable', async () => {
    const features = { status: 'ready' as const, features: FeaturesResponseSchema.parse({ features: {},
      capabilities: { serverIdentity: { serverIdentityId: 'srv_bound_home' } } }) };
    let ready = true;
    const fetchById = vi.fn(async () => rawSession({ id: 'session-bound', active: true }));
    const fetchPage = vi.fn(async () => ({ sessions: [], nextCursor: null, hasNext: false }));
    const inventory = createTestPluginSessionsInventory({ credentials, currentSessionId: 'session-bound',
      isCurrent: () => true, readStoragePolicy: async () => 'optional', fetchById, fetchPage,
      resolveServerFeaturesSnapshot: () => ready ? features : undefined,
      serverUrl: 'https://bound.example.test',
    });
    const summary = await inventory.current!.summary();
    expect(summary).toMatchObject({ id: 'session-bound', address: {
      sessionId: 'session-bound', serverId: 'srv_bound_home', serverUrl: 'https://bound.example.test' } });
    expect(fetchById).toHaveBeenCalledTimes(1);
    expect(fetchPage).not.toHaveBeenCalled();
    ready = false;
    const unavailable = await inventory.current!.summary();
    expect(unavailable).toMatchObject({ id: 'session-bound', state: 'active' });
    expect(unavailable).not.toHaveProperty('address');
    expect(unavailable).not.toHaveProperty('serverId');
    const localOnly = createTestPluginSessionsInventory({ credentials, currentSessionId: 'session-bound',
      isCurrent: () => true, readStoragePolicy: async () => 'optional', fetchById, fetchPage,
      resolveServerFeaturesSnapshot: () => features, serverUrl: 'http://127.0.0.1:43123' });
    const localSummary = await localOnly.current!.summary();
    expect(localSummary).toMatchObject({ id: 'session-bound', state: 'active', serverId: 'srv_bound_home' });
    expect(localSummary).not.toHaveProperty('address');
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it('gives the SEO Turn context its Session with one current read per Turn', async () => {
    const fetchById = vi.fn(async () => rawSession({ id: 'session-bound', active: true,
      metadata: JSON.stringify({ machineId: 'machine-a', flavor: 'claude' }) }));
    const sessions = createTestPluginSessionsInventory({ credentials, currentSessionId: 'session-bound',
      isCurrent: () => true, readStoragePolicy: async () => 'optional', fetchById,
      fetchPage: async () => ({ sessions: [], nextCursor: null, hasNext: false }) });
    const composeTurn = () => composeSeoProjectContext({ payload: { sessionId: 'session-bound', agentId: 'claude',
      runtimeFamily: 'hostSession', declaredToolIds: [], declaredPromptAssetIds: [] } },
    { services: { sessions }, signal: new AbortController().signal } as unknown as PluginInvocationContext);
    await composeTurn();
    expect(fetchById).toHaveBeenCalledTimes(1);
    await composeTurn();
    expect(fetchById).toHaveBeenCalledTimes(2);
  });

  it('fails closed when no final Session HostAccess scope was bound', async () => {
    const inventory = createTestPluginSessionsInventory({
      credentials,
      currentSessionId: 'session-current',
      sessionScopes: [],
      isCurrent: () => true,
      readStoragePolicy: async () => 'optional',
      fetchPage: async () => ({ sessions: [], nextCursor: null, hasNext: false }),
      fetchById: async () => null,
    });

    expect(inventory.current).toBeNull();
    await expect(inventory.list()).rejects.toMatchObject({
      code: 'plugin_session_scope_unavailable',
    });
  });

  it('mints handle-local capabilities once while guarding the public handles', async () => {
    const createHandleCapabilities = vi.fn(({ sessionId }: { sessionId: string }) => {
      const subagents = Object.freeze({
        capabilities: () => Object.freeze({
          list: Object.freeze({ status: 'available' as const }),
          observe: Object.freeze({ status: 'unavailable' as const, code: 'test_unavailable' }),
          watch: Object.freeze({ status: 'unavailable' as const, code: 'test_unavailable' }),
        }),
        list: async () => Object.freeze({ items: Object.freeze([]) }),
        get: async () => null,
        observe: async () => {
          throw new Error('not used');
        },
        watch: () => Object.freeze({ dispose() {} }),
      }) satisfies PluginSubagentsHostService;
      const records = Object.freeze({
        async listSystemRecords() {
          throw new Error('test_system_records_not_used');
        },
        async upsertSystemRecord() {
          throw new Error('test_system_records_not_used');
        },
        async readSystemRecord() {
          throw new Error('test_system_records_not_used');
        },
        async deleteSystemRecord() {
          throw new Error('test_system_records_not_used');
        },
      }) satisfies Pick<
        PluginSessionHandleCapabilities,
        | 'listSystemRecords'
        | 'upsertSystemRecord'
        | 'readSystemRecord'
        | 'deleteSystemRecord'
      >;
      return Object.freeze({ ...records, subagents });
    });
    const currentRow = rawSession({ id: 'session-current', active: true });
    const targetRow = rawSession({ id: 'session-target' });
    const inventory = createTestPluginSessionsInventory({
      credentials,
      currentSessionId: currentRow.id,
      isCurrent: () => true,
      readStoragePolicy: async () => 'optional',
      fetchPage: async () => ({ sessions: [currentRow, targetRow], nextCursor: null, hasNext: false }),
      fetchById: async ({ sessionId }) => (
        sessionId === currentRow.id ? currentRow : sessionId === targetRow.id ? targetRow : null
      ),
      createHandleCapabilities,
    });

    const target = await inventory.get(targetRow.id);

    expect(inventory.subagents).toBe(inventory.current?.subagents);
    expect(inventory.current?.subagents).toBeDefined();
    expect(target?.subagents).toBeDefined();
    expect(inventory.current?.listSystemRecords).toEqual(expect.any(Function));
    expect(inventory.current?.upsertSystemRecord).toEqual(expect.any(Function));
    expect(inventory.current?.readSystemRecord).toEqual(expect.any(Function));
    expect(inventory.current?.deleteSystemRecord).toEqual(expect.any(Function));
    expect(target?.listSystemRecords).toEqual(expect.any(Function));
    expect(target?.upsertSystemRecord).toEqual(expect.any(Function));
    expect(target?.readSystemRecord).toEqual(expect.any(Function));
    expect(target?.deleteSystemRecord).toEqual(expect.any(Function));
    expect(createHandleCapabilities.mock.calls.map(([context]) => context.sessionId)).toEqual([
      currentRow.id,
      targetRow.id,
    ]);
  });

  it('publishes bounded Subagent reads to plugins and keeps the Agent-runner observation writer host-internal', async () => {
    const observedSubagent = Object.freeze({
      id: 'subagent-1',
      parentSessionId: 'session-current',
      status: 'running' as const,
      updatedAtMs: 5,
    });
    const observe = vi.fn(async () => observedSubagent);
    const inventory = createTestPluginSessionsInventory({
      credentials,
      currentSessionId: 'session-current',
      isCurrent: () => true,
      readStoragePolicy: async () => 'optional',
      fetchPage: async () => ({ sessions: [], nextCursor: null, hasNext: false }),
      fetchById: async () => rawSession({ id: 'session-current', active: true }),
      createHandleCapabilities: () => Object.freeze({
        subagents: Object.freeze({
          capabilities: () => Object.freeze({
            list: Object.freeze({ status: 'available' as const }),
            observe: Object.freeze({ status: 'available' as const }),
            watch: Object.freeze({ status: 'available' as const }),
          }),
          list: async () => Object.freeze({ items: Object.freeze([observedSubagent]) }),
          get: async () => observedSubagent,
          observe,
          watch: () => Object.freeze({ dispose() {} }),
        }),
      }),
    });

    const publicReads = inventory.subagents;
    expect(Object.keys(publicReads).sort()).toEqual(['get', 'list', 'watch']);
    expect(Object.keys(inventory.current!.subagents).sort())
      .toEqual(['get', 'list', 'watch']);
    expect(inventory.current).not.toHaveProperty('subagentObservation');

    const subagentObservation = readPluginSessionsSubagentObservation(inventory);
    if (!subagentObservation) throw new Error('Expected host Subagent observation publisher');
    await expect(subagentObservation.observe({
      observationId: 'child',
      status: 'running',
    })).resolves.toEqual(observedSubagent);
    expect(observe).toHaveBeenCalledTimes(1);
  });

  it('exposes title mutation only on the host-stamped current Session handle', async () => {
    const setDisplayTitle = vi.fn(async () => undefined);
    const inventory = createTestPluginSessionsInventory({
      credentials,
      currentSessionId: 'session-current',
      isCurrent: () => true,
      readStoragePolicy: async () => 'optional',
      fetchPage: async () => ({ sessions: [], nextCursor: null, hasNext: false }),
      fetchById: async () => rawSession({ id: 'session-current', active: true }),
      createHandleCapabilities: () => Object.freeze({ setDisplayTitle }),
    });

    await inventory.current!.setDisplayTitle('Renamed');
    expect(setDisplayTitle).toHaveBeenCalledWith('Renamed', undefined);
    expect('setDisplayTitle' in (await inventory.get('session-current'))!).toBe(false);
  });

  it('lists the authorized global inventory across machines with filters and opaque pagination', async () => {
    const other = rawSession({
      id: 'session-other',
      updatedAt: 30,
      metadata: JSON.stringify({ machineId: 'machine-b', projectId: 'project-b', flavor: 'codex' }),
    });
    const { inventory } = createInventory({
      pages: {
        first: [rawSession({ id: 'session-current', active: true })],
        second: [other],
      },
    });

    const first = await inventory.list({ limit: 1 });
    expect(first.items.map((item) => item.id)).toEqual(['session-current']);
    expect(first.nextCursor).toEqual(expect.stringMatching(/^plugin_sessions_v1_/));
    await expect(inventory.list({ cursor: first.nextCursor, limit: 1 })).resolves.toMatchObject({
      items: [{ id: 'session-other', machineId: 'machine-b', projectId: 'project-b', agentId: 'codex' }],
    });
    await expect(inventory.list({ machineId: 'machine-b' })).resolves.toMatchObject({
      items: [{ id: 'session-other' }],
    });
  });

  it('filters Session scope before list, get, mutation, control, and transcript disclosure', async () => {
    const inScope = rawSession({ id: 'session-in-scope', active: true });
    const outOfScope = rawSession({
      id: 'session-out-of-scope',
      active: true,
      metadata: JSON.stringify({
        machineId: 'machine-b',
        projectId: 'project-b',
        summary: { text: 'Out of scope' },
      }),
    });
    const executeMessageAction = vi.fn(async () => ({
      status: 'accepted' as const,
      localId: 'scope-test',
    }));
    const setDisplayTitle = vi.fn(async () => undefined);
    const get = vi.spyOn(axios, 'get').mockImplementation(async () => {
      throw new Error('Out-of-scope transcript access must not reach HTTP');
    });
    const inventory = createTestPluginSessionsInventory({
      credentials,
      currentSessionId: outOfScope.id,
      isCurrent: () => true,
      sessionScopes: [{
        access: ['read'],
        machineIds: ['machine-a'],
        projectIds: ['project-a'],
      }],
      readStoragePolicy: async () => 'optional',
      fetchPage: async ({ archivedOnly }) => ({
        sessions: archivedOnly ? [] : [inScope, outOfScope],
        nextCursor: null,
        hasNext: false,
      }),
      fetchById: async ({ sessionId }) => (
        sessionId === inScope.id ? inScope : sessionId === outOfScope.id ? outOfScope : null
      ),
      executeMessageAction,
      createHandleCapabilities: () => Object.freeze({ setDisplayTitle }),
      messageWatchRetryIntervalMs: 5,
    });

    await expect(inventory.list()).resolves.toMatchObject({
      items: [{ id: inScope.id }],
    });
    await expect(inventory.get(outOfScope.id)).resolves.toBeNull();
    const handle = await inventory.get(inScope.id);
    await expect(handle?.summary()).resolves.toMatchObject({ id: inScope.id });
    await expect(handle?.send({
      kind: 'userText',
      text: 'must not send',
      idempotencyKey: 'scope-read-only',
    })).rejects.toMatchObject({ code: 'plugin_session_scope_unavailable' });
    expect(executeMessageAction).not.toHaveBeenCalled();
    await expect(inventory.current?.setDisplayTitle('must not rename'))
      .rejects.toMatchObject({ code: 'plugin_session_scope_unavailable' });
    expect(setDisplayTitle).not.toHaveBeenCalled();

    const transcriptEvents: unknown[] = [];
    const subscription = inventory.current!.watch((event) => transcriptEvents.push(event));
    await new Promise((resolve) => setTimeout(resolve, 20));
    subscription.dispose();

    expect(transcriptEvents).toEqual([]);
    expect(get).not.toHaveBeenCalled();
  });

  it('keeps Session write and control scopes distinct on the same host-stamped handle', async () => {
    const row = rawSession({ id: 'session-current', active: true });
    const writeSend = vi.fn(async () => ({ status: 'accepted' as const, localId: 'write-1' }));
    const writeTitle = vi.fn(async () => undefined);
    const writeOnly = createTestPluginSessionsInventory({
      credentials,
      currentSessionId: row.id,
      isCurrent: () => true,
      sessionScopes: [{ access: ['write'] }],
      readStoragePolicy: async () => 'optional',
      fetchPage: async () => ({ sessions: [row], nextCursor: null, hasNext: false }),
      fetchById: async () => row,
      executeMessageAction: writeSend,
      createHandleCapabilities: () => Object.freeze({ setDisplayTitle: writeTitle }),
    });

    await expect(writeOnly.current!.send({
      kind: 'userText', text: 'allowed write', idempotencyKey: 'write-only-1',
    })).resolves.toEqual({ status: 'accepted', localId: 'write-1' });
    await expect(writeOnly.current!.setDisplayTitle('not control'))
      .rejects.toMatchObject({ code: 'plugin_session_scope_unavailable' });
    expect(writeSend).toHaveBeenCalledOnce();
    expect(writeTitle).not.toHaveBeenCalled();

    const controlSend = vi.fn(async () => ({ status: 'accepted' as const, localId: 'control-1' }));
    const controlTitle = vi.fn(async () => undefined);
    const controlOnly = createTestPluginSessionsInventory({
      credentials,
      currentSessionId: row.id,
      isCurrent: () => true,
      sessionScopes: [{ access: ['control'] }],
      readStoragePolicy: async () => 'optional',
      fetchPage: async () => ({ sessions: [row], nextCursor: null, hasNext: false }),
      fetchById: async () => row,
      executeMessageAction: controlSend,
      createHandleCapabilities: () => Object.freeze({ setDisplayTitle: controlTitle }),
    });

    await expect(controlOnly.current!.setDisplayTitle('allowed control')).resolves.toBeUndefined();
    await expect(controlOnly.current!.send({
      kind: 'userText', text: 'not write', idempotencyKey: 'control-only-1',
    })).rejects.toMatchObject({ code: 'plugin_session_scope_unavailable' });
    expect(controlTitle).toHaveBeenCalledWith('allowed control', undefined);
    expect(controlSend).not.toHaveBeenCalled();
  });

  it('reads owner-authorized session identity from the layout-v1 owner envelope', async () => {
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({
      v: 1,
      workspace: {
        machineId: 'machine-layout1',
        projectId: 'project-layout1',
        flavor: 'grok',
      },
    });
    const layout1 = rawSession({
      id: 'session-layout1',
      metadataLayoutVersion: 1,
      metadata: JSON.stringify({
        v: 1,
        summary: { text: 'Layout 1 title', updatedAt: 20 },
        agentPresentation: { agentId: 'grok' },
      }),
      ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata),
    });
    const { inventory } = createInventory({ pages: { first: [layout1] } });

    await expect(inventory.list()).resolves.toMatchObject({
      items: [{
        id: 'session-layout1',
        title: 'Layout 1 title',
        machineId: 'machine-layout1',
        projectId: 'project-layout1',
        agentId: 'grok',
      }],
    });
  });

  it('does not expose broad Session metadata or state capabilities on plugin handles', async () => {
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({
      v: 1,
      workspace: {
        machineId: 'machine-layout1',
        projectId: 'project-layout1',
      },
    });
    const sharedMetadata = SessionSharedMetadataV1Schema.parse({
      v: 1,
      summary: { text: 'Shared title', updatedAt: 20 },
    });
    const layout1 = rawSession({
      id: 'session-layout1',
      metadataLayoutVersion: 1,
      metadataVersion: 4,
      agentStateVersion: 7,
      metadata: JSON.stringify(sharedMetadata),
      ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata),
      agentState: JSON.stringify({ requests: { one: { status: 'complete' } } }),
    });
    const { inventory } = createInventory({ pages: { first: [layout1] } });
    const handle = await inventory.get('session-layout1');

    expect(handle).not.toHaveProperty('readMetadata');
    expect(handle).not.toHaveProperty('readAgentState');
    expect(handle).not.toHaveProperty('readStateField');
    expect(handle).not.toHaveProperty('writeStateField');
  });

  it('mints a recipient-safe handle for a view-only shared Session without owner metadata', async () => {
    const viewer = rawSession({
      id: 'session-viewer',
      metadataLayoutVersion: 1,
      metadata: JSON.stringify(SessionSharedMetadataV1Schema.parse({
        v: 1,
        summary: { text: 'Shared viewer title', updatedAt: 20 },
        agentPresentation: { agentId: 'codex' },
      })),
      ownerMetadata: undefined,
      agentState: undefined,
      agentStateVersion: undefined,
      share: { accessLevel: 'view', canApprovePermissions: false },
    });
    const { inventory } = createInventory({ pages: { first: [viewer] } });

    const handle = await inventory.get('session-viewer');
    expect(handle).not.toBeNull();
    await expect(handle?.summary()).resolves.toMatchObject({
      id: 'session-viewer',
      title: 'Shared viewer title',
    });
    expect(await handle?.summary()).not.toHaveProperty('machineId');
    await expect(inventory.list({ machineId: 'machine-a' })).resolves.toEqual({ items: [] });
  });

  it('uses the host-retained exact-Home feature snapshot for shared Session detail reads', async () => {
    const serverFeaturesSnapshot = {
      status: 'unsupported' as const,
      reason: 'endpoint_missing' as const,
    };
    const viewer = rawSession({
      id: 'session-viewer',
      share: { accessLevel: 'view', canApprovePermissions: false },
    });
    const fetchById = vi.fn(async () => viewer);
    const inventory = createTestPluginSessionsInventory({
      credentials,
      currentSessionId: null,
      isCurrent: () => true,
      resolveServerFeaturesSnapshot: () => serverFeaturesSnapshot,
      readStoragePolicy: async () => 'optional',
      fetchPage: async () => ({ sessions: [], nextCursor: null, hasNext: false }),
      fetchById,
    });

    await expect((await inventory.get(viewer.id))?.summary()).resolves.toMatchObject({
      id: viewer.id,
    });
    expect(fetchById).toHaveBeenCalledWith({
      token: credentials.token,
      sessionId: viewer.id,
      serverFeaturesSnapshot,
    });
  });

  it('uses the same summary owner for current and global get and delegates user text to the canonical sender', async () => {
    const sent: string[] = [];
    const inventory = createTestPluginSessionsInventory({
      credentials,
      currentSessionId: 'session-current',
      isCurrent: () => true,
      readStoragePolicy: async () => 'optional',
      fetchPage: async () => ({ sessions: [], nextCursor: null, hasNext: false }),
      fetchById: async () => rawSession({ id: 'session-current', active: true }),
      executeMessageAction: async ({ sessionId, request }) => {
        if (request.kind !== 'userText') {
          throw new Error('Expected the user-text send request exercised by this fixture');
        }
        sent.push(`${sessionId}:${request.text}`);
        return { status: 'accepted', localId: 'local-1' };
      },
    });
    const global = await inventory.get('session-current');

    await expect(inventory.current!.summary()).resolves.toEqual(await global?.summary());
    await expect(inventory.current!.send({ kind: 'userText', text: 'hi', idempotencyKey: 'message-1' }))
      .resolves.toEqual({ status: 'accepted', localId: 'local-1' });
    expect(sent).toEqual(['session-current:hi']);
  });

  it('exposes Session attachment materialization through the same write access guard', async () => {
    let current = true;
    const bytes = new Uint8Array([0, 255]);
    const inventory = createTestPluginSessionsInventory({
      credentials, currentSessionId: 'session-current', isCurrent: () => current,
      readStoragePolicy: async () => 'optional',
      fetchPage: async () => ({ sessions: [], nextCursor: null, hasNext: false }),
      fetchById: async () => rawSession({ id: 'session-current', active: true }),
      materializeAttachment: async () => ({ path: '.happier/uploads/lead.bin', bytes }),
    });
    const request = { sourcePath: '/provider/lead.bin', name: 'lead.bin', messageLocalId: 'input-1' };
    await expect(inventory.current!.materializeAttachment(request)).resolves.toEqual({ path: '.happier/uploads/lead.bin', bytes });
    current = false;
    await expect(inventory.current!.materializeAttachment(request)).rejects.toMatchObject({ code: 'plugin_generation_retired' });
    const readOnly = createTestPluginSessionsInventory({
      credentials, currentSessionId: 'session-current', isCurrent: () => true,
      sessionScopes: [{ access: ['read'] }], readStoragePolicy: async () => 'optional',
      fetchPage: async () => ({ sessions: [], nextCursor: null, hasNext: false }),
      fetchById: async () => rawSession({ id: 'session-current', active: true }),
      materializeAttachment: async () => ({ path: '.happier/uploads/lead.bin', bytes }),
    });
    await expect(readOnly.current!.materializeAttachment(request)).rejects.toMatchObject({ code: 'plugin_session_scope_unavailable' });
  });

  it('aborts an admitted send transport and fences its late settlement when the retained invocation retires', async () => {
    const lifetime = new AbortController();
    let transportSignal: AbortSignal | undefined;
    let settle!: (result: { status: 'accepted'; localId: string }) => void;
    const executeMessageAction = vi.fn<PluginSessionsInventoryParams['executeMessageAction']>((request) => {
      transportSignal = request.signal;
      return new Promise((resolve) => {
        settle = resolve;
      });
    });
    const inventory = createTestPluginSessionsInventory({
      credentials,
      signal: lifetime.signal,
      currentSessionId: 'session-current',
      isCurrent: () => !lifetime.signal.aborted,
      readStoragePolicy: async () => 'optional',
      fetchPage: async () => ({ sessions: [], nextCursor: null, hasNext: false }),
      fetchById: async () => rawSession({ id: 'session-current', active: true }),
      executeMessageAction,
    });

    const pending = inventory.current!.send({
      kind: 'userText',
      text: 'admitted before retirement',
      idempotencyKey: 'retirement-1',
    });
    await vi.waitFor(() => expect(executeMessageAction).toHaveBeenCalledOnce());
    lifetime.abort();
    const transportWasAborted = transportSignal?.aborted;
    settle({ status: 'accepted', localId: 'local-retired' });

    await expect(pending).rejects.toMatchObject({ code: 'plugin_generation_retired' });
    expect(transportWasAborted).toBe(true);
  });

  it('cancels before admission and reports acknowledgement loss as outcome-unknown', async () => {
    const abortBefore = new AbortController();
    const sendBefore = vi.fn(async () => ({
      status: 'accepted' as const,
      localId: 'local-before',
    }));
    const beforeInventory = createTestPluginSessionsInventory({
      credentials,
      currentSessionId: 'session-current',
      isCurrent: () => true,
      readStoragePolicy: async () => 'optional',
      fetchPage: async () => ({ sessions: [], nextCursor: null, hasNext: false }),
      fetchById: async () => rawSession({ id: 'session-current', active: true }),
      executeMessageAction: sendBefore,
    });
    abortBefore.abort();

    await expect(beforeInventory.current!.send(
      { kind: 'userText', text: 'do not admit', idempotencyKey: 'cancel-before-1' },
      { signal: abortBefore.signal },
    )).rejects.toMatchObject({ code: 'plugin_operation_aborted' });
    expect(sendBefore).not.toHaveBeenCalled();

    const abortDuring = new AbortController();
    const sendDuring = vi.fn<PluginSessionsInventoryParams['executeMessageAction']>(async () => {
      abortDuring.abort();
      return {
        status: 'outcomeUnknown' as const,
        localId: 'plugin-input-v1:cancel-during',
        code: 'session_input_admission_acknowledgement_lost',
      };
    });
    const duringInventory = createTestPluginSessionsInventory({
      credentials,
      currentSessionId: 'session-current',
      isCurrent: () => true,
      readStoragePolicy: async () => 'optional',
      fetchPage: async () => ({ sessions: [], nextCursor: null, hasNext: false }),
      fetchById: async () => rawSession({ id: 'session-current', active: true }),
      executeMessageAction: sendDuring,
    });

    await expect(duringInventory.current!.send(
      { kind: 'userText', text: 'possibly admitted', idempotencyKey: 'cancel-during-1' },
      { signal: abortDuring.signal },
    )).resolves.toEqual({
      status: 'outcomeUnknown',
      localId: 'plugin-input-v1:cancel-during',
      code: 'session_input_admission_acknowledgement_lost',
    });
    const transportSignal = sendDuring.mock.calls[0]?.[0].signal;
    expect(transportSignal).toBeDefined();
    expect(transportSignal?.aborted).toBe(true);
  });

  it('rejects a known pre-admission failure instead of fabricating outcome uncertainty', async () => {
    const inventory = createTestPluginSessionsInventory({
      credentials,
      currentSessionId: 'session-current',
      isCurrent: () => true,
      readStoragePolicy: async () => 'optional',
      fetchPage: async () => ({ sessions: [], nextCursor: null, hasNext: false }),
      fetchById: async () => rawSession({ id: 'session-current', active: true }),
      executeMessageAction: async () => ({ status: 'rejected', code: 'session_input_archived' }),
    });

    await expect(inventory.current!.send({ kind: 'userText', text: 'reject me', idempotencyKey: 'reject-1' }))
      .resolves.toEqual({ status: 'rejected', code: 'session_input_archived' });
  });

  it.each(['completed', 'failed', 'cancelled'] as const)(
    'pushes content-free turn activity through a long turn and %s settlement without polling',
    async (terminalStatus) => {
      vi.useFakeTimers();
      const socket = createWatchSocket();
      socketBoundary.create.mockReturnValue(socket);
      const sessionId = 'session-activity';
      let row = rawSession({ id: sessionId, active: true });
      const fetchById = vi.fn(async () => row);
      const get = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
        if (url.endsWith('/v1/account/encryption/currentness')) {
          return { status: 200, data: plainAccountEncryptionCurrentness };
        }
        if (url.includes('/v2/sessions/')) return { status: 200, data: { session: row } };
        if (new URL(url).pathname.endsWith('/messages')) {
          return { status: 200, data: { messages: [], nextAfterSeq: 0, hasMore: false } };
        }
        throw new Error(`unexpected activity HTTP ${url}`);
      });
      const inventory = createTestPluginSessionsInventory({
        credentials, currentSessionId: sessionId, isCurrent: () => true,
        fetchById, readStoragePolicy: async () => 'optional',
      });
      const events: unknown[] = [];
      const subscription = inventory.current!.watch((event) => {
        if (event.kind === 'activity') events.push(event);
      });
      const push = async (patch: Partial<RawSessionRecord>) => {
        row = { ...row, ...patch, seq: row.seq + 1, updatedAt: row.updatedAt + 1 };
        socket.emit('update', { id: `update-${row.seq}`, seq: row.seq, createdAt: Date.now(),
          body: { t: 'update-session', id: sessionId, latestTurnStatus: row.latestTurnStatus } });
        await settleLazyImports();
      };

      await settleLazyImports();
      // A live daemon is idle until the canonical turn projection starts work.
      expect(events).toEqual([{
        kind: 'activity', sequence: 1, activity: { state: 'idle', observedAtMs: 20 },
      }]);
      await push({ latestTurnId: 'turn-1', latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: 30 });
      expect(events).toHaveLength(2);
      expect(events[1]).toEqual({
        kind: 'activity', sequence: 2, activity: { state: 'active', observedAtMs: 30 },
      });
      const readsDuringTurn = [fetchById.mock.calls.length, get.mock.calls.length];
      logger.flushSync();
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(300_000);
      expect([fetchById.mock.calls.length, get.mock.calls.length]).toEqual(readsDuringTurn);
      expect(events).toHaveLength(2);

      await push({ latestTurnStatus: terminalStatus, latestTurnStatusObservedAt: 40 });
      expect(events[2]).toEqual({
        kind: 'activity', sequence: 3, activity: { state: 'idle', observedAtMs: 40 },
      });
      // Duplicate invalidations and unrelated AgentState updates carry no new activity.
      await push({ agentStateVersion: 2 });
      expect(events).toHaveLength(3);
      await push({ active: false });
      expect(events[3]).toEqual({
        kind: 'activity', sequence: 5, activity: { state: 'stopped', observedAtMs: 40 },
      });
      subscription.dispose();
      await vi.advanceTimersByTimeAsync(0);
      expect(socket.eventNames()).toEqual([]);
    },
  );

  it('replays and follows the bound Session transcript identically for ordinary and Agent invocations', async () => {
    vi.useFakeTimers();
    const committedText = `${'x'.repeat(50_001)}complete-tail`;
    const ordinarySocket = createWatchSocket();
    const agentSocket = createWatchSocket();
    socketBoundary.create.mockImplementation(({ sessionId }: { sessionId: string }) => (
      sessionId === 'session-ordinary' ? ordinarySocket : agentSocket
    ));
    let latestSequence = 2;
    let agentStateVersion = 1;
    let turnStatus: 'in_progress' | 'completed' = 'in_progress';
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const href = String(url);
      const requestUrl = new URL(href);
      const sessionId = decodeURIComponent(href.match(/\/sessions\/([^/]+)/)?.[1] ?? '');
      if (href.endsWith('/v1/account/encryption/currentness')) {
        return { status: 200, data: plainAccountEncryptionCurrentness } as never;
      }
      if (href.includes('/v2/sessions/')) {
        return {
          status: 200,
          data: { session: rawSession({ id: sessionId, active: true, agentStateVersion,
            latestTurnId: 'turn-1', latestTurnStatus: turnStatus }) },
        } as never;
      }
      if (!href.includes('/v1/sessions/') || !requestUrl.pathname.endsWith('/messages')) {
        throw new Error(`unexpected Session watch request: ${href}`);
      }
      const after = Number(requestUrl.searchParams.get('afterSeq') ?? 0);
      const rows = [
        {
          id: 'message-1',
          seq: 1,
          createdAt: 10,
          messageRole: 'user',
          content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hello' } } },
        },
        {
          id: 'message-private',
          seq: 2,
          createdAt: 11,
          messageRole: 'unknown',
          content: { t: 'plain', v: { role: 'owner', ownerMetadata: 'must-not-project' } },
        },
        ...(latestSequence >= 3 ? [{
          id: 'message-3',
          seq: 3,
          createdAt: 12,
          messageRole: 'agent',
          content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: committedText } } },
        }] : []),
        ...(latestSequence >= 4 ? [{
          id: 'message-4', seq: 4, createdAt: 13, messageRole: 'agent',
          content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'missed while offline' } } },
        }] : []),
      ].filter((item) => item.seq > after && item.seq <= latestSequence);
      return {
        status: 200,
        data: {
          messages: rows,
          nextBeforeSeq: rows[0]?.seq ?? null,
          nextAfterSeq: latestSequence,
          hasMore: false,
        },
      } as never;
    });

    let ordinaryCurrent = true;
    let agentCurrent = true;
    const createBoundInventory = (sessionId: string, isCurrent: () => boolean) => createTestPluginSessionsInventory({
      credentials,
      currentSessionId: sessionId,
      isCurrent,
      readStoragePolicy: async () => 'optional',
      fetchPage: async () => ({ sessions: [], nextCursor: null, hasNext: false }),
      fetchById: async ({ sessionId }) => rawSession({ id: sessionId, active: true, agentStateVersion,
        latestTurnId: 'turn-1', latestTurnStatus: turnStatus }),
      messageWatchRetryIntervalMs: 5,
    });
    const ordinary = createBoundInventory('session-ordinary', () => ordinaryCurrent);
    const agent = createBoundInventory('session-agent', () => agentCurrent);
    const ordinaryEvents: unknown[] = [];
    const agentEvents: unknown[] = [];
    const ordinaryChanges: unknown[] = [];
    const agentChanges: unknown[] = [];
    const ordinarySubscription = ordinary.current!.watch(async (event) => {
      if (event.kind === 'changed') { ordinaryChanges.push(event); return; }
      if (event.kind !== 'message') return;
      ordinaryEvents.push(event);
      if (ordinaryEvents.length === 1) throw new Error('listener failure must stay isolated');
    });
    const agentSubscription = agent.current!.watch((event) => {
      if (event.kind === 'changed') agentChanges.push(event);
      else if (event.kind === 'message') agentEvents.push(event);
    });

    await settleLazyImports();
    expect(ordinaryEvents).toHaveLength(1);
    expect(agentEvents).toEqual(ordinaryEvents);
    expect(ordinaryEvents).toEqual([{
      sequence: 1,
      kind: 'message',
      message: {
        version: 1,
        messageId: 'message-1',
        sender: 'user',
        parts: [{ kind: 'text', text: 'hello' }],
      },
    }]);
    expect(JSON.stringify(ordinaryEvents)).not.toContain('must-not-project');

    const baselineReads = get.mock.calls.length;
    // The log file appender's buffered flush is not a watch poll timer.
    logger.flushSync();
    expect(vi.getTimerCount()).toBe(0);
    const provisional = {
      type: 'transcript-stream-segment-delta', sessionId: 'session-ordinary',
      message: { localId: 'live', tick: 1, baseLength: 0, createdAt: 1, updatedAt: 1,
        content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Working' } } } },
    };
    ordinarySocket.emit('ephemeral', provisional);
    ordinarySocket.emit('ephemeral', { ...provisional, type: 'transcript-stream-segment' });
    ordinarySocket.emit('update', { id: 'unrelated', seq: 1, createdAt: 1,
      body: { t: 'update-session', id: 'another-session', latestTurnStatus: 'completed' } });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(get.mock.calls).toHaveLength(baselineReads);
    expect(ordinaryEvents).toHaveLength(1);

    latestSequence = 3;
    ordinarySocket.emit('update', { id: 'committed', seq: 2, createdAt: 12,
      body: { t: 'new-message', delivery: 'full' as const, sid: 'session-ordinary', message: {
        id: 'message-3', seq: 3, localId: null, createdAt: 12, updatedAt: 12,
        content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: committedText } } },
      } } });
    agentSocket.emit('update', { id: 'turn-committed', seq: 2, createdAt: 12,
      body: { t: 'update-session', id: 'session-agent', latestTurnId: 'turn-1', latestTurnStatus: 'completed' } });
    // No clock advance: either committed source wakes the retained reader.
    await settleLazyImports();
    expect(ordinaryEvents).toHaveLength(2);
    expect(agentEvents).toEqual(ordinaryEvents);
    expect(ordinaryEvents[1]).toEqual({
      sequence: 3,
      kind: 'message',
      message: {
        version: 1,
        messageId: 'message-3',
        sender: 'agent',
        parts: [{ kind: 'text', text: committedText }],
      },
    });
    const messageRequests = get.mock.calls.filter(([url]) => new URL(String(url)).pathname.endsWith('/messages'));
    expect(messageRequests.length).toBeGreaterThanOrEqual(4);
    expect(messageRequests.every(([url]) => (
      (String(url).includes('/sessions/session-ordinary/messages')
        || String(url).includes('/sessions/session-agent/messages'))
      && new URL(String(url)).searchParams.has('afterSeq')
      && new URL(String(url)).searchParams.get('scope') === 'main'
    ))).toBe(true);

    // Settlement can release Channels' publication barrier without appending a message.
    turnStatus = 'completed';
    agentSocket.emit('update', { id: 'terminal-only', seq: 3, createdAt: 13,
      body: { t: 'update-session', id: 'session-agent', latestTurnId: 'turn-1', latestTurnStatus: turnStatus } });
    await settleLazyImports();
    expect(agentChanges).toHaveLength(1);
    expect(agentEvents).toHaveLength(2);

    // A new permission request can replace AgentState without appending a
    // retained transcript row or changing the turn/summary snapshot.
    agentStateVersion += 1;
    agentSocket.emit('update', { id: 'permission-only', seq: 4, createdAt: 14,
      body: { t: 'update-session', id: 'session-agent',
        agentState: { value: 'private-state', version: agentStateVersion } } });
    await settleLazyImports();
    expect(agentChanges).toHaveLength(2);
    expect(agentEvents).toHaveLength(2);

    ordinarySocket.emit('disconnect', 'transport close');
    latestSequence = 4;
    // Reconnection must catch up retained evidence, not depend on replay of socket messages.
    await vi.advanceTimersByTimeAsync(500);
    await settleLazyImports();
    const readsAfterReconnect = get.mock.calls.length;
    expect(ordinarySocket.connect.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(ordinaryEvents).toHaveLength(3);
    expect(ordinaryEvents[2]).toMatchObject({ sequence: 4, message: { messageId: 'message-4' } });
    expect(ordinaryChanges).toHaveLength(1);
    ordinarySocket.emit('connect');
    ordinarySocket.emit('update', { id: 'turn-replayed', seq: 3, createdAt: 13,
      body: { t: 'update-session', id: 'session-ordinary', latestTurnStatus: 'completed' } });
    await settleLazyImports();
    expect(get.mock.calls.length).toBeGreaterThan(readsAfterReconnect);
    expect(ordinaryEvents).toHaveLength(3);
    expect(ordinaryChanges).toHaveLength(1);
    // The log file appender's buffered flush is not a watch poll timer.
    logger.flushSync();
    expect(vi.getTimerCount()).toBe(0);

    ordinarySubscription.dispose();
    ordinaryCurrent = false;
    const ordinaryEventCount = ordinaryEvents.length;
    const ordinaryCallsAtDisposal = get.mock.calls.filter(
      ([url]) => String(url).includes('/sessions/session-ordinary/messages'),
    ).length;
    await vi.advanceTimersByTimeAsync(20);
    expect(ordinaryEvents).toHaveLength(ordinaryEventCount);
    expect(get.mock.calls.filter(
      ([url]) => String(url).includes('/sessions/session-ordinary/messages'),
    )).toHaveLength(ordinaryCallsAtDisposal);

    agentCurrent = false;
    agentSocket.emit('connect');
    const agentCallsAtRetirement = get.mock.calls.filter(
      ([url]) => String(url).includes('/sessions/session-agent/messages'),
    ).length;
    await vi.advanceTimersByTimeAsync(20);
    expect(get.mock.calls.filter(
      ([url]) => String(url).includes('/sessions/session-agent/messages'),
    )).toHaveLength(agentCallsAtRetirement);
    agentSubscription.dispose();
    await settleLazyImports();
    expect(ordinarySocket.eventNames()).toEqual([]);
    expect(agentSocket.eventNames()).toEqual([]);
  });

  it.each([2, 20])('runs no outward delivery Actions for Run-only events with %i Channels bindings', async (bindingCount) => {
    vi.useFakeTimers();
    const socket = createWatchSocket();
    socketBoundary.create.mockClear().mockReturnValue(socket);
    const sessionId = 'c' + 'b'.repeat(24);
    let row = rawSession({ id: sessionId, active: true, latestTurnStatus: 'completed' });
    const output = (seq: number) => ({
      id: `message-${seq}`, seq, localId: null, createdAt: seq, updatedAt: seq, messageRole: 'agent',
      content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: `Output ${seq}` } } },
    });
    let transcriptReads = 0;
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const request = new URL(String(url));
      if (request.pathname === '/v1/account/encryption/currentness') {
        return { status: 200, data: plainAccountEncryptionCurrentness };
      }
      if (request.pathname === `/v2/sessions/${sessionId}`) {
        return { status: 200, data: { session: row } };
      }
      if (request.pathname === `/v1/sessions/${sessionId}/messages`) {
        transcriptReads += 1;
        const after = Number(request.searchParams.get('afterSeq') ?? 0);
        const messages = Array.from({ length: row.seq }, (_, index) => output(index + 1))
          .filter((message) => message.seq > after);
        return { status: 200, data: { messages, nextAfterSeq: row.seq, hasMore: false } };
      }
      throw new Error(`unexpected Session watch request: ${request.pathname}`);
    });
    const sessions = createTestPluginSessionsInventory({
      credentials, currentSessionId: sessionId, isCurrent: () => true,
      fetchById: async () => row, readStoragePolicy: async () => 'optional',
    });
    const state = new MemoryCollection();
    const deliveries = new MemoryCollection();
    deliveries.bindSiblingCollection(CHANNEL_STATE_COLLECTION.id, state);
    const provider = {
      pluginId: 'example.channel.provider', contributionId: 'provider', immutableGenerationId: 'fixture-generation',
    };
    const placement = { serverIdentityId: 'srv_watch_fixture', machineId: 'machine-1' };
    const connection = createCurrentConversationConnectionFixture({
      connectionId: 'connection-1',
      authority: {
        providerPluginId: provider.pluginId,
        providerContributionSelection: { contributionId: provider.contributionId },
        providerSetupInput: {},
        credentialRef: null,
        transportOrigin: placement,
        providerConnectionKey: 'fixture-connection',
        providerConfig: {},
        routingIdentityKey: 'a'.repeat(43),
        integrationPrincipal: { id: 'fixture-integration' },
        authorityEpoch: 1,
      },
    });
    const protocol = { id: 'happier.channels/providers', version: 1 };
    const sessionStatus = { identity: { role: 'sessionStatus', contributor: provider } };
    const targetedContributions: TargetedContributionsService = {
      observeForSelf<TContribution>() {
        return {
          dispose() {},
          async readCurrent(): Promise<TargetedContributionSnapshot<TContribution>> {
            return {
              occurrenceId: 'watch-fixture',
              sourceCustody: { kind: 'development', registeredRootId: 'watch-fixture' },
              contributions: [{ contributor: provider, protocol, operations: { sessionStatus } }] as unknown as readonly TContribution[],
            };
          },
        };
      },
    };
    await state.put(connection, { expectedRevision: 'absent' });
    for (let index = 0; index < bindingCount; index += 1) {
      const bindingId = `binding-${index}`;
      await state.put({
        id: bindingId, v: 1, 'record-kind': 'binding', 'binding-id': bindingId,
        'connection-id': connection.id, 'session-id': sessionId, 'created-at': 1, 'updated-at': 1,
        payload: {
          authorityEpoch: 1, enabled: true, deletionState: 'none',
          endpoint: { kind: 'direct', audience: 'direct', id: `chat-${index}` },
          target: { kind: 'session', sessionId, policy: {
            deliveryMode: 'mirrorSession', permissionCeiling: 'read-only', approvals: { kind: 'off' },
            newSession: { kind: 'off' },
          } },
          allowedPrincipalIds: ['fixture-person'], allowBotSenders: false, inputMode: 'allAllowedMessages',
          inboundDebounceMs: 0, linkPreviewPolicy: 'suppress', senderFeedback: 'off',
        },
      }, { expectedRevision: 'absent' });
      await state.put(createConversationSessionProjectionFrontierRow({
        bindingId, targetSessionId: sessionId, transcriptCursor: null, lastScannedSeq: 0, revision: 1, now: 1,
      }), { expectedRevision: 'absent' });
    }

    const execute = vi.fn(async (action: string, input: { sessionId: string }) => {
      expect(input.sessionId).toBe(sessionId);
      switch (action) {
        case 'session.permission.remote.pending.list':
          return { requests: [], truncated: false, nextCursor: null };
        case 'session.transcript.get':
          return { ok: true, projection: 'externalShareableV1', sessionId,
            scannedThroughSeq: row.seq, nextCursor: String(row.seq), hasMore: false, items: [] };
        default:
          throw new Error(`Unexpected outward Action: ${action}`);
      }
    });
    const publishStatus = vi.fn(async (operation: unknown, _input: { status: string }) => {
      expect(operation).toEqual(sessionStatus);
      return {
        result: { kind: 'delivered', providerMessageIds: ['fixture-receipt'] },
        executionOrigin: { serverIdentityId: placement.serverIdentityId, materializationRef: {
          pluginId: provider.pluginId, machineId: placement.machineId, materializationId: 'fixture-provider',
        } },
      };
    });
    // The in-memory host boundaries serve the real Channels supervisor and CLI watch.
    const context = {
      signal: new AbortController().signal,
      services: {
        sessions, targetedContributions,
        logger: { warn: vi.fn(), info: vi.fn() },
        storage: { account: { collection: ({ id }: { id: string }) => {
          if (id === CHANNEL_STATE_COLLECTION.id) return state;
          if (id === CHANNEL_DELIVERIES_COLLECTION.id) return deliveries;
          throw new Error(`Unexpected Channels collection: ${id}`);
        } } },
        actions: {
          execute,
          executeAdmittedTargetedOperationWithExecutionOrigin: publishStatus,
          getCurrentExecutionRouting: async () => ({ ...placement, pluginId: 'happier.channels' }),
        },
      },
    } as unknown as BackgroundServiceContext;
    const counts = () => ({
      permissions: execute.mock.calls.filter(([id]) => id === 'session.permission.remote.pending.list').length,
      transcripts: execute.mock.calls.filter(([id]) => id === 'session.transcript.get').length,
    });
    const expectedWake = { permissions: bindingCount, transcripts: bindingCount };
    const settle = async () => {
      await settleLazyImports();
      await vi.advanceTimersByTimeAsync(0);
    };
    const supervisor = createConversationOutwardDeliverySupervisor();
    const running = supervisor.run(context);
    try {
      await settle();
      expect(socket.listenerCount('update')).toBe(1);
      expect(socketBoundary.create).toHaveBeenCalledOnce();
      expect(counts().permissions).toBeGreaterThanOrEqual(bindingCount);
      expect(counts().transcripts).toBeGreaterThanOrEqual(bindingCount);

      execute.mockClear();
      socket.emit('ephemeral', { type: 'execution-run-updated', sessionId, run: {
        runId: 'run-a', callId: 'call-a', sidechainId: 'sidechain-a', intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only',
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 1,
      } });
      await settle();
      expect.soft(counts()).toEqual({ permissions: 0, transcripts: 0 });

      execute.mockClear();
      row = { ...row, seq: 2 };
      socket.emit('update', { id: 'output', seq: 2, createdAt: 12,
        body: { t: 'new-message', delivery: 'full', sid: sessionId, message: output(2) } });
      await settle();
      expect(counts()).toEqual(expectedWake);

      execute.mockClear();
      row = { ...row, agentStateVersion: 2 };
      socket.emit('update', { id: 'permission', seq: 3, createdAt: 13,
        body: { t: 'update-session', id: sessionId, agentState: { value: 'permission-request', version: 2 } } });
      await settle();
      expect(counts()).toEqual(expectedWake);

      execute.mockClear();
      row = { ...row, latestTurnStatus: 'in_progress' };
      socket.emit('ephemeral', { type: 'activity', id: sessionId, active: true, activeAt: 14 });
      await settle();
      expect(counts()).toEqual(expectedWake);
      expect(publishStatus.mock.calls.map(([, request]) => request.status)).toEqual(Array(bindingCount).fill('working'));

      execute.mockClear();
      socket.emit('disconnect', 'transport close');
      row = { ...row, seq: 3 };
      await vi.advanceTimersByTimeAsync(500);
      await settle();
      expect(socket.connect.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(counts()).toEqual(expectedWake);
      expect(socket.listenerCount('update')).toBe(1);
      expect(transcriptReads).toBe(0);
    } finally {
      await supervisor.dispose();
      await running;
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(socket.eventNames()).toEqual([]);
  });

  it('catches an invalidation during a retained read and aborts a parked watch with its invocation', async () => {
    vi.useFakeTimers();
    const socket = createWatchSocket();
    socketBoundary.create.mockReturnValue(socket);
    const sessionId = 'c' + 'a'.repeat(24);
    const lifetime = new AbortController();
    let releaseRead: (() => void) | undefined;
    let pageReads = 0;
    let failNextRead = false;
    let holdNextRead = false;
    let recovered = false;
    let transportSignal: AbortSignal | undefined;
    let enterReadToAbort: (() => void) | undefined;
    const readToAbortEntered = new Promise<void>((resolve) => { enterReadToAbort = resolve; });
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
      if (url.endsWith('/v1/account/encryption/currentness')) {
        return { status: 200, data: plainAccountEncryptionCurrentness };
      }
      if (url.includes('/v2/sessions/')) {
        return { status: 200, data: { session: rawSession({ id: sessionId, active: true }) } };
      }
      if (!url.includes('/messages?')) throw new Error(`unexpected_read:${url}`);
      pageReads += 1;
      transportSignal = options?.signal as AbortSignal;
      if (pageReads === 1) await new Promise<void>((resolve) => { releaseRead = resolve; });
      if (failNextRead) {
        failNextRead = false;
        recovered = true;
        throw new Error('temporary retained message transport failure');
      }
      if (holdNextRead) {
        await new Promise<never>((_resolve, reject) => {
          transportSignal!.addEventListener('abort', () => reject(transportSignal!.reason), { once: true });
          enterReadToAbort?.();
        });
      }
      return { status: 200, data: { messages: pageReads === 1 ? [] : [{
        id: 'race-message', seq: 1, createdAt: 1, messageRole: 'agent',
        content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Committed during read' } } },
      }, ...(recovered ? [{
        id: 'recovered-message', seq: 2, createdAt: 2, messageRole: 'agent',
        content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Recovered without another event' } } },
      }] : [])], nextAfterSeq: recovered ? 2 : pageReads === 1 ? 0 : 1, hasMore: false } };
    });
    const inventory = createTestPluginSessionsInventory({
      credentials, signal: lifetime.signal, currentSessionId: sessionId, isCurrent: () => true,
      fetchById: async () => rawSession({ id: sessionId, active: true }),
      readStoragePolicy: async () => 'optional',
    });
    const listener = vi.fn();
    const subscription = inventory.current!.watch((event) => {
      if (event.kind === 'message') listener(event);
    });
    await settleLazyImports();
    expect(releaseRead).toBeDefined();
    expect(socket.listenerCount('update')).toBe(1);
    socket.emit('update', { id: 'race-update', seq: 1, createdAt: 1,
      body: { t: 'update-session', id: sessionId, latestTurnStatus: 'completed' } });
    releaseRead?.();
    await settleLazyImports();
    expect(pageReads).toBeGreaterThan(1);
    expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      kind: 'message', sequence: 1, message: expect.objectContaining({ messageId: 'race-message' }),
    }));
    failNextRead = true;
    socket.emit('update', { id: 'read-recovery', seq: 2, createdAt: 2,
      body: { t: 'update-session', id: sessionId, latestTurnStatus: 'completed' } });
    await settleLazyImports();
    expect(recovered).toBe(true);
    const readsBeforeRetry = pageReads;
    // A transport read failure must retry its retained frontier without a
    // second socket hint, then return to healthy timer-free observation.
    await vi.advanceTimersByTimeAsync(1_000);
    await settleLazyImports();
    expect(pageReads).toBe(readsBeforeRetry + 1);
    expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'message', sequence: 2, message: expect.objectContaining({ messageId: 'recovered-message' }),
    }));
    // The log file appender's buffered flush is not a watch poll timer.
    logger.flushSync();
    expect(vi.getTimerCount()).toBe(0);
    // Completed transcript reads detach their deadline controller. Abort a
    // newly admitted transport instead of inspecting a completed read's signal.
    holdNextRead = true;
    socket.emit('update', { id: 'read-to-abort', seq: 3, createdAt: 3,
      body: { t: 'update-session', id: sessionId, latestTurnStatus: 'completed' } });
    await readToAbortEntered;
    expect(pageReads).toBe(readsBeforeRetry + 2);
    expect(transportSignal?.aborted).toBe(false);
    const readsAtAbort = get.mock.calls.length;
    lifetime.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(transportSignal?.aborted).toBe(true);
    expect(socket.eventNames()).toEqual([]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(get.mock.calls).toHaveLength(readsAtAbort);
    // The log file appender's buffered flush is not a watch poll timer.
    logger.flushSync();
    expect(vi.getTimerCount()).toBe(0);
    subscription.dispose();
  });

  it('includes the canonical archived route in global listing and filtering', async () => {
    const archived = rawSession({ id: 'session-archived', archivedAt: 50, updatedAt: 50 });
    const { inventory, fetchPage } = createInventory({
      archivedPages: { first: [archived] },
    });

    await expect(inventory.list({ state: 'archived' })).resolves.toMatchObject({
      items: [{ id: 'session-archived', state: 'archived' }],
    });
    expect(fetchPage).toHaveBeenCalledWith(expect.objectContaining({ archivedOnly: true }));
  });

  it('keeps server-supplemented initial rows in a bounded stable local page', async () => {
    const supplemented = [
      rawSession({ id: 'session-pinned' }),
      rawSession({ id: 'session-attention' }),
      rawSession({ id: 'session-regular' }),
    ];
    const fetchPage = vi.fn(async ({ archivedOnly }: { archivedOnly?: boolean }) => ({
      sessions: archivedOnly ? [] : supplemented,
      nextCursor: null,
      hasNext: false,
    }));
    const inventory = createTestPluginSessionsInventory({
      credentials,
      currentSessionId: 'session-regular',
      isCurrent: () => true,
      readStoragePolicy: async () => 'optional',
      fetchPage,
      fetchById: async ({ sessionId }) => supplemented.find((item) => item.id === sessionId) ?? null,
    });

    const first = await inventory.list({ limit: 1 });
    const second = await inventory.list({ limit: 1, cursor: first.nextCursor });
    const third = await inventory.list({ limit: 1, cursor: second.nextCursor });
    expect([first.items[0]?.id, second.items[0]?.id, third.items[0]?.id]).toEqual([
      'session-pinned',
      'session-attention',
      'session-regular',
    ]);
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('rejects malformed or cross-query cursors instead of passing them to the server', async () => {
    const { inventory, fetchPage } = createInventory({
      pages: { first: [rawSession({ id: 'session-current' })], second: [rawSession({ id: 'session-other' })] },
    });
    const first = await inventory.list({ limit: 1, machineId: 'machine-a' });
    const callsAfterFirstPage = fetchPage.mock.calls.length;
    await expect(inventory.list({ cursor: first.nextCursor, limit: 1, machineId: 'machine-b' }))
      .rejects.toMatchObject({ code: 'plugin_sessions_cursor_invalid' });
    await expect(inventory.list({ cursor: 'not-a-cursor' })).rejects.toMatchObject({
      code: 'plugin_sessions_cursor_invalid',
    });
    expect(fetchPage).toHaveBeenCalledTimes(callsAfterFirstPage);
  });

  it('maps authentication and transport boundary failures to stable sanitized PluginErrors', async () => {
    const authenticated = createTestPluginSessionsInventory({
      credentials,
      currentSessionId: 'session-current',
      isCurrent: () => true,
      readStoragePolicy: async () => 'optional',
      fetchPage: async () => { throw createAuthenticationHttpStatusError(401, 'token was rejected'); },
      fetchById: async () => { throw new Error('sensitive upstream response'); },
    });

    await expect(authenticated.list()).rejects.toMatchObject({
      code: 'plugin_sessions_not_authenticated',
      message: 'Session inventory authentication failed',
    });
    await expect(authenticated.get('session-current')).rejects.toMatchObject({
      code: 'plugin_sessions_inventory_unavailable',
      message: 'Session inventory is temporarily unavailable',
      retryable: true,
    });
  });

  it('re-resolves Account credentials for an existing handle and fails closed after local revocation', async () => {
    const rotatedCredentials = {
      ...credentials,
      token: 'rotated-account-token',
    } satisfies StoredCredentials;
    let currentCredentials: StoredCredentials | null = credentials;
    const sentTokens: string[] = [];
    const fetchById = vi.fn(async ({ sessionId }: { token: string; sessionId: string }) => (
      rawSession({ id: sessionId, active: true })
    ));
    const inventory = createTestPluginSessionsInventory({
      credentials,
      readCredentials: async () => currentCredentials,
      currentSessionId: 'session-current',
      isCurrent: () => true,
      readStoragePolicy: async () => 'optional',
      fetchPage: async () => ({ sessions: [], nextCursor: null, hasNext: false }),
      fetchById,
      executeMessageAction: async () => {
        sentTokens.push(currentCredentials!.token);
        return { status: 'accepted', localId: 'local-rotated' };
      },
    });
    const handle = await inventory.get('session-current');

    currentCredentials = rotatedCredentials;
    await expect(handle?.summary()).resolves.toMatchObject({ id: 'session-current' });
    expect(fetchById).toHaveBeenLastCalledWith({
      token: 'rotated-account-token',
      sessionId: 'session-current',
    });
    await expect(handle?.send({ kind: 'userText', text: 'use current authority', idempotencyKey: 'rotate-1' }))
      .resolves.toEqual({ status: 'accepted', localId: 'local-rotated' });
    expect(sentTokens).toEqual(['rotated-account-token']);

    currentCredentials = null;
    const callsBeforeRevocation = fetchById.mock.calls.length;
    await expect(handle?.summary()).rejects.toMatchObject({
      code: 'plugin_sessions_not_authenticated',
    });
    expect(fetchById).toHaveBeenCalledTimes(callsBeforeRevocation);
  });

  it('invalidates a cached inventory cursor when the Account credential changes', async () => {
    let currentCredentials: StoredCredentials | null = credentials;
    const rows = [rawSession({ id: 'session-one' }), rawSession({ id: 'session-two' })];
    const inventory = createTestPluginSessionsInventory({
      credentials,
      readCredentials: async () => currentCredentials,
      currentSessionId: null,
      isCurrent: () => true,
      readStoragePolicy: async () => 'optional',
      fetchPage: async ({ archivedOnly }) => ({
        sessions: archivedOnly ? [] : rows,
        nextCursor: null,
        hasNext: false,
      }),
      fetchById: async () => null,
    });
    const first = await inventory.list({ limit: 1 });

    currentCredentials = { ...credentials, token: 'another-account-token' };

    await expect(inventory.list({ limit: 1, cursor: first.nextCursor })).rejects.toMatchObject({
      code: 'plugin_sessions_cursor_invalid',
    });
  });

  it('does not invent an Agent identity when authorized metadata has no Agent evidence', async () => {
    const unidentified = rawSession({
      id: 'session-unidentified',
      metadata: JSON.stringify({ machineId: 'machine-a', projectId: 'project-a' }),
    });
    const { inventory } = createInventory({ pages: { first: [unidentified] } });

    const result = await inventory.list();

    expect(result.items).toEqual([
      expect.objectContaining({ id: 'session-unidentified', machineId: 'machine-a' }),
    ]);
    expect(result.items[0]).not.toHaveProperty('agentId');
  });

  it('rejects a watch created by a retired generation instead of returning a silent handle', () => {
    const { inventory } = createInventory({ isCurrent: () => false });

    expect(() => inventory.watch({}, vi.fn())).toThrow(expect.objectContaining({
      code: 'plugin_generation_retired',
    }));
  });

  it('does not emit a resync event when generation retirement interrupts an in-flight snapshot', async () => {
    let current = true;
    let releaseStoragePolicy!: () => void;
    const storagePolicyBlocked = new Promise<void>((resolve) => { releaseStoragePolicy = resolve; });
    const inventory = createTestPluginSessionsInventory({
      credentials,
      currentSessionId: 'session-current',
      isCurrent: () => current,
      readStoragePolicy: async () => {
        await storagePolicyBlocked;
        return 'optional';
      },
      fetchPage: async () => ({ sessions: [], nextCursor: null, hasNext: false }),
      fetchById: async () => null,
      messageWatchRetryIntervalMs: 5,
    });
    const listener = vi.fn();
    const subscription = inventory.watch({}, listener);

    current = false;
    releaseStoragePolicy();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(listener).not.toHaveBeenCalled();
    subscription.dispose();
  });
});
