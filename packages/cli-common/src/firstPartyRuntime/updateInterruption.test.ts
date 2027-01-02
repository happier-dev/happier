import { execFileSync, spawnSync } from 'node:child_process';
import { cp, lstat, mkdtemp, mkdir, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { resolveServiceDefinitionPath } from '../service/manager.js';
import { resolveFirstPartyActivationLockTarget, resolveFirstPartyInstallLayout } from './installLayout.js';
import { FIRST_PARTY_MUTATION_LOCK_SUFFIX } from './installLayoutContract.js';
import { writePersonalHomeServerArtifactCapability } from './personalHome/artifactContract.js';
import { resolveRelayRuntimeDefaults } from './relayRuntime.js';

const childPath = fileURLToPath(new URL('./updateInterruptionChild.mjs', import.meta.url));
const loaderPath = fileURLToPath(new URL('../../registerSourceRuntime.mjs', import.meta.url));
const oldVersion = '0.3.0';
const newVersion = '0.3.1';

async function fixture(root: string, binary: string, version: string): Promise<string> {
  const payload = await mkdtemp(join(root, 'payload-'));
  await mkdir(join(payload, 'package-dist'));
  await writeFile(join(payload, 'package-dist', 'version'), version);
  // Follow any symlink chain (the public command points through current). Refuse partial payloads.
  await writeFile(join(payload, binary), [
    '#!/bin/sh',
    'set -eu',
    'path="$0"',
    'while [ -L "$path" ]; do path="$(dirname "$path")/$(readlink "$path")"; done',
    'cat "$(dirname "$path")/package-dist/version"',
    '',
  ].join('\n'), { mode: 0o755 });
  return payload;
}

function runChild(
  home: string, payload: string, scenario: string, version: string,
  cut: number | 'current-published' | 'before-promotion' = 0, env?: NodeJS.ProcessEnv,
) {
  return spawnSync(process.execPath, [
    '--conditions=happier-source', '--import', loaderPath, childPath, home, payload, scenario, version, String(cut),
  ], { encoding: 'utf8', env });
}

// Exercise normal stale-lock reclamation for this fixture's dead updaters.
async function ageDeadUpdaterLocks(layout: ReturnType<typeof resolveFirstPartyInstallLayout>) {
  for (const lock of [`${layout.installRoot}${FIRST_PARTY_MUTATION_LOCK_SUFFIX}`, `${resolveFirstPartyActivationLockTarget(layout)}.lock`]) {
    if (await lstat(lock).then(() => true, () => false)) await utimes(lock, new Date(0), new Date(0));
  }
}

describe.skipIf(process.platform === 'win32')('first-party installation interrupted by SIGKILL', () => {
  it('keeps the CLI launchable after a second kill when retention sees a stale current marker', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-cutupdate-live-target-'));
    const home = join(root, 'home');
    const targetVersion = '0.3.2';
    const layout = resolveFirstPartyInstallLayout({
      componentId: 'happier-cli', processEnv: { HAPPIER_FIRST_PARTY_INSTALL_HOME: home },
    });
    try {
      const tools = join(root, 'tools');
      await mkdir(tools);
      // The service is down. Supply the OS census for a host with no payload in use.
      await writeFile(join(tools, 'ps'), '#!/bin/sh\nprintf "%s\\n" "$(id -u) idle-process"\n', { mode: 0o755 });
      await writeFile(join(tools, 'lsof'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const env = { ...process.env, PATH: `${tools}:${process.env.PATH}` };

      const seed = runChild(home, await fixture(root, 'happier', oldVersion), 'seed', oldVersion, 0, env);
      expect(seed.status, seed.stderr).toBe(0);
      const firstCut = runChild(home, await fixture(root, 'happier', newVersion), 'cli', newVersion, 'current-published', env);
      expect(firstCut.signal, firstCut.stderr).toBe('SIGKILL');
      expect((await readFile(join(layout.installRoot, 'current.version'), 'utf8')).trim()).toBe(oldVersion);
      const command = join(home, 'bin', 'happier');
      expect(execFileSync(command, ['--version'], { encoding: 'utf8' }).trim()).toBe(newVersion);

      // An unreferenced version proves that retention ran and observed the payloads as unused.
      const superseded = '0.2.9';
      await rename(await fixture(root, 'happier', superseded), join(layout.versionsDir, superseded));
      await ageDeadUpdaterLocks(layout);
      const secondCut = runChild(home, await fixture(root, 'happier', targetVersion), 'cli', targetVersion, 'before-promotion', env);
      expect(secondCut.signal, secondCut.stderr).toBe('SIGKILL');
      expect(secondCut.stdout.trim().split('\n').at(-1)).toBe('before-promotion');
      const versions = await readdir(layout.versionsDir);
      expect(versions).not.toContain(superseded);
      expect(versions).not.toContain(targetVersion);
      const launch = spawnSync(command, ['--version'], { encoding: 'utf8' });
      expect(launch, `Retained versions after the second cut: ${versions.join(', ')}`).toMatchObject({
        status: 0, stdout: newVersion,
      });

      await ageDeadUpdaterLocks(layout);
      const retry = runChild(home, await fixture(root, 'happier', targetVersion), 'cli', targetVersion, 0, env);
      expect(retry.status, retry.stderr).toBe(0);
      expect(execFileSync(command, ['--version'], { encoding: 'utf8' }).trim()).toBe(targetVersion);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);

  for (const scenario of ['cli', 'server-acquisition', 'rollback'] as const) {
    it(`keeps both launch paths usable at every ${scenario} mutation and completes on retry`, async () => {
      const root = await mkdtemp(join(tmpdir(), 'happier-cutupdate-'));
      const componentId = scenario === 'server-acquisition' ? 'happier-server' : 'happier-cli';
      const binary = scenario === 'server-acquisition' ? 'happier-server' : 'happier';
      try {
        const seedHome = join(root, 'seed');
        const seed = runChild(seedHome, await fixture(root, binary, oldVersion),
          scenario === 'server-acquisition' ? 'server-acquisition' : 'seed', oldVersion);
        expect(seed.status, seed.stderr).toBe(0);
        async function cloneSeed() {
          const home = await mkdtemp(join(root, 'home-'));
          await cp(seedHome, home, { recursive: true, verbatimSymlinks: true });
          return home;
        }
        const traceHome = await cloneSeed();
        const trace = runChild(traceHome, await fixture(root, binary, newVersion), scenario, newVersion);
        expect(trace.status, trace.stderr).toBe(0);
        const steps = trace.stdout.trim().split('\n');
        expect(steps.length).toBeGreaterThan(1);

        for (const [index, mutation] of steps.entries()) {
          const home = await cloneSeed();
          const layout = resolveFirstPartyInstallLayout({ componentId, processEnv: { HAPPIER_FIRST_PARTY_INSTALL_HOME: home } });
          const interrupted = runChild(home, await fixture(root, binary, newVersion), scenario, newVersion, index + 1);
          const cut = interrupted.stdout.trim().split('\n').at(-1);
          expect(interrupted.signal, interrupted.stderr || cut).toBe('SIGKILL');
          expect(cut?.split(' ')[1], mutation).toBe(mutation.split(' ')[1]);

          for (const [path, args] of [
            [join(home, 'bin', binary), ['--version']],
            [join(layout.currentPath, binary), scenario === 'server-acquisition' ? ['serve'] : ['daemon', 'start-sync', '--takeover']],
          ] as const) {
            let version: string;
            try {
              version = execFileSync(path, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
            } catch (error) {
              throw new Error(`After ${cut}, ${path} could not start; versions: ${(await readdir(layout.versionsDir)).join(', ')}`, { cause: error });
            }
            expect([oldVersion, newVersion], cut).toContain(version);
          }
          for (const marker of ['current.version', 'previous.version']) {
            const id = await readFile(join(layout.installRoot, marker), 'utf8').then(text => text.trim(), error => {
              if (error.code !== 'ENOENT') throw error;
              return null;
            });
            if (id !== null) expect(await readFile(join(layout.versionsDir, id, 'package-dist', 'version'), 'utf8'), cut).toBe(id);
          }
          await ageDeadUpdaterLocks(layout);
          const retry = runChild(home, await fixture(root, binary, newVersion), scenario === 'server-acquisition' ? 'server-acquisition' : 'cli', newVersion);
          expect(retry.status, `${cut}\n${retry.stderr}`).toBe(0);
          expect(execFileSync(join(home, 'bin', binary), ['--version'], { encoding: 'utf8' }).trim(), cut).toBe(newVersion);
          await rm(home, { recursive: true, force: true });
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }, 240_000);
  }
});

async function freshHomeFixture(root: string, version = newVersion): Promise<string> {
  const payload = await fixture(root, 'happier-server', version);
  // CREATEPACK moves the executable and sidecars in bin, then publishes bin after ui-web.
  await mkdir(join(payload, 'runtime'));
  await writeFile(join(payload, 'runtime', 'version'), version);
  await mkdir(join(payload, 'ui-web'));
  await writeFile(join(payload, 'ui-web', 'index.html'), 'web assets');
  await writeFile(join(payload, 'ui-web', 'z-version.txt'), version);
  await writePersonalHomeServerArtifactCapability(payload);
  await writeFile(join(payload, 'happier-server'), '#!/bin/sh\ncat "$(dirname "$0")/runtime/version"\n', { mode: 0o755 });
  return payload;
}

describe.skipIf(process.platform === 'win32')('fresh Personal Home install interrupted by SIGKILL', () => {
  it('publishes the whole release on retry and reclaims the interrupted extraction', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-cutupdate-home-'));
    const layoutFor = (homeDir: string) => resolveRelayRuntimeDefaults({
      platform: process.platform, mode: 'user', channel: 'stable', homeDir,
    });
    try {
      const traceHome = await mkdtemp(join(root, 'trace-'));
      const trace = runChild(traceHome, await freshHomeFixture(root), 'fresh-home', newVersion);
      expect(trace.status, trace.stderr).toBe(0);
      const steps = trace.stdout.trim().split('\n');
      expect(steps.some(step => step.includes('mkdtemp') && step.includes('/.relay-runtime-payload-'))).toBe(true);
      let stagedExtractionCuts = 0;
      for (const [index, mutation] of steps.entries()) {
        const home = await mkdtemp(join(root, 'home-'));
        const layout = layoutFor(home);
        const installedBinary = join(layout.installRoot, 'bin', 'happier-server');
        const interrupted = runChild(home, await freshHomeFixture(root), 'fresh-home', newVersion, index + 1);
        const cut = interrupted.stdout.trim().split('\n').at(-1);
        expect(interrupted.signal, interrupted.stderr || cut).toBe('SIGKILL');
        expect(cut?.split(' ')[1], mutation).toBe(mutation.split(' ')[1]);

        const stagingDirs = async () => (await readdir(layout.installRoot).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return [];
          throw error;
        })).filter(name => name.startsWith('.relay-runtime-payload-'));
        for (const dir of await stagingDirs()) {
          if (await lstat(join(layout.installRoot, dir, 'payload')).then(() => true, () => false)) stagedExtractionCuts += 1;
        }
        const launch = () => execFileSync(installedBinary, ['serve'], { encoding: 'utf8' }).trim();
        if (await lstat(installedBinary).then(() => true, () => false)) {
          expect(launch(), cut).toBe(newVersion);
          expect(await readFile(join(layout.installRoot, 'ui-web', 'index.html'), 'utf8'), cut).toBe('web assets');
        }
        const lock = `${layout.installRoot}${FIRST_PARTY_MUTATION_LOCK_SUFFIX}`;
        if (await lstat(lock).then(() => true, () => false)) await utimes(lock, new Date(0), new Date(0));
        const retry = runChild(home, await freshHomeFixture(root), 'fresh-home', newVersion);
        expect(retry.status, `${cut}\n${retry.stderr}`).toBe(0);
        expect(launch(), cut).toBe(newVersion);
        expect(await stagingDirs(), cut).toEqual([]);
        await rm(home, { recursive: true, force: true });
      }
      expect(stagedExtractionCuts).toBeGreaterThan(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 240_000);
});

describe.skipIf(process.platform === 'win32')('CLI updates with real pointer directories', () => {
  for (const marked of [true, false]) {
    it(`updates, rolls back, and retries a killed conversion (${marked ? 'with' : 'without'} markers)`, async () => {
      const root = await mkdtemp(join(tmpdir(), 'happier-cutupdate-real-current-'));
      try {
        async function seed() {
          const home = await mkdtemp(join(root, 'home-'));
          const first = runChild(home, await fixture(root, 'happier', oldVersion), 'seed', oldVersion);
          expect(first.status, first.stderr).toBe(0);
          const layout = resolveFirstPartyInstallLayout({ componentId: 'happier-cli', processEnv: { HAPPIER_FIRST_PARTY_INSTALL_HOME: home } });
          await rm(layout.currentPath);
          await cp(join(layout.versionsDir, oldVersion), layout.currentPath, { recursive: true });
          if (marked) {
            await cp(layout.currentPath, layout.previousPath, { recursive: true });
            await writeFile(join(layout.installRoot, 'previous.version'), oldVersion);
          } else {
            await rm(join(layout.installRoot, 'current.version'));
          }
          return { home, layout };
        }

        const traceHome = await seed();
        const update = runChild(traceHome.home, await fixture(root, 'happier', newVersion), 'cli', newVersion);
        expect(update.status, update.stderr).toBe(0);
        for (const scenario of ['legacy-rollback', 'legacy-publish-failure-rollback']) {
          const rollbackHome = await seed();
          const rollback = runChild(rollbackHome.home, await fixture(root, 'happier', newVersion), scenario, newVersion);
          expect(rollback.status, rollback.stderr).toBe(0);
          expect(execFileSync(join(rollbackHome.home, 'bin', 'happier'), { encoding: 'utf8' }).trim()).toBe(oldVersion);
          expect((await lstat(rollbackHome.layout.currentPath)).isDirectory()).toBe(true);
          if (marked) expect((await lstat(rollbackHome.layout.previousPath)).isDirectory()).toBe(true);
        }

        for (const pointerPath of marked ? [traceHome.layout.previousPath, traceHome.layout.currentPath] : [traceHome.layout.currentPath]) {
          const gap = update.stdout.split('\n').find(line => line.includes(`rename ${pointerPath} -> `));
          expect(gap).toBeDefined();
          const interrupted = await seed();
          const cut = runChild(interrupted.home, await fixture(root, 'happier', newVersion), 'cli', newVersion, Number(gap?.split(' ')[0]));
          expect(cut.signal, cut.stderr).toBe('SIGKILL');
          const livePath = join(interrupted.layout.installRoot, basename(pointerPath));
          await expect(lstat(livePath)).rejects.toMatchObject({ code: 'ENOENT' });
          for (const lock of [`${interrupted.layout.installRoot}${FIRST_PARTY_MUTATION_LOCK_SUFFIX}`,
            `${resolveFirstPartyActivationLockTarget(interrupted.layout)}.lock`]) {
            await utimes(lock, new Date(0), new Date(0));
          }
          const retry = runChild(interrupted.home, await fixture(root, 'happier', newVersion), 'cli', newVersion);
          expect(retry.status, retry.stderr).toBe(0);
          expect(execFileSync(join(interrupted.home, 'bin', 'happier'), { encoding: 'utf8' }).trim()).toBe(newVersion);
          expect((await readdir(interrupted.layout.installRoot)).filter(name => /^\.(current|previous)\..*rollback/u.test(name))).toEqual([]);
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }, 75_000);
  }
});

describe.skipIf(process.platform === 'win32')('incumbent Personal Home interrupted by SIGKILL', () => {
  for (const legacy of [false, true]) {
    it(`retries with the same data and settings ${legacy ? 'through legacy root relocation' : 'in place'}`, async () => {
      const root = await mkdtemp(join(tmpdir(), 'happier-cutupdate-incumbent-'));
      const defaults = (homeDir: string, channel: 'stable' | 'preview') => resolveRelayRuntimeDefaults({
        platform: process.platform, mode: 'user', channel, homeDir,
      });
      const scenario = legacy ? 'legacy-home' : 'incumbent-home';
      const targetVersion = legacy ? '0.3.1' : newVersion;
      const dataBytes = Buffer.from([8, 193, 0, 7, 209, 99]);
      const secretBytes = Buffer.from([7, 125, 0, 19, 201, 88]);
      try {
        async function seed() {
          const home = await mkdtemp(join(root, 'home-'));
          const first = runChild(home, await freshHomeFixture(root, oldVersion), 'fresh-home', oldVersion);
          expect(first.status, first.stderr).toBe(0);
          const before = defaults(home, 'stable');
          const after = defaults(home, legacy ? 'preview' : 'stable');
          if (legacy) {
            const state = join(before.installRoot, 'self-host-state.json');
            await writeFile(state, JSON.stringify({ ...JSON.parse(await readFile(state, 'utf8')), channel: 'preview' }));
          }
          await writeFile(join(before.dataDir, 'files', 'existing.bin'), dataBytes);
          await writeFile(join(before.dataDir, 'handy-master-secret.txt'), secretBytes, { mode: 0o600 });
          const settingsPath = join(before.configDir, 'server.env');
          const initialSettings = await readFile(settingsPath, 'utf8');
          await writeFile(settingsPath, initialSettings.replace(/^AUTH_ANONYMOUS_SIGNUP_ENABLED=.*$/mu, 'AUTH_ANONYMOUS_SIGNUP_ENABLED=0'));
          const settings = await readFile(join(before.configDir, 'server.env'), 'utf8');
          return { home, before, after, settings };
        }

        const traceHome = await seed();
        const trace = runChild(traceHome.home, await freshHomeFixture(root, targetVersion), scenario, targetVersion);
        expect(trace.status, trace.stderr).toBe(0);
        const steps = trace.stdout.split('\n');
        const indexOf = (text: string) => {
          const line = steps.find(line => line.slice(line.indexOf(' ') + 1) === text);
          expect(line, text).toBeDefined();
          return Number(line?.split(' ')[0]);
        };
        const target = traceHome.after.installRoot;
        const boundaries = [
          { phase: 'bin cleared', step: indexOf(`rm ${target}/bin`) },
          { phase: 'UI incomplete', step: indexOf(`mkdir ${target}/ui-web`) },
          { phase: 'before service activation', step: indexOf(`rm ${traceHome.after.dataDir}/startup-receipt.json`) },
        ];
        if (legacy) boundaries.unshift({ phase: 'just moved', step: indexOf(`rename ${traceHome.before.installRoot} -> ${target}`) });
        for (const { phase, step } of boundaries) {
          const { home, before, after, settings } = await seed();
          const cut = runChild(home, await freshHomeFixture(root, targetVersion), scenario, targetVersion, step);
          expect(cut.signal, `${phase}\n${cut.stderr}`).toBe('SIGKILL');
          const binaryPath = join(after.installRoot, 'bin', 'happier-server');
          const uiVersionPath = join(after.installRoot, 'ui-web', 'z-version.txt');
          if (phase === 'bin cleared') {
            await expect(lstat(binaryPath)).rejects.toMatchObject({ code: 'ENOENT' });
          } else if (phase === 'UI incomplete') {
            expect(execFileSync(binaryPath, { encoding: 'utf8' }).trim()).toBe(targetVersion);
            await expect(lstat(uiVersionPath)).rejects.toMatchObject({ code: 'ENOENT' });
          } else if (phase === 'before service activation') {
            expect(execFileSync(binaryPath, { encoding: 'utf8' }).trim()).toBe(targetVersion);
            expect(await readFile(uiVersionPath, 'utf8')).toBe(targetVersion);
          }
          const lock = `${after.installRoot}${FIRST_PARTY_MUTATION_LOCK_SUFFIX}`;
          await utimes(lock, new Date(0), new Date(0));
          const retry = runChild(home, await freshHomeFixture(root, targetVersion), scenario, targetVersion);
          expect(retry.status, `${cut.stdout.trim().split('\n').at(-1)}\n${retry.stderr}`).toBe(0);
          expect(await readFile(join(after.dataDir, 'files', 'existing.bin'))).toEqual(dataBytes);
          expect(await readFile(join(after.dataDir, 'handy-master-secret.txt'))).toEqual(secretBytes);
          expect(await readFile(join(after.installRoot, 'ui-web', 'z-version.txt'), 'utf8')).toBe(targetVersion);
          const updatedSettings = await readFile(join(after.configDir, 'server.env'), 'utf8');
          expect(updatedSettings).toBe(legacy ? settings.replaceAll(before.installRoot, after.installRoot) : settings);
          const installed = JSON.parse(await readFile(join(after.installRoot, 'self-host-state.json'), 'utf8'));
          expect(installed.baseUrl).toBe('http://127.0.0.1:43123');
          expect(installed.version).toBe(targetVersion);
          const servicePath = resolveServiceDefinitionPath({ platform: process.platform, mode: 'user', homeDir: home, label: after.serviceName });
          expect(await readFile(servicePath, 'utf8')).toContain(binaryPath);
          if (legacy) await expect(lstat(before.installRoot), phase).rejects.toMatchObject({ code: 'ENOENT' });
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }, 120_000);
  }
});
