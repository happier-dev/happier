import type {
  AgentAcpRuntimeOptions,
  AgentPreflightSessionControlsContributionV1,
  AgentSessionOpenRequest,
  AgentSessionRuntime,
  AgentSessionRuntimeContext,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { describe, expect, it, vi } from 'vitest';

import { buildCursorAcpArgs, openCursorAcpSession } from './connection.js';
import { CURSOR_PREFLIGHT_SESSION_CONTROLS } from '../preflight/models.js';

it('selects the Cursor sandbox independently of its approval arguments', () => {
  expect(buildCursorAcpArgs('safe-yolo', '', undefined, 'off')).toEqual(['--force', '--sandbox', 'disabled', 'acp']);
  expect(buildCursorAcpArgs('default', '', undefined, 'off')).toEqual(['--sandbox', 'disabled', 'acp']);
  expect(buildCursorAcpArgs('yolo', '', undefined, 'on')).toEqual(['--force', '--sandbox', 'enabled', 'acp']);
});

function createFixture(request: AgentSessionOpenRequest) {
  const composedSession: AgentSessionRuntime = {
    send: vi.fn(async () => ({ status: 'admitted' as const })),
    watch: () => ({ dispose: () => undefined }),
    dispose: vi.fn(),
  };
  const open = vi.fn(async (
    _request: AgentSessionOpenRequest,
    _options: AgentAcpRuntimeOptions,
  ) => composedSession);
  const daemonSettings = {
    get: vi.fn(async () => null),
  };
  const settings = {
    forScope: vi.fn(() => daemonSettings),
  };
  const context = {
    protocols: { acp: { open } },
    session: { id: request.sessionId, services: { subagents: { observe: vi.fn() } } },
    ui: { askQuestions: vi.fn(), confirm: vi.fn() },
    workState: { publisher: vi.fn(() => ({ publish: vi.fn() })) },
    services: {
      logger: { debug: vi.fn() },
      settings,
      sessions: {
        current: { media: { registerSourceRoot: vi.fn() } },
      },
    },
  } as unknown as AgentSessionRuntimeContext;
  return { composedSession, context, daemonSettings, settings, open };
}

describe('openCursorAcpSession', () => {
  it('lets a selected API key authenticate the vendor process without requesting stored CLI login', async () => {
    const request: AgentSessionOpenRequest = {
      kind: 'create',
      sessionId: 'host-session',
      cwd: '/tmp/cursor',
      launchEnvironment: { values: { CURSOR_API_KEY: 'synthetic-key' }, unset: ['CURSOR_AUTH_TOKEN'] },
    };
    const { composedSession, context, open } = createFixture(request);
    open.mockImplementation(async (launch, options) => {
      if (options.definition?.auth) throw new Error('Cursor rejected stored CLI login in API-key mode');
      expect(launch.launchEnvironment?.values.CURSOR_API_KEY).toBe('synthetic-key');
      return composedSession;
    });

    await expect(openCursorAcpSession(request, context)).resolves.toBeDefined();
  });

  it('uses canonical Cursor settings and preserves provider resume identity', async () => {
    const request: AgentSessionOpenRequest = {
      kind: 'resume',
      sessionId: 'host-session',
      providerSessionId: 'cursor-session',
      cwd: '/tmp/cursor',
      configuration: {
        mode: { value: null, updatedAtMs: 1 },
        model: { value: null, updatedAtMs: 1 },
        permissionIntent: { value: 'yolo', updatedAtMs: 1 },
        options: {},
      },
    };
    const { context, daemonSettings, settings, open } = createFixture(request);
    vi.mocked(daemonSettings.get).mockImplementation(async (id: string) => {
      if (id === 'cursorBinaryPath') return ' /opt/cursor-agent ';
      if (id === 'cursorAgentFallbackEnabled') return false;
      if (id === 'cursorApiEndpoint') return ' https://cursor.example.test ';
      return null;
    });

    await openCursorAcpSession(request, context);

    expect(settings.forScope).toHaveBeenCalledWith({ kind: 'daemon' });

    expect(open).toHaveBeenCalledWith(request, expect.objectContaining({
      definition: expect.objectContaining({ auth: { methodId: 'cursor_login' } }),
      transport: {
        kind: 'stdio',
        executable: { kind: 'systemTool', id: 'cursor-agent-no-fallback' },
        preferredPath: '/opt/cursor-agent',
        args: ['-e', 'https://cursor.example.test', '--force', 'acp'],
      },
    }));
  });

  it('keeps Cursor quirks on the public ACP definition hooks', async () => {
    const request: AgentSessionOpenRequest = {
      kind: 'create',
      sessionId: 'host-session',
      cwd: '/tmp/cursor',
    };
    const { composedSession, context, open } = createFixture(request);

    const session = await openCursorAcpSession(request, context);
    const options = open.mock.calls[0]?.[1];

    expect(session).not.toBe(composedSession);
    expect(options?.transport).toMatchObject({ args: ['acp'] });
    expect(options?.definition).toMatchObject({
      auth: { methodId: 'cursor_login' },
      parameterizedModelPicker: true,
      modelConfigOptionId: 'model',
      mcp: { policy: 'pass_through' },
    });
    expect(options?.definition?.toolNameResolver?.({
      toolName: 'other',
      input: { _toolName: 'createPlan' },
    })).toBe('ExitPlanMode');
    expect(options?.definition?.sanitizeToolUpdateContent?.({
      content: [{ type: 'diff', oldText: '--- a/file.ts\nold', newText: '+++ b/file.ts\nnew' }],
    })).toEqual({ content: [{ type: 'diff', oldText: 'old', newText: 'new' }] });
  });
});

it('uses the same credential choice when opening Cursor model and Session controls', () => {
  const catalogs: AgentPreflightSessionControlsContributionV1['catalogs'] = CURSOR_PREFLIGHT_SESSION_CONTROLS.catalogs;
  const select = catalogs?.kind === 'acp' ? catalogs.selectAuthentication : undefined;
  const probe = { accountSettings: null, environment: { CURSOR_API_KEY: true } };

  expect(select?.({ initializeResult: null, probe: { ...probe, nonblankEnvironment: { CURSOR_API_KEY: true } } })).toBeNull();
  expect(select?.({ initializeResult: null, probe: { ...probe, nonblankEnvironment: { CURSOR_API_KEY: false } } }))
    .toEqual({ methodId: 'cursor_login' });
});
