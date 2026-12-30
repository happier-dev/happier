import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';

import { TmuxUtilities } from './TmuxUtilities';
import { pasteTextViaTmuxBuffer } from './typeText';

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return {
    ...actual,
    spawn: (_command: string, args: string[], options: import('child_process').SpawnOptions) => {
      if (!args.includes('capture-pane')) {
        return actual.spawn(process.execPath, ['-e', 'process.exitCode = 1'], options);
      }
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough() });
      queueMicrotask(() => {
        for (const byte of Buffer.from('café 🎉\n')) child.stdout.write(Buffer.from([byte]));
        child.stdout.end();
      });
      child.stdout.once('end', () => child.emit('close', 0));
      return child;
    },
  };
});

it('returns a load failure when the tmux process closes the prompt pipe early', async () => {
  const tmux = new TmuxUtilities('session');
  const result = await pasteTextViaTmuxBuffer({
    executor: (args, options) => tmux.executeTmuxCommand([...args], undefined, undefined, undefined, undefined, options?.stdin),
    target: 'session:@1',
    bufferName: 'prompt',
    text: 'a'.repeat(1024 * 1024),
  });
  expect(result).toMatchObject({ success: false, reason: 'load_failed', phase: 'before_write' });
});

it('captures pane text when accented and emoji characters span pipe chunks', async () => {
  await expect(new TmuxUtilities('session').captureCurrentInput()).resolves.toBe('café 🎉');
});
