import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { resolveScheduledRepositoryWorkflowCheckoutV1 } from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';
import { isRepositoryWorkflowBindingV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { MachineSelector } from '@/components/sessions/new/components/MachineSelector';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { resolveWaitingOccurrenceProblem } from '@/components/workflows/presentation/workflowProblemPresentation';
import { useHeldWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSetsById';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useMachineListForServer } from '@/sync/domains/state/storage';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { isProjectAccountRowsCensusComplete } from '@/sync/store/domains/projectAccountRows';
import { useDeviceType } from '@/utils/platform/responsive';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { t } from '@/text';

import { executeOccurrenceRunAction } from './occurrenceRunActions';
import { offerSkippedOccurrenceUndo } from './skippedOccurrenceUndo';
const NO_ITEMS: readonly never[] = [];
const ignoreItem = () => {};

type WaitingOccurrenceChoicesProps = Readonly<{
    summary: Pick<WorkflowRunSummaryV1, 'id' | 'state' | 'revision' | 'machineId' | 'availability' | 'origin' | 'automationScopeSessionId'>;
    movable: boolean;
    serverId: string;
    accountLifetime: ServerAccountScopeLifetime | null;
}>;

/** The ways on for one date that can't start on its computer, and why the last one taken was refused. The Home's own push then updates the row. */
export function useWaitingOccurrenceChoices(props: WaitingOccurrenceChoicesProps): Readonly<{ controls: React.ReactNode; problem: React.ReactNode }> {
    const { summary, accountLifetime } = props;
    const [open, setOpen] = React.useState(false);
    // The revision whose choice was taken: the pushed Run brings the next one and with it fresh choices.
    const [taken, setTaken] = React.useState<Readonly<{ revision: number; choice: 'move' | 'skip' }> | null>(null);
    const [problem, setProblem] = React.useState<string | null>(null);
    // One read for the Account, shared by every row; the skip only looks at what it holds by then.
    const automationId = summary.origin.kind === 'automation' ? summary.origin.automationId : '';
    const automationIds = React.useMemo(() => automationId ? [automationId] : [], [automationId]);
    const saved = useHeldWorkflowTriggerSets(automationIds, accountLifetime).get(automationId);
    const busy = taken?.revision === summary.revision ? taken.choice : null;
    const take = async (choice: 'move' | 'skip', act: () => Promise<boolean>) => {
        setProblem(null);
        setTaken({ revision: summary.revision, choice });
        try {
            if (await act()) return;
            setProblem(t('workflows.waiting.asked'));
        } catch (error) {
            setProblem(resolveWaitingOccurrenceProblem(error));
        }
        setTaken(null);
    };
    const move = useEventCallback((machine: Machine) => {
        setOpen(false);
        void take('move', () => executeOccurrenceRunAction('automation.run.move',
            { runId: summary.id, machineId: machine.id, expectedRevision: summary.revision }, accountLifetime));
    });
    const skip = useEventCallback(() => {
        void take('skip', async () => {
            const settled = await executeOccurrenceRunAction('workflow.run.cancel',
                { runId: summary.id, expectedRevision: summary.revision }, accountLifetime);
            if (settled && accountLifetime) fireAndForget(offerSkippedOccurrenceUndo(summary.id, saved, accountLifetime),
                { tag: 'WaitingOccurrenceChoices.offerUndo' });
            return settled;
        });
    });
    const testID = `waiting-occurrence:${summary.id}`;
    return {
        controls: <View testID={testID} style={styles.buttons}>
            {props.movable ? <DropdownMenu testID={`${testID}:machines`} open={open} onOpenChange={setOpen}
                items={NO_ITEMS} onSelect={ignoreItem} matchTriggerWidth={false} minWidth={MENU_WIDTH_PX}
                popoverPhonePresentation="sheet" popoverAccessibilityLabel={t('workflows.waiting.runThisOneOn')}
                renderContent={({ maxHeight }) => <OtherMachines maxHeight={maxHeight} testID={testID} serverId={props.serverId} accountLifetime={accountLifetime}
                    automationId={automationId} ownedMachinesOnly={summary.automationScopeSessionId != null}
                    // A computer that gave the date back can take it again once the Project is there.
                    leftOutMachineId={summary.state === 'queued' ? summary.machineId : null} onSelect={move} />}
                trigger={({ toggle }) => <RoundButton testID={`${testID}:move`} size="small" display="secondary" title={t('workflows.waiting.runSomewhereElse')}
                    expanded={open} loading={busy === 'move'} disabled={busy !== null} onPress={toggle} />} /> : null}
            {summary.availability.cancel ? <RoundButton testID={`${testID}:skip`} size="small" display={props.movable ? 'ghost' : 'inverted'} title={t('workflows.waiting.skipThisOne')}
                textStyle={props.movable ? undefined : styles.alone} loading={busy === 'skip'} disabled={busy !== null} onPress={skip} /> : null}
        </View>,
        problem: problem ? <SurfaceFreshnessLine testID={`${testID}:problem`} presentation="inline" reason={problem} /> : null,
    };
}

/** The same ways on beneath a row of its own words: a date its computer gave back because the Project isn't there. */
export const WaitingOccurrenceChoices = React.memo(function WaitingOccurrenceChoices(props: WaitingOccurrenceChoicesProps) {
    const { controls, problem } = useWaitingOccurrenceChoices(props);
    return <View style={styles.choices}>{controls}{problem}</View>;
});

/** New Session's own computer list without the one this date waits for; one that is off or lacks the Project stays in sight and can't be chosen. */
function OtherMachines(props: Readonly<{ testID: string; serverId: string; accountLifetime: ServerAccountScopeLifetime | null; automationId: string;
    leftOutMachineId: string | null; ownedMachinesOnly: boolean; maxHeight: number; onSelect: (machine: Machine) => void }>) {
    const machines = useMachineListForServer(props.serverId);
    const others = React.useMemo(() => machines?.filter(machine => machine.id !== props.leftOutMachineId
        && (!props.ownedMachinesOnly || machine.isShared !== true)) ?? [], [machines, props.leftOutMachineId, props.ownedMachinesOnly]);
    // A phone's sheet already has this title in its header.
    const phone = useDeviceType() === 'phone';
    const resolveUnavailableReason = useMissingProjectReason(props.automationId, props.accountLifetime);
    return <MachineSelector presentation="list" maxHeight={props.maxHeight} purpose="workflow" machines={others} selectedMachine={null} serverId={props.serverId}
        onSelect={props.onSelect} resolveMachineUnavailableReason={resolveUnavailableReason} showFavorites={false} showRecent={false} showSearch={others.length > 8} showCliGlyphs={false}
        allSectionTitle={phone ? '' : t('workflows.waiting.runThisOneOn')} noItemsMessage={t('workflows.waiting.noOtherMachine')} testIdPrefix={props.testID} />;
}

/**
 * Use the saved Project to rule out computers without a checkout. When the App cannot resolve
 * the Project, the computer that takes the date checks its workspace at admission.
 */
function useMissingProjectReason(automationId: string, accountLifetime: ServerAccountScopeLifetime | null) {
    const ids = React.useMemo(() => [automationId], [automationId]);
    // The file itself can't be read while its computer is off, so this asks the saved target and Project only.
    const saved = useHeldWorkflowTriggerSets(ids, accountLifetime).get(automationId);
    const repositoryWorkflow = saved?.target?.kind === 'workflow' && isRepositoryWorkflowBindingV1(saved.target.ref);
    const workspace = saved?.project?.workspaceRefId ? saved.project : undefined;
    const refs = useProjectAccountRows(rows => rows && isProjectAccountRowsCensusComplete(rows)
        && areServerAccountScopesEqual(rows.scope, accountLifetime?.scope) ? rows.workspaceRefs : null, workspace !== undefined);
    return React.useMemo(() => {
        const source = refs?.find(ref => ref.id === workspace?.workspaceRefId);
        if (!refs || !source) return undefined;
        return (machine: Machine) => resolveScheduledRepositoryWorkflowCheckoutV1(refs, workspace,
            { serverId: source.serverId, machineId: machine.id }, { repositoryWorkflow })
            ? undefined : t('projectWorkers.copyMissingFact');
    }, [refs, workspace, repositoryWorkflow]);
}

const MENU_WIDTH_PX = 300;

const styles = StyleSheet.create(theme => ({
    choices: { gap: theme.space.s8, paddingBottom: theme.space.s12 },
    // On its own it is a bare word on the row's text edge, as quiet as beside the other way on.
    alone: { color: theme.colors.text.secondary },
    buttons: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s4, rowGap: theme.space.s8 },
}));
