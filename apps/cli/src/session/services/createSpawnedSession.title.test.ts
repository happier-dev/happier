import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFirstMessageTitle } from '@happier-dev/protocol';

import type { Credentials } from '@/persistence';

const spawnDaemonSession = vi.hoisted(() => vi.fn());

vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  spawnDaemonSession,
}));

import { createSpawnedSession, withFirstMessageTitle } from './createSpawnedSession';

describe('createSpawnedSession explicit title', () => {
  const credentials: Credentials = {
    token: 'token',
    encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3, 4]) },
  };

  beforeEach(() => {
    spawnDaemonSession.mockReset();
  });

  it('sends the title with the first message so the runner seeds it before the first turn', async () => {
    spawnDaemonSession.mockRejectedValue(new Error('stop after capturing the spawn request'));

    await expect(createSpawnedSession({
      credentials,
      directory: '/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      title: 'Amy request 58',
      initialMessage: 'Please answer the request.\nSecond line.',
      spawnNonce: 'title-first-turn',
    })).rejects.toThrow();

    const request = spawnDaemonSession.mock.calls[0]?.[0];
    expect(request.pendingFirstInput.text).toBe('TITLE: Amy request 58\nPlease answer the request.\nSecond line.');
    expect(readFirstMessageTitle(request.pendingFirstInput.text)).toEqual({
      title: 'Amy request 58',
      body: 'Please answer the request.\nSecond line.',
    });
  });

  it('leaves the message alone without a title, and never overrides the caller’s own directive', () => {
    expect(withFirstMessageTitle(undefined, 'hello')).toBe('hello');
    expect(withFirstMessageTitle('  ', 'hello')).toBe('hello');
    expect(withFirstMessageTitle('Mine', 'TITLE: Theirs\nhello')).toBe('TITLE: Theirs\nhello');
    expect(withFirstMessageTitle('Two\nlines', 'hello')).toBe('TITLE: Two lines\nhello');
  });
});
