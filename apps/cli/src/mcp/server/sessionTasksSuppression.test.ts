import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { accountSettingsParse } from '@happier-dev/protocol';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { resolveSessionNativeToolDescriptors } from '@/agent/tools/happierTools/resolveSessionNativeToolBridge';
import { createSessionMcpToolInventory } from './sessionMcpToolInventory';
import { createMcpActionSettingsProvider } from './createMcpActionEnablement';
import { agentHasNativeTaskWorkStateSource } from '@/agent/prompting/coding/providerPromptBehaviorRegistry';

async function listMcpToolsForAgent(agentId: string) {
  const sessionId = `tasks-suppression-${agentId}`;
  const metadata = createTestMetadata({ flavor: agentId, machineId: 'machine-1', path: '/repo' });
  const runtime = createHappierMcpServer({
    sessionId,
    rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' }),
    getServerBinding: () => ({ serverId: 'test-home', serverUrl: 'https://test-home.example.test' }),
    updateMetadata() {},
    getMetadataSnapshot: () => metadata,
    getBackendTarget: () => ({ kind: 'backend', backendId: agentId, sourceKind: 'built_in' }),
    getCurrentSessionLocation: () => ({ machineId: 'machine-1', path: '/repo' }),
  }, {
    accountSettings: accountSettingsParse({}),
    pluginToolCatalog: [],
  });
  const client = new Client({ name: 'tasks-suppression-test', version: '1' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  try {
    await runtime.mcp.connect(st);
    await client.connect(ct);
    const listed = await client.listTools();
    return {
      toolNames: listed.tools.map((tool) => tool.name),
      bytes: Buffer.byteLength(JSON.stringify(listed.tools)),
      runtimeToolNames: runtime.toolNames,
    };
  } finally {
    await client.close();
    await runtime.mcp.close();
  }
}

describe('session_tasks_set advertisement suppression for native-todo agents', () => {
  it('identifies agents with declared native todo/task work-state sources', () => {
    expect(agentHasNativeTaskWorkStateSource('claude')).toBe(true);
    expect(agentHasNativeTaskWorkStateSource('codex')).toBe(true);
    expect(agentHasNativeTaskWorkStateSource('grok')).toBe(false);
    expect(agentHasNativeTaskWorkStateSource(null)).toBe(false);
    expect(agentHasNativeTaskWorkStateSource(undefined)).toBe(false);
  });

  it('omits session_tasks_set on Claude MCP tools/list while keeping session_message_send and keeping session_tasks_set on Grok', async () => {
    const claude = await listMcpToolsForAgent('claude');
    const grok = await listMcpToolsForAgent('grok');

    expect(claude.toolNames).not.toContain('session_tasks_set');
    expect(claude.runtimeToolNames).not.toContain('session_tasks_set');
    expect(claude.toolNames).toContain('session_message_send');
    expect(grok.toolNames).toContain('session_tasks_set');
    expect(grok.runtimeToolNames).toContain('session_tasks_set');
    expect(grok.toolNames).toContain('session_message_send');
    expect(claude.toolNames).toHaveLength(grok.toolNames.length - 1);
    expect(claude.bytes).toBeLessThan(grok.bytes);
  });

  it('omits session_tasks_set in createSessionMcpToolInventory for Claude and keeps it for Grok', () => {
    const makeInventory = (agentId: string) => {
      const metadata = createTestMetadata({ flavor: agentId, machineId: 'machine-1', path: '/repo' });
      const readInventory = createSessionMcpToolInventory({
        client: {
          sessionId: `inv-${agentId}`,
          rpcHandlerManager: new RpcHandlerManager({ scopePrefix: `inv-${agentId}`, encryptionMode: 'plain' }),
          getServerBinding: () => ({ serverId: 'test-home', serverUrl: 'https://test-home.example.test' }),
          updateMetadata() {},
          getMetadataSnapshot: () => metadata,
          getBackendTarget: () => ({ kind: 'backend', backendId: agentId, sourceKind: 'built_in' }),
          getCurrentSessionLocation: () => ({ machineId: 'machine-1', path: '/repo' }),
        },
        actionSettingsProvider: createMcpActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
        hasAuthenticatedRuntime: false,
      });
      try {
        return readInventory([]).tools.map((tool) => tool.name);
      } finally {
        readInventory.dispose();
      }
    };

    const claudeTools = makeInventory('claude');
    const grokTools = makeInventory('grok');
    expect(claudeTools).not.toContain('session_tasks_set');
    expect(claudeTools).toContain('session_message_send');
    expect(grokTools).toContain('session_tasks_set');
  });

  it('omits session_tasks_set in resolveSessionNativeToolDescriptors when agentId has native todos', () => {
    const claudeNative = resolveSessionNativeToolDescriptors({
      accountSettings: {},
      sessionId: 'cost-session',
      agentId: 'claude',
      memoryRecallGuidanceEnabled: false,
      sessionMemoryEnabled: true,
      isServerFeatureEnabled: () => true,
      pluginToolCatalog: [],
    });
    const grokNative = resolveSessionNativeToolDescriptors({
      accountSettings: {},
      sessionId: 'cost-session',
      agentId: 'grok',
      memoryRecallGuidanceEnabled: false,
      sessionMemoryEnabled: true,
      isServerFeatureEnabled: () => true,
      pluginToolCatalog: [],
    });

    const claudeNames = claudeNative.map((tool) => tool.name);
    const grokNames = grokNative.map((tool) => tool.name);
    expect(claudeNames).toContain('session_message_send');
    expect(claudeNames).not.toContain('session_tasks_set');
    expect(grokNames).toContain('session_tasks_set');
    expect(claudeNames).toEqual(grokNames.filter(name => name !== 'session_tasks_set'));
  });
});
