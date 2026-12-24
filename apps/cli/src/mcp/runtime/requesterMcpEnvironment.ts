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
  machineEnvironment: ProcessEnvInput;
  /** Values the host already admitted for this requester's own launch. */
  requesterEnvironment?: Readonly<Record<string, string>>;
}> & (
  | Readonly<{ requester: CustodianRequesterAdmissionFacts | null; scope?: undefined }>
  | Readonly<{ requester: CustodianRequesterAdmissionFacts; scope: { kind: 'execution_run'; sessionAccountId?: string } }>
)): Promise<Readonly<{ env: ProcessEnvInput; expansionEnv: ProcessEnvInput; machineCustodian: boolean }>> {
  const own = input.requesterEnvironment ?? {};
  // A hosted Session holds no Machine environment, only its own launch environment
  // (hostedSessionScope.ts runInHostedSessionScope/runAddedHostedSession), which another person's
  // launch already had withheld (executeSpawnSessionRequest.ts:380 → resolveSpawnChildEnvironment.ts:845).
  const canUseHostedEnvironment = !input.scope || (input.scope.sessionAccountId !== undefined
    && input.scope.sessionAccountId === input.requester?.accountId);
  if (canUseHostedEnvironment && readHostedSessionScope() !== undefined) {
    const env: ProcessEnvInput = { ...sessionProcessEnvironment(), ...own };
    return { env, expansionEnv: env, machineCustodian: true };
  }
  if (input.requester === null || isCustodianRequesterAdmission(input.requester)) {
    const env: ProcessEnvInput = { ...input.machineEnvironment, ...own };
    return { env, expansionEnv: env, machineCustodian: true };
  }
  const { getDefaultEnvironment } = await import('@/mcp/sdk/clientStdio');
  return { env: { ...getDefaultEnvironment(), ...own }, expansionEnv: own, machineCustodian: false };
}
