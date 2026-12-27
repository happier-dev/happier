import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';
import { installDaemonService, previewDaemonServiceInstall } from './installer';

describe('daemon service replacement', () => {
  it('reinstalls a current systemd unit removed alongside a legacy unit', async () => {
    await withTempDir('happier-service-systemd-replace-', async (userHomeDir) => {
      const options = {
        platform: 'linux', mode: 'user', channel: 'stable', targetMode: 'default-following',
        userHomeDir, happierHomeDir: join(userHomeDir, '.happier'),
        nodePath: '/opt/happier/bin/happier', entryPath: '', strategy: 'replace-all', runCommands: false,
      } as const;
      const installed = (await previewDaemonServiceInstall(options)).plan.files[0]!;
      const legacy = join(dirname(installed.path), 'happier-daemon.service');
      mkdirSync(dirname(installed.path), { recursive: true });
      writeFileSync(installed.path, installed.content);
      writeFileSync(legacy, installed.content);

      const preview = await previewDaemonServiceInstall(options);
      expect(preview.conflictPlan.servicesToRemove.map(service => service.path)).toEqual(
        expect.arrayContaining([installed.path, legacy]),
      );
      await installDaemonService(options);

      expect(existsSync(legacy)).toBe(false);
      expect(readFileSync(installed.path, 'utf8')).toBe(installed.content);
    });
  });
});
