import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

/**
 * Puts a `systemctl` on PATH. The service owner first looks whether the command is there; a test computer
 * without systemd has none. Tests replace the spawn itself, so this file never runs.
 */
export function putSystemctlOnPath(script = 'exit 1'): Readonly<{ directory: string; restore: () => void }> {
  const directory = mkdtempSync(join(tmpdir(), 'happier-test-systemctl-'));
  writeFileSync(join(directory, 'systemctl'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  const previous = process.env.PATH;
  process.env.PATH = [directory, previous].filter(Boolean).join(delimiter);
  return {
    directory,
    restore: () => {
      if (previous === undefined) delete process.env.PATH;
      else process.env.PATH = previous;
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
