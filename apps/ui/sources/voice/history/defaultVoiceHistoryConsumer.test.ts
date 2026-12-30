import 'fake-indexeddb/auto';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDeferred, createSessionFixture } from '@/dev/testkit';

const fixtureMetadata = (() => {
    const metadata = createSessionFixture().metadata;
    if (!metadata) throw new Error('Canonical Session fixture metadata missing');
    return metadata;
})();
import { VoiceProviderContributionSchema } from '@happier-dev/protocol/plugins/contributions/voice';
import { VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_KEY } from '@happier-dev/protocol/voice/sessionBinding';
import type {
  ServerAccountRequestAuthority,
} from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { SessionCurrentProjectionRecordV1Schema, type SessionCurrentProjectionRecordV1 } from '@happier-dev/protocol/sessions/listing/response';
import { SESSION_MESSAGES_PAGE_SIZE, SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

import type { DefaultVoiceHistoryRuntime } from './defaultVoiceHistoryConsumer';
import { VoiceHistoryOperationSupersededError, type VoiceHistoryExportArtifact } from './voiceHistoryConsumer';

vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock({ confirmResult: true }).module;
});

const historyHttp = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(historyHttp);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { createVoiceProviderRegistry } = await import('@/voice/registry/providerRegistry');
const { buildSystemSessionMetadataV1 } = await import('@happier-dev/protocol/sessions/control/contract');
const buildVoiceConversationMetadata = () => buildSystemSessionMetadataV1({ key: 'voice_conversation', hidden: true });
const { buildRealtimeConversationRawRecord } = await import('@/voice/transcript/VoiceTranscriptProjector');
const { createDefaultVoiceHistoryConsumerFromRuntime, createDefaultVoiceHistoryConsumer,
  resolveVoiceHistoryProviderLabel } = await import('./defaultVoiceHistoryConsumer');
const { tLoose } = await import('@/text');
const { captureServerRequestAuthorityForServerAccountScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope');
const { setRuntimeFetch, resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');

async function captureHistoryAuthority(accountId: string) {
  await historyHttp.reset();
  const serverId = await historyHttp.addHome({ name: 'History authority Home',
    serverUrl: 'https://history-authority.test', accountId, currentAccount: true, active: false });
  setRuntimeFetch(createSessionReadBatchFetchBoundary(historyHttp.request));
  return await captureServerRequestAuthorityForServerAccountScope({
    scope: { serverId, accountId }, activeRequest: historyHttp.request,
  });
}

afterEach(async () => {
  resetRuntimeFetch();
  await historyHttp.reset();
});

describe('canonical History Account boundary', () => {
  it('exports the missing middle after a saved conversation grows while disconnected', async () => {
    const { switchConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    const homeId = await historyHttp.addHome({ name: 'Long History Home', serverUrl: 'https://long-history.test',
      accountId: 'long-history-account', currentAccount: true });
    const id = 'long-history';
    const initialCount = 2;
    const finalCount = initialCount + 2 * SESSION_MESSAGES_PAGE_SIZE + 10;
    let remoteCount = initialCount;
    const sessionResponse = () => createPlainSessionByIdResponseFixture(createSessionFixture({
      id, serverId: homeId, seq: remoteCount, active: false,
      metadata: { ...fixtureMetadata, ...buildVoiceConversationMetadata() },
    }));
    historyHttp.answer(homeId, '/v2/sessions', { select: () => ({
      body: { sessions: [sessionResponse().session], hasNext: false, nextCursor: null },
    }) });
    historyHttp.answer(homeId, '/v2/sessions/archived', { body: { sessions: [], hasNext: false, nextCursor: null } });
    historyHttp.answer(homeId, `/v2/sessions/${id}`, { select: () => ({ body: sessionResponse() }) });
    const turnText = (seq: number) => `Saved turn ${seq}`;
    historyHttp.answer(homeId, `/v1/sessions/${id}/messages`, { select: (_input, { url }) => {
      const query = new URL(url).searchParams;
      const newest = Math.min(remoteCount, Number(query.get('beforeSeq') ?? remoteCount + 1) - 1);
      const limit = Number(query.get('limit') ?? SESSION_MESSAGES_PAGE_SIZE);
      const messages = Array.from({ length: Math.min(newest, limit) }, (_, index) => {
        const seq = newest - index;
        const messageId = `long-history-${seq}`;
        return { id: messageId, localId: null, seq, createdAt: seq, messageRole: 'agent', content: { t: 'plain',
          v: buildRealtimeConversationRawRecord({ id: messageId, role: 'assistant', text: turnText(seq) }) } };
      });
      const hasMore = newest > limit;
      return { body: SessionMessagesPageV1Schema.parse({
        messages, hasMore, nextBeforeSeq: hasMore ? messages.at(-1)?.seq : null,
      }) };
    } });
    setRuntimeFetch(createSessionReadBatchFetchBoundary(historyHttp.request));
    try {
      await switchConnectionToActiveServer();
      const consumer = createDefaultVoiceHistoryConsumer();
      expect((await consumer.open()).rows.map(row => row.text)).toEqual([turnText(1), turnText(2)]);
      expect((await consumer.loadOlder()).hasMore).toBe(false);

      // The socket boundary is disconnected. Only Home knows about these turns.
      remoteCount = finalCount;
      const artifact = await consumer.exportHistory({ range: 'all' });
      expect(artifact.rowCount).toBe(finalCount);
      expect(JSON.parse([...artifact.chunks()].join('')).entries.map((row: { text: string }) => row.text))
        .toEqual(Array.from({ length: finalCount }, (_, index) => turnText(index + 1)));
    } finally {
      await disconnectActiveServerConnection();
    }
  });

  it('loads one discovery page at a time and reuses warm metadata on explicit refresh', async () => {
    const { storage } = await import('@/sync/domains/state/storage');
    const { sync } = await import('@/sync/syncEngine');
    const { planSessionTranscriptEviction } = await import('@/sync/engine/sessions/sessionTranscriptRetention');
    const { readMountedSessionTranscriptConsumerSessionIdsForRetention } = await import('@/sync/runtime/sessionRealtimeTranscriptConsumers');
    const { switchConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    const homeId = await historyHttp.addHome({ name: 'Warm History Home', serverUrl: 'https://warm-history.test',
      accountId: 'warm-history-account', currentAccount: true });
    const sessions = Object.fromEntries(Array.from({ length: 100 }, (_, index) => {
      const id = `warm-history-${index}`;
      return [id, createSessionFixture({ id, serverId: homeId, seq: 20, active: false,
        metadata: { ...fixtureMetadata, ...buildVoiceConversationMetadata() } })];
    }));
    const records = Object.values(sessions).map(session => createPlainSessionByIdResponseFixture(session).session);
    let olderDiscoveryUnavailable = false;
    let sweepDuringOlderRead = false;
    let swept = false;
    historyHttp.answer(homeId, '/v2/sessions', { select: () => {
      if (historyHttp.requests.at(-1)?.path.includes('cursor=older')) {
        return olderDiscoveryUnavailable ? { status: 503 }
          : { body: { sessions: records.slice(50), hasNext: false, nextCursor: null } };
      }
      return { body: { sessions: records.slice(0, 50), hasNext: true, nextCursor: 'older' } };
    } });
    historyHttp.answer(homeId, '/v2/sessions/archived', { body: { sessions: [], hasNext: false, nextCursor: null } });
    for (const id of Object.keys(sessions)) {
      historyHttp.answer(homeId, `/v2/sessions/${id}`, { body: createPlainSessionByIdResponseFixture(sessions[id]!) });
      historyHttp.answer(homeId, `/v1/sessions/${id}/messages`, { select: (_input, { url }) => {
        const older = new URL(url).searchParams.has('beforeSeq');
        if (sweepDuringOlderRead && id === 'warm-history-50' && older) {
          const firstId = 'warm-history-0';
          const plan = planSessionTranscriptEviction({
            hydratedSessionIds: [firstId],
            protectedSessionIds: new Set(readMountedSessionTranscriptConsumerSessionIdsForRetention()),
            lastViewedAtBySessionId: {}, idleSinceAtBySessionId: new Map([[firstId, 0]]),
            nowMs: 1, recentKeepCount: 0, graceMs: 0,
          });
          for (const candidate of plan.evictSessionIds) sync['evictSessionTranscript'](candidate);
          swept = true;
        }
        const seq = older ? 10 : 20;
        const messageId = older ? `${id}-older` : id;
        const hasMore = sweepDuringOlderRead && id === 'warm-history-50' && !older;
        return { body: SessionMessagesPageV1Schema.parse({
          messages: id === 'warm-history-0' || id === 'warm-history-50' ? [{ id: messageId, localId: null, seq,
            createdAt: seq, messageRole: 'agent', content: { t: 'plain',
              v: buildRealtimeConversationRawRecord({ id: messageId, role: 'assistant', text: messageId }) } }] : [],
          hasMore, nextBeforeSeq: hasMore ? seq : null,
        }) };
      } });
    }
    setRuntimeFetch(createSessionReadBatchFetchBoundary(historyHttp.request));
    const metadataRequests = () => historyHttp.requests.filter(request =>
      request.path === '/v2/sessions/read-batch' || /^\/v2\/sessions\/warm-history-\d+$/.test(request.path));
    const metadataReads = () => metadataRequests().length;
    const transcriptReads = () => historyHttp.requests.filter(request =>
      /^\/v1\/sessions\/warm-history-\d+\/messages/.test(request.path)).length;
    try {
      await switchConnectionToActiveServer();
      const consumer = createDefaultVoiceHistoryConsumer();
      const beforeOpen = transcriptReads();
      expect((await consumer.open()).hasMore).toBe(true);
      expect(transcriptReads() - beforeOpen).toBe(50);
      await consumer.loadOlder();
      expect(transcriptReads() - beforeOpen).toBe(100);
      expect(Object.keys(sessions).every(id => storage.getState().sessions[id])).toBe(true);
      const warmReads = metadataReads();
      const warmTranscripts = transcriptReads();
      await consumer.open();
      expect(metadataReads() - warmReads).toBe(0);
      expect(transcriptReads() - warmTranscripts).toBe(50);
      // A known list row may lack its full document; authoritative deletion is a different lifecycle.
      storage.setState(state => {
        const sessions = { ...state.sessions };
        delete sessions['warm-history-0'];
        return { sessions };
      });
      const missingReads = metadataReads();
      await consumer.open();
      expect(storage.getState().sessions['warm-history-0']).toBeDefined();
      expect(metadataReads() - missingReads).toBeLessThanOrEqual(1);
      await consumer.loadOlder();
      expect(consumer.read().rows.map(row => row.text).sort()).toEqual(['warm-history-0', 'warm-history-50']);
      olderDiscoveryUnavailable = true;
      await expect(consumer.exportHistory({ range: 'all' })).rejects.toMatchObject({ code: 'voice_history_load_failed' });
      expect(consumer.read().rows.map(row => row.text).sort()).toEqual(['warm-history-0', 'warm-history-50']);
      const deleteSession = vi.fn(async () => {});
      await expect(consumer.clear(deleteSession)).rejects.toMatchObject({ code: 'voice_history_load_failed' });
      expect(deleteSession).not.toHaveBeenCalled();
      olderDiscoveryUnavailable = false;
      await expect(consumer.exportHistory({ range: 'all' })).resolves.toMatchObject({ range: 'all', rowCount: 2 });
      sync['evictSessionTranscript']('warm-history-50');
      sweepDuringOlderRead = true;
      const artifact = await consumer.exportHistory({ range: 'all' });
      expect(swept).toBe(true);
      expect(JSON.parse([...artifact.chunks()].join('')).entries.map((row: { text: string }) => row.text).sort())
        .toEqual(['warm-history-0', 'warm-history-50', 'warm-history-50-older']);
      expect(readMountedSessionTranscriptConsumerSessionIdsForRetention()).toEqual([]);
    } finally {
      await disconnectActiveServerConnection();
    }
  });

  it.each([false, true])('exports all saved pages and clears only the selected Account (legacy artifact: %s)', async (legacyArtifact) => {
    const { storage } = await import('@/sync/domains/state/storage');
    const { sync } = await import('@/sync/syncEngine');
    const { switchConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const accountA = 'history-account-a';
    const accountB = 'history-account-b';
    await historyHttp.addHome({ name: 'Primary Home', serverUrl: 'https://primary-history.test', accountId: accountA, currentAccount: true });
    const homeId = await historyHttp.addHome({ name: 'Alternate Home', serverUrl: 'https://history-owner.test', accountId: accountA, currentAccount: true });
    setRuntimeFetch(createSessionReadBatchFetchBoundary(historyHttp.request));
    historyHttp.answer(homeId, '/v1/auth/ping', { body: {} });
    historyHttp.answer(homeId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    // A Session somebody else shared and hasn't upgraded is never this person's Voice history.
    historyHttp.answer(homeId, '/v2/sessions/archived', { body: { sessions: [], hasNext: false, nextCursor: null, metadataUpgradeRequiredCount: 1 } });
    const bearer = (init?: RequestInit) => new Headers(init?.headers).get('authorization');
    const carriers = new Map<string, SessionCurrentProjectionRecordV1>();
    let olderCursorStalled = false;
    const seedCarrier = (accountId: string, label: string, seqs: readonly [number, ...number[]]) => {
      const token = createAccountTokenForTests(accountId, { currentAccount: true });
      const authorization = `Bearer ${token}`;
      const id = `history-carrier-${label}`;
      const { machineId: _machineId, ...metadata } = fixtureMetadata;
      const session = createSessionFixture({ id, serverId: homeId, seq: seqs[0], active: false,
        metadata: {
          ...metadata,
          ...(label === 'a'
            ? buildSystemSessionMetadataV1({ key: VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_KEY, hidden: true })
            : buildVoiceConversationMetadata()),
        } });
      const wire = SessionCurrentProjectionRecordV1Schema.parse(createPlainSessionByIdResponseFixture(session).session);
      carriers.set(authorization, wire);
      const ownsCarrier = (init?: RequestInit) => bearer(init) === authorization && carriers.has(authorization);
      historyHttp.answer(homeId, `/v2/sessions/${id}`, { select: (_input, { init }) => ownsCarrier(init)
        ? { body: { session: wire } } : { status: 404 } });
      historyHttp.answer(homeId, `DELETE /v1/sessions/${id}`, { select: (_input, { init }) => {
        if (!ownsCarrier(init)) return { status: 404 };
        carriers.delete(authorization);
        return { body: { success: true } };
      } });
      historyHttp.answer(homeId, `/v1/sessions/${id}/messages`, { select: (_input, { url, init }) => {
        if (!ownsCarrier(init)) return { status: 404 };
        const before = new URL(url).searchParams.get('beforeSeq');
        if (olderCursorStalled && before !== null) {
          return { body: SessionMessagesPageV1Schema.parse({ messages: [], hasMore: true, nextBeforeSeq: Number(before) }) };
        }
        const index = before === null ? 0 : seqs.findIndex(seq => seq < Number(before));
        const seq = seqs[index];
        if (seq === undefined) return { body: { messages: [], hasMore: false, nextBeforeSeq: null } };
        const hasMore = index < seqs.length - 1;
        const messageId = `${label}-${seq}`;
        return { body: SessionMessagesPageV1Schema.parse({ messages: [{
          id: messageId, localId: legacyArtifact && seq === 15 ? 'memory:synopsis:legacy' : null,
          seq, createdAt: seq, messageRole: 'agent', content: { t: 'plain',
            v: buildRealtimeConversationRawRecord({ id: messageId, role: 'assistant', text: `Voice ${label} ${seq}` }) },
        }], hasMore, nextBeforeSeq: hasMore ? seq : null }) };
      } });
      return { id, token };
    };
    const a = seedCarrier(accountA, 'a', legacyArtifact ? [20, 15, 10, 5] : [20, 10, 5]);
    const b = seedCarrier(accountB, 'b', [30]);
    historyHttp.answer(homeId, '/v2/sessions', { select: (_input, { init }) => {
      const carrier = carriers.get(bearer(init) ?? '');
      return { body: { sessions: carrier ? [carrier] : [], hasNext: false, nextCursor: null } };
    } });
    const aContext = { surface: 'agent', authority: 'account_automation', serverId: homeId, expectedAccountId: accountA } as const;
    const exports: VoiceHistoryExportArtifact[] = [];
    const openHistory = () => createDefaultActionExecutor({ voiceHistory: { consumer: createDefaultVoiceHistoryConsumer(),
      saveExportArtifact: async artifact => { exports.push(artifact); } } });
    let stopObservingSettings: (() => void) | undefined;
    try {
      await switchConnectionToActiveServer();
      const publishSettings = vi.fn();
      const observeSettings = () => storage.subscribe((state, previous) => {
        if (state.settings !== previous.settings) publishSettings(state.settings);
      });
      stopObservingSettings = observeSettings();
      const start = historyHttp.requests.length;
      const executor = openHistory();
      expect(await executor.execute('ui.voice_global.history.search', { refresh: true }, aContext))
        .toMatchObject({ ok: true, result: { rows: [{ text: 'Voice a 20' }] } });
      if (!legacyArtifact) {
        expect(await executor.execute('ui.voice_global.history.load_older', {}, aContext))
          .toMatchObject({ ok: true, result: { rows: [{ text: 'Voice a 10' }, { text: 'Voice a 20' }], hasMore: true } });
      }
      expect(await executor.execute('ui.voice_global.history.export', { range: 'all' }, aContext))
        .toMatchObject({ ok: true, result: { rowCount: 3 } });
      expect(JSON.parse([...exports[0]!.chunks()].join('')).entries.map((row: { text: string }) => row.text))
        .toEqual(['Voice a 5', 'Voice a 10', 'Voice a 20']);
      sync['evictSessionTranscript'](a.id);
      olderCursorStalled = true;
      const clearContext = { ...aContext, surface: 'ui', authority: 'present_user',
        presentUserConfirmation: { actionId: 'ui.voice_global.history.clear' } } as const;
      expect(await executor.execute('ui.voice_global.history.clear', {}, clearContext))
        .toMatchObject({ ok: false, errorCode: 'voice_history_load_failed' });
      expect(historyHttp.requests.slice(start).some(request => request.method === 'DELETE')).toBe(false);
      olderCursorStalled = false;
      expect(await executor.execute('ui.voice_global.history.export', { range: 'all' }, aContext))
        .toMatchObject({ ok: true, result: { rowCount: 3 } });

      stopObservingSettings();
      stopObservingSettings = undefined;
      await disconnectActiveServerConnection();
      await switchConnectionToActiveServer();
      stopObservingSettings = observeSettings();
      const reopened = openHistory();
      expect(await reopened.execute('ui.voice_global.history.search', { refresh: true }, aContext))
        .toMatchObject({ ok: true, result: { rows: [{ text: 'Voice a 20' }] } });
      expect(await reopened.execute('ui.voice_global.history.clear', {}, clearContext))
        .toMatchObject({ ok: true, result: { cleared: true } });
      const aRequests = historyHttp.requests.slice(start);
      const aPages = aRequests.filter(request => request.path.startsWith(`/v1/sessions/${a.id}/messages`));
      expect(aPages.map(request => new URL(request.path, request.serverUrl).searchParams.get('beforeSeq')))
        .toEqual(expect.arrayContaining(['20', '10']));
      expect(aRequests.filter(request => request.path.includes(a.id) || request.path === '/v2/sessions/lookup-by-tags')
        .every(request => request.serverId === homeId && request.token === a.token)).toBe(true);
      expect(aRequests.filter(request => request.method === 'DELETE').map(request => request.path)).toEqual([`/v1/sessions/${a.id}`]);
      expect(aRequests.some(request => request.path.startsWith('/v2/account/settings') && request.method !== 'GET')).toBe(false);
      expect(publishSettings).not.toHaveBeenCalled();
      stopObservingSettings();
      stopObservingSettings = undefined;

      await historyHttp.switchAccount(homeId, accountB, { currentAccount: true });
      const other = createDefaultVoiceHistoryConsumer();
      expect((await other.open()).rows.map(row => row.text)).toEqual(['Voice b 30']);
      expect(historyHttp.requests).toContainEqual(expect.objectContaining({ path: expect.stringContaining(`/v1/sessions/${b.id}/messages`), token: b.token }));
      await historyHttp.switchAccount(homeId, accountA, { currentAccount: true });
      expect((await createDefaultVoiceHistoryConsumer().open()).rows).toEqual([]);
    } finally {
      stopObservingSettings?.();
      await disconnectActiveServerConnection();
    }
  });
});

describe('resolveVoiceHistoryProviderTitleKey', () => {
  it('uses exact provider contribution identity and descriptor-owned copy', () => {
    const declarations = [
      { id: 'realtime-openai', title: 'OpenAI Realtime Voice' },
      { id: 'other', title: 'Other provider' },
    ].map((identity) => ({
      pluginId: 'happier.voice.openai',
      providerId: `happier.voice.openai/${identity.id}`,
      declaration: VoiceProviderContributionSchema.parse({
        ...identity,
        kind: 'conversation', roles: ['realtime_conversation'], platforms: ['web'],
        capabilities: { turn: { cancelResponse: true, bargeIn: true },  },
        client: { artifactId: 'voice', exportName: 'activate' },
      }),
    }));
    const registry = createVoiceProviderRegistry({
      bundledContributions: declarations,
      bundledPresentations: declarations.map(({ providerId }) => ({
        providerId,
        settingsSectionId: 'voice.fixture',
        selectionOptions: [{ id: 'byo', modeId: 'byo', order: 1, titleKey: 'wrong.title' }],
      })),
    });

    expect(resolveVoiceHistoryProviderLabel(
      registry,
      {
        pluginId: 'happier.voice.openai',
        contributionId: 'realtime-openai',
      },
      tLoose,
    )).toBe('OpenAI Realtime Voice');
    expect(resolveVoiceHistoryProviderLabel(
      registry,
      {
        pluginId: 'happier.voice.unknown',
        contributionId: 'realtime-openai',
      },
      tLoose,
    )).toBeNull();
  });
});

describe('createDefaultVoiceHistoryConsumerFromRuntime', () => {
  it('bounds hydration and transcript refresh concurrency when opening Voice History', async () => {
    const authority = await captureHistoryAuthority('account-a');
    const hydrationGate = createDeferred<void>();
    const refreshGate = createDeferred<void>();
    const candidates = Array.from({ length: 9 }, (_, index) => ({ id: `conversation-${index}` }));
    const hydrateSession = vi.fn(async (sessionId: string) => {
      await hydrationGate.promise;
      return { kind: 'available' as const, sessionId };
    });
    const refreshedIds: string[] = [];
    let activeRefreshes = 0;
    let peakRefreshes = 0;
    const consumer = createDefaultVoiceHistoryConsumerFromRuntime({
      readActiveScope: () => authority.scope,
      captureAuthority: async () => authority,
      listConversations: async () => ({ items: candidates, nextCursor: null, coverageComplete: true }),
      hydrateSession,
      refreshSessionMessages: async sessionId => {
        refreshedIds.push(sessionId);
        activeRefreshes += 1;
        peakRefreshes = Math.max(peakRefreshes, activeRefreshes);
        await refreshGate.promise;
        activeRefreshes -= 1;
      },
      loadOlderMessages: async () => ({ loaded: 0, hasMore: false, status: 'no_more' }),
      readMessages: () => [],
      readMessagesRevision: () => 0,
      subscribeMessages: () => () => {},
      retireLocalSession: () => undefined,
    }, createVoiceProviderRegistry({}));
    const opening = consumer.open();
    try {
      await vi.waitFor(() => expect(hydrateSession).toHaveBeenCalledTimes(4));
      hydrationGate.resolve();
      await vi.waitFor(() => expect(refreshedIds.length).toBeGreaterThan(0));
    } finally {
      hydrationGate.resolve();
      refreshGate.resolve();
      await opening;
    }
    expect(hydrateSession).toHaveBeenCalledTimes(candidates.length);
    expect(peakRefreshes).toBe(4);
    expect(refreshedIds).toEqual(candidates.map(({ id }) => id));
  });

  it('exposes only safe canonical initial-load stage facts while preserving existing typed and code-compatible failures', async () => {
    const authority = await captureHistoryAuthority('account-a');
    const scope = authority.scope;
    const registry = createVoiceProviderRegistry({});
    const createRuntime = (
      overrides: Partial<DefaultVoiceHistoryRuntime> = {},
    ): DefaultVoiceHistoryRuntime => ({
      readActiveScope: () => scope,
      captureAuthority: async () => authority,
      listConversations: async () => ({ items: [{ id: 'voice-history' }], nextCursor: null, coverageComplete: true }),
      hydrateSession: async (sessionId) => ({ kind: 'available', sessionId }),
      refreshSessionMessages: async () => undefined,
      loadOlderMessages: async () => ({
        loaded: 0,
        hasMore: false,
        status: 'no_more',
      }),
      readMessages: () => [],
      readMessagesRevision: () => 0,
      subscribeMessages: () => () => {},
      retireLocalSession: () => undefined,
      ...overrides,
    });
    const stageCases: ReadonlyArray<Readonly<{
      stage: 'capture_scope' | 'lookup' | 'hydrate' | 'refresh';
      runtime: DefaultVoiceHistoryRuntime;
      status?: number;
    }>> = [
      {
        stage: 'capture_scope',
        runtime: createRuntime({
          captureAuthority: async () => {
            throw new Error('captured account details');
          },
        }),
      },
      {
        stage: 'lookup',
        runtime: createRuntime({
          listConversations: async () => {
            throw Object.assign(new Error('lookup response body'), { status: 503 });
          },
        }),
        status: 503,
      },
      {
        stage: 'hydrate',
        runtime: createRuntime({
          hydrateSession: async () => {
            throw new Error('hydration response body');
          },
        }),
      },
      {
        stage: 'refresh',
        runtime: createRuntime({
          refreshSessionMessages: async () => {
            throw new Error('refresh response body');
          },
        }),
      },
    ];

    for (const testCase of stageCases) {
      const consumer = createDefaultVoiceHistoryConsumerFromRuntime(testCase.runtime, registry);
      await expect(consumer.open()).rejects.toMatchObject({
        code: 'voice_history_load_failed',
        stage: testCase.stage,
        ...(testCase.status === undefined ? {} : { status: testCase.status }),
        message: 'Voice History failed to load',
      });
    }

    const outOfRangeStatusConsumer = createDefaultVoiceHistoryConsumerFromRuntime(
      createRuntime({
        listConversations: async () => {
          throw Object.assign(new Error('lookup response body'), { status: 700 });
        },
      }),
      registry,
    );
    await expect(outOfRangeStatusConsumer.open()).rejects.toMatchObject({
      code: 'voice_history_load_failed',
      stage: 'lookup',
      message: 'Voice History failed to load',
    });
    await expect(outOfRangeStatusConsumer.open()).rejects.not.toHaveProperty('status');

    const superseded = new VoiceHistoryOperationSupersededError();
    await expect(createDefaultVoiceHistoryConsumerFromRuntime(
      createRuntime({
        listConversations: async () => {
          throw superseded;
        },
      }),
      registry,
    ).open()).rejects.toBe(superseded);

    const codeCompatibleSuperseded = {
      code: 'voice_history_operation_superseded',
    } as const;
    await expect(createDefaultVoiceHistoryConsumerFromRuntime(
      createRuntime({
        listConversations: async () => {
          throw codeCompatibleSuperseded;
        },
      }),
      registry,
    ).open()).rejects.toBe(codeCompatibleSuperseded);
  });

  it('performs no lookup when account authority capture fails during a same-server switch', async () => {
    const scopeA = { serverId: 'server-1', accountId: 'account-a' } as const;
    const scopeB = { serverId: 'server-1', accountId: 'account-b' } as const;
    let activeScope: ServerAccountScope = scopeA;
    let releaseCapture!: () => void;
    const captureGate = new Promise<void>((resolve) => {
      releaseCapture = resolve;
    });
    const listConversations = vi.fn(async () => ({ items: [], nextCursor: null, coverageComplete: true }));
    const runtime: DefaultVoiceHistoryRuntime = {
      readActiveScope: () => activeScope,
      captureAuthority: async (requestedScope) => {
        await captureGate;
        if (activeScope.accountId !== requestedScope.accountId) {
          throw new Error('authenticated account does not match captured scope');
        }
        throw new Error('unreachable');
      },
      listConversations,
      hydrateSession: async (sessionId) => ({ kind: 'missing', sessionId, cause: 'not_found' }),
      refreshSessionMessages: async () => undefined,
      loadOlderMessages: async () => ({
        loaded: 0,
        hasMore: false,
        status: 'no_more',
      }),
      readMessages: () => [],
      readMessagesRevision: () => 0,
      subscribeMessages: () => () => {},
      retireLocalSession: () => undefined,
    };
    const registry = createVoiceProviderRegistry({});
    const consumer = createDefaultVoiceHistoryConsumerFromRuntime(runtime, registry);

    const open = consumer.open();
    activeScope = scopeB;
    releaseCapture();

    await expect(open).rejects.toMatchObject({
      code: 'voice_history_load_failed',
      stage: 'capture_scope',
      message: 'Voice History failed to load',
    });
    expect(listConversations).not.toHaveBeenCalled();
  });

  it('rejects a same-server account switch while every in-flight request remains bound to the captured account', async () => {
    const authorityA = await captureHistoryAuthority('account-a');
    const scopeA = authorityA.scope;
    const scopeB = { serverId: scopeA.serverId, accountId: 'account-b' } as const;
    let activeScope: ServerAccountScope = scopeA;
    let resolveLookup!: (sessions: readonly { id: string }[]) => void;
    const lookup = new Promise<readonly { id: string }[]>((resolve) => {
      resolveLookup = resolve;
    });
    const seenAuthorities: ServerAccountRequestAuthority[] = [];
    const runtime: DefaultVoiceHistoryRuntime = {
      readActiveScope: () => activeScope,
      captureAuthority: async () => authorityA,
      listConversations: async (authority) => {
        seenAuthorities.push(authority);
        return { items: await lookup, nextCursor: null, coverageComplete: true };
      },
      hydrateSession: async (sessionId, authority) => {
        seenAuthorities.push(authority);
        return { kind: 'available', sessionId };
      },
      refreshSessionMessages: async (_sessionId, authority) => {
        seenAuthorities.push(authority);
      },
      loadOlderMessages: async (_sessionId, authority) => {
        seenAuthorities.push(authority);
        return { loaded: 0, hasMore: false, status: 'no_more' };
      },
      readMessages: () => [],
      readMessagesRevision: () => 0,
      subscribeMessages: () => () => {},
      retireLocalSession: () => undefined,
    };
    const registry = createVoiceProviderRegistry({});
    const consumer = createDefaultVoiceHistoryConsumerFromRuntime(runtime, registry);

    const open = consumer.open();
    activeScope = scopeB;
    resolveLookup([{ id: 'voice-history' }]);

    await expect(open).rejects.toMatchObject({
      name: 'VoiceHistoryOperationSupersededError',
    });
    expect(seenAuthorities).toEqual([authorityA, authorityA]);
    expect(seenAuthorities.every((authority) => (
      authority.context.token === authorityA.context.token
      && authority.scope.accountId === 'account-a'
    ))).toBe(true);
  });
});
