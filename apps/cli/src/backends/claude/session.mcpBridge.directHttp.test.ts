import { afterEach, describe, expect, it, vi } from 'vitest';

import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';

import type { EnhancedMode } from './loop';

// The loopback HTTP listener is the only boundary replaced here; the bridge, the
// command resolution and the Claude projection below it are real.
const HAPPIER_MCP_URL = 'http://127.0.0.1:41000';
vi.mock('@/mcp/startHappyServer', () => ({
  startHappyServer: vi.fn(async () => ({ url: HAPPIER_MCP_URL, toolNames: [], stop: vi.fn() })),
}));

import { Session } from './session';

function createSession(): Session {
  return new Session({
    client: {
      sessionId: 'session-test',
      rpcHandlerManager: { registerHandler: vi.fn(), invokeLocal: vi.fn(async () => ({})) },
      sendSessionEvent: vi.fn(),
      sendClaudeSessionMessage: vi.fn(),
      keepAlive: vi.fn(),
      getMetadataSnapshot: () => null,
      updateMetadata: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
    },
    path: '/tmp',
    logPath: '/tmp/log',
    sessionId: null,
    claudeArgs: [],
    messageQueue: new MessageQueue2<EnhancedMode>(() => 'mode'),
    onModeChange: () => {},
    hookSettingsPath: '/tmp/hooks.json',
  } as any);
}

describe('Session lazily created MCP bridge (HAPPIER_CLAUDE_MCP_DIRECT_HTTP)', () => {
  let envScope = createEnvKeyScope(['HAPPIER_CLAUDE_MCP_DIRECT_HTTP'] as const);

  afterEach(() => {
    envScope.restore();
    envScope = createEnvKeyScope(['HAPPIER_CLAUDE_MCP_DIRECT_HTTP'] as const);
    reloadConfiguration();
  });

  it('hands Claude the tools server as an HTTP URL when enabled', async () => {
    envScope.patch({ HAPPIER_CLAUDE_MCP_DIRECT_HTTP: '1' });
    reloadConfiguration();
    const session = createSession();

    try {
      const out = await session.getOrCreateHappierMcpBridge();
      const expected = { happier: { type: 'http', url: HAPPIER_MCP_URL } };
      expect(out.mcpServers).toEqual(expected);
      expect(JSON.parse(out.mcpConfigJson)).toEqual({ mcpServers: expected });
    } finally {
      session.cleanup();
    }
  });

  it('hands Claude the stdio bridge command by default', async () => {
    envScope.patch({ HAPPIER_CLAUDE_MCP_DIRECT_HTTP: undefined });
    reloadConfiguration();
    const session = createSession();

    try {
      const out = await session.getOrCreateHappierMcpBridge();
      const happier = JSON.parse(out.mcpConfigJson).mcpServers.happier;
      expect(happier.type).toBeUndefined();
      expect(happier.url).toBeUndefined();
      expect(typeof happier.command).toBe('string');
      expect(happier.args.slice(-2)).toEqual(['--url', HAPPIER_MCP_URL]);
    } finally {
      session.cleanup();
    }
  });
});
