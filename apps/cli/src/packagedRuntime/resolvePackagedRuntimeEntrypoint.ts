import { readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import {
  assertValidFirstPartyVersionId,
  FirstPartyVersionRootIdentityError,
  FIRST_PARTY_INSTALL_HOME_ENV_KEY,
  resolveFirstPartyInstallLayout,
  resolveFirstPartyVersionRootIdentity,
  resolveInstalledCliRuntimeLayout,
} from '@happier-dev/cli-common/firstPartyRuntime';
import { PUBLIC_RELEASE_RING_IDS } from '@happier-dev/release-runtime/releaseRings';
import type { BundledPackagedRuntimeCustodyV1 } from '@happier-dev/protocol';
import { resolveAgentIsolationMemberCliVersionRoot } from '@/daemon/agentIsolation/memberCliRuntime';
export { defaultCanImportFirstPartyPluginSource } from './firstPartySourceRuntime';
import { readNpmInstalledCliBuildId } from './npmInstalledCliBuild';
import {
  resolveAuthoritativeRuntimeAuthority,
  type AuthoritativePackagedRuntimeProjectRoot,
  type RuntimeAuthorityParams,
} from './authoritativeRuntimeRoot';
export {
  isExecutingFirstPartySourceRuntime,
  resolveAuthoritativePackagedRuntimeProjectRoot,
  type AuthoritativePackagedRuntimeProjectRoot,
  type RuntimeAuthorityParams,
} from './authoritativeRuntimeRoot';
import { isRunnerSnapshotRuntimeRoot } from '@/packagedRuntime/resolveRuntimeEntrypointArgv';
export {
  resolveExecutingPackagedRuntimeTree,
  resolvePackagedRuntimeEntrypoint,
  resolvePackagedRuntimeProjectRoots,
  type PackagedRuntimeTree,
} from './resolvePackagedRuntimeEntrypointCore';

export type AuthoritativePackagedRuntimeCustody = Readonly<{
  root: string;
  packagedRuntime: BundledPackagedRuntimeCustodyV1;
  provenance: Extract<
    AuthoritativePackagedRuntimeProjectRoot['provenance'],
    `packaged-${string}`
  >;
}>;

/**
 * Resolve first-party packaged custody to either the exact executing runner
 * snapshot, Stack daemon artifact, or immutable managed version root. A
 * retained version is resolved within the store that owns the executing root.
 */
export function resolveAuthoritativePackagedRuntimeCustody(
  params: RuntimeAuthorityParams & Readonly<{ retainedVersionRootId?: string }> = {},
): AuthoritativePackagedRuntimeCustody | null {
  const authority = resolveAuthoritativeRuntimeAuthority(params);
  if (authority && isRunnerSnapshotRuntimeRoot(authority.runtimeRoot)) {
    const snapshotRoot = realpathSync(authority.runtimeRoot);
    return Object.freeze({
      root: snapshotRoot,
      packagedRuntime: Object.freeze({
        kind: 'pinned_runner_snapshot',
        snapshotId: basename(snapshotRoot),
      }),
      provenance: 'packaged-snapshot',
    });
  }
  if (
    !authority
    || authority.provenance === 'source-module'
    || authority.provenance === 'source-snapshot'
  ) return null;

  // Stack snapshots link `cli` to the producer's immutable daemon artifact.
  // Resolve that link before identifying custody so native and Node launches,
  // and snapshots sharing an artifact, retain the same bundled-plugin identity.
  // The producer manifest binds the exact payload and artifact id; a directory
  // name alone cannot establish custody. Managed installs retain marker checks.
  try {
    const root = realpathSync(authority.runtimeRoot);
    const artifactDir = dirname(root);
    if (
      basename(root) === 'payload'
      && basename(dirname(artifactDir)) === 'daemon'
      && basename(dirname(dirname(artifactDir))) === 'artifacts'
    ) {
      const manifest: unknown = JSON.parse(readFileSync(join(artifactDir, 'manifest.json'), 'utf8'));
      if (
        manifest && typeof manifest === 'object' && !Array.isArray(manifest)
        && 'version' in manifest && manifest.version === 1
        && 'component' in manifest && manifest.component === 'daemon'
        && 'payloadDir' in manifest && manifest.payloadDir === 'payload'
        && 'artifactFingerprint' in manifest && manifest.artifactFingerprint === basename(artifactDir)
      ) {
        return Object.freeze({
          root,
          packagedRuntime: Object.freeze({
            kind: 'pinned_runner_snapshot',
            snapshotId: manifest.artifactFingerprint,
          }),
          provenance: authority.provenance,
        });
      }
    }
  } catch {
    // Unavailable or unbound artifacts still fail through the typed identity
    // owner below; never substitute another installed channel's runtime.
  }

  const { retainedVersionRootId } = params;
  if (retainedVersionRootId !== undefined) assertValidFirstPartyVersionId(retainedVersionRootId);
  const memberVersion = resolveAgentIsolationMemberCliVersionRoot(authority.runtimeRoot, retainedVersionRootId);
  if (memberVersion) return Object.freeze({
    root: memberVersion.root,
    packagedRuntime: Object.freeze({ kind: 'cli_version_root', versionRootId: memberVersion.versionRootId }),
    provenance: authority.provenance,
  });

  const processEnv = params.processEnv ?? process.env;
  // A copied/hardlinked managed shim proves its installation home. A loaded
  // immutable module can outlive channel/version pointer changes, so validate
  // every ring there through the same identity owner as the configured home.
  const argv = params.argv ?? process.argv;
  // So does the installed executable itself (`<home>/<component>/versions/<id>/happier`, or under `current`): a
  // server-wide home such as `/opt/happier` is named only in its service's environment, not in a terminal's.
  const installHomes = [...new Set([params.currentExecPath ?? process.execPath, argv[0] ?? ''])].flatMap((execPath) => {
    const shimHome = resolveInstalledCliRuntimeLayout(execPath, processEnv)?.happyHomeDir;
    if (shimHome) return [shimHome];
    const root = dirname(execPath);
    if (basename(dirname(root)) === 'versions') return [dirname(dirname(dirname(root)))];
    return basename(root) === 'current' ? [dirname(dirname(root))] : [];
  });
  const installEnvs = [
    ...installHomes.map((home) => ({ ...processEnv, [FIRST_PARTY_INSTALL_HOME_ENV_KEY]: home })),
    processEnv,
  ];
  const layouts = installEnvs.flatMap((env) => PUBLIC_RELEASE_RING_IDS.map((channel) => (
    resolveFirstPartyInstallLayout({ componentId: 'happier-cli', channel, processEnv: env })
  )));
  let outsideLayoutError: FirstPartyVersionRootIdentityError | null = null;
  for (const layout of layouts) {
    let executingVersion;
    try {
      executingVersion = resolveFirstPartyVersionRootIdentity({
        layout,
        runtimeRoot: authority.runtimeRoot,
      });
    } catch (error) {
      if (
        error instanceof FirstPartyVersionRootIdentityError
        && error.code === 'FIRST_PARTY_VERSION_ROOT_OUTSIDE_LAYOUT'
      ) {
        outsideLayoutError = error;
        continue;
      }
      throw error;
    }
    const identity = retainedVersionRootId !== undefined && retainedVersionRootId !== executingVersion.versionRootId
      ? resolveFirstPartyVersionRootIdentity({ layout, runtimeRoot: join(layout.versionsDir, retainedVersionRootId) })
      : executingVersion;
    return Object.freeze({
      root: identity.root,
      packagedRuntime: Object.freeze({ kind: 'cli_version_root', versionRootId: identity.versionRootId }),
      provenance: authority.provenance,
    });
  }
  // Whoever installs with npm chose that package, so the build it carries is its version.
  const npmBuildId = readNpmInstalledCliBuildId(authority.runtimeRoot);
  if (npmBuildId !== null) {
    if (retainedVersionRootId !== undefined && retainedVersionRootId !== npmBuildId) {
      throw new FirstPartyVersionRootIdentityError(
        'FIRST_PARTY_VERSION_ROOT_UNAVAILABLE',
        authority.runtimeRoot,
        'Happier was updated with npm while this Session was running. Restart the Session to use the new version.',
      );
    }
    return Object.freeze({
      root: realpathSync(authority.runtimeRoot),
      packagedRuntime: Object.freeze({ kind: 'cli_version_root', versionRootId: npmBuildId }),
      provenance: authority.provenance,
    });
  }
  throw outsideLayoutError ?? new FirstPartyVersionRootIdentityError(
    'FIRST_PARTY_VERSION_ROOT_OUTSIDE_LAYOUT',
    authority.runtimeRoot,
    'The packaged CLI runtime root is outside every managed install layout',
  );
}
