import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { pruneRetainedVersions } from './pruneRetainedVersions.js';

describe('installed CLI payload retention', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.skipIf(process.platform === 'win32')('keeps an older payload while its runner is alive and prunes it after exit', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-live-payload-'));
    const versions = join(home, 'cli', 'versions');
    const ids = ['4.0.0', '3.0.0', '2.0.0', '1.0.0'];
    const retain = (orderedVersionIdsNewestFirst: string[]) => pruneRetainedVersions({
      componentId: 'happier-cli', processEnv: { HAPPIER_HOME_DIR: home },
      orderedVersionIdsNewestFirst, currentVersionId: '4.0.0', previousVersionId: '3.0.0',
    });

    try {
      const tools = join(home, 'tools');
      await mkdir(tools);
      // The script has no open file after startup. Keep unrelated mount diagnostics out of this argv check.
      await writeFile(join(tools, 'lsof'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      vi.stubEnv('PATH', `${tools}:${process.env.PATH}`);
      for (const id of ids) await mkdir(join(versions, id), { recursive: true });
      const script = join(versions, '1.0.0', 'entry.mjs');
      await writeFile(script, 'process.send("ready"); setInterval(() => {}, 1000);');
      const child = spawn(process.execPath, [script], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      const exited = new Promise<void>((resolve) => child.once('close', () => resolve()));
      try {
        await new Promise<void>((resolve, reject) => {
          child.once('message', () => resolve());
          child.once('error', reject);
          child.once('exit', (code) => reject(new Error(`Runner exited before it reported readiness (${code})`)));
        });
        expect(await retain(ids)).toMatchObject({ prunedVersionIds: ['2.0.0'], skippedVersionIds: ['1.0.0'] });
        expect((await readdir(versions)).sort()).toEqual(['1.0.0', '3.0.0', '4.0.0']);
      } finally {
        child.kill();
        await exited;
      }
      expect((await retain(['4.0.0', '3.0.0', '1.0.0'])).prunedVersionIds).toEqual(['1.0.0']);
      expect((await readdir(versions)).sort()).toEqual(['3.0.0', '4.0.0']);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32').each(['open', 'unobservable'] as const)('leaves old files on disk when their use is %s', async (observation) => {
    const home = await mkdtemp(join(tmpdir(), 'happier-payload-use-'));
    const versions = join(home, 'cli', 'versions');
    const ids = ['3.0.0', '2.0.0', '1.0.0'];
    const warnings: string[] = [];
    try {
      const tools = join(home, 'tools');
      await mkdir(tools);
      for (const id of ids) await mkdir(join(versions, id), { recursive: true });
      vi.stubEnv('PATH', `${tools}:${process.env.PATH}`);
      vi.stubEnv('payload_open_file', join(versions, '1.0.0', 'happier'));
      await writeFile(join(tools, 'lsof'), observation === 'open'
        ? '#!/bin/sh\nprintf "p1234\\nn%s\\n" "$payload_open_file"\n'
        : '#!/bin/sh\nprintf "lsof: permission denied\\n" >&2\nexit 1\n', { mode: 0o755 });

      const result = await pruneRetainedVersions({
        componentId: 'happier-cli', processEnv: { HAPPIER_HOME_DIR: home },
        orderedVersionIdsNewestFirst: ids, currentVersionId: '3.0.0', previousVersionId: '2.0.0',
        onWarning: (message) => { warnings.push(message); },
      });
      expect(result).toMatchObject({ prunedVersionIds: [], skippedVersionIds: ['1.0.0'] });
      expect((await readdir(versions)).sort()).toEqual([...ids].sort());
      expect(warnings).toHaveLength(observation === 'unobservable' ? 1 : 0);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
