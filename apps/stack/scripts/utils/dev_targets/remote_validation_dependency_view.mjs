import { existsSync } from 'node:fs';
import { lstat, mkdtemp, readFile, readdir, rmdir, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readWorkspacePackages, workspaceSourcePackageClosure } from '../../../../../packages/cli-common/sourceRuntimeEntries.mjs';
import { mountCapturedWorkspaceDependencies } from '../../../../../scripts/workspaces/buildInputConvergence.mjs';
import { pinExistingRevisionInstall, releaseRevisionInstallPins, mountRevisionWorkspaceDependencies, revisionInstallDir, REVISION_DEPENDENCIES_MISMATCH_CODE } from '../../build/source_revision_install.mjs';
import { prepareExactServerClients, prepareRunLocalServerClients, usesServerSources } from '../../build/server_generated_clients.mjs';
import { basisTreesRoot, isRevisionInstallComplete } from '../../build/source_revision_install_disk.mjs';
import { withBasisDependencyInstall } from './basis_dependency_install.mjs';
import {
  inspectDependencyInputs, inspectDependencyRefresh, isRoutedCommandScratch, publishDependencyRefreshMarker, readSharedValidationView, temporaryDependencyViewMarker,
  withDependencyConsumption, withDependencyRefreshLock,
} from '../proc/dependency_refresh.mjs';
import { dependencyWriterEnv } from '../proc/dependency_consumption.mjs';
import { exitWithCommandResult, runCommand } from '../proc/proc.mjs';
import { readJsonIfExists, writeJsonAtomic } from '../fs/json.mjs';
import { isYarnWorkspace } from '../proc/workspace_package_manifests.mjs';
import { withTemporaryDependencyModules } from '../proc/temporary_dependency_modules.mjs';
import { renderCommandReplicaOwner } from './remote_commands.mjs';
import { FOCUSED_PREPARATION_NEEDS_BUILD } from './exact_test_start.mjs';

async function pathExists(path) {
  return await lstat(path).then(() => true, error => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
}

/** Check the dependency graph of the component whose tests will run. */
export async function assertValidationPackagesAvailable({ repoDir, componentRelativeDir, packages }) {
  let root = resolve(repoDir, componentRelativeDir);
  const knownRoots = new Map([...packages.entries()].map(([name, entry]) => [entry.root, { name, ...entry }]));
  let direct;
  let manifest;
  while (root === repoDir || root.startsWith(`${repoDir}${sep}`)) {
    direct = knownRoots.get(root);
    manifest = direct?.manifest ?? await readJsonIfExists(join(root, 'package.json'));
    if (manifest || root === repoDir) break;
    root = dirname(root);
  }
  if (!manifest) return;
  const name = direct?.name ?? manifest.name ?? componentRelativeDir;
  const graph = new Map(packages).set(name, { root, manifest });
  const missing = [];
  for (const packageName of workspaceSourcePackageClosure(graph, [name])) {
    const { root: importer, manifest } = graph.get(packageName);
    const require = createRequire(join(importer, 'package.json'));
    const required = { ...manifest.dependencies, ...(importer === root ? manifest.devDependencies : {}) };
    for (const dependency of Object.keys(required)) {
      if (Object.hasOwn(manifest.optionalDependencies ?? {}, dependency)) continue;
      // Presence is independent of Node's CommonJS conditions. Vitest owns the
      // actual platform-specific exports later used by its source resolver.
      if (!require.resolve.paths(dependency)?.some(path => path.startsWith(`${repoDir}${sep}`)
        && existsSync(join(path, dependency, 'package.json')))) {
        missing.push(`${dependency} (from ${packageName})`);
      }
    }
  }
  if (missing.length) {
    throw Object.assign(new Error(`Missing validation packages: ${missing.sort().join(', ')}`),
      { code: 'HAPPIER_VALIDATION_PACKAGES_UNAVAILABLE' });
  }
}

// Tests in these components load Server sources: the Server's own, the CLI's
// composed Home harness, and the end-to-end harness that starts the Server from
// source. The borrowed install has no default Prisma client, so each needs the
// Server's run-local clients (2026-12-14: three exact runs stopped on
// '.prisma/client/default').
const SERVER_SOURCE_COMPONENTS = ['apps/server', 'apps/cli', 'packages/tests'];
async function runsServerSource(componentRelativeDir, worktree, unitFiles) {
  const component = String(componentRelativeDir ?? '').replaceAll('\\', '/');
  // Few plugins reach the Server, so their tests decide, also when a whole group runs.
  if (/^packages\/plugins\/[^/]+$/u.test(component) && !unitFiles?.length) {
    unitFiles = (await readdir(join(worktree, component), { recursive: true })).filter(name => /\.(?:test|spec)\.tsx?$/u.test(name));
  }
  // Otherwise only a regular, named unit selection can narrow or widen the default.
  if (/^(?:apps\/(?:cli|ui)|packages\/plugins\/[^/]+)$/u.test(component) && unitFiles?.length) {
    const serverRoot = join(worktree, 'apps/server');
    for (const name of unitFiles) {
      if (component === 'apps/cli' && name.includes('.composed.')) return true;
      const file = join(component, name);
      const source = await readFile(join(worktree, file), 'utf8');
      if (await usesServerSources({ worktree, file, source, serverRoot })) return true;
    }
    return false;
  }
  return SERVER_SOURCE_COMPONENTS.some(root => component === root || component.startsWith(`${root}/`));
}

/** Prepare a dependency view, then protect the publication during the payload. */
export async function withRemoteValidationDependencies({
  repoDir, workerRepoDir, componentRelativeDir, checkPackages = false, serverSource = false, unitFiles, retainGeneratedClients = false, reuseWorkerClients = false, localTooling = false, retainedPins, prepared = false,
  expectedInstallIdentity, ownsCapacity = false, prepareServerClients = true, sharePinnedView = false, env = process.env, signal, log = message => console.error(message),
}, runValidation) {
  const requirePreparedIdentity = identity => {
    if (expectedInstallIdentity !== undefined && expectedInstallIdentity !== identity) {
      throw Object.assign(new Error(`The validation basis changed during dependency preparation at ${repoDir}`),
        { code: REVISION_DEPENDENCIES_MISMATCH_CODE });
    }
  };
  const install = reason => {
    requirePreparedIdentity(undefined);
    log(`[dev-targets] worker replica uses its own dependency preparation: ${reason}`);
    return runValidation({ borrowed: false, env });
  };
  if (repoDir === workerRepoDir || isYarnWorkspace(await readJsonIfExists(join(repoDir, 'package.json')))) {
    return await install('the replica owns its installation');
  }

  const commandTemp = env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP;
  if (!isRoutedCommandScratch(commandTemp)) return await install('routed command scratch custody is unavailable');
  const scratch = await lstat(commandTemp);
  if (!scratch.isDirectory() || scratch.uid !== process.getuid() || (scratch.mode & 0o077) !== 0) {
    return await install('the command does not own private validation scratch');
  }
  const packages = await readWorkspacePackages(repoDir);
  const dirs = [...packages.values()].map(({ root }) => relative(repoDir, root));
  const scopes = ['', ...dirs];
  const modules = scopes.map(dir => join(repoDir, dir, 'node_modules'));
  const commandOwned = !localTooling && await readFile(join(repoDir, '.happier/command-replica.json'), 'utf8')
    .then(value => value.trim() === renderCommandReplicaOwner({ repoDir, executorRepoDir: workerRepoDir }), error => {
      if (error.code === 'ENOENT') return false;
      throw error;
    });
  const needsServerClients = prepareServerClients && (serverSource || await runsServerSource(componentRelativeDir, repoDir, unitFiles));
  // Prepared exact checkouts have no replica writer for run-local generation.
  if (prepared && !workerRepoDir && needsServerClients) {
    throw Object.assign(new Error('Exact Server clients require a disk writer'), { code: FOCUSED_PREPARATION_NEEDS_BUILD });
  }
  const shared = sharePinnedView && commandOwned && !needsServerClients;
  // The broker reacquired the replica writer for a prepared test. A cold
  // install cannot wait for another grant inside that writer's lifetime.
  const snapshotOnly = localTooling || prepared;
  const readEnv = { ...env, HAPPIER_STACK_SKIP_REFRESH_DEPS: '1' };
  const allAbsent = async () => {
    for (const path of modules) if (await pathExists(path)) return false;
    return true;
  };
  const mutation = { installDir: repoDir, env, signal, waitForTemporaryView: true, replacesBorrowedView: commandOwned };
  const prepareClients = async (packetEnv, installIdentity) => {
    // Borrowed validation skips the install bootstrap. Server schema outputs
    // still belong to this replica, and need to exist before source imports.
    if (needsServerClients) {
      const componentDir = join(repoDir, 'apps/server');
      if (workerRepoDir) {
        const { ensureServerGeneratedProviderOutputs } = await import('../proc/pm.mjs');
        await ensureServerGeneratedProviderOutputs(componentDir, repoDir, { env: packetEnv, signal, runLocalOnly: true });
      } else {
        // Exact runs borrow dependencies into a clean source tree whose
        // workspace packages have no built outputs yet.
        await prepareExactServerClients({
          dir: repoDir, installIdentity, root: commandTemp, retain: retainGeneratedClients, signal,
          // The provider launcher forces all dialects. Explicit Prisma overrides
          // can name external engines whose contents the install cannot identify.
          workerRoot: reuseWorkerClients && !Object.keys(packetEnv).some(key => key.startsWith('PRISMA_'))
            ? join(basisTreesRoot(env), 'exact-server-clients') : undefined,
        }, () => prepareRunLocalServerClients({ dir: repoDir, env: packetEnv, signal }));
      }
    }
  };
  const stageView = async ({ custody, lenderEnv = readEnv, publication, installIdentity, stage }) => {
    requirePreparedIdentity(installIdentity);
    const packetEnv = dependencyWriterEnv(custody.lockPath, custody.owner, {
      ...lenderEnv, HAPPIER_STACK_REPO_DIR: repoDir, HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR: publication,
    });
    return await withTemporaryDependencyModules({
      repoDir, scopeDirs: scopes, replace: commandOwned, signal, log,
      stage: async staging => {
        await stage(staging);
        for (const dir of scopes) {
          await symlink(commandTemp, temporaryDependencyViewMarker(join(staging, dir, 'node_modules')), 'dir');
        }
      },
    }, async () => {
      await prepareClients(packetEnv, installIdentity);
      if (checkPackages) await assertValidationPackagesAvailable({ repoDir, componentRelativeDir, packages });
      return { value: await runValidation({ borrowed: true, env: packetEnv, installIdentity }) };
    });
  };

  const available = () => inspectDependencyRefresh({ installDir: workerRepoDir, env: readEnv });
  const wanted = () => inspectDependencyInputs({ installDir: repoDir });
  if (shared) {
    const pins = [];
    const treesRoot = basisTreesRoot(env);
    const marker = temporaryDependencyViewMarker(join(repoDir, 'node_modules'));
    const currentView = async () => {
      const view = await readSharedValidationView(repoDir);
      return view?.ready && view.sourceDir === revisionInstallDir(treesRoot, view.identity)
        && view.identity === (await wanted()).installIdentity ? view : null;
    };
    const tryReadShared = async () => withDependencyConsumption({
      installDir: repoDir, env: readEnv, signal, refresh: false, stableCheckout: true,
    }, async readerEnv => {
      const view = await currentView();
      if (!view) return null;
      requirePreparedIdentity(view.identity);
      if (!await pinExistingRevisionInstall(view.sourceDir, view.identity, { pins, signal })) return null;
      const packetEnv = { ...readerEnv, HAPPIER_STACK_REPO_DIR: repoDir,
        HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR: view.sourceDir };
      if (checkPackages) await assertValidationPackagesAvailable({ repoDir, componentRelativeDir, packages });
      return { value: await runValidation({ borrowed: true, env: packetEnv, installIdentity: view.identity }) };
    });
    try {
      const existingView = await readSharedValidationView(repoDir);
      if (existingView) {
        const current = await tryReadShared();
        if (current) return current.value;
      }
      if (existingView || await allAbsent()) {
        const publish = async (sourceDir, workspaceLinks, identity) => {
          requirePreparedIdentity(identity);
          const view = { identity, sourceDir, scopeDirs: dirs };
          return await withTemporaryDependencyModules({
            repoDir, scopeDirs: scopes, retain: true, signal, log,
            stage: async staging => {
              await mountRevisionWorkspaceDependencies({
                sourceDir, captureDir: repoDir, workspaceDirs: dirs, workspaceLinks, capturedOnly: true, modulesViewDir: staging,
              });
              await publishDependencyRefreshMarker({ installDir: staging, identity, validationView: true });
              await writeJsonAtomic(temporaryDependencyViewMarker(join(staging, 'node_modules')), view);
              for (const dir of dirs) await symlink(identity, temporaryDependencyViewMarker(join(staging, dir, 'node_modules')));
            },
          }, async () => {
            await writeJsonAtomic(marker, { ...view, ready: true });
            return true;
          });
        };
        const provision = snapshotOnly => withBasisDependencyInstall({
          repoDir, workspaceDirs: dirs, env, signal, snapshotOnly, retainedPins: pins, snapshotRepo: workerRepoDir,
          mutation: { ...mutation, isRequired: async () => {
            const view = await currentView();
            return !view || !await isRevisionInstallComplete(view.sourceDir, view.identity);
          } },
          needsBasis: allAbsent, useCurrent: () => false,
        }, publish);
        const installed = await available();
        const compatible = installed && !installed.required && installed.installedIdentity === (await wanted()).installIdentity;
        // The revision installer already snapshots a compatible publication.
        // There is no reason to queue for a network install on that path.
        try {
          await provision(Boolean(compatible));
        } catch (error) {
          if (!compatible || error.code !== REVISION_DEPENDENCIES_MISMATCH_CODE) throw error;
          await provision(false);
        }
        const published = await tryReadShared();
        if (published) return published.value;
      }
    } finally {
      await releaseRevisionInstallPins(pins);
    }
  }

  const first = workerRepoDir && !retainedPins && !prepared ? await available() : null;
  if (first && !first.required && first.installedIdentity === (await wanted()).installIdentity) {
    const result = await withDependencyRefreshLock(mutation, custody => withDependencyConsumption({
      installDir: workerRepoDir, env: readEnv, signal, stableCheckout: true, refresh: !localTooling,
    }, async lenderEnv => {
      if (!commandOwned && !await allAbsent()) return { existing: true };
      const installed = await available();
      if (installed.required || installed.installedIdentity !== (await wanted()).installIdentity) return null;
      log(`[dev-targets] worker replica borrows ${workerRepoDir}'s compatible dependency publication for this validation`);
      return await stageView({
        custody, lenderEnv, publication: workerRepoDir, installIdentity: installed.installedIdentity,
        stage: staging => mountCapturedWorkspaceDependencies({
          sourceDir: workerRepoDir, captureDir: repoDir, workspaceDirs: dirs, capturedOnly: true, modulesViewDir: staging,
        }),
      });
    }));
    if (result?.existing) return await install('the replica already has dependencies');
    if (result) return result.value;
  }

  const result = await withBasisDependencyInstall({
    repoDir, workspaceDirs: dirs, env, signal, snapshotOnly, ownsCapacity, mutation, retainedPins, snapshotRepo: retainedPins ? workerRepoDir : undefined,
    needsBasis: async () => commandOwned || await allAbsent(),
    useCurrent: () => ({ existing: true }),
  }, (sourceDir, workspaceLinks, identity, custody) => {
    log(`[dev-targets] worker replica uses the shared install for dependency identity ${identity}`);
    // Capture consumers dereference the mounted modules under this pinned install.
    return stageView({ custody, publication: sourceDir, installIdentity: identity, stage: async staging => {
      await mountRevisionWorkspaceDependencies({
        sourceDir, captureDir: repoDir, workspaceDirs: dirs, workspaceLinks, capturedOnly: true, modulesViewDir: staging,
      });
      await publishDependencyRefreshMarker({ installDir: staging, identity });
    } });
  });
  return result.existing ? await install('the replica already has dependencies') : result.value;
}

const entry = process.argv[1];
if (entry && pathToFileURL(resolve(entry)).href === import.meta.url) {
  const [replica, worker, ...rest] = process.argv.slice(2);
  const componentRelativeDir = rest[0]?.startsWith('--component=') ? rest.shift().slice('--component='.length) : undefined;
  const localTooling = rest[0] === '--local-tooling';
  // A legacy helper rejects the required setup operation before opening a view.
  const admittedPreparation = rest[0] === '--prepare-under-admission';
  const queued = admittedPreparation || rest[0] === '--before-admission';
  const retainedPins = queued ? [] : undefined;
  const preparation = localTooling || queued ? rest.splice(0, rest.indexOf('--')).slice(1) : [];
  const setupDelimiter = admittedPreparation ? preparation.indexOf('--after-admission') : -1;
  const admittedSetup = setupDelimiter === -1 ? undefined : preparation.splice(setupDelimiter).slice(1);
  const [separator, command, ...args] = rest;
  if (!replica || !worker || separator !== '--' || !command) {
    throw new Error('Expected worker validation dependency view <replica> <worker> -- <command> [args...]');
  }
  if (admittedPreparation && !admittedSetup?.length) {
    throw Object.assign(new Error('Worker validation requires an admitted preparation command'), { code: 'HSTACK_INVALID_ADMISSION' });
  }
  const controller = new AbortController();
  const stop = () => controller.abort();
  const signals = ['SIGTERM', 'SIGINT'];
  for (const signal of signals) process.once(signal, stop);
  const repoDir = resolve(replica);
  const signal = controller.signal;
  let preparedInstallIdentity;
  const run = async ({ borrowed, env, installIdentity }) => {
    preparedInstallIdentity = installIdentity;
    const options = {
      env: { ...env, HAPPIER_ROUTED_VALIDATION_BORROWED: borrowed ? '1' : '0' },
      stdio: 'inherit', ownedProcessGroup: true, signal,
    };
    if (preparation.length) {
      const prepared = await runCommand(preparation[0], preparation.slice(1), options);
      if (queued || prepared.error || prepared.status !== 0) return prepared;
    }
    return await runCommand(command, args, options);
  };
  let scratch;
  let outcome;
  try {
    if (localTooling) scratch = await mkdtemp('/var/tmp/hstack-');
    outcome = await withRemoteValidationDependencies({
      repoDir, workerRepoDir: resolve(worker), componentRelativeDir, signal, localTooling, retainedPins,
      prepareServerClients: !admittedSetup, sharePinnedView: !localTooling && !queued,
      env: localTooling ? { ...process.env, HAPPIER_REMOTE_EXEC_COMMAND_TEMP: scratch, HAPPIER_STACK_SKIP_REFRESH_DEPS: '1' } : process.env,
    }, packet => {
      if (!localTooling || packet.borrowed) return run(packet);
      // A checkout with modules already present keeps them. Only its own
      // complete, matching publication can serve the test without installing.
      return withDependencyConsumption({ installDir: repoDir, env: packet.env, signal, refresh: false }, async env => {
        if ((await inspectDependencyRefresh({ installDir: repoDir, env })).required) {
          throw Object.assign(new Error('No matching checkout installation'), { code: REVISION_DEPENDENCIES_MISMATCH_CODE });
        }
        return await run({ borrowed: false, env });
      });
    });
    if (queued && !outcome.error && outcome.status === 0) {
      // Keep only the immutable install alive during admission. The broker
      // acquires the replica writer and the payload remounts this same basis.
      outcome = await runCommand(command, args, {
        env: { ...process.env, HAPPIER_PREPARED_VALIDATION_REPLICA: repoDir,
          HAPPIER_PREPARED_VALIDATION: JSON.stringify({ installIdentity: preparedInstallIdentity, setup: admittedSetup }) },
        stdio: 'inherit', ownedProcessGroup: true, signal,
      });
    }
  } catch (error) {
    if (!localTooling || error.code !== REVISION_DEPENDENCIES_MISMATCH_CODE) throw error;
    console.error('[preferred-execution] HSTACK_WORKER_REQUIRED: no matching installation for sparse tooling. No controller install was attempted. Run node scripts/testing/runExactTree.mjs --base <lane-base> --component <dir> --patch <lane.patch> -- <command>');
    outcome = { status: 75 };
  } finally {
    if (retainedPins) await releaseRevisionInstallPins(retainedPins);
    if (scratch) await rmdir(scratch).catch(error => console.error(`[preferred-execution] cannot release ${scratch}: ${error.message}`));
    for (const signal of signals) process.removeListener(signal, stop);
  }
  exitWithCommandResult(outcome);
}
