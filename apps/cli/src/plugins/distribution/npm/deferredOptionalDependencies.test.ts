import { createHash } from 'node:crypto';
import { mkdtemp, stat, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, vi } from 'vitest';

import { projectPluginChangeFailure } from '../../daemon/changeService';
import { materializeDeferredOptionalDependency } from './deferredOptionalDependencies';

vi.mock('./httpsClient', async (importOriginal) => {
  const original = await importOriginal<typeof import('./httpsClient')>();
  return {
    ...original,
    createNpmRegistryHttpsClient: () => ({
      getBody: async () => { throw Object.assign(new Error('Network unreachable'), { code: 'ENETUNREACH' }); },
    }),
  };
});

it('tells the person to reconnect when the native npm download is offline', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-deferred-native-offline-'));
  const dependency = {
    name: '@example/prebuilt',
    version: '1.0.0',
    integrity: `sha512-${createHash('sha512').update('fixture').digest('base64')}`,
  };
  const hostTarget = `${process.platform}-${process.arch}`;
  try {
    await writeFile(join(root, 'package.json'), JSON.stringify({ happier: {
      deferredOptionalDependencies: {
        [hostTarget]: dependency, ...(process.platform === 'linux' ? { [`${hostTarget}-musl`]: dependency } : {}),
      },
    } }));
    const result = await materializeDeferredOptionalDependency({ root, operationRoot: root })
      .then(() => null, (error: unknown) => projectPluginChangeFailure('plugin_change_preparation_failed', error));
    expect(result).toMatchObject({
      kind: 'failed',
      code: 'plugin_change_preparation_failed',
      message: expect.stringContaining('Connect this Machine to the internet and retry the install'),
    });
    await expect(stat(join(root, 'node_modules'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
