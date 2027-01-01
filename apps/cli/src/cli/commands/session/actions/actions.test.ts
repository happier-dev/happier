import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { publishAccountActionSettings } from '@/testkit/accountActionSettings';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import type {
  CliServerFeaturesSnapshot,
  FetchServerFeaturesSnapshotParams,
} from '@/features/serverFeaturesClient';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import { handleSessionCommand } from '../handleSessionCommand';

const {
  bootstrapAccountSettingsContext,
  createCliActionExecutor,
  execute,
  fetchServerFeaturesSnapshot,
  resolveSessionTransportContext,
} = vi.hoisted(() => {
  const resolveSessionTransportContext = vi.fn();
  const execute = vi.fn();
  const createCliActionExecutor = vi.fn(() => ({ execute }));
  const bootstrapAccountSettingsContext = vi.fn(async () => ({
    source: 'network' as const,
    settings: { schemaVersion: 6 },
    settingsVersion: 1,
    loadedAtMs: Date.now(),
    settingsSecretsReadKeys: [],
    whenRefreshed: null,
  }));
  const fetchServerFeaturesSnapshot = vi.fn<
    (params: FetchServerFeaturesSnapshotParams) => Promise<CliServerFeaturesSnapshot>
  >(async () => ({
    status: 'unsupported' as const,
    reason: 'endpoint_missing' as const,
  }));
  return {
    bootstrapAccountSettingsContext,
    createCliActionExecutor,
    execute,
    fetchServerFeaturesSnapshot,
    resolveSessionTransportContext,
  };
});

function mockBootstrapWithCliDisabledReviewStart(): void {
  bootstrapAccountSettingsContext.mockImplementationOnce(async () => {
    publishAccountActionSettings('token_test', {
      v: 1,
      actions: {
        'review.start': {
          disabledSurfaces: ['cli'],
        },
      },
    });
    return {
      source: 'network' as const,
      settings: {
        schemaVersion: 6,
        actionsSettingsV1: {
          v: 1,
          actions: {
            'review.start': {
              disabledSurfaces: ['cli'],
            },
          },
        },
      },
      settingsVersion: 1,
      loadedAtMs: Date.now(),
      settingsSecretsReadKeys: [],
      whenRefreshed: null,
    };
  });
}

vi.mock('@/session/services/resolveSessionTransportContext', () => ({
  resolveSessionTransportContext,
}));

vi.mock('@/session/actions/createCliActionExecutorFromCredentials', () => ({
  createCliActionExecutorFromCredentials: createCliActionExecutor,
}));

vi.mock('@/settings/accountSettings/bootstrapAccountSettingsContext', () => ({
  bootstrapAccountSettingsContext,
}));

vi.mock('@/features/serverFeaturesClient', () => ({
  fetchServerFeaturesSnapshot,
}));

describe('happier session actions (unit)', () => {
  beforeEach(() => {
    resetActiveAccountSettingsSnapshotForTests();
    resolveSessionTransportContext.mockReset();
    execute.mockReset();
    createCliActionExecutor.mockClear();
    bootstrapAccountSettingsContext.mockClear();
    fetchServerFeaturesSnapshot.mockReset();
    fetchServerFeaturesSnapshot.mockResolvedValue({
      status: 'unsupported',
      reason: 'endpoint_missing',
    });
  });

  it('binds current Session resolution to the selected Home feature projection', async () => {
    const serverFeaturesSnapshot = {
      status: 'ready' as const,
      features: FeaturesResponseSchema.parse({
        features: {
          sessions: { enabled: true },
        },
        capabilities: {},
      }),
    };
    fetchServerFeaturesSnapshot.mockResolvedValueOnce(serverFeaturesSnapshot);
    resolveSessionTransportContext.mockResolvedValueOnce({
      ok: true,
      sessionId: 'team-session',
      rawSession: { id: 'team-session', metadata: {} },
      ctx: null,
      accountEncryptionCurrentness: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
      mode: 'plain' as const,
    });
    execute.mockResolvedValueOnce({ ok: true, result: { status: 'idle' } });

    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['actions', 'execute', 'team-session', 'session.status.get', '--json'], {
        readCredentialsFn: async () => ({ token: 'token_test', encryption: null }),
      });

      expect(fetchServerFeaturesSnapshot).toHaveBeenCalledWith(expect.objectContaining({
        token: 'token_test',
        serverUrl: expect.any(String),
      }));
      const boundServerUrl = fetchServerFeaturesSnapshot.mock.calls[0]?.[0].serverUrl;
      expect(resolveSessionTransportContext).toHaveBeenCalledWith(expect.objectContaining({
        idOrPrefix: 'team-session',
        serverFeaturesSnapshot,
      }));
      expect(createCliActionExecutor).toHaveBeenCalledWith(expect.objectContaining({
        serverApiUrl: boundServerUrl,
        serverId: expect.any(String),
      }));
    } finally {
      output.restore();
    }
  });

  it('prints a JSON envelope for actions execute', async () => {
    resolveSessionTransportContext.mockResolvedValueOnce({
      ok: true,
      sessionId: 'sess-1',
      rawSession: {
        id: 'sess-1',
        metadata: {},
      },
      ctx: null,
      accountEncryptionCurrentness: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
      mode: 'plain' as const,
    });
    execute.mockResolvedValueOnce({ ok: true, result: { started: true } });

    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['actions', 'execute', 'sess-1', 'review.start', '--input-json', '{"instructions":"Review."}', '--action-request-id', 'attempt-1', '--resume-action-request', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
        }),
      });
      const parsed = output.json();
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('session_actions_execute');
      expect(parsed.data).toEqual({
        sessionId: 'sess-1',
        actionId: 'review.start',
        result: { started: true },
      });
      expect(execute).toHaveBeenCalledWith(
        'review.start',
        { instructions: 'Review.', sessionId: 'sess-1' },
        {
          defaultSessionId: 'sess-1',
          surface: 'cli',
          actionRequestId: 'attempt-1',
          resumeActionRequest: true,
          serverId: expect.any(String),
        },
      );
    } finally {
      output.restore();
    }
  });

  it('uses the Protocol request-id grammar for Session Action correlation ids', async () => {
    resolveSessionTransportContext.mockResolvedValueOnce({
      ok: true,
      sessionId: 'sess-1',
      rawSession: { id: 'sess-1', metadata: {} },
      ctx: null,
      accountEncryptionCurrentness: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
      mode: 'plain' as const,
    });
    execute.mockResolvedValueOnce({ ok: true, result: { started: true } });

    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand([
        'actions',
        'execute',
        'sess-1',
        'review.start',
        '--input-json',
        '{"instructions":"Review."}',
        '--action-request-id',
        'corrélation-☃',
        '--json',
      ], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
        }),
      });

      expect(execute).toHaveBeenCalledWith(
        'review.start',
        { instructions: 'Review.', sessionId: 'sess-1' },
        expect.objectContaining({ actionRequestId: 'corrélation-☃' }),
      );
      expect(output.json()).toMatchObject({ ok: true });
    } finally {
      output.restore();
    }
  });

  it('rejects a Session Action request id beyond the Protocol-owned limit before transport resolution', async () => {
    await expect(handleSessionCommand([
      'actions',
      'execute',
      'sess-1',
      'review.start',
      '--action-request-id',
      'x'.repeat(129),
    ], {
      readCredentialsFn: vi.fn(),
    })).rejects.toThrow('Invalid --action-request-id.');

    expect(resolveSessionTransportContext).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it('rejects Session Action request-id outer whitespace without normalizing the correlation identity', async () => {
    await expect(handleSessionCommand([
      'actions',
      'execute',
      'sess-1',
      'review.start',
      '--action-request-id',
      ' correlation ',
    ], {
      readCredentialsFn: vi.fn(),
    })).rejects.toThrow('Invalid --action-request-id.');

    expect(resolveSessionTransportContext).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it('preserves an inner {ok:false} domain result as opaque success data for actions execute', async () => {
    resolveSessionTransportContext.mockResolvedValueOnce({
      ok: true,
      sessionId: 'sess-1',
      rawSession: {
        id: 'sess-1',
        metadata: {},
      },
      ctx: null,
      accountEncryptionCurrentness: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
      mode: 'plain' as const,
    });
    execute.mockResolvedValueOnce({
      ok: true,
      result: {
        ok: false,
        errorCode: 'session_not_found',
        error: 'Session not found',
        candidates: ['sess-2'],
      },
    });

    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['actions', 'execute', 'sess-1', 'session.status.get', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
        }),
      });
      const parsed = output.json();
      expect(parsed).toEqual({
        v: 1,
        ok: true,
        kind: 'session_actions_execute',
        data: {
          sessionId: 'sess-1',
          actionId: 'session.status.get',
          result: {
            ok: false,
            errorCode: 'session_not_found',
            error: 'Session not found',
            candidates: ['sess-2'],
          },
        },
      });
    } finally {
      output.restore();
    }
  });

  it('preserves an inner {ok:true} domain result byte-shape for actions execute', async () => {
    resolveSessionTransportContext.mockResolvedValueOnce({
      ok: true,
      sessionId: 'sess-1',
      rawSession: {
        id: 'sess-1',
        metadata: {},
      },
      ctx: null,
      accountEncryptionCurrentness: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
      mode: 'plain' as const,
    });
    execute.mockResolvedValueOnce({
      ok: true,
      result: {
        ok: true,
        data: {
          started: true,
          runId: 'run-1',
        },
      },
    });

    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['actions', 'execute', 'sess-1', 'review.start', '--input-json', '{"instructions":"Review."}', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
        }),
      });
      expect(output.json()).toEqual({
        v: 1,
        ok: true,
        kind: 'session_actions_execute',
        data: {
          sessionId: 'sess-1',
          actionId: 'review.start',
          result: {
            ok: true,
            data: {
              started: true,
              runId: 'run-1',
            },
          },
        },
      });
    } finally {
      output.restore();
    }
  });

  it('uses only the outer Action transport failure to produce the CLI error envelope', async () => {
    resolveSessionTransportContext.mockResolvedValue({
      ok: true,
      sessionId: 'sess-1',
      rawSession: {
        id: 'sess-1',
        metadata: {},
      },
      ctx: null,
      accountEncryptionCurrentness: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
      mode: 'plain' as const,
    });
    execute.mockResolvedValue({
      ok: false,
      errorCode: 'session_not_found',
      error: 'Session not found',
      details: { candidates: ['sess-2'] },
    });

    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['actions', 'execute', 'sess-1', 'session.status.get', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
        }),
      });
      expect(output.json()).toEqual({
        v: 1,
        ok: false,
        kind: 'session_actions_execute',
        error: {
          code: 'session_not_found',
          message: 'Session not found',
          candidates: ['sess-2'],
          details: { candidates: ['sess-2'] },
        },
      });
      await expect(handleSessionCommand(['actions', 'execute', 'sess-1', 'session.status.get'], {
        readCredentialsFn: async () => ({ token: 'token_test',
          encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } }),
      })).rejects.toMatchObject({ message: 'Session not found' });
    } finally {
      output.restore();
    }
  });

  it('uses the resolved positional session id for action input sessionId', async () => {
    resolveSessionTransportContext.mockResolvedValueOnce({
      ok: true,
      sessionId: 'sess-1',
      rawSession: {
        id: 'sess-1',
        metadata: {},
      },
      ctx: null,
      accountEncryptionCurrentness: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
      mode: 'plain' as const,
    });
    execute.mockResolvedValueOnce({ ok: true, result: { ok: true } });

    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand([
        'actions',
        'execute',
        'sess-1',
        'session.terminalComposer.clear',
        '--input-json',
        '{"sessionId":"other-session","expectedStateAtMs":42}',
        '--json',
      ], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
        }),
      });
      const parsed = output.json();
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('session_actions_execute');
      expect(execute).toHaveBeenCalledWith(
        'session.terminalComposer.clear',
        { sessionId: 'sess-1', expectedStateAtMs: 42 },
        { defaultSessionId: 'sess-1', surface: 'cli', serverId: expect.any(String), actionRequestId: expect.any(String) },
      );
    } finally {
      output.restore();
    }
  });

  it.each([
    ['its own Machine and folder', {}, { machineId: 'machine-1', rootPath: '/work/app' }],
    ['no folder of its own on another Machine', { machineId: 'machine-2' }, { machineId: 'machine-2' }],
  ])('gives a code Action %s', async (_name, chosen, expected) => {
    resolveSessionTransportContext.mockResolvedValueOnce({
      ok: true,
      sessionId: 'sess-1',
      rawSession: { id: 'sess-1', encryptionMode: 'plain', metadata: JSON.stringify({ machineId: 'machine-1', path: '/work/app' }) },
      ctx: null,
      accountEncryptionCurrentness: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
      mode: 'plain' as const,
    });
    execute.mockResolvedValueOnce({ ok: true, result: { status: 'ok' } });
    const preview = { path: 'src/a.ts', languageId: 'typescript', operation: { kind: 'preview' } };
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['actions', 'execute', 'sess-1', 'code.format.apply',
        '--input-json', JSON.stringify({ ...preview, ...chosen }), '--json'], {
        readCredentialsFn: async () => ({ token: 'token_test', encryption: null }),
      });
      expect(execute.mock.calls[0]?.slice(0, 2)).toEqual(['code.format.apply', { ...preview, ...expected }]);
    } finally { output.restore(); }
  });

  it('does not inject the resolved positional session id into non-session-targeted action input', async () => {
    resolveSessionTransportContext.mockResolvedValueOnce({
      ok: true,
      sessionId: 'sess-1',
      rawSession: {
        id: 'sess-1',
        metadata: {},
      },
      ctx: null,
      accountEncryptionCurrentness: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
      mode: 'plain' as const,
    });
    execute.mockResolvedValueOnce({ ok: true, result: { sessions: [] } });

    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand([
        'actions',
        'execute',
        'sess-1',
        'session.list',
        '--input-json',
        '{"limit":10}',
        '--json',
      ], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
        }),
      });
      const parsed = output.json();
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('session_actions_execute');
      expect(execute).toHaveBeenCalledWith(
        'session.list',
        { limit: 10 },
        { defaultSessionId: 'sess-1', surface: 'cli', serverId: expect.any(String), actionRequestId: expect.any(String) },
      );
      expect(createCliActionExecutor).toHaveBeenCalledWith(expect.objectContaining({
        serverId: expect.any(String),
        serverApiUrl: expect.stringMatching(/^https?:\/\//),
      }));
    } finally {
      output.restore();
    }
  });

  it('loads account action settings before executing actions for authenticated users', async () => {
    mockBootstrapWithCliDisabledReviewStart();
    resolveSessionTransportContext.mockResolvedValueOnce({
      ok: true,
      sessionId: 'sess-1',
      rawSession: {
        id: 'sess-1',
        metadata: {},
      },
      ctx: null,
      accountEncryptionCurrentness: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
      mode: 'plain' as const,
    });
    createCliActionExecutor.mockImplementationOnce(() => {
      expect(getActiveAccountSettingsSnapshot()?.settings.actionsSettingsV1?.actions['review.start']?.disabledSurfaces).toContain('cli');
      return { execute };
    });
    execute.mockResolvedValueOnce({ ok: true, result: { started: true } });

    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['actions', 'execute', 'sess-1', 'review.start', '--input-json', '{"instructions":"Review."}', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
        }),
      });
      const parsed = output.json();
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('session_actions_execute');
      expect(bootstrapAccountSettingsContext).toHaveBeenCalledWith(expect.objectContaining({
        credentials: expect.objectContaining({ token: 'token_test' }),
        mode: 'blocking',
      }));
    } finally {
      output.restore();
    }
  });

  it('prints a JSON envelope for actions list', async () => {
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['actions', 'list', '--json'], {
        readCredentialsFn: async () => null,
      });
      const parsed = output.json();
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('session_actions_list');
      expect(Array.isArray(parsed.data?.actionSpecs)).toBe(true);
      expect(parsed.data.actionSpecs.length).toBeGreaterThan(0);
    } finally {
      output.restore();
    }
  });

  it('loads account action settings before listing actions for authenticated users', async () => {
    mockBootstrapWithCliDisabledReviewStart();
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['actions', 'list', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
        }),
      });
      const parsed = output.json();
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('session_actions_list');
      expect(parsed.data.actionSpecs.some((spec: { id: string }) => spec.id === 'review.start')).toBe(false);
      expect(bootstrapAccountSettingsContext).toHaveBeenCalledWith(expect.objectContaining({
        credentials: expect.objectContaining({ token: 'token_test' }),
        mode: 'blocking',
      }));
    } finally {
      output.restore();
    }
  });

  it('prints a JSON envelope for actions describe', async () => {
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['actions', 'describe', 'review.start', '--json'], {
        readCredentialsFn: async () => null,
      });
      const parsed = output.json();
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('session_actions_describe');
      expect(parsed.data?.actionSpec?.id).toBe('review.start');
      expect(parsed.data?.actionSpec?.surfaces).toBeTruthy();
    } finally {
      output.restore();
    }
  });

  it('returns a JSON error envelope when actions describe targets an Action the CLI does not offer', async () => {
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['actions', 'describe', 'screenCapture.start', '--json'], {
        readCredentialsFn: async () => null,
      });
      const parsed = output.json();
      expect(parsed.ok).toBe(false);
      expect(parsed.kind).toBe('session_actions_describe');
      expect(parsed.error?.code).toBe('unsupported');
    } finally {
      output.restore();
    }
  });

  it('filters disabled actions from actions list on the cli surface', async () => {
    publishAccountActionSettings('token_test', {
      v: 1,
      actions: {
        'review.start': {
          disabledSurfaces: ['cli'],
        },
      },
    });

    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['actions', 'list', '--json'], {
        readCredentialsFn: async () => null,
      });
      const parsed = output.json();
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('session_actions_list');
      expect(parsed.data.actionSpecs.some((spec: { id: string }) => spec.id === 'review.start')).toBe(false);
    } finally {
      resetActiveAccountSettingsSnapshotForTests();
      output.restore();
    }
  });

  it('returns a JSON error envelope when actions describe targets a cli-disabled action', async () => {
    publishAccountActionSettings('token_test', {
      v: 1,
      actions: {
        'review.start': {
          disabledSurfaces: ['cli'],
        },
      },
    });

    const { handleSessionCommand } = await import('../handleSessionCommand');

    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['actions', 'describe', 'review.start', '--json'], {
        readCredentialsFn: async () => null,
      });
      const parsed = output.json();
      expect(parsed.ok).toBe(false);
      expect(parsed.kind).toBe('session_actions_describe');
      expect(parsed.error?.code).toBe('unsupported');
    } finally {
      resetActiveAccountSettingsSnapshotForTests();
      output.restore();
    }
  });
});
