import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@/encryption/base64';
import { deriveAccountSigningPublicKey } from '@/auth/flows/challenge';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { SessionMessageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { standardCleanup } from '@/dev/testkit';
import { createSessionSystemRecordRepository } from '@/sync/domains/sessionSystemRecords/repository';
import { SessionEncryption } from '@/sync/encryption/sessionEncryption';
import { EncryptionCache } from '@/sync/encryption/encryptionCache';
import { SecretBoxEncryption } from '@/sync/encryption/encryptor';
import { Encryption } from '@/sync/encryption/encryption';
import { createSessionBoardActionAdapter } from './sessionBoardActions';

const statMocks = vi.hoisted(() => ({
  callDaemonWorkspaceStatFileRpc: vi.fn(),
  resolveLocalUploadSourceSizeBytes: vi.fn(),
}));

vi.mock('@/sync/domains/transfers/runtime/transferRuntime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/sync/domains/transfers/runtime/transferRuntime')>();
  return {
    ...actual,
    callDaemonWorkspaceStatFileRpc: statMocks.callDaemonWorkspaceStatFileRpc,
  };
});

vi.mock('@/sync/runtime/files/localUploadSourceReader', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/sync/runtime/files/localUploadSourceReader')>();
  return {
    ...actual,
    resolveLocalUploadSourceSizeBytes: statMocks.resolveLocalUploadSourceSizeBytes,
  };
});

const homes = createHomeGovernanceHarness();
const httpBoundary = { ...homes, request: createSessionReadBatchFetchBoundary(homes.request) };
installHomeGovernanceBoundaries(httpBoundary);
installDisconnectedServerSocketBoundary();

const { buildUploadEntryPlan } = await import('@/hooks/workspaces/transfers/useWorkspaceFileTransfers');
const { readSessionTranscriptForAction } = await import('./sessionTranscriptActions');
const { readSessionPublicVisualNetworkConsequence } = await import('./sessionPublicVisualNetworkConsequence');
const { getStorage } = await import('@/sync/domains/state/storage');
const initial = getStorage().getState();

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const VALID_REV = 'ssr1.AAAACHN5c3JlY18xAAAAAQ';
const ISO = '2026-09-05T00:00:00.000Z';

const sampleBoardItem = {
  v: 1,
  destination: 'board',
  title: 'Card',
  frame: 'card',
  height: { mode: 'auto', fallback: 'regular' },
  source: { kind: 'declarative', document: { version: 1, root: { kind: 'markdown', text: 'Hello' } } },
} as const;

async function seedEncryptedHomeAndSession(name: string, serverUrl: string, sessionId: string, seedByte: number) {
  const secret = new Uint8Array(32).fill(seedByte);
  const writer = await Encryption.create(secret);
  writer.configureNativeCryptoWorker({ routing: { mode: 'off' } });
  const credentials = {
    token: createAccountTokenForTests('alice'),
    secret: encodeBase64(secret),
  };
  const serverId = await homes.addHome({
    name,
    serverUrl,
    accountId: 'alice',
    accountEncryptionMode: 'e2ee',
    credentials,
    currentAccount: true,
  });
  homes.answer(serverId, '/v1/account/encryption/currentness', {
    body: {
      ...createPlainAccountEncryptionCurrentnessFixture(),
      mode: 'e2ee',
      signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(
        deriveAccountSigningPublicKey(secret),
      ),
      contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(
        writer.contentDataKey,
      ),
      recipientEnvelopeReadiness: { status: 'available' },
    },
  });
  const key = new Uint8Array(32).fill(seedByte + 1);
  const { ownerMetadata: _ownerMetadata, ...record } = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId });
  await writer.initializeSessions(new Map([[sessionId, key]]), { serverId });
  const cipher = writer.getSessionEncryption(sessionId)!;
  homes.answer(serverId, `/v2/sessions/${sessionId}`, {
    body: {
      session: {
        ...record,
        encryptionMode: 'e2ee',
        metadataLayoutVersion: 0,
        metadata: await cipher.encryptRaw({ path: '/source', host: 'home', name }),
        agentState: null,
        dataEncryptionKey: encodeBase64(
          await writer.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'session' }),
        ),
      },
    },
  });
  return { serverId, cipher };
}

describe('W85 UI serial network and decryption cost contracts', () => {
  beforeEach(async () => {
    await homes.reset();
    installHomeGovernanceBoundaries(httpBoundary);
  });

  afterEach(() => {
    getStorage().setState(initial, true);
    standardCleanup();
    vi.restoreAllMocks();
    statMocks.callDaemonWorkspaceStatFileRpc.mockReset();
    statMocks.resolveLocalUploadSourceSizeBytes.mockReset();
  });

  it('buildUploadEntryPlan overlaps native size probes and remote statUploadDestination RPCs while preserving conflict order', async () => {
    let statInFlight = 0;
    let statPeak = 0;
    let sizeInFlight = 0;
    let sizePeak = 0;

    statMocks.resolveLocalUploadSourceSizeBytes.mockImplementation(async () => {
      sizeInFlight += 1;
      if (sizeInFlight > sizePeak) sizePeak = sizeInFlight;
      try {
        await delay(15);
        return 128;
      } finally {
        sizeInFlight -= 1;
      }
    });

    statMocks.callDaemonWorkspaceStatFileRpc.mockImplementation(async (args: { request: { path: string } }) => {
      statInFlight += 1;
      if (statInFlight > statPeak) statPeak = statInFlight;
      try {
        await delay(15);
        const isConflict = args.request.path.endsWith('file-2.txt') || args.request.path.endsWith('file-9.txt');
        return { success: true, exists: isConflict };
      } finally {
        statInFlight -= 1;
      }
    });

    const entries = Array.from({ length: 12 }, (_, i) => ({
      kind: 'native' as const,
      uri: `file:///tmp/file-${i}.txt`,
      name: `file-${i}.txt`,
      sizeBytes: null,
      mimeType: 'text/plain',
      relativePath: `file-${i}.txt`,
    }));

    const seenConflicts: number[] = [];
    const plan = await buildUploadEntryPlan({
      workspaceScope: { machineId: 'm-1', serverId: 's-1', rootPath: '/repo' } as never,
      entries,
      destinationDir: 'uploads',
      onResolveConflicts: async ({ conflictCount }) => {
        seenConflicts.push(conflictCount);
        return 'replace';
      },
    });

    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(seenConflicts).toEqual([2]);
    expect(plan.tasks.filter(t => t.overwrite).map(t => t.targetPath)).toEqual(['uploads/file-2.txt', 'uploads/file-9.txt']);
    expect(sizePeak).toBeGreaterThanOrEqual(4);
    expect(statPeak).toBeGreaterThanOrEqual(4);
  });

  it('session.board.get overlaps layout and record listing HTTP requests and decrypts board items concurrently', async () => {
    let httpInFlight = 0;
    let httpPeak = 0;
    let decryptInFlight = 0;
    let decryptPeak = 0;

    const itemCount = 8;
    const encryption = new SessionEncryption('session-1', new SecretBoxEncryption(new Uint8Array(32).fill(7)), new EncryptionCache());
    const records = await Promise.all(Array.from({ length: itemCount }, async (_, i) => ({
      id: `row-${i}`,
      address: { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: `item-${i}` },
      revision: VALID_REV,
      createdAt: ISO,
      updatedAt: ISO,
      content: { t: 'encrypted', c: await encryption.encryptRaw({ ...sampleBoardItem, title: `Card ${i}` }) },
    })));

    const realDecryptRaw = encryption.decryptRaw.bind(encryption);
    vi.spyOn(encryption, 'decryptRaw').mockImplementation(async (ciphertext: string) => {
      decryptInFlight += 1;
      if (decryptInFlight > decryptPeak) decryptPeak = decryptInFlight;
      try {
        await delay(20);
        return await realDecryptRaw(ciphertext);
      } finally {
        decryptInFlight -= 1;
      }
    });

    const request = async (path: string) => {
      httpInFlight += 1;
      if (httpInFlight > httpPeak) httpPeak = httpInFlight;
      try {
        await delay(20);
        if (path.includes('/record?')) {
          return new Response(JSON.stringify({ record: null }));
        }
        return new Response(JSON.stringify({ records, hasNext: false, nextCursor: null }));
      } finally {
        httpInFlight -= 1;
      }
    };

    const scope = { serverId: 'home-a', accountId: 'alice' };
    const session = { serverId: 'home-a', sessionId: 'session-1' };
    const execute = createSessionBoardActionAdapter({ ownsSession: true,
      scope,
      session,
      boardEnabled: true,
      contentContext: { mode: 'e2ee', encryption },
      capabilities: { readTranscript: true, editSessionRecords: false },
      request,
      repository: createSessionSystemRecordRepository({ scope, request }),
    });

    const result = await execute({
      actionId: 'session.board.get',
      context: {},
      input: { sessionId: session.sessionId },
    }) as { items?: Array<{ itemId: string }> };

    expect(result, JSON.stringify(result)).toMatchObject({
      items: Array.from({ length: itemCount }, (_, i) => ({ itemId: `item-${i}` })),
    });
    expect(httpPeak).toBeGreaterThanOrEqual(2);
    expect(decryptPeak).toBeGreaterThanOrEqual(4);
  });

  it('readSessionTranscriptForAction opens an encrypted transcript page in one batch while preserving message order', async () => {
    const sessionId = 'e2ee-transcript-w85';
    const { serverId, cipher } = await seedEncryptedHomeAndSession('E2EE Transcript', 'https://transcript-w85.test', sessionId, 81);
    const rows = await Promise.all(Array.from({ length: 12 }, async (_, index) => SessionMessageV1Schema.parse({
      id: `m-${index + 1}`,
      seq: index + 1,
      localId: null,
      messageRole: 'agent',
      sidechainId: null,
      content: { t: 'encrypted', c: await cipher.encryptRaw({ role: 'agent', content: { type: 'text', text: `msg ${index + 1}` } }) },
      createdAt: index + 1,
    })));
    homes.answer(serverId, `/v1/sessions/${sessionId}/messages`, {
      select: () => ({ body: { messages: rows, hasMore: false, nextBeforeSeq: null, nextAfterSeq: null } }),
    });

    const openPage = vi.spyOn(SessionEncryption.prototype, 'decryptMessages');

    const res = await readSessionTranscriptForAction(
      { context: { surface: 'ui' as const }, sessionId, roles: ['assistant'] as const, scope: 'main' as const },
      { serverId, accountId: 'alice' },
    );

    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    expect(res.items.map(i => ('id' in i ? i.id : ''))).toEqual(rows.map(r => r.id));
    // One batch per page: each batch of a Session from before a new recovery key costs one history read.
    expect(openPage.mock.calls.map(([messages]) => messages.length)).toEqual([rows.length]);
  });

  it('readSessionPublicVisualNetworkConsequence decrypts external-shareable pages concurrently', async () => {
    const sessionId = 'e2ee-visual-w85';
    const { serverId, cipher } = await seedEncryptedHomeAndSession('E2EE Visual', 'https://visual-w85.test', sessionId, 91);
    const itemId = 'published-visual';
    const item = { ...sampleBoardItem, destination: 'transcript' };
    const callId = 'publish-visual';
    const visualCall = { role: 'agent', content: { type: 'codex', data: {
      type: 'tool-call', callId, id: callId, name: 'session_board_item_upsert',
      input: { sessionId, itemId, expectedItemRevision: null, destination: 'transcript', item },
    } } };
    const visualResult = { role: 'agent', content: { type: 'codex', data: {
      type: 'tool-call-result', callId, id: 'published-visual-result', isError: false,
      output: JSON.stringify({ v: 1, serverId, sessionId, destination: null, itemDestination: 'transcript',
        result: { operation: 'upsert_item', itemId, outcome: 'created', itemRevision: VALID_REV } }),
    } } };
    const reference = { v: 1, references: [{ v: 1, itemId, itemRevision: VALID_REV,
      sourceAddress: { serverId, sessionId } }] };
    const rows = await Promise.all(Array.from({ length: 12 }, async (_, index) => ({
      id: `v-${index + 1}`,
      seq: index + 1,
      localId: null,
      messageRole: 'agent',
      sidechainId: null,
      content: { t: 'encrypted', c: await cipher.encryptRaw(
        index === 0 ? visualCall : index === 1 ? visualResult : { role: 'agent', content: { type: 'text', text: `vis ${index + 1}` } },
      ) },
      surfaceItemReference: index === 1 ? reference : null,
      createdAt: index + 1,
    })));
    homes.answer(serverId, `/v1/sessions/${sessionId}/messages`, {
      select: () => ({ body: { messages: rows, hasMore: false, nextBeforeSeq: null, nextAfterSeq: null, publicationBlocked: false } }),
    });
    homes.answer(serverId, `/v2/sessions/${sessionId}/system-records/record`, {
      body: { record: { id: 'visual-row', revision: VALID_REV,
        address: { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: itemId },
        content: { t: 'encrypted', c: await cipher.encryptRaw(item) }, createdAt: ISO, updatedAt: ISO,
      } },
    });

    let decryptInFlight = 0;
    let decryptPeak = 0;
    const origDecryptRaw = SessionEncryption.prototype.decryptRaw;
    vi.spyOn(SessionEncryption.prototype, 'decryptRaw').mockImplementation(async function (this: SessionEncryption, ciphertext: string) {
      decryptInFlight += 1;
      if (decryptInFlight > decryptPeak) decryptPeak = decryptInFlight;
      try {
        await delay(15);
        return await origDecryptRaw.call(this, ciphertext);
      } finally {
        decryptInFlight -= 1;
      }
    });

    const res = await readSessionPublicVisualNetworkConsequence({
      scope: { serverId, accountId: 'alice' },
      sessionId,
    });

    expect(res).toEqual({ status: 'ready', visualCount: 1, networkVisualCount: 0, policies: [] });
    expect(decryptPeak).toBeGreaterThanOrEqual(4);
  });
});
