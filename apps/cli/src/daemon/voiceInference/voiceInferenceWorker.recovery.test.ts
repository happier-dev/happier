import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { configuration, reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';

import { createDaemonPublicVoiceModelPackRuntime } from './publicModelPacks/runtime';
import { startVoiceInferenceWorker } from './voiceInferenceWorker';
import { readVoiceInferencePaths } from './voiceInferencePaths';

describe('voice inference worker recovery ordering', () => {
  it('leaves interrupted promotion untouched on inventory and settles it before model removal', async () => {
    const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);
    const home = await mkdtemp(join(tmpdir(), 'happier-worker-recovery-'));
    envScope.patch({ HAPPIER_HOME_DIR: home });
    reloadConfiguration();

    const paths = readVoiceInferencePaths();
    const packId = 'previous-pack';
    const backup = join(paths.packsRootDir, `.${packId}.backup`);
    const publicModelPacks = createDaemonPublicVoiceModelPackRuntime({
      accountId: 'recovery-account', machineId: 'recovery-machine', happyHomeDir: configuration.happyHomeDir, paths,
    });
    let worker: Awaited<ReturnType<typeof startVoiceInferenceWorker>> | undefined;
    try {
      await mkdir(backup, { recursive: true });
      await mkdir(join(paths.packsRootDir, packId));
      worker = await startVoiceInferenceWorker({ publicModelPacks });
      expect(await worker.getModelsStatus(null)).not.toEqual([]);
      expect((await stat(backup)).isDirectory()).toBe(true);
      expect(worker.readProcessRoots()).toEqual([]);

      await worker.removeModel(packId);
      await expect(stat(backup)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(stat(join(paths.packsRootDir, packId))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(worker.readProcessRoots()).toEqual([]);
    } finally {
      await worker?.stop();
      envScope.restore();
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
    }
  });
});
