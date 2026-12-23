// @happier-test-preparation source
import { HOST_MEMORY_EMERGENCY_KIB } from '../proc/admission_memory.mjs';
import { exactPlacementVersion } from './controller_coalescing.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { on, once } from 'node:events';
import { appendFileSync, existsSync, readFileSync, watch } from 'node:fs';
import { mkdir, readFile, readlink, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { writeFakeBin } from '../../testkit/core/fake_bin_harness.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { resolveRemoteStackStorageDir } from './stack_paths.mjs';

const repoRoot = resolve(import.meta.dirname, '../../../../..');
const owner = join(import.meta.dirname, 'controller_coalescing.mjs');

async function exactSocketPeer(t) {
  const fixture = await createTempFixture(t, { prefix: 'exact-ack-custody-' });
  const { controllerAddress } = await import('./controller_coalescing.mjs');
  const socketPath = controllerAddress(fixture.root, { exact: true });
  await mkdir(dirname(socketPath), { recursive: true, mode: 0o700 });

  // Only the Unix peer is substituted. Run the actual live submitter through
  // acceptance, transport loss, and reattachment on the same socket path.
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
  });
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  const peers = on(server, 'connection', { signal: t.signal });
  server.listen(socketPath);
  await once(server, 'listening', { signal: t.signal });
  const nextPeer = async () => {
    const { value: [socket] } = await peers.next();
    const lines = createInterface({ input: socket, signal: t.signal })[Symbol.asyncIterator]();
    const next = async () => {
      const { value, done } = await lines.next();
      assert.equal(done, false, 'the submitter closed before sending the expected frame');
      return JSON.parse(value);
    };
    const publish = frame => socket.write(`${JSON.stringify(frame)}\n`);
    return { socket, next, publish, request: (await next()).exact };
  };
  return { repo: fixture.root, nextPeer, close: () => peers.return() };
}

test('a managed exact service waits without Node and reconnects before grant with the same arrival', {
  skip: process.platform !== 'linux' || !existsSync('/usr/bin/python3'),
}, async t => {
  const { repo, nextPeer } = await exactSocketPeer(t);
  for (const mode of ['disconnect', 'old', 'cancel', 'no-python', 'direct']) {
    const id = randomUUID();
    const frame = join(repo, 'submission.json');
    const arrivedAt = 1700000000000;
    const focusedWorktree = mode === 'direct' || mode === 'no-python';
    const auditStackDir = join(repo, mode);
    await writeFile(frame, JSON.stringify({
      id, arrivedAt, submittedAt: Date.now(),
      ...(focusedWorktree && { auditStackDir, route: 'routed-focused', submittedTick: Number(process.hrtime.bigint() / 1_000_000n) }),
      request: { resourceClass: 'focused-validation', command: ['private-input'.repeat(16000)], focusedWorktree },
      selection: { repo, workers: [{ name: 'worker' }] },
      phaseRequests: { GREEN: focusedWorktree ? { focusedWorktree: true } : {} },
    }), { mode: 0o600 });
    const child = spawn(process.execPath, [join(repoRoot, 'scripts/testing/lib/exactTreeSubmit.mjs'), '--submit', frame], {
      env: { ...process.env, HAPPIER_EXACT_TREE_SERVICE: '1', PATH: mode === 'no-python' ? repo : '/usr/bin' },
    });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
    const closed = once(child, 'close');
    let output = '';
    const pending = Promise.withResolvers();
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => {
      output += data;
      if (output.includes('phase=GREEN pending')) pending.resolve();
    });
    const beforeExit = event => Promise.race([event, closed.then(() => assert.fail(output))]);
    let peer = await beforeExit(nextPeer());
    peer.publish({ state: 'pending' });
    await beforeExit(pending.promise);
    assert.equal(existsSync(frame), false);
    assert.equal(JSON.stringify(peer.request).includes('private-input'), false);
    assert.equal(peer.request.arrivedAt, arrivedAt);
    assert.equal(peer.request.admission.focusedWorktree, focusedWorktree ? true : undefined);
    if (mode === 'direct') assert.equal(peer.request.parked, true);
    const exe = await readlink(`/proc/${child.pid}/exe`);
    assert.equal(exe === process.execPath, mode === 'no-python', mode);
    if (mode === 'cancel') {
      const ended = once(peer.socket, 'end');
      child.kill('SIGTERM');
      await ended;
      assert.deepEqual(await closed, [130, null], output);
      assert.match(output, /result=cancelled/u);
    } else {
      if (mode === 'disconnect') {
        peer.socket.destroy();
        peer = await beforeExit(nextPeer());
        assert.equal(peer.request.id, id);
        assert.equal(peer.request.arrivedAt, arrivedAt);
      }
      const attempt = { attemptId: randomUUID(), worker: 'worker' };
      if (focusedWorktree) assert.equal(peer.request.testStart, true);
      if (mode !== 'direct') {
        peer.publish({ state: 'offer', ...attempt });
        assert.equal((await peer.next()).state, 'accept');
      }
      peer.publish({ state: 'granted', ...attempt, facts: { slotId: 'one', admittedAt: Date.now() } });
      if (focusedWorktree) peer.publish({ state: 'test-start', ...attempt, workerElapsedMs: 200 });
      peer.publish({ state: 'settled', ...attempt, result: { status: 0 } });
      assert.deepEqual(await closed, [0, null], output);
      assert.match(output, /result=0/u);
      if (focusedWorktree) {
        const rows = readFileSync(join(auditStackDir, 'dev-target-command-load-native/provenance.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
        assert.deepEqual(rows.map(row => row.phase), ['grant', 'test-start', 'verdict', 'terminal']);
        assert.equal(rows[1].workerElapsedMs, 200);
      }
    }
    assert.equal(output.match(/settledAt=/gu)?.length, 1, output);
    assert.equal(output.match(/phase=GREEN phaseRequestedAt=/gu)?.length, 1, output);
    assert.doesNotMatch(output, /private-input/u);
  }
});

test('exact request status finds a draining resident after the new resident reports missing', {
  skip: process.platform !== 'linux',
}, async t => {
  const { root } = await createTempFixture(t, { prefix: 'exact-status-' });
  const { controllerAddress } = await import('./controller_coalescing.mjs');
  const address = controllerAddress(root, { exact: true });
  await mkdir(dirname(address), { recursive: true, mode: 0o700 });
  const residents = [
    ...['v9', 'v10', 'v11', 'v12', 'v13', 'v14', 'v15', 'v16', 'v17'].map(version => ({ path: address.replace(/\/v\d+-/u, '/' + version + '-'),
      id: randomUUID(), turn: { phase: 'RED', state: 'pending' } })),
    { path: address, id: randomUUID(), turn: { phase: 'GREEN', state: 'granted' } },
  ];
  for (const { path, id, turn } of residents) {
    const server = createServer(socket => {
      createInterface({ input: socket }).once('line', line => {
        const request = JSON.parse(line);
        const exactRequest = request.status && request.requestId === id ? turn : { state: 'missing' };
        socket.end(JSON.stringify({ status: { exactRequest } }) + '\n');
      });
    });
    t.after(() => server.close());
    server.listen(path);
    await once(server, 'listening', { signal: t.signal });
  }
  for (const { id, turn } of residents) {
    const child = spawn(process.execPath, [owner, '--status', root, '--exact', '--request', id], { signal: t.signal });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    assert.deepEqual(await once(child, 'close'), [0, null]);
    assert.deepEqual(JSON.parse(output), turn);
  }
});

test('a focused pair only offers GREEN with RED when the same grant can judge both', { skip: process.platform !== 'linux' }, async t => {
  const { prepareExactTreeSubmission } = await import('../../../../../scripts/workspaces/commitPackageTypecheck.mjs');
  const { root: repo } = await createTempFixture(t, { prefix: 'exact-pair-offer-' });
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const launcher = join(repo, 'apps/stack/bin/hstack-exec');
  await mkdir(dirname(launcher), { recursive: true });
  await writeFile(launcher, "#!/bin/sh\nfor name in nl3 nl4; do printf '%s\\0' \"$name\" worker /config /home /bin '' '' /repo; done\n", { mode: 0o700 });
  const tree = 'b'.repeat(40);
  const submissionEnv = { ...process.env, HAPPIER_EXEC_CONFIG_PATH: join(repo, 'targets') };
  const red = 'a'.repeat(40);
  const install = { x64: 'same', arm64: 'same' };
  const pair = { green: tree, component: 'apps/ui', preparationComponent: 'apps/ui',
    resourceClass: 'focused-validation-ui', command: ['pnpm', 'exec', 'vitest', 'run', 'one.test.ts'],
    tests: ['one.test.ts'], red, uiPairLayoutChanged: false, focusedTestTrees: [red, tree],
    revisionInstalls: { [red]: install, [tree]: install } };
  const prepare = async (overrides, toolingTree) => (await prepareExactTreeSubmission({
    repo, toolingTree, request: { ...pair, ...overrides }, env: { ...submissionEnv, HAPPIER_COMMIT_TYPECHECK_WORKERS: 'nl3 nl4' },
  })).phaseRequests;
  for (const incompatible of [{ uiPairLayoutChanged: true }, { focusedTestTrees: [red] }, { baseline: { tree } },
    { component: 'apps/cli', preparationComponent: 'apps/cli',
      cliTestPreparations: { [red]: { scope: 'host-native' }, [tree]: { scope: 'host-native' } } },
    { revisionInstalls: { [red]: install, [tree]: { ...install, x64: 'different' } } }]) {
    const offered = await prepare(incompatible);
    assert.deepEqual(Object.keys(offered), ['RED', 'GREEN']);
    assert.equal(offered.RED.pairedTreeId, undefined);
  }
  assert.deepEqual(Object.keys(await prepare({}, '0'.repeat(40))), ['RED', 'GREEN']);
  const offered = await prepare({});
  assert.deepEqual(Object.keys(offered), ['RED', 'GREEN']);
  assert.deepEqual(offered.RED.judgment.treeIds, [red]);
  assert.equal(offered.RED.pairedTreeId, tree);
});

test('a paired grant requires both phase records without scheduling a second turn', {
  timeout: 15000, skip: process.platform !== 'linux',
}, async t => {
  const { runExactSubmission } = await import('../../../../../scripts/testing/lib/exactTreeSubmit.mjs');
  for (const scenario of ['warm-pair', 'cold', 'old-carrier', 'missing', 'setup', 'cancel']) {
    const { repo, nextPeer } = await exactSocketPeer(t);
    const counts = { RED: 0, GREEN: 0 };
    const stop = new AbortController();
    const submission = { id: randomUUID(), arrivedAt: Date.now(), request: { red: 'red', green: 'green',
      resourceClass: 'focused-validation' }, selection: { repo, workers: [{ name: 'worker' }] },
      phaseRequests: { RED: { pairedTreeId: 'green' }, GREEN: {} } };
    const result = runExactSubmission(submission, { signal: AbortSignal.any([t.signal, stop.signal]), counts });
    void result.catch(() => {});
    const { request, publish, next } = await nextPeer();
    assert.equal(request.phase, 'RED');
    const attempt = { attemptId: request.id, worker: 'worker' };
    publish({ ...attempt, state: 'offer' });
    assert.equal((await next()).state, 'accept');
    const combined = scenario !== 'cold' && scenario !== 'old-carrier';
    publish({ ...attempt, state: 'granted', facts: { slotId: 'one', admittedAt: Date.now(),
      ...(scenario === 'old-carrier' ? {} : { paired: combined }) } });
    publish({ ...attempt, stream: 'stdout', data: Buffer.from('[exact-tree] phase-result RED=2\n').toString('base64') });
    assert.equal((await next()).state, 'output-written');
    assert.equal(counts.RED, 2, 'the RED record reaches the caller while the worker still owns the grant');
    if (scenario === 'cancel') {
      stop.abort();
      await assert.rejects(result, { name: 'AbortError' });
      assert.equal(counts.GREEN, undefined);
      continue;
    }
    const emit = async (target, frame, line) => {
      target.publish({ ...frame, stream: 'stdout', data: Buffer.from(line).toString('base64') });
      assert.equal((await target.next()).state, 'output-written');
    };
    if (combined) {
      if (scenario === 'warm-pair') {
        await emit({ publish, next }, attempt, '[exact-tree] phase-res');
        await emit({ publish, next }, attempt, 'ult GREEN=3\n');
      }
      if (scenario === 'setup') {
        await emit({ publish, next }, attempt, '[exact-tree] phase-error GREEN=exact-tree-test-setup-failed\n');
      }
      publish({ ...attempt, state: 'settled', result: { status: Number(scenario === 'setup') } });
    } else {
      publish({ ...attempt, state: 'settled', result: { status: 0 } });
      const green = await nextPeer();
      assert.equal(green.request.phase, 'GREEN');
      const promoted = { attemptId: 'separate-green', worker: 'worker' };
      green.publish({ ...promoted, state: 'offer' });
      assert.equal((await green.next()).state, 'accept');
      green.publish({ ...promoted, state: 'granted', facts: { slotId: 'two', admittedAt: Date.now() } });
      await emit(green, promoted, '[exact-tree] phase-result GREEN=3\n');
      green.publish({ ...promoted, state: 'settled', result: { status: 0 } });
    }
    const settled = combined
      ? await Promise.race([result, nextPeer().then(() => assert.fail('requested another grant'))])
      : await result;
    assert.equal(settled.status, Number(scenario === 'missing' || scenario === 'setup'));
    if (scenario === 'missing') assert.equal(settled.code, 'exact-tree-phase-result-missing');
    if (scenario === 'setup') assert.equal(settled.code, 'exact-tree-test-setup-failed');
    assert.equal(counts.GREEN, ['warm-pair', 'cold', 'old-carrier'].includes(scenario) ? 3 : undefined);
  }
});

test('a granted GREEN refused before tests preserves RED and never reports zero executed cases', {
  timeout: 15000, skip: process.platform !== 'linux',
}, async t => {
  const { repo, nextPeer } = await exactSocketPeer(t);
  const frame = join(repo, 'submission.json');
  const trace = join(repo, 'loaded');
  const preload = join(repo, 'observe-loader.mjs');
  await writeFile(trace, '');
  await writeFile(preload, `import { appendFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
registerHooks({ load(url, context, next) {
  if (url === 'node:child_process' || url === 'node:util'
    || ['admission_client', 'remote_commands', 'exactTreeInput', 'commitPackageTypecheck', 'released_spawn', 'command_resources']
      .some(name => url.endsWith('/' + name + '.mjs'))) {
    appendFileSync(${JSON.stringify(trace)}, url + '\\n');
  }
  return next(url, context);
} });
`);
  await writeFile(frame, JSON.stringify({
    id: 'refused-green', arrivedAt: 1700000000000, submittedAt: Date.now(),
    request: { red: 'red', resourceClass: 'focused-validation' },
    selection: { repo, workers: [{ name: 'worker' }] }, phaseRequests: { RED: {}, GREEN: {} },
  }));
  const child = spawn(process.execPath, ['--import', preload, join(repoRoot, 'scripts/testing/lib/exactTreeSubmit.mjs'), '--submit', frame],
    { signal: t.signal });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output += data; });
  const closed = once(child, 'close');
  void closed.catch(() => {});
  const waiting = await nextPeer();
  assert.equal(waiting.request.arrivedAt, 1700000000000);
  assert.equal(await readFile(trace, 'utf8'), '', 'waiting does not load input preparation, routing or admission tooling');
  waiting.socket.destroy();
  for (const phase of ['RED', 'GREEN']) {
    const { request, publish, next } = await nextPeer();
    assert.equal(request.phase, phase);
    assert.deepEqual(request, { ...waiting.request, phase });
    const attempt = { attemptId: phase, worker: 'worker' };
    publish({ ...attempt, state: 'offer' });
    assert.equal((await next()).state, 'accept');
    publish({ ...attempt, state: 'granted', facts: { slotId: phase, admittedAt: Date.now() } });
    if (phase === 'RED') {
      publish({ ...attempt, stream: 'stdout', data: Buffer.from('[exact-tree] phase-result RED=137\n').toString('base64') });
      assert.equal((await next()).state, 'output-written');
      publish({ ...attempt, state: 'settled', result: { status: 0 } });
    } else {
      publish({ ...attempt, state: 'settled', result: { status: 1, code: 'HSTACK_DISK_UNAVAILABLE' } });
    }
  }
  assert.equal((await closed)[0], 1, output);
  assert.match(output, /result=HSTACK_DISK_UNAVAILABLE/u);
  assert.match(output, /pair verdict=invalid RED=137 GREEN=unknown/u);
});

test('a withdrawn worker cannot acquire a queued exact phase and remaining peers retain its arrival', {
  timeout: 15000, skip: process.platform !== 'linux',
}, async t => {
  const { runExactSubmission } = await import('../../../../../scripts/testing/lib/exactTreeSubmit.mjs');
  const { repo, nextPeer } = await exactSocketPeer(t);
  const launcher = join(repo, 'apps/stack/bin/hstack-exec');
  await mkdir(dirname(launcher), { recursive: true });
  await writeFile(launcher, "#!/bin/sh\nfor name in $(cat targets); do printf '%s\\0' \"$name\" worker /config /home /bin '' '' /repo; done\n", { mode: 0o700 });
  const path = join(repo, 'targets');
  await writeFile(path, 'nl1 nl2');
  const selection = { repo, workers: [{ name: 'nl1' }, { name: 'nl2' }],
    placement: { path, version: exactPlacementVersion(path) } };
  const submission = { selection, request: { queueFirst: true, resourceClass: 'focused-validation' },
    id: 'moving', arrivedAt: 1700000000000, phaseRequests: { GREEN: {} } };
  const result = runExactSubmission(submission, { signal: t.signal });
  const first = await nextPeer();
  await writeFile(path, 'nl2 nl3');
  const accepted = once(first.socket, 'data').then(() => 'accepted withdrawn worker');
  first.publish({ state: 'offer', attemptId: 'old', worker: 'nl1' });
  const second = await Promise.race([nextPeer(), accepted, result]);
  assert.deepEqual(second.request, { ...first.request,
    placement: { ...first.request.placement, version: exactPlacementVersion(path) },
    workers: [{ name: 'nl2', connection: {
    alias: 'worker', config: '/config', cliHomeDir: '/home', remotePath: ['/bin'], executorRepoDir: '/repo',
  } }] });
  second.publish({ state: 'offer', attemptId: 'peer', worker: 'nl2' });
  assert.deepEqual(await second.next(), { state: 'accept', attemptId: 'peer' });
  second.publish({ state: 'retired', attemptId: 'peer' });
  await writeFile(path, 'nl3');
  second.publish({ state: 'offer', attemptId: 'removed', worker: 'nl2' });
  const parked = await Promise.race([nextPeer(), result]);
  assert.deepEqual(parked.request?.workers, [], JSON.stringify(parked.request ?? parked));
  // Only an original pin can resume the request, even if it left before the last one.
  await writeFile(path, 'nl1 nl3');
  parked.publish({ state: 'placement-changed' });
  const resumed = await nextPeer();
  assert.deepEqual(resumed.request.workers.map(w => w.name), ['nl1']);
  assert.equal(resumed.request.arrivedAt, first.request.arrivedAt);
  assert.equal(resumed.request.id, first.request.id);
  resumed.publish({ state: 'offer', attemptId: 'joined', worker: 'nl1' });
  assert.deepEqual(await resumed.next(), { state: 'accept', attemptId: 'joined' });
  resumed.publish({ state: 'granted', attemptId: 'joined', facts: { slotId: 'slot', admittedAt: Date.now() } });
  resumed.publish({ state: 'settled', attemptId: 'joined', result: { status: 0 } });
  assert.deepEqual(await result, { status: 0 });
});

test('pre-grant placement refresh preserves one retry only for stale tooling', {
  timeout: 15000, skip: process.platform !== 'linux',
}, async t => {
  const { takeStaleArrival } = await import('../../../../../scripts/testing/lib/exactTreeInput.mjs');
  const diskFloor = new URL('../../../../../scripts/workspaces/commitGateDiskFloor.mjs', import.meta.url);
  for (const mode of ['stale', 'replacement', 'queue-first', 'broken', 'after-grant']) await t.test(mode, async t => {
    const { repo, nextPeer } = await exactSocketPeer(t);
    const path = join(repo, 'placement.json');
    await writeFile(path, 'old');
    const preload = join(repo, 'load-old-disk-floor.mjs');
    // Load the pre-publication export into the submitter's ESM module cache.
    // In the broken control a fresh process also sees the incompatible source.
    await writeFile(preload, `
      import { registerHooks } from 'node:module';
      const diskFloor = ${JSON.stringify(diskFloor.href)};
      const legacy = registerHooks({ load(url, context, next) {
        return url === diskFloor
          ? { format: 'module', source: 'export const CONTROLLER_DISK_FLOOR_BYTES = 0;', shortCircuit: true }
          : next(url, context);
      } });
      await import(diskFloor);
      if (${mode !== 'broken'}) legacy.deregister();
    `);
    const submittedAt = Date.now();
    const arrivedAt = mode === 'replacement' ? submittedAt - 60_000 : submittedAt;
    const id = randomUUID();
    const frame = join(repo, 'submission.json');
    const staleFrame = join(tmpdir(), `exact-tree-${id}.stale.json`);
    t.after(() => rm(staleFrame, { force: true }));
    const request = { resourceClass: 'focused-validation', green: 'green',
      queueFirst: mode === 'queue-first',
      ...(mode === 'after-grant' && { red: 'red' }) };
    const version = exactPlacementVersion(path);
    await writeFile(frame, JSON.stringify({
      repo, id, submittedAt, arrivedAt, request, phaseRequests: { RED: {}, GREEN: {} },
      selection: { repo, workers: [{ name: 'worker' }], placement: { path, version } },
    }));
    const child = spawn(process.execPath, [
      ...(mode === 'broken' ? [] : ['--import', pathToFileURL(preload).href]),
      join(repoRoot, 'scripts/testing/lib/exactTreeSubmit.mjs'), '--submit', frame,
    ], { signal: t.signal, env: { ...process.env,
      ...(mode === 'broken' && { NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${pathToFileURL(preload).href}`].filter(Boolean).join(' ') }),
    } });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output += data; });
    const closed = once(child, 'close');
    const next = () => Promise.race([nextPeer(), closed.then(() => assert.fail(output))]);
    let peer = await next();
    if (mode === 'after-grant') {
      assert.equal(peer.request.phase, 'RED');
      const attempt = { attemptId: 'old', worker: 'worker' };
      peer.publish({ ...attempt, state: 'offer' });
      assert.equal((await peer.next()).state, 'accept');
      peer.publish({ ...attempt, state: 'granted', facts: { slotId: 'red', admittedAt: Date.now() } });
      peer.publish({ ...attempt, stream: 'stdout', data: Buffer.from('[exact-tree] phase-result RED=1\n').toString('base64') });
      assert.equal((await peer.next()).state, 'output-written');
      peer.publish({ ...attempt, state: 'settled', result: { status: 0 } });
      peer = await next();
    }
    assert.equal(peer.request.phase, 'GREEN');
    assert.equal(peer.request.arrivedAt, arrivedAt);
    await writeFile(path, 'new');
    let acceptedOffer = false;
    peer.socket.on('data', () => { acceptedOffer = true; });
    const disconnected = once(peer.socket, 'close');
    peer.publish({ state: 'offer', attemptId: 'new', worker: 'worker' });
    assert.equal((await closed)[0], 1, output);
    await disconnected;
    assert.equal(acceptedOffer, false, output);
    assert.match(output, /does not provide an export named 'COMMIT_GATE_DISK_LOW'/u);
    if (mode === 'stale' || mode === 'replacement') {
      assert.match(output, /result=stale-launcher/u);
      assert.ok(output.includes(`--retry-stale=${id}`), output);
      assert.throws(() => takeStaleArrival(id, repo, { ...request, green: 'different' }), /identical exact request/u);
      const recoveredArrival = takeStaleArrival(id, repo, request);
      assert.equal(recoveredArrival, arrivedAt);
      assert.throws(() => takeStaleArrival(id, repo, request), { code: 'ENOENT' });
      if (mode === 'replacement') {
        const replacementId = randomUUID();
        const replacementSubmittedAt = Date.now();
        await writeFile(frame, JSON.stringify({
          id: replacementId, submittedAt: replacementSubmittedAt, arrivedAt: recoveredArrival, request,
          selection: { repo, workers: [{ name: 'worker' }] }, phaseRequests: { GREEN: {} },
        }));
        const replacement = spawn(process.execPath, [
          join(repoRoot, 'scripts/testing/lib/exactTreeSubmit.mjs'), '--submit', frame,
        ], { signal: t.signal });
        let replacementOutput = '';
        for (const stream of [replacement.stdout, replacement.stderr]) stream.on('data', data => { replacementOutput += data; });
        const finished = once(replacement, 'close');
        const admitted = await Promise.race([nextPeer(), finished.then(() => assert.fail(replacementOutput))]);
        assert.equal(admitted.request.id, replacementId);
        assert.equal(admitted.request.arrivedAt, arrivedAt);
        assert.ok(replacementSubmittedAt > submittedAt);
        const attempt = { attemptId: 'replacement', worker: 'worker' };
        admitted.publish({ ...attempt, state: 'offer' });
        assert.equal((await admitted.next()).state, 'accept');
        admitted.publish({ ...attempt, state: 'granted', facts: { slotId: 'fresh', admittedAt: Date.now() } });
        admitted.publish({ ...attempt, state: 'settled', result: { status: 0 } });
        assert.deepEqual(await finished, [0, null], replacementOutput);
        assert.ok(replacementOutput.includes(`submittedAt=${replacementSubmittedAt}`), replacementOutput);
      }
    } else {
      if (mode === 'queue-first') assert.match(output, /result=stale-launcher/u);
      else assert.doesNotMatch(output, /stale-launcher/u);
      assert.doesNotMatch(output, /--retry-stale=/u);
      assert.equal(existsSync(staleFrame), false);
    }
  });
});

test('parked Linux workers reoffer the original arrival after atomic placement replacement', {
  timeout: 15000, skip: process.platform !== 'linux',
}, async t => {
  const { runScheduledExactPhase } = await import('./controller_coalescing.mjs');
  const fixture = await createTempFixture(t, { prefix: 'exact-placement-' });
  const path = fixture.path('targets');
  await writeFile(path, 'old');
  const placement = { path, version: exactPlacementVersion(path) };
  const { binDir } = writeFakeBin({ root: fixture.root, name: 'ssh', content: `#!${process.execPath}
const { createInterface } = require('node:readline');
const send = frame => process.stdout.write(JSON.stringify(frame) + '\\n');
send({ kind: 'baseline', capacityWatchId: 'w', capacityWatchSequence: 0, offerVersion: 2 });
createInterface({ input: process.stdin }).on('line', line => {
  const { kind, attemptId, arrivedAt, hostDiskFloorBytes } = JSON.parse(line);
  if (kind !== 'offer') return;
  if (hostDiskFloorBytes === 20) {
    send({ kind: 'settled', attemptId, preGrant: true, status: 75, code: 'HSTACK_DISK_UNAVAILABLE',
      capacityWatchArmed: true, capacityReason: 'disk', capacityWatchSequence: 0 });
  } else send({ kind: 'settled', attemptId, status: arrivedAt === 1700000000000 && hostDiskFloorBytes === 8 ? 0 : 1 });
});
` });
  const oldPath = process.env.PATH;
  process.env.PATH = binDir + ':' + oldPath;
  t.after(() => { process.env.PATH = oldPath; });
  const workers = floor => [{ name: 'nl2', connection: { alias: 'fixture', cliHomeDir: fixture.root,
    executorRepoDir: repoRoot, remotePath: [binDir, '/usr/bin', '/bin'], hostDiskFloorBytes: floor } }];
  const original = workers(20);
  const attached = Promise.withResolvers();
  const withdrawn = Promise.withResolvers();
  let current = original;
  const result = runScheduledExactPhase({ repo: fixture.root, signal: t.signal,
    onPending: attached.resolve,
    request: { id: 'parked', phase: 'GREEN', arrivedAt: 1700000000000, workers: original, placement, admission: {} },
    refreshWorkers: () => {
      const version = exactPlacementVersion(path);
      if (placement.version === version) return current;
      placement.version = version;
      if (readFileSync(path, 'utf8') === 'withdrawn') {
        withdrawn.resolve();
        current = [];
      } else current = workers(8);
      return current;
    },
  });
  void result.catch(() => {});
  await attached.promise;
  // The resident serializes selection per worker. A second offer proves the first retired.
  const witness = runScheduledExactPhase({ repo: fixture.root, signal: t.signal,
    request: { id: 'witness', phase: 'GREEN', arrivedAt: Date.now(), workers: workers(8), admission: {} },
  });
  assert.equal((await witness).status, 1);
  await writeFile(path + '.next', 'withdrawn');
  await rename(path + '.next', path);
  await withdrawn.promise;
  await writeFile(path + '.next', 'new');
  await rename(path + '.next', path);
  assert.equal((await result).status, 0);
});

for (const pin of [undefined, 'nl2']) test(`requalified Linux workers respect ${pin ?? 'automatic'} placement and original arrival`, {
  timeout: 15000, skip: process.platform !== 'linux',
}, async t => {
  const { runExactSubmission } = await import('../../../../../scripts/testing/lib/exactTreeSubmit.mjs');
  const { prepareExactTreeSubmission } = await import('../../../../../scripts/workspaces/commitPackageTypecheck.mjs');
  const { repo, nextPeer } = await exactSocketPeer(t);
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const launcher = join(repo, 'apps/stack/bin/hstack-exec');
  await mkdir(dirname(launcher), { recursive: true });
  await writeFile(launcher, "#!/bin/sh\nfor name in $(cat targets); do printf '%s\\0' \"$name\" worker /config /home /bin '' '' /repo; done\n", { mode: 0o700 });
  const path = join(repo, 'targets');
  await writeFile(path, 'nl2');
  const submission = await prepareExactTreeSubmission({ repo, id: 'returning', arrivedAt: 1700000000000,
    env: { ...process.env, HAPPIER_EXEC_CONFIG_PATH: path, HAPPIER_COMMIT_TYPECHECK_WORKERS: pin },
    request: { component: '.', resourceClass: 'focused-validation', command: ['node', '--test'], tests: [],
      green: 'a'.repeat(40) } });
  const result = runExactSubmission(submission, { signal: t.signal });
  const first = await nextPeer();
  await writeFile(path, 'nl2 windows1-linux mac-host');
  first.publish({ state: 'offer', attemptId: 'original', worker: 'nl2' });
  const second = await nextPeer();
  assert.deepEqual(second.request.workers.map(w => w.name), pin ? ['nl2'] : ['nl2', 'windows1-linux']);
  assert.deepEqual(second.request, { ...first.request, workers: second.request.workers,
    placement: { ...first.request.placement, version: exactPlacementVersion(path) } });
  second.publish({ state: 'offer', attemptId: 'fresh', worker: pin ?? 'windows1-linux' });
  assert.deepEqual(await second.next(), { state: 'accept', attemptId: 'fresh' });
  second.publish({ state: 'settled', attemptId: 'fresh', result: { status: 0 } });
  assert.deepEqual(await result, { status: 0 });
});

test('controller loss requeues an accepted offer before payload delivery at its original position', {
  timeout: 15000, skip: process.platform !== 'linux',
}, async t => {
  const { runScheduledExactPhase } = await import('./controller_coalescing.mjs');
  const controller = await exactSocketPeer(t);
  const { repo, nextPeer } = controller;
  const request = { id: 'phase-changing-worker', phase: 'GREEN', arrivedAt: 1700000000000, queueFirst: true };
  let transfers = 0;
  const submit = input => runScheduledExactPhase({ repo, request: input, signal: t.signal,
    preparePayload: () => { transfers += 1; },
  }).catch(error => ({ thrown: error.message }));
  const attemptedResult = submit(request);
  const attempted = await nextPeer();
  const pendingRequest = { ...request, id: 'ordinary-pending', arrivedAt: request.arrivedAt + 1, queueFirst: false };
  const pendingResult = submit(pendingRequest);
  const pending = await nextPeer();
  assert.deepEqual(attempted.request, request);
  assert.deepEqual(pending.request, pendingRequest);
  attempted.publish({ state: 'pending' });
  pending.publish({ state: 'pending' });
  attempted.publish({ state: 'offer', attemptId: 'attempt-1', worker: 'nl3' });
  assert.deepEqual(await Promise.race([attempted.next(), attemptedResult]), { state: 'accept', attemptId: 'attempt-1' });
  assert.equal(transfers, 0);

  attempted.socket.destroy();
  const retried = await Promise.race([nextPeer(), attemptedResult]);
  assert.deepEqual(retried.request, request);
  retried.socket.end(`${JSON.stringify({ state: 'unavailable', result: { code: 'HSTACK_DISK_UNAVAILABLE' } })}\n`);
  assert.deepEqual(await attemptedResult, { code: 'HSTACK_DISK_UNAVAILABLE' });
  pending.socket.destroy();
  const replacement = await nextPeer();
  assert.deepEqual(replacement.request, pendingRequest);
  replacement.socket.end(`${JSON.stringify({ state: 'unavailable', result: { code: 'HSTACK_DISK_UNAVAILABLE' } })}\n`);
  assert.deepEqual(await pendingResult, { code: 'HSTACK_DISK_UNAVAILABLE' });
  assert.equal(transfers, 0);
  await controller.close();
});

test('an exact submitter reattaches after a retired refusal and transfers only on the next grant', {
  timeout: 15000, skip: process.platform !== 'linux',
}, async t => {
  const { runScheduledExactPhase } = await import('./controller_coalescing.mjs');
  const controller = await exactSocketPeer(t);
  const { repo, nextPeer } = controller;
  const request = { id: 'original-judgment', phase: 'GREEN', arrivedAt: 1700000000000, queueFirst: true };
  const launch = "exec node --test green.test.mjs\n";
  const events = [];
  const grantSeen = Promise.withResolvers();
  const result = runScheduledExactPhase({ repo, request, signal: t.signal,
    onGrant: facts => {
      events.push(['grant', facts]);
      grantSeen.resolve();
    },
    onOutput: ({ stream, data }) => events.push([stream, data]),
    onCleanupError: error => events.push(['cleanup-failed', error.code]),
    preparePayload: ({ attemptId, worker, slotId, admittedAt }) => {
      events.push(['transfer', { attemptId, worker, slotId, admittedAt }]);
      return {
        launch,
        cleanup: outcome => {
          events.push(['cleanup', attemptId, outcome]);
          throw Object.assign(new Error('Fixture release failed'), { code: 'EIO' });
        },
      };
    },
  }).catch(error => ({ thrown: error.message }));
  const beforeTerminal = async (message, pending) => {
    const received = await Promise.race([
      pending.then(value => ({ value })),
      result.then(outcome => ({ outcome })),
    ]);
    assert.ok('value' in received, `${message}: submitter already settled with ${JSON.stringify(received.outcome)}`);
    return received.value;
  };
  const first = await beforeTerminal('Connect to the first controller', nextPeer());
  first.publish({ state: 'offer', attemptId: 'refused-attempt', worker: 'nl3' });
  assert.deepEqual(await beforeTerminal('Acknowledge the first offer', first.next()),
    { state: 'accept', attemptId: 'refused-attempt' });
  first.socket.end(`${JSON.stringify({ state: 'retired', attemptId: 'refused-attempt' })}\n`);
  t.diagnostic('The refusing controller sent the matching retirement as its final frame.');

  const second = await beforeTerminal('Reconnect after the matching retirement', nextPeer());
  assert.deepEqual(second.request, request);
  t.diagnostic('The replacement controller received the original request.');
  second.publish({ state: 'offer', attemptId: 'missing-tools', worker: 'nl3' });
  assert.deepEqual(await beforeTerminal('Acknowledge the incompatible worker offer', second.next()),
    { state: 'accept', attemptId: 'missing-tools' });
  second.publish({ state: 'retired', attemptId: 'missing-tools' });
  second.publish({ state: 'offer', attemptId: 'granted-attempt', worker: 'nl1' });
  assert.deepEqual(await beforeTerminal('Acknowledge the final worker offer', second.next()),
    { state: 'accept', attemptId: 'granted-attempt' });
  assert.deepEqual(events, []);
  const grant = { attemptId: 'granted-attempt', worker: 'nl1', slotId: 'slot-A', admittedAt: 1700000000010 };
  second.publish({ state: 'granted', attemptId: grant.attemptId, facts: { slotId: grant.slotId, admittedAt: grant.admittedAt } });
  await beforeTerminal('Observe the final grant', grantSeen.promise);
  assert.deepEqual(events, [['grant', grant]]);
  t.diagnostic('The submitter observed the final grant.');
  second.publish({ state: 'transfer', attemptId: 'granted-attempt' });
  assert.deepEqual(await beforeTerminal('Return the granted payload', second.next()),
    { state: 'payload-ready', attemptId: 'granted-attempt', launch });
  assert.deepEqual(events, [['grant', grant], ['transfer', grant]]);
  const rawRows = Buffer.from([0x00, 0x7f, 0xff, 0xc3]);
  second.publish({ attemptId: grant.attemptId, stream: 'stdout', data: rawRows.toString('base64') });
  assert.deepEqual(await beforeTerminal('Acknowledge delivered output', second.next()),
    { state: 'output-written', attemptId: grant.attemptId, stream: 'stdout' });
  const failure = { status: 75, worker: 'nl1', code: 'HSTACK_DISK_UNAVAILABLE' };
  second.socket.end(`${JSON.stringify({ state: 'settled', attemptId: 'granted-attempt', result: failure })}\n`);
  assert.deepEqual(await result, failure);
  assert.deepEqual(events[2], ['stdout', rawRows]);
  assert.deepEqual(events.slice(-2), [['cleanup', 'granted-attempt', failure], ['cleanup-failed', 'EIO']]);
  await controller.close();
});

for (const lost of [false, true]) test(lost
  ? 'a disconnected exact submitter retires staging while its stdout cannot drain'
  : 'an active exact submitter aborts and retires staging even without a terminal frame', {
  timeout: 15000, skip: process.platform !== 'linux',
}, async t => {
  const { runScheduledExactPhase } = await import('./controller_coalescing.mjs');
  const controller = await exactSocketPeer(t);
  const stop = new AbortController();
  t.after(() => stop.abort());
  const reason = new Error('Cancel this granted phase');
  const releases = [];
  const attemptId = 'active-attempt';
  const launch = 'exit 23';
  let lifetime;
  const result = runScheduledExactPhase({ repo: controller.repo, signal: stop.signal,
    request: { id: 'active-cancel', phase: 'GREEN', arrivedAt: 1700000000000 },
    preparePayload: ({ signal }) => {
      lifetime = signal;
      return { launch, cleanup: () => { releases.push(attemptId); } };
    },
  }).then(value => value, error => error);
  const peer = await controller.nextPeer();
  peer.publish({ state: 'offer', attemptId, worker: 'nl3' });
  assert.deepEqual(await peer.next(), { state: 'accept', attemptId });
  peer.publish({ state: 'granted', attemptId, facts: { slotId: 'active-slot', admittedAt: 1700000000010 } });
  peer.publish({ state: 'transfer', attemptId });
  assert.deepEqual(await peer.next(), { state: 'payload-ready', attemptId, launch });

  if (lost) {
    const blocked = Promise.withResolvers();
    const write = process.stdout.write;
    let flush;
    t.after(() => flush?.());
    t.mock.method(process.stdout, 'write', function (chunk, ...args) {
      if (!Buffer.isBuffer(chunk) || chunk.toString() !== 'blocked') return write.call(this, chunk, ...args);
      flush = args.find(arg => typeof arg === 'function');
      blocked.resolve();
      return false;
    });
    peer.publish({ attemptId, stream: 'stdout', data: Buffer.from('blocked').toString('base64') });
    await blocked.promise;
    const disconnected = once(lifetime, 'abort', { signal: t.signal });
    peer.socket.destroy();
    await disconnected;
    assert.deepEqual(await result, { worker: 'nl3', code: 'HSTACK_ADMISSION_OUTCOME_UNKNOWN' });
  } else {
    const disconnected = once(peer.socket, 'close', { signal: t.signal });
    stop.abort(reason);
    await disconnected;
    assert.equal(await result, reason);
  }
  assert.deepEqual(releases, [attemptId], 'socket closure must release the granted staging custody');
  await controller.close();
});

test('a broken exact stdout pipe retires staging even when write accepted the chunk', {
  timeout: 15000, skip: process.platform !== 'linux',
}, async t => {
  const controller = await exactSocketPeer(t);
  const attemptId = 'broken-output-attempt';
  const launch = 'exit 23';
  // Use a real child pipe with its reader closed. A Writable above the pipe
  // makes the accepted write and the following OS error distinct events.
  const source = `
import { Writable } from 'node:stream';
const [owner, repo] = process.argv.slice(1);
const { runScheduledExactPhase } = await import(owner);
const pipe = process.stdout;
pipe.on('error', () => {});
const output = new Writable({ highWaterMark: 1024, write(chunk, encoding, done) { pipe.write(chunk, encoding, done); } });
const write = output.write.bind(output);
output.write = (...args) => {
  const accepted = write(...args);
  process.send({ accepted });
  return accepted;
};
Object.defineProperty(process, 'stdout', { value: output });
let releases = 0;
const result = await runScheduledExactPhase({ repo,
  request: { id: 'broken-output', phase: 'GREEN', arrivedAt: 1700000000000 },
  preparePayload: () => ({ launch: 'exit 23', cleanup: () => { releases += 1; } }),
}).catch(error => ({ code: error.code }));
process.send({ code: result.code, releases }, () => process.disconnect());
`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', source,
    new URL('./controller_coalescing.mjs', import.meta.url).href, controller.repo],
  { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  const closed = once(child, 'close');
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    return closed;
  });
  const results = [];
  child.on('message', value => results.push(value));
  let diagnostics = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { diagnostics += chunk; });
  const peer = await controller.nextPeer();
  peer.publish({ state: 'offer', attemptId, worker: 'nl3' });
  assert.deepEqual(await peer.next(), { state: 'accept', attemptId });
  peer.publish({ state: 'granted', attemptId, facts: { slotId: 'broken-output-slot', admittedAt: 1700000000010 } });
  peer.publish({ state: 'transfer', attemptId });
  assert.deepEqual(await peer.next(), { state: 'payload-ready', attemptId, launch });

  const pipeClosed = once(child.stdout, 'close');
  child.stdout.destroy();
  await pipeClosed;
  peer.publish({ attemptId, stream: 'stdout', data: Buffer.from('small output').toString('base64') });
  assert.deepEqual(await closed, [0, null], diagnostics);
  assert.deepEqual(results, [{ accepted: true }, { code: 'EPIPE', releases: 1 }], diagnostics);
  await controller.close();
});

for (const reportsTurn of [true, false]) test(reportsTurn
  ? 'the broker gives ordinary focused work first claim and offers aged work its protected turn'
  : 'a legacy broker still sees protected turns and ordinary focused work before other new validation', {
  timeout: 15000, skip: process.platform !== 'linux',
}, async t => {
  const { runScheduledExactPhase } = await import('./controller_coalescing.mjs');
  const { prepareExactTreeInput } = await import('../../../../../scripts/testing/lib/exactTreeInput.mjs');
  const { projectExactAdmission } = await import('../proc/admission_client.mjs');
  const fixture = await createTempFixture(t, { prefix: 'exact-focused-order-' });
  const component = 'packages/fixture';
  await mkdir(fixture.path(component), { recursive: true });
  await writeFile(fixture.path(component, 'package.json'), '{"name":"fixture"}');
  const selected = ['one.test.ts', 'two.test.ts'];
  for (const file of [...selected, 'server.integration.test.ts']) await writeFile(fixture.path(component, file), '');
  const git = (...args) => execFileSync('git', args, { cwd: fixture.root, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('add', '--', component);
  git('-c', 'user.name=Exact Tree Test', '-c', 'user.email=exact-tree@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Fixture');

  const address = fixture.path('carrier');
  const carrier = createServer();
  carrier.listen(address);
  await once(carrier, 'listening', { signal: t.signal });
  const connected = once(carrier, 'connection', { signal: t.signal });
  t.after(() => carrier.close());
  const { binDir } = writeFakeBin({ root: fixture.root, name: 'ssh', content: `#!${process.execPath}
const { createConnection } = require('node:net');
const socket = createConnection(${JSON.stringify(address)});
process.stdin.pipe(socket);
socket.pipe(process.stdout);
socket.on('error', () => { process.exitCode = 1; });
socket.on('close', () => { process.stdin.unpipe(socket); process.stdin.pause(); });
` });
  const originalPath = process.env.PATH;
  process.env.PATH = `${binDir}:${originalPath}`;
  t.after(() => { process.env.PATH = originalPath; });
  const worker = { name: 'worker', connection: { alias: 'worker', cliHomeDir: fixture.root,
    executorRepoDir: repoRoot, remotePath: [binDir, '/usr/bin', '/bin'] } };
  const arrivals = Date.now();
  const selectedArgs = selected.flatMap(file => ['--test', file]);
  const results = [];
  const transfers = [];
  async function submit(id, arrivedAt, args, { queueFirst = false, focusedWorktree = false } = {}) {
    const request = prepareExactTreeInput(fixture.root, ['--base', 'HEAD', '--component', component, '--red', ...args]);
    const admission = await projectExactAdmission({ repoDir: fixture.root, request, phase: 'RED' });
    const pending = Promise.withResolvers();
    const result = runScheduledExactPhase({ repo: fixture.root, signal: t.signal, onPending: pending.resolve,
      request: { id, phase: 'RED', arrivedAt, queueFirst, workers: [worker],
        admission: { ...admission, ...(focusedWorktree ? { focusedWorktree } : {}) } },
      preparePayload: () => { transfers.push(id); return { launch: 'exit 0' }; },
    });
    void result.catch(() => {});
    results.push(result);
    await Promise.race([pending.promise, result.then(() => assert.fail('settled before the worker became available'))]);
  }
  const suite = arrivals - 3;
  const integration = arrivals - 2;
  const pair = arrivals - 1;
  const first = arrivals;
  const routed = arrivals + 1;
  const laterRouted = arrivals + 2;
  const aged = arrivals - 3_600_000;
  const secondAged = aged + 1;
  await submit('full-suite', suite, ['--', 'pnpm', 'exec', 'vitest', 'run']);
  const [scope] = await connected;
  t.after(() => scope.destroy());
  const messages = createInterface({ input: scope, signal: t.signal })[Symbol.asyncIterator]();
  const send = frame => scope.write(JSON.stringify(frame) + '\n');
  await submit('integration', integration, ['--test', 'server.integration.test.ts']);
  await submit('focused-pair', pair, selectedArgs);
  await submit('first', first, ['--', 'pnpm', 'exec', 'vitest', 'run'], { queueFirst: true });
  await submit('aged', aged, ['--', 'pnpm', 'exec', 'vitest', 'run']);
  await submit('second-aged', secondAged, ['--', 'pnpm', 'exec', 'vitest', 'run']);
  await submit('later-routed', laterRouted, selectedArgs, { focusedWorktree: true });
  await submit('routed', routed, selectedArgs, { focusedWorktree: true });
  send({ kind: 'baseline', offerVersion: 2, capacityWatchId: 'live', capacityWatchSequence: 0,
    ...(reportsTurn && { nextServiceClass: 'focused' }) });

  const offers = [];
  let parked;
  const grants = new Set();
  let settled = 0;
  while (settled < results.length) {
    const { value, done } = await messages.next();
    assert.equal(done, false, 'carrier closed before offering each queued phase');
    const frame = JSON.parse(value);
    const { kind, attemptId, arrivedAt } = frame;
    if (kind === 'payload') {
      assert.ok(grants.delete(attemptId));
      assert.equal(frame.launch, 'exit 0');
      send({ kind: 'settled', attemptId, status: 0 });
      settled++;
      continue;
    }
    if (kind === 'drop-capacity-head') continue;
    assert.equal(kind, 'offer');
    offers.push(arrivedAt);
    if (arrivedAt === pair && !parked) {
      parked = attemptId;
      send({ kind: 'settled', attemptId, status: 75, code: 'HSTACK_MEMORY_BUSY', preGrant: true,
        capacityHeadHeld: true, capacityWatchArmed: true, capacityWatchSequence: 0, capacityReason: 'memory' });
      continue;
    }
    if (arrivedAt === suite) {
      // Another old client rejoins while the broker is offering the focused turn.
      await submit('returning', aged + 2, ['--', 'pnpm', 'exec', 'vitest', 'run']);
      send({ kind: 'edge', capacityWatchId: 'live', capacityWatchSequence: 1,
        capacityReason: 'memory', capacityOfferIds: [parked] });
    }
    send({ kind: 'grant', attemptId, slotId: attemptId, admittedAt: Date.now(),
      ...(reportsTurn && { capacityWatchId: 'live', capacityWatchSequence: offers.length,
        nextServiceClass: arrivedAt === routed || arrivedAt === laterRouted ? 'aged' : 'focused' }) });
    send({ kind: 'transfer', attemptId });
    grants.add(attemptId);
  }
  for (const result of await Promise.all(results)) assert.deepEqual(result, { worker: 'worker', status: 0 });
  assert.deepEqual(transfers.sort(), ['aged', 'first', 'focused-pair', 'full-suite', 'integration', 'later-routed', 'returning', 'routed', 'second-aged']);
  assert.deepEqual(offers, reportsTurn
    ? [first, routed, aged, laterRouted, secondAged, pair, suite, pair, aged + 2, integration]
    : [first, aged, secondAged, routed, laterRouted, pair, suite, pair, aged + 2, integration]);
});

const sourceOffer = { focusedWorktree: true, component: 'apps/cli', focusedSourceRepo: 'store/repo.git',
  revisionInstall: { nodeAbi: '147', x64: 'a'.repeat(64) } };
for (const [scenario, title, className, expectedWorker, admission] of [
  ['handback', 'a pre-test build handback keeps one pending arrival and releases staging before peer execution', 'focused-validation-cli'],
  ['primary', 'ordinary UI waits for its focused primary before looking at a free writer', 'focused-validation-ui', 'primary', { focusedWorktree: true }],
  ['fallback', 'ordinary CLI opens the compatible pool at one minute of original age after a missing publication', 'focused-validation-cli', 'peer', { focusedWorktree: true }],
  ['inactive', 'a worker can still grant while the nominee is waiting for its capacity edge', 'focused-validation'],
  ['reacquire', 'a ready nominee reacquires before a competing disk wake can repeat the offer', 'focused-validation'],
  ['placement', 'a compiler without a checkout write prefers available memory even when the writer is busy', 'compilation-cli', 'primary'],
  ['placement', 'a dependency install needs a free writer even before its byte demand is measured', 'dependency-install', 'peer'],
  ['placement', 'an installed QA browser does not need the free checkout writer', 'qa-browser', 'primary'],
  ['placement', 'an older offer without a resource class still prefers a free writer', undefined, 'peer'],
  ['placement', 'a held writer cannot win an exact checkout on a class-default memory estimate', 'focused-validation-ui', 'peer'],
  ['placement', 'an ordinary CLI checkout still needs a free writer', 'focused-validation-cli', 'peer',
    { focusedWorktree: true, component: 'apps/cli' }],
  ['placement', 'a source-only CLI checkout can try a roomier worker with a busy writer', 'focused-validation-cli', 'primary', sourceOffer],
  ['placement', 'a declared validation class keeps writer precedence for CLI source tests', 'validation', 'peer', sourceOffer],
  ['cold', 'a source-only CLI checkout falls through to the free writer when reuse is unavailable', 'focused-validation-cli', 'peer', sourceOffer],
  ['offer-audit', 'focused offers audit each worker and cause once without delaying settlement or the next grant', 'focused-validation-cli'],
  ['terminal', 'a terminal watch settles its interrupted offer while a granted sibling keeps the carrier open'],
  ['successor', 'cancelling an exact phase after broker succession drops its adopted turn and leaves a granted sibling running'],
  ['reopen', 'a later exact arrival reopens a retired worker while an older phase waits on a peer'],
]) test(title, {
  timeout: 15000, skip: process.platform !== 'linux',
}, async t => {
  const { runScheduledExactPhase } = await import('./controller_coalescing.mjs');
  const fixture = await createTempFixture(t, { prefix: 'exact-worker-recovery-' });
  const carrierPath = fixture.path('carrier');
  const sockets = new Set();
  const carrier = createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
  });
  const connections = on(carrier, 'connection', { signal: t.signal });
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    carrier.close();
  });
  carrier.listen(carrierPath);
  await once(carrier, 'listening', { signal: t.signal });
  const { binDir } = writeFakeBin({ root: fixture.root, name: 'ssh', content: `#!${process.execPath}
const { createConnection } = require('node:net');
const socket = createConnection(${JSON.stringify(carrierPath)}, () => {
  const name = process.argv.find(arg => ['primary', 'peer', 'third'].includes(arg));
  socket.write(JSON.stringify({ name }) + '\\n');
  process.stdin.pipe(socket);
});
socket.pipe(process.stdout, { end: false });
socket.on('error', () => { process.exitCode = 1; });
socket.on('close', () => { process.stdin.unpipe(socket); process.stdin.pause(); });
` });
  const originalPath = process.env.PATH;
  process.env.PATH = `${binDir}:${originalPath}`;
  t.after(() => { process.env.PATH = originalPath; });

  const endpoint = name => ({ name, connection: { alias: name, cliHomeDir: fixture.root,
    executorRepoDir: repoRoot, remotePath: [binDir, '/usr/bin', '/bin'] } });
  const primary = endpoint('primary');
  const peer = endpoint('peer');
  const status = id => JSON.parse(execFileSync(process.execPath,
    [owner, '--status', fixture.root, '--exact', '--request', id], { encoding: 'utf8' }));
  const transfers = [];
  const submit = (id, arrivedAt, workers, phase = 'GREEN', signal = t.signal) => {
    const result = runScheduledExactPhase({ repo: fixture.root, signal,
      request: { id, phase, arrivedAt, workers, queueFirst: scenario === 'reacquire', admission: { className, ...(id === 'fresh' && admission) } },
      preparePayload: () => { transfers.push(id); return { launch: 'exit 0' }; },
    });
    // The test may fail before it reaches every caller's result.
    void result.catch(() => {});
    return result;
  };
  async function nextCarrier() {
    const { value: [socket] } = await connections.next();
    const lines = createInterface({ input: socket, signal: t.signal })[Symbol.asyncIterator]();
    const next = async () => {
      const { value, done } = await lines.next();
      assert.equal(done, false, 'the scope closed before sending the expected frame');
      return JSON.parse(value);
    };
    return { socket, name: (await next()).name, next,
      send: frame => socket.write(`${JSON.stringify(frame)}\n`) };
  }
  const baseline = (scope, watchId) => scope.send({
    kind: 'baseline', offerVersion: 2, capacityWatchId: watchId, capacityWatchSequence: 0,
  });
  async function offer(scope, arrivedAt, watchId) {
    const event = await scope.next();
    assert.equal(event.kind, 'offer');
    assert.equal(event.capacityWatchId, watchId);
    assert.equal(event.arrivedAt, arrivedAt);
    return event.attemptId;
  }
  const park = (scope, attemptId, capacityHeadHeld = false) => scope.send({ kind: 'settled', attemptId, status: 75,
    code: 'HSTACK_MEMORY_BUSY', preGrant: true, capacityWatchArmed: true, capacityReason: 'memory',
    capacityWatchSequence: 0, capacityHeadHeld });
  const grant = (scope, attemptId) => scope.send({
    kind: 'grant', attemptId, slotId: attemptId, admittedAt: 1700000000100,
  });
  async function transfer(scope, attemptId) {
    scope.send({ kind: 'transfer', attemptId });
    assert.deepEqual(await scope.next(), { kind: 'payload', attemptId, launch: 'exit 0' });
  }

  if (scenario === 'offer-audit') {
    const { runExactSubmission } = await import('../../../../../scripts/testing/lib/exactTreeSubmit.mjs');
    const path = fixture.path('dev-targets.json');
    await writeFile(path, '{}');
    // Hold the real audit file's first append at the filesystem boundary. Report
    // completed appends separately so observing the audit never requires a sleep.
    const log = fixture.path('dev-target-command-load-native/provenance.jsonl');
    const hook = fixture.path('slow-audit.mjs');
    await writeFile(hook, `
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { createConnection } from 'node:net';
import { once } from 'node:events';
const append = fs.appendFile;
let gate;
fs.appendFile = async (path, ...args) => {
  if (path !== ${JSON.stringify(log)}) return append(path, ...args);
  if (!gate) {
    gate = createConnection(${JSON.stringify(carrierPath)});
    gate.write('{"name":"audit"}\\n');
    await once(gate, 'data');
  }
  await append(path, ...args);
  gate.write(JSON.stringify({ target: JSON.parse(args[0]).target }) + '\\n');
};
syncBuiltinESMExports();
`);
    const options = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = [options, '--import=' + pathToFileURL(hook).href].filter(Boolean).join(' ');
    t.after(() => { if (options === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = options; });
    const arrivedAt = Date.now() - 3000;
    const id = randomUUID();
    const result = runExactSubmission({ id, arrivedAt, submittedAt: Date.now(),
      submittedTick: Number(process.hrtime.bigint() / 1_000_000n), route: 'routed-focused', auditStackDir: fixture.root,
      request: { resourceClass: className, focusedWorktree: true },
      phaseRequests: { GREEN: { className, focusedWorktree: true } },
      selection: { repo: fixture.root, workers: [primary, peer], placement: { path, version: exactPlacementVersion(path) } },
    }, { signal: t.signal });
    const [one, two] = await Promise.all([nextCarrier(), nextCarrier()]);
    baseline(one, 'first');
    const initial = await offer(one, arrivedAt, 'first');
    park(one, initial);
    const audit = await nextCarrier();
    assert.equal(audit.name, 'audit');
    one.send({ kind: 'edge', capacityWatchId: 'first', capacityWatchSequence: 1, capacityReason: 'memory' });
    const retry = await offer(one, arrivedAt, 'first');
    park(one, retry);
    one.send({ kind: 'edge', capacityWatchId: 'first', capacityWatchSequence: 2, capacityReason: 'memory' });
    const disk = await offer(one, arrivedAt, 'first');
    one.send({ kind: 'settled', attemptId: disk, status: 75, code: 'HSTACK_DISK_UNAVAILABLE', preGrant: true,
      capacityWatchArmed: true, capacityWatchSequence: 2, capacityReason: 'disk' });
    one.send({ kind: 'edge', capacityWatchId: 'first', capacityWatchSequence: 3, capacityReason: 'disk' });
    park(one, await offer(one, arrivedAt, 'first'));
    one.send({ kind: 'edge', capacityWatchId: 'first', capacityWatchSequence: 4, capacityReason: 'memory' });
    const last = await offer(one, arrivedAt, 'first');
    one.send({ kind: 'settled', attemptId: last, status: 75, code: 'HSTACK_DISK_UNAVAILABLE', preGrant: true });
    baseline(two, 'second');
    const other = await offer(two, arrivedAt, 'second');
    const sibling = submit('sibling', arrivedAt + 1, [primary, peer]);
    park(one, await offer(one, arrivedAt + 1, 'first'));
    two.send({ kind: 'settled', attemptId: other, status: 75, code: 'HSTACK_DISK_UNAVAILABLE', preGrant: true });
    t.diagnostic('Audit append blocked, sibling queued, final refusal sent.');
    assert.equal((await result).code, 'HSTACK_DISK_UNAVAILABLE');
    assert.equal((await two.next()).kind, 'drop-capacity-head');
    const next = await offer(two, arrivedAt + 1, 'second');
    grant(two, next);
    await transfer(two, next);
    two.send({ kind: 'settled', attemptId: next, status: 0 });
    assert.equal((await sibling).status, 0);
    audit.send({ release: true });
    // The final worker's distinct result marks the end of the ordered audit writes.
    while ((await audit.next()).target !== two.name) {}
    const rows = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(rows.map(row => [row.target, row.result, row.capacityReason]), [
      [one.name, 'HSTACK_MEMORY_BUSY', 'memory'],
      [one.name, 'HSTACK_DISK_UNAVAILABLE', 'disk'],
      [one.name, 'HSTACK_DISK_UNAVAILABLE', undefined], [two.name, 'HSTACK_DISK_UNAVAILABLE', undefined],
    ]);
    for (const row of rows) {
      assert.equal(row.executionId, id);
      assert.equal(row.arrivedAt, arrivedAt);
      assert.equal(row.phase, 'offer-refused');
      assert.equal(row.className, className);
      assert.ok(row.elapsedMs >= 3000);
    }
    return;
  }
  const missing = status('older');
  const cancelOlder = new AbortController();
  const pool = scenario === 'reacquire' ? [primary, peer, endpoint('third')] : [primary, peer];
  const original = submit('older', 1700000000000, pool, 'RED', AbortSignal.any([t.signal, cancelOlder.signal]));
  const scopes = await Promise.all(pool.map(() => nextCarrier()));
  const first = scopes.find(scope => scope.name === 'primary');
  const alternate = scopes.find(scope => scope.name === 'peer');
  assert.ok(first && alternate);
  if (scenario === 'handback') {
    for (const scope of scopes) {
      baseline(scope, scope.name);
      park(scope, await offer(scope, 1700000000000, scope.name));
    }
    primary.connection.focusedPrimaryRepo = 'store/repo.git';
    const arrivedAt = Date.now();
    const events = [];
    const judgment = { treeIds: ['a'.repeat(40)], commandDigest: 'b'.repeat(64) };
    const result = runScheduledExactPhase({ repo: fixture.root, signal: t.signal,
      request: { id: 'handback', phase: 'GREEN', arrivedAt, workers: pool, admission: { className, ...sourceOffer, judgment } },
      refreshWorkers: async () => pool,
      onPending: () => events.push('pending'),
      onGrant: ({ worker }) => events.push('grant-' + worker),
      onTestStart: () => events.push('start'),
      onNeedsBuild: ({ worker }) => events.push('build-' + worker),
      preparePayload: ({ worker }) => ({ launch: 'exit 0', cleanup: () => events.push('released-' + worker) }),
    });
    void result.catch(() => {});
    const primaryOffer = await first.next();
    assert.equal(primaryOffer.admission.focusedSourceRepo, sourceOffer.focusedSourceRepo);
    assert.equal(primaryOffer.admission.requiredFocusedSourceRepo, 'store/repo.git');
    const firstOffer = primaryOffer.attemptId;
    grant(first, firstOffer);
    await transfer(first, firstOffer);
    first.send({ kind: 'settled', attemptId: firstOffer, status: 80, code: 'HSTACK_FOCUSED_NEEDS_BUILD' });
    const second = await Promise.race([alternate.next(), result]);
    assert.equal(second.kind, 'offer', JSON.stringify(second));
    assert.equal(second.arrivedAt, arrivedAt);
    assert.equal(second.capacityHeadId, 'handback:GREEN');
    assert.equal(second.admission.requiredFocusedSourceRepo, undefined);
    assert.equal(second.admission.focusedSourceRepo, undefined);
    assert.deepEqual(second.admission.revisionInstall, sourceOffer.revisionInstall);
    assert.deepEqual(second.admission.judgment, judgment);
    alternate.send({ kind: 'settled', attemptId: second.attemptId, status: 75, code: 'HSTACK_DISK_UNAVAILABLE',
      preGrant: true, capacityWatchArmed: true, capacityReason: 'disk', capacityWatchSequence: 0 });
    alternate.send({ kind: 'edge', capacityWatchId: alternate.name, capacityWatchSequence: 1, capacityReason: 'disk' });
    const retry = await alternate.next();
    assert.equal(retry.arrivedAt, arrivedAt);
    assert.deepEqual(retry.admission, second.admission);
    grant(alternate, retry.attemptId);
    await transfer(alternate, retry.attemptId);
    alternate.send({ kind: 'test-start', attemptId: retry.attemptId, workerElapsedMs: 1 });
    alternate.send({ kind: 'settled', attemptId: retry.attemptId, status: 81 });
    assert.deepEqual(await result, { worker: 'peer', status: 81 });
    assert.deepEqual(events, ['pending', 'grant-primary', 'released-primary', 'build-primary', 'grant-peer', 'start', 'released-peer']);
    // A prior preparation refusal can only advise this same tree and selector.
    for (const scope of scopes) scope.pending = scope.next();
    for (const [id, input, expected] of [
      ['identical', judgment, 'peer'],
      ['changed-import', { ...judgment, treeIds: ['c'.repeat(40)] }, 'primary'],
      ['different-test', { ...judgment, commandDigest: 'd'.repeat(64) }, 'primary'],
    ]) {
      const probe = runScheduledExactPhase({ repo: fixture.root, signal: t.signal,
        request: { id, phase: 'GREEN', arrivedAt, workers: pool, admission: { className, ...sourceOffer, judgment: input } },
        preparePayload: () => ({ launch: 'exit 0' }),
      });
      void probe.catch(() => {});
      const winner = await Promise.race(scopes.map(async scope => {
        const attempt = await scope.pending;
        return { scope, attempt };
      }));
      assert.equal(winner.scope.name, expected);
      assert.equal(winner.attempt.admission.focusedSourceRepo, expected === 'peer' ? undefined : sourceOffer.focusedSourceRepo);
      assert.deepEqual(winner.attempt.admission.revisionInstall, sourceOffer.revisionInstall);
      assert.deepEqual(winner.attempt.admission.judgment, input);
      grant(winner.scope, winner.attempt.attemptId);
      await transfer(winner.scope, winner.attempt.attemptId);
      winner.scope.pending = winner.scope.next();
      winner.scope.send({ kind: 'settled', attemptId: winner.attempt.attemptId, status: 0 });
      assert.equal((await probe).status, 0);
    }
    for (const scope of scopes) void scope.pending.catch(() => {});
    cancelOlder.abort();
    await assert.rejects(original, { name: 'AbortError' });
    return;
  }
  if (scenario === 'reacquire' || scenario === 'inactive') {
    // While the nominee waits for memory, another worker can try this phase.
    const third = scopes.find(scope => scope.name === 'third');
    const start = (scope, gib) => scope.send({ kind: 'baseline', offerVersion: 2,
      capacityWatchId: scope.name, capacityWatchSequence: 0,
      placement: { writerBusy: false, unreservedMemoryKiB: gib * 1024 * 1024 } });
    start(alternate, 8);
    const retained = await offer(alternate, 1700000000000, alternate.name);
    park(alternate, retained, true);
    const refuseDisk = (scope, attemptId) => scope.send({ kind: 'settled', attemptId, status: 75,
      code: 'HSTACK_DISK_UNAVAILABLE', preGrant: true, capacityWatchArmed: true,
      capacityWatchSequence: 0, capacityReason: 'disk' });
    start(first, 24);
    const roomier = await offer(first, 1700000000000, first.name);
    if (scenario === 'inactive') {
      grant(first, roomier);
      assert.deepEqual(await alternate.next(), { kind: 'drop-capacity-head',
        capacityWatchId: alternate.name, capacityHeadId: 'older:RED' });
      await transfer(first, roomier);
      first.send({ kind: 'settled', attemptId: roomier, status: 0 });
      assert.deepEqual(await original, { worker: 'primary', status: 0 });
      assert.deepEqual(transfers, ['older']);
      return;
    }
    refuseDisk(first, roomier);
    start(third, 16);
    const retiring = await offer(third, 1700000000000, third.name);

    // Earlier arrivals prove both edges have crossed the carriers before
    // the third refusal settles. No offer can duplicate the in-flight phase.
    for (const [scope, target, reason, id] of [[first, primary, 'disk', roomier], [alternate, peer, 'memory', retained]]) {
      scope.send({ kind: 'edge', capacityWatchId: scope.name, capacityWatchSequence: 1,
        capacityReason: reason, capacityOfferIds: [id] });
      const sibling = submit(scope.name, 1699999999999, [target]);
      const siblingAttempt = await offer(scope, 1699999999999, scope.name);
      grant(scope, siblingAttempt);
      await transfer(scope, siblingAttempt);
      scope.send({ kind: 'settled', attemptId: siblingAttempt, status: 0 });
      assert.deepEqual(await sibling, { worker: scope.name, status: 0 });
    }
    refuseDisk(third, retiring);
    const { scope, frame } = await Promise.race(scopes.map(async scope => ({ scope, frame: await scope.next() })));
    assert.equal(scope.name, 'peer');
    assert.equal(frame.capacityHeadId, 'older:RED');
    grant(scope, frame.attemptId);
    await transfer(scope, frame.attemptId);
    scope.send({ kind: 'settled', attemptId: frame.attemptId, status: 0 });
    assert.deepEqual(await original, { worker: 'peer', status: 0 });
    assert.deepEqual(transfers, ['primary', 'peer', 'older']);
    return;
  }
  if (['placement', 'cold', 'primary', 'fallback'].includes(scenario)) {
    // Only the peer can write a checkout. It can fit the measured UI case
    // below the cold default, but the other payloads need primary's memory.
    for (const [scope, writerBusy] of [[first, true], [alternate, false]]) {
      scope.send({ kind: 'baseline', offerVersion: 2, capacityWatchId: scope.name, capacityWatchSequence: 0,
        placement: { writerBusy, unreservedMemoryKiB: (writerBusy ? 24 : 2) * 1024 * 1024 } });
      park(scope, await offer(scope, 1700000000000, scope.name));
    }
    // A settled peer-only offer proves its previous refusal has retired.
    // Until then the controller legitimately sees only primary as selectable.
    const barrier = submit('peer-only', 1700000000001, [peer]);
    const peerAttempt = await offer(alternate, 1700000000001, alternate.name);
    grant(alternate, peerAttempt);
    await transfer(alternate, peerAttempt);
    alternate.send({ kind: 'settled', attemptId: peerAttempt, status: 0 });
    assert.deepEqual(await barrier, { worker: 'peer', status: 0 });
    const now = Date.now() - (scenario === 'fallback' ? 58_000 : 0);
    if (scenario === 'primary' || scenario === 'fallback') primary.connection.focusedPrimaryRepo = 'store/repo.git';
    const fresh = submit('fresh', now, ['primary', 'fallback'].includes(scenario) ? [peer, primary] : [primary, peer]);
    const nextOffer = async scope => ({ scope, frame: await scope.next() });
    const peerOffer = nextOffer(alternate);
    let { scope, frame } = await Promise.race([nextOffer(first), peerOffer]);
    if (scenario === 'primary') {
      assert.equal(scope.name, 'primary');
      scope.send({ kind: 'settled', attemptId: frame.attemptId, status: 75,
        code: 'HSTACK_FOCUSED_CHECKOUT_UNAVAILABLE', preGrant: true, capacityWatchArmed: true,
        capacityReason: 'checkout', capacityWatchSequence: 0 });
      scope.send({ kind: 'edge', capacityWatchId: scope.name, capacityWatchSequence: 1, capacityReason: 'checkout' });
      ({ scope, frame } = await Promise.race([nextOffer(first), peerOffer]));
      assert.equal(frame.arrivedAt, now);
      assert.deepEqual(transfers, ['peer-only']);
    }
    if (scenario === 'cold' || scenario === 'fallback') {
      assert.equal(scope.name, 'primary');
      if (scenario === 'fallback') {
        assert.equal(frame.admission.requiredFocusedSourceRepo, 'store/repo.git');
        scope.send({ kind: 'settled', attemptId: frame.attemptId, status: 75,
          code: 'HSTACK_REVISION_INSTALL_UNAVAILABLE', preGrant: true });
      } else scope.send({ kind: 'settled', attemptId: frame.attemptId, status: 75, code: 'HSTACK_DISK_UNAVAILABLE',
        preGrant: true, capacityWatchArmed: true, capacityReason: 'disk', capacityWatchSequence: 0, capacityHeadHeld: true });
      assert.deepEqual(transfers, ['peer-only']);
      ({ scope, frame } = await peerOffer);
      assert.equal(frame.arrivedAt, now);
      if (scenario === 'fallback') assert.ok(Date.now() - now >= 60_000);
    }
    assert.equal(scope.name, expectedWorker);
    assert.equal(frame.admission.requiredFocusedSourceRepo, scenario === 'primary' ? 'store/repo.git' : undefined);
    assert.equal(frame.kind, 'offer');
    grant(scope, frame.attemptId);
    await transfer(scope, frame.attemptId);
    scope.send({ kind: 'settled', attemptId: frame.attemptId, status: 0 });
    assert.deepEqual(await fresh, { worker: expectedWorker, status: 0 });
    assert.deepEqual(transfers, ['peer-only', 'fresh']);
    for (const s of scopes) s.send({ kind: 'unknown', terminal: true, code: 'fixture-ended-at-offer' });
    await original;
    return;
  }
  const terminalWatch = scenario === 'terminal';
  const successorWatch = scenario === 'successor';
  baseline(first, 'expired-watch');
  park(first, await offer(first, 1700000000000, 'expired-watch'), terminalWatch || successorWatch);
  baseline(alternate, 'peer-watch');
  const parkedPeer = await offer(alternate, 1700000000000, 'peer-watch');
  park(alternate, parkedPeer);

  const pinned = submit('pinned-before-loss', 1700000000001, [primary]);
  park(first, await offer(first, 1700000000001, 'expired-watch'));
  const admitted = submit('admitted-before-loss', 1700000000002, [primary]);
  const admittedAttempt = await offer(first, 1700000000002, 'expired-watch');
  const offered = status('admitted-before-loss');
  grant(first, admittedAttempt);
  await transfer(first, admittedAttempt);
  const granted = status('admitted-before-loss');
  const queued = status('older');

  if (successorWatch) {
    first.send({ kind: 'unknown', code: 'worker-admission-broker-disconnected' });
    baseline(first, 'successor-watch');
    const adopted = await first.next();
    assert.equal(adopted.kind, 'offer');
    assert.equal(adopted.arrivedAt, 1700000000000);
    assert.equal(adopted.capacityHeadId, 'older:RED');
    park(first, adopted.attemptId, true);
    // The following offer confirms the adopted waiter is parked again.
    park(first, await offer(first, 1700000000001, 'successor-watch'));

    const cancelled = new Error('Cancel the original exact request');
    cancelOlder.abort(cancelled);
    await assert.rejects(original, error => error === cancelled);
    assert.deepEqual(await first.next(), { kind: 'drop-capacity-head',
      capacityWatchId: 'successor-watch', capacityHeadId: 'older:RED' });
    assert.deepEqual(status('older'), { state: 'missing' });
    assert.deepEqual(status('admitted-before-loss'), granted);
    first.send({ kind: 'settled', attemptId: admittedAttempt, status: 0 });
    assert.deepEqual(await admitted, { worker: 'primary', status: 0 });
    first.send({ kind: 'unknown', terminal: true, code: 'fixture-ended-at-offer' });
    assert.deepEqual(await pinned, { worker: 'primary', code: 'fixture-ended-at-offer' });
    assert.deepEqual(transfers, ['admitted-before-loss']);
    return;
  }

  if (terminalWatch) {
    const interrupted = submit('interrupted-offer', 1700000000003, [primary]);
    const interruptedAttempt = await offer(first, 1700000000003, 'expired-watch');
    const code = 'worker-admission-capacity-watch-unsupported';
    // A terminal watch can leave the carrier open while a granted sibling is running.
    first.send({ kind: 'unknown', code, terminal: true });
    assert.deepEqual(await pinned, { worker: 'primary', code });
    first.send({ kind: 'settled', attemptId: interruptedAttempt, status: 75, code: 'HSTACK_ADMISSION_OUTCOME_UNKNOWN' });
    t.diagnostic('Reported the terminal watch and settled the ungranted offer while its granted sibling owns the carrier');
    assert.deepEqual(await interrupted, { worker: 'primary', code });
    assert.deepEqual(status('admitted-before-loss'), granted);
    alternate.send({ kind: 'edge', capacityWatchId: 'peer-watch', capacityWatchSequence: 1,
      capacityReason: 'memory', capacityOfferIds: [parkedPeer] });
    const adopted = await alternate.next();
    assert.equal(adopted.kind, 'offer');
    assert.equal(adopted.arrivedAt, 1700000000000);
    assert.equal(adopted.capacityHeadId, 'older:RED', 'the peer can retain the original turn while the dead watch still drains a grant');
    park(alternate, adopted.attemptId);
  }

  if (!terminalWatch) {
    first.socket.end();
    assert.deepEqual(await admitted, { worker: 'primary', status: 255, code: 'HSTACK_ADMISSION_OUTCOME_UNKNOWN' });
    assert.equal((await pinned).code, 'worker-exact-scope-ended');
  }

  const fresh = submit('fresh', 1700000000004, [primary]);
  const reopened = await Promise.race([nextCarrier(), fresh]);
  assert.equal(reopened.name, 'primary', `the new arrival must open a scope: ${reopened.code ?? reopened.name}`);
  if (terminalWatch) {
    first.send({ kind: 'settled', attemptId: admittedAttempt, status: 0 });
    assert.deepEqual(await admitted, { worker: 'primary', status: 0 });
    first.socket.end();
  }
  const detached = status('admitted-before-loss');
  baseline(reopened, 'recovered-watch');
  const olderAttempt = await offer(reopened, 1700000000000, 'recovered-watch');
  grant(reopened, olderAttempt);
  const freshAttempt = await offer(reopened, 1700000000004, 'recovered-watch');
  await transfer(reopened, olderAttempt);
  reopened.send({ kind: 'settled', attemptId: olderAttempt, status: 0 });
  grant(reopened, freshAttempt);
  await transfer(reopened, freshAttempt);
  reopened.send({ kind: 'settled', attemptId: freshAttempt, status: 0 });
  assert.deepEqual(await original, { worker: 'primary', status: 0 });
  assert.deepEqual(await fresh, { worker: 'primary', status: 0 });
  assert.deepEqual(transfers, ['admitted-before-loss', 'older', 'fresh']);
  assert.deepEqual(queued, { phase: 'RED', state: 'pending' });
  assert.deepEqual(offered, { phase: 'GREEN', state: 'pending' }, 'an offer alone is not a grant');
  assert.deepEqual(granted, { phase: 'GREEN', state: 'granted' });
  assert.deepEqual(detached, { state: 'missing' });
  assert.deepEqual(missing, { state: 'missing' });
});

async function readWireRecords(path) {
  // A read can end inside the next append. Only a newline commits a record.
  const lines = (await readFile(path, 'utf8')).split('\n');
  lines.pop();
  return lines.map(line => JSON.parse(line));
}

test('a live worker trace exposes only complete records and rejects malformed lines', async t => {
  const fixture = await createTempFixture(t, { prefix: 'exact-wire-' });
  const path = fixture.path('wire.jsonl');
  await writeFile(path, '{"kind":"offer"}\n{"kind":"gra');
  assert.deepEqual(await readWireRecords(path), [{ kind: 'offer' }]);
  appendFileSync(path, 'nt"}\n');
  assert.deepEqual(await readWireRecords(path), [{ kind: 'offer' }, { kind: 'grant' }]);
  appendFileSync(path, '{"kind":\n');
  await assert.rejects(readWireRecords(path), SyntaxError);
});

async function exerciseExactWorkerPool(t, {
  outputOnly = false, ioPlacement = false, writerPlacement = false, mixedOffersOnly = false, lostGrantOnly = false, retiredScopeOnly = false,
} = {}) {
  const { buildNativeAdmissionFixtureEnv, installNativeAdmissionFixture } =
    await import('../../testkit/core/native_admission_fixture.mjs');
  const { brokerAddress } = await import('../proc/admission_socket.mjs');
  const { watchAdmissionSamples } = await import('../proc/admission_client.mjs');
  const { inspectDependencyInputs } = await import('../proc/dependency_refresh.mjs');
  const { pathToFileURL } = await import('node:url');
  const fixture = await createTempFixture(t, { prefix: 'exact-scale-' });
  const gates = await createTempFixture(t, { parentDir: '/tmp', prefix: 'exact-gate-' });
  const wireTrace = fixture.path('wire.jsonl');
  const selectorTrace = fixture.path('selectors');
  const endpointTrace = fixture.path('endpoint-queries');
  const dockerTrace = fixture.path('docker-checks');
  const executorConfig = fixture.path('dev-targets.json');
  const lossExecutorConfig = fixture.path('loss', 'dev-targets.json');
  const dockerPayload = 'packages/tests/scripts/run-extended-db-docker.mjs';
  const missingTool = 'happier-exact-fixture-tool-uninstalled';
  const releaseDiskMarker = fixture.path('release-disk');
  const failFirstWatch = fixture.path('fail-first-watch');
  const diskInitiallyRoomy = fixture.path('disk-initially-roomy');
  const payloadRuns = fixture.path('payload-runs');
  const payloadGate = gates.path('g');
  const idleIoSample = fixture.path('idle-io-sample');
  const ioClock = fixture.path('io-clock');
  const burstByte = 0xa5;
  const burstChunkBytes = 64 * 1024;
  const burstChunks = 128;
  const ackHook = fixture.path('hold-caller-ack.mjs');
  const stateDir = fixture.path('state');
  const publicRunner = join(repoRoot, 'scripts/testing/runExactTree.mjs');
  const driver = join(repoRoot, 'apps/stack/scripts/utils/dev_targets/exact_admission_scope.mjs');
  const nativeFixtureModule = join(repoRoot, 'apps/stack/scripts/testkit/core/native_admission_fixture.mjs');
  const gib = 1024 * 1024;
  const blockedWorkerBudgetKiB = 1536 * 1024;
  const totalMemoryKiB = 64 * gib;
  // Keep the worker's shared headroom below a focused turn. Falling
  // samples and a partial recovery must not wake parked offers.
  const focusedTurnFitsKiB = HOST_MEMORY_EMERGENCY_KIB + gib;
  const partiallyRecoveredHostKiB = HOST_MEMORY_EMERGENCY_KIB + 768 * 1024;
  const fallingHostKiB = [512, 256].map(mib => HOST_MEMORY_EMERGENCY_KIB + mib * 1024);
  const count = 100;
  let grantReplyLost = false;
  const arrival = Date.now() - 3_600_000;

  const git = (cwd, ...args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git(fixture.root, 'init', '--quiet');
  const toolingObjects = git(repoRoot, 'rev-parse', '--path-format=absolute', '--git-path', 'objects');
  await writeFile(fixture.path('.git', 'objects', 'info', 'alternates'), toolingObjects + '\n');
  await mkdir(dirname(fixture.path(dockerPayload)), { recursive: true });
  await Promise.all([
    writeFile(wireTrace, ''),
    writeFile(selectorTrace, ''),
    writeFile(endpointTrace, ''),
    writeFile(dockerTrace, ''),
    writeFile(payloadRuns, ''),
    writeFile(fixture.path(dockerPayload), "import '../../../payload.cjs';\n"),
    writeFile(ackHook, `
import { appendFileSync, readFileSync } from 'node:fs';
import { Socket, createConnection } from 'node:net';
if (process.argv[2] === '--serve' && process.argv[1].endsWith('/controller_coalescing.mjs')) {
  if (${ioPlacement}) {
    // Control PSI sample age independently of the time real Git and SSH operations take.
    Object.defineProperty(globalThis.performance, 'now', {
      value: () => Number(readFileSync(${JSON.stringify(ioClock)}, 'utf8')),
    });
  }
  // Observe the actual carrier bytes after the controller's data handlers.
  const emit = Socket.prototype.emit;
  const partial = new WeakMap();
  Socket.prototype.emit = function (event, chunk, ...args) {
    const result = emit.call(this, event, chunk, ...args);
    if (event === 'data' && Buffer.isBuffer(chunk)) {
      const lines = ((partial.get(this) ?? '') + chunk.toString()).split('\\n');
      partial.set(this, lines.pop());
      for (const line of lines) if (line.startsWith('{"kind":"baseline"')) {
        const { capacityWatchId } = JSON.parse(line);
        appendFileSync(${JSON.stringify(wireTrace)}, JSON.stringify({ kind: 'controller-watch-baseline',
          capacityWatchId }) + '\\n');
      }
    }
    return result;
  };
}
if (process.env.EXACT_FIXTURE_HOLD_ACK === '1' && process.argv[2] === '--submit') {
  const write = Socket.prototype.write;
  let held = false;
  Socket.prototype.write = function (chunk, ...args) {
    if (held || typeof chunk !== 'string' || !chunk.startsWith('{"state":"accept"')) {
      return write.call(this, chunk, ...args);
    }
    held = true;
    const control = createConnection(${JSON.stringify(payloadGate)}, () => control.write('hold-ack\\n'));
    control.once('error', () => this.destroy());
    control.once('end', () => { if (!this.destroyed) write.call(this, chunk, ...args); });
    this.once('close', () => control.destroy());
    return true;
  };
}
if (process.env.EXACT_FIXTURE_STALLED_STDOUT === '1' && process.argv[2] === '--submit') {
  const stdout = process.stdout;
  const write = stdout.write;
  let observedFull = false;
  let observedWriteWhileFull = false;
  stdout.write = function (chunk, ...args) {
    const alreadyFull = stdout.writableNeedDrain;
    const writable = write.call(stdout, chunk, ...args);
    if (Buffer.isBuffer(chunk) && chunk.includes(${burstByte})) {
      const { writableLength, writableHighWaterMark } = stdout;
      if (alreadyFull && !observedWriteWhileFull) {
        observedWriteWhileFull = true;
        appendFileSync(${JSON.stringify(wireTrace)}, JSON.stringify({ kind: 'caller-write-while-full',
          writableLength, writableHighWaterMark }) + '\\n');
      }
      if (!writable && !observedFull) {
        observedFull = true;
        appendFileSync(${JSON.stringify(wireTrace)}, JSON.stringify({ kind: 'caller-stdout-full',
          writableLength, writableHighWaterMark }) + '\\n');
      }
    }
    return writable;
  };
}
`),
    writeFile(fixture.path('payload.cjs'), `
const { appendFileSync } = require('node:fs');
const { createConnection } = require('node:net');
const { createInterface } = require('node:readline');
const gate = createConnection(${JSON.stringify(payloadGate)}, () => {
  if (process.argv[2] === '2') appendFileSync(${JSON.stringify(wireTrace)}, JSON.stringify({
    kind: 'admitted-scratch', root: process.env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP, tmpdir: process.env.TMPDIR,
  }) + '\\n');
  appendFileSync(${JSON.stringify(payloadRuns)}, 'GREEN\\n');
  process.stdout.write(Buffer.from([0xff, 0x0a]));
  gate.write(process.argv[2] + '\\n');
});
if (process.argv[3] === 'burst') {
  const input = createInterface({ input: gate });
  input.once('line', line => {
    if (line !== 'write burst') throw new Error('Unexpected burst control');
    const chunk = Buffer.alloc(${burstChunkBytes}, ${burstByte});
    let index = 0;
    const write = () => {
      if (index === ${burstChunks}) {
        process.stdout.write(Buffer.from([0x00, 0xfe, 0x0d, 0x0a]), () => gate.write('burst-written\\n'));
        return;
      }
      chunk.writeUInt32LE(index++, 0);
      process.stdout.write(chunk, write);
    };
    write();
  });
} else gate.resume();
`),
    writeFile(fixture.path('package.json'), '{"name":"exact-scale-fixture","private":true}\n'),
    writeFile(fixture.path('pnpm-lock.yaml'), "lockfileVersion: '9.0'\nimporters:\n  .: {}\n"),
    writeFile(fixture.path('pnpm-workspace.yaml'), 'packages: []\n'),
  ]);
  git(fixture.root, 'add', '--', 'payload.cjs', dockerPayload, 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml');
  git(fixture.root, '-c', 'user.name=Exact Tree Test', '-c', 'user.email=exact-tree@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'Exact scale fixture');

  const payloadSockets = new Set();
  const gate = createServer(socket => {
    payloadSockets.add(socket);
    socket.once('close', () => payloadSockets.delete(socket));
    const messages = createInterface({ input: socket });
    messages.once('line', tag => gate.emit('payload', tag, socket, messages));
  });
  const payloadFor = (id, signal = t.signal) => {
    const waiting = (async () => {
      for await (const [tag, socket, messages] of on(gate, 'payload', { signal })) {
        if (tag === String(id)) return { socket, messages };
      }
    })();
    void waiting.catch(() => {}); // The scenario may fail before joining its gate.
    return waiting;
  };
  t.after(() => {
    for (const socket of payloadSockets) socket.destroy();
    gate.close();
  });
  gate.listen(payloadGate);
  await once(gate, 'listening', { signal: t.signal });

  const setAvailable = (worker, availableMemoryKiB, hostAvailableMemoryKiB = totalMemoryKiB) =>
    worker.native.setMemoryObservation({ availableMemoryKiB, totalMemoryKiB, hostAvailableMemoryKiB });
  const diskBroker = fixture.path('disk-broker.mjs');
  const originalBroker = pathToFileURL(join(repoRoot, 'apps/stack/scripts/utils/proc/admission_broker.mjs')).href;
  const diskBudget = pathToFileURL(join(repoRoot, 'apps/stack/scripts/utils/dev_targets/worker_disk_budget.mjs')).href;
  await writeFile(diskBroker, `
export * from ${JSON.stringify(originalBroker)};
import { createAdmissionBroker as create } from ${JSON.stringify(originalBroker)};
import { inspectWorkerDiskBudget, workerDiskAdditionalBytes } from ${JSON.stringify(diskBudget)};
import { appendFileSync, readFileSync } from 'node:fs';
import { Socket } from 'node:net';

const bytes = workerDiskAdditionalBytes('validation');
function availableReservations() {
  try { return Number(readFileSync(${JSON.stringify(diskInitiallyRoomy)}, 'utf8') || 2); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return 1.5;
  }
}
const inspect = request => inspectWorkerDiskBudget({ ...request,
  commandClass: request.resourceClass === 'gate-entry-loads' ? request.resourceClass : request.className,
  observeFilesystem: () => ({ device: 'fixture-disk', totalBytes: bytes * 20,
    availableBytes: bytes * availableReservations() }) });
export const createAdmissionBroker = options => {
  const write = Socket.prototype.write;
  Socket.prototype.write = function (data, ...args) {
    // At the actual Unix write boundary, before a transport delay or a later
    // serialized status query can affect when the watcher sees this frame.
    if (typeof data === 'string' && data.includes('"capacityChanged":true')) {
      const { capacityReason, capacityWatchSequence } = JSON.parse(data);
      appendFileSync(${JSON.stringify(wireTrace)}, JSON.stringify({ kind: 'broker-wake-emitted',
        root: options.root, capacityReason, capacityWatchSequence }) + '\\n');
    }
    return write.call(this, data, ...args);
  };
  return create({ ...options, admitDisk: inspect, checkDisk: inspect,
    ...(${writerPlacement} ? { readRotationalDisk: () => options.root.endsWith('/nl3-broker') } : {}) });
};
`);
  const { installIdentity } = await inspectDependencyInputs({ installDir: fixture.root });
  const appendWire = facts => appendFileSync(wireTrace, JSON.stringify(facts) + '\n');
  const firstNomination = mixedOffersOnly ? Promise.withResolvers() : undefined;
  const workers = await Promise.all(['nl1', 'nl3'].map(async name => {
    const home = fixture.path('host', name);
    if (writerPlacement) await mkdir(gates.path(name + '-broker'), { mode: 0o700 });
    // The scenario varies memory and disk on a simulated 16-core worker.
    // Real controller load would park UI requests on an unrelated CPU wake.
    const native = await installNativeAdmissionFixture({ root: home, totalCpuCores: 16, hostLoad: 0,
      ...(writerPlacement ? { admissionRoot: gates.path(name + '-broker') } : {}),
      admissionBrokerSourcePath: diskBroker });
    const cliHomeDir = join(home, 'cli');
    const worker = { name, native, home, storage: resolveRemoteStackStorageDir(cliHomeDir) };
    if (name === 'nl1') await setAvailable(worker, blockedWorkerBudgetKiB, partiallyRecoveredHostKiB);
    else await setAvailable(worker, 768 * 1024);
    await native.brokerStatus();
    const address = brokerAddress(native.admissionRoot);
    const proxyAddress = gates.path(name);
    let holdCapacityWake;
    let holdAcquire;
    let capacitySubscriber;
    const proxySockets = new Set();
    const proxy = createServer(front => {
      const back = createConnection(address);
      proxySockets.add(front);
      proxySockets.add(back);
      front.once('close', () => {
        proxySockets.delete(front);
        if (capacitySubscriber === front) {
          capacitySubscriber = undefined;
          holdCapacityWake?.reject(new Error(`The ${name} capacity watch closed before delivering its wake`));
        }
        back.destroy();
      });
      back.once('close', () => {
        proxySockets.delete(back);
        front.end();
      });
      front.on('error', () => back.destroy());
      back.on('error', () => front.destroy());
      let arrivedAt;
      let awaitingCapacityBaseline = false;
      createInterface({ input: front }).on('line', async line => {
        const request = JSON.parse(line);
        if (request.kind === 'watch' && request.capacity) {
          capacitySubscriber = front;
          awaitingCapacityBaseline = true;
          appendWire({ kind: 'broker-watch-connected', worker: name });
        }
        if (request.kind === 'drop-capacity-head') {
          assert.equal(front, capacitySubscriber, 'withdrawal must use the active broker watch');
          appendWire({ kind: 'broker-head-dropped', worker: name, capacityHeadId: request.capacityHeadId });
        }
        if (request.kind === 'acquire' || request.kind === 'watch-memory') {
          const observing = request.kind === 'watch-memory';
          if (observing) assert.equal(front, capacitySubscriber);
          arrivedAt = request.arrivedAt;
          const forwardAcquire = () => {
            assert.ok(back.writable, `expected the held ${name} acquisition socket`);
            appendWire({ kind: observing ? 'broker-memory' : 'broker-acquire', worker: name, arrivedAt, diskScratch: request.diskScratch,
              capacityWatchId: request.capacityWatchId, capacityHeadId: request.capacityHeadId,
              capacityOfferId: request.capacityOfferId });
            // A retained worker ignores the optional offer ID before choosing a wake.
            if (mixedOffersOnly && name === 'nl1' && request.capacityOfferId) {
              delete request.capacityOfferId;
              back.write(JSON.stringify(request) + '\n');
            } else back.write(line + '\n');
            if (name === 'nl1' && arrivedAt === arrival + count + 10 && request.capacityHeadId) firstNomination?.resolve();
          };
          if (holdAcquire?.arrivedAt === arrivedAt) {
            const held = holdAcquire;
            holdAcquire = undefined;
            front.once('close', () => held.reject(new Error(`The held ${name} acquisition closed`)));
            held.resolve(forwardAcquire);
          } else forwardAcquire();
          return;
        } else if (request.kind === 'ready') {
          appendWire({ kind: 'broker-ready', worker: name, arrivedAt });
          if (name === 'nl3' && arrivedAt === arrival + count) await rm(diskInitiallyRoomy, { force: true });
        }
        if (back.writable) back.write(line + '\n');
      });
      createInterface({ input: back }).on('line', async line => {
        const result = JSON.parse(line);
        if (capacitySubscriber === front && awaitingCapacityBaseline) {
          assert.equal(result.kind, 'sample');
          awaitingCapacityBaseline = false;
          // Keep the older protected nomination on nl1 regardless of which
          // carrier starts first. Its nl3 offer still follows the real refusal.
          if (firstNomination && name === 'nl3') await firstNomination.promise;
          appendWire({ kind: 'broker-watch-baseline', worker: name,
            capacityWatchId: result.capacityWatchId, capacityWatchSequence: result.capacityWatchSequence,
            capacityChanged: result.capacityChanged });
          if (mixedOffersOnly && name === 'nl1') {
            delete result.capacityMemorySupported;
            front.write(JSON.stringify(result) + '\n');
            return;
          }
        }
        if (capacitySubscriber === front && (result.capacityChanged || result.retiredOfferSlotId)) {
          appendWire({ kind: 'broker-capacity-event', worker: name, capacityReason: result.capacityReason,
            capacityWatchSequence: result.capacityWatchSequence, retiredOfferSlotId: result.retiredOfferSlotId });
          if (holdCapacityWake?.matches(result)) {
            holdCapacityWake.resolve({ frame: result, deliver: () => front.write(line + '\n') });
            holdCapacityWake = undefined;
            return;
          }
        }
        const loseGrant = !grantReplyLost && name === 'nl3' && arrivedAt === arrival + count + 5 && result.kind === 'admitted';
        grantReplyLost ||= loseGrant;
        if (result.kind === 'admitted') {
          appendWire({ kind: loseGrant ? 'broker-grant-lost' : 'broker-grant', worker: name, arrivedAt, slotId: result.slotId });
        }
        if (loseGrant) {
          front.end();
          back.destroy();
        } else if (front.writable) front.write(line + '\n');
      });
    });
    t.after(() => {
      for (const socket of proxySockets) socket.destroy();
      proxy.close();
    });
    proxy.listen(proxyAddress);
    await once(proxy, 'listening', { signal: t.signal });
    const proxyHook = join(home, 'exact-broker-proxy.mjs');
    const ioSample = name === 'nl3' ? join(home, 'io-sample') : idleIoSample;
    if (ioPlacement && name === 'nl3') await writeFile(ioSample,
      'some avg10=70.05 avg60=65.48 avg300=61.97 total=380700000\nfull avg10=53.48 avg60=52.42 avg300=50.81 total=320700000\n');
    await writeFile(proxyHook, `
import { ChildProcess } from 'node:child_process';
import fs, { appendFileSync } from 'node:fs';
import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
if (process.argv[2] === '--retire-command-temp-root') {
  appendFileSync(${JSON.stringify(wireTrace)}, JSON.stringify({ kind: 'scratch-census', path: process.argv[3] }) + '\\n');
}
if (process.argv[2] === '--scope' && process.argv[1]?.endsWith('/exact_admission_scope.mjs')) {
  const readFileSync = fs.readFileSync;
  fs.readFileSync = (path, ...args) => {
    if (path === '/proc/pressure/io') return readFileSync(${JSON.stringify(ioSample)}, ...args);
    return readFileSync(path, ...args);
  };
  const spawn = ChildProcess.prototype.spawn;
  ChildProcess.prototype.spawn = function (options) {
    const result = spawn.call(this, options);
    const [, custody, command] = options.args;
    if (this.pid && custody?.endsWith('/remote_execution_custody.sh') && command === 'run') {
      const failureId = options.args.find(arg => arg.startsWith('--failure-id='));
      if (failureId) appendFileSync(${JSON.stringify(wireTrace)}, JSON.stringify({
        kind: 'worker-child', worker: ${JSON.stringify(name)},
        attemptId: failureId.slice('--failure-id='.length), pid: this.pid,
      }) + '\\n');
    }
    return result;
  };
}
if (process.argv.some(arg => arg.startsWith('--failure-id=') || arg === '--scope')) {
  const connect = net.createConnection;
  net.createConnection = (path, ...args) => connect(
    path === ${JSON.stringify(address)} ? ${JSON.stringify(proxyAddress)} : path, ...args);
  syncBuiltinESMExports();
}
`);
    const executorRepoDir = resolve(native.launcher, '../../../..');
    const driverEntry = join(executorRepoDir, 'apps/stack/scripts/utils/dev_targets', 'exact_admission_scope.mjs');
    // Keep the real driver beside the fixture client so its native host
    // lookup resolves the private broker, never the validation host broker.
    await writeFile(driverEntry, await readFile(driver));
    const repository = join(home, '.happier-stack/cache/commit-typecheck-worker/state/repo.git');
    await mkdir(dirname(repository), { recursive: true });
    git(home, 'init', '--quiet', '--bare', repository);
    await writeFile(join(repository, 'objects/info/alternates'), toolingObjects + '\n');
    const installDir = join(worker.storage, 'source-revision-trees', 'installs', installIdentity);
    await mkdir(join(installDir, 'node_modules'), { recursive: true });
    await writeFile(join(installDir, '.happier-revision-tree.json'), JSON.stringify({ installIdentity, binPaths: [] }));
    writeFakeBin({ root: home, name: 'go', content: `#!${process.execPath}
require('node:fs').appendFileSync(${JSON.stringify(wireTrace)}, '{"kind":"go-executed"}\\n');
process.exit(91);
` });
    const docker = writeFakeBin({ root: home, name: 'docker', content: `#!${process.execPath}
if (process.argv[2] !== 'info') process.exit(91);
require('node:fs').appendFileSync(${JSON.stringify(dockerTrace)}, ${JSON.stringify(`${name}\n`)});
require('node:fs').appendFileSync(${JSON.stringify(wireTrace)}, JSON.stringify({
  kind: 'docker-probe', worker: ${JSON.stringify(name)}, path: process.env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP,
}) + '\\n');
// Placement may start on either host. Only the peer has a working daemon.
const first = require('node:fs').readFileSync(${JSON.stringify(dockerTrace)}, 'utf8').split('\\n')[0];
process.exit(first === ${JSON.stringify(name)} ? 1 : 0);
` });
    const remotePath = [docker.binDir, dirname(process.execPath)];
    return { ...worker, proxyHook,
      disconnectCapacitySubscriber() {
        assert.ok(capacitySubscriber, `expected an existing ${name} broker watch`);
        capacitySubscriber.destroy();
      },
      delayAcquire(arrivedAt, signal) {
        signal.throwIfAborted();
        const waiter = Promise.withResolvers();
        const abort = () => waiter.reject(signal.reason);
        holdAcquire = { ...waiter, arrivedAt };
        signal.addEventListener('abort', abort, { once: true });
        const receipt = waiter.promise.finally(() => signal.removeEventListener('abort', abort));
        void receipt.catch(() => {});
        return receipt;
      },
      delayNextCapacityWake(matches, signal) {
        signal.throwIfAborted();
        const waiter = Promise.withResolvers();
        const abort = () => waiter.reject(signal.reason);
        holdCapacityWake = { ...waiter, matches };
        signal.addEventListener('abort', abort, { once: true });
        const waiting = waiter.promise.finally(() => {
          signal.removeEventListener('abort', abort);
          if (holdCapacityWake?.resolve === waiter.resolve) holdCapacityWake = undefined;
        });
        void waiting.catch(() => {}); // A cancelled scenario may never join this wait.
        return waiting;
      },
      connection: { alias: `${name}-fixture`, config: '/dev/null', cliHomeDir,
      executorRepoDir, remotePath, hostDiskFloorBytes: 0 } };
  }));

  const { binDir } = writeFakeBin({ root: fixture.root, name: 'ssh', content: `#!${process.execPath}
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { appendFileSync, existsSync, unlinkSync } = require('node:fs');
const { createInterface } = require('node:readline');
const { pathToFileURL } = require('node:url');
const args = process.argv.slice(2);
const worker = ${JSON.stringify(workers.map(({ name, home, storage, proxyHook, connection }) =>
    ({ name, home, storage, proxyHook, alias: connection.alias })))}.find(target => args.includes(target.alias));
if (!worker) process.exit(91);
const command = args.at(-1).replace(/^exec bash -lc /u, 'exec bash -c ');
const record = (kind, facts = {}) => appendFileSync(${JSON.stringify(wireTrace)},
  JSON.stringify({ kind, worker: worker.name, pid: process.pid, ...facts }) + '\\n');

async function main() {
  const { buildNativeAdmissionFixtureEnv } = await import(${JSON.stringify(pathToFileURL(nativeFixtureModule).href)});
  const env = { ...buildNativeAdmissionFixtureEnv(), HOME: worker.home, HAPPIER_STACK_HOME_DIR: worker.home,
    HAPPIER_STACK_STORAGE_DIR: worker.storage };
  delete env.HAPPIER_ADMISSION_DISK_SLOT;
  delete env.TMPDIR;
  delete env.P03_COMMIT_TREE_WORK_DIR;
  process.chdir(worker.home);
  if (!command.includes('exact_admission_scope.mjs')) {
    record(command.startsWith('git-receive-pack ') ? 'git-push'
      : command.startsWith('git-upload-pack ') ? 'git-query' : 'worker-command');
    process.execve('/bin/bash', ['/bin/bash', '-c', command], env);
  }
  if (${retiredScopeOnly} && worker.name === 'nl3' && existsSync(${JSON.stringify(failFirstWatch)})) {
    unlinkSync(${JSON.stringify(failFirstWatch)});
    record('watch-rejected');
    process.stdout.write(JSON.stringify({
      kind: 'unknown', code: 'HSTACK_ADMISSION_WATCH_UNAVAILABLE', terminal: true,
    }) + '\\n');
    return;
  }
  env.NODE_OPTIONS += ' --import=' + pathToFileURL(worker.proxyHook).href;
  const scope = spawn('/bin/bash', ['-c', command], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  record('scope-start', { workerPid: scope.pid });
  scope.stdin.on('error', () => {});
  const incoming = createInterface({ input: process.stdin });
  incoming.on('line', line => {
    const { kind, attemptId, arrivedAt, queueFirst, admission, stream } = JSON.parse(line);
      if (kind === 'offer') record('offer', { attemptId, arrivedAt, queueFirst, className: admission.className });
    if (kind === 'payload' || kind === 'cancel') record(kind, { attemptId });
    if (${outputOnly} && kind === 'output-written') record(kind, { attemptId, stream });
    if (scope.stdin.writable) scope.stdin.write(line + '\\n');
  });
  incoming.once('close', () => scope.stdin.end());
  let retiring;
  const outgoing = createInterface({ input: scope.stdout });
  const forward = async line => {
    if (!process.stdout.write(line + '\\n')) await once(process.stdout, 'drain');
  };
  const publish = async () => {
    for await (const line of outgoing) {
      const { kind, attemptId, slotId, admittedAt, status, code, preGrant, ineligible, stream, data,
        capacityReason, capacityWatchArmed, capacityWatchSequence, blockingOfferSlotId, retiredOfferSlotId,
        capacityHeadHeld, capacityOfferIds } = JSON.parse(line);
      if (kind !== 'stream') record(kind, { attemptId, slotId, admittedAt, status, code, preGrant,
        ineligible, capacityReason, capacityWatchArmed, capacityWatchSequence, blockingOfferSlotId, retiredOfferSlotId,
        capacityHeadHeld, capacityOfferIds });
      else if (${outputOnly} && stream === 'stdout') record('scope-stdout', { attemptId, bytes: Buffer.byteLength(data, 'base64') });
      if (!${writerPlacement} && kind === 'settled' && (capacityReason === 'disk' || blockingOfferSlotId) && !retiring) {
        retiring = { attemptId, line, capacityReason, blockingOfferSlotId };
        continue;
      }
      if (kind === 'settled' && preGrant && capacityWatchArmed) {
        record('settlement-forwarded', { attemptId, capacityReason, capacityWatchSequence });
      }
      await forward(line);
      if ((kind === 'edge' || kind === 'offer-retired') && retiring) {
        const diskIdle = capacityReason === 'disk' && retiring.capacityReason === 'disk'
          && existsSync(${JSON.stringify(releaseDiskMarker)});
        const blockerRetired = retiredOfferSlotId && retiredOfferSlotId === retiring.blockingOfferSlotId;
        const independentRelief = kind === 'edge' && retiring.blockingOfferSlotId && capacityReason === retiring.capacityReason;
        if (diskIdle || blockerRetired || independentRelief) {
          if (diskIdle) unlinkSync(${JSON.stringify(releaseDiskMarker)});
          record('settlement-forwarded', { attemptId: retiring.attemptId, capacityReason, capacityWatchSequence, retiredOfferSlotId });
          await forward(retiring.line);
          retiring = undefined;
        }
      }
    }
  };
  const published = publish().catch(error => {
    scope.stdin.end();
    if (error.code !== 'EPIPE') throw error;
  });
  process.once('SIGTERM', () => scope.stdin.end());
  const closed = once(scope, 'close').then(([code]) => {
    incoming.close();
    process.stdin.destroy();
    process.exitCode = code ?? 1;
  });
  await Promise.all([closed, published]);
  record('scope-closed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
` });
  // Count predictive selection at the shell entry. Git staging uses the
  // disposable worker homes through the fixture SSH process above.
  await mkdir(fixture.path('apps/stack/bin'), { recursive: true });
  const executionConfig = {
    version: 3,
    commandExecution: { mode: 'auto', targets: (ioPlacement ? workers.toReversed() : workers).map(({ name }) => name) },
    targets: (ioPlacement ? workers.toReversed() : workers).map(({ name, connection }) => ({
      name, platform: 'posix', ssh: connection.alias, sshConfigFile: connection.config,
      cliHomeDir: connection.cliHomeDir, repoDir: connection.executorRepoDir, remotePath: connection.remotePath,
      executorRepoDir: connection.executorRepoDir,
      hostDiskFloorBytes: connection.hostDiskFloorBytes,
    })),
  };
  await writeFile(executorConfig, JSON.stringify(executionConfig));
  // Keep the same native endpoints and carriers, with nl3 first for loss.
  await mkdir(dirname(lossExecutorConfig));
  await writeFile(lossExecutorConfig, JSON.stringify({
    ...executionConfig, targets: executionConfig.targets.toReversed(),
  }));
  const nativeLauncher = join(repoRoot, 'apps/stack/bin/hstack-exec');
  await writeFile(fixture.path('apps/stack/bin/hstack-exec'), `#!/bin/sh
case "$1" in
  --execution-worker-endpoints=*)
    printf '%s\\n' "$1" >> '${endpointTrace}'
    cd '${repoRoot}' || exit
    exec '${nativeLauncher}' "$@"
    ;;
esac
printf '%s\\n' "$1" >> '${selectorTrace}'
exit 97
`, { mode: 0o700 });
  const { NODE_OPTIONS: fixtureNodeOptions, ...fixtureEnv } = buildNativeAdmissionFixtureEnv();
  const env = { ...fixtureEnv, NODE_OPTIONS: process.env.NODE_OPTIONS, HOME: fixture.root, PATH: `${binDir}:${process.env.PATH}`,
    HAPPIER_COMMIT_TYPECHECK_DIR: stateDir, HAPPIER_EXEC_CONFIG_PATH: executorConfig,
    HAPPIER_STACK_HOME_DIR: fixture.root, HAPPIER_STACK_STORAGE_DIR: fixture.path('storage') };
  const sourceEnv = { ...env, NODE_OPTIONS: `${fixtureNodeOptions} --conditions=happier-source` };
  // The public controller is plain Node. Only the simulated worker needs
  // the source loader, whose transform process cannot survive caller execve.
  const callerEnv = { ...env, NODE_OPTIONS: undefined, HSTACK_EXEC_PRE_DISPATCH_EXCLUDED_TARGETS: undefined,
    HSTACK_EXEC_PRE_DISPATCH_REFUSALS: undefined };
  const monitoredEnv = { ...callerEnv, NODE_OPTIONS: '--import=' + pathToFileURL(ackHook).href };
  const clients = [];
  async function closeClients(group) {
    for (const { child } of group) {
      child.stdout.resume();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    }
    await Promise.all(group.map(({ closed }) => closed));
  }
  t.after(() => closeClients(clients));
  const readWire = () => readWireRecords(wireTrace);
  const workCounts = rows => ({
    offers: rows.filter(row => row.kind === 'offer').length,
    brokerAcquires: rows.filter(row => row.kind === 'broker-acquire').length,
    workerChildren: rows.filter(row => row.kind === 'worker-child').length,
    transfers: rows.filter(row => row.kind === 'git-push').length,
    brokerGrants: rows.filter(row => row.kind === 'broker-grant' || row.kind === 'broker-grant-lost').length,
    scopeGrants: rows.filter(row => row.kind === 'grant').length,
    newScopeSshStarts: rows.filter(row => row.kind === 'scope-start').length,
  });
  async function waitForWire(ready, signal = t.signal) {
    const changes = watch(wireTrace);
    const events = on(changes, 'change', { signal });
    try {
      for (;;) {
        const rows = await readWire();
        if (ready(rows)) return rows;
        await events.next();
      }
    } finally {
      await events.return();
      changes.close();
    }
  }
  // The submitter can exit before its worker watch. Keep the fixture broker
  // and proxy alive until the real scope has closed, including on reconnect.
  const waitForScopesToClose = (from = 0) => waitForWire(rows => {
    const trace = rows.slice(from);
    return trace.filter(row => row.kind === 'scope-start').length === trace.filter(row => row.kind === 'scope-closed').length;
  });
  const getStatus = () => {
    const result = spawnSync(process.execPath, [owner, '--status', fixture.root, '--exact'], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  async function waitForParked(pending = count) {
    let status = getStatus();
    assert.equal(typeof status.socketPath, 'string', 'the pending owner must be live');
    while (status.pendingExact !== pending || status.exactAttempts !== 0) {
      t.signal.throwIfAborted();
      const live = clients.slice(0, count).filter(({ child }) => child.exitCode === null && child.signalCode === null);
      assert.ok(live.length >= pending, `Only ${live.length} callers remain for ${pending} pending requests`);
      const socket = createConnection(status.socketPath);
      const lines = createInterface({ input: socket, signal: t.signal });
      try {
        await once(socket, 'connect', { signal: t.signal });
        socket.write('{"status":true}\n');
        const { done, value } = await lines[Symbol.asyncIterator]().next();
        assert.equal(done, false, 'the controller closed before returning the parked cohort');
        status = JSON.parse(value).status;
      } finally { lines.close(); socket.destroy(); }
    }
    return status;
  }
  const inputArgs = (id, className, requiredTools, queueFirst = false, entry = 'payload.cjs') => [
    '--foreground', '--base', 'HEAD', '--component', '.', '--class', className, ...(queueFirst ? ['--queue-first'] : []),
    ...(requiredTools ? [`--required-tools=${requiredTools}`] : []), '--', process.execPath, entry, String(id)];
  async function startClient(args, env, { signal, pauseOutput = false } = {}) {
    const child = spawn(process.execPath, args, { env, cwd: fixture.root, stdio: ['ignore', 'pipe', 'pipe'] });
    const closed = once(child, 'close');
    const output = [];
    child.stdout.on('data', chunk => output.push(chunk));
    if (pauseOutput) child.stdout.pause();
    const cancel = () => {
      child.stdout.resume();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    };
    signal?.addEventListener('abort', cancel, { once: true });
    child.once('close', () => signal?.removeEventListener('abort', cancel));
    if (signal?.aborted) cancel();
    const diagnostics = [];
    const beforeExit = (event, expected) => Promise.race([event, closed.then(([code, signal]) =>
      assert.fail(`Fixture caller ${child.pid} ended (${code ?? signal}) before ${expected}: ${diagnostics.join('\n')}`))]);
    const client = { child, closed, output, beforeExit };
    clients.push(client);
    const stderr = createInterface({ input: child.stderr });
    const pending = Promise.withResolvers();
    stderr.on('line', line => {
      diagnostics.push(line);
      if (/phase=GREEN pending/u.test(line)) pending.resolve(true);
    });
    assert.ok(await Promise.race([pending.promise, closed.then(() => false)]),
      `submitter ended before pending: ${output.join('')}
${diagnostics.join('\n')}`);
    return client;
  }
  function submit(index, { large = false, queueFirst = false, allWorkers = true, requiredTools, entry,
    config = executorConfig } = {}) {
    const className = large ? 'focused-validation-ui' : 'focused-validation';
    return startClient([publicRunner, ...inputArgs(index, className, requiredTools, queueFirst, entry)], {
      ...(index === 0 ? monitoredEnv : callerEnv),
      HAPPIER_EXEC_CONFIG_PATH: config,
      HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrival + (large ? count + 10 : index)),
      HAPPIER_COMMIT_TYPECHECK_WORKERS: allWorkers ? 'nl1 nl3' : 'nl1',
    });
  }
  const worker = workers[1];
  await setAvailable(worker, 8 * gib);
  await writeFile(diskInitiallyRoomy, '');
  const workerRepository = join(worker.home, '.happier-stack/cache/commit-typecheck-worker/state/repo.git');
  const turnRefs = () => git(worker.home, '--git-dir', workerRepository, 'for-each-ref',
    '--format=%(refname)', 'refs/heads/rolling-exact-tests-turn');

  async function startOnSameWorker(subtest, id, launcherArgs = [publicRunner], { burst = false } = {}) {
    const opened = payloadFor(id, subtest.signal);
    void opened.catch(() => {}); // Failure may close the gate before a payload arrives.
    const call = await startClient([...launcherArgs, ...inputArgs(id, 'focused-validation'), ...(burst ? ['burst'] : [])], {
      ...monitoredEnv, HAPPIER_COMMIT_TYPECHECK_WORKERS: worker.name,
      TMPDIR: fixture.root, HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrival + id),
      ...(burst ? { EXACT_FIXTURE_STALLED_STDOUT: '1' } : {}),
    }, { signal: subtest.signal, pauseOutput: burst });
    const { socket, messages } = await call.beforeExit(opened, 'payload connection');
    subtest.after(() => { messages.close(); socket.destroy(); });
    return { ...call, socket, messages: messages[Symbol.asyncIterator]() };
  }

  const refused = row => row.kind === 'settled' && row.preGrant === true && row.capacityWatchArmed === true;
  const lightweight = existsSync('/usr/bin/python3') && process.env.PATH.split(':').includes('/usr/bin');
  async function checkManagedWait({ child }, stage) {
    if (!lightweight) return;
    const pss = /^Pss:\s+(\d+)/m.exec(await readFile(`/proc/${child.pid}/smaps_rollup`, 'utf8'))[1];
    t.diagnostic(`managed PSS ${stage}=${pss} KiB`);
    assert.match(await readlink(`/proc/${child.pid}/exe`), /\/python3(?:\.\d+)?$/u, stage);
  }
  async function exerciseAlternateWake(smaller, expectedPayloadRuns, holder) {
    const beforeAlternateWake = (await readWire()).length;
    const alternateOpened = payloadFor(1);
    const laterLargeArrival = arrival + count + 11;
    const heldAcquire = workers[1].delayAcquire(laterLargeArrival, t.signal);
    const laterLarge = await startClient([publicRunner, ...inputArgs(count + 8, 'focused-validation-ui', undefined, true)], {
      ...callerEnv, HAPPIER_COMMIT_TYPECHECK_WORKERS: 'nl3', HAPPIER_COMMIT_GATE_ARRIVED_AT: String(laterLargeArrival),
    });
    const sendHeldAcquire = await laterLarge.beforeExit(heldAcquire, 'held acquisition');
    if (holder) holder.release();
    else await setAvailable(workers[1], 1536 * 1024);
    await waitForWire(rows => rows.slice(beforeAlternateWake).some(row =>
      row.kind === 'edge' && row.worker === 'nl3' && row.capacityReason === 'memory'));
    if (holder) await checkManagedWait(smaller, 'after capacity edge before reacquire');
    sendHeldAcquire();
    const { socket: activePayload } = await smaller.beforeExit(alternateOpened, 'alternate payload');
    t.after(() => activePayload.destroy());
    const wake = (await readWire()).slice(beforeAlternateWake);
    const grants = wake.filter(row => row.kind === 'grant');
    assert.equal(grants.length, 1);
    const offers = wake.slice(0, wake.indexOf(grants[0])).filter(row => row.kind === 'offer');
    t.diagnostic(JSON.stringify({ kind: 'exact-mixed-fit-offers-per-grant',
      worker: 'nl3', broadPeer: 'nl1', outstandingOffer: 1, offers: offers.length, grants: grants.length }));
    assert.deepEqual(offers.map(({ worker, arrivedAt, queueFirst, className }) => [worker, arrivedAt, queueFirst, className]),
      [['nl3', laterLargeArrival, true, 'focused-validation-ui'],
        ['nl3', arrival + 1, false, 'focused-validation']]);
    const olderEdge = wake.find(row => row.kind === 'edge' && row.capacityReason === 'memory');
    const records = await readWire();
    const smallRefusal = records.find(row => row.kind === 'offer' && row.arrivedAt === arrival + 1 && row.worker === 'nl3');
    assert.deepEqual(olderEdge.capacityOfferIds, [smallRefusal.attemptId]);
    const smallAcquire = records.find(row => ['broker-memory', 'broker-acquire'].includes(row.kind) && row.arrivedAt === arrival + 1
      && row.worker === 'nl3');
    assert.equal(smallAcquire.capacityOfferId, smallRefusal.attemptId);
    if (holder) {
      assert.ok(smallAcquire.capacityHeadId);
      assert.deepEqual(wake.filter(row => row.kind === 'broker-acquire' && row.arrivedAt === arrival + 1)
        .map(row => row.capacityHeadId), [smallAcquire.capacityHeadId]);
    }
    const laterRefusal = wake.find(row => refused(row) && row.attemptId === offers[0].attemptId);
    assert.equal(laterRefusal.capacityWatchSequence, olderEdge.capacityWatchSequence);
    assert.ok(wake.indexOf(olderEdge) < wake.findIndex(row => row.kind === 'broker-acquire' && row.arrivedAt === laterLargeArrival));
    assert.deepEqual(wake.filter(row => row.kind === 'broker-wake-emitted')
      .map(row => [row.root, row.capacityReason]), [[workers[1].native.admissionRoot, 'memory']]);
    assert.ok(wake.some(row => refused(row) && row.capacityWatchArmed === true && row.attemptId === offers[0].attemptId));
    assert.equal(grants[0].attemptId, offers[1].attemptId);
    assert.ok(grants[0].slotId && grants[0].admittedAt >= arrival + 1);
    const pushes = wake.filter(row => row.kind === 'git-push');
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].worker, 'nl3');
    assert.ok(wake.indexOf(grants[0]) < wake.indexOf(pushes[0]));
    assert.ok(wake.slice(0, wake.indexOf(grants[0]))
      .every(row => !['git-query', 'worker-command', 'payload'].includes(row.kind)));
    assert.equal(wake.filter(row => row.kind === 'scope-start').length, 0);
    assert.equal(await readFile(selectorTrace, 'utf8'), '');
    const capacity = await workers[1].native.brokerStatus();
    assert.equal(capacity.activeCount, 1);
    assert.ok(capacity.reservedMemoryKiB >= gib);
    assert.equal(capacity.reservedCpuCores, 1);
    assert.equal(await readFile(payloadRuns, 'utf8'), expectedPayloadRuns);
    t.diagnostic(JSON.stringify({ kind: 'exact-alternate-worker-grant', initialPending: 2,
      ...workCounts(wake), offersBeforeGrant: offers.length, refusals: wake.filter(refused).length,
      selectorInvocations: 0,
    }));

    activePayload.end();
    assert.deepEqual(await smaller.closed, [0, null], smaller.output.join(''));
    laterLarge.child.kill('SIGTERM');
    assert.deepEqual(await laterLarge.closed, [130, null]);
    await waitForWire(rows => rows.some(row => row.kind === 'broker-head-dropped' && row.worker === 'nl3'
      && row.capacityHeadId === offers[0].attemptId));
    await waitForParked(1);
  }

  if (mixedOffersOnly) {
    await setAvailable(worker, 1536 * 1024);
    const holder = await startHolders(t, worker, { className: 'focused-validation', floorKiB: gib, noWait: true });
    const larger = await submit(0, { large: true, queueFirst: true });
    const smaller = await startClient([publicRunner, '--agent-service', ...inputArgs(1, 'focused-validation').slice(1)], {
      ...callerEnv, HAPPIER_EXACT_TREE_SERVICE: '1', TMPDIR: fixture.root,
      HAPPIER_COMMIT_TYPECHECK_WORKERS: 'nl1 nl3', HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrival + 1),
    });
    const settled = waitForWire(rows => rows.filter(row => row.kind === 'settlement-forwarded').length >= 4);
    const rows = await smaller.beforeExit(settled, 'the two refusals on each worker');
    const attempts = rows.filter(row => row.kind === 'offer' && row.arrivedAt === arrival + 1);
    const refusals = rows.filter(row => refused(row) && attempts.some(offer => offer.attemptId === row.attemptId));
    assert.equal(refusals.length, 2);
    assert.deepEqual(refusals.filter(row => row.capacityHeadHeld).map(row => row.worker), ['nl3']);
    const smallWork = rows.filter(row => attempts.some(offer => offer.attemptId === row.attemptId));
    assert.deepEqual(smallWork.filter(row => row.kind === 'worker-child').map(row => row.worker), ['nl1'],
      'only the old broker requires a child for a known memory shortfall');
    assert.equal(workCounts(rows).transfers, 0);
    await waitForParked(2);
    await checkManagedWait(smaller, 'after both native refusals');
    await exerciseAlternateWake(smaller, 'GREEN\n', holder);
    assert.equal(smaller.output.join('').match(/result=0 settledAt=/gu)?.length, 1);
    const beforeLegacyWake = (await readWire()).length;
    const legacyPayload = payloadFor(0);
    await setAvailable(workers[0], 8 * gib, 16 * gib);
    const { socket } = await larger.beforeExit(legacyPayload, 'the older peer’s broad wake');
    t.after(() => socket.destroy());
    const legacy = (await readWire()).slice(beforeLegacyWake);
    assert.ok(legacy.some(row => row.worker === 'nl1' && row.kind === 'edge' && row.capacityOfferIds === undefined));
    assert.deepEqual(legacy.filter(row => row.kind === 'grant').map(row => row.worker), ['nl1']);
    assert.equal(workCounts(legacy).offers, 1);
    const retiredAlternate = (await readWire()).find(row => row.kind === 'offer' && row.arrivedAt === arrival + count + 10
      && row.worker === 'nl3');
    await waitForWire(rows => rows.some(row => row.kind === 'broker-head-dropped' && row.worker === 'nl3'
      && row.capacityHeadId === retiredAlternate.attemptId));
    socket.end();
    assert.deepEqual(await larger.closed, [0, null], larger.output.join(''));
    await waitForWire(rows => rows.filter(row => row.kind === 'scope-closed').length === workers.length);
    return;
  }

  if (retiredScopeOnly) {
    await writeFile(failFirstWatch, '');
    await setAvailable(workers[0], 768 * 1024);
    const olderPayload = payloadFor(0);
    const older = await submit(0);
    await older.beforeExit(waitForWire(rows => rows.some(row => row.kind === 'watch-rejected')
      && rows.some(row => row.worker === 'nl1' && row.kind === 'settlement-forwarded')), 'the old watch refusal and peer wait');

    const fresh = await startOnSameWorker(t, 1);
    fresh.socket.end();
    assert.deepEqual(await fresh.closed, [0, null], fresh.output.join(''));

    // Let the older caller finish even if the recovered worker passed it over.
    await setAvailable(workers[0], 8 * gib);
    const { socket } = await older.beforeExit(olderPayload, 'the older caller’s payload');
    socket.end();
    assert.deepEqual(await older.closed, [0, null], older.output.join(''));

    const trace = await waitForScopesToClose();
    const arrivals = new Map(trace.filter(row => row.kind === 'offer').map(row => [row.attemptId, row.arrivedAt]));
    assert.deepEqual(trace.filter(row => row.kind === 'grant').map(row => [row.worker, arrivals.get(row.attemptId)]),
      [['nl3', arrival], ['nl3', arrival + 1]]);
    assert.equal(await readFile(payloadRuns, 'utf8'), 'GREEN\nGREEN\n');
    return;
  }

  if (lostGrantOnly) {
    await setAvailable(workers[0], 8 * gib);
    // Keep the nl3 carrier active while its broker's one grant reply is lost.
    const opened = payloadFor(count + 4);
    const holder = await startClient([publicRunner, ...inputArgs(count + 4, 'focused-validation')], {
      ...callerEnv, HAPPIER_COMMIT_TYPECHECK_WORKERS: 'nl3',
      HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrival + count + 4),
    }, { signal: t.signal });
    const { socket: holderSocket } = await holder.beforeExit(opened, 'initial carrier grant');
    t.after(() => holderSocket.destroy());
    const retryPayload = payloadFor(count + 5);
    const lost = await submit(count + 5, { config: lossExecutorConfig });
    const { socket } = await lost.beforeExit(retryPayload, 'retry after a lost grant');
    t.after(() => socket.destroy());
    socket.end();
    assert.deepEqual(await lost.closed, [0, null], lost.output.join(''));
    const rows = await readWire();
    const retryArrival = arrival + count + 5;
    const offers = rows.filter(row => row.kind === 'offer' && row.arrivedAt === retryArrival);
    assert.deepEqual(offers.map(row => row.worker), ['nl3', 'nl1'], 'retry preserves the original arrival on the eligible peer');
    assert.equal(rows.filter(row => row.kind === 'broker-grant-lost' && row.arrivedAt === retryArrival).length, 1);
    assert.equal(rows.filter(row => row.kind === 'payload' && offers.some(offer => offer.attemptId === row.attemptId)).length, 1);
    holderSocket.end();
    assert.deepEqual(await holder.closed, [0, null], holder.output.join(''));
    await waitForScopesToClose();
    return;
  }

  if (ioPlacement) {
    await setAvailable(workers[0], 8 * gib);
    await writeFile(ioClock, '0');
    const start = async (id, eligible) => {
      const payload = payloadFor(id);
      const client = await startClient([publicRunner, ...inputArgs(id, 'focused-validation')], {
        ...monitoredEnv, HAPPIER_COMMIT_TYPECHECK_WORKERS: eligible,
        HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrival + id),
      }, { signal: t.signal });
      const { socket, messages } = await client.beforeExit(payload, 'payload connection');
      t.after(() => { messages.close(); socket.destroy(); });
      return { ...client, socket, eligible };
    };
    const finish = async (client, preferredOver) => {
      client.socket.end();
      assert.deepEqual(await client.closed, [0, null], client.output.join(''));
      const grant = client.output.join('').split('\n').find(line => line.includes('grantedObservedAt='));
      assert.deepEqual(grant?.match(/workerPool=(\S+)/u)?.[1].split(',').sort(), client.eligible.split(' ').sort());
      assert.equal(grant?.match(/ioPreferredOver=(\S+)/u)?.[1], preferredOver);
      return grant;
    };
    const assertPlacement = async (id, name) => {
      const trace = await readWire();
      const offers = trace.filter(row => row.kind === 'offer' && row.arrivedAt === arrival + id);
      assert.deepEqual(offers.map(row => row.worker), [name], 'one offer on the expected worker');
      const grant = trace.findIndex(row => row.kind === 'grant' && row.attemptId === offers[0].attemptId);
      const payload = trace.findIndex(row => row.kind === 'payload' && row.attemptId === offers[0].attemptId);
      assert.ok(grant >= 0 && payload > grant, 'the granted attempt alone transfers its payload');
    };

    // Holding real granted phases keeps both carriers selectable before each
    // new submitter arrives. With no lower comparable sample, nl3 comes first.
    const [busy, idle] = await Promise.all([start(-21, 'nl3'), start(-20, 'nl1')]);
    if (writerPlacement) {
      // The pinned payload has finished its checkout and released the writer.
      const diskScratch = join(workers[1].home, 'holder-scratch');
      await mkdir(diskScratch, { mode: 0o700 });
      const holder = await startHolders(t, workers[1], { className: 'gate-entry-loads', floorKiB: 10,
        noWait: true, diskScratch });
      const placed = await finish(await start(-19, 'nl3 nl1'), 'nl3');
      assert.match(placed, /ioDecision=free-writer/);
      await assertPlacement(-19, 'nl1');
      await holder.close();
      await finish(busy);
      await finish(idle);
      await waitForScopesToClose();
      return;
    }
    const missing = await finish(await start(-19, 'nl3 nl1'));
    assert.match(missing, /ioDecision=no-comparison ioSamples=nl3:53\.48:0:front,nl1:missing:unchecked/);
    await assertPlacement(-19, 'nl3');

    await writeFile(idleIoSample, 'some avg10=2.24 avg60=1.89 avg300=0.27 total=340000\nfull avg10=1.25 avg60=0.98 avg300=0.21 total=220000\n');
    // Refresh the low-stall carrier through its next real grant and settlement.
    await writeFile(ioClock, '5000');
    await finish(await start(-18, 'nl1'));
    const swapped = await finish(await start(-17, 'nl3 nl1'), 'nl3');
    assert.match(swapped, /ioDecision=lower-pressure ioSamples=nl3:53\.48:5000:front,nl1:1\.25:0:front/);
    await assertPlacement(-17, 'nl1');

    await writeFile(ioClock, '10001');
    const expired = await finish(await start(-16, 'nl3 nl1'));
    assert.match(expired, /ioDecision=no-comparison ioSamples=nl3:expired:10001:front,nl1:1\.25:5001:unchecked/);
    await assertPlacement(-16, 'nl3');

    assert.equal(busy.child.exitCode, null, 'the original high-stall grant stays active');
    assert.equal(idle.child.exitCode, null, 'the original low-stall grant stays active');
    await finish(busy);
    await finish(idle);
    await waitForScopesToClose();
    return;
  }

  if (outputOnly) {
    const slowId = -2;
    const siblingId = -1;
    const started = (await readWire()).length;
    const slow = await startOnSameWorker(t, slowId, undefined, { burst: true });
    try {
      slow.socket.write('write burst\n');
      await Promise.race([
        waitForWire(rows => rows.slice(started).some(row => row.kind === 'caller-stdout-full'), t.signal),
        slow.closed.then(result => { throw new Error(`Slow caller ended before its stdout became full: ${result}`); }),
      ]);
      const sibling = await startOnSameWorker(t, siblingId);
      sibling.socket.end();
      assert.deepEqual(await sibling.closed, [0, null], sibling.output.join(''));
      assert.ok(Buffer.concat(sibling.output).includes(Buffer.from([0xff, 0x0a])));

      // Both requests must have used the same live carrier while the slow
      // caller's destination pipe was still stopped.
      const whileBlocked = (await readWire()).slice(started);
      const offers = [slowId, siblingId].map(id => whileBlocked.find(row => row.kind === 'offer' && row.arrivedAt === arrival + id));
      assert.ok(offers.every(Boolean));
      assert.notEqual(offers[0].attemptId, offers[1].attemptId);
      assert.equal(whileBlocked.filter(row => row.kind === 'scope-start').length, 1);
      const grants = whileBlocked.filter(row => row.kind === 'grant');
      assert.deepEqual(grants.map(row => row.attemptId), offers.map(row => row.attemptId));
      assert.equal(grants[0].pid, grants[1].pid);
      const pressure = whileBlocked.find(row => row.kind === 'caller-write-while-full');
      const forwardedBytes = whileBlocked.filter(row => row.kind === 'scope-stdout' && row.attemptId === offers[0].attemptId)
        .reduce((sum, row) => sum + row.bytes, 0);

      slow.child.stdout.resume();
      assert.deepEqual(await Promise.race([
        slow.messages.next(),
        slow.closed.then(result => { throw new Error(`Slow caller ended before producer completed: ${result}`); }),
      ]), { value: 'burst-written', done: false });
      slow.socket.end();
      assert.deepEqual(await slow.closed, [0, null]);
      const output = Buffer.concat(slow.output);
      const burstBytes = burstChunkBytes * burstChunks;
      const expected = Buffer.alloc(burstBytes, burstByte);
      for (let index = 0; index < burstChunks; index += 1) expected.writeUInt32LE(index, index * burstChunkBytes);
      const exact = Buffer.concat([Buffer.from([0xff, 0x0a]), expected, Buffer.from([0x00, 0xfe, 0x0d, 0x0a])]);
      assert.ok(output.includes(exact), 'the slow caller must receive every original byte in stream order');
      assert.match(output.subarray(output.indexOf(exact) + exact.length).toString(), /result=0/u);
      const outputWrites = (await readWire()).slice(started).filter(row => row.kind === 'output-written'
        && row.attemptId === offers[0].attemptId && row.stream === 'stdout').length;
      t.diagnostic(JSON.stringify({ kind: 'exact-stalled-stdout', forwardedBytes, burstBytes, outputWrites, pressure }));
      assert.equal(pressure, undefined, 'the submitter wrote another payload chunk before its full stdout drained');
      assert.ok(forwardedBytes > 0 && forwardedBytes < burstBytes,
        'the worker must stop forwarding the burst when this caller cannot consume it');
    } finally {
      slow.child.stdout.resume();
      slow.socket.destroy();
    }

    const from = (await readWire()).length;
    const cancelled = await startOnSameWorker(t, -3, undefined, { burst: true });
    try {
      cancelled.socket.write('write burst\n');
      await Promise.race([
        waitForWire(rows => rows.slice(from).some(row => row.kind === 'caller-stdout-full'), t.signal),
        cancelled.closed.then(result => { throw new Error(`Cancelled caller ended before its stdout became full: ${result}`); }),
      ]);
      const payloadClosed = once(cancelled.socket, 'close', { signal: t.signal });
      cancelled.child.kill('SIGHUP');
      await payloadClosed;
    } finally { cancelled.child.stdout.resume(); }
    assert.deepEqual(await cancelled.closed, [130, null]);
    const cancelTrace = (await readWire()).slice(from);
    const attemptId = cancelTrace.find(row => row.kind === 'offer' && row.arrivedAt === arrival - 3)?.attemptId;
    assert.ok(attemptId && cancelTrace.some(row => row.kind === 'cancel' && row.attemptId === attemptId));
    const grant = cancelTrace.find(row => row.kind === 'grant' && row.attemptId === attemptId);
    assert.ok(grant);
    await waitForWire(rows => rows.slice(from).some(row => row.kind === 'scope-closed' && row.pid === grant.pid), t.signal);
    assert.equal((await worker.native.brokerStatus()).activeCount, 0);
    return;
  }

  await t.test('the exact submitter handoff does not replay its caller Node expression', async scenario => {
    const argv = ['--input-type=module', '-e', `
      import { pathToFileURL } from 'node:url';
      if (process.argv[1] !== ${JSON.stringify(publicRunner)}) throw new Error('caller Node expression ran after execve');
      await import(pathToFileURL(process.argv[1]).href);
    `, publicRunner];
    const active = await startOnSameWorker(scenario, -4, argv);
    active.socket.end();
    assert.deepEqual(await active.closed, [0, null], active.output.join(''));
  });

  await t.test('HUP cancels an active submitter and retires its isolated turn', async scenario => {
    const from = (await readWire()).length;
    const before = turnRefs();
    const active = await startOnSameWorker(scenario, -3);
    const staged = turnRefs();
    const activeCount = (await worker.native.brokerStatus()).activeCount;
    const trace = (await readWire()).slice(from);
    const offer = trace.find(row => row.kind === 'offer' && row.arrivedAt === arrival - 3);
    const grant = trace.find(row => row.kind === 'grant' && row.attemptId === offer?.attemptId);
    assert.ok(grant, 'the cancelled payload must be identified by its real grant');
    scenario.diagnostic('The active phase reached its payload before HUP.');
    const payloadClosed = once(active.socket, 'close', { signal: scenario.signal });
    active.child.kill('SIGHUP');
    const [result] = await Promise.all([active.closed, payloadClosed]);
    scenario.diagnostic('The submitter and its payload both closed after HUP.');
    const retired = (await waitForWire(rows => rows.slice(from).some(row => row.kind === 'scope-closed'
      && row.pid === grant.pid), scenario.signal)).slice(from);
    assert.notEqual(staged, before, 'the staged turn is active');
    assert.equal(activeCount, 1);
    assert.deepEqual(result, [130, null], active.output.join(''));
    assert.match(active.output.join(''), /result=cancelled/u);
    assert.ok(retired.some(row => row.kind === 'cancel' && row.attemptId === grant.attemptId),
      'the controller cancelled the granted attempt before closing its carrier');
    assert.deepEqual(retired.filter(row => row.kind === 'offer' && row.arrivedAt === arrival - 3)
      .map(row => row.attemptId), [grant.attemptId], 'a cancelled phase must not be offered again');
    // Last-caller EOF can retire the entire worker carrier before it emits a
    // per-attempt reply. The joined carrier, payload exit, ref and slot prove release.
    assert.equal(turnRefs(), before);
    assert.equal((await worker.native.brokerStatus()).activeCount, 0);
  });

  await t.test('another worker grants later work while an older offer is unresolved', async scenario => {
    const from = (await readWire()).length;
    const firstClient = clients.length;
    const start = (id, eligible) => startClient([publicRunner, ...inputArgs(id, 'focused-validation')], {
      ...callerEnv, HAPPIER_COMMIT_TYPECHECK_WORKERS: eligible,
      HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrival + id),
    }, { signal: scenario.signal });
    const olderId = -10;
    const laterId = -9;
    const sentinel = await start(-11, 'nl1');
    try {
      await sentinel.beforeExit(waitForWire(rows => {
        const trace = rows.slice(from);
        const offer = trace.find(row => row.kind === 'offer' && row.arrivedAt === arrival - 11);
        return offer && trace.some(row => row.kind === 'settled' && row.attemptId === offer.attemptId && row.capacityWatchArmed);
      }, scenario.signal), 'armed refusal');
      const heldAcquire = workers[0].delayAcquire(arrival + olderId, scenario.signal);
      const olderPayload = payloadFor(olderId, scenario.signal);
      const older = await start(olderId, 'nl1 nl3');
      const releaseOlder = await older.beforeExit(heldAcquire, 'held acquisition');
      const later = await startOnSameWorker(scenario, laterId);
      later.socket.end();
      assert.deepEqual(await later.closed, [0, null], later.output.join(''));

      const whileHeld = (await readWire()).slice(from);
      assert.deepEqual(whileHeld.filter(row => row.kind === 'offer' && row.arrivedAt === arrival + olderId)
        .map(row => row.worker), ['nl1']);
      assert.ok(!whileHeld.some(row => row.kind === 'broker-acquire' && row.arrivedAt === arrival + olderId));
      assert.equal(workCounts(whileHeld).transfers, 1);
      assert.deepEqual(whileHeld.filter(row => row.kind === 'broker-grant').map(row => [row.worker, row.arrivedAt]),
        [['nl3', arrival + laterId]]);

      releaseOlder();
      const { socket } = await older.beforeExit(olderPayload, 'older payload connection');
      socket.end();
      assert.deepEqual(await older.closed, [0, null], older.output.join(''));
      const finished = (await readWire()).slice(from);
      const olderOffers = finished.filter(row => row.kind === 'offer' && row.arrivedAt === arrival + olderId);
      assert.deepEqual(olderOffers.map(row => row.worker), ['nl1', 'nl3']);
      assert.ok(finished.some(row => row.kind === 'settled' && row.attemptId === olderOffers[0].attemptId &&
        row.preGrant === true && row.capacityWatchArmed === true));
      assert.deepEqual(finished.filter(row => row.kind === 'broker-grant').map(row => [row.worker, row.arrivedAt]),
        [['nl3', arrival + laterId], ['nl3', arrival + olderId]]);
      assert.equal(workCounts(finished).transfers, 2);
      t.diagnostic(JSON.stringify({ kind: 'exact-independent-worker-offers', ...workCounts(finished) }));
    } finally {
      await closeClients(clients.slice(firstClient));
      await waitForScopesToClose(from);
    }
    assert.deepEqual(await sentinel.closed, [130, null], sentinel.output.join(''));
  });
  // The next scenarios occupy the whole synthetic slice. A leaked grant must
  // fail here, before unrelated holders are refused for insufficient memory.
  for (const { name, native } of workers) {
    assert.equal((await native.brokerStatus()).activeCount, 0, name);
  }

  async function startHolders(scenario, { native, home, name }, { className, floorKiB, count = 1, noWait = false, diskScratch }) {
    // The test runner is an ancestor of a cold caller. Give these slots to a
    // separate worker process so the real broker cannot treat them as inherited.
    const options = { root: native.admissionRoot, machine: name, repoDir: home, cacheBaseDir: home,
      className, floorKiB, noWait, env: { HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES: '0',
        ...(diskScratch ? { HAPPIER_REMOTE_EXEC_COMMAND_TEMP: diskScratch, TMPDIR: diskScratch } : {}) } };
    const child = spawn(process.execPath, ['--input-type=module', '-e', `
import { createInterface } from 'node:readline';
import { runAdmittedTask, setCommitAdmissionDiskIdle } from ${JSON.stringify(pathToFileURL(native.admissionClientPath).href)};
const options = ${JSON.stringify(options)};
const holders = [];
const lifetimes = [];
for (let index = 0; index < ${count}; index += 1) {
  const started = Promise.withResolvers();
  const lifetime = runAdmittedTask(options, async env => {
    if (options.env.TMPDIR && !env.HAPPIER_ADMISSION_DISK_SLOT) throw new Error('Missing fixture disk slot');
    const held = Promise.withResolvers();
    holders.push({ env, release: held.resolve });
    started.resolve();
    await held.promise;
    return 0;
  });
  lifetimes.push(lifetime);
  await Promise.race([started.promise, lifetime.then(() => {
    throw new Error('Fixture holder ended before admission');
  })]);
}
process.stdout.write('holding\\n');
for await (const line of createInterface({ input: process.stdin })) {
  if (line === 'release') holders.shift().release();
  if (line === 'idle') {
    await setCommitAdmissionDiskIdle(holders[0].env, true);
    process.stdout.write('idle\\n');
  }
}
for (const holder of holders) holder.release();
await Promise.all(lifetimes);
`], { env: sourceEnv, stdio: ['pipe', 'pipe', 'pipe'] });
    const closed = once(child, 'close');
    let diagnostics = '';
    child.stdin.on('error', () => {});
    child.stderr.on('data', chunk => { diagnostics += chunk; });
    const lines = createInterface({ input: child.stdout });
    const abort = () => child.kill('SIGKILL');
    const close = () => { child.stdin.end(); return closed; };
    scenario.signal.addEventListener('abort', abort, { once: true });
    if (scenario.signal.aborted) abort();
    scenario.after(async () => {
      await close();
      scenario.signal.removeEventListener('abort', abort);
      lines.close();
    });
    async function waitForReply(expected) {
      const [line] = await Promise.race([
        once(lines, 'line', { signal: scenario.signal }),
        closed.then(([code, signal]) => assert.fail(`Fixture holder ${name} ended (${code ?? signal}): ${diagnostics}`)),
      ]);
      assert.equal(line, expected);
    }
    await waitForReply('holding');
    return {
      release: () => child.stdin.write('release\n'),
      async idleDisk() {
        const idle = waitForReply('idle');
        child.stdin.write('idle\n');
        await idle;
      },
      close,
    };
  }
  async function waitForWorkerSlotCount({ native }, expected, signal) {
    for await (const status of watchAdmissionSamples(native.admissionRoot, { signal })) {
      if (status.activeCount === expected) return;
    }
    signal.throwIfAborted();
  }

  const memoryHolderCount = 3;
  // Give every live holder and the alternate exact grant their real disk reservation.
  await writeFile(diskInitiallyRoomy, String(memoryHolderCount + 1));
  for (const [mode, scenarioName] of [
    ['reoffer', 'a refused exact head reoffers on its retained worker before younger work refills it'],
    ['withdraw', 'withdrawing a held exact head releases its worker to the next caller'],
    ['alternate', 'an ordinary exact arrival uses one nomination and releases it after an alternate grant'],
  ]) {
    await t.test(scenarioName, async scenario => {
      const alternate = mode === 'alternate';
      const eligible = alternate ? workers : [worker];
      const occupied = [];
      for (const candidate of eligible) {
        await setAvailable(candidate, memoryHolderCount * gib);
        const holder = await startHolders(scenario, candidate, {
          className: 'focused-validation', floorKiB: gib, count: memoryHolderCount, noWait: true,
        });
        occupied.push(...Array(memoryHolderCount).fill(holder.release));
      }
      const from = (await readWire()).length;
      const olderId = alternate ? -28 : mode === 'withdraw' ? -24 : -26;
      const youngerId = olderId + 1;
      const caller = (id, className, arrivedAt, queueFirst) =>
        startClient([publicRunner, ...inputArgs(id, className, undefined, queueFirst)], {
          ...callerEnv, HAPPIER_COMMIT_TYPECHECK_WORKERS: eligible.map(({ name }) => name).join(' '),
          HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrivedAt),
        }, { signal: scenario.signal });
      const openOlder = payloadFor(olderId, scenario.signal);
      const olderArrival = alternate ? Date.now() : arrival + olderId;
      const older = await caller(olderId, 'focused-validation-ui', olderArrival, !alternate);
      if (alternate) {
        const refused = (await older.beforeExit(waitForWire(rows =>
          rows.slice(from).filter(row => row.kind === 'settled').length === 2, scenario.signal), 'both refusals')).slice(from);
        const offers = refused.filter(row => ['broker-memory', 'broker-acquire'].includes(row.kind) && row.arrivedAt === olderArrival);
        assert.equal(offers.length, 2);
        assert.ok(offers[0].capacityHeadId, 'one broker is nominated on the first ordinary offer');
        assert.equal(offers[1].capacityHeadId, undefined, 'the second compatible broker cannot take the same nomination');
        assert.equal(refused.filter(row => row.kind === 'settled' && row.preGrant).length, 2);
        assert.deepEqual(refused.filter(row => row.capacityHeadHeld).map(row => row.worker), [offers[0].worker]);
        assert.equal(workCounts(refused).transfers, 0);

        await setAvailable(eligible.find(candidate => candidate.name === offers[1].worker), 8 * gib);
        const { socket } = await older.beforeExit(openOlder, 'older grant');
        const granted = (await waitForWire(rows => rows.slice(from).some(row => row.kind === 'broker-head-dropped' &&
          row.capacityHeadId === offers[0].capacityHeadId && row.worker === offers[0].worker), scenario.signal)).slice(from);
        assert.deepEqual(granted.filter(row => row.kind === 'broker-grant').map(row => row.worker), [offers[1].worker]);
        assert.deepEqual(granted.filter(row => ['broker-memory', 'broker-acquire'].includes(row.kind) && row.arrivedAt === olderArrival)
          .map(({ worker, capacityHeadId }) => [worker, capacityHeadId]),
        [[offers[0].worker, offers[0].capacityHeadId], [offers[1].worker, undefined], [offers[1].worker, undefined]]);
        assert.equal(workCounts(granted).transfers, 1);
        socket.end();
        assert.deepEqual(await older.closed, [0, null], older.output.join(''));
        // Release publishes the last memory sample before the scopes close.
        // Set the blocked cohort's real budget before that observation.
        await setAvailable(workers[0], blockedWorkerBudgetKiB, partiallyRecoveredHostKiB);
        await setAvailable(worker, 768 * 1024);
        for (const release of occupied) release();
        await Promise.all(workers.map(candidate => waitForWorkerSlotCount(candidate, 0, scenario.signal)));
        await waitForWire(rows => rows.slice(from).filter(row => row.kind === 'scope-closed').length === 2, scenario.signal);
        return;
      }
      const settleDemand = arrivedAt => waitForWire(rows => {
        const trace = rows.slice(from);
        const attempt = trace.find(row => row.kind === 'offer' && row.arrivedAt === arrivedAt);
        return attempt && trace.some(row => row.attemptId === attempt.attemptId
          && (row.kind === 'settled' || row.kind === 'grant'));
      }, scenario.signal);
      const declinedOlder = (await older.beforeExit(settleDemand(olderArrival), 'older offer settlement')).slice(from);
      const initialOffer = declinedOlder.find(row => row.kind === 'offer' && row.arrivedAt === olderArrival);
      const retained = declinedOlder.find(row => row.kind === 'settled' && row.attemptId === initialOffer.attemptId);
      assert.partialDeepStrictEqual(retained, {
        status: 75, code: 'HSTACK_MEMORY_BUSY', preGrant: true, capacityHeadHeld: true,
      });
      const headAcquire = declinedOlder.find(row => row.kind === 'broker-acquire' && row.arrivedAt === olderArrival);
      assert.ok(headAcquire.capacityHeadId, 'the real acquire nominated a controller head');
      assert.equal((await worker.native.brokerStatus()).activeCount, memoryHolderCount);

      occupied.shift()();
      await waitForWorkerSlotCount(worker, memoryHolderCount - 1, scenario.signal);
      const youngerArrival = Date.now();
      const openYounger = payloadFor(youngerId, scenario.signal);
      const younger = await caller(youngerId, 'focused-validation', youngerArrival, false);
      const blockedYounger = (await younger.beforeExit(settleDemand(youngerArrival), 'younger offer settlement')).slice(from);
      const youngerOffer = blockedYounger.find(row => row.kind === 'offer' && row.arrivedAt === youngerArrival);
      assert.ok(blockedYounger.some(row => row.kind === 'settled' && row.attemptId === youngerOffer.attemptId
        && row.preGrant === true), 'the younger request cannot refill the genuinely freed gigabyte');
      assert.equal(workCounts(blockedYounger).transfers, 0);
      assert.equal((await worker.native.brokerStatus()).activeCount, memoryHolderCount - 1,
        'the retained head owns no active slot');

      if (mode === 'withdraw') {
        older.child.kill('SIGTERM');
        assert.deepEqual(await older.closed, [130, null], older.output.join(''));
      } else {
        for (const release of occupied) release();
        occupied.length = 0;
        const { socket } = await older.beforeExit(openOlder, 'older grant');
        const granted = (await readWire()).slice(from);
        assert.deepEqual(granted.filter(row => row.kind === 'broker-grant').map(row => row.arrivedAt), [olderArrival]);
        assert.deepEqual(granted.filter(row => row.kind === 'broker-acquire' && row.arrivedAt === olderArrival)
          .map(row => [row.capacityWatchId, row.capacityHeadId]),
        Array(2).fill([headAcquire.capacityWatchId, headAcquire.capacityHeadId]));
        socket.end();
        assert.deepEqual(await older.closed, [0, null], older.output.join(''));
      }
      const { socket } = await younger.beforeExit(openYounger, 'younger grant');
      const progress = (await readWire()).slice(from);
      if (mode === 'withdraw') {
        const dropped = progress.findIndex(row => row.kind === 'broker-head-dropped'
          && row.capacityHeadId === headAcquire.capacityHeadId);
        assert.ok(dropped >= 0);
        const grant = progress.findIndex(row => row.kind === 'broker-grant' && row.arrivedAt === youngerArrival);
        assert.ok(grant > dropped);
        assert.equal(workCounts(progress).transfers, 1);
      }
      assert.equal(workCounts(progress).newScopeSshStarts, 1, 'the waiting callers share one worker carrier');
      socket.end();
      assert.deepEqual(await younger.closed, [0, null], younger.output.join(''));
      for (const release of occupied) release();
      await waitForWire(rows => rows.slice(from).some(row => row.kind === 'scope-closed'), scenario.signal);
    });
  }

  clients.length = 0;
  for (const candidate of workers) assert.ok((await candidate.native.brokerStatus()).unreservedMemoryKiB < gib,
    'each worker has observed the memory shortage before the parked cohort arrives');
  await rm(diskInitiallyRoomy, { force: true });
  await Promise.all([wireTrace, endpointTrace, selectorTrace, payloadRuns].map(file => writeFile(file, '')));

  const initialCohortStartedAt = performance.now();
  await submit(0, { large: true, queueFirst: true });
  await submit(1);
  await submit(2, { allWorkers: false, queueFirst: true, requiredTools: 'go' });
  for (let index = 3; index < count; index += 1) await submit(index);

  // Measure the overlapping AUTO cohort only after all refusal lifetimes retire.
  const initialOfferCount = count + (count - 1);
  const parkedOffers = waitForWire(rows =>
    rows.filter(row => row.kind === 'settlement-forwarded').length >= initialOfferCount);
  await Promise.race(clients.map(client => client.beforeExit(parkedOffers, 'initial offers settling')));
  const status = await waitForParked();
  const parked = await readWire();
  assert.equal(parked.filter(refused).length, initialOfferCount);
  const unusedRoots = new Set(parked.filter(row => row.kind === 'broker-acquire').map(row => row.diskScratch));
  // The queued priority pair and the Go probe still need native custody.
  const nativeOffers = parked.filter(row => row.kind === 'offer' && row.queueFirst);
  assert.equal(unusedRoots.size, nativeOffers.length);
  for (const root of unusedRoots) {
    assert.ok(root, 'the disk reservation needs its private scratch path before admission');
    assert.equal(existsSync(root), false, 'a refused attempt must release its reserved empty root');
  }
  const goScratch = parked.find(row => row.kind === 'broker-acquire' && row.arrivedAt === arrival + 2)?.diskScratch;
  assert.ok(goScratch, 'the Go-only offer must reach the broker');
  assert.equal(parked.some(row => row.kind === 'go-executed'), false, 'checking Go only resolves an executable');
  assert.equal(parked.some(row => row.kind === 'scratch-census' && row.path === goScratch), false,
    'a refused Go-only offer should release its empty scratch without a process census');
  assert.equal(parked.filter(row => row.kind === 'scratch-census' && unusedRoots.has(row.path)).length, 0,
    'an unlaunched exact attempt should not scan all worker processes to release empty scratch');
  assert.deepEqual(workCounts(parked), { offers: initialOfferCount,
    brokerAcquires: nativeOffers.length, workerChildren: nativeOffers.length,
    transfers: 0, brokerGrants: 0, scopeGrants: 0, newScopeSshStarts: workers.length });
  const attempts = kind => parked.filter(row => row.kind === kind).map(row => `${row.worker}:${row.attemptId}`).sort();
  assert.deepEqual(attempts('worker-child'), nativeOffers.map(row => `${row.worker}:${row.attemptId}`).sort());
  assert.equal(parked.filter(row => row.kind === 'broker-memory').length, initialOfferCount - nativeOffers.length);
  const offersByArrival = new Map();
  const forwarded = new Set();
  const nominations = new Set(parked.filter(row => ['broker-memory', 'broker-acquire'].includes(row.kind) && row.capacityHeadId)
    .map(row => row.capacityOfferId));
  const retained = new Set(parked.filter(row => row.kind === 'settled' && row.capacityHeadHeld)
    .map(row => row.attemptId));
  for (const row of parked) {
    if (row.kind === 'settlement-forwarded') forwarded.add(row.attemptId);
    if (row.kind !== 'offer') continue;
    const offers = offersByArrival.get(row.arrivedAt) ?? [];
    assert.ok(offers.every(offer => forwarded.has(offer.attemptId)), 'the same request cannot have overlapping native offers');
    offers.push(row);
    offersByArrival.set(row.arrivedAt, offers);
  }
  assert.equal(offersByArrival.size, count);
  for (const [arrivedAt, offers] of offersByArrival) {
    assert.deepEqual(offers.map(row => row.worker).sort(), arrivedAt === arrival + 2 ? ['nl1'] : ['nl1', 'nl3']);
    if (retained.has(offers[0].attemptId) && offers[1]) {
      assert.equal(nominations.has(offers[1].attemptId), false, 'a still-retained head cannot have a second nomination');
    }
  }
  for (const kind of ['scope-start', 'broker-watch-connected', 'broker-watch-baseline']) {
    assert.deepEqual(parked.filter(row => row.kind === kind).map(row => row.worker).sort(), ['nl1', 'nl3']);
  }
  assert.equal(parked.filter(row => ['grant', 'git-push', 'git-query', 'worker-command', 'payload'].includes(row.kind)).length, 0);
  assert.equal(await readFile(payloadRuns, 'utf8'), '');
  assert.equal(status.pendingExact, count);
  assert.equal(status.exactWorkers, workers.length);
  assert.equal(status.exactAttempts, 0);
  const endpointQueries = async () => (await readFile(endpointTrace, 'utf8')).trim().split('\n').filter(Boolean);
  assert.deepEqual(await endpointQueries(), ['--execution-worker-endpoints=focused-validation-ui',
    ...Array(count - 1).fill('--execution-worker-endpoints=focused-validation')]);

  const readPssKiB = async pid => {
    const smaps = await readFile(`/proc/${pid}/smaps_rollup`, 'utf8');
    const match = /^Pss:\s+(\d+)/mu.exec(smaps);
    assert.ok(match, `missing PSS for PID ${pid}`);
    return Number(match[1]);
  };
  const childrenOf = async pid => {
    const children = await readFile(`/proc/${pid}/task/${pid}/children`, 'utf8');
    return children.trim().split(/\s+/u).filter(Boolean).map(Number);
  };
  const nodeBinary = await readlink('/proc/self/exe');
  const measureTree = async pid => {
    try {
      const [executable, pssKiB, children] = await Promise.all([
        readlink(`/proc/${pid}/exe`), readPssKiB(pid), childrenOf(pid),
      ]);
      return [{ node: executable === nodeBinary, pssKiB }, ...(await Promise.all(children.map(measureTree))).flat()];
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ESRCH') return [];
      throw error;
    }
  };
  const summarizeTree = rows => ({
    nodeProcesses: rows.filter(row => row.node).length,
    nodePssKiB: rows.filter(row => row.node).reduce((sum, row) => sum + row.pssKiB, 0),
    custodyProcesses: rows.filter(row => !row.node).length,
    custodyPssKiB: rows.filter(row => !row.node).reduce((sum, row) => sum + row.pssKiB, 0),
  });
  const submitterPids = clients.map(({ child }) => child.pid);
  for (const pid of submitterPids) {
    const extraChildren = (await childrenOf(pid)).filter(child => child !== status.pid);
    assert.deepEqual(extraChildren, [], `parked submitter ${pid} has a per-request child`);
  }
  const scopeStarts = parked.filter(row => row.kind === 'scope-start');
  const scopePids = scopeStarts.map(row => row.pid);
  const sampleWorkerScopes = () => Promise.all(scopeStarts.map(async ({ worker, workerPid }) =>
    ({ worker, ...summarizeTree(await measureTree(workerPid)) })));
  assert.equal(new Set([...submitterPids, status.pid, ...scopePids]).size, count + 1 + scopePids.length);
  const sumPss = async pids => (await Promise.all(pids.map(readPssKiB))).reduce((sum, pss) => sum + pss, 0);
  const submitterPssKiB = await sumPss(submitterPids);
  const controllerPssKiB = await readPssKiB(status.pid);
  const scopePssKiB = await sumPss(scopePids);
  const totalPssKiB = submitterPssKiB + controllerPssKiB + scopePssKiB;
  const idleWorkerScopes = await sampleWorkerScopes();
  assert.ok(idleWorkerScopes.every(scope => scope.nodeProcesses === 1), 'each idle worker retains only its shared Node driver');
  const historicalRealControllerPssKiB = 173488;
  t.diagnostic(JSON.stringify({ kind: 'exact-parked-comparison',
    initialCohortMilliseconds: Math.round(performance.now() - initialCohortStartedAt),
    overlappingRequests: count - 1, pinnedRequests: 1,
    brokerWatchHandshakes: parked.filter(row => row.kind === 'broker-watch-connected').length,
    ...workCounts(parked),
    historicalRealController: { bashProcesses: count, sshProcesses: count, pssKiB: historicalRealControllerPssKiB },
    candidate: { publicCliSubmitters: count, submitterProcesses: count,
      submitterPssKiB, controllerProcesses: 1, controllerPssKiB,
      fixtureSshProcesses: scopePids.length, fixtureSshPssKiB: scopePssKiB,
      totalProcesses: count + 1 + scopePids.length, totalPssKiB },
    idleWorkerScopes,
  }));

  const beforeFallingMemory = await readWire();
  assert.equal(beforeFallingMemory.filter(row => row.kind === 'offer').length, initialOfferCount,
    'parked refusals do not trigger more offers');
  const blockedWorker = workers[0]; // All 100 parked requests are eligible here.
  const observeHostMemory = async (hostAvailableMemoryKiB, activeCount = 0) => {
    const worker = blockedWorker;
    const sampled = watch(worker.native.resourceSamplesPath);
    const events = on(sampled, 'change', { signal: t.signal });
    try {
      await setAvailable(worker, blockedWorkerBudgetKiB, hostAvailableMemoryKiB);
      for (;;) {
        // The serialized broker sample sees the observation only after the
        // preceding queue pass writes any watch frame. The producer's socket
        // write trace therefore catches a wake even before it reaches SSH.
        const snapshot = await worker.native.brokerStatus();
        if (snapshot.hostAvailableMemoryKiB === hostAvailableMemoryKiB) {
          assert.equal(snapshot.activeCount, activeCount);
          return { hostAvailableMemoryKiB, unreservedMemoryKiB: snapshot.unreservedMemoryKiB };
        }
        await events.next();
      }
    } finally { sampled.close(); await events.return(); }
  };
  const fallingSamples = [];
  for (const hostAvailableMemoryKiB of fallingHostKiB) {
    fallingSamples.push(await observeHostMemory(hostAvailableMemoryKiB));
  }
  assert.ok(fallingSamples.every(sample =>
    sample.hostAvailableMemoryKiB < focusedTurnFitsKiB && sample.unreservedMemoryKiB < gib));
  const afterFalling = await readWire();
  const whileFalling = afterFalling.slice(beforeFallingMemory.length);
  const fallingWork = workCounts(whileFalling);
  const fallingBrokerWakes = whileFalling.filter(row => row.kind === 'broker-wake-emitted'
    && row.root === workers[0].native.admissionRoot).length;
  t.diagnostic(JSON.stringify({ kind: 'exact-falling-memory-while-blocked', eligible: count,
    samples: fallingSamples, brokerCapacityEvents: fallingBrokerWakes, ...fallingWork }));
  assert.equal(fallingBrokerWakes, 0, 'non-fit falling samples do not enqueue a worker wake');
  assert.deepEqual(fallingWork, { offers: 0, brokerAcquires: 0, workerChildren: 0, transfers: 0,
    brokerGrants: 0, scopeGrants: 0, newScopeSshStarts: 0 });
  assert.equal((await waitForParked()).pendingExact, count);

  const reboundStartedAt = performance.now();
  const heldAck = payloadFor('hold-ack');
  const youngerArrival = arrival + count + 1;
  const younger = await startClient([publicRunner, ...inputArgs(count + 1, 'focused-validation')], {
    ...monitoredEnv, EXACT_FIXTURE_HOLD_ACK: '1', HAPPIER_COMMIT_TYPECHECK_WORKERS: blockedWorker.name,
    HAPPIER_COMMIT_GATE_ARRIVED_AT: String(youngerArrival),
  }, { signal: t.signal });
  const { socket: ack, messages: ackMessages } = await younger.beforeExit(heldAck, 'held acknowledgement');
  t.after(() => { ackMessages.close(); ack.destroy(); });
  assert.deepEqual(workCounts((await readWire()).slice(afterFalling.length)), fallingWork,
    'the controller offer to the younger caller never reached the old broker');
  blockedWorker.disconnectCapacitySubscriber();
  const reconnected = (await waitForWire(rows => {
    const after = rows.slice(afterFalling.length);
    return after.some(row => row.kind === 'broker-watch-baseline' && row.worker === blockedWorker.name)
      && after.some(row => row.kind === 'unknown' && row.worker === blockedWorker.name);
  })).slice(afterFalling.length);
  assert.deepEqual(reconnected.filter(row => row.kind === 'broker-watch-connected').map(row => row.worker), ['nl1']);
  assert.ok(reconnected.some(row => row.kind === 'unknown' && row.worker === blockedWorker.name
    && row.code === 'worker-admission-broker-disconnected'
    && row.pid === scopeStarts.find(scope => scope.worker === blockedWorker.name).pid));
  const watchId = parked.find(row => row.kind === 'broker-watch-baseline' && row.worker === blockedWorker.name).capacityWatchId;
  const newBaseline = reconnected.find(row => row.kind === 'broker-watch-baseline');
  assert.equal(newBaseline.capacityChanged, false);
  assert.equal(newBaseline.capacityWatchSequence, 0);
  assert.ok(watchId && newBaseline.capacityWatchId && newBaseline.capacityWatchId !== watchId);
  await waitForWire(rows => rows.slice(afterFalling.length).some(row =>
    row.kind === 'controller-watch-baseline' && row.capacityWatchId === newBaseline.capacityWatchId));
  ack.end();
  await waitForWire(rows => rows.slice(afterFalling.length).filter(row =>
    refused(row) && row.worker === blockedWorker.name).length >= count + 1);
  younger.child.kill('SIGTERM');
  assert.deepEqual(await younger.closed, [130, null]);

  const partialRecovery = await observeHostMemory(partiallyRecoveredHostKiB);
  assert.ok(partialRecovery.hostAvailableMemoryKiB > fallingSamples.at(-1).hostAvailableMemoryKiB);
  assert.ok(partialRecovery.hostAvailableMemoryKiB < focusedTurnFitsKiB);
  assert.equal((await waitForParked()).pendingExact, count);
  const beforeWake = await readWire();
  const rebound = beforeWake.slice(afterFalling.length);
  const firstOffers = parked.filter(row => row.kind === 'offer' && row.worker === blockedWorker.name);
  const expectedOrder = [...firstOffers].sort((a, b) => Number(b.queueFirst) - Number(a.queueFirst)
    || a.arrivedAt - b.arrivedAt).map(row => row.arrivedAt);
  const reboundOffers = rebound.filter(row => row.kind === 'offer');
  await t.test('a caller acknowledging after reconnect follows the older rearmed offers', () => {
    assert.deepEqual(reboundOffers.map(row => [row.worker, row.arrivedAt]),
      [...expectedOrder, youngerArrival].map(arrivedAt => [blockedWorker.name, arrivedAt]));
  });
  assert.ok(rebound.filter(row => ['broker-memory', 'broker-acquire'].includes(row.kind))
    .every(row => row.capacityWatchId === newBaseline.capacityWatchId));
  assert.ok(rebound.every(row => row.kind !== 'broker-wake-emitted'),
    'reconnect baseline and partial recovery below the focused reservation emit no named edge');
  const { attemptId: youngerAttemptId } = reboundOffers.find(row => row.arrivedAt === youngerArrival);
  const isYounger = row => row.attemptId === youngerAttemptId || row.arrivedAt === youngerArrival;
  const youngerWork = workCounts(rebound.filter(isYounger));
  const orderedRebindWork = workCounts(rebound.filter(row => !isYounger(row)));
  assert.deepEqual(youngerWork, { ...fallingWork, offers: 1 });
  assert.deepEqual(orderedRebindWork, { ...fallingWork, offers: count, brokerAcquires: 2, workerChildren: 2 });
  t.diagnostic(JSON.stringify({ kind: 'exact-ordered-broker-rebind', worker: blockedWorker.name,
    reboundMilliseconds: Math.round(performance.now() - reboundStartedAt),
    partialRecovery, rebound: orderedRebindWork, newCaller: youngerWork }));

  const endpointQueriesBeforeWake = await endpointQueries();
  assert.equal(endpointQueriesBeforeWake.length, count + 1);
  const wakeStartedAt = performance.now();
  const gateOpened = payloadFor(2);
  const delayedWake = blockedWorker.delayNextCapacityWake(frame =>
    frame.capacityChanged === true && frame.capacityReason === 'memory', t.signal);
  const recoveredSample = await observeHostMemory(totalMemoryKiB);
  const { frame, deliver: deliverWake } = await delayedWake;
  assert.equal(frame.capacityReason, 'memory');
  assert.ok(recoveredSample.hostAvailableMemoryKiB >= focusedTurnFitsKiB
    && recoveredSample.unreservedMemoryKiB >= gib);
  const beforeDelivery = (await readWire()).slice(beforeWake.length);
  assert.deepEqual(workCounts(beforeDelivery), fallingWork,
    'the sampled host-memory recovery leaves callers parked until the real wake arrives');
  deliverWake();
  const { socket: recoveredPayload } = await clients[2].beforeExit(gateOpened, 'recovered payload');
  t.after(() => recoveredPayload.destroy());
  const recovery = (await readWire()).slice(beforeWake.length);
  const recoveryGrants = recovery.filter(row => row.kind === 'grant');
  assert.deepEqual(recoveryGrants.map(row => row.worker), ['nl1']);
  const recoveryOffer = recovery.find(row =>
    row.kind === 'offer' && row.attemptId === recoveryGrants[0].attemptId);
  assert.deepEqual([recoveryOffer.worker, recoveryOffer.arrivedAt, recoveryOffer.queueFirst, recoveryOffer.className],
    ['nl1', arrival + 2, true, 'focused-validation']);
  const recoveryAttempts = recovery.filter(row => row.kind === 'offer');
  assert.ok(recoveryAttempts.every(row => row.worker === 'nl1'));
  assert.equal(new Set(recoveryAttempts.map(row => row.arrivedAt)).size, recoveryAttempts.length);
  const recoveryPush = recovery.findIndex(row => row.kind === 'git-push');
  assert.ok(recoveryPush > recovery.indexOf(recoveryGrants[0]), 'the worker grants before Git transfer');
  const recoveredCapacity = await blockedWorker.native.brokerStatus();
  const grantedRoot = recovery.find(row => row.kind === 'broker-acquire' && row.worker === recoveryOffer.worker
    && row.arrivedAt === recoveryOffer.arrivedAt)?.diskScratch;
  assert.ok(grantedRoot);
  assert.deepEqual(recovery.find(row => row.kind === 'admitted-scratch'),
    { kind: 'admitted-scratch', root: grantedRoot, tmpdir: grantedRoot });
  assert.ok(existsSync(join(grantedRoot, '.happier-test-temp-owner')), 'launched scratch needs a registered owner');
  assert.equal(recoveredCapacity.activeCount, 1);
  assert.ok(recoveredCapacity.reservedMemoryKiB >= gib);
  assert.equal(recoveredCapacity.reservedCpuCores, 1);
  assert.equal(await readFile(payloadRuns, 'utf8'), 'GREEN\n');
  const activeStageChildren = await childrenOf(clients[2].child.pid);
  t.diagnostic(JSON.stringify({ kind: 'exact-active-phase-resident',
    controllerStage: summarizeTree((await Promise.all(activeStageChildren.map(measureTree))).flat()),
    workerScopes: await sampleWorkerScopes(),
  }));
  // Restore host pressure while the admitted test is still holding its slot.
  // This isolates a single execution while the remaining cohort stays parked.
  await observeHostMemory(fallingHostKiB.at(-1), 1);
  recoveredPayload.end();
  assert.deepEqual(await clients[2].closed, [0, null], clients[2].output.join(''));
  await waitForParked(count - 1);
  const recoveredRows = (await waitForWire(rows => {
    const visible = rows.slice(beforeWake.length);
    const settled = new Set(visible.filter(row => row.kind === 'settled').map(row => row.attemptId));
    return visible.every(row => row.kind !== 'offer' || settled.has(row.attemptId));
  })).slice(beforeWake.length);
  assert.ok(recoveredRows.some(row => row.kind === 'scratch-census' && row.path === grantedRoot),
    'an admitted payload still needs the full live-reference check');
  assert.equal(existsSync(grantedRoot), false);
  const recoveryWork = workCounts(recoveredRows);
  // A younger offer can still be spawning when the first payload connects.
  // Compare only a snapshot with a terminal outcome for each visible offer.
  assert.equal(recoveryWork.brokerAcquires, 1);
  assert.equal(recoveryWork.workerChildren, 1);
  assert.equal(recoveryWork.brokerGrants, 1);
  assert.equal(recoveryWork.scopeGrants, 1);
  assert.equal(recoveryWork.transfers, 1);
  assert.equal(recoveryWork.newScopeSshStarts, 0);
  assert.equal(await readFile(payloadRuns, 'utf8'), 'GREEN\n');
  assert.deepEqual(await endpointQueries(), endpointQueriesBeforeWake, 'a capacity wake does not requery endpoints');
  const afterPhaseWorkerScopes = await sampleWorkerScopes();
  assert.deepEqual(afterPhaseWorkerScopes.map(scope => scope.nodeProcesses),
    idleWorkerScopes.map(scope => scope.nodeProcesses),
    'terminal phase releases the admitted worker Node processes while other callers remain parked');
  t.diagnostic(JSON.stringify({ kind: 'exact-falling-memory-recovered', worker: blockedWorker.name,
    recoveredSample, ...recoveryWork, pending: count - 1,
    fixtureWakeMs: Math.round(performance.now() - wakeStartedAt), workerScopes: afterPhaseWorkerScopes,
  }));

  // The remaining scenarios exercise specific ordering and refusal bounds.
  // Retire the other overlapping callers before releasing the alternate.
  for (const { child } of clients.slice(3, count)) child.kill('SIGTERM');
  for (const { closed } of clients.slice(3, count)) assert.deepEqual(await closed, [130, null]);
  await waitForParked(2);

  await exerciseAlternateWake(clients[1], 'GREEN\nGREEN\n');

  // The current disk-phase producer belongs to an active entry-load slot.
  // Hold one through the real native client, then release only its disk.
  const diskWorker = workers[1];
  const { native, home } = diskWorker;
  const diskScratch = join(home, 'holder-scratch');
  await mkdir(diskScratch, { mode: 0o700 });
  await waitForWorkerSlotCount(diskWorker, 0, t.signal);
  const diskHolder = await startHolders(t, diskWorker, { className: 'gate-entry-loads', floorKiB: 10, diskScratch });
  await writeFile(diskInitiallyRoomy, '');
  const diskStart = (await readWire()).length;
  const diskPayloadOpened = payloadFor(count);
  const disk = await submit(count);
  const diskAttempt = rows => rows.find(row => row.kind === 'offer' && row.worker === 'nl3'
    && row.arrivedAt === arrival + count);
  const diskRefusal = rows => rows.find(row => row.attemptId === diskAttempt(rows)?.attemptId
    && refused(row) && row.capacityReason === 'disk');
  await disk.beforeExit(waitForWire(rows => diskRefusal(rows.slice(diskStart))), 'disk refusal');
  const beforeRelease = await workers[1].native.brokerStatus();
  assert.equal(beforeRelease.activeCount, 1);
  assert.equal(beforeRelease.waitingCount, 0);
  const blocked = (await readWire()).slice(diskStart);
  assert.equal(blocked.filter(row => row.kind === 'offer' && row.worker === 'nl3'
    && row.arrivedAt === arrival + count).length, 1);
  assert.ok(blocked.every(row => row.kind !== 'broker-wake-emitted' || row.capacityReason !== 'disk'));
  assert.equal(diskRefusal(blocked).capacityWatchArmed, true);
  await writeFile(releaseDiskMarker, '');
  await diskHolder.idleDisk();
  const { socket: diskPayload } = await disk.beforeExit(diskPayloadOpened, 'disk recovery');
  t.after(() => diskPayload.destroy());
  const diskWire = (await readWire()).slice(diskStart);
  const refusedAttempt = diskRefusal(blocked);
  assert.equal(refusedAttempt.code, 'HSTACK_DISK_UNAVAILABLE');
  assert.equal(refusedAttempt.blockingOfferSlotId, undefined, 'the disk blocker is an admitted holder');
  assert.ok(diskWire.some(row => row.kind === 'broker-ready' && row.worker === 'nl3' && row.arrivedAt === arrival + count));
  const delivered = diskWire.findIndex(row => row.kind === 'settlement-forwarded'
    && row.capacityReason === 'disk' && row.attemptId === refusedAttempt.attemptId);
  assert.ok(delivered > diskWire.indexOf(diskRefusal(diskWire)));
  const diskEdge = diskWire.slice(0, delivered).findLast(row => row.worker === 'nl3');
  assert.deepEqual([diskEdge.kind, diskEdge.capacityReason], ['edge', 'disk']);
  assert.ok(diskEdge.capacityWatchSequence > refusedAttempt.capacityWatchSequence);
  const retries = diskWire.slice(delivered + 1).filter(row =>
    row.kind === 'offer' && row.worker === 'nl3' && row.arrivedAt === arrival + count);
  assert.equal(retries.length, 1);
  assert.notEqual(retries[0].attemptId, refusedAttempt.attemptId);
  assert.ok(diskWire.some(row => row.kind === 'grant' && row.attemptId === retries[0].attemptId));
  assert.ok(diskWire.slice(delivered).filter(row => row.kind === 'offer')
    .every(row => row.worker === 'nl3' && row.arrivedAt === arrival + count),
  'disk-idle wakes the disk-blocked demand without retrying the resident memory-blocked demand');
  assert.equal(diskWire.filter(row => row.kind === 'scope-start').length, 0);
  assert.equal((await workers[1].native.brokerStatus()).activeCount, 2);
  t.diagnostic(JSON.stringify({ kind: 'exact-disk-release-during-retirement', attempts: 2,
    activeBeforeRelease: beforeRelease.activeCount, waitingBeforeRelease: beforeRelease.waitingCount,
    ...workCounts(diskWire.slice(delivered - 1)) }));
  diskPayload.end();
  assert.deepEqual(await diskHolder.close(), [0, null]);
  assert.deepEqual(await disk.closed, [0, null], disk.output.join(''));
  await waitForWorkerSlotCount(diskWorker, 0, t.signal);
  // The disk scenario narrowed the filesystem at ready. Restore room for the
  // provisional reservation and the exact grant to coexist during memory relief.
  await writeFile(diskInitiallyRoomy, '');

  // A foreign provisional slot can continue while another real capacity change
  // clears the refused demand. Exercise that and the exact slot's retirement.
  for (const [id, release] of [[count + 3, 'memory'], [count + 4, 'slot']]) {
    const provisional = createConnection(brokerAddress(native.admissionRoot));
    t.after(() => provisional.destroy());
    const reservation = createInterface({ input: provisional, signal: t.signal });
    await once(provisional, 'connect', { signal: t.signal });
    provisional.write(JSON.stringify({
      kind: 'acquire', className: 'validation', resourceClass: 'focused-validation',
      noWait: true, cpuCost: 1, floorKiB: gib, pid: process.pid,
      repoDir: home, cacheBaseDir: home, locks: [],
    }) + '\n');
    const [reservationLine] = await once(reservation, 'line', { signal: t.signal });
    const offered = JSON.parse(reservationLine);
    assert.equal(offered.kind, 'reserved', JSON.stringify({ reason: offered.reason, cause: offered.cause }));
    const provisionalStart = (await readWire()).length;
    const provisionalPayloadOpened = payloadFor(id);
    // A UUID retirement edge belongs to an ordinary bound. An aged,
    // nominated head instead wakes when its admission reason clears.
    const queuedAt = release === 'slot' ? Date.now() : arrival + id;
    const waiting = release === 'slot'
      ? await startClient([publicRunner, ...inputArgs(id, 'focused-validation')], {
        ...callerEnv, HAPPIER_COMMIT_TYPECHECK_WORKERS: diskWorker.name,
        HAPPIER_COMMIT_GATE_ARRIVED_AT: String(queuedAt),
      })
      : await submit(id);
    const offersForDemand = rows => rows.filter(row =>
      row.kind === 'offer' && row.worker === diskWorker.name && row.arrivedAt === queuedAt);
    const provisionalRefusal = rows => rows.find(row =>
      refused(row) && row.blockingOfferSlotId && row.attemptId === offersForDemand(rows)[0]?.attemptId);
    const observedBlock = await waiting.beforeExit(waitForWire(rows => provisionalRefusal(rows.slice(provisionalStart))),
      'provisional refusal');
    const blockedByOffer = provisionalRefusal(observedBlock.slice(provisionalStart));
    assert.equal(blockedByOffer.code, 'HSTACK_MEMORY_BUSY');
    assert.equal(blockedByOffer.capacityReason, 'memory');

    if (release === 'memory') await setAvailable(workers[1], 2560 * 1024);
    else provisional.destroy();
    const { socket: afterRelief } = await waiting.beforeExit(provisionalPayloadOpened, 'provisional recovery');
    t.after(() => afterRelief.destroy());
    const provisionalWire = (await readWire()).slice(provisionalStart);
    const refusalAt = provisionalWire.indexOf(provisionalRefusal(provisionalWire));
    const settledAt = provisionalWire.findIndex(row => row.kind === 'settlement-forwarded'
      && row.worker === diskWorker.name && row.attemptId === blockedByOffer.attemptId);
    const settled = provisionalWire[settledAt];
    const reliefAt = provisionalWire.findIndex(row => row.worker === diskWorker.name
      && row.capacityWatchSequence === settled?.capacityWatchSequence && (release === 'memory'
        ? row.kind === 'edge' && row.capacityReason === 'memory'
        : row.kind === 'offer-retired' && row.retiredOfferSlotId === blockedByOffer.blockingOfferSlotId));
    assert.ok(refusalAt >= 0 && reliefAt > refusalAt && settledAt > reliefAt,
      JSON.stringify({ release, refusalAt, reliefAt, settledAt, blockedByOffer, settled }));
    assert.ok(provisionalWire[reliefAt].capacityWatchSequence > blockedByOffer.capacityWatchSequence);
    const reoffers = offersForDemand(provisionalWire);
    assert.equal(reoffers.length, 2);
    assert.notEqual(reoffers[1].attemptId, blockedByOffer.attemptId);
    const retriedAt = provisionalWire.indexOf(reoffers[1]);
    const grantAt = provisionalWire.findIndex(row => row.kind === 'grant' && row.attemptId === reoffers[1].attemptId);
    const pushAt = provisionalWire.findIndex(row => row.kind === 'git-push' && row.worker === diskWorker.name);
    assert.ok(retriedAt > settledAt && grantAt > retriedAt && pushAt > grantAt);
    assert.equal(workCounts(provisionalWire).transfers, 1);
    assert.equal((await workers[1].native.brokerStatus()).activeCount, release === 'memory' ? 2 : 1);
    if (release === 'memory') {
      assert.ok(provisionalWire.every(row => row.retiredOfferSlotId !== blockedByOffer.blockingOfferSlotId));
      await setAvailable(diskWorker, 1536 * 1024);
      provisional.destroy();
      await waitForWorkerSlotCount(diskWorker, 1, t.signal);
    }
    assert.equal(provisionalWire.filter(row => row.kind === 'scope-start').length, 0);
    t.diagnostic(JSON.stringify({ kind: 'exact-provisional-blocker-relief', release, ...workCounts(provisionalWire),
      matchedOffers: reoffers.length }));
    afterRelief.end();
    assert.deepEqual(await waiting.closed, [0, null], waiting.output.join(''));
    assert.ok(Buffer.concat(waiting.output).includes(Buffer.from([0xff, 0x0a])));
    await waitForWorkerSlotCount(diskWorker, 0, t.signal);
  }

  // Undo the synthetic host pressure before testing Docker fallback. Either
  // peer must fit the small payload when the other's daemon refuses it.
  await observeHostMemory(totalMemoryKiB);
  assert.equal(await readFile(dockerTrace, 'utf8'), '', 'offers without Docker requirements do not probe the daemon');
  const toolStart = (await readWire()).length;
  const queryCountBeforeTool = (await endpointQueries()).length;
  const toolPayloadOpened = payloadFor((count + 1));
  const withTool = await submit(count + 1, { entry: dockerPayload });
  const { socket: toolPayload } = await withTool.beforeExit(toolPayloadOpened, 'Docker payload');
  t.after(() => toolPayload.destroy());
  toolPayload.end();
  assert.deepEqual(await withTool.closed, [0, null], withTool.output.join(''));
  assert.ok(Buffer.concat(withTool.output).includes(Buffer.from([0xff, 0x0a])));
  const toolWire = (await readWire()).slice(toolStart);
  const toolOffers = toolWire.filter(row => row.kind === 'offer' && row.arrivedAt === arrival + count + 1);
  const probes = await readFile(dockerTrace, 'utf8');
  const offered = toolOffers.map(row => row.worker);
  assert.deepEqual([...offered].sort(), ['nl1', 'nl3']);
  assert.deepEqual(probes.trim().split('\n'), offered, 'each offered worker checks its own Docker daemon');
  assert.ok(toolWire.some(row => row.attemptId === toolOffers[0].attemptId && row.ineligible
    && row.code === 'HSTACK_COMMAND_REQUIREMENTS_MISSING'));
  const refusedProbeScratch = toolWire.find(row => row.kind === 'docker-probe' && row.worker === offered[0])?.path;
  assert.ok(refusedProbeScratch, 'the external readiness probe receives command scratch');
  assert.ok(toolWire.some(row => row.kind === 'scratch-census' && row.path === refusedProbeScratch),
    'an external readiness probe keeps full scratch custody even when the offer cannot run');
  assert.equal(existsSync(refusedProbeScratch), false);
  assert.deepEqual(toolWire.filter(row => row.kind === 'broker-acquire' && row.arrivedAt === arrival + count + 1)
    .map(row => row.worker), [offered[1]]);
  assert.deepEqual(toolWire.filter(row => row.kind === 'git-push').map(row => row.worker), [offered[1]]);
  assert.deepEqual((await endpointQueries()).slice(queryCountBeforeTool),
    ['--execution-worker-endpoints=focused-validation']);
  assert.equal(await readFile(selectorTrace, 'utf8'), '');

  const allMissingStart = (await readWire()).length;
  const allMissing = await submit(count + 2, { requiredTools: missingTool });
  assert.deepEqual(await allMissing.closed, [1, null], allMissing.output.join(''));
  assert.match(allMissing.output.join(''), /HSTACK_COMMAND_REQUIREMENTS_MISSING/u);
  const allMissingWire = (await readWire()).slice(allMissingStart);
  assert.deepEqual(allMissingWire.filter(row => row.ineligible).map(row => row.worker).sort(), ['nl1', 'nl3']);
  assert.equal(allMissingWire.filter(row => row.kind === 'broker-acquire' && row.arrivedAt === arrival + count + 2).length, 0);
  assert.equal(allMissingWire.filter(row => ['git-push', 'payload', 'scope-start'].includes(row.kind)).length, 0);
  assert.equal(await readFile(dockerTrace, 'utf8'), probes);
  assert.equal((await readWire()).filter(row =>
    row.kind === 'offer' && row.worker === 'nl3' && row.arrivedAt === arrival + 2).length,
  0, 'a pinned request never broadens to nl3 after a typed refusal');
  for (const { child } of clients) if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  for (const [index, { closed }] of clients.entries()) {
    if (index !== 1 && index !== 2 && index < count) assert.deepEqual(await closed, [130, null]);
  }
  await waitForWire(rows => rows.filter(row => row.kind === 'scope-closed').length === workers.length);


}

// The public runner launches real processes and transfers real Git trees.
// Keep cancellation on the owning test operation, across the entire cohort.
const exactWorkerPoolOptions = { skip: process.platform !== 'linux' };
test('100 exact submitters share worker scopes and transfer only after a real grant',
  exactWorkerPoolOptions, t => exerciseExactWorkerPool(t));

test('a lost native grant retries an eligible peer at the original arrival',
  exactWorkerPoolOptions, t => exerciseExactWorkerPool(t, { lostGrantOnly: true }));

test('a watch rejected before its baseline recovers with both arrivals in order',
  exactWorkerPoolOptions, t => exerciseExactWorkerPool(t, { retiredScopeOnly: true }));

test('a mixed exact capacity wake retries only fitting arrivals while an old worker stays broad',
  exactWorkerPoolOptions, t => exerciseExactWorkerPool(t, { mixedOffersOnly: true }));

test('a stopped exact stdout bounds worker output while a sibling on its carrier completes',
  exactWorkerPoolOptions, t => exerciseExactWorkerPool(t, { outputOnly: true }));

test('interchangeable exact work prefers the less-stalled eligible worker before the grant',
  exactWorkerPoolOptions, t => exerciseExactWorkerPool(t, { ioPlacement: true }));

test('a focused checkout goes directly to the peer with a free writer despite missing pressure data',
  exactWorkerPoolOptions, t => exerciseExactWorkerPool(t, { ioPlacement: true, writerPlacement: true }));

const incumbentController = process.env.HAPPIER_TEST_V3_CONTROLLER_PATH;
for (const historical of [false, true]) test(historical
  ? 'a v3 incumbent keeps its ordinary callers while current exact work uses an independent resident'
  : 'an ordinary controller caller after a source edit receives the edited failing test result', {
  timeout: 15000, skip: process.platform !== 'linux' || (historical && !incumbentController),
}, async t => {
  const { runScheduledExactPhase } = await import('./controller_coalescing.mjs');
  const fixture = await createTempFixture(t, { prefix: 'ce-' });
  const payload = fixture.path('edited.test.mjs');
  const gatePath = fixture.path('s');
  const exactGatePath = fixture.path('x');
  const { binDir } = writeFakeBin({ root: fixture.root, name: 'ssh', content: `#!${process.execPath}
const { createConnection } = require('node:net');
const { createInterface } = require('node:readline');
const scope = createConnection(${JSON.stringify(exactGatePath)});
scope.on('end', () => {
  const send = frame => process.stdout.write(JSON.stringify(frame) + '\\n');
  send({ kind: 'baseline', capacityWatchId: 'fixture-capacity-watch', capacityWatchSequence: 0, offerVersion: 2 });
  const input = createInterface({ input: process.stdin });
  input.on('line', line => {
    const { kind, attemptId } = JSON.parse(line);
    if (kind === 'offer') send({ kind: 'settled', attemptId, status: 64,
      code: 'HSTACK_COMMAND_REQUIREMENTS_MISSING', ineligible: true });
  });
});
` });
  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH}`,
    NODE_TEST_CONTEXT: undefined, HAPPIER_TEST_NODE: process.execPath, HAPPIER_TEST_PAYLOAD: payload,
    HAPPIER_TEST_GATE: gatePath, HAPPIER_STACK_STORAGE_DIR: fixture.root };
  const previousPath = process.env.PATH;
  process.env.PATH = env.PATH;
  t.after(() => { process.env.PATH = previousPath; });
  const exactGate = createServer();
  const exactStarted = once(exactGate, 'connection', { signal: t.signal });
  exactGate.listen(exactGatePath);
  await once(exactGate, 'listening', { signal: t.signal });
  t.after(() => exactGate.close());
  const connections = [];
  const gate = createServer(socket => { connections.push(socket); });
  await new Promise(resolveListen => gate.listen(gatePath, resolveListen));
  t.after(() => { for (const socket of connections) socket.destroy(); gate.close(); });
  const source = valid => `import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createConnection } from 'node:net';
test('edited contract', async () => {
  const socket = createConnection(process.env.HAPPIER_TEST_GATE);
  await once(socket, 'connect');
  console.log('source-loaded');
  await once(socket, 'data');
  socket.end();
  assert.equal(${valid}, true);
});
`;

  const callers = [];
  t.after(() => { for (const caller of callers) if (caller.exitCode === null) caller.kill('SIGTERM'); });
  const start = (entry = owner) => {
    const caller = spawn(process.execPath, [entry, fixture.root, fixture.root, '0', '',
      '"$HAPPIER_TEST_NODE" --test --test-reporter=tap "$HAPPIER_TEST_PAYLOAD"'], {
      env, stdio: ['ignore', 'pipe', 'pipe'],
    });
    callers.push(caller);
    let stdout = '', stderr = '', ready, attached;
    const started = new Promise(resolveStarted => { ready = resolveStarted; });
    const joined = new Promise(resolveJoined => { attached = resolveJoined; });
    caller.stdout.on('data', chunk => {
      stdout += chunk;
      if (stdout.includes('source-loaded')) { ready(); attached(false); }
    });
    caller.stderr.on('data', chunk => {
      stderr += chunk;
      if (stderr.includes('coalesced queued')) attached(true);
    });
    const result = new Promise(resolveExit => caller.once('close', code => resolveExit({ code, stdout, stderr })));
    return { started, joined, result };
  };
  await writeFile(payload, source(true));
  const leader = start(historical ? incumbentController : owner);
  await leader.started;
  await writeFile(payload, source(false));
  const joiner = start();
  assert.equal(await joiner.joined, true);
  const readStatus = (...args) => {
    const observed = spawnSync(process.execPath, [owner, '--status', fixture.root, ...args], { env, encoding: 'utf8' });
    assert.equal(observed.status, 0, observed.stderr);
    return JSON.parse(observed.stdout);
  };
  const before = readStatus();
  assert.equal(before.runningDispatches, 1);
  assert.equal(before.queuedFollowers, 1);
  assert.match(before.socketPath, /\/v3-/u);
  const worker = { name: 'fixture', connection: { alias: 'fixture', cliHomeDir: fixture.root,
    executorRepoDir: repoRoot, remotePath: [binDir, '/usr/bin', '/bin'] } };
  const arrivedAt = Date.now();
  const runExact = id => runScheduledExactPhase({ repo: fixture.root, signal: t.signal,
    request: { id, phase: 'GREEN', arrivedAt, workers: [worker], admission: {} },
    preparePayload: () => assert.fail('an ineligible worker cannot request the exact payload'),
  });
  const exact = runExact('plain-bootstrap');
  void exact.catch(() => {});
  const [scope] = await exactStarted;
  t.after(() => scope.destroy());

  const exactStatus = readStatus('--exact');
  assert.match(exactStatus.socketPath, /\/v18-/u);
  assert.notEqual(exactStatus.pid, before.pid);
  assert.equal(exactStatus.pendingExact, 1);
  assert.equal(exactStatus.runningDispatches, 0);
  const during = readStatus();
  assert.equal(during.pid, before.pid);
  assert.deepEqual(during.dispatchPids, before.dispatchPids);
  assert.equal(during.queuedFollowers, 1);
  assert.equal(connections.length, 1);

  const directory = watch(dirname(exactStatus.socketPath));
  const changes = on(directory, 'change', { signal: t.signal });
  try {
    scope.end();
    const result = await exact;
    assert.equal(result.status, 64, JSON.stringify(result));
    assert.equal(result.code, 'HSTACK_COMMAND_REQUIREMENTS_MISSING');
    for (;;) {
      try { await stat(exactStatus.socketPath); }
      catch (error) { if (error.code === 'ENOENT') break; throw error; }
      await changes.next();
    }
  } finally {
    directory.close();
    await changes.return();
  }
  assert.equal(readStatus().pid, before.pid, 'ordinary callers keep the v3 resident while exact work exits');
  connections[0].write('finish');
  const leaderResult = await leader.result;
  await joiner.started;
  connections[1].write('finish');
  const joinerResult = await joiner.result;
  assert.deepEqual([leaderResult.code, joinerResult.code], [0, 1]);
  assert.match(joinerResult.stdout, /ERR_ASSERTION/);
  assert.equal(connections.length, 2, 'the later caller must execute the edited source');
});

for (const cancelFirst of [false, true]) test(`same current-source entry-load requests share one execution${cancelFirst ? ' after one caller leaves' : ' with every caller'}`, {
  timeout: 15000, skip: process.platform !== 'linux',
}, async t => {
  const fixture = await createTempFixture(t, { prefix: 'entry-coalesce-' });
  const gatePath = fixture.path('s');
  const countPath = fixture.path('count');
  const payload = fixture.path('payload.cjs');
  await writeFile(payload, `const { appendFileSync } = require('node:fs');
const { createConnection } = require('node:net');
appendFileSync(process.argv[2], 'x');
const socket = createConnection(process.argv[3]);
socket.on('connect', () => process.stdout.write('entry-ready\\n'));
socket.on('data', () => socket.end());
`);
  const connections = [];
  const arrivals = [];
  const gate = createServer(socket => { connections.push(socket); arrivals.shift()?.(socket); });
  await new Promise(resolveListen => gate.listen(gatePath, resolveListen));
  t.after(() => { for (const socket of connections) socket.destroy(); gate.close(); });
  const nextConnection = () => new Promise(resolveConnection => arrivals.push(resolveConnection));
  const callers = [];
  t.after(() => { for (const caller of callers) if (caller.exitCode === null) caller.kill('SIGTERM'); });
  const start = () => {
    const caller = spawn(process.execPath, [owner, fixture.root, fixture.root, '0', '',
      '"$HAPPIER_TEST_NODE" "$HAPPIER_TEST_PAYLOAD" "$HAPPIER_TEST_COUNT" "$HAPPIER_TEST_GATE"',
      'reuse-running'], {
      env: { ...process.env, HAPPIER_TEST_NODE: process.execPath, HAPPIER_TEST_PAYLOAD: payload,
        HAPPIER_TEST_COUNT: countPath, HAPPIER_TEST_GATE: gatePath }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    callers.push(caller);
    let stdout = '', stderr = '';
    caller.stdout.on('data', chunk => { stdout += chunk; });
    caller.stderr.on('data', chunk => { stderr += chunk; });
    const result = new Promise(resolveExit => caller.once('close', code => resolveExit({ code, stdout, stderr })));
    return { caller, result };
  };
  const firstConnection = nextConnection();
  const first = start();
  await firstConnection;
  const peers = [1, 2, 3].map(() => start());
  let status;
  do {
    await new Promise(resolveTick => setImmediate(resolveTick));
    status = JSON.parse(spawnSync(process.execPath, [owner, '--status', fixture.root], { encoding: 'utf8' }).stdout);
  } while (status.attachedCallers < 4);
  assert.equal(status.runningDispatches, 1);
  assert.equal(status.queuedFollowers, 0);
  assert.equal(status.attachedCallers, 4);
  assert.equal(status.duplicateCallers, 3);
  assert.equal(connections.length, 1);
  if (cancelFirst) {
    first.caller.kill('SIGTERM');
    assert.equal((await first.result).code, 130);
    const remaining = JSON.parse(spawnSync(process.execPath, [owner, '--status', fixture.root], { encoding: 'utf8' }).stdout);
    assert.equal(remaining.attachedCallers, 3);
    assert.equal(remaining.runningDispatches, 1);
    assert.equal((await readFile(countPath, 'utf8')).length, 1);
  }
  connections[0].write('finish');
  const results = await Promise.all([first.result, ...peers.map(peer => peer.result)]);
  assert.deepEqual(results.map(result => result.code), [cancelFirst ? 130 : 0, 0, 0, 0]);
  assert.equal((await readFile(countPath, 'utf8')).length, 1);
});

test('agent sessions that differ only in transport, scratch and PATH shims share one entry-load execution', {
  timeout: 15000, skip: process.platform !== 'linux',
}, async t => {
  // 2026-11-16 21:50Z: 27 identical `entry-load.mjs` requests ran as 27 groups
  // because each agent session carries its own SSH agent socket, TMPDIR and
  // PATH shim directory. The generated projection supplies the key names.
  const policy = await readFile(join(import.meta.dirname, 'native_command_policy.sh'), 'utf8');
  const names = /^controller_coalescing_environment_names='([^']*)'$/m.exec(policy)[1];
  const fixture = await createTempFixture(t, { prefix: 'cs-' });
  const gatePath = fixture.path('s');
  const countPath = fixture.path('count');
  const payload = fixture.path('payload.cjs');
  await writeFile(payload, `require('node:fs').appendFileSync(process.argv[2], 'x');
const socket = require('node:net').createConnection(process.argv[3]);
socket.on('data', () => socket.end());
`);
  const connections = [];
  const gate = createServer(socket => { connections.push(socket); });
  await new Promise(resolveListen => gate.listen(gatePath, resolveListen));
  t.after(() => { for (const socket of connections) socket.destroy(); gate.close(); });
  const callers = [];
  t.after(() => { for (const caller of callers) if (caller.exitCode === null) caller.kill('SIGTERM'); });
  const start = session => {
    const shims = fixture.path(`shims-${session}`);
    const caller = spawn(process.execPath, [owner, fixture.root, fixture.root, '0', names,
      '"$HAPPIER_TEST_NODE" "$HAPPIER_TEST_PAYLOAD" "$HAPPIER_TEST_COUNT" "$HAPPIER_TEST_GATE"', 'reuse-running'], {
      env: { ...process.env, HAPPIER_TEST_NODE: process.execPath, HAPPIER_TEST_PAYLOAD: payload,
        HAPPIER_TEST_COUNT: countPath, HAPPIER_TEST_GATE: gatePath,
        PATH: `${shims}:${process.env.PATH}`, SSH_AUTH_SOCK: fixture.path(`agent-${session}`),
        TMPDIR: fixture.path(`tmp-${session}`), XDG_RUNTIME_DIR: fixture.path(`run-${session}`) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    callers.push(caller);
    return new Promise(resolveExit => caller.once('close', code => resolveExit(code)));
  };
  await mkdir(fixture.path('shims-a'));
  await mkdir(fixture.path('shims-b'));
  const first = start('a');
  while (connections.length === 0) await new Promise(resolveTick => setTimeout(resolveTick, 10));
  const second = start('b');
  let status;
  do {
    await new Promise(resolveTick => setTimeout(resolveTick, 10));
    status = JSON.parse(spawnSync(process.execPath, [owner, '--status', fixture.root], { encoding: 'utf8' }).stdout);
  } while (status.attachedCallers + status.runningDispatches < 3 && connections.length < 2);
  assert.equal(status.runningDispatches, 1);
  assert.equal(status.duplicateCallers, 1);
  for (const socket of connections) socket.write('finish');
  assert.deepEqual(await Promise.all([first, second]), [0, 0]);
  assert.equal((await readFile(countPath, 'utf8')).length, 1);
});

// Short prefixes keep Unix socket paths valid under worker TMPDIRs.
for (const outcome of ['success', 'failure', 'signal', 'interrupt']) test(`queued controller followers progress after leader ${outcome} with inherited output`, {
  timeout: 15000, skip: process.platform !== 'linux',
}, async t => {
  const fixture = await createTempFixture(t, { prefix: 'cf-' });
  const gatePath = fixture.path('s');
  const payload = fixture.path('payload.cjs');
  await writeFile(payload, `const { spawn } = require('node:child_process');
const socket = require('node:net').connect(process.argv[2]);
// A dispatch lifetime reader inherits output and waits for its parent's EOF.
spawn(process.execPath, ['-e', "process.stdout.write('reader-ready' + String.fromCharCode(10)); process.stdin.resume();"], { stdio: 'inherit' });
socket.on('data', () => process.exit(Number(process.argv[3])));
socket.resume();
`);
  const connections = [];
  const arrivals = [];
  const gate = createServer(socket => {
    connections.push(socket);
    arrivals.shift()?.(socket);
  });
  await new Promise(resolveListen => gate.listen(gatePath, resolveListen));
  t.after(() => { for (const socket of connections) socket.destroy(); gate.close(); });
  const nextConnection = () => new Promise(resolveConnection => arrivals.push(resolveConnection));
  const callers = [];
  let dispatchPids = [];
  t.after(() => {
    for (const caller of callers) if (caller.exitCode === null) caller.kill('SIGTERM');
    // Only this fixture's recorded private process groups are cleanup targets.
    for (const pid of dispatchPids) {
      try { process.kill(-pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
  });
  const start = () => {
    const caller = spawn(process.execPath, [owner, fixture.root, repoRoot, '1', '',
      '"$HAPPIER_TEST_NODE" "$HAPPIER_TEST_PAYLOAD" "$HAPPIER_TEST_GATE" "$HAPPIER_TEST_EXIT"'], {
      env: { ...process.env, HAPPIER_TEST_NODE: process.execPath, HAPPIER_TEST_PAYLOAD: payload,
        HAPPIER_TEST_GATE: gatePath, HAPPIER_TEST_EXIT: outcome === 'success' ? '0' : '7' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    callers.push(caller);
    let stdout = '', stderr = '';
    let ready;
    const started = new Promise(resolveStarted => { ready = resolveStarted; });
    let queued;
    const attached = new Promise(resolveAttached => { queued = resolveAttached; });
    caller.stdout.on('data', chunk => {
      stdout += chunk;
      if (stdout.includes('reader-ready\n')) ready();
    });
    caller.stderr.on('data', chunk => {
      stderr += chunk;
      if (stderr.includes('coalesced queued')) queued();
    });
    const result = new Promise(resolveExit => caller.once('close', resolveExit));
    return { attached, result, started };
  };
  const firstConnection = nextConnection();
  const first = start();
  const leader = await firstConnection;
  await first.started;
  const follower = start();
  await follower.attached;
  const status = () => JSON.parse(spawnSync(process.execPath, [owner, '--status', fixture.root], { encoding: 'utf8' }).stdout);
  const before = status();
  dispatchPids = before.dispatchPids;
  assert.equal(before.runningDispatches, 1);
  assert.equal(before.queuedFollowers, 1);
  const followerConnection = nextConnection();
  if (outcome === 'signal' || outcome === 'interrupt') process.kill(dispatchPids[0], outcome === 'signal' ? 'SIGKILL' : 'SIGINT');
  else leader.write('finish');
  assert.equal(await first.result, outcome === 'signal' ? 137 : outcome === 'interrupt' ? 130 : outcome === 'success' ? 0 : 7);
  const promoted = await followerConnection;
  const after = status();
  dispatchPids = [...dispatchPids, ...after.dispatchPids];
  assert.equal(after.runningDispatches, 1);
  assert.equal(after.queuedFollowers, 0);
  assert.equal(connections.length, 2, 'one queued follower produces exactly one successor dispatch');
  await follower.started;
  promoted.write('finish');
  assert.equal(await follower.result, outcome === 'success' ? 0 : 7);
  if (outcome === 'failure') {
    // An attachment after terminal publication must start fresh rather than
    // wait on the failed leader or its already-finished successor.
    const lateConnection = nextConnection();
    const late = start();
    const lateSocket = await lateConnection;
    dispatchPids.push(...status().dispatchPids);
    await late.started;
    lateSocket.write('finish');
    assert.equal(await late.result, 7);
    assert.equal(connections.length, 3);
  }
});

for (const scenario of ['remote', 'fallback-broker', 'fallback-caller']) test(scenario === 'remote'
  ? 'a controller lifetime reader does not hold AUTO target selection'
  : `late SSH refusal preserves local fallback lifetime after ${scenario === 'fallback-broker' ? 'broker death' : 'last caller cancellation'}`,
{ timeout: 60000, skip: process.platform !== 'linux' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'cs-' });
  const bin = fixture.path('bin');
  await mkdir(bin);
  const executable = (name, source) => writeFile(join(bin, name), source, { mode: 0o755 });
  // Only OS/network boundaries are replaced; classification, projection,
  // coalescing, probe orchestration and command transport stay real.
  await executable('systemctl', '#!/bin/sh\nexit 1\n');
  await executable('mutagen', '#!/bin/sh\nif [ "$2" = list ]; then printf "%s|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|7|ok|0|0\\n" "$3"; fi\n');
  await executable('ssh', `#!/bin/sh
case "$*" in
  *getconf*) printf '8 0 0.1 22000000 20 0 25480397 28311552 0 0 0 0 0 0 0 linux 25480397 28311552\\n' ;;
  *remote_execution_custody.sh*" cancel "*) exit 0 ;;
  *remote_execution_custody.sh*)
    if [ "${scenario}" != remote ]; then
      while [ "$#" -gt 1 ]; do
        if [ "$1" = -E ]; then printf 'ssh: connect to host fixture: Connection refused\\n' > "$2"; break; fi
        shift
      done
      exit 255
    fi
    printf 'native-probe-dispatched\\n'; exit 7 ;;
  *) exit 0 ;;
esac
`);
  const config = fixture.path('dev-targets.json');
  await writeFile(config, JSON.stringify({ version: 3,
    targets: [{ name: 'fixture', platform: 'posix', ssh: 'fixture-host', repoDir: repoRoot,
      cliHomeDir: fixture.root, remotePath: [bin, '/usr/bin', '/bin'] }],
    runtimePlacement: { server: { mode: 'local' }, expo: { mode: 'local' }, daemon: { mode: 'local' } },
    commandExecution: { mode: 'auto', targets: ['fixture'], includeLocal: false, fallback: scenario === 'remote' ? 'error' : 'local' },
  }));
  const environment = { ...process.env, HOME: fixture.root, TMPDIR: fixture.root, XDG_RUNTIME_DIR: fixture.root,
    HAPPIER_EXEC_CONFIG_PATH: config, HAPPIER_STACK_HOME_DIR: fixture.root,
    HAPPIER_STACK_STORAGE_DIR: fixture.root, HAPPIER_HSTACK_DISPATCH_CONTROL: '1',
    PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH}`,
    HAPPIER_TEST_LAUNCHER: join(repoRoot, 'apps/stack/bin/hstack-exec') };
  // This child must select its own target even when the suite runs inside a granted slot.
  for (const name of ['HAPPIER_DEV_TARGET_EXECUTION', 'HAPPIER_HSTACK_EXECUTION',
    'HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT', 'HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN',
    'HAPPIER_CONTROLLER_COALESCED', 'HSTACK_EXEC_CONTROLLER_LIFELINE', 'control_input_pid', 'CI']) delete environment[name];
  // A cold projection execs a fresh shell and clears its background-job table;
  // the live fleet's warm projection must be exercised without that re-entry.
  const projection = spawnSync(process.execPath, [join(import.meta.dirname, 'native_execution_projection.mjs'),
    config, fixture.path('dev-target-exec-v1.sh'), repoRoot], { cwd: repoRoot, env: environment, encoding: 'utf8' });
  assert.equal(projection.status, 0, projection.stderr);
  let connected;
  if (scenario !== 'remote') {
    const gate = createServer();
    const gatePath = fixture.path('f');
    await new Promise(resolveListen => gate.listen(gatePath, resolveListen));
    connected = new Promise(resolveConnection => gate.once('connection', resolveConnection));
    t.after(() => gate.close());
    const payload = fixture.path('fallback.cjs');
    await writeFile(payload, 'const socket = require("node:net").connect(process.argv[2]); socket.resume();\n');
    Object.assign(environment, { HAPPIER_TEST_NODE: process.execPath, HAPPIER_TEST_PAYLOAD: payload, HAPPIER_TEST_GATE: gatePath });
    await executable('probe-command', '#!/bin/sh\nexec "$HAPPIER_TEST_NODE" "$HAPPIER_TEST_PAYLOAD" "$HAPPIER_TEST_GATE"\n');
  }
  const caller = spawn(process.execPath, [owner, fixture.root, repoRoot, '0', '',
    '"$HAPPIER_TEST_LAUNCHER" -- probe-command'], { cwd: repoRoot, env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  caller.stdout.on('data', chunk => { stdout += chunk; });
  caller.stderr.on('data', chunk => { stderr += chunk; });
  t.after(() => { if (caller.exitCode === null) caller.kill('SIGTERM'); });
  const exited = new Promise(resolveExit => caller.once('close', resolveExit));
  if (connected) {
    const socket = await Promise.race([connected, exited.then(code => { throw new Error(`fallback did not start: exit=${code}; ${stderr}`); })]);
    t.after(() => socket.destroy());
    const status = JSON.parse(spawnSync(process.execPath, [owner, '--status', fixture.root], { encoding: 'utf8' }).stdout);
    let settled = false;
    t.after(() => { if (!settled) for (const pid of status.dispatchPids) {
      try { process.kill(-pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    } });
    const closed = new Promise(resolveClose => socket.once('close', resolveClose));
    if (scenario === 'fallback-broker') process.kill(status.pid, 'SIGKILL');
    else caller.kill('SIGTERM');
    assert.equal(await exited, scenario === 'fallback-broker' ? 1 : 130, stderr);
    assert.match(stderr, /no target accepted a command connection; configured fallback=local/);
    await closed;
    settled = true;
    return;
  }
  const code = await exited;
  assert.equal(code, 7, stderr);
  assert.match(stderr, /selected fixture /);
  assert.equal(stdout, 'native-probe-dispatched\n');
});

for (const exitKind of ['payload', 'broker', 'broker-interrupt']) test(`controller lifetime settles after ${exitKind === 'payload' ? 'a local exec completes' : exitKind === 'broker' ? 'broker SIGKILL' : 'broker SIGINT'}`, { timeout: 60000, skip: process.platform !== 'linux' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'cl-' });
  const payload = fixture.path('payload.cjs');
  const gatePath = fixture.path('gate.sock');
  await writeFile(payload, `const socket = require('node:net').connect(process.argv[2]);
socket.once('connect', () => process.stdout.write('started\\n'));
socket.on('end', () => process.exit(7));
socket.resume();
`);
  const gate = createServer();
  await new Promise(resolveListen => gate.listen(gatePath, resolveListen));
  const connected = new Promise(resolveConnection => gate.once('connection', resolveConnection));
  t.after(() => gate.close());
  const caller = spawn(process.execPath, [owner, fixture.root, repoRoot, '0', '',
    '"$HAPPIER_TEST_LAUNCHER" --local --local-reason=fixture-owned-controller-socket -- "$HAPPIER_TEST_NODE" "$HAPPIER_TEST_PAYLOAD" "$HAPPIER_TEST_GATE"'], {
    env: { ...process.env, HAPPIER_TEST_LAUNCHER: join(repoRoot, 'apps/stack/bin/hstack-exec'),
      HAPPIER_TEST_NODE: process.execPath, HAPPIER_TEST_PAYLOAD: payload, HAPPIER_TEST_GATE: gatePath },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  caller.stdout.resume();
  caller.stderr.on('data', chunk => { stderr += chunk; });
  const exited = new Promise(resolveExit => caller.once('close', code => resolveExit(code)));
  t.after(() => { if (caller.exitCode === null) caller.kill('SIGTERM'); });
  const socket = await Promise.race([connected, exited.then(code => { throw new Error(`native payload did not connect: exit=${code}; ${stderr}`); })]);
  t.after(() => socket.destroy());
  const observed = spawnSync(process.execPath, [owner, '--status', fixture.root], { encoding: 'utf8' });
  assert.equal(observed.status, 0);
  const status = JSON.parse(observed.stdout);
  assert.equal(status.dispatchPids.length, 1);
  assert.equal((await stat(dirname(status.socketPath))).mode & 0o777, 0o700);
  assert.equal((await stat(status.socketPath)).mode & 0o777, 0o600);
  assert.equal(spawnSync('flock', ['-n', status.socketPath + '.lock', 'true']).status, 0,
    'bootstrap lock must be released before a job runs or waits for admission');
  let settled = false;
  t.after(async () => {
    if (!settled) for (const pid of status.dispatchPids) {
      try { process.kill(-pid, 'SIGTERM'); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
    await rm(status.socketPath, { force: true });
    await rm(status.socketPath + '.lock', { force: true });
  });
  const closed = new Promise(resolveClose => socket.once('close', resolveClose));
  if (exitKind !== 'payload') {
    // The fixture owns this private repo and the exact observed broker PID.
    process.kill(status.pid, exitKind === 'broker' ? 'SIGKILL' : 'SIGINT');
  } else socket.end();
  assert.equal(await exited, exitKind === 'payload' ? 7 : 1, stderr);
  t.diagnostic(`private ${exitKind} exit observed; awaiting native job socket closure`);
  await closed;
  settled = true;
});
