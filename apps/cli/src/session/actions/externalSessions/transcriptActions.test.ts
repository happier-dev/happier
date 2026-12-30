import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ExternalSessionTranscriptPageResponseSchema } from '@happier-dev/protocol';

import type { DeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { ExternalSessionProviderFailureError } from '@/session/external/providerOps';

const validateExternalMachineSourceMock = vi.fn();
const resolveExternalSessionSurfaceOpsMock = vi.fn();
const resolveTranscriptRefreshBindingMock = vi.fn();
const resolveTranscriptRefreshOccurrenceIdMock = vi.fn(() => 'occurrence-1');
const loadLinkedExternalSessionMock = vi.fn();
const readStoredCredentialsMock = vi.fn();

vi.mock('@/api/session/external/security/validateExternalMachineSource', () => ({
  validateExternalMachineSource: (...args: unknown[]) => validateExternalMachineSourceMock(...args),
}));

vi.mock('./providerOpsResolution', () => ({
  resolveExternalSessionSurfaceOps: (...args: unknown[]) => resolveExternalSessionSurfaceOpsMock(...args),
  resolveOccurrenceBoundExternalSessionFollowSurface: async (...args: unknown[]) => ({
    providerOps: await resolveExternalSessionSurfaceOpsMock(...args),
    occurrenceId: 'occurrence-1',
    sourceCustody: { kind: 'development', registeredRootId: 'source-root-1' },
  }),
}));
vi.mock('@/api/session/external/secureRefresh/resolveExternalSessionTranscriptRefreshBinding', () => ({
  resolveExternalSessionTranscriptRefreshCurrentness: async (...args: unknown[]) => {
    const binding = await resolveTranscriptRefreshBindingMock(...args);
    return binding
      ? {
          binding,
          occurrenceId: resolveTranscriptRefreshOccurrenceIdMock(),
          linked: (await loadLinkedExternalSessionMock()).session,
        }
      : null;
  },
}));
vi.mock('@/api/session/external/takeover/loadLinkedExternalSession', () => ({
  loadLinkedExternalSession: (...args: unknown[]) => loadLinkedExternalSessionMock(...args),
}));
vi.mock('@/persistence', () => ({
  readStoredCredentials: (...args: unknown[]) => readStoredCredentialsMock(...args),
}));

vi.mock('sharp', () => ({
  default: () => ({
    metadata: async () => ({ width: 1, height: 1 }),
  }),
}));

let transcriptActionsModule: typeof import('./transcriptActions');
const secureRefreshCursor = 'happier_external_cursor_v1:Y3Vyc29yLTE';
const secureRefreshCursorIdentity = `external_session_cursor_binding_v1:${'a'.repeat(64)}`;
const deviceLocalSecretStorage: DeviceLocalSecretStorage = {
  sealJson: vi.fn(() => 'sealed'),
  openJson: vi.fn(() => null),
  deriveOpaqueIdentity: vi.fn(() => 'a'.repeat(64)),
  deriveSecretKey: vi.fn(() => new Uint8Array(32).fill(7)),
};
const secureRefreshContext = {
  deviceLocalSecretStorage,
};

describe('external session transcript actions', () => {
  beforeAll(async () => {
    transcriptActionsModule = await import('./transcriptActions');
  }, 180_000);

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('carries required byte-offset diagnostics in a backward transcript action response', async () => {
    const source = { kind: 'claudeConfig', configDir: '/tmp/claude' } as const;
    const diagnostics = [{ code: 'malformed_source_utf8', severity: 'required', count: 1, positions: [1258] }];
    validateExternalMachineSourceMock.mockResolvedValue({
      ok: true,
      source,
      transcriptMediaReadRoots: [],
      providerOps: {
        pageTranscript: async () => ({
          items: [], nextCursor: null, tailCursor: 'tail', hasMore: false, diagnostics,
        }),
      },
    });

    const result = await transcriptActionsModule.executeExternalSessionTranscriptPageAction({
      machineId: 'machine-1', agentId: 'claude', remoteSessionId: 'native-session',
      source, direction: 'older',
    });

    expect(ExternalSessionTranscriptPageResponseSchema.parse(result)).toMatchObject({
      ok: true, diagnostics,
    });
  });

  it('returns an explicit advanced secure-refresh result only for the current qualified binding', async () => {
    const binding = {
      v: 1 as const,
      machineId: 'machine-1',
      sessionId: 'sess-1',
      link: { generation: 'link-1', remoteSessionId: 'remote-1' },
      source: {
        qualifiedIdentity: {
          v: 1 as const,
          agent: { pluginId: 'happier.claude', localId: 'claude' },
          source: { kind: 'claudeConfig', contractVersion: 1 as const },
        },
        generation: 'source-1',
      },
      sourceCustody: { kind: 'development', registeredRootId: 'source-root-1' },
      cursorIdentity: secureRefreshCursorIdentity,
    };
    resolveTranscriptRefreshBindingMock.mockResolvedValue(binding);
    readStoredCredentialsMock.mockResolvedValue({ token: 'token', encryption: null });
    loadLinkedExternalSessionMock.mockResolvedValue({
      ok: true,
      session: {
        agentId: 'claude',
        source: { kind: 'claudeConfig', homeDir: '/tmp' },
        remoteSessionId: 'remote-1',
      },
    });
    resolveExternalSessionSurfaceOpsMock.mockResolvedValue({
      readAfterTranscript: async () => ({
        outcome: 'advanced',
        items: [
          {
            id: 'item-root-user',
            createdAtMs: 1,
            messageRole: 'user',
            userProjection: 'source_fact',
            raw: { role: 'user', content: { type: 'text', text: 'root prompt' } },
          },
          {
            id: 'item-2',
            createdAtMs: 2,
            sidechainId: 'sidechain-1',
            raw: {
              role: 'agent',
              content: {
                type: 'acp',
                agentId: 'claude',
                data: { type: 'message', message: 'current source reply' },
              },
            },
          },
        ],
        nextCursor: 'happier_external_cursor_v1:Y3Vyc29yLTI',
        boundary: 'item-2',
        hasMore: false,
      }),
    });

    await expect(transcriptActionsModule.executeExternalSessionTranscriptReadAfterAction({
      v: 1,
      binding,
      cursor: secureRefreshCursor,
    }, secureRefreshContext)).resolves.toEqual({
      v: 1,
      binding,
      result: {
        outcome: 'advanced',
        items: [
          {
            id: 'item-root-user',
            createdAtMs: 1,
            messageRole: 'user',
            userProjection: 'source_fact',
            raw: { role: 'user', content: { type: 'text', text: 'root prompt' } },
          },
          {
            id: 'item-2',
            createdAtMs: 2,
            sidechainId: 'sidechain-1',
            raw: {
              role: 'agent',
              content: {
                type: 'acp',
                agentId: 'claude',
                data: { type: 'message', message: 'current source reply' },
              },
            },
          },
        ],
        nextCursor: 'happier_external_cursor_v1:Y3Vyc29yLTI',
        boundary: 'item-2',
        hasMore: false,
      },
    });
    expect(resolveTranscriptRefreshBindingMock).toHaveBeenNthCalledWith(1, {
      sessionId: binding.sessionId,
      cursor: secureRefreshCursor,
      deviceLocalSecretStorage:
        secureRefreshContext.deviceLocalSecretStorage,
    });
    expect(resolveTranscriptRefreshBindingMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    { code: 'format_unsupported', providerRetryable: true, cause: { errorCode: 'agent_format_unsupported', retryable: false } },
    { code: 'JSONL_RECORD_TOO_LARGE', providerRetryable: false, cause: { errorCode: 'JSONL_RECORD_TOO_LARGE', retryable: false } },
    { code: 'timeout', providerRetryable: true, cause: { errorCode: 'agent_timeout', retryable: true } },
    { code: undefined, providerRetryable: undefined, cause: undefined },
  ] as const)('reports a secure transcript read failure ($code) without native error text', async ({
    code, providerRetryable, cause,
  }) => {
    const binding = {
      v: 1 as const,
      machineId: 'machine-1',
      sessionId: 'sess-1',
      link: { generation: 'link-1', remoteSessionId: 'remote-1' },
      source: {
        qualifiedIdentity: {
          v: 1 as const,
          agent: { pluginId: 'happier.claude', localId: 'claude' },
          source: { kind: 'claudeConfig', contractVersion: 1 as const },
        },
        generation: 'source-1',
      },
      sourceCustody: { kind: 'development', registeredRootId: 'source-root-1' },
      cursorIdentity: secureRefreshCursorIdentity,
    };
    resolveTranscriptRefreshBindingMock.mockResolvedValue(binding);
    readStoredCredentialsMock.mockResolvedValue({ token: 'token', encryption: null });
    loadLinkedExternalSessionMock.mockResolvedValue({
      ok: true,
      session: {
        agentId: 'claude',
        source: { kind: 'claudeConfig', homeDir: '/tmp' },
        remoteSessionId: 'remote-1',
      },
    });
    resolveExternalSessionSurfaceOpsMock.mockResolvedValue({
      readAfterTranscript: async () => {
        if (code) {
          throw new ExternalSessionProviderFailureError({
            code, retryable: providerRetryable, operation: 'readAfterTranscript', message: 'native transcript failure detail',
          });
        }
        return {
          outcome: 'advanced',
          items: [{ id: 'malformed-item', createdAtMs: 2, raw: { role: 'assistant' } }],
          nextCursor: 'happier_external_cursor_v1:Y3Vyc29yLTI',
          boundary: 'malformed-item',
        };
      },
    });

    await expect(transcriptActionsModule.executeExternalSessionTranscriptReadAfterAction({
      v: 1,
      binding,
      cursor: secureRefreshCursor,
    }, secureRefreshContext)).resolves.toEqual({
      v: 1,
      binding,
      result: { outcome: 'read_failed', ...(cause ? { cause } : {}) },
    });
  });

  it('preserves an explicit Agent gap outcome with zero items', async () => {
    const binding = {
      v: 1 as const,
      machineId: 'machine-1',
      sessionId: 'sess-1',
      link: { generation: 'link-1', remoteSessionId: 'remote-1' },
      source: {
        qualifiedIdentity: {
          v: 1 as const,
          agent: { pluginId: 'happier.claude', localId: 'claude' },
          source: { kind: 'claudeConfig', contractVersion: 1 as const },
        },
        generation: 'source-1',
      },
      sourceCustody: { kind: 'development', registeredRootId: 'source-root-1' },
      cursorIdentity: secureRefreshCursorIdentity,
    };
    resolveTranscriptRefreshBindingMock.mockResolvedValue(binding);
    readStoredCredentialsMock.mockResolvedValue({ token: 'token', encryption: null });
    loadLinkedExternalSessionMock.mockResolvedValue({
      ok: true,
      session: {
        agentId: 'claude',
        source: { kind: 'claudeConfig', homeDir: '/tmp' },
        remoteSessionId: 'remote-1',
      },
    });
    resolveExternalSessionSurfaceOpsMock.mockResolvedValue({
      readAfterTranscript: async () => ({ outcome: 'gap_or_cursor_expired' }),
    });

    await expect(transcriptActionsModule.executeExternalSessionTranscriptReadAfterAction({
      v: 1,
      binding,
      cursor: secureRefreshCursor,
    }, secureRefreshContext)).resolves.toEqual({
      v: 1,
      binding,
      result: { outcome: 'gap_or_cursor_expired' },
    });
  });

  it('exposes rich read-after continuation facts on the released direct-session shape', async () => {
    validateExternalMachineSourceMock.mockResolvedValue({
      ok: true,
      source: { kind: 'codexHome', home: 'user', slot: 'one' },
      providerOps: {
        readAfterTranscript: async () => ({
          outcome: 'advanced',
          items: [],
          nextCursor: 'cursor-2',
          boundary: 'boundary-2',
          hasMore: true,
          diagnostics: [{
            code: 'external_session_source_diagnostic',
            severity: 'required',
            count: 1,
            positions: [0],
          }],
        }),
      },
      transcriptMediaReadRoots: [],
    });

    await expect(
      transcriptActionsModule.executeExternalSessionTranscriptReadAfterAction({
        machineId: 'machine-1',
        agentId: 'codex',
        remoteSessionId: 'remote-1',
        source: { kind: 'codexHome', home: 'user', slot: 'one' },
        cursor: 'cursor-1',
      }),
    ).resolves.toEqual({
      ok: true,
      items: [],
      nextCursor: 'cursor-2',
      truncated: false,
      hasMore: true,
      diagnostics: [{
        code: 'external_session_source_diagnostic',
        severity: 'required',
        count: 1,
        positions: [0],
      }],
      transientMediaReadFiles: [],
    });
  });

  it.each([
    ['source_unavailable', 'agent_unavailable', 'transcript_source_unavailable'],
    ['read_failed', 'agent_error', 'transcript_read_failed'],
  ] as const)('preserves %s without mislabeling a read fault as unavailability', async (outcome, errorCode, error) => {
    const source = { kind: 'codexHome' as const, home: 'user' as const, slot: 'one' };
    validateExternalMachineSourceMock.mockResolvedValue({
      ok: true, source, transcriptMediaReadRoots: [],
      providerOps: { readAfterTranscript: async () => ({ outcome }) },
    });
    await expect(transcriptActionsModule.executeExternalSessionTranscriptReadAfterAction({
      machineId: 'machine-1', agentId: 'codex', remoteSessionId: 'remote-1', source, cursor: 'cursor-1',
    })).resolves.toEqual({ ok: false, errorCode, error });
  });

  it('retains the bounded cause when the direct transcript tail cannot advance', async () => {
    const source = { kind: 'codexHome' as const, home: 'user' as const, slot: 'one' };
    const diagnostics = [{ code: 'malformed_source_utf8', severity: 'required', count: 1, positions: [1258] }];
    validateExternalMachineSourceMock.mockResolvedValue({
      ok: true, source, transcriptMediaReadRoots: [],
      providerOps: { readAfterTranscript: async () => ({ outcome: 'read_failed', diagnostics }) },
    });
    await expect(transcriptActionsModule.executeExternalSessionTranscriptReadAfterAction({
      machineId: 'machine-1', agentId: 'codex', remoteSessionId: 'remote-1', source, cursor: 'cursor-1',
    })).resolves.toEqual({ ok: false, errorCode: 'agent_error', error: 'transcript_read_failed', diagnostics });
  });

  it('classifies a stalled advanced direct-session read as a gap with zero items', async () => {
    validateExternalMachineSourceMock.mockResolvedValue({
      ok: true,
      source: { kind: 'codexHome', home: 'user', slot: 'one' },
      providerOps: {
        readAfterTranscript: async () => ({
          outcome: 'advanced',
          items: [{
            id: 'stalled-item',
            createdAtMs: 2,
            raw: {
              role: 'agent',
              content: {
                type: 'acp',
                agentId: 'codex',
                data: { type: 'message', message: 'stalled' },
              },
            },
          }],
          nextCursor: 'cursor-1',
          boundary: 'stalled-item',
          hasMore: false,
        }),
      },
      transcriptMediaReadRoots: [],
    });

    await expect(
      transcriptActionsModule.executeExternalSessionTranscriptReadAfterAction({
        machineId: 'machine-1',
        agentId: 'codex',
        remoteSessionId: 'remote-1',
        source: { kind: 'codexHome', home: 'user', slot: 'one' },
        cursor: 'cursor-1',
      }),
    ).resolves.toEqual({
      ok: true,
      items: [],
      nextCursor: null,
      truncated: true,
      transientMediaReadFiles: [],
    });
  });

  it('classifies an advanced secure-refresh result without cursor progress as a gap with zero items', async () => {
    const binding = {
      v: 1 as const,
      machineId: 'machine-1',
      sessionId: 'sess-1',
      link: { generation: 'link-1', remoteSessionId: 'remote-1' },
      source: {
        qualifiedIdentity: {
          v: 1 as const,
          agent: { pluginId: 'happier.claude', localId: 'claude' },
          source: { kind: 'claudeConfig', contractVersion: 1 as const },
        },
        generation: 'source-1',
      },
      sourceCustody: { kind: 'development', registeredRootId: 'source-root-1' },
      cursorIdentity: secureRefreshCursorIdentity,
    };
    resolveTranscriptRefreshBindingMock.mockResolvedValue(binding);
    readStoredCredentialsMock.mockResolvedValue({ token: 'token', encryption: null });
    loadLinkedExternalSessionMock.mockResolvedValue({
      ok: true,
      session: {
        agentId: 'claude',
        source: { kind: 'claudeConfig', homeDir: '/tmp' },
        remoteSessionId: 'remote-1',
      },
    });
    resolveExternalSessionSurfaceOpsMock.mockResolvedValue({
      readAfterTranscript: async () => ({
        outcome: 'advanced',
        items: [{
          id: 'replayed-item',
          createdAtMs: 2,
          raw: {
            role: 'agent',
            content: {
              type: 'acp',
              agentId: 'claude',
              data: { type: 'message', message: 'replayed' },
            },
          },
        }],
        nextCursor: secureRefreshCursor,
        boundary: 'replayed-item',
      }),
    });

    await expect(transcriptActionsModule.executeExternalSessionTranscriptReadAfterAction({
      v: 1,
      binding,
      cursor: secureRefreshCursor,
    }, secureRefreshContext)).resolves.toEqual({
      v: 1,
      binding,
      result: { outcome: 'gap_or_cursor_expired' },
    });
  });

  it('returns a gap without reading any items when only the cursor binding is stale', async () => {
    const binding = {
      v: 1 as const,
      machineId: 'machine-1',
      sessionId: 'sess-1',
      link: { generation: 'link-old', remoteSessionId: 'remote-1' },
      source: {
        qualifiedIdentity: {
          v: 1 as const,
          agent: { pluginId: 'happier.claude', localId: 'claude' },
          source: { kind: 'claudeConfig', contractVersion: 1 as const },
        },
        generation: 'source-1',
      },
      sourceCustody: { kind: 'development', registeredRootId: 'source-root-1' },
      cursorIdentity: secureRefreshCursorIdentity,
    };
    resolveTranscriptRefreshBindingMock.mockResolvedValue({
      ...binding,
      cursorIdentity: `external_session_cursor_binding_v1:${'b'.repeat(64)}`,
    });

    await expect(transcriptActionsModule.executeExternalSessionTranscriptReadAfterAction({
      v: 1,
      binding,
      cursor: secureRefreshCursor,
    }, secureRefreshContext)).resolves.toEqual({
      v: 1,
      binding,
      result: { outcome: 'gap_or_cursor_expired' },
    });
    expect(resolveExternalSessionSurfaceOpsMock).not.toHaveBeenCalled();
  });

  it('finishes an admitted read under its captured binding and refuses a subsequent request after authority changes', async () => {
    const binding = {
      v: 1 as const,
      machineId: 'machine-1',
      sessionId: 'sess-1',
      link: { generation: 'link-1', remoteSessionId: 'remote-1' },
      source: {
        qualifiedIdentity: {
          v: 1 as const,
          agent: { pluginId: 'happier.claude', localId: 'claude' },
          source: { kind: 'claudeConfig', contractVersion: 1 as const },
        },
        generation: 'source-1',
      },
      sourceCustody: { kind: 'development', registeredRootId: 'source-root-1' },
      cursorIdentity: secureRefreshCursorIdentity,
    };
    resolveTranscriptRefreshBindingMock.mockResolvedValue(binding);
    readStoredCredentialsMock.mockResolvedValue({ token: 'token', encryption: null });
    loadLinkedExternalSessionMock.mockResolvedValue({
      ok: true,
      session: {
        agentId: 'claude',
        source: { kind: 'claudeConfig', homeDir: '/tmp' },
        remoteSessionId: 'remote-1',
      },
    });
    resolveExternalSessionSurfaceOpsMock.mockResolvedValue({
      readAfterTranscript: async () => {
        resolveTranscriptRefreshBindingMock.mockResolvedValue(null);
        readStoredCredentialsMock.mockResolvedValue(null);
        return {
        outcome: 'advanced',
        items: [{
          id: 'item-from-retired-generation',
          createdAtMs: 2,
          raw: {
            role: 'agent',
            content: {
              type: 'acp',
              agentId: 'claude',
              data: { type: 'message', message: 'retired generation' },
            },
          },
        }],
        nextCursor: 'happier_external_cursor_v1:Y3Vyc29yLTI',
        boundary: 'item-from-retired-generation',
        hasMore: false,
        };
      },
    });

    await expect(transcriptActionsModule.executeExternalSessionTranscriptReadAfterAction({
      v: 1,
      binding,
      cursor: secureRefreshCursor,
    }, secureRefreshContext)).resolves.toEqual({
      v: 1,
      binding,
      result: expect.objectContaining({
        outcome: 'advanced',
        nextCursor: 'happier_external_cursor_v1:Y3Vyc29yLTI',
        items: [expect.objectContaining({ id: 'item-from-retired-generation' })],
      }),
    });
    expect(resolveTranscriptRefreshBindingMock).toHaveBeenCalledTimes(1);
    await expect(transcriptActionsModule.executeExternalSessionTranscriptReadAfterAction({
      v: 1,
      binding,
      cursor: secureRefreshCursor,
    }, secureRefreshContext)).resolves.toEqual({
      v: 1,
      binding,
      result: { outcome: 'source_unavailable' },
    });
  });

  it('keeps direct-session media browsing transient with scoped read files only', async () => {
    const sourceDirectory = await mkdtemp(join(tmpdir(), 'happier-transient-media-source-'));
    const verifiedDirectory = await mkdtemp(join(tmpdir(), 'happier-transient-media-verified-'));
    const outsideDirectory = await mkdtemp(join(tmpdir(), 'happier-transient-media-outside-'));
    const sourceDirectoryMediaPath = join(sourceDirectory, '.opencode', 'media', 'source-directory-owned.png');
    const providerMediaPath = join(verifiedDirectory, '.opencode', 'media', 'provider-owned.png');
    const sensitiveMediaPath = join(outsideDirectory, 'sensitive.png');
    await mkdir(join(sourceDirectory, '.opencode', 'media'), { recursive: true });
    await mkdir(join(verifiedDirectory, '.opencode', 'media'), { recursive: true });
    await writeFile(sourceDirectoryMediaPath, 'source-directory-media');
    await writeFile(providerMediaPath, 'provider-media');
    await writeFile(sensitiveMediaPath, 'sensitive-media');
    const providerOps = {
      pageTranscript: async () => ({
        items: [
          {
            id: 'direct-item-1',
            localId: 'direct-item-1',
            createdAtMs: 123,
            raw: {
              role: 'agent',
              content: { type: 'output', data: { type: 'message', message: 'preview only' } },
              meta: {
                happier: {
                  kind: 'session_media.v1',
                  payload: {
                    media: [{
                      id: 'provider-media-1',
                      role: 'output',
                      category: 'generated',
                      mediaKind: 'image',
                      mimeType: 'image/png',
                      name: 'provider-owned.png',
                      path: providerMediaPath,
                      sizeBytes: 12,
                      origin: { source: 'provider-generated' },
                    }, {
                      id: 'provider-media-source-directory',
                      role: 'output',
                      category: 'generated',
                      mediaKind: 'image',
                      mimeType: 'image/png',
                      name: 'source-directory-owned.png',
                      path: sourceDirectoryMediaPath,
                      sizeBytes: 12,
                      origin: { source: 'provider-generated' },
                    }, {
                      id: 'provider-media-2',
                      role: 'output',
                      category: 'generated',
                      mediaKind: 'image',
                      mimeType: 'image/png',
                      name: 'sensitive.png',
                      path: sensitiveMediaPath,
                      sizeBytes: 12,
                      origin: { source: 'provider-generated' },
                    }],
                  },
                },
              },
            },
          },
        ],
        nextCursor: null,
        tailCursor: null,
        hasMore: false,
      }),
    };
    validateExternalMachineSourceMock.mockResolvedValue({
      ok: true,
      source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4096', directory: sourceDirectory },
      providerOps,
      transcriptMediaReadRoots: [verifiedDirectory],
    });
    resolveExternalSessionSurfaceOpsMock.mockRejectedValue(
      new Error('direct current-global transcript reads must reuse validated operations'),
    );

    try {
      const { executeExternalSessionTranscriptPageAction } = transcriptActionsModule;
      const response = await executeExternalSessionTranscriptPageAction({
        machineId: 'machine-1',
        agentId: 'opencode',
        remoteSessionId: 'provider-session-1',
        source: { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4096', directory: sourceDirectory },
        direction: 'older',
      });

      expect(response.ok).toBe(true);
      if (!response.ok) throw new Error('expected transcript page to succeed');
      expect(JSON.stringify(response.items)).toContain(providerMediaPath);
      expect(JSON.stringify(response.items)).toContain(sourceDirectoryMediaPath);
      expect(JSON.stringify(response.items)).toContain(sensitiveMediaPath);
      expect(JSON.stringify(response.items)).not.toContain('.happier/uploads/generated');
      expect((response as { transientMediaReadFiles?: readonly string[] }).transientMediaReadFiles).toEqual([
        providerMediaPath,
      ]);
      expect(resolveExternalSessionSurfaceOpsMock).not.toHaveBeenCalled();
    } finally {
      await rm(sourceDirectory, { recursive: true, force: true });
      await rm(verifiedDirectory, { recursive: true, force: true });
      await rm(outsideDirectory, { recursive: true, force: true });
    }
  });
});
