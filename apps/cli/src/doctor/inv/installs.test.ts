import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { afterEach, expect, it, vi } from 'vitest';
import { installVersionedPayload } from '@happier-dev/cli-common/firstPartyRuntime';

import { withTempDir } from '@/testkit/fs/tempDir';
import { reloadConfiguration } from '@/configuration';
import { renderDoctorHappierRuntimeInventory } from '@/ui/doctorRuntimeInventory';
import { readSettings } from '@/persistence';

import { readDoctorInstallations } from './installs';
import { buildDoctorSnapshotFromInventory } from './snapshot';

afterEach(() => {
  vi.unstubAllEnvs();
  reloadConfiguration();
});

it('marks the invoked stable npm installation active beside a managed stable installation', async () => {
  await withTempDir('happier-doctor-installs-', async (home) => {
    const payload = join(home, 'payload');
    const invoked = join(home, 'node_modules', '@happier-dev', 'cli', 'bin', 'happier.mjs');
    await mkdir(payload);
    await mkdir(dirname(invoked), { recursive: true });
    await writeFile(invoked, 'export {};');
    await writeFile(join(payload, process.platform === 'win32' ? 'happier.exe' : 'happier'), 'managed binary');
    await writeFile(join(payload, 'package.json'), JSON.stringify({ version: '1.2.3' }));
    vi.stubEnv('HAPPIER_HOME_DIR', home);
    vi.stubEnv('HAPPIER_FIRST_PARTY_INSTALL_HOME', home);
    vi.stubEnv('HAPPIER_PUBLIC_RELEASE_CHANNEL', 'stable');
    vi.stubEnv('HAPPIER_CLI_INVOKED_PATH', invoked);
    reloadConfiguration();

    await installVersionedPayload({
      componentId: 'happier-cli', channel: 'stable', versionId: '1.2.3', payloadRoot: payload,
    });
    const installations = await readDoctorInstallations();
    const snapshot = buildDoctorSnapshotFromInventory({
      inventory: {
        settings: await readSettings(), daemonStatus: undefined, credentials: null, installations,
        services: { services: [] }, warnings: [], localRelays: { relays: [] },
      },
    });

    const serialized = JSON.parse(JSON.stringify(snapshot));
    expect(serialized.installations.happier.installations).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: 'firstPartyManaged', ring: 'stable' }),
      expect.objectContaining({ id: serialized.installations.happier.activeInvocation.installationId, path: invoked }),
    ]));
    expect(renderDoctorHappierRuntimeInventory(snapshot).split('\n').find((line) => line.includes('(active)'))).toContain(invoked);
  });
});
