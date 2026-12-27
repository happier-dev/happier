import { expect, it, vi } from 'vitest';

import { TmuxUtilities } from './TmuxUtilities';
import { pasteTextViaTmuxBuffer } from './typeText';

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return {
    ...actual,
    spawn: (_command: string, _args: string[], options: import('child_process').SpawnOptions) =>
      actual.spawn(process.execPath, ['-e', 'process.exitCode = 1'], options),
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
