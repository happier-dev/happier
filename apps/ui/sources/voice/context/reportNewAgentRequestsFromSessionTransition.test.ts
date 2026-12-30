import 'fake-indexeddb/auto';
import { DELIVERY_MUTE_HTTP_PATHS_V1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary, settleInitialHomeReadsForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { afterEach, expect, it, vi } from 'vitest';
import { readVoiceHostText } from '@/voice/session/types';
import { SessionViewerProjectionV1Schema } from '@happier-dev/protocol/sessions/personal/viewer';
import { createSessionMessagesFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storage';
import { settingsParse } from '@/sync/domains/settings/settings';
import { useVoiceTargetStore } from '@/voice/runtime/voiceTargetStore';
import { commitExternalVoiceProviderRegistration, removeExternalVoiceProviderRegistration } from '@/voice/registry/externalVoiceProviderRegistrations';
import { getVoiceSessionAttemptStartedAt, setVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';
import { voiceHooks } from './voiceHooks';
import { reportNewAgentRequestsFromSessionTransition } from './reportNewAgentRequestsFromSessionTransition';

vi.mock('socket.io-client', async (importOriginal) =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal),
);
installDisconnectedServerSocketBoundary();

let homes: Awaited<ReturnType<typeof serveAccountHomes>> | undefined;
const token = {};
afterEach(async () => {
  await homes?.dispose();
  removeExternalVoiceProviderRegistration(token);
  voiceHooks.onVoiceStopped();
  useVoiceTargetStore.getState().setVoiceLiveContextSessionAddresses([]);
  setVoiceSessionSnapshot({ adapterId: null, sessionId: null, status: 'disconnected', mode: 'idle', canStop: false });
});

it('discloses a request only for its qualified Home without the active duplicate context', async () => {
  homes = await serveAccountHomes({
    homes: [
      { key: 'remote', accountId: 'remote-account', serverUrl: 'https://voice-remote.example.test' },
      { key: 'active', accountId: 'active-account', serverUrl: 'https://voice-active.example.test' },
    ],
    route: ({ path }) => path === DELIVERY_MUTE_HTTP_PATHS_V1.account ? Response.json({ scopes: [] }) : undefined,
  });
  await settleInitialHomeReadsForTest();
  const active = { serverId: homes.homes.active!.id, sessionId: 'collision' };
  const remote = { serverId: homes.homes.remote!.id, sessionId: 'collision' };
  const received: string[] = [];
  const providerId = 'test.external/voice';
  const snapshot = { adapterId: providerId, sessionId: 'voice-runtime', status: 'connected' as const, mode: 'idle' as const, canStop: true };
  commitExternalVoiceProviderRegistration({
    token, pluginId: 'test.external', localId: 'voice', providerId, descriptor: null,
    adapter: {
      id: providerId, engineKind: 'realtime', start: async () => {}, stop: async () => {},
      toggle: async () => {}, interrupt: async () => {}, setMuted: async () => {}, sendContextUpdate: () => {},
      getSnapshot: () => snapshot,
      resolveContextChannel: () => ({ hostAuthoredContext: 'session_context',
        sendContextualUpdate: (text) => received.push(text), sendTextMessage: (text) => received.push(readVoiceHostText(text).text),
      }),
    },
  });
  setVoiceSessionSnapshot(snapshot);
  const activeSession = createSessionFixture({ id: active.sessionId, serverId: active.serverId,
    metadata: { ...createSessionFixture().metadata!, name: 'ACTIVE PRIVATE TITLE' } });
  const remoteSession = createSessionFixture({ id: remote.sessionId, serverId: remote.serverId,
    metadata: { ...createSessionFixture().metadata!, name: 'REMOTE TITLE' },
    agentState: { requests: { request: { tool: 'AskUserQuestion', kind: 'user_action', arguments: { questions: [{ question: 'REMOTE REQUEST SECRET', options: [{ label: 'Continue' }] }] }, createdAt: getVoiceSessionAttemptStartedAt()! + 1 } } },
  });
  storage.setState({ settings: settingsParse({ voice: { providerId,
    privacy: { sharePermissionRequests: true, shareToolArgs: true, shareToolNames: true, shareSessionSummary: true, shareRecentMessages: true },
    ui: { updates: { activeSession: 'snippets', otherSessions: 'none' } },
  } }), sessions: { collision: activeSession },
    sessionMessages: { collision: createSessionMessagesFixture({ messageIdsOldestFirst: ['active-message'], messagesById: { 'active-message': { kind: 'agent-text', id: 'active-message', localId: null, createdAt: 1, text: 'ACTIVE PRIVATE MESSAGE' } } }) },
    sessionListRowsByServerId: { [remote.serverId]: { collision: remoteSession } },
  });
  useVoiceTargetStore.getState().setPrimaryActionSessionAddress(active);
  useVoiceTargetStore.getState().setVoiceLiveContextSessionAddresses([active]);
  reportNewAgentRequestsFromSessionTransition({ ...remoteSession, agentState: null }, remoteSession);
  expect(received).toEqual([]);
  useVoiceTargetStore.getState().setVoiceLiveContextSessionAddresses([remote]);
  reportNewAgentRequestsFromSessionTransition({ ...remoteSession, agentState: null }, remoteSession);
  expect(received).toEqual([]);
  storage.setState((state) => ({ sessionListRowsByServerId: {
    ...state.sessionListRowsByServerId,
    [remote.serverId]: { collision: {
      ...remoteSession,
      viewer: SessionViewerProjectionV1Schema.parse({
        latestFailureSeq: null,
        readState: { state: 'not_started' },
        relevance: { relevant: true, reasons: ['followed_by_me'] },
        attention: { needsAttention: false, reasons: [], primary: null, presentation: 'full' },
        follow: { follows: true, notificationLevel: 'important', includeInVoice: true },
        notification: { level: 'important', source: 'preference' },
      }),
    } },
  } }));
  reportNewAgentRequestsFromSessionTransition(null, { ...remoteSession, agentState: { requests: {
    request: { ...remoteSession.agentState!.requests!.request!, createdAt: 1 },
  } } });
  expect(received).toEqual([]);
  reportNewAgentRequestsFromSessionTransition({ ...remoteSession, agentState: null }, remoteSession);
  await vi.waitFor(() => expect(received.join('\n')).toContain('REMOTE REQUEST SECRET'));
  expect(received.join('\n')).toContain('REMOTE TITLE');
  expect(received.join('\n')).not.toContain('ACTIVE PRIVATE TITLE');
  expect(received.join('\n')).not.toContain('ACTIVE PRIVATE MESSAGE');

  const permissionForTurn = (turnId: string, command: string) => ({
    ...remoteSession,
    agentState: { requests: { request: {
      tool: 'Bash', kind: 'permission' as const, turnId, arguments: { command }, createdAt: getVoiceSessionAttemptStartedAt()! + 1,
    } } },
  });
  const first = permissionForTurn('first-turn', 'FIRST PERMISSION');
  const next = permissionForTurn('second-turn', 'SECOND PERMISSION');
  reportNewAgentRequestsFromSessionTransition(remoteSession, first);
  await vi.waitFor(() => expect(received.join('\n')).toContain('FIRST PERMISSION'));
  reportNewAgentRequestsFromSessionTransition(first, next);
  await vi.waitFor(() => expect(received.join('\n')).toContain('SECOND PERMISSION'));
});
