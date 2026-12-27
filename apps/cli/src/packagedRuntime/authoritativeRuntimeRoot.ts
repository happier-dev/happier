import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { projectPathFromModuleUrl } from '@/projectPath';
import { isEmbeddedBunBundlePath } from '@/packagedRuntime/js/isEmbeddedBunBundlePath';
import { defaultCanImportFirstPartyPluginSource } from './firstPartySourceRuntime';
import {
  resolveRunnerSnapshotBackingRuntimeRootFromPath,
  resolveRunnerSnapshotRuntimeRootFromPath,
  resolveRuntimeRootsFromLaunchedProcess,
} from '@/packagedRuntime/resolveRuntimeEntrypointArgv';

function normalizePathLike(pathLike: string): string {
  return String(pathLike ?? '').trim().replaceAll('\\', '/');
}

function normalizeRootForEquality(root: string): string {
  const normalized = normalizePathLike(root).replace(/\/+$/u, '');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export type AuthoritativePackagedRuntimeProjectRoot = Readonly<{
  root: string;
  provenance:
    | 'source-module'
    | 'source-snapshot'
    | 'packaged-module'
    | 'packaged-snapshot'
    | 'packaged-launch'
    | 'packaged-shim';
}>;

export type AuthoritativeRuntimeAuthority = Readonly<{
  projectRoot: string;
  runtimeRoot: string;
  provenance: AuthoritativePackagedRuntimeProjectRoot['provenance'];
}>;

export type RuntimeAuthorityParams = Readonly<{
  moduleUrl?: string;
  argv?: readonly string[];
  currentExecPath?: string;
  processEnv?: NodeJS.ProcessEnv;
}>;

// The daemon artifact manifest identifies the executing payload and its
// separately published support artifact.
export function readStackDaemonArtifact(physicalPayloadRoot: string): Readonly<{
  artifactsDir: string;
  artifactFingerprint: string;
  supportArtifactFingerprint: string | null;
}> | null {
  const artifactDir = dirname(physicalPayloadRoot);
  const componentDir = dirname(artifactDir);
  const artifactsDir = dirname(componentDir);
  if (
    basename(physicalPayloadRoot) !== 'payload'
    || basename(componentDir) !== 'daemon'
    || basename(artifactsDir) !== 'artifacts'
  ) return null;

  try {
    const manifest: unknown = JSON.parse(readFileSync(join(artifactDir, 'manifest.json'), 'utf8'));
    if (
      !manifest || typeof manifest !== 'object' || Array.isArray(manifest)
      || !('version' in manifest) || manifest.version !== 1
      || !('component' in manifest) || manifest.component !== 'daemon'
      || !('payloadDir' in manifest) || manifest.payloadDir !== 'payload'
      || !('artifactFingerprint' in manifest) || manifest.artifactFingerprint !== basename(artifactDir)
    ) return null;
    return {
      artifactsDir,
      artifactFingerprint: manifest.artifactFingerprint,
      supportArtifactFingerprint: 'daemonSupportArtifactFingerprint' in manifest
        && typeof manifest.daemonSupportArtifactFingerprint === 'string'
        ? manifest.daemonSupportArtifactFingerprint
        : null,
    };
  } catch {
    return null;
  }
}

function isExplicitStackSourceRoot(
  root: string,
  processEnv: NodeJS.ProcessEnv,
): boolean {
  const configuredRoot = String(processEnv.HAPPIER_STACK_CLI_ROOT_DIR ?? '').trim();
  if (!configuredRoot) return false;
  if (normalizeRootForEquality(configuredRoot) !== normalizeRootForEquality(root)) {
    return false;
  }
  try {
    const physicalRoot = realpathSync(root);
    const physicalConfiguredRoot = realpathSync(configuredRoot);
    const sourceDir = realpathSync(join(physicalRoot, 'src'));
    const packageJsonPath = realpathSync(join(physicalRoot, 'package.json'));
    const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { name?: unknown };
    return normalizeRootForEquality(physicalConfiguredRoot) === normalizeRootForEquality(physicalRoot)
      && normalizeRootForEquality(dirname(sourceDir)) === normalizeRootForEquality(physicalRoot)
      && statSync(sourceDir).isDirectory()
      && normalizeRootForEquality(dirname(packageJsonPath)) === normalizeRootForEquality(physicalRoot)
      && statSync(packageJsonPath).isFile()
      && packageJson.name === '@happier-dev/cli';
  } catch {
    return false;
  }
}

function resolveRunnerSnapshotRuntimeAuthority(
  snapshotRoot: string,
  processEnv: NodeJS.ProcessEnv,
): AuthoritativeRuntimeAuthority | null {
  const backingRoot = resolveRunnerSnapshotBackingRuntimeRootFromPath(snapshotRoot);
  if (!backingRoot) return null;
  const isSourceSnapshot = isExplicitStackSourceRoot(backingRoot, processEnv);
  // Packaged snapshots carry their own manifest and dependency closure. Their
  // parent can be a daemon home with no package at all; only an explicitly
  // proven source snapshot uses its backing checkout for authoring packages.
  return {
    projectRoot: isSourceSnapshot ? backingRoot : snapshotRoot,
    runtimeRoot: snapshotRoot,
    provenance: isSourceSnapshot ? 'source-snapshot' : 'packaged-snapshot',
  };
}

function resolveModuleRuntimeAuthority(
  moduleUrl: string,
  processEnv: NodeJS.ProcessEnv,
): AuthoritativeRuntimeAuthority | null {
  try {
    const modulePath = normalizePathLike(fileURLToPath(moduleUrl));
    if (isEmbeddedBunBundlePath(modulePath)) {
      return null;
    }
    const snapshotRoot = resolveRunnerSnapshotRuntimeRootFromPath(modulePath);
    if (snapshotRoot) {
      return resolveRunnerSnapshotRuntimeAuthority(snapshotRoot, processEnv);
    }

    const moduleProjectRoot = projectPathFromModuleUrl(moduleUrl);
    const normalizedModuleProjectRoot = normalizePathLike(moduleProjectRoot).replace(/\/+$/u, '');
    const moduleTree = modulePath.startsWith(`${normalizedModuleProjectRoot}/`)
      ? modulePath.slice(normalizedModuleProjectRoot.length + 1).split('/')[0]
      : null;
    if (moduleTree === 'src') {
      return {
        projectRoot: moduleProjectRoot,
        runtimeRoot: moduleProjectRoot,
        provenance: 'source-module',
      };
    }
    // `.dist.hstack-backup` is the stack PM's rename-aside layout for `dist`
    // while a rebuild is in flight, and `bin/_resolveRuntimeEntrypoint.mjs`
    // boots it as a supported runtime tree. A module executing from it must
    // classify its owning checkout exactly like `dist`; leaving it
    // unrecognized makes the plugin-authoring toolchain fail closed with an
    // unavailable runtime root even though the checkout is right there.
    // `package-dist` is the copy `build` makes for the npm package. In a checkout
    // it has no plugins of its own beside it, so it is source there as well; the
    // npm package and an installed version carry no `src`.
    if (moduleTree === 'dist' || moduleTree === '.dist.hstack-backup' || moduleTree === 'package-dist') {
      return {
        projectRoot: moduleProjectRoot,
        runtimeRoot: moduleProjectRoot,
        provenance: existsSync(join(moduleProjectRoot, 'src'))
          ? 'source-module'
          : 'packaged-module',
      };
    }
  } catch {
    // Runtime process evidence remains available below.
  }
  return null;
}

export function resolveAuthoritativeRuntimeAuthority(
  params: RuntimeAuthorityParams = {},
): AuthoritativeRuntimeAuthority | null {
  const processEnv = params.processEnv ?? process.env;
  const moduleAuthority = resolveModuleRuntimeAuthority(params.moduleUrl ?? import.meta.url, processEnv);
  if (moduleAuthority) {
    return moduleAuthority;
  }

  const argv = params.argv ?? process.argv;
  const launchedRoot = resolveRuntimeRootsFromLaunchedProcess({
    argv,
    currentExecPath: params.currentExecPath ?? process.execPath,
  })[0];
  if (launchedRoot) {
    const snapshotAuthority = resolveRunnerSnapshotRuntimeAuthority(launchedRoot, processEnv);
    if (snapshotAuthority) return snapshotAuthority;
    return {
      projectRoot: launchedRoot,
      runtimeRoot: launchedRoot,
      provenance: 'packaged-launch',
    };
  }

  return null;
}

export function resolveAuthoritativePackagedRuntimeProjectRoot(
  params: RuntimeAuthorityParams = {},
): AuthoritativePackagedRuntimeProjectRoot | null {
  const authority = resolveAuthoritativeRuntimeAuthority(params);
  return authority
    ? Object.freeze({ root: authority.projectRoot, provenance: authority.provenance })
    : null;
}

/** A compiled source runtime retains the source role, but never imports moving TS.
 * The executing src module and its CLI package establish the root even when a
 * remote Stack command disables the ambient CLI root hint.
 */
export function isExecutingFirstPartySourceRuntime(moduleUrl: string): boolean {
  const runtime = resolveAuthoritativePackagedRuntimeProjectRoot({ moduleUrl });
  if (runtime?.provenance !== 'source-module') return false;
  if (defaultCanImportFirstPartyPluginSource()) return true;
  const modulePath = normalizeRootForEquality(fileURLToPath(moduleUrl));
  if (!modulePath.startsWith(`${normalizeRootForEquality(runtime.root)}/src/`)) return false;
  try {
    const manifest: unknown = JSON.parse(readFileSync(join(runtime.root, 'package.json'), 'utf8'));
    return !!manifest && typeof manifest === 'object' && 'name' in manifest && manifest.name === '@happier-dev/cli';
  } catch {
    return false;
  }
}
