import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, watch,
  writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { gitIn } from './commitProducerClosure.mjs';
import { syncPublishedIndex } from './commitSharedIndex.mjs';

export const COMMIT_GATE_REEXEC = Symbol('commit gate re-execution');

export function commitGateLockPath(repo) {
  const common = gitIn(repo)(['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
  return join(common, 'p03-commit-partial.lock');
}

function startFlock(repo, fd, flags) {
  const child = spawn('flock', [...flags, '3'], { cwd: repo, stdio: ['ignore', 'ignore', 'inherit', fd] });
  const result = once(child, 'exit').then(([code, signal]) => {
    if (code === 1 && flags.includes('-n')) return false;
    if (code !== 0) throw new Error(`commit gate: flock failed (${signal ?? code})`);
    return true;
  });
  return { child, result };
}

function flock(repo, fd, flags) {
  return startFlock(repo, fd, flags).result;
}

export async function lockCommitWriterFile(repo, path, { create = false, wait = false } = {}) {
  let fd;
  try { fd = openSync(path, create ? 'a+' : 'r+', 0o600); }
  catch (error) { if (error.code === 'ENOENT' && !create) return; throw error; }
  try {
    if (await flock(repo, fd, wait ? ['-x'] : ['-x', '-n'])) return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  closeSync(fd);
}

// Derived-file publishers need a stable ref during publication but do not move it.
export async function withStableCommitRef({ repo, onWait }, run) {
  if (process.platform === 'win32') return await run();
  const fd = openSync(commitGateLockPath(repo), 'a');
  try {
    try {
      if (!await flock(repo, fd, ['-s', '-n'])) {
        onWait?.();
        await flock(repo, fd, ['-s']);
      }
    } catch (error) {
      if (error.code !== 'ENOENT' || error.path !== 'flock') throw error;
      console.error('commit gate: no flock on this host; checking inputs against unlocked HEAD');
    }
    return await run();
  } finally {
    closeSync(fd);
  }
}

// Temporary controller limit for slow off-queue work. Keep the two permits
// outside the writer turn and release them when the admitted child settles.
async function withOffQueuePreparationSlot(repo, prepare) {
  const path = commitGateLockPath(repo);
  const slots = [];
  try {
    for (const index of [1, 2]) {
      const slot = openSync(`${path}.off-queue-${index}`, 'a', 0o600);
      slots.push(slot);
      if (await flock(repo, slot, ['-x', '-n'])) return await prepare();
    }
    console.error('commit gate: waiting for one of two off-queue preparation slots');
    const attempts = slots.map(fd => ({ fd, ...startFlock(repo, fd, ['-x']) }));
    let winner;
    try {
      winner = await Promise.any(attempts.map(({ fd, result }) => result.then(() => fd)));
    } finally {
      const losers = attempts.filter(({ fd }) => fd !== winner);
      for (const { child } of losers) {
        if (child.exitCode === null && child.signalCode === null) child.kill();
      }
      await Promise.allSettled(losers.map(({ result }) => result));
      // If both slots freed together, close the losing descriptor before
      // starting preparation so another writer can use it.
      for (const { fd } of losers) closeSync(slots.splice(slots.indexOf(fd), 1)[0]);
    }
    return await prepare();
  } finally {
    for (const slot of slots) closeSync(slot);
  }
}

function readRecord(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function openTicket(dir) {
  try { return openSync(join(dir, 'writer'), 'r+'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

/** The record exists only while this admitted writer is waiting or landing. Its
 * flock releases if the process dies, even if the pathname survives the writer.
 */
export async function withCommitLock(options, run) {
  const { repo, ref = 'HEAD' } = options;
  const git = gitIn(repo);
  const checkout = git(['rev-parse', '--symbolic-full-name', 'HEAD']).trim();
  const scopeRef = ref === 'HEAD' ? checkout : git(['rev-parse', '--symbolic-full-name', ref]).trim();
  const updatesCheckout = checkout === scopeRef && git(['rev-parse', '--is-bare-repository']).trim() === 'false';
  let published;
  const moveRef = ({ commit, head, reason }) => {
    git(['update-ref', '-m', reason, ref, commit, head]);
    if (updatesCheckout) published = { commit, base: head };
  };
  try {
    const prepareOffQueue = options.prepareBeforeQueue && options.plan && (() => {
      console.error('commit gate: preparing packet before entering the writer queue');
      return withOffQueuePreparationSlot(repo, () => options.plan({
        offQueue: true, writerPriority: Boolean(options.restoresHead),
      }));
    });
    const initialPreparation = prepareOffQueue && (options.initialDiskShortage
      ? { diskLow: options.initialDiskShortage } : await prepareOffQueue());
    return await withPreparedCommitLock({ ...options, ref, git, scopeRef, moveRef, initialPreparation, prepareOffQueue }, run);
  } finally {
    if (published) {
      try {
        const count = await syncPublishedIndex({ repo, checkout, ...published });
        if (count) console.error(`shared index: realigned ${count} entries`);
      } catch (error) {
        console.error(`WARNING HSTACK_SHARED_INDEX_SYNC_FAILED after ${published.commit}: ${error.message}`);
      }
    }
  }
}

async function withPreparedCommitLock({ repo, ref, git, scopeRef, moveRef, label = 'commit-gate', arrival, plan, initialPreparation,
  prepareOffQueue, waitForDisk, waitForPreparation, capacityOnly, initialDiskShortage, onPublishedHold, restoresHead, refresh, maxSpeculativePreparations, preparationMemory,
  stopAfterOffQueueRetry, keepRestorationPriority, lane, onQueueHead, beforeAdmission, onAttached, reexecute, checkDisjoint,
  headAlertMs = 5 * 60_000, heartbeat, beforePublish, onAbandonedWriter }, run) {
  const queueTiming = { preparationWindowWaitMs: 0, fifoWaitMs: 0, fifoWaits: [],
    publicationLockWaitMs: 0, diskCapacityWaitMs: 0 };
  let ticket;
  const currentHead = () => git(['rev-parse', '--verify', ref]).trim();
  const setStage = stage => { if (ticket) heartbeat?.update(ticket, stage); };
  const waitOnCapacity = async shortage => {
    setStage('disk-capacity');
    const started = performance.now();
    try { return await waitForDisk(shortage); }
    finally { queueTiming.diskCapacityWaitMs += performance.now() - started; }
  };
  const needsPreparationRetry = result => waitForPreparation && (result?.compilerUnavailable || result?.preparationUnavailable);
  const prepare = async (action, result) => {
    setStage('preparation');
    result ??= await action();
    while (result?.diskLow && waitForDisk || needsPreparationRetry(result)) {
      if (result.diskLow) await waitOnCapacity(result.diskLow);
      else {
        await waitForPreparation(result);
        beforeAdmission?.();
      }
      setStage('preparation');
      result = await action();
    }
    return result;
  };
  const withoutLock = async () => {
    if (capacityOnly) return await waitForDisk(capacityOnly);
    const prepared = plan && await prepare(prepareOffQueue || plan, initialPreparation || undefined);
    return await run(moveRef, prepared);
  };
  if (process.platform === 'win32') return await withoutLock();

  const path = commitGateLockPath(repo);
  const queue = `${path}.writers`;
  mkdirSync(queue, { recursive: true, mode: 0o700 });
  const at = Number(arrival);
  const arrived = String(Number.isSafeInteger(at) && at > 0 ? at : Date.now()).padStart(16, '0');
  // Keep the existing sortable ticket spelling so writers already waiting see the priority too.
  const priorityPrefix = '0'.repeat(16);
  const usesPreparationWindow = plan && !initialPreparation && !restoresHead
    && Number.isSafeInteger(maxSpeculativePreparations) && maxSpeculativePreparations > 0;
  const preparationMarker = entry => join(queue, `.${entry}.preparation-slot`);
  const preparationEvidence = entry => join(queue, `.${entry}.preparing`);
  const legacyEvidence = entry => join(queue, entry, 'preparing');
  let mark;
  let lock;
  let lockedAt;
  let watcher;
  let headTimer;

  // Tickets are already scoped to the Git common directory. Keep the primary
  // checkout in the record so older controller writers can read linked tickets.
  const primaryWorktree = git(['worktree', 'list', '--porcelain', '-z']).split('\0', 1)[0].slice('worktree '.length);
  const writerRecord = (priority, ordinaryRecheck = false) => JSON.stringify({
    repo: primaryWorktree, ref: scopeRef, restoresHead: priority, ordinaryRecheck,
    preparationWindow: Boolean(usesPreparationWindow), preparationWeight: preparationMemory?.weight,
  });
  const releasePreparationSlot = () => {
    if (!ticket?.preparationSlot) return;
    rmSync(ticket.preparationSlot, { force: true });
    ticket.preparationSlot = undefined;
  };
  const clearPreparationEvidence = entry => rmSync(preparationEvidence(entry), { force: true });

  const enterQueue = async priority => {
    const draft = mkdtempSync(join(queue, '.writer-'));
    const suffix = basename(draft).slice('.writer-'.length);
    const priorityName = `${priorityPrefix}-${arrived}${suffix}`;
    const name = priority ? priorityName : `${arrived}-${suffix}`;
    ticket = { dir: draft, fd: undefined, name, priorityName, attempt: suffix };
    ticket.fd = openSync(join(draft, 'writer'), 'wx+', 0o600);
    await flock(repo, ticket.fd, ['-x', '-n']);
    writeFileSync(ticket.fd, writerRecord(priority));
    if (usesPreparationWindow && !priority) {
      ticket.preparationSlot = preparationMarker(name);
      writeFileSync(ticket.preparationSlot, '', { mode: 0o600 });
    }
    renameSync(draft, join(queue, name));
    ticket.dir = join(queue, name);
    setStage('preparation-window');
    onAttached?.();
  };
  const reservePriorityTurn = () => {
    if (ticket.name === ticket.priorityName) return;
    releasePreparationSlot();
    clearPreparationEvidence(ticket.name);
    ticket.ordinaryRecheck = !restoresHead;
    writeFileSync(join(ticket.dir, 'writer'), writerRecord(true, ticket.ordinaryRecheck));
    renameSync(ticket.dir, join(queue, ticket.priorityName));
    ticket.name = ticket.priorityName;
    ticket.dir = join(queue, ticket.name);
    heartbeat?.move(ticket);
  };
  const clearHeadTimer = () => {
    clearTimeout(headTimer);
    headTimer = undefined;
  };
  const leaveQueue = () => {
    if (!ticket) return;
    clearHeadTimer();
    heartbeat?.stop();
    const { dir, fd } = ticket;
    try {
      releasePreparationSlot();
      clearPreparationEvidence(ticket.name);
    } finally {
      ticket = undefined;
      try { rmSync(dir, { recursive: true, force: true }); }
      finally { if (fd !== undefined) closeSync(fd); }
    }
  };

  try {
    try { await enterQueue(restoresHead); }
    catch (error) {
      if (error.code !== 'ENOENT' || error.path !== 'flock') throw error;
      process.stderr.write('commit gate: no flock on this host; plain compare-and-swap\n');
      return await withoutLock();
    }

    const isTicketName = entry => /^\d{16}-\w+$/u.test(entry);
    const tickets = () => readdirSync(queue).filter(isTicketName);
    function* predecessors({ ordinaryOnly = false, preparingOnly = false } = {}) {
      for (const entry of tickets().sort()) {
        if (entry >= ticket.name) break;
        const priority = entry.startsWith(`${priorityPrefix}-`);
        if (ordinaryOnly && priority || preparingOnly && !existsSync(preparationMarker(entry))) continue;
        let record;
        // A live writer can be rewriting its ticket. Wait on a torn record too.
        try { record = readRecord(join(queue, entry, 'writer')); }
        catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          yield preparingOnly ? { entry } : entry;
          continue;
        }
        if (record?.ref === scopeRef && (!priority || record.restoresHead)) {
          yield preparingOnly ? { entry, weight: record.preparationWeight } : entry;
        }
      }
    }
    const pendingPredecessor = () => predecessors().next().value;
    const preparingFile = entry => existsSync(preparationEvidence(entry))
      ? preparationEvidence(entry) : legacyEvidence(entry);
    const preparingIdentity = file => {
      try {
        const { dev, ino, ctimeNs } = statSync(file, { bigint: true });
        return [dev, ino, ctimeNs].join(':');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return null;
      }
    };
    const planOnQueue = async options => {
      if (!checkDisjoint || ticket.name === ticket.priorityName && !ticket.ordinaryRecheck) return await plan(options);
      const file = preparationEvidence(ticket.name);
      const draft = file + '.tmp';
      clearPreparationEvidence(ticket.name);
      try {
        return await plan({ ...options, reportDisjointInputs(inputs) {
          writeFileSync(draft, JSON.stringify(inputs), { mode: 0o600 });
          renameSync(draft, file);
        } });
      } finally {
        rmSync(draft, { force: true });
      }
    };
    const disjointPredecessors = prepared => {
      if (!checkDisjoint || !prepared?.commit || !prepared.disjointInputs || ticket.name === ticket.priorityName) return;
      const snapshots = new Map();
      try {
        if (prepared.head !== currentHead()) return;
        for (const entry of predecessors()) {
          if (entry.startsWith(priorityPrefix + '-') && !readRecord(join(queue, entry, 'writer'))?.ordinaryRecheck) return;
          const file = preparingFile(entry);
          const identity = preparingIdentity(file);
          const inputs = identity && readRecord(file);
          if (!inputs || !checkDisjoint(prepared.disjointInputs, inputs)) return;
          snapshots.set(entry, identity);
        }
        if (snapshots.size) return snapshots;
      } catch (error) {
        console.error('commit gate: preparation overlap evidence unavailable (' + error.message + ')');
      }
    };
    const canPublishAhead = (prepared, disjoint) => {
      if (!disjoint || prepared.head !== currentHead()) return false;
      try {
        return [...predecessors()].every(entry => disjoint.get(entry) === preparingIdentity(preparingFile(entry)));
      } catch (error) {
        console.error('commit gate: could not confirm preparation overlap evidence (' + error.message + ')');
        return false;
      }
    };
    const reportHead = (event, attempt) => onQueueHead?.({
      event, attemptedBy: label, lane, pid: process.pid, ref: scopeRef,
      ticket: attempt.name, attempt: attempt.attempt, headAt: attempt.headAt,
      timestamp: new Date().toISOString(),
    });
    const observeHead = () => {
      if (!ticket) return;
      if (pendingPredecessor()) {
        clearHeadTimer();
        ticket.headAt = undefined;
        return;
      }
      if (ticket.headAt !== undefined) return;
      const attempt = ticket;
      attempt.headAt = new Date().toISOString();
      reportHead('head', attempt);
      if (attempt.alerted) return;
      const alertAt = Date.parse(attempt.headAt) + headAlertMs;
      const scheduleAlert = remaining => {
        headTimer = setTimeout(() => {
          headTimer = undefined;
          try {
            if (ticket !== attempt || pendingPredecessor()) return observeSafely();
            const remaining = alertAt - Date.now();
            if (remaining > 0) return scheduleAlert(remaining);
            attempt.alerted = true;
            reportHead('alert', attempt);
          } catch (error) {
            console.error(`commit gate: queue head alert unavailable (${error.message})`);
          }
        }, remaining);
        headTimer.unref();
      };
      scheduleAlert(headAlertMs);
    };
    const observeSafely = () => {
      try { observeHead(); }
      catch (error) { console.error(`commit gate: queue head observation unavailable (${error.message})`); }
    };
    const removeTicket = entry => {
      rmSync(preparationMarker(entry), { force: true });
      clearPreparationEvidence(entry);
      rmSync(join(queue, entry), { recursive: true, force: true });
    };
    const recoverAbandonedTicket = async entry => {
      // A clean departure unlinks the writer before releasing its descriptor.
      if (!existsSync(join(queue, entry, 'writer'))) return;
      await onAbandonedWriter?.();
      removeTicket(entry);
    };
    const pruneTicket = async (entry, wait) => {
      const waiting = join(queue, entry);
      const fd = openTicket(waiting);
      if (fd === undefined) return;
      try {
        if (await flock(repo, fd, wait ? ['-s'] : ['-x', '-n'])) await recoverAbandonedTicket(entry);
      } finally { closeSync(fd); }
    };
    // A preparation can release its slot or publish overlap evidence while its
    // writer continues to hold a FIFO ticket. The writer flock also wakes this
    // wait if the owner dies before it can update either file.
    const waitForQueueProgress = async (entry, relevant, reconsider) => {
      const fd = openTicket(join(queue, entry));
      if (fd === undefined) return;
      const changed = Promise.withResolvers();
      let observer;
      let waiting;
      try {
        try {
          observer = watch(queue, { persistent: false }, (_event, file) => {
            if (file == null || relevant.has(file)) changed.resolve();
          });
          observer.on('error', error => console.error(`commit gate: queue progress watch unavailable (${error.message})`));
        } catch (error) {
          console.error(`commit gate: queue progress watch unavailable (${error.message})`);
        }
        if (reconsider()) return;
        waiting = startFlock(repo, fd, ['-s']);
        if (await Promise.race([waiting.result, changed.promise]) === true) await recoverAbandonedTicket(entry);
      } finally {
        observer?.close();
        if (waiting?.child.exitCode === null && waiting.child.signalCode === null) {
          waiting.child.kill();
          await waiting.result.catch(() => {});
        }
        closeSync(fd);
      }
    };
    const waitForPredecessors = async prepared => {
      let predecessor = pendingPredecessor();
      if (!predecessor) return;
      setStage('fifo');
      const started = performance.now();
      const startedAt = new Date().toISOString();
      let disjoint;
      do {
        disjoint = disjointPredecessors(prepared);
        if (disjoint) break;
        if (checkDisjoint && prepared?.commit && prepared.disjointInputs && ticket.name !== ticket.priorityName) {
          const ahead = [...predecessors()];
          const relevant = new Set(ahead.flatMap(entry => [entry, basename(preparationEvidence(entry))]));
          await waitForQueueProgress(predecessor, relevant, () => {
            if (pendingPredecessor() !== predecessor) return true;
            disjoint = disjointPredecessors(prepared);
            return Boolean(disjoint);
          });
          if (disjoint) break;
        } else {
          await pruneTicket(predecessor, true);
        }
        predecessor = pendingPredecessor();
      } while (predecessor);
      queueTiming.fifoWaitMs += performance.now() - started;
      queueTiming.fifoWaits.push({ attempt: ticket.attempt, startedAt, endedAt: new Date().toISOString() });
      return disjoint;
    };

    // Recover abandoned predecessors before deciding who gets the preparation window.
    for (const entry of tickets()) {
      if (entry < ticket.name && !entry.startsWith(priorityPrefix)) await pruneTicket(entry, false);
    }
    if (onQueueHead) {
      try {
        watcher = watch(queue, { persistent: false }, (_event, file) => {
          if (file == null || isTicketName(file)) observeSafely();
        });
        watcher.on('error', error => console.error(`commit gate: queue watcher unavailable (${error.message})`));
      } catch (error) {
        console.error(`commit gate: queue watcher unavailable (${error.message})`);
      }
      observeSafely();
    }
    if (capacityOnly) return await waitOnCapacity(capacityOnly);
    if (usesPreparationWindow) {
      const window = () => {
        const ahead = [...predecessors({ ordinaryOnly: true, preparingOnly: true })];
        const memoryFull = preparationMemory && ahead.reduce((needed, { weight }) =>
          needed + (weight ?? preparationMemory.legacyWeight), preparationMemory.weight) > preparationMemory.capacity;
        return { entries: ahead.map(({ entry }) => entry), blocked: ahead.length > 0
          && (ahead.length >= maxSpeculativePreparations || memoryFull) };
      };
      let started;
      for (;;) {
        const { entries: ahead, blocked } = window();
        if (!blocked) break;
        const boundary = ahead[0];
        if (started === undefined) {
          console.error(`commit gate: waiting for preparation window (${maxSpeculativePreparations} slots, ${ahead.length} older writers)`);
          started = performance.now();
          queueTiming.preparationWindowStartedAt = new Date().toISOString();
        }
        const relevant = new Set(ahead.flatMap(entry => [entry, basename(preparationMarker(entry))]));
        await waitForQueueProgress(boundary, relevant, () => {
          const next = window();
          return !next.blocked || next.entries[0] !== boundary;
        });
      }
      if (started !== undefined) {
        queueTiming.preparationWindowWaitMs = performance.now() - started;
        queueTiming.preparationWindowEndedAt = new Date().toISOString();
      }
    }
    beforeAdmission?.();
    if (!prepareOffQueue && initialDiskShortage) await waitOnCapacity(initialDiskShortage);
    let prepared = prepareOffQueue ? await prepare(prepareOffQueue, initialPreparation) : undefined;
    let yielded = false;
    for (;;) {
      if (plan && !prepared) {
        try { prepared = await prepare(() => planOnQueue({ writerPriority: ticket.name === ticket.priorityName })); }
        finally { releasePreparationSlot(); }
      }
      const disjoint = disjointPredecessors(prepared) ?? await waitForPredecessors(prepared);
      beforeAdmission?.();

      // Keep the FIFO ticket while walking the ordinary packet's moved basis.
      // A verified repair can still advance the ref before we take flock.
      const observedHead = !disjoint && !initialPreparation && refresh && prepared && currentHead();
      let observed = prepared;
      if (observedHead && observedHead !== prepared.head) {
        setStage('preparation');
        observed = await refresh(prepared, observedHead, { beforeLock: true });
        if (needsPreparationRetry(observed)) {
          prepared = await prepare(() => planOnQueue({ writerPriority: true }), observed);
          continue;
        }
      }

      lock = openSync(path, 'a');
      setStage('publication-wait');
      const waitingAt = performance.now();
      await flock(repo, lock, ['-x']);
      lockedAt = performance.now();
      queueTiming.publicationLockWaitMs += lockedAt - waitingAt;
      setStage('publication');
      const ahead = pendingPredecessor();
      const publishAhead = ahead && canPublishAhead(prepared, disjoint);
      if (!ahead || publishAhead) {
        if (publishAhead) console.error('commit gate: publishing prepared packet ahead of disjoint preparations');
        if (plan) console.error(`commit gate: ref lock acquisition ${Math.round(lockedAt - waitingAt)} ms`);
        const head = plan && currentHead();
        if (plan && prepared.head !== head) {
          if (initialPreparation) {
            const reused = refresh && await refresh(prepared, head, { fastOnly: true });
            if (reused) {
              prepared = reused;
              break;
            }
            // An affected preparation can take as long as the initial check.
            // Give other writers one retry window, then reserve a turn to converge.
            if (yielded && stopAfterOffQueueRetry) {
              prepared = { head, unavailable: 'commit gate: generator inputs changed during the off-queue retry; resubmit the packet' };
              break;
            }
            if (yielded) reservePriorityTurn();
            closeSync(lock);
            lock = undefined;
            lockedAt = undefined;
            if (yielded || keepRestorationPriority) {
              await waitForPredecessors();
              console.error('commit gate: prepared ref moved; keeping the priority turn during recheck');
              // Keep collecting reuse inputs during the priority preparation.
              prepared = await prepare(() => planOnQueue({ writerPriority: true, previous: prepared, offQueue: true }));
              continue;
            }
            yielded = true;
            if (stopAfterOffQueueRetry) {
              console.error('commit gate: prepared ref moved; keeping the ordinary turn during generated-output recheck');
              prepared = await prepare(() => planOnQueue({ writerPriority: true, previous: prepared, offQueue: true }));
              continue;
            }
            leaveQueue();
            console.error('commit gate: prepared ref moved; checking the new basis off queue');
            const recheck = () => withOffQueuePreparationSlot(repo, async () =>
              (refresh && await refresh(prepared, head, { lockHeld: false })) ?? await plan({ offQueue: true }));
            const retried = await recheck();
            await enterQueue(false);
            if (onQueueHead) observeSafely();
            prepared = await prepare(recheck, retried);
            continue;
          }
          if (head === observedHead) {
            prepared = observed?.importClosure?.workingSources.length
              ? await refresh(observed, head, { confirmWorkingSources: true })
              : observed;
          } else {
            const previous = observed?.tree && observed.importClosure ? observed : prepared;
            prepared = refresh && await refresh(previous, head, { fastOnly: true });
          }
          // Reserve a publication turn after the one off-queue retry.
          if (!prepared && yielded && refresh) reservePriorityTurn();
        }
        if (!plan || prepared) break;
      }
      closeSync(lock);
      lock = undefined;
      lockedAt = undefined;
      if (plan && !prepared) {
        if (yielded) {
          console.error('commit gate: prepared ref moved again; priority recheck before publication');
        } else {
          yielded = true;
          if (!restoresHead || keepRestorationPriority) {
            // The ordinary head can recheck outside flock while keeping its FIFO turn.
            // A verified repair can still move ahead using its existing priority ticket.
            console.error(`commit gate: prepared ref moved; keeping the ${keepRestorationPriority ? 'restoration' : 'ordinary'} turn during recheck`);
            prepared = await prepare(() => planOnQueue({ writerPriority: true }));
            continue;
          }
          console.error('commit gate: prepared ref moved; releasing writer ticket during recheck');
          leaveQueue();
          const retried = await plan();
          // Waiters may still be opening the previous ticket. Each admission uses a new
          // path and inode while keeping the original arrival's ordering stamp.
          await enterQueue(false);
          if (onQueueHead) observeSafely();
          prepared = await prepare(plan, retried);
        }
      }
    }
    mark = `${path}.holder`;
    writeFileSync(mark, `pid=${process.pid} since=${new Date().toISOString().slice(11, 19)}Z msg=${label}\n`);
    return await run(publication => {
      beforePublish?.(publication);
      moveRef(publication);
    }, prepared);
  } catch (error) {
    if (!reexecute || error.code !== COMMIT_GATE_REEXEC) throw error;
    // The replacement attaches at the original arrival before we release our turn.
    return await reexecute(error, leaveQueue);
  } finally {
    try { if (mark) rmSync(mark, { force: true }); }
    finally {
      if (lock !== undefined) closeSync(lock);
      const holdMs = lockedAt === undefined ? undefined : performance.now() - lockedAt;
      watcher?.close();
      leaveQueue();
      if (holdMs !== undefined && mark) onPublishedHold?.(holdMs, queueTiming);
    }
  }
}
