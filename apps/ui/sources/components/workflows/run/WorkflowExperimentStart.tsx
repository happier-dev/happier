import * as React from 'react';
import type { RoleOverrideV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';

import { FieldItem } from '@/components/ui/forms/FieldItem';
import { ExperimentStartWindow } from '@/components/experiments/ExperimentStartWindow';
import { describeExperimentRequest } from '@/components/experiments/experimentCopy';
import { EMPTY_EXPERIMENT_START_DRAFT, type ExperimentStartDraft, type ExperimentStartSubject } from '@/components/experiments/experimentStartDraft';
import { readExperimentStart, writeExperimentStartInputs } from '@/components/experiments/experimentStartInputs';
import { openOrdinaryNewSessionSeed } from '@/components/sessions/new/newSessionSeedNavigation';
import type { CustomModalInjectedProps } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { useServerScopedMachineLabel } from '@/sync/domains/state/storage';
import { buildWorkflowRunStartInputs, projectWorkflowRunInputFields } from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowRunNowRequest } from './useWorkflowRunNowController';

import { WorkflowProjectTargetControl } from '../editor/WorkflowProjectTargetControl';
import { WorkflowAccountLifetimeProvider } from '../workflowAccountScope';
import type { WorkflowRunComposerModalProps } from './useWorkflowRunComposerModal';
import { useWorkflowRunRoleSelections, workflowUsedRoleIds, WorkflowRunRoles } from './WorkflowRunRoles';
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
    const [original] = React.useState(() => {
        if (retainedRequest) return { ...(retainedRequest.input.inputs ?? props.values) };
        const fields = projectWorkflowRunInputFields({
            inputs: props.inputs,
            values: props.values,
            ...(props.originSession ? { originSession: props.originSession } : {}),
        });
        return { ...props.values, ...buildWorkflowRunStartInputs(fields) };
    });
    const [start] = React.useState(() => readExperimentStart(original) ?? { subject: OPEN_SUBJECT, draft: EMPTY_EXPERIMENT_START_DRAFT });
    const target = startPlacement?.target ?? null;
    const directory = typeof target?.directory === 'string' ? target.directory : null;
    const machineName = useServerScopedMachineLabel(props.serverId, startPlacement?.machineName ? null : target?.machineId);
    const [chosenAgents, setChosenAgents] = React.useState<readonly RoleOverrideV1[]>([]);
    const agentChoices = retainedRequest?.input.roleOverrides ?? chosenAgents;
    const roleIds = React.useMemo(() => props.definition ? workflowUsedRoleIds(props.definition) : [], [props.definition]);
    const roles = useWorkflowRunRoleSelections(props.definition, roleIds, agentChoices, { enabled: roleIds.length > 0,
        start: retainedRequest ? undefined : { serverId: props.serverId, machineId: target?.machineId ?? null } });
    // An agent could not be asked: the start review only knows refusals of a Run.
    const [askRefusal, setAskRefusal] = React.useState<string | null>(null);
    const begin = React.useCallback(async (draft: ExperimentStartDraft) => {
        setAskRefusal(null);
        if (draft.measurement !== null) {
            // The review closes this window itself once the Run is accepted.
            onRun(writeExperimentStartInputs(start.subject, draft, original) as StartInputs, roles.startOverrides);
            return false;
        }
        if (!accountLifetime?.isCurrent()) return false;
        const outcome = await openOrdinaryNewSessionSeed({
            scope: accountLifetime.scope, isCurrent: () => accountLifetime.isCurrent(),
            seed: { prompt: describeExperimentRequest(start.subject, draft),
                ...(target ? { placement: { kind: 'exactTarget', serverId: accountLifetime.scope.serverId, machineId: target.machineId,
                    ...(directory === null ? {} : { directory }) } } : {}),
                // Without a Project the computer makes the folder: an intent, not a path.
                ...(target?.directory && typeof target.directory === 'object' ? { directoryIntent: target.directory } : {}) },
        });
        if (outcome.kind === 'opened') onCancel?.();
        else setAskRefusal(t('pluginRuntime.actionUnavailable'));
        return false;
    }, [accountLifetime, onCancel, onRun, original, roles.startOverrides, start.subject, target, directory]);
    return (
        <WorkflowAccountLifetimeProvider value={accountLifetime}>
            <ExperimentStartWindow {...start} onClose={props.onClose} setChrome={props.setChrome} onStart={begin}
                busy={props.pending === true} blocked={props.startDisabled === true} problem={props.startProblem?.message ?? askRefusal}
                notice={props.pendingApproval ? <WorkflowPendingRunApprovalNotice approval={props.pendingApproval} testID="experiment-start-approval" /> : null}
                agents={roleIds.length > 0 ? <WorkflowRunRoles roles={roles} overrides={agentChoices} onChange={setChosenAgents} pending={props.pending === true || retainedRequest != null}
                    prefix="experiment-start" engineOnly serverId={props.serverId} machineId={target?.machineId ?? null} directory={directory} /> : undefined}
                place={startPlacement ? (
                    <FieldItem label={t('experiments.placeTitle')}>
                        <WorkflowProjectTargetControl purpose="workflow" presentation={retainedRequest || !startPlacement.onChange ? 'value' : 'inline'} title={t('experiments.placeTitle')} accountLifetime={accountLifetime}
                            target={target} machines={startPlacement.machines} machineName={startPlacement.machineName ?? machineName}
                            onChange={retainedRequest ? undefined : startPlacement.onChange} testIDPrefix="experiment-start-place" />
                    </FieldItem>
                ) : null} />
        </WorkflowAccountLifetimeProvider>
    );
}
