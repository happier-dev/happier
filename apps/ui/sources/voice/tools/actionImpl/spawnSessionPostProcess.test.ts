import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/sync/domains/state/storageTypes';

const refreshSessions = vi.fn(async () => {});
type Metadata = NonNullable<Session['metadata']>;
const patchSessionMetadataWithRetry = vi.fn(async (_id: string, _update: (value: Metadata) => Metadata) => {});
const followUp = vi.fn<(params: { sessionId: string; initialMessageText?: string | null }) => Promise<void>>(async () => {});
const sendMessage = vi.fn(async () => {});
const submitMessage = vi.fn(async () => {});


vi.mock('@/sync/sync', () => ({
  sync: {
    refreshSessions,
    patchSessionMetadataWithRetry,
    sendMessage,
    submitMessage,
  },
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/followUpSpawnedSession', () => ({
  followUpSpawnedSessionWithServerScope: followUp,
}));

describe('postprocessSpawnedSession', () => {
  beforeEach(() => {
    refreshSessions.mockClear();
    patchSessionMetadataWithRetry.mockClear();
    sendMessage.mockClear();
    submitMessage.mockClear();
    followUp.mockReset();
  });

  it('preserves the first-line title instead of assigning the voice tag fallback', async () => {
    const { postprocessSpawnedSession } = await import('./spawnSessionPostProcess');
    const { createFollowUpSpawnedSessionWithServerScope } = await vi.importActual<
      typeof import('@/sync/runtime/orchestration/serverScopedRpc/followUpSpawnedSession')
    >('@/sync/runtime/orchestration/serverScopedRpc/followUpSpawnedSession');
    const session = { id: 's1', metadata: { path: '/repo', host: 'voice' } } as Session;
    patchSessionMetadataWithRetry.mockImplementationOnce(async (_id, update) => { session.metadata = update(session.metadata!); });
    const send = vi.fn(async () => ({ ok: true as const }));
    followUp.mockImplementationOnce(createFollowUpSpawnedSessionWithServerScope({
      resolveContext: async () => ({ scope: 'active', accountScope: null, isCurrent: () => true, timeoutMs: 5_000 }),
      activeSync: {
        refreshSessions,
        patchSessionMetadata: async (_id, update) => { session.metadata = update(session.metadata!); },
      },
      getStoredSession: () => session,
      sendSessionMessageWithServerScope: send,
    }).followUpSpawnedSessionWithServerScope);

    await postprocessSpawnedSession({ sessionId: 's1', tag: 'voice', initialMessage: 'TITLE: My voice session\nDo work' });

    expect(session.metadata?.summary?.text).toBe('My voice session');
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ message: 'Do work' }));
  });

  it('submits a voice-created session first turn through the durable pending action path', async () => {
    const { postprocessSpawnedSession } = await import('./spawnSessionPostProcess');

    await postprocessSpawnedSession({
      sessionId: 's1',
      serverId: 'server-a',
      initialMessage: 'start this task',
      firstTurnLocalId: 'voice-first-turn-1',
    });

    expect(followUp).toHaveBeenCalledWith({
      sessionId: 's1',
      targetServerId: 'server-a',
      initialMessageText: 'start this task',
      messageLocalId: 'voice-first-turn-1',
    });
    expect(submitMessage).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
