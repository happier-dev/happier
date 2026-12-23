import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createFileChangeObserver, DEFAULT_FILE_CHANGE_CATCH_UP_MS } from '../../../../../packages/cli-common/fileChangeObserver.mjs';

import { isPidAlive, observePidLiveness } from './pids.mjs';

export const JSON_OWNER_FILE_LOCK_BUSY_ERROR_CODE = 'EJSONOWNERFILELOCKBUSY';
const MAX_OWNER_HEARTBEAT_INTERVAL_MS = 5_000;

export function parseJsonOwnerLockRaw(raw) {
  try {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function readJsonOwnerLockRaw(lockPath) {
  try {
    return readFileSync(lockPath, 'utf8');
  } catch {
    return null;
  }
}

export function readJsonOwnerLockSnapshot(lockPath) {
  const raw = readJsonOwnerLockRaw(lockPath);
  if (raw == null) return { exists: false, raw: null, owner: null };
  return { exists: true, raw, owner: parseJsonOwnerLockRaw(raw) };
}

function serializeJsonOwnerLock({ createdAtMs, updatedAtMs }, { unit, invocationId, waitingForPid } = {}) {
  return JSON.stringify({
    pid: process.pid,
    createdAtMs,
    updatedAtMs,
    unit,
    invocationId,
    waitingForPid,
  });
}

// Liveness and the reported blocker do not change who holds exclusion.
export function getJsonOwnerLockIdentity({ updatedAtMs, waitingForPid, ...identity }) {
  return identity;
}

// Publish complete holder records. Linking a completed
// sibling file retains exclusive-create semantics without exposing an empty
// live path; heartbeats replace the record with an atomic rename.
function publishOwnerRecord(path, raw, { create = false, expectedRaw } = {}) {
  const pendingPath = `${path}.pending-${process.pid}-${Math.random().toString(36).slice(2)}`;
  try {
    writeFileSync(pendingPath, raw, { encoding: 'utf8', flag: 'wx' });
    if (expectedRaw !== undefined && readJsonOwnerLockRaw(path) !== expectedRaw) return false;
    if (create) linkSync(pendingPath, path);
    else renameSync(pendingPath, path);
    return true;
  } finally {
    try { unlinkSync(pendingPath); } catch {}
  }
}

function readJsonOwnerLockOwnerAges(owner, nowMs) {
  const createdAtMs = Number(owner.createdAtMs ?? owner.updatedAtMs ?? nowMs);
  const updatedAtMs = Number(owner.updatedAtMs ?? owner.createdAtMs ?? nowMs);
  const heldMs = Math.max(0, nowMs - createdAtMs);
  const heartbeatAgeMs = Math.max(0, nowMs - updatedAtMs);
  return { heldMs, heartbeatAgeMs };
}

export function describeJsonOwnerLockOwner(owner, nowMs = Date.now()) {
  if (!owner) return 'owner=unknown';
  const { heldMs, heartbeatAgeMs } = readJsonOwnerLockOwnerAges(owner, nowMs);
  const unit = typeof owner.unit === 'string' ? ` unit=${JSON.stringify(owner.unit)}` : '';
  const invocation = /^[a-f0-9]{32}$/u.test(owner.invocationId ?? '') ? ` invocation=${owner.invocationId}` : '';
  const blocker = Number.isSafeInteger(owner.waitingForPid) && owner.waitingForPid > 0
    && Number.isFinite(owner.updatedAtMs) && heartbeatAgeMs <= MAX_OWNER_HEARTBEAT_INTERVAL_MS
    ? ` waitingForPid=${owner.waitingForPid}` : '';
  return `pid=${String(owner.pid ?? 'unknown')}${unit}${invocation}${blocker} heldMs=${heldMs} heartbeatAgeMs=${heartbeatAgeMs}`;
}

export function describeJsonOwnerLock(lockPath, nowMs) {
  return describeJsonOwnerLockOwner(readJsonOwnerLockSnapshot(lockPath).owner, nowMs);
}

function inspectJsonOwnerLockSnapshot(snapshot, staleAfterMs, nowMs, fallbackMtimeMs = 0, options = {}) {
  const state = { snapshot, observedAtMs: nowMs, liveOwners: [], kind: 'writer', reclaimable: true };
  if (!snapshot.exists) return state;
  const owner = snapshot.owner;
  // Shared-reader ownership is retired. Already-loaded callers may leave its
  // record behind, but it must never exclude current exclusive work.
  if (owner?.priority === 'reader') return state;
  const ownerPid = Number(owner?.pid);
  if (Number.isFinite(ownerPid) && ownerPid > 1) {
    if (!isPidAlive(ownerPid)) return state;
    state.liveOwners = [owner];
    if (options.allowLiveOwnerStaleReclaim !== true) {
      state.reclaimable = false;
      return state;
    }
    const updatedAtMs = Number(owner?.updatedAtMs ?? owner?.createdAtMs ?? fallbackMtimeMs);
    state.reclaimable = updatedAtMs > 0 && nowMs - updatedAtMs > staleAfterMs;
    return state;
  }
  const updatedAtMs = Number(owner?.updatedAtMs ?? owner?.createdAtMs ?? fallbackMtimeMs);
  state.reclaimable = updatedAtMs > 0 && nowMs - updatedAtMs > staleAfterMs;
  return state;
}

export function shouldReclaimJsonOwnerLockSnapshot(snapshot, staleAfterMs, nowMs, fallbackMtimeMs = 0, options = {}) {
  return inspectJsonOwnerLockSnapshot(snapshot, staleAfterMs, nowMs, fallbackMtimeMs, options).reclaimable;
}

function shouldReclaimJsonOwnerLock(lockPath, staleAfterMs, nowMs, options = {}) {
  let stats;
  try {
    stats = statSync(lockPath);
  } catch {
    return false;
  }
  return shouldReclaimJsonOwnerLockSnapshot(readJsonOwnerLockSnapshot(lockPath), staleAfterMs, nowMs, stats.mtimeMs, options);
}

function reclaimJsonOwnerLockSnapshot(lockPath, expectedRaw) {
  if (expectedRaw == null) return true;
  const reclaimPath = `${lockPath}.reclaim-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  try {
    renameSync(lockPath, reclaimPath);
  } catch (error) {
    if (error?.code === 'ENOENT') return true;
    return false;
  }

  let movedRaw = null;
  try {
    movedRaw = readFileSync(reclaimPath, 'utf8');
  } catch {
    return false;
  }

  if (movedRaw === expectedRaw) {
    try {
      unlinkSync(reclaimPath);
    } catch {}
    return true;
  }

  try {
    publishOwnerRecord(lockPath, movedRaw, { create: true });
    unlinkSync(reclaimPath);
  } catch {
    // Another owner already has the lock path. Keep the quarantined file for diagnostics.
  }
  return false;
}

export function isJsonOwnerFileLockActive(lockPath, options = {}) {
  const staleAfterMs = options.staleAfterMs ?? 240_000;
  const nowMs = options.nowMs ?? Date.now();
  try {
    statSync(lockPath);
  } catch {
    return false;
  }
  return !shouldReclaimJsonOwnerLock(lockPath, staleAfterMs, nowMs, options);
}

const exclusiveTicket = /^exclusive-(\d+)-([a-f0-9-]+)\.json$/u;
const heldRank = /^held-(\d+)-([a-f0-9-]+)\.json$/u;
const refusedRank = /^refused-(\d+)-([a-f0-9-]+)-([a-f0-9]{64})\.json$/u;

function queueNames(waitersPath) {
  try { return readdirSync(waitersPath); }
  catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

function compareTickets(a, b) {
  return a.sequence < b.sequence ? -1 : a.sequence > b.sequence ? 1
    : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

// Retained positions affect the next ordinal, but never participate in exclusion.
function readExclusiveWaiters(waitersPath) {
  return queueNames(waitersPath).flatMap(name => {
    const match = exclusiveTicket.exec(name);
    return match ? [{ name, sequence: BigInt(match[1]), id: match[2] }] : [];
  }).sort(compareTickets);
}

function refusedPosition(waitersPath, names, key) {
  let position;
  for (const name of names) {
    const match = refusedRank.exec(name);
    if (match?.[3] !== key) continue;
    const path = join(waitersPath, name);
    const revision = readJsonOwnerLockSnapshot(path).owner?.revision;
    if (typeof revision !== 'string') continue;
    if (position) return null;
    position = { path, sequence: BigInt(match[1]), id: match[2], revision };
  }
  return position;
}

export function hasRetainedJsonOwnerFileLockPosition(lockPath, { key, revision }) {
  const waitersPath = `${lockPath}.waiters`;
  const position = refusedPosition(waitersPath, queueNames(waitersPath), key);
  return Boolean(position && position.revision !== revision);
}

function nextQueueSequence(waitersPath, names) {
  let last = 0n;
  for (const name of names) {
    const waiting = exclusiveTicket.exec(name);
    const refused = refusedRank.exec(name);
    const held = heldRank.exec(name);
    const match = waiting ?? refused ?? held;
    if (!match) continue;
    if (held) {
      const path = join(waitersPath, name);
      const pid = readJsonOwnerLockSnapshot(path).owner?.pid;
      if (pid && observePidLiveness(pid).status === 'dead') {
        try { unlinkSync(path); } catch {}
        continue;
      }
    }
    const sequence = BigInt(match[1]);
    if (sequence > last) last = sequence;
  }
  return last + 1n;
}

// Only the first live waiter needs to retire departed callers behind it.
// Keep that cleanup on the existing wake path so dead tickets do not linger
// through a long queue and become indistinguishable from reused PIDs.
function firstExclusiveWaiter(waitersPath, ownName) {
  let first;
  for (const { name } of readExclusiveWaiters(waitersPath)) {
    const path = join(waitersPath, name);
    const snapshot = readJsonOwnerLockSnapshot(path);
    if (!snapshot.exists) continue;
    const pid = Number(snapshot.owner?.pid);
    if (Number.isFinite(pid) && pid > 1 && observePidLiveness(pid).status === 'dead') {
      try { unlinkSync(path); } catch {}
      continue;
    }
    first ??= name;
    if (first !== ownName) break;
  }
  return first;
}

export async function withJsonOwnerFileLock(fn, options = {}) {
  const lockPath = options.lockPath;
  if (!lockPath) throw new Error('withJsonOwnerFileLock requires options.lockPath');
  mkdirSync(dirname(lockPath), { recursive: true });

  const timeoutMs = options.timeoutMs ?? 240_000;
  const configuredCatchUpMs = Number(options.watchFallbackMs);
  const catchUpMs = Number.isFinite(configuredCatchUpMs) && configuredCatchUpMs > 0
    ? configuredCatchUpMs : DEFAULT_FILE_CHANGE_CATCH_UP_MS;
  const staleAfterMs = options.staleAfterMs ?? timeoutMs;
  const startedAt = Date.now();
  const errorLabel = options.errorLabel ?? 'JSON owner file lock';
  const heartbeatIntervalMs = Math.max(500, Math.min(MAX_OWNER_HEARTBEAT_INTERVAL_MS, Math.floor(staleAfterMs / 4)));
  let ownLockRaw = null;
  let acquiredAtMs = null;
  let heartbeat = null;
  let acquired = false;
  let waited = false;
  const waitersPath = `${lockPath}.waiters`;
  let ownTicketPath = null;
  let firstWaiter;
  let ready;
  let ordinal;
  let retainedPath;
  let reusedPosition = false;
  let canRetainPosition = false;
  let observedOwnerIdentity = null;
  const readOwnerIdentity = () => {
    const snapshot = readJsonOwnerLockSnapshot(lockPath);
    return JSON.stringify(snapshot.owner ? getJsonOwnerLockIdentity(snapshot.owner) : snapshot.raw);
  };
  const observer = createFileChangeObserver([dirname(lockPath), waitersPath], {
    isRelevant(directory, filename) {
      return filename == null || (directory === waitersPath
        ? exclusiveTicket.test(String(filename))
        : (String(filename) === basename(lockPath) && readOwnerIdentity() !== observedOwnerIdentity)
          || (ownTicketPath && firstWaiter === basename(ownTicketPath)
            && options.isReadinessChange?.(String(filename))));
    },
  });
  // Heartbeats report liveness, not a change of exclusion. Native events wake
  // release/replacement promptly; catch-up also detects a departed PID.
  const readWaitSnapshot = () => {
    observedOwnerIdentity = readOwnerIdentity();
    firstWaiter = firstExclusiveWaiter(waitersPath, basename(ownTicketPath));
    ready = !options.canGrant || (firstWaiter === basename(ownTicketPath)
      && observedOwnerIdentity === 'null' && options.canGrant());
    return JSON.stringify([observedOwnerIdentity, firstWaiter, ready]);
  };
  try {
    options.signal?.throwIfAborted();
    if (options.shouldAcquire && !await options.shouldAcquire()) {
      options.signal?.throwIfAborted();
      return;
    }
    while (true) {
      options.signal?.throwIfAborted();
      // Not recursive: that form reports ENOENT when a departing owner removes
      // the queue during the call. Here ENOENT means the lock's folder is gone.
      try { mkdirSync(waitersPath); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      const names = queueNames(waitersPath);
      const position = options.queuePosition;
      const saved = position && refusedPosition(waitersPath, names, position.key);
      let claimPath;
      if (options.wait !== false && saved && saved.revision !== position.revision) {
        claimPath = join(waitersPath, `held-${saved.sequence}-${randomUUID()}.json`);
        try { renameSync(saved.path, claimPath); }
        catch (error) {
          if (error.code !== 'ENOENT') throw error;
          claimPath = undefined;
        }
      }
      if (claimPath) {
        ordinal = `${saved.sequence}-${saved.id}`;
      } else if (options.queueFirst) {
        // Repair priority keeps the existing preparation head's expected turn.
        // The same sequence with a longer ID sorts immediately after that head.
        const head = options.canGrant && exclusiveTicket.exec(firstExclusiveWaiter(waitersPath));
        ordinal = head ? `${head[1]}-${head[2]}a${randomUUID()}` : `0-${randomUUID()}`;
      } else {
        ordinal = `${nextQueueSequence(waitersPath, names)}-${randomUUID()}`;
      }
      ownTicketPath = join(waitersPath, `exclusive-${ordinal}.json`);
      try {
        publishOwnerRecord(ownTicketPath, serializeJsonOwnerLock({ createdAtMs: startedAt, updatedAtMs: startedAt }, options.ownerIdentity), { create: true });
        reusedPosition = Boolean(claimPath);
        canRetainPosition = Boolean(position && saved === undefined);
        break;
      } catch (error) {
        if (claimPath) renameSync(claimPath, saved.path);
        // The last departing owner can remove an empty queue before publication.
        if (!['ENOENT', 'EINVAL'].includes(error.code) || Date.now() - startedAt > timeoutMs) throw error;
      } finally {
        if (claimPath) {
          try { unlinkSync(claimPath); } catch {}
        }
      }
    }
    while (true) {
      options.signal?.throwIfAborted();
      const waitSnapshot = observer.capture(readWaitSnapshot);
      // A queued mutation may have been satisfied by the preceding publisher.
      // Let every waiter depart without taking an otherwise empty FIFO turn.
      if (options.shouldAcquire && !await options.shouldAcquire()) {
        options.signal?.throwIfAborted();
        return;
      }
      const atHead = firstWaiter === basename(ownTicketPath);
      if (atHead && ready) {
        acquiredAtMs = Date.now();
        ownLockRaw = serializeJsonOwnerLock({ createdAtMs: acquiredAtMs, updatedAtMs: acquiredAtMs }, options.ownerIdentity);
        try {
          publishOwnerRecord(lockPath, ownLockRaw, { create: true });
          acquired = true;
          // A restored ticket can enter ahead of this one before exclusion.
          // Decide queue order and seat availability together at grant.
          if (options.canGrant && (firstExclusiveWaiter(waitersPath, basename(ownTicketPath)) !== basename(ownTicketPath)
            || !options.canGrant())) {
            unlinkSync(lockPath);
            acquired = false;
            ownLockRaw = null;
            continue;
          }
          if (canRetainPosition) {
            retainedPath = join(waitersPath, `held-${ordinal}.json`);
            linkSync(ownTicketPath, retainedPath);
          }
          // A holder is no longer queued. Its ordinary owner record/heartbeat
          // remains the sole exclusion authority, including stale-reclaim policy.
          unlinkSync(ownTicketPath);
          ownTicketPath = null;
          break;
        } catch (error) {
          if (acquired) throw error;
          ownLockRaw = null;
          if (error?.code !== 'EEXIST') throw error;
        }
      }
      const snapshot = readJsonOwnerLockSnapshot(lockPath);
      let mtimeMs = 0;
      try { mtimeMs = statSync(lockPath).mtimeMs; } catch {}
      const observedAtMs = Date.now();
      const lockState = inspectJsonOwnerLockSnapshot(snapshot, staleAfterMs, observedAtMs, mtimeMs, options);
      if (atHead && lockState.reclaimable && (snapshot.exists || ready)) {
        reclaimJsonOwnerLockSnapshot(lockPath, snapshot.raw);
        continue;
      }
      if (options.wait === false) {
        const error = new Error(`${errorLabel} is busy: ${lockPath} (${describeJsonOwnerLock(lockPath)})`);
        error.code = JSON_OWNER_FILE_LOCK_BUSY_ERROR_CODE;
        throw error;
      }
      if (Date.now() - startedAt > timeoutMs) {
        throw new Error(`Timed out waiting for ${errorLabel}: ${lockPath} (${describeJsonOwnerLock(lockPath, Date.now())})`);
      }
      waited = true;
      if (typeof options.onWait === 'function') {
        try {
          options.onWait({
            lockPath,
            owner: lockState.liveOwners[0] ?? null,
            holders: lockState.liveOwners.map(owner => ({
              ...owner, kind: 'writer', ...readJsonOwnerLockOwnerAges(owner, observedAtMs),
            })),
            observedAtMs, staleAfterMs, timeoutMs, waitedMs: Date.now() - startedAt,
          });
        } catch {}
      }
      await observer.wait({ snapshot: waitSnapshot, readSnapshot: readWaitSnapshot,
        maxWaitMs: Math.min(catchUpMs, Math.max(1, timeoutMs - (Date.now() - startedAt)), Math.max(1, staleAfterMs)),
        signal: options.signal });
    }
    observer.close();
    options.signal?.throwIfAborted();
    heartbeat = setInterval(() => {
      try {
        if (readJsonOwnerLockRaw(lockPath) !== ownLockRaw) return;
        const nextRaw = serializeJsonOwnerLock({ createdAtMs: acquiredAtMs, updatedAtMs: Date.now() }, options.ownerIdentity);
        if (publishOwnerRecord(lockPath, nextRaw, { expectedRaw: ownLockRaw })) ownLockRaw = nextRaw;
      } catch {}
    }, heartbeatIntervalMs);
    const admittedRank = retainedPath;
    const position = admittedRank && {
      release() {
        try { unlinkSync(admittedRank); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        try { rmdirSync(waitersPath); } catch {}
      },
      refuse() {
        const { key, revision } = options.queuePosition;
        publishOwnerRecord(join(waitersPath, `refused-${ordinal}-${key}.json`),
          JSON.stringify({ revision }), { create: true });
        this.release();
      },
    };
    const result = await fn({ waited, lockPath, owner: readJsonOwnerLockSnapshot(lockPath).owner,
      position, reusedPosition, ordinal });
    // The seat owner receives the position only after the grant callback succeeds.
    retainedPath = undefined;
    return result;
  } finally {
    observer.close();
    if (heartbeat) clearInterval(heartbeat);
    if (retainedPath) {
      try { unlinkSync(retainedPath); } catch {}
    }
    if (ownTicketPath) {
      try { unlinkSync(ownTicketPath); } catch {}
    }
    if (acquired) {
      try {
        if (readJsonOwnerLockRaw(lockPath) === ownLockRaw) unlinkSync(lockPath);
      } catch {}
    }
    // rmdir preserves other processes' published tickets and pending writes.
    // The next admission recreates an empty queue at its publication boundary.
    try { rmdirSync(waitersPath); } catch {}
  }
}
