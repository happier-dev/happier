import { join } from 'node:path';
import { resolveFirstPartyInstallHomeDir } from '../firstPartyRuntime/installLayout.js';
import type { AgentCliRuntimeDescriptor, AgentCliTargetPlatform } from './resolution.js';
import { FIRST_PARTY_MANAGED_TOOLS_DIR_NAME, MANAGED_TOOLS_ROOT_ENV_KEY } from '../firstPartyRuntime/installLayoutContract.js';
import { joinPathForPathShape } from '../path/pathShape.js';
import { resolveHappyHomeDirFromEnvironment } from './resolveHappyHomeDir.js';

/** Install-layout input shared by installation, detection and Agent launch. */
export function resolveManagedToolsRoot(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const override = env[MANAGED_TOOLS_ROOT_ENV_KEY]?.trim();
  if (override) return resolveHappyHomeDirFromEnvironment({ ...env, HAPPIER_HOME_DIR: override });
  return joinPathForPathShape(resolveFirstPartyInstallHomeDir(env), FIRST_PARTY_MANAGED_TOOLS_DIR_NAME);
}

function isHostTargetPlatform(target: AgentCliTargetPlatform | undefined): boolean {
  return !target || (target.platform === process.platform && target.arch === process.arch);
}

export function resolveAgentCliManagedInstallRootForRuntime(
  runtimeSpec: Pick<AgentCliRuntimeDescriptor, 'id'> & Partial<Pick<AgentCliRuntimeDescriptor, 'managedInstall'>>,
  opts: Readonly<{ happyHomeDir?: string | null; processEnv?: NodeJS.ProcessEnv; target?: AgentCliTargetPlatform }> = {},
): string {
  const processEnv = opts.processEnv ?? process.env;
  const env = typeof opts.happyHomeDir === 'string' && opts.happyHomeDir.trim().length > 0
    ? { ...processEnv, HAPPIER_HOME_DIR: opts.happyHomeDir.trim() }
    : processEnv;
  // On-disk layout contract: tools/providers/<agentId> is where existing managed installs live (kept in R.16).
  // Another platform's install (a Session target) is staged beside it; this Machine's own platform is the one root.
  // A pinned release names its own root there, so a catalog pin change stages that release instead of reusing the old one.
  if (!isHostTargetPlatform(opts.target)) {
    const root = join(resolveManagedToolsRoot(env), 'targets', `${opts.target!.platform}-${opts.target!.arch}`, 'providers', runtimeSpec.id);
    const releaseTag = runtimeSpec.managedInstall?.kind === 'github_release_binary' ? runtimeSpec.managedInstall.releaseTag : undefined;
    return releaseTag ? join(root, releaseTag) : root;
  }
  return join(resolveManagedToolsRoot(env), 'providers', runtimeSpec.id);
}
