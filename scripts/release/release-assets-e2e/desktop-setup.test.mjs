import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { resolveChannelForCliVersion, resolvePublishedCliTag, resolvePublishedStableBaseline, stageCliReleaseAssets } from './desktop-setup-artifacts.mjs';
import { planPromptResponse, resolvePredecessorSetupParams, runHsetupTask } from './desktop-setup-driver.mjs';
import { evaluateFreshSetup, evaluateUpgrade } from './desktop-setup.mjs';
import * as desktopSetup from './desktop-setup.mjs';
import { approveTokenOnlyPairing } from './bin/token-only-pairing-approve.mjs';

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-setup-test-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function withTempDirAsync(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-setup-test-'));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const [version, suffixes] of [['0.2.13', ['.minisig']], ['0.3.0', ['.minisig', '.minisig2']]]) {
test(`stages exactly one ${version} platform bundle and refuses a torn archive`, () => withTempDir((dir) => {
  const source = join(dir, 'src');
  mkdirSync(source);
  const archive = Buffer.from('archive-bytes');
  const sha = createHash('sha256').update(archive).digest('hex');
  writeFileSync(join(source, `happier-v${version}-linux-x64.tar.gz`), archive);
  writeFileSync(join(source, `happier-v${version}-linux-arm64.tar.gz`), 'other');
  writeFileSync(join(source, `checksums-happier-v${version}.txt`), `${sha}  happier-v${version}-linux-x64.tar.gz\n`);
  for (const suffix of suffixes) writeFileSync(join(source, `checksums-happier-v${version}.txt${suffix}`), 'sig');

  const bundle = stageCliReleaseAssets({ sourceDir: source, stageDir: join(dir, 'stage') });
  assert.equal(bundle.version, version);
  assert.deepEqual(readdirSync(join(dir, 'stage')).sort(), [
    `checksums-happier-v${version}.txt`,
    ...suffixes.map((suffix) => `checksums-happier-v${version}.txt${suffix}`),
    `happier-v${version}-linux-x64.tar.gz`,
  ]);

  writeFileSync(join(source, `happier-v${version}-linux-x64.tar.gz`), 'torn');
  assert.throws(() => stageCliReleaseAssets({ sourceDir: source, stageDir: join(dir, 'stage2') }), /does not match/);
}));
}

test('the spec channel follows the ring the CLI build belongs to', () => {
  assert.equal(resolveChannelForCliVersion('0.2.13'), 'stable');
  assert.equal(resolveChannelForCliVersion('0.2.13-preview.2'), 'preview');
  assert.equal(resolveChannelForCliVersion('0.2.13-dev.6'), 'dev');
  assert.equal(resolveChannelForCliVersion('0.3.0-alpha.2'), 'alpha');
  assert.throws(() => resolveChannelForCliVersion('0.3.0-unknown.1'), /release ring/);
});

test('prompt policy approves pairing (current and 0.2.12 contracts) and refuses anything else by default', () => {
  assert.deepEqual(planPromptResponse({ kind: 'setup.pairThisComputer', publicKeyB64Url: 'pk' }, { approvePairing: async () => {} }), {
    kind: 'setup.pairThisComputer', action: 'approve-pairing', publicKey: 'pk', answer: { approved: true },
  });
  assert.deepEqual(planPromptResponse({ kind: 'authRequest', publicKey: 'pk' }, { approvePairing: async () => {} }), {
    kind: 'authRequest', action: 'approve-pairing', publicKey: 'pk', answer: null,
  });
  assert.equal(planPromptResponse({ kind: 'setup.serviceConsent' }, { approvePairing: async () => {} }).answer.approved, false);
  assert.equal(planPromptResponse({ kind: 'setup.serviceConsent' }, { approvePairing: async () => {}, serviceConsent: 'approve' }).answer.approved, true);
  assert.equal(planPromptResponse({ kind: 'setup.accountConsent' }, { approvePairing: async () => {}, serviceConsent: 'approve' }).answer.approved, false);
});

test('current token-only authRequest is approved with its opaque response and answers the blocking prompt', () => {
  const prompt = { kind: 'authRequest', publicKey: 'pk', responseKind: 'tokenOnly', response: 'sealed', relayUrl: 'http://relay:3005', cliProvenance: 'managed' };
  assert.deepEqual(planPromptResponse(prompt, { approvePairing: async () => {} }), {
    kind: 'authRequest', action: 'approve-pairing', publicKey: 'pk', prompt, answer: { approved: true },
  });
});

test('current desktop observes managed provenance in the prompt and version/service in daemon status', () => {
  const observed = FRESH_OK();
  observed.setup.result.data = { machineId: 'm1' };
  observed.setup.prompts = [{ kind: 'authRequest', cliProvenance: 'managed' }];
  assert.deepEqual(evaluateFreshSetup(observed).filter(entry => !entry.pass), []);
  observed.systemd.mainPid = 99;
  assert.ok(evaluateFreshSetup(observed).some(entry => entry.check.includes('MainPID') && !entry.pass));
  observed.systemd.mainPid = 42;
  observed.status.daemon.healthy = false;
  assert.ok(evaluateFreshSetup(observed).some(entry => entry.check.includes('authenticated daemon health') && !entry.pass));
});

test('token-only approval posts the provided response without inventing account key material', async () => {
  const requests = [];
  await approveTokenOnlyPairing({ relayUrl: 'http://relay:3005', token: 'fixture-token', publicKey: 'fixture-key', response: 'opaque',
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return Response.json(init ? { success: true } : { status: 'pending' });
    } });
  assert.equal(requests[1].url, 'http://relay:3005/v1/auth/response');
  assert.deepEqual(JSON.parse(requests[1].init.body), { publicKey: 'fixture-key', response: 'opaque', responseKind: 'tokenOnly', authorizeUnattendedTeamAccess: true });
  assert.equal(requests[1].init.headers.authorization, 'Bearer fixture-token');
  await assert.rejects(approveTokenOnlyPairing({ relayUrl: 'http://relay:3005', token: 'fixture-token', publicKey: 'fixture-key', response: 'opaque',
    fetchImpl: async () => Response.json({ status: 'not_found' }) }), /request_not_found/);
});

test('the current reachability probe uses the public machine Action and rejects an incomplete refresh', () => {
  const run = status => desktopSetup.probeCurrentDesktopMachine({ machineId: 'm1', serverId: 'home', runCli: args => {
    assert.deepEqual(args, ['machines', 'capabilities', 'detect', '--machine-id', 'm1', '--server-id', 'home', '--json']);
    return { status: 0, stdout: JSON.stringify({ ok: true, data: { status } }) };
  } });
  assert.deepEqual(run('completed'), { ok: true, machineId: 'm1' });
  assert.equal(run('failed').ok, false);
});

// A stand-in executor speaking hsetup's JSON-lines protocol: it reads the spec, emits a pairing
// prompt, blocks on the answer line exactly as `readLineAbortable` does, and reports what it read.
const FAKE_HSETUP = `#!/usr/bin/env node
const rl = require('node:readline').createInterface({ input: process.stdin });
const it = rl[Symbol.asyncIterator]();
(async () => {
  const spec = JSON.parse((await it.next()).value);
  const out = (value) => process.stdout.write(JSON.stringify({ protocolVersion: 1, taskId: 't', ...value }) + '\\n');
  out({ tsMs: 1, type: 'progress', stepId: 'setup.thisComputer.ensureCli' });
  out({ tsMs: 2, type: 'prompt', stepId: 'setup.thisComputer.auth.request', message: 'Approve', data: { kind: 'setup.pairThisComputer', publicKeyB64Url: 'PUBKEY' } });
  const answer = JSON.parse((await it.next()).value);
  out({ ok: answer.approved === true, data: { kind: spec.kind, answer } });
  rl.close();
})();
`;

test('the driver sends the spec, approves the pairing before answering, and returns the result', async () => withTempDirAsync(async (dir) => {
  const script = join(dir, 'hsetup');
  writeFileSync(script, FAKE_HSETUP);
  chmodSync(script, 0o755);
  const order = [];
  const run = await runHsetupTask({
    command: script,
    args: [],
    kind: 'setup.thisComputer.v1',
    params: { channel: 'stable' },
    handlers: { approvePairing: async (publicKey) => { order.push(`approve:${publicKey}`); } },
  });
  assert.equal(run.exitCode, 0);
  assert.deepEqual(order, ['approve:PUBKEY']);
  assert.equal(run.result.ok, true);
  assert.deepEqual(run.result.data, { kind: 'setup.thisComputer.v1', answer: { approved: true } });
  assert.deepEqual(run.prompts, [{ kind: 'setup.pairThisComputer', stepId: 'setup.thisComputer.auth.request', answered: true, approved: true }]);
}));

test('a failed approval stops the run instead of answering the prompt', async () => withTempDirAsync(async (dir) => {
  const script = join(dir, 'hsetup');
  writeFileSync(script, FAKE_HSETUP);
  chmodSync(script, 0o755);
  await assert.rejects(runHsetupTask({
    command: script,
    args: [],
    kind: 'setup.thisComputer.v1',
    params: {},
    handlers: { approvePairing: async () => { throw new Error('approve failed: relay rejected'); } },
  }), /approve failed/);
}));

const FRESH_OK = () => ({
  expectedCliVersion: '0.2.13',
  precondition: { happierOnPath: '', happierHomeExists: false, userUnits: '' },
  inspection: { exitCode: 0, result: { ok: true, data: {} }, prompts: [] },
  setup: { exitCode: 0, result: { ok: true, data: { machineId: 'm1' } }, prompts: [{ kind: 'authRequest', cliProvenance: 'managed' }] },
  feedServedArchive: true,
  pathCommand: '/home/happy/.happier/bin/happier',
  pathCommandResolved: '/home/happy/.happier/cli/versions/0.2.13/happier',
  pathVersion: '0.2.13',
  status: {
    service: { installed: true, running: true },
    daemon: { serviceManaged: true, startedWithCliVersion: '0.2.13', healthy: true, pid: 42 },
    auth: { machineId: 'm1' },
  },
  systemd: { active: 'active', enabled: 'enabled', mainPid: 42 },
  probe: { ok: true, machineId: 'm1' },
});

test('systemd observation uses the CLI installed unit path instead of its cross-platform daemon label', () => {
  const units = [];
  const observed = desktopSetup.readSystemdState({
    serviceStatus: { installed: true, installedPath: '/home/happy/.config/systemd/user/happier-daemon.default.service', owner: { serviceLabel: 'com.happier.cli.daemon.default' } },
    run: (command) => {
      units.push(command);
      return { stdout: command.includes('MainPID') ? '42\n' : command.includes('is-enabled') ? 'enabled\n' : 'active\n' };
    },
  });
  assert.deepEqual(observed, { unit: 'happier-daemon.default.service', active: 'active', enabled: 'enabled', mainPid: 42 });
  assert.ok(units.every((command) => command.includes("'happier-daemon.default.service'")));
  assert.throws(() => desktopSetup.readSystemdState({ serviceStatus: { installed: false }, run: () => { throw new Error('must not probe a guessed unit'); } }), /installed systemd unit/);
});

test('the upgrade baseline binds the CLI from the immutable desktop source, even after cli-stable advances', async () => {
  const realFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async (url) => {
    requested.push(String(url));
    if (String(url).endsWith('/ui-desktop-stable')) return Response.json({ assets: [{ name: 'happier-ui-desktop-linux-x86_64-v0.2.12.deb.sha256' }] });
    if (String(url).endsWith('/contents/apps/cli/package.json?ref=ui-desktop-v0.2.12')) return Response.json({ version: '0.2.12' });
    if (String(url).endsWith('/cli-stable')) return Response.json({ assets: [{ name: 'checksums-happier-v0.2.16.txt' }] });
    throw new Error(`Unexpected GitHub boundary request: ${url}`);
  };
  try {
    assert.deepEqual(await resolvePublishedStableBaseline({ repo: 'o/r' }), { cliTag: 'cli-v0.2.12', desktopTag: 'ui-desktop-v0.2.12' });
    assert.equal(requested.some((url) => url.endsWith('/cli-stable')), false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('fresh setup passes only when every user-visible outcome holds', () => {
  assert.ok(evaluateFreshSetup(FRESH_OK()).every((entry) => entry.pass));

  const githubCli = FRESH_OK();
  githubCli.feedServedArchive = false;
  githubCli.status.daemon.startedWithCliVersion = '0.2.12';
  const failed = evaluateFreshSetup(githubCli).filter((entry) => !entry.pass).map((entry) => entry.check);
  assert.deepEqual(failed, ['CLI is managed and is the build under test', 'CLI archive came from the staged release feed', 'daemon runs the build under test for the paired machine']);

  const unreachable = FRESH_OK();
  unreachable.probe = { ok: false, error: 'rpc not acknowledged' };
  assert.deepEqual(evaluateFreshSetup(unreachable).filter((entry) => !entry.pass).map((entry) => entry.check), [
    'machine answers a relay-routed capabilities refresh (INV10)',
  ]);
});

const UPGRADE_OK = () => ({
  previousCliVersion: '0.2.12',
  expectedCliVersion: '0.2.13',
  previousSetup: { exitCode: 0, result: { ok: true, data: { machineId: 'm1' } } },
  previousStatus: { daemon: { startedWithCliVersion: '0.2.12' }, auth: { machineId: 'm1' } },
  previousProbe: { ok: true, machineId: 'm1' },
  newInspection: { exitCode: 0, result: { ok: true, data: {} } },
  newSetup: { exitCode: 0, result: { ok: true, data: {} }, prompts: [] },
  update: { exitCode: 0, result: { ok: true, data: { previousVersion: '0.2.13', version: '0.2.13', restarted: true } } },
  finalStatus: {
    daemon: { startedWithCliVersion: '0.2.13', healthy: true, serviceManaged: true, pid: 42 },
    auth: { machineId: 'm1' },
  },
  systemd: { active: 'active', mainPid: 42 },
  finalProbe: { ok: true, machineId: 'm1' },
});

test('the released predecessor sets up the persisted relay, not a caller-only URL override', async () => {
  // The separate shipped 0.2.12 hsetup/CLI processes are the boundary. Its tagged source reads
  // server current's persisted profile; service units follow that profile, not caller URL env.
  let acquired = false;
  let selectedRelay = 'https://api.happier.dev';
  const previousSetup = await desktopSetup.runPredecessorSetup({
    relayUrl: 'http://relay:3005',
    webappUrl: 'http://relay:3005',
    setupParams: { surface: 'desktop.ui', target: 'thisComputer' },
    inspectionParams: { target: { kind: 'local' }, mode: 'user' },
    runHsetup: async (kind, _params, env) => {
      if (kind === 'daemon.service.status.v1') {
        acquired = true;
        return { exitCode: 0, result: { ok: true } };
      }
      return { exitCode: 0, result: { ok: selectedRelay === 'http://relay:3005' && !env?.HAPPIER_SERVER_URL } };
    },
    runCli: (args) => {
      assert.ok(acquired, 'CLI must be acquired before selecting the relay');
      assert.deepEqual(args, ['server', 'set', '--server-url', 'http://relay:3005', '--webapp-url', 'http://relay:3005', '--json']);
      selectedRelay = args[args.indexOf('--server-url') + 1];
      return { status: 0 };
    },
  });
  assert.equal(previousSetup.result.ok, true, 'old setup and its service must use the Docker relay');
});

test('predecessor setup params are what each released desktop sent, filled from the run target', () => {
  const target = { relayUrl: 'http://relay:3005', webappUrl: 'http://relay:3005', channel: 'stable', accountId: 'acct-1' };
  // ui-desktop-v0.2.12 sent fixed params and ignored any relay target.
  assert.deepEqual(resolvePredecessorSetupParams('ui-desktop-v0.2.12', target), { surface: 'desktop.ui', target: 'thisComputer' });
  // ui-desktop-v0.2.17 requires the explicit relay, account and channel of the signed-in app.
  assert.deepEqual(resolvePredecessorSetupParams('ui-desktop-v0.2.17', target), {
    activeRelayUrl: 'http://relay:3005',
    activeWebappUrl: 'http://relay:3005',
    activeLocalRelayUrl: null,
    channel: 'stable',
    expectedAccountId: 'acct-1',
    surface: 'desktop.ui',
  });
  // ui-desktop-v0.2.19 and v0.2.21 send the same contract as 0.2.17.
  for (const tag of ['ui-desktop-v0.2.19', 'ui-desktop-v0.2.21', 'ui-desktop-v0.2.22']) {
    assert.deepEqual(resolvePredecessorSetupParams(tag, target), resolvePredecessorSetupParams('ui-desktop-v0.2.17', target));
  }
});

// Real Git objects are the boundary: working-tree bytes must never authorize a tagged release.
const SETUP_CONTRACT_FILES = [
  'apps/ui/sources/components/systemTasks/buildLocalMachineSetupSystemTaskSpec.ts',
  'apps/bootstrap/src/systemTasks/kinds/setupThisComputer.ts',
];
const SETUP_TARGET = { relayUrl: 'http://relay:3005', webappUrl: 'http://relay:3005', channel: 'stable', accountId: 'acct-1' };

function setupContractRepo(dir, latestContents = ['builder', 'parser']) {
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init');
  git('config', 'user.name', 'Setup contract test');
  git('config', 'user.email', 'setup-test@example.invalid');
  const release = (tag, contents) => {
    SETUP_CONTRACT_FILES.forEach((file, index) => {
      mkdirSync(join(dir, file, '..'), { recursive: true });
      writeFileSync(join(dir, file), contents[index]);
    });
    git('add', '--', ...SETUP_CONTRACT_FILES);
    git('commit', '--allow-empty', '-m', 'test: setup contract fixture');
    git('tag', '-a', tag, '-m', tag);
  };
  release('ui-desktop-v0.2.12', ['builder', 'parser']);
  release('ui-desktop-v0.2.17', ['builder', 'parser']);
  release('ui-desktop-v0.2.22', latestContents);
  return release;
}

test('a shallow validation checkout fetches the exact missing desktop setup tags', () => withTempDir((remote) => {
  const release = setupContractRepo(remote);
  const predecessor = 'ui-desktop-v0.2.23';
  release('ui-desktop-v0.2.19', ['builder', 'parser']);
  release('ui-desktop-v0.2.21', ['builder', 'parser']);
  release(predecessor, ['builder', 'parser']);
  withTempDir((checkout) => {
    const git = (...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    git('clone', '--no-tags', '--depth=1', pathToFileURL(remote).href, '.');
    assert.deepEqual(resolvePredecessorSetupParams(predecessor, SETUP_TARGET, { repoDir: checkout, tagRemote: 'origin' }),
      resolvePredecessorSetupParams('ui-desktop-v0.2.22', SETUP_TARGET));
    const tags = git('tag', '--list').trim().split('\n');
    assert.deepEqual(tags, ['ui-desktop-v0.2.12', 'ui-desktop-v0.2.17', 'ui-desktop-v0.2.19', 'ui-desktop-v0.2.21', 'ui-desktop-v0.2.22', predecessor]);
  });
}));

test('an uncharacterized predecessor reuses the newest byte-identical characterized tag', () => withTempDir((dir) => {
  const release = setupContractRepo(dir);
  release('ui-desktop-v0.2.23', ['builder', 'parser']);
  // Dirty source is deliberately different from the immutable tag objects.
  writeFileSync(join(dir, SETUP_CONTRACT_FILES[0]), 'uncommitted change');
  assert.deepEqual(resolvePredecessorSetupParams('ui-desktop-v0.2.23', SETUP_TARGET, { repoDir: dir }),
    resolvePredecessorSetupParams('ui-desktop-v0.2.22', SETUP_TARGET));
}));

for (const [index, file] of SETUP_CONTRACT_FILES.entries()) {
  test(`an uncharacterized predecessor with changed ${file} blocks with characterization guidance`, () => withTempDir((dir) => {
    const release = setupContractRepo(dir);
    const contents = ['builder', 'parser'];
    contents[index] = 'changed contract';
    release('ui-desktop-v0.2.23', contents);
    assert.throws(() => resolvePredecessorSetupParams('ui-desktop-v0.2.23', SETUP_TARGET, { repoDir: dir }), (error) => {
      assert.match(error.message, /ui-desktop-v0\.2\.23/);
      assert.ok(error.message.includes(file));
      assert.match(error.message, /characteriz/);
      return true;
    });
  }));
}

test('contract resolution can use an older matching characterization and fails closed on missing tag objects', () => withTempDir((dir) => {
  const release = setupContractRepo(dir, ['new builder', 'new parser']);
  release('ui-desktop-v0.2.23', ['builder', 'parser']);
  assert.deepEqual(resolvePredecessorSetupParams('ui-desktop-v0.2.23', SETUP_TARGET, { repoDir: dir }),
    resolvePredecessorSetupParams('ui-desktop-v0.2.17', SETUP_TARGET));
  assert.throws(() => resolvePredecessorSetupParams('ui-desktop-v0.2.99', SETUP_TARGET, { repoDir: dir }), /ui-desktop-v0\.2\.99.*missing tag object/);
  release('ui-desktop-v0.2.24', ['builder', 'parser']);
  execFileSync('git', ['rm', '--', SETUP_CONTRACT_FILES[1]], { cwd: dir, stdio: 'pipe' });
  execFileSync('git', ['commit', '-m', 'test: remove contract consumer'], { cwd: dir, stdio: 'pipe' });
  execFileSync('git', ['tag', 'ui-desktop-v0.2.25'], { cwd: dir, stdio: 'pipe' });
  assert.throws(() => resolvePredecessorSetupParams('ui-desktop-v0.2.25', SETUP_TARGET, { repoDir: dir }), /ui-desktop-v0\.2\.25.*setupThisComputer\.ts/);
}));

test('upgrade fails when the service keeps running the previous CLI (stale daemon)', () => {
  assert.ok(evaluateUpgrade(UPGRADE_OK()).every((entry) => entry.pass));

  const stale = UPGRADE_OK();
  stale.finalStatus.daemon.startedWithCliVersion = '0.2.12';
  assert.deepEqual(evaluateUpgrade(stale).filter((entry) => !entry.pass).map((entry) => entry.check), [
    'daemon restarted on the new CLI (INV8 cliVersionMatches)',
  ]);

  const newMachine = UPGRADE_OK();
  newMachine.finalStatus.auth.machineId = 'm2';
  newMachine.finalProbe.machineId = 'm2';
  assert.ok(evaluateUpgrade(newMachine).some((entry) => entry.check === 'still the same machine' && !entry.pass));
});

test('a desktop-only release pins the rolling channel CLI once to its immutable tag', async () => {
  // GitHub's release API is the network boundary; the real asset parsing runs beneath it.
  const requested = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    requested.push(String(url));
    const assets = String(url).endsWith('/cli-stable')
      ? [{ name: 'happier-v0.2.13-linux-x64.tar.gz' }, { name: 'checksums-happier-v0.2.13.txt' }, { name: 'checksums-happier-v0.2.13.txt.minisig' }]
      : [{ name: 'README.md' }];
    return new Response(JSON.stringify({ assets }), { status: 200 });
  };
  try {
    assert.equal(await resolvePublishedCliTag({ repo: 'o/r', channel: 'stable' }), 'cli-v0.2.13');
    assert.deepEqual(requested, ['https://api.github.com/repos/o/r/releases/tags/cli-stable']);
    await assert.rejects(resolvePublishedCliTag({ repo: 'o/r', channel: 'preview' }), /could not resolve the published cli-preview/);
  } finally {
    globalThis.fetch = realFetch;
  }
});
