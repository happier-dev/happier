import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { describe, expect, it } from 'vitest';
import {
  createPlainSessionOwnerMetadataEnvelopeV1,
  nameSessionInOwnerMetadataV1,
  SessionOwnerMetadataV1Schema,
  sealSessionOwnerMetadataEnvelopeV1,
} from '@happier-dev/protocol';

import {
  decryptSessionPayload,
  deriveSessionInputEqualityTagV1,
  decryptStoredSessionPayload,
  encryptSessionPayload,
  encryptStoredSessionPayload,
  resolveSessionStoredContentEncryptionMode,
  resolveSessionEncryptionContextFromCredentials,
  tryDecryptSessionOwnerMetadata,
  tryDecryptSessionOwnerMetadataView,
  tryDecryptSessionMetadata,
} from './sessionEncryptionContext';

describe.each(['legacy', 'dataKey'] as const)('session input encryption and equality (%s)', (encryptionVariant) => {
  const ctx = {
    encryptionKey: new Uint8Array(32).fill(7),
    encryptionVariant,
  } as const;

  it('keeps retry ciphertext randomized while deriving a stable purpose-separated equality tag', () => {
    const payload = { role: 'user', content: { type: 'text', text: 'continue' } };
    const requestedAction = { v: 1 as const, kind: 'send_now' as const };
    const first = encryptSessionPayload({ ctx, payload });
    const retry = encryptSessionPayload({ ctx, payload });
    const firstTag = deriveSessionInputEqualityTagV1({
      ctx,
      sessionId: 'session-one',
      requestEnvelope: payload,
      requestedAction,
    });
    const retryTag = deriveSessionInputEqualityTagV1({
      ctx,
      sessionId: 'session-one',
      requestEnvelope: payload,
      requestedAction,
    });
    const changedPayloadTag = deriveSessionInputEqualityTagV1({
      ctx,
      sessionId: 'session-one',
      requestEnvelope: { role: 'user', content: { type: 'text', text: 'different' } },
      requestedAction,
    });
    const changedSessionTag = deriveSessionInputEqualityTagV1({
      ctx,
      sessionId: 'session-two',
      requestEnvelope: payload,
      requestedAction,
    });
    const changedActionTag = deriveSessionInputEqualityTagV1({
      ctx,
      sessionId: 'session-one',
      requestEnvelope: payload,
      requestedAction: { v: 1, kind: 'enqueue' },
    });

    expect(retry).not.toBe(first);
    expect(retryTag).toBe(firstTag);
    expect(firstTag).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(changedPayloadTag).not.toBe(firstTag);
    expect(changedSessionTag).not.toBe(firstTag);
    expect(changedActionTag).not.toBe(firstTag);
    expect(decryptSessionPayload({ ctx, ciphertextBase64: first })).toEqual(payload);
    expect(decryptSessionPayload({ ctx, ciphertextBase64: retry })).toEqual(payload);
  });

  it('makes an explicit idempotency key deterministic while binding the nonce to the payload', () => {
    const payload = { role: 'agent', content: { type: 'event', data: { type: 'message', text: 'divider' } } };
    const params = { ctx, payload, idempotencyKey: 'agent-transition-divider:local-1' };
    const changedPayload = {
      ...params,
      payload: { role: 'agent', content: { type: 'event', data: { type: 'message', text: 'changed' } } },
    };

    const first = encryptSessionPayload(params);
    const retry = encryptSessionPayload(params);
    const changed = encryptSessionPayload(changedPayload);

    expect(retry).toBe(first);
    expect(changed).not.toBe(first);
    expect(decryptSessionPayload({ ctx, ciphertextBase64: first })).toEqual(payload);
    expect(decryptSessionPayload({ ctx, ciphertextBase64: changed })).toEqual(changedPayload.payload);
  });
});

describe('decryptStoredSessionPayload (plaintext)', () => {
  it('cannot construct a predecessor owner key from a rotated profile without an admitted Session envelope', () => {
    const recoveryLocator = new Uint8Array(32).fill(5);
    for (const encryption of [
      { type: 'rotatedContent' as const, recoveryLocator, contentRoot: new Uint8Array(32).fill(7) },
      { type: 'legacy' as const, recoveryLocator, secret: new Uint8Array(32).fill(9) },
    ]) {
      expect(resolveSessionEncryptionContextFromCredentials({ token: 'current', encryption })).toBeNull();
      expect(resolveSessionEncryptionContextFromCredentials({ token: 'current', encryption }, { encryptionMode: 'e2ee' })).toBeNull();
    }
  });

  it('resolves stored content mode from session.encryptionMode', () => {
    expect(resolveSessionStoredContentEncryptionMode(undefined, false, { noOwnerEvidence: 'session-principal' })).toBe('e2ee');
    expect(resolveSessionStoredContentEncryptionMode({}, false, { noOwnerEvidence: 'session-principal' })).toBe('e2ee');
    expect(resolveSessionStoredContentEncryptionMode({ encryptionMode: 'e2ee' }, false, { noOwnerEvidence: 'session-principal' })).toBe('e2ee');
    expect(resolveSessionStoredContentEncryptionMode({ encryptionMode: 'plain' }, false, { noOwnerEvidence: 'session-principal' })).toBe('plain');
    expect(() => resolveSessionStoredContentEncryptionMode({ encryptionMode: 'unknown' }, false, { noOwnerEvidence: 'session-principal' }))
      .toThrow('Session stored content encryption mode mismatch');
  });

  it('refuses a Home-reported plain Session row that carries an E2EE data-key envelope', () => {
    // Persisted Session mode never transitions; the envelope proves this Session was created E2EE.
    expect(() => resolveSessionStoredContentEncryptionMode({ encryptionMode: 'plain', dataEncryptionKey: 'c2Vzc2lvbi1lbnZlbG9wZQ==' }, false, { noOwnerEvidence: 'session-principal' }))
      .toThrow(expect.objectContaining({ code: 'account_mode_downgrade_unverified', canTryAgain: false }));
    expect(resolveSessionStoredContentEncryptionMode({ encryptionMode: 'plain', dataEncryptionKey: null }, false, { noOwnerEvidence: 'session-principal' })).toBe('plain');
  });

  it('uses an authenticated owner record as mode evidence independent of the access projection', () => {
    const id = 'editor-session';
    const encryption = { type: 'legacy', secret: new Uint8Array(32).fill(15) } as const;
    const ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      material: encryption,
      ownerMetadata: { v: 1, ...nameSessionInOwnerMetadataV1(id, new Uint8Array(32).fill(16)) },
      randomBytes: length => new Uint8Array(length).fill(17),
    });
    const row = { id, encryptionMode: 'plain', metadataLayoutVersion: 1, ownerMetadata,
      share: { accessLevel: 'edit', canApprovePermissions: false } };
    expect(() => resolveSessionStoredContentEncryptionMode(row, false, {
      credentials: { token: 'owner', encryption },
    })).toThrow(expect.objectContaining({ code: 'account_mode_downgrade_unverified' }));
    expect(resolveSessionStoredContentEncryptionMode(row, false, {
      credentials: { token: 'editor', encryption: { ...encryption, secret: new Uint8Array(32).fill(18) } },
    })).toBe('plain');
  });

  it('parses JSON when mode is plain', () => {
    const res = decryptStoredSessionPayload({
      mode: 'plain',
      ctx: null,
      value: '{"type":"user","text":"hi"}',
    });
    expect(res).toEqual({ type: 'user', text: 'hi' });
  });

  it('stringifies JSON when mode is plain', () => {
    const wire = encryptStoredSessionPayload({
      mode: 'plain',
      ctx: null,
      payload: { type: 'user', text: 'hi' },
    });
    expect(wire).toBe('{"type":"user","text":"hi"}');
  });

  it('returns null when plaintext JSON is malformed', () => {
    const res = decryptStoredSessionPayload({
      mode: 'plain',
      ctx: null,
      value: '{',
    });
    expect(res).toBeNull();
  });

  it('decrypts plaintext session metadata without using encryption', () => {
    const credentials = {
      token: 't',
      encryption: null,
    } as const;

    const res = tryDecryptSessionMetadata({
      credentials,
      rawSession: {
        encryptionMode: 'plain',
        metadata: '{"flavor":"default","host":"example","path":"/tmp"}',
      },
    });

    expect(res).toEqual({ flavor: 'default', host: 'example', path: '/tmp' });
  });

  it('keeps retained encrypted metadata locked for token-only credentials', () => {
    expect(tryDecryptSessionMetadata({
      credentials: {
        token: 't',
        encryption: null,
      },
      rawSession: {
        encryptionMode: 'e2ee',
        metadata: 'retained-ciphertext',
      },
    })).toBeNull();
  });

  it('drops unknown stored shared metadata fields without exposing them and rejects future layouts', () => {
    const credentials = {
      token: 't',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
    } as const;

    expect(tryDecryptSessionMetadata({
      credentials,
      rawSession: {
        encryptionMode: 'plain',
        metadataLayoutVersion: 1,
        metadata: JSON.stringify({
          v: 1,
          summary: { text: 'Safe title', updatedAt: 10 },
        }),
      },
    })).toEqual({
      v: 1,
      summary: { text: 'Safe title', updatedAt: 10 },
    });

    expect(tryDecryptSessionMetadata({
      credentials,
      rawSession: {
        encryptionMode: 'plain',
        metadataLayoutVersion: 1,
        metadata: JSON.stringify({
          v: 1,
          path: '/owner-only-worktree',
        }),
      },
    })).toEqual({ v: 1 });

    expect(tryDecryptSessionMetadata({
      credentials,
      rawSession: {
        encryptionMode: 'plain',
        metadataLayoutVersion: 2,
        metadata: JSON.stringify({
          v: 2,
          future: 'unsupported',
        }),
      },
    })).toBeNull();
  });

  it('opens a plain owner envelope without account encryption material', () => {
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({
      v: 1,
      workspace: {
        path: '/private/worktree',
        machineId: 'machine-private',
      },
    });
    const envelope = createPlainSessionOwnerMetadataEnvelopeV1(
      ownerMetadata,
    );

    expect(tryDecryptSessionOwnerMetadata({
      credentials: {
        token: 'token-only',
        encryption: null,
      },
      accountEncryptionMode: 'plain',
      rawSession: {
        metadataLayoutVersion: 1,
        ownerMetadata: envelope,
      },
    })).toEqual(ownerMetadata);
  });

  it('opens plain Home Session owner metadata without the encrypted Account key', () => {
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({ v: 1, workspace: { name: 'Cloud Session' } });
    const rawSession = { encryptionMode: 'plain', metadataLayoutVersion: 1,
      ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata) } as const;
    const account = { credentials: { token: 'token-only', encryption: null }, accountEncryptionMode: 'e2ee' } as const;
    expect(tryDecryptSessionOwnerMetadata({ ...account, rawSession })).toBeNull();
    const placed = { ...rawSession, runtimePlacement: { kind: 'home' } } as const;
    expect(tryDecryptSessionOwnerMetadata({ ...account, rawSession: placed })).toEqual(ownerMetadata);
  });

  it('opens an encrypted owner envelope for an E2EE Account independently of Session mode', () => {
    const machineKey = new Uint8Array(32).fill(11);
    const credentials = {
      token: 't',
      encryption: { type: 'dataKey', publicKey: new Uint8Array(32).fill(12), machineKey },
    } as const;
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({
      v: 1,
      workspace: {
        path: '/private/worktree',
        machineId: 'machine-private',
      },
      nativeSession: {
        externalSessionV1: {
          v: 1,
          agentId: 'codex',
          machineId: 'machine-private',
          remoteSessionId: 'native-private',
          source: { kind: 'codexHome', home: 'user' },
          linkedAtMs: 1,
        },
      },
    });
    const envelope = sealSessionOwnerMetadataEnvelopeV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      material: { type: 'dataKey', machineKey },
      ownerMetadata,
      randomBytes: (length) => new Uint8Array(length).fill(7),
    });

    const opened = tryDecryptSessionOwnerMetadata({
      credentials,
      accountEncryptionMode: 'e2ee',
      rawSession: {
        metadataLayoutVersion: 1,
        ownerMetadata: envelope,
      },
    });

    expect(opened).toEqual(ownerMetadata);
    expect(opened?.workspace?.path).toBe('/private/worktree');

    expect(tryDecryptSessionOwnerMetadata({
      credentials,
      accountEncryptionMode: 'e2ee',
      rawSession: {
        metadataLayoutVersion: 1,
        ownerMetadata: envelope,
      },
    })).toEqual(ownerMetadata);
    expect(tryDecryptSessionOwnerMetadata({
      credentials: {
        token: 'token-only',
        encryption: null,
      },
      accountEncryptionMode: 'e2ee',
      rawSession: {
        metadataLayoutVersion: 1,
        ownerMetadata: envelope,
      },
    })).toBeNull();
    expect(tryDecryptSessionOwnerMetadata({
      credentials,
      accountEncryptionMode: 'e2ee',
      rawSession: {
        metadataLayoutVersion: 1,
        ownerMetadata: JSON.stringify(ownerMetadata),
      },
    })).toBeNull();
  });

  it('fails owner-envelope content that disagrees with persisted Account mode closed', () => {
    const machineKey = new Uint8Array(32).fill(17);
    const credentials = {
      token: 't',
      encryption: {
        type: 'dataKey',
        publicKey: new Uint8Array(32).fill(18),
        machineKey,
      },
    } as const;
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({
      v: 1,
      workspace: {
        path: '/private/worktree',
        machineId: 'machine-private',
      },
    });
    const encryptedEnvelope = sealSessionOwnerMetadataEnvelopeV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      material: { type: 'dataKey', machineKey },
      ownerMetadata,
      randomBytes: (length) => new Uint8Array(length).fill(19),
    });
    const plainEnvelope = createPlainSessionOwnerMetadataEnvelopeV1(
      ownerMetadata,
    );

    expect(tryDecryptSessionOwnerMetadata({
      credentials,
      accountEncryptionMode: 'plain',
      rawSession: {
        metadataLayoutVersion: 1,
        ownerMetadata: encryptedEnvelope,
      },
    })).toBeNull();
    expect(tryDecryptSessionOwnerMetadata({
      credentials,
      accountEncryptionMode: 'e2ee',
      rawSession: {
        metadataLayoutVersion: 1,
        ownerMetadata: plainEnvelope,
      },
    })).toBeNull();
    expect(tryDecryptSessionOwnerMetadata({
      credentials,
      accountEncryptionMode: 'e2ee',
      rawSession: {
        metadataLayoutVersion: 1,
        ownerMetadata: plainEnvelope,
      },
    })).toBeNull();
  });

  it('projects a layout-v1 owner-only runtime descriptor into the local owner view', () => {
    const secret = new Uint8Array(32).fill(13);
    const credentials = {
      token: 't',
      encryption: { type: 'legacy', secret },
    } as const;
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({
      v: 1,
      workspace: { path: '/private/worktree' },
      nativeSession: {
        runtimeDescriptorV1: {
          v: 1,
          agentId: 'grok',
          agent: { providerSessionId: 'provider-parent' },
        },
      },
    });
    const ownerMetadataEnvelope = sealSessionOwnerMetadataEnvelopeV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      material: { type: 'legacy', secret },
      ownerMetadata,
      randomBytes: (length) => new Uint8Array(length).fill(5),
    });

    expect(tryDecryptSessionOwnerMetadataView({
      credentials,
      accountEncryptionMode: 'e2ee',
      rawSession: {
        encryptionMode: 'e2ee',
        metadataLayoutVersion: 1,
        share: null,
        metadata: encryptStoredSessionPayload({
          mode: 'e2ee',
          ctx: {
            encryptionKey: secret,
            encryptionVariant: 'legacy',
          },
          payload: { v: 1 },
        }),
        ownerMetadata: ownerMetadataEnvelope,
      },
    })).toMatchObject({
      path: '/private/worktree',
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'grok',
        agent: { providerSessionId: 'provider-parent' },
      },
    });
  });

  it.each([
    { accountMode: 'plain', sessionMode: 'e2ee' },
    { accountMode: 'e2ee', sessionMode: 'plain' },
  ] as const)(
    'reads External Sessions owner state when Account=$accountMode and Session=$sessionMode',
    ({ accountMode, sessionMode }) => {
      const secret = new Uint8Array(32).fill(23);
      const credentials = {
        token: 't',
        encryption: { type: 'legacy', secret },
      } as const;
      const ownerMetadata = SessionOwnerMetadataV1Schema.parse({
        v: 1,
        nativeSession: {
          externalSessionV1: {
            v: 1,
            agentId: 'codex',
            machineId: 'machine-private',
            remoteSessionId: 'external-private',
            source: { kind: 'codexHome', home: 'user' },
            linkedAtMs: 1,
          },
        },
      });
      const ownerMetadataEnvelope = accountMode === 'plain'
        ? createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata)
        : sealSessionOwnerMetadataEnvelopeV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'legacy', secret },
            ownerMetadata,
            randomBytes: (length) => new Uint8Array(length).fill(24),
          });
      const sharedMetadata = { v: 1 as const };

      expect(tryDecryptSessionOwnerMetadataView({
        credentials,
        accountEncryptionMode: accountMode,
        rawSession: {
          encryptionMode: sessionMode,
          metadataLayoutVersion: 1,
          share: null,
          metadata: sessionMode === 'plain'
            ? JSON.stringify(sharedMetadata)
            : encryptStoredSessionPayload({
                mode: 'e2ee',
                ctx: {
                  encryptionKey: secret,
                  encryptionVariant: 'legacy',
                },
                payload: sharedMetadata,
              }),
          ownerMetadata: ownerMetadataEnvelope,
        },
      })).toMatchObject({
        externalSessionV1: {
          remoteSessionId: 'external-private',
        },
      });
    },
  );
});
