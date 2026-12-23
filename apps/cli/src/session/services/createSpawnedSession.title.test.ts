import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Credentials } from '@/persistence';

const spawnDaemonSession = vi.hoisted(() => vi.fn());

vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  spawnDaemonSession,
}));

import { createSpawnedSession } from './createSpawnedSession';

describe('createSpawnedSession explicit title', () => {
  const credentials: Credentials = {
    token: 'token',
    encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3, 4]) },
  };

  beforeEach(() => {
    spawnDaemonSession.mockReset();
  });

  it.each([
    { title: '  A  title\nwith two lines  ', initialMessage: 'Please answer the request.\nSecond line.' },
    { title: 'Chosen title', initialMessage: 'TITLE: Prompt title\nPlease answer the request.' },
    { title: 'Title without a prompt', initialMessage: undefined },
  ])('passes the chosen title separately from startup input', async ({ title, initialMessage }) => {
    spawnDaemonSession.mockRejectedValue(new Error('stop after capturing the spawn request'));

    await expect(createSpawnedSession({
      credentials,
      directory: '/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      title,
      initialMessage,
      spawnNonce: 'title-first-turn',
    })).rejects.toThrow('stop after capturing the spawn request');

    const request = spawnDaemonSession.mock.calls[0]?.[0];
    expect(request.initialTitle).toBe(title.trim());
    expect(request.pendingFirstInput?.text).toBe(initialMessage);
  });
});
