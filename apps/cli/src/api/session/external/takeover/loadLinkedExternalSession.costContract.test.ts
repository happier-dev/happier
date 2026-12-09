import { describe, expect, it, vi } from 'vitest';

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
  loadLinkedExternalSessionFromRaw,
  readPersistedLinkedExternalSessionFromRaw,
} from './loadLinkedExternalSession';

describe('loadLinkedExternalSessionFromRaw persistedSession reuse cost contract (F17)', () => {
  it('reuses already-decrypted persistedSession metadata instead of decrypting rawSession a second time', async () => {
    decryptSpy.mockClear();
    const rawSession = {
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
        },
      }),
      dataEncryptionKey: null,
      encryptionMode: 'plain',
    } as never;
    const credentials = { token: 'tok', encryption: null } as never;

    const persisted = readPersistedLinkedExternalSessionFromRaw({
      credentials,
      rawSession,
      accountEncryptionMode: 'plain',
      machineId: 'machine-1',
    });
    expect(persisted.ok).toBe(true);
    if (!persisted.ok) throw new Error('expected ok');
    expect(decryptSpy).toHaveBeenCalledTimes(1);

    const loaded = await loadLinkedExternalSessionFromRaw({
      credentials,
      rawSession,
      accountEncryptionMode: 'plain',
      machineId: 'machine-1',
      persistedSession: persisted.session,
    } as never, {
      resolveExternalSessionProviderOps: async () => null,
    });

    expect(loaded.ok).toBe(true);
    // BEFORE: 2 decrypt calls (1 in readPersistedLinkedExternalSessionFromRaw + 1 in loadLinkedExternalSessionFromRaw).
    // AFTER: 1 decrypt call total when persistedSession is supplied.
    expect(decryptSpy).toHaveBeenCalledTimes(1);
  });
});
