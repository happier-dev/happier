import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

import type { AgentAcpProviderTurnSourceHost } from '@happier-dev/plugin-sdk/agents/runtime';

import { createAntigravityBackgroundContinuation } from './backgroundContinuation.js';
import { createAntigravitySubagentWork } from './subagents/subagentWork.js';

const PARENT = 'parent-conversation';
const CHILD = '84c22f3a-6377-480c-a1e2-3891dbeceaa0';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

/** Shapes copied from agy 1.5 profile records; every value is redacted. */
const brain = (profile: string, id: string, ...rest: string[]) => join(profile, 'antigravity-cli', 'brain', id, '.system_generated', ...rest);
async function write(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value));
}
const transcript = (...models: string[]) => models
  .map((model, index) => JSON.stringify({ step_index: index, type: 'PLANNER_RESPONSE', status: 'DONE', model })).join('\n') + '\n';

/** The host boundary: records what the source asks of it. */
function fakeHost() {
  const registered: string[] = [];
  const continuationUpdates: Array<Readonly<Record<string, unknown>>> = [];
  const finished: unknown[] = [];
  const foregroundUpdates: Readonly<Record<string, unknown>>[] = [];
  const host: AgentAcpProviderTurnSourceHost = {
    sessionId: PARENT, cwd: '/redacted', env: {}, signal: new AbortController().signal,
    followJournal: async () => { throw new Error('not used'); },
    registerContinuation: ({ id }) => { registered.push(id); return true; },
    beginContinuation: () => ({
      update: async update => { continuationUpdates.push(update); },
      finish: async outcome => { finished.push(outcome); },
    }),
    releaseClaimedUpdates: async updates => { foregroundUpdates.push(...updates); },
    releaseToolCalls() {},
    fail(error) { throw error; },
  };
  return { host, registered, continuationUpdates, finished, foregroundUpdates };
}

it('keeps an invoke_subagent card open past the foreground turn until the subagent reports, then closes it with the report and model', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'agy-continuation-'));
  roots.push(profile);
  const subagents = createAntigravitySubagentWork();
  const { host, registered, continuationUpdates, finished } = fakeHost();
  const source = await createAntigravityBackgroundContinuation({ settleMs: 5, stallMs: 60_000 }, { profileDir: profile, subagents })(host);

  const launch = { sessionUpdate: 'tool_call', toolCallId: 'call_alpha', status: 'in_progress', kind: 'other', title: 'Run invoke_subagent', rawInput: { Role: 'Runner' } };
  expect(await source.claimLiveUpdate!(launch, { foregroundActive: true })).toBe(false);
  // agy completes the launch call as soon as the subagent exists.
  expect(await source.claimLiveUpdate!({ sessionUpdate: 'tool_call_update', toolCallId: 'call_alpha', status: 'completed' }, { foregroundActive: true })).toBe(false);
  await write(brain(profile, PARENT, 'subagents', `${CHILD}.json`), {
    conversationId: CHILD, state: 'SUBAGENT_STATE_ALIVE', subagentDescriptor: { role: 'Runner', typeName: 'self' },
  });
  await write(brain(profile, CHILD, 'messages', 'launch.json'), {
    id: 'launch', sender: PARENT, recipient: CHILD, content: 'Task.', timestamp: new Date().toISOString(),
    sourceMetadata: { conversationId: PARENT, tool: { conversationId: PARENT, toolCall: { id: 'call_alpha', name: 'invoke_subagent', argumentsJson: '{}' } } },
  });
  await write(brain(profile, PARENT, 'logs', 'transcript.jsonl'), transcript('parent-model'));
  expect(source.readExecutedModelId?.()).toBe('parent-model');

  expect(source.onForegroundTurnFinished!({ kind: 'completed' })).toEqual(['call_alpha']);
  await source.catchUp({ foregroundActive: false });
  expect(registered).toEqual(['call_alpha']);

  // The subagent reports; agy wakes the parent to read it.
  await write(brain(profile, CHILD, 'logs', 'transcript.jsonl'), transcript('child-model'));
  await write(brain(profile, PARENT, 'messages', 'report.json'), {
    id: 'report', sender: CHILD, recipient: PARENT, content: 'Done: alpha.', timestamp: new Date(Date.now() + 1_000).toISOString(),
  });
  expect(await source.claimLiveUpdate!({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Read it.' } }, { foregroundActive: false })).toBe(true);
  expect(await source.claimLiveUpdate!({ sessionUpdate: 'usage_update', inputTokens: 3 }, { foregroundActive: false })).toBe(true);
  await source.catchUp({ foregroundActive: false });

  expect(continuationUpdates[0]).toEqual({
    sessionUpdate: 'tool_call_update', toolCallId: 'call_alpha', status: 'completed',
    content: [{ type: 'content', content: { type: 'text', text: 'Done: alpha.' } }],
    rawOutput: { status: 'completed', content: 'Done: alpha.', model: 'child-model', conversationIds: [CHILD] },
  });
  await expect.poll(() => finished).toEqual([{ kind: 'completed' }]);
  await source.dispose();
});

it('closes a subagent launched inside a provider continuation and then lets that continuation settle', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'agy-continuation-'));
  roots.push(profile);
  const subagents = createAntigravitySubagentWork();
  const { host, continuationUpdates, finished } = fakeHost();
  const source = await createAntigravityBackgroundContinuation({ settleMs: 5, stallMs: 60_000 }, { profileDir: profile, subagents })(host);

  // A background command finished during the foreground turn and agy resumed on its own.
  await source.claimLiveUpdate!({ sessionUpdate: 'tool_call', toolCallId: 'call_cmd', status: 'in_progress', kind: 'execute', rawInput: { IsDaemon: true } }, { foregroundActive: true });
  expect(source.onForegroundTurnFinished!({ kind: 'completed' })).toEqual(['call_cmd']);
  await source.catchUp({ foregroundActive: false });
  expect(await source.claimLiveUpdate!({ sessionUpdate: 'tool_call_update', toolCallId: 'call_cmd', status: 'completed' }, { foregroundActive: false })).toBe(true);

  await source.claimLiveUpdate!({ sessionUpdate: 'tool_call', toolCallId: 'call_alpha', status: 'in_progress', kind: 'other', title: 'Run invoke_subagent' }, { foregroundActive: false });
  await source.claimLiveUpdate!({ sessionUpdate: 'tool_call_update', toolCallId: 'call_alpha', status: 'completed' }, { foregroundActive: false });
  await write(brain(profile, PARENT, 'subagents', `${CHILD}.json`), { conversationId: CHILD, state: 'SUBAGENT_STATE_ALIVE' });
  await write(brain(profile, CHILD, 'messages', 'launch.json'), {
    id: 'launch', sender: PARENT, content: 'Task.', timestamp: new Date().toISOString(),
    sourceMetadata: { conversationId: PARENT, tool: { conversationId: PARENT, toolCall: { id: 'call_alpha', name: 'invoke_subagent' } } },
  });
  await source.claimLiveUpdate!({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Waiting.' } }, { foregroundActive: false });
  await source.claimLiveUpdate!({ sessionUpdate: 'usage_update', inputTokens: 3 }, { foregroundActive: false });
  await source.catchUp({ foregroundActive: false });
  // The subagent still works: the continuation holds.
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(finished).toEqual([]);

  await write(brain(profile, PARENT, 'messages', 'idle.json'), {
    id: 'idle', sender: 'system', timestamp: new Date(Date.now() + 1_000).toISOString(),
    content: `Subagent "${CHILD}" has gone idle. This was the subagent's most recent response: All done.`,
    sourceMetadata: { conversationId: CHILD },
  });
  // agy mirrors the notice into the parent and answers it.
  await source.claimLiveUpdate!({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'notice' } }, { foregroundActive: false });
  await source.claimLiveUpdate!({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'All set.' } }, { foregroundActive: false });
  await source.claimLiveUpdate!({ sessionUpdate: 'usage_update', inputTokens: 4 }, { foregroundActive: false });
  await source.catchUp({ foregroundActive: false });
  expect(continuationUpdates.find(update => update.toolCallId === 'call_alpha' && update.status === 'completed')).toMatchObject({ toolCallId: 'call_alpha', status: 'completed', rawOutput: { status: 'completed', content: 'All done.' } });
  await expect.poll(() => finished).toEqual([{ kind: 'completed' }]);
  await source.dispose();
});

it('shows recovered subagent cards on foreground turns without admitting them as continuations', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'agy-continuation-'));
  roots.push(profile);
  await write(brain(profile, PARENT, 'subagents', `${CHILD}.json`), {
    conversationId: CHILD, state: 'SUBAGENT_STATE_ALIVE', subagentDescriptor: { role: 'Runner', typeName: 'self' },
  });
  await write(brain(profile, CHILD, 'messages', 'launch.json'), {
    id: 'launch', sender: PARENT, recipient: CHILD, content: 'Task.', timestamp: new Date(Date.now() - 60_000).toISOString(),
    sourceMetadata: { conversationId: PARENT, tool: { conversationId: PARENT, toolCall: { id: 'call_alpha', name: 'invoke_subagent', argumentsJson: '{"Role":"Runner"}' } } },
  });
  const { host, registered, continuationUpdates, foregroundUpdates } = fakeHost();
  const source = await createAntigravityBackgroundContinuation({}, { profileDir: profile, subagents: createAntigravitySubagentWork() })(host);

  await source.catchUp({ foregroundActive: false });
  expect(continuationUpdates).toEqual([]);

  await source.catchUp({ foregroundActive: true });
  expect(foregroundUpdates).toEqual([{ sessionUpdate: 'tool_call_update', toolCallId: 'call_alpha', status: 'in_progress', kind: 'other', title: 'Run invoke_subagent', rawInput: { Role: 'Runner' } }]);
  expect(source.onForegroundTurnFinished!({ kind: 'completed' })).toEqual(['call_alpha']);
  await source.catchUp({ foregroundActive: false });
  expect(registered).toEqual([]);

  await write(brain(profile, PARENT, 'messages', 'report.json'), { sender: CHILD, content: 'Done.', timestamp: new Date().toISOString() });
  await source.claimLiveUpdate!({ sessionUpdate: 'usage_update', used: 10, size: 100 }, { foregroundActive: false });
  expect(continuationUpdates).toEqual([]);
  await source.catchUp({ foregroundActive: true });
  expect(foregroundUpdates.at(-1)).toMatchObject({
    toolCallId: 'call_alpha', status: 'completed', rawOutput: { status: 'completed', content: 'Done.' },
  });
  await source.dispose();
});
