import type { MachinePresetCollectionSettledResult, OpenedMachinePresetActionOutputV1 } from '@/sync/ops/machines/machinePresetCollectionClient';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { alertActionFailure, readSafeFailureDetails } from '@/utils/errors/alertActionFailure';

type PresetWriteResult = MachinePresetCollectionSettledResult<OpenedMachinePresetActionOutputV1<'machines.presets.create' | 'machines.presets.archive'>>;

/** Says why a preset was not saved, in the words of its refusal: on the Presets page and where a computer is picked. */
export function presentPresetWriteFailure(result: PresetWriteResult) {
  const failure = result.kind === 'failed' ? { ...result.failure, code: result.code }
    : result.value.kind === 'conflict' ? { code: 'revision_conflict' } : result.value;
  return alertActionFailure({
    reason: resolveActionExecutionErrorMessage(failure, t('errors.tryAgain')),
    code: 'code' in failure ? failure.code : null,
    ...(result.kind === 'failed' && result.failure ? {
      context: readSafeFailureDetails(result.failure.details),
      failureCause: result.failure.failureCause,
    } : {}),
  });
}
