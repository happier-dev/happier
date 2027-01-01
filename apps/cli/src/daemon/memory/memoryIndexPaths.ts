import { join } from 'node:path';

import { configuration } from '../../configuration';
import { resolveInferenceModelsRootDir } from '@/daemon/inference/inferencePaths';

export type MemoryIndexPaths = Readonly<{
  memoryDir: string;
  tier1DbPath: string;
  deepDbPath: string;
  modelsDir: string;
}>;

export function resolveMemoryIndexPaths(serverId = configuration.activeServerId): MemoryIndexPaths {
  const memoryDir = join(configuration.serversDir, serverId, 'memory');
  return {
    memoryDir,
    tier1DbPath: join(memoryDir, 'memory.sqlite'),
    deepDbPath: join(memoryDir, 'deep.sqlite'),
    modelsDir: resolveInferenceModelsRootDir({ ownerRootDir: memoryDir }),
  };
}
