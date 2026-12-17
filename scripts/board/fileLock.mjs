import { randomUUID } from 'node:crypto';
import { on } from 'node:events';
import { watch } from 'node:fs';
import fs from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

function holderIsAlive(holder) {
  if (!Number.isSafeInteger(holder.pid) || holder.pid <= 0 || holder.hostname !== hostname()) {
    throw new Error('Board lock has no verifiable local holder; refusing to steal it');
  }
  try {
    process.kill(holder.pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

async function removeDeadLock(lockPath) {
  try {
    const stat = await fs.lstat(lockPath);
    if (!stat.isDirectory()) {
      // Migrate an exited pre-directory writer, but never guess ownership of an empty lock.
      const pid = Number((await fs.readFile(lockPath, 'utf8')).trim());
      if (holderIsAlive({ pid, hostname: hostname() })) return false;
      await fs.unlink(lockPath);
      return true;
    }
    const names = await fs.readdir(lockPath);
    if (names.length === 0) {
      await fs.rmdir(lockPath);
      return true;
    }
    if (names.length !== 1 || !names[0].endsWith('.json')) {
      throw new Error('Board lock has no verifiable holder; refusing to steal it');
    }
    const holderPath = path.join(lockPath, names[0]);
    const holder = JSON.parse(await fs.readFile(holderPath, 'utf8'));
    if (holderIsAlive(holder)) return false;
    // Remove only this dead holder. A competing takeover can publish a new directory;
    // its different holder filename makes rmdir fail instead of deleting the new lock.
    await fs.unlink(holderPath);
    await fs.rmdir(lockPath);
    console.error(`Recovered dead board lock: ${holder.hostname}:${holder.pid}`);
    return true;
  } catch (error) {
    if (['ENOENT', 'ENOTEMPTY', 'EEXIST', 'EISDIR', 'ENOTDIR'].includes(error.code)) return true;
    throw error;
  }
}

async function waitForLockChange(watcher, name, signal) {
  for await (const [, filename] of on(watcher, 'change', { signal })) {
    if (!filename || filename === name) return;
  }
}

export async function waitForLockRelease(lockPath, { readPublished, signal } = {}) {
  let watcher;
  try {
    try {
      watcher = watch(path.dirname(lockPath));
    } catch (error) {
      if (!['EMFILE', 'ENFILE', 'ENOSPC'].includes(error.code)) throw error;
      // Under watch exhaustion the existing holder check also observes release.
    }
    for (;;) {
      signal?.throwIfAborted();
      const controller = new AbortController();
      const pending = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
      const changed = watcher && waitForLockChange(watcher, path.basename(lockPath), pending);
      changed?.catch(() => {});
      try {
        // Subscribe before checking the holder so a concurrent release is observed.
        const published = await readPublished?.();
        if (published) return published;
        if (await removeDeadLock(lockPath)) return;
        if (!readPublished) console.error(`Waiting for board lock: ${lockPath}`);
        // Process death produces no portable filesystem notification. Observe liveness
        // once a second while blocked; age never authorizes taking a live holder's lock.
        const recheck = delay(1000, undefined, { signal: pending });
        await (changed ? Promise.race([changed, recheck]) : recheck);
      } finally {
        controller.abort();
      }
    }
  } finally {
    watcher?.close();
  }
}

export async function acquireLock(lockPath, { readPublished, signal } = {}) {
  const token = randomUUID();
  const holderName = `${token}.json`;
  const prepared = await fs.mkdtemp(`${lockPath}.`);
  try {
    // Publish a nonempty directory atomically: there is never an ownerless creation gap.
    await fs.writeFile(path.join(prepared, holderName), JSON.stringify({
      pid: process.pid, hostname: hostname(), token, createdAt: new Date().toISOString(),
    }), { flag: 'wx' });
    for (;;) {
      signal?.throwIfAborted();
      const published = await readPublished?.();
      if (published) return { published };
      signal?.throwIfAborted();
      try {
        await fs.rename(prepared, lockPath);
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EISDIR', 'EPERM'].includes(error.code)) throw error;
        const result = await waitForLockRelease(lockPath, { readPublished, signal });
        if (result) return { published: result };
        continue;
      }
      const release = async () => {
        // Retire the whole nonempty directory, with no ownerless release window.
        await fs.rename(lockPath, prepared);
        await fs.rm(prepared, { recursive: true });
      };
      return { release };
    }
  } finally {
    await fs.rm(prepared, { recursive: true, force: true })
      .catch(error => console.error(`Board lock cleanup failed: ${error.message}`));
  }
}
