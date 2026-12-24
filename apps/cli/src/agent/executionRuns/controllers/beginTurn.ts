import type { ExecutionRunProfileResultContract } from '@happier-dev/protocol/execution/runs/resultContract';

import type { ExecutionRunBackendController } from './types';

export function beginExecutionRunTurn(controller: ExecutionRunBackendController, resultContract?: ExecutionRunProfileResultContract): void {
  controller.turnCount += 1;
  controller.turnEpoch += 1;
  controller.turnInFlight = true;
  controller.buffer = '';
  controller.turnResultContract = resultContract;
  controller.sidechainStreamBuffer = '';
  controller.sidechainStreamKey = '';
}
