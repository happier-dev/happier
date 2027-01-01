import { withParsedAcpExtensionHandler } from '@/agent/acp/testkit/extensionHandlerHarness';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClientApp } from '@agentclientprotocol/sdk';
import type { AgentMessage } from '@/agent/core';

import { buildInitializeRequest } from '@/agent/acp/AcpBackend';
import { ProviderCliNotFoundError } from '@/runtime/managedTools/requireProviderCliCommand';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { createTempDirSync, removeTempDirSync } from '@/testkit/fs/tempDir';

import { buildCursorAcpBackendOptions, resolveCursorInitialAcpModeId } from './backend';
import { cursorTransport } from './transport';

const { requireProviderCliLaunchSpecOverride } = vi.hoisted(() => ({
  requireProviderCliLaunchSpecOverride: { current: null as ((...args: unknown[]) => never) | null },
}));

vi.mock('@/runtime/managedTools/requireProviderCliLaunchSpec', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/runtime/managedTools/requireProviderCliLaunchSpec')>();
  return {
    ...actual,
    requireProviderCliLaunchSpec: (...args: Parameters<typeof actual.requireProviderCliLaunchSpec>) => {
      if (requireProviderCliLaunchSpecOverride.current) {
        return requireProviderCliLaunchSpecOverride.current(...args);
      }
      return actual.requireProviderCliLaunchSpec(...args);
    },
  };
});

const envKeys = ['PATH', 'HAPPIER_CURSOR_PATH', 'HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED', 'HAPPIER_CURSOR_API_ENDPOINT'] as const;
const tempDirs = new Set<string>();
let envScope = createEnvKeyScope(envKeys);

function createFakeCursorAgent(): string {
  const dir = createTempDirSync('happier-cursor-backend-');
  tempDirs.add(dir);
  return writeExecutableShimSync({
    dir,
    fileName: process.platform === 'win32' ? 'cursor-agent.cmd' : 'cursor-agent',
    contents: process.platform === 'win32' ? '@echo off\r\necho ok\r\n' : '#!/bin/sh\necho ok\n',
  });
}

afterEach(() => {
  requireProviderCliLaunchSpecOverride.current = null;
  envScope.restore();
  envScope = createEnvKeyScope(envKeys);
  for (const dir of tempDirs) removeTempDirSync(dir);
  tempDirs.clear();
});

describe('buildCursorAcpBackendOptions', () => {
  it('authenticates ACP sessions with the Cursor login method advertised by the real CLI', () => {
    process.env.PATH = '';
    process.env.HAPPIER_CURSOR_PATH = createFakeCursorAgent();

    const options = buildCursorAcpBackendOptions({ cwd: '/tmp', env: {} });

    expect(options.authentication).toEqual({ kind: 'static', methodId: 'cursor_login' });
  });

  it('negotiates Cursor model parameters for every ACP session', () => {
    process.env.PATH = '';
    process.env.HAPPIER_CURSOR_PATH = createFakeCursorAgent();

    const options = buildCursorAcpBackendOptions({ cwd: '/tmp', env: {} });
    const request = buildInitializeRequest({
      clientName: 'happier',
      clientVersion: '0.0.0',
      initializeClientCapabilitiesMeta: options.initializeClientCapabilitiesMeta,
    });

    expect(request.clientCapabilities?._meta).toEqual({
      parameterizedModelPicker: true,
    });
  });

  it('passes a configured Cursor API endpoint before the ACP subcommand', () => {
    process.env.PATH = '';
    process.env.HAPPIER_CURSOR_PATH = createFakeCursorAgent();

    const options = buildCursorAcpBackendOptions({
      cwd: '/tmp',
      env: { HAPPIER_CURSOR_API_ENDPOINT: '  https://cursor.example.test  ' },
    });

    expect((options.args ?? []).slice(-3)).toEqual(['-e', 'https://cursor.example.test', 'acp']);
  });

  it('prefers accountSettings over options.env for Cursor launch env settings', () => {
    process.env.PATH = '';
    const envBinary = createFakeCursorAgent();
    const settingsBinary = createFakeCursorAgent();

    const options = buildCursorAcpBackendOptions({
      cwd: '/tmp',
      env: {
        HAPPIER_CURSOR_PATH: envBinary,
        HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: '1',
        HAPPIER_CURSOR_API_ENDPOINT: 'https://from-env.example.test',
        CUSTOM_PASSTHROUGH: 'preserved',
      },
      accountSettings: {
        cursorBinaryPath: `  ${settingsBinary}  `,
        cursorAgentFallbackEnabled: false,
        cursorApiEndpoint: '  https://from-settings.example.test  ',
      },
    });

    expect(options.command).toBe(settingsBinary);
    expect((options.args ?? []).slice(-3)).toEqual(['-e', 'https://from-settings.example.test', 'acp']);
    expect(options.env).toEqual({
      HAPPIER_CURSOR_PATH: settingsBinary,
      HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: '0',
      HAPPIER_CURSOR_API_ENDPOINT: 'https://from-settings.example.test',
      CUSTOM_PASSTHROUGH: 'preserved',
    });
  });

  it('lets accountSettings.cursorAgentFallbackEnabled: true override ambient 0 in options.env and process.env', () => {
    process.env.PATH = '';
    process.env.HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED = '0';
    const settingsBinary = createFakeCursorAgent();

    const options = buildCursorAcpBackendOptions({
      cwd: '/tmp',
      env: {
        HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: '0',
      },
      accountSettings: {
        cursorBinaryPath: settingsBinary,
        cursorAgentFallbackEnabled: true,
      },
    });

    expect(options.env).toEqual({
      HAPPIER_CURSOR_PATH: settingsBinary,
      HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: '1',
    });
  });

  it.each([undefined, null, '', '   '])('treats accountSettings.cursorAgentFallbackEnabled=%j as unset and preserves ambient 0', (rawValue) => {
    process.env.PATH = '';
    const settingsBinary = createFakeCursorAgent();

    const options = buildCursorAcpBackendOptions({
      cwd: '/tmp',
      env: {
        HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: '0',
      },
      accountSettings: {
        cursorBinaryPath: settingsBinary,
        cursorAgentFallbackEnabled: rawValue,
      },
    });

    expect(options.env).toEqual({
      HAPPIER_CURSOR_PATH: settingsBinary,
      HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: '0',
    });
  });

  it('throws a clear error mentioning accountSettings.cursorBinaryPath when that configured path is missing', () => {
    process.env.PATH = '';
    delete process.env.HAPPIER_CURSOR_PATH;
    const missingBinary = '/nonexistent/happier-cursor-test/cursor-agent';

    let thrown: unknown;
    try {
      buildCursorAcpBackendOptions({
        cwd: '/tmp',
        env: {},
        accountSettings: { cursorBinaryPath: `  ${missingBinary}  ` },
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).toBeInstanceOf(ProviderCliNotFoundError);
    expect((thrown as Error).message).toContain('accountSettings.cursorBinaryPath');
    expect((thrown as Error).message).toContain(missingBinary);
    expect((thrown as Error).cause).toBeInstanceOf(ProviderCliNotFoundError);
  });

  it('rethrows non-ProviderCliNotFoundError launch resolution errors untouched even when accountSettings.cursorBinaryPath is set', () => {
    const unexpectedError = new TypeError('unexpected launch resolution error');
    requireProviderCliLaunchSpecOverride.current = () => {
      throw unexpectedError;
    };

    let thrown: unknown;
    try {
      buildCursorAcpBackendOptions({
        cwd: '/tmp',
        env: {},
        accountSettings: { cursorBinaryPath: '/custom/cursor-agent' },
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBe(unexpectedError);
    expect(thrown).not.toBeInstanceOf(ProviderCliNotFoundError);
  });

  it('passes Cursor full-access permission modes as the ACP-honored force launch flag', () => {
    process.env.PATH = '';
    process.env.HAPPIER_CURSOR_PATH = createFakeCursorAgent();

    const yoloOptions = buildCursorAcpBackendOptions({
      cwd: '/tmp',
      env: { HAPPIER_CURSOR_API_ENDPOINT: 'https://cursor.example.test' },
      permissionMode: 'yolo',
    });
    const bypassOptions = buildCursorAcpBackendOptions({
      cwd: '/tmp',
      env: { HAPPIER_CURSOR_API_ENDPOINT: 'https://cursor.example.test' },
      permissionMode: 'bypassPermissions',
    });

    expect(yoloOptions.args).toEqual(['-e', 'https://cursor.example.test', '--force', 'acp']);
    expect(bypassOptions.args).toEqual(['-e', 'https://cursor.example.test', '--force', 'acp']);
  });

  it('passes safe-yolo and acceptEdits as force with Cursor sandbox enabled before the ACP subcommand', () => {
    process.env.PATH = '';
    process.env.HAPPIER_CURSOR_PATH = createFakeCursorAgent();

    for (const permissionMode of ['safe-yolo', 'acceptEdits'] as const) {
      const options = buildCursorAcpBackendOptions({
        cwd: '/tmp',
        env: { HAPPIER_CURSOR_API_ENDPOINT: 'https://cursor.example.test' },
        permissionMode,
      });

      expect(options.args).toEqual(['-e', 'https://cursor.example.test', '--force', '--sandbox', 'enabled', 'acp']);
    }
  });

  it('passes --trust for non-force permission modes only when trustWorkspace is enabled', () => {
    process.env.PATH = '';
    envScope.patch({ HAPPIER_CURSOR_API_ENDPOINT: undefined });
    process.env.HAPPIER_CURSOR_PATH = createFakeCursorAgent();

    for (const permissionMode of ['read-only', 'default', 'plan', undefined] as const) {
      const trusted = buildCursorAcpBackendOptions({
        cwd: '/tmp',
        env: {},
        permissionMode,
        trustWorkspace: true,
      });
      const omitted = buildCursorAcpBackendOptions({
        cwd: '/tmp',
        env: {},
        permissionMode,
      });
      const disabled = buildCursorAcpBackendOptions({
        cwd: '/tmp',
        env: {},
        permissionMode,
        trustWorkspace: false,
      });

      expect(trusted.args).toEqual(['--trust', 'acp']);
      expect(omitted.args).toEqual(['acp']);
      expect(disabled.args).toEqual(['acp']);
    }
  });

  it('does not add --trust when --force already implies workspace trust', () => {
    process.env.PATH = '';
    envScope.patch({ HAPPIER_CURSOR_API_ENDPOINT: undefined });
    process.env.HAPPIER_CURSOR_PATH = createFakeCursorAgent();

    for (const [permissionMode, expectedArgs] of [
      ['safe-yolo', ['--force', '--sandbox', 'enabled', 'acp']],
      ['acceptEdits', ['--force', '--sandbox', 'enabled', 'acp']],
      ['yolo', ['--force', 'acp']],
      ['bypassPermissions', ['--force', 'acp']],
    ] as const) {
      const options = buildCursorAcpBackendOptions({
        cwd: '/tmp',
        env: {},
        permissionMode,
        trustWorkspace: true,
      });

      expect(options.args).toEqual(expectedArgs);
    }
  });

  it('resolves initial ACP session mode ids only for restrictive permission modes', () => {
    expect(resolveCursorInitialAcpModeId('read-only')).toBe('ask');
    expect(resolveCursorInitialAcpModeId('plan')).toBe('plan');
    expect(resolveCursorInitialAcpModeId('default')).toBeNull();
    expect(resolveCursorInitialAcpModeId('safe-yolo')).toBeNull();
    expect(resolveCursorInitialAcpModeId('acceptEdits')).toBeNull();
    expect(resolveCursorInitialAcpModeId('yolo')).toBeNull();
    expect(resolveCursorInitialAcpModeId('bypassPermissions')).toBeNull();
    expect(resolveCursorInitialAcpModeId(undefined)).toBeNull();
  });

  it('does not synthesize tool-call timeouts for Cursor ACP turns', () => {
    expect(cursorTransport.getToolCallTimeout('tool-call-1', 'execute')).toBeNull();
  });

  it('relays generated-media extension messages through the provider backend event seam', async () => {
    process.env.PATH = '';
    process.env.HAPPIER_CURSOR_PATH = createFakeCursorAgent();
    const emitted: AgentMessage[] = [];
    const options = buildCursorAcpBackendOptions({
      cwd: '/tmp',
      env: {},
      permissionHandler: { async handleToolCall() { return { decision: 'approved' }; } },
    }, {
      emit: (message) => emitted.push(message),
    });
    const registration = options.extensionHandlers?.find(({ kind, method }) => (
      kind === 'request' && method === 'cursor/generate_image'
    ));
    if (!registration) throw new Error('missing Cursor generated-media request handler');
    let callback: ((context: Readonly<{ params: unknown; signal: AbortSignal }>) => unknown) | null = null;
    const app = {
      onRequest: (_method: string, parser: unknown, handler: typeof callback) => {
        callback = withParsedAcpExtensionHandler(parser, handler);
        return app;
      },
      onNotification: () => app,
    };
    registration.register(app as unknown as ClientApp, () => ({
      method: 'cursor/generate_image',
      sessionId: 'cursor-session-1',
      signal: new AbortController().signal,
      agentName: 'cursor',
    }));
    const invoke = callback as unknown as (context: Readonly<{ params: unknown; signal: AbortSignal }>) => Promise<unknown>;

    await invoke({
      params: { toolCallId: 'image-1', filePath: '/tmp/generated.png' },
      signal: new AbortController().signal,
    });

    expect(emitted).toMatchObject([{
      type: 'session-media',
      source: 'cursor-generate-image',
      media: [{ origin: { agentId: 'cursor', toolCallId: 'image-1' } }],
    }]);
  });
});
