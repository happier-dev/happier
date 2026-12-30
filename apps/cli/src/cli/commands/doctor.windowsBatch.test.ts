import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { DoctorSnapshot } from '@happier-dev/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';

const { spawnSync } = vi.hoisted(() => ({
  spawnSync: vi.fn<typeof import('node:child_process').spawnSync>(),
}));

vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawnSync,
}));

const readableHomeTasks = ['happier-server', 'happier-server-dev', 'happier-server-alpha'];

const taskNames = ['happier-daemon.office', 'happier-daemon.home', 'happier-daemon.lab'];

function isFixtureTaskActive(name: string) {
  return name === 'happier-daemon.office' || name === 'happier-daemon.lab';
}

function installSchedulerFixture(folder: 'available' | 'denied', unreadableTask?: string) {
  const snapshot = (name: string) => ({
    exists: taskNames.includes(name) || readableHomeTasks.includes(name),
    active: isFixtureTaskActive(name),
    enabled: taskNames.includes(name) || readableHomeTasks.includes(name),
  });
  spawnSync.mockImplementation((command, args) => {
    const script = command === 'powershell.exe' ? args?.at(-1) ?? '' : '';
    const isFolderListing = script.includes('.GetFolder("\\Happier")');
    const taskName = /\$taskName = "([^"]+)"/u.exec(script)?.[1];
    const taskList = /\$taskNames = @\(([^)]*)\)/u.exec(script)?.[1];
    const requestedNames = taskList?.match(/"[^"]+"/gu)?.map((name) => name.slice(1, -1)) ?? [];
    const isDenied = (isFolderListing && folder === 'denied') || (taskName !== undefined && taskName === unreadableTask);
    let stdout = script.includes('GetProcessById(') ? '2026-07-22T23:34:56.1234560Z' : '';
    if (!isDenied && isFolderListing) stdout = '[]';
    if (!isDenied && taskName) stdout = JSON.stringify(snapshot(taskName));
    if (!taskName && taskList !== undefined) {
      stdout = JSON.stringify(requestedNames.map((name) => name === unreadableTask
        ? { taskName: name, error: 'Access is denied.' }
        : { taskName: name, status: snapshot(name) }));
    }
    const status = command === 'schtasks' || isDenied ? 1 : 0;
    const stderr = isDenied ? 'Access is denied.' : '';
    return { pid: 1, signal: null, status, stdout, stderr, output: [null, stdout, stderr] };
  });
}

async function withDoctorHome<T>(run: (homeDir: string) => Promise<T>): Promise<T> {
  return await withTempDir('happier-doctor-windows-', async (homeDir) => {
    vi.stubEnv('HAPPIER_HOME_DIR', homeDir);
    vi.stubEnv('HOME', homeDir);
    vi.stubEnv('USERPROFILE', homeDir);
    vi.stubEnv('ProgramData', join(homeDir, 'ProgramData'));
    vi.stubEnv('LOCALAPPDATA', join(homeDir, 'LocalAppData'));
    vi.stubEnv('HAPPIER_DAEMON_SERVICE_PLATFORM', 'win32');
    vi.stubEnv('HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR', homeDir);
    vi.stubEnv('HAPPIER_DAEMON_SERVICE_USER_HOME_DIR', homeDir);
    vi.stubEnv('HAPPIER_DAEMON_SERVICE_TARGET_MODE', 'pinned');
    vi.stubEnv('HAPPIER_DAEMON_SERVICE_INSTANCE_ID', 'current');
    vi.stubEnv('HAPPIER_API_TOKEN', '');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    vi.resetModules();
    return await run(homeDir);
  });
}

async function runDoctor() {
  const { handleDoctorCliCommand } = await import('./doctor');
  const platform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try {
    await handleDoctorCliCommand({
      args: ['doctor', '--json'],
      rawArgv: ['node', 'happier', 'doctor', '--json'],
      terminalRuntime: null,
    });
  } finally {
    Object.defineProperty(process, 'platform', { value: platform });
  }
}

describe('doctor JSON Windows scheduler reads', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    spawnSync.mockReset();
  });

  async function measureInventory(names: readonly string[], unreadableTask?: string) {
    return await withDoctorHome(async (homeDir) => {
      installSchedulerFixture('available', unreadableTask);
      mkdirSync(join(homeDir, 'services'));
      for (const taskName of names) {
        writeFileSync(join(homeDir, 'services', `${taskName}.ps1`), [
          `$env:HAPPIER_HOME_DIR = '${homeDir}'`,
          "$env:HAPPIER_DAEMON_STARTUP_SOURCE = 'background-service'",
          `& "${join(homeDir, 'happier.exe')}" daemon start-sync`,
        ].join('\n'));
      }

      const firstCall = spawnSync.mock.calls.length;
      const output = captureStdoutJsonOutput<DoctorSnapshot>();
      try {
        await runDoctor();
        const snapshot = output.json();
        const expected = names.map((name) => ({
          definitionPath: join(homeDir, 'services', `${name}.ps1`),
          running: isFixtureTaskActive(name) && name !== unreadableTask,
        }));
        for (const entries of [snapshot.services?.happier?.services, snapshot.automaticStartup?.entries]) {
          expect(entries).toHaveLength(expected.length);
          expect(entries).toEqual(expect.arrayContaining(expected.map((entry) => expect.objectContaining(entry))));
        }

        const powerShellCalls = spawnSync.mock.calls.slice(firstCall).filter(([command, args]) =>
          command === 'powershell.exe' && /GetFolder|Get-ScheduledTaskInfo/u.test(args?.at(-1) ?? ''));
        const homeCalls = powerShellCalls.filter(([, args]) => /"happier-server[^"]*"/u.test(args?.at(-1) ?? ''));
        return {
          total: powerShellCalls.length,
          homes: homeCalls.length,
          homeTaskNames: homeCalls.flatMap(([, args]) =>
            args?.at(-1)?.match(/"happier-server[^"]*"/gu)?.map((name) => name.slice(1, -1)) ?? []).sort(),
        };
      } finally {
        output.restore();
      }
    });
  }

  it('starts the same small number of PowerShell processes for one and three tasks', async () => {
    const one = await measureInventory(taskNames.slice(0, 1));
    const three = await measureInventory(taskNames);
    expect(three).toEqual(one);
    expect(three).toEqual({
      homes: 1,
      total: 5,
      homeTaskNames: ['happier-server', 'happier-server-alpha', 'happier-server-dev', 'happier-server-preview'],
    });
  });

  it('keeps readable Homes beside a denied Home task', async () => {
    await withDoctorHome(async () => {
      installSchedulerFixture('available', 'happier-server-preview');
      const { readDoctorRelays } = await import('@/doctor/inv/relays');
      const platform = process.platform;
      Object.defineProperty(process, 'platform', { value: 'win32' });
      try {
        const { relays } = await readDoctorRelays();
        expect(relays.map((entry) => entry.id).sort()).toEqual([
          'alpha:system', 'alpha:user', 'dev:system', 'dev:user', 'stable:system', 'stable:user',
        ]);
        expect(relays.every((entry) => entry.serviceEnabled === true && entry.running === false)).toBe(true);
        expect(spawnSync.mock.calls.some(([command, args]) =>
          command === 'schtasks' && args?.includes('Happier\\happier-server-preview'))).toBe(true);
      } finally {
        Object.defineProperty(process, 'platform', { value: platform });
      }
    });
  });

  it('keeps readable tasks when a neighbouring task status is denied', async () => {
    await measureInventory(taskNames, 'happier-daemon.office');
  });

  it.each(['available', 'denied'] as const)('distinguishes an empty scheduler folder from access denied (%s)', async (folder) => {
    await withDoctorHome(async () => {
      installSchedulerFixture(folder);
      const output = captureStdoutJsonOutput<DoctorSnapshot>();
      try {
        if (folder === 'denied') {
          await expect(runDoctor()).rejects.toMatchObject({ code: 'service_inventory_unavailable' });
          expect(output.chunks).toHaveLength(0);
        } else {
          await runDoctor();
          const snapshot = output.json();
          expect(snapshot.services?.happier?.services).toEqual([]);
          expect(snapshot.automaticStartup?.entries).toEqual([]);
        }
      } finally {
        output.restore();
      }
    });
  });
});
