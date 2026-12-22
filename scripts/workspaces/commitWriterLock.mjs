import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { basename, join } from 'node:path';
import { readLinuxAdmissionMemory } from '../../apps/stack/scripts/utils/proc/admission_memory.mjs';
import { readProcessInstanceFingerprintSync } from '../../packages/cli-common/processInstance.mjs';
import { createFileChangeObserver, DEFAULT_FILE_CHANGE_CATCH_UP_MS } from '../../packages/cli-common/fileChangeObserver.mjs';
import {
  hasRetainedJsonOwnerFileLockPosition, JSON_OWNER_FILE_LOCK_BUSY_ERROR_CODE, withJsonOwnerFileLock,
} from '../../apps/stack/scripts/utils/proc/jsonOwnerFileLock.mjs';
import { observePidLiveness } from '../../apps/stack/scripts/utils/proc/pids.mjs';
import { gitIn } from './commitProducerClosure.mjs';

export const PUBLICATION_LOCK_WAIT_NOTICE_MS = 3000;

const LEGACY_PREPARATIONS = 4;
const RENDER_PREPARATIONS = 2;
const QUICK_PREPARATIONS = 16;

// The two ordinary seats may overlap one scoped borrower and the rolling writer.
// These observations size parallel work only. They never hold up a publication.
export function projectionInspectionConcurrency({
  cpus = availableParallelism(), availableBytes = process.availableMemory(),
  readMemory = process.platform === 'linux' ? readLinuxAdmissionMemory : undefined,
} = {}) {
  const renders = RENDER_PREPARATIONS + 1 + 1;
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
const isBundledReplay = name => name.endsWith('-1');
const replayMetadataPath = marker => marker + '.publication';

function removePreparationMarker(marker) {
  rmSync(marker, { force: true });
  if (isBundledReplay(marker)) rmSync(replayMetadataPath(marker), { force: true });
}

function preparationHolders(dir, relevant = () => true) {
  return readdirSync(dir).filter(name => {
    if (!relevant(name)) return false;
    const pid = Number(preparationOwner.exec(name)?.[1]);
    if (!pid) return false;
    const path = join(dir, name);
    try {
      const expected = readFileSync(path, 'utf8');
      const observed = expected && readProcessInstanceFingerprintSync(pid, { expectedFingerprint: expected });
      if ((observed && observed !== expected) || observePidLiveness(pid).status === 'dead') {
        removePreparationMarker(path);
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

const preparationAdmission = (dir, render) => join(dir, render === false ? 'quick-admission.lock' : 'admission.lock');

export async function acquireCommitPreparation({
  repo, dir = commitGateLockPath(repo) + '.prepare', onWait, render, queueFirst, wait = true, queuePosition, onRetryRank,
}) {
  mkdirSync(dir, { recursive: true });
  try {
    return await withJsonOwnerFileLock(({ position, reusedPosition, ordinal }) => {
      const release = markPreparation(dir, render, undefined, position);
      if (reusedPosition) onRetryRank?.('preparation-rank-restored', ordinal);
      if (position) {
        release.retainRefusedRank = () => {
          try {
            position.refuse();
            onRetryRank?.('preparation-rank-retained', ordinal);
          } catch (error) {
            console.error(`WARNING commit preparation could not retain refused rank: ${error.message}`);
          }
        };
      }
      return release;
    }, {
      lockPath: preparationAdmission(dir, render), timeoutMs: Infinity, staleAfterMs: 240_000,
      onWait, queueFirst, wait, queuePosition,
      isReadinessChange: name => preparationOwner.test(name),
      canGrant() {
        const holders = preparationHolders(dir);
        // Old render holders still count against render preparations after a reload.
        if (render === undefined) return holders.length < LEGACY_PREPARATIONS;
        const quick = render === false;
        const limit = quick ? QUICK_PREPARATIONS : RENDER_PREPARATIONS;
        return holders.filter(name => isQuickPreparation(name) === quick).length < limit;
      },
    });
  } catch (error) {
    if (wait || error.code !== JSON_OWNER_FILE_LOCK_BUSY_ERROR_CODE) throw error;
  }
}

function markPreparation(dir, render, suffix = render === false ? '-0' : '', position, protection) {
  const marker = join(dir, 'active-' + process.pid + '-' + randomUUID() + suffix);
  try {
    // Publish the companion first. Older publishers still read the active
    // marker as a raw process fingerprint.
    if (protection) writeFileSync(replayMetadataPath(marker), JSON.stringify(protection), { flag: 'wx' });
    writeFileSync(marker, readProcessInstanceFingerprintSync(process.pid) ?? '', { flag: 'wx' });
  } catch (error) {
    removePreparationMarker(marker);
    throw error;
  }
  const release = () => {
    try {
      removePreparationMarker(marker);
      position?.release();
    } catch (error) {
      // The next admission can retire a dead holder. Never hide a publication
      // or skip index reconciliation because its marker could not be removed.
      console.error(`WARNING commit preparation release failed for ${marker}: ${error.message}`);
    }
  };
  if (protection) release.protection = basename(marker);
  return release;
}

async function settlePreparation(run, release) {
  const result = await run();
  if (result?.gate?.verdict === 'refused') release.retainRefusedRank?.();
  return result;
}

// An admitted peer may finish, but a succession of faster full renders can
// invalidate the same slow writer indefinitely. Reserve the next opening
// without waiting for a peer that may itself be replaying.
export function reserveRenderReplay(repo, { bundled = false, protection } = {}) {
  const dir = commitGateLockPath(repo) + '.prepare';
  if (protection && activeRenderReplay(dir, protection.ref)) return;
  return markPreparation(dir, true, bundled ? '-1' : '', undefined, protection);
}

// The ref writer calls this while holding the existing publication lock.
export function activeRenderReplay(dir, ref) {
  try {
    for (const marker of preparationHolders(dir, isBundledReplay)) {
      try {
        const protection = JSON.parse(readFileSync(replayMetadataPath(join(dir, marker)), 'utf8'));
        if (protection.ref === ref) return { marker, ...protection };
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

export function waitForRenderReplay(dir, marker) {
  return waitForPreparation(dir, holders => !holders.includes(marker));
}

export async function withCommitPreparation(options, run, publication) {
  // A scoped packet can win an ordinary render seat. Keep it across
  // tooling reloads just like any other holder of the same class.
  if (publication?.releasePreparation) {
    if ((publication.preparationRender ?? true) === options.render) {
      return await settlePreparation(run, publication.releasePreparation);
    }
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
  const packet = options.packet;
  const queuePosition = packet && {
    key: createHash('sha256').update(JSON.stringify([packet.lane, packet.subject, [...packet.paths].sort()])).digest('hex'),
    revision: packet.revision,
  };
  const admission = { dir, render: options.render, onWait: reportWait, queuePosition, onRetryRank: options.onRetryRank };
  const queueFirst = options.render === true && !replay && options.queueFirst;
  // Full FIFO replays and explicitly prioritized renders get their turn in the full queue.
  if (options.scoped && !queueFirst && !(replay && pool === 'admission')) {
    const keepRenderRank = queuePosition && hasRetainedJsonOwnerFileLockPosition(preparationAdmission(dir, true), queuePosition);
    const keepQuickRank = queuePosition && hasRetainedJsonOwnerFileLockPosition(preparationAdmission(dir, false), queuePosition);
    if (keepRenderRank && keepQuickRank) admission.queuePosition = undefined;
    else if (keepRenderRank) {
      const release = await acquireCommitPreparation(admission);
      return runPreparation(release, true, run, publication);
    }
    // A departing render can leave a vacant seat already owed to the FIFO.
    // Take it only if both admission and the seat are available immediately.
    if (!keepQuickRank || keepRenderRank) {
      const release = await acquireCommitPreparation({ ...admission, render: true, wait: false });
      if (release) return runPreparation(release, true, run, publication);
    }
    // Only one borrower joins quick admission. Another cannot occupy the
    // last quick seat or block its head waiter.
    // Legacy broad replays still require draining plugin borrowers. A scoped
    // reservation decides overlap at the final ref write, after replay.
    if (options.pluginEdit) await waitForPreparation(dir, holders => !holders.some(name =>
      isBundledReplay(name) && !existsSync(replayMetadataPath(join(dir, name)))), reportWait);
    const result = await withJsonOwnerFileLock(async () => runPreparation(
      await acquireCommitPreparation({ ...admission, render: false }), false, () => run(true),
    ), { lockPath: join(dir, 'scoped-admission.lock'), timeoutMs: Infinity, staleAfterMs: 240_000, onWait: reportWait });
    if (!result?.requiresFullPreparation) return result;
  }
  const release = await acquireCommitPreparation({ ...admission, queueFirst });
  return runPreparation(release, options.render, run, publication);
}

async function runPreparation(release, render, run, publication) {
  if (publication) {
    publication.preparationRender = render;
    publication.releasePreparation = release;
    return await settlePreparation(run, release);
  }
  try {
    return await settlePreparation(run, release);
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
    return await run({ exclusive: marked });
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
