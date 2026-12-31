import * as React from 'react';

import type { SessionDirectoryIntentV1 } from '@happier-dev/protocol/sessions/creation/sessionDirectoryIntentV1';
import type { SessionServerStartSpawnDraftV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { backendTargetKeysMatch } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { WorkflowSessionAuthoringSelection, WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';
import { buildSessionConfigOptionOverridesFromServerStart } from '@happier-dev/protocol/workflows/workflowSessionAuthoringV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { useSessionStartMachineReadiness } from './useSessionStartMachineReadiness';
import { useSessionPlacementCandidateRows } from './useSessionPlacementCandidateRows';
import { useSessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/useSessionAuthoringControlFacts';
import { findSessionAuthoringAgentTargetOption, type SessionAuthoringFieldId, type ShownTeamAccount } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { useNewSessionOrganizationPlacement } from '@/components/sessions/new/organization/useNewSessionOrganizationPlacement';
import {
    buildSessionFolderSelectionOptions,
} from '@/components/sessions/organization/sessionFolderSelectionOptions';
import { useAuthoringMemoryField } from '@/sync/domains/state/storage';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { useMachineOwnIsolationStatus } from '@/hooks/machine/useMachineOwnIsolationStatus';
import { hasUnresolvedRequesterDirectories, resolveDefaultDirectoryForMachine } from '@/utils/sessions/machineDefaultDirectory';
import { useStableRecentPathsForMachine } from '@/utils/sessions/useStableRecentPathsForMachine';
import { useNewSessionPlacementSessions } from './hooks/screenModel/useNewSessionPlacementSessions';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import {
    buildNewSessionAuthoringDraftFromResolvedInputs,
    buildSessionServerStartSpawnDraftV1FromAuthoringDraft,
    applySessionServerStartSpawnDraftEdits,
    type SessionServerStartSpawnDraftEdits,
} from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import { isPermissionMode } from '@/sync/domains/permissions/permissionTypes';
import { resolveSessionModelSelectionForAgentTarget } from '@/components/sessions/authoring/sessionModelSelectionValue';

import type {
    SessionServerStartDraftSeed,
    SessionServerStartDraftTarget,
} from './serverStartDraftComposer';
import { findSessionServerStartCandidateForDirectory } from './serverStartDraftCandidateSelection';


type RecipeSelection = WorkflowSessionAuthoringSelection & Pick<WorkflowStepExecutionSelection, 'teamCredentialBindings'>;

/** The edited recipe as the Session-authoring selection the shared controls read. */
function selectionFromDraft(draft: SessionServerStartSpawnDraftV1): RecipeSelection {
    return {
        agentTarget: draft.agentTarget,
        modelSelection: draft.modelSelection ?? null,
        ...(draft.teamCredentialBindings === undefined ? {} : { teamCredentialBindings: draft.teamCredentialBindings }),
        ...(draft.profileId ? { profileId: draft.profileId } : {}),
        ...(draft.approvalProfileId === undefined ? {} : { approvalProfileId: draft.approvalProfileId }),
        permissionMode: draft.permissionMode,
        acpSessionModeId: draft.agentModeId ?? null,
        ...(draft.configuration ? { sessionConfigOptionOverrides: buildSessionConfigOptionOverridesFromServerStart(draft.configuration) } : {}),
        ...(draft.capabilitySelection ? { capabilitySelection: draft.capabilitySelection } : {}),
        ...(draft.connectedServices ? { connectedServices: draft.connectedServices } : {}),
        ...(draft.allowedTools ? { allowedTools: draft.allowedTools } : {}),
        ...(draft.unlistedTools ? { unlistedTools: draft.unlistedTools } : {}),
    };
}

/** One recipe model for default selection, inline Change and the returning selector. It never starts a Session. */
export function useSessionServerStartDraftRecipe(props: Readonly<{
    seed: SessionServerStartDraftSeed;
    target: SessionServerStartDraftTarget;
    requireWorkspaceWriteDenial?: boolean;
    /** Present where the recipe starts a participant of a Discussion. */
    accountLifetime?: ServerAccountScopeLifetime;
}>) {
    const existingDraft = props.seed.existingDraft;
    const seededDirectoryIntent = props.seed.directoryIntent
        ?? (props.seed.directory ? { kind: 'path' as const, path: props.seed.directory } : existingDraft?.directory);
    const seededDirectory = seededDirectoryIntent?.kind === 'path' ? seededDirectoryIntent.path : undefined;
    const initialCandidateIndex = seededDirectory === undefined
        ? -1
        : props.seed.candidates?.findIndex((candidate) => (
            candidate.serverId === props.target.serverId
            && candidate.machineId === props.target.machineId
            && candidate.rootPath === seededDirectory
        )) ?? -1;
    const [selectedCandidateIndex, setSelectedCandidateIndex] = React.useState(initialCandidateIndex);
    const selectedPlacementCandidate = selectedCandidateIndex < 0
        ? undefined
        : props.seed.candidates?.[selectedCandidateIndex];
    const selectedTarget = React.useMemo(() => selectedPlacementCandidate ? {
        serverId: selectedPlacementCandidate.serverId, machineId: selectedPlacementCandidate.machineId,
    } : props.target, [props.target, selectedPlacementCandidate]);
    const { machine, readiness } = useSessionStartMachineReadiness(selectedTarget.serverId, selectedTarget.machineId);
    const machineReady = readiness.status === 'ready';
    const [directoryChoice, setDirectoryChoice] = React.useState<SessionDirectoryIntentV1>();
    const ownIsolation = useMachineOwnIsolationStatus({
        machineId: selectedTarget.machineId, machine, serverId: selectedTarget.serverId,
        enabled: directoryChoice === undefined && seededDirectoryIntent === undefined
            && hasUnresolvedRequesterDirectories({ machine }),
    });
    const recentPaths = useStableRecentPathsForMachine({
        machineId: selectedTarget.machineId,
        recentMachinePaths: useAuthoringMemoryField('recentMachinePaths'),
        sessions: useNewSessionPlacementSessions(),
    });
    const initialDirectory = resolveDefaultDirectoryForMachine({
        machineId: selectedTarget.machineId, machines: machine ? [machine] : [], recentPaths, ownStatus: ownIsolation.status,
    });
    const directoryIntent = directoryChoice ?? seededDirectoryIntent
        ?? (initialDirectory ? { kind: 'path' as const, path: initialDirectory } : undefined);
    const directory = directoryIntent?.kind === 'path' ? directoryIntent.path.trim() : '';
    // A row reads as selected only while the working directory is that checkout; the chosen Machine and Home outlive it.
    const directoryCandidateIndex = findSessionServerStartCandidateForDirectory({
        candidates: props.seed.candidates, target: selectedTarget, directory,
    });
    const [error, setError] = React.useState(false);
    const changeDirectoryIntent = React.useCallback((next: SessionDirectoryIntentV1) => {
        setError(false);
        setDirectoryChoice(next);
    }, []);
    const catalogFacts = useSessionAuthoringControlFacts({
        machineId: selectedTarget.machineId,
        serverId: selectedTarget.serverId,
        directory: directory || null,
        requireWorkspaceWriteDenial: props.requireWorkspaceWriteDenial,
    });
    const agentTargets = catalogFacts.agentTargets ?? [];
    const [selectionFields, setSelection] = React.useState<RecipeSelection>(() => (
        existingDraft
            ? selectionFromDraft(existingDraft)
            : { permissionMode: props.seed.permissionMode ?? 'default', ...(props.seed.profileId ? { profileId: props.seed.profileId } : {}) }
    ));
    const [edited, setEdited] = React.useState<ReadonlySet<keyof RecipeSelection>>(() => new Set());
    // A new recipe starts on the seeded Agent, else the one default-Agent owner's
    // answer for this Machine, once this Machine lists its Agents.
    const previousAgentChoice = props.seed.previousAgentChoice;
    // Provider connection ids belong to the requesting Home.
    const offeredPreviousChoice = !existingDraft && previousAgentChoice
        && areServerProfileIdentifiersEquivalent(selectedTarget.serverId, previousAgentChoice.serverId)
        ? previousAgentChoice : undefined;
    const seededAgentTarget = props.seed.agentTarget ?? offeredPreviousChoice?.agentTarget;
    const namedAgentTarget = agentTargets.find((option) => seededAgentTarget
        ? backendTargetKeysMatch(option.id, seededAgentTarget) : option.agentId === props.seed.agentId)?.target;
    // The recipe starts on this Machine, so it asks which Agents can run there: a new one starts on one that can,
    // and a named one that is signed out there says so beside its account.
    const { status: agentReadiness } = useMachineAgents({ serverId: selectedTarget.serverId, machineId: selectedTarget.machineId,
        load: catalogFacts.agentCatalog.phase === 'ready' || !(existingDraft || seededAgentTarget || props.seed.agentId) });
    const initialAgentTarget = namedAgentTarget
        ?? catalogFacts.contextualDefaultAgentTarget
        ?? (props.requireWorkspaceWriteDenial ? agentTargets[0]?.target : null);
    React.useEffect(() => {
        // The Machine's readiness can answer after its catalog; until the person edits, the recipe follows that answer.
        if (!initialAgentTarget || (selectionFields.agentTarget && (existingDraft || edited.size > 0))) return;
        setSelection((current) => ({ ...current, agentTarget: initialAgentTarget }));
    }, [edited, existingDraft, initialAgentTarget, selectionFields.agentTarget !== undefined]);
    const offeredModel = offeredPreviousChoice?.modelSelection;
    const selection = React.useMemo(() => {
        if (!offeredModel || !selectionFields.agentTarget || edited.has('agentTarget') || edited.has('modelSelection')) {
            return selectionFields;
        }
        const modelSelection = resolveSessionModelSelectionForAgentTarget(offeredModel, selectionFields.agentTarget);
        return modelSelection ? { ...selectionFields, modelSelection } : selectionFields;
    }, [edited, offeredModel, selectionFields]);
    // An unset account is the one this very start gets: the draft carries its Team, access and Project, or none of them.
    const primaryTeamId = existingDraft?.primaryTeamId ?? null;
    const access = existingDraft?.initialAccess;
    const projectContext = existingDraft?.projectContext;
    // An encrypted Account's participant runs without its sign-in on another person's computer, which can't look the default up.
    const teamAccountGoesAlong = useAccountEncryptionMode({
        enabled: props.accountLifetime !== undefined && machine?.isShared === true, binding: props.accountLifetime,
    }) === 'e2ee';
    const [teamAccount, setTeamAccount] = React.useState<ShownTeamAccount | null>(null);
    const connectedServices = React.useMemo(() => ({ ...catalogFacts.connectedServices,
        sessionDefaults: { primaryTeamId, access, projectContext, ...(teamAccountGoesAlong ? { onTeamAccount: setTeamAccount } : {}) } }),
    [access, catalogFacts.connectedServices, primaryTeamId, projectContext, teamAccountGoesAlong]);
    const defaultAgentPending = !existingDraft && !selection.agentTarget && !initialAgentTarget && machineReady
        && (agentReadiness === 'idle' || agentReadiness === 'loading');
    const facts = React.useMemo(() => ({ ...catalogFacts, connectedServices, ...(defaultAgentPending ? { defaultAgentPending } : {}) }),
        [catalogFacts, connectedServices, defaultAgentPending]);
    const changeFields = React.useCallback((fields: Partial<RecipeSelection>) => {
        setError(false);
        setSelection((current) => ({ ...current,
            // An account is chosen for its Agent. Kept past another Agent, that computer would be asked for one nobody brings.
            ...(teamAccountGoesAlong && fields.agentTarget && current.agentTarget
                && !backendTargetKeysMatch(fields.agentTarget, current.agentTarget) ? { connectedServices: undefined } : {}),
            ...fields }));
        setEdited((current) => new Set([...current, ...(Object.keys(fields) as (keyof RecipeSelection)[])]));
    }, [teamAccountGoesAlong]);
    const changeField = React.useCallback((field: SessionAuthoringFieldId, value: unknown) => {
        changeFields({ [field]: value } as Partial<WorkflowSessionAuthoringSelection>);
    }, [changeFields]);
    const organizationScopeEdited = !existingDraft
        || !areServerProfileIdentifiersEquivalent(selectedTarget.serverId, existingDraft.executionTarget.serverId);
    const organization = useNewSessionOrganizationPlacement({
        serverId: selectedTarget.serverId,
        executionTarget: selectedTarget,
        directory,
        directoryKind: directoryIntent?.kind ?? 'path',
        initialPlacement: existingDraft?.organizationPlacement ?? null,
        initialPlacementServerId: existingDraft?.executionTarget.serverId,
        reconcileWorkspace: organizationScopeEdited,
    });
    const [folderMenuOpen, setFolderMenuOpen] = React.useState(false);
    const folderOptions = React.useMemo(() => buildSessionFolderSelectionOptions(organization.folderTargets), [organization.folderTargets]);
    // A saved Folder stays visible even while its choices are cold or the feature is off: the recipe
    // keeps it, and it must never read as the workspace root. Choosing (or removing it) needs the feature.
    const retainedFolderId = organization.placement.folderId;
    const folderChoosable = organization.enabled && (retainedFolderId !== null || organization.folderTargets.length > 0);
    const showFolder = retainedFolderId !== null || folderChoosable;
    const folderResolved = retainedFolderId === null
        || organization.folderTargets.some((folder) => folder.folderId === retainedFolderId);

    const canSubmit = machineReady
        && facts.agentCatalog.phase === 'ready'
        && selection.agentTarget != null
        && (!props.requireWorkspaceWriteDenial || findSessionAuthoringAgentTargetOption(agentTargets, selection.agentTarget) !== null)
        // This surface only authors a recipe. Keeping an unchanged placement does
        // not invoke the feature-gated Session creation path.
        && (organization.valid || !organizationScopeEdited)
        && (directory.length > 0 || directoryIntent != null && directoryIntent.kind !== 'path');
    const resolveDraft = React.useCallback((): SessionServerStartSpawnDraftV1 | null => {
        const agentTarget = selection.agentTarget;
        if (!agentTarget || !directoryIntent || !canSubmit) return null;
        try {
            const now = Date.now();
            const permissionMode = isPermissionMode(selection.permissionMode)
                ? selection.permissionMode
                : props.seed.permissionMode ?? existingDraft?.permissionMode ?? 'default';
            const authoringDraft = existingDraft ? null : buildNewSessionAuthoringDraftFromResolvedInputs({
                executionTarget: { kind: 'machine', target: selectedTarget },
                directory,
                directoryKind: directoryIntent.kind,
                checkoutCreationDraft: null,
                prompt: '',
                displayText: '',
                agentTarget,
                transcriptStorage: null,
                profileId: props.seed.profileId ?? null,
                approvalProfileId: selection.approvalProfileId,
                environmentVariables: null,
                resumeSessionId: null,
                permissionMode,
                permissionModeUpdatedAt: now,
                modelSelection: null,
                capabilitySelection: null,
                connectedServices: null,
                terminal: null,
                windowsRemoteSessionLaunchMode: null,
                windowsRemoteSessionConsole: null,
                windowsTerminalWindowName: null,
                runtimeDescriptorV1: null,
                acpSessionModeId: null,
                sessionConfigOptionOverrides: null,
                automation: null,
            });
            const draft = existingDraft ?? buildSessionServerStartSpawnDraftV1FromAuthoringDraft({
                draft: authoringDraft!,
                permissionMode,
                configurationUpdatedAtMs: now,
            });
            // Only what the reader changed is written; every other recipe field is kept as authored.
            const changed = (field: keyof RecipeSelection) => !existingDraft || edited.has(field);
            const carriedTeamAccount = teamAccountGoesAlong ? teamAccount : null;
            const carriedTeamBindings = [...selection.teamCredentialBindings?.filter(({ slot }) => slot.kind === 'provider_model') ?? [],
                ...carriedTeamAccount?.teamCredentialBindings ?? []];
            return applySessionServerStartSpawnDraftEdits({
                draft,
                edits: {
                    executionTarget: selectedTarget,
                    agentTarget,
                    directory: directoryIntent,
                    permissionMode,
                    ...(changed('modelSelection') ? { modelSelection: selection.modelSelection ?? undefined } : {}),
                    ...(teamAccountGoesAlong ? { teamCredentialBindings: carriedTeamBindings.length ? carriedTeamBindings : undefined }
                        : changed('teamCredentialBindings') ? { teamCredentialBindings: selection.teamCredentialBindings } : {}),
                    ...(changed('profileId') ? { profileId: selection.profileId ?? undefined } : {}),
                    ...(changed('approvalProfileId') ? { approvalProfileId: selection.approvalProfileId } : {}),
                    ...(changed('acpSessionModeId') ? { agentModeId: selection.acpSessionModeId ?? undefined } : {}),
                    ...(changed('capabilitySelection') ? { capabilitySelection: selection.capabilitySelection ?? undefined } : {}),
                    ...(teamAccountGoesAlong || changed('connectedServices')
                        ? { connectedServices: carriedTeamAccount?.connectedServices ?? selection.connectedServices ?? undefined } : {}),
                    ...(changed('allowedTools') ? { allowedTools: selection.allowedTools } : {}),
                    ...(changed('unlistedTools') ? { unlistedTools: selection.unlistedTools } : {}),
                    ...(edited.has('sessionConfigOptionOverrides') ? {
                        sessionConfigOptionOverrides: selection.sessionConfigOptionOverrides,
                    } : {}),
                    organizationPlacement: organization.placement,
                } as SessionServerStartSpawnDraftEdits,
                configurationUpdatedAtMs: now,
            });
        } catch {
            setError(true);
            return null;
        }
    }, [canSubmit, directory, directoryIntent, edited, existingDraft, organization.placement, props, selectedTarget, selection, teamAccount, teamAccountGoesAlong]);
    // The candidate this draft names stays drawn even when its Machine is no longer a launch choice.
    const placementRows = useSessionPlacementCandidateRows(props.seed.candidates, directoryCandidateIndex < 0 ? undefined : directoryCandidateIndex);
    return { canSubmit, resolveDraft, selectedTarget, machineReady, machine, directory, directoryIntent,
        directoryEdited: directoryChoice !== undefined, changeDirectoryIntent,
        directoryCandidateIndex, setSelectedCandidateIndex, error, setError, facts, agentTargets,
        selection, changeFields, changeField, organization, folderMenuOpen, setFolderMenuOpen, folderOptions,
        retainedFolderId, folderResolved, folderChoosable, showFolder,
        placementRows };
}

export type SessionServerStartDraftRecipe = ReturnType<typeof useSessionServerStartDraftRecipe>;
