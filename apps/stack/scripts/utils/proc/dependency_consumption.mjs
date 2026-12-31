import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createFileChangeObserver, DEFAULT_FILE_CHANGE_CATCH_UP_MS } from '../../../../../packages/cli-common/fileChangeObserver.mjs';
import { dependencyOutputAffectsComponent } from '../../../../../packages/cli-common/sourceRuntimeDependencies.mjs';
import { observePidLiveness } from './pids.mjs';
import { describeJsonOwnerLockOwner, readJsonOwnerLockSnapshot, isJsonOwnerFileLockActive, JSON_OWNER_FILE_LOCK_BUSY_ERROR_CODE } from './jsonOwnerFileLock.mjs';
import { createWorkspaceBuildWaitNotifier } from './workspaceBuildWaitNotifier.mjs';
import { pruneDependencyGenerations, readCurrentDependencyGeneration } from './dependency_generations.mjs';
import { writeJsonAtomicSync } from '../fs/json.mjs';

const readers = new AsyncLocalStorage();
const custodyVariable = 'HAPPIER_BUILD_DEPENDENCY_CUSTODY';
const dependencyReaderName = /^reader-(\d+)-(checkout-)?[a-f0-9-]+\.json$/;
export const DEPENDENCY_LOCK_STALE_AFTER_MS = 240_000;

export function inheritedDependencyWriter(lockPath, env) {
  let inherited;
  try { inherited = JSON.parse(env[custodyVariable] ?? 'null'); } catch { return null; }
  if (inherited?.kind !== 'writer' || inherited.lockPath !== lockPath) return null;
  const owner = readJsonOwnerLockSnapshot(lockPath).owner;
  return owner?.pid === inherited.pid && owner.createdAtMs === inherited.createdAtMs
    && isJsonOwnerFileLockActive(lockPath) ? { lockPath, owner } : null;
}

export function dependencyWriterEnv(lockPath, owner, env) {
  return { ...env, [custodyVariable]: JSON.stringify({ kind: 'writer', lockPath,
    pid: owner.pid, createdAtMs: owner.createdAtMs }) };
}

function inheritedReader(lockPath, env) {
  const local = readers.getStore()?.get(lockPath);
  if (local?.active) return local;
  let inherited;
  try { inherited = JSON.parse(env[custodyVariable] ?? 'null'); } catch { return null; }
  const name = dependencyReaderName.exec(inherited?.name ?? '');
  if (inherited?.lockPath !== lockPath || !name) return null;
  let record;
  try { record = JSON.parse(readFileSync(join(`${lockPath}.readers`, inherited.name), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  return record.pid === inherited.pid && observePidLiveness(record.pid).status !== 'dead'
    ? { active: true, stableCheckout: Boolean(name[2]), env } : null;
}

// A writer installing into a new dependency generation mutates no installed
// path readers can see, so it admits readers until it switches generations.
// The admission names the exact lock owner; it ends with that owner.
function readerAdmissionPath(lockPath) { return `${lockPath}.readers-admitted`; }

export function admitDependencyReaders(lockPath, owner) {
  writeFileSync(readerAdmissionPath(lockPath), JSON.stringify({ pid: owner.pid, createdAtMs: owner.createdAtMs }));
}

export function closeDependencyReaderAdmission(lockPath) {
  try { unlinkSync(readerAdmissionPath(lockPath)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function writerAdmitsReaders(lockPath) {
  let admission;
  try { admission = JSON.parse(readFileSync(readerAdmissionPath(lockPath), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return false; throw error; }
  const owner = readJsonOwnerLockSnapshot(lockPath).owner;
  return owner?.pid === admission.pid && owner.createdAtMs === admission.createdAtMs;
}

// A writer that names its one output, and a reader that names its component, pass each other when that output isn't read there:
// the Server's database client was regenerated in 40 seconds, and the App stood still for six minutes (31 December 2026).
function passesWriter(output, component) {
  return Boolean(output && component) && !dependencyOutputAffectsComponent(output, component);
}

export function hasDependencyReadLock(lockPath, env) {
  return inheritedReader(lockPath, env) !== null;
}

// Publish before checking the writer gate. Either the writer sees this record
// and drains it, or the reader sees the writer and withdraws before importing.
// Readers never take an exclusive FIFO turn merely to register consumption.
// Publication admission runs once here; inherited readers/writers retain it.
export async function withDependencyReadLock({ lockPath, installDir, env, signal, wait = true, stableCheckout = false, component, onAdmit }, consume) {
  if (inheritedDependencyWriter(lockPath, env)) return await consume(env);
  const inherited = inheritedReader(lockPath, env);
  if (inherited && (!stableCheckout || inherited.stableCheckout)) return await consume({ ...env, [custodyVariable]: inherited.env[custodyVariable] });
  const directory = `${lockPath}.readers`;
  mkdirSync(directory, { recursive: true });
  const name = `reader-${process.pid}-${stableCheckout ? 'checkout-' : ''}${randomUUID()}.json`;
  const recordPath = join(directory, name);
  const observer = createFileChangeObserver([dirname(lockPath)]);
  const readGate = () => readJsonOwnerLockSnapshot(lockPath).raw;
  const notify = createWorkspaceBuildWaitNotifier({ env, label: 'dependency refresh', kind: 'lock' });
  const startedAt = Date.now();
  let reader;
  // The record pins the generation current at entry until the reader is gone.
  // A generation switched to meanwhile is current, so pruning keeps it while it is.
  const generation = installDir ? readCurrentDependencyGeneration(installDir) : null;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const snapshot = observer.capture(readGate);
      writeJsonAtomicSync(recordPath, { pid: process.pid, ...(generation ? { generation } : {}), ...(component ? { component } : {}) });
      // A finite checkout build must enter before the writer's turn. The
      // writer can then drain those builds while ordinary readers still enter.
      if (!isJsonOwnerFileLockActive(lockPath, { staleAfterMs: DEPENDENCY_LOCK_STALE_AFTER_MS })
        || (!stableCheckout && (writerAdmitsReaders(lockPath)
          || passesWriter(readJsonOwnerLockSnapshot(lockPath).owner?.output, component)))) break;
      unlinkSync(recordPath);
      const owner = readJsonOwnerLockSnapshot(lockPath).owner;
      if (!wait) throw Object.assign(new Error(`Dependency refresh is busy with writer ${describeJsonOwnerLockOwner(owner)}`),
        { code: JSON_OWNER_FILE_LOCK_BUSY_ERROR_CODE, dependencyRefreshWriterBusy: true });
      notify({ lockPath, owner, waitedMs: Date.now() - startedAt });
      await observer.wait({ snapshot, readSnapshot: readGate, maxWaitMs: DEFAULT_FILE_CHANGE_CATCH_UP_MS, signal });
    }
    observer.close();
    reader = { active: true, stableCheckout, env: { ...env,
      [custodyVariable]: JSON.stringify({ lockPath, name, pid: process.pid }) } };
    signal?.throwIfAborted();
    return await readers.run(new Map([...(readers.getStore() ?? []), [lockPath, reader]]), async () => {
      await onAdmit?.();
      return await consume(reader.env);
    });
  } finally {
    observer.close();
    if (reader) reader.active = false;
    try { unlinkSync(recordPath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    // This reader, or a Stack that has exited since, may have been the last
    // holder of a replaced generation: remove what nothing needs any more (the
    // writer prunes at its switch). Nothing retired: one directory read.
    if (reader && generation) {
      await pruneDependencyGenerations(installDir, { readersDir: directory });
    }
  }
}

function readerComponent(recordPath) {
  try { return JSON.parse(readFileSync(recordPath, 'utf8')).component; }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
}

// The writer already excludes new readers of the kind it is draining.
// Filesystem departures wake this wait; the existing catch-up policy handles
// a process that died without unlinking its immutable record.
export async function waitForDependencyReaders({ lockPath, env, signal, wait = true, stableCheckoutOnly = false, output, reportBlockingReader }) {
  const directory = `${lockPath}.readers`;
  mkdirSync(directory, { recursive: true });
  const observer = createFileChangeObserver([directory]);
  const startedAt = Date.now();
  const notify = createWorkspaceBuildWaitNotifier({ env, label: 'dependency consumers', kind: 'lock' });
  const inspect = () => {
    const active = [];
    for (const name of readdirSync(directory)) {
      const match = dependencyReaderName.exec(name);
      if (!match || (stableCheckoutOnly && !match[2])) continue;
      const pid = Number(match[1]);
      if (observePidLiveness(pid).status === 'dead') {
        try { unlinkSync(join(directory, name)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      } else if (!output || !passesWriter(output, readerComponent(join(directory, name)))) active.push({ name, pid });
    }
    return active.sort((a, b) => a.name.localeCompare(b.name));
  };
  try {
    for (;;) {
      signal?.throwIfAborted();
      const snapshot = observer.capture(() => JSON.stringify(inspect()));
      const active = JSON.parse(snapshot);
      if (active.length === 0) return;
      if (!wait) throw Object.assign(new Error(`Dependency refresh is busy with consumer pid=${active[0].pid}`),
        { code: JSON_OWNER_FILE_LOCK_BUSY_ERROR_CODE });
      reportBlockingReader?.(active[0].pid);
      notify({ lockPath, owner: active[0], waitedMs: Date.now() - startedAt });
      await observer.wait({ snapshot, readSnapshot: () => JSON.stringify(inspect()),
        maxWaitMs: DEFAULT_FILE_CHANGE_CATCH_UP_MS, signal });
    }
  } finally {
    reportBlockingReader?.(undefined);
    observer.close();
  }
}
