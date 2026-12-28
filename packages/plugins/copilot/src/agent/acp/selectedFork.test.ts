import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { COPILOT_ACP_RUNTIME_DEFINITION } from './definition.js';

const sessionId = 'source';
const header = { type: 'session.start', data: { sessionId, version: 1 } };
const reply = { type: 'assistant.message', id: 'reply-event', data: { messageId: 'reply', turnId: '1' } };
const end = { type: 'assistant.turn_end', id: 'end', data: { turnId: '1' } };
const successor = { type: 'user.message', id: 'next', data: { content: 'next prompt' } };

async function prepare(checkpoint: string | null, events: readonly object[]) {
  const home = await mkdtemp(join(tmpdir(), 'copilot-selected-fork-'));
  try {
    const directory = join(home, 'session-state', sessionId);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'events.jsonl'), [header, ...events].map(event => JSON.stringify(event)).join('\n') + '\n');
    return await COPILOT_ACP_RUNTIME_DEFINITION.history.forkCommand.selectedTarget.prepare({
      sourceProviderSessionId: sessionId,
      providerCheckpoint: checkpoint,
      environment: { COPILOT_HOME: home },
      signal: new AbortController().signal,
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

describe('Copilot selected history fork', () => {
  it('uses the next root prompt even when child activity follows the selected reply', async () => {
    const childReply = { ...reply, id: 'child', agentId: 'child-agent' };
    const tool = { type: 'tool.execution_complete', id: 'tool', data: { toolCallId: 'read' } };
    expect((await prepare('reply', [reply, childReply, tool, end, successor]))?.params)
      .toEqual({ sessionId, toEventId: 'next' });
  });

  it.each([
    { reason: 'missing checkpoint', checkpoint: null, events: [reply, end] },
    { reason: 'stale checkpoint', checkpoint: 'missing', events: [reply, end] },
    { reason: 'child checkpoint', checkpoint: 'reply', events: [{ ...reply, agentId: 'child' }, end] },
    { reason: 'unclosed turn', checkpoint: 'reply', events: [reply, successor] },
    { reason: 'nonfinal reply', checkpoint: 'reply', events: [reply, {
      ...reply, id: 'second-reply', data: { messageId: 'second-reply', turnId: '1' },
    }, end] },
    { reason: 'duplicate reply', checkpoint: 'reply', events: [reply, end, successor, { ...reply, id: 'duplicate' }, end] },
  ])('refuses a $reason', async ({ checkpoint, events }) => {
    expect(await prepare(checkpoint, events)).toBeNull();
  });
});
