/** Node filesystem adapter for installed model-pack integrity verification. */
import { createReadStream } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import type { ModelPackManifest } from '@happier-dev/protocol/modelPacks/manifest';
import { filePathParts } from '@happier-dev/protocol/modelPacks/pathSafety';
import type { InstalledModelPackIntegrityHost } from '@happier-dev/model-packs';

import { assertVoiceInferencePackIdFilesystemSafe } from './voiceInferenceWorker.shared';

export function createNodeInstalledModelPackIntegrityHost(
  packsRootDir: string,
): InstalledModelPackIntegrityHost {
  return Object.freeze({
    streamFile: async (packId, filePath, onChunk) => {
      const safePackId = assertVoiceInferencePackIdFilesystemSafe(packId);
      const absolutePath = join(packsRootDir, safePackId, ...filePathParts(filePath));
      const info = await lstat(absolutePath);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('model_pack_installed_file_invalid');
      let streamed = 0;
      for await (const rawChunk of createReadStream(absolutePath)) {
        const chunk = new Uint8Array(rawChunk);
        streamed += chunk.byteLength;
        await onChunk(chunk);
      }
      return streamed;
    },
  });
}

export async function hasMissingInstalledModelFile(
  packDir: string,
  manifest: ModelPackManifest,
  reportedFilePath?: string,
): Promise<boolean> {
  const reportedPath = reportedFilePath === undefined ? undefined : resolve(reportedFilePath);
  for (const file of manifest.files) {
    const installedPath = join(packDir, ...filePathParts(file.path));
    if (reportedPath !== undefined && reportedPath !== installedPath) continue;
    try {
      await lstat(installedPath);
    } catch (error) {
      if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
        return true;
      }
    }
  }
  return false;
}
