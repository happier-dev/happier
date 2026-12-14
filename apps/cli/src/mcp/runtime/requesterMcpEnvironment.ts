import type { ProcessEnvInput } from '@/utils/processEnv/buildScopedProcessEnv';

/**
 * The one rule for MCP servers this daemon starts or connects for a requester: only the Machine's
 * custodian may read or inherit the daemon's environment. Another person's definition expands
 * `${NAME}` from that requester's own values alone, and its process gets the MCP SDK's safe
 * defaults (PATH, HOME, …) so the command still resolves.
 */
export async function selectRequesterMcpEnvironment(input: Readonly<{
  isMachineCustodian: boolean;
  machineEnvironment: ProcessEnvInput;
  /** Values the host already admitted for this requester's own launch. */
  requesterEnvironment?: Readonly<Record<string, string>>;
}>): Promise<Readonly<{ env: ProcessEnvInput; expansionEnv: ProcessEnvInput }>> {
  const own = input.requesterEnvironment ?? {};
  if (input.isMachineCustodian) {
    const env = { ...input.machineEnvironment, ...own };
    return { env, expansionEnv: env };
  }
  const { getDefaultEnvironment } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  return { env: { ...getDefaultEnvironment(), ...own }, expansionEnv: own };
}
