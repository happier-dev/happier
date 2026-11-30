import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { resolveFirstPartyInstallLayout } from '@happier-dev/cli-common/firstPartyRuntime';
import { listPublicReleaseRingCatalogEntries, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import { planDaemonServiceInstall, planDaemonServiceUninstall, type DaemonServicePlatform } from './plan';
import { readInstalledDaemonServiceInstallOptions } from './discoverInstalledDaemonServiceEntries';

describe('daemon service plan release ring env', () => {
  it.each(['darwin', 'linux', 'win32'] as const)('isolates alpha service ownership on %s', (platform: DaemonServicePlatform) => {
    function target(channel: PublicReleaseRingId, instanceId: string, targetMode: 'default-following' | 'pinned') {
      const userHomeDir = platform === 'win32' ? 'C:\\Users\\alice' : '/home/alice';
      const layout = resolveFirstPartyInstallLayout({
        componentId: 'happier-cli', channel, processEnv: { HOME: userHomeDir },
      });
      const service = planDaemonServiceUninstall({
        platform, mode: 'user', channel, instanceId, targetMode,
        userHomeDir, happierHomeDir: layout.happyHomeDir, uid: 1000,
      });
      return { layout, service };
    }

    const alpha = target('alpha', 'cloud', 'default-following');
    const alphaPinned = target('alpha', 'cloud', 'pinned');
    expect(alpha.layout.installShims).toEqual(['halpha']);
    expect(alpha.service.filesToRemove).toHaveLength(1);
    const [alphaPath] = alpha.service.filesToRemove;
    const [alphaPinnedPath] = alphaPinned.service.filesToRemove;
    expect(alphaPath).not.toEqual(alphaPinnedPath);
    expect(target('alpha', 'default', 'pinned').service.filesToRemove).not.toContain(alphaPath);
    for (const ring of listPublicReleaseRingCatalogEntries().filter(({ id }) => id !== 'alpha')) {
      for (const mode of ['default-following', 'pinned'] as const) {
        for (const instance of ['cloud', 'alpha.default', 'alpha.cloud']) {
          const legacy = target(ring.id as PublicReleaseRingId, instance, mode);
          expect(alpha.layout.happyHomeDir).not.toEqual(legacy.layout.happyHomeDir);
          expect(alpha.layout.installRoot).not.toEqual(legacy.layout.installRoot);
          expect(legacy.service.filesToRemove).not.toContain(alphaPath);
          expect(legacy.service.filesToRemove).not.toContain(alphaPinnedPath);
          const serviceCommands = (plan: typeof legacy.service) => plan.commands
            .map(({ args }) => args.join(' '))
            .filter((args) => /happier-daemon|com\.happier\.cli\.daemon/.test(args));
          for (const args of [...serviceCommands(alpha.service), ...serviceCommands(alphaPinned.service)]) {
            expect(args).toMatch(/(?:happier-daemon|com\.happier\.cli\.daemon)-alpha\./);
            expect(serviceCommands(legacy.service)).not.toContain(args);
          }
        }
      }
    }
  });

  it('writes HAPPIER_PUBLIC_RELEASE_CHANNEL=dev into systemd unit env for the public dev lane', () => {
    const plan = planDaemonServiceInstall({
      platform: 'linux',
      mode: 'user',
      channel: 'publicdev',
      instanceId: 'cloud',
      activeServerId: 'cloud',
      userHomeDir: '/home/alice',
      happierHomeDir: '/home/alice/.happier',
      firstPartyInstallHome: '/opt/happier',
      serverUrl: 'https://api.example.test',
      webappUrl: 'https://app.example.test',
      publicServerUrl: 'https://api.example.test',
      nodePath: '/usr/bin/node',
      entryPath: '/opt/happier/package-dist/index.mjs',
    });

    expect(plan.files[0]?.content ?? '').toContain('HAPPIER_PUBLIC_RELEASE_CHANNEL=dev');
    expect(plan.files[0]?.content ?? '').toContain('UMask=0002');
    expect(plan.files[0]?.content ?? '').toContain('Slice=happier-critical.slice');
    expect(plan.files[0]?.content ?? '').toContain('ManagedOOMPreference=avoid');
    expect(plan.files[0]?.content ?? '').toContain('Environment=HAPPIER_HOME_DIR=/home/alice/.happier');
    expect(plan.files[0]?.content ?? '').toContain('Environment=HAPPIER_FIRST_PARTY_INSTALL_HOME=/opt/happier');
    expect(plan.files[0]?.content ?? '').not.toContain('HAPPIER_MANAGED_TOOLS_ROOT');
    const dir = mkdtempSync(join(tmpdir(), 'happier-service-layout-'));
    try {
      const path = join(dir, 'daemon.service');
      writeFileSync(path, plan.files[0]!.content);
      expect(readInstalledDaemonServiceInstallOptions({ platform: 'linux', path })).toMatchObject({
        firstPartyInstallHome: '/opt/happier',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
