import { join } from 'node:path';

import { configuration } from '@/configuration';
import { ensurePrivateInferenceDirectory, resolveInferenceModelsRootDir } from '@/daemon/inference/inferencePaths';

export type VoiceInferencePaths = Readonly<{
  rootDir: string;
  modelsRootDir: string;
  packsRootDir: string;
  tempDir: string;
  installsStateFilePath: string;
}>;

export function readVoiceInferencePaths(): VoiceInferencePaths {
  const rootDir = join(configuration.activeServerDir, 'voiceInference');
  const modelsRootDir = resolveInferenceModelsRootDir({ ownerRootDir: rootDir });
  const packsRootDir = join(rootDir, 'packs');
  const tempDir = join(rootDir, 'tmp');
  const installsStateFilePath = join(rootDir, 'installs.json');

  return {
    rootDir,
    modelsRootDir,
    packsRootDir,
    tempDir,
    installsStateFilePath,
  };
}

export function resolveVoiceInferencePaths(): VoiceInferencePaths {
  const paths = readVoiceInferencePaths();
  ensurePrivateInferenceDirectory(paths.rootDir);
  ensurePrivateInferenceDirectory(paths.modelsRootDir);
  ensurePrivateInferenceDirectory(paths.packsRootDir);
  ensurePrivateInferenceDirectory(paths.tempDir);
  return paths;
}
