import * as React from 'react';
import type { CollectionRowActions } from '@happier-dev/plugin-ui';

import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import type { MetricCheckRow } from '@/components/workflows/checks/monitoringMetricChecks';
import { Modal } from '@/modal';
import { t } from '@/text';

import { MetricCheckActionsContext, metricCheckTitle, type MetricCheckListRow, type MetricCheckRowActions } from './metricCheckRows';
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

/** The menu of a check of a number: pause it until a day, let it go on, or stop it, with Undo. Somebody else's has none. */
export function useMetricCheckRowActions(row: MetricCheckListRow | null): CollectionRowActions {
  const actions = React.useContext(MetricCheckActionsContext);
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
    const { undo } = await actions.stop(metric);
    const key = `metric-check-stopped:${metric.key}`;
    publishPresentationNotice({ key, severity: 'info', message: t(`${n}.stoppedNotice`, { name }), emphasis: name, undo: {
      label: t('common.undo'),
      run: () => void undo().catch((error: unknown) => publishPresentationNotice({ key, severity: 'error',
        message: [t(`${n}.undoFailed`), resolveWorkflowProblemPresentation(error).message].filter(Boolean).join('. ') })),
    } });
  };
  const { kind } = metric.state;
  const { pause } = actions;
  return {
    busy,
    secondaryActions: [
      kind === 'paused' ? { id: 'resume', label: t(`${n}.goOn`), disabled: busy }
        : kind === 'stopped' ? { id: 'resume', label: t(`${n}.startAgain`), disabled: busy }
          : pause ? { id: 'pause', label: t(`${n}.pauseUntil`), disabled: busy } : null,
      kind === 'stopped' ? null : { id: 'stop', label: t(`${n}.stop`), destructive: true, disabled: busy },
    ].filter((action) => action !== null),
    onSecondaryAction: (id) => {
      if (id === 'pause' && pause) showPauseMetricCheckSheet({ name, onPause: (until) => pause(metric, until) });
      else if (id === 'resume') void attempt(t(`${n}.startFailed`), () => actions.resume(metric));
      else void attempt(t(`${n}.stopFailed`), stop);
    },
  };
}
