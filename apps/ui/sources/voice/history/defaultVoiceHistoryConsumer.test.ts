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
import type {
  ServerAccountRequestAuthority,
} from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { SessionCurrentProjectionRecordV1Schema} from '@happier-dev/protocol/sessions/listing/response';
import { SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

import type { DefaultVoiceHistoryRuntime } from './defaultVoiceHistoryConsumer';
import { VoiceHistoryOperationSupersededError } from './voiceHistoryConsumer';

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
  it('loads one discovery page at a time and reuses warm metadata on explicit refresh', async () => {
    const { storage } = await import('@/sync/domains/state/storage');
    const { switchConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    const homeId = await historyHttp.addHome({ name: 'Warm History Home', serverUrl: 'https://warm-history.test',
      accountId: 'warm-history-account', currentAccount: true });
    const sessions = Object.fromEntries(Array.from({ length: 100 }, (_, index) => {
      const id = `warm-history-${index}`;
      return [id, createSessionFixture({ id, serverId: homeId, seq: 20, active: false,
        metadata: { ...fixtureMetadata, ...buildVoiceConversationMetadata() } })];
    }));
    const records = Object.values(sessions).map(session => createPlainSessionByIdResponseFixture(session).session);
    historyHttp.answer(homeId, '/v2/sessions', { select: () => ({ body: historyHttp.requests.at(-1)?.path.includes('cursor=older')
      ? { sessions: records.slice(50), hasNext: false, nextCursor: null }
      : { sessions: records.slice(0, 50), hasNext: true, nextCursor: 'older' } }) });
    historyHttp.answer(homeId, '/v2/sessions/archived', { body: { sessions: [], hasNext: false, nextCursor: null } });
    for (const id of Object.keys(sessions)) {
      historyHttp.answer(homeId, `/v2/sessions/${id}`, { body: createPlainSessionByIdResponseFixture(sessions[id]!) });
      historyHttp.answer(homeId, `/v1/sessions/${id}/messages`, { body: SessionMessagesPageV1Schema.parse({
        messages: [], hasMore: false, nextBeforeSeq: null,
      }) });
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
    } finally {
      await disconnectActiveServerConnection();
    }
  });

  it('keeps cold discovery, hydration and transcript paging on the admitted Account', async () => {
    const { storage } = await import('@/sync/domains/state/storage');
    const { switchConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    const { setRuntimeFetch, resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    await historyHttp.reset();
    installHomeGovernanceBoundaries(historyHttp);
    const homeId = await historyHttp.addHome({ name: 'History Home', serverUrl: 'https://history-owner.test', accountId: 'history-account', currentAccount: true });
  setRuntimeFetch(createSessionReadBatchFetchBoundary(historyHttp.request));
    const sessionId = 'history-carrier';
    const session = createSessionFixture({ id: sessionId, serverId: homeId, seq: 20, active: false,
      metadata: { ...fixtureMetadata, ...buildVoiceConversationMetadata() },
    });
    const wire = SessionCurrentProjectionRecordV1Schema.parse(createPlainSessionByIdResponseFixture(session).session);
    historyHttp.answer(homeId, '/v1/auth/ping', { body: {} });
    historyHttp.answer(homeId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    historyHttp.answer(homeId, '/v2/sessions', { body: { sessions: [wire], hasNext: false, nextCursor: null } });
    historyHttp.answer(homeId, '/v2/sessions/archived', { body: { sessions: [], hasNext: false, nextCursor: null } });
    historyHttp.answer(homeId, `/v2/sessions/${sessionId}`, { body: { session: wire } });
    const page = (seq: number, hasMore: boolean) => SessionMessagesPageV1Schema.parse({ messages: [{
      id: `voice-${seq}`, localId: null, seq, createdAt: seq, messageRole: 'agent',
      content: { t: 'plain', v: buildRealtimeConversationRawRecord({ id: `voice-${seq}`, role: 'assistant', text: `Voice ${seq}` }) },
    }], hasMore, nextBeforeSeq: hasMore ? seq : null });
    historyHttp.answer(homeId, `/v1/sessions/${sessionId}/messages`, { select: () => ({
      body: page(historyHttp.requests.at(-1)?.path.includes('beforeSeq=20') ? 10 : 20,
        !historyHttp.requests.at(-1)?.path.includes('beforeSeq=20')),
    }) });
    try {
      await switchConnectionToActiveServer();
      const consumer = createDefaultVoiceHistoryConsumer();
      await consumer.open();
      expect(consumer.read().rows.map(row => row.text)).toEqual(['Voice 20']);
      expect(historyHttp.requests.filter(request => request.path.startsWith(`/v1/sessions/${sessionId}/messages`))).toHaveLength(1);
      await consumer.loadOlder();
      expect(consumer.read().rows.map(row => row.text)).toEqual(['Voice 10', 'Voice 20']);
      const credentials = await TokenStorage.getCredentialsForServerUrl('https://history-owner.test');
      expect(credentials).not.toBeNull();
      const requests = historyHttp.requests.filter(request => request.path.includes(sessionId) || request.path === '/v2/sessions/lookup-by-tags');
      expect(requests.some(request => request.path.includes('beforeSeq=20'))).toBe(true);
      expect(requests.every(request => request.serverId === homeId && request.token === credentials?.token)).toBe(true);
    } finally {
      await disconnectActiveServerConnection();
      resetRuntimeFetch();
      await historyHttp.reset();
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
      return { kind: 'available', sessionId };
    });
    const refreshedIds: string[] = [];
    let activeRefreshes = 0;
    let peakRefreshes = 0;
    const consumer = createDefaultVoiceHistoryConsumerFromRuntime({
      readActiveScope: () => authority.scope,
      captureAuthority: async () => authority,
      listConversations: async () => ({ items: candidates, nextCursor: null }),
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
      listConversations: async () => ({ items: [{ id: 'voice-history' }], nextCursor: null }),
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
    const listConversations = vi.fn(async () => ({ items: [], nextCursor: null }));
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
      hydrateSession: async () => ({ kind: 'missing' }),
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
        return { items: await lookup, nextCursor: null };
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
