import { readHostedSessionScope, sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import { isCustodianRequesterAdmission, type CustodianRequesterAdmissionFacts } from '@/daemon/lifecycle/requesterWorkAttribution';
import type { ProcessEnvInput } from '@/utils/processEnv/buildScopedProcessEnv';

/**
 * The one rule for MCP servers this daemon starts or connects for a requester: only the Machine's
 * custodian may read or inherit the daemon's environment. Another person's definition expands
 * `${NAME}` from that requester's own values alone, and its process gets the MCP SDK's safe
 * defaults (PATH, HOME, …) so the command still resolves.
 */
export async function selectRequesterMcpEnvironment(input: Readonly<{
  /**
   * The admitted requester operation this work runs for, or `null` for the installed Account's own
   * work. A requester counts as the custodian only with custody evidence; without it, it does not.
   */
  requester: CustodianRequesterAdmissionFacts | null;
  machineEnvironment: ProcessEnvInput;
  /** Values the host already admitted for this requester's own launch. */
  requesterEnvironment?: Readonly<Record<string, string>>;
}>): Promise<Readonly<{ env: NodeJS.ProcessEnv; expansionEnv: ProcessEnvInput; machineCustodian: boolean }>> {
  const own = input.requesterEnvironment ?? {};
  // A hosted Session holds no Machine environment, only its own launch environment
  // (hostedSessionScope.ts runInHostedSessionScope/runAddedHostedSession), which another person's
  // launch already had withheld (executeSpawnSessionRequest.ts:380 → resolveSpawnChildEnvironment.ts:845).
  if (readHostedSessionScope() !== undefined) {
    const env: NodeJS.ProcessEnv = { ...sessionProcessEnvironment(), ...own };
    return { env, expansionEnv: env, machineCustodian: true };
  }
  if (input.requester === null || isCustodianRequesterAdmission(input.requester)) {
    const env: NodeJS.ProcessEnv = { ...input.machineEnvironment, ...own };
    return { env, expansionEnv: env, machineCustodian: true };
  }
  const { getDefaultEnvironment } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  return { env: { ...getDefaultEnvironment(), ...own }, expansionEnv: own, machineCustodian: false };
}
