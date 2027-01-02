import { createHash } from 'node:crypto';
import { appendFile, mkdir, open, readdir, readFile, rename, rmdir, stat, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { createDetachedExecutionRunTranscriptPublisher } from '@/agent/runtime/bridges/executionRun/executionRunTranscriptPublisher';
import { configuration } from '@/configuration';
import { resolveReleaseRingScopedBasename } from '@/cli/runtime/publicReleaseChannel';
import { logger } from '@/ui/logger';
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
      const result = ExecutionRunGetResponseSchema.parse(reply).run.inputTurns?.last?.result;
      expect.soft(result, 'the final answer excludes the warning').toEqual({ kind: 'text', value: answer });
      if (surface === 'attached') {
        expect(JSON.stringify(run.readRunTranscriptSources().rows)).toContain(message);
      } else {
        await vi.waitFor(async () => {
          expect(JSON.stringify(ExecutionRunGetResponseSchema.parse(await run.readAppTranscript()).transcript), 'opt-in detached transcript').toContain(message);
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
        const page = ExecutionRunGetResponseSchema.parse(await run.readAppTranscript());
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
      expect(JSON.stringify(ExecutionRunGetResponseSchema.parse(await run.readAppTranscript()).transcript?.messages)).toContain(notice);
    });
    expect(await run.readAppTranscript({ accountId: 'installed-owner' })).not.toHaveProperty('transcript');
    expect(await run.readAppTranscript({ accountId: 'another-person' })).not.toHaveProperty('transcript');
    expect(await run.readAppTranscript({ omitRequester: true })).not.toHaveProperty('transcript');
    expect(await run.readAppTranscriptAfterHostExit({ accountId: 'installed-owner' }, 'installed-owner'))
      .toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
    const reopened = ExecutionRunGetResponseSchema.parse(
      await run.readAppTranscriptAfterHostExit(undefined, 'installed-owner'),
    );
    expect(JSON.stringify(reopened.transcript?.messages)).toContain(notice);
  } finally {
    await run.dispose();
  }
}));


it('appends bytes proportional to 3,000 lines and pages the latest version of each row', () =>
  withCodexEngine(async engine => {
    const run = await startRun(engine, 'First message', { provedStarter: true });
    const readPage = async (beforeSeq?: number) =>
      ExecutionRunGetResponseSchema.parse(await run.readAppTranscript({ beforeSeq })).transcript;
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      const initial = await readPage();
      expect(initial).toMatchObject({
        messages: [{ seq: 1, messageRole: 'user', content: {
          t: 'plain', v: { role: 'user', content: { type: 'text', text: 'First message' } },
        } }],
        hasMore: false,
        nextBeforeSeq: null,
      });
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
      const recent = (await readPage())!;
      expect(recent.messages).toHaveLength(150);
      expect(recent).toMatchObject({ hasMore: true, nextBeforeSeq: 152 });
      expect(recent.messages.at(-1)).toMatchObject({ id: 'row-299', seq: 301 });
      const earlier = (await readPage(recent.nextBeforeSeq!))!;
      expect(earlier).toMatchObject({ hasMore: true, nextBeforeSeq: 2 });
      expect(earlier.messages).toHaveLength(150);
      expect(earlier.messages[0]).toMatchObject({ id: 'row-000', seq: 2, content: {
        t: 'plain', v: { content: { data: { message: 'Latest version' } } },
      } });
      expect(earlier.messages.at(-1)).toMatchObject({ id: 'row-149', seq: 151 });
      const oldest = await readPage(earlier.nextBeforeSeq!);
      expect(oldest).toEqual(initial);

      await write(300, 'Interrupted version');
      await truncate(path, (await stat(path)).size - 1);
      expect((await readPage())?.messages.some(row => row.id === 'row-300')).toBe(false);
      await write(301, 'Next complete version');
      const afterAppend = (await readPage())!.messages;
      expect(afterAppend.some(row => row.id === 'row-300')).toBe(false);
      expect(afterAppend.at(-1)).toMatchObject({ id: 'row-301', seq: 302 });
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
      const initial = ExecutionRunGetResponseSchema.parse(await run.readAppTranscript()).transcript;
      const backup = path + '.fixture-backup';
      await rename(path, backup);
      try {
        await mkdir(path);
        const warnings = vi.spyOn(logger, 'warn');
        try {
          for (const step of codexTool.steps) {
            const toolFrames = step.frames.filter(frame => 'item' in frame.params && frame.params.item?.type === 'commandExecution');
            await engine.vendor.replay!(toolFrames);
          }
          await engine.vendor.say('The complete answer');
          await engine.vendor.finishTurn();
          expect(await run.outcome()).toMatchObject({ status: 'completed' });
          await vi.waitFor(() => expect(warnings).toHaveBeenCalledWith(
            '[ExecutionRun] Could not append detached transcript', expect.objectContaining({ code: expect.any(String) }),
          ));
          if (kind === 'bounded') {
            await run.waitForRunTerminal();
            expect(run.readRun()).toMatchObject({ status: 'succeeded' });
          }
          expect(await run.readAppRun()).toMatchObject({
            run: { inputTurns: { last: { result: { kind: 'text', value: 'The complete answer' } } } },
          });
        } finally {
          warnings.mockRestore();
          await rmdir(path);
        }
      } finally {
        await rename(backup, path);
      }
      expect(ExecutionRunGetResponseSchema.parse(await run.readAppTranscript()).transcript).toEqual(initial);
    } finally {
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
      const original = await vi.waitFor(async () => {
        const { transcript } = ExecutionRunGetResponseSchema.parse(await run.readAppTranscript());
        for (const notice of notices) expect(JSON.stringify(transcript)).toContain(notice);
        return transcript!.messages;
      });
      if (fault === 'damaged row') {
        const lines = (await readFile(path, 'utf8')).trimEnd().split('\n');
        // This fixture writes every row once, in the order returned by the transcript.
        expect(lines).toHaveLength(original.length);
        const noticeIndex = original.findIndex(row => JSON.stringify(row.content).includes(notices[1]!));
        const personIndex = original.findIndex(row =>
          row.messageRole === 'user' && JSON.stringify(row.content).includes('First message'));
        expect(noticeIndex).toBeGreaterThanOrEqual(0);
        expect(personIndex).toBeGreaterThanOrEqual(0);

        lines[noticeIndex] = JSON.stringify('invalid journal record');
        await writeFile(path, lines.join('\n') + '\n');
        const withDamagedNotice = ExecutionRunGetResponseSchema.parse(await run.readAppTranscript());
        expect(withDamagedNotice).toMatchObject(expectedAnswer);
        expect(withDamagedNotice.transcript?.messages.map(row => row.id)).toEqual(
          original.filter((_, index) => index !== noticeIndex).map(row => row.id),
        );
        const noticeRows = JSON.stringify(withDamagedNotice.transcript);
        expect(noticeRows).toContain(notices[0]);
        expect(noticeRows).not.toContain(notices[1]);
        expect(noticeRows).toContain(notices[2]);

        lines[personIndex] = JSON.stringify('invalid journal record');
        await writeFile(path, lines.join('\n') + '\n');
        const withDamagedPerson = ExecutionRunGetResponseSchema.parse(await run.readAppTranscript());
        expect(withDamagedPerson).toMatchObject(expectedAnswer);
        const survivingIds = original.filter((_, index) => index !== noticeIndex && index !== personIndex).map(row => row.id);
        expect(withDamagedPerson.transcript?.messages.map(row => row.id)).toEqual(survivingIds);

        const followUp = 'Continue after the damaged journal';
        const reopened = await run.reopenAfterHostExit(followUp);
        try {
          await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
          const beforeAnswer = ExecutionRunGetResponseSchema.parse(await reopened.readAppTranscript()).transcript!.messages;
          expect(beforeAnswer.slice(0, -1).map(row => row.id)).toEqual(survivingIds);
          expect(beforeAnswer.at(-1)).toMatchObject({
            messageRole: 'user', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: followUp } } },
          });
          await engine.vendor.say('The follow-up answer');
          await engine.vendor.finishTurn();
          expect(await reopened.outcome()).toMatchObject({ status: 'completed' });
          const afterAnswer = ExecutionRunGetResponseSchema.parse(await reopened.readAppTranscript());
          expect(afterAnswer.run.inputTurns?.last?.result).toEqual({ kind: 'text', value: 'The follow-up answer' });
          expect(afterAnswer.transcript?.messages.filter(row => row.messageRole === 'user')).toEqual(beforeAnswer.slice(-1));
        } finally {
          await reopened.dispose();
        }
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
      const response = ExecutionRunGetResponseSchema.parse(await reopened.readAppTranscript());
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
