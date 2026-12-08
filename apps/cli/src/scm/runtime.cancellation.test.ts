import { EventEmitter } from 'node:events';
import { fstatSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { withTempDir } from '@/testkit/fs/tempDir';

import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  children: [] as EventEmitter[],
  terminateProcessTree: vi.fn(),
  spawn: vi.fn(),
}));

vi.mock('child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('child_process')>()),
  spawn: mocks.spawn,
}));

vi.mock('@/processes/terminate/terminateProcessTree', () => ({
  terminateProcessTree: mocks.terminateProcessTree,
}));

import { runScmCommand } from './runtime';
import { gitCheckpointAdapter, resolveGitCheckpointBackendContext } from './checkpoints/gitCheckpointAdapter';
import { buildRepositoryCheckpointRefs } from './checkpoints/refs';
import { logger } from '@/ui/logger';
import { runWithScmCommandOperation } from './commandOperation';

type FakeChild = EventEmitter & Readonly<{
  pid: number;
  stdout: EventEmitter;
  stderr: EventEmitter;
  stdin: Readonly<{
    writable: boolean;
    destroyed: boolean;
    once: () => void;
    write: () => void;
    end: () => void;
  }>;
  kill: () => boolean;
}>;

function createFakeChild(pid: number): FakeChild {
  const child = new EventEmitter() as FakeChild;
  Object.assign(child, {
    pid,
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    stdin: { writable: true, destroyed: false, once: () => undefined, write: () => undefined, end: () => undefined },
    kill: () => true,
  });
  return child;
}

describe('runScmCommand cancellation', () => {
  it.each(['timeout', 'output_limit_exact', 'output_limit_overflow'] as const)(
    'settles a buffered command after owned process cleanup (%s)', async reason => {
      const child = createFakeChild(41009);
      mocks.spawn.mockReset(); mocks.spawn.mockReturnValue(child);
      let settleCleanup!: () => void;
      mocks.terminateProcessTree.mockReset();
      mocks.terminateProcessTree.mockReturnValue(new Promise<void>(resolve => { settleCleanup = resolve; }));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        let completed = false;
        const command = runScmCommand({ bin: 'git', cwd: process.cwd(), args: ['diff'], maxOutputBytes: 4,
          ...(reason === 'timeout' ? { timeoutMs: 1_000 } : {}) })
          .then(result => { completed = true; return result; });
        if (reason === 'timeout') {
          await vi.advanceTimersByTimeAsync(1_000);
        } else if (reason === 'output_limit_exact') {
          child.stdout.emit('data', Buffer.from('diff'));
          child.stdout.emit('data', Buffer.from(' overflow'));
        } else {
          child.stdout.emit('data', Buffer.from('diff overflow'));
        }
        child.emit('close', null, 'SIGTERM');
        await vi.advanceTimersByTimeAsync(0);
        expect(completed).toBe(false);
        settleCleanup();
        expect(await command).toMatchObject({ success: false, signal: 'SIGTERM', aborted: false,
          stdout: reason === 'timeout' ? '' : 'diff',
          timedOut: reason === 'timeout', outputLimitExceeded: reason !== 'timeout' });
      } finally { vi.useRealTimers(); }
    },
  );

  it.each(['abort', 'stderr_limit', 'timeout'] as const)('retains command budgets and closes an owned stdout file after process cleanup (%s)', async reason => {
    await withTempDir('happier-scm-owned-stdout-', async directory => {
      const child = createFakeChild(41008);
      mocks.spawn.mockReset(); mocks.spawn.mockReturnValue(child);
      let settleCleanup!: () => void;
      mocks.terminateProcessTree.mockReset();
      mocks.terminateProcessTree.mockReturnValue(new Promise<void>(resolve => { settleCleanup = resolve; }));
      const controller = new AbortController();
      if (reason === 'timeout') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        let completed = false;
        const command = runScmCommand({ bin: 'git', cwd: directory, args: ['log'],
          stdoutFilePath: join(directory, 'listing'), maxOutputBytes: 4, signal: controller.signal,
          ...(reason === 'timeout' ? { timeoutMs: 15_000 } : {}) })
          .then(result => { completed = true; return result; });
        const options = mocks.spawn.mock.calls[0]?.[2] as { stdio: (string | number)[] };
        const descriptor = options.stdio[1];
        if (typeof descriptor !== 'number') throw new Error('Expected a native stdout descriptor');
        if (reason === 'abort') controller.abort();
        else if (reason === 'stderr_limit') child.stderr.emit('data', Buffer.from('large stderr'));
        else await vi.advanceTimersByTimeAsync(15_000);
        child.emit('close', null);
        await Promise.resolve();
        expect(completed).toBe(false);
        expect(fstatSync(descriptor).isFile()).toBe(true);
        settleCleanup();
        expect(await command).toMatchObject({ success: false, stdout: '',
          outputLimitExceeded: reason === 'stderr_limit', timedOut: reason === 'timeout' });
        expect(() => fstatSync(descriptor)).toThrow();
      } finally { vi.useRealTimers(); }
    });
  });

  it.each([false, true])('settles a streamed read after owned cleanup and honors late cancellation (%s)', async (cancelAfterClose) => {
    const child = createFakeChild(41006);
    mocks.spawn.mockReset();
    mocks.spawn.mockReturnValue(child);
    let settleCleanup!: () => void;
    mocks.terminateProcessTree.mockReset();
    mocks.terminateProcessTree.mockReturnValue(new Promise<void>((resolve) => { settleCleanup = resolve; }));
    const chunks: string[] = [];
    let completed = false;
    const controller = new AbortController();
    const command = runScmCommand({
      bin: 'git', cwd: process.cwd(), args: ['log'], maxOutputBytes: 4,
      signal: controller.signal,
      stdoutConsumer: chunk => { chunks.push(Buffer.from(chunk).toString()); return 'stop'; },
    }).then(result => { completed = true; return result; });
    // Settlement in the admitted prefix takes precedence over older bytes in
    // the same OS chunk; no larger output boundary is needed.
    child.stdout.emit('data', Buffer.from('factold-history'));
    child.emit('close', null);
    if (cancelAfterClose) controller.abort();
    await Promise.resolve();
    expect(completed).toBe(false);
    expect(chunks).toEqual(['fact']);
    settleCleanup();
    expect(await command).toMatchObject({ success: !cancelAfterClose, stdout: '', outputLimitExceeded: false, stoppedEarly: true, exitCode: -1 });
  });

  it('keeps streaming cancellation distinct from a successful consumer stop', async () => {
    const child = createFakeChild(41007);
    mocks.spawn.mockReset();
    mocks.spawn.mockReturnValue(child);
    mocks.terminateProcessTree.mockReset();
    mocks.terminateProcessTree.mockImplementation(async () => { queueMicrotask(() => child.emit('close', null)); });
    const controller = new AbortController();
    const command = runScmCommand({
      bin: 'git', cwd: process.cwd(), args: ['log'], signal: controller.signal,
      stdoutConsumer: () => { controller.abort(); return 'stop'; },
    });
    child.stdout.emit('data', Buffer.from('fact'));
    expect(await command).toMatchObject({ success: false });
  });

  it('captures checkpoints when staging exceeds the former 15-second command cutoff', async () => {
    await withTempDir('happier-scm-checkpoint-budget-', async cwd => {
      await mkdir(join(cwd, '.git'));
      const treeOid = 'a'.repeat(40);
      const commitOid = 'b'.repeat(40);
      let stageStarted!: () => void;
      const staging = new Promise<void>(resolve => { stageStarted = resolve; });
      mocks.spawn.mockReset();
      mocks.spawn.mockImplementation((_command: string, args: readonly string[]) => {
        const child = createFakeChild(41005);
        if (args.includes('add')) {
          setTimeout(() => child.emit('close', 0), 16_000);
          stageStarted();
        } else {
          queueMicrotask(() => {
            // Checkpoint discovery returns the root, index and evidence paths in one call.
            const output = args.includes('--show-toplevel') ? [cwd, '.git/index', '.git/happier/checkpoint-evidence'].join('\n')
              : args.includes('rev-parse') || args.includes('commit-tree') ? commitOid
              : args.includes('write-tree') ? treeOid : '';
            if (output) child.stdout.emit('data', Buffer.from(`${output}\n`));
            child.emit('close', 0);
          });
        }
        return child;
      });
      mocks.terminateProcessTree.mockReset();
      mocks.terminateProcessTree.mockImplementation(async (child: FakeChild) => child.emit('close', null, 'SIGTERM'));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const refs = buildRepositoryCheckpointRefs({ scopeId: `budget:${cwd}`, messageId: 'message', turnId: 'turn' });
        if (!refs.messageStart || !refs.turnStart) throw new Error('Missing checkpoint refs');
        const checkpointRef = refs.messageStart;
        const operation = resolveGitCheckpointBackendContext({ cwd }).then(async (context) => ({
          context,
          capture: context ? await gitCheckpointAdapter.capture({ context, checkpointRef }) : null,
          alias: context ? await gitCheckpointAdapter.alias({ context, sourceRef: checkpointRef, targetRef: refs.turnStart! }) : null,
        }));
        // Private-index setup uses real filesystem I/O before staging starts.
        await Promise.race([staging, operation]);
        await vi.advanceTimersByTimeAsync(16_000);
        expect(await operation).toMatchObject({ context: { detection: { rootPath: cwd } },
          capture: { success: true, checkpointRef, treeSha: treeOid, commitSha: commitOid },
          alias: { success: true, sourceRef: checkpointRef, targetRef: refs.turnStart, commitSha: commitOid } });
      } finally {
        vi.useRealTimers();
        mocks.spawn.mockReset();
        mocks.terminateProcessTree.mockReset();
      }
    });
  });

  it('stops checkpoint staging on the containing capture signal', async () => {
    await withTempDir('happier-scm-checkpoint-cancel-', async cwd => {
      await mkdir(join(cwd, '.git'));
      const controller = new AbortController();
      let stageStarted!: (child: FakeChild) => void;
      const staging = new Promise<FakeChild>(resolve => { stageStarted = resolve; });
      mocks.spawn.mockReset();
      mocks.spawn.mockImplementation((_command: string, args: readonly string[]) => {
        const child = createFakeChild(41009);
        queueMicrotask(() => {
          if (args.includes('add')) { stageStarted(child); return; }
          // Without pre-discovered paths, the private-index owner asks Git for the index path.
          if (args.includes('rev-parse') && args.includes('--git-path')) {
            child.stdout.emit('data', Buffer.from('.git/index\n'));
          }
          child.emit('close', 0);
        });
        return child;
      });
      mocks.terminateProcessTree.mockReset();
      mocks.terminateProcessTree.mockImplementation(async (child: FakeChild) => child.emit('close', null, 'SIGTERM'));
      try {
        const checkpointRef = buildRepositoryCheckpointRefs({ scopeId: 'cancel-capture', turnId: 'turn' }).turnFinal!;
        const capture = gitCheckpointAdapter.capture({ context: { cwd, projectKey: 'cancel-capture',
          detection: { isRepo: true, rootPath: cwd, mode: '.git' }, signal: controller.signal }, checkpointRef });
        const stagedChild = await Promise.race([staging, capture.then(() => null)]);
        if (!stagedChild) throw new Error('Checkpoint capture settled before staging');
        controller.abort();
        // Drain the fake child even when the signal fails to reach the terminator.
        const stopped = mocks.terminateProcessTree.mock.calls.some(([child]) => child === stagedChild);
        if (!stopped) stagedChild.emit('close', null, 'SIGTERM');
        expect(await capture).toMatchObject({ success: false, receipts: [] });
        expect(stopped).toBe(true);
      } finally {
        mocks.spawn.mockReset();
        mocks.terminateProcessTree.mockReset();
      }
    });
  });

  it.each(['timeout', 'signal'] as const)('retains and logs the terminal cause of silent Git failure (%s)', async reason => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const child = createFakeChild(41010);
    mocks.spawn.mockReset(); mocks.spawn.mockReturnValue(child);
    mocks.terminateProcessTree.mockReset();
    mocks.terminateProcessTree.mockImplementation(async () => { child.emit('close', null, 'SIGKILL'); });
    const logged = vi.spyOn(logger, 'warnLocalFile');
    try {
      const command = runScmCommand({ bin: 'git', cwd: process.cwd(), args: ['add', '-A', '--', '.'], timeoutMs: 15_000 });
      if (reason === 'timeout') await vi.advanceTimersByTimeAsync(15_000);
      else child.emit('close', null, 'SIGKILL');
      const result = await command;
      expect(result).toMatchObject({ success: false, exitCode: -1, timedOut: reason === 'timeout', signal: 'SIGKILL',
        commandKind: 'add', elapsedMs: expect.any(Number) });
      expect(logged).toHaveBeenCalledWith('[SCM] Command failed', expect.objectContaining({
        commandKind: 'add', timedOut: reason === 'timeout', signal: 'SIGKILL', exitCode: -1, elapsedMs: expect.any(Number),
      }));
    } finally { logged.mockRestore(); vi.useRealTimers(); }
  });

  it('uses the containing operation signal instead of a subordinate explicit deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const child = createFakeChild(41011);
    const killed = vi.fn(() => { child.emit('close', null, 'SIGKILL'); return true; });
    Object.assign(child, { kill: killed });
    mocks.spawn.mockReset(); mocks.spawn.mockReturnValue(child);
    const controller = new AbortController();
    mocks.terminateProcessTree.mockReset();
    mocks.terminateProcessTree.mockImplementation(async () => child.emit('close', null, 'SIGTERM'));
    try {
      const command = runWithScmCommandOperation(controller.signal, () => runScmCommand({
        bin: 'git', cwd: process.cwd(), args: ['status'], timeoutMs: 10_000,
      }));
      await vi.advanceTimersByTimeAsync(16_000);
      expect(killed).not.toHaveBeenCalled();
      controller.abort();
      expect(await command).toMatchObject({ success: false, aborted: true, timedOut: false, signal: 'SIGTERM' });
    } finally { vi.useRealTimers(); }
  });

  it('does not spawn when the operation was already aborted', async () => {
    mocks.spawn.mockReset();
    mocks.terminateProcessTree.mockReset();
    const controller = new AbortController();
    controller.abort();

    await expect(runScmCommand({
      bin: 'git',
      cwd: process.cwd(),
      args: ['log'],
      signal: controller.signal,
    })).resolves.toEqual(expect.objectContaining({
      success: false,
      stderr: 'SCM command was aborted',
    }));
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.terminateProcessTree).not.toHaveBeenCalled();
  });

  it('terminates every command sharing an AbortSignal through the process-tree owner', async () => {
    const children = [createFakeChild(41001), createFakeChild(41002)];
    mocks.spawn.mockReset();
    mocks.spawn.mockImplementation(() => {
      const child = children[mocks.spawn.mock.calls.length - 1];
      if (!child) throw new Error('Unexpected SCM spawn');
      return child;
    });
    mocks.terminateProcessTree.mockReset();
    mocks.terminateProcessTree.mockImplementation(async (child: FakeChild) => {
      queueMicrotask(() => child.emit('close', null));
    });
    const controller = new AbortController();

    const commands = [
      runScmCommand({ bin: 'git', cwd: process.cwd(), args: ['log'], signal: controller.signal }),
      runScmCommand({ bin: 'git', cwd: process.cwd(), args: ['log'], signal: controller.signal }),
    ];
    controller.abort();
    const results = await Promise.all(commands);

    expect(mocks.terminateProcessTree.mock.calls.map(([child]) => child)).toEqual(children);
    expect(results).toEqual([
      expect.objectContaining({ success: false }),
      expect.objectContaining({ success: false }),
    ]);
  });

  it('responds once to a complete acknowledgement split across stdout chunks', async () => {
    const child = createFakeChild(41003);
    mocks.spawn.mockReset();
    mocks.spawn.mockReturnValue(child);
    const write = vi.spyOn(child.stdin, 'write');
    const end = vi.spyOn(child.stdin, 'end');
    const respond = vi.fn(async () => 'commit\n');
    const command = runScmCommand({
      bin: 'git', cwd: process.cwd(), args: ['update-ref', '--stdin'], stdin: 'prepare\n',
      stdinInteraction: { readyLine: 'prepare: ok', respond },
    });
    expect(write.mock.calls).toEqual([['prepare\n']]);
    expect(end).not.toHaveBeenCalled();
    child.stdout.emit('data', Buffer.from('not prepare: ok\nprepa'));
    child.stdout.emit('data', Buffer.from('re: ok'));
    expect(respond).not.toHaveBeenCalled();
    child.stdout.emit('data', Buffer.from('\nprepare: ok\n'));
    await vi.waitFor(() => expect(end).toHaveBeenCalledOnce());
    expect(respond).toHaveBeenCalledOnce();
    expect(write.mock.calls).toEqual([['prepare\n'], ['commit\n']]);
    child.emit('close', 0);
    expect((await command).success).toBe(true);
  });

  it.each(['cancel', 'output_limit'] as const)('does not write a late response after %s and waits for owned process cleanup', async (reason) => {
    const child = createFakeChild(41004);
    mocks.spawn.mockReset();
    mocks.spawn.mockReturnValue(child);
    let settleCleanup!: () => void;
    mocks.terminateProcessTree.mockReset();
    mocks.terminateProcessTree.mockReturnValue(new Promise<void>((resolve) => { settleCleanup = resolve; }));
    let respond!: (value: string) => void;
    const response = new Promise<string>((resolve) => { respond = resolve; });
    const write = vi.spyOn(child.stdin, 'write');
    const controller = new AbortController();
    const command = runScmCommand({
      bin: 'git', cwd: process.cwd(), args: ['update-ref', '--stdin'], stdin: 'prepare\n',
      signal: controller.signal,
      ...(reason === 'output_limit' ? { maxOutputBytes: Buffer.byteLength('prepare: ok\n') } : {}),
      stdinInteraction: { readyLine: 'prepare: ok', respond: () => response },
    });
    child.stdout.emit('data', Buffer.from('prepare: ok\n'));
    await Promise.resolve();
    if (reason === 'cancel') controller.abort();
    else child.stdout.emit('data', Buffer.from('overflow\n'));
    // A command can have published successfully just before the cancellation was observed.
    child.emit('close', 0);
    let settled = false;
    void command.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    settleCleanup();
    expect(await command).toEqual(expect.objectContaining({ success: false, exitCode: -1, outputLimitExceeded: reason === 'output_limit' }));
    respond('commit\n');
    await response;
    await Promise.resolve();
    expect(write.mock.calls).toEqual([['prepare\n']]);
  });
});
