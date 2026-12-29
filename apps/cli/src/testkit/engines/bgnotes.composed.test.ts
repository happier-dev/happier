import { createHash } from 'node:crypto';
import { appendFile, mkdir, open, readdir, readFile, rename, rmdir, stat, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createDetachedExecutionRunTranscriptPublisher } from '@/agent/runtime/bridges/executionRun/executionRunTranscriptPublisher';
import { configuration } from '@/configuration';
import { resolveReleaseRingScopedBasename } from '@/cli/runtime/publicReleaseChannel';
import { describe, expect, it, vi } from 'vitest';

import { withDroidEngine } from './acp';
import { withClaudeEngine } from './claude';
import { withCodexEngine } from './codex';
import { createRunParentSession, startRun } from './host';
import claudeTool from './recordings/claude-background-mcp.conversation.json';
import codexTool from './recordings/codex-approval.conversation.json';
import droidTool from './recordings/droid-approval.conversation.json';

function journalPath(runId: string): string {
  const directory = join(configuration.happyHomeDir, 'tmp',
    resolveReleaseRingScopedBasename('daemon-execution-runs', configuration.publicReleaseRing));
  const identity = createHash('sha256').update(JSON.stringify([runId])).digest('hex');
  return join(directory, `transcript-${identity}.sealed.jsonl`);
}

const surfaces = ['attached', 'detached'] as const;
const tools = [
  { agent: 'Claude', withEngine: withClaudeEngine, recording: claudeTool, toolId: 'recorded-tool', answer: 'STARTED' },
  { agent: 'Codex', withEngine: withCodexEngine, recording: codexTool, toolId: 'recorded-4', answer: 'The sample command finished.' },
  { agent: 'Droid (ACP)', withEngine: withDroidEngine, recording: droidTool, toolId: 'recorded-1_0', answer: 'sample-approval' },
];

describe.each(tools)('$agent recorded tool', ({ withEngine, recording, toolId, answer }) => {
  it.each(surfaces)('shows the settled tool separately from the answer in a %s Run', surface => withEngine(async engine => {
    const run = await startRun(engine, recording.input, surface === 'attached'
      ? { attached: createRunParentSession(engine) } : { provedStarter: true });
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      const steps = recording === claudeTool ? recording.steps.slice(0, 1) : recording.steps;
      for (const step of steps) {
        await engine.vendor.replay!(step.frames);
        if ('approve' in step && step.approve) {
          await vi.waitFor(() => expect(run.openAsks).toBe(1));
          await run.answer('approved');
        }
      }
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      const reply = await run.readAppRun();
      expect(reply).toMatchObject({
        run: { inputTurns: { last: { state: 'completed', result: { kind: 'text', value: expect.stringContaining(answer) } } } },
      });
      if (surface === 'attached') {
        expect(JSON.stringify(run.readRunTranscriptSources().rows)).toContain(toolId);
      } else {
        expect(reply).not.toHaveProperty('transcript');
        expect(await run.readAppTranscript()).toHaveProperty('transcript.messages', expect.arrayContaining([
          expect.objectContaining({ sidechainId: null, content: expect.objectContaining({ t: 'plain', v: expect.objectContaining({
            content: expect.objectContaining({ data: expect.objectContaining({ callId: expect.stringContaining(toolId) }) }),
          }) }) }),
        ]));
      }
    } finally {
      await run.dispose();
    }
  }));
});

const notices = [
  {
    agent: 'Claude', withEngine: withClaudeEngine, message: 'A project hook could not load',
    frame: { type: 'system', subtype: 'informational', level: 'warning',
      session_id: '$conversation', uuid: '$id', content: 'A project hook could not load' },
  },
  {
    agent: 'Codex', withEngine: withCodexEngine, message: 'Automatic review is off: too many denials',
    frame: { method: 'guardianWarning', params: { threadId: '$conversation', message: 'Automatic review is off: too many denials' } },
  },
];

describe.each(notices)('$agent recorded non-terminal notice', ({ withEngine, message, frame }) => {
  it.each(surfaces)('shows the notice separately from the answer in a %s Run', surface => withEngine(async engine => {
    const run = await startRun(engine, 'First message', surface === 'attached'
      ? { attached: createRunParentSession(engine) } : { provedStarter: true });
    const answer = 'Ready.';
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.say(answer);
      await engine.vendor.replay!([frame]);
      await engine.vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      const reply = await run.readAppRun();
      const result = reply.run.inputTurns?.last?.result;
      expect.soft(result, 'the final answer excludes the warning').toEqual({ kind: 'text', value: answer });
      if (surface === 'attached') {
        expect(JSON.stringify(run.readRunTranscriptSources().rows)).toContain(message);
      } else {
        await vi.waitFor(async () => {
          expect(JSON.stringify((await run.readAppTranscript()).transcript), 'opt-in detached transcript').toContain(message);
        });
      }
    } finally {
      await run.dispose();
    }
  }));
});

it('retains the recorded Droid ACP startup refusal in a detached Run', () => withDroidEngine(async engine => {
  // Droid 1.40.0 session/new returned this refusal with code -32000.
  const reason = 'Authentication required: Authentication failed. Please log in using /login or set a valid FACTORY_API_KEY environment variable.';
  engine.vendor.refuseStart(reason, -32000);
  const run = await startRun(engine, 'First message');
  try {
    expect(await run.outcome()).toMatchObject({ status: 'failed' });
    expect(await run.readAppRun()).toMatchObject({
      run: { error: { runtimeIssueV1: { code: 'provider_endpoint_auth_required',
        failureCause: { providerErrorCode: -32000, providerErrorMessage: expect.stringContaining('Authentication failed') } } } },
    });
  } finally {
    await run.dispose();
  }
}));

it('retains the detached transcript across reopening, disregards an interrupted final line, and removes it with the Run',
  () => withCodexEngine(async engine => {
    const run = await startRun(engine, 'First message', { provedStarter: true });
    const notice = 'A distinct fixture guardian notice';
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.replay!([{ method: 'guardianWarning', params: {
        threadId: '$conversation', message: notice,
      } }]);
      await engine.vendor.say('The separate answer');
      await engine.vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      const transcript = await vi.waitFor(async () => {
        const page = await run.readAppTranscript();
        expect(JSON.stringify(page.transcript)).toContain(notice);
        return page.transcript;
      });
      const path = journalPath(run.readRun()!.runId);
      const disk = await readFile(path, 'utf8');
      expect(disk).not.toContain(notice);
      await appendFile(path, '{"interrupted":');
      expect(await run.readAppTranscriptAfterHostExit()).toHaveProperty(
        'transcript', transcript);
      await run.stopAppRun();
      expect(await run.deleteAppRun()).toEqual({ success: true });
      await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await run.dispose();
    }
  }));

it('only returns detached transcript rows to the Account recorded as the starter', () => withCodexEngine(async engine => {
  const run = await startRun(engine, 'First message', { accountId: 'original-starter', provedStarter: true });
  const notice = 'Starter-only notice';
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!([{ method: 'guardianWarning', params: {
      threadId: '$conversation', message: notice,
    } }]);
    await engine.vendor.say('Original starter answer');
    await engine.vendor.finishTurn();
    expect(await run.outcome()).toMatchObject({ status: 'completed' });
    await vi.waitFor(async () => {
      expect(JSON.stringify((await run.readAppTranscript()).transcript?.messages)).toContain(notice);
    });
    expect(await run.readAppTranscript({ accountId: 'installed-owner' })).not.toHaveProperty('transcript');
    expect(await run.readAppTranscript({ accountId: 'another-person' })).not.toHaveProperty('transcript');
    expect(await run.readAppTranscript({ omitRequester: true })).not.toHaveProperty('transcript');
    expect(await run.readAppTranscriptAfterHostExit({ accountId: 'installed-owner' }, 'installed-owner'))
      .toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
    const reopened = await run.readAppTranscriptAfterHostExit(undefined, 'installed-owner');
    expect(JSON.stringify(reopened.transcript?.messages)).toContain(notice);
  } finally {
    await run.dispose();
  }
}));


it('appends bytes proportional to 3,000 lines and pages the latest version of each row', () =>
  withCodexEngine(async engine => {
    const run = await startRun(engine, 'First message', { provedStarter: true });
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      expect(await run.readAppTranscript()).not.toHaveProperty('transcript');
      const { runId, sidechainId } = run.readRun()!;
      const publish = createDetachedExecutionRunTranscriptPublisher(runId, sidechainId);
      const text = 'fixture output\n'.repeat(10);
      const write = (index: number, message = text) =>
        publish('codex', { type: 'message', message, sidechainId },
          { localId: `row-${String(index).padStart(3, '0')}` });
      await write(0);
      const path = journalPath(runId);
      const handle = await open(path, 'r');
      const { ino, dev, size } = await handle.stat();
      const prototype = Object.getPrototypeOf(handle) as Pick<typeof handle, 'writeFile'>;
      const writeFile = prototype.writeFile;
      await handle.close();
      let bytesWritten = 0;
      const observer = vi.spyOn(prototype, 'writeFile').mockImplementation(async function (
        this: typeof handle, ...args: Parameters<typeof writeFile>
      ) {
        const destination = await this.stat();
        if (destination.ino === ino && destination.dev === dev && typeof args[0] === 'string') {
          bytesWritten += Buffer.byteLength(args[0]);
        }
        await writeFile.apply(this, args);
      });
      try {
        for (let i = 1; i < 101; i++) await write(i);
        const firstHundred = bytesWritten;
        expect(firstHundred).toBeGreaterThan(0);
        for (let i = 101; i < 201; i++) await write(i);
        expect(bytesWritten - firstHundred).toBe(firstHundred);
        for (let i = 201; i < 300; i++) await write(i);
        expect((await stat(path)).size).toBe(bytesWritten + size);
      } finally {
        observer.mockRestore();
      }

      await write(0, 'Latest version');
      const recent = (await run.readAppTranscript()).transcript!;
      expect(recent.messages).toHaveLength(150);
      expect(recent.nextBeforeSeq).toBe(151);
      const earlier = (await run.readAppTranscript({ beforeSeq: recent.nextBeforeSeq! })).transcript!;
      expect(earlier).toMatchObject({ hasMore: false, nextBeforeSeq: null });
      expect(earlier.messages).toHaveLength(150);
      expect(earlier.messages[0]).toMatchObject({ id: 'row-000', seq: 1, content: {
        t: 'plain', v: { content: { data: { message: 'Latest version' } } },
      } });

      await write(300, 'Interrupted version');
      await truncate(path, (await stat(path)).size - 1);
      expect((await run.readAppTranscript()).transcript?.messages.some(row => row.id === 'row-300')).toBe(false);
      await write(301, 'Next complete version');
      const afterAppend = (await run.readAppTranscript()).transcript!.messages;
      expect(afterAppend.some(row => row.id === 'row-300')).toBe(false);
      expect(afterAppend.at(-1)?.id).toBe('row-301');
    } finally {
      await run.dispose();
    }
  }));

it.each(['kept', 'bounded'] as const)('settles a completed %s answer when the journal cannot append', kind =>
  withCodexEngine(async engine => {
    const run = await startRun(engine, 'First message', { provedStarter: true, ...(kind === 'bounded' ? { bounded: true } : {}) });
    const path = journalPath(run.readRun()!.runId);
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await mkdir(path);
      for (const step of codexTool.steps) {
        const toolFrames = step.frames.filter(frame => 'item' in frame.params && frame.params.item.type === 'commandExecution');
        await engine.vendor.replay!(toolFrames);
      }
      await engine.vendor.say('The complete answer');
      await engine.vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      if (kind === 'bounded') {
        await run.waitForRunTerminal();
        expect(run.readRun()).toMatchObject({ status: 'succeeded' });
      }
      expect(await run.readAppRun()).toMatchObject({
        run: { inputTurns: { last: { result: { kind: 'text', value: 'The complete answer' } } } },
      });
    } finally {
      await rmdir(path);
      await run.dispose();
    }
  }));

it.each(['damaged row', 'missing key', 'unreadable journal'] as const)('keeps the answer with a %s', fault =>
  withCodexEngine(async engine => {
    const run = await startRun(engine, 'First message', { provedStarter: true });
    const path = journalPath(run.readRun()!.runId);
    const key = configuration.deviceLocalSecretKeyFile;
    const notices = ['First fixture notice', 'Middle fixture notice', 'Final fixture notice'];
    const expectedAnswer = {
      run: { inputTurns: { last: { result: { kind: 'text', value: 'The complete answer' } } } },
    };
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.replay!(notices.map(message => ({
        method: 'guardianWarning', params: { threadId: '$conversation', message },
      })));
      await engine.vendor.say('The complete answer');
      await engine.vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      await vi.waitFor(async () => {
        const original = JSON.stringify((await run.readAppTranscript()).transcript);
        for (const notice of notices) expect(original).toContain(notice);
      });
      if (fault === 'damaged row') {
        const lines = (await readFile(path, 'utf8')).split('\n');
        const parts = (JSON.parse(lines[1]!) as string).split('.');
        const tag = parts[3]!;
        parts[3] = (tag.startsWith('A') ? 'B' : 'A') + tag.slice(1);
        lines[1] = JSON.stringify(parts.join('.'));
        await writeFile(path, lines.join('\n'));
        const result = await run.readAppTranscript();
        expect(result).toMatchObject(expectedAnswer);
        const rows = JSON.stringify(result.transcript);
        expect(rows).toContain(notices[0]);
        expect(rows).not.toContain(notices[1]);
        expect(rows).toContain(notices[2]);
      } else {
        const displaced = fault === 'missing key' ? key : path;
        const backup = displaced + '.fixture-backup';
        await rename(displaced, backup);
        try {
          if (fault === 'unreadable journal') await mkdir(path);
          const result = await run.readAppTranscript();
          expect(result).toMatchObject(expectedAnswer);
          expect(result).not.toHaveProperty('transcript');
          if (fault === 'missing key') await expect(stat(key)).rejects.toMatchObject({ code: 'ENOENT' });
        } finally {
          if (fault === 'unreadable journal') await rmdir(path);
          await rename(backup, displaced);
        }
      }
    } finally {
      await run.dispose();
    }
  }));

it('does not journal a detached task Run', () => withCodexEngine(async engine => {
  const run = await startRun(engine, 'Name the fixture', { sessionTitle: true, bounded: true, provedStarter: true });
  const path = journalPath(run.readRun()!.runId);
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!([{ method: 'guardianWarning', params: {
      threadId: '$conversation', message: 'A fixture notice outside the journal policy',
    } }]);
    await engine.vendor.say('Fixture title');
    await engine.vendor.finishTurn();
    expect(await run.outcome()).toMatchObject({ status: 'completed' });
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await run.dispose();
  }
}));

it('refuses a detached Voice Run before writing any journal', () => withCodexEngine(async engine => {
  const directory = join(configuration.happyHomeDir, 'tmp',
    resolveReleaseRingScopedBasename('daemon-execution-runs', configuration.publicReleaseRing));
  const readJournals = async () => {
    const rows = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    return rows.filter(name => name.startsWith('transcript-')).sort();
  };
  const existing = await readJournals();
  await expect(startRun(engine, 'A detached voice turn', { voice: true, provedStarter: true }))
    .rejects.toMatchObject({ code: 'execution_run_not_allowed' });
  expect(await readJournals()).toEqual(existing);
}));

it('journals native notices after resuming the detached Run', () => withCodexEngine(async engine => {
  const run = await startRun(engine, 'First message', { provedStarter: true });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.say('The first answer');
    await engine.vendor.finishTurn();
    expect(await run.outcome()).toMatchObject({ status: 'completed' });

    const reopened = await run.reopenAfterHostExit('Continue the work');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
      await engine.vendor.replay!([{ method: 'guardianWarning', params: {
        threadId: '$conversation', message: 'A distinct fixture notice after reopening',
      } }]);
      await engine.vendor.say('The resumed answer');
      await engine.vendor.finishTurn();
      expect(await reopened.outcome()).toMatchObject({ status: 'completed' });
      const response = await reopened.readAppTranscript();
      expect(JSON.stringify(response.transcript)).toContain('A distinct fixture notice after reopening');
      expect(response.run.inputTurns?.last?.result).toMatchObject({ kind: 'text', value: 'The resumed answer' });
    } finally {
      await reopened.dispose();
    }
  } finally {
    await run.dispose();
  }
}));

it('discards a late journal append after deleting the Run', () => withCodexEngine(async engine => {
  const run = await startRun(engine, 'First message', { provedStarter: true });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const { runId, sidechainId } = run.readRun()!;
    const publish = createDetachedExecutionRunTranscriptPublisher(runId, sidechainId);
    const path = journalPath(runId);
    await publish('codex', { type: 'message', message: 'Before deletion' });
    expect((await stat(path)).size).toBeGreaterThan(0);
    await run.stopAppRun();
    expect(await run.deleteAppRun()).toEqual({ success: true });
    await publish('codex', { type: 'message', message: 'Late row' });
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await run.dispose();
  }
}));
