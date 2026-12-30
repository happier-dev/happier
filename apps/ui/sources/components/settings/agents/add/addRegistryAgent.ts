import {
  AgentsAcpBackendsInstallFromRegistryOutputV1Schema,
  AgentsAcpBackendsInstallFromRegistryPartialV1Schema,
  type RegistryAgentInstallFailureV1,
} from '@happier-dev/protocol/acp/catalog/registry/registryInstallActionV1';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import type {
  AcpRegistryAgentV1,
  RegistryItemSummaryV1,
} from '@happier-dev/protocol/registries';

import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { t } from '@/text';

import type { AgentInstallChoice } from './AgentRegistryDetail';
import { resolveAgentMachineFits, type AgentAddMachine } from './agentAddRows';

/** What the add owns per row, after the primary resolved. */
export type AgentAddState = Readonly<{
  status: 'added';
  definitionId: string;
  installOn: readonly string[];
  jobs?: readonly Readonly<{ machineId: string; jobId: string }>[];
  failures?: readonly RegistryAgentInstallFailureV1[];
}>;

type Execute = ReturnType<typeof useMountedActionExecution>['execute'];

/**
 * Add agent: the details name the agent, its download and the machines installing now or on first use, so pressing Add
 * is the yes. The one Action writes the definition and starts each machine's job. A saved Ask still asks; `null` when
 * the person declines it (nothing changes).
 */
export async function addRegistryAgent(
  input: Readonly<{
    row: Pick<RegistryItemSummaryV1, 'sourceId' | 'itemId'>;
    agent: AcpRegistryAgentV1;
    machines: readonly AgentAddMachine[];
    choice: AgentInstallChoice;
    /** Explicit recovery targets this machine even while its presence is stale. */
    retryMachineId?: string;
    execute: Execute;
    /** The caller's original Account and admitted source/pin must still be current. */
    isCurrent?: () => boolean;
  }>,
): Promise<Omit<AgentAddState, 'status'> | null> {
  if (input.isCurrent?.() === false) return null;
  const fits = resolveAgentMachineFits(
    input.agent.distributions,
    input.retryMachineId ? input.machines.filter(machine => machine.machineId === input.retryMachineId) : input.machines,
  );
  const runnable = fits
    .filter(({ fit }) => fit.kind === 'can_run')
    .map(({ machine }) => machine);
  const now =
    input.choice === 'now'
      ? runnable.filter((machine) => input.retryMachineId === machine.machineId || !machine.offline)
      : [];
  const installOn = now.map((machine) => machine.machineId);
  const result = await input.execute(
    'agents.acp.backends.installFromRegistry',
    {
      fromRegistry: {
        sourceId: input.row.sourceId,
        itemId: input.row.itemId,
        version: input.agent.version,
      },
      ...(installOn.length > 0 ? { installOn } : {}),
    },
    // Answers only the default question of this Action; an Ask the person saved still wins.
    { presentUserConfirmation: { actionId: 'agents.acp.backends.installFromRegistry' } },
  );
  if (!result.ok && isActionApprovalDeclinedErrorCode(result.errorCode)) return null;
  if (!result.ok && result.errorCode === 'agent_install_partial') {
    const { definitionId, jobs, failures } = AgentsAcpBackendsInstallFromRegistryPartialV1Schema.parse(result.details);
    return { definitionId, installOn, jobs, failures };
  }
  if (!result.ok)
    throw new Error(result.error || t('capabilities.add.addFailed'));
  const output = AgentsAcpBackendsInstallFromRegistryOutputV1Schema.parse(
    result.result,
  );
  return {
    definitionId: output.definitionId,
    installOn: output.jobs.map((job) => job.machineId),
    jobs: output.jobs,
    failures: [],
  };
}
