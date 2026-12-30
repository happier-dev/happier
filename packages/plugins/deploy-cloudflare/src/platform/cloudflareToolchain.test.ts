import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { cloudflareContainerToolchain } from './cloudflareToolchain.js';

it.skipIf(process.platform === 'win32')('writes the failing preparation command after its output in the Linux container log', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cloudflare-toolchain-test-'));
  try {
    await writeFile(join(directory, 'npm'), '#!/bin/sh\nprintf "cannot reach fixture registry\\n" >&2\nexit 17\n', { mode: 0o755 });
    const output = spawnSync(process.execPath, ['--input-type=module'], {
      cwd: directory, input: cloudflareContainerToolchain(), encoding: 'utf8',
      env: { ...process.env, PATH: directory + ':' + process.env.PATH },
    });
    expect(output.status, output.stderr).toBe(17);
    expect(output.stderr.trimEnd().split('\n').slice(-2)).toEqual([
      'cannot reach fixture registry',
      'Cloudflare build command failed (exit 17): npm install Wrangler',
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
