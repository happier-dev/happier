import { once } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { installVersionedPayload, resolveInstalledFirstPartyComponentPaths } from '@happier-dev/cli-common/firstPartyRuntime';
import type { RelayHostEngine } from '@happier-dev/cli-common/relayHost';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import { configuration } from '@/configuration';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { resolveDoctorRepairReport } from '@/diagnostics/doctorRepair/resolveDoctorRepairReport';
import { handleServiceRepairCliCommand } from './service/repair/handleServiceRepairCliCommand';
import { handleSelfCliCommand } from './self';
import { handleDoctorCliCommand } from './doctor';
import { buildDoctorSnapshot } from '@/ui/doctorSnapshot';

const { preparePayload, readStatus, spawnBoundary, confirm } = vi.hoisted(() => ({
  preparePayload: vi.fn(),
  readStatus: vi.fn<RelayHostEngine['readStatus']>(),
  spawnBoundary: vi.fn<(file: string, args: readonly string[], options?: { env?: NodeJS.ProcessEnv }) =>
    { status: number; stdout: string; stderr: string } | undefined>(),
  confirm: vi.fn(async () => true),
}));

// Keep the updater, inventory, repair report and guided dispatch real. Replace
// release download, the host service manager, interactive input and CLI children.
vi.mock('@happier-dev/cli-common/firstPartyRuntime', async (importOriginal) => ({
  ...await importOriginal<typeof import('@happier-dev/cli-common/firstPartyRuntime')>(),
  prepareFirstPartyComponentPayloadFromGitHubRelease: preparePayload,
}));
vi.mock('@happier-dev/cli-common/relayHost', async (importOriginal) => ({
  ...await importOriginal<typeof import('@happier-dev/cli-common/relayHost')>(),
  createRelayHostEngine: () => ({
    readStatus,
    readLocalStatuses: (requests: Parameters<RelayHostEngine['readLocalStatuses']>[0]) => Promise.all(requests.map((request) => readStatus(request))),
  }),
}));
vi.mock('@/terminal/prompts/promptConfirmYesNo', () => ({ promptConfirmYesNo: confirm }));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawnSync: (file: string, args?: readonly string[] | { env?: NodeJS.ProcessEnv }, options?: { env?: NodeJS.ProcessEnv }) =>
      spawnBoundary(file, Array.isArray(args) ? args : [], options) ?? Reflect.apply(actual.spawnSync, undefined, [file, args, options]),
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const oldCliVersion = '0.3.2-alpha.8';
const newCliVersion = '0.3.2-alpha.9';
const oldHomeVersion = '0.3.1-alpha.1';
const newHomeVersion = '0.3.2-alpha.8';

function createCliPayload(homeDir: string, version: string): string {
  const path = mkdtempSync(join(homeDir, 'release-'));
  mkdirSync(join(path, 'package-dist'));
  writeFileSync(join(path, 'package-dist', 'index.mjs'), 'export {};\n');
  writeFileSync(join(path, 'happier'), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
  return path;
}

it.skipIf(process.platform === 'win32').each([false, true])(
  'guides alpha self update through the older system Home in its own scope (stable Home present: %s)',
  async (stableInstalled) => {
    await withConfiguredDaemonTestHome({
      prefix: 'self-update-alpha-home-',
      env: {
        HAPPIER_DAEMON_SERVICE_PLATFORM: 'linux',
        HAPPIER_DAEMON_SERVICE_CHANNEL: 'alpha',
        HAPPIER_PUBLIC_RELEASE_CHANNEL: 'alpha',
        HAPPIER_CLI_UPDATE_CHECK: '0',
      },
    }, async ({ homeDir }) => {
      vi.stubEnv('HOME', homeDir);
      vi.stubEnv('USERPROFILE', homeDir);
      vi.stubEnv('HAPPIER_FIRST_PARTY_INSTALL_HOME', undefined);
      const oldPayload = createCliPayload(homeDir, oldCliVersion);
      await installVersionedPayload({
        componentId: 'happier-cli', channel: 'alpha', versionId: oldCliVersion,
        payloadRoot: oldPayload, processEnv: process.env,
      });
      const installedCli = resolveInstalledFirstPartyComponentPaths({
        componentId: 'happier-cli', channel: 'alpha', processEnv: process.env,
      }).binaryPath;
      vi.stubEnv('HAPPIER_DAEMON_SERVICE_NODE_PATH', installedCli);
      vi.stubEnv('HAPPIER_DAEMON_SERVICE_ENTRY_PATH', '');
      vi.stubEnv('HAPPIER_CLI_SUBPROCESS_RUNTIME', process.execPath);
      vi.stubEnv('HAPPIER_CLI_SUBPROCESS_ENTRYPOINT', join(oldPayload, 'package-dist', 'index.mjs'));
      preparePayload.mockResolvedValue({
        componentId: 'happier-cli', channel: 'alpha', versionId: newCliVersion,
        payloadRoot: createCliPayload(homeDir, newCliVersion), source: null, cleanup: async () => {},
      });

      let homeVersion = oldHomeVersion;
      // Like the published rolling releases: the version is in the asset names, never in the tag.
      // The repair is replayed in this process, so the newest CLI is the version under test.
      const releases = createServer((request, response) => {
        const tag = (request.url ?? '').split('/').at(-1);
        const product = tag === 'server-alpha' ? 'happier-server' : 'happier';
        const version = tag === 'server-alpha' ? newHomeVersion : configuration.currentCliVersion;
        const os = process.platform === 'darwin' ? 'darwin' : 'linux';
        const names = [`checksums-${product}-v${version}.txt`, `checksums-${product}-v${version}.txt.minisig2`,
          `${product}-v${version}-${os}-${process.arch}.tar.gz`];
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ tag_name: tag, body: `Rolling release.\n\nCurrent version: v${version}`,
          assets: names.map((name) => ({ name, browser_download_url: `https://releases.invalid/${name}` })) }));
      });
      releases.listen(0, '127.0.0.1');
      await once(releases, 'listening');
      onTestFinished(() => { releases.close(); });
      const address = releases.address();
      if (!address || typeof address === 'string') throw new Error('Expected a TCP release server');
      vi.stubEnv('NODE_ENV', 'development');
      vi.stubEnv('HAPPIER_FIRST_PARTY_RELEASE_API_BASE_URL', `http://127.0.0.1:${address.port}`);
      readStatus.mockImplementation(async ({ channel, mode }) => {
        const alpha = channel === 'alpha' && mode === 'system';
        const stable = stableInstalled && channel === 'stable' && mode === 'user';
        return {
          installed: alpha || stable,
          version: alpha ? homeVersion : stable ? '0.3.1' : null,
          baseUrl: alpha ? 'http://127.0.0.1:43129' : 'http://127.0.0.1:43128',
          service: { active: alpha || stable ? true : null, enabled: alpha || stable ? true : null },
          healthy: alpha || stable ? true : null,
        };
      });

      const followUps: { file: string; args: readonly string[]; env?: NodeJS.ProcessEnv }[] = [];
      const homeCommands: string[][] = [];
      const updateArgs = ['relay', 'host', 'install', '--channel', 'alpha', '--mode', 'system', '--preserve-active-server', '--yes'];
      spawnBoundary.mockImplementation((file, args, options) => {
        if (file === 'systemctl') return { status: 0, stdout: 'LoadState=not-found\n', stderr: '' };
        if (args[0] === 'service' && args[1] === 'repair') {
          followUps.push({ file, args, env: options?.env });
          return { status: 0, stdout: '', stderr: '' };
        }
        const relayIndex = args.indexOf('relay');
        if (relayIndex < 0) return undefined;
        const command = args.slice(relayIndex);
        homeCommands.push(command);
        if (command.join(' ') !== updateArgs.join(' ')) return { status: 1, stdout: '', stderr: '' };
        homeVersion = newHomeVersion;
        return { status: 0, stdout: '', stderr: '' };
      });

      const resolveReport = async () => (await resolveDoctorRepairReport({ preferredMode: 'user', systemUser: '' })).report;
      const before = await resolveReport();
      expect(before.localRelays.map(({ releaseChannel, mode }) => [releaseChannel, mode])).toEqual(
        stableInstalled ? [['stable', 'user'], ['alpha', 'system']] : [['alpha', 'system']],
      );
      expect(before.findings).toContainEqual(expect.objectContaining({
        kind: 'local_relay_version_stale', entry: expect.objectContaining({ releaseChannel: 'alpha', mode: 'system', version: oldHomeVersion }),
      }));
      expect(before.findings).not.toContainEqual(expect.objectContaining({ kind: 'local_relay_lane_missing' }));

      const currentArgv = process.argv[1];
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      if (!stableInstalled) {
        await handleDoctorCliCommand({ args: ['doctor'], rawArgv: ['halpha', 'doctor'], terminalRuntime: null });
        const terminal = log.mock.calls.flat().join('\n');
        expect(terminal).toContain(`alpha:system • alpha • ${oldHomeVersion}`);
        expect(terminal).toMatch(/Invoked CLI[^\n]* • alpha • /);
        const wire = await buildDoctorSnapshot();
        expect(wire.installations?.happier?.activeInvocation?.ring).toBeNull();
        expect(wire.localRelays?.relays).toEqual([]);
      }
      try {
        process.argv[1] = installedCli;
        const args = ['self', 'update', '--to', newCliVersion];
        await handleSelfCliCommand({ args, rawArgv: ['halpha', ...args], terminalRuntime: null });
      } finally {
        process.argv[1] = currentArgv;
      }
      expect(followUps).toEqual([{
        file: installedCli, args: ['service', 'repair'],
        env: expect.objectContaining({ HAPPIER_PUBLIC_RELEASE_CHANNEL: 'alpha', HAPPIER_HOME_DIR: homeDir }),
      }]);

      // Replay the actual child launch into its handler with terminal consent.
      const terminals = [process.stdin, process.stdout].map((stream) => ({
        stream, original: Object.getOwnPropertyDescriptor(stream, 'isTTY'),
      }));
      for (const { stream } of terminals) Object.defineProperty(stream, 'isTTY', { value: true, configurable: true });
      try {
        await handleServiceRepairCliCommand({ argv: followUps[0].args.slice(2), commandPath: 'halpha service' });
        expect(homeCommands).toEqual([updateArgs]);

        await handleServiceRepairCliCommand({ argv: followUps[0].args.slice(2), commandPath: 'halpha service' });
        expect(homeCommands).toEqual([updateArgs]);
      } finally {
        for (const { stream, original } of terminals) {
          if (original) Object.defineProperty(stream, 'isTTY', original);
          else Reflect.deleteProperty(stream, 'isTTY');
        }
        log.mockRestore();
      }
      const after = await resolveReport();
      expect(after.localRelays).toContainEqual(expect.objectContaining({ releaseChannel: 'alpha', mode: 'system', version: newHomeVersion }));
      expect(after.findings.map(({ kind }) => kind)).not.toContain('local_relay_version_stale');
      expect(after.findings.map(({ kind }) => kind)).not.toContain('local_relay_lane_missing');
    });
  },
);
