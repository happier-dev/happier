import type { CatalogAgentLookupId } from '@/agent/catalog/ids';
import { sessionProcessEnvironment, sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';

import { requireAgentCliLaunchSpec } from '@/packagedRuntime/managedTools/requireAgentCliLaunchSpec';
import { spawnProviderCliPassthrough } from './spawnProviderCliPassthrough';
import { detectProviderCliInfoRequest } from './providerCliInfoRequest';
export {
  detectProviderCliInfoRequest,
  isProviderCliInfoCommandPrefixRequest,
  type ProviderCliInfoCommandPrefix,
} from './providerCliInfoRequest';

export function passthroughProviderCliArgs(params: Readonly<{
  agentId: CatalogAgentLookupId;
  providerArgs: readonly string[];
  processEnv?: NodeJS.ProcessEnv;
}>): void {
  const processEnv = params.processEnv ?? sessionProcessEnvironment();
  const launch = requireAgentCliLaunchSpec(params.agentId, { processEnv });
  spawnProviderCliPassthrough({ launch, providerArgs: params.providerArgs, processEnv, cwd: sessionWorkingDirectory() });
}

export function maybePassthroughProviderCliInfoRequest(params: Readonly<{
  agentId: CatalogAgentLookupId;
  args: readonly string[];
  processEnv?: NodeJS.ProcessEnv;
}>): boolean {
  const flag = detectProviderCliInfoRequest(params.args);
  if (!flag) return false;

  passthroughProviderCliArgs({
    agentId: params.agentId,
    providerArgs: [flag],
    processEnv: params.processEnv,
  });
  return true;
}
