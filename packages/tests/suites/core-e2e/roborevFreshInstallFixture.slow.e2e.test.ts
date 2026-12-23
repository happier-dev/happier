// @happier-test-preparation host-native

import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { MachineCapabilityInstallOutputSchema } from '@happier-dev/protocol/actions/specs/machineConnection';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createRunDirs } from '../../src/testkit/runDir';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'core' });

it.skipIf(process.platform !== 'linux' || process.arch !== 'x64')('installs RoboRev through the CLI on a freshly enrolled Linux x64 Machine', async () => {
    const testDir = run.testDir('roborev-fresh-install');
    const systemHome = join(testDir, 'system-home');
    await mkdir(systemHome, { recursive: true });
    const env = { HOME: systemHome, XDG_CACHE_HOME: join(systemHome, '.cache'),
        XDG_DATA_HOME: join(systemHome, '.local', 'share'), GITHUB_TOKEN: undefined, GH_TOKEN: undefined };
    const home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', daemonEnv: env });
    try {
        const account = await home.createAccount('roborev-fresh-install');
        const { homeDir, target } = await home.enrollDaemon(account);
        const receipt = await runCliJson({
            testDir, cliHomeDir: homeDir, serverUrl: home.actionServerApiUrl, webappUrl: home.server.baseUrl,
            label: 'install-roborev', env: { ...process.env, ...env, NODE_OPTIONS: home.sourceOptions },
            launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
            args: ['actions', 'invoke', 'machines.capabilities.install', '--input-json',
                JSON.stringify({ machineId: target.machineId, capabilityId: 'dep.review-roborev', method: 'install' }),
                '--yes', '--json'],
        });
        expect(receipt.ok).toBe(true);
        const outcome = MachineCapabilityInstallOutputSchema.parse(receipt.data);
        expect(outcome).toMatchObject({ supported: true, response: { ok: true } });
    } finally {
        await home.stop();
    }
});
