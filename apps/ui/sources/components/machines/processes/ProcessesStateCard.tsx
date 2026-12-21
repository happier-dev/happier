import * as React from 'react';

import { MachineOfflineNotice } from '@/components/machines/page/MachineOfflineNotice';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { MachineProcessesState } from '@/sync/domains/machines/processes/machineProcessesStore';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

/** The same unavailable/read-failure presentation for the tree and its pushed owner/process page. */
export function ProcessesStateCard(props: Readonly<{
  status: MachineProcessesState['status'];
  reason: string | undefined;
  failure?: MachineProcessesState['failure'];
  online: boolean | null;
  machineName: string;
  onRetry: () => void;
  onOpenDoctor?: () => void;
  /** No header on this surface says the Machine is offline (a Session's Resources pane): the notice names it. */
  namesMachine?: boolean;
}>) {
  if (props.online === null) return <SurfaceStateCard testID="machine-processes-unknown" kind="unavailable" title={t('common.unknown')} />;
  if (props.online === false) {
    // The page header already says Offline (or Asleep); the tab says what that means here, in the page's one notice.
    return props.namesMachine
      ? <MachineOfflineNotice testID="machine-processes-offline-empty" title={t('machineProcesses.states.offlineTitle', { machine: props.machineName })}
        description={t('machineProcesses.states.offlineReason')} />
      : <MachineOfflineNotice testID="machine-processes-offline-empty" title={t('machineProcesses.states.offlineReason')} />;
  }
  if (props.status === 'loading') {
    return <SurfaceStateCard testID="machine-processes-loading" kind="loading" title={t('machineProcesses.states.loading')} />;
  }
  if (props.status === 'not_supported') {
    return <SurfaceStateCard testID="machine-processes-older" kind="unavailable"
      title={t('machineProcesses.states.olderHappier', { machine: props.machineName })} />;
  }
  const fallback = props.reason === 'helper_missing' ? t('machineProcesses.states.helperMissing') : t('machineProcesses.states.errorBody');
  const code = props.failure?.errorCode ?? props.reason;
  const presented = code && props.failure
    ? presentActionExecutionFailure({ ...props.failure, errorCode: code }, fallback, { closedCodesOnly: true })
    : null;
  return <SurfaceStateCard testID="machine-processes-error" kind="error"
    title={t('machineProcesses.states.errorTitle', { machine: props.machineName })}
    reason={presented?.reason ?? fallback}
    diagnosticCode={code ?? null}
    diagnosticDetail={presented?.technicalDetails.filter(detail => detail.key !== 'code').map(detail => `${detail.label}: ${detail.value}`).join('\n')}
    action={{ label: t('machineProcesses.states.tryAgain'), onPress: props.onRetry, testID: 'machine-processes-retry' }}
    secondaryAction={props.onOpenDoctor ? { label: t('machineProcesses.states.openDoctor'), onPress: props.onOpenDoctor } : undefined} />;
}
