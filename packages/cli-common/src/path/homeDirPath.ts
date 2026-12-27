import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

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
