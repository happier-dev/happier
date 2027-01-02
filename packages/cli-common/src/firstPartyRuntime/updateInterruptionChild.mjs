import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';

import { resolveFirstPartyInstallLayout } from './installLayout.ts';
import { installVersionedPayload } from './installVersionedPayload.ts';
import { installOrUpdateRelayRuntimeLocal } from './relayRuntimeInstall.ts';
import { runManagedCliUpdate } from './runManagedCliUpdate.ts';

const [home, payloadRoot, scenario, versionId, cut] = process.argv.slice(2);
const componentId = scenario === 'server-acquisition' ? 'happier-server' : 'happier-cli';
const processEnv = { HAPPIER_FIRST_PARTY_INSTALL_HOME: home, HAPPIER_HOME_DIR: home };
let step = 0;

const { currentPath } = resolveFirstPartyInstallLayout({ componentId, processEnv });

function killAtBoundary() {
  process.kill(process.pid, 'SIGKILL');
  // Keep the child at this boundary even if the kernel has not delivered the signal yet.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
}

function afterMutation(name, path) {
  fs.writeSync(1, `${++step} ${name} ${path}\n`);
  if (step === Number(cut) || (cut === 'current-published' && name === 'rename' && path.endsWith(` -> ${currentPath}`))) {
    killAtBoundary();
  }
}

// Wrap actual filesystem calls, including the callback API used by proper-lockfile.
// A cut after one mutation is also a cut before the next mutation.
const mutations = ['chmod', 'copyFile', 'cp', 'link', 'mkdir', 'mkdtemp', 'rename', 'rm', 'rmdir', 'symlink',
  'unlink', 'utimes', 'writeFile'];
for (const name of mutations) {
  const promiseOperation = promises[name];
  promises[name] = async (...args) => {
    if (scenario === 'legacy-publish-failure-rollback' && name === 'rename'
      && args[1].endsWith('/current') && args[0].startsWith(`${args[1]}.tmp-`)) {
      throw Object.assign(new Error('Fixture could not publish the current link'), { code: 'EIO' });
    }
    const result = await promiseOperation(...args);
    afterMutation(name, (name === 'rename' || name === 'copyFile') ? `${args[0]} -> ${args[1]}` : args[0]);
    return result;
  };
  const operation = fs[name];
  fs[name] = (...args) => {
    const callback = args.pop();
    return operation(...args, (error, ...result) => {
      if (!error) afterMutation(name, (name === 'rename' || name === 'copyFile') ? `${args[0]} -> ${args[1]}` : args[0]);
      callback(error, ...result);
    });
  };
  const syncName = `${name}Sync`;
  const syncOperation = fs[syncName];
  fs[syncName] = (...args) => {
    const result = syncOperation(...args);
    afterMutation(syncName, args[0]);
    return result;
  };
}
// An exclusive open creates its directory entry before FileHandle.writeFile runs.
const open = promises.open;
promises.open = async (...args) => {
  const handle = await open(...args);
  if (args[1] === 'wx') {
    afterMutation('open', args[0]);
    const writeFile = handle.writeFile.bind(handle);
    handle.writeFile = async (...data) => {
      await writeFile(...data);
      afterMutation('FileHandle.writeFile', args[0]);
    };
  }
  return handle;
};
syncBuiltinESMExports();

if (['fresh-home', 'incumbent-home', 'legacy-home'].includes(scenario)) {
  await installOrUpdateRelayRuntimeLocal({
    channel: scenario === 'legacy-home' ? 'preview' : 'stable',
    mode: 'user',
    homeDir: home,
    serverBinaryPath: join(payloadRoot, 'happier-server'),
    disposableServerPayload: true,
    version: versionId,
    purpose: { kind: 'personal-home', canonicalServerUrl: 'http://127.0.0.1:43123' },
    assertPersonalHomeStopped: async () => undefined,
    env: { PORT: '43123' },
    runServiceCommands: false,
    skipHealthCheck: true,
  });
} else if (scenario === 'seed' || scenario === 'server-acquisition') {
  await installVersionedPayload({ componentId, versionId, payloadRoot, processEnv });
} else {
  const execute = (path, args) => execFileSync(path, args, { encoding: 'utf8' }).trim();
  const result = await runManagedCliUpdate({
    channel: 'stable',
    processEnv,
    targetVersion: versionId,
    onProgress: ({ phase }) => {
      if (cut === 'before-promotion' && phase === 'installing') {
        fs.writeSync(1, 'before-promotion\n');
        killAtBoundary();
      }
    },
    preparePayload: async () => ({ versionId, payloadRoot, cleanup: async () => promises.rm(payloadRoot, { recursive: true, force: true }) }),
    readVersion: async (path) => execute(path, ['--version']),
    restartServiceDaemon: async ({ phase, expectedVersion }) => {
      const actual = execute(join(home, 'bin', 'happier'), ['daemon', 'start-sync', '--takeover']);
      if (actual !== expectedVersion || (scenario.endsWith('rollback') && phase === 'activated')) {
        throw new Error(`Fixture service failed to start ${expectedVersion} (reported ${actual})`);
      }
    },
  });
  const expected = scenario.endsWith('rollback') ? 'rolledBack' : 'succeeded';
  if (result.outcome !== expected) throw new Error(JSON.stringify(result));
}
