import { appendFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { bindSessionMcpAgent } from './sessionMcpAgent';

it('reads the matching tool outcome when the signed Session turn settles', async () => {
  const testDir = await mkdtemp(join(tmpdir(), 'session-mcp-settlement-'));
  try {
    const logPath = join(testDir, 'fake-claude.jsonl');
    const agent = await bindSessionMcpAgent({
      sessionId: 'session',
      logPath,
      async executeAsPerson(_actionId, input) {
        const { message, localId, reply } = input as { message: string; localId?: string; reply?: string };
        if (message.startsWith('{')) {
          if (reply !== 'wait') {
            return { ok: false, errorCode: 'action_failed', error: 'The signed caller did not request the terminal receipt' };
          }
          const command = JSON.parse(message) as { id: string; arguments: { input: { transcript?: string } } };
          const transcript = command.arguments.input.transcript;
          if (transcript) {
            const event = {
              type: 'session_mcp_tool_outcome',
              commandId: command.id,
              result: { content: [{ type: 'text', text: JSON.stringify({ summary: transcript }) }] },
            };
            await appendFile(logPath, JSON.stringify(event) + '\n');
          }
        }
        return { ok: true, result: { status: 'replied', localId, outcome: { kind: 'pass' } } };
      },
    });

    await expect(agent.execute('plugin/review-summary', { transcript: 'Earlier result' }))
      .resolves.toEqual({ ok: true, result: { summary: 'Earlier result' } });
    await expect(agent.execute('plugin/review-summary', { transcript: 'Current result' }))
      .resolves.toEqual({ ok: true, result: { summary: 'Current result' } });
    await expect(agent.execute('plugin/review-summary', {}, async message => {
      const command = JSON.parse(message) as { id: string };
      await appendFile(logPath, JSON.stringify({ type: 'session_mcp_tool_outcome', commandId: command.id,
        result: { isError: true, content: [{ type: 'text', text: JSON.stringify({ errorCode: 'refused', error: 'Refused' }) }] } }) + '\n');
    })).resolves.toMatchObject({ ok: false, errorCode: 'refused' });
    await expect(agent.execute('plugin/review-summary', {}))
      .rejects.toThrow('completed without a tool outcome');
  } finally {
    await rm(testDir, { recursive: true, force: true });
  }
});
