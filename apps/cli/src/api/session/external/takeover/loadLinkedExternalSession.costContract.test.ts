import axios from 'axios';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

const decryptSpy = vi.fn();

vi.mock('@/session/transport/encryption/sessionEncryptionContext', async () => {
  const actual = await vi.importActual<typeof import('@/session/transport/encryption/sessionEncryptionContext')>(
    '@/session/transport/encryption/sessionEncryptionContext',
  );
  return {
    ...actual,
    tryDecryptSessionOwnerMetadataView: (...args: Parameters<typeof actual.tryDecryptSessionOwnerMetadataView>) => {
      decryptSpy(...args);
      return actual.tryDecryptSessionOwnerMetadataView(...args);
    },
  };
});

import {
  loadPersistedLinkedExternalSession,
  loadLinkedExternalSessionFromRaw,
} from './loadLinkedExternalSession';

describe('loadLinkedExternalSessionFromRaw persistedSession reuse cost contract (F17)', () => {
  it('reuses already-decrypted persistedSession metadata instead of decrypting rawSession a second time', async () => {
    decryptSpy.mockClear();
    const rawSession = createSessionRecordFixture({
      id: 'sess-1',
      metadata: JSON.stringify({
        path: '/repo',
        externalSessionV1: {
          v: 1,
          agentId: 'codex',
          machineId: 'machine-1',
          remoteSessionId: 'remote-1',
          linkedAtMs: 1_700_000_000_000,
          source: { kind: 'codexHome', home: 'user' },
          qualifiedIdentity: {
            v: 1,
            agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
            source: { kind: 'codexHome', contractVersion: 1 },
          },
        },
      }),
      dataEncryptionKey: null,
      encryptionMode: 'plain',
    });
    const credentials = { token: 'test-external-session-owner', encryption: null };
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      switch (new URL(url).pathname) {
        case '/v2/sessions/sess-1':
          return { status: 200, data: { session: rawSession } };
        case '/v1/account/encryption/currentness':
          return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
        default:
          throw new Error('Unexpected Home GET ' + new URL(url).pathname);
      }
    });
    onTestFinished(() => { get.mockRestore(); });

    const persisted = await loadPersistedLinkedExternalSession({
      credentials,
      sessionId: rawSession.id,
      machineId: 'machine-1',
    });
    expect(persisted.ok).toBe(true);
    if (!persisted.ok) throw new Error('expected ok');
    expect(decryptSpy).toHaveBeenCalledTimes(1);

    const loaded = await loadLinkedExternalSessionFromRaw({
      credentials,
      rawSession: persisted.session.rawSession,
      accountEncryptionMode: 'plain',
      machineId: 'machine-1',
      persistedSession: persisted.session,
    }, {
      resolveExternalSessionProviderOps: async () => null,
    });

    expect(loaded.ok).toBe(true);
    expect(decryptSpy).toHaveBeenCalledTimes(1);
  });
});
