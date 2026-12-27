import { describe, expect, it } from 'vitest';

import {
  createPlainSessionOwnerMetadataEnvelopeV1,
  createSessionOwnerMetadataV1,
  projectSessionSharedMetadataV1,
  resolveLinkedExternalSessionAuthorityV1,
  SESSION_METADATA_LAYOUT_VERSION_V1,
} from '@happier-dev/protocol';

import type { StoredCredentials } from '@/persistence';

import { resolveSessionHandoffSourceAuthority } from './resolveSessionHandoffSourceAuthority';

const credentials = { token: 'token-1' } as unknown as StoredCredentials;

const VALID_LINK = {
  v: 1 as const,
  agentId: 'codex',
  machineId: 'machine-source',
  remoteSessionId: 'remote-1',
  source: { kind: 'codexHome' as const, home: 'user' as const },
};

function layoutZeroSession(metadata: Record<string, unknown>) {
  return {
    machineId: 'machine-source',
    metadata: JSON.stringify(metadata),
    metadataLayoutVersion: 0,
    ownerMetadata: null,
    encryptionMode: 'plain',
  };
}

function resolve(rawSession: Record<string, unknown>) {
  return resolveSessionHandoffSourceAuthority({
    credentials,
    accountEncryptionMode: 'plain',
    rawSession,
  });
}

describe('resolveSessionHandoffSourceAuthority', () => {
  it('refuses to plan a Muse handoff before finding a transfer route', () => {
    expect(resolve(layoutZeroSession({ machineId: 'machine-source', path: '/repo', flavor: 'muse' })))
      .toMatchObject({ ok: false, errorCode: 'handoff_unsupported' });
  });

  it('routes an explicit owner managed marker but never infers ownership from its path', () => {
    expect(resolve(layoutZeroSession({ machineId: 'machine-source', path: '/private/session-directories/allocation',
      sessionDirectoryV1: { v: 1, kind: 'managed' },
    }))).toMatchObject({ ok: true, directoryKind: 'managed' });
    expect(resolve(layoutZeroSession({ machineId: 'machine-source', path: '/private/session-directories/allocation' })))
      .not.toHaveProperty('directoryKind');
  });
  it.each([
    ['machine-source', '/machine/repo'],
    ['other-machine', '/agent/repo'],
  ])('resolves the workspace path using the source Machine mapping (%s)', (mappedMachine, expectedPath) => {
    expect(resolve(layoutZeroSession({ machineId: 'machine-source', path: '/agent/repo',
      sessionWorkspaceLocationV1: { v: 1, machineId: mappedMachine, agentPath: '/agent/repo', machinePath: '/machine/repo' },
    }))).toMatchObject({ ok: true, sourceMachineId: 'machine-source', sourceRootPath: expectedPath });
  });

  it('classifies a Session with no link as persisted and a valid link as direct', () => {
    expect(resolve(layoutZeroSession({ machineId: 'machine-source', path: '/repo', flavor: 'claude' })))
      .toEqual({ ok: true, sourceMachineId: 'machine-source', sourceRootPath: '/repo', sessionStorageMode: 'persisted' });
    expect(resolve(layoutZeroSession({
      machineId: 'machine-source',
      path: '/repo',
      externalSessionV1: VALID_LINK,
    }))).toEqual({ ok: true, sourceMachineId: 'machine-source', sourceRootPath: '/repo', sessionStorageMode: 'direct' });
  });

  it.each([undefined, 'machine-stale'])('routes an owner-only Claude link to its own machine when top-level ids are %s', machineId => {
    const metadata = {
      ...(machineId ? { machineId } : {}),
      externalSessionV1: {
        v: 1,
        agentId: 'claude',
        machineId: 'machine-linked',
        remoteSessionId: 'remote-claude',
        source: { kind: 'claudeConfig', configDir: '/home/user/.claude' },
      },
    };
    const ownerMetadata = createSessionOwnerMetadataV1({ metadata });
    if (!ownerMetadata.ok) throw new Error('Expected owner metadata');

    expect(resolve({
      ...(machineId ? { machineId: 'machine-raw' } : {}),
      metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
      metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
      ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata.ownerMetadata),
      encryptionMode: 'plain',
    })).toEqual({ ok: true, sourceMachineId: 'machine-linked', sessionStorageMode: 'direct' });
  });

  /**
   * The handoff request stamps `sessionStorageMode` on the RPC that stops the
   * source and tells the target which storage to import into. A link that
   * cannot be resolved has no storage answer at all, and the nullable metadata
   * read this owner replaced reported it as `persisted` — the same value a
   * Session that was never linked produces.
   */
  it.each([
    [
      'a malformed canonical link',
      {
        externalSessionV1: {
          ...VALID_LINK,
          followStatusV1: { v: 1, status: 'not-a-status', updatedAtMs: 10 },
        },
      },
      'linked_session_invalid',
    ],
    [
      'dual rows requiring reconciliation',
      {
        externalSessionV1: VALID_LINK,
        directSessionV1: {
          v: 1,
          agentId: 'claude',
          machineId: 'machine-legacy',
          remoteSessionId: 'remote-legacy',
          source: { kind: 'claudeConfig', configDir: '/tmp/claude' },
        },
      },
      'linked_session_reconciliation_required',
    ],
  ])('refuses %s instead of stamping a storage mode', (_label, link, errorCode) => {
    const authority = resolve(layoutZeroSession({
      machineId: 'machine-source',
      path: '/repo',
      ...link,
    }));

    expect(authority.ok).toBe(false);
    expect(authority).toMatchObject({ ok: false, errorCode });
  });

  /**
   * Under the split metadata layout the link is OWNER-only: the shared record
   * carries agent presentation and nothing else. Classifying storage from the
   * shared record therefore called a genuinely linked Session `persisted`, and
   * the target imported its transcript into the wrong storage.
   */
  it('reads an owner-only layout-1 link as direct, which the shared projection cannot see', () => {
    const metadata = {
      machineId: 'machine-source',
      path: '/repo',
      externalSessionV1: VALID_LINK,
    };
    const sharedMetadata = projectSessionSharedMetadataV1({ metadata });
    const ownerMetadata = createSessionOwnerMetadataV1({ metadata });
    expect(ownerMetadata.ok).toBe(true);
    if (!ownerMetadata.ok) return;

    // The hazard is real only if the shared record genuinely reads as persisted.
    expect(resolveLinkedExternalSessionAuthorityV1(sharedMetadata))
      .toEqual({ ok: true, transcriptStorage: 'persisted' });

    expect(resolve({
      machineId: 'machine-source',
      metadata: JSON.stringify(sharedMetadata),
      metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
      ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata.ownerMetadata),
      encryptionMode: 'plain',
    })).toEqual({ ok: true, sourceMachineId: 'machine-source', sourceRootPath: '/repo', sessionStorageMode: 'direct' });
  });
});
