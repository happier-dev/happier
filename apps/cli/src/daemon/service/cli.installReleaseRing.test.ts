import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import type { DaemonServiceInstallPlan } from './plan';

it.skipIf(process.platform !== 'linux').each([
  { program: 'npm alpha', version: '0.3.0-alpha.1225', marker: null, target: null, ring: 'alpha', unit: 'happier-daemon-alpha.default', folder: '.happier-alpha' },
  { program: 'native alpha', version: '0.3.0', marker: 'alpha', target: 'stable', ring: 'stable', unit: 'happier-daemon.default', folder: '.happier' },
  { program: 'native alpha', version: '0.3.0', marker: 'alpha', target: 'preview', ring: 'preview', unit: 'happier-daemon.default', folder: '.happier' },
  { program: 'native alpha with an inherited home', version: '0.3.0', marker: 'alpha', target: 'stable', ring: 'stable', unit: 'happier-daemon.default', folder: '.happier-custom', override: true },
  { program: 'stable', version: '0.3.0', marker: null, target: 'alpha', ring: 'alpha', unit: 'happier-daemon-alpha.default', folder: '.happier-alpha' },
  { program: 'stable', version: '0.3.0', marker: null, target: null, ring: 'stable', unit: 'happier-daemon.default', folder: '.happier' },
])('$program service install (target $target) plans $unit with $folder', async ({ version, marker, target, ring, unit, folder, override }) => {
  const home = await mkdtemp(join(tmpdir(), 'happier-service-release-ring-'));
  const previousArgv = process.argv;
  const previousExitCode = process.exitCode;
  const output = captureStdoutJsonOutput<{ ok: boolean; plan: DaemonServiceInstallPlan }>();
  let restoreRing: (() => void) | undefined;
  try {
    const launcher = join(home, marker === 'alpha' ? 'halpha.mjs' : 'happier.mjs');
    const argv = ['install', '--dry-run', '--json', ...(target ? ['--channel', target] : [])];
    process.argv = [process.execPath, launcher, 'service', ...argv];
    await writeFile(launcher, '');
    if (marker) await writeFile(join(home, 'public-release-ring.id'), `${marker}\n`);
    const stableDir = join(home, '.happier');
    await mkdir(stableDir);
    const defaultMarker = join(stableDir, 'default-cli-release-channel.json');
    const stableMarker = '{"releaseChannel":"stable"}\n';
    await writeFile(defaultMarker, stableMarker);

    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    vi.stubEnv('HAPPIER_HOME_DIR', override ? join(home, folder) : undefined);
    vi.stubEnv('HAPPIER_PUBLIC_RELEASE_CHANNEL', undefined);
    vi.stubEnv('HAPPIER_RELEASE_RING', undefined);
    vi.stubEnv('HAPPIER_RELEASE_CHANNEL', undefined);
    vi.stubEnv('HAPPIER_DAEMON_SERVICE_CHANNEL', undefined);
    vi.stubEnv('HAPPIER_DAEMON_SERVICE_USER_HOME_DIR', home);
    vi.stubEnv('HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR', undefined);
    vi.stubEnv('HAPPIER_DAEMON_SERVICE_NODE_PATH', process.execPath);
    vi.stubEnv('HAPPIER_DAEMON_SERVICE_ENTRY_PATH', launcher);
    vi.stubEnv('HAPPIER_DAEMON_SERVICE_INSTANCE_ID', 'fixture');
    vi.stubEnv('HAPPIER_DAEMON_SERVICE_TARGET_MODE', undefined);
    vi.stubEnv('XDG_CONFIG_HOME', join(home, '.config'));
    vi.resetModules();
    vi.doMock('../../../package.json', async (importOriginal) => {
      const original = await importOriginal<{ default: typeof import('../../../package.json') }>();
      return { default: { ...original.default, version } };
    });
    const { readCliProcessReleaseRing } = await import('@/cli/runtime/publicReleaseChannel');
    const { setHappyHomeReleaseRing } = await import('@happier-dev/cli-common/firstPartyRuntime/resolveManagedCliReleaseChannel');
    const previousRing = setHappyHomeReleaseRing(readCliProcessReleaseRing());
    restoreRing = () => { setHappyHomeReleaseRing(previousRing); };

    const { runDaemonServiceCliCommand } = await import('./cli');
    await runDaemonServiceCliCommand({ argv });
    const result = output.json();
    expect(result).toMatchObject({ ok: true, plan: { files: [{ path: expect.any(String), content: expect.any(String) }] } });
    const [definition] = result.plan.files;
    expect(basename(definition.path)).toBe(`${unit}.service`);
    expect(definition.content.match(/HAPPIER_HOME_DIR=([^"\r\n]+)/)?.[1]).toBe(join(home, folder));
    expect(definition.content).toContain(`HAPPIER_PUBLIC_RELEASE_CHANNEL=${ring}`);
    expect(await readFile(defaultMarker, 'utf8')).toBe(stableMarker);
  } finally {
    output.restore();
    restoreRing?.();
    process.argv = previousArgv;
    process.exitCode = previousExitCode;
    vi.doUnmock('../../../package.json');
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  }
});
