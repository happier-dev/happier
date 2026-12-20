import { existsSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveWorkspaceBundlePublicationMode } from '../../../../../scripts/workspaces/workspaceBundlePublication.mjs';
import { resolveDependencyRefreshLockPath, waitForDependencyRefresh, withDependencyConsumption } from '../proc/dependency_refresh.mjs';
import { readPackageJsonScripts } from '../proc/package_scripts.mjs';
import { exitWithCommandResult } from '../proc/proc.mjs';
import { runWorkspaceBuildAdmission } from '../proc/workspace_build_admission.mjs';

export function resolveProtocolExportsPreparation(repoDir) {
  const packageRoot = join(repoDir, 'packages/protocol');
  const generator = join(packageRoot, 'scripts/generate-exports.mjs');
  return existsSync(generator) ? generator : null;
}

// Export formats and compiler dependencies belong to the target checkout.
// This operation only uses the installed tools. It cannot take a refresh writer.
export async function prepareInstalledProtocolExports(generator, { argv, env, signal }) {
  const packageRoot = dirname(dirname(generator));
  signal?.throwIfAborted();
  const { prepareProtocolExports } = await import(pathToFileURL(generator).href);
  await prepareProtocolExports({ packageRoot, env, signal, publicationMode: resolveWorkspaceBundlePublicationMode({ argv, env }) });
  signal?.throwIfAborted();
}

async function prepareRenderer(renderer) {
  const { preparePublicRendererAssets } = await import(pathToFileURL(renderer).href);
  await preparePublicRendererAssets({ projectDir: dirname(dirname(renderer)) });
}

export async function prepareServerSourceAssets({
  repoDir, executionPlacement = 'remote', focusedTest = false, protocolArgv = null, env = process.env, signal,
}) {
  const serverDir = join(repoDir, 'apps/server');
  const rendererScript = './scripts/preparePublicRendererAssets.mjs';
  let renderer = join(serverDir, rendererScript);
  try {
    await access(renderer);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    // Older checkouts can lack this producer. A declared renderer must be
    // present in the worker checkout before moving on to test admission.
    const scripts = await readPackageJsonScripts(serverDir);
    const preparation = scripts?.['test:prepare'];
    if (typeof preparation === 'string' && preparation.includes(rendererScript)) throw error;
    renderer = null;
  }
  const generator = executionPlacement === 'remote' && protocolArgv !== null ? resolveProtocolExportsPreparation(repoDir) : null;
  if (!renderer && !generator) return;
  if (focusedTest && executionPlacement === 'local') {
    await withDependencyConsumption({ installDir: repoDir, env, signal }, () => prepareRenderer(renderer));
    return;
  }
  // Ordinary remote setup precedes payload admission. Both compilers run as
  // one package build with the target dependency reader. Exact phases reuse
  // their existing admission. Bootstrap or a borrowed view supplies the tools.
  await waitForDependencyRefresh({ installDir: repoDir, env, signal });
  const targetLauncher = join(repoDir, 'apps/stack/bin/hstack-exec');
  const launcherPath = protocolArgv !== null && existsSync(targetLauncher)
    && existsSync(join(repoDir, 'apps/stack/scripts/utils/dev_targets/remote_validation_preparation.mjs'))
    ? targetLauncher : undefined;
  // Keep the Protocol process and its compiler service from living into the
  // renderer build. The admitted shell replaces itself with the renderer.
  const runProducers = `
node=$1 worker=$2 renderer=$3
shift 3
"$node" "$worker" --installed "$@"
if [ -n "$renderer" ]; then exec "$node" "$renderer"; fi`;
  const result = await runWorkspaceBuildAdmission({
    command: generator ? '/bin/sh' : process.execPath,
    args: generator ? ['-ec', runProducers, 'server-source', process.execPath, fileURLToPath(import.meta.url), renderer ?? '', generator, ...protocolArgv] : [renderer],
    launcherPath,
    cwd: repoDir, env, signal,
    locks: [{ kind: 'dependency', installDir: repoDir, path: resolveDependencyRefreshLockPath(repoDir, env) }],
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0 || result.signal) {
    throw Object.assign(new Error('Server source asset preparation failed'), { commandResult: result, exitCode: result.status, signal: result.signal });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [repoOrMode, ...args] = process.argv.slice(2);
  if (repoOrMode === '--installed') {
    const [generator, ...argv] = args;
    // JS dispatch can carry a local caller's environment. This phase consumes
    // synchronized Protocol exports in worker verification mode.
    await prepareInstalledProtocolExports(generator, { argv, env: { ...process.env, HAPPIER_DEV_TARGET_EXECUTION: '1' } });
  } else {
    try {
      await prepareServerSourceAssets({ repoDir: resolve(repoOrMode), protocolArgv: args });
    } catch (error) {
      if (!error?.commandResult) throw error;
      console.error(error.message);
      exitWithCommandResult(error.commandResult);
    }
  }
}
