/** After a seat's checkout moved: restart its running test computers, but only when they load
 * one of the changed files. Each keeps its identity, its sign-in and its Sessions. */
import { execFileSync } from 'node:child_process';
import { readdir, readlink } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { daemonPreparationInputsReach, directSourceEditsReach } from '../runtime/launch/directSourceRuntime.mjs';
import { isDevRuntimeReloadIgnoredPath } from '../utils/dev/watchSignature.mjs';
import { resolveStackEnvPath } from '../utils/paths/paths.mjs';
import { resolveHappyCliRuntimeInputGroups } from '../utils/proc/cli_runtime_inputs.mjs';

export async function computerReloadFilter({ repoDir, stackBaseDir, changed }) {
  if (await daemonPreparationInputsReach(repoDir, changed)) return () => true;
  const inputs = resolveHappyCliRuntimeInputGroups({ cliDir: join(repoDir, 'apps/cli') }).flatMap(group => group.paths);
  const relevant = changed.map(path => resolve(repoDir, path)).filter(path => !isDevRuntimeReloadIgnoredPath(path)
    && inputs.some(input => path === input || path.startsWith(input + sep)));
  if (!relevant.length) return null;
  const lists = resolve(stackBaseDir, 'cache/direct-source-loaded/daemon');
  return async ({ pid }) => {
    // Seats run on Linux. The loader holds its list open for the life of the daemon.
    const descriptors = `/proc/${pid}/fd`;
    for (const descriptor of await readdir(descriptors).catch(() => [])) {
      const path = await readlink(join(descriptors, descriptor)).catch(() => null);
      if (path?.endsWith('.txt') && dirname(path) === lists) {
        return directSourceEditsReach({ loadedSource: { path, preparedAtMs: 0 } }, async () => relevant);
      }
    }
    // Older daemons and missing lists still need a refresh for potentially loaded changes.
    return true;
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [stackName, from] = process.argv.slice(2);
  const rootDir = fileURLToPath(new URL('../..', import.meta.url));
  const repoDir = resolve(rootDir, '../..');
  const { baseDir: stackBaseDir } = resolveStackEnvPath(stackName);
  const changed = execFileSync('git', ['-C', repoDir, 'diff', '--name-only', '-z', from, 'HEAD'],
    { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter(Boolean);
  const shouldRefresh = await computerReloadFilter({ repoDir, stackBaseDir, changed });
  if (shouldRefresh) {
    const [{ readRunningStackIdentityDaemons, restartStackIdentityDaemons }, { runStackDaemonCommand }, { withStackEnv },
      { resolveStackServerEndpoint }, { getCliHomeDirFromEnvOrDefault }] = await Promise.all([
      import('../stack/identity_daemon_reload.mjs'), import('../stack/stack_daemon_command.mjs'),
      import('../stack/stack_environment.mjs'), import('../utils/server/urls.mjs'), import('../utils/stack/dirs.mjs')]);
    await withStackEnv({ stackName, fn: async ({ env, runtimeState }) => {
      const { internalServerUrl: serverUrl } = await resolveStackServerEndpoint({ env, stackName, runtimeState });
      const skipped = [];
      const failures = [];
      const identities = await readRunningStackIdentityDaemons({ runtimeState, stackName, serverUrl, env, skipped, failures,
        cliHomeDir: getCliHomeDirFromEnvOrDefault({ stackBaseDir, env }) }, { shouldRefresh });
      await restartStackIdentityDaemons({ rootDir, stackName, identities, skipped, failures, stackBaseDir, env }, {
        startIdentityDaemonImpl: identity => runStackDaemonCommand({ rootDir, stackName, env, json: true, emitResult: false,
          argv: ['restart', `--identity=${identity}`] }),
      });
      if (failures.length) process.exitCode = 1;
    } });
  }
}
