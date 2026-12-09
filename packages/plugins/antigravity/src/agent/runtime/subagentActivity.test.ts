import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createAntigravitySubagentActivity, resolveAntigravitySubagentLaunchToolName } from './subagentActivity.js';

const PARENT = 'parent-conversation';
const ALPHA = '84c22f3a-6377-480c-a1e2-3891dbeceaa0';
const BETA = 'a237c998-8bed-48b6-9307-1add5ac1a592';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function geminiDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'agy-subagents-'));
  roots.push(root);
  return root;
}

async function recordSubagent(root: string, subagentId: string, role: string): Promise<void> {
  const dir = join(root, 'antigravity-cli', 'brain', PARENT, '.system_generated', 'subagents');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${subagentId}.json`), JSON.stringify({ conversationId: subagentId, subagentDescriptor: { typeName: 'self', role } }));
}

// Shapes captured from agy acp 1.5.18.
const launch = (toolCallId: string, role: string) => ({
  toolCallId, toolName: 'SubAgent', providerSessionId: PARENT,
  input: { Prompt: `Work as ${role}`, Role: role, TypeName: 'self', _acp: { title: 'Run invoke_subagent' } },
});
/** The parent's launch message agy writes into the child's inbox (shape from agy 1.5 profiles, values redacted). */
async function deliverLaunchMessage(root: string, subagentId: string, launchToolCallId: string, toolName = 'invoke_subagent', file = 'launch.json', timestamp = '2026-12-07T10:00:00Z'): Promise<void> {
  const dir = join(root, 'antigravity-cli', 'brain', subagentId, '.system_generated', 'messages');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, file), JSON.stringify({
    id: 'launch', sender: PARENT, recipient: subagentId, content: 'Task.', timestamp,
    sourceMetadata: { conversationId: PARENT, tool: { conversationId: PARENT, toolCall: { id: launchToolCallId, name: toolName, argumentsJson: '{}' } } },
  }));
}
const subagentCall = (subagentId: string, n = 1) => ({
  toolCallId: `${subagentId}:call_${n}`, toolName: 'execute', input: {}, providerSessionId: PARENT,
});

describe('Antigravity subagent activity', () => {
  it('names the calls that hand subagents work a SubAgent and nothing else', () => {
    const context = { toolCallCountSincePrompt: 1 };
    expect(resolveAntigravitySubagentLaunchToolName({ toolName: 'other', toolCallId: 'call_1', input: launch('call_1', 'A').input, context }))
      .toBe('SubAgent');
    expect(resolveAntigravitySubagentLaunchToolName({ toolName: 'other', toolCallId: 'call_2', input: { _acp: { title: 'Run update_steps' } }, context }))
      .toBeNull();
    expect(resolveAntigravitySubagentLaunchToolName({ toolName: 'other', toolCallId: 'call_3', input: { action: 'add', n: 2, _acp: { title: 'Run swarm' } }, context }))
      .toBe('SubAgent');
    expect(resolveAntigravitySubagentLaunchToolName({ toolName: 'other', toolCallId: 'call_4', input: { action: 'list', _acp: { title: 'Run swarm' } }, context }))
      .toBeNull();
    // agy 1.5.25 (observed): `send_message` names its child as `Recipient`; a coordinator post wakes the workers it mentions.
    expect(resolveAntigravitySubagentLaunchToolName({ toolName: 'other', toolCallId: 'call_5', input: { Message: 'More.', Recipient: ALPHA, _acp: { title: 'Run send_message' } }, context }))
      .toBe('SubAgent');
    expect(resolveAntigravitySubagentLaunchToolName({ toolName: 'other', toolCallId: 'call_6', input: { text: '@alpha Post TWO.', _acp: { title: 'Run post_message' } }, context }))
      .toBe('SubAgent');
    expect(resolveAntigravitySubagentLaunchToolName({ toolName: 'other', toolCallId: 'call_7', input: { text: 'Status: all good.', _acp: { title: 'Run post_message' } }, context }))
      .toBeNull();
  });

  it('moves a subagent\'s later activity to the card of the send_message that gave it more work', async () => {
    const root = await geminiDir();
    const attribute = createAntigravitySubagentActivity({ geminiDir: root }).createToolCallAttribution();
    attribute(launch('call_alpha', 'Runner'));
    await recordSubagent(root, ALPHA, 'Runner');
    await deliverLaunchMessage(root, ALPHA, 'call_alpha');
    expect(attribute(subagentCall(ALPHA))).toEqual({ subagentId: ALPHA, launchToolCallId: 'call_alpha' });

    await deliverLaunchMessage(root, ALPHA, 'call_send', 'send_message', 'follow-up.json', '2026-12-07T10:05:00Z');
    expect(attribute(subagentCall(ALPHA, 2))).toEqual({ subagentId: ALPHA, launchToolCallId: 'call_send' });
  });

  it('links parallel subagents to their own launch by the role agy recorded, whatever order they report in', async () => {
    const root = await geminiDir();
    const attribute = createAntigravitySubagentActivity({ geminiDir: root }).createToolCallAttribution();
    expect(attribute(launch('call_alpha', 'Alpha Runner'))).toBeNull();
    expect(attribute(launch('call_beta', 'Beta Runner'))).toBeNull();
    await recordSubagent(root, ALPHA, 'Alpha Runner');
    await recordSubagent(root, BETA, 'Beta Runner');

    expect(attribute(subagentCall(BETA))).toEqual({ subagentId: BETA, launchToolCallId: 'call_beta' });
    expect(attribute(subagentCall(ALPHA))).toEqual({ subagentId: ALPHA, launchToolCallId: 'call_alpha' });
    expect(attribute(subagentCall(BETA, 2))).toEqual({ subagentId: BETA, launchToolCallId: 'call_beta' });
    expect(attribute({ toolCallId: 'call_main', toolName: 'execute', input: {}, providerSessionId: PARENT })).toBeNull();
  });

  it('links a subagent to the launch named in its own inbox, even when launches share a role, and swarm workers to their one launch', async () => {
    const root = await geminiDir();
    const attribute = createAntigravitySubagentActivity({ geminiDir: root }).createToolCallAttribution();
    attribute(launch('call_alpha', 'Runner'));
    attribute(launch('call_beta', 'Runner'));
    await recordSubagent(root, ALPHA, 'Runner');
    await recordSubagent(root, BETA, 'Runner');
    await deliverLaunchMessage(root, ALPHA, 'call_beta');
    await deliverLaunchMessage(root, BETA, 'call_alpha');

    expect(attribute(subagentCall(ALPHA))).toEqual({ subagentId: ALPHA, launchToolCallId: 'call_beta' });
    expect(attribute(subagentCall(BETA))).toEqual({ subagentId: BETA, launchToolCallId: 'call_alpha' });

    const swarm = createAntigravitySubagentActivity({ geminiDir: root }).createToolCallAttribution();
    swarm({ toolCallId: 'call_swarm', toolName: 'SubAgent', providerSessionId: PARENT, input: { action: 'add', _acp: { title: 'Run swarm' } } });
    const WORKER = 'c1d2e3f4-0000-4000-8000-000000000001';
    await deliverLaunchMessage(root, WORKER, 'call_swarm', 'swarm');
    expect(swarm(subagentCall(WORKER))).toEqual({ subagentId: WORKER, launchToolCallId: 'call_swarm' });
  });

  it('keeps an unattributable subagent in its own thread instead of guessing between launches', async () => {
    const attribute = createAntigravitySubagentActivity({ geminiDir: await geminiDir() }).createToolCallAttribution();
    attribute(launch('call_alpha', 'Alpha Runner'));
    attribute(launch('call_beta', 'Beta Runner'));

    expect(attribute(subagentCall(ALPHA))).toEqual({ subagentId: ALPHA, launchToolCallId: null });
    expect(attribute(subagentCall(BETA))).toEqual({ subagentId: BETA, launchToolCallId: null });
  });
});
