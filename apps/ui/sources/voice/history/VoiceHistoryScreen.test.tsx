import 'fake-indexeddb/auto';
import { waitForTestEvent } from '@/dev/testkit';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';

vi.mock('socket.io-client', async original =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));

import {
  createDeferred,
  createSessionFixture,
  createRenderCommitCounter,
  useRenderCommitCounter,
  renderHook,
  renderScreen as renderHistoryScreen,
  standardCleanup,
} from '@/dev/testkit';
import type { Message } from "@happier-dev/session-core/messages";
import { buildRealtimeConversationTurnMeta } from '@/voice/transcript/VoiceTranscriptProjector';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { resolveVoiceHistoryProviderLabel } from './defaultVoiceHistoryConsumer';
import { t, tLoose } from '@/text';

import {
  createVoiceHistoryConsumer,
  VoiceHistoryOperationSupersededError,
  type VoiceHistoryConsumerDeps,
  type VoiceHistoryProviderSource,
} from './voiceHistoryConsumer';
import {
  clearMountedSessionRealtimeTranscriptConsumers,
  readMountedSessionRealtimeTranscriptConsumerSessionIds,
  readMountedSessionTranscriptConsumerSessionIdsForRetention,
} from '@/sync/runtime/sessionRealtimeTranscriptConsumers';
import { planSessionTranscriptEviction } from '@/sync/engine/sessions/sessionTranscriptRetention';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

const { legendListMock, renderHistoryCell } = await vi.hoisted(async () => {
  const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
  const renderHistoryCell = vi.fn();
  return {
    renderHistoryCell,
    legendListMock: createCapturingLegendListMock({ renderItems: true, memoizeItems: true, onRenderItem: renderHistoryCell }),
  };
});

// Exercise the web dialog at the React Native SDK boundary; Happier's modal
// manager, provider, dialog and translation owners remain real.
vi.mock('react-native', async () => (
  await import('@/dev/testkit/mocks/reactNative')
).createReactNativeWebMock());

// Keep Happier's backend selection and prop normalization real; only the
// third-party list renderer is replaced at the native library boundary.
vi.mock('@legendapp/list/react-native', async (importOriginal) => ({
  ...await importOriginal<typeof import('@legendapp/list/react-native')>(),
  ...legendListMock.module,
}));
vi.mock('@expo/vector-icons', async () => {
  const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
  return createExpoVectorIconsMock();
});
// The History page is a settings page: its header reads the current route.
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await vi.importActual<typeof import('@/dev/testkit/mocks/router')>(
    '@/dev/testkit/mocks/router',
  );
  return createExpoRouterMock({ pathname: '/settings/voice/history' }).module;
});

const OPENAI_SOURCE = Object.freeze({
  pluginId: 'happier.voice.openai',
  contributionId: 'realtime-openai',
});
const XAI_SOURCE = Object.freeze({
  pluginId: 'happier.voice.xai',
  contributionId: 'realtime-grok',
});
const providerRegistry = createDefaultVoiceProviderRegistry();
const readProviderLabel = (source: VoiceHistoryProviderSource | null) =>
  resolveVoiceHistoryProviderLabel(providerRegistry, source, tLoose) ?? source?.contributionId ?? 'Voice provider';

async function renderScreen(...args: Parameters<typeof renderHistoryScreen>) {
  const { ModalProvider } = await import('@/modal');
  return await renderHistoryScreen(args[0], {
    ...args[1],
    wrapper: ({ children }) => <ModalProvider>{children}</ModalProvider>,
  });
}

// These cases exercise an explicitly requested transcript read. Arrival-only
// behavior uses renderScreen directly and never starts a global transcript read.
async function renderRequestedHistory(element: React.ReactElement<{
  consumer: ReturnType<typeof createVoiceHistoryConsumer>;
}>) {
  void element.props.consumer.search().catch(() => {});
  return await renderScreen(element);
}

/** What an action said, read on the row it was asked from; null when it stands anywhere else. */
function readActionMessageIn(screen: Awaited<ReturnType<typeof renderScreen>>, rowTestID: string): unknown {
  return screen.findByTestId(rowTestID)?.findAll(node => typeof node.type === 'string'
    && node.props.testID === 'voice-history-action-message')[0]?.props.children ?? null;
}

async function answerClearDialog(screen: Awaited<ReturnType<typeof renderScreen>>, confirm = true) {
  const { WebAlertModal } = await import('@/modal/components/WebAlertModal');
  await act(async () => {
    screen.pressByTestId('voice-history-clear');
    await Promise.resolve();
  });
  expect(screen.findByType(WebAlertModal).props.config)
    .toMatchObject({ type: 'confirm', destructive: true });
  expect(screen.findHostByTestId('web-modal-confirm')).not.toBeNull();
  await screen.pressByTestIdAsync(confirm ? 'web-modal-confirm' : 'web-modal-cancel');
  await flushAsyncState();
  await waitForTestEvent(screen.subscribe, () => expect(screen.findAllByType(WebAlertModal)).toHaveLength(0));
}

function voiceMessage(input: Readonly<{
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: number;
  source: VoiceHistoryProviderSource;
}>): Message {
  const common = {
    id: input.id,
    localId: null,
    createdAt: input.createdAt,
    text: input.text,
    meta: buildRealtimeConversationTurnMeta(input.source),
  };
  return input.role === 'user'
    ? { ...common, kind: 'user-text' }
    : { ...common, kind: 'agent-text' };
}

let deleteHistorySession = async (_sessionId: string): Promise<unknown> => undefined;
type HistoryScreenFixtureDeps = VoiceHistoryConsumerDeps & { deleteSession: typeof deleteHistorySession };

function createDeps(
  messages: Message[],
  overrides: Partial<HistoryScreenFixtureDeps> = {},
): VoiceHistoryConsumerDeps {
  const { deleteSession = vi.fn(async () => undefined), ...consumerOverrides } = overrides;
  deleteHistorySession = deleteSession;
  return {
    readScopeKey: () => 'server-a/account-a',
    captureScope: vi.fn(async () => ({ key: 'server-a/account-a' })),
    discoverHistorySession: vi.fn(async () => 'voice-history-session'),
    refreshSessionMessages: vi.fn(async () => undefined),
    loadOlderMessages: vi.fn(async () => ({
      loaded: 0,
      hasMore: false,
      status: 'no_more' as const,
    })),
    readMessages: () => messages,
    readMessagesRevision: () => 0,
    subscribeHistorySources: () => () => {},
    resolveProviderLabel: readProviderLabel,
    retireLocalSession: vi.fn(),
    runCarrierOperation: async (operation) => await operation(),
    now: () => new Date('2026-07-29T12:34:56.000Z'),
    ...consumerOverrides,
  };
}

async function flushAsyncState(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('VoiceHistoryScreen', () => {
  let dom: JSDOM;
  let account: Awaited<ReturnType<typeof import('@/voice/settings/panels/voiceSettingsAccountTestHarness').createVoiceSettingsAccountTestHarness>>;
  beforeEach(async () => {
    dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://history.test' });
    for (const key of ['window', 'document', 'HTMLElement', 'Node', 'CustomEvent', 'MutationObserver'] as const) {
      vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key]);
    }
    const { requireReactDOM } = await import('@/utils/web/reactDomCjs');
    const reactDom: typeof import('react-dom') = requireReactDOM();
    // React Test Renderer cannot paint a React DOM portal. Only that third-party
    // renderer boundary is adapted; the actual dialog and Radix SDK remain live.
    vi.spyOn(reactDom, 'createPortal').mockImplementation(children =>
      React.createElement(React.Fragment, null, children) as unknown as React.ReactPortal);
    const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
    await prepareSessionDraftPersistenceStorage();
    clearMountedSessionRealtimeTranscriptConsumers();
    legendListMock.state.reset();
    renderHistoryCell.mockClear();
    const { createVoiceSettingsAccountTestHarness } = await import('@/voice/settings/panels/voiceSettingsAccountTestHarness');
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const { PENDING_INPUT_PROTOCOL_VERSION_V4 } = await import('@happier-dev/protocol/clientCompatibility/primitives');
    const features = createRootLayoutFeaturesResponse();
    account = await createVoiceSettingsAccountTestHarness(settingsParse({}), {
      features: createRootLayoutFeaturesResponse({ capabilities: { session: { ...features.capabilities.session,
        pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V4 } } } }),
    });
    const request = account.request.getMockImplementation()!;
    account.request.mockImplementation(async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
      if (path === '/v1/sessions/voice-history-session' && init?.method === 'DELETE') {
        await deleteHistorySession('voice-history-session');
        return Response.json({ success: true });
      }
      return request(input, init);
    });
  });
  afterEach(() => {
    standardCleanup();
    account?.dispose();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    dom?.window.close();
  });

  it('stops a cold list at its first selected header pages and fetches the next pages only on Load more', async () => {
    const { createDefaultVoiceHistoryConsumer } = await import('./defaultVoiceHistoryConsumer');
    const { buildSystemSessionMetadataV1 } = await import('@happier-dev/protocol/sessions/control/contract');
    const { SessionListQueryV1Schema, SESSION_LIST_PAGE_DEFAULT_LIMIT } = await import('@happier-dev/protocol/sessions/listing/query');
    const { encodeV2SessionListCursorV1 } = await import('@happier-dev/protocol/sessions/control/contract');
    const { createVoiceHistoryListRowFixture } = await import('./voiceConversationHistory.testkit');
    const { storage } = await import('@/sync/domains/state/storage');
    const { sync } = await import('@/sync/sync');
    const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const { installDisconnectedServerSocketBoundary, configureConnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const { createVoiceSettingsAccountTestHarness } = await import('@/voice/settings/panels/voiceSettingsAccountTestHarness');
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    await account.dispose();
    installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
    account = await createVoiceSettingsAccountTestHarness(settingsParse({}), { features: createRootLayoutFeaturesResponse({
      features: { sessions: { enabled: true, filteredListing: { enabled: true } } },
    }) });
    await getServerFeaturesSnapshot({ serverId: account.scope.serverId, force: true });
    await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
    await sync.refreshSessions();
    const makeRow = async (id: string, voice: boolean, archived: boolean) => createVoiceHistoryListRowFixture(
      createSessionFixture({ id, serverId: account.scope.serverId, archivedAt: archived ? 1 : null,
        metadata: { ...createSessionFixture().metadata!, name: id,
          ...(voice ? buildSystemSessionMetadataV1({ key: 'voice_conversation', hidden: true }) : {}) } }),
      { credentials: account.credentials, mode: 'plain' },
    );
    // The Session-list owner fills selected pages. Both first pages contain a
    // full page of Voice headers and retain cursors for an explicit Load more.
    const [active, archived, older] = await Promise.all([
      Promise.all(Array.from({ length: SESSION_LIST_PAGE_DEFAULT_LIMIT }, (_, index) => makeRow(`first-active-${index}`, true, false))),
      Promise.all(Array.from({ length: SESSION_LIST_PAGE_DEFAULT_LIMIT }, (_, index) => makeRow(`first-archived-${index}`, true, true))),
      makeRow('demanded-older-voice', true, false),
    ]);
    const requests: Array<{ storage: string; cursor: string | undefined }> = [];
    const otherSessionReads: string[] = [];
    const request = account.request.getMockImplementation()!;
    account.request.mockImplementation(async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
      if (path === '/v2/sessions/query') {
        const query = SessionListQueryV1Schema.parse(JSON.parse(String(init?.body)));
        requests.push({ storage: query.storage, cursor: query.cursor });
        const more = Boolean(query.cursor);
        return Response.json({ sessions: more ? query.storage === 'active' ? [older] : []
          : query.storage === 'active' ? active : archived,
          hasNext: !more, nextCursor: more ? null : encodeV2SessionListCursorV1(`older-${query.storage}`),
          attentionNextCursor: null, attentionHasNext: false });
      }
      // The independent Sync census returns IDs, not headers or bodies. This
      // guard owns History's query pages and extra Session-content reads.
      if (/\/v\d+\/sessions(?:\/|$)/u.test(path) && path !== '/v2/sessions/metadata-upgrades') otherSessionReads.push(path);
      return request(input, init);
    });
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const screen = await renderScreen(<VoiceHistoryScreen consumer={createDefaultVoiceHistoryConsumer()} saveExportArtifact={vi.fn()} />);
    await waitForTestEvent(screen.subscribe, () => {
      expect(screen.findByTestId('voice-history-conversation-first-active-7')).not.toBeNull();
      expect(screen.findByTestId('voice-history-conversations-load-more')?.props.disabled).toBe(false);
    });
    await flushAsyncState();
    expect(requests).toHaveLength(2);
    expect(requests).toEqual(expect.arrayContaining([
      { storage: 'active', cursor: undefined }, { storage: 'archived', cursor: undefined },
    ]));
    expect(otherSessionReads).toEqual([]);
    expect(screen.findByTestId('voice-history-conversation-demanded-older-voice')).toBeNull();
    await screen.pressByTestIdAsync('voice-history-conversations-load-more');
    await waitForTestEvent(screen.subscribe, () => expect(screen.findByTestId('voice-history-conversation-demanded-older-voice')).not.toBeNull());
    await flushAsyncState();
    expect(requests).toHaveLength(4);
    expect(requests.slice(2).every(query => Boolean(query.cursor))).toBe(true);
    expect(otherSessionReads).toEqual([]);
    await screen.unmount();
  });

  it('reads no transcript bodies on list arrival and reads the opened transcript only once', async () => {
    const { createDefaultVoiceHistoryConsumer } = await import('./defaultVoiceHistoryConsumer');
    const { buildSystemSessionMetadataV1 } = await import('@happier-dev/protocol/sessions/control/contract');
    const { createVoiceHistoryListRowFixture } = await import('./voiceConversationHistory.testkit');
    const { createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { createSessionReadBatchFetchBoundary } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
    const { buildRealtimeConversationRawRecord } = await import('@/voice/transcript/VoiceTranscriptProjector');
    const { buildSessionTurnsProjectionV1 } = await import('@happier-dev/protocol/sessions/turns/sessionTurnV1');
    const { registerMountedWorkspaceAction } = await import('@/components/appShell/workspace/workspaceActionRuntime');
    const { useHydrateSessionForRoute } = await import('@/hooks/session/useHydrateSessionForRoute');
    const { useSessionSurfaceActivation } = await import('@/components/sessions/shell/view/useSessionSurfaceActivation');
    const { storage } = await import('@/sync/domains/state/storage');
    const { sync } = await import('@/sync/sync');
    const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const { installDisconnectedServerSocketBoundary, configureConnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const { createVoiceSettingsAccountTestHarness } = await import('@/voice/settings/panels/voiceSettingsAccountTestHarness');
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    await account.dispose();
    installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
    account = await createVoiceSettingsAccountTestHarness(settingsParse({}), { features: createRootLayoutFeaturesResponse({
      features: { sessions: { enabled: true, filteredListing: { enabled: true } } },
    }) });
    await getServerFeaturesSnapshot({ serverId: account.scope.serverId, force: true });
    await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
    await sync.refreshSessions();
    const session = createSessionFixture({ id: 'lazy-history-body', serverId: account.scope.serverId,
      seq: 1, metadata: { ...createSessionFixture().metadata!, name: 'Saved caption',
        ...buildSystemSessionMetadataV1({ key: 'voice_conversation', hidden: true }) } });
    const row = await createVoiceHistoryListRowFixture(session, { credentials: account.credentials, mode: 'plain' });
    const unopened = createSessionFixture({ ...session, id: 'leave-history-unopened', metadata: {
      ...session.metadata!, voiceConversationScopeV1: { v: 1, kind: 'session_root', sessionRootId: 'missing-coding-root' },
    } });
    const unopenedRow = await createVoiceHistoryListRowFixture(unopened, { credentials: account.credentials, mode: 'plain' });
    const removed = createSessionFixture({ ...session, id: 'removed-from-voice-history' });
    const removedRow = await createVoiceHistoryListRowFixture(removed, { credentials: account.credentials, mode: 'plain' });
    const currentRecord = createSessionFixture({ id: removed.id, serverId: account.scope.serverId,
      seq: 2, updatedAt: 2, metadataVersion: 2 });
    const request = account.request.getMockImplementation()!;
    const bodyReads: string[] = [];
    account.request.mockImplementation(createSessionReadBatchFetchBoundary(async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
      if (path === '/v2/sessions/query') {
        const query = JSON.parse(String(init?.body)) as { storage: string };
        return Response.json({ sessions: query.storage === 'archived' ? [] : [row, unopenedRow, removedRow],
          hasNext: false, nextCursor: null, attentionNextCursor: null, attentionHasNext: false });
      }
      if (path === '/v2/sessions') return Response.json({ sessions: [row, unopenedRow, removedRow], hasNext: false, nextCursor: null });
      if (path === '/v2/sessions/archived') return Response.json({ sessions: [], hasNext: false, nextCursor: null });
      if (path === `/v2/sessions/${session.id}`) return Response.json(createPlainSessionByIdResponseFixture(session));
      if (path === `/v2/sessions/${unopened.id}`) return Response.json(createPlainSessionByIdResponseFixture(unopened));
      if (path === `/v2/sessions/${removed.id}`) return Response.json(createPlainSessionByIdResponseFixture(currentRecord));
      if (path === `/v1/sessions/${session.id}/turns`) return Response.json(buildSessionTurnsProjectionV1({
        sessionId: session.id, updatedAt: 1, turns: [] }));
      if (path.endsWith('/messages')) {
        bodyReads.push(path);
        return Response.json({ messages: [{ id: 'lazy-turn', localId: null, seq: 1, createdAt: 1, messageRole: 'agent',
          content: { t: 'plain', v: buildRealtimeConversationRawRecord({ id: 'lazy-turn', role: 'assistant', text: 'Opened history' }) } }],
        hasMore: false, nextBeforeSeq: null });
      }
      return request(input, init);
    }));
    const consumer = createDefaultVoiceHistoryConsumer();
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const screen = await renderScreen(<VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />);
    await waitForTestEvent(screen.subscribe, () => expect(screen.findByTestId(`voice-history-conversation-${session.id}`)).not.toBeNull());
    expect(screen.getTextContent()).toContain('Saved caption');
    await act(async () => { screen.changeTextByTestId('voice-history-search', 'Saved'); });
    expect(bodyReads).toEqual([]);
    const navigations: string[] = [];
    const unregister = registerMountedWorkspaceAction(async navigation => {
      const input = navigation.input as { href: string };
      navigations.push(input.href);
      return { ok: true };
    });
    try {
      await screen.pressByTestIdAsync(`voice-history-conversation-${session.id}`);
      await vi.waitFor(() => expect(navigations).toEqual([`/session/${session.id}?serverId=${account.scope.serverId}`]));
      expect(bodyReads).toEqual([]);
      // Navigation is the platform boundary. Mount the real Session route reader
      // for its selected address; History never owns a second transcript loader.
      const route = await renderHook(() => {
        useHydrateSessionForRoute(session.id, 'History.open', { serverId: account.scope.serverId });
        useSessionSurfaceActivation({ sessionId: session.id, serverId: account.scope.serverId,
          surfaceFocused: true, surfaceVisible: true, routeAnchor: true,
          onSessionVisible: sync.onSessionVisible });
      });
      try {
        await vi.waitFor(() => expect(bodyReads).toEqual([`/v1/sessions/${session.id}/messages`]));
        await route.rerender();
        expect(bodyReads).toEqual([`/v1/sessions/${session.id}/messages`]);
      } finally { await route.unmount(); }
      await screen.pressByTestIdAsync(`voice-history-conversation-${removed.id}`);
      // It is no Voice conversation any more, so its row is gone and the list says it above the rows.
      await vi.waitFor(() => {
        expect(screen.findByTestId('voice-history-action-message')?.props.children)
          .toBe(t('settingsVoice.history.recoveryOpenFailed'));
      });
      expect(screen.findByTestId(`voice-history-conversation-${removed.id}`)).toBeNull();
      expect(navigations).toHaveLength(1);
      await screen.pressByTestIdAsync(`voice-history-conversation-${unopened.id}-continue`);
      const recoveryID = `voice-history-conversation-${unopened.id}-recover`;
      await vi.waitFor(() => {
        expect(readActionMessageIn(screen, `voice-history-conversation-${unopened.id}`))
          .toBe(t('voice.readiness.provider_unselected'));
        expect(screen.getTextContent(screen.findHostByTestId(recoveryID)!)).toContain(t('voicePresence.setUp'));
      });
      const { router } = await import('expo-router');
      const { SETTINGS_ROUTES } = await import('@/components/settings/catalog/routes');
      await screen.pressByTestIdAsync(recoveryID);
      expect(router.push).toHaveBeenCalledWith(SETTINGS_ROUTES.voice);
    } finally { unregister(); installDisconnectedServerSocketBoundary(); }
  });

  it('offers no older messages under a History that is known to be empty', async () => {
    const { createVoiceSettingsAccountTestHarness } = await import('@/voice/settings/panels/voiceSettingsAccountTestHarness');
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const { installDisconnectedServerSocketBoundary, configureConnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const { storage } = await import('@/sync/domains/state/storage');
    const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    await account.dispose();
    installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
    try {
      account = await createVoiceSettingsAccountTestHarness(settingsParse({}), { features: createRootLayoutFeaturesResponse({
        features: { sessions: { enabled: true, filteredListing: { enabled: true } } },
      }) });
      const request = account.request.getMockImplementation()!;
      account.request.mockImplementation(async (input, init) =>
        new URL(input instanceof Request ? input.url : String(input)).pathname.startsWith('/v2/sessions')
          ? Response.json({ sessions: [], hasNext: false, nextCursor: null, attentionNextCursor: null, attentionHasNext: false })
          : request(input, init));
      await getServerFeaturesSnapshot({ serverId: account.scope.serverId, force: true });
      await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
      const consumer = createVoiceHistoryConsumer(createDeps([]));
      const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
      const screen = await renderRequestedHistory(<VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />);
      await vi.waitFor(() => expect(consumer.getReadState()).toBe('ready'));
      expect(consumer.read().hasMore).not.toBe(false);
      await waitForTestEvent(screen.subscribe, () => expect(screen.findByTestId('voice-history-conversations-empty')).not.toBeNull());
      expect(screen.findByTestId('voice-history-load-older')).toBeNull();
    } finally { installDisconnectedServerSocketBoundary(); }
  });

  it('honors the History clear Action policy after the person confirms the destructive dialog', async () => {
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    account.replaceSettings(settingsParse({ actionsSettingsV1: { v: 1,
      actions: { 'ui.voice_global.history.clear': { disabledSurfaces: ['ui'] } } } }));
      const deleteSession = vi.fn(async () => ({ success: true as const }));
      const consumer = createVoiceHistoryConsumer(createDeps([], { deleteSession }));
      const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
      const screen = await renderRequestedHistory(<VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />);
      await waitForTestEvent(screen.subscribe, () => expect(screen.findByTestId('voice-history-clear')).not.toBeNull());
      await answerClearDialog(screen);
      expect(deleteSession).not.toHaveBeenCalled();
      expect(consumer.read().sessionId).toBe('voice-history-session');
  });

  it('keeps collection search and actions available while transcript discovery is pending, then settles the original read', async () => {
    const discovery = createDeferred<string | null>();
    const consumer = createVoiceHistoryConsumer(createDeps([
      voiceMessage({ id: 'kept', role: 'user', text: 'Release planned', createdAt: 1, source: OPENAI_SOURCE }),
    ], { discoverHistorySession: () => discovery.promise }));
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const screen = await renderRequestedHistory(<VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />);
    expect(screen.findByTestId('voice-history-search')).not.toBeNull();
    expect(screen.findByTestId('voice-history-export')).not.toBeNull();
    expect(screen.findByTestId('voice-history-clear')).not.toBeNull();
    await act(async () => { screen.findByTestId('voice-history-search')!.props.onChangeText('Release'); });
    await act(async () => { discovery.resolve('voice-history-session'); await discovery.promise; });
    await waitForTestEvent(screen.subscribe, () => expect(screen.findByTestId('voice-history-row-kept')).not.toBeNull());
  });

  it('pauses realtime transcript routing while the retained History is hidden', async () => {
    const discoverHistorySession = vi.fn(async () => 'voice-history-session');
    const consumer = createVoiceHistoryConsumer(createDeps([], { discoverHistorySession }));
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const presentationControl = createDeferred<(presented: boolean) => void>();
    function HistoryFixture() {
      const [presented, setPresented] = React.useState(true);
      React.useEffect(() => { presentationControl.resolve(setPresented); }, []);
      return (
        <PluginSurfaceFocusEligibilityProvider active={false} presentationActive={presented}>
          <VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />
        </PluginSurfaceFocusEligibilityProvider>
      );
    }
    void consumer.search().catch(() => {});
    const screen = await renderScreen(<HistoryFixture />);

    await flushAsyncState();
    expect(readMountedSessionRealtimeTranscriptConsumerSessionIds())
      .toEqual(['voice-history-session']);
    expect(readMountedSessionTranscriptConsumerSessionIdsForRetention())
      .toEqual(['voice-history-session']);
    const plan = () => planSessionTranscriptEviction({
      hydratedSessionIds: ['ordinary-session', 'voice-history-session'],
      protectedSessionIds: new Set(readMountedSessionTranscriptConsumerSessionIdsForRetention()),
      lastViewedAtBySessionId: {},
      idleSinceAtBySessionId: new Map([
        ['ordinary-session', 0],
        ['voice-history-session', 0],
      ]),
      nowMs: 1,
      recentKeepCount: 0,
      graceMs: 0,
    });
    expect(plan().evictSessionIds).toEqual(['ordinary-session']);

    const setPresented = await presentationControl.promise;
    await act(async () => { setPresented(false); });
    expect.soft(readMountedSessionRealtimeTranscriptConsumerSessionIds(), 'hidden realtime destinations')
      .toEqual([]);
    expect(readMountedSessionTranscriptConsumerSessionIdsForRetention()).toEqual(['voice-history-session']);
    expect(plan().evictSessionIds).toEqual(['ordinary-session']);

    await act(async () => { setPresented(true); });
    expect(readMountedSessionRealtimeTranscriptConsumerSessionIds()).toEqual(['voice-history-session']);
    expect(discoverHistorySession).toHaveBeenCalledTimes(1);
    expect(consumer.getReadState()).toBe('ready');

    await screen.unmount();
    expect(readMountedSessionRealtimeTranscriptConsumerSessionIds()).toEqual([]);
    expect(readMountedSessionTranscriptConsumerSessionIdsForRetention()).toEqual([]);
    expect(plan().evictSessionIds).toEqual(['ordinary-session', 'voice-history-session']);
  });

  it('keeps transcript controls available for multiple ordinary Voice conversations', async () => {
    const consumer = createVoiceHistoryConsumer(createDeps([
      voiceMessage({ id: 'question', role: 'user', text: 'My conversation', createdAt: 1, source: OPENAI_SOURCE }),
    ], { discoverHistorySession: async () => ['first-conversation', 'second-conversation'] }));
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const screen = await renderRequestedHistory(<VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />);
    await waitForTestEvent(screen.subscribe, () => expect(screen.findByTestId('voice-history-search')).not.toBeNull());
    expect(screen.findByTestId('voice-history-export')).not.toBeNull();
    expect(readMountedSessionRealtimeTranscriptConsumerSessionIds()).toEqual(['first-conversation', 'second-conversation']);
  });

  it('renders zero history cells while typed search awaits the applied query, then shows the admitted results', async () => {
    const consumer = createVoiceHistoryConsumer(createDeps([
      voiceMessage({ id: 'release', role: 'user', text: 'Release planned', createdAt: 1, source: OPENAI_SOURCE }),
      voiceMessage({ id: 'other', role: 'assistant', text: 'Another topic', createdAt: 2, source: OPENAI_SOURCE }),
    ]));
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const screen = await renderRequestedHistory(<VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />);
    await waitForTestEvent(screen.subscribe, () => expect(screen.findByTestId('voice-history-transcript')).not.toBeNull());
    await screen.pressByTestIdAsync('voice-history-transcript');
    expect(screen.findByTestId('voice-history-row-other')).not.toBeNull();
    const before = legendListMock.state.props;
    renderHistoryCell.mockClear();

    act(() => { screen.findByTestId('voice-history-search')!.props.onChangeText('Release'); });

    expect(screen.findByTestId('voice-history-search')!.props.value).toBe('Release');
    expect(renderHistoryCell).toHaveBeenCalledTimes(0);
    expect(legendListMock.state.props.data).toBe(before.data);
    expect(legendListMock.state.props.keyExtractor).toBe(before.keyExtractor);
    expect(legendListMock.state.props.getItemType).toBe(before.getItemType);
    expect(legendListMock.state.props.renderItem).toBe(before.renderItem);
    expect(screen.findByTestId('voice-history-row-other')).not.toBeNull();
    await waitForTestEvent(screen.subscribe, () => expect(screen.findByTestId('voice-history-row-other')).toBeNull());
    expect(screen.findByTestId('voice-history-row-release')).not.toBeNull();
  });

  it('does not apply a search that the shared Action policy refuses', async () => {
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    const consumer = createVoiceHistoryConsumer(createDeps([
      voiceMessage({ id: 'kept', role: 'user', text: 'Release planned', createdAt: 1, source: OPENAI_SOURCE }),
      voiceMessage({ id: 'other', role: 'assistant', text: 'Another topic', createdAt: 2, source: OPENAI_SOURCE }),
    ]));
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const screen = await renderRequestedHistory(<VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />);
    await waitForTestEvent(screen.subscribe, () => expect(screen.findByTestId('voice-history-transcript')).not.toBeNull());
    await screen.pressByTestIdAsync('voice-history-transcript');
    expect(screen.findByTestId('voice-history-row-other')).not.toBeNull();
    account.replaceSettings(settingsParse({ ...account.settings, actionsSettingsV1: { v: 1,
      actions: { 'ui.voice_global.history.search': { disabledSurfaces: ['ui'] } } } }));
    await act(async () => { screen.findByTestId('voice-history-search')!.props.onChangeText('Release'); });
    await waitForTestEvent(screen.subscribe, () => expect(screen.findByTestId('voice-history-action-message')).not.toBeNull());
    expect(screen.findByTestId('voice-history-row-other')).not.toBeNull();
    expect(screen.findByTestId('voice-history-row-kept')).not.toBeNull();
  });

  it('leaves a cold collection unfiltered when the Search Action is disabled', async () => {
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    const discoverHistorySession = vi.fn();
    const consumer = createVoiceHistoryConsumer(createDeps([], { discoverHistorySession }));
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    account.replaceSettings(settingsParse({ ...account.settings, actionsSettingsV1: { v: 1,
      actions: { 'ui.voice_global.history.search': { disabledSurfaces: ['ui'] } } } }));
    const screen = await renderScreen(<VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />);

    await act(async () => { screen.findByTestId('voice-history-search')!.props.onChangeText('Archive'); });

    expect(screen.findByTestId('voice-history-action-message')).not.toBeNull();
    expect(discoverHistorySession).not.toHaveBeenCalled();
  });


  it('keeps older pages accessible when the current history query has no matches', async () => {
    const messages = [
      voiceMessage({ id: 'recent', role: 'user', text: 'Recent update', createdAt: 200, source: OPENAI_SOURCE }),
    ];
    const consumer = createVoiceHistoryConsumer(createDeps(messages, {
      loadOlderMessages: async () => {
        messages.push(voiceMessage({ id: 'archived', role: 'assistant', text: 'Archived answer', createdAt: 100, source: OPENAI_SOURCE }));
        return { loaded: 1, hasMore: false, status: 'no_more' as const };
      },
    }));
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const screen = await renderRequestedHistory(<VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />);
    await waitForTestEvent(screen.subscribe, () => expect(screen.findByTestId('voice-history-transcript')).not.toBeNull());
    await screen.pressByTestIdAsync('voice-history-transcript');

    await act(async () => { screen.changeTextByTestId('voice-history-search', 'Archived'); });
    expect(screen.findByTestId('voice-history-row-recent')).toBeNull();
    await screen.pressByTestIdAsync('voice-history-load-older');

    expect(screen.findByTestId('voice-history-search')?.props.value).toBe('Archived');
    expect(screen.findByTestId('voice-history-row-archived')).not.toBeNull();
    expect(screen.findByTestId('voice-history-row-recent')).toBeNull();
  });


  it('loads canonical rows in chronology, searches loaded text, and pages older history', async () => {
    const discovery = createDeferred<string | null>();
    const messages: Message[] = [
      voiceMessage({
        id: 'newer',
        role: 'assistant',
        text: 'A newer response',
        createdAt: 300,
        source: XAI_SOURCE,
      }),
      voiceMessage({
        id: 'middle',
        role: 'user',
        text: 'A question about releases',
        createdAt: 200,
        source: OPENAI_SOURCE,
      }),
    ];
    const loadOlderMessages = vi.fn(async () => {
      messages.push(voiceMessage({
        id: 'older',
        role: 'assistant',
        text: 'The oldest response',
        createdAt: 100,
        source: OPENAI_SOURCE,
      }));
      return { loaded: 1, hasMore: false, status: 'no_more' as const };
    });
    const resolveProviderLabel = vi.fn(readProviderLabel);
    const consumer = createVoiceHistoryConsumer(createDeps(messages, {
      discoverHistorySession: async () => await discovery.promise,
      loadOlderMessages,
      resolveProviderLabel,
    }));
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const screen = await renderRequestedHistory(
      <VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />,
    );

    // Collection controls do not wait for the separate transcript read.
    expect(screen.findByTestId('voice-history-search')).not.toBeNull();
    expect(screen.findByTestId('voice-history-empty')).toBeNull();
    // The pending read says so in place, and the history actions are already there (held until it settles).
    expect(screen.findByTestId('voice-history-transcripts-loading')).not.toBeNull();
    expect(screen.findByTestId('voice-history-export')?.props.disabled).toBe(true);
    expect(screen.findByTestId('voice-history-clear')?.props.disabled).toBe(true);

    await act(async () => {
      discovery.resolve('voice-history-session');
      await discovery.promise;
    });
    // The realtime transcript is one conversation row; its turns open under it.
    await screen.pressByTestIdAsync('voice-history-transcript');

    const initialText = screen.getTextContent();
    // The conversation row previews the latest line first; the turns below it read oldest first.
    expect(initialText.indexOf('A question about releases')).toBeLessThan(
      initialText.lastIndexOf('A newer response'),
    );
    expect(initialText).toContain(readProviderLabel(OPENAI_SOURCE));
    expect(initialText).toContain(readProviderLabel(XAI_SOURCE));
    // The turn's row element carries its spoken label (the rendered host may not).
    const newerRow = screen.findAll((node) => node.props?.testID === 'voice-history-row-newer'
      && typeof node.props?.accessibilityLabel === 'string')[0];
    expect(newerRow?.props.accessibilityRole).toBe('text');
    expect(newerRow?.props.accessibilityLabel).toContain(readProviderLabel(XAI_SOURCE));
    expect(newerRow?.props.accessibilityLabel).toContain('A newer response');
    expect(screen.findByTestId('voice-history-search')?.props.accessibilityLabel)
      .toBe('Search voice history');

    await act(async () => {
      screen.changeTextByTestId('voice-history-search', 'newer');
    });
    expect(screen.getTextContent()).toContain('A newer response');
    expect(screen.getTextContent()).not.toContain('A question about releases');

    await act(async () => {
      screen.changeTextByTestId('voice-history-search', '');
    });
    resolveProviderLabel.mockClear();
    await screen.pressByTestIdAsync('voice-history-load-older');

    expect(loadOlderMessages).toHaveBeenCalledTimes(1);
    // The enlarged slice is projected exactly once for the three loaded rows.
    // Deriving the rendered snapshot from the consumer must not re-project on
    // each render the surrounding operation state causes.
    expect(resolveProviderLabel).toHaveBeenCalledTimes(3);
    const pagedText = screen.getTextContent();
    expect(pagedText.indexOf('The oldest response')).toBeLessThan(
      pagedText.indexOf('A question about releases'),
    );
    expect(screen.findByTestId('voice-history-load-older')).toBeNull();
  });

  it('renders a voice turn that lands while History is already open', async () => {
    const messages: Message[] = [
      voiceMessage({
        id: 'existing',
        role: 'user',
        text: 'A question already in history',
        createdAt: 100,
        source: OPENAI_SOURCE,
      }),
    ];
    let messagesRevision = 1;
    const listeners = new Set<() => void>();
    const consumer = createVoiceHistoryConsumer(createDeps(messages, {
      readMessages: () => [...messages],
      readMessagesRevision: () => messagesRevision,
      subscribeHistorySources: (listener) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    }));
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const screen = await renderRequestedHistory(
      <VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />,
    );
    await flushAsyncState();

    expect(screen.getTextContent()).toContain('A question already in history');
    expect(screen.getTextContent()).not.toContain('The live answer');
    expect(listeners.size).toBeGreaterThan(0);

    // The canonical message owner commits a new voice turn. No interaction, no
    // remount, no poll: the open screen observes it.
    await act(async () => {
      messages.push(voiceMessage({
        id: 'live',
        role: 'assistant',
        text: 'The live answer',
        createdAt: 200,
        source: OPENAI_SOURCE,
      }));
      messagesRevision += 1;
      for (const listener of [...listeners]) listener();
    });

    expect(screen.getTextContent()).toContain('The live answer');

    // A remote authoritative correction updates the existing durable row while
    // the full transcript consumer remains mounted. History must render that
    // correction without polling, remounting, or creating another projection.
    await act(async () => {
      messages[1] = voiceMessage({
        id: 'live',
        role: 'assistant',
        text: 'The corrected live answer',
        createdAt: 200,
        source: OPENAI_SOURCE,
      });
      messagesRevision += 1;
      for (const listener of [...listeners]) listener();
    });

    expect(screen.getTextContent()).toContain('The corrected live answer');
    expect(screen.getTextContent()).not.toContain('The live answer');
  });

  it('keeps the latest reachable search query when an older-page load completes', async () => {
    const page = createDeferred<{
      loaded: number;
      hasMore: boolean;
      status: 'no_more';
    }>();
    const messages: Message[] = [
      voiceMessage({
        id: 'old-query',
        role: 'assistant',
        text: 'An older release note',
        createdAt: 100,
        source: OPENAI_SOURCE,
      }),
      voiceMessage({
        id: 'latest-query',
        role: 'assistant',
        text: 'The latest deployment status',
        createdAt: 200,
        source: XAI_SOURCE,
      }),
    ];
    const consumer = createVoiceHistoryConsumer(createDeps(messages, {
      loadOlderMessages: async () => await page.promise,
    }));
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const screen = await renderRequestedHistory(
      <VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />,
    );

    await act(async () => {
      screen.changeTextByTestId('voice-history-search', 'older');
    });
    await act(async () => {
      screen.pressByTestId('voice-history-load-older');
      await Promise.resolve();
    });
    await act(async () => {
      screen.changeTextByTestId('voice-history-search', 'latest');
    });
    expect(screen.getTextContent()).toContain('The latest deployment status');
    expect(screen.getTextContent()).not.toContain('An older release note');

    await act(async () => {
      page.resolve({ loaded: 0, hasMore: false, status: 'no_more' });
      await page.promise;
      await Promise.resolve();
    });

    expect(screen.getTextContent()).toContain('The latest deployment status');
    expect(screen.getTextContent()).not.toContain('An older release note');
  });

  it('keeps the latest reachable search query when an export completes', async () => {
    const page = createDeferred<{
      loaded: number;
      hasMore: boolean;
      status: 'no_more';
    }>();
    const messages: Message[] = [
      voiceMessage({
        id: 'old-query',
        role: 'assistant',
        text: 'An older release note',
        createdAt: 100,
        source: OPENAI_SOURCE,
      }),
      voiceMessage({
        id: 'latest-query',
        role: 'assistant',
        text: 'The latest deployment status',
        createdAt: 200,
        source: XAI_SOURCE,
      }),
    ];
    const saveExportArtifact = vi.fn(async () => undefined);
    const consumer = createVoiceHistoryConsumer(createDeps(messages, {
      loadOlderMessages: async () => await page.promise,
    }));
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const screen = await renderRequestedHistory(
      <VoiceHistoryScreen consumer={consumer} saveExportArtifact={saveExportArtifact} />,
    );

    await act(async () => {
      screen.changeTextByTestId('voice-history-search', 'older');
    });
    await act(async () => {
      screen.pressByTestId('voice-history-export');
      await Promise.resolve();
    });
    await act(async () => {
      screen.changeTextByTestId('voice-history-search', 'latest');
    });
    expect(screen.getTextContent()).toContain('The latest deployment status');
    expect(screen.getTextContent()).not.toContain('An older release note');

    await act(async () => {
      page.resolve({ loaded: 0, hasMore: false, status: 'no_more' });
      await page.promise;
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(saveExportArtifact).toHaveBeenCalledTimes(1);
    expect(screen.getTextContent()).toContain('The latest deployment status');
    expect(screen.getTextContent()).not.toContain('An older release note');
  });

  it('keeps paging, export, and clear under one mutually exclusive screen operation', async () => {
    const page = createDeferred<{
      loaded: number;
      hasMore: boolean;
      status: 'no_more';
    }>();
    const saveExportArtifact = vi.fn(async () => undefined);
    const loadOlderMessages = vi.fn(async () => await page.promise);
    const deleteSession = vi.fn(async () => ({ success: true }));
    const consumer = createVoiceHistoryConsumer(createDeps(
      [voiceMessage({
        id: 'one',
        role: 'assistant',
        text: 'Keep every operation attributable',
        createdAt: 100,
        source: OPENAI_SOURCE,
      })],
      { loadOlderMessages, deleteSession },
    ));
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const screen = await renderRequestedHistory(
      <VoiceHistoryScreen consumer={consumer} saveExportArtifact={saveExportArtifact} />,
    );
    await screen.pressByTestIdAsync('voice-history-transcript');

    await act(async () => {
      screen.pressByTestId('voice-history-load-older');
      await Promise.resolve();
    });

    expect(screen.findByTestId('voice-history-load-older')?.props.disabled).toBe(true);
    expect(screen.findByTestId('voice-history-export')?.props.disabled).toBe(true);
    expect(screen.findByTestId('voice-history-clear')?.props.disabled).toBe(true);

    // The callbacks share the same immediate ref-backed owner as their visual
    // disabled state, so even a stale host press cannot supersede paging.
    await act(async () => {
      screen.pressByTestId('voice-history-export');
      screen.pressByTestId('voice-history-clear');
      await Promise.resolve();
    });
    expect(saveExportArtifact).not.toHaveBeenCalled();
    expect(screen.findHostByTestId('web-modal-confirm')).toBeNull();
    expect(deleteSession).not.toHaveBeenCalled();

    await act(async () => {
      page.resolve({ loaded: 0, hasMore: false, status: 'no_more' });
      await page.promise;
      await Promise.resolve();
    });

    expect(screen.findByTestId('voice-history-export')?.props.disabled).toBe(false);
    expect(screen.findByTestId('voice-history-clear')?.props.disabled).toBe(false);

    await act(async () => {
      screen.pressByTestId('voice-history-clear');
      await Promise.resolve();
    });

    expect(screen.findByTestId('voice-history-export')?.props.disabled).toBe(true);
    expect(screen.findByTestId('voice-history-clear')?.props.disabled).toBe(true);
    expect(screen.findHostByTestId('web-modal-confirm')).not.toBeNull();
    await act(async () => {
      screen.pressByTestId('voice-history-export');
      await Promise.resolve();
    });
    expect(saveExportArtifact).not.toHaveBeenCalled();

    await screen.pressByTestIdAsync('web-modal-cancel');
    await flushAsyncState();
    expect(screen.findByTestId('voice-history-export')?.props.disabled).toBe(false);
    expect(screen.findByTestId('voice-history-clear')?.props.disabled).toBe(false);
    expect(deleteSession).not.toHaveBeenCalled();
  });

  it.each([
    ['unreadable-session', 'clear'], ['unreadable-session', 'export'],
    ['older-page', 'clear'], ['older-page', 'export'],
  ] as const)('keeps readable history after a %s failure and retries %s', async (failure, operation) => {
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const { createVoiceHistoryListRowFixture } = await import('./voiceConversationHistory.testkit');
    const { createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { createSessionReadBatchFetchBoundary } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
    const { buildVoiceTranscriptHistorySessionMetadata } = await import('@/voice/persistence/voiceTranscriptHistorySession');
    const { storage } = await import('@/sync/domains/state/storage');
    const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const { sync } = await import('@/sync/sync');
    await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
    await sync.refreshSessions();
    const ids = ['readable-history', 'second-history', 'deleted-history', 'ordinary-session', 'new-history'];
    const { machineId: _machineId, ...metadata } = createSessionFixture().metadata!;
    const sessions = ids.map(id => createSessionFixture({ id, serverId: account.scope.serverId, active: false,
      seq: id === 'second-history' ? 2 : 1,
      metadata: { ...metadata,
        ...(id === 'ordinary-session' ? {} : buildVoiceTranscriptHistorySessionMetadata()) } }));
    const rows = await Promise.all(sessions.map(session => createVoiceHistoryListRowFixture(session, {
      credentials: account.credentials,
    })));
    let recovered = false;
    const failedReads: string[] = [];
    const deleted: string[] = [];
    const request = account.request.getMockImplementation()!;
    account.request.mockImplementation(createSessionReadBatchFetchBoundary(async (input, init) => {
      const { pathname, searchParams } = new URL(input instanceof Request ? input.url : String(input));
      if (pathname === '/v2/sessions') return Response.json({
        sessions: rows.filter((_, index) => {
          const id = ids[index]!;
          return !deleted.includes(id) && (id !== 'new-history' || (operation === 'clear' && recovered));
        }), hasNext: false, nextCursor: null,
      });
      if (pathname === '/v2/sessions/archived') return Response.json({ sessions: [], hasNext: false, nextCursor: null });
      const session = sessions.find(({ id }) => pathname === `/v2/sessions/${id}`
        || pathname.endsWith(`/sessions/${id}/messages`) || pathname === `/v1/sessions/${id}`);
      if (!session) return request(input, init);
      if (init?.method === 'DELETE') {
        deleted.push(session.id);
        return Response.json({ success: true });
      }
      if (pathname.endsWith('/messages')) {
        const older = searchParams.has('beforeSeq');
        if (older && session.id === 'second-history' && failure === 'older-page' && !recovered) {
          failedReads.push('older-page');
          return Response.json({ error: 'unavailable' }, { status: 503 });
        }
        const hasMore = session.id === 'second-history' && !older;
        const seq = hasMore ? 2 : 1;
        return Response.json({
          messages: [{ id: `${session.id}-${seq}`, seq, localId: null, sidechainId: null,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `${session.id} turn ${seq}` } } },
            createdAt: seq, updatedAt: seq, messageRole: 'user' }],
          hasMore, nextBeforeSeq: hasMore ? seq : null, nextAfterSeq: null,
        });
      }
      if (session.id === 'deleted-history') return Response.json({ error: 'Session not found' }, { status: 404 });
      if (session.id === 'second-history' && failure === 'unreadable-session' && !recovered) {
        failedReads.push('unreadable-session');
        return Response.json({ error: 'unavailable' }, { status: 503 });
      }
      const detail = createPlainSessionByIdResponseFixture(session);
      return Response.json({ ...detail, session: { ...detail.session,
        displayProjectionV1: rows[ids.indexOf(session.id)]!.displayProjectionV1 } });
    }));

    const saveExportArtifact = vi.fn<NonNullable<React.ComponentProps<typeof VoiceHistoryScreen>['saveExportArtifact']>>();
    const screen = await renderScreen(<VoiceHistoryScreen saveExportArtifact={saveExportArtifact} />);
    if (operation === 'clear') await answerClearDialog(screen);
    else await screen.pressByTestIdAsync('voice-history-export');
    await vi.waitFor(() => expect(screen.findByTestId('voice-history-error')
      ?? screen.findByTestId('voice-history-action-message')).not.toBeNull());
    expect(failedReads).toContain(failure);
    expect.soft(deleted).toEqual([]);
    expect.soft(saveExportArtifact).not.toHaveBeenCalled();
    expect.soft(screen.findByTestId('voice-history-error'), screen.getTextContent()).not.toBeNull();
    expect.soft(screen.findByTestId('voice-history-transcript'), screen.getTextContent()).not.toBeNull();
    expect.soft(screen.getTextContent()).toContain(t(operation === 'clear'
      ? 'settingsVoice.history.clearIncomplete' : 'settingsVoice.history.exportIncomplete'));
    expect.soft(screen.getTextContent()).not.toContain(t('settingsVoice.history.errorBody'));
    expect(screen.findByTestId('voice-history-error-action')).not.toBeNull();
    recovered = true;
    await screen.pressByTestIdAsync('voice-history-error-action');
    if (operation === 'clear') {
      expect(screen.findHostByTestId('web-modal-confirm')).not.toBeNull();
      expect(deleted).toEqual([]);
      await screen.pressByTestIdAsync('web-modal-cancel');
      expect(deleted).toEqual([]);
      await screen.pressByTestIdAsync('voice-history-error-action');
      expect(screen.findHostByTestId('web-modal-confirm')).not.toBeNull();
      await screen.pressByTestIdAsync('web-modal-confirm');
      await vi.waitFor(() => expect([...deleted].sort(), screen.getTextContent()).toEqual(['new-history', 'readable-history', 'second-history']));
      await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('settingsVoice.history.clearSucceeded')));
      await vi.waitFor(() => expect(screen.findHostByTestId('web-modal-confirm')).toBeNull());
    } else {
      await vi.waitFor(() => expect(saveExportArtifact, screen.getTextContent()).toHaveBeenCalledTimes(1));
      const artifact = saveExportArtifact.mock.calls[0]![0];
      expect(JSON.parse([...artifact.chunks()].join('')).entries.map((row: { text: string }) => row.text).sort())
        .toEqual(['readable-history turn 1', 'second-history turn 1', 'second-history turn 2']);
    }
  });

  it('exports the bounded canonical artifact and clears the whole carrier only after destructive confirmation', async () => {
    const messages: Message[] = [
      voiceMessage({
        id: 'one',
        role: 'assistant',
        text: 'Export me',
        createdAt: 100,
        source: OPENAI_SOURCE,
      }),
    ];
    const deleteSession = vi.fn(async () => ({ success: true }));
    const retireLocalSession = vi.fn();
    const saveExportArtifact = vi.fn(async () => undefined);
    const consumer = createVoiceHistoryConsumer(createDeps(messages, {
      deleteSession,
      retireLocalSession,
    }));
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const screen = await renderRequestedHistory(
      <VoiceHistoryScreen consumer={consumer} saveExportArtifact={saveExportArtifact} />,
    );

    await screen.pressByTestIdAsync('voice-history-export');
    expect(saveExportArtifact).toHaveBeenCalledWith(expect.objectContaining({
      mimeType: 'application/json',
      range: 'all',
      rowCount: 1,
    }));

    await answerClearDialog(screen, false);
    expect(deleteSession).not.toHaveBeenCalled();
    expect(screen.findByTestId('voice-history-export')).not.toBeNull();

    await answerClearDialog(screen);
    expect(deleteSession).toHaveBeenCalledWith('voice-history-session');
    expect(retireLocalSession).toHaveBeenCalledWith(
      'voice-history-session',
      { key: 'server-a/account-a' },
    );
    // A cleared carrier leaves no transcripts section, only the confirmation.
    expect(screen.findByTestId('voice-history-search')).not.toBeNull();
    expect(readActionMessageIn(screen, 'voice-history-clear')).toBe('Voice history was cleared.');
    expect(screen.findByTestId('voice-history-operation-status')?.props.children?.props.children)
      .toBe('Voice history was cleared.');
    expect(readMountedSessionRealtimeTranscriptConsumerSessionIds()).toEqual([]);
    expect(readMountedSessionTranscriptConsumerSessionIdsForRetention()).toEqual([]);
    expect(screen.findByTestId('voice-history-export')).not.toBeNull();
    expect(screen.findByTestId('voice-history-clear')).not.toBeNull();
  });

  it('keeps the current History view when a stale clear safely does nothing', async () => {
    const messages: Message[] = [
      voiceMessage({
        id: 'one',
        role: 'assistant',
        text: 'Keep this filtered result',
        createdAt: 100,
        source: OPENAI_SOURCE,
      }),
    ];
    const actualConsumer = createVoiceHistoryConsumer(createDeps(messages));
    const consumer = {
      ...actualConsumer,
      clear: vi.fn(async () => ({ cleared: false as const })),
    };
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const screen = await renderRequestedHistory(
      <VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />,
    );
    await flushAsyncState();

    await act(async () => {
      screen.changeTextByTestId('voice-history-search', 'filtered');
    });
    await answerClearDialog(screen);

    expect(consumer.clear).toHaveBeenCalledTimes(1);
    expect(screen.findByTestId('voice-history-search')?.props.value).toBe('filtered');
    expect(screen.findByTestId('voice-history-row-one')).not.toBeNull();
    expect(screen.findByTestId('voice-history-action-message')).toBeNull();
    expect(screen.findByTestId('voice-history-operation-status')?.props.children?.props.children)
      .toBe('');
  });

  it('clears an active carrier through the same delete-wins flow', async () => {
    const messages: Message[] = [
      voiceMessage({
        id: 'one',
        role: 'assistant',
        text: 'Keep me during the active call',
        createdAt: 100,
        source: OPENAI_SOURCE,
      }),
    ];
    const deleteSession = vi.fn(async () => ({ success: true }));
    const consumer = createVoiceHistoryConsumer(createDeps(messages, {
      deleteSession,
    }));
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const screen = await renderRequestedHistory(
      <VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />,
    );

    await answerClearDialog(screen);

    expect(readActionMessageIn(screen, 'voice-history-clear')).toBe('Voice history was cleared.');
    expect(screen.findByTestId('voice-history-operation-status')?.props.children?.props.children)
      .toBe('Voice history was cleared.');
    expect(screen.getTextContent()).not.toContain('Voice history could not be cleared.');
    expect(deleteSession).toHaveBeenCalledTimes(1);
  });

  it('announces loading, failure and recovery states through one persistent status region', async () => {
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const discovery = createDeferred<string | null>();
    const consumer = createVoiceHistoryConsumer(createDeps(
      [voiceMessage({
        id: 'one',
        role: 'assistant',
        text: 'Announce me',
        createdAt: 100,
        source: OPENAI_SOURCE,
      })],
      {
        discoverHistorySession: () => discovery.promise,
        loadOlderMessages: vi.fn(async () => ({
          loaded: 0,
          hasMore: true,
          status: 'retryable_error' as const,
        })),
      },
    ));
    const screen = await renderRequestedHistory(
      <VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />,
    );
    const readStatus = () => screen
      .findByTestId('voice-history-operation-status')
      ?.props.children?.props.children;

    expect(screen.findByTestId('voice-history-search')).not.toBeNull();
    expect(readStatus()).toBe('Loading voice history…');

    discovery.resolve('voice-history-session');
    await flushAsyncState();

    // The live region outlives the transition into a silent state. A region that
    // mounts with its message already inside it is not announced at all, so it
    // has to be here, empty, BEFORE the next message exists.
    expect(screen.findByTestId('voice-history-operation-status')).not.toBeNull();
    expect(readStatus()).toBe('');

    // ...and the already-mounted region is what carries the next message, so it
    // is a real announcer and not a permanently empty placeholder.
    await screen.pressByTestIdAsync('voice-history-transcript');
    await screen.pressByTestIdAsync('voice-history-load-older');

    expect(readStatus()).toBe('Older voice history could not be loaded.');
    await screen.unmount();

    const errorScreen = await renderRequestedHistory(
      <VoiceHistoryScreen
        consumer={createVoiceHistoryConsumer(createDeps([], {
          captureScope: async () => {
            throw new Error('network unavailable');
          },
        }))}
        saveExportArtifact={vi.fn()}
      />,
    );
    await flushAsyncState();

    expect(errorScreen.findByTestId('voice-history-error')).not.toBeNull();
    expect(errorScreen.findByTestId('voice-history-operation-status')?.props.children?.props.children)
      .toBe(
        'Voice history is unavailable. Happier could not load the encrypted'
        + ' history for this account. Check your connection and try again.',
      );
    await errorScreen.unmount();

    const supersededScreen = await renderRequestedHistory(
      <VoiceHistoryScreen
        consumer={createVoiceHistoryConsumer(createDeps([], {
          captureScope: async () => {
            throw new VoiceHistoryOperationSupersededError();
          },
        }))}
        saveExportArtifact={vi.fn()}
      />,
    );
    await flushAsyncState();

    expect(supersededScreen.findByTestId('voice-history-superseded')).not.toBeNull();
    expect(supersededScreen.findByTestId('voice-history-operation-status')?.props.children?.props.children)
      .toBe(
        'The active account changed. This voice history request was stopped'
        + ' before it could use a different account. Reload to continue safely.',
      );
  });

  it('reports a failed older-page load instead of presenting it as a successful no-op', async () => {
    const messages: Message[] = [
      voiceMessage({
        id: 'newest',
        role: 'assistant',
        text: 'Newest answer',
        createdAt: 300,
        source: OPENAI_SOURCE,
      }),
    ];
    let attempt = 0;
    const consumer = createVoiceHistoryConsumer(createDeps(messages, {
      loadOlderMessages: vi.fn(async () => {
        attempt += 1;
        if (attempt === 1) {
          return { loaded: 0, hasMore: true, status: 'retryable_error' as const };
        }
        messages.push(voiceMessage({
          id: 'older',
          role: 'user',
          text: 'Older question',
          createdAt: 100,
          source: OPENAI_SOURCE,
        }));
        return { loaded: 1, hasMore: false, status: 'no_more' as const };
      }),
    }));
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const screen = await renderRequestedHistory(
      <VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />,
    );
    await screen.pressByTestIdAsync('voice-history-transcript');

    await screen.pressByTestIdAsync('voice-history-load-older');

    expect(readActionMessageIn(screen, 'voice-history-load-older')).toBe('Older voice history could not be loaded.');
    expect(screen.findByTestId('voice-history-operation-status')?.props.children?.props.children)
      .toBe('Older voice history could not be loaded.');
    expect(screen.findByTestId('voice-history-row-older')).toBeNull();

    // Rows and the older cursor survived the failure, so the retry works.
    await screen.pressByTestIdAsync('voice-history-load-older');

    expect(screen.findByTestId('voice-history-row-older')).not.toBeNull();
    expect(screen.findByTestId('voice-history-action-message')).toBeNull();
  });

  it('renders distinct empty, error, and superseded recovery states', async () => {
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const emptyConsumer = createVoiceHistoryConsumer(createDeps([], {
      discoverHistorySession: async () => null,
    }));
    const emptyScreen = await renderRequestedHistory(
      <VoiceHistoryScreen consumer={emptyConsumer} saveExportArtifact={vi.fn()} />,
    );
    await flushAsyncState();
    // No realtime transcript carrier: that section is absent rather than an empty card, and the
    // conversation list, whose first read has not settled, never claims to be empty.
    expect(emptyScreen.findByTestId('voice-history-search')).not.toBeNull();
    expect(emptyScreen.findByTestId('voice-history-empty')).toBeNull();
    expect(emptyScreen.findByTestId('voice-history-conversations-empty')).toBeNull();
    await emptyScreen.unmount();

    // An explicitly loaded empty binding leaves no aggregate transcript section.
    const emptyCarrierConsumer = createVoiceHistoryConsumer(createDeps([]));
    const emptyCarrierScreen = await renderRequestedHistory(
      <VoiceHistoryScreen consumer={emptyCarrierConsumer} saveExportArtifact={vi.fn()} />,
    );
    await vi.waitFor(() => expect(emptyCarrierConsumer.getReadState()).toBe('ready'));
    expect(emptyCarrierScreen.findByTestId('voice-history-search')).not.toBeNull();
    expect(emptyCarrierScreen.getTextContent()).not.toContain(t('settingsVoice.history.transcriptsTitle'));
    await emptyCarrierScreen.unmount();

    const errorConsumer = createVoiceHistoryConsumer(createDeps([], {
      captureScope: async () => {
        throw new Error('network unavailable');
      },
    }));
    const errorScreen = await renderRequestedHistory(
      <VoiceHistoryScreen consumer={errorConsumer} saveExportArtifact={vi.fn()} />,
    );
    await flushAsyncState();
    expect(errorScreen.findByTestId('voice-history-error')).not.toBeNull();
    await errorScreen.unmount();

    const supersededConsumer = createVoiceHistoryConsumer(createDeps([], {
      captureScope: async () => {
        throw new VoiceHistoryOperationSupersededError();
      },
    }));
    const supersededScreen = await renderRequestedHistory(
      <VoiceHistoryScreen consumer={supersededConsumer} saveExportArtifact={vi.fn()} />,
    );
    await flushAsyncState();
    expect(supersededScreen.findByTestId('voice-history-superseded')).not.toBeNull();
  });

  describe('retained-input recovery entry', () => {
    const CARRIER_ID = 'voice-carrier-session';
    const blockedCarrier = (serverId: string, counts: { pendingCount: number; pendingBlockedCount: number }) =>
      createSessionFixture({
        id: CARRIER_ID, serverId, active: true, activeAt: Date.now(),
        ...counts,
        pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
        metadata: { ...createSessionFixture().metadata!, name: 'Voice conversation (system)',
          systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true } },
      });
    const seedCarrier = async (counts = { pendingCount: 3, pendingBlockedCount: 3 }) => {
      const { storage } = await import('@/sync/domains/state/storage');
      const session = blockedCarrier(account.scope.serverId, counts);
      await act(async () => storage.setState(state => ({ sessions: { ...state.sessions, [session.id]: session } })));
      return session;
    };
    const dropCarrier = async () => {
      const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
      const { storage } = await import('@/sync/domains/state/storage');
      await act(async () => {
        voiceSessionBindingStore.getState().unbind(CARRIER_ID);
        storage.setState(state => {
          const { [CARRIER_ID]: _removed, ...sessions } = state.sessions;
          return { sessions };
        });
      });
    };
    afterEach(dropCarrier);

    const bindRetainedCarrier = async () => {
      const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
      const { VOICE_AGENT_GLOBAL_SESSION_ID } = await import('@/voice/agent/voiceAgentGlobalSessionId');
      await act(async () => voiceSessionBindingStore.getState().bind({
        adapterId: 'local_conversation', controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
        conversationSessionId: CARRIER_ID,
        conversationSessionAddress: { serverId: account.scope.serverId, sessionId: CARRIER_ID },
        targetSessionAddress: null, transcriptMode: 'synthetic', updatedAt: 1,
      }));
    };

    it('ignores transcript arrivals in recovery discovery but observes a pushed blocked-input change', async () => {
      const { storage } = await import('@/sync/domains/state/storage');
      const { useVoiceHistoryRecoveryAddress } = await import('./useVoiceHistoryRecoveryAddress');
      const { createSessionMessagesFixture } = await import('@/dev/testkit/fixtures/transcriptFixtures');
      const carrier = await seedCarrier({ pendingCount: 0, pendingBlockedCount: 0 });
      const counter = createRenderCommitCounter();
      const hook = await renderHook(() => { useRenderCommitCounter(counter); return useVoiceHistoryRecoveryAddress(); });
      await flushAsyncState();
      expect(hook.getCurrent()).toBeNull();
      counter.reset();
      for (let index = 0; index < 60; index += 1) await act(async () => storage.setState(state => ({
        sessionMessages: { ...state.sessionMessages, 'unrelated-session': createSessionMessagesFixture({ messagesVersion: index + 1 }) },
      })));
      expect(counter.read()).toEqual({ renders: 0, commits: 0 });
      await act(async () => storage.setState(state => ({ sessions: { ...state.sessions,
        [carrier.id]: { ...carrier, pendingCount: 1, pendingBlockedCount: 1 } } })));
      expect(hook.getCurrent()).toEqual({ serverId: account.scope.serverId, sessionId: carrier.id });
      await hook.unmount();
    });

    it('opens retired custody through the real workspace and deliberately recovers its exact Pending localId', async () => {
      const { storage } = await import('@/sync/domains/state/storage');
      const { createPendingMessageFixture } = await import('@/dev/testkit/fixtures/transcriptFixtures');
      const { createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
      const { createSessionReadBatchFetchBoundary } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
      const carrier = await seedCarrier({ pendingCount: 1, pendingBlockedCount: 1 });
      const retired = createSessionFixture({ ...carrier, metadata: { ...carrier.metadata!,
        systemSessionV1: { v: 1, key: 'voice_conversation_retired', hidden: true } } });
      await act(async () => storage.setState(state => ({ sessions: { ...state.sessions,
        [carrier.id]: retired,
      } })));
      const [{ createWorkspaceState, reduceWorkspaceState }, { createWorkspaceNavigationAdapter },
        { createWorkspaceActionAdapter }, { resolveCompactAppDestinations }, { registerMountedWorkspaceAction }] = await Promise.all([
        import('@/components/appShell/workspace/workspaceState'), import('@/components/appShell/workspace/workspaceNavigationAdapter'),
        import('@/components/appShell/workspace/workspaceActions'), import('@/components/appShell/destinations/compactAppDestinationCatalog'),
        import('@/components/appShell/workspace/workspaceActionRuntime'),
      ]);
      let workspace = createWorkspaceState({ id: 'history', target: { kind: 'voice', params: {} }, pinned: false, preview: false });
      const catalog = resolveCompactAppDestinations({ builtins: { externalSessions: false, inbox: true, workflows: true, friends: false }, pages: [] });
      const navigation = createWorkspaceNavigationAdapter({ getState: () => workspace, getCatalog: () => catalog,
        dispatch: action => { workspace = reduceWorkspaceState(workspace, action); }, transport: { commit() {} },
        createId: () => 'pending', onChange() {} });
      const execute = createWorkspaceActionAdapter({ getState: () => workspace, navigation, readCanvas: () => null, createId: () => 'pending' });
      const unregister = registerMountedWorkspaceAction(async request => execute(request.actionId, request.input));
      const request = account.request.getMockImplementation()!;
      const writes: string[] = [];
      const pending = createPendingMessageFixture({ id: 'held-input', localId: 'held-wire-local', source: 'server_pending',
        pendingDeliveryStatus: 'blocked', pendingDeliveryBlockedReason: 'delivery_outcome_uncertain',
        pendingRecovery: { canSendAsNew: true } });
      account.request.mockImplementation(createSessionReadBatchFetchBoundary(async (input, init) => {
        const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
        if (path === `/v2/sessions/${CARRIER_ID}`) return Response.json(createPlainSessionByIdResponseFixture(retired));
        if (init?.method === 'POST' && path.endsWith('/delivery/send-as-new')) {
          writes.push(path);
          return Response.json({ ok: true, newLocalId: 'replacement-local' });
        }
        if (path === `/v2/sessions/${CARRIER_ID}/pending`) return Response.json({ pending: [] });
        return request(input, init);
      }));
      try {
        const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
        const screen = await renderRequestedHistory(<VoiceHistoryScreen consumer={createVoiceHistoryConsumer(createDeps([]))} saveExportArtifact={vi.fn()} />);
        await waitForTestEvent(screen.subscribe, () => expect(screen.findByTestId('voice-history-recovery')).not.toBeNull());
        await screen.pressByTestIdAsync('voice-history-recovery');
        const target = workspace.tabs[workspace.groups[workspace.focusedGroupId]!.activeTabId]!.target;
        expect(target).toMatchObject({ kind: 'session', params: { id: CARRIER_ID, serverId: account.scope.serverId } });
        if (target.kind !== 'session') throw new Error('Expected an exact Session destination');
        await screen.unmount();
        const { PendingMessagesTranscriptBlock } = await import('@/components/sessions/pending/PendingMessagesTranscriptBlock');
        const destination = await renderScreen(<PendingMessagesTranscriptBlock sessionId={target.params.id}
          serverId={target.params.serverId} pendingMessages={[pending]} discardedMessages={[]} />);
        expect(writes).toEqual([]);
        await act(async () => { destination.pressByTestId('pendingMessages.sendAsNew:held-input'); });
        await waitForTestEvent(destination.subscribe, () => expect(destination.findByTestId('actions.confirmation-review.decision-approve')).not.toBeNull());
        expect(writes).toEqual([]);
        await destination.pressByTestIdAsync('actions.confirmation-review.decision-reject');
        expect(writes).toEqual([]);
        expect(destination.findByTestId('pendingMessages.sendAsNew:held-input')).not.toBeNull();
        await act(async () => { destination.pressByTestId('pendingMessages.sendAsNew:held-input'); });
        await waitForTestEvent(destination.subscribe, () => expect(destination.findByTestId('actions.confirmation-review.decision-approve')).not.toBeNull());
        await destination.pressByTestIdAsync('actions.confirmation-review.decision-approve');
        const { WebAlertModal } = await import('@/modal/components/WebAlertModal');
        await waitForTestEvent(destination.subscribe, () => {
          const alert = destination.findAllByType(WebAlertModal).find(node => node.props.config.type === 'alert');
          if (alert) throw new Error(`Pending recovery failed: ${alert.props.config.message}`);
          expect(writes).toEqual([`/v2/sessions/${CARRIER_ID}/pending/held-wire-local/delivery/send-as-new`]);
        });
      } finally { unregister(); account.request.mockImplementation(request); }
    });

    it.each([
      { marker: 'voice_conversation', scope: 'voice_home', phase: 'bound' },
      { marker: 'voice_carrier', scope: 'session_root', phase: 'ended' },
      { marker: 'voice_conversation_retired', scope: 'voice_home', phase: 'ended' },
      { marker: 'voice_conversation_retired', scope: 'session_root', phase: 'cold' },
      { marker: 'voice_carrier', scope: 'voice_home', phase: 'cold' },
      { marker: 'voice_conversation', scope: 'session_root', phase: 'cold' },
    ] as const)('recovers exact $marker custody in $scope after $phase with a newer reuse candidate', async ({ marker, scope, phase }) => {
      const { storage } = await import('@/sync/domains/state/storage');
      const { writeVoiceConversationBindingMetadata } = await import('@/voice/binding/voiceConversationBindingMetadata');
      const { writeVoiceConversationScopeMetadata } = await import('@/voice/persistence/voiceConversationScopeMetadata');
      const { setVoiceSessionSnapshot, resetVoiceSessionStoreForTests } = await import('@/voice/session/voiceSessionStore');
      const { registerMountedWorkspaceAction } = await import('@/components/appShell/workspace/workspaceActionRuntime');
      const { VOICE_AGENT_GLOBAL_SESSION_ID } = await import('@/voice/agent/voiceAgentGlobalSessionId');
      resetVoiceSessionStoreForTests();
      const conversation = { serverId: account.scope.serverId, sessionId: CARRIER_ID };
      const target = scope === 'session_root' ? { serverId: account.scope.serverId, sessionId: 'coding-root' } : null;
      const conversationScope = target ? { kind: 'session_root' as const, sessionRootId: target.sessionId } : { kind: 'voice_home' as const };
      const binding = { adapterId: 'local_conversation', controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
        conversationSessionId: CARRIER_ID, conversationSessionAddress: conversation,
        targetSessionAddress: target, transcriptMode: 'synthetic' as const, updatedAt: 1 };
      const carrier = blockedCarrier(account.scope.serverId, { pendingCount: 1, pendingBlockedCount: 1 });
      const held = { ...carrier, updatedAt: 1, metadata: writeVoiceConversationBindingMetadata(
        writeVoiceConversationScopeMetadata({ ...carrier.metadata!,
          systemSessionV1: { v: 1 as const, key: marker, hidden: true } }, conversationScope), binding) };
      const newer = createSessionFixture({ ...carrier, id: 'newer-voice-carrier', updatedAt: 99,
        pendingCount: phase === 'cold' ? 0 : 1, pendingBlockedCount: phase === 'cold' ? 0 : 1, metadata: { ...carrier.metadata!,
          systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true } } });
      const publish = () => storage.setState(state => ({ sessions: { ...state.sessions,
        [newer.id]: newer, [held.id]: held } }));
      if (phase !== 'cold') {
        await act(async () => { publish(); setVoiceSessionSnapshot({ adapterId: binding.adapterId,
          sessionId: binding.controlSessionId, status: 'connected', mode: 'listening', canStop: true }, binding,
        { accountScope: account.scope, targetSessionAddress: target, conversationScope }); });
      }
      const open = vi.fn(async () => ({ ok: true as const }));
      const unregister = registerMountedWorkspaceAction(open as never);
      try {
        const consumer = createVoiceHistoryConsumer(createDeps([]));
        const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
        const screen = await renderRequestedHistory(<VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />);
        if (phase === 'cold') await act(async () => { publish(); });
        if (phase === 'ended') await act(async () => {
          setVoiceSessionSnapshot({ adapterId: null, sessionId: null, status: 'disconnected', mode: 'idle', canStop: false });
        });
        await waitForTestEvent(screen.subscribe, () => expect(screen.findByTestId('voice-history-recovery')).not.toBeNull());
        await screen.pressByTestIdAsync('voice-history-recovery');
        expect(open).toHaveBeenCalledWith(expect.objectContaining({ actionId: 'workspace.tabs.open',
          input: { href: `/session/${CARRIER_ID}?serverId=${account.scope.serverId}` } }));
        // Push clears only the held carrier's flag. History never consumes or replays its input.
        await act(async () => storage.setState(state => ({ sessions: { ...state.sessions,
          [held.id]: { ...held, pendingCount: 0, pendingBlockedCount: 0 } } })));
        if (phase !== 'cold') {
          // The single incumbent row also reaches other retained custody after
          // the exact bound/ended conversation has been deliberately recovered.
          await screen.pressByTestIdAsync('voice-history-recovery');
          expect(open).toHaveBeenLastCalledWith(expect.objectContaining({ actionId: 'workspace.tabs.open',
            input: { href: `/session/${newer.id}?serverId=${account.scope.serverId}` } }));
          await act(async () => storage.setState(state => ({ sessions: { ...state.sessions,
            [newer.id]: { ...newer, pendingCount: 0, pendingBlockedCount: 0 } } })));
        }
        expect(screen.findByTestId('voice-history-recovery')).toBeNull();
      } finally {
        unregister();
        resetVoiceSessionStoreForTests();
        storage.setState(state => { const { [newer.id]: _newer, ...sessions } = state.sessions; return { sessions }; });
      }
    });

    it('flags retained input above the transcript tools and opens the carrier through the mounted workspace', async () => {
      await seedCarrier();
      await bindRetainedCarrier();
      const { registerMountedWorkspaceAction } = await import('@/components/appShell/workspace/workspaceActionRuntime');
      const open = vi.fn(async () => ({ ok: true as const }));
      const unregister = registerMountedWorkspaceAction(open as never);
      try {
        const consumer = createVoiceHistoryConsumer(createDeps([voiceMessage({
          id: 'm1', role: 'user', text: 'Check the deploy', createdAt: 1, source: OPENAI_SOURCE })]));
        const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
        const screen = await renderRequestedHistory(<VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />);
        await waitForTestEvent(screen.subscribe, () => expect(screen.findByTestId('voice-history-recovery')).not.toBeNull());
        // A search that matches nothing hides every transcript row, never the recovery entry.
        await act(async () => { screen.findByTestId('voice-history-search')!.props.onChangeText('zzz-no-match'); });
        await flushAsyncState();
        expect(screen.findByTestId('voice-history-no-results')).not.toBeNull();
        await screen.pressByTestIdAsync('voice-history-recovery');
        await flushAsyncState();
        expect(open).toHaveBeenCalledWith(expect.objectContaining({
          actionId: 'workspace.tabs.open',
          input: { href: `/session/${CARRIER_ID}?serverId=${account.scope.serverId}` },
        }));
      } finally { unregister(); }
    });

    it('stays visible on an empty History, and leaves when the block is cleared', async () => {
      const session = await seedCarrier();
      await bindRetainedCarrier();
      const consumer = createVoiceHistoryConsumer(createDeps([], { discoverHistorySession: async () => null }));
      const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
      const screen = await renderRequestedHistory(<VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />);
      await waitForTestEvent(screen.subscribe, () => expect(screen.findByTestId('voice-history-recovery')).not.toBeNull());
      expect(screen.findByTestId('voice-history-search')).not.toBeNull();
      const { storage } = await import('@/sync/domains/state/storage');
      await act(async () => storage.setState(state => ({ sessions: { ...state.sessions,
        [session.id]: { ...session, pendingCount: 0, pendingBlockedCount: 0 } } })));
      expect(screen.findByTestId('voice-history-recovery')).toBeNull();
    });

    it('is absent when the carrier holds no blocked input', async () => {
      await seedCarrier({ pendingCount: 0, pendingBlockedCount: 0 });
      const consumer = createVoiceHistoryConsumer(createDeps([]));
      const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
      const screen = await renderRequestedHistory(<VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />);
      await waitForTestEvent(screen.subscribe, () => expect(screen.findByTestId('voice-history-export')).not.toBeNull());
      expect(screen.findByTestId('voice-history-recovery')).toBeNull();
    });
  });

  it('uses ordinary error recovery for a server refusal without exposing its details', async () => {
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const upgradeConsumer = createVoiceHistoryConsumer(createDeps([], {
      discoverHistorySession: async () => {
        throw Object.assign(new Error('private server response'), { code: 'client-upgrade-required' });
      },
    }));

    const screen = await renderRequestedHistory(
      <VoiceHistoryScreen consumer={upgradeConsumer} saveExportArtifact={vi.fn()} />,
    );
    await flushAsyncState();

    expect(screen.findByTestId('voice-history-error')).not.toBeNull();
    expect(screen.findByTestId('voice-history-error-action')).not.toBeNull();
  });

  it('withdraws a pending Clear History confirmation when another Home opens', async () => {
    const { createAccountTokenForTests } = await import('@/dev/testkit/fixtures/accountToken');
    const { installDisconnectedServerSocketBoundary, configureConnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const { buildSystemSessionMetadataV1 } = await import('@happier-dev/protocol/sessions/control/contract');
    const { createVoiceHistoryListRowFixture } = await import('./voiceConversationHistory.testkit');
    const { createVoiceSettingsAccountTestHarness } = await import('@/voice/settings/panels/voiceSettingsAccountTestHarness');
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    const { WebAlertModal } = await import('@/modal/components/WebAlertModal');
    await account.dispose();
    installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
    const deletes: string[] = [];
    async function openHome(accountId: string, caption: string, id: string) {
      const token = createAccountTokenForTests(accountId);
      const session = createSessionFixture({ id, metadata: {
        ...createSessionFixture().metadata!,
        ...buildSystemSessionMetadataV1({ key: 'voice_conversation', hidden: true }),
        name: caption,
      } });
      const row = await createVoiceHistoryListRowFixture(session, { credentials: { token }, mode: 'plain' });
      const home = await createVoiceSettingsAccountTestHarness(settingsParse({}), {
        accountId, token, features: createRootLayoutFeaturesResponse({
          features: { sessions: { enabled: true, filteredListing: { enabled: true } } },
        }),
        async handleRequest(path, init) {
          if (path === '/v2/sessions/query') {
            const query = JSON.parse(String(init?.body)) as { storage: string };
            return Response.json({ sessions: query.storage === 'archived' ? [] : [row], hasNext: false,
              nextCursor: null, attentionNextCursor: null, attentionHasNext: false });
          }
          if (path === '/v2/sessions') return Response.json({ sessions: [row], hasNext: false, nextCursor: null });
          if (init?.method === 'DELETE') {
            deletes.push(path);
            return Response.json({ success: true });
          }
          return null;
        },
      });
      await getServerFeaturesSnapshot({ serverId: home.scope.serverId, force: true });
      return home;
    }

    account = await openHome('history-account-a', 'First Home conversation', 'history-home-a');
    const saveExportArtifact = vi.fn();
    const screen = await renderScreen(<VoiceHistoryScreen saveExportArtifact={saveExportArtifact} />);
    let secondHome: typeof account | undefined;
    try {
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('First Home conversation'));
      const exportFromFirstHome = screen.findByTestId('voice-history-export')!.props.onPress;
      await screen.pressByTestIdAsync('voice-history-clear');
      expect(screen.findHostByTestId('web-modal-confirm')).not.toBeNull();
      await act(async () => {
        secondHome = await openHome('history-account-b', 'Second Home conversation', 'history-home-b');
      });
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('Second Home conversation'));
      expect(screen.getTextContent()).not.toContain('First Home conversation');
      expect(screen.findAllByType(WebAlertModal).some(dialog => dialog.props.visible)).toBe(false);
      await act(async () => { exportFromFirstHome(); });
      expect(saveExportArtifact).not.toHaveBeenCalled();
      expect(deletes).toEqual([]);
    } finally {
      await screen.unmount();
      await secondHome?.dispose();
      installDisconnectedServerSocketBoundary();
    }
  });

  it('drops the previous Account rows as soon as the server-account scope changes, before the new Account read resolves', async () => {
    const { storage } = await import('@/sync/domains/state/storage');
    const readScopeKey = () => {
      const scope = storage.getState().profileScope ?? null;
      return scope ? `${scope.serverId}/${scope.accountId}` : null;
    };
    const accountBDiscovery = createDeferred<string | null>();
    const accountBDiscoveryStarted = createDeferred<void>();
    let discoveries = 0;
    const consumer = createVoiceHistoryConsumer(createDeps(
      [voiceMessage({
        id: 'account-a',
        role: 'assistant',
        text: 'Account A private answer',
        createdAt: 100,
        source: OPENAI_SOURCE,
      })],
      {
        readScopeKey,
        captureScope: vi.fn(async () => {
          const key = readScopeKey();
          return key ? { key } : null;
        }),
        discoverHistorySession: vi.fn(async () => {
          discoveries += 1;
          // Account B's read is deliberately still in flight while the
          // assertions below run: nothing may keep Account A on screen
          // while the switch is only partially applied.
          if (discoveries === 2) accountBDiscoveryStarted.resolve();
          return discoveries === 1
            ? 'voice-history-session-a'
            : await accountBDiscovery.promise;
        }),
      },
    ));
    const { VoiceHistoryScreen } = await import('./VoiceHistoryScreen');
    let accountB: typeof account | undefined;

    try {
      const screen = await renderRequestedHistory(
        <VoiceHistoryScreen consumer={consumer} saveExportArtifact={vi.fn()} />,
      );
      await flushAsyncState();
      expect(screen.getTextContent()).toContain('Account A private answer');
      await screen.pressByTestIdAsync('voice-history-transcript');
      expect(screen.findByTestId('voice-history-row-account-a')).not.toBeNull();
      expect(readMountedSessionRealtimeTranscriptConsumerSessionIds())
        .toEqual(['voice-history-session-a']);

      // Replace the actual authenticated Account, not only its display scope.
      await act(async () => {
        const { createVoiceSettingsAccountTestHarness } = await import('@/voice/settings/panels/voiceSettingsAccountTestHarness');
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        accountB = await createVoiceSettingsAccountTestHarness(settingsParse({}), {
          accountId: 'account-b',
        });
      });

      expect(screen.findByTestId('voice-history-row-account-a')).toBeNull();
      expect(screen.getTextContent()).not.toContain('Account A private answer');
      expect(screen.findByTestId('voice-history-search')).not.toBeNull();
      expect(readMountedSessionRealtimeTranscriptConsumerSessionIds()).toEqual([]);
      expect(readMountedSessionTranscriptConsumerSessionIdsForRetention()).toEqual([]);
      // Arrival in the new Account does not start an unopened transcript read.
      expect(discoveries).toBe(1);
      await act(async () => { void consumer.search('', true); });
      await accountBDiscoveryStarted.promise;
      expect(discoveries).toBe(2);

      await act(async () => {
        accountBDiscovery.resolve(null);
        await accountBDiscovery.promise;
      });
      await flushAsyncState();
      // Account B has no realtime transcript carrier: the section stays absent, never Account A's rows.
      expect(screen.findByTestId('voice-history-search')).not.toBeNull();
      expect(screen.findByTestId('voice-history-row-account-a')).toBeNull();
      expect(screen.getTextContent()).not.toContain('Account A private answer');
    } finally {
      accountBDiscovery.resolve(null);
      await act(async () => {
        accountB?.dispose();
      });
    }
  });
});
