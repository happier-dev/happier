import type { MachineProcessesStartAgainResultV1 } from '@happier-dev/protocol/machines/processes/machineProcessesV1';

import { resolveReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

export function describeProcessStartAgainFailure(result: MachineProcessesStartAgainResultV1, fallback: string): string {
  const service = result.serviceStart?.response;
  if (service?.reasonCode) {
    const copy = resolveReasonCopy({
      kind: 'localServiceAction',
      reasonCode: service.reasonCode,
      prerequisite: service.prerequisite,
      establishmentFailure: service.establishmentFailure,
    });
    return resolveActionExecutionErrorMessage({ code: service.reasonCode }, copy.body, { closedCodesOnly: true });
  }
  if (result.reasonCode === 'adapter_unavailable' || result.reasonCode === 'browser_adapter_unavailable') {
    return resolveReasonCopy({ kind: 'browserFrame', reasonCode: result.reasonCode }).body;
  }
  return resolveActionExecutionErrorMessage({ code: result.reasonCode }, fallback, { closedCodesOnly: true });
}
