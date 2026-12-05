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
 * which shipped/release builds write and a newer managed build rewrites when it
 * replaces the bundle. Comparing the baked version against that stamp means the
 * daemon self-restarts only when relaunching would actually load a different build.
 *
 * A source checkout (`yarn build`) does not stamp a `buildVersion`, so there is no
 * authoritative newer-build signal: we return `fallbackVersion`, i.e. the version
 * already running. This stops the self-restart loop that previously compared the
 * baked version against the source `package.json`, whose version drifts ahead of
 * `dist` after a pull/rebase without a rebuild (issue #1125).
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
