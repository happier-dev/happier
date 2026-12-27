import { ensureWorkspacePackagesBuiltForComponent } from '../proc/pm.mjs';
import { coerceHappyMonorepoRootFromPath } from '../paths/paths.mjs';
import { bundleWorkspaceDeps } from '../../bundleWorkspaceDeps.mjs';
import { resolveWorkspaceBuildMode, WORKSPACE_BUILD_MODE_ENV } from '../../../../../scripts/workspaces/workspaceChildBuildEnv.mjs';

export async function prepareStackTestWorkspacePackages(packageRoot, { env = process.env } = {}) {
  const buildEnv = { HAPPIER_WORKSPACE_BUILD_REQUESTED_AT_MS: String(Date.now()), ...env, [WORKSPACE_BUILD_MODE_ENV]: resolveWorkspaceBuildMode({
    buildMode: env[WORKSPACE_BUILD_MODE_ENV] ?? 'source-dev', env,
  }) };
  await ensureWorkspacePackagesBuiltForComponent(packageRoot, { quiet: true, env: buildEnv });
  return { monorepoRoot: coerceHappyMonorepoRootFromPath(packageRoot), buildEnv };
}

export async function prepareStackTestRuntime(packageRoot, options = {}) {
  const prepared = await prepareStackTestWorkspacePackages(packageRoot, options);
  if (prepared.monorepoRoot) {
    // bin/hstack.mjs runs with the Stack package's installed/bundled layout.
    await bundleWorkspaceDeps({ repoRoot: prepared.monorepoRoot, stackDir: packageRoot, env: prepared.buildEnv });
  }
  return prepared;
}
