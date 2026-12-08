import { posix, win32 } from 'node:path';
import { readCurrentBackendRuntimeServices } from '@happier-dev/plugin-sdk/scm/backend';

/** Git's addressed filesystem chooses path spelling; managed guests have POSIX homes. */
export function repositoryPathApi(input: Readonly<{
  controllerPlatform?: NodeJS.Platform;
  targetPaths?: boolean;
}> = {}): typeof posix {
  const targetPaths = input.targetPaths ?? Boolean(readCurrentBackendRuntimeServices()?.repositoryFileSystem?.commandPaths);
  return targetPaths || (input.controllerPlatform ?? process.platform) !== 'win32' ? posix : win32;
}

export const repositoryBasename = (value: string) => repositoryPathApi().basename(value);
export const repositoryDirname = (value: string) => repositoryPathApi().dirname(value);
export const repositoryIsAbsolute = (value: string) => repositoryPathApi().isAbsolute(value);
export const repositoryJoin = (...parts: string[]) => repositoryPathApi().join(...parts);
export const repositoryResolve = (...parts: string[]) => repositoryPathApi().resolve(...parts);
