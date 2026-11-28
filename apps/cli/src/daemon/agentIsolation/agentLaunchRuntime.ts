import { join } from 'node:path';
import { resolveHappyHomeDirFromEnvironment, resolveManagedToolsRoot } from '@happier-dev/cli-common/agents';
import { FIRST_PARTY_INSTALL_HOME_ENV_KEY, MANAGED_TOOLS_ROOT_ENV_KEY } from '@happier-dev/cli-common/firstPartyRuntime';
import { normalizeMaterializationKeyForPath } from '../connectedServices/materialize/normalizeMaterializationKeyForPath';
import {
  agentLaunchOperationParent,
  prepareAgentLaunchIdentityCache,
  resolveAgentLaunchNativeEnvironment,
  retireAgentLaunchOperationRuntime,
} from './agentLaunchRuntimeFs';

export {
  prepareAgentLaunchIdentityCache,
  resolveAgentLaunchNativeEnvironment,
  retireAgentLaunchOperationRuntime,
};

/** Member-owned install and tools state for both native installers and CLI launches. */
export function resolveMemberAgentWritableInstallEnvironment(home: string) {
  const environment = { HOME: home };
  return {
    [FIRST_PARTY_INSTALL_HOME_ENV_KEY]: resolveHappyHomeDirFromEnvironment(environment),
    [MANAGED_TOOLS_ROOT_ENV_KEY]: resolveManagedToolsRoot(environment),
  };
}

/** Only this namespace holds finite effects; Session resume homes stay retained. */
export function agentLaunchOperationRuntimeHome(agentHome: string, materializationKey: string): string {
  return join(agentLaunchOperationParent(agentHome), normalizeMaterializationKeyForPath(materializationKey));
}
