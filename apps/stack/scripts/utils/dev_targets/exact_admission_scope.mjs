import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { readLinuxFullPressureAvg10 } from '../proc/admission_memory.mjs';
import { readAdmissionNextServiceClass, receiveExactLaunch, resolveNativeHostAdmissionContext, watchAdmissionSamples } from '../proc/admission_client.mjs';
import { FOCUSED_PREPARATION_NEEDS_BUILD, exactTestStartPipe, exactTestStartStdio, inheritExactTestStart } from './exact_test_start.mjs';

const entry = fileURLToPath(import.meta.url);
const custody = './apps/stack/scripts/utils/dev_targets/remote_execution_custody.sh';
const launcher = './apps/stack/bin/hstack-exec';

function send(frame) {
  if (!process.stdout.destroyed) process.stdout.write(`${JSON.stringify(frame)}\n`);
}

// Piggyback on selection opportunities only. Never sample on payload output.
function sendCapacity(frame) {
  send({ ...frame, ioFullPressureAvg10: readLinuxFullPressureAvg10('io') });
}

async function observeCapacity(signal, watch) {
  let advertisedHeadSupport = false;
  try {
    const { root } = await resolveNativeHostAdmissionContext(process.env, signal);
    for await (const sample of watchAdmissionSamples(root, { signal, capacity: true, placement: true,
      onCapacityHeadDrop: drop => { watch.dropCapacityHead = drop; },
      onCapacityMemoryOffer: offer => {
        watch.offerMemory = offer;
        if (!offer) watch.disconnect();
      },
    })) {
      const { capacityWatchId, capacityWatchSequence, capacityReason, retiredOfferSlotId, capacityOfferIds } = sample;
      if (sample.kind === 'watch-disconnected') {
        watch.id = undefined;
        send({ kind: 'unknown', code: 'worker-admission-broker-disconnected' });
      } else if (sample.capacityChanged === false && typeof capacityWatchId === 'string' && capacityWatchId
        && capacityWatchSequence === 0) {
        const supportsHead = sample.capacityHeadSupported === true;
        if (advertisedHeadSupport && !supportsHead) {
          // A downgraded broker cannot retain pending heads. The scope still
          // owns the verdicts of offers that reached an admitted continuation.
          send({ kind: 'unknown', code: 'worker-admission-capacity-watch-unsupported', terminal: true });
          return;
        }
        advertisedHeadSupport = supportsHead;
        watch.id = capacityWatchId;
        const nextServiceClass = readAdmissionNextServiceClass(sample.nextServiceClass);
        watch.memorySupported = sample.capacityMemorySupported === true;
        watch.placement = sample.placement;
        sendCapacity({ kind: 'baseline', capacityWatchId, capacityWatchSequence, placement: sample.placement,
          ...(nextServiceClass && { nextServiceClass }),
          ...(supportsHead ? { offerVersion: 2 } : {}) });
        watch.started.resolve(true);
      } else if (sample.placement && watch.id && capacityWatchId === watch.id) {
        watch.placement = sample.placement;
        send({ kind: 'placement', capacityWatchId, capacityWatchSequence, placement: sample.placement });
      } else if (sample.memoryOfferId && capacityWatchId === watch.id) {
        watch.memoryResult(sample);
      } else if (!watch.id) {
        send({ kind: 'unknown', code: 'worker-admission-capacity-watch-unsupported', terminal: true });
        return;
      } else if (sample.capacityChanged === true && capacityWatchId === watch.id
        && Number.isSafeInteger(capacityWatchSequence) && capacityWatchSequence > 0) {
        if (typeof retiredOfferSlotId === 'string' && retiredOfferSlotId) {
          sendCapacity({ kind: 'offer-retired', capacityWatchId, capacityWatchSequence, retiredOfferSlotId });
        } else if (typeof capacityReason === 'string' && capacityReason) {
          sendCapacity({ kind: 'edge', capacityWatchId, capacityWatchSequence, capacityReason, capacityOfferIds });
        }
      }
    }
  } catch (error) {
    if (!signal.aborted) send({ kind: 'unknown', code: error.code ?? 'worker-admission-capacity-watch-unavailable', terminal: true });
  } finally {
    watch.id = undefined;
    watch.started.resolve(false);
  }
}

async function forwardAttemptOutput(readable, observe, isPayload, forward) {
  let pending = Buffer.alloc(0);
  for await (const chunk of readable) {
    if (isPayload()) {
      await forward(pending.length ? Buffer.concat([pending, chunk]) : chunk);
      pending = Buffer.alloc(0);
      continue;
    }
    pending = Buffer.concat([pending, chunk]);
    for (let newline = pending.indexOf(10); newline !== -1; newline = pending.indexOf(10)) {
      const line = pending.subarray(0, newline + 1);
      pending = pending.subarray(newline + 1);
      if (!observe(line.toString().trimEnd())) await forward(line);
    }
  }
  if (pending.length) await forward(pending);
}

function startAttempt({ attemptId, admission, pairGrant, arrivedAt, queueFirst, capacityWatchId, capacityHeadId, capacityOfferId,
  hostDiskFloorBytes, testStart }, cliHomeDir, worker) {
  const execution = randomUUID();
  // The launcher's Go-only check resolves the executable with command -v.
  // Other requirements may hand scratch to external readiness probes.
  const canReserveEmptyScratch = !admission.requiredTools || admission.requiredTools === 'go';
  const env = { ...process.env, HAPPIER_REMOTE_EXEC_LIFELINE: '1', HAPPIER_REMOTE_EXEC_CONTROL_STDIN: '1',
    HAPPIER_REMOTE_EXEC_OWN_JOB_SCOPE: '1',
    HAPPIER_REMOTE_EXEC_EXACT_LAUNCH: canReserveEmptyScratch ? '1' : '0',
    HAPPIER_EXACT_TEST_START_PIPE: testStart === true && process.platform === 'linux' ? '1' : undefined };
  if (hostDiskFloorBytes !== undefined) env.HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES = String(hostDiskFloorBytes);
  if (env.TMPDIR === env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP) delete env.TMPDIR;
  delete env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP;
  // Both ends must relay a paired grant before the native client can judge GREEN.
  const exactAdmission = { ...admission, pairedJudgmentTreeId: pairGrant === true ? admission.pairedTreeId : undefined,
    capacityOfferId: capacityOfferId === attemptId ? attemptId : undefined };
  const child = spawn('bash', [custody, 'run', join(cliHomeDir, 'remote-exec', `${execution}.pid`), execution,
    launcher, '--heavyweight-admission', `--class=${admission.className}`, `--machine=${worker}`,
    '--no-wait', `--failure-id=${attemptId}`, `--arrived-at=${arrivedAt}`,
    ...(queueFirst ? ['--queue-first'] : []),
    ...(admission.requiredTools ? [`--required-tools=${admission.requiredTools}`] : []),
    `--exact-admission=${JSON.stringify(exactAdmission)}`, `--capacity-watch-id=${capacityWatchId}`,
    ...(capacityHeadId ? [`--capacity-head-id=${capacityHeadId}`] : []),
    '--', process.execPath, entry, '--admitted', attemptId,
  ], { env, stdio: exactTestStartStdio(['pipe', 'pipe', 'pipe'], env.HAPPIER_EXACT_TEST_START_PIPE && 'pipe') });
  const grant = `HSTACK_ADMISSION_GRANT:${attemptId}:`;
  const refusal = `HSTACK_ADMISSION_PRE_GRANT:${attemptId}:`;
  const nativeFailure = `HSTACK_ADMISSION_FAILURE:${attemptId}:`;
  const toolUnavailable = `HSTACK_EXACT_WORKER_INELIGIBLE:${attemptId}:HSTACK_COMMAND_REQUIREMENTS_MISSING`;
  const transfer = `HSTACK_EXACT_REQUEST_TURN:${attemptId}`;
  let granted = false;
  let refused;
  let ineligible = false;
  let requested = false;
  let launchSent = false;
  let cancelled = false;
  let failure;
  const outputs = new Map();
  let needsBuild = false;
  const start = exactTestStartPipe(child);
  if (start) {
    const records = createInterface({ input: start });
    records.once('line', line => {
      records.close();
      // The admitted runner alone owns this one-shot descriptor. A test
      // start consumes it permanently, even if a later setup step fails.
      if (line === 'needs-build' && admission.requiredFocusedSourceRepo && launchSent && !cancelled) {
        needsBuild = true;
        return;
      }
      const workerElapsedMs = Number(line);
      if (launchSent && !cancelled && /^\d+$/u.test(line) && Number.isSafeInteger(workerElapsedMs)) {
        send({ kind: 'test-start', attemptId, workerElapsedMs });
      }
    });
    start.on('error', () => records.close());
  }
  const forward = stream => async chunk => {
    if (cancelled) return;
    // Let each child pipe read one batch ahead. A full destination blocks
    // only this stream; the shared carrier still receives offers and control.
    const written = Promise.withResolvers();
    outputs.set(stream, written.resolve);
    send({ kind: 'stream', attemptId, stream, data: chunk.toString('base64') });
    await written.promise;
  };
  const lostOutput = error => { failure ??= error.code; child.stdin.end(); };
  const requestPayload = () => {
    if (granted && requested) send({ kind: 'transfer', attemptId });
  };
  const stderr = forwardAttemptOutput(child.stderr, line => {
    if (line.startsWith(grant) && !granted) {
      const [slotId, stamp, ...suffix] = line.slice(grant.length).split(':');
      const admittedAt = Number(stamp);
      if (slotId && Number.isSafeInteger(admittedAt) && admittedAt > 0) {
        granted = true;
        const paired = suffix[0] === 'pair';
        const [sequence, service] = paired ? suffix.slice(1) : suffix;
        const capacityWatchSequence = Number(/^seq=(\d+)$/u.exec(sequence)?.[1]);
        const nextServiceClass = readAdmissionNextServiceClass(/^next=(.+)$/u.exec(service)?.[1]);
        sendCapacity({ kind: 'grant', attemptId, slotId, admittedAt, ...(paired && { paired: true }),
          ...(Number.isSafeInteger(capacityWatchSequence) && { capacityWatchId, capacityWatchSequence,
            ...(nextServiceClass && { nextServiceClass }) }) });
        requestPayload();
        return true;
      }
    }
    if (!granted && line.startsWith(refusal)) {
      const match = /^(HSTACK_[A-Z0-9_]+)(?::blocker=([a-z0-9-]+))?(?::armed=([a-z]+):seq=(\d+)(:head-held)?)?$/u.exec(line.slice(refusal.length));
      if (match) {
        const [, code, blockingOfferSlotId, capacityReason, rawSequence, held] = match;
        const capacityWatchSequence = Number(rawSequence);
        refused = {
          code, preGrant: true,
          ...(blockingOfferSlotId ? { blockingOfferSlotId } : {}),
          ...(capacityReason && Number.isSafeInteger(capacityWatchSequence)
            ? { capacityWatchArmed: true, capacityReason, capacityWatchSequence,
              ...(capacityHeadId && held ? { capacityHeadHeld: true } : {}) } : {}),
        };
        return true;
      }
    }
    if (line.startsWith(nativeFailure)) {
      const code = /^HSTACK_[A-Z0-9_]+$/u.exec(line.slice(nativeFailure.length))?.[0];
      if (code) { failure = code; return true; }
    }
    if (!granted && line === toolUnavailable) { ineligible = true; return true; }
    return false;
  }, () => launchSent, forward('stderr')).catch(lostOutput);
  const stdout = forwardAttemptOutput(child.stdout, line => {
    if (line !== transfer || requested) return false;
    requested = true;
    requestPayload();
    return true;
  }, () => launchSent, forward('stdout')).catch(lostOutput);
  child.stdin.on('error', () => {});
  child.once('error', error => { failure = error.code; });
  const closed = new Promise(resolve => child.once('close', resolve));
  const completion = Promise.all([closed, stdout, stderr]).then(([status]) => {
    const retiredBeforeGrant = !cancelled && !granted && status > 0 && status !== 130;
    const completedWithoutPayload = status === 0 && !launchSent;
    sendCapacity({ kind: 'settled', attemptId, status: cancelled ? 130 : completedWithoutPayload ? 1 : status ?? 1,
      ...(retiredBeforeGrant && refused ? refused : retiredBeforeGrant && status === 64 && ineligible ? {
        code: 'HSTACK_COMMAND_REQUIREMENTS_MISSING', ineligible: true,
      } : completedWithoutPayload ? { code: 'HSTACK_ADMISSION_OUTCOME_UNKNOWN' } : failure ? { code: failure }
        : needsBuild && status === 80 && !cancelled ? { code: FOCUSED_PREPARATION_NEEDS_BUILD } : {}),
    });
  });
  return {
    completion,
    outputWritten(stream) {
      const written = outputs.get(stream);
      outputs.delete(stream);
      written?.();
    },
    cancel() {
      cancelled = true;
      for (const written of outputs.values()) written();
      outputs.clear();
      child.stdin.end();
    },
    payload(launch) {
      if (!granted || !requested || launchSent || cancelled || typeof launch !== 'string') return;
      launchSent = true;
      child.stdin.write(`${JSON.stringify(launch)}\n`);
    },
  };
}

async function runScope(cliHomeDir, worker) {
  const input = createInterface({ input: process.stdin });
  const cancellation = new AbortController();
  const stop = () => { cancellation.abort(); input.close(); };
  const signals = ['SIGHUP', 'SIGINT', 'SIGTERM'];
  for (const signal of signals) process.once(signal, stop);
  process.stdout.on('error', stop);
  process.stdout.once('close', stop);
  input.once('close', stop);
  const active = new Map();
  let watchEnded = false;
  const launch = frame => {
    const attempt = startAttempt(frame, cliHomeDir, worker);
    active.set(frame.attemptId, attempt);
    void attempt.completion.then(() => {
      active.delete(frame.attemptId);
      if (watchEnded && !active.size) input.close();
    });
  };
  const watch = {
    id: undefined, started: Promise.withResolvers(),
    disconnect() {
      for (const [attemptId, attempt] of active) {
        if (!attempt.pending) continue;
        active.delete(attemptId);
        send({ kind: 'settled', attemptId, status: 75, code: 'worker-admission-broker-disconnected' });
      }
    },
    memoryResult({ memoryOfferId: attemptId, capacityWatchArmed, capacityWatchSequence, capacityHeadHeld, capacityReason, code, preGrant }) {
      const frame = active.get(attemptId)?.pending;
      if (!frame) return;
      if (!capacityWatchArmed) return launch(frame);
      active.delete(attemptId);
      sendCapacity({ kind: 'settled', attemptId, status: 75, code, preGrant,
        capacityWatchArmed, capacityWatchSequence, capacityHeadHeld, capacityReason });
    },
  };
  const observing = observeCapacity(cancellation.signal, watch).then(() => {
    watchEnded = true;
    if (!active.size) input.close();
  });
  try {
    if (!await watch.started.promise || cancellation.signal.aborted) return;
    for await (const line of input) {
      const frame = JSON.parse(line);
      const { attemptId } = frame;
      if (frame.kind === 'offer' && !active.has(attemptId)) {
        if (!watch.id || watch.id !== frame.capacityWatchId) {
          // Neither a native admission child nor a broker request exists for this attempt.
          send({ kind: 'settled', attemptId, status: 75, code: 'worker-admission-broker-disconnected' });
          continue;
        }
        if (frame.hostDiskFloorBytes !== undefined
          && (!Number.isSafeInteger(frame.hostDiskFloorBytes) || frame.hostDiskFloorBytes < 0)) {
          send({ kind: 'settled', attemptId, status: 75, code: 'HSTACK_INVALID_ADMISSION' });
          continue;
        }
        if (watch.memorySupported && watch.offerMemory?.(frame, watch.placement)) {
          active.set(attemptId, { pending: frame, cancel() {
            active.delete(attemptId);
            send({ kind: 'settled', attemptId, status: 130 });
          } });
        } else launch(frame);
      } else if (frame.kind === 'drop-capacity-head') {
        if (watch.id && watch.id === frame.capacityWatchId && typeof frame.capacityHeadId === 'string' && frame.capacityHeadId) {
          watch.dropCapacityHead?.(frame.capacityHeadId);
        }
      } else if (frame.kind === 'cancel') active.get(attemptId)?.cancel();
      else if (frame.kind === 'output-written') active.get(attemptId)?.outputWritten?.(frame.stream);
      else if (frame.kind === 'payload') active.get(attemptId)?.payload?.(frame.launch);
    }
  } finally {
    stop();
    for (const attempt of active.values()) attempt.cancel();
    await Promise.all([...active.values()].map(({ completion }) => completion));
    await observing;
    for (const signal of signals) process.removeListener(signal, stop);
  }
}

async function runAdmittedContinuation(attemptId) {
  const path = await receiveExactLaunch(attemptId, process.env);
  if (!path) return 130;
  const startEnv = inheritExactTestStart(process.env);
  const child = spawn('bash', [path], { env: startEnv ?? process.env,
    stdio: exactTestStartStdio(['ignore', 'inherit', 'inherit'], startEnv && 'inherit') });
  return await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', status => resolve(status ?? 1));
  });
}

if (process.argv[2] === '--admitted') process.exitCode = await runAdmittedContinuation(process.argv[3]);
else if (process.argv[2] === '--scope') await runScope(process.argv[3], process.argv[4]);
