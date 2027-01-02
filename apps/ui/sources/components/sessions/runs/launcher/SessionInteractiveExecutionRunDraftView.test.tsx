import { readWorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import { validateWorkflowEditorDraft } from '@/sync/domains/workflows/workflowAuthoring';
import { setWorkflowBlockName } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import * as React from 'react';
import { writeFile } from 'node:fs/promises';
import { SESSION_CONSUMPTION_REPLACE_EVENT, SessionConsumptionReplaceV1Schema, SessionConsumptionReplaceAckV1Schema } from '@happier-dev/protocol/sessions/sessionConsumptionV1';
import { Dimensions } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HappierChoiceField, HappierTextField } from '@happier-dev/plugin-ui/presentation';
import { AIBackendProfileSchema} from '@happier-dev/protocol/profiles/backendProfileSchema';
import { buildBackendTargetKeyV2} from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { DaemonContributionRegistryProjectionDescribeResponseSchema, PluginProjectionV2Schema} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { ExecutionRunGetResponseSchema, type ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { OtherAccountFollowV1Schema, matchesPersonalRunFollowOnceOccurrenceV1, type OtherAccountFollowV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { RunFollowOccurrenceV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { resolveSessionFollowActionRequest } from '@happier-dev/protocol/sessions/follow/actionTransport';
import { ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID } from '@happier-dev/protocol/sessions/follow/changes';
import { InboxExecutionRunSourceBoundary, useInboxExecutionRunSource } from '@/hooks/inbox/useInboxExecutionRunSource';
import { classifyInboxExecutionRunEntry } from '@/components/inbox/inboxItems';
import { notifyExecutionRunActivityFromUpdate } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import { subscribeServerReachabilityState } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { pushRuntimeFetchOverlay } from '@/utils/system/runtimeFetch';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { deleteServerFeaturesSnapshot, primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { RunWorkNotifications } from '@/components/sessions/work/RunWorkNotifications';
import { ExecutionRunPublicStateSchema} from '@happier-dev/protocol/execution/runs/responseSchemas';
import { ExecutionRunStartAdmissionRequestSchema, ExecutionRunStartRequestSchema } from '@happier-dev/protocol/execution/runs/startRequest';
import { FeaturesResponseSchema} from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { MachineAgentInventoryItemSchema } from '@happier-dev/protocol/capabilities';
import { ManagedMachineActionOutputSchemasV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ReviewWalkthroughResponseSchema } from '@happier-dev/protocol/reviews/reviewNarration';
import { REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { projectExecutionRunChildChoiceV1, withExecutionRunStartFailureDetails } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { createRoleLeftOutFailureV1 } from '@happier-dev/protocol/prompts/roles/roleLeftOutV1';
import { AgentExecutionTargetV1Schema } from '@happier-dev/protocol/agents/executionTargetV1';
import { RPC_ERROR_CODES, RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { AGENT_SIGN_IN_STATUS_RPC_METHOD } from '@happier-dev/protocol/daemon/agentSignInMethods';
import { DaemonProviderModelProjectionRequestV1Schema, DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema, AcpCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryRowReadResponseV1Schema, PromptLibraryRowsListResponseV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { readMachineName } from '@/utils/sessions/machineDisplayNames';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec, SessionSendMessageInputSchema, type SessionMessageSendAuthoredInput } from '@happier-dev/protocol/actions/actionSpecs';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SessionExecutionRunPendingEnqueueRequestV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingExecutionRunMachineAdmissionV2';
import { SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { buildSessionTurnsProjectionV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { restorePluginErrorFromWire } from '@happier-dev/protocol/plugins/errors';
import { ComposerSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui/composer';
import type { RoleOverrideRecordV1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import type { NativeComposerInputHandle } from '@/components/ui/forms/nativeComposerInput';
import { DestinationInstanceContext } from '@/components/appShell/workspace/destinationInstanceContext';

import { ServerReachabilityOfflineError } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { changeTextTestInstance, collectNodeText, createDeferred, createMachineFixture, createSessionFixture, flattenTestStyle, renderScreen, standardCleanup } from '@/dev/testkit';
import { SheetDismissProvider } from '@/modal/components/card/sheetDragDismiss';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture, createPlainSharedMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionAccessFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createServedHomeAccountToken, serveActionHomes, type ServedHomeRequest } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, ProviderConnectionsRowReadResponseV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ReviewTryItApp } from '@/components/reviews/start/ReviewTryItApp';
import { createReviewTryItStep } from '@/components/reviews/start/reviewTryItDraft';
import { ContextualStartLead } from '@/components/sessions/authoring/ContextualStartLead';
import { snapshotSessionRolesAtSpawnV1, type SessionCrewRowV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { EMPTY_SESSION_SETUP } from '@/components/sessions/authoring/customAgent/setupAuthoringSelection';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { readReviewStartActionResultV1 } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { ExternalActionHttpErrorSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { ScmComparisonCaptureInputSchema, ScmComparisonCaptureOutputSchema, ScmStatusSnapshotResponseSchema } from '@happier-dev/protocol/scm';
import { ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewStartInputSchema, requiresReviewWorkflowCompositionV1, reviewReviewerIdForSelectionV1, reviewReviewerIdsForStartV1, type ReviewStartInput } from '@happier-dev/protocol/reviews/reviewStart';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE } from '@/dev/testkit/fixtures/pluginProviderDaemonProjection';
import { EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE } from '@/dev/testkit/fixtures/executionRunCapabilitiesDescribe';
import { PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { getStorage } from '@/sync/domains/state/storageStore';
import { projectManager } from '@/sync/runtime/orchestration/projectManager';
import { EMPTY_SCM_CAPABILITIES } from '@/scm/core/snapshotMappers';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { settingsDefaults, type Settings } from '@/sync/domains/settings/settings';
import { configureSessionDraftRepository, createSessionDraftRepository, ensureSessionDraftAddressesHydrated, ensureSessionDraftRepositoryHydrated, executionRunLauncherDraftFieldPath, getSessionDraftSnapshot, resetSessionDraftRepositoryForTests, writeExistingSessionDraft, type SessionDraftRepositoryCipher, type SessionDraftRepositoryTransport } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { getSessionDraftDocumentField } from '@/sync/ops/sessionDrafts/sessionDraftDocumentFields';
import { createSessionDraftPrivatePayloadV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { PROFILE_ROWS_ROUTE_V1, PROFILE_RECORD_READ_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1, ProfileRowsListResponseV1Schema, ProfileRowReadWithTransferV1Schema, ProfileReferenceGuardReadResponseV1Schema, sealProfileRecordContentV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1, ProfileTransferRowReadResponseV1Schema } from '@happier-dev/protocol/profiles/profileTransferV1';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { clearDaemonMergedProjectionCacheForTests } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { invalidateRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { t } from '@/text';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { restoreConnectionToActiveServer, disconnectActiveServerConnection } from '@/sync/runtime/orchestration/connectionManager';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { ACTION_ID_FAMILIES_V1, ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createMountedCurrentUiContextWrapper } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { CurrentUiContextSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui';
import { applyProfileCatalogSnapshot, getProfileCatalogSnapshot, resetProfileCatalogSnapshotsForTests } from '@/sync/store/settings/profileCatalogSnapshot';
import { resetProfileCatalogEngineForTests } from '@/sync/engine/settings/profileCatalogEngine';
import { resolveReviewEngineTarget } from '@/sync/domains/reviews/reviewEngineCatalog';
import { refreshSavedSecretCatalog, resetSavedSecretCatalogEngineForTests } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { resetSavedSecretCatalogSnapshotsForTests } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { refreshPromptLibraryCatalog, resetPromptLibraryCatalogEngineForTests } from '@/sync/engine/settings/promptLibraryCatalogEngine';
import { resetPromptLibraryCatalogSnapshotsForTests } from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import { saveAccountSettings } from '@/sync/domains/state/accountSettingsPersistence';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { applyAcpCatalogSnapshot, beginAcpCatalogLoad } from '@/sync/store/settings/acpCatalogSnapshot';
import { readComposerPresentationSnapshot } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { AgentInput } from '@/components/sessions/agentInput';
import { SelectionList, type SelectionListOption, type SelectionListSectionDescriptor } from '@/components/ui/selectionList';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { MachineSelector } from '@/components/sessions/new/components/MachineSelector';
import { PathSelectionList } from '@/components/ui/pathPicker/PathSelectionList';
import { SessionParticipantComposer } from '@/components/sessions/participants/composer/SessionParticipantComposer';
import { SessionInteractiveExecutionRunDraftView } from './SessionInteractiveExecutionRunDraftView';
import { useOpenExecutionRunLauncherDraft } from './useOpenExecutionRunLauncherDraft';
import { readRetainedRunQaWords } from './useExecutionRunLauncherDraft';
import { reviewQaStartSeed } from '@/components/reviews/reviewQaStartSeed';
import { useSessionAgentLauncher, type SessionAgentLauncher } from '@/components/sessions/agents/launch/useSessionAgentLauncher';
import { SessionViewerSourceAccountScopeProvider } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';
import { ActionInputFields, MarkedActionChoice } from '@/components/sessions/actions/ActionInputFields';
import { ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ReviewEngineListItemSchema } from '@happier-dev/protocol/reviews/reviewEngines';
import { askSelectionQuote, type AskSelectionTargetContext } from '@/components/ui/code/selection/askSelectionTarget';
import type { DetailsTab, DetailsTabState } from '@/components/appShell/panes/model/appPaneReducer';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceCatalogEntryV1Schema, TeamCredentialResourceDiscoverInputV1Schema, TeamCredentialResourceDiscoveryPageV1Schema, TeamCredentialResourceReadInputV1Schema } from '@happier-dev/protocol/teams';
import { teamCredentialDisplayNameFixture, teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { sessionModelSelectionKey } from '@/components/sessions/modelPicker/sessionModelSelectionKey';
import { resetTeamsDirectoryEngineForTests } from '@/sync/engine/teams/teamsDirectoryEngine';
import { resetTeamsSnapshotsForTests } from '@/sync/store/teams/teamsSnapshots';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { parseQualifiedPluginContributionKey, qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { BUNDLED_ACCOUNT_PROVIDER_DECLARATIONS, BUNDLED_CANONICAL_AGENTS_CORE, BUNDLED_CANONICAL_AGENT_DECLARATIONS } from '@/agents/registry/generatedBundledPluginEntries';

declare module 'vitest' {
    interface TaskMeta { encryptedAccount?: boolean; restrictedReviewMachine?: boolean }
}

// Platform, credentials, local persistence, HTTP and RPC are the boundaries. The composer,
// capture/coordinator, draft repository, launcher options, role catalog, capability/feature
// decisions, default Action executor and sync.submitMessage all run for real.
// The common AgentInput installer deliberately supplies a small fake store. This journey needs
// the whole real store, so install its canonical platform factories without that store override.
const windowState = vi.hoisted(() => ({ width: 1024 }));
const formBoundary = vi.hoisted(() => ({ commits: 0 }));
const reviewRouterPush = vi.hoisted(() => vi.fn());
const capturedWorkingComparisonId = 'a'.repeat(64);
const capturedBranchComparisonId = 'b'.repeat(64);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    router: { push: reviewRouterPush },
}).module);
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const React = await import('react');
    const native = await createReactNativeWebMock({ useWindowDimensions: () => ({ width: windowState.width, height: 800 }) });
    // The platform host observes reconciliation of R's own header. A Profiler around
    // the whole form would also count commits confined to the composer text leaf.
    const View = React.forwardRef<unknown, Record<string, unknown> & { children?: React.ReactNode }>((props, ref) => {
        React.useLayoutEffect(() => {
            if (props.testID === 'execution-run-start-lead') formBoundary.commits += 1;
        });
        return React.createElement(native.View, { ...props, ref });
    });
    return { ...native, View };
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return {
        ...createTextModuleMock(),
        getTranslationValue: () => undefined,
    };
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ renderCustomModals: true }).module;
});
vi.mock('expo-image', () => ({ Image: (props: Record<string, unknown>) => React.createElement('Image', props) }));
vi.mock('@/sync/domains/state/browserRecordStorage', async () => {
    const { createBrowserRecordStorageModuleMock } = await import('@/dev/testkit/mocks/browserRecordStorage');
    return createBrowserRecordStorageModuleMock();
});
type RpcRequest = Readonly<{ sessionId?: string; machineId?: string; serverId?: string | null; scope?: { serverId: string }; method: string; payload: unknown }>;
/** The Home's own refusal of a Socket RPC it never forwarded, as `rpc-call` acknowledges it. */
const { HomeRpcRefusal } = vi.hoisted(() => ({ HomeRpcRefusal: class { constructor(readonly acknowledgement: Readonly<{ error: string; errorCode: string; effectAttempted?: false }>) {} } }));
const transport = vi.hoisted(() => ({ call: vi.fn<(request: RpcRequest) => Promise<unknown>>() }));
vi.mock('socket.io-client', async () => {
    const { createSocketIoBoundaryStub } = await import('@/dev/testkit/mocks/socketIo');
    return { io: (url: string) => {
        const { socket } = createSocketIoBoundaryStub();
        socket.emitWithAck.mockImplementation(async (event, raw) => {
            if (event === SESSION_CONSUMPTION_REPLACE_EVENT) {
                return SessionConsumptionReplaceAckV1Schema.parse({ ok: true, ...SessionConsumptionReplaceV1Schema.parse(raw) });
            }
            if (event !== 'rpc-call') return { v: 1, ok: true, admittedSessionIds: ['session_1'] };
            if (!raw || typeof raw !== 'object' || !('method' in raw) || typeof raw.method !== 'string' || !('params' in raw)) {
                throw new Error('Malformed Socket RPC boundary request');
            }
            const colon = raw.method.indexOf(':');
            const target = raw.method.slice(0, colon);
            const method = raw.method.slice(colon + 1);
            const { listServerProfiles, resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
            const profile = listServerProfiles().find((candidate) => new URL(candidate.serverUrl).href === new URL(url).href);
            const serverId = profile ? resolveServerProfileScopeIdForIdentifier(profile.id) : undefined;
            const result = await transport.call({ method, payload: raw.params, serverId,
                ...(target === 'machine_1' ? { machineId: target } : { sessionId: target }) });
            return result instanceof HomeRpcRefusal ? { ok: false, ...result.acknowledgement } : { ok: true, result };
        });
        return socket;
    } };
});
const { Modal, ModalProvider } = await import('@/modal');
const modal = vi.mocked(Modal);
const platform = vi.hoisted(() => ({ focus: vi.fn() }));
const random = vi.hoisted(() => ({ next: 0 }));
vi.mock('@/platform/randomUUID', () => ({ randomUUID: () => `00000000-0000-4000-8000-${(++random.next).toString(16).padStart(12, '0')}` }));

await loadSyncSingletonForTests();
// Load pane composition before activating the test Account; its route graph initializes Sync.
const [workspaceRunSurfaces, sessionRunSurfaces] = await Promise.all([
    import('@/components/projects/panes/details/surfaces/workspaceDetailsSurfaceRenderers'),
    import('@/components/sessions/panes/surfaces/sessionDetailsSurfaceRenderers'),
]);

type Screen = Awaited<ReturnType<typeof renderScreen>>;
type ComposerProps = React.ComponentProps<typeof SessionParticipantComposer>;
type Chip = NonNullable<ComposerProps['extraActionChips']>[number];
type Run = Readonly<Record<string, unknown>>;
let home: Awaited<ReturnType<typeof serveActionHomes>>;
let serverId = '';
let sequence = 0;
let screen: Screen;
let backends: Record<string, { available: boolean; intents: string[] }>;
let legacyCostQuestion: ReturnType<typeof ReviewEngineListItemSchema.parse>['costConsent'];
let improveProjectRounds: number | undefined;
let improveProjectRead: (() => Promise<Response | undefined> | Response | undefined) | undefined;
let projectWorkspaceRefs: NonNullable<Parameters<typeof createPlainProjectAccountRowListFixture>[0]>['workspaceRefs'] = [];
let creationAudienceBoundary: ((projectSourceId: string) => Response | Promise<Response>) | null = null;
const creationAudienceRequests: string[] = [];
let uninstalledAgentId: string | null = null;
let signedOutEngineId: string | null = null;
let omittedMachineAgentId: string | null = null;
let reviewProfileIds: Readonly<Record<string, string>> = {};
let reviewRunners: Readonly<Record<string, Pick<ReturnType<typeof ReviewEngineListItemSchema.parse>, 'runnerAgents' | 'runnerSelection'>>> = {};
let executionRunProfiles: readonly unknown[] = [];
let protocolSupported = true;
let detachedScopeSupported = true;
let admissionFailure = false;
let admissionGate: Promise<void> | null = null;
/** Holds the Machine's capability read, or fails it, so a test can stand in the unanswered window. */
let capabilitiesGate: Promise<void> | null = null;
let capabilitiesFailure = false;
/** Stands in the Machine's answer to what it supports: a network that is away loses it. */
let describeBoundary: (() => Promise<void>) | undefined;
/** Holds the Roles catalog read the same way. */
let rolesGate: Promise<void> | null = null;
let startResults: Array<unknown | Promise<unknown>>;
let readSuggestionStart: ((input: unknown) => unknown) | undefined;
let listedRuns: Run[];
let listResult: Promise<unknown> | null;
const runPendingPath = '/v2/sessions/session_1/execution-runs/run_1/pending';
let emittedStarts: Array<Record<string, unknown>>;
let detachedStartRequestIds: Array<string | undefined>;
let reviewTranscriptAvailable = false;
let countedReviews: unknown[];
let answerCountReview: (input: unknown) => unknown;
let answerAppMap: ((input: unknown) => unknown) | undefined;
/** Optional real producer behind the Review inventory HTTP boundary. */
let reviewInventoryBoundary: ((request: ServedHomeRequest) => Promise<Response>) | undefined;
/** Every Review start the app relayed to the Machine. Its daemon owns the Review record, people, Workflow and Runs. */
let relayedReviewStarts: ReviewStartInput[];
let reviewOriginRunSupported: boolean;
let answerReviewStart: (input: ReviewStartInput, requestId: string | undefined) => unknown;
/** The Home lost the daemon's acknowledgement after it dispatched the Review start. */
let loseReviewStartAcknowledgement = false;
let refuseReviewStartBeforeDispatch = false;
let homeUnreachable = false;
let homeOffline = false;
let stopHomeChecks: (() => void) | undefined;
let breakReviewStartReply = false;
let reviewReply: Promise<void> | undefined;
/** Every crew row start the app relayed to the Session's Machine, which alone reads the row's Setup. */
let relayedCrewStarts: Array<Record<string, unknown>>;
let crewStartRefusal: Readonly<{ ok: false; errorCode: string; error: string; details?: unknown; effectAttempted: false }> | null = null;
let detachedInputs: Array<{ input: Record<string, unknown>; machineId: string }>;
let outbound: Array<{ input: Extract<SessionMessageSendAuthoredInput, { message: string }>; machineId: string }>;
let pluginProjection = false;
let secretAvailable = false;
let publishedProfiles: Array<ReturnType<typeof AIBackendProfileSchema.parse>> = [];
let roleOverrides: RoleOverrideRecordV1['overrides'] = {};
let teamModelsEnabled = false;
let teamSessionUsePolicy: 'personal_allowed' | 'team_visibility_required' = 'personal_allowed';
const teamModel = { kind: 'team_credential_provider_model', teamId: 'team_run', resourceId: 'resource_run',
    expectedResourceRevision: 3, deliveryMode: 'brokered', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'gpt-5.5' } as const;
function teamResource(query?: import('@happier-dev/protocol/teams/credentials/providerModelCatalogV1').TeamCredentialProviderApplicationQueryV1) {
    const application = query && 'implementationIdentity' in query ? query : undefined;
    return TeamCredentialResourceCatalogEntryV1Schema.parse({ id: teamModel.resourceId, teamId: teamModel.teamId,
        displayName: teamCredentialDisplayNameFixture('Shared coding pool'), resourceRevision: 3, readiness: { kind: 'available' }, recoveryAction: null,
        mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered', sessionUsePolicy: teamSessionUsePolicy,
        connectedServiceSelections: [{ source: 'team_resource', resourceId: teamModel.resourceId, deliveryMode: 'brokered' }],
        providerModels: application ? [{ selection: teamModel, descriptor: { id: teamModel.modelId, name: 'GPT-5.5' },
            application, sourceRevision: 'source-1', availability: 'available' }] : [],
        sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } } });
}
const secretRef = 'happier:shared-secret:v1:personal-secret';
function reviewAgentIds() { return ['claude', 'codex', ...(['coderabbit', 'deepsec', 'clawpatch', 'roborev'] as const).filter(id => id in backends)] as const; }
function reviewAgentProjection() { return PluginProjectionV2Schema.parse({ v: 2, generation: 1, installedPackagesById: {},
    agentsById: Object.fromEntries(reviewAgentIds().filter(agentId => agentId !== omittedMachineAgentId).map(agentId => [agentId, { id: agentId,
        title: t(BUNDLED_CANONICAL_AGENTS_CORE[agentId]!.displayNameKey),
        identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[agentId],
        providerRequirements: BUNDLED_CANONICAL_AGENT_DECLARATIONS[agentId]?.providerRequirements ?? undefined,
        // The Machine producer projects each Agent's declared connected accounts, qualified by its plugin (projectAgentConnectedAccounts).
        connectedAccounts: (BUNDLED_CANONICAL_AGENT_DECLARATIONS[agentId]?.connectedAccounts ?? []).map(purpose => ({ ...purpose,
            service: qualifyPluginContributionReferenceV1(purpose.service, BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[agentId].pluginId) })),
        // Every bundled reviewer but DeepSec declares that it can be kept from changing files.
        capabilities: { surfaces: [], sessions: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true,
            ...(agentId === 'deepsec' ? {} : { workspaceWrites: 'deny' }) } },
    }])), actionsById: {},
    // Match the Machine producer's declaration projection, using the canonical
    // bundled definitions rather than a test-owned compatibility contract.
    familiesById: { providers: { family: 'providers', entriesById: Object.fromEntries(
        Object.values(BUNDLED_ACCOUNT_PROVIDER_DECLARATIONS).map(declaration => {
            const identity = parseQualifiedPluginContributionKey(declaration.contributionKey);
            if (!identity) throw new Error('Expected a qualified bundled Provider declaration');
            return [declaration.contributionKey, { id: declaration.contributionKey, pluginId: identity.pluginId,
                definition: declaration.definition, provenance: declaration.provenance, sourceKind: 'bundled' }];
        }),
    ) } }, resourcesById: {}, settingsById: {}, diagnostics: [] }); }
function reviewAgentReadiness() { return Object.fromEntries(reviewAgentIds().map(agentId => [`cli.${agentId}`, {
    ok: true, checkedAt: Date.now(), data: MachineAgentInventoryItemSchema.parse({ agentId, title: agentId, installed: agentId !== uninstalledAgentId,
        version: agentId === uninstalledAgentId ? null : '1', latestVersion: null, update: { supported: false, command: null },
        signIn: { status: 'signedIn', loginSupport: 'status_only' }, platform: { supported: true },
        install: { available: false, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [],
    }),
}])); }

function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected boundary object');
    return value as Record<string, unknown>;
}
function started(runId = 'run_1') { return { runId, callId: `call_${runId}`, sidechainId: `side_${runId}` }; }
function uncertain() { return { ok: false, error: 'response lost', details: { executionRunStart: { v: 1, runCreation: 'outcomeUnknown' } } }; }
function childChoiceRefusal(agentTargetKey = 'agent:codex', parentModelSelection?: Parameters<typeof projectExecutionRunChildChoiceV1>[0]['parentModelSelection']) {
    return { ok: false, error: 'Choose a model for this Run', errorCode: 'execution_run_child_choice_required', details: {
        childChoice: projectExecutionRunChildChoiceV1({ agentTargetKey, parentModelSelection }), executionRunStart: { v: 1, runCreation: 'noRunCreated' } } };
}
function noRun() { return { ok: false, errorCode: 'backend_unavailable', error: 'not started', details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } } }; }
/** The round the daemon answers the latest relayed Review start with. */
function acceptedReviewRound() { return ReviewRoundBindingV1Schema.parse({ reviewId: `review-${relayedReviewStarts.length}`, roundOrdinal: 1 }); }
function reviewStartResults(request: ReviewStartInput, results: readonly unknown[]) {
    return { intent: 'review', sessionId: request.sessionId ?? null, reviewRound: acceptedReviewRound(), results };
}
/** The daemon's receipt for an admitted Review: none of its later work, which the app never sees here. */
function acceptedReviewStart(request: ReviewStartInput): unknown {
    const reviewerIds = reviewReviewerIdsForStartV1(request);
    if (reviewerIds.length > 0 && requiresReviewWorkflowCompositionV1(request)) return { admission: 'created',
        run: createWorkflowRunSummaryFixture({ machineId: 'machine_1', ownerAccountId: 'account_1', origin: { kind: 'direct' } }),
        reviewRound: acceptedReviewRound() };
    return { ...reviewStartResults(request, reviewerIds.map(key => ({ key, ok: true, result: started('review-run') }))),
        ...(reviewerIds.length === 0 ? { reviewedFingerprint: null } : {}) };
}
function run(runId: string, launchOrigin?: unknown): Run {
    return ExecutionRunPublicStateSchema.parse({ ...started(runId), intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only', status: 'running', startedAtMs: 1,
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', ...(launchOrigin ? { launchOrigin } : {}) });
}
function startedTargetKey(value: Record<string, unknown>) {
    return buildBackendTargetKeyV2(AgentExecutionTargetV1Schema.parse(value.backendTarget));
}
function canonicalTargetKey(optionId: string) {
    return optionId.includes(':') ? resolveBackendTargetKeyV2(optionId)
        : buildBackendTargetKeyV2(resolveReviewEngineTarget(optionId));
}
function setSettings(patch: Partial<Settings>) {
    // As a newer accepted answer: values set beside the accepted ones are dropped when settings are next worked out.
    const { settings, settingsVersion, applySettingsForScope } = getStorage().getState();
    applySettingsForScope({ serverId, accountId: 'account_1' }, { ...settings, ...patch }, (settingsVersion ?? 0) + 1);
}
function publishProfile(profile: ReturnType<typeof AIBackendProfileSchema.parse>) {
    publishedProfiles = [profile];
    applyProfileCatalogSnapshot({ serverId, accountId: 'account_1' }, { status: 'ready', source: 'destination',
        authority: 'active', diagnostics: [], referenceGuardRevision: 1,
        records: [{ record: { v: 1, id: profile.id, definition: { kind: 'legacy', profile },
            enabled: true, secretBindings: {}, promptStack: [], skillSeeds: [] }, revision: 1 }],
        controlRevision: 1, control: { revision: 1, record: { v: 1, phase: 'active', sourceSettingsVersion: 0,
            migratedLogicalRevision: 1, inventory: [{ kind: 'account_row', id: profile.id, revision: 1 }] } } }, true);
}
function composer(): ComposerProps { return screen.root.findByType(Reflect.get(SessionParticipantComposer, 'type')).props as ComposerProps; }
function chip(key: string): Chip {
    const found = composer().extraActionChips?.find((item) => item.key === key);
    expect(found, key).toBeDefined();
    return found!;
}
function input() {
    const found = screen.root.findAll((node) => ['session-composer-input', 'new-session-composer-input'].includes(node.props?.testID) && typeof node.props.onChangeText === 'function').at(-1);
    expect(found).toBeDefined();
    return found!;
}
function sendButton() {
    const found = screen.root.findAll((node) => ['session-composer-send', 'new-session-composer-send'].includes(node.props?.testID) && typeof node.props.onPress === 'function').at(-1);
    expect(found).toBeDefined();
    return found!;
}
/** The Account's Project census arrives through its real producer, as the app's bootstrap and resume load it. */
async function loadProjectRows() {
    const { sync } = await import('@/sync/sync');
    await act(async () => { expect(await sync.refreshProjectAccountRows()).toEqual({ status: 'ready' }); });
}
/**
 * Opens `session_1` in `path` with the checkout stamp the daemon's metadata publisher writes for `workspaceId`, sent to
 * a local Home and read back through the UI's owner-view projection. The daemon accepts a subfolder by its repository
 * root, so the stamped checkout's root and the Session's path differ.
 */
async function openSessionInAcceptedCheckout(path: string, workspaceId: string) {
    const [{ createServer }, { publishAcceptedSessionProject }, { runWithServerHttpBaseUrl }, { projectAdmittedSessionOwnerCompatibilityViewV1, SessionOwnerCompatibilityViewV1Schema, SessionOwnerMetadataV1Schema }] = await Promise.all([
        import('node:http'),
        import('../../../../../../cli/src/session/metadata/publishAcceptedSessionProject'),
        import('../../../../../../cli/src/api/client/serverHttpBaseUrl'),
        import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1'),
    ]);
    const current = getStorage().getState().sessions.session_1!;
    const { MetadataSchema } = await import('@happier-dev/session-core/state');
    const metadata = MetadataSchema.parse({ ...current.metadata, path });
    const patches: Array<{ sharedMetadata: { ciphertext: string; expectedVersion: number }; ownerMetadata: { v: object }; agentState: { expectedVersion: number } }> = [];
    const server = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk)).on('end', () => {
            const patch = JSON.parse(Buffer.concat(chunks).toString()) as typeof patches[number];
            patches.push(patch);
            response.setHeader('content-type', 'application/json').end(JSON.stringify({ success: true, metadataLayoutVersion: 1,
                sharedMetadata: { version: patch.sharedMetadata.expectedVersion + 1 }, agentState: { version: patch.agentState.expectedVersion + 1 } }));
        });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a local Home address');
    try {
        await runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, () => publishAcceptedSessionProject({
            credentials: { token: 'daemon-token', encryption: null }, sessionId: 'session_1',
            rawSession: createPlainSessionCurrentProjectionRecordFixture({ id: 'session_1', metadata }),
            observedMetadata: {
                machineId: metadata.machineId, path: metadata.path, homeDir: metadata.homeDir,
                sessionWorkspaceLocationV1: metadata.sessionWorkspaceLocationV1,
                workspaceId: SessionOwnerCompatibilityViewV1Schema.shape.workspaceId.parse(metadata.workspaceId),
                projectId: SessionOwnerCompatibilityViewV1Schema.shape.projectId.parse(metadata.projectId),
            },
            serverId, workspaceRefs: projectWorkspaceRefs ?? [], workspaceId,
            accountEncryptionCurrentness: createPlainAccountEncryptionCurrentnessFixture(),
        }));
    } finally { await new Promise(resolve => server.close(resolve)); }
    expect(patches).toHaveLength(1);
    const published = projectAdmittedSessionOwnerCompatibilityViewV1({
        sharedMetadata: JSON.parse(patches[0]!.sharedMetadata.ciphertext), ownerMetadata: SessionOwnerMetadataV1Schema.parse(patches[0]!.ownerMetadata.v) });
    expect(published).toMatchObject({ path, workspaceId });
    getStorage().setState(state => ({ sessions: { ...state.sessions, session_1: { ...current, metadata: MetadataSchema.parse({ ...metadata, ...published }) } } }));
}
/** The words of the sheet's Shared with row, or none when the sheet draws no row. */
function audienceText() {
    const row = screen.findHostByTestId('review-start-audience');
    return (row?.findAll(node => typeof node.type === 'string') ?? [])
        .flatMap(node => node.children.filter(child => typeof child === 'string')).join(' ');
}
/** The Project Source the Review writer reads for this Session (`readReviewSessionStatusV1`). */
async function readWriterProjectSource() {
    const status = await createDefaultActionExecutor().execute('session.status.get',
        { sessionId: 'session_1', live: false, includeAcceptedWorkspace: true }, { serverId, expectedAccountId: 'account_1' });
    if (!status.ok) throw new Error(status.errorCode);
    return record(status.result).projectContextSource;
}
async function settle() {
    await act(async () => {});
}
async function waitFor(assertion: () => void) {
    await vi.waitFor(async () => { await settle(); assertion(); });
}
async function mount(props: Partial<React.ComponentProps<typeof SessionInteractiveExecutionRunDraftView>> = {}, wrap: (content: React.ReactElement) => React.ReactElement = content => content) {
    screen = await renderScreen(wrap(<SessionInteractiveExecutionRunDraftView sessionId="session_1" serverId={serverId} onRunStarted={vi.fn()} {...props} />), {
        createNodeMock: (element) => element.type === 'TextInput' || element.type === 'textarea' || element.type === 'HappierComposerInput'
            ? { focus: platform.focus, blur: vi.fn(), setNativeProps: vi.fn(), setSelection: vi.fn(), setTextAndSelection: vi.fn(),
                setDropCaret: vi.fn(), offsetAtPoint: vi.fn(async () => null),
                measureInWindow: callback => callback(0, 0, 300, 40) } satisfies NativeComposerInputHandle & { setNativeProps: () => void;
                    measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => void }
            : null,
    });
    await settle();
    return screen;
}
async function type(text: string) { await act(async () => changeTextTestInstance(input(), text)); }
async function send(text = 'Inspect this', waitForCompletion = true) {
    await type(text);
    await waitFor(() => expect(composer().canSendMessages, JSON.stringify({ visible: screen.getTextContent(),
        profileCatalog: getProfileCatalogSnapshot({ serverId, accountId: 'account_1' })?.catalog,
        rpc: transport.call.mock.calls.map(([request]) => request.method), http: home.requests.map((request) => request.path) })).toBe(true));
    await waitFor(() => expect(composer().isSendDisabled).toBe(false));
    await act(async () => { await sendButton().props.onPress(); });
    await settle();
    if (waitForCompletion) await waitFor(() => expect(screen.findByTestId('execution-run-conversation-phase')).toBeNull());
}
/** A real network cut: the connection records that its Home is gone and its checks get no answer, so a press is refused before anything is sent. */
async function cutHomeOff() {
    homeOffline = true;
    await act(async () => getStorage().getState().setEndpointConnectivity({ status: 'offline', reason: null, attempt: 0,
        nextRetryAt: null, lastConnectedAt: null, lastDisconnectedAt: null, lastErrorMessage: null }));
}
/** Why Start waits, on the line under the box. */
function startFoot() {
    return screen.findHostByTestId('execution-run-start-foot')?.findAll(node => typeof node.type === 'string')
        .flatMap(node => node.children.filter(child => typeof child === 'string')).join('');
}
// Select through the shared list's real row, preserving its controlled selection.
function whoList() { return screen.findAllByType(SelectionList).find(node => node.props.testID === 'contextual-start-who')!; }
function agentRows(): readonly SelectionListOption[] {
    return whoList().props.rootStep.sections.flatMap((section: SelectionListSectionDescriptor) => section.kind === 'static' ? section.options : [])
        .filter((option: SelectionListOption) => option.testID?.startsWith('contextual-start-agent:'));
}
function selectedAgentIds(): readonly string[] {
    const engines = new Set(agentRows().map(option => option.id));
    return [...whoList().props.selection.selectedIds].filter(id => engines.has(id));
}
async function showAgentChoices() {
    if (screen.findByTestId('second-opinion.reviewers-more')) await screen.pressByTestIdAsync('second-opinion.reviewers-more');
}
function roleLabel() { return screen.root.findAll(node => node.props.testID === 'contextual-start-who-accessory'
    && typeof node.props.accessibilityLabel === 'string')[0]?.props.accessibilityLabel; }
async function selectEngine(id: string) {
    await showAgentChoices();
    const row = agentRows().find(option => option.id === id)!;
    await screen.pressByTestIdAsync(row.testID!);
    await settle();
}
async function renderChipContent(key: string) {
    const renderContent = chip(key).collapsedContentPopover?.renderContent;
    return renderScreen(<>{typeof renderContent === 'function' ? renderContent({ requestClose: vi.fn(), maxHeight: Dimensions.get('window').height }) : renderContent}</>);
}
async function renderChip(key: string) {
    return renderScreen(<>{chip(key).render({ chipStyle: () => ({}), showLabel: true, iconColor: '#000', textStyle: {}, countTextStyle: {}, popoverAnchorRef: React.createRef() })}</>);
}
async function reviewers(agentIds: readonly string[] = ['claude', 'codex']) {
    await showAgentChoices();
    const ids = agentIds.map(agentId => {
        const row = agentRows().find(option => canonicalTargetKey(option.id) === canonicalTargetKey(agentId));
        if (!row) throw new Error('Expected selectable reviewer: ' + agentId);
        return row.id;
    });
    for (const id of ids) await selectEngine(id);
    return ids;
}
function reviewerKeys() { return selectedAgentIds(); }
function draft(runId = 'run_1') {
    const snapshot = getSessionDraftSnapshot({ serverId, accountId: 'account_1' }, { kind: 'run', sessionId: 'session_1', runId });
    if (!snapshot) return null;
    const document = snapshot.document;
    if (!('composer' in document)) throw new Error('Expected a Run composer draft');
    return { ...snapshot, document };
}
function admitted() { return record(outbound.at(-1)?.input); }
function admittedRunId() {
    const recipient = outbound.at(-1)?.input.recipient;
    return recipient?.kind === 'execution_run' ? recipient.runId : undefined;
}
function outboundText() {
    return JSON.stringify(admitted());
}

describe('SessionInteractiveExecutionRunDraftView — real composer and Action path', () => {
    let restorePopoverGlobals: (() => void) | undefined;
    let runFollowHttp: ((request: ServedHomeRequest) => Response | undefined) | undefined;
    let readBackgroundRunHeader: (() => ReturnType<typeof ExecutionRunGetResponseSchema.parse>) | undefined;

    beforeEach(async ({ task }) => {
        restorePopoverGlobals = withPopoverWebGlobals();
        resetTeamsDirectoryEngineForTests();
        resetTeamsSnapshotsForTests();
        teamModelsEnabled = false;
        resetProfileCatalogEngineForTests();
        resetProfileCatalogSnapshotsForTests();
        resetSavedSecretCatalogEngineForTests();
        resetSavedSecretCatalogSnapshotsForTests();
        resetPromptLibraryCatalogEngineForTests();
        resetPromptLibraryCatalogSnapshotsForTests();
        random.next = 0;
        runFollowHttp = undefined;
        readBackgroundRunHeader = undefined;
        protocolSupported = true;
        detachedScopeSupported = true;
        admissionFailure = false;
        admissionGate = null;
        capabilitiesGate = null;
        capabilitiesFailure = false;
        rolesGate = null;
        pluginProjection = false;
        secretAvailable = false;
        publishedProfiles = [];
        roleOverrides = {};
        legacyCostQuestion = undefined;
        projectWorkspaceRefs = [];
        improveProjectRounds = undefined;
        improveProjectRead = undefined;
        creationAudienceBoundary = null;
        creationAudienceRequests.length = 0;
        uninstalledAgentId = null;
        signedOutEngineId = null;
        omittedMachineAgentId = null;
        reviewProfileIds = {};
        reviewRunners = {};
        executionRunProfiles = [];
        backends = { claude: { available: true, intents: ['delegate', 'review', 'plan'] }, codex: { available: true, intents: ['delegate', 'review', 'plan'] } };
        startResults = [];
        readSuggestionStart = undefined;
        reviewRouterPush.mockClear();
        listedRuns = [];
        listResult = null;
        emittedStarts = [];
        detachedStartRequestIds = [];
        reviewTranscriptAvailable = false;
        reviewInventoryBoundary = undefined;
        describeBoundary = undefined;
        countedReviews = [];
        answerCountReview = () => ({ count: 2, unit: 'slices' });
        answerAppMap = undefined;
        relayedReviewStarts = [];
        reviewOriginRunSupported = false;
        answerReviewStart = acceptedReviewStart;
        loseReviewStartAcknowledgement = false;
        refuseReviewStartBeforeDispatch = false;
        homeUnreachable = false;
        homeOffline = false;
        breakReviewStartReply = false;
        reviewReply = undefined;
        relayedCrewStarts = [];
        crewStartRefusal = null;
        detachedInputs = [];
        outbound = [];
        modal.alert.mockClear();
        modal.hideAll();
        modal.show.mockClear();
        platform.focus.mockClear();
        resetSessionDraftRepositoryForTests();
        retireActiveServerAccountScopeLifetime();
        invalidateAccountEncryptionModeCache();
        clearDaemonMergedProjectionCacheForTests();
        transport.call.mockReset();
        transport.call.mockImplementation(async (request) => {
            if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) return ScmStatusSnapshotResponseSchema.parse({
                success: true, snapshot: { projectKey: `${serverId}:machine_1:/repo`, fetchedAt: 1,
                    repo: { isRepo: true, rootPath: '/repo', backendId: 'git', mode: '.git' }, capabilities: EMPTY_SCM_CAPABILITIES,
                    branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
                    stashCount: 0, hasConflicts: false, entries: [], totals: { includedFiles: 0, pendingFiles: 0,
                        untrackedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 } },
            });
            if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) {
                const input = ScmComparisonCaptureInputSchema.parse(request.payload);
                const comparison = {
                    id: input.comparisonId ?? capturedWorkingComparisonId, source: input.source ?? (input.comparisonId === capturedBranchComparisonId
                        ? { kind: 'branch' as const, base: 'main', head: 'HEAD' }
                        : { kind: 'workingTree' as const, area: 'both' as const }),
                    repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state: 'complete', files: [], reasons: [] },
                };
                return ScmComparisonCaptureOutputSchema.parse({ success: true, comparison,
                    metadata: { source: comparison.source, sourceKey: comparison.id } });
            }
            const runProtocol = { ...EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE.capabilities[0]!.protocol,
                features: { ...EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE.capabilities[0]!.protocol.features,
                    detachedScope: detachedScopeSupported, runScopedAgentBindings: protocolSupported, secretReferenceOverlay: protocolSupported } };
            if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) await describeBoundary?.();
            if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return {
                ...EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE,
                capabilities: EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE.capabilities.map(descriptor => ({ ...descriptor, protocol: runProtocol })),
            };
            if (teamModelsEnabled && request.method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION) {
                const projection = DaemonProviderModelProjectionRequestV1Schema.parse(request.payload);
                // This Machine RPC boundary supplies the broker route's model list;
                // Home discovery alone is not an Agent's selectable model catalog.
                return DaemonProviderModelProjectionResponseV1Schema.parse({ status: 'success',
                    agentTargetKey: projection.agentTargetKey, groups: [],
                    teamCredentialResources: projection.teamCredentialResources?.map(resource => ({ ...resource,
                        providerModels: resource.providerModels
                            .filter(model => model.selection.agentTargetKey === projection.agentTargetKey)
                            .map(model => ({ ...model, descriptor: { ...model.descriptor, name: 'Broker source GPT-5.5' } })),
                    })),
                });
            }
            if (request.method === RPC_METHODS.CAPABILITIES_INVOKE) return { ok: true, result: {
                availableModels: [{ id: 'gpt-6.1-luna', name: '6.1 Luna' }], supportsFreeform: false,
                source: 'dynamic', observedAt: Date.now(),
            } };
            if (request.method === RPC_METHODS.CAPABILITIES_DETECT && (capabilitiesGate || capabilitiesFailure)) {
                await capabilitiesGate;
                if (capabilitiesFailure) throw new Error('capabilities unavailable');
            }
            if (request.method === RPC_METHODS.CAPABILITIES_DETECT) return {
                protocolVersion: 1,
                results: { ...reviewAgentReadiness(), 'tool.executionRuns': { ok: true, checkedAt: Date.now(), data: {
                    available: runProtocol.available, backends, protocolVersion: runProtocol.version,
                    features: runProtocol.features,
                    executionRunProfiles,
                } } },
            };
            if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_START
                || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1) {
                emittedStarts.push(record(request.method === SESSION_RPC_METHODS.EXECUTION_RUN_START
                    ? request.payload : record(request.payload).start));
                return await (startResults.shift() ?? started());
            }
            if (request.method === RPC_METHODS.SPAWN_HAPPY_SESSION || request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) {
                // A successful, ready daemon resume publishes the host's active Session fact.
                getStorage().setState((state) => ({ sessions: { session_1: { ...state.sessions.session_1!, active: true } } }));
                return { type: 'success', sessionId: 'session_1' };
            }
            if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET && readBackgroundRunHeader) {
                return readBackgroundRunHeader();
            }
            if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_LIST) return await (listResult ?? { runs: listedRuns });
            if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ACTION && record(request.payload).actionId === 'review.walkthrough') {
                const input = record(record(request.payload).input);
                return { ok: true, result: ReviewWalkthroughResponseSchema.parse({
                    ...started('comparison-narrator'), mode: 'seeded_narrator', state: 'collecting',
                    comparisonId: input.comparisonId, reviewRunIds: input.reviewRunIds,
                    comparison: { id: input.comparisonId, source: { kind: 'branch', base: 'main', head: 'HEAD' },
                        repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state: 'complete', files: [], reasons: [] } },
                }) };
            }
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
                protocolVersion: 1,
                projection: pluginProjection ? { ...PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE,
                    agentsById: { ...reviewAgentProjection().agentsById, ...PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE.agentsById } } : reviewAgentProjection(),
            });
            return { errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND, error: 'Method not found' };
        });
        const nextSequence = ++sequence;
        const serverUrl = `https://launcher-${nextSequence}.example.test`;
        const serverIdentityId = `srv_launcher_${nextSequence}`;
        // Genuine HTTP boundaries: the canonical fixture publishes the installation key,
        // mints the exact authorization, and opens the real sealed requester invocation.
        const detachedStart = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId,
            accountId: 'account_1', machineId: 'machine_1', actionId: 'execution.run.start', tokenEpoch: 0,
            failure: readActionFailureEnvelope,
            execute: async (input, context) => {
                expect(context.target).toEqual({ kind: 'machine', machineId: 'machine_1' });
                expect(context.invocation).toMatchObject({ caller: { kind: 'host' }, surface: 'ui', authority: 'present_user' });
                expect(context.invocation.defaultSessionId).toBeUndefined();
                const taskInput = record(input).intentInput;
                if (readSuggestionStart && taskInput && record(taskInput).taskId === 'qa_feature_suggestion') return readSuggestionStart(input);
                detachedStartRequestIds.push(context.requestId);
                emittedStarts.push(record(input));
                return await (startResults.shift() ?? started());
            },
        });
        const detachedSend = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId,
            accountId: 'account_1', machineId: 'machine_1', actionId: 'execution.run.send', tokenEpoch: 0,
            execute: (input, context) => {
                detachedInputs.push({ input: record(input), machineId: context.target.machineId });
                return { ok: true };
            },
        });
        // The Prompt Library's Roles are Artifacts of this Account; a Review's own Artifact is the Machine's to write.
        const artifactStore = createArtifactStoreBoundary({ ownerAccountId: () => 'account_1', encryptionMode: 'plain' });
        const reviewStart = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId,
            accountId: 'account_1', machineId: 'machine_1', actionId: 'review.start', tokenEpoch: 0,
            failure: readActionFailureEnvelope,
            execute: (raw, context) => {
                const input = ReviewStartInputSchema.parse(raw);
                relayedReviewStarts.push(input);
                const answer = answerReviewStart(input, context.requestId);
                // A typed refusal is parsed by the response envelope; a receipt must satisfy its own published reader.
                if (!readActionFailureEnvelope(answer) && readReviewStartActionResultV1(answer, input).kind === 'outcome_unknown') {
                    throw new Error(`Malformed Review start receipt: ${JSON.stringify(answer)}`);
                }
                return answer;
            },
        });
        const countReview = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId,
            accountId: 'account_1', machineId: 'machine_1', actionId: ACTION_INVOKE_ACTION_ID_V1, tokenEpoch: 0,
            requesterInvocation: 'none', failure: readActionFailureEnvelope,
            execute: raw => {
                const request = getActionSpec(ACTION_INVOKE_ACTION_ID_V1).inputSchema.parse(raw);
                if (record(record(request).action).localId === 'app-map/read') {
                    expect(request).toMatchObject({ action: { pluginId: 'happier.qa', localId: 'app-map/read' }, requiredReadOnly: true });
                    if (!answerAppMap) throw new Error('Unexpected app-map read');
                    return answerAppMap(record(request).input);
                }
                countedReviews.push(request);
                return answerCountReview(record(request).input);
            },
        });
        const crewStart = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId,
            accountId: 'account_1', machineId: 'machine_1', sessionId: 'session_1', actionId: 'subagents.delegate.start', tokenEpoch: 0,
            failure: readActionFailureEnvelope,
            execute: (raw) => {
                const input = record(raw);
                relayedCrewStarts.push(input);
                return crewStartRefusal ?? { intent: 'delegate', sessionId: 'session_1',
                    results: [{ key: canonicalTargetKey('codex'), ok: true, result: started('crew-run') }] };
            },
        });
        const messageSend = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId,
            accountId: 'account_1', machineId: 'machine_1', actionId: 'session.message.send', tokenEpoch: 0,
            execute: async (raw, { target }) => {
                const input = SessionSendMessageInputSchema.parse(raw);
                if (!('message' in input) || !input.localId) throw new Error('Expected a launcher message with its captured identity');
                outbound.push({ input, machineId: target.machineId });
                await admissionGate;
                return SessionMessageSendResultV1Schema.parse(admissionFailure
                    ? { status: 'rejected', code: 'session_input_unauthorized' }
                    : { status: 'accepted', localId: input.localId });
            },
        });
        const messageDescriptor = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId,
            accountId: 'account_1', machineId: 'machine_1', actionId: 'action.spec.get', tokenEpoch: 0,
            execute: () => ({ actionSpec: actionSpecToActionDefinitionV1(getActionSpec('session.message.send'), {
                surface: 'ui', includeOutputSchema: false,
            }) }),
        });
        const accountMode = task.meta.encryptedAccount ? 'e2ee' : 'plain';
        const restrictedReviewMachine = task.meta.restrictedReviewMachine ? createPlainSharedMachineRowFixture({
            id: 'restricted_machine', custodianAccountId: 'lender',
            machine: createMachineFixture({ id: 'restricted_machine', activeAt: Date.now(), accessClass: 'restricted',
                metadata: { ...createMachineFixture().metadata!, displayName: 'Restricted lender', homeDir: '' } }),
        }) : null;
        const readRestrictedReviewMachine = (request: ServedHomeRequest) => {
            if (!restrictedReviewMachine) return null;
            const { accessClass, ...row } = restrictedReviewMachine;
            return new Headers(request.headers).has(MACHINE_ACCESS_CLASS_HTTP_HEADER_V1) ? { ...row, accessClass } : row;
        };
        home = await serveActionHomes({
            homes: [{ key: 'home', serverUrl, serverIdentityId,
                accountId: 'account_1', currentAccount: true, accountMode,
                ...(accountMode === 'e2ee' ? { credentials: { token: createServedHomeAccountToken('account_1', true),
                    secret: Buffer.alloc(32, 17).toString('base64url') } } : {}) }],
            route: createSessionReadBatchHttpBoundary(async (request) => {
                if (homeUnreachable) throw new TypeError('Failed to fetch');
                if (homeOffline) throw new ServerReachabilityOfflineError('server_unreachable');
                const followedRun = runFollowHttp?.(request);
                if (followedRun) return followedRun;
                if (teamModelsEnabled && request.path === '/v1/teams/list') return Response.json({ items: [teamSummaryFixture({ id: teamModel.teamId, name: 'Engineering' })], nextCursor: null });
                if (teamModelsEnabled && request.path === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1) {
                    const { application, applications } = TeamCredentialResourceDiscoverInputV1Schema.parse(request.body);
                    // A model belongs to the one Provider application that serves it, as the Home's catalog states it.
                    const page = (binding?: typeof application) => ({ resources: [teamResource(
                        !applications || (binding && 'implementationIdentity' in binding && binding.implementationIdentity.localId === 'openai')
                            ? binding : undefined)], nextCursor: null });
                    return Response.json(TeamCredentialResourceDiscoveryPageV1Schema.parse({ ...page(application), failures: [],
                        ...(applications ? { applicationPages: applications.map(page) } : {}) }));
                }
                // An unanswered catalog reads as an unsupported Home, which withdraws every Provider model this Machine supplied.
                if (request.path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 && request.method === 'GET') {
                    return Response.json(ProviderConnectionsRowReadResponseV1Schema.parse({ status: 'present', revision: 1,
                        content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } }));
                }
                // Session-status admission still performs a finite single-Team read.
                if (teamModelsEnabled && request.path === '/v1/teams/credential-resources/entitled/list') {
                    const { application } = TeamCredentialResourceReadInputV1Schema.parse(request.body);
                    return Response.json({ resources: [teamResource(application)], nextCursor: null });
                }
                if (restrictedReviewMachine && request.path === '/v1/machines') {
                    const restricted = readRestrictedReviewMachine(request);
                    return Response.json([detachedStart.projectMachineRow({ headers: request.headers }), restricted]);
                }
                if (restrictedReviewMachine && request.path === '/v1/machines/read-batch') {
                    return createMachineReadBatchResponseFixture(request.body, id => id === 'machine_1'
                        ? detachedStart.projectMachineRow({ headers: request.headers })
                        : id === 'restricted_machine' ? readRestrictedReviewMachine(request) : null);
                }
                const detachedResponse = await detachedStart.handle(request.url, { method: request.method,
                    headers: request.headers, signal: request.signal,
                    ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}) });
                if (detachedResponse) return detachedResponse;
                const detachedSendResponse = await detachedSend.handle(request.url, { method: request.method,
                    headers: request.headers, signal: request.signal,
                    ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}) });
                if (detachedSendResponse) return detachedSendResponse;
                if (refuseReviewStartBeforeDispatch && request.path === '/v1/actions/review.start') {
                    return Response.json(ExternalActionHttpErrorSchema.parse({ error: 'invalid_request', code: 'action_not_admitted',
                        requestId: record(request.body).requestId }), { status: 502 });
                }
                const reviewResponse = await reviewStart.handle(request.url, { method: request.method,
                    headers: request.headers, signal: request.signal,
                    ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}) });
                if (reviewResponse && request.path === '/v1/actions/review.start') await reviewReply;
                if (reviewResponse && breakReviewStartReply && request.path === '/v1/actions/review.start') throw new TypeError('Failed to fetch');
                if (reviewResponse && loseReviewStartAcknowledgement && request.path === '/v1/actions/review.start') {
                    return Response.json(ExternalActionHttpErrorSchema.parse({ error: 'invalid_request', code: 'action_outcome_unknown',
                        requestId: record(request.body).requestId, diagnostic: { reason: 'daemon_acknowledgement_lost' } }), { status: 502 });
                }
                if (reviewResponse) return reviewResponse;
                for (const boundary of [countReview, crewStart, messageSend, messageDescriptor]) {
                    const response = await boundary.handle(request.url, { method: request.method,
                        headers: request.headers, signal: request.signal,
                        ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}) });
                    if (response) return response;
                }
                const artifactUrl = new URL(request.url);
                const artifactResponse = artifactStore.handle(artifactUrl.pathname + artifactUrl.search, { method: request.method,
                    headers: request.headers, signal: request.signal,
                    ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}) });
                if (artifactResponse) return artifactResponse;
                if (request.path === '/v1/actions/review.engines.list' && reviewInventoryBoundary) return await reviewInventoryBoundary(request);
                if (request.path === '/v1/actions/review.engines.list') return Response.json(ExternalActionResponseEnvelopeV1Schema.parse({
                    v: 1, actionId: 'review.engines.list', requestId: record(request.body).requestId,
                    execution: { ok: true, result: { items: Object.keys(backends).map((engineId) => ReviewEngineListItemSchema.parse({
                        engineId, value: engineId === 'coderabbit' || engineId === 'deepsec'
                            ? buildBackendTargetKeyV2({ kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[engineId] }) : engineId,
                        label: engineId, enabled: backends[engineId]!.available,
                        ...(!backends[engineId]!.available ? { available: false, unavailableCode: 'notInstalled', readiness: 'notInstalled' } : {}),
                        ...(engineId === signedOutEngineId ? { readiness: 'needsSignIn' } : {}),
                        capabilities: { structuredNarration: true, sessionTranscript: reviewTranscriptAvailable && engineId !== 'codex' },
                        ...(reviewProfileIds[engineId] ? { profileId: reviewProfileIds[engineId] } : {}),
                        ...reviewRunners[engineId],
                        ...(engineId === 'deepsec' && legacyCostQuestion ? { costConsent: legacyCostQuestion } : {}),
                    })) } },
                }));
                if (request.method === 'POST' && request.path === runPendingPath) {
                    const { localId, content, requestedAction } = SessionExecutionRunPendingEnqueueRequestV1Schema.parse(request.body);
                    const recipient = { kind: 'execution_run', runId: 'run_1' };
                    return Response.json({ didWrite: true, pendingVersion: 1, recipient, requestedAction,
                        pending: { localId, content, recipient, requestedAction, status: 'queued', position: 1,
                            createdAt: 1, updatedAt: 1, discardedAt: null, discardedReason: null } });
                }
                if (request.path === '/v1/features') return Response.json(FeaturesResponseSchema.parse({
                    features: { ...(restrictedReviewMachine ? { machines: { enabled: true, accessClassRead: { enabled: true } } } : {}), ...(runFollowHttp ? { sessions: { enabled: true, following: { enabled: true } } } : {}), workflows: { enabled: true, ...(reviewOriginRunSupported ? { reviewOriginRun: { enabled: true } } : {}) }, execution: { runs: { enabled: true } }, teams: { enabled: true, credentialResources: { enabled: true } }, encryption: { plaintextStorage: { enabled: true }, accountOptOut: { enabled: true } } },
                    // As the server's connected-services feature advertises them (apps/server connectedServicesFeature.ts).
                    capabilities: { connectedServices: { qualifiedAccounts: { protocolVersion: 4 } },
                        session: { pendingInput: { protocolVersion: 3 } }, accountStoredContentCompatibility: { v: 1, currentProtocolVersion: 3, minimumProtocolVersion: 3, declarationTransport: 'http-header-and-socket-auth-v1' } },
                }));
                if (request.path === '/v1/machines') return Response.json([createPlainMachineRowFixture({ id: 'machine_1', accountId: 'account_1' })]);
                if (request.path === '/v1/machines/managed/actions/list') return Response.json(ManagedMachineActionOutputSchemasV1['machines.managed.list'].parse({ machines: [] }));
                if (request.path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(request.body,
                    id => id === 'machine_1' ? createPlainMachineRowFixture({ id, accountId: 'account_1' }) : null);
                if (request.path === '/v1/machines/machine_1') return Response.json({ machine: createPlainMachineRowFixture({ id: 'machine_1', accountId: 'account_1' }) });
                if (request.path === '/v2/account/settings/history') return Response.json({ snapshots: [] });
                if (request.path === '/v1/account/authoring-memory/lastUsedProfile') return Response.json({ status: 'absent' });
                if (request.path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
                if (request.path === '/v1/account/encryption/currentness' && accountMode === 'plain') {
                    return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                }
                if (request.path === '/v1/home/governance/get' && record(request.body).projection === 'session_defaults') {
                    return Response.json({ homeDefaults: null });
                }
                if (request.path === '/v1/account/project-rows/read' && (improveProjectRounds !== undefined || improveProjectRead)) {
                    const { ProjectAccountRowReadRequestV1Schema } = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
                    const { createProjectAccountRowCipherV1 } = await import('@happier-dev/protocol/projects/projectAccountRowCipherV1');
                    const { key } = ProjectAccountRowReadRequestV1Schema.parse(request.body);
                    if (key.kind === 'project-session-defaults' && key.projectKey === 'improve-project') {
                        const reply = await improveProjectRead?.();
                        if (reply) return reply;
                        const cipher = createProjectAccountRowCipherV1({ mode: 'plain' });
                        return Response.json({ status: 'present', row: { key, revision: 1, content: cipher.seal({
                            key, value: { settings: improveProjectRounds === undefined ? {} : { automaticFixRounds: { maxRounds: improveProjectRounds } } },
                        }) } });
                    }
                    return Response.json({ status: 'absent' });
                }
                if (request.path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs: projectWorkspaceRefs }));
                if (request.path === '/v1/reviews/creation-audience' && creationAudienceBoundary) {
                    const projectSourceId = String(record(request.body).projectSourceId);
                    creationAudienceRequests.push(projectSourceId);
                    return creationAudienceBoundary(projectSourceId);
                }
                if (request.path === ACP_CATALOG_ROWS_ROUTE_V1) return Response.json(AcpCatalogRowReadResponseV1Schema.parse({ status: 'absent' }));
                if (request.path === PROFILE_ROWS_ROUTE_V1 || request.path === PROFILE_RECORD_READ_ROUTE_V1
                    || request.path === PROFILE_TRANSFER_ROUTE_V1 || request.path === PROFILE_REFERENCE_GUARD_ROUTE_V1) {
                    const transferControl = ProfileTransferRowReadResponseV1Schema.parse({ status: 'present', revision: 1,
                        content: { t: 'plain', v: { v: 1, phase: 'active', sourceSettingsVersion: 0, migratedLogicalRevision: 1,
                            inventory: publishedProfiles.map(profile => ({ kind: 'account_row', id: profile.id, revision: 1 })) } } });
                    if (request.path === PROFILE_TRANSFER_ROUTE_V1) return Response.json(transferControl);
                    if (request.path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json(ProfileReferenceGuardReadResponseV1Schema.parse({ status: 'ready', revision: 1 }));
                    const rows = publishedProfiles.map(profile => ({ id: profile.id, revision: 1,
                        content: sealProfileRecordContentV1({ writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, mode: 'plain', material: null, record: { v: 1, id: profile.id,
                            definition: { kind: 'legacy', profile }, enabled: true, secretBindings: {}, promptStack: [], skillSeeds: [] } }) }));
                    if (request.path === PROFILE_RECORD_READ_ROUTE_V1) {
                        const selected = rows.find(row => row.id === record(request.body).id);
                        const row = selected ? { status: 'present', revision: selected.revision, content: selected.content } : { status: 'absent' };
                        return Response.json(ProfileRowReadWithTransferV1Schema.parse({ row, transferControl }));
                    }
                    return Response.json(ProfileRowsListResponseV1Schema.parse({ status: 'listed', complete: true, nextCursor: null,
                        referenceGuardRevision: 1, transferControl, diagnostics: [], rows }));
                }
                const roleOverridesPath = `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/role-overrides`;
                if (request.path === roleOverridesPath || request.path === PROMPT_LIBRARY_ROWS_ROUTE_V1) {
                    await rolesGate;
                    const row = { revision: 1, content: { t: 'plain', v: { key: 'role-overrides', value: { v: 1, overrides: roleOverrides } } } };
                    if (request.path === roleOverridesPath) {
                        return Response.json(PromptLibraryRowReadResponseV1Schema.parse({ status: 'present', ...row }));
                    }
                    return Response.json(PromptLibraryRowsListResponseV1Schema.parse({ status: 'listed', rows: [{ key: 'role-overrides', ...row }] }));
                }
                if (request.path === '/v1/account/saved-secrets/resources/materials' || request.path === '/v1/account/saved-secrets/resources') {
                    const materials = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: secretAvailable ? [{
                        resourceId: 'personal-secret', encryptionMode: 'plain', recipientEnvelope: null,
                        storedContent: { t: 'plain', v: { v: 1, name: 'Personal secret', kind: 'token', value: 'sealed-secret' } },
                        entry: { ref: secretRef, source: 'shared_resource', relationship: 'owner', name: 'Personal secret', kind: 'token', revision: 1,
                            materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
                    }] : [] });
                    return Response.json(request.path.endsWith('/materials') ? materials : { resources: materials.resources.map(resource => resource.entry) });
                }
                if (request.method === 'GET' && request.path === '/v1/sessions/session_1/messages') {
                    return Response.json(SessionMessagesPageV1Schema.parse({ messages: [], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null }));
                }
                if (request.method === 'GET' && request.path === '/v1/sessions/session_1/turns') {
                    const session = getStorage().getState().sessions.session_1!;
                    return Response.json(session.sessionTurns ?? buildSessionTurnsProjectionV1({
                        sessionId: session.id, updatedAt: session.updatedAt, turns: [],
                    }));
                }
                if (request.path === '/v2/sessions/session_1') {
                    const session = getStorage().getState().sessions.session_1!;
                    return Response.json(V2SessionByIdResponseSchema.parse({ session: createPlainSessionCurrentProjectionRecordFixture({
                        id: session.id, active: session.active, seq: session.seq, metadata: session.metadata,
                    }) }));
                }
                return undefined;
            }).handle,
        });
        serverId = home.homes.home!.id;
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.homes.home!.serverUrl);
        if (!credentials) throw new Error('Fixture credentials unavailable');
        // The fixture answers this check itself; a Home that is away doesn't.
        const { pushRuntimeFetchOverlay } = await import('@/utils/system/runtimeFetch');
        stopHomeChecks = pushRuntimeFetchOverlay(next => async (url, init) => {
            if (homeOffline && new URL(String(url)).pathname === '/v1/auth/ping') throw new TypeError('Failed to fetch');
            return next(url, init);
        });
        await restoreConnectionToActiveServer(credentials);
        const session = createSessionFixture({ id: 'session_1', serverId, active: true, pendingVersion: 3,
            metadata: { path: '/repo', host: 'tester.local', homeDir: '/Users/tester', machineId: 'machine_1', flavor: 'claude' } });
        const machine = createMachineFixture({ id: 'machine_1', activeAt: Date.now(), storageMode: 'plain' });
        // Account activation reloads the persisted settings of its scope, so the Account's choices live there too.
        const launcherSettings = { ...settingsDefaults, experiments: true, featureToggles: { 'execution.runs': true, teams: true }, backendEnabledByTargetKey: {}, sessionMessageSendMode: 'server_pending' as const, currentSecretBindingsByProfileId: {} };
        saveAccountSettings({ serverId, accountId: 'account_1' }, launcherSettings, 1);
        getStorage().setState({ sessions: { session_1: session },
            settings: launcherSettings,
            settingsVersion: 1, settingsScope: { serverId, accountId: 'account_1' }, profileScope: { serverId, accountId: 'account_1' } });
        if (!restrictedReviewMachine) await publishMachineInventoryForTest({ serverId, accountId: 'account_1' }, [machine]);
        await ensureSessionDraftRepositoryHydrated({ serverId, accountId: 'account_1' });
    });
    afterEach(async () => { await disconnectActiveServerConnection(); await standardCleanup(); stopHomeChecks?.(); await home?.dispose(); restorePopoverGlobals?.(); });

    it('saves the mounted Review as an editable Hunt through the agent Action executor without starting it', async () => {
        const reviewers = [
            { kind: 'engine', engineId: 'claude', modelId: 'first-model', options: { feature: 'auth' }, includeSessionTranscript: true,
                runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                modelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'first-model' },
                connectedServices: { v: 2, bindingsByServiceId: {
                    'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'work' },
                } } },
            { kind: 'engine', engineId: 'claude', modelId: 'second-model', options: { feature: 'storage' },
                runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                modelSelection: { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'second-model' },
                connectedServices: null },
            { kind: 'person', principal: { kind: 'account', accountId: 'alice' }, required: true },
        ];
        const steps = [
            { kind: 'review', reviewers, instructions: 'Check security' },
            { kind: 'verify', reviewers: [{ kind: 'session', session: { serverId, sessionId: 'session_1' } }], instructions: '' },
        ];
        const CurrentUi = await createMountedCurrentUiContextWrapper();
        await mount({ intent: 'review', workspace: { machineId: 'machine_1', cwd: '/repo' },
            initialActionInput: { reviewers, steps, then: 'fix', outputs: ['walkthrough'],
                secretReferenceOverlay: { v: 1, bindings: { API_KEY: { ref: secretRef, revision: 1 } } } } }, content => <CurrentUi>{content}</CurrentUi>);
        await type('Inspect the current changes');
        const requestsBeforeSave = home.requests.length;
        const executor = createDefaultActionExecutor();
        const currentUi = await executor.execute(ACTION_ID_FAMILIES_V1.current_ui_context[0], {}, { surface: 'agent' });
        if (!currentUi.ok) throw new Error('Expected the mounted Review context');
        const command = CurrentUiContextSnapshotV1Schema.parse(currentUi.result).commands
            .find(command => command.description?.startsWith('review.start.save_as_workflow'));
        expect(command, 'The mounted Review must advertise its Save as Hunt command').toBeDefined();
        await act(async () => {
            expect(await executor.execute(ACTION_ID_FAMILIES_V1.current_ui_context[1], {
                commandId: command!.id,
            }, { surface: 'agent' })).toMatchObject({ ok: true });
        });
        const entry = reviewRouterPush.mock.calls.at(-1)?.[0];
        expect(entry, screen.getTextContent()).toMatchObject({ pathname: '/workflows/new', params: { serverId } });
        const seed = readWorkflowDefinitionDraftSeed(entry.params.definitionDraftSeedId, { serverId, accountId: 'account_1' });
        expect(seed).toMatchObject({ project: { machineId: 'machine_1', directory: '/repo' }, executionTarget: 'session' });
        if (!seed?.draft) throw new Error('Expected an unsaved editable workflow draft');
        const validation = validateWorkflowEditorDraft(seed.draft);
        expect(validation.valid, JSON.stringify(validation.issues)).toBe(true);
        const block = validation.normalizedDefinition?.blocks[0];
        if (block?.kind !== 'action') throw new Error('Expected the ordinary Review start Action');
        expect(block.actionId).toBe('review.start');
        const savedInput = Object.fromEntries(Object.entries(block.input).map(([key, binding]) => {
            if (binding.kind === 'input') return [key, seed.inputValues?.[binding.name]];
            if (binding.kind !== 'literal') throw new Error('Expected retained Review input');
            return [key, binding.value];
        }));
        expect(savedInput).toMatchObject({ reviewers, steps: [steps[0], { ...steps[1], instructions: 'Inspect the current changes' }],
            instructions: 'Inspect the current changes', then: 'fix', outputs: ['walkthrough'],
            sourceSession: { serverId, sessionId: 'session_1' },
            secretReferenceOverlay: { v: 1, bindings: { API_KEY: { ref: secretRef, revision: 1 } } } });
        expect(savedInput).not.toHaveProperty('reviewRound');
        expect(savedInput).not.toHaveProperty('reviewReviewerId');
        expect(setWorkflowBlockName(seed.draft, block.id, 'Edited Review').blocks[0]?.name).toBe('Edited Review');
        expect(emittedStarts).toEqual([]);
        expect(relayedReviewStarts).toEqual([]);
        expect(home.requests.slice(requestsBeforeSave).filter(request => request.method !== 'GET'
            && !(request.method === 'POST' && ['/v1/plugins/availability/materializations/read', '/v2/sessions/read-batch'].includes(request.path)))).toEqual([]);
        expect(input().props.value).toBe('Inspect the current changes');
    });
    it('reports a failed mounted Hunt save to the agent and keeps the visible draft error', async () => {
        const CurrentUi = await createMountedCurrentUiContextWrapper();
        await mount({ intent: 'review', workspace: { machineId: 'machine_1', cwd: '/repo' },
            initialActionInput: { reviewers: [], steps: [{ kind: 'review', reviewers: [], instructions: '' }] } },
        content => <CurrentUi>{content}</CurrentUi>);
        await type('Inspect the current changes');
        const executor = createDefaultActionExecutor();
        const currentUi = await executor.execute(ACTION_ID_FAMILIES_V1.current_ui_context[0], {}, { surface: 'agent' });
        if (!currentUi.ok) throw new Error('Expected the mounted Review context');
        const command = CurrentUiContextSnapshotV1Schema.parse(currentUi.result).commands
            .find(command => command.description?.startsWith('review.start.save_as_workflow'));
        expect(command).toBeDefined();
        await act(async () => {
            expect(await executor.execute(ACTION_ID_FAMILIES_V1.current_ui_context[1], {
                commandId: command!.id,
            }, { surface: 'agent' })).toMatchObject({ ok: false, error: 'internal_error' });
        });
        expect(screen.findByTestId('execution-run-conversation-error')).not.toBeNull();
        expect(reviewRouterPush).not.toHaveBeenCalled();
        expect(input().props.value).toBe('Inspect the current changes');
        expect(emittedStarts).toEqual([]);
        expect(relayedReviewStarts).toEqual([]);
    });
    it.each(['Inspect this project', ''])('saves an ordinary detached Review with its selected project and no invented Session (focus: %j)', async (focus) => {
        await mount({ intent: 'review', sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' },
            initialActionInput: { reviewers: [{ kind: 'engine', engineId: 'claude' }] } });
        if (focus) await type(focus);
        await screen.pressByTestIdAsync('review-start-advanced:header');
        const requestsBeforeSave = home.requests.length;
        await screen.pressByTestIdAsync('review-start-save-as-workflow');
        const entry = reviewRouterPush.mock.calls.at(-1)?.[0];
        expect(entry, screen.getTextContent()).toMatchObject({ pathname: '/workflows/new', params: { serverId } });
        const seed = readWorkflowDefinitionDraftSeed(entry.params.definitionDraftSeedId, { serverId, accountId: 'account_1' });
        expect(seed).toMatchObject({ project: { machineId: 'machine_1', directory: '/repo' }, executionTarget: 'detached_run' });
        const block = seed?.draft?.blocks[0];
        if (block?.kind !== 'action') throw new Error('Expected the ordinary Review Action');
        expect(block.input).toMatchObject({ target: { kind: 'literal', value: { kind: 'detached' } },
            cwd: { kind: 'literal', value: '/repo' }, instructions: { kind: 'literal', value: focus || t('reviewWalkthrough.dialog.defaultInstructions') } });
        expect(block.input).not.toHaveProperty('sessionId');
        expect(block.input).not.toHaveProperty('sourceSession');
        expect(emittedStarts).toEqual([]);
        expect(relayedReviewStarts).toEqual([]);
        expect(home.requests.slice(requestsBeforeSave).filter(request => request.method !== 'GET')).toEqual([]);
    });
    it.each([
        { name: 'detached Agent', sessionId: null, active: false, reviewers: [{ kind: 'engine' as const, engineId: 'claude' }] },
        { name: 'active Session Agent', sessionId: 'session_1', active: true, reviewers: [{ kind: 'engine' as const, engineId: 'claude' }] },
        { name: 'stopped Session Agent', sessionId: 'session_1', active: false, reviewers: [{ kind: 'engine' as const, engineId: 'claude' }] },
        { name: 'active Session person-only', sessionId: 'session_1', active: true, reviewers: [
            { kind: 'person' as const, principal: { kind: 'account' as const, accountId: 'alice' }, required: true },
        ] },
        { name: 'stopped Session person-only', sessionId: 'session_1', active: false, reviewers: [
            { kind: 'person' as const, principal: { kind: 'account' as const, accountId: 'alice' }, required: true },
        ] },
    ])('returns a sheet-hosted Review selection through its footer without starting a Review ($name)', async ({ sessionId, active, reviewers }) => {
        if (sessionId !== null) getStorage().setState(state => ({ sessions: { session_1: {
            ...state.sessions.session_1!, active,
        } } }));
        let footer: React.ReactNode = null;
        const onLaunchSelection = vi.fn();
        await mount({ intent: 'review', sessionId, workspace: { machineId: 'machine_1', cwd: '/repo' },
            reviewSelectionProjection: 'composition', onLaunchSelection,
            sheet: { onFooterChange: next => { footer = next; }, onCancel: vi.fn() },
            initialActionInput: { cwd: '/earlier-folder', reviewers } });
        await waitFor(() => expect(composer().isSendDisabled).toBe(false));
        const footerScreen = await renderScreen(<>{footer}</>);
        expect(footerScreen.findByTestId('review-start-footer-start')).toBeNull();
        // A folder the person chooses leads the body, as on a phone; the footer holds only a fixed place.
        if (sessionId === null) {
            expect(footerScreen.findByTestId('run-start-where-chips')).toBeNull();
            expect(screen.findByTestId('run-start-machine-row')).not.toBeNull();
        }
        await footerScreen.pressByTestIdAsync('review-start-footer-use-selection');
        await waitFor(() => expect(onLaunchSelection).toHaveBeenCalledWith(expect.objectContaining({
            kind: 'reviewComposition', input: expect.objectContaining({ reviewers,
                ...(sessionId === null ? { cwd: '/repo', target: { kind: 'detached' } } : { cwd: '/earlier-folder', sessionId }) }),
        })));
        if (sessionId !== null) expect(onLaunchSelection.mock.calls[0]?.[0].input).not.toHaveProperty('target');
        expect(emittedStarts).toEqual([]);
        expect(relayedReviewStarts).toEqual([]);
        expect(outbound).toEqual([]);
    });

    it('says so when the page that asked for a Review selection can no longer take it', async () => {
        const onLaunchSelection = vi.fn();
        await mount({ intent: 'review', sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' },
            reviewSelectionProjection: 'composition', selectionIsCurrent: () => false, onLaunchSelection,
            initialActionInput: { cwd: '/repo', reviewers: [{ kind: 'engine', engineId: 'claude' }] } });
        await waitFor(() => expect(composer().isSendDisabled).toBe(false));
        await send('Review the repository', false);
        await waitFor(() => expect(screen.getTextContent()).toContain(t('common.unavailable')));
        expect(onLaunchSelection).not.toHaveBeenCalled();
    });

    it.each([['repository', false], ['changes', true]] as const)('offers only what a selection for a %s Review keeps', async (scope, offered) => {
        await mount({ intent: 'review', sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' },
            reviewSelectionProjection: 'composition',
            initialActionInput: { ...(scope === 'repository' ? { scope } : {}), cwd: '/repo', reviewers: [{ kind: 'engine', engineId: 'claude' }] } });
        expect(screen.findHostByTestId('review-start-options')).not.toBeNull();
        expect(screen.findHostByTestId('review-start-walkthrough') !== null).toBe(offered);
        expect(screen.findHostByTestId('review-start-then') !== null).toBe(offered);
    });

    it('shows the captured PR as the fixed subject of a Review selection', async () => {
        await mount({ intent: 'review', sessionId: 'session_1', reviewSelectionProjection: 'composition',
            capturedSubjectLabel: 'acme/invoices #17',
            initialActionInput: { reviewers: [{ kind: 'engine', engineId: 'claude' }] } });

        expect(screen.getTextContent()).toContain('acme/invoices #17');
        expect(screen.findHostByTestId('review-start-subject-field.trigger')?.props['aria-readonly']).toBe(true);
    });

    it('keeps an actual Review start unavailable on a stopped Session without resumable state', async () => {
        getStorage().setState(state => ({ sessions: { session_1: { ...state.sessions.session_1!, active: false } } }));
        await mount({ intent: 'review', initialActionInput: { reviewers: [{ kind: 'engine', engineId: 'claude' }] } });
        await settle();
        expect(composer().isSendDisabled).toBe(true);
        expect(emittedStarts).toEqual([]);
        expect(relayedReviewStarts).toEqual([]);
        expect(outbound).toEqual([]);
    });


    it('retains the only review runner’s Team model and consent when reopening the draft', async () => {
        teamModelsEnabled = true;
        backends.roborev = { available: true, intents: ['review'] };
        const runnerAgentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
        reviewRunners = { roborev: { runnerSelection: 'perMember', runnerAgents: [{ agentTarget: runnerAgentTarget, providerProtocols: ['openai-responses'] }] } };
        const consent = { v: 1 as const, sessionId: 'session_1', teamId: teamModel.teamId,
            resourceId: teamModel.resourceId, expectedResourceRevision: teamModel.expectedResourceRevision };
        const reviewers = [{ kind: 'engine', engineId: 'roborev', runnerAgentTarget,
            teamCredentialModel: teamModel, teamCredentialSessionBindingConsent: consent }];
        const scope = { serverId, accountId: 'account_1' };
        const address = { kind: 'session', sessionId: 'session_1' } as const;
        writeExistingSessionDraft({ scope, sessionId: address.sessionId, patch: { executionRunLauncher: { key: 'review', patch: {
            selection: { identity: { correlationId: 'review-draft', inputLocalId: 'review-input' }, actionInput: { reviewers } },
        } } } });

        await mount({ intent: 'review' });
        await waitFor(() => expect(agentRows().some(option => option.testID === 'contextual-start-agent:roborev')).toBe(true));
        await settle();
        const draftKey = composer().launcherDraftKey;
        if (!draftKey) throw new Error('Expected the retained Review draft');
        expect(getSessionDraftDocumentField(getSessionDraftSnapshot(scope, address)?.document ?? null,
            executionRunLauncherDraftFieldPath(draftKey, 'selection'))?.value).toMatchObject({ actionInput: { reviewers } });
    });

    it('retains the Review runner choices on reselection and clears them for a different runner', async () => {
        const engineId = 'roborev';
        const runnerAgentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
        const nextRunner = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
        const codexKey = canonicalTargetKey('codex');
        const claudeKey = canonicalTargetKey('claude');
        backends[engineId] = { available: true, intents: ['review'] };
        reviewRunners = { [engineId]: { runnerSelection: 'perMember', runnerAgents: [
            { agentTarget: runnerAgentTarget, providerProtocols: ['openai-responses'] },
            { agentTarget: nextRunner, providerProtocols: ['anthropic'] },
        ] } };
        const configured = {
            kind: 'engine', engineId, runnerAgentTarget,
            modelSelection: { agentTargetKey: codexKey, providerConnectionId: null, modelId: 'gpt-6.1-luna' },
            connectedServices: { v: 2, bindingsByServiceId: {
                'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'work' },
            } },
            sessionConfigOptionOverrides: { v: 1, updatedAt: 1, overrides: { reasoning_effort: { value: 'high', updatedAt: 1 } } },
        };
        const scope = { serverId, accountId: 'account_1' };
        const address = { kind: 'session', sessionId: 'session_1' } as const;
        writeExistingSessionDraft({ scope, sessionId: address.sessionId, patch: { executionRunLauncher: { key: 'review', patch: {
            selection: { identity: { correlationId: 'runner-draft', inputLocalId: 'runner-input' }, actionInput: { reviewers: [configured] } },
        } } } });
        await mount({ intent: 'review' });
        const engine = agentRows().find(option => option.testID === `contextual-start-agent:${engineId}`);
        if (!engine) throw new Error('Expected the selected panel reviewer');
        await screen.pressByTestIdAsync(`contextual-start-change:${engine.id}`);
        const draftKey = composer().launcherDraftKey;
        if (!draftKey) throw new Error('Expected the retained Review draft');
        const readReviewer = () => {
            const field = getSessionDraftDocumentField(getSessionDraftSnapshot(scope, address)?.document ?? null,
                executionRunLauncherDraftFieldPath(draftKey, 'selection'))?.value;
            const reviewers = record(record(field).actionInput).reviewers;
            return record(Array.isArray(reviewers) ? reviewers[0] : null);
        };
        const chooseRunner = async (targetKey: string) => {
            const runnerMenu = screen.findAllByType(DropdownMenu).find(node =>
                node.props.items.some((item: { testID?: string }) => item.testID === `review-runner:${targetKey}`));
            if (!runnerMenu) throw new Error('Expected the runner picker');
            await act(async () => runnerMenu.props.onSelect(targetKey));
        };
        await waitFor(() => expect(readReviewer()).toMatchObject(configured));
        await chooseRunner(codexKey);
        expect(readReviewer()).toMatchObject(configured);
        await chooseRunner(claudeKey);
        await waitFor(() => expect(readReviewer()).toMatchObject({ kind: 'engine', engineId, runnerAgentTarget: nextRunner }));
        const switched = readReviewer();
        expect(switched.modelSelection ?? null).toBeNull();
        expect(switched.connectedServices ?? null).toBeNull();
        expect(switched.sessionConfigOptionOverrides).toBeUndefined();
    });

    it('adds an independently configured panel member through the shared runner model picker', async () => {
        backends.roborev = { available: true, intents: ['review'] };
        const runnerAgentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
        reviewRunners = { roborev: { runnerSelection: 'perMember', runnerAgents: [{ agentTarget: runnerAgentTarget, providerProtocols: ['openai-responses'] }] } };
        await mount({ intent: 'review', initialActionInput: { reviewers: [{ kind: 'engine', engineId: 'roborev' }] } });
        const engine = agentRows().find(option => option.testID === 'contextual-start-agent:roborev');
        if (!engine) throw new Error('Expected the panel reviewer');
        await screen.pressByTestIdAsync(`contextual-start-change:${engine.id}`);
        await waitFor(() => expect(screen.findByTestId('review-runner-add-member')).not.toBeNull());
        const runnerKey = canonicalTargetKey('codex');
        const runnerMenu = screen.findAllByType(DropdownMenu).find(node =>
            node.props.items.some((item: { id: string }) => item.id === runnerKey));
        if (!runnerMenu) throw new Error('Expected the runner picker');
        await act(async () => runnerMenu.props.onSelect(runnerKey));
        const ref = { agentTargetKey: runnerKey, providerConnectionId: null, modelId: 'gpt-6.1-luna' };
        const modelId = `model-picker-overlay-option:${JSON.stringify([ref.agentTargetKey, null, ref.modelId])}`;
        await waitFor(() => expect(screen.findByTestId(modelId)).not.toBeNull());
        await screen.pressByTestIdAsync(modelId);
        await screen.pressByTestIdAsync('review-runner-add-member');
        const draftKey = composer().launcherDraftKey;
        await waitFor(() => expect(getSessionDraftDocumentField(getSessionDraftSnapshot(
            { serverId, accountId: 'account_1' }, { kind: 'session', sessionId: 'session_1' })?.document ?? null,
            executionRunLauncherDraftFieldPath(draftKey!, 'selection'))?.value).toMatchObject({ actionInput: { reviewers: [
                { kind: 'engine', engineId: 'roborev', runnerAgentTarget, modelSelection: ref, connectedServices: null },
                { kind: 'engine', engineId: 'roborev', runnerAgentTarget, modelSelection: ref, connectedServices: null },
            ] } }));
        await screen.pressByTestIdAsync(`contextual-start-change:${reviewReviewerIdForSelectionV1(1)}`);
        expect(screen.findByTestId('review-runner-member-title')?.props.children).toBe('roborev 2');
    });

    it('edits only declared profile options of the opened reviewer while retaining the mixed roster and consent', async () => {
        backends.deepsec = { available: true, intents: ['review'] };
        reviewProfileIds = { deepsec: 'happier.review.deepsec/review' };
        executionRunProfiles = [{ id: reviewProfileIds.deepsec, intent: 'review', title: 'DeepSec Review',
            compatibleAgents: ['deepsec'], sourceCustody: { kind: 'managed', immutableGenerationId: 'generation-1', installSource: 'archive' }, available: true,
            defaults: { retention: 'resumable', runClass: 'bounded', io: 'streaming' },
            optionsSchema: { type: 'object', additionalProperties: false, properties: {
                thinkingLevel: { type: 'string', enum: ['low', 'high'] },
                executablePath: { type: 'string', title: 'Internal executable' },
                confirmedCostWarning: { type: 'boolean', title: 'Internal cost flag' },
            } },
            optionsInputHints: { fields: [{ path: 'thinkingLevel', title: 'Reasoning effort', widget: 'select',
                options: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }] }] },
        }];
        const reviewers = [
            { kind: 'engine', engineId: 'deepsec', options: { thinkingLevel: 'low', executablePath: '/kept', confirmedCostWarning: true } },
            { kind: 'engine', engineId: 'claude', options: { thinkingLevel: 'low', selectedFeature: 'storage' } },
        ];
        await mount({ intent: 'review', initialActionInput: { reviewers } });
        const engine = agentRows().find(option => option.testID === 'contextual-start-agent:deepsec');
        if (!engine) throw new Error('Expected the chosen DeepSec engine');
        await screen.pressByTestIdAsync(`contextual-start-change:${engine.id}`);
        await waitFor(() => expect(screen.getTextContent()).toContain('Reasoning effort'));
        expect(screen.getTextContent()).not.toContain('Internal executable');
        expect(screen.getTextContent()).not.toContain('Internal cost flag');
        const high = screen.root.findAll(node => typeof node.type === 'string'
            && node.props.role === 'radio' && node.props.accessibilityLabel === 'High'
            && typeof node.props.onPress === 'function')[0];
        if (!high) throw new Error('Expected the declared High effort choice');
        await act(async () => high.props.onPress());
        const draftKey = composer().launcherDraftKey;
        if (!draftKey) throw new Error('Expected the retained Review draft');
        await waitFor(() => expect(getSessionDraftDocumentField(getSessionDraftSnapshot(
            { serverId, accountId: 'account_1' }, { kind: 'session', sessionId: 'session_1' })?.document ?? null,
            executionRunLauncherDraftFieldPath(draftKey, 'selection'))?.value).toMatchObject({ actionInput: { reviewers: [
                { ...reviewers[0], options: { ...reviewers[0]!.options, thinkingLevel: 'high' } }, reviewers[1],
            ] } }));
        expect(relayedReviewStarts).toEqual([]);
    });

    it.each([
        { engineId: 'coderabbit', load: () => import('../../../../../../../packages/plugins/review-coderabbit/src/manifest'),
            scope: 'changes', text: { label: 'Instruction files', before: 'old/a.yml', value: 'new/a.yml\nnew/b.yml' },
            choice: { label: 'Severity gate', value: 'major' }, before: { configFiles: ['old/a.yml'], gate: 'minor' },
            after: { configFiles: ['new/a.yml', 'new/b.yml'], gate: 'major' } },
        { engineId: 'clawpatch', load: () => import('../../../../../../../packages/plugins/review-slices/src/manifest'),
            scope: 'repository', text: { label: 'Selected slice IDs', before: 'old-slice', value: 'auth\nstorage' },
            choice: undefined, before: { featureIds: ['old-slice'] }, after: { featureIds: ['auth', 'storage'] } },
        { engineId: 'deepsec', load: () => import('../../../../../../../packages/plugins/review-deepsec/src/manifest'),
            scope: 'changes', text: undefined,
            choice: { label: 'Reasoning effort', value: 'high' }, before: { thinkingLevel: 'low', confirmedCostWarning: true },
            after: { thinkingLevel: 'high', confirmedCostWarning: true } },
        { engineId: 'roborev', load: () => import('../../../../../../../packages/plugins/review-panels/src/manifest'),
            scope: 'changes', text: { label: 'Panel', before: 'old-panel', value: 'maintainers' },
            choice: { label: 'Review type', value: 'security' }, before: { panel: 'old-panel', reviewType: 'design' },
            after: { panel: 'maintainers', reviewType: 'security' } },
    ] as const)('reopens and starts with authored vendor profile options ($engineId)', async scenario => {
        const { engineId, text, choice, before, after } = scenario;
        const { PLUGIN_MANIFEST: manifest } = await scenario.load();
        const profile = manifest.contributes.executionRunProfiles?.find(item => item.id === 'review');
        if (!profile) throw new Error('Expected the vendor’s Review profile');
        const profileId = buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId: profile.id });
        backends[engineId] = { available: true, intents: ['review'] };
        reviewProfileIds = { [engineId]: profileId };
        executionRunProfiles = [{ ...profile, id: profileId, compatibleAgents: [engineId],
            sourceCustody: { kind: 'managed', immutableGenerationId: 'generation-1', installSource: 'archive' }, available: true }];

        const launch = { intent: 'review' as const,
            initialActionInput: { scope: scenario.scope, reviewers: [{ kind: 'engine', engineId, options: before }] } };
        const textField = () => screen.findAllByType(HappierTextField).find(node => node.props.label === text?.label);
        const choiceField = (label: string) => screen.findAllByType(HappierChoiceField).find(node => node.props.label === label);
        async function openReviewer() {
            const row = agentRows().find(option => option.testID === `contextual-start-agent:${engineId}`);
            if (!row) throw new Error('Expected the selected vendor reviewer');
            await screen.pressByTestIdAsync(`contextual-start-change:${row.id}`);
        }

        await mount(launch);
        await openReviewer();
        if (text) {
            expect(textField()?.props.value, `${engineId} should render the declared ${text.label} field`).toBe(text.before);
            await act(async () => textField()!.props.onChangeText(text.value));
        }
        if (choice) {
            const field = choiceField(choice.label);
            expect(field?.props.options ?? []).toContainEqual(expect.objectContaining({ value: choice.value }));
            await act(async () => field!.props.onChange(choice.value));
        }
        const draftKey = composer().launcherDraftKey;
        if (!draftKey) throw new Error('Expected the retained Review draft');
        await waitFor(() => expect(getSessionDraftDocumentField(getSessionDraftSnapshot(
            { serverId, accountId: 'account_1' }, { kind: 'session', sessionId: 'session_1' })?.document ?? null,
            executionRunLauncherDraftFieldPath(draftKey, 'selection'))?.value).toMatchObject({
            actionInput: { reviewers: [{ engineId, options: after }] },
        }));
        await screen.unmount();
        await mount(launch);
        await openReviewer();
        if (text) expect(textField()?.props.value, `${engineId} should restore ${text.label} from the draft`).toBe(text.value);
        if (choice) expect(choiceField(choice.label)?.props.value).toBe(choice.value);

        expect(relayedReviewStarts).toEqual([]);
        await send('Review with the chosen options');
        expect(relayedReviewStarts).toMatchObject([{ reviewers: [{ engineId, options: after }] }]);
    });

    it.each(['normal selection', 'retained explicit runner'] as const)(
        'submits a native panel using Machine login from %s', async initialSelection => {
        const engineId = 'roborev';
        const { PLUGIN_MANIFEST: manifest } = await import('../../../../../../../packages/plugins/review-panels/src/manifest');
        const profile = manifest.contributes.executionRunProfiles?.find(item => item.id === 'review');
        if (!profile) throw new Error('Expected the RoboRev Review profile');
        const profileId = buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId: profile.id });
        const runnerAgentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
        const runnerKey = canonicalTargetKey('codex');
        backends[engineId] = { available: true, intents: ['review'] };
        reviewProfileIds = { [engineId]: profileId };
        executionRunProfiles = [{ ...profile, id: profileId, compatibleAgents: [engineId],
            sourceCustody: { kind: 'managed', immutableGenerationId: 'generation-1', installSource: 'archive' },
            available: true }];
        reviewRunners = { [engineId]: { runnerSelection: 'perMember',
            runnerAgents: [{ agentTarget: runnerAgentTarget, providerProtocols: ['openai-responses'] }] } };
        const panel = () => screen.findAllByType(HappierTextField).find(field => field.props.label === 'Panel');
        const runnerMenu = () => screen.findAllByType(DropdownMenu).find(node =>
            node.props.items.some((item: { testID?: string }) => item.testID === `review-runner:${runnerKey}`));
        async function openReviewer() {
            const row = agentRows().find(option => option.testID === `contextual-start-agent:${engineId}`);
            if (!row) throw new Error('Expected the selected RoboRev reviewer');
            await screen.pressByTestIdAsync(`contextual-start-change:${row.id}`);
        }
        const existing = initialSelection === 'retained explicit runner' ? {
            runnerAgentTarget, modelSelection: { agentTargetKey: runnerKey, providerConnectionId: 'saved-account', modelId: 'saved-model' },
            options: { panel: 'repository-panel' },
        } : {};
        const launch = { intent: 'review' as const,
            initialActionInput: { scope: 'changes', reviewers: initialSelection === 'normal selection'
                ? [{ kind: 'engine', engineId: 'claude' }]
                : [{ kind: 'engine', engineId, ...existing }] } };
        await mount(launch);
        if (initialSelection === 'normal selection') {
            await showAgentChoices();
            await screen.pressByTestIdAsync(`contextual-start-agent:${engineId}`);
            await screen.pressByTestIdAsync('contextual-start-agent:claude');
            await settle();
        }
        await openReviewer();
        if (initialSelection === 'normal selection') {
            expect(panel()?.props.disabled, 'the engine must not acquire an explicit runner on selection').toBe(false);
            await act(async () => panel()!.props.onChangeText('repository-panel'));
        } else {
            expect(panel()?.props).toMatchObject({ value: 'repository-panel', disabled: true });
            const machineLogin = runnerMenu()?.props.items.find((item: { testID?: string }) => item.testID === 'review-runner:machine-login');
            expect(machineLogin, 'the person needs a way to remove the explicit account').toBeDefined();
            await act(async () => runnerMenu()!.props.onSelect(machineLogin!.id));
        }
        expect(panel()?.props).toMatchObject({ value: 'repository-panel', disabled: false });
        const draftKey = composer().launcherDraftKey;
        if (!draftKey) throw new Error('Expected the retained Review draft');
        const readRetainedReviewers = () => {
            const field = getSessionDraftDocumentField(getSessionDraftSnapshot(
                { serverId, accountId: 'account_1' }, { kind: 'session', sessionId: 'session_1' })?.document ?? null,
                executionRunLauncherDraftFieldPath(draftKey, 'selection'))?.value;
            return record(record(field).actionInput).reviewers;
        };
        const expected = { kind: 'engine', engineId, modelSelection: null, connectedServices: null, options: { panel: 'repository-panel' } };
        await waitFor(() => expect(readRetainedReviewers()).toEqual([expected]));
        await screen.unmount();
        await mount(launch);
        await openReviewer();
        expect(panel()?.props).toMatchObject({ value: 'repository-panel', disabled: false });
        await send('Review with the repository panel');
        expect(relayedReviewStarts).toHaveLength(1);
        expect(relayedReviewStarts[0]?.reviewers).toEqual([expected]);
    });

    it('requests the selected reviewer Profile and custody from the Review launcher draft', async () => {
        const profileSourceCustody = { kind: 'managed', immutableGenerationId: 'generation-1', installSource: 'archive' } as const;
        const selected = { engineId: 'claude', profileId: 'fixture.claude/security', profileSourceCustody };
        reviewProfileIds = { claude: 'fixture.claude/review' };
        executionRunProfiles = [reviewProfileIds.claude, selected.profileId].map(id => ({
            id, title: id === selected.profileId ? 'Security' : 'Review', intent: 'review', available: true,
            compatibleAgents: ['claude'], sourceCustody: profileSourceCustody,
            defaults: { retention: 'resumable', runClass: 'bounded', io: 'streaming' },
        }));
        const reviewers = [{ kind: 'engine', ...selected }, { kind: 'engine', engineId: 'codex' }];

        await mount({ intent: 'review', initialActionInput: { reviewers } });
        const inventoryRequests = () => home.requests.filter(request => request.path === '/v1/actions/review.engines.list');
        await vi.waitFor(() => expect(inventoryRequests().length).toBeGreaterThan(0));
        const inputs = inventoryRequests().map(request => record(record(request.body).input));
        expect(inputs, 'Review inventory must resolve the explicit draft Profile').toContainEqual(
            expect.objectContaining({ profileSelections: expect.arrayContaining([selected]) }),
        );
    });

    it('asks which of a tool\'s reviews to run on its own card, and never a second time in Advanced', async () => {
        const profileSourceCustody = { kind: 'managed', immutableGenerationId: 'generation-1', installSource: 'archive' } as const;
        reviewProfileIds = { claude: 'fixture.claude/review' };
        executionRunProfiles = ['review', 'security', 'codex-review'].map(id => ({ id: `fixture.claude/${id}`, title: id, intent: 'review',
            available: true, compatibleAgents: [id === 'codex-review' ? 'codex' : 'claude'], sourceCustody: profileSourceCustody,
            defaults: { retention: 'resumable', runClass: 'bounded', io: 'streaming' } }));
        await mount({ intent: 'review' });
        const { ReviewStartBody } = await import('./ReviewStartBody');
        const [claude] = await reviewers(['claude']);
        await screen.pressByTestIdAsync('review-start-advanced:header');
        expect(screen.findByTestId('review-start-report-switch')).not.toBeNull();
        const offered = () => [...new Set(screen.root.findAll(node => String(node.props.testID ?? '').startsWith('execution-run-launcher-profile:'))
            .map(node => node.props.testID))];
        expect(offered()).toEqual([]);
        await screen.pressByTestIdAsync('contextual-start-change:' + claude);
        await waitFor(() => expect(offered()).toEqual(['execution-run-launcher-profile:fixture.claude/review', 'execution-run-launcher-profile:fixture.claude/security']));
        await screen.pressByTestIdAsync('execution-run-launcher-profile:fixture.claude/security');
        await settle();
        const stored = () => screen.findByType(ReviewStartBody).props.input.reviewers;
        expect(stored()).toEqual([{ kind: 'engine', engineId: 'claude', profileId: 'fixture.claude/security', profileSourceCustody }]);
        // The list reads the chosen review's own facts again; its row then offers the way back.
        await waitFor(() => expect(screen.findByTestId('contextual-start-change:' + claude)).not.toBeNull());
        if (offered().length === 0) await screen.pressByTestIdAsync('contextual-start-change:' + claude);
        await waitFor(() => expect(offered()).toHaveLength(2));
        await screen.pressByTestIdAsync('execution-run-launcher-profile:fixture.claude/review');
        await settle();
        expect(stored()).toEqual([{ kind: 'engine', engineId: 'claude' }]);
    });

    it('starts with the reopened alternate reviewer Profile and its options', async () => {
        const defaultProfileId = 'fixture.claude/review';
        const selectedProfileId = 'fixture.claude/security';
        const profileSourceCustody = { kind: 'managed', immutableGenerationId: 'generation-1', installSource: 'archive' } as const;
        executionRunProfiles = [
            { id: defaultProfileId, title: 'Review', option: 'ordinaryFocus', label: 'Ordinary focus' },
            { id: selectedProfileId, title: 'Security', option: 'securityFocus', label: 'Security focus' },
        ].map(({ option, label, ...profile }) => ({
            ...profile, intent: 'review', available: true, compatibleAgents: ['claude'], sourceCustody: profileSourceCustody,
            defaults: { retention: 'resumable', runClass: 'bounded', io: 'streaming' },
            optionsSchema: { type: 'object', additionalProperties: false, properties: { [option]: { type: 'string' } } },
            optionsInputHints: { fields: [{ path: option, title: label, widget: 'text' }] },
        }));
        const defaultRow = ReviewEngineListItemSchema.parse({ engineId: 'claude', value: 'claude', label: 'Claude', enabled: true,
            capabilities: { structuredNarration: true }, profileId: defaultProfileId, profileSourceCustody });
        const selectedRow = ReviewEngineListItemSchema.parse({ ...defaultRow, profileId: selectedProfileId });
        const selection = { engineId: 'claude', profileId: selectedProfileId, profileSourceCustody };
        reviewInventoryBoundary = async request => {
            const body = record(request.body);
            const { profileSelections } = record(body.input);
            const selected = Array.isArray(profileSelections) && profileSelections.some(entry =>
                record(entry).engineId === selection.engineId && record(entry).profileId === selection.profileId);
            return Response.json(ExternalActionResponseEnvelopeV1Schema.parse({
                v: 1, actionId: 'review.engines.list', requestId: body.requestId,
                execution: { ok: true, result: { items: [defaultRow], ...(selected ? { selectionItems: [selectedRow] } : {}) } },
            }));
        };
        const reviewer = { kind: 'engine', ...selection, options: { securityFocus: 'orders' } };
        const inventoryRequests = () => home.requests.filter(request => request.path === '/v1/actions/review.engines.list');
        const addressedSelection = () => expect(inventoryRequests().map(request => record(record(request.body).input)))
            .toContainEqual(expect.objectContaining({ profileSelections: expect.arrayContaining([selection]) }));
        await mount({ intent: 'review', initialActionInput: { reviewers: [reviewer] } });
        await waitFor(addressedSelection);
        await type('Review order authorization');
        const draftKey = composer().launcherDraftKey;
        if (!draftKey) throw new Error('Expected the retained Review draft');
        const savedSelection = () => getSessionDraftDocumentField(getSessionDraftSnapshot(
            { serverId, accountId: 'account_1' }, { kind: 'session', sessionId: 'session_1' })?.document ?? null,
            executionRunLauncherDraftFieldPath(draftKey, 'selection'))?.value;
        await waitFor(() => expect(savedSelection()).toMatchObject({ actionInput: { reviewers: [reviewer] } }));

        const earlierReads = inventoryRequests().length;
        await screen.unmount();
        await mount({ intent: 'review', initialActionInput: { reviewers: [{ kind: 'engine', engineId: 'claude' }] } });
        await waitFor(() => expect(inventoryRequests().length).toBeGreaterThan(earlierReads));
        expect(inventoryRequests().slice(earlierReads).map(request => record(record(request.body).input)))
            .toContainEqual(expect.objectContaining({ profileSelections: expect.arrayContaining([selection]) }));
        const engine = agentRows().find(option => option.testID === 'contextual-start-agent:claude');
        if (!engine) throw new Error('Expected the reopened reviewer');
        await screen.pressByTestIdAsync('contextual-start-change:' + engine.id);
        await waitFor(() => expect(screen.getTextContent()).toContain('Security focus'));
        expect(screen.getTextContent()).not.toContain('Ordinary focus');
        const settledReads = inventoryRequests().length;
        const fields = screen.findAllByType(ActionInputFields).find(node => node.props.fields.some(
            (field: { path: string }) => field.path === 'securityFocus'));
        if (!fields) throw new Error('Expected the reopened Profile options');
        await act(async () => fields.props.onPatch({ securityFocus: 'payments' }));
        await type('Review payment authorization');
        await waitFor(() => expect(savedSelection()).toMatchObject({ actionInput: { reviewers: [
            { ...reviewer, options: { securityFocus: 'payments' } },
        ] } }));
        await waitFor(() => expect(composer().isSendDisabled).toBe(false));
        expect(inventoryRequests()).toHaveLength(settledReads);
        expect(relayedReviewStarts).toEqual([]);
        await send('Review payment authorization');
        expect(relayedReviewStarts).toMatchObject([{ instructions: 'Review payment authorization', reviewers: [
            { ...reviewer, options: { securityFocus: 'payments' } },
        ] }]);
    });


    it('explains why detached Review Start waits for the selected machine’s reviewer inventory', async () => {
        const requestInput = { sessionId: null, machineId: 'machine_1', includeDisabled: true, scope: 'worktree' };
        const inventory = createDeferred<void>();
        reviewInventoryBoundary = async request => {
            await inventory.promise;
            return Response.json(ExternalActionResponseEnvelopeV1Schema.parse({
                v: 1, actionId: 'review.engines.list', requestId: record(request.body).requestId,
                execution: { ok: true, result: { sessionId: null, items: [ReviewEngineListItemSchema.parse({
                    engineId: 'claude', label: 'Claude', enabled: true, available: true, capabilities: { structuredNarration: true },
                })] } },
            }));
        };
        let footer: React.ReactNode = null;
        try {
            await mount({ intent: 'review', sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' },
                sheet: { onFooterChange: next => { footer = next; }, onCancel: vi.fn() },
                initialActionInput: { target: { kind: 'detached' }, instructions: 'Review this folder', reviewers: [{
                    kind: 'agent', choice: { kind: 'preset', presetId: 'release-review', presetName: 'Release reviewer' },
                    placement: { executionTarget: { serverId, machineId: 'machine_1' }, directory: { kind: 'path', path: '/repo' } },
                }] },
            });
            await waitFor(() => expect(home.requests.filter(request => request.path === '/v1/actions/review.engines.list')
                .map(request => record(record(request.body).input))).toContainEqual(requestInput));
            await waitFor(() => expect(screen.findByTestId('execution-run-start-blocked')).toBeNull());
            const pendingFooter = await renderScreen(<>{footer}</>);
            try {
                expect(pendingFooter.findByTestId('review-start-footer-start')?.props.disabled).toBe(true);
                expect(pendingFooter.findByTestId('review-start-footer-status')).not.toBeNull();
                // Said once: the sheet's own footer, not also the field.
                expect(startFoot()).toBeUndefined();
            } finally {
                await pendingFooter.unmount();
            }
        } finally {
            inventory.resolve();
        }
        await waitFor(() => expect(composer().isSendDisabled).toBe(false));
        const readyFooter = await renderScreen(<>{footer}</>);
        try {
            expect(readyFooter.findByTestId('review-start-footer-start')?.props.disabled).toBe(false);
            expect(readyFooter.findByTestId('review-start-footer-status')).toBeNull();
        } finally {
            await readyFooter.unmount();
        }
    });

    it('gates standalone Start while the addressed Profile is unresolved', async () => {
        const { ReviewStartBody } = await import('./ReviewStartBody');
        const profileSourceCustody = { kind: 'managed', immutableGenerationId: 'generation-1', installSource: 'archive' } as const;
        const selection = { engineId: 'claude', profileId: 'fixture.claude/security', profileSourceCustody };
        const reviewer = { kind: 'engine', ...selection, options: { securityFocus: 'orders' } };
        const defaultRow = ReviewEngineListItemSchema.parse({ engineId: 'claude', value: 'claude', label: 'Claude', enabled: true,
            capabilities: { structuredNarration: true }, profileId: 'fixture.claude/review', profileSourceCustody });
        const selectedRow = ReviewEngineListItemSchema.parse({ ...defaultRow, enabled: true, available: true, reviewScopes: ['worktree'],
            unavailableCode: undefined, profileId: selection.profileId });
        let settleSelection = () => {};
        const selectionResponse = new Promise<void>(resolve => { settleSelection = resolve; });
        reviewInventoryBoundary = async request => {
            const body = record(request.body);
            const { profileSelections } = record(body.input);
            const selected = Array.isArray(profileSelections) && profileSelections.some(entry => record(entry).profileId === selection.profileId);
            if (selected) await selectionResponse;
            return Response.json(ExternalActionResponseEnvelopeV1Schema.parse({
                v: 1, actionId: 'review.engines.list', requestId: body.requestId,
                execution: { ok: true, result: { items: [defaultRow], ...(selected ? { selectionItems: [selectedRow] } : {}) } },
            }));
        };
        await mount({ intent: 'review', initialActionInput: { reviewers: [{ kind: 'engine', engineId: 'claude' }] } });
        await type('Review order authorization');
        await waitFor(() => expect(composer().isSendDisabled).toBe(false));
        try {
            await act(async () => screen.findByType(ReviewStartBody).props.onChange((previous: Record<string, unknown>) =>
                ({ ...previous, reviewers: [reviewer] })));
            await waitFor(() => expect(home.requests.filter(request => request.path === '/v1/actions/review.engines.list')
                .map(request => record(record(request.body).input))).toContainEqual(expect.objectContaining({ profileSelections: [selection] })));
            expect(composer().isSendDisabled, 'The Profile is unresolved while the selected inventory response is pending').toBe(true);
        } finally {
            settleSelection();
        }
        expect(relayedReviewStarts).toEqual([]);
    });

    it('keeps healthy reviewer choices available beside a stale retained Profile', async () => {
        const profileSourceCustody = { kind: 'managed', immutableGenerationId: 'old-generation', installSource: 'archive' } as const;
        const stale = { engineId: 'claude', profileId: 'fixture.claude/security', profileSourceCustody };
        const items = ['claude', 'codex'].map(engineId => ReviewEngineListItemSchema.parse({
            engineId, label: engineId, enabled: true, capabilities: { structuredNarration: true },
        }));
        const refusal = { ...items[0], ...stale, enabled: false, available: false, unavailableCode: 'execution_run_profile_stale' };
        reviewInventoryBoundary = async request => {
            const body = record(request.body);
            const { profileSelections } = record(body.input);
            return Response.json(ExternalActionResponseEnvelopeV1Schema.parse({
                v: 1, actionId: 'review.engines.list', requestId: body.requestId,
                execution: { ok: true, result: { items, ...(Array.isArray(profileSelections) ? { selectionItems: [refusal] } : {}) } },
            }));
        };
        await mount({ intent: 'review', initialActionInput: { reviewers: [
            { kind: 'engine', ...stale }, { kind: 'engine', engineId: 'codex' },
        ] } });
        await type('Review with the usable reviewer');
        await waitFor(() => expect(agentRows().some(option => option.testID === 'contextual-start-agent:codex' && option.disabled !== true)).toBe(true));
        // The start settles the stale one by itself, so it only holds back a start with nobody else.
        expect.soft(composer().isSendDisabled).toBe(false);
        expect.soft(screen.findAllByType(SurfaceStateCard).some(card => card.props.diagnosticCode === refusal.unavailableCode)).toBe(true);
        expect(screen.getTextContent()).toContain(t('common.unavailable'));
        const { ReviewStartBody } = await import('./ReviewStartBody');
        const choose = (reviewers: readonly object[]) => act(async () => screen.findByType(ReviewStartBody).props.onChange(
            (previous: Record<string, unknown>) => ({ ...previous, reviewers })));
        await choose([{ kind: 'engine', ...stale }, { kind: 'engine', ...stale }]);
        await waitFor(() => expect(composer().isSendDisabled).toBe(true));
        await choose([{ kind: 'engine', ...stale }, { kind: 'engine', engineId: 'codex' }]);
        await waitFor(() => expect(composer().isSendDisabled).toBe(false));

        const claude = agentRows().find(option => option.testID === 'contextual-start-agent:claude');
        if (!claude) throw new Error('Expected the authored reviewer to remain removable');
        await selectEngine(claude.id);
        await send('Review with the usable reviewer');
        expect(relayedReviewStarts).toMatchObject([{ reviewers: [{ kind: 'engine', engineId: 'codex' }] }]);
    });

    it.each([
        { scenario: 'valid count', answer: { count: 2, unit: 'slices' }, detail: () => t('reviewWalkthrough.start.countedSlices', { count: 2 }) },
        { scenario: 'typed refusal', answer: { ok: false, errorCode: 'permission_denied', error: 'permission_denied' }, detail: () => t('errors.permissionDenied') },
        { scenario: 'unknown refusal', answer: { ok: false, errorCode: 'plugin_action_read_only_required', error: 'plugin_action_read_only_required' },
            detail: () => t('reviewWalkthrough.start.countFailed') },
        { scenario: 'malformed count', answer: { count: 'two', unit: 'slices' }, detail: () => t('reviewWalkthrough.start.countFailed') },
    ])('counts on demand with the reviewer Agent and model addressed by Start ($scenario)', async ({ answer, detail }) => {
        answerCountReview = () => answer;
        backends.deepsec = { available: true, intents: ['review'] };
        reviewProfileIds = { deepsec: 'fixture.engine/review' };
        const runnerAgentTarget = AgentExecutionTargetV1Schema.parse({ kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex });
        reviewRunners = { deepsec: { runnerAgents: [{ agentTarget: runnerAgentTarget, providerProtocols: ['openai-responses'] }],
            runnerSelection: 'perMember' } };
        executionRunProfiles = [{ id: reviewProfileIds.deepsec, intent: 'review', title: 'Review',
            compatibleAgents: ['deepsec'], sourceCustody: { kind: 'managed', immutableGenerationId: 'generation-1', installSource: 'archive' },
            available: true,
            defaults: { retention: 'resumable', runClass: 'bounded', io: 'streaming' },
            actions: [{ kind: 'contributionAction', action: 'count' }], estimateAction: 'count' }];
        const options = { focus: 'storage' };
        const modelSelection = { agentTargetKey: buildBackendTargetKeyV2(runnerAgentTarget),
            modelId: 'test-model', providerConnectionId: null };
        await mount({ intent: 'review', initialActionInput: { reviewers: [
            { kind: 'engine', engineId: 'deepsec', runnerAgentTarget, modelSelection, options },
        ] } });
        await waitFor(() => expect(screen.findByTestId('review-start-advanced:header')).not.toBeNull());
        await screen.pressByTestIdAsync('review-start-advanced:header');
        const countId = `review-start-count:${reviewReviewerIdForSelectionV1(0)}`;
        await waitFor(() => expect(screen.findByTestId(countId)).not.toBeNull());
        expect(countedReviews).toEqual([]);
        await waitFor(() => expect(screen.findByTestId(countId)?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync(countId);
        await waitFor(() => expect(countedReviews).toEqual([{
            action: { pluginId: 'fixture.engine', localId: 'count' }, requiredReadOnly: true,
            input: { cwd: '/repo', options, reviewer: { agentId: 'codex', modelId: 'test-model' } },
        }]));
        await waitFor(() => expect(screen.getTextContent()).toContain(detail()));
        expect(relayedReviewStarts).toEqual([]);
    });

    it('retries the DeepSec repository count in the same sheet after clearing an invalid Folder', async () => {
        const { PLUGIN_MANIFEST: manifest } = await import('../../../../../../../packages/plugins/review-deepsec/src/manifest');
        const profile = manifest.contributes.executionRunProfiles?.find(item => item.id === 'repository-security-audit');
        if (!profile?.estimateAction) throw new Error('Expected the DeepSec repository count action');
        const profileId = buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId: profile.id });
        backends.deepsec = { available: true, intents: ['review'] };
        reviewProfileIds = { deepsec: profileId };
        executionRunProfiles = [{ ...profile, id: profileId, compatibleAgents: ['deepsec'],
            sourceCustody: { kind: 'managed', immutableGenerationId: 'generation-1', installSource: 'archive' }, available: true }];

        const options = { thinkingLevel: 'high' };
        const badFolder = '../outside';
        const refusal = {
            ok: false, errorCode: 'deepsec_invalid_scan_folder',
            error: 'DeepSec requires a folder path relative to the repository.',
        };
        // At the remote Count boundary an omitted Folder is the whole repository. An empty string is invalid too.
        answerCountReview = input => record(record(input).options).folder === undefined
            ? { count: 1, unit: 'files' }
            : refusal;
        await mount({ intent: 'review', sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' },
            reviewSelectionProjection: 'composition', onLaunchSelection: vi.fn(),
            sheet: { onFooterChange: vi.fn(), onCancel: vi.fn() },
            initialActionInput: { cwd: '/repo', scope: 'repository', reviewers: [{ kind: 'engine', engineId: 'deepsec', options }] } });
        const engine = agentRows().find(option => option.testID === 'contextual-start-agent:deepsec');
        if (!engine) throw new Error('Expected the DeepSec reviewer');
        await screen.pressByTestIdAsync(`contextual-start-change:${engine.id}`);
        await screen.pressByTestIdAsync('review-start-advanced:header');
        const countId = `review-start-count:${reviewReviewerIdForSelectionV1(0)}`;
        const fileCount = t('reviewWalkthrough.start.countedFiles', { count: 1 });
        async function changeFolder(value: string) {
            const field = screen.findAllByType(HappierTextField).find(node => node.props.label === 'Folder');
            if (!field) throw new Error('Expected the DeepSec Folder field');
            await act(async () => field.props.onChangeText(value));
        }

        await screen.pressByTestIdAsync(countId);
        await waitFor(() => expect(screen.getTextContent()).toContain(fileCount));
        await changeFolder(badFolder);
        await screen.pressByTestIdAsync(countId);
        await waitFor(() => expect(screen.getTextContent()).toContain(refusal.error));
        await changeFolder('');
        await screen.pressByTestIdAsync(countId);
        await waitFor(() => expect(countedReviews).toHaveLength(3));
        expect(countedReviews[2]).toMatchObject({
            action: { pluginId: manifest.id, localId: profile.estimateAction },
            requiredReadOnly: true, input: { cwd: '/repo' },
        });
        expect(record(record(countedReviews[2]).input).options).toEqual(options);
        await waitFor(() => expect(screen.getTextContent()).toContain(fileCount));
        expect(screen.getTextContent()).not.toContain(refusal.error);
        expect(relayedReviewStarts).toEqual([]);
    });

    it('retains sequential option patches from the same opened profile detail', async () => {
        reviewProfileIds = { claude: 'fixture.claude/review' };
        executionRunProfiles = [{ id: reviewProfileIds.claude, intent: 'review', title: 'Review',
            compatibleAgents: ['claude'], sourceCustody: { kind: 'managed', immutableGenerationId: 'generation-1', installSource: 'archive' },
            available: true, defaults: { retention: 'resumable', runClass: 'bounded', io: 'streaming' },
            optionsSchema: { type: 'object', additionalProperties: false, properties: {
                effort: { type: 'string' }, focus: { type: 'string' },
            } },
            optionsInputHints: { fields: [
                { path: 'effort', title: 'Effort', widget: 'text' },
                { path: 'focus', title: 'Focus', widget: 'text' },
            ] },
        }];
        const reviewers = [
            { kind: 'engine', engineId: 'claude', options: { effort: 'low', focus: 'correctness' } },
            { kind: 'engine', engineId: 'codex', options: { effort: 'unchanged' } },
        ];
        await mount({ intent: 'review', initialActionInput: { reviewers } });
        const engine = agentRows().find(option => option.testID === 'contextual-start-agent:claude');
        if (!engine) throw new Error('Expected the selected reviewer');
        await screen.pressByTestIdAsync(`contextual-start-change:${engine.id}`);
        await waitFor(() => expect(screen.getTextContent()).toContain('Effort'));
        const fields = screen.findAllByType(ActionInputFields).find(node => node.props.fields.some(
            (field: { path: string }) => field.path === 'effort'));
        if (!fields) throw new Error('Expected the opened profile fields');
        const patch = fields.props.onPatch;
        await act(async () => { patch({ effort: 'high' }); patch({ focus: 'security' }); });
        const draftKey = composer().launcherDraftKey;
        if (!draftKey) throw new Error('Expected the retained Review draft');
        await waitFor(() => expect(getSessionDraftDocumentField(getSessionDraftSnapshot(
            { serverId, accountId: 'account_1' }, { kind: 'session', sessionId: 'session_1' })?.document ?? null,
            executionRunLauncherDraftFieldPath(draftKey, 'selection'))?.value).toMatchObject({ actionInput: { reviewers: [
                { ...reviewers[0], options: { effort: 'high', focus: 'security' } }, reviewers[1],
            ] } }));
    });

    it('activates contributed options only for the opened selected review engine', async () => {
        const { buildQualifiedPluginContributionKey, createPluginContributionIdentity } = await import('@happier-dev/protocol/plugins/contribution-identity');
        const { normalizePluginUiInlineSurfaceBindingV1 } = await import('@happier-dev/protocol/plugins/ui');
        const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
        type PluginUiInlineSurfacePlacementProjection = import('@/sync/domains/plugins/ui/projection').PluginUiInlineSurfacePlacementProjection;
        const { createPluginDeclarativeModelFixture } = await import('@/dev/testkit/fixtures/pluginDeclarativeModelFixture');
        const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const placements = ['claude', 'codex'].map(engineId => {
            const pluginId = `fixture.${engineId}`;
            reviewProfileIds = { ...reviewProfileIds, [engineId]: buildQualifiedPluginContributionKey(
                createPluginContributionIdentity({ pluginId, localId: 'review' })) };
            const binding = normalizePluginUiInlineSurfaceBindingV1({ pluginId, surfaceId: 'options', rendererId: 'options',
                role: 'reviewEngineOptions', target: { kind: 'app' } });
            if (!binding) throw new Error('Expected the Review options binding');
            return { id: `surfacePlacement:${pluginId}:options`, pluginId, occurrenceId: `${pluginId}#1`,
                contributionKind: 'surfacePlacement', descriptorId: 'options', binding, target: binding.target,
                renderer: { kind: 'declarative', contributionId: 'options', model: createPluginDeclarativeModelFixture({
                    pluginId, localId: 'options', occurrenceId: `${pluginId}#1`,
                    document: { version: 1, root: { kind: 'text', text: `${engineId} contributed options` } },
                }) }, display: {}, availability: { state: 'available', reason: 'available', diagnostics: [] },
                headerActions: [] } satisfies PluginUiInlineSurfacePlacementProjection;
        });
        const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1,
            surfacePlacementsById: Object.fromEntries(placements.map(placement => [placement.id, placement])) };
        const lifetime = captureActiveServerAccountScopeLifetime();
        await mount({ intent: 'review', initialActionInput: { reviewers: [
            { kind: 'engine', engineId: 'claude', options: { selectedFeature: 'auth' } },
            { kind: 'engine', engineId: 'codex', options: { selectedFeature: 'storage' } },
        ] } }, content => <AppShellPluginUiProjectionValueProvider value={{ pluginUiProjection: projection,
            pluginBrowserProjection: null, phase: 'current', interactionEnabled: true, machineId: 'machine_1',
            serverId, platform: 'web', accountLifetime: lifetime, reloadConnectedAccountProjection: () => {},
            clientExecutableActivation: { status: 'ready' }, reloadClientExecutables: () => {} }}>
            {content}
        </AppShellPluginUiProjectionValueProvider>);
        expect(screen.getTextContent()).not.toContain('contributed options');
        const claude = agentRows().find(option => option.testID === 'contextual-start-agent:claude');
        if (!claude) throw new Error('Expected the chosen Claude engine');
        await screen.pressByTestIdAsync(`contextual-start-change:${claude.id}`);
        await waitFor(() => expect(screen.getTextContent()).toContain('claude contributed options'));
        expect(screen.getTextContent()).not.toContain('codex contributed options');
        await screen.pressByTestIdAsync(`contextual-start-change:${claude.id}`);
        expect(screen.getTextContent()).not.toContain('contributed options');
        expect(relayedReviewStarts).toEqual([]);
    });
    async function openReviewOptionMemoryFixture(options?: Record<string, unknown>, profileId = 'fixture.claude/review',
        props: Partial<React.ComponentProps<typeof SessionInteractiveExecutionRunDraftView>> = {}) {
        reviewProfileIds = { claude: profileId };
        executionRunProfiles = [{
            id: profileId, intent: 'review', title: 'Review', compatibleAgents: ['claude'], available: true,
            sourceCustody: { kind: 'managed', immutableGenerationId: 'generation-1', installSource: 'archive' },
            defaults: { retention: 'resumable', runClass: 'bounded', io: 'streaming' },
            optionsSchema: { type: 'object', additionalProperties: false, properties: {
                limit: { type: 'number', enum: [20, 40] }, hidden: { type: 'string' },
            } },
            optionsInputHints: { fields: [{ path: 'limit', title: 'Review limit', widget: 'select',
                options: [{ value: 20, label: 'First 20 files' }, { value: 40, label: 'First 40 files' }] }] },
        }];
        projectWorkspaceRefs = [{ id: 'memory-checkout', serverId, projectKey: 'memory-project',
            machineId: 'machine_1', rootPath: '/memory-project', createdAtMs: 1 }];
        await mount({ intent: 'review', sessionId: null, workspace: { machineId: 'machine_1', cwd: '/memory-project' },
            initialActionInput: { scope: 'repository', reviewers: [{ kind: 'engine', engineId: 'claude',
                ...(options === undefined ? {} : { options }) }] }, ...props });
        await loadProjectRows();
    }

    async function openRememberedReviewLimit() {
        const engine = agentRows().find(option => option.testID === 'contextual-start-agent:claude');
        if (!engine) throw new Error('Expected the selected reviewer');
        await screen.pressByTestIdAsync('contextual-start-change:' + engine.id);
        const fields = () => screen.findAllByType(ActionInputFields).find(node => node.props.fields.some(
            (field: { path: string }) => field.path === 'limit'));
        await waitFor(() => expect(fields()).toBeDefined());
        return fields()!;
    }

    it('saves the visible remembered options in a new Workflow', async () => {
        await openReviewOptionMemoryFixture({ limit: 20 });
        await send();
        await screen.unmount();
        await openReviewOptionMemoryFixture();
        expect((await openRememberedReviewLimit()).props.input).toEqual({ limit: 20 });
        await screen.pressByTestIdAsync('review-start-advanced:header');
        await screen.pressByTestIdAsync('review-start-save-as-workflow');
        const entry = reviewRouterPush.mock.calls.at(-1)?.[0];
        expect(entry).toMatchObject({ pathname: '/workflows/new' });
        const seed = readWorkflowDefinitionDraftSeed(entry.params.definitionDraftSeedId, { serverId, accountId: 'account_1' });
        if (!seed?.draft) throw new Error('Expected an editable Workflow draft');
        const block = validateWorkflowEditorDraft(seed.draft).normalizedDefinition?.blocks[0];
        if (block?.kind !== 'action') throw new Error('Expected the Review start Action');
        const reviewers = block.input.reviewers;
        const saved = reviewers?.kind === 'literal' ? reviewers.value
            : reviewers?.kind === 'input' ? seed.inputValues?.[reviewers.name] : undefined;
        expect(saved).toMatchObject([{ kind: 'engine', engineId: 'claude', options: { limit: 20 } }]);
    });

    it('opens the accepted Review even when device storage rejects the option write', async () => {
        const { getPersistenceStorage } = await import('@/sync/domains/state/persistenceStorage');
        const storage = getPersistenceStorage();
        const write = storage.set.bind(storage);
        let refused = false;
        await openReviewOptionMemoryFixture({ limit: 20 });
        const failingWrite = vi.spyOn(storage, 'set').mockImplementation((key, value) => {
            if (key.startsWith('authoring-memory:v1:') && typeof value === 'string' && value.includes('"lastReviewOptionsByProject"')) {
                refused = true;
                throw new DOMException('Device storage is full', 'QuotaExceededError');
            }
            return write(key, value);
        });
        try {
            await send();
            expect(refused).toBe(true);
            expect(relayedReviewStarts).toHaveLength(1);
            expect(reviewRouterPush).toHaveBeenCalledWith(reviewViewRoute(acceptedReviewRound().reviewId, { serverId }));
        } finally {
            failingWrite.mockRestore();
        }
    });

    it.each(['accepted', 'refused', 'cancelled'] as const)('goes on with a Review whose page is left right after Start unless it is cancelled (%s)', async (outcome) => {
        let footer: React.ReactNode;
        await openReviewOptionMemoryFixture({ limit: 20 }, undefined, { sheet: { onFooterChange: next => { footer = next; }, onCancel: vi.fn() } });
        if (outcome === 'refused') answerReviewStart = () => ({ ok: false, errorCode: 'permission_denied', error: 'permission_denied' });
        await waitFor(() => expect(composer().isSendDisabled).toBe(false));
        const footerScreen = await renderScreen(<>{footer}</>);
        act(() => footerScreen.pressByTestId('review-start-footer-start'));
        // The form has taken the press; its checks before the start still run.
        for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
        if (outcome === 'cancelled') act(() => footerScreen.pressByTestId('review-execution-run-launch-cancel'));
        // Nothing has reached the Home yet when the page goes.
        expect(relayedReviewStarts).toEqual([]);
        await screen.unmount();
        if (outcome === 'cancelled') {
            await new Promise(resolve => { setTimeout(resolve, 200); });
            await settle();
            expect(relayedReviewStarts).toEqual([]);
        } else {
            await waitFor(() => expect(relayedReviewStarts).toHaveLength(1));
        }
        await waitFor(() => expect(modal.alert).toHaveBeenCalledTimes(outcome === 'refused' ? 1 : 0));
        expect(reviewRouterPush).not.toHaveBeenCalled();
    });

    it('ends a comparison Review with its page and says nothing', async () => {
        await mount({ intent: 'review', comparisonReview: {
            cwd: '/repo', comparison: { kind: 'workingTree' }, scopeLabel: 'Pending changes', defaultWalkthrough: false,
        } });
        await reviewers(['claude']);
        await type('Look at the pending changes');
        await waitFor(() => expect(composer().isSendDisabled).toBe(false));
        act(() => { void Promise.resolve(sendButton().props.onPress()).catch(() => undefined); });
        await screen.unmount();
        await new Promise(resolve => { setTimeout(resolve, 200); });
        await settle();
        expect(relayedReviewStarts).toEqual([]);
        expect(modal.alert).not.toHaveBeenCalled();
    });

    it('uses defaults again after remembering a choice', async () => {
        await openReviewOptionMemoryFixture({ limit: 20 });
        await send();
        await screen.unmount();
        await openReviewOptionMemoryFixture();
        expect((await openRememberedReviewLimit()).props.input).toEqual({ limit: 20 });
        await screen.pressByTestIdAsync('review-start-use-defaults');
        expect(screen.getTextContent()).not.toContain(t('reviewWalkthrough.start.useDefaults'));
        await send();
        expect(relayedReviewStarts[1]?.reviewers[0]).not.toMatchObject({ options: { limit: 20 } });
        await screen.unmount();
        await openReviewOptionMemoryFixture();
        expect((await openRememberedReviewLimit()).props.input).toEqual({});
    });

    it('keeps remembered options scoped to the profile and to fields with controls', async () => {
        const { publishMachineContributionRegistryProjectionInvalidation } = await import('@/sync/ops/machineContributionRegistryProjectionRevision');
        const refresh = () => publishMachineContributionRegistryProjectionInvalidation({ machineId: 'machine_1', serverId }, 'refresh');
        await openReviewOptionMemoryFixture({ limit: 20, hidden: 'internal' });
        await send();
        await screen.unmount();
        await openReviewOptionMemoryFixture();
        expect.soft((await openRememberedReviewLimit()).props.input).toEqual({ limit: 20 });
        await screen.unmount();
        refresh();
        await openReviewOptionMemoryFixture(undefined, 'fixture.claude/security');
        expect((await openRememberedReviewLimit()).props.input).toEqual({});
    });

    it('restores accepted engine options only in their Project, with the current profile', async () => {
        const { publishMachineContributionRegistryProjectionInvalidation } = await import('@/sync/ops/machineContributionRegistryProjectionRevision');
        const profileId = 'fixture.claude/review';
        reviewProfileIds = { claude: profileId };
        const setProfile = (hasRetiredField: boolean) => {
            executionRunProfiles = [{
                id: profileId, intent: 'review', title: 'Review', compatibleAgents: ['claude'], available: true,
                sourceCustody: { kind: 'managed', immutableGenerationId: 'generation-1', installSource: 'archive' },
                defaults: { retention: 'resumable', runClass: 'bounded', io: 'streaming' },
                optionsSchema: { type: 'object', additionalProperties: false, properties: {
                    focus: { type: 'string' },
                    token: { type: 'string' }, ...(hasRetiredField ? { retired: { type: 'string' } } : {}),
                } },
                optionsInputHints: { fields: [
                    { path: 'focus', title: 'Focus', widget: 'text' },
                    { path: 'token', title: 'Token', widget: 'secret' },
                    ...(hasRetiredField ? [{ path: 'retired', title: 'Retired', widget: 'text' }] : []),
                ] },
            }];
        };
        setProfile(true);
        projectWorkspaceRefs = ['a', 'b'].map(key => ({
            id: 'checkout-' + key, serverId, projectKey: 'project-' + key,
            machineId: 'machine_1', rootPath: '/project-' + key, createdAtMs: 1,
        }));
        const open = async (key: string, options?: Record<string, unknown>) => {
            await mount({ intent: 'review', sessionId: null, workspace: { machineId: 'machine_1', cwd: '/project-' + key },
                initialActionInput: { scope: 'repository', reviewers: [{ kind: 'engine', engineId: 'claude',
                    ...(options ? { options } : {}) }] } });
            await loadProjectRows();
        };
        const openFields = async () => {
            const engine = agentRows().find(option => option.testID === 'contextual-start-agent:claude');
            if (!engine) throw new Error('Expected the selected reviewer');
            await screen.pressByTestIdAsync('contextual-start-change:' + engine.id);
            const findFields = () => screen.findAllByType(ActionInputFields).find(node => node.props.fields.some(
                (field: { path: string }) => field.path === 'focus'));
            await waitFor(() => expect(findFields()).toBeDefined());
            return findFields()!;
        };
        const readOptions = async () => (await openFields()).props.input;
        const accept = async () => {
            await send('Scan the project');
            await screen.unmount();
        };
        await open('a', { focus: 'storage', retired: 'obsolete', token: 'private value' });
        await openFields();
        await accept();
        expect(relayedReviewStarts).toMatchObject([{ cwd: '/project-a', reviewers: [
            { options: { focus: 'storage', retired: 'obsolete', token: 'private value' } },
        ] }]);
        await open('a');
        expect(await readOptions()).toEqual({ focus: 'storage', retired: 'obsolete' });
        await accept();
        expect(relayedReviewStarts[1]?.reviewers).toMatchObject([
            { options: { focus: 'storage', retired: 'obsolete' } },
        ]);

        await open('b');
        expect(await readOptions()).toEqual({});
        await screen.unmount();

        setProfile(false);
        publishMachineContributionRegistryProjectionInvalidation({ machineId: 'machine_1', serverId }, 'refresh');
        await open('a');
        const fields = await openFields();
        expect(fields.props.fields.map((field: { path: string }) => field.path)).not.toContain('retired');
        expect(fields.props.input).toEqual({ focus: 'storage' });
        await act(async () => fields.props.onPatch({ focus: undefined }));
        await accept();
        expect(relayedReviewStarts[2]?.reviewers[0]).not.toMatchObject({ options: { focus: 'storage' } });
        await open('a');
        expect(await readOptions()).toEqual({});
    });

    it('previews the Team audience of the selected Project once, distinguishing an empty audience from an unreadable one (lab teams-start)', async () => {
        // The Account's Project census (Home row list) carries the checkout's Project Source; the audience route is the server boundary.
        projectWorkspaceRefs = [{ id: 'checkout-1', serverId, projectKey: 'happier', machineId: 'machine_1', rootPath: '/repo',
            createdAtMs: 1, source: { sourceId: 'source-1', revision: 1 } }];
        creationAudienceBoundary = () => Response.json({ teams: [{ teamId: 'team-1', name: 'Happier Core', accessLevel: 'view', requiredByTeamPolicy: false }] });
        await mount({ intent: 'review', workspace: { machineId: 'machine_1', cwd: '/repo' } });
        await loadProjectRows();
        await waitFor(() => expect(screen.findHostByTestId('review-start-audience')).not.toBeNull());
        expect(screen.getTextContent()).toContain('Happier Core');
        expect(creationAudienceRequests).toEqual(['source-1']);
    });

    it('previews the Team audience of the checkout a Session names by id when the Session runs in a subfolder of it', async () => {
        projectWorkspaceRefs = [{ id: 'checkout-1', serverId, projectKey: 'happier', machineId: 'machine_1', rootPath: '/repo',
            createdAtMs: 1, source: { sourceId: 'source-1', revision: 1 } }];
        creationAudienceBoundary = () => Response.json({ teams: [{ teamId: 'team-1', name: 'Happier Core', accessLevel: 'view', requiredByTeamPolicy: true }] });
        await openSessionInAcceptedCheckout('/repo/packages/app', 'checkout-1');
        await mount({ intent: 'review' });
        await loadProjectRows();
        expect(await readWriterProjectSource()).toEqual({ kind: 'source', sourceId: 'source-1' });
        await waitFor(() => expect(screen.getTextContent()).toContain('Happier Core'));
        expect(creationAudienceRequests).toEqual(['source-1']);
    });

    it('says Start cannot go ahead when the writer cannot tell which Project the Session belongs to', async () => {
        projectWorkspaceRefs = [{ id: 'checkout-1', serverId, projectKey: 'happier', machineId: 'machine_1', rootPath: '/repo',
            createdAtMs: 1, source: { sourceId: 'source-1', revision: 1 } }];
        creationAudienceBoundary = () => Response.json({ teams: [] });
        await openSessionInAcceptedCheckout('/repo/packages/app', 'checkout-1');
        // The checkout left the Account's Projects after the daemon stamped it.
        projectWorkspaceRefs = [];
        await mount({ intent: 'review' });
        await loadProjectRows();
        expect(await readWriterProjectSource()).toMatchObject({ kind: 'unavailable' });
        await waitFor(() => expect(screen.getTextContent()).toContain('reviewWalkthrough.start.sharedWithAssociationUnavailable'));
        expect(screen.getTextContent()).not.toContain('reviewWalkthrough.start.sharedWithUnavailable');
        expect(creationAudienceRequests).toEqual([]);
    });

    it('says the Team audience is loading until it is read, leaving Start alone', async () => {
        projectWorkspaceRefs = [{ id: 'checkout-1', serverId, projectKey: 'happier', machineId: 'machine_1', rootPath: '/repo',
            createdAtMs: 1, source: { sourceId: 'source-1', revision: 1 } }];
        let release = (_response: Response) => {};
        creationAudienceBoundary = () => new Promise<Response>(resolve => { release = resolve; });
        await mount({ intent: 'review', workspace: { machineId: 'machine_1', cwd: '/repo' } });
        // Before the Account's Projects are read, nobody knows yet whether this start is shared.
        await waitFor(() => expect(screen.findHostByTestId('review-start-then')).not.toBeNull());
        expect(audienceText()).toContain('common.loading');
        await loadProjectRows();
        await waitFor(() => expect(creationAudienceRequests).toEqual(['source-1']));
        expect(audienceText()).toContain('common.loading');
        const sendDisabled = composer().isSendDisabled;
        await act(async () => release(Response.json({ teams: [{ teamId: 'team-1', name: 'Happier Core', accessLevel: 'view', requiredByTeamPolicy: true }] })));
        await waitFor(() => expect(audienceText()).toContain('Happier Core'));
        expect(audienceText()).not.toContain('common.loading');
        expect(composer().isSendDisabled).toBe(sendDisabled);
    });

    it('reads no Team audience for a personal checkout and keeps no row for it', async () => {
        creationAudienceBoundary = () => Response.json({ teams: [] });
        await mount({ intent: 'review', workspace: { machineId: 'machine_1', cwd: '/repo' } });
        await loadProjectRows();
        await waitFor(() => expect(screen.findHostByTestId('review-start-then')).not.toBeNull());
        await waitFor(() => expect(screen.findHostByTestId('review-start-audience')).toBeNull());
        expect(creationAudienceRequests).toEqual([]);
    });

    it('names an unreadable Team audience instead of implying the Review stays private', async () => {
        projectWorkspaceRefs = [{ id: 'checkout-1', serverId, projectKey: 'happier', machineId: 'machine_1', rootPath: '/repo',
            createdAtMs: 1, source: { sourceId: 'source-1', revision: 1 } }];
        creationAudienceBoundary = () => new Response('upstream unavailable', { status: 502 });
        await mount({ intent: 'review', workspace: { machineId: 'machine_1', cwd: '/repo' } });
        await loadProjectRows();
        await waitFor(() => expect(screen.findHostByTestId('review-start-audience')).not.toBeNull());
        expect(screen.getTextContent()).toContain('reviewWalkthrough.start.sharedWithUnavailable');
    });

    it.each([
        ['subject_ineligible', 403, 'reviewWalkthrough.start.sharedWithRefusedIneligible'],
        ['subject_not_found', 403, 'reviewWalkthrough.start.sharedWithRefusedTeamMissing'],
        ['source_unavailable', 404, 'reviewWalkthrough.start.sharedWithRefusedSourceUnavailable'],
    ] as const)('carries the audience owner\'s typed refusal %s to the row as its own cause', async (error, status, words) => {
        projectWorkspaceRefs = [{ id: 'checkout-1', serverId, projectKey: 'happier', machineId: 'machine_1', rootPath: '/repo',
            createdAtMs: 1, source: { sourceId: 'source-1', revision: 1 } }];
        creationAudienceBoundary = () => Response.json({ error }, { status });
        await mount({ intent: 'review', workspace: { machineId: 'machine_1', cwd: '/repo' } });
        await loadProjectRows();
        await waitFor(() => expect(screen.getTextContent()).toContain(words));
        expect(screen.getTextContent()).not.toContain('reviewWalkthrough.start.sharedWithUnavailable');
    });

    // A Machine on an older version still sends its question about the cost; the start never shows or answers it.
    it.each([['current', undefined], ['older', { optionKey: 'confirmedCostWarning', title: 'Accept DeepSec charges',
        description: 'Paid model access for this start' }]] as const)('starts a DeepSec Review with one press and no line about its cost (%s Machine)', async (_machine, question) => {
        backends.deepsec = { available: true, intents: ['review'] };
        legacyCostQuestion = question;
        const options = { mode: 'repository_security_audit' };
        await mount({ intent: 'review', sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' },
            initialActionInput: { scope: 'repository', reviewers: [{ kind: 'engine', engineId: 'deepsec', options }] } });
        await waitFor(() => expect(composer().isSendDisabled).toBe(false));
        expect(screen.getTextContent()).not.toMatch(/Accept DeepSec charges|Paid model access|costEstimate|billedTo/);
        expect(startFoot()).toBe(t('agentStart.changesFiles', { agent: 'deepsec' }));
        await send('Review the repository');
        expect(relayedReviewStarts).toMatchObject([{ scope: 'repository', cwd: '/repo', instructions: 'Review the repository' }]);
        expect(relayedReviewStarts[0]?.reviewers).toEqual([expect.objectContaining({ engineId: 'deepsec', options })]);
    });

    it.each([false, true])('asks what to review in the shared field in a Session pane start too, with each area\'s size (detached=%s)', async detached => {
        const snapshot: ScmWorkingSnapshot = {
            projectKey: `${serverId}:machine_1:/repo`, fetchedAt: 1,
            repo: { isRepo: true, rootPath: '/repo' }, capabilities: EMPTY_SCM_CAPABILITIES,
            branch: { head: 'release-review-source', upstream: null, ahead: 0, behind: 0, detached: false },
            stashCount: 0, hasConflicts: false, entries: [], detail: 'summary',
            totals: { includedFiles: 0, pendingFiles: 1, untrackedFiles: 0,
                includedAdded: 0, includedRemoved: 0, pendingAdded: 7, pendingRemoved: 2 },
            summary: { changedFiles: 1, includedAdded: 0, includedRemoved: 0, pendingAdded: 7, pendingRemoved: 2 },
        };
        projectManager.updateWorkspaceScmSnapshot({ serverId, machineId: 'machine_1', rootPath: '/repo' }, snapshot);
        // The Session pane's start (no sheet): the entry a Session's header menu, composer chip and palette open.
        await mount({ intent: 'review', initialActionInput: { changeType: 'uncommitted' },
            ...(detached ? { sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' } } : {}) });
        const size = `${t('files.sourceControlStatus.changedFilesLabel', { count: 1 })} \u00B7 +7 \u22122`;
        // One form (lab reviews-1117 `entries`): the shared field, preselected, says the area and its size.
        expect(screen.findHostByTestId('review-start-subject-field.trigger')).not.toBeNull();
        await waitFor(() => expect(screen.getTextContent()).toContain(size));
        expect(screen.getTextContent()).toContain(t('reviewWalkthrough.start.subjectPending'));
        // No second presentation of the subject: neither the lead's line nor a scope chip.
        expect(screen.findByTestId('execution-run-review-source')).toBeNull();
        expect(screen.findByTestId('execution-run-start-scope-chip')).toBeNull();
        expect(screen.getTextContent()).not.toContain(t('files.repositoryChangedFiles', { count: 1 }));
        // Pressing it opens the areas the start offers, the pending one chosen.
        await screen.pressByTestIdAsync('review-start-subject-field.trigger');
        const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'review-start-subject-field.menu')!;
        await waitFor(() => expect(menu().props.open).toBe(true));
        const items = menu().props.items as ReadonlyArray<{ id: string; checked?: boolean }>;
        expect(items.filter(item => item.checked).map(item => item.id)).toEqual(['uncommitted']);
        expect(items.map(item => item.id)).toEqual(expect.arrayContaining(['uncommitted', 'branch']));
    });

    it('compares a Session pane Review with a commit the person names, through the shared field (plan 04 \u00A7D)', async () => {
        await mount({ intent: 'review', initialActionInput: { changeType: 'uncommitted', reviewers: [{ kind: 'engine', engineId: 'claude' }] } });
        expect(screen.findHostByTestId('review-start-subject-field.trigger')).not.toBeNull();
        await screen.pressByTestIdAsync('review-start-subject-field.trigger');
        const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'review-start-subject-field.menu')!;
        await waitFor(() => expect(menu().props.open).toBe(true));
        await act(async () => menu().props.onSelect('commit'));
        // Its input is the action's own base-commit field, under the field as a branch's base is.
        const commitInput = () => screen.findByTestId('review-start-subject')!
            .findAll(node => typeof node.props.onChangeText === 'function').at(-1);
        await waitFor(() => expect(commitInput()).toBeDefined());
        await act(async () => changeTextTestInstance(commitInput()!, 'a1b2c3d'));
        await send('Review what changed since the release commit');
        expect(relayedReviewStarts).toHaveLength(1);
        // Compared with the named commit, not the ordinary working-tree comparison the pane opened with.
        expect(relayedReviewStarts[0]).toMatchObject({ changeType: 'committed', base: { kind: 'commit', baseCommit: 'a1b2c3d' } });
        expect(relayedReviewStarts[0]?.source).toBeUndefined();
    });

    it('names the Home that does not answer when Start is pressed, and keeps the draft', async () => {
        await mount({ intent: 'review', sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' },
            initialActionInput: { changeType: 'uncommitted', reviewers: [{ kind: 'engine', engineId: 'claude' }] } });
        await type('Keep this review request');
        await waitFor(() => expect(composer().canSendMessages && !composer().isSendDisabled).toBe(true));
        homeUnreachable = true;
        await act(async () => { await sendButton().props.onPress(); });
        await settle();
        await waitFor(() => expect(screen.getTextContent()).toContain(t('settingsPlugins.targetSelection.unreachableThisHome')));
        expect(screen.getTextContent()).not.toContain('Failed to fetch');
        expect(input().props.value).toBe('Keep this review request');
        expect(relayedReviewStarts).toEqual([]);
    });

    it('refuses a commit comparison whose commit is left empty, saying which field, and starts nothing', async () => {
        await mount({ intent: 'review', initialActionInput: { changeType: 'uncommitted', reviewers: [{ kind: 'engine', engineId: 'claude' }] } });
        expect(screen.findHostByTestId('review-start-subject-field.trigger')).not.toBeNull();
        await screen.pressByTestIdAsync('review-start-subject-field.trigger');
        const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'review-start-subject-field.menu')!;
        await waitFor(() => expect(menu().props.open).toBe(true));
        await act(async () => menu().props.onSelect('commit'));
        await send('Review what changed since the release commit', false);
        // The Review Start input owner refuses it before anything leaves: a named field, not a crash or a silent no-op.
        await waitFor(() => expect(screen.getTextContent())
            .toContain(t('session.actionsDraft.validation.requiredField', { field: 'Base commit' })));
        expect(relayedReviewStarts).toEqual([]);
        expect(emittedStarts).toEqual([]);
    });

    it.each([false, true])('A2: shares intent-appropriate Who and retains the rich question (detached=%s)', async detached => {
        const otherMachine = createMachineFixture({ id: 'other_machine', activeAt: Date.now(), storageMode: 'plain' });
        await publishMachineInventoryForTest({ serverId, accountId: 'account_1' },
            [...(getStorage().getState().machineListByServerId[serverId] ?? []), otherMachine]);
        getStorage().setState(state => ({ sessions: { ...state.sessions, existing_other: createSessionFixture({ id: 'existing_other', serverId,
                metadata: { machineId: otherMachine.id, path: '/elsewhere', host: 'other' } }) } }));
        await mount({ intent: detached ? undefined : 'review', initialActionInput: detached ? undefined : { reviewers: [{ kind: 'engine', engineId: 'claude' }] },
            ...(detached ? { sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' } } : {}) });
        await waitFor(() => expect(screen.findByTestId('contextual-start-who')).not.toBeNull());
        await showAgentChoices();
        const agentRows = [...new Set(screen.root.findAll(node => typeof node.props.testID === 'string'
            && node.props.testID.startsWith('contextual-start-agent:')).map(node => node.props.testID))];
        expect(agentRows.some(id => id.includes('claude'))).toBe(true);
        expect(agentRows.some(id => id.includes('codex'))).toBe(true);
        const participantRows = screen.root.findAll(node => typeof node.props.testID === 'string'
            && /discussion-invite-(session|model)|share-principal/.test(node.props.testID));
        // Reviews use the mixed roster (approved Reviews plan 04, Start anatomy); generic Runs choose a new Agent.
        if (detached) expect(participantRows).toEqual([]);
        else expect(participantRows.length).toBeGreaterThan(0);
        expect(screen.findByTestId('run-start-machine-selector')).toBeNull();
        expect(screen.findAllByType(MachineSelector)).toHaveLength(0);
        if (detached) {
            // A detached Run shares New Session's Machine and folder controls.
            expect(screen.findByTestId('agent-input-machine-chip')).not.toBeNull();
            expect(screen.findByTestId('agent-input-path-chip')).not.toBeNull();
        } else expect(composer().sessionId).toBe('session_1');
        expect(screen.findByTestId('second-opinion.question')).toBeNull();
        expect(composer().engine).toBeUndefined();
        expect(composer().extraActionChips?.some(chip => chip.key.startsWith('execution-run-start-reviewer'))).toBe(false);
        await type('Keep this rich question');
        expect(input().props.value).toBe('Keep this rich question');
        expect(emittedStarts).toEqual([]);
        expect(relayedReviewStarts).toEqual([]);
        if (detached) {
            await screen.pressByTestIdAsync('agent-input-path-chip');
            const picker = screen.findByType(PathSelectionList);
            expect(picker.props.machineId).toBe('machine_1');
            await act(async () => picker.props.onCommit('/chosen-folder'));
            await waitFor(() => expect(composer().workspace).toEqual({ machineId: 'machine_1', cwd: '/chosen-folder' }));
            expect(screen.findAllByType(MachineSelector)).toHaveLength(0);
            expect(input().props.value).toBe('Keep this rich question');
            await send('Keep this rich question');
            expect(emittedStarts[0]).toMatchObject({ cwd: '/chosen-folder' });
        }
    });

    it.each(['', '   '])('starts a Review from a box holding %j with the default instructions, on a button that says so', async text => {
        await mount({ intent: 'review', initialActionInput: { reviewers: [{ kind: 'engine', engineId: 'claude' }] } });
        await waitFor(() => expect(composer().isSendDisabled).toBe(false));
        if (text) await type(text);
        expect(sendButton().props.accessibilityLabel).toBe(t('runPage.launcher.start.review', { count: 1 }));
        expect(sendButton().props.disabled).toBe(false);
        // The button says it in words, in the box docked under the fields that scroll, and the form's Advanced is the only one.
        const said = (testID: string) => screen.findByTestId(testID)?.findAllByType('Text' as never).flatMap(collectNodeText);
        expect(said('execution-run-start-dock')).toContain(t('runPage.launcher.start.review', { count: 1 }));
        expect(said('execution-run-start-form')).not.toContain(t('runPage.launcher.start.review', { count: 1 }));
        expect(composer().extraActionChips?.map(item => item.key).filter(key => /advanced|report|walkthrough/.test(key))).toEqual([]);
        await act(async () => { await sendButton().props.onPress(); });
        await waitFor(() => expect(relayedReviewStarts).toHaveLength(1));
        expect(relayedReviewStarts[0]?.instructions).toBe(t('reviewWalkthrough.dialog.defaultInstructions'));
    });

    it('authors a global Review by choosing its Machine and folder through the shared placement control', async () => {
        const accepted = vi.fn();
        await mount({ sessionId: null, intent: 'review', onStartAccepted: accepted, initialActionInput: {
            target: { kind: 'detached' }, reviewers: [{ kind: 'engine', engineId: 'claude' }],
        } });
        await waitFor(() => expect(screen.findByTestId('agent-input-machine-chip')).not.toBeNull());
        expect(screen.findAllHostsByTestId('agent-input-machine-chip')).toHaveLength(1);
        expect(relayedReviewStarts).toEqual([]);
        expect(accepted).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('agent-input-machine-chip');
        // The picker windows its rows and this renderer has no viewport, so the row is chosen through the list it was given.
        const machineRow = () => screen.findAllByType(SelectionList).flatMap(list => list.props.rootStep.sections)
            .flatMap((section: SelectionListSectionDescriptor) => section.kind === 'static' ? section.options : [])
            .find((option: SelectionListOption) => option.testID === 'run-start-machine-option:machine_1');
        await waitFor(() => expect(machineRow()).toBeDefined());
        await act(async () => machineRow()!.onSelect?.());
        await waitFor(() => expect(composer().workspace?.machineId).toBe('machine_1'));
        expect(screen.findAllHostsByTestId('agent-input-machine-chip')).toHaveLength(1);
        await screen.pressByTestIdAsync('agent-input-path-chip');
        const picker = screen.findByType(PathSelectionList);
        await act(async () => picker.props.onCommit('/chosen-review-folder'));
        await waitFor(() => expect(composer().workspace).toEqual({ machineId: 'machine_1', cwd: '/chosen-review-folder' }));
        await type('Review this folder');
        await send('Review this folder');
        expect(relayedReviewStarts).toMatchObject([{ cwd: '/chosen-review-folder', instructions: 'Review this folder',
            reviewers: [{ kind: 'engine', engineId: 'claude' }] }]);
        expect(accepted).toHaveBeenCalledOnce();
        expect(home.requests.filter(request => request.path.includes('/session_1/resume'))).toEqual([]);
    });

    it('opens a global Review on the Machine and folder New Session starts with, before anything is pressed', async () => {
        await mount({ sessionId: null, intent: 'review', sheet: { onFooterChange: vi.fn(), onCancel: vi.fn() }, initialActionInput: {
            target: { kind: 'detached' }, reviewers: [{ kind: 'engine', engineId: 'claude' }],
        } });
        await waitFor(() => expect(composer().workspace).toEqual({ machineId: 'machine_1', cwd: expect.stringMatching(/./) }));
        expect(screen.getTextContent()).not.toContain(t('newSession.folder.chooseMachineFirst'));
    });

    it('asks for the Machine first, in the sheet\'s body, while no starting place is known', async () => {
        const machine = createMachineFixture({ id: 'machine_1', activeAt: Date.now(), storageMode: 'plain' });
        await publishMachineInventoryForTest({ serverId, accountId: 'account_1' }, [
            { ...machine, metadata: { ...machine.metadata!, homeDir: '' } },
        ]);
        let footer: React.ReactNode = null;
        await mount({ sessionId: null, intent: 'review', sheet: { onFooterChange: next => { footer = next; }, onCancel: vi.fn() },
            initialActionInput: { target: { kind: 'detached' }, reviewers: [{ kind: 'engine', engineId: 'claude' }] } });
        await waitFor(() => expect(screen.findByTestId('agent-input-machine-chip')).not.toBeNull());
        const footerScreen = await renderScreen(<>{footer}</>);
        expect(footerScreen.findByTestId('agent-input-machine-chip')).toBeNull();
        await footerScreen.unmount();
    });

    it('lets a global Review choose a first folder when the Machine has no default folder', async () => {
        const machine = createMachineFixture({ id: 'machine_1', activeAt: Date.now(), storageMode: 'plain' });
        await publishMachineInventoryForTest({ serverId, accountId: 'account_1' }, [
            { ...machine, metadata: { ...machine.metadata!, homeDir: '' } },
        ]);
        await mount({ sessionId: null, intent: 'review', initialActionInput: {
            target: { kind: 'detached' }, reviewers: [{ kind: 'engine', engineId: 'claude' }],
        } });
        await screen.pressByTestIdAsync('agent-input-machine-chip');
        const machineRow = () => screen.findAllByType(SelectionList).flatMap(list => list.props.rootStep.sections)
            .flatMap((section: SelectionListSectionDescriptor) => section.kind === 'static' ? section.options : [])
            .find((option: SelectionListOption) => option.testID === 'run-start-machine-option:machine_1');
        await waitFor(() => expect(machineRow()).toBeDefined());
        await act(async () => machineRow()!.onSelect?.());
        await waitFor(() => expect(composer().workspace).toEqual({ machineId: 'machine_1', cwd: '' }));

        await screen.pressByTestIdAsync('agent-input-path-chip');
        const picker = screen.findByType(PathSelectionList);
        expect(picker.props.machineId).toBe('machine_1');
        await act(async () => picker.props.onCommit('/chosen-review-folder'));
        await waitFor(() => expect(composer().workspace).toEqual({ machineId: 'machine_1', cwd: '/chosen-review-folder' }));
        expect(relayedReviewStarts).toEqual([]);
    });

    it('keeps a global Review sheet\'s Machine in its footer and the folder it chooses in its body', async () => {
        let footer: React.ReactNode = null;
        await mount({ sessionId: null, intent: 'review', sheet: { onFooterChange: next => { footer = next; }, onCancel: vi.fn() },
            initialActionInput: { target: { kind: 'detached' }, reviewers: [{ kind: 'engine', engineId: 'claude' }] } });
        await waitFor(() => expect(screen.findByTestId('agent-input-path-chip')).not.toBeNull());
        const footerScreen = await renderScreen(<>{footer}</>);
        expect(footerScreen.findByTestId('agent-input-machine-chip')).not.toBeNull();
        expect(footerScreen.findByTestId('agent-input-path-chip')).toBeNull();
        expect(screen.findByTestId('agent-input-machine-chip')).toBeNull();
        await footerScreen.unmount();
    });

    it('keeps the Machine and Start on one footer row of a phone sheet, with Save as workflow in Advanced', async () => {
        let footer: React.ReactNode = null;
        const phoneSheet = (content: React.ReactElement) => <SheetDismissProvider isBottomSheet onDismiss={() => {}}>{content}</SheetDismissProvider>;
        await mount({ sessionId: null, intent: 'review', sheet: { onFooterChange: next => { footer = next; }, onCancel: vi.fn() },
            initialActionInput: { target: { kind: 'detached' }, reviewers: [{ kind: 'engine', engineId: 'claude' }] } }, phoneSheet);
        await waitFor(() => expect(screen.findByTestId('agent-input-path-chip')).not.toBeNull());
        const footerScreen = await renderScreen(phoneSheet(<>{footer}</>));
        // The nearest box that holds both is the row they share.
        let shared = footerScreen.findByTestId('agent-input-machine-chip');
        expect(shared).not.toBeNull();
        while (shared && !(typeof shared.type === 'string'
            && shared.findAll(node => node.props.testID === 'review-start-footer-start').length > 0)) shared = shared.parent;
        expect(flattenTestStyle(shared?.props.style).flexDirection).toBe('row');
        expect(footerScreen.findByTestId('review-start-footer-save-as-workflow')).toBeNull();
        await screen.pressByTestIdAsync('review-start-advanced:header');
        expect(screen.findByTestId('review-start-save-as-workflow')).not.toBeNull();
        await footerScreen.unmount();
    });

    it.each(['session', 'workspace'] as const)('shows areas of the captured checkout summary in a %s Review Start', async source => {
        const scope = { serverId, machineId: 'machine_1', rootPath: '/repo' };
        const work: ScmWorkingSnapshot = {
            projectKey: `${serverId}:machine_1:/repo`, fetchedAt: 1,
            repo: { isRepo: true, rootPath: '/repo', backendId: 'git', mode: '.git' },
            capabilities: EMPTY_SCM_CAPABILITIES,
            branch: { head: 'facts-head', upstream: null, ahead: 0, behind: 0, detached: false },
            stashCount: 0, hasConflicts: false, entries: [], detail: 'facts',
            // Facts can contain stale-looking totals. Sizes require the admitted summary.
            totals: { includedFiles: 7, pendingFiles: 9, untrackedFiles: 1,
                includedAdded: 61, includedRemoved: 12, pendingAdded: 83, pendingRemoved: 17 },
        };
        projectManager.updateWorkspaceScmSnapshot(scope, work);
        await mount({ intent: 'review', initialActionInput: { changeType: 'uncommitted' },
            sheet: { onFooterChange: vi.fn(), onCancel: vi.fn() },
            ...(source === 'workspace' ? { sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' } } : {}) });
        const field = 'review-start-subject-field';
        const size = (files: number, lines: string) => `${t('files.sourceControlStatus.changedFilesLabel', { count: files })} · ${lines}`;
        const pending = size(4, '+40 \u22127');
        const included = size(2, '+13 \u22122');
        expect(screen.findHostByTestId(`${field}.trigger`)).not.toBeNull();
        expect(screen.getTextContent()).not.toContain(size(9, '+83 \u221217'));

        const readSnapshot = () => source === 'workspace'
            ? getStorage().getState().getWorkspaceScmSnapshot(scope)
            : getStorage().getState().getSessionProjectScmSnapshot('session_1', serverId);
        expect(readSnapshot()).toMatchObject({ detail: 'facts', branch: { head: 'facts-head' } });
        const captureRequests = () => transport.call.mock.calls.filter(([request]) =>
            request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT || request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE);
        const requestsBeforeSummary = captureRequests().length;
        // Two included paths, three pending (one untracked), and one path in both areas.
        await act(async () => {
            projectManager.updateWorkspaceScmSnapshot(scope, {
                ...work, fetchedAt: 2, branch: { ...work.branch, head: 'summary-head' }, detail: 'summary',
                totals: { includedFiles: 2, pendingFiles: 3, untrackedFiles: 1,
                    includedAdded: 13, includedRemoved: 2, pendingAdded: 27, pendingRemoved: 5 },
                summary: { changedFiles: 4, includedAdded: 13, includedRemoved: 2, pendingAdded: 27, pendingRemoved: 5 },
            });
        });
        expect(readSnapshot()).toMatchObject({ detail: 'summary', branch: { head: 'summary-head' } });
        expect(screen.getTextContent()).toContain(pending);

        const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === `${field}.menu`)!;
        async function openAreas() {
            await screen.pressByTestIdAsync(`${field}.trigger`);
            await vi.waitFor(() => expect(menu().props.open).toBe(true));
        }
        await openAreas();
        const items = menu().props.items as ReadonlyArray<{ id: string; rightElement?: React.ReactElement<{ children: string }> }>;
        expect(Object.fromEntries(items.map(item => [item.id, item.rightElement?.props.children ?? null])))
            .toEqual({ committed: included, uncommitted: pending, branch: null, commit: null });
        await act(async () => menu().props.onSelect('committed'));
        expect(screen.getTextContent()).toContain(included);
        expect(captureRequests()).toHaveLength(requestsBeforeSummary);
    });

    it.each(['session', 'workspace'] as const)('uses the fetched comparison base in a %s Review Start', async source => {
        const scope = { serverId, machineId: 'machine_1', rootPath: '/repo' };
        const rpc = transport.call.getMockImplementation()!;
        let finishRefresh = () => {};
        const refreshing = new Promise<void>(resolve => { finishRefresh = resolve; });
        let warmed = false;
        transport.call.mockImplementation(async request => {
            if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) {
                const response = ScmStatusSnapshotResponseSchema.parse(await rpc(request));
                if (response.snapshot) return { ...response, snapshot: { ...response.snapshot,
                    repo: { ...response.snapshot.repo, defaultBranch: 'main', defaultRef: 'refs/remotes/origin/main' },
                    branch: { ...response.snapshot.branch, head: 'topic' },
                } };
                return response;
            }
            if (request.method === RPC_METHODS.SCM_BRANCH_LIST) {
                if (warmed) await refreshing;
                return { success: true, branches: (request.payload as { includeRemotes?: boolean }).includeRemotes
                    ? [{ name: 'origin/main', type: 'remote' }, { name: 'origin/release', type: 'remote' }] : [] };
            }
            return rpc(request);
        });
        const response = ScmStatusSnapshotResponseSchema.parse(await transport.call({
            method: RPC_METHODS.SCM_STATUS_SNAPSHOT, payload: {}, serverId, machineId: 'machine_1',
        }));
        const { mapProtocolSnapshotToUiSnapshot } = await import('@/scm/core/snapshotMappers');
        projectManager.updateWorkspaceScmSnapshot(scope, mapProtocolSnapshotToUiSnapshot(response.snapshot!, scope.rootPath));
        const { repoScmBranchService } = await import('@/scm/repository/repoScmBranchService');
        await mount({ intent: 'review', sheet: { onFooterChange: vi.fn(), onCancel: vi.fn() },
            ...(source === 'workspace' ? { sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' } } : {}) });
        if (source === 'session') await repoScmBranchService.fetchBranchesForSession({ sessionId: 'session_1', serverId, includeRemotes: true });
        else await repoScmBranchService.fetchBranchesForMachinePath({ serverId, machineId: 'machine_1', path: '/repo', includeRemotes: true });
        warmed = true;
        try {
            await screen.pressByTestIdAsync('review-start-subject-field.trigger');
            const subject = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'review-start-subject-field.menu')!;
            await act(async () => subject.props.onSelect('branch'));
            const base = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'review-start-branch-base-select');
            await waitFor(() => expect(base()?.props.selectedId).toBe('refs/remotes/origin/main'));
            expect(base()?.props.items.map((item: { id: string }) => item.id)).toContain('origin/release');
        } finally {
            await act(async () => finishRefresh());
        }
    });

    it('retains a branch base only while Review Start stays in the same checkout', async () => {
        await mount({ sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' }, intent: 'review',
            sheet: { onFooterChange: vi.fn(), onCancel: vi.fn() },
            initialActionInput: { target: { kind: 'detached' }, changeType: 'committed', base: { kind: 'branch', baseBranch: 'unique-base' },
                reviewers: [{ kind: 'engine', engineId: 'claude' }] } });
        const base = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'review-start-branch-base-select')?.props.selectedId;
        await waitFor(() => expect(base()).toBe('unique-base'));
        async function chooseFolder(path: string) {
            await screen.pressByTestIdAsync('agent-input-path-chip');
            await act(async () => screen.findByType(PathSelectionList).props.onCommit(path));
        }
        await chooseFolder('/repo');
        expect(base()).toBe('unique-base');
        await chooseFolder('/different-checkout');
        expect(composer().workspace?.cwd).toBe('/different-checkout');
        expect(base()).toBeNull();
    });

    it('states an offline Review Machine only in the footer and keeps Retry for a different inventory failure', async () => {
        const scope = { serverId, accountId: 'account_1' };
        let activeAt = Date.now();
        await publishMachineInventoryForTest(scope, [createMachineFixture({ id: 'machine_1', activeAt,
            presenceProtocolVersion: 1, storageMode: 'plain' })]);
        const report = (active: boolean) => getStorage().getState().applyMachineActivityUpdates(
            [{ id: 'machine_1', active, activeAt: ++activeAt }],
            { sourceServerId: serverId, sourceAccountId: scope.accountId });
        report(false);
        let offline = true;
        reviewInventoryBoundary = async request => Response.json(ExternalActionResponseEnvelopeV1Schema.parse({
            v: 1, actionId: 'review.engines.list', requestId: record(request.body).requestId,
            execution: offline ? { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
                details: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } }
                : { ok: false, errorCode: 'permission_denied', error: 'permission_denied' },
        }));
        let footer: React.ReactNode = null;
        await mount({ sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' }, intent: 'review',
            sheet: { onFooterChange: next => { footer = next; }, onCancel: vi.fn() },
            initialActionInput: { target: { kind: 'detached' }, reviewers: [{ kind: 'engine', engineId: 'claude' }] } });
        const reads = () => home.requests.filter(request => request.path === '/v1/actions/review.engines.list').length;
        await waitFor(() => expect(reads()).toBeGreaterThan(0));
        const footerScreen = await renderScreen(<>{footer}</>);
        expect(footerScreen.findByTestId('review-start-footer-machine-offline')).not.toBeNull();
        expect(collectNodeText(footerScreen.findByTestId('review-start-footer-status')!).join(' ')).toContain('agentStart.offline');
        expect(screen.findByTestId('agent-input-path-chip')).not.toBeNull();
        expect(screen.findByTestId('execution-run-start-blocked') === null).toBe(true);
        expect(screen.getTextContent()).not.toContain('machineDetailPage.offlineBannerTitle');
        expect(screen.getTextContent()).not.toContain(t('common.retry'));
        await footerScreen.unmount();

        offline = false;
        const offlineReads = reads();
        await act(async () => report(true));
        await waitFor(() => expect(screen.getTextContent()).toContain(t('common.retry')));
        expect(reads()).toBe(offlineReads + 1);

        await act(async () => report(false));
        await waitFor(() => expect(reads()).toBe(offlineReads + 2));
        expect(screen.getTextContent()).toContain(t('common.retry'));
    });

    /** The start sheet of a Review of a folder, with its footer drawn beside it as its host does. */
    async function mountReviewSheet(reviewers = [{ kind: 'engine', engineId: 'claude' }], onFooterChange?: () => void) {
        let footer: React.ReactNode = null;
        await mount({ sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' }, intent: 'review',
            sheet: { onFooterChange: next => { footer = next; onFooterChange?.(); }, onCancel: vi.fn() },
            initialActionInput: { target: { kind: 'detached' }, reviewers } });
        const footerScreen = await renderScreen(<>{footer}</>);
        const start = async () => { await footerScreen.update(<>{footer}</>); return footerScreen.findByTestId('review-start-footer-start'); };
        return { footerScreen, start };
    }
    for (const encryptedAccount of [true, false]) {
        it(`checks detached Review placement before Start (encrypted guest: ${encryptedAccount})`,
            { meta: { encryptedAccount } }, async () => {
                await publishMachineInventoryForTest({ serverId, accountId: 'account_1' }, [
                    createMachineFixture({
                        id: 'machine_1', activeAt: Date.now(), storageMode: 'plain', isShared: true, accessClass: 'restricted',
                        access: { custodian: { accountId: 'ada', displayName: 'Ada' }, role: 'use',
                            resourceMode: 'plain', accessState: 'ready' },
                    }),
                ]);
                const { footerScreen, start } = await mountReviewSheet(['claude', 'codex']
                    .map(engineId => ({ kind: 'engine', engineId })));
                try {
                    await vi.waitFor(async () => {
                        const button = await start();
                        expect(button?.props.disabled).toBe(encryptedAccount);
                        const words = screen.getTextContent() + footerScreen.getTextContent();
                        if (encryptedAccount) expect(words).toContain(t('workflows.problem.reviewWorkflowNeedsOwnMachine'));
                        else expect(words).not.toContain(t('workflows.problem.reviewWorkflowNeedsOwnMachine'));
                    });
                    if (encryptedAccount) {
                        expect(composer().isSendDisabled).toBe(true);
                        await footerScreen.pressByTestIdAsync('review-start-footer-start');
                        expect(relayedReviewStarts).toEqual([]);
                    }
                } finally {
                    await footerScreen.unmount();
                }
            });
    }
    it('names the encrypted Review restriction after choosing a Restricted computer without a folder',
        { meta: { encryptedAccount: true, restrictedReviewMachine: true } }, async () => {
            const { sync } = await import('@/sync/sync');
            // The first roster can arrive before this Home's features are cached.
            deleteServerFeaturesSnapshot({ serverId });
            await sync.refreshMachines({ serverId });
            let footer: React.ReactNode = null;
            await mount({ sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' }, intent: 'review',
                sheet: { onFooterChange: next => { footer = next; }, onCancel: vi.fn() },
                initialActionInput: { target: { kind: 'detached' }, reviewers: [
                    { kind: 'engine', engineId: 'claude' }, { kind: 'engine', engineId: 'codex' },
                ] } });
            const footerScreen = await renderScreen(<>{footer}</>);
            const words = t('workflows.problem.reviewWorkflowNeedsOwnMachine');
            try {
                await vi.waitFor(async () => {
                    await footerScreen.update(<>{footer}</>);
                    expect(footerScreen.findByTestId('agent-input-machine-chip')).not.toBeNull();
                });
                expect(footerScreen.getTextContent()).not.toContain(words);
                await footerScreen.pressByTestIdAsync('agent-input-machine-chip');
                const machineRow = () => footerScreen.findAllByType(SelectionList).flatMap(list => list.props.rootStep.sections)
                    .flatMap((section: SelectionListSectionDescriptor) => section.kind === 'static' ? section.options : [])
                    .find((option: SelectionListOption) => option.testID === 'run-start-machine-option:restricted_machine');
                await waitFor(() => expect(machineRow()).toBeDefined());
                await act(async () => { await machineRow()?.onSelect?.(); });
                await waitFor(() => expect(composer().workspace).toEqual({ machineId: 'restricted_machine', cwd: '' }));
                await vi.waitFor(async () => {
                    await footerScreen.update(<>{footer}</>);
                    expect(screen.getTextContent() + footerScreen.getTextContent()).toContain(words);
                });
                expect(footerScreen.findByTestId('review-start-footer-start')?.props.disabled).toBe(true);
                expect(relayedReviewStarts).toEqual([]);
            } finally {
                await footerScreen.unmount();
            }
        });
    describe('starts pressed beside a Session', () => {
        const restricted = { isShared: true, accessClass: 'restricted' as const,
            access: { custodian: { accountId: 'ada', displayName: 'Ada' }, role: 'use' as const, resourceMode: 'plain' as const, accessState: 'ready' as const } };
        async function pressStart(press: (launcher: SessionAgentLauncher) => void, machine: Partial<Parameters<typeof createMachineFixture>[0]>) {
            await publishMachineInventoryForTest({ serverId, accountId: 'account_1' },
                [createMachineFixture({ id: 'machine_1', activeAt: Date.now(), storageMode: 'plain', ...machine })]);
            const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
            const { AppPaneContext } = await import('@/components/appShell/panes/AppPaneContext');
            const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
            let launcher!: SessionAgentLauncher;
            let readTabs!: () => readonly DetailsTabState[];
            function Work() {
                const panes = React.useContext(AppPaneContext);
                readTabs = () => Object.values(panes?.getSnapshot().getReadState().scopes['session:session_1']?.details.tabsByKey ?? {});
                launcher = useSessionAgentLauncher({ sessionId: 'session_1', serverId, scopeId: 'session:session_1',
                    session: getStorage().getState().sessions.session_1!, subagents: [] });
                return null;
            }
            const work = await renderScreen(<AppPaneProvider>
                <SessionViewerSourceAccountScopeProvider accountLifetime={captureActiveServerAccountScopeLifetime()}><Work /></SessionViewerSourceAccountScopeProvider>
            </AppPaneProvider>);
            await act(async () => press(launcher));
            const [tab] = readTabs();
            await work.unmount();
            if (!tab) throw new Error('The start opened no draft');
            return tab;
        }
        async function openDraft(tab: DetailsTabState) {
            const scope = { kind: 'project' as const, workspaceRefId: 'workspace_1', serverId, machineId: 'machine_1', rootPath: '/repo', activeRootPath: '/repo' };
            const opened = vi.fn<(resource: unknown) => void>();
            const surfaceInput = { tab, scope, region: 'details' as const, active: true,
                descriptor: { surfaceId: 'session:session_1:details:run-draft', resourceKey: tab.key, scope, region: 'details' as const, status: 'available' as const },
                callbacks: { replaceTab: (_key: string, next: { resource?: unknown }) => opened(next.resource) } };
            const renderer = sessionRunSurfaces.createSessionDetailsSurfaceRenderers({
                scopeId: 'session:session_1', sessionId: 'session_1', serverId, openFileTab: vi.fn(),
                getStartEditingFileHandler: () => vi.fn(), sessionScreenTestIdsEnabled: false, closeDetailsTab: vi.fn(),
            }).find(candidate => candidate.canRender(surfaceInput));
            screen = await renderScreen(<>{renderer?.render(surfaceInput)}</>);
            return opened;
        }
        const asDelegate = (launcher: SessionAgentLauncher) => launcher.openRun('delegate');

        it.each([
            { name: 'Hand off a task', press: asDelegate },
            { name: 'a side conversation', press: (launcher: SessionAgentLauncher) => launcher.openConversation() },
        ])('runs $name in the background on a Restricted computer somebody shared, and takes a second message', async ({ press }) => {
            getStorage().setState(state => ({ sessions: { session_1: { ...state.sessions.session_1!,
                metadata: { ...state.sessions.session_1!.metadata!, path: '/repo/invoices' } } } }));
            const tab = await pressStart(press, restricted);
            const opened = await openDraft(tab);
            await send('Check the invoices');
            await waitFor(() => expect(opened).toHaveBeenCalled());
            expect(emittedStarts).toEqual([expect.objectContaining({ sessionId: null, cwd: '/repo/invoices', instructions: 'Check the invoices' })]);
            expect(detachedStartRequestIds).toHaveLength(1);
            const run = opened.mock.calls[0]![0] as Readonly<{ sessionId: null; runId: string; workspace: Readonly<{ machineId: string; cwd: string }> }>;
            expect(run).toMatchObject({ kind: 'executionRun', runId: 'run_1', sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo/invoices' } });

            expect(await createDefaultActionExecutor().execute('execution.run.send', { sessionId: run.sessionId, runId: run.runId, message: 'And the credit notes' }, {
                serverId, expectedAccountId: 'account_1', surface: 'ui', executionRunTargetMachineId: run.workspace.machineId,
                externalActionTarget: { kind: 'machine', machineId: run.workspace.machineId },
            })).toMatchObject({ ok: true });
            expect(detachedInputs).toEqual([{ machineId: 'machine_1', input: expect.objectContaining({ sessionId: null, runId: 'run_1', message: 'And the credit notes' }) }]);
        });

        it.each(['claude', 'codex'])('asks the Agent of the Session (%s) first', async flavor => {
            getStorage().setState(state => ({ sessions: { session_1: { ...state.sessions.session_1!,
                metadata: { ...state.sessions.session_1!.metadata!, flavor } } } }));
            await openDraft(await pressStart(asDelegate, restricted));
            await send('Check the invoices');
            await waitFor(() => expect(emittedStarts).toHaveLength(1));
            expect(startedTargetKey(emittedStarts[0]!)).toBe(canonicalTargetKey(flavor));
        });

        it('speaks of a task for a task, and of a side conversation for a side conversation', async () => {
            const words = async (press: (launcher: SessionAgentLauncher) => void) => {
                const tab = await pressStart(press, restricted);
                await openDraft(tab);
                const text = screen.getTextContent();
                await screen.unmount();
                return { tab: tab.title, text };
            };
            const task = await words(asDelegate);
            expect(task.tab).toBe(t('executionRuns.newRun.intents.delegate'));
            expect(task.text).toContain(t('runPage.launcher.titles.delegate'));
            expect(task.text).not.toContain(t('agentStart.titles.conversation'));
            const conversation = await words(launcher => launcher.openConversation());
            expect(conversation.text).toContain(t('agentStart.titles.conversation'));
            expect(conversation.text).not.toContain(t('runPage.launcher.titles.delegate'));
        });

        it.each([
            { name: 'the person\'s own computer', machine: {} },
            { name: 'a Full computer somebody shared', machine: { ...restricted, accessClass: 'full' as const } },
            { name: 'a Session on a Team model', machine: restricted, metadata: { flavor: 'codex', sessionModelsV1: {
                v: 1 as const, agentId: 'codex', updatedAt: 2, currentModelId: teamModel.modelId,
                availableModels: [{ id: teamModel.modelId, name: teamModel.modelId }], activeSelectionV1: {
                    v: 2 as const, source: 'runtime_apply' as const, runner: { pid: 42, processStartTimeMs: 1 },
                    selection: { agentTargetKey: teamModel.agentTargetKey, providerConnectionId: null, modelId: teamModel.modelId },
                    teamCredentialModel: { ...teamModel, expectedResourceRevision: 0 },
                },
            } } },
            { name: 'a Session on a Team sign-in', machine: restricted, metadata: { flavor: 'codex',
                connectedServices: ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
                    source: 'team_resource', resourceId: teamModel.resourceId, deliveryMode: 'brokered' } } }) } },
        ])('keeps the task in the Session: $name', async ({ machine, metadata }) => {
            getStorage().setState(state => ({ sessions: { session_1: { ...state.sessions.session_1!,
                metadata: { ...state.sessions.session_1!.metadata!, ...metadata } } } }));
            const { resource } = await pressStart(asDelegate, machine);
            expect(resource).toMatchObject({ kind: 'executionRunLauncher', intent: 'delegate' });
            expect(resource).not.toHaveProperty('workspace');
        });

        it('opens text already written for the Session where it is kept', async () => {
            writeExistingSessionDraft({ scope: { serverId, accountId: 'account_1' }, sessionId: 'session_1',
                patch: { executionRunLauncher: { key: 'delegate', patch: { text: 'Half a task' } } } });
            expect((await pressStart(asDelegate, restricted)).resource).toMatchObject({ intent: 'delegate' });
        });
    });
    it('opened while the network is away, never says the computer offers nothing, and starts by itself once its Home answers', async () => {
        let asked = 0;
        let lose!: () => void;
        const away = new Promise<void>(resolve => { lose = resolve; });
        describeBoundary = async () => {
            if (++asked > 1) return;
            await away;
            throw new DOMException('Machine did not answer', 'TimeoutError');
        };
        const { footerScreen, start } = await mountReviewSheet();
        const said: string[] = [];
        try {
            await act(async () => { lose(); await away; });
            await vi.waitFor(async () => {
                const ready = await start();
                said.push(screen.getTextContent() + footerScreen.getTextContent());
                expect(ready?.props.disabled).toBe(false);
            });
            expect(said.join()).not.toContain(t('runPage.launcher.unavailableReason'));
            expect(asked).toBe(2);
        } finally { await footerScreen.unmount(); }
    });
    it('recovers the Review sheet after two Home outages interrupt inventory and Describe', async ({ onTestFinished }) => {
        let describes = 0;
        let inventories = 0;
        let homeAway = false;
        const { serverUrl } = home.homes.home!;
        const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl);
        if (!credentials) throw new Error('Fixture credentials unavailable');
        const outages: Array<{ describes: number; inventories: number }> = [];
        // Restore the fixture Home on the outage publication, before the next probe is due.
        const unsubscribe = subscribeServerReachabilityState(serverUrl, state => {
            if (!homeAway || state.phase !== 'offline') return;
            outages.push({ describes, inventories });
            homeAway = false;
        }, credentials.token);
        const cuts = [createDeferred<void>(), createDeferred<void>()];
        const loseDuringCut = async (attempt: number, error: Error) => {
            const cut = cuts[attempt - 1];
            if (!cut) return;
            if (describes >= attempt && inventories >= attempt) {
                homeAway = true;
                cut.resolve();
            }
            await cut.promise;
            throw error;
        };
        describeBoundary = () => loseDuringCut(++describes, new DOMException('Machine did not answer', 'TimeoutError'));
        reviewInventoryBoundary = async request => {
            await loseDuringCut(++inventories, new TypeError('Failed to fetch'));
            return Response.json(ExternalActionResponseEnvelopeV1Schema.parse({
                v: 1, actionId: 'review.engines.list', requestId: record(request.body).requestId,
                execution: { ok: true, result: { sessionId: null, items: [ReviewEngineListItemSchema.parse({
                    engineId: 'claude', label: 'Claude', enabled: true, available: true, capabilities: { structuredNarration: true },
                })] } },
            }));
        };
        const restoreFetch = pushRuntimeFetchOverlay(next => async (url, init) => {
            const request = new URL(String(url));
            if (homeAway && request.origin === serverUrl
                && (request.pathname === '/v1/auth/ping' || request.pathname === '/health')) {
                throw new TypeError('Failed to fetch');
            }
            return next(url, init);
        });
        let footerChanged = createDeferred<void>();
        let testFinished = false;
        onTestFinished(() => {
            testFinished = true;
            footerChanged.resolve();
        });
        try {
            const { footerScreen, start } = await mountReviewSheet(undefined, () => {
                const published = footerChanged;
                footerChanged = createDeferred<void>();
                published.resolve();
            });
            try {
                for (;;) {
                    const update = footerChanged.promise;
                    if ((await start())?.props.disabled === false) break;
                    await update;
                    if (testFinished) return;
                }
                expect(outages).toEqual([{ describes: 1, inventories: 1 }, { describes: 2, inventories: 2 }]);
                expect({ describes, inventories }).toEqual({ describes: 3, inventories: 3 });
                expect(relayedReviewStarts).toHaveLength(0);
            } finally { await footerScreen.unmount(); }
        } finally {
            unsubscribe();
            cuts.forEach(cut => cut.resolve());
            restoreFetch();
        }
    }, 30_000);

    it.each(['notice', 'footer'] as const)('reads everything again from the %s Retry when the reviewers and the computer both stayed unanswered', async place => {
        let away = true;
        describeBoundary = async () => { if (away) throw new DOMException('Machine did not answer', 'TimeoutError'); };
        reviewInventoryBoundary = async request => {
            if (away) throw new TypeError('Failed to fetch');
            return Response.json(ExternalActionResponseEnvelopeV1Schema.parse({
                v: 1, actionId: 'review.engines.list', requestId: record(request.body).requestId,
                execution: { ok: true, result: { sessionId: null, items: [ReviewEngineListItemSchema.parse({
                    engineId: 'claude', label: 'Claude', enabled: true, available: true, capabilities: { structuredNarration: true },
                })] } },
            }));
        };
        const { footerScreen, start } = await mountReviewSheet();
        try {
            await vi.waitFor(async () => {
                expect((await start())?.props.disabled).toBe(true);
                expect(footerScreen.findByTestId('review-start-footer-retry')).not.toBeNull();
                expect(screen.getTextContent()).toContain(t('common.retry'));
            });
            expect(screen.getTextContent() + footerScreen.getTextContent()).not.toContain(t('runPage.launcher.unavailableReason'));
            // One cause is said once in the sheet.
            expect(screen.findByTestId('execution-run-start-blocked')).toBeNull();
            away = false;
            await act(async () => {
                const retry = place === 'footer' ? footerScreen.findByTestId('review-start-footer-retry')!
                    : screen.findAll(node => typeof node.props.onRetry === 'function')[0]!;
                await (place === 'footer' ? retry.props.onPress() : retry.props.onRetry());
            });
            await vi.waitFor(async () => expect((await start())?.props.disabled).toBe(false));
            expect(footerScreen.findByTestId('review-start-footer-retry')).toBeNull();
        } finally { await footerScreen.unmount(); }
    });
    it('says the computer offers no reviews, without a Retry, only when it answered so', async () => {
        detachedScopeSupported = false;
        const { footerScreen, start } = await mountReviewSheet();
        try {
            await vi.waitFor(async () => {
                expect((await start())?.props.disabled).toBe(true);
                expect(footerScreen.getTextContent()).toContain(t('runPage.launcher.unavailableReason'));
            });
            expect(footerScreen.findByTestId('review-start-footer-retry')).toBeNull();
        } finally { await footerScreen.unmount(); }
    });

    it('offers the same Retry beside Start when the reviewers could not be read', async () => {
        let refused = true;
        reviewInventoryBoundary = async request => Response.json(ExternalActionResponseEnvelopeV1Schema.parse({
            v: 1, actionId: 'review.engines.list', requestId: record(request.body).requestId,
            execution: refused ? { ok: false, errorCode: 'permission_denied', error: 'permission_denied' }
                : { ok: true, result: { sessionId: null, items: [ReviewEngineListItemSchema.parse({
                    engineId: 'claude', label: 'Claude', enabled: true, available: true, capabilities: { structuredNarration: true },
                })] } },
        }));
        let footer: React.ReactNode = null;
        await mount({ sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' }, intent: 'review',
            sheet: { onFooterChange: next => { footer = next; }, onCancel: vi.fn() },
            initialActionInput: { target: { kind: 'detached' }, reviewers: [{ kind: 'engine', engineId: 'claude' }] } });
        await waitFor(() => expect(screen.getTextContent()).toContain(t('common.retry')));
        const footerScreen = await renderScreen(<>{footer}</>);
        try {
            expect(footerScreen.findByTestId('review-start-footer-start')?.props.disabled).toBe(true);
            refused = false;
            await act(async () => { await footerScreen.findByTestId('review-start-footer-retry')!.props.onPress(); });
            await vi.waitFor(async () => {
                await footerScreen.update(<>{footer}</>);
                expect(footerScreen.findByTestId('review-start-footer-start')?.props.disabled).toBe(false);
            });
            expect(footerScreen.findByTestId('review-start-footer-retry')).toBeNull();
        } finally { await footerScreen.unmount(); }
    });

    it('A2: retains comparison-bound placement on a detached Start', async () => {
        let footer: React.ReactNode = null;
        const onFooterChange = vi.fn((next: React.ReactNode) => { footer = next; });
        await mount({ sessionId: null, workspace: { machineId: 'machine_1', cwd: '/captured-folder' }, intent: 'review',
            sheet: { onFooterChange, onCancel: vi.fn() },
            comparisonReview: { cwd: '/captured-folder', comparison: { kind: 'workingTree' }, comparisonId: 'captured-a2',
                scopeLabel: 'Pending changes', defaultWalkthrough: false, preselectedEngineIds: ['claude'] } });
        await waitFor(() => expect(screen.findByTestId('contextual-start-who')).not.toBeNull());
        const footerScreen = await renderScreen(<>{footer}</>);
        expect(screen.findByTestId('agent-input-path-chip')).toBeNull();
        // Fixed placement is the sheet footer's one chip (fa432215cd4, refined by 452765270c8).
        const placement = footerScreen.findByTestId('run-start-where-chip');
        expect(placement).not.toBeNull();
        expect(placement?.props.accessibilityState.disabled).toBe(true);
        expect(footerScreen.getTextContent()).toContain('/captured-folder');
        expect(composer().workspace).toEqual({ machineId: 'machine_1', cwd: '/captured-folder' });
        expect(screen.findAllByType(MachineSelector)).toHaveLength(0);
        expect(relayedReviewStarts).toEqual([]);
        const publications = onFooterChange.mock.calls.length;
        await act(async () => screen.changeTextByTestId('review-start-step:0:focus', 'Review only this changed focus'));
        expect(onFooterChange).toHaveBeenCalledTimes(publications);
        await footerScreen.unmount();
    });

    it('A2: shared Who consumes existing Run choices without a second inventory or admission', async () => {
        await mount();
        await waitFor(() => expect(composer().canSendMessages).toBe(true));
        expect(screen.findByTestId('contextual-start-who')).not.toBeNull();
        const readCounts = () => ({
            capabilities: transport.call.mock.calls.filter(([request]) => [RPC_METHODS.CAPABILITIES_DETECT,
                RPC_METHODS.CAPABILITIES_DESCRIBE, RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE].some(method => method === request.method)).length,
            sessionLists: home.requests.filter(request => /^\/v[12]\/sessions(?:\/query)?$/.test(request.path)).length,
            accountMemory: home.requests.filter(request => request.path.includes('authoring-memory')).length,
        });
        // The App reads its authoring memory once by itself, soon after a page other than Home is ready
        // (`Sync.authoringMemory.bootstrap`). Let that read pass, so any further one is this form's own.
        await waitFor(() => expect(readCounts().accountMemory).toBe(1));
        const before = readCounts();
        await showAgentChoices();
        console.info('flows.F.A2 owner observations', JSON.stringify({ before,
            listPaths: home.requests.filter(request => /^\/v[12]\/sessions(?:\/query)?$/.test(request.path)).map(request => request.url),
            memoryPaths: home.requests.filter(request => request.path.includes('authoring-memory')).map(request => request.path) }));
        // Canonical Run startup already detects its exact target and reads its merged catalog
        // (the G1 baseline). Shared fields must not
        // activate Opinion's separate participant discovery or another authoring-memory owner.
        expect(before.capabilities).toBe(5);
        const codex = [...new Set(screen.root.findAll(node => typeof node.props.testID === 'string'
            && node.props.testID.startsWith('contextual-start-agent:') && node.props.testID.includes('codex')).map(node => node.props.testID))][0];
        expect(codex).toBeDefined();
        await screen.pressByTestIdAsync(codex!);
        await type('Use the chosen Agent');
        expect(readCounts()).toEqual(before);
        expect(emittedStarts).toEqual([]);
        let release!: () => void;
        admissionGate = new Promise(resolve => { release = resolve; });
        await act(async () => { await sendButton().props.onPress(); });
        await waitFor(() => expect(emittedStarts).toHaveLength(1));
        await waitFor(() => expect(outbound).toHaveLength(1));
        try {
            expect(agentRows().every(row => row.disabled === true)).toBe(true);
            expect(screen.findHostByTestId('contextual-start-who-accessory')?.props.accessibilityState?.disabled).toBe(true);
            expect(emittedStarts[0]).toMatchObject({ backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } });
        } finally { await act(async () => release()); }
    });

    it.each(['project', 'session'] as const)('starts a quote-seeded conversation from the %s pane with its owning context', async (pane) => {
        detachedScopeSupported = pane === 'project';
        const opened = vi.fn();
        const scope = { kind: 'project' as const, workspaceRefId: 'workspace_1', serverId, machineId: 'machine_1', rootPath: '/repo', activeRootPath: '/repo' };
        let requestedTab: DetailsTab | undefined;
        expect(await askSelectionQuote({ workspaceScope: scope, sessionTarget: pane === 'session' ? { sessionId: 'session_1' } : null,
            sideRun: pane === 'session', quote: 'src/app.ts:3\n```\nselected code\n```', context: {
                openDetailsTab: tab => { requestedTab = tab; },
                navigateToNewSession: () => { throw new Error('A capable exact Machine must open its Run draft'); },
            } })).toBe(true);
        if (!requestedTab) throw new Error('The canonical Ask target did not open a draft');
        if (pane === 'session') {
            expect(transport.call.mock.calls.filter(([request]) => request.method === RPC_METHODS.CAPABILITIES_DETECT)).toEqual([]);
            expect(requestedTab.resource).not.toHaveProperty('sessionId');
            expect(requestedTab.resource).not.toHaveProperty('workspace');
        }
        const tab = { ...requestedTab, isPinned: true, isPreview: false };
        const surfaceInput = { tab, scope, region: 'details' as const, active: true,
            descriptor: { surfaceId: 'project:workspace_1:details:run-draft', resourceKey: tab.key, scope, region: 'details' as const, status: 'available' as const },
            callbacks: { replaceTab: (_key: string, next: { resource?: unknown }) => opened(next.resource) } };
        const renderers = pane === 'project'
            ? workspaceRunSurfaces.createWorkspaceDetailsSurfaceRenderers({ scopeId: 'project:workspace_1', workspaceRefId: 'workspace_1',
            workspaceCacheKey: 'workspace_1', workspaceScope: scope, serverId, machineId: 'machine_1', rootPath: '/repo', activeRootPath: '/repo',
            presentation: 'panel', pinDetailsTab: vi.fn(), openFileTab: vi.fn(), renderWorkspaceInfo: () => null })
            : sessionRunSurfaces.createSessionDetailsSurfaceRenderers({
                scopeId: 'session:session_1', sessionId: 'session_1', serverId, openFileTab: vi.fn(),
                getStartEditingFileHandler: () => vi.fn(), sessionScreenTestIdsEnabled: false, closeDetailsTab: vi.fn(),
            });
        const renderer = renderers.find(candidate => candidate.canRender(surfaceInput));
        expect(renderer).toBeDefined();
        screen = await renderScreen(<>{renderer!.render(surfaceInput)}</>);
        await waitFor(() => expect(composer().isSendDisabled).toBe(false));
        await waitFor(() => expect(input().props.value, JSON.stringify({ initialText: composer().initialText,
            sessionId: composer().sessionId, launcherDraftKey: composer().launcherDraftKey,
            draft: getSessionDraftSnapshot({ serverId, accountId: 'account_1' }, { kind: 'session', sessionId: 'session_1' }) })).toContain('selected code'));
        if (pane === 'project') {
            await screen.pressByTestIdAsync('agent-input-path-chip');
            await act(async () => screen.findByType(PathSelectionList).props.onCommit('/chosen-project-folder'));
            await waitFor(() => expect(composer().workspace).toEqual({ machineId: 'machine_1', cwd: '/chosen-project-folder' }));
        }
        const inputId = composer().initialLocalId;
        await act(async () => { await sendButton().props.onPress(); });
        await waitFor(() => expect(opened, JSON.stringify({ visible: screen.getTextContent(), emittedStarts })).toHaveBeenCalledWith(expect.objectContaining({ kind: 'executionRun', runId: 'run_1' })));
        if (pane === 'project') {
            expect(opened.mock.calls[0]![0]).toMatchObject({ sessionId: null, workspace: { machineId: 'machine_1', cwd: '/chosen-project-folder' } });
            expect(emittedStarts).toEqual([expect.objectContaining({ sessionId: null, cwd: '/chosen-project-folder', intent: 'agent',
                runClass: 'long_lived', instructions: expect.stringContaining('selected code'), localInputId: inputId })]);
            expect(ExecutionRunStartRequestSchema.safeParse(emittedStarts[0]).success).toBe(true);
            expect(detachedInputs).toEqual([]);
            expect(outbound).toEqual([]);
        } else {
            expect(opened.mock.calls[0]![0]).not.toHaveProperty('sessionId');
            expect(opened.mock.calls[0]![0]).not.toHaveProperty('workspace');
            expect(emittedStarts).toEqual([expect.objectContaining({ intent: 'delegate', launchOrigin: { kind: 'session', sessionId: 'session_1', draftCorrelationId: expect.any(String) } })]);
            expect(outbound[0]).toMatchObject({ machineId: 'machine_1', input: { sessionId: 'session_1', recipient: { kind: 'execution_run', runId: 'run_1' } } });
            expect(outboundText()).toContain('selected code');
        }
    });

    it('starts a quote-seeded detached fallback when the exact Machine does not support detached conversations', async () => {
        detachedScopeSupported = false;
        const navigate = vi.fn<NonNullable<AskSelectionTargetContext['navigateToNewSession']>>();
        const openDetailsTab = vi.fn();
        const quote = 'src/app.ts:3\n```\nselected code\n```';
        expect(await askSelectionQuote({ workspaceScope: { serverId, machineId: 'machine_1', rootPath: '/repo' },
            sessionTarget: null, quote, context: { openDetailsTab, navigateToNewSession: navigate } })).toBe(true);
        expect(openDetailsTab).not.toHaveBeenCalled();
        expect(navigate).toHaveBeenCalledWith({
            dataId: null, draftId: expect.any(String),
            spawnServerId: serverId, machineId: 'machine_1', directory: undefined, worktree: undefined,
        });
        const draftId = navigate.mock.calls[0]![0].draftId;
        const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        expect(readNewSessionDraftFromRepository({ scope: { serverId, accountId: 'account_1' }, draftId }), JSON.stringify({
            draftId, profileScope: getStorage().getState().profileScope,
            snapshot: getSessionDraftSnapshot({ serverId, accountId: 'account_1' }, { kind: 'newSession', draftId }),
        })).toMatchObject({
            input: quote, selectedMachineId: 'machine_1', selectedPath: '/repo',
        });
        expect(emittedStarts).toEqual([]);
        expect(outbound).toEqual([]);
    });

    it('starts a quote-seeded detached fallback through the persisted Account Session preference without opening a Run', async () => {
        const scope = { serverId, accountId: 'account_1' };
        saveAccountSettings(scope, { ...getStorage().getState().settings, filesAskWithoutSessionTarget: 'session' }, 1);
        const navigate = vi.fn<NonNullable<AskSelectionTargetContext['navigateToNewSession']>>();
        const openDetailsTab = vi.fn();
        const quote = 'src/app.ts:3\n```\nselected code\n```';
        expect(await askSelectionQuote({ workspaceScope: { serverId, machineId: 'machine_1', rootPath: '/repo' },
            sessionTarget: null, quote, context: { openDetailsTab, navigateToNewSession: navigate } })).toBe(true);
        expect(openDetailsTab).not.toHaveBeenCalled();
        expect(navigate).toHaveBeenCalledWith({
            dataId: null, draftId: expect.any(String),
            spawnServerId: serverId, machineId: 'machine_1', directory: undefined, worktree: undefined,
        });
        const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const draftId = navigate.mock.calls[0]![0].draftId;
        expect(readNewSessionDraftFromRepository({ scope, draftId }), JSON.stringify({ draftId,
            profileScope: getStorage().getState().profileScope, snapshot: getSessionDraftSnapshot(scope, { kind: 'newSession', draftId }),
        })).toMatchObject({
            input: quote, selectedMachineId: 'machine_1', selectedPath: '/repo',
        });
        expect(emittedStarts).toEqual([]);
        expect(outbound).toEqual([]);
    });

    it.each([false, true])('appends a later host selection to the mounted draft without replacing the question (detached=%s)', async detached => {
        const opened = vi.fn();
        const target = { sessionId: detached ? null : 'session_1', ...(detached ? { workspace: { machineId: 'machine_1', cwd: '/repo' } } : {}) };
        await mount({ ...target, initialText: 'First selected line', onRunStarted: opened });
        await waitFor(() => expect(composer().isSendDisabled).toBe(false));
        await type('First selected line\nWhy is this here?');
        await screen.update(<SessionInteractiveExecutionRunDraftView {...target} serverId={serverId}
            initialText="Second selected line" onRunStarted={opened} />);
        await waitFor(() => expect(input().props.value).toBe('First selected line\nWhy is this here?\nSecond selected line'));
        expect(emittedStarts).toEqual([]);
    });

    it('keeps a detached quote editable when Start refuses the initial input, then retries it once', async () => {
        startResults.push(noRun(), started());
        const opened = vi.fn();
        await mount({ sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' },
            initialText: 'Selected code\nWhy is it here?', onRunStarted: opened });
        await waitFor(() => expect(composer().isSendDisabled).toBe(false));
        const inputId = composer().initialLocalId;
        await act(async () => { await sendButton().props.onPress(); });
        expect(opened).not.toHaveBeenCalled();
        expect(input().props.value).toBe('Selected code\nWhy is it here?');
        expect(emittedStarts).toHaveLength(1);
        await act(async () => { await sendButton().props.onPress(); });
        await waitFor(() => expect(opened).toHaveBeenCalledWith('run_1', undefined, expect.anything()));
        expect(emittedStarts).toEqual([expect.objectContaining({ intent: 'agent', instructions: 'Selected code\nWhy is it here?', localInputId: inputId }),
            expect.objectContaining({ intent: 'agent', instructions: 'Selected code\nWhy is it here?', localInputId: inputId })]);
        expect(detachedInputs).toEqual([]);
        expect(outbound).toEqual([]);
    });

    it('starts a detached Run with the staged expression, text, and prepared input identity', async () => {
        const { buildExpressionAttachment } = await import('@/components/expressions/expressionChoice');
        const expression = buildExpressionAttachment({
            kind: 'pack_asset', packId: 'launch-crew', assetId: 'ship-it', version: '2', label: 'Ship it',
        }, 'Sticker');
        const opened = vi.fn();
        await mount({
            sessionId: null,
            workspace: { machineId: 'machine_1', cwd: '/repo' },
            initialText: 'Use this reaction as context',
            onRunStarted: opened,
        });
        await waitFor(() => expect(composer().isSendDisabled).toBe(false));
        const preparedInputId = composer().initialLocalId;
        expect(Reflect.get(composer(), 'expressionAttachmentDelivery')).toBe('draft');

        await act(async () => {
            screen.findByType(AgentInput).props.onExpressionAttachment(expression, 'draft');
        });
        expect(emittedStarts).toEqual([]);
        await act(async () => { await sendButton().props.onPress(); });
        await waitFor(() => expect(opened).toHaveBeenCalledWith('run_1', undefined, expect.anything()));

        expect(ExecutionRunStartRequestSchema.parse(emittedStarts[0])).toMatchObject({
            intent: 'agent',
            instructions: 'Use this reaction as context',
            localInputId: preparedInputId,
            structuredInput: { v: 1, composerAttachments: [expression] },
        });
        expect(detachedInputs).toEqual([]);
        expect(outbound).toEqual([]);
    });

    function backgroundRunFollowHome(refused = false) {
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features:
            createRootLayoutFeaturesResponse({ features: { sessions: { following: { enabled: true } } } }) } });
        const source = { kind: 'execution_run', machineId: 'machine_1', runId: 'run_1' } as const;
        const urlFor = (action: 'follow.get' | 'follow.list') => new URL(resolveSessionFollowActionRequest(action,
            action === 'follow.get' ? { receiver: { kind: 'account' }, source }
                : { receiver: { kind: 'account' }, direction: 'following' }).path, 'https://home.test').pathname;
        const listPath = urlFor('follow.list');
        const sourcePath = urlFor('follow.get');
        let follow: OtherAccountFollowV1 | null = null;
        let run = ExecutionRunGetResponseSchema.parse({ run: {
            ...started(), intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived',
            ioMode: 'streaming', status: 'running', startedAtMs: 1,
        } }).run;
        const announceFollow = () => publishHomeAccountChange(serverId, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] });
        readBackgroundRunHeader = () => ({ run });
        runFollowHttp = (request) => {
            if (request.path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return Response.json({ v: 1, rows: [] });
            if (request.path === listPath) return Response.json({ follows: follow ? [follow] : [] });
            if (request.path !== sourcePath) return undefined;
            if (request.method === 'GET') return Response.json({ follow });
            expect(request.method).toBe('PUT');
            expect(emittedStarts).toHaveLength(1);
            expect(JSON.parse(request.url.searchParams.get('sourceRef') ?? 'null')).toEqual(source);
            if (refused) return Response.json({ error: 'source_unavailable' }, { status: 503 });
            const { policy, once } = record(request.body);
            follow = OtherAccountFollowV1Schema.parse({ source, following: true, persistent: policy !== undefined || follow?.persistent === true,
                policy: policy ?? follow?.policy ?? { preset: 'quiet' }, once: once ?? follow?.once ?? [] });
            announceFollow();
            return Response.json({ changed: true, follow });
        };
        return {
            source,
            sourcePath,
            async publish(change: Partial<ExecutionRunPublicState>) {
                run = ExecutionRunGetResponseSchema.parse({ run: { ...run, ...change } }).run;
                if (run.status === 'succeeded' || run.status === 'failed') {
                    const occurrence = RunFollowOccurrenceV1Schema.parse({ original: { source, terminalEventId: 'terminal' },
                        event: { kind: run.status === 'succeeded' ? 'finished' : 'failed_or_stopped' } });
                    if (follow?.once?.some(once => matchesPersonalRunFollowOnceOccurrenceV1({ once, baseline: { original: null }, occurrence }))) {
                        follow = { ...follow, once: follow.once.filter(once => once.kind !== 'run_settled'), onceDeliveries: [occurrence] };
                        await act(async () => announceFollow());
                    }
                }
                await act(async () => notifyExecutionRunActivityFromUpdate(serverId,
                    { type: 'execution-run-updated', machineId: source.machineId, runId: source.runId }));
            },
        };
    }

    it.each(['succeeded', 'failed'] as const)('background Run notice shows repeated asks and a %s Run in Inbox', async status => {
        const boundary = backgroundRunFollowHome();
        let inbox: ReturnType<typeof useInboxExecutionRunSource> | undefined;
        function Inbox() { inbox = useInboxExecutionRunSource(); return null; }
        const opened = vi.fn();
        await mount({ sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' }, onRunStarted: opened },
            child => <InboxExecutionRunSourceBoundary>{child}<Inbox />
                <RunWorkNotifications source={boundary.source} serverId={serverId} />
            </InboxExecutionRunSourceBoundary>);
        await send();
        expect(opened).toHaveBeenCalledWith(boundary.source.runId, undefined, expect.anything());
        await waitFor(() => {
            expect(home.requests.some(request => request.path === boundary.sourcePath && request.method === 'PUT'),
                JSON.stringify(home.requests.map(({ method, path }) => [method, path]).slice(-25))).toBe(true);
            expect(screen.findByTestId('notify-run-needs_attention-switch:run_1')?.props.value).toBe(true);
            expect(screen.findByTestId('notify-run-terminal-switch:run_1')?.props.value).toBe(true);
        });
        for (const requestId of ['first', 'second']) {
            await boundary.publish({ attention: { kind: 'user_action_required', requestIds: [requestId] } });
            await waitFor(() => {
                const item = inbox?.entries.find(entry => entry.run.runId === boundary.source.runId);
                expect(item && classifyInboxExecutionRunEntry(item)).toBe('decision');
                expect(item?.run.attention?.requestIds).toEqual([requestId]);
            });
            if (requestId === 'first') {
                await boundary.publish({ attention: undefined });
                await waitFor(() => expect(inbox?.needsYouCount).toBe(0));
            }
        }
        await screen.pressByTestIdAsync('notify-run-needs_attention-cancel:run_1');
        await waitFor(() => {
            expect(inbox?.needsYouCount).toBe(0);
            expect(screen.findByTestId('notify-run-needs_attention-switch:run_1')?.props.value).toBe(false);
        });
        expect(screen.findByTestId('notify-run-terminal-switch:run_1')?.props.value).toBe(true);
        await boundary.publish({ status, finishedAtMs: 2, attention: undefined });
        await waitFor(() => expect(inbox?.entries.map(item => [item.run.status, classifyInboxExecutionRunEntry(item)]))
            .toContainEqual([status, 'update']));
    });

    it('background Run notice leaves a Session launch without a personal Run Follow', async () => {
        const boundary = backgroundRunFollowHome();
        await mount();
        await send();
        expect(emittedStarts).toHaveLength(1);
        expect(home.requests.filter(request => request.path === boundary.sourcePath && request.method === 'PUT')).toEqual([]);
    });

    it('background Run notice leaves Notify me off after a refusal and still opens the Run', async () => {
        const boundary = backgroundRunFollowHome(true);
        const opened = vi.fn();
        await mount({ sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' }, onRunStarted: opened },
            child => <>{child}<RunWorkNotifications source={boundary.source} serverId={serverId} /></>);
        await send();
        expect(opened).toHaveBeenCalledWith(boundary.source.runId, undefined, expect.anything());
        await waitFor(() => expect(home.requests.filter(request => request.path === boundary.sourcePath && request.method === 'PUT'),
            JSON.stringify(home.requests.map(({ method, path }) => [method, path]).slice(-25))).toHaveLength(1));
        expect(screen.findByTestId('notify-run-needs_attention-switch:run_1')?.props.value).toBe(false);
        expect(screen.findByTestId('notify-run-terminal-switch:run_1')?.props.value).toBe(false);
    });

    it('keeps bounded Review rich choices unavailable while starting its ordinary text', async () => {
        await mount({
            intent: 'review',
            initialActionInput: { scope: 'repository', reviewers: [{ kind: 'engine', engineId: 'claude' }] },
        });
        await waitFor(() => expect(composer().canSendMessages).toBe(true));
        expect(screen.findByType(AgentInput).props.onExpressionAttachment).toBeUndefined();

        await send('Review this ordinary text');

        expect(relayedReviewStarts).toMatchObject([{
            scope: 'repository',
            instructions: 'Review this ordinary text',
            reviewers: [{ kind: 'engine', engineId: 'claude' }],
        }]);
    });

    it('creates nothing until rendered Send, then admits captured text to the exact new Run', async () => {
        const opened = vi.fn();
        await mount({ onRunStarted: opened });
        const inputId = composer().initialLocalId;
        expect(emittedStarts).toEqual([]);
        expect(outbound).toEqual([]);
        expect(getSessionDraftSnapshot({ serverId, accountId: 'account_1' }, { kind: 'session', sessionId: 'session_1' })).toBeNull();
        await send();
        expect(emittedStarts[0]).toMatchObject({ intent: 'delegate', runClass: 'long_lived', launchOrigin: { kind: 'session', sessionId: 'session_1', draftCorrelationId: expect.any(String) } });
        await waitFor(() => expect(opened).toHaveBeenCalledWith('run_1', undefined, { title: 'Inspect this' }));
        expect(outbound[0]).toMatchObject({ machineId: 'machine_1', input: { sessionId: 'session_1', recipient: { kind: 'execution_run', runId: 'run_1' } } });
        expect(home.requests).toContainEqual(expect.objectContaining({ home: 'home', accountId: 'account_1', path: '/v1/actions/session.message.send' }));
        expect(admitted()).toMatchObject({ localId: inputId });
        expect(outboundText()).toContain('Inspect this');
    });

    it('G1: opening and editing admit zero Runs; typing stays in the leaf and explicit Start admits once', async () => {
        const opened = vi.fn();
        await mount({ onRunStarted: opened });
        await waitFor(() => expect(composer().canSendMessages).toBe(true));
        const starts = () => transport.call.mock.calls.filter(([request]) => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_START
            || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1).length;
        const optionReads = () => ({
            capabilityDescriptions: transport.call.mock.calls.filter(([request]) => request.method === RPC_METHODS.CAPABILITIES_DESCRIBE).length,
            capabilityDetections: transport.call.mock.calls.filter(([request]) => request.method === RPC_METHODS.CAPABILITIES_DETECT).length,
            contributionProjections: transport.call.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE).length,
            reviewEngineLists: home.requests.filter(request => request.path === '/v1/actions/review.engines.list').length,
        });
        expect(starts()).toBe(0);
        const demandedOptions = optionReads();
        formBoundary.commits = 0;
        await type('Inspect');
        const firstEditCommits = formBoundary.commits;
        await type('Inspect this');
        expect(input().props.value).toBe('Inspect this');
        console.info('flows.F.G1 edit observations', JSON.stringify({ demandedOptions, firstEditCommits,
            secondEditCommits: formBoundary.commits - firstEditCommits }));
        expect(formBoundary.commits).toBe(0);
        expect(optionReads()).toEqual(demandedOptions);
        expect(starts()).toBe(0);
        await waitFor(() => expect(composer().isSendDisabled).toBe(false));
        await act(async () => { await sendButton().props.onPress(); });
        await waitFor(() => expect(opened, JSON.stringify({ visible: screen.getTextContent(),
            starts: emittedStarts, requests: transport.call.mock.calls.map(([request]) => request.method) }))
            .toHaveBeenCalledWith('run_1', undefined, { title: 'Inspect this' }));
        expect(starts()).toBe(1);
        expect(outbound).toHaveLength(1);
        expect(outboundText()).toContain('Inspect this');
        console.info('flows.F.G1 boundary counts', JSON.stringify({ demandedOptions, openAdmissions: 0,
            editAdmissions: 0, typingFormCommits: 0, startAdmissions: starts(), firstMessageWrites: outbound.length }));
    });

    it('G1: 1,000 unrelated Session changes commit no form; a relevant target folder still reaches the form', async () => {
        const unrelated = Array.from({ length: 1_000 }, (_, index) => createSessionFixture({ id: `unrelated_${index}`, serverId }));
        getStorage().setState(state => ({ sessions: { ...state.sessions, ...Object.fromEntries(unrelated.map(session => [session.id, session])) } }));
        await mount({ intent: 'review' });
        await waitFor(() => expect(composer().canSendMessages).toBe(true));
        formBoundary.commits = 0;
        for (const session of unrelated) {
            await act(async () => {
                const metadata = session.metadata;
                if (!metadata) throw new Error('The G1 fixture requires readable Session metadata');
                getStorage().setState(state => ({ sessions: { ...state.sessions,
                    [session.id]: createSessionFixture({ ...session, seq: session.seq + 1, metadataVersion: session.metadataVersion + 1,
                        metadata: { ...metadata, path: `/changed/${session.id}` } }) } }));
            });
        }
        expect(formBoundary.commits).toBe(0);
        await act(async () => {
            getStorage().setState(state => {
                const session = state.sessions.session_1!;
                const metadata = session.metadata;
                if (!metadata) throw new Error('The G1 fixture requires readable Session metadata');
                return { sessions: { ...state.sessions, session_1: createSessionFixture({ ...session,
                    metadataVersion: session.metadataVersion + 1, metadata: { ...metadata, path: '/renamed-target' } }) } };
            });
        });
        await waitFor(() => expect(screen.getTextContent()).toContain('renamed-target'));
        expect(formBoundary.commits).toBeGreaterThan(0);
        expect(emittedStarts).toEqual([]);
        console.info('flows.F.G1 form counts', JSON.stringify({ unrelatedSessionChanges: unrelated.length,
            unrelatedFormCommits: 0, relevantTargetCommits: formBoundary.commits }));
    });
    it('waits for the retained launcher draft before seeding host text', async () => {
        await mount();
        await waitFor(() => expect(composer().canSendMessages).toBe(true));
        await screen.unmount();
        const scope = { serverId, accountId: 'account_1' };
        const address = { kind: 'session', sessionId: 'session_1' } as const;
        const values = new Map<string, string>();
        const cipher: SessionDraftRepositoryCipher = {
            seal: async (address, document) => ({ t: 'plain', v: createSessionDraftPrivatePayloadV2(address, document) }),
            open: async (_address, content) => content.t === 'plain' ? content.v.document : null,
        };
        const producer = createSessionDraftRepository({ syncEnabled: false, cipher,
            randomUUID: () => '00000000-0000-4000-8000-000000000001',
            storage: { getString: (key) => values.get(key), getAllKeys: () => [...values.keys()], set: (key, value) => { values.set(key, value); }, delete: (key) => { values.delete(key); } } });
        producer.writeExistingSessionDraft({ scope, sessionId: 'session_1', patch: { executionRunLauncher: {
            key: 'conversation', patch: { text: 'Previously retained text' },
        } } });
        const document = producer.getSessionDraftSnapshot(scope, address)!.document;
        const record = { address, revision: 1, createdAt: 1, updatedAt: 1,
            content: { t: 'plain' as const, v: createSessionDraftPrivatePayloadV2(address, document) } };
        let release!: () => void;
        const boundary = new Promise<void>((resolve) => { release = resolve; });
        const transport: SessionDraftRepositoryTransport = {
            read: async () => { await boundary; return { status: 'present', record }; },
            list: async () => ({ items: [] }),
            mutate: async () => ({ status: 'conflict', current: record }),
        };
        configureSessionDraftRepository({ scope, syncEnabled: true, cipher, transport });
        try {
            const hydration = ensureSessionDraftAddressesHydrated(scope, [address]);
            await mount({ initialText: 'Host seed' });
            await act(async () => { release(); expect(await hydration).toBe(true); });
            expect(getSessionDraftSnapshot(scope, address)?.document, JSON.stringify({ visible: input().props.value, identity: composer().initialLocalId })).toMatchObject({ extensions: { happier: {
                'executionRunLauncherV1:conversation:text': { value: 'Previously retained text' },
            } } });
            await waitFor(() => expect(input().props.value).toBe('Previously retained text'));
        } finally {
            configureSessionDraftRepository({ syncEnabled: false });
        }
    });
    it('refuses a disabled start Action before issuing a Run RPC and preserves the editable draft', async () => {
        setSettings({ actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'execution.run.start': { disabledSurfaces: ['ui'] } } }) });
        const opened = vi.fn();
        await mount({ onRunStarted: opened });
        const inputId = composer().initialLocalId;
        await send();
        expect(emittedStarts).toEqual([]);
        expect(outbound).toEqual([]);
        expect(opened).not.toHaveBeenCalled();
        expect(input().props.value).toBe('Inspect this');
        expect(composer().initialLocalId).toBe(inputId);
        expect(composer().canSendMessages).toBe(true);
        expect(screen.findByTestId('execution-run-conversation-start-another')).toBeNull();
    });
    it('does not start under a replacement Account after mounted admission', async () => {
        await mount();
        await type('Keep my Account-bound draft');
        await waitFor(() => expect(composer().canSendMessages).toBe(true));
        // The secure credential boundary now answers for another Account, before
        // its asynchronous UI projection can replace the mounted binding.
        await home.switchAccount('home', 'replacement_account');
        await act(async () => { await sendButton().props.onPress(); });
        await settle();
        expect(emittedStarts).toEqual([]);
        expect(outbound).toEqual([]);
        expect(input().props.value).toBe('');
        expect(getSessionDraftSnapshot({ serverId, accountId: 'account_1' }, { kind: 'session', sessionId: 'session_1' })?.document).toMatchObject({ extensions: { happier: {
            'executionRunLauncherV1:conversation:text': { value: 'Keep my Account-bound draft' },
        } } });
    });
    it('clears the accepted Run draft before navigation retires the Account binding', async () => {
        let atNavigation: unknown;
        await mount({ onRunStarted: () => { atNavigation = draft()?.document.composer.text.value ?? ''; retireActiveServerAccountScopeLifetime(); } });
        await send();
        await waitFor(() => expect(atNavigation).toBe(''));
        expect(input().props.value).toBe('');
    });
    it('settles an accepted launcher submission after navigating away before the pending acknowledgement', async () => {
        let acknowledge!: () => void;
        admissionGate = new Promise((resolve) => { acknowledge = resolve; });
        await mount();
        await type('Inspect after navigation');
        await waitFor(() => expect(composer().canSendMessages).toBe(true));
        await waitFor(() => expect(composer().isSendDisabled).toBe(false));
        // Native editor flush supplies the text at this platform callback boundary.
        await act(async () => { screen.findByType(AgentInput).props.onSend({ inputTextOverride: 'Inspect after navigation' }); });
        await waitFor(() => expect(outbound, JSON.stringify({ alerts: modal.alert.mock.calls,
            http: home.requests.map(request => [request.method, request.path]), starts: emittedStarts,
            text: input().props.value })).toHaveLength(1));
        expect(draft()?.document.composer.text.value).toBe('Inspect after navigation');
        await screen.unmount();
        await act(async () => acknowledge());
        await waitFor(() => expect(draft()?.document.composer.text.value ?? '').toBe(''));
        const launcherDocument = getSessionDraftSnapshot({ serverId, accountId: 'account_1' },
            { kind: 'session', sessionId: 'session_1' })?.document ?? null;
        expect(getSessionDraftDocumentField(launcherDocument,
            executionRunLauncherDraftFieldPath('conversation', 'selection'))?.value).toBeUndefined();
        await mount();
        await waitFor(() => expect(input().props.value).toBe(''));
    });
    it('shows the writable Run permission before starting from a default-permission Session', async () => {
        await mount();
        await waitFor(() => expect(composer().canSendMessages).toBe(true));
        expect(emittedStarts).toEqual([]);
        expect(screen.findByTestId('execution-run-start-foot')?.props.children)
            .toContain(t('agentInput.permissionMode.safeYolo'));
        await send();
        expect(emittedStarts[0]).toMatchObject({ permissionMode: 'workspace_write' });
    });

    it('preserves text authored after capture when admission hands off before navigation retires the binding', async () => {
        let acknowledge!: () => void;
        admissionGate = new Promise((resolve) => { acknowledge = resolve; });
        let atNavigation: unknown;
        await mount({ onRunStarted: () => { atNavigation = draft()?.document.composer.text.value; retireActiveServerAccountScopeLifetime(); } });
        await send('Inspect this', false);
        await waitFor(() => expect(outbound).toHaveLength(1));
        await type('Typed after capture');
        expect(outboundText()).toContain('Inspect this');
        expect(outboundText()).not.toContain('Typed after capture');
        await act(async () => acknowledge());
        await waitFor(() => expect(atNavigation).toBe('Typed after capture'));
        expect(input().props.value).toBe('Typed after capture');
    });
    describe('the permission a delegated Run starts with', () => {
        const permissionChip = async () => (await renderChip('execution-run-start-permissions'))
            .findByTestId('execution-run-start-permissions-chip')?.props.accessibilityLabel as string;
        const storedPermission = () => {
            const stored = getSessionDraftDocumentField(getSessionDraftSnapshot(
                { serverId, accountId: 'account_1' }, { kind: 'session', sessionId: 'session_1' })?.document ?? null,
                executionRunLauncherDraftFieldPath(composer().launcherDraftKey!, 'selection'))?.value;
            return record(record(stored).actionInput).permissionMode;
        };
        it('shows and stores the one the draft starts with, then keeps a picked one across an Agent change and a reopened draft', async () => {
            await mount({ intent: 'delegate' });
            await showAgentChoices();
            await selectEngine(agentRows().find(option => option.id.includes('codex'))!.id);
            // The level every delegated Run starts with is read before Send, under the name its picker gives it.
            expect(storedPermission()).toBe('workspace_write');
            expect(await permissionChip()).toContain(t('agentInput.codexPermissionMode.safeYolo'));
            const picker = await renderChipContent('execution-run-start-permissions');
            await picker.pressByTestIdAsync('execution-run-launcher-permission-mode:read_only');
            await waitFor(() => expect(storedPermission()).toBe('read_only'));
            await showAgentChoices();
            await selectEngine(agentRows().find(option => option.id.includes('claude'))!.id);
            expect(await permissionChip()).toContain(t('agentInput.permissionMode.readOnly'));
            await screen.unmount();
            await mount({ intent: 'delegate' });
            await waitFor(() => expect(storedPermission()).toBe('read_only'));
            expect(await permissionChip()).toContain(t('agentInput.permissionMode.readOnly'));
        });
        it('names a stored permission its picker does not offer instead of hiding it', async () => {
            await mount({ intent: 'delegate', initialActionInput: { permissionMode: 'no_tools' } });
            expect(await permissionChip()).toContain(t('llmTaskRunner.permission.no_tools'));
        });
    });
    it('starts with the eligible Agent selected in the real launcher options', async () => {
        await mount();
        await showAgentChoices();
        const codex = agentRows().find((option) => option.id.includes('codex'))!;
        await selectEngine(codex.id);
        await send();
        expect(startedTargetKey(emittedStarts[0]!)).toBe(canonicalTargetKey(codex.id));
        expect(admittedRunId()).toBe('run_1');
    });
    it('keeps built-in Agent choices and child choice recovery usable while configured Agents refresh', async () => {
        await mount();
        await waitFor(() => expect(composer().canSendMessages).toBe(true));
        await type('Keep my child draft');
        await act(async () => beginAcpCatalogLoad({ serverId, accountId: 'account_1' }));
        expect(screen.findByTestId('contextual-start-who')).not.toBeNull();
        expect(composer().canSendMessages).toBe(true);
        expect(input().props.value).toBe('Keep my child draft');
        await showAgentChoices();
        const codex = agentRows().find((option) => option.id.includes('codex'))!;
        await selectEngine(codex.id);
        startResults.push(childChoiceRefusal(canonicalTargetKey(codex.id)), started());
        await send('Keep my child draft');
        expect(startedTargetKey(emittedStarts[0]!)).toBe(canonicalTargetKey(codex.id));
        expect(screen.findByTestId('execution-run-child-choice')).not.toBeNull();
        await screen.pressByTestIdAsync('execution-run-child-choice.model');
        const select = modal.show.mock.calls.at(-1)?.[0]?.props?.onSelect;
        if (typeof select !== 'function') throw new Error('Expected a model picker selection handler');
        const ref = { agentTargetKey: canonicalTargetKey(codex.id), providerConnectionId: null, modelId: 'gpt-6.1-luna' };
        await act(async () => select(ref));
        await waitFor(() => expect(emittedStarts).toHaveLength(2));
        expect(emittedStarts[1]).toMatchObject({ modelSelection: ref, connectedServices: null });
        expect(outboundText()).toContain('Keep my child draft');
    });
    it.each([
        { computer: 'another person\'s Full computer', isShared: true, accessClass: 'full' as const, offered: true },
        { computer: 'another person\'s Restricted computer', isShared: true, accessClass: 'restricted' as const, offered: false },
        { computer: 'the person\'s own computer that does not list it', isShared: false, accessClass: 'full' as const, offered: false },
    ])('offers a custom Agent of the person, or says why not, on $computer', async ({ isShared, accessClass, offered }) => {
        const scope = { serverId, accountId: 'account_1' };
        await publishMachineInventoryForTest(scope, [createMachineFixture({ id: 'machine_1', activeAt: Date.now(), storageMode: 'plain', accessClass,
            isShared, access: { custodian: { accountId: isShared ? 'ada' : 'account_1', displayName: 'Ada' }, role: 'use', resourceMode: 'plain', accessState: 'ready' } })]);
        await mount();
        await act(async () => applyAcpCatalogSnapshot(scope, { status: 'ready', revision: 1, record: AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
            id: 'mine', name: 'mine', title: 'My Agent', launch: { kind: 'command', command: 'acp', args: [] }, env: {}, createdAt: 1, updatedAt: 1,
            capabilities: { supportsLoadSession: false, supportsModes: 'unknown', supportsModels: 'unknown', supportsConfigOptions: 'unknown', promptImageSupport: 'unknown' },
        }] }) }, true));
        await waitFor(() => expect(composer().canSendMessages).toBe(true));
        const mine = () => agentRows().find(option => option.label === 'My Agent')!;
        await waitFor(() => expect(mine()?.disabled).toBe(!offered));
        expect(mine().subtitle).toBe(offered ? undefined : t('machineAgents.cantRunOnThisMachine'));
        if (!offered) return;
        await selectEngine(mine().id);
        expect(selectedAgentIds()).toEqual([mine().id]);
    });
    it('does not let an unavailable default Agent hide an eligible Agent', async () => {
        backends.claude = { available: false, intents: ['delegate'] };
        await mount();
        await waitFor(() => expect(composer().isSendDisabled).toBe(false));
        expect(agentRows().some((option) => option.id.includes('codex'))).toBe(true);
        await showAgentChoices();
        const codex = agentRows().find((option) => option.id.includes('codex'))!;
        expect(selectedAgentIds()[0]).toBe(codex.id);
        await send();
        expect(startedTargetKey(emittedStarts[0]!)).toBe(canonicalTargetKey(codex.id));
    });
    it('starts an eligible installed-plugin Agent even when the default Agent is unavailable', async () => {
        pluginProjection = true;
        backends = { claude: { available: false, intents: ['delegate'] }, 'acme.review.provider': { available: true, intents: ['delegate'] } };
        await mount();
        await send();
        expect(emittedStarts[0]).toMatchObject({ backendTarget: { kind: 'agent', identity: { pluginId: 'acme.review', localId: 'provider' } } });
    });
    it('starts on the host it just resumed while the stored Session row still reads stopped', async () => {
        getStorage().setState((state) => ({ sessions: { session_1: { ...state.sessions.session_1!, active: false,
            metadata: { ...state.sessions.session_1!.metadata!, claudeSessionId: 'native-session-1' } } } }));
        const opened = vi.fn();
        await mount({ onRunStarted: opened });
        const baseTransport = transport.call.getMockImplementation()!;
        const methods: string[] = [];
        transport.call.mockImplementation(async (request) => {
            methods.push(request.method);
            // The daemon answers the resume; the Home publishes the active row later.
            return request.method === RPC_METHODS.SPAWN_HAPPY_SESSION || request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE
                ? { type: 'success', sessionId: 'session_1' } : baseTransport(request);
        });
        await send();
        await waitFor(() => expect(opened, screen.getTextContent()).toHaveBeenCalledWith('run_1', undefined, { title: 'Inspect this' }));
        expect(emittedStarts).toHaveLength(1);
        expect(methods.findIndex(method => method.startsWith('spawn-happy-session')))
            .toBeLessThan(methods.findIndex(method => method === SESSION_RPC_METHODS.EXECUTION_RUN_START
                || method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1));
    });
    it.each([
        { wake: 'the start may wake it', wakeState: 'asleep' as const, roleId: undefined },
        { wake: 'the start may wake it, also with a Role', wakeState: 'asleep' as const, roleId: 'scout' },
        { wake: 'messages may not wake it', wakeState: null, roleId: undefined },
        { wake: 'the start may wake it, also in an App that has not read it awake', wakeState: 'asleep' as const, roleId: undefined, unread: true },
        // The Home calls a Session running for a while after its computer fell asleep.
        { wake: 'the start may wake it, also while the Session still counts as running', wakeState: 'asleep' as const, roleId: 'scout', unread: true, stillActive: true },
        { wake: 'the start may wake it, also without a Role while the Session still counts as running', wakeState: 'asleep' as const, roleId: undefined, stillActive: true },
    ])('starts on a computer that sleeps behind the open launcher only when $wake', async ({ wakeState, roleId, unread, stillActive }) => {
        const scope = { serverId, accountId: 'account_1' };
        const activeAt = Date.now();
        const report = (active: boolean, at: number) => getStorage().getState().applyMachineActivityUpdates(
            [{ id: 'machine_1', active, activeAt: at }], { sourceServerId: serverId, sourceAccountId: scope.accountId });
        getStorage().setState((state) => ({ sessions: { session_1: { ...state.sessions.session_1!, active: stillActive === true,
            metadata: { ...state.sessions.session_1!.metadata!, claudeSessionId: 'native-session-1' } } } }));
        const opened = vi.fn();
        const fallAsleep = async () => {
            await publishMachineInventoryForTest(scope, [createMachineFixture({ id: 'machine_1', activeAt, presenceProtocolVersion: 1, storageMode: 'plain',
                managedInputRuntime: { nativeReady: false, wakeState, state: 'asleep', newSessionWake: { kind: 'available' } } })]);
            await act(async () => report(false, activeAt + 1));
        };
        if (unread) {
            capabilitiesFailure = true;
            await fallAsleep();
        }
        await mount({ onRunStarted: opened });
        await waitFor(() => expect(screen.findByTestId('execution-run-start-blocked'), screen.getTextContent()).toBeNull());
        if (roleId) await chooseRole(roleId);
        if (!unread) await fallAsleep();
        const baseTransport = transport.call.getMockImplementation()!;
        const resumes: unknown[] = [];
        transport.call.mockImplementation(async (request) => {
            if (request.method === RPC_METHODS.SPAWN_HAPPY_SESSION || request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) {
                resumes.push(request.payload);
                report(true, activeAt + 2);
                capabilitiesFailure = false;
            }
            // A sleeping computer answers no question about what it supports.
            if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE && resumes.length === 0) {
                throw Object.assign(new Error('RPC method not available'), { rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
            }
            return baseTransport(request);
        });
        if (wakeState === null) {
            await waitFor(() => expect(screen.getTextContent()).toContain(t('managedPower.asleep')));
            expect(composer().isSendDisabled).toBe(true);
            return;
        }
        await send();
        await waitFor(() => expect(opened, screen.getTextContent()).toHaveBeenCalledWith('run_1', undefined, { title: 'Inspect this' }));
        expect(resumes).toHaveLength(1);
        expect(emittedStarts).toHaveLength(1);
        expect(home.requests.filter(({ method, path }) => method === 'POST' && path === runPendingPath))
            .toEqual([expect.objectContaining({ body: expect.objectContaining({
                targetMachineId: 'machine_1',
                content: expect.objectContaining({ t: 'plain', v: expect.objectContaining({
                    role: 'user', content: { type: 'text', text: 'Inspect this' },
                }) }),
            }) })]);
        expect(outbound).toEqual([]);
        if (roleId) expect(emittedStarts[0]).toMatchObject({ roleId });
    });
    it('says in words that the chosen computer did not answer what it supports, and keeps the draft', async () => {
        await mount();
        await waitFor(() => expect(screen.findByTestId('execution-run-start-blocked'), screen.getTextContent()).toBeNull());
        await chooseRole('scout');
        const baseTransport = transport.call.getMockImplementation()!;
        transport.call.mockImplementation(async (request) => {
            if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) {
                throw Object.assign(new Error('RPC method not available'), { rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
            }
            return baseTransport(request);
        });
        await send();
        expect(emittedStarts).toHaveLength(0);
        expect(screen.getTextContent()).toContain(t('session.startFailure.cause.execution_run_target_unavailable'));
        expect(input().props.value).toBe('Inspect this');
    });
    // What the Home answers when the Session has no host, or its host lacks the method.
    it.each([
        { error: 'RPC target unavailable', errorCode: 'target_unavailable', effectAttempted: false as const },
        { error: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE },
    ])('says the conversation did not start when the Home answers $errorCode, and keeps the draft ready to send again', async (refusal) => {
        startResults.push(new HomeRpcRefusal(refusal), started());
        const opened = vi.fn();
        await mount({ onRunStarted: opened });
        await send();
        expect(emittedStarts).toHaveLength(1);
        expect(screen.root.findByType(SurfaceStateCard).props.diagnosticCode).toBe(refusal.errorCode);
        expect(screen.findByTestId('execution-run-conversation-start-another')).toBeNull();
        expect(input().props.value).toBe('Inspect this');
        await send();
        await waitFor(() => expect(opened).toHaveBeenCalledWith('run_1', undefined, { title: 'Inspect this' }));
    });
    it('shows the reason the host gives when it refuses the start', async () => {
        // dispatchExecutionRunRpcAction answers a refused start input in this shape.
        startResults.push({ ok: false, errorCode: 'execution_run_invalid_action_input', error: 'Delegate and plan runs require non-empty instructions',
            details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' }, issues: [{ code: 'custom', path: ['instructions'] }] } });
        await mount();
        await send();
        expect(screen.root.findByType(SurfaceStateCard).props.reason)
            .toBe('Delegate and plan runs require non-empty instructions');
        expect(input().props.value).toBe('Inspect this');
    });
    it('names the Role that stayed behind when another person’s computer refuses the task', async () => {
        const roleLeftOut = { roleId: 'own-guide', name: 'Own Guide', reason: 'library_document' as const };
        startResults.push({ ...createRoleLeftOutFailureV1(roleLeftOut), details: withExecutionRunStartFailureDetails({ roleLeftOut }, 'noRunCreated') });
        await mount({ intent: 'delegate' });
        await reviewers(['claude']);
        await send();
        expect(emittedStarts).toHaveLength(1);
        expect(screen.root.findByType(SurfaceStateCard).props.reason)
            .toBe(t('workflows.problem.roleLeftOut.library_document', { role: 'Own Guide' }));
        expect(input().props.value).toBe('Inspect this');
    });
    it('rejoins exactly one correlated Run after an uncertain start without starting another', async () => {
        startResults.push(uncertain());
        await mount();
        const baseTransport = transport.call.getMockImplementation()!;
        transport.call.mockImplementation(async (request) => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_LIST
            ? { runs: [run('run_found', emittedStarts[0]?.launchOrigin)] }
            : baseTransport(request));
        await send();
        expect(emittedStarts).toHaveLength(1);
        await waitFor(() => expect(admittedRunId()).toBe('run_found'));
    });
    it.each([false, true])('lets a shared editor retry a known start refusal (reopen: %s)', async (reopen) => {
        getStorage().setState(state => ({ sessions: { session_1: createSessionFixture({
            ...state.sessions.session_1!, access: createSessionAccessFixture('edit'),
        }) } }));
        startResults.push(noRun(), started());
        await mount();
        await send();
        expect(emittedStarts).toHaveLength(1);
        expect(outbound).toEqual([]);
        if (reopen) {
            await screen.unmount();
            await mount();
        }
        expect(input().props.value).toBe('Inspect this');
        await act(async () => { await sendButton().props.onPress(); });
        await waitFor(() => expect(outbound).toHaveLength(1));
        expect(emittedStarts).toHaveLength(2);
        expect(emittedStarts[1]?.launchOrigin).toEqual(emittedStarts[0]?.launchOrigin);
        expect(outbound[0]?.input).toMatchObject({
            message: 'Inspect this', recipient: { kind: 'execution_run', runId: 'run_1' },
        });
    });
    it('rejoins a shared Run whose start answer was lost before the launcher closed', async () => {
        getStorage().setState(state => ({ sessions: { session_1: createSessionFixture({
            ...state.sessions.session_1!, access: createSessionAccessFixture('edit'),
        }) } }));
        startResults.push(uncertain(), started('duplicate_run'));
        await mount();
        const localId = composer().initialLocalId;
        await send();
        expect(emittedStarts).toHaveLength(1);
        expect(outbound).toEqual([]);
        await screen.unmount();

        listedRuns = [run('run_1', emittedStarts[0]?.launchOrigin)];
        const opened = vi.fn();
        await mount({ onRunStarted: opened });
        expect(input().props.value).toBe('Inspect this');
        await waitFor(() => expect(composer().isSendDisabled).toBe(false));
        await act(async () => { await sendButton().props.onPress(); });
        await waitFor(() => expect(opened).toHaveBeenCalledWith('run_1', undefined, { title: 'Inspect this' }));
        expect(emittedStarts).toHaveLength(1);
        expect(outbound.map(({ input }) => input)).toEqual([expect.objectContaining({
            localId, message: 'Inspect this', recipient: { kind: 'execution_run', runId: 'run_1' },
        })]);
    });
    it('does not guess when correlation has zero matches and leaves authored text intact', async () => {
        startResults.push(uncertain());
        await mount();
        const inputId = composer().initialLocalId;
        await send();
        expect(emittedStarts).toHaveLength(1);
        expect(outbound).toEqual([]);
        expect(input().props.value).toBe('Inspect this');
        expect(composer().initialLocalId).toBe(inputId);
        expect(composer().disabled).toBe(true);
        expect(screen.findByTestId('execution-run-conversation-error')?.props.children)
            .toBe(t('sessionDrafts.executionRunStart.unresolved'));
        expect(screen.findByTestId('execution-run-conversation-start-another')).not.toBeNull();
        // The draft says it once, inline, beside its recovery action; no second blocking message.
        expect(modal.alert).not.toHaveBeenCalled();
        const listRequests = transport.call.mock.calls.filter(([request]) => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_LIST);
        expect(listRequests.length).toBeGreaterThan(0);
        for (const [request] of listRequests) expect(request).toMatchObject({ sessionId: 'session_1', serverId, payload: {} });
    });
    it('offers no second Start while reconciliation is pending', async () => {
        startResults.push(uncertain());
        let resolveList!: (result: unknown) => void;
        listResult = new Promise((resolve) => { resolveList = resolve; });
        await mount();
        await send('Inspect this', false);
        expect(composer().disabled).toBe(true);
        const inputId = composer().initialLocalId;
        expect(screen.findByTestId('execution-run-conversation-start-another')).toBeNull();
        expect(emittedStarts).toHaveLength(1);
        await act(async () => resolveList({ runs: [] }));
        await settle();
        await waitFor(() => expect(screen.findByTestId('execution-run-conversation-start-another')).not.toBeNull());
        expect(composer().disabled).toBe(true);
        expect(composer().initialLocalId).toBe(inputId);
        expect(input().props.value).toBe('Inspect this');
        expect(emittedStarts).toHaveLength(1);
        expect(outbound).toEqual([]);
    });
    it('uses fresh correlation and input identities only after explicit Start another', async () => {
        startResults.push(uncertain(), started('run_new'));
        await mount();
        const initialInputId = composer().initialLocalId;
        await send();
        expect(composer().initialLocalId).toBe(initialInputId);
        expect(input().props.value).toBe('Inspect this');
        expect(emittedStarts).toHaveLength(1);
        await screen.pressByTestIdAsync('execution-run-conversation-start-another');
        await settle();
        const nextInputId = composer().initialLocalId;
        expect(nextInputId).not.toBe(initialInputId);
        expect(input().props.value).toBe('Inspect this');
        expect(emittedStarts).toHaveLength(1);
        expect(outbound).toEqual([]);
        await send();
        expect(record(emittedStarts[0]?.launchOrigin).draftCorrelationId).not.toBe(record(emittedStarts[1]?.launchOrigin).draftCorrelationId);
        expect(admitted().localId).toBe(nextInputId);
    });
    it('preserves selected Agent and correlation across a known no-run retry', async () => {
        startResults.push(noRun(), started());
        await mount();
        await showAgentChoices();
        const codex = agentRows().find((option) => option.id.includes('codex'))!;
        await selectEngine(codex.id);
        await send();
        expect(selectedAgentIds()[0]).toBe(codex.id);
        await send();
        const selected = canonicalTargetKey(codex.id);
        expect(emittedStarts.map(startedTargetKey)).toEqual([selected, selected]);
        expect(emittedStarts[0]?.launchOrigin).toEqual(emittedStarts[1]?.launchOrigin);
    });
    it('asks for the Agent default when it cannot follow the session, keeps the draft, then starts fresh with that choice', async () => {
        startResults.push(childChoiceRefusal(), started());
        const opened = vi.fn();
        await mount({ onRunStarted: opened });
        await send();
        expect(screen.findByTestId('execution-run-child-choice')).not.toBeNull();
        expect(modal.alert).not.toHaveBeenCalled();
        expect(outbound).toEqual([]);
        await screen.pressByTestIdAsync('execution-run-child-choice.default');
        await waitFor(() => expect(opened).toHaveBeenCalledWith('run_1', undefined, { title: 'Inspect this' }));
        expect(emittedStarts).toHaveLength(2);
        expect(emittedStarts[1]).toMatchObject({ childSelection: 'agentDefault' });
        expect(emittedStarts[1]).not.toHaveProperty('modelSelection');
        expect(emittedStarts[1]?.launchOrigin).toEqual(emittedStarts[0]?.launchOrigin);
        expect(outboundText()).toContain('Inspect this');
        expect(screen.findByTestId('execution-run-child-choice')).toBeNull();
    });
    it('says the session model by its catalog title in the chooser, never its raw id', async () => {
        startResults.push(childChoiceRefusal('agent:codex', { agentTargetKey: 'agent:claude', providerConnectionId: null, modelId: 'claude-haiku-4-5' }));
        await mount();
        await send();
        expect(screen.findByTestId('execution-run-child-choice')).not.toBeNull();
        const parent = screen.getTextContent().match(/childChoice\.incompatible\(agent=[^,]*,parent=([^)]*)\)/)?.[1] ?? '';
        expect(parent).toContain('Haiku 4.5');
        expect(parent).not.toContain('claude-haiku-4-5');
    });
    it('starts with the exact model picked in the chooser, and Cancel starts nothing', async () => {
        await mount();
        // The chooser asks about the Agent the start targeted, and the model it returns must belong to that Agent.
        const agent = canonicalTargetKey(selectedAgentIds()[0]!);
        startResults.push(childChoiceRefusal(agent), childChoiceRefusal(agent), started());
        await send();
        await screen.pressByTestIdAsync('execution-run-child-choice-learn-more');
        expect(screen.findByTestId('execution-run-child-choice')).toBeNull();
        expect(emittedStarts).toHaveLength(1);
        await send();
        await screen.pressByTestIdAsync('execution-run-child-choice.model');
        const select = modal.show.mock.calls.at(-1)?.[0]?.props?.onSelect;
        if (typeof select !== 'function') throw new Error('Expected a model picker selection handler');
        const ref = { agentTargetKey: agent, providerConnectionId: null, modelId: 'gpt-6.1-luna' };
        await act(async () => select(ref));
        await waitFor(() => expect(emittedStarts).toHaveLength(3));
        expect(emittedStarts[2]).toMatchObject({ modelSelection: ref });
        expect(emittedStarts[2]).not.toHaveProperty('childSelection');
    });
    it.each(['plan', 'delegate'] as const)('offers a %s launch the child choice, keeps the draft, then starts one fresh Run with the Agent default', async (intent) => {
        startResults.push(childChoiceRefusal(), started());
        const opened = vi.fn();
        await mount({ intent, onRunStarted: opened });
        await send();
        expect(screen.findByTestId('execution-run-child-choice')).not.toBeNull();
        expect(screen.findByTestId('execution-run-conversation-error')).toBeNull();
        expect(opened).not.toHaveBeenCalled();
        expect(input().props.value).toBe('Inspect this');
        await screen.pressByTestIdAsync('execution-run-child-choice.default');
        await waitFor(() => expect(opened).toHaveBeenCalledWith('run_1', undefined, { title: 'Inspect this' }));
        expect(emittedStarts).toHaveLength(2);
        expect(emittedStarts[1]).toMatchObject({ intent, instructions: 'Inspect this', childSelection: 'agentDefault' });
        expect(screen.findByTestId('execution-run-child-choice')).toBeNull();
    });
    describe('choosing a model for this Run from the route chip', () => {
        function mountWithModelDialog() {
            return mount({}, content => <ModalProvider>{content}</ModalProvider>);
        }
        async function mountTeamParent(browserShape = false) {
            teamModelsEnabled = true;
            getStorage().setState(state => ({ sessions: { ...state.sessions, session_1: { ...state.sessions.session_1!, metadata: {
                ...state.sessions.session_1!.metadata!, flavor: 'codex',
                sessionAppliedModelV1: { v: 1, provider: 'codex', modelId: 'gpt-5.5', updatedAt: 1 },
                ...(browserShape ? { connectedServices: undefined, sessionModelsV1: {
                    v: 1 as const, agentId: 'codex', updatedAt: 2, currentModelId: teamModel.modelId,
                    availableModels: [{ id: teamModel.modelId, name: teamModel.modelId }], activeSelectionV1: {
                        v: 2 as const, source: 'runtime_apply' as const, runner: { pid: 42, processStartTimeMs: 1 },
                        selection: { agentTargetKey: teamModel.agentTargetKey, providerConnectionId: null, modelId: teamModel.modelId },
                        teamCredentialModel: { ...teamModel, expectedResourceRevision: 0 },
                    },
                } } : { connectedServices: ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
                    source: 'team_resource', resourceId: teamModel.resourceId, deliveryMode: 'brokered',
                } } }) }),
            } } } }));
            await mountWithModelDialog();
        }
        it('names the inherited Team resource and Team on the Run draft', async () => {
            await mountTeamParent();
            await waitFor(() => expect(screen.getTextContent()).toContain('Shared coding pool'));
            expect(screen.getTextContent()).toContain('Engineering');
        });
        it.each([1440, 390])('names the browser parent applied Team route without a Connected Service binding at width %s', async (width) => {
            windowState.width = width;
            try {
                await mountTeamParent(true);
                await waitFor(() => expect(screen.getTextContent()).toContain('Shared coding pool'));
                expect(screen.getTextContent()).toContain('Engineering');
                const route = await renderChip('execution-run-start-route');
                const label = route.findByTestId('execution-run-start-route-chip')?.props.accessibilityLabel;
                expect(label).toContain('Shared coding pool');
                expect(label).toContain('Engineering');
                expect(label).toContain(teamModel.modelId);
                expect(label).not.toContain(t('connectedServices.authChip.nativeLabel'));
                if (width === 390) {
                    expect(screen.findByTestId('execution-run-start-foot')?.props.children).toContain('Shared coding pool');
                } else {
                    expect(route.getTextContent()).toContain('Shared coding pool');
                    expect(screen.findByTestId('execution-run-start-foot')?.props.children)
                        .toBe(`${t('agentInput.permissionMode.title')} · ${t('agentInput.permissionMode.safeYolo')} · ${t('agentStart.startsWhenYouSend', { count: 1 })}`);
                }
                await send();
                expect(emittedStarts).toHaveLength(1);
                expect(emittedStarts[0]).not.toHaveProperty('teamCredentialModel');
                expect(emittedStarts[0]).not.toHaveProperty('modelSelection');
                expect(emittedStarts[0]).not.toHaveProperty('modelId');
                expect(emittedStarts[0]).not.toHaveProperty('connectedServices');
            } finally {
                windowState.width = 1024;
            }
        });
        it.each(['Agent chip', 'route chip'] as const)('offers the Team model through the %s shared picker', async entry => {
            await mountTeamParent();
            if (entry === 'Agent chip') {
                await screen.pressByTestIdAsync(`contextual-start-change:${selectedAgentIds()[0]}`);
            } else {
                await chooseModelRow();
            }
            const id = `model-picker-overlay-option:${sessionModelSelectionKey(teamModel)}`;
            await waitFor(() => expect(screen.findByTestId(id)).not.toBeNull());
            await waitFor(() => expect(screen.findByTestId(id)?.props.disabled).not.toBe(true));
            expect(screen.getTextContent()).toContain('Broker source GPT-5.5');
            expect(screen.getTextContent()).toContain('Shared coding pool');
            expect(screen.getTextContent()).toContain('Engineering');
        });
        it.each([
            { policy: 'personal_allowed' as const, consent: undefined },
            { policy: 'team_visibility_required' as const, consent: { v: 1, sessionId: 'session_1', teamId: teamModel.teamId,
                resourceId: teamModel.resourceId, expectedResourceRevision: teamModel.expectedResourceRevision } },
        ])('starts a refused Run on the Team model picked in the chooser ($policy)', async ({ policy, consent }) => {
            teamSessionUsePolicy = policy;
            try {
                teamModelsEnabled = true;
                await mountWithModelDialog();
                await showAgentChoices();
                await selectEngine(agentRows().find((option) => option.id.includes('codex'))!.id);
                startResults.push(childChoiceRefusal(teamModel.agentTargetKey), started());
                await send();
                await screen.pressByTestIdAsync('execution-run-child-choice.model');
                const id = `model-picker-overlay-option:${sessionModelSelectionKey(teamModel)}`;
                await waitFor(() => expect(screen.findByTestId(id)).not.toBeNull());
                await waitFor(() => expect(screen.findByTestId(id)?.props.disabled).not.toBe(true));
                await screen.pressByTestIdAsync(id);
                await waitFor(() => expect(emittedStarts).toHaveLength(2));
                expect(emittedStarts[1]).toMatchObject({ teamCredentialModel: teamModel });
                expect(emittedStarts[1]?.teamCredentialSessionBindingConsent).toEqual(consent);
                expect(emittedStarts[1]).not.toHaveProperty('modelSelection');
                expect(screen.findByTestId(id)).toBeNull();
                expect(outboundText()).toContain('Inspect this');
            } finally {
                teamSessionUsePolicy = 'personal_allowed';
            }
        });
        it('renders the selected Agent model detail in the shared Who and submits its exact choice', async () => {
            await mount();
            await showAgentChoices();
            const codex = agentRows().find((option) => option.id.includes('codex'))!;
            await selectEngine(codex.id);
            await screen.pressByTestIdAsync(`contextual-start-change:${codex.id}`);
            const picker = screen;
            const ref = { agentTargetKey: canonicalTargetKey(codex.id), providerConnectionId: null, modelId: 'gpt-6.1-luna' };
            const modelId = `model-picker-overlay-option:${JSON.stringify([ref.agentTargetKey, null, ref.modelId])}`;
            await waitFor(() => expect(picker.findByTestId(modelId)).not.toBeNull());
            await picker.pressByTestIdAsync(modelId);
            await send();
            expect(emittedStarts[0]).toMatchObject({ modelSelection: ref });
            expect(startedTargetKey(emittedStarts[0]!)).toBe(ref.agentTargetKey);
        });
        async function chooseModelRow() {
            const content = await renderChipContent('execution-run-start-route');
            await content.pressByTestIdAsync('execution-run-route-choice.choose');
            await content.pressByTestIdAsync('execution-run-route-choice.model');
            const config = modal.show.mock.calls.at(-1)?.[0];
            const select = config?.props?.onSelect;
            if (typeof select !== 'function') throw new Error('Expected a model picker selection handler');
            return select;
        }
        const claude = () => canonicalTargetKey('claude');
        it('opens the real native model rows from Choose for this run and submits the tapped exact choice', async () => {
            await mountWithModelDialog();
            await showAgentChoices();
            const codex = agentRows().find((option) => option.id.includes('codex'))!;
            await selectEngine(codex.id);
            await chooseModelRow();
            const selected = { agentTargetKey: canonicalTargetKey(codex.id), providerConnectionId: null, modelId: 'gpt-6.1-luna' };
            const modelOptionId = `model-picker-overlay-option:${sessionModelSelectionKey(selected)}`;
            await waitFor(() => expect(screen.findByTestId(modelOptionId)).not.toBeNull());
            await screen.pressByTestIdAsync(modelOptionId);
            await send();
            expect(emittedStarts[0]).toMatchObject({ modelSelection: selected });
            expect(startedTargetKey(emittedStarts[0]!)).toBe(canonicalTargetKey(codex.id));
        });
        it.each(['Agent chip', 'route chip'] as const)('submits Automatic after an exact native Run model from the %s without changing accounts', async entry => {
            await mountWithModelDialog();
            await showAgentChoices();
            const codex = agentRows().find(option => option.id.includes('codex'))!;
            await selectEngine(codex.id);
            const openPicker = entry === 'Agent chip'
                ? () => screen.pressByTestIdAsync(`contextual-start-change:${codex.id}`)
                : chooseModelRow;
            const agentTargetKey = canonicalTargetKey(codex.id);
            const exact = { agentTargetKey, providerConnectionId: null, modelId: 'gpt-6.1-luna' };
            const automatic = { ...exact, modelId: 'default' };
            const choose = async (ref: typeof exact) => {
                const id = `model-picker-overlay-option:${sessionModelSelectionKey(ref)}`;
                if (!screen.findByTestId(id)) await openPicker();
                await waitFor(() => expect(screen.findByTestId(id)).not.toBeNull());
                await screen.pressByTestIdAsync(id);
            };
            await choose(exact);
            await choose(automatic);
            await send();
            expect(emittedStarts).toHaveLength(1);
            expect(emittedStarts[0]).toMatchObject({ modelSelection: automatic });
            expect(emittedStarts[0]).not.toHaveProperty('childSelection');
            expect(emittedStarts[0]).not.toHaveProperty('connectedServices');
            expect(startedTargetKey(emittedStarts[0]!)).toBe(agentTargetKey);
        });
        it('restores unsent text and an explicit Agent/model after repository reload without changing the parent draft', async () => {
            writeExistingSessionDraft({ scope: { serverId, accountId: 'account_1' }, sessionId: 'session_1', patch: { text: 'Parent draft' } });
            await mountWithModelDialog();
            await showAgentChoices();
            const codex = agentRows().find((option) => option.id.includes('codex'))!;
            const defaultTarget = selectedAgentIds()[0];
            await selectEngine(codex.id);
            await chooseModelRow();
            const selected = { agentTargetKey: canonicalTargetKey(codex.id), providerConnectionId: null, modelId: 'gpt-6.1-luna' };
            const modelOptionId = `model-picker-overlay-option:${sessionModelSelectionKey(selected)}`;
            await waitFor(() => expect(screen.findByTestId(modelOptionId)).not.toBeNull());
            await screen.pressByTestIdAsync(modelOptionId);
            await type('Keep this unsent Run');
            const localId = composer().initialLocalId;
            await screen.unmount();
            resetSessionDraftRepositoryForTests();
            await ensureSessionDraftRepositoryHydrated({ serverId, accountId: 'account_1' });
            await mount();
            expect(input().props.value).toBe('Keep this unsent Run');
            expect(selectedAgentIds()[0]).toBe(codex.id);
            expect(agentRows().find(option => option.id === selectedAgentIds()[0])?.label).toBe(codex.label);
            expect(screen.getTextContent()).toContain('6.1 Luna');
            expect(screen.getTextContent()).not.toContain(t('agentInput.model.useCliSettings'));
            expect(composer().initialLocalId).toBe(localId);
            await send('Keep this unsent Run');
            expect(emittedStarts[0]).toMatchObject({ modelSelection: selected });
            const parentDraft = getSessionDraftSnapshot({ serverId, accountId: 'account_1' }, { kind: 'session', sessionId: 'session_1' });
            expect(getSessionDraftDocumentField(parentDraft?.document ?? null, { kind: 'composer', field: 'text' })?.value).toBe('Parent draft');
            await screen.unmount();
            resetSessionDraftRepositoryForTests();
            await ensureSessionDraftRepositoryHydrated({ serverId, accountId: 'account_1' });
            await mount();
            expect(input().props.value).toBe('');
            expect(selectedAgentIds()[0]).toBe(defaultTarget);
        });
        it('starts on the exact source and model picked, telling same-name models of two sources apart', async () => {
            await mount();
            const picker = await chooseModelRow();
            const first = { agentTargetKey: claude(), providerConnectionId: 'pc_a', modelId: 'same-name' };
            const second = { agentTargetKey: claude(), providerConnectionId: 'pc_b', modelId: 'same-name' };
            await act(async () => picker(first));
            await act(async () => picker(second));
            await send();
            expect(emittedStarts[0]).toMatchObject({ modelSelection: second });
            expect(emittedStarts[0]).not.toHaveProperty('modelId');
        });
        it('starts on a native model without a source', async () => {
            await mount();
            const picker = await chooseModelRow();
            const native = { agentTargetKey: claude(), providerConnectionId: null, modelId: 'claude-native' };
            await act(async () => picker(native));
            await send();
            expect(emittedStarts[0]).toMatchObject({ modelSelection: native, connectedServices: null });
        });
        it.each(['plan', 'delegate'] as const)('shows the saved connected-account model in the %s route and picker', async (intent) => {
            const modelSelection = {
                source: 'connected_account' as const,
                purpose: { consumer: { pluginId: 'happier.agent.claude', localId: 'claude' }, purpose: 'model' },
                endpointTemplateId: 'api',
                agentTargetKey: claude(),
                modelId: 'glm-4.7-organization',
            };
            const { ExactModelChoicePicker } = await import('@/components/sessions/modelPicker/useExactModelChoice');
            await mount({ intent });
            await showAgentChoices();
            const agent = agentRows().find(option => option.testID === 'contextual-start-agent:claude')!;
            await screen.pressByTestIdAsync(`contextual-start-change:${agent.id}`);
            await waitFor(() => expect(screen.findAllByType(ExactModelChoicePicker)).toHaveLength(1));
            await act(async () => screen.findAllByType(ExactModelChoicePicker)[0]!.props.onSelect(modelSelection));
            const storedSelection = () => {
                const state = getSessionDraftSnapshot({ serverId, accountId: 'account_1' }, { kind: 'session', sessionId: 'session_1' });
                const selection = getSessionDraftDocumentField(state?.document ?? null,
                    executionRunLauncherDraftFieldPath(composer().launcherDraftKey!, 'selection'))?.value;
                return record(record(selection).actionInput).modelSelection;
            };
            await waitFor(() => expect(storedSelection()).toEqual(modelSelection));
            await screen.unmount();
            await mount({ intent });
            const content = await renderChipContent('execution-run-start-route');
            await content.pressByTestIdAsync('execution-run-route-choice.choose');
            expect(content.getTextContent()).toContain(modelSelection.modelId);
            await content.pressByTestIdAsync('execution-run-route-choice.model');
            expect(modal.show.mock.calls.at(-1)?.[0]?.props?.selected).toEqual(modelSelection);
        });

        it('on a phone says what the Run follows beside when it starts, so a scrolled-away chip never hides it', async () => {
            windowState.width = 390;
            try {
                await mount();
                const foot = () => screen.findByTestId('execution-run-start-foot')?.props.children as string;
                expect(foot()).toContain(t('runPage.menu.selectionInherited'));
                const picker = await chooseModelRow();
                await act(async () => picker({ agentTargetKey: claude(), providerConnectionId: 'pc_a', modelId: 'm' }));
                expect(foot()).not.toContain(t('runPage.menu.selectionInherited'));
            } finally {
                windowState.width = 1024;
            }
        });
        it('on a wide window keeps the route in its labelled chip and says it once', async () => {
            await mount();
            expect(screen.findByTestId('execution-run-start-foot')?.props.children)
                .toBe(`${t('agentInput.permissionMode.title')} · ${t('agentInput.permissionMode.safeYolo')} · ${t('agentStart.startsWhenYouSend', { count: 1 })}`);
        });
        it('starts the conversation following the Session’s Z.AI GLM-4.7 route', async () => {
            const { MetadataSchema } = await import('@happier-dev/session-core/state');
            const selection = { agentTargetKey: claude(), providerConnectionId: 'guest-zai', modelId: 'glm-4.7' };
            getStorage().setState(state => ({ sessions: { ...state.sessions, session_1: { ...state.sessions.session_1!, metadata: MetadataSchema.parse({
                ...state.sessions.session_1!.metadata!,
                modelSelectionIntentV1: { v: 1, updatedAt: 1, selection },
                sessionModelsV1: { v: 1, agentId: 'claude', updatedAt: 2, currentModelId: selection.modelId,
                    availableModels: [{ id: selection.modelId, name: 'GLM-4.7' }],
                    activeSelectionV1: { v: 1, source: 'runtime_apply', runner: { pid: 42, processStartTimeMs: 1 }, selection },
                },
            }) } } }));
            const opened = vi.fn();
            await mount({ onRunStarted: opened });
            await waitFor(() => expect(screen.getTextContent()).toContain('GLM-4.7'));
            await send();
            await waitFor(() => expect(emittedStarts, JSON.stringify({
                visible: screen.getTextContent(),
                codes: screen.findAllByType(SurfaceStateCard).map(card => card.props.diagnosticCode),
                rpc: transport.call.mock.calls.map(([request]) => request.method),
                http: home.requests.map(request => request.path),
            })).toHaveLength(1));
            expect(emittedStarts[0]).not.toHaveProperty('modelSelection');
            await waitFor(() => expect(opened).toHaveBeenCalledWith('run_1', undefined, { title: 'Inspect this' }));
        });
        it('keeps the conversation draft and displays the Home refusal for a personal Provider model', async () => {
            const model = { agentTargetKey: claude(), providerConnectionId: 'guest-zai', modelId: 'glm-4.7' };
            setSettings({ agentInputEnterToSend: true, agentInputEnterToSendNative: true });
            startResults.push(new HomeRpcRefusal({
                error: 'RPC target unavailable', errorCode: 'target_unavailable', effectAttempted: false,
            }), started());
            const opened = vi.fn();
            await mount({ onRunStarted: opened });
            const picker = await chooseModelRow();
            await act(async () => picker(model));
            await send();
            expect(emittedStarts[0]).toMatchObject({ modelSelection: model });
            expect(input().props.value).toBe('Inspect this');
            expect(screen.root.findByType(SurfaceStateCard).props.diagnosticCode).toBe('target_unavailable');
            await act(async () => { input().props.onKeyPress({ key: 'Enter' }); });
            await waitFor(() => expect(opened).toHaveBeenCalledWith('run_1', undefined, { title: 'Inspect this' }));
        });
        it('shows a conversation start refusal when saved model choices conflict', async () => {
            const model = { agentTargetKey: claude(), providerConnectionId: 'guest-zai', modelId: 'glm-4.7' };
            await mount({ initialActionInput: { modelSelection: model, modelId: 'claude-native' } });
            await send();
            expect(emittedStarts).toHaveLength(0);
            expect(input().props.value).toBe('Inspect this');
            expect(screen.getTextContent()).toContain(t('common.unavailable'));
            const picker = await chooseModelRow();
            await act(async () => picker(model));
            await send();
            expect(emittedStarts[0]).toMatchObject({ modelSelection: model });
            expect(outbound).toHaveLength(1);
        });
        it('returns to following the session when Inherit is chosen again', async () => {
            await mount();
            const picker = await chooseModelRow();
            await act(async () => picker({ agentTargetKey: claude(), providerConnectionId: 'pc_a', modelId: 'm' }));
            const content = await renderChipContent('execution-run-start-route');
            await content.pressByTestIdAsync('execution-run-route-choice.inherit');
            await send();
            expect(emittedStarts[0]).not.toHaveProperty('modelSelection');
            expect(emittedStarts[0]).not.toHaveProperty('modelId');
        });
        it('carries the exact choice into a bounded launch', async () => {
            await mount({ intent: 'delegate' });
            const picker = await chooseModelRow();
            const ref = { agentTargetKey: claude(), providerConnectionId: 'pc_a', modelId: 'same-name' };
            await act(async () => picker(ref));
            await send();
            expect(emittedStarts[0]).toMatchObject({ intent: 'delegate', modelSelection: ref });
        });
    });
    it('does not guess when correlation has multiple matches', async () => {
        startResults.push(uncertain());
        await mount();
        const baseTransport = transport.call.getMockImplementation()!;
        transport.call.mockImplementation(async (request) => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_LIST
            ? { runs: [run('run_a', emittedStarts[0]?.launchOrigin), run('run_b', emittedStarts[0]?.launchOrigin)] }
            : baseTransport(request));
        await send();
        expect(emittedStarts).toHaveLength(1);
        expect(outbound).toEqual([]);
        expect(input().props.value).toBe('Inspect this');
        expect(composer().disabled).toBe(true);
        expect(screen.findByTestId('execution-run-conversation-error')?.props.children)
            .toBe(t('sessionDrafts.executionRunStart.unresolved'));
    });
    it('retains the materialized Run and exact draft when HTTP admission refuses custody', async () => {
        admissionFailure = true;
        const opened = vi.fn();
        await mount({ onRunStarted: opened });
        const inputId = composer().initialLocalId;
        await send();
        await waitFor(() => expect(opened).toHaveBeenCalledWith('run_1', { retryInputLocalId: inputId, inputFailure: expect.objectContaining({ errorCode: 'session_input_unauthorized' }) }, { title: 'Inspect this' }));
        expect(draft()?.document.composer.text.value).toBe('Inspect this');
    });
    it('keeps the quote with the question for the retry when the Run exists but its first message was refused', async () => {
        admissionFailure = true;
        const opened = vi.fn();
        await mount({ onRunStarted: opened, initialText: 'Selected discussion messages',
            launchOrigin: { kind: 'discussion', serverId: 'server-a', discussionId: 'discussion_1', messageIds: ['message_1'], draftCorrelationId: 'selection_1' } });
        await send('Why did this fail?');
        await waitFor(() => expect(opened).toHaveBeenCalledWith('run_1', { retryInputLocalId: expect.any(String), inputFailure: expect.objectContaining({ errorCode: 'session_input_unauthorized' }) }, expect.anything()));
        expect(emittedStarts).toHaveLength(1);
        expect(draft()?.document.composer.text.value).toBe('Selected discussion messages\n\nWhy did this fail?');
    });
    it.each([false, true])('lets a shared editor retry the Run’s refused first message (reopen: %s)', async (reopen) => {
        getStorage().setState(state => ({ sessions: { session_1: createSessionFixture({
            ...state.sessions.session_1!, access: createSessionAccessFixture('edit'),
        }) } }));
        admissionFailure = true;
        const baseTransport = transport.call.getMockImplementation()!;
        transport.call.mockImplementation(async request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET
            ? { run: {
                ...run('run_1', emittedStarts[0]?.launchOrigin),
                lifecycle: { v: 1, state: 'current' },
                interaction: {
                    kind: 'retained_agent_session.v1',
                    capabilities: { open: ['create', 'resume'], delivery: ['newTurn', 'steer'], cancel: true },
                },
            } }
            : baseTransport(request));
        const { createDiscussionSelectionInteractiveExecutionRunDraftDetailsTab, createExecutionRunDetailsTab } = await import('./executionRunLauncherModel');
        const initial = createDiscussionSelectionInteractiveExecutionRunDraftDetailsTab({
            source: { kind: 'discussion', serverId, discussionId: 'discussion_1', messageIds: ['message_1'], draftCorrelationId: 'selection_1' },
            sessionId: 'session_1', initialText: 'Selected discussion messages',
        });
        const scope = { kind: 'project' as const, workspaceRefId: 'workspace_1', serverId,
            machineId: 'machine_1', rootPath: '/repo', activeRootPath: '/repo' };
        const renderers = sessionRunSurfaces.createSessionDetailsSurfaceRenderers({
            scopeId: 'session:session_1', sessionId: 'session_1', serverId, openFileTab: vi.fn(),
            getStartEditingFileHandler: () => vi.fn(), sessionScreenTestIdsEnabled: false, closeDetailsTab: vi.fn(),
        });
        function Host({ openedTab = initial }: { openedTab?: DetailsTab }) {
            const [tab, setTab] = React.useState<DetailsTabState>({ ...openedTab, isPinned: true, isPreview: false });
            const surfaceInput = { tab, scope, region: 'details' as const, active: true,
                descriptor: { surfaceId: 'session:session_1:details:run', resourceKey: tab.key, scope,
                    region: 'details' as const, status: 'available' as const },
                callbacks: { replaceTab: (_key: string, next: DetailsTab) => setTab(next as DetailsTabState) } };
            return <>{renderers.find(candidate => candidate.canRender(surfaceInput))?.render(surfaceInput)}</>;
        }

        screen = await renderScreen(<Host />);
        await send('Why did this fail?');
        const question = 'Selected discussion messages\n\nWhy did this fail?';
        await waitFor(() => expect(input().props.value).toBe(question));
        expect(screen.getTextContent()).toContain(t('session.pendingMessages.admissionRejected.unauthorized'));
        expect(emittedStarts).toHaveLength(1);
        expect(outbound).toHaveLength(1);

        admissionFailure = false;
        if (reopen) {
            await screen.unmount();
            screen = await renderScreen(<Host openedTab={createExecutionRunDetailsTab('run_1')} />);
            await waitFor(() => expect(input().props.value).toBe(question));
        }
        await waitFor(() => expect(composer().isSendDisabled).toBe(false));
        await act(async () => { await sendButton().props.onPress(); });
        await waitFor(() => expect(outbound).toHaveLength(2));
        expect(outbound[1]?.input).toMatchObject({ localId: outbound[0]?.input.localId, recipient: { kind: 'execution_run', runId: 'run_1' } });
        expect(outboundText()).toContain('Selected discussion messages');
        expect(outboundText()).toContain('Why did this fail?');
        expect(emittedStarts).toHaveLength(1);
        await waitFor(() => expect(screen.getTextContent()).not.toContain(t('session.pendingMessages.admissionRejected.unauthorized')));
    });
    it('does not start from an ambient same-id Session in another Home', async () => {
        getStorage().setState((state) => ({ sessions: { session_1: { ...state.sessions.session_1!, serverId: 'wrong_home' } } }));
        await mount();
        await type('Keep my draft');
        expect(composer().canSendMessages).toBe(false);
        expect(input().props.value).toBe('Keep my draft');
        expect(emittedStarts).toEqual([]);
    });
    it.each(['owner', 'edit'] as const)('uses the exact parent access capabilities when %s access is granted', async (level) => {
        getStorage().setState((state) => ({ sessions: { session_1: createSessionFixture({
            ...state.sessions.session_1!, access: createSessionAccessFixture('view'),
        }) } }));
        await mount();
        await type('Keep my draft across access changes');
        expect(composer().canSendMessages).toBe(false);
        await act(async () => { await sendButton().props.onPress(); });
        expect(emittedStarts).toEqual([]);
        expect(outbound).toEqual([]);
        await act(async () => getStorage().setState((state) => ({ sessions: { session_1: createSessionFixture({
            ...state.sessions.session_1!, access: createSessionAccessFixture(level),
        }) } })));
        await waitFor(() => expect(composer().canSendMessages).toBe(true));
        expect(input().props.value).toBe('Keep my draft across access changes');
        if (level === 'edit') {
            expect(screen.findHostByTestId('execution-run-session-selection')).not.toBeNull();
            expect(composer().extraActionChips).toEqual([]);
        }
        await send('Keep my draft across access changes');
        expect(emittedStarts).toHaveLength(1);
        if (level === 'edit') {
            const start = emittedStarts[0];
            expect(start).toMatchObject({ intent: 'delegate', launchOrigin: { kind: 'session', sessionId: 'session_1' } });
            for (const field of ['modelId', 'modelSelection', 'connectedServices', 'teamCredentialModel', 'permissionMode', 'profileId']) {
                expect(start).not.toHaveProperty(field);
            }
            expect(transport.call.mock.calls.some(([request]) => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_START)).toBe(true);
        }
        expect(outboundText()).toContain('Keep my draft across access changes');
    });
    it.each(['view', 'edit'] as const)('says who can start a Review to a colleague who cannot (%s access)', async level => {
        getStorage().setState((state) => ({ sessions: { session_1: createSessionFixture({
            ...state.sessions.session_1!, access: createSessionAccessFixture(level),
        }) } }));
        let footer: React.ReactNode = null;
        await mount({ intent: 'review', sheet: { onFooterChange: next => { footer = next; }, onCancel: vi.fn() } });
        const footerScreen = await renderScreen(<>{footer}</>);
        await vi.waitFor(async () => {
            await footerScreen.update(<>{footer}</>);
            expect(collectNodeText(footerScreen.findByTestId('review-start-footer-status')!).join(' ')).toContain(t('runPage.launcher.ownerOnly'));
        });
    });
    it('keeps the actual mounted composer and unsent content across Start another', async () => {
        startResults.push(uncertain());
        await mount();
        const owner = screen.root.findByType(Reflect.get(AgentInput, 'type'));
        await send();
        await screen.pressByTestIdAsync('execution-run-conversation-start-another');
        await settle();
        expect(screen.root.findByType(Reflect.get(AgentInput, 'type'))).toBe(owner);
        expect(input().props.value).toBe('Inspect this');
    });
    it('announces launch and reconciliation through the polite status owner', async () => {
        let resolveStart!: (result: unknown) => void;
        let resolveList!: (result: unknown) => void;
        startResults.push(new Promise((resolve) => { resolveStart = resolve; }));
        listResult = new Promise(resolve => { resolveList = resolve; });
        await mount();
        await send('Inspect this', false);
        expect(screen.findHostByTestId('execution-run-conversation-accessibility-status')?.props.accessibilityLiveRegion).toBe('polite');
        await act(async () => resolveStart(uncertain()));
        await waitFor(() => expect(screen.findByTestId('execution-run-conversation-phase')).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('sessionDrafts.executionRunStart.reconciling'));
        await act(async () => resolveList({ runs: [] }));
        await waitFor(() => expect(screen.findByTestId('execution-run-conversation-start-another')).not.toBeNull());
    });
    it('registers the actual composer focus target only when autofocus is requested', async () => {
        await mount({ autoFocusComposer: true });
        await waitFor(() => expect(platform.focus).toHaveBeenCalled());
        platform.focus.mockClear();
        startResults.push({ ok: false, error: 'backend_unavailable' });
        await send('Inspect this', false);
        await waitFor(() => expect(screen.findByTestId('execution-run-conversation-start-another')).not.toBeNull());
        expect(composer().disabled).toBe(true);
        await screen.pressByTestIdAsync('execution-run-conversation-start-another');
        await waitFor(() => expect(composer().disabled).toBe(false));
        expect(platform.focus).not.toHaveBeenCalled();
        await screen.unmount();
        platform.focus.mockClear();
        await mount({ autoFocusComposer: false });
        expect(platform.focus).not.toHaveBeenCalled();
    });
    it('keeps Ask Agent selection as context and sends it ahead of the typed question', async () => {
        await mount({ initialText: 'Selected discussion messages', launchOrigin: { kind: 'discussion', serverId: 'server-a', discussionId: 'discussion_1', messageIds: ['message_1'], draftCorrelationId: 'selection_1' } });
        expect(input().props.value).toBe('');
        await send('Why did this fail?');
        expect(outboundText()).toContain('Selected discussion messages');
        expect(outboundText()).toContain('Why did this fail?');
        expect(emittedStarts[0]).toMatchObject({ launchOrigin: { discussionId: 'discussion_1', draftCorrelationId: 'selection_1' } });
    });
    it('reads the selected messages as text on the card while the Agent keeps their Markdown', async () => {
        const selection = '**You:**\n\nWhich **marker** is first?\n\n**Sam:**\n\nThe one in `kiwi_seven`';
        await mount({ initialText: selection, launchOrigin: { kind: 'discussion', serverId: 'server-a', discussionId: 'discussion_1', messageIds: ['message_1', 'message_2'], draftCorrelationId: 'selection_1' } });
        const card = screen.findHostByTestId('execution-run-draft-context-chip')!.findAll(node => typeof node.type === 'string')
            .flatMap(node => node.children.filter(child => typeof child === 'string'));
        expect(card).toContain('You:\nWhich marker is first?\nSam:\nThe one in kiwi_seven');
        await send('Why?');
        expect(outboundText()).toContain(JSON.stringify(selection).slice(1, -1));
    });
    it.each([['House model', [{ id: 'house-model', name: 'House model' }]], ['house-model', []]] as const)(
        'names the Session model an Agent has not listed yet as %s, not as unavailable', async (label, availableModels) => {
        getStorage().setState(state => ({ sessions: { ...state.sessions, session_1: { ...state.sessions.session_1!, metadata: {
            ...state.sessions.session_1!.metadata!, flavor: 'codex',
            sessionAppliedModelV1: { v: 1, provider: 'codex', modelId: 'house-model', updatedAt: 1 },
            sessionModelsV1: { v: 1 as const, agentId: 'codex', updatedAt: 1, currentModelId: 'house-model', availableModels: [...availableModels] },
        } } } }));
        await mount();
        await showAgentChoices();
        await waitFor(() => expect(selectedAgentIds()).toContain(agentRows().find(option => option.testID === 'contextual-start-agent:codex')?.id));
        expect(agentRows().find(option => option.testID === 'contextual-start-agent:codex')?.subtitle).toBe(label);
    });
    it('titles the new Run by the captured question', async () => {
        const opened = vi.fn();
        await mount({ onRunStarted: opened });
        await send('Explain this race');
        await waitFor(() => expect(opened).toHaveBeenCalledWith('run_1', undefined, { title: 'Explain this race' }));
        expect(emittedStarts[0]).toMatchObject({ display: { title: 'Explain this race' } });
    });
    it.each(['', ', after a press while the Home was away'])('starts a detached conversation again with its kept request, from the button beside the sentence%s', async away => {
        startResults.push(uncertain(), started('run_already_admitted'));
        const onRunStarted = vi.fn();
        await mount({ sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' }, onRunStarted,
            launchOrigin: { kind: 'discussion', serverId: 'server-a', discussionId: 'discussion_1',
                messageIds: ['message_1'], draftCorrelationId: 'selection_1' } });
        await send();
        expect(detachedStartRequestIds).toHaveLength(1);
        const said = screen.getTextContent();
        expect(said).toContain('sessionDrafts.executionRunStart.unconfirmed');
        expect(said).toContain('sessionDrafts.executionRunStart.startAgain');
        expect(said).not.toContain('sessionDrafts.startAnother');
        if (away) {
            await cutHomeOff();
            await screen.pressByTestIdAsync('execution-run-conversation-start-again');
            await settle();
            expect(detachedStartRequestIds).toHaveLength(1);
            expect(onRunStarted).not.toHaveBeenCalled();
            homeOffline = false;
        }
        await screen.pressByTestIdAsync('execution-run-conversation-start-again');
        await waitFor(() => expect(onRunStarted).toHaveBeenCalledWith('run_already_admitted', undefined, expect.anything()));
        const [first, second] = detachedStartRequestIds;
        expect(first).toBeTypeOf('string');
        expect(second).toBe(first);
    });
    it('keeps Discussion provenance after explicit unresolved recovery', async () => {
        startResults.push(uncertain(), started());
        await mount({ initialText: 'Selection', launchOrigin: { kind: 'discussion', serverId: 'server-a', discussionId: 'discussion_1', messageIds: ['message_1'], draftCorrelationId: 'selection_1' } });
        await send();
        await screen.pressByTestIdAsync('execution-run-conversation-start-another');
        await settle();
        await send();
        expect(emittedStarts[1]).toMatchObject({ launchOrigin: { kind: 'discussion', discussionId: 'discussion_1', messageIds: ['message_1'] } });
        expect(record(emittedStarts[1]?.launchOrigin).draftCorrelationId).not.toBe('selection_1');
    });
    it('offers Code and Work in Advanced and keeps the selected Work preset when Advanced reopens', async () => {
        await mount({ intent: 'delegate' });
        const advanced = await renderChipContent('execution-run-start-advanced');
        const form = advanced.root.findByType(ActionInputFields);
        const presetField = form.props.fields.find((field: { path: string }) => field.path === 'launchProfileId');
        expect(presetField).toMatchObject({ widget: 'select' });
        const menu = () => advanced.root.findByType(MarkedActionChoice).findByType(DropdownMenu);
        await waitFor(() => expect(menu().props.items).toEqual(expect.arrayContaining([
            expect.objectContaining({ title: 'Code' }),
            expect.objectContaining({ title: 'Work' }),
        ])));
        const work = menu().props.items.find((item: { title: string }) => item.title === 'Work')!;
        await act(async () => menu().props.onSelect(work.id));
        await waitFor(() => {
            const stored = getSessionDraftDocumentField(getSessionDraftSnapshot(
                { serverId, accountId: 'account_1' }, { kind: 'session', sessionId: 'session_1' })?.document ?? null,
                executionRunLauncherDraftFieldPath(composer().launcherDraftKey!, 'selection'))?.value;
            expect(record(record(stored).actionInput).launchProfileId).toBe('builtin:work');
        });
        const reopened = await renderChipContent('execution-run-start-advanced');
        await waitFor(() => expect(reopened.root.findByType(MarkedActionChoice)
            .findByType(DropdownMenu).props.selectedId).toBe(work.id));
    });
    it.each([
        { agentId: 'codex', report: true },
        { agentId: 'claude', report: false },
    ])('includes the Advanced Preset in the $agentId Session handoff with Report $report', async ({ agentId, report }) => {
        const presetId = '0a131fe9-995f-4c61-98f6-d410e49645e9';
        publishProfile(AIBackendProfileSchema.parse({ id: presetId, name: 'Selected program' }));
        await mount({ intent: 'delegate' });
        await showAgentChoices();
        const agent = agentRows().find(option => option.testID === `contextual-start-agent:${agentId}`)!;
        if (!selectedAgentIds().includes(agent.id)) await selectEngine(agent.id);
        const advanced = await renderChipContent('execution-run-start-advanced');
        const menu = () => advanced.root.findByType(MarkedActionChoice).findByType(DropdownMenu);
        const selectedProgram = () => menu().props.items.find((item: { title: string }) => item.title === 'Selected program');
        await waitFor(() => expect(selectedProgram()).toBeDefined());
        await act(async () => menu().props.onSelect(selectedProgram()!.id));
        await waitFor(() => {
            const stored = getSessionDraftDocumentField(getSessionDraftSnapshot(
                { serverId, accountId: 'account_1' }, { kind: 'session', sessionId: 'session_1' })?.document ?? null,
                executionRunLauncherDraftFieldPath(composer().launcherDraftKey!, 'selection'))?.value;
            expect(record(record(stored).actionInput).launchProfileId).toBe(presetId);
        });
        const reportChip = await renderChip('execution-run-start-report');
        const toggle = reportChip.root.findAll(node => node.props.testID === 'execution-run-start-report-switch'
            && typeof node.props.onValueChange === 'function').at(-1)!;
        await act(async () => toggle.props.onValueChange(report));
        await send('Reply with a marker');
        const start = transport.call.mock.calls.find(([request]) =>
            request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1)?.[0];
        expect(start).toMatchObject({ sessionId: 'session_1', serverId, payload: { start: {
            intent: 'delegate', instructions: 'Reply with a marker', launchProfileId: presetId,
        } } });
        expect(startedTargetKey(emittedStarts[0]!)).toBe(canonicalTargetKey(agentId));
        expect(emittedStarts[0]?.notifyParentOnCompletion ?? false).toBe(report);
    });
    it('forwards the Report chip selection on a plain conversation', async () => {
        await mount();
        expect(chip('execution-run-start-report').stabilityKey).toMatch(/^false:/);
        const report = await renderChip('execution-run-start-report');
        const toggle = report.root.findAll((node) => node.props.testID === 'execution-run-start-report-switch' && typeof node.props.onValueChange === 'function').at(-1)!;
        await act(async () => toggle.props.onValueChange(true));
        await send();
        expect(emittedStarts[0]).toMatchObject({ notifyParentOnCompletion: true });
    });
    // Reading, paging and quoting the transcript is the daemon's work (Protocol actionExecutor.reviewTranscript.test).
    it.each(['unselected', 'selected', 'denied'] as const)('relays the optional Review transcript choice with its source Session and keeps the draft when the reader is refused (%s)', async mode => {
        reviewTranscriptAvailable = true;
        if (mode === 'denied') answerReviewStart = () => ({ ok: false, errorCode: 'permission_denied', error: 'permission_denied' });
        await mount({ intent: 'review', initialActionInput: { scope: 'repository' } });
        await reviewers(['claude', 'codex']);
        if (mode !== 'unselected') await screen.pressByTestIdAsync(screen.findByTestId('review-start-step:0:transcript:0')
            ? 'review-start-step:0:transcript:0' : 'review-start-step:0:transcript');
        expect(relayedReviewStarts).toEqual([]);
        await send('Inspect the change');
        expect(relayedReviewStarts).toMatchObject([{ scope: 'repository', instructions: 'Inspect the change', reviewers: [{ kind: 'engine', engineId: 'claude' }, { kind: 'engine', engineId: 'codex' }] }]);
        const relayed = relayedReviewStarts[0]!;
        expect(relayed.reviewers[1]).not.toHaveProperty('includeSessionTranscript');
        if (mode === 'unselected') expect(relayed.reviewers[0]).not.toMatchObject({ includeSessionTranscript: true });
        else expect(relayed).toMatchObject({ sourceSession: { serverId, sessionId: 'session_1' }, reviewers: [{ includeSessionTranscript: true }, { engineId: 'codex' }] });
        if (mode === 'denied') {
            expect(reviewRouterPush).not.toHaveBeenCalled();
            expect(input().props.value).toBe('Inspect the change');
            expect(screen.findByTestId('execution-run-conversation-error')).not.toBeNull();
            expect(screen.getTextContent()).toContain(t('errors.permissionDenied'));
        } else expect(reviewRouterPush).toHaveBeenCalledWith(reviewViewRoute(acceptedReviewRound().reviewId, { serverId }));
    });
    it('opens the accepted person-only Review without starting an agent Run or retaining the draft', async () => {
        const accepted = vi.fn();
        await mount({ intent: 'review', sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' },
            onStartAccepted: accepted, initialActionInput: { scope: 'repository', reviewers: [
                { kind: 'person', principal: { kind: 'account', accountId: 'alice' }, required: true },
            ] } });
        await send();
        expect(relayedReviewStarts).toMatchObject([{ scope: 'repository', cwd: '/repo', instructions: 'Inspect this',
            reviewers: [{ kind: 'person', principal: { kind: 'account', accountId: 'alice' }, required: true }] }]);
        expect(relayedReviewStarts[0]?.reviewers).toHaveLength(1);
        expect(emittedStarts).toEqual([]);
        expect(reviewRouterPush).toHaveBeenCalledWith(reviewViewRoute(acceptedReviewRound().reviewId, { serverId }));
        expect(accepted).toHaveBeenCalledOnce();
        expect(input().props.value).toBe('');
        expect(screen.findByTestId('execution-run-conversation-error')).toBeNull();
    });
    it('shows the workspace refusal and keeps the Review draft when comparison capture is refused', async () => {
        await mount({ intent: 'review', comparisonReview: {
            cwd: '/repo', comparison: { kind: 'workingTree' }, scopeLabel: 'Pending changes', defaultWalkthrough: false,
        } });
        await reviewers(['claude']);
        const baseTransport = transport.call.getMockImplementation()!;
        transport.call.mockImplementation(async request => {
            if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) {
                throw restorePluginErrorFromWire({ name: 'PluginError', code: 'workspace_target_unavailable',
                    message: 'The managed workspace is unavailable.', retryable: false, failureCause: { phase: 'rpc.handler' } });
            }
            return baseTransport(request);
        });

        await send('Keep my Review instructions');

        expect(relayedReviewStarts).toEqual([]);
        expect(input().props.value).toBe('Keep my Review instructions');
        const failure = screen.root.findByType(SurfaceStateCard);
        expect(failure.props).toMatchObject({ diagnosticCode: 'workspace_target_unavailable', reason: t('files.pane.workspaceUnavailableReason') });
    });

    it('accepts a captured comparison person-only Review without requiring an agent Run', async () => {
        await mount({ intent: 'review' });
        const { startReviewOfComparison } = await import('@/sync/ops/reviews/reviewWalkthrough');
        const { resolveReviewWalkthroughPlan } = await import('@/sync/domains/reviews/reviewWalkthroughPlan');
        const reviewers = [{ kind: 'person' as const, principal: { kind: 'account' as const, accountId: 'alice' }, required: true }];
        const outcome = await startReviewOfComparison({ sessionId: 'session_1', serverId, cwd: '/repo',
            comparison: { kind: 'branch', base: 'main', head: 'HEAD' }, comparisonId: capturedBranchComparisonId,
            instructions: 'Human review only', launchInput: { reviewers },
            plan: resolveReviewWalkthroughPlan({ engines: [], reviewers, walkthrough: false, narratorEngineId: null }),
            start: input => createDefaultActionExecutor().execute('review.start', input,
                { defaultSessionId: 'session_1', serverId, expectedAccountId: 'account_1' }),
        });
        expect(relayedReviewStarts, JSON.stringify(outcome)).toMatchObject([{ comparisonId: capturedBranchComparisonId,
            instructions: 'Human review only', reviewers }]);
        expect(emittedStarts).toEqual([]);
        expect(outcome).toEqual({ ok: true, comparisonId: capturedBranchComparisonId,
            reviewRunIds: [], notStartedEngineIds: [], narrationError: null });
    });
    it('starts a reviewer of another Agent on the default its card names, without asking again', async () => {
        await mount({ intent: 'review', initialActionInput: { scope: 'repository', reviewers: [{ kind: 'engine', engineId: 'codex' }] } });
        await send();
        expect(relayedReviewStarts).toMatchObject([{ reviewers: [{ kind: 'engine', engineId: 'codex', childSelection: 'agentDefault' }] }]);
    });
    it.each(['stayed', 'left', 'returned', 'refused', 'dismissed'] as const)(
        'handles a pending Review reply when the person %s', async (journey) => {
            const reply = createDeferred<void>();
            reviewReply = reply.promise;
            if (journey === 'refused') {
                answerReviewStart = () => ({ ok: false, errorCode: 'permission_denied', error: 'permission_denied' });
            }
            const onStartAccepted = vi.fn();
            const props = { intent: 'review', onStartAccepted, initialActionInput: { scope: 'repository',
                reviewers: [{ kind: 'engine', engineId: 'claude' }] } } as const;
            let focused = true;
            const navigation = { push: reviewRouterPush, replace: vi.fn(), back: vi.fn() };
            function Destination({ children }: { children?: React.ReactNode }) {
                return <DestinationInstanceContext.Provider value={{
                    tabId: 'session-tab', ref: { kind: 'session', params: { id: 'session_1', serverId } },
                    pathname: '/session/session_1', focused, visible: focused, isFocused: () => focused,
                    ...(journey === 'returned' ? { stackOwned: true } : { navigation }),
                }}>{children}</DestinationInstanceContext.Provider>;
            }
            const launcher = <SessionInteractiveExecutionRunDraftView sessionId="session_1" serverId={serverId}
                onRunStarted={vi.fn()} {...props} />;
            await mount(props, content => <Destination>{content}</Destination>);
            try {
                await send('Review with a delayed reply', false);
                await waitFor(() => expect(relayedReviewStarts).toHaveLength(1));
                if (journey === 'left' || journey === 'returned') {
                    focused = false;
                    await screen.update(<Destination>{launcher}</Destination>);
                }
                if (journey === 'returned') {
                    focused = true;
                    await screen.update(<Destination>{launcher}</Destination>);
                }
                if (journey === 'dismissed') await screen.update(<Destination />);
            } finally {
                reply.resolve();
            }
            if (journey === 'dismissed') {
                await settle();
            } else {
                await waitFor(() => expect(screen.findByTestId('execution-run-conversation-phase')).toBeNull());
                expect(input().props.value).toBe(journey === 'refused' ? 'Review with a delayed reply' : '');
            }
            if (journey === 'stayed') {
                expect(reviewRouterPush).toHaveBeenCalledExactlyOnceWith(reviewViewRoute(acceptedReviewRound().reviewId, { serverId }));
                expect(onStartAccepted).toHaveBeenCalledOnce();
            } else {
                expect(reviewRouterPush).not.toHaveBeenCalled();
                expect(onStartAccepted).not.toHaveBeenCalled();
            }
        },
    );
    it('keeps a single native reviewer refusal and opens its Review after choosing the Agent default', async () => {
        answerReviewStart = request => {
            if (relayedReviewStarts.length > 1) return acceptedReviewStart(request);
            return reviewStartResults(request, [{ key: reviewReviewerIdForSelectionV1(0), ...childChoiceRefusal('agent:claude') }]);
        };
        await mount({ intent: 'review', initialActionInput: { scope: 'repository', reviewers: [
            { kind: 'engine', engineId: 'claude' },
        ] } });
        await send();
        expect(relayedReviewStarts).toMatchObject([{ sessionId: 'session_1', reviewers: [{ kind: 'engine', engineId: 'claude' }] }]);
        expect(screen.findByTestId('execution-run-child-choice')).not.toBeNull();
        expect(reviewRouterPush).not.toHaveBeenCalled();
        expect(input().props.value).toBe('Inspect this');
        await screen.pressByTestIdAsync('execution-run-child-choice.default');
        await waitFor(() => expect(reviewRouterPush).toHaveBeenCalledExactlyOnceWith(reviewViewRoute(acceptedReviewRound().reviewId, { serverId })));
        expect(relayedReviewStarts).toHaveLength(2);
        expect(relayedReviewStarts[1]?.reviewers).toMatchObject([{ kind: 'engine', engineId: 'claude', childSelection: 'agentDefault' }]);
        expect(emittedStarts).toEqual([]);
        expect(input().props.value).toBe('');
    });
    it.each([
        { detached: false, comparison: false, walkthrough: false },
        { detached: true, comparison: false, walkthrough: false },
        { detached: false, comparison: true, walkthrough: false },
        { detached: true, comparison: true, walkthrough: true },
    ])('relays all selected reviewers in one start and opens the accepted Review ($detached, $comparison, $walkthrough)', async ({ detached, comparison, walkthrough }) => {
        const opened = vi.fn();
        await mount({ intent: 'review', onRunStarted: opened,
            ...(detached ? { sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' } } : {}),
            initialActionInput: comparison ? { cwd: '/repo', source: { kind: 'branch', base: 'main', head: 'HEAD' } } : { scope: 'repository' },
            ...(comparison ? { comparisonReview: { cwd: '/repo', comparison: { kind: 'branch', base: 'main', head: 'HEAD' },
                comparisonId: capturedBranchComparisonId, scopeLabel: 'main → HEAD', defaultWalkthrough: walkthrough } } : {}),
        });
        expect(composer().isSendDisabled).toBe(true);
        expect(await reviewers()).toHaveLength(2);
        expect(reviewerKeys()).toHaveLength(2);
        await send();
        expect(relayedReviewStarts, JSON.stringify({ visible: screen.getTextContent(),
            http: home.requests.map(request => ({ method: request.method, path: request.path,
                ...(/review/.test(request.path) ? { body: request.body } : {}) })),
            rpc: transport.call.mock.calls.map(([request]) => request) })).toHaveLength(1);
        const relayed = relayedReviewStarts[0]!;
        expect(relayed).toMatchObject({ instructions: 'Inspect this', reviewers: [
            { kind: 'engine', engineId: 'claude' }, { kind: 'engine', engineId: 'codex' },
        ] });
        expect(relayed.reviewers).toHaveLength(2);
        expect(emittedStarts).toEqual([]);
        if (comparison) expect(relayed).toMatchObject({ comparisonId: capturedBranchComparisonId,
            ...(walkthrough ? { outputs: ['walkthrough'] } : {}) });
        expect(input().props.value).toBe('');
        expect(opened).not.toHaveBeenCalled();
        await waitFor(() => expect(reviewRouterPush).toHaveBeenCalledWith(reviewViewRoute(
            acceptedReviewRound().reviewId, { serverId })));
    });
    it('relays duplicate Agent models, a required person and independent step Focus', async () => {
        const firstReviewers = [
            { kind: 'engine', engineId: 'claude', modelId: 'security-model' },
            { kind: 'engine', engineId: 'claude', modelId: 'storage-model' },
            { kind: 'person', principal: { kind: 'account', accountId: 'alice' }, required: true },
        ];
        const secondReviewers = [{ kind: 'engine', engineId: 'codex', modelId: 'verification-model' }];
        await mount({ intent: 'review', sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' },
            initialActionInput: { scope: 'repository', reviewers: firstReviewers, steps: [
                { kind: 'review', reviewers: firstReviewers, instructions: '' },
                { kind: 'verify', reviewers: secondReviewers, instructions: '' },
            ] } });
        const focus = async (step: number, text: string) => {
            const field = screen.root.findAll(node => node.props.testID === `review-start-step:${step}:focus`
                && typeof node.props.onChangeText === 'function').at(-1);
            if (!field) throw new Error(`Missing Focus for step ${step}`);
            await act(async () => changeTextTestInstance(field, text));
        };
        await focus(0, 'Inspect authentication and storage');
        await screen.pressByTestIdAsync('review-start-step:1:header');
        await focus(1, 'Verify only the reported defects');
        await send('Inspect this mixed roster');
        expect(relayedReviewStarts, JSON.stringify({ visible: screen.getTextContent(), alerts: modal.alert.mock.calls })).toHaveLength(1);
        // Compiling each step's own roster and Focus into the Workflow is the daemon's work (Protocol workflowStartPreparationV1.test).
        expect(relayedReviewStarts[0]?.reviewers).toEqual(firstReviewers);
        expect(relayedReviewStarts[0]?.steps).toEqual([
            { kind: 'review', reviewers: firstReviewers, instructions: 'Inspect authentication and storage' },
            { kind: 'verify', reviewers: secondReviewers, instructions: 'Verify only the reported defects' },
        ]);
        expect(relayedReviewStarts[0]).toMatchObject({ scope: 'repository', cwd: '/repo', instructions: 'Inspect this mixed roster' });
        expect(emittedStarts).toEqual([]);
        await waitFor(() => expect(reviewRouterPush).toHaveBeenCalledWith(reviewViewRoute(acceptedReviewRound().reviewId, { serverId })));
    });
    it('does not probe discarded model pickers when opening a Review draft', async () => {
        teamModelsEnabled = true;
        await mount({ intent: 'review', initialActionInput: { reviewers: [{ kind: 'engine', engineId: 'claude' }] } });
        await waitFor(() => expect(composer().canSendMessages).toBe(true));
        await settle();
        const modelReads = () => transport.call.mock.calls.filter(([request]) =>
            request.method === RPC_METHODS.CAPABILITIES_INVOKE || request.method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION).length;
        expect(modelReads()).toBe(0);
        const reviewer = agentRows().find(option => canonicalTargetKey(option.id) === canonicalTargetKey('claude'));
        if (!reviewer) throw new Error('Expected the selected reviewer');
        await screen.pressByTestIdAsync(`contextual-start-change:${reviewer.id}`);
        await waitFor(() => expect(modelReads()).toBeGreaterThan(0));
        await waitFor(() => expect(screen.getTextContent()).toContain('6.1 Luna'));
        expect(relayedReviewStarts).toEqual([]);
    });
    it.each(['review', 'plan', 'delegate', 'workflow review'] as const)('shows the attached Session model and account in the %s engine menu', async entry => {
        const workflow = entry === 'workflow review';
        const intent = workflow ? 'review' : entry;
        const { ExactModelChoicePicker } = await import('@/components/sessions/modelPicker/useExactModelChoice');
        const { SessionAuthoringConnectedServicesField } = await import('@/components/sessions/authoring/controls/SessionAuthoringConnectedServicesField');
        const serviceId = 'happier.agent.codex/openai-codex';
        const bindings = ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: {
            [serviceId]: { source: 'connected', selection: 'profile', profileId: 'work' },
        } });
        getStorage().setState(state => ({ sessions: { ...state.sessions, session_1: { ...state.sessions.session_1!, metadata: {
            ...state.sessions.session_1!.metadata!, flavor: 'codex',
            sessionAppliedModelV1: { v: 1, provider: 'codex', modelId: 'gpt-5.5', updatedAt: 1 },
            connectedServices: bindings,
        } } } }));
        let footer: React.ReactNode = null;
        const onLaunchSelection = vi.fn();
        await mount({ intent, ...(intent === 'review' ? {
            initialActionInput: { reviewers: [{ kind: 'engine', engineId: 'codex' }] },
        } : {}), ...(workflow ? {
            workspace: { machineId: 'machine_1', cwd: '/repo' },
            reviewSelectionProjection: 'composition', onLaunchSelection,
            sheet: { onFooterChange: next => { footer = next; }, onCancel: vi.fn() },
        } : {}) });
        await showAgentChoices();
        const codex = agentRows().find(option => option.testID === 'contextual-start-agent:codex')!;
        expect(selectedAgentIds()).toContain(codex.id);
        await screen.pressByTestIdAsync(`contextual-start-change:${codex.id}`);
        const accountField = () => screen.findAllByType(SessionAuthoringConnectedServicesField)
            .find(field => field.props.testID === 'execution-run-native-account');
        const modelPicker = () => screen.findAllByType(ExactModelChoicePicker)[0];
        await waitFor(() => expect(accountField()?.props.value).toEqual(bindings));
        expect(modelPicker()?.props.selected).toMatchObject({ modelId: 'gpt-5.5' });

        const native = ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: { [serviceId]: { source: 'native' } } });
        await act(async () => accountField()!.props.onChange(native));
        await waitFor(() => expect(accountField()?.props.value).toEqual(native));
        if (workflow) {
            const footerScreen = await renderScreen(<>{footer}</>);
            await footerScreen.pressByTestIdAsync('review-start-footer-use-selection');
            expect(onLaunchSelection).toHaveBeenCalledWith(expect.objectContaining({ kind: 'reviewComposition', input: expect.objectContaining({
                reviewers: [{ kind: 'engine', engineId: 'codex', connectedServices: native }],
            }) }));
            expect(relayedReviewStarts).toEqual([]);
        } else {
            await send('Inspect the patch');
            if (intent === 'review') expect(relayedReviewStarts[0]?.reviewers[0]).toMatchObject({ connectedServices: native });
            else expect(emittedStarts[0]).toMatchObject({ connectedServices: native });
        }
    });
    it.each(['inherit', 'profile', 'own sign-in'] as const)('submits reviewer Default after an exact native model with account choice %s', async accountChoice => {
        const { ExactModelChoicePicker } = await import('@/components/sessions/modelPicker/useExactModelChoice');
        const { SessionAuthoringConnectedServicesField } = await import('@/components/sessions/authoring/controls/SessionAuthoringConnectedServicesField');
        const serviceId = 'happier.agent.codex/openai-codex';
        const binding = (value: unknown) => ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: { [serviceId]: value } });
        const sessionAccount = binding({ source: 'connected', selection: 'profile', profileId: 'work' });
        getStorage().setState(state => ({ sessions: { ...state.sessions, session_1: { ...state.sessions.session_1!, metadata: {
            ...state.sessions.session_1!.metadata!, flavor: 'codex',
            sessionAppliedModelV1: { v: 1, provider: 'codex', modelId: 'gpt-5.5', updatedAt: 1 },
            connectedServices: sessionAccount,
        } } } }));
        await mount({ intent: 'review', initialActionInput: { reviewers: [{ kind: 'engine', engineId: 'codex' }] } });
        await showAgentChoices();
        const codex = agentRows().find(option => option.testID === 'contextual-start-agent:codex')!;
        await screen.pressByTestIdAsync(`contextual-start-change:${codex.id}`);
        const explicit = accountChoice === 'inherit' ? undefined : accountChoice === 'profile'
            ? binding({ source: 'connected', selection: 'profile', profileId: 'personal' }) : binding({ source: 'native' });
        if (explicit) {
            const field = screen.findAllByType(SessionAuthoringConnectedServicesField)
                .find(candidate => candidate.props.testID === 'execution-run-native-account');
            if (!field) throw new Error('Expected the reviewer account control');
            await act(async () => field.props.onChange(explicit));
        }
        const modelPicker = () => screen.findAllByType(ExactModelChoicePicker)[0]!;
        const native = { agentTargetKey: canonicalTargetKey(codex.id), providerConnectionId: null, modelId: 'gpt-6.1-luna' };
        await act(async () => modelPicker().props.onSelect(native));
        await act(async () => modelPicker().props.onSelect(null));
        await send();
        const reviewer = relayedReviewStarts[0]?.reviewers[0];
        expect(reviewer).toMatchObject({ engineId: 'codex', modelSelection: { ...native, modelId: 'default' } });
        if (explicit) expect(reviewer).toHaveProperty('connectedServices', explicit);
        else expect(reviewer).not.toHaveProperty('connectedServices');
    });
    it('keeps a signed-out reviewer on the Session’s account beside a second reviewer', async () => {
        signedOutEngineId = 'codex';
        getStorage().setState(state => ({ sessions: { ...state.sessions, session_1: { ...state.sessions.session_1!, metadata: {
            ...state.sessions.session_1!.metadata!, flavor: 'codex',
            sessionAppliedModelV1: { v: 1, provider: 'codex', modelId: 'gpt-5.5', updatedAt: 1 },
            connectedServices: ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
                source: 'connected', selection: 'profile', profileId: 'work',
            } } }),
        } } } }));
        await mount({ intent: 'review', initialActionInput: { reviewers: [{ kind: 'engine', engineId: 'codex' }] } });
        await showAgentChoices();
        const row = (agentId: string) => agentRows().find(option => option.testID === `contextual-start-agent:${agentId}`);
        const says = () => row('codex')?.subtitle?.startsWith(t('machineAgents.needsSignIn')) ?? false;
        await waitFor(() => expect(row('codex')).toBeDefined());
        await waitFor(() => expect(row('claude')?.disabled).not.toBe(true));
        const toggle = async (agentId: string) => selectEngine(row(agentId)!.id);
        expect(selectedAgentIds()).toEqual([row('codex')!.id]);
        expect(says()).toBe(false);
        await toggle('claude');
        await waitFor(() => expect(selectedAgentIds()).toHaveLength(2));
        expect(says()).toBe(false);
        await toggle('claude');
        await waitFor(() => expect(selectedAgentIds()).toEqual([row('codex')!.id]));
        // Unchosen, the row speaks for the start choosing it would make.
        await toggle('codex');
        await waitFor(() => expect(selectedAgentIds()).toEqual([]));
        expect(says()).toBe(false);
        await toggle('claude');
        await waitFor(() => expect(selectedAgentIds()).toEqual([row('claude')!.id]));
        expect(says()).toBe(false);
    });
    it('removes one chosen reviewer from its shared Who row', async () => {
        await mount({ intent: 'review' });
        await reviewers();
        const [first, kept] = reviewerKeys();
        await selectEngine(first!);
        await send();
        expect(relayedReviewStarts).toHaveLength(1);
        expect(relayedReviewStarts[0]?.reviewers.map(reviewer => reviewer.kind === 'engine' ? canonicalTargetKey(reviewer.engineId) : reviewer.kind))
            .toEqual([canonicalTargetKey(kept!)]);
        expect(reviewRouterPush).toHaveBeenCalledWith(reviewViewRoute(acceptedReviewRound().reviewId, { serverId }));
    });
    it.each(['session', 'workspace', 'saved Walkthrough', 'experiment on current Home', 'experiment on older Home'] as const)(
        'keeps the displayed Changes capture from %s after the checkout advances', async owner => {
        const experiment = owner.startsWith('experiment');
        const detached = owner === 'workspace' || experiment;
        reviewOriginRunSupported = owner === 'experiment on current Home';
        const originRunId = experiment ? 'ended-experiment-run' : undefined;
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { AppPaneContext } = await import('@/components/appShell/panes/AppPaneContext');
        const { WorkspaceScmReviewDetailsView } = await import('@/components/projects/panes/details/views/WorkspaceScmReviewDetailsView');
        const { ProjectGitSurface } = await import('@/components/projects/detail/surfaces/ProjectGitSurface');
        const { buildProjectRouteHref } = await import('@/components/projects/detail/projectRouteState');
        const { SessionScmReviewDetailsView } = await import('@/components/sessions/files/views/SessionScmReviewDetailsView');
        const { WorkspaceScmReviewBody } = await import('@/components/projects/scm/WorkspaceScmReviewBody');
        const { ComparisonReviewDraftInputSchema } = await import('./useExecutionRunLauncherDraft');
        const { ScmDiffSummaryResultListResponseSchema, ScmDiffSummaryResultReadInputSchema,
            ScmDiffSummaryResultResponseSchema, ScmDiffSummaryResultSchema } = await import('@happier-dev/protocol/scm/diffSummaryResult');
        const savedWalkthrough = owner === 'saved Walkthrough';
        if (savedWalkthrough) await import('@/components/sessions/files/walkthrough/ScmWalkthroughView');
        let branch: NonNullable<ReturnType<typeof ScmComparisonCaptureInputSchema.parse>['source']>
            = { kind: 'branch', base: 'main', head: 'feature/selected' };
        if (experiment) branch = { kind: 'revisionRange', baseOid: 'a'.repeat(40), headOid: 'b'.repeat(40) };
        const source = savedWalkthrough ? { kind: 'workingTree' as const } : branch;
        const captured = { id: capturedBranchComparisonId, head: 'captured-head', paths: ['src/captured.ts'] };
        const advanced = { id: capturedWorkingComparisonId, head: 'advanced-head',
            paths: ['src/advanced-a.ts', 'src/advanced-b.ts', 'src/advanced-c.ts'] };
        let checkout = captured;
        const captures: string[] = [];
        const comparisonFor = (selected: typeof captured, basis: NonNullable<ReturnType<typeof ScmComparisonCaptureInputSchema.parse>['source']>) => ({
            id: selected.id, source: basis,
            repository: { rootPath: '/repo' }, endpoints: { before: 'base-head', after: selected.head },
            inventory: { state: 'complete' as const, reasons: [], files: selected.paths.map(path => ({
                path, changeKind: 'modified' as const, binary: false, generated: false, lockfile: false, linesAdded: 1,
                linesRemoved: 1, occurrences: [],
                evidence: { state: 'available' as const, unifiedDiff: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-before\n+after\n` },
            })) },
        });
        const savedTitle = 'Read the original checkout';
        const savedResult = savedWalkthrough ? ScmDiffSummaryResultSchema.parse({
            resultId: 'published-walkthrough', revision: 1, canUndo: false,
            output: { success: true, resultId: 'published-walkthrough', revision: 1, sourceKey: captured.id,
                metadata: { sourceKey: captured.id, source }, comparison: comparisonFor(captured, source),
                requestedOutputs: ['walkthrough'],
                outputs: { walkthrough: { state: 'complete',
                    value: { title: savedTitle, intro: 'Read the published comparison', stops: [], otherChangeRefs: [] } } },
                analysis: { suppliedChangeRefs: [], analysedChangeRefs: [], remainingChangeRefs: [] } },
        }) : null;
        const savedReads: string[] = [];
        const fallback = transport.call.getMockImplementation()!;
        transport.call.mockImplementation(async request => {
            if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_LIST) {
                const results = savedResult ? [{ cwd: '/repo', sessionId: 'session_1', resultId: savedResult.resultId,
                    revision: savedResult.revision, comparisonId: captured.id, source, bytes: 1, updatedAtMs: 1 }] : [];
                return ScmDiffSummaryResultListResponseSchema.parse({ success: true, results, count: results.length, bytes: results.length });
            }
            if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_READ && savedResult) {
                const input = ScmDiffSummaryResultReadInputSchema.parse(request.payload);
                expect(input.resultId).toBe(savedResult.resultId);
                savedReads.push(savedResult.resultId);
                return ScmDiffSummaryResultResponseSchema.parse({ success: true, result: savedResult });
            }
            if (request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return fallback(request);
            const input = ScmComparisonCaptureInputSchema.parse(request.payload);
            const selected = input.comparisonId === captured.id ? captured : checkout;
            const comparison = comparisonFor(selected, input.source ?? source);
            captures.push(comparison.id);
            return ScmComparisonCaptureOutputSchema.parse({ success: true, comparison,
                metadata: { source: comparison.source, sourceKey: comparison.id } });
        });
        const open = vi.fn();
        const scopeId = detached ? 'project:branch-capture' : 'session:session_1';
        let readScope: () => import('@/components/appShell/panes/model/appPaneReducer').PaneScopeState | undefined;
        function ReadWorkspacePane() {
            const panes = React.useContext(AppPaneContext);
            readScope = () => panes?.getSnapshot().getReadState().scopes[scopeId];
            return null;
        }
        const noop = () => {};
        const href = buildProjectRouteHref({ workspaceRefId: 'branch-capture', serverId, segment: 'changes',
            activeRootPath: '/repo', defaultRootPath: '/repo', details: { kind: 'scmReview', comparison: branch, view: 'files', originRunId } });
        const pathname = new URL(href, 'https://app.example').pathname;
        const route = { tabId: 'project-tab', pathname, focused: true, visible: true, isFocused: () => true,
            navigation: { push: noop, replace: noop, back: noop },
            ref: { kind: 'project' as const, params: {
                projectId: 'branch-capture', ...Object.fromEntries(new URL(href, 'https://app.example').searchParams),
            } } };
        if (experiment) {
            const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
            await getServerFeaturesSnapshot({ serverId, force: true });
        }
        const changes = await renderScreen(<AppPaneProvider>
            {experiment ? <DestinationInstanceContext.Provider value={route}>
                <ReadWorkspacePane />
                <ProjectGitSurface scopeId={scopeId} machineId="machine_1" rootPath="/repo" serverId={serverId}
                    onOpenFile={noop} onOpenFilePinned={noop} onOpenReviewAllChanges={noop} onOpenStashDetails={noop}
                    onOpenCommit={noop} onSelectWorkspacePath={noop} onRequestCreateWorktreeFromAnotherBranch={noop} onRevealInFilesTree={noop} />
            </DestinationInstanceContext.Provider> : detached ? <>
                <ReadWorkspacePane />
                <WorkspaceScmReviewDetailsView scopeId={scopeId} machineId="machine_1" rootPath="/repo"
                    comparison={branch} view="files" serverId={serverId} />
            </> : <SessionScmReviewDetailsView sessionId="session_1" serverId={serverId} scopeId={scopeId}
                target={{ comparison: source, view: savedWalkthrough ? 'walkthrough' : 'files' }} onOpenDetailsTab={open} />}
        </AppPaneProvider>);
        let comparisonDraft: ReturnType<typeof ComparisonReviewDraftInputSchema.parse>;
        let restoredTab: import('@/components/appShell/panes/details/workspace/detailsWorkspaceTypes').DetailsTabState | undefined;
        let workspace: React.ComponentProps<typeof SessionInteractiveExecutionRunDraftView>['workspace'];
        try {
            // Supply the viewport's measured demand at the renderer boundary.
            await vi.waitFor(() => expect(changes.findAllByType(WorkspaceScmReviewBody)).toHaveLength(1));
            if (!savedWalkthrough) {
                await act(async () => { changes.findByType(WorkspaceScmReviewBody).props.onVisibleFileRowCountChange(2); });
            }
            await vi.waitFor(() => {
                expect(changes.findByType(WorkspaceScmReviewBody).props).toMatchObject({ fileCount: captured.paths.length, reviewDisabled: false });
                expect(changes.findByTestId('scm-comparison-start-review')).not.toBeNull();
            });
            if (savedResult) {
                await waitFor(() => {
                    expect(savedReads).toContain(savedResult.resultId);
                    expect(changes.getTextContent()).toContain(savedTitle);
                });
            }
            expect(captures).toEqual(savedWalkthrough ? [] : [captured.id]);
            checkout = advanced;
            if (savedWalkthrough) {
                await act(async () => {
                    projectManager.updateWorkspaceScmSnapshot({ serverId, machineId: 'machine_1', rootPath: '/repo' }, {
                        projectKey: `${serverId}:machine_1:/repo`, fetchedAt: 2,
                        repo: { isRepo: true, rootPath: '/repo' }, capabilities: EMPTY_SCM_CAPABILITIES,
                        branch: { head: advanced.head, upstream: null, ahead: 0, behind: 0, detached: false },
                        stashCount: 0, hasConflicts: false,
                        entries: advanced.paths.map(path => ({ path, previousPath: null, kind: 'modified',
                            includeStatus: '.', pendingStatus: 'M', hasIncludedDelta: false, hasPendingDelta: true,
                            stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 1, pendingRemoved: 1, isBinary: false } })),
                        totals: { includedFiles: 0, pendingFiles: advanced.paths.length, untrackedFiles: 0,
                            includedAdded: 0, includedRemoved: 0, pendingAdded: advanced.paths.length, pendingRemoved: advanced.paths.length },
                    });
                });
                await vi.waitFor(() => {
                    expect(getStorage().getState().getSessionProjectScmSnapshot('session_1', serverId)?.branch.head).toBe(advanced.head);
                    expect(changes.findByType(WorkspaceScmReviewBody).props.fileCount).toBe(captured.paths.length);
                    expect(changes.getTextContent()).toContain(savedTitle);
                });
            }
            await changes.pressByTestIdAsync('scm-comparison-start-review');
            let tab = open.mock.calls[0]?.[0];
            if (detached) {
                const { normalizePersistedPaneScopes, serializePersistedPaneScope } = await import('@/components/appShell/panes/model/paneScopePersistence');
                const { PersistedPaneScopeSchema } = await import('@/components/appShell/panes/model/paneScopePersistenceSchema');
                const scope = readScope!();
                if (!scope) throw new Error('Expected the workspace scope from the Changes draft');
                const persisted = serializePersistedPaneScope(scope, { preserveDesktopVisibility: false });
                const restored = normalizePersistedPaneScopes({
                    [scopeId]: PersistedPaneScopeSchema.parse(JSON.parse(JSON.stringify(persisted))),
                }, true)[scopeId];
                restoredTab = Object.values(restored?.details.tabsByKey ?? {}).find(tab => tab.kind === 'executionRunLauncher');
                tab = restoredTab;
            }
            const resource = record(record(tab).resource);
            comparisonDraft = ComparisonReviewDraftInputSchema.parse(resource.comparisonReview);
            if (detached) {
                expect(comparisonDraft.originRunId).toBe(originRunId);
                expect(resource.sessionId).toBeNull();
                const target = record(resource.workspace);
                if (typeof target.machineId !== 'string' || typeof target.cwd !== 'string') {
                    throw new Error('Expected the workspace target from the Changes draft');
                }
                workspace = { machineId: target.machineId, cwd: target.cwd };
            } else {
                expect(open).toHaveBeenCalledOnce();
                if (!savedWalkthrough) expect(comparisonDraft.comparison.comparisonId).toBe(captured.id);
            }
        } finally {
            await changes.unmount();
        }
        if (experiment) {
            const tab = restoredTab;
            if (!tab) throw new Error('Expected the held draft after reopening the pane');
            const { createExecutionRunDetailsSurfaceRenderers } = await import('./executionRunDetailsSurfaceRenderers');
            const [renderer] = createExecutionRunDetailsSurfaceRenderers({ owner: 'workspace', sessionId: null, serverId });
            const scope = { kind: 'project', workspaceRefId: 'branch-capture', serverId, machineId: 'machine_1', rootPath: '/repo' } as const;
            const descriptor = { surfaceId: renderer.id, resourceKey: tab.key, scope, region: 'details', status: 'available' } as const;
            await mount({}, () => <AppPaneProvider>{renderer.render({
                tab, descriptor, scope, region: 'details', active: true, callbacks: {},
            })}</AppPaneProvider>);
            await reviewers(['claude']);
        } else {
            await mount({ intent: 'review', comparisonReview: comparisonDraft,
                ...(workspace ? { sessionId: null, workspace } : {}),
                initialActionInput: { reviewers: [{ kind: 'engine', engineId: 'claude' }] } },
                content => <AppPaneProvider>{content}</AppPaneProvider>);
        }
        // "Fix in this session" needs a Session, so a start without one doesn't ask what follows.
        expect(screen.findHostByTestId('review-start-then') !== null).toBe(!workspace);
        const visibleSubject = screen.findByTestId('review-start-subject-field');
        const subjectText = visibleSubject?.findAll(node => typeof node.type === 'string')
            .flatMap(node => node.children.filter(child => typeof child === 'string')).join(' ');
        if (savedWalkthrough) {
            // The handoff receives the same capture that supplied the mounted subject.
            expect(comparisonDraft.comparisonId ?? comparisonDraft.comparison.comparisonId).toBe(captured.id);
            expect(captures).toEqual([]);
        } else {
            await send();
            expect(relayedReviewStarts).toHaveLength(1);
            expect(relayedReviewStarts[0]).toMatchObject({ comparisonId: captured.id });
            if (experiment) {
                expect(relayedReviewStarts[0]?.originRunId).toBe(reviewOriginRunSupported ? originRunId : undefined);
                expect(relayedReviewStarts[0]?.sessionId ?? null).toBeNull();
            }
            expect(captures).toEqual([captured.id]);
        }
        expect(visibleSubject).not.toBeNull();
        expect(subjectText).toContain(comparisonDraft.scopeLabel);
        expect(subjectText).toContain(t('scmComparison.fileCount', { count: captured.paths.length }));
        expect(subjectText).not.toContain(t('scmComparison.fileCount', { count: advanced.paths.length }));
    });

    it('configures a captured comparison and narration in the shared Run draft before admission', async () => {
        await mount({ intent: 'review', comparisonReview: { cwd: '/repo',
            comparison: { kind: 'branch', base: 'main', head: 'HEAD' }, comparisonId: capturedBranchComparisonId,
            scopeLabel: 'main → HEAD', defaultWalkthrough: true } });
        expect(screen.findByTestId('review-start-subject-field')).not.toBeNull();
        // The form asks it once, after the reviewers; the box repeats none of its questions.
        expect(composer().extraActionChips?.map(item => item.key)).not.toContain('execution-run-start-walkthrough');
        expect(screen.root.find(node => node.props.testID === 'review-start-walkthrough' && 'accessibilityChecked' in node.props).props.accessibilityChecked).toBe(true);
        await screen.pressByTestIdAsync('review-start-walkthrough');
        await settle();
        expect(screen.root.find(node => node.props.testID === 'review-start-walkthrough' && 'accessibilityChecked' in node.props).props.accessibilityChecked).toBe(false);
        expect(relayedReviewStarts).toEqual([]);
    });
    it('retains the Review draft when the Machine refuses its composed Workflow admission', async () => {
        answerReviewStart = () => ({ ok: false, errorCode: 'machine_unavailable', error: 'machine_unavailable' });
        const opened = vi.fn();
        await mount({ intent: 'review', onRunStarted: opened, initialActionInput: { scope: 'repository' } });
        await reviewers();
        await send();
        expect(relayedReviewStarts).toHaveLength(1);
        expect(emittedStarts).toEqual([]);
        expect(reviewRouterPush).not.toHaveBeenCalled();
        expect(opened).not.toHaveBeenCalled();
        expect(modal.alert).not.toHaveBeenCalled();
        expect(input().props.value).toBe('Inspect this');
    });
    it('retains the typed Review refusal and request ID from the Home response', async () => {
        let refusedReviewRequestId: string | undefined;
        answerReviewStart = (_input, requestId) => {
            refusedReviewRequestId = requestId;
            return { ok: false, errorCode: 'permission_denied', error: 'Permission denied', requestId };
        };
        await mount({ intent: 'review', sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' },
            initialActionInput: { scope: 'repository' },
        });
        await reviewers();
        await send('Keep this draft');
        expect(refusedReviewRequestId).toEqual(expect.any(String));
        expect(input().props.value).toBe('Keep this draft');
        expect(reviewRouterPush).not.toHaveBeenCalled();
        const failure = screen.root.findByType(SurfaceStateCard);
        expect(failure.props.reason).toContain(t('errors.permissionDenied'));
        expect(failure.props.diagnosticCode).toBe('permission_denied');
        expect(failure.props.diagnosticDetail).toContain(refusedReviewRequestId);
    });
    it.each([
        ['session', 'accepted'], ['workspace', 'accepted'],
        ['session', 'refused'], ['workspace', 'refused'],
        ['session', 'uncertain'], ['workspace', 'uncertain'],
        ['session', 'run'],
    ] as const)('settles the %s launcher for a %s outcome', async (owner, outcome) => {
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
        const { projectAgentStartDrafts } = await import('@/components/sessions/agents/launch/agentStartDrafts');
        const { createExecutionRunDetailsSurfaceRenderers } = await import('./executionRunDetailsSurfaceRenderers');
        const { createExecutionRunLauncherDetailsTab } = await import('./executionRunLauncherModel');
        const draft = createExecutionRunLauncherDetailsTab(outcome === 'run' ? 'plan' : 'review');
        const scopeId = `${owner}:launcher`;
        const workspace = { machineId: 'machine_1', cwd: '/repo' };
        const target = owner === 'session' ? { sessionId: 'session_1' } : { sessionId: null, workspace };
        const scope = owner === 'session' ? { kind: 'session' as const, sessionId: 'session_1', serverId }
            : { kind: 'workspace' as const, serverId, workspaceRefId: 'workspace_1', machineId: workspace.machineId, rootPath: workspace.cwd };
        let pane!: ReturnType<typeof useAppPaneScope>;
        function Control() { pane = useAppPaneScope(scopeId); return null; }
        const close = (key: string) => pane.closeDetailsTab(key);
        const renderer = createExecutionRunDetailsSurfaceRenderers({ owner, ...target, serverId,
            ...(owner === 'session' ? { closeDetailsTab: close } : {}) })[0]!;
        const element = renderer.render({ tab: { ...draft, isPreview: true, isPinned: false }, scope, region: 'details', active: true,
            descriptor: { surfaceId: 'launcher', resourceKey: draft.key, scope, region: 'details', status: 'available' },
            callbacks: { closeTab: owner === 'workspace' ? close : undefined,
                replaceTab: (key, tab, options) => pane.replaceDetailsTab(key, tab, options) } });
        const details = () => {
            const scopeState = pane.scopeState;
            if (!scopeState) throw new Error('Expected the launcher pane scope');
            return scopeState.details;
        };
        const unsent = () => projectAgentStartDrafts(details()).map(row => row.tabKey);
        if (outcome === 'refused') answerReviewStart = () => ({ ok: false, errorCode: 'permission_denied', error: 'permission_denied' });
        if (outcome === 'uncertain') loseReviewStartAcknowledgement = true;
        screen = await renderScreen(<AppPaneProvider><Control />{element}</AppPaneProvider>);
        await act(async () => { pane.openDetailsTab(draft, { intent: 'preview', start: true }); });
        expect(unsent()).toEqual([draft.key]);
        if (outcome !== 'run') await reviewers(['claude']);
        await send('Inspect the change');
        if (outcome === 'run') {
            expect(details().tabs.map(tab => tab.resource)).toEqual([expect.objectContaining({ kind: 'executionRun', runId: 'run_1' })]);
            expect(unsent()).toEqual([]);
            return;
        }
        expect(relayedReviewStarts).toHaveLength(outcome === 'uncertain' ? 2 : 1);
        if (outcome === 'accepted') {
            expect(reviewRouterPush).toHaveBeenCalledWith(reviewViewRoute(acceptedReviewRound().reviewId, { serverId }));
            expect(details().tabs).toEqual([]);
            expect(unsent()).toEqual([]);
        } else {
            expect(reviewRouterPush).not.toHaveBeenCalled();
            expect(unsent()).toEqual([draft.key]);
            expect(input().props.value).toBe('Inspect the change');
        }
    });
    it('rejects a retained comparison resource with a malformed originating pane', async () => {
        const { createExecutionRunDetailsSurfaceRenderers } = await import('./executionRunDetailsSurfaceRenderers');
        const { createComparisonReviewExecutionRunDraftDetailsTab } = await import('./executionRunLauncherModel');
        const renderer = createExecutionRunDetailsSurfaceRenderers({ owner: 'session', sessionId: 'session_1', serverId })[0]!;
        const tab = createComparisonReviewExecutionRunDraftDetailsTab({ cwd: '/repo', comparison: { kind: 'workingTree' },
            scopeLabel: 'Pending changes', defaultWalkthrough: false });
        const scope = { kind: 'session' as const, sessionId: 'session_1', serverId };
        expect(renderer.canRender({ tab: { ...tab, isPinned: false, isPreview: true, resource: { ...record(tab.resource),
            comparisonReview: { ...record(record(tab.resource).comparisonReview), origin: { scopeId: 42, tab: {} } },
        } }, scope, region: 'details', active: true,
            descriptor: { surfaceId: 'comparison-origin', resourceKey: tab.key, scope, region: 'details', status: 'available' },
            callbacks: {} })).toBe(false);
    });
    it.each([false, true])('opens the accepted Review from the comparison originating pane (walkthrough %s)', async walkthrough => {
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
        const { createSessionScmReviewDetailsTab } = await import('@/components/sessions/panes/details/sessionDetailsTabBuilders');
        const { createComparisonReviewExecutionRunDraftDetailsTab } = await import('./executionRunLauncherModel');
        const { createExecutionRunDetailsSurfaceRenderers } = await import('./executionRunDetailsSurfaceRenderers');
        const scopeId = 'session:comparison-origin';
        const comparison = { kind: 'branch' as const, base: 'main', head: 'HEAD' };
        const originTab = createSessionScmReviewDetailsTab({ comparison, view: 'files', explain: true, evidenceSessionId: 'session_1' });
        const context = { cwd: '/repo', comparison, comparisonId: capturedBranchComparisonId, scopeLabel: 'main → HEAD',
            defaultWalkthrough: walkthrough, origin: { scopeId, tab: originTab } };
        const draft = createComparisonReviewExecutionRunDraftDetailsTab(context);
        let pane!: ReturnType<typeof useAppPaneScope>;
        function Control() { pane = useAppPaneScope(scopeId); return null; }
        const scope = { kind: 'session' as const, sessionId: 'session_1', serverId };
        const surfaceInput = { tab: { ...draft, isPinned: false, isPreview: true }, scope, region: 'details' as const, active: true,
            descriptor: { surfaceId: 'comparison-origin', resourceKey: draft.key, scope, region: 'details' as const, status: 'available' as const },
            callbacks: { replaceTab: (key: string, tab: DetailsTab) => pane.replaceDetailsTab(key, tab) } };
        const renderer = createExecutionRunDetailsSurfaceRenderers({ owner: 'session', sessionId: 'session_1', serverId })[0]!;
        screen = await renderScreen(<AppPaneProvider><Control />{renderer.render(surfaceInput)}</AppPaneProvider>);
        await act(async () => {
            pane.openDetailsTab(originTab, { intent: 'pinned' });
            pane.openDetailsTab(draft, { intent: 'preview', start: true });
        });
        await reviewers(walkthrough ? ['claude', 'codex'] : ['claude']);
        if (walkthrough) {
            await screen.pressByTestIdAsync('review-start-advanced:header');
            await waitFor(() => expect(screen.root.findAllByProps({ testID: 'review-start-narrator' })
                .some(node => Array.isArray(node.props.items) && node.props.items.some((item: { id: string }) => item.id === 'codex'))).toBe(true));
            await act(async () => screen.root.findAllByProps({ testID: 'review-start-narrator' })
                .find(node => typeof node.props.onSelect === 'function')!.props.onSelect('codex'));
            await settle();
        }
        await send();
        expect(relayedReviewStarts).toHaveLength(1);
        await waitFor(() => expect(reviewRouterPush).toHaveBeenCalledWith(reviewViewRoute(acceptedReviewRound().reviewId, { serverId })));
        expect(emittedStarts).toEqual([]);
        expect(relayedReviewStarts[0]).toMatchObject({ comparisonId: capturedBranchComparisonId, changeType: 'all' });
        if (walkthrough) expect(relayedReviewStarts[0]).toMatchObject({ outputs: ['walkthrough'], narrator: { engineId: 'codex' } });
        else expect(relayedReviewStarts[0]?.outputs ?? []).not.toContain('walkthrough');
    });
    it('shows the current Agents when reopening a detached Run picker after the computer changes its registry', async () => {
        const { publishMachineContributionRegistryProjectionInvalidation } = await import('@/sync/ops/machineContributionRegistryProjectionRevision');
        const props = { sessionId: null, intent: 'plan' as const, workspace: { machineId: 'machine_1', cwd: '/repo' } };
        const codex = () => agentRows().find(option => option.testID === 'contextual-start-agent:codex');
        const claude = () => agentRows().find(option => option.testID === 'contextual-start-agent:claude');
        const updatedBackends = { ...backends, codex: { available: false, intents: ['plan'] } };
        backends = { ...backends, claude: { available: false, intents: ['plan'] } };
        await mount(props);
        await waitFor(() => expect(codex()?.disabled).toBe(false));
        expect(claude()?.disabled).toBe(true);
        await screen.unmount();

        backends = updatedBackends;
        await act(async () => publishMachineContributionRegistryProjectionInvalidation({ machineId: 'machine_1', serverId }, 'authority'));

        await mount(props);
        await waitFor(() => expect(codex()?.disabled).toBe(true));
        expect(claude()?.disabled).toBe(false);
    });

    it('keeps the typed draft when the real plan Action refuses every start', async () => {
        startResults.push({ ok: false, error: 'backend_unavailable' });
        const opened = vi.fn();
        await mount({ intent: 'plan', onRunStarted: opened });
        await send();
        expect(emittedStarts[0]).toMatchObject({ intent: 'plan', instructions: 'Inspect this', notifyParentOnCompletion: true });
        expect(opened).not.toHaveBeenCalled();
        expect(input().props.value).toBe('Inspect this');
        expect(screen.findByTestId('execution-run-conversation-error')).not.toBeNull();
        expect(modal.alert).not.toHaveBeenCalled();
    });
    it('keeps a written draft while execution runs are disabled', async () => {
        setSettings({ featureToggles: { 'execution.runs': false } });
        await mount({ intent: 'review' });
        await type('Keep this');
        expect(composer().isSendDisabled).toBe(true);
        expect(input().props.editable).not.toBe(false);
        expect(screen.findByTestId('execution-run-start-blocked')).not.toBeNull();
        expect(input().props.value).toBe('Keep this');
    });

    it('offers the Reviewer role once the Roles catalog answers, never by its raw id before', async () => {
        let release!: () => void;
        rolesGate = new Promise((resolve) => { release = resolve; });
        invalidateRoleCatalog();
        try {
            await mount({ intent: 'review' });
            expect(screen.findByTestId('review-start-role:reviewer')).toBeNull();
        } finally {
            release();
        }
        await vi.waitFor(async () => {
            await settle();
            expect(screen.findByTestId('review-start-role:reviewer')).not.toBeNull();
        });
    });
    it('reads an unanswered Machine as checking, offers no Agent yet, and still names the Session\'s own Agent', async () => {
        let release!: () => void;
        capabilitiesGate = new Promise((resolve) => { release = resolve; });
        await mount();
        expect(screen.getTextContent()).toContain(t('runPage.launcher.checking'));
        expect(screen.getTextContent()).not.toContain(t('runPage.launcher.unavailableReason'));
        expect(screen.getTextContent()).toContain(t('agentInput.agent.claude'));
        expect(agentRows().every((option) => option.disabled === true)).toBe(true);
        release();
        await waitFor(() => expect(screen.findByTestId('execution-run-start-blocked')).toBeNull());
        expect(agentRows().some((option) => option.disabled !== true)).toBe(true);
    });
    it('says the Machine could not be checked, not that it offers nothing, when its capability read fails', async () => {
        capabilitiesFailure = true;
        await mount({ intent: 'review' });
        await waitFor(() => expect(screen.getTextContent()).toContain(t('machineAgents.unknown')));
        expect(screen.getTextContent()).not.toContain(t('runPage.launcher.unavailableReason'));
    });

    it('offers the reviewers of a Machine that comes back online without reopening the screen', async () => {
        // The Home owns this Machine's presence and reports it gone, so its RPCs fail; then the Home reports it back.
        const scope = { serverId, accountId: 'account_1' };
        const report = (active: boolean, activeAt: number) => getStorage().getState().applyMachineActivityUpdates(
            [{ id: 'machine_1', active, activeAt }], { sourceServerId: serverId, sourceAccountId: scope.accountId });
        await publishMachineInventoryForTest(scope, [createMachineFixture({ id: 'machine_1', activeAt: Date.now(),
            presenceProtocolVersion: 1, storageMode: 'plain' })]);
        report(false, Date.now() + 1);
        capabilitiesFailure = true;
        await mount({ intent: 'review' });
        await waitFor(() => expect(screen.findByTestId('execution-run-start-blocked')).not.toBeNull());
        expect(screen.getTextContent()).toContain('agentStart.offline');
        expect(screen.getTextContent()).not.toContain(t('runPage.launcher.checking'));
        expect(composer().isSendDisabled).toBe(true);
        capabilitiesFailure = false;
        await act(async () => report(true, Date.now() + 2));
        await waitFor(() => expect(screen.findByTestId('execution-run-start-blocked')).toBeNull());
        await reviewers();
        await send('Review once it is back');
        expect(relayedReviewStarts).toHaveLength(1);
        expect(relayedReviewStarts[0]!.reviewers).toHaveLength(2);
    });

    it('says a sleeping Machine sleeps and offers the way to start it', async () => {
        const activeAt = Date.now();
        await publishMachineInventoryForTest({ serverId, accountId: 'account_1' }, [createMachineFixture({ id: 'machine_1', activeAt,
            presenceProtocolVersion: 1, storageMode: 'plain', managedInputRuntime: { nativeReady: false, wakeState: null, state: 'asleep' } })]);
        getStorage().getState().applyMachineActivityUpdates([{ id: 'machine_1', active: false, activeAt: activeAt + 1 }],
            { sourceServerId: serverId, sourceAccountId: 'account_1' });
        capabilitiesFailure = true;
        await mount({ intent: 'review' });
        await waitFor(() => expect(screen.getTextContent()).toContain(t('managedPower.asleep')));
        expect(screen.getTextContent()).not.toContain('agentStart.offline');
        // Nothing here says this person may start it, so the way on is the computer's page.
        expect(screen.getTextContent()).toContain(t('runs.openMachine'));
    });

    it.each(['Session', 'folder'] as const)('says a retained Machine is being checked until its Home answers, then offline (%s start)', async placement => {
        // A cold open keeps the Machine's row before its Home has said anything about its presence.
        const scope = { serverId, accountId: 'account_1' };
        const retained = createMachineFixture({ id: 'machine_2', activeAt: Date.now(), presenceProtocolVersion: 1, storageMode: 'plain' });
        const before = getStorage().getState();
        const session = before.sessions.session_1!;
        getStorage().setState({ machines: { ...before.machines, machine_2: retained },
            machineListByServerId: { ...before.machineListByServerId, [serverId]: [...(before.machineListByServerId[serverId] ?? []), retained] },
            sessions: { session_1: { ...session, metadata: { ...session.metadata!, machineId: 'machine_2' } } } });
        let release!: () => void;
        capabilitiesGate = new Promise(resolve => { release = resolve; });
        await mount({ intent: 'review', ...(placement === 'folder' ? { sessionId: null, workspace: { machineId: 'machine_2', cwd: '/repo' } } : {}) });
        await waitFor(() => expect(screen.findByTestId('execution-run-start-blocked')).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('runPage.launcher.checking'));
        expect(screen.getTextContent()).not.toContain('agentStart.offline');
        await act(async () => getStorage().getState().applyMachineActivityUpdates(
            [{ id: 'machine_2', active: false, activeAt: Date.now() + 1 }], { sourceServerId: serverId, sourceAccountId: scope.accountId }));
        await waitFor(() => expect(screen.getTextContent()).toContain('agentStart.offline'));
        expect(screen.getTextContent()).not.toContain(t('runPage.launcher.checking'));
        expect(composer().isSendDisabled).toBe(true);
        release();
    });

    it.each(['codex', 'coderabbit', 'deepsec'] as const)('opens Machine setup from a not-ready Review engine without selecting or starting it (%s)', async engineId => {
        uninstalledAgentId = engineId;
        backends[engineId] = { available: false, intents: ['review'] };
        await mount({ intent: 'review' });
        await showAgentChoices();
        await waitFor(() => expect(screen.findByTestId(`contextual-start-agent:${engineId}`)).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('machineAgents.notOnThisMachineYet'));
        const selected = selectedAgentIds();
        await screen.pressByTestIdAsync(`contextual-start-agent:${engineId}`);
        await waitFor(() => expect(screen.findByTestId(`engine-setup-pane.${engineId}`)).not.toBeNull());
        expect(selectedAgentIds()).toEqual(selected);
        expect(emittedStarts).toEqual([]);
        expect(relayedReviewStarts).toEqual([]);
    });

    it('rechecks a manual installation and keeps the open Review draft until its new reviewer is submitted', async () => {
        uninstalledAgentId = 'codex';
        backends.codex!.available = false;
        await mount({ intent: 'review', initialActionInput: { reviewers: [{ kind: 'engine', engineId: 'claude' }] } });
        const instructions = 'Inspect the existing invoice comparison';
        await type(instructions);
        await showAgentChoices();
        await waitFor(() => expect(screen.findByTestId('contextual-start-agent:codex')).not.toBeNull());
        await screen.pressByTestIdAsync('contextual-start-agent:codex');
        const checkAgain = 'engine-setup.codex.checkAgain';
        await waitFor(() => expect(screen.findByTestId(checkAgain)).not.toBeNull());
        const inventoryReads = () => home.requests.filter(request => request.path === '/v1/actions/review.engines.list').length;
        const oldReads = inventoryReads();
        // The Agent became available on the Machine outside Happier. Only normal Setup Check again reads it.
        uninstalledAgentId = null;
        backends.codex!.available = true;
        const previousCalls = transport.call.mock.calls.length;
        await screen.pressByTestIdAsync(checkAgain);
        const firstRecheck = () => transport.call.mock.calls.slice(previousCalls).map(([request]) => request.method)
            .find(method => method === RPC_METHODS.CAPABILITIES_DETECT || method === AGENT_SIGN_IN_STATUS_RPC_METHOD);
        await vi.waitFor(() => expect(firstRecheck(), 'Check again must detect the Machine installation before refreshing Review inventory')
            .toBe(RPC_METHODS.CAPABILITIES_DETECT));
        await waitFor(() => expect(inventoryReads(), 'the open chooser still holds the old Review inventory').toBe(oldReads + 1));
        expect(input().props.value).toBe(instructions);
        expect(selectedAgentIds()).toEqual([canonicalTargetKey('claude')]);
        const codex = agentRows().find(option => option.testID === 'contextual-start-agent:codex');
        expect(codex).toBeDefined();
        expect(codex?.disabled).not.toBe(true);
        await screen.pressByTestIdAsync('contextual-start-agent:codex');
        await screen.pressByTestIdAsync('contextual-start-agent:claude');
        expect(relayedReviewStarts).toEqual([]);
        await send(instructions);
        expect(relayedReviewStarts).toMatchObject([{ instructions, reviewers: [{ kind: 'engine', engineId: 'codex' }] }]);
    });

    it.each(['coderabbit', 'deepsec'] as const)('names the daemon Review refusal without a MachineAgent row and never selects a fallback (%s)', async engineId => {
        // Captured public Q14 shape: qualified vendor target, enabled/available false,
        // readiness and unavailableCode notInstalled. Its setup catalog can be absent.
        omittedMachineAgentId = engineId;
        backends[engineId] = { available: false, intents: ['review'] };
        await mount({ intent: 'review' });
        await showAgentChoices();
        await waitFor(() => expect(agentRows().find(option => option.testID === `contextual-start-agent:${engineId}`)).toBeDefined());
        const row = agentRows().find(option => option.testID === `contextual-start-agent:${engineId}`)!;
        expect(row.disabled).toBe(true);
        expect(selectedAgentIds()).toEqual([]);
        await screen.pressByTestIdAsync(row.testID!);
        expect(selectedAgentIds()).toEqual([]);
        expect(emittedStarts).toEqual([]);
        expect(relayedReviewStarts).toEqual([]);
        expect(row.subtitle).toContain(t('machineAgents.notInstalled'));
    });

    it('removes a retained unavailable reviewer from its own step without changing another roster', async () => {
        uninstalledAgentId = 'codex';
        backends.codex!.available = false;
        const first = { kind: 'review', reviewers: [{ kind: 'engine', engineId: 'claude' }], instructions: 'Inspect' };
        const person = { kind: 'person', principal: { kind: 'account', accountId: 'alice' }, required: true };
        const second = { kind: 'verify', reviewers: [{ kind: 'engine', engineId: 'codex' }, person], instructions: 'Verify' };
        await mount({ intent: 'review', initialActionInput: { reviewers: first.reviewers, steps: [first, second] } });
        await screen.pressByTestIdAsync('review-start-step:1:header');
        await waitFor(() => expect(screen.findByTestId('contextual-start-agent:codex')).not.toBeNull());
        const codexIsSelected = () => screen.findAllByType(SelectionList).some(node => {
            if (node.props.testID !== 'contextual-start-who') return false;
            const row = node.props.rootStep.sections.flatMap((section: SelectionListSectionDescriptor) =>
                section.kind === 'static' ? section.options : []).find((option: SelectionListOption) =>
                option.testID === 'contextual-start-agent:codex');
            return row !== undefined && node.props.selection.selectedIds.has(row.id);
        });
        await waitFor(() => expect(codexIsSelected()).toBe(true));
        await screen.pressByTestIdAsync('contextual-start-agent:codex');
        const draftKey = composer().launcherDraftKey;
        if (!draftKey) throw new Error('Expected a retained Review draft');
        await waitFor(() => expect(codexIsSelected()).toBe(false));
        await waitFor(() => expect(getSessionDraftDocumentField(getSessionDraftSnapshot(
            { serverId, accountId: 'account_1' }, { kind: 'session', sessionId: 'session_1' })?.document ?? null,
            executionRunLauncherDraftFieldPath(draftKey, 'selection'))?.value).toMatchObject({ actionInput: {
                steps: [first, { ...second, reviewers: [person] }],
            } }));
        expect(emittedStarts).toEqual([]);
        expect(relayedReviewStarts).toEqual([]);
    });

    async function chooseRole(roleId: string) {
        await screen.pressByTestIdAsync('contextual-start-who-accessory');
        await waitFor(() => expect(screen.findByTestId(`roles-rail-option:${roleId}`)).not.toBeNull());
        await screen.pressByTestIdAsync(`roles-rail-option:${roleId}`);
        await settle();
    }
    it('chooses Planner from the real Roles rail and carries roleId through plan admission', async () => {
        await mount({ intent: 'plan' });
        await chooseRole('planner');
        await send();
        expect(emittedStarts[0]).toMatchObject({ intent: 'plan', roleId: 'planner' });
    });
    it('offers only Roles that can take background work', async () => {
        await mount({ intent: 'plan' });
        await screen.pressByTestIdAsync('contextual-start-who-accessory');
        await waitFor(() => expect(screen.findByTestId('roles-rail-option:planner')).not.toBeNull());
        expect(screen.findByTestId('roles-rail-option:builder')).toBeNull();
    });
    describe('a Subagent row of the Session’s crew', () => {
        const codexKey = canonicalTargetKey('codex');
        const row: SessionCrewRowV1 = { rowId: 'scout', as: 'subagent', label: 'Scout', job: 'Read CI failures',
            setup: { kind: 'custom', setup: { ...EMPTY_SESSION_SETUP, preferredAgentTargetKey: codexKey } } };
        /** The Session itself runs Claude, so a start that fell back to its Agent shows. */
        async function openRow(onRunStarted = vi.fn()) {
            const roles = snapshotSessionRolesAtSpawnV1({ roles: {}, crew: { source: { kind: 'session_edit', sessionId: 'session_1' }, rows: [row] } });
            getStorage().setState(state => ({ sessions: { ...state.sessions, session_1: { ...state.sessions.session_1!,
                metadata: { ...state.sessions.session_1!.metadata!, work: { sessionRolesV1: roles } } } } }));
            await mount({ intent: 'delegate', crewRowId: 'scout', heading: 'Scout', onRunStarted });
            await waitFor(() => expect(screen.findByTestId('contextual-start-who')).not.toBeNull());
        }
        const chosenAgent = () => agentRows().filter(option => selectedAgentIds().includes(option.id)).map(option => option.label);

        it('shows the row’s own Setup and leaves the Agent and permission to the Session’s Machine', async () => {
            const opened = vi.fn();
            await openRow(opened);
            expect(chosenAgent()).toEqual([t('crews.customAgent')]);
            await send('Read the last run');
            expect(relayedCrewStarts).toMatchObject([{ sessionId: 'session_1', crewRowId: 'scout', instructions: 'Read the last run' }]);
            for (const field of ['backendTargetKeys', 'modelSelection', 'modelId', 'permissionMode', 'roleId']) {
                expect(relayedCrewStarts[0]).not.toHaveProperty(field);
            }
            expect(emittedStarts).toEqual([]);
            expect(opened).toHaveBeenCalledTimes(1);
        });
        it('sends the Agent the person picks with the row', async () => {
            await openRow();
            await showAgentChoices();
            const claudeKey = canonicalTargetKey('claude');
            await waitFor(() => expect(agentRows().some(option => option.id === claudeKey)).toBe(true));
            await selectEngine(claudeKey);
            expect(chosenAgent()).not.toContain(t('crews.customAgent'));
            await send('Read the last run');
            expect(relayedCrewStarts).toMatchObject([{ crewRowId: 'scout', instructions: 'Read the last run' }]);
            expect((relayedCrewStarts[0]!.backendTargetKeys as string[]).map(canonicalTargetKey)).toEqual([canonicalTargetKey('claude')]);
        });
        it.each([
            { why: 'the row is gone', refusal: { errorCode: 'crew_row_unavailable', error: 'crew_row_unavailable' },
                messages: () => [t('crews.memberGone')] },
            { why: 'its Preset changed', refusal: { errorCode: 'target_unavailable', error: 'Choose another setup',
                details: { code: 'target_unavailable', reason: 'profile_unavailable', presetId: 'preset', presetName: 'Release checks' } },
                messages: () => [t('crews.memberPresetGone', { name: 'Release checks' }), t('crews.chooseSetup')] },
        ])('says $why, opens nothing and keeps the text when the Machine refuses it', async ({ refusal, messages }) => {
            crewStartRefusal = { ok: false, ...refusal, effectAttempted: false };
            const opened = vi.fn();
            await openRow(opened);
            await send('Read the last run');
            for (const message of messages()) expect(screen.getTextContent()).toContain(message);
            expect(opened).not.toHaveBeenCalled();
            expect(input().props.value).toBe('Read the last run');
        });
    });
    it('moves the selected Agent when the chosen role names another Agent', async () => {
        const roles = await createDefaultActionExecutor().execute('roles.list', {}, { serverId, expectedAccountId: 'account_1' });
        expect(roles, JSON.stringify(roles)).toMatchObject({ ok: true });
        await mount({ intent: 'delegate' });
        await showAgentChoices();
        const codex = agentRows().find((option) => option.id.includes('codex'))!;
        roleOverrides = { scout: { roleId: 'scout', engine: { agentTargetKey: canonicalTargetKey(codex.id) } } };
        await refreshPromptLibraryCatalog({ serverId, accountId: 'account_1' });
        invalidateRoleCatalog();
        await settle();
        await chooseRole('scout');
        expect(selectedAgentIds()[0]).toBe(codex.id);
    });
    it('starts a review tool that may change files, and says so on one line by Start', async () => {
        backends.deepsec = { available: true, intents: ['review'] };
        await mount({ intent: 'review', initialActionInput: { reviewers: [
            { kind: 'engine', engineId: 'claude' }, { kind: 'engine', engineId: 'deepsec' }] } });
        await waitFor(() => expect(startFoot()).toBe(t('agentStart.changesFiles', { agent: 'deepsec' })));
        // Its card asks for no Role.
        await screen.pressByTestIdAsync(`contextual-start-change:${agentRows().find(option => option.testID === 'contextual-start-agent:deepsec')!.id}`);
        expect(screen.findAllByType(DropdownMenu).some(menu => menu.props.items.some((item: { title: string }) => item.title === t('roles.rail.manage')))).toBe(false);
        await send();
        expect(relayedReviewStarts[0]!.reviewers).toEqual([{ kind: 'engine', engineId: 'claude' }, expect.objectContaining({ engineId: 'deepsec' })]);
    });
    it('offers the Reviewer role as one ready row of the list, on the Session\'s own Agent, and starts it', async () => {
        await mount({ intent: 'review' });
        await waitFor(() => expect(screen.findByTestId('review-start-role:reviewer')).not.toBeNull());
        await showAgentChoices();
        const roleRows = whoList().props.rootStep.sections.flatMap((section: SelectionListSectionDescriptor) =>
            section.kind === 'static' ? section.options : []).map((row: SelectionListOption) => row.testID);
        expect(roleRows).toContain('review-start-role:reviewer');
        expect(roleRows).not.toContain('review-start-role:judge');
        expect(roleRows).not.toContain('review-start-role:approval_reviewer');
        expect(roleRows).not.toContain('review-start-role:scout');
        expect(roleRows).not.toContain('review-start-role:second_opinion');
        await waitFor(() => expect(startFoot()).toBe(t('agentStart.chips.reviewerNeeded')));
        const selected = () => [...whoList().props.selection.selectedIds];
        expect(selected()).toEqual([]);
        await screen.pressByTestIdAsync('review-start-role:reviewer');
        await settle();
        expect(selected()).toEqual(['review-role:reviewer']);
        // One reviewer reads as one choice: the Agent it runs on is not ticked a second time.
        expect(selectedAgentIds()).toEqual([]);
        expect(screen.findByTestId('execution-run-start-foot')).toBeNull();
        await send();
        expect(relayedReviewStarts[0]!.reviewers).toEqual([{ kind: 'engine', engineId: 'claude', roleId: 'reviewer' }]);
    });
    it('names the implicit Reviewer role while leaving an unchosen roleId absent from the start', async () => {
        await mount({ intent: 'review' });
        await reviewers();
        // The role is asked in the list alone, so the heading has no second menu for it.
        expect(roleLabel()).toBeUndefined();
        await send();
        expect(relayedReviewStarts).toHaveLength(1);
        const relayed = relayedReviewStarts[0]!;
        expect(relayed.reviewers).toHaveLength(2);
        expect(relayed).not.toHaveProperty('roleId');
        for (const reviewer of relayed.reviewers) expect(reviewer).not.toHaveProperty('roleId');
    });
    it('names the review for what it is on the tab and in its heading, and says where it looks instead of which machine', async () => {
        await mount({ intent: 'review', roleId: 'second_opinion', heading: 'Second opinion' });
        const text = screen.getTextContent();
        expect(text).toContain('Second opinion');
        expect(text).not.toContain('runPage.launcher.titles.review');
        expect(text).toContain('runPage.launcher.descriptions.review');
    });
    it('says this folder, not its private id, when the Session works in Happier\'s own folder', async () => {
        const current = getStorage().getState().sessions.session_1!;
        getStorage().setState({ sessions: { session_1: { ...current, metadata: { ...current.metadata!,
            path: '/Users/tester/.happier/sessions/ae25695df0afc126', sessionDirectoryV1: { v: 1, kind: 'managed' } } } } });
        await mount({ intent: 'review' });
        const text = screen.getTextContent();
        expect(text).toContain('runPage.launcher.descriptions.review(folder=agentStart.thisFolder)');
        expect(text).not.toContain('ae25695df0afc126');
    });
    const addReviewStep = async (kind: 'review' | 'verify' | 'try') => {
        await screen.pressByTestIdAsync('review-start-add-step');
        const menu = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'review-start-add-step:list')!;
        await act(async () => { menu.props.onSelect(kind); });
        await settle();
    };
    it('says in its heading who works: reviewers, both, or testers alone', async () => {
        await mount({ intent: 'review' });
        await reviewers(['claude']);
        await addReviewStep('try');
        const lead = () => screen.findByType(ContextualStartLead).props;
        expect(lead()).toMatchObject({ title: 'runPage.launcher.titles.review', description: t('reviewWalkthrough.start.tryIt.description') });
        const menu = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'review-start-step:0:menu:list')!;
        await act(async () => { menu.props.onSelect('remove'); });
        await settle();
        expect(lead().title).toBe(t('reviewWalkthrough.start.tryIt.runQa'));
        expect(lead().description).toMatch(/^reviewWalkthrough\.start\.tryIt\.runQaDescription/);
        expect(startFoot()).toBe(t('reviewWalkthrough.start.tryIt.testerNeeded'));
        // What testers get when the person writes nothing is about trying, not about reading a change.
        expect(composer().emptyInputText).toBe(t('reviewWalkthrough.start.tryIt.defaultInstructions'));
    });
    it('says in its heading that testers go through the whole app when no change is under test', async () => {
        await mount({ intent: 'review', initialActionInput: { scope: 'repository', cwd: '/repo', reviewers: [], steps: [createReviewTryItStep()] } });
        const lead = screen.findByType(ContextualStartLead).props;
        expect(lead.title).toBe('appMap.startTitle');
        expect(lead.description).toMatch(/^appMap\.startLine/);
    });
    it('keeps a Try it step and its app when the draft reopens, and starts what it shows', async () => {
        // A Session keeps its start draft; a Review started without one begins anew.
        await mount({ intent: 'review' });
        await reviewers(['claude']);
        await addReviewStep('try');
        const whoLists = () => screen.findAllByType(SelectionList).filter(node => node.props.testID === 'contextual-start-who');
        const codex = (whoLists()[1]!.props.rootStep.sections as readonly SelectionListSectionDescriptor[])
            .flatMap(section => section.kind === 'static' ? section.options : []).find(row => row.testID === 'contextual-start-agent:codex')!;
        await act(async () => { codex.onSelect!(); });
        await settle();
        // Nothing runs and no address was typed, so the start says what is missing.
        expect(startFoot()).toBe(t('reviewWalkthrough.start.tryIt.notReady'));
        await act(async () => { screen.findByType(ReviewTryItApp).props.onAppChange('http://localhost:5173/'); });
        await settle();
        await screen.unmount();

        await mount({ intent: 'review' });
        // Later steps reopen folded.
        await waitFor(() => expect(screen.findByTestId('review-start-step:1:header')).not.toBeNull());
        await screen.pressByTestIdAsync('review-start-step:1:header');
        await waitFor(() => expect(screen.findByType(ReviewTryItApp).props.appUrl).toBe('http://localhost:5173/'));
        expect([...whoLists().at(-1)!.props.selection.selectedIds]).toHaveLength(1);
        await send('Check the rename');
        expect(relayedReviewStarts).toMatchObject([{ steps: [
            { kind: 'review', reviewers: [{ kind: 'engine', engineId: 'claude' }] },
            { kind: 'try', reviewers: [{ kind: 'model' }], tryIt: { app: { url: 'http://localhost:5173/' }, targets: [{ targetId: 'laptop', kind: 'browser' }] } },
        ] }]);
    });
    it.each(['Run QA', 'Start a review'] as const)('retains the unsent Project %s sheet until a start is accepted', async kind => {
        const { detachedReviewStartSeed } = await import('./prepareExecutionRunLauncherDraft');
        const { readCurrentServerCredentialAccountScopeLifetime } = await import('@/sync/domains/scope/serverCredentialAccountScope');
        const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        if (kind === 'Start a review') {
            const profileId = 'fixture.codex/review';
            reviewProfileIds = { codex: profileId };
            executionRunProfiles = [{
                id: profileId, intent: 'review', title: 'Review', compatibleAgents: ['codex'], available: true,
                sourceCustody: { kind: 'managed', immutableGenerationId: 'generation-1', installSource: 'archive' },
                defaults: { retention: 'resumable', runClass: 'bounded', io: 'streaming' },
                optionsSchema: { type: 'object', additionalProperties: false, properties: {
                    focus: { type: 'string' }, token: { type: 'string' },
                } },
                optionsInputHints: { fields: [
                    { path: 'focus', title: 'Focus', widget: 'text' },
                    { path: 'token', title: 'Token', widget: 'secret' },
                ] },
            }];
        }
        projectWorkspaceRefs = ['a', 'b'].map(key => ({
            id: 'checkout-' + key, serverId, projectKey: 'project-' + key,
            machineId: 'machine_1', rootPath: '/project-' + key, createdAtMs: 1,
        }));
        let project = 'a';
        let entry: typeof kind = kind;
        function ProjectEntry() {
            const open = useOpenExecutionRunLauncherDraft();
            const { binding } = useServerCredentialAccountScopeBinding(serverId);
            return React.createElement('ProjectEntry', { testID: 'project-start-entry', onPress: () => {
                if (!binding?.isCurrent()) return;
                const { scope } = binding;
                const workspace = { machineId: 'machine_1', cwd: '/project-' + project };
                return open(entry === 'Run QA' ? reviewQaStartSeed({ scope, sessionId: null, workspace })
                    : detachedReviewStartSeed(scope, workspace));
            } });
        }
        await loadProjectRows();
        await mount({}, () => <ModalProvider><ProjectEntry /></ModalProvider>);
        const focusId = 'review-start-step:0:focus';
        const focus = () => screen.findHostByTestId(focusId);
        const codex = () => agentRows().find(row => row.testID === 'contextual-start-agent:codex')!;
        const hasCodex = () => [...whoList().props.selection.selectedIds].some(id => id === codex().id || id.startsWith('who:added:'));
        const openOptions = async () => {
            await screen.pressByTestIdAsync('contextual-start-change:' + codex().id);
            const fields = () => screen.findAllByType(ActionInputFields).find(node => node.props.fields.some(
                (field: { widget?: string }) => field.widget === 'secret'));
            await waitFor(() => expect(fields()).toBeDefined());
            return fields()!;
        };
        const open = async () => {
            await screen.pressByTestIdAsync('project-start-entry');
            await waitFor(() => expect(focus()).not.toBeNull());
        };
        const close = async () => {
            // The test host renders the sheet body and footer. The header's × calls this same host callback.
            const config = vi.mocked(Modal.show).mock.lastCall?.[0];
            expect(config?.onRequestClose).toBeTypeOf('function');
            await act(async () => { config?.onRequestClose?.(); });
            await waitFor(() => expect(focus()).toBeNull());
        };
        const expectEmpty = () => {
            expect(focus()?.props.value ?? '').toBe('');
            expect(hasCodex()).toBe(false);
        };

        await open();
        expectEmpty();
        await act(async () => screen.changeTextByTestId(focusId, 'Check save and reload'));
        await selectEngine(codex().id);
        if (kind === 'Run QA') {
            await act(async () => screen.findByType(ReviewTryItApp).props.onAppChange('http://localhost:5173/'));
        } else {
            const fields = await openOptions();
            await act(async () => fields.props.onPatch({ focus: 'Storage', token: 'discard this private value' }));
            expect(fields.props.input).toMatchObject({ focus: 'Storage', token: 'discard this private value' });
        }
        expect(hasCodex()).toBe(true);
        await close();

        project = 'b';
        await open();
        expectEmpty();
        await close();
        project = 'a';
        entry = kind === 'Run QA' ? 'Start a review' : 'Run QA';
        await open();
        expectEmpty();
        await close();

        entry = kind;
        await open();
        expect(focus()?.props.value).toBe('Check save and reload');
        expect(hasCodex()).toBe(true);
        if (kind === 'Run QA') {
            expect(screen.findByType(ReviewTryItApp).props.appUrl).toBe('http://localhost:5173/');
        } else {
            const fields = await openOptions();
            expect(fields.props.input).toEqual({ focus: 'Storage' });
            await screen.pressByTestIdAsync('contextual-start-change:' + codex().id);
        }
        answerReviewStart = () => ({ ok: false, errorCode: 'permission_denied', error: 'permission_denied' });
        await waitFor(() => expect(screen.findByTestId('review-start-footer-start')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('review-start-footer-start');
        await waitFor(() => expect(screen.getTextContent()).toContain(t('errors.permissionDenied')));
        await close();
        await open();
        expect(focus()?.props.value).toBe('Check save and reload');
        expect(hasCodex()).toBe(true);

        answerReviewStart = acceptedReviewStart;
        await waitFor(() => expect(screen.findByTestId('review-start-footer-start')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('review-start-footer-start');
        await waitFor(() => expect(reviewRouterPush).toHaveBeenCalledExactlyOnceWith(reviewViewRoute(acceptedReviewRound().reviewId, { serverId })));
        await open();
        expectEmpty();
        await act(async () => screen.changeTextByTestId(focusId, 'Previous sign-in draft'));
        await close();

        const firstLifetime = readCurrentServerCredentialAccountScopeLifetime(serverId);
        if (!firstLifetime) throw new Error('Expected the signed-in Account');
        async function signIn(accountId: string) {
            await act(async () => { await home.switchAccount('home', accountId); });
            await waitFor(() => expect(readCurrentServerCredentialAccountScopeLifetime(serverId)?.scope).toEqual({ serverId, accountId }));
            await loadProjectRows();
        }
        await signIn('account_2');
        expect(firstLifetime.isCurrent()).toBe(false);
        await open();
        expect(focus()?.props.value ?? '').toBe('');
        await close();
        await signIn('account_1');
        await open();
        expect(focus()?.props.value ?? '').toBe('');
    });

    it.each(['accepted', 'refused'] as const)('starts Run QA from a Session in the sheet, beside an unsent ordinary Review (%s)', async outcome => {
        if (outcome === 'refused') answerReviewStart = () => ({ ok: false, errorCode: 'permission_denied', error: 'permission_denied' });
        const scope = { serverId, accountId: 'account_1' };
        writeExistingSessionDraft({ scope, sessionId: 'session_1',
            patch: { executionRunLauncher: { key: 'review', patch: { text: 'Check the migration' } } } });
        let asked: Readonly<{ instructions?: string; address?: string }> = { instructions: 'Save and reload.', address: 'http://localhost:5173/' };
        function RunQaEntry() {
            const open = useOpenExecutionRunLauncherDraft();
            return React.createElement('RunQaEntry', { testID: 'run-qa-entry', onPress: () => open(reviewQaStartSeed({ scope, sessionId: 'session_1', ...asked })) });
        }
        await mount({}, () => <ModalProvider><RunQaEntry /></ModalProvider>);
        const whatToCheck = () => screen.findHostByTestId('review-start-step:0:focus');
        const unsentWords = () => readRetainedRunQaWords(getSessionDraftSnapshot(scope, { kind: 'session', sessionId: 'session_1' })?.document ?? null);
        const openSheet = async () => {
            await screen.pressByTestIdAsync('run-qa-entry');
            await waitFor(() => expect(whatToCheck()?.props.value).toBe('Save and reload.'));
        };
        // What the sheet shows a person: each chosen tester's row, ticked, with its name and sizes, and the app.
        const shown = () => ({ testers: whoList().props.rootStep.sections.flatMap((section: SelectionListSectionDescriptor) => section.kind === 'static' ? section.options : [])
            .filter((option: SelectionListOption) => option.id.startsWith('who:added:'))
            .map((option: SelectionListOption) => ({ name: option.label, line: option.subtitle, ticked: whoList().props.selection.selectedIds.has(option.id) })),
        app: screen.findByType(ReviewTryItApp).props.appUrl });
        await openSheet();
        await selectEngine(agentRows().find(row => row.testID === 'contextual-start-agent:codex')!.id);
        await screen.pressByTestIdAsync('second-opinion.change-model');
        const sizes = () => screen.findAllByType(DropdownMenu).find(node => node.props.itemTrigger?.itemProps?.testID === 'review-start-tester:0:sizes')!;
        await waitFor(() => expect(sizes()).toBeDefined());
        await act(async () => { sizes().props.onSelect('phone'); });
        await waitFor(() => expect(screen.findByTestId('review-start-footer-start')?.props.disabled).toBe(false));
        await waitFor(() => expect(shown()).toEqual({ app: 'http://localhost:5173/', testers: [{ ticked: true, name: expect.stringMatching(/codex/i),
            line: expect.stringContaining(t('reviewWalkthrough.start.tryIt.sizeCount', { count: 2 })) }] }));
        const filledIn = shown();
        await screen.pressByTestIdAsync('review-start-footer-start');
        await waitFor(() => expect(relayedReviewStarts).toMatchObject([{ steps: [{ kind: 'try', instructions: 'Save and reload.',
            reviewers: [{ kind: 'model' }], tryIt: { app: { url: 'http://localhost:5173/' } } }] }]));
        if (outcome === 'accepted') {
            // The sheet makes way for the Review page, where the test runs.
            await waitFor(() => expect(reviewRouterPush).toHaveBeenCalledExactlyOnceWith(reviewViewRoute(acceptedReviewRound().reviewId, { serverId })));
            expect(whatToCheck()).toBeNull();
            expect(unsentWords()).toBe('');
        } else {
            await waitFor(() => expect(screen.getTextContent()).toContain(t('errors.permissionDenied')));
            expect(whatToCheck()?.props.value).toBe('Save and reload.');
            expect(reviewRouterPush).not.toHaveBeenCalled();
            await screen.pressByTestIdAsync('review-execution-run-launch-cancel');
            await waitFor(() => expect(whatToCheck()).toBeNull());
            expect(unsentWords()).toBe('Save and reload.');
            asked = {};
            await openSheet();
            // Everything chosen before is in sight again, and it is what starts. The Agent's name is read anew.
            await waitFor(() => expect(shown()).toEqual(filledIn));
            await waitFor(() => expect(screen.findByTestId('review-start-footer-start')?.props.disabled).toBe(false));
            await screen.pressByTestIdAsync('review-start-footer-start');
            await waitFor(() => expect(relayedReviewStarts).toHaveLength(2));
            expect(relayedReviewStarts[1]!.steps).toEqual(relayedReviewStarts[0]!.steps);
        }
        expect(getSessionDraftDocumentField(getSessionDraftSnapshot(scope, { kind: 'session', sessionId: 'session_1' })?.document ?? null,
            executionRunLauncherDraftFieldPath('review', 'text'))?.value).toBe('Check the migration');
    });
    it.each([
        ['a commit', { kind: 'commit', commit: 'd'.repeat(40) }],
        ['a branch against its base', { kind: 'branch', base: 'main', head: 'feature/selected' }],
    ] as const)('starts Run QA on %s chosen in a Project\'s Changes, in the sheet', async (_name, chosen) => {
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
        const { WorkspaceScmReviewDetailsView } = await import('@/components/projects/panes/details/views/WorkspaceScmReviewDetailsView');
        const { WorkspaceScmReviewBody } = await import('@/components/projects/scm/WorkspaceScmReviewBody');
        const capturedSources: unknown[] = [];
        const fallback = transport.call.getMockImplementation()!;
        transport.call.mockImplementation(async request => {
            if (request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) return fallback(request);
            const source = ScmComparisonCaptureInputSchema.parse(request.payload).source ?? chosen;
            capturedSources.push(source);
            return ScmComparisonCaptureOutputSchema.parse({ success: true, metadata: { source, sourceKey: capturedBranchComparisonId },
                comparison: { id: capturedBranchComparisonId, source, repository: { rootPath: '/repo' }, endpoints: { before: 'before-head', after: 'after-head' },
                    inventory: { state: 'complete', reasons: [], files: [{ path: 'src/chosen.ts', changeKind: 'modified', binary: false, generated: false,
                        lockfile: false, linesAdded: 1, linesRemoved: 1, occurrences: [], evidence: { state: 'available',
                            unifiedDiff: 'diff --git a/src/chosen.ts b/src/chosen.ts\n--- a/src/chosen.ts\n+++ b/src/chosen.ts\n@@ -1 +1 @@\n-before\n+after\n' } }] } } });
        });
        const scopeId = 'project:run-qa';
        let pane!: ReturnType<typeof useAppPaneScope>;
        function Control() { pane = useAppPaneScope(scopeId); return null; }
        await mount({}, () => <ModalProvider><AppPaneProvider><Control />
            <WorkspaceScmReviewDetailsView scopeId={scopeId} machineId="machine_1" rootPath="/repo" comparison={chosen} view="files" serverId={serverId} />
        </AppPaneProvider></ModalProvider>);
        // Supply the viewport's measured demand at the renderer boundary.
        await act(async () => { screen.findByType(WorkspaceScmReviewBody).props.onVisibleFileRowCountChange(2); });
        await waitFor(() => expect(screen.findByType(WorkspaceScmReviewBody).props).toMatchObject({ fileCount: 1, reviewDisabled: false }));
        const { scopeLabel } = screen.findByType(WorkspaceScmReviewBody).props;
        const isRunQa = (item: { testID?: string }) => item.testID === 'scm-comparison-run-qa';
        const menu = screen.findAllByType(DropdownMenu).find(node => node.props.items.some(isRunQa))!;
        await act(async () => { menu.props.onSelect(menu.props.items.find(isRunQa).id); });
        await waitFor(() => expect(screen.findByTestId('review-start-subject-field')).not.toBeNull());
        expect(pane.scopeState?.details?.tabs ?? []).toEqual([]);
        expect(screen.findByTestId('review-start-subject-field')!.findAll(node => typeof node.type === 'string')
            .flatMap(node => node.children.filter(child => typeof child === 'string')).join(' ')).toContain(scopeLabel);
        await selectEngine(agentRows().find(row => row.testID === 'contextual-start-agent:codex')!.id);
        await act(async () => { screen.findByType(ReviewTryItApp).props.onAppChange('http://localhost:5173/'); });
        await waitFor(() => expect(screen.findByTestId('review-start-footer-start')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('review-start-footer-start');
        await waitFor(() => expect(relayedReviewStarts).toMatchObject([{ comparisonId: capturedBranchComparisonId, cwd: '/repo',
            steps: [{ kind: 'try', reviewers: [{ kind: 'model' }], tryIt: { app: { url: 'http://localhost:5173/' } } }] }]));
        expect(relayedReviewStarts[0]?.sessionId ?? null).toBeNull();
        expect(capturedSources[0]).toMatchObject(chosen);
        await waitFor(() => expect(reviewRouterPush).toHaveBeenCalledExactlyOnceWith(reviewViewRoute(acceptedReviewRound().reviewId, { serverId })));
        expect(screen.findByTestId('review-start-subject-field')).toBeNull();
        // The ordinary Review of the same comparison keeps its pane.
        await screen.pressByTestIdAsync('scm-comparison-start-review');
        expect(pane.scopeState?.details?.tabs.map(tab => tab.kind)).toEqual(['executionRunLauncher']);
    });
    async function featureSuggestionFixture(empty = false, unreadableFiles: string[] = []) {
        const { ReviewStartBody } = await import('./ReviewStartBody');
        const pages = ['basket', 'receipt', 'export', 'search'].map(name => ({ name, title: name.toUpperCase(), way: [], tests: [],
            ...(name === 'basket' ? { picture: { file: 'basket.png' } } : {}) }));
        const inputs: unknown[] = [];
        const stopped: unknown[] = [];
        let changedFile = 'src/basket.ts';
        const pinnedSource = { kind: 'branch', base: 'main', head: 'HEAD' } as const;
        const pinnedReads: unknown[] = [];
        let answer = Promise.resolve<unknown>({ features: [
            { name: 'outside', reason: 'Unknown' }, { name: 'basket', reason: 'Changed basket' },
            { name: 'basket', reason: 'Duplicate' }, { name: 'receipt', reason: 'Also affected' },
            { name: 'export', reason: 'Export reaches the change' }, { name: 'search', reason: 'Fourth valid' },
        ] });
        let failStart = false;
        const rpc = transport.call.getMockImplementation()!;
        const refreshBoundary = async (request: RpcRequest) => {
            if (request.method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) {
                const input = ScmComparisonCaptureInputSchema.parse(request.payload);
                pinnedReads.push(input);
                const cursor = input.projection?.kind === 'index' ? input.projection.cursor : undefined;
                if (input.comparisonId !== capturedBranchComparisonId || cursor === undefined) return rpc(request);
                return ScmComparisonCaptureOutputSchema.parse({ success: true,
                    comparison: {
                        id: capturedBranchComparisonId, source: pinnedSource, repository: { rootPath: '/repo' }, endpoints: {},
                        inventory: { state: 'complete', reasons: [], files: [{
                            path: cursor === 0 ? 'src/pinned.ts' : 'src/second.ts', changeKind: 'modified',
                            binary: false, generated: false, lockfile: false, occurrences: [],
                            evidence: { state: 'deferred', reason: 'index' },
                        }] },
                    },
                    metadata: { source: pinnedSource, sourceKey: capturedBranchComparisonId },
                    page: { totalFiles: 2, nextCursor: cursor === 0 ? 1 : null },
                });
            }
            if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) {
                const response = ScmStatusSnapshotResponseSchema.parse(await rpc(request));
                return { ...response, snapshot: { ...response.snapshot!, entries: [
                    { path: changedFile, kind: 'modified', includeStatus: ' ', pendingStatus: 'M', hasPendingDelta: true },
                ] } };
            }
            if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_WAIT) {
                const runId = record(request.payload).runId;
                return { ok: true, status: 'succeeded', result: { run: { runId, callId: `call_${runId}`, sidechainId: `side_${runId}`,
                    intent: 'task', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, status: 'succeeded',
                    permissionMode: 'no_tools', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
                    startedAtMs: 1, finishedAtMs: 2 }, latestToolResult: await answer } };
            }
            if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP) {
                stopped.push(request.payload);
                return { ok: true, status: 'cancelled' };
            }
            return rpc(request);
        };
        transport.call.mockImplementation(refreshBoundary);
        readSuggestionStart = input => {
            inputs.push(input);
            return failStart ? { ok: false, errorCode: 'execution_run_invalid_action_input', error: 'Unknown task' } : started('qa-feature-suggestions');
        };
        projectWorkspaceRefs = [{ id: 'qa-checkout', serverId, projectKey: 'qa-project',
            machineId: 'machine_1', rootPath: '/repo', createdAtMs: 1 }];
        const readMap = vi.fn(() => ({ state: 'ready', pages: empty ? [] : pages, unreadable: unreadableFiles.length, unreadableFiles }));
        answerAppMap = readMap;
        await loadProjectRows();
        const open = async (explicitComparison: boolean | 'pinned' = true) => {
            const comparisonReview = explicitComparison === 'pinned'
                ? { cwd: '/repo', comparison: pinnedSource, comparisonId: capturedBranchComparisonId,
                    scopeLabel: 'main → HEAD', defaultWalkthrough: false }
                : explicitComparison ? { cwd: '/repo', comparison: { kind: 'workingTree' as const },
                    scopeLabel: 'Working tree', defaultWalkthrough: false } : undefined;
            await mount({ intent: 'review', workspace: { machineId: 'machine_1', cwd: '/repo' }, comparisonReview });
            await reviewers(['claude']);
            await addReviewStep('try');
        };
        const selection = () => (screen.findByType(ReviewStartBody).props as React.ComponentProps<typeof ReviewStartBody>).featureSelection!;
        const close = async () => { await act(async () => screen.unmount()); };
        const defer = () => {
            let resolve!: (value: unknown) => void;
            answer = new Promise(settle => { resolve = settle; });
            return () => resolve({ features: [{ name: 'basket', reason: 'Changed basket' }] });
        };
        return { pages, open, close, selection, inputs, stopped, defer, readMap, pinnedReads,
            fail: () => { failStart = true; }, changeFile: (value: string) => { changedFile = value; } };
    }

    it('suggests at most three known features once per changed names and map across reopening', async () => {
        const fixture = await featureSuggestionFixture();
        await fixture.open();
        await waitFor(() => expect(fixture.selection().chosen.map(feature => feature.name)).toEqual(['basket', 'receipt', 'export']));
        expect(fixture.inputs).toEqual([expect.objectContaining({ permissionMode: 'no_tools', workspaceWrites: 'deny',
            intentInput: expect.objectContaining({ taskId: 'qa_feature_suggestion',
                input: { pages: fixture.pages.map(({ name, title }) => ({ name, title })), changedFiles: ['src/basket.ts'] } }),
        })]);
        expect(fixture.inputs[0]).not.toHaveProperty('backendTarget');
        // The page's own picture is read from the chosen project; a page without one has nothing of the kind.
        expect(fixture.selection().faceOf('basket')).toEqual({ kind: 'saved', worksWhen: undefined, source: { kind: 'workspace', filePath: '.happier/app/basket.png',
            scope: { serverId, machineId: 'machine_1', rootPath: '/repo' } } });
        expect(fixture.selection().faceOf('receipt')).toBeNull();
        await fixture.close();
        await fixture.open();
        await waitFor(() => expect(fixture.selection().chosen.map(feature => feature.name)).toEqual(['basket', 'receipt', 'export']));
        expect(fixture.inputs).toHaveLength(1);
        await fixture.close();
        fixture.changeFile('src/receipt.ts');
        await fixture.open();
        await waitFor(() => expect(fixture.inputs).toHaveLength(2));
        expect(fixture.inputs[1]).toMatchObject({ intentInput: { input: { changedFiles: ['src/receipt.ts'] } } });
        await fixture.close();
        fixture.pages[0]!.title = 'Shopping basket';
        await fixture.open();
        await waitFor(() => expect(fixture.selection().chosen[0]?.title).toBe('Shopping basket'));
        expect(fixture.inputs).toHaveLength(3);
        expect(fixture.pinnedReads).toEqual([]);
    });

    it('reads both pages of a retained comparison for the feature suggestion', async () => {
        const fixture = await featureSuggestionFixture();
        await fixture.open('pinned');
        await waitFor(() => expect(fixture.selection().chosen[0]?.name).toBe('basket'));
        expect(fixture.inputs).toMatchObject([{ intentInput: { input: { changedFiles: ['src/pinned.ts', 'src/second.ts'] } } }]);
        expect(fixture.pinnedReads).toEqual([0, 1].map(cursor =>
            ScmComparisonCaptureInputSchema.parse({ cwd: '/repo', sessionId: 'session_1', comparisonId: capturedBranchComparisonId,
                projection: { kind: 'index', cursor } })));
    });

    it('cancels the accepted feature suggestion when Start closes and asks again on reopening', async () => {
        const fixture = await featureSuggestionFixture();
        const resolve = fixture.defer();
        await fixture.open();
        await waitFor(() => expect(fixture.selection().suggesting).toBe(true));
        await waitFor(() => expect(transport.call.mock.calls.some(([request]) => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_WAIT)).toBe(true));
        await fixture.close();
        await waitFor(() => expect(fixture.stopped).toEqual([expect.objectContaining({ runId: 'qa-feature-suggestions' })]));
        resolve();
        await fixture.open();
        await waitFor(() => expect(fixture.selection().chosen.map(feature => feature.name)).toEqual(['basket']));
        expect(fixture.inputs).toHaveLength(2);
    });

    it.each(['person', 'start'] as const)('leaves choices alone when %s wins before a feature suggestion', async winner => {
        const fixture = await featureSuggestionFixture();
        const resolve = fixture.defer();
        await fixture.open(winner === 'person');
        await waitFor(() => expect(fixture.inputs).toHaveLength(1));
        if (winner === 'person') {
            await act(async () => fixture.selection().add('receipt'));
        } else {
            const tester = screen.findAllByType(SelectionList).filter(node => node.props.testID === 'contextual-start-who')[1]!;
            const codex = (tester.props.rootStep.sections as readonly SelectionListSectionDescriptor[])
                .flatMap(section => section.kind === 'static' ? section.options : []).find(row => row.testID === 'contextual-start-agent:codex')!;
            await act(async () => { codex.onSelect!(); });
            await act(async () => { screen.findByType(ReviewTryItApp).props.onAppChange('http://localhost:5173/'); });
            await send('Try what changed', false);
            await waitFor(() => expect(relayedReviewStarts).toHaveLength(1));
            expect(relayedReviewStarts[0]?.steps?.find(step => step.kind === 'try')).not.toHaveProperty('tryIt.chosenFeatures');
        }
        await act(async () => resolve());
        if (winner === 'person') {
            expect(fixture.selection().chosen).toEqual([{ name: 'receipt', title: 'RECEIPT', reason: 'added_by_person' }]);
        }
    });

    it('starts with what the person chose while features are still being suggested', async () => {
        const fixture = await featureSuggestionFixture();
        const resolve = fixture.defer();
        await fixture.open(false);
        await waitFor(() => expect(screen.findByTestId('review-start-features:suggesting')).not.toBeNull());
        const tester = screen.findAllByType(SelectionList).filter(node => node.props.testID === 'contextual-start-who')[1]!;
        const codex = (tester.props.rootStep.sections as readonly SelectionListSectionDescriptor[])
            .flatMap(section => section.kind === 'static' ? section.options : []).find(row => row.testID === 'contextual-start-agent:codex')!;
        await act(async () => { codex.onSelect!(); });
        await act(async () => { screen.findByType(ReviewTryItApp).props.onAppChange('http://localhost:5173/'); });
        for (const name of ['receipt', 'export']) {
            await screen.pressByTestIdAsync('review-start-features:more');
            await screen.pressByTestIdAsync(`review-start-features:add:${name}`);
        }
        await screen.pressByTestIdAsync('review-start-features:remove:receipt');
        await send('Try what changed', false);
        await waitFor(() => expect(relayedReviewStarts).toHaveLength(1));
        expect(relayedReviewStarts).toMatchObject([{ steps: [{ kind: 'review' }, { kind: 'try',
            tryIt: { chosenFeatures: [{ name: 'export', title: 'EXPORT', reason: 'added_by_person' }] } }] }]);
        await act(async () => resolve());
    });

    it.each(['empty map', 'unsupported daemon'] as const)('keeps Start quiet with %s', async mode => {
        const fixture = await featureSuggestionFixture(mode === 'empty map');
        fixture.fail();
        await fixture.open();
        if (mode === 'empty map') {
            await waitFor(() => expect(fixture.readMap).toHaveBeenCalledTimes(1));
            expect(fixture.selection().pages).toEqual([]);
            expect(screen.findHostByTestId('review-start-features')).toBeNull();
            expect(fixture.inputs).toHaveLength(0);
        } else {
            await waitFor(() => expect(fixture.inputs).toHaveLength(1));
            await waitFor(() => expect(fixture.selection().suggesting).toBe(false));
            expect(fixture.selection().chosen).toEqual([]);
            await act(async () => fixture.selection().add('receipt'));
            expect(fixture.selection().chosen).toEqual([{ name: 'receipt', title: 'RECEIPT', reason: 'added_by_person' }]);
            await fixture.close();
            await fixture.open();
            await waitFor(() => expect(fixture.selection().pages).toEqual(fixture.pages));
            expect(fixture.inputs).toHaveLength(1);
        }
    });

    it('names unreadable pages at Review Start when none of the catalog can be read', async () => {
        const fixture = await featureSuggestionFixture(true, ['missing.md', 'broken.md']);
        await fixture.open();
        await waitFor(() => expect(screen.getTextContent()).toContain('broken.md'));
        expect(screen.getTextContent()).toContain('missing.md');
        expect(screen.getTextContent()).toContain(t('reviewWalkthrough.start.countedFiles', { count: 2 }));
        expect(fixture.inputs).toHaveLength(0);
    });

    it('names the one page that can’t be read at Review Start and says that the others are shown', async () => {
        const fixture = await featureSuggestionFixture(false, ['broken.md']);
        await fixture.open();
        await waitFor(() => expect(screen.getTextContent()).toContain(t('appMap.unreadOne', { file: 'broken.md' })));
        await waitFor(() => expect(screen.getTextContent()).toContain(t('appMap.unreadOthers')));
        await waitFor(() => expect(fixture.selection().pages).toEqual(fixture.pages));
    });

    it.each(['refused', 'broken answer'] as const)('says at Review Start that the map can’t be read (%s), and reads it again on Try again', async mode => {
        const fixture = await featureSuggestionFixture();
        let failing = true;
        answerAppMap = () => !failing ? { state: 'ready', pages: fixture.pages, unreadable: 0 }
            : mode === 'refused' ? { ok: false, errorCode: 'permission_denied', error: 'permission_denied' } : { state: 'unexpected' };
        await fixture.open();
        await waitFor(() => expect(screen.getTextContent()).toContain(t('appMap.unread')));
        expect(screen.getTextContent()).not.toContain('permission_denied');
        expect(fixture.inputs).toHaveLength(0);
        failing = false;
        await screen.pressByTestIdAsync('review-start-features:unread-action');
        await waitFor(() => expect(fixture.selection().pages).toEqual(fixture.pages));
        expect(screen.getTextContent()).not.toContain(t('appMap.unread'));
    });

    it.each(['plugin_disabled', 'plugin_action_unavailable', 'contributed_action_unavailable'])('says nothing about a map at Review Start where QA isn’t there (%s)', async errorCode => {
        const fixture = await featureSuggestionFixture();
        const refuse = vi.fn(() => ({ ok: false, errorCode, error: errorCode }));
        answerAppMap = refuse;
        await fixture.open();
        await waitFor(() => expect(refuse).toHaveBeenCalled());
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        expect(screen.getTextContent()).not.toContain(t('appMap.unread'));
        expect(fixture.selection().pages).toEqual([]);
    });

    it('passes features chosen by hand from the checkout map to Review Start', async () => {
        const { ReviewStartBody } = await import('./ReviewStartBody');
        const page = (name: string, title: string) => ({ name, title, way: [], tests: [] });
        const pages = [page('basket', 'Basket'), page('receipt', 'Receipt'), page('export', 'Export'),
            page('filter', 'Filter'), page('search', 'Search')];
        projectWorkspaceRefs = [{ id: 'qa-checkout', serverId, projectKey: 'qa-project',
            machineId: 'machine_1', rootPath: '/repo', createdAtMs: 1 }];
        answerAppMap = vi.fn(input => {
            expect(input).toEqual({ workspaceId: 'qa-checkout', machineId: 'machine_1' });
            return { state: 'ready', pages, unreadable: 0 };
        });
        await loadProjectRows();
        await mount({ intent: 'review', workspace: { machineId: 'machine_1', cwd: '/repo' } });
        const selection = () => screen.findByType(ReviewStartBody).props.featureSelection;
        expect(answerAppMap).not.toHaveBeenCalled();
        await reviewers(['claude']);
        await addReviewStep('try');
        await waitFor(() => expect(selection()?.pages).toEqual(pages));
        const tester = screen.findAllByType(SelectionList).filter(node => node.props.testID === 'contextual-start-who')[1]!;
        const codex = (tester.props.rootStep.sections as readonly SelectionListSectionDescriptor[])
            .flatMap(section => section.kind === 'static' ? section.options : []).find(row => row.testID === 'contextual-start-agent:codex')!;
        await act(async () => { codex.onSelect!(); });
        await act(async () => { screen.findByType(ReviewTryItApp).props.onAppChange('http://localhost:5173/'); });
        await act(async () => {
            for (const { name } of pages) selection()!.add(name);
            selection()!.add('not-on-the-map');
            selection()!.add('basket');
            selection()!.remove('receipt');
        });
        const expected = pages.filter(item => item.name !== 'receipt').map(({ name, title }) => ({ name, title, reason: 'added_by_person' }));
        expect(selection()).toMatchObject({ chosen: expected, suggesting: false });
        expect(answerAppMap).toHaveBeenCalledTimes(1);
        await send('Try what changed');
        expect(relayedReviewStarts).toMatchObject([{ steps: [{ kind: 'review' }, { kind: 'try', tryIt: { chosenFeatures: expected } }] }]);
    });

    it('authors independent review steps in the live launcher and retains them when folded', async () => {
        await mount({ intent: 'review' });
        await reviewers(['claude']);
        await addReviewStep('verify');
        expect(screen.findByTestId('review-start-step:1:header')).not.toBeNull();
        const lists = screen.findAllByType(SelectionList).filter(node => node.props.testID === 'contextual-start-who');
        expect(lists).toHaveLength(2);
        const second = lists[1]!;
        const rows: SelectionListOption[] = second.props.rootStep.sections.flatMap((section: SelectionListSectionDescriptor) => section.kind === 'static' ? section.options : []);
        await act(async () => { rows.find(row => row.testID === 'contextual-start-agent:codex')!.onSelect?.(); });
        expect(selectedAgentIds()).toHaveLength(1);
        expect([...screen.findAllByType(SelectionList).filter(node => node.props.testID === 'contextual-start-who')[1]!.props.selection.selectedIds]).toHaveLength(1);
        await screen.pressByTestIdAsync('review-start-step:1:header');
        await screen.pressByTestIdAsync('review-start-step:1:header');
        expect([...screen.findAllByType(SelectionList).filter(node => node.props.testID === 'contextual-start-who')[1]!.props.selection.selectedIds]).toHaveLength(1);
        const step = (index: number) => screen.findAllByType(SelectionList).filter(node => node.props.testID === 'contextual-start-who')[index]!;
        const reviewer = step(1).props.rootStep.sections.flatMap((section: SelectionListSectionDescriptor) =>
            section.kind === 'static' ? section.options : []).find((row: SelectionListOption) => row.testID === 'review-start-role:reviewer');
        await act(async () => { reviewer!.onSelect!(); });
        expect([...step(1).props.selection.selectedIds]).toContain('review-role:reviewer');
        expect([...step(0).props.selection.selectedIds]).toHaveLength(1);
        expect(selectedAgentIds()).toHaveLength(1);
        expect(relayedReviewStarts).toEqual([]);
    });
    it('heads the review engine choices in the mounted Who picker', async () => {
        await mount({ intent: 'review' });
        await showAgentChoices();
        await waitFor(() => expect(agentRows().length).toBeGreaterThan(0));
        const engineSection = (whoList().props.rootStep.sections as readonly SelectionListSectionDescriptor[])
            .find(section => section.kind === 'static' && section.options.some(
                option => option.testID?.startsWith('contextual-start-agent:')));
        expect(engineSection?.title).toBe(t('session.collaboration.discussion.controls.whoFilterEngines'));
        await reviewers(['claude']);
        expect(selectedAgentIds()).toHaveLength(1);
    });
    it('edits a mixed review roster through the shared Who picker without dropping its Session or engine', async () => {
        await mount({ intent: 'review', initialActionInput: { reviewers: [
            { kind: 'engine', engineId: 'claude' },
            { kind: 'session', session: { serverId, sessionId: 'session_1' } },
            { kind: 'person', principal: { kind: 'account', accountId: 'alice' }, required: true },
        ] } });
        await waitFor(() => expect(screen.findByTestId('discussion-invite-person-alice')).not.toBeNull());
        const selected = () => [...screen.findAllByType(SelectionList)
            .find(node => node.props.testID === 'contextual-start-who')!.props.selection.selectedIds];
        expect(selected()).toContain('account:alice');
        expect(selected()).toHaveLength(3);
        await screen.pressByTestIdAsync('discussion-invite-person-alice');
        await waitFor(() => expect(selected()).not.toContain('account:alice'));
        expect(selected()).toHaveLength(2);
        expect(selectedAgentIds()).toHaveLength(1);
        expect(relayedReviewStarts).toEqual([]);
    });
    it.each(['review', 'plan', 'delegate', undefined] as const)('reports attachment support for a %s start through the mounted composer', async intent => {
        await mount({ intent });
        const input = screen.root.findByType(Reflect.get(AgentInput, 'type'));
        const snapshot = readComposerPresentationSnapshot(input.props.composerRef);
        expect(ComposerSnapshotV1Schema.parse(snapshot).capabilities.attachments).toBe(intent === undefined);
        if (intent) {
            expect(input.props.onAttachmentsAdded).toBeUndefined();
            expect(input.props.onExpressionAttachment).toBeUndefined();
        }
    });

    it('starts one Session task as Second opinion from the Work menu through the computer admission schema', async () => {
        const { SessionAgentsLaunchMenu } = await import('@/components/sessions/agents/launch/SessionAgentsLaunchMenu');
        const { createExecutionRunLauncherDetailsTab } = await import('./executionRunLauncherModel');
        const { createExecutionRunDetailsSurfaceRenderers } = await import('./executionRunDetailsSurfaceRenderers');
        const openRun = vi.fn(createExecutionRunLauncherDetailsTab);
        screen = await renderScreen(<SessionAgentsLaunchMenu launcher={{
            unavailableReason: null, intents: ['review', 'delegate'], agentIds: [],
            openConversation: vi.fn(), openRun, openDetails: vi.fn(), openStartDraft: vi.fn(),
            startBuiltinWorkflow: vi.fn(), startPluginWorkflow: vi.fn(), startWorkflow: vi.fn(), providerLaunch: null,
        }} />);
        const menu = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'session-agents-launch-menu')!;
        await act(async () => menu.props.onSelect('second-opinion'));
        const draft = openRun.mock.results[0]!.value!;
        await screen.unmount();

        const replaceTab = vi.fn();
        const scope = { kind: 'session' as const, sessionId: 'session_1', serverId };
        const renderer = createExecutionRunDetailsSurfaceRenderers({ owner: 'session', sessionId: 'session_1', serverId })[0]!;
        await mount({}, () => <>{renderer.render({
            tab: { ...draft, isPinned: false, isPreview: true }, scope, region: 'details', active: true,
            descriptor: { surfaceId: 'second-opinion', resourceKey: draft.key, scope, region: 'details', status: 'available' },
            callbacks: { replaceTab },
        })}</>);
        expect(screen.getTextContent()).toContain(t('agentStart.menu.secondOpinionTitle'));
        const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
        const { EXECUTION_RUN_ENSURE_OR_START_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const { resolveRoleSelectionV1 } = await import('@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1');
        const question = 'Inspect the working tree diff';
        const startOnComputer = vi.fn(async (sessionId: string | null, request: unknown) => ({
            sessionId, request: ExecutionRunStartAdmissionRequestSchema.parse(request),
        }));
        const computer = createActionExecutor({
            executionRunCheckProtocolV2: async () => ({ ok: true }),
            executionRunEnsureOrStart: async (sessionId, request) => {
                await startOnComputer(sessionId, request.start);
                return { ok: true, ...started(), created: true };
            },
        });
        const baseTransport = transport.call.getMockImplementation()!;
        transport.call.mockImplementation(async (request) => {
            if (request.method !== SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1) {
                return baseTransport(request);
            }
            const start = ExecutionRunStartAdmissionRequestSchema.parse(record(request.payload).start);
            const session = getStorage().getState().sessions.session_1!;
            const role = resolveRoleSelectionV1({
                roleId: start.roleId!, defaultEngine: { agentTargetKey: startedTargetKey(record(start)) },
            });
            if (!role.ok) throw new Error('Second opinion role did not resolve');
            const result = await computer.execute(EXECUTION_RUN_ENSURE_OR_START_ACTION_ID_V1, request.payload, {
                authority: 'present_user', surface: 'rpc', actionCaller: { kind: 'host' },
                defaultSessionId: session.id, expectedSessionMachineId: 'machine_1',
                agentStartContext: {
                    caller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 },
                    baseline: { machineId: 'machine_1', directory: session.metadata!.path! },
                    ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'read-only',
                    roles: { [role.selection.roleId]: role.selection },
                },
            });
            return result.ok ? result.result : result;
        });
        await send(question);

        expect(startOnComputer).toHaveBeenCalledTimes(1);
        expect(await startOnComputer.mock.results[0]!.value).toMatchObject({
            sessionId: 'session_1', request: { intent: 'task', roleId: 'second_opinion', instructions: question },
        });
        expect(transport.call.mock.calls.filter(([request]) =>
            request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1))
            .toMatchObject([[{ sessionId: 'session_1', serverId }]]);
        expect(replaceTab).toHaveBeenCalledTimes(1);
        expect(replaceTab).toHaveBeenCalledWith(draft.key, expect.objectContaining({
            resource: expect.objectContaining({ kind: 'executionRun', runId: 'run_1' }),
        }), { intent: 'preview' });
    });
    it('carries a chosen conversation role after the exact daemon confirms binding support', async () => {
        await mount();
        await chooseRole('scout');
        await send();
        expect(transport.call.mock.calls.some(([request]) => request.method === RPC_METHODS.CAPABILITIES_DETECT && request.machineId === 'machine_1' && request.serverId === serverId)).toBe(true);
        expect(emittedStarts[0]).toMatchObject({ roleId: 'scout' });
    });

    async function configureSecret() {
        const profile = AIBackendProfileSchema.parse({ id: 'work', name: 'Work', envVarRequirements: [{ name: 'ANTHROPIC_API_KEY', required: true, kind: 'secret' }] });
        secretAvailable = true;
        publishProfile(profile);
        getStorage().setState((state) => ({ sessions: { session_1: { ...state.sessions.session_1!, metadata: { ...state.sessions.session_1!.metadata!, profileId: 'work' } } } }));
        await mount();
        await screen.pressByTestIdAsync('execution-run-secret-overlay-edit');
        const params = record(modal.show.mock.calls.at(-1)?.[0]);
        const onResult = record(params.props).onResult as (value: unknown) => void;
        await act(async () => onResult({ kind: 'selected', secretRef }));
        await settle();
    }
    it('admits a comparison review through the same Saved Secret target checks as the launcher', async () => {
        protocolSupported = false;
        const profile = AIBackendProfileSchema.parse({ id: 'work', name: 'Work', envVarRequirements: [{ name: 'ANTHROPIC_API_KEY', required: true, kind: 'secret' }] });
        secretAvailable = true;
        publishProfile(profile);
        getStorage().setState((state) => ({ sessions: { session_1: { ...state.sessions.session_1!, metadata: { ...state.sessions.session_1!.metadata!, profileId: 'work' } } } }));
        const secretReferenceOverlay = { v: 1, bindings: { ANTHROPIC_API_KEY: { ref: secretRef, revision: 1 } } };
        const props = { intent: 'review' as const, onRunStarted: vi.fn(), comparisonReview: { cwd: '/repo',
            comparison: { kind: 'workingTree' as const }, comparisonId: capturedWorkingComparisonId, scopeLabel: 'Pending changes', defaultWalkthrough: false } };
        await mount(props);
        await reviewers(['claude']);
        await settle();
        await screen.pressByTestIdAsync('review-start-advanced:header');
        await screen.pressByTestIdAsync('execution-run-secret-overlay-edit');
        const onResult = record(record(modal.show.mock.calls.at(-1)?.[0]).props).onResult as (value: unknown) => void;
        await act(async () => onResult({ kind: 'selected', secretRef }));
        await settle();
        const draftKey = composer().launcherDraftKey;
        if (!draftKey) throw new Error('Expected a retained Review draft');
        await waitFor(() => expect(getSessionDraftDocumentField(getSessionDraftSnapshot(
            { serverId, accountId: 'account_1' }, { kind: 'session', sessionId: 'session_1' })?.document ?? null,
            executionRunLauncherDraftFieldPath(draftKey, 'selection'))?.value).toMatchObject({ actionInput: { reviewers: [
                { kind: 'engine', engineId: 'claude', secretReferenceOverlay },
            ] } }));
        await screen.unmount();
        await mount(props);
        await screen.pressByTestIdAsync('review-start-advanced:header');
        await waitFor(() => expect(screen.getTextContent()).toContain('Personal secret'));
        await send();
        await settle();
        expect(relayedReviewStarts).toEqual([]);
        expect(screen.getTextContent()).toContain(t('sessionDrafts.executionRunStart.secretReferenceOverlayUpdateRequired'));
    });
    async function openImproveRounds(me: number | null, project?: number) {
        const { retainAccountSettingsRawSnapshot } = await import('@/sync/engine/settings/accountSettingsRawSnapshot');
        retainAccountSettingsRawSnapshot({ serverId, accountId: 'account_1' }, 2, { automaticFixRounds: { maxRounds: me } });
        if (project !== undefined || improveProjectRead) {
            improveProjectRounds = project;
            projectWorkspaceRefs = [{ id: 'improve-checkout', serverId, projectKey: 'improve-project',
                machineId: 'machine_1', rootPath: '/repo', createdAtMs: 1 }];
            getStorage().setState(state => ({ sessions: { session_1: { ...state.sessions.session_1!, ownerAccountId: 'account_1' } } }));
        }
        await loadProjectRows();
        await mount({ intent: 'review', comparisonReview: { cwd: '/repo', comparison: { kind: 'workingTree' },
            comparisonId: capturedWorkingComparisonId, scopeLabel: 'Pending changes', defaultWalkthrough: false } });
        await reviewers(['claude']);
        await screen.pressByTestIdAsync('review-start-then:improve');
    }

    const improveRoundsField = () => screen.findHostByTestId('review-start-automatic-fix-rounds');

    async function saveRoundsRecipe() {
        await screen.pressByTestIdAsync('review-start-advanced:header');
        await screen.pressByTestIdAsync('review-start-save-as-workflow');
        const entry = reviewRouterPush.mock.calls.at(-1)?.[0];
        expect(entry, screen.getTextContent()).toMatchObject({ pathname: '/workflows/new' });
        const seed = readWorkflowDefinitionDraftSeed(entry.params.definitionDraftSeedId, { serverId, accountId: 'account_1' });
        if (!seed?.draft) throw new Error('Expected an editable Workflow draft');
        const block = validateWorkflowEditorDraft(seed.draft).normalizedDefinition?.blocks[0];
        if (block?.kind !== 'action') throw new Error('Expected the Review start Action');
        return block.input;
    }

    it.each([
        { name: 'Me', me: 5, project: undefined, typed: undefined, expected: 5 },
        { name: 'Project', me: 5, project: 8, typed: undefined, expected: 8 },
        { name: 'typed value', me: 5, project: 8, typed: '2', expected: 2 },
        { name: 'typed zero', me: 5, project: 8, typed: '0', expected: 0 },
        { name: 'no limit', me: null, project: undefined, typed: undefined, expected: Number.MAX_SAFE_INTEGER - 1 },
        { name: 'cleared value', me: 5, project: 8, typed: '', expected: Number.MAX_SAFE_INTEGER - 1 },
    ])('starts and saves the $name automatic fix rounds from the mounted Improve start', async ({ me, project, typed, expected }) => {
        await openImproveRounds(me, project);
        const effective = project ?? me;
        if (effective !== null) await waitFor(() => expect(improveRoundsField()?.props.value).toBe(String(effective)));
        if (typed !== undefined) await act(async () => improveRoundsField()!.props.onChangeText(typed));
        if (expected === Number.MAX_SAFE_INTEGER - 1) {
            await waitFor(() => expect(improveRoundsField()?.props).toMatchObject({ value: '', placeholder: t('planSurface.noLimit') }));
        }
        const recipe = await saveRoundsRecipe();
        expect(recipe.automaticFixRounds).toEqual({ kind: 'literal', value: expected });
        await send();
        expect(relayedReviewStarts).toMatchObject([{ then: 'improve' }]);
        expect(relayedReviewStarts[0]?.automaticFixRounds).toBe(typed === undefined ? undefined : expected);
    });

    it.each(['pending', 'failed'] as const)('leaves the deciding rounds to admission when the Project read is %s', async state => {
        let projectRequested = false;
        let release = (_response: Response) => {};
        improveProjectRead = () => {
            projectRequested = true;
            return state === 'pending' ? new Promise<Response>(resolve => { release = resolve; })
                : new Response('Project unavailable', { status: 503 });
        };
        try {
            await openImproveRounds(5);
            await waitFor(() => expect(projectRequested).toBe(true));
            await waitFor(() => expect(improveRoundsField()?.props.value).toBe(state === 'pending' ? '5' : '3'));
            await send();
            expect(relayedReviewStarts).toMatchObject([{ then: 'improve' }]);
            expect(relayedReviewStarts[0]?.automaticFixRounds).toBeUndefined();
        } finally {
            release(Response.json({ status: 'absent' }));
        }
    });

    it('keeps the submitted Improve rounds visible while Start and its child choice are pending', async () => {
        const projectReply = createDeferred<void>();
        const startReply = createDeferred<void>();
        let projectRequested = false;
        improveProjectRead = async () => {
            projectRequested = true;
            await projectReply.promise;
            return undefined;
        };
        reviewReply = startReply.promise;
        answerReviewStart = request => relayedReviewStarts.length === 1
            ? reviewStartResults(request, [{ key: reviewReviewerIdForSelectionV1(0), ...childChoiceRefusal('agent:claude') }])
            : { ok: false, errorCode: 'permission_denied', error: 'permission_denied' };
        try {
            await openImproveRounds(5, 8);
            await waitFor(() => expect(projectRequested).toBe(true));
            expect(improveRoundsField()?.props.value).toBe('5');
            await act(async () => improveRoundsField()!.props.onChangeText('2'));
            await send('Review with a delayed reply', false);
            await waitFor(() => expect(relayedReviewStarts).toMatchObject([{ then: 'improve', automaticFixRounds: 2 }]));

            await act(async () => projectReply.resolve());
            expect(improveRoundsField()?.props).toMatchObject({ value: '2', editable: false });
            expect(relayedReviewStarts).toMatchObject([{ then: 'improve', automaticFixRounds: 2 }]);

            await act(async () => startReply.resolve());
            await waitFor(() => expect(screen.findByTestId('execution-run-child-choice')).not.toBeNull());
            expect(improveRoundsField()?.props).toMatchObject({ value: '2', editable: false });
            await screen.pressByTestIdAsync('execution-run-child-choice.default');
            await waitFor(() => expect(relayedReviewStarts).toMatchObject([
                { then: 'improve', automaticFixRounds: 2 }, { then: 'improve', automaticFixRounds: 2 },
            ]));
            await waitFor(() => expect(improveRoundsField()?.props).toMatchObject({ value: '2', editable: true }));
        } finally {
            projectReply.resolve();
            startReply.resolve();
        }
    });

    it.each([false, true])('uses an arriving Project value only while the person has not edited rounds (edited: %s)', async edited => {
        let projectRequested = false;
        let release = () => {};
        improveProjectRead = async () => {
            projectRequested = true;
            await new Promise<void>(resolve => { release = resolve; });
            improveProjectRead = undefined;
            return undefined;
        };
        try {
            await openImproveRounds(5, 8);
            await waitFor(() => expect(projectRequested).toBe(true));
            expect(improveRoundsField()?.props.value).toBe('5');
            if (edited) await act(async () => improveRoundsField()!.props.onChangeText('2'));
            await act(async () => release());
            await waitFor(() => expect(improveRoundsField()?.props.value).toBe(edited ? '2' : '8'));
            await send();
            expect(relayedReviewStarts).toMatchObject([{ then: 'improve' }]);
            expect(relayedReviewStarts[0]?.automaticFixRounds).toBe(edited ? 2 : undefined);
        } finally {
            release();
        }
    });

    it('retains the rounds draft across Then changes and omits the invalid value when starting and saving a Report', async () => {
        await openImproveRounds(5);
        await act(async () => improveRoundsField()!.props.onChangeText('0'));
        await screen.pressByTestIdAsync('review-start-then:report');
        expect(improveRoundsField()).toBeNull();
        await screen.pressByTestIdAsync('review-start-then:improve');
        expect(improveRoundsField()?.props.value).toBe('0');
        await screen.pressByTestIdAsync('review-start-then:report');
        const recipe = await saveRoundsRecipe();
        expect(recipe.then).toEqual({ kind: 'literal', value: 'report' });
        expect(recipe).not.toHaveProperty('automaticFixRounds');
        await send();
        expect(relayedReviewStarts).toMatchObject([{ then: 'report' }]);
        expect(relayedReviewStarts[0]).not.toHaveProperty('automaticFixRounds');
    });

    it.each([
        ['session', 'recovers'], ['workspace', 'recovers'], ['workspace', 'loses both answers'],
    ] as const)('checks a lost Review Start reply itself (%s, %s)', async (owner, outcome) => {
        const admittedReviews = new Map<string, { receipt: unknown; reviewId: string }>();
        const requestIds: string[] = [];
        answerReviewStart = (request, requestId) => {
            if (!requestId) throw new Error('Expected the Home-admitted request identity');
            requestIds.push(requestId);
            breakReviewStartReply = requestIds.length === 1 || outcome === 'loses both answers';
            const accepted = admittedReviews.get(requestId);
            if (accepted) return accepted.receipt;
            const receipt = acceptedReviewStart(request);
            admittedReviews.set(requestId, { receipt, reviewId: acceptedReviewRound().reviewId });
            return receipt;
        };
        await mount({ intent: 'review', ...(owner === 'workspace'
            ? { sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' } } : {}) });
        await reviewers(['claude']);
        await send('Inspect the change');

        const posts = home.requests.filter(request => request.method === 'POST' && request.path === '/v1/actions/review.start');
        expect(posts).toHaveLength(2);
        expect(posts[1]!.body).toEqual(posts[0]!.body);
        expect(requestIds).toEqual([requestIds[0], requestIds[0]]);
        expect(admittedReviews.size).toBe(1);
        const unconfirmed = t('sessionDrafts.executionRunStart.reviewUnconfirmed');
        if (outcome === 'loses both answers') {
            expect(screen.getTextContent()).toContain(unconfirmed);
            expect(reviewRouterPush).not.toHaveBeenCalled();
            expect(input().props.value).toBe('Inspect the change');
        } else {
            expect(screen.getTextContent()).not.toContain(unconfirmed);
            expect(reviewRouterPush).toHaveBeenCalledExactlyOnceWith(
                reviewViewRoute(admittedReviews.get(requestIds[0]!)!.reviewId, { serverId }));
        }
    });

    it.each([
        ['session', 'single', 'unchanged'], ['session', 'workflow', 'unchanged'],
        ['workspace', 'single', 'unchanged'], ['workspace', 'workflow', 'unchanged'],
        ['session', 'single', 'changed'], ['session', 'single', 'refused'],
        ['session', 'single', 'preparation interrupted'], ['session', 'single', 'effect not attempted'],
        ['session', 'single', 'pressed again offline'], ['workspace', 'single', 'pressed again offline'],
        ['session', 'single', 'broken off after sending'], ['session', 'single', 'another one refused'],
    ] as const)('replays a %s %s Review only after an unconfirmed, %s Start', async (owner, shape, next) => {
        const admittedReviews = new Map<string, { receipt: unknown; reviewId: string }>();
        const requestIds: string[] = [];
        answerReviewStart = (request, requestId) => {
            if (!requestId) throw new Error('Expected the Home-admitted request identity');
            requestIds.push(requestId);
            if (next === 'refused' && requestIds.length === 1) {
                return { ok: false, errorCode: 'permission_denied', error: 'permission_denied', effectAttempted: false };
            }
            if (next === 'another one refused' && requestId !== requestIds[0]) return noRun();
            const existing = admittedReviews.get(requestId);
            if (existing) return existing.receipt;
            const receipt = acceptedReviewStart(request);
            admittedReviews.set(requestId, { receipt, reviewId: acceptedReviewRound().reviewId });
            return receipt;
        };
        breakReviewStartReply = next === 'broken off after sending';
        loseReviewStartAcknowledgement = next !== 'refused' && !breakReviewStartReply;
        await mount({ intent: 'review', ...(owner === 'workspace'
            ? { sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' } } : {}) });
        await reviewers(shape === 'workflow' ? ['claude', 'codex'] : ['claude']);
        await send('Inspect the change');
        const attempts = next === 'refused' ? 1 : 2;
        expect(requestIds).toEqual(Array.from({ length: attempts }, () => requestIds[0]));
        expect(reviewRouterPush).not.toHaveBeenCalled();
        loseReviewStartAcknowledgement = false;
        breakReviewStartReply = false;
        const reviewPosts = () => home.requests.filter(request => request.path === '/v1/actions/review.start');
        if (next === 'preparation interrupted') {
            const setSessionActive = async (active: boolean) => {
                await act(async () => {
                    getStorage().setState(state => ({
                        sessions: { ...state.sessions, session_1: { ...state.sessions.session_1!, active,
                            metadata: { ...state.sessions.session_1!.metadata!, claudeSessionId: 'native-session-1' } } },
                    }));
                });
            };
            const baseTransport = transport.call.getMockImplementation()!;
            const failedResume = vi.fn(() => ({ type: 'error', errorMessage: 'The host did not answer the resume' }));
            transport.call.mockImplementation(async request =>
                request.method === RPC_METHODS.SPAWN_HAPPY_SESSION || request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE
                    ? failedResume() : baseTransport(request));
            await setSessionActive(false);
            await send('Inspect the change');
            expect(failedResume).toHaveBeenCalledOnce();
            expect(reviewPosts()).toHaveLength(attempts);
            expect(reviewRouterPush).not.toHaveBeenCalled();
            await setSessionActive(true);
        }
        if (next === 'effect not attempted') {
            refuseReviewStartBeforeDispatch = true;
            await send('Inspect the change');
            expect(reviewPosts()).toHaveLength(attempts + 1);
            expect(requestIds).toHaveLength(attempts);
            expect(reviewRouterPush).not.toHaveBeenCalled();
            refuseReviewStartBeforeDispatch = false;
        }
        if (next === 'pressed again offline') {
            await cutHomeOff();
            await send('Inspect the change');
            expect(screen.getTextContent()).toContain(t('settingsPlugins.targetSelection.unreachableThisHome'));
            expect(requestIds).toHaveLength(attempts);
            expect(reviewRouterPush).not.toHaveBeenCalled();
            homeOffline = false;
        }
        if (next === 'another one refused') {
            await send('Inspect something else');
            expect(requestIds).toHaveLength(attempts + 1);
            expect(requestIds.pop()).not.toBe(requestIds[0]);
        }
        await send(next === 'changed' ? 'Inspect the revised change' : 'Inspect the change');
        expect(requestIds).toHaveLength(attempts + 1);
        const resumedRequest = requestIds[attempts]!;
        if (next === 'changed' || next === 'refused') expect(resumedRequest).not.toBe(requestIds[0]);
        else expect(resumedRequest).toBe(requestIds[0]);
        expect(admittedReviews.size).toBe(next === 'changed' ? 2 : 1);
        expect(reviewRouterPush).toHaveBeenCalledExactlyOnceWith(
            reviewViewRoute(admittedReviews.get(resumedRequest)!.reviewId, { serverId }));
    });

    it.each([
        ['a comparison in a Session', { comparisonReview: true }],
        ['a comparison without a Session', { comparisonReview: true, sessionId: null }],
        ['a Session as reviewer', { reviewers: 'session' }],
        ['only people', { reviewers: 'people' }],
    ] as const)('says that starting an unconfirmed Review again is safe, and it is: %s', async (_name, start) => {
        const requestIds: Array<string | undefined> = [];
        answerReviewStart = (request, requestId) => { requestIds.push(requestId); return acceptedReviewStart(request); };
        loseReviewStartAcknowledgement = true;
        const onStarted = vi.fn();
        await mount({ intent: 'review', onRunStarted: onStarted,
            ...('sessionId' in start ? { sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' } } : {}),
            ...('comparisonReview' in start ? { comparisonReview: { cwd: '/repo', comparison: { kind: 'workingTree' }, comparisonId: capturedWorkingComparisonId,
                scopeLabel: 'Pending changes', defaultWalkthrough: false } } : { initialActionInput: { scope: 'repository', reviewers: [
                start.reviewers === 'session' ? { kind: 'session', session: { serverId, sessionId: 'session_1' } }
                    : { kind: 'person', principal: { kind: 'account', accountId: 'alice' }, required: true } ] } }) });
        if ('comparisonReview' in start) { await reviewers(['claude']); await settle(); }
        await send('Keep this review request');
        await waitFor(() => expect(screen.getTextContent()).toContain('sessionDrafts.executionRunStart.reviewUnconfirmed'));
        expect(screen.getTextContent()).not.toContain('action_outcome_unknown');
        expect(requestIds).toEqual([requestIds[0], requestIds[0]]);
        expect(onStarted).not.toHaveBeenCalled();
        expect(input().props.value).toBe('Keep this review request');
        loseReviewStartAcknowledgement = false;
        await send('Keep this review request');
        await waitFor(() => expect(requestIds).toHaveLength(3));
        expect(requestIds[0]).toBeTypeOf('string');
        expect(requestIds).toEqual([requestIds[0], requestIds[0], requestIds[0]]);
        expect(screen.getTextContent()).not.toContain('sessionDrafts.executionRunStart.reviewUnconfirmed');
    });
    it.each([
        { detached: false, findingsOnly: false },
        { detached: true, findingsOnly: false },
        { detached: false, findingsOnly: true },
    ])('translates a structured-output model refusal through the actual comparison Start ($detached, $findingsOnly)', async ({ detached, findingsOnly }) => {
        const onStarted = vi.fn();
        const code = 'model_structured_output_unsupported';
        answerReviewStart = request => reviewStartResults(request, [{ key: reviewReviewerIdForSelectionV1(0), ok: false, error: code, errorCode: code,
            details: withExecutionRunStartFailureDetails({ modelId: 'default', structuredOutput: 'unknown' }, 'noRunCreated') }]);
        await mount({ intent: 'review', onRunStarted: onStarted,
            ...(detached ? { sessionId: null, workspace: { machineId: 'machine_1', cwd: '/repo' } } : {}),
            comparisonReview: { cwd: '/repo',
            comparison: { kind: 'workingTree' }, comparisonId: capturedWorkingComparisonId, scopeLabel: 'Pending changes', defaultWalkthrough: findingsOnly } });
        await reviewers(['claude']);
        if (findingsOnly) {
            await screen.pressByTestIdAsync('review-start-walkthrough');
        }
        await settle();
        await send('Keep this review request');
        await waitFor(() => expect(screen.getTextContent()).toContain(t('walkthrough.generationFailure.modelUnavailable')));
        expect(screen.getTextContent()).not.toContain(code);
        expect(relayedReviewStarts).toHaveLength(1);
        expect(outbound).toEqual([]);
        expect(onStarted).not.toHaveBeenCalled();
        expect(input().props.value).toBe('Keep this review request');
    });
    it('keeps the attached Review draft when the guest Session has withheld Settings', async () => {
        const code = 'requester_account_material_unavailable';
        answerReviewStart = request => reviewStartResults(request, [{ key: reviewReviewerIdForSelectionV1(0),
            ok: false, error: code, errorCode: code, effectAttempted: false,
            details: withExecutionRunStartFailureDetails({ requirement: 'requester_account_settings' }, 'noRunCreated'),
            failureCause: { phase: 'requester.settings', errorClass: 'Error', errorCode: code, httpStatus: null,
                nativeErrorReason: REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 },
        }]);
        const onStarted = vi.fn();
        await mount({ intent: 'review', onRunStarted: onStarted, comparisonReview: { cwd: '/repo',
            comparison: { kind: 'workingTree' }, comparisonId: capturedWorkingComparisonId,
            scopeLabel: 'Pending changes', defaultWalkthrough: false } });
        await reviewers(['claude']);
        await send('Keep this review request');
        expect(screen.root.findByType(SurfaceStateCard).props.reason).toBe(t('workflows.problem.encryptedSharedMachineReviewUnavailable'));
        expect(input().props.value).toBe('Keep this review request');
        expect(onStarted).not.toHaveBeenCalled();
        expect(reviewRouterPush).not.toHaveBeenCalled();
    });
    it('resumes the stopped host on its exact Home before the comparison starts a review', async () => {
        getStorage().setState((state) => ({ sessions: { session_1: { ...state.sessions.session_1!, active: false,
            metadata: { ...state.sessions.session_1!.metadata!, claudeSessionId: 'native-session-1' } } } }));
        const resumes = () => transport.call.mock.calls.map(([request]) => request).filter(request =>
            request.method === RPC_METHODS.SPAWN_HAPPY_SESSION || request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE);
        let resumedBeforeStart: ReturnType<typeof resumes> = [];
        answerReviewStart = request => { resumedBeforeStart = resumes(); return acceptedReviewStart(request); };
        await mount({ intent: 'review', onRunStarted: vi.fn(), comparisonReview: { cwd: '/repo',
            comparison: { kind: 'workingTree' }, comparisonId: capturedWorkingComparisonId, scopeLabel: 'Pending changes', defaultWalkthrough: false } });
        await reviewers(['claude']);
        await settle();
        await send();
        await waitFor(() => expect(relayedReviewStarts, JSON.stringify({ text: screen.getTextContent(), rpc: transport.call.mock.calls.map(([request]) => request), http: home.requests.map((request) => request.path) })).toHaveLength(1));
        expect(resumedBeforeStart).toMatchObject([{ machineId: 'machine_1', serverId,
            payload: { sessionId: 'session_1', spawnNonce: expect.stringMatching(/^execution-run-host-/) } }]);
        expect(relayedReviewStarts[0]).toMatchObject({ sessionId: 'session_1', comparisonId: capturedWorkingComparisonId });
    });
    it('preflights a selected Saved Secret and creates no Run when the daemon lacks support', async () => {
        protocolSupported = false;
        await configureSecret();
        await send();
        expect(emittedStarts).toEqual([]);
        expect(screen.findByTestId('execution-run-conversation-error')?.props.children).toBe(t('sessionDrafts.executionRunStart.secretReferenceOverlayUpdateRequired'));
        expect(composer().canSendMessages).toBe(true);
        protocolSupported = true;
        await send();
        expect(emittedStarts).toHaveLength(1);
        expect(emittedStarts[0]).toMatchObject({ secretReferenceOverlay: { v: 1, bindings: { ANTHROPIC_API_KEY: { ref: secretRef } } } });
    });
    it('forwards a value-free Saved Secret overlay after exact-target acceptance', async () => {
        await configureSecret();
        await send();
        expect(emittedStarts[0]).toMatchObject({ secretReferenceOverlay: { v: 1, bindings: { ANTHROPIC_API_KEY: { ref: secretRef } } } });
        expect(JSON.stringify(emittedStarts)).not.toContain('sealed-secret');
    });
    it('does not create a Run when a Saved Secret selection becomes unavailable', async () => {
        await configureSecret();
        secretAvailable = false;
        await act(async () => { await refreshSavedSecretCatalog({ serverId, accountId: 'account_1' }); });
        await settle();
        await type('Keep this secret-bound draft');
        expect(composer().isSendDisabled).toBe(true);
        expect(emittedStarts).toEqual([]);
        expect(input().props.value).toBe('Keep this secret-bound draft');
    });
    it.each([
        ['signedIn', true, 'ready', true],
        ['signedOut', false, 'needsSignIn', true],
        ['probe_failed', 'true', 'unknown', true],
        ['notInstalled', false, 'notInstalled', false],
    ] as const)('presents the registered CodeRabbit native probe through the real Review inventory without private identity (%s)', async (_label, authenticated, expectedReadiness, installed) => {
        const [{ join }, { createTempDir, removeTempDir }, { writeExecutableShim },
            { createAdmittedPluginRuntimeFixture }, { pluginReloadController },
            { detectCliSnapshotOnDaemonPath }, { buildCliCapabilityData },
            { buildReviewEngineInventory }, { resolveCliEngineRegistry },
            { buildPluginProjectionV2 }, { projectMachineAgentsDetectResponse },
            { readAgentTargetReadinessV1 }, { parseBackendTargetKeyV2 },
            { resolveSpawnConnectedServicesDefaultDisposition }] = await Promise.all([
            import('node:path'),
            import('../../../../../../cli/src/testkit/fs/tempDir'),
            import('../../../../../../cli/src/testkit/fs/executableShim'),
            import('../../../../../../cli/src/plugins/testkit/admittedRuntime'),
            import('../../../../../../cli/src/plugins/runtime/reload/singleton'),
            import('../../../../../../cli/src/capabilities/snapshots/cliSnapshot'),
            import('../../../../../../cli/src/capabilities/probes/cliBase'),
            import('../../../../../../cli/src/session/actions/inventory/buildReviewEngineInventoryItems'),
            import('../../../../../../cli/src/agent/runtime/registry/engineRegistry'),
            import('../../../../../../cli/src/plugins/projection/registry/projection/v2'),
            import('@happier-dev/protocol/capabilities/machineAgentInventory'),
            import('@happier-dev/protocol/actions/executor/agents/agentBackendReadiness'),
            import('@happier-dev/protocol/backends/targets/backendTargetRefV2'),
            import('../../../../../../cli/src/session/services/spawnConnectedServicesDefaults'),
        ]);
        const directory = await createTempDir('review-native-probe-picker-');
        const runtime = await createAdmittedPluginRuntimeFixture({
            controller: pluginReloadController, runtimeOptions: { pluginIds: ['happier.review.coderabbit'] },
        });
        try {
            const authSentinel = 'PRIVATE_NATIVE_AUTH_TOKEN_SENTINEL';
            const custodianSentinel = 'PRIVATE_CUSTODIAN_IDENTITY_SENTINEL';
            const payload = { type: 'status', phase: 'auth', authenticated,
                user: { email: `${custodianSentinel}@example.invalid` }, organization: custodianSentinel,
                access_token: authSentinel };
            const script = join(directory, 'native-probe.cjs');
            // This executable is the vendor process boundary. The registered
            // CodeRabbit contribution, detector and projections all remain real.
            await writeFile(script, `if (process.argv.slice(2).join(' ') === 'auth status --agent') process.stdout.write(${JSON.stringify(JSON.stringify(payload))}); else process.stdout.write('1.0.0');`);
            if (installed) await writeExecutableShim({ dir: directory, fileName: process.platform === 'win32' ? 'coderabbit.cmd' : 'coderabbit',
                contents: process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
                    : `#!/bin/sh\nexec '${process.execPath.replace(/'/g, `'\\''`)}' '${script.replace(/'/g, `'\\''`)}' "$@"\n`,
            });
            const agent = [...runtime.registry.contributes.agentDefinitionsById.values()]
                .find(candidate => candidate.identity?.localId === 'coderabbit');
            if (!agent?.identity) throw new Error('The admitted CodeRabbit Agent must exist');
            const snapshot = await detectCliSnapshotOnDaemonPath({ requestedCliNames: [agent.id], includeLoginStatus: true,
                includeVersion: false, requestedTools: [], bypassCache: true }, undefined,
            { ...process.env, PATH: directory, HOME: directory, USERPROFILE: directory,
                HAPPIER_HOME_DIR: runtime.happyHomeDir, CODERABBIT_API_KEY: '' }, directory);
            expect(snapshot.clis[agent.id]).toMatchObject({ installed });
            if (installed) expect(snapshot.clis[agent.id]).toMatchObject({
                authStatus: { state: authenticated === true ? 'logged_in' : authenticated === false ? 'logged_out' : 'unknown',
                    ...(authenticated === 'true' ? { reason: 'probe_failed' } : {}) } });
            const nativeResult = { ok: true, checkedAt: Date.now(), data: buildCliCapabilityData({
                request: { id: `cli.${agent.id}`, params: { includeLoginStatus: true } }, entry: snapshot.clis[agent.id],
            }) };
            const machineInventory = projectMachineAgentsDetectResponse({ agents: [{ agentId: agent.id, title: 'CodeRabbit' }],
                response: { protocolVersion: 1, results: { [`cli.${agent.id}`]: nativeResult } } });
            expect(JSON.stringify(machineInventory)).not.toContain(authSentinel);
            expect(JSON.stringify(machineInventory)).not.toContain(custodianSentinel);
            const inventory = await buildReviewEngineInventory({ includeDisabled: true, engineIds: [agent.id],
                registrySnapshot: runtime.registry.contributes,
                profileCatalog: await (await resolveCliEngineRegistry({ runtimeRegistry: runtime.registry })).resolveExecutionRunProfileCatalog(),
                acpCatalogSnapshot: { status: 'ready', revision: 1, record: { v: 1, definitions: [] } },
                readReadiness: targets => readAgentTargetReadinessV1({ machinesAgentsList: async () => machineInventory,
                    agentsConnectedDefaultRoutesRead: async ({ agentIds }) => Object.fromEntries(agentIds.map(agentId => [agentId,
                        resolveSpawnConnectedServicesDefaultDisposition({ agentId, accountSettings: settingsDefaults,
                            purposeCatalog: { status: 'ready', revision: 1, record: { key: 'purposes', value: { v: 1, bindings: [] } } },
                        }).kind])) },
                'machine_1', targets.map(parseBackendTargetKeyV2), {}),
            });
            expect(inventory.items).toHaveLength(1);
            expect(inventory.items[0]).toMatchObject({ engineId: agent.id, enabled: installed, available: installed, readiness: expectedReadiness,
                ...(!installed ? { unavailableCode: 'notInstalled' } : {}) });
            reviewInventoryBoundary = async request => Response.json(ExternalActionResponseEnvelopeV1Schema.parse({
                v: 1, actionId: 'review.engines.list', requestId: record(request.body).requestId, execution: { ok: true, result: inventory },
            }));
            const projection = buildPluginProjectionV2({ registry: runtime.registry.contributes, generation: runtime.registry.generation });
            const originalTransport = transport.call.getMockImplementation()!;
            transport.call.mockImplementation(async request => {
                if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                    return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection });
                }
                const response = await originalTransport(request);
                if (request.method !== RPC_METHODS.CAPABILITIES_DETECT) return response;
                return { ...record(response), results: { ...record(record(response).results), [`cli.${agent.id}`]: nativeResult } };
            });
            backends[agent.id] = { available: true, intents: ['review'] };
            const signedOut = expectedReadiness === 'needsSignIn';
            const accountService = { pluginId: 'happier.review.coderabbit', localId: 'coderabbit-account' };
            getStorage().setState({ profileScope: { serverId, accountId: 'account_1' }, profile: AccountProfileSchema.parse({ id: 'account_1', connectedAccountsV4: [{
                revisionSemantics: 'legacy_unfenced', ref: { service: accountService, accountId: 'work' }, status: 'connected',
                authenticationModeId: null, configurationReady: true, configurationRevision: null, credentialRevision: null,
                kind: 'oauth', expiresAt: null, lastUsedAt: null, providerIdentity: {},
            }] }) });
            await mount({ intent: 'review' });
            await showAgentChoices();
            await waitFor(() => expect(agentRows().find(row => row.testID === `contextual-start-agent:${agent.id}`)).toBeDefined());
            await waitFor(() => expect(agentRows().find(candidate => candidate.testID === `contextual-start-agent:${agent.id}`)?.disabled,
                screen.getTextContent()).not.toBe(true));
            const row = agentRows().find(candidate => candidate.testID === `contextual-start-agent:${agent.id}`)!;
            expect(row.disabled).not.toBe(true);
            const beforeSelection = selectedAgentIds();
            if (!installed) expect(row.subtitle).toContain(t('machineAgents.notOnThisMachineYet'));
            else expect(row.subtitle).toBe(signedOut ? t('machineAgents.needsSignIn') : undefined);
            await screen.pressByTestIdAsync(row.testID!);
            const chosen = () => agentRows().find(candidate => candidate.testID === `contextual-start-agent:${agent.id}`);
            if (installed) {
                await waitFor(() => expect(chosen()?.subtitle).toBe(signedOut
                    ? t('machineAgents.needsSignIn') : t('connectedServices.authModal.nativeAuthTitle')));
                await screen.pressByTestIdAsync(`contextual-start-change:${chosen()!.id}`);
                const { ConnectedAccountPurposeTargetChooser } = await import('@/components/settings/connectedServices/account/ConnectedAccountPurposeTargetChooser');
                await waitFor(() => expect(screen.findAllByType(ConnectedAccountPurposeTargetChooser)).toHaveLength(1));
                const signInLine = t('machineAgents.blockSignedOut', { agent: row.label, machine: readMachineName(createMachineFixture({ id: 'machine_1' })) ?? 'tester.local' });
                if (signedOut) expect(screen.getTextContent()).toContain(signInLine);
                else expect(screen.getTextContent()).not.toContain(signInLine);
                // The connected account replaces the missing sign-in, so nothing is left to say.
                await act(async () => screen.findAllByType(ConnectedAccountPurposeTargetChooser)[0]!.props.onChange(
                    { kind: 'account', account: { service: accountService, accountId: 'work' } }, null));
                await waitFor(() => expect(chosen()?.subtitle).toBe(t('settings.connectedAccounts')));
                expect(screen.getTextContent()).not.toContain(signInLine);
                expect(screen.getTextContent()).not.toContain(t('machineAgents.needsSignIn'));
            }
            else {
                await waitFor(() => expect(screen.findByTestId(`engine-setup-pane.${agent.id}`)).not.toBeNull());
                expect(selectedAgentIds()).toEqual(beforeSelection);
            }
            expect(screen.getTextContent()).not.toContain(authSentinel);
            expect(screen.getTextContent()).not.toContain(custodianSentinel);
            expect(JSON.stringify(inventory)).not.toContain(authSentinel);
            expect(JSON.stringify(inventory)).not.toContain(custodianSentinel);
            expect(emittedStarts).toEqual([]);
            expect(relayedReviewStarts).toEqual([]);
        } finally {
            await runtime.dispose();
            await removeTempDir(directory);
        }
    });

});
