import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, constants, lstatSync, mkdirSync, openSync, readdirSync, unlinkSync } from 'node:fs';
import { constants as osConstants } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveNativeHostAdmissionContext } from '../proc/admission_client.mjs';
import { readLinuxHostAvailableMemoryKiB } from '../proc/admission_memory.mjs';
import { focusedIdleDirectories, retireHistoricalFocusedWorktree } from './focused_worktree_pool.mjs';
import { observeWorkerFilesystem } from './worker_disk_budget.mjs';

// A host's configured number of concurrent focused runs. A run claims a warm
// checkout of its own repository or creates one, and returns it. Checkouts of
// another repository stay behind unused, so a run short of disk removes them.
const memoryFloorKiB = 20 * 1024 ** 2;
const memoryRefusal = 'HSTACK_FOCUSED_SLOT_MEMORY';
const diskRefusal = 'HSTACK_FOCUSED_SLOT_DISK';
// Printed before the "granted" line: the caller can still use the ordinary route.
const refusalExits = { [memoryRefusal]: 76, [diskRefusal]: 77 };
const custodyPermitFd = 10;
const ticketPattern = /^wait-\d{24}-[0-9a-f-]{36}$/u;

function lock(fd, signal, nonblock = false) {
  signal?.throwIfAborted();
  // The utility locks the open file description shared with fd. Its own exit
  // leaves the lock with this process until the last fd is closed.
  const child = spawn('flock', [nonblock ? '--nonblock' : '--exclusive', '3'], {
    signal, stdio: ['ignore', 'ignore', 'inherit', fd],
  });
  return new Promise((resolve, reject) => {
    let launchError;
    child.once('error', error => { launchError = error; });
    child.once('close', status => {
      if (signal?.aborted) reject(signal.reason);
      else if (launchError) reject(launchError);
      else if (status === 0 || (nonblock && status === 1)) resolve(status === 0);
      else reject(new Error(`focused slot flock failed (${status})`));
    });
  });
}

function openLock(path, create = true) {
  return openSync(path, constants.O_RDWR | constants.O_NOFOLLOW | (create ? constants.O_CREAT : 0), 0o600);
}

function removeTicket(path) {
  try { unlinkSync(path); }
  catch (error) {
    if (error.code !== 'ENOENT') console.error(`[focused-slot] ticket cleanup failed (${error.code})`);
  }
}

async function enterQueue(root, signal) {
  const registration = openLock(join(root, 'arrivals.lock'));
  try {
    await lock(registration, signal);
    // flock's wake order is not a FIFO contract. Assign a monotonic ticket in
    // this short critical section so later entrants cannot pass earlier ones.
    const name = `wait-${process.hrtime.bigint().toString().padStart(24, '0')}-${randomUUID()}`;
    const path = join(root, name);
    const fd = openLock(path);
    try {
      await lock(fd, signal);
      return { name, release: () => { removeTicket(path); closeSync(fd); } };
    } catch (error) {
      removeTicket(path);
      closeSync(fd);
      throw error;
    }
  } finally { closeSync(registration); }
}

async function waitForTurn(root, name, signal) {
  for (;;) {
    signal?.throwIfAborted();
    const predecessor = readdirSync(root).filter(entry => ticketPattern.test(entry) && entry < name).sort().at(-1);
    if (!predecessor) return;
    const path = join(root, predecessor);
    let fd;
    try { fd = openLock(path, false); }
    catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    try {
      await lock(fd, signal);
      // A predecessor removes its ticket before releasing. If killed, its fd
      // still closes in the kernel and the next waiter retires the stale name.
      removeTicket(path);
    } finally { closeSync(fd); }
  }
}

async function lockSlot(path, signal, nonblock) {
  const fd = openLock(path);
  let acquired = false;
  try {
    acquired = await lock(fd, signal, nonblock);
    return acquired ? fd : undefined;
  } finally {
    if (!acquired) closeSync(fd);
  }
}

async function takeSlot(paths, signal) {
  for (const [index, path] of paths.entries()) {
    const fd = await lockSlot(path, signal, true);
    if (fd !== undefined) return { fd, index };
  }
  // Only the FIFO head reaches these blocking locks. Wait on any permit's
  // real release and cancel the other lock helpers without polling the host.
  const selection = new AbortController();
  const waiting = signal ? AbortSignal.any([signal, selection.signal]) : selection.signal;
  const candidates = paths.map(async (path, index) => ({ fd: await lockSlot(path, waiting, false), index }));
  let chosen;
  try {
    chosen = await Promise.any(candidates);
    return chosen;
  } catch (error) {
    signal?.throwIfAborted();
    throw error.errors[0];
  } finally {
    selection.abort();
    for (const result of await Promise.allSettled(candidates)) {
      if (result.status === 'fulfilled' && result.value !== chosen) closeSync(result.value.fd);
    }
  }
}

/** Removes kept checkouts, longest unused first, until the disk has enough room. Returns the free bytes. */
function freeDiskFromIdleCheckouts(parent, neededBytes, observeAvailableDiskBytes) {
  let available = observeAvailableDiskBytes(parent);
  if (available >= neededBytes) return available;
  const idle = focusedIdleDirectories(parent, undefined, { dedicated: true })
    .flatMap(path => {
      const info = lstatSync(path, { throwIfNoEntry: false });
      return info ? [{ path, info }] : [];
    }).sort((a, b) => a.info.ctimeMs - b.info.ctimeMs);
  for (const { path, info } of idle) {
    try { retireHistoricalFocusedWorktree(path, info); }
    catch (error) {
      // Another run claimed this checkout first.
      if (error.code !== 'ENOENT' && error.code !== 'EAGAIN') throw error;
      continue;
    }
    available = observeAvailableDiskBytes(parent);
    if (available >= neededBytes) break;
  }
  return available;
}

export async function runFocusedSlot({ execution, diskFloorBytes, slots, signal, onQueued }, run, {
  observeMemoryKiB = readLinuxHostAvailableMemoryKiB,
  observeAvailableDiskBytes = parent => observeWorkerFilesystem(parent).availableBytes,
} = {}) {
  signal?.throwIfAborted();
  if (process.platform !== 'linux' || !isAbsolute(execution)
      || !Number.isSafeInteger(diskFloorBytes) || diskFloorBytes <= 0
      || !Number.isSafeInteger(slots) || slots < 1) {
    throw new Error('focused slots require a Linux worker, an absolute execution path, a disk floor and a slot count');
  }
  const parent = dirname(execution);
  const root = join(parent, `focused-direct-slots-${process.getuid()}`);
  try { mkdirSync(root, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const directory = lstatSync(root);
  if (!directory.isDirectory() || directory.uid !== process.getuid() || (directory.mode & 0o077) !== 0) {
    throw new Error('focused slot directory is not private to the worker user');
  }
  const ticket = await enterQueue(root, signal);
  let permit;
  try {
    try {
      onQueued?.();
      await waitForTurn(root, ticket.name, signal);
      permit = await takeSlot(Array.from({ length: slots }, (_, index) => join(root, `slot-${index}.lock`)), signal);
      signal?.throwIfAborted();
      const availableMemory = observeMemoryKiB();
      if (!(availableMemory >= memoryFloorKiB)) {
        throw Object.assign(new Error(`MemAvailable=${availableMemory} KiB, floor=${memoryFloorKiB} KiB`), { code: memoryRefusal });
      }
      const availableDisk = freeDiskFromIdleCheckouts(parent, diskFloorBytes, observeAvailableDiskBytes);
      if (!(availableDisk >= diskFloorBytes)) {
        throw Object.assign(new Error(`available disk=${availableDisk} bytes, floor=${diskFloorBytes} bytes`), { code: diskRefusal });
      }
    } finally { ticket.release(); }
    return await run(permit);
  } finally {
    if (permit !== undefined) closeSync(permit.fd);
  }
}

async function runAttached({ execution, diskFloorBytes, slots }, command, args) {
  const pending = new AbortController();
  const input = process.stdin;
  const watchEof = () => {};
  const cancel = () => pending.abort();
  const signals = ['SIGHUP', 'SIGINT', 'SIGTERM'];
  // A readable listener lets a closed, idle SSH pipe cancel a queued request.
  // Leave bytes in the readable buffer for the existing custody lifeline.
  input.on('readable', watchEof);
  input.once('end', cancel);
  for (const signal of signals) process.on(signal, cancel);
  try {
    const { root, machine } = await resolveNativeHostAdmissionContext(process.env, pending.signal);
    return await runFocusedSlot({ execution, diskFloorBytes, slots, signal: pending.signal }, async permit => {
      console.log('[focused-slot] granted');
      input.off('readable', watchEof);
      // Share the locked open file description with outer custody. SSH or
      // driver death closes stdin and leaves capacity occupied until custody
      // settles. Custody closes the descriptor at its payload boundary.
      // Vitest's own module cache is on by default and keyed by path alone here.
      // The worker turns it on where a key covers what else decides an import.
      const custody = spawn(command, args, {
        env: { ...process.env, VITEST_FS_MODULE_CACHE: '0', HAPPIER_FOCUSED_SLOT_LEASE_FD: String(custodyPermitFd),
          HAPPIER_FOCUSED_SLOT_INDEX: String(permit.index),
          // The place is this run's admission. A build inside it that asked the
          // host for another one held the place idle: on 2026-12-24 all 16
          // places on nl2 waited for disk that only their own end could free.
          HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT: root, HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE: machine,
          HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT: String(process.pid) },
        stdio: ['pipe', 'inherit', 'inherit', ...Array(custodyPermitFd - 3).fill('ignore'), permit.fd],
      });
      const endCustodyInput = () => custody.stdin.end();
      pending.signal.addEventListener('abort', endCustodyInput, { once: true });
      custody.stdin.on('error', error => {
        if (error.code !== 'EPIPE' && error.code !== 'ERR_STREAM_DESTROYED') {
          console.error(`[focused-slot] custody stdin failed (${error.code})`);
        }
      });
      input.pipe(custody.stdin);
      try {
        const [code, signal] = await once(custody, 'close');
        return code ?? 128 + osConstants.signals[signal];
      } finally {
        input.unpipe(custody.stdin);
        pending.signal.removeEventListener('abort', endCustodyInput);
      }
    });
  } finally {
    input.off('end', cancel);
    input.off('readable', watchEof);
    input.destroy();
    for (const signal of signals) process.off(signal, cancel);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [execution, diskFloor, slots, separator, command, ...args] = process.argv.slice(2);
  try {
    if (separator !== '--' || !command) throw new Error('usage: focused_slot.mjs <execution> <disk-floor-bytes> <slots> -- <command> [arguments]');
    process.exitCode = await runAttached({ execution, diskFloorBytes: Number(diskFloor), slots: Number(slots) }, command, args);
  } catch (error) {
    if (Object.hasOwn(refusalExits, error.code)) {
      console.error(`[focused-slot] refused=${error.code} ${error.message}`);
      process.exitCode = refusalExits[error.code];
    } else if (error.name === 'AbortError') {
      process.exitCode = 130;
    } else {
      console.error(`[focused-slot] ${error.message}`);
      process.exitCode = 1;
    }
  }
}
