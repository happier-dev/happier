import { createHash, randomUUID } from 'node:crypto';
import { accessSync, chmodSync, closeSync, constants as fsConstants, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, unlinkSync, watch } from 'node:fs';
import { createConnection, createServer, Socket } from 'node:net';
import { constants } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { FOCUSED_PREPARATION_NEEDS_BUILD } from './exact_test_start.mjs';

const entry = fileURLToPath(import.meta.url);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const send = (socket, event, written) => socket.write(JSON.stringify(event) + '\n', written);
const canBuild = worker => !worker.connection.focusedPrimaryRepo;
// A build needs the worker's writer even if it has another warm checkout.
const buildAdmission = admission => ({ ...admission, focusedSourceRepo: undefined });
// New requests can reuse an observed pre-test build requirement.
// Older residents drain their existing requests on their own sockets.
export const controllerAddress = (repo, { exact = false } = {}) =>
  `/tmp/hstack-coalesce-${process.getuid()}/${exact ? 'v18' : 'v3'}-${digest(realpathSync(repo))}.sock`;

function readMessages(socket, consume) {
  let pending = '';
  socket.setEncoding('utf8');
  socket.on('data', chunk => {
    pending += chunk;
    let end;
    while ((end = pending.indexOf('\n')) !== -1) {
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      try { consume(JSON.parse(line)); }
      catch { socket.destroy(); return; }
    }
  });
}

async function waitForOutput(signal, start) {
  signal.throwIfAborted();
  const pending = Promise.withResolvers();
  const cancel = () => pending.reject(signal.reason);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    start(pending);
    await pending.promise;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

function writeOutput(output, data, { resolve, reject }) {
  const onError = error => reject(error);
  output.once('error', onError);
  try {
    output.write(data, error => {
      // The write callback can fail before the stream emits its error. Keep
      // the listener through that event, even if the exact peer has gone.
      if (error) reject(error);
      else {
        output.removeListener('error', onError);
        resolve();
      }
    });
  } catch (error) {
    output.removeListener('error', onError);
    throw error;
  }
}

async function createExactPendingQueue(onIdle) {
  const { isAdmissionOverdue, requiresAdmissionDiskWrite } = await import('./command_resources.mjs');
  const { recordFocusedExactEvent } = await import('../../../../../scripts/testing/lib/exactTreeTelemetry.mjs');
  const calls = new Map();
  const workers = new Map();
  const placementWatches = new Map();
  // Only the most recent refusal during this resident's lifetime. A miss
  // takes the normal primary route and never authorizes skipping preparation.
  let lastBuild;

  // One directory watch survives atomic config replacement. Let the usual
  // worker selection serialize offers, including the client's pre-accept refresh.
  function watchPlacement(call) {
    const path = call.placement?.path;
    if (!path || placementWatches.has(path)) return;
    const failed = error => {
      placementWatches.get(path)?.close();
      placementWatches.delete(path);
      for (const queued of calls.values()) {
        if (queued.placement?.path === path && !queued.attempt) {
          finish(queued, { state: 'unavailable', result: { code: 'HSTACK_ADMISSION_WATCH_UNAVAILABLE', message: error.message } });
        }
      }
    };
    try {
      const watcher = watch(dirname(path), (_, file) => {
        if (file && file !== basename(path)) return;
        try {
          const version = exactPlacementVersion(path);
          for (const queued of calls.values()) {
            if (queued.placement?.path !== path || queued.placement.version === version || queued.attempt) continue;
            if (!queued.workers.size) {
              finish(queued, { state: 'placement-changed' });
              continue;
            }
            dropParkedOffers(queued);
            for (const worker of queued.workers.keys()) wake(worker);
          }
        } catch (error) { failed(error); }
      });
      watcher.on('error', failed);
      placementWatches.set(path, watcher);
    } catch (error) { failed(error); }
  }

  function retireWorker(worker) {
    if (worker.calls.size || !worker.retired) return;
    workers.delete(worker.key);
    onIdle();
  }

  function dropCapacityHead(call) {
    const head = call.capacityHead;
    if (!head) return;
    call.capacityHead = undefined;
    head.session.dropCapacityHead({ watchId: head.watchId, capacityHeadId: head.id });
  }

  function dropParkedOffers(call) {
    const head = call.capacityHead;
    for (const [worker, { result, wait }] of call.declines) {
      if (!wait?.offerId || (head?.worker === worker && head.watchId === wait.watchId && result.capacityHeadHeld)) continue;
      worker.session?.dropCapacityHead({ watchId: wait.watchId, capacityHeadId: wait.offerId });
    }
    call.declines.clear();
  }

  function detach(call) {
    if (call.closed) return;
    call.closed = true;
    clearTimeout(call.fallback);
    calls.delete(call.id);
    if (!calls.size) {
      for (const watcher of placementWatches.values()) watcher.close();
      placementWatches.clear();
    }
    dropParkedOffers(call);
    // An in-flight nominee may still retain the head. Settle its custody before dropping.
    if (call.attempt?.capacityHead !== call.capacityHead) dropCapacityHead(call);
    if (call.attempt) {
      call.attempt.accepted.resolve(false);
      call.attempt.stop.abort();
    }
    for (const worker of call.workers.keys()) {
      worker.calls.delete(call);
      if (!worker.calls.size) worker.stop?.abort();
      else wake(worker);
      retireWorker(worker);
    }
  }

  function finish(call, event) {
    if (call.closed) return;
    detach(call);
    call.socket.end(JSON.stringify(event) + '\n');
  }

  function allUnavailable(call) {
    const failures = Array.from(call.workers.keys(), worker => {
      const decline = call.declines.get(worker);
      if (decline && !decline.wait) return decline.result;
      if (worker.terminalCause) return { worker: worker.endpoint.name, code: worker.terminalCause };
    });
    if (failures.every(Boolean)) {
      return failures.find(result => result.status !== undefined) ?? failures[0] ?? { code: 'no-compatible-worker' };
    }
  }

  function unavailable(worker, { code, terminal }) {
    worker.available = false;
    worker.selecting?.capacityEvents?.clear();
    if (terminal) worker.terminalCause = code ?? 'worker-unavailable';
    for (const call of worker.calls) {
      // The broker's head leaves with its watch, even if an admitted sibling
      // still needs the carrier to deliver its own result.
      if (call.capacityHead?.worker === worker) call.capacityHead = undefined;
      const result = terminal && !call.attempt && allUnavailable(call);
      if (result) finish(call, { state: 'unavailable', result });
    }
  }

  function capacityEventKey(event) {
    if (event.kind === 'edge') return `reason:${event.capacityReason}`;
    if (event.kind === 'offer-retired') return `offer:${event.retiredOfferSlotId}`;
  }

  function coversCapacityOffer(edge, offerId) {
    return !edge.offerIds || edge.offerIds.has(offerId);
  }

  function matchesCapacityEdge(wait, edge) {
    if (!wait || wait.watchId !== edge.capacityWatchId || !(edge.capacityWatchSequence > wait.sequence)) return false;
    return edge.kind === 'offer-retired' ? edge.retiredOfferSlotId === wait.blockingOfferSlotId
      : edge.capacityReason === wait.capacityReason && coversCapacityOffer(edge, wait.offerId);
  }

  function observeCapacity(worker, event) {
    if (event.kind === 'baseline') {
      worker.watchId = event.capacityWatchId;
      worker.available = true;
      for (const call of worker.calls) {
        const wait = call.declines.get(worker)?.wait;
        if (wait && wait.watchId !== worker.watchId) call.declines.delete(worker);
        if (call.capacityHead?.worker === worker && call.capacityHead.watchId !== worker.watchId) {
          call.capacityHead = undefined;
        }
      }
      wake(worker);
      return;
    }
    if (!worker.available || worker.watchId !== event.capacityWatchId) return;
    const key = capacityEventKey(event);
    if (!key) return;
    // The broker arms the bound when it refuses, before the exact child and its
    // custody settle. Retain the edge through retirement of this exact offer.
    const selecting = worker.selecting;
    if (selecting?.capacityEvents && coversCapacityOffer(event, selecting.id)) selecting.capacityEvents.set(key, event);
    let affected = false;
    for (const call of worker.calls) {
      if (!matchesCapacityEdge(call.declines.get(worker)?.wait, event)) continue;
      call.declines.delete(worker);
      affected = true;
    }
    if (affected) wake(worker);
  }

  async function observe(worker) {
    worker.retired = false;
    worker.terminalCause = undefined;
    let stop;
    try {
      const { openDevTargetExactAdmission } = await import('./executor.mjs');
      while (worker.calls.size) {
        stop = new AbortController();
        worker.stop = stop;
        const authorized = stop.signal;
        const current = () => worker.stop === stop && !authorized.aborted;
        try {
          worker.session = openDevTargetExactAdmission({ worker: worker.endpoint, signal: authorized,
            onCapacity: event => { if (current()) observeCapacity(worker, event); },
            onUnavailable: event => { if (current()) unavailable(worker, event); },
          });
          wake(worker);
          await worker.session.completion;
          if (current()) unavailable(worker, { terminal: true, code: worker.terminalCause });
        } catch (error) {
          if (current()) unavailable(worker, { terminal: true, code: error.code });
        }
        // A terminal watch can still carry granted payloads. Its final
        // settlement has no authority over the next watch or its offers.
        if (worker.stop !== stop) return;
        worker.session = undefined;
        worker.available = false;
        if (!authorized.aborted || worker.terminalCause) break;
      }
    } catch (error) {
      unavailable(worker, { terminal: true, code: error.code });
    } finally {
      if (!stop || worker.stop === stop) {
        worker.retired = true;
        retireWorker(worker);
      }
    }
  }

  function releaseSelection(worker, attempt) {
    if (worker.selecting === attempt) worker.selecting = undefined;
    wake(worker);
  }

  async function requestPayload(call, attempt, transportSignal) {
    const signal = transportSignal ? AbortSignal.any([attempt.stop.signal, transportSignal]) : attempt.stop.signal;
    signal.throwIfAborted();
    const payload = Promise.withResolvers();
    attempt.payload = payload;
    const cancel = () => payload.reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    try {
      send(call.socket, { state: 'transfer', attemptId: attempt.id });
      return await payload.promise;
    } finally {
      signal.removeEventListener('abort', cancel);
      attempt.payload = undefined;
    }
  }

  async function forwardOutput(call, attempt, event) {
    const outputs = attempt.outputs ??= new Map();
    try {
      await waitForOutput(attempt.stop.signal, ({ resolve, reject }) => {
        outputs.set(event.stream, resolve);
        send(call.socket, { ...event, attemptId: attempt.id }, error => {
          if (error) reject(error);
        });
      });
    } finally { outputs.delete(event.stream); }
  }

  async function runAttempt(worker, call, attempt) {
    const session = worker.session;
    const watchId = worker.watchId;
    let offered = false;
    const publish = event => {
      if (!call.closed) send(call.socket, { ...event, attemptId: attempt.id });
    };
    try {
      if (call.parked) {
        // The managed unit gave us this admission projection. Wake its normal
        // submitter for changed placement; only that owner can refresh pins.
        if (call.placement && exactPlacementVersion(call.placement.path) !== call.placement.version) {
          finish(call, { state: 'placement-changed' });
          return;
        }
      } else {
        publish({ state: 'offer', worker: worker.endpoint.name });
        if (!await attempt.accepted.promise || call.closed) return;
      }
      attempt.capacityEvents = new Map();
      let result;
      if (session !== worker.session || worker.stop.signal.aborted || worker.terminalCause) {
        result = { worker: worker.endpoint.name, ineligible: true, code: worker.terminalCause ?? 'worker-unavailable' };
      } else if (!worker.available || watchId !== worker.watchId) {
        // This local selection predates the new watch's ordering pass. Nothing
        // reached a worker, so retire it and drain again in the current order.
        result = { worker: worker.endpoint.name, status: 75, code: 'worker-admission-broker-disconnected' };
      } else {
        // Only one carrier may retain this phase. Other workers can still offer an actual grant.
        const existing = call.capacityHead;
        if (!existing || (existing.session === session && existing.watchId === watchId)) {
          attempt.capacityHead = call.capacityHead ??= { worker, session, watchId, id: `${call.id}:${call.phase}` };
        }
        offered = true;
        result = await session.attempt({ attemptId: attempt.id, capacityOfferId: attempt.id,
          admission: worker.endpoint.name === call.primary
            ? { ...call.admission, requiredFocusedSourceRepo: call.primaryRepo } : call.admission,
          pairGrant: call.admission.pairedTreeId !== undefined,
          arrivedAt: call.arrivedAt, queueFirst: call.queueFirst, signal: attempt.stop.signal,
          capacityHeadId: attempt.capacityHead?.id, floors: call.workers.get(worker),
          onGrant(facts) {
            dropParkedOffers(call);
            if (attempt.capacityHead === call.capacityHead) call.capacityHead = undefined;
            else dropCapacityHead(call);
            clearTimeout(call.fallback);
            attempt.granted = true;
            attempt.capacityEvents = undefined;
            publish({ state: 'granted', worker: worker.endpoint.name, facts, ioPreferredOver: attempt.ioPreferredOver, ioDecision: attempt.ioDecision });
            releaseSelection(worker, attempt);
            for (const candidate of call.workers.keys()) wake(candidate);
          },
          preparePayload: ({ signal } = {}) => requestPayload(call, attempt, signal),
          onTestStart: call.testStart === true ? evidence => publish({ state: 'test-start', ...evidence }) : undefined,
          onOutput: event => forwardOutput(call, attempt, event),
        });
      }
      if (attempt.granted && worker.endpoint.name === call.primary && result.code === FOCUSED_PREPARATION_NEEDS_BUILD) {
        lastBuild = call.admission.judgment;
      }
      if (attempt.capacityHead && attempt.capacityHead === call.capacityHead) {
        if (result.ineligible) dropCapacityHead(call);
        // The same-watch acquire replaces the previous head before its definitive refusal.
        else if (result.preGrant && result.code !== 'HSTACK_CAPACITY_WATCH_STALE' && !result.capacityHeadHeld) {
          call.capacityHead = undefined;
        }
      }
      if (offered && !attempt.granted && call.focusedAudit && (result.preGrant || result.ineligible)) {
        // Edges may alternate between the same causes. Serialize only the audit
        // writes, never worker selection, caller settlement or the parked client.
        const causes = call.workers.get(worker).refusals ??= new Set();
        const { code, capacityReason } = result;
        const cause = JSON.stringify([code, capacityReason]);
        if (!causes.has(cause)) {
          causes.add(cause);
          call.offerAudit = recordFocusedExactEvent({ ...call.focusedAudit, id: call.id, arrivedAt: call.arrivedAt },
            'offer-refused', { target: worker.endpoint.name, result: code, capacityReason }, call.offerAudit);
        }
      }
      if (call.closed) return;
      call.attempt = undefined;
      const unknownOffer = result.code === 'HSTACK_ADMISSION_OUTCOME_UNKNOWN';
      const detachedBeforeOffer = !offered || result.code === 'worker-admission-broker-disconnected';
      if (!attempt.granted && (result.preGrant || result.ineligible || detachedBeforeOffer || unknownOffer)) {
        // An unknown offer never transferred a payload. A live carrier needs
        // a fresh watch before trying it again, but a terminal carrier may
        // already have reported that no such watch is coming.
        if (unknownOffer && call.capacityHead?.worker === worker) dropCapacityHead(call);
        const armed = result.preGrant && result.capacityWatchArmed;
        const staleWatch = result.preGrant && result.code === 'HSTACK_CAPACITY_WATCH_STALE';
        const wait = armed || staleWatch || detachedBeforeOffer || unknownOffer ? {
          watchId, sequence: result.capacityWatchSequence,
          capacityReason: result.capacityReason, blockingOfferSlotId: result.blockingOfferSlotId,
          offerId: armed ? attempt.id : undefined,
        } : undefined;
        const passedWhileRetiring = armed && [...attempt.capacityEvents.values()].some(edge => matchesCapacityEdge(wait, edge));
        if (wait && (watchId !== worker.watchId || passedWhileRetiring)) call.declines.delete(worker);
        else call.declines.set(worker, { result, wait });
        if (wait && call.placement) {
          watchPlacement(call);
          if (call.closed) return;
          // Cover a change during the acquire or before the first refusal.
          if (exactPlacementVersion(call.placement.path) !== call.placement.version) dropParkedOffers(call);
        }
        const exhausted = allUnavailable(call);
        if (!exhausted) {
          if (!call.parked) publish({ state: 'retired' });
          for (const candidate of call.workers.keys()) wake(candidate);
          return;
        }
        result = exhausted;
      }
      finish(call, { state: 'settled', attemptId: attempt.id, result });
    } catch (error) {
      if (call.closed) return;
      finish(call, { state: 'settled', attemptId: attempt.id, result: {
        worker: worker.endpoint.name, code: error.code ?? 'HSTACK_ADMISSION_OUTCOME_UNKNOWN',
      } });
    } finally {
      if (call.closed && call.capacityHead === attempt.capacityHead) dropCapacityHead(call);
      // The scope settles after the native child exits. Its refusal can still
      // arm the broker after the caller cancelled.
      if (call.closed && offered && !attempt.granted) {
        session.dropCapacityHead({ watchId, capacityHeadId: attempt.id });
      }
      releaseSelection(worker, attempt);
    }
  }

  function selectable(worker) {
    return worker.available && worker.session && !worker.stop.signal.aborted && !worker.selecting;
  }

  function nextCall(worker) {
    const now = Date.now();
    const focusedFirst = worker.session.nextServiceClass === 'focused';
    let next;
    let nextPriority = -1;
    for (const call of worker.calls) {
      if (call.attempt || call.declines.has(worker)
        || (call.fallback && worker.endpoint.name !== call.primary)) continue;
      // Only one candidate can be presented at a time. Follow the broker's
      // advertised turn among new offers, leaving it to decide capacity.
      const priority = call.queueFirst ? 5 : call.capacityHead?.worker === worker ? 4
        : call.admission.focusedWorktree === true ? (focusedFirst ? 3 : 2)
          : isAdmissionOverdue(call, now) ? (focusedFirst ? 2 : 3)
          : call.focusedPair ? 1 : 0;
      if (priority > nextPriority || (priority === nextPriority && call.arrivedAt < next.arrivedAt)) {
        next = call;
        nextPriority = priority;
      }
    }
    return next;
  }

  function preferAvailableWorker(worker, call, attempt) {
    let preferred = worker;
    const first = worker.session.ioSample;
    const samples = [{ name: worker.endpoint.name, ...first, position: 'front' }];
    attempt.ioDecision = { reason: call.capacityHead ? 'protected-head' : 'no-comparison', samples };
    if (call.capacityHead?.worker === worker) {
      return worker;
    }
    // Rank offers only. The broker owns identity-specific pricing and the grant.
    // Older offers omitted the class and preferred the free checkout writer.
    const { className, focusedSourceRepo, revisionInstall } = call.admission;
    // Let a source-only CLI offer try a roomier worker behind an active writer.
    // Only the worker can confirm its published install and claim it at READY.
    const mayReuseSource = className === 'focused-validation-cli' && focusedSourceRepo && revisionInstall;
    const needsWriter = className === undefined || (!mayReuseSource && requiresAdmissionDiskWrite(className, 0, className));
    let pressure = first?.pressure;
    for (const candidate of call.workers.keys()) {
      if (candidate === worker || !selectable(candidate)) continue;
      const peer = { name: candidate.endpoint.name, ...candidate.session.ioSample, position: 'unchecked' };
      samples.push(peer);
      const observed = peer.pressure;
      const current = preferred.session.placement;
      const other = candidate.session.placement;
      let reason;
      // A peer can wake first while a different offer is retiring. Give the
      // ready nominee the same precedence regardless of which worker woke.
      if (candidate === call.capacityHead?.worker) reason = 'protected-head';
      else if (current && other) {
        if (needsWriter && current.writerBusy !== other.writerBusy) {
          if (other.writerBusy) continue;
          reason = 'free-writer';
        } else if (current.unreservedMemoryKiB !== other.unreservedMemoryKiB) {
          if (other.unreservedMemoryKiB < current.unreservedMemoryKiB) continue;
          reason = 'more-memory';
        }
      }
      if (!reason && (pressure === undefined || observed === undefined || observed >= pressure)) continue;
      // Both workers must be able to select this request without passing
      // work already ahead of it. The broker still decides admission.
      const next = nextCall(candidate) === call;
      peer.position = next ? 'front' : 'not-next';
      if (!next) continue;
      attempt.ioDecision.reason = reason ?? 'lower-pressure';
      if (reason === 'protected-head') return candidate;
      preferred = candidate;
      pressure = observed;
    }
    return preferred;
  }

  function wake(worker) {
    if (!selectable(worker) || worker.scheduled) return;
    worker.scheduled = true;
    setImmediate(() => {
      worker.scheduled = false;
      if (!selectable(worker)) return;
      const next = nextCall(worker);
      // Keep one unfinished offer per request. Other runnable requests may
      // use this worker while a compatible peer is deciding an older offer.
      if (!next) return;
      const attempt = { id: randomUUID(), accepted: Promise.withResolvers(), stop: new AbortController() };
      const selected = preferAvailableWorker(worker, next, attempt);
      if (selected !== worker) attempt.ioPreferredOver = worker.endpoint.name;
      selected.selecting = attempt;
      next.attempt = attempt;
      void runAttempt(selected, next, attempt);
      if (selected !== worker) wake(worker);
    });
  }

  return {
    attach(socket, request) {
      if (typeof request.id !== 'string' || !request.id || !['RED', 'GREEN'].includes(request.phase)
        || !Number.isSafeInteger(request.arrivedAt) || !Array.isArray(request.workers)
        || request.workers.some(endpoint => typeof endpoint?.name !== 'string' || typeof endpoint.connection?.alias !== 'string')) {
        socket.end(JSON.stringify({ state: 'unavailable', result: { code: 'worker-controller-exact-unsupported' } }) + '\n');
        return;
      }
      if (calls.has(request.id)) {
        socket.end(JSON.stringify({ state: 'unavailable', result: { code: 'exact-request-already-attached' } }) + '\n');
        return;
      }
      const { focusedPair, ...admission } = request.admission ?? {};
      const call = { ...request, admission, focusedPair: focusedPair === true, queueFirst: request.queueFirst === true,
        socket, workers: new Map(), declines: new Map() };
      calls.set(call.id, call);
      send(socket, { state: 'pending' });
      if (!request.workers.length && call.placement?.path) {
        // No worker can offer a refresh. Share the resident's directory watch
        // and cover a rejoin between the client's read and this attachment.
        watchPlacement(call);
        if (!call.closed && exactPlacementVersion(call.placement.path) !== call.placement.version) {
          finish(call, { state: 'placement-changed' });
        }
        return call;
      }
      // The original arrival survives refresh and reconnect. A parked refusal
      // need not produce another broker edge when the fallback pool opens.
      const { judgment } = admission;
      const preferBuilders = admission.focusedWorktree && lastBuild?.commandDigest && lastBuild.commandDigest === judgment?.commandDigest
        && lastBuild.treeIds?.length === 1 && judgment.treeIds?.length === 1 && lastBuild.treeIds[0] === judgment.treeIds[0]
        && request.workers.some(canBuild);
      const pool = preferBuilders ? request.workers.filter(canBuild) : request.workers;
      if (preferBuilders) call.admission = buildAdmission(admission);
      const primary = pool.find(worker => worker.connection.focusedPrimaryRepo);
      const remaining = call.arrivedAt + 60_000 - Date.now();
      call.primary = primary?.name;
      call.primaryRepo = primary?.connection.focusedPrimaryRepo;
      if (primary && pool.length > 1 && remaining > 0) {
        call.fallback = setTimeout(() => {
          call.fallback = undefined;
          for (const worker of call.workers.keys()) wake(worker);
        }, remaining);
      }
      for (const { name, connection } of pool) {
        const { alias, config, cliHomeDir, executorRepoDir, remotePath, hostDiskFloorBytes } = connection;
        // Transport and its selection lock belong to the worker. The disk floor belongs to the offer.
        const key = JSON.stringify([name, alias, config, cliHomeDir, executorRepoDir, remotePath]);
        let worker = workers.get(key);
        const starts = !worker;
        if (!worker) {
          worker = { key, endpoint: { name, connection: { alias, config, cliHomeDir, executorRepoDir, remotePath } }, calls: new Set() };
          workers.set(key, worker);
        }
        call.workers.set(worker, { hostDiskFloorBytes });
        worker.calls.add(call);
        // Older calls can stay parked on a peer after this scope retires.
        // A later arrival reopens the worker once its previous scope has ended.
        if (starts || worker.retired || worker.terminalCause) void observe(worker);
        else wake(worker);
      }
      const result = allUnavailable(call);
      if (result) finish(call, { state: 'unavailable', result });
      return call;
    },
    detach,
    supersede({ requestId, key, tree, commit }) {
      const call = calls.get(requestId);
      if (!call) return 'missing';
      if (typeof key !== 'string' || !exactSupersessionKey.test(key) || call.supersession?.key !== key
        || typeof tree !== 'string' || call.supersession.tree !== tree) return 'unmatched';
      // A broker can grant an unanswered offer before the grant reaches this socket.
      if (call.attempt) return 'active';
      finish(call, { state: 'superseded', result: { status: 130, code: EXACT_REQUEST_SUPERSEDED, commit } });
      return 'superseded';
    },
    acknowledge(call, event) {
      const attempt = call.attempt;
      if (!attempt || event.attemptId !== attempt.id) throw new Error('Unmatched exact attempt');
      if (event.state === 'accept') attempt.accepted.resolve(true);
      else if (event.state === 'output-written' && attempt.outputs?.has(event.stream)) attempt.outputs.get(event.stream)();
      else if (event.state === 'payload-ready' && attempt.payload) attempt.payload.resolve(event.launch);
      else if (event.state === 'payload-failed' && attempt.payload) {
        attempt.payload.reject(Object.assign(new Error(event.message), { code: event.code }));
      } else throw new Error('Invalid exact attempt acknowledgment');
    },
    lookup(id) {
      const call = calls.get(id);
      if (!call) return { state: 'missing' };
      return { phase: call.phase, state: call.attempt?.granted ? 'granted' : 'pending' };
    },
    status() {
      const attached = [...calls.values()];
      return { pendingExact: attached.filter(call => !call.attempt).length,
        exactWorkers: workers.size, exactAttempts: attached.filter(call => call.attempt).length };
    },
    idle: () => !calls.size && !workers.size,
  };
}

async function serve(address) {
  // The bootstrap owns fd 8's kernel lock only until a listener is ready.
  // Keeping a probe connection until the joining client connects also prevents
  // an idle incumbent from exiting between discovery and attachment.
  try {
    const incumbent = await connect(address);
    closeSync(8);
    process.send?.({ ready: true });
    process.once('disconnect', () => incumbent.destroy());
    return;
  } catch (error) {
    if (!['ENOENT', 'ECONNREFUSED'].includes(error.code)) throw error;
    if (error.code === 'ECONNREFUSED') {
      if (!lstatSync(address).isSocket()) throw new Error('Unexpected socket path');
      unlinkSync(address);
    }
  }
  const { spawn } = await import('node:child_process');
  const groups = new Map();
  const connections = new Set();
  const exact = await createExactPendingQueue(() => idle());
  let closing = false;
  const idle = () => {
    if (!closing && !process.connected && !groups.size && !connections.size && exact.idle()) {
      closing = true;
      server.close();
    }
  };
  const start = (group, job) => {
    job.child = spawn('/bin/sh', ['-c', `exec ${job.request.command}`], {
      cwd: job.request.cwd,
      env: { ...job.request.environment, HAPPIER_CONTROLLER_COALESCED: '1', HSTACK_EXEC_CONTROLLER_LIFELINE: '1' },
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const publish = (stream, chunk) => {
      const event = { stream, data: chunk.toString('base64') };
      for (const socket of job.clients) send(socket, event);
    };
    job.child.stdout.on('data', chunk => publish('stdout', chunk));
    job.child.stderr.on('data', chunk => publish('stderr', chunk));
    job.child.on('error', () => {}); // The close event settles spawn failure too.
    job.child.once('close', (code, signal) => {
      for (const socket of job.clients) socket.end(JSON.stringify({ exit: code ?? 128 + (constants.signals[signal] ?? 0) }) + '\n');
      group.running = group.following;
      group.following = null;
      if (group.running) start(group, group.running);
      else groups.delete(job.key);
      idle();
    });
  };
  const server = createServer(socket => {
    connections.add(socket);
    let attached;
    let exactCall;
    socket.on('error', () => {});
    socket.once('close', () => {
      connections.delete(socket);
      if (exactCall) exact.detach(exactCall);
      if (attached) {
        const { job, group } = attached;
        job.clients.delete(socket);
        if (!job.clients.size) {
          if (group.following === job) group.following = null;
          else if (group.running === job) job.child.stdin.end();
        }
      }
      idle();
    });
    readMessages(socket, request => {
      if (exactCall) return exact.acknowledge(exactCall, request);
      if (attached) throw new Error('Already attached');
      if (request.exact) {
        exactCall = exact.attach(socket, request.exact);
        return;
      }
      if (request.exactSupersession) {
        socket.end(JSON.stringify({ supersession: exact.supersede(request.exactSupersession) }) + '\n');
        return;
      }
      if (request.status) {
        if (typeof request.requestId === 'string') {
          socket.end(JSON.stringify({ status: { exactRequest: exact.lookup(request.requestId) } }) + '\n');
          return;
        }
        const jobs = [...groups.values()].flatMap(group => [group.running, group.following].filter(Boolean));
        const attachedCallers = jobs.reduce((count, job) => count + job.clients.size, 0);
        socket.end(JSON.stringify({ status: {
          pid: process.pid,
          socketPath: address,
          dispatchPids: jobs.filter(job => job.child?.pid).map(job => job.child.pid),
          runningDispatches: jobs.filter(job => job.child).length,
          queuedFollowers: jobs.filter(job => !job.child).length,
          attachedCallers,
          duplicateCallers: attachedCallers - jobs.length,
          ...exact.status(),
        } }) + '\n');
        return;
      }
      // Only the policy-projected environment participates. Credential-bearing
      // options and values stay inside the digest, never a printed identifier.
      const keyed = { ...request.environment, ...request.keyEnvironment };
      const environment = request.environmentNames.map(name => [name, keyed[name] ?? null]);
      const key = digest([request.repo, request.identityCwd, request.command, environment]);
      let group = groups.get(key);
      if (!group) {
        group = { running: null, following: null };
        groups.set(key, group);
      }
      // A running payload may already be using an older source/dependency view.
      // Share only the unstarted follower: its normal dispatch admission runs
      // after the leader, so later callers never inherit a pre-edit result.
      const queued = Boolean(group.running) && request.reuseRunning !== true;
      let job = queued ? group.following : group.running;
      if (!job) {
        job = { key, request, clients: new Set(), child: null };
        if (queued) group.following = job;
        else group.running = job;
      }
      attached = { job, group };
      job.clients.add(socket);
      send(socket, { attached: queued ? 'queued' : 'running' });
      if (!queued && !job.child) start(group, job);
    });
  });
  server.once('error', error => {
    process.send?.({ ready: false });
    closeSync(8);
    process.disconnect?.();
  });
  server.listen(address, () => {
    chmodSync(address, 0o600);
    closeSync(8);
    process.send?.({ ready: true });
  });
  process.on('disconnect', idle);
}

function resolveOnPath(name, path) {
  for (const directory of path.split(':')) {
    if (!directory) continue;
    try { return realpathSync(`${directory}/${name}`); }
    catch (error) { if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) throw error; }
  }
  return null;
}

function connect(address) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(address);
    socket.once('error', reject);
    socket.once('connect', () => { socket.removeListener('error', reject); resolve(socket); });
  });
}

function prepareControllerDirectory(address) {
  const directory = dirname(address);
  try { mkdirSync(directory, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const owner = lstatSync(directory);
  if (!owner.isDirectory() || owner.uid !== process.getuid()) throw new Error('Controller directory ownership mismatch');
  chmodSync(directory, 0o700);
}

async function connectController(address) {
  prepareControllerDirectory(address);
  let bootstrap;
  let socket;
  try { socket = await connect(address); }
  catch (error) {
    if (!['ENOENT', 'ECONNREFUSED'].includes(error.code)) throw error;
    const { resolveReleasedSpawn } = await import('../proc/released_spawn.mjs');
    const start = resolveReleasedSpawn();
    bootstrap = start('/bin/sh', ['-c', 'umask 077; exec 8>"$1"; flock -x 8 || exit; exec "$2" "$3" --serve "$4"',
      'hstack-coalesce-bootstrap', address + '.lock', process.execPath, entry, address], {
      detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    await new Promise((resolve, reject) => {
      bootstrap.once('error', reject);
      bootstrap.once('message', message => message.ready ? resolve() : reject(new Error('Bootstrap unavailable')));
      bootstrap.once('exit', () => reject(new Error('Bootstrap exited')));
    });
    socket = await connect(address);
    if (bootstrap.connected) bootstrap.disconnect();
    bootstrap.unref();
  }
  return socket;
}

export function exactPlacementVersion(path) {
  // Two atomic replacements can have the same ctime on the controller.
  const file = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return file && `${file.ino}:${file.ctimeNs}`;
}

function exactEnvelope(request, testStart) {
  return { exact: testStart ? { ...request, testStart: true } : request, status: true };
}

export function exactWaitTransport(repo, request, testStart, script) {
  // Use only the controller's optional system runtime. A project virtual
  // environment or an installed dependency must never own the managed unit.
  const python = '/usr/bin/python3';
  if (process.platform !== 'linux' || !process.env.PATH?.split(':').includes('/usr/bin')) return;
  try {
    accessSync(python, fsConstants.X_OK);
    accessSync(script, fsConstants.R_OK);
  } catch { return; }
  const address = controllerAddress(repo, { exact: true });
  prepareControllerDirectory(address);
  if (!lstatSync(address, { throwIfNoEntry: false })?.isSocket()) return;
  const wire = JSON.stringify(exactEnvelope({ ...request, parked: true }, testStart)) + '\n';
  return { address, python, wire };
}

export async function runScheduledExactPhase({ repo, request, signal, refreshWorkers, preparePayload,
  onPending, onGrant, onTestStart, onNeedsBuild, onOutput, onCleanupError, attachedFd }) {
  const address = controllerAddress(repo, { exact: true });
  let announced = attachedFd !== undefined;
  let needsBuild = false;
  for (;;) {
    signal?.throwIfAborted();
    const attached = attachedFd !== undefined;
    const socket = attached ? new Socket({ fd: attachedFd, readable: true, writable: true }) : await connectController(address);
    attachedFd = undefined;
    socket.on('error', () => socket.destroy());
    const lifetime = new AbortController();
    const stop = () => {
      lifetime.abort();
      socket.destroy();
    };
    signal?.addEventListener('abort', stop, { once: true });
    socket.once('close', stop);
    const lines = createInterface({ input: socket, signal: lifetime.signal });
    let attempt;
    let cleanupFailed = false;
    try {
      signal?.throwIfAborted();
      // Older resident services recognize status and return their old shape.
      // A caller can report upgrade needed without replaying or opening SSH.
      if (!attached) {
        // Keep the original pool for placement refresh, but never send a build
        // to the dedicated worker, even after a controller reconnect.
        const workers = needsBuild ? request.workers.filter(canBuild) : request.workers;
        if (needsBuild && !workers.length) return { code: FOCUSED_PREPARATION_NEEDS_BUILD };
        send(socket, exactEnvelope({ ...request, workers }, onTestStart));
      }
      // Worker credit bounds output to one frame per stream until delivery.
      // Keep reading this socket so EOF can interrupt a blocked destination.
      for await (const line of lines) {
        const event = JSON.parse(line);
        if (!attempt && event.status) return { code: 'worker-controller-exact-unsupported' };
        if (!attempt && (event.state === 'unavailable' || event.state === 'superseded')) return event.result;
        if (event.state === 'pending' && !announced) {
          announced = true;
          onPending?.();
        }
        signal?.throwIfAborted();
        if (event.state === 'pending') continue;
        if (event.state === 'placement-changed' && !attempt && (attached || !request.workers.length) && refreshWorkers) {
          request = { ...request, workers: await refreshWorkers() };
          break;
        }
        if (event.state === 'offer') {
          if (attempt || !event.attemptId) throw new Error('Invalid exact attempt offer');
          if (refreshWorkers) {
            const workers = await refreshWorkers();
            if (!workers.length && !request.placement?.path) return { code: 'no-compatible-worker' };
            if (workers !== request.workers) {
              // Reattach before acceptance so no broker acquires the old offer.
              request = { ...request, workers };
              if (!socket.destroyed) await new Promise(resolve => {
                socket.once('close', resolve);
                socket.end();
              });
              break;
            }
          }
          // Record the attempt before the controller can start its acquire.
          attempt = { id: event.attemptId, worker: event.worker };
          send(socket, { state: 'accept', attemptId: attempt.id });
          continue;
        }
        if (attached && !attempt && event.attemptId && (event.state === 'settled' || event.state === 'granted' && event.worker)) {
          attempt = { id: event.attemptId, worker: event.worker ?? event.result?.worker };
        }
        const output = event.stream === 'stdout' || event.stream === 'stderr';
        // A managed wait can wake on a native diagnostic before any grant.
        // Credit that stream without adopting a turn the resident may retire.
        const diagnostic = attached && !attempt && output && event.attemptId;
        if (!diagnostic && (!attempt || event.attemptId !== attempt.id)) throw new Error('Unmatched exact attempt');
        if (output) {
          const data = Buffer.from(event.data, 'base64');
          await waitForOutput(lifetime.signal, pending => {
            if (onOutput) Promise.resolve(onOutput({ stream: event.stream, data })).then(pending.resolve, pending.reject);
            else writeOutput(process[event.stream], data, pending);
          });
          send(socket, { state: 'output-written', attemptId: event.attemptId, stream: event.stream });
          continue;
        }
        if (event.state === 'settled') {
          attempt.outcome = event.result;
          if (!needsBuild && attempt.payloadSent && !attempt.started && event.result?.code === FOCUSED_PREPARATION_NEEDS_BUILD
            && request.workers.some(worker => worker.name === attempt.worker && worker.connection.focusedPrimaryRepo)
            && request.workers.some(canBuild)) {
            // The scope has exited before test launch. Finish releasing the
            // original staging owner before offering the same arrival again.
            request = { ...request, admission: buildAdmission(request.admission) };
            needsBuild = true;
            break;
          }
          if (event.result?.code === 'HSTACK_ADMISSION_OUTCOME_UNKNOWN' && !attempt.payloadSent) break;
          return attempt.outcome;
        }
        if (event.state === 'retired' && !attempt.grant) {
          attempt = undefined;
          continue;
        }
        if (event.state === 'granted' && !attempt.grant) {
          const { slotId, admittedAt, paired } = event.facts;
          attempt.grant = { attemptId: attempt.id, worker: attempt.worker, slotId, admittedAt, ...(paired === true && { paired: true }) };
          onGrant?.({ ...attempt.grant, ...(event.ioPreferredOver && { ioPreferredOver: event.ioPreferredOver }),
            ...(event.ioDecision && { ioDecision: event.ioDecision }) });
          continue;
        }
        if (event.state === 'test-start') {
          attempt.started = true;
          if (attempt.grant) onTestStart?.({ workerElapsedMs: event.workerElapsedMs });
          continue;
        }
        if (event.state !== 'transfer' || !attempt.grant || attempt.transferRequested) {
          throw new Error('Invalid exact attempt disposition');
        }
        attempt.transferRequested = true;
        try {
          const prepared = await preparePayload({ ...attempt.grant, signal: lifetime.signal });
          attempt.cleanup = prepared.cleanup;
          if (!socket.destroyed) {
            // After this write the worker may execute even if the reply is lost.
            attempt.payloadSent = true;
            send(socket, { state: 'payload-ready', attemptId: attempt.id, launch: prepared.launch });
          }
        } catch (error) {
          if (!socket.destroyed) send(socket, { state: 'payload-failed', attemptId: attempt.id,
            code: error.code, message: error.message });
        }
      }
    } catch (error) {
      if (!socket.destroyed) throw error;
    } finally {
      signal?.removeEventListener('abort', stop);
      stop();
      try { await attempt?.cleanup?.(attempt.outcome); }
      catch (error) {
        onCleanupError?.(error);
        cleanupFailed = true;
      }
    }
    signal?.throwIfAborted();
    if (attempt?.outcome?.code === FOCUSED_PREPARATION_NEEDS_BUILD) {
      if (cleanupFailed) return attempt.outcome;
      onNeedsBuild?.(attempt.grant);
      continue;
    }
    if (attempt?.payloadSent) return { worker: attempt.worker, code: 'HSTACK_ADMISSION_OUTCOME_UNKNOWN' };
    if (attempt) process.stderr.write(`[exact-tree] admission interrupted on ${attempt.worker}; requeuing original arrival\n`);
  }
}

async function attach(address, request) {
  const socket = await connectController(address);
  const listeners = new Map(['SIGINT', 'SIGTERM', 'SIGHUP'].map(signal => [signal, () => {
    // Native dispatch treats both interruption signals as cancellation130.
    process.exitCode = signal === 'SIGTERM' ? 130 : 128 + constants.signals[signal];
    socket.destroy();
  }]));
  for (const [signal, listener] of listeners) process.on(signal, listener);
  let settled = false;
  readMessages(socket, event => {
    if (event.stream) process[event.stream].write(Buffer.from(event.data, 'base64'));
    else if (event.attached === 'queued') process.stderr.write('[preferred-execution] coalesced queued\n');
    else if (event.exit !== undefined) { settled = true; process.exitCode = event.exit; }
  });
  socket.on('error', () => { process.exitCode ||= 1; });
  socket.once('close', () => {
    if (!settled) process.exitCode ||= 1;
    for (const [signal, listener] of listeners) process.removeListener(signal, listener);
  });
  send(socket, request);
}

export const EXACT_REQUEST_SUPERSEDED = 'exact-request-superseded';
const exactSupersessionKey = /^[a-f0-9]{64}$/u;

export function readExactSupersessionKey(path) {
  if (!path) throw new Error('Provide HAPPIER_EXACT_SUPERSESSION_KEY_FILE for exact supersession');
  const file = statSync(path);
  if (!file.isFile() || (file.mode & 0o077) !== 0) throw new Error('Exact supersession requires a private key file');
  const key = readFileSync(path, 'utf8').trim();
  if (!exactSupersessionKey.test(key)) throw new Error('Exact supersession requires a 32-byte key encoded as hex');
  return key;
}

async function readControllerReply(address, request) {
  try {
    const socket = await connect(address);
    send(socket, request);
    socket.setEncoding('utf8');
    let response = '';
    for await (const chunk of socket) response += chunk;
    return JSON.parse(response);
  } catch (error) {
    if (!['ENOENT', 'ECONNREFUSED'].includes(error.code)) throw error;
  }
}

async function readControllerStatus(address, requestId) {
  const reply = await readControllerReply(address, { status: true, requestId });
  if (reply) return requestId === undefined ? reply.status : reply.status.exactRequest ?? { state: 'unsupported' };
  return requestId === undefined
    ? { runningDispatches: 0, queuedFollowers: 0, attachedCallers: 0, duplicateCallers: 0 }
    : { state: 'missing' };
}

function* drainingExactAddresses(address) {
  const directory = dirname(address);
  const suffix = basename(address).slice(basename(address).indexOf('-'));
  let entries;
  try { entries = readdirSync(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const entry of entries) {
    if (!entry.isSocket() || entry.name === basename(address)
      || !/^v\d+-/u.test(entry.name) || entry.name.slice(entry.name.indexOf('-')) !== suffix) continue;
    yield join(directory, entry.name);
  }
}

async function controllerStatus(repo, exact, requestId) {
  const address = controllerAddress(repo, { exact });
  let status = await readControllerStatus(address, requestId);
  if (!exact || requestId === undefined || status.state !== 'missing') return status;
  for (const peerAddress of drainingExactAddresses(address)) {
    const peer = await readControllerStatus(peerAddress, requestId);
    if (peer.state === 'pending' || peer.state === 'granted') return peer;
    if (peer.state === 'unsupported') status = peer;
  }
  return status;
}

export async function supersedePublishedExactRequest(repo, publication) {
  const address = controllerAddress(repo, { exact: true });
  const control = { exactSupersession: publication, status: true, requestId: publication.requestId };
  let fallback = 'missing';
  for (const peer of [address, ...drainingExactAddresses(address)]) {
    const reply = await readControllerReply(peer, control);
    if (!reply || reply.supersession === 'missing') continue;
    if (reply.supersession) return reply.supersession;
    // Older residents reply with read-only status and keep their original work.
    if (reply.status?.exactRequest?.state !== 'missing') fallback = 'unsupported';
  }
  return fallback;
}

if (process.argv[1] && resolve(process.argv[1]) === entry) try {
  if (process.argv[2] === '--serve') await serve(process.argv[3]);
  else if (process.argv[2] === '--status') {
    const { parseArgs } = await import('node:util');
    const { values: { exact, request: requestId } } = parseArgs({
      args: process.argv.slice(4), options: { exact: { type: 'boolean' }, request: { type: 'string' } },
    });
    console.log(JSON.stringify(await controllerStatus(process.argv[3], exact, requestId)));
  }
  else {
    const [repo, identityCwd, , names, command, mode] = process.argv.slice(2);
    const physicalRepo = realpathSync(repo);
    let physicalCwd = identityCwd;
    try { physicalCwd = realpathSync(identityCwd); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    // Agent sessions prepend their own shim directories to PATH. PATH changes
    // the result only through the tools it resolves (this client is the
    // launcher's PATH-resolved node), so the key carries those, not the string.
    const keyEnvironment = process.env.PATH === undefined ? {}
      : { PATH: [process.execPath, resolveOnPath('pnpm', process.env.PATH)].join('\n') };
    await attach(controllerAddress(physicalRepo), {
      repo: physicalRepo, identityCwd: physicalCwd, cwd: process.cwd(), command,
      // Older resident controllers already implement this fresh-follower bit.
      // They drain normally; callers need no second controller identity.
      typecheck: true, reuseRunning: mode === 'reuse-running',
      environmentNames: names.split(' ').filter(Boolean), environment: process.env, keyEnvironment,
    });
  }
} catch (error) {
  process.stderr.write(error.code?.startsWith('ERR_PARSE_ARGS_')
    ? 'Usage: node controller_coalescing.mjs --status <repo> [--exact] [--request <id>]\n'
    : '[preferred-execution] controller coalescing unavailable; retry the command\n');
  process.exitCode = 1;
}
