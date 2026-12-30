import * as React from 'react';

import { ExperimentStartWindow } from '@/components/experiments/ExperimentStartWindow';
import { describeExperimentRequest } from '@/components/experiments/experimentCopy';
import { EMPTY_EXPERIMENT_START_DRAFT, type ExperimentStartDraft, type ExperimentStartSubject } from '@/components/experiments/experimentStartDraft';
import { readExperimentStart, writeExperimentStartInputs } from '@/components/experiments/experimentStartInputs';
import { openOrdinaryNewSessionSeed } from '@/components/sessions/new/newSessionSeedNavigation';
import type { CustomModalInjectedProps } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { useServerScopedMachineLabel } from '@/sync/domains/state/storage';
import type { WorkflowRunNowRequest } from './useWorkflowRunNowController';

import { WorkflowProjectTargetControl } from '../editor/WorkflowProjectTargetControl';
import { WorkflowAccountLifetimeProvider } from '../workflowAccountScope';
import type { WorkflowRunComposerModalProps } from './useWorkflowRunComposerModal';
import { WorkflowPendingRunApprovalNotice } from './WorkflowStartingLine';

type StartInputs = NonNullable<WorkflowRunNowRequest['inputs']>;

const OPEN_SUBJECT: ExperimentStartSubject = { heading: null, now: null, versions: [] };

/**
 * The start of an experiment: its own window over the same start review every Workflow has. The review keeps the place,
 * the one admission and its refusal; this says what to improve instead of listing the Workflow's inputs.
 */
export function WorkflowExperimentStart(props: WorkflowRunComposerModalProps & CustomModalInjectedProps & Readonly<{
    accountLifetime?: ServerAccountScopeLifetime | null;
}>) {
    const { onRun, onCancel, startPlacement, accountLifetime, retainedRequest } = props;
    const [original] = React.useState(() => ({ ...(retainedRequest?.input.inputs ?? props.values) }));
    const [start] = React.useState(() => readExperimentStart(original) ?? { subject: OPEN_SUBJECT, draft: EMPTY_EXPERIMENT_START_DRAFT });
    const target = startPlacement?.target ?? null;
    const machineName = useServerScopedMachineLabel(props.serverId, startPlacement?.machineName ? null : target?.machineId);
    const begin = React.useCallback(async (draft: ExperimentStartDraft) => {
        if (draft.measurement !== null) {
            // The review closes this window itself once the Run is accepted.
            onRun(writeExperimentStartInputs(start.subject, draft, original) as StartInputs);
            return false;
        }
        if (!accountLifetime?.isCurrent()) return false;
        const outcome = await openOrdinaryNewSessionSeed({
            scope: accountLifetime.scope, isCurrent: () => accountLifetime.isCurrent(),
            seed: { prompt: describeExperimentRequest(start.subject, draft),
                ...(target ? { placement: { kind: 'exactTarget', serverId: accountLifetime.scope.serverId, machineId: target.machineId, directory: target.directory } } : {}) },
        });
        if (outcome.kind === 'opened') onCancel?.();
        return false;
    }, [accountLifetime, onCancel, onRun, original, start.subject, target]);
    return (
        <WorkflowAccountLifetimeProvider value={accountLifetime}>
            <ExperimentStartWindow {...start} onClose={props.onClose} setChrome={props.setChrome} onStart={begin}
                busy={props.pending === true} blocked={props.startDisabled === true} problem={props.startProblem?.message ?? null}
                notice={props.pendingApproval ? <WorkflowPendingRunApprovalNotice approval={props.pendingApproval} testID="experiment-start-approval" /> : null}
                place={startPlacement ? (
                    <WorkflowProjectTargetControl purpose="workflow" presentation="field" title={t('experiments.placeTitle')} accountLifetime={accountLifetime}
                        target={target} machines={startPlacement.machines} machineName={startPlacement.machineName ?? machineName}
                        onChange={retainedRequest ? undefined : startPlacement.onChange} testIDPrefix="experiment-start-place" />
                ) : null} />
        </WorkflowAccountLifetimeProvider>
    );
}
