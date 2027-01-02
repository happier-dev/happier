import { randomBytes } from 'node:crypto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { ActivityPersonalSessionMembershipProvider } from '@/activity/source/activityPersonalSessionMembership';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainSessionByIdResponseFixture, createPlainSessionCurrentProjectionRecordFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createCompactSessionListRowFixture, createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { ResolveSessionAccessPrincipalsRequestV1Schema } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { ExecutionRunPublicStateSchema, ExecutionRunListResponseSchema, ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { ListAccountSessionFollowsResponseV1Schema } from '@happier-dev/protocol/sessions/follow/api';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { PluginProjectedResourceV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PluginDynamicResourceContributionV2Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { RpcError, RPC_ERROR_CODES, readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { createAgentApprovalRequest, decideApprovalAsInbox } from '@/dev/testkit/harness/approvalInbox';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { notifyExecutionRunActivity, notifyExecutionRunActivityReconnect } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { SetSessionAttentionStandingRequestSchema, SetSessionAttentionStandingResponseSchema } from '@happier-dev/protocol/sessions/organization/standings';
import { SessionReadStateSetResultV1Schema } from '@happier-dev/protocol/sessions/readState/actions';
import { SessionQuestionContextV1Schema } from '@happier-dev/protocol/sessions/permissions/v1';
import { ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1,
    AccountSignInsRevokeInputSchema, type AccountSignIn } from '@happier-dev/protocol/auth/accountSignIns';
import { MANAGED_MACHINE_SIGN_IN_OCCURRENCE_ENTITY_PREFIX_V1, MANAGED_MACHINE_SIGN_IN_OCCURRENCES_PATH_V1, type ManagedMachineSignInOccurrenceV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { createDeferred, createMachineFixture, createMachineMetadataFixture, createSessionFixture, createSessionViewerFixture, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createE2eeAccountScopedStorageFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { FeaturesResponseSchema} from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { deriveArtifactCoarseKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { clearPluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { getMountedWorkReadAddresses, invokeMountedWorkRead, subscribeMountedWorkReadOwners } from '@/sync/ops/actions/mountedWorkReadAction';
import { deleteServerFeaturesSnapshot, primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { createAutomationRunFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import type { Session } from '@/sync/domains/state/storageTypes';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { buildUpdatedSessionListRenderablePatchFromSocketUpdate } from '@/sync/engine/sessions/syncSessions';
import type { WorkflowRunListPage } from '@/sync/domains/workflows/workflowRunListActions';
import { TaskResourceSelectionV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';
import { TaskResourceV1Schema, buildTaskResourceChangeEntityIdV1,
    type TaskResourceAddressV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import { publishActivePluginCollectionChanges } from '@/sync/api/plugins/data/pluginCollectionChangeWatch';
import { useAccountTaskInventory } from '@/sync/ops/actions/accountTaskInventory';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { useSessionManagedWorkflowRuns, type SessionManagedWorkflowRunsState } from '@/components/workflows/run/useContextManagedWorkflowRuns';
import { projectWork, resolveWorkReadPresentation } from '@/components/sessions/work/workProjection';
import type { Artifact, DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { createAccountNoticeArtifactFixture, createServiceHealthNoticeArtifactFixture, createUsageNoticeArtifactFixture, usageNoticeFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { AutomationOccurrenceKeyV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceKeyV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationDefinitionListItemSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { createAutomationDefinitionSummary } from '@/sync/domains/automations/automationDefinitionProjection';
import { buildVoiceBrief, type VoiceBriefItem } from '@/voice/context/buildVoiceBrief';
import { VoiceBriefList } from '@/components/voice/brief/VoiceBrief';
import { Item } from '@/components/ui/lists/Item';
import { DiscussionSummaryV1Schema, DiscussionMessageV1Schema } from '@happier-dev/protocol/discussions/models';
import { DiscussionReadResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { clearDiscussionRepositoryRegistryForTests, readRegisteredDiscussionRepository } from '@/sync/ops/discussions/discussionRepositoryRegistry';

import { t } from '@/text';
import { Modal, ModalProvider } from '@/modal';
import { InboxModelProvider, useInboxModel, type InboxModel } from './useInboxModel';
import { useInboxExecutionRunCount } from './useInboxExecutionRunSource';
import { useInboxDiscussionSource } from './useInboxDiscussionSource';
import { AppShellPluginUiProjectionValueProvider, type AppShellPluginUiProjectionValue } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { createExecutionRunHeaderDemand } from '@/sync/runtime/executionRuns/executionRunHeaderReads';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { InboxSummaryProvider, useSharedInboxSummary, type InboxSummary } from './useInboxSummary';
import { useInboxArtifactOpenCount, useInboxArtifactNeedsYouCount } from './useInboxArtifactSource';
import { countInbox, countInboxNeedsYou } from '@/components/inbox/inboxCounts';
import { KeyboardShortcutProvider } from '@/keyboard/KeyboardShortcutProvider';
import { useInboxItemNavigation } from './useInboxItemNavigation';
import { createInboxItemTriageActions } from '@/components/inbox/inboxItemTriage';
import { useInboxItemResolved } from './useInboxItemResolved';
import { createInboxItemRoute, resolveInboxItemPageRoute, type InboxItemFocus } from '@/components/inbox/inboxItemFocus';
import { createActivitySurfaceSessionRoute } from '@/activity/actions/activitySurfaceTargets';
import { buildSessionActivityAttention } from '@/activity/attention/buildSessionActivityAttention';
import { readAccountNoticeArtifactHeader } from '@/sync/domains/artifacts/usageNoticeArtifacts';
import { workflowRunRowFromSummary } from '@/sync/store/domains/workflowRuns';
import { InboxPluginSessionLines } from '@/components/inbox/InboxPluginSessionLines';
import { InboxContent } from '@/components/inbox/InboxContent';
import { InboxDismissRowMenu } from '@/components/inbox/InboxRowMenu';
import * as inboxItemProjection from '@/components/inbox/inboxItems';
import { useActivityAttentionSource } from '@/activity/source/useActivityAttentionSource';
import { createSessionMessagesFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { createArtifactReadBatchHttpResponse, createArtifactStoreBoundary, createPlainArtifactHttpFixture, seedAdmittedArtifactRows } from '@/dev/testkit/harness/artifactStoreBoundary';
import { isArtifactInventoryReady } from '@/sync/domains/artifacts/artifactInventory';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { createPluginSurfaceActionFailureError, projectPluginActionFailure } from '@/components/plugins/surfaces/actionFailure';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { actionOperationAddressKey } from '@/sync/domains/actionOperations/qualifiedActionOperation';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { recordMachineRequestFailed, recordMachineRequestSucceeded } from '@/sync/domains/machines/reachability/machineReachability';
import { ManagedMachineV1Schema, type ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { TRIAGE_PLUGIN } from '@happier-dev/plugins-triage';
import { REVIEW_TRIAGE_SOURCE_V1, TRIAGE_APP_PAGE_LOCAL_ID_V1, reviewTriageRouteV1,
    TriageGetResultV1Schema, TriageReadAttentionResultV1Schema } from '@happier-dev/triage-protocol/v1';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The Inbox model groups by work root over the real classifier and the real workflow window.
 * Only HTTP, Socket.IO and device credentials are boundaries; the Action front door stays real.
 */
const listRuns = vi.hoisted(() => vi.fn<(params: { filter?: Record<string, unknown> }) =>
    Promise<WorkflowRunListPage & Partial<Awaited<ReturnType<typeof import('@/dev/testkit/fixtures/workflowRunFixtures').createWorkflowRunListStorageFixture>>>
        & { heldProgressByRunId?: Record<string, { index: ReturnType<typeof import('@/dev/testkit/fixtures/workflowRunFixtures').createWorkflowInvocationIndexFixture>; contentEnvelope: string }> }>>());
const executed = vi.hoisted(() => [] as Array<{ actionId: string; input: unknown }>);
const automationBoundary = vi.hoisted((): { request: ReturnType<typeof vi.fn<typeof fetch>>;
    definition?: (path: string, init?: RequestInit) => Response } => ({ request: vi.fn() }));
const resourceBoundary = vi.hoisted(() => ({ request: vi.fn() }));
// The daemon network is the boundary; Resource admission, shared stores and Inbox remain real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (request: unknown) => resourceBoundary.request(request),
}));
const discussionBoundary = vi.hoisted(() => ({ request: vi.fn() }));
const artifactReadBoundary = vi.hoisted(() => ({ request: vi.fn() }));
const reviewReadBoundary = vi.hoisted(() => ({ request: vi.fn() }));
const executionRunBoundary = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), follows: vi.fn(), setFollow: vi.fn(), rules: vi.fn() }));
let externalActionRelay: Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>> | undefined;
let artifactStore = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
let noticeReadRefusalId: string | undefined;
let readArtifactListPage: ((url: URL) => Response | undefined) | undefined;
type FailureSeenRequest = Readonly<{ runId: string; revision: number; failedAt: string }>;
let writeWorkflowFailureState: ((input: FailureSeenRequest) => Response | Promise<Response>) | undefined;
let attentionConflict = false;
let accountSignInRows: readonly AccountSignIn[] = [];
let friendRequestRefusal: Response | undefined;
const accountSignInListQueries: string[] = [];
let advertiseSignInChangeFeed = false;
let refuseAccountSignInList = false;
function seedArtifacts(artifacts: Record<string, DecryptedArtifact>, opaqueRows: readonly Artifact[] = []) {
    artifactStore.clear();
    for (const artifact of Object.values(artifacts)) {
        const stored = artifact.isDecrypted ? createPlainArtifactHttpFixture(artifact, 'account-a')
            : opaqueRows.find(row => row.id === artifact.id);
        if (!stored) throw new Error('Seed opaque HTTP bytes explicitly for a locked fixture');
        artifactStore.replaceStoredRow(stored);
        if (stored.ownerAccountId !== 'account-a' && stored.access !== 'owner') {
            if (stored.access === 'comment') throw new Error('Artifact fixture grants do not support comment access');
            artifactStore.seedAccountGrant(stored.id, 'account-a', stored.access);
        }
    }
    seedAdmittedArtifactRows(Object.values(artifacts), storage);
}
let appliedSnapshot: typeof import('@/sync/domains/server/serverRuntime')['getActiveServerSnapshot'];
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let disposeActionLoader: (() => void) | undefined;
installDisconnectedServerSocketBoundary();
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

function page(runs: ReturnType<typeof createWorkflowRunSummaryFixture>[]): WorkflowRunListPage {
    return { runs, metadataByRunId: {}, nextCursor: undefined };
}

let model: InboxModel | null = null;
let executionRunCount: number | null = null;
let managedMachines: ManagedMachineV1[] = [];
let readPersonalSessions: (() => Promise<Response>) | undefined;
let readInboxTasks: ((selection: string | null) => Response) | undefined;
let readInboxFeatures: (() => Promise<Response>) | undefined;
let inboxHomeFeatures: ReturnType<typeof createRootLayoutFeaturesResponse>;
const pendingCensusSessions = new Map<string, ReturnType<typeof createSessionFixture>>();
const pendingCensusBatches: string[][] = [];
const pendingCensusQueueReads: string[] = [];
const pendingCensusListReads: string[] = [];
let managedMachineReads = 0;
let exactManagedMachineReads: unknown[] = [];
let managedSignInOccurrences: ManagedMachineSignInOccurrenceV1[] = [];
let readManagedSignInOccurrences: (() => Promise<Response>) | undefined;
let pendingSignInMachine: ManagedMachineV1 | null = null;
const readExecutor = createActionExecutor(createActionExecutorBoundaryFixture({ appShellAction: invokeMountedWorkRead }));
function readInbox(accountId = 'account-a') {
    return readExecutor.execute('inbox.get', {}, { surface: 'agent', authority: 'account_automation',
        serverId: appliedSnapshot().serverId, runtimeAccountId: accountId });
}
function Probe(): null {
    model = useInboxModel();
    executionRunCount = useInboxExecutionRunCount();
    return null;
}

function CountInboxRenders({ onRender }: Readonly<{ onRender: () => void }>): null {
    useInboxModel();
    onRender();
    return null;
}

function MountedInboxContent(props: Readonly<{ view?: 'needs_you' | 'updates' | 'mentions' }>) {
    return <InboxContent model={useInboxModel()} view={props.view} />;
}

function MountedPluginSessionControls(): React.ReactNode {
    const inbox = useInboxModel();
    const row = inbox.items.find(item => item.focus.id === 'external-session-0');
    return <InboxPluginSessionLines rows={row?.pluginSessionRows ?? []}
        invoke={inbox.invokePluginSessionControl} testID="external-plugin-controls" />;
}

function BriefRows(props: Readonly<{ onOpen: (item: VoiceBriefItem) => void }>) {
    const inbox = useInboxModel();
    const brief = buildVoiceBrief({ inbox, settings: storage.getState().settings });
    return <VoiceBriefList brief={brief} onOpen={props.onOpen} />;
}

async function renderModel(children?: React.ReactNode) {
    const screen = await renderScreen(<InboxModelProvider><Probe />{children}</InboxModelProvider>);
    await act(async () => {});
    // These legacy scenarios vary other producers; the real HTTP inventory still has to settle.
    await vi.waitFor(() => expect(isArtifactInventoryReady(storage.getState(), 'inboxOpen')).toBe(true));
    return screen;
}

function enableDiscussionReads() {
    const base = createRootLayoutFeaturesResponse();
    const features = FeaturesResponseSchema.parse({ ...base, features: { ...base.features,
        sharing: { ...base.features.sharing, session: { enabled: true } },
        sessions: { ...base.features.sessions, conversations: { enabled: true } } } });
    primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features } });
}

describe('useInboxModel work groups (ORC R-10)', () => {
    it.each([
        { availability: 'ready', status: 'ready' },
        { availability: 'unavailable', status: 'unavailable' },
        { availability: 'coverage-only', status: 'ready' },
    ])('advertises the Voice Inbox read without starting its Home sources until a tool call ($availability)', async ({ availability, status }) => {
        listRuns.mockResolvedValue(page([]));
        const { VoiceSessionRuntimeHost } = await import('@/voice/session/VoiceSessionRuntimeHost');
        const { acquireVoiceProviderRuntimeDemand } = await import('@/voice/session/voiceProviderRuntimeDemand');
        const { createVoiceToolHandlers } = await import('@/voice/tools/handlers');
        const { loadVitestModuleForNodeRequire } = await import('@/dev/vitestRnShim');
        const bridge = await loadVitestModuleForNodeRequire(
            new URL('../../voice/session/VoiceSessionRuntime.tsx', import.meta.url),
            () => import('@/voice/session/VoiceSessionRuntime'),
        );
        const { AppShellPluginUiProjectionProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { failPluginAccountAvailabilityProjection, readPluginAccountAvailability, replacePluginAccountAvailabilityProjection } =
            await import('@/sync/domains/plugins/availability/projection');
        const { createAppShellPluginUiProjectionPublication } =
            await import('@/components/appShell/plugins/appShellPluginUiProjectionPublication');
        const {
            buildDeferredDaemonProjectionSections, DaemonContributionRegistryProjectionDescribeRequestSchema,
            DaemonContributionRegistryProjectionDescribeResponseSchema,
        } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        const serverId = appliedSnapshot().serverId;
        const scope = { serverId, accountId: 'account-a' };
        const machineId = 'voice-inbox-machine';
        await publishMachineInventoryForTest(scope, [createMachineFixture({
            id: machineId, activeAt: Date.now(), active: true, storageMode: 'plain', daemonStateVersion: 1,
            daemonState: { status: 'running', contributionRegistryProjectionRevision: 0 },
        })]);
        if (availability === 'unavailable') {
            failPluginAccountAvailabilityProjection({ scope, code: 'plugin_availability_unavailable' });
        } else {
            replacePluginAccountAvailabilityProjection({ scope, snapshot: {
                availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [],
            } });
        }
        const projection = buildDeferredDaemonProjectionSections(DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
            protocolVersion: 1, projectionDigest: 'a'.repeat(64), projection: {
                v: 2, generation: 1, installedPackagesById: {}, agentsById: {}, actionsById: {},
                resourcesById: {}, settingsById: {}, familiesById: {}, diagnostics: [],
            },
        }));
        const described: Array<ReturnType<typeof DaemonContributionRegistryProjectionDescribeRequestSchema.parse>> = [];
        const held = createDeferred<void>();
        resourceBoundary.request.mockImplementation(async ({ method, payload }) => {
            if (method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                throw new Error(`Unexpected daemon method: ${method}`);
            }
            const request = DaemonContributionRegistryProjectionDescribeRequestSchema.parse(payload);
            described.push(request);
            await held.promise;
            const section = request.selection === undefined ? request.sectionRead : undefined;
            return section ? projection.read(section.digest, section.offset, section.includeDigests) : projection.manifest;
        });
        const lifetime = new AbortController();
        const readerLifetime = new AbortController();
        const demand = acquireVoiceProviderRuntimeDemand('happier.test.voice', lifetime.signal);
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Inbox requires a current Account');
        const publication = availability === 'coverage-only' ? createAppShellPluginUiProjectionPublication() : null;
        const sections = ['resourcesById'] as const;
        const report = { pluginUiProjection: null, pluginBrowserProjection: null, phase: 'establishing' as const,
            interactionEnabled: false, machineId, serverId, platform: 'web' as const, accountLifetime };
        if (publication) {
            publication.publishSources({ accountLifetime, availabilityInputs: readPluginAccountAvailability(scope).readUiProjectionInputs(),
                hostBundledUiEnabled: false, activeServerId: serverId, serverProfilesGeneration: 1, activeInventoryLoaded: true,
                onlineMachineIds: [machineId], selectableMachineIds: [machineId] });
            publication.publishMachineCurrentness(machineId, accountLifetime, { ...report, currentPresentationSections: ['actionsById'] });
        }
        try {
            const host = <VoiceSessionRuntimeHost />;
            const screen = await renderScreen(<AppShellPluginUiProjectionProvider>
                {publication ? <AppShellPluginUiProjectionValueProvider publication={publication} value={{
                    ...report, clientExecutableActivation: { status: 'ready' }, reloadClientExecutables() {}, reloadConnectedAccountProjection() {},
                }}>{host}</AppShellPluginUiProjectionValueProvider> : host}
            </AppShellPluginUiProjectionProvider>);
            try {
                const methods = () => getMountedWorkReadAddresses().filter(({ actionId }) => actionId === 'inbox.get');
                // The Voice runtime loads when it is first demanded.
                await vi.waitFor(() => expect(methods()).toEqual([{ actionId: 'inbox.get', scope: { serverId, accountId: 'account-a' } }]), { timeout: 20_000 });
                expect({ managedMachineReads, describes: described.length }).toEqual({ managedMachineReads: 0, describes: 0 });
                expect(isArtifactInventoryReady(storage.getState(), 'inboxOpen')).toBe(false);

                const handlers = createVoiceToolHandlers({ resolveSessionId: () => null, currentServerId: serverId });
                const cancelled = new AbortController();
                let settled = false;
                const startReads = () => ({
                    cancelledRead: handlers.inbox_get!({}, { serverId, turnOrigin: 'person', signal: cancelled.signal }),
                    read: handlers.inbox_get!({}, { serverId, turnOrigin: 'person', signal: readerLifetime.signal }).then(result => {
                        settled = true;
                        return JSON.parse(result);
                    }),
                });
                let reads: ReturnType<typeof startReads> | undefined;
                await act(async () => {
                    reads = startReads();
                });
                if (!reads) throw new Error('Inbox reads did not start');
                const { cancelledRead, read } = reads;
                await vi.waitFor(() => expect(described).toHaveLength(1));
                expect(described[0]).toMatchObject({
                    machineId, sectionDemand: ['sessionInboxResources'],
                });
                expect(settled).toBe(false);
                await act(async () => cancelled.abort());
                await cancelledRead;
                expect(settled).toBe(false);
                if (publication) {
                    const committed = vi.fn();
                    const release = publication.subscribe(committed, 'committed');
                    try {
                        await act(async () => publication.publishMachineCurrentness(machineId, accountLifetime, {
                            ...report, currentPresentationSections: sections,
                        }));
                        expect(publication.getSnapshot().projectionUnion.phase).toBe('establishing');
                        expect(committed).toHaveBeenCalledTimes(0);
                    } finally {
                        release();
                    }
                } else {
                    await act(async () => held.resolve());
                }
                await vi.waitFor(() => expect(settled).toBe(true));
                expect(await read).toMatchObject({ ok: true, status });
                expect(described.filter(request => request.selection !== undefined || !request.sectionRead)).toHaveLength(1);
                expect(managedMachineReads).toBe(1);
                expect(methods()).toHaveLength(1);
            } finally {
                readerLifetime.abort();
                held.resolve();
                await screen.unmount();
            }
        } finally { publication?.dispose(); demand.release(); bridge.dispose(); }
    });

    it('serves the real Voice agent Inbox Action from the mounted canonical owner', async () => {
        listRuns.mockResolvedValue(page([]));
        const advertised: boolean[] = [];
        const unsubscribe = subscribeMountedWorkReadOwners(() => {
            advertised.push(getMountedWorkReadAddresses().some(address => address.actionId === 'inbox.get'));
        });
        try {
            const screen = await renderModel();
            try {
                const { createVoiceToolHandlers } = await import('@/voice/tools/handlers');
                const serverId = appliedSnapshot().serverId;
                const handlers = createVoiceToolHandlers({ resolveSessionId: () => null, currentServerId: serverId });
                const result = JSON.parse(await handlers.inbox_get!({}, { serverId, turnOrigin: 'person' }));
                expect(result).toMatchObject({ ok: true, status: 'ready' });
            } finally { await screen.unmount(); }
            expect(advertised).toEqual([true, false]);
        } finally { unsubscribe(); }
    });

    it('keeps Home summary and open Inbox hook order and commit and read cost stable across unrelated Home updates', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const machine = createMachineFixture({ id: 'deletion-reachability', installationId: 'installation-a', activeAt: Date.now() });
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        recordMachineRequestFailed({ serverId, accountId: 'account-a', machineId: machine.id });
        actionOperationStore.mergeSnapshots({ serverId, snapshots: [{
            version: 1, operationId: 'deletion-reachability-reboot', revision: 1, actionId: 'machines.reboot', state: 'running',
            scope: { accountId: 'account-a', machineId: machine.id }, title: 'Reboot', createdAt: Date.now(), cancellation: 'unsupported',
            domainRef: { kind: 'machineReboot', serverId, machineId: machine.id, installationId: 'installation-a',
                task: { id: 'reboot-task', taskKind: 'machine.reboot.v1' },
                basis: { dispatchStarted: true, bootedAt: 1, expectedRunningServiceIds: [], expectedRunningServicesKnown: true } },
        }] });
        managedMachines = [ManagedMachineV1Schema.parse({ id: 'cost-deletion-box', homeId: 'srv_inbox_home', custodianAccountId: 'account-a',
            launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Cost build box', choices: {} },
            resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'native-box' } },
            allocation: 'bound', creationState: 'active', desired: 'stop', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            observation: { observedAt: Date.now(), availability: 'present', power: 'stopped', storage: 'retained',
                deletionNotices: [{ kind: 'stopped-storage', at: Date.now() + 86_400_000,
                    rule: { kind: 'after-stop', afterMs: 14 * 86_400_000 }, consequence: 'disk-deleted' }] },
        })];
        const hookErrors: string[] = [];
        const reportError = console.error;
        const errorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
            const message = args.map(String).join(' ');
            if (/order of Hooks|Rendered (?:more|fewer) hooks|Maximum update depth/i.test(message)) hookErrors.push(message);
            reportError(...args);
        });
        let commits = 0;
        function Surface({ open }: Readonly<{ open: boolean }>) {
            return <InboxSummaryProvider>{open ? <InboxModelProvider><Probe />
                <MountedInboxContent /><MountedInboxContent view="updates" />
            </InboxModelProvider> : null}</InboxSummaryProvider>;
        }
        const view = (open: boolean) => <React.Profiler id="inbox-machines" onRender={() => { commits += 1; }}>
            <Surface open={open} />
        </React.Profiler>;
        const screen = await renderScreen(view(false));
        try {
            await screen.update(view(true));
            await vi.waitFor(() => expect(isArtifactInventoryReady(storage.getState(), 'inboxOpen')).toBe(true));
            await vi.waitFor(() => expect(screen.findByTestId('inbox.machine-deletion.cost-deletion-box')).not.toBeNull());
            expect(screen.findByTestId(`inbox.machine.${machine.id}`)).not.toBeNull();
            const settledCommits = commits;
            const settledMachineReads = managedMachineReads;
            // Real publications from another Home must cost zero commits in these owners.
            for (let update = 0; update < 8; update += 1) {
                await act(async () => storage.getState().applyMachines([
                    createMachineFixture({ id: `other-home-${update}`, activeAt: Date.now() }),
                ], false, { sourceServerId: 'unrelated-home' }));
            }
            expect(storage.getState().machineListByServerId['unrelated-home']).toHaveLength(8);
            expect(commits - settledCommits).toBe(0);
            expect(managedMachineReads - settledMachineReads).toBe(0);
            managedMachines = managedMachines.map(row => ({ ...row, observation: { ...row.observation!, deletionNotices: [] } }));
            await act(async () => publishHomeAccountChange(serverId));
            await vi.waitFor(() => expect(screen.findByTestId('inbox.machine-deletion.cost-deletion-box')).toBeNull());
            expect(managedMachineReads).toBeGreaterThan(settledMachineReads);
            expect(commits).toBeGreaterThan(settledCommits);
            await screen.update(view(false));
            await screen.update(view(true));
            expect(hookErrors).toEqual([]);
        } finally { await screen.unmount(); errorSpy.mockRestore(); actionOperationStore.reset(); }
    });

    it('waits for Machine sign-ins and recovers the addressed Machine after a failed read', async () => {
        listRuns.mockResolvedValue(page([]));
        pendingSignInMachine = ManagedMachineV1Schema.parse({ id: 'guest-box', homeId: 'srv_inbox_home',
            custodianAccountId: 'other-account', enrollmentAccountId: 'account-a',
            launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest box', choices: {} },
            resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'native-box' } },
            allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        });
        managedSignInOccurrences = [{ homeId: pendingSignInMachine.homeId, managedId: pendingSignInMachine.id,
            requesterAccountId: 'account-a', operationId: 'guest-operation', taskId: 'guest-task',
            promptKind: 'auth.approveRemoteProvisioning', state: 'pending' }];
        const pending = createDeferred<void>();
        const occurrenceRead = vi.fn(async () => {
            await pending.promise;
            return Response.json({ error: 'unavailable' }, { status: 503 });
        });
        const wake = () => publishHomeAccountChange(appliedSnapshot().serverId,
            [MANAGED_MACHINE_SIGN_IN_OCCURRENCE_ENTITY_PREFIX_V1 + 'guest-operation'], { source: 'socket', changeKinds: ['account'] });
        readManagedSignInOccurrences = occurrenceRead;
        const screen = await renderModel(<MountedInboxContent />);
        try {
            await vi.waitFor(() => expect(occurrenceRead).toHaveBeenCalled());
            expect(managedMachineReads).toBe(1); // The deletion reminder still owns its inventory demand.
            expect.soft(model!.isLoading).toBe(true);
            expect.soft(screen.findByTestId('inbox.empty')).toBeNull();
            expect.soft(screen.findByTestId('inbox.artifacts_unavailable')).toBeNull();
            await act(async () => pending.resolve());
            await vi.waitFor(() => expect(model!.isLoading).toBe(false));
            expect.soft(screen.findByTestId('inbox.empty')).toBeNull();
            expect(screen.findByTestId('inbox.artifacts_unavailable')).not.toBeNull();

            const retry = createDeferred<void>();
            const retryRead = vi.fn(async () => {
                await retry.promise;
                return Response.json({ occurrences: managedSignInOccurrences });
            });
            readManagedSignInOccurrences = retryRead;
            await screen.pressByTestIdAsync('inbox.artifacts_retry');
            await vi.waitFor(() => expect(retryRead).toHaveBeenCalledTimes(1));
            expect(model!.isLoading).toBe(true);
            expect(screen.findByTestId('inbox.artifacts_unavailable')).toBeNull();

            await act(async () => retry.resolve());
            await vi.waitFor(() => {
                const item = model!.items.find(item => item.source.kind === 'managed_machine_sign_in');
                expect(item).toMatchObject({ sourceLabel: 'Guest box' });
                expect(screen.findByTestId('inbox.machine-sign-in.guest-box')).not.toBeNull();
            });
            expect(retryRead).toHaveBeenCalledTimes(1);
            expect(exactManagedMachineReads).toEqual([{ homeId: 'srv_inbox_home', managedId: 'guest-box' }]);

            const legacyRead = vi.fn(async () => Response.json({ error: 'not_found' }, { status: 404 }));
            readManagedSignInOccurrences = legacyRead;
            await act(async () => wake());
            await vi.waitFor(() => expect(legacyRead).toHaveBeenCalled());
            await vi.waitFor(() => expect(model!.showCaughtUp).toBe(true));
            expect(screen.findByTestId('inbox.empty')).not.toBeNull();

            const refresh = createDeferred<void>();
            const readAfterLegacy = vi.fn(async () => {
                await refresh.promise;
                return Response.json({ occurrences: managedSignInOccurrences });
            });
            readManagedSignInOccurrences = readAfterLegacy;
            await act(async () => wake());
            await vi.waitFor(() => expect(readAfterLegacy).toHaveBeenCalled());
            // A refresh of a known answer keeps what the person sees until the new one is there.
            expect.soft(model!.isLoading).toBe(false);
            expect.soft(screen.findByTestId('inbox.empty')).not.toBeNull();
            await act(async () => refresh.resolve());
            await vi.waitFor(() => expect(model!.items.find(item => item.source.kind === 'managed_machine_sign_in'))
                .toMatchObject({ sourceLabel: 'Guest box' }));
        } finally { await screen.unmount(); }
    });

    it('renders a due provider deletion reminder from the pushed managed inventory and removes a withdrawn deadline', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const deletionAt = Date.now() + 86_400_000;
        managedMachines = [ManagedMachineV1Schema.parse({ id: 'deletion-box', homeId: 'srv_inbox_home', custodianAccountId: 'account-a',
            launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Build box', choices: {} },
            resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'native-box' } },
            allocation: 'bound', creationState: 'active', desired: 'stop', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            observation: { observedAt: Date.now(), availability: 'present', power: 'stopped', storage: 'retained',
                deletionNotices: [{ kind: 'stopped-storage', at: deletionAt,
                    rule: { kind: 'after-stop', afterMs: 14 * 86_400_000 }, consequence: 'disk-deleted' }] },
        })];
        const screen = await renderModel(<MountedInboxContent />);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('inbox.machine-deletion.deletion-box')).not.toBeNull());
            expect(screen.getTextContent()).toContain('Build box');
            expect(model!.hasPrimaryAttention).toBe(true);
            const reminderItems = model!.items.filter(item => item.focus.kind === 'managed_machine');
            expect(reminderItems).toHaveLength(1);
            expect(countInboxNeedsYou(model!)).toBe(1);
            expect(reminderItems[0]!.context).toContain(formatAsOfTime(deletionAt));
            expect(reminderItems[0]).toMatchObject({ view: 'needs_you',
                focus: { kind: 'managed_machine', id: 'deletion-box', serverId },
                pageRoute: `/settings/machines/managed/deletion-box?serverId=${serverId}` });
            const actionRead = await readInbox();
            expect(actionRead.ok).toBe(true);
            if (actionRead.ok) expect(actionRead.result).toMatchObject({ items: expect.arrayContaining([
                expect.objectContaining({ focus: reminderItems[0]!.focus, context: reminderItems[0]!.context }),
            ]) });
            managedMachines = managedMachines.map(machine => ({ ...machine, observation: { ...machine.observation!, deletionNotices: [] } }));
            await act(async () => publishHomeAccountChange(appliedSnapshot().serverId));
            await vi.waitFor(() => expect(screen.findByTestId('inbox.machine-deletion.deletion-box')).toBeNull());
            expect(model!.items.filter(item => item.focus.kind === 'managed_machine')).toEqual([]);
        } finally { await screen.unmount(); }
    });

    it.each([
        ['reboot', 'blocked', 'machines.reboot', false],
        ['backup', 'blocked', 'deployments.backups.run', false],
        ['backup', 'blocked', 'deployments.backups.run', true],
        ['deploy', 'update', 'deployments.deploy', false],
    ] as const)('adds and removes expected downtime for a readable %s and a %s C1 notice (%s, unrelated outage: %s)', async (kind, type, actionId, unrelatedOutage = false) => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const artifact = createServiceHealthNoticeArtifactFixture(serverId, { header: { type } });
        const unrelatedService = { kind: 'deployment', machineId: 'machine', environmentId: 'environment',
            environmentInstanceId: 'instance', composeService: 'worker', serviceId: 'instance/worker' } as const;
        const unaffected = unrelatedOutage ? createServiceHealthNoticeArtifactFixture(serverId, { id: 'unrelated-outage', header: {
            type: 'blocked', source: { kind: 'host', topic: 'service_health', subject: unrelatedService },
            page: { kind: 'host', page: 'machine_service', machine: { serverId, machineId: 'machine' }, service: unrelatedService,
                environment: { serverId, projectSourceId: 'project', environmentId: 'environment' } },
        } }) : createAccountNoticeArtifactFixture({ id: 'unrelated-update' });
        seedArtifacts({ [artifact.id]: artifact, [unaffected.id]: unaffected });
        const operation: ActionOperationSnapshotV1 = {
            version: 1, operationId: `health-${kind}`, revision: 1, actionId, state: 'running',
            scope: { accountId: 'account-a', machineId: 'machine' }, title: 'Maintenance', createdAt: Date.now(),
            cancellation: 'unsupported', domainRef: kind === 'reboot' ? { kind: 'machineReboot', serverId, machineId: 'machine',
                installationId: 'installation-a', task: { id: 'task', taskKind: 'machine.reboot.v1' },
                basis: { dispatchStarted: true, bootedAt: 1, expectedRunningServiceIds: ['instance/web'], expectedRunningServicesKnown: true } } : { kind: 'deployment', serverId, environmentId: 'environment', deploymentId: 'deployment',
                expectedDown: { operation: kind, targetLinkId: 'link', machineId: 'machine', installationId: 'installation-a',
                    serviceIds: ['instance/web'], domains: [] } },
        };
        const renders = new Map<string, number>();
        const RowProbe = React.memo(function RowProbe({ item }: { item: InboxModel['items'][number] }) {
            renders.set(item.source.id, (renders.get(item.source.id) ?? 0) + 1);
            return null;
        });
        function NoticeRows() {
            return useInboxModel().items.filter(item => item.producer === 'notice')
                .map(item => <RowProbe key={item.key} item={item} />);
        }
        let badge: InboxSummary | null = null;
        let artifactCounts: { count: number; needsYouCount: number } | null = null;
        function Badge() {
            badge = useSharedInboxSummary();
            artifactCounts = { count: useInboxArtifactOpenCount(), needsYouCount: useInboxArtifactNeedsYouCount() };
            return null;
        }
        const screen = await renderScreen(<InboxSummaryProvider><Badge /><InboxModelProvider>
            <Probe /><MountedInboxContent view="updates" /><NoticeRows />
        </InboxModelProvider></InboxSummaryProvider>);
        await vi.waitFor(() => expect(isArtifactInventoryReady(storage.getState(), 'inboxOpen')).toBe(true));
        const label = t('inbox.actionOperations.expectedDuring', { operation: kind });
        try {
            const rows = () => model!.items.filter(item => item.source.id === artifact.id);
            const restingView = type === 'blocked' ? 'needs_you' : 'updates';
            expect(rows()).toEqual([expect.objectContaining({ view: restingView, type })]);
            expect(rows()[0]!.expectedDuring).toBeUndefined();
            expect(screen.getTextContent()).not.toContain(label);
            expect(renders.get(artifact.id)).toBeGreaterThan(0);
            expect(renders.get(unaffected.id)).toBeGreaterThan(0);
            expect(artifactCounts).toEqual({ count: 2, needsYouCount: Number(type === 'blocked') + Number(unrelatedOutage) });
            renders.clear();

            for (let arrival = 0; arrival < 4; arrival += 1) {
                await act(async () => actionOperationStore.mergeSnapshots({ serverId, snapshots: [{
                    ...operation, operationId: `unrelated-${arrival}`, domainRef: undefined,
                }] }));
            }
            expect(renders.size).toBe(0);

            await act(async () => actionOperationStore.mergeSnapshots({ serverId, snapshots: [operation] }));
            expect(rows()).toEqual([expect.objectContaining({ view: 'updates', expectedDuring: {
                kind, operation: { serverId, machineId: 'machine', operationId: `health-${kind}` },
            } })]);
            expect(screen.getTextContent()).toContain(label);
            expect(artifactCounts).toEqual({ count: 2, needsYouCount: Number(unrelatedOutage) });
            if (kind === 'backup') expect(badge).toMatchObject(artifactCounts!);
            expect([...renders]).toEqual([[artifact.id, 1]]);
            expect(await readInbox()).toMatchObject({ ok: true, result: { items: expect.arrayContaining([
                expect.objectContaining({ expectedDuring: { kind, operation: {
                    serverId, machineId: 'machine', operationId: `health-${kind}`,
                } } }),
            ]) } });
            expect(model!.accountNotices.find(entry => entry.artifact.id === artifact.id)?.header).toMatchObject({ healthPhase: 'open', resolved: false });
            await act(async () => actionOperationStore.mergeSnapshots({ serverId, snapshots: [{ ...operation,
                revision: 2, state: 'failed', settledAt: Date.now() }] }));
            expect(rows()).toEqual([expect.objectContaining({ view: restingView, type })]);
            expect(rows()[0]!.expectedDuring).toBeUndefined();
            expect(screen.getTextContent()).not.toContain(label);
            expect(artifactCounts).toEqual({ count: 2, needsYouCount: Number(type === 'blocked') + Number(unrelatedOutage) });
            await act(async () => model!.markItemOpened(rows()[0]!));
            expect(readAccountNoticeArtifactHeader(storage.getState().artifacts[artifact.id]!, 'account-a'))
                .toMatchObject({ type, healthPhase: 'open', resolved: false });
        } finally { await screen.unmount(); actionOperationStore.reset(); }
    });

    it('opens the named computer from its stored outage and keeps the return readable after removal', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        // Header, body and key marker replay the caretaking SQLite writer's persisted Plain Account rows.
        const machineId = '0bb71d7d-ca46-4c1d-bcf2-9bf6677449d1';
        const outage = {
            id: '4ceea8ae-f3f8-4844-a085-a79023e36fee',
            header: 'eyJ0IjoicGxhaW4iLCJ2Ijp7InYiOjEsInNvdXJjZSI6eyJraW5kIjoiaG9zdCIsInRvcGljIjoibWFuYWdlZF9jb21wdXRlciIsImNhdXNlIjoid2VudF9vZmZsaW5lIiwidGFyZ2V0Ijp7ImtpbmQiOiJtYWNoaW5lIiwiaWQiOiIwYmI3MWQ3ZC1jYTQ2LTRjMWQtYmNmMi05YmY2Njc3NDQ5ZDEifX0sInR5cGUiOiJ1cGRhdGUiLCJyZXNvbHZlZCI6ZmFsc2UsImtpbmQiOiJhY2NvdW50X25vdGljZS52MSIsInRpdGxlIjoiQSBtYWNoaW5lIHlvdSBmb2xsb3cgd2VudCBvZmZsaW5lIiwic3RhdHVzIjoib3BlbiJ9fQ==',
            body: 'eyJ0IjoicGxhaW4iLCJ2Ijp7ImJvZHkiOiJ7XCJ2XCI6MSxcInR5cGVcIjpcInVwZGF0ZVwiLFwicmVzb2x2ZWRcIjpmYWxzZSxcInNvdXJjZVwiOntcImtpbmRcIjpcImhvc3RcIixcInRvcGljXCI6XCJtYW5hZ2VkX2NvbXB1dGVyXCIsXCJjYXVzZVwiOlwid2VudF9vZmZsaW5lXCIsXCJ0YXJnZXRcIjp7XCJraW5kXCI6XCJtYWNoaW5lXCIsXCJpZFwiOlwiMGJiNzFkN2QtY2E0Ni00YzFkLWJjZjItOWJmNjY3NzQ0OWQxXCJ9fX0ifX0=',
        };
        const backOnline = {
            id: '47263b78-d5d6-48de-a225-e0c0a6760a13',
            header: 'eyJ0IjoicGxhaW4iLCJ2Ijp7InYiOjEsInNvdXJjZSI6eyJraW5kIjoiaG9zdCIsInRvcGljIjoibWFuYWdlZF9jb21wdXRlciIsImNhdXNlIjoiYmFja19vbmxpbmUiLCJ0YXJnZXQiOnsia2luZCI6Im1hY2hpbmUiLCJpZCI6IjBiYjcxZDdkLWNhNDYtNGMxZC1iY2YyLTliZjY2Nzc0NDlkMSJ9fSwidHlwZSI6InVwZGF0ZSIsInJlc29sdmVkIjpmYWxzZSwia2luZCI6ImFjY291bnRfbm90aWNlLnYxIiwidGl0bGUiOiJBIG1hY2hpbmUgeW91IGZvbGxvdyBpcyBiYWNrIG9ubGluZSIsInN0YXR1cyI6Im9wZW4ifX0=',
            body: 'eyJ0IjoicGxhaW4iLCJ2Ijp7ImJvZHkiOiJ7XCJ2XCI6MSxcInR5cGVcIjpcInVwZGF0ZVwiLFwicmVzb2x2ZWRcIjpmYWxzZSxcInNvdXJjZVwiOntcImtpbmRcIjpcImhvc3RcIixcInRvcGljXCI6XCJtYW5hZ2VkX2NvbXB1dGVyXCIsXCJjYXVzZVwiOlwiYmFja19vbmxpbmVcIixcInRhcmdldFwiOntcImtpbmRcIjpcIm1hY2hpbmVcIixcImlkXCI6XCIwYmI3MWQ3ZC1jYTQ2LTRjMWQtYmNmMi05YmY2Njc3NDQ5ZDFcIn19fSJ9fQ==',
        };
        const storeNotice = (notice: typeof outage) => artifactStore.replaceStoredRow({
            ...notice, ownerAccountId: 'account-a', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
            kind: 'other', kindHint: 'account_notice.v1', dataEncryptionKey: 'eyJ0IjoicGxhaW4iLCJ2IjpudWxsfQ==',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        });
        const noticeRow = (id: string) => `inbox.item.notice:${serverId}:${id}`;
        const machine = createMachineFixture({
            id: machineId, kind: 'persistent', activeAt: Date.now(),
            metadata: createMachineMetadataFixture({ displayName: 'West bench' }),
        });
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        storeNotice(outage);
        const screen = await renderModel(<MountedInboxContent view="updates" />);
        try {
            const offlineRow = noticeRow(outage.id);
            const offlineItem = screen.findByTestId(offlineRow);
            expect(offlineItem).not.toBeNull();
            expect(screen.getTextContent(offlineItem!)).toContain('West bench went offline');
            const push = vi.mocked((await import('expo-router')).router.push);
            push.mockClear();
            await screen.pressByTestIdAsync(offlineRow);
            expect(push).toHaveBeenCalledExactlyOnceWith(`/machines/${encodeURIComponent(machineId)}?serverId=${encodeURIComponent(serverId)}`);

            // The producer retired the original row and published the return.
            artifactStore.clear();
            storeNotice(backOnline);
            const { sync } = await import('@/sync/sync');
            await act(async () => { await sync.fetchArtifactsList({ selection: 'inboxOpen' }); });
            const returnRow = noticeRow(backOnline.id);
            expect(screen.findByTestId(offlineRow)).toBeNull();
            const returnItem = screen.findByTestId(returnRow);
            expect(returnItem).not.toBeNull();
            expect(screen.getTextContent(returnItem!)).toContain('West bench is back online');

            await act(async () => storage.getState().applyMachines([], true, { sourceServerId: serverId }));
            expect(screen.getTextContent(screen.findByTestId(returnRow)!)).toContain('A computer is back online');
        } finally { await screen.unmount(); }
    });

    it('exposes exact readable reboot downtime in Updates and returns to actual presence after settlement', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const machine = createMachineFixture({ id: 'inbox-reboot-target', installationId: 'installation-a', activeAt: Date.now() });
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        const reboot: ActionOperationSnapshotV1 = {
            version: 1, operationId: 'inbox-reboot', revision: 1, actionId: 'machines.reboot', state: 'running',
            scope: { accountId: 'account-a', machineId: machine.id }, title: 'Reboot', createdAt: Date.now(),
            cancellation: 'unsupported', domainRef: { kind: 'machineReboot', serverId, machineId: machine.id,
                installationId: 'installation-a', task: { id: 'reboot-task', taskKind: 'machine.reboot.v1' },
                basis: { dispatchStarted: true, bootedAt: 1, expectedRunningServiceIds: [], expectedRunningServicesKnown: true } },
        };
        actionOperationStore.mergeSnapshots({ serverId, snapshots: [reboot] });
        const screen = await renderModel();
        try {
            // The Machine stops answering after the App has read it; an older failure ends with a newer answer.
            await act(async () => recordMachineRequestFailed({ serverId, accountId: 'account-a', machineId: machine.id }));
            expect(model!.machineReachabilityEntries).toEqual([expect.objectContaining({
                serverId, accountId: 'account-a', machineId: machine.id, installationId: 'installation-a',
                view: 'updates', reachability: 'unreachable', expectedDuring: 'reboot',
                operation: expect.objectContaining({ snapshot: reboot }),
            })]);
            const before = model!.machineReachabilityEntries;
            await act(async () => storage.getState().applyMachines([createMachineFixture({ id: 'unrelated-machine', activeAt: Date.now() })], false,
                { sourceServerId: serverId }));
            expect(model!.machineReachabilityEntries).toBe(before);
            await act(async () => actionOperationStore.mergeSnapshots({ serverId, snapshots: [{ ...reboot,
                revision: 2, state: 'failed', settledAt: Date.now(), error: { errorCode: 'action_outcome_unknown', error: 'Unknown' } }] }));
            expect(model!.machineReachabilityEntries).toEqual([expect.objectContaining({
                reachability: 'unreachable', expectedDuring: null, operation: expect.objectContaining({ snapshot: expect.objectContaining({ state: 'failed' }) }),
            })]);
            await act(async () => recordMachineRequestSucceeded({ serverId, accountId: 'account-a', machineId: machine.id }));
            expect(model!.machineReachabilityEntries).toEqual([expect.objectContaining({ reachability: 'reachable', expectedDuring: null })]);
        } finally { await screen.unmount(); actionOperationStore.reset(); }
    });

    it('never infers expected downtime from cancelled, undispatched, stale or uncertain reboot custody', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const machine = createMachineFixture({ id: 'inbox-reboot-invalid', installationId: 'installation-a', activeAt: Date.now() });
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        const reboot: ActionOperationSnapshotV1 = {
            version: 1, operationId: 'inbox-reboot-invalid', revision: 1, actionId: 'machines.reboot', state: 'running',
            scope: { accountId: 'account-a', machineId: machine.id }, title: 'Reboot', createdAt: Date.now(),
            cancellation: 'unsupported', domainRef: { kind: 'machineReboot', serverId, machineId: machine.id,
                installationId: 'installation-a', task: { id: 'reboot-task', taskKind: 'machine.reboot.v1' },
                basis: { dispatchStarted: true, bootedAt: 1, expectedRunningServiceIds: [], expectedRunningServicesKnown: true } },
        };
        actionOperationStore.mergeSnapshots({ serverId, snapshots: [reboot] });
        const screen = await renderModel();
        try {
            // The Machine stops answering after the App has read it; an older failure ends with a newer answer.
            await act(async () => recordMachineRequestFailed({ serverId, accountId: 'account-a', machineId: machine.id }));
            expect(model!.machineReachabilityEntries[0]?.expectedDuring).toBe('reboot');
            const attachment = reboot.domainRef!;
            if (attachment.kind !== 'machineReboot') throw new Error('Expected reboot fixture');
            const invalid: readonly ActionOperationSnapshotV1[] = [
                { ...reboot, state: 'cancelled', settledAt: Date.now() },
                { ...reboot, state: 'failed', settledAt: Date.now(), error: { errorCode: 'permission_denied', error: 'Rejected' } },
                { ...reboot, state: 'accepted', domainRef: { ...attachment, basis: undefined } },
                { ...reboot, observation: { kind: 'outcome_uncertain', code: 'action_outcome_unknown' } },
                { ...reboot, domainRef: { ...attachment, installationId: 'old-installation' } },
                { ...reboot, domainRef: { ...attachment, serverId: 'different-home' } },
                { ...reboot, domainRef: { ...attachment, machineId: 'different-machine' } },
            ];
            for (const snapshot of invalid) {
                await act(async () => { actionOperationStore.reset(); actionOperationStore.mergeSnapshots({ serverId, snapshots: [snapshot] }); });
                expect(model!.machineReachabilityEntries[0]).toMatchObject({ reachability: 'unreachable', expectedDuring: null });
            }
            await act(async () => {
                actionOperationStore.reset(); actionOperationStore.mergeSnapshots({ serverId, snapshots: [reboot] });
                actionOperationStore.reconcileMachineProjection({ serverId, accountId: 'account-a', machineId: machine.id,
                    snapshots: [], knownOperationKeys: new Set([actionOperationAddressKey({ serverId, operationId: reboot.operationId })]) });
            });
            expect(model!.machineReachabilityEntries[0]).toMatchObject({ expectedDuring: null,
                operation: { isUnavailableProjection: true, observation: 'unavailable' } });
            for (const input of [
                { serverId: 'different-home', snapshots: [reboot] },
                { serverId, snapshots: [{ ...reboot, scope: { ...reboot.scope, accountId: 'different-account' } }] },
            ]) {
                await act(async () => { actionOperationStore.reset(); actionOperationStore.mergeSnapshots(input); });
                expect(model!.machineReachabilityEntries).toEqual([]);
            }
        } finally { await screen.unmount(); actionOperationStore.reset(); }
    });

    it('does not revisit requested Activity detail addresses for unrelated transcript changes and follows requested content', async () => {
        const serverId = appliedSnapshot().serverId;
        const session = createSessionFixture({ id: 'keyed-detail', serverId });
        const transcript = createSessionMessagesFixture({ isLoaded: true, messagesVersion: 1 });
        storage.setState({ sessions: { [session.id]: session }, sessionMessages: { [session.id]: transcript } });
        let addressReads = 0;
        const address = { serverId, sessionId: session.id };
        Object.defineProperty(address, 'sessionId', { get: () => { addressReads++; return session.id; } });
        const detailAddresses = [address];
        const hook = await renderHook(() => useActivityAttentionSource({ detailAddresses }));
        try {
            expect(hook.getCurrent().sessionMessagesById?.[session.id]).toBe(transcript);
            const source = hook.getCurrent();
            addressReads = 0;
            await act(async () => storage.setState(state => ({ sessionMessages: { ...state.sessionMessages,
                unrelated: createSessionMessagesFixture({ messagesVersion: 2 }),
            } })));
            expect(hook.getCurrent()).toBe(source);
            expect(addressReads).toBe(0);
            const updated = { ...transcript, messagesVersion: 2 };
            await act(async () => storage.setState(state => ({ sessionMessages: { ...state.sessionMessages, [session.id]: updated } })));
            expect(hook.getCurrent().sessionMessagesById?.[session.id]).toBe(updated);
            expect(addressReads).toBeGreaterThan(0);
        } finally { await hook.unmount(); }
    });

    it('names the Machine of interrupted workers a cold App has not read yet, and says who went on once it wakes', async () => {
        listRuns.mockResolvedValue(page([]));
        const { sync } = await import('@/sync/sync');
        const serverId = appliedSnapshot().serverId;
        const at = Date.now();
        const machineId = 'cold-outage-machine';
        const worker = (id: string, overrides: Partial<Session> = {}) => createSessionFixture({
            id, serverId, ownerAccountId: 'account-a', encryptionMode: 'plain', createdAt: at - 100, updatedAt: at - 5,
            metadata: { path: '/project', host: 'cold-host', machineId }, manager: { sessionId: 'cold-lead' },
            active: false, activeAt: at - 5, presence: 0, latestTurnId: id + '-turn', latestTurnStatus: 'in_progress',
            latestTurnStatusObservedAt: at - 10, ...overrides,
        });
        const sessions = [worker('cold-first'), worker('cold-second'), worker('cold-idle', { latestTurnId: null, latestTurnStatus: null })];
        const rows = (list: typeof sessions, opened: boolean) => Object.fromEntries(list.map(session => [session.id,
            buildSessionListRenderableFromSession(opened ? session : { ...session, metadata: null })]));
        storage.setState({
            sessionListRowsByServerId: { [serverId]: rows(sessions, false) },
            ordinarySessionListMembershipByServerId: { [serverId]: sessions.map(({ id }) => id) },
        });
        const offline = { revision: 1, occurredAt: at };
        const publishMachine = (active: boolean) => storage.getState().applyMachines([createMachineFixture({
            id: machineId, active, activeAt: active ? at + 10 : at - 5, presenceProtocolVersion: 1,
            presenceTransitions: { v: 1, revision: active ? 2 : 1, offline, online: active ? { revision: 2, occurredAt: at + 10 } : null },
        })], true, { sourceServerId: serverId });
        publishMachine(false);
        const asked: string[] = [];
        const hydrate = vi.spyOn(sync, 'hydrateSessionListRows').mockImplementation(async (addresses) => {
            asked.push(...addresses.map(({ sessionId }) => sessionId));
            storage.setState(state => ({ sessionListRowsByServerId: { ...state.sessionListRowsByServerId, [serverId]: {
                ...state.sessionListRowsByServerId[serverId],
                ...rows(sessions.filter(({ id }) => addresses.some(address => address.sessionId === id)), true),
            } } }));
        });
        const screen = await renderModel();
        try {
            await vi.waitFor(() => expect(model?.sharedCauses).toMatchObject([{ machineId, standing: 'blocked', affected: [{ standing: 'waiting' }, { standing: 'waiting' }] }]));
            expect(asked.sort()).toEqual(['cold-first', 'cold-second']);
            const listed = () => model!.sharedCauses[0]!.affected.map(row => row.address.id);
            const order = listed();
            // A waking Machine's Sessions reach Home before the Machine itself is announced as back.
            await act(async () => {
                const state = storage.getState();
                const renderable = state.sessionListRowsByServerId[serverId]['cold-first'];
                state.applyServerScopedSessionListRowPatches(serverId, [{ sessionId: 'cold-first', patch: await buildUpdatedSessionListRenderablePatchFromSocketUpdate({
                    renderable, sessionEncryption: null, updateSeq: renderable.seq + 1, updateCreatedAt: at + 5,
                    updateBody: { latestTurnId: 'cold-first-turn', latestTurnStatus: 'completed', latestTurnStatusObservedAt: at + 5 },
                }) }]);
            });
            await act(async () => publishMachine(true));
            expect(Object.fromEntries(model!.sharedCauses[0]!.affected.map(row => [row.address.id, row.standing])))
                .toEqual({ 'cold-first': 'resumed', 'cold-second': 'unknown' });
            // Nobody moves under a finger while the Machine comes back.
            expect(listed()).toEqual(order);
        } finally { hydrate.mockRestore(); await screen.unmount(); }
    });

    it('keeps the outage when the Machine drops again before its Sessions read as disconnected', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const at = Date.now();
        const machineId = 'relapse-machine';
        const publishWorkers = (connected: boolean) => {
            const sessions = ['relapse-first', 'relapse-second'].map(id => createSessionFixture({
                id, serverId, ownerAccountId: 'account-a', encryptionMode: 'plain', createdAt: at - 100, updatedAt: at - 5,
                metadata: { path: '/project', host: 'relapse-host', machineId }, manager: { sessionId: 'relapse-lead' },
                active: connected, activeAt: connected ? Date.now() : at - 5, presence: connected ? 'online' : 0,
                latestTurnId: id + '-turn', latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: at - 10,
            }));
            storage.setState({
                sessionListRowsByServerId: { [serverId]: Object.fromEntries(sessions.map(session => [session.id, buildSessionListRenderableFromSession(session)])) },
                ordinarySessionListMembershipByServerId: { [serverId]: sessions.map(({ id }) => id) },
            });
        };
        const publishMachine = (active: boolean, revision: number) => storage.getState().applyMachines([createMachineFixture({
            id: machineId, active, activeAt: revision === 1 ? at - 5 : Date.now(), presenceProtocolVersion: 1,
            presenceTransitions: { v: 1, revision, offline: { revision: active ? revision - 1 : revision, occurredAt: at + (active ? revision - 1 : revision) },
                online: revision === 1 ? null : { revision: active ? revision : revision - 1, occurredAt: at + (active ? revision : revision - 1) } },
        })], true, { sourceServerId: serverId });
        publishWorkers(false);
        publishMachine(false, 1);
        const screen = await renderModel();
        try {
            await vi.waitFor(() => expect(model?.sharedCauses).toMatchObject([{ machineId, standing: 'blocked', affected: { length: 2 } }]));
            await act(async () => { publishMachine(true, 2); publishWorkers(true); });
            expect(model?.sharedCauses).toMatchObject([{ standing: 'repaired', affected: { length: 2 } }]);
            // Home says at once that the Machine is gone; its Sessions read as connected until their own contact lapses.
            await act(async () => publishMachine(false, 3));
            expect(model?.sharedCauses).toMatchObject([{ standing: 'blocked', sinceMs: at + 3, affected: { length: 2 } }]);
            await act(async () => publishMachine(true, 4));
            expect(model?.sharedCauses).toMatchObject([{ standing: 'repaired', repairedAtMs: at + 4, affected: { length: 2 } }]);
        } finally { await screen.unmount(); }
    });

    it('keeps an observed Machine outage separate from each interrupted worker’s own progress and requests', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const at = Date.now();
        const machineId = 'outage-machine';
        const worker = (id: string, overrides: Partial<Session> = {}) => createSessionFixture({
            id, serverId, ownerAccountId: 'account-a',
            encryptionMode: 'plain', createdAt: at - 100, updatedAt: at - 5,
            metadata: { path: '/project', host: 'outage-host', machineId },
            manager: { sessionId: 'outage-lead' },
            active: false, activeAt: at - 5, presence: 0, latestTurnId: id + '-turn',
            latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: at - 10,
            ...overrides,
        });
        const first = worker('outage-first');
        const loaded = worker('outage-loaded');
        const withPermission = worker('outage-permission', {
            pendingPermissionRequestCount: 1, pendingRequestObservedAt: at - 5,
            viewer: createSessionViewerFixture({ relevance: { relevant: true, reasons: ['owned_by_me'] },
                attention: { needsAttention: true, reasons: ['permission_required'], primary: 'permission_required', presentation: 'full' } }),
            agentState: { controlledByUser: false,
                requests: { 'outage-independent-permission': { tool: 'Bash', arguments: { command: 'pwd' }, createdAt: at - 5 } } },
        });
        pendingCensusSessions.set(withPermission.id, withPermission);
        const idle = worker('outage-idle', { latestTurnId: null, latestTurnStatus: null });
        const finished = worker('outage-finished', { latestTurnStatus: 'completed' });
        const unplaced = worker('outage-unplaced', { metadata: { host: 'outage-host', path: '/project' } });
        const homeHosted = worker('outage-home-hosted', { runtimePlacement: { kind: 'home' } });
        const otherAccount = worker('outage-other-account', { ownerAccountId: 'other-account' });
        const otherHome = worker(first.id, { serverId: 'unrelated-home' });
        const sessions = Object.fromEntries([first, loaded, withPermission, idle, finished, unplaced, homeHosted, otherAccount].map(session => [session.id, session]));
        storage.setState({
            sessions: Object.fromEntries(Object.values(sessions).filter(session => session.id !== first.id).map(session => [session.id, session])),
            sessionListRowsByServerId: {
                [serverId]: Object.fromEntries(Object.values(sessions).map(session => [session.id, buildSessionListRenderableFromSession(session)])),
                'unrelated-home': { [otherHome.id]: buildSessionListRenderableFromSession(otherHome) },
            },
            ordinarySessionListMembershipByServerId: { [serverId]: Object.keys(sessions), 'unrelated-home': [otherHome.id] },
        });
        const publishMachine = (active: boolean) => storage.getState().applyMachines([createMachineFixture({
            id: machineId, active, activeAt: active ? at + 10 : at, presenceProtocolVersion: 1,
        })], true, { sourceServerId: serverId });
        const publishWorker = async (updateBody: Partial<Session>, offset: number) => {
            const state = storage.getState();
            const renderable = state.sessionListRowsByServerId[serverId][first.id];
            const patch = await buildUpdatedSessionListRenderablePatchFromSocketUpdate({ renderable,
                sessionEncryption: null, updateBody, updateSeq: renderable.seq + 1, updateCreatedAt: at + offset });
            state.applyServerScopedSessionListRowPatches(serverId, [{ sessionId: first.id, patch }]);
        };
        const standings = () => Object.fromEntries((model?.sharedCauses?.[0]?.affected ?? []).map(row => [row.address.id, row.standing]));
        publishMachine(false);
        const screen = await renderModel();
        try {
            expect(model?.sharedCauses).toMatchObject([{ kind: 'machine', serverId, machineId, standing: 'blocked' }]);
            expect(model?.sharedCauses?.[0]).toMatchObject({ idle: { length: 2 } });
            await vi.waitFor(() => expect(model?.items.find(item => item.focus.id === withPermission.id)?.view).toBe('needs_you'));
            expect(standings()).toEqual({ [first.id]: 'waiting', [loaded.id]: 'waiting', [withPermission.id]: 'needs_you' });
            // The computer's row speaks for the workers it holds up; none of them says it is stalled besides.
            expect(model?.workGroups.flatMap(group => group.items).flatMap(item => item.kind === 'stalled' ? [item.session.id] : [])).toContain(loaded.id);
            const stalled = () => model?.items.filter(item => item.key.startsWith('stalled:')).map(item => item.focus.id) ?? [];
            expect(stalled()).toContain(unplaced.id);
            expect(stalled()).not.toContain(loaded.id);
            expect(stalled()).not.toContain(withPermission.id);
            expect(await readInbox()).toMatchObject({ ok: true, result: { items: expect.arrayContaining([
                expect.objectContaining({ key: expect.stringMatching(/^stalled:/), focus: { kind: 'session', serverId, id: loaded.id } }),
                expect.objectContaining({ view: 'needs_you', focus: { kind: 'session', serverId, id: withPermission.id } }),
                expect.objectContaining({ key: expect.stringMatching(/^stalled:/), focus: { kind: 'session', serverId, id: unplaced.id } }),
            ]) } });
            await act(async () => publishMachine(true));
            expect(model?.sharedCauses).toMatchObject([{ standing: 'repaired', repairedAtMs: at + 10 }]);
            expect(standings()).toEqual({ [first.id]: 'unknown', [loaded.id]: 'unknown', [withPermission.id]: 'needs_you' });

            await act(async () => publishWorker({ latestTurnAuthorityInput: {
                turnId: first.latestTurnId!, localId: 'previous-input', observedAt: at + 8,
            } }, 11));
            expect(standings()[first.id]).toBe('unknown');
            await act(async () => publishWorker({ latestTurnAuthorityInput: {
                turnId: first.latestTurnId!, localId: 'accepted-input', observedAt: at + 12,
            } }, 12));
            expect(standings()).toEqual({ [first.id]: 'resumed', [loaded.id]: 'unknown', [withPermission.id]: 'needs_you' });
            await act(async () => publishWorker({ latestTurnId: first.latestTurnId, latestTurnStatus: 'failed', latestTurnStatusObservedAt: at + 13,
                lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed', code: 'session_host_lost', occurredAt: at + 13, source: 'stream_error' },
            }, 13));
            expect(standings()).toEqual({ [first.id]: 'stopped', [loaded.id]: 'unknown', [withPermission.id]: 'needs_you' });
        } finally { await screen.unmount(); }

        const reopened = await renderModel();
        try {
            expect(model?.sharedCauses).toEqual([]);
            expect(model?.items.some(item => item.focus.id === withPermission.id)).toBe(true);
        } finally { await reopened.unmount(); }
    });

    it('says once that an own account is signed out for every Session it stopped, and lets each go with its next turn', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const at = Date.now();
        const serviceId = 'happier.agent.claude/claude-subscription';
        const signedOut = (connectedService: Readonly<{ profileId: string | null; groupId: string | null }> | null,
            failureReason: 'authentication_required' | 'auth_expired' | 'refresh_failed' = 'authentication_required'): NonNullable<Session['lastRuntimeIssue']> => ({
            v: 1, scope: 'primary_session', status: 'failed', source: 'auth_error', code: 'provider_endpoint_auth_required', agentId: 'claude', occurredAt: at - 5,
            failureCause: { phase: 'authentication', failureReason },
            usageLimit: connectedService ? { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'manual',
                connectedService: { serviceId, ...connectedService } } : undefined,
        });
        const stopped = (id: string, connectedService: Parameters<typeof signedOut>[0], overrides: Partial<Session> = {}) => createSessionFixture({
            id, serverId, ownerAccountId: 'account-a', encryptionMode: 'plain', createdAt: at - 100, updatedAt: at - 5, metadata: { path: '/project', host: 'host' },
            latestTurnId: id + '-turn', latestTurnStatus: 'failed', latestTurnStatusObservedAt: at - 5, lastRuntimeIssue: signedOut(connectedService),
            viewer: createSessionViewerFixture({ relevance: { relevant: true, reasons: ['owned_by_me'] },
                attention: { needsAttention: true, reasons: ['failed'], primary: 'failed', presentation: 'full' } }), ...overrides,
        });
        const work = { profileId: 'work', groupId: null };
        const sessions = [
            // A limit of the same account names it too, and needs no sign-in.
            stopped('limited', work, { lastRuntimeIssue: { ...signedOut(work), source: 'usage_limit', code: 'usage_limit',
                failureCause: { phase: 'turn', failureReason: 'usage_limit' } } }),
            stopped('signed-out-alone', work), stopped('signed-out-pool', { profileId: 'work', groupId: 'studio' }),
            // One Session of another account, two whose account isn't named, the Agent's own sign-in, and another person's Session stay by themselves.
            stopped('signed-out-other', { profileId: 'other', groupId: null }), stopped('signed-out-lent', { profileId: null, groupId: null }),
            stopped('signed-out-lent-too', { profileId: null, groupId: null }),
            stopped('signed-out-own', null), stopped('signed-out-guest', work, { ownerAccountId: 'other-account' }),
        ];
        storage.setState({
            // The Sessions nobody opened: Home's list is all the Inbox has of them.
            sessions: {},
            sessionListRowsByServerId: { [serverId]: Object.fromEntries(sessions.map(session => [session.id, buildSessionListRenderableFromSession(session)])) },
            ordinarySessionListMembershipByServerId: { [serverId]: sessions.map(({ id }) => id) },
        });
        const publish = async (id: string, turn: string, latestTurnStatus: 'in_progress' | 'completed' | 'failed', offset: number,
            failureReason?: Parameters<typeof signedOut>[1]) => {
            const state = storage.getState();
            const renderable = state.sessionListRowsByServerId[serverId][id];
            const patch = await buildUpdatedSessionListRenderablePatchFromSocketUpdate({ renderable, sessionEncryption: null, updateSeq: renderable.seq + 1,
                updateCreatedAt: at + offset, updateBody: { latestTurnId: turn, latestTurnStatus, latestTurnStatusObservedAt: at + offset,
                    lastRuntimeIssue: latestTurnStatus === 'failed' ? signedOut(work, failureReason) : null } });
            await act(async () => state.applyServerScopedSessionListRowPatches(serverId, [{ sessionId: id, patch }]));
        };
        const standings = () => model?.sharedCauses.map(cause => Object.fromEntries(cause.affected.map(row => [row.address.id, row.standing])));
        const listed = () => model?.items.flatMap(item => item.focus.kind === 'session' ? [item.focus.id] : []) ?? [];
        const screen = await renderModel();
        try {
            expect(model?.sharedCauses).toMatchObject([{ kind: 'account', serverId, serviceId, profileId: 'work', affected: [{ groupId: null }, { groupId: 'studio' }] }]);
            expect(standings()).toEqual([{ 'signed-out-alone': 'waiting', 'signed-out-pool': 'waiting' }]);
            await vi.waitFor(() => expect(listed()).toEqual(expect.arrayContaining(['limited', 'signed-out-other', 'signed-out-lent', 'signed-out-lent-too', 'signed-out-own'])));
            expect(listed()).not.toContain('signed-out-alone');
            expect(listed()).not.toContain('signed-out-pool');
            expect(await readInbox()).toMatchObject({ ok: true, result: { items: expect.arrayContaining([
                expect.objectContaining({ type: 'update', focus: { kind: 'session', serverId, id: 'signed-out-alone' } }),
                expect.objectContaining({ type: 'update', focus: { kind: 'session', serverId, id: 'signed-out-pool' } }),
                expect.objectContaining({ type: 'update', focus: { kind: 'session', serverId, id: 'signed-out-other' } }),
            ]) } });

            await publish('signed-out-alone', 'went-on', 'in_progress', 10);
            expect(standings()).toEqual([{ 'signed-out-alone': 'resumed', 'signed-out-pool': 'waiting' }]);
            // Signed out again is one more failed turn of the same account.
            await publish('signed-out-alone', 'went-on', 'failed', 11);
            expect(standings()).toEqual([{ 'signed-out-alone': 'waiting', 'signed-out-pool': 'waiting' }]);
            await publish('signed-out-alone', 'again', 'completed', 12);
            await publish('signed-out-pool', 'pool-again', 'in_progress', 13);
            expect(model?.sharedCauses).toEqual([]);

            // An account whose sign-in ran out may be renewed by its computer: it needs the person once its Home says so.
            const accountStatus = (status: 'connected' | 'needs_reauth') => act(async () => storage.setState(state => ({ profile: { ...state.profile, id: 'account-a',
                connectedAccountsV4: [{ ref: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'work' }, status,
                    authenticationModeId: 'oauth', configurationReady: true, configurationRevision: null, revisionSemantics: 'revisioned',
                    credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', scopes: [] }] } })));
            await accountStatus('connected');
            await publish('signed-out-alone', 'ran-out', 'failed', 14, 'auth_expired');
            await publish('signed-out-pool', 'pool-ran-out', 'failed', 15, 'refresh_failed');
            expect(model?.sharedCauses).toEqual([]);
            await accountStatus('needs_reauth');
            expect(standings()).toEqual([{ 'signed-out-alone': 'waiting', 'signed-out-pool': 'waiting' }]);
            // Signed in again, the row stays for the work that hasn't gone on.
            await accountStatus('connected');
            expect(standings()).toEqual([{ 'signed-out-alone': 'waiting', 'signed-out-pool': 'waiting' }]);
            // What a person stopped isn't waiting for the sign-in, and nothing of it is left once the other has gone on.
            const patchRow = (patch: Partial<ReturnType<typeof buildSessionListRenderableFromSession>>) => act(async () =>
                storage.getState().applyServerScopedSessionListRowPatches(serverId, [{ sessionId: 'signed-out-alone', patch }]));
            await patchRow({ active: false });
            await patchRow({ workerQuestionHandling: { answersWorkerQuestions: false, explicitlyStopped: true } });
            expect(standings()).toEqual([{ 'signed-out-pool': 'waiting' }]);
            await publish('signed-out-pool', 'pool-renewed', 'in_progress', 17);
            expect(model?.sharedCauses).toEqual([]);
        } finally { await screen.unmount(); }
    });

    it('keeps a list-only lead title current and private without reading transcript bodies on unrelated arrivals', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const lead = createSessionListRenderableSessionFixture({ id: 'list-only-lead', serverId,
            metadata: { name: 'Payments rollout', path: '/project', host: 'qa-host' } });
        const worker = createSessionFixture({ id: 'list-only-worker', serverId, active: true,
            manager: { sessionId: lead.id }, pendingPermissionRequestCount: 1, pendingRequestObservedAt: Date.now() });
        storage.setState({ sessions: { [worker.id]: worker }, sessionMessages: {},
            sessionListRowsByServerId: { [serverId]: {
                [lead.id]: lead,
                [worker.id]: createSessionListRenderableSessionFixture({ ...worker, hasPendingPermissionRequests: true }),
            } }, ordinarySessionListMembershipByServerId: { [serverId]: [lead.id, worker.id] } });
        const renders = vi.fn();
        const screen = await renderModel(<><MountedInboxContent /><CountInboxRenders onRender={renders} /></>);
        try {
            await vi.waitFor(() => expect(model?.items.find(item => item.focus.id === worker.id)?.reportsTo)
                .toEqual({ address: { serverId, sessionId: lead.id }, title: 'Payments rollout' }));
            expect(screen.getTextContent()).toContain('Reports to Payments rollout');
            const row = model!.items.find(item => item.focus.id === worker.id);
            const projectItems = vi.spyOn(inboxItemProjection, 'buildInboxItems');
            renders.mockClear();
            let bodyReads = 0;
            const messages = Array.from({ length: 1_000 }, (_, index): import('@happier-dev/session-core/raw').NormalizedMessage => ({
                id: `unrelated-${index}`, seq: index + 1, localId: null, createdAt: index + 1, role: 'user', isSidechain: false,
                content: { type: 'text', text: 'Unrelated work' },
            }));
            await act(async () => { storage.getState().applyMessages('unrelated-session', messages); });
            expect(projectItems).not.toHaveBeenCalled();
            const transcript = storage.getState().sessionMessages['unrelated-session']!;
            for (const message of Object.values(transcript.messagesById)) {
                const kind = message.kind;
                Object.defineProperty(message, 'kind', { configurable: true, enumerable: true,
                    get: () => { bodyReads++; return kind; } });
            }
            await act(async () => storage.setState(state => ({ sessionMessages: { ...state.sessionMessages,
                'unrelated-session': { ...transcript, messagesVersion: transcript.messagesVersion + 1 },
            } })));
            expect(model!.items.find(item => item.focus.id === worker.id)).toBe(row);
            expect(bodyReads).toBe(0);
            expect(projectItems).not.toHaveBeenCalled();
            expect(renders).not.toHaveBeenCalled();
            const appearanceKey = buildSessionOrganizationSessionKey(serverId, worker.id);
            await act(async () => { storage.getState().setSessionAppearanceOptimistic(serverId, worker.id, {
                sessionId: worker.id, display: { t: 'plain', v: { color: { kind: 'accent', key: 'purple' } } },
                displayState: { status: 'available', value: null }, updatedAt: Date.now(),
            }); });
            await vi.waitFor(() => expect(model?.sessionPresentation.sessionsNeedingAttention.find(entry => entry.candidate.sessionId === worker.id)?.appearanceColor)
                .toEqual({ kind: 'accent', key: 'purple' }));
            expect(projectItems).toHaveBeenCalled();
            projectItems.mockRestore();
            expect(model?.items.find(item => item.focus.id === worker.id)).toHaveProperty('appearanceColor', { kind: 'accent', key: 'purple' });
            expect(storage.getState().sessionOrganizationAppearancesBySessionKey[appearanceKey]).toBeDefined();
            await act(async () => { storage.getState().setSessionAppearanceOptimistic(serverId, worker.id, null); });
            await vi.waitFor(() => expect(model?.sessionPresentation.sessionsNeedingAttention.find(entry => entry.candidate.sessionId === worker.id)?.appearanceColor).toBeNull());
            expect(model?.items.find(item => item.focus.id === worker.id)).toHaveProperty('appearanceColor', null);
            await act(async () => storage.setState(state => ({ sessionListRowsByServerId: {
                ...state.sessionListRowsByServerId, [serverId]: { ...state.sessionListRowsByServerId[serverId],
                    [lead.id]: { ...lead, metadata: { ...lead.metadata!, name: 'Revised lead' } },
                },
            } })));
            await vi.waitFor(() => expect(model?.items.find(item => item.focus.id === worker.id)?.reportsTo?.title).toBe('Revised lead'));
            await act(async () => storage.setState(state => ({ sessionListRowsByServerId: {
                ...state.sessionListRowsByServerId, [serverId]: { ...state.sessionListRowsByServerId[serverId],
                    [lead.id]: { ...lead, encryptedContentAvailability: 'encrypted_content_unavailable' },
                },
            } })));
            await vi.waitFor(() => expect(model?.items.find(item => item.focus.id === worker.id)?.reportsTo?.title).toBeNull());
            expect(screen.getTextContent()).not.toContain('Payments rollout');
            expect(screen.getTextContent()).not.toContain('Revised lead');
        } finally { await screen.unmount(); }
    });

    it('groups a background-Home list-only worker under its lead, and a focused-Home worker likewise', async () => {
        listRuns.mockResolvedValue(page([]));
        const focusedHome = appliedSnapshot().serverId;
        const backgroundHome = 'background-home';
        const rowsFor = (serverId: string, prefix: string) => {
            const lead = createSessionListRenderableSessionFixture({ id: `${prefix}-lead`, serverId,
                metadata: { name: `${prefix} rollout`, path: '/project', host: 'qa-host' } });
            const worker = createSessionFixture({ id: `${prefix}-worker`, serverId, active: true,
                manager: { sessionId: lead.id }, pendingPermissionRequestCount: 1, pendingRequestObservedAt: Date.now() });
            return { lead, worker, rows: {
                [lead.id]: lead,
                [worker.id]: createSessionListRenderableSessionFixture({ ...worker, hasPendingPermissionRequests: true }),
            } };
        };
        const focused = rowsFor(focusedHome, 'focused');
        const background = rowsFor(backgroundHome, 'background');
        storage.setState({ sessions: {}, sessionMessages: {},
            sessionListRowsByServerId: { [focusedHome]: focused.rows, [backgroundHome]: background.rows },
            ordinarySessionListMembershipByServerId: {
                [focusedHome]: [focused.lead.id, focused.worker.id], [backgroundHome]: [background.lead.id, background.worker.id],
            } });
        const screen = await renderModel();
        try {
            await vi.waitFor(() => expect(model?.workGroups.flatMap(group => group.items.map(item => item.kind === 'session'
                ? item.entry.candidate.sessionId : null))).toEqual(expect.arrayContaining([focused.worker.id, background.worker.id])));
            expect(model!.workGroups.map(group => ({
                root: group.root.kind === 'lead' ? group.root.sessionId : group.root.kind,
                workers: group.items.flatMap(item => item.kind === 'session' ? [item.entry.candidate.sessionId] : []),
            }))).toEqual(expect.arrayContaining([
                { root: focused.lead.id, workers: [focused.worker.id] },
                { root: background.lead.id, workers: [background.worker.id] },
            ]));
            expect(model!.workGroups.some(group => group.root.kind === 'other')).toBe(false);
        } finally { await screen.unmount(); }
    });

    it('reads separate equal-id leads and workers on different Homes through inbox.get', async () => {
        listRuns.mockResolvedValue(page([]));
        const homes = [appliedSnapshot().serverId, 'background-home'];
        const rows = Object.fromEntries(homes.map(serverId => [serverId, {
            lead: createSessionListRenderableSessionFixture({ id: 'lead', serverId }),
            worker: createSessionListRenderableSessionFixture({ id: 'worker', serverId, active: true,
                manager: { sessionId: 'lead' }, hasPendingPermissionRequests: true }),
        }]));
        storage.setState({ sessions: {}, sessionMessages: {}, sessionListRowsByServerId: rows,
            ordinarySessionListMembershipByServerId: Object.fromEntries(homes.map(home => [home, ['lead', 'worker']])) });
        const screen = await renderModel();
        try {
            await vi.waitFor(() => expect(model?.sessionPresentation.sessionsNeedingAttention).toHaveLength(2));
            const response = await readInbox();
            expect(response).toMatchObject({ ok: true, result: { status: 'ready', groups: expect.arrayContaining(homes.map(serverId => expect.objectContaining({
                root: { kind: 'lead', serverId, sessionId: 'lead' },
                items: [expect.objectContaining({ kind: 'session', serverId, sessionId: 'worker' })],
            }))) } });
            expect(model!.workGroups).toHaveLength(2);
            expect(new Set(model!.workGroups.map(group => group.key)).size).toBe(2);
        } finally { await screen.unmount(); }
    });

    it('keeps a background same-id snooze beside focused-Home attention through inbox.get', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const background = createSessionFixture({ id: 'same-worker', serverId: 'background-home',
            manager: { sessionId: 'lead' } });
        const remindAt = Date.now() + 60_000;
        storage.setState({ sessions: { [background.id]: background }, sessionMessages: {},
            sessionListRowsByServerId: { [serverId]: {
                [background.id]: createSessionListRenderableSessionFixture({ id: background.id, serverId,
                    active: true, manager: { sessionId: 'lead' }, hasPendingPermissionRequests: true }),
            } }, ordinarySessionListMembershipByServerId: { [serverId]: [background.id] },
            sessionOrganizationAttentionStandingsBySessionKey: {
                [buildSessionOrganizationSessionKey('background-home', background.id)]: {
                    sessionId: background.id, standing: true, remindAt, updatedAt: 1,
                },
            } });
        const screen = await renderModel();
        try {
            await vi.waitFor(() => expect(model?.sessionPresentation.sessionsNeedingAttention).toHaveLength(1));
            expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'ready', groups: [
                { root: { kind: 'lead', serverId, sessionId: 'lead' },
                    items: [{ kind: 'session', serverId, sessionId: background.id }] },
                { root: { kind: 'lead', serverId: 'background-home', sessionId: 'lead' },
                    items: [{ kind: 'snoozed', serverId: 'background-home', sessionId: background.id, remindAt }] },
            ] } });
        } finally { await screen.unmount(); }
    });

    it('does not borrow a hydrated foreign ancestor for a missing background lead in inbox.get', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const ancestor = createSessionFixture({ id: 'missing-lead', serverId, manager: { sessionId: 'foreign-root' } });
        const worker = createSessionListRenderableSessionFixture({ id: 'background-worker', serverId: 'background-home',
            active: true, manager: { sessionId: ancestor.id }, hasPendingPermissionRequests: true });
        storage.setState({ sessions: { [ancestor.id]: ancestor }, sessionMessages: {},
            sessionListRowsByServerId: { 'background-home': { [worker.id]: worker } },
            ordinarySessionListMembershipByServerId: { 'background-home': [worker.id] } });
        const screen = await renderModel();
        try {
            await vi.waitFor(() => expect(model?.sessionPresentation.sessionsNeedingAttention).toHaveLength(1));
            expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'ready', groups: [
                { root: { kind: 'lead', serverId: 'background-home', sessionId: ancestor.id },
                    items: [{ kind: 'session', serverId: 'background-home', sessionId: worker.id }] },
            ] } });
            expect(model!.workGroups[0]?.root).toEqual({ kind: 'lead', serverId: 'background-home',
                sessionId: ancestor.id, session: null });
        } finally { await screen.unmount(); }
    });

    it('carries loaded lead and WorkerUpdate facts through message-only updates', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const lead = createSessionFixture({ id: 'report-lead', serverId,
            metadata: { name: 'Payments rollout', path: '/project', host: 'qa-host' } });
        const worker = createSessionFixture({ id: 'report-worker', serverId, active: true,
            manager: { sessionId: lead.id }, pendingPermissionRequestCount: 1, pendingRequestObservedAt: Date.now() });
        const otherLead = createSessionFixture({ id: 'other-report-lead', serverId,
            metadata: { name: 'Next lead', path: '/project', host: 'qa-host' } });
        const notice = (seq: number, headline: string): import('@happier-dev/session-core/raw').NormalizedMessage => ({
            id: `worker-update-${seq}`, seq, localId: null, createdAt: seq, role: 'event', isSidechain: false,
            content: { type: 'worker-update', update: { v: 1, workerKind: 'session', workerId: worker.id,
                ownerState: 'settled', wake: 'finished', headline, canInspect: true } },
        });
        storage.setState({ sessions: { [lead.id]: lead, [worker.id]: worker, [otherLead.id]: otherLead },
            sessionListRowsByServerId: { [serverId]: {
                [lead.id]: createSessionListRenderableSessionFixture(lead),
                [worker.id]: createSessionListRenderableSessionFixture({ ...worker, hasPendingPermissionRequests: true }),
            } }, ordinarySessionListMembershipByServerId: { [serverId]: [lead.id, worker.id] }, sessionMessages: {} });
        storage.getState().applyMessages(lead.id, [notice(1, 'Runbook drafted')]);
        const screen = await renderModel();
        try {
            await vi.waitFor(() => expect(model?.items.find(item => item.focus.id === worker.id)).toMatchObject({
                reportsTo: { address: { serverId, sessionId: lead.id }, title: 'Payments rollout' },
                workerUpdateHeadline: expect.stringContaining('Runbook drafted'),
            }));
            await act(async () => { storage.getState().applyMessages(lead.id, [notice(2, 'Runbook revised')]); });
            await vi.waitFor(() => expect(model?.items.find(item => item.focus.id === worker.id)?.workerUpdateHeadline)
                .toContain('Runbook revised'));
            const row = model!.items.find(item => item.focus.id === worker.id);
            await act(async () => { storage.getState().applyMessages(otherLead.id, [
                { id: 'unrelated-prompt', seq: 1, localId: null, createdAt: 1, role: 'user', isSidechain: false,
                    content: { type: 'text', text: 'Unrelated work' } },
            ]); });
            expect(model!.items.find(item => item.focus.id === worker.id)).toBe(row);
            await act(async () => storage.setState(state => ({ sessions: { ...state.sessions,
                [worker.id]: { ...state.sessions[worker.id]!, manager: { sessionId: otherLead.id } },
            } })));
            await vi.waitFor(() => expect(model?.items.find(item => item.focus.id === worker.id)?.reportsTo)
                .toEqual({ address: { serverId, sessionId: otherLead.id }, title: 'Next lead' }));
        } finally { await screen.unmount(); }
    });

    it('keeps Triage PRs current and reports unavailable Triage alongside an approval on both Inbox Action paths', async () => {
        listRuns.mockResolvedValue(page([]));
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const serverId = lifetime.scope.serverId;
        const { PLUGIN_MANIFEST } = await import('@happier-dev/plugins-triage/manifest');
        const { activate } = await import('@happier-dev/plugins-triage/happier-plugin-ui/triage-account-runtime');
        const { CHANNELS_PLUGIN } = await import('@happier-dev/plugins-channels/manifest');
        const { GITHUB_PLUGIN } = await import('../../../../../packages/plugins/scm-github/src/manifest');
        const { channelsProviderDescriptorFixture } =
            await import('../../../../../packages/plugins/channels/src/testkit/operationOnlyTargetedContributionsFixture');
        const { createPluginTestkit } = await import('@happier-dev/plugin-sdk/testing');
        const { observeSessionPullRequestWatchAction } = await import('../../../../../packages/plugins/channels/src/sessionPullRequestWatch');
        const { MemoryCollection } = await import('../../../../../packages/plugins/channels/src/testkit/memoryCollection');
        const { CHANNEL_STATE_COLLECTION } = await import('../../../../../packages/plugins/channels/src/collections');
        const { withChannelStateSessionIdentity } = await import('../../../../../packages/plugins/channels/src/collectionMigrations');
        const { sessionPullRequestBindingFixture } =
            await import('../../../../../packages/plugins/channels/src/testkit/sessionPullRequestBindingFixture');
        const attempt = { sessionId: 'linked-session', runId: 'returned' };
        const issue = { source: { pluginId: 'happier.scm.github', localId: 'issues' },
            kindId: 'issue', collisionScope: 'acme/widgets', entryId: '12' };
        const makeTask = (id: string, title: string, ownerAccountId = lifetime.scope.accountId, {
            state = 'ready_for_review', issueRef = issue, access = 'owner', deploy = false, merge = false, parentId,
        }: { parentId?: string; state?: 'ready_for_review' | 'completed'; issueRef?: typeof issue;
            access?: 'view' | 'edit' | 'owner'; deploy?: boolean; merge?: boolean } = {}) => TaskResourceV1Schema.parse({
            taskId: id, ownerAccountId, access, version: 3, encryptionMode: 'plain', encryptedDataKey: null,
            ...(ownerAccountId === lifetime.scope.accountId ? {} : { ownerDisplayName: 'Nora' }),
            content: { t: 'plain', v: {
                id, title, about: issueRef, ...(parentId ? { parentId } : {}), state, done: state === 'completed', createdAt: 1, updatedAt: 30,
                settledClaim: { attempt, expectedVersion: 2 }, report: `What ${id} did`,
                ...(deploy || merge ? { handoff: {
                    kind: 'mark_completed_on_merge', taskId: id, attempt, returnVersion: 3,
                    prRef: { url: 'https://github.com/acme/widgets/pull/42' },
                    ...(deploy ? { requireCleanDeployment: true, mergeCommitSha: 'a'.repeat(40),
                        deployTo: { projectSourceId: 'widgets', environmentId: 'production' } } : {}),
                } } : {}),
            } },
        });
        const own = makeTask('own', 'Returned widgets');
        const shared = makeTask('shared', 'Returned widgets', 'colleague', { access: 'view' });
        const finished = makeTask('finished', 'Completed return', lifetime.scope.accountId, { state: 'completed' });
        const deploying = makeTask('deploy', 'Waiting for deployment', lifetime.scope.accountId, {
            issueRef: { ...issue, collisionScope: 'acme/payments' }, deploy: true, parentId: 'phase',
        });
        const job = makeTask('job', 'Spring release', lifetime.scope.accountId, { state: 'completed' });
        const phase = makeTask('phase', 'Payments phase', lifetime.scope.accountId, { state: 'completed', parentId: 'job' });
        const merging = makeTask('merge', 'Ready to merge', lifetime.scope.accountId, {
            issueRef: { ...issue, collisionScope: 'acme/shipping' }, merge: true,
        });
        let returnedTasks: ReturnType<typeof makeTask>[] = [];
        let taskReadFails = false;
        const taskReads: (readonly TaskResourceAddressV1[] | null)[] = [];
        readInboxTasks = selection => {
            const selected = selection === null ? null : TaskResourceSelectionV1Schema.parse(JSON.parse(selection)).tasks;
            taskReads.push(selected);
            if (taskReadFails) return Response.json({ error: 'unavailable' }, { status: 503 });
            return Response.json({
                ...(selected ? { selectionApplied: true } : {}),
                tasks: selected ? returnedTasks.filter(row => selected.some(task =>
                    task.ownerAccountId === row.ownerAccountId && task.taskId === row.taskId)) : returnedTasks,
            });
        };
        let cursor = 0;
        const changeTask = (task: TaskResourceAddressV1) => act(async () => {
            publishActivePluginCollectionChanges([{ cursor: ++cursor, kind: 'kv', changedAt: cursor,
                entityId: buildTaskResourceChangeEntityIdV1({ ownerAccountId: task.ownerAccountId, taskId: task.taskId }) }],
            undefined, lifetime.scope);
        });
        let inventoryStatus: ReturnType<typeof useAccountTaskInventory>['status'];
        function OtherInventoryReader() {
            inventoryStatus = useAccountTaskInventory(lifetime).status;
            return null;
        }
        const state = new MemoryCollection();
        let prSessionUnavailable = false;
        for (const [id, number] of [['one', 1], ['two', 2]] as const) {
            const binding = sessionPullRequestBindingFixture(id, 'linked-session', number, 'open');
            await state.put(withChannelStateSessionIdentity(binding, binding.payload.target), { expectedRevision: 'absent' });
        }
        // Only persistent Data, Settings IO and host Session discovery are boundaries; both plugin owners stay real.
        const services = {
            targetedContributions: channelsProviderDescriptorFixture(GITHUB_PLUGIN.manifest),
            storage: {
                // The real testkit accepts the full host service; this fixture admits Account Data only.
                get ephemeral(): never { throw new Error('Watch metadata must not acquire ephemeral storage'); },
                get daemonSession(): never { throw new Error('Watch metadata must not acquire daemon Session storage'); },
                get daemon(): never { throw new Error('Watch metadata must not acquire daemon storage'); },
                ...({ account: { collection: (definition: { id: string }) => {
                    if (definition.id !== CHANNEL_STATE_COLLECTION.id) throw new Error('Unexpected Collection');
                    return state;
                } } } as unknown as import('@happier-dev/plugin-sdk/actions').PluginAccountActionContext['services']['storage']),
            },
            actions: { execute: async (id: string, input: unknown) => {
                if (id !== 'session.targets.resolve' || !input || typeof input !== 'object' || !('target' in input)
                    || typeof input.target !== 'string') {
                    throw new Error('Watch metadata must not acquire native status');
                }
                return { coverage: 'complete', addresses: prSessionUnavailable ? [] : [{ sessionId: input.target, serverId }], error: null };
            } } as unknown as import('@happier-dev/plugin-sdk').PluginServices['actions'],
            settings: { forScope: () => ({ snapshot: async () => ({ scope: { kind: 'account' as const }, revision: '1', values: {} }),
                get: async () => null, describe: () => [], watch: () => ({ dispose() {} }),
                set: async () => { throw new Error('Read only'); }, reset: async () => { throw new Error('Read only'); } }) },
        } satisfies Pick<import('@happier-dev/plugin-sdk').PluginServices, 'storage' | 'actions' | 'settings' | 'targetedContributions'>;
        const channels = await createPluginTestkit({ manifest: CHANNELS_PLUGIN.manifest, module: CHANNELS_PLUGIN, services });
        const session = createSessionFixture({ id: 'linked-session', serverId, updatedAt: 123,
            metadataLayoutVersion: 1, metadata: null,
            ownerMetadataView: { name: 'Payments rollout', path: '/project', host: 'qa-host' } });
        storage.setState({ sessions: {},
            sessionListRowsByServerId: { [serverId]: { [session.id]: buildSessionListRenderableFromSession(session) } },
            ordinarySessionListMembershipByServerId: { [serverId]: [session.id] } });
        const pluginId = PLUGIN_MANIFEST.id;
        const resources = (PLUGIN_MANIFEST.contributes?.resources ?? [])
            .filter(resource => resource.source === 'dynamic').map(resource => PluginDynamicResourceContributionV2Schema.parse(resource));
        const index = resources.find(resource => resource.sessionInbox);
        expect(index).toBeDefined();
        if (!index) throw new Error('Expected the Triage Session Inbox index');
        const detailId = index.sessionInbox!.detailResourceId;
        const hostAccountOrigin = { ...lifetime.scope, custodyId: 'triage-inbox-custody',
            sourceCustody: { kind: 'bundled_first_party' as const, packagedRuntime: {
                kind: 'source_declaration' as const, packageName: '@happier-dev/plugins-triage' } } };
        const declarations = resources.filter(resource => resource.id === index.id || resource.id === detailId)
            .map(resource => ({ ...PluginProjectedResourceV2Schema.parse({ id: resource.id, pluginId,
                occurrenceId: hostAccountOrigin.custodyId, resourceKind: resource.kind, scope: resource.scope,
                contentType: resource.contentType, execution: resource.execution,
                ...(resource.sessionInbox ? { sessionInbox: resource.sessionInbox } : {}) }), hostAccountOrigin }));
        const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, installedPackagesById: { [pluginId]: {
            id: pluginId, displayName: 'Triage', enabled: true, occurrenceId: hostAccountOrigin.custodyId,
            source: { kind: 'local', locator: '/triage/inbox' } } },
            resourcesById: Object.fromEntries(declarations.map(resource => [`${pluginId}/${resource.id}`, resource])) };
        const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
        const unpublish = publishCommittedAppShellPluginUiProjection(() => projection);
        const { createPluginReactNativeBundleCache } = await import('@/components/plugins/reactNative/bundleCache');
        const { getInstalledPluginUiClientExecutableComposition } = await import('@/components/plugins/reactNative/clientExecutableContributions');
        const composition = getInstalledPluginUiClientExecutableComposition();
        if (index.execution?.target !== 'account') throw new Error('Expected the portable Triage index');
        const target = { realm: 'account' as const, ...index.execution.account, platform: 'web' as const };
        const cache = createPluginReactNativeBundleCache();
        const identity = { pluginId, contributionId: `resources/${index.id}`, artifactId: target.artifactId,
            artifactDigest: `sha256:${'a'.repeat(64)}` as const, platform: 'web' as const };
        cache.putInstalledArtifact({ identity, format: 'plainJs', bytes: new TextEncoder().encode('exports.activate = function() {};') });
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        const queries = vi.spyOn(state, 'query');
        const watchReads: import('@happier-dev/plugin-sdk').JsonValue[] = [];
        const activationErrors: string[] = [];
        try {
            const attempts = await composition.reconcile([{ pluginId, contributes: PLUGIN_MANIFEST.contributes ?? {},
                target, executionOrigin: null,
                occurrenceId: hostAccountOrigin.custodyId, pluginVersion: PLUGIN_MANIFEST.version, accountLifetime: lifetime,
                hostUiApiRange: '^1.0.0', cache, identity, moduleReference: { exportName: 'activate' },
                // Cross-plugin transport invokes the real registered Channels Action; no metadata assembler is mocked.
                backend: { backendId: 'commonJs', available: true, diagnostics: [], loadInstalledBundle: async () =>
                    (api: import('@happier-dev/plugin-sdk').PluginAccountApi) => {
                        try { return activate({ ...api, resources: {
                        registerDynamicResource: (id, runtime) => api.resources.registerDynamicResource(id, {
                            read: options => runtime.read({ ...options, readAction: async (ref, input, readOptions) => {
                                if (ref.pluginId !== 'happier.channels' || ref.localId !== 'session-pull-request-watch-v1') {
                                    throw new Error('Index must only read the public Watch metadata Action');
                                }
                                watchReads.push(input);
                                return { ok: true, result: await channels.invokeAction(ref.localId, input,
                                    { surface: 'ui', signal: readOptions?.signal }) };
                            } }),
                            observe: (invalidate, options) => runtime.observe(invalidate, { ...options,
                                observeAction: async (ref, input, notify, readOptions) => {
                                    if (ref.pluginId !== 'happier.channels' || ref.localId !== 'session-pull-request-watch-v1') {
                                        throw new Error('Index must only observe the public Watch metadata Action');
                                    }
                                    return observeSessionPullRequestWatchAction(input, notify,
                                        { services, invokedAtMs: Date.now(), signal: readOptions?.signal ?? options.signal });
                                } }),
                        }),
                        } }); } catch (error) {
                            activationErrors.push(error instanceof Error ? `${error.name}: ${error.message}` : 'Unknown activation exception');
                            throw error;
                        }
                    },
                }, authority: { kind: 'account', ...lifetime.scope, custodyId: hostAccountOrigin.custodyId },
                isCurrent: lifetime.isCurrent }]);
            expect(activationErrors).toEqual([]);
            expect(attempts.map(attempt => attempt.result)).toEqual([{ ok: true }]);
            const value: AppShellPluginUiProjectionValue = { pluginUiProjection: projection, pluginBrowserProjection: null,
                phase: 'establishing', interactionEnabled: false, machineId: null, serverId, platform: 'web', accountLifetime: lifetime,
                reloadConnectedAccountProjection: () => {}, clientExecutableActivation: { status: 'ready' }, reloadClientExecutables: () => {} };
            const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
            let plugins = value;
            const view = (active: boolean, readInventory = false, shown: 'needs_you' | 'updates' = 'updates', detail?: React.ReactNode) => <PluginSurfaceFocusEligibilityProvider active={active}>
                <AppShellPluginUiProjectionValueProvider value={plugins}>
                    {readInventory && <OtherInventoryReader />}
                    <InboxModelProvider><Probe /><MountedInboxContent view={shown} />{detail}</InboxModelProvider>
                </AppShellPluginUiProjectionValueProvider></PluginSurfaceFocusEligibilityProvider>;
            screen = await renderScreen(view(false));
            expect(queries).not.toHaveBeenCalled();
            await screen.update(view(true));
            await vi.waitFor(() => expect(model?.items.filter(item => item.focus.kind === 'session')).toHaveLength(1));
            expect(model!.workGroups.flatMap(group => group.items)).toEqual([
                expect.objectContaining({ kind: 'landing', session: expect.objectContaining({ id: session.id }),
                    link: expect.objectContaining({ number: 1, url: 'https://github.com/acme/widgets/pull/1', state: 'open', observedAt: 10 }) }),
            ]);
            expect(screen.findHostByTestId(`inbox.landing.${session.id}`)).not.toBeNull();
            expect(screen.findHostByTestId(`inbox.landing.${session.id}.settle`)).not.toBeNull();
            expect(screen.getTextContent()).toContain('Payments rollout');
            expect(model!.items[0]!.title).toBe('Payments rollout');
            const read = await readInbox();
            expect(read).toMatchObject({ ok: true, result: { groups: [expect.objectContaining({ items: [expect.objectContaining({
                kind: 'landing', sessionId: session.id, pullRequestUrl: 'https://github.com/acme/widgets/pull/1', pullRequestState: 'open',
            })] })] } });
            expect(model!.items[0]).toMatchObject({ producer: 'live', type: 'update', createdAt: 123,
                focus: { kind: 'session', id: session.id, serverId }, pluginSessionRows: [expect.objectContaining({ pluginId })] });
            expect(model!.items[0]!.pluginSessionRows![0]!.detailBinding).toMatchObject({ machineId: null,
                context: { kind: 'session', sessionId: session.id }, accountResource: { id: detailId } });
            expect(watchReads.length).toBeGreaterThan(0);
            expect(watchReads.every(input => input !== null && typeof input === 'object' && 'kind' in input && input.kind === 'list')).toBe(true);
            const initialReads = watchReads.length;
            const unchangedLanding = model!.workGroups;
            await act(async () => { storage.setState({ machines: {} }); });
            expect(model!.workGroups).toBe(unchangedLanding);
            const now = Date.now();
            const requested = createSessionFixture({ ...session, active: true, pendingUserActionRequestCount: 1,
                pendingRequestObservedAt: now, agentState: { requests: { question: { tool: 'AskUserQuestion', kind: 'user_action',
                    arguments: { questions: [{ question: 'Continue?' }] }, createdAt: now,
                    questionV1: SessionQuestionContextV1Schema.parse({ mode: 'continue', assumption: 'Keep working', lasting: false, type: 'blocked' }) } } } });
            await act(async () => { storage.setState({ sessions: { [session.id]: requested },
                sessionListRowsByServerId: { [serverId]: { [session.id]: createSessionListRenderableSessionFixture({ ...requested,
                    hasPendingUserActionRequests: true }) } }, sessionOrganizationAttentionStandingsBySessionKey: {
                    [buildSessionOrganizationSessionKey(serverId, session.id)]: { sessionId: session.id, standing: false, updatedAt: now },
                } }); });
            await vi.waitFor(() => expect(model?.items.filter(item => item.focus.id === session.id))
                .toEqual([expect.objectContaining({ type: 'blocked', pluginSessionRows: [expect.objectContaining({ pluginId })] })]));
            await act(async () => { storage.setState({ sessions: { [session.id]: session },
                sessionListRowsByServerId: { [serverId]: { [session.id]: createSessionListRenderableSessionFixture(session) } } }); });
            await vi.waitFor(() => expect(model?.items.filter(item => item.focus.id === session.id)).toEqual([]));
            await act(async () => { storage.setState({ sessionOrganizationAttentionStandingsBySessionKey: {} }); });
            await vi.waitFor(() => expect(model?.items.filter(item => item.focus.id === session.id)).toHaveLength(1));
            expect(watchReads).toHaveLength(initialReads); // Session/request/standing changes never reread retained PR metadata.
            await act(async () => {
                const binding = sessionPullRequestBindingFixture('one', session.id, 1, 'merged');
                await state.put(withChannelStateSessionIdentity(binding, binding.payload.target), { expectedRevision: 1 });
            });
            await vi.waitFor(() => expect(model!.workGroups.flatMap(group => group.items))
                .toEqual([expect.objectContaining({ kind: 'landing', link: expect.objectContaining({ number: 2, state: 'open' }) })]));
            await screen.pressByTestIdAsync(`inbox.landing.${session.id}.settle`);
            expect(executed).toEqual([
                { actionId: 'session.attention.set', input: { sessionId: session.id, standing: false } },
                { actionId: 'session.read_state.set', input: { sessionId: session.id, state: 'read' } },
            ]);
            await vi.waitFor(() => expect(model!.workGroups.flatMap(group => group.items)).toEqual([]));
            await act(async () => { for (const id of ['one', 'two']) await state.delete(id, { expectedRevision: id === 'one' ? 2 : 1 }); });
            await vi.waitFor(() => expect(model?.items.filter(item => item.focus.id === session.id)).toEqual([]));
            expect(resourceBoundary.request).not.toHaveBeenCalled();

            const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
                createdBy: { surface: 'cli' }, actionId: 'account.name.set', actionArgs: { name: 'Captain' }, summary: 'Change name',
                executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
                    serverId, actionId: 'account.name.set', requestId: 'triage-approval' } });
            const approval: DecryptedArtifact = { id: 'triage-approval', isDecrypted: true, title: request.summary,
                header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request),
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
            const binding = sessionPullRequestBindingFixture('three', session.id, 3, 'open');
            const changePr = async (unavailable: boolean, revision: number | 'absent') => {
                await act(async () => {
                    prSessionUnavailable = unavailable;
                    await state.put(withChannelStateSessionIdentity(binding, binding.payload.target), { expectedRevision: revision });
                });
            };
            await act(async () => {
                seedArtifacts({ [approval.id]: approval });
                storage.setState({ sessionOrganizationAttentionStandingsBySessionKey: {} });
            });
            await changePr(true, 'absent');
            await vi.waitFor(() => expect(model!.openApprovals.map(row => row.id)).toEqual([approval.id]));
            await vi.waitFor(() => expect(model!.isComplete).toBe(false));

            const incomplete = { ok: true, result: { status: 'partial', refreshFailed: true, approvalIds: [approval.id],
                coverage: { sources: expect.arrayContaining([{ source: 'live_items', status: 'partial', reason: 'content_unavailable' }]) } } };
            const current = { ok: true, result: { status: 'ready', refreshFailed: false, approvalIds: [approval.id] } };
            expect.soft(await readInbox()).toMatchObject(incomplete);
            const { InboxActionReadHost } = await import('./InboxActionReadHost');
            const onDemand = <AppShellPluginUiProjectionValueProvider value={value}><InboxActionReadHost /></AppShellPluginUiProjectionValueProvider>;
            await screen.update(onDemand);
            const readOnDemand = async () => {
                let read: ReturnType<typeof readInbox> | undefined;
                await act(async () => { read = readInbox(); });
                return read!;
            };
            expect.soft(await readOnDemand()).toMatchObject(incomplete);
            await screen.update(view(true));
            await changePr(false, 1);
            await vi.waitFor(() => expect(model!.items.some(item => item.focus.id === session.id)).toBe(true));
            expect(await readInbox()).toMatchObject(current);
            await screen.update(onDemand);
            expect(await readOnDemand()).toMatchObject(current);

            await screen.update(view(true, true));
            await vi.waitFor(() => expect(inventoryStatus).toBe('ready'));
            const initialInventoryReads = [...taskReads];
            const beforeTaskChanges = watchReads.length;
            returnedTasks = [job, phase, own, shared, finished, deploying, merging];
            // Reuse the production change publisher and the same admitted inventory as the second reader.
            for (const task of returnedTasks) await changeTask(task);
            await vi.waitFor(() => expect(taskReads.at(-1)).toEqual([
                { ownerAccountId: merging.ownerAccountId, taskId: merging.taskId },
            ]));
            const returnRows = () => model!.items.filter(row => row.focus.kind === 'task_return');
            expect.soft(returnRows().map(({ title, view }) => [title, view]), 'Only live returns appear, once per full issue').toEqual([
                ['Ready to merge', 'needs_you'], ['Returned widgets', 'needs_you'], ['Waiting for deployment', 'updates'],
            ]);
            expect.soft(screen.getTextContent()).toContain(t('taskReturned.ready', { title: 'Waiting for deployment' }));
            expect.soft(screen.getTextContent(), 'The job, not the phase in between').toContain('Spring release');
            expect.soft(screen.getTextContent()).not.toContain('Payments phase');
            await screen.update(view(true, true, 'needs_you'));
            expect.soft(screen.getTextContent()).toContain(t('taskReturned.ready', { title: 'Returned widgets' }));
            const { isSessionListRowVisible } = await import('@/sync/domains/session/sessionSurfaceVisibility');
            expect.soft(isSessionListRowVisible(attempt.sessionId, serverId), 'The row reads a worker the Session list lacks, for its mark').toBe(true);
            expect.soft(screen.getTextContent()).toContain(t('taskReturned.several', { count: 2 }));
            expect.soft(screen.getTextContent()).toContain(t('taskReturned.accept'));
            expect.soft(screen.getTextContent(), 'A return that only needs its merge does not ask for an Accept').toContain(t('taskReturned.merge'));
            await screen.update(view(true, true));
            expect.soft(returnRows().find(row => row.title === 'Ready to merge')?.pageRoute, 'One Task opens itself').toContain('/e%2C');
            expect.soft(returnRows().find(row => row.title === 'Returned widgets')?.pageRoute, 'Two Tasks open the choice').toMatch(/^\/inbox\?item=/);
            expect.soft(returnRows().find(row => row.title === 'Waiting for deployment')?.view,
                'A merged PR waiting for deployment is not a review').toBe('updates');
            expect.soft(returnRows().find(row => row.title === 'Returned widgets'), 'Two admitted Tasks keep distinct targets and a shared owner')
                .toMatchObject({ taskReturnTargets: [
                    expect.objectContaining({ pageRoute: expect.stringContaining('own'), report: 'What own did',
                        worker: { serverId, sessionId: attempt.sessionId } }),
                    expect.objectContaining({ pageRoute: expect.stringContaining('shared'), owner: 'Nora', report: 'What shared did' }),
                ] });
            expect.soft(initialInventoryReads).toEqual([null]);
            // One read for the changed Task, then one for each Task above it: a job's pause and access decide its readiness.
            const readsPerChange = [[job], [phase, job], [own], [shared], [finished], [deploying, phase, job], [merging]];
            expect.soft(taskReads.slice(initialInventoryReads.length)).toEqual(readsPerChange.flat().map(({ taskId, ownerAccountId }) =>
                [{ taskId, ownerAccountId }]));
            expect.soft(watchReads).toHaveLength(beforeTaskChanges);

            taskReadFails = true;
            await changeTask(own);
            await vi.waitFor(() => expect(inventoryStatus).toBe('unavailable'));
            expect.soft(returnRows().map(row => row.title), 'A failed Task read keeps the last return groups').toContain('Returned widgets');
            expect.soft(model!.items.some(item => item.focus.id === session.id), 'A failed Task read keeps the PR').toBe(true);
            expect.soft(model!.isComplete, 'A refused Task read is incomplete even while the PR source is ready').toBe(false);
            expect.soft(model!.showCaughtUp).toBe(false);
            expect.soft(screen.findHostByTestId('inbox.artifacts_stale')).not.toBeNull();
            expect.soft(await readInbox()).toMatchObject({ ok: true, result: { status: 'partial', refreshFailed: true } });
            // A page opened on returns this read never delivered offers the same Retry, not a dead end.
            const { InboxItemDetail } = await import('@/components/inbox/detail/InboxItemDetail');
            await screen.update(view(true, true, 'needs_you',
                <InboxItemDetail focus={{ kind: 'task_return', id: 'unread', serverId }} onClose={() => {}} />));
            expect.soft(screen.findHostByTestId('inbox.task-returns.retry')).not.toBeNull();

            expect.soft(taskReads.slice(initialInventoryReads.length + readsPerChange.flat().length)).toEqual([
                [{ ownerAccountId: own.ownerAccountId, taskId: own.taskId }],
            ]);
            const readsBeforeRetry = taskReads.length;
            taskReadFails = false;
            await screen.pressByTestIdAsync('inbox.artifacts_retry');
            await vi.waitFor(() => expect(inventoryStatus).toBe('ready'));
            expect(taskReads.slice(readsBeforeRetry), 'Retry reads the inventory once without waiting for another change').toEqual([null]);
            expect(screen.findHostByTestId('inbox.artifacts_stale')).toBeNull();
            expect(screen.findHostByTestId('inbox.task-returns.retry')).toBeNull();
            expect(screen.findHostByTestId('inbox.task-returns.over'), 'Read again, and nothing is left to decide').not.toBeNull();

            const beforeWithdrawal = taskReads.length;
            returnedTasks = [own, deploying, merging];
            await changeTask(shared);
            await vi.waitFor(() => expect(returnRows().find(row => row.title === 'Returned widgets')).toMatchObject({
                taskReturnTargets: [expect.objectContaining({ pageRoute: expect.stringContaining('own') })],
            }));
            expect.soft(taskReads.slice(beforeWithdrawal)).toEqual([[{ ownerAccountId: shared.ownerAccountId, taskId: shared.taskId }]]);
            expect.soft(watchReads).toHaveLength(beforeTaskChanges);

            // The Home holds the Tasks: an unreadable plugin list hides no return, and never reads as "nothing needs you".
            plugins = { ...value, pluginUiProjection: null, phase: 'unavailable' };
            await screen.update(view(true, true));
            expect(returnRows().map(row => row.title)).toContain('Returned widgets');
            plugins = value;
            await screen.update(view(true, true));

            await changePr(true, 2);
            await vi.waitFor(() => expect(model!.isComplete).toBe(false));
            expect.soft(returnRows().map(row => row.title), 'Failure of PR Watch keeps the readable Task return').toContain('Returned widgets');
            expect.soft(await readInbox()).toMatchObject({ ok: true, result: { status: 'partial', refreshFailed: true } });
            returnedTasks = [makeTask('own', 'Returned widgets', lifetime.scope.accountId, { state: 'completed' }), deploying, merging];
            await changeTask(own);
            await vi.waitFor(() => expect(returnRows().map(row => row.title)).not.toContain('Returned widgets'));
            expect.soft(model!.isComplete, 'A successful Task read does not clear a failure of PR Watch').toBe(false);
        } finally { await screen?.unmount(); unpublish(); await composition.invalidatePlugin(pluginId); await channels.dispose(); }
    });

    it('derives external Resource Session rows without Channels, hidden reads or unrelated-arrival rereads', async () => {
        listRuns.mockResolvedValue(page([]));
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const serverId = lifetime.scope.serverId;
        const pluginId = 'acme.live-inbox';
        const question = SessionQuestionContextV1Schema.parse({ mode: 'continue', assumption: 'Keep working',
            lasting: false, type: 'blocked' });
        const observedAt = Date.now();
        const session = createSessionFixture({ id: 'external-session-0', serverId, active: true,
            pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 1, pendingRequestObservedAt: observedAt,
            agentState: { requests: { 'external-question': { tool: 'AskUserQuestion', kind: 'user_action',
                arguments: { questions: [{ question: 'Which direction?' }] }, createdAt: observedAt, questionV1: question } } } });
        const landingSession = createSessionFixture({ id: 'external-session-1', serverId });
        storage.setState({ sessions: { [session.id]: session },
            sessionListRowsByServerId: { [serverId]: { [session.id]: createSessionListRenderableSessionFixture({ ...session,
                hasPendingUserActionRequests: true }), [landingSession.id]: createSessionListRenderableSessionFixture(landingSession) } },
            ordinarySessionListMembershipByServerId: { [serverId]: [session.id] } });
        const index = PluginProjectedResourceV2Schema.parse({ id: 'inbox', pluginId, occurrenceId: 'external-1',
            resourceKind: 'config', scope: 'surface', contentType: 'application/json', sessionInbox: { detailResourceId: 'detail' } });
        const detail = PluginProjectedResourceV2Schema.parse({ id: 'detail', pluginId, occurrenceId: 'external-1',
            resourceKind: 'config', scope: 'session', contentType: 'application/json' });
        const rows = Array.from({ length: 1_000 }, (_, i) => ({ id: `row-${i}`,
            session: { serverId, sessionId: `external-session-${i}` }, title: `External ${i}`, detail: null,
            ...(i === 1 ? { landing: { number: 42, url: 'https://forge.example/owner/repo/pulls/42', state: 'open', observedAt: 10 } } : {}),
            detailResource: { pluginId, resourceId: 'detail' }, ...(i < 2 ? { controls: [
                { id: 'See / details', label: { key: 'details', fallback: 'See details' },
                    effect: { kind: 'open', page: { pageId: 'review', subPath: 'items/42' } } },
                ...['review', 'disabled', 'absent'].map(localId => ({ id: localId, label: 'Review this',
                    effect: { kind: 'action', invocation: { action: { pluginId: 'acme.other', localId }, input: { expectedRevision: 1 } } } })),
            ] } : {}) }));
        const [{ PluginProjectedActionV2Schema}, { formatQualifiedPluginActionId}, { normalizeActionsSettingsV1}] = await Promise.all([import('@happier-dev/protocol/daemon/contributionRegistryProjection'), import('@happier-dev/protocol/plugins/actions/qualifiedActionId'), import('@happier-dev/protocol/actions/actionSettings')]);
        const reviewAction = PluginProjectedActionV2Schema.parse({ id: 'review', pluginId: 'acme.other', occurrenceId: 'other-1',
            title: 'Current catalog title', icon: 'checkmark', scopes: ['global'], surfaces: ['ui'],
            execution: { target: 'daemon' }, dangerLevel: 'safe', available: true });
        const reads: unknown[] = [];
        const detailReads: unknown[] = [];
        const watches: string[] = [];
        let indexUnavailable = false;
        let indexChanged = false;
        let indexWithdrawn = false;
        resourceBoundary.request.mockImplementation(async (request: { method: string; payload: Record<string, unknown>; signal?: AbortSignal }) => {
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ) {
                const ref = request.payload.resource as { localId: string };
                const context = request.payload.context as { kind: string; sessionId?: string; launchInput?: { cursor: string | null } };
                if (ref.localId === 'detail') {
                    detailReads.push(context);
                    return { ok: true, resource: request.payload.resource, kind: 'config', contentType: 'application/json',
                        digest: `sha256:${'b'.repeat(64)}`, bytesBase64: Buffer.from(JSON.stringify({ sessionId: context.sessionId })).toString('base64') };
                }
                reads.push(request.payload);
                const second = context.launchInput?.cursor === 'second';
                if (indexWithdrawn && !second) return { ok: false, code: 'plugin_resource_not_found', reason: 'not_found' };
                return { ok: true, resource: request.payload.resource, kind: 'config', contentType: 'application/json',
                    digest: `sha256:${(indexUnavailable ? 'c' : indexChanged ? 'd' : 'a').repeat(64)}`, bytesBase64: Buffer.from(JSON.stringify(indexUnavailable
                        ? { kind: 'unavailable', reason: 'denied' }
                        : { kind: 'ready', rows: second ? rows.slice(500) : rows.slice(0, 500), nextCursor: second ? null : 'second' })).toString('base64') };
            }
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN) {
                const ref = request.payload.resource as { localId: string };
                watches.push(ref.localId);
                return { ok: true, subscriptionId: request.payload.subscriptionId,
                    digest: `sha256:${(ref.localId === 'detail' ? 'b' : 'a').repeat(64)}` };
            }
            if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_CLOSE) return { ok: true };
            return new Promise((_resolve, reject) => request.signal?.addEventListener('abort',
                () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }));
        });
        const value: AppShellPluginUiProjectionValue = { pluginUiProjection: { ...EMPTY_PLUGIN_UI_PROJECTION,
            installedPackagesById: { [pluginId]: { id: pluginId, displayName: 'External Inbox', enabled: true,
                occurrenceId: 'external-1', source: { kind: 'local', locator: '/external/inbox' } } },
            resourcesById: { [`${pluginId}/inbox`]: index, [`${pluginId}/detail`]: detail },
            actionsById: { 'acme.other/review': reviewAction,
                'acme.other/disabled': { ...reviewAction, id: 'disabled', available: false } } },
            pluginBrowserProjection: null, phase: 'current', interactionEnabled: true, machineId: 'external-machine',
            serverId, platform: 'web', accountLifetime: lifetime,
            reloadConnectedAccountProjection: () => {}, clientExecutableActivation: { status: 'ready' }, reloadClientExecutables: () => {} };
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const navigation = { push: vi.fn(), replace: vi.fn(), back: vi.fn() };
        const render = (active: boolean, projected = value, children?: React.ReactNode) => <DestinationInstanceHost
            tabId="external-inbox" ref={{ kind: 'inbox', params: {} }} pathname="/inbox" focused visible navigation={navigation}>
            <PluginSurfaceFocusEligibilityProvider active={active}>
            <AppShellPluginUiProjectionValueProvider value={projected}><InboxModelProvider><Probe />{children}</InboxModelProvider>
            </AppShellPluginUiProjectionValueProvider></PluginSurfaceFocusEligibilityProvider></DestinationInstanceHost>;
        const screen = await renderScreen(render(false));
        expect(reads).toEqual([]);
        expect(watches).toEqual([]);
        await screen.update(render(true));
        await vi.waitFor(() => expect(model?.items.filter(item => item.source.kind === 'session')).toHaveLength(1_000));
        expect(model!.workGroups.flatMap(group => group.items).filter(item => item.kind === 'landing')).toEqual([
            expect.objectContaining({ session: expect.objectContaining({ id: landingSession.id }),
                link: expect.objectContaining({ number: 42, url: 'https://forge.example/owner/repo/pulls/42', state: 'open' }) }),
        ]);
        expect(reads).toHaveLength(2);
        expect(detailReads).toEqual([]);
        expect(reads[0]).toMatchObject({ context: { kind: 'surface',
            launchInput: { serverId, cursor: null } } });
        await vi.waitFor(() => expect(watches).toEqual(['inbox', 'inbox']));
        const first = model!.items.find(item => item.focus.id === 'external-session-0');
        expect(first?.pageRoute).toContain('external-session-0');
        expect(model!.items.filter(item => item.focus.id === session.id)).toHaveLength(1);
        expect(first).toMatchObject({ type: 'blocked', question: { requestId: 'external-question' },
            pluginSessionRows: [expect.objectContaining({ pluginId })] });
        const controlRow = first!.pluginSessionRows![0]!;
        expect(controlRow.controls?.map(control => control.id)).toEqual(['See / details', 'review']);
        expect(controlRow.controls?.[1]?.action).toMatchObject({ title: 'Current catalog title', icon: 'checkmark', enabled: true,
            identity: { pluginId: 'acme.other', localId: 'review' }, occurrenceId: 'other-1' });
        await screen.update(render(true, value, <MountedPluginSessionControls />));
        const { router } = await import('expo-router');
        vi.mocked(router.push).mockClear();
        await screen.pressByTestIdAsync('external-plugin-controls.control.See / details');
        expect(vi.mocked(router.push).mock.calls.length + navigation.push.mock.calls.length).toBe(1);
        expect(navigation.push).toHaveBeenCalledExactlyOnceWith(`/plugins/${pluginId}/review/items/42?serverId=${encodeURIComponent(serverId)}`);
        expect(router.push).not.toHaveBeenCalled();
        for (let i = 0; i < 20; i++) await act(async () => publishHomeAccountChange(
            serverId, [`unrelated-${i}`], { changeKinds: ['artifact'] }));
        expect(reads).toHaveLength(2);
        expect(model!.items.find(item => item.focus.id === 'external-session-0')).toBe(first);
        await act(async () => storage.setState(state => ({ settingsScope: lifetime.scope, settings: { ...state.settings,
            actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {
                [formatQualifiedPluginActionId({ pluginId: 'acme.other', localId: 'review' })]: { enabled: false },
            } }),
        } })));
        const disabledControlRow = model!.items.find(item => item.focus.id === 'external-session-0')!.pluginSessionRows![0]!;
        expect(disabledControlRow.controls?.map(control => control.id)).toEqual(['See / details']);
        await expect(model!.invokePluginSessionControl(controlRow, 'review')).resolves.toEqual({ kind: 'unavailable' });
        expect(reads).toHaveLength(2);
        expect(detailReads).toEqual([]);
        const { acquirePluginContextualResourceStore, PluginContextualResourceState, PluginContextualResourceStoreProvider } = await import('@/components/plugins/surfaces/PluginContextualResourceStoreProvider');
        const binding = first!.pluginSessionRows![0]!.detailBinding!;
        const detailValues: unknown[] = [];
        const detailBody = (active: boolean) => <PluginContextualResourceStoreProvider>{[0, 1].map(key =>
            <PluginContextualResourceState key={key} binding={binding} resource="detail" active={active}>
                {snapshot => { if (snapshot?.value) detailValues.push(JSON.parse(new TextDecoder().decode(snapshot.value.bytes))); return null; }}
            </PluginContextualResourceState>)}</PluginContextualResourceStoreProvider>;
        await screen.update(render(true, value, detailBody(false)));
        expect(detailReads).toEqual([]);
        await screen.update(render(true, value, detailBody(true)));
        await vi.waitFor(() => expect(detailValues).toContainEqual({ sessionId: 'external-session-0' }));
        expect(detailReads).toEqual([{ kind: 'session', sessionId: 'external-session-0' }]);
        expect(watches.filter(id => id === 'detail')).toHaveLength(1);
        expect(reads).toHaveLength(2);
        await act(async () => { storage.setState({ sessions: {}, sessionListRowsByServerId: {}, ordinarySessionListMembershipByServerId: {} }); });
        const indexLease = acquirePluginContextualResourceStore({ pluginId, machineId: 'external-machine', serverId,
            expectedCallerOccurrenceId: 'external-1', accountLifetime: lifetime,
            context: { kind: 'surface', mountInstanceKey: 'happier:session-inbox', launchInput: { cursor: null, serverId } } })!;
        try {
            const unchanged = model!.items.find(item => item.focus.id === 'external-session-1')!.pluginSessionRows![0]!;
            rows[0]!.title = 'Updated external 0';
            indexChanged = true;
            await act(async () => { await indexLease.store.getEntry('inbox').refresh(); });
            expect(model!.items.find(item => item.focus.id === 'external-session-1')!.pluginSessionRows![0]).toBe(unchanged);
            indexUnavailable = true;
            await act(async () => { await indexLease.store.getEntry('inbox').refresh(); });
            expect(model!.items.some(item => item.focus.id.startsWith('external-session-'))).toBe(false);
            expect(model!.showCaughtUp).toBe(false); // A denied producer is not a successful empty page.
            expect(model!.isComplete).toBe(false);
            await act(async () => { await indexLease.store.getEntry('inbox').refresh(); });
            expect.soft(model!.isComplete).toBe(false);
            indexUnavailable = false;
            await act(async () => { await indexLease.store.getEntry('inbox').refresh(); });
            await vi.waitFor(() => expect(model?.items.filter(item => item.source.kind === 'session')).toHaveLength(1_000));

            indexWithdrawn = true;
            await act(async () => { await indexLease.store.getEntry('inbox').refresh(); });
            expect.soft(model!.items.some(item => item.focus.id.startsWith('external-session-'))).toBe(false);
            expect(model!.isComplete).toBe(false);
            indexWithdrawn = false;
            await act(async () => { await indexLease.store.getEntry('inbox').refresh(); });
            await vi.waitFor(() => expect(model?.items.filter(item => item.source.kind === 'session')).toHaveLength(1_000));
        } finally { indexLease.dispose(); }
        await screen.update(render(true, { ...value, pluginUiProjection: { ...value.pluginUiProjection!, resourcesById: {} } }));
        expect(model!.items.some(item => item.focus.id.startsWith('external-session-'))).toBe(false);
        await screen.update(render(true, { ...value, pluginUiProjection: { ...value.pluginUiProjection!,
            resourcesById: { [`${pluginId}/inbox`]: index } } }));
        expect(model!.showCaughtUp).toBe(false); // Missing declared detail is unavailable, not an empty producer.
        expect(model!.isComplete).toBe(false);
        await act(async () => (await import('@/sync/domains/scope/activeServerAccountScope')).retireActiveServerAccountScopeLifetime());
        expect(model!.items.some(item => item.focus.id.startsWith('external-session-'))).toBe(false);
        await screen.unmount();
    });

    beforeAll(async () => {
        await loadSyncSingletonForTests();
        disposeActionLoader = await installRealActionExecutorModuleLoader();
    });
    afterAll(() => disposeActionLoader?.());
    beforeEach(async () => {
        managedMachines = [];
        pendingCensusSessions.clear();
        readPersonalSessions = undefined;
        readInboxFeatures = undefined;
        readInboxTasks = undefined;
        pendingCensusBatches.length = 0;
        pendingCensusQueueReads.length = 0;
        pendingCensusListReads.length = 0;
        managedMachineReads = 0;
        exactManagedMachineReads = [];
        managedSignInOccurrences = [];
        readManagedSignInOccurrences = undefined;
        pendingSignInMachine = null;
        clearPluginAccountAvailabilityProjection();
        const runtime = await import('@/sync/domains/server/serverRuntime');
        appliedSnapshot = runtime.getActiveServerSnapshot;
        (await import('@/components/workflows/library/workflowLibraryReads')).resetWorkflowLibraryReadsForTests();
        model = null;
        executionRunCount = null;
        executed.length = 0;
        attentionConflict = false;
        accountSignInRows = [];
        accountSignInListQueries.length = 0;
        friendRequestRefusal = undefined;
        advertiseSignInChangeFeed = false;
        refuseAccountSignInList = false;
        listRuns.mockReset();
        automationBoundary.request.mockReset();
        resourceBoundary.request.mockReset();
        discussionBoundary.request.mockReset().mockResolvedValue(null);
        artifactReadBoundary.request.mockReset().mockResolvedValue(null);
        reviewReadBoundary.request.mockReset().mockResolvedValue(null);
        artifactStore = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        noticeReadRefusalId = undefined;
        readArtifactListPage = undefined;
        writeWorkflowFailureState = undefined;
        executionRunBoundary.list.mockReset().mockResolvedValue({ runs: [] });
        executionRunBoundary.get.mockReset();
        executionRunBoundary.follows.mockReset().mockResolvedValue({ follows: [] });
        executionRunBoundary.rules.mockReset().mockResolvedValue({ rules: [] });
        externalActionRelay = undefined;
        automationBoundary.request.mockImplementation(async () => new Response(JSON.stringify({ runs: [], nextCursor: null }), { status: 200 }));
        await connectInboxHome();
    });

    async function connectInboxHome(credentials: AuthCredentials = { token: createAccountTokenForTests('account-a', { currentAccount: true }) }) {
        const currentness = createAccountEncryptionCurrentnessFixtureForCredentials(credentials);
        const settings = { experiments: true, featureToggles: { automations: true } };
        const accountStorage = currentness.mode === 'e2ee' ? createE2eeAccountScopedStorageFixture(credentials) : null;
        const settingsContent = accountStorage?.material
            ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', payload: settings,
                material: accountStorage.material, writePolicy: accountStorage.writePolicy, randomBytes }) }
            : { t: 'plain', v: settings };
        const base = createRootLayoutFeaturesResponse();
        const features = FeaturesResponseSchema.parse({
            ...base, features: { ...base.features, workflows: { enabled: true }, automations: { ...base.features.automations, enabled: true },
                sessions: { ...base.features.sessions, enabled: true, following: { enabled: true } },
                social: { ...base.features.social, friends: { enabled: false } } },
        });
        inboxHomeFeatures = features;
        const readSessions = createSessionReadBatchFetchBoundary;
        connection = await restoreServerAccountForTest({ serverUrl: 'http://inbox-home.test',
            additionalRequestOrigins: ['http://inbox-offline-home.test'], serverIdentityId: 'srv_inbox_home', accountId: 'account-a',
            credentials,
            configureSocket: socket => {
                configureConnectedServerSocketBoundary(socket);
                socket.emitWithAck = vi.fn(async (event: string, payload: unknown) => {
                    if (event !== SOCKET_RPC_EVENTS.CALL || !payload || typeof payload !== 'object'
                        || !('method' in payload) || typeof payload.method !== 'string' || !('params' in payload)) {
                        throw new Error('Expected Session RPC wire request');
                    }
                    const request = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, payload.params, payload.method);
                    if (payload.method.endsWith(SESSION_RPC_METHODS.EXECUTION_RUN_GET)) return { ok: true,
                        result: await socketRpcCodec.encodeResponse({ mode: 'plain' },
                            ExecutionRunGetResponseSchema.parse(await executionRunBoundary.get()), request.callId) };
                    if (!payload.method.endsWith(SESSION_RPC_METHODS.EXECUTION_RUN_LIST)) throw new Error('Unexpected Session RPC');
                    return { ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' },
                        ExecutionRunListResponseSchema.parse(await executionRunBoundary.list(payload.method)), request.callId) };
                });
            }, request: ((request: ReturnType<typeof createSessionReadBatchFetchBoundary<Response | null>>): typeof request => async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (pendingCensusSessions.size > 0) {
                if (path === '/v2/sessions' && (init?.method ?? 'GET') === 'GET') pendingCensusListReads.push(path);
                if (path === '/v2/sessions/read-batch') {
                    const batch = SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body)));
                    const ids = batch.sessionIds.filter(id => pendingCensusSessions.has(id));
                    if (ids.length > 0) pendingCensusBatches.push(ids);
                }
                if (path.endsWith('/pending') && pendingCensusSessions.has(path.split('/').at(-2)!)) {
                    pendingCensusQueueReads.push(path);
                }
            }
            return request(url, init);
        })(readSessions(async (url, init): Promise<Response | null> => {
            const requestUrl = new URL(String(url));
            const { pathname: path, hostname } = requestUrl;
            if (hostname === 'inbox-offline-home.test') throw new TypeError('Fixture Home is offline');
            if (path === '/v2/sessions/query' && readPersonalSessions) return readPersonalSessions();
            if (readPersonalSessions && ['/v2/sessions', '/v2/sessions/active', '/v2/sessions/archived'].includes(path)
                && (init?.method ?? 'GET') === 'GET') {
                return Response.json({ sessions: [], hasNext: false, nextCursor: null,
                    attentionHasNext: false, attentionNextCursor: null });
            }
            const relayed = await externalActionRelay?.handle(requestUrl, init);
            if (relayed) return relayed;
            if ((path === '/v1/features' || path === '/v1/features/authenticated') && readInboxFeatures) return readInboxFeatures();
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json({
                ...features, features: { ...features.features, account: {
                    publicProfiles: features.features.account.publicProfiles,
                    ...(advertiseSignInChangeFeed ? { signInsChangeFeed: { enabled: true } } : {}),
                } },
            });
            if (path.startsWith('/v1/friends/') && friendRequestRefusal) return friendRequestRefusal.clone();
            if (path === '/v1/account/encryption/currentness') return Response.json(currentness);
            if (path === '/v1/tasks') return readInboxTasks?.(requestUrl.searchParams.get('selection')) ?? Response.json({ tasks: [] });
            if (path === '/v1/kv/bulk' && readInboxTasks) return Response.json({ values: [] });
            if (path === '/v1/account/encryption') return Response.json({ mode: currentness.mode, updatedAt: currentness.updatedAt });
            if (path === ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1) {
                accountSignInListQueries.push(new URL(String(url)).search);
                if (refuseAccountSignInList) return Response.json({ error: 'unavailable' }, { status: 503 });
                return Response.json({ signIns: accountSignInRows, legacySignIns: 'none' });
            }
            if (path === ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1) {
                const input = AccountSignInsRevokeInputSchema.parse(JSON.parse(String(init?.body)));
                executed.push({ actionId: ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1, input });
                return Response.json({ status: 'signed_out' });
            }
            if (path === MANAGED_MACHINE_SIGN_IN_OCCURRENCES_PATH_V1) {
                return readManagedSignInOccurrences?.() ?? Response.json({ occurrences: managedSignInOccurrences });
            }
            if (path === '/v1/machines/managed/actions/get') {
                exactManagedMachineReads.push(JSON.parse(String(init?.body)));
                return pendingSignInMachine ? Response.json(pendingSignInMachine) : new Response(null, { status: 404 });
            }
            if (path === '/v1/machines/managed/actions/list') {
                managedMachineReads += 1;
                return Response.json({ machines: managedMachines });
            }
            if (path === '/v2/account/session-follows') return Response.json(
                ListAccountSessionFollowsResponseV1Schema.parse(await executionRunBoundary.follows()));
            if (path === '/v2/account/follows/sources' && init?.method === 'PUT') return Response.json(executionRunBoundary.setFollow(JSON.parse(String(init.body))));
            if (path === '/v2/account/session-follow-rules') return Response.json(await executionRunBoundary.rules());
            const pendingCensusSession = pendingCensusSessions.get(path.split('/').at(-1)!);
            if (pendingCensusSession && path.startsWith('/v2/sessions/')) {
                const { session } = createPlainSessionByIdResponseFixture(pendingCensusSession);
                return Response.json({ session: { ...session, viewer: pendingCensusSession.viewer } });
            }
            if (path === '/v2/sessions/run-session') return Response.json({
                session: createPlainSessionCurrentProjectionRecordFixture({ id: 'run-session', active: true }),
            });
            if (path === '/v2/sessions/shared-session') {
                // A Session another Account shared with this one (view access).
                const { ownerMetadata: _ownerMetadata, ...recipient } = createPlainSessionCurrentProjectionRecordFixture({ id: 'shared-session', active: true });
                const { projectLegacySessionAccessCapabilitiesV1 } = await import('@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1');
                return Response.json({ session: { ...recipient, share: { accessLevel: 'view', canApprovePermissions: false },
                    effectiveAccess: { v: 1, level: 'view', sources: [{ kind: 'direct', shareId: 'share-1' }],
                        capabilities: projectLegacySessionAccessCapabilitiesV1({ level: 'view', canApprovePermissions: false }) } } });
            }
            if (path === '/v2/account/settings') return Response.json({ content: settingsContent, version: 1 });
            if (path === '/v3/automations/runs') return (await automationBoundary.request(requestUrl.href, init)) ?? null;
            if (automationBoundary.definition && (path === '/v3/automations' || path === '/v3/automations/query' || path === '/v3/automations/automation-1')) return (await automationBoundary.definition(path, init)) ?? null;
            if (path === '/v3/automations/runs/workflow-storage') {
                const operation = JSON.parse(String(init?.body)) as FailureSeenRequest & { operation?: string };
                if (operation.operation === 'read_state.set' && writeWorkflowFailureState) {
                    const { runId, revision, failedAt } = operation;
                    return writeWorkflowFailureState({ runId, revision, failedAt });
                }
                const body = JSON.parse(String(init?.body)) as { request: Record<string, unknown> };
                const result = await listRuns({ filter: body.request });
                return Response.json({ runs: result.runs, nextCursor: result.nextCursor,
                    displayEnvelopesByRunId: result.displayEnvelopesByRunId ?? {}, keyCensusByRunId: result.keyCensusByRunId ?? {},
                    heldProgressByRunId: result.heldProgressByRunId, projection: result.projection });
            }
            if (path === '/v2/session-organization/batch') {
                const batch = JSON.parse(String(init?.body)) as { sessionIds: string[]; op: { kind: string; request: unknown } };
                expect(batch.op.kind).toBe('attentionStanding');
                const request = SetSessionAttentionStandingRequestSchema.parse(batch.op.request);
                return Response.json({ results: batch.sessionIds.map((sessionId) => {
                    executed.push({ actionId: 'session.attention.set', input: { sessionId, ...request } });
                    if (attentionConflict) return { sessionId, ok: false, error: 'session_attention_changed' };
                    return { sessionId, ok: true, result: SetSessionAttentionStandingResponseSchema.parse({ standing:
                        request.standing === null || request.remindAt === null ? null : {
                            sessionId, standing: request.standing ?? false, updatedAt: 1,
                            ...(typeof request.remindAt === 'number' ? { remindAt: request.remindAt } : {}),
                        },
                    }) };
                }) });
            }
            if (path.endsWith('/read-state')) {
                const sessionId = decodeURIComponent(path.split('/').at(-2)!);
                const request = JSON.parse(String(init?.body)) as { state: 'read' | 'unread' };
                executed.push({ actionId: 'session.read_state.set', input: { sessionId, ...request } });
                return Response.json({ success: true, ...SessionReadStateSetResultV1Schema.parse({
                    state: request.state, lastViewedSessionSeq: 1, didChange: true,
                }) });
            }
            if (path.startsWith('/v1/discussions')) return (await discussionBoundary.request(path + requestUrl.search, init)) ?? null;
            if (path.startsWith('/v1/reviews/') || path === '/v1/session-access/principals/resolve') {
                return (await reviewReadBoundary.request(path, init)) ?? null;
            }
            if (path === '/v1/artifacts/read') {
                const response = await artifactReadBoundary.request(path, init);
                if (response) return response;
            }
            const artifactUrl = new URL(String(url));
            if (noticeReadRefusalId && artifactUrl.pathname === `/v1/artifacts/${noticeReadRefusalId}` && init?.method === 'POST') {
                return Response.json({ error: 'artifact_access_forbidden' }, { status: 403 });
            }
            if (artifactUrl.pathname === '/v1/artifacts' && (init?.method ?? 'GET') === 'GET') {
                const response = readArtifactListPage?.(artifactUrl);
                if (response) return response;
            }
            const artifactResponse = artifactStore.handle(`${artifactUrl.pathname}${artifactUrl.search}`, init);
            if (artifactResponse) return artifactResponse;
            return null;
        })) });
        publishAppliedActiveServerSnapshot(appliedSnapshot());
        primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features } });
        storage.setState({
            settings: { ...storage.getState().settings, experiments: true, featureToggles: { ...storage.getState().settings.featureToggles, automations: true } },
            profileScope: { serverId: appliedSnapshot().serverId, accountId: 'account-a' },
            friends: {},
            sessions: {},
            sessionListRowsByServerId: {},
            ordinarySessionListMembershipByServerId: {},
            artifacts: {},
            automations: {},
            isDataReady: true,
            workflowRunsById: {},
            workflowRunListWindows: {},
            sessionOrganizationAttentionStandingsBySessionKey: {},
        } as never);
    }

    afterEach(async () => {
        standardCleanup();
        await connection?.dispose();
        connection = undefined;
        clearPluginAccountAvailabilityProjection();
        deleteServerFeaturesSnapshot();
        (await import('@/components/workflows/library/workflowLibraryReads')).resetWorkflowLibraryReadsForTests();
        (await import('@/sync/domains/scope/activeServerAccountScope')).retireActiveServerAccountScopeLifetime();
        await (await import('@/sync/domains/state/browserRecordStorage')).clearBrowserRecords();
    });

    it.each([
        { observation: { phase: 'offline', lastSuccessAt: 1_000 }, reasonKey: 'session.homeFreshness.offline' },
        { observation: { phase: 'error', lastSuccessAt: 1_000, failure: { reason: 'network', code: null } },
            reasonKey: 'session.homeFreshness.stale' },
    ] as const)('disables single and bulk read writes for an unavailable Home ($observation.phase), then recovers from the existing Home observation', async ({ observation, reasonKey }) => {
        listRuns.mockResolvedValue(page([]));
        // Retained Home rows remain visible while that Home has no active query/connection.
        const serverId = 'retained-offline-home';
        const session = createSessionFixture({ id: 'offline-ready', serverId, active: false, seq: 3, latestReadyEventSeq: 3,
            viewer: createSessionViewerFixture({ readState: { state: 'tracking', lastViewedSessionSeq: 0, unreadSince: 1_000 },
                relevance: { relevant: true, reasons: ['owned_by_me'] },
                attention: { needsAttention: true, reasons: ['unread'], primary: 'unread', presentation: 'full' } }) });
        storage.setState({ sessions: { [session.id]: session }, ordinarySessionListMembershipByServerId: { [serverId]: [session.id] },
            sessionListRowsByServerId: { [serverId]: { [session.id]: buildSessionListRenderableFromSession(session) } },
            concurrentSessionListCacheByServerId: { [serverId]: { serverName: 'Personal Home',
                listObservation: observation } } });
        await renderModel();
        const targets = model!.sessionPresentation.markAllReadTargets;
        expect(targets).toHaveLength(1);
        const reason = (await import('@/text')).t(reasonKey);
        expect(model!.readUnavailableReasonBySessionAddress.get(targets[0]!.key)).toBe(reason);
        expect(model!.markAllReadUnavailableReason).toBe(reason);
        await act(async () => {
            await expect(model!.markRead([targets[0]!])).resolves.toEqual(new Map([[targets[0]!.key, 'skipped']]));
            await expect(model!.markRead(targets)).resolves.toEqual(new Map([[targets[0]!.key, 'skipped']]));
        });
        expect(executed.filter(entry => entry.actionId === 'session.read_state.set')).toHaveLength(0);
        expect(model!.pendingReadKeys.size).toBe(0);

        await act(async () => {
            storage.setState({ concurrentSessionListCacheByServerId: { [serverId]: { serverName: 'Personal Home',
                listObservation: { phase: 'ready', lastSuccessAt: 2_000 } } } });
        });
        expect(model!.readUnavailableReasonBySessionAddress.has(targets[0]!.key)).toBe(false);
        expect(model!.markAllReadUnavailableReason).toBeNull();
        // Availability recovery does not replay either previously refused intent.
        expect(executed.filter(entry => entry.actionId === 'session.read_state.set')).toHaveLength(0);
    });

    it('keeps the complete Workflow attention census asleep while the Inbox is hidden', async () => {
        listRuns.mockResolvedValue(page([]));
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const view = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}>
            <InboxModelProvider><Probe /></InboxModelProvider>
        </PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderScreen(view(false));
        const readCount = (headersOnly: boolean) => listRuns.mock.calls.filter(([{ filter }]) =>
            filter?.attention === 'required' && (filter.projection === 'membership') === headersOnly).length;
        try {
            await vi.waitFor(() => expect(readCount(true) + readCount(false)).toBeGreaterThan(0));
            expect.soft(readCount(false)).toBe(0);
            await screen.update(view(true));
            await vi.waitFor(() => expect(readCount(false)).toBe(1));
        } finally { await screen.unmount(); }
    });

    it.each(['deferred bodies', 'unreadable notice', 'unreadable notice header', 'failed notice read',
        'unreadable approval', 'unreadable approval header', 'unfinished approval list'] as const)(
        'reports Project approval coverage with %s', async scenario => {
            const { ProjectSinceYouWereHereWidgetBody } = await import('@/components/projects/widgets/ProjectSinceYouWereHereWidgetBody');
            const { applyProjectAccountRowsFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
            const serverId = appliedSnapshot().serverId;
            const checkout = { id: 'empty-project', serverId, machineId: 'machine-1', rootPath: '/empty', projectKey: 'empty', createdAtMs: 1 };
            applyProjectAccountRowsFixture(storage, { workspaceRefs: [checkout] });
            listRuns.mockResolvedValue(page([]));

            const incompleteNotice = scenario === 'unreadable notice' || scenario === 'unreadable notice header' || scenario === 'failed notice read';
            const unreadableApproval = scenario === 'unreadable approval' || scenario === 'unreadable approval header';
            const unfinishedList = scenario === 'unfinished approval list';
            const approvalCount = unfinishedList ? 501 : unreadableApproval ? 1 : 1621;
            const storeApproval = (index: number, version: number) => {
                const id = `old-approval-${index}`;
                const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: index + 1, updatedAtMs: index + version,
                    createdBy: { surface: 'cli', sessionId: 'elsewhere' }, actionId: 'account.name.set', actionArgs: { name: 'Captain' },
                    summary: 'Change name', executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
                        sessionId: 'elsewhere', serverId, actionId: 'account.name.set', requestId: id } });
                const header = buildApprovalRequestArtifactHeaderV1(request);
                const row = createPlainArtifactHttpFixture({ id, header, title: header.title,
                    body: version === 1 && scenario === 'unreadable approval' ? '{}' : JSON.stringify(request),
                    headerVersion: version, bodyVersion: version, seq: index + version,
                    createdAt: index + 1, updatedAt: index + version, isDecrypted: true, draft: false }, 'account-a');
                artifactStore.replaceStoredRow(version === 1 && scenario === 'unreadable approval header'
                    ? { ...row, header: 'unreadable' } : row);
            };
            for (let index = 0; index < approvalCount; index++) storeApproval(index, 1);
            if (incompleteNotice) {
                const notice = createUsageNoticeArtifactFixture({ id: 'account-only-unreadable-notice',
                    ...(scenario === 'unreadable notice' ? { body: '{}' } : {}) });
                if (!notice.isDecrypted) throw new Error('Expected a plain Account notice fixture');
                const row = createPlainArtifactHttpFixture(notice, 'account-a');
                artifactStore.replaceStoredRow(scenario === 'unreadable notice header' ? { ...row, header: 'unreadable' } : row);
                if (scenario === 'failed notice read') artifactReadBoundary.request.mockImplementation(async (_path: string, init?: RequestInit) =>
                    createArtifactReadBatchHttpResponse(JSON.parse(String(init?.body)), artifactId => ({
                        artifactId, ok: false, error: 'artifact_content_unavailable', retryable: false, status: 409,
                    })));
            }
            let refuseContinuation = unfinishedList;
            const continuation = vi.fn(() => refuseContinuation ? Response.json({ error: 'artifact_access_forbidden' }, { status: 403 }) : undefined);
            readArtifactListPage = url => url.searchParams.has('approvalStates') && url.searchParams.has('cursor') ? continuation() : undefined;

            const screen = await renderScreen(<InboxModelProvider><Probe />
                <ProjectSinceYouWereHereWidgetBody testID="empty-project.attention" serverId={serverId}
                    target={{ kind: 'project', projectKey: checkout.projectKey, checkout }} />
                <MountedInboxContent view={unreadableApproval ? 'needs_you' : 'updates'} />
            </InboxModelProvider>);
            const failed = 'empty-project.attention.failed';
            try {
                const approvalWarning = unreadableApproval || unfinishedList;
                const inboxWarning = incompleteNotice || approvalWarning;
                const inboxPhase = unfinishedList || scenario === 'failed notice read' ? 'failed' : inboxWarning ? 'partial' : 'current';
                await vi.waitFor(() => {
                    expect(model!.artifactSource.phase).toBe(inboxPhase);
                    expect(model!.isLoading).toBe(false);
                });
                if (incompleteNotice || scenario === 'deferred bodies') {
                    expect(model!.openApprovals).toHaveLength(approvalCount);
                    expect(model!.openApprovals.every(row => row.body === undefined)).toBe(true);
                    expect(artifactReadBoundary.request.mock.calls.some(([, init]) => String(init?.body).includes('old-approval-'))).toBe(false);
                    expect(await readInbox()).toMatchObject({ ok: true, result: {
                        status: incompleteNotice ? 'partial' : 'ready', refreshFailed: incompleteNotice,
                        coverage: { sources: [incompleteNotice
                            ? { source: 'notices', status: 'partial', reason: 'content_unavailable' }
                            : { source: 'notices', status: 'complete' }] },
                    } });
                }
                expect(screen.findByTestId('inbox.artifacts_retry') !== null).toBe(inboxWarning);
                expect(screen.findByTestId(failed) !== null).toBe(approvalWarning);
                expect(screen.findByTestId(`${failed}-action`) !== null).toBe(approvalWarning);
                if (approvalWarning) {
                    const previousContinuationReads = continuation.mock.calls.length;
                    const previousBodyReads = artifactReadBoundary.request.mock.calls.length;
                    if (unreadableApproval) storeApproval(0, 2);
                    if (unfinishedList) {
                        expect(previousContinuationReads).toBeGreaterThan(0);
                        expect(model!.openApprovals.length).toBeLessThan(approvalCount);
                        refuseContinuation = false;
                    }
                    await screen.pressByTestIdAsync(`${failed}-action`);
                    await vi.waitFor(() => {
                        expect(screen.findByTestId(failed)).toBeNull();
                        expect(model!.openApprovals).toHaveLength(approvalCount);
                        if (unfinishedList) expect(continuation.mock.calls.length).toBeGreaterThan(previousContinuationReads);
                        if (scenario === 'unreadable approval') {
                            expect(artifactReadBoundary.request.mock.calls.length).toBeGreaterThan(previousBodyReads);
                        }
                    });
                }
            } finally { await screen.unmount(); }
        },
    );

    it('reads Project Overview attention once while shown, keeps questions on a Run failure, and retries that source', async () => {
        const { useProjectSinceYouWereHere } = await import('@/components/projects/overview/sinceYouWereHere/useProjectSinceYouWereHere');
        const { InboxWorkProjectionBoundary } = await import('./useInboxWorkProjection');
        const { applyProjectAccountRowsFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const serverId = appliedSnapshot().serverId;
        const workspaceRef = { id: 'checkout', serverId, machineId: 'machine-1', rootPath: '/repo', projectKey: 'anchor', createdAtMs: 1 };
        applyProjectAccountRowsFixture(storage, { workspaceRefs: [workspaceRef] });
        const now = Date.now();
        const sessions = ['/repo', '/other'].map((path, i) => createSessionFixture({
            id: `project-request-${i}`, serverId, encryptionMode: 'plain', active: true,
            ownerAccountId: 'account-a', createdAt: now, updatedAt: now, activeAt: now,
            metadata: { path, machineId: 'machine-1', host: 'dev', homeDir: '/home/dev' },
            pendingPermissionRequestCount: 1, pendingRequestObservedAt: now,
            viewer: createSessionViewerFixture({ relevance: { relevant: true, reasons: ['owned_by_me'] },
                attention: { needsAttention: true, reasons: ['permission_required'], primary: 'permission_required', presentation: 'full' } }),
            agentState: { controlledByUser: false,
                requests: { [`permission-${i}`]: { tool: 'Bash', arguments: { command: 'pwd' }, createdAt: now } } },
        }));
        // Newer than the question, but only the question waits for the person's answer.
        const stuck = createSessionFixture({
            id: 'project-stuck', serverId, encryptionMode: 'plain', active: true,
            ownerAccountId: 'account-a', createdAt: now + 1, updatedAt: now + 1, activeAt: now + 1,
            metadata: { path: '/repo', machineId: 'machine-1', host: 'dev', homeDir: '/home/dev' }, pendingBlockedCount: 1,
            viewer: createSessionViewerFixture({ relevance: { relevant: true, reasons: ['owned_by_me'] },
                attention: { needsAttention: true, reasons: ['pending_blocked'], primary: 'pending_blocked', presentation: 'full' } }),
        });
        // A Workflow step's Session fails with its Run, which reports it: one failure, one row.
        const stepOrigin = { kind: 'run_step' as const, runId: 'latest-failure' };
        const laterStepOrigin = { kind: 'run_step' as const, runId: 'older-failure' };
        const failedOrigins = [undefined, stepOrigin, laterStepOrigin];
        const failedAt = [now, now - 11_000, now - 25_000];
        const [failed, failedStep, laterStepFailure] = failedOrigins.map((origin, i) => createSessionFixture({
            id: `project-failed-${i}`, serverId, encryptionMode: 'plain', active: true, ...(origin ? { origin } : {}),
            ownerAccountId: 'account-a', createdAt: now, updatedAt: now, activeAt: now,
            metadata: { path: '/repo', machineId: 'machine-1', host: 'dev', homeDir: '/home/dev' },
            latestTurnId: `failed-turn-${i}`, latestTurnStatus: 'failed', latestTurnStatusObservedAt: failedAt[i]!,
            viewer: createSessionViewerFixture({ relevance: { relevant: true, reasons: ['owned_by_me'] },
                attention: { needsAttention: true, reasons: ['failed'], primary: 'failed', presentation: 'full' } }),
        }));
        const listed = [stuck, ...sessions, failed!, failedStep!, laterStepFailure!];
        for (const session of listed) pendingCensusSessions.set(session.id, session);
        storage.setState({
            ordinarySessionListMembershipByServerId: { [serverId]: listed.map(({ id }) => id) },
            sessionListRowsByServerId: { [serverId]: Object.fromEntries(listed.map(session => [session.id,
                buildSessionListRenderableFromSession({ ...session, agentState: null })])) },
        });
        const run = (id: string, finishedAt: string) => createWorkflowRunSummaryFixture({
            id, ownerAccountId: 'account-a', origin: { kind: 'direct', originSessionId: sessions[0]!.id },
            state: 'failed', attentionRequired: true, failureUnseen: true, finishedAt,
        });
        const fails = createDeferred<WorkflowRunListPage>();
        const isFullAttention = ({ filter }: { filter?: Record<string, unknown> }) =>
            filter?.attention === 'required' && filter.projection !== 'membership';
        const readCount = () => listRuns.mock.calls.filter(([request]) => isFullAttention(request)).length;
        const openFailureAt = new Date(now - 20_000).toISOString();
        const successfulPage = page([run('older-failure', new Date(now - 30_000).toISOString()),
            run('latest-failure', new Date(now - 10_000).toISOString()),
            // A step failed and the Run stays open for a retry: it has no end, yet it didn't work.
            { ...run('open-failure', openFailureAt), state: 'interrupted' as const, finishedAt: null, interruptedFailureAt: openFailureAt }]);
        listRuns.mockImplementation(async request => {
            if (isFullAttention(request)) return readCount() === 1 ? fails.promise : successfulPage;
            return { ...page([]), ...(request.filter?.projection === 'membership' ? { projection: 'membership' as const } : {}) };
        });
        let result: ReturnType<typeof useProjectSinceYouWereHere> | undefined;
        function Project({ enabled }: Readonly<{ enabled: boolean }>) {
            result = useProjectSinceYouWereHere({ workspaceRef, enabled });
            return null;
        }
        const view = (enabled: boolean) => <InboxWorkProjectionBoundary enabled={enabled}>
            <Project enabled={enabled} />
        </InboxWorkProjectionBoundary>;
        const screen = await renderScreen(view(false));
        try {
            expect(result).toMatchObject({ loading: false, needsYou: [], didntWork: [], failedSources: [] });
            expect(listRuns).toHaveBeenCalledTimes(0);
            expect(pendingCensusBatches).toEqual([]);
            await screen.update(view(true));
            await vi.waitFor(() => expect(result?.needsYou[0]).toMatchObject({
                kind: 'session', entry: { pendingPermissions: [{ id: 'permission-0' }] },
            }));
            expect(pendingCensusBatches).toEqual([[sessions[0]!.id]]);
            // Its pages under "You keep here" come from the same Sessions.
            expect(sessions.map(({ id }) => result?.belongsToProject({ serverId, sessionId: id }))).toEqual([true, false]);
            await vi.waitFor(() => expect(readCount()).toBe(1));
            await act(async () => fails.reject(new Error('Workflow Home unavailable')));
            await vi.waitFor(() => expect(result?.failedSources).toContain('workflowRuns'));
            expect(result?.needsYou.map(row => 'kind' in row && row.key)).toEqual([
                expect.stringContaining('project-request-0'), expect.stringContaining('project-stuck'),
            ]);
            await act(async () => result?.retry());
            await vi.waitFor(() => expect(result?.didntWork).toMatchObject([
                { kind: 'session', entry: { candidate: { sessionId: 'project-failed-0' } } },
                { kind: 'workflow_run', runId: 'latest-failure' }, { kind: 'workflow_run', runId: 'open-failure' },
                { kind: 'session', entry: { candidate: { sessionId: 'project-failed-2' } } },
                { kind: 'workflow_run', runId: 'older-failure' },
            ]));
            expect(result?.failedSources).not.toContain('workflowRuns');
            expect(readCount()).toBe(2);
            expect(pendingCensusBatches).toEqual([[sessions[0]!.id]]);
            await screen.update(view(false));
            expect(result).toMatchObject({ loading: false, needsYou: [], didntWork: [], failedSources: [] });
            expect(readCount()).toBe(2);
            const { ProjectSinceYouWereHereWidgetBody } = await import('@/components/projects/widgets/ProjectSinceYouWereHereWidgetBody');
            await screen.update(<ProjectSinceYouWereHereWidgetBody target={{ kind: 'project', projectKey: 'anchor', checkout: workspaceRef }} serverId={serverId} testID="since" />);
            await vi.waitFor(() => expect(screen.findByTestId('since.needsYou')).not.toBeNull());
            await vi.waitFor(() => expect(screen.findByTestId('since.didntWork')).not.toBeNull());
            const order = ['inbox.run.latest-failure', 'inbox.run.open-failure'].map(id => screen.findByTestId(id));
            expect(order.every(Boolean)).toBe(true);
            // Each of them is done once more from its own row.
            expect(screen.findByTestId('inbox.run.open-failure.repeat')).not.toBeNull();
            expect(screen.findByTestId('since.cameBack')).toBeNull();
        } finally {
            await screen.unmount();
        }
    });

    it.each([2, 20])('names only the shown Project returns out of %i', async count => {
        listRuns.mockResolvedValue(page([]));
        const { applyProjectAccountRowsFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { allResultsRoute } = await import('@/components/results/allResultsRoute');
        const { router } = await import('expo-router');
        const serverId = appliedSnapshot().serverId;
        const workspaceRef = { id: 'checkout', serverId, machineId: 'machine-1', rootPath: '/repo', projectKey: 'anchor', createdAtMs: 1 };
        applyProjectAccountRowsFixture(storage, { workspaceRefs: [workspaceRef] });
        const returns = Array.from({ length: count }, (_, index): Extract<DecryptedArtifact, { isDecrypted: true }> => {
            const id = `11111111-1111-4111-8111-${String(index + 1).padStart(12, '0')}`;
            const title = `Project result ${index}`;
            return { id, title, sourceServerId: serverId, isDecrypted: true, headerVersion: 1, bodyVersion: 1,
                seq: index + 1, createdAt: 1, updatedAt: count - index,
                rawHeader: { kind: 'markdown', title }, provenance: { projectKey: 'anchor',
                    returned: { v: 1, at: count - index, by: { kind: 'workflow_run', id: `project-result-${index}` } } } };
        });
        seedArtifacts(Object.fromEntries(returns.map(result => [result.id, result])));
        const { ProjectSinceYouWereHereWidgetBody } = await import('@/components/projects/widgets/ProjectSinceYouWereHereWidgetBody');
        const screen = await renderScreen(<ProjectSinceYouWereHereWidgetBody
            target={{ kind: 'project', projectKey: 'anchor', checkout: workspaceRef }} serverId={serverId} testID="since" />);
        const exactReads = () => listRuns.mock.calls.flatMap(([request]) => Array.isArray(request.filter?.runIds) ? [request.filter.runIds] : []);
        try {
            const shown = Math.min(count, 3);
            expect(returns.filter(result => screen.findByTestId(`since.cameBack.${result.id}`))).toHaveLength(shown);
            await vi.waitFor(() => expect(exactReads()).toHaveLength(1));
            expect.soft(exactReads().map(ids => ids.length)).toEqual([shown]);
            expect.soft(exactReads()).toEqual([Array.from({ length: shown }, (_, index) => `project-result-${index}`)]);
            if (count > shown) {
                const hidden = returns.at(-1)!;
                await act(async () => storage.getState().updateArtifact({
                    ...hidden, headerVersion: 2, provenance: { ...hidden.provenance,
                        returned: { v: 1, at: 1, by: { kind: 'workflow_run', id: 'replaced-hidden-result' } } },
                }));
                await flushHookEffects();
                expect(exactReads()).toHaveLength(1);
            }
            await screen.pressByTestIdAsync('since.allResults');
            expect(router.push).toHaveBeenCalledWith(allResultsRoute({ serverId, workspaceRefId: workspaceRef.id }));
        } finally { await screen.unmount(); }
    });

    it('reads all newly visible Inbox permission details in one Session batch and withdraws on hide', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = captureActiveServerAccountScopeLifetime()!.scope.serverId;
        const now = Date.now();
        const sessions = Array.from({ length: 11 }, (_, i) => createSessionFixture({
            id: `pending-census-${i}`, serverId, encryptionMode: 'plain', active: true,
            ownerAccountId: 'account-a', createdAt: now, updatedAt: now, activeAt: now,
            pendingPermissionRequestCount: 1, pendingRequestObservedAt: now,
            viewer: createSessionViewerFixture({ relevance: { relevant: true, reasons: ['owned_by_me'] },
                attention: { needsAttention: true, reasons: ['permission_required'], primary: 'permission_required', presentation: 'full' } }),
            agentState: { controlledByUser: false,
                requests: { [`permission-${i}`]: { tool: 'Bash', arguments: { command: 'pwd' }, createdAt: now } } },
        }));
        for (const session of sessions) pendingCensusSessions.set(session.id, session);
        storage.setState({
            ordinarySessionListMembershipByServerId: { [serverId]: sessions.map(({ id }) => id) },
            sessionListRowsByServerId: { [serverId]: Object.fromEntries(sessions.map(session => [session.id,
                buildSessionListRenderableFromSession({ ...session, agentState: null })])) },
        });
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const view = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}>
            <InboxModelProvider><Probe /></InboxModelProvider>
        </PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderScreen(view(false));
        try {
            const ids = sessions.map(({ id }) => id).sort();
            const readPermissions = () => model?.sessionPresentation.sessionsNeedingAttention
                .filter(row => row.candidate.sessionId.startsWith('pending-census-') && row.pendingPermissions.length === 1);
            const readWorkGroupPermissions = () => model?.workGroups.flatMap(group => group.items
                .flatMap(item => item.kind === 'session' && item.entry.candidate.sessionId.startsWith('pending-census-')
                    ? item.entry.pendingPermissions.map(request => request.id) : []));
            await vi.waitFor(() => expect(model?.sessionPresentation.pendingRequestHydrationTargets).toHaveLength(11));
            expect.soft(pendingCensusBatches).toEqual([]);
            const listReadsBeforePresentation = pendingCensusListReads.length;
            await screen.update(view(true));
            await vi.waitFor(() => expect([...new Set(pendingCensusBatches.flat())].sort()).toEqual(ids));
            await vi.waitFor(() => expect(readPermissions()).toHaveLength(11));
            expect(readWorkGroupPermissions()).toHaveLength(11);
            expect.soft(pendingCensusBatches).toEqual([expect.arrayContaining(ids)]);
            expect.soft(pendingCensusQueueReads).toEqual([]);
            expect.soft(pendingCensusListReads).toHaveLength(listReadsBeforePresentation);
            await screen.update(view(false));
            expect(readPermissions()).toHaveLength(0);
            expect(pendingCensusBatches).toHaveLength(1);
            await screen.update(view(true));
            await vi.waitFor(() => expect(readPermissions()).toHaveLength(11));
            expect(pendingCensusBatches).toEqual([expect.arrayContaining(ids), expect.arrayContaining(ids)]);
            const previous = sessions[0]!;
            const changed = { ...previous, agentStateVersion: previous.agentStateVersion + 1,
                pendingRequestObservedAt: now + 1,
                agentState: { controlledByUser: false,
                    requests: { replacement: { tool: 'Bash', arguments: { command: 'pwd' }, createdAt: now + 1 } } } };
            pendingCensusSessions.set(changed.id, changed);
            await act(async () => {
                storage.setState({ sessionListRowsByServerId: { [serverId]: {
                    ...storage.getState().sessionListRowsByServerId[serverId],
                    [changed.id]: buildSessionListRenderableFromSession({ ...changed, agentState: null }),
                } } });
            });
            await vi.waitFor(() => expect(readPermissions()?.find(row => row.candidate.sessionId === changed.id)
                ?.pendingPermissions[0]?.id).toBe('replacement'));
            expect(readPermissions()).toHaveLength(11);
            expect(readWorkGroupPermissions()?.at(-1)).toBe('replacement');
            expect(pendingCensusBatches.slice(2)).toEqual([[changed.id]]);
        } finally {
            await screen.unmount();
        }
    });

    it('exposes notice investigation eligibility through the mounted Account lifetime', async () => {
        await renderModel();
        const artifact = createAccountNoticeArtifactFixture({ header: { investigation: {
            kind: 'alertEntry', entry: {
                entryRef: { source: { pluginId: 'acme.review', localId: 'issues' },
                    kindId: 'issue', collisionScope: 'project', entryId: '42' },
                sourceInstanceId: '11111111-1111-4111-8111-111111111111',
            },
        } } });
        const entry = { artifact, header: readAccountNoticeArtifactHeader(artifact, 'account-a')! };
        const investigation = model!.noticeInvestigation;
        expect(investigation.isEligible(entry)).toBe(true);
        (await import('@/sync/domains/scope/activeServerAccountScope')).retireActiveServerAccountScopeLifetime();
        // A new press re-admits the same Account after reconnect. Only an
        // actual Account change must retire this captured facade.
        expect(investigation.isEligible(entry)).toBe(true);
        await act(async () => {
            storage.setState({ profileScope: { serverId: appliedSnapshot().serverId, accountId: 'other-account' } });
        });
        expect(investigation.isEligible(entry)).toBe(false);
    });

    it('keeps Inbox readiness truthful while a followed Run baseline or empty refresh is unavailable', async () => {
        listRuns.mockResolvedValue(page([]));
        const base = createRootLayoutFeaturesResponse();
        primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ ...base,
            features: { ...base.features, sessions: { ...base.features.sessions, enabled: true, following: { enabled: true } } },
        }) } });
        executionRunBoundary.follows.mockResolvedValue({ follows: [{
            source: { kind: 'execution_run', sessionId: 'run-session', runId: 'followed-run' },
            following: true, persistent: true, policy: { preset: 'important' },
        }] });
        const baseline = createDeferred<{ runs: [] }>();
        executionRunBoundary.list.mockReturnValueOnce(baseline.promise);
        await renderModel();
        await vi.waitFor(() => expect(executionRunBoundary.list).toHaveBeenCalledTimes(1));
        expect(model!.isLoading).toBe(true);
        expect(model!.showCaughtUp).toBe(false);
        expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'loading' } });

        await act(async () => { baseline.reject(new Error('offline')); });
        await vi.waitFor(() => expect(model!.isLoading).toBe(false));
        expect(model!.showCaughtUp).toBe(false);
        expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'unavailable' } });

        const serverId = appliedSnapshot().serverId;
        executionRunBoundary.list.mockResolvedValue({ runs: [] });
        await act(async () => notifyExecutionRunActivityReconnect(serverId));
        await vi.waitFor(() => expect(model!.showCaughtUp).toBe(true));
        executionRunBoundary.list.mockRejectedValue(new Error('offline again'));
        await act(async () => notifyExecutionRunActivity({ serverId, sessionId: 'run-session' }));
        await vi.waitFor(() => expect(executionRunBoundary.list).toHaveBeenCalledTimes(3));
        await vi.waitFor(() => expect(model!.showCaughtUp).toBe(false));
        expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'unavailable' } });
    });

    it('derives one followed Execution Run row from live Run facts and clears it on settle without notices', async () => {
        listRuns.mockResolvedValue(page([]));
        const base = createRootLayoutFeaturesResponse();
        primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ ...base,
            features: { ...base.features, sessions: { ...base.features.sessions, enabled: true, following: { enabled: true } } },
        }) } });
        const serverId = appliedSnapshot().serverId;
        const run = ExecutionRunPublicStateSchema.parse({ runId: 'followed-run', callId: 'call', sidechainId: 'sidechain',
            intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, display: { title: 'Review the changes' },
            permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
            status: 'running', startedAtMs: 100 });
        executionRunBoundary.follows.mockResolvedValue({ follows: [{ source: { kind: 'execution_run', sessionId: 'run-session', runId: run.runId },
            following: true, persistent: true, policy: { preset: 'important' } }] });
        executionRunBoundary.list.mockResolvedValue({ runs: [run, { ...run, runId: 'unfollowed-run' }] });
        const summary: { current: InboxSummary | null } = { current: null };
        let summaryRenders = 0;
        function SummaryProbe() { summary.current = useSharedInboxSummary(); summaryRenders += 1; return null; }
        await renderScreen(<InboxSummaryProvider><SummaryProbe /><InboxModelProvider><Probe /></InboxModelProvider></InboxSummaryProvider>);
        await vi.waitFor(() => expect(executionRunBoundary.follows).toHaveBeenCalled());
        await vi.waitFor(() => expect(executionRunBoundary.list).toHaveBeenCalled());
        await vi.waitFor(() => expect(model!.items.filter(item => item.source.kind === 'execution_run')).toHaveLength(1));
        const row = model!.items.find(item => item.source.kind === 'execution_run')!;
        expect(row).toMatchObject({ producer: 'live', type: 'update', view: 'updates', title: 'Review the changes',
            focus: { kind: 'execution_run', serverId, id: run.runId, sessionId: 'run-session' } });
        expect(row.pageRoute).toContain('/session/run-session/runs/followed-run');
        expect(model!.accountNotices).toEqual([]);
        expect(await readInbox()).toMatchObject({ ok: true, result: { items: [expect.objectContaining({
            focus: { kind: 'execution_run', serverId, id: run.runId, sessionId: 'run-session' }, producer: 'live',
        })] } });
        expect(countInbox(model!)).toBe(1);
        expect(summary.current!.count).toBe(1);
        // Connecting while the first read is open reads once more; Run activity after that reads no follows.
        const followReads = executionRunBoundary.follows.mock.calls.length;
        expect(executionRunBoundary.rules).not.toHaveBeenCalled();
        executionRunBoundary.list.mockRejectedValueOnce(new Error('offline refresh'));
        await act(async () => notifyExecutionRunActivity({ serverId, sessionId: 'run-session' }));
        await vi.waitFor(() => expect(executionRunBoundary.list).toHaveBeenCalledTimes(2));
        expect(model!.items.find(item => item.source.kind === 'execution_run')).toBe(row);
        expect(model!.executionRunAttention.failed).toBe(true);
        expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'partial', refreshFailed: true,
            coverage: { sources: expect.arrayContaining([{ source: 'live_items', status: 'partial', reason: 'content_unavailable' }]) } } });
        await act(async () => {
            for (let index = 0; index < 1_000; index++) publishHomeAccountChange(serverId, undefined, { source: 'catch-up-pending' });
        });
        expect(executionRunBoundary.follows).toHaveBeenCalledTimes(followReads);
        expect(executionRunBoundary.rules).not.toHaveBeenCalled();
        const rendersBeforePermission = summaryRenders;
        expect(summary.current!.needsYouCount).toBe(0);
        executionRunBoundary.list.mockResolvedValue({ runs: [{ ...run,
            attention: { kind: 'permission_required', requestIds: ['permission-a'] } }] });
        await act(async () => notifyExecutionRunActivity({ serverId, sessionId: 'run-session' }, { runId: run.runId }));
        await vi.waitFor(() => expect(model!.items.find(item => item.source.kind === 'execution_run')).toMatchObject({
            type: 'approval', view: 'needs_you', key: row.key,
        }));
        expect(summary.current!.count).toBe(1);
        expect(summary.current!.needsYouCount).toBe(1);
        expect(summaryRenders).toBeGreaterThan(rendersBeforePermission);
        executionRunBoundary.list.mockResolvedValue({ runs: [{ ...run, status: 'succeeded', finishedAtMs: 200 }] });
        await act(async () => notifyExecutionRunActivity({ serverId, sessionId: 'run-session' }, { runId: run.runId }));
        await vi.waitFor(() => expect(model!.items.filter(item => item.source.kind === 'execution_run')).toEqual([]));
        expect(model!.accountNotices).toEqual([]);
        expect(countInbox(model!)).toBe(0);
        expect(summary.current!.count).toBe(0);
        executionRunBoundary.list.mockResolvedValue({ runs: [run] });
        await act(async () => notifyExecutionRunActivity({ serverId, sessionId: 'run-session' }, { runId: run.runId }));
        await vi.waitFor(() => expect(model!.items.filter(item => item.source.kind === 'execution_run')).toHaveLength(1));
        executionRunBoundary.follows.mockResolvedValue({ follows: [] });
        const { ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID } = await import('@happier-dev/protocol/sessions/follow/changes');
        await act(async () => publishHomeAccountChange(serverId, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] }));
        await vi.waitFor(() => expect(model!.items.filter(item => item.source.kind === 'execution_run')).toEqual([]));
        expect(summary.current!.count).toBe(0);
    });

    it('updates a collaborator\'s followed Run row from a published Session page, since the Home sends collaborators no live Run hints', async () => {
        listRuns.mockResolvedValue(page([]));
        const base = createRootLayoutFeaturesResponse();
        primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ ...base,
            features: { ...base.features, sessions: { ...base.features.sessions, enabled: true, following: { enabled: true } } },
        }) } });
        const serverId = appliedSnapshot().serverId;
        const run = ExecutionRunPublicStateSchema.parse({ runId: 'shared-run', callId: 'call', sidechainId: 'sidechain',
            intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, display: { title: 'Review the shared changes' },
            permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
            status: 'running', startedAtMs: 100 });
        // A Session shared with this Account: no owner row is known locally, so
        // nothing proves this reader receives `execution-run-updated`.
        executionRunBoundary.follows.mockResolvedValue({ follows: [{ source: { kind: 'execution_run', sessionId: 'shared-session', runId: run.runId },
            following: true, persistent: true, policy: { preset: 'important' } }] });
        executionRunBoundary.list.mockResolvedValue({ runs: [run] });
        function SummaryProbe() { useSharedInboxSummary(); return null; }
        await renderScreen(<InboxSummaryProvider><SummaryProbe /><InboxModelProvider><Probe /></InboxModelProvider></InboxSummaryProvider>);
        await vi.waitFor(() => expect(executionRunBoundary.follows).toHaveBeenCalled());
        await vi.waitFor(() => expect(executionRunBoundary.list).toHaveBeenCalled());
        await vi.waitFor(() => expect(model!.items.filter(item => item.source.kind === 'execution_run')).toHaveLength(1));
        const reads = executionRunBoundary.list.mock.calls.length;
        executionRunBoundary.list.mockResolvedValue({ runs: [{ ...run, status: 'succeeded', finishedAtMs: 200 }] });
        // The Run's output is published to the collaborator as an ordinary Session content page.
        await act(async () => { publishHomeAccountChange(serverId, ['shared-session'], { feedPageConsumed: true, changeKinds: ['session'] }); });
        await vi.waitFor(() => expect(model!.items.filter(item => item.source.kind === 'execution_run')).toEqual([]));
        expect(executionRunBoundary.list.mock.calls.length - reads).toBe(1);
    });

    it('lists a failed Run once under Updates, and opening it brings no failed start into Needs you', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const run = ExecutionRunPublicStateSchema.parse({ runId: 'failed-run', callId: 'call', sidechainId: 'sidechain',
            intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, display: { title: 'Review' },
            permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
            status: 'failed', startedAtMs: 100, finishedAtMs: 200, error: { code: 'claude_error_during_execution' } });
        const source = { kind: 'execution_run', sessionId: 'run-session', runId: run.runId } as const;
        const follow = { source, following: false, persistent: false, policy: { preset: 'custom', events: {} }, once: null };
        executionRunBoundary.follows.mockResolvedValue({ follows: [{ ...follow,
            onceDeliveries: [{ original: { source, terminalEventId: 'terminal-one' }, event: { kind: 'finished' } }] }] });
        executionRunBoundary.setFollow.mockReturnValue({ changed: true, follow: { ...follow, onceDeliveries: [] } });
        executionRunBoundary.get.mockResolvedValue({ run });
        const failed = (operationId: string, machineId: string) => ({ version: 1, operationId, revision: 1, actionId: 'execution.run.start', state: 'failed',
            scope: { accountId: 'account-a', machineId }, title: 'Start execution run', createdAt: 100, startedAt: 100, settledAt: 200,
            error: { errorCode: 'claude_error_during_execution', error: 'claude_error_during_execution' }, cancellation: 'supported' } as const);
        actionOperationStore.mergeSnapshots({ serverId, snapshots: [failed(run.runId, 'machine-a'), failed('never-started', 'machine-b')] });
        const screen = await renderModel();
        const failedStarts = () => model!.actionOperationEntries.map(entry => entry.operation.snapshot.operationId);
        const row = () => model!.items.find(item => item.focus.id === run.runId);
        try {
            await vi.waitFor(() => expect(row()).toMatchObject({ view: 'updates', title: 'Review' }));
            expect(failedStarts()).toEqual(['never-started']);
            await act(async () => model!.markItemOpened(row()!));
            expect(executionRunBoundary.setFollow).toHaveBeenCalledWith({ clearOnceDeliveries: true });
            await vi.waitFor(() => expect(row()).toBeUndefined());
            expect(failedStarts()).toEqual(['never-started']);
        } finally { await screen.unmount(); actionOperationStore.reset(); }
    });

    it('reads a delivered terminal Run only while its Inbox details can be shown', async () => {
        listRuns.mockResolvedValue(page([]));
        const run = ExecutionRunPublicStateSchema.parse({ runId: 'settled-run', callId: 'call', sidechainId: 'sidechain',
            intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, display: { title: 'Review changes' },
            permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
            status: 'succeeded', startedAtMs: 100, finishedAtMs: 200 });
        const source = { kind: 'execution_run', sessionId: 'run-session', runId: run.runId } as const;
        executionRunBoundary.follows.mockResolvedValue({ follows: [{ source, following: false, persistent: false,
            policy: { preset: 'custom', events: {} }, once: null,
            onceDeliveries: [{ original: { source, terminalEventId: 'terminal-one' }, event: { kind: 'finished' } }],
        }] });
        executionRunBoundary.get.mockResolvedValue({ run });
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const view = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}>
            <InboxModelProvider><Probe /></InboxModelProvider>
        </PluginSurfaceFocusEligibilityProvider>;
        const screen = await renderScreen(view(false));
        try {
            await vi.waitFor(() => expect(executionRunCount).toBe(1));
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
            expect.soft(executionRunBoundary.get.mock.calls.length).toBe(0);
            await screen.update(view(true));
            await vi.waitFor(() => expect(model!.items.some(item => item.focus.id === run.runId)).toBe(true));
            expect(executionRunBoundary.get.mock.calls.length).toBe(1);
        } finally { await screen.unmount(); }
    });

    it.each(['target_unavailable', RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE, 'server_error', 'malformed'])(
        'keeps a delivered terminal Run through %s and recovers its cold projection', async errorCode => {
        const degradedNotice = errorCode === RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE;
        const sourceFailed = errorCode !== 'target_unavailable';
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        // Session RPC and the retained Account relay are independent network routes.
        // An outage of both must retain the same typed failure at the real read owner.
        externalActionRelay = await createExternalActionAccountHttpBoundary({ serverUrl: 'http://inbox-home.test',
            serverIdentityId: 'srv_inbox_home', accountId: 'account-a', machineId: 'machine-1',
            actionId: 'execution.run.get', tokenEpoch: 0,
            execute: async () => {
                try { return ExecutionRunGetResponseSchema.parse(await executionRunBoundary.get()); }
                catch (error) { const code = readRpcErrorCode(error) ?? 'content_unavailable';
                    return { ok: false, errorCode: code, error: code }; }
            },
            failure: result => result && typeof result === 'object' && 'ok' in result && result.ok === false
                && 'errorCode' in result && typeof result.errorCode === 'string'
                ? { errorCode: result.errorCode, error: result.errorCode } : null,
        });
        const run = ExecutionRunPublicStateSchema.parse({ runId: 'settled-run', callId: 'call', sidechainId: 'sidechain',
            intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, display: { title: 'Review changes' },
            permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
            status: 'succeeded', startedAtMs: 100, finishedAtMs: 200 });
        const source = { kind: 'execution_run', sessionId: 'run-session', runId: run.runId } as const;
        executionRunBoundary.follows.mockResolvedValue({ follows: [{ source, following: false, persistent: false,
            policy: { preset: 'custom', events: {} }, once: null,
            onceDeliveries: [{ original: { source, terminalEventId: 'terminal-one' }, event: { kind: 'finished' } }],
        }] });
        executionRunBoundary.get.mockResolvedValue({ run });
        const malformed = createUsageNoticeArtifactFixture({ id: 'unreadable-notice', body: '{}' });
        if (degradedNotice) seedArtifacts({ [malformed.id]: malformed });
        const screen = await renderModel(<MountedInboxContent view="updates" />);
        await vi.waitFor(() => expect(model!.items.filter(item => item.focus.id === run.runId)).toHaveLength(1));
        expect(screen.findByTestId(`inbox.run.${run.runId}`)).not.toBeNull();
        await vi.waitFor(() => expect(model!.artifactSource.phase).toBe(degradedNotice ? 'partial' : 'current'));
        expect(model!.openAccountNotices).toEqual([]);
        expect(await readInbox()).toMatchObject({ ok: true, result: { status: degradedNotice ? 'partial' : 'ready', refreshFailed: degradedNotice,
            items: [expect.objectContaining({ producer: 'live', view: 'updates', read: false,
                focus: { kind: 'execution_run', serverId, sessionId: source.sessionId, id: run.runId } })] } });
        const admitted = model!.items.find(item => item.focus.id === run.runId);
        if (errorCode === 'malformed') executionRunBoundary.get.mockResolvedValue({ malformed: true });
        else executionRunBoundary.get.mockRejectedValue(new RpcError('Run read failed', errorCode));
        expect(await createFrontDoorActionExecute()('execution.run.get', { sessionId: source.sessionId, runId: run.runId },
            { surface: 'ui', serverId })).toMatchObject({ ok: false });
        await act(async () => notifyExecutionRunActivity({ serverId, sessionId: source.sessionId }, { runId: run.runId }));
        const headers = createExecutionRunHeaderDemand(captureActiveServerAccountScopeLifetime()!, () => {});
        headers.update([{ source, demanded: false, refreshKey: '' }]);
        await vi.waitFor(() => expect(headers.read(source)).toMatchObject({ loading: false, failed: sourceFailed }));
        expect(headers.read(source).unavailable).toBe(sourceFailed ? undefined : 'target_unavailable');
        headers.dispose();
        await vi.waitFor(() => expect(model!.executionRunAttention.failed).toBe(sourceFailed));
        const retained = errorCode === 'target_unavailable' || errorCode === RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE;
        expect(model!.items.filter(item => item.focus.id === run.runId)).toEqual(retained ? [admitted] : []);
        if (retained) expect(model!.items.find(item => item.focus.id === run.runId)).toBe(admitted);
        if (retained) expect(await readInbox()).toMatchObject({ ok: true,
            result: { status: sourceFailed ? 'partial' : 'ready', refreshFailed: sourceFailed } });
        const reads = executionRunBoundary.get.mock.calls.length;
        await act(async () => { for (let index = 0; index < 100; index++)
            storage.getState().addArtifact({ ...malformed, id: `unrelated-${index}`, header: { kind: 'markdown', title: 'Document' } }); });
        expect(executionRunBoundary.get).toHaveBeenCalledTimes(reads);
        expect(model!.items.filter(item => item.focus.id === run.runId)).toHaveLength(retained ? 1 : 0);
        await screen.unmount();

        // A cold mount has the private occurrence identity, not a copied Run header.
        const cold = await renderModel(<MountedInboxContent view="updates" />);
        await vi.waitFor(() => expect(model!.executionRunAttention.failed).toBe(sourceFailed));
        expect(model!.isLoading).toBe(false);
        expect(model!.showCaughtUp).toBe(!sourceFailed);
        expect(model!.items.filter(item => item.focus.id === run.runId)).toEqual([]);
        expect(cold.findByTestId(`inbox.run.${run.runId}`)).toBeNull();
        expect(executionRunCount).toBe(0);
        const followReads = executionRunBoundary.follows.mock.calls.length;
        const sourceReads = executionRunBoundary.get.mock.calls.length;
        executionRunBoundary.get.mockResolvedValue({ run });
        await act(async () => notifyExecutionRunActivityReconnect(serverId));
        await vi.waitFor(() => expect(model!.items.filter(item => item.focus.id === run.runId)).toHaveLength(1));
        expect(model!.executionRunAttention.failed).toBe(false);
        expect(cold.findByTestId(`inbox.run.${run.runId}`)).not.toBeNull();
        expect(executionRunBoundary.get).toHaveBeenCalledTimes(sourceReads + 1);
        expect(executionRunBoundary.follows).toHaveBeenCalledTimes(followReads);
        executionRunBoundary.get.mockRejectedValue(new RpcError('Access revoked', 'run_access_denied'));
        await act(async () => notifyExecutionRunActivity({ serverId, sessionId: source.sessionId }, { runId: run.runId }));
        await vi.waitFor(() => expect(model!.executionRunAttention.failed).toBe(true));
        expect(model!.items.filter(item => item.focus.id === run.runId)).toEqual([]);
        expect(cold.findByTestId(`inbox.run.${run.runId}`)).toBeNull();
        expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'unavailable' } });
        await act(async () => storage.setState({ profileScope: null }));
        expect(model!.items.filter(item => item.focus.id === run.runId)).toEqual([]);
        expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'unavailable' } });
        await cold.unmount();
    });

    it.each(['retirement', 'unmount'] as const)('quietly cancels an Inbox Discussion refresh on %s', async reason => {
        enableDiscussionReads();
        const started = createDeferred<AbortSignal>();
        discussionBoundary.request.mockImplementation((_path: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal;
            if (!signal) throw new Error('Expected a cancellable Discussion read');
            started.resolve(signal);
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }));
        const unhandled: unknown[] = [];
        const recordUnhandled = (error: unknown) => { unhandled.push(error); };
        process.on('unhandledRejection', recordUnhandled);
        try {
            const serverId = appliedSnapshot().serverId;
            const hook = await renderHook(() => useInboxDiscussionSource(serverId));
            const signal = await started.promise;
            if (reason === 'unmount') await hook.unmount();
            else await act(async () => {
                const server = appliedSnapshot();
                await TokenStorage.removeCredentialsForServerUrl(server.serverUrl, { serverId });
            });
            expect(signal.aborted).toBe(true);
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(unhandled).toEqual([]);
            if (reason === 'retirement') expect(hook.getCurrent().source).toBeNull();
        } finally {
            process.removeListener('unhandledRejection', recordUnhandled);
        }
    });

    it('keeps a refused Inbox Discussion refresh visible through its source state', async () => {
        enableDiscussionReads();
        discussionBoundary.request.mockResolvedValue(Response.json({ error: 'discussion_read_denied' }, { status: 403 }));
        const hook = await renderHook(() => useInboxDiscussionSource(appliedSnapshot().serverId));
        await expect.poll(() => hook.getCurrent().errorCode).toBe('discussion_read_denied');
        expect(hook.getCurrent().status).toBe('revoked');
        expect(hook.getCurrent().coverage).toBe('partial');
        const { NextPendingNavigationHost } = await import('@/components/sessions/pendingNavigation/NextPendingNavigationHost');
        const { invokeNextPendingRequest } = await import('@/activity/source/pendingNavigationRuntime');
        await renderModel(<KeyboardShortcutProvider handlers={{}}><NextPendingNavigationHost /></KeyboardShortcutProvider>);
        await vi.waitFor(() => expect(model!.discussionAttention.coverage).toBe('partial'));
        expect(model!.isLoading).toBe(false);
        expect(model!.items).toEqual([]);
        expect(model!.isComplete).toBe(false);
        let next!: ReturnType<typeof invokeNextPendingRequest>;
        await act(async () => { next = invokeNextPendingRequest(); });
        await act(async () => { await expect(next).resolves.toEqual({ status: 'unavailable', reason: 'details_unavailable' }); });
    });

    it('reaches the older unread Inbox mention once after reload and retries a failed continuation', async () => {
        enableDiscussionReads();
        listRuns.mockResolvedValue(page([]));
        // YEAR: the 30 newest occurrences filled the first page; Jahresnotiz 02 was still unread.
        const recordedOlderId = 'discussion-1dc03b162ad847816299fdbb13bfe2487e86dd58e070db067415e3f57ac0b7c5';
        const entries = Array.from({ length: 35 }, (_, index) => {
            const number = 35 - index;
            const label = String(number).padStart(2, '0');
            const id = number === 2 ? recordedOlderId : `discussion-${label}`;
            const latestMessage = { id: `mention-${label}`, localId: null, seq: 1, authorAccountId: 'sender',
                accountActor: null, producerV1: null, createdAt: Date.UTC(2026, 11, 26, 14, number) };
            const message = DiscussionMessageV1Schema.parse({ ...latestMessage, discussionId: id,
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: `Jahresnotiz ${label}` }] } },
                mentionedAccountIds: ['account-a'] });
            const discussion = DiscussionSummaryV1Schema.parse({ id, ownerAccountId: 'account-a',
                encryptionMode: 'plain', anchor: null, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
                creationLocalId: null, titleContent: { t: 'plain', v: { v: 1, title: `Jahresnotiz ${label}` } },
                latestMessage, messageSeq: 1, lastReadSeq: 0, unreadCount: 1, unreadMentionCount: 1,
                recentAuthorAccountIds: ['sender'], archivedAt: null, capabilities: { postMessages: true,
                    rename: true, archive: true, restore: false, askAgent: true, sendToSession: true, manageAccess: true, leave: false } });
            return { discussion, occurrences: [{ message, type: 'mention' }] };
        });
        const firstPage = { discussions: entries.slice(0, 30), nextCursor: 'older-page', incomplete: false };
        const olderPage = { discussions: entries.slice(30), nextCursor: null, incomplete: false };
        const firstAttempt = createDeferred<Response>();
        let continuationReads = 0;
        discussionBoundary.request.mockImplementation(async (path: string) => {
            if (path === '/v1/discussions/attention') return Response.json(firstPage);
            if (path === '/v1/discussions/attention?cursor=older-page') {
                continuationReads += 1;
                return continuationReads === 1 ? firstAttempt.promise : Response.json(olderPage);
            }
            return null;
        });
        const screenBeforeReload = await renderModel(<MountedInboxContent view="mentions" />);
        await vi.waitFor(() => expect(model!.items.filter(item => item.view === 'mentions')).toHaveLength(30));
        await screenBeforeReload.unmount();
        clearDiscussionRepositoryRegistryForTests();

        const screen = await renderModel(<MountedInboxContent view="mentions" />);
        try {
            const more = 'inbox.discussion_more';
            const findOlder = () => model!.items.filter(item => item.source.id === recordedOlderId);
            await vi.waitFor(() => expect(model!.items.filter(item => item.view === 'mentions')).toHaveLength(30));
            expect(discussionBoundary.request.mock.calls.filter(([path]) => path === '/v1/discussions/attention')).toHaveLength(2);
            expect(continuationReads).toBe(0);
            expect(findOlder()).toEqual([]);
            expect(screen.findByTestId('inbox.ready.mark_all_read')).toBeNull();
            expect(screen.findByTestId(more)).not.toBeNull();
            await screen.pressByTestIdAsync(more);
            await vi.waitFor(() => {
                expect(continuationReads).toBe(1);
                expect(screen.findByTestId(more)?.props.accessibilityState.disabled).toBe(true);
            });
            expect(model!.items.filter(item => item.view === 'mentions')).toHaveLength(30);
            await act(async () => { firstAttempt.resolve(Response.json({ error: 'unavailable' }, { status: 503 })); });
            await vi.waitFor(() => expect(screen.getTextContent(screen.findByTestId(more)!)).toContain(t('common.retry')));
            expect(model!.items.filter(item => item.view === 'mentions')).toHaveLength(30);
            await screen.pressByTestIdAsync(more);
            await vi.waitFor(() => expect(findOlder()).toEqual([
                expect.objectContaining({ read: false, type: 'mention', focus: expect.objectContaining({ messageId: 'mention-02' }) }),
            ]));
            const older = findOlder()[0]!;
            expect(screen.findByTestId(`inbox.item.${older.key}`)).not.toBeNull();
            expect(model!.items.filter(item => item.view === 'mentions')).toHaveLength(35);
            expect(continuationReads).toBe(2);
            expect(screen.findByTestId(more)).toBeNull();
        } finally {
            await screen.unmount();
        }
    });

    it.each([
        { type: 'update', producer: 'agent' },
        { type: 'mention', producer: 'agent' },
        { type: 'decision', producer: 'agent' },
        { type: 'mention', producer: 'workflow' },
    ] as const)('keeps the unopened badge and opened $type row from $producer in agreement until its owner settles it', async ({ type, producer }) => {
        listRuns.mockResolvedValue(page([]));
        let lastReadSeq = 0;
        let refuseRead = type === 'update';
        let proposalOpen = true;
        let message = DiscussionMessageV1Schema.parse({ id: 'mention-1', discussionId: 'doc-comments', localId: null,
            seq: 1, authorAccountId: null, accountActor: null,
            producerV1: producer === 'workflow' ? { v: 1, kind: 'workflow', runId: 'workflow-run',
                invocationRecordId: 'workflow-invocation', invocationAttempt: '1',
                execution: { kind: 'action', actionId: 'session.status.get' }, outcome: 'answer' }
                : { v: 1, kind: 'agent', sessionId: 'inbox-bot' },
            content: { t: 'plain', v: producer === 'workflow' ? { kind: 'workflow_result', value: { complete: true },
                summary: 'Review this passage', source: { runId: 'workflow-run', invocationRecordId: 'workflow-invocation', invocationAttempt: '1' } }
                : type === 'decision' ? { kind: 'doc_edit_proposal', proposal: {
                target: { ref: { kind: 'doc', artifactId: 'plan', serverId: appliedSnapshot().serverId },
                    revision: { headerVersion: 1, bodyVersion: 1 }, range: { start: 0, end: 6 }, quote: 'Before' },
                baseRevision: { headerVersion: 1, bodyVersion: 1 }, before: 'Before', after: 'After', reason: 'Clarify',
            } } : { v: 1, parts: [{ t: 'text', text: 'Review this passage' },
                ...(type === 'update' ? [{ t: 'mention', participant: { kind: 'session', sessionId: 'inbox-bot' } }] : [])] } },
            mentionedAccountIds: ['account-a'], createdAt: 1,
            ...(type === 'decision' ? { docEditProposalDispositionV1: { state: 'open' } } : {}) });
        const summary = () => DiscussionSummaryV1Schema.parse({ id: 'doc-comments', ownerAccountId: 'account-a', encryptionMode: 'plain',
            anchor: { kind: 'doc', doc: { ref: { kind: 'doc', artifactId: 'plan', serverId: appliedSnapshot().serverId },
                revision: { headerVersion: 1, bodyVersion: 1 } } }, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
            creationLocalId: null, titleContent: { t: 'plain', v: { v: 1, title: 'Plan comments' } },
            latestMessage: { id: message.id, localId: null, seq: 1, authorAccountId: null, accountActor: null, producerV1: null, createdAt: 1 },
            messageSeq: 1, lastReadSeq, unreadCount: 1 - lastReadSeq, unreadMentionCount: 1 - lastReadSeq,
            recentAuthorAccountIds: [], archivedAt: null, capabilities: { postMessages: true, rename: true, archive: true,
                restore: false, askAgent: true, sendToSession: true, manageAccess: true, leave: false } });
        discussionBoundary.request.mockImplementation(async (requestPath: string, init?: RequestInit) => {
            const path = new URL(requestPath, 'https://home.invalid').pathname;
            if (path === '/v1/discussions/attention') return Response.json({ discussions: (type === 'decision' ? proposalOpen : lastReadSeq === 0)
                ? [{ discussion: summary(), occurrences: [{ message, type }] }] : [], nextCursor: null, incomplete: false });
            if (path === '/v1/discussions') return Response.json({ discussions: [summary()], nextCursor: null });
            if (path === '/v1/discussions/doc-comments') return Response.json({ discussion: summary() });
            if (path === '/v1/discussions/doc-comments/messages') return Response.json({ messages: [message], hasMoreOlder: false, messageSeq: 1 });
            if (path === '/v1/discussions/doc-comments/read') {
                if (refuseRead) return Response.json({ error: 'discussion_access_forbidden' }, { status: 403 });
                const body = JSON.parse(String(init?.body)) as { lastReadSeq: number };
                lastReadSeq = body.lastReadSeq;
                return Response.json(DiscussionReadResponseV1Schema.parse({ discussionId: 'doc-comments', lastReadSeq, didChange: true }));
            }
            return null;
        });
        enableDiscussionReads();
        const bot = createSessionFixture({ id: 'inbox-bot', serverId: appliedSnapshot().serverId,
            metadata: { name: type === 'update' ? 'Untitled session' : 'Payments coordinator',
                flavor: 'codex', path: '/work/payments', host: 'machine' } });
        storage.setState({ sessions: { [bot.id]: bot } });
        let badge: InboxSummary | null = null;
        function Badge() { badge = useSharedInboxSummary(); return null; }
        const chrome = await renderScreen(<InboxSummaryProvider><Badge /></InboxSummaryProvider>);
        await vi.waitFor(() => expect(badge).toMatchObject({ count: 1, needsYouCount: type === 'decision' ? 1 : 0, hasContent: true }));
        const stableBadge = badge;
        await act(async () => { storage.setState({ friends: {} }); });
        expect(badge).toBe(stableBadge);
        const attentionGets = () => discussionBoundary.request.mock.calls.filter(([path]) => path === '/v1/discussions/attention').length;
        const settledBadgeGets = attentionGets();
        expect(settledBadgeGets).toBe(1);
        const screen = await renderModel();
        const scope = storage.getState().profileScope!;
        await vi.waitFor(() => expect(model!.discussionAttention.source?.entries).toHaveLength(1));
        const repository = readRegisteredDiscussionRepository(scope, { serverId: scope.serverId });
        expect(repository).not.toBeNull();
        await vi.waitFor(() => expect(model!.items.some(item => item.source.kind === 'discussion')).toBe(true));
        expect(attentionGets() - settledBadgeGets).toBe(0);
        expect(repository!.getSnapshot().threads).toEqual({});
        expect(discussionBoundary.request.mock.calls.filter(([path]) => path.includes('/messages'))).toEqual([]);
        const row = model!.items.find(item => item.source.kind === 'discussion');
        const resolution = await renderHook(() => useInboxItemResolved(row!.focus,
            { sessionCandidates: [], accountNotices: [], isDataReady: true }));
        expect(resolution.getCurrent()).toBe(false);
        expect(row).toMatchObject({ type, view: type === 'decision' ? 'needs_you' : type === 'update' ? 'updates' : 'mentions', read: false,
            pageRoute: `/discussions/doc-comments?serverId=${encodeURIComponent(scope.serverId)}&messageId=mention-1`,
            focus: { kind: 'discussion', serverId: scope.serverId,
            id: 'doc-comments', messageId: 'mention-1' }, discussion: { anchor: summary().anchor },
            source: { displayName: 'Plan comments' }, author: producer === 'agent'
                ? { name: type === 'update' ? 'Codex' : 'Payments coordinator' } : null });
        if (type === 'update') expect(row?.excerpt).toContain('@Codex');
        expect([...model!.discussionAttention.source!.sessionDisplayNames!.keys()]).toEqual(producer === 'agent' ? ['inbox-bot'] : []);
        expect(countInbox(model!)).toBe(1);
        expect(countInboxNeedsYou(model!)).toBe(type === 'decision' ? 1 : 0);
        expect(model!.discussionAttention.coverage).toBe('complete');
        await act(async () => { storage.setState({ sessions: { [bot.id]: { ...bot, encryptionMode: 'e2ee',
            encryptedContentAvailability: 'encrypted_content_unavailable' } } }); });
        expect(model!.items.find(item => item.source.kind === 'discussion')?.author).toBeNull();
        if (refuseRead) {
            const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
            try {
                await act(async () => { await model!.markItemOpened(row!); });
                expect(lastReadSeq).toBe(0);
                expect(model!.items.some(item => item.source.kind === 'discussion')).toBe(false);
                expect(alert.mock.calls.at(-1)?.[1]).toBe(t('errors.permissionDenied'));
                const details = alert.mock.calls.at(-1)?.[2]?.find(button => button.text === t('approvals.technicalDetails'));
                expect(details).toBeDefined();
                details!.onPress?.();
                expect(alert.mock.calls.at(-1)?.[1]).toContain('discussion_access_forbidden');
            } finally { alert.mockRestore(); }
            refuseRead = false;
        }
        await act(async () => { await model!.markItemOpened(row!); });
        if (type === 'decision') {
            // Opening Needs you never marks it read. The Discussion's own visible-read
            // owner may advance its cursor, but that is still not proposal disposition.
            expect(lastReadSeq).toBe(0);
            await act(async () => { await model!.discussionAttention.markOpened(row!); });
            expect(lastReadSeq).toBe(1);
            expect(model!.items.find(item => item.source.kind === 'discussion')).toMatchObject({ read: true, view: 'needs_you' });
            expect(countInboxNeedsYou(model!)).toBe(1);
            expect(badge).toMatchObject({ count: 1, hasContent: true });
            proposalOpen = false;
            await act(async () => { await repository!.refreshAttention(); });
            expect(resolution.getCurrent()).toBe(false);
            message = DiscussionMessageV1Schema.parse({ ...message,
                docEditProposalDispositionV1: { state: 'declined', decidedBy: { accountId: 'account-a', atMs: 2 } } });
            await act(async () => { await repository!.refreshDiscussion('doc-comments'); });
            expect(resolution.getCurrent()).toBe(true);
        } else expect(lastReadSeq).toBe(1);
        expect(model!.items.filter(item => item.source.kind === 'discussion')).toEqual([]);
        expect(countInbox(model!)).toBe(0);
        expect(badge).toMatchObject({ count: 0, hasContent: false });
        expect(executed.filter(item => item.actionId === 'session.read_state.set')).toEqual([]);
        await resolution.unmount();
        await screen.unmount();
        await chrome.unmount();
    });

    it('names the loaded exact-Home approval requester and keeps wrong-Home or locked names unavailable', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const bot = createSessionFixture({ id: 'approval-bot', serverId,
            metadata: { name: 'Payments coordinator', path: '/work/payments', host: 'machine' } });
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'cli', sessionId: bot.id }, actionId: 'account.name.set', actionArgs: { name: 'Captain' }, summary: 'Change name',
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
                sessionId: bot.id, serverId, actionId: 'account.name.set', requestId: 'approval-source' } });
        const artifact: DecryptedArtifact = { id: 'approval-source', isDecrypted: true, title: request.summary,
            header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        storage.setState({ sessions: { [bot.id]: bot } });
        seedArtifacts({ [artifact.id]: artifact });
        const screen = await renderModel();
        expect(model!.items.find(item => item.source.kind === 'approval')?.source.displayName).toBe('Payments coordinator');
        const { setScreenSharingPrivacyActive } = await import('@/desktop/capture/useNativeRecordingActive');
        await act(async () => {
            storage.getState().applySettingsLocal({ sessionListHiddenTagIdsWhileRecording: { [serverId]: ['private'] } });
            storage.getState().setSessionTagAssignmentsOptimistic(serverId, bot.id, ['private']);
            setScreenSharingPrivacyActive(true);
        });
        try {
            expect(model!.items.find(item => item.source.kind === 'approval')?.source.displayName).toBeNull();
        } finally { await act(async () => { setScreenSharingPrivacyActive(false); }); }
        expect(model!.items.find(item => item.source.kind === 'approval')?.source.displayName).toBe('Payments coordinator');
        await act(async () => { storage.setState({ sessions: { [bot.id]: { ...bot, serverId: 'another-home' } } }); });
        expect(model!.items.find(item => item.source.kind === 'approval')?.source.displayName).toBeNull();
        await act(async () => { storage.setState({ sessions: { [bot.id]: { ...bot, encryptionMode: 'e2ee',
            encryptedContentAvailability: 'encrypted_content_unavailable' } } }); });
        expect(model!.items.find(item => item.source.kind === 'approval')?.source.displayName).toBeNull();
        await screen.unmount();
    });

    it('titles every approval as its own row does, from names it already holds, never by the stored sentence', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const machine = createMachineFixture({ id: 'machine-named', metadata: createMachineMetadataFixture({ displayName: 'Build runner' }) });
        const archived = createSessionFixture({ id: 'archived-session', serverId, metadata: { name: 'Payments coordinator', path: '/work/payments', host: 'machine' } });
        const { getActionSpec } = await import('@happier-dev/protocol');
        const share = (machineId: string) => ({ actionId: 'machines.access.grant.set', summary: 'Share a machine.\n\nThe owner of this machine can inspect keys.',
            actionArgs: { serverId, machineId, principal: { kind: 'team', teamId: 'team' }, level: 'view' } });
        const artifacts = Object.fromEntries(Object.entries({ named: share(machine.id), unnamed: share('287a7444-7a0b-4a53-9f3c-5b1c0e1f7a11'),
            archive: { actionId: 'session.archive', summary: getActionSpec('session.archive').title, actionArgs: { sessionId: archived.id } } })
            .map(([id, { actionId, actionArgs, summary }]) => {
                const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'cli' },
                    actionId, actionArgs, summary, executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
                        serverId, actionId, requestId: id } });
                return [id, { id, isDecrypted: true, title: request.summary, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request),
                    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } satisfies DecryptedArtifact];
            }));
        storage.setState({ sessions: { [archived.id]: archived } });
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        seedArtifacts(artifacts);
        const screen = await renderModel();
        const title = (id: string) => model!.items.find(item => item.source.kind === 'approval' && item.source.id === id)?.title;
        // Listed by their headers only, both read as the plain Action title.
        const shareTitle = title('unnamed');
        expect(shareTitle).not.toMatch(/owner|287a7444|\n/);
        expect(title('named')).toBe(shareTitle);
        await act(async () => seedAdmittedArtifactRows(Object.values(artifacts), storage));
        expect(title('unnamed')).toBe(shareTitle);
        expect(title('named')).toBe(`${shareTitle} · Build runner`);
        expect(title('archive')).toContain('Payments coordinator');
        await screen.unmount();
    });

    it('leaves approval requester Sessions to the rows that show them instead of demanding the whole backlog', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const { isSessionListRowVisible } = await import('@/sync/domains/session/sessionSurfaceVisibility');
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'cli', sessionId: 'backlog-requester' }, actionId: 'account.name.set', actionArgs: { name: 'Captain' }, summary: 'Change name',
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
                sessionId: 'backlog-requester', serverId, actionId: 'account.name.set', requestId: 'backlog-approval' } });
        const artifact: DecryptedArtifact = { id: 'backlog-approval', isDecrypted: true, title: request.summary,
            header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        seedArtifacts({ [artifact.id]: artifact });
        const screen = await renderModel();
        const approval = model!.items.find(item => item.source.kind === 'approval');
        // The model names the row and tells it which Session that is; only a mounted row demands its content.
        expect({ session: approval?.source.session, demanded: isSessionListRowVisible('backlog-requester', serverId) })
            .toEqual({ session: { serverId, sessionId: 'backlog-requester' }, demanded: false });
        await screen.unmount();
    });

    it.each([false, true])('hides its current device notice and signs out the other device (initial read fails: %s)', async (readFails) => {
        listRuns.mockResolvedValue(page([]));
        const own = { id: 'minting-device', kind: 'account', method: 'email_password', label: 'This browser', createdAt: 1,
            lastSeenAt: null, machineId: null, current: true } as const;
        const other = { ...own, id: 'other-device', label: 'Work browser', current: false };
        accountSignInRows = [own, other];
        refuseAccountSignInList = readFails;
        const notices = [own, other].map(device => {
            const content = { v: 1, source: { kind: 'host', topic: 'account_sign_in' } as const, type: 'update',
                resolved: false, signInId: device.id } as const;
            const header = { ...content, kind: 'account_notice.v1', title: 'New sign-in', status: 'open' } as const;
            return createUsageNoticeArtifactFixture({ id: `notice-${device.id}`,
                header, rawHeader: header, body: JSON.stringify(content) });
        });
        seedArtifacts(Object.fromEntries(notices.map(notice => [notice.id, notice])));
        const screen = await renderModel(<MountedInboxContent view="updates" />);
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValueOnce(true);
        try {
            if (readFails) {
                await vi.waitFor(() => expect(screen.findByTestId('inbox.artifacts_retry') !== null
                    || model!.items.some(item => item.focus.id === notices[0].id)).toBe(true));
                expect(model!.items.filter(item => item.producer === 'notice')).toEqual([]);
                refuseAccountSignInList = false;
                await screen.pressByTestIdAsync('inbox.artifacts_retry');
            }
            await vi.waitFor(() => expect(model?.items.filter(item => item.producer === 'notice')).toEqual([
                expect.objectContaining({ focus: expect.objectContaining({ id: notices[1].id }),
                    context: expect.stringContaining('Work browser') }),
            ]));
            expect(accountSignInListQueries).toEqual(readFails ? ['', ''] : ['']);
            expect(model?.accountSignIns?.names.has(other.id)).toBe(true);
            await act(async () => { await model?.accountSignIns?.signOut(other.id, other.label); });
            expect(executed).toContainEqual({ actionId: ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1, input: { signInId: other.id } });
            expect(model?.accountSignIns?.names.has(other.id)).toBe(false);
        } finally {
            confirm.mockRestore();
            await screen.unmount();
        }
    });

    it.each([false, true])('refreshes for late terminal sign-in notices once and offers targeted sign-out in the mounted detail (committed feed: %s)', async (hasFeed) => {
        listRuns.mockResolvedValue(page([]));
        const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { ACCOUNT_SIGN_INS_ACCOUNT_CHANGE_ENTITY_ID_V1 } = await import('@happier-dev/protocol/changes');
        const serverId = appliedSnapshot().serverId;
        const publishMembership = () => publishHomeAccountChange(serverId, [ACCOUNT_SIGN_INS_ACCOUNT_CHANGE_ENTITY_ID_V1],
            { feedPageConsumed: true, changeKinds: ['account'] });
        advertiseSignInChangeFeed = hasFeed;
        expect((await getServerFeaturesSnapshot({ serverId, force: true })).status).toBe('ready');
        const { InboxItemDetail } = await import('@/components/inbox/detail/InboxItemDetail');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const credentials = await TokenStorage.getCredentialsForServerUrl(appliedSnapshot().serverUrl);
        expect(credentials).not.toBeNull();
        const current: AccountSignIn = { id: 'current-app', kind: 'account', method: 'email_password',
            label: 'This browser', createdAt: 1, lastSeenAt: null, machineId: null, current: true };
        const terminal: AccountSignIn = { ...current, id: 'term-new-1', kind: 'terminal', method: 'terminal_pairing',
            label: null, current: false };
        const noticeFor = (signInId: string) => {
            const content = { v: 1, source: { kind: 'host', topic: 'account_sign_in' } as const, type: 'update',
                resolved: false, signInId } as const;
            const header = { ...content, kind: 'account_notice.v1', title: 'New sign-in to your Happier account', status: 'open' } as const;
            return createUsageNoticeArtifactFixture({ id: `notice-${signInId}`, header, rawHeader: header, body: JSON.stringify(content) });
        };
        const ownNotice = noticeFor(current.id);
        const terminalNotice = noticeFor(terminal.id);
        const revokedSignInId = 'term-already-revoked';
        const revokedNotice = noticeFor(revokedSignInId);
        const showNotices = (...notices: readonly DecryptedArtifact[]) =>
            seedArtifacts(Object.fromEntries(notices.map(notice => [notice.id, notice])));
        accountSignInRows = [current];
        showNotices(ownNotice);
        let opened: InboxItemFocus | null = null;
        function TerminalNoticeDetail() {
            const inbox = useInboxModel();
            if (opened) return <InboxItemDetail focus={opened} onClose={() => {}} />;
            const item = inbox.items.find(candidate => candidate.focus.id === terminalNotice.id);
            return item ? <InboxItemDetail focus={item.focus} onClose={() => {}} /> : null;
        }
        const screen = await renderModel(
            <InjectedAuthProvider credentials={credentials}><TerminalNoticeDetail /></InjectedAuthProvider>,
        );
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValueOnce(true);
        try {
            await vi.waitFor(() => expect(model?.accountSignIns?.names.get(current.id)).toBe(current.label));
            expect(accountSignInListQueries).toEqual(['']);

            accountSignInRows = [current, terminal];
            await act(async () => { showNotices(ownNotice, terminalNotice); });
            if (hasFeed) {
                expect(accountSignInListQueries).toEqual(['']);
                await act(async () => { publishMembership(); });
            }
            const cli = t('settingsAccount.deviceSignIns.kinds.cli');
            const description = `${cli} · ${t('settingsAccount.deviceSignIns.methods.terminalPairing')}`;
            await vi.waitFor(() => expect({
                lists: accountSignInListQueries,
                name: model?.accountSignIns?.names.get(terminal.id),
                title: model?.items.find(item => item.focus.id === terminalNotice.id)?.title,
                excerpt: model?.items.find(item => item.focus.id === terminalNotice.id)?.excerpt,
                detailShowsDescription: screen.getTextContent().includes(description),
                detailOffersSignOut: screen.findByTestId('inbox.notice.sign-out') !== null,
            }).toEqual({ lists: ['', ''], name: cli, title: t('settingsAccount.deviceSignIns.newSignIn'),
                excerpt: description, detailShowsDescription: true, detailOffersSignOut: true }));

            await act(async () => { showNotices(ownNotice, terminalNotice, revokedNotice); });
            if (hasFeed) expect(accountSignInListQueries).toEqual(['', '']);
            else await vi.waitFor(() => expect(accountSignInListQueries).toEqual(['', '', '']));
            expect(model?.accountSignIns?.names.has(revokedSignInId)).toBe(false);
            accountSignInRows = [current];
            await screen.pressByTestIdAsync('inbox.notice.sign-out');
            expect(executed).toContainEqual({ actionId: ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1, input: { signInId: terminal.id } });
            expect(screen.findByTestId('inbox.notice.sign-out')).toBeNull();
            expect(accountSignInListQueries).toEqual(hasFeed ? ['', ''] : ['', '', '']);

            // Storage lists this device's own notice; the Inbox doesn't, so only its link opens it, with nothing to end here.
            opened = { kind: 'notice', id: ownNotice.id, serverId };
            await act(async () => { showNotices(ownNotice); });
            await vi.waitFor(() => expect(screen.findByTestId('inbox.notice.detail')).not.toBeNull());
            expect(screen.getTextContent()).toContain(t('settingsAccount.deviceSignIns.newSignIn'));
            expect(screen.findByTestId('inbox.notice.sign-out')).toBeNull();
            expect(screen.findByTestId('inbox.notice.not-you')).toBeNull();
        } finally {
            confirm.mockRestore();
            await screen.unmount();
        }
    });

    it('keeps the exact selected approval through missing and crossed revisions and its admitted answer', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'cli' }, actionId: 'account.name.set', actionArgs: { name: 'Captain' }, summary: 'Change name',
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
                serverId, actionId: 'account.name.set', requestId: 'selected-approval' } });
        const open: DecryptedArtifact = { id: 'selected-approval', isDecrypted: true, title: request.summary,
            header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 2, updatedAt: 2 };
        const next = { ...open, id: 'next-approval', createdAt: 1, updatedAt: 1 };
        seedArtifacts({ [open.id]: open, [next.id]: next });
        // A real body demand may remain pending during the missing projection; it is not an answer.
        const hydration = createDeferred<Response>();
        let focus: InboxItemFocus | null = null;
        function SelectedApproval() {
            const inbox = useInboxModel();
            const [selected, select] = React.useState<InboxItemFocus | null>({ kind: 'approval', id: open.id, serverId });
            const selectedResolved = useInboxItemResolved(selected, { sessionCandidates: inbox.sessionCandidates,
                accountNotices: inbox.accountNotices, isDataReady: inbox.source.isDataReady });
            const close = React.useCallback(() => select(null), []);
            const openPage = React.useCallback(() => {}, []);
            useInboxItemNavigation({ items: inbox.items, view: 'needs_you', focus: selected, ...{ selectedResolved },
                enabled: true, select, close, open: openPage, markOpened: inbox.markItemOpened });
            focus = selected;
            return null;
        }
        const screen = await renderScreen(<KeyboardShortcutProvider handlers={{}}>
            <InboxModelProvider><Probe /><SelectedApproval /></InboxModelProvider>
        </KeyboardShortcutProvider>);
        await vi.waitFor(() => expect(model!.items.some(item => item.focus.id === open.id)).toBe(true));
        artifactReadBoundary.request.mockImplementation(() => hydration.promise);
        await act(async () => seedAdmittedArtifactRows([{ ...open, body: undefined }, next], storage));
        // The header index keeps an open request listed while its body is unread.
        expect(model!.items.some(item => item.focus.id === open.id)).toBe(true);
        expect(focus).toMatchObject({ id: open.id });
        await act(async () => seedAdmittedArtifactRows([open, next], storage));
        expect(focus).toMatchObject({ id: open.id });
        const answered = ApprovalRequestV2Schema.parse({ ...request, status: 'canceled', updatedAtMs: 3 });
        const terminal = { ...open, header: buildApprovalRequestArtifactHeaderV1(answered), headerVersion: 2, bodyVersion: 2, updatedAt: 3 };
        await act(async () => seedAdmittedArtifactRows([terminal, next], storage));
        expect(focus).toMatchObject({ id: open.id });
        await act(async () => seedAdmittedArtifactRows([{ ...terminal, body: JSON.stringify(answered) }, next], storage));
        expect(focus).toMatchObject({ id: open.id });
        await act(async () => seedAdmittedArtifactRows([{ ...terminal, body: JSON.stringify(answered) },
            { ...next, body: undefined }], storage));
        expect(focus).toMatchObject({ id: open.id });
        hydration.resolve(Response.json({ error: 'unavailable' }, { status: 503 }));
        await screen.unmount();
    });

    it('keeps an unread Session in Updates without claiming it was cleared', async () => {
        const { InboxItemDetail } = await import('@/components/inbox/detail/InboxItemDetail');
        const { createRealAppRouteElement } = await import('@/dev/testkit/render/renderRealAppRoute');
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const serverId = appliedSnapshot().serverId;
        const session = createSessionFixture({ id: 'retained-update', serverId, active: false, seq: 3, latestReadyEventSeq: 3,
            viewer: createSessionViewerFixture({ readState: { state: 'tracking', lastViewedSessionSeq: 0, unreadSince: 1_000 },
                relevance: { relevant: true, reasons: ['owned_by_me'] },
                attention: { needsAttention: true, reasons: ['unread'], primary: 'unread', presentation: 'full' } }) });
        storage.setState({ sessions: { [session.id]: session }, ordinarySessionListMembershipByServerId: { [serverId]: [session.id] },
            sessionListRowsByServerId: { [serverId]: { [session.id]: buildSessionListRenderableFromSession(session) } } });
        const focus: InboxItemFocus = { kind: 'session', id: session.id, serverId };
        const screen = await renderScreen(await createRealAppRouteElement(() =>
            <AppPaneProvider><InboxModelProvider><Probe /><InboxItemDetail focus={focus} onClose={() => {}} /></InboxModelProvider></AppPaneProvider>, null));
        await vi.waitFor(() => expect(model!.items.find(item => item.focus.id === session.id)?.view).toBe('updates'));
        expect(screen.findByTestId('inbox.detail.resolved')).toBeNull();
        await screen.unmount();
    });

    it('offers plugin settings when a notice page is absent from the destination catalog', async () => {
        const { InboxItemDetail } = await import('@/components/inbox/detail/InboxItemDetail');
        const { router } = await import('expo-router');
        const { buildPluginDetailRoute } = await import('@/components/settings/plugins/model/pluginsSurfaceRoutes');
        const artifact = createAccountNoticeArtifactFixture();
        seedArtifacts({ [artifact.id]: artifact });
        const focus: InboxItemFocus = { kind: 'notice', id: artifact.id, serverId: appliedSnapshot().serverId };
        const screen = await renderScreen(<InboxModelProvider><InboxItemDetail focus={focus} onClose={() => {}} /></InboxModelProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('plugin-app-page-unavailable')).not.toBeNull());
        expect(screen.getTextContent()).toContain('acme.review');
        vi.mocked(router.push).mockClear();
        await screen.pressByTestIdAsync('plugin-app-page-unavailable-action');
        expect(router.push).toHaveBeenCalledWith(buildPluginDetailRoute('settings', 'acme.review'));
        await screen.unmount();
    });

    it.each([undefined, 'Design review'])('keeps serialized Artifact content out of notice details (%s)', async body => {
        const { InboxItemDetail } = await import('@/components/inbox/detail/InboxItemDetail');
        const fixture = createAccountNoticeArtifactFixture({ header: { page: undefined, body } });
        // The stored header carries the notice's page/body facts beyond the generic Artifact header shape.
        const header: NonNullable<typeof fixture.header> & { excerpt?: string; page?: unknown; body?: unknown } =
            { ...fixture.header!, excerpt: typeof fixture.body === 'string' ? fixture.body : undefined };
        delete header.page;
        if (body === undefined) delete header.body;
        const artifact = { ...fixture, header, rawHeader: header };
        seedArtifacts({ [artifact.id]: artifact });
        const focus: InboxItemFocus = { kind: 'notice', id: artifact.id, serverId: appliedSnapshot().serverId };
        const screen = await renderScreen(<InboxModelProvider><InboxItemDetail focus={focus} onClose={() => {}} /></InboxModelProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('inbox.notice.detail')).not.toBeNull());
        expect(screen.getTextContent()).not.toContain('"v":1');
        if (body) expect(screen.getTextContent()).toContain(body);
        await screen.unmount();
    });

    it('names an Inbox Task ask only when the existing inventory can open its exact Task', async () => {
        listRuns.mockResolvedValue(page([]));
        const { PLUGIN_MANIFEST } = await import('@happier-dev/plugins-triage/manifest');
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const { serverId } = lifetime.scope;
        const taskTitle = 'Order the fence';
        const reads: (string | null)[] = [];
        readInboxTasks = selection => {
            reads.push(selection);
            return Response.json({ tasks: [TaskResourceV1Schema.parse({ taskId: 'fence', ownerAccountId: 'colleague', access: 'view',
                version: 1, encryptionMode: 'plain', encryptedDataKey: null,
                content: { t: 'plain', v: { id: 'fence', title: taskTitle, done: false, createdAt: 1, updatedAt: 1 } } })] });
        };
        function notice(id: string, ownerAccountId: string) {
            const fixture = createAccountNoticeArtifactFixture({ id, header: { title: 'task_ask', type: 'decision', page: undefined,
                source: { kind: 'host', topic: 'task_ask', event: 'asked', actorAccountId: 'colleague', actorName: 'Nora',
                    task: { ownerAccountId, taskId: 'fence' } } } });
            const { page: _page, ...header } = fixture.header;
            return { ...fixture, header, rawHeader: header };
        }
        const readable = notice('ask-readable', 'colleague');
        const unavailable = notice('ask-unavailable', 'another-owner');
        seedArtifacts({ [readable.id]: readable, [unavailable.id]: unavailable });
        const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, installedPackagesById: { [PLUGIN_MANIFEST.id]: {
            id: PLUGIN_MANIFEST.id, displayName: 'Triage', enabled: true, occurrenceId: 'triage-inbox-custody',
            source: { kind: 'local', locator: '/triage/inbox' } } } };
        const value: AppShellPluginUiProjectionValue = { pluginUiProjection: projection, pluginBrowserProjection: null,
            phase: 'current', interactionEnabled: true, machineId: null, serverId, platform: 'web', accountLifetime: lifetime,
            reloadConnectedAccountProjection: () => {}, clientExecutableActivation: { status: 'ready' }, reloadClientExecutables: () => {} };
        const screen = await renderScreen(<AppShellPluginUiProjectionValueProvider value={value}><InboxModelProvider>
            <Probe /><MountedInboxContent view="needs_you" />
        </InboxModelProvider></AppShellPluginUiProjectionValueProvider>);
        const rowText = (id: string) => {
            const item = model?.items.find(entry => entry.focus.id === id);
            const row = item && screen.findByTestId(`inbox.item.${item.key}`);
            return row ? screen.getTextContent(row) : '';
        };
        try {
            const generic = t('sessionWork.cameBack.person.noticeAsked', { name: 'Nora' });
            await vi.waitFor(() => {
                expect(rowText(readable.id)).toContain(generic);
                expect(rowText(unavailable.id)).toContain(generic);
                expect(reads).toEqual([null, null]);
                expect(rowText(readable.id)).toContain(taskTitle);
            });
            expect(rowText(unavailable.id)).not.toContain(taskTitle);
        } finally { await screen.unmount(); }
    });

    it('names a Task’s comments after the Task and keeps that Task open once reading them took their row away', async () => {
        listRuns.mockResolvedValue(page([]));
        enableDiscussionReads();
        const { InboxItemDetail } = await import('@/components/inbox/detail/InboxItemDetail');
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { registerWorkspaceRouteContext } = await import('@/components/appShell/workspace/workspaceRouteContext');
        const { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } = await import('@happier-dev/protocol/tasks/entryRefV1');
        const { defaultDiscussionTaskTitleV1 } = await import('@happier-dev/protocol/actions/discussionActionFamily');
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const { serverId } = lifetime.scope;
        // Without its Task the pane falls back to the bare conversation's page, empty here.
        registerWorkspaceRouteContext(async () => ({ WorkspaceRouteBody: () => null }));
        readInboxTasks = () => Response.json({ tasks: [TaskResourceV1Schema.parse({ taskId: 'fence', ownerAccountId: 'colleague', access: 'view',
            version: 1, encryptionMode: 'plain', encryptedDataKey: null,
            content: { t: 'plain', v: { id: 'fence', title: 'Order the fence', done: false, createdAt: 1, updatedAt: 1 } } })] });
        const entry = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('fence', 'colleague') };
        const latestMessage = { id: 'sizes', localId: null, seq: 1, authorAccountId: 'colleague', accountActor: null, producerV1: null, createdAt: 1 };
        const message = DiscussionMessageV1Schema.parse({ ...latestMessage, discussionId: 'fence-comments', mentionedAccountIds: [],
            content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Sticks of two metres' }] } } });
        let lastReadSeq = 0;
        const summary = () => DiscussionSummaryV1Schema.parse({ id: 'fence-comments', ownerAccountId: 'colleague', encryptionMode: 'plain',
            anchor: { kind: 'task', entry }, access: 'comment', keyReadiness: true, dataEncryptionKey: null, creationLocalId: null,
            titleContent: { t: 'plain', v: { v: 1, title: defaultDiscussionTaskTitleV1(entry) } }, latestMessage, messageSeq: 1, lastReadSeq,
            unreadCount: 1 - lastReadSeq, unreadMentionCount: 0, recentAuthorAccountIds: ['colleague'], archivedAt: null,
            capabilities: { postMessages: true, rename: false, archive: false, restore: false, askAgent: false, sendToSession: false,
                manageAccess: false, leave: false } });
        discussionBoundary.request.mockImplementation(async (requestPath: string) => {
            const path = new URL(requestPath, 'https://home.invalid').pathname;
            if (path === '/v1/discussions/attention') return Response.json({ nextCursor: null, incomplete: false, discussions: lastReadSeq === 0
                ? [{ discussion: summary(), occurrences: [{ message, type: 'update' }] }] : [] });
            if (path === '/v1/discussions/fence-comments') return Response.json({ discussion: summary() });
            if (path === '/v1/discussions/fence-comments/messages') return Response.json({ messages: [message], hasMoreOlder: false, messageSeq: 1 });
            if (path === '/v1/discussions/fence-comments/read') {
                lastReadSeq = 1;
                return Response.json(DiscussionReadResponseV1Schema.parse({ discussionId: 'fence-comments', lastReadSeq, didChange: true }));
            }
            return null;
        });
        const value: AppShellPluginUiProjectionValue = { pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null,
            phase: 'current', interactionEnabled: true, machineId: null, serverId, platform: 'web', accountLifetime: lifetime,
            reloadConnectedAccountProjection: () => {}, clientExecutableActivation: { status: 'ready' }, reloadClientExecutables: () => {} };
        const row = () => model?.items.find(item => item.source.kind === 'discussion');
        let opened: InboxItemFocus | null = null;
        function OpenedFromItsRow() {
            const { items } = useInboxModel();
            opened ??= items.find(item => item.source.kind === 'discussion')?.focus ?? null;
            return opened ? <InboxItemDetail focus={opened} onClose={() => {}} /> : null;
        }
        const screen = await renderScreen(<AppPaneProvider><AppShellPluginUiProjectionValueProvider value={value}><InboxModelProvider><Probe />
            <OpenedFromItsRow /></InboxModelProvider></AppShellPluginUiProjectionValueProvider></AppPaneProvider>);
        try {
            // The Tasks page isn't installed here, so its fallback stands for the Task's page.
            const onTask = () => screen.findByTestId('plugin-app-page-unavailable') !== null;
            await vi.waitFor(() => expect(onTask()).toBe(true));
            const title = await vi.waitFor(() => { expect(row()?.title).toBe('Order the fence'); return row()?.title; }).catch(() => row()?.title);
            await act(async () => { await model!.markItemOpened(row()!); });
            await vi.waitFor(() => expect(row()).toBeUndefined());
            expect({ title, staysOnTask: onTask() }).toEqual({ title: 'Order the fence', staysOnTask: true });
        } finally { await screen.unmount(); }
    });

    it('keeps the page a notice opened after its cause withdraws the notice, and says nothing of one that never showed', async () => {
        const { InboxItemDetail } = await import('@/components/inbox/detail/InboxItemDetail');
        const artifact = createAccountNoticeArtifactFixture();
        const other = createAccountNoticeArtifactFixture({ id: 'notice-other' });
        seedArtifacts({ [artifact.id]: artifact, [other.id]: other });
        const focus = (id: string): InboxItemFocus => ({ kind: 'notice', id, serverId: appliedSnapshot().serverId });
        const detail = (id: string) => <InboxModelProvider><InboxItemDetail focus={focus(id)} onClose={() => {}} /></InboxModelProvider>;
        const screen = await renderScreen(detail(artifact.id));
        // The fixture's plugin page isn't installed here, so its fallback stands for the page.
        const page = 'plugin-app-page-unavailable';
        await vi.waitFor(() => expect(screen.findByTestId(page)).not.toBeNull());
        await act(async () => storage.getState().deleteArtifact(artifact.id));
        await vi.waitFor(() => expect(model === null || !model.accountNotices.some(entry => entry.artifact.id === artifact.id)).toBe(true));
        expect(screen.findByTestId(page)).not.toBeNull();
        expect(screen.findByTestId('inbox.detail.open')).not.toBeNull();
        await screen.update(detail('notice-gone'));
        expect(screen.findByTestId(page)).toBeNull();
        expect(screen.getTextContent()).toContain(t('common.unavailable'));
        await screen.unmount();
    });

    it('retains a resolved notice’s detail and offers Next item through the Inbox route owner', async () => {
        const { InboxItemDetail } = await import('@/components/inbox/detail/InboxItemDetail');
        const { router } = await import('expo-router');
        const serverId = appliedSnapshot().serverId;
        function notice(id: string, resolved = false) {
            const fixture = createAccountNoticeArtifactFixture({ id, header: { type: 'decision', page: undefined, body: 'Last known detail', resolved } });
            const header = { ...fixture.header! };
            delete header.page;
            return { ...fixture, header, rawHeader: header };
        }
        const open = notice('notice-first');
        const next = notice('notice-next');
        seedArtifacts({ [open.id]: open, [next.id]: next });
        const focus: InboxItemFocus = { kind: 'notice', id: open.id, serverId };
        const screen = await renderScreen(<InboxModelProvider><InboxItemDetail focus={focus} onClose={() => {}} /></InboxModelProvider>);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Last known detail'));
        expect(screen.findByTestId('inbox.detail.resolved')).toBeNull();
        const resolved = notice(open.id, true);
        await act(async () => seedArtifacts({ [resolved.id]: resolved, [next.id]: next }));
        await vi.waitFor(() => expect(screen.findByTestId('inbox.detail.resolved')).not.toBeNull());
        expect(screen.getTextContent()).toContain('Last known detail');
        vi.mocked(router.replace).mockClear();
        await screen.pressByTestIdAsync('inbox.detail.next');
        expect(router.replace).toHaveBeenCalledWith(createInboxItemRoute({ kind: 'notice', id: next.id, serverId }, 'needs_you'));
        await screen.unmount();
    });

    it('uses an owned notice disposition and follows the canonical scope through retirement and renewal', async () => {
        const serverId = appliedSnapshot().serverId;
        const artifact = createAccountNoticeArtifactFixture({ header: { type: 'decision' } });
        const header = readAccountNoticeArtifactHeader(artifact, 'account-a')!;
        const focus: InboxItemFocus = { kind: 'notice', id: artifact.id, serverId };
        const input: Parameters<typeof useInboxItemResolved>[1] = { sessionCandidates: [], accountNotices: [{ artifact, header }], isDataReady: true };
        type Props = { focus: InboxItemFocus | null; input: typeof input };
        const initialProps: Props = { focus: null, input };
        const hook = await renderHook((props: Props) => useInboxItemResolved(props.focus, props.input), { initialProps });
        expect(hook.getCurrent()).toBe(false);
        expect(await hook.rerender({ focus, input })).toBe(false);
        expect(await hook.rerender({ focus, input: { ...input, accountNotices: [] } })).toBe(false);
        const dismissed = createAccountNoticeArtifactFixture({ header: { type: 'decision', status: 'dismissed' } });
        const settled = { ...input, accountNotices: [{ artifact: dismissed, header: readAccountNoticeArtifactHeader(dismissed, 'account-a')! }] };
        expect(await hook.rerender({ focus, input: settled })).toBe(true);
        expect(await hook.rerender({ focus: { ...focus, serverId: 'other-home' }, input: settled })).toBe(false);
        expect(await hook.rerender({ focus, input: settled })).toBe(true);
        const unavailable = { ...settled, isDataReady: false };
        expect(await hook.rerender({ focus, input: unavailable })).toBe(false);
        await act(async () => (await import('@/sync/domains/scope/activeServerAccountScope')).retireActiveServerAccountScopeLifetime());
        expect(hook.getCurrent()).toBe(false);
        expect(await hook.rerender({ focus, input: settled })).toBe(true);
        await act(async () => storage.setState({ profileScope: null }));
        expect(hook.getCurrent()).toBe(false);
    });

    it.each(['settle', 'archive'] as const)('triages a highlighted notice with %s through its existing dismissal owner', async verb => {
        listRuns.mockResolvedValue(page([]));
        const artifact = createAccountNoticeArtifactFixture();
        seedArtifacts({ [artifact.id]: artifact });
        const screen = await renderModel();
        try {
            const row = model!.items.find(item => item.source.id === artifact.id)!;
            const actions = createInboxItemTriageActions(row, model!);
            expect(actions['read.toggle']).toBeUndefined();
            const action = actions[verb];
            expect(action).toBeTypeOf('function');
            await act(async () => { expect(await action!(row)).toBe(true); });
            expect(readAccountNoticeArtifactHeader(storage.getState().artifacts[artifact.id]!, 'account-a'))
                .toMatchObject({ status: 'dismissed' });
            expect(model!.items.find(item => item.source.id === artifact.id)).toBeUndefined();
        } finally { await screen.unmount(); }
    });

    it('snoozes a highlighted notice from Later and preserves cancellation', async () => {
        const { HappierRadioChoiceList } = await import('@happier-dev/plugin-ui/presentation');
        listRuns.mockResolvedValue(page([]));
        const artifact = createAccountNoticeArtifactFixture({ header: { type: 'decision' } });
        seedArtifacts({ [artifact.id]: artifact });
        const screen = await renderModel(<ModalProvider />);
        const show = vi.spyOn(Modal, 'show');
        try {
            const row = model!.items.find(item => item.source.id === artifact.id)!;
            const action = createInboxItemTriageActions(row, model!).snooze;
            expect(action).toBeTypeOf('function');
            let pending!: Promise<boolean>;
            await act(async () => { pending = action!(row); });
            await act(async () => {
                const shown = show.mock.calls.at(-1)?.[0] as { onRequestClose?: () => void };
                shown.onRequestClose?.();
                Modal.hide(show.mock.results.at(-1)?.value);
            });
            await expect(pending).resolves.toBe(false);
            expect(model!.items.find(item => item.source.id === artifact.id)?.remindAt).toBeUndefined();
            await act(async () => { pending = action!(row); });
            const choices = screen.findAllByType(HappierRadioChoiceList).filter(node => node.props.testIDPrefix === 'later-choices').at(-1)!;
            await act(async () => { await choices.props.onChange(choices.props.options[0].id); });
            await expect(pending).resolves.toBe(true);
            await vi.waitFor(() => expect(model!.items.find(item => item.source.id === artifact.id)).toMatchObject({ remindAt: expect.any(Number), view: 'updates' }));
        } finally { show.mockRestore(); await screen.unmount(); }
    });

    it('needs a person for a number crossing until read or dismissed and files other Notify me notices under Updates', async () => {
        listRuns.mockResolvedValue(page([]));
        const fixture = createAccountNoticeArtifactFixture();
        const notice = (id: string, type: 'blocked' | 'update', title: string) => {
            const content = { v: 1, source: { kind: 'host', topic: 'notify_me', actionRequestId: id }, type, resolved: false };
            const header = { ...content, kind: 'account_notice.v1', title, status: 'open' } as const;
            return { ...fixture, id, header, rawHeader: header, title, body: JSON.stringify(content) };
        };
        const crossing = notice('crossing', 'blocked', 'Orders crossed your limit');
        const otherCrossing = notice('other-crossing', 'blocked', 'Visits crossed your limit');
        const recovery = notice('recovery', 'update', 'Orders are back to normal');
        const ordinary = notice('ordinary', 'update', 'Build finished');
        seedArtifacts({ crossing, 'other-crossing': otherCrossing, recovery, ordinary });
        let selectCrossing!: (focus: InboxItemFocus) => void;
        function NoticeSelection() {
            const inbox = useInboxModel();
            const [focus, select] = React.useState<InboxItemFocus | null>(null);
            selectCrossing = select;
            useInboxItemNavigation({ items: inbox.items, view: 'needs_you', focus, enabled: true, select,
                close() {}, open() {}, markOpened: inbox.markItemOpened });
            return null;
        }
        const screen = await renderModel(<KeyboardShortcutProvider handlers={{}}><NoticeSelection /></KeyboardShortcutProvider>);
        try {
            const row = (id: string) => model!.items.find(item => item.source.id === id);
            expect(row(crossing.id)).toMatchObject({ read: false, view: 'needs_you' });
            expect(row(otherCrossing.id)).toMatchObject({ read: false, view: 'needs_you' });
            expect(row(recovery.id)).toMatchObject({ read: false, view: 'updates' });
            expect(row(ordinary.id)).toMatchObject({ read: false, view: 'updates' });

            expect(countInboxNeedsYou(model!)).toBe(2);

            await act(async () => { selectCrossing(row(crossing.id)!.focus); });
            await vi.waitFor(() => expect(row(crossing.id)).toMatchObject({ read: true, view: 'updates' }));
            expect(countInboxNeedsYou(model!)).toBe(1);
            expect(decodePlainArtifactStoredContent(artifactStore.read(crossing.id)!.header))
                .toMatchObject({ type: 'blocked', status: 'open', readAt: expect.any(Number) });

            const entry = model!.accountNotices.find(item => item.artifact.id === otherCrossing.id)!;
            await act(async () => { await model!.dismissAccountNotice(entry); });
            expect(row(otherCrossing.id)).toBeUndefined();
            expect(countInboxNeedsYou(model!)).toBe(0);
        } finally {
            await screen.unmount();
        }
    });

    it.each([['read', 'host'], ['dismiss', 'host'], ['read', 'plugin'], ['dismiss', 'plugin']] as const)(
        'settles recovered health on %s for %s in both stored header and body', async (intent, source) => {
        listRuns.mockResolvedValue(page([]));
        const artifact = source === 'host'
            ? createServiceHealthNoticeArtifactFixture(appliedSnapshot().serverId, { header: { healthPhase: 'recovered' } })
            : createAccountNoticeArtifactFixture({ header: { healthPhase: 'recovered' } });
        seedArtifacts({ [artifact.id]: artifact });
        const screen = await renderModel();
        try {
            const row = model!.items.find(item => item.source.id === artifact.id)!;
            expect(row).toMatchObject({ read: false, view: 'updates' });
            await act(async () => {
                if (intent === 'read') await model!.markItemOpened(row);
                else await model!.dismissAccountNotice(model!.accountNotices[0]!);
            });
            const saved = storage.getState().artifacts[artifact.id]!;
            const header = readAccountNoticeArtifactHeader(saved, 'account-a');
            expect(header).toMatchObject({ healthPhase: 'recovered', resolved: true,
                status: intent === 'dismiss' ? 'dismissed' : 'open' });
            expect(JSON.parse(artifactStore.readPlainBody(artifact.id)!)).toMatchObject({
                healthPhase: 'recovered', resolved: true,
            });
            expect(model!.items.find(item => item.source.id === artifact.id)).toBeUndefined();
        } finally { await screen.unmount(); }
    });

    it.each([['read', 'host'], ['dismiss', 'host'], ['read', 'plugin'], ['dismiss', 'plugin'],
        ['read', 'legacy'], ['dismiss', 'legacy']] as const)('keeps an active %s notice unresolved for %s', async (intent, source) => {
        listRuns.mockResolvedValue(page([]));
        const phase = source === 'legacy' ? {} : { healthPhase: 'open' as const };
        const artifact = source === 'host' ? createServiceHealthNoticeArtifactFixture(appliedSnapshot().serverId)
            : createAccountNoticeArtifactFixture({ header: phase });
        seedArtifacts({ [artifact.id]: artifact });
        const screen = await renderModel();
        try {
            const row = model!.items.find(item => item.source.id === artifact.id)!;
            await act(async () => {
                if (intent === 'read') await model!.markItemOpened(row);
                else await model!.dismissAccountNotice(model!.accountNotices[0]!);
            });
            const saved = storage.getState().artifacts[artifact.id]!;
            expect(readAccountNoticeArtifactHeader(saved, 'account-a')).toMatchObject({ ...phase, resolved: false });
            expect(JSON.parse(artifactStore.readPlainBody(artifact.id)!)).toMatchObject({ ...phase, resolved: false });
            if (intent === 'read') expect(model!.items.find(item => item.source.id === artifact.id)).toMatchObject({ read: true });
        } finally { await screen.unmount(); }
    });

    it('moves a mounted recipient notice back to Needs you at its reminder deadline without a publication', async () => {
        listRuns.mockResolvedValue(page([]));
        const now = Date.now();
        const artifact = createAccountNoticeArtifactFixture({ header: { type: 'decision', remindAt: now + 1_000 } });
        seedArtifacts({ [artifact.id]: artifact });
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(now);
        const screen = await renderModel();
        try {
            expect(model!.items.find(item => item.focus.id === artifact.id)).toMatchObject({ view: 'updates' });
            const retained = model!.accountNotices;
            await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
            expect(model!.items.find(item => item.focus.id === artifact.id)).toMatchObject({ view: 'needs_you' });
            expect(model!.accountNotices).toBe(retained);
        } finally { await screen.unmount(); vi.useRealTimers(); }
    });

    it.each([false, true])('requests only displayed Review requester names (other requester: %s)', async includeOther => {
        listRuns.mockResolvedValue(page([]));
        const self = 'account-a';
        const other = 'd71dfd69-e2d9-4f92-8453-d4fd74f8f2b1';
        const notices = (includeOther ? [self, other] : [self]).map((accountId, index) =>
            createAccountNoticeArtifactFixture({ id: `review-notice-${index}`, header: {
                type: 'decision', reviewAttention: { requestedVerdict: true, subjectKind: 'comparison',
                    requestedBy: { actorKind: 'person', accountId } },
            } }));
        const requests: (readonly { kind: string; accountId?: string }[])[] = [];
        reviewReadBoundary.request.mockImplementation(async (path: string, init?: RequestInit) => {
            if (path !== '/v1/session-access/principals/resolve') throw new Error(`Unexpected Review HTTP read ${path}`);
            const body = ResolveSessionAccessPrincipalsRequestV1Schema.parse(JSON.parse(String(init?.body)));
            requests.push(body.subjects.map(subject => subject.kind === 'account' ? subject : { kind: subject.kind }));
            return Response.json({ v: 1, principals: body.subjects.some(subject =>
                subject.kind === 'account' && subject.accountId === other) ? [{ kind: 'account', accountId: other,
                name: 'Morgan Lee', firstName: null, lastName: null, username: null, avatarUrl: null }] : [] });
        });
        seedArtifacts(Object.fromEntries(notices.map(notice => [notice.id, notice])));
        const screen = await renderModel(<MountedInboxContent />);
        try {
            const row = () => model!.items.find(item => item.focus.id === notices[0]!.id);
            await vi.waitFor(() => expect(row()?.sourceLabel).toContain(t('reviewWalkthrough.detail.requestedFromYou')));
            expect(row()?.sourceLabel).not.toContain(t('detailPages.approval.contextTitle'));
            if (includeOther) {
                await vi.waitFor(() => expect(model!.items.find(item => item.focus.id === notices[1]!.id)?.sourceLabel)
                    .toContain('Requested by Morgan Lee'));
            }
            console.info('[review-inbox-principal-cost]', { includeOther, requests });
            expect(requests).toEqual(includeOther ? [[{ kind: 'account', accountId: other }]] : []);
        } finally { await screen.unmount(); }
    });

    it('snoozes Review attention through reload and wake while Session Later and recipient isolation survive a typed unavailable Review', async () => {
        listRuns.mockResolvedValue(page([]));
        const review = { reviewId: 'review-later', subjectKind: 'comparison', projectSourceId: null,
            workflowId: null, sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 2,
            startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 1, needsDecision: 0 } };
        const needsYou = { reviewId: review.reviewId, roundOrdinal: 2, reason: 'review_needs_you', needsYou: true,
            requestedVerdict: true, pendingDecisions: false, canSubmitVerdict: true };
        const requestedBy = { actorKind: 'person', accountId: 'd71dfd69-e2d9-4f92-8453-d4fd74f8f2b1' } as const;
        let reviewAvailable = true;
        reviewReadBoundary.request.mockImplementation(async (path: string) => {
            if (path === '/v1/session-access/principals/resolve') return Response.json({
                v: 1, principals: [{ kind: 'account', accountId: requestedBy.accountId, name: 'Morgan Lee',
                    firstName: null, lastName: null, username: null, avatarUrl: null }],
            });
            if (path === '/v1/reviews/list') return Response.json({ items: [{ ...review, needsYou }], cursor: null });
            if (path === '/v1/reviews/get') return reviewAvailable
                ? Response.json({ review, human: { reviewId: review.reviewId, roundOrdinal: 2, requests: [], verdicts: [], needsYou } })
                : Response.json({ error: 'review_not_found' }, { status: 404 });
            throw new Error(`Unexpected Review HTTP read ${path}`);
        });
        artifactStore.replaceStoredRow({ id: review.reviewId, ownerAccountId: 'account-a', access: 'owner',
            publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 2,
            header: encodePlainArtifactStoredContent({ kind: 'review.v1', v: 1, reviewId: review.reviewId,
                title: 'Review from its source', requestedBy }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, rounds: [] }) }) });
        const instance = { v: 1, instance: { source: REVIEW_TRIAGE_SOURCE_V1,
            sourceInstanceId: 'f2494c84-85b6-4c0c-a99a-9a36765ed07e' },
            binding: { purpose: 'reviews', source: 'accountData' }, localInstanceKey: 'reviews',
            configuration: { v: 1, token: 'happier-reviews-v1' } };
        const executeHostAction = createFrontDoorActionExecute();
        const source = await createPluginTestkit({ manifest: TRIAGE_PLUGIN.manifest, module: TRIAGE_PLUGIN,
            services: { actions: {
                // The plugin host facade retains its canonical typed failure projection; only HTTP facts are substituted.
                execute: async (actionId: ActionId, input: unknown, options?: { signal?: AbortSignal }) => {
                    const result = await executeHostAction(actionId, input, { surface: 'ui', signal: options?.signal });
                    if (!result.ok) throw createPluginSurfaceActionFailureError(projectPluginActionFailure({
                        code: result.errorCode, message: result.error, failureCause: result.failureCause,
                        requestId: result.requestId, effectAttempted: result.effectAttempted,
                    }));
                    return result.result;
                },
            } as unknown as import('@happier-dev/plugin-sdk').PluginServices['actions'] } });
        let attention: ReturnType<typeof TriageReadAttentionResultV1Schema.parse>;
        try {
            attention = TriageReadAttentionResultV1Schema.parse(await source.invokeAction('internal/reviews/read-attention-v1', {
                v: 1, instance,
            }));
            const selected = { v: 1, instance, localRef: { kindId: 'review', collisionScope: 'reviews', entryId: review.reviewId } };
            expect(TriageGetResultV1Schema.parse(await source.invokeAction('internal/reviews/get-v1', selected)))
                .toMatchObject({ kind: 'present', snapshot: { title: 'Review from its source' } });
            reviewAvailable = false;
            await expect(source.invokeAction('internal/reviews/get-v1', selected)).rejects.toMatchObject({ code: 'review_not_found' });
        } finally { await source.dispose(); }
        expect(attention.kind).toBe('page');
        if (attention.kind !== 'page') throw new Error('Expected Review attention');
        const notice = attention.items[0]!;
        expect(notice).toMatchObject({ localRef: { entryId: 'review-later' }, type: 'decision', resolved: false,
            reviewAttention: { requestedVerdict: true, subjectKind: 'comparison', requestedBy } });
        // Notification persistence is the process boundary. Keep the real source's output and route.
        const artifact = createAccountNoticeArtifactFixture({ header: { title: notice.title, type: notice.type,
            resolved: notice.resolved, reviewAttention: notice.reviewAttention,
            source: { kind: 'plugin', pluginId: REVIEW_TRIAGE_SOURCE_V1.pluginId, itemId: 'review-later-notice' },
            page: { pageId: TRIAGE_APP_PAGE_LOCAL_ID_V1, subPath: reviewTriageRouteV1(notice.localRef.entryId) },
        } });
        const other = createAccountNoticeArtifactFixture({ id: 'other-recipient', ownerAccountId: 'account-b', header: { type: 'decision' } });
        seedArtifacts({ [artifact.id]: artifact, [other.id]: other });
        const otherStored = structuredClone(artifactStore.read(other.id));
        const serverId = appliedSnapshot().serverId;
        const session = createSessionFixture({ id: 'session-later', serverId, active: false });
        storage.setState({ sessions: { [session.id]: session },
            sessionListRowsByServerId: { [serverId]: { [session.id]: createSessionListRenderableSessionFixture(session) } },
            ordinarySessionListMembershipByServerId: { [serverId]: [session.id] } });
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        let screen = await renderModel(<MountedInboxContent />);
        const remindAt = Date.now() + 3_600_000;
        try {
            expect(model!.sessionCandidates.some(candidate => candidate.sessionId === session.id)).toBe(true);
            await act(async () => { await model!.setReminder(session, remindAt); });
            expect(storage.getState().sessionOrganizationAttentionStandingsBySessionKey[buildSessionOrganizationSessionKey(serverId, session.id)])
                .toMatchObject({ sessionId: session.id, remindAt });
            expect(model!.workGroups.flatMap(group => group.items)).toEqual(expect.arrayContaining([
                expect.objectContaining({ kind: 'snoozed', session: expect.objectContaining({ id: session.id }), remindAt }),
            ]));
            expect(await readInbox()).toMatchObject({ ok: true, result: { groups: [{ items: [
                { kind: 'snoozed', sessionId: session.id, remindAt },
            ] }] } });
            const row = model!.items.find(item => item.focus.id === artifact.id)!;
            expect(row.sourceLabel).toContain('Requested by Morgan Lee');
            expect(screen.getTextContent()).toContain('Requested by Morgan Lee');
            const reminder = screen.findAllByType(InboxDismissRowMenu)
                .find(node => node.props.testID === `inbox.item.${row.key}.dismiss`)!.props.reminder;
            expect(reminder.entry.header.page).toEqual(artifact.header!.page);
            await act(async () => { await reminder.onSetReminder(remindAt); });
            expect(model!.items.find(item => item.focus.id === artifact.id)).toMatchObject({ view: 'updates', remindAt });
            expect(decodePlainArtifactStoredContent(artifactStore.read(artifact.id)!.header)).toMatchObject({ remindAt });
            expect(decodePlainArtifactStoredContent(artifactStore.read(other.id)!.header)).not.toHaveProperty('remindAt');
            expect(artifactStore.read(other.id)).toEqual(otherStored);
            await act(async () => { await model!.setReminder(session, null); });
            expect(storage.getState().sessionOrganizationAttentionStandingsBySessionKey[buildSessionOrganizationSessionKey(serverId, session.id)])
                .toBeUndefined();
            expect(model!.workGroups.flatMap(group => group.items).filter(item => item.kind === 'snoozed')).toEqual([]);
            expect(model!.sessionCandidates.some(candidate => candidate.sessionId === session.id)).toBe(true);
            const rescheduledAt = remindAt + 3_600_000;
            await act(async () => { await model!.setAccountNoticeReminder(model!.accountNotices[0]!, rescheduledAt); });
            expect(model!.items.find(item => item.focus.id === artifact.id)).toMatchObject({ view: 'updates', remindAt: rescheduledAt });
            expect(decodePlainArtifactStoredContent(artifactStore.read(artifact.id)!.header)).toMatchObject({ remindAt: rescheduledAt });
            await screen.unmount();
            await act(async () => {
                // Drop the admitted in-memory projection, keeping only the Home's stored bytes.
                storage.getState().applyArtifacts([], storage.getState().artifacts, 'inboxOpen');
                const { sync } = await import('@/sync/sync');
                await sync.fetchArtifactsList({ selection: 'inboxOpen' });
            });
            screen = await renderModel(<MountedInboxContent />);
            const reviewItems = () => model!.items.filter(item => item.focus.id === artifact.id);
            expect(reviewItems()).toHaveLength(1);
            expect(reviewItems()[0]).toMatchObject({ key: row.key, view: 'updates', remindAt: rescheduledAt });
            await act(async () => { await vi.advanceTimersByTimeAsync(rescheduledAt - Date.now() - 1); });
            expect(reviewItems()).toHaveLength(1);
            expect(reviewItems()[0]?.view).toBe('updates');
            await act(async () => { await vi.advanceTimersByTimeAsync(1); });
            expect(reviewItems()).toHaveLength(1);
            expect(reviewItems()[0]).toMatchObject({ key: row.key, view: 'needs_you' });
            await act(async () => { await model!.setAccountNoticeReminder(model!.accountNotices[0]!, null); });
            expect(model!.items.find(item => item.focus.id === artifact.id)).toMatchObject({ view: 'needs_you' });
            expect(decodePlainArtifactStoredContent(artifactStore.read(artifact.id)!.header)).not.toHaveProperty('remindAt');
            expect(artifactStore.read(other.id)).toEqual(otherStored);
        } finally { await screen.unmount(); vi.useRealTimers(); }
    });

    it.each(['forbidden', 'changed unread', 'changed read', 'changed during write'] as const)(
        'preserves the current row and presents only a real notice read failure (%s)', async (outcome) => {
        listRuns.mockResolvedValue(page([]));
        const artifact = createAccountNoticeArtifactFixture();
        seedArtifacts({ [artifact.id]: artifact });
        const screen = await renderModel(<ModalProvider />);
        const alert = vi.spyOn(Modal, 'alert');
        const updated = createAccountNoticeArtifactFixture({
            id: artifact.id,
            headerVersion: artifact.headerVersion + 1,
            header: { title: 'Updated notice', ...(outcome === 'changed read' || outcome === 'changed during write' ? { readAt: Date.now() } : {}) },
        });
        if (outcome === 'forbidden') noticeReadRefusalId = artifact.id;
        try {
            const row = model!.items.find(item => item.source.id === artifact.id)!;
            expect(row.read).toBe(false);
            const publishUpdate = () => artifactStore.replaceStoredRow(createPlainArtifactHttpFixture(updated, 'account-a'));
            if (outcome === 'changed during write') artifactStore.beforeNextUpdate(async () => { publishUpdate(); });
            else if (outcome !== 'forbidden') publishUpdate();
            await act(async () => model!.markItemOpened(row));
            expect(model!.items.find(item => item.source.id === artifact.id)?.read).toBe(outcome === 'changed read' || outcome === 'changed during write');
            if (outcome === 'forbidden') {
                const details = alert.mock.calls.at(-1)?.[2]?.find(button => button.text === t('approvals.technicalDetails'));
                expect(details).toBeDefined();
                details!.onPress?.();
                expect(alert.mock.calls.at(-1)?.[1]).toContain('artifact_access_forbidden');
            } else {
                expect(alert).not.toHaveBeenCalled();
                expect(storage.getState().artifacts[artifact.id]?.headerVersion).toBe(updated.headerVersion);
            }
        } finally { alert.mockRestore(); await screen.unmount(); }
    });

    it('does not settle a reopened failure from a stale recovered row', async () => {
        listRuns.mockResolvedValue(page([]));
        const artifact = createServiceHealthNoticeArtifactFixture(appliedSnapshot().serverId,
            { header: { healthPhase: 'recovered' } });
        seedArtifacts({ [artifact.id]: artifact });
        const screen = await renderModel();
        try {
            const stale = model!.accountNotices[0]!;
            const reopened = createServiceHealthNoticeArtifactFixture(appliedSnapshot().serverId,
                { headerVersion: artifact.headerVersion + 1, bodyVersion: artifact.bodyVersion! + 1 });
            artifactStore.replaceStoredRow(createPlainArtifactHttpFixture(reopened, 'account-a'));
            await expect(model!.dismissAccountNotice(stale)).rejects.toMatchObject({
                ok: false, errorCode: 'usage_notice_changed',
            });
            await expect(model!.setAccountNoticeReminder(stale, Date.now() + 3_600_000)).rejects.toMatchObject({
                ok: false, errorCode: 'usage_notice_changed',
            });
            expect(JSON.parse(artifactStore.readPlainBody(artifact.id)!)).toMatchObject({ healthPhase: 'open', resolved: false });
            expect(artifactStore.read(artifact.id)).toMatchObject({ headerVersion: reopened.headerVersion, bodyVersion: reopened.bodyVersion });
        } finally { await screen.unmount(); }
    });

    it('uses the selected retained workflow row after it leaves attention, never a missing row', async () => {
        const serverId = appliedSnapshot().serverId;
        const summary = createWorkflowRunSummaryFixture({ id: 'selected-run', state: 'waiting_for_review',
            attentionRequired: true, invocationAttentionRequired: true });
        storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(summary, null)]);
        const focus: InboxItemFocus = { kind: 'workflow_run', id: summary.id, serverId };
        const hook = await renderHook(() => useInboxItemResolved(focus,
            { sessionCandidates: [], accountNotices: [], isDataReady: true }));
        expect(hook.getCurrent()).toBe(false);
        await act(async () => storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary({ ...summary, revision: summary.revision + 1,
            state: 'running', attentionRequired: false, invocationAttentionRequired: false }, null)]));
        expect(hook.getCurrent()).toBe(true);
        await act(async () => storage.getState().removeWorkflowRun(summary.id));
        expect(hook.getCurrent()).toBe(false);
    });

    it('uses the Session Activity owner after an answer and keeps missing or unreadable Sessions unknown', async () => {
        const serverId = appliedSnapshot().serverId;
        const viewer = createSessionViewerFixture({ relevance: { relevant: true, reasons: ['followed_by_me'] },
            attention: { needsAttention: true, presentation: 'full', primary: 'user_action_required', reasons: ['user_action_required'] } });
        const session = createSessionFixture({ id: 'selected-session', serverId, viewer, active: true,
            pendingUserActionRequestCount: 1, pendingRequestObservedAt: Date.now() });
        const focus: InboxItemFocus = { kind: 'session', id: session.id, serverId };
        const input: Parameters<typeof useInboxItemResolved>[1] = { sessionCandidates: [buildSessionActivityAttention({ session })], accountNotices: [], isDataReady: true };
        const hook = await renderHook((value: typeof input) => useInboxItemResolved(focus, value), { initialProps: input });
        expect(hook.getCurrent()).toBe(false);
        expect(await hook.rerender({ ...input, sessionCandidates: [] })).toBe(false);
        const answered = { ...session, pendingUserActionRequestCount: 0,
            viewer: createSessionViewerFixture({ relevance: viewer.relevance }) };
        expect(await hook.rerender({ ...input, sessionCandidates: [buildSessionActivityAttention({ session: answered })] })).toBe(true);
        const locked = createSessionFixture({ ...answered, encryptionMode: 'e2ee', encryptedContentAvailability: 'encrypted_content_unavailable' });
        expect(await hook.rerender({ ...input, sessionCandidates: [buildSessionActivityAttention({ session: locked })] })).toBe(false);
    });

    it('uses the Activity sources exact-Home scope for an answered Session on a non-active Home', async () => {
        const serverId = 'other-home';
        const session = createSessionFixture({ id: 'other-home-session', serverId,
            viewer: createSessionViewerFixture({ relevance: { relevant: true, reasons: ['followed_by_me'] } }) });
        const focus: InboxItemFocus = { kind: 'session', id: session.id, serverId };
        const input = { sessionCandidates: [buildSessionActivityAttention({ session })], accountNotices: [], isDataReady: true,
            sessionScopes: new Map([[serverId, { serverId, accountId: 'other-home-account' }]]) };
        const hook = await renderHook((value: typeof input) => useInboxItemResolved(focus, value), { initialProps: input });
        expect(hook.getCurrent()).toBe(true);
        expect(await hook.rerender({ ...input, sessionScopes: new Map() })).toBe(false);
    });

    it('lists and groups header-only Asks from header facts without reading any approval body', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const origin = { v: 1, authority: 'present_user', surface: 'ui', caller: { kind: 'host' },
            serverId, accountId: 'account-a', machineId: 'controller-a', target: { kind: 'machine', machineId: 'controller-a' },
            actionId: 'machines.managed.delete', requestId: 'delete-request' } as const;
        const deleteArgs = { homeId: serverId, managedId: 'managed-a', when: 'now', expectedRevision: 3,
            intent: 'delete', reviewedDependencies: true };
        const deleteRequest = ApprovalRequestV2Schema.parse({
            v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'cli' }, requestedSurface: 'ui',
            actionId: 'machines.managed.delete',
            actionArgs: deleteArgs,
            summary: 'Delete managed machine', executionOriginV1: origin,
        });
        // An Automation Run's Ask groups under its Automation; the origin travels in the header.
        const automationRequest = ApprovalRequestV2Schema.parse({ ...deleteRequest, summary: 'Delete for automation',
            actionArgs: { ...deleteArgs, managedId: 'managed-b' },
            executionOriginV1: { ...origin, authority: 'account_automation', requestId: 'automation-request', runId: 'automation-run-1',
                caller: { kind: 'automationRun', runId: 'automation-run-1', automationId: 'automation-1', cause: { kind: 'manual', invokedAt: 1 } } } });
        const row = (id: string, request: typeof deleteRequest, at: number): DecryptedArtifact => {
            const header = buildApprovalRequestArtifactHeaderV1(request);
            return { id, isDecrypted: true, title: request.summary, header, body: undefined, headerVersion: 1, seq: at, createdAt: at, updatedAt: at };
        };
        const plain = row('delete-ask', deleteRequest, 1);
        const automation = row('automation-ask', automationRequest, 2);
        seedArtifacts({ [plain.id]: plain, [automation.id]: automation });
        const screen = await renderModel();
        await expect.poll(() => model?.openApprovals.map(artifact => artifact.id).sort()).toEqual(['automation-ask', 'delete-ask']);
        await expect.poll(() => model?.workGroups.map(group => [group.key, group.items.map(item => item.key)])).toEqual([
            [`automation:${serverId}:automation-1`, [`approval:${JSON.stringify([serverId, automation.id])}`]],
            ['other', [`approval:${JSON.stringify([serverId, plain.id])}`]],
        ]);
        expect(model?.items.filter(item => item.source.kind === 'approval')).toHaveLength(2);
        const bodyReads = artifactReadBoundary.request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))
            .filter((input: { projection?: string }) => input.projection !== 'headers');
        expect(bodyReads).toEqual([]);
        await screen.unmount();

        // A mounted approval row reads its own body, through the same exact read owner.
        const requests = new Map([[plain.id, deleteRequest], [automation.id, automationRequest]]);
        artifactReadBoundary.request.mockImplementation(async (_path: string, init?: RequestInit) => {
            const input: unknown = JSON.parse(String(init?.body));
            return createArtifactReadBatchHttpResponse(input, (artifactId: string) => {
                const request = requests.get(artifactId)!;
                const header = buildApprovalRequestArtifactHeaderV1(request);
                return { artifactId, ok: true, recipientCensus: null, artifact: {
                    id: artifactId, kind: deriveArtifactCoarseKindV1(header), ownerAccountId: 'account-a', access: 'owner', encryptionMode: 'plain',
                    publicAudience: 'none', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    header: encodePlainArtifactStoredContent(header),
                    body: encodePlainArtifactStoredContent({ body: JSON.stringify(request) }),
                    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
                } };
            });
        });
        const inboxPage = await renderModel(<MountedInboxContent />);
        await expect.poll(() => artifactReadBoundary.request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))
            .filter((input: { projection?: string }) => input.projection !== 'headers')
            .flatMap((input: { artifactIds: string[] }) => input.artifactIds).sort()).toEqual(['automation-ask', 'delete-ask']);
        await inboxPage.unmount();
    });

    it('names plugin notices from the existing Account-scoped package projection and withdraws unavailable names', async () => {
        listRuns.mockResolvedValue(page([]));
        const notice = createAccountNoticeArtifactFixture({ header: { body: 'Review the change' } });
        seedArtifacts({ [notice.id]: notice });
        const value: AppShellPluginUiProjectionValue = {
            pluginUiProjection: { ...EMPTY_PLUGIN_UI_PROJECTION, installedPackagesById: { 'acme.review': {
                id: 'acme.review', displayName: 'Acme Review', version: '1.0.0', enabled: true,
                source: { kind: 'bundled', locator: '@acme/review' },
            } } }, pluginBrowserProjection: null, phase: 'current', interactionEnabled: true, machineId: null,
            serverId: appliedSnapshot().serverId, platform: 'web', accountLifetime: captureActiveServerAccountScopeLifetime(),
            reloadConnectedAccountProjection: () => {}, clientExecutableActivation: { status: 'ready' }, reloadClientExecutables: () => {},
        };
        const render = (next: AppShellPluginUiProjectionValue) => <AppShellPluginUiProjectionValueProvider value={next}>
            <InboxModelProvider><Probe /></InboxModelProvider>
        </AppShellPluginUiProjectionValueProvider>;
        const screen = await renderScreen(render(value));
        expect(model!.items[0]).toMatchObject({ source: { displayName: 'Acme Review' }, author: null, excerpt: 'Review the change' });
        await screen.update(render({ ...value, accountLifetime: null }));
        expect(model!.items[0]?.source.displayName).toBeNull();
        await screen.unmount();
    });

    it('projects only current Account-owned readable open usage notices without creating Sessions', async () => {
        listRuns.mockResolvedValue(page([]));
        const notice = usageNoticeFixture;
        const owned = createUsageNoticeArtifactFixture();
        const rows: DecryptedArtifact[] = [owned,
            { ...owned, id: 'foreign', ownerAccountId: 'account-b' },
            { ...owned, id: 'shared', ownerAccountId: 'account-b', access: 'view' },
            { ...owned, id: 'published', publicAudience: 'retained' },
            { ...owned, id: 'unknown-audience', publicAudience: 'unknown' },
            createUsageNoticeArtifactFixture({ id: 'dismissed', header: { ...owned.header!, status: 'dismissed' }, body: undefined }),
            createUsageNoticeArtifactFixture({ id: 'invalid', header: { ...owned.header!, notice: { ...notice, evidence: {} } }, body: undefined }),
            createUsageNoticeArtifactFixture({ id: 'body-mismatch', body: JSON.stringify({ v: 1, notice: { ...notice, issueFingerprint: 'other' } }) }),
            createUsageNoticeArtifactFixture({ id: 'header-only', body: undefined }),
            { ...owned, id: 'locked', isDecrypted: false, title: null, header: null,
                rawHeader: null, body: undefined, sessions: undefined, draft: undefined,
                storageMode: 'plain', availability: { kind: 'locked', reason: 'invalid_stored_content' } },
        ];
        seedArtifacts(Object.fromEntries(rows.map(row => [row.id, row])), [{
            id: 'locked', kind: 'other', kindHint: 'usage_notice.v1', ownerAccountId: 'account-a',
            access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
            header: 'unopenable-header', body: encodePlainArtifactStoredContent({ body: null }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            headerVersion: 3, bodyVersion: 2, seq: 1, createdAt: 1_000, updatedAt: 2_000,
        }]);

        await renderModel();

        expect(model).toMatchObject({ openUsageNotices: [{ artifact: owned, header: readAccountNoticeArtifactHeader(owned, 'account-a') }],
            hasPrimaryAttention: true, showCaughtUp: false });
        expect(model?.workGroups).toEqual([]);
        expect(storage.getState().sessions).toEqual({});
        // The admitted owned row remains readable; malformed/locked neighbors disclose incomplete coverage.
        expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'partial', refreshFailed: true,
            usageNoticeIds: ['notice-owned'] } });

        await act(async () => storage.getState().updateArtifact(createUsageNoticeArtifactFixture({ id: 'header-only' })));
        expect(model?.openUsageNotices.map(entry => entry.artifact.id)).toEqual(['notice-owned', 'header-only']);

        await act(async () => { storage.setState({ profileScope: {
            ...storage.getState().profileScope!, accountId: 'account-b',
        } }); });
        expect(model?.openUsageNotices).toEqual([]);
        expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'unavailable' } });
        expect(readAccountNoticeArtifactHeader(rows[1]!, 'account-b')).not.toBeNull();
        expect(await readInbox('account-b')).toMatchObject({ ok: true, result: { status: 'unavailable' } });
    });

    it('reads started and recovered machine notices beside Connected notices through the same private Account artifact owner', async () => {
        listRuns.mockResolvedValue(page([]));
        const notice = { topic: 'resource_limit', kind: 'memory_pressure', phase: 'started', machineId: 'machine', at: 2000, since: 1000,
            workingSessionCount: 2, guardEnabled: false, evidence: { level: 'critical', sustainMs: 60000 } };
        const header = { v: 1, kind: 'usage_notice.v1', title: 'Machine notice', status: 'open', notice };
        const owned = createUsageNoticeArtifactFixture({ id: 'machine-notice', header, rawHeader: header, body: JSON.stringify({ v: 1, notice }) });
        const recovered = { ...notice, phase: 'recovered', at: 3000 };
        const recoveredHeader = { ...header, notice: recovered };
        const recovery = createUsageNoticeArtifactFixture({ id: 'machine-recovered', header: recoveredHeader, rawHeader: recoveredHeader, body: JSON.stringify({ v: 1, notice: recovered }) });
        const connected = createUsageNoticeArtifactFixture();
        seedArtifacts({ [owned.id]: owned, [recovery.id]: recovery, [connected.id]: connected,
            foreign: { ...owned, id: 'foreign', ownerAccountId: 'account-b' },
            shared: { ...owned, id: 'shared', ownerAccountId: 'account-b', access: 'view' },
            mismatch: { ...owned, id: 'mismatch', body: JSON.stringify({ v: 1, notice: recovered }) } });
        await renderModel();
        expect(model?.openUsageNotices.map(entry => entry.artifact.id)).toEqual(['machine-notice', 'machine-recovered', 'notice-owned']);
        expect(model?.openUsageNotices.map(entry => entry.header.notice)).toEqual([notice, recovered, usageNoticeFixture]);
        expect(model?.workGroups).toEqual([]);
        expect(storage.getState().sessions).toEqual({});
        expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'partial', refreshFailed: true,
            usageNoticeIds: ['machine-notice', 'machine-recovered', 'notice-owned'] } });
    });

    it('retries an initially unreadable Work window through the same Action and distinguishes proven empty work', async () => {
        listRuns.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(page([]));
        let workRead: SessionManagedWorkflowRunsState | null = null;
        const projection = projectWork({
            sessionId: 'session-1', reportSessions: [], agentEntries: [], workflowHeadlineRuns: [], managedRuns: [],
            ownTriggerRunIds: new Set(), describeAgentStatus: (entry) => entry.status,
            describeProgress: ({ completed, total }) => `${completed} of ${total}`,
        });
        function WorkProbe() {
            workRead = useSessionManagedWorkflowRuns({ sessionId: 'session-1', serverId: appliedSnapshot().serverId });
            return null;
        }
        function currentRead(): SessionManagedWorkflowRunsState | null { return workRead; }
        await renderScreen(<WorkProbe />);
        await act(async () => {});
        const read = () => resolveWorkReadPresentation({ projection, managedRuns: workRead, transcriptLoaded: true });
        expect(read()).toEqual({ nothingYet: false, holdWorkingPlace: false, managedUnavailable: true });
        await act(async () => { currentRead()?.retry(); });
        expect(read()).toEqual({ nothingYet: true, holdWorkingPlace: false, managedUnavailable: false });
    });

    it('reads event catalogs only while an Inbox view consumes plugin event titles', async () => {
        listRuns.mockResolvedValue(page([]));
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const {
            buildDeferredDaemonProjectionSections, DaemonContributionRegistryProjectionDescribeRequestSchema,
            DaemonContributionRegistryProjectionDescribeResponseSchema,
        } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        const serverId = appliedSnapshot().serverId;
        const machineIds = ['inbox-event-machine-a', 'inbox-event-machine-b'];
        await publishMachineInventoryForTest({ serverId, accountId: 'account-a' }, machineIds.map(id => createMachineFixture({
            id, activeAt: Date.now(), active: true, storageMode: 'plain', daemonStateVersion: 1,
            daemonState: { status: 'running', contributionRegistryProjectionRevision: 0 },
        })));
        const triggerId = AutomationTriggerIdSchema.parse('73dbecb1-6b80-4a7f-8047-7ee6cb1219aa');
        const runs = machineIds.map(id => createAutomationRunFixture({
            id: 'run:' + id, state: 'failed', claimedByMachineId: id, triggerId,
            cause: {
                kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 0,
                occurrenceKey: AutomationOccurrenceKeyV1Schema.parse('0IOh28L_w40UwLLSnTFvsxJ3cCYhzcMw5wtLlTiupfs'), occurredAt: 1,
                evidence: { eventRef: { pluginId: 'happier.database', localId: 'finding-observed' },
                    sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('23024dc0-4df5-4618-88ae-83547a17f7ff') },
            },
        }));
        automationBoundary.request.mockImplementation(async () => Response.json({ runs, nextCursor: null }));
        const projections = new Map(machineIds.map((machineId, index) => {
            const pluginId = 'happier.database';
            const localId = 'finding-observed';
            const projection = buildDeferredDaemonProjectionSections(DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
                protocolVersion: 1, projectionDigest: String(index + 1).repeat(64), projection: {
                    v: 2, generation: 1, installedPackagesById: {}, agentsById: {}, actionsById: {},
                    resourcesById: {}, settingsById: {}, familiesById: {}, diagnostics: [],
                },
                automationEligibleEvents: [{
                    event: { id: `${pluginId}/${localId}`, identity: { pluginId, localId }, occurrenceId: 'occurrence-a',
                        sourceCustody: { kind: 'development', registeredRootId: 'catalog-root' },
                        title: `Finding observed on ${machineId}`, description: null,
                        automation: { v: 1, eligible: true, subjectKinds: ['environment'],
                            source: { sourceContractVersion: 1, supportedObservationTransports: ['checkpointedPull'],
                                sourceConfigSchema: { type: 'object' }, setupActionRef: { pluginId, localId: 'setup' } } } },
                    setupAction: { id: `${pluginId}/setup`, identity: { pluginId, localId: 'setup' }, occurrenceId: 'occurrence-a',
                        title: 'Set up findings', description: null, inputSchema: { type: 'object' }, inputHints: null },
                }],
            }));
            return [machineId, projection] as const;
        }));
        const manifests: string[] = [];
        const eventReads: string[] = [];
        resourceBoundary.request.mockImplementation(async ({ machineId, method, payload }) => {
            if (method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                throw new Error('Unexpected daemon method: ' + method);
            }
            const projection = projections.get(machineId);
            if (!projection) throw new Error('Unexpected Machine: ' + machineId);
            const describe = DaemonContributionRegistryProjectionDescribeRequestSchema.parse(payload);
            const sectionRead = describe.selection === undefined ? describe.sectionRead : undefined;
            if (!sectionRead) {
                manifests.push(machineId);
                return projection.manifest;
            }
            if (sectionRead.digest === projection.manifest.sections.automationEligibleEvents) eventReads.push(machineId);
            return projection.read(sectionRead.digest, sectionRead.offset, sectionRead.includeDigests);
        });
        const projectionOwner = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
        const loadProjection = vi.spyOn(projectionOwner, 'loadDaemonMergedProjectionCacheEntry');
        try {
            const screen = await renderScreen(<InboxModelProvider><Probe /></InboxModelProvider>);
            await vi.waitFor(() => expect(model?.automationAttentionItems).toHaveLength(2));
            await act(async () => {});
            expect([...manifests].sort()).toEqual(machineIds);
            expect(loadProjection.mock.calls.flatMap(([input]) =>
                input.sections !== 'complete' && input.sections?.includes('automationEligibleEvents') ? [input.machineId] : [],
            )).toEqual([]);
            expect(eventReads).toEqual([]);

            await screen.update(<InboxModelProvider readAutomationEventTitles><Probe /></InboxModelProvider>);
            await vi.waitFor(() => expect([...eventReads].sort()).toEqual(machineIds));
            expect([...manifests].sort()).toEqual(machineIds);
        } finally {
            loadProjection.mockRestore();
        }
    });

    it('exposes a pre-session Automation failure with its exact Run route and removes it on the Account wake', async () => {
        listRuns.mockResolvedValue(page([]));
        const automation = createAutomationDefinitionSummary(AutomationDefinitionListItemSchema.parse({
            id: 'automation-1', name: 'Nightly dependency check', description: null, enabled: true, targetType: 'newSession',
            existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [], triggers: [],
        }));
        storage.setState({ automations: { [automation.id]: automation } });
        const run = createAutomationRunFixture({ id: 'pre-session', state: 'failed', errorCode: 'machine_unavailable' });
        let needsAttention = true;
        // HTTP reports the same current window until its producer changes;
        // mounting another real consumer must not consume a one-shot fixture.
        automationBoundary.request.mockImplementation(async () => Response.json({ runs: needsAttention ? [run] : [], nextCursor: null }));
        const opened = vi.fn();
        const renders = vi.fn();
        const screen = await renderModel(<><BriefRows onOpen={opened} /><CountInboxRenders onRender={renders} /></>);
        expect(model?.automationAttentionItems).toEqual([expect.objectContaining({
            key: 'automation-run:pre-session', title: automation.name, run: expect.objectContaining({ producedSessionId: null }),
            route: expect.stringMatching(/^\/workflows\/runs\/pre-session\?target=occurrence&automationId=automation-1&serverId=/),
        })]);
        expect(model?.hasPrimaryAttention).toBe(true);
        expect(screen.findAllByType(Item).map(item => item.props.title)).toEqual([automation.name]);
        const projectItems = vi.spyOn(inboxItemProjection, 'buildInboxItems');
        const automationItems = model!.automationAttentionItems;
        renders.mockClear();
        await act(async () => { storage.setState(state => ({ automations: { ...state.automations,
            unrelated: { ...automation, id: 'unrelated', name: 'Unrelated automation' },
        } })); });
        expect(model!.automationAttentionItems).toBe(automationItems);
        expect(projectItems).not.toHaveBeenCalled();
        expect(renders).not.toHaveBeenCalled();
        projectItems.mockRestore();
        await screen.pressByTestIdAsync('voice-brief.item.automation-run:pre-session');
        expect(opened.mock.lastCall?.[0].destination).toEqual({ kind: 'automation', route: model?.automationAttentionItems[0]?.route });
        await act(async () => { storage.setState({ automations: { [automation.id]: { ...automation, name: 'Morning dependency check' } } }); });
        expect(model?.automationAttentionItems[0]).toMatchObject({ title: 'Morning dependency check' });
        expect(screen.findAllByType(Item).map(item => item.props.title)).toEqual(['Morning dependency check']);
        needsAttention = false;
        await act(async () => { publishHomeAccountChange(appliedSnapshot().serverId, ['automation:automation-1']); });
        expect(model?.automationAttentionItems).toEqual([]);
        expect(screen.findAllByType(Item)).toEqual([]);
        expect(model?.showCaughtUp).toBe(true);
    });

    it('names a failed trigger-set Run by what its Workflow runs, never by the storage label', async () => {
        listRuns.mockResolvedValue(page([]));
        const { AutomationDefinitionDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
        const { AutomationStoredWorkflowDefinitionRecipeV2Schema } = await import('@happier-dev/protocol/automations/automationWorkflowRecipeV2');
        const { WORKFLOW_TRIGGER_SET_STORAGE_NAME } = await import('@happier-dev/protocol/workflows/workflowStepLabel');
        const { createWorkflowDefinitionFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const inlineDefinition = createWorkflowDefinitionFixture({ blocks: [{ kind: 'action', id: 'notify', actionId: 'notifications.notify_me',
            input: { message: { kind: 'literal', value: 'The nightly build finished' } } }] });
        const detail = AutomationDefinitionDetailSchema.parse({ id: 'automation-1', name: WORKFLOW_TRIGGER_SET_STORAGE_NAME,
            description: null, enabled: true, workflowDefinitionId: null, scopeSessionId: null, targetType: null, existingSessionId: null,
            templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
            assignments: [{ machineId: 'm1', enabled: true, priority: 0, updatedAt: 1 }],
            executionRecipe: AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({ v: 2, templateVersion: 1,
                workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' }, inlineDefinition } },
                triggerEvidence: null }),
            triggers: [{ id: 't1', revision: 1, enabled: true, createdAt: 1, updatedAt: 1, kind: 'schedule',
                triggerDefinitionEnvelope: null, nextRunAt: null,
                schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } }] });
        const { executionRecipe: _privateRecipe, triggers, ...listItem } = detail;
        const listRow = { ...listItem, triggers: triggers.map(({ triggerDefinitionEnvelope: _privateEnvelope, ...trigger }) => trigger) };
        const run = createAutomationRunFixture({ id: 'digest', state: 'failed', errorCode: 'target_unavailable' });
        automationBoundary.request.mockImplementation(async () => Response.json({ runs: [run], nextCursor: null }));
        automationBoundary.definition = (path, init) => path.endsWith('/query')
            ? Response.json({ automations: [JSON.parse(String(init?.body))?.details === true ? detail : listRow], nextCursor: null })
            : Response.json(detail);
        onTestFinished(() => { automationBoundary.definition = undefined; });
        storage.setState({ automations: { 'automation-1': createAutomationDefinitionSummary(AutomationDefinitionListItemSchema.parse(listRow)) } });
        await renderModel(null);
        await vi.waitFor(() => expect(model?.automationAttentionItems[0]?.title).toBe('Notify me'));
    });

    it.each([
        ['names a refused private repository suite in Updates from its sealed Automation', true],
        ['shows the Run state when a private repository Automation cannot be opened', false],
    ] as const)('%s', async (_name, readable) => {
        listRuns.mockResolvedValue(page([]));
        const { AutomationDefinitionDetailSchema, AutomationRunCauseSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
        const { deriveAutomationOccurrenceKeyV1 } = await import('@happier-dev/protocol/automations/automationOccurrenceV1');
        const { AutomationTriggerIdSchema } = await import('@happier-dev/protocol/automations/automationTriggerIdentity');
        const { AutomationStoredWorkflowDefinitionV2Schema } = await import('@happier-dev/protocol/automations/automationWorkflowRecipeSchemaV2');
        const { formatWorkflowDefinitionRefV1, projectWorkflowAutomationDefinitionBindingV1 } = await import('@happier-dev/protocol/workflows/workflowDefinitionRefV1');
        const { WORKFLOW_TRIGGER_SET_STORAGE_NAME } = await import('@happier-dev/protocol/workflows/workflowStepLabel');
        const { WORKFLOW_DEFINITION_GET_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const { Encryption } = await import('@/sync/encryption/encryption');
        const secret = randomBytes(32);
        const credentials = { token: createAccountTokenForTests('account-a', { currentAccount: true }), secret: secret.toString('base64url') };
        await connection?.dispose();
        await connectInboxHome(credentials);
        const { material, writePolicy } = createE2eeAccountScopedStorageFixture(credentials);
        if (!material) throw new Error('Expected the test Account to have encryption material');
        const repositoryRead = createDeferred<void>();
        const repositoryRefusal = { errorCode: 'approval_required', error: 'approval_required' };
        externalActionRelay = await createExternalActionAccountHttpBoundary({ serverUrl: 'http://inbox-home.test',
            serverIdentityId: 'srv_inbox_home', accountId: 'account-a', machineId: 'm1',
            actionId: WORKFLOW_DEFINITION_GET_ACTION_ID_V1, tokenEpoch: 0,
            encryption: await Encryption.create(secret), requesterInvocation: 'credentials',
            execute: async () => { await repositoryRead.promise; return repositoryRefusal; },
            failure: () => repositoryRefusal,
        });
        const filename = 'ledger-filter.yaml';
        const scheduledAt = Date.UTC(2027, 0, 2, 7, 24);
        const triggerId = AutomationTriggerIdSchema.parse('t1');
        const ref = formatWorkflowDefinitionRefV1({ kind: 'repo', path: `.happier/workflows/${filename}` });
        const detail = AutomationDefinitionDetailSchema.parse({ id: 'automation-1', name: WORKFLOW_TRIGGER_SET_STORAGE_NAME,
            description: null, enabled: true, workflowDefinitionId: projectWorkflowAutomationDefinitionBindingV1(ref, 'e2ee'),
            scopeSessionId: null, targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
            assignments: [{ machineId: 'm1', enabled: true, priority: 0, updatedAt: 1 }],
            executionRecipe: { v: 2, templateVersion: 1, workflow: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                kind: 'automation_template_payload', material, writePolicy, randomBytes,
                payload: readable ? AutomationStoredWorkflowDefinitionV2Schema.parse({ workspace: { directory: '/repo' },
                    executionTarget: { kind: 'session' }, workflowTarget: { workflowDefinitionId: ref, owner: null } }) : {},
            }) }, triggerEvidence: null },
            triggers: [{ id: triggerId, revision: 1, enabled: true, createdAt: 1, updatedAt: 1, kind: 'schedule',
                triggerDefinitionEnvelope: null, nextRunAt: null,
                schedule: { kind: 'once', scheduledAt } }] });
        const { executionRecipe: _sealedRecipe, triggers, ...listItem } = detail;
        const listRow = AutomationDefinitionListItemSchema.parse({
            ...listItem, triggers: triggers.map(({ triggerDefinitionEnvelope: _privateEnvelope, ...trigger }) => trigger),
        });
        const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 1,
            occurredAt: scheduledAt, evidence: { scheduledFor: scheduledAt },
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { kind: 'schedule', v: 1, scheduledFor: scheduledAt } }) });
        const run = createAutomationRunFixture({ id: 'repository-suite-refused', triggerId, cause, state: 'failed',
            dueAt: scheduledAt, createdAt: scheduledAt, updatedAt: scheduledAt, errorCode: 'target_unavailable' });
        automationBoundary.request.mockImplementation(async () => Response.json({ runs: [run], nextCursor: null }));
        automationBoundary.definition = (path, init) => path.endsWith('/automation-1')
            ? Response.json(detail)
            : Response.json({ automations: [init?.body && JSON.parse(String(init.body)).details === true ? detail : listRow], nextCursor: null });
        onTestFinished(() => { automationBoundary.definition = undefined; });

        const screen = await renderModel(<MountedInboxContent view="updates" />);
        try {
            const rowId = `inbox.automation_run.${run.id}`;
            await vi.waitFor(() => {
                expect(storage.getState().automations[detail.id]?.workflowDefinitionId).toBe(detail.workflowDefinitionId);
                expect(screen.findByTestId(rowId)).not.toBeNull();
            });
            const pendingTitle = model?.automationAttentionItems.find(item => item.run.id === run.id)?.title;
            const pendingRowText = screen.getTextContent(screen.findByTestId(rowId)!);
            repositoryRead.resolve();

            if (readable) {
                await vi.waitFor(() => expect(model?.automationAttentionItems.find(item => item.run.id === run.id)?.title).toBe(filename));
                expect(screen.getTextContent(screen.findByTestId(rowId)!)).toContain(filename);
            } else {
                await vi.waitFor(() => expect(storage.getState().workflowTriggerSetsById[detail.id]?.health).toBe('source_unavailable'));
                await vi.waitFor(() => {
                    expect(screen.getTextContent(screen.findByTestId(rowId)!)).toContain(t('automations.detail.runMeta.state.failed'));
                    expect(screen.getTextContent(screen.findByTestId(rowId)!)).not.toContain(t('workflows.triggers.row.workflowUnavailable'));
                });
            }
            expect(pendingTitle).toBeUndefined();
            expect(pendingRowText).toContain(t('automations.detail.runMeta.state.failed'));
            expect(pendingRowText).not.toContain(t('workflows.triggers.row.workflowUnavailable'));
        } finally {
            repositoryRead.resolve();
            await screen.unmount();
        }
    });

    it('shows an Automation step failure once in Updates while inbox.get keeps both items', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const finishedAt = Date.now();
        const run = createAutomationRunFixture({ id: 'failed-automation', state: 'failed', finishedAt });
        automationBoundary.request.mockImplementation(async () => Response.json({ runs: [run], nextCursor: null }));
        const step = createSessionFixture({ id: 'failed-step', serverId, ownerAccountId: 'account-a',
            origin: { kind: 'run_step', runId: run.id }, encryptionMode: 'plain', updatedAt: finishedAt - 1,
            latestTurnId: 'failed-turn', latestTurnStatus: 'failed', latestTurnStatusObservedAt: finishedAt - 1,
            viewer: createSessionViewerFixture({ relevance: { relevant: true, reasons: ['owned_by_me'] },
                attention: { needsAttention: true, reasons: ['failed'], primary: 'failed', presentation: 'full' } }),
        });
        storage.setState({
            sessions: {},
            sessionListRowsByServerId: { [serverId]: { [step.id]: buildSessionListRenderableFromSession(step) } },
            ordinarySessionListMembershipByServerId: { [serverId]: [step.id] },
        });
        await renderModel(null);
        const updateIds = (items: NonNullable<typeof model>['items']) =>
            items.filter(item => item.view === 'updates').map(item => item.focus.id).sort();
        await vi.waitFor(() => expect(updateIds(model!.ungroupedItems)).toEqual([run.id, step.id]));
        expect(updateIds(model!.items)).toEqual([run.id]);
        expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'ready', items: expect.arrayContaining([
            expect.objectContaining({ source: expect.objectContaining({ kind: 'automation_run', id: run.id }) }),
            expect.objectContaining({ source: expect.objectContaining({ kind: 'session', id: step.id }) }),
        ]) } });
    });

    it('keeps a read Automation step out of Updates while its Run is retained', async () => {
        const { createWorkflowRunDetailActions, readWorkflowRunFailureSeenInput } = await import('@/sync/domains/workflows/workflowRunDetailActions');
        const accountLifetime = captureActiveServerAccountScopeLifetime()!;
        const { serverId, accountId } = accountLifetime.scope;
        const finishedAt = Date.now();
        const run = createWorkflowRunSummaryFixture({ id: 'read-automation', ownerAccountId: accountId,
            origin: { kind: 'automation', automationId: 'automation-1' }, state: 'failed',
            finishedAt: new Date(finishedAt).toISOString(), failureUnseen: true, attentionRequired: true });
        let needsAttention = true;
        listRuns.mockImplementation(async ({ filter }) => ({
            ...page(needsAttention && filter?.attention === 'required' ? [run] : []),
            ...(filter?.projection === 'membership' ? { projection: 'membership' } : {}),
        }));
        writeWorkflowFailureState = ({ runId, failedAt }) => {
            needsAttention = false;
            return Response.json({ runId, attentionSeenFailureAt: failedAt });
        };
        const step = createSessionFixture({ id: 'failed-step', serverId, ownerAccountId: 'account-a',
            origin: { kind: 'run_step', runId: run.id }, encryptionMode: 'plain', updatedAt: finishedAt - 1,
            latestTurnId: 'failed-turn', latestTurnStatus: 'failed', latestTurnStatusObservedAt: finishedAt - 1,
            viewer: createSessionViewerFixture({ relevance: { relevant: true, reasons: ['owned_by_me'] },
                attention: { needsAttention: true, reasons: ['failed'], primary: 'failed', presentation: 'full' } }),
        });
        storage.setState({
            sessions: {},
            sessionListRowsByServerId: { [serverId]: { [step.id]: buildSessionListRenderableFromSession(step) } },
            ordinarySessionListMembershipByServerId: { [serverId]: [step.id] },
        });
        const screen = await renderModel(null);
        const updateIds = (items: NonNullable<typeof model>['items']) =>
            items.filter(item => item.view === 'updates').map(item => item.focus.id).sort();
        await vi.waitFor(() => expect(updateIds(model!.ungroupedItems)).toEqual([step.id, run.id]));
        expect(updateIds(model!.items)).toEqual([run.id]);
        const request = readWorkflowRunFailureSeenInput(run, accountId)!;
        await act(async () => {
            const receipt = await createWorkflowRunDetailActions({ accountLifetime }).markFailureSeen(request);
            storage.getState().applyWorkflowRunFailureSeenReceipt(accountLifetime.scope, request, receipt);
        });
        await vi.waitFor(() => expect(updateIds(model!.ungroupedItems)).toEqual([step.id]));
        expect.soft(updateIds(model!.items)).toEqual([]);

        // Reopening retains the Run body even though the attention window excludes it.
        await screen.unmount();
        const reopened = await renderModel(null);
        await vi.waitFor(() => expect(updateIds(model!.ungroupedItems)).toEqual([step.id]));
        expect.soft(updateIds(model!.items)).toEqual([]);

        // A cold reload has no retained Run facts. Keep the step failure visible.
        await reopened.unmount();
        await act(async () => storage.setState({ workflowRunsById: {}, workflowRunListWindows: {} }));
        await renderModel(null);
        await vi.waitFor(() => expect(updateIds(model!.items)).toEqual([step.id]));
    });

    it('lists a followed Run once from its owner and clears it on settlement despite a retained notice copy', async () => {
        // Historical 0.3 writer output. Current Run attention must not inherit its independent lifetime.
        const content = { v: 1, type: 'update', resolved: false, source: { kind: 'host', topic: 'follow_update' },
            notice: { topic: 'follow_update', follow: { original: { source: { kind: 'workflow_run', runId: 'run-held' }, revision: 1 },
                event: { kind: 'update_posted' } } } };
        const header = { ...content, kind: 'account_notice.v1', title: 'Run updated', status: 'open' };
        const retiredNotice = createUsageNoticeArtifactFixture({ header, rawHeader: header, body: JSON.stringify(content) });
        seedArtifacts({ [retiredNotice.id]: retiredNotice });
        // HTTP reports the same attention window until the Run settles: the settlement change reads the
        // window and the changed Run, so one-shot fixtures would hand the second read an empty mock.
        let held = true;
        listRuns.mockImplementation(async () => page(held ? [createWorkflowRunSummaryFixture({ id: 'run-held', state: 'interrupted' })] : []));

        const screen = await renderModel();

        expect(model?.workGroups.map((group) => group.key)).toEqual(['run:run-held']);
        expect(model?.workGroups[0]?.items.map((item) => item.key)).toEqual(['run:run-held']);
        expect(model?.hasPrimaryAttention).toBe(true);
        expect(model?.items).toEqual([expect.objectContaining({ producer: 'live', source: {
            kind: 'workflow_run', id: 'run-held', serverId: appliedSnapshot().serverId, displayName: expect.any(String),
        } })]);
        // A positively retired notice settles admission without presenting or deleting its row.
        expect(model!.artifactSource.phase).toBe('current');
        expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'ready',
            isLoading: false, refreshFailed: false, items: [expect.objectContaining({
                source: expect.objectContaining({ kind: 'workflow_run', id: 'run-held' }),
            })] } });
        expect(await readInbox('different-account')).toMatchObject({ ok: true, result: { status: 'unavailable' } });

        held = false;
        await act(async () => {
            publishHomeAccountChange(appliedSnapshot().serverId, ['workflow-run:run-held']);
        });
        await act(async () => {});

        expect(model?.workGroups).toEqual([]);
        expect(model?.items).toEqual([]);
        expect(storage.getState().artifacts[retiredNotice.id]).toMatchObject(retiredNotice);
        await screen.unmount();
        expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'unavailable' } });
    });

    it.each([
        { reading: 'failed', keeps: true, answer: async () => { throw new Error('Home did not answer'); } },
        { reading: 'was only partly read', keeps: true, answer: async () => ({ ...page([]), nextCursor: 'more-runs' }) },
        { reading: 'answered with nothing', keeps: false, answer: async () => page([]) },
    ])('keeps the saved place of a Needs you Run when another card is removed: $keeps (the reading $reading)', async ({ keeps, answer }) => {
        const { applyWorkBoardIntentV1, buildWorkBoardItemKeyV1, createWorkBoardV1 } = await import('@happier-dev/protocol/boards/workBoardV1');
        const { BoardsInboxBoundary } = await import('@/components/boards/BoardsInboxBoundary');
        const { useBoardMembership } = await import('@/components/boards/model/useBoardContent');
        const { resolveBoardPruneMembership } = await import('@/components/boards/model/boardMembership');
        const serverId = appliedSnapshot().serverId;
        const held = buildWorkBoardItemKeyV1({ kind: 'workflow_run', qualifiedId: { serverId, id: 'held-run' } });
        const other = { kind: 'workflow_run' as const, qualifiedId: { serverId, id: 'other-card' } };
        const board = { ...createWorkBoardV1({ id: 'saved-places', name: 'Needs you' }),
            source: { picked: [other], sections: ['needs_you'] as const },
            positionsByItemRef: { [held]: { x: 40, y: 80 } } };
        const homes = { activeServerId: serverId, mountedServerIds: [serverId], isHomeMounted: (id: string) => id === serverId };
        let membership: ReturnType<typeof useBoardMembership> | undefined;
        function BoardProbe() { membership = useBoardMembership(board, homes); return null; }
        listRuns.mockImplementation(answer);
        const screen = await renderScreen(<BoardsInboxBoundary boards={[board]}><BoardProbe /></BoardsInboxBoundary>);
        try {
            await vi.waitFor(() => expect(membership?.settled).toBe(true));
            const saved = applyWorkBoardIntentV1({ v: 1, boards: [board] }, { kind: 'remove_item', boardId: board.id, ref: other,
                membership: resolveBoardPruneMembership(board, membership!, homes.isHomeMounted) });
            if (saved.status !== 'applied') throw new Error('Expected the card to be removed');
            expect(Object.keys(saved.boards.boards[0]!.positionsByItemRef)).toEqual(keeps ? [held] : []);
        } finally {
            await screen.unmount();
        }
    });

    it('opens Board work membership without building Inbox rows and follows a real work change', async () => {
        const { createWorkBoardV1 } = await import('@happier-dev/protocol/boards/workBoardV1');
        const { BoardsInboxBoundary } = await import('@/components/boards/BoardsInboxBoundary');
        const { useBoardMembership } = await import('@/components/boards/model/useBoardContent');
        const { useInboxWorkMembershipWhen } = await import('./useInboxWorkProjection');
        // Instrument the real row producer; no internal behavior is replaced.
        const rows = vi.spyOn(await import('@/components/inbox/inboxItems'), 'buildInboxItems');
        const serverId = appliedSnapshot().serverId;
        const board = { ...createWorkBoardV1({ id: 'membership-only', name: 'Needs you' }),
            source: { picked: [], sections: ['needs_you'] as const } };
        const homes = { activeServerId: serverId, mountedServerIds: [serverId], isHomeMounted: (id: string) => id === serverId };
        let membership: ReturnType<typeof useBoardMembership> | undefined;
        function BoardProbe() { membership = useBoardMembership(board, homes); return null; }
        let membershipRenders = 0;
        function MembershipProbe() { useInboxWorkMembershipWhen(true); membershipRenders += 1; return null; }
        // FIN's reported selected workflow read contained 66 ids. Keep that real scale here.
        // The HTTP list is newest-first; a row-only refresh must not correct an invalid fixture order.
        let runs = Array.from({ length: 66 }, (_, index) => createWorkflowRunSummaryFixture({
            id: `ready-work-${index}`, state: 'interrupted',
            createdAt: new Date(Date.parse('2026-09-08T10:00:00.000Z') - index * 1_000).toISOString(),
        }));
        listRuns.mockImplementation(async () => page(runs));
        const screen = await renderScreen(<BoardsInboxBoundary boards={[board]}><BoardProbe /><MembershipProbe /></BoardsInboxBoundary>);
        try {
            await vi.waitFor(() => {
                expect(membership?.settled).toBe(true);
                expect(membership!.members.map(member => member.ref.qualifiedId.id)).toEqual(runs.map(run => run.id));
            });
            expect(rows.mock.results.reduce((count, result) => count + (result.type === 'return' ? result.value.length : 0), 0)).toBe(0);
            const admitted = membership!.members;
            membershipRenders = 0;
            for (let index = 0; index < 10; index++) {
                await act(async () => { storage.setState(state => ({ friends: { ...state.friends } })); });
            }
            expect(membership!.members).toBe(admitted);
            expect(membershipRenders).toBe(0);
            // A genuine row change without a membership change also keeps the selected identity.
            runs = runs.map(run => ({ ...run, revision: run.revision + 1,
                updatedAt: new Date(Date.parse(run.updatedAt) + 1_000).toISOString() }));
            await act(async () => { publishHomeAccountChange(serverId, ['workflow-run:ready-work-0']); });
            await vi.waitFor(() => expect(Object.values(storage.getState().workflowRunsById)
                .find(row => row.id === 'ready-work-0')?.revision).toBe(runs[0]!.revision));
            expect(membershipRenders).toBe(0);
            runs = [createWorkflowRunSummaryFixture({ id: 'different-work', state: 'interrupted' })];
            // Replacing the complete window is a structural change, not a change to just ready-work-0.
            await act(async () => { publishHomeAccountChange(serverId); });
            await vi.waitFor(() => expect(membership!.members.map(member => member.ref.qualifiedId.id)).toEqual(['different-work']));
            expect(membershipRenders).toBeGreaterThan(0);
            expect(rows).not.toHaveBeenCalled();
            // Opening the Inbox still builds and presents the current work through the same owner.
            await screen.update(<InboxModelProvider><Probe /></InboxModelProvider>);
            await vi.waitFor(() => expect(model?.items.some(item => item.source?.id === 'different-work')).toBe(true));
            expect(rows.mock.results.some(result => result.type === 'return' && result.value.length > 0)).toBe(true);
        } finally { await screen.unmount(); rows.mockRestore(); }
    });

    it('keeps ready rows readable while notice bodies load, fail and recover without automatic re-polls', async () => {
        const { createWorkBoardV1} = await import('@happier-dev/protocol/boards/workBoardV1');
        const { useBoardMembership } = await import('@/components/boards/model/useBoardContent');
        const serverId = appliedSnapshot().serverId;
        const board = { ...createWorkBoardV1({ id: 'inbox-continuity', name: 'Needs you' }),
            source: { picked: [], sections: ['needs_you'] as const } };
        const homes = { activeServerId: serverId, mountedServerIds: [serverId], isHomeMounted: (id: string) => id === serverId };
        let membership: ReturnType<typeof useBoardMembership> | undefined;
        function BoardProbe() { membership = useBoardMembership(board, homes); return null; }
        listRuns.mockResolvedValue(page([createWorkflowRunSummaryFixture({ id: 'ready-work', state: 'interrupted' })]));
        const notice = createUsageNoticeArtifactFixture();
        seedArtifacts({ [notice.id]: notice });
        const screen = await renderModel(<BoardProbe />);
        await vi.waitFor(() => {
            expect(membership?.settled).toBe(true);
            expect(membership!.members.some(member => member.ref.qualifiedId.id === 'ready-work')).toBe(true);
        });
        const admitted = membership!.members;
        expect(admitted.some(member => member.ref.qualifiedId.id === 'ready-work')).toBe(true);
        const hydration = createDeferred<Response>();
        artifactReadBoundary.request.mockImplementation(() => hydration.promise);
        await act(async () => seedAdmittedArtifactRows([{ ...notice, body: undefined }], storage));
        await vi.waitFor(() => expect(model!.artifactSource.phase).toBe('loading'));
        expect(membership?.settled).toBe(true);
        expect(membership?.members).toBe(admitted);
        expect(membership?.complete).toBe(false);
        expect(model!.showCaughtUp).toBe(false);
        expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'partial', isLoading: true,
            coverage: { sources: [{ source: 'notices', status: 'partial' }] },
            items: [expect.objectContaining({ source: expect.objectContaining({ kind: 'workflow_run', id: 'ready-work' }) })] } });

        await act(async () => hydration.resolve(Response.json({ error: 'content_unavailable' }, { status: 403 })));
        await vi.waitFor(() => expect(model!.artifactSource.phase).toBe('failed'));
        expect(membership?.settled).toBe(true);
        expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'partial', isLoading: false, refreshFailed: true,
            coverage: { sources: [{ source: 'notices', status: 'partial', reason: 'content_unavailable' }] },
            items: [expect.objectContaining({ source: expect.objectContaining({ kind: 'workflow_run', id: 'ready-work' }) })] } });
        const reads = artifactReadBoundary.request.mock.calls.length;
        await act(async () => {});
        await readInbox();
        await readInbox();
        expect(artifactReadBoundary.request).toHaveBeenCalledTimes(reads);

        artifactReadBoundary.request.mockResolvedValue(null);
        await act(async () => model!.artifactSource.retry());
        await vi.waitFor(() => expect(model!.artifactSource.phase).toBe('current'));
        expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'ready', isLoading: false, refreshFailed: false } });
        expect(model!.openUsageNotices.map(entry => entry.artifact.id)).toEqual([notice.id]);
        await screen.unmount();
    });

    it('reads the mounted mixed-Home Inbox without filtering qualified rows or a missing lead', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const first = createSessionFixture({ id: 'child', serverId, manager: { sessionId: 'unknown-lead' } });
        const foreign = createSessionFixture({ id: 'foreign', serverId: 'other-home' });
        const remindAt = Date.now() + 60_000;
        storage.setState({ sessions: { child: first }, sessionOrganizationAttentionStandingsBySessionKey: {
            [buildSessionOrganizationSessionKey(serverId, first.id)]: { sessionId: first.id, standing: true, remindAt, updatedAt: 1 },
        } });
        await renderModel();
        expect(model?.workGroups[0]?.root).toEqual({ kind: 'lead', serverId, sessionId: 'unknown-lead', session: null });
        expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'ready', groups: [
            { key: `lead:${sessionAddressKey({ serverId, sessionId: 'unknown-lead' })}`, root: { kind: 'lead', serverId, sessionId: 'unknown-lead' },
                items: [{ kind: 'snoozed', serverId, sessionId: first.id, remindAt }] },
        ] } });
        await act(async () => { storage.setState({ sessions: { child: first, foreign },
            sessionOrganizationAttentionStandingsBySessionKey: {
                ...storage.getState().sessionOrganizationAttentionStandingsBySessionKey,
                [buildSessionOrganizationSessionKey('other-home', foreign.id)]: { sessionId: foreign.id, standing: true, remindAt, updatedAt: 1 },
            } }); });
        expect(model?.workGroups.flatMap(group => group.items)).toHaveLength(2);
        expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'ready', groups: [
            { root: { kind: 'lead', sessionId: 'unknown-lead' },
                items: [{ kind: 'snoozed', serverId, sessionId: first.id, remindAt }] },
            { items: [{ kind: 'snoozed', serverId: 'other-home', sessionId: foreign.id, remindAt }] },
        ], items: expect.arrayContaining([
            expect.objectContaining({ source: expect.objectContaining({ serverId, id: first.id }),
                focus: expect.objectContaining({ serverId, id: first.id }) }),
            expect.objectContaining({ source: expect.objectContaining({ serverId: 'other-home', id: foreign.id }),
                focus: expect.objectContaining({ serverId: 'other-home', id: foreign.id }) }),
        ]) } });
        expect(await readInbox('different-account')).toMatchObject({ ok: true, result: { status: 'unavailable' } });
    });

    it('reads an admitted approval from another Home beside this Accounts notice without rebinding either row', async () => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'cli' }, actionId: 'account.name.set', actionArgs: { name: 'Captain' }, summary: 'Change name',
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
                serverId: 'other-home', actionId: 'account.name.set', requestId: 'other-home-approval' } });
        const approval: DecryptedArtifact = { id: 'other-home-approval', isDecrypted: true, title: request.summary,
            header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        const notice = createAccountNoticeArtifactFixture();
        seedArtifacts({ [approval.id]: approval, [notice.id]: notice });
        const screen = await renderModel();
        try {
            expect(model!.items).toHaveLength(2);
            const response = await readInbox();
            expect(response).toMatchObject({ ok: true, result: { status: 'ready', items: expect.arrayContaining([
                expect.objectContaining({ source: { kind: 'approval', id: approval.id, serverId: 'other-home', displayName: null },
                    focus: { kind: 'approval', id: approval.id, serverId: 'other-home' } }),
                expect.objectContaining({ source: expect.objectContaining({ id: notice.id, serverId }),
                    focus: { kind: 'notice', id: notice.id, serverId } }),
            ]) } });
            expect(JSON.stringify(response)).not.toContain('actionArgs');
            const lifetime = captureActiveServerAccountScopeLifetime()!;
            await act(async () => storage.setState({ profileScope: null }));
            expect(lifetime.isCurrent()).toBe(false);
            expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'unavailable' } });
        } finally { await screen.unmount(); }
    });

    it('preserves the attention refusal and stops before changing read state', async () => {
        listRuns.mockResolvedValue(page([]));
        await renderModel(<ModalProvider />);
        attentionConflict = true;
        const alert = vi.spyOn(Modal, 'alert');
        const session = createSessionFixture({ id: 'session-1', serverId: appliedSnapshot().serverId });
        await act(async () => { await model!.settle(session); });
        expect(executed).toEqual([{ actionId: 'session.attention.set', input: { sessionId: session.id, standing: false } }]);
        const buttons = alert.mock.calls.at(-1)?.[2];
        const details = buttons?.find(button => button.text === t('approvals.technicalDetails'));
        expect(details).toBeDefined();
        details!.onPress?.();
        expect(alert.mock.calls.at(-1)?.[1]).toContain('session_attention_changed');
        alert.mockRestore();
    });

    it('offers the same Later choices from H and the question row, then brings the question back through the Inbox writer', async () => {
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { InboxRowMenu } = await import('@/components/inbox/InboxRowMenu');
        const { HappierRadioChoiceList } = await import('@happier-dev/plugin-ui/presentation');
        const { useKeyboardCommand } = await import('@/keyboard/KeyboardShortcutProvider');
        const { presentActionExecutionFailure } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const now = Date.now();
        const session = createSessionFixture({ id: 'later-question', serverId, active: true, agentStateVersion: 7,
            pendingUserActionRequestCount: 1, pendingRequestObservedAt: now,
            agentState: { requests: { question: { tool: 'AskUserQuestion', kind: 'user_action',
                arguments: { questions: [{ question: 'Continue?' }] }, createdAt: now,
                questionV1: SessionQuestionContextV1Schema.parse({ mode: 'continue', assumption: 'Keep working', lasting: false, type: 'blocked' }),
            } } } });
        storage.setState({ sessions: { [session.id]: session }, ordinarySessionListMembershipByServerId: { [serverId]: [session.id] },
            sessionListRowsByServerId: { [serverId]: { [session.id]: createSessionListRenderableSessionFixture({
                ...session, hasPendingUserActionRequests: true,
            }) } } });
        let runCommand: ReturnType<typeof useKeyboardCommand>;
        const focus: InboxItemFocus = { kind: 'session', id: session.id, serverId };
        const noop = () => {};
        function FocusedQuestion() {
            const inbox = useInboxModel();
            runCommand = useKeyboardCommand();
            const row = inbox.items.find(item => item.source.id === session.id);
            useInboxItemNavigation({
                enabled: true, items: inbox.items, view: 'needs_you', focus, select: noop, close: noop, open: noop,
                markOpened: inbox.markItemOpened, triageActions: createInboxItemTriageActions(row, inbox),
            });
            return null;
        }
        const screen = await renderModel(<AppPaneProvider><KeyboardShortcutProvider handlers={{}}>
            <FocusedQuestion /><MountedInboxContent view="needs_you" /><MountedInboxContent view="updates" /><ModalProvider />
        </KeyboardShortcutProvider></AppPaneProvider>);
        const show = vi.spyOn(Modal, 'show');
        const alert = vi.spyOn(Modal, 'alert');
        try {
            const rowMenu = () => screen.findAllByType(InboxRowMenu).find(node => node.props.testID === `inbox.row_menu.${session.id}`)!;
            const later = () => rowMenu().props.items.find((item: { id: string }) => item.id === 'attention-reminder');
            await vi.waitFor(() => expect(model!.items.find(item => item.source.id === session.id)).toMatchObject({ type: 'blocked', view: 'needs_you' }));
            await act(async () => { rowMenu().props.onOpenChange(true); });
            expect(later()?.title).toBe(t('sessionsList.reminders.later'));
            const menuChoices = later().submenu.items;
            await act(async () => { rowMenu().props.onOpenChange(false); });
            await act(async () => { expect(runCommand('inbox.item.snooze')).toBe(true); });
            const picker = show.mock.calls.at(-1)?.[0] as { chrome?: { title?: string }; onRequestClose?: () => void } | undefined;
            expect(picker?.chrome?.title).toBe(t('sessionsList.reminders.later'));
            const card = () => screen.findAllByType(HappierRadioChoiceList).find(node => node.props.testIDPrefix === 'later-choices')!;
            const choices = (items: readonly { id: string; title: string }[]) => items.map(({ id, title }) => ({ id, title }));
            expect(choices(card().props.options)).toEqual(choices(menuChoices));
            await act(async () => { picker?.onRequestClose?.(); Modal.hide(show.mock.results.at(-1)?.value); });
            expect(executed).toEqual([]);
            await act(async () => { rowMenu().props.onOpenChange(true); });

            attentionConflict = true;
            await act(async () => { rowMenu().props.onSelect(menuChoices[0].id); });
            await vi.waitFor(() => expect(alert.mock.calls.at(-1)?.[1]).toContain(presentActionExecutionFailure({
                ok: false, errorCode: 'session_attention_changed', error: 'session_attention_changed',
            }).reason));
            expect(later()?.title).toBe(t('sessionsList.reminders.later'));
            expect(model!.items.find(item => item.source.id === session.id)?.type).toBe('blocked');
            attentionConflict = false;
            await act(async () => { rowMenu().props.onOpenChange(false); });
            await act(async () => { rowMenu().props.onOpenChange(true); });
            await act(async () => { rowMenu().props.onSelect(menuChoices[0].id); });
            await vi.waitFor(() => expect(executed).toHaveLength(2));
            expect(executed.at(-1)).toMatchObject({ actionId: 'session.attention.set', input: {
                sessionId: session.id, remindAt: expect.any(Number), expectedAgentStateVersion: 7,
            } });
            await vi.waitFor(() => expect(model!.workGroups.flatMap(group => group.items)).toContainEqual(
                expect.objectContaining({ kind: 'snoozed', session: expect.objectContaining({ id: session.id }) })));
            expect(model!.items.find(item => item.source.id === session.id)?.view).toBe('updates');
            expect(screen.findByTestId(`inbox.snoozed.${session.id}`)).not.toBeNull();
            await act(async () => { rowMenu().props.onOpenChange(true); });
            expect(later()?.title).toMatch(/^Later · /);
            const clear = later().submenu.items.at(-1);
            expect(clear.title).toBe(t('sessionsList.reminders.bringBackNow'));
            await act(async () => { rowMenu().props.onSelect(clear.id); });
            await vi.waitFor(() => expect(model!.items.find(item => item.source.id === session.id)).toMatchObject({ type: 'blocked', view: 'needs_you' }));
            expect(executed.at(-1)).toEqual({ actionId: 'session.attention.set', input: { sessionId: session.id, remindAt: null } });

            vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
            try {
                await act(async () => { await model!.setReminder(session, Date.now() + 1_000); });
                expect(screen.findByTestId(`inbox.snoozed.${session.id}`)).not.toBeNull();
                await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
                expect(model!.items.find(item => item.source.id === session.id)).toMatchObject({ type: 'blocked', view: 'needs_you' });
                await act(async () => { rowMenu().props.onOpenChange(true); });
                expect(later()?.title).toMatch(/^Later · /);
                expect(later().submenu.items.some((choice: { checked?: boolean }) => choice.checked)).toBe(true);
            } finally { vi.useRealTimers(); }
        } finally {
            show.mockRestore();
            alert.mockRestore();
            await screen.unmount();
        }
    });

    it.each(['row', 'keyboard'] as const)('settles through the one attention Action and the read-state Action, in that order (%s)', async surface => {
        listRuns.mockResolvedValue(page([]));
        const serverId = appliedSnapshot().serverId;
        const session = createSessionFixture({ id: 'session-1', serverId, active: false, seq: 3, latestReadyEventSeq: 3,
            viewer: createSessionViewerFixture({ readState: { state: 'tracking', lastViewedSessionSeq: 0, unreadSince: 1_000 },
                relevance: { relevant: true, reasons: ['owned_by_me'] },
                attention: { needsAttention: true, reasons: ['unread'], primary: 'unread', presentation: 'full' } }) });
        storage.setState({ sessions: { [session.id]: session }, ordinarySessionListMembershipByServerId: { [serverId]: [session.id] },
            sessionListRowsByServerId: { [serverId]: { [session.id]: buildSessionListRenderableFromSession(session) } } });
        await renderModel();

        await act(async () => {
            if (surface === 'row') await model!.settle(session);
            else {
                const row = model!.items.find(item => item.source.id === session.id)!;
                expect(await createInboxItemTriageActions(row, model!).settle!(row)).toBe(true);
            }
        });

        expect(executed).toEqual([
            { actionId: 'session.attention.set', input: { sessionId: 'session-1', standing: false } },
            { actionId: 'session.read_state.set', input: { sessionId: 'session-1', state: 'read' } },
        ]);
    });

    it.each([
        { more: 'unread Sessions', hasNext: false, attentionHasNext: true, incomplete: true },
        { more: 'older read Sessions only', hasNext: true, attentionHasNext: false, incomplete: false },
    ])('says whether Updates is complete when the Home holds more: $more', async ({ hasNext, attentionHasNext, incomplete }) => {
        listRuns.mockResolvedValue(page([]));
        tryWriteServerEnabledBitInPlace(inboxHomeFeatures, 'sessions.filteredListing', true);
        primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features: inboxHomeFeatures } });
        const { useActivityPersonalSessionMembership } = await import('@/activity/source/activityPersonalSessionMembership');
        const serverId = appliedSnapshot().serverId;
        readPersonalSessions = async () => Response.json({
            sessions: [], hasNext, nextCursor: hasNext ? 'older-session' : null,
            attentionHasNext, attentionNextCursor: attentionHasNext ? 'older-session-attention' : null,
        });
        let answered = false;
        function Read() {
            answered = useActivityPersonalSessionMembership().statesByServerId[serverId]?.phase === 'ready';
            return <><Probe /><MountedInboxContent view="updates" /></>;
        }

        const screen = await renderScreen(<ActivityPersonalSessionMembershipProvider enabled>
            <InboxModelProvider><Read /></InboxModelProvider>
        </ActivityPersonalSessionMembershipProvider>);
        try {
            await vi.waitFor(() => expect(answered && model?.isLoading === false).toBe(true));
            expect(model?.sessionPresentation.markAllReadTargets).toEqual([]);
            expect(screen.findByTestId('inbox.sessions_incomplete') !== null).toBe(incomplete);
            expect(screen.getTextContent().includes(t('inbox.work.stale.moreUnread'))).toBe(incomplete);
            expect(screen.findByTestId('inbox.empty') === null).toBe(incomplete);
            expect(model?.isComplete).toBe(!incomplete);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps an empty Inbox loading after core data is ready until the personal Session query answers', async () => {
        listRuns.mockResolvedValue(page([]));
        tryWriteServerEnabledBitInPlace(inboxHomeFeatures, 'sessions.filteredListing', true);
        primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features: inboxHomeFeatures } });
        const held = createDeferred<void>();
        const started = createDeferred<void>();
        readPersonalSessions = async () => {
            started.resolve();
            await held.promise;
            return Response.json({ sessions: [], hasNext: false, nextCursor: null,
                attentionHasNext: false, attentionNextCursor: null });
        };
        const tree = (enabled: boolean) => <ActivityPersonalSessionMembershipProvider enabled={enabled}>
            <InboxModelProvider><Probe /></InboxModelProvider>
        </ActivityPersonalSessionMembershipProvider>;
        try {
            const screen = await renderScreen(tree(false));
            await vi.waitFor(() => expect(model?.showCaughtUp).toBe(true));
            await screen.update(tree(true));
            await started.promise;
            await act(async () => storage.setState({ isDataReady: true }));
            expect(model?.isLoading).toBe(true);
            expect(model?.showCaughtUp).toBe(false);
        } finally {
            await act(async () => held.resolve());
        }
    });

    it.each([
        { reason: 'response', status: 503, answered: true, caughtUp: true },
        { reason: 'offline', status: null, answered: true, caughtUp: true },
        { reason: 'access_denied', status: 403, answered: true, caughtUp: false },
        { reason: 'unsupported', status: 501, answered: false, caughtUp: true },
        { reason: 'invalid_query', status: 400, answered: false, caughtUp: true },
        { reason: 'response', status: 503, answered: false, caughtUp: false },
        { reason: 'discovery_failed', status: null, answered: false, caughtUp: false },
        { reason: 'cold_offline', status: null, answered: false, caughtUp: false },
        { reason: 'secondary_offline', status: null, answered: true, caughtUp: true },
    ] as const)('reports first-answer readiness after $reason (previous answer: $answered)', async scenario => {
        const { useActivityPersonalSessionMembership } = await import('@/activity/source/activityPersonalSessionMembership');
        const { invalidateSessionListQueryHome } = await import('@/sync/domains/session/listing/sessionListQueryInvalidation');
        const serverId = appliedSnapshot().serverId;
        type HomeState = ReturnType<typeof useActivityPersonalSessionMembership>['statesByServerId'][string];
        let home: HomeState;
        let secondary: HomeState;
        let secondaryId: string | undefined;
        let cleanupSecondary: (() => Promise<void>) | undefined;
        let badge: InboxSummary;
        function Read(): React.ReactElement {
            const { statesByServerId } = useActivityPersonalSessionMembership();
            home = statesByServerId[serverId];
            if (secondaryId) secondary = statesByServerId[secondaryId];
            badge = useSharedInboxSummary();
            return <Probe />;
        }

        listRuns.mockResolvedValue(page([]));
        tryWriteServerEnabledBitInPlace(inboxHomeFeatures, 'sessions.filteredListing', true);
        const coldOffline = scenario.reason === 'cold_offline';
        const discover = coldOffline || scenario.reason === 'discovery_failed';
        const legacy = scenario.reason === 'unsupported' || scenario.reason === 'invalid_query';
        const featureStarted = createDeferred<void>();
        const featureAnswer = createDeferred<Response>();
        if (discover) {
            deleteServerFeaturesSnapshot({ serverId });
            readInboxFeatures = () => {
                featureStarted.resolve();
                return featureAnswer.promise;
            };
        } else {
            primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features: inboxHomeFeatures } });
        }
        const answer = () => Response.json({ sessions: [], hasNext: false, nextCursor: null,
            attentionHasNext: false, attentionNextCursor: null });
        const refuse = () => Response.json(scenario.reason === 'unsupported' ? { code: 'operation_not_supported' } : {},
            { status: scenario.status ?? 503 });
        let respond = scenario.answered || discover ? answer : refuse;
        readPersonalSessions = async () => respond();
        if (legacy) {
            const { sync } = await import('@/sync/sync');
            await sync.refreshSessions();
            expect(storage.getState().concurrentSessionListCacheByServerId[serverId]?.listObservation?.lastSuccessAt).toEqual(expect.any(Number));
        }
        const socketStatus = storage.getState().socketStatus;
        try {
            if (scenario.reason === 'secondary_offline') {
                const { upsertServerProfileOnly } = await import('@/sync/domains/server/serverRuntime');
                const { removeServerProfile, resolveServerProfileScopeId } = await import('@/sync/domains/server/serverProfiles');
                const { TokenStorage } = await import('@/auth/storage/tokenStorage');
                const other = await upsertServerProfileOnly({ serverUrl: 'http://inbox-offline-home.test', name: 'Other test Home' });
                secondaryId = resolveServerProfileScopeId(other);
                const token = `e30.${Buffer.from(JSON.stringify({ sub: 'account-b' })).toString('base64url')}.signature`;
                const credentials = await TokenStorage.setCredentialsForServerUrlWithRollback(other.serverUrl, { serverId: secondaryId }, { token });
                cleanupSecondary = async () => {
                    await credentials?.rollback();
                    await removeServerProfile(other.id);
                };
                primeServerFeaturesSnapshot({ serverId: secondaryId, snapshot: { status: 'ready', features: inboxHomeFeatures } });
            }
            await renderScreen(<ActivityPersonalSessionMembershipProvider enabled>
                <InboxSummaryProvider><InboxModelProvider><Read /></InboxModelProvider></InboxSummaryProvider>
            </ActivityPersonalSessionMembershipProvider>);
            if (discover) {
                await featureStarted.promise;
                expect(home?.appliedQueryKey).toBeFalsy();
                expect(model?.isLoading).toBe(true);
                if (coldOffline) {
                    const { publishHomeAdmission } = await import('@/sync/runtime/connectivity/homeAdmissionReadiness');
                    const { SERVER_UNREACHABLE_ERROR_CODE } = await import('@/sync/runtime/connectivity/transientConnectivityErrors');
                    await act(async () => publishHomeAdmission(appliedSnapshot(), { kind: 'offline',
                        code: SERVER_UNREACHABLE_ERROR_CODE, retryable: true }));
                } else {
                    await act(async () => featureAnswer.resolve(Response.json({}, { status: 500 })));
                }
                await vi.waitFor(() => expect(model?.isLoading).toBe(false));
            }
            if (scenario.answered) {
                await vi.waitFor(() => expect(home?.appliedQueryKey).toBeTruthy());
                if (scenario.reason === 'secondary_offline') {
                    await vi.waitFor(() => expect(secondary?.phase).toBe('offline'));
                } else if (scenario.reason === 'offline') {
                    await act(async () => storage.setState({ socketStatus: 'disconnected' }));
                } else {
                    respond = refuse;
                    await act(async () => { await invalidateSessionListQueryHome(serverId); });
                }
            }
            if (!discover && scenario.reason !== 'secondary_offline') await vi.waitFor(() => {
                if (scenario.reason === 'offline') expect(home?.phase).toBe('offline');
                else expect(home?.failureReason).toBe(scenario.reason);
            });
            await vi.waitFor(() => expect(isArtifactInventoryReady(storage.getState(), 'inboxOpen')).toBe(true));
            expect(model?.isLoading).toBe(false);
            expect(model?.showCaughtUp).toBe(scenario.caughtUp);
            expect(badge!.needsYouCount).toBe(scenario.caughtUp ? 0 : null);
            if (!scenario.caughtUp) {
                expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'unavailable' } });
                expect(model?.retrySessionList).toBeTypeOf('function');
                respond = answer;
                readInboxFeatures = undefined;
                await act(async () => { await model?.retrySessionList?.(); });
                if (coldOffline) await act(async () => featureAnswer.resolve(Response.json(inboxHomeFeatures)));
                await vi.waitFor(() => expect(model?.showCaughtUp).toBe(true));
                expect(badge!.needsYouCount).toBe(0);
            }
        } finally {
            featureAnswer.resolve(Response.json(inboxHomeFeatures));
            if (scenario.reason === 'offline') await act(async () => storage.setState({ socketStatus }));
            await act(async () => { await cleanupSecondary?.(); });
        }
    });

    describe('Next while the Inbox is still being read', () => {
        const places = ['header', 'phone', 'composer'] as const;

        async function renderNext(answeredHere: Readonly<{ serverId: string; sessionId: string }>) {
            const { PendingNavigationPill } = await import('@/components/sessions/pendingNavigation/PendingNavigationPill');
            const { clearPendingNavigationState, markSessionPendingAnswer, registerPendingNavigationRuntime } = await import('@/activity/source/pendingNavigationRuntime');
            const opened = vi.fn(async () => ({ status: 'opened' as const }));
            const unregister = registerPendingNavigationRuntime(opened);
            onTestFinished(() => { unregister(); clearPendingNavigationState(); });
            const screen = await renderScreen(<ActivityPersonalSessionMembershipProvider enabled><InboxSummaryProvider>
                {places.map(presentation => <PendingNavigationPill key={presentation} address={answeredHere} presentation={presentation} />)}
            </InboxSummaryProvider></ActivityPersonalSessionMembershipProvider>);
            await act(async () => markSessionPendingAnswer(answeredHere, 'question'));
            return { screen, opened, says: () => places.map(place =>
                screen.findByTestId(`pending-navigation-${place}`)?.props.accessibilityLabel ?? null) };
        }

        function waitingSessions(count: number) {
            const serverId = appliedSnapshot().serverId;
            return Array.from({ length: count }, (_, index) => createSessionFixture({ id: `waits-${index}`, serverId, ownerAccountId: 'account-a',
                encryptionMode: 'plain', active: true, activeAt: 1, createdAt: 1, updatedAt: 1, pendingUserActionRequestCount: 1, pendingRequestObservedAt: index + 1,
                metadata: { path: '/work', host: 'box', name: index === 0 ? 'First in line' : `Waiting ${index}` },
                viewer: createSessionViewerFixture({ relevance: { relevant: true, reasons: ['owned_by_me'] },
                    attention: { needsAttention: true, reasons: ['user_action_required'], primary: 'user_action_required', presentation: 'full' } }),
                agentState: { requests: { [`question-${index}`]: { tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, createdAt: index + 1 } } } }));
        }

        const arrive = (rows: ReturnType<typeof waitingSessions>) => act(async () => {
            const serverId = appliedSnapshot().serverId;
            storage.setState({ isDataReady: true, sessions: Object.fromEntries(rows.map(row => [row.id, row])),
                ordinarySessionListMembershipByServerId: { [serverId]: rows.map(row => row.id) },
                sessionListRowsByServerId: { [serverId]: Object.fromEntries(rows.map(row => [row.id, buildSessionListRenderableFromSession(row)])) } });
        });

        function answerSessions(options: Readonly<{ attentionHasNext?: boolean; before?: () => Promise<void> }> = {}) {
            tryWriteServerEnabledBitInPlace(inboxHomeFeatures, 'sessions.filteredListing', true);
            primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features: inboxHomeFeatures } });
            const attentionHasNext = options.attentionHasNext === true;
            readPersonalSessions = async () => {
                await options.before?.();
                return Response.json({ sessions: waitingSessions(5).map(row => createCompactSessionListRowFixture({
                    ...createPlainSessionByIdResponseFixture(row).session, ownerAccountId: row.ownerAccountId, viewer: row.viewer,
                    pendingPermissionRequestCount: 0, pendingUserActionRequestCount: row.pendingUserActionRequestCount, pendingRequestObservedAt: row.pendingRequestObservedAt })),
                    hasNext: false, nextCursor: null, attentionHasNext, attentionNextCursor: attentionHasNext ? 'older-unread' : null });
            };
        }
        /** A notice whose text the Home sends separately: showing the Inbox reads it. */
        function noticeWithoutText() {
            seedAdmittedArtifactRows([{ ...createUsageNoticeArtifactFixture(), body: undefined }], storage);
        }
        const answeredHere = () => ({ serverId: appliedSnapshot().serverId, sessionId: 'answered-here' });
        const numbered = Array(3).fill('Next: 5 need you');

        it.each(['Sessions', 'Workflow Runs'] as const)('names where it goes, and how many wait only once the %s are read', async source => {
            const held = createDeferred<void>();
            const started = createDeferred<void>();
            const hold = async () => { started.resolve(); await held.promise; };
            answerSessions({ before: source === 'Sessions' ? hold : undefined });
            listRuns.mockImplementation(async () => {
                if (source === 'Workflow Runs') await hold();
                return page([]);
            });
            try {
                const { screen, says, opened } = await renderNext(answeredHere());
                await started.promise;
                for (const count of [1, 2, 5]) {
                    await arrive(waitingSessions(count));
                    await vi.waitFor(() => expect(says()).toEqual(['Next', 'Next', 'Next: First in line']));
                }
                // No place waits for the list: each already goes on.
                for (const place of ['header', 'phone'] as const) await screen.pressByTestIdAsync(`pending-navigation-${place}`);
                expect(opened.mock.calls).toEqual([[{ excluding: answeredHere() }], [{ excluding: answeredHere() }]]);

                await act(async () => held.resolve());
                await vi.waitFor(() => expect(says()).toEqual(numbered));
                await screen.pressByTestIdAsync('pending-navigation-composer');
                expect(opened).toHaveBeenCalledTimes(3);
            } finally {
                held.resolve();
            }
        });

        it.each([
            'the Home holds more unread Sessions', 'the Home holds more Workflow Runs',
            'the Workflow Runs cannot be read', 'the text of a notice cannot be read',
        ] as const)('says how many wait as far as known when %s', async never => {
            const refused = createDeferred<void>();
            const noticeRefused = never === 'the text of a notice cannot be read';
            answerSessions({ attentionHasNext: never === 'the Home holds more unread Sessions',
                before: async () => { if (noticeRefused) await refused.promise; } });
            listRuns.mockImplementation(async () => {
                if (never === 'the Workflow Runs cannot be read') throw new Error('The Home refuses this read');
                return { ...page([]), nextCursor: never === 'the Home holds more Workflow Runs' ? 'more-runs' : undefined };
            });
            const { says } = await renderNext(answeredHere());
            if (noticeRefused) {
                artifactReadBoundary.request.mockImplementation(async () => {
                    refused.resolve();
                    return Response.json({ error: 'content_unavailable' }, { status: 403 });
                });
                await act(async () => { await flushHookEffects(); });
                await act(async () => noticeWithoutText());
                await refused.promise;
            }
            await vi.waitFor(() => expect(says()).toEqual(numbered));
            await act(async () => { await flushHookEffects(); });
            expect(says()).toEqual(numbered);
        });

        it.each(['a new notice\'s text', 'Workflow Runs that failed before'] as const)('keeps the number while the Inbox reads %s', async later => {
            answerSessions();
            if (later === 'Workflow Runs that failed before') listRuns.mockRejectedValue(new Error('The Home is busy'));
            else listRuns.mockResolvedValue(page([]));
            const { says } = await renderNext(answeredHere());
            await vi.waitFor(() => expect(says()).toEqual(numbered));

            const held = createDeferred<void>();
            const started = createDeferred<void>();
            try {
                artifactReadBoundary.request.mockImplementation(async () => { started.resolve(); await held.promise; return null; });
                listRuns.mockImplementation(async () => { started.resolve(); await held.promise; return page([]); });
                await act(async () => {
                    if (later === 'Workflow Runs that failed before') publishHomeAccountChange(appliedSnapshot().serverId);
                    else noticeWithoutText();
                });
                await started.promise;
                await act(async () => { await flushHookEffects(); });
                expect(says()).toEqual(numbered);
                await act(async () => held.resolve());
                await act(async () => { await flushHookEffects(); });
                expect(says()).toEqual(numbered);
            } finally {
                held.resolve();
            }
        });

        it('names a failed Action while nothing else is known to wait', async () => {
            const serverId = appliedSnapshot().serverId;
            listRuns.mockReturnValue(new Promise(() => {}));
            onTestFinished(() => actionOperationStore.reset());
            actionOperationStore.mergeSnapshots({ serverId, snapshots: [{
                version: 1, operationId: 'failed-step', revision: 2, actionId: 'machines.reboot', state: 'failed',
                scope: { accountId: 'account-a', machineId: 'box' }, title: 'Reboot', createdAt: 1, settledAt: Date.now(), cancellation: 'unsupported',
            }] });
            const { says } = await renderNext({ serverId, sessionId: 'answered-here' });
            const [, , composer] = says();
            expect(composer).toMatch(/^Next: .*[Rr](eboot|estart)/);
            expect(composer).not.toMatch(/\d/);
        });

        describe('the numbers on Home and in the Inbox', () => {
            async function renderNumbers() {
                const { HubStatusLine } = await import('@/components/hub/header/HubStatusLine');
                const { HubAttentionSection } = await import('@/components/hub/HubAttentionSection');
                const { InboxPopoverContent } = await import('@/components/inbox/InboxPopover');
                const { InboxView } = await import('@/components/navigation/shell/InboxView');
                const { router } = await import('expo-router');
                const push = vi.mocked(router.push);
                push.mockClear();
                const openInbox = vi.fn();
                const screen = await renderScreen(<ActivityPersonalSessionMembershipProvider enabled><InboxSummaryProvider>
                    <HubStatusLine home={() => null} /><HubAttentionSection />
                    <InboxPopoverContent close={() => {}} onOpenInbox={openInbox} /><InboxView />
                </InboxSummaryProvider></ActivityPersonalSessionMembershipProvider>);
                const attention = 'settings-overview-attention.inbox';
                return { screen, push, openInbox, says: () => ({
                    statusLine: screen.findByTestId('home-hub.status.inbox')?.props.accessibilityLabel ?? null,
                    attention: screen.findAll(node => node.props.testID === attention && typeof node.props.title === 'string')[0]?.props.title ?? null,
                    popover: screen.findByTestId('inbox.popover.count')?.props.children ?? null,
                    tab: screen.findByTestId('inbox.view:needs_you')?.props.accessibilityLabel ?? null,
                }) };
            }
            const settled = { statusLine: '5 waiting in your Inbox', attention: '5 waiting in your Inbox', popover: '5', tab: 'Needs you 5' };

            it.each(['Sessions', 'Workflow Runs'] as const)('say that something waits, and how much only once the %s are read', async source => {
                const held = createDeferred<void>();
                const started = createDeferred<void>();
                const hold = async () => { started.resolve(); await held.promise; };
                answerSessions({ before: source === 'Sessions' ? hold : undefined });
                listRuns.mockImplementation(async () => {
                    if (source === 'Workflow Runs') await hold();
                    return page([]);
                });
                try {
                    const { screen, says, push } = await renderNumbers();
                    await started.promise;
                    for (const count of [1, 2, 5]) {
                        await arrive(waitingSessions(count));
                        await vi.waitFor(() => expect(says()).toEqual({ statusLine: 'Open Inbox', attention: 'Inbox', popover: null, tab: 'Needs you' }));
                    }
                    // What waits can be opened meanwhile.
                    await screen.pressByTestIdAsync('home-hub.status.inbox');
                    await screen.pressByTestIdAsync('settings-overview-attention.inbox.action');
                    expect(push.mock.calls).toEqual([['/inbox'], ['/inbox']]);

                    await act(async () => held.resolve());
                    await vi.waitFor(() => expect(says()).toEqual(settled));
                } finally {
                    held.resolve();
                }
            });

            it.each(['holds more Workflow Runs', 'refuses the Workflow Runs'] as const)('stand as far as known when the Home %s, and through a later read', async never => {
                answerSessions();
                listRuns.mockImplementation(async () => {
                    if (never === 'refuses the Workflow Runs') throw new Error('The Home refuses this read');
                    return { ...page([]), nextCursor: 'more-runs' };
                });
                const { says } = await renderNumbers();
                await vi.waitFor(() => expect(says()).toEqual(settled));

                const held = createDeferred<void>();
                const started = createDeferred<void>();
                try {
                    listRuns.mockImplementation(async () => { started.resolve(); await held.promise; return page([]); });
                    await act(async () => publishHomeAccountChange(appliedSnapshot().serverId));
                    await started.promise;
                    await act(async () => { await flushHookEffects(); });
                    expect(says()).toEqual(settled);
                } finally {
                    held.resolve();
                }
            });
        });
    });

    it.each(['accepted', 'refused', 'superseded'] as const)('marks a Workflow failure via Mark all when %s', async outcome => {
        const failure = createWorkflowRunSummaryFixture({
            id: 'unread-workflow', ownerAccountId: 'account-a', origin: { kind: 'direct' }, state: 'failed',
            attentionRequired: true, failureUnseen: true, revision: 3, finishedAt: '2026-01-02T03:04:05.000Z',
        });
        let latest = failure;
        listRuns.mockImplementation(async ({ filter }) => {
            if (filter?.attention !== 'required') return page([]);
            return { ...page([latest]), ...(filter.projection === 'membership' ? { projection: 'membership' as const } : {}) };
        });
        const pending = createDeferred<Response>();
        const acknowledge = (input: FailureSeenRequest) => Response.json({
            runId: input.runId, attentionSeenFailureAt: input.failedAt,
        });
        const write = vi.fn((input: FailureSeenRequest) => {
            if (outcome === 'refused') return Response.json({ error: 'currentness_conflict' }, { status: 409 });
            if (outcome === 'superseded' && input.revision === failure.revision) return pending.promise;
            return acknowledge(input);
        });
        writeWorkflowFailureState = write;
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        const screen = await renderModel(<MountedInboxContent view="updates" />);
        const unread = () => model?.items.filter(item => item.view === 'updates' && !item.read);
        try {
            await vi.waitFor(() => expect(unread()).toEqual([expect.objectContaining({ focus: expect.objectContaining({ id: failure.id }) })]));
            await act(async () => { await model!.markItemOpened(unread()![0]); });
            expect(write).not.toHaveBeenCalled();
            const markAll = 'inbox.ready.mark_all_read';
            await screen.pressByTestIdAsync(markAll);
            const first = { runId: failure.id, revision: failure.revision, failedAt: failure.finishedAt! };
            await vi.waitFor(() => expect(write).toHaveBeenCalledExactlyOnceWith(first));
            if (outcome === 'refused') {
                await vi.waitFor(() => expect(alert).toHaveBeenCalledOnce());
                expect(unread()).toHaveLength(1);
                return;
            }
            if (outcome === 'superseded') {
                latest = { ...failure, revision: 4, finishedAt: '2026-01-03T03:04:05.000Z' };
                await act(async () => storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(latest, null)]));
                await act(async () => { pending.resolve(acknowledge(first)); });
                expect(unread()).toHaveLength(1);
                await screen.pressByTestIdAsync(markAll);
                await vi.waitFor(() => expect(write).toHaveBeenLastCalledWith({
                    runId: latest.id, revision: latest.revision, failedAt: latest.finishedAt,
                }));
            }
            await vi.waitFor(() => expect(unread()).toEqual([]));
            expect(alert).not.toHaveBeenCalled();
        } finally { alert.mockRestore(); await screen.unmount(); }
    });

    it('lists an authored Wait and counts it in Needs you before and after the Home turns Workflows off', async () => {
        const { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture, createWorkflowRunListStorageFixture } =
            await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } =
            await import('@happier-dev/protocol/workflows/workflowStoredContentV1');
        const run = createWorkflowRunSummaryFixture({
            id: 'authored-wait', ownerAccountId: 'account-a', origin: { kind: 'direct' }, state: 'waiting_for_review',
            attentionRequired: true, invocationAttentionRequired: true, heldCount: 1,
        });
        const failure = createWorkflowRunSummaryFixture({
            id: 'unread-failure', ownerAccountId: 'account-a', origin: { kind: 'direct' }, state: 'failed',
            attentionRequired: true, failureUnseen: true,
        });
        const definition = createWorkflowDefinitionFixture({ defaults: {}, blocks: [{ kind: 'wait', id: 'confirm',
            name: 'Confirm the result', document: { text: 'Ready to continue?', references: [], attachments: [] } }] });
        const index = createWorkflowInvocationIndexFixture({ id: 'held-wait', runId: run.id, sequence: '1',
            parentRecordId: 'root', lifecycle: 'waiting_for_review' });
        const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: run.ownerAccountId, runId: run.id,
                recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
                memberOrdinal: index.memberOrdinal, attempt: index.attempt },
            progress: { kind: 'happier.workflow-progress.v1', blockKind: 'wait', logicalInvocationRecordId: index.id,
                attempt: index.attempt, invocationPath: { blockId: 'confirm', scope: [] } },
        }));
        const stored = await createWorkflowRunListStorageFixture({ runs: [run], definition });
        listRuns.mockImplementation(async ({ filter }) => {
            if (filter?.attention !== 'required') return page([]);
            if (filter.projection === 'membership') return { ...page([run, failure]), projection: 'membership' };
            return { ...page([run, failure]), ...stored, runs: [run, failure], heldProgressByRunId: { [run.id]: { index, contentEnvelope } } };
        });
        let badge: InboxSummary | null = null;
        function Badge() { badge = useSharedInboxSummary(); return null; }
        const screen = await renderScreen(<InboxSummaryProvider><Badge /><InboxModelProvider><Probe /></InboxModelProvider></InboxSummaryProvider>);
        const workflowItems = () => model?.items.filter(item => item.source.kind === 'workflow_run');
        const wait = expect.objectContaining({ view: 'needs_you', context: 'Confirm the result',
            focus: expect.objectContaining({ kind: 'workflow_run', id: run.id }) });
        await vi.waitFor(() => {
            expect(workflowItems()).toEqual(expect.arrayContaining([
                wait, expect.objectContaining({ view: 'updates', focus: expect.objectContaining({ id: failure.id }) }),
            ]));
            expect(badge).toMatchObject({ count: 2, needsYouCount: 1 });
        });

        const serverId = appliedSnapshot().serverId;
        readInboxFeatures = async () => Response.json({
            ...inboxHomeFeatures, features: { ...inboxHomeFeatures.features, workflows: { enabled: false } },
        });
        const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        await act(async () => { await getServerFeaturesSnapshot({ serverId, force: true }); });

        await vi.waitFor(() => {
            expect(workflowItems()).toEqual([wait]);
            expect(badge).toMatchObject({ count: 1, needsYouCount: 1 });
        });
        await screen.unmount();
        // Reopening on a cold window must read from the Home with Workflows already off.
        (await import('@/components/workflows/library/workflowLibraryReads')).resetWorkflowLibraryReadsForTests();
        storage.setState({ workflowRunListWindows: {}, workflowRunsById: {} });
        const reopened = await renderModel();
        await vi.waitFor(() => expect(workflowItems()).toEqual([wait]));
        await reopened.unmount();
    });

    it('does not claim caught up after an initial workflow failure, and retries into grouped attention', async () => {
        listRuns.mockRejectedValueOnce(new Error('offline'))
            .mockResolvedValueOnce(page([createWorkflowRunSummaryFixture({ id: 'run-held', state: 'interrupted' })]));
        await renderModel();

        expect(model?.workflowAttention.phase).toBe('failed');
        expect(model?.isLoading).toBe(false);
        expect(model?.showCaughtUp).toBe(false);
        expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'unavailable' } });

        await act(async () => { model?.workflowAttention.retry(); });
        expect(model?.workflowAttention.phase).toBe('loaded');
        expect(model?.workGroups.map((group) => group.key)).toEqual(['run:run-held']);
    });

    it('waits for the first workflow read rather than showing caught up', async () => {
        listRuns.mockImplementation(() => new Promise(() => {}));
        await renderModel();

        expect(model?.workflowAttention.phase).toBe('loading');
        expect(model?.isLoading).toBe(true);
        expect(model?.showCaughtUp).toBe(false);
        expect(await readInbox()).toMatchObject({ ok: true, result: { status: 'loading' } });
    });

    it('keeps known groups during a failed workflow refresh and recovers on retry', async () => {
        listRuns.mockResolvedValueOnce(page([createWorkflowRunSummaryFixture({ id: 'run-held', state: 'interrupted' })]))
            .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(page([]));
        await renderModel();
        const knownGroups = model?.workGroups;

        await act(async () => { model?.workflowAttention.retry(); });
        expect(model?.workflowAttention.refreshFailed).toBe(true);
        expect(model?.workGroups).toBe(knownGroups);
        expect(model?.showCaughtUp).toBe(false);

        await act(async () => { model?.workflowAttention.retry(); });
        expect(model?.workflowAttention.refreshFailed).toBe(false);
        expect(model?.showCaughtUp).toBe(true);
    });

    it('does not treat a failed refresh of a previously empty workflow list as caught up', async () => {
        listRuns.mockResolvedValueOnce(page([])).mockRejectedValueOnce(new Error('offline'));
        await renderModel();
        expect(model?.showCaughtUp).toBe(true);

        await act(async () => { model?.workflowAttention.retry(); });
        expect(model?.workflowAttention.refreshFailed).toBe(true);
        expect(model?.showCaughtUp).toBe(false);
    });

    describe('an approved step that failed (S419)', () => {
        /** The person says yes through the shipped executor, and the Home refuses the effect itself. */
        async function approveRefusedFriendRequest(requestId: string, sessionId?: string) {
            const { serverId } = appliedSnapshot();
            friendRequestRefusal = Response.json({ error: 'provider-required', provider: 'github' }, { status: 400 });
            const artifactId = await createAgentApprovalRequest({ serverId, actionId: 'friends.add',
                actionInput: { uid: 'friend-1' }, actionRequestId: requestId, ...(sessionId ? { defaultSessionId: sessionId } : {}) });
            expect(await decideApprovalAsInbox(serverId, artifactId, 'approve')).toMatchObject({ ok: true, result: { status: 'failed' } });
            return artifactId;
        }
        /** The same failure as another caller's own step would have recorded it. */
        function storeCopyAskedBy(artifactId: string, id: string, origin: Record<string, unknown>) {
            const stored = artifactStore.read(artifactId)!;
            const failed = ApprovalRequestV2Schema.parse(JSON.parse(artifactStore.readPlainBody(artifactId)!));
            const request = ApprovalRequestV2Schema.parse({ ...failed, executionOriginV1: { ...failed.executionOriginV1, ...origin } });
            artifactStore.replaceStoredRow(createPlainArtifactHttpFixture({ id, isDecrypted: true, title: request.summary,
                header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request), headerVersion: 1, bodyVersion: 1,
                seq: stored.seq, createdAt: stored.createdAt, updatedAt: stored.updatedAt }, 'account-a'));
        }
        /** What a reloaded App starts from: no Artifact read yet. */
        async function reload() {
            const initial = Object.fromEntries(Object.entries(storage.getInitialState())
                .filter(([key, value]) => key.startsWith('artifact') && typeof value !== 'function'));
            await act(async () => storage.setState(initial));
        }
        const receipts = () => model!.items.filter(item => item.focus.kind === 'approval');
        let badge: number | null = null;
        function Badge() { badge = useInboxArtifactOpenCount(); return null; }
        const openUpdates = () => renderModel(<><MountedInboxContent view="updates" /><Badge /></>);

        beforeEach(() => listRuns.mockResolvedValue(page([])));

        it('is one Updates row after a fresh load, says why, opens the asking Session and clears with Mark all read', async () => {
            const artifactId = await approveRefusedFriendRequest('asked-in-session', 'run-session');
            await reload();
            let screen = await openUpdates();

            await vi.waitFor(() => expect(receipts()).toHaveLength(1));
            expect(receipts()[0]).toMatchObject({ view: 'updates', read: false,
                focus: { kind: 'approval', id: artifactId } });
            expect(badge).toBe(1);
            const row = `inbox.approval.${artifactId}`;
            await vi.waitFor(() => expect(screen.getTextContent(screen.findByTestId(row)!)).toContain(t('friends.bothMustHaveGithub')));
            // The model calls it what its row does.
            expect(receipts()[0]!.title).not.toBe('');
            expect(screen.getTextContent(screen.findByTestId(row)!)).toContain(receipts()[0]!.title);

            const push = vi.mocked((await import('expo-router')).router.push);
            push.mockClear();
            await screen.pressByTestIdAsync(row);
            expect(push).toHaveBeenCalledExactlyOnceWith(createActivitySurfaceSessionRoute('run-session', receipts()[0]!.focus.serverId));
            // The Session keeps the whole card until it is dismissed, so arriving there does not take it away.
            expect(receipts()).toHaveLength(1);

            await screen.pressByTestIdAsync('inbox.ready.mark_all_read');
            await vi.waitFor(() => expect(receipts()).toEqual([]));
            expect(badge).toBe(0);
            await screen.unmount();
            await reload();
            screen = await openUpdates();
            await vi.waitFor(() => expect(storage.getState().artifacts[artifactId]).toBeDefined());
            expect(receipts()).toEqual([]);
            expect(badge).toBe(0);
        });

        it('opens the request itself and is read by that when no Session asked', async () => {
            const artifactId = await approveRefusedFriendRequest('asked-elsewhere');
            await reload();
            const screen = await openUpdates();
            await vi.waitFor(() => expect(receipts()).toHaveLength(1));
            const { focus } = receipts()[0]!;
            const push = vi.mocked((await import('expo-router')).router.push);
            push.mockClear();
            await screen.pressByTestIdAsync(`inbox.approval.${artifactId}`);
            expect(push).toHaveBeenCalledExactlyOnceWith(resolveInboxItemPageRoute(focus));
            await vi.waitFor(() => expect(receipts()).toEqual([]));
        });

        it('says that the step failed when no reason was recorded', async () => {
            const artifactId = await approveRefusedFriendRequest('asked-in-session', 'run-session');
            const failed = ApprovalRequestV2Schema.parse(JSON.parse(artifactStore.readPlainBody(artifactId)!));
            const unexplained = ApprovalRequestV2Schema.parse({ ...failed,
                execution: { executedAtMs: failed.updatedAtMs, ok: false, errorCode: 'action_failed', error: 'action_failed' } });
            const stored = artifactStore.read(artifactId)!;
            artifactStore.replaceStoredRow(createPlainArtifactHttpFixture({ id: 'unexplained', isDecrypted: true, title: unexplained.summary,
                header: buildApprovalRequestArtifactHeaderV1(unexplained), body: JSON.stringify(unexplained), headerVersion: 1, bodyVersion: 1,
                seq: stored.seq, createdAt: stored.createdAt, updatedAt: stored.updatedAt }, 'account-a'));
            await reload();
            const screen = await openUpdates();
            await vi.waitFor(() => expect(screen.getTextContent(screen.findByTestId('inbox.approval.unexplained')!)).toContain(t('approvals.status.failed')));
        });

        it('leaves a failed step to the Automation or Workflow Run that asked', async () => {
            const artifactId = await approveRefusedFriendRequest('asked-in-session', 'run-session');
            storeCopyAskedBy(artifactId, 'asked-by-automation', { runId: 'automation-run-1', caller: { kind: 'automationRun',
                runId: 'automation-run-1', automationId: 'automation-1', cause: { kind: 'manual', invokedAt: 1 } } });
            storeCopyAskedBy(artifactId, 'asked-by-workflow', { runId: 'workflow-run-1', caller: { kind: 'workflowRun',
                runId: 'workflow-run-1', authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } } });
            await reload();
            await openUpdates();
            await vi.waitFor(() => expect(storage.getState().artifacts['asked-by-workflow']?.body).toBeDefined());
            expect(receipts().map(item => item.focus.id)).toEqual([artifactId]);
            expect(badge).toBe(1);
            // Its body is dropped again when nothing shows it: the row must not come back with it.
            await act(async () => storage.getState().evictArtifactContent(['asked-by-workflow']));
            expect(receipts().map(item => item.focus.id)).toEqual([artifactId]);
        });
    });

    it('snoozes with remindAt and clears it with null through the same Action', async () => {
        listRuns.mockResolvedValue(page([]));
        await renderModel();

        await act(async () => {
            await model?.setReminder(createSessionFixture({ id: 'session-1', serverId: appliedSnapshot().serverId }), 9_000);
            await model?.setReminder(createSessionFixture({ id: 'session-1', serverId: appliedSnapshot().serverId }), null);
        });

        expect(executed).toEqual([
            { actionId: 'session.attention.set', input: { sessionId: 'session-1', remindAt: 9_000, expectedAgentStateVersion: 1 } },
            { actionId: 'session.attention.set', input: { sessionId: 'session-1', remindAt: null } },
        ]);
    });
});
