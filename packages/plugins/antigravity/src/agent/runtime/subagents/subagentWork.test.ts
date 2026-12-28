import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';


import { createAntigravitySubagentWork, type AntigravitySessionUpdate as SessionUpdate } from './subagentWork.js';

async function withTempDir(prefix: string, run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  try { await run(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

const PARENT = 'parent-conversation';
const ALPHA = '84c22f3a-6377-480c-a1e2-3891dbeceaa0';
const BETA = 'a237c998-8bed-48b6-9307-1add5ac1a592';
const LAUNCH_AT = Date.parse('2026-12-07T10:00:00Z');

/** Shapes copied from agy 1.5 profile records; every value is redacted. */
const brain = (profile: string, id: string, ...rest: string[]) => join(profile, 'antigravity-cli', 'brain', id, '.system_generated', ...rest);
async function write(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value));
}
const at = (offsetMs: number) => new Date(LAUNCH_AT + offsetMs).toISOString();

async function launchChild(profile: string, childId: string, callId: string, toolName = 'invoke_subagent'): Promise<void> {
  await write(brain(profile, PARENT, 'subagents', `${childId}.json`), {
    conversationId: childId, spawnStepIndex: 4, state: 'SUBAGENT_STATE_ALIVE',
    subagentDescriptor: { role: `Role ${childId.slice(0, 4)}`, typeName: 'self' }, workspaceUris: ['file:///redacted'],
  });
  await write(brain(profile, childId, 'messages', `launch-${callId}.json`), {
    id: `launch-${callId}`, sender: PARENT, recipient: childId, content: 'Task.', priority: 'MESSAGE_PRIORITY_HIGH', timestamp: at(0),
    renderDetails: { messageTitle: 'Task' },
    sourceMetadata: { contentKind: 'CONTENT_KIND_CONVERSATION', conversationId: PARENT, rootConversationId: PARENT, stepIndex: 4,
      tool: { conversationId: PARENT, stepIndex: 4, toolCall: { id: callId, name: toolName, argumentsJson: '{}' } } },
  });
}

async function parentMessage(profile: string, name: string, message: Record<string, unknown>): Promise<void> {
  await write(brain(profile, PARENT, 'messages', `${name}.json`), { id: name, recipient: PARENT, priority: 'MESSAGE_PRIORITY_HIGH', ...message });
}

function launchedWork(profile: string, ...callIds: string[]) {
  const work = createAntigravitySubagentWork({ now: () => LAUNCH_AT });
  work.attach(PARENT, profile);
  for (const callId of callIds) {
    const launch = { sessionUpdate: 'tool_call', toolCallId: callId, status: 'in_progress', title: 'Run invoke_subagent', rawInput: {} } as SessionUpdate;
    work.observeLiveUpdate(launch);
    expect(work.reviseToolUpdate({ ...launch, sessionUpdate: 'tool_call_update', status: 'completed', content: [] }))
      .toEqual({ sessionUpdate: 'tool_call_update', toolCallId: callId, status: 'in_progress', title: 'Run invoke_subagent', rawInput: {} });
  }
  return work;
}

describe('agy subagent work', () => {
  it('holds a launch while its subagent works and closes it with the subagent report and model', async () => {
    await withTempDir('agy-work-', async (profile) => {
      const work = launchedWork(profile, 'call_alpha');
      await launchChild(profile, ALPHA, 'call_alpha');
      expect(work.reconcile()).toEqual([]);
      expect(work.hasWorkingSubagents()).toBe(true);

      await write(brain(profile, ALPHA, 'logs', 'transcript.jsonl'), [
        JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', model: 'child-model' }),
        JSON.stringify({ step_index: 2, type: 'GENERIC', status: 'DONE', content: 'ok' }),
      ].join('\n'));
      await parentMessage(profile, 'report', {
        sender: ALPHA, content: 'Done: alpha.', timestamp: at(5_000),
        sourceMetadata: { contentKind: 'CONTENT_KIND_CONVERSATION', conversationId: ALPHA, rootConversationId: PARENT, stepIndex: 9 },
      });
      expect(work.reconcile()).toEqual([{
        sessionUpdate: 'tool_call_update', toolCallId: 'call_alpha', status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'Done: alpha.' } }],
        rawOutput: { status: 'completed', content: 'Done: alpha.', model: 'child-model', conversationIds: [ALPHA] },
      }]);
      expect(work.hasWorkingSubagents()).toBe(false);
      // A settled launch passes agy's own updates through unchanged.
      const late = { sessionUpdate: 'tool_call_update', toolCallId: 'call_alpha', status: 'completed' } as const;
      expect(work.reviseToolUpdate(late)).toBe(late);
    });
  });

  it('reads the runtime notices that end a subagent: gone idle, failed, and cancelled by a user stop', async () => {
    await withTempDir('agy-work-', async (profile) => {
      const work = launchedWork(profile, 'call_alpha', 'call_beta');
      await launchChild(profile, ALPHA, 'call_alpha');
      await launchChild(profile, BETA, 'call_beta');
      expect(work.reconcile()).toEqual([]);

      await parentMessage(profile, 'idle', {
        sender: 'system', timestamp: at(1_000), hideFromUser: true,
        content: `Subagent "${ALPHA}" has gone idle. This was the subagent's most recent response: All checks pass.`,
        sourceMetadata: { contentKind: 'CONTENT_KIND_CONVERSATION', conversationId: ALPHA, rootConversationId: PARENT, stepIndex: 3 },
      });
      // The error notice names the subagent only in its text.
      await parentMessage(profile, 'error', {
        sender: 'system', timestamp: at(2_000),
        content: `The subagent Role (self) with id "${BETA}" encountered an error and has either stopped or failed to start execution: RESOURCE_EXHAUSTED (code 8): quota.`,
      });
      const closed = work.reconcile();
      expect(closed).toHaveLength(2);
      expect(closed.find((update) => update.toolCallId === 'call_alpha')).toMatchObject({
        status: 'completed', rawOutput: { status: 'completed', content: 'All checks pass.' },
      });
      expect(closed.find((update) => update.toolCallId === 'call_beta')).toMatchObject({
        status: 'failed', rawOutput: { status: 'failed', error: expect.stringContaining('RESOURCE_EXHAUSTED') },
      });
    });
  });

  it('cancels subagents agy stopped all at once, and those killed through their record', async () => {
    await withTempDir('agy-work-', async (profile) => {
      const work = launchedWork(profile, 'call_alpha', 'call_beta');
      await launchChild(profile, ALPHA, 'call_alpha');
      await launchChild(profile, BETA, 'call_beta');
      expect(work.reconcile()).toEqual([]);

      await write(brain(profile, PARENT, 'subagents', `${BETA}.json`), {
        conversationId: BETA, state: 'SUBAGENT_STATE_KILLED', subagentDescriptor: { role: 'Role', typeName: 'self' },
      });
      expect(work.reconcile()).toMatchObject([{ toolCallId: 'call_beta', status: 'completed', rawOutput: { status: 'cancelled' } }]);

      await parentMessage(profile, 'stopped', {
        sender: 'system', timestamp: at(3_000), priority: 'MESSAGE_PRIORITY_LOW', hideFromUser: true,
        content: '[Notice] All your subagents and background tasks have been stopped due to user force cancellation. If you want a subagent to continue working, it needs a message.',
      });
      expect(work.reconcile()).toMatchObject([{ toolCallId: 'call_alpha', status: 'completed', rawOutput: { status: 'cancelled' } }]);
      expect(work.hasWorkingSubagents()).toBe(false);
    });
  });

  it('opens a card for each send_message that gives a reported subagent more work, and closes it with the new report', async () => {
    await withTempDir('agy-work-', async (profile) => {
      const work = launchedWork(profile, 'call_alpha');
      await launchChild(profile, ALPHA, 'call_alpha');
      await parentMessage(profile, 'report-1', { sender: ALPHA, content: 'First.', timestamp: at(1_000) });
      expect(work.reconcile()).toMatchObject([{ toolCallId: 'call_alpha', rawOutput: { content: 'First.' } }]);
      expect(work.hasWorkingSubagents()).toBe(false);

      // agy 1.5.25 (observed): the parent's `send_message` names the child as `Recipient`, completes at once,
      // and the message it delivers to the child's inbox carries the same call id.
      const send = { sessionUpdate: 'tool_call', toolCallId: 'call_send', status: 'in_progress', title: 'Run send_message',
        rawInput: { Message: 'One more thing.', Recipient: ALPHA } } as SessionUpdate;
      work.observeLiveUpdate(send);
      await write(brain(profile, ALPHA, 'messages', 'follow-up.json'), {
        id: 'follow-up', sender: PARENT, recipient: ALPHA, content: 'One more thing.', timestamp: at(2_000),
        sourceMetadata: { conversationId: PARENT, tool: { conversationId: PARENT, toolCall: { id: 'call_send', name: 'send_message' } } },
      });
      expect(work.reviseToolUpdate({ ...send, sessionUpdate: 'tool_call_update', status: 'completed' })).toMatchObject({ status: 'in_progress' });
      expect(work.reconcile()).toEqual([]);
      expect(work.hasWorkingSubagents()).toBe(true);

      await parentMessage(profile, 'report-2', { sender: ALPHA, content: 'Second.', timestamp: at(3_000) });
      expect(work.reconcile()).toEqual([{
        sessionUpdate: 'tool_call_update', toolCallId: 'call_send', status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'Second.' } }],
        rawOutput: { status: 'completed', content: 'Second.', conversationIds: [ALPHA] },
      }]);
      expect(work.hasWorkingSubagents()).toBe(false);
    });
  });

  it('picks recorded work back up after a restart: a subagent still working reopens its card until it reports', async () => {
    await withTempDir('agy-work-', async (profile) => {
      await launchChild(profile, ALPHA, 'call_alpha');
      // An earlier subagent that reported long ago is not republished.
      await launchChild(profile, BETA, 'call_beta');
      await parentMessage(profile, 'beta-report', { sender: BETA, content: 'Old.', timestamp: at(500) });

      const work = createAntigravitySubagentWork({ now: () => LAUNCH_AT + 10_000 });
      work.attach(PARENT, profile);
      expect(work.resumeRecordedWork()).toEqual([{
        sessionUpdate: 'tool_call_update', toolCallId: 'call_alpha', status: 'in_progress', kind: 'other', title: 'Run invoke_subagent', rawInput: {},
      }]);
      expect(work.hasWorkingSubagents()).toBe(true);
      expect(work.reconcile()).toEqual([]);

      await parentMessage(profile, 'alpha-report', { sender: ALPHA, content: 'Done.', timestamp: at(20_000) });
      expect(work.reconcile()).toMatchObject([{ toolCallId: 'call_alpha', status: 'completed', rawOutput: { status: 'completed', content: 'Done.' } }]);
      expect(work.hasWorkingSubagents()).toBe(false);
    });
  });

  it('after a restart, closes a resumed card as cancelled once agy records that its restart stopped the subagent', async () => {
    await withTempDir('agy-work-', async (profile) => {
      const GAMMA = '0b0f2f8e-58a4-4f43-9a34-1b2d3c4e5f60';
      const RESTART_NOTICE = '[Notice] All your subagents and background tasks have been stopped due to server restart. If you want a subagent to continue working, it needs to be revived by sending it a new message.';
      // Stopped by an earlier restart, which the process of that time already reported.
      await launchChild(profile, GAMMA, 'call_gamma');
      await parentMessage(profile, 'stopped-earlier', { sender: 'system', timestamp: at(1_000), content: RESTART_NOTICE });
      await launchChild(profile, ALPHA, 'call_alpha');
      await write(brain(profile, ALPHA, 'messages', 'launch-call_alpha.json'), {
        id: 'launch-call_alpha', sender: PARENT, recipient: ALPHA, content: 'Task.', timestamp: at(2_000),
        sourceMetadata: { conversationId: PARENT, tool: { conversationId: PARENT, toolCall: { id: 'call_alpha', name: 'invoke_subagent', argumentsJson: '{"Role":"A"}' } } },
      });

      const work = createAntigravitySubagentWork({ now: () => LAUNCH_AT + 6_000 });
      work.attach(PARENT, profile);
      expect(work.resumeRecordedWork()).toEqual([{
        sessionUpdate: 'tool_call_update', toolCallId: 'call_alpha', status: 'in_progress', kind: 'other', title: 'Run invoke_subagent', rawInput: { Role: 'A' },
      }]);

      // agy 1.5.25 (observed) writes this notice when the reloaded session is next used.
      await parentMessage(profile, 'stopped-now', { sender: 'system', timestamp: at(7_000), content: RESTART_NOTICE });
      expect(work.reconcile()).toEqual([{
        sessionUpdate: 'tool_call_update', toolCallId: 'call_alpha', status: 'completed',
        rawOutput: { status: 'cancelled', conversationIds: [ALPHA] },
      }]);
      expect(work.hasWorkingSubagents()).toBe(false);
    });
  });

  it('holds a swarm launch until each worker it added posts its result to the board or is killed, and opens a card for a post that wakes a worker', async () => {
    await withTempDir('agy-work-', async (profile) => {
      const work = createAntigravitySubagentWork({ now: () => LAUNCH_AT });
      work.attach(PARENT, profile);
      // agy 1.5.25 (observed): `swarm add` takes `{ action, brief, name, model? }`; the coordinator's brief and every
      // worker reply are board posts; a worker's roster entry stays RUNNING while it waits for its next mention.
      const posts: Record<string, unknown>[] = [];
      const post = async (agent: string, text: string) => {
        posts.push({ seq: posts.length + 1, agent, text, time: '2026-12-07 11:00:00' });
        await write(brain(profile, PARENT, 'swarm', 'board.jsonl'), posts.map((row) => JSON.stringify(row)).join('\n') + '\n');
      };
      const roster = (beta: Record<string, unknown> = {}) => write(brain(profile, PARENT, 'swarm', 'members.json'), {
        members: {
          coordinator: { conversation_id: PARENT, role: 'coordinator', phase: 'RUNNING', wake_mode: 'mentions' },
          alpha: { conversation_id: ALPHA, role: 'worker', phase: 'RUNNING', desired_state: 'RUNNING', wake_mode: 'working', killed: false },
          beta: { conversation_id: BETA, role: 'worker', phase: 'RUNNING', desired_state: 'RUNNING', wake_mode: 'working', killed: false, ...beta },
        },
      });
      await roster();
      for (const [id, name] of [[ALPHA, 'alpha'], [BETA, 'beta']] as const) {
        const callId = `call_add_${name}`;
        const add = { sessionUpdate: 'tool_call', toolCallId: callId, status: 'in_progress', title: 'Run swarm', rawInput: { action: 'add', brief: 'Work.', name } } as SessionUpdate;
        work.observeLiveUpdate(add);
        await post('coordinator', `@${name} Work.`);
        await write(brain(profile, id, 'messages', 'launch.json'), {
          id: 'launch', sender: PARENT, content: 'You have just started.', timestamp: at(0),
          sourceMetadata: { conversationId: PARENT, tool: { conversationId: PARENT, toolCall: { id: callId, name: 'swarm' } } },
        });
        work.reviseToolUpdate({ ...add, sessionUpdate: 'tool_call_update', status: 'completed' });
      }
      expect(work.reconcile()).toEqual([]);

      // agy's swarm skill has workers start their final post with `[done]` so interim updates read as unfinished.
      await post('alpha', '@coordinator [progress] starting');
      expect(work.reconcile()).toEqual([]);
      await post('alpha', '@coordinator [done] ONE');
      expect(work.reconcile()).toMatchObject([{ toolCallId: 'call_add_alpha', status: 'completed', rawOutput: { status: 'completed', content: '@coordinator [progress] starting\n\n@coordinator [done] ONE', conversationIds: [ALPHA] } }]);
      await roster({ killed: true, phase: 'KILLED', desired_state: 'KILLED' });
      expect(work.reconcile()).toMatchObject([{ toolCallId: 'call_add_beta', status: 'completed', rawOutput: { status: 'cancelled' } }]);
      expect(work.hasWorkingSubagents()).toBe(false);

      // A coordinator post that calls on a worker wakes it: the post is that work's card.
      const wake = { sessionUpdate: 'tool_call', toolCallId: 'call_post', status: 'in_progress', title: 'Run post_message', rawInput: { text: '@alpha Post TWO.' } } as SessionUpdate;
      work.observeLiveUpdate(wake);
      await post('coordinator', '@alpha Post TWO.');
      expect(work.reviseToolUpdate({ ...wake, sessionUpdate: 'tool_call_update', status: 'completed' })).toMatchObject({ status: 'in_progress' });
      expect(work.reconcile()).toEqual([]);
      await post('alpha', '@coordinator [done] TWO');
      expect(work.reconcile()).toMatchObject([{ toolCallId: 'call_post', status: 'completed', rawOutput: { status: 'completed', content: '@coordinator [done] TWO', conversationIds: [ALPHA] } }]);
    });
  });

  it('never holds a launch it did not see live, such as one replayed from history', async () => {
    await withTempDir('agy-work-', async (profile) => {
      const work = createAntigravitySubagentWork();
      work.attach(PARENT, profile);
      const replayed = { sessionUpdate: 'tool_call_update', toolCallId: 'call_old', status: 'completed', title: 'Run invoke_subagent' } as const;
      expect(work.reviseToolUpdate(replayed)).toBe(replayed);
      expect(work.hasWorkingSubagents()).toBe(false);
    });
  });
});
