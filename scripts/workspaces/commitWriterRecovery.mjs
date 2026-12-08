import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DEFAULT_FILE_CHANGE_CATCH_UP_MS } from '../../packages/cli-common/fileChangeObserver.mjs';
import { readProcessInstanceFingerprintSync } from '../../packages/cli-common/processInstance.mjs';
import { gitIn } from './commitProducerClosure.mjs';
import { syncPublishedIndex } from './commitSharedIndex.mjs';
import { withCommitLock } from './commitWriterLock.mjs';

const monotonicMs = () => Number(process.hrtime.bigint() / 1_000_000n);
const pulseFile = dir => join(dir, 'heartbeat');

function readJson(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function measuredStageMaxima(ledgerDirectory) {
  let records;
  try { records = readFileSync(join(ledgerDirectory, 'holds.jsonl'), 'utf8').trim().split('\n'); }
  catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  const maxima = {};
  for (const line of records) {
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    const { preparation = {}, queue = {}, hold = {} } = record;
    const stages = {
      'preparation-window': queue.preparationWindowWaitMs,
      preparation: preparation.admissionWaitMs + preparation.applyMs + preparation.recheckMs,
      fifo: queue.fifoWaitMs,
      'publication-wait': queue.publicationLockWaitMs,
      publication: hold.elapsedMs,
      'disk-capacity': queue.diskCapacityWaitMs,
    };
    for (const [stage, duration] of Object.entries(stages)) {
      if (Number.isFinite(duration) && duration > (maxima[stage] ?? 0)) maxima[stage] = Math.ceil(duration);
    }
  }
  return maxima;
}

function stageHeartbeat(maxima, stage) {
  const measuredMaximumMs = maxima[stage] ?? null;
  const intervalMs = Math.max(DEFAULT_FILE_CHANGE_CATCH_UP_MS, Math.floor((measuredMaximumMs ?? 300_000) / 3));
  // Allow three missed writes and the shared file-observation catch-up interval.
  const expiryMs = measuredMaximumMs === null ? null
    : Math.max(measuredMaximumMs, 3 * intervalMs) + DEFAULT_FILE_CHANGE_CATCH_UP_MS;
  return { measuredMaximumMs, intervalMs, expiryMs };
}

export function createWriterHeartbeat({ candidate, arrival, maxima, cadenceExpiry, notify }) {
  const namespace = readlinkSync('/proc/self/ns/pid');
  const processInstance = readProcessInstanceFingerprintSync(process.pid);
  if (!processInstance) throw new Error('commit gate could not identify the writer process instance');
  let ticket;
  let stage;
  let budget;
  let timer;
  const stop = () => {
    clearInterval(timer);
    ticket = undefined;
  };
  const write = () => {
    const file = pulseFile(ticket.dir);
    const draft = file + '.tmp';
    writeFileSync(draft, JSON.stringify({ candidate, arrival, pid: process.pid, namespace, processInstance, stage,
      ...budget, timestamp: new Date().toISOString(), monotonicMs: monotonicMs() }), { mode: 0o600 });
    renameSync(draft, file);
  };
  const notifyStage = () => {
    // Older supervisors can reload the attempt without restarting themselves.
    // They expire on the raw stage maximum, so do not arm an unsafe old timer.
    const unsafeLegacyLimit = !cadenceExpiry && budget.measuredMaximumMs !== null
      && budget.measuredMaximumMs < 3 * budget.intervalMs;
    notify({ pulse: ticket.dir, stage: unsafeLegacyLimit ? undefined : stage });
  };
  const update = (current, next) => {
    if (ticket === current && stage === next) return;
    stop();
    ticket = current;
    stage = next;
    budget = stageHeartbeat(maxima, stage);
    write();
    notifyStage();
    // Before the first completed sample, still expose liveness using the
    // existing five-minute queue-head alert cadence, without expiring tickets.
    timer = setInterval(write, budget.intervalMs).unref();
  };
  return {
    update,
    move(current) {
      // The rename moves the open ticket's heartbeat along with the lock.
      ticket = current;
      notifyStage();
    },
    stop,
  };
}

export async function superviseFrozenWriter(request, { entry, ledgerDirectory, attached, report }) {
  const { repo, candidate, ref, arrival, label, lane } = request;
  const git = gitIn(repo);
  const scratch = mkdtempSync(join(tmpdir(), 'happier-commit-writer-'));
  const intent = join(scratch, 'publication.json');
  const pin = 'refs/happier/commit-gate/' + basename(scratch);
  git(['update-ref', pin, candidate, '']);
  const namespace = readlinkSync('/proc/self/ns/pid');
  const reportSafely = record => {
    try { report(record); }
    catch (error) { console.error(`commit gate: could not report writer recovery: ${error.message}`); }
  };
  let finished = false;
  let reservation;
  let previous;
  let cancelled;
  let child;
  const cancel = signal => {
    cancelled = signal;
    if (child?.exitCode === null && child.signalCode === null) child.kill(signal);
  };
  const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'];
  for (const signal of signals) process.on(signal, cancel);
  const release = async () => {
    if (!reservation) return;
    const current = reservation;
    reservation = undefined;
    current.release();
    await current.done;
  };
  const reserve = async priority => {
    if (reservation) return;
    const ready = Promise.withResolvers();
    const held = Promise.withResolvers();
    const done = withCommitLock({ repo, ref, arrival, label, lane, restoresHead: priority, capacityOnly: true,
      onAttached: ready.resolve, waitForDisk: () => held.promise }, () => {});
    reservation = { release: held.resolve, done };
    await Promise.race([ready.promise, done]);
  };
  const published = async () => {
    const result = readJson(intent);
    if (!result) return;
    try { git(['merge-base', '--is-ancestor', result.commit, ref]); }
    catch (error) { if (error.status === 1) return; throw error; }
    if (git(['rev-parse', '--symbolic-full-name', 'HEAD']).trim() === git(['rev-parse', '--symbolic-full-name', ref]).trim()) {
      await syncPublishedIndex({ repo, base: result.head, commit: result.commit });
    }
    return result;
  };

  try {
    for (;;) {
      if (cancelled) throw new Error(`commit gate cancelled (${cancelled})`);
      const maxima = measuredStageMaxima(ledgerDirectory);
      rmSync(intent, { force: true });
      child = spawn(process.execPath, [...process.execArgv, entry, '--writer-attempt'], {
        cwd: repo, detached: true, stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      });
      const attempt = child;
      const closed = once(attempt, 'close');
      let timer;
      let recovery;
      let response;
      let last;
      const recover = (reason, failure, stale = () => true) => {
        if (recovery || cancelled) return;
        recovery = (async () => {
          if (!stale()) return false;
          await reserve(last?.ticket?.startsWith('0000000000000000-'));
          if (!stale() || cancelled || attempt.exitCode !== null || attempt.signalCode !== null) {
            await release();
            return false;
          }
          // This process created the exact worker group. Its admission children
          // own their own groups and close them when this worker's IPC dies.
          try { process.kill(-attempt.pid, 'SIGKILL'); }
          catch (error) { if (error.code !== 'ESRCH') throw error; }
          reportSafely({ ...failure, event: reason, candidate, ref, arrival, lane, pid: attempt.pid, attemptedBy: label });
          return true;
        })();
        void recovery.catch(error => {
          console.error(`commit gate: writer recovery failed for ${candidate}: ${error.message}`);
        });
      };
      const observe = (dir, stage) => {
        clearTimeout(timer);
        const budget = stageHeartbeat(maxima, stage);
        const limit = budget.expiryMs;
        if (limit === null) return;
        const activePulse = () => {
          const pulse = readJson(pulseFile(dir));
          if (pulse?.pid === attempt.pid && pulse.namespace === namespace && pulse.stage === stage
            && pulse.processInstance === readProcessInstanceFingerprintSync(attempt.pid)
            && pulse.arrival === arrival && pulse.candidate === candidate) return pulse;
        };
        const check = () => {
          try {
            const pulse = activePulse();
            if (!pulse) return;
            const elapsed = monotonicMs() - pulse.monotonicMs;
            if (elapsed < limit) {
              timer = setTimeout(check, limit - elapsed);
              return;
            }
            recover('heartbeat-expired', { ticket: basename(dir), stage, limit, ...budget, pulseAt: pulse.timestamp,
              processInstance: pulse.processInstance, namespace },
              () => activePulse()?.monotonicMs === pulse.monotonicMs);
            const pending = recovery;
            void pending?.then(recovered => {
              if (recovered || recovery !== pending || attempt.exitCode !== null || attempt.signalCode !== null) return;
              recovery = undefined;
              if (last?.dir === dir && last.stage === stage) check();
            }, () => {});
          } catch (error) {
            console.error(`commit gate: could not read ticket heartbeat: ${error.message}`);
          }
        };
        check();
      };
      attempt.on('message', event => {
        if (event.pulse) {
          last = { dir: event.pulse, ticket: basename(event.pulse), stage: event.stage };
          observe(event.pulse, event.stage);
        }
        if (event.attached) {
          // A replacement may enter and leave before the next timer fires.
          void release().catch(error => console.error(`commit gate: could not release recovery reservation: ${error.message}`));
          if (previous?.event === 'gate-reexec') {
            reportSafely({ ...previous, replacementPid: attempt.pid });
            previous = undefined;
          }
          attached?.();
        }
        if (event.reload) {
          previous = { event: 'gate-reexec', candidate, ref, arrival, pid: attempt.pid, changed: event.reload };
          recover('gate-reexec-start', { changed: event.reload });
        }
        if (event.result || event.error) response = event;
      });
      attempt.send({ request, maxima, intent, cadenceExpiry: true });
      try {
        const [status, signal] = await closed;
        if (response?.result) {
          finished = true;
          return response.result;
        }
        const landed = await published();
        if (landed) {
          finished = true;
          return landed;
        }
        if (recovery && await recovery) continue;
        if (response?.error) throw Object.assign(new Error(response.error.message), { exitCode: response.error.exitCode });
        if (signal && last && !cancelled) {
          await reserve(last.ticket.startsWith('0000000000000000-'));
          reportSafely({ event: 'writer-exited', signal, ticket: last.ticket, stage: last.stage,
            candidate, ref, arrival, lane, pid: attempt.pid, attemptedBy: label });
          continue;
        }
        throw new Error(`commit gate writer exited (${signal ?? status})`);
      } finally {
        clearTimeout(timer);
      }
    }
  } finally {
    for (const signal of signals) process.off(signal, cancel);
    try {
      await release();
      if (finished) git(['update-ref', '-d', pin, candidate]);
      else console.error(`commit gate: frozen candidate preserved at ${pin} (arrival ${arrival})`);
    } catch (error) {
      console.error(`commit gate: could not remove recovery custody at ${pin}: ${error.message}`);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
}
