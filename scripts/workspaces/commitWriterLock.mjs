import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitIn } from './commitProducerClosure.mjs';

export function commitGateLockPath(repo) {
  const common = gitIn(repo)(['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
  return join(common, 'p03-commit-partial.lock');
}

async function withRefLock({ repo, lane }, flag, run) {
  if (process.platform === 'win32') return await run(); // Git's ref CAS is atomic.
  const lock = commitGateLockPath(repo);
  const marker = `${lock}.holder`;
  const fd = openSync(lock, 'a');
  const exclusive = flag === '-x';
  let marked = false;
  const waiting = exclusive && setTimeout(() => {
    let owner = '';
    try {
      owner = ` (${readFileSync(marker, 'utf8').trim()})`;
    } catch (error) {
      if (error.code !== 'ENOENT') owner = ` (holder unavailable: ${error.message})`;
    }
    console.error(`Waiting for commit publication lock${owner}`);
  }, 3000);
  waiting?.unref?.();
  try {
    try {
      const child = spawn('flock', [flag, '3'], {
        cwd: repo, stdio: ['ignore', 'ignore', 'inherit', fd],
      });
      const [code, signal] = await once(child, 'exit');
      if (code !== 0) throw new Error(`commit gate: flock failed (${signal ?? code})`);
      if (exclusive) {
        try {
          writeFileSync(marker, JSON.stringify({ pid: process.pid, lane: lane ?? null, startedAt: new Date().toISOString() }));
          marked = true;
        } catch (error) {
          console.error(`commit gate: could not write holder marker: ${error.message}`);
        }
      }
    } catch (error) {
      if (error.code !== 'ENOENT' || error.path !== 'flock') throw error;
      console.error('commit gate: no flock on this host; using Git ref compare-and-swap');
    } finally {
      clearTimeout(waiting);
    }
    return await run();
  } finally {
    try {
      if (marked) rmSync(marker, { force: true });
    } catch (error) {
      console.error(`commit gate: could not remove holder marker: ${error.message}`);
    } finally {
      closeSync(fd);
    }
  }
}

export function withCommitLock(options, run) {
  return withRefLock(options, '-x', run);
}

export function withStableCommitRef(options, run) {
  return withRefLock(options, '-s', run);
}
