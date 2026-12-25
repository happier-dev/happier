import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ConnectedServiceStateSharingDescriptor } from '@/agent/catalog/types';
import { logger } from '@/utils/logger';

/** Whether the Agent can work from a home of the Session's own, for another person or for this computer's owner. */
export function supportsConnectedServiceNativeHome(
  descriptor: ConnectedServiceStateSharingDescriptor | null | undefined,
  requesterOwned: boolean,
): boolean {
  return descriptor?.providerSupportStatus === 'supported'
    || (requesterOwned && descriptor?.nativeHome?.requesterEnvironment !== undefined);
}

/**
 * The environment that makes `nativeRoot` another person's whole Agent home. The
 * launch and a move of the Session both read it here, so they name one place.
 */
export function resolveRequesterNativeHomeEnvironment(
  nativeRoot: string,
  nativeHome: NonNullable<ConnectedServiceStateSharingDescriptor['nativeHome']>,
): Readonly<Record<string, string>> {
  return {
    [nativeHome.environmentKey]: nativeRoot,
    ...nativeHome.requesterEnvironment?.values,
    ...Object.fromEntries(Object.entries(nativeHome.requesterEnvironment?.paths ?? {})
      .map(([key, relativePath]) => [key, join(nativeRoot, relativePath)])),
  };
}

/**
 * npm keeps its downloads in HOME, which is new for every guest Session, so the Agent's own
 * packages would be fetched and kept each time. Only the declared folder shares the computer's
 * cache: what the guest installs elsewhere, and any npm sign-in, stays in the guest's home.
 */
export async function shareNpmDownloads(nativeRoot: string, installFolder: string): Promise<void> {
  const cache = process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'npm-cache')
    : join(homedir(), '.npm');
  const folder = join(nativeRoot, installFolder);
  try {
    await mkdir(folder, { recursive: true });
    // npm reads the settings beside the nearest package file, which could be one in a folder above.
    for (const [name, contents] of [['.npmrc', `cache=${JSON.stringify(cache)}\n`], ['package.json', '{}\n']] as const) {
      await writeFile(join(folder, name), contents, { flag: 'wx' })
        .catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
    }
  } catch (error) {
    // It only saves a download; the Agent starts without it.
    logger.warn('[connected-services] could not share the npm download cache', error);
  }
}
