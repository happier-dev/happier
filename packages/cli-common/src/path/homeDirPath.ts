import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

import { getReleaseRingCatalogEntry, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';

import { normalizePathForComparison } from './pathShape.js';

export function resolveHomeDirFromEnvironment(
  processEnv: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const envHome =
    platform === 'win32'
      ? (processEnv.USERPROFILE || processEnv.HOME)
      : processEnv.HOME;
  const trimmed = typeof envHome === 'string' ? envHome.trim() : '';
  return trimmed.length > 0 ? trimmed : homedir();
}

export function isHomeDirPath(value: string): boolean {
  return value === '~' || value.startsWith('~/') || value.startsWith('~\\');
}

export function expandHomeDirPath(
  value: string,
  processEnv: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const api = platform === 'win32' ? win32 : posix;
  if (value === '~') return resolveHomeDirFromEnvironment(processEnv, platform);
  if (isHomeDirPath(value)) {
    const relativePathSegments = value
      .slice(2)
      .split(/[\\/]+/)
      .filter(Boolean);
    const rawHome = resolveHomeDirFromEnvironment(processEnv, platform);
    const nativeHome = platform === 'win32' ? rawHome.replaceAll('/', api.sep) : rawHome;
    const root = api.parse(nativeHome).root;
    const home = nativeHome.length > root.length ? nativeHome.replace(/[\\/]+$/u, '') : nativeHome;
    // Expansion retains physical symlink/.. traversal; identity normalization is separate.
    if (relativePathSegments.length === 0) return home;
    return `${home}${home.endsWith(api.sep) ? '' : api.sep}${relativePathSegments.join(api.sep)}`;
  }
  return value;
}

/**
 * Whether another channel's Happier keeps its program or its sign-in in this folder. 0.2 writes its
 * computer's identity into settings.json; the present line keeps it in a file of its own.
 * install.sh and install.ps1 read the same signs.
 */
function isFolderOfAnotherHappier(folder: string): boolean {
  const api = process.platform === 'win32' ? win32 : posix;
  if (['cli', 'cli-preview', 'cli-dev'].some((root) => existsSync(api.join(folder, root, 'current')))) return true;
  try {
    return readFileSync(api.join(folder, 'settings.json'), 'utf8').includes('"machineIdByServerId');
  } catch {
    return false;
  }
}

/**
 * The state folder a person chose. Stable's installers persist theirs for every new terminal, so the
 * alpha leaves out the stock stable folder and any folder another Happier uses.
 */
export function readHappierHomeDirOverride(
  processEnv: Readonly<Record<string, string | undefined>>,
  ring: PublicReleaseRingId,
): string {
  const override = processEnv.HAPPIER_HOME_DIR?.trim() ?? '';
  if (!override || ring !== 'alpha') return override;

  const userHome = resolveHomeDirFromEnvironment(processEnv);
  const expanded = expandHomeDirPath(override, processEnv);
  if (process.platform === 'win32') {
    const stockFolder = win32.join(userHome, getReleaseRingCatalogEntry('stable').defaultHomeDirName ?? '.happier');
    if (normalizePathForComparison(expanded) === normalizePathForComparison(stockFolder)) return '';
  }
  return isFolderOfAnotherHappier(expanded) ? '' : override;
}
