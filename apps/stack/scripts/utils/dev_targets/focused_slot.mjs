import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, constants, lstatSync, mkdirSync, openSync, readdirSync, unlinkSync } from 'node:fs';
import { constants as osConstants } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readLinuxHostAvailableMemoryKiB } from '../proc/admission_memory.mjs';
import { observeWorkerFilesystem } from './worker_disk_budget.mjs';

// A host's configured number of concurrent focused runs. A run claims a warm
// checkout or creates one, and returns it, so the pool never exceeds the slots.
// A line longer than `waitingLimit` starts sooner elsewhere; 0 takes only a free slot.
const memoryFloorKiB = 20 * 1024 ** 2;
const memoryRefusal = 'HSTACK_FOCUSED_SLOT_MEMORY';
const diskRefusal = 'HSTACK_FOCUSED_SLOT_DISK';
const fullRefusal = 'HSTACK_FOCUSED_SLOT_FULL';
// Printed before the "granted" line: the caller can still use the ordinary route.
const refusalExits = { [memoryRefusal]: 76, [diskRefusal]: 77, [fullRefusal]: 78 };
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

async function enterQueue(root, signal, waitingLimit) {
  const registration = openLock(join(root, 'arrivals.lock'));
  try {
    await lock(registration, signal);
    const waiting = readdirSync(root).filter(entry => ticketPattern.test(entry)).length;
    if (waiting >= Math.max(waitingLimit, 1)) {
      throw Object.assign(new Error(`${waiting} runs already wait for a slot`), { code: fullRefusal });
    }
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

async function takeSlot(paths, signal, wait) {
  for (const path of paths) {
    const fd = await lockSlot(path, signal, true);
    if (fd !== undefined) return fd;
  }
  if (!wait) throw Object.assign(new Error('every slot is busy'), { code: fullRefusal });
  // Only the FIFO head reaches these blocking locks. Wait on any permit's
  // real release and cancel the other lock helpers without polling the host.
  const selection = new AbortController();
  const waiting = signal ? AbortSignal.any([signal, selection.signal]) : selection.signal;
  const candidates = paths.map(path => lockSlot(path, waiting, false));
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
      if (result.status === 'fulfilled' && result.value !== chosen) closeSync(result.value);
    }
  }
}

export async function runFocusedSlot({ execution, diskFloorBytes, slots, waitingLimit, signal, onQueued }, run, {
  observeMemoryKiB = readLinuxHostAvailableMemoryKiB,
  observeAvailableDiskBytes = parent => observeWorkerFilesystem(parent).availableBytes,
} = {}) {
  signal?.throwIfAborted();
  if (process.platform !== 'linux' || !isAbsolute(execution)
      || !Number.isSafeInteger(diskFloorBytes) || diskFloorBytes <= 0
      || !Number.isSafeInteger(slots) || slots < 1 || !Number.isSafeInteger(waitingLimit) || waitingLimit < 0) {
    throw new Error('focused slots require a Linux worker, an absolute execution path, a disk floor, a slot count and a waiting limit');
  }
  const parent = dirname(execution);
  const root = join(parent, `focused-direct-slots-${process.getuid()}`);
  try { mkdirSync(root, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const directory = lstatSync(root);
  if (!directory.isDirectory() || directory.uid !== process.getuid() || (directory.mode & 0o077) !== 0) {
    throw new Error('focused slot directory is not private to the worker user');
  }
  const ticket = await enterQueue(root, signal, waitingLimit);
  let permit;
  try {
    try {
      onQueued?.();
      await waitForTurn(root, ticket.name, signal);
      permit = await takeSlot(Array.from({ length: slots }, (_, index) => join(root, `slot-${index}.lock`)), signal, waitingLimit > 0);
      signal?.throwIfAborted();
      const availableMemory = observeMemoryKiB();
      if (!(availableMemory >= memoryFloorKiB)) {
        throw Object.assign(new Error(`MemAvailable=${availableMemory} KiB, floor=${memoryFloorKiB} KiB`), { code: memoryRefusal });
      }
      const availableDisk = observeAvailableDiskBytes(parent);
      if (!(availableDisk >= diskFloorBytes)) {
        throw Object.assign(new Error(`available disk=${availableDisk} bytes, floor=${diskFloorBytes} bytes`), { code: diskRefusal });
      }
    } finally { ticket.release(); }
    return await run(permit);
  } finally {
    if (permit !== undefined) closeSync(permit);
  }
}

async function runAttached({ execution, diskFloorBytes, slots, waitingLimit }, command, args) {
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
    return await runFocusedSlot({ execution, diskFloorBytes, slots, waitingLimit, signal: pending.signal }, async permit => {
      console.log('[focused-slot] granted');
      input.off('readable', watchEof);
      // Share the locked open file description with outer custody. SSH or
      // driver death closes stdin and leaves capacity occupied until custody
      // settles. Custody closes the descriptor at its payload boundary.
      const custody = spawn(command, args, {
        env: { ...process.env, HAPPIER_FOCUSED_SLOT_LEASE_FD: String(custodyPermitFd) },
        stdio: ['pipe', 'inherit', 'inherit', ...Array(custodyPermitFd - 3).fill('ignore'), permit],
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
  const [execution, diskFloor, slots, waitingLimit, separator, command, ...args] = process.argv.slice(2);
  try {
    if (separator !== '--' || !command) throw new Error('usage: focused_slot.mjs <execution> <disk-floor-bytes> <slots> <waiting-limit> -- <command> [arguments]');
    process.exitCode = await runAttached({ execution, diskFloorBytes: Number(diskFloor), slots: Number(slots), waitingLimit: Number(waitingLimit) }, command, args);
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
