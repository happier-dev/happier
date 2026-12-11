import { existsSync } from 'node:fs';
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  unlink,
  writeFile,
} from 'node:fs/promises';
import {
  dirname,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';

import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
import { realpathNearestExistingAncestor } from '@/utils/path/physicalAncestorPath';

/**
 * The authoring bundler is the owner of this small transition record. It is
 * kept in the generated runtime directory so a descriptor
 * build can remove only executable files emitted by the preceding bundle.
 */
export const PLUGIN_DAEMON_OUTPUT_MANIFEST_RELATIVE_PATH =
  '.happier-plugin-build/.happier-daemon-outputs.json';

// Read and retire ownership written before runtime outputs moved out of author source.
const LEGACY_PLUGIN_DAEMON_OUTPUT_MANIFEST_RELATIVE_PATH =
  '.happier-plugin/.happier-daemon-outputs.json';
const OUTPUT_MANIFEST_PATHS = [
  PLUGIN_DAEMON_OUTPUT_MANIFEST_RELATIVE_PATH,
  LEGACY_PLUGIN_DAEMON_OUTPUT_MANIFEST_RELATIVE_PATH,
] as const;

const PLUGIN_DAEMON_OUTPUT_MANIFEST_VERSION = 1;

type PluginDaemonOutputManifest = Readonly<{
  version: 1;
  outputs: readonly string[];
}>;

/** Check a project-relative path without following a symlinked project child. */
async function assertContainedNoFollowPath(params: Readonly<{
  projectRoot: string;
  targetPath: string;
  label: string;
  physicalProjectRoot?: string;
  verifiedDirs?: Set<string>;
}>): Promise<void> {
  const projectRoot = resolve(params.projectRoot);
  const targetPath = resolve(params.targetPath);
  if (!isCanonicalAbsolutePathInsideRoot(projectRoot, targetPath)) {
    throw new Error(`${params.label} escaped its project root`);
  }

  const physicalProjectRoot = params.physicalProjectRoot ?? await realpath(projectRoot);
  const parentVerified = params.verifiedDirs !== undefined && params.verifiedDirs.has(dirname(targetPath));
  if (!parentVerified) {
    const physicalAncestor = await realpathNearestExistingAncestor(targetPath);
    if (!isCanonicalAbsolutePathInsideRoot(physicalProjectRoot, physicalAncestor)) {
      throw new Error(`${params.label} resolves outside the physical plugin root`);
    }
  }

  const relativeTargetPath = relative(projectRoot, targetPath);
  const segments = relativeTargetPath ? relativeTargetPath.split(sep) : [];
  let currentPath = projectRoot;
  for (let i = 0; i < segments.length; i += 1) {
    currentPath = join(currentPath, segments[i]!);
    if (i < segments.length - 1 && params.verifiedDirs?.has(currentPath)) {
      continue;
    }
    try {
      const stats = await lstat(currentPath);
      if (stats.isSymbolicLink()) {
        throw new Error(`${params.label} contains a symbolic link`);
      }
      if (stats.isDirectory()) {
        params.verifiedDirs?.add(currentPath);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') break;
      throw error;
    }
  }
}

function normalizeOutputRelativePath(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error('Plugin daemon output manifest contains a non-string output path');
  }
  const normalized = value.replaceAll('\\', '/');
  const segments = normalized.split('/');
  if (
    !normalized
    || normalized.startsWith('/')
    || /^[A-Za-z]:\//u.test(normalized)
    || segments.some((segment) => !segment || segment === '.' || segment === '..')
  ) {
    throw new Error(`Plugin daemon output manifest contains a non-portable output path: '${value}'`);
  }
  const normalizedMarkerPath = process.platform === 'win32'
    ? normalized.toLowerCase()
    : normalized;
  if (OUTPUT_MANIFEST_PATHS.some(path => normalizedMarkerPath === (
    process.platform === 'win32' ? path.toLowerCase() : path
  ))) {
    throw new Error('Plugin daemon output manifest cannot claim its own path');
  }
  return normalized;
}

function normalizeOutputPaths(values: unknown): readonly string[] {
  if (!Array.isArray(values)) {
    throw new Error('Plugin daemon output manifest outputs must be an array');
  }
  const outputs = [...new Set(values.map(normalizeOutputRelativePath))];
  outputs.sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
  return Object.freeze(outputs);
}

function manifestPath(projectRoot: string, relativePath: string = PLUGIN_DAEMON_OUTPUT_MANIFEST_RELATIVE_PATH): string {
  return join(projectRoot, ...relativePath.split('/'));
}

function parseManifest(raw: string): PluginDaemonOutputManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Plugin daemon output manifest is not valid JSON');
  }
  if (
    typeof parsed !== 'object'
    || parsed === null
    || Array.isArray(parsed)
    || (parsed as Readonly<Record<string, unknown>>).version !== PLUGIN_DAEMON_OUTPUT_MANIFEST_VERSION
  ) {
    throw new Error('Plugin daemon output manifest has an unsupported version');
  }
  return Object.freeze({
    version: 1,
    outputs: normalizeOutputPaths((parsed as Readonly<Record<string, unknown>>).outputs),
  });
}

/** Read the prior bundle's owned outputs. Missing ownership is valid. */
export async function readPluginDaemonOutputManifest(
  projectRootInput: string,
): Promise<PluginDaemonOutputManifest | null> {
  const manifests = await Promise.all(OUTPUT_MANIFEST_PATHS.map(path => readOutputManifest(projectRootInput, path)));
  const present = manifests.filter(manifest => manifest !== null);
  return present.length ? { version: 1, outputs: normalizeOutputPaths(present.flatMap(manifest => manifest.outputs)) } : null;
}

async function readOutputManifest(projectRootInput: string, relativePath: string): Promise<PluginDaemonOutputManifest | null> {
  const projectRoot = resolve(projectRootInput);
  const outputManifestPath = manifestPath(projectRoot, relativePath);
  await assertContainedNoFollowPath({
    projectRoot,
    targetPath: outputManifestPath,
    label: 'Plugin daemon output manifest',
  });
  try {
    return parseManifest(await readFile(outputManifestPath, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null;
    throw error;
  }
}

/** Persist the exact output set produced by one executable authoring bundle. */
export async function writePluginDaemonOutputManifest(params: Readonly<{
  projectRoot: string;
  outputRelativePaths: readonly string[];
}>): Promise<void> {
  const projectRoot = resolve(params.projectRoot);
  const outputs = normalizeOutputPaths(params.outputRelativePaths);
  const outputManifestPath = manifestPath(projectRoot);
  await assertContainedNoFollowPath({
    projectRoot,
    targetPath: outputManifestPath,
    label: 'Plugin daemon output manifest',
  });
  await mkdir(dirname(outputManifestPath), { recursive: true });
  await assertContainedNoFollowPath({
    projectRoot,
    targetPath: outputManifestPath,
    label: 'Plugin daemon output manifest',
  });
  const contents = `${JSON.stringify({ version: PLUGIN_DAEMON_OUTPUT_MANIFEST_VERSION, outputs }, null, 2)}\n`;
  // An unchanged ownership record keeps its bytes and mtime: callers republish only real changes.
  const current = await readFile(outputManifestPath, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (current === contents) return;
  await writeFile(outputManifestPath, contents, 'utf8');
}

/**
 * Remove only the files claimed by the prior bundle, then retire the claim.
 * Unknown files are intentionally left alone: descriptor source may own other
 * JavaScript under dist and cannot be inferred from a package files glob.
 *
 * `retainOutputs` names the outputs the caller is about to republish: they stay
 * in place (the caller rewrites only changed bytes) and the current ownership
 * record is left for `writePluginDaemonOutputManifest` to update. The legacy
 * record is always retired.
 */
export async function cleanupPluginDaemonOutputManifest(
  projectRootInput: string,
  options: Readonly<{ retainOutputs?: readonly string[] }> = {},
): Promise<void> {
  const retained = options.retainOutputs === undefined ? undefined : new Set(normalizeOutputPaths(options.retainOutputs));
  for (const path of OUTPUT_MANIFEST_PATHS) await cleanupOutputManifest(projectRootInput, path, retained);
}

async function cleanupOutputManifest(
  projectRootInput: string,
  relativePath: string,
  retained: ReadonlySet<string> | undefined,
): Promise<void> {
  const projectRoot = resolve(projectRootInput);
  // No marker means no owned executable output to retire. Check that cheap
  // lexical path first so callers that have not created a project tree yet do
  // not turn the absence of ownership into a filesystem error.
  if (!existsSync(manifestPath(projectRoot, relativePath))) return;
  const physicalProjectRoot = await realpath(projectRoot);
  const manifest = await readOutputManifest(projectRoot, relativePath);
  if (!manifest) return;

  const outputManifestPath = manifestPath(projectRoot, relativePath);
  await assertContainedNoFollowPath({
    projectRoot,
    targetPath: outputManifestPath,
    label: 'Plugin daemon output manifest',
    physicalProjectRoot,
  });

  const verifiedDirs = new Set<string>([projectRoot]);
  const candidateOutputs = manifest.outputs.filter((outputRelativePath) => !retained?.has(outputRelativePath));
  // Verify each unique parent directory chain once before checking leaf files in parallel
  // so concurrent file checks do not repeat identical ancestor lstat/realpath walks.
  const uniqueParentDirs = new Set<string>();
  for (const outputRelativePath of candidateOutputs) {
    const parentDir = dirname(resolve(projectRoot, ...outputRelativePath.split('/')));
    if (parentDir !== projectRoot) uniqueParentDirs.add(parentDir);
  }
  const sortedParentDirs = [...uniqueParentDirs].sort((left, right) => left.length - right.length);
  for (const parentDir of sortedParentDirs) {
    await assertContainedNoFollowPath({
      projectRoot,
      targetPath: parentDir,
      label: `Plugin daemon output manifest directory '${relative(projectRoot, parentDir)}'`,
      physicalProjectRoot,
      verifiedDirs,
    });
  }
  const checkedOutputs = await Promise.all(candidateOutputs.map(async (outputRelativePath) => {
    const outputPath = resolve(projectRoot, ...outputRelativePath.split('/'));
    await assertContainedNoFollowPath({
      projectRoot,
      targetPath: outputPath,
      label: `Plugin daemon output manifest path '${outputRelativePath}'`,
      physicalProjectRoot,
      verifiedDirs,
    });
    try {
      const outputStat = await lstat(outputPath);
      if (outputStat.isSymbolicLink() || !outputStat.isFile()) {
        throw new Error(`Plugin daemon output manifest path is not a regular file: '${outputRelativePath}'`);
      }
      if (!isCanonicalAbsolutePathInsideRoot(physicalProjectRoot, await realpath(outputPath))) {
        throw new Error(`Plugin daemon output manifest path escaped its physical project root: '${outputRelativePath}'`);
      }
      return outputPath;
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null;
      throw error;
    }
  }));
  const removableOutputPaths = checkedOutputs.filter((path): path is string => path !== null);

  await Promise.all(removableOutputPaths.map(async (outputPath) => {
    try {
      await unlink(outputPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error;
    }
  }));
  if (retained && relativePath === PLUGIN_DAEMON_OUTPUT_MANIFEST_RELATIVE_PATH) return;
  await unlink(outputManifestPath);
}

export function isPluginDaemonOutputManifestPath(relativePath: string): boolean {
  return OUTPUT_MANIFEST_PATHS.some(path => path === relativePath.replaceAll('\\', '/'));
}
