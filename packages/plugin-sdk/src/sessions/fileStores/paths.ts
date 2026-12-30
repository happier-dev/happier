/** @moduleRealm daemon */
import {
  canonicalAbsolutePathsEqual as canonicalAbsolutePathsEqualShared,
  expandHomeDirPath,
  isCanonicalAbsolutePathInsideRoot as isCanonicalAbsolutePathInsideRootShared,
  resolveHomeDirFromEnvironment,
} from '@happier-dev/cli-common/path';
import { realpath, realpathSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { promisify } from 'node:util';

const realpathAsync = promisify(realpath);

export { resolveHomeDirFromEnvironment };

export const canonicalAbsolutePathsEqual: (left: string, right: string) => boolean = canonicalAbsolutePathsEqualShared;

/**
 * Public SDK projection of the shared cross-platform lexical-containment
 * decision. Physical containment callers still resolve symlinks first.
 */
export function isCanonicalAbsolutePathInsideRoot(
  rootPath: string,
  candidatePath: string,
  options: Readonly<{
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
  }> = {},
): boolean {
  return isCanonicalAbsolutePathInsideRootShared(rootPath, candidatePath, options);
}

export function expandHomePath(
  raw: string,
  homeDir?: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const trimmed = raw.trim();
  return homeDir === undefined
    ? expandHomeDirPath(trimmed, process.env, platform)
    : expandHomeDirPath(trimmed, { HOME: homeDir, USERPROFILE: homeDir }, platform);
}

export function resolveConfiguredPath(raw: string, input: Readonly<{
  homeDir?: string;
  cwd?: string;
}> = {}): string {
  const expanded = expandHomePath(raw, input.homeDir);
  if (isAbsolute(expanded)) return resolve(expanded);
  return resolve(input.cwd ?? process.cwd(), expanded);
}

export async function canonicalizePath(path: string): Promise<string> {
  const resolved = resolve(path);
  try {
    return await realpathAsync(resolved);
  } catch {
    return resolved;
  }
}

export function canonicalizePathSync(path: string): string {
  const resolved = resolve(path);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}
