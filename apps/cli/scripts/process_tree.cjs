const { constants: { errno } } = require('node:os');

async function psList() { return (await import('ps-list')).default(); }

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

async function readDescendantPids(enumerate) {
  const processes = await enumerate();
  const childrenByParent = new Map();
  for (const p of processes) {
    if (typeof p.pid !== 'number' || typeof p.ppid !== 'number') continue;
    const list = childrenByParent.get(p.ppid) ?? [];
    list.push(p.pid);
    childrenByParent.set(p.ppid, list);
  }

  return (roots, includeRoots = true) => {
    const out = [];
    const seen = new Set();
    const visit = (pid) => {
      if (seen.has(pid)) return;
      seen.add(pid);
      for (const childPid of childrenByParent.get(pid) ?? []) visit(childPid);
      out.push(pid);
    };
    for (const root of roots) {
      if (includeRoots) visit(root);
      else for (const child of childrenByParent.get(root) ?? []) visit(child);
    }
    return out;
  };
}

async function resolveDescendantPids(enumerate) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await readDescendantPids(enumerate);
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
  for (const release of fencedRoots) release();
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

function holdFencedRoot(release) {
  if (!fenceExitGuardInstalled) {
    fenceExitGuardInstalled = true;
    process.on('exit', releaseFencedRoots);
  }
  if (fencedRoots.size === 0) {
    for (const signal of FENCE_TERMINATION_SIGNALS) process.prependListener(signal, onFenceSignal);
  }
  fencedRoots.add(release);
}

function releaseFencedRoot(release) {
  fencedRoots.delete(release);
  if (fencedRoots.size === 0) removeFenceSignalGuards();
}

async function killProcessTree(proc, opts, enumerate = psList) {
  const pid = proc.pid;
  const rootHasExited = () => proc.exitCode != null || proc.signalCode != null;
  if (!pid || rootHasExited()) return { rootObservedAlive: false };

  const graceMs = Math.max(1, opts?.graceMs ?? 1000);
  let probeFailed = false;
  let signallingFailed = false;
  let discoveryFailed = false;
  let discoveryErrorCode;
  const onSignalFailure = () => { signallingFailed = true; };
  const incomplete = () => Object.assign(new Error('Process-tree termination could not be verified'), {
    code: 'process_tree_termination_incomplete',
    // Keep categories and the recognized code only: native error text can contain private data.
    discoveryFailed,
    discoveryErrorCode,
    probeFailed,
    signallingFailed,
  });
  const primaryFingerprint = proc.processInstanceFingerprint;
  const expectedFingerprints = primaryFingerprint === undefined ? null : new Map([[pid, primaryFingerprint]]);
  // Root admission uses the retained generations. A fresh child can reuse
  // one of these PIDs without acquiring that root's authority.
  const rootFingerprints = new Map([[pid, primaryFingerprint]]);
  const pendingAncestry = new Set();
  if (expectedFingerprints) {
    for (const target of opts?.retainedDescendants ?? []) {
      if (expectedFingerprints.get(target.pid) === target.processInstanceFingerprint) continue;
      if (target.ancestryUnverified || target.processInstanceFingerprint === null) pendingAncestry.add(target.pid);
      else rootFingerprints.set(target.pid, target.processInstanceFingerprint);
      expectedFingerprints.set(target.pid, target.processInstanceFingerprint);
    }
  }
  const readFingerprint = opts?.readProcessInstanceFingerprint;
  // A ChildProcess can revoke custody through its exit observation. A saved
  // root and its discovered children keep the OS birth witness instead.
  const isAlive = (targetPid) => !(targetPid === pid && rootHasExited())
    && isPidAliveBySignal(targetPid, () => { probeFailed = true; });
  const stillOwned = (targetPid, expected = expectedFingerprints?.get(targetPid)) => {
    if (targetPid === pid && rootHasExited()) return false;
    if (!expectedFingerprints) return true;
    const observed = expected && readFingerprint?.(targetPid);
    if (observed) return observed === expected;
    if (isAlive(targetPid)) probeFailed = true;
    return false;
  };
  const kill = (targetPid, signal, expected) => {
    if (!stillOwned(targetPid, expected)) return false;
    bestEffortKillPid(targetPid, signal, onSignalFailure);
    return true;
  };
  const killPrimary = signal => kill(pid, signal, primaryFingerprint);
  const stillOwnsPrimary = () => stillOwned(pid, primaryFingerprint);
  const stillOwnedRoot = target => stillOwned(target, rootFingerprints.get(target));
  const releaseOnOwnerExit = () => {
    killPrimary('SIGTERM');
    killPrimary('SIGCONT');
  };

  // An owned ChildProcess can be stopped during discovery because its exit observation
  // also lets the exit guard release the fence. A retained PID requires a readable birth
  // witness at every effect. If that read fails after SIGSTOP, we cannot safely resume it.
  let rootObservedAlive = isAlive(pid) && stillOwnsPrimary();
  const roots = expectedFingerprints ? [...rootFingerprints.keys()].filter(target => isAlive(target) && stillOwnedRoot(target)) : [pid];
  if (expectedFingerprints && roots.length === 0 && !probeFailed) {
    if ([...pendingAncestry].some(target => isAlive(target) && stillOwned(target)) || probeFailed) {
      discoveryFailed = true;
      throw incomplete();
    }
    return { rootObservedAlive };
  }
  const rootStopped = !expectedFingerprints && process.platform !== 'win32' && rootObservedAlive;
  if (rootStopped) {
    holdFencedRoot(releaseOnOwnerExit);
    killPrimary('SIGSTOP');
  }

  let descendants = [];
  // A census can establish which live generations need observation even when
  // it cannot establish authority to signal them.
  const witnessChildren = (observed) => {
    const changed = new Set();
    const observableRoots = roots.filter(target => stillOwnedRoot(target) || !isAlive(target));
    for (const target of observed(observableRoots, false)) {
      if (!isAlive(target)) continue;
      const fingerprint = readFingerprint?.(target);
      if (!fingerprint) {
        // A live PID with no readable birth can only hold retirement open.
        // A later fingerprint by itself cannot restore the lost ancestry.
        probeFailed = true;
        if (!expectedFingerprints.has(target)) {
          expectedFingerprints.set(target, null);
          pendingAncestry.add(target);
        }
      } else if (!(target === pid && fingerprint === primaryFingerprint) && expectedFingerprints.get(target) !== fingerprint) {
        expectedFingerprints.set(target, fingerprint);
        pendingAncestry.add(target);
        changed.add(target);
      }
    }
    return changed;
  };
  const confirm = async () => {
    const observed = await resolveDescendantPids(enumerate);
    const confirmed = observed(roots.filter(stillOwnedRoot));
    // A live generation absent from either observation is not admitted.
    const changed = witnessChildren(observed);
    const admitted = confirmed.filter(target => !changed.has(target) && isAlive(target) && stillOwned(target));
    const admittedPids = new Set(admitted);
    if ([...pendingAncestry].some(target => !admittedPids.has(target) && stillOwned(target))) discoveryFailed = true;
    return admitted.filter(target => target !== pid || expectedFingerprints.get(target) !== primaryFingerprint);
  };
  try {
    const first = roots.length ? await resolveDescendantPids(enumerate) : () => [];
    descendants = first(roots, false);
    if (expectedFingerprints) {
      // PID-only census rows cannot identify children by themselves. Capture
      // their fingerprints, then confirm the same candidates still descend
      // from the exact root before allowing any of them to be signalled.
      witnessChildren(first);
      descendants = await confirm();
    }
  } catch (error) {
    // The verified root can still receive a best-effort signal. A borrowed
    // tree with a checkpoint keeps its ancestry intact for a later retry.
    discoveryFailed = true;
    discoveryErrorCode = readDiscoveryErrorCode(error);
    descendants = [];
  }
  if (expectedFingerprints && opts?.retainDescendants) {
    const confirmed = new Map(descendants.map(target => [target, expectedFingerprints.get(target)]));
    // A first observation can hold the descriptor open, but only confirmed ancestry
    // grants new signal authority. This evidence survives even failed discovery.
    const checkpoint = () => opts.retainDescendants([...new Set([...confirmed.keys(), ...pendingAncestry])].map(target => {
      const fingerprint = expectedFingerprints.get(target);
      return {
        pid: target,
        processInstanceFingerprint: fingerprint,
        ...(fingerprint && confirmed.get(target) !== fingerprint ? { ancestryUnverified: true } : {}),
      };
    }));
    try {
      if (await checkpoint() && !discoveryFailed && !probeFailed) {
        descendants = await confirm();
        if (discoveryFailed || probeFailed) await checkpoint();
      }
    } catch (error) {
      discoveryFailed = true;
      discoveryErrorCode = readDiscoveryErrorCode(error);
    }
  }
  // Discovery yields to the OS: an externally killed root may have lost its descendants.
  // Retain discovered descendants, but never resume or signal an exited root by its stale PID.
  if (!stillOwnsPrimary()) rootObservedAlive = false;
  // An incomplete snapshot is retryable while the retained root still owns its children.
  // Killing that root would orphan the unverified children and erase their ancestry.
  if (expectedFingerprints && opts?.retainDescendants && (discoveryFailed || probeFailed)) throw incomplete();
  const all = rootObservedAlive || (!expectedFingerprints && !rootHasExited())
    ? [...descendants, pid] : descendants;

  // Try graceful first (children-first).
  for (const targetPid of descendants) kill(targetPid, 'SIGTERM');
  if (rootStopped) killPrimary('SIGCONT');
  killPrimary('SIGTERM');
  if (rootStopped) releaseFencedRoot(releaseOnOwnerExit);
  await waitForAllGone(all, graceMs, isAlive);

  const remaining = all.filter((p) => isAlive(p));
  if (remaining.length === 0 && !discoveryFailed && !probeFailed && !signallingFailed) return { rootObservedAlive };

  const forced = remaining.filter(targetPid => kill(targetPid, 'SIGKILL'));
  await waitForAllGone(forced, Math.min(250, graceMs), isAlive);
  // A signalable PID alone may be a defunct child. Preserve the existing reap semantics;
  // only actual OS failures make this best-effort cleanup explicitly incomplete.
  if (discoveryFailed || probeFailed || signallingFailed) throw incomplete();
  return { rootObservedAlive };
}

module.exports = { isPidAliveBySignal, killProcessTree };
