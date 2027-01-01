import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { RequestPermissionRequest, SessionNotification } from '@agentclientprotocol/sdk/unstable';
import { spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { resolveAcpSdkTestRuntime } from '../../src/testkit/providers/acpSdkTestRuntime';

const repoRoot = resolve(process.cwd(), '..', '..');
const stubPath = resolve(repoRoot, 'packages/tests/fixtures/acp-stub-provider/acp-stub-provider.mjs');

async function loadAcpSdk() {
  const { sdkEntry } = resolveAcpSdkTestRuntime(repoRoot);
  return await import(pathToFileURL(sdkEntry).href) as typeof import('@agentclientprotocol/sdk/unstable');
}

const children: Array<ReturnType<typeof spawn>> = [];
const scratchDirs: string[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill();
  await Promise.all(scratchDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

async function scratchCwd() {
  const cwd = await mkdtemp(resolve(tmpdir(), 'acp-stub-test-'));
  scratchDirs.push(cwd);
  return cwd;
}

async function connectToStub(opts: {
  onPermission?: (request: RequestPermissionRequest) => Promise<'allow' | 'deny'>;
  choice?: string;
  scriptedTools?: boolean;
} = {}) {
  const acp = await loadAcpSdk();
  const child = spawn(process.execPath, opts.scriptedTools ? [stubPath, '--scripted-tools'] : [stubPath], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  children.push(child);
  const chunks: string[] = [];
  const updates: SessionNotification['update'][] = [];
  let observeFirstUpdate: (update: SessionNotification['update']) => void = () => {};
  const firstUpdate = new Promise<SessionNotification['update']>(resolveUpdate => {
    observeFirstUpdate = resolveUpdate;
  });
  const app = acp.client({ name: 'happier-acp-stub-test' })
    .onNotification('session/update', ({ params }) => {
      const update = params.update;
      updates.push(update);
      observeFirstUpdate(update);
      if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
        chunks.push(update.content.text);
      }
    })
    .onRequest('session/request_permission', async ({ params }) => {
      if (!opts.onPermission) return { outcome: { outcome: 'cancelled' } };
      return { outcome: { outcome: 'selected', optionId: await opts.onPermission(params) } };
    })
    .onRequest('elicitation/create', ({ params }) => {
      expect(params).toMatchObject({
        mode: 'form',
        requestedSchema: {
          properties: { value: { oneOf: [{ const: 'first' }, { const: 'second' }] } },
          required: ['value'],
        },
      });
      return opts.choice ? { action: 'accept', content: { value: opts.choice } } : { action: 'decline' };
    });
  const { agent } = app.connect(acp.ndJsonStream(Writable.toWeb(child.stdin!), Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>));
  await agent.request('initialize', { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: { elicitation: { form: {} } } });
  return { agent, chunks, firstUpdate, updates };
}

describe('ACP stub provider as a healthy custom ACP agent', () => {
  it('answers session/cancel by settling the running prompt with stopReason cancelled', async () => {
    const { agent, chunks } = await connectToStub();
    const { sessionId } = await agent.request('session/new', { cwd: repoRoot, mcpServers: [] });

    const running = agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'ACP_STUB_PRIMARY=stop-cell' }] });
    while (!chunks.some((text) => text.startsWith('ACP_STUB_RUNNING'))) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 10));
    }
    await agent.notify('session/cancel', { sessionId });

    await expect(running).resolves.toEqual(expect.objectContaining({ stopReason: 'cancelled' }));
    // The Session stays usable after the stop.
    await expect(agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'ACP_STUB_USAGE_UPDATE=after-stop' }] }))
      .resolves.toEqual(expect.objectContaining({ stopReason: 'end_turn' }));
  });

  it('reloads a Session id in a new process and replies there', async () => {
    const first = await connectToStub();
    const { sessionId } = await first.agent.request('session/new', { cwd: repoRoot, mcpServers: [] });
    for (const child of children.splice(0)) child.kill();

    const second = await connectToStub();
    await second.agent.request('session/load', { sessionId, cwd: repoRoot, mcpServers: [] });
    await expect(second.agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'ACP_STUB_USAGE_UPDATE=resumed' }] }))
      .resolves.toEqual(expect.objectContaining({ stopReason: 'end_turn' }));
    expect(second.chunks).toContain('ACP_STUB_USAGE_UPDATE_DONE resumed');
  });

  it.each(['allow', 'deny'] as const)('executes a shell command once in the Session cwd only after %s', async decision => {
    const cwd = await scratchCwd();
    const build = resolve(cwd, 'build');
    const runs = resolve(cwd, 'shell-runs.txt');
    await mkdir(build);
    await writeFile(resolve(build, 'sentinel'), 'still there');
    const { agent, chunks, firstUpdate } = await connectToStub({
      onPermission: async request => {
        expect(request.toolCall.rawInput).toMatchObject({
          command: "rm -rf build && printf 'ran\\n' >> shell-runs.txt && cat shell-runs.txt",
        });
        expect(await readFile(resolve(build, 'sentinel'), 'utf8')).toBe('still there');
        await expect(readFile(runs)).rejects.toMatchObject({ code: 'ENOENT' });
        return decision;
      },
    });
    const { sessionId } = await agent.request('session/new', { cwd, mcpServers: [] });
    const running = agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'ACP_STUB_SHELL=run' }] });
    void running.catch(() => {});
    expect(await firstUpdate).toMatchObject({ sessionUpdate: 'tool_call', kind: 'execute' });
    await expect(running).resolves.toMatchObject({ stopReason: 'end_turn' });
    if (decision === 'allow') {
      expect(await readFile(runs, 'utf8')).toBe('ran\n');
      await expect(readFile(resolve(build, 'sentinel'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(chunks).toContain('ACP_STUB_SHELL_DONE ran');
    } else {
      expect(await readFile(resolve(build, 'sentinel'), 'utf8')).toBe('still there');
      await expect(readFile(runs)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(chunks).toContain('ACP_STUB_SHELL_DENIED');
    }
  });

  it('runs a script in one turn, reporting the real failed command before starting its retry', async () => {
    const cwd = await scratchCwd();
    const commands = [
      'sleep 0.1 && printf ready > state.txt && printf failed >&2 && exit 7',
      'cat state.txt && printf passed',
    ];
    const { agent, chunks, firstUpdate, updates } = await connectToStub({ scriptedTools: true });
    const { sessionId } = await agent.request('session/new', { cwd, mcpServers: [] });
    const running = agent.request('session/prompt', {
      sessionId, prompt: [{ type: 'text', text: `ACP_STUB_SCRIPT=${JSON.stringify(commands)}` }],
    });
    void running.catch(() => {});

    expect(await firstUpdate).toMatchObject({ sessionUpdate: 'tool_call', rawInput: { command: commands[0] } });
    await expect(running).resolves.toMatchObject({ stopReason: 'end_turn' });
    const toolUpdates = updates.filter(update => update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update');
    const [first, , second] = toolUpdates;
    expect(first?.toolCallId).not.toBe(second?.toolCallId);
    expect(toolUpdates).toEqual([
      expect.objectContaining({ sessionUpdate: 'tool_call', toolCallId: first?.toolCallId, rawInput: { command: commands[0] } }),
      expect.objectContaining({ sessionUpdate: 'tool_call_update', toolCallId: first?.toolCallId, status: 'failed',
        rawOutput: { stdout: '', stderr: 'failed', exitCode: 7 },
      }),
      expect.objectContaining({ sessionUpdate: 'tool_call', toolCallId: second?.toolCallId, rawInput: { command: commands[1] } }),
      expect.objectContaining({ sessionUpdate: 'tool_call_update', toolCallId: second?.toolCallId, status: 'completed',
        rawOutput: { stdout: 'readypassed', stderr: '', exitCode: 0 },
      }),
    ]);
    expect(chunks).toEqual(['ACP_STUB_SCRIPT_DONE']);
  });

  it.each([
    { marker: 'small', name: 'note.txt', before: 'before\n' },
    { marker: 'large', name: 'large.txt', before: 'before\n' + '123456789\n'.repeat(12_999) + '12\n' },
  ])('publishes the $marker edit as a diff before changing the file', async ({ marker, name, before }) => {
    const cwd = await scratchCwd();
    const path = resolve(cwd, name);
    const after = before.replace('before', 'after');
    await writeFile(path, before);
    const { agent, firstUpdate } = await connectToStub({
      onPermission: async request => {
        expect(request.toolCall.content).toEqual([{ type: 'diff', path, oldText: before, newText: after }]);
        expect(await readFile(path, 'utf8')).toBe(before);
        return 'allow';
      },
    });
    const { sessionId } = await agent.request('session/new', { cwd, mcpServers: [] });
    const running = agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: `ACP_STUB_EDIT=${marker}` }] });
    void running.catch(() => {});
    expect(await firstUpdate).toMatchObject({ sessionUpdate: 'tool_call', kind: 'edit' });
    await expect(running).resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(await readFile(path, 'utf8')).toBe(after);
  });

  it('asks again under the same tool call ID before editing the replacement file', async () => {
    const cwd = await scratchCwd();
    const first = resolve(cwd, 'note.txt');
    const replacement = resolve(cwd, 'replacement-note.txt');
    await Promise.all([writeFile(first, 'before\n'), writeFile(replacement, 'before\n')]);
    const requests: RequestPermissionRequest[] = [];
    const { agent, firstUpdate } = await connectToStub({
      scriptedTools: true,
      onPermission: async request => {
        requests.push(request);
        expect(await readFile(replacement, 'utf8')).toBe('before\n');
        return requests.length === 1 ? 'deny' : 'allow';
      },
    });
    const { sessionId } = await agent.request('session/new', { cwd, mcpServers: [] });
    const running = agent.request('session/prompt', {
      sessionId, prompt: [{ type: 'text', text: 'ACP_STUB_EDIT=replacement' }],
    });
    void running.catch(() => {});

    expect(await firstUpdate).toMatchObject({ sessionUpdate: 'tool_call', kind: 'edit' });
    await expect(running).resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(requests.map(({ toolCall }) => toolCall.content)).toEqual([
      [{ type: 'diff', path: first, oldText: 'before\n', newText: 'after\n' }],
      [{ type: 'diff', path: replacement, oldText: 'before\n', newText: 'after\n' }],
    ]);
    expect(requests[0]?.toolCall.toolCallId).toBe(requests[1]?.toolCall.toolCallId);
    expect(await readFile(first, 'utf8')).toBe('before\n');
    expect(await readFile(replacement, 'utf8')).toBe('after\n');
  });

  it('continues with the choice returned by form elicitation', async () => {
    const { agent, chunks, firstUpdate } = await connectToStub({ choice: 'second' });
    const { sessionId } = await agent.request('session/new', { cwd: repoRoot, mcpServers: [] });
    const running = agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'ACP_STUB_QUESTION=ask' }] });
    void running.catch(() => {});
    expect(await firstUpdate).toMatchObject({ sessionUpdate: 'agent_message_chunk', content: {
      type: 'text', text: 'ACP_STUB_QUESTION_DONE second',
    } });
    await expect(running).resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(chunks).toEqual(['ACP_STUB_QUESTION_DONE second']);
  });

  it.each(['allow', 'deny'] as const)('only carries out the displayed plan after %s', async decision => {
    const cwd = await scratchCwd();
    const result = resolve(cwd, 'plan-result.txt');
    const { agent, firstUpdate } = await connectToStub({
      onPermission: async request => {
        expect(request.toolCall).toMatchObject({
          kind: 'switch_mode', rawInput: { plan: expect.stringContaining('Write plan-result.txt') },
        });
        await expect(readFile(result)).rejects.toMatchObject({ code: 'ENOENT' });
        return decision;
      },
    });
    const { sessionId } = await agent.request('session/new', { cwd, mcpServers: [] });
    const running = agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'ACP_STUB_PLAN=review' }] });
    void running.catch(() => {});
    expect(await firstUpdate).toMatchObject({ sessionUpdate: 'tool_call', kind: 'switch_mode' });
    await expect(running).resolves.toMatchObject({ stopReason: 'end_turn' });
    if (decision === 'allow') expect(await readFile(result, 'utf8')).toBe('plan accepted\n');
    else await expect(readFile(result)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('cancels the running sleep tool without an answer and accepts a follow-up once', async () => {
    const cwd = await scratchCwd();
    const { agent, chunks, firstUpdate } = await connectToStub();
    const { sessionId } = await agent.request('session/new', { cwd, mcpServers: [] });
    const running = agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'ACP_STUB_SLEEP=run' }] });
    void running.catch(() => {});
    expect(await firstUpdate).toMatchObject({ sessionUpdate: 'tool_call', status: 'in_progress', rawInput: { command: 'sleep 120' } });
    await agent.notify('session/cancel', { sessionId });
    await expect(running).resolves.toMatchObject({ stopReason: 'cancelled' });
    await expect(agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'ACP_STUB_USAGE_UPDATE=after-sleep' }] }))
      .resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(chunks).toEqual(['ACP_STUB_USAGE_UPDATE_DONE after-sleep']);
  });
});
