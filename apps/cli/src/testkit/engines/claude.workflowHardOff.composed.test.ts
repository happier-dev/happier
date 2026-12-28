import { randomUUID } from 'node:crypto';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { CallToolResultSchema } from '@modelcontextprotocol/core';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { expect, it, vi } from 'vitest';

import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { withClaudeEngine } from './claude';
import { openSession } from './host';

it('tells the Agent why its Home refuses to start a Workflow', () => withClaudeEngine(async engine => {
  const session = createMutableApiSessionClientFixture({ sessionId: 'engine-session', metadata: createTestMetadata(), overrides: {
    getServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated',
      features: FeaturesResponseSchema.parse({ features: { workflows: { enabled: false } }, capabilities: {} }) }),
  } });
  const runtime = createHappierMcpServer(session, { sessionCredentials: { token: 'test-session-transport', encryption: null } });
  const client = new Client({ name: 'engine-claude', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const conversation = await openSession(engine, 'Start the saved Workflow.');
  try {
    await Promise.all([runtime.mcp.connect(serverTransport), client.connect(clientTransport)]);
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    const args = { actionId: 'workflow.run.start', input: { definitionId: '1113a111-1113-4113-8113-111311131113' } };
    const toolUseId = `toolu-${randomUUID()}`;
    await engine.vendor.replay!([{
      type: 'assistant', uuid: randomUUID(), session_id: '$conversation', parent_tool_use_id: null,
      message: { id: randomUUID(), role: 'assistant', type: 'message', model: engine.model,
        content: [{ type: 'tool_use', id: toolUseId, name: 'mcp__happier__action_execute', input: args }] },
    }]);
    const result = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute', arguments: args }));
    expect(result.isError).toBe(true);
    const content = result.content[0];
    if (content?.type !== 'text') throw new Error('Expected the Action MCP text response');
    await engine.vendor.replay!([{
      type: 'user', uuid: randomUUID(), session_id: '$conversation', parent_tool_use_id: null,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: content.text, is_error: true }] },
    }]);
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    expect(JSON.parse(content.text)).toMatchObject({ errorCode: 'feature_disabled', error: 'Workflows are off on this Home',
      details: { featureId: 'workflows' } });
  } finally {
    await conversation.dispose();
    await client.close();
    await runtime.mcp.close();
  }
}));
