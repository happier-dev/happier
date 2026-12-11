import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import cliDistBuildManifest from '@happier-dev/cli-common/cliDistBuildManifest';

import { isEmbeddedBunBundlePath } from '@/packagedRuntime/js/isEmbeddedBunBundlePath';
import { resolveRunnerSnapshotRuntimeRootFromPath } from '@/packagedRuntime/resolveRuntimeEntrypointArgv';
import { resolveExecutingPackagedRuntimeTree } from '@/packagedRuntime/resolvePackagedRuntimeEntrypoint';

export type RunningCliRuntimeIdentity = Readonly<{
  entrypoint: string | null;
  tree: 'dist' | 'package-dist' | 'runner-snapshot' | 'source' | null;
  builtAt: string | null;
  manifestVerified: boolean;
}>;

export type ResolveRunningCliRuntimeIdentityOptions = Readonly<{
  /**
   * When false, resolves only the entrypoint path and tree without hashing the dist closure.
   * Callers that only read `.entrypoint` (such as doctor runtime diagnostics) avoid multi-second
   * startup work while preserving identical path resolution.
   */
  verifyManifest?: boolean;
}>;

const UNKNOWN_RUNTIME_IDENTITY: RunningCliRuntimeIdentity = {
  entrypoint: null,
  tree: null,
  builtAt: null,
  manifestVerified: false,
};

function collectOutputModuleFiles(rootDir: string): string[] {
  const files: string[] = [];
  const directories = [rootDir];
  for (const directoryPath of directories) {
    let entries;
    try {
      entries = readdirSync(directoryPath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const entryPath = join(directoryPath, entry.name);
      if (entry.isDirectory()) {
        directories.push(entryPath);
      } else if (entry.isFile() && /\.(?:cjs|js|mjs)$/i.test(entry.name)) {
        files.push(entryPath);
      }
    }
  }
  return files;
}

/**
 * Cryptographically verifies a manifest-backed dist tree against its recorded SHA-256
 * closure fingerprint without re-lexing every `.mjs`/`.cjs`/`.js` file's import graph.
 *
 * `buildCliDistManifest` computes the recorded fingerprint over the sorted closure's
 * `(relativePath, byteLength, bytes)` tuples only after proving the import closure is
 * complete. Re-computing the exact same SHA-256 over the physical dist files proves
 * byte-for-byte integrity in a single pass (~40x faster than JS lexing), falling back
 * to `readCliDistBuildManifest` only when external workspace runtime files could explain
 * a file-count difference.
 */
function verifyCliDistBuildManifestFast(
  entrypoint: string,
): Readonly<{ ok: boolean; builtAt: string | null }> {
  const normalizedEntrypoint = String(entrypoint ?? '').trim();
  if (!normalizedEntrypoint || !existsSync(normalizedEntrypoint)) {
    return { ok: false, builtAt: null };
  }
  const resolvedEntrypoint = resolve(normalizedEntrypoint);
  try {
    if (readFileSync(resolvedEntrypoint, 'utf8').trim().length === 0) {
      return { ok: false, builtAt: null };
    }
  } catch {
    return { ok: false, builtAt: null };
  }

  const outputDir = dirname(resolvedEntrypoint);
  const manifestPath = join(outputDir, cliDistBuildManifest.CLI_DIST_BUILD_MANIFEST);
  if (!existsSync(manifestPath)) {
    return { ok: false, builtAt: null };
  }

  let manifest: Record<string, unknown>;
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, builtAt: null };
    }
    manifest = parsed as Record<string, unknown>;
  } catch {
    return { ok: false, builtAt: null };
  }

  const recordedFingerprint = String(manifest.fingerprint ?? '').trim().toLowerCase();
  if (!/^[a-f0-9]{16}$/.test(recordedFingerprint)) return { ok: false, builtAt: null };
  if (String(manifest.toolVersion ?? '').trim() !== cliDistBuildManifest.CLI_DIST_BUILD_MANIFEST_TOOL_VERSION) {
    return { ok: false, builtAt: null };
  }
  const recordedInputFingerprint = String(manifest.inputFingerprint ?? '').trim().toLowerCase();
  if (recordedInputFingerprint && !/^[a-f0-9]{64}$/.test(recordedInputFingerprint)) {
    return { ok: false, builtAt: null };
  }
  const recordedWorkspaceRuntimeIdentity = String(manifest.workspaceRuntimeIdentity ?? '').trim().toLowerCase();
  if (recordedWorkspaceRuntimeIdentity && !/^[a-f0-9]{64}$/.test(recordedWorkspaceRuntimeIdentity)) {
    return { ok: false, builtAt: null };
  }
  const recordedWorkspaceRuntimePackages = manifest.workspaceRuntimePackages;
  if (
    recordedWorkspaceRuntimePackages !== undefined
    && (
      !recordedWorkspaceRuntimeIdentity
      || !Array.isArray(recordedWorkspaceRuntimePackages)
      || recordedWorkspaceRuntimePackages.length === 0
      || new Set(recordedWorkspaceRuntimePackages).size !== recordedWorkspaceRuntimePackages.length
      || recordedWorkspaceRuntimePackages.some(
        (packageName) => typeof packageName !== 'string' || !/^@happier-dev\/[a-z0-9][a-z0-9._-]*$/.test(packageName),
      )
    )
  ) {
    return { ok: false, builtAt: null };
  }
  const recordedFileCount = Number(manifest.fileCount);
  if (!Number.isInteger(recordedFileCount) || recordedFileCount <= 0) {
    return { ok: false, builtAt: null };
  }

  const files = collectOutputModuleFiles(outputDir).sort();
  if (files.length === recordedFileCount && files.includes(resolvedEntrypoint)) {
    const hash = createHash('sha256');
    try {
      for (const filePath of files) {
        const bytes = readFileSync(filePath);
        hash.update(relative(outputDir, filePath).replace(/\\/g, '/'));
        hash.update('\0');
        hash.update(String(bytes.byteLength));
        hash.update('\0');
        hash.update(bytes);
        hash.update('\0');
      }
    } catch {
      return { ok: false, builtAt: null };
    }
    const observedFingerprint = hash.digest('hex').slice(0, 16);
    if (observedFingerprint === recordedFingerprint) {
      return { ok: true, builtAt: String(manifest.builtAt ?? '').trim() || null };
    }
    return { ok: false, builtAt: null };
  }

  if (recordedWorkspaceRuntimePackages !== undefined) {
    const integrity = cliDistBuildManifest.readCliDistBuildManifest(entrypoint);
    return {
      ok: integrity.ok,
      builtAt: integrity.ok ? String(integrity.manifest?.builtAt ?? '').trim() || null : null,
    };
  }
  return { ok: false, builtAt: null };
}

function describeRuntimeEntrypoint(
  entrypoint: string,
  tree: NonNullable<RunningCliRuntimeIdentity['tree']>,
  options?: ResolveRunningCliRuntimeIdentityOptions,
): RunningCliRuntimeIdentity {
  if (options?.verifyManifest === false) {
    return {
      entrypoint,
      tree,
      builtAt: null,
      manifestVerified: false,
    };
  }
  // Verified, not merely recorded: this runs once per daemon start (a source/tsx runtime
  // returns before reaching here), and a claim about which bytes are running is worth the
  // SHA-256 verification pass. `manifestVerified: false` means exactly that the dist bytes
  // did not check out against their recorded identity — or that none was recorded, as on a
  // managed install.
  const integrity = verifyCliDistBuildManifestFast(entrypoint);
  return {
    entrypoint,
    tree,
    builtAt: integrity.builtAt,
    manifestVerified: integrity.ok,
  };
}

/**
 * Which CLI bundle this process is actually executing.
 *
 * Derived from `import.meta.url` rather than `process.argv`, because `bin/happier.mjs`
 * rewrites argv to the wrapper path before importing the runtime — the same erasure that
 * let a superseded bundle run unnoticed. Reported so an operator and an automated QA lane
 * can tell current bytes from a bundle left behind by an earlier package build.
 */
export function resolveRunningCliRuntimeIdentity(
  moduleUrl: string = import.meta.url,
  options?: ResolveRunningCliRuntimeIdentityOptions,
): RunningCliRuntimeIdentity {
  let modulePath: string;
  try {
    modulePath = fileURLToPath(moduleUrl);
  } catch {
    return UNKNOWN_RUNTIME_IDENTITY;
  }
  if (!modulePath || isEmbeddedBunBundlePath(modulePath)) {
    return UNKNOWN_RUNTIME_IDENTITY;
  }

  const snapshotRoot = resolveRunnerSnapshotRuntimeRootFromPath(modulePath);
  if (snapshotRoot) {
    const normalizedModulePath = modulePath.replaceAll('\\', '/');
    const snapshotTree = normalizedModulePath.slice(snapshotRoot.length + 1).split('/')[0];
    const entrypoint = snapshotTree === 'package-dist' || snapshotTree === 'dist'
      ? join(snapshotRoot, snapshotTree, 'index.mjs')
      : join(snapshotRoot, 'index.mjs');
    return describeRuntimeEntrypoint(entrypoint, 'runner-snapshot', options);
  }

  const packagedRuntime = resolveExecutingPackagedRuntimeTree(moduleUrl);
  if (packagedRuntime) {
    return describeRuntimeEntrypoint(
      join(packagedRuntime.root, packagedRuntime.tree, 'index.mjs'),
      packagedRuntime.tree,
      options,
    );
  }

  const sourceMarker = `${'/'}src${'/'}`;
  const normalizedModulePath = modulePath.replaceAll('\\', '/');
  const sourceIndex = normalizedModulePath.lastIndexOf(sourceMarker);
  if (sourceIndex >= 0) {
    // A source runtime is entered through `src/index.mjs` when one exists: a Stack source
    // bundle emits it, and a Stack source tree writes it as the launcher that registers the
    // source runtime and imports `src/index.ts`. Both select that path as the daemon entry.
    // Only a bare checkout run through tsx enters `src/index.ts` directly.
    const sourceDir = join(normalizedModulePath.slice(0, sourceIndex), 'src');
    const launcher = join(sourceDir, 'index.mjs');
    return {
      entrypoint: existsSync(launcher) ? launcher : join(sourceDir, 'index.ts'),
      tree: 'source',
      builtAt: null,
      manifestVerified: false,
    };
  }

  return UNKNOWN_RUNTIME_IDENTITY;
}
