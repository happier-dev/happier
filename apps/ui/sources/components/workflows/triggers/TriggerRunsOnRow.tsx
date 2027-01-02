import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { DeploymentEnvironmentRefV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentRefV1';
import { readSessionProjectFilesCopySourceOperandV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import type { WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows';
import { resolveWorkflowProjectTargetMachineV1, WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { deploymentEnvironmentRoute } from '@/components/projects/deployments/deploymentNavigation';
import { useDeploymentProject } from '@/components/projects/deployments/useDeploymentProject';
import { useDeploymentEnvironmentRecord } from '@/components/projects/deployments/useDeploymentReads';
import { usePluginSurfaceAccountEncryptionMode } from '@/components/plugins/surfaces/pluginSurfaceContext';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { Text } from '@/components/ui/text/Text';
import { WorkflowProjectTargetControl } from '@/components/workflows/editor/WorkflowProjectTargetControl';
import { OutcomeRow } from '@/components/sessions/new/placement/SessionIsolationOutcomeLine';
import { useScheduledPresetRule } from '@/components/settings/machines/managed/useScheduledPresetRule';
import { WorkflowFieldPair } from '@/components/workflows/editor/WorkflowStepDataEditor';
import { workflowEditorStyles } from '@/components/workflows/editor/workflowEditorStyles';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useServerScopedMachine } from '@/sync/domains/state/storage';
import { readForeignMachineRole } from '@/sync/domains/machines/canManageMachine';
import { isMachineReplaced } from '@/sync/domains/machines/identity/machineIdentityTypes';
import { isMachineStartedOnlyByOwnDevices } from '@/sync/domains/session/input/pendingActivationWakeDecision';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useActiveServerAccountScope, useActiveServerAccountScopeLifetime, useServerScopedMachineLabel } from '@/sync/store/hooks';
import { isWorkflowPoolProject, isWorkflowTriggerProject, type WorkflowPresetPlacement } from '@/sync/domains/workflows/workflowProjectTarget';
import { t } from '@/text';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeDisplayBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { WorkflowRequesterDisclosure } from '../presentation/WorkflowRequesterDisclosure';
import { WorkflowRunComputerLine } from '../presentation/WorkflowRunComputerLine';
import { describeWorkflowWorkspaceProblem } from '../presentation/workflowProblemPresentation';
import { TriggerPresetCustodyRow } from './TriggerArmCustodyRow';
import { FieldSelect } from './TriggerPopover';

const styles = StyleSheet.create((theme) => ({
    valueRow: { paddingVertical: theme.space.s8 },
    // What the choice means stands under it, in the value's own column: beside it, it would squeeze the chips.
    runsOnColumn: { minWidth: 0, rowGap: theme.space.s8 },
    runsOnValue: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s12, rowGap: theme.space.s4 },
    controllerValue: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
}));

const CONTROLLER_DEMAND = { mounted: true, visible: true, focused: true } as const;

export function EnvironmentTriggerController({ environment, label, testID }: Readonly<{
    environment: DeploymentEnvironmentRefV1;
    label?: string;
    testID: string;
}>) {
    const router = useRouter();
    const { displayBinding, resolution } = useServerCredentialAccountScopeDisplayBinding(environment.serverId);
    const { controller } = useDeploymentProject(displayBinding, environment.projectSourceId, CONTROLLER_DEMAND);
    const { snapshot } = useDeploymentEnvironmentRecord(controller, environment.environmentId, CONTROLLER_DEMAND);
    const machineId = snapshot.value?.environment.controllerMachineId ?? null;
    const machineLabel = useServerScopedMachineLabel(environment.serverId, machineId);
    return <View style={workflowEditorStyles.actionFieldRow} testID={testID}>
        <WorkflowFieldPair label={label ?? t('workflows.triggers.card.runsOn')} trackKey="trigger-runs-on">
            <View style={styles.controllerValue}>
                <Text style={workflowEditorStyles.actionFieldText}>
                    {machineId !== null ? machineLabel ?? machineId
                        : t(resolution.kind === 'resolving' || snapshot.status === 'loading' ? 'common.loading' : 'common.unavailable')}
                </Text>
                {snapshot.status !== 'unavailable' ? <SectionActionButton testID={`${testID}-change-controller`} destination
                    title={t('projects.deployments.changeController')}
                    onPress={() => router.pushRetainingCurrent(deploymentEnvironmentRoute({
                        ...environment, tab: 'settings', section: 'controller',
                    }))} /> : null}
            </View>
        </WorkflowFieldPair>
    </View>;
}

/**
 * Runs on (04 §5.4, INT §3.1 #9; 07 S4): one machine and folder per trigger set — the set's
 * Automation assignment — or one Machine Pool, chosen through the Where owner's own field. One row, one field select
 * with the where-summary as its value, its consequence as the description; never per trigger.
 */
export function TriggerRunsOnRow(props: Readonly<{
    currentUiContextCommandScope?: string;
    accountLifetime?: ServerAccountScopeLifetime | null;
    testID: string;
    target: WorkflowRunsOnTargetV1 | null;
    onChange: (next: WorkflowRunsOnTargetV1) => void;
    description: string;
    executionPlacement?: WorkflowTriggerSetV1['executionPlacement'];
    /** `sentence`: the host draws the computer and its folder (`renderChip`). */
    presentation?: 'field' | 'value' | 'sentence';
    renderChip?: React.ComponentProps<typeof WorkflowProjectTargetControl>['renderChip'];
    waitsForOwnComputer?: boolean;
    onUseSame?: () => void;
    cloudPlacement?: Readonly<{ selected: boolean; onChange: (selected: boolean) => void }>;
    copyOnceScheduleWarning?: boolean;
    custodyPreset?: React.ComponentProps<typeof TriggerPresetCustodyRow>['preset'];
    /** Schedules alone start these Runs. */
    scheduledRuns?: boolean;
    allowRestrictedSchedule?: boolean;
}>): React.ReactElement {
    const { cloudPlacement } = props;
    if (props.executionPlacement === 'cloud') return <View style={[workflowEditorStyles.actionFieldRow, props.presentation === 'value' ? styles.valueRow : undefined]} testID={props.testID}>
        <WorkflowFieldPair label={t('workflows.triggers.card.runsOn')} trackKey="trigger-runs-on">
            <Text style={workflowEditorStyles.actionFieldText}>{t('setupOnboarding.relayCloudTitle')}</Text>
        </WorkflowFieldPair>
    </View>;
    return <>
        {cloudPlacement ? <FieldSelect
            testID={`${props.testID}-placement`}
            title={t('workflows.triggers.editor.runsOn')}
            items={[{ id: 'machine', title: t('contextBar.machine') }, { id: 'cloud', title: t('setupOnboarding.relayCloudTitle') }]}
            selectedId={cloudPlacement.selected ? 'cloud' : 'machine'}
            onSelect={(id) => cloudPlacement.onChange(id === 'cloud')}
        /> : null}
        {cloudPlacement?.selected ? null : <MachineTriggerRunsOnFields {...props} showTitle={!cloudPlacement} />}
    </>;
}

const selectReplaced = (machine: Machine | null) => machine !== null && isMachineReplaced(machine);
const selectStartedOnlyByOwnDevices = (machine: Machine | null) => machine !== null && isMachineStartedOnlyByOwnDevices(machine);

/** Said before the save: a due Run can't start this machine while it's paused. */
function TriggerStartsFromYourDevices(props: Pick<React.ComponentProps<typeof TriggerRunsOnRow>, 'testID' | 'target' | 'accountLifetime'>) {
    const activeScope = useActiveServerAccountScope();
    const serverId = props.accountLifetime?.scope.serverId ?? activeScope?.serverId;
    const applies = useServerScopedMachine(serverId, props.target?.machineId, selectStartedOnlyByOwnDevices);
    return applies ? <SurfaceStateCard kind="warning" size="line" testID={`${props.testID}-starts-from-your-devices`}
        title={t('workflows.triggers.composerSentence.startsFromYourDevices')} /> : null;
}

/** Replacing a computer leaves its Workflows with it, and nothing starts there any more. */
function TriggerComputerReplaced(props: Pick<React.ComponentProps<typeof TriggerRunsOnRow>, 'testID' | 'target' | 'accountLifetime'>) {
    const activeScope = useActiveServerAccountScope();
    const serverId = props.accountLifetime?.scope.serverId ?? activeScope?.serverId;
    const replaced = useServerScopedMachine(serverId, props.target?.machineId, selectReplaced);
    return replaced ? <SurfaceStateCard kind="warning" size="line" testID={`${props.testID}-computer-replaced`}
        title={t('workflows.triggers.row.computerReplaced')} /> : null;
}

/** Said before the save when the selected Copy once recipient is already known to belong to someone else. */
function TriggerCopyOnceForeignReceiverWarning(props: Pick<React.ComponentProps<typeof TriggerRunsOnRow>, 'testID' | 'target' | 'accountLifetime' | 'copyOnceScheduleWarning'>) {
    const activeScope = useActiveServerAccountScope();
    const scope = props.accountLifetime?.scope ?? activeScope;
    const target = props.target && !isWorkflowPoolProject(props.target) ? resolveWorkflowProjectTargetMachineV1(props.target) : null;
    const receiverServerId = target?.sessionPlacement?.kind === 'machine' ? target.sessionPlacement.target.serverId : scope?.serverId;
    const source = props.copyOnceScheduleWarning === true
        ? readSessionProjectFilesCopySourceOperandV1({ placement: target?.sessionPlacement })
        : null;
    const hasCopyOnceSource = source !== null && (source.input.serverId !== receiverServerId || source.input.machineId !== target?.machineId);
    const selectForeignReceiver = React.useCallback((machine: Machine | null) => hasCopyOnceSource
        && readForeignMachineRole(machine, scope?.accountId) !== undefined, [hasCopyOnceSource, scope?.accountId]);
    const foreignReceiver = useServerScopedMachine(receiverServerId, target?.machineId, selectForeignReceiver);
    const problem = describeWorkflowWorkspaceProblem(WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1);
    return foreignReceiver && problem ? <SurfaceStateCard kind="warning" size="line" testID={`${props.testID}-copy-once-foreign-receiver`}
        title={problem.message} /> : null;
}

/** Said before the save: a schedule's new computers follow the preset's rule, whatever a start by hand was given. */
function TriggerScheduledPresetRule(props: Readonly<{ testID: string; placement: WorkflowPresetPlacement }>) {
    const rule = useScheduledPresetRule(props.placement);
    return rule === null ? null : <OutcomeRow testID={`${props.testID}-scheduled-rule`} glyph="clock" text={rule} link={null} />;
}

/** Said before the save: nobody can hand a new machine an encrypted account's keys while the person is away. */
function TriggerPoolOnEncryptedAccount(props: Pick<React.ComponentProps<typeof TriggerRunsOnRow>, 'testID' | 'accountLifetime'>) {
    const activeLifetime = useActiveServerAccountScopeLifetime(!props.accountLifetime);
    const account = usePluginSurfaceAccountEncryptionMode({ accountLifetime: props.accountLifetime ?? activeLifetime });
    return account.status === 'ready' && account.mode === 'e2ee' ? <SurfaceStateCard kind="warning" size="line" testID={`${props.testID}-pool-only-existing`}
        title={t('workflows.triggers.composerSentence.poolOnlyExisting')} /> : null;
}

function MachineTriggerRunsOnFields(props: Omit<React.ComponentProps<typeof TriggerRunsOnRow>, 'cloudPlacement'> & Readonly<{ showTitle: boolean }>) {
    const viewportClass = useViewportClass();
    const pool = props.target && isWorkflowPoolProject(props.target) ? props.target : null;
    const target = props.target && !isWorkflowPoolProject(props.target) ? props.target : null;
    const poolNote = pool ? <TriggerPoolOnEncryptedAccount testID={props.testID} accountLifetime={props.accountLifetime} /> : null;
    const presetRule = target?.sessionPlacement?.kind === 'preset' ? <>
        <WorkflowRunComputerLine testID={`${props.testID}-computer-cost`} placement={target.sessionPlacement} scheduled={props.scheduledRuns} />
        {props.copyOnceScheduleWarning ? <TriggerScheduledPresetRule testID={props.testID} placement={target.sessionPlacement} /> : null}
    </> : null;
    const machineLabel = useServerScopedMachineLabel(
        props.accountLifetime?.scope.serverId,
        props.target?.machineId ?? null,
    );
    if (props.presentation === 'value') return <View style={[workflowEditorStyles.actionFieldRow, styles.valueRow]} testID={props.testID}>
        <WorkflowFieldPair label={t('workflows.triggers.card.runsOn')} trackKey="trigger-runs-on">
            <View style={styles.runsOnColumn}><View><View style={styles.runsOnValue}>
                <WorkflowProjectTargetControl accountLifetime={props.accountLifetime} purpose="trigger" presentation="value"
                    allowRestrictedSchedule={props.allowRestrictedSchedule}
                    target={target} pool={pool} onChangePool={props.onChange} machineName={props.target?.machineId === undefined ? null : machineLabel ?? t('machine.unnamedMachine')}
                    machineEditable onChange={(next) => { if (isWorkflowTriggerProject(next)) props.onChange(next); }}
                    testIDPrefix={props.testID} />
                {props.onUseSame ? <TextLinkButton testID={`${props.testID}-use-same`} tone="quiet"
                    label={t('workflows.triggers.card.useSame')} onPress={props.onUseSame} /> : null}
            </View>
            {presetRule}</View>
            <WorkflowRequesterDisclosure machineId={props.target?.machineId} accountLifetime={props.accountLifetime}
                retention="trigger" allowRestrictedSchedule={props.allowRestrictedSchedule} />
            <TriggerComputerReplaced testID={props.testID} target={props.target} accountLifetime={props.accountLifetime} />
            <TriggerStartsFromYourDevices testID={props.testID} target={props.target} accountLifetime={props.accountLifetime} />
            <TriggerCopyOnceForeignReceiverWarning testID={props.testID} target={props.target} accountLifetime={props.accountLifetime}
                copyOnceScheduleWarning={props.copyOnceScheduleWarning} />
            {poolNote}</View>
        </WorkflowFieldPair>
    </View>;
    return (
        <>
        <WorkflowProjectTargetControl
            currentUiContextCommandScope={props.currentUiContextCommandScope}
            accountLifetime={props.accountLifetime}
            purpose="trigger"
            allowRestrictedSchedule={props.allowRestrictedSchedule}
            waitsForOwnComputer={props.waitsForOwnComputer}
            // Such a host says itself what its place means, so the computer's outcome line stays out of it.
            {...(props.presentation === 'sentence' ? { presentation: 'sentence' as const, part: 'machine' as const, renderChip: props.renderChip } : { presentation: 'field' as const })}
            accessoryLayout={viewportClass === 'compact' ? 'stacked' : 'inline'}
            title={t(props.showTitle ? 'workflows.triggers.editor.runsOn' : 'contextBar.machine')}
            subtitle={props.description}
            machineNote={poolNote}
            target={target}
            pool={pool}
            {...(props.waitsForOwnComputer ? {} : { onChangePool: props.onChange })}
            machineName={props.target?.machineId === undefined ? null : machineLabel ?? t('machine.unnamedMachine')}
            machineEditable
            onChange={(next) => { if (isWorkflowTriggerProject(next)) props.onChange(next); }}
            testIDPrefix={props.testID}
        />
        {presetRule}
        <WorkflowRequesterDisclosure machineId={props.target?.machineId}
            accountLifetime={props.accountLifetime} retention="trigger" allowRestrictedSchedule={props.allowRestrictedSchedule} />
        <TriggerComputerReplaced testID={props.testID} target={props.target} accountLifetime={props.accountLifetime} />
        <TriggerStartsFromYourDevices testID={props.testID} target={props.target} accountLifetime={props.accountLifetime} />
        <TriggerCopyOnceForeignReceiverWarning testID={props.testID} target={props.target} accountLifetime={props.accountLifetime}
            copyOnceScheduleWarning={props.copyOnceScheduleWarning} />
        <TriggerPresetCustodyRow testID={`${props.testID}-custody`} target={props.target} accountLifetime={props.accountLifetime} preset={props.custodyPreset} />
        </>
    );
}
