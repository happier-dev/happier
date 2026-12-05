import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CLI_DIST_BUILD_MANIFEST, normalizeCliBuildVersion } from '@happier-dev/cli-common/cliDistBuildManifest';

import { projectPath } from '@/projectPath';

type ResolveComparableCliVersionOptions = {
  fallbackVersion: string;
  projectRootPath?: string;
  readFileSyncImpl?: typeof readFileSync;
};

/**
 * Resolve the CLI version that a daemon relaunch from disk would actually load.
 *
 * The running daemon's own version is baked into its `dist` bundle at build time
 * and supplied here as `fallbackVersion`. The authoritative "version on disk" is
 * the build-output stamp recorded in `dist/.build-manifest.json` (`buildVersion`),
 * which the CLI build writes with the version the bundle was compiled from — for
 * every build path: source `yarn build`, npm `prepack`, and managed/release
 * builds. Because the manifest is rewritten only when the bundle is rebuilt or
 * replaced, comparing the baked running version against the stamp means the daemon
 * self-restarts exactly when relaunching would load a different build, and a
 * published or managed in-place upgrade still restarts onto the newer bundle.
 *
 * This stops the self-restart loop that previously compared the baked version
 * against the source `package.json`, whose version drifts ahead of `dist` after a
 * pull/rebase without a rebuild (issue #1125): the stamp tracks `dist`, not
 * `package.json`, so a drifted checkout reports the version already running.
 *
 * A `dist` built before this stamp existed (or an unreadable manifest) carries no
 * `buildVersion`; we then return `fallbackVersion`, the version already running,
 * which is the fail-safe no-restart outcome.
 */
export function resolveComparableCliVersion(options: ResolveComparableCliVersionOptions): string {
  const fallbackVersion = String(options.fallbackVersion ?? '').trim();
  if (!fallbackVersion) {
    throw new Error('fallbackVersion is required');
  }

  const readFile = options.readFileSyncImpl ?? readFileSync;
  const projectRootPath = String(options.projectRootPath ?? projectPath()).trim();
  if (!projectRootPath) return fallbackVersion;

  try {
    const manifest = JSON.parse(
      readFile(join(projectRootPath, 'dist', CLI_DIST_BUILD_MANIFEST), 'utf-8'),
    ) as { buildVersion?: unknown };
    const buildVersion = normalizeCliBuildVersion(manifest.buildVersion);
    return buildVersion || fallbackVersion;
  } catch {
    return fallbackVersion;
  }
}
