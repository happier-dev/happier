import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { RoleOverrideV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { WORKFLOW_SETTINGS_WITHOUT_SESSION_IDS } from '@/components/settings/levels/offeredLeveledSettings';
import { decideWorkSetting, WorkSettingOptions } from '@/components/settings/levels/WorkLeveledSettings';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { ExperimentStartWindow } from '@/components/experiments/ExperimentStartWindow';
import { describeExperimentRequest } from '@/components/experiments/experimentCopy';
import { EMPTY_EXPERIMENT_START_DRAFT, type ExperimentStartDraft, type ExperimentStartSubject } from '@/components/experiments/experimentStartDraft';
import { readExperimentStart, writeExperimentStartInputs } from '@/components/experiments/experimentStartInputs';
import { openOrdinaryNewSessionSeed } from '@/components/sessions/new/newSessionSeedNavigation';
import { useWorkspaceScmSnapshotController } from '@/hooks/workspaces/scm/useWorkspaceScmSnapshotController';
import type { CustomModalInjectedProps } from '@/modal';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { leafFolderName } from '@/utils/path/pathUtils';
import { useServerScopedMachineLabel } from '@/sync/domains/state/storage';
import { isWorkflowProjectTarget, isWorkflowTriggerProject, readWorkflowRunMachineId } from '@/sync/domains/workflows/workflowProjectTarget';
import { buildWorkflowRunStartInputs, projectWorkflowRunInputFields } from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowRunNowRequest } from './useWorkflowRunNowController';

import { useWorkflowWorkSettings } from '../editor/useWorkflowWorkSettings';
import { WorkflowProjectTargetControl } from '../editor/WorkflowProjectTargetControl';
import { WorkflowAccountLifetimeProvider } from '../workflowAccountScope';
import type { WorkflowRunComposerModalProps } from './useWorkflowRunComposerModal';
import { experimentRolesFor, useWorkflowRunRoleSelections, workflowUsedRoleIds, WorkflowRunRoles } from './WorkflowRunRoles';
import { prepareExperimentScheduleEditorEntry } from './experimentSchedule';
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
    const { onRun, onCancel, startPlacement, retainedRequest, offeredVersions } = props;
    const [chosenSettings, setChosenSettings] = React.useState(props.experimentSettings);
    const settings = retainedRequest ? retainedRequest.input.settings : chosenSettings;
    // Without a Home of its own the start belongs to the one in front, as everywhere in the review.
    const [focusedLifetime] = React.useState(captureActiveServerAccountScopeLifetime);
    const accountLifetime = props.accountLifetime === undefined ? focusedLifetime : props.accountLifetime;
    const [original] = React.useState(() => {
        if (retainedRequest) return { ...(retainedRequest.input.inputs ?? props.values) };
        const fields = projectWorkflowRunInputFields({
            inputs: props.inputs,
            values: props.values,
            ...(props.originSession ? { originSession: props.originSession } : {}),
        });
        return { ...props.values, ...buildWorkflowRunStartInputs(fields) };
    });
    const [start] = React.useState(() => {
        const base = readExperimentStart(original) ?? { subject: OPEN_SUBJECT, draft: EMPTY_EXPERIMENT_START_DRAFT };
        return retainedRequest || !props.experimentSeed ? base : {
            subject: { ...base.subject, ...props.experimentSeed.subject },
            draft: { ...base.draft, ...props.experimentSeed.draft },
        };
    });
    const target = startPlacement?.target ?? null;
    const settingsReading = useWorkflowWorkSettings(target, accountLifetime?.scope ?? null);
    const directory = typeof target?.directory === 'string' ? target.directory : null;
    const machineName = useServerScopedMachineLabel(props.serverId, startPlacement?.machineName ? null : target?.machineId);
    const [chosenAgents, setChosenAgents] = React.useState<readonly RoleOverrideV1[]>([]);
    const agentChoices = retainedRequest?.input.roleOverrides ?? chosenAgents;
    const roleIds = React.useMemo(() => props.definition ? workflowUsedRoleIds(props.definition) : [], [props.definition]);
    const roles = useWorkflowRunRoleSelections(props.definition, roleIds, agentChoices, { enabled: roleIds.length > 0,
        start: retainedRequest ? undefined : { serverId: props.serverId, machineId: readWorkflowRunMachineId(target) ?? null } });
    // An agent could not be asked: the start review only knows refusals of a Run.
    const [askRefusal, setAskRefusal] = React.useState<string | null>(null);
    const router = useRouter();
    const folder = target && isWorkflowTriggerProject(target) && target.directory.trim() !== '' ? target : null;
    // They arrive after the window has opened, and count only while it still names the folder they are from.
    const offers = !retainedRequest && start.subject.versions.length === 0 ? offeredVersions : undefined;
    const subject = React.useMemo((): ExperimentStartSubject => !offers ? start.subject
        : folder?.machineId === offers.machineId && folder.directory === offers.directory ? { ...start.subject, today: offers.today, versions: offers.versions }
            : offers.versions.length > 1 ? { ...start.subject, comparesIn: leafFolderName(offers.directory) ?? offers.directory } : start.subject, [folder?.directory, folder?.machineId, offers, start.subject]);
    // The tries fork from the last commit: what is only in the folder is left out, and it is said before the start.
    const { snapshot } = useWorkspaceScmSnapshotController(
        props.serverId && folder && isWorkflowProjectTarget(folder)
            ? { serverId: props.serverId, machineId: folder.machineId, rootPath: folder.directory }
            : null,
        { detail: 'summary' },
    );
    const uncommitted = snapshot !== null && snapshot.totals.includedFiles + snapshot.totals.pendingFiles + snapshot.totals.untrackedFiles > 0;
    const { definition } = props;
    const locked = props.pending === true || retainedRequest != null;
    const canSchedule = !retainedRequest && folder !== null && definition != null && accountLifetime != null;
    const begin = React.useCallback(async (draft: ExperimentStartDraft) => {
        setAskRefusal(null);
        const byVisitors = draft.answerFrom === 'visitors';
        if (!byVisitors && draft.measurement !== null && draft.when === 'schedule') {
            const entry = canSchedule && accountLifetime ? prepareExperimentScheduleEditorEntry({ name: draft.objective.trim(), definition, project: folder,
                inputs: writeExperimentStartInputs(subject, draft, original) as StartInputs, roleOverrides: roles.startOverrides, settings }, accountLifetime) : null;
            if (!entry) { setAskRefusal(t('pluginRuntime.actionUnavailable')); return false; }
            onCancel?.();
            router.push(entry as never);
            return false;
        }
        if (byVisitors || draft.measurement !== null) {
            // The review closes this window itself once the Run is accepted.
            onRun(writeExperimentStartInputs(subject, draft, original) as StartInputs, roles.startOverrides,
                undefined, undefined, undefined, undefined, undefined, settings);
            return false;
        }
        if (!accountLifetime?.isCurrent()) return false;
        const outcome = await openOrdinaryNewSessionSeed({
            scope: accountLifetime.scope, isCurrent: () => accountLifetime.isCurrent(),
            seed: { prompt: describeExperimentRequest(subject, draft),
                ...(target ? { placement: { kind: 'exactTarget', serverId: accountLifetime.scope.serverId, machineId: target.machineId,
                    ...(directory === null ? {} : { directory }) } } : {}),
                // Without a Project the computer makes the folder: an intent, not a path.
                ...(target?.directory && typeof target.directory === 'object' ? { directoryIntent: target.directory } : {}) },
        });
        if (outcome.kind === 'opened') onCancel?.();
        else setAskRefusal(t('pluginRuntime.actionUnavailable'));
        return false;
    }, [accountLifetime, canSchedule, definition, folder, onCancel, onRun, original, roles.startOverrides, router, settings, subject, target, directory]);
    return (
        <WorkflowAccountLifetimeProvider value={props.accountLifetime}>
            <ExperimentStartWindow subject={subject} draft={start.draft} canSchedule={canSchedule && !props.experimentSeed}
                strictComparators={props.experimentSeed !== undefined} requireComparator={props.experimentSeed?.requireComparator} onClose={props.onClose} setChrome={props.setChrome} onStart={begin}
                busy={props.pending === true} blocked={props.startDisabled === true} problem={props.startProblem?.message ?? askRefusal}
                notice={props.pendingApproval ? <WorkflowPendingRunApprovalNotice approval={props.pendingApproval} testID="experiment-start-approval" /> : null}
                agents={(way) => <>
                    {roleIds.length > 0 ? <WorkflowRunRoles roles={experimentRolesFor(way, roles)} overrides={agentChoices} onChange={setChosenAgents} pending={locked}
                        prefix="experiment-start" engineOnly serverId={props.serverId} machineId={readWorkflowRunMachineId(target) ?? null} directory={directory} /> : null}
                    <FieldItem label={t('leveledSettings.whileAgentsWork')}>
                        <View style={styles.chips}>
                            <WorkSettingOptions ids={WORKFLOW_SETTINGS_WITHOUT_SESSION_IDS} settings={settings} onChange={setChosenSettings} disabled={locked}
                                decide={id => decideWorkSetting(id, { reading: settingsReading, nearer: [{ source: 'request', settings },
                                    { source: 'workflow', settings: definition?.defaults.settings }] })}
                                resetLabel={t('leveledSettings.work.useDefault')} testIDPrefix="experiment-start" />
                        </View>
                    </FieldItem>
                </>}
                place={startPlacement ? (
                    <FieldItem label={t('experiments.placeTitle')} supportingText={uncommitted ? t('experiments.rounds.uncommitted') : undefined}>
                        <WorkflowProjectTargetControl purpose="workflow" presentation={retainedRequest || !startPlacement.onChange ? 'value' : 'inline'} title={t('experiments.placeTitle')} accountLifetime={accountLifetime}
                            target={target} machines={startPlacement.machines} machineName={startPlacement.machineName ?? machineName}
                            onChange={retainedRequest ? undefined : startPlacement.onChange} testIDPrefix="experiment-start-place" />
                    </FieldItem>
                ) : null} />
        </WorkflowAccountLifetimeProvider>
    );
}

const styles = StyleSheet.create((theme) => ({
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
}));
