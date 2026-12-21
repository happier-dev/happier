import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { readLinuxAdmissionMemory } from '../../apps/stack/scripts/utils/proc/admission_memory.mjs';
import { createFileChangeObserver, DEFAULT_FILE_CHANGE_CATCH_UP_MS } from '../../packages/cli-common/fileChangeObserver.mjs';
import { readProcessInstanceFingerprintSync } from '../../packages/cli-common/processInstance.mjs';
import { JSON_OWNER_FILE_LOCK_BUSY_ERROR_CODE, withJsonOwnerFileLock } from '../../apps/stack/scripts/utils/proc/jsonOwnerFileLock.mjs';
import { observePidLiveness } from '../../apps/stack/scripts/utils/proc/pids.mjs';
import { gitIn } from './commitProducerClosure.mjs';

export const PUBLICATION_LOCK_WAIT_NOTICE_MS = 3000;

const MAX_COMMIT_PREPARATIONS = 4;
const PREPARATIONS_PER_CLASS = MAX_COMMIT_PREPARATIONS / 2;

// The two ordinary seats may overlap one scoped borrower and the rolling writer.
// These observations size parallel work only. They never hold up a publication.
export function projectionInspectionConcurrency({
  cpus = availableParallelism(), availableBytes = process.availableMemory(),
  readMemory = process.platform === 'linux' ? readLinuxAdmissionMemory : undefined,
} = {}) {
  const renders = PREPARATIONS_PER_CLASS + 1 + 1;
  const cores = Math.max(1, Math.floor(cpus / renders));
  const fallback = Math.min(cores, 2);
  if (!readMemory || !Number.isFinite(availableBytes)) return fallback;
  let shared;
  try {
    shared = readMemory().availableMemoryKiB * 1024;
  } catch {
    return fallback;
  }
  if (!Number.isFinite(shared)) return fallback;
  // Same four plugins on Linux peaked at 2.82 GiB with two inspectors and
  // 3.69 GiB with four. Allow 2 GiB for the parent and 1 GiB per inspector,
  // and stop at the widest measured configuration.
  const budget = Math.min(availableBytes, shared / renders);
  return Math.max(1, Math.min(4, cores, Math.floor(budget / 1024 ** 3) - 2));
}

const preparationOwner = /^active-(\d+)-[a-f0-9-]+$/u;
const isQuickPreparation = name => name.endsWith('-0');

function preparationHolders(dir) {
  return readdirSync(dir).filter(name => {
    const pid = Number(preparationOwner.exec(name)?.[1]);
    if (!pid) return false;
    const path = join(dir, name);
    try {
      const expected = readFileSync(path, 'utf8');
      const observed = expected && readProcessInstanceFingerprintSync(pid, { expectedFingerprint: expected });
      if ((observed && observed !== expected) || observePidLiveness(pid).status === 'dead') {
        rmSync(path, { force: true });
        return false;
      }
      return true;
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  });
}

async function waitForPreparation(dir, available, onWait) {
  const observer = createFileChangeObserver([dir], {
    isRelevant: (_directory, name) => name == null || preparationOwner.test(String(name)),
  });
  try {
    const readSnapshot = () => preparationHolders(dir).sort().join('\n');
    for (;;) {
      const holders = preparationHolders(dir);
      if (available(holders)) return;
      onWait?.();
      await observer.wait({ snapshot: holders.sort().join('\n'), readSnapshot,
        maxWaitMs: DEFAULT_FILE_CHANGE_CATCH_UP_MS });
    }
  } finally {
    observer.close();
  }
}

export async function acquireCommitPreparation({ repo, dir = commitGateLockPath(repo) + '.prepare', onWait, render, queueFirst, wait = true }) {
  mkdirSync(dir, { recursive: true });
  let release;
  // Only the FIFO head of each class watches for a seat. Legacy markers
  // count as renders during cutover. Queued packets have no capture on disk.
  await withJsonOwnerFileLock(async () => {
    const available = holders => {
      const inClass = holders.filter(name => isQuickPreparation(name) === (render === false));
      // Old render holders may still fill their former seats during a
      // reload. Count them against renders, leaving both quick seats usable.
      return render === undefined ? holders.length < MAX_COMMIT_PREPARATIONS
        : inClass.length < PREPARATIONS_PER_CLASS;
    };
    if (wait) await waitForPreparation(dir, available, onWait);
    else if (!available(preparationHolders(dir))) return;
    release = markPreparation(dir, render);
  }, { lockPath: join(dir, render === false ? 'quick-admission.lock' : 'admission.lock'), queueFirst, wait, timeoutMs: Infinity, staleAfterMs: 240_000, onWait })
    .catch(error => {
      if (wait || error.code !== JSON_OWNER_FILE_LOCK_BUSY_ERROR_CODE) throw error;
    });
  return release;
}

function markPreparation(dir, render, suffix = render === false ? '-0' : '') {
  const marker = join(dir, 'active-' + process.pid + '-' + randomUUID() + suffix);
  writeFileSync(marker, readProcessInstanceFingerprintSync(process.pid) ?? '', { flag: 'wx' });
  return () => {
    try {
      rmSync(marker, { force: true });
    } catch (error) {
      // The next admission can retire a dead holder. Never hide a publication
      // or skip index reconciliation because its marker could not be removed.
      console.error(`WARNING commit preparation release failed for ${marker}: ${error.message}`);
    }
  };
}

// An admitted peer may finish, but a succession of faster full renders can
// invalidate the same slow writer indefinitely. Reserve the next opening
// without waiting for a peer that may itself be replaying.
export function reserveRenderReplay(repo, { bundled = false } = {}) {
  return markPreparation(commitGateLockPath(repo) + '.prepare', true, bundled ? '-1' : '');
}

export async function withCommitPreparation(options, run, publication) {
  // A scoped packet can win an ordinary render seat. Keep it across
  // tooling reloads just like any other holder of the same class.
  if (publication?.releasePreparation) {
    if ((publication.preparationRender ?? true) === options.render) return await run();
    publication.releasePreparation();
    delete publication.releasePreparation;
  }
  const lock = commitGateLockPath(options.repo);
  const dir = lock + '.prepare';
  // Only the replay worker's direct publisher may enter. Its detached
  // rolling follow-ups inherit the environment but are new publications.
  const [worker, marker, pool] = (process.env.HAPPIER_COMMIT_REPLAY ?? '').split(':');
  const replay = worker === String(process.ppid) && Boolean(marker && pool);
  let cutover;
  try {
    cutover = readFileSync(lock + '.cutover', 'utf8').trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (cutover !== undefined && (!replay || marker !== cutover)) {
    throw Object.assign(new Error('publication_intake_closed: controller move ' + cutover + ', retry after reopening'),
      { code: 'publication_intake_closed', cutover });
  }
  const refusal = await options.beforeQueue?.();
  if (refusal) return refusal;
  // The scoped lock and either seat describe one wait to the publisher.
  let reported = false;
  const reportWait = () => {
    if (reported) return;
    reported = true;
    options.onWait?.();
  };
  // A full FIFO replay must not overtake its predecessors on a borrowed quick seat.
  if (options.scoped && !(replay && pool === 'admission')) {
    // A departing render can leave a vacant seat already owed to the FIFO.
    // Take it only if both admission and the seat are available immediately.
    const release = await acquireCommitPreparation({ dir, render: true, wait: false });
    if (release) return runPreparation(release, true, run, publication);
    // Only one borrower joins quick admission. Another cannot occupy the
    // last quick seat or block its head waiter.
    // Avoid invalidating a multi-plugin replay. Wait before borrowing so
    // unrelated scoped work and both quick seats remain available.
    if (options.pluginEdit) await waitForPreparation(dir, holders => !holders.some(name => name.endsWith('-1')), reportWait);
    const result = await withJsonOwnerFileLock(async () => runPreparation(
      await acquireCommitPreparation({ dir, render: false, onWait: reportWait }), false, () => run(true),
    ), { lockPath: join(dir, 'scoped-admission.lock'), timeoutMs: Infinity, staleAfterMs: 240_000, onWait: reportWait });
    if (!result?.requiresFullPreparation) return result;
  }
  const release = await acquireCommitPreparation({
    dir, render: options.render, queueFirst: options.render === true && !replay && options.queueFirst, onWait: reportWait,
  });
  return runPreparation(release, options.render, run, publication);
}

async function runPreparation(release, render, run, publication) {
  if (publication) {
    publication.preparationRender = render;
    publication.releasePreparation = release;
    return await run();
  }
  try {
    return await run();
  } finally {
    release();
  }
}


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
  }, PUBLICATION_LOCK_WAIT_NOTICE_MS);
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
