import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { resolveCliHappyHomeDir } from '@/configuration/resolveCliHappyHomeDir';
import { withTempDir } from '@/testkit/fs/tempDir';
import { hasAnyDaemonLifecycleArtifactSync } from './controlClientCore';
import { resolveLightweightActiveServerContext } from './lightweightLocalState';
import { CANONICAL_DAEMON_STATE_BASENAME } from './ownership/daemonOwnershipPaths';

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: vi.fn(actual.homedir) };
});

it('finds Windows daemon lifecycle artifacts under USERPROFILE when HOME differs', async () => {
  await withTempDir('happier-daemon-windows-profile-', async (directory) => {
    const env = {
      HOME: join(directory, 'other-home'),
      USERPROFILE: join(directory, 'profile'),
      HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
    };
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    try {
      expect(hasAnyDaemonLifecycleArtifactSync(env, [])).toBe(false);
      const serverDir = join(resolveCliHappyHomeDir(env, 'stable'), 'servers', 'cloud');
      await mkdir(serverDir, { recursive: true });
      await writeFile(join(serverDir, CANONICAL_DAEMON_STATE_BASENAME), '{}');
      expect(hasAnyDaemonLifecycleArtifactSync(env, [])).toBe(true);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });
});

it.runIf(process.platform === 'linux' || process.platform === 'darwin')(
  'uses the OS home in the lightweight context when POSIX HOME is unset',
  async () => {
    await withTempDir('happier-daemon-posix-home-', async (directory) => {
      vi.mocked(homedir).mockReturnValue(directory);
      try {
        const env = {
          USERPROFILE: join(directory, 'other-home'),
          HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
          HAPPIER_ACTIVE_SERVER_ID: 'cloud',
          HAPPIER_SERVER_URL: 'https://example.test',
        };
        expect(resolveLightweightActiveServerContext(env, [])?.happyHomeDir).toBe(resolveCliHappyHomeDir(env, 'stable'));
      } finally {
        vi.mocked(homedir).mockRestore();
      }
    });
  },
);
