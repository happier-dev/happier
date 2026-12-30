// Timer fire census for composed idle tests (P03 census harness, made a testkit).
// Load with NODE_OPTIONS=--import=<this file> and HAPPIER_E2E_TIMER_CENSUS_DIR=<dir>. Each Node process
// that inherits it counts timer fires per creation site (first frame outside Node internals, node_modules
// and this file) and writes <dir>/<pid>.json when its counts changed, checked every second by an
// unref'd timer of its own that is not counted. Counts only; no arguments, values or stacks are kept.
import { AsyncLocalStorage } from 'node:async_hooks';
import { subscribe } from 'node:diagnostics_channel';
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const dir = process.env.HAPPIER_E2E_TIMER_CENSUS_DIR;
if (dir) {
  mkdirSync(dir, { recursive: true });
  const self = import.meta.url;
  const fires = new Map();
  let dirty = true;
  const siteOf = () => {
    for (const line of (new Error().stack ?? '').split('\n').slice(2)) {
      if (line.includes(self) || line.includes('node:') || line.includes('node_modules')) continue;
      const frame = /\(?((?:file:\/\/)?\/[^():]+):(\d+):\d+\)?\s*$/u.exec(line.trim());
      if (frame) return `${frame[1].replace(/^file:\/\//u, '').replace(/^.*?\/(?=(?:apps|packages)\/)/u, '')}:${frame[2]}`;
    }
    return '<unattributed>';
  };
  const wrap = (kind, original) => Object.assign(function (callback, delay, ...args) {
    if (typeof callback !== 'function') return original.call(this, callback, delay, ...args);
    const key = `${kind} ${siteOf()} ${Math.round(Number(delay) || 0)}`;
    return original.call(this, function (...callbackArgs) {
      fires.set(key, (fires.get(key) ?? 0) + 1);
      dirty = true;
      return callback.apply(this, callbackArgs);
    }, delay, ...args);
  }, original);
  const originalTimeout = globalThis.setTimeout;
  const timeout = wrap('timeout', originalTimeout);
  const interval = wrap('interval', globalThis.setInterval);
  globalThis.setTimeout = timeout;
  globalThis.setInterval = interval;
  const timers = createRequire(import.meta.url)('node:timers');
  timers.setTimeout = timeout;
  timers.setInterval = interval;
  const file = join(dir, `${process.pid}.json`);
  const flush = () => {
    if (!dirty) return;
    dirty = false;
    writeFileSync(`${file}.tmp`, JSON.stringify({ pid: process.pid, fires: Object.fromEntries(fires) }));
    renameSync(`${file}.tmp`, file);
  };
  flush();
  originalTimeout(function tick() { try { flush(); } catch { /* census dir removed at teardown */ } originalTimeout(tick, 1_000).unref(); }, 1_000).unref();
  process.on('exit', () => { try { flush(); } catch { /* teardown */ } });
}

// Request witnesses are enabled by the flow-shape fixture alone.
const witnessDir = process.env.HAPPIER_E2E_REQUEST_WITNESS_DIR;
const axiosUrl = process.env.HAPPIER_E2E_REQUEST_WITNESS_AXIOS;
if (witnessDir && axiosUrl) {
  mkdirSync(witnessDir, { recursive: true });
  const file = join(witnessDir, `${process.pid}.jsonl`);
  const order = () => process.hrtime.bigint().toString();
  const record = (event) => {
    try { appendFileSync(file, JSON.stringify(event) + '\n'); } catch { /* fixture teardown */ }
  };
  const cliFrames = () => {
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 60;
    const stack = new Error().stack ?? '';
    Error.stackTraceLimit = limit;
    return stack.split('\n').flatMap(line => /\/apps\/cli\/src\/([^)]+?:\d+):\d+\)?$/u.exec(line)?.[1] ?? []).filter(frame => !frame.startsWith('api/client/credentialAxios.ts')).slice(0, 40);
  };
  const callers = new AsyncLocalStorage();
  const pendingPush = new AsyncLocalStorage();
  // Read the source sites with the fixture so a line shift cannot silently relabel a Home read.
  const cliSource = new URL('../../../../../apps/cli/src/', import.meta.url);
  const exactGetOwners = [
    ['daemon/sessions/activatePendingInactiveSession.ts', [
      ['activation-session-detail:first', 'const rawSession = await fetchSessionByIdCompat({'],
      ['activation-session-detail:final', 'const finalRawSession = await fetchSessionByIdCompat({'],
      ['activation-mode-gap:cold', 'const accountEncryptionMode = observedMode ?? (await fetchAccountEncryptionCurrentness(accountModeRead)).mode;'],
      ['activation-mode-gap:conversion', 'const refreshedMode = (await fetchAccountEncryptionCurrentness(accountModeRead)).mode;'],
    ]],
    ['session/external/followHostOperation.ts', [
      ['external-follow:bind', ': await loadLinkedExternalSession({'],
    ]],
    ['api/session/external/leases/acquireCanonicalExternalSessionFollowLease.ts', [
      ['external-follow:before-admission', 'const currentBeforeAdmission = await loadCurrentLink();'],
      ['external-follow:after-admission', 'const currentAfterAdmission = await loadCurrentLink();'],
      ['external-follow:after-native-replay', 'if (!await loadCurrentLink()) {'],
    ]],
    ['api/session/external/backgroundFollow/externalSessionBackgroundFollowMetadata.ts', [
      ['external-follow:status-write', 'const rawSession = await fetchSessionById({'],
    ]],
  ].flatMap(([sourcePath, boundaries]) => {
    const lines = readFileSync(new URL(sourcePath, cliSource), 'utf8').split('\n');
    return boundaries.flatMap(([boundary, anchor]) => {
      const matches = lines.flatMap((line, index) => line.trim() === anchor ? [index + 1] : []);
      return matches.length === 1 ? [[boundary, `${sourcePath}:${matches[0]}:`]] : [];
    });
  });
  const socketUrl = process.env.HAPPIER_E2E_REQUEST_WITNESS_SOCKET;
  if (socketUrl) {
    const { Socket } = await import(socketUrl);
    const emitEvent = Socket.prototype.emitEvent;
    Socket.prototype.emitEvent = function (args) {
      const body = args[0] === 'update' ? args[1]?.body : undefined;
      if (body?.t !== 'pending-changed' || typeof body.sid !== 'string' || !Number.isSafeInteger(body.pendingVersion)) {
        return emitEvent.call(this, args);
      }
      return pendingPush.run({ sessionId: body.sid, version: body.pendingVersion }, () => emitEvent.call(this, args));
    };
    const emitWithAck = Socket.prototype.emitWithAck;
    Socket.prototype.emitWithAck = function (event, ...args) {
      const payload = args[0];
      // A protected runner commits the same Session patch on its socket.
      if (typeof payload?.sid === 'string' && payload.patch) {
        record({ kind: 'origin', at: order(), method: 'SOCKET', path: `/v2/sessions/${payload.sid}`, frames: cliFrames(), body: payload.patch });
      }
      const result = emitWithAck.call(this, event, ...args);
      if (event === 'pending-materialize-next' && typeof payload?.sid === 'string') {
        void result.then(ack => {
          const localId = ack?.localId ?? ack?.message?.localId;
          if (ack?.ok === true && ack.didMaterialize === true && typeof localId === 'string'
            && Number.isSafeInteger(ack.pendingVersion) && !payload.retainedContext && !payload.custodyLocalIds?.length) {
            record({ kind: 'first-claim-ack', at: order(), sessionId: payload.sid, version: ack.pendingVersion, localId });
          }
        }, () => {});
      }
      return result;
    };
  }
  const { Axios } = await import(axiosUrl);
  const original = Axios.prototype._request;
  Axios.prototype._request = function (config, ...args) {
    const url = typeof config === 'string' ? config : config?.url;
    if (typeof url === 'string') {
      const method = String(args[0]?.method ?? config?.method ?? 'get').toUpperCase();
      const path = url.replace(/^https?:\/\/[^/]+/u, '');
      const writesSession = method === 'POST' && path === '/v1/sessions' || method === 'PATCH' && /^\/v2\/sessions\/[^/?]+$/u.test(path);
      record({ kind: 'origin', at: order(), method, path, frames: cliFrames(), ...(writesSession ? { body: config.data } : {}) });
    }
    if (typeof url !== 'string' || !/\/v[12]\/sessions\/[^/?]+(?:\/(?:pending(?:\?|$)|messages\?)|\?|$)/u.test(url)) {
      return original.call(this, config, ...args);
    }
    const previousStackLimit = Error.stackTraceLimit;
    let stack;
    try {
      Error.stackTraceLimit = 25;
      stack = new Error().stack ?? '';
    } finally {
      Error.stackTraceLimit = previousStackLimit;
    }
    const push = pendingPush.getStore();
    const custody = stack.includes('reconcilePendingProviderInputCustodyBeforeMaterialization');
    const exactOwner = exactGetOwners.find(([, site]) => stack.includes(site))?.[0];
    const owner = stack.includes('readPendingQueueV2ActivationEligibilityFromServer') ? 'activation'
      : stack.includes('readPendingQueueV2ActivationCandidateFromServer') ? 'activation-candidate'
      : stack.includes('listPendingQueueV2ResetStartDemands') ? 'reset'
      : custody && push ? 'custody-push'
      : custody && stack.includes('sessionProviderInputConsumer.ts') ? 'custody-preclaim'
      : stack.includes('snapshotSync.ts') && stack.includes('runHostSessionRuntime.ts') && stack.includes('workflowOriginInput.ts') ? 'workflow-origin'
      : stack.includes('loadCommittedTranscriptLocalIdBaseline') && stack.includes('committedTranscriptLocalIdBaseline.ts')
        && stack.includes('sessionClient.ts') ? 'cold-host-transcript-baseline'
      : stack.includes('sessionMessageCatchUp.ts') ? 'host-transcript-catch-up'
      : exactOwner ? exactOwner
      : stack.includes('activatePendingInactiveSession.ts') ? 'activation-session-detail:unlocated'
      : stack.includes('registerAcceptedSessionWorkspace.ts') ? 'project-registration'
      : stack.includes('memoryIndexer.ts') ? 'memory' : 'unknown';
    return callers.run({ owner, push }, () => original.call(this, config, ...args));
  };
  subscribe('http.client.request.created', ({ request }) => {
    const context = callers.getStore();
    if (!context || request.method !== 'GET') return;
    const at = order();
    const start = () => {
      const port = request.socket?.localPort;
      if (port) record({ kind: 'get', owner: context.owner, at, port, path: request.path,
        ...(context.owner === 'custody-push' ? { pendingPush: context.push } : {}) });
    };
    if (request.socket?.localPort) start();
    else request.once('socket', (socket) => {
      if (socket.localPort) start();
      else socket.once('connect', start);
    });
  });
  // The check which Home answers opens a connection of its own, so its request is matched by that connection's port.
  const identityChecks = new WeakMap();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (...args) => {
    const isIdentityCheck = String(args[0]).endsWith('/v1/features')
      && cliFrames().some(frame => frame.startsWith('api/connection/createLoopbackReadinessProbe.ts'));
    return isIdentityCheck ? callers.run({ owner: 'home-identity-check' }, () => originalFetch(...args)) : originalFetch(...args);
  };
  subscribe('undici:request:create', ({ request }) => {
    if (callers.getStore()?.owner === 'home-identity-check') identityChecks.set(request, order());
  });
  subscribe('undici:client:sendHeaders', ({ request, socket }) => {
    const at = identityChecks.get(request);
    if (at !== undefined) record({ kind: 'get', owner: 'home-identity-check', at, port: socket.localPort, path: request.path });
  });
  const batches = new WeakMap();
  subscribe('undici:request:create', ({ request }) => {
    if (request.method === 'POST' && request.path === '/memory/session-committed-rows' && /^http:\/\/127\.0\.0\.1:/u.test(request.origin)) {
      batches.set(request, { at: order(), chunks: [], bytes: 0 });
    }
  });
  subscribe('undici:request:bodyChunkSent', ({ request, chunk }) => {
    const batch = batches.get(request);
    if (!batch) return;
    batch.bytes += chunk.byteLength;
    if (batch.bytes > 256 * 1024) batches.delete(request);
    else batch.chunks.push(Buffer.from(chunk));
  });
  subscribe('undici:request:bodySent', ({ request }) => {
    const batch = batches.get(request);
    if (!batch) return;
    batches.delete(request);
    try {
      const { sessionId, rows } = JSON.parse(Buffer.concat(batch.chunks).toString('utf8'));
      if (typeof sessionId !== 'string' || !Array.isArray(rows)) return;
      const seqs = rows.map(row => row?.seq).filter(seq => Number.isSafeInteger(seq) && seq > 0);
      if (seqs.length) record({ kind: 'memory-local-post', at: batch.at, sessionId, seqs });
    } catch { /* incomplete or unsupported body cannot prove an exception */ }
  });
  if (process.argv.includes('background-service-worker')) {
    const { createBackgroundServiceProcessFrameDecoder } = await import(
      '../../../../../apps/cli/src/plugins/runtime/lifecycle/contributions/backgroundServiceProcessProtocol.ts'
    );
    const incoming = createBackgroundServiceProcessFrameDecoder();
    const outgoing = createBackgroundServiceProcessFrameDecoder();
    const field = (value, name) => value?.t === 'object' && Array.isArray(value.entries)
      ? value.entries.find(([key]) => key === name)?.[1] : undefined;
    let inventoryMethod;
    const completeFrames = (decoder, chunk) => {
      if (!Buffer.isBuffer(chunk)) return [];
      try { return decoder.push(chunk); } catch { return []; }
    };
    const write = process.stdout.write;
    process.stdout.write = function (chunk, ...args) {
      if (Buffer.isBuffer(chunk)) {
        for (const frame of completeFrames(outgoing, chunk)) {
          const message = frame?.kind === 'services' ? frame.message : undefined;
          const exported = message?.kind === 'call' && message.args?.t === 'array'
            ? field(message.args.items[0], 'inventory') : undefined;
          if (exported?.t === 'function') inventoryMethod = exported.id;
        }
      }
      return write.call(this, chunk, ...args);
    };
    const emit = process.stdin.emit;
    process.stdin.emit = function (event, ...args) {
      if (event === 'data' && Buffer.isBuffer(args[0])) {
        for (const frame of completeFrames(incoming, args[0])) {
          const message = frame?.kind === 'services' ? frame.message : undefined;
          const observations = inventoryMethod && message?.kind === 'call' && message.method === inventoryMethod
            && message.args?.t === 'array' ? message.args.items[1] : undefined;
          if (observations?.t !== 'array') continue;
          for (const observation of observations.items) {
            const sessionId = field(observation, 'sessionId');
            const seq = field(field(observation, 'eligibility'), 'observedSeq');
            const rows = field(observation, 'committedRows');
            if (typeof sessionId !== 'string' || !Number.isSafeInteger(seq) || seq <= 0) continue;
            const hasLocalRow = rows?.t === 'array' && rows.items.some(row => field(row, 'seq') === seq);
            record({ kind: 'memory-wake', at: order(), sessionId, seq, hasLocalRow });
          }
        }
      }
      return emit.call(this, event, ...args);
    };
  }
}
