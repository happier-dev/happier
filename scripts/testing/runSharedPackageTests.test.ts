import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  parseSharedPackageTestArgs,
  SHARED_PACKAGE_TEST_COMMANDS,
  runSharedPackageTests,
} from './runSharedPackageTests.ts';
import { discoverWorkspaceManifests } from './lib/workspaceManifests.ts';

test('the shared-package suite delegates every declared command to the aggregate owner', async () => {
  const executed: string[] = [];

  const commands = await runSharedPackageTests({
    commands: [
      { id: 'alpha', args: ['--filter', 'alpha', '--silent', 'run', 'test'] },
      { id: 'beta', args: ['--filter', 'beta', '--silent', 'run', 'test'] },
    ],
    runCommand: async (command) => {
      executed.push(command.id);
    },
  });

  assert.deepEqual(executed, ['alpha', 'beta']);
  assert.deepEqual(commands.map(({ id }) => id), ['alpha', 'beta']);
});

test('every package with test files is run by the shared-package job', async () => {
  const testFiles = execFileSync('git', ['ls-files', 'packages'], { encoding: 'utf8', maxBuffer: 2 ** 26 })
    .split('\n').filter((file) => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file));
  const publicSdk: string = JSON.parse(readFileSync('package.json', 'utf8')).scripts['check:public-sdk:finite:local'];
  const commands = SHARED_PACKAGE_TEST_COMMANDS.map(({ args }) => args.join(' ')).join('\n');
  const left = (await discoverWorkspaceManifests())
    // Plugins have a job that finds them by itself, and the journeys of `packages/tests` have their own jobs.
    .filter(({ workspaceDirectory }) => /^packages\/[^/]+$/.test(workspaceDirectory)
      && testFiles.some((file) => file.startsWith(`${workspaceDirectory}/`)))
    .filter(({ packageName, workspaceDirectory }) => !commands.includes(`--filter ${packageName} `)
      && !commands.includes(`--dir ${workspaceDirectory} `) && !publicSdk.split(' ').includes(`--filter=${packageName}`))
    .map(({ workspaceDirectory }) => workspaceDirectory);

  assert.deepEqual(left, []);
});

test('local selection omits only commands whose prerequisites are provisioned by CI', async () => {
  const localExecuted: string[] = [];
  const ciExecuted: string[] = [];

  const localCommands = await runSharedPackageTests({
    runCommand: async (command) => {
      localExecuted.push(command.id);
    },
  });
  const ciOptions = {
    mode: 'ci' as const,
    runCommand: async (command: { id: string; args: readonly string[] }) => {
      ciExecuted.push(command.id);
    },
  };
  const ciCommands = await runSharedPackageTests(ciOptions);

  assert.deepEqual(localExecuted, localCommands.map(({ id }) => id));
  assert.deepEqual(ciExecuted, SHARED_PACKAGE_TEST_COMMANDS.map(({ id }) => id));
  assert.deepEqual(ciCommands, SHARED_PACKAGE_TEST_COMMANDS);
  assert.ok(localExecuted.includes('privacy-kit:test'));
  assert.ok(!localExecuted.includes('privacy-kit:bun'));
  assert.ok(!localExecuted.includes('website'));
  assert.deepEqual(
    SHARED_PACKAGE_TEST_COMMANDS
      .map(({ id }) => id)
      .filter((id) => !localExecuted.includes(id)),
    SHARED_PACKAGE_TEST_COMMANDS.filter((command) => 'requiresCiProvisioning' in command).map(({ id }) => id),
  );
});

test('each CI part runs one distinct Protocol shard and collectively covers every other command once', async () => {
  const partCount = 5;
  const nonProtocolCommands: string[] = [];
  for (let part = 1; part <= partCount; part += 1) {
    const executed: string[] = [];
    await runSharedPackageTests({
      ...parseSharedPackageTestArgs(['--mode', 'ci', `--part=${part}/${partCount}`]),
      runCommand: async ({ id, args }) => {
        executed.push(id);
        if (id === 'protocol') {
          assert.deepEqual(args.slice(-1), [`--shard=${part}/${partCount}`]);
        } else {
          nonProtocolCommands.push(id);
        }
      },
    });
    assert.equal(executed.filter((id) => id === 'protocol').length, 1);
    if (executed.includes('transfers')) {
      assert.ok(executed.includes('peer-mediation'), 'transfers uses the peer-mediation build');
      assert.ok(executed.indexOf('peer-mediation') < executed.indexOf('transfers'));
    }
    const desktopIndex = executed.indexOf('desktop');
    if (desktopIndex >= 0) {
      const irohBuildIndex = executed.indexOf('iroh-native:build');
      assert.ok(irohBuildIndex >= 0 && irohBuildIndex < desktopIndex, 'Desktop preload consumes built Iroh exports');
    }
    if (executed.includes('iroh-native:test')) {
      assert.ok(executed.includes('iroh-native:build'), 'Iroh publication consumes built Node exports');
    }
    const sdkDependents = [
      'bootstrap', 'channels-protocol:build', 'email-transports-protocol:build', 'triage-protocol', 'plugin-ui:browser',
      'cli-common', 'repository-tooling', 'test-tooling:source',
    ];
    for (const id of sdkDependents) {
      assert.equal(executed.includes(id), part === 1, `${id} needs the public SDK build in part 1`);
    }
    for (const id of executed.filter((id) => id.endsWith(':build'))) {
      assert.ok(executed.indexOf(id) < executed.indexOf(id.replace(/:build$/u, ':test')), id);
    }
  }
  assert.deepEqual(nonProtocolCommands.sort(),
    SHARED_PACKAGE_TEST_COMMANDS.map(({ id }) => id).filter((id) => id !== 'protocol').sort());
});

test('the CLI rejects invalid parts and preserves the unpartitioned modes', () => {
  assert.deepEqual(parseSharedPackageTestArgs([]), { mode: 'local' });
  assert.deepEqual(parseSharedPackageTestArgs(['--mode', 'local']), { mode: 'local' });
  assert.deepEqual(parseSharedPackageTestArgs(['--mode', 'ci']), { mode: 'ci' });
  for (const args of [
    ['--mode', 'full'],
    ['--unknown'],
    ['--mode', 'local', '--part=1/5'],
    ['--mode', 'ci', '--part=0/5'],
    ['--mode', 'ci', '--part=6/5'],
    ['--mode', 'ci', '--part=1/0'],
    ['--mode', 'ci', '--part=1'],
  ]) {
    assert.throws(() => parseSharedPackageTestArgs(args), /Usage: runSharedPackageTests/u);
  }
});
