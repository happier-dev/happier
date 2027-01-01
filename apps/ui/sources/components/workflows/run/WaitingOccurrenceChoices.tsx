import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { canHomeCreateFromPresetContentV1, isHomeManagedPreset } from '@happier-dev/protocol/machines/managed/homeCreationV1';
import { resolveScheduledRepositoryWorkflowCheckoutV1 } from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';
import { isRepositoryWorkflowBindingV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { usePluginSurfaceAccountEncryptionMode } from '@/components/plugins/surfaces/pluginSurfaceContext';
import { MachineSelector } from '@/components/sessions/new/components/MachineSelector';
import type { ManagedMachineSelectionOffer } from '@/components/sessions/new/components/machineSelection/managedMachineSelection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { SurfaceFreshnessLine, SurfaceFreshnessOnSheetProvider } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { resolveWaitingOccurrenceProblem } from '@/components/workflows/presentation/workflowProblemPresentation';
import { useHeldWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSetsById';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useMachineListForServer } from '@/sync/domains/state/storage';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { isProjectAccountRowsCensusComplete } from '@/sync/store/domains/projectAccountRows';
import type { OpenedManagedMachinePresetV1 } from '@/sync/ops/machines/machinePresetCollectionClient';
import { useDeviceType } from '@/utils/platform/responsive';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { t } from '@/text';

import { executeOccurrenceRunAction } from './occurrenceRunActions';
import { offerSkippedOccurrenceUndo } from './skippedOccurrenceUndo';
// Read once a person asks where else this one could run.
const ManagedMachineSelectionOffers = retryableLazy<React.ComponentProps<
    typeof import('@/components/sessions/new/components/machineSelection/ManagedMachineSelectionOffers').ManagedMachineSelectionOffers
>>(() => import('@/components/sessions/new/components/machineSelection/ManagedMachineSelectionOffers')
    .then(module => ({ default: module.ManagedMachineSelectionOffers })));
const NO_OFFERS: readonly ManagedMachineSelectionOffer[] = [];
const NO_ITEMS: readonly never[] = [];
const ignoreItem = () => {};

type MoveDestination = Readonly<{ machineId: string }> | Readonly<{ presetTarget: Readonly<{ homeId: string; presetId: string }> }>;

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
    const move = useEventCallback((destination: MoveDestination) => {
        setOpen(false);
        void take('move', () => executeOccurrenceRunAction('automation.run.move',
            { runId: summary.id, ...destination, expectedRevision: summary.revision }, accountLifetime));
    });
    const acceptsPreset = useAcceptedCloudPresets(summary, saved);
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
                    leftOutMachineId={summary.state === 'queued' ? summary.machineId : null} acceptsPreset={acceptsPreset} onMove={move} />}
                trigger={({ toggle }) => <RoundButton testID={`${testID}:move`} size="small" display="secondary" title={t('workflows.waiting.runSomewhereElse')}
                    expanded={open} loading={busy === 'move'} disabled={busy !== null} onPress={toggle} />} /> : null}
            {summary.availability.cancel ? <RoundButton testID={`${testID}:skip`} size="small" display={props.movable ? 'ghost' : 'inverted'} title={t('workflows.waiting.skipThisOne')}
                textStyle={props.movable ? undefined : styles.alone} loading={busy === 'skip'} disabled={busy !== null} onPress={skip} /> : null}
        </View>,
        problem: problem ? <WaitingDateProblem testID={`${testID}:problem`} reason={problem} /> : null,
    };
}

/** Why a choice didn't work, under the date's own row: a whole sentence, on as many lines as it takes. */
export function WaitingDateProblem(props: Readonly<{ testID?: string; reason: string }>) {
    return <SurfaceFreshnessOnSheetProvider><SurfaceFreshnessLine testID={props.testID} glyph="info" reason={props.reason} /></SurfaceFreshnessOnSheetProvider>;
}

/** The same ways on beneath a row of its own words: a date its computer gave back because the Project isn't there. */
export const WaitingOccurrenceChoices = React.memo(function WaitingOccurrenceChoices(props: WaitingOccurrenceChoicesProps) {
    const { controls, problem } = useWaitingOccurrenceChoices(props);
    return <View style={styles.choices}>{controls}{problem}</View>;
});

/** New Session's own computer list without the one this date waits for, then the saved cloud computers it can use; one that is off or lacks the Project stays in sight and can't be chosen. */
function OtherMachines(props: Readonly<{ testID: string; serverId: string; accountLifetime: ServerAccountScopeLifetime | null; automationId: string;
    leftOutMachineId: string | null; ownedMachinesOnly: boolean; maxHeight: number; acceptsPreset: AcceptsPreset | null;
    onMove: (destination: MoveDestination) => void }>) {
    const machines = useMachineListForServer(props.serverId);
    const others = React.useMemo(() => machines?.filter(machine => machine.id !== props.leftOutMachineId
        && (!props.ownedMachinesOnly || machine.isShared !== true)) ?? [], [machines, props.leftOutMachineId, props.ownedMachinesOnly]);
    // A phone's sheet already has this title in its header.
    const phone = useDeviceType() === 'phone';
    const resolveUnavailableReason = useMissingProjectReason(props.automationId, props.accountLifetime);
    // The Home starts a cloud computer by itself, so it has to read what the date does.
    const account = usePluginSurfaceAccountEncryptionMode({ accountLifetime: props.accountLifetime });
    const acceptsPreset = account.status === 'ready' && account.mode === 'plain' ? props.acceptsPreset : null;
    const [offers, setOffers] = React.useState(NO_OFFERS);
    const receiveOffers = React.useCallback((_serverId: string, next: readonly ManagedMachineSelectionOffer[]) => setOffers(next), []);
    const { onMove } = props;
    return <>
        {acceptsPreset && props.accountLifetime ? <React.Suspense fallback={null}><ManagedMachineSelectionOffers serverId={props.serverId}
            expectedAccountId={props.accountLifetime.scope.accountId} acceptsPreset={acceptsPreset} onOffers={receiveOffers}
            onChoosePreset={preset => onMove({ presetTarget: { homeId: preset.homeId, presetId: preset.id } })} /></React.Suspense> : null}
        <MachineSelector presentation="list" maxHeight={props.maxHeight} purpose="workflow" machines={others} selectedMachine={null} serverId={props.serverId}
        managedMachines={acceptsPreset ? offers : NO_OFFERS} onSelect={machine => onMove({ machineId: machine.id })} resolveMachineUnavailableReason={resolveUnavailableReason} showFavorites={false} showRecent={false} showSearch={others.length > 8} showCliGlyphs={false}
        allSectionTitle={phone ? '' : t('workflows.waiting.runThisOneOn')} noItemsMessage={t('workflows.waiting.noOtherMachine')} testIdPrefix={props.testID} />
    </>;
}

type AcceptsPreset = (preset: OpenedManagedMachinePresetV1) => boolean;

/**
 * Which saved cloud computers this one date can move to; null when none can. The Home decides again on the move: here
 * a choice that can't work isn't shown. A date in a Project needs the checkout of one of the person's computers.
 */
function useAcceptedCloudPresets(summary: WaitingOccurrenceChoicesProps['summary'], saved: WorkflowTriggerSetV1 | undefined): AcceptsPreset | null {
    const { state, automationScopeSessionId } = summary;
    return React.useMemo(() => {
        const target = saved?.target;
        if (state !== 'queued' || saved?.project?.workspaceRefId || target?.kind === 'workflow' && isRepositoryWorkflowBindingV1(target.ref)) return null;
        const inBotChat = automationScopeSessionId != null;
        // Away from the Bot's computer only a finished report can come back to its chat.
        const step = target?.kind === 'inline' && target.definition.blocks.length === 1 ? target.definition.blocks[0] : undefined;
        if (inBotChat && !(step?.kind === 'step' && step.reportFile !== undefined)) return null;
        return preset => isHomeManagedPreset(preset) && canHomeCreateFromPresetContentV1(preset) && (!inBotChat || preset.funding?.kind === 'home');
    }, [state, automationScopeSessionId, saved]);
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
