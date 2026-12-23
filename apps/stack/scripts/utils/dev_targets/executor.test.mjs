// @happier-test-preparation source
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runCaptureResult } from '../proc/proc.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { writeFakeBin } from '../../testkit/core/fake_bin_harness.mjs';
import { resolveMutagenSessionName } from './mutagen_project.mjs';
import { resolveDevTargetMutagenRuntime } from './mutagen_runtime.mjs';
import { readyDevTargetSyncResult as readyListResult } from '../../testkit/core/dev_target_sync.mjs';

import {
  DevTargetSourceNotReadyError,
  inspectDevTargetSync,
  prepareDevTargetSourceCommand,
  openDevTargetExactAdmission,
  runDevTargetDependencyBootstrap,
  runDevTargetWorkspacePreparation,
  runDevTargetCommand as runDevTargetCommandImpl,
  syncDevTarget,
} from './executor.mjs';

const sourceFixtureDir = mkdtempSync(join(tmpdir(), 'happier-explicit-executor-tests-'));
writeFileSync(join(sourceFixtureDir, 'package.json'), JSON.stringify({ workspaces: [] }));
// Source-test classification follows the actual CLI resolver and setup policy.
// The fixture checkout has no remote dependencies, but retains those declarations.
mkdirSync(join(sourceFixtureDir, 'apps/cli/src'), { recursive: true });
mkdirSync(join(sourceFixtureDir, 'apps/cli/scripts'), { recursive: true });
writeFileSync(join(sourceFixtureDir, 'apps/cli/vitest.config.ts'),
  readFileSync(new URL('../../../../cli/vitest.config.ts', import.meta.url)));
writeFileSync(join(sourceFixtureDir, 'apps/cli/scripts/vitestWorkspacePackageResolution.ts'),
  readFileSync(new URL('../../../../cli/scripts/vitestWorkspacePackageResolution.ts', import.meta.url)));
writeFileSync(join(sourceFixtureDir, 'apps/cli/src/test-setup.unit.ts'),
  readFileSync(new URL('../../../../cli/src/test-setup.unit.ts', import.meta.url)));
test.after(() => rmSync(sourceFixtureDir, { recursive: true, force: true }));

function runDevTargetCommand(options, dependencies) {
  return runDevTargetCommandImpl({ sourceDir: sourceFixtureDir, ...options,
    // Transport fixtures do not inherit real host cut records. Tests of naming
    // supply their own storage and clear the forwarded result explicitly.
    env: { HAPPIER_STACK_RETAINED_QA_CUTS: '[]', ...(options.env ?? process.env) },
  }, dependencies);
}

const target = {
  name: 'linux',
  platform: 'posix',
  ssh: 'linux-ssh',
  repoDir: '/home/dev/happier',
  cliHomeDir: '/home/dev/.happier/linux',
};

test('one scoped SSH session binds exact offers to the current capacity watch and relays its refusal and relief', {
  skip: process.platform === 'win32', timeout: 10_000,
}, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-exact-scope-' });
  const trace = fixture.path('ssh');
  const { binDir } = writeFakeBin({ root: fixture.root, name: 'ssh', content: `#!/bin/sh
printf '%s\\n' "$*" >> "$EXACT_TRACE"
exec "$EXACT_NODE" "$EXACT_PEER"
` });
  const peer = fixture.path('scope.cjs');
  const blocker = '4a262342-9937-41ef-9af0-994fdbcc0c5d';
  writeFileSync(peer, `const { createInterface } = require('node:readline');
const send = data => console.log(JSON.stringify(data));
const blockingOfferSlotId = ${JSON.stringify(blocker)};
let watch = 'test-watch-A';
send({kind: 'baseline', capacityWatchId: watch, capacityWatchSequence: 0, offerVersion: 2,
  ioFullPressureAvg10: 53.48, nextServiceClass: 'focused'});
// An obsolete marker can neither replace this baseline nor admit a turn.
send({kind: 'scope-ready'});
createInterface({input: process.stdin}).on('line', line => {
  const {kind, attemptId, launch, capacityWatchId, hostMemoryFloorKiB, hostDiskFloorBytes, pairGrant, testStart} = JSON.parse(line);
  if (kind === 'offer' && capacityWatchId !== watch) {
    send({kind: 'settled', attemptId, status: 1, code: 'fixture-wrong-watch'});
    return;
  }
  if (kind === 'offer') {
    const expectedDiskFloor = attemptId === 'refusal-1' ? undefined : 3_000_000_000;
    if (hostMemoryFloorKiB !== undefined || hostDiskFloorBytes !== expectedDiskFloor) {
      send({kind: 'settled', attemptId, status: 1, code: 'fixture-wrong-floors'});
      return;
    }
  }
  if (kind === 'offer' && attemptId === 'refusal-1') {
    send({kind: 'edge', capacityWatchId: watch, capacityReason: 'memory', capacityWatchSequence: 1});
    send({kind: 'offer-retired', capacityWatchId: watch, retiredOfferSlotId: blockingOfferSlotId, capacityWatchSequence: 2});
    send({kind: 'settled', attemptId, status: 75, code: 'HSTACK_MEMORY_BUSY', preGrant: true,
      capacityWatchArmed: true, capacityReason: 'memory', capacityWatchSequence: 0, blockingOfferSlotId});
    send({kind: 'unknown', code: 'worker-admission-broker-disconnected'});
    send({kind: 'edge', capacityWatchId: watch, capacityReason: 'disk', capacityWatchSequence: 3});
    watch = 'test-watch-C';
    process.stdout.write([
      {kind: 'baseline', capacityWatchId: 'test-watch-B', capacityWatchSequence: 0, offerVersion: 2, nextServiceClass: 'unknown'},
      {kind: 'unknown', code: 'worker-admission-broker-disconnected'},
      {kind: 'baseline', capacityWatchId: watch, capacityWatchSequence: 0, offerVersion: 2},
    ].map(frame => JSON.stringify(frame) + '\\n').join(''));
  } else if (kind === 'offer') {
    if (attemptId === 'granted-1' && testStart !== true) {
      send({kind: 'settled', attemptId, status: 1, code: 'fixture-missing-start-opt-in'});
      return;
    }
    if (attemptId === 'granted-1') send({kind: 'placement', capacityWatchId: watch, capacityWatchSequence: 4,
      placement: {nextServiceClass: 'focused'}});
    send({kind: 'grant', attemptId, slotId: 'original-slot', admittedAt: 1700000000000, ...(pairGrant && {paired: true}),
      capacityWatchId: watch, capacityWatchSequence: attemptId === 'granted-1' ? 3 : 5, nextServiceClass: 'aged'});
    send({kind: 'transfer', attemptId});
  } else if (kind === 'payload' && launch === 'prepared phase') {
    send({kind: 'test-start', attemptId, workerElapsedMs: -10});
    send({kind: 'test-start', attemptId, workerElapsedMs: 125});
    send({kind: 'stream', attemptId, stream: 'stdout', data: Buffer.from([0xff, 0x0a]).toString('base64')});
  } else if (kind === 'output-written') {
    send({kind: 'settled', attemptId, status: 0});
  }
});
`);
  const stop = new AbortController();
  const timeline = [];
  const reconnected = Promise.withResolvers();
  const pressures = [];
  const nextClasses = [];
  let interruptedOffer;
  t.after(() => stop.abort());
  const scope = openDevTargetExactAdmission({ worker: { name: target.name, connection: {
    alias: target.ssh, cliHomeDir: target.cliHomeDir, executorRepoDir: '/home/dev/executor', config: '/dev/null',
    hostMemoryFloorKiB: 2048, hostDiskFloorBytes: 3_000_000_000,
  } }, env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, EXACT_TRACE: trace,
    EXACT_NODE: process.execPath, EXACT_PEER: peer, HAPPIER_STACK_RETAINED_QA_CUTS: '[]' },
  signal: AbortSignal.any([stop.signal, t.signal]),
  onCapacity(change) {
    if (change.kind === 'baseline') {
      pressures.push(scope.ioSample?.pressure);
      nextClasses.push(scope.nextServiceClass);
    }
    timeline.push(change);
    if (change.capacityWatchId === 'test-watch-B') interruptedOffer = scope.attempt({
      attemptId: 'interrupted-offer', admission, arrivedAt, signal: t.signal,
      preparePayload: () => assert.fail('superseded watch started a payload'),
    });
    if (change.capacityWatchId === 'test-watch-C') reconnected.resolve();
  },
  onUnavailable: event => timeline.push(event) });
  const arrivedAt = 1700000000000;
  const admission = { className: 'focused-validation' };
  const refused = await scope.attempt({ attemptId: 'refusal-1', admission, arrivedAt,
    floors: { hostMemoryFloorKiB: 0 }, preparePayload: () => assert.fail('refusal requested a transfer') });
  assert.deepEqual(refused, { worker: target.name, status: 75, code: 'HSTACK_MEMORY_BUSY', preGrant: true,
    capacityWatchArmed: true, capacityReason: 'memory', capacityWatchSequence: 0, blockingOfferSlotId: blocker });
  await reconnected.promise;
  assert.deepEqual(pressures, [53.48, undefined, undefined], 'a replacement carrier must not inherit stale I/O pressure');
  assert.deepEqual(nextClasses, ['focused', undefined, undefined]);
  assert.deepEqual(timeline, [
    { kind: 'baseline', capacityWatchId: 'test-watch-A', capacityWatchSequence: 0, nextServiceClass: 'focused' },
    { kind: 'edge', capacityWatchId: 'test-watch-A', capacityReason: 'memory', capacityWatchSequence: 1 },
    { kind: 'offer-retired', capacityWatchId: 'test-watch-A', retiredOfferSlotId: blocker, capacityWatchSequence: 2 },
    { code: 'worker-admission-broker-disconnected', terminal: false },
    { kind: 'baseline', capacityWatchId: 'test-watch-B', capacityWatchSequence: 0 },
    { code: 'worker-admission-broker-disconnected', terminal: false },
    { kind: 'baseline', capacityWatchId: 'test-watch-C', capacityWatchSequence: 0 },
  ]);
  assert.deepEqual(await interruptedOffer, { worker: target.name, status: 75, code: 'worker-admission-broker-disconnected' });
  timeline.length = 0;
  const granted = await scope.attempt({ attemptId: 'granted-1', admission, arrivedAt, pairGrant: true,
    onGrant: facts => timeline.push(facts, scope.nextServiceClass),
    preparePayload: () => { timeline.push('transfer'); return 'prepared phase'; },
    onTestStart: evidence => timeline.push(evidence),
    onOutput: ({ data }) => timeline.push([...Buffer.from(data, 'base64')]),
  });
  assert.deepEqual(granted, { worker: target.name, status: 0 });
  assert.deepEqual(timeline, [{ slotId: 'original-slot', admittedAt: 1700000000000, paired: true, nextServiceClass: 'aged',
    capacityWatchId: 'test-watch-C', capacityWatchSequence: 3 }, 'focused', 'transfer', { workerElapsedMs: 125 }, [0xff, 0x0a]]);
  const fresh = await scope.attempt({ attemptId: 'granted-2', admission, arrivedAt,
    onGrant: () => { assert.equal(scope.nextServiceClass, 'aged'); },
    preparePayload: () => 'prepared phase', onOutput: () => {},
  });
  assert.deepEqual(fresh, { worker: target.name, status: 0 });
  stop.abort();
  await scope.completion;
  const executions = readFileSync(trace, 'utf8').trim().split('\n');
  assert.equal(executions.length, 1);
  assert.match(executions[0], /exact_admission_scope\.mjs/u);
  assert.doesNotMatch(executions[0], /HAPPIER_ADMISSION_(?:AUTO_HOST_MEMORY_FLOOR_KIB|HOST_DISK_FLOOR_BYTES)/u);
});

test('an incumbent carrier cannot accept an exact offer requiring output feedback', {
  skip: process.platform === 'win32', timeout: 10_000,
}, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-exact-incumbent-scope-' });
  const trace = fixture.path('attempts');
  writeFileSync(trace, '');
  const { binDir } = writeFakeBin({ root: fixture.root, name: 'ssh', content: `#!/bin/sh
exec "$EXACT_NODE" "$EXACT_PEER"
` });
  const peer = fixture.path('scope.cjs');
  writeFileSync(peer, `const { appendFileSync } = require('node:fs');
const { createInterface } = require('node:readline');
const send = data => console.log(JSON.stringify(data));
send({kind: 'baseline', capacityWatchId: 'legacy-watch', capacityWatchSequence: 0, offerVersion: 1});
createInterface({input: process.stdin}).on('line', line => {
  const {attemptId} = JSON.parse(line);
  appendFileSync(process.env.EXACT_TRACE, attemptId + '\\n');
  send({kind: 'settled', attemptId, status: 75, code: 'fixture-unsafe-offer'});
});
`);
  const stop = new AbortController();
  const scope = openDevTargetExactAdmission({ worker: { name: target.name, connection: {
    alias: target.ssh, cliHomeDir: target.cliHomeDir, executorRepoDir: '/home/dev/executor', config: '/dev/null',
  } }, env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, EXACT_TRACE: trace,
    EXACT_NODE: process.execPath, EXACT_PEER: peer, HAPPIER_STACK_RETAINED_QA_CUTS: '[]' },
  signal: AbortSignal.any([stop.signal, t.signal]) });
  try {
    const result = await scope.attempt({ attemptId: 'require-configured-floor',
      admission: { className: 'focused-validation' }, arrivedAt: 1700000000000,
      floors: { hostMemoryFloorKiB: 16 * 1024 ** 2, hostDiskFloorBytes: 0 },
      preparePayload: () => assert.fail('an unsupported carrier cannot request a payload'),
    });
    assert.deepEqual(result, { worker: target.name, status: 255, code: 'worker-admission-capacity-watch-unsupported' });
    await scope.completion;
    assert.equal(readFileSync(trace, 'utf8'), '', 'no offer reached the incumbent scope');
  } finally {
    stop.abort();
    await scope.completion;
  }
});

test('workspace aliases prepare their manifest component before remote payload admission', async t => {
  const sourceDir = mkdtempSync(join(tmpdir(), 'happier-workspace-alias-executor-'));
  t.after(() => rmSync(sourceDir, { recursive: true, force: true }));
  mkdirSync(join(sourceDir, 'apps', 'viewer'), { recursive: true });
  writeFileSync(join(sourceDir, 'package.json'), JSON.stringify({ packageManager: 'yarn@1.22.22', workspaces: ['apps/*'] }));
  writeFileSync(join(sourceDir, 'apps', 'viewer', 'package.json'), JSON.stringify({
    name: '@fixture/viewer', scripts: { build: 'node compile.mjs' },
  }));
  const git = (...args) => execFileSync('git', args, { cwd: sourceDir, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--quiet', '--allow-empty', '--no-gpg-sign', '-m', 'Fixture');
  const tree = git('rev-parse', 'HEAD^{tree}');
  let request;
  const result = await runDevTargetCommand({ target, sourceDir, stackBaseDir: '/tmp/stack',
    syncAlreadyVerified: true, provenance: 'skip', commandArgs: ['yarn', 'workspace', '@fixture/viewer', 'build'] }, {
    spawnProcess: input => { request = input; return { completion: Promise.resolve({ code: 0, signal: null }) }; },
  });
  assert.equal(result.code, 0);
  const command = request.args.at(-1);
  assert.match(command, /remote_validation_preparation\.mjs/);
  assert.match(command, /--component-relative-dir=apps\/viewer/);
  assert.ok(command.indexOf('remote_validation_preparation.mjs') < command.indexOf('--heavyweight-admission'));
  assert.ok(command.includes('HAPPIER_ADMISSION_SOURCE_TREE=') && command.includes(tree), 'the worker receives the controller tree');
});

for (const platform of ['posix', 'windows']) test(`entry graph preparation reaches the ${platform} worker before its payload`, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-entry-preparation-transport-' });
  const sourceDir = fixture.path('repo');
  mkdirSync(join(sourceDir, 'apps/cli'), { recursive: true });
  writeFileSync(join(sourceDir, 'package.json'), JSON.stringify({ workspaces: ['apps/*'] }));
  writeFileSync(join(sourceDir, 'apps/cli/package.json'), JSON.stringify({ name: '@fixture/cli' }));
  const trace = fixture.path('requests');
  const stacksRoot = fixture.path('stacks');
  const stateDir = join(stacksRoot, 'controller', 'qa-green');
  mkdirSync(stateDir, { recursive: true });
  const namedRevisions = ['1', '2', '3'].map(value => value.repeat(40));
  writeFileSync(join(stateDir, 'checks.log'), namedRevisions.map(revision => `today NAMED rev=${revision}\n`).join(''));
  const { binDir } = writeFakeBin({ root: fixture.root, name: 'ssh', content:
    '#!/bin/sh\nfor arg in "$@"; do last=$arg; done\nprintf "%s\\n" "$last" >> "$TRACE"\n' });
  const result = await runDevTargetCommand({ target: { ...target, platform }, sourceDir,
    stackBaseDir: fixture.root, commandArgs: ['node', 'apps/stack/scripts/perf/entry-load.mjs'],
    dependencyAdmission: 'skip', syncAlreadyVerified: true, provenance: 'skip',
    env: { ...process.env, HAPPIER_STACK_STORAGE_DIR: stacksRoot, HAPPIER_STACK_RETAINED_QA_CUTS: '',
      TRACE: trace, PATH: `${binDir}:${process.env.PATH}` },
  });
  assert.equal(result.code, 0);
  const requests = readFileSync(trace, 'utf8').trim().split('\n').map(request => platform === 'windows'
    ? Buffer.from(request.split(' ').at(-1), 'base64').toString('utf16le') : request).join('\n');
  assert.match(requests, /remote_validation_preparation\.mjs[\s\S]*--preparation-scope=entry-loads[\s\S]*entry-load\.mjs/);
  assert.ok(requests.includes('HAPPIER_STACK_RETAINED_QA_CUTS'));
  assert.equal(requests.includes('HAPPIER_WORKER_MIRROR_DIR'), platform === 'posix');
  assert.ok(requests.includes(namedRevisions[1]) && requests.includes(namedRevisions[2]));
  assert.ok(!requests.includes(namedRevisions[0]), 'the remote command consumes only the two retained names');
  if (platform === 'posix') assert.ok(requests.indexOf('--preparation-scope=entry-loads') < requests.indexOf('--heavyweight-admission'));
});

test('placed reload uses its admitted tooling while mirror reload prepares its workspace', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-placed-reload-' });
  const toolingRepoDir = '/home/dev/committed-stack-tooling';
  const entry = './apps/stack/scripts/runtime/launch/prepareSourceRuntimeReload.mjs';
  const requests = [];
  const run = placedTooling => runDevTargetCommand({
    target, toolingRepoDir: placedTooling, stackBaseDir: fixture.root,
    syncAlreadyVerified: true, dependencyAdmission: 'skip', provenance: 'skip', controlStdin: true,
    commandArgs: ['node', '--conditions=happier-source',
      '--import=./apps/stack/bin/localSourceRuntimeBootstrap.mjs', entry, '--worker', '{}'],
  }, {
    spawnProcess: input => {
      requests.push(input.args.at(-1));
      return { completion: Promise.resolve({ code: 0, signal: null }) };
    },
  });

  assert.equal((await run()).code, 0);
  assert.match(requests[0], /remote_validation_preparation\.mjs/);

  assert.equal((await run(toolingRepoDir)).code, 0);
  const command = requests[1];
  assert.ok(command.includes(toolingRepoDir));
  assert.ok(command.includes(entry));
  assert.doesNotMatch(command, /remote_(?:dependency_bootstrap|validation_preparation)\.mjs/);
});

test('placed reload carries the original arrival through the SSH environment', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-reload-arrival-' });
  const queuedAt = '1797232500000';
  const authoredAt = '1797232501000';
  const arrival = async (carried, environment) => {
    let remoteCommand;
    const result = await runDevTargetCommand({
      target, stackBaseDir: fixture.root, toolingRepoDir: '/home/dev/committed-stack-tooling',
      commandArgs: ['node', '--conditions=happier-source', '--import=./apps/stack/bin/localSourceRuntimeBootstrap.mjs',
        './apps/stack/scripts/runtime/launch/prepareSourceRuntimeReload.mjs', '--worker',
        JSON.stringify({ args: ['--queue-first'] })],
      syncAlreadyVerified: true, dependencyAdmission: 'skip', provenance: 'skip', controlStdin: true,
      env: { HAPPIER_COMMIT_GATE_ARRIVED_AT: carried }, environment,
    }, {
      spawnProcess: ({ args }) => {
        remoteCommand = args.at(-1);
        return { completion: Promise.resolve({ code: 0, signal: null }) };
      },
    });
    assert.equal(result.code, 0);
    assert.match(remoteCommand, /--queue-first/u);
    // The exported assignment is nested inside SSH's shell quoting.
    return /export HAPPIER_COMMIT_GATE_ARRIVED_AT=\D{0,200}?(\d+)/u.exec(remoteCommand)?.[1];
  };

  assert.equal(await arrival(queuedAt), queuedAt);
  assert.equal(await arrival(queuedAt, { HAPPIER_COMMIT_GATE_ARRIVED_AT: authoredAt }), authoredAt);
  const started = Date.now();
  const fresh = Number(await arrival('invalid'));
  assert.ok(fresh >= started && fresh <= Date.now(), 'the dispatch gives the run one fresh arrival');
});

test('remote preparation retries refused multiplex admission but never an ambiguous command disconnect', async () => {
  for (const refused of [true, false]) {
    const calls = [];
    const result = await runDevTargetCommand({ target, stackBaseDir: '/tmp/stack', syncAlreadyVerified: true,
      commandArgs: ['node', './apps/stack/scripts/utils/dev_targets/remote_validation_preparation.mjs'], provenance: 'skip' }, {
      spawnProcess: input => {
        calls.push(input);
        if (calls.length === 1) {
          input.onLine?.({ stream: 'stderr', line: refused
            ? 'mux_client_request_session: session request failed: Session open refused by peer' : 'Connection closed by remote host' });
        }
        return { completion: Promise.resolve({ code: calls.length === 1 ? 255 : 0, signal: null }) };
      },
    });
    assert.equal(result.code, refused ? 0 : 255);
    assert.equal(calls.length, refused ? 2 : 1);
    if (refused) {
      assert.ok(calls[1].args.includes('ControlPath=none'));
      assert.equal(calls[1].args.at(-1), calls[0].args.at(-1), 'recovery retains the original command custody');
    }
  }
});

test('try admission reports owner denial only when exit 75 and its stderr sentinel agree', async () => {
  const sentinel = 'HSTACK_ADMISSION_BUSY:admission-test-id';
  for (const scenario of [
    { code: 75, stream: 'stderr', line: sentinel, declined: true },
    { code: 75, stream: 'stderr', line: 'HSTACK_ADMISSION_DISK:admission-test-id', declined: true },
    { code: 75, stream: 'stderr', line: 'HSTACK_ADMISSION_CAPACITY:admission-test-id', declined: true },
    { code: 75, stream: 'stderr', line: 'HSTACK_ADMISSION_CAPACITY:another-execution-id', declined: false },
    { code: 75, stream: 'stdout', line: 'HSTACK_ADMISSION_CAPACITY:admission-test-id', declined: false },
    { code: 75, stream: 'stderr', line: 'HSTACK_ADMISSION_DISK:another-execution-id', declined: false },
    { code: 75, stream: 'stderr', line: 'HSTACK_ADMISSION_BUSY:another-execution-id', declined: false },
    { code: 75, stream: 'stderr', line: '[preferred-execution] heavyweight admission declined before dispatch (memory-available)', declined: false },
    { code: 75, stream: 'stderr', line: 'worker failed', declined: false },
    { code: 75, stream: 'stdout', line: sentinel, declined: false },
    { code: 0, stream: 'stderr', line: sentinel, declined: false },
  ]) {
    const result = await runDevTargetCommand({
      target, stackBaseDir: '/tmp/stack', syncAlreadyVerified: true,
      commandArgs: ['node', 'apps/stack/scripts/build/remote_runtime_build.mjs', '--worker-request=/request.json'],
      admissionMode: 'try', provenance: 'skip',
    }, {
      createExecutionId: () => 'admission-test-id',
      spawnProcess: ({ args, onLine }) => {
        assert.ok(args.at(-1).includes('--no-wait'), args.at(-1));
        assert.ok(args.at(-1).includes('--failure-id=admission-test-id'), args.at(-1));
        onLine?.({ stream: scenario.stream, line: scenario.line });
        return { completion: Promise.resolve({ code: scenario.code, signal: null }) };
      },
    });
    assert.equal(result.admissionUnavailable === true, scenario.declined);
    assert.equal(result.code, scenario.code);
  }
});

test('explicit sync rescans scan-only problems through the existing flush before admission', async () => {
  const initial = readyListResult();
  const sessions = JSON.parse(initial.out);
  sessions[0].successfulCycles = 0;
  sessions[0].status = 'waiting-for-rescan';
  sessions[0].alpha.scanned = false;
  sessions[0].beta.scanned = false;
  sessions[0].alpha.scanProblems = [{ path: 'apps/ui/sources/text/translations/es.ts', error: 'hashed size mismatch: 847308 != 28672' }];
  initial.out = JSON.stringify(sessions);
  let flushed = false;
  const result = await syncDevTarget({ target, stackBaseDir: '/tmp/stack', env: {} }, {
    runCaptureResult: async ({ args }) => {
      if (args.includes('flush')) { flushed = true; return { ok: true, exitCode: 0, out: '', err: '' }; }
      return flushed ? readyListResult() : initial;
    },
  });
  assert.equal(flushed, true);
  assert.equal(result.state, 'ready');
});

test('explicit sync rescans stale scan errors and still refuses persistent errors on Windows', async t => {
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: 'win32' });
  t.after(() => Object.defineProperty(process, 'platform', originalPlatformDescriptor));
  const initial = readyListResult();
  const sessions = JSON.parse(initial.out);
  sessions[0].alpha.scanProblems = [{ path: 'source/removed-link', error: 'invalid symbolic link: target is absolute' }];
  initial.out = JSON.stringify(sessions);
  for (const persistent of [false, true]) {
    let flushes = 0;
    const sync = () => syncDevTarget({ target, stackBaseDir: '/tmp/stack', env: {} }, {
      runCaptureResult: async ({ args }) => {
        if (args.includes('flush')) {
          flushes += 1;
          return { ok: true, exitCode: 0, out: '', err: '' };
        }
        return persistent || flushes === 0 ? initial : readyListResult();
      },
    });
    if (persistent) await assert.rejects(sync, /source\/removed-link.*invalid symbolic link/);
    else assert.equal((await sync()).state, 'ready');
    assert.equal(flushes, persistent ? 2 : 1, 'one causal flush and at most one fresh rescan');
  }
});

test('explicit sync recovers a staged relocation collision through the existing flush', async () => {
  const initial = readyListResult();
  const sessions = JSON.parse(initial.out);
  sessions[0].beta.transitionProblems = [{ path: 'apps/website/src/i18n/generated/slices/en.json',
    error: 'unable to relocate staged file: file exists' }];
  initial.out = JSON.stringify(sessions);
  let flushed = false;
  const result = await syncDevTarget({ target, stackBaseDir: '/tmp/stack', env: {} }, {
    runCaptureResult: async ({ args }) => {
      if (args.includes('flush')) { flushed = true; return { ok: true, exitCode: 0, out: '', err: '' }; }
      return flushed ? readyListResult() : initial;
    },
  });
  assert.equal(flushed, true);
  assert.equal(result.state, 'ready');
});

function transitionProblemListResult() {
  return {
    ok: true,
    exitCode: 0,
    out: JSON.stringify([{
      name: 'happier-linux', paused: false, status: 'watching', successfulCycles: 7,
      alpha: {
        connected: true,
        scanned: true,
        transitionProblems: [{ path: 'src/index.ts', error: 'apply failed' }],
        excludedTransitionProblems: 0,
      },
      beta: { connected: true, scanned: true },
    }]),
    err: '',
  };
}

test('dependency bootstrap delegates to the cancellable remote command owner', async () => {
  const calls = [];
  const controller = new AbortController();
  const result = await runDevTargetDependencyBootstrap({
    target,
    stackBaseDir: '/tmp/stack',
    syncAlreadyVerified: true,
    defaultBuildMode: 'qa-runtime',
    signal: controller.signal,
    env: { TEST_ENV: 'project' },
  }, {
    runCommand: async (options) => {
      calls.push(options);
      return { code: 0, signal: null };
    },
  });

  assert.deepEqual(result, { code: 0, signal: null });
  const { onLine, ...invocation } = calls[0];
  assert.deepEqual(invocation, {
    target,
    stackBaseDir: '/tmp/stack',
    commandArgs: [
      'node',
      './apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs',
      '--execution-placement=remote',
      '--validation-kind=runtime',
      '--component-relative-dir=.',
      '--default-build-mode=qa-runtime',
    ],
    environment: {
      HAPPIER_STACK_PM_CACHE_BASE_DIR: '/home/dev/.happier/linux/cache',
    },
    dependencyAdmission: 'skip',
    provenance: 'skip',
    signal: controller.signal,
    syncAlreadyVerified: true,
    env: { TEST_ENV: 'project' },
  });
});

test('workspace preparation delegates the component path to the cancellable remote command owner', async () => {
  const calls = [];
  const result = await runDevTargetWorkspacePreparation({
    target,
    stackBaseDir: '/tmp/stack',
    cwd: 'apps/cli',
    syncAlreadyVerified: true,
    env: { TEST_ENV: 'project' },
  }, {
    runCommand: async (options) => {
      calls.push(options);
      return { code: 0, signal: null };
    },
  });

  assert.deepEqual(result, { code: 0, signal: null });
  assert.deepEqual(calls, [{
    target,
    stackBaseDir: '/tmp/stack',
    commandArgs: [
      'node',
      './apps/stack/scripts/utils/dev_targets/remote_validation_preparation.mjs',
      '--component-relative-dir=apps/cli',
      '--validation-kind=runtime',
      '--default-build-mode=strict',
    ],
    environment: {
      HAPPIER_STACK_PM_CACHE_BASE_DIR: '/home/dev/.happier/linux/cache',
    },
    dependencyAdmission: 'skip',
    workspacePreparation: 'skip',
    provenance: 'skip',
    syncAlreadyVerified: true,
    env: { TEST_ENV: 'project' },
  }]);
});

test('explicit remote execution rejects authority-bound commands before sync or SSH', async () => {
  let boundaryCalls = 0;
  for (const [commandArgs, error] of [
    [['git', 'status'], /Git.*authoritative|primary.*Git/i],
    [['node', 'scripts/api-governance/cli.mjs', '--profile', 'plugin-ui', '--write'], /tracked-source writer.*authoritative/i],
  ]) {
    await assert.rejects(
      runDevTargetCommand({
        target,
        stackBaseDir: '/tmp/stack',
        commandArgs,
        env: {},
      }, {
        runCaptureResult: async () => {
          boundaryCalls += 1;
          return readyListResult();
        },
        spawnProcess: () => {
          boundaryCalls += 1;
          return { completion: Promise.resolve({ code: 0, signal: null }) };
        },
      }),
      error,
    );
  }
  assert.equal(boundaryCalls, 0);
});

test('whole-package raw compilers are refused before remote execution and file checks still dispatch', async () => {
  const calls = [];
  const dependencies = {
    runCaptureResult: async () => readyListResult(),
    spawnProcess: ({ args }) => {
      calls.push(args);
      return { completion: Promise.resolve({ code: 0, signal: null }) };
    },
  };
  const checks = [
    ['tsc', '--noEmit'],
    ['pnpm', 'exec', 'tsc', '-p', '/tmp/tsconfig.dnd1-check.json'],
    ['node_modules/.bin/tsc.cmd', '--project=tsconfig.json'],
    ['tsc', '--generateTrace', 'trace.ts'],
    ['node', 'node_modules/typescript/bin/tsc', '--build'],
    ['bash', '-lc', [
      'SANDBOX=$(mktemp -d)',
      'cat > "$SANDBOX/tsconfig.json" <<\'JSON\'',
      '{"include":["sources/**/*.ts"]}',
      'JSON',
      'pnpm exec tsc --noEmit --incremental false -p "$SANDBOX/tsconfig.json" > "$SANDBOX/tsc.log" 2>&1',
    ].join('\n')],
  ];
  for (const commandTarget of [target, { ...target, platform: 'windows' }]) {
    for (const commandArgs of checks) {
      await assert.rejects(runDevTargetCommand({
        target: commandTarget, stackBaseDir: '/tmp/stack', cwd: 'apps/ui', commandArgs, env: {},
      }, dependencies), /HSTACK_RAW_PROJECT_TYPECHECK_REFUSED[\s\S]*pnpm --dir apps\/ui run typecheck/);
    }
  }
  assert.equal(calls.length, 0);

  for (const commandArgs of [
    ['tsc', '--noEmit', 'sources/example.ts'],
    ['pnpm', 'exec', 'tsc', '--noEmit', 'sources/example.ts'],
    ['bash', '-lc', 'pnpm exec tsc --noEmit sources/example.ts > "$LOG"'],
    ['bash', '-lc', "cat > /tmp/notes <<'TEXT'\npnpm exec tsc --noEmit\nTEXT"],
  ]) {
    await runDevTargetCommand({
      target, stackBaseDir: '/tmp/stack', cwd: 'apps/ui', commandArgs, env: {},
    }, dependencies);
  }
  assert.equal(calls.length, 4);
});

test('POSIX dependency-consuming commands prepare inside their SSH operation while source-only commands stay bootstrap-free', async () => {
  const calls = [];
  const dependencies = {
    runCaptureResult: async () => readyListResult(),
    spawnProcess: ({ args }) => {
      calls.push({ kind: 'command', args });
      return { completion: Promise.resolve({ code: 0, signal: null }) };
    },
  };

  await runDevTargetCommand({
    target,
    stackBaseDir: '/tmp/stack',
    commandArgs: ['corepack', 'yarn', '-s', 'typecheck'],
    env: {},
  }, dependencies);

  assert.equal(calls.length, 1);
  assert.match(calls[0].args.at(-1), /remote_dependency_bootstrap\.mjs/);
  assert.doesNotMatch(calls[0].args.at(-1), /remote_validation_preparation\.mjs/, 'root scripts own their preparation');

  calls.length = 0;
  await runDevTargetCommand({
    target,
    stackBaseDir: '/tmp/stack',
    cwd: 'apps/cli',
    commandArgs: ['corepack', 'yarn', '-s', 'vitest', 'run', 'owner.test.ts'],
    env: {},
  }, dependencies);

  assert.equal(calls.length, 1);
  assert.match(calls[0].args.at(-1), /remote_dependency_bootstrap\.mjs[\s\S]*remote_validation_preparation\.mjs[\s\S]*--component-relative-dir=apps\/cli/);
  assert.match(calls[0].args.at(-1), /--validation-kind=source-test/);

  for (const commandArgs of [
    ['node', '-e', 'console.log("source-only")'],
    ['nodejs', 'source-script.mjs'],
    ['cat', 'package.json'],
    ['ls', '-la'],
  ]) {
    for (const commandTarget of [target, { ...target, platform: 'windows' }]) {
      calls.length = 0;
      await runDevTargetCommand({
        target: commandTarget,
        stackBaseDir: '/tmp/stack',
        commandArgs,
        env: {},
      }, dependencies);
      assert.deepEqual(calls.map((call) => call.kind), ['command'], commandArgs.join(' '));
    }
  }

  // Source searches read the authoritative checkout; a worker replica would
  // need a full-tree flush per call to be equally current.
  for (const commandArgs of [['rg', '-n', 'needle'], ['find', '.', '-name', '*.mjs'], ['grep', '-r', 'needle']]) {
    calls.length = 0;
    await assert.rejects(
      () => runDevTargetCommand({ target, stackBaseDir: '/tmp/stack', commandArgs, env: {} }, dependencies),
      /source searches must execute on the authoritative primary checkout/,
    );
    assert.equal(calls.length, 0, commandArgs.join(' '));
  }

  for (const commandArgs of [
    ['node', '--test', 'owner.test.mjs'],
    ['node', '--test', 'packages/plugin-sdk/scripts/generateActionTypeMap.test.mjs'],
    ['yarn', '-s', 'custom:script'],
    ['vitest', 'run', 'owner.test.ts'],
    ['tsc', '--noEmit', 'owner.ts'],
    ['node', 'scripts/workspaces/runTypeScriptCli.mjs', '--noEmit'],
    ['node', 'node_modules/vitest/vitest.mjs', 'run', 'owner.test.ts'],
    ['nodejs', 'node_modules/vitest/vitest.mjs', 'run', 'owner.test.ts'],
  ]) {
    calls.length = 0;
    await runDevTargetCommand({ target, stackBaseDir: '/tmp/stack', commandArgs, env: {} }, dependencies);
    assert.equal(calls.length, 1, commandArgs.join(' '));
    assert.match(calls[0].args.at(-1), /remote_dependency_bootstrap\.mjs/);
  }
});

test('JavaScript dispatch keeps preparation before admission within one cancellable target operation', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'happier-executor-whole-operation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // SSH is the system boundary. Preparations must remain inside the final
  // cancellable SSH request; an earlier request is the regression.
  writeFileSync(join(root, 'ssh'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(root, 'ssh'), 0o755);
  let request = '';
  await runDevTargetCommand({ target, stackBaseDir: root, cwd: 'apps/ui',
    commandArgs: ['vitest', 'run', 'arbitrary.test.ts'],
    env: { ...process.env, PATH: `${root}:${process.env.PATH}` },
  }, {
    runCaptureResult: async () => readyListResult(),
    spawnProcess: ({ args }) => {
      request = args.at(-1);
      return { completion: Promise.resolve({ code: 0, signal: null }) };
    },
  });
  assert.match(request, /remote_dependency_bootstrap\.mjs[\s\S]*remote_validation_preparation\.mjs[\s\S]*--heavyweight-admission[\s\S]*vitest/);
});

for (const platform of ['posix', 'windows']) test('Stack runtime dispatch prepares one emitted closure on ' + platform, async t => {
  const fixture = await createTempFixture(t, { prefix: 'stack-runtime-preparation-' });
  const trace = fixture.path('requests');
  const { binDir } = writeFakeBin({ root: fixture.root, name: 'ssh', content:
    '#!/bin/sh\nfor arg in "$@"; do last=$arg; done\nprintf "%s\\n" "$last" >> "$TRACE"\n' });
  for (const skipped of [false, true]) {
    writeFileSync(trace, '');
    const result = await runDevTargetCommand({
      target: platform === 'windows' ? { ...target, platform, repoDir: 'C:/repo', cliHomeDir: 'C:/home' } : target,
      stackBaseDir: fixture.root, syncAlreadyVerified: true, provenance: 'skip',
      ...(skipped ? { workspacePreparation: 'skip' } : {}),
      commandArgs: ['node', '--test', 'apps/stack/consumer.test.mjs'],
      env: { ...process.env, TRACE: trace, PATH: `${binDir}:${process.env.PATH}` },
    });
    assert.equal(result.code, 0);
    const command = readFileSync(trace, 'utf8').trim().split('\n').map(request => platform === 'windows'
      ? Buffer.from(request.split(' ').at(-1), 'base64').toString('utf16le') : request).join('\n');
    const stages = [...command.matchAll(/remote_(dependency_bootstrap|validation_preparation)\.mjs([^;\r\n]*)/g)];
    assert.deepEqual(stages.map(([, stage, argv]) => [
      stage,
      /--component-relative-dir=([^'"\s;]+)/.exec(argv)?.[1],
      argv.includes('--workspace-preparation-follows'),
    ]), skipped
      ? [['dependency_bootstrap', 'apps/stack', false]]
      : [['dependency_bootstrap', 'apps/stack', true], ['validation_preparation', 'apps/stack', false]]);
  }
});

test('Windows source-test dispatch preserves preparation and explicit command mode through both existing transports', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'happier-executor-windows-source-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const trace = join(root, 'ssh-requests');
  // Only SSH is replaced. The executor and both preparation helpers are real.
  writeFileSync(join(root, 'ssh'), '#!/bin/sh\nfor arg in "$@"; do last=$arg; done\nprintf "%s\\n" "$last" >> "$TRACE"\n');
  chmodSync(join(root, 'ssh'), 0o755);
  await runDevTargetCommand({
    target: { ...target, platform: 'windows', repoDir: 'C:/repo', cliHomeDir: 'C:/home' },
    stackBaseDir: root, cwd: 'apps/cli', syncAlreadyVerified: true,
    commandArgs: ['vitest', 'run', 'arbitrary.test.ts'],
    environment: { HAPPIER_WORKSPACE_BUILD_MODE: 'qa-runtime' },
    env: { ...process.env, HAPPIER_WORKSPACE_BUILD_MODE: 'strict', TRACE: trace, PATH: `${root}:${process.env.PATH}` },
  });
  const requests = readFileSync(trace, 'utf8').trim().split('\n')
    .map(request => Buffer.from(request.split(' ').at(-1), 'base64').toString('utf16le'));
  assert.equal(requests.length, 3);
  assert.match(requests[0], /remote_dependency_bootstrap\.mjs.*--validation-kind=source-test/);
  assert.match(requests[1], /remote_validation_preparation\.mjs.*--validation-kind=source-test/);
  assert.match(requests[0], /--default-build-mode=qa-runtime/);
  assert.match(requests[1], /--default-build-mode=qa-runtime/);
  assert.doesNotMatch(requests.join('\n'), /--heavyweight-admission/);
});

for (const { commandArgs, admissionClass } of [
  { commandArgs: ['corepack', 'yarn', '-s', 'typecheck'], admissionClass: 'compilation' },
  { commandArgs: ['corepack', 'yarn', '--cwd', 'packages/cli-common', '-s', 'build'], admissionClass: 'package-dist' },
  { commandArgs: ['node', 'apps/stack/scripts/build/remote_runtime_build.mjs', '--worker-request=/request.json'], admissionClass: 'runtime-build' },
]) {
test(`direct POSIX ${admissionClass} execution enters the target machine admission owner`, async () => {
  let remoteCommand = '';
  await runDevTargetCommand({
    target,
    stackBaseDir: '/tmp/stack',
    commandArgs,
    env: {},
  }, {
    runCaptureResult: async () => readyListResult(),
    runDependencyBootstrap: async () => ({ code: 0, signal: null }),
    spawnProcess: ({ args }) => {
      remoteCommand = args.at(-1);
      return { completion: Promise.resolve({ code: 0, signal: null }) };
    },
    createExecutionId: () => 'exec-12345678',
  });

  assert.match(remoteCommand, /apps\/stack\/bin\/hstack-exec/);
  assert.match(remoteCommand, /--heavyweight-admission/);
  assert.match(remoteCommand, new RegExp('--class=' + admissionClass));
  assert.match(remoteCommand, /--machine=linux/);
});
}

test('remote exec flushes the live replica after health inspection and before SSH launch', async () => {
  const calls = [];
  const result = await runDevTargetCommand(
    {
      target,
      stackBaseDir: '/tmp/stack',
      commandArgs: ['cat', 'package.json'],
      env: { PATH: '/test/bin' },
    },
    {
      runCaptureResult: async ({ command, args }) => {
        calls.push([command, ...args]);
        if (args.includes('list')) return readyListResult();
        return { ok: true, exitCode: 0, out: '', err: '' };
      },
      spawnProcess: ({ command, args }) => {
        calls.push([command, ...args]);
        return { completion: Promise.resolve({ code: 0, signal: null }) };
      },
    },
  );

  assert.equal(result.code, 0);
  assert.equal(calls.filter((call) => call.includes('flush')).length, 1);
  assert.match(calls[0][0], /hstack-dev-target-control$/);
  assert.ok(calls[0].includes('list'));
  const flushIndex = calls.findIndex((call) => call.includes('flush'));
  const sshIndex = calls.findIndex((call) => call[0] === 'ssh');
  assert.ok(flushIndex > 0 && flushIndex < sshIndex);
  assert.match(calls[flushIndex][0], /hstack-dev-target-control$/);
  assert.deepEqual(calls[flushIndex].slice(1, 4), [
    '--sync-flush',
    'happier-linux',
    '--',
  ]);
  const sshCall = calls.find((call) => call[0] === 'ssh');
  assert.ok(sshCall);
  assert.ok(sshCall.includes('BatchMode=yes'));
  assert.ok(sshCall.includes('ConnectTimeout=10'));
});


test('explicit remote execution records one schema-safe admitted/completed provenance pair', async () => {
  const records = [];
  const result = await runDevTargetCommand({
    target,
    stackBaseDir: '/tmp/stack',
    cwd: 'apps/cli',
    commandArgs: ['corepack', 'yarn', '-s', 'typecheck:local', '--token=secret'],
    env: {},
  }, {
    runCaptureResult: async () => readyListResult(),
    runDependencyBootstrap: async () => ({ code: 0, signal: null }),
    runWorkspacePreparation: async () => ({ code: 0, signal: null }),
    spawnProcess: () => ({ completion: Promise.resolve({ code: 2, signal: null }) }),
    createExecutionId: () => 'exec-12345678',
    now: (() => {
      const values = [1_000, 4_500];
      return () => values.shift();
    })(),
    recordExecutionProvenance: async (_stackBaseDir, record) => records.push(record),
  });

  assert.deepEqual(result, { code: 2, signal: null });
  assert.deepEqual(records, [
    {
      phase: 'admitted',
      executionId: 'exec-12345678',
      timestamp: 1_000,
      target: 'linux',
      commandClass: 'targeted-validation',
      syncStatus: 'ready',
      syncSuccessfulCycles: 3,
    },
    {
      phase: 'completed',
      executionId: 'exec-12345678',
      timestamp: 4_500,
      target: 'linux',
      commandClass: 'targeted-validation',
      exitCode: 2,
      signal: null,
      durationMs: 3_500,
    },
  ]);
  assert.equal(JSON.stringify(records).includes('secret'), false);
});

test('remote completion feeds the duration projection its admitted run time, not queue-inclusive wall time', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { readExecutionDurationP99 } = await import('./execution_provenance.mjs');
  const stackBaseDir = await mkdtemp(join(tmpdir(), 'happier-run-time-'));
  t.after(() => rm(stackBaseDir, { recursive: true, force: true }));
  await runDevTargetCommand({
    target, stackBaseDir, cwd: 'apps/cli', commandArgs: ['corepack', 'yarn', '-s', 'typecheck:local'], env: {},
  }, {
    runCaptureResult: async () => readyListResult(),
    runDependencyBootstrap: async () => ({ code: 0, signal: null }),
    runWorkspacePreparation: async () => ({ code: 0, signal: null }),
    spawnProcess: ({ onLine }) => {
      onLine({ stream: 'stderr', line: '[preferred-execution] waiting for admission (class=validation, floorKiB=1)' });
      onLine({ stream: 'stderr', line: 'HSTACK_ADMISSION_RUN_MS:exec-12345678:1200' });
      return { completion: Promise.resolve({ code: 0, signal: null }) };
    },
    createExecutionId: () => 'exec-12345678',
    now: (() => { const values = [1_000, 3_601_000]; return () => values.shift(); })(),
  });
  assert.equal(await readExecutionDurationP99(stackBaseDir, 'targeted-validation'), 1200,
    'an hour in the worker queue must not become the class run-time p99');
});

test('a POSIX explicit flush leaves post-flush admission to the native owner', async () => {
  const calls = [];
  await runDevTargetCommand(
    {
      target,
      stackBaseDir: '/tmp/stack',
      commandArgs: ['yarn', 'typecheck'],
      flush: true,
      env: {},
    },
    {
      runCaptureResult: async ({ command, args }) => {
        calls.push([command, ...args]);
        if (args.includes('list')) return readyListResult();
        return { ok: true, exitCode: 0, out: '', err: '' };
      },
      spawnProcess: ({ command, args }) => {
        calls.push([command, ...args]);
        return { completion: Promise.resolve({ code: 0, signal: null }) };
      },
      runDependencyBootstrap: async () => ({ code: 0, signal: null }),
    },
  );

  assert.match(calls[0][0], /hstack-dev-target-control$/);
  assert.ok(calls[0].includes('list'));
  assert.match(calls[1][0], /hstack-dev-target-control$/);
  assert.ok(calls[1].includes('flush'));
  assert.equal(calls[2][0], 'ssh');
  assert.equal(calls.filter((call) => call.includes('list')).length, 1);
});

test('the Windows adapter inspects fresh post-flush state and blocks a transition problem', async (t) => {
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: 'win32' });
  t.after(() => {
    if (originalPlatformDescriptor) Object.defineProperty(process, 'platform', originalPlatformDescriptor);
  });
  let sshLaunched = false;
  let listCalls = 0;
  await assert.rejects(
    () => runDevTargetCommand(
      { target, stackBaseDir: '/tmp/stack', commandArgs: ['cat', 'package.json'], env: {} },
      {
        runCaptureResult: async ({ args }) => {
          if (args.includes('list')) {
            listCalls += 1;
            return listCalls === 1 ? readyListResult() : transitionProblemListResult();
          }
          return { ok: true, exitCode: 0, out: '', err: '' };
        },
        spawnProcess: () => {
          sshLaunched = true;
          return { completion: Promise.resolve({ code: 0, signal: null }) };
        },
      },
    ),
    /transition|synchronization is unhealthy/i,
  );
  assert.equal(sshLaunched, false, 'no SSH dispatch after a problem-bearing post-flush inspection');
  assert.equal(listCalls, 3, 'the Windows adapter re-evaluates after its one fresh rescan');
  for (const problemFamily of ['transitionProblems', 'scanProblems']) {
    for (const persistent of [false, true]) {
      let flushes = 0;
      let launched = false;
      const dispatch = () => runDevTargetCommand(
        { target, stackBaseDir: '/tmp/stack', commandArgs: ['cat', 'package.json'], env: {} },
        {
          runCaptureResult: async ({ args }) => {
            if (args.includes('flush')) flushes += 1;
            if (args.includes('list')) {
              const result = readyListResult();
              if (flushes === 1 || (persistent && flushes > 0)) {
                const sessions = JSON.parse(result.out);
                sessions[0].beta[problemFamily] = [{ path: 'source', error: problemFamily === 'scanProblems'
                  ? 'hashed size mismatch: 1 != 2' : 'unable to validate existing file: modification detected' }];
                result.out = JSON.stringify(sessions);
              }
              return result;
            }
            return { ok: true, exitCode: 0, out: '', err: '' };
          },
          spawnProcess: () => {
            launched = true;
            return { completion: Promise.resolve({ code: 0, signal: null }) };
          },
        },
      );
      if (persistent) await assert.rejects(dispatch, /synchronization is unhealthy/);
      else await dispatch();
      assert.equal(flushes, 2, 'the native-less adapter allows only one fresh retry');
      assert.equal(launched, !persistent, 'dispatch requires clean final evidence');
    }
  }
});

test('independent remote commands launch concurrently without an executor queue', async () => {
  const releases = [];
  let launches = 0;
  const deps = {
    runCaptureResult: async () => readyListResult(),
    spawnProcess: () => {
      launches += 1;
      let release;
      const completion = new Promise((resolve) => {
        release = () => resolve({ code: 0, signal: null });
      });
      releases.push(release);
      return { completion };
    },
  };

  const first = runDevTargetCommand({
    target, stackBaseDir: '/tmp/stack', commandArgs: ['test-a'], env: {},
  }, deps);
  const second = runDevTargetCommand({
    target, stackBaseDir: '/tmp/stack', commandArgs: ['test-b'], env: {},
  }, deps);

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(launches, 2, 'the second command must launch while the first command is still running');
  releases.forEach((release) => release());
  await Promise.all([first, second]);
});

test('sync status and explicit sync use the target session in the stack Mutagen daemon', async () => {
  const calls = [];
  const deps = {
    runCaptureResult: async ({ command, args, env }) => {
      calls.push({ command, args, env });
      if (args.includes('list')) return readyListResult();
      return { ok: true, exitCode: 0, out: '', err: '' };
    },
  };
  const inspected = await inspectDevTargetSync({
    target, stackBaseDir: '/tmp/stack', env: { PATH: '/test/bin' },
  }, deps);
  assert.equal(inspected.state, 'ready');

  const synced = await syncDevTarget({
    target, stackBaseDir: '/tmp/stack', env: { PATH: '/test/bin' },
  }, deps);
  assert.equal(synced.state, 'ready');
  const flushCall = calls.find((call) => call.args.includes('flush'));
  assert.ok(flushCall);
  const runtime = resolveDevTargetMutagenRuntime({ stackBaseDir: '/tmp/stack', env: { PATH: '/test/bin' } });
  assert.ok(calls.every((call) => call.env.MUTAGEN_DATA_DIRECTORY === runtime.dataDir));
});

test('explicit repository sync lists and flushes the same scoped session', async () => {
  const sessionName = resolveMutagenSessionName(target.name, sourceFixtureDir);
  const flushed = [];
  const result = await syncDevTarget({
    target,
    stackName: 'lane-stack',
    stackBaseDir: '/tmp/stack',
    sourceDir: sourceFixtureDir,
    env: { HAPPIER_STACK_SYNC_SOURCE_DIR: sourceFixtureDir + '-other' },
  }, {
    runCaptureResult: async ({ args }) => {
      const [, operation, selectedSession] = args.slice(args.indexOf('sync'));
      if (operation === 'list') {
        assert.equal(selectedSession, sessionName);
        return readyListResult(sessionName);
      }
      assert.equal(operation, 'flush');
      flushed.push(selectedSession);
      return { ok: true, exitCode: 0, out: '', err: '' };
    },
  });
  assert.equal(result.sessionName, sessionName);
  assert.deepEqual(flushed, [sessionName]);
});

test('missing scoped synchronization names the Stack and source in its recovery command', async () => {
  const sessionName = resolveMutagenSessionName(target.name, sourceFixtureDir);
  await assert.rejects(prepareDevTargetSourceCommand({
    target,
    stackBaseDir: '/tmp/producer-stack',
    env: { HAPPIER_STACK_STACK: 'invoking-stack', HAPPIER_STACK_SYNC_SOURCE_DIR: sourceFixtureDir },
  }, {
    runCaptureResult: async ({ args }) => {
      assert.equal(args[args.indexOf('sync') + 1], 'list');
      assert.ok(args.includes(sessionName));
      return {
        ok: false,
        exitCode: 1,
        err: `Error: unable to locate requested sessions: specification "${sessionName}" did not match any sessions`,
      };
    },
  }), error => {
    assert.ok(error instanceof DevTargetSourceNotReadyError);
    assert.ok(error.message.includes(`${sessionName} synchronization is missing`));
    assert.ok(error.message.includes(`hstack dev-targets sync-service start --detached --stack='invoking-stack' --repo='${sourceFixtureDir}'`));
    return true;
  });
});

test('sync inspection reports a missing named session as missing rather than unavailable', async () => {
  const inspected = await inspectDevTargetSync({
    target,
    stackBaseDir: '/tmp/stack',
    env: {},
  }, {
    runCaptureResult: async () => ({
      ok: false,
      exitCode: 1,
      out: '',
      err: 'Error: unable to locate requested sessions: specification "happier-linux" did not match any sessions',
    }),
  });

  assert.deepEqual(inspected, {
    state: 'missing',
    sessionName: 'happier-linux',
  });
});

test('sync inspection accepts a bounded timeout for automatic health probes', async () => {
  let receivedTimeoutMs = null;
  const result = await inspectDevTargetSync({
    target,
    stackBaseDir: '/tmp/stack',
    env: {},
    timeoutMs: 5_000,
  }, {
    runCaptureResult: async ({ timeoutMs }) => {
      receivedTimeoutMs = timeoutMs;
      return readyListResult();
    },
  });
  assert.equal(result.state, 'ready');
  assert.equal(receivedTimeoutMs, 5_000);
});

test('explicit sync applies its bounded timeout to both status and flush operations', async () => {
  const timeouts = [];
  await syncDevTarget({
    target,
    stackBaseDir: '/tmp/stack',
    env: {},
    timeoutMs: 120_000,
  }, {
    runCaptureResult: async ({ args, timeoutMs }) => {
      timeouts.push({ operation: args.includes('list') ? 'list' : 'flush', timeoutMs });
      return args.includes('list')
        ? readyListResult()
        : { ok: true, exitCode: 0, out: '', err: '' };
    },
  });
  assert.deepEqual(timeouts, [
    { operation: 'list', timeoutMs: 120_000 },
    { operation: 'flush', timeoutMs: 120_000 },
  ]);
});

test('explicit sync waits through an active first synchronization while ordinary exec stays closed', async () => {
  const calls = [];
  const synchronizingResult = {
    ok: true,
    exitCode: 0,
    out: JSON.stringify([{
      name: 'happier-linux', paused: false, status: 'scanning', successfulCycles: 0,
      alpha: { connected: true, scanned: false },
      beta: { connected: true, scanned: false },
    }]),
    err: '',
  };
  let listCalls = 0;
  const deps = {
    runCaptureResult: async ({ args }) => {
      calls.push(args);
      if (!args.includes('list')) return { ok: true, exitCode: 0, out: '', err: '' };
      listCalls += 1;
      return listCalls === 1 ? synchronizingResult : readyListResult();
    },
  };

  await syncDevTarget({ target, stackBaseDir: '/tmp/stack', env: {} }, deps);
  assert.equal(calls.some((args) => args.includes('flush')), true);
  await assert.rejects(
    () => runDevTargetCommand(
      { target, stackBaseDir: '/tmp/stack', commandArgs: ['pwd'], env: {} },
      {
        runCaptureResult: async () => synchronizingResult,
        spawnProcess: () => { throw new Error('must not launch'); },
      },
    ),
    /synchronizing/i,
  );
});

test('explicit exec admits a no-watch first cycle only through its mandatory flush', async () => {
  const unseeded = { ...readyListResult(), out: JSON.stringify([{
    name: 'happier-linux', paused: false, status: 'watching',
    alpha: { connected: true, scanned: false, watch: { mode: 'no-watch' } },
    beta: { connected: true, scanned: false, watch: { mode: 'no-watch' } },
  }]) };
  let flushed = false;
  const deps = {
    runCaptureResult: async ({ args }) => {
      if (args.includes('list')) return unseeded;
      flushed = true;
      return { ok: true, exitCode: 0, out: '', err: '' };
    },
    spawnProcess: () => {
      assert.equal(flushed, true, 'payload must follow the causal flush');
      return { completion: Promise.resolve({ code: 0, signal: null }) };
    },
  };
  const options = { target, stackBaseDir: '/tmp/stack', commandArgs: ['pwd'], provenance: 'skip', env: {} };
  assert.equal((await runDevTargetCommand(options, deps)).code, 0);
  flushed = false;
  await assert.rejects(runDevTargetCommand({ ...options, flush: false }, deps), /needs-flush/);
  assert.equal(flushed, false);
});

test('remote exec refuses paused, unhealthy, and missing synchronization sessions', async () => {
  for (const [state, session] of [
    ['paused', { name: 'happier-linux', paused: true, status: 0 }],
    ['unhealthy', { name: 'happier-linux', paused: false, status: 5, lastError: 'broken' }],
    ['missing', null],
  ]) {
    await assert.rejects(
      () => runDevTargetCommand(
        { target, stackBaseDir: '/tmp/stack', commandArgs: ['pwd'], env: {} },
        {
          runCaptureResult: async () => ({
            ok: true, exitCode: 0, out: JSON.stringify(session ? [session] : []), err: '',
          }),
          spawnProcess: () => {
            throw new Error('SSH must not launch');
          },
        },
      ),
      new RegExp(state, 'i'),
    );
  }

  await assert.rejects(
    () => runDevTargetCommand(
      { target, stackBaseDir: '/tmp/stack', commandArgs: ['pwd'], env: {} },
      {
        runCaptureResult: async () => ({
          ok: false, exitCode: 1, out: '', err: 'daemon unavailable',
        }),
      },
    ),
    /unavailable: daemon unavailable/i,
  );
});

for (const signal of ['SIGINT', 'SIGHUP']) {
test(`remote exec ${signal} awaits cancellation without a subordinate deadline before stopping SSH and removes signal listeners`, async () => {
  const signalSource = new EventEmitter();
  let releaseCompletion;
  let stopped = null;
  const calls = [];
  const child = {
    completion: new Promise((resolve) => {
      releaseCompletion = resolve;
    }),
  };
  const execution = runDevTargetCommand(
    { target, stackBaseDir: '/tmp/stack', commandArgs: ['long-test'], env: {} },
    {
      runCaptureResult: async ({ command, args, timeoutMs }) => {
        calls.push([command, ...args]);
        if (args.includes('list')) return readyListResult();
        // Process/transport boundary: a healthy cancellation may outlast any
        // imposed local deadline; the containing execution still owns it.
        if (command === 'ssh' && Number.isFinite(timeoutMs)) {
          return { ok: false, exitCode: null, out: '', err: 'local cancellation deadline expired' };
        }
        return { ok: true, exitCode: 0, out: '', err: '' };
      },
      spawnProcess: () => child,
      signalSource,
      createExecutionId: () => '018f0f52-5fe8-7a9f-8ef5-f81f20572791',
      stopProcess: async (ownedChild, signal) => {
        calls.push(['stop-local-ssh']);
        stopped = { ownedChild, signal };
        releaseCompletion({ code: null, signal });
      },
    },
  );

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(signalSource.listenerCount(signal), 1, 'cancellation must be owned before a signal arrives');
  signalSource.emit(signal);
  assert.equal(signalSource.listenerCount(signal), 1, 'repeated interrupts stay owned during cleanup');
  signalSource.emit(signal);
  const result = await execution;
  assert.deepEqual(stopped, { ownedChild: child, signal });
  assert.match(calls[0][0], /hstack-dev-target-control$/);
  assert.ok(calls[0].includes('list'));
  assert.match(calls[1][0], /hstack-dev-target-control$/);
  assert.ok(calls[1].includes('flush'));
  assert.deepEqual(calls.slice(2).map((call) => call[0]), ['ssh', 'stop-local-ssh']);
  assert.match(calls[2].at(-1), /018f0f52-5fe8-7a9f-8ef5-f81f20572791/);
  assert.equal(result.signal, signal);
  assert.equal(signalSource.listenerCount('SIGINT'), 0);
  assert.equal(signalSource.listenerCount('SIGTERM'), 0);
  assert.equal(signalSource.listenerCount('SIGHUP'), 0);
});
}

test('JavaScript cancellation acknowledges remote custody after a repeated controller signal', { skip: process.platform === 'win32' }, async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-cancel-events-' });
  // SSH is the OS transport boundary; its cancellation reply comes from the
  // real custody producer rather than a handwritten event fixture.
  writeFakeBin({ root, name: 'ssh', content: `#!/bin/sh
# A controller wrapper can relay another signal while this SSH is waiting.
kill -TERM "$PPID"
exec /bin/bash "$CUSTODY_SOURCE" run "$CUSTODY_RECORD" js-cancel-events /bin/bash -c 'sleep 300 & exit 0'
` });
  const script = `
    import { runDevTargetCommand } from ${JSON.stringify(new URL('./executor.mjs', import.meta.url).href)};
    let complete;
    const child = { completion: new Promise(resolve => { complete = resolve; }) };
    await runDevTargetCommand({
      target: ${JSON.stringify(target)}, stackBaseDir: ${JSON.stringify(root)}, sourceDir: ${JSON.stringify(sourceFixtureDir)},
      commandArgs: ['long-test'], syncAlreadyVerified: true, provenance: 'skip', env: process.env,
    }, {
      spawnProcess: () => { setImmediate(() => process.emit('SIGTERM')); return child; },
      stopProcess: async () => { complete({ code: null, signal: 'SIGTERM' }); },
    });
  `;
  const result = await runCaptureResult(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, TMPDIR: root,
      CUSTODY_SOURCE: new URL('./remote_execution_custody.sh', import.meta.url).pathname,
      CUSTODY_RECORD: join(root, 'remote-exec/js-cancel-events.pid') },
  });
  assert.equal(result.exitCode, 0, result.err);
  assert.equal(result.out, '', 'cancellation diagnostics must not enter payload stdout');
  const lines = result.err.split('\n').filter(line => line.includes('[preferred-execution] custody_signal '));
  assert.ok(lines.length > 0, 'successful cancellation must expose its real signal events');
  for (const line of lines) {
    const event = JSON.parse(line.slice(line.indexOf('[preferred-execution] custody_signal ') + '[preferred-execution] custody_signal '.length));
    assert.equal(event.execution_id, 'js-cancel-events');
    assert.equal(event.initiating_execution_id, 'js-cancel-events');
    assert.equal(event.signal, 'TERM');
    assert.equal(event.syscall_result, 0);
  }
});

test('remote cancellation failure still stops local SSH and reports unconfirmed cleanup', async () => {
  const signalSource = new EventEmitter();
  let releaseCompletion;
  let stopped = false;
  const child = {
    completion: new Promise((resolve) => {
      releaseCompletion = resolve;
    }),
  };
  const execution = runDevTargetCommand(
    { target, stackBaseDir: '/tmp/stack', commandArgs: ['long-test'], env: {} },
    {
      runCaptureResult: async ({ args }) => {
        if (args.includes('list')) return readyListResult();
        if (args.includes('flush')) return { ok: true, exitCode: 0, out: '', err: '' };
        return { ok: false, exitCode: 255, out: '', err: 'connection lost' };
      },
      spawnProcess: () => child,
      signalSource,
      createExecutionId: () => '018f0f52-5fe8-7a9f-8ef5-f81f20572791',
      stopProcess: async (_ownedChild, signal) => {
        stopped = true;
        releaseCompletion({ code: null, signal });
      },
    },
  );

  await new Promise((resolve) => setImmediate(resolve));
  signalSource.emit('SIGTERM');
  await assert.rejects(execution, /remote cancellation was not confirmed: connection lost/i);
  assert.equal(stopped, true);
});

test('remote exec passes explicit TTY ownership to the process launcher', async () => {
  let launchedWithTty = null;
  await runDevTargetCommand(
    { target, stackBaseDir: '/tmp/stack', commandArgs: ['interactive'], tty: true, env: {} },
    {
      runCaptureResult: async () => readyListResult(),
      spawnProcess: ({ tty }) => {
        launchedWithTty = tty;
        return { completion: Promise.resolve({ code: 0, signal: null }) };
      },
    },
  );
  assert.equal(launchedWithTty, true);
});
