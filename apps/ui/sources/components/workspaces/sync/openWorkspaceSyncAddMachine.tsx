import { useCurrentUiContextLocalCommands, type CurrentUiContextLocalCommand } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import * as React from 'react';
import { workspaceContentPolicySupportsIncludes, type WorkspaceSyncPersistentModeV1, type WorkspaceSyncDestinationIntentV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { evaluateSessionHandoffWorkspaceTransferSourcePathSafety } from '@happier-dev/protocol/sessions/control/handoff/workspaceTransferSourcePathSafety';
import { readWorkspacePathSpellingV1 } from '@happier-dev/protocol/workspaces/workspacePathSpellingV1';
import { OpenProjectRefusalV1Schema, OpenProjectResultV1Schema, projectOpenProjectRefusalV1, type OpenProjectResultV1 } from '@happier-dev/protocol/projects/openProjectV1';
import { isManagedWorkspaceRefV2, type WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { ProjectWorkerNoAcceptanceFailureDetailsV1Schema } from '@happier-dev/protocol/actions/projectActionFamily';
import { isActionApprovalDeclinedErrorCode, isActionOutcomeUnknownErrorCodeV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';

import { projectOpenRefusalPresentation } from '@/components/projects/activation/projectOpenRefusalPresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { SurfaceStateCard, type SurfaceStateKind } from '@/components/ui/surfaces/SurfaceStateCard';
import type { CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { Modal } from '@/modal';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { resolveServerScopedMachines } from '@/sync/domains/machines/resolveServerScopedMachines';
import { getServerProfileLegacyServerIds } from '@/sync/domains/server/serverProfiles';
import {
    selectWorkspaceSyncAddMachineHub,
    type WorkspaceSyncRelationshipSummary,
} from '@/sync/domains/sessionHandoff/workspaceSyncRelationshipModel';
import { useWorkspaceSyncRelationshipSummaries } from '@/sync/domains/sessionHandoff/useWorkspaceSyncRelationshipSummaries';
import { presentWorkspaceSyncFailure, readWorkspaceSyncErrorCode, resolveWorkspaceSyncErrorTranslationKey, resolveWorkspaceSyncModeTranslationKey, type WorkspaceSyncFailurePresentation } from '@/sync/domains/sessionHandoff/workspaceSyncPresentation';
import {
    buildWorkspaceContentPolicy,
    defaultProjectWorkspaceContentSelection,
    parseSessionHandoffIgnoredIncludeGlobs,
} from '@/sync/domains/sessionHandoff/sessionHandoffDefaults';
import { useMachineListStatusByServerId, useMachineRecordValues, useMachineListByServerId } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { readCurrentMachineIrohEndpoint } from '@/sync/domains/transfers/runtime/transferRuntime/routing/resolveMachineCarrierPreselection';
import { tryBuildWorkspaceCacheKey, workspaceScopeFromProject } from '@/sync/domains/workspaces/workspaceScope';
import { canAttemptMachineSpawn } from '@/sync/domains/machines/identity/resolveMachineSpawnReadiness';
import { useMachineReachabilityRevision } from '@/sync/domains/machines/reachability/useMachineReachabilityRevision';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useProjectAccountWorkspaceRef } from '@/sync/domains/workspaces/projectAccountRows';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { createWorkspaceSyncRelationship, approveWorkspaceSyncRelationshipCreate, resolveWorkspaceSyncDestinationPlacement, workspaceSyncActionError } from '@/sync/ops/workspaceSyncRelationshipCreate';
import { useWorkspaceSyncTargetFolderState } from './useWorkspaceSyncTargetFolderState';
import { useWorkspaceSyncRequesterAvailability } from '@/hooks/machine/useWorkspaceSyncRequesterAvailability';
import { t } from '@/text';
import { machineMetadataPlatformToTarget } from '@/utils/path/machinePlatform';
import { resolveAbsolutePath } from '@/utils/path/pathUtils';
import { resolvePathRelativeToRoot } from '@/utils/path/resolvePathRelativeToRoot';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';
import { randomUUID } from '@/platform/randomUUID';

import { WorkspaceActivationContentPolicyFields, WorkspaceActivationDestinationFields, WorkspaceActivationModeField } from '@/components/workspaces/activation/WorkspaceActivationEditor';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

type SourceWorkspace = Readonly<{ serverId: string; machineId: string }> & (
    Readonly<{ id?: string; rootPath: string }> | Readonly<{ id: string; rootPath?: string }>
);
type AddMachineOperation = { inFlight: boolean; abortController: AbortController | null };
type AddMachineOptions = Readonly<{
    targetMachineId?: string;
    purpose?: 'worker_clean_copy'; replace?: WorkspaceSyncRelationshipSummary;
}>;
type AddMachineProps = CustomModalInjectedProps & Readonly<{
    source: SourceWorkspace;
    onOpenExisting: (summary: WorkspaceSyncRelationshipSummary) => void;
    operation: AddMachineOperation;
    options: AddMachineOptions;
}>;

const modes: readonly WorkspaceSyncPersistentModeV1[] = ['keep_synced', 'mirror_exactly', 'keep_both_in_sync'];
const modeTitle = (mode: WorkspaceSyncPersistentModeV1) => t(resolveWorkspaceSyncModeTranslationKey(mode) ?? 'workspaceSync.mode.keepSynced');
const emptyPaths = [] as const;
const ignoreClose = () => {};

/**
 * The one status line under the form: what a failure says wins, then the step in flight, then the
 * outcome. Tone and the live region come from the shared state line (danger for a failure, an alert
 * announcement for it).
 */
/** A failure the form shows: the sentence, and the typed code when a Sync refusal carried one. */
type AddMachineFailure = Readonly<{ message: string; reason?: string; code?: string; technicalDetails?: WorkspaceSyncFailurePresentation['technicalDetails'] }>;

function readWorkerCopyEndpoint(machine: Machine | undefined) {
    return readCurrentMachineIrohEndpoint({
        capabilities: machine?.operationProtocolCapabilities,
        revision: machine?.operationProtocolCapabilitiesRevision,
        active: machine?.active,
        revokedAt: machine?.revokedAt,
    });
}

/**
 * A caught failure in words. A Project Open refusal (destination open) is said by the Project Open owner
 * unless the Sync presenter has its own sentence for that code (the Can use own-folder guidance); any other
 * failure is the Sync presenter's sentence and code, else the thrown message.
 */
function readAddMachineFailure(caught: unknown, placement?: Parameters<typeof presentWorkspaceSyncFailure>[1]): AddMachineFailure {
    const refusal = OpenProjectRefusalV1Schema.safeParse(caught && typeof caught === 'object' ? Reflect.get(caught, 'details') : undefined);
    if (refusal.success && !resolveWorkspaceSyncErrorTranslationKey(refusal.data.code)) {
        return readProjectOpenRefusal(refusal.data, readActionFailureEnvelope(caught));
    }
    return presentWorkspaceSyncFailure(caught, placement)
        ?? { message: caught instanceof Error ? caught.message : t('errors.operationFailed') };
}

/**
 * A refused source attach in the Project Open owner's words, whether the refusal came back as the Open
 * result or as the failed Action it is projected into; its codes stay under Technical details.
 */
function readProjectOpenRefusal(refusal: Extract<OpenProjectResultV1, { kind: 'refused' }>, failure?: ActionExecuteFailure | null): AddMachineFailure {
    const envelope = { ...projectOpenProjectRefusalV1(refusal), ...failure };
    const { title, description } = projectOpenRefusalPresentation(refusal.code, null, refusal.remediation, null, envelope.failureCause, null, undefined, refusal.message);
    const { technicalDetails } = presentActionExecutionFailure(envelope, title, { closedCodesOnly: true });
    return { message: title, ...(description ? { reason: description } : {}), technicalDetails };
}

function resolveStatusLine(input: Readonly<{
    error: string | null;
    reason?: string | null;
    phase: 'idle' | 'submitting' | 'approval_pending' | 'approving' | 'linked';
    linkedConflictCount: number | null;
}>): Readonly<{ kind: SurfaceStateKind; title: string; reason?: string; announce: 'status' | 'alert' }> | null {
    if (input.error) return { kind: 'error', title: input.error, ...(input.reason ? { reason: input.reason } : {}), announce: 'alert' };
    if (input.phase === 'approval_pending') {
        return { kind: 'warning', title: t('workspaceSync.addMachine.awaitingApproval'), announce: 'status' };
    }
    if (input.phase === 'submitting' || input.phase === 'approving') {
        return { kind: 'loading', title: t('workspaceSync.state.working'), announce: 'status' };
    }
    if (input.phase === 'linked') {
        return input.linkedConflictCount
            ? { kind: 'warning', title: t('workspaceSync.conflictCount', { count: input.linkedConflictCount }), announce: 'status' }
            : { kind: 'success', title: t('workspaceSync.state.watching'), announce: 'status' };
    }
    return null;
}

function WorkspaceSyncAddMachineModal(props: AddMachineProps) {
    const { binding } = useServerCredentialAccountScopeBinding(props.source.serverId);
    const scope = binding?.isCurrent() ? binding.scope : null;
    useMachineReachabilityRevision(scope != null, scope ?? undefined);
    const activeServer = useActiveServerSnapshot();
    const machineListByServerId = useMachineListByServerId();
    const machineListStatusByServerId = useMachineListStatusByServerId();
    const activeMachines = useMachineRecordValues() ?? [];
    const summaries = useWorkspaceSyncRelationshipSummaries(undefined, props.source.serverId);
    const sourceRef = useProjectAccountWorkspaceRef(props.source.id ?? null, props.source.serverId);
    const source = sourceRef?.machineId === props.source.machineId
        && (props.source.rootPath === undefined || sourceRef.rootPath === props.source.rootPath)
        ? sourceRef
        : props.source.rootPath !== undefined ? { ...props.source, rootPath: props.source.rootPath } : null;
    const useLinkedHub = summaries.some((summary) => props.source.id
        && (summary.alpha.workspaceRefId === props.source.id || summary.beta.workspaceRefId === props.source.id));
    const hubFolder = useLinkedHub
        ? selectWorkspaceSyncAddMachineHub(summaries, props.source.id ?? '')
        : source;
    const hub = hubFolder && !isManagedWorkspaceRefV2(hubFolder) ? hubFolder : null;
    const hubConflict = useLinkedHub && !hub;
    const allMachines = React.useMemo(() => resolveServerScopedMachines({
        serverId: props.source.serverId,
        serverIdAliases: getServerProfileLegacyServerIds(props.source.serverId),
        activeServerId: activeServer.serverId ?? '',
        activeMachines,
        machineListByServerId,
        machineListStatusByServerId,
    }) ?? [], [activeMachines, activeServer.serverId, machineListByServerId, machineListStatusByServerId, props.source.serverId]);
    // The source's own Machine stays listed: Workspace Sync links distinct roots on one Machine too.
    const machines = React.useMemo(
        () => allMachines.filter((machine: Machine) => !machine.revokedAt),
        [allMachines],
    );
    const hubMachineId = hub?.machineId;
    const describeMachine = React.useCallback(
        (machine: Machine) => machine.id === hubMachineId ? t('workspaceSync.addMachine.thisMachine') : null,
        [hubMachineId],
    );
    const hubMachine = allMachines.find((machine: Machine) => machine.id === hub?.machineId);
    const hubMachineLabel = hubMachine ? getMachineDisplayName(hubMachine, allMachines) : undefined;
    const isWorkerCopy = props.options.purpose === 'worker_clean_copy';
    const workerCopiesWithoutCarrier = React.useMemo(() => {
        if (!isWorkerCopy) return null;
        const sourceEndpoint = readWorkerCopyEndpoint(hubMachine);
        return new Set(machines
            .filter(machine => machine.id !== hubMachineId && (!sourceEndpoint || !readWorkerCopyEndpoint(machine)))
            .map(machine => machine.id));
    }, [hubMachine, hubMachineId, isWorkerCopy, machines]);
    const resolveWorkerCopyUnavailableReason = React.useCallback(
        (machine: Machine) => workerCopiesWithoutCarrier?.has(machine.id)
            ? t('files.transfers.failureReasons.carrierUnavailable') : undefined,
        [workerCopiesWithoutCarrier],
    );
    const [machineId, setMachineId] = React.useState<string | null>(props.options.targetMachineId ?? null);
    const replacement = props.options.replace;
    const extraIgnorePatterns = replacement?.relationship.contentPolicy.extraIgnorePatterns;
    const [targetPath, setTargetPath] = React.useState(replacement?.beta.workspaceRef?.rootPath ?? '');
    const [mode, setMode] = React.useState<WorkspaceSyncPersistentModeV1>(replacement?.relationship.mode ?? 'keep_synced');
    const [chosenDestinationIntent, setDestinationIntent] = React.useState<WorkspaceSyncDestinationIntentV1>(
        props.options.purpose === 'worker_clean_copy' ? 'materialize_from_source_workspace' : 'use_existing');
    const [chosenContentSelection, setContentSelection] = React.useState<'git_worktree' | 'all_files'>();
    const contentSelection = chosenContentSelection ?? replacement?.relationship.contentPolicy.selection
        ?? defaultProjectWorkspaceContentSelection(Boolean(hub && 'repositoryIdentity' in hub && hub.repositoryIdentity));
    const [includeIgnoredMode, setIncludeIgnoredMode] = React.useState<'exclude' | 'include_selected'>(replacement?.relationship.contentPolicy.extraIncludePatterns.length ? 'include_selected' : 'exclude');
    const [patternsDraft, setPatternsDraft] = React.useState(replacement?.relationship.contentPolicy.extraIncludePatterns.join('\n') ?? '');
    const [openMenu, setOpenMenu] = React.useState<'mode' | 'destination' | null>(null);
    const [advancedExpanded, setAdvancedExpanded] = React.useState(false);
    const [pendingApprovalId, setPendingApprovalId] = React.useState<string | null>(null);
    const [phase, setPhase] = React.useState<'idle' | 'submitting' | 'approval_pending' | 'approving' | 'linked'>('idle');
    const [failure, setError] = React.useState<AddMachineFailure | null>(null);
    const [inspectRequired, setInspectRequired] = React.useState(false);
    const [linkedConflictCount, setLinkedConflictCount] = React.useState<number | null>(null);
    // The source checkout a folder-only source was attached as; its address names the source Machine.
    const [materializedSource, setMaterializedSource] = React.useState<WorkspaceAddressV1 | null>(null);
    const materializedSourceRefId = props.source.id ?? materializedSource?.workspaceId ?? null;
    const requestIdentity = React.useRef<{ fingerprint: string; id: string } | null>(null);
    const submissionInFlight = React.useRef(false);

    const selectedMachine = machines.find((machine: Machine) => machine.id === machineId) ?? null;
    const sourceAvailability = useWorkspaceSyncRequesterAvailability({ serverId: props.source.serverId, machineId: hub?.machineId });
    const destinationAvailability = useWorkspaceSyncRequesterAvailability({ serverId: props.source.serverId,
        machineId: selectedMachine?.id === hub?.machineId ? null : selectedMachine?.id });
    const targetAvailability = selectedMachine?.id === hub?.machineId ? sourceAvailability : destinationAvailability;
    const sourceRoots = sourceAvailability?.kind === 'available' ? sourceAvailability : null;
    const targetRoots = targetAvailability?.kind === 'available' ? targetAvailability : null;
    const homeDir = targetRoots?.homeDir ?? '';
    const resolvedPath = resolveAbsolutePath(readWorkspacePathSpellingV1(targetPath) ?? '', homeDir);
    const pathSafety = evaluateSessionHandoffWorkspaceTransferSourcePathSafety({
        sourcePath: resolvedPath,
        sourceHomeDir: homeDir,
    });
    const insideSource = Boolean(hub && selectedMachine?.id === hub.machineId
        && resolvePathRelativeToRoot({ path: resolvedPath, root: hub.rootPath }) !== null);
    const targetKey = selectedMachine && resolvedPath
        ? tryBuildWorkspaceCacheKey({ serverId: props.source.serverId, machineId: selectedMachine.id, rootPath: resolvedPath })
        : null;
    const existing = targetKey ? summaries.find((summary) => {
        const hubId = hub?.id ?? materializedSourceRefId;
        const other = summary.alpha.workspaceRefId === hubId ? summary.beta
            : summary.beta.workspaceRefId === hubId ? summary.alpha
                : null;
        return other?.workspaceRef && tryBuildWorkspaceCacheKey(workspaceScopeFromProject(other.workspaceRef, other.workspaceRef.rootPath)) === targetKey;
    }) ?? null : null;
    // While this form's own link is being made, and once it is, the link found here is that one.
    const alreadyLinked = phase === 'idle' && !replacement ? existing : null;
    // Once the link is there, an answer that got lost on the way has been settled: it was made.
    const error = alreadyLinked && isActionOutcomeUnknownErrorCodeV1(failure?.code) ? null : failure;

    // A Git link needs a checkout already in the folder to "use"; an empty or missing folder can only be
    // prepared, so that is the effective choice while the folder is such (the person's own choice returns
    // when the folder changes).
    const folderChoiceValid = !targetRoots || !targetPath.trim() || !pathSafety.allowed || insideSource ? null : resolvedPath;
    const targetFolderState = useWorkspaceSyncTargetFolderState({
        machineId: selectedMachine?.id ?? null, serverId: props.source.serverId, path: folderChoiceValid,
    });
    const useExistingNeedsFiles = contentSelection === 'git_worktree'
        && (targetFolderState === 'missing' || targetFolderState === 'empty');
    const placement = selectedMachine && hub ? resolveWorkspaceSyncDestinationPlacement(selectedMachine) : null;
    // A link the destination opens itself always prepares its folder; it can't take over files already there.
    const alwaysPreparesFolder = placement === 'destination_open';
    const destinationIntent: WorkspaceSyncDestinationIntentV1 = replacement ? 'use_existing' : useExistingNeedsFiles || alwaysPreparesFolder
        ? 'materialize_from_source_workspace' : chosenDestinationIntent;

    const invalidateDraft = React.useCallback(() => {
        setPendingApprovalId(null);
        setPhase('idle');
        setError(null);
    }, []);
    const workerCopyUnavailableReason = selectedMachine ? resolveWorkerCopyUnavailableReason(selectedMachine) : undefined;
    const blockedReason = hubConflict || !hub
        ? t('workspaceSync.error.needsAttention')
        : !selectedMachine
        ? t('workspaceSync.start.blocked.targetMachine')
        : placement === 'destination_open' && (replacement || props.options.purpose)
            ? t('workspaceSync.error.manageRequired')
        : !canAttemptMachineSpawn({ machine: selectedMachine, selectedMachineId: machineId, scope })
            ? t('workspaceSync.start.blocked.targetMachineOffline')
        : workerCopyUnavailableReason
            ? workerCopyUnavailableReason
        : !sourceRoots || !targetRoots
            ? t('workspaceSync.error.needsAttention')
        : !targetPath.trim() || !pathSafety.allowed || insideSource
            ? t('workspaceSync.start.blocked.destinationFolder')
            : null;
    const busy = phase === 'submitting' || phase === 'approving';
    const statusLine = resolveStatusLine({ error: error?.message ?? null, reason: error?.reason ?? null, phase, linkedConflictCount });

    const confirmAndApprove = React.useCallback(async (artifactId: string, signal: AbortSignal) => {
        if (signal.aborted) {
            setPhase('approval_pending');
            return;
        }
        const machineName = selectedMachine ? getMachineSentenceName(selectedMachine, undefined, allMachines) : '';
        const pathLabel = formatPathRelativeToHome(resolvedPath, homeDir);
        const consequence = destinationIntent === 'materialize_from_source_workspace'
            ? t(mode === 'mirror_exactly' ? 'sessionHandoff.targetApproval.replaceTarget' : 'sessionHandoff.targetApproval.replaceSameNames', { machine: machineName, path: pathLabel })
            : t('settingsSession.handoff.targetBootstrap.useExistingSubtitle');
        const modeConsequence = mode === 'mirror_exactly'
            ? `\n${t('sessionHandoff.targetApproval.exactMirror', { machine: machineName, path: pathLabel })}`
            : mode === 'keep_both_in_sync' && destinationIntent === 'materialize_from_source_workspace'
                ? `\n${t('sessionHandoff.targetApproval.copyBack', { machine: hubMachineLabel ?? '' })}`
                : '';
        const accepted = await Modal.confirm(
            t('sessionHandoff.targetApproval.title'),
            `${consequence}${modeConsequence}`,
            {
                cancelText: t('common.cancel'),
                confirmText: mode === 'mirror_exactly'
                    ? t('sessionHandoff.targetApproval.decision.mirrorAndAllowRemovals')
                    : t('sessionHandoff.targetApproval.decision.replaceDestination'),
                destructive: true,
            },
        );
        if (!accepted || signal.aborted) {
            setPhase('approval_pending');
            return;
        }
        setPhase('approving');
        try {
            const result = await approveWorkspaceSyncRelationshipCreate({ artifactId, serverId: props.source.serverId, signal });
            setPendingApprovalId(null);
            setLinkedConflictCount(result.status.conflictCount);
            setPhase('linked');
        } catch (caught) {
            if (signal.aborted || (caught && typeof caught === 'object' && 'code' in caught
                && (caught.code === 'indeterminate' || caught.code === 'approval_execution_outcome_unknown'))) {
                setInspectRequired(true);
            }
            setError(signal.aborted
                ? { message: t('workspaceSync.error.needsAttention') }
                : readAddMachineFailure(caught, placement ?? undefined));
            setPhase('approval_pending');
        }
    }, [destinationIntent, homeDir, hubMachineLabel, mode, placement, props.source.serverId, resolvedPath, selectedMachine]);

    const submit = React.useCallback(async () => {
        if (submissionInFlight.current || busy || phase === 'linked' || inspectRequired) return;
        if (!binding?.isCurrent()) return;
        if (existing && !replacement) {
            props.onOpenExisting(existing);
            props.onClose();
            return;
        }
        if (blockedReason || !selectedMachine || !hub) return;
        submissionInFlight.current = true;
        const controller = new AbortController();
        const retirement = binding.onRetire(() => controller.abort());
        props.operation.inFlight = true;
        props.operation.abortController = controller;
        try {
        if (pendingApprovalId) {
            await confirmAndApprove(pendingApprovalId, controller.signal);
            return;
        }
        // An exact mirror always asks below, with what it removes in that folder; that one question is enough.
        if (replacement && mode !== 'mirror_exactly' && !await Modal.confirm(
            t('workspaceSync.replace.title'), t('workspaceSync.replace.confirm'),
            { cancelText: t('common.cancel'), confirmText: t('workspaceSync.replace.action'), destructive: true },
        )) return;
        setError(null);
        setPhase('submitting');
        let sourceCheckout: WorkspaceAddressV1 | null = hub.id
            ? { serverId: props.source.serverId, workspaceId: hub.id, machineId: hub.machineId, rootPath: hub.rootPath }
            : materializedSource;
        if (!sourceCheckout) {
            try {
                const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
                const opened = await createDefaultActionExecutor().execute('projects.open', {
                    serverId: props.source.serverId, machineId: props.source.machineId,
                    source: { kind: 'folder', path: hub.rootPath }, materialization: { kind: 'attach' },
                }, { surface: 'ui', serverId: props.source.serverId, signal: controller.signal });
                // A declined approval ran nothing: the person answered, nothing failed.
                if (!opened.ok && isActionApprovalDeclinedErrorCode(opened.errorCode)) { setPhase('idle'); return; }
                // The Open refusal arrives as the result or inside the failed Action; one presenter says it.
                const refused = OpenProjectRefusalV1Schema.safeParse(opened.ok ? opened.result : opened.details);
                if (refused.success) {
                    setError(readProjectOpenRefusal(refused.data, opened.ok ? undefined : opened));
                    setPhase('idle');
                    return;
                }
                if (!opened.ok) throw workspaceSyncActionError(opened.errorCode, opened.error, opened);
                const accepted = OpenProjectResultV1Schema.parse(opened.result);
                if (accepted.kind === 'outcomeUnknown') setInspectRequired(true);
                if (accepted.kind !== 'opened' || accepted.workspace.kind === 'managed' || accepted.workspace.serverId !== props.source.serverId
                    || accepted.workspace.machineId !== props.source.machineId) throw new Error(t('common.saveError'));
                sourceCheckout = accepted.workspace;
                setMaterializedSource(sourceCheckout);
            } catch (caught) {
                setError(readAddMachineFailure(caught));
                setPhase('idle');
                return;
            }
        }
        if (controller.signal.aborted) {
            setPhase('idle');
            return;
        }
        const input = {
            v: 1 as const,
            sourceWorkspaceRefId: sourceCheckout.workspaceId,
            ...(replacement ? { replaceRelationshipId: replacement.relationship.relationshipId } : {}),
            targetMachineId: selectedMachine.id,
            targetPath: resolvedPath,
            mode,
            destinationIntent,
            ...(props.options.purpose ? { purpose: props.options.purpose } : {}),
            contentPolicy: buildWorkspaceContentPolicy({
                contentSelection,
                includeIgnoredMode,
                ignoredIncludeGlobs: parseSessionHandoffIgnoredIncludeGlobs(patternsDraft),
                extraIgnorePatterns,
            }),
        };
        const fingerprint = JSON.stringify(input);
        if (requestIdentity.current?.fingerprint !== fingerprint) {
            requestIdentity.current = { fingerprint, id: randomUUID() };
        }
        try {
            const outcome = await createWorkspaceSyncRelationship({
                input,
                serverId: props.source.serverId,
                actionRequestId: requestIdentity.current.id,
                signal: controller.signal,
                ...(placement === 'destination_open' ? { placement, source: sourceCheckout } : placement ? { placement } : {}),
            });
            if (outcome.kind === 'opened') {
                setLinkedConflictCount(null);
                setPhase('linked');
                return;
            }
            if (outcome.kind === 'approval_required') {
                setPendingApprovalId(outcome.artifactId);
                setPhase('approval_pending');
                await confirmAndApprove(outcome.artifactId, controller.signal);
                return;
            }
            setLinkedConflictCount(outcome.result.status.conflictCount);
            setPhase('linked');
        } catch (caught) {
            if (!controller.signal.aborted && isActionApprovalDeclinedErrorCode(readWorkspaceSyncErrorCode(caught))) {
                setPhase('idle');
                return;
            }
            if (controller.signal.aborted || (caught && typeof caught === 'object' && 'code' in caught
                && (caught.code === 'indeterminate' || caught.code === 'approval_execution_outcome_unknown'))) {
                setInspectRequired(true);
            }
            setError(controller.signal.aborted
                ? { message: t('workspaceSync.error.needsAttention') }
                : readAddMachineFailure(caught, placement ?? undefined));
            setPhase('idle');
        }
        } finally {
            retirement.dispose();
            submissionInFlight.current = false;
            props.operation.inFlight = false;
            props.operation.abortController = null;
        }
    }, [binding, blockedReason, busy, confirmAndApprove, contentSelection, destinationIntent, existing, extraIgnorePatterns, hub, includeIgnoredMode, inspectRequired, materializedSource, mode, patternsDraft, pendingApprovalId, phase, placement, props, resolvedPath, selectedMachine]);

    const changeTargetPath = (path: string) => { setTargetPath(path); invalidateDraft(); };
    const changeContentSelection = (value: 'git_worktree' | 'all_files') => { setContentSelection(value); invalidateDraft(); };
    const changeIgnoredMode = (value: 'exclude' | 'include_selected') => { setIncludeIgnoredMode(value); invalidateDraft(); };
    const changePatterns = (value: string) => { setPatternsDraft(value); invalidateDraft(); };
    const toggleAdvanced = () => setAdvancedExpanded((open) => !open);
    const draftCommands: CurrentUiContextLocalCommand[] = [
        { key: 'cancel', title: t(phase === 'linked' ? 'common.done' : 'common.cancel'), invoke: props.onClose },
        ...(!replacement ? [{ key: 'folder', title: t('settingsSession.handoff.targetBootstrap.title'), invoke: (input: Parameters<CurrentUiContextLocalCommand['invoke']>[0]) => {
            if (typeof input !== 'string') return false;
            changeTargetPath(input);
        } }] : []),
        { key: 'advanced', title: t('settingsSession.handoff.advanced.title'), invoke: toggleAdvanced },
    ];
    if (advancedExpanded) {
        draftCommands.push({ key: 'content', title: t('settingsSession.handoff.contentSelection.title'), invoke: (input) => {
            if (input !== 'git_worktree' && input !== 'all_files') return false;
            changeContentSelection(input);
        } });
    }
    if (advancedExpanded && workspaceContentPolicySupportsIncludes({ selection: contentSelection, extraIgnorePatterns })) {
        draftCommands.push({ key: 'ignored', title: t('settingsSession.handoff.includeIgnoredMode.title'), invoke: (input) => {
            if (input !== 'exclude' && input !== 'include_selected') return false;
            changeIgnoredMode(input);
        } });
        if (includeIgnoredMode === 'include_selected') draftCommands.push({ key: 'patterns', title: t('settingsSession.handoff.includeIgnoredMode.globsTitle'), invoke: (input) => {
            if (typeof input !== 'string') return false;
            changePatterns(input);
        } });
    }
    useCurrentUiContextLocalCommands(draftCommands, { contextKey: JSON.stringify([props.source.serverId, props.source.id, machineId]) });

    // The shared short-card footer: a phone sheet's two actions share its footer, and closing is never primary.
    const footer = React.useMemo(() => (
        <ModalCardFooterActions cancel={{ onPress: props.onClose, ...(phase === 'linked' ? { title: t('common.done') } : {}) }}>
            <RoundButton
                testID="workspace-sync-add-machine-submit"
                title={replacement ? t('workspaceSync.replace.action') : alreadyLinked ? t('workspaceSync.diagnostics.title') : pendingApprovalId ? t('sessionHandoff.targetApproval.title') : t('settings.addMachine')}
                onPress={() => void submit()}
                disabled={Boolean(blockedReason) || busy || phase === 'linked' || inspectRequired}
                accessibilityHint={blockedReason ?? undefined}
            />
        </ModalCardFooterActions>
    ), [alreadyLinked, blockedReason, busy, inspectRequired, pendingApprovalId, phase, props.onClose, submit]);
    const chrome = React.useMemo(() => ({
        kind: 'card',
        title: t(replacement ? 'workspaceSync.replace.title' : 'settings.addMachine'),
        subtitle: t('workspaceSync.title'),
        testID: 'workspace-sync-add-machine-modal',
        dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.wide, maxHeightRatio: 0.92 },
        // A phone takes the sheet within thumb reach; at every width the header and the footer's primary action stay
        // in view while the form scrolls between them, and the card keeps the height the person acted on, so a
        // refusal arriving after submit does not move the form under them.
        phonePresentation: 'sheet',
        scrollHost: 'bounded',
        footer,
    } as const), [footer, replacement]);
    useModalCardChrome(props.setChrome, chrome);

    return (
        <ItemList presentation="grouped" keyboardAware style={{ paddingTop: 0 }}>
            {/* The source's Machine sits beneath its folder: beside it, a phone cut both, and two Machines of one name
                could not be told apart (the label carries the distinguishing suffix). */}
            {hub ? <Item
                title={t('workspaceSync.endpoint.source', {
                    label: formatPathRelativeToHome(hub.rootPath, sourceRoots?.homeDir),
                })}
                subtitle={hubMachineLabel}
                mode="info"
            /> : null}
            {replacement ? <Item title={t('settingsSession.handoff.targetBootstrap.title')} subtitle={replacement.beta.workspaceRef?.rootPath} mode="info" /> : <WorkspaceActivationDestinationFields
                machine={{
                    machines, selectedMachine, serverId: props.source.serverId, showSearch: true, presentation: 'dropdown',
                    showCliGlyphs: false, autoDetectCliGlyphs: false, disableOfflineMachines: true, describeMachine,
                    resolveMachineUnavailableReason: isWorkerCopy ? resolveWorkerCopyUnavailableReason : undefined,
                    ...(selectedMachine ? {} : { dropdownSubtitle: t('workspaceSync.addMachine.machineHint') }),
                    testIdPrefix: 'workspace-sync-add-machine',
                    onSelect: (machine) => { setMachineId(machine.id); setTargetPath(''); invalidateDraft(); },
                }}
                path={{
                    machineHomeDir: homeDir, initialValue: targetPath, initialSuggestionMode: 'history',
                    favorites: emptyPaths, recents: emptyPaths, machineId: targetRoots ? machineId : null,
                    browseStartPath: targetRoots?.workspaceRoot ?? undefined,
                    serverId: props.source.serverId,
                    machinePlatform: machineMetadataPlatformToTarget(selectedMachine?.metadata?.platform),
                    onCommit: changeTargetPath,
                    onChangeDraftPath: changeTargetPath,
                    onRequestClose: ignoreClose,
                }}
                pathTitle={t('settingsSession.handoff.targetBootstrap.title')}
                blockedReason={blockedReason}
            />}
            <ItemGroup>
                <WorkspaceActivationModeField
                    open={openMenu === 'mode'} onOpenChange={(open) => setOpenMenu(open ? 'mode' : null)}
                    selectedId={mode} title={t('sessionHandoff.targetApproval.modeLabel')}
                    items={modes.map((value) => ({ id: value, title: modeTitle(value), subtitle: t(value === 'mirror_exactly' ? 'settingsSession.handoff.workspaceMode.mirrorExactlySubtitle' : value === 'keep_both_in_sync' ? 'settingsSession.handoff.workspaceMode.keepBothInSyncSubtitle' : 'settingsSession.handoff.workspaceMode.keepSyncedSubtitle') }))}
                    onSelect={(value) => { setMode(value as WorkspaceSyncPersistentModeV1); setOpenMenu(null); invalidateDraft(); }}
                />
                {mode === 'keep_both_in_sync' ? <Item title={t('workspaceSync.addMachine.editableCopyHint')} mode="info" /> : null}
                {replacement ? null : <WorkspaceActivationModeField
                    open={openMenu === 'destination'} onOpenChange={(open) => setOpenMenu(open ? 'destination' : null)}
                    selectedId={destinationIntent} title={t('workspaceSync.addMachine.folderSetup')}
                    items={[
                        ...(alwaysPreparesFolder ? [] : [{ id: 'use_existing', title: t('settingsSession.handoff.targetBootstrap.useExistingTitle'),
                            subtitle: useExistingNeedsFiles ? t('settingsSession.handoff.targetBootstrap.useExistingUnavailable') : t('settingsSession.handoff.targetBootstrap.useExistingSubtitle'),
                            disabled: useExistingNeedsFiles }]),
                        { id: 'materialize_from_source_workspace', title: t('settingsSession.handoff.targetBootstrap.materializeTitle'), subtitle: t('settingsSession.handoff.targetBootstrap.materializeSubtitle') },
                    ]}
                    onSelect={(value) => { setDestinationIntent(value as WorkspaceSyncDestinationIntentV1); setOpenMenu(null); invalidateDraft(); }}
                />}
            </ItemGroup>
            <ExpandableItem
                expanded={advancedExpanded}
                onExpandedChange={setAdvancedExpanded}
                header={(state) => <Item {...state.headerProps} title={t('settingsSession.handoff.advanced.title')} subtitle={t('settingsSession.handoff.advanced.subtitle')} showChevron={true} />}
            >
                <WorkspaceActivationContentPolicyFields
                    contentSelection={contentSelection}
                    extraIgnorePatterns={extraIgnorePatterns}
                    onContentSelectionChange={changeContentSelection}
                    includeIgnoredMode={includeIgnoredMode}
                    onIncludeIgnoredModeChange={changeIgnoredMode}
                    patternsDraft={patternsDraft}
                    onPatternsDraftChange={changePatterns}
                    testIdPrefix="workspace-sync-add-machine"
                />
            </ExpandableItem>
            {alreadyLinked ? <Item title={t('settingsSession.handoff.workspaceMode.relationshipSelected')} mode="info" /> : null}
            {statusLine ? (
                <SurfaceStateCard
                    testID="workspace-sync-add-machine-status"
                    size="line"
                    kind={statusLine.kind}
                    title={statusLine.title}
                    reason={statusLine.reason}
                    accessibilitySemantics={statusLine.announce}
                />
            ) : null}
            {error?.technicalDetails?.length ? (
                <TechnicalDetailsDisclosure testID="workspace-sync-add-machine-technical-details"
                    title={t('approvals.technicalDetails')} lines={error.technicalDetails} />
            ) : null}
            {phase === 'linked' && linkedConflictCount && existing ? (
                <Item
                    title={t('workspaceSync.openConflicts', { count: linkedConflictCount })}
                    onPress={() => { props.onOpenExisting(existing); props.onClose(); }}
                    showChevron={true}
                />
            ) : null}
            {inspectRequired ? <Item title={t('workspaceSync.diagnostics.title')} subtitle={t('workspaceSync.error.needsAttention')} onPress={props.onClose} showChevron={true} /> : null}
        </ItemList>
    );
}

export function openWorkspaceSyncAddMachine(source: SourceWorkspace, onOpenExisting: (summary: WorkspaceSyncRelationshipSummary) => void,
    options: AddMachineOptions = {}): void {
    const operation: AddMachineOperation = { inFlight: false, abortController: null };
    Modal.show({
        component: WorkspaceSyncAddMachineModal,
        props: { source, onOpenExisting, operation, options },
        accessibilityLabel: t(options.replace ? 'workspaceSync.replace.title' : 'settings.addMachine'),
        closeOnBackdrop: true,
        onDismissRequest: () => {
            if (!operation.inFlight) return true;
            operation.abortController?.abort();
            return false;
        },
        onHostUnmount: () => operation.abortController?.abort(),
    });
}

/** U3's explicit recovery action opens Sync's incumbent creator; it never retries Run. */
export function openWorkspaceSyncWorkerCopySetup(workspace: Pick<WorkspaceAddressV1, 'serverId' | 'workspaceId' | 'machineId'>
    & Partial<Pick<WorkspaceAddressV1, 'rootPath'>>, refusal: unknown,
    onOpenExisting: (summary: WorkspaceSyncRelationshipSummary) => void): boolean {
    const parsed = ProjectWorkerNoAcceptanceFailureDetailsV1Schema.safeParse(refusal);
    if (!parsed.success || parsed.data.reason !== 'worker_copy_missing' || !parsed.data.workerCopy) return false;
    const facts = parsed.data.workerCopy;
    if (facts.serverId !== workspace.serverId || facts.sourceWorkspaceRefId !== workspace.workspaceId
        || facts.sourceMachineId !== workspace.machineId) return false;
    openWorkspaceSyncAddMachine({ id: workspace.workspaceId, serverId: workspace.serverId,
        machineId: workspace.machineId, rootPath: workspace.rootPath }, onOpenExisting,
        { targetMachineId: facts.targetMachineId, purpose: 'worker_clean_copy' });
    return true;
}

/** Immutable mode and policy changes always use the explicit replacement Action. */
export function openWorkspaceSyncReplaceRelationship(summary: WorkspaceSyncRelationshipSummary,
    onOpenExisting: (summary: WorkspaceSyncRelationshipSummary) => void): void {
    const source = summary.alpha.workspaceRef;
    const target = summary.beta.workspaceRef;
    if (!source || !target || isManagedWorkspaceRefV2(source) || isManagedWorkspaceRefV2(target)) return;
    openWorkspaceSyncAddMachine(source, onOpenExisting, {
        targetMachineId: target.machineId,
        ...(summary.relationship.provenance?.kind === 'worker_clean_copy' ? { purpose: 'worker_clean_copy' } : {}),
        replace: summary,
    });
}
