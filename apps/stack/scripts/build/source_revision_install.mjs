import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rename, rm, rmdir, stat, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join, posix, relative, resolve, sep } from 'node:path';
import { mountCapturedWorkspaceDependencies, readBuildInputDependencies, withBuildInputDependencies } from '../../../../scripts/workspaces/buildInputConvergence.mjs';
import { readWorkspacePackages } from '../../../../packages/cli-common/sourceRuntimeEntries.mjs';
import { INSTALLS, INSTALL_MARKER, isRevisionInstallComplete, revisionInstallDir, revisionInstallDiskDemand, sourceRevisionTreesRoot } from './source_revision_install_disk.mjs';
import { isPidAlive } from '../utils/proc/pids.mjs';
import { run } from '../utils/proc/proc.mjs';
import { removeOwnedDirectory } from '../utils/fs/remove_owned_directory.mjs';
import { isJsonOwnerFileLockActive, JSON_OWNER_FILE_LOCK_BUSY_ERROR_CODE, withJsonOwnerFileLock } from '../utils/proc/jsonOwnerFileLock.mjs';
import { dependencyInputsIdentity, inspectDependencyInputs, inspectDependencyRefresh, inspectDependencyTreeInputs, installInputFingerprints, resolveDependencyInstallRoot, resolveDependencyRefreshMarkerPath } from '../utils/proc/dependency_refresh.mjs';
import { isYarnWorkspace } from '../utils/proc/workspace_package_manifests.mjs';
import { CURRENT_GENERATION_LINK, createDependencyGeneration, readCurrentDependencyGeneration, resolveDependencyGenerationContainer } from '../utils/proc/dependency_generations.mjs';
import { resolveServerGeneratedClients } from './server_generated_clients.mjs';
import { observeSourceRuntimePaths, readSourceRuntimeProcessCommands } from './source_runtime_processes.mjs';
import { isHistoricalTreeReferenced, reapHistoricalTempRoots } from '../utils/dev_targets/historical_temp_roots.mjs';
import { cloneTree, extractRevision, isInsideDir } from './source_immutable_payload.mjs';

export { cloneTree, extractRevision, INSTALLS, revisionInstallDir, revisionInstallDiskDemand, sourceRevisionTreesRoot };

/**
 * The one owner of a source revision's dependency installation, for revision
 * trees (a base mounts it) and revision bundles (a capture mounts, derives and
 * captures from it). An installation is keyed by the revision's dependency
 * identity (the refresh owner's identity of its manifests, lockfile, patches and
 * runtime), so a revision never borrows the moving checkout's tools when its
 * own lockfile pins different ones (2c8b5a872a: Prisma 6 schema, checkout Prisma 7, P1012).
 */
export const REVISION_DEPENDENCIES_MISMATCH_CODE = 'HAPPIER_SOURCE_REVISION_DEPENDENCIES_MISMATCH';

async function revisionInstallBinPaths(dir, workspaceDirs) {
  const paths = [];
  for (const workspace of ['', ...workspaceDirs]) {
    const bins = join(workspace, 'node_modules', '.bin');
    const names = await readdir(join(dir, bins)).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
    for (const name of names) paths.push(join(bins, name));
  }
  return paths;
}

/** The paths whose bytes form a revision's dependency identity (the refresh owner's inputs). */
export function isRevisionDependencyInput(path) {
  return path === 'pnpm-lock.yaml' || path === 'pnpm-workspace.yaml' || path === 'package.json' || path.endsWith('/package.json')
    || path.startsWith('patches/');
}

/**
 * One installation per dependency identity per host, keyed like the shared
 * checkout's refresh marker (the base's own manifests, lockfile, patches and
 * runtime). When the checkout's published installation has exactly that
 * identity it is reused as a hardlink snapshot (the root and every workspace
 * `node_modules`, without the workspace links a base mounts itself; a refresh
 * replaces installed files, never rewrites them). Otherwise the revision's own
 * lockfile is installed frozen into a dependency generation laid out from the
 * base, so another lane's uncommitted dependency edit never reaches a base.
 * Every call prints one line saying what the preparation cost and why.
 * @returns {Promise<{ dir: string, identity: string, prepared: boolean, preparation: RevisionInstallPreparation }>}
 */
export async function prepareRevisionInstall({ repoDir, baseDir, treesRoot, workspaceDirs, env, signal, pins, pinPath, snapshotOnly = false }) {
  const { installIdentity: identity, inputSnapshot, dependencyIdentity } = await inspectDependencyInputs({ installDir: baseDir });
  const inputs = installInputFingerprints(inputSnapshot);
  const dir = revisionInstallDir(treesRoot, identity);
  await mkdir(dirname(dir), { recursive: true });
  const installation = await withBaseLock(dir, signal, async () => {
    if (await isRevisionInstallComplete(dir, identity)) {
      await pinRevisionInstall(dir, pins, pinPath);
      return { dir, identity, prepared: false, preparation: { outcome: 'reused', runtime: dependencyIdentity } };
    }
    const preparation = { outcome: 'installed',
      missReason: existsSync(dir) ? 'incomplete-installation' : 'no-installation',
      ...await describeInstallChanges(dirname(dir), { identity, inputs, dependencyIdentity }), runtime: dependencyIdentity };
    const staging = `${dir}.tmp-${randomUUID()}`;
    try {
      // This is an optional snapshot of an already published installation, not
      // a request to install the moving checkout's dependency inputs. A dirty
      // manifest must never trigger its remote refresh while preparing a revision.
      const snapshotEnv = { ...env, HAPPIER_STACK_DISABLE_REFRESH_DEPS: '1' };
      const workspaceLinks = {};
      const linkLayout = { staging, workspaceDirs, workspaceLinks };
      if (!repoDir) preparation.snapshotUnavailable = 'no-checkout';
      // Check the installed metadata before cloning and again before publishing
      // the snapshot. An out-of-band pnpm install leaves the owner's marker alone.
      const snapshotted = repoDir && await withBuildInputDependencies({
        sourceDir: repoDir, env: snapshotEnv, signal, verifyInstalledModules: true,
      }, async (_env, publication) => {
        if (publication.state.identity !== identity) {
          preparation.snapshotUnavailable = `checkout-publishes-${String(publication.state.identity).slice(0, 12)}`;
          return false;
        }
        // Compare link targets and their owning roots in the same path spelling.
        const checkoutRoot = await realpath(repoDir);
        const generation = readCurrentDependencyGeneration(checkoutRoot);
        const installedRoot = generation ? join(resolveDependencyGenerationContainer(checkoutRoot), generation) : checkoutRoot;
        for (const workspaceDir of ['', ...workspaceDirs]) {
          const installed = await realpath(join(checkoutRoot, workspaceDir, 'node_modules')).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
          if (!installed) continue;
          const target = join(staging, workspaceDir, 'node_modules');
          await cloneTree(installed, target, { base: installed, clone: target,
            skip: ['@happier-dev', '.pnpm-task-run-state-v1', CURRENT_GENERATION_LINK],
            projectedRoot: generation && workspaceDir === '' ? join(installedRoot, 'node_modules') : null,
            rewriteLink: (from, to, value) => layRevisionInstallLink({ ...linkLayout, from, to, value, roots: [installedRoot, checkoutRoot, repoDir] }) });
        }
        await publication.assertCurrent();
        return true;
      });
      if (snapshotted) preparation.outcome = 'snapshotted';
      else {
        if (snapshotOnly) {
          throw Object.assign(new Error(`[source-revision] no published dependency installation matches ${identity}`),
            { code: REVISION_DEPENDENCIES_MISMATCH_CODE, dependencyIdentity: identity });
        }
        await installRevisionDependencies({ baseDir, ...linkLayout, env, signal });
      }
      if ((await inspectDependencyInputs({ installDir: baseDir })).installIdentity !== identity) {
        throw Object.assign(new Error(`[source-tree] dependency inputs changed while installing ${identity} for ${baseDir}; retry from the current inputs`),
          { code: 'BUILD_INPUTS_CHANGED' });
      }
      await verifyRevisionInstallLinks(staging);
      const binPaths = await revisionInstallBinPaths(staging, workspaceDirs);
      await writeFile(join(staging, INSTALL_MARKER), JSON.stringify({ installIdentity: identity, builtAt: new Date().toISOString(), workspaceLinks, binPaths,
        inputs, dependencyIdentity }));
      await rm(dir, { recursive: true, force: true });
      await rename(staging, dir);
    } catch (error) {
      await rm(staging, { recursive: true, force: true });
      throw error;
    }
    // Never chmod it: a snapshot's files share inodes with the checkout's installation.
    await pinRevisionInstall(dir, pins, pinPath);
    return { dir, identity, prepared: true, preparation };
  });
  console.error(formatRevisionInstallPreparation(identity, installation.preparation));
  if (installation.prepared) {
    // Publication and reader registration are complete. Sweep outside the
    // install lock because retirement acquires each candidate's own lock.
    try { await sweepUnreferencedInstalls({ treesRoot, keep: new Set([identity]), signal }); }
    catch (error) { console.error(`[source-revision] install retention failed: ${error.code ?? error.message}`); }
  }
  return installation;
}

/**
 * @typedef {{ outcome: 'borrowed' | 'reused' | 'snapshotted' | 'installed', missReason?: string, snapshotUnavailable?: string,
 *   comparedWith?: string | null, changedInputs?: string[] | null, changedRuntime?: Record<string, { from: unknown, to: unknown }>,
 *   runtime: Record<string, string> }} RevisionInstallPreparation
 */

/** What differs from the newest other installation this host published: the
 * likely reason a new one was needed. Older markers carry no inputs (null). */
async function describeInstallChanges(installsRoot, { identity, inputs, dependencyIdentity }) {
  const entries = await readdir(installsRoot, { withFileTypes: true }).catch(() => []);
  let newest = null;
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === identity || entry.name.includes('.tmp-')) continue;
    const marker = await readFile(join(installsRoot, entry.name, INSTALL_MARKER), 'utf8').then(JSON.parse).catch(() => null);
    if (marker && typeof marker.builtAt === 'string' && (!newest || marker.builtAt > newest.builtAt)) newest = marker;
  }
  if (!newest) return { comparedWith: null };
  const previous = newest.inputs && typeof newest.inputs === 'object' ? newest.inputs : null;
  return {
    comparedWith: newest.installIdentity,
    changedInputs: previous
      ? [...new Set([...Object.keys(previous), ...Object.keys(inputs)])].filter(path => previous[path] !== inputs[path]).sort()
      : null,
    changedRuntime: Object.fromEntries(Object.entries(dependencyIdentity)
      .filter(([key, value]) => newest.dependencyIdentity && newest.dependencyIdentity[key] !== value)
      .map(([key, value]) => [key, { from: newest.dependencyIdentity[key] ?? null, to: value }])),
  };
}

function formatRevisionInstallPreparation(identity, { outcome, missReason, snapshotUnavailable, comparedWith, changedInputs, changedRuntime, runtime }) {
  const details = [];
  if (missReason) details.push(missReason);
  if (snapshotUnavailable) details.push(`no snapshot: ${snapshotUnavailable}`);
  if (comparedWith) {
    const changes = [...(changedInputs ?? ['unrecorded']), ...Object.entries(changedRuntime ?? {}).map(([key, { from, to }]) => `${key} ${from}->${to}`)];
    details.push(`changed since ${comparedWith.slice(0, 12)}: ${changes.length ? changes.join(', ') : 'none'}`);
  } else if (missReason) details.push('no earlier installation on this host');
  details.push(`runtime ${runtime.packageManager} node-abi=${runtime.nodeAbi} ${runtime.platform}-${runtime.architecture}`);
  return `[source-revision] dependency installation ${identity.slice(0, 12)}: ${outcome} (${details.join('; ')})`;
}

/** Workspace source paths belong to the selected tree. The installation retains only
 * dependency files and relative paths for rebuilding workspace links at mount. */
function layRevisionInstallLink({ staging, workspaceDirs, workspaceLinks, from, to, value, roots }) {
  const named = resolve(dirname(from), value);
  for (const root of roots) {
    if (!isInsideDir(root, named)) continue;
    const path = relative(root, named);
    if (path.split(sep).includes('node_modules')) return relative(dirname(to), join(staging, path));
    if (workspaceDirs.some(workspace => isInsideDir(join(root, workspace), named))) {
      workspaceLinks[relative(staging, to)] = path;
      return null;
    }
  }
  return value;
}

async function visitRevisionInstallLinks(dir, visit) {
  const entries = await readdir(dir, { withFileTypes: true });
  const symlinks = [];
  const subdirs = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) symlinks.push(path);
    else if (entry.isDirectory()) subdirs.push(path);
  }
  if (symlinks.length) await Promise.all(symlinks.map(path => visit(path)));
  for (const subdir of subdirs) await visitRevisionInstallLinks(subdir, visit);
}

async function verifyRevisionInstallLinks(staging) {
  await visitRevisionInstallLinks(staging, async path => {
    try { await stat(path); }
    catch (cause) {
      throw new Error(`[source-tree] revision install contains an unresolved link: ${relative(staging, path)} -> ${await readlink(path)}`, { cause });
    }
  });
}

/** Frozen install of the base's lockfile in a generation shadow. Keep only the
 * installed trees so an installation shared by bases never points into one
 * base's sources. */
async function installRevisionDependencies({ baseDir, staging, workspaceDirs, workspaceLinks, env, signal }) {
  const { projects } = await createDependencyGeneration(baseDir, { genRoot: staging });
  const { installFrozenDependencies } = await import('../utils/proc/pm.mjs');
  // Lifecycle scripts (the CLI's unpack-tools) run from their real location in
  // the base and load installed tools from there: lend the base this
  // installation's trees while pnpm runs. A base's own physical entries (its
  // generated server clients) are held aside and restored afterwards.
  const lent = [];
  try {
    for (const dir of ['', ...projects]) {
      const modules = join(baseDir, dir, 'node_modules');
      const held = await lstat(modules).then(() => join(dirname(modules), `.tmp.node_modules.held-${randomUUID()}`), error => error.code === 'ENOENT' ? null : Promise.reject(error));
      if (held) await rename(modules, held);
      lent.push({ modules, held });
      await mkdir(join(staging, dir, 'node_modules'), { recursive: true });
      await symlink(join(staging, dir, 'node_modules'), modules, process.platform === 'win32' ? 'junction' : 'dir');
    }
    await installFrozenDependencies(staging, { env, signal });
    // UI verification imports packages through the borrowed modules. Its Node
    // realpath cache must exit before staging is renamed and the base mounts
    // the published installation. Keep its PM descendants in the evaluator's
    // process group so cancellation drains them before returning to this writer.
    // Whoever started this install already holds its capacity: a second request
    // here would queue while every run waiting for this installation stands still.
    await run(process.execPath, ['--conditions=happier-source', '--input-type=module', '--eval', `
      const [owner, componentDir, installDir] = process.argv.slice(1);
      const { ensureUiPostinstallOutputs } = await import(owner);
      await ensureUiPostinstallOutputs(componentDir, installDir, { quiet: true, force: true, useContainingProcessGroup: true, ownsCapacity: true });
    `, '--', new URL('../utils/proc/pm.mjs', import.meta.url).href, join(baseDir, 'apps', 'ui'), staging],
    { cwd: baseDir, env, signal, ownedProcessGroup: true });
  } finally {
    for (const { modules, held } of lent.toReversed()) {
      if ((await lstat(modules).catch(() => null))?.isSymbolicLink()) await rm(modules, { force: true });
      if (held && !existsSync(modules)) await rename(held, modules);
    }
  }
  const keepInstalledTrees = async dir => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.name === 'node_modules' && entry.isDirectory()) {
        await rm(join(path, '@happier-dev'), { recursive: true, force: true });
        await rm(join(path, '.pnpm-task-run-state-v1'), { recursive: true, force: true });
      } else if (entry.isDirectory()) await keepInstalledTrees(path);
      else await rm(path, { force: true });
    }
  };
  await keepInstalledTrees(staging);
  await visitRevisionInstallLinks(staging, async path => {
    const value = await readlink(path);
    const laid = layRevisionInstallLink({ staging, workspaceDirs, workspaceLinks, from: path, to: path, value, roots: [staging, baseDir] });
    if (laid === value) return;
    await rm(path);
    if (laid !== null) await symlink(laid, path);
  });
}

export async function readRevisionInstallWorkspaceLinks(dir) {
  const marker = JSON.parse(await readFile(join(dir, INSTALL_MARKER), 'utf8'));
  const links = marker.workspaceLinks ?? {};
  for (const [link, target] of Object.entries(links)) {
    if (typeof target !== 'string' || !isInsideDir(dir, resolve(dir, link)) || !isInsideDir(dir, resolve(dir, target))) {
      throw new Error(`[source-tree] invalid revision workspace link in ${dir}: ${link} -> ${target}`);
    }
  }
  return links;
}

/** Mount the revision's links at the base's actual depth before lending installed tools. */
export async function mountRevisionWorkspaceDependencies({ sourceDir, captureDir, workspaceDirs, workspaceLinks, modulesViewDir = captureDir, capturedOnly = false, unbuiltOutputs = new Set() }) {
  const resolvedLinks = await Promise.all(Object.entries(workspaceLinks).map(async ([link, path]) => {
    const target = resolve(captureDir, path);
    const destination = resolve(modulesViewDir, link);
    const info = await stat(target).catch(cause => {
      // Finite source validation mounts before workspace preparation, and a base
      // carries no output for a workspace tool no runtime component builds. Keep
      // such a bin bound to this replica so it resolves if that output is built;
      // a missing tracked target still refuses.
      if (cause.code === 'ENOENT' && basename(dirname(link)) === '.bin'
        && (capturedOnly || unbuiltOutputs.has(path.replaceAll('\\', '/')))) return null;
      throw new Error(`[source-tree] revision workspace link target is unresolved: ${link} -> ${target}`, { cause });
    });
    return { target, destination, linkType: info?.isDirectory() ? (process.platform === 'win32' ? 'junction' : 'dir') : 'file' };
  }));
  const parentDirs = [...new Set(resolvedLinks.map(({ destination }) => dirname(destination)))];
  await Promise.all(parentDirs.map(dir => mkdir(dir, { recursive: true })));
  await Promise.all(resolvedLinks.map(({ target, destination, linkType }) => symlink(target, destination, linkType)));
  await mountCapturedWorkspaceDependencies({ sourceDir, captureDir, workspaceDirs, modulesViewDir, capturedOnly });
}

/** A finite consumer registers before admission and releases after consumption.
 * The install lock serializes registration with retirement; dead preparers do
 * not retain installations after a crash. Base and bundle records pin mounts. */
export async function pinExistingRevisionInstall(dir, identity, { pins, pinPath, signal }) {
  return withBaseLock(dir, signal, async () => {
    if (!await isRevisionInstallComplete(dir, identity)) return false;
    await pinRevisionInstall(dir, pins, pinPath);
    return true;
  });
}

async function pinRevisionInstall(dir, pins, pinPath) {
  if (!pins && !pinPath) return;
  const refs = `${dir}.refs`;
  await mkdir(refs, { recursive: true });
  const register = async reference => {
    const path = join(refs, `${process.pid}-${randomUUID()}.json`);
    await writeFile(path, JSON.stringify(reference));
    return path;
  };
  if (pinPath) await register({ pid: process.pid, path: pinPath });
  if (pins) {
    const path = await register({ pid: process.pid });
    pins.push(() => rm(path, { force: true }));
  }
}

async function hasInstallReader(dir) {
  for (const name of await readdir(`${dir}.refs`).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error))) {
    const ref = JSON.parse(await readFile(join(`${dir}.refs`, name), 'utf8').catch(error => error.code === 'ENOENT' ? 'null' : Promise.reject(error)));
    if (ref && isPidAlive(ref.pid) && (!ref.path || existsSync(ref.path))) return true;
  }
  return false;
}

/** Release finite readers without replacing an operation's result or failure. */
export async function releaseRevisionInstallPins(pins) {
  await Promise.all(pins.map(async release => {
    try { await release(); }
    catch (error) { console.error(`[source-revision] reader cleanup failed: ${error.code ?? error.message}`); }
  }));
}

/** Allocated bytes that removal can release, excluding externally hardlinked files. */
export async function revisionReclaimableBytes(dir, linkedRemovals = [], { validateEntry } = {}) {
  const inodes = new Map();
  let uniqueBytes = 0;
  const visit = async path => {
    // Yield at each directory read. A thread-pool round trip per file
    // made this walk alone take nearly 18 seconds on the Mac3 worker.
    const info = lstatSync(path);
    validateEntry?.(path, info);
    const bytes = info.blocks === undefined ? info.size : info.blocks * 512;
    if (info.isDirectory()) {
      uniqueBytes += bytes;
      for (const name of await readdir(path)) await visit(join(path, name));
    } else if (info.nlink === 1) {
      uniqueBytes += bytes;
    } else {
      const key = `${info.dev}:${info.ino}`;
      const inode = inodes.get(key) ?? { count: 0, links: info.nlink, bytes };
      inode.count++;
      inodes.set(key, inode);
    }
  };
  await visit(dir);
  for (const removal of linkedRemovals) await visit(removal);
  return uniqueBytes + [...inodes.values()].reduce((sum, inode) => sum + (inode.count >= inode.links ? inode.bytes : 0), 0);
}

/** Withdraw the published name before deleting: an interrupted removal must never
 * leave a marked but incomplete tree. The sweeps already collect staging names;
 * what goes together with a base takes the staging name of that base (`owner`), and goes where it is when it lies
 * on another disk than the base. */
export async function retirePublishedRevision(dir, owner = dir) {
  let retired = `${owner}.tmp-${randomUUID()}`;
  await rename(dir, retired).catch(error => {
    if (error.code !== 'EXDEV') throw error;
    retired = dir;
  });
  await removeOwnedDirectory(retired);
}

/** Installations follow their retained base/bundle mounts, active consumers and
 * the two newest completed installs. Busy builders are skipped, never waited on. */
export async function sweepUnreferencedInstalls({ treesRoot, keep = new Set(), dryRun = false, signal,
  references = [], liveCommands, retiredBundles = [], retiredBases = [], satisfied = () => false }) {
  const result = { roots: [], bytes: 0 };
  const root = join(treesRoot, INSTALLS);
  const entries = (await readdir(root, { withFileTypes: true }).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error)))
    .filter(entry => entry.isDirectory());
  const complete = entries.filter(entry => !entry.name.includes('.tmp-') && existsSync(join(root, entry.name, INSTALL_MARKER)));
  if (!entries.length) return result;
  if (liveCommands === undefined) liveCommands = await readSourceRuntimeProcessCommands();
  if (liveCommands === null) return result;
  for (const { name } of entries) {
    if (satisfied()) return result;
    // An interrupted install can leave its private staging directory behind.
    // The identity's install lock protects staging just as it protects publication.
    const staging = /^([a-f0-9]{64})\.tmp-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.exec(name);
    if (!staging || process.platform !== 'linux') continue;
    const directory = join(root, name);
    const installDir = join(root, staging[1]);
    if (liveCommands.includes(directory) || references.some(path => path === directory || path.startsWith(directory + sep))
      || isJsonOwnerFileLockActive(`${installDir}.lock`, { staleAfterMs: Infinity })) continue;
    const inspect = async () => {
      const bytes = await revisionReclaimableBytes(directory).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (bytes === null) return;
      const observation = await reapHistoricalTempRoots(root, '/proc', {
        candidateNames: [name], minimumAgeMs: null, singleDevice: true, dryRun,
      });
      if (dryRun ? observation.reclaimableRoots : observation.reclaimedRoots) {
        result.roots.push(directory);
        result.bytes += bytes;
      }
    };
    if (dryRun) await inspect();
    else {
      try { await withBaseLock(installDir, signal, inspect, { wait: false }); }
      catch (error) { if (error.code !== JSON_OWNER_FILE_LOCK_BUSY_ERROR_CODE) throw error; }
    }
  }
  const dated = await Promise.all(complete.map(async entry => ({ name: entry.name, at: (await lstat(join(root, entry.name))).mtimeMs })));
  keep = new Set(keep);
  dated.sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
  for (const { name } of dated.slice(0, 2)) keep.add(name);
  for (const name of await readBundleInstallReferences(treesRoot, retiredBundles)) keep.add(name);
  let processReferences;
  for (const { name } of dated.toReversed()) {
    if (satisfied()) break;
    const dir = join(root, name);
    if (keep.has(name) || liveCommands.includes(dir + sep) || liveCommands.includes(JSON.stringify(dir))
      || references.some(path => path === dir || path.startsWith(dir + sep))
      || isJsonOwnerFileLockActive(`${dir}.lock`, { staleAfterMs: Infinity })) continue;
    const inspect = async () => {
      if (!existsSync(dir) || await hasInstallReader(dir)) return;
      // Publication may have transferred a finite pin to a base or bundle
      // since this sweep took its inventory. Observe that transfer under the
      // same install lock used by the finite reader's registration.
      if ((await readBundleInstallReferences(treesRoot, retiredBundles)).has(name)) return;
      if (await revisionTreesUseInstall(treesRoot, name, retiredBases)) return;
      if (processReferences === undefined) processReferences = await observeSourceRuntimePaths();
      if (!processReferences || isHistoricalTreeReferenced(await realpath(dir), processReferences)) return;
      const bytes = await revisionReclaimableBytes(dir);
      if (!dryRun) {
        await retirePublishedRevision(dir);
        await rm(`${dir}.refs`, { recursive: true, force: true });
      }
      result.roots.push(dir);
      result.bytes += bytes;
    };
    if (dryRun) await inspect();
    else await withBaseLock(dir, signal, inspect);
    if (!dryRun && !existsSync(dir)) {
      // Only remove an empty waiter directory; a queued acquirer owns its ticket.
      await rmdir(`${dir}.lock.waiters`).catch(error => { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error; });
    }
  }
  if (!dryRun && result.roots.length) console.error(`[source-revision] reclaimed installs=${result.roots.length} bytesFreed=${result.bytes}`);
  return result;
}

async function revisionTreesUseInstall(treesRoot, identity, retiredBases) {
  const read = path => readFile(path, 'utf8').then(JSON.parse, error => error.code === 'ENOENT' ? null : Promise.reject(error));
  const bases = new Set();
  for (const entry of await readdir(treesRoot, { withFileTypes: true })) {
    const revision = entry.isDirectory() && /^([a-f0-9]{40,64})(?:\.refs)?$/.exec(entry.name)?.[1];
    if (revision) bases.add(join(treesRoot, revision));
  }
  for (const base of bases) {
    if (retiredBases.includes(base)) continue;
    const marker = await read(join(base, INSTALL_MARKER));
    if (marker?.installIdentity === identity) return true;
    // Rebuilding a base can remove or replace its marker. Clones still
    // use their original mounts, even before a pending clone is renamed.
    const refs = `${base}.refs`;
    for (const file of await readdir(refs).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error))) {
      const ref = await read(join(refs, file));
      if (!ref?.treeDir) continue;
      if (ref.installIdentity) {
        if (ref.installIdentity === identity && (existsSync(ref.treeDir) || isPidAlive(ref.pid))) return true;
      } else if ((await read(resolveDependencyRefreshMarkerPath(ref.treeDir)))?.identity === identity) return true;
    }
  }
  return false;
}

/** Installations named by retained revision bundles (`dependencyRootDir` in
 * their record), in the shared bundle store beside the trees root. */
async function readBundleInstallReferences(treesRoot, retiredBundles) {
  const installs = join(resolve(treesRoot), INSTALLS);
  const bundleRoot = join(dirname(resolve(treesRoot)), 'source-bundles');
  const names = new Set();
  for (const entry of await readdir(bundleRoot, { withFileTypes: true }).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error))) {
    if (!entry.isDirectory() || retiredBundles.includes(join(bundleRoot, entry.name))) continue;
    const record = await readFile(join(bundleRoot, entry.name, 'source-bundle.json'), 'utf8')
      .then(JSON.parse, error => error.code === 'ENOENT' || error.code === 'ENOTDIR' ? null : Promise.reject(error));
    const dir = typeof record?.dependencyRootDir === 'string' ? resolve(record.dependencyRootDir) : null;
    if (dir && dirname(dir) === installs) names.add(basename(dir));
  }
  return names;
}

/** One base per revision on this host; concurrent requests for it build it once. */
export function withBaseLock(baseDir, signal, run, { wait = true } = {}) {
  return withJsonOwnerFileLock(run, { wait, lockPath: `${baseDir}.lock`, timeoutMs: Infinity, staleAfterMs: Infinity, signal,
    errorLabel: 'source revision base lock' });
}

/** Acquire inside the admitted compiler process so cache writers never hold
 * the lock while waiting for build admission. */
export function withSourcePluginUiInputCache(treesRoot, prepare) {
  const inputCacheDir = join(treesRoot, 'plugin-ui-inputs');
  return withBaseLock(inputCacheDir, undefined, () => prepare(inputCacheDir));
}

function revisionDependencyInputs(descriptor) {
  const inputs = new Map();
  const paths = new Set([...Object.keys(descriptor.tree), ...Object.keys(descriptor.overlay)].filter(isRevisionDependencyInput));
  for (const path of paths) {
    // Declared overlay bytes are the selected manifest; null deletes it.
    const bytes = Object.hasOwn(descriptor.overlay, path) || Object.hasOwn(descriptor.blobs, path) ? descriptor.blobs[path] ?? null : undefined;
    if (bytes === undefined) {
      throw new Error(`[source-revision] descriptor ${descriptor.key} lacks dependency input ${path}; describe the revision with current stack source`);
    }
    inputs.set(path, bytes);
  }
  return inputs;
}

async function writeRevisionDependencyInputs({ inputs, outputDir }) {
  for (const [path, bytes] of inputs) {
    await rm(join(outputDir, path), { force: true });
    if (bytes === null) continue;
    await mkdir(dirname(join(outputDir, path)), { recursive: true });
    await writeFile(join(outputDir, path), bytes);
  }
}

// Describe the same dependency-only view the installer writes, using the
// refresh owner's tree projection and no staging writes before admission.
async function inspectRevisionDependencyInputs({ inputs, repoDir }) {
  const manifest = inputs.get('package.json');
  if (manifest && isYarnWorkspace(JSON.parse(manifest))) return null;
  const directories = new Map();
  for (const [path, bytes] of inputs) {
    if (bytes === null) continue;
    for (let dir = posix.dirname(path); dir !== '.' && dir !== '/'; dir = posix.dirname(dir)) {
      const parent = posix.dirname(dir);
      const child = posix.basename(dir);
      const children = directories.get(parent) ?? new Set();
      if (children.has(child)) break;
      children.add(child);
      directories.set(parent, children);
    }
  }
  const { inputSnapshot, dependencyIdentity } = await inspectDependencyTreeInputs({
    installDir: repoDir,
    workspace: inputs.get('pnpm-workspace.yaml')?.toString('utf8') ?? '',
    optionalPackages: true,
    directories: dir => [...(directories.get(dir.split(sep).join('/') || '.') ?? [])],
    readFiles: paths => paths.map(path => inputs.get(path)),
  });
  return { installIdentity: dependencyInputsIdentity(dependencyIdentity, inputSnapshot), dependencyIdentity };
}

async function reuseRevisionDependencyRoot({ repoDir, treesRoot, env, signal, pins, pinPath },
  { installIdentity: identity, dependencyIdentity: runtime }) {
  // A mirror's checkout installation can move while a finite producer queues.
  // Named revisions there retain their own installation through every phase.
  if (env.HAPPIER_STACK_SOURCE_MIRROR !== '1') {
    // A checkout without a published marker is installed from its current inputs.
    const checkout = (await readBuildInputDependencies({ sourceDir: repoDir, env })).identity
      ?? (await inspectDependencyRefresh({ installDir: resolveDependencyInstallRoot(repoDir), env })).installIdentity;
    if (checkout === identity) {
      console.error(formatRevisionInstallPreparation(identity, { outcome: 'borrowed', runtime }));
      return repoDir;
    }
  }
  const dir = revisionInstallDir(treesRoot, identity);
  if (!await isRevisionInstallComplete(dir, identity)) return null;
  if (!await pinExistingRevisionInstall(dir, identity, { pins, pinPath, signal })) return null;
  console.error(formatRevisionInstallPreparation(identity, { outcome: 'reused', runtime }));
  return dir;
}

function revisionScratch(treesRoot) {
  return join(resolve(treesRoot), INSTALLS, `.tmp-revision-${randomUUID()}`);
}

async function hasRevisionObjects(repoDir, revision) {
  const { execFile } = await import('node:child_process');
  return await new Promise(done => execFile('git', ['-C', repoDir, 'cat-file', '-e', `${revision}^{commit}`], error => done(!error)));
}

/**
 * The dependency root a revision bundle mounts, derives its generated clients
 * with and captures runtime dependencies from. A revision whose dependency
 * identity is the checkout's published installation uses the checkout (no
 * copy, no install). Any other identity uses that identity's own installation,
 * prepared once per host from the revision's tracked tree (its lifecycle
 * scripts run from there: Git objects, or `archivePath` on a mirror without
 * them) and reused by every later revision with that identity.
 * @returns {Promise<string>} the dependency root directory
 */
export async function resolveRevisionDependencyRoot({ repoDir, treesRoot, descriptor, env = process.env, signal, ...rest }) {
  signal?.throwIfAborted();
  repoDir = resolve(repoDir);
  const inputs = revisionDependencyInputs(descriptor);
  const projection = await inspectRevisionDependencyInputs({ inputs, repoDir });
  const options = { ...rest, repoDir, treesRoot, descriptor, inputs, projection, env, signal };
  if (process.platform !== 'linux' || env.HAPPIER_DEV_TARGET_EXECUTION !== '1') {
    return await resolveAdmittedRevisionDependencyRoot(options);
  }
  if (projection) {
    const root = await reuseRevisionDependencyRoot(options, projection);
    if (root) return root;
  }
  const { runHostAdmittedTask } = await import('../utils/proc/admission_client.mjs');
  return await runHostAdmittedTask({ className: 'dependency-install', repoDir, env, signal,
    ...revisionInstallDiskDemand(treesRoot, env),
  }, (env, signal) => resolveAdmittedRevisionDependencyRoot({ ...options, env, signal }));
}

async function resolveAdmittedRevisionDependencyRoot(options) {
  const { repoDir, descriptor, treesRoot, inputs, requestBaseArchive, env, signal, pins, pinPath } = options;
  let { archivePath, projection } = options;
  const scratch = revisionScratch(treesRoot);
  try {
    if (!projection) {
      const outputDir = join(scratch, 'inputs');
      await mkdir(outputDir, { recursive: true });
      await writeRevisionDependencyInputs({ inputs, outputDir });
      projection = await inspectDependencyInputs({ installDir: outputDir });
    }
    // Another writer may have published while this request waited for admission.
    const root = await reuseRevisionDependencyRoot(options, projection);
    if (root) return root;
    const identity = projection.installIdentity;
    if (!archivePath && !await hasRevisionObjects(repoDir, descriptor.revision)) {
      if (typeof requestBaseArchive !== 'function') throw Object.assign(new Error(`[source-revision] ${descriptor.revision} needs its own installation (identity ${identity}), and this host has no Git objects or revision archive for it; prepare it through the controller's reload`), { code: REVISION_DEPENDENCIES_MISMATCH_CODE });
      archivePath = join(scratch, 'revision.tar.gz');
      await requestBaseArchive({ revision: descriptor.revision, path: archivePath, signal });
    }
    const baseDir = join(scratch, 'tree');
    await mkdir(baseDir, { recursive: true });
    await extractRevision({ repoDir, revision: descriptor.revision, outputDir: baseDir, archivePath });
    await writeRevisionDependencyInputs({ inputs, outputDir: baseDir });
    const workspaces = await readWorkspacePackages(baseDir);
    const workspaceDirs = [...workspaces.values()].map(workspace => relative(baseDir, workspace.root)).filter(Boolean);
    const install = await prepareRevisionInstall({ repoDir, baseDir, treesRoot, workspaceDirs, env, signal, pins, pinPath });
    if (install.identity !== identity) {
      throw new Error(`[source-revision] ${descriptor.revision} installed identity ${install.identity}, but its dependency inputs name ${identity}`);
    }
    console.error(`[source-revision] revision=${descriptor.revision} uses its own installation identity=${identity}`);
    return install.dir;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** The server's own Prisma layout owner. A revision that has it places its default
 * client itself, also for a borrowed installation (612af8e5162 and later). */
const SERVER_PRISMA_LAYOUT_OWNER = 'apps/server/scripts/prismaInstallLayout.mjs';
const PRISMA_CLIENT_PACKAGE = '@prisma/client';

/**
 * A revision without its own layout owner generates its default client where Prisma
 * puts one for a schema without `output`: beside the `@prisma/client` its server
 * resolves. In a capture that package is a link into the (shared) installation, so
 * generation would write into the installation. The capture takes a private copy of
 * the package at the server's resolution point first: the client is then generated,
 * stamped and carried inside the capture. Revisions with the owner are unchanged.
 * Call with the installation mounted.
 * @returns {Promise<string | null>} the capture-relative package directory it made physical
 */
export async function prepareRevisionServerClientLayout({ captureDir }) {
  if (existsSync(join(captureDir, SERVER_PRISMA_LAYOUT_OWNER))) return null;
  // Node's lookup from the server package: the first node_modules that has the package.
  let modulesDir = null;
  for (let dir = 'apps/server'; ; dir = dirname(dir)) {
    const candidate = join(dir === '.' ? '' : dir, 'node_modules');
    if (existsSync(join(captureDir, candidate, PRISMA_CLIENT_PACKAGE, 'package.json'))) { modulesDir = candidate; break; }
    if (dir === '.' || dir === '') break;
  }
  if (modulesDir === null) return null;
  const scope = join(captureDir, modulesDir, dirname(PRISMA_CLIENT_PACKAGE));
  if ((await lstat(scope)).isSymbolicLink()) {
    // A mounted scope is one link; keep its other packages linked, own only the client.
    const target = await realpath(scope);
    await rm(scope, { force: true });
    await mkdir(scope);
    for (const name of await readdir(target)) {
      await symlink(join(target, name), join(scope, name), process.platform === 'win32' ? 'junction' : 'dir');
    }
  }
  const client = join(captureDir, modulesDir, PRISMA_CLIENT_PACKAGE);
  if ((await lstat(client)).isSymbolicLink()) {
    const target = await realpath(client);
    await rm(client, { force: true });
    await cp(target, client, { recursive: true, verbatimSymlinks: true });
  }
  return join(modulesDir, PRISMA_CLIENT_PACKAGE).split(sep).join('/');
}

/**
 * The capture-relative directories a capture-owned Prisma layout adds to the server's
 * generated inputs: the private `@prisma/client` copy and every client the layout
 * places inside the capture (from each schema's generator output, or beside that
 * package). Empty when the installation owns the package: the standard generated
 * roots then hold every client.
 * @returns {string[]}
 */
export function readRevisionServerClientRoots(captureDir) {
  const root = realpathSync(captureDir);
  let packageDir;
  try { packageDir = dirname(createRequire(join(root, 'apps/server/package.json')).resolve(`${PRISMA_CLIENT_PACKAGE}/package.json`)); }
  catch (error) { if (error.code === 'MODULE_NOT_FOUND' || error.code === 'ENOENT') return []; throw error; }
  if (!isInsideDir(root, packageDir)) return [];
  const clients = resolveServerGeneratedClients({ repoDir: root })
    .filter(({ schema }) => existsSync(join(root, schema))).map(({ client }) => join(root, client))
    .filter(path => isInsideDir(root, path));
  return [...new Set([packageDir, ...clients].map(path => relative(root, path).split(sep).join('/')))];
}
