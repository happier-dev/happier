import { SESSION_CAPABILITY_NOTICE_SIDECAR_KEY, readSessionCapabilityNoticeV1 } from '@happier-dev/protocol';
import { expect, it, vi } from 'vitest';

import { withClaudeEngine } from './claude';
import { openSession } from './host';

it('names each failed Claude MCP server once in the Session', () => withClaudeEngine(async engine => {
  const conversation = await openSession(engine, 'First message');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    await engine.vendor.say('First answer');
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    await conversation.send('Second message');
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2), { timeout: 15_000 });
    expect(engine.vendor.prompts[1]?.conversation).toBe(engine.vendor.prompts[0]?.conversation);
    await engine.vendor.say('Second answer');
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    const text = ["broken couldn't start", "nothere couldn't start", "http couldn't start"].join('\n');
    await vi.waitFor(() => {
      const rows = conversation.readAppTranscriptSources().rows.filter(row => row.role === 'event' && row.content.type === 'message'
        && readSessionCapabilityNoticeV1(row.content) !== null);
      expect(rows.map(row => row.content)).toEqual([{
        type: 'message',
        message: text,
        [SESSION_CAPABILITY_NOTICE_SIDECAR_KEY]: {
          v: 1,
          items: ['broken', 'nothere', 'http'].map(name => ({ kind: 'mcp_server', name, code: 'mcp_server_start_failed' })),
        },
      }]);
    });
  } finally { await conversation.dispose(); }
}, false, {
  tools: ['Bash', 'ToolSearch'],
  mcp_servers: [
    { name: 'broken', status: 'failed', source: 'dynamic' },
    { name: 'nothere', status: 'failed', source: 'dynamic' },
    { name: 'http', status: 'failed', source: 'dynamic' },
  ],
}));
