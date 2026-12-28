import type { ManagedServiceUnavailableReasonV1 } from '@happier-dev/protocol';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { describeActionExecutionPrerequisite, presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import type { MachineServicesListState } from './useMachineServices';

type ListState =
  | Readonly<{ kind: 'offline' }>
  | Readonly<{ kind: 'unavailable'; reason: ManagedServiceUnavailableReasonV1 }>
  | (Readonly<{ kind: 'error' }> & NonNullable<MachineServicesListState['error']>);

/** A state replaces the table only when there are no rows to keep showing. */
export function readMachineServicesListFailure(
  list: MachineServicesListState,
  online: boolean | null,
): ListState | null {
  // A retry shows its progress where the rows will be (the skeleton), not the failure it is replacing.
  if (list.rows || list.pending) return null;
  if (list.unavailable)
    return { kind: 'unavailable', reason: list.unavailable };
  if (list.error)
    return online === false
      ? { kind: 'offline' }
      : { kind: 'error', ...list.error };
  return null;
}

export function MachineServicesListFailure(
  props: Readonly<{
    state: ListState;
    machineName: string;
    onRetry: () => void;
    testIDPrefix: string;
  }>,
) {
  const { state, machineName, testIDPrefix } = props;
  const retry = {
    label: t('common.retry'),
    onPress: props.onRetry,
    testID: `${testIDPrefix}-retry`,
  };
  if (state.kind === 'offline') {
    return (
      <SurfaceStateCard
        testID={`${testIDPrefix}-offline`}
        kind="unavailable" iconName="wifi-slash"
        title={t('machineServices.offline.title', { machine: machineName })}
        reason={t('machineServices.offline.body')}
      />
    );
  }
  if (state.kind === 'unavailable') {
    return (
      <SurfaceStateCard
        testID={`${testIDPrefix}-unavailable-${state.reason}`}
        kind="unavailable"
        title={t('machineServices.unavailable.title', { machine: machineName })}
        reason={
          state.reason === 'unsupported'
            ? t('machineServices.unavailable.unsupported')
            : t('machineServices.unavailable.body')
        }
        diagnosticCode={state.reason}
        {...(state.reason === 'unsupported' ? {} : { action: retry })}
      />
    );
  }
  const failure = presentActionExecutionFailure({ ok: false, errorCode: state.code, details: state.details }, undefined, { closedCodesOnly: true });
  return (
    <SurfaceStateCard
      testID={`${testIDPrefix}-error`}
      kind="error"
      title={t('machineServices.error.title')}
      reason={failure.reason}
      diagnosticDetail={failure.technicalDetails.filter(detail => detail.key !== 'code').map(detail => `${detail.label}: ${detail.value}`).join('\n')}
      diagnosticCode={state.code}
      action={state.retryable === false || describeActionExecutionPrerequisite(state.code) ? undefined : retry}
    />
  );
}
