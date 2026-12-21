import { SESSION_STOP_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { MachineProcessTargetV1 } from '@happier-dev/protocol/machines/processes/machineProcessesV1';

import type { ProcessesOwnerItem } from './processesPresentation';

type ProcessesOwnerStopTarget = Readonly<
  | { actionId: typeof SESSION_STOP_ACTION_ID_V1; sessionId: string }
  | { actionId: 'machines.processes.stop'; target: MachineProcessTargetV1 }
>;

/** The daemon reports hosted Sessions explicitly. A missing native root alone conveys no Stop target. */
export function resolveProcessesOwnerStopTarget(item: ProcessesOwnerItem): ProcessesOwnerStopTarget | null {
  const { owner, hostedSession } = item.owner;
  if (owner.kind === 'session' && hostedSession === true) {
    return { actionId: SESSION_STOP_ACTION_ID_V1, sessionId: owner.sessionId };
  }
  return item.rootRef
    ? { actionId: 'machines.processes.stop', target: { ref: item.rootRef, expect: { level: item.rootLevel, owner } } }
    : null;
}
