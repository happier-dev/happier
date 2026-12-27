import { chmod, copyFile, cp, lstat, mkdir, readFile, readdir, readlink, realpath, rm, stat, symlink, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readCachedFileDigest } from '../../apps/stack/scripts/utils/fs/cached_file_digest.mjs';
import { createHash } from 'node:crypto';
import { readDependencyPublicationState, resolveDependencyInstallRoot, resolveDependencyRefreshMarkerPath, temporaryDependencyViewMarker, waitForDependencyRefresh } from '../../apps/stack/scripts/utils/proc/dependency_refresh.mjs';
import { readCurrentDependencyGeneration, resolveDependencyGenerationContainer } from '../../apps/stack/scripts/utils/proc/dependency_generations.mjs';
import { buildInputDependencyIdentityMatches } from '../../packages/cli-common/sourceRuntimeDependencies.mjs';
import cliDistBuildManifest from '../../packages/cli-common/cliDistBuildManifest.cjs';
import { packageNameOfSpecifier, readWorkspacePackages } from '../../packages/cli-common/sourceRuntimeEntries.mjs';
export { buildInputDependencyIdentityMatches } from '../../packages/cli-common/sourceRuntimeDependencies.mjs';

export async function readBuildInputDependencies({ sourceDir, env = process.env, component, verifyInstalledModules }) {
  return await readDependencyPublicationState({ installDir: resolveDependencyInstallRoot(sourceDir), env, component, verifyInstalledModules });
}

/** Reject a result that consumed an install while its writer was running. */
export async function assertBuildInputDependencies({ state, ...inputs }) {
  const current = await readBuildInputDependencies(inputs);
  if (!buildInputDependencyIdentityMatches(state, current) || state.generation !== current.generation) {
    throw new BuildInputDriftError('[build] dependencies changed while producing the artifact; discard it and rerun the phase');
  }
}

/**
 * Captures link external packages to the installed tree. Wait for an active
 * writer at startup, then check dependency publication without holding readers.
 * @template T
 * @param {{ sourceDir: string, env?: NodeJS.ProcessEnv, signal?: AbortSignal, component?: string, verifyInstalledModules?: boolean }} input
 * @param {(env: NodeJS.ProcessEnv, publication: { state: Awaited<ReturnType<typeof readDependencyPublicationState>>, assertCurrent: () => Promise<void> }) => Promise<T>} consume
 */
export async function withBuildInputDependencies({ sourceDir, env = process.env, signal, component, verifyInstalledModules }, consume) {
  const installDir = resolveDependencyInstallRoot(sourceDir);
  await waitForDependencyRefresh({ installDir, env, signal });
  const inputs = { sourceDir, env, component, verifyInstalledModules };
  const state = await readBuildInputDependencies(inputs);
  let checkedAtPublication = false;
  const assertCurrent = async () => {
    await assertBuildInputDependencies({ ...inputs, state });
    checkedAtPublication = true;
  };
  const result = await consume(env, { state, assertCurrent });
  if (!checkedAtPublication) await assertCurrent();
  return result;
}

/** Identity of an admitted input view, distinct from any emitted-code digest.
 * `directoryEntries` adds each directory's member names, for observers whose
 * inputs include directory membership (additions/removals that change resolution).
 * `ignoreFileWritePermissions` excludes a regular file's write bits when the
 * consumer can receive the same authored inputs before or after sealing. */
export async function readBuildInputIdentity({ sourceDir, files, options = [], directoryEntries = false, ignoreFileWritePermissions = false }) {
  const hash = createHash('sha256').update(JSON.stringify(options));
  const sortedPaths = [...new Set(files)].sort();
  const observed = await Promise.all(sortedPaths.map(async (path) => {
    const absolute = join(sourceDir, path);
    const info = await lstat(absolute, { bigint: true }).catch(error => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
      throw error;
    });
    let payload = null;
    if (info?.isFile()) payload = await readCachedFileDigest(absolute, info);
    else if (info?.isSymbolicLink()) payload = await readlink(absolute);
    else if (directoryEntries && info?.isDirectory()) {
      const entries = await readdir(absolute).catch(error => {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
        throw error;
      });
      payload = JSON.stringify(entries?.sort() ?? null);
    }
    const mode = info?.isFile() && ignoreFileWritePermissions ? info.mode & ~0o222n : info?.mode;
    return { path, mode: mode === undefined ? null : String(mode), payload };
  }));
  for (const { path, mode, payload } of observed) {
    hash.update(JSON.stringify([path, mode]));
    if (payload !== null) hash.update(payload);
  }
  return hash.digest('hex');
}

/**
 * Capture once, then refresh only members changed during that pass. The
 * trailing reads define the capture; later edits belong to the next demand.
 * There is deliberately no quiet-checkout fence after the trailing pass.
 * @param {{ sourceDir: string, captureDir: string, readPaths: () => Promise<string[]> | string[] }} input
 */
export async function captureBuildInputFiles({ sourceDir, captureDir, readPaths }) {
  const paths = async () => [...new Set(await readPaths())].sort().map(path => {
    const normalized = relative(sourceDir, join(sourceDir, path));
    if (!normalized || isAbsolute(path) || normalized === '..' || normalized.startsWith(`..${sep}`)) {
      throw new Error(`[build] capture input escapes its source tree: ${path}`);
    }
    return normalized.split(sep).join('/');
  });
  /** @param {string} path */
  const observe = async path => await lstat(path, { bigint: true }).catch(error => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  });
  /** @type {Map<string, import('node:fs').BigIntStats>} */
  const copied = new Map();
  /** @param {string} path */
  const copy = async path => {
    const source = join(sourceDir, path);
    const target = join(captureDir, path);
    const info = await observe(source);
    if (!info) {
      await rm(target, { recursive: true, force: true }).catch(error => { if (error.code !== 'ENOTDIR') throw error; });
      copied.delete(path); return;
    }
    await mkdir(dirname(target), { recursive: true });
    if (info.isDirectory()) await mkdir(target, { recursive: true });
    else {
      await rm(target, { force: true });
      // Paths are already admitted and the destination was unlinked. For a
      // regular file, generic cp redundantly stats every ancestor on every
      // copy; large dependency captures amplify that into millions of calls.
      try {
        if (info.isFile()) await copyFile(source, target);
        else await cp(source, target, { verbatimSymlinks: true });
      }
      catch (error) {
        if (typeof error !== 'object' || error === null || !('code' in error)
          || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) throw error;
        copied.delete(path);
        return;
      }
    }
    copied.set(path, info);
  };
  const initialPaths = await paths();
  const initialObserved = await Promise.all(initialPaths.map(async (path) => ({
    path,
    info: await observe(join(sourceDir, path)),
  })));
  const parentDirs = new Set();
  const missingInitial = [];
  const dirInitial = [];
  const leafInitial = [];
  for (const item of initialObserved) {
    if (!item.info) {
      missingInitial.push(item.path);
    } else if (item.info.isDirectory()) {
      dirInitial.push(item);
      parentDirs.add(join(captureDir, item.path));
    } else {
      leafInitial.push(item);
      parentDirs.add(dirname(join(captureDir, item.path)));
    }
  }
  await Promise.all(missingInitial.map(async (path) => {
    await rm(join(captureDir, path), { recursive: true, force: true }).catch(error => { if (error.code !== 'ENOTDIR') throw error; });
    copied.delete(path);
  }));
  await Promise.all([...parentDirs].map(dir => mkdir(dir, { recursive: true })));
  for (const { path, info } of dirInitial) copied.set(path, info);
  await Promise.all(leafInitial.map(async ({ path, info }) => {
    const source = join(sourceDir, path);
    const target = join(captureDir, path);
    await rm(target, { force: true });
    // Paths are already admitted and the destination was unlinked. For a
    // regular file, generic cp redundantly stats every ancestor on every
    // copy; large dependency captures amplify that into millions of calls.
    try {
      if (info.isFile()) await copyFile(source, target);
      else await cp(source, target, { verbatimSymlinks: true });
    } catch (error) {
      if (typeof error !== 'object' || error === null || !('code' in error)
        || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) throw error;
      copied.delete(path);
      return;
    }
    copied.set(path, info);
  }));
  const currentPaths = new Set(await paths());
  const rereadPaths = [];
  const verificationPaths = [...new Set([...copied.keys(), ...currentPaths])];
  const verifications = await Promise.all(verificationPaths.map(async (path) => {
    const before = copied.get(path);
    const after = currentPaths.has(path) ? await observe(join(sourceDir, path)) : null;
    if (!before && !after) return null;
    if (before?.isDirectory() && after?.isDirectory()) {
      return before.mode !== after.mode ? { path, action: 'chmod', mode: Number(after.mode & 0o777n) } : null;
    }
    if (before && after && before.mode === after.mode) {
      if (before.size === after.size && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs) return null;
      const target = join(captureDir, path);
      const captured = await observe(target);
      if (captured && after.isFile() && captured.isFile()
        && await readCachedFileDigest(join(sourceDir, path), after) === await readCachedFileDigest(target, captured)) return null;
      if (captured && after.isSymbolicLink() && captured.isSymbolicLink()
        && await readlink(join(sourceDir, path)) === await readlink(target)) return null;
    }
    return { path, action: 'reread' };
  }));
  for (const item of verifications) {
    if (!item) continue;
    if (item.action === 'chmod') {
      await chmod(join(captureDir, item.path), item.mode);
      continue;
    }
    rereadPaths.push(item.path);
    // Removal of a captured directory also retires its captured children.
    await rm(join(captureDir, item.path), { recursive: true, force: true }).catch(error => { if (error.code !== 'ENOTDIR') throw error; });
    await copy(item.path);
  }
  return { files: [...currentPaths].filter(path => copied.has(path)).sort(), rereadPaths,
    capturedAt: new Date().toISOString() };
}

/**
 * Share installed packages through a real modules directory. pnpm 12 rejects
 * linked modules/task-state directories; its mutable journal must stay local.
 * @param {{ sourceModules: string, targetModules: string, excludedNames?: string[] }} input
 */
/** Remove the links mountInstalledNodeModules made from `sourceModules` (physical
 * captured entries stay), so a later mount can bind the target to another installation. */
export async function unmountInstalledNodeModules({ sourceModules, targetModules }) {
  const installedModules = await realpath(sourceModules).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (installedModules === null) return;
  const entries = await readdir(targetModules, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  await Promise.all(entries.map(async entry => {
    const target = join(targetModules, entry.name);
    if (entry.isSymbolicLink()) {
      const link = resolve(dirname(target), await readlink(target));
      if (link === installedModules || link.startsWith(`${installedModules}${sep}`)) await rm(target, { force: true });
    } else if (entry.isDirectory()) {
      await unmountInstalledNodeModules({ sourceModules: join(installedModules, entry.name), targetModules: target });
    }
  }));
}

export async function mountInstalledNodeModules({ sourceModules, targetModules, excludedNames = [], ownScopeDirectories = false }) {
  await mkdir(targetModules, { recursive: true });
  // A capture may replace a source workspace alias with its captured sources.
  // Keep dependency links bound to the installed tree, not that movable alias.
  const installedModules = await realpath(sourceModules).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (installedModules === null) return;
  const entries = await readdir(installedModules, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  // Readiness authenticates the install's own input tree. Copying it into a
  // capture can trigger pnpm refresh there when the captured inputs differ.
  const readinessMarker = basename(resolveDependencyRefreshMarkerPath(dirname(installedModules)));
  // A validation scope records its owner's identity as a link, not a dependency target.
  const viewMarker = basename(temporaryDependencyViewMarker(installedModules));
  const activeEntries = entries.filter(entry =>
    entry.name !== '.pnpm-task-run-state-v1' && entry.name !== readinessMarker
      && entry.name !== viewMarker && !excludedNames.includes(entry.name),
  );
  await Promise.all(activeEntries.map(async entry => {
    const source = join(installedModules, entry.name);
    const target = join(targetModules, entry.name);
    const [info, captured] = await Promise.all([
      entry.isSymbolicLink() ? stat(source) : Promise.resolve(entry),
      lstat(target).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      }),
    ]);
    if (captured?.isFile() && info.isDirectory()) {
      await unlink(target);
    } else if (captured) {
      // Preserve physical captured package inputs, while filling the remaining
      // scope from installed tools. Never recurse through an installed link.
      if (captured.isDirectory() && info.isDirectory()) {
        await mountInstalledNodeModules({ sourceModules: source, targetModules: target });
      }
      return;
    }
    if (info.isDirectory() && ownScopeDirectories && entry.name.startsWith('@')) {
      await mountInstalledNodeModules({ sourceModules: source, targetModules: target });
    } else if (info.isDirectory()) {
      await symlink(source, target, process.platform === 'win32' ? 'junction' : 'dir');
    } else if (entry.isSymbolicLink() && basename(targetModules) === '.bin') {
      // The executable can import relative to its installed package. A copy
      // would make Node resolve those imports from the captured .bin directory.
      await symlink(source, target, 'file');
    } else {
      // Keep mutable metadata files such as .modules.yaml private.
      await copyFile(source, target);
    }
  }));
}

/**
 * Reuse installed tools, resolving captured first-party packages inside the
 * capture and tooling-only workspaces through their existing source owners.
 * Publishers must never write through a link into live node_modules.
 * @param {{ sourceDir: string, captureDir: string, workspaceDirs: string[], capturedFiles?: string[], capturedOnly?: boolean, modulesViewDir?: string, ownRootScopes?: boolean }} input
 */
export async function mountCapturedWorkspaceDependencies({ sourceDir, captureDir, workspaceDirs, capturedFiles = [], capturedOnly = false, modulesViewDir = captureDir, ownRootScopes = false }) {
  const workspaces = new Map();
  const capturedMetadata = await Promise.all(workspaceDirs.map(async dir => {
    const capturedDir = join(captureDir, dir);
    const [raw, resolvedDir] = await Promise.all([
      readFile(join(capturedDir, 'package.json'), 'utf8'),
      capturedOnly ? realpath(capturedDir) : Promise.resolve(capturedDir),
    ]);
    return { metadata: JSON.parse(raw), resolvedDir };
  }));
  for (const { metadata, resolvedDir } of capturedMetadata) {
    if (typeof metadata.name === 'string' && metadata.name.startsWith('@happier-dev/')) {
      workspaces.set(metadata.name, resolvedDir);
    }
  }
  // Copied build tooling has workspace imports beyond the package build graph.
  // Reuse its installed source owners, just like other unrelated workspaces;
  // captured packages always take precedence over those live tooling links.
  if (!capturedOnly && capturedFiles.length) {
    const packages = await readWorkspacePackages(sourceDir);
    const codeFiles = capturedFiles.filter(file => /\.[cm]?[jt]sx?$/.test(file));
    const scannedSpecifiers = await Promise.all(codeFiles.map(async (file) => {
      const path = join(captureDir, file);
      if (!(await lstat(path)).isFile()) return [];
      return cliDistBuildManifest.extractModuleSpecifiers(await readFile(path, 'utf8'));
    }));
    for (const specifiers of scannedSpecifiers) {
      for (const specifier of specifiers) {
        const name = packageNameOfSpecifier(specifier);
        if (name.startsWith('@happier-dev/') && !workspaces.has(name) && packages.has(name)) {
          workspaces.set(name, packages.get(name).root);
        }
      }
    }
  }
  // The checkout's root contains mutable links to the published generation.
  // Mount the selected installed tree directly so file-map consumers can follow
  // captured links without watching the checkout's intermediate node_modules.
  // A borrower links its root node_modules to another checkout. The relative
  // generation marker and its container belong to that same physical checkout.
  const modulesRoot = await realpath(join(sourceDir, 'node_modules')).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  const installDir = modulesRoot && basename(modulesRoot) === 'node_modules' ? dirname(modulesRoot) : sourceDir;
  const generation = readCurrentDependencyGeneration(installDir);
  const installedRoot = generation ? join(resolveDependencyGenerationContainer(installDir), generation) : sourceDir;
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  const workspaceEntries = [...workspaces.entries()];
  await Promise.all(['', ...workspaceDirs].map(async (dir) => {
    const sourceModules = join(installedRoot, dir, 'node_modules');
    const modules = join(modulesViewDir, dir, 'node_modules');
    // Compiler and runner caches are writes owned by the capture.
    const excludedNames = capturedOnly ? ['@happier-dev', '.cache', '.vite', '.vite-temp'] : ['@happier-dev'];
    await mountInstalledNodeModules({ sourceModules, targetModules: modules, excludedNames, ownScopeDirectories: ownRootScopes && dir === '' });
    await mkdir(join(modules, '@happier-dev'), { recursive: true });
    const installedWorkspaces = capturedOnly ? [] : await readdir(join(sourceModules, '@happier-dev')).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    await Promise.all([
      ...installedWorkspaces
        .filter(name => !workspaces.has(`@happier-dev/${name}`))
        .map(name => symlink(join(sourceModules, '@happier-dev', name), join(modules, '@happier-dev', name), linkType)),
      ...workspaceEntries.map(async ([name, capturedDir]) => {
        const target = join(modules, name);
        // Generation can temporarily remove borrowed tool links, while the
        // separately mounted captured workspace aliases remain in place.
        if (capturedOnly && await realpath(target).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error)) === capturedDir) return;
        await symlink(capturedDir, target, linkType);
      }),
    ]);
  }));
}

/** A successful phase consumed inputs that moved before its commit fence. */
export class BuildInputDriftError extends Error {
  /** @param {string} message @param {{ cause?: unknown, trailingPassExhausted?: boolean }} [options] */
  constructor(message, options = {}) {
    super(message, { cause: options.cause });
    this.name = 'BuildInputDriftError';
    this.code = 'BUILD_INPUTS_CHANGED';
    this.trailingPassExhausted = options.trailingPassExhausted ?? false;
  }
}

/** A failed compiler/projection command is not evidence of input drift. */
export class WorkspacePackageBuildError extends Error {
  /** @param {unknown} cause @param {string} [message] */
  constructor(cause, message = cause instanceof Error ? cause.message : String(cause)) {
    super(message, { cause });
    this.name = 'WorkspacePackageBuildError';
    // Preserve the process owner's existing timeout/exit diagnostic contract.
    this.code = cause instanceof Error && 'code' in cause && typeof cause.code === 'string'
      ? cause.code : 'WORKSPACE_PACKAGE_BUILD_FAILED';
  }
}

/** @param {unknown} error @returns {error is BuildInputDriftError | WorkspacePackageBuildError} */
export function isTerminalBuildFailure(error) {
  return error instanceof WorkspacePackageBuildError
    || (error instanceof BuildInputDriftError && error.trailingPassExhausted);
}

/** Preserve terminal phase failures through the generator's existing IPC. */
/** @param {unknown} error */
export function serializeTerminalBuildFailure(error, { includeRetryableDrift = false } = {}) {
  if (!isTerminalBuildFailure(error) && !(includeRetryableDrift && error instanceof BuildInputDriftError)) return null;
  return { buildFailure: {
    code: error instanceof BuildInputDriftError ? 'BUILD_INPUTS_CHANGED' : 'WORKSPACE_PACKAGE_BUILD_FAILED',
    message: error.message,
    ...(error instanceof BuildInputDriftError ? { trailingPassExhausted: error.trailingPassExhausted } : {}),
  } };
}

/** @param {unknown} value */
export function readTerminalBuildFailure(value) {
  if (!value || typeof value !== 'object' || !('buildFailure' in value)) return null;
  const failure = value.buildFailure;
  if (!failure || typeof failure !== 'object' || !('message' in failure) || typeof failure.message !== 'string'
    || !('code' in failure)) throw new Error('Invalid private build failure result');
  if (failure.code === 'WORKSPACE_PACKAGE_BUILD_FAILED') return new WorkspacePackageBuildError(new Error(failure.message));
  if (failure.code === 'BUILD_INPUTS_CHANGED' && 'trailingPassExhausted' in failure && typeof failure.trailingPassExhausted === 'boolean') {
    return new BuildInputDriftError(failure.message, { trailingPassExhausted: failure.trailingPassExhausted });
  }
  throw new Error('Invalid private build failure result');
}

/**
 * One initial pass and one trailing pass, shared by workspace preparation and
 * generator publication. An exhausted nested phase cannot restart this bound.
 * @template T
 * @param {{ run: (trailing: boolean) => Promise<T>, onTrailingPass?: (error: BuildInputDriftError) => void }} input
 * @returns {Promise<T>}
 */
export async function withSingleTrailingBuildPass(input) {
  for (const trailing of [false, true]) {
    try {
      return await input.run(trailing);
    } catch (error) {
      if (!(error instanceof BuildInputDriftError) || error.trailingPassExhausted) throw error;
      if (trailing) {
        throw new BuildInputDriftError(error.message, { cause: error, trailingPassExhausted: true });
      }
      input.onTrailingPass?.(error);
    }
  }
  throw new Error('Unreachable build convergence state');
}
