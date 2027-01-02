import { readBundledAssignmentEventName } from '../triggers/readOfflineTriggerEventName';
import { useWorkflowSwitch } from '../triggers/useWorkflowSwitch';
import { WorkflowAssignmentPiecePane, type WorkflowAssignmentPiece } from './WorkflowAssignmentPiecePane';
import { WorkflowAssignmentToday } from './WorkflowAssignmentToday';
import { bindWorkflowSessionAttentionResponse } from '../authoring/bindWorkflowSessionAttentionResponse';
import type { ActionApprovalRequestCreatedResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { WORKFLOW_AUTHORING_ACTION_ID } from '@happier-dev/protocol/actions/workflowAuthoringActionIds';
import { TELEMETRY_REGRESSIONS_SCHEDULE_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { useShallow } from 'zustand/react/shallow';
import { useSessionSelector } from '@/sync/domains/state/storage';
import { affectsSelectedWorkflowDefinition, ensureWorkflowLibraryDeletionObserver, shouldCheckWorkflowDefinitionRevisionOnPush } from '../library/workflowLibraryReads';
import * as React from 'react';
import {
    createWorkflowAuthoredOccurrenceLocatorV1,
    resolveWorkflowExecutionSeedTargetV1,
} from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import { readWorkflowEngineChoiceV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { showDocumentShareSheet } from '@/components/sharing/documents/showDocumentShareSheet';
import { createWorkflowSuiteDraft } from '@/sync/domains/workflows/workflowSuiteDraft';
import { createWorkflowDefinitionRoute, createWorkflowInvocationRoute, createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { createRepositoryWorkflowEditorRoute } from '@/sync/domains/workflows/workflowRepositoryEditorSeed';
import { Platform, ScrollView, View } from 'react-native';
import { useDestinationInstanceIdentity } from '@/components/appShell/workspace/destinationInstanceContext';
import { useNavigation, useOpenAppSection, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { randomUUID } from '@/platform/randomUUID';
import { ArtifactCreateOwnerField } from '@/components/artifacts/owner/ArtifactCreateOwnerField';
import { collectWorkflowTeamReferencesV1 } from '@happier-dev/protocol/artifacts/teamArtifactReferenceV1';
import { prepareTeamArtifactDraft } from '@/components/artifacts/owner/prepareTeamArtifactDraft';
import { showWorkflowCopyTo } from '@/components/workflows/actions/showWorkflowCopyTo';
import type { ArtifactTeamOwner } from '@/components/artifacts/owner/useArtifactOwnerChoices';
import { teamSharedKindPath } from '@/components/settings/teams/teamsRoutes';
import { teamAddressKey, type TeamAddress } from '@/sync/domains/teams/teamAddress';
import { WorkflowEventValueContext } from '../editor/WorkflowEventValueContext';
import { StyleSheet } from 'react-native-unistyles';

import { Modal } from '@/modal';
import { HappyError } from '@/utils/errors/errors';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { readDocumentFocusReturnTarget, type FocusReturnTarget } from '@/keyboard/focusReturn';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope, useActiveServerAccountScopeLifetime, useActiveMachineFacts, useSetting } from '@/sync/domains/state/storage';
import { areServerAccountScopesEqual, serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { t, tLoose } from '@/text';
import { getWorkflowContextChipDefinition } from '../workflowComposerControlPlacements';
import { projectWorkflowTestStepInputSeed, takeWorkflowReviewDirectory } from '../run/WorkflowReviewCompositionControl';
import { showAddTestToSuite } from '../suite/AddTestToSuiteSheet';
import { describeSuiteTestRefusal } from '../suite/suiteSizeRefusals';
import { showWorkflowRepositoryCopySheet } from '../library/WorkflowRepositoryCopySheet';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { useNavigationFocusReturn, type NavigationFocusReturnCapture } from '@/utils/navigation/useNavigationFocusReturn';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';

import type { WorkflowTestSelectionRequestV1 } from '@happier-dev/protocol/workflows/workflowTestSelectionV1';
import { matchesWorkflowAcceptedDefinitionV1 } from '@happier-dev/protocol/workflows/workflowValidationV1';
import type { TriggerTargetV1 } from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { readDeviceTimeZone } from '../triggers/sessionTriggerForm';
import { prepareWorkflowTriggerWhenAddition, projectWorkflowDraftIncompleteTriggers, removeWorkflowTriggerRow } from '../triggers/workflowTriggerStarts';
import type { WorkflowCompanionAddTrigger, WorkflowCompanionUndoTrigger } from '../events/WorkflowLiveEventsPane';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { WORKFLOW_STARTER_EXAMPLES_V1, type WorkflowStarterExampleSelection, type WorkflowStarterExampleV1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { getBuiltinWorkflowCatalogV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { bindWorkflowPullRequestReviewSourceEvent, prepareWorkflowPullRequestReviewEvent } from '../triggers/prepareWorkflowPullRequestReviewEvent';
import type { ArtifactCallerAccessV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { projectNativeJsonValueForTransport, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowProjectTargetV1, WorkflowTriggerProjectV1 } from '@happier-dev/protocol/workflows';
import { WorkflowDefinitionV1Schema, workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { listWorkflowBlockOrdinalsV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';
import { isWorkflowPoolProject, followWorkflowPlaceChoice, isWorkflowProjectTarget, readWorkflowAuthoringTarget, toWorkflowTriggerProject, withWorkflowRunDirectory, type WorkflowAuthoringTarget, type WorkflowPoolProject } from '@/sync/domains/workflows/workflowProjectTarget';
import { resolveWorkspaceTargetForSession } from '@/sync/domains/session/resolveWorkspaceTargetForSession';

import {
    deleteWorkflowDefinition,
    getWorkflowDefinition,
    isWorkflowDefinitionConflictError,
    readWorkflowDefinitionRevision,
} from '@/sync/domains/workflows/workflowDefinitionActions';
import {
    buildWorkflowDefinitionCandidate,
    firstBlockingWorkflowIssue,
    buildWorkflowEditorDraftFromDefinition,
    projectMountedWorkflowDraftDefinition,
    projectWorkflowRunInputFields,
    toWorkflowRunDefinition,
    validateWorkflowEditorDraft,
    readWorkflowApprovalProfileId,
} from '@/sync/domains/workflows/workflowAuthoring';
import { createWorkflowTriggerIncompleteSeed, EMPTY_WORKFLOW_TRIGGER_INCOMPLETE } from '../triggers/workflowTriggerStarts';
import { readWorkflowDefinitionDraftSeed, storeWorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import { useWorkflowEditorDraftSeed } from '@/sync/domains/workflows/workflowEditorDraftSeed';
import {
    createWorkflowEditorDraft,
    followLastWorkflowStep,
    selectWorkflowBlock,
    setWorkflowInspectorGroupExpanded,
    EMPTY_WORKFLOW_EDITOR_VIEW_STATE,
    type WorkflowEditorDraft,
    type WorkflowEditorViewState,
} from '@/sync/domains/workflows/workflowEditorDraft';
import type { WorkflowStarterSessionTarget } from '@happier-dev/protocol/workflows/builtins/examples';
import type { WorkflowSuiteTestRemoval } from '@/sync/domains/workflows/workflowSuiteTestGroups';
import { readSuiteTestInputs, undoWorkflowSuiteTest, type WorkflowSuiteTestUndoResult } from '@/sync/domains/workflows/workflowSuiteDraft';
import { refreshSuiteBrowserSizeExecution } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { applyWorkflowDefinitionEditsV1, countWorkflowStepsV1, findWorkflowBlock, restoreWorkflowBlock, setWorkflowDefaultField, setWorkflowStepExecutionField, walkWorkflowBlocks, type WorkflowBlockRemoval } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { WorkflowDraftEditInputV1Schema, WorkflowMountedDraftV1Schema, type WorkflowDraftEditInputV1, type WorkflowDraftMutationResultV1 } from '@happier-dev/protocol/actions/workflowAuthoringAction';
import type { WorkflowMountedDraftActions } from '@/sync/ops/actions/workflowAuthoringAction';
import { callWorkflowAction, type WorkflowActionCallerContext, type WorkflowActionOperation } from '@/sync/domains/workflows/callWorkflowAction';
import { resolveWorkflowStarter } from '@/sync/domains/workflows/resolveWorkflowStarter';
import { EMPTY_WORKFLOW_ANNOUNCEMENT_STATE, selectWorkflowAnnouncement } from '../accessibility/workflowAnnouncementSelection';
import { formatWorkflowAnnouncement } from '../accessibility/useWorkflowAnnouncements';
import { useWorkflowRunNowController } from '../run/useWorkflowRunNowController';
import { WorkflowStartRefusal } from '../run/WorkflowStartRefusal';
import { workflowBlockReferenceLabel, workflowStepNamesPreview } from '@/sync/domains/workflows/workflowBlockLabel';
import { readPrivateWorkflowShareConnections } from '@/sync/domains/workflows/workflowShareConnections';
import { getProviderCatalogSnapshot } from '@/sync/store/settings/providerCatalogSnapshot';
import {
    resolveAdmittedWorkflowExecutionTarget,
    resolveWorkflowRunAsTargets,
    type WorkflowRunAsTargetKind,
} from '../run/workflowRunAsTargets';
import { useWorkflowDetachedRunSupport } from '../run/useWorkflowDetachedRunSupport';
import { takeWorkflowRunPress } from '../run/workflowRunPress';
import { resolveUnrememberedWorkflowProject, resolveWorkflowProjectTargetOnMachine } from './resolveContextualWorkflowTarget';
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1, isSuccessfulDeploymentReceiptEventV1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { formatWorkflowIssueText } from '../editor/workflowIssueText';
import { enrollWorkflowNativeTriggers, isPendingWorkflowNativeTrigger } from '../triggers/prepareWorkflowNativeTrigger';
import { readWorkflowReviewedRunSeed } from '@/sync/domains/workflows/workflowReviewedRunSeed';
import { readWorkflowDebugRunSeed, type WorkflowDebugOccurrence } from '@/sync/domains/workflows/workflowDebugRunSeed';
import { deriveWorkflowPlanRunId, readWorkflowPlanResult, startWorkflowPlanReview } from '@/sync/domains/workflows/workflowPlanReview';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { WORKFLOW_TRIGGER_PROJECT_REQUIRED, WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { Switch } from '@/components/ui/forms/Switch';
import { readNewSessionAutomationHandoffSeed } from '@/sync/domains/workflows/newSessionAutomationHandoffSeed';
import { readTriggerWorkflowSeed, retargetTriggerToWorkflow } from '../triggers/triggerWorkflowSeed';
import {
    useWorkflowRunComposerModal,
    type WorkflowRunComposerModalProps,
} from '../run/useWorkflowRunComposerModal';
import { useDeviceType } from '@/utils/platform/responsive';
import { environmentTriggerKind, readEnvironmentScheduleAuthoring } from '../triggers/environmentScheduleAuthoring';
import { Text } from '@/components/ui/text/Text';
import { useWorkflowOriginFact } from '../editor/useWorkflowOriginFact';
import { projectWorkflowCaptureMetadata } from '@/sync/domains/workflows/workflowCaptureMetadata';
import { resolveDefaultWorkflowEditorView, WorkflowEditorBody, type WorkflowEditorBodyProps, type WorkflowEditorCommands, type WorkflowEditorView } from './WorkflowEditorBody';
import { WorkflowDefaultEngineControls } from '../editor/WorkflowDefaultEngineControls';
import { useWorkflowAuthoringFacts, useWorkflowAuthoringHost } from './useWorkflowAuthoringHost';
import { useWorkflowDraftComparison, type WorkflowSaveConflict, type WorkflowSaveStatusState } from '../editor/WorkflowSaveStatus';
import type { PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { WorkflowMissingDefinitionState } from './WorkflowMissingDefinitionState';
import { WorkflowEditorCurrentContext, type WorkflowEditorAgentEdit } from './WorkflowEditorCurrentContext';
import { WorkflowExamplesSection } from '../library/WorkflowExamplesSection';
import { readWorkflowFolderWatchProject } from '../events/workflowFolderEventFacts';
import { WorkflowTriggerSection } from '../triggers/WorkflowTriggerSection';
import { useWorkflowTriggerEditing, type WorkflowTriggerSaveFailure } from '../triggers/useWorkflowTriggerEditing';
import { useWorkflowApprovalStarts } from '../triggers/useWorkflowApprovalStarts';
import { editWorkflowTriggerDraft, EMPTY_WORKFLOW_TRIGGER_DRAFT, isWorkflowTriggerDraftDirty, moveWorkflowTriggersWithWhere, projectWorkflowTriggerEvents, projectWorkflowTriggerRows, rebindWorkflowTriggerEventValues, readWorkflowTriggerAddPlacement, readWorkflowTriggerDispatch, WorkflowTriggerSnapshotRestoreError, type WorkflowTriggerSetContextDraft } from '../triggers/workflowTriggerDraft';
import { formatTriggerResultDecides } from '../triggers/formatTriggerSummary';
import { useWorkflowEditorHistory, useWorkflowEditorHistoryLabels, workflowEditorSnapshotsEqual } from '../editor/useWorkflowEditorHistory';
import { useWorkflowDebugOccurrence } from '../editor/stepIo/useWorkflowDebugOccurrence';
import { WorkflowDebugRunBar, type WorkflowDebugRerun } from '../editor/stepIo/WorkflowDebugRunBar';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { createWorkflowEditorReadable, useWorkflowEditorSelector, type WorkflowEditorDraftStore } from '../editor/workflowEditorDraftStore';
import type { PendingWorkflowDefinitionUpdate } from '../editor/saveWorkflowEditorDefinition';
import { reviewTestFirstSave } from '../editor/reviewTestFirstSave';
import { sameWorkflowDefinitionAuthoringContentV1 } from '@happier-dev/protocol/workflows/workflowAuthoringEqualityV1';
import { parseMountedWorkflowDraftMutation, saveMountedWorkflowDraft, saveWorkflowEditorDefinition, type PendingWorkflowDefinitionCreate, type WorkflowEditorSavedRevision } from '../editor/saveWorkflowEditorDefinition';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { useServerMachineRemoved } from '@/sync/domains/machines/useServerMachineRemoved';
import { useWorkflowPlace } from '../editor/WorkflowProjectTargetControl';
import { createExecutionRunStartContentChip } from '@/components/sessions/runs/launcher/executionRunStartChips';
import { useActionFieldOptionsForMachine } from '@/components/sessions/actions/useSessionActionFieldOptions';
import { describeRegistrySourceFailure } from '@/registries/describeRegistrySourceStatus';
import { readWorkflowActionFieldRequests } from '@/components/workflows/presentation/workflowActionFieldRequests';
import { formatWorkflowProblemMessage, formatWorkflowSaveFieldIssues, readWorkflowSaveIssues, resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { localizeWorkflowBuiltinDefinition } from '../presentation/workflowBuiltinInputPresentation';
import { useWorkflowRunsStartingComputer } from '@/components/workflows/presentation/useWorkflowRunsStartingComputer';
import { exportWorkflowDocumentViaAction } from '@/sync/domains/workflows/workflowInterchange';
import {
    pickWorkflowDocumentText,
} from '@/sync/domains/workflows/workflowDocumentFile';
import { confirmWorkflowDocumentExport } from '../actions/confirmWorkflowDocumentExport';
import { readWorkflowDocumentClipboard, reviewImportedWorkflowDocument, useCopyWorkflowDocument, workflowClipboardMenuActions } from '../editor/workflowEditorInterchange';
import { takeWorkflowImportLink } from '../preview/workflowImportLink';
import { useUnsavedDraftNavigationGuard } from '@/utils/navigation/useUnsavedDraftNavigationGuard';
import { readWorkflowAgentRevision, type WorkflowAgentRevision } from '@/sync/domains/workflows/workflowAgentRevision';
import { useWorkflowAgentAuthoring, workflowSideChatRecord } from '../authoring/useWorkflowAgentAuthoring';
import { SIDE_CHAT_RECORD_MISMATCH } from '@/components/appShell/currentUiContext/sideChatCurrentUiRoute';
import { openSideChatFromUi, presentSideChatOpenResult } from '@/components/sessions/sideChat/openSideChatFromUi';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { useSideChat, useSideChatForRecord } from '@/components/sessions/sideChat/SideChatProvider';
import { isSideChatOpenPresented } from '@/components/sessions/sideChat/sideChatPresentation';
import { useDetailsPaneAvailable } from '@/components/appShell/panes/details/detailsPaneAvailability';
import { useWorkflowAgentRevision } from '../authoring/useWorkflowAgentRevision';
import type { WorkflowTestStepRequest, WorkflowTestStepSource } from '../editor/stepIo/WorkflowStepIoOverlay';
import { draftForWorkflowTestStep, projectWorkflowTestStepCut, workflowEditorBlockIdForRunOccurrence, workflowEditorCallingBlockIdForRunOccurrence } from '../editor/stepIo/workflowStepOccurrence';
import { buildWorkflowAgentAuthoringSeed } from '@/sync/domains/workflows/workflowAgentAuthoringSeed';
import { glassSurfaceBackgroundColor } from '@/components/ui/glass/glassSurfacePaint';
import { useMachineListForServer } from '@/sync/domains/state/storage';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useWorkflowEditorAccountMemory } from './useWorkflowEditorAccountMemory';
import { hasMissingRecoveredActionInputs, restoreDeviceDraftActionInputs, useWorkflowDeviceDraft, type WorkflowDeviceDraft, type WorkflowEditorSnapshot } from './useWorkflowDeviceDraft';
import { WorkflowAccountLifetimeProvider } from '../workflowAccountScope';
import { useEntityComposerMention } from '@/components/ui/treeDragDrop/useEntityComposerMention';
import { applyStoreCopyWorkflowUpdate, checkStoreCopyUpdate, readStoreCopyWorkflowVersion, updateStoreCopyStatusForSavedWorkflow, type StoreCopyUpdateCheckResult } from '@/components/store/community/storeCopyUpdate';

const styles = StyleSheet.create((theme) => ({
    debugNotice: { gap: theme.space.s8 },
    // The page's paper, as the editor body paints it (its loading and missing states included).
    root: {
        flex: 1,
        backgroundColor: glassSurfaceBackgroundColor(theme.colors.surface.base, 'content', true),
    },
}));

/**
 * Route host for the neutral workflow editor.
 *
 * It owns draft identity, hydration, Account currentness and the two explicit
 * effects — Run now and Save workflow. Save writes the Account Artifact, then
 * this Account's trigger delta through `workflow.trigger.*` (04 §5.4); Run now
 * freezes the displayed draft through run admission without saving it. Neither
 * is a mode of the other.
 */

/**
 * What a saved-row entry asked for besides opening the definition.
 *
 * Edit, Run now and Schedule are three intents over one editor, not one route:
 * a saved definition carries no reviewed Machine or page-level **Run as**
 * choice, so the collection cannot admit a Run by itself; Schedule reveals the
 * editor's Runs automatically section.
 * It opens the exact Artifact revision here and names the intent; this host
 * then presses its own canonical action once that revision is hydrated.
 */
export type WorkflowSavedEntryIntent = 'run' | 'schedule';

export type WorkflowEditorSource =
    | Readonly<{
        kind: 'new';
        /** An empty suite of tests instead of a Workflow with its first step. */
        purpose?: 'suite';
        teamCreation?: TeamAddress;
        /** A public, read-only catalog selection; Save is the only persistence effect. */
        exampleKey?: string;
        builtinId?: string;
        requestImport?: boolean;
        /** With `requestImport`: the document is in this page's own address instead of a file. */
        importFromLink?: boolean;
        /**
         * Opaque handle to an accepted definition a person chose to review as a
         * new Run after in-place recovery proved impossible. It seeds the draft
         * and its placement; nothing is admitted until Run now is pressed.
         */
        reviewedRunSeedId?: string;
        /**
         * Opaque handle to New Session's composed prompt ("Make this prompt a workflow…", 04 §5.5):
         * it seeds the draft, its placement and the first step's exact composer document. Nothing is
         * written until Save; the editor opens on Runs automatically.
         */
        newSessionDraftSeedId?: string;
        /**
         * Opaque handle to a trigger's own steps opened through Save as workflow (F1): the draft, and
         * the trigger its first Save points at the new workflow.
         */
        triggerWorkflowSeedId?: string;
        /** An unsaved portable copy; the handle carries no Artifact authority. */
        definitionDraftSeedId?: string;
    }>
    | Readonly<{
        kind: 'saved';
        definitionId: string;
        /**
         * What the opening surface asked for once this revision is reviewed.
         * Omitted means Edit: open the definition and change nothing.
         */
        intent?: WorkflowSavedEntryIntent;
        agentRevision?: WorkflowAgentRevision;
        agentRevisionSeedId?: string;
        /** Opaque handle to a failed Run's step opened with "Debug in editor" (`workflowDebugRunSeed`). */
        debugRunSeedId?: string;
    }>;

type SavedRevision = Pick<Awaited<ReturnType<typeof getWorkflowDefinition>>, 'definitionId' | 'revision' | 'metadata' | 'definition' | 'savedBy' | 'savedAt'>;
type StoreCopyComparison = NonNullable<Parameters<typeof useWorkflowDraftComparison>[0]['comparison']> & Readonly<{
    localRevision: SavedRevision['revision'];
    latestVersion: string;
    refreshedAfterConflict?: true;
}>;

async function readStoreCopyComparison(
    saved: SavedRevision,
    draftId: string,
    latestVersion: string,
    recipient: ServerAccountScopeLifetime,
): Promise<StoreCopyComparison> {
    const upstream = await readStoreCopyWorkflowVersion({ definitionId: saved.definitionId, latestVersion, recipient });
    return {
        basis: 'storeCopy', latestVersion, localRevision: saved.revision, bundle: upstream.comparison,
        localDraft: buildWorkflowEditorDraftFromDefinition({ draftId, name: saved.metadata.title, definition: saved.definition }),
        localDescription: saved.metadata.description ?? '',
        currentDraft: buildWorkflowEditorDraftFromDefinition({ draftId, name: upstream.title, definition: upstream.definition }),
        currentDescription: upstream.description, currentRevision: null,
    };
}

function isWorkflowRevisionBehind(revision: SavedRevision['revision'], known: SavedRevision['revision']): boolean {
    return revision.headerVersion < known.headerVersion || revision.bodyVersion < known.bodyVersion;
}

const NO_WORKFLOW_INPUTS: WorkflowEditorDraft['inputs'] = [];
/** One empty identity, so clearing highlights that are already clear does not re-render the editor. */
const NO_HIGHLIGHTED_BLOCKS: readonly string[] = [];
const identityDraft = <T,>(value: T): T => value;
const readDefaultConversation = (value: WorkflowEditorDraft | null) => value?.defaults.conversation;
const readHasDraft = (value: WorkflowEditorDraft | null) => value !== null;
const readTriggerInputs = (value: WorkflowEditorDraft | null) => value?.inputs ?? NO_WORKFLOW_INPUTS;

function WorkflowRunReviewEngineControls({ project, serverId, ...controls }: Omit<
    React.ComponentProps<typeof WorkflowDefaultEngineControls>, 'facts'
> & Readonly<{ project: WorkflowTriggerProjectV1 | WorkflowPoolProject | null; serverId: string | null }>) {
    const placement = project?.sessionPlacement;
    const facts = useWorkflowAuthoringFacts({
        machineId: project?.machineId ?? null,
        serverId,
        directory: project?.directory ?? null,
        presetId: placement?.kind === 'preset' ? placement.presetId : null,
    });
    return <WorkflowDefaultEngineControls {...controls} facts={facts} />;
}

function sameOwnPropsExcept(
    left: Readonly<Record<string, unknown>>,
    right: Readonly<Record<string, unknown>>,
    excludedKey: string,
): boolean {
    let leftCount = 0;
    for (const key in left) {
        if (!Object.hasOwn(left, key) || key === excludedKey) continue;
        leftCount += 1;
        if (!Object.hasOwn(right, key) || !Object.is(left[key], right[key])) return false;
    }
    let rightCount = 0;
    for (const key in right) {
        if (Object.hasOwn(right, key) && key !== excludedKey) rightCount += 1;
    }
    return leftCount === rightCount;
}

function stepMatchesBaselineByFastShallow(
    candidate: WorkflowEditorDraft['blocks'][number],
    baseline: WorkflowEditorDraft['blocks'][number],
): boolean {
    if (candidate === baseline) return true;
    if (candidate.kind !== 'step' || baseline.kind !== 'step') return false;
    return candidate.document.text === baseline.document.text
        && candidate.document.references === baseline.document.references
        && candidate.document.attachments === baseline.document.attachments
        && sameOwnPropsExcept(
            candidate as Readonly<Record<string, unknown>>,
            baseline as Readonly<Record<string, unknown>>,
            'document',
        );
}

/** Only the set's Roles controls subscribe to step edits; the trigger menu keeps its inputs. */
const WorkflowEditorTriggerSection = React.memo(function WorkflowEditorTriggerSection(props: React.ComponentProps<typeof WorkflowTriggerSection> & Readonly<{
    draftStore: WorkflowEditorDraftStore;
}>) {
    const { draftStore, ...section } = props;
    return <WorkflowTriggerSection {...section} definitionSource={draftStore} />;
});
/** While the Run review is closed it keeps the draft it last showed. */
const keepShownDraft = (): boolean => true;
/** Equal content keeps the previous value (and identity). */
const sameRetainedValue = <T,>(left: T, right: T): boolean => retainDeep(left, right) === left;

/**
 * The stable semantic identity of an editor source.
 *
 * Route hosts build `source` inline, so its object identity changes on every
 * render and can never decide whether this is the same logical draft. Keying on
 * kind plus the ids that actually select content is what lets a rerender keep
 * the prompt text, caret, steps, scroll position and dirty state, while a
 * genuinely different source still initializes from scratch.
 *
 * New-entry intents are distinct sources when they select different reviewed
 * bytes or ask to replace the draft through Import. The current reviewed seed
 * is retained as source-local state after its committed temp-store intake.
 */
function workflowEditorSourceKey(source: WorkflowEditorSource): string {
    switch (source.kind) {
        case 'new':
            return [
                'new',
                source.reviewedRunSeedId ?? '',
                source.newSessionDraftSeedId ?? '',
                source.triggerWorkflowSeedId ?? '',
                source.definitionDraftSeedId ?? '',
                source.exampleKey ?? '',
                source.builtinId ?? '',
                source.requestImport === true ? 'import' : 'author',
                ...(source.purpose === undefined ? [] : [source.purpose]),
                ...(source.teamCreation ? [teamAddressKey(source.teamCreation)] : []),
            ].join('\u0000');
        case 'saved':
            return `saved\u0000${source.definitionId}\u0000${source.agentRevisionSeedId ?? ''}`;
    }
}

export function WorkflowEditorHostScreen(props: Readonly<{ source: WorkflowEditorSource; accountLifetime?: ServerAccountScopeLifetime | null }>): React.ReactElement {
    // The Workflow editor owns definition hydration and draft custody. The
    // embedded New Session composer admits its own repository address.
    const { source } = props;
    const starterKey = source.kind === 'new' && source.definitionDraftSeedId === undefined ? source.exampleKey : undefined;
    const starter = starterKey === undefined ? undefined : WORKFLOW_STARTER_EXAMPLES_V1.find(entry => entry.key === starterKey);
    return <WorkflowAccountLifetimeProvider value={props.accountLifetime}>
        {starter === undefined ? <WorkflowEditorHostScreenReady {...props} />
            : <WorkflowStarterRoute key={starter.key} {...props} starter={starter} />}
    </WorkflowAccountLifetimeProvider>;
}

function WorkflowStarterRoute(props: React.ComponentProps<typeof WorkflowEditorHostScreenReady> & Readonly<{
    starter: WorkflowStarterExampleV1;
}>) {
    const focusedLifetime = useActiveServerAccountScopeLifetime();
    const accountLifetime = props.accountLifetime === undefined ? focusedLifetime : props.accountLifetime;
    // The starter is resolved once per verified Account, not per credential lifetime: a same-Account
    // recheck withdraws the lifetime but keeps the mounted draft, and only another Account resolves again.
    const scopeKey = accountLifetime ? serverAccountScopeKeySuffix(accountLifetime.scope) : null;
    const [resolved, setResolved] = React.useState<Readonly<{
        scopeKey: string | null;
        result: Awaited<ReturnType<typeof resolveWorkflowStarter>> | null;
        error?: unknown;
    }> | null>(null);
    const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
    const key = props.starter.key;
    const resolvedRef = React.useRef(resolved);
    resolvedRef.current = resolved;
    React.useEffect(() => {
        if (accountLifetime?.isCurrent() === false) return;
        if (resolvedRef.current?.scopeKey === scopeKey && resolvedRef.current.result !== null) return;
        const controller = new AbortController();
        void resolveWorkflowStarter({ key, timezone: readDeviceTimeZone(), accountLifetime, signal: controller.signal }).then(result => {
            if (!controller.signal.aborted) setResolved({ scopeKey, result });
        }, error => {
            if (!controller.signal.aborted) setResolved({ scopeKey, result: null, error });
        });
        return () => controller.abort();
    }, [key, accountLifetime, attempt, scopeKey]);
    const current = resolved?.scopeKey === scopeKey ? resolved : null;
    if (current === null) return <SurfaceStateCard testID="workflow-editor-loading" kind="loading"
        title={t('workflows.editor.loadingTitle')} accessibilitySemantics="status" />;
    if (current.result === null) {
        const problem = resolveWorkflowProblemPresentation(current.error);
        return <SurfaceStateCard replacesContent testID="workflow-editor-error" kind="error" title={problem.title} reason={problem.message}
            action={problem.repairLabel === null ? undefined : { label: problem.repairLabel, onPress: () => { setResolved(null); retry(); } }}
            accessibilitySemantics={problem.accessibilitySemantics} />;
    }
    if (current.result.status === 'requires_session') return <ScrollView style={styles.root}>
        <SurfaceStateCard testID="workflow-editor-starter-context" kind="empty" title={t('workflows.examples.chooseSession')}
            reason={tLoose(props.starter.descriptionKey)} accessibilitySemantics="status" />
        <WorkflowExamplesSection />
    </ScrollView>;
    return <WorkflowEditorHostScreenReady source={props.source} accountLifetime={props.accountLifetime} starterExample={current.result.example} />;
}

const WORKFLOW_IMPORT_DRAFT_ID_PREFIX = 'workflow-import:';

function WorkflowEditorHostScreenReady(props: Readonly<{
    source: WorkflowEditorSource;
    accountLifetime?: ServerAccountScopeLifetime | null;
    starterExample?: WorkflowStarterExampleSelection;
}>): React.ReactElement {
    const mountedRef = useMountedRef();
    const router = useRouter();
    const navigateWithFocusReturn = useNavigationFocusReturn();
    const runFocusReturnRef = React.useRef<NavigationFocusReturnCapture | null>(null);
    const openSection = useOpenAppSection();
    const destinationInstance = useDestinationInstanceIdentity();
    const destinationInstanceKey = destinationInstance?.tabId ?? null;
    const nativeEditorRoute = Platform.OS !== 'web' && destinationInstanceKey === null;
    const navigation = useNavigation();
    // A retained editor tab behind another tab parks its Machine inventory and reads the current one when shown.
    const presented = useLayoutPresentationActive();
    const focusedMachines = useActiveMachineFacts(props.accountLifetime === undefined, presented);
    const focusedAccountScope = useActiveServerAccountScope();
    const focusedAccountLifetime = useActiveServerAccountScopeLifetime();
    const accountLifetime = props.accountLifetime === undefined ? focusedAccountLifetime : props.accountLifetime;
    const workflowRunDetailActions = React.useMemo(() => createWorkflowRunDetailActions({ accountLifetime }), [accountLifetime]);
    const activeAccountScope = accountLifetime?.scope ?? null;
    const mention = useEntityComposerMention();
    const addressedMachines = useMachineListForServer(activeAccountScope?.serverId ?? '', props.accountLifetime !== undefined, presented);
    const machines = props.accountLifetime === undefined ? focusedMachines : addressedMachines ?? [];
    const accountScopeKey = activeAccountScope === null
        ? null
        : serverAccountScopeKeySuffix(activeAccountScope);
    const routeSourceKey = workflowEditorSourceKey(props.source);
    const unsavedSourceKey = JSON.stringify([routeSourceKey, destinationInstanceKey]);
    const sourceScopeKey = JSON.stringify([unsavedSourceKey, accountScopeKey]);
    const [sourceOverride, setSourceOverride] = React.useState<Readonly<{
        key: string;
        source: Extract<WorkflowEditorSource, { kind: 'new' }>;
    }> | null>(null);
    const activeSourceOverride = sourceOverride?.key === sourceScopeKey ? sourceOverride.source : null;
    if (sourceOverride !== null && activeSourceOverride === null) setSourceOverride(null);
    const isInPlaceImport = activeSourceOverride?.definitionDraftSeedId !== undefined;
    const source = activeSourceOverride ?? props.source;
    const newSource = source.kind === 'new' ? source : null;
    const authoringRouteKey = workflowEditorSourceKey(source);
    const agentSeedId = props.source.kind === 'saved' ? props.source.agentRevisionSeedId ?? null : null;
    const [agentSeedState, setAgentSeedState] = React.useState(() => ({
        id: agentSeedId, seed: agentSeedId === null ? null : readWorkflowAgentRevision(agentSeedId),
        lifetime: accountLifetime,
    }));
    if (agentSeedState.id !== agentSeedId) {
        setAgentSeedState({ id: agentSeedId, seed: agentSeedId === null ? null : readWorkflowAgentRevision(agentSeedId),
            lifetime: accountLifetime });
    }
    const agentSeed = agentSeedState.id === agentSeedId && agentSeedState.seed?.lifetime?.isCurrent()
        ? agentSeedState.seed : null;
    React.useEffect(() => {
        const lifetime = agentSeedState.seed?.lifetime;
        if (!lifetime) return;
        const subscription = lifetime.onRetire(() => setAgentSeedState((current) => ({ ...current, seed: null })));
        return () => subscription.dispose();
    }, [agentSeedState.seed]);
    const [highlightedBlockIds, setHighlightedBlockIds] = React.useState<readonly string[]>(NO_HIGHLIGHTED_BLOCKS);
    const [savedByAgent, setSavedByAgent] = React.useState(false);
    const [agentEdit, setAgentEdit] = React.useState<WorkflowEditorAgentEdit | null>(null);
    const observedAgentRevisionRef = React.useRef<string | null>(null);

    const reviewedRunSeedId = newSource?.reviewedRunSeedId ?? null;
    // Render can be replayed before commit. Read non-destructively and retain
    // only the seed for this logical source; the committed editor consumes it.
    const reviewedRunSeedState = useWorkflowEditorDraftSeed(reviewedRunSeedId, readWorkflowReviewedRunSeed, props.accountLifetime);
    const reviewedRunSeed = reviewedRunSeedState.seed;
    /**
     * A private seed belongs to the exact server and Account that opened it.
     *
     * A reviewed Run copy and a captured Session both arrive as already-decrypted
     * Account-private bytes held in memory, not as an id another Account could
     * re-open. Re-initialization is keyed on the Account, so without this the
     * Account-only change re-adopted those same bytes and stamped them with the
     * new scope — presenting, and offering to save, one Account's private
     * workflow as another's. There is nothing to re-read, so the honest outcome
     * is to withdraw the seed and say so.
     */
    // All unsaved handoffs are render-safe and retained only for their original
    // Account lifetime; the committed editor consumes their route handles.
    const newSessionSeedState = useWorkflowEditorDraftSeed(newSource?.newSessionDraftSeedId ?? null, readNewSessionAutomationHandoffSeed, props.accountLifetime);
    const triggerSeedState = useWorkflowEditorDraftSeed(newSource?.triggerWorkflowSeedId ?? null, readTriggerWorkflowSeed, props.accountLifetime);
    const definitionDraftSeedState = useWorkflowEditorDraftSeed(newSource?.definitionDraftSeedId ?? null, readWorkflowDefinitionDraftSeed, props.accountLifetime);
    const { seed: newSessionSeed } = newSessionSeedState;
    const { seed: triggerSeed } = triggerSeedState;
    const { seed: definitionDraftSeed } = definitionDraftSeedState;
    const onStoreCopySaved = definitionDraftSeed?.onStoreCopySaved;
    const onPlanDraftChange = definitionDraftSeed?.onPlanDraftChange;
    const privateSeeds = [reviewedRunSeedState, definitionDraftSeedState, newSessionSeedState, triggerSeedState];
    const [saved, setSaved] = React.useState<SavedRevision | null>(null);
    const sourceDefinitionId = props.source.kind === 'saved' ? props.source.definitionId : null;
    const privateSeedWithdrawn = privateSeeds.some(({ retired }) => retired);
    const initializationKey = `${authoringRouteKey}\u0000${accountScopeKey ?? ''}\u0000${privateSeedWithdrawn ? 'withdrawn' : ''}`;
    const [initializedKey, setInitializedKey] = React.useState(initializationKey);
    // Save and Copy acknowledge the current definition before any route change.
    const editableDefinitionId = initializedKey === initializationKey
        ? saved?.definitionId ?? sourceDefinitionId : sourceDefinitionId;
    const routeSavedSourceIsCurrent = props.source.kind === 'saved' && props.source.definitionId === editableDefinitionId;
    // "Debug in editor": a failed Run's step, only ever for the saved workflow that Run came from.
    const debugRunSeedState = useWorkflowEditorDraftSeed(props.source.kind === 'saved' ? props.source.debugRunSeedId ?? null : null,
        readWorkflowDebugRunSeed, props.accountLifetime);
    const debugRunSeed = routeSavedSourceIsCurrent && debugRunSeedState.seed?.definitionId === sourceDefinitionId
        ? debugRunSeedState.seed : null;
    const [debugOccurrence, setDebugOccurrence] = useWorkflowDebugOccurrence(debugRunSeed);
    const debugRun = React.useMemo(() => debugRunSeed === null || debugOccurrence === null ? null
        : { runId: debugRunSeed.sourceRunId, fromOccurrencePath: debugOccurrence.fromOccurrencePath,
            sourceAttemptId: debugOccurrence.sourceAttemptId }, [debugOccurrence, debugRunSeed]);
    const locateDebugOccurrence = React.useMemo(() => debugRunSeed === null ? null
        : createWorkflowAuthoredOccurrenceLocatorV1(debugRunSeed.sourceStructure.definition, debugRunSeed.sourceStructure.frozenChildren),
    [debugRunSeed]);
    const debugReplayEligible = locateDebugOccurrence !== null && debugOccurrence !== null
        && resolveWorkflowExecutionSeedTargetV1(locateDebugOccurrence, debugOccurrence.fromOccurrencePath, 'replay') !== undefined;
    const debugChildSource = debugOccurrence === debugRunSeed ? debugRunSeed?.childSourceRef : undefined;
    const rerunFromHere = useWorkflowRunNowController(accountLifetime, debugRunSeed === null ? undefined : `rerun:${debugRunSeed.sourceRunId}`);

    const deviceDraft = useWorkflowDeviceDraft(accountLifetime,
        editableDefinitionId === null ? unsavedSourceKey : `saved:${editableDefinitionId}`);
    const recoveredReviewTestCheckBlockIds = deviceDraft.recovered?.reviewTestCheckBlockIds;
    const reviewTestTrial = React.useMemo(() => definitionDraftSeed?.reviewTestTrial
        ?? (recoveredReviewTestCheckBlockIds === undefined ? undefined : {
            failedCheckBlockIds: recoveredReviewTestCheckBlockIds, provenDefinition: null,
        }), [definitionDraftSeed?.reviewTestTrial, recoveredReviewTestCheckBlockIds]);
    const deviceDraftBasisRef = React.useRef<Readonly<{ key: string | null; draft: WorkflowDeviceDraft }> | null>(null);
    const [handledRecoveryKey, setHandledRecoveryKey] = React.useState<string | null>(null);
    const [warnPrivateRecovery, setWarnPrivateRecovery] = React.useState(false);
    const [triggerRecoveryIssue, setTriggerRecoveryIssue] = React.useState<'pending' | 'changed' | 'restore_failed' | null>(null);
    const persistDeviceDraft = deviceDraft.write;
    const deviceDraftKey = deviceDraft.key;
    const moveDeviceDraft = deviceDraft.moveTo;
    // A Save in flight clears the draft under the key its definition has by then (its saved identity after a create).
    const clearDeviceDraft = useEventCallback(() => {
        deviceDraftBasisRef.current = null;
        setWarnPrivateRecovery(false);
        setTriggerRecoveryIssue(null);
        return persistDeviceDraft(null);
    });

    const privateDraftSeedUnavailable = privateSeeds.some(({ id, seed }) => id !== null && seed === null);
    const catalogExample = activeSourceOverride === null ? props.starterExample : undefined;
    const builtinSeed = catalogExample !== undefined || newSource?.builtinId === undefined ? undefined
        : getBuiltinWorkflowCatalogV1().find((entry) => entry.id === newSource.builtinId);
    const catalogSeed = catalogExample ?? builtinSeed;

    // The device snapshot preserves an import's document identity across reopen.
    const recoveredDraftId = deviceDraft.recovered?.snapshot.draft.draftId;
    const importedDraft = isInPlaceImport ? definitionDraftSeed?.draft : undefined;
    const runSourceKey = importedDraft?.draftId
        ?? (recoveredDraftId?.startsWith(WORKFLOW_IMPORT_DRAFT_ID_PREFIX) ? recoveredDraftId : undefined);
    const runNow = useWorkflowRunNowController(accountLifetime, source.kind === 'saved' || destinationInstanceKey !== null
        ? `editor:${destinationInstanceKey ?? ''}:${source.kind === 'saved' ? routeSourceKey : runSourceKey ?? routeSourceKey}` : runSourceKey);
    // The trigger still to point at this workflow once it is saved; cleared when that write lands.
    const pendingRetargetRef = React.useRef(triggerSeed?.retarget ?? null);
    const [retargetFailed, setRetargetFailed] = React.useState(false);
    const createDraftForSource = (
        seed: typeof reviewedRunSeed,
    ): WorkflowEditorDraft | null => (
        privateDraftSeedUnavailable ? null : seed !== null
            ? buildWorkflowEditorDraftFromDefinition({
                draftId: randomUUID(),
                name: seed.name,
                definition: seed.definition,
                ...projectWorkflowCaptureMetadata(seed),
            })
            : definitionDraftSeed !== null
                ? definitionDraftSeed.draft ?? (definitionDraftSeed.definition === undefined
                    ? createWorkflowEditorDraft({ draftId: randomUUID(), name: definitionDraftSeed.name, blocks: [] })
                    : buildWorkflowEditorDraftFromDefinition({ ...definitionDraftSeed, draftId: definitionDraftSeed.draftId ?? randomUUID(),
                        definition: definitionDraftSeed.definition }))
            : newSessionSeed !== null
                ? newSessionSeed.draft
                : triggerSeed !== null
                    ? buildWorkflowEditorDraftFromDefinition({ draftId: randomUUID(), name: '', definition: triggerSeed.definition })
                    : catalogSeed !== undefined
                        ? buildWorkflowEditorDraftFromDefinition({
                            draftId: randomUUID(),
                            name: tLoose(catalogSeed.titleKey),
                            definition: builtinSeed === undefined ? catalogSeed.definition
                                : localizeWorkflowBuiltinDefinition(builtinSeed.id, builtinSeed.definition),
                        })
                        : newSource?.purpose === 'suite' ? createWorkflowSuiteDraft(randomUUID())
                        : createWorkflowEditorDraft({ draftId: randomUUID() })
    );

    /**
     * The draft lives in a store this editor owns, not in its React state: a keystroke re-renders
     * only the fields that read the changed slice (the body's regions and controls), never this
     * whole screen. Readers here subscribe to the facts they decide on; handlers read it when called.
     */
    const [draftStore] = React.useState(() => createWorkflowEditorReadable<WorkflowEditorDraft | null>(
        source.kind === 'saved' ? null : createDraftForSource(reviewedRunSeed),
    ));
    /** The accepted snapshot every Save, Action and history entry reads; its draft follows the store. */
    const snapshotRef = React.useRef<WorkflowEditorSnapshot | null>(null);
    const writeDraft = (next: WorkflowEditorDraft | null, write: (value: WorkflowEditorDraft | null) => void) => {
        write(next);
        const current = snapshotRef.current;
        if (next !== null && current !== null && current.draft !== next) snapshotRef.current = { ...current, draft: next };
    };
    const setDraft = (next: WorkflowEditorDraft | null) => writeDraft(next, draftStore.set);
    // Readers re-render with this screen's own render, so a write made while rendering is announced at commit.
    const stageDraftDuringRender = (next: WorkflowEditorDraft | null) => writeDraft(next, draftStore.stage);
    React.useLayoutEffect(() => { draftStore.publish(); });
    const draftId = useWorkflowEditorSelector(draftStore, (value) => value?.draftId ?? null);
    const hasStoreBundle = useWorkflowEditorSelector(draftStore, (value) => value?.storeBundle !== undefined);
    const debugBlockId = debugRun === null ? null : workflowEditorBlockIdForRunOccurrence(debugRun.fromOccurrencePath);
    const debugStepNumber = useWorkflowEditorSelector(draftStore, draft => debugBlockId === null || draft === null ? null
        : listWorkflowBlockOrdinalsV1(workflowDefinitionInvocationBlocksV1(draft)).get(debugBlockId) ?? null);
    const debugBlockRemoved = useWorkflowEditorSelector(draftStore, draft =>
        debugBlockId !== null && draft !== null && findWorkflowBlock(draft, debugBlockId) === null);
    const debugCallerId = debugRun === null ? null : workflowEditorCallingBlockIdForRunOccurrence(debugRun.fromOccurrencePath);
    const debugCallerRemoved = useWorkflowEditorSelector(draftStore, draft =>
        debugCallerId !== null && draft !== null && findWorkflowBlock(draft, debugCallerId) === null);
    const debugCaller = !debugCallerRemoved || debugCallerId === null || debugRunSeed === null ? null
        : findWorkflowBlock(debugRunSeed.sourceStructure.definition, debugCallerId);
    /** The body reads a present draft; between this screen's write and its re-render it keeps the last one. */
    const bodyDraftStore = React.useMemo((): WorkflowEditorDraftStore => {
        let shown: WorkflowEditorDraft | null = null;
        return { subscribe: draftStore.subscribe, get: () => {
            const value = draftStore.get();
            if (value !== null) shown = value;
            return shown!;
        } };
    }, [draftStore]);
    // The pristine baseline is the exact draft this editor started from, not a
    // second construction of it: comparing against a different object with a
    // different draft id would report an untouched editor as dirty.
    const initialDraftBaselineRef = React.useRef<WorkflowEditorDraft | null>(draftStore.get());
    const [contentScopeKey, setContentScopeKey] = React.useState<string | null>(
        props.source.kind === 'saved' ? null : accountScopeKey,
    );
    const teamCreation = newSource?.teamCreation;
    const initialCreateOwner: ArtifactTeamOwner | undefined = teamCreation ? { kind: 'team', teamId: teamCreation.teamId } : undefined;
    const [createOwner, setCreateOwner] = React.useState(initialCreateOwner);
    const [storeCopyUpdate, setStoreCopyUpdate] = React.useState<StoreCopyUpdateCheckResult | null>(null);
    const [storeCopyUpdatePending, setStoreCopyUpdatePending] = React.useState(false);
    const [storeCopyComparison, setStoreCopyComparison] = React.useState<StoreCopyComparison | null>(null);
    /** One Store check belongs to one logical editor opening, never to every saved revision. */
    const checkedStoreCopyOpenRef = React.useRef<string | null>(null);
    const savedRef = React.useRef<SavedRevision | null>(saved);
    savedRef.current = saved;
    const storeCopyOpenKey = saved?.metadata.storeCopy?.lineage === undefined
        ? null
        : `${accountScopeKey}:${saved.definitionId}`;
    const [savedRouteId, setSavedRouteId] = React.useState<string | null>(null);
    /** Bumped whenever a different logical source takes over this editor. */
    const sourceGenerationRef = React.useRef(0);
    const [testRun, setTestRun] = React.useState<Readonly<{
        runId: string;
        definition: WorkflowDefinitionV1;
        stepSource: WorkflowTestStepSource | undefined;
    }> | null>(null);
    const reviewTestProof = React.useRef<WorkflowDefinitionV1 | null>(null);
    const rememberReviewTestProof = React.useCallback((definition: WorkflowDefinitionV1) => { reviewTestProof.current = definition; }, []);
    /** Test run: the same reviewed start as Run now, with its results read here instead of on the Run page. */
    const [testDraft, setTestDraft] = React.useState(false);
    /** The Step I/O overlay's Test step under review: the draft runs from that occurrence, pins as mock outputs. */
    const [testStep, setTestStep] = React.useState<(WorkflowTestStepRequest & Readonly<{
        values: Readonly<Record<string, JsonValue | undefined>>;
        rawTextValues: Readonly<Record<string, string>>;
    }>) | null>(null);
    const [definitionAccess, setDefinitionAccess] = React.useState<ArtifactCallerAccessV1 | null>(null);
    const accessResolved = (props.source.kind === 'new' && saved === null) || definitionAccess !== null;
    const editability = useWorkflowEditorSelector(draftStore, (draft) => draft?.editability);
    const canWriteDefinition = accessResolved && definitionAccess !== 'view';
    const canEditDefinition = canWriteDefinition && editability === undefined;
    // Definition grants do not confer ownership of anyone else's trigger set.
    // Every admitted reader manages only the active Account's personal set.
    const canManagePersonalTriggers = accessResolved && onPlanDraftChange === undefined;
    const sourceKind = source.kind;
    const createOwnerTeamId = createOwner?.teamId;
    const createOwnerOverride = sourceKind === 'new' && saved === null && createOwnerTeamId !== teamCreation?.teamId
        ? createOwnerTeamId ?? null : undefined;
    // A first Save or Copy assigns an Artifact identity to the accepted draft.
    // Keep that draft mounted when the route catches up to its new identity.
    const savedRoutePromotion = sourceKind === 'saved'
        && saved !== null && sourceDefinitionId === saved.definitionId
        && savedRouteId === sourceDefinitionId
        && contentScopeKey === accountScopeKey
        && agentSeedId === null
        && props.source.kind === 'saved' && props.source.agentRevision === undefined;
    const authoringSourceKey = String(sourceGenerationRef.current);
    const sideChat = useSideChat();
    const executeSideChatAction = React.useMemo(() => createFrontDoorActionExecute(), []);
    const sideChatRecord = editableDefinitionId !== null && activeAccountScope && focusedAccountScope
        && areServerAccountScopesEqual(activeAccountScope, focusedAccountScope)
        ? workflowSideChatRecord(editableDefinitionId) : null;
    const { session: selectedRecordSession, open: agentChatOpen } = useSideChatForRecord(sideChat, sideChatRecord);
    const [agentSession, setAgentSession] = React.useState<Readonly<{ sessionId: string; serverId: string; scopeKey: string | null; definitionId: string; sourceKey: string }> | null>(null);
    const locallyCreatedSession = agentSession?.scopeKey === accountScopeKey && agentSession.sourceKey === authoringSourceKey
        && agentSession.definitionId === editableDefinitionId ? agentSession : null;
    // The receipt outlives a closed chat, but not the person pinning that chat to another record.
    const sideChatPresentation = sideChat?.presentation;
    React.useEffect(() => {
        if (!sideChatPresentation || !agentSession) return;
        const retireWhenRepinned = () => {
            const chat = sideChatPresentation.read().find(candidate => candidate.address.sessionId === agentSession.sessionId);
            if (chat && (chat.writeDenied || chat.recordRef?.kind !== 'workflow' || chat.recordRef.id !== agentSession.definitionId)) setAgentSession(null);
        };
        retireWhenRepinned();
        return (sideChatPresentation.subscribeRecords ?? sideChatPresentation.subscribe)(retireWhenRepinned);
    }, [agentSession, sideChatPresentation]);
    const pinnedAuthoringSession = selectedRecordSession ?? locallyCreatedSession;
    // A Create receipt can supply revisions without having a record association at Session birth.
    const authoringSessionId = pinnedAuthoringSession?.sessionId
        ?? (routeSavedSourceIsCurrent && props.source.kind === 'saved' ? agentSeed?.sessionId ?? null : null);
    const authoringServerId = pinnedAuthoringSession?.serverId ?? activeAccountScope?.serverId ?? null;
    const authoringHomeIsActive = authoringServerId !== null && focusedAccountScope !== null
        && areServerProfileIdentifiersEquivalent(authoringServerId, focusedAccountScope.serverId);
    const liveAgentRevision = useWorkflowAgentRevision(authoringHomeIsActive ? authoringSessionId : null, editableDefinitionId, `${authoringSourceKey}\u0000${accountScopeKey ?? ''}`);
    const initialAgentRevision = routeSavedSourceIsCurrent && props.source.kind === 'saved' ? props.source.agentRevision ?? agentSeed?.snapshot ?? null : null;
    const agentRevision = liveAgentRevision && (!initialAgentRevision
        || liveAgentRevision.revision.headerVersion > initialAgentRevision.revision.headerVersion
        || liveAgentRevision.revision.bodyVersion > initialAgentRevision.revision.bodyVersion) ? liveAgentRevision : initialAgentRevision;
    const onAgentSessionCreated = React.useCallback((target: Readonly<{ sessionId: string; serverId: string }>) => {
        if (editableDefinitionId === null || authoringSourceKey !== String(sourceGenerationRef.current)) return;
        setAgentSession({ ...target, scopeKey: accountScopeKey, definitionId: editableDefinitionId, sourceKey: authoringSourceKey });
    }, [accountScopeKey, authoringSourceKey, editableDefinitionId]);
    const openAgentAuthoring = useWorkflowAgentAuthoring();
    const detailsPaneAvailable = useDetailsPaneAvailable();
    const [hydrationFailure, setHydrationFailure] = React.useState<Readonly<{ error: unknown }> | null>(null);
    const hydrationRefreshRef = React.useRef<((checkAcceptedRevision?: boolean, conflictDiscarded?: boolean) => void) | null>(null);
    const isPhone = useDeviceType() === 'phone';
    const [selectedView, setView] = React.useState<WorkflowEditorView | undefined>(definitionDraftSeed?.initialView);
    const [defaultView, setDefaultView] = React.useState(() => resolveDefaultWorkflowEditorView(isPhone));
    const [selection, setSelection] = React.useState<WorkflowEditorViewState>(EMPTY_WORKFLOW_EDITOR_VIEW_STATE);
    const reviewSeedDefinition = draftStore.get();
    const reviewInputSeed = React.useMemo(() => takeWorkflowReviewDirectory(reviewSeedDefinition,
        reviewedRunSeed?.inputs ?? definitionDraftSeed?.inputValues ?? {}), [definitionDraftSeed, reviewSeedDefinition, reviewedRunSeed]);
    const [inputValues, setInputValues] = React.useState<Readonly<Record<string, JsonValue | undefined>>>(reviewInputSeed.values);
    const [inputRawTextValues, setInputRawTextValues] = React.useState<Readonly<Record<string, string>>>({});
    const [inputSheetOpen, setInputSheetOpen] = React.useState(reviewedRunSeed?.planReview !== undefined);
    const planStartedRunIdRef = React.useRef<string | null>(null);
    const planReview = reviewedRunSeed?.planReview;
    const planOriginReadable = props.accountLifetime === undefined || accountLifetime?.isCurrent() === true;
    const planOriginFacts = useSessionSelector(
        planOriginReadable ? planReview?.originSessionId ?? '' : '',
        props.accountLifetime?.scope.serverId,
        useShallow((session) => ({
            ownedPlanOriginId: session && isSessionAccessOwner(session.access, session.accessLevel) ? session.id : null,
            summaryText: session?.metadata?.summary?.text ?? null,
        })),
    );
    const ownedPlanOriginId = planOriginFacts.ownedPlanOriginId;
    const planOriginName = planOriginFacts.summaryText ?? t('agentStart.reportToSession');
    const [reportBack, setReportBack] = React.useState(true);
    const [planPending, setPlanPending] = React.useState(false);
    const planPendingRef = React.useRef(false);
    const [savePending, setSavePending] = React.useState(false);
    const [cancelAutomationCheck, setCancelAutomationCheck] = React.useState<(() => void) | null>(null);
    // A failed create may already be committed. Save and a deliberate Copy are
    // distinct intents; each retries its original id and content at that destination.
    const pendingDefinitionCreatesRef = React.useRef<Record<'save' | 'copy', Map<string | undefined, PendingWorkflowDefinitionCreate>> | null>(null);
    const [deletePending, setDeletePending] = React.useState(false);
    const deletePendingRef = React.useRef(false);
    const deleteAbortRef = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => deleteAbortRef.current?.abort(), []);
    const [saveConflict, setSaveConflict] = React.useState<WorkflowSaveConflict | null>(null);
    const pendingDefinitionUpdateRef = React.useRef<Readonly<{ update: PendingWorkflowDefinitionUpdate; isCurrent: () => boolean }> | null>(null);
    /**
     * The description is Artifact metadata beside the name, outside the portable
     * definition: hydrated from the opened revision (or a reviewed copy's seed)
     * and written with the title on Save.
     */
    const [description, setDescription] = React.useState<string>(reviewedRunSeed?.description ?? definitionDraftSeed?.description ?? newSessionSeed?.description
        ?? (catalogSeed === undefined ? '' : tLoose(catalogSeed.descriptionKey)));
    const savedDescriptionRef = React.useRef<string>(description);
    /** Trigger acknowledgment or fallback time for a Workflow revision with no recorded timestamp. */
    const [saveTime, setSaveTime] = React.useState<Readonly<{ kind: 'workflow' | 'trigger'; atMs: number }> | null>(null);
    /** The last explicit Save's failure, stated in the save status until the next Save. */
    const [saveFailure, setSaveFailure] = React.useState<string | WorkflowTriggerSaveFailure | Readonly<{
        kind: 'definition_refused';
        message: string;
        stepIssues: NonNullable<WorkflowEditorBodyProps['saveStepIssues']>;
    }> | Readonly<{
        kind: 'definition_fields_refused';
        issues: NonNullable<ReturnType<typeof readWorkflowSaveIssues>>['issues'];
    }> | Readonly<{
        /** Save as workflow: somebody changed what the trigger runs, so the person decides. */
        kind: 'trigger_runs_other';
        target: TriggerTargetV1;
    }> | Readonly<{ kind: 'trigger_retarget_failed' }> | null | undefined>(undefined);
    // Every host-carried intent goes through the page's own command gate, so
    // it can never bypass the reason the page shows beside the visible action.
    const editorCommandsRef = React.useRef<WorkflowEditorCommands | null>(null);
    const runNowAnchorRef = React.useRef<View | null>(null);
    /** The header's save line: Run review opens below it where the header draws no Run now of its own. */
    const runNowPlacementRef = React.useRef<View | null>(null);
    const testRunAnchorRef = React.useRef<View | null>(null);
    // The contextual default comes from the canonical New Session resolver, and
    // only when it produces a genuinely valid choice (UX §2.3). A reviewed copy
    // keeps its predecessor's accepted target instead.
    const accountMemory = useWorkflowEditorAccountMemory(props.accountLifetime);
    const workspaceRefServerId = activeAccountScope?.serverId ?? null;
    const projectDirectoryContext = React.useMemo(() => ({
        serverId: workspaceRefServerId,
        workspaceRefs: accountMemory.workspaceRefs,
    }), [workspaceRefServerId, accountMemory.workspaceRefs]);
    const recentMachinePaths = accountMemory.recentMachinePaths as
        | ReadonlyArray<Readonly<{ machineId?: string | null; path?: string | null }>>
        | undefined;
    const rememberedProject = editableDefinitionId === null ? null
        : accountMemory.workflowProjectTargetsByDefinitionId[editableDefinitionId] ?? null;
    const rememberAuthoringMemory = accountMemory.remember;
    const newSessionProject = newSessionSeed?.project ? toWorkflowTriggerProject(newSessionSeed.project) : null;
    const resolveStarterProject = (target: WorkflowStarterSessionTarget): WorkflowProjectTargetV1 | null => {
        if (activeAccountScope === null) return null;
        const workspace = resolveWorkspaceTargetForSession({ sessionId: target.sessionId, serverId: activeAccountScope.serverId });
        if (workspace === null || workspace.machineId !== target.machineId) return null;
        const project = { machineId: workspace.machineId, directory: workspace.rootPath };
        return isWorkflowProjectTarget(project) ? project : null;
    };
    const starterProject = definitionDraftSeed?.sessionTarget === undefined ? null : resolveStarterProject(definitionDraftSeed.sessionTarget);
    const [projectTarget, setProjectTargetState] = React.useState<WorkflowTriggerProjectV1 | null>(() => {
        const target = definitionDraftSeed?.project ?? rememberedProject ?? reviewedRunSeed?.project ?? newSessionProject ?? starterProject;
        return target && reviewInputSeed.directory !== undefined ? withWorkflowRunDirectory(target, reviewInputSeed.directory, projectDirectoryContext) : target;
    });
    const savedProjectTargetRef = React.useRef(projectTarget);
    const authoredProjectTargetRef = React.useRef(false);
    const [runPlaceOverride, setRunPlaceOverride] = React.useState<WorkflowTriggerProjectV1 | WorkflowPoolProject | null>(null);
    const [runDefaults, setRunDefaults] = React.useState<WorkflowEditorDraft['defaults'] | null>(null);
    const setProjectTarget = React.useCallback((target: WorkflowTriggerProjectV1 | null) => {
        authoredProjectTargetRef.current = true;
        setRunPlaceOverride(null);
        setProjectTargetState(target);
    }, []);
    const seededContextualTargetRef = React.useRef(definitionDraftSeed?.project !== undefined || reviewedRunSeed?.project !== undefined || newSessionProject !== null
        || definitionDraftSeed?.sessionTarget !== undefined || rememberedProject !== null);
    /** Whether this logical source has already been offered the place its saved triggers run at. */
    const offeredTriggerPlaceRef = React.useRef(false);
    /** Whether this logical source has already been offered the contextual Agent. */
    const seededContextualAgentRef = React.useRef(false);
    React.useEffect(() => {
        // A delayed Account projection may replace only the contextual seed,
        // never a Machine/path the person or a mounted Action already authored.
        if (definitionDraftSeed?.project !== undefined || rememberedProject === null || authoredProjectTargetRef.current) return;
        const target = reviewInputSeed.directory === undefined ? rememberedProject : withWorkflowRunDirectory(rememberedProject, reviewInputSeed.directory, projectDirectoryContext);
        savedProjectTargetRef.current = target;
        seededContextualTargetRef.current = true;
        setProjectTargetState(target);
    }, [definitionDraftSeed?.project, rememberedProject, projectDirectoryContext, reviewInputSeed.directory]);
    const initialExecutionTarget = definitionDraftSeed?.executionTarget ?? reviewedRunSeed?.executionTarget.kind ?? 'session';
    const [executionTarget, setExecutionTarget] = React.useState<WorkflowRunAsTargetKind>(initialExecutionTarget);
    const savedExecutionTargetRef = React.useRef(initialExecutionTarget);

    // Explicit Plan identities and an unsaved draft's first-save promotion keep
    // their existing handle; route-stable pending custody stays in runNow.
    const pendingRunIdRef = React.useRef<string | null>(null);
    const pendingRunId = runNow.pendingRunId ?? pendingRunIdRef.current;
    /** The draft exactly as loaded at `saved.revision`, for edited-since-save detection. */
    const savedDraftRef = React.useRef<WorkflowEditorDraft | null>(null);
    /** Whether this source already consumed its one-shot "open in import" request. */
    const importRequestedRef = React.useRef(false);
    /** Which saved-row entry intent this source already pressed. */
    const consumedEntryIntentKeyRef = React.useRef<string | null>(null);

    /**
     * One logical source initializes exactly once.
     *
     * Route hosts rebuild `source` on every render, so an effect keyed on it
     * re-created the draft continuously: every keystroke was followed by a fresh
     * draft id, which discarded the prompt text and caret and made an untouched
     * editor read as dirty against a baseline it no longer matched. The key
     * below is semantic, and re-initialization happens during render so the
     * next paint already shows the new source — Account-private Artifact content
     * is retired before another Account's same opaque id can resolve.
     */
    if (savedRoutePromotion && initializedKey !== initializationKey) {
        setInitializedKey(initializationKey);
        setSavedRouteId(null);
    }
    if (initializedKey !== initializationKey && !savedRoutePromotion) {
        // A withdrawn private seed has no bytes to re-adopt; it must not fall
        // back to an empty draft that looks like the reviewed copy opened fine.
        const withdrawn = privateSeedWithdrawn;
        const nextReviewedRunSeed = reviewedRunSeed;
        const next = sourceKind === 'saved' || withdrawn
            ? null
            : createDraftForSource(nextReviewedRunSeed);
        // Everything source-local is reset in this one place, and the generation
        // it stamps is what a slower publication is checked against. Collected
        // Run inputs, an open input sheet, a pending Run id, a save in flight or
        // the page-level Run as choice left behind are how a source-A save or
        // import used to land in source B's editor.
        sourceGenerationRef.current += 1;
        setInitializedKey(initializationKey);
        // An import replaces the document, not where the person chose to save it.
        if (!isInPlaceImport) setCreateOwner(initialCreateOwner);
        pendingRetargetRef.current = withdrawn ? null : triggerSeed?.retarget ?? null;
        setRetargetFailed(false);
        stageDraftDuringRender(next);
        initialDraftBaselineRef.current = !isInPlaceImport ? next : null;
        savedDraftRef.current = null;
        setSaved(null);
        checkedStoreCopyOpenRef.current = null;
        setStoreCopyUpdate(null);
        setStoreCopyUpdatePending(false);
        setStoreCopyComparison(null);
        setTestDraft(false);
        setTestStep(null);
        reviewTestProof.current = null;
        setTestRun(null);
        setDefinitionAccess(null);
        setSaveConflict(null);
        setSaveTime(null);
        setSavedByAgent(false);
        setHighlightedBlockIds(NO_HIGHLIGHTED_BLOCKS);
        observedAgentRevisionRef.current = null;
        setSaveFailure(undefined);
        const nextDescription = withdrawn ? '' : nextReviewedRunSeed?.description ?? definitionDraftSeed?.description ?? newSessionSeed?.description
            ?? (catalogSeed === undefined ? '' : tLoose(catalogSeed.descriptionKey));
        setDescription(nextDescription);
        savedDescriptionRef.current = nextDescription;
        setSavePending(false);
        setCancelAutomationCheck(null);
        pendingDefinitionCreatesRef.current = null;
        setDeletePending(false);
        deleteAbortRef.current?.abort();
        deleteAbortRef.current = null;
        deletePendingRef.current = false;
        setSavedRouteId(null);
        setHydrationFailure(null);
        setSelection(EMPTY_WORKFLOW_EDITOR_VIEW_STATE);
        setView(withdrawn ? 'steps' : definitionDraftSeed?.initialView);
        setDefaultView(resolveDefaultWorkflowEditorView(isPhone));
        const nextReviewInputSeed = takeWorkflowReviewDirectory(next, withdrawn ? {} : nextReviewedRunSeed?.inputs ?? definitionDraftSeed?.inputValues ?? {});
        setInputValues(nextReviewInputSeed.values);
        setInputRawTextValues({});
        setInputSheetOpen(!withdrawn && nextReviewedRunSeed?.planReview !== undefined);
        planStartedRunIdRef.current = null;
        setReportBack(true);
        setPlanPending(false);
        planPendingRef.current = false;
        const nextExecutionTarget = withdrawn ? 'session' : definitionDraftSeed?.executionTarget ?? nextReviewedRunSeed?.executionTarget.kind ?? 'session';
        setExecutionTarget(nextExecutionTarget);
        savedExecutionTargetRef.current = nextExecutionTarget;
        setHandledRecoveryKey(isInPlaceImport ? deviceDraft.key : null);
        deviceDraftBasisRef.current = null;
        setWarnPrivateRecovery(false);
        setTriggerRecoveryIssue(null);
        pendingRunIdRef.current = null;
        importRequestedRef.current = false;
        consumedEntryIntentKeyRef.current = null;
        setContentScopeKey(sourceKind === 'saved' ? null : accountScopeKey);
        // A different logical source is a different pristine draft, so the
        // contextual Agent is offered to it again rather than being consumed
        // for the whole mount.
        seededContextualAgentRef.current = false;
        offeredTriggerPlaceRef.current = false;
        const seededProjectTarget = withdrawn ? null : definitionDraftSeed?.project ?? rememberedProject ?? nextReviewedRunSeed?.project ?? newSessionProject ?? starterProject;
        const nextProjectTarget = seededProjectTarget && nextReviewInputSeed.directory !== undefined
            ? withWorkflowRunDirectory(seededProjectTarget, nextReviewInputSeed.directory, projectDirectoryContext) : seededProjectTarget;
        setRunPlaceOverride(null);
        setRunDefaults(null);
        setProjectTargetState(nextProjectTarget);
        savedProjectTargetRef.current = nextProjectTarget;
        authoredProjectTargetRef.current = false;
        seededContextualTargetRef.current = nextProjectTarget !== null || (!withdrawn
            && (definitionDraftSeed?.sessionTarget !== undefined || definitionDraftSeed?.project === null));
    }

    /**
     * Whether the source this work started under is still the one on screen.
     *
     * The Account lifetime answers "is this still the same Account"; it cannot
     * answer "is this still the same workflow", which is the question a save, an
     * import or a Run admission that outlives a navigation actually needs.
     */
    const captureSourceGeneration = React.useCallback(() => {
        const generation = sourceGenerationRef.current;
        return () => mountedRef.current && sourceGenerationRef.current === generation;
    }, [mountedRef]);

    const retryHydration = React.useCallback(() => {
        setHydrationFailure(null);
        hydrationRefreshRef.current?.();
    }, []);

    /** The computer the Workflow remembers is gone: it is named so, and the next start chooses another. */
    const projectMachineRemoved = useServerMachineRemoved(activeAccountScope?.serverId, projectTarget?.machineId);
    const startTarget = projectMachineRemoved ? null : projectTarget;
    const runPlaceRemoved = useServerMachineRemoved(activeAccountScope?.serverId,
        runPlaceOverride?.machineId === projectTarget?.machineId ? undefined : runPlaceOverride?.machineId);
    const runProject = runPlaceOverride === null ? startTarget
        : runPlaceRemoved || (projectMachineRemoved && runPlaceOverride.machineId === projectTarget?.machineId) ? null : runPlaceOverride;
    const runPool = runProject !== null && isWorkflowPoolProject(runProject) ? runProject : null;
    const runFolderProject = runProject !== null && !isWorkflowPoolProject(runProject) ? runProject : null;
    const machineName = React.useMemo(() => {
        const machineId = projectTarget?.machineId ?? null;
        if (machineId === null) return null;
        if (projectMachineRemoved) return t('machine.removedMachine');
        const machine = machines.find((candidate) => candidate.id === machineId);
        return machine === undefined ? machineId : getMachineDisplayName(machine);
    }, [machines, projectMachineRemoved, projectTarget?.machineId]);
    // Folders read home-relative wherever this editor says where it runs (07 copy rules).
    const machineHomeDir = machines.find((candidate) => candidate.id === projectTarget?.machineId)?.metadata?.homeDir ?? null;
    const defaultConversation = useWorkflowEditorSelector(draftStore, readDefaultConversation);
    const shownTarget = React.useMemo(() => readWorkflowAuthoringTarget(projectTarget, defaultConversation), [defaultConversation, projectTarget]);
    const { summary: whereSummary } = useWorkflowPlace({ target: shownTarget, machineName, machineHomeDir, conversation: defaultConversation });
    // Trigger edits are part of the draft (04 §5.4): written after the definition on Save.
    const catalogEventSeed = catalogExample?.eventSeed;
    const initialIncomplete = React.useMemo(() => {
        if (definitionDraftSeed?.incompleteTriggers !== undefined) return definitionDraftSeed.incompleteTriggers;
        return createWorkflowTriggerIncompleteSeed(definitionDraftSeed
            ?? (catalogEventSeed === undefined ? undefined : { eventSeed: catalogEventSeed }));
    }, [authoringSourceKey, catalogEventSeed, definitionDraftSeed?.eventSeed, definitionDraftSeed?.eventEditSeed, definitionDraftSeed?.nativeEvent, definitionDraftSeed?.deploymentEvent,
        definitionDraftSeed?.deploymentEnvironmentName, definitionDraftSeed?.incompleteTriggers]);
    const readInputsForTriggers = React.useCallback(() => readTriggerInputs(draftStore.get()), [draftStore]);
    const onTriggerSaved = React.useCallback((atMs: number) => setSaveTime({ kind: 'trigger', atMs }), []);
    const triggers = useWorkflowTriggerEditing({ definitionId: editableDefinitionId, sourceKey: authoringSourceKey, projectTarget, readInputs: readInputsForTriggers,
        ...(definitionDraftSeed?.lifetimeSession === undefined ? {} : { lifetimeSession: definitionDraftSeed.lifetimeSession }),
        ...(definitionDraftSeed?.startContext?.session === undefined ? {} : { sessionIntake: definitionDraftSeed.startContext.session }),
        accountLifetime, initialIncomplete, initialIncompleteEdited: definitionDraftSeed?.draft !== undefined, scheduleEnvironment: definitionDraftSeed?.scheduleEnvironment,
        shareDeployTrigger: definitionDraftSeed?.shareDeployTrigger, onSaved: onTriggerSaved });
    const assignmentTriggerIds = React.useMemo(() => triggers.set?.triggers.flatMap(trigger =>
        trigger.kind === 'pluginEvent' && readBundledAssignmentEventName(trigger.eventRef) !== null ? [trigger.id] : [])
        ?? [], [triggers.set]);
    const ownSwitch = useWorkflowSwitch({ set: triggers.set, accountLifetime, onRetry: triggers.retry });
    const [workBeside, setWorkBeside] = React.useState<WorkflowAssignmentPiece | null>(null);
    const closeWorkBeside = React.useCallback(() => setWorkBeside(null), []);
    const assignmentWork = saved && accountLifetime && assignmentTriggerIds.length > 0
        ? <>{presented ? <WorkflowAssignmentToday accountLifetime={accountLifetime} workflowId={saved.definitionId} triggerIds={assignmentTriggerIds} machineId={triggers.set?.project?.machineId} onOpenBeside={setWorkBeside} /> : null}</>
        : undefined;
    const view = selectedView === 'work' && assignmentWork === undefined ? defaultView
        : selectedView ?? (assignmentWork === undefined ? defaultView : 'work');
    React.useEffect(() => {
        // A remembered computer that is gone gives way to the place its triggers were moved to, never to a guess.
        const removedMachineId = projectMachineRemoved && !authoredProjectTargetRef.current ? projectTarget?.machineId : undefined;
        if (seededContextualTargetRef.current && removedMachineId === undefined) return;
        // A saved Workflow already runs somewhere when its triggers say so; that place comes before a guess.
        if (triggers.status === 'loading') return;
        // Triggers first saved from this page follow its Where; they never set it.
        // Only a computer that is gone is followed by the place given to a trigger here.
        const triggerPlace = offeredTriggerPlaceRef.current && removedMachineId === undefined ? null : triggers.set?.project;
        offeredTriggerPlaceRef.current = true;
        const contextual = resolveUnrememberedWorkflowProject({ triggerPlace, removedMachineId, machines,
            scope: accountLifetime?.isCurrent() ? activeAccountScope : null, recentMachinePaths: recentMachinePaths ?? [] });
        // Nothing valid yet is not a reason to fabricate one; the control stays
        // visibly unresolved and Run now states that as its blocking reason.
        if (contextual === null) return;
        seededContextualTargetRef.current = true;
        const target = reviewInputSeed.directory === undefined ? contextual : withWorkflowRunDirectory(contextual, reviewInputSeed.directory, projectDirectoryContext);
        savedProjectTargetRef.current = target;
        setProjectTargetState((current) => removedMachineId === undefined ? current ?? target : target);
    }, [accountLifetime, activeAccountScope, initializationKey, machines, projectMachineRemoved, projectDirectoryContext, projectTarget?.machineId, recentMachinePaths, reviewInputSeed.directory, triggers.set, triggers.status]);
    const approvals = useWorkflowApprovalStarts({ triggers, workflow: useWorkflowEditorSelector(draftStore, readWorkflowApprovalProfileId),
        machineId: projectTarget?.machineId ?? null, scope: accountLifetime?.scope });
    const eventValueContext = React.useMemo(() => ({ triggerEvents: triggers.triggerEvents, triggerNeedsSetup: triggers.valuesNeedSetup }),
        [triggers.triggerEvents, triggers.valuesNeedSetup]);
    const triggerInputs = useWorkflowEditorSelector(draftStore, readTriggerInputs);
    const hasRecoveredDraft = deviceDraft.recovered !== null;
    React.useEffect(() => {
        if (hasRecoveredDraft || privateSeedWithdrawn || saved !== null) return;
        if (definitionDraftSeed?.triggers !== undefined) {
            triggers.restoreSnapshot(definitionDraftSeed.triggers);
            // Beside a draft they are the person's own edits, carried over from the page before.
            if (definitionDraftSeed.draft === undefined) triggers.startWith(triggers.readDraft());
            return;
        }
        if (newSessionSeed !== null && newSessionSeed.triggers.length > 0) {
            triggers.setDraft({
                ...EMPTY_WORKFLOW_TRIGGER_DRAFT,
                adds: newSessionSeed.triggers.map(({ clientId, definition }) => ({ clientId, trigger: definition })),
            });
            return;
        }
        const trigger = definitionDraftSeed?.trigger ?? catalogExample?.trigger;
        if (trigger === undefined) return;
        triggers.startWith(editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT, { kind: 'add', clientId: randomUUID(), trigger,
            ...(definitionDraftSeed?.payloadSchema === undefined ? {} : { payloadSchema: definitionDraftSeed.payloadSchema }) }));
    }, [initializationKey, hasRecoveredDraft, definitionDraftSeed?.trigger, definitionDraftSeed?.payloadSchema, definitionDraftSeed?.triggers,
        definitionDraftSeed?.draft, catalogExample?.trigger, newSessionSeed, privateSeedWithdrawn, saved?.definitionId, triggers.setDraft,
        triggers.startWith, triggers.readDraft, triggers.restoreSnapshot]);
    {
        const current = draftStore.get();
        snapshotRef.current = current === null ? null : { draft: current, description, projectTarget, executionTarget,
            triggers: triggers.captureSnapshot(), incompleteTriggers: triggers.incomplete };
    }
    const recoveryPending = hasRecoveredDraft && handledRecoveryKey !== deviceDraft.key;
    const applyDeviceRecovery = useEventCallback(() => {
        const stored = deviceDraft.recovered;
        if ((!recoveryPending && triggerRecoveryIssue !== 'pending') || stored === null || initializedKey !== initializationKey
            || contentScopeKey !== accountScopeKey || !accessResolved) return;
        if (sourceKind === 'saved' && saved === null) return;
        if (stored.triggerBaseRevision !== undefined && triggers.status === 'loading') return;

        if (recoveryPending) {
            setHandledRecoveryKey(deviceDraft.key);
            const baseline = savedDraftRef.current;
            const revision = saved?.revision ?? null;
            const sameRevision = pluginJsonValuesEqual(stored.baseRevision, revision);
            const recovered = restoreDeviceDraftActionInputs(stored, baseline, sameRevision);
            const snapshot = recovered.snapshot;
            if (canEditDefinition && !sameRevision) {
                setSaveConflict({ currentDraft: baseline, currentDescription: savedDescriptionRef.current, currentRevision: revision,
                    savedBy: saved?.savedBy, savedAt: saved?.savedAt });
            }
            deviceDraftBasisRef.current = { key: deviceDraft.key, draft: recovered };
            pendingRunIdRef.current = recovered.pendingComputerRunId ?? null;
            setWarnPrivateRecovery(recovered.omittedPrivateValues);
            if (sourceKind === 'new' && saved === null && recovered.createOwnerTeamId !== undefined) {
                setCreateOwner(recovered.createOwnerTeamId === null ? undefined : { kind: 'team', teamId: recovered.createOwnerTeamId });
            }
            if (canEditDefinition) {
                setDraft(snapshot.draft);
                setDescription(snapshot.description);
            }
            setProjectTarget(snapshot.projectTarget);
            setRunPlaceOverride(recovered.pendingComputerRunPlace ?? null);
            setRunDefaults(recovered.pendingComputerRunDefaults ?? null);
            setExecutionTarget(snapshot.executionTarget);
        }

        // The definition is already restored when a failed trigger read is retried.
        let triggerIssue: typeof triggerRecoveryIssue = null;
        if (stored.triggerBaseRevision !== undefined) {
            if (triggers.status !== 'ready') triggerIssue = 'pending';
            else if (stored.triggerBaseRevision !== (triggers.set?.revision ?? null)) triggerIssue = 'changed';
            else {
                try {
                    if (triggers.restoreSnapshot(stored.snapshot.triggers) === null) triggerIssue = 'restore_failed';
                } catch {
                    triggerIssue = 'restore_failed';
                }
            }
        }
        setTriggerRecoveryIssue(triggerIssue);
        if (triggerIssue === null) triggers.updateIncomplete(() => stored.snapshot.incompleteTriggers);
    });
    React.useLayoutEffect(() => { applyDeviceRecovery(); }, [
        accessResolved, accountScopeKey, applyDeviceRecovery, contentScopeKey, initializationKey,
        initializedKey, recoveryPending, saved, triggerRecoveryIssue, triggers.status,
    ]);

    const persistSnapshot = useEventCallback((snapshot: WorkflowEditorSnapshot, triggersChanged = false,
        acceptedRevision?: NonNullable<WorkflowDeviceDraft['baseRevision']>, acceptedTriggerRevision?: number | null,
        pendingComputerRun?: Pick<WorkflowDeviceDraft, 'pendingComputerRunId' | 'pendingComputerRunPlace' | 'pendingComputerRunDefaults'> | null) => {
        if (onPlanDraftChange) {
            onPlanDraftChange(snapshot.draft);
            return;
        }
        // Callers update the trigger draft first; onUseExample must preserve this ordering.
        const current = deviceDraftBasisRef.current;
        const basis = current?.key === deviceDraft.key ? current.draft : undefined;
        const computerRun = pendingComputerRun === undefined ? basis : pendingComputerRun;
        const triggersEdited = triggers.isEdited(snapshot.incompleteTriggers);
        const triggerDirty = triggersChanged || triggersEdited || isWorkflowTriggerDraftDirty(triggers.readDraft())
            || snapshot.incompleteTriggers.pending.length > 0 || Object.keys(snapshot.incompleteTriggers.edits).length > 0;
        // Recovery follows unsaved intent. Returning to the accepted baseline
        // must retire the old revision before a later saved update can advance it.
        if ((saved !== null || reviewTestTrial === undefined) && computerRun?.pendingComputerRunId === undefined && createOwnerOverride === undefined && triggerRecoveryIssue === null && !definitionHasChanges(snapshot.draft)
            && snapshot.description === savedDescriptionRef.current
            && pluginJsonValuesEqual(snapshot.projectTarget, savedProjectTargetRef.current)
            && snapshot.executionTarget === savedExecutionTargetRef.current
            && !triggersEdited) {
            void clearDeviceDraft();
            return;
        }
        const triggerBaseRevision = acceptedTriggerRevision !== undefined ? acceptedTriggerRevision
            : basis?.triggerBaseRevision === undefined && triggerDirty
                ? triggers.set?.revision ?? null : basis?.triggerBaseRevision;
        const next = {
            baseRevision: acceptedRevision ?? (basis === undefined ? saved?.revision ?? null : basis.baseRevision),
            ...(saved !== null || reviewTestTrial === undefined ? {} : { reviewTestCheckBlockIds: reviewTestTrial.failedCheckBlockIds }),
            ...(basis?.omittedActionInputs === undefined ? {} : { omittedActionInputs: basis.omittedActionInputs }),
            ...(basis?.omittedOtherPrivateValues === undefined ? {} : { omittedOtherPrivateValues: basis.omittedOtherPrivateValues }),
            ...(createOwnerOverride === undefined ? {} : { createOwnerTeamId: createOwnerOverride }),
            ...(triggerBaseRevision === undefined ? {} : { triggerBaseRevision }),
            ...(computerRun?.pendingComputerRunId === undefined ? {} : {
                pendingComputerRunId: computerRun.pendingComputerRunId,
                pendingComputerRunPlace: computerRun.pendingComputerRunPlace,
                pendingComputerRunDefaults: computerRun.pendingComputerRunDefaults,
            }),
            snapshot: triggerRecoveryIssue === null || basis === undefined ? snapshot : {
                ...snapshot, triggers: basis.snapshot.triggers, incompleteTriggers: basis.snapshot.incompleteTriggers,
            },
        };
        deviceDraftBasisRef.current = { key: deviceDraft.key, draft: next };
        persistDeviceDraft(next, savedDraftRef.current);
        if (basis === undefined && deviceDraft.key !== null && editableDefinitionId === null) {
            destinationInstance?.navigation?.persistDraftPreview?.();
        }
    });
    React.useLayoutEffect(() => {
        if (sourceKind !== 'new' || saved !== null || recoveryPending || snapshotRef.current === null) return;
        const basis = deviceDraftBasisRef.current;
        const persistedOwner = basis?.key === deviceDraft.key ? basis.draft.createOwnerTeamId : undefined;
        if (persistedOwner !== createOwnerOverride) persistSnapshot(snapshotRef.current);
    }, [createOwnerOverride, deviceDraft.key, persistSnapshot, recoveryPending, saved, sourceKind]);
    React.useLayoutEffect(() => {
        const snapshot = snapshotRef.current;
        if (snapshot && importedDraft && snapshot.draft === importedDraft) persistSnapshot(snapshot);
    }, [importedDraft, persistSnapshot]);
    React.useLayoutEffect(() => {
        if (definitionDraftSeed?.reviewTestTrial && saved === null && deviceDraft.key !== null
            && draftId !== null && snapshotRef.current && !recoveryPending) {
            persistSnapshot(snapshotRef.current);
        }
    }, [definitionDraftSeed?.reviewTestTrial, deviceDraft.key, draftId, persistSnapshot, recoveryPending, saved]);
    // Each trigger a Save writes is this editor's own: a later one that fails leaves only the rest unsaved.
    React.useLayoutEffect(() => {
        if (triggers.acceptedRevision === undefined || snapshotRef.current === null) return;
        persistSnapshot(snapshotRef.current, false, undefined, triggers.acceptedRevision);
    }, [persistSnapshot, triggers.acceptedRevision]);
    // Import opens a fresh review document with a new draft id; it is an
    // initialization boundary, not a change to the prior document's history.
    const history = useWorkflowEditorHistory<WorkflowEditorSnapshot>(`${sourceGenerationRef.current}\u0000${draftId ?? ''}`, (snapshot) => {
        // Restore the semantic trigger intent before changing any other field:
        // inaccessible private trigger configuration cannot be fabricated.
        triggers.restoreSnapshot(snapshot.triggers);
        triggers.updateIncomplete(() => snapshot.incompleteTriggers);
        snapshotRef.current = snapshot;
        setDraft(snapshot.draft);
        setDescription(snapshot.description);
        setProjectTarget(snapshot.projectTarget);
        setExecutionTarget(snapshot.executionTarget);
        setHighlightedBlockIds(NO_HIGHLIGHTED_BLOCKS);
        setSavedByAgent(false);
        persistSnapshot(snapshot);
    });
    const changeSnapshot = (patch: Partial<WorkflowEditorSnapshot>, label: string, committed = true, resultSelected = false) => {
        const before = snapshotRef.current;
        if (before === null) return false;
        const after = { ...before, ...patch };
        if (canEditDefinition) after.draft = bindWorkflowSessionAttentionResponse(before, after);
        if (canEditDefinition && patch.projectTarget) after.draft = followWorkflowPlaceChoice(after.draft, patch.projectTarget);
        if (!resultSelected) after.draft = followLastWorkflowStep(before.draft, after.draft);
        if (!history.record(before, after, label, committed)) return false;
        snapshotRef.current = after;
        if (after.draft !== before.draft) setDraft(after.draft);
        persistSnapshot(after, after.triggers !== before.triggers && !pluginJsonValuesEqual(after.triggers, before.triggers));
        setHighlightedBlockIds(NO_HIGHLIGHTED_BLOCKS);
        setSavedByAgent(false);
        return true;
    };
    const presentDraftCommand = React.useCallback(async (
        actionId: typeof WORKFLOW_AUTHORING_ACTION_ID['draftUndo' | 'draftRedo' | 'draftDiscard'],
        title: string,
    ): Promise<void> => {
        const draftId = snapshotRef.current?.draft.draftId;
        if (!accountLifetime?.isCurrent() || draftId === undefined) return;
        const sourceIsCurrent = captureSourceGeneration();
        const isCurrent = () => accountLifetime.isCurrent() && sourceIsCurrent();
        try {
            const outcome = await callWorkflowAction({ actionId, accountLifetime, input: { scope: accountLifetime.scope, draftId },
                parseResult: parseMountedWorkflowDraftMutation });
            if (!isCurrent() || !('status' in outcome) || outcome.status === 'applied' || outcome.status === 'unchanged') return;
            const reason = outcome.status === 'refused' ? outcome.reason : 'workflow_draft_unavailable';
            if (reason === 'cancelled') return;
            void Modal.alert(title, reason === WorkflowTriggerSnapshotRestoreError.code ? t('workflows.editor.historyRestoreRequiresSetup')
                : formatWorkflowProblemMessage(new WorkflowActionError({ message: reason, rawCode: reason })));
        } catch (error) {
            if (isCurrent()) void Modal.alert(title, formatWorkflowProblemMessage(error));
        }
    }, [accountLifetime, captureSourceGeneration]);
    const historyControls = React.useMemo((): typeof history.controls => {
        const controls = history.controls;
        return {
            get undoLabel() { return controls.undoLabel; },
            get redoLabel() { return controls.redoLabel; },
            ...(controls.subscribe === undefined ? {} : { subscribe: controls.subscribe }),
            undo: () => presentDraftCommand(WORKFLOW_AUTHORING_ACTION_ID.draftUndo, t('workflows.editor.undo')),
            redo: () => presentDraftCommand(WORKFLOW_AUTHORING_ACTION_ID.draftRedo, t('workflows.editor.redo')),
        };
    }, [history.controls, presentDraftCommand]);

    // The controlled editor resolves no catalog of its own, so the Agent options
    // and every step prompt's reference scope come from this one host adapter —
    // the same one the Automation wrappers consume.
    const authoringHost = useWorkflowAuthoringHost({
        projectTarget,
        serverId: activeAccountScope?.serverId ?? null,
    });

    /**
     * A pristine neutral draft adopts the contextual Agent, once.
     *
     * UX §2.3/J1: a new workflow starts from the same Agent New Session would
     * start from — but only when that resolver produces a genuinely available
     * choice for this exact Machine, which is why this waits for the host
     * adapter's projected default instead of picking the bundled fallback.
     *
     * Only a blank `new` source may adopt context, and only while the draft is
     * still byte-identical to the one this editor started from. Authored seeds
     * (including captures, copies and catalog templates) and imported documents
     * preserve their defaults, including an omitted Agent.
     * Because this is initialization rather than an edit, the pristine baseline
     * moves with it and the editor does not report itself dirty.
     */
    const contextualAgentTarget = authoringHost.authoringFacts.contextualDefaultAgentTarget ?? null;
    const isBlankNewDraftSource = newSource !== null
        && newSource.reviewedRunSeedId === undefined
        && newSource.definitionDraftSeedId === undefined
        && newSource.newSessionDraftSeedId === undefined
        && newSource.triggerWorkflowSeedId === undefined
        && newSource.exampleKey === undefined
        && newSource.builtinId === undefined
        && newSource.requestImport !== true;
    const draftIsPristine = useWorkflowEditorSelector(draftStore, (value) => value !== null && value === initialDraftBaselineRef.current);
    React.useEffect(() => {
        if (seededContextualAgentRef.current) return;
        if (!isBlankNewDraftSource) return;
        const draft = draftStore.get();
        if (contextualAgentTarget === null || draft === null || !draftIsPristine) return;
        if (draft !== initialDraftBaselineRef.current) return;
        if (readWorkflowEngineChoiceV1(draft.defaults) !== undefined || draft.defaults.agentTarget) return;
        seededContextualAgentRef.current = true;
        const seeded = setWorkflowDefaultField(draft, 'agentTarget', contextualAgentTarget);
        initialDraftBaselineRef.current = seeded;
        setDraft(seeded);
    }, [contextualAgentTarget, draftIsPristine, draftStore, isBlankNewDraftSource]);

    const reviewIsTestRun = runNow.retainedRequest === null ? testDraft : runNow.retainedRequest.editorTestRun === true;
    const reviewSource = runNow.retainedRequest?.input.source;
    const reviewIsTestStep = reviewSource === undefined
        ? testStep !== null
        : reviewSource.kind === 'inline' && reviewSource.testStep !== undefined;
    const testStepProject = testStep?.sourceProject;
    const executionProject = testStepProject ?? runProject;
    // Run as follows the exact computer for the next press. The Home acquires a
    // preset or Pool computer at start, before checking its runtime.
    const machineDetachedRunSupport = useWorkflowDetachedRunSupport(executionProject?.machineId ?? null, activeAccountScope?.serverId ?? null);
    const detachedRunSupport = executionProject !== null && executionProject.machineId === undefined
        ? 'supported' : machineDetachedRunSupport;
    const runAsTargets = React.useMemo(
        () => resolveWorkflowRunAsTargets({ detachedExecutionRun: detachedRunSupport }),
        [detachedRunSupport],
    );
    const applyRunReview = React.useCallback((draft: WorkflowEditorDraft, project: WorkflowTriggerProjectV1 | null) => {
        const reviewed = runDefaults === null ? draft : {
            ...draft, defaults: { ...runDefaults, environmentVariables: draft.defaults.environmentVariables },
        };
        return project !== null && project !== startTarget ? followWorkflowPlaceChoice(reviewed, project) : reviewed;
    }, [runDefaults, startTarget]);
    const startRun = React.useCallback(async (
        inputs: Readonly<Record<string, JsonValue>> | undefined,
        roleOverrides?: WorkflowRunComposerModalProps['roleOverrides'],
        visibleTeamId?: string,
        directory?: string,
        testSelection?: WorkflowTestSelectionRequestV1,
        resolvedTestStep?: Parameters<WorkflowRunComposerModalProps['onRun']>[5],
        workflowStartFormDisclosure?: Parameters<WorkflowRunComposerModalProps['onRun']>[6],
        settings?: Parameters<WorkflowRunComposerModalProps['onRun']>[7],
    ): Promise<void> => {
        const authoredDraft = draftStore.get();
        if (onPlanDraftChange || planPendingRef.current || authoredDraft === null) return;
        const retained = runNow.retainedRequest;
        const testingDraft = reviewIsTestRun || reviewIsTestStep;
        // Returning to the retained editor restores the focus the person left from.
        const openAdmittedRun = (admittedRunId: string, serverId: string) => {
            const focusReturn = runFocusReturnRef.current;
            runFocusReturnRef.current = null;
            const openRun = () => router.pushRetainingCurrent(createWorkflowRunRoute(admittedRunId, serverId) as never);
            if (focusReturn) focusReturn.navigate(openRun);
            else openRun();
        };
        const planStartedRunId = planStartedRunIdRef.current;
        if (!testingDraft && planStartedRunId !== null) {
            if (!accountLifetime?.isCurrent()) return;
            setInputSheetOpen(false);
            openAdmittedRun(planStartedRunId, accountLifetime.scope.serverId);
            return;
        }
        const ownRunTarget = retained === null && testStepProject === undefined && runFolderProject && directory !== undefined
            && directory !== runFolderProject.directory ? withWorkflowRunDirectory(runFolderProject, directory, projectDirectoryContext) : runFolderProject;
        const runProjectTarget = retained?.project ?? testStepProject ?? runPool ?? ownRunTarget;
        if (retained === null && (runProjectTarget === null || runProjectTarget.directory.trim().length === 0)) return;
        const draft = applyRunReview(authoredDraft, testStepProject === undefined ? ownRunTarget : null);
        const validation = validateWorkflowEditorDraft(testStep === null ? draft : draftForWorkflowTestStep(draft, testStep));
        // Authoring edits and runtime availability describe the next start. Recovery
        // belongs to the controller's already-reviewed snapshot, including Plan comparison.
        const normalizedDefinition = retained?.input.source.kind === 'inline'
            ? WorkflowDefinitionV1Schema.parse(retained.input.source.definition) : validation.normalizedDefinition;
        if (retained === null && (!validation.valid || normalizedDefinition === undefined)) return;
        // An unavailable runtime is refused rather than downgraded: quietly
        // running effectful work under different execution semantics is exactly
        // what the page-level choice exists to prevent.
        const admittedTarget = retained !== null ? retained.input.executionTarget ?? { kind: 'session' as const } : resolveAdmittedWorkflowExecutionTarget({
            selected: executionTarget,
            targets: runAsTargets,
        });
        if (admittedTarget === null) return;
        const source = retained?.input.source ?? (normalizedDefinition === undefined ? null : {
            kind: 'inline' as const,
            ...(saved?.definitionId ? { sourceArtifactId: saved.definitionId } : {}),
            // Test step uses this device’s mock outputs and runs privately.
            ...(visibleTeamId === undefined || reviewIsTestStep ? {} : { visibleTeamId }),
            definition: toWorkflowRunDefinition(normalizedDefinition),
            ...(testStep === null ? {} : { testStep: projectWorkflowTestStepCut({ ...testStep, ...resolvedTestStep }) }),
        });
        if (source === null) return;
        const runId = pendingRunId ?? (!testingDraft && planReview && reviewedRunSeed
            ? planReview.runId ?? deriveWorkflowPlanRunId(reviewedRunSeed.sourceRunId, planReview.invocationId) : randomUUID());
        pendingRunIdRef.current = runId;
        const sourceGenerationIsCurrent = captureSourceGeneration();
        const lifetime = accountLifetime;
        if (lifetime === null) return;
        const sourceIsCurrent = () => lifetime.isCurrent() && sourceGenerationIsCurrent();
        const placement = runProjectTarget?.sessionPlacement;
        const snapshot = snapshotRef.current;
        // The Home indexes the computer by the request id derived from this Run and placement.
        if (snapshot && retained === null && (placement?.kind === 'preset' || placement?.kind === 'pool')) {
            persistSnapshot(snapshot, false, undefined, undefined, {
                pendingComputerRunId: runId,
                pendingComputerRunPlace: runProjectTarget ?? undefined,
                pendingComputerRunDefaults: runDefaults ?? undefined,
            });
        }
        // One prompt is a workflow and Run now needs no name (UX §2.2 J1). The
        // admitted title is `min(1)` at its Protocol owner, so an unnamed draft
        // admits with no metadata rather than an empty title the schema refuses.
        const title = draft.name.trim();
        // The review's text travels with the request, so the review keeps reading it while the start settles.
        const reviewedDescription = (snapshotRef.current?.description ?? '').trim();
        const start = () => runNow.runNow({
            runId,
            ...(retained !== null ? {
                ...retained.input,
                ...(retained.project === undefined ? {} : { project: retained.project }),
            } : {
                ...(title.length === 0 ? {} : { metadata: { title,
                    ...(reviewedDescription.length === 0 ? {} : { description: reviewedDescription }),
                    ...projectWorkflowCaptureMetadata(draft),
                } }),
                executionTarget: admittedTarget,
                source,
                ...(inputs === undefined ? {} : { inputs }),
                ...(settings === undefined ? {} : { settings }),
                ...(roleOverrides === undefined ? {} : { roleOverrides: [...roleOverrides] }),
                ...(testSelection === undefined ? {} : { testSelection }),
                workflowStartFormDisclosure,
                ...(runProjectTarget === null ? {} : { project: runProjectTarget }),
                ...(testDraft ? { editorTestRun: true as const } : {}),
                ...(ownedPlanOriginId && reportBack && !testDraft ? { onComplete: { kind: 'originating_session' as const } } : {}),
            }),
            ...(ownedPlanOriginId ? { originSessionId: ownedPlanOriginId } : {}),
            isInvocationCurrent: sourceIsCurrent,
            // The composer stays open with the refusal's reason (04 §4.8).
            refusal: 'inline',
        });
        let admitted: Awaited<ReturnType<typeof runNow.runNow>>;
        try {
            if (!testingDraft && planReview && reviewedRunSeed && normalizedDefinition !== undefined) {
                planPendingRef.current = true;
                setPlanPending(true);
                // The draft may stay open after Cancel. Re-read the canonical live
                // access fact before admission instead of trusting its old seed.
                const source = await workflowRunDetailActions.getRun(reviewedRunSeed.sourceRunId);
                if (!sourceIsCurrent()) return;
                if (!source.callerAccess.canEdit) throw new WorkflowActionError({ message: 'run_access_denied', rawCode: 'run_access_denied' });
                if (planReview.completeReview) {
                    const plan = readWorkflowPlanResult(planReview.value);
                    const value = plan !== null && !matchesWorkflowAcceptedDefinitionV1(normalizedDefinition, plan.proposal)
                        ? { ...plan, proposal: projectNativeJsonValueForTransport(normalizedDefinition) }
                        : planReview.value;
                    const result = await startWorkflowPlanReview({ runId: reviewedRunSeed.sourceRunId,
                        planRunId: runId,
                        invocationId: planReview.invocationId, expectedContentRevision: planReview.expectedContentRevision,
                        value }, { start, completeReview: (request) => {
                            if (!sourceIsCurrent()) throw new Error(t('errors.operationFailed'));
                            return workflowRunDetailActions.completeReview(request);
                        } });
                    admitted = result?.started ?? null;
                    if (admitted !== null && sourceIsCurrent()) {
                        planStartedRunIdRef.current = admitted.run.id;
                        if (result?.completionFailure) {
                            Modal.alert(t('workflows.review.planStarted'), formatWorkflowProblemMessage(result.completionFailure.cause));
                        }
                    }
                } else admitted = await start();
            } else admitted = await start();
        } catch (cause) {
            if (sourceIsCurrent()) Modal.alert(t('common.error'), formatWorkflowProblemMessage(cause));
            return;
        } finally {
            if (sourceIsCurrent()) {
                planPendingRef.current = false;
                setPlanPending(false);
            }
        }
        // `null` means nothing was admitted by this call, so the caller-allocated
        // id stays pending and a retry reuses it rather than starting a second Run.
        if (admitted === null) return;
        // The Run really was admitted, so it is never discarded; but if this
        // editor has since moved to another workflow, taking over that page with
        // the previous source's navigation is not this call's decision.
        if (!sourceIsCurrent()) return;
        pendingRunIdRef.current = null;
        if (deviceDraftBasisRef.current?.draft.pendingComputerRunId === runId && snapshotRef.current) {
            persistSnapshot(snapshotRef.current, false, undefined, undefined, null);
        }
        setRunPlaceOverride(null);
        setRunDefaults(null);
        setInputSheetOpen(false);
        if (testStep !== null) setTestStep(null);
        if (testDraft) setTestDraft(false);
        if (testingDraft && normalizedDefinition !== undefined) {
            const admittedTestStep = source.kind === 'inline' ? source.testStep : undefined;
            const submittedInputs = retained === null ? inputs : retained.input.inputs;
            const sourceInputs = submittedInputs ?? testStep?.sourceInputs;
            const lastResults = resolvedTestStep?.lastResults ?? testStep?.lastResults;
            if (admittedTestStep === undefined) reviewTestProof.current = null;
            setTestRun({
                runId: admitted.run.id,
                definition: normalizedDefinition,
                stepSource: admittedTestStep === undefined ? undefined : {
                    fromOccurrencePath: admittedTestStep.fromOccurrencePath,
                    ...(admittedTestStep.seed === undefined ? {} : { seed: admittedTestStep.seed }),
                    ...(sourceInputs === undefined ? {} : { sourceInputs }),
                    ...(lastResults === undefined ? {} : { lastResults }),
                    ...(testStepProject === undefined ? {} : { sourceProject: testStepProject }),
                },
            });
            return;
        }
        openAdmittedRun(admitted.run.id, lifetime.scope.serverId);
    }, [accountLifetime, applyRunReview, captureSourceGeneration, draftStore, executionTarget, onPlanDraftChange, pendingRunId, persistSnapshot, projectDirectoryContext, router, runAsTargets, runDefaults, runFolderProject, runNow, runPool, planReview, reviewedRunSeed, ownedPlanOriginId, reportBack, reviewIsTestRun, reviewIsTestStep, saved?.definitionId, testDraft, testStep, testStepProject]);

    const [runWaitsForStart, setRunWaitsForStart] = React.useState(false);
    const [choosingTests, setChoosingTests] = React.useState(false);
    const runOpenedByLinkRef = React.useRef(false);
    const canStartTestFromPress = canEditDefinition && (definitionAccess === 'owner'
        || (props.source.kind === 'new' && saved === null && !hasStoreBundle && createOwner === undefined && !props.source.importFromLink));
    const openDraftRunReview = React.useCallback((testingDraft: boolean, choosesTests = false) => {
        if (draftStore.get() === null || runNow.isPending(pendingRunId ?? '')) return;
        // Remember the field focused before the review takes focus; Start's navigation carries it.
        runFocusReturnRef.current?.cancel();
        runFocusReturnRef.current = navigateWithFocusReturn.capture();
        if (runNow.hasUnsettledAdmission(pendingRunId ?? '')) {
            setInputSheetOpen(true);
            return;
        }
        // Why an earlier start ended after its review had closed doesn't hold up this one.
        runNow.clearRefusal();
        // The composer starts by itself when a press on Run now leaves nothing to fill in or choose.
        setTestDraft(testingDraft);
        setChoosingTests(choosesTests);
        setTestStep(null);
        // Without edit access only the sheet can change where it runs.
        setRunWaitsForStart(runOpenedByLinkRef.current || !(testingDraft ? canStartTestFromPress : canEditDefinition));
        setInputSheetOpen(true);
    }, [canEditDefinition, canStartTestFromPress, draftStore, navigateWithFocusReturn, pendingRunId, runNow]);

    const handleRunNow = React.useCallback((choosesTests?: boolean) => openDraftRunReview(false, choosesTests), [openDraftRunReview]);
    const handleTestRun = React.useCallback(() => openDraftRunReview(true), [openDraftRunReview]);

    // Test step (Plan D `OD-D1`): the same reviewed start as Run now, for the draft from one occurrence, with this
    // device's pins as that request's mock outputs.
    const handleTestStep = React.useCallback((request: WorkflowTestStepRequest) => {
        const draft = draftStore.get();
        if (draft === null || runNow.isPending(pendingRunId ?? '')) return;
        if (runNow.hasUnsettledAdmission(pendingRunId ?? '')) {
            setInputSheetOpen(true);
            return;
        }
        const debugSource = debugRunSeed !== null && request.seed?.seededFromRunId === debugRunSeed.sourceRunId
            ? debugRunSeed : undefined;
        const debugInputs = request.seed?.sourceAttemptId === debugRun?.sourceAttemptId ? debugSource?.inputs : undefined;
        const sourceProject = request.sourceProject ?? debugSource?.project;
        const sourceInputs = request.sourceInputs ?? debugInputs;
        setTestDraft(false);
        setTestStep({
            ...request,
            ...(sourceProject === undefined ? {} : { sourceProject }),
            ...projectWorkflowTestStepInputSeed(draft, sourceInputs, { values: reviewInputSeed.values, rawTextValues: {} }),
        });
        setRunWaitsForStart(runOpenedByLinkRef.current || !canStartTestFromPress);
        setInputSheetOpen(true);
    }, [canStartTestFromPress, debugRun?.sourceAttemptId, debugRunSeed, draftStore, pendingRunId, reviewInputSeed.values, runNow]);

    const { clearRefusal } = runNow;
    // While a start is unsettled, the review is the request it already sent: Start re-sends that
    // request (its graph, inputs and Where), never the draft as it is now.
    const runRetained = runNow.retainedRequest;
    const retainedDefinition = React.useMemo(() => {
        const source = runRetained?.input.source;
        if (source?.kind === 'saved') return runRetained?.reviewedDefinition ?? null;
        if (source?.kind !== 'inline') return null;
        const parsed = WorkflowDefinitionV1Schema.safeParse(source.definition);
        return parsed.success ? parsed.data : null;
    }, [runRetained]);
    const fixedReviewProject = runRetained?.project ?? testStepProject;
    const reviewProject = fixedReviewProject ?? runProject;
    const reviewMachineId = reviewProject?.machineId;
    const reviewMachine = machines.find(candidate => candidate.id === reviewMachineId);
    const whereMachineName = reviewMachine ? getMachineDisplayName(reviewMachine) : reviewMachineId ?? null;
    const whereHomeDir = reviewMachine?.metadata?.homeDir ?? null;
    const reportShown = runRetained !== null ? runRetained.input.onComplete?.kind === 'originating_session' : reportBack;
    const dismissInputSheet = React.useCallback(() => {
        if (planPendingRef.current) return;
        runFocusReturnRef.current?.cancel();
        runFocusReturnRef.current = null;
        if (!runNow.hasUnsettledAdmission(pendingRunId ?? '') && runNow.pendingComputer === null
            && deviceDraftBasisRef.current?.draft.pendingComputerRunId !== pendingRunId) {
            setRunPlaceOverride(null);
            setRunDefaults(null);
        }
        clearRefusal();
        setInputSheetOpen(false);
    }, [clearRefusal, pendingRunId, runNow]);

    // Draft updates are immutable. The exact accepted snapshot is clean even
    // when an optional editor field is explicitly undefined (not strict JSON).
    const dirtyEvalCacheRef = React.useRef<Readonly<{
        candidate: WorkflowEditorDraft;
        baseline: WorkflowEditorDraft;
        dirty: boolean;
    }> | null>(null);
    const definitionHasChangesAgainst = (candidate: WorkflowEditorDraft | null, baseline: WorkflowEditorDraft | null): boolean => {
        if (candidate === null) return false;
        if (baseline === null) return true;
        if (candidate === baseline) return false;
        const cached = dirtyEvalCacheRef.current;
        if (cached !== null && cached.candidate === candidate && cached.baseline === baseline) return cached.dirty;
        if (candidate.draftId !== baseline.draftId
            || candidate.name !== baseline.name
            || candidate.blocks.length !== baseline.blocks.length
            || candidate.inputs.length !== baseline.inputs.length
            || (candidate.captureProvenance !== undefined) !== (baseline.captureProvenance !== undefined)
            || (candidate.sessionCaptureProvenance !== undefined) !== (baseline.sessionCaptureProvenance !== undefined)
            || (candidate.roles !== undefined) !== (baseline.roles !== undefined)
            || (candidate.finalOutput !== undefined) !== (baseline.finalOutput !== undefined)) {
            dirtyEvalCacheRef.current = { candidate, baseline, dirty: true };
            return true;
        }
        let fastMatch = sameOwnPropsExcept(candidate, baseline, 'blocks');
        for (let i = 0; i < candidate.blocks.length; i += 1) {
            const candBlock = candidate.blocks[i]!;
            const baseBlock = baseline.blocks[i]!;
            if (candBlock === baseBlock) continue;
            if (candBlock.kind !== baseBlock.kind || candBlock.id !== baseBlock.id || candBlock.name !== baseBlock.name) {
                dirtyEvalCacheRef.current = { candidate, baseline, dirty: true };
                return true;
            }
            if (candBlock.kind === 'step' && baseBlock.kind === 'step'
                && candBlock.document.text !== baseBlock.document.text) {
                dirtyEvalCacheRef.current = { candidate, baseline, dirty: true };
                return true;
            }
            if (fastMatch && !stepMatchesBaselineByFastShallow(candBlock, baseBlock)) {
                fastMatch = false;
            }
        }
        const dirty = fastMatch ? false : !workflowEditorSnapshotsEqual(candidate, baseline);
        dirtyEvalCacheRef.current = { candidate, baseline, dirty };
        return dirty;
    };
    const definitionHasChanges = React.useCallback(
        (candidate: WorkflowEditorDraft | null) => definitionHasChangesAgainst(candidate, savedDraftRef.current ?? initialDraftBaselineRef.current),
        [],
    );
    const definitionBaseline = savedDraftRef.current ?? initialDraftBaselineRef.current;
    const selectDefinitionDraftDirty = React.useMemo(
        () => (candidate: WorkflowEditorDraft | null) => definitionHasChangesAgainst(candidate, definitionBaseline),
        [definitionBaseline],
    );
    const definitionDraftDirty = useWorkflowEditorSelector(draftStore, selectDefinitionDraftDirty);
    const [stepsUnsavedStore] = React.useState(() => createWorkflowEditorReadable(false));
    stepsUnsavedStore.stage(definitionDraftDirty);
    React.useLayoutEffect(() => { stepsUnsavedStore.publish(); });
    const descriptionDraftDirty = description !== savedDescriptionRef.current;
    const projectTargetDirty = !pluginJsonValuesEqual(projectTarget, savedProjectTargetRef.current);

    // The Run review reads the draft only while it is open: typing never rebuilds a closed sheet.
    const reviewAuthoredDraft = useWorkflowEditorSelector(draftStore, identityDraft, inputSheetOpen ? Object.is : keepShownDraft);
    const reviewFolder = fixedReviewProject ? null : runFolderProject;
    const runReviewDraft = React.useMemo(() => reviewAuthoredDraft === null ? null : applyRunReview(reviewAuthoredDraft, reviewFolder),
        [applyRunReview, reviewAuthoredDraft, reviewFolder]);
    const originFact = useWorkflowOriginFact(bodyDraftStore, activeAccountScope?.serverId ?? null);
    const readRunReviewDraft = useEventCallback(() => applyRunReview(bodyDraftStore.get(), reviewFolder));
    const changeReviewedEngine = React.useCallback((next: WorkflowEditorDraft) => {
        const { environmentVariables: _authoredEnvironment, ...defaults } = next.defaults;
        setRunDefaults(defaults);
    }, []);
    const testStepPath = testStep?.fromOccurrencePath;
    const testStepSeed = testStep?.seed;
    const reviewedDraft = React.useMemo(() => {
        if (runReviewDraft === null || retainedDefinition !== null) return null;
        const startedDraft = testStepPath === undefined ? runReviewDraft
            : draftForWorkflowTestStep(runReviewDraft, { fromOccurrencePath: testStepPath, seed: testStepSeed });
        const validation = validateWorkflowEditorDraft(startedDraft, testStepPath === undefined ? { forStart: true } : {});
        const issue = firstBlockingWorkflowIssue(validation);
        return {
            definition: validation.normalizedDefinition,
            draftIssue: issue === null ? null : { issue, draft: startedDraft },
        };
    }, [retainedDefinition, runReviewDraft, testStepPath, testStepSeed]);
    const inputModalProps = React.useMemo<WorkflowRunComposerModalProps | null>(() => runReviewDraft === null ? null : ({
        definition: retainedDefinition ?? reviewedDraft?.definition,
        draftIssue: reviewedDraft?.draftIssue,
        sourceArtifactId: saved?.definitionId ?? null,
        privateTestStep: reviewIsTestStep,
        testStep: testStep ?? undefined,
        ...(saved?.definitionId ? { optionsConsumer: { kind: 'workflow' as const, workflow: saved.definitionId } } : {}),
        inputs: retainedDefinition?.inputs ?? runReviewDraft.inputs,
        retainedRequest: runRetained,
        values: testStep?.values ?? inputValues,
        onChangeValues: testStep === null ? setInputValues : values => {
            setTestStep(current => current === null ? null : { ...current, values });
        },
        rawTextValues: testStep?.rawTextValues ?? inputRawTextValues,
        onChangeRawTextValues: testStep === null ? setInputRawTextValues : rawTextValues => {
            setTestStep(current => current === null ? null : { ...current, rawTextValues });
        },
        workflowName: runRetained?.input.metadata?.title ?? runReviewDraft.name,
        // Run now hangs under the editor's own header, which already names this workflow.
        identityOnPage: true,
        preview: (runRetained !== null ? runRetained.input.metadata?.description ?? '' : description) || workflowStepNamesPreview(retainedDefinition?.blocks ?? runReviewDraft.blocks),
        ...(planReview && !reviewIsTestRun ? { preview: readWorkflowPlanResult(planReview.value)?.document, notice: t('workflows.review.planRunNotice') } : {}),
        testRun: reviewIsTestRun,
        // A retained request is described by what it sent, not by how the draft compares now.
        includesUnsavedEdits: runRetained === null && (definitionDraftDirty || descriptionDraftDirty),
        machineId: reviewProject?.machineId ?? null,
        directory: reviewProject?.directory ?? null,
        startDisabled: runRetained === null && !reviewProject?.directory.trim(),
        startNeedsFolder: reviewProject !== null && !reviewProject.directory.trim(),
        ...(runRetained || fixedReviewProject || runPool ? {} : { onChangeDirectory: (directory: string) => {
            if (runFolderProject) setRunPlaceOverride(withWorkflowRunDirectory(runFolderProject, directory, projectDirectoryContext));
        } }),
        machineName: whereMachineName,
        machineHomeDir: whereHomeDir,
        executionTarget: runRetained !== null ? runRetained.input.executionTarget : { kind: executionTarget },
        serverId: activeAccountScope?.serverId ?? null,
        ...(ownedPlanOriginId && activeAccountScope ? { originSession: {
            serverId: activeAccountScope.serverId, sessionId: ownedPlanOriginId,
        } } : {}),
        startPlacement: {
            target: readWorkflowAuthoringTarget(fixedReviewProject ?? runFolderProject,
                runRetained?.project ? retainedDefinition?.defaults.conversation : runReviewDraft.defaults.conversation), machineName: whereMachineName,
            pool: fixedReviewProject ? null : runPool, machineHomeDir: whereHomeDir,
            machines, accountLifetime: props.accountLifetime,
            // A sent start keeps its Where. A seeded Test step uses the source Run's Where.
            ...(fixedReviewProject || runRetained ? {} : { onChange: (target: WorkflowAuthoringTarget) => setRunPlaceOverride(toWorkflowTriggerProject(target)),
                onChangePool: setRunPlaceOverride }),
            testID: 'workflow-start-where-chip', testIDPrefix: 'workflow-start-where',
        },
        onStartPlacementRecovered: clearRefusal,
        extraActionChips: [
        // The page's Run as belongs to the next start; the review's "Each step runs in" row already names what a
        // sent request runs in (the composer's reviewed target), so Start adds no second chip saying it again.
        ...(ownedPlanOriginId && !reviewIsTestRun ? [{ ...createExecutionRunStartContentChip({ ...getWorkflowContextChipDefinition('planReport'), pending: true,
            label: t('workflows.review.reportBackTitle', { session: planOriginName }), title: t('workflows.review.reportBackTitle', { session: planOriginName }),
            testID: 'workflow-plan-report-chip', revision: String([reportShown, runRetained !== null]), renderContent: <Item
                title={t('workflows.review.reportBackTitle', { session: planOriginName })} subtitle={t('workflows.review.reportBackBody', { session: planOriginName })}
                showChevron={false} rightElementOutsidePressable
                // A sent request's completion choice is fixed; the switch shows it and only a new start changes it.
                rightElement={<Switch testID="workflow-plan-report-switch" value={reportShown} onValueChange={setReportBack}
                    disabled={planPending || runRetained !== null} />} /> }),
            }] : [])],
        ...(canEditDefinition && runRetained === null ? { agentControl: <WorkflowRunReviewEngineControls
            defaults={runReviewDraft.defaults} roles={runReviewDraft.roles} readDraft={readRunReviewDraft} editable
            project={reviewProject} serverId={activeAccountScope?.serverId ?? null}
            // The review row already names the field, so its control is the unlabelled field select (C24).
            presentation="selects" onChange={changeReviewedEngine}
            testIDPrefix="workflow-run-inputs-review-engine" /> } : {}),
        choosingTests,
        onRun: (inputs, roleOverrides, visibleTeamId, directory, testSelection, resolvedTestStep, workflowStartFormDisclosure, settings) => {
            void startRun(inputs, roleOverrides, visibleTeamId, directory, testSelection, resolvedTestStep, workflowStartFormDisclosure, settings);
        },
        onCancel: dismissInputSheet,
        pending: planPending || runNow.isPending(pendingRunId ?? ''),
        pendingApproval: runNow.pendingApproval,
        pendingStop: runNow.pendingStop,
        pendingComputer: runNow.pendingComputer,
        reconciling: runNow.stateFor(pendingRunId ?? '') === 'reconciling',
        startProblem: runNow.refusal,
    }), [activeAccountScope?.serverId, clearRefusal, definitionDraftDirty, descriptionDraftDirty, description, dismissInputSheet, executionTarget, fixedReviewProject, runReviewDraft, inputRawTextValues, inputValues, machines, pendingRunId, projectDirectoryContext, reviewProject, runFolderProject, runPool, retainedDefinition, reviewedDraft, whereHomeDir, whereMachineName, runNow, runRetained, saved?.definitionId, startRun, planReview, ownedPlanOriginId, planOriginName, reportShown, planPending, reviewIsTestRun, reviewIsTestStep, testStep, canEditDefinition, readRunReviewDraft, changeReviewedEngine, choosingTests]);

    const runComposer = useWorkflowRunComposerModal({ open: inputSheetOpen, props: inputModalProps, waitForStart: runWaitsForStart,
        anchorRef: reviewIsTestRun ? testRunAnchorRef : runNowAnchorRef,
        ...(reviewIsTestRun ? {} : { placementRef: runNowPlacementRef }) });
    // The Home starts this Run itself and the page's own line says so, with Stop: the review would only lie over that.
    const startStandsOnPage = useWorkflowRunsStartingComputer(
        saved && runNow.pendingComputer ? activeAccountScope?.serverId : null, saved?.definitionId,
    ).some(run => run.runId === (runNow.pendingComputer?.replacementRunId ?? pendingRunId) && run.state === 'queued');
    React.useEffect(() => {
        if (startStandsOnPage) setInputSheetOpen(false);
    }, [startStandsOnPage]);
    const documentPresentation = React.useMemo(() => ({ editable: canEditDefinition }), [canEditDefinition]);

    // Hydration, Home pushes, Agent receipts and Save conflicts share one
    // adoption decision. Read dirty state when the read settles, not when it starts.
    const acceptSavedRevision = useEventCallback((revision: SavedRevision & Pick<Awaited<ReturnType<typeof getWorkflowDefinition>>, 'editability'>,
        { changedBlockIds = null, compareAfterConflict = false }: {
            changedBlockIds?: readonly string[] | null;
            compareAfterConflict?: boolean;
        } = {}) => {
        const accepted = saved?.definitionId === revision.definitionId && contentScopeKey === accountScopeKey;
        if (accepted) {
            // A dirty draft keeps its saved baseline while Compare can show a newer version.
            const comparedRevision = saveConflict?.currentRevision;
            if (isWorkflowRevisionBehind(revision.revision, saved.revision)
                || (comparedRevision && isWorkflowRevisionBehind(revision.revision, comparedRevision))) return;
        }
        if (!compareAfterConflict && accepted && pluginJsonValuesEqual(revision.revision, saved.revision)) {
            // Home can publish the saved bytes before the Session receipt arrives.
            // Adoption already recorded their history; the receipt adds attribution only.
            if (changedBlockIds !== null) {
                setSavedByAgent(true);
                setHighlightedBlockIds(changedBlockIds);
            }
            return;
        }
        const pending = pendingDefinitionUpdateRef.current;
        const pendingUpdate = pending?.isCurrent() ? pending.update : null;
        // Leave matching bytes to the Save receipt, which owns the final result.
        if (!compareAfterConflict && accepted && changedBlockIds === null && pendingUpdate?.definitionId === revision.definitionId
            && pluginJsonValuesEqual(pendingUpdate.expectedRevision, saved.revision)
            && pluginJsonValuesEqual(pendingUpdate.metadata, revision.metadata)
            && sameWorkflowDefinitionAuthoringContentV1(pendingUpdate.definition, revision.definition)) return;
        const draft = draftStore.get();
        const incoming = buildWorkflowEditorDraftFromDefinition({
            draftId: draft?.draftId ?? randomUUID(),
            name: revision.metadata.title,
            definition: revision.definition,
            editability: revision.editability,
            ...projectWorkflowCaptureMetadata(revision.metadata),
        });
        if (compareAfterConflict || (accepted && canEditDefinition && draft !== null
            && (saveConflict !== null || definitionHasChanges(draft) || description !== savedDescriptionRef.current || pendingUpdate !== null))) {
            const comparison = { currentDraft: incoming, currentDescription: revision.metadata.description ?? '',
                currentRevision: revision.revision, savedBy: revision.savedBy, savedAt: revision.savedAt };
            setSaveConflict(current => current?.currentRevision && isWorkflowRevisionBehind(revision.revision, current.currentRevision)
                ? current : comparison);
            return;
        }
        const nextDescription = revision.metadata.description ?? '';
        const before = snapshotRef.current;
        savedDraftRef.current = incoming;
        initialDraftBaselineRef.current = incoming;
        savedDescriptionRef.current = nextDescription;
        if (before !== null) {
            const after = { ...before, draft: incoming, description: nextDescription };
            if (accepted || changedBlockIds !== null) history.record(before, after,
                t(changedBlockIds === null ? 'workflows.editor.history.edited' : 'workflows.editor.history.agent'));
            snapshotRef.current = after;
            if (accepted && saveConflict === null && deviceDraftBasisRef.current !== null) {
                persistSnapshot(after, false, revision.revision);
            }
        }
        setDraft(incoming);
        setDescription(nextDescription);
        setSaved({ definitionId: revision.definitionId, revision: revision.revision,
            metadata: revision.metadata, definition: revision.definition, savedBy: revision.savedBy, savedAt: revision.savedAt });
        if (!accepted) {
            setSaveConflict(null);
            setSaveFailure(undefined);
        }
        const adoptedAtMs = revision.savedAt ?? (accepted || changedBlockIds !== null ? Date.now() : null);
        setSaveTime(adoptedAtMs === null ? null : { kind: 'workflow', atMs: adoptedAtMs });
        setSavedByAgent(changedBlockIds !== null);
        setHighlightedBlockIds(changedBlockIds ?? NO_HIGHLIGHTED_BLOCKS);
        setContentScopeKey(accountScopeKey);
    });
    const handleSave = React.useCallback(async (caller?: WorkflowActionCallerContext, asCopy = false, operation?: WorkflowActionOperation): Promise<WorkflowDraftMutationResultV1 | ActionApprovalRequestCreatedResult> => {
        const snapshot = snapshotRef.current;
        const creates = pendingDefinitionCreatesRef.current ??= { save: new Map(), copy: new Map() };
        const destination = createOwner?.teamId;
        // Try again on a failed Copy continues that Copy at the same destination.
        const copying = asCopy || creates.copy.has(destination);
        const pendingCreates = copying ? creates.copy : creates.save;
        const retainedCreate = pendingCreates.get(destination) ?? null;
        if (!canManagePersonalTriggers || (copying && !canEditDefinition)) return { status: 'refused', reason: 'workflow_draft_read_only' };
        if (!copying && (triggerRecoveryIssue !== null || saveConflict !== null)) return { status: 'refused', reason: 'save_conflict' };
        if (snapshot === null) return { status: 'unavailable' };
        if (savePending) return { status: 'refused', reason: 'save_pending' };
        const basis = deviceDraftBasisRef.current;
        if (canEditDefinition && basis?.key === deviceDraftKey && hasMissingRecoveredActionInputs(snapshot.draft, basis.draft)) {
            setSaveFailure(t('workflows.save.deviceDraftPrivateValues'));
            return { status: 'refused', reason: 'workflow_draft_private_values_required' };
        }
        history.commit();
        const { description, projectTarget: project } = snapshot;
        let { draft } = snapshot;
        const { pending, edits } = snapshot.incompleteTriggers;
        const observationRows = pending.filter(isPendingWorkflowNativeTrigger);
        if (!copying && (triggers.hasInvalidInputText() || triggers.hasExpiredOnceTime()
            || !triggers.complete && (Object.keys(edits).length > 0 || observationRows.length !== pending.length))) {
            return { status: 'refused', reason: 'workflow_trigger_setup_required' };
        }
        const definitionChanged = canEditDefinition && (copying || saved === null
            || definitionHasChanges(draft) || description !== savedDescriptionRef.current);
        let draftRevision = history.getRevision();
        const lifetime = accountLifetime;
        if (!lifetime?.isCurrent()) return { status: 'unavailable' };
        // Same Account is not the same workflow: a save that resolves after this
        // editor moved to another source must not stamp that source's revision.
        let sourceIsCurrent = captureSourceGeneration();
        const isCurrent = () => lifetime.isCurrent() && sourceIsCurrent();
        const signal = operation?.signal;
        setSavePending(true);
        setSaveFailure(undefined);
        return (async (): Promise<WorkflowDraftMutationResultV1 | ActionApprovalRequestCreatedResult> => {
            let persisted: WorkflowEditorSavedRevision | null = saved;
            let preparedDraft;
            let eventProjection = { triggerEvents: triggers.triggerEvents, intendedTriggers: triggers.intendedTriggers,
                replacedTriggerEvents: canEditDefinition ? triggers.replacedTriggerEvents : undefined };
            try {
                if (!caller && createOwner && (copying || !persisted) && !retainedCreate) {
                    const authored = buildWorkflowDefinitionCandidate(draft);
                    const reviewed = await prepareTeamArtifactDraft({
                        body: authored, owner: createOwner, scope: lifetime.scope, collect: collectWorkflowTeamReferencesV1,
                        parse: value => WorkflowDefinitionV1Schema.parse(value), isCurrent, signal,
                    });
                    if (!reviewed || !isCurrent() || draftRevision !== history.getRevision()) {
                        return { status: 'refused', reason: 'cancelled' };
                    }
                    if (reviewed !== authored) {
                        draft = { ...draft, defaults: reviewed.defaults, blocks: reviewed.blocks, roles: reviewed.roles,
                            onRunFailure: reviewed.onRunFailure, alwaysAtEnd: reviewed.alwaysAtEnd };
                        // Keep the maker's choices in the unsaved draft so a retry cannot reapply the old references.
                        if (sourceKind === 'new') {
                            history.record(snapshot, { ...snapshot, draft }, t('artifacts.teamReferences.title'));
                            draftRevision = history.getRevision();
                        }
                    }
                }
                if (!copying && observationRows.length > 0) {
                    let next = triggers.draft;
                    const machineId = observationRows.find(row => row.nativeEvent !== undefined)?.nativeEvent?.machineId;
                    const runsOn = next.context?.project ?? triggers.set?.project ?? project
                        ?? (machineId === undefined ? null : resolveWorkflowProjectTargetOnMachine({
                            machineId, machines, recentMachinePaths: recentMachinePaths ?? [],
                        }));
                    if (runsOn?.machineId === undefined) return { status: 'refused', reason: 'workflow_trigger_setup_required' };
                    const configured = await enrollWorkflowNativeTriggers(next, observationRows, runsOn.machineId, lifetime, signal, caller);
                    if (!isCurrent() || draftRevision !== history.getRevision()) return { status: 'refused', reason: 'draft_retired' };
                    if (signal?.aborted) return { status: 'refused', reason: 'cancelled' };
                    if (!configured) return { status: 'refused', reason: 'workflow_trigger_setup_required' };
                    next = configured;
                    if (triggers.set === null && project === null) {
                        next = editWorkflowTriggerDraft(next, { kind: 'setContext', context: { ...next.context, project: runsOn } });
                    }
                    const triggerSnapshot = triggers.captureSnapshot(next);
                    const configuredRows = triggerSnapshot.rows.filter(row => observationRows.some(pendingRow => pendingRow.clientId === row.identity.clientId));
                    // Enrollment completes the same Add intent. Undo/Redo keep its identity and the surrounding edits.
                    history.mapSnapshots(previous => {
                        const resolved = configuredRows.filter(row => previous.incompleteTriggers.pending.some(item => item.clientId === row.identity.clientId));
                        if (resolved.length === 0) return previous;
                        return { ...previous,
                            triggers: { ...previous.triggers, project: previous.triggers.project ?? triggerSnapshot.project,
                                rows: [...previous.triggers.rows, ...resolved] },
                            incompleteTriggers: { ...previous.incompleteTriggers, pending: previous.incompleteTriggers.pending
                                .filter(item => !resolved.some(row => row.identity.clientId === item.clientId)) },
                        };
                    });
                    triggers.setDraft(next);
                    triggers.updateIncomplete(() => EMPTY_WORKFLOW_TRIGGER_INCOMPLETE);
                    preparedDraft = next;
                    eventProjection = projectWorkflowTriggerEvents(triggers.set, preparedDraft);
                    draftRevision = history.getRevision();
                }
                const triggerDraft = preparedDraft ?? triggers.draft;
                const validation = validateWorkflowEditorDraft(draft, {
                    triggerEvents: eventProjection.triggerEvents, replacedTriggerEvents: eventProjection.replacedTriggerEvents,
                });
                if (!validation.valid || validation.normalizedDefinition === undefined) {
                    const enablingTrigger = triggerDraft.adds.some(row => row.trigger.enabled)
                        || triggers.set?.triggers.some(row => !row.enabled && triggerDraft.updates[row.id]?.enabled === true);
                    const missingEventValue = validation.issues.some(entry => entry.code === 'missing_required_input' && entry.path.endsWith('/event'));
                    if (definitionChanged || enablingTrigger || missingEventValue) {
                        setSaveFailure(t('workflows.save.failedBody'));
                        return { status: 'refused', reason: 'invalid_workflow' };
                    }
                }
                const authoredDefinition = definitionChanged ? validation.normalizedDefinition : saved?.definition;
                if (saved === null && reviewTestTrial && authoredDefinition) {
                    const interactive = !caller || caller.surface === 'ui';
                    const reviewed = await reviewTestFirstSave(authoredDefinition, reviewTestTrial, reviewTestProof.current, interactive);
                    if (!isCurrent() || draftRevision !== history.getRevision()) return { status: 'refused', reason: 'draft_retired' };
                    if (signal?.aborted) return { status: 'refused', reason: 'cancelled' };
                    if (!reviewed) return { status: 'refused', reason: interactive ? 'cancelled' : 'workflow_review_test_trial_required' };
                }
                if (!copying && authoredDefinition && projectWorkflowTriggerRows(triggers.set, triggerDraft).some(row =>
                    row.enabled && row.trigger.kind === 'pluginEvent' && isSuccessfulDeploymentReceiptEventV1(row.trigger))
                    && walkWorkflowBlocks(authoredDefinition.blocks).some(block =>
                        block.kind === 'action' && block.actionId === TELEMETRY_REGRESSIONS_SCHEDULE_ACTION_ID_V1)) {
                    const values = triggerDraft.context?.inputs ?? triggers.set?.context?.inputs ?? {};
                    const issue = projectWorkflowRunInputFields({ inputs: authoredDefinition.inputs, values })
                        .find(field => field.blocking);
                    if (issue?.errorCode) {
                        setSaveFailure(formatWorkflowIssueText({ code: issue.errorCode, path: `/input/${issue.definition.name}` }));
                        return { status: 'refused', reason: issue.errorCode };
                    }
                }
                if (!copying && authoredDefinition) {
                    const reviewTriggerDraft = await prepareWorkflowPullRequestReviewEvent({
                        definition: authoredDefinition, set: triggers.set, draft: triggerDraft, project, lifetime, caller, signal,
                    });
                    if (!isCurrent() || draftRevision !== history.getRevision()) return { status: 'refused', reason: 'draft_retired' };
                    if (!reviewTriggerDraft) return { status: 'refused', reason: 'cancelled' };
                    if (reviewTriggerDraft !== triggerDraft) triggers.setDraft(reviewTriggerDraft);
                    preparedDraft = reviewTriggerDraft;
                }
                if (definitionChanged && authoredDefinition !== undefined) {
                    persisted = await saveWorkflowEditorDefinition({ draft, description, definition: authoredDefinition,
                        ...(eventProjection.intendedTriggers === undefined ? {} : { intendedTriggers: eventProjection.intendedTriggers }),
                        saved: persisted, baseline: { draft: savedDraftRef.current ?? initialDraftBaselineRef.current, description: savedDescriptionRef.current },
                        pendingCreate: retainedCreate,
                        retainCreate: (pending) => {
                            if (pending === null) pendingCreates.delete(destination);
                            else pendingCreates.set(destination, pending);
                        },
                        owner: createOwner, copying, onStoreCopySaved, accountLifetime: lifetime, ...(caller === undefined ? {} : { caller }),
                        ...(operation === undefined ? {} : { operation }), isCurrent,
                        trackUpdate: (update) => {
                            const pending = { update, isCurrent };
                            pendingDefinitionUpdateRef.current = pending;
                            return () => {
                                if (pendingDefinitionUpdateRef.current === pending) pendingDefinitionUpdateRef.current = null;
                            };
                        },
                        acknowledge: (result, acceptedDraft, acceptedDescription, kind) => {
                            savedDraftRef.current = acceptedDraft;
                            savedDescriptionRef.current = acceptedDescription;
                            // The open draft is the Copy's from here on, and a Copy keeps no Review check of its original.
                            if (copying && snapshotRef.current?.draft.savedFrom !== undefined) {
                                setDraft({ ...snapshotRef.current.draft, savedFrom: undefined });
                            }
                            const next = { definitionId: result.definitionId, revision: result.revision,
                                metadata: result.metadata, definition: result.definition, savedBy: result.savedBy, savedAt: result.savedAt };
                            persisted = next;
                            setSaved(next);
                            setDefinitionAccess(result.access);
                            setSaveTime({ kind: 'workflow', atMs: result.savedAt ?? Date.now() });
                            setSavedByAgent(false);
                            setSaveConflict(current => !copying && current?.currentRevision
                                && isWorkflowRevisionBehind(result.revision, current.currentRevision) ? current : null);
                            const setup = draft.storeBundle;
                            if (setup?.update && !copying) {
                                const finishSetup = (snapshot: WorkflowEditorSnapshot): WorkflowEditorSnapshot => {
                                    if (!pluginJsonValuesEqual(snapshot.draft.storeBundle, setup)) return snapshot;
                                    const { storeBundle: _storeBundle, storeCopy: _storeCopy, ...finished } = snapshot.draft;
                                    return { ...snapshot, draft: finished };
                                };
                                history.mapSnapshots(finishSetup);
                                if (snapshotRef.current) setDraft(finishSetup(snapshotRef.current).draft);
                                setStoreCopyUpdate({ state: 'up_to_date', currentVersion: setup.update.latestVersion, locallyModified: false });
                            }
                            // A later Project or trigger write can fail after this definition commits.
                            // Keep any retained draft based on the definition this Save acknowledged.
                            if (!copying && sourceKind === 'saved' && deviceDraftBasisRef.current !== null && snapshotRef.current !== null) {
                                persistSnapshot(snapshotRef.current, false, result.revision);
                            }
                            if (kind === 'created' || copying) {
                                const basis = deviceDraftBasisRef.current;
                                const current = snapshotRef.current;
                                let recovery: WorkflowDeviceDraft | null = null;
                                if (copying && current !== null) {
                                    // The Copy consumes the submitted draft. Only portable edits
                                    // still outstanding belong in its recovery record.
                                    if (definitionHasChanges(current.draft) || current.description !== acceptedDescription
                                        || current.projectTarget !== null
                                        || current.executionTarget !== savedExecutionTargetRef.current) {
                                        recovery = { baseRevision: result.revision, snapshot: {
                                            ...current, triggers: { rows: [], project: null, inputs: {} },
                                            incompleteTriggers: EMPTY_WORKFLOW_TRIGGER_INCOMPLETE,
                                        } };
                                    }
                                } else if (basis !== null && basis.key === deviceDraftKey && current !== null) {
                                    recovery = { ...basis.draft, baseRevision: result.revision, snapshot: current };
                                }
                                const recoveryKey = kind === 'created'
                                    ? moveDeviceDraft(`saved:${result.definitionId}`, recovery, acceptedDraft) : basis?.key ?? null;
                                deviceDraftBasisRef.current = recoveryKey !== null && recovery !== null ? { key: recoveryKey, draft: recovery } : null;
                                if (kind === 'created') setHandledRecoveryKey(recoveryKey);
                                else persistDeviceDraft(recovery, acceptedDraft);
                            }
                            if (copying && kind === 'created') {
                                savedProjectTargetRef.current = null;
                                setSavedRouteId(result.definitionId);
                                setTriggerRecoveryIssue(null);
                                // Copy changes document identity at the existing source boundary.
                                sourceGenerationRef.current += 1;
                                sourceIsCurrent = captureSourceGeneration();
                                setAgentSession(null);
                                setAgentSeedState((current) => ({ ...current, seed: null }));
                                observedAgentRevisionRef.current = null;
                                setHighlightedBlockIds(NO_HIGHLIGHTED_BLOCKS);
                                pendingRetargetRef.current = null;
                                setRetargetFailed(false);
                                setTestDraft(false);
                                setTestStep(null);
                                setTestRun(null);
                                pendingRunIdRef.current = null;
                                const unchangedSinceSubmission = history.getRevision() === draftRevision;
                                history.reset();
                                if (unchangedSinceSubmission) draftRevision = history.getRevision();
                                pendingDefinitionCreatesRef.current = null;
                            }
                        },
                    });
                }
                if (persisted === null || !isCurrent()) return { status: 'refused', reason: 'draft_retired' };
                const persistedRemembered = persisted.definitionId === editableDefinitionId ? rememberedProject : null;
                const shouldRememberProject = !pluginJsonValuesEqual(project, persistedRemembered);
                if (copying) {
                    if (shouldRememberProject) {
                        await rememberAuthoringMemory({ workflowProjectTargetsByDefinitionId: { [persisted.definitionId]: project } });
                        if (!sourceIsCurrent()) return { status: 'refused', reason: 'draft_retired' };
                        if (!lifetime.isCurrent()) throw new Error('Workflow Account retired while saving its project target');
                        savedProjectTargetRef.current = project;
                        setSaveTime({ kind: 'workflow', atMs: Date.now() });
                    }
                    if (history.getRevision() === draftRevision) await clearDeviceDraft();
                    // Copy saves the portable definition and personal placement;
                    // it does not duplicate or retarget the original trigger set.
                    return { status: 'applied' };
                }
                // Write personal placement memory and the authoritative trigger delta concurrently so a
                // placement-memory round trip (or failure) never delays or skips saving triggers (07 S4).
                const memoryTask = shouldRememberProject
                    ? rememberAuthoringMemory({ workflowProjectTargetsByDefinitionId: { [persisted.definitionId]: project } })
                    : null;
                const triggerTask = triggers.save(persisted.definitionId, isCurrent, caller, operation, preparedDraft);
                const [memoryResult, triggerResult] = await Promise.allSettled([
                    memoryTask ?? Promise.resolve(undefined),
                    triggerTask,
                ]);
                if (!sourceIsCurrent()) return { status: 'refused', reason: 'draft_retired' };
                if (memoryResult.status === 'fulfilled' && shouldRememberProject) {
                    if (!lifetime.isCurrent()) throw new Error('Workflow Account retired while saving its project target');
                    savedProjectTargetRef.current = project;
                    // Placement memory can finish after the trigger write in the same Save.
                    const atMs = Date.now();
                    setSaveTime((previous) => previous?.kind === 'trigger' ? previous : { kind: 'workflow', atMs });
                }
                if (!isCurrent()) return { status: 'refused', reason: 'draft_retired' };
                if (signal?.aborted) return { status: 'refused', reason: 'cancelled' };
                if (triggerResult.status === 'rejected') throw triggerResult.reason;
                const triggerOutcome = triggerResult.value;
                if (triggerOutcome === 'stale') {
                    setSaveFailure(t('workflows.save.failedBody'));
                    return { status: 'refused', reason: 'draft_retired' };
                }
                if (typeof triggerOutcome === 'object') {
                    setSaveFailure(triggerOutcome);
                    if (triggerOutcome.approval) return triggerOutcome.approval;
                }
                if (memoryResult.status === 'rejected') throw memoryResult.reason;
                // Save as workflow: point the originating trigger at this workflow (04 §5.4). Until
                // that write lands the trigger keeps its own steps and the status says so.
                const retarget = pendingRetargetRef.current;
                if (retarget !== null && isCurrent()) {
                    try {
                        const other = await retargetTriggerToWorkflow(retarget, persisted.definitionId, caller, accountLifetime, operation,
                            retargetFailed ? isCurrent : undefined);
                        if (!isCurrent()) return { status: 'refused', reason: 'draft_retired' };
                        if (other !== null) {
                            setSaveFailure({ kind: 'trigger_runs_other', target: other });
                            return { status: 'refused', reason: 'trigger_target_changed' };
                        }
                        pendingRetargetRef.current = null;
                        setRetargetFailed(false);
                    } catch {
                        if (!isCurrent()) return { status: 'refused', reason: 'draft_retired' };
                        if (signal?.aborted) return { status: 'refused', reason: 'cancelled' };
                        setRetargetFailed(true);
                        setSaveFailure({ kind: 'trigger_retarget_failed' });
                        return { status: 'refused', reason: 'trigger_retarget_failed' };
                    }
                }
                if (persisted.definitionId !== sourceDefinitionId && typeof triggerOutcome !== 'object') {
                    setSavedRouteId(persisted.definitionId);
                }
                if (typeof triggerOutcome === 'object') return { status: 'refused', reason: triggerOutcome.code ?? 'trigger_save_failed' };
                if (history.getRevision() === draftRevision) {
                    savedExecutionTargetRef.current = snapshot.executionTarget;
                    await clearDeviceDraft();
                }
                return { status: 'applied' };
            } catch (error) {
                // The same visible draft can report a retired writer. A closed or
                // replaced editor has no place to show the previous draft's failure.
                if (!sourceIsCurrent()) return { status: 'refused', reason: 'draft_retired' };
                if (signal?.aborted) return { status: 'refused', reason: 'cancelled' };
                // A concurrent save keeps the local document and says so; it is
                // never resolved by last-writer-wins or a silent merge.
                if (lifetime.isCurrent() && isWorkflowDefinitionConflictError(error) && persisted !== null && !copying) {
                    try {
                        const current = await getWorkflowDefinition({ definitionId: persisted.definitionId, accountLifetime });
                        if (!isCurrent()) return { status: 'refused', reason: 'draft_retired' };
                        setDefinitionAccess(current.access);
                        acceptSavedRevision(current, { compareAfterConflict: true });
                    } catch {
                        if (isCurrent()) setSaveConflict(current => current ?? { currentDraft: null, currentRevision: null });
                    }
                    return { status: 'refused', reason: 'save_conflict' };
                }
                // The closed code says which save failed and why — no access, a
                // definition that needs repair, private content this device
                // cannot open. It stays in the save status (no alert, no toast),
                // with the edits kept and Try again beside it.
                const failure = `${formatWorkflowProblemMessage(error)} ${t('workflows.save.failedBody')}`;
                const refusal = readWorkflowSaveIssues(error);
                if (refusal?.kind === 'steps' && history.getRevision() === draftRevision) {
                    setSaveFailure({ kind: 'definition_refused', message: failure, stepIssues: { draft, issues: refusal.issues } });
                    setView(current => current === 'sentence' ? 'steps' : current);
                } else if (refusal?.kind === 'fields') {
                    setSaveFailure({ kind: 'definition_fields_refused', issues: refusal.issues });
                } else {
                    setSaveFailure(failure);
                }
                if (asCopy) await Modal.alert(t('workflows.save.failedTitle'), failure);
                return { status: 'refused', reason: error instanceof WorkflowActionError && error.code ? error.code : 'save_failed' };
            } finally {
                if (sourceIsCurrent()) {
                    setCancelAutomationCheck(null);
                    setSavePending(false);
                }
            }
        })();
    }, [acceptSavedRevision, accountLifetime, canEditDefinition, canManagePersonalTriggers, captureSourceGeneration, clearDeviceDraft, createOwner, deviceDraftKey, moveDeviceDraft, persistDeviceDraft, reviewTestTrial, definitionHasChanges, definitionDraftDirty, descriptionDraftDirty, description, saved, saveConflict, savePending, sourceDefinitionId, sourceKind, persistSnapshot, triggerRecoveryIssue, triggers, history, machines, recentMachinePaths, rememberAuthoringMemory, editableDefinitionId, rememberedProject, retargetFailed, onStoreCopySaved]);

    const presentSaveResult = React.useCallback((asCopy: boolean) => {
        const draftId = snapshotRef.current?.draft.draftId;
        if (!accountLifetime?.isCurrent() || draftId === undefined || cancelAutomationCheck !== null) return;
        const sourceIsCurrent = captureSourceGeneration();
        const abort = new AbortController();
        const isCurrent = () => accountLifetime.isCurrent() && sourceIsCurrent();
        let checking = false;
        const operation: WorkflowActionOperation = {
            signal: abort.signal,
            operationProgress: {
                update() {},
                automationIndexPending(pending) {
                    checking = pending;
                    if (isCurrent()) setCancelAutomationCheck(pending ? () => () => { if (checking && isCurrent()) abort.abort(); } : null);
                },
            },
        };
        const request = saveMountedWorkflowDraft(accountLifetime, draftId, { ...operation, ...(asCopy ? { asCopy: true } : {}) });
        void request.then(result => {
            if (!isCurrent() || !('status' in result)) return;
            if (result.status === 'unavailable') setSaveFailure(t('workflows.save.failedBody'));
            if (result.status !== 'refused' || result.reason !== 'workflow_trigger_setup_required') return;
            setSaveFailure(t('workflows.triggers.card.incomplete'));
            setView('steps');
            editorCommandsRef.current?.schedule();
            void Modal.alert(t('workflows.save.failedTitle'), t('workflows.triggers.card.incomplete'),
                [{ text: t('common.ok'), style: 'cancel' }]);
        }).catch(error => {
            if (isCurrent() && !abort.signal.aborted) setSaveFailure(`${formatWorkflowProblemMessage(error)} ${t('workflows.save.failedBody')}`);
        });
    }, [accountLifetime, cancelAutomationCheck, captureSourceGeneration]);
    const saveFromUi = React.useCallback(() => presentSaveResult(false), [presentSaveResult]);
    const handleSaveAsCopy = React.useCallback(() => presentSaveResult(true), [presentSaveResult]);


    /**
     * A saved-row Run now or Schedule presses this page's own action.
     *
     * The intent is consumed exactly once, after the exact Artifact revision is
     * hydrated under the current Account, and it calls the same handler as the
     * visible button — so Run now still freezes the reviewed draft through the
     * run-admission owner (collecting declared inputs first) and Schedule
     * reveals Runs automatically, where triggers are added. It never replaces the
     * hydrated draft, and when the action cannot proceed the person lands on the
     * reviewed definition with that action's blocking reason already visible.
     */
    const savedEntryIntent = props.source.kind === 'saved' ? props.source.intent : undefined;
    const savedEntryIntentKey = props.source.kind === 'saved' && savedEntryIntent !== undefined
        ? `${props.source.definitionId}\u0000${savedEntryIntent}`
        : null;
    React.useEffect(() => {
        if (
            savedEntryIntent === undefined
            || savedEntryIntentKey === null
            || consumedEntryIntentKeyRef.current === savedEntryIntentKey
        ) return;
        if (recoveryPending || draftId === null || saved === null || definitionAccess === null || contentScopeKey !== accountScopeKey) return;
        // Where it runs is settled only once its triggers are read: asking for a computer before that would be wrong.
        if (savedEntryIntent === 'run' && (triggers.status === 'loading' || (seededContextualTargetRef.current && projectTarget === null))) return;
        const commands = editorCommandsRef.current;
        if (commands === null) return;
        consumedEntryIntentKeyRef.current = savedEntryIntentKey;
        if (savedEntryIntent === 'run') {
            runOpenedByLinkRef.current = props.source.kind !== 'saved' || !takeWorkflowRunPress(props.source.definitionId);
            commands.runNow();
            runOpenedByLinkRef.current = false;
        }
        else if (canManagePersonalTriggers) commands.schedule();
    }, [
        accountScopeKey,
        contentScopeKey,
        canManagePersonalTriggers,
        definitionAccess,
        draftId,
        saved,
        savedEntryIntent,
        savedEntryIntentKey,
        props.source,
        projectTarget,
        recoveryPending,
        triggers.status,
    ]);

    /**
     * Native focuses the first prompt of a neutral new workflow (UX §2.2 J1).
     * On web, focusing would scroll the title and actions out of view, and a phone's
     * List has no prompt to focus: it would open the step's own page. The native
     * intent belongs to this source and is consumed once through the
     * page's one focus owner, which waits for that prompt to mount, and it is
     * never replayed by a rerender, a hydrated saved definition, an imported or
     * reviewed document, or an Account change.
     */
    const initialPromptFocusConsumedRef = React.useRef(false);
    React.useEffect(() => {
        if (Platform.OS === 'web' || isPhone || initialPromptFocusConsumedRef.current) return;
        if (newSource === null || isInPlaceImport || reviewedRunSeed !== null || newSource.requestImport === true) return;
        const draft = draftStore.get();
        if (draft === null) return;
        const first = draft.blocks[0];
        if (first?.kind !== 'step') return;
        const commands = editorCommandsRef.current;
        if (commands === null) return;
        initialPromptFocusConsumedRef.current = true;
        commands.focusPrompt(first.id);
    }, [draftId, draftStore, isInPlaceImport, isPhone, newSource, reviewedRunSeed]);

    const triggersEdited = triggers.isEdited();
    const placementRefused = typeof saveFailure === 'object' && saveFailure?.kind === 'failed' && saveFailure.code === WORKFLOW_TRIGGER_PROJECT_REQUIRED;
    const activeSaveFailure = placementRefused && (projectTarget !== null || !triggersEdited) ? undefined : saveFailure;
    const readDraftDirty = useEventCallback((documentDraft: WorkflowEditorDraft | null, documentDescription: string) => documentDraft !== null
        && (projectTargetDirty || executionTarget !== savedExecutionTargetRef.current || saveConflict !== null
            || activeSaveFailure !== undefined || (canEditDefinition && (definitionHasChanges(documentDraft) || documentDescription !== savedDescriptionRef.current || retargetFailed))
            || (canManagePersonalTriggers && (triggersEdited || triggerRecoveryIssue !== null))));

    // A picked file and a pasted document open through the one import flow (Plan D UD3): the same codec,
    // the same typed failures, and a repair draft only for canonical issues.
    const openImportedWorkflowSource = React.useCallback(async (source: string, draft: WorkflowEditorDraft,
        sourceIsCurrent: () => boolean, options?: Readonly<{ pasted?: boolean }>) => {
        const openReviewDraft = async (review: WorkflowEditorDraft, importedDescription?: string) => {
            if (!sourceIsCurrent()) return;
            if (sourceKind === 'new' && draftStore.get() !== draft) return;
            if (sourceKind === 'new' && readDraftDirty(draft, snapshotRef.current?.description ?? '')) {
                const replace = await Modal.confirm(t('workflows.interchange.replaceDraft'), t('workflows.interchange.replaceDraftBody'), {
                    confirmText: t('workflows.interchange.replaceDraft'), cancelText: t('common.cancel'),
                });
                if (!replace || !sourceIsCurrent() || draftStore.get() !== draft) return;
            }
            if (!accountLifetime?.isCurrent()) return;
            const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({
                name: review.name, draft: review, description: importedDescription ?? '',
            }, accountLifetime);
            if (sourceKind === 'saved') {
                router.pushRetainingCurrent({ pathname: '/workflows/new', params: {
                    definitionDraftSeedId, serverId: accountLifetime.scope.serverId,
                } } as never);
                return;
            }
            setSourceOverride({ key: sourceScopeKey, source: {
                kind: 'new', teamCreation, definitionDraftSeedId,
            } });
        };
        await reviewImportedWorkflowDocument({ source, draft, draftId: `${WORKFLOW_IMPORT_DRAFT_ID_PREFIX}${randomUUID()}`,
            accountLifetime, sourceIsCurrent, pasted: options?.pasted, openReviewDraft });
    }, [accountLifetime, draftStore, readDraftDirty, router, sourceKind, sourceScopeKey, teamCreation]);

    const handleImportJson = React.useCallback(() => {
        const draft = draftStore.get();
        if (!canEditDefinition || draft === null) return;
        // Picking a document is a platform round trip the person can leave. The
        // imported document replaces the draft it was opened against, never
        // whichever workflow happens to be on screen when the picker returns.
        const sourceIsCurrent = captureSourceGeneration();
        void (async () => {
            let importedSource: string | null;
            try {
                importedSource = await pickWorkflowDocumentText();
            } catch {
                if (!sourceIsCurrent()) return;
                await Modal.alert(
                    t('workflows.interchange.importFailedTitle'),
                    t('workflows.interchange.importFailedInvalidDocument'),
                );
                return;
            }
            if (importedSource === null || !sourceIsCurrent()) return;
            await openImportedWorkflowSource(importedSource, draft, sourceIsCurrent);
        })();
    }, [canEditDefinition, captureSourceGeneration, draftStore, openImportedWorkflowSource]);

    const openWorkflowText = React.useCallback((read: () => Promise<string | null>, options?: Readonly<{ pasted?: boolean }>) => {
        const draft = draftStore.get();
        if (!canEditDefinition || draft === null) return;
        const sourceIsCurrent = captureSourceGeneration();
        void (async () => {
            const text = await read();
            if (text === null || text.trim() === '' || !sourceIsCurrent()) return;
            await openImportedWorkflowSource(text, draft, sourceIsCurrent, options);
        })();
    }, [canEditDefinition, captureSourceGeneration, draftStore, openImportedWorkflowSource]);
    const handlePasteWorkflow = React.useCallback(() => openWorkflowText(readWorkflowDocumentClipboard, { pasted: true }), [openWorkflowText]);

    const copyDocument = useCopyWorkflowDocument();
    const handleCopyDocument = React.useCallback((format: 'yaml' | 'json') => {
        const draft = draftStore.get();
        if (draft === null) return;
        void copyDocument(format, { draft, description: snapshotRef.current?.description }, captureSourceGeneration());
    }, [captureSourceGeneration, copyDocument, draftStore]);

    const handleExportJson = React.useCallback(() => {
        const draft = draftStore.get();
        if (draft === null) return;
        const sourceIsCurrent = captureSourceGeneration();
        void (async () => {
            try {
                const exported = await exportWorkflowDocumentViaAction({ draft, description: snapshotRef.current?.description });
                if (sourceIsCurrent()) await confirmWorkflowDocumentExport({ name: draft.name, json: exported.json });
            } catch (error) {
                if (sourceIsCurrent()) await Modal.alert(t('common.error'), formatWorkflowProblemMessage(error));
            }
        })();
    }, [captureSourceGeneration, draftStore]);

    // Action-step field options are read for the Where Machine only while an
    // Action step exists, so an editor without one issues no capabilities read.
    // The requests change only with an Action step's literal inputs, so a prompt keystroke keeps them.
    const actionFieldRequests = useWorkflowEditorSelector(draftStore, readWorkflowActionFieldRequests, sameRetainedValue);
    const resolveActionFieldOptions = useActionFieldOptionsForMachine({
        machineId: projectTarget?.machineId ?? null,
        serverId: activeAccountScope?.serverId ?? null,
        enabled: actionFieldRequests.hasActionBlocks,
        requests: actionFieldRequests.requests,
    });

    const hasDraft = useWorkflowEditorSelector(draftStore, readHasDraft);
    const routeDraftDirty = hasDraft
        && (createOwnerOverride !== undefined || projectTargetDirty || executionTarget !== savedExecutionTargetRef.current || saveConflict !== null || activeSaveFailure !== undefined
            || (canEditDefinition && (definitionDraftDirty || descriptionDraftDirty || retargetFailed))
            || (canManagePersonalTriggers && (triggersEdited || triggerRecoveryIssue !== null)));
    const currentStoreCopyUpdate = React.useMemo(() => {
        const lineage = saved?.metadata.storeCopy?.lineage;
        if (storeCopyUpdate === null || saved === null || lineage === undefined) return storeCopyUpdate;
        return updateStoreCopyStatusForSavedWorkflow({ checked: storeCopyUpdate, lineage, definition: saved.definition });
    }, [saved, storeCopyUpdate]);
    const storeCopyRefusal = currentStoreCopyUpdate?.state === 'removed'
        ? t('capabilities.skills.home.removedFromSource')
        : currentStoreCopyUpdate?.state === 'restricted' || currentStoreCopyUpdate?.state === 'unreachable'
            ? currentStoreCopyUpdate.failure ? formatWorkflowProblemMessage(currentStoreCopyUpdate.failure)
                : currentStoreCopyUpdate.reason ?? describeRegistrySourceFailure(currentStoreCopyUpdate.sourceStatus ?? null)
            : null;
    const storeCopyComparisonFocusReturnRef = React.useRef<FocusReturnTarget>(null);
    const checkStoreCopy = useEventCallback(async (signal?: AbortSignal) => {
        const opening = savedRef.current;
        const lifetime = accountLifetime;
        const lineage = opening?.metadata.storeCopy?.lineage;
        if (opening === null || lineage === undefined || lifetime === null) return;
        const sourceIsCurrent = captureSourceGeneration();
        const result = await checkStoreCopyUpdate({ kind: 'workflow', definitionId: opening.definitionId, lineage,
            definition: opening.definition, recipient: lifetime, signal });
        if (signal?.aborted || !sourceIsCurrent() || !lifetime.isCurrent()) return;
        setStoreCopyUpdate(result);
    });
    React.useEffect(() => {
        if (storeCopyOpenKey === null || accountLifetime === null || savedRef.current?.metadata.storeCopy === undefined
            || checkedStoreCopyOpenRef.current === storeCopyOpenKey) return;
        checkedStoreCopyOpenRef.current = storeCopyOpenKey;
        const controller = new AbortController();
        void checkStoreCopy(controller.signal);
        return () => controller.abort();
    }, [accountLifetime, checkStoreCopy, storeCopyOpenKey]);
    const retryStoreCopyCheck = useEventCallback(async () => {
        const sourceIsCurrent = captureSourceGeneration();
        setStoreCopyUpdatePending(true);
        try { await checkStoreCopy(); }
        finally { if (sourceIsCurrent()) setStoreCopyUpdatePending(false); }
    });
    const applyStoreCopyUpdate = useEventCallback(async (mode: 'replace' | 'copy_separate', reviewed?: StoreCopyComparison) => {
        const update = currentStoreCopyUpdate;
        const lifetime = accountLifetime;
        const lineage = saved?.metadata.storeCopy?.lineage;
        if (update === null || saved === null || lineage === undefined || lifetime === null || routeDraftDirty
            || (update.state !== 'update_available' && update.state !== 'needs_choice')) return;
        const sourceIsCurrent = captureSourceGeneration();
        if (!lifetime.isCurrent() || !sourceIsCurrent()) return;
        if (reviewed && (reviewed !== storeCopyComparison || reviewed.latestVersion !== update.latestVersion)) return;
        if (mode === 'copy_separate' && update.state !== 'needs_choice') return;
        if (mode === 'replace' && update.state === 'needs_choice') {
            const replace = await Modal.confirm(t('common.update'), t('workflows.save.storeUpdateReplaceEdits'), {
                confirmText: t('common.update'), cancelText: t('common.cancel'),
            });
            if (!replace || !lifetime.isCurrent() || !sourceIsCurrent()) return;
        }
        setStoreCopyUpdatePending(true);
        const request = {
            definitionId: saved.definitionId,
            expectedRevision: mode === 'replace' && reviewed ? reviewed.localRevision : saved.revision,
            latestVersion: update.latestVersion,
            mode: mode === 'copy_separate' ? mode : update.state === 'needs_choice' ? 'replace_confirmed' : 'replace_unedited',
        } as const;
        try {
            const applied = await applyStoreCopyWorkflowUpdate({ ...request, recipient: lifetime });
            if (!lifetime.isCurrent() || !sourceIsCurrent()) return;
            if (applied.kind === 'needs_choice') {
                const next = applied.update;
                const sameOffer = (next.state === 'needs_choice' || next.state === 'update_available')
                    && next.latestVersion === update.latestVersion;
                if (!sameOffer) setStoreCopyComparison(null);
                setStoreCopyUpdate(sameOffer && update.latestTitle !== undefined ? { ...next, latestTitle: update.latestTitle } : next);
                return;
            }
            if (applied.kind === 'needs_setup') {
                const before = snapshotRef.current;
                if (before === null || readDraftDirty(before.draft, before.description)
                    || !pluginJsonValuesEqual(savedRef.current?.revision, request.expectedRevision)) return;
                const { source, setup, storeCopy } = applied;
                const storeBundle = { source, memberIds: setup.memberIds, promptIds: setup.promptIds, update: request };
                if (request.mode === 'copy_separate') {
                    const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({
                        draftId: setup.definitionId, name: setup.title, description: setup.description,
                        definition: setup.definition, storeCopy, storeBundle,
                    }, lifetime);
                    router.push({ pathname: '/workflows/new', params: { definitionDraftSeedId, serverId: lifetime.scope.serverId } });
                } else {
                    const incoming = buildWorkflowEditorDraftFromDefinition({
                        draftId: before.draft.draftId, name: setup.title, definition: setup.definition,
                        editability: before.draft.editability, ...projectWorkflowCaptureMetadata(before.draft),
                        storeCopy, storeBundle,
                    });
                    const after = { ...before, draft: incoming, description: setup.description ?? '' };
                    history.record(before, after, t('common.update'));
                    snapshotRef.current = after;
                    setDraft(incoming);
                    setDescription(after.description);
                    persistSnapshot(after);
                }
                setStoreCopyComparison(null);
                return;
            }
            if (applied.kind === 'separate') {
                setStoreCopyComparison(null);
                router.push(createWorkflowDefinitionRoute(applied.definitionId, lifetime.scope.serverId) as never);
                return;
            }
            acceptSavedRevision(applied.receipt);
            setStoreCopyComparison(null);
            setStoreCopyUpdate({ state: 'up_to_date', currentVersion: update.latestVersion, locallyModified: false });
        } catch (cause) {
            if (!lifetime.isCurrent() || !sourceIsCurrent()) return;
            let failure = cause;
            if (mode === 'replace' && reviewed && cause instanceof HappyError && cause.code === 'currentness_conflict') {
                try {
                    const current = await getWorkflowDefinition({ definitionId: request.definitionId, accountLifetime: lifetime });
                    if (!lifetime.isCurrent() || !sourceIsCurrent()) return;
                    setDefinitionAccess(current.access);
                    acceptSavedRevision(current);
                    const refreshed = await readStoreCopyComparison(current, reviewed.localDraft.draftId, request.latestVersion, lifetime);
                    if (!lifetime.isCurrent() || !sourceIsCurrent()) return;
                    setStoreCopyComparison(active => active === reviewed ? { ...refreshed, refreshedAfterConflict: true } : active);
                    return;
                } catch (refreshFailure) {
                    failure = refreshFailure;
                }
            }
            if (lifetime.isCurrent() && sourceIsCurrent()) await Modal.alert(t('common.error'), formatWorkflowProblemMessage(failure));
        } finally {
            if (lifetime.isCurrent() && sourceIsCurrent()) setStoreCopyUpdatePending(false);
        }
    });
    const compareStoreCopyUpdate = React.useCallback(async () => {
        const update = currentStoreCopyUpdate;
        const lifetime = accountLifetime;
        const lineage = saved?.metadata.storeCopy?.lineage;
        if ((update?.state !== 'needs_choice' && update?.state !== 'update_available')
            || saved === null || lineage === undefined || lifetime === null || routeDraftDirty) return;
        storeCopyComparisonFocusReturnRef.current = typeof document === 'undefined' ? null : readDocumentFocusReturnTarget(document);
        const sourceIsCurrent = captureSourceGeneration();
        if (!lifetime.isCurrent() || !sourceIsCurrent()) return;
        setStoreCopyUpdatePending(true);
        try {
            const localDraft = draftStore.get();
            if (localDraft === null) return;
            const comparison = await readStoreCopyComparison(saved, localDraft.draftId, update.latestVersion, lifetime);
            if (!lifetime.isCurrent() || !sourceIsCurrent()) return;
            setStoreCopyComparison(comparison);
        } catch (cause) {
            if (lifetime.isCurrent() && sourceIsCurrent()) await Modal.alert(t('common.error'), formatWorkflowProblemMessage(cause));
        } finally {
            if (lifetime.isCurrent() && sourceIsCurrent()) setStoreCopyUpdatePending(false);
        }
    }, [accountLifetime, captureSourceGeneration, currentStoreCopyUpdate, draftStore, routeDraftDirty, saved]);
    const storeCopyComparisonFooter = React.useMemo(() => storeCopyComparison === null ? null : (
        <ModalCardFooterActions status={storeCopyComparison.refreshedAfterConflict ? t('workflows.save.conflictTitle') : null} statusTone="danger">
            {currentStoreCopyUpdate?.state === 'needs_choice' ? <RoundButton display="secondary" title={t('workflows.save.storeUpdateKeepCopy')}
                testID="workflow-editor-store-update-comparison-keep"
                disabled={!canEditDefinition || routeDraftDirty || storeCopyUpdatePending} loading={storeCopyUpdatePending}
                onPress={() => { void applyStoreCopyUpdate('copy_separate', storeCopyComparison); }} /> : null}
            <RoundButton title={t('common.update')} testID="workflow-editor-store-update-comparison-update"
                disabled={!canEditDefinition || routeDraftDirty || storeCopyUpdatePending} loading={storeCopyUpdatePending}
                onPress={() => { void applyStoreCopyUpdate('replace', storeCopyComparison); }} />
        </ModalCardFooterActions>
    ), [applyStoreCopyUpdate, canEditDefinition, currentStoreCopyUpdate?.state, routeDraftDirty, storeCopyComparison, storeCopyUpdatePending]);
    useWorkflowDraftComparison({
        comparison: storeCopyComparison,
        title: t('workflows.save.compare'),
        testIDPrefix: 'workflow-editor-store-update',
        focusReturnRef: storeCopyComparisonFocusReturnRef,
        footer: storeCopyComparisonFooter,
        onRequestClose: () => setStoreCopyComparison(null),
    });
    const matchesAcceptedRevision = useEventCallback((current: Awaited<ReturnType<typeof readWorkflowDefinitionRevision>>) =>
        current !== null && saved?.definitionId === current.definitionId
        && contentScopeKey === accountScopeKey && definitionAccess === current.access
        && pluginJsonValuesEqual(saved.revision, current.revision));
    const hasExactAgentOpening = initialAgentRevision !== null || agentSeedId !== null;
    const hydrationWasPresented = React.useRef(presented);
    React.useEffect(() => {
        const resumed = presented && !hydrationWasPresented.current;
        hydrationWasPresented.current = presented;
        if (!presented || sourceKind !== 'saved' || sourceDefinitionId === null) return;
        // A saved copy owns its new identity; never rehydrate the route's original.
        const accepted = saved !== null && contentScopeKey === accountScopeKey;
        if (accepted && saved.definitionId !== sourceDefinitionId) return;
        const lifetime = accountLifetime;
        if (lifetime === null) return;
        let controller: AbortController | null = null;
        let cancelled = false;
        const refresh = (checkAcceptedRevision = false, conflictDiscarded = false) => {
            controller?.abort();
            const attempt = new AbortController();
            controller = attempt;
            void (async () => {
                try {
                    if (checkAcceptedRevision && !hasExactAgentOpening) {
                        const current = await readWorkflowDefinitionRevision({
                            definitionId: sourceDefinitionId, accountLifetime: lifetime, signal: attempt.signal,
                        });
                        if (cancelled || attempt.signal.aborted || !lifetime.isCurrent()) return;
                        if (matchesAcceptedRevision(current)) {
                            setHydrationFailure(null);
                            return;
                        }
                    }
                    const result = await getWorkflowDefinition({ definitionId: sourceDefinitionId, accountLifetime: lifetime, signal: attempt.signal });
                    if (cancelled || attempt.signal.aborted || !lifetime.isCurrent()) return;
                    setHydrationFailure(null);
                    setDefinitionAccess(result.access);
                    // Exact reviewed Agent snapshots retain their bytes until a conflict with the saved version
                    // is discarded; otherwise this read supplies access only.
                    if (!conflictDiscarded && hasExactAgentOpening) return;
                    acceptSavedRevision(result);
                } catch (error) {
                    if (cancelled || attempt.signal.aborted || !lifetime.isCurrent()) return;
                    controller = null;
                    setHydrationFailure({ error });
                }
            })();
        };
        hydrationRefreshRef.current = refresh;
        if (!accepted || hasExactAgentOpening || resumed) refresh(accepted && resumed);
        const unsubscribe = subscribeHomeAccountChange(event => {
            if (!accepted && (event.source !== 'connected' || controller !== null)) return;
            if (affectsSelectedWorkflowDefinition(event, lifetime, sourceDefinitionId)) {
                refresh(shouldCheckWorkflowDefinitionRevisionOnPush(event));
            }
        }, {
            serverIds: [lifetime.scope.serverId],
            // A first read is eligible only once it has failed. Keep its attempt
            // until acceptance so a connection wake cannot duplicate a successful read.
            reconnect: accepted ? 'refresh' : { readNotCurrent: () => controller === null },
        });
        return () => {
            cancelled = true;
            controller?.abort();
            unsubscribe();
            if (hydrationRefreshRef.current === refresh) hydrationRefreshRef.current = null;
        };
    }, [accountLifetime, accountScopeKey, contentScopeKey, hasExactAgentOpening, presented, saved?.definitionId, sourceDefinitionId, sourceKind]);
    React.useEffect(() => {
        if (!agentRevision || !activeAccountScope || agentRevision.definitionId !== editableDefinitionId) return;
        const key = `${accountScopeKey}:${agentRevision.definitionId}:${agentRevision.revision.headerVersion}:${agentRevision.revision.bodyVersion}`;
        if (observedAgentRevisionRef.current === key) return;
        observedAgentRevisionRef.current = key;
        acceptSavedRevision(agentRevision, { changedBlockIds: agentRevision.changedBlockIds });
    }, [accountScopeKey, activeAccountScope, agentRevision, description, draftStore, editableDefinitionId, routeDraftDirty, savePending, saved]);
    /**
     * The one save status (B1): the host's save owner is the only thing that
     * knows whether this draft is kept. Only an empty new draft is "Not saved yet";
     * seeded content also needs its first Save, even without a local edit.
     * The receipt reflects the accepted snapshot, so an edit made while saving
     * is not marked saved.
     */
    const { undoLabel: discardUndoLabel } = useWorkflowEditorHistoryLabels(history.controls);
    // Contextual Agent defaults alone do not populate the empty editor.
    // Compare content, not seed kinds: imports and plugin copies use this same owner.
    const emptyDraftRef = React.useRef<Readonly<{
        draftId: string;
        defaults: WorkflowEditorDraft['defaults'];
        draft: WorkflowEditorDraft;
    }> | null>(null);
    const hasDescription = description.trim().length > 0;
    const isSaved = saved !== null;
    const selectDraftIsEmpty = React.useCallback((value: WorkflowEditorDraft | null) => {
        if (value === null) return true;
        if (isSaved || hasDescription) return false;
        if (value.purpose === 'suite') return workflowEditorSnapshotsEqual(value, createWorkflowSuiteDraft(value.draftId));
        if (value.name.length > 0 || value.inputs.length > 0 || value.blocks.length !== 1
            || value.captureProvenance !== undefined || value.sessionCaptureProvenance !== undefined || value.observationFingerprint !== undefined) {
            return false;
        }
        const first = value.blocks[0]!;
        if (first.kind !== 'step'
            || (first.name !== undefined && first.name.length > 0)
            || first.document.text.length > 0
            || first.document.references.length > 0
            || first.document.attachments.length > 0
            || first.input.length > 0) {
            return false;
        }
        let cached = emptyDraftRef.current;
        if (cached === null || cached.draftId !== value.draftId || cached.defaults !== value.defaults) {
            cached = {
                draftId: value.draftId,
                defaults: value.defaults,
                draft: createWorkflowEditorDraft({ draftId: value.draftId, defaults: value.defaults }),
            };
            emptyDraftRef.current = cached;
        }
        return workflowEditorSnapshotsEqual(value, cached.draft);
    }, [hasDescription, isSaved]);
    const draftIsEmpty = useWorkflowEditorSelector(draftStore, selectDraftIsEmpty);
    const onChangeTriggerDraft = useEventCallback((
        next: React.ComponentProps<typeof WorkflowTriggerSection>['draft'],
        update?: Parameters<typeof triggers.updateIncomplete>[0],
    ) => {
        const current = snapshotRef.current;
        if (current === null) return { status: 'unavailable' } as const;
        const incompleteTriggers = update?.(current.incompleteTriggers);
        const triggerSnapshot = triggers.captureSnapshot(next);
        const starter = initialIncomplete?.pending[0];
        let watchedProject = null;
        if (editableDefinitionId === null && definitionDraftSeed?.project === undefined && !authoredProjectTargetRef.current
            && starter?.eventSeed !== undefined && incompleteTriggers !== undefined
            && current.incompleteTriggers.pending.some(row => row.clientId === starter.clientId && row.eventSeed !== undefined)
            && !incompleteTriggers.pending.some(row => row.clientId === starter.clientId)) {
            const trigger = next.adds.find(add => add.clientId === starter.clientId)?.trigger;
            if (trigger?.kind === 'pluginEvent' && 'sourceInstanceId' in trigger) {
                watchedProject = readWorkflowFolderWatchProject(trigger);
            }
        }
        return editMountedDraft({ expectedDraftRevision: history.getRevision(), settings: {
            triggers: watchedProject === null ? triggerSnapshot
                : moveWorkflowTriggersWithWhere(triggers.set, triggerSnapshot, current.projectTarget, watchedProject),
            ...(incompleteTriggers === undefined ? {} : { incompleteTriggers }),
            ...(watchedProject === null ? {} : { projectTarget: watchedProject }),
        } }, t('workflows.editor.history.triggers'));
    });
    const readLatestChange = history.readLatestChange;
    const checkRecoveredTriggerPlacement = sourceKind === 'saved' && saved !== null && hasRecoveredDraft && !recoveryPending
        && triggerRecoveryIssue === null && canManagePersonalTriggers && triggers.draft.adds.length > 0
        && saveConflict === null;
    const triggerDraftProject = triggers.draft.context?.project;
    const triggerSessionScoped = triggers.lifetimeSession !== undefined;
    const hasPlacementMachines = machines.length > 0;
    const saveStatus = React.useMemo((): WorkflowSaveStatusState => {
        if (cancelAutomationCheck !== null) return { kind: 'checkingAutomations', onCancel: cancelAutomationCheck };
        if (savePending) return { kind: 'saving' };
        const missingMachineReason = hasPlacementMachines ? undefined : t('newSession.noMachinesFound');
        if (activeSaveFailure !== undefined && routeDraftDirty) {
            if (activeSaveFailure === null || typeof activeSaveFailure === 'string') return { kind: 'failed', reason: activeSaveFailure };
            if (activeSaveFailure.kind === 'definition_refused') return { kind: 'failed', reason: activeSaveFailure.message };
            if (activeSaveFailure.kind === 'definition_fields_refused') return {
                kind: 'failed',
                reason: `${formatWorkflowSaveFieldIssues(activeSaveFailure.issues)}\n${t('workflows.save.failedBody')}`,
            };
            if (activeSaveFailure.kind === 'trigger_retarget_failed') return {
                kind: 'failed', workflowSaved: true, reason: t('workflows.triggers.editor.retargetFailed'),
            };
            if (activeSaveFailure.kind === 'trigger_runs_other') {
                const { target } = activeSaveFailure;
                // Both answers finish through Save. The one that replaces names exactly what the person was told about.
                const settle = (use: boolean) => {
                    const retarget = pendingRetargetRef.current;
                    pendingRetargetRef.current = use && retarget ? { ...retarget, savedTarget: target } : null;
                    if (!use) setRetargetFailed(false);
                    saveFromUi();
                };
                return { kind: 'failed', workflowSaved: true, reason: t('workflows.triggers.editor.retargetChanged'), choices: [
                    // The Home lets a trigger go from its own steps to a Workflow, not from one Workflow to another.
                    ...(target.kind === 'inline' ? [{ id: 'trigger-use', label: t('workflows.triggers.editor.retargetUse'), onPress: () => settle(true) }] : []),
                    { id: 'trigger-keep', label: t('workflows.triggers.editor.retargetKeep'), onPress: () => settle(false) },
                ] };
            }
            if (activeSaveFailure.code === WORKFLOW_TRIGGER_PROJECT_REQUIRED) {
                return { kind: 'triggerPlacementRequired', reason: missingMachineReason === undefined ? activeSaveFailure.message
                    : t('workflows.triggers.editor.partialSaveBecause', { cause: missingMachineReason }) };
            }
            const recovery = activeSaveFailure.recovery;
            return { kind: 'failed', reason: activeSaveFailure.message, ...(activeSaveFailure.workflowSaved ? { workflowSaved: true } : {}), ...(recovery === undefined ? {} : {
                recovery: {
                    label: recovery.label,
                    onPress: () => {
                        const next = recovery.readDraftWithCurrentTurn();
                        if (!next) {
                            setSaveFailure({ ...activeSaveFailure, message: t('workflows.triggers.editor.partialSaveBecause',
                                { cause: t('automations.exactTurn.unavailable') }) });
                            return;
                        }
                        if (onChangeTriggerDraft(next).status === 'applied') {
                            setSaveFailure(undefined);
                        }
                    },
                },
            }) };
        }
        if (routeDraftDirty && checkRecoveredTriggerPlacement) {
            const placement = readWorkflowTriggerAddPlacement(triggers.set, projectTarget, triggerSessionScoped, triggerDraftProject);
            if (placement.kind === 'required') {
                return { kind: 'triggerPlacementRequired', reason: missingMachineReason ?? formatWorkflowProblemMessage(placement.error) };
            }
        }
        if (routeDraftDirty) return { kind: 'unsaved' };
        if (saved === null) return { kind: draftIsEmpty ? 'notSaved' : 'unsaved' };
        // Discard asks no confirmation; while its history entry is the one Undo would reverse, the
        // status says the edits went (DESIGN-9 N44) so the Undo beside it is plainly the way back.
        const discarded = discardUndoLabel !== null && discardUndoLabel === t('common.discardChanges');
        if (saveTime?.kind === 'trigger') {
            return { kind: 'saved', savedAtMs: saveTime.atMs, ...(discarded ? { discarded: true } : {}) };
        }
        // The Home push and Agent receipt can arrive in either order. The exact
        // adopted draft identifies their edit in the existing Undo history.
        const change = savedByAgent ? readLatestChange() : undefined;
        const comparison = change !== undefined && change.after.draft === savedDraftRef.current
            && agentRevision?.definitionId === saved.definitionId && pluginJsonValuesEqual(agentRevision.revision, saved.revision)
            ? { localDraft: change.before.draft, localDescription: change.before.description,
                currentDraft: change.after.draft, currentDescription: change.after.description, currentRevision: saved.revision,
                savedBy: agentRevision.savedBy, savedAt: agentRevision.savedAt }
            : undefined;
        return { kind: 'saved', savedAtMs: saved.savedAt ?? saveTime?.atMs ?? null,
            ...(saved.savedBy === undefined ? {} : { savedBy: saved.savedBy }), ...(savedByAgent ? { byAgent: true } : {}), ...(discarded ? { discarded: true } : {}),
            ...(comparison === undefined ? {} : { agentComparison: comparison }) };
    }, [activeSaveFailure, agentRevision, cancelAutomationCheck, checkRecoveredTriggerPlacement, discardUndoLabel, draftIsEmpty,
        hasPlacementMachines, onChangeTriggerDraft, projectTarget, readLatestChange, routeDraftDirty, savePending,
        saveFromUi, saved, saveTime, savedByAgent, triggerDraftProject, triggerSessionScoped, triggers.set]);

    /**
     * Re-run the edited draft from the debugged occurrence, reusing eligible results through Run admission.
     */
    const rerunDebuggedStep = React.useCallback(async () => {
        const draft = draftStore.get();
        const lifetime = accountLifetime;
        if (debugRunSeed === null || debugRun === null || saved === null || draft === null || lifetime === null
            || rerunFromHere.isPending(rerunFromHere.pendingRunId ?? '')) return;
        const retainedSource = rerunFromHere.retainedRequest?.input.source;
        const validation = retainedSource === undefined ? validateWorkflowEditorDraft(draft) : undefined;
        const definition = validation?.normalizedDefinition;
        if (validation !== undefined && (!validation.valid || definition === undefined)) {
            const issue = firstBlockingWorkflowIssue(validation);
            if (issue !== null) editorCommandsRef.current?.revealIssue(formatWorkflowIssueText(issue, draft));
            return;
        }
        const source = retainedSource ?? (definition === undefined ? undefined : {
            kind: 'inline' as const,
            sourceArtifactId: saved.definitionId,
            definition: toWorkflowRunDefinition(definition),
            replay: { runId: debugRun.runId, intent: 'from_occurrence' as const,
                fromOccurrencePath: debugRun.fromOccurrencePath, sourceAttemptId: debugRun.sourceAttemptId,
                ...(routeDraftDirty ? {} : { targetRevision: saved.revision }) },
        });
        if (source === undefined) return;
        const sourceIsCurrent = captureSourceGeneration();
        const isCurrent = () => lifetime.isCurrent() && sourceIsCurrent();
        let admitted: Awaited<ReturnType<typeof rerunFromHere.runNow>>;
        try {
            admitted = await rerunFromHere.runNow({
                runId: rerunFromHere.pendingRunId ?? randomUUID(),
                executionTarget: debugRunSeed.executionTarget ?? undefined,
                project: debugRunSeed.project,
                inputs: debugRunSeed.inputs,
                originSessionId: debugRunSeed.originSessionId,
                source,
                isInvocationCurrent: isCurrent,
                refusal: 'inline',
            });
        } catch (cause) {
            if (isCurrent()) Modal.alert(t('common.error'), formatWorkflowProblemMessage(cause));
            return;
        }
        if (admitted === null || !isCurrent()) return;
        router.pushRetainingCurrent(createWorkflowRunRoute(admitted.run.id, lifetime.scope.serverId) as never);
    }, [accountLifetime, captureSourceGeneration, debugRun, debugRunSeed, draftStore, rerunFromHere, routeDraftDirty, router, saved]);
    const rerunPending = rerunFromHere.isPending(rerunFromHere.pendingRunId ?? '');
    const debugRerun: WorkflowDebugRerun | null = debugRunSeed === null || saved === null || debugRunSeed.testStep !== undefined
        || ((debugBlockRemoved || !debugReplayEligible) && rerunFromHere.retainedRequest === null) ? null
        : { stepNumber: debugStepNumber, pending: rerunPending, onPress: () => { void rerunDebuggedStep(); } };
    const selectDebugOccurrence = (occurrence: WorkflowDebugOccurrence) => {
        if (debugRunSeed === null || rerunFromHere.hasUnsettledAdmission(rerunFromHere.pendingRunId ?? '')) return;
        setDebugOccurrence(occurrence);
        rerunFromHere.clearRefusal();
    };

    const requestPageSave = React.useCallback(async (): Promise<boolean> => {
        editorCommandsRef.current?.save();
        return false;
    }, []);
    const collectionHref = teamCreation ? teamSharedKindPath(teamCreation, 'workflows') : '/workflows';
    const leaveEditor = React.useCallback(() => {
        if (router.canGoBack()) router.back();
        else router.replace(collectionHref as never);
    }, [collectionHref, router]);
    const { reset: resetHistory } = history;
    const { captureSnapshot: captureTriggerSnapshot, setDraft: setTriggerDraft, updateIncomplete: updateIncompleteTriggers, starting: startingTriggers } = triggers;
    const discardDepartingDraft = React.useCallback(() => {
        const baseline = savedDraftRef.current ?? initialDraftBaselineRef.current;
        const before = snapshotRef.current;
        pendingDefinitionCreatesRef.current = null;
        void clearDeviceDraft();
        if (baseline === null && isInPlaceImport) {
            // The import replaced the previous source, so reopen this tab with a blank draft.
            setSourceOverride({ key: sourceScopeKey, source: { kind: 'new', teamCreation } });
            return;
        }
        if (baseline === null || before === null) return;
        // A retained workspace tab outlives its departure. Discard must retire
        // the host's edits and recovery history, not only the guard's dirty ref.
        snapshotRef.current = { ...before, draft: baseline, description: savedDescriptionRef.current,
            projectTarget: savedProjectTargetRef.current,
            triggers: captureTriggerSnapshot(startingTriggers.draft), incompleteTriggers: startingTriggers.incomplete };
        setDraft(baseline);
        setDescription(savedDescriptionRef.current);
        setProjectTarget(savedProjectTargetRef.current);
        setExecutionTarget(savedExecutionTargetRef.current);
        if (createOwnerOverride !== undefined) setCreateOwner(initialCreateOwner);
        setTriggerDraft(startingTriggers.draft);
        updateIncompleteTriggers(() => startingTriggers.incomplete);
        resetHistory();
        setSelection(EMPTY_WORKFLOW_EDITOR_VIEW_STATE);
        setHighlightedBlockIds(NO_HIGHLIGHTED_BLOCKS);
        setSaveConflict(null);
        setSaveFailure(undefined);
        setRetargetFailed(false);
    }, [captureTriggerSnapshot, clearDeviceDraft, createOwnerOverride, initialCreateOwner, isInPlaceImport, resetHistory,
        setTriggerDraft, sourceScopeKey, startingTriggers, teamCreation, updateIncompleteTriggers]);
    const captureDraftDecisionCurrentness = React.useCallback(() => {
        const lifetime = accountLifetime;
        const sourceIsCurrent = captureSourceGeneration();
        const draftId = snapshotRef.current?.draft.draftId;
        return () => (lifetime?.isCurrent() ?? true) && sourceIsCurrent()
            && snapshotRef.current?.draft.draftId === draftId;
    }, [accountLifetime, captureSourceGeneration]);
    // The Artifact can be acknowledged before placement/triggers finish. A
    // pending Save still owns the draft even when its definition looks clean.
    const departureDirty = React.useRef(false);
    departureDirty.current = onPlanDraftChange === undefined && (routeDraftDirty || savePending);
    const canRecoverCurrentDraft = useEventCallback(() => {
        const basis = deviceDraftBasisRef.current;
        const snapshot = snapshotRef.current;
        return saved !== null && basis !== null && basis.key === deviceDraft.key && snapshot !== null
            && deviceDraft.canRestore({ ...basis.draft, snapshot }, savedDraftRef.current);
    });
    const preparePlacementDeparture = useEventCallback(() => {
        // A partial save can close normally when this exact draft can be recovered
        // from the saved Workflow. Unstored or private edits still need the guard.
        departureDirty.current = savePending || (routeDraftDirty && !canRecoverCurrentDraft());
    });
    const draftNavigation = useUnsavedDraftNavigationGuard({
        navigation,
        isDirty: departureDirty.current,
        isDirtyRef: departureDirty,
        ...(saveStatus.kind === 'triggerPlacementRequired' ? { prepareGuard: preparePlacementDeparture } : {}),
        onSave: requestPageSave,
        onDiscard: discardDepartingDraft,
        onLeave: leaveEditor,
        captureDecisionCurrentness: captureDraftDecisionCurrentness,
        tag: 'WorkflowEditorHostScreen.beforeRemove',
    });
    const handleDelete = React.useCallback(async () => {
        if (!canEditDefinition || saved === null || deletePendingRef.current) return;
        const lifetime = accountLifetime;
        if (lifetime === null) return;
        const sourceIsCurrent = captureSourceGeneration();
        const savedTitle = savedDraftRef.current?.name;
        deletePendingRef.current = true;
        const controller = new AbortController();
        deleteAbortRef.current = controller;
        const retirement = lifetime.onRetire(() => {
            controller.abort();
            if (!sourceIsCurrent()) return;
            deletePendingRef.current = false;
            setDeletePending(false);
        });
        try {
            // The delete Action owns the order (this workflow's triggers first, 03 §5.5).
            ensureWorkflowLibraryDeletionObserver();
            await deleteWorkflowDefinition({ definitionId: saved.definitionId,
                ...(savedTitle === undefined ? {} : { title: savedTitle }),
                signal: controller.signal, accountLifetime,
                onTransportIssued: () => {
                    if (lifetime.isCurrent() && sourceIsCurrent()) setDeletePending(true);
                } });
            if (!lifetime.isCurrent() || !sourceIsCurrent()) return;
            // Nothing is left to keep: leave without the unsaved-draft prompt.
            draftNavigation.allowSavedNavigation();
            await clearDeviceDraft();
            savedDraftRef.current = null;
            initialDraftBaselineRef.current = null;
            setDraft(null);
            router.replace('/workflows' as never);
        } catch (error) {
            if (lifetime.isCurrent() && sourceIsCurrent()) {
                if (error instanceof WorkflowActionError && isActionApprovalDeclinedErrorCode(error.rawCode)) return;
                await Modal.alert(t('workflows.page.deleteFailedTitle'), formatWorkflowProblemMessage(error));
            }
        } finally {
            retirement.dispose();
            if (deleteAbortRef.current === controller) deleteAbortRef.current = null;
            if (lifetime.isCurrent() && sourceIsCurrent()) {
                deletePendingRef.current = false;
                setDeletePending(false);
            }
        }
    }, [accountLifetime, canEditDefinition, captureSourceGeneration, clearDeviceDraft, draftNavigation.allowSavedNavigation, router, saved]);

    /**
     * Discard changes on a saved workflow (DESIGN-9 N44): the edits go, the saved version comes back
     * and the page stays. It is one labelled history entry, so Undo brings the edits back.
     */
    const { record: recordHistory } = history;
    const handleDiscardChanges = React.useCallback(async (): Promise<WorkflowDraftMutationResultV1> => {
        if (!canManagePersonalTriggers) return { status: 'refused', reason: 'workflow_draft_read_only' };
        if (saved === null || savedDraftRef.current === null) return { status: 'unavailable' };
        const lifetime = accountLifetime;
        if (!lifetime?.isCurrent()) return { status: 'unavailable' };
        const before = snapshotRef.current;
        if (before === null) return { status: 'refused', reason: 'draft_retired' };
        pendingDefinitionCreatesRef.current = null;
        // After a conflict the saved version is the one saved elsewhere, so one Undo spans the whole discard.
        if (saveConflict?.currentDraft) {
            savedDraftRef.current = { ...saveConflict.currentDraft, draftId: before.draft.draftId };
            savedDescriptionRef.current = saveConflict.currentDescription ?? '';
        }
        const savedDraft = savedDraftRef.current;
        const after = {
            ...before,
            draft: savedDraft,
            description: savedDescriptionRef.current,
            projectTarget: savedProjectTargetRef.current,
            executionTarget: savedExecutionTargetRef.current,
            triggers: captureTriggerSnapshot(EMPTY_WORKFLOW_TRIGGER_DRAFT),
            incompleteTriggers: EMPTY_WORKFLOW_TRIGGER_INCOMPLETE,
        };
        if (canEditDefinition) recordHistory(before, after, t('common.discardChanges'));
        else resetHistory();
        snapshotRef.current = after;
        setTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT);
        updateIncompleteTriggers(() => EMPTY_WORKFLOW_TRIGGER_INCOMPLETE);
        setDraft(savedDraft);
        setDescription(savedDescriptionRef.current);
        setProjectTarget(savedProjectTargetRef.current);
        setExecutionTarget(savedExecutionTargetRef.current);
        setHighlightedBlockIds(NO_HIGHLIGHTED_BLOCKS);
        setSaveFailure(undefined);
        setSaveConflict(null);
        await clearDeviceDraft();
        // The next save must start from that version's revision, not from the one the conflict refused.
        if (saveConflict !== null) hydrationRefreshRef.current?.(false, true);
        return { status: 'applied', draftRevision: history.getRevision() };
    }, [accountLifetime, canEditDefinition, canManagePersonalTriggers, captureTriggerSnapshot, clearDeviceDraft, recordHistory, resetHistory, saveConflict, saved, setTriggerDraft, updateIncompleteTriggers]);

    // Both native settings controls and admitted Actions author one revisioned snapshot.
    const editMountedDraft = (edit: Readonly<{
        expectedDraftRevision: number;
        ops?: WorkflowDraftEditInputV1['ops'];
        settings?: Partial<Omit<WorkflowEditorSnapshot, 'draft'>>;
        triggerEdit?: WorkflowDraftEditInputV1['triggerEdit'];
    }>, label: string, committed = true): WorkflowDraftMutationResultV1 => {
        if (!canManagePersonalTriggers || (!canEditDefinition
            && ((edit.ops?.length ?? 0) > 0 || edit.settings?.description !== undefined))) {
            return { status: 'refused', reason: 'workflow_draft_read_only' };
        }
        const current = snapshotRef.current;
        if (!current) return { status: 'unavailable' };
        const revision = history.getRevision();
        if (edit.expectedDraftRevision !== revision) return { status: 'refused', reason: 'stale_draft_revision', draftRevision: revision };
        const result = applyWorkflowDefinitionEditsV1(current.draft, edit.ops ?? []);
        if (!result.ok) return { status: 'refused', reason: result.issue.code, draftRevision: revision };
        let settings = edit.settings;
        const previousTriggerDraft = triggers.readDraft();
        if (edit.triggerEdit !== undefined) {
            const { clientId } = edit.triggerEdit;
            const incomplete = current.incompleteTriggers;
            if (edit.triggerEdit.kind !== 'removeAdded') {
                if (current.triggers.rows.some(row => row.identity.clientId === clientId)
                    || incomplete.pending.some(row => row.clientId === clientId)) {
                    return { status: 'refused', reason: 'invalid_trigger_snapshot', draftRevision: revision };
                }
                const row = edit.triggerEdit.kind === 'stageMachineEvent'
                    ? { clientId, when: { kind: 'pluginEvent' as const, value: null }, nativeEvent: edit.triggerEdit.nativeEvent }
                    : { clientId, when: { kind: 'pluginEvent' as const, value: null, eventRef: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed },
                        deploymentEvent: edit.triggerEdit.deploymentEvent };
                settings = { ...settings, incompleteTriggers: { ...incomplete, pending: [...incomplete.pending, row] } };
            } else {
                const pending = incomplete.pending.filter(row => row.clientId !== clientId);
                if (pending.length !== incomplete.pending.length) {
                    settings = { ...settings, incompleteTriggers: { ...incomplete, pending } };
                } else {
                    const rows = current.triggers.rows.filter(row => row.identity.triggerId !== undefined || row.identity.clientId !== clientId);
                    if (rows.length !== current.triggers.rows.length) {
                        settings = { ...settings, triggers: { ...current.triggers, rows } };
                    }
                }
            }
        }
        // Restore validates unavailable private trigger content before recording history
        // or applying the definition and other settings, preserving atomic rejection.
        try {
            if (settings?.triggers !== undefined) {
                const restored = triggers.restoreSnapshot(settings.triggers, 'edit');
                if (restored === null) return { status: 'refused', reason: 'draft_retired', draftRevision: revision };
                settings = { ...settings, triggers: restored };
            }
            if (settings?.projectTarget !== undefined && edit.settings?.triggers === undefined) {
                settings = { ...settings, triggers: triggers.followWhere(settings.triggers ?? current.triggers,
                    current.projectTarget, settings.projectTarget) };
            }
        } catch (error) {
            return { status: 'refused', reason: error instanceof WorkflowTriggerSnapshotRestoreError
                ? error.code : 'invalid_trigger_snapshot', draftRevision: revision };
        }
        const rebound = edit.settings?.triggers !== undefined && canEditDefinition
            ? rebindWorkflowTriggerEventValues(result.draft, triggers.set, previousTriggerDraft, triggers.readDraft()) : result.draft;
        const nextDraft = settings?.triggers === undefined ? rebound
            : bindWorkflowPullRequestReviewSourceEvent(rebound, current.triggers, settings.triggers);
        const resultSelected = edit.ops?.some(op => op.kind === 'set_final_output') === true;
        if (!changeSnapshot({ draft: nextDraft, ...settings }, label, committed, resultSelected)) {
            return { status: 'unchanged', draftRevision: revision };
        }
        const incompleteTriggers = settings?.incompleteTriggers;
        if (incompleteTriggers !== undefined) updateIncompleteTriggers(() => incompleteTriggers);
        if (settings?.description !== undefined) setDescription(settings.description);
        if (settings?.projectTarget !== undefined) setProjectTarget(settings.projectTarget);
        if (settings?.executionTarget !== undefined) setExecutionTarget(settings.executionTarget);
        setHighlightedBlockIds(result.changedBlockIds);
        return { status: 'applied', draftRevision: history.getRevision(), changedBlockIds: [...result.changedBlockIds] };
    };

    const mountedDraftActions: WorkflowMountedDraftActions = {
        getSnapshot: () => {
            const current = snapshotRef.current;
            const scope = authoringHost.sessionBindingScope;
            if (!current || !scope) return null;
            const validation = validateWorkflowEditorDraft(current.draft, { triggerEvents: triggers.triggerEvents,
                replacedTriggerEvents: canEditDefinition ? triggers.replacedTriggerEvents : undefined });
            return WorkflowMountedDraftV1Schema.parse({ scope, draftId: current.draft.draftId, name: current.draft.name,
                definition: projectMountedWorkflowDraftDefinition(current.draft),
                blockLabels: walkWorkflowBlocks(current.draft.blocks).map(block => ({ id: block.id, label: workflowBlockReferenceLabel(block) })),
                settings: { description: current.description, projectTarget: current.projectTarget,
                    executionTarget: current.executionTarget, triggers: projectNativeJsonValueForTransport(current.triggers) },
                incompleteTriggers: projectWorkflowDraftIncompleteTriggers(current.incompleteTriggers),
                ...(saveConflict === null ? {} : { saveConflict: {
                    currentRevision: saveConflict.currentRevision,
                    currentDraft: saveConflict.currentDraft === null ? null : {
                        name: saveConflict.currentDraft.name,
                        definition: projectNativeJsonValueForTransport(buildWorkflowDefinitionCandidate(saveConflict.currentDraft)),
                    },
                } }),
                validationIssues: validation.issues, dirty: readDraftDirty(current.draft, current.description), draftRevision: history.getRevision() });
        },
        execute: async (actionId, input, signal, caller) => {
            if (signal?.aborted) return { status: 'refused', reason: 'cancelled' };
            if (actionId === WORKFLOW_AUTHORING_ACTION_ID.draftSave) {
                const asCopy = typeof input === 'object' && input !== null && 'asCopy' in input && input.asCopy === true;
                return await handleSave(caller, asCopy, { signal, operationProgress: caller?.operationProgress });
            }
            if (actionId === WORKFLOW_AUTHORING_ACTION_ID.draftDiscard) {
                if (saved !== null) return await handleDiscardChanges();
                if (!canEditDefinition) return { status: 'refused', reason: 'workflow_draft_read_only' };
                return await draftNavigation.requestLeaveAndWait() ? { status: 'applied' } : { status: 'refused', reason: 'cancelled' };
            }
            const current = snapshotRef.current;
            if (!current) return { status: 'unavailable' };
            const revision = history.getRevision();
            if (actionId === WORKFLOW_AUTHORING_ACTION_ID.draftEdit) {
                const parsed = WorkflowDraftEditInputV1Schema.safeParse(input);
                if (!parsed.success) return { status: 'refused', reason: 'invalid_parameters' };
                const changesTriggers = parsed.data.settings?.triggers !== undefined || parsed.data.triggerEdit !== undefined;
                const label = changesTriggers && !parsed.data.ops?.length
                    ? t('workflows.editor.history.triggers') : t('workflows.editor.history.agent');
                const result = editMountedDraft(parsed.data, label);
                if (result.status === 'applied' && caller?.actionCaller?.kind === 'session') setAgentEdit({
                    sourceGeneration: sourceGenerationRef.current, draftId: current.draft.draftId,
                    sessionId: caller.actionCaller.sessionId, state: 'applied', editRevision: history.getRevision(), revision: history.getRevision(),
                    changedBlockIds: result.changedBlockIds ?? [] });
                return result;
            }
            if (!canEditDefinition) return { status: 'refused', reason: 'workflow_draft_read_only' };
            try {
                if (actionId === WORKFLOW_AUTHORING_ACTION_ID.draftUndo) history.controls.undo();
                else if (actionId === WORKFLOW_AUTHORING_ACTION_ID.draftRedo) history.controls.redo();
                else return { status: 'unavailable' };
            } catch (error) {
                return { status: 'refused', reason: error instanceof WorkflowTriggerSnapshotRestoreError
                    ? error.code : 'history_restore_failed', draftRevision: history.getRevision() };
            }
            return { status: history.getRevision() === revision ? 'unchanged' : 'applied', draftRevision: history.getRevision() };
        },
    };
    const isLatestEdit = (edit: WorkflowEditorAgentEdit) => edit.sourceGeneration === sourceGenerationRef.current
        && edit.draftId === snapshotRef.current?.draft.draftId && edit.revision === history.getRevision();
    const settleAgentEdit = useEventCallback(async (edit: WorkflowEditorAgentEdit, direction: 'undo' | 'redo') => {
        // The Side Chat's Redo still holds the offer from before its Undo, so the edit is compared, not its last revision.
        if (!mountedRef.current || !presented || !agentEdit || !isLatestEdit(agentEdit)
            || agentEdit.sourceGeneration !== edit.sourceGeneration || agentEdit.draftId !== edit.draftId
            || agentEdit.sessionId !== edit.sessionId || agentEdit.editRevision !== edit.editRevision) return 'stale' as const;
        if (agentEdit.state !== (direction === 'undo' ? 'applied' : 'undone')) return 'unavailable' as const;
        const result = await mountedDraftActions.execute(
            direction === 'undo' ? WORKFLOW_AUTHORING_ACTION_ID.draftUndo : WORKFLOW_AUTHORING_ACTION_ID.draftRedo, {});
        if ('status' in result && result.status === 'refused' && result.reason === WorkflowTriggerSnapshotRestoreError.code) {
            return { refused: t('workflows.editor.historyRestoreRequiresSetup') };
        }
        if (!('status' in result) || result.status !== 'applied') return 'unavailable' as const;
        setAgentEdit({ ...agentEdit, state: direction === 'undo' ? 'undone' : 'applied', revision: history.getRevision() });
        if (direction === 'redo') setHighlightedBlockIds(edit.changedBlockIds);
        return 'done' as const;
    });
    /** The name the menu shares, read when chosen: a rename does not rebuild the menu. */
    const readShareName = React.useCallback(() => draftStore.get()?.name.trim() ?? '', [draftStore]);
    const editWithAgent = React.useCallback(async () => {
        if (!canEditDefinition || saved === null) return;
        const recordRef = workflowSideChatRecord(saved.definitionId);
        const sourceIsCurrent = captureSourceGeneration();
        const isCurrent = () => sourceIsCurrent() && (accountLifetime?.isCurrent() ?? true);
        if (pinnedAuthoringSession && sideChat) {
            const { sessionId, serverId } = pinnedAuthoringSession;
            const result = await openSideChatFromUi(executeSideChatAction, { sessionId, serverId }, {
                expectedAccountId: accountLifetime?.scope.accountId,
            }, recordRef, { requireSavedRecord: true });
            if (isSideChatOpenPresented(result) || !isCurrent()) return;
            if (result.status === 'unavailable' && result.reason !== 'not_found' && result.reason !== SIDE_CHAT_RECORD_MISMATCH) {
                presentSideChatOpenResult(result);
                return;
            }
            if (locallyCreatedSession?.sessionId === sessionId && locallyCreatedSession.serverId === serverId) {
                setAgentSession(current => current === locallyCreatedSession ? null : current);
            }
        }
        return openAgentAuthoring(buildWorkflowAgentAuthoringSeed({
            kind: 'edit',
            name: savedDraftRef.current?.name ?? readShareName(),
            definitionId: saved.definitionId,
            revision: saved.revision,
        }), { recordRef, onCreated: onAgentSessionCreated });
    }, [accountLifetime, canEditDefinition, captureSourceGeneration, onAgentSessionCreated,
        executeSideChatAction, locallyCreatedSession, openAgentAuthoring, pinnedAuthoringSession, readShareName, saved, sideChat]);
    React.useEffect(() => {
        if (savedRouteId === null || sourceDefinitionId === savedRouteId || savePending) return;
        if (routeDraftDirty) {
            // A Copy can have an acknowledged address before personal Where
            // saves. Follow it only when the outstanding draft can reopen there.
            if (activeSaveFailure === undefined || !canRecoverCurrentDraft()) {
                setSavedRouteId(null);
                return;
            }
            if (!nativeEditorRoute) draftNavigation.allowSavedNavigation();
        }
        // Create and saved URLs share one dynamic native screen. Update its
        // parameters in place and retire any entry intent or seed for the previous document.
        if (nativeEditorRoute) {
            router.setParams({ id: savedRouteId, intent: undefined, agentRevisionSeedId: undefined, debugRunSeedId: undefined });
        } else {
            router.replace(createWorkflowDefinitionRoute(savedRouteId, props.accountLifetime?.scope.serverId) as never);
        }
    }, [activeSaveFailure, canRecoverCurrentDraft, draftNavigation.allowSavedNavigation, nativeEditorRoute, routeDraftDirty,
        router, savePending, savedRouteId, sourceDefinitionId, accountLifetime]);
    const handleCopyTo: PageHeaderMenuAction['onSelect'] = React.useCallback((intent) => {
        const lifetime = accountLifetime;
        if (saved === null || !accessResolved || savePending || !lifetime?.isCurrent()) return;
        showWorkflowCopyTo({ lifetime, readSaved: async () => saved,
            sourceIsCurrent: captureSourceGeneration(), anchor: intent?.anchor,
            onCopied: id => router.push(createWorkflowDefinitionRoute(id, lifetime.scope.serverId) as never),
        });
    }, [accountLifetime, accessResolved, captureSourceGeneration, router, saved, savePending]);
    const menuActions = React.useMemo((): readonly PageHeaderMenuAction[] => {
        const actions: PageHeaderMenuAction[] = [];
        if (saved !== null && activeAccountScope) actions.push({ id: 'mentionInComposer', title: t('entityDragDrop.composer.mentionInComposer'),
            testID: 'workflow-editor-menu-mention-in-composer',
            onSelect: async () => { await mention({ kind: 'workflow', scope: activeAccountScope, workflowId: saved.definitionId }, readShareName() || t('workflows.page.untitled')); } });
        if (saved !== null && accessResolved) actions.push({ id: 'copyTo', title: t('artifacts.browser.actions.copyTo'),
            testID: 'workflow-editor-menu-copy-to', opensChooser: true, disabled: savePending,
            onSelect: handleCopyTo });
        if (saved?.definition.purpose === 'test' && accountLifetime) actions.push({ id: 'add-to-suite', title: t('workflowSuites.page.addToSuite'),
            testID: 'workflow-editor-menu-add-to-suite', opensChooser: true,
            onSelect: (intent) => showAddTestToSuite({ lifetime: accountLifetime, anchor: intent?.anchor,
                test: { workflowRef: saved.definitionId, name: saved.metadata.title, inputs: saved.definition.inputs }, onOpen: route => router.pushRetainingCurrent(route as never) }) });
        if (saved !== null && currentStoreCopyUpdate !== null) {
            if (currentStoreCopyUpdate.state === 'update_available' || currentStoreCopyUpdate.state === 'needs_choice') {
                if (currentStoreCopyUpdate.state === 'needs_choice') actions.push({ id: 'storeUpdateKeepSeparate',
                    title: t('common.keep'), testID: 'workflow-editor-menu-store-update-keep-separate',
                    disabled: !canEditDefinition || routeDraftDirty || storeCopyUpdatePending,
                    loading: storeCopyUpdatePending, onSelect: () => applyStoreCopyUpdate('copy_separate') });
                if (currentStoreCopyUpdate.state === 'needs_choice') actions.push({ id: 'storeUpdate', title: t('common.update'), testID: 'workflow-editor-menu-store-update',
                    disabled: !canEditDefinition || routeDraftDirty || storeCopyUpdatePending,
                    loading: storeCopyUpdatePending, onSelect: () => applyStoreCopyUpdate('replace') });
            } else if (currentStoreCopyUpdate.state === 'unreachable') {
                actions.push({ id: 'storeUpdateRetry', title: t('common.retry'), testID: 'workflow-editor-menu-store-update-retry',
                    subtitle: storeCopyRefusal ?? undefined, disabled: storeCopyUpdatePending, loading: storeCopyUpdatePending,
                    onSelect: retryStoreCopyCheck });
            } else if (storeCopyRefusal !== null) {
                actions.push({ id: 'storeUpdateUnavailable', title: t('common.update'),
                    testID: 'workflow-editor-menu-store-update-unavailable', disabled: true,
                    subtitle: storeCopyRefusal,
                    onSelect: () => {} });
            }
        }
        // A saved workflow is an Artifact; Share opens the one document share sheet (07 S7/S8, INT I2).
        if (saved !== null) {
            // Wide layouts carry Edit with an agent as the header's quiet action instead (07 §3).
            if (canEditDefinition && !detailsPaneAvailable) actions.push({ id: 'agent', title: t('workflows.authoring.edit'), testID: 'workflow-editor-menu-agent',
                onSelect: async () => { await editWithAgent(); } });
            actions.push({
                id: 'share',
                title: t('workflows.destination.rowMenu.share'),
                testID: 'workflow-editor-menu-share',
                onSelect: (intent) => {
                    const connections = definitionAccess === 'owner' ? readPrivateWorkflowShareConnections(savedDraftRef.current,
                        getProviderCatalogSnapshot(activeAccountScope)?.catalog) : [];
                    const [first] = connections;
                    const ownerNote = !first ? undefined
                        : connections.length === 1 ? t('shareSheet.documents.notes.privateWorkflowConnection', first)
                            : t('shareSheet.documents.notes.privateWorkflowConnections', { count: connections.length });
                    showDocumentShareSheet({
                        anchor: intent?.anchor,
                        kind: 'workflow-definition.v1',
                        ...(activeAccountScope ? { scope: activeAccountScope } : {}),
                        artifactId: saved.definitionId,
                        ownerNote,
                        name: readShareName() || t('workflows.page.untitled'),
                        subtitle: savedDraftRef.current
                            ? t('workflows.examples.stepCount', { count: countWorkflowStepsV1(savedDraftRef.current.blocks) }) : undefined,
                        linkPath: createWorkflowDefinitionRoute(saved.definitionId),
                        // "Send a copy instead" is the existing JSON export (INT I2).
                        onSendCopy: () => editorCommandsRef.current?.exportJson(),
                    });
                },
            });
        }
        actions.push({
            id: 'export',
            title: t('workflows.exportJson'),
            testID: 'workflow-editor-menu-export',
            onSelect: () => editorCommandsRef.current?.exportJson(),
        });
        actions.push(...workflowClipboardMenuActions('workflow-editor', handleCopyDocument,
            canEditDefinition ? handlePasteWorkflow : undefined));
        if (canEditDefinition && saved !== null && accountLifetime) actions.push({
            id: 'copyToRepository',
            title: t('workflows.destination.repository.copy'),
            testID: 'workflow-editor-menu-copy-to-repository',
            disabled: routeDraftDirty || savePending,
            onSelect: () => showWorkflowRepositoryCopySheet({ definitionId: saved.definitionId, lifetime: accountLifetime }),
        });
        // Destructive operations close the menu, never open it (DESIGN-9 N46), as a group of their own.
        if (saved === null && canEditDefinition) actions.push({ id: 'discard', title: t('common.discard'),
            testID: 'workflow-editor-menu-discard', disabled: savePending, destructive: true, category: 'remove',
            onSelect: () => presentDraftCommand(WORKFLOW_AUTHORING_ACTION_ID.draftDiscard, t('common.discard')) });
        if (canManagePersonalTriggers && saved !== null && routeDraftDirty) actions.push({ id: 'discardChanges',
            title: t('common.discardChanges'), testID: 'workflow-editor-menu-discard-changes', disabled: savePending,
            destructive: true, category: 'remove', onSelect: () => presentDraftCommand(WORKFLOW_AUTHORING_ACTION_ID.draftDiscard, t('common.discardChanges')) });
        if (canEditDefinition && saved !== null) {
            actions.push({
                id: 'delete',
                title: t('workflows.page.deleteWorkflow'),
                testID: 'workflow-editor-menu-delete',
                destructive: true, category: 'remove',
                disabled: deletePending,
                onSelect: () => handleDelete(),
            });
        }
        return actions;
    }, [accountLifetime, activeAccountScope, accessResolved, applyStoreCopyUpdate, canEditDefinition, compareStoreCopyUpdate, detailsPaneAvailable,
        canManagePersonalTriggers, definitionAccess, editWithAgent, handleCopyDocument, handleDelete, handleCopyTo, handlePasteWorkflow, mention, presentDraftCommand, readShareName,
        currentStoreCopyUpdate, routeDraftDirty, router, savePending, deletePending, saved, storeCopyRefusal, storeCopyUpdatePending]);

    React.useEffect(() => {
        if (newSource?.requestImport !== true || importRequestedRef.current) return;
        importRequestedRef.current = true;
        if (newSource.importFromLink === true) openWorkflowText(async () => takeWorkflowImportLink());
        else handleImportJson();
    }, [handleImportJson, newSource, openWorkflowText]);

    const onTriggerEditSeedApplied = useEventCallback<Parameters<NonNullable<React.ComponentProps<typeof WorkflowTriggerSection>['onEditSeedApplied']>>, void>((trigger, seed) => {
        const current = snapshotRef.current;
        if (current) snapshotRef.current = { ...current, triggers: triggers.captureSnapshot(undefined, {
            triggerId: seed.triggerId, revision: seed.expectedTriggerRevision, trigger,
        }) };
    });
    // More settings' Priority, Concurrency limit, and Q11 Post a summary are the trigger set's context: one trigger-draft edit, one Undo step.
    const onChangeTriggerDispatch = useEventCallback((patch: Pick<WorkflowTriggerSetContextDraft, 'priority' | 'maxActiveRuns'>) => {
        onChangeTriggerDraft(editWorkflowTriggerDraft(triggers.readDraft(), { kind: 'setContext', context: patch }));
    });
    const canUndoRemoval = useEventCallback(() => canEditDefinition);
    const offerRemovalUndo = useEventCallback((title: string, restore: (
        current: WorkflowEditorSnapshot,
        readCurrent: () => WorkflowEditorSnapshot | null,
        offerAgain: () => void,
    ) => void) => {
        const draftId = snapshotRef.current?.draft.draftId;
        if (draftId === undefined || !accountLifetime?.isCurrent()) return;
        const sourceIsCurrent = captureSourceGeneration();
        const readCurrent = () => {
            const current = snapshotRef.current;
            return sourceIsCurrent() && accountLifetime.isCurrent() && current?.draft.draftId === draftId ? current : null;
        };
        const publish = () => publishPresentationNotice({
            key: `workflow-draft-removal:${draftId}`,
            severity: 'info',
            message: t('workflows.editor.removedBlock', { block: title }),
            emphasis: title,
            undo: { label: t('workflows.editor.undo'), run: () => {
                const current = readCurrent();
                if (current) return restore(current, readCurrent, publish);
            } },
        });
        publish();
    });
    const restoreRemovedBlock = useEventCallback((
        current: WorkflowEditorSnapshot,
        readCurrent: () => WorkflowEditorSnapshot | null,
        offerAgain: () => void,
        removal: WorkflowBlockRemoval | WorkflowSuiteTestRemoval,
        change: NonNullable<ReturnType<typeof history.readLatestChange>>,
        revision: number,
    ) => {
        if (!canEditDefinition) return;
        if (history.getRevision() === revision) {
            history.controls.undo();
            return;
        }
        const apply = (latest: WorkflowEditorSnapshot, restored: WorkflowEditorDraft) => {
            if (restored === latest.draft) return;
            const { before, after } = change;
            const finalOutput = latest.draft.finalOutput === after.draft.finalOutput
                || pluginJsonValuesEqual(latest.draft.finalOutput, after.draft.finalOutput)
                ? before.draft.finalOutput : latest.draft.finalOutput;
            const observationFingerprint = latest.draft.observationFingerprint === after.draft.observationFingerprint
                || pluginJsonValuesEqual(latest.draft.observationFingerprint, after.draft.observationFingerprint)
                ? before.draft.observationFingerprint : latest.draft.observationFingerprint;
            const draft = restored.purpose === 'suite' && !('suiteTestIndex' in removal)
                ? refreshSuiteBrowserSizeExecution(restored) : restored;
            changeSnapshot({ draft: { ...draft, finalOutput, observationFingerprint } }, t('workflows.editor.undo'), true, true);
        };
        if (!('suiteTestIndex' in removal)) {
            apply(current, restoreWorkflowBlock(current.draft, removal));
            return;
        }
        const result = undoWorkflowSuiteTest(() => canUndoRemoval() ? readCurrent()?.draft ?? null : null, removal,
            workflowRef => readSuiteTestInputs(workflowRef, { accountLifetime }));
        const finish = (outcome: WorkflowSuiteTestUndoResult) => {
            const latest = readCurrent();
            if (!latest || !canUndoRemoval() || outcome.kind === 'inactive') return;
            if (outcome.kind === 'updated') apply(latest, outcome.draft);
            else {
                if (outcome.reason === 'unreadable') offerAgain();
                void Modal.alert(workflowBlockReferenceLabel(removal.leaf), describeSuiteTestRefusal(outcome.reason));
                return outcome;
            }
        };
        return result instanceof Promise ? result.then(finish) : finish(result);
    });
    const onBlockRemoved = useEventCallback((removal: WorkflowBlockRemoval) => {
        const change = history.readLatestChange();
        if (change === undefined || change.after !== snapshotRef.current) return;
        const revision = history.getRevision();
        offerRemovalUndo(workflowBlockReferenceLabel(removal.block),
            (current, readCurrent, offerAgain) => restoreRemovedBlock(current, readCurrent, offerAgain, removal, change, revision));
    });
    const restoreRemovedTrigger = useEventCallback((settings: Partial<Pick<WorkflowEditorSnapshot, 'triggers' | 'incompleteTriggers'>>) => {
        const result = editMountedDraft({ expectedDraftRevision: history.getRevision(), settings }, t('workflows.editor.undo'));
        if (result.status === 'refused') {
            void Modal.alert(t('workflows.editor.undo'), formatWorkflowProblemMessage(new WorkflowActionError({
                message: result.reason, rawCode: result.reason,
            })));
        }
    });
    const onRemoveTriggerRow = useEventCallback<Parameters<NonNullable<React.ComponentProps<typeof WorkflowTriggerSection>['onRemoveRow']>>, void>((row, rowKey, title) => {
        const current = snapshotRef.current;
        if (current === null) return;
        const matchesTrigger = (candidate: WorkflowEditorSnapshot['triggers']['rows'][number]) => row.kind === 'saved'
            ? candidate.identity.triggerId === row.triggerId : candidate.identity.clientId === row.clientId;
        const matchesPending = (candidate: WorkflowEditorSnapshot['incompleteTriggers']['pending'][number]) =>
            row.kind === 'new' && candidate.clientId === row.clientId;
        const triggerIndex = current.triggers.rows.findIndex(matchesTrigger);
        const pendingIndex = current.incompleteTriggers.pending.findIndex(matchesPending);
        const trigger = current.triggers.rows[triggerIndex];
        const pending = current.incompleteTriggers.pending[pendingIndex];
        if (trigger === undefined && pending === undefined) return;
        const { [rowKey]: incompleteEdit, ...remainingEdits } = current.incompleteTriggers.edits;
        const settings = {
            ...(trigger === undefined ? {} : { triggers: triggers.captureSnapshot(removeWorkflowTriggerRow(triggers.readDraft(), row)) }),
            incompleteTriggers: { edits: remainingEdits, pending: current.incompleteTriggers.pending.filter(item => !matchesPending(item)) },
        };
        const result = editMountedDraft({ expectedDraftRevision: history.getRevision(), settings }, t('workflows.editor.history.triggers'));
        if (result.status !== 'applied') return;
        offerRemovalUndo(title, latest => {
            const { pending: latestPending, edits } = latest.incompleteTriggers;
            const rows = latest.triggers.rows;
            if (rows.some(matchesTrigger) || latestPending.some(matchesPending)) return;
            restoreRemovedTrigger({
                ...(trigger === undefined ? {} : { triggers: { ...latest.triggers,
                    rows: [...rows.slice(0, triggerIndex), trigger, ...rows.slice(triggerIndex)],
                } }),
                incompleteTriggers: {
                    pending: pending === undefined ? latestPending
                        : [...latestPending.slice(0, pendingIndex), pending, ...latestPending.slice(pendingIndex)],
                    edits: incompleteEdit === undefined ? edits : { ...edits, [rowKey]: incompleteEdit },
                },
            });
        });
    });
    const companionExecution = useMountedActionExecution(activeAccountScope);
    const editCompanionTrigger = useEventCallback(async (
        patch: Pick<WorkflowDraftEditInputV1, 'triggerEdit'> | { settings: { triggers: JsonValue } },
        title: string,
        caller: Parameters<WorkflowCompanionAddTrigger>[2],
    ) => {
        const current = snapshotRef.current;
        if (current === null || !accountLifetime?.isCurrent()) return false;
        const sourceIsCurrent = captureSourceGeneration();
        try {
            const result = await callWorkflowAction({
                actionId: WORKFLOW_AUTHORING_ACTION_ID.draftEdit, accountLifetime,
                input: { scope: accountLifetime.scope, draftId: current.draft.draftId,
                    expectedDraftRevision: history.getRevision(), ...patch },
                parseResult: parseMountedWorkflowDraftMutation,
                ...(caller ? { context: { ...caller.context, executeChildAction: (actionId, input) =>
                    caller.invocation.execute(companionExecution, actionId, input) } } : {}),
            });
            if (!sourceIsCurrent() || !accountLifetime.isCurrent()) return false;
            if ('status' in result && (result.status === 'applied' || result.status === 'unchanged')) return result.status === 'applied';
            throw new WorkflowActionError({ message: 'workflow_draft_unavailable', rawCode: 'workflow_draft_unavailable' });
        } catch (error) {
            if (caller) throw error;
            if (sourceIsCurrent() && accountLifetime.isCurrent()) void Modal.alert(title, formatWorkflowProblemMessage(error));
            return false;
        }
    });
    const onAddTriggerWhen: WorkflowCompanionAddTrigger = useEventCallback(async (when, seed, caller) => {
        const addition = prepareWorkflowTriggerWhenAddition({ draft: triggers.readDraft(), when, seed });
        const patch = addition.kind === 'complete'
            ? { settings: { triggers: projectNativeJsonValueForTransport(triggers.captureSnapshot(addition.draft)) } }
            : addition.row.nativeEvent ? { triggerEdit: { kind: 'stageMachineEvent' as const, clientId: addition.clientId, nativeEvent: addition.row.nativeEvent } }
                : addition.row.deploymentEvent ? { triggerEdit: { kind: 'stageDeploymentEvent' as const, clientId: addition.clientId,
                    deploymentEvent: addition.row.deploymentEvent } } : null;
        if (patch && await editCompanionTrigger(patch, t('workflows.events.addToWorkflow'), caller)) return addition.clientId;
    });
    const canUndoAddedTrigger = React.useCallback((clientId: string) => (
        triggers.draft.adds.some(add => add.clientId === clientId)
        || triggers.incomplete.pending.some(row => row.clientId === clientId)
    ), [triggers.draft.adds, triggers.incomplete.pending]);
    const onUndoAddedTrigger: WorkflowCompanionUndoTrigger = useEventCallback((clientId, caller) =>
        editCompanionTrigger({ triggerEdit: { kind: 'removeAdded', clientId } }, t('workflows.editor.undo'), caller));
    const onChangeIncompleteTriggers = useEventCallback((update: Parameters<typeof triggers.updateIncomplete>[0]) => {
        const current = snapshotRef.current;
        if (current === null) return;
        editMountedDraft({ expectedDraftRevision: history.getRevision(), settings: {
            incompleteTriggers: update(current.incompleteTriggers),
        } }, t('workflows.editor.history.triggers'));
    });
    const triggerIncomplete = React.useMemo(() => ({ state: triggers.incomplete, onChange: onChangeIncompleteTriggers,
        onChangeWithDraft: onChangeTriggerDraft }), [triggers.incomplete, onChangeIncompleteTriggers, onChangeTriggerDraft]);
    const startContext = definitionDraftSeed?.startContext;
    const retainedEvent = definitionDraftSeed?.retainedEvent;
    const savedDefinitionId = saved?.definitionId;
    const triggerBodyProps = React.useMemo(() => {
        if (!canManagePersonalTriggers || draftId === null || !accessResolved || contentScopeKey !== accountScopeKey) return null;
        // One trigger owner, two presentations: the When card (Steps) and the When clause (Sentence).
        const section = {
            accountLifetime: props.accountLifetime,
            testIDPrefix: 'workflow-editor',
            startContext,
            retainedEvent,
            workflowDefinitionId: savedDefinitionId,
            set: triggers.set,
            sessionRows: triggers.sessionRows,
            draft: triggers.draft,
            scheduleModes: triggers.scheduleModes,
            inputText: triggers.inputText,
            onEditSeedApplied: onTriggerEditSeedApplied,
            onChangeDraft: onChangeTriggerDraft,
            status: triggers.status,
            onRetry: triggers.retry,
            whereTarget: projectTarget,
            whereSummary,
            onRemoveRow: onRemoveTriggerRow,
            inputs: triggerInputs,
            stepsUnsavedSource: stepsUnsavedStore,
            incomplete: triggerIncomplete,
        } satisfies React.ComponentProps<typeof WorkflowTriggerSection>;
        const triggerRows = projectWorkflowTriggerRows(triggers.set, triggers.draft);
        const dispatch = readWorkflowTriggerDispatch(triggers.set, triggers.draft);
        return {
            onSave: saveFromUi,
            triggersSummary: triggers.summary,
            triggersOff: triggers.set?.enabled === false && !triggers.sessionRows.some(row => row.trigger.enabled),
            ...(triggerRows.length === 0 ? {} : {
                triggerDispatch: {
                    priority: dispatch.priority,
                    maxActiveRuns: dispatch.maxActiveRuns,
                    onChange: onChangeTriggerDispatch,
                },
            }),
            onAddTriggerWhen,
            hasTriggerRow: triggers.hasTriggerRow,
            canUndoAddedTrigger,
            onUndoAddedTrigger,
            resultDecides: formatTriggerResultDecides(triggerRows.map((row) => row.trigger)),
            triggersSection: <WorkflowEditorTriggerSection draftStore={bodyDraftStore} {...section} />,
            triggersSentence: <WorkflowEditorTriggerSection draftStore={bodyDraftStore} {...section} presentation="sentence" />,
        };
    }, [
        accessResolved,
        accountScopeKey,
        bodyDraftStore,
        canManagePersonalTriggers,
        canUndoAddedTrigger,
        contentScopeKey,
        draftId,
        whereSummary,
        onAddTriggerWhen,
        onChangeTriggerDispatch,
        onChangeTriggerDraft,
        onTriggerEditSeedApplied,
        onUndoAddedTrigger,
        projectTarget,
        props.accountLifetime,
        onRemoveTriggerRow,
        retainedEvent,
        saveFromUi,
        savedDefinitionId,
        startContext,
        stepsUnsavedStore,
        triggerIncomplete,
        triggerInputs,
        triggers.draft,
        triggers.scheduleModes,
        triggers.inputText,
        triggers.hasTriggerRow,
        triggers.retry,
        triggers.sessionRows,
        triggers.set,
        triggers.status,
        triggers.summary,
    ]);

    // The private seed this editor opened belongs to another Account now. There
    // is no id to re-open it under this one and no honest way to keep showing
    // it, so the editor states that rather than presenting the previous
    // Account's prompts with this Account's Save.
    if (privateSeedWithdrawn || (routeSavedSourceIsCurrent && agentSeedId !== null && agentSeedState.lifetime !== null
        && !agentSeedState.lifetime.isCurrent())) {
        return (
            <SurfaceStateCard replacesContent
                testID="workflow-editor-account-changed"
                kind="unavailable"
                title={t('workflows.editor.accountChangedTitle')}
                reason={t('workflows.editor.accountChangedBody')}
                accessibilitySemantics="status"
            />
        );
    }
    // A reloaded private seed needs its device draft until the first Save
    // supplies the definition for route promotion.
    if (deviceDraft.recovered === null
        && ((privateDraftSeedUnavailable && saved === null) || (routeSavedSourceIsCurrent && agentSeedId !== null && agentSeed === null))) {
        return <WorkflowMissingDefinitionState testID="workflow-editor-draft-unavailable"
            source={privateDraftSeedUnavailable ? 'unsaved-copy' : 'definition'}
            onOpenCollection={() => openSection('/workflows', true)} />;
    }
    // Preserve the owner's typed reason; a transport failure alone is not
    // proof the definition is unavailable or deleted.
    if (hydrationFailure !== null) {
        const problem = resolveWorkflowProblemPresentation(hydrationFailure.error, 'definition');
        if (problem.missingDefinition) {
            return <WorkflowMissingDefinitionState onOpenCollection={() => openSection('/workflows', true)} />;
        }
        return (
            <SurfaceStateCard
                testID="workflow-editor-error"
                kind={problem.code === 'content_unavailable' || problem.code === 'history_not_readable' ? 'unavailable' : 'error'}
                title={problem.title}
                reason={problem.message}
                action={problem.repairLabel === null ? undefined : { label: problem.repairLabel, onPress: retryHydration }}
                accessibilitySemantics={problem.accessibilitySemantics}
            />
        );
    }
    // A reviewed copy is single-use. Returning here through history must say the
    // copy is gone rather than silently presenting an empty draft as if it were
    // the Run the person asked to review.
    if (reviewedRunSeedId !== null && reviewedRunSeed === null && deviceDraft.recovered === null) {
        return <WorkflowMissingDefinitionState testID="workflow-editor-reviewed-run-missing" />;
    }
    if (recoveryPending || draftId === null || !accessResolved || contentScopeKey !== accountScopeKey) {
        // Account-private content cannot be held over as last-known-good across
        // an Account change, so this states that the workflow is opening rather
        // than showing a blank page with no explanation.
        return (
            <SurfaceStateCard
                testID="workflow-editor-loading"
                kind="loading"
                title={t('workflows.editor.loadingTitle')}
                accessibilitySemantics="status"
            />
        );
    }

    const addedTriggerKinds = triggers.draft.adds.map(row => environmentTriggerKind(row.trigger,
        definitionDraftSeed?.scheduleEnvironment, definitionDraftSeed?.shareDeployTrigger));
    const scheduleNotice = addedTriggerKinds.includes('schedule')
        ? readEnvironmentScheduleAuthoring(definitionDraftSeed?.scheduleEnvironment, 'schedule', triggers.set,
            addedTriggerKinds.some(kind => kind !== 'schedule')).notice : undefined;
    return (
        <WorkflowEventValueContext.Provider value={eventValueContext}>
        <View style={styles.root}>
            {presented ? <WorkflowEditorCurrentContext draftStore={bodyDraftStore} scope={authoringHost.sessionBindingScope}
                workflowId={saved?.definitionId} view={view} selectedBlockId={selection.selectedBlockId}
                agentEdit={agentEdit !== null && isLatestEdit(agentEdit) && (agentEdit.state === 'undone' || routeDraftDirty) ? agentEdit : null}
                settleAgentEdit={settleAgentEdit} /> : null}
            {deletePending ? <SurfaceStateCard testID="workflow-editor-deleting" size="line" kind="loading"
                title={t('status.working')} reason={t('workflows.page.deleteWorkflow')} accessibilitySemantics="status" /> : null}
            {deviceDraft.failed || warnPrivateRecovery || triggerRecoveryIssue !== null ? <SurfaceStateCard
                testID="workflow-editor-device-draft-warning" size="line" kind="warning"
                title={t(triggerRecoveryIssue !== null ? 'workflows.page.sections.whenTitle'
                    : deviceDraft.failed ? 'workflows.save.deviceDraftUnavailable' : 'workflows.save.deviceDraftPrivateValues')}
                reason={triggerRecoveryIssue === null ? undefined : t(triggerRecoveryIssue === 'changed'
                    ? 'workflows.save.triggerDraftChanged' : triggerRecoveryIssue === 'pending'
                        ? 'workflows.save.triggerDraftWaiting' : 'workflows.save.triggerDraftRestoreFailed')}
                accessibilitySemantics="status"
                {...(triggerRecoveryIssue === 'pending' ? { action: {
                    label: t('common.retry'), disabled: triggers.status === 'loading', testID: 'workflow-editor-recovery-retry',
                    onPress: triggers.retry,
                } } : triggerRecoveryIssue !== null && canManagePersonalTriggers && saved !== null ? { action: {
                    label: t('common.discardChanges'), disabled: savePending, testID: 'workflow-editor-recovery-discard',
                    onPress: () => presentDraftCommand(WORKFLOW_AUTHORING_ACTION_ID.draftDiscard, t('common.discardChanges')),
                } } : {})}
            /> : null}
            {editability === undefined ? null : <SurfaceStateCard
                testID="workflow-editor-legacy-read-only"
                kind="warning"
                size="line"
                title={t(`workflows.issue.${editability.issue.code}`)}
                accessibilitySemantics="status"
            />}
            {saved !== null && (currentStoreCopyUpdate?.state === 'update_available' || currentStoreCopyUpdate?.state === 'needs_choice') ? <SurfaceStateCard
                testID="workflow-editor-store-update-notice" size="line" kind="empty" iconName="info"
                title={t(currentStoreCopyUpdate.state === 'needs_choice'
                    ? 'workflows.save.storeUpdateAvailableEdited' : 'workflows.save.storeUpdateAvailable',
                    { version: currentStoreCopyUpdate.latestVersion })}
                reason={routeDraftDirty ? t('workflows.save.storeUpdateSaveFirst')
                    : triggerBodyProps?.triggerDispatch !== undefined ? t('workflows.save.storeUpdateTriggers') : undefined}
                accessibilitySemantics="status"
                secondaryAction={currentStoreCopyUpdate.state === 'update_available' ? { label: t('workflows.save.compare'),
                    testID: 'workflow-editor-store-update-compare',
                    disabled: routeDraftDirty || storeCopyUpdatePending, busy: storeCopyUpdatePending,
                    onPress: compareStoreCopyUpdate } : undefined}
                action={{ label: t(currentStoreCopyUpdate.state === 'needs_choice' ? 'workflows.save.compare' : 'common.update'),
                    testID: currentStoreCopyUpdate.state === 'needs_choice' ? 'workflow-editor-store-update-compare' : 'workflow-editor-store-update-apply',
                    disabled: !canEditDefinition || routeDraftDirty || storeCopyUpdatePending,
                    busy: storeCopyUpdatePending,
                    onPress: currentStoreCopyUpdate.state === 'needs_choice' ? compareStoreCopyUpdate : () => applyStoreCopyUpdate('replace') }}
            /> : saved !== null && storeCopyRefusal !== null ? <SurfaceStateCard
                    testID="workflow-editor-store-update-unavailable" size="line"
                    kind={currentStoreCopyUpdate?.state === 'restricted' ? 'denied' : 'unavailable'}
                    title={currentStoreCopyUpdate && 'failure' in currentStoreCopyUpdate && currentStoreCopyUpdate.failure
                        ? resolveWorkflowProblemPresentation(currentStoreCopyUpdate.failure).title : t('common.update')}
                    reason={storeCopyRefusal}
                    accessibilitySemantics="status"
                    action={currentStoreCopyUpdate?.state === 'unreachable' ? { label: t('common.retry'),
                        testID: 'workflow-editor-store-update-retry', disabled: storeCopyUpdatePending,
                        busy: storeCopyUpdatePending, onPress: retryStoreCopyCheck } : undefined}
                /> : null}
            {/* The editor body owns this page's one scroll, because it also owns
                the pinned command surface that must stay on screen while the
                authored document scrolls beneath it. */}
            {scheduleNotice ? <Text>{scheduleNotice}</Text> : null}
            <WorkflowEditorBody
                triggerEvents={triggers.triggerEvents}
                replacedTriggerEvents={canEditDefinition ? triggers.replacedTriggerEvents : undefined}
                createOwnerField={sourceKind === 'new' && saved === null && !hasStoreBundle && activeAccountScope ? <ArtifactCreateOwnerField
                    serverId={activeAccountScope.serverId} testID="workflow-editor:create-owner" owner={createOwner}
                    onChange={setCreateOwner} disabled={savePending} /> : undefined}
                approvals={approvals}
                accountLifetime={props.accountLifetime}
                draftStore={bodyDraftStore}
                headerMeta={originFact}
                saveStepIssues={typeof activeSaveFailure === 'object' && activeSaveFailure?.kind === 'definition_refused'
                    ? activeSaveFailure.stepIssues : undefined}
                onBack={draftNavigation.requestBack}
                onBlockRemoved={onBlockRemoved}
                focusNameOnMount={newSource !== null && (catalogSeed !== undefined || newSource.exampleKey !== undefined)}
                documentPresentation={documentPresentation}
                {...(!canEditDefinition || saved === null || !detailsPaneAvailable ? {} : { onEditWithAgent: editWithAgent, agentChatOpen })}
                debugRun={debugRun}
                debugRerun={debugRerun}
                {...(debugRunSeed === null ? {} : {
                    onSelectDebugOccurrence: selectDebugOccurrence,
                    reviewNotice: (
                        <View style={styles.debugNotice}>
                            <WorkflowDebugRunBar testID="workflow-editor-debug-run-notice"
                                detail={[debugBlockRemoved
                                    ? t('workflows.editor.removedBlock', { block: debugRunSeed.stepLabel })
                                    : debugChildSource === undefined
                                        ? t('workflows.run.debugRun.failedAt', { step: debugRunSeed.stepLabel })
                                        : t('workflows.run.failedStepOnlySentence', { step: debugRunSeed.stepLabel }),
                                    ...(debugCallerRemoved ? [t('workflows.editor.removedBlock',
                                        { block: debugCaller === null ? debugCallerId ?? '' : workflowBlockReferenceLabel(debugCaller) })] : []),
                                    ...(!debugBlockRemoved && debugReplayEligible && debugRunSeed.testStep === undefined
                                        ? [t('workflows.run.debugRun.reuseNote')] : [])].join(' ')}
                                // The draft stays as it is; only the Run shown over it goes.
                                onExit={() => router.setParams({ debugRunSeedId: undefined })}
                                rerun={debugRerun}
                                {...(debugChildSource === undefined ? {} : { links: <>
                                    <TextLinkButton testID="workflow-editor-debug-open-child-attempt" label={t('workflows.events.openRun')} size="meta"
                                        onPress={() => {
                                            const lifetime = debugRunSeedState.lifetime;
                                            if (!lifetime?.isCurrent()) return;
                                            router.push(createWorkflowInvocationRoute(
                                                debugRunSeed.sourceRunId, debugRunSeed.sourceAttemptId, lifetime.scope.serverId,
                                            ) as never);
                                        }} />
                                    <TextLinkButton testID="workflow-editor-debug-open-child-workflow" label={t('workflows.run.openWorkflow')} size="meta"
                                        onPress={() => {
                                            const lifetime = debugRunSeedState.lifetime;
                                            if (!lifetime?.isCurrent()) return;
                                            const href = parseWorkflowDefinitionRefV1(debugChildSource)?.kind === 'repo'
                                                ? createRepositoryWorkflowEditorRoute({ project: debugRunSeed.project, workflow: debugChildSource }, lifetime, true)
                                                : createWorkflowDefinitionRoute(debugChildSource, lifetime.scope.serverId);
                                            router.push(href as never);
                                        }} />
                                </> })} />
                            <WorkflowStartRefusal refusal={rerunFromHere.refusal} testID="workflow-editor-debug-refusal" />
                        </View>
                    ),
                    onBackToRun: () => {
                        const lifetime = debugRunSeedState.lifetime;
                        if (!lifetime?.isCurrent()) return;
                        const route = debugBlockRemoved && debugRun !== null
                            ? createWorkflowInvocationRoute(debugRun.runId, debugRun.sourceAttemptId, lifetime.scope.serverId)
                            : createWorkflowRunRoute(debugRunSeed.sourceRunId, lifetime.scope.serverId);
                        router.push(route as never);
                    },
                })}
                {...(reviewedRunSeed === null ? {} : {
                    reviewNotice: (
                        <ItemGroup>
                            <Item
                                testID="workflow-editor-reviewed-copy-notice"
                                title={t('workflows.page.reviewedCopyTitle')}
                                subtitle={t('workflows.page.reviewedCopyBody')}
                                subtitleLines={0}
                                showChevron={false}
                            />
                        </ItemGroup>
                    ),
                    onBackToRun: () => {
                        if (!reviewedRunSeedState.lifetime?.isCurrent()) return;
                        router.push(createWorkflowRunRoute(reviewedRunSeed.sourceRunId, reviewedRunSeedState.lifetime.scope.serverId) as never);
                    },
                })}
                authoringFacts={authoringHost.authoringFacts}
                existingSessions={authoringHost.existingSessions}
                sessionOptionsStatus={authoringHost.sessionOptionsStatus}
                onRetrySessionOptions={authoringHost.retrySessionOptions}
                sessionDropCandidates={authoringHost.sessionDropCandidates}
                sessionBindingScope={authoringHost.sessionBindingScope}
                onSessionOptionsDemandChange={authoringHost.onSessionOptionsDemandChange}
                mountedDraftActions={mountedDraftActions}
                composerScope={authoringHost.composerScope}
                commandsRef={editorCommandsRef}
                onChange={(next, label, committed) => {
                    if (!canEditDefinition) return;
                    let editLabel = label;
                    if (editLabel === undefined) {
                        const previousBlocks = walkWorkflowBlocks(bodyDraftStore.get().blocks);
                        const nextBlocks = walkWorkflowBlocks(next.blocks);
                        const edit = selectWorkflowAnnouncement(
                            { ...EMPTY_WORKFLOW_ANNOUNCEMENT_STATE, blockIds: previousBlocks.map((block) => block.id) },
                            { ...EMPTY_WORKFLOW_ANNOUNCEMENT_STATE, blockIds: nextBlocks.map((block) => block.id) },
                        );
                        editLabel = edit === null ? t('workflows.editor.history.edited') : formatWorkflowAnnouncement(edit, (id) => {
                            const block = nextBlocks.find((entry) => entry.id === id) ?? previousBlocks.find((entry) => entry.id === id);
                            return block === undefined ? id : workflowBlockReferenceLabel(block);
                        });
                    }
                    changeSnapshot({ draft: next }, editLabel, committed);
                }}
                onUseExample={(insertion) => {
                    if (!canEditDefinition) return;
                    const nextTriggerDraft = insertion.trigger === undefined ? triggers.draft
                        : editWorkflowTriggerDraft(triggers.draft, { kind: 'add', clientId: randomUUID(), trigger: insertion.trigger });
                    const nextProject = insertion.sessionTarget === undefined ? projectTarget : resolveStarterProject(insertion.sessionTarget);
                    triggers.setDraft(nextTriggerDraft);
                    changeSnapshot({ draft: insertion.draft, projectTarget: nextProject,
                        triggers: triggers.followWhere(triggers.captureSnapshot(nextTriggerDraft), projectTarget, nextProject) },
                    t('workflows.editor.history.example'));
                    setProjectTarget(nextProject);
                    if (insertion.sessionTarget !== undefined) seededContextualTargetRef.current = true;
                }}
                {...(canEditDefinition ? { history: historyControls, onCommitChange: history.commit } : {})}
                highlightedBlockIds={highlightedBlockIds}
                {...(newSessionSeed?.composer === undefined ? {} : { composerSeeds: [newSessionSeed.composer] })}
                machineName={machineName}
                projectTarget={shownTarget}
                projectMachines={machines}
                onChangeProjectTarget={onPlanDraftChange ? undefined : (target) => {
                    editMountedDraft({ expectedDraftRevision: history.getRevision(), settings: { projectTarget: toWorkflowTriggerProject(target) } }, t('workflows.editor.history.where'));
                }}
                selectedBlockId={selection.selectedBlockId}
                onSelectBlock={(blockId) => { setHighlightedBlockIds(NO_HIGHLIGHTED_BLOCKS); setSelection((current) => selectWorkflowBlock(current, blockId)); }}
                onCustomizeBlock={(blockId) => { setHighlightedBlockIds(NO_HIGHLIGHTED_BLOCKS); setSelection((current) => selectWorkflowBlock(current, blockId)); }}
                inspectorGroupDisclosure={selection.inspectorGroupDisclosure}
                onChangeInspectorGroup={(groupId, expanded) => setSelection((current) => (
                    setWorkflowInspectorGroupExpanded(current, groupId, expanded)
                ))}
                view={view}
                onChangeView={setView}
                executionTarget={executionTarget}
                runAsTargets={runAsTargets}
                onChangeExecutionTarget={onPlanDraftChange ? undefined : (next) => {
                    editMountedDraft({ expectedDraftRevision: history.getRevision(), settings: { executionTarget: next } }, t('workflows.editor.history.target'));
                }}
                onRunNow={onPlanDraftChange ? undefined : handleRunNow}
                onTestRun={onPlanDraftChange ? undefined : handleTestRun}
                testRunId={testRun?.runId ?? null}
                {...(saved === null && reviewTestTrial ? { reviewTestTrial,
                    onReviewTestProven: rememberReviewTestProof } : {})}
                testRunDefinition={testRun?.definition ?? null}
                testStepSource={testRun?.stepSource}
                onTestStep={onPlanDraftChange ? undefined : handleTestStep}
                testStepPending={runNow.isPending(pendingRunId ?? '')}
                runNowAnchorRef={runNowAnchorRef}
                runNowPlacementRef={runNowPlacementRef}
                testRunAnchorRef={testRunAnchorRef}
                runPending={runNow.isPending(pendingRunId ?? '')}
                {...(triggerBodyProps ?? {})}
                savePending={savePending || cancelAutomationCheck !== null}
                saveStatus={saveStatus}
                resolveActionFieldOptions={resolveActionFieldOptions}
                currentWorkflowRef={saved?.definitionId ?? null}
                {...(assignmentWork === undefined ? {} : { assignmentWork })}
                {...(workBeside === null || !accountLifetime ? {} : { workBeside: { onClose: closeWorkBeside,
                    pane: <WorkflowAssignmentPiecePane piece={workBeside} serverId={accountLifetime.scope.serverId} onClose={closeWorkBeside} /> } })}
                {...(saved && ownSwitch ? { ownSwitch } : {})}
                description={description}
                {...(canEditDefinition && !onPlanDraftChange ? { onChangeDescription: (next: string) => {
                    editMountedDraft({ expectedDraftRevision: history.getRevision(), settings: { description: next } }, t('workflows.editor.history.description'), false);
                } } : {})}
                saveConflict={canEditDefinition ? saveConflict : null}
                menuActions={menuActions}
                {...(canEditDefinition ? { onSaveAsCopy: handleSaveAsCopy, onImportJson: handleImportJson } : {})}
                onExportJson={handleExportJson}
            />
            {runComposer}
        </View>
        </WorkflowEventValueContext.Provider>
    );
}

/** Re-exported so a host can clear an override without importing the draft owner. */
export { setWorkflowStepExecutionField };
