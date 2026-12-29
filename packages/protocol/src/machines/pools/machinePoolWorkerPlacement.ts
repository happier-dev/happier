import { ProjectWorkerStatusResultV1Schema, type ProjectWorkerStatusInputV1 } from '../../actions/specs/projectWorkers.js';
import type { ActionExecuteResult } from '../../actions/actionExecutionResult.js';
import { machinePoolComputersV1, machinePoolMembersByTier, selectMachinePoolCandidate, type MachinePoolWorkerObservationV1 } from './machinePoolPlacement.js';
import type { MachinePoolResolveInputV1, MachinePoolResolveResultV1, MachinePoolRoutingViewV1 } from './v1.js';
import { ProjectWorkerNoAcceptanceReasonV1Schema } from '../../workspaces/projectWorkerExecutionV1.js';

/** Exact target reads through the Action front door; selection remains advisory and never wakes. */
export async function resolveMachinePoolWorkerCandidateV1(input: Readonly<{
  request: Extract<MachinePoolResolveInputV1, { purpose: 'finite' | 'service-start' }>;
  pool: MachinePoolRoutingViewV1;
  status(request: ProjectWorkerStatusInputV1): Promise<ActionExecuteResult>;
  resolveSleeping?(): Promise<MachinePoolResolveResultV1 | undefined>;
  signal?: AbortSignal;
}>): Promise<MachinePoolResolveResultV1> {
  const { request, pool } = input;
  input.signal?.throwIfAborted();
  const enabled = machinePoolComputersV1(pool.pool.members).filter(member => member.enabled);
  const members = enabled.filter(member => member.state === 'connected');
  if (request.purpose === 'finite' && members.length === 0 && pool.availability.state === 'known'
    && enabled.some(member => member.presetId !== undefined && member.state === 'offline')) {
    const sleeping = await input.resolveSleeping?.();
    if (sleeping) return sleeping;
  }
  let eligibilityUnknown = false;
  for (const tier of machinePoolMembersByTier(members)) {
    const observations = new Map<string, MachinePoolWorkerObservationV1>();
    await Promise.all(tier.map(async (member) => {
      const outcome = await input.status({
        workspace: request.workspace,
        destination: { kind: 'machine', machineId: member.machineId },
        purpose: request.purpose,
        ...(request.memoryDemand ? { memoryDemand: request.memoryDemand } : {}),
      });
      if (!outcome.ok) { eligibilityUnknown = true; return; }
      const status = ProjectWorkerStatusResultV1Schema.safeParse(outcome.result);
      if (!status.success) { eligibilityUnknown = true; return; }
      const value = status.data;
      // A result for another Home or Machine cannot establish this member's eligibility.
      if (value.eligible && (value.candidate.serverId !== request.workspace.serverId
        || value.candidate.machineId !== member.machineId)) { eligibilityUnknown = true; return; }
      if (!value.eligible && !ProjectWorkerNoAcceptanceReasonV1Schema.safeParse(value.explanation).success) {
        eligibilityUnknown = true;
      }
      observations.set(member.machineId, {
        eligible: value.eligible,
        ...(value.eligible && value.canStartNow !== undefined ? { canStartNow: value.canStartNow } : {}),
        load: value.load.kind === 'known'
          ? { state: 'known', running: value.load.running, queued: value.load.queued }
          : { state: 'unknown' },
        ...(value.observedMemory ? { observedMemory: value.observedMemory } : {}),
      });
    }));
    input.signal?.throwIfAborted();
    const candidate = selectMachinePoolCandidate({
      members: tier,
      availableMachineIds: new Set(tier.map((member) => member.machineId)),
      requestKey: request.requestKey,
      purpose: request.purpose,
      routing: pool.pool.routing,
      observations,
    });
    if (candidate) return { kind: 'resolved', poolId: request.poolId, ...candidate };
  }
  return { kind: 'unavailable', poolId: request.poolId,
    reason: pool.pool.members.length === 0 ? 'empty'
      : pool.availability.state === 'unknown' ? 'presence_unavailable'
        : eligibilityUnknown ? 'worker_status_unavailable' : 'no_available_machine' };
}
