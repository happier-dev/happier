import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it, onTestFinished } from 'vitest';
import { MachineInstallationPublicFactsV1Schema } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';

const runProcess = promisify(execFile);
const cliRoot = fileURLToPath(new URL('..', import.meta.url));

it('exports only the persistent installation public facts for hosted bootstrap', async () => {
  const isolatedHome = await mkdtemp(join(tmpdir(), 'happier-installation-public-'));
  onTestFinished(() => rm(isolatedHome, { recursive: true, force: true }));
  const run = async (...flags: string[]) => {
    const { stdout } = await runProcess(process.execPath, [
      '--conditions=happier-source', '--import', 'tsx', 'src/index.ts',
      'machine', 'installation-public-key', ...flags,
    ], {
      cwd: cliRoot,
      env: { ...process.env, HAPPIER_HOME_DIR: isolatedHome, HAPPIER_CLI_DIST_INTEGRITY_PROBE: '' },
      encoding: 'utf8',
    });
    return stdout.trim();
  };
  const first = MachineInstallationPublicFactsV1Schema.parse(JSON.parse(await run('--format=installation')));
  expect(await run()).toBe(first.installationEd25519Pk);
  expect(JSON.parse(await run('--format=installation'))).toEqual(first);
}, 30_000);
