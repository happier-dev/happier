const { execFile } = require('node:child_process');
const { constants: { errno } } = require('node:os');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const DEFAULT_GRACE_MS = 1000;

async function listProcessAncestry() {
  if (process.platform === 'win32') return (await import('ps-list')).default();
  // Only process ancestry is needed. Full argv scans can overflow at an otherwise
  // ordinary process count and expose unrelated command lines to this owner.
  const env = { ...process.env };
  // These procps settings change the supported option syntax.
  delete env.PS_PERSONALITY;
  delete env.CMD_ENV;
  const { stdout } = await execFileAsync('ps', ['-A', '-o', 'pid=,ppid='], {
    env,
    maxBuffer: 10_000_000,
  });
  return stdout.trim().split('\n').map((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (!match) throw new Error('Unable to parse process ancestry');
    return { pid: Number(match[1]), ppid: Number(match[2]) };
  });
}

function readDiscoveryErrorCode(error) {
  const code = error && typeof error === 'object' ? error.code : undefined;
  // execFile can report a numeric exit code; system/import codes are fixed identifiers.
  // Never retain arbitrary native strings, messages, paths, stderr or command arguments.
  if (typeof code === 'number') return Number.isSafeInteger(code) ? code : undefined;
  if (typeof code === 'string' && (Object.hasOwn(errno, code)
    || code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND')) return code;
  return undefined;
}

function isPidAliveBySignal(pid, onProbeFailure) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Access denial or an unrecognized probe failure does not establish process death.
    const absent = typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH';
    if (!absent) onProbeFailure?.();
    return !absent;
  }
}

async function resolveDescendantPidsOnce(rootPid, enumerate) {
  const processes = await enumerate();
  const childrenByParent = new Map();
  for (const p of processes) {
    if (typeof p.pid !== 'number' || typeof p.ppid !== 'number') continue;
    const list = childrenByParent.get(p.ppid) ?? [];
    list.push(p.pid);
    childrenByParent.set(p.ppid, list);
  }

  const out = [];
  const seen = new Set([rootPid]);
  const visit = (pid) => {
    const kids = childrenByParent.get(pid) ?? [];
    for (const childPid of kids) {
      if (seen.has(childPid)) continue;
      seen.add(childPid);
      visit(childPid);
      out.push(childPid);
    }
  };

  visit(rootPid);
  return out;
}

async function resolveDescendantPids(rootPid, enumerate) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await resolveDescendantPidsOnce(rootPid, enumerate);
    } catch (error) {
      lastError = error;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  throw lastError;
}

function bestEffortKillPid(pid, signal, onSignalFailure) {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH')) {
      onSignalFailure();
    }
  }
}

async function waitForAllGone(pids, timeoutMs, isAlive) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (pids.every((pid) => !isAlive(pid))) return;
    await new Promise((r) => setTimeout(r, 25));
  }
}

// Roots currently held by the discovery fence below. A stopped process never acts on SIGTERM,
// so if this owner exits or is signalled mid-discovery the root would stay frozen and orphaned.
const fencedRoots = new Set();
let fenceExitGuardInstalled = false;
const FENCE_TERMINATION_SIGNALS = process.platform === 'win32' ? [] : ['SIGTERM', 'SIGINT', 'SIGHUP'];

function releaseFencedRoots() {
  for (const proc of fencedRoots) {
    if (proc.exitCode != null || proc.signalCode != null) continue;
    bestEffortKillPid(proc.pid, 'SIGTERM', () => {});
    bestEffortKillPid(proc.pid, 'SIGCONT', () => {});
  }
  fencedRoots.clear();
  removeFenceSignalGuards();
}

function onFenceSignal(signal) {
  // Listening for a signal replaces its default termination; restore it when no other owner handles it.
  // The guard is prepended, so every other handler (including one-time handlers) is still registered here.
  const otherOwnersHandleSignal = process.listenerCount(signal) > 1;
  // An existing shutdown handler may still await discovery. Keep its ancestry fence
  // until cleanup resumes normally or the exit guard observes the owner's actual exit.
  if (otherOwnersHandleSignal) return;
  releaseFencedRoots();
  process.kill(process.pid, signal);
}

function removeFenceSignalGuards() {
  for (const signal of FENCE_TERMINATION_SIGNALS) process.off(signal, onFenceSignal);
}

function holdFencedRoot(proc) {
  if (!fenceExitGuardInstalled) {
    fenceExitGuardInstalled = true;
    process.on('exit', releaseFencedRoots);
  }
  if (fencedRoots.size === 0) {
    for (const signal of FENCE_TERMINATION_SIGNALS) process.prependListener(signal, onFenceSignal);
  }
  fencedRoots.add(proc);
}

function releaseFencedRoot(proc) {
  fencedRoots.delete(proc);
  if (fencedRoots.size === 0) removeFenceSignalGuards();
}

async function killProcessTree(
  proc, opts, enumerate = listProcessAncestry,
  readFingerprint = pid => require('@happier-dev/cli-common/processInstance').readProcessInstanceFingerprint(pid),
) {
  const pid = proc.pid;
  const rootHasExited = () => proc.exitCode != null || proc.signalCode != null;
  if (!pid || rootHasExited()) return { rootObservedAlive: false };

  const graceMs = Math.max(1, opts?.graceMs ?? DEFAULT_GRACE_MS);
  let probeFailed = false;
  let signallingFailed = false;
  const onSignalFailure = () => { signallingFailed = true; };
  // An observed child exit revokes authority over its numeric PID, including after a wait.
  const isAlive = (targetPid) => !(targetPid === pid && rootHasExited())
    && isPidAliveBySignal(targetPid, () => { probeFailed = true; });
  const kill = (targetPid, signal) => {
    if (targetPid !== pid || !rootHasExited()) bestEffortKillPid(targetPid, signal, onSignalFailure);
  };

  // Keep child runtimes attached to their owning CLI process tree and explicitly terminate
  // descendants on disposal so provider processes cannot outlive their supervisor.
  // On POSIX, stop the root before taking the process-tree snapshot. Without this fence, a
  // freshly spawned descendant can be reported to its parent before it is visible in the
  // process listing; killing the parent then reparents that descendant and loses the only
  // relationship that lets this owner find it.
  let rootObservedAlive = isAlive(pid);
  const rootStopped = process.platform !== 'win32' && rootObservedAlive;
  if (rootStopped) {
    holdFencedRoot(proc);
    kill(pid, 'SIGSTOP');
  }

  let descendants;
  let discoveryFailed = false;
  let discoveryErrorCode;
  try {
    // Discovery completes while the root is still held. The signal grace only starts
    // after discovery, so a slow listing cannot orphan descendants at terminal teardown.
    descendants = await resolveDescendantPids(pid, enumerate);
  } catch (error) {
    // Process enumeration is an external best-effort boundary. The known root must still be
    // resumed and terminated when the OS denies or transiently exhausts that boundary; making
    // every caller fail before that attempt leaves the known root alive. Afterward,
    // missing discovery remains an unverified cleanup, not successful completion.
    discoveryFailed = true;
    discoveryErrorCode = readDiscoveryErrorCode(error);
    descendants = [];
  }
  const identifyDescendant = async (targetPid) => {
    try {
      const fingerprint = await readFingerprint(targetPid);
      if (fingerprint) return fingerprint;
    } catch {
      // Unavailable identity can never authorize a signal.
    }
    if (isAlive(targetPid)) probeFailed = true;
    return null;
  };

  // Try graceful first (children-first). Keep the generation observed before TERM
  // so a process reusing the numeric PID during grace is outside our custody.
  const descendantIdentities = new Map();
  for (const targetPid of descendants) {
    const fingerprint = await identifyDescendant(targetPid);
    if (!fingerprint) continue;
    descendantIdentities.set(targetPid, fingerprint);
    kill(targetPid, 'SIGTERM');
  }

  // Discovery and identity reads yield to the OS. An observed root exit revokes
  // authority over its numeric PID, but keeps custody of captured descendants.
  if (rootHasExited()) rootObservedAlive = false;
  const all = [...descendantIdentities.keys()];
  if (!rootHasExited()) all.push(pid);
  if (rootStopped) kill(pid, 'SIGCONT');
  kill(pid, 'SIGTERM');
  releaseFencedRoot(proc);
  await waitForAllGone(all, graceMs, isAlive);

  const forceSignalled = [];
  for (const targetPid of all) {
    if (!isAlive(targetPid)) continue;
    if (targetPid !== pid && await identifyDescendant(targetPid) !== descendantIdentities.get(targetPid)) continue;
    kill(targetPid, 'SIGKILL');
    forceSignalled.push(targetPid);
  }
  await waitForAllGone(forceSignalled, Math.min(250, graceMs), isAlive);
  // A signalable PID alone may be a defunct child. Preserve the existing reap semantics;
  // only actual OS failures make this best-effort cleanup explicitly incomplete.
  if (discoveryFailed || probeFailed || signallingFailed) {
    throw Object.assign(new Error('Process-tree termination could not be verified'), {
      code: 'process_tree_termination_incomplete',
      // Keep categories and the recognized code only: native error text can contain private data.
      discoveryFailed,
      discoveryErrorCode,
      probeFailed,
      signallingFailed,
    });
  }
  return { rootObservedAlive };
}

module.exports = { isPidAliveBySignal, killProcessTree, listProcessAncestry };
