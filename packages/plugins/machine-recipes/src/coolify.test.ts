import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyMachineSetupEffectPlan, checkMachineSetupEffectPlan, createMachineSetupNativeBackend, runMachineSetupNativeCommand,
} from '@happier-dev/cli-common/machineSetup';
import { MachineRecipeStepV1Schema } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { expect, it, onTestFinished } from 'vitest';
import { coolify } from './coolify.js';

function installation(state: string) {
  const root = mkdtempSync(join(tmpdir(), 'happier-coolify-check-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'uname'), '#!/bin/sh\necho Linux\n', { mode: 0o755 });
  writeFileSync(join(root, 'docker'), `#!/bin/sh
[ "$FIXTURE_STATE" != denied ] || exit 1
case "$1 $2" in
  'info ') exit 0 ;;
  'container ls')
    [ "$FIXTURE_STATE" != list-failed ] || exit 1
    # A healthy sibling must never count as the Coolify app.
    echo coolify-proxy
    case "$FIXTURE_STATE:$*" in
      healthy:*) echo coolify ;;
      stopped:*--all*) echo coolify ;;
      unhealthy:*health=healthy*|starting:*health=healthy*) ;;
      unhealthy:*|starting:*) echo coolify ;;
    esac ;;
  *) exit 99 ;;
esac
`, { mode: 0o755 });
  const install = coolify.steps.find(step => step.id === 'install');
  if (install?.kind !== 'script' || !install.check) throw new Error('Missing Coolify install probe');
  const backend = createMachineSetupNativeBackend({ platform: 'linux', run: command => {
    // All cases use the authored probe. Never run the vendor installer against
    // this fixture. A settled setup must skip the installer entirely.
    if (Buffer.from(command.inputBytes ?? []).toString() !== install.check?.body) throw new Error('Unexpected install effect');
    return runMachineSetupNativeCommand({ ...command, env: {
      ...command.env, PATH: `${root}:/usr/bin:/bin`, FIXTURE_STATE: state,
    } });
  } });
  const plan = () => checkMachineSetupEffectPlan({
    basis: { kind: 'setup', machineId: 'coolify-fixture', desiredRevision: 0 },
    steps: [MachineRecipeStepV1Schema.parse(install)], backend,
  });
  return { plan, apply: async () => applyMachineSetupEffectPlan({ plan: await plan(), backend }) };
}

it.skipIf(process.platform === 'win32')('skips the Coolify installer when its own container is running and healthy', async () => {
  const fixture = installation('healthy');
  expect((await fixture.plan()).nativeFacts).toMatchObject([{ stepId: 'install', status: 'satisfied' }]);
  expect(await fixture.apply()).toMatchObject({ status: 'applied', completedStepIds: [] });
});

it.skipIf(process.platform === 'win32').each(['stopped', 'unhealthy', 'starting', 'absent'])(
  'offers Coolify installation or repair when the app is %s', async state => {
    expect((await installation(state).plan()).nativeFacts).toMatchObject([{ stepId: 'install', status: 'drifted' }]);
  },
);

it.skipIf(process.platform === 'win32').each(['denied', 'list-failed'])(
  'keeps Coolify unavailable when Docker cannot establish container health (%s)', async state => {
    expect(await installation(state).apply()).toMatchObject({ status: 'unavailable', reason: 'required_fact_unavailable' });
  },
);

it.skipIf(process.platform !== 'linux').each([
  { os: 'debian', curlInstalled: false, args: [], calls: 'apt update\napt install\nversions\n', version: '4.1.0' },
  { os: 'debian', curlInstalled: true, args: ['--nightly'], calls: 'versions\n', version: '4.2.0' },
  { os: 'debian', curlInstalled: true, args: ['v4.0.0'], calls: 'versions\n', version: '4.0.0' },
  { os: 'unsupported', curlInstalled: true, args: [], calls: '', version: undefined },
])('resolves the installer version after prerequisites ($os, curl=$curlInstalled, $args)', ({
  os, curlInstalled, args, calls, version,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'happier-coolify-prerequisites-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  mkdirSync(join(root, 'data/coolify'), { recursive: true });
  const osRelease = join(root, 'os-release');
  writeFileSync(osRelease, 'ID=' + os + '\nVERSION_ID=12\n');
  const log = join(root, 'calls');
  writeFileSync(log, '');
  for (const command of ['awk', 'cut', 'date', 'grep', 'head', 'mkdir', 'sed', 'tail', 'tr']) {
    symlinkSync(join('/usr/bin', command), join(bin, command));
  }
  const stub = (name: string, body: string) => writeFileSync(join(bin, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
  for (const command of ['wget', 'git', 'jq', 'openssl']) stub(command, 'exit 0');
  stub('df', "printf 'Filesystem 1G-blocks Used Available Use%% Mounted\\n/dev/test 40G 5G 35G 13%% /\\n'");
  stub('curl-fixture', `[ "$*" = '-L --silent https://cdn.coollabs.io/coolify/versions.json' ] || exit 99
echo versions >>"$FIXTURE_LOG"
printf '%s\\n' '    "stable": {' '      "coolify": {' '        "version": "4.1.0"' '      },' '    },' \\
  '    "nightly": {' '      "coolify": {' '        "version": "4.2.0"' '      },' '    }'`);
  stub('apt-get', `echo "apt $1" >>"$FIXTURE_LOG"
[ "$1" != install ] || /usr/bin/ln -s "$PATH/curl-fixture" "$PATH/curl"`);
  if (curlInstalled) symlinkSync(join(bin, 'curl-fixture'), join(bin, 'curl'));

  const install = coolify.steps.find(step => step.id === 'install');
  if (install?.kind !== 'script') throw new Error('Missing Coolify installer');
  // Run the real recipe through prerequisites. Map host files and user identity into
  // the fixture, and stop before the subsequent SSH and Docker setup can run.
  const nextStep = install.body.indexOf('step_start "Checking OpenSSH server configuration"');
  expect(nextStep).toBeGreaterThan(0);
  const script = install.body.slice(0, nextStep)
    .replace('[ $EUID != 0 ]', '[ 0 != 0 ]')
    .replaceAll('/etc/os-release', osRelease)
    .replaceAll('/data/coolify', join(root, 'data/coolify'));
  const result = spawnSync('/bin/bash', ['-s', '--', ...args], {
    input: script,
    env: { PATH: bin, FIXTURE_LOG: log },
  });
  const source = join(root, 'data/coolify/source');
  const output = readFileSync(join(source, readdirSync(source)[0]!), 'utf8');
  expect(result.status, output).toBe(version ? 0 : 1);
  expect(readFileSync(log, 'utf8')).toBe(calls);
  if (version) expect(output).toContain('| Coolify           | ' + version);
  else expect(output).toContain('This script only supports');
});
