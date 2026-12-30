import { homedir, tmpdir } from 'node:os';
import { getReleaseRingCatalogEntry, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';

import {
  isAbsolutePathForPathShape,
  isWin32ShapedAbsolutePath,
  joinPathForPathShape,
  resolvePathForPathShape,
} from '../path/pathShape.js';
import { readHappierHomeDirOverride } from '../path/homeDirPath.js';

function resolveConfiguredHomeOverride(rawOverride: string, processEnv: Readonly<Record<string, string | undefined>>): string {
  const override = rawOverride.trim();
  if (!override) return '';

  const envHome =
    process.platform === 'win32'
      ? (processEnv.USERPROFILE || processEnv.HOME)
      : processEnv.HOME;
  const normalizedHome = typeof envHome === 'string' ? envHome.trim() : '';
  const expandedOverride =
    override === '~'
      ? (normalizedHome || homedir())
      : override.startsWith('~/') || override.startsWith('~\\')
        ? joinPathForPathShape(normalizedHome || homedir(), override.slice(2))
        : override;
  if (process.platform !== 'win32' && isWin32ShapedAbsolutePath(expandedOverride)) {
    throw new Error(`Windows-shaped home overrides are not supported on ${process.platform}`);
  }
  return isAbsolutePathForPathShape(expandedOverride) ? expandedOverride : resolvePathForPathShape(expandedOverride);
}

let processReleaseRing: PublicReleaseRingId = 'stable';

export function readHappyHomeReleaseRing(): PublicReleaseRingId {
  return processReleaseRing;
}

/** Set by the running program before it resolves its own Happier state. */
export function setHappyHomeReleaseRing(ring: PublicReleaseRingId): PublicReleaseRingId {
  const previous = processReleaseRing;
  processReleaseRing = ring;
  return previous;
}

export function resolveHappyHomeDirFromEnvironment(
  processEnv: Readonly<Record<string, string | undefined>> = process.env,
  ring: PublicReleaseRingId = processReleaseRing,
): string {
  const override = readHappierHomeDirOverride(processEnv, ring);
  if (override) {
    return resolveConfiguredHomeOverride(override, processEnv);
  }

  const stackOverride = typeof processEnv.HAPPIER_STACK_CLI_HOME_DIR === 'string'
    ? processEnv.HAPPIER_STACK_CLI_HOME_DIR.trim()
    : '';
  if (stackOverride) {
    return resolveConfiguredHomeOverride(stackOverride, processEnv);
  }

  const envHome =
    process.platform === 'win32'
      ? ((processEnv.USERPROFILE ?? processEnv.HOME ?? '').trim())
      : ((processEnv.HOME ?? processEnv.USERPROFILE ?? '').trim());
  let baseHome = envHome;
  if (!baseHome) {
    try {
      baseHome = homedir();
    } catch {
      baseHome = '';
    }
  }

  if (!baseHome) {
    baseHome = tmpdir();
  }

  return joinPathForPathShape(baseHome, getReleaseRingCatalogEntry(ring).defaultHomeDirName ?? '.happier');
}
