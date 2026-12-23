import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { appendFile, lstat, readFile, readdir, readlink, realpath, rm, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { dependencyOutputAffectsComponent } from '../../../../../packages/cli-common/sourceRuntimeDependencies.mjs';
import { createFileChangeObserver, DEFAULT_FILE_CHANGE_CATCH_UP_MS } from '../../../../../packages/cli-common/fileChangeObserver.mjs';
import { pathExists } from '../fs/fs.mjs';
import { readJsonIfExists, writeJsonAtomic } from '../fs/json.mjs';
import { coerceHappyMonorepoRootFromPath, getHappyStacksHomeDir } from '../paths/paths.mjs';
import { getJsonOwnerLockIdentity, isJsonOwnerFileLockActive, readJsonOwnerLockSnapshot, withJsonOwnerFileLock } from './jsonOwnerFileLock.mjs';
import { collectWorkspacePackageJsonPaths, isYarnWorkspace, parsePnpmWorkspacePackages, parsePnpmWorkspacePatchPaths,
  readWorkspacePatchPaths, workspaceManifestCandidates } from './workspace_package_manifests.mjs';
import { prepareDependencyConsumersForRefresh } from './dependency_consumers.mjs';
import { redactFailureDiagnostic } from './proc.mjs';
import { inspectUiPostinstallOutputs } from './ui_postinstall.mjs';
import { inspectPatchHashDrift, relockPatchHashes, validateRegisteredPatches } from './patch_hash_relock.mjs';
import { createWorkspaceBuildWaitNotifier } from './workspaceBuildWaitNotifier.mjs';
import { reapHistoricalTempRoots } from '../dev_targets/historical_temp_roots.mjs';
import { admitDependencyReaders, closeDependencyReaderAdmission, DEPENDENCY_LOCK_STALE_AFTER_MS, dependencyWriterEnv, hasDependencyReadLock, inheritedDependencyWriter, waitForDependencyReaders, withDependencyReadLock } from './dependency_consumption.mjs';
import { assertDependencyGenerationInstalled, createDependencyGeneration, CURRENT_GENERATION_LINK, flipDependencyGeneration, newDependencyGenerationName, resolveDependencyGenerationContainer, isDependencyGenerationManaged, moveInPlaceInstallationIntoGeneration, pruneDependencyGenerations, readCurrentDependencyGeneration, readRegisteredDependencyProcesses, retainDependencyGeneration, retargetGenerationWorkspaceLinks } from './dependency_generations.mjs';

const REFRESH_STATE_VERSION = 7;
const REFRESH_MARKER = '.happier-stack-dependencies-ready';
const dependencyWriters = new AsyncLocalStorage();

export function isDependencyRefreshDisabled(env = process.env) {
  return String(env?.HAPPIER_STACK_SKIP_REFRESH_DEPS ?? '').trim() === '1'
    || String(env?.HAPPIER_STACK_DISABLE_REFRESH_DEPS ?? '').trim() === '1';
}

export function resolveDependencyRefreshMarkerPath(installDir) {
  return join(installDir, 'node_modules', REFRESH_MARKER);
}

/** A provisioner that placed exactly the installation of `identity` at `installDir`
 * (a source revision tree mounting its pinned installation) publishes it, so readers
 * admit the tree and no refresh ever installs into it. The marker is replaced by
 * rename: a clone's hardlinked copy is never written through. */
export async function publishDependencyRefreshMarker({ installDir, identity, validationView = false }) {
  await writeJsonAtomic(resolveDependencyRefreshMarkerPath(installDir), { version: REFRESH_STATE_VERSION,
    identity, stacksNeedingRestart: [], ...(validationView ? { validationView: true } : {}) });
}

export function resolveDependencyInstallRoot(componentDir) {
  const monorepoRoot = coerceHappyMonorepoRootFromPath(componentDir);
  return monorepoRoot && existsSync(join(monorepoRoot, 'package.json')) ? monorepoRoot : componentDir;
}

export function resolveDependencyRefreshLockPath(installDir, env = process.env) {
  // Captured source trees can link the canonical installation. Their readers
  // must exclude its writer, rather than locking the source-view spelling.
  let root = resolve(installDir);
  try {
    root = realpathSync(root);
    if (lstatSync(join(root, 'node_modules')).isSymbolicLink()) {
      const target = realpathSync(join(root, 'node_modules'));
      if (!isPathInside(root, target)) root = dirname(target);
    }
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) throw error;
  }
  return checkoutDependencyRefreshLockPath(root, env);
}

function checkoutDependencyRefreshLockPath(root, env) {
  const monorepoRoot = coerceHappyMonorepoRootFromPath(root);
  if (monorepoRoot && resolve(monorepoRoot) === root) {
    return join(monorepoRoot, '.project', 'tmp', 'dependency-install.lock');
  }
  const key = createHash('sha256').update(root, 'utf8').digest('hex');
  return join(getHappyStacksHomeDir(env), 'cache', 'dependencies', `${key}.lock`);
}

export function resolveLockedInstallEnv(env = process.env, { lockPath, owner } = {}) {
  // The CLI lifecycle unpacks its runtime tools. Other workspace output owners
  // run explicitly after pnpm; they are not package-manager lifecycle builds.
  const scoped = String(env.HAPPIER_INSTALL_SCOPE ?? '').trim() ? env : { ...env, HAPPIER_INSTALL_SCOPE: 'cli' };
  return lockPath && owner ? dependencyWriterEnv(lockPath, owner, scoped) : scoped;
}

function dependencyWriterIdentity(env) {
  const invocationId = /^[a-f0-9]{32}$/u.test(env.INVOCATION_ID ?? '') ? env.INVOCATION_ID : undefined;
  let unit;
  if (process.platform === 'linux') {
    try {
      const cgroup = /^0::(.*)$/mu.exec(readFileSync('/proc/self/cgroup', 'utf8'))?.[1];
      unit = cgroup?.split('/').findLast(part => /\.(?:service|scope)$/u.test(part));
    } catch (error) {
      // The service manager's process metadata may be unavailable in containers.
      if (!['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) throw error;
    }
  }
  return { unit, invocationId };
}

/** Managed dependency writers admit ordinary readers while staging and
 * waiting for finite checkout builds. The first mutation mark closes admission
 * immediately before changing installed paths (`markDependencyMutation`). */
export async function withDependencyRefreshLock({ installDir, env = process.env, signal, wait = true, isRequired, admitReaders: admitRequested = false, waitForTemporaryView = false, replacesBorrowedView = false, checkoutLock = false }, action) {
  signal?.throwIfAborted();
  const admitReaders = !replacesBorrowedView && (admitRequested || isDependencyGenerationManaged(installDir));
  // A temporary capture owns the same gate until its borrowed mounts are
  // gone. Its successor must check writability inside that gate.
  if (!waitForTemporaryView && !replacesBorrowedView) await assertDependencyTreeWritable(installDir, { allowTemporaryView: true });
  const checkoutPath = replacesBorrowedView && checkoutDependencyRefreshLockPath(await realpath(installDir), env);
  const lockPath = checkoutLock ? checkoutPath : resolveDependencyRefreshLockPath(installDir, env);
  if (checkoutPath && checkoutPath !== lockPath && !dependencyWriters.getStore()?.get(checkoutPath)?.active) {
    // Readers before a borrowed link moves lock its lender. Readers after it
    // moves lock this checkout. Drain and exclude both for a finite replacement.
    // Descendants consume the replaced checkout, so forward its custody.
    const options = { installDir, env, signal, wait, isRequired, waitForTemporaryView, replacesBorrowedView };
    return await withDependencyRefreshLock({ ...options, checkoutLock: true },
      checkoutCustody => withDependencyRefreshLock(options, () => action(checkoutCustody)));
  }
  const inherited = dependencyWriters.getStore();
  const owner = inherited?.get(lockPath);
  if (owner?.active) return await action(owner.context);
  const inheritedWriter = inheritedDependencyWriter(lockPath, env);
  if (inheritedWriter) {
    const generation = await readJsonIfExists(`${lockPath}.generation`);
    const writer = { active: true, context: inheritedWriter, signal, wait,
      beforeGeneration: generation?.completedGeneration ?? null,
      unfinishedAtEntry: false, installationPublished: false };
    try {
      return await dependencyWriters.run(new Map([...(inherited ?? []), [lockPath, writer]]), () => action(inheritedWriter));
    } finally { writer.active = false; }
  }
  if (hasDependencyReadLock(lockPath, env)) {
    throw Object.assign(new Error('Prepare dependencies before consuming the installed tree; a reader cannot acquire mutation custody.'),
      { code: 'HSTACK_WORKSPACE_ADMISSION_ORDER' });
  }
  let observedPublication;
  let required = true;
  let judgedThisTurn = false;
  const shouldAcquire = isRequired && (async () => {
    if (await readTemporaryDependencyViewOwner(join(installDir, 'node_modules'))) return true;
    const publication = await readJsonIfExists(`${lockPath}.generation`);
    const shared = replacesBorrowedView ? await readSharedValidationView(installDir) : null;
    const completed = JSON.stringify([publication?.completedGeneration ?? null, shared?.sourceDir, shared?.ready]);
    // The existing publisher wakes all waiters. Reinspect canonical freshness
    // once per publication, not once per departing ticket or heartbeat.
    judgedThisTurn = observedPublication === undefined || completed !== observedPublication;
    if (judgedThisTurn) {
      required = await isRequired();
      observedPublication = completed;
    }
    return required;
  });
  const ownerIdentity = dependencyWriterIdentity(env);
  const reportBlockingReader = pid => { ownerIdentity.waitingForPid = pid; };
  return await withJsonOwnerFileLock(async context => {
    const recoveredView = await retireInterruptedDependencyView(installDir);
    // Replacing a finite view holds existing entries aside; it never writes through a lender.
    if (!replacesBorrowedView && (waitForTemporaryView || recoveredView)) {
      await assertDependencyTreeWritable(installDir, { allowTemporaryView: true });
    }
    // A need judged while queueing can disappear without a publication (the
    // previous holder's work, or an input edit reverted meanwhile). Judge it
    // once more at this writer's turn, before draining every consumer for
    // nothing (2026-11-16: ~20 writers drained readers and mutated nothing).
    if (isRequired && !judgedThisTurn && !await isRequired()) return undefined;
    const sharedView = await readSharedValidationView(installDir);
    if (!admitReaders || sharedView) {
      await waitForDependencyReaders({ lockPath, env, signal, wait, reportBlockingReader });
    }
    if (sharedView) await retireSharedValidationView(installDir, sharedView);
    const generationPath = `${lockPath}.generation`;
    const initialGeneration = await readJsonIfExists(generationPath);
    const beforeGeneration = initialGeneration?.generation ?? null;
    const unfinishedAtEntry = beforeGeneration !== null && beforeGeneration !== initialGeneration.completedGeneration;
    // Only a published generation can be consumed while its replacement stages.
    // During repair, readers wait on this writer instead of failing admission.
    if (admitReaders && !unfinishedAtEntry) admitDependencyReaders(lockPath, context.owner);
    const writer = { active: true, context, signal, wait, beforeGeneration, unfinishedAtEntry,
      installationPublished: false, reportBlockingReader };
    let result;
    try {
      result = await dependencyWriters.run(new Map([...(inherited ?? []), [lockPath, writer]]), () => action(context));
    } finally {
      writer.active = false;
      if (admitReaders) closeDependencyReaderAdmission(lockPath);
    }
    // A successful fresh Prisma mutation repairs an interrupted Prisma-only
    // publication. markDependencyMutation carries forward every unfinished
    // output, so a failed install or mixed repair still needs its full owner.
    const generation = await readJsonIfExists(generationPath);
    if (generation?.generation && generation.generation !== beforeGeneration
      && (!unfinishedAtEntry || writer.installationPublished || isPrismaOnlyPublication(generation))) {
      const outputsChanged = generation.outputsChanged ?? ['install'];
      await writeJsonAtomic(generationPath, { ...generation, completedGeneration: generation.generation,
        completedExpoGeneration: outputsChanged.some(output => dependencyOutputAffectsComponent(output, 'expo'))
          ? generation.generation : readCompletedExpoGeneration(generation) });
    }
    return result;
  }, {
    lockPath,
    errorLabel: 'dependency refresh lock',
    ownerIdentity,
    timeoutMs: Infinity,
    staleAfterMs: DEPENDENCY_LOCK_STALE_AFTER_MS,
    onWait: createWorkspaceBuildWaitNotifier({ env, label: 'dependency refresh', kind: 'lock' }),
    signal,
    wait,
    shouldAcquire,
  });
}

/** Finite readers share the installer's existing exclusion boundary. Acquire
 * only after capacity admission; preparation and repairs precede consumption. */
export async function withDependencyConsumption({
  installDir, env = process.env, signal, wait = true, refresh = wait, waitForPublication = false, stableCheckout = false,
}, consume) {
  if (refresh) await refreshRemoteDependenciesIfNeeded({ installDir, env, signal });
  const lockPath = resolveDependencyRefreshLockPath(installDir, env);
  if (dependencyWriters.getStore()?.get(lockPath)?.active) return await consume(env);
  const generationPath = `${lockPath}.generation`;
  let observer;
  try {
    for (;;) {
      let admissionFailure;
      try {
        return await withDependencyReadLock({
          lockPath, installDir, env, signal, wait, stableCheckout,
          onAdmit: async () => {
            const publication = await readJsonIfExists(generationPath);
            try { assertDependencyPublicationComplete(installDir, publication); }
            catch (error) { admissionFailure = { error, publication }; throw error; }
          },
        }, consume);
      } catch (error) {
        if (!wait || !waitForPublication || error !== admissionFailure?.error) throw error;
        // A queued file-map batch must survive a failed installation even when
        // repair changes no package files. Wait outside reader custody: the
        // next writer must be able to finish before this batch is admitted.
        observer ??= createFileChangeObserver([dirname(generationPath)], {
          isRelevant: (_directory, filename) => filename == null || String(filename) === basename(generationPath),
        });
        const readSnapshot = () => {
          try { return JSON.stringify(JSON.parse(readFileSync(generationPath, 'utf8'))); }
          catch (error) { if (error.code === 'ENOENT') return JSON.stringify(null); throw error; }
        };
        await observer.wait({ snapshot: JSON.stringify(admissionFailure.publication), readSnapshot,
          maxWaitMs: DEFAULT_FILE_CHANGE_CATCH_UP_MS, signal });
      }
    }
  } finally { observer?.close(); }
}

export function callerHoldsDependencyConsumption({ installDir, env = process.env }) {
  const lockPath = resolveDependencyRefreshLockPath(installDir, env);
  return hasDependencyReadLock(lockPath, env) || inheritedDependencyWriter(lockPath, env) !== null;
}

/** The publication-priority owner delegates only dependency continuation here.
 * A reader blocks a declared writer, but never an independent declared reader. */
export function callerHoldsDependencyResourceBlocking(resource, env = process.env) {
  if (!['dependency', 'dependency-input-writer'].includes(resource?.kind)) return false;
  const lockPath = resolveDependencyRefreshLockPath(resource.installDir, env);
  if (lockPath !== resolve(resource.path)) return false;
  const local = dependencyWriters.getStore()?.get(lockPath);
  const writerEnv = local?.active ? dependencyWriterEnv(lockPath, local.context.owner, env) : env;
  if (inheritedDependencyWriter(lockPath, writerEnv)) return true;
  return resource.kind === 'dependency-input-writer' && hasDependencyReadLock(lockPath, env);
}

export function isDependencyRefreshLockActive({ installDir, env = process.env }) {
  return isJsonOwnerFileLockActive(resolveDependencyRefreshLockPath(installDir, env));
}

export function isDependencyRefreshMutationActive(options) {
  return isDependencyRefreshLockActive(options);
}

/** Starters observe an already-running installer. They acquire no lock and
 * retain no dependency custody after the writer releases its own exclusion. */
export async function waitForDependencyRefreshWriter({ installDir, env = process.env, signal }) {
  signal?.throwIfAborted();
  const lockPath = resolveDependencyRefreshLockPath(installDir, env);
  if (dependencyWriters.getStore()?.get(lockPath)?.active) return false;
  if (inheritedDependencyWriter(lockPath, env)) return false;
  if (hasDependencyReadLock(lockPath, env)) return false;
  // A temporary replica view is disposable, but only a writer turn may
  // settle it. This keeps every readiness and preparation caller on one path.
  if (await readTemporaryDependencyViewOwner(join(installDir, 'node_modules'))) {
    await withDependencyRefreshLock({ installDir, env, signal }, async () => {});
  }
  // A gate may only be draining existing consumers. Readiness observes
  // installed-byte mutation, as decided by the publication owner, not a
  // request for future mutation custody.
  if (!(await readDependencyPublicationState({ installDir, env })).writerActive) return true;
  const observer = createFileChangeObserver([dirname(lockPath)], {
    isRelevant: (_directory, filename) => filename == null || String(filename) === basename(lockPath),
  });
  const startedAt = Date.now();
  const notify = createWorkspaceBuildWaitNotifier({ env, label: 'dependency refresh', kind: 'lock' });
  const readSnapshot = () => {
    if (!isJsonOwnerFileLockActive(lockPath)) return null;
    return JSON.stringify(getJsonOwnerLockIdentity(readJsonOwnerLockSnapshot(lockPath).owner ?? {}));
  };
  try {
    for (;;) {
      const snapshot = observer.capture(readSnapshot);
      if (snapshot === null) return true;
      notify({ lockPath, owner: readJsonOwnerLockSnapshot(lockPath).owner, waitedMs: Date.now() - startedAt });
      await observer.wait({ snapshot, readSnapshot, maxWaitMs: DEFAULT_FILE_CHANGE_CATCH_UP_MS, signal });
    }
  } finally { observer.close(); }
}

export async function waitForDependencyRefresh({ installDir, env = process.env, signal }) {
  await refreshRemoteDependenciesIfNeeded({ installDir, env, signal });
  if (!await waitForDependencyRefreshWriter({ installDir, env, signal })) return;
  const publication = await readJsonIfExists(`${resolveDependencyRefreshLockPath(installDir, env)}.generation`);
  assertDependencyPublicationComplete(installDir, publication);
}

/** A worker mutation takes capacity before requesting its dependency writer. */
export async function withDependencyInstallAdmission({ installDir, env, signal, isRequired, disk }, action) {
  if (process.platform !== 'linux' || String(env.HAPPIER_DEV_TARGET_EXECUTION ?? '').trim() !== '1') {
    return await action(env, signal);
  }
  const lockPath = resolveDependencyRefreshLockPath(installDir, env);
  // The writer owner reports the existing ordering error for a nested reader.
  if (hasDependencyReadLock(lockPath, env)) return await action(env, signal);
  const requireInherited = Boolean(dependencyWriters.getStore()?.get(lockPath)?.active
    || inheritedDependencyWriter(lockPath, env));
  // A repair probe reads even a previously interrupted tree under the stable
  // checkout lock. Release it before asking for mutation capacity.
  if (!requireInherited && isRequired
    && !await withDependencyReadLock({ lockPath, installDir, env, signal, stableCheckout: true }, isRequired)) return;
  const { runHostAdmittedTask } = await import('./admission_client.mjs');
  return await runHostAdmittedTask({
    className: 'dependency-install', repoDir: installDir, env, signal, requireInherited, ...disk,
  }, action);
}

async function refreshRemoteDependenciesIfNeeded({ installDir, env, signal }) {
  if (String(env.HAPPIER_DEV_TARGET_EXECUTION ?? '').trim() !== '1' || isDependencyRefreshDisabled(env)) return;
  if (!await waitForDependencyRefreshWriter({ installDir, env, signal })) return;
  const needsRefresh = async () => {
    const readiness = await inspectDependencyRefresh({ installDir, env });
    // A synced input change can recover an older failed attempt. The same
    // failed inputs remain a typed refusal until explicitly retried or edited.
    return readiness.required && readiness.installedIdentity !== null
      && readiness.failedInstallIdentity !== readiness.installIdentity
      && String(readiness.dependencyIdentity.packageManager).startsWith('pnpm@');
  };
  if (!await needsRefresh()) return;
  const { ensureDepsInstalled } = await import('./pm.mjs');
  // Concurrent consumers share success and failure through the existing writer.
  await withDependencyInstallAdmission({ installDir, env, signal }, async (env, signal) =>
    await withDependencyRefreshLock({ installDir, env, signal, isRequired: needsRefresh }, async () => {
      if (await needsRefresh()) {
        await ensureDepsInstalled(installDir, 'remote source runtime', { env, signal, prepareComponentOutputs: false });
      }
    }));
}

function isPathInside(rootPath, candidatePath) {
  const path = relative(resolve(rootPath), resolve(candidatePath));
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`));
}

/** The lender's node_modules path when the root or a scope borrows another tree, else null. */
export async function inspectBorrowedNodeModulesLink(installDir) {
  const nodeModules = join(installDir, 'node_modules');
  try {
    const root = await realpath(installDir);
    if ((await lstat(nodeModules)).isSymbolicLink()) {
      const target = await realpath(nodeModules);
      if (!isPathInside(root, target)) return target;
    }
    // A real root can still lend writable scope directories to pnpm's hoisted
    // linker. It imports pristine packages before linking workspaces; if that
    // later step fails, patch overlays never run (DEP-PATCH-LOSS-ROOT-1128).
    // Ordinary package/workspace links are leaves, not shared scope containers.
    for (const entry of await readdir(nodeModules, { withFileTypes: true })) {
      if (!entry.name.startsWith('@') || !entry.isSymbolicLink()) continue;
      const scope = join(nodeModules, entry.name);
      if (!isPathInside(root, await realpath(scope))) {
        return dirname(resolve(nodeModules, await readlink(scope)));
      }
    }
    return null;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return null;
    throw error;
  }
}

function dependenciesBorrowed(installDir, linkTarget) {
  return Object.assign(new Error(`Dependencies at ${installDir} are borrowed from ${linkTarget}; prepare dependencies in their owning checkout or use a separate installation.`),
    { code: 'HAPPIER_DEPENDENCIES_BORROWED', installDir, linkTarget });
}

export function isRoutedCommandScratch(path) {
  return process.platform === 'linux' && typeof path === 'string' && dirname(path) === '/var/tmp'
    && /^hstack-[a-zA-Z0-9]{6}$/.test(basename(path));
}

export function temporaryDependencyViewMarker(modules) {
  return join(modules, '.happier-validation-dependency-view');
}

async function readTemporaryDependencyViewOwner(modules) {
  if (process.platform !== 'linux') return null;
  try {
    const info = await lstat(modules);
    if (!info.isDirectory() || info.uid !== process.getuid()) return null;
    const owner = await readlink(temporaryDependencyViewMarker(modules));
    return isRoutedCommandScratch(owner) ? owner : null;
  } catch (error) {
    if (['ENOENT', 'EINVAL', 'ENOTDIR'].includes(error.code)) return null;
    throw error;
  }
}

/** A retained validation view projects one immutable install into a command
 * replica. Only the checkout writer may replace its marked scope paths. */
export async function readSharedValidationView(installDir) {
  if (process.platform !== 'linux') return null;
  const modules = join(installDir, 'node_modules');
  const marker = temporaryDependencyViewMarker(modules);
  let view;
  try {
    const root = await lstat(modules);
    if (!root.isDirectory() || root.uid !== process.getuid?.()) return null;
    const info = await lstat(marker);
    if (!info.isFile() || info.uid !== root.uid) return null;
    view = JSON.parse(await readFile(marker, 'utf8'));
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) return null;
    throw error;
  }
  if (!view || !/^[a-f0-9]{64}$/u.test(view.identity) || typeof view.sourceDir !== 'string'
    || !isAbsolute(view.sourceDir) || !Array.isArray(view.scopeDirs)
    || !view.scopeDirs.every(dir => typeof dir === 'string' && dir !== '' && !isAbsolute(dir)
      && !dir.split(/[\\/]/u).some(part => part === '.' || part === '..'))) {
    throw new Error(`Invalid shared validation dependency view at ${marker}`);
  }
  return view;
}

async function retireSharedValidationView(installDir, view) {
  const rootModules = join(installDir, 'node_modules');
  // The writer drained readers. Withdraw readiness before removing any scope
  // so an interrupted retirement can only be repaired by the next writer.
  if (view.ready) await writeJsonAtomic(temporaryDependencyViewMarker(rootModules), { ...view, ready: false });
  const repo = await realpath(installDir);
  for (const dir of view.scopeDirs) {
    const modules = join(installDir, dir, 'node_modules');
    const project = await realpath(dirname(modules)).catch(error => {
      if (['ENOENT', 'ENOTDIR'].includes(error.code)) return null;
      throw error;
    });
    if (project === null || !isPathInside(repo, project)) continue;
    const info = await lstat(modules).catch(error => {
      if (['ENOENT', 'ENOTDIR'].includes(error.code)) return null;
      throw error;
    });
    if (!info?.isDirectory()) continue;
    const marker = await readlink(temporaryDependencyViewMarker(modules)).catch(error => {
      if (['ENOENT', 'EINVAL', 'ENOTDIR'].includes(error.code)) return null;
      throw error;
    });
    if (marker === view.identity) await rm(modules, { recursive: true, force: true });
  }
  await rm(rootModules, { recursive: true, force: true });
}

/** The caller owns replica mutation custody. Command scratch owns the
 * running process lifetime, including descendants of a killed borrower. */
async function retireInterruptedDependencyView(installDir) {
  const rootModules = join(installDir, 'node_modules');
  const owner = await readTemporaryDependencyViewOwner(rootModules);
  if (!owner) return false;
  await reapHistoricalTempRoots(dirname(owner), '/proc', { candidateNames: [basename(owner)], minimumAgeMs: null });
  if (await pathExists(owner)) {
    throw Object.assign(new Error(`Borrowed dependency view still has command custody at ${owner}`), {
      code: 'HAPPIER_DEPENDENCY_VIEW_BUSY',
    });
  }
  const manifests = await collectWorkspacePackageJsonPaths(installDir);
  const modules = [...manifests.map(path => join(dirname(path), 'node_modules')), rootModules];
  // The root marker is the recovery entry point. Remove it after the scopes.
  for (const path of new Set(modules)) {
    if (await readTemporaryDependencyViewOwner(path) !== owner) continue;
    await rm(path, { recursive: true, force: true });
    console.error(`[dev-targets] retired an interrupted dependency view at ${path}`);
  }
  return true;
}

async function assertDependencyTreeWritable(installDir, { allowTemporaryView = false } = {}) {
  const target = await inspectBorrowedNodeModulesLink(installDir);
  const shared = await readSharedValidationView(installDir);
  if (shared && allowTemporaryView) return;
  if (target && allowTemporaryView && await readTemporaryDependencyViewOwner(join(installDir, 'node_modules'))) return;
  if (shared || target) throw dependenciesBorrowed(installDir, shared?.sourceDir ?? target);
}

function dependencyInputIdentityPath({ installDir, componentDir, inputPath }) {
  for (const [domain, root] of [['install', installDir], ['component', componentDir]]) {
    if (isPathInside(root, inputPath)) return `${domain}:${relative(resolve(root), resolve(inputPath)).split(sep).join('/') || '.'}`;
  }
  throw new Error(`Dependency input is outside its installation and component roots: ${inputPath}`);
}

const manifestInstallFields = [
  'name', 'version', 'private', 'dependencies', 'devDependencies', 'optionalDependencies',
  'peerDependencies', 'peerDependenciesMeta', 'bin', 'workspaces', 'resolutions', 'overrides',
  'packageManager', 'engines', 'os', 'cpu', 'flat', 'bundleDependencies', 'bundledDependencies',
];

function stableJson(value) {
  if (Array.isArray(value)) return value.map(stableJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableJson(value[key])]));
  }
  return value;
}

function manifestInstallDigest(bytes, { root }) {
  const manifest = JSON.parse(bytes.toString('utf8'));
  const inputs = Object.fromEntries(manifestInstallFields.filter(field => Object.hasOwn(manifest, field))
    .map(field => [field, manifest[field]]));
  if (manifest.directories?.bin != null) inputs.directories = { bin: manifest.directories.bin };
  const scripts = Object.fromEntries(['preinstall', 'install', 'postinstall', ...(root ? ['prepublish', 'prepare'] : [])]
    .filter(stage => Object.hasOwn(manifest.scripts ?? {}, stage)).map(stage => [stage, manifest.scripts[stage]]));
  if (Object.keys(scripts).length) inputs.scripts = scripts;
  return createHash('sha256').update(JSON.stringify(stableJson(inputs))).digest('hex');
}

function dependencyFileInput(path, bytes, manifest) {
  return { path, kind: 'file', digest: createHash('sha256').update(bytes).digest('hex'),
    ...(manifest ? { installDigest: manifestInstallDigest(bytes, { root: path === 'install:package.json' }) } : {}) };
}

function dependencyInputPlan(installDir, workspaceManifests, patches) {
  const root = resolve(installDir, 'package.json');
  const fixed = new Set([root, resolve(installDir, 'pnpm-workspace.yaml'), resolve(installDir, 'pnpm-lock.yaml'),
    ...patches.map(path => resolve(installDir, path))]);
  const manifests = new Set([root, ...workspaceManifests.map(path => resolve(path))]);
  return { root, fixed, manifests, inputPaths: [...new Set([...fixed, ...manifests])].sort() };
}

// A Git offer has no checkout. Use the same input plan and fingerprints as
// the mounted tree, reading all candidate files in one batch. Only absent
// workspace manifests are skipped. Missing fixed inputs are part of the key.
export async function inspectDependencyTreeInputs({ installDir, workspace, directories, readFiles, optionalPackages = false }) {
  const candidates = await workspaceManifestCandidates('', parsePnpmWorkspacePackages(workspace, undefined, { optional: optionalPackages }), directories);
  const { root, fixed, manifests, inputPaths } = dependencyInputPlan(installDir,
    candidates.map(path => resolve(installDir, path)), parsePnpmWorkspacePatchPaths(workspace));
  const paths = inputPaths.map(path => relative(installDir, path).split(sep).join('/'));
  const files = readFiles(paths);
  const snapshot = [];
  let manifest;
  for (const [index, inputPath] of inputPaths.entries()) {
    const bytes = files[index];
    if (!bytes && !fixed.has(inputPath)) continue;
    const path = dependencyInputIdentityPath({ installDir, componentDir: installDir, inputPath });
    snapshot.push(bytes ? dependencyFileInput(path, bytes, manifests.has(inputPath)) : { path, kind: 'missing' });
    if (inputPath === root && bytes) manifest = JSON.parse(bytes);
  }
  return { paths, inputSnapshot: snapshot.sort((a, b) => a.path.localeCompare(b.path)),
    dependencyIdentity: dependencyRuntimeIdentity(manifest) };
}

async function readInputSnapshot({ installDir, componentDir }) {
  const monorepoRoot = coerceHappyMonorepoRootFromPath(componentDir);
  const workspaceConfig = join(installDir, 'pnpm-workspace.yaml');
  const fullWorkspace = monorepoRoot && resolve(installDir) === resolve(monorepoRoot);
  const workspaceManifests = fullWorkspace || await pathExists(workspaceConfig)
    ? await collectWorkspacePackageJsonPaths(installDir, { optional: !fullWorkspace })
    : resolve(installDir) === resolve(componentDir) ? [] : [join(componentDir, 'package.json')];
  const { inputPaths, manifests } = dependencyInputPlan(installDir, workspaceManifests, await readWorkspacePatchPaths(installDir));
  if (resolve(componentDir) !== resolve(installDir)) manifests.add(resolve(join(componentDir, 'package.json')));
  const snapshot = [];
  const visit = async inputPath => {
    const path = dependencyInputIdentityPath({ installDir, componentDir, inputPath });
    const info = await lstat(inputPath).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (!info) snapshot.push({ path, kind: 'missing' });
    else if (info.isFile()) {
      const bytes = await readFile(inputPath);
      snapshot.push(dependencyFileInput(path, bytes, manifests.has(resolve(inputPath))));
    } else if (info.isSymbolicLink()) {
      snapshot.push({ path, kind: 'symlink', targetDigest: createHash('sha256').update(await readlink(inputPath)).digest('hex') });
    } else if (info.isDirectory()) {
      snapshot.push({ path, kind: 'directory' });
      for (const entry of (await readdir(inputPath)).sort()) await visit(join(inputPath, entry));
    } else snapshot.push({ path, kind: 'other', size: Number(info.size) });
  };
  for (const path of inputPaths) await visit(path);
  return { inputPaths, inputSnapshot: snapshot.sort((a, b) => a.path.localeCompare(b.path)) };
}

async function resolveDependencyIdentity({ installDir, runtimeIdentity }) {
  const manifest = await readJsonIfExists(join(installDir, 'package.json'));
  return dependencyRuntimeIdentity(manifest, runtimeIdentity);
}

function dependencyRuntimeIdentity(manifest, runtimeIdentity) {
  return {
    packageManager: runtimeIdentity?.packageManager ?? manifest?.packageManager ?? 'unknown',
    nodeAbi: runtimeIdentity?.nodeAbi ?? process.versions.modules ?? 'unknown',
    platform: runtimeIdentity?.platform ?? process.platform,
    architecture: runtimeIdentity?.architecture ?? process.arch,
  };
}

export function dependencyInputsIdentity(identity, inputs) {
  const projected = inputs.map(({ installDigest, digest, ...entry }) => ({
    ...entry, ...(installDigest != null ? { installDigest } : digest != null ? { digest } : {}),
  }));
  return createHash('sha256').update(JSON.stringify(stableJson({ identity, inputs: projected }))).digest('hex');
}

async function inspectSelfReferentialNodeModulesLink(installDir) {
  const nodeModules = join(installDir, 'node_modules');
  const candidatePath = join(nodeModules, 'node_modules');
  try {
    if (!(await lstat(candidatePath)).isSymbolicLink()) return null;
    const [root, candidate] = await Promise.all([realpath(nodeModules), realpath(candidatePath)]);
    return root === candidate ? candidatePath : null;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return null;
    throw error;
  }
}

/** Identity of the requested install, independent of any currently mounted tree. */
export async function inspectDependencyInputs({ installDir, componentDir = installDir, runtimeIdentity }) {
  const { inputPaths, inputSnapshot } = await readInputSnapshot({ installDir, componentDir });
  const dependencyIdentity = await resolveDependencyIdentity({ installDir, runtimeIdentity });
  const installIdentity = dependencyInputsIdentity(dependencyIdentity, inputSnapshot);
  return { inputPaths, inputSnapshot, dependencyIdentity, installIdentity };
}

/** pnpm rewrites the installed tree's `.modules.yaml` on every install it runs.
 * The publication records its digest, so a tree an install outside this owner
 * changed (2026-12-14: a scratch's `pnpm exec` auto-installed through its
 * linked node_modules into mac-host's current generation, pruning it to one
 * project) is no longer admitted and the next consumer refreshes it. */
async function readInstalledModulesDigest(installDir) {
  const modules = join(installDir, 'node_modules');
  const generation = join(modules, CURRENT_GENERATION_LINK);
  const path = join(existsSync(generation) ? generation : modules, '.modules.yaml');
  try { return createHash('sha256').update(await readFile(path)).digest('hex'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function installedModulesChangedOutsideOwner(installDir, marker) {
  // Publications recorded before this digest existed stay admitted by identity.
  return typeof marker?.modulesDigest === 'string'
    && await readInstalledModulesDigest(installDir) !== marker.modulesDigest;
}

async function callerHoldsRoutedDependencyView(installDir, env) {
  const commandScratch = env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP;
  if (!isRoutedCommandScratch(commandScratch)) return false;
  const owningLock = resolveDependencyRefreshLockPath(installDir, env);
  const writerLease = inheritedDependencyWriter(owningLock, env);
  if (!(writerLease || hasDependencyReadLock(owningLock, env))) return false;
  const shared = await readSharedValidationView(installDir);
  if (shared?.ready && shared.sourceDir === env.HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR) return true;
  return Boolean(writerLease && await readTemporaryDependencyViewOwner(join(installDir, 'node_modules')) === commandScratch);
}

export async function inspectDependencyRefresh({ installDir, componentDir = installDir, runtimeIdentity, env = process.env }) {
  const borrowedNodeModulesTarget = await inspectBorrowedNodeModulesLink(installDir);
  const routedBorrowedView = await callerHoldsRoutedDependencyView(installDir, env);
  const mountedMarkerPath = resolveDependencyRefreshMarkerPath(installDir);
  const localMarker = await readJsonIfExists(mountedMarkerPath);
  const retainedWithoutCustody = localMarker?.validationView === true && !routedBorrowedView;
  // Workspace builds mount an admitted install and carry its source owner.
  // An unrelated ancestor's capture does not admit a retained replica view.
  const captureSource = !retainedWithoutCustody && (borrowedNodeModulesTarget !== null || routedBorrowedView)
    ? String(env.HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR ?? '').trim() : '';
  const { inputPaths, inputSnapshot, dependencyIdentity, installIdentity } = await inspectDependencyInputs({
    installDir, componentDir, runtimeIdentity,
  });
  // A frozen basis can publish readiness on the mount. A view of the worker's
  // own installation still reads the worker publication.
  const mountedPublication = routedBorrowedView ? localMarker : null;
  const markerPath = !mountedPublication && captureSource ? resolveDependencyRefreshMarkerPath(captureSource) : mountedMarkerPath;
  const marker = markerPath === mountedMarkerPath ? localMarker : await readJsonIfExists(markerPath);
  // A borrower must observe the publisher's unfinished mutation, rather than
  // treating the absence of its own generation as proof of completion.
  const lockPath = resolveDependencyRefreshLockPath(captureSource || (borrowedNodeModulesTarget ? dirname(borrowedNodeModulesTarget) : installDir), env);
  const generation = mountedPublication ? null : await readJsonIfExists(`${lockPath}.generation`);
  const writer = dependencyWriters.getStore()?.get(lockPath);
  // Previous failed or interrupted attempts remain unproven even when the
  // install inputs did not change. Nested checks may consume this writer's
  // marked attempt, but acquiring a new lock cannot bless an older failure.
  const currentWriterAttempt = writer?.active && generation?.generation !== writer.beforeGeneration;
  const unfinishedMutation = generation?.generation != null
    && generation.generation !== generation.completedGeneration && !currentWriterAttempt;
  const selfReferentialNodeModulesLinkPath = await inspectSelfReferentialNodeModulesLink(installDir);
  const installedIdentity = marker?.version === REFRESH_STATE_VERSION && typeof marker.identity === 'string'
    && !retainedWithoutCustody ? marker.identity : null;
  const modulesChangedOutsideOwner = !mountedPublication
    && await installedModulesChangedOutsideOwner(captureSource || installDir, marker);
  const admitted = await pathExists(join(installDir, 'node_modules'))
    && installedIdentity !== null && !modulesChangedOutsideOwner
    && selfReferentialNodeModulesLinkPath === null && !unfinishedMutation;
  const required = !admitted || (!captureSource && marker.identity !== installIdentity);
  if (required && !retainedWithoutCustody && (borrowedNodeModulesTarget !== null || routedBorrowedView)) {
    throw dependenciesBorrowed(installDir, borrowedNodeModulesTarget ?? captureSource);
  }
  // A failed generation install never switched generations: the live tree is
  // complete, yet the same inputs must not be retried by every consumer.
  return { admitted, required, installedIdentity, routedBorrowedView, modulesChangedOutsideOwner,
    failedInstallIdentity: unfinishedMutation || generation?.installationFailure?.liveTreeIntact
      ? generation?.installationFailure?.inputIdentity ?? null : null,
    inputPaths, inputSnapshot, dependencyIdentity, installIdentity, markerPath, selfReferentialNodeModulesLinkPath };
}

function dependenciesNeedRefresh(installDir, reason, detail = '') {
  return Object.assign(new Error(`[local] dependencies need refresh at ${installDir} (${reason}${detail ? `: ${detail}` : ''}). Retry through the owning dependency preparation entry point.`),
    { code: 'HAPPIER_DEPENDENCIES_NEED_REFRESH', reason, installDir });
}

function isPrismaOnlyPublication(publication) {
  return !publication.installationFailure && publication.outputsChanged?.length === 1
    && publication.outputsChanged[0] === 'server-generated-client:prisma';
}

function assertDependencyPublicationComplete(installDir, publication) {
  if (publication?.generation == null || publication.generation === publication.completedGeneration) return;
  if (publication.installationFailure) throw dependencyInstallationFailure(publication.installationFailure);
  const error = dependenciesNeedRefresh(installDir, 'unfinished-installation');
  if (isPrismaOnlyPublication(publication)) error.unfinishedOutput = publication.outputsChanged[0];
  throw error;
}

async function assertMandatoryOutputsReady({ installDir, componentDir, env, signal }) {
  const uiDir = join(installDir, 'apps', 'ui');
  for (const dir of new Set([uiDir, componentDir])) {
    const failures = await inspectUiPostinstallOutputs(dir, installDir, { env, signal });
    if (failures.length) throw dependenciesNeedRefresh(installDir, 'ui-postinstall-incomplete', failures.join('; '));
  }
  const { ensureServerGeneratedProviderOutputs } = await import('./pm.mjs');
  try {
    await ensureServerGeneratedProviderOutputs(join(installDir, 'apps', 'server'), installDir, { env, quiet: true, checkOnly: true, signal });
  } catch { signal?.throwIfAborted(); throw dependenciesNeedRefresh(installDir, 'prisma-outputs-incomplete'); }
}

export async function assertDependenciesReady({ installDir, componentDir = installDir, env = process.env, runtimeIdentity, signal, onInstalledDependenciesReady }) {
  await waitForDependencyRefreshWriter({ installDir, env, signal });
  const isYarnPredecessor = isYarnWorkspace(await readJsonIfExists(join(installDir, 'package.json')));
  const inspect = isYarnPredecessor
    ? (await import(pathToFileURL(join(installDir, 'apps/stack/scripts/utils/proc/dependency_refresh.mjs')).href)).inspectDependencyRefresh
    : inspectDependencyRefresh;
  const readiness = await inspect({ installDir, componentDir, runtimeIdentity, env });
  if (readiness.required) {
    const publication = await readJsonIfExists(`${resolveDependencyRefreshLockPath(installDir, env)}.generation`);
    assertDependencyPublicationComplete(installDir, publication);
    throw dependenciesNeedRefresh(installDir, 'stale-or-unadmitted');
  }
  if (!isYarnPredecessor) {
    await onInstalledDependenciesReady?.();
    await assertMandatoryOutputsReady({ installDir, componentDir, env, signal });
  }
  return readiness;
}

function readCompletedExpoGeneration(generation) {
  // The active pre-change development writer publishes only the global pair.
  // Preserve that conservative meaning until its next producer-owned write.
  return generation?.completedExpoGeneration !== undefined
    ? generation.completedExpoGeneration : generation?.completedGeneration ?? null;
}

/** @typedef {'install' | 'ui-dependency-outputs' | 'server-generated-client:prisma'} DependencyOutput */

/** @param {{ installDir: string, env?: NodeJS.ProcessEnv, output?: DependencyOutput }} options */
export async function markDependencyMutation({ installDir, env = process.env, output = 'install' }) {
  await assertDependencyTreeWritable(installDir);
  const lockPath = resolveDependencyRefreshLockPath(installDir, env);
  const generationPath = `${lockPath}.generation`;
  const previous = await readJsonIfExists(generationPath);
  const writer = dependencyWriters.getStore()?.get(lockPath);
  // The writer turn already excludes new checkout builds. Ordinary readers
  // can use the current generation until the installed paths are about to change.
  if (writer?.active) {
    if (isDependencyGenerationManaged(installDir)) {
      await waitForDependencyReaders({ lockPath, env, signal: writer.signal, wait: writer.wait, stableCheckoutOnly: true,
        reportBlockingReader: writer.reportBlockingReader });
    }
    closeDependencyReaderAdmission(lockPath);
  }
  // A later repair cannot hide consumed outputs left incomplete by a previous writer.
  const hasUnfinishedOutputs = previous?.generation != null && previous.generation !== previous.completedGeneration;
  const outputsChanged = hasUnfinishedOutputs ? previous.outputsChanged ?? ['install'] : [];
  await writeJsonAtomic(generationPath, { generation: randomUUID(), completedGeneration: previous?.completedGeneration ?? null,
    completedExpoGeneration: readCompletedExpoGeneration(previous),
    ...(output !== 'install' && previous?.installationFailure
      ? { installationFailure: previous.installationFailure } : {}),
    ...(output !== 'install' && previous?.patchHashRelock ? { patchHashRelock: previous.patchHashRelock } : {}),
    outputsChanged: [...new Set([...outputsChanged, output])] });
}

const INSTALLER_OUTPUT_TAIL_LINES = 5;

// The installer's own report, reduced to the reason a reader acts on. pnpm 12
// (pacquet) prints a miette report: `× headline`, then a `├─▶`/`╰─▶` cause
// chain wrapped at the terminal width, usually without an ERR_PNPM_* code.
// Earlier pnpm prints `ERR_PNPM_<CODE>  reason` as its last lines.
function summarizeInstallerOutput(output) {
  const lines = redactFailureDiagnostic(output).split(/\r?\n/u);
  const headline = lines.findLastIndex(line => /^\s*(?:Error:\s*)?×\s/u.test(line));
  if (headline === -1) {
    const tail = lines.map(line => line.trim()).filter(Boolean).slice(-INSTALLER_OUTPUT_TAIL_LINES);
    return tail.length ? tail.join(' | ') : null;
  }
  const causes = [lines[headline].replace(/^\s*(?:Error:\s*)?×\s*/u, '').trim()];
  for (const line of lines.slice(headline + 1)) {
    if (!/^\s/u.test(line) || !line.trim()) break;
    const cause = line.match(/^\s*[│ ]*(?:[├╰]─▶\s*|(?=help:))(.*)$/u);
    if (cause) { causes.push(cause[1].trim()); continue; }
    const segment = line.replace(/^\s*│?\s*/u, '').trim();
    const previous = causes.at(-1);
    // Wrapping drops the space at a word break, but breaks a path after `/`
    // and a word longer than the width (a digest) anywhere, without one.
    const unbroken = previous.endsWith('/') || (previous.match(/\S+$/u)?.[0].length ?? 0) >= 40;
    causes[causes.length - 1] = `${previous}${unbroken ? '' : ' '}${segment}`;
  }
  return causes.filter(Boolean).join(': ');
}

function installerFailureDiagnostic(error) {
  // A persisted record replays its stored diagnostic; it carries no output.
  if (error && Object.hasOwn(error, 'diagnostic')) return error.diagnostic ?? null;
  if (error?.stderr != null || error?.stdout != null) {
    return summarizeInstallerOutput(String(error.stderr ?? '').trim() ? error.stderr : error.stdout);
  }
  // `run()` appends the captured child output (already redacted) to its message.
  const message = String(error?.message ?? '');
  const childOutput = message.match(/\n\[stderr\]\n([\s\S]*)$/u)?.[1] ?? message.match(/\n\[stdout\]\n([\s\S]*)$/u)?.[1];
  return summarizeInstallerOutput(childOutput ?? message);
}

export function dependencyInstallationFailure(error) {
  if (error?.code === 'HAPPIER_DEPENDENCY_REFRESH_FAILED' || error?.name === 'AbortError') return error;
  const pnpmErrorCode = [error?.pnpmErrorCode, error?.code, error?.stdout, error?.stderr, error?.message]
    .map(value => String(value ?? '').match(/\bERR_PNPM_[A-Z0-9_]+\b/u)?.[0]).find(Boolean) ?? null;
  const diagnostic = installerFailureDiagnostic(error);
  return Object.assign(new Error(`Dependency installation failed (${pnpmErrorCode ?? 'installer-error'})${diagnostic ? `: ${diagnostic}` : ''}; fix the reported pnpm input error and retry.`, { cause: error }),
    { code: 'HAPPIER_DEPENDENCY_REFRESH_FAILED', pnpmErrorCode, diagnostic });
}

export async function removeInstalledDependencyQuarantine(installDir) {
  const monorepoRoot = coerceHappyMonorepoRootFromPath(installDir);
  const workspaceManifests = monorepoRoot && resolve(monorepoRoot) === resolve(installDir)
    ? await collectWorkspacePackageJsonPaths(monorepoRoot) : [];
  for (const root of new Set([installDir, ...workspaceManifests.map(path => dirname(path))])) {
    const modulesDir = join(root, 'node_modules');
    const info = await lstat(modulesDir).catch(error => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
      throw error;
    });
    // pnpm quarantines unrecorded packages during hoisted installation. Once
    // installation and output preparation succeed, those copies are obsolete.
    // Never follow a workspace's borrowed dependency tree or scan nested repos.
    if (info?.isDirectory()) await rm(join(modulesDir, '.ignored'), { recursive: true, force: true });
  }
}

// The marker keeps the inputs it was installed from, so the next
// regeneration can name exactly what changed.
export function installInputFingerprints(inputSnapshot) {
  return Object.fromEntries(inputSnapshot.map(entry => [entry.path,
    entry.installDigest ?? entry.digest ?? entry.targetDigest ?? entry.kind]));
}

/** One line per regeneration in `<lock>.history`: why it ran and which
 * install inputs or toolchain identity fields changed since the installed
 * publication. Diagnostic only; a failed write never blocks the install. */
async function recordDependencyRegeneration({ lockPath, before, force }) {
  try {
    const marker = await readJsonIfExists(before.markerPath);
    const previous = marker?.inputs && typeof marker.inputs === 'object' ? marker.inputs : null;
    const current = installInputFingerprints(before.inputSnapshot);
    const changedInputs = previous
      ? [...new Set([...Object.keys(previous), ...Object.keys(current)])].filter(path => previous[path] !== current[path]).sort()
      : null;
    const changedIdentity = Object.fromEntries(Object.entries(before.dependencyIdentity)
      .filter(([key, value]) => marker?.dependencyIdentity && marker.dependencyIdentity[key] !== value)
      .map(([key, value]) => [key, { from: marker.dependencyIdentity[key] ?? null, to: value }]));
    const reason = force ? 'forced' : before.modulesChangedOutsideOwner
      ? 'installed-modules-changed-outside-owner' : !before.admitted
      ? before.installedIdentity === null ? 'no-admitted-publication' : 'unfinished-mutation-or-missing-tree'
      : 'inputs-changed';
    const record = JSON.stringify({ at: new Date().toISOString(), pid: process.pid, reason,
      from: before.installedIdentity, to: before.installIdentity, changedInputs, changedIdentity, runtime: before.dependencyIdentity });
    await appendFile(`${lockPath}.history`, `${record}\n`);
    return record;
  } catch (error) {
    console.error(`[local] could not record dependency regeneration: ${error.message}`);
  }
}

export async function withDependencyRefresh({
  installDir, componentDir = installDir, env = process.env, onDependenciesReady = null,
  runtimeIdentity, refreshExisting = true, force = false, signal, generationInstall = false,
}, refresh) {
  if (typeof refresh !== 'function') throw new TypeError('withDependencyRefresh requires a refresh callback');
  if (onDependenciesReady != null && typeof onDependenciesReady !== 'function') {
    throw new TypeError('withDependencyRefresh requires onDependenciesReady to be a function when provided');
  }
  signal?.throwIfAborted();
  if (!force && onDependenciesReady === null && hasDependencyReadLock(resolveDependencyRefreshLockPath(installDir, env), env)) {
    // A nested warm consumer verifies readiness without requesting a write.
    // Its containing preparation owner must repair before admitting readers.
    await assertDependenciesReady({ installDir, componentDir, env, runtimeIdentity, signal });
    return { refreshed: false, reason: 'up-to-date' };
  }
  const canInstall = refreshExisting && !isDependencyRefreshDisabled(env);
  await waitForDependencyRefreshWriter({ installDir, env, signal });
  if (!force) {
    // Readiness waits only for actual publication mutation. A gate that is
    // merely draining consumers does not prevent canonical input inspection,
    // and an unchanged result never needs mutation custody.
    const readiness = await inspectDependencyRefresh({ installDir, componentDir, runtimeIdentity, env });
    if (!readiness.required || (!canInstall && readiness.selfReferentialNodeModulesLinkPath === null)) {
      if (onDependenciesReady) {
        // Keep the provisioner's borrowed-tree policy without taking writer
        // custody for a readiness callback that may perform no mutation.
        await assertDependencyTreeWritable(installDir);
        signal?.throwIfAborted();
        await onDependenciesReady({ env, signal });
      }
      signal?.throwIfAborted();
      return { refreshed: false, reason: readiness.required ? 'refresh-disabled' : 'up-to-date' };
    }
  }
  let readinessUnderWriter = false;
  let skippedReadiness;
  // `generationInstall`: the refresh callback installs into `installCwd` and
  // calls `publishInstallation()` once that installation is complete. A
  // generation-managed tree installs beside the live one and admits readers
  // during staging. Only finite checkout readers drain before switching paths.
  const generations = generationInstall && isDependencyGenerationManaged(installDir);
  let pruneAfterRelease = false;
  const refreshWithWriter = async (env, signal) => await withDependencyRefreshLock({ installDir, env, signal, admitReaders: generations,
    isRequired: force ? undefined : async () => {
      const readiness = await inspectDependencyRefresh({ installDir, componentDir, runtimeIdentity, env });
      skippedReadiness = readiness;
      return (readiness.required && canInstall) || readiness.selfReferentialNodeModulesLinkPath !== null;
    },
  }, async context => {
    let before = await inspectDependencyRefresh({ installDir, componentDir, runtimeIdentity, env });
    if (!force && !before.required && onDependenciesReady === null) return { refreshed: false, reason: 'up-to-date' };
    const willInstall = canInstall && (force || before.required);
    const willRepairLink = before.selfReferentialNodeModulesLinkPath !== null;
    if (!willInstall && !willRepairLink) return { refreshed: false, reason: before.required ? 'refresh-disabled' : 'up-to-date' };
    const regeneration = willInstall ? await recordDependencyRegeneration({ lockPath: context.lockPath, before, force }) : undefined;
    const { stacksNeedingRestart } = willInstall
      ? await prepareDependencyConsumersForRefresh({ installDir, env }) : { stacksNeedingRestart: [] };
    // Cold installation/link repair retains its publication boundary. Warm
    // output inspection runs outside it; output owners exclude actual repairs.
    if ((willInstall && !generations) || willRepairLink) await markDependencyMutation({ installDir, env });
    let repaired = false;
    if (willRepairLink) {
      await unlink(before.selfReferentialNodeModulesLinkPath);
      repaired = true;
      before = await inspectDependencyRefresh({ installDir, componentDir, runtimeIdentity, env });
    }
    const didRefresh = canInstall && (force || before.required);
    const installEnv = resolveLockedInstallEnv(env, context);
    let generation = null;
    let published = !generations;
    const runRefresh = async () => {
      if (!generations) return await refresh({ env: installEnv, signal });
      // Readers prune outside the writer: pin the generation being installed,
      // before it exists, until this attempt ends (2026-11-18 14:49Z: departing
      // readers removed it mid-install). Any pruner honours a live retention record.
      const name = newDependencyGenerationName();
      const installing = retainDependencyGeneration(`${context.lockPath}.readers`, name, [process.pid]);
      const publishInstallation = async () => {
        if (published) return;
        await assertDependencyGenerationInstalled(generation);
        await retargetGenerationWorkspaceLinks(installDir, generation);
        for (const project of ['', ...generation.projects]) {
          await rm(join(generation.genRoot, project, 'node_modules', '.ignored'), { recursive: true, force: true });
        }
        // Stacks running on this checkout keep the generation they run on: the
        // replaced one, unless they already registered the generation they started on.
        const replaced = readCurrentDependencyGeneration(installDir);
        if (replaced) {
          const registered = readRegisteredDependencyProcesses(`${context.lockPath}.readers`);
          retainDependencyGeneration(`${context.lockPath}.readers`, replaced,
            (await prepareDependencyConsumersForRefresh({ installDir, env })).processes.filter(pid => !registered.has(pid)));
        }
        await markDependencyMutation({ installDir, env });
        // Published before the first path flips: a switch interrupted midway
        // leaves live paths naming this generation, so it must never be removed.
        published = true;
        pruneAfterRelease = true;
        await flipDependencyGeneration(installDir, generation);
      };
      try {
        generation = await createDependencyGeneration(installDir, { name });
        await refresh({ env: installEnv, signal, installCwd: generation.genRoot, publishInstallation });
        await publishInstallation();
      } catch (error) {
        if (!published) {
          await rm(join(resolveDependencyGenerationContainer(installDir), name), { recursive: true, force: true });
          generation = null;
        }
        throw error;
      } finally {
        for (const path of installing) await rm(path, { force: true });
      }
    };
    try {
      if (didRefresh) {
        try { await runRefresh(); }
        catch (error) {
          signal?.throwIfAborted();
          const { pnpmErrorCode } = dependencyInstallationFailure(error);
          const remote = String(env.HAPPIER_DEV_TARGET_EXECUTION ?? '').trim() === '1';
          if (remote) {
            if (pnpmErrorCode !== 'ERR_PNPM_FETCH_503' || (generations && published)) throw error;
            console.warn(`[local] ${pnpmErrorCode} from the package registry; retrying the frozen install once.`);
            await runRefresh();
          } else {
            if (pnpmErrorCode !== 'ERR_PNPM_LOCKFILE_CONFIG_MISMATCH') throw error;
            const marker = await readJsonIfExists(before.markerPath);
            // Substitute only pnpm's previously locked patch digests into the
            // existing identity. A match proves the same registrations, lockfile,
            // manifests and runtime were admitted, without a second baseline.
            const recovery = await inspectDependencyRefresh({ installDir, componentDir, runtimeIdentity, env });
            const drift = await inspectPatchHashDrift({ installDir, inputSnapshot: recovery.inputSnapshot }).catch(() => null);
            if (!drift || marker?.version !== REFRESH_STATE_VERSION
              || marker.identity !== dependencyInputsIdentity(recovery.dependencyIdentity, drift.lockedInputSnapshot)) throw error;
            await validateRegisteredPatches({ installDir, env: installEnv, signal, changed: drift.changed });
            // Bind pnpm's validation to the inputs at the lockfile write boundary;
            // an edit arriving while its child ran belongs to the next refresh.
            const validated = await inspectDependencyRefresh({ installDir, componentDir, runtimeIdentity, env });
            if (validated.installIdentity !== recovery.installIdentity) throw error;
            const patchHashRelock = await relockPatchHashes({ installDir, env: installEnv, signal, changed: drift.changed });
            const generationPath = `${context.lockPath}.generation`;
            await writeJsonAtomic(generationPath, { ...await readJsonIfExists(generationPath), patchHashRelock });
            console.log(`[local] Self-relocked patch hashes in pnpm-lock.yaml: ${patchHashRelock.patches.join(', ')}; retrying frozen install once.`);
            before = await inspectDependencyRefresh({ installDir, componentDir, runtimeIdentity, env });
            await runRefresh();
          }
        }
      }
      if (onDependenciesReady) {
        await onDependenciesReady({ env: installEnv, signal });
        readinessUnderWriter = true;
      }
    } catch (error) {
      if (!didRefresh) throw error;
      signal?.throwIfAborted();
      const failure = dependencyInstallationFailure(error);
      if (failure.code === 'HAPPIER_DEPENDENCY_REFRESH_FAILED') {
        const generationPath = `${context.lockPath}.generation`;
        const publication = await readJsonIfExists(generationPath);
        await writeJsonAtomic(generationPath, { ...publication,
          installationFailure: { pnpmErrorCode: failure.pnpmErrorCode, diagnostic: failure.diagnostic ?? null,
            inputIdentity: before.installIdentity,
            ...(published ? {} : { liveTreeIntact: true }) } });
      }
      throw failure;
    }
    signal?.throwIfAborted();
    if (!didRefresh) return { refreshed: false,
      reason: before.required ? 'refresh-disabled' : repaired ? 'repaired-self-referential-node-modules-link' : 'up-to-date' };
    if (!await pathExists(join(installDir, 'node_modules'))) throw dependenciesNeedRefresh(installDir, 'installation-produced-no-tree');
    await removeInstalledDependencyQuarantine(installDir);
    // Only successful installation publishes. The captured identity deliberately
    // precedes installation; a concurrent source edit is the next caller's work.
    await writeJsonAtomic(before.markerPath, { version: REFRESH_STATE_VERSION,
      identity: before.installIdentity, stacksNeedingRestart, modulesDigest: await readInstalledModulesDigest(installDir),
      dependencyIdentity: before.dependencyIdentity, inputs: installInputFingerprints(before.inputSnapshot) });
    dependencyWriters.getStore().get(resolveDependencyRefreshLockPath(installDir, env)).installationPublished = true;
    if (regeneration) console.error(`[dependency-refresh] ${force ? 'forced' : 'refreshed'} ${regeneration}`);
    if (stacksNeedingRestart.length) console.log(`[local] Stacks running on pre-refresh dependencies; restart at the next owner boundary: ${stacksNeedingRestart.join(', ')}`);
    return { refreshed: true, reason: force ? 'forced-refresh' : 'stale-inputs', stacksNeedingRestart };
  });
  const result = canInstall
    ? await withDependencyInstallAdmission({ installDir, env, signal }, refreshWithWriter)
    : await refreshWithWriter(env, signal);
  // Outside the writer: the generation just replaced is removed as soon as
  // no reader that entered before the switch still holds it.
  if (pruneAfterRelease) {
    await pruneDependencyGenerations(installDir, { readersDir: `${resolveDependencyRefreshLockPath(installDir, env)}.readers` });
  }
  if (onDependenciesReady && !readinessUnderWriter) await onDependenciesReady({ env, signal });
  signal?.throwIfAborted();
  return result ?? { refreshed: false, reason: skippedReadiness.required ? 'refresh-disabled' : 'up-to-date' };
}

/** Explicit provisioners already installed this tree. They can publish its
 * first admission, but cannot recertify an existing mismatched installation. */
export async function adoptDependencyInstallation({ installDir, componentDir = installDir,
  env = process.env, onDependenciesReady, signal }) {
  await waitForDependencyRefreshWriter({ installDir, env, signal });
  const readiness = await inspectDependencyRefresh({ installDir, componentDir, env });
  if (!readiness.required) {
    await assertDependencyTreeWritable(installDir);
    signal?.throwIfAborted();
    if (onDependenciesReady) await onDependenciesReady({ env });
    await assertMandatoryOutputsReady({ installDir, componentDir, env, signal });
    signal?.throwIfAborted();
    return { refreshed: false, reason: 'up-to-date' };
  }
  return await withDependencyRefreshLock({ installDir, env, signal }, async context => {
    const before = await inspectDependencyRefresh({ installDir, componentDir, env });
    const marker = await readJsonIfExists(before.markerPath);
    if (dependencyWriters.getStore().get(resolveDependencyRefreshLockPath(installDir, env)).unfinishedAtEntry) {
      throw dependenciesNeedRefresh(installDir, 'unfinished-installation');
    }
    if (existsSync(before.markerPath) && before.required) throw dependenciesNeedRefresh(installDir, 'stale-or-unadmitted');
    if (!await pathExists(join(installDir, 'node_modules'))) throw dependenciesNeedRefresh(installDir, 'missing-installation');
    if (!marker) await markDependencyMutation({ installDir, env });
    if (onDependenciesReady) {
      await onDependenciesReady({ env: resolveLockedInstallEnv(env, context) });
    }
    await assertMandatoryOutputsReady({ installDir, componentDir, env, signal });
    signal?.throwIfAborted();
    if (!marker && !isDependencyRefreshDisabled(env)) await removeInstalledDependencyQuarantine(installDir);
    if (!marker) await writeJsonAtomic(before.markerPath, { version: REFRESH_STATE_VERSION,
      identity: before.installIdentity, stacksNeedingRestart: [],
      modulesDigest: await readInstalledModulesDigest(installDir),
      dependencyIdentity: before.dependencyIdentity, inputs: installInputFingerprints(before.inputSnapshot) });
    return { refreshed: false, reason: marker ? 'up-to-date' : 'adopted-installation' };
  });
}

/** One-time switch of an in-place installation to dependency generations
 * (owner ruling 2026-11-17, "Atomic dependency installs"). It runs as an
 * ordinary writer, draining readers, and only on a current, complete tree:
 * every project node_modules directory, and each pnpm entry of the real root
 * node_modules, moves (rename) into the first generation and its path becomes a
 * link. Later refreshes of a generation-managed tree install
 * beside it and switch atomically. Explicit, so each host switches when its
 * operator announces it. */
export async function adoptDependencyGenerations({ installDir, env = process.env, signal }) {
  if (isDependencyGenerationManaged(installDir)) return { adopted: false, reason: 'already-managed' };
  return await withDependencyRefreshLock({ installDir, env, signal }, async () => {
    if (isDependencyGenerationManaged(installDir)) return { adopted: false, reason: 'already-managed' };
    const readiness = await inspectDependencyRefresh({ installDir, env });
    if (readiness.required) throw dependenciesNeedRefresh(installDir, 'stale-or-unadmitted');
    // Installed real paths move: consumers that watch installed files (Expo)
    // restart on this publication like on any installation.
    await markDependencyMutation({ installDir, env });
    const generation = await moveInPlaceInstallationIntoGeneration(installDir);
    dependencyWriters.getStore().get(resolveDependencyRefreshLockPath(installDir, env)).installationPublished = true;
    return { adopted: true, generation: generation.name };
  });
}

/** A process that consumes the installed tree for its whole run (every routed
 * payload, through the worker custody wrapper) keeps the dependency generation
 * it starts on until it exits: a refresh switches beside it and retires that
 * generation only after the process is gone. Writers never drain it. Returns
 * the generation retained, or null for an in-place tree. */
export function retainDependencyGenerationForProcess({ installDir, pid = process.pid, env = process.env }) {
  const generation = readCurrentDependencyGeneration(installDir);
  if (generation) retainDependencyGeneration(`${resolveDependencyRefreshLockPath(installDir, env)}.readers`, generation, [pid]);
  return generation;
}

export async function readDependencyPublicationState({ installDir, env = process.env, component = 'server', verifyInstalledModules = false }) {
  const marker = await readJsonIfExists(resolveDependencyRefreshMarkerPath(installDir));
  const generation = await readJsonIfExists(`${resolveDependencyRefreshLockPath(installDir, env)}.generation`);
  // The supported Yarn source checkout retains its own installer. It holds
  // this gate during installation but does not publish mutation generations.
  const predecessorWriter = isYarnWorkspace(await readJsonIfExists(join(installDir, 'package.json')));
  const outputsChanged = generation?.outputsChanged ?? (generation?.generation ? ['install'] : []);
  const unfinished = generation?.generation != null && generation.generation !== generation.completedGeneration;
  const unfinishedConsumedOutputs = unfinished && (component === 'server'
    || outputsChanged.some(output => dependencyOutputAffectsComponent(output, component)));
  const completedExpoGeneration = readCompletedExpoGeneration(generation);
  const completedGeneration = component === 'server' ? generation?.completedGeneration ?? null : completedExpoGeneration;
  const modulesChangedOutsideOwner = verifyInstalledModules && await installedModulesChangedOutsideOwner(installDir, marker);
  const ownsPublication = marker?.validationView !== true || await callerHoldsRoutedDependencyView(installDir, env);
  return { identity: ownsPublication && !modulesChangedOutsideOwner && typeof marker?.identity === 'string' ? marker.identity : null,
    generation: unfinishedConsumedOutputs ? generation.generation : completedGeneration,
    completedGeneration, completedExpoGeneration, outputsChanged,
    patchHashRelock: generation?.patchHashRelock ?? null,
    // A failed mutation still changed the attempt identity. Only a writer
    // actively changing consumed outputs prevents a concurrent publication.
    writerActive: (predecessorWriter || unfinishedConsumedOutputs)
      && isDependencyRefreshMutationActive({ installDir, env }) };
}
