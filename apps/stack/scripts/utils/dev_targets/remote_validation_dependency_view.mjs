import { lstat, mkdtemp, rename, rm, stat, symlink } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readWorkspacePackages } from '../../../../../packages/cli-common/sourceRuntimeEntries.mjs';
import { mountCapturedWorkspaceDependencies } from '../../../../../scripts/workspaces/buildInputConvergence.mjs';
import {
  inspectDependencyRefresh, isRoutedCommandScratch, temporaryDependencyViewMarker,
  withDependencyConsumption, withDependencyRefreshLock,
} from '../proc/dependency_refresh.mjs';
import { dependencyWriterEnv } from '../proc/dependency_consumption.mjs';
import { exitWithCommandResult, runCommand } from '../proc/proc.mjs';
import { readJsonIfExists } from '../fs/json.mjs';
import { isYarnWorkspace } from '../proc/workspace_package_manifests.mjs';

async function pathExists(path) {
  return await lstat(path).then(() => true, error => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
}

/** Hold the worker publication and the replica's dependency mutation custody through the finite payload. */
export async function withRemoteValidationDependencies({
  repoDir, workerRepoDir, env = process.env, signal, log = message => console.error(message),
}, runValidation) {
  const install = reason => {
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
  if (scratch.dev !== (await stat(repoDir)).dev) {
    return await install('command scratch and the replica are on different filesystems');
  }
  const packages = await readWorkspacePackages(repoDir);
  const dirs = [...packages.values()].map(({ root }) => relative(repoDir, root));
  const scopes = ['', ...dirs];
  const modules = scopes.map(dir => join(repoDir, dir, 'node_modules'));
  const readEnv = { ...env, HAPPIER_STACK_SKIP_REFRESH_DEPS: '1' };
  if ((await inspectDependencyRefresh({ installDir: workerRepoDir, env: readEnv })).required) {
    return await install('the worker has no current dependency publication');
  }
  const result = await withDependencyConsumption({
    installDir: workerRepoDir, env: readEnv, signal, stableCheckout: true,
  }, async lenderEnv => {
    const available = await inspectDependencyRefresh({ installDir: workerRepoDir, env: readEnv });
    return await withDependencyRefreshLock({ installDir: repoDir, env, signal }, async custody => {
      if (available.required) return { fallback: 'the worker has no current dependency publication' };
      for (const path of modules) if (await pathExists(path)) return { fallback: 'the replica already has dependencies' };
      const wanted = await inspectDependencyRefresh({ installDir: repoDir, env: readEnv });
      if (available.installedIdentity !== wanted.installIdentity) {
        return { fallback: 'the published dependency inputs differ from this replica' };
      }
      const packetEnv = dependencyWriterEnv(custody.lockPath, custody.owner, {
        ...lenderEnv, HAPPIER_STACK_REPO_DIR: repoDir, HAPPIER_WORKSPACE_CAPTURE_SOURCE_REPO_DIR: workerRepoDir,
      });
      const staging = await mkdtemp(join(commandTemp, 'dependency-view-'));
      const mounted = [];
      try {
        signal?.throwIfAborted();
        await mountCapturedWorkspaceDependencies({
          sourceDir: workerRepoDir, captureDir: repoDir, workspaceDirs: dirs, capturedOnly: true, modulesViewDir: staging,
        });
        for (const [index, dir] of scopes.entries()) {
          signal?.throwIfAborted();
          const scopedView = join(staging, dir, 'node_modules');
          await symlink(commandTemp, temporaryDependencyViewMarker(scopedView), 'dir');
          await rename(scopedView, modules[index]);
          mounted.push(modules[index]);
        }
        log(`[dev-targets] worker replica borrows ${workerRepoDir}'s compatible dependency publication for this validation`);
        return { value: await runValidation({ borrowed: true, env: packetEnv }) };
      } finally {
        for (const path of mounted.toReversed()) await rm(path, { recursive: true, force: true });
        await rm(staging, { recursive: true, force: true });
      }
    });
  });
  return result.fallback ? await install(result.fallback) : result.value;
}

const entry = process.argv[1];
if (entry && pathToFileURL(resolve(entry)).href === import.meta.url) {
  const [replica, worker, separator, command, ...args] = process.argv.slice(2);
  if (!replica || !worker || separator !== '--' || !command) {
    throw new Error('Expected worker validation dependency view <replica> <worker> -- <command> [args...]');
  }
  const controller = new AbortController();
  const stop = () => controller.abort();
  const signals = ['SIGTERM', 'SIGINT'];
  for (const signal of signals) process.once(signal, stop);
  let outcome;
  try {
    outcome = await withRemoteValidationDependencies({
      repoDir: resolve(replica), workerRepoDir: resolve(worker), signal: controller.signal,
    }, ({ borrowed, env }) => runCommand(command, args, {
      env: { ...env, HAPPIER_ROUTED_VALIDATION_BORROWED: borrowed ? '1' : '0' },
      stdio: 'inherit', ownedProcessGroup: true, signal: controller.signal,
    }));
  } finally {
    for (const signal of signals) process.removeListener(signal, stop);
  }
  exitWithCommandResult(outcome);
}
