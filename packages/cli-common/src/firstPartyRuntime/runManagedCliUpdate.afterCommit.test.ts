import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Real file system; removing the pruned `versions/0.9.0` fails with a non-retryable EIO. */
const fault = vi.hoisted(() => ({ failPrunePathPart: '', failLockRelease: false }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    rm: vi.fn(async (...args: Parameters<typeof actual.rm>) => {
      const target = String(args[0]).replace(/\\/g, '/');
      if (fault.failLockRelease && /\/cli\.mutation\.lock$/u.test(target)) {
        throw Object.assign(new Error('EBUSY: resource busy or locked, rm'), { code: 'EBUSY' });
      }
      if (fault.failPrunePathPart && target.endsWith(fault.failPrunePathPart)) {
        throw Object.assign(new Error('EIO: i/o error, rm'), { code: 'EIO' });
      }
      return await actual.rm(...args);
    }),
  };
});

import { installVersionedPayload, readInstalledVersionMarkers, readLastCliUpdateResult, resolveFirstPartyInstallLayout, runManagedCliUpdate } from './index.js';

async function createPayload(rootDir: string, versionId: string): Promise<string> {
  const payloadRoot = join(rootDir, `payload-${versionId}-${Math.random().toString(16).slice(2)}`);
  await mkdir(join(payloadRoot, 'package-dist'), { recursive: true });
  await writeFile(join(payloadRoot, process.platform === 'win32' ? 'happier.exe' : 'happier'), `binary-${versionId}`, 'utf8');
  await writeFile(join(payloadRoot, 'package-dist', 'index.mjs'), 'export {};\n', 'utf8');
  return payloadRoot;
}

describe('runManagedCliUpdate after commit', () => {
  let homeDir = '';
  let env: NodeJS.ProcessEnv;
  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-update-prune-'));
    env = { HAPPIER_HOME_DIR: homeDir };
  });
  afterEach(async () => {
    fault.failPrunePathPart = '';
    fault.failLockRelease = false;
    vi.unstubAllEnvs();
    await rm(homeDir, { recursive: true, force: true });
  });

  async function installInitialVersions(): Promise<void> {
    if (process.platform !== 'win32') {
      // The test payloads have no running process. Supply that OS observation independently of the runner.
      const tools = join(homeDir, 'tools');
      await mkdir(tools);
      await writeFile(join(tools, 'ps'), '#!/bin/sh\nprintf "%s\\n" "$(id -u) fixture-process"\n', { mode: 0o755 });
      await writeFile(join(tools, 'lsof'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      vi.stubEnv('PATH', `${tools}:${process.env.PATH}`);
    }
    for (const versionId of ['0.9.0', '1.0.0']) {
      await installVersionedPayload({ componentId: 'happier-cli', versionId, processEnv: env, payloadRoot: await createPayload(homeDir, versionId) });
    }
  }

  async function prepareUpdate() {
    const payloadRoot = await createPayload(homeDir, '2.0.0');
    return { versionId: '2.0.0', payloadRoot, cleanup: async () => {} };
  }

  async function readFixtureVersion(command: string) {
    return (await readFile(command, 'utf8')).replace('binary-', '');
  }

  it('keeps the recovery version during the restart, then commits and prunes', async () => {
    await installInitialVersions();
    const layout = resolveFirstPartyInstallLayout({ componentId: 'happier-cli', processEnv: env });
    const observedDuringRestart: string[][] = [];

    const result = await runManagedCliUpdate({
      channel: 'stable',
      processEnv: env,
      preparePayload: prepareUpdate,
      readVersion: readFixtureVersion,
      restartServiceDaemon: async ({ expectedVersion, phase }) => {
        expect(phase).toBe('activated');
        expect(expectedVersion).toBe('2.0.0');
        expect(readLastCliUpdateResult({ channel: 'stable', processEnv: env })).toMatchObject({ outcome: 'pendingReconnect', targetVersion: '2.0.0' });
        observedDuringRestart.push((await readdir(layout.versionsDir)).sort());
      },
    });

    expect(result).toMatchObject({ outcome: 'succeeded', previousVersion: '1.0.0', targetVersion: '2.0.0', restarted: true });
    expect(observedDuringRestart).toEqual([['0.9.0', '1.0.0', '2.0.0']]);
    expect((await readdir(layout.versionsDir)).sort()).toEqual(['1.0.0', '2.0.0']);
    expect(await readInstalledVersionMarkers(layout)).toEqual({ currentVersionId: '2.0.0', previousVersionId: '1.0.0' });
    expect(readLastCliUpdateResult({ channel: 'stable', processEnv: env })).toMatchObject({ outcome: 'succeeded', targetVersion: '2.0.0' });
    expect(existsSync(`${layout.installRoot}.mutation.lock`)).toBe(false);
  });

  it('records a proven update as succeeded when pruning an old version fails, and reports the prune as a warning', async () => {
    await installInitialVersions();
    fault.failPrunePathPart = 'versions/0.9.0';
    const warnings: string[] = [];

    const result = await runManagedCliUpdate({
      channel: 'stable',
      processEnv: env,
      preparePayload: prepareUpdate,
      readVersion: readFixtureVersion,
      restartServiceDaemon: async () => {},
      onWarning: (message) => { warnings.push(message); },
    });

    expect(result).toMatchObject({ outcome: 'succeeded', targetVersion: '2.0.0', restarted: true });
    expect(readLastCliUpdateResult({ channel: 'stable', processEnv: env })).toMatchObject({ outcome: 'succeeded', targetVersion: '2.0.0' });
    expect(await readInstalledVersionMarkers(resolveFirstPartyInstallLayout({ componentId: 'happier-cli', processEnv: env })))
      .toEqual({ currentVersionId: '2.0.0', previousVersionId: '1.0.0' });
    expect(warnings).toEqual([expect.stringContaining('EIO')]);
  });

  it('keeps a proven update succeeded when releasing the install lock fails, and reports the release as a diagnostic', async () => {
    await installVersionedPayload({ componentId: 'happier-cli', versionId: '1.0.0', processEnv: env, payloadRoot: await createPayload(homeDir, '1.0.0') });
    const warnings: string[] = [];

    const result = await runManagedCliUpdate({
      channel: 'stable',
      processEnv: env,
      preparePayload: async () => {
        fault.failLockRelease = true;
        return prepareUpdate();
      },
      readVersion: readFixtureVersion,
      restartServiceDaemon: async () => {},
      onWarning: (message) => { warnings.push(message); },
    });

    expect(result).toMatchObject({ outcome: 'succeeded', targetVersion: '2.0.0' });
    expect(readLastCliUpdateResult({ channel: 'stable', processEnv: env })).toMatchObject({ outcome: 'succeeded' });
    expect(warnings).toEqual([expect.stringMatching(/lock.*could not be released/iu)]);
  });
});
