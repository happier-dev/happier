import { lstatSync, mkdtempSync, rmSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { prepareTmuxSocketRoot, resolveMacOSTmuxSocketRoot } from './socketRoot';

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, mkdir: vi.fn(fs.mkdir) };
});

it.skipIf(process.getuid === undefined)('rejects a concurrently created unsafe socket root without changing its permissions', async () => {
  const home = mkdtempSync(join(tmpdir(), 'hp-tmux-root-'));
  const root = resolveMacOSTmuxSocketRoot(home, { platform: 'darwin', execPath: process.execPath, uid: process.getuid?.() });
  if (!root) throw new Error('Expected a managed socket root');

  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(mkdir).mockImplementationOnce(async (...args) => {
    await fs.mkdir(root, { mode: 0o755 });
    await fs.chmod(root, 0o755);
    return fs.mkdir(...args);
  });

  try {
    await expect(prepareTmuxSocketRoot(root)).rejects.toThrow();
    expect(lstatSync(root).mode & 0o777).toBe(0o755);
  } finally {
    rmSync(root, { force: true, recursive: true });
    rmSync(home, { force: true, recursive: true });
  }
});
