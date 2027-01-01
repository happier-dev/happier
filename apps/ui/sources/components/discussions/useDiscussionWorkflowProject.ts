import * as React from 'react';
import type { WorkflowProjectTargetV1, WorkflowTriggerProjectV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { resolveContextualWorkflowProjectTarget } from '@/components/workflows/screens/resolveContextualWorkflowTarget';
import { useWorkflowEditorAccountMemory } from '@/components/workflows/screens/useWorkflowEditorAccountMemory';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveFleetMachineAvailability } from '@/sync/domains/machines/administration/fleetUnion';
import { useMachineReachabilityRevision } from '@/sync/domains/machines/reachability/useMachineReachabilityRevision';
import type { Machine } from '@/sync/domains/state/storageTypes';
import {
  isWorkflowTriggerProject,
  type WorkflowAuthoringTarget,
} from '@/sync/domains/workflows/workflowProjectTarget';
import { useMachineListForServer } from '@/sync/store/hooks';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';

const NO_MACHINES: never[] = [];

/**
 * The computers that can run Fresh opinions now, for a start that does without one when there is none.
 * It asks Sessions that already exist, and a computer that starts this person's Sessions without their sign-in,
 * also their own Restricted one, opens only those its own Run started.
 * Null while the computers are still being read.
 */
export function useFreshOpinionsMachines(
  { scope }: ServerAccountScopeLifetime,
  presented: boolean,
): readonly Machine[] | null {
  const machines = useMachineListForServer(scope.serverId, true, presented, 'launch');
  const reachabilityRevision = useMachineReachabilityRevision(presented, scope);
  return React.useMemo(() => machines?.filter((machine) => {
    const status = resolveFleetMachineAvailability(scope, machine);
    // Not heard from yet isn't off: the start itself says so when it is.
    return (status === 'online' || status === 'unknown') && machine.access?.sessionStart === undefined;
  }) ?? null, [machines, scope, reachabilityRevision]);
}

/**
 * Where a Workflow started from a Discussion runs (the composer's Run… and a second opinion asked of
 * several, which starts Fresh opinions). A Discussion has no Machine of its own, so it starts at the
 * contextual default New Session uses until the person chooses through `WorkflowProjectTargetControl`. A Review
 * started outside a Session opens on the same default.
 * `project` is the admitted placement, or null while nothing resolves. `offered` narrows the computers to a host's own.
 */
export function useDiscussionWorkflowProject(
  accountLifetime: ServerAccountScopeLifetime | null,
  enabled = true,
  initialTarget?: WorkflowProjectTargetV1,
  offered?: readonly Machine[] | null,
): Readonly<{
  target: WorkflowAuthoringTarget | null;
  project: WorkflowTriggerProjectV1 | null;
  machines: readonly Machine[];
  machineName: string | null;
  choose: (target: WorkflowAuthoringTarget) => void;
}> {
  const listed = useMachineListForServer(accountLifetime?.scope.serverId ?? '', enabled && offered === undefined, true, 'launch');
  const machines = (offered === undefined ? listed : offered) ?? NO_MACHINES;
  const { recentMachinePaths } =
    useWorkflowEditorAccountMemory(enabled ? accountLifetime : null, { workspaceRefs: false });
  const [chosen, setChosen] = React.useState<WorkflowAuthoringTarget | null>(
    initialTarget ?? null,
  );
  const resolved = React.useMemo(
    () =>
      resolveContextualWorkflowProjectTarget({
        machines,
        recentMachinePaths,
        scope: accountLifetime?.isCurrent() ? accountLifetime.scope : null,
      }),
    [machines, accountLifetime, recentMachinePaths],
  );
  // The contextual default is a value: keep one identity per Machine and folder, so consumers (the Run
  // chip, the composer's chip rail) do not change on every recent-paths read.
  const contextualKey = resolved
    ? JSON.stringify([resolved.machineId, resolved.directory])
    : null;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const contextual = React.useMemo(() => resolved, [contextualKey]);
  const target = chosen && (offered === undefined || machines.some((entry) => entry.id === chosen.machineId)) ? chosen : contextual;
  const project =
    target &&
    isWorkflowTriggerProject(target) &&
    target.directory.trim().length > 0
      ? target
      : null;
  const machine = machines.find((entry) => entry.id === target?.machineId);
  return {
    target,
    project,
    machines,
    machineName: machine ? getMachineDisplayName(machine) : null,
    choose: setChosen,
  };
}
