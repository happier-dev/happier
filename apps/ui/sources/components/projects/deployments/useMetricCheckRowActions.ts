import * as React from 'react';
import type { CollectionRowActions } from '@happier-dev/plugin-ui';
import { isWorkflowCheckNowRefusalCodeV1, type WorkflowCheckNowRefusalCodeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { publishWorkflowTriggerPostWriteFailure } from '@/components/workflows/presentation/workflowPostWriteNotice';
import { describeKnownWorkflowRunFailure, resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { MonitoringLookFailed } from '@/components/workflows/checks/monitoringCheckNow';
import type { MetricCheckRow } from '@/components/workflows/checks/monitoringMetricChecks';
import { useTransientCommandAcknowledgement } from '@/hooks/ui/useTransientCommandAcknowledgement';
import { Modal } from '@/modal';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { t } from '@/text';

import { MetricCheckActionsContext, metricCheckPausedUntil, metricCheckTitle, type MetricCheckListRow, type MetricCheckRowActions } from './metricCheckRows';
import { showPauseMetricCheckSheet } from './PauseMetricCheckSheet';

const n = 'projects.deployments.monitoring.metric' as const;
const NONE: CollectionRowActions = Object.freeze({});

/** Opens the check where it is changed; a refusal says why and leaves the person in the list. */
export async function openMetricCheckRow(actions: MetricCheckRowActions | null, metric: MetricCheckRow): Promise<void> {
  try {
    await actions?.open(metric);
  } catch (error) {
    void Modal.alert(t(`${n}.openFailed`), resolveWorkflowProblemPresentation(error).message);
  }
}

/** Why a look asked for now found nothing to look at, in the person's words. */
function describeNoLook(error: unknown, computer: string | null): string {
  const refused: Readonly<Record<WorkflowCheckNowRefusalCodeV1, string>> = { check_now_paused: t('viewChecks.checkNowPaused'),
    machine_offline: t('viewChecks.checkNowOffline', { computer }), check_now_unsupported: t('viewChecks.checkNowUnsupported') };
  const code = error instanceof WorkflowActionError || error instanceof MonitoringLookFailed ? error.code : null;
  if (isWorkflowCheckNowRefusalCodeV1(code)) return refused[code];
  if (error instanceof MonitoringLookFailed) {
    return (code === null ? null : describeKnownWorkflowRunFailure(code, undefined, computer)?.message) ?? t('viewChecks.notRead');
  }
  return resolveWorkflowProblemPresentation(error, undefined, { machineName: computer }).message;
}

/**
 * The look a person asked for between a check's own times, the same wherever the check is shown. `look` is null where
 * this client can't ask for the check, and for one of a list, which has no number to read.
 */
export function useMetricCheckNow(metric: MetricCheckRow | null) {
  const checkNow = React.useContext(MetricCheckActionsContext)?.checkNow;
  const able = checkNow && metric?.canChange && metric.state.kind !== 'stopped' && metric.sourceKind !== 'list' && checkNow.canAsk(metric) ? checkNow : null;
  const command = useTransientCommandAcknowledgement<true>('monitoring.checkNow', able?.accountLifetime ?? null, able && metric ? metric.key : null);
  const computer = useServerScopedMachineLabel(able?.accountLifetime.scope.serverId ?? null, able ? metric?.machineId ?? null : null);
  const state = able && metric ? command.stateFor(metric.key) : 'idle';
  return {
    looking: state === 'submitting',
    /** What its line says while it looks and right after. */
    words: state === 'submitting' ? t('viewChecks.looking') : state === 'acknowledged' ? t('viewChecks.readNow') : null,
    look: !able || !metric ? null : (onFailed: (why: string) => void) => void command.run({ commandId: metric.key,
      submit: async () => { await able.look(metric); return true; }, onError: (error) => onFailed(describeNoLook(error, computer)) }),
  };
}

/** The menu of a check of a number: look now, pause it until a day, let it go on, change it, or stop it. A check removed before its first reading can be undone. Somebody else's has none. A page says itself why it could not look (`onLook`, null when it starts); a list tells it. */
export function useMetricCheckRowActions(row: MetricCheckListRow | null, onLook?: (failed: string | null) => void): CollectionRowActions {
  const actions = React.useContext(MetricCheckActionsContext);
  const { looking, look } = useMetricCheckNow(row?.metric ?? null);
  const [busy, setBusy] = React.useState(false);
  if (!row || !actions || !row.metric.canChange) return NONE;
  const { metric } = row;
  const name = metricCheckTitle(metric);
  const attempt = async (title: string, run: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await run();
    } catch (error) {
      void Modal.alert(title, resolveWorkflowProblemPresentation(error).message);
    } finally {
      setBusy(false);
    }
  };
  const stop = async () => {
    const result = await actions.stop(metric);
    const key = `metric-check-stopped:${metric.key}`;
    const showStopped = () => publishPresentationNotice({ key, severity: 'info', message: t(`${n}.stoppedNotice`, { name }), emphasis: name,
      ...(result.kind === 'removed' ? { undo: {
        label: t('common.undo'),
        // Its approval canceled: the check is still stopped, so Undo stays.
        run: () => void result.undo().then((done) => { if (done === false) showStopped(); }).catch((error: unknown) => publishPresentationNotice({ key, severity: 'error',
          message: [t(`${n}.undoFailed`), resolveWorkflowProblemPresentation(error).message].filter(Boolean).join('. ') })),
      } } : {}),
    });
    showStopped();
    if (result.receipt) publishWorkflowTriggerPostWriteFailure(result.receipt);
  };
  const { kind } = metric.state;
  // Only a check with times of its own can wait for a day; an event's is paused in its window.
  const pause = metric.trigger.kind === 'schedule' ? actions.pause : undefined;
  const pausedUntil = metricCheckPausedUntil(metric);
  return {
    busy,
    secondaryActions: [
      look ? { id: 'check-now', label: t('projects.deployments.services.checkNow'), subtitle: t('viewChecks.usesNoAi'), disabled: looking } : null,
      kind === 'paused' ? { id: 'resume', label: t(`${n}.goOn`), disabled: busy, ...(pausedUntil ? { subtitle: pausedUntil } : {}) }
        : kind === 'stopped' ? { id: 'resume', label: t(`${n}.startAgain`), disabled: busy }
          : pause ? { id: 'pause', label: t(`${n}.pauseUntil`), disabled: busy } : null,
      kind === 'stopped' ? null : { id: 'change', label: t(`${n}.change`), disabled: busy },
      kind === 'stopped' ? null : { id: 'stop', label: t(`${n}.stop`), disabled: busy,
        ...(row.readings.length > 0 ? { subtitle: t(`${n}.stopKept`) } : {}) },
    ].filter((action) => action !== null),
    secondaryActionsSheet: { title: name },
    onSecondaryAction: (id, selection) => {
      if (id === 'check-now') {
        onLook?.(null);
        look?.(onLook ?? ((why) => void Modal.alert(t('viewChecks.checkNowFailed'), why)));
      } else if (id === 'pause' && pause) showPauseMetricCheckSheet({ onPause: (until) => pause(metric, until),
        anchor: resolvePressTriggerAnchor({ currentTarget: selection?.anchorRef?.current }) });
      else if (id === 'change') void openMetricCheckRow(actions, metric);
      else if (id === 'resume') void attempt(t(`${n}.startFailed`), () => actions.resume(metric));
      else void attempt(t(`${n}.stopFailed`), stop);
    },
  };
}
