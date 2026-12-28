import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';

const writerScript = `
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import { once } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';

const { configuration } = await import('./src/configuration.ts');
const lockFile = configuration.settingsFile + '.lock';
const [mode, ownerPid] = process.argv.slice(2);
if (ownerPid) {
  // Inject an OS metadata denial while leaving the real process census and lock loop in use.
  const unavailable = file => String(file).endsWith('/environ')
    || (mode === 'unknown' && String(file) === '/proc/' + ownerPid + '/cmdline');
  const denial = () => Object.assign(new Error('Process metadata is unavailable'), { code: 'EACCES' });
  const open = fsPromises.open;
  const readFileSync = fs.readFileSync;
  let lockAttempts = 0;
  fsPromises.open = async (file, ...args) => {
    if (unavailable(file)) throw denial();
    const retried = file === lockFile && args[0] === 'wx' && ++lockAttempts === 2;
    try {
      return await open(file, ...args);
    } catch (error) {
      if (retried && error.code === 'EEXIST') process.send('waiting');
      throw error;
    }
  };
  fs.readFileSync = (file, ...args) => {
    if (unavailable(file)) throw denial();
    return readFileSync(file, ...args);
  };
  syncBuiltinESMExports();

  if (mode === 'timeout') {
    const setTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (callback, ms, ...args) => setTimeout(callback, ms === 100 ? 0 : ms, ...args);
  }
}

const { updateSettings } = await import('./src/persistence.ts');
if (mode === 'restarted') {
  // A container gives its main program the same PID at each start.
  fs.writeFileSync(lockFile, process.pid + '\\n');
  const beforeStart = new Date(Date.now() - process.uptime() * 1000 - 1000);
  fs.utimesSync(lockFile, beforeStart, beforeStart);
  await updateSettings(current => ({ ...current, onboardingCompleted: true }));
} else if (ownerPid) {
  const { classifyProcessByPid } = await import('./src/daemon/processInspection.ts');
  const owner = await classifyProcessByPid(Number(ownerPid));
  if (owner.kind !== (mode === 'unknown' ? 'unknown' : 'happy')) {
    throw new Error('Unexpected lock owner classification: ' + owner.kind);
  }
  await updateSettings(current => ({ ...current, restartSessionRunnersOnUpdate: true }));
} else {
  await updateSettings(async current => {
    process.send('holder-ready');
    await once(process, 'message');
    return { ...current, onboardingCompleted: true };
  });
}
process.disconnect();
`;

describe.skipIf(process.platform !== 'linux')('contended settings updates', () => {
  let home: string;
  beforeEach(async () => { home = await createTempDir('happier-settings-contention-'); });
  afterEach(async () => { await removeTempDir(home); });

  function startWriter(mode: 'holder' | 'aged' | 'unknown' | 'timeout' | 'restarted', ownerPid?: number) {
    const child = spawn(process.execPath, [
      '--conditions=happier-source', '--import', '../../packages/cli-common/registerSourceRuntime.mjs',
      '--input-type=module', '-e', writerScript, 'bin/happier.mjs', mode, ...(ownerPid ? [String(ownerPid)] : []),
    ], { env: { ...process.env, HAPPIER_HOME_DIR: home }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    let stderr = '';
    if (!child.stderr) throw new Error('Expected the settings writer stderr pipe');
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const exited = once(child, 'close').then(([code]) => ({ code, stderr }));
    return {
      child,
      exited,
      progress: Promise.race([once(child, 'message').then(([message]) => message), exited]),
    };
  }

  async function stopWriter(writer: ReturnType<typeof startWriter>) {
    if (writer.child.exitCode === null && writer.child.signalCode === null) writer.child.kill();
    await writer.exited;
  }

  it.each(['aged', 'unknown'] as const)('preserves both writes when the live lock owner is %s', async mode => {
    const holder = startWriter('holder');
    let contender: ReturnType<typeof startWriter> | undefined;
    try {
      expect(await holder.progress).toBe('holder-ready');
      const settings = join(home, 'settings.json');
      if (mode === 'aged') {
        const old = new Date(Date.now() - 11_000);
        await utimes(settings + '.lock', old, old);
      }

      expect(holder.child.pid).toBeDefined();
      contender = startWriter(mode, holder.child.pid);
      // The contender has retried with the first ownership decision, or already written.
      const outcome = await contender.progress;
      if (outcome !== 'waiting') expect(outcome).toMatchObject({ code: 0 });
      holder.child.send('publish');

      expect(await holder.exited).toMatchObject({ code: 0 });
      expect(await contender.exited).toMatchObject({ code: 0 });
      expect(JSON.parse(await readFile(settings, 'utf8'))).toMatchObject({
        onboardingCompleted: true,
        restartSessionRunnersOnUpdate: true,
      });
    } finally {
      await Promise.all([stopWriter(holder), ...(contender ? [stopWriter(contender)] : [])]);
    }
  });

  it('recovers a lock an earlier program with the same PID left behind', async () => {
    const writer = startWriter('restarted');
    try {
      expect(await writer.exited).toMatchObject({ code: 0 });
      expect(JSON.parse(await readFile(join(home, 'settings.json'), 'utf8'))).toMatchObject({ onboardingCompleted: true });
    } finally {
      await stopWriter(writer);
    }
  });

  it('reports the lock path and live PID when the retry budget expires', async () => {
    const holder = startWriter('holder');
    let contender: ReturnType<typeof startWriter> | undefined;
    try {
      expect(await holder.progress).toBe('holder-ready');
      expect(holder.child.pid).toBeDefined();
      contender = startWriter('timeout', holder.child.pid);
      const result = await contender.exited;
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(join(home, 'settings.json.lock'));
      expect(result.stderr).toContain(`PID ${holder.child.pid}`);
      expect(result.stderr).toContain('after 5 seconds');
    } finally {
      await Promise.all([stopWriter(holder), ...(contender ? [stopWriter(contender)] : [])]);
    }
  });
});
