import { once } from 'node:events';
import { appendFileSync, closeSync, readFileSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXACT_REQUEST_SUPERSEDED, exactPlacementVersion, exactWaitTransport, runScheduledExactPhase } from '../../../apps/stack/scripts/utils/dev_targets/controller_coalescing.mjs';
import { outputDiagnostic, recordExactOutput } from './exactTreeOutput.mjs';
import { exactMonotonicMs, exactRouteFields, readFocusedWorkerResult, recordFocusedExactEvent, writeExactSettlement } from './exactTreeTelemetry.mjs';
import { judgeExactRedBaseline, readExactPhaseResult, reportPairVerdict } from './exactTreeVerdict.mjs';

const entry = fileURLToPath(import.meta.url);
const placementTooling = new URL('../../workspaces/commitPackageTypecheck.mjs', import.meta.url);

async function loadPlacementTooling(submission, signal, canRetry) {
  try { return await import(placementTooling.href); }
  catch (error) {
    if (!canRetry || !(error instanceof SyntaxError)
        || !/^The requested module '\.\.?\/[^']+' does not provide an export named '[^']+'$/u.test(error.message)) throw error;

    // A queued client can have linked an old dependency before a symbol move.
    // A fresh import must work before advising a retry with the same input.
    const { spawn } = await import('node:child_process');
    signal?.throwIfAborted();
    const probe = spawn(process.execPath, ['--input-type=module', '-e', 'await import(process.argv[1])', placementTooling.href],
      { signal, stdio: 'ignore' });
    const [status] = await once(probe, 'close').catch(() => []);
    signal?.throwIfAborted();
    if (status !== 0) throw error;

    const { staleLauncherError } = await import('./exactTreeInput.mjs');
    throw staleLauncherError(submission, { cause: error });
  }
}

// Count records travel in the same frames as worker output.
export function observePhaseResult(phase, onResult, onError) {
  const prefix = '[exact-tree] phase-';
  let tail = '';
  return async ({ stream, data }) => {
    if (onResult && stream === 'stdout') {
      const lines = (tail + data.toString('latin1')).split('\n');
      const partial = lines.pop();
      // Retain a fractured result record while dropping unrelated long lines.
      tail = partial.startsWith(prefix) || prefix.startsWith(partial) ? partial : ' ';
      for (const line of lines) {
        if (!line.startsWith(prefix)) continue;
        const record = /^(result|error) (RED|GREEN|BASELINE)=(.+)$/u.exec(line.slice(prefix.length));
        if (!record) continue;
        const [, kind, name, value] = record;
        if (phase === 'PAIR' ? name === 'BASELINE' : name !== phase) continue;
        if (kind === 'error') {
          if (/^exact-tree-test-[a-z-]+$/u.test(value)) onError?.(value, name);
          continue;
        }
        const count = value.split(':', 1)[0];
        if (/^(?:opaque|\d+)(?::[A-Za-z0-9_-]+)?$/u.test(value)
          && (count === 'opaque' || Number.isSafeInteger(Number(count)))) onResult(readExactPhaseResult(value), name);
      }
    }
    if (process.env.HAPPIER_EXACT_TREE_SERVICE === '1') return recordExactOutput({ stream, data });
    await new Promise((resolve, reject) => process[stream].write(data, error => error ? reject(error) : resolve()));
  };
}

function phaseRequest({ request, id, arrivedAt, selection, phaseRequests, supersessionKey,
  route, auditStackDir, submittedAt, submittedTick }, phase) {
  const supersession = supersessionKey && phase === (request.red ? 'RED' : 'GREEN')
    ? { key: supersessionKey, tree: request.green } : undefined;
  return { id, phase, arrivedAt, queueFirst: request.queueFirst, placement: selection.placement,
    ...(auditStackDir && { focusedAudit: { route, auditStackDir, submittedAt, submittedTick, resourceClass: request.resourceClass } }),
    workers: selection.workers, admission: phaseRequests[phase], supersession };
}

const phasePrefix = ({ id, request }, phase) => `[exact-tree] request=${id} class=${request.resourceClass} phase=${phase}`;

function requestTiming(submission, phase) {
  const requested = Date.now();
  console.log(`${phasePrefix(submission, phase)} phaseRequestedAt=${requested}`);
  return { requested, tick: exactMonotonicMs() };
}

const tracksTestStart = ({ request }, phase) => request.focusedWorktree && phase === 'GREEN';

function parkFirstPhase(submission, frame) {
  const phase = submission.request.red ? 'RED' : 'GREEN';
  const script = fileURLToPath(new URL('./exactTreePark.py', import.meta.url));
  const transport = exactWaitTransport(submission.selection.repo, phaseRequest(submission, phase), tracksTestStart(submission, phase), script);
  if (!transport) return;
  const timing = requestTiming(submission, phase);
  // Pass only the projection's byte length on argv. The waiter never reads
  // the command, and only the appended admission reaches the resident.
  const wire = Buffer.from(transport.wire);
  appendFileSync(frame, wire, { mode: 0o600 });
  try {
    process.execve(transport.python, [transport.python, '-IS', script, process.execPath, entry, frame, String(wire.length), transport.address,
      String(timing.requested), String(timing.tick), phasePrefix(submission, phase) + ' pending'], process.env);
  } catch (error) {
    if (!['ENOENT', 'EACCES', 'ENOEXEC'].includes(error.code)) throw error;
    return timing;
  }
}

export async function runExactSubmission(submission, { signal, counts, resumed }) {
  const { request, id, submittedAt, selection } = submission;
  // Retain original pins across withdrawals, including between RED and GREEN.
  const pinned = selection.placement && !selection.placement.automatic
    ? selection.workers.map(worker => worker.name) : undefined;
  let redFailures;
  let baselineFailures;
  let hasGrant = false;
  async function runPhase(phase, phaseSubmission = submission, offeredPhase = phase) {
    const canPair = phase === 'RED' && phaseSubmission.phaseRequests.RED?.pairedTreeId !== undefined;
    let paired = false;
    let phaseError;
    const { requested: phaseRequestedAt, tick: phaseRequestedTick, attachedFd } = resumed ?? requestTiming(submission, phase);
    resumed = undefined;
    const focusedPhase = tracksTestStart(submission, phase);
    let grantAudit;
    let startAudit;
    const result = await runScheduledExactPhase({ repo: selection.repo, signal, attachedFd,
      refreshWorkers: selection.placement && (async () => {
        const { placement } = selection;
        const version = exactPlacementVersion(placement.path);
        if (version !== placement.version) {
          const { exactConnections } = await loadPlacementTooling(submission, signal, !hasGrant);
          const { workers } = await exactConnections(selection.repo, process.env, request.resourceClass, pinned, request);
          selection.workers = workers;
          placement.version = version;
        }
        return selection.workers;
      }),
      request: phaseRequest(phaseSubmission, offeredPhase),
      onPending: () => console.error(phasePrefix(submission, phase) + ' pending'),
      onGrant: ({ worker, slotId, admittedAt, ioPreferredOver, ioDecision, paired: admittedPair }) => {
        hasGrant = true;
        paired = canPair && admittedPair === true;
        // Override the skipped-phase zero until the worker reports an actual count.
        if (counts) {
          counts[phase] = undefined;
          if (paired) delete counts.GREEN; // A skipped GREEN defaults to zero only when reporting.
        }
        // The configured pool is not a claim that every broker could grant.
        const pool = selection.workers.map(candidate => candidate.name).join(',');
        const samples = ioDecision?.samples.map(({ name, pressure, ageMs, position }) => {
          const reading = ageMs === undefined ? 'missing' : `${pressure ?? 'expired'}:${ageMs}`;
          return `${name}:${reading}:${position}`;
        });
        const preference = (ioPreferredOver ? ` ioPreferredOver=${ioPreferredOver}` : '')
          + (ioDecision ? ` ioDecision=${ioDecision.reason} ioSamples=${samples.join(',')}` : '');
        const phaseWaitMs = exactMonotonicMs() - phaseRequestedTick;
        console.log(`[exact-tree] request=${id} class=${request.resourceClass} phase=${phase} worker=${worker} phaseRequestedAt=${phaseRequestedAt} grantedObservedAt=${Date.now()} submittedAt=${submittedAt} slotId=${slotId} admittedAt=${admittedAt} workerPool=${pool}${preference}${paired ? ' paired=true' : ''} phaseWaitMs=${phaseWaitMs}${exactRouteFields(submission)}`);
        if (focusedPhase) grantAudit = recordFocusedExactEvent(submission, 'grant',
          { target: worker, waitMs: phaseWaitMs }, grantAudit);
      },
      onNeedsBuild: ({ worker }) => {
        phaseError = undefined;
        grantAudit = recordFocusedExactEvent(submission, 'needs-build', { target: worker }, grantAudit);
      },
      onTestStart: focusedPhase ? ({ workerElapsedMs }) => {
        if (!startAudit) startAudit = recordFocusedExactEvent(submission, 'test-start', { workerElapsedMs }, grantAudit);
      } : undefined,
      onOutput: observePhaseResult(canPair ? 'PAIR' : phase, counts && (({ count, failures }, name) => {
        if (name !== phase && !paired) return;
        counts[name] = count;
        if (name === 'RED') redFailures = failures;
        if (name === 'BASELINE') baselineFailures = failures;
      }), (code, name) => {
        if (name === phase || paired) phaseError = code;
      }),
      onCleanupError: error => console.error(`[exact-tree] request=${id} phase=${phase} failed to release staging: ${error.message}`),
      preparePayload: ({ worker, signal: lifetime }) => runActiveStage(phaseSubmission, {
        phase: paired ? 'PAIR' : offeredPhase, worker, connection: selection.workers.find(candidate => candidate.name === worker)?.connection, signal: lifetime,
      }),
    }).finally(() => startAudit ?? grantAudit);
    if (grantAudit && !result.code && !result.refusal?.code) {
      const observed = readFocusedWorkerResult(result.status);
      if (observed) {
        await recordFocusedExactEvent(submission, 'verdict', { verdict: observed.verdict });
        if (observed.code) return { ...result, code: observed.code };
      }
    }
    if (result.status !== 0 && phaseError && !result.code && !result.refusal?.code) {
      return { ...result, code: phaseError };
    }
    if (result.status === 0 && counts && (counts[phase] === undefined || (paired && counts.GREEN === undefined))) {
      return { ...result, status: 1, code: 'exact-tree-phase-result-missing' };
    }
    return paired ? { ...result, paired } : result;
  }
  const red = request.red ? await runPhase('RED') : undefined;
  if (red && red.status !== 0) return red;
  const green = red?.paired ? red : await runPhase('GREEN');
  if (green.status !== 0 || !redFailures) return green;
  if (request.baseline) {
    // The base is a single-tree observation carried by the existing GREEN offer.
    const [{ exactBaselineRequest }, { projectExactAdmission }] = await Promise.all([
      import('./exactTreeInput.mjs'),
      import('../../../apps/stack/scripts/utils/proc/admission_client.mjs'),
    ]);
    const baseline = exactBaselineRequest(request);
    const admission = await projectExactAdmission({ repoDir: submission.repo, request: baseline, phase: 'GREEN' });
    if (admission) {
      const observed = await runPhase('BASELINE', { ...submission, request: baseline, phaseRequests: { GREEN: admission }, supersessionKey: undefined }, 'GREEN');
      if (observed.status !== 0) return observed;
    }
  }
  const code = judgeExactRedBaseline(redFailures, request.green === request.base ? [] : baselineFailures);
  return code ? { ...green, status: 1, code } : green;
}

export async function reportExactResult(submission, run, signal) {
  let outcome = 'failed';
  try {
    const result = await run();
    outcome = result.code ?? result.refusal?.code ?? result.status ?? 'worker-lost';
    if (outcome === EXACT_REQUEST_SUPERSEDED) {
      throw Object.assign(new Error(`Exact tree validation superseded by ${result.commit}`), { code: outcome, exitCode: 130 });
    }
    if (result.status === 255 && !result.code && !result.refusal?.code) {
      throw new Error(`Lost the SSH connection to ${result.worker}`);
    }
    if (result.status !== 0) {
      throw new Error(`Exact tree validation failed on ${result.worker ?? 'the Linux worker pool'} (${outcome})`);
    }
  } catch (error) {
    if (error?.code === 'stale-launcher') outcome = error.code;
    throw error;
  } finally {
    await writeExactSettlement(submission, signal.aborted ? 'cancelled' : outcome, { diagnostic: outputDiagnostic() });
  }
}

const stageError = ({ code, message }) => Object.assign(new Error(message), { code });

async function runActiveStage(submission, { phase, worker, connection, signal }) {
  const { fork } = await import('node:child_process');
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
  let submission, resumed;
  if (mode === '--resume') {
    const [, , , , connection, requested, tick] = process.argv;
    try { submission = JSON.parse(readFileSync(Number(frame), 'utf8')); }
    finally { closeSync(Number(frame)); }
    resumed = { requested: Number(requested), tick: Number(tick),
      attachedFd: connection === 'retry' || connection === 'cancel' ? undefined : Number(connection) };
  } else {
    try {
      submission = JSON.parse(readFileSync(frame, 'utf8'));
      if (process.env.HAPPIER_EXACT_TREE_SERVICE === '1' && !signal.aborted) resumed = parkFirstPhase(submission, frame);
    } finally { unlinkSync(frame); }
  }
  const counts = submission.request.red ? {} : undefined;
  let valid = false;
  try {
    await reportExactResult(submission, () => runExactSubmission(submission, { signal, counts, resumed }), signal);
    valid = true;
  } catch (error) {
    if (!counts) throw error;
    console.error(`[exact-tree] ${error.message}`);
    process.exitCode = signal.aborted ? 130 : error.exitCode ?? 1;
  } finally {
    if (counts) reportPairVerdict(valid, { RED: 0, GREEN: 0, ...counts });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === entry) {
  const stop = new AbortController();
  const cancel = () => stop.abort();
  if (process.argv[2] === '--resume' && process.argv[4] === 'cancel') cancel();
  process.once('SIGHUP', cancel);
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  process.once('disconnect', cancel);
  try {
    await main(process.argv[2], process.argv[3], stop.signal);
  } catch (error) {
    console.error(`[exact-tree] ${error.message}`);
    process.exitCode = stop.signal.aborted ? 130 : error.exitCode ?? 1;
  } finally {
    process.removeListener('SIGHUP', cancel);
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
    process.removeListener('disconnect', cancel);
    if (process.connected) process.disconnect();
  }
}
