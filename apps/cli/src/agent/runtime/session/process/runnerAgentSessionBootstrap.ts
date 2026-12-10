import { readHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import type { AgentRuntimeRunnerBootstrapV1 } from './agentRuntimeRunnerProtocol';

/**
 * One protected, strict reader for runner launch intent and runtime construction. A Session in the
 * session host already holds what its daemon admitted for this exact file, so nothing is re-read.
 */
export async function readRunnerAgentSessionBootstrap(
  path: string,
): Promise<AgentRuntimeRunnerBootstrapV1> {
  const admitted = readHostedSessionScope()?.runnerBootstrap;
  if (admitted && admitted.path === path) return admitted.bootstrap;
  const [{ readPrivateBearerFile }, { AgentRuntimeRunnerBootstrapV1Schema }] = await Promise.all([
    import('@/daemon/privateBearerFile'),
    import('./agentRuntimeRunnerProtocol'),
  ]);
  return AgentRuntimeRunnerBootstrapV1Schema.parse(
    JSON.parse(await readPrivateBearerFile(path)),
  );
}
