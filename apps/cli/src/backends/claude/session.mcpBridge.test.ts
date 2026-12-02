import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SessionClientPort } from '@/api/session/sessionClientPort';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { reloadConfiguration } from '@/configuration';
import { managedMcpDirectEndpoint } from '@/mcp/servers/managedMcpDirectEndpoint';
import { createEnvKeyScope } from '@/testkit/env/envScope';

import type { EnhancedMode } from './loop';

const createHappierMcpBridgeSpy = vi.fn(async (..._args: unknown[]) => ({
  happierMcpServer: { url: 'http://127.0.0.1:0', stop: vi.fn() },
  mcpServers: { happier: { command: 'from_create' } },
}));
vi.mock('@/agent/runtime/createHappierMcpBridge', () => ({
  createHappierMcpBridge: (...args: unknown[]) => createHappierMcpBridgeSpy(...args),
}));

import { Session } from './session';

function createSessionClientStub(overrides?: Partial<SessionClientPort>): SessionClientPort {
  return {
    sessionId: 'session-test',
    rpcHandlerManager: {
      registerHandler: vi.fn(),
      invokeLocal: vi.fn(async () => ({})),
    },
    sendSessionEvent: vi.fn(),
    sendClaudeSessionMessage: vi.fn(),
    sendAgentMessage: vi.fn(),
    sendAgentMessageCommitted: vi.fn(async () => {}),
    keepAlive: vi.fn(),
    getMetadataSnapshot: () => null,
    waitForMetadataUpdate: vi.fn(async () => false),
    waitForPendingEligibilityUpdate: vi.fn(async () => false),
    popPendingMessage: vi.fn(async () => false),
    peekPendingMessageQueueV2Count: vi.fn(async () => 0),
    discardPendingMessageQueueV2All: vi.fn(async () => 0),
    discardCommittedMessageLocalIds: vi.fn(async () => 0),
    updateMetadata: vi.fn(),
    updateAgentStateRequestSettlement: vi.fn(async () => {}),
      updateAgentState: vi.fn(),
    sendSessionDeath: vi.fn(),
    flush: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    on: vi.fn(),
    off: vi.fn(),
    ...overrides,
  };
}

describe('Session (MCP bridge)', () => {
  it('passes the current account settings to the lazily created MCP bridge', async () => {
    const client = createSessionClientStub();
    const accountSettings = {
      actionsSettingsV1: {
        v: 1,
        actions: {
          'session.list': { disabledSurfaces: [] },
        },
      },
    } as any;
    const session = new Session({
      client,
      accountSettings,
      path: '/tmp',
      logPath: '/tmp/log',
      sessionId: null,
      claudeArgs: [],
      messageQueue: new MessageQueue2<EnhancedMode>(() => 'mode'),
      onModeChange: () => {},
      hookSettingsPath: '/tmp/hooks.json',
    } as any);

    try {
      await session.getOrCreateHappierMcpBridge();
      expect(createHappierMcpBridgeSpy).toHaveBeenCalledWith(client, expect.objectContaining({
        accountSettings,
      }));
    } finally {
      session.cleanup();
    }
  });

  it('uses a precomputed MCP bridge when provided', async () => {
    const client = createSessionClientStub();
    const session = new Session({
      client,
      path: '/tmp',
      logPath: '/tmp/log',
      sessionId: null,
      claudeArgs: [],
      messageQueue: new MessageQueue2<EnhancedMode>(() => 'mode'),
      onModeChange: () => {},
      hookSettingsPath: '/tmp/hooks.json',
      precomputedMcpBridge: {
        mcpServers: { happier: { command: 'precomputed' }, extra: { command: 'extra' } },
        stop: vi.fn(),
      },
    } as any);

    try {
      const out = await session.getOrCreateHappierMcpBridge();
      expect(out.mcpServers).toEqual({ happier: { command: 'precomputed' }, extra: { command: 'extra' } });
    } finally {
      session.cleanup();
    }
  });

  describe('direct HTTP delivery (HAPPIER_CLAUDE_MCP_DIRECT_HTTP)', () => {
    let envScope = createEnvKeyScope(['HAPPIER_CLAUDE_MCP_DIRECT_HTTP'] as const);

    afterEach(() => {
      envScope.restore();
      envScope = createEnvKeyScope(['HAPPIER_CLAUDE_MCP_DIRECT_HTTP'] as const);
      reloadConfiguration();
    });

    const precomputedMcpBridge = () => ({
      mcpServers: {
        happier: {
          command: 'bridge',
          args: ['--url', 'http://127.0.0.1:41000/'],
          [managedMcpDirectEndpoint]: { transport: 'http' as const, url: 'http://127.0.0.1:41000/' },
        },
        extra: { command: 'extra' },
      },
      stop: vi.fn(),
    });

    const createSession = (overrides: Record<string, unknown> = {}) => new Session({
      client: createSessionClientStub(),
      path: '/tmp',
      logPath: '/tmp/log',
      sessionId: null,
      claudeArgs: [],
      messageQueue: new MessageQueue2<EnhancedMode>(() => 'mode'),
      onModeChange: () => {},
      hookSettingsPath: '/tmp/hooks.json',
      ...overrides,
    } as any);

    it('hands Claude the HTTP endpoint instead of the stdio bridge when enabled', async () => {
      envScope.patch({ HAPPIER_CLAUDE_MCP_DIRECT_HTTP: '1' });
      reloadConfiguration();
      const session = createSession({ precomputedMcpBridge: precomputedMcpBridge() });

      try {
        const out = await session.getOrCreateHappierMcpBridge();
        const expected = {
          happier: { type: 'http', url: 'http://127.0.0.1:41000/' },
          extra: { command: 'extra' },
        };
        expect(out.mcpServers).toEqual(expected);
        expect(JSON.parse(out.mcpConfigJson)).toEqual({ mcpServers: expected });
      } finally {
        session.cleanup();
      }
    });

    it('keeps the stdio bridge by default', async () => {
      envScope.patch({ HAPPIER_CLAUDE_MCP_DIRECT_HTTP: undefined });
      reloadConfiguration();
      const session = createSession({ precomputedMcpBridge: precomputedMcpBridge() });

      try {
        const out = await session.getOrCreateHappierMcpBridge();
        expect(JSON.parse(out.mcpConfigJson)).toEqual({
          mcpServers: {
            happier: { command: 'bridge', args: ['--url', 'http://127.0.0.1:41000/'] },
            extra: { command: 'extra' },
          },
        });
      } finally {
        session.cleanup();
      }
    });

    it('asks the lazily created bridge to publish its endpoint only when enabled', async () => {
      envScope.patch({ HAPPIER_CLAUDE_MCP_DIRECT_HTTP: 'true' });
      reloadConfiguration();
      const enabled = createSession();
      try {
        await enabled.getOrCreateHappierMcpBridge();
        expect(createHappierMcpBridgeSpy.mock.calls.at(-1)?.[1]).toEqual(expect.objectContaining({ advertiseDirectEndpoint: true }));
      } finally {
        enabled.cleanup();
      }

      envScope.patch({ HAPPIER_CLAUDE_MCP_DIRECT_HTTP: undefined });
      reloadConfiguration();
      const disabled = createSession();
      try {
        await disabled.getOrCreateHappierMcpBridge();
        expect(createHappierMcpBridgeSpy.mock.calls.at(-1)?.[1]).toEqual(expect.objectContaining({ advertiseDirectEndpoint: false }));
      } finally {
        disabled.cleanup();
      }
    });
  });

  it('exposes the last Claude session permission mode to the MCP bridge', async () => {
    const client = createSessionClientStub();
    const session = new Session({
      client,
      path: '/tmp',
      logPath: '/tmp/log',
      sessionId: null,
      claudeArgs: [],
      messageQueue: new MessageQueue2<EnhancedMode>(() => 'mode'),
      onModeChange: () => {},
      hookSettingsPath: '/tmp/hooks.json',
    } as any);

    try {
      session.setLastPermissionMode('bypassPermissions');
      await session.getOrCreateHappierMcpBridge();
      const bridgeSession = createHappierMcpBridgeSpy.mock.calls.at(-1)?.[0] as any;
      expect(bridgeSession?.getPermissionMode?.()).toBe('yolo');
    } finally {
      session.cleanup();
    }
  });
});
