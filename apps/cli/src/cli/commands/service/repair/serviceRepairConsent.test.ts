import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { renderSystemdServiceUnit } from '@happier-dev/cli-common/service';
import { afterEach, expect, it, vi } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleJsonOutput, captureConsoleText } from '@/testkit/logger/captureOutput';

const { command, input, interactive } = vi.hoisted(() => ({
  command: vi.fn((file: string, args: readonly string[]) => ({
    status: 0,
    signal: null,
    stdout: file === 'systemctl' && args.includes('show')
      ? 'UnitFileState=enabled\nActiveState=active\nSubState=running\n'
      : '',
    stderr: '',
  })),
  input: vi.fn(async (_prompt: string) => 'n'),
  interactive: vi.fn(() => false),
}));
vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawnSync: command,
}));
vi.mock('@/terminal/prompts/promptInput', () => ({
  isInteractiveTerminal: interactive,
  promptInput: input,
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  command.mockClear();
  input.mockReset();
  interactive.mockReset();
});

async function withServices(run: (fixture: {
  repair: (argv: string[]) => Promise<void>;
  unit: (id: string, target: 'pinned' | 'default-following', ring?: 'stable' | 'preview') => string;
}) => Promise<void>, channel: 'stable' | 'preview' = 'stable') {
  await withTempDir('happier-repair-consent-', async (home) => {
    const cliHome = join(home, '.happier');
    const bin = join(home, 'happier');
    const systemctl = join(home, 'systemctl');
    writeFileSync(bin, '', { mode: 0o755 });
    writeFileSync(systemctl, '', { mode: 0o755 });
    for (const [key, value] of Object.entries({
      HAPPIER_HOME_DIR: cliHome,
      HAPPIER_ACTIVE_SERVER_ID: 'cloud',
      HAPPIER_PUBLIC_RELEASE_CHANNEL: channel,
      HAPPIER_DAEMON_SERVICE_PLATFORM: 'linux',
      HAPPIER_DAEMON_SERVICE_UID: '1000',
      HAPPIER_DAEMON_SERVICE_USER_HOME_DIR: home,
      HAPPIER_DAEMON_SERVICE_NODE_PATH: bin,
      HAPPIER_DAEMON_SERVICE_INSTANCE_ID: 'cloud',
      HAPPIER_DAEMON_SERVICE_CHANNEL: channel,
      HAPPIER_INSTALLER_MIGRATION: '',
      HAPPIER_INSTALLER_DAEMON_SERVICE_STRATEGY: '',
      PATH: home,
    })) vi.stubEnv(key, value);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    vi.resetModules();

    const dir = join(home, '.config', 'systemd', 'user');
    mkdirSync(dir, { recursive: true });
    const unit = (id: string, target: 'pinned' | 'default-following', ring: 'stable' | 'preview' = 'stable') => {
      const path = join(dir, `happier-daemon.${id}.service`);
      writeFileSync(path, renderSystemdServiceUnit({
        description: 'Recorded Happier Daemon',
        execStart: [bin, 'daemon', 'start-sync'],
        env: {
          HAPPIER_HOME_DIR: cliHome,
          HAPPIER_ACTIVE_SERVER_ID: 'cloud',
          HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
          HAPPIER_DAEMON_SERVICE_TARGET_MODE: target,
          HAPPIER_PUBLIC_RELEASE_CHANNEL: ring,
        },
        wantedBy: 'default.target',
      }));
      return path;
    };
    const { addServerProfile } = await import('@/server/serverProfiles');
    await addServerProfile({ name: 'Staging', serverUrl: 'https://staging.example.test', webappUrl: 'https://staging.example.test', use: false });
    const { handleServiceRepairCliCommand } = await import('./handleServiceRepairCliCommand');
    await run({ unit, repair: (argv) => handleServiceRepairCliCommand({ argv, commandPath: 'happier doctor' }) });
  });
}

it('keeps Cloud service changes out of a Staging diagnosis', async () => {
  await withServices(async ({ repair, unit }) => {
    const cloud = unit('cloud', 'pinned');
    const defaultUnit = unit('default', 'default-following');
    const before = readFileSync(defaultUnit, 'utf8');
    type Preflight = { actions: unknown[]; report: { authProfiles: { serverName: string }[] } };
    const json = captureConsoleJsonOutput<Preflight>();
    let preflight: Preflight;
    try {
      await repair(['--server', 'Staging', '--json']);
      preflight = json.json();
    } finally {
      json.restore();
    }

    interactive.mockReturnValue(true);
    input.mockImplementation(async (prompt) => prompt.includes('Choice?') ? 'n' : 'y');
    const output = captureConsoleText();
    try {
      await repair(['--server', 'Staging']);
    } finally {
      output.restore();
    }
    expect(preflight.report.authProfiles).toEqual([expect.objectContaining({ serverName: 'Staging' })]);
    expect(preflight.actions).toEqual([]);
    expect(output.text()).not.toContain('This repair removes these background services:');
    expect(input.mock.calls.flat().join('\n')).not.toMatch(/automatic startup repair|Reinstall/i);
    await expect(repair(['--server', 'Staging', '--yes', '--json'])).rejects.toThrow('active server profile');
    expect(command.mock.calls.some(([, args]) => args.includes('stop') || args.includes('disable'))).toBe(false);
    expect(existsSync(cloud)).toBe(true);
    expect(readFileSync(defaultUnit, 'utf8')).toBe(before);
  }, 'preview');
});

it.each([false, true])('shows both automatic startup changes before one answer (%s)', async (accept) => {
  await withServices(async ({ repair, unit }) => {
    const defaultUnit = unit('default', 'default-following');
    const before = readFileSync(defaultUnit, 'utf8');
    interactive.mockReturnValue(true);
    const output = captureConsoleText();
    const shownAtConfirmation: string[] = [];
    input.mockImplementation(async (prompt) => {
      if (!/Apply.*automatic startup repair/i.test(prompt)) return 'n';
      shownAtConfirmation.push(output.text());
      return accept ? 'y' : 'n';
    });
    try {
      await repair(['--server', 'cloud']);
    } finally {
      output.restore();
    }
    expect(shownAtConfirmation, output.text()).toHaveLength(1);
    expect(shownAtConfirmation[0]).toContain(`happier-daemon.default (default-following, ${defaultUnit})`);
    expect(shownAtConfirmation[0]).toMatch(/install.*preview.*user/i);
    if (accept) {
      expect(readFileSync(defaultUnit, 'utf8')).toContain('HAPPIER_PUBLIC_RELEASE_CHANNEL=preview');
      expect(output.text()).toContain('Applied 2 automatic startup repair action(s).');
    } else {
      expect(readFileSync(defaultUnit, 'utf8')).toBe(before);
      expect(command.mock.calls.some(([, args]) => args.includes('stop') || args.includes('disable') || args.includes('restart'))).toBe(false);
    }
  }, 'preview');
});

it('offers to remove one leftover beside the canonical service', async () => {
  await withServices(async ({ repair, unit }) => {
    unit('default', 'default-following');
    const setup = captureConsoleJsonOutput<{ executedActions: string[] }>();
    try {
      await repair(['--migrate', '--yes', '--json']);
      expect(setup.json().executedActions).toContain('install-default:stable');
    } finally {
      setup.restore();
    }
    const leftover = unit('obsolete', 'default-following');
    command.mockClear();
    interactive.mockReturnValue(true);
    input.mockImplementation(async (prompt) => /Apply.*automatic startup repair/i.test(prompt) ? 'y' : 'n');
    const output = captureConsoleText();
    try {
      await repair([]);
    } finally {
      output.restore();
    }
    expect(output.text()).toContain(`happier-daemon.obsolete (default-following, ${leftover})`);
    expect(input.mock.calls.filter(([prompt]) => /Apply.*automatic startup repair/i.test(prompt))).toHaveLength(1);
    expect(existsSync(leftover)).toBe(false);
  });
});

it('names findings left by --yes and explains why it left the startup plan', async () => {
  await withServices(async ({ repair, unit }) => {
    unit('default', 'default-following');
    const output = captureConsoleText();
    try {
      await repair(['--yes']);
    } finally {
      output.restore();
    }
    expect(output.text()).toContain('happier doctor repair');
    expect(output.text()).toContain('No background service is configured to auto-start on boot');
    expect(output.text()).toContain('You’re not signed in on the “Staging” server profile');
    expect(output.text()).toMatch(/automatic startup.*confirmation.*left|automatic startup.*left.*confirmation/i);
  }, 'preview');
});

it.each([false, true])('requires explicit approval to replace a different release channel (%s)', async (approved) => {
  await withServices(async ({ repair, unit }) => {
    const stable = unit('default', 'default-following');
    const before = readFileSync(stable, 'utf8');
    if (approved) vi.stubEnv('HAPPIER_INSTALLER_DAEMON_SERVICE_STRATEGY', 'replace-all');
    const json = captureConsoleJsonOutput<{
      schemaVersion: number;
      executed: boolean;
      actions: unknown[];
      executedActions: string[];
      heldActions?: unknown[];
      report: { findings: { kind: string; autoApplyWithoutPrompt: boolean }[] };
    }>();
    try {
      await repair(['--yes', '--json']);
      const result = json.json();
      expect(result.schemaVersion).toBe(2);
      expect(result.executed).toBe(true);
      if (approved) {
        expect(result.executedActions).toEqual(['remove:happier-daemon.default', 'install-default:preview']);
        expect(result.heldActions).toBeUndefined();
        expect(readFileSync(stable, 'utf8')).toContain('HAPPIER_PUBLIC_RELEASE_CHANNEL=preview');
      } else {
        expect(result.actions).toEqual([]);
        expect(result.executedActions).toEqual([]);
        expect(result.heldActions).toEqual([
          expect.objectContaining({ kind: 'remove-service', service: expect.objectContaining({ installedPath: stable }) }),
          expect.objectContaining({ kind: 'install-default-following-service', releaseChannel: 'preview' }),
        ]);
        expect(result.report.findings).toContainEqual(expect.objectContaining({
          kind: 'automatic_startup_missing', autoApplyWithoutPrompt: false,
        }));
        expect(readFileSync(stable, 'utf8')).toBe(before);
      }
    } finally {
      json.restore();
    }
  }, 'preview');
});
