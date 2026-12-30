import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';

import { listPanes } from './actions';

vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawn: () => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough() });
    queueMicrotask(() => {
      const response = Buffer.from('[{"id":1,"title":"café 🎉"}]');
      for (const byte of response) child.stdout.write(Buffer.from([byte]));
      child.stdout.end();
    });
    child.stdout.once('end', () => child.emit('close', 0));
    return child;
  },
}));

it('preserves Zellij pane names that span UTF-8 output chunks', async () => {
  await expect(listPanes({ zellijBinary: '/tools/zellij', env: {} })).resolves.toEqual([
    { id: 1, title: 'café 🎉' },
  ]);
});
