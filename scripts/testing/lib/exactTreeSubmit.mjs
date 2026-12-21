import { fork } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exactPlacementVersion, runScheduledExactPhase } from '../../../apps/stack/scripts/utils/dev_targets/controller_coalescing.mjs';
import { admissionArrival, projectExactAdmission } from '../../../apps/stack/scripts/utils/proc/admission_client.mjs';
import { exactBaselineRequest } from './exactTreeInput.mjs';
import { judgeExactRedBaseline, readExactPhaseResult, reportPairVerdict } from './exactTreeVerdict.mjs';

const entry = fileURLToPath(import.meta.url);

function staleFrame(id) {
  if (!/^[a-f0-9-]+$/.test(id)) throw new Error('Invalid exact request id');
  return resolve(tmpdir(), `exact-tree-${id}.stale.json`);
}

// Install keys are recomputed by the current launcher from the same trees.
function staleInput({ revisionInstalls, ...input }) {
  return input;
}

// Keep only the refused input. Never restore old placement, tooling or grants.
export function retainStaleSubmission({ id, repo, request, submittedAt }) {
  writeFileSync(staleFrame(id), JSON.stringify({ repo, request: staleInput(request), submittedAt }), { flag: 'wx', mode: 0o600 });
}

export function takeStaleArrival(id, repo, request) {
  const file = staleFrame(id);
  const original = JSON.parse(readFileSync(file, 'utf8'));
  if (repo !== original.repo || !isDeepStrictEqual(original.request, JSON.parse(JSON.stringify(staleInput(request))))) {
    throw new Error('A stale launcher replacement requires an identical exact request');
  }
  // Only the caller that removes the frame can carry its arrival.
  unlinkSync(file);
  return admissionArrival({ HAPPIER_COMMIT_GATE_ARRIVED_AT: original.submittedAt });
}

// Scoped phases already stream stdout through their controller attempt. Observe
// only the runner's result record; payload logs keep their existing delivery.
function observePhaseResult(phase, onResult) {
  const prefix = `[exact-tree] phase-result ${phase}=`;
  let tail = '';
  return async ({ stream, data }) => {
    if (stream === 'stdout') {
      const lines = (tail + data.toString('latin1')).split('\n');
      const partial = lines.pop();
      // Retain a fractured result record while dropping unrelated long lines.
      tail = partial.startsWith(prefix) || prefix.startsWith(partial) ? partial : ' ';
      for (const line of lines) {
        const value = line.startsWith(prefix) ? line.slice(prefix.length) : '';
        const count = value.split(':', 1)[0];
        if (/^(?:opaque|\d+)(?::[A-Za-z0-9_-]+)?$/u.test(value)
          && (count === 'opaque' || Number.isSafeInteger(Number(count)))) onResult(readExactPhaseResult(value));
      }
    }
    await new Promise((resolve, reject) => process[stream].write(data, error => error ? reject(error) : resolve()));
  };
}

export async function runExactSubmission(submission, { signal, counts }) {
  const { request, id, submittedAt, arrivedAt, selection } = submission;
  let redFailures;
  let baselineFailures;
  async function runPhase(phase, phaseSubmission = submission, offeredPhase = phase) {
    const phaseRequestedAt = Date.now();
    console.log(`[exact-tree] request=${id} class=${request.resourceClass} phase=${phase} phaseRequestedAt=${phaseRequestedAt}`);
    const result = await runScheduledExactPhase({ repo: selection.repo, signal,
      refreshWorkers: selection.placement && (async () => {
        const { placement } = selection;
        const version = exactPlacementVersion(placement.path);
        if (version !== placement.version) {
          const { exactConnections } = await import('../../workspaces/commitPackageTypecheck.mjs');
          const { connections } = await exactConnections(selection.repo, process.env, request.resourceClass);
          // Keep the submitted pin and refresh endpoints and floors together.
          selection.workers = selection.workers.filter(({ name }) => connections.has(name))
            .map(({ name }) => ({ name, connection: connections.get(name) }));
          placement.version = version;
        }
        return selection.workers;
      }),
      request: { id, phase: offeredPhase, arrivedAt, queueFirst: request.queueFirst, workers: selection.workers,
        admission: phaseSubmission.phaseRequests[offeredPhase] },
      onPending: () => console.error(`[exact-tree] request=${id} class=${request.resourceClass} phase=${phase} pending`),
      onGrant: ({ worker, slotId, admittedAt, ioPreferredOver, ioDecision }) => {
        // Override the skipped-phase zero until the worker reports an actual count.
        if (counts) counts[phase] = undefined;
        // The configured pool is not a claim that every broker could grant.
        const pool = selection.workers.map(candidate => candidate.name).join(',');
        const samples = ioDecision?.samples.map(({ name, pressure, ageMs, position }) => {
          const reading = ageMs === undefined ? 'missing' : `${pressure ?? 'expired'}:${ageMs}`;
          return `${name}:${reading}:${position}`;
        });
        const preference = (ioPreferredOver ? ` ioPreferredOver=${ioPreferredOver}` : '')
          + (ioDecision ? ` ioDecision=${ioDecision.reason} ioSamples=${samples.join(',')}` : '');
        console.log(`[exact-tree] request=${id} class=${request.resourceClass} phase=${phase} worker=${worker} phaseRequestedAt=${phaseRequestedAt} grantedObservedAt=${Date.now()} submittedAt=${submittedAt} slotId=${slotId} admittedAt=${admittedAt} workerPool=${pool}${preference}`);
      },
      onOutput: counts && observePhaseResult(phase, ({ count, failures }) => {
        counts[phase] = count;
        if (phase === 'RED') redFailures = failures;
        if (phase === 'BASELINE') baselineFailures = failures;
      }),
      onCleanupError: error => console.error(`[exact-tree] request=${id} phase=${phase} failed to release staging: ${error.message}`),
      preparePayload: ({ worker, signal: lifetime }) => runActiveStage(phaseSubmission, {
        phase: offeredPhase, worker, connection: selection.workers.find(candidate => candidate.name === worker)?.connection, signal: lifetime,
      }),
    });
    if (result.status === 0 && counts && counts[phase] === undefined) {
      return { ...result, status: 1, code: 'exact-tree-phase-result-missing' };
    }
    return result;
  }
  if (request.red) {
    const red = await runPhase('RED');
    if (red.status !== 0) return red;
  }
  const green = await runPhase('GREEN');
  if (green.status !== 0 || !redFailures) return green;
  if (request.baseline) {
    // The base is a single-tree observation carried by the existing GREEN offer.
    const baseline = exactBaselineRequest(request);
    const admission = await projectExactAdmission({ repoDir: submission.repo, request: baseline, phase: 'GREEN' });
    if (admission) {
      const observed = await runPhase('BASELINE', { ...submission, request: baseline, phaseRequests: { GREEN: admission } }, 'GREEN');
      if (observed.status !== 0) return observed;
    }
  }
  const code = judgeExactRedBaseline(redFailures, request.green === request.base ? [] : baselineFailures);
  return code ? { ...green, status: 1, code } : green;
}

export async function reportExactResult({ id, submittedAt, request }, run, signal) {
  let outcome = 'failed';
  try {
    const result = await run();
    outcome = result.code ?? result.refusal?.code ?? result.status ?? 'worker-lost';
    if (result.status === 255 && !result.code && !result.refusal?.code) {
      throw new Error(`Lost the SSH connection to ${result.worker}`);
    }
    if (result.status !== 0) {
      throw new Error(`Exact tree validation failed on ${result.worker ?? 'the Linux worker pool'} (${outcome})`);
    }
  } finally {
    const settledAt = Date.now();
    console.log(`[exact-tree] request=${id} class=${request.resourceClass} result=${signal.aborted ? 'cancelled' : outcome} settledAt=${settledAt} durationMs=${settledAt - submittedAt}`);
  }
}

const stageError = ({ code, message }) => Object.assign(new Error(message), { code });

async function runActiveStage(submission, { phase, worker, connection, signal }) {
  signal.throwIfAborted();
  const child = fork(entry, ['--stage'], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const cancel = () => child.kill('SIGTERM');
  signal.addEventListener('abort', cancel, { once: true });
  const closed = once(child, 'close');
  const exited = closed.then(([status]) => [{ error: { code: 'worker-attempt-lost', message: `Exact staging exited (${status})` } }]);
  try {
    const staged = Promise.race([once(child, 'message'), exited]);
    child.send({ submission, phase, worker, connection });
    if (signal.aborted) cancel();
    const [{ launch, error }] = await staged;
    if (error) throw stageError(error);
    return {
      launch,
      async cleanup(outcome) {
        const released = Promise.race([once(child, 'message'), exited]);
        if (child.connected) child.send({ outcome }, () => {});
        const [event] = await released;
        await closed;
        if (event.error) throw stageError(event.error);
      },
    };
  } catch (error) {
    cancel();
    await closed.catch(() => {});
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

async function stage(signal) {
  const report = event => {
    if (process.connected) process.send(event);
  };
  try {
    const [message] = await once(process, 'message', { signal });
    const { stageExactTreePhase } = await import('../../workspaces/commitPackageTypecheck.mjs');
    const { launch, cleanup } = await stageExactTreePhase(message.submission, {
      phase: message.phase, worker: message.worker, connection: message.connection, signal, env: process.env,
    });
    let outcome;
    try {
      const released = once(process, 'message', { signal });
      report({ launch });
      const [event] = await released;
      outcome = event.outcome;
    } finally { await cleanup(outcome); }
    report({ released: true });
  } catch (error) {
    if (!process.connected && !signal.aborted) throw error;
    report({ error: { code: error.code, message: error.message } });
  }
}

async function main(mode, frame, signal) {
  if (mode === '--stage') return await stage(signal);
  let submission;
  try { submission = JSON.parse(readFileSync(frame, 'utf8')); }
  finally { unlinkSync(frame); }
  const counts = submission.request.red ? {} : undefined;
  let valid = false;
  try {
    await reportExactResult(submission, () => runExactSubmission(submission, { signal, counts }), signal);
    valid = true;
  } catch (error) {
    if (!counts) throw error;
    console.error(`[exact-tree] ${error.message}`);
    process.exitCode = signal.aborted ? 130 : 1;
  } finally {
    if (counts) reportPairVerdict(valid, { RED: 0, GREEN: 0, ...counts });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === entry) {
  const stop = new AbortController();
  const cancel = () => stop.abort();
  process.once('SIGHUP', cancel);
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  process.once('disconnect', cancel);
  try {
    await main(process.argv[2], process.argv[3], stop.signal);
  } catch (error) {
    console.error(`[exact-tree] ${error.message}`);
    process.exitCode = stop.signal.aborted ? 130 : 1;
  } finally {
    process.removeListener('SIGHUP', cancel);
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
    process.removeListener('disconnect', cancel);
    if (process.connected) process.disconnect();
  }
}
