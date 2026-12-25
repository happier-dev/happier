import type { MachineProcessTargetV1 } from '@happier-dev/protocol/machines/processes/machineProcessesV1';

import type { ProcessesOwnerItem } from './processesPresentation';

/** What Stop is aimed at. A Session in the shared process names itself there: the computer ends only that Session. */
export function resolveProcessesOwnerStopTarget(item: ProcessesOwnerItem): MachineProcessTargetV1 | null {
  const { owner, root } = item.owner;
  return root ? { ref: root.ref, expect: { level: root.level, owner } } : null;
}
