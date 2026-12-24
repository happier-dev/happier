import { DaemonAgentInstallStartResponseSchema } from '@happier-dev/protocol/daemon/agent-install-jobs';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { WorkflowTargetUnavailableDetailsV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readManagedMachines, type ReadManagedMachinesInput } from '@/machines/managed/readManagedMachine';
import type { MachineActionDirectTargetTransport } from '@/session/actions/createCliActionDeps';
import type { createCredentialedWorkflowMaterializationHostV1 } from '@/session/actions/workflowMaterializationHost';

type Materialization = Omit<Awaited<ReturnType<ReturnType<typeof createCredentialedWorkflowMaterializationHostV1>>>, 'agentStartPolicySnapshot'>;

/**
 * Whether the Home made this computer for this Account. Such a record names no computer that controls it.
 * A person's own computer has no record, and an unreadable record is not consent.
 */
export async function isHomeMadeOwnComputer(input: ReadManagedMachinesInput & Readonly<{
  enrolledMachineId: string; accountId: string;
}>): Promise<boolean> {
  const { accountId, ...read } = input;
  try {
    return (await readManagedMachines(read)).some(machine => machine.homeId === input.homeId
      && machine.enrolledMachineId === input.enrolledMachineId && !machine.controller
      && machine.custodianAccountId === accountId && (machine.enrollmentAccountId ?? accountId) === accountId);
  } catch {
    input.signal?.throwIfAborted();
    return false;
  }
}

/**
 * A computer the Home made for a person starts without the Agents the person chose, and nobody is there to
 * install one. The person's choice of Agent and cloud computer is the consent, so the Run's admission installs
 * a missing Agent through the daemon's installer once, then checks this computer again.
 */
export function installMissingAgentsDuringAdmission<Host extends Materialization>(input: Readonly<{
  materialization: Host;
  /** Observes this computer again; a materialization keeps its first observation. */
  observeAgain: () => Promise<Materialization>;
  mayInstall: () => Promise<boolean>;
  transport: MachineActionDirectTargetTransport;
  signal?: AbortSignal;
}>): Host {
  const { materialization, signal } = input;
  const install = async (agentId: string): Promise<Materialization | { errorCode: string } | null> => {
    if (!await input.mayInstall()) return null;
    let response;
    try {
      response = DaemonAgentInstallStartResponseSchema.parse(await input.transport.invoke(RPC_METHODS.DAEMON_AGENTS_INSTALL_START,
        { agentId, intent: 'install', consent: { vendorRecipe: true }, waitForTerminal: true }, signal ? { signal } : undefined));
    } catch {
      signal?.throwIfAborted();
      return { errorCode: 'install_unavailable' };
    }
    signal?.throwIfAborted();
    if (response.ok) return await input.observeAgain();
    const outcome = 'details' in response && 'outcome' in response.details ? response.details.outcome : null;
    return { errorCode: outcome?.kind === 'failed' ? outcome.code : response.errorCode };
  };
  // Steps are checked in parallel and often share one Agent.
  const installs = new Map<string, ReturnType<typeof install>>();
  const resolveTargetAvailability: Materialization['effects']['resolveTargetAvailability'] = async (leaf, context) => {
    const availability = await materialization.effects.resolveTargetAvailability(leaf, context);
    if (typeof availability === 'boolean' || availability.reason !== 'agent_not_installed' || !availability.agentId) return availability;
    let installing = installs.get(availability.agentId);
    if (!installing) installs.set(availability.agentId, installing = install(availability.agentId));
    const installed = await installing;
    if (!installed) return availability;
    if ('errorCode' in installed) return { ...availability, errorCode: installed.errorCode } satisfies WorkflowTargetUnavailableDetailsV1;
    return await installed.effects.resolveTargetAvailability(leaf, context);
  };
  return { ...materialization, effects: { ...materialization.effects, resolveTargetAvailability } };
}
