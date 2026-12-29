import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { renderSystemdServiceUnit } from '@happier-dev/cli-common/service';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { withConfiguredDaemonTestHome, writeDaemonSettingsFixture } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { captureConsoleJsonOutput, captureConsoleText } from '@/testkit/logger/captureOutput';

import { handleDoctorCliCommand } from '../../doctor';

const { systemctl, interactive, input } = vi.hoisted(() => ({
  systemctl: vi.fn((_args: readonly string[]) => 'UnitFileState=enabled\nActiveState=inactive\n'),
  interactive: vi.fn(() => false),
  input: vi.fn(async (_prompt: string) => 'n'),
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawnSync: (file: string, args?: readonly string[], options?: unknown) => file === 'systemctl'
      ? { status: 0, stdout: systemctl(args ?? []), stderr: '' }
      : Reflect.apply(actual.spawnSync, undefined, [file, args, options]),
  };
});
vi.mock('@/terminal/prompts/promptInput', () => ({
  isInteractiveTerminal: interactive,
  promptInput: input,
}));

beforeEach(() => {
  systemctl.mockClear();
  interactive.mockReturnValue(false);
  input.mockClear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function withBlockedService(
  ownership: 'foreign' | 'unknown',
  run: (fixture: { homeDir: string; path: string; foreignHome: string }) => Promise<void>,
) {
  return withConfiguredDaemonTestHome({
    prefix: 'happier-doctor-service-repair-',
    env: {
      HAPPIER_ACTIVE_SERVER_ID: 'cloud',
      HAPPIER_DAEMON_SERVICE_PLATFORM: 'linux',
      HAPPIER_DAEMON_SERVICE_UID: '1000',
      HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
      HAPPIER_DAEMON_SERVICE_CHANNEL: 'stable',
      HAPPIER_CLI_UPDATE_CHECK: '0',
    },
  }, async ({ homeDir }) => {
    await writeDaemonSettingsFixture(homeDir);
    const foreignHome = join(homeDir, 'another-home');
    const path = join(homeDir, '.config', 'systemd', 'user', 'happier-daemon.cloud.service');
    const definition = renderSystemdServiceUnit({
      description: 'Legacy Happier service',
      execStart: [join(homeDir, 'happier'), 'daemon', 'start-sync'],
      env: {
        ...(ownership === 'foreign' ? { HAPPIER_HOME_DIR: foreignHome } : {}),
        HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
        HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'pinned',
        HAPPIER_ACTIVE_SERVER_ID: 'cloud',
      },
      wantedBy: 'default.target',
    });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, definition);
    await run({ homeDir, path, foreignHome });
    expect(readFileSync(path, 'utf8')).toBe(definition);
    expect(systemctl.mock.calls.some(([args]) =>
      args.some(arg => ['start', 'stop', 'disable', 'restart'].includes(arg)))).toBe(false);
  });
}

function repair(flags: string[] = []) {
  const args = ['doctor', 'repair', ...flags];
  return handleDoctorCliCommand({ args, rawArgv: ['happier', ...args], terminalRuntime: null });
}

it('reports unknown service ownership during guided repair without claiming another Home', async () => {
  await withBlockedService('unknown', async ({ path }) => {
    interactive.mockReturnValue(true);
    const output = captureConsoleText();
    try {
      await repair();
      expect(output.text()).toContain(path);
      expect(output.text()).toMatch(/missing Happier home metadata/i);
      expect(output.text()).not.toMatch(/from another Happier (installation|home)|belongs to a different Happier home/i);
    } finally {
      output.restore();
    }
  });
});

it('prints manual guidance for the foreign service and still reports other headless findings', async () => {
  await withBlockedService('foreign', async ({ foreignHome }) => {
    const output = captureConsoleText();
    try {
      await repair(['--yes']);
      expect.soft(output.text()).toContain(foreignHome);
      expect.soft(output.text()).toMatch(/will not replace or remove/i);
      expect(output.text()).not.toMatch(/from another Happier installation was detected/i);
      expect(output.text()).toMatch(/not signed in/i);
    } finally {
      output.restore();
    }
  });
});

it('still offers an independent CLI update in guided repair with a foreign service', async () => {
  await withBlockedService('foreign', async ({ homeDir, foreignHome }) => {
    interactive.mockReturnValue(true);
    const cachePath = join(homeDir, 'cache', 'update.json');
    mkdirSync(dirname(cachePath), { recursive: true });
    writeFileSync(cachePath, JSON.stringify({ checkedAt: Date.now(), latest: '99.0.0' }));
    const output = captureConsoleText();
    try {
      await repair();
      expect(output.text()).toContain(foreignHome);
      expect(input).toHaveBeenCalledWith(expect.stringMatching(/update.*99\.0\.0/i));
    } finally {
      output.restore();
    }
  });
});

it('keeps migration successful with a foreign service', async () => {
  await withBlockedService('foreign', async ({ foreignHome }) => {
    const previousExitCode = process.exitCode;
    process.exitCode = 0;
    const output = captureConsoleJsonOutput<{
      ok: boolean;
      executed: boolean;
      executedActions: readonly unknown[];
      manualWarnings: readonly string[];
    }>();
    try {
      await repair(['--migrate', '--yes', '--json']);
      expect(process.exitCode).toBe(0);
      expect(output.json()).toMatchObject({
        ok: true,
        executed: true,
        executedActions: [],
        manualWarnings: [expect.stringContaining(foreignHome)],
      });
    } finally {
      output.restore();
      process.exitCode = previousExitCode;
    }
  });
});
