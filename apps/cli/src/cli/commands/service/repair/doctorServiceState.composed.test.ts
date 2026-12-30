import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { buildLaunchdPlistXml, renderSystemdServiceUnit } from '@happier-dev/cli-common/service';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { configuration } from '@/configuration';
import { resolveDaemonServiceLaunchdLabel, resolveDaemonServiceSystemdUnitLabel } from '@/daemon/service/plan';
import { withConfiguredDaemonTestHome, writeDaemonSettingsFixture } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { writeDaemonState } from '@/persistence';
import { captureConsoleText } from '@/testkit/logger/captureOutput';
import { buildDoctorSnapshot } from '@/ui/doctorSnapshot';
import { spawnDaemonLifecycleOwner } from '@/testkit/process/daemonLifecycleOwner';

import { handleDoctorCliCommand } from '../../doctor';

const { launchctl, systemctl, powershell } = vi.hoisted(() => ({
  launchctl: vi.fn<(args: readonly string[]) => string>(),
  systemctl: vi.fn<(args: readonly string[]) => string>(),
  powershell: vi.fn<(args: readonly string[]) => string>(),
}));

// The service managers and release lookup are the external boundaries.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawnSync: (file: string, args?: readonly string[], options?: unknown) => {
      const managers: Partial<Record<string, (args: readonly string[]) => string>> = {
        launchctl, systemctl, 'powershell.exe': powershell,
      };
      const manager = managers[file];
      if (manager) return { status: 0, stdout: manager(args ?? []), stderr: '' };
      return Reflect.apply(actual.spawnSync, undefined, [file, args, options]);
    },
  };
});

beforeEach(() => {
  launchctl.mockReset().mockReturnValue('');
  systemctl.mockReset().mockReturnValue('');
  powershell.mockReset().mockReturnValue('');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function context(args: string[]) {
  return { args, rawArgv: ['happier', ...args], terminalRuntime: null };
}

function withServiceHome(platform: 'darwin' | 'linux' | 'win32', body: (homeDir: string) => Promise<void>) {
  return withConfiguredDaemonTestHome({
    prefix: 'happier-doctor-service-state-',
    env: {
      HAPPIER_ACTIVE_SERVER_ID: 'cloud',
      HAPPIER_DAEMON_SERVICE_PLATFORM: platform,
      HAPPIER_DAEMON_SERVICE_UID: '1000',
      HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
      HAPPIER_DAEMON_SERVICE_CHANNEL: 'stable',
      HAPPIER_CLI_UPDATE_CHECK: '0',
    },
  }, async ({ homeDir }) => {
    await writeDaemonSettingsFixture(homeDir);
    await body(homeDir);
  });
}

it.skipIf(process.platform === 'win32').each(['darwin', 'linux', 'win32'] as const)(
  'shows the running service and a stopped legacy service separately in doctor on %s',
  async (platform) => {
    await withServiceHome(platform, async (homeDir) => {
      const currentLabel = resolveDaemonServiceLaunchdLabel('default', 'stable', 'default-following');
      const dir = platform === 'darwin'
        ? join(homeDir, 'Library', 'LaunchAgents')
        : platform === 'win32' ? join(homeDir, 'services') : join(homeDir, '.config', 'systemd', 'user');
      mkdirSync(dir, { recursive: true });

      const currentNativeLabel = platform === 'darwin'
        ? currentLabel
        : resolveDaemonServiceSystemdUnitLabel('default', 'stable', 'default-following');
      const oldNativeLabel = platform === 'darwin'
        ? 'com.happier.cli.daemon.preview.default'
        : 'happier-daemon.preview.default';
      for (const [label, channel] of [[currentNativeLabel, 'stable'], [oldNativeLabel, 'preview']]) {
        const env = {
          HAPPIER_HOME_DIR: homeDir,
          HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
          HAPPIER_DAEMON_SERVICE_LABEL: channel === 'stable' ? currentLabel : 'com.happier.cli.daemon.preview.default',
          HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following',
          HAPPIER_PUBLIC_RELEASE_CHANNEL: channel,
        };
        const programArgs = [join(homeDir, 'happier'), 'daemon', 'start-sync'];
        if (platform === 'darwin') {
          writeFileSync(join(dir, `${label}.plist`), buildLaunchdPlistXml({
            label,
            programArgs,
            env,
            stdoutPath: join(homeDir, 'stdout'),
            stderrPath: join(homeDir, 'stderr'),
          }));
        } else if (platform === 'win32') {
          writeFileSync(join(dir, `${label}.ps1`), [
            ...Object.entries(env).map(([key, value]) => `$env:${key} = '${value}'`),
            `& "${programArgs[0]}" daemon start-sync`,
          ].join('\n'));
        } else {
          writeFileSync(join(dir, `${label}.service`), renderSystemdServiceUnit({
            description: 'Happier daemon',
            execStart: programArgs,
            env,
            wantedBy: 'default.target',
          }));
        }
      }
      launchctl.mockImplementation(([action, target]) => {
        if (action === 'print-disabled') return 'disabled services = {\n}\n';
        if (action !== 'print') return '';
        return target?.endsWith(`/${currentNativeLabel}`) ? 'state = running\n' : 'state = not running\n';
      });
      systemctl.mockImplementation((args) => {
        const active = args.includes(`${currentNativeLabel}.service`) ? 'active' : 'inactive';
        if (args.includes('show')) return `UnitFileState=enabled\nActiveState=${active}\n`;
        if (args.includes('is-enabled')) return 'enabled\n';
        return args.includes('is-active') ? `${active}\n` : '';
      });

      powershell.mockImplementation((args) => {
        const script = args.at(-1) ?? '';
        if (script.includes('.GetFolder("\\Happier")')) return '[]';
        const status = (name: string) => ({
          exists: name === currentNativeLabel || name === oldNativeLabel,
          active: name === currentNativeLabel,
          enabled: true,
          autostart: true,
        });
        const taskName = /\$taskName = "([^"]+)"/u.exec(script)?.[1];
        if (taskName) return JSON.stringify(status(taskName));
        const taskList = /\$taskNames = @\(([^)]*)\)/u.exec(script)?.[1];
        if (taskList !== undefined) {
          const names = taskList.match(/"[^"]+"/gu) ?? [];
          return JSON.stringify(names.map((quotedName) => {
            const name = quotedName.slice(1, -1);
            return { taskName: name, status: status(name) };
          }));
        }
        return '';
      });

      const owner = spawnDaemonLifecycleOwner();
      const output = captureConsoleText();
      try {
        mkdirSync(dirname(configuration.daemonStateFile), { recursive: true });
        writeDaemonState({
          pid: owner.pid,
          httpPort: 43124,
          startedAt: Date.now(),
          startedWithCliVersion: configuration.currentCliVersion,
          startedWithPublicReleaseChannel: 'stable',
          startupSource: 'background-service',
          serviceLabel: currentLabel,
        });

        const snapshot = await buildDoctorSnapshot('terminal');
        expect(snapshot.automaticStartup?.entries).toEqual(expect.arrayContaining([
          expect.objectContaining({ releaseChannel: 'stable', running: true }),
          expect.objectContaining({ releaseChannel: 'preview', running: false }),
        ]));
        await handleDoctorCliCommand(context(['doctor']));
        const startupRows = output.text().split('\n').filter(line => line.includes('Default automatic startup'));
        expect(startupRows, output.text()).toEqual(expect.arrayContaining([
          expect.stringMatching(/stable.*running/),
          expect.stringMatching(/preview.*stopped/),
        ]));
      } finally {
        output.restore();
        await owner.kill();
      }
    });
  },
);
