import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';

// Model an npm package without its package-relative addon. Leave the versioned
// install filesystem reads real.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    existsSync: (path: Parameters<typeof actual.existsSync>[0]) =>
      !/happier-iroh-native-lifecycle\.[^/\\]+\.node$/u.test(String(path)) && actual.existsSync(path),
  };
});

describe('readDoctorWarnings', () => {
  let envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);

  afterEach(() => {
    envScope.restore();
    envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);
    vi.resetModules();
  });

  it('reports duplicate Home identity profiles without claiming credentials moved', async () => {
    await withTempDir('happier-doctor-home-conflict-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir });
      vi.resetModules();
      const { updateSettings } = await import('@/persistence');
      const descriptor = {
        v: 1 as const,
        homeServerIdentityId: 'srv_doctor_conflict',
        canonicalServerUrl: 'https://one.example.test',
        revision: 1,
        endpoints: [{ kind: 'https' as const, url: 'https://one.example.test' }],
      };
      const profile = (id: string, serverUrl: string) => ({
        id,
        name: id,
        serverUrl,
        webappUrl: serverUrl,
        createdAt: 1,
        updatedAt: 1,
        homeConnectionDescriptor: {
          ...descriptor,
          canonicalServerUrl: serverUrl,
          endpoints: [{ kind: 'https' as const, url: serverUrl }],
        },
      });
      await updateSettings((current) => ({
        ...current,
        servers: {
          ...current.servers,
          one: profile('one', 'https://one.example.test'),
          two: profile('two', 'https://two.example.test'),
        },
      }));

      const { readDoctorWarnings } = await import('./warnings');
      const { warnings } = await readDoctorWarnings({});

      expect(warnings).toContainEqual({
        code: 'homeIdentityProfileConflict',
        severity: 'warning',
        message: expect.stringMatching(/srv_doctor_conflict.*one, two.*Credentials were not moved/u),
        repairCommands: ['happier server list'],
      });
    });
  });

  it('reports the missing addon for a packaged CLI until the versioned addon exists', async (context) => {
    const { SUPPORTED_IROH_NODE_TARGETS } = await import('@happier-dev/iroh-native/node');
    context.skip(!SUPPORTED_IROH_NODE_TARGETS.some((target) => target === `${process.platform}-${process.arch}`));
    await withTempDir('happier-doctor-iroh-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir });
      vi.resetModules();
      const { configuration } = await import('@/configuration');
      const { readDoctorWarnings } = await import('./warnings');
      const { renderDoctorHappierRuntimeInventory } = await import('@/ui/doctorRuntimeInventory');
      const { resolveFirstPartyVersionInstallPath } = await import('@happier-dev/cli-common/firstPartyRuntime');
      const { warnings: source } = await readDoctorWarnings({ runtimeProvenance: 'source-module' });
      expect(source).not.toContainEqual(expect.objectContaining({ code: 'irohNativeAddonMissing' }));

      const { warnings: missing } = await readDoctorWarnings({ runtimeProvenance: 'packaged-module' });
      const warning = missing.find(({ code }) => code === 'irohNativeAddonMissing');
      expect(warning).toMatchObject({
        severity: 'warning',
        repairCommands: ['happier daemon restart'],
      });
      const server = { activeServerId: 'test', serverUrl: 'https://test.invalid', publicServerUrl: 'https://test.invalid', webappUrl: 'https://test.invalid' };
      const { warnings: serviceWarnings } = await readDoctorWarnings({
        runtimeProvenance: 'packaged-module',
        daemonStatus: {
          server: { ...server, localServerUrl: null, comparableKey: 'test.invalid' },
          daemon: { running: false, pid: null, httpPort: null },
          service: { installed: true, running: false },
          auth: { authenticated: false, machineRegistered: false, machineId: null, needsAuth: true, accountId: null },
        },
      });
      expect(serviceWarnings).toContainEqual(expect.objectContaining({
        code: 'irohNativeAddonMissing',
        repairCommands: ['happier service restart'],
      }));
      const text = renderDoctorHappierRuntimeInventory({
        capturedAt: new Date().toISOString(),
        server,
        accountId: null,
        settings: { activeServerId: 'test', servers: [], knownAccountIds: [] },
        warnings: [...missing],
      });
      expect(text).toMatch(/happier daemon restart/u);

      const installedPath = join(resolveFirstPartyVersionInstallPath({
        componentId: 'happier-iroh-native',
        channel: configuration.publicReleaseRing,
        versionId: configuration.currentCliVersion,
        processEnv: { HAPPIER_HOME_DIR: homeDir },
      }), 'happier-iroh-native-lifecycle.node');
      await mkdir(dirname(installedPath), { recursive: true });
      await writeFile(installedPath, '');
      const { warnings: installed } = await readDoctorWarnings({ runtimeProvenance: 'packaged-module' });
      expect(installed).not.toContainEqual(expect.objectContaining({ code: 'irohNativeAddonMissing' }));
    });
  });
});
