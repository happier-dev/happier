import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { FIRST_PARTY_INSTALL_HOME_ENV_KEY } from '../../firstPartyRuntime/installLayoutContract.js';
import { resolveInstalledFirstPartyComponentPaths } from '../../firstPartyRuntime/resolveInstalledComponentPaths.js';
import { buildHappierRuntimeWarnings } from './buildHappierRuntimeWarnings.js';
import type { HappierInstallationInventory, HappierServiceInventory } from '../types.js';

describe('buildHappierRuntimeWarnings', () => {
  it('emits service-side warnings for pinned conflicts and orphan daemon services', async () => {
    const installations: HappierInstallationInventory = {
      get pathInstallations() { return this.installations.filter((entry) => entry.onPath); },
      activeInvocation: {
        path: '/opt/happier/bin/happier',
        realPath: '/opt/happier/bin/happier',
        invokerName: 'happier',
        ring: 'stable',
        version: '1.2.3',
        installationId: 'managed:stable:/opt/happier/cli/current',
      },
      installations: [
        {
          id: 'managed:stable:/opt/happier/cli/current',
          source: 'firstPartyManaged',
          components: ['happier-cli', 'happier-daemon'],
          ring: 'stable',
          version: '1.2.3',
          path: '/opt/happier/cli/current',
          realPath: '/opt/happier/cli/current',
          shimName: 'happier',
          onPath: true,
          managedRoot: '/opt/happier/cli',
        },
      ],
    };
    const services: HappierServiceInventory = {
      services: [
        {
          id: 'service:stable:cloud:1',
          serviceType: 'daemon',
          platform: 'linux',
          backend: 'systemd-user',
          label: 'happier-daemon.cloud',
          verification: 'verified',
          targetMode: 'pinned',
          ring: 'stable',
          instanceId: 'cloud',
          scope: 'user',
          definitionPath: '/tmp/happier-daemon.cloud.service',
          executablePath: '/opt/happier/cli/current/happier',
          installed: true,
          running: true,
          serverUrl: 'https://cloud.example.test',
          publicServerUrl: 'https://cloud.example.test',
        },
        {
          id: 'service:stable:cloud:2',
          serviceType: 'daemon',
          platform: 'linux',
          backend: 'systemd-user',
          label: 'happier-daemon',
          verification: 'verified',
          targetMode: 'pinned',
          ring: 'stable',
          instanceId: 'cloud',
          scope: 'user',
          definitionPath: '/tmp/happier-daemon.service',
          executablePath: '/opt/happier/cli/current/happier',
          installed: true,
          running: false,
          serverUrl: 'https://cloud.example.test',
          publicServerUrl: 'https://cloud.example.test',
        },
        {
          id: 'service:preview:preview',
          serviceType: 'daemon',
          platform: 'linux',
          backend: 'systemd-user',
          label: 'happier-daemon.preview.preview',
          verification: 'verified',
          targetMode: 'pinned',
          ring: 'preview',
          instanceId: 'preview',
          scope: 'user',
          definitionPath: '/tmp/happier-daemon.preview.preview.service',
          executablePath: '/tmp/orphaned/happier',
          installed: true,
          running: true,
          serverUrl: 'https://preview.example.test',
          publicServerUrl: 'https://preview.example.test',
        },
      ],
    };

    expect(buildHappierRuntimeWarnings({ installations, services, cliToolName: 'halpha' })).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'ORPHAN_DAEMON_SERVICE', repairCommands: ['halpha service repair --yes', 'halpha service list --json'] }),
    ]));
    const warnings = buildHappierRuntimeWarnings({ installations, services });
    expect(warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: 'CONFLICTING_PINNED_DAEMON_SERVICES_FOR_SERVER',
        repairCommands: ['happier service repair --dry-run', 'happier service list --json'],
      }),
      expect.objectContaining({ code: 'ORPHAN_DAEMON_SERVICE' }),
    ]));

    const installHome = await mkdtemp(join(tmpdir(), 'happier-service-warning-'));
    try {
      const managed = resolveInstalledFirstPartyComponentPaths({
        componentId: 'happier-cli', channel: 'preview', processEnv: { [FIRST_PARTY_INSTALL_HOME_ENV_KEY]: installHome },
      });
      const previewInstallation: HappierInstallationInventory['installations'][number] = {
        ...installations.installations[0]!, id: 'preview', ring: 'preview',
        path: managed.currentPath, realPath: managed.currentPath, managedRoot: managed.installRoot,
      };
      for (const [executablePath, orphan] of [
        [managed.shimPaths[0]!, false],
        [managed.binaryPath, false],
        [join(installHome, 'unrelated', 'happier'), true],
        [null, false],
      ] as const) {
        const warnings = buildHappierRuntimeWarnings({
          installations: { ...installations, installations: [previewInstallation] },
          services: { services: [{ ...services.services[2]!, executablePath }] },
        });
        expect(warnings.some(warning => warning.code === 'ORPHAN_DAEMON_SERVICE'), executablePath ?? 'no executable').toBe(orphan);
      }
    } finally {
      await rm(installHome, { recursive: true, force: true });
    }
  });

  it('does not treat pinned and default-following services as the same tuple', () => {
    const installations: HappierInstallationInventory = {
      get pathInstallations() { return this.installations.filter((entry) => entry.onPath); },
      activeInvocation: null,
      installations: [],
    };
    const services: HappierServiceInventory = {
      services: [
        {
          id: 'service:default',
          serviceType: 'daemon',
          platform: 'linux',
          backend: 'systemd-user',
          label: 'happier-daemon.default',
          verification: 'verified',
          targetMode: 'default-following',
          ring: null,
          instanceId: null,
          scope: 'user',
          definitionPath: '/tmp/happier-daemon.default.service',
          executablePath: '/opt/happier/bin/happier',
          installed: true,
          running: true,
        },
        {
          id: 'service:pinned',
          serviceType: 'daemon',
          platform: 'linux',
          backend: 'systemd-user',
          label: 'happier-daemon.cloud',
          verification: 'verified',
          targetMode: 'pinned',
          ring: 'stable',
          instanceId: 'cloud',
          scope: 'user',
          definitionPath: '/tmp/happier-daemon.cloud.service',
          executablePath: '/opt/happier/bin/happier',
          installed: true,
          running: false,
        },
      ],
    };

    expect(buildHappierRuntimeWarnings({ installations, services })).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'DEFAULT_AND_PINNED_DAEMON_SERVICE_CONFLICT' }),
    ]));
  });

  it('emits duplicate-default and legacy-pinned warnings separately', () => {
    const installations: HappierInstallationInventory = {
      get pathInstallations() { return this.installations.filter((entry) => entry.onPath); },
      activeInvocation: null,
      installations: [],
    };
    const services: HappierServiceInventory = {
      services: [
        {
          id: 'service:default:1',
          serviceType: 'daemon',
          platform: 'linux',
          backend: 'systemd-user',
          label: 'happier-daemon.default.1',
          verification: 'verified',
          targetMode: 'default-following',
          ring: null,
          instanceId: null,
          scope: 'user',
          definitionPath: '/tmp/happier-daemon.default.1.service',
          executablePath: '/opt/happier/bin/happier',
          installed: true,
          running: true,
        },
        {
          id: 'service:default:2',
          serviceType: 'daemon',
          platform: 'linux',
          backend: 'systemd-user',
          label: 'happier-daemon.default.2',
          verification: 'verified',
          targetMode: 'default-following',
          ring: null,
          instanceId: null,
          scope: 'user',
          definitionPath: '/tmp/happier-daemon.default.2.service',
          executablePath: '/opt/happier/bin/happier',
          installed: true,
          running: false,
        },
        {
          id: 'service:pinned:legacy',
          serviceType: 'daemon',
          platform: 'linux',
          backend: 'systemd-user',
          label: 'happier-daemon.cloud',
          verification: 'verified',
          targetMode: 'pinned',
          ring: 'stable',
          instanceId: 'cloud',
          scope: 'user',
          definitionPath: '/tmp/happier-daemon.cloud.service',
          executablePath: '/opt/happier/bin/happier',
          installed: true,
          running: false,
          serverUrl: 'https://api.happier.dev',
          publicServerUrl: 'https://api.happier.dev',
        },
      ],
    };

    expect(buildHappierRuntimeWarnings({ installations, services })).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'DUPLICATE_DEFAULT_FOLLOWING_DAEMON_SERVICE' }),
      expect.objectContaining({ code: 'LEGACY_PINNED_DAEMON_SERVICE' }),
    ]));
  });

  it('only warns about PATH conflicts when the same Happier shim resolves to multiple installs', () => {
    const installations: HappierInstallationInventory = {
      get pathInstallations() { return this.installations.filter((entry) => entry.onPath); },
      activeInvocation: null,
      installations: [
        {
          id: 'managed:stable:/opt/happier/cli/current',
          source: 'firstPartyManaged',
          components: ['happier-cli', 'happier-daemon'],
          ring: 'stable',
          version: '1.2.3',
          path: '/opt/happier/cli/current',
          realPath: '/opt/happier/cli/current',
          shimName: 'happier',
          onPath: true,
          managedRoot: '/opt/happier/cli',
        },
        {
          id: 'managed:publicdev:/opt/happier/cli-dev/current',
          source: 'firstPartyManaged',
          components: ['happier-cli', 'happier-daemon'],
          ring: 'dev',
          version: '2.0.0-dev.1',
          path: '/opt/happier/cli-dev/current',
          realPath: '/opt/happier/cli-dev/current',
          shimName: 'hdev',
          onPath: true,
          managedRoot: '/opt/happier/cli-dev',
        },
      ],
    };
    const services: HappierServiceInventory = { services: [] };

    expect(buildHappierRuntimeWarnings({ installations, services })).toEqual([]);
    expect(buildHappierRuntimeWarnings({
      installations: {
        activeInvocation: installations.activeInvocation,
        get pathInstallations() { return this.installations.filter((entry) => entry.onPath); },
        installations: [
          ...installations.installations,
          {
            id: 'npmGlobal:/opt/homebrew/lib/node_modules/@happier-dev/cli',
            source: 'npmGlobal',
            components: ['happier-cli', 'happier-daemon'],
            ring: 'stable',
            version: '3.0.0',
            path: '/opt/homebrew/lib/node_modules/@happier-dev/cli',
            realPath: '/opt/homebrew/lib/node_modules/@happier-dev/cli',
            shimName: 'happier',
            onPath: true,
            managedRoot: '/opt/homebrew',
            packageManager: {
              kind: 'npmGlobal',
              executablePath: '/opt/homebrew/bin/npm',
              packageName: '@happier-dev/cli',
            },
          },
        ] satisfies HappierInstallationInventory['installations'],
      },
      services,
    })).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'MULTIPLE_HAPPIER_INSTALLATIONS_ON_PATH' }),
    ]));
  });

  it('describes service-managed owner drift when the current CLI differs from the running owner', () => {
    const installations: HappierInstallationInventory = {
      get pathInstallations() { return this.installations.filter((entry) => entry.onPath); },
      activeInvocation: {
        path: '/opt/happier/bin/hprev',
        realPath: '/opt/happier/bin/hprev',
        invokerName: 'hprev',
        ring: 'preview',
        version: '1.2.3',
        installationId: 'managed:preview:/opt/happier/cli-preview/current',
      },
      installations: [
        {
          id: 'managed:preview:/opt/happier/cli-preview/current',
          source: 'firstPartyManaged',
          components: ['happier-cli', 'happier-daemon'],
          ring: 'preview',
          version: '1.2.3',
          path: '/opt/happier/cli-preview/current',
          realPath: '/opt/happier/cli-preview/current',
          shimName: 'hprev',
          onPath: true,
          managedRoot: '/opt/happier/cli-preview',
        },
      ],
    };
    const services: HappierServiceInventory = { services: [] };

    const warnings = buildHappierRuntimeWarnings({
      installations,
      services,
      daemonStatus: {
        daemon: {
          startedWithCliVersion: '1.2.2',
          startedWithPublicReleaseChannel: 'stable',
          serviceManaged: true,
        },
      },
    });

    expect(warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({
        code: 'DAEMON_STARTED_WITH_DIFFERENT_CLI',
        message: expect.stringContaining('background service'),
        repairCommands: ['happier service repair --yes', 'happier daemon restart'],
      }),
    ]));
  });

  it.each([
    { targetPath: '', conflict: true },
    { targetPath: '/b', conflict: false },
  ])('reports pinned services on equivalent loopback aliases with path "$targetPath" as conflicting=$conflict', ({ targetPath, conflict }) => {
    const installations: HappierInstallationInventory = {
      get pathInstallations() { return this.installations.filter((entry) => entry.onPath); },
      activeInvocation: null,
      installations: [],
    };
    const services: HappierServiceInventory = {
      services: [
        {
          id: 'service:stable:stack-local',
          serviceType: 'daemon',
          platform: 'linux',
          backend: 'systemd-user',
          label: 'happier-daemon.stack-local',
          verification: 'verified',
          targetMode: 'pinned',
          ring: 'stable',
          instanceId: 'stack-local',
          scope: 'user',
          definitionPath: '/tmp/happier-daemon.stack-local.service',
          executablePath: '/opt/happier/bin/happier',
          installed: true,
          running: true,
          serverUrl: 'http://127.0.0.1:53288',
          publicServerUrl: 'http://localhost:53288',
        },
        {
          id: 'service:stable:stack-public',
          serviceType: 'daemon',
          platform: 'linux',
          backend: 'systemd-user',
          label: 'happier-daemon.stack-public',
          verification: 'verified',
          targetMode: 'pinned',
          ring: 'stable',
          instanceId: 'stack-public',
          scope: 'user',
          definitionPath: '/tmp/happier-daemon.stack-public.service',
          executablePath: '/opt/happier/bin/happier',
          installed: true,
          running: false,
          serverUrl: 'http://happier-stack.localhost:53288',
          publicServerUrl: `http://happier-stack.localhost:53288${targetPath}`,
        },
      ],
    };

    const warnings = buildHappierRuntimeWarnings({ installations, services });
    expect(warnings.some((warning) => warning.code === 'CONFLICTING_PINNED_DAEMON_SERVICES_FOR_SERVER')).toBe(conflict);
  });
});
