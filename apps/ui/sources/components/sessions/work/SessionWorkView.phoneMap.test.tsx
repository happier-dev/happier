import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthTokenProvenanceSchema } from '@happier-dev/protocol/auth/authToken';
import { encodeV2SessionListCursorV1 } from '@happier-dev/protocol/sessions/control/contract';
import { SessionListQueryV1Schema } from '@happier-dev/protocol/sessions/listing/query';

import { createDeferred, createMachineFixture, createRenderCommitCounter, createSessionFixture, pressTestInstanceAsync, renderScreen, standardCleanup, useRenderCommitCounter } from '@/dev/testkit';
import { createSessionMessagesFixture, createToolCallMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { createPlainSessionWithDisplayRecordFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { createPlainSessionByIdResponseFixture, createSessionListRenderableSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSocketIoBoundaryStub } from '@/dev/testkit/mocks/socketIo';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createCompactSessionListRowFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { selectSessionReportSubtree } from './reportSubtree';
import { installSessionSubagentCommonModuleMocks } from '@/components/sessions/agents/sessionSubagentTestHelpers';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import type { AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { CurrentSessionPresentationActionInputV1Schema, type CurrentSessionPresentationIntentResultV1 } from '@happier-dev/protocol/sessions';
import type { WorkPieceSource } from './workPieces';
import { createReviewTryItStep } from '@/components/reviews/start/reviewTryItDraft';
import type { PresentationService } from '@happier-dev/plugin-sdk/interactions';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const routerPush = vi.hoisted(() => vi.fn());
const modalAlert = vi.hoisted(() => vi.fn());
const routeParams = vi.hoisted(() => ({ current: {} as Record<string, string> }));
const deviceDimensions = vi.hoisted(() => ({ width: 390, height: 844, scale: 1, fontScale: 1 }));
// External authors use this public service contract; the real host schema and mounted bridge consume it below.
const workIntents = {
    list: { kind: 'work.view.select', view: 'list' },
    map: { kind: 'work.view.select', view: 'map' },
    recent: { kind: 'work.recent.show_more' },
    expand: { kind: 'work.map.expand' },
} satisfies Record<string, Parameters<PresentationService['present']>[0]>;

installSessionSubagentCommonModuleMocks({
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({ spies: { alert: modalAlert } }).module;
    },
    storage: () => vi.importActual<typeof import('@/sync/domains/state/storage')>('@/sync/domains/state/storage'),
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key, params) => key === 'session.transcript.planStepPosition'
            ? `${key}(${String(params?.step)},${String(params?.total)})` : key });
    },
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Dimensions: { get: () => deviceDimensions, addEventListener: () => ({ remove() {} }) },
        });
    },
});
vi.doMock('@/components/ui/text/Text', async () => {
    const actual = await vi.importActual<typeof import('@/components/ui/text/Text')>('@/components/ui/text/Text');
    return { ...actual, Text: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => React.createElement('Text', props, children) };
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: () => '/session/lead', params: () => routeParams.current, router: { push: routerPush } }).module;
});
installDisconnectedServerSocketBoundary();

const { createWorkflowActionHttpTransport } = await import('@/dev/testkit/fixtures/workflowActionHttpTransport');
const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { SurfaceFreshnessLine } = await import('@/components/ui/surfaces/SurfaceFreshnessLine');
const { resolveServerScopedMachine } = await import('@/sync/domains/machines/resolveServerScopedMachine');
const { readMachineActivity } = await import('@/sync/domains/machines/machineActivity');

// Keep the Work producer, launcher, selectors, pane and header publication real.
const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { storage } = await import('@/sync/domains/state/storage');
const { isSessionListRowVisible } = await import('@/sync/domains/session/sessionSurfaceVisibility');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { PaneHeaderSlotProvider, PaneHeaderSlotScope, usePublishedPaneHeaderContent } = await import('@/components/appShell/panes/paneHeaderSlot');
const { PaneHeader } = await import('@/components/appShell/panes/PaneHeader');
const { PaneHeaderActions } = await import('@/components/appShell/panes/PaneHeaderActions');
const { SurfaceStateSizeProvider } = await import('@/components/ui/surfaces/surfaceStateSize');
const { useSessionAgentActivity } = await import('@/hooks/session/useSessionAgentActivity');
const { SessionWorkSourcesProvider, useSessionWorkSources, useSessionWorkSourcesOwner } = await import('./sessionWorkSources');
// The tray loads its real inline body and form lazily. Warm their cold module graph during collection.
await import('@/components/tools/shell/views/ToolInlineBody');
await import('@/components/tools/renderers/workflow/AskUserQuestionView');
const { Item } = await import('@/components/ui/lists/Item');
const { ExpandableItem } = await import('@/components/ui/lists/ExpandableItem');
const { SessionWorkView } = await import('./SessionWorkView');
const { SessionWorkerQuestion } = await import('./SessionWorkerQuestion');
const { groupWorkByState, projectWork } = await import('./workProjection');
const { SessionWorkMapDetailsView } = await import('./SessionWorkMapDetailsView');
const { SessionPresentedSurfacePresentationTarget } = await import('@/components/sessions/companion/presentation/SessionPresentedSurfacePresentationTarget');
const { readSessionPresentationAdapterAtAddress } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
const { createExecutionRunLauncherDetailsTab, createInteractiveExecutionRunDraftDetailsTab, createDiscussionSelectionInteractiveExecutionRunDraftDetailsTab } = await import('@/components/sessions/runs/launcher/executionRunLauncherModel');
// The Run QA sheet is loaded at the first press; here it loads with the file, so no wait depends on how busy the computer is.
await import('@/components/sessions/runs/launcher/reviewExecutionRunLaunchSelection');
const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
const { ensureSessionDraftRepositoryHydrated, resetSessionDraftRepositoryForTests, writeExistingSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');

function PaneProbe(props: Readonly<{ scopeId: string; onPane: (pane: AppPaneScopeApi) => void }>) {
    const pane = useAppPaneScope(props.scopeId);
    React.useLayoutEffect(() => props.onPane(pane), [pane, props.onPane]);
    return null;
}

function WorkHeader() {
    const published = usePublishedPaneHeaderContent('work');
    return <PaneHeader size="large" title="Work" line={published?.line} actions={
        <PaneHeaderActions published={published} title="Work" testID="phone-work-header" />
    } />;
}

function CountedWorkMap(props: Readonly<{ serverId: string; counter: ReturnType<typeof createRenderCommitCounter> }>) {
    // Instrument the Map's real source subscription; the positive control also checks its painted node.
    useSessionWorkSources();
    useRenderCommitCounter(props.counter);
    return <SessionWorkMapDetailsView sessionId="lead" serverId={props.serverId}
        scopeId={createSessionPaneScopeId('lead', props.serverId)} />;
}

function WorkHost(props: Readonly<{ serverId: string; sessionId?: string; onPane?: (pane: AppPaneScopeApi) => void;
    presentationTarget?: boolean; showWork?: boolean; workPresented?: boolean; onRevealComposer?: () => void;
    children?: React.ReactNode; showComposerQuestion?: boolean; leadAsks?: boolean;
    onSources?: (sources: ReturnType<typeof useSessionWorkSourcesOwner>) => void;
    /** The saved pieces of the job, beside what the Session itself shows. */
    pieceSources?: readonly WorkPieceSource[] }>) {
    const sessionId = props.sessionId ?? 'lead';
    const activity = useSessionAgentActivity({ sessionId, serverId: props.serverId });
    const owned = useSessionWorkSourcesOwner({ sessionId, serverId: props.serverId,
        ownerMetadata: storage.getState().sessions[sessionId]?.metadata ?? null, agentActivity: activity });
    const { pieceSources } = props;
    const sources = React.useMemo(() => pieceSources ? { ...owned, projection: projectWork({
        sessionId, reportSessions: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(), agentEntries: [], pieceSources,
        describeAgentStatus: entry => entry.status, describeProgress: () => '',
    }) } : owned, [owned, pieceSources, sessionId]);
    React.useLayoutEffect(() => props.onSources?.(sources), [props.onSources, sources]);
    const scopeId = createSessionPaneScopeId(sessionId, props.serverId);
    const workView = props.showWork !== false ? <SessionWorkView sessionId={sessionId} serverId={props.serverId} scopeId={scopeId} onRevealComposer={props.onRevealComposer} /> : null;
    return <SessionWorkSourcesProvider value={sources}>
        {props.presentationTarget ? <SessionPresentedSurfacePresentationTarget sessionId="lead" serverId={props.serverId}
            presented openBoard={() => ({ status: 'unavailable' })}
            revealBoardItem={() => ({ status: 'unavailable' })} returnToChat={() => ({ status: 'unchanged' })}
            openFullSurface={() => ({ status: 'unavailable' })} /> : null}
        <AppPaneProvider>
            {props.children}
            {props.showComposerQuestion && sources.projection.summary.needsYou > 0 ? (
                <SessionWorkerQuestion scopeId={null} sources={sources} needsYou={groupWorkByState(sources.projection).needsYou}
                    leadAsks={props.leadAsks} />
            ) : null}
            {props.onPane ? <PaneProbe scopeId={scopeId} onPane={props.onPane} /> : null}
            <PaneHeaderSlotProvider>
                <WorkHeader />
                <PaneHeaderSlotScope slotKey="work">
                    <SurfaceStateSizeProvider size="phone">
                        {props.presentationTarget ? (
                            <PluginSurfaceFocusEligibilityProvider active={props.workPresented !== false}>
                                {workView}
                            </PluginSurfaceFocusEligibilityProvider>
                        ) : workView}
                    </SurfaceStateSizeProvider>
                </PaneHeaderSlotScope>
            </PaneHeaderSlotProvider>
        </AppPaneProvider>
    </SessionWorkSourcesProvider>;
}

afterEach(async () => {
    deviceDimensions.width = 390;
    routeParams.current = {};
    await standardCleanup();
});

/**
 * A Session with a turn in flight. An idle Session ends its List row with a quiet time and folds out of the Map
 * (lab `session-A2`), so journeys that need a drawn node use a working one.
 */
function workingTurn() {
    const now = Date.now();
    return { active: true, activeAt: now, presence: 'online', latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now } as const;
}

describe('phone Work List → Map', () => {
    it('reveals Connect for the Map’s refused Crew start and keeps that notice in its own Session', async () => {
        const { SessionRolesV1Schema } = await import('@happier-dev/protocol/prompts/roles/sessionRolesSnapshot');
        const { SessionAgentsLaunchMenu } = await import('@/components/sessions/agents/launch/SessionAgentsLaunchMenu');
        const { publishMachineActivityForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { Modal } = await import('@/modal');
        const { SESSION_SPAWN_NEW_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const actionModule = await import('@/sync/ops/actions/defaultActionExecutor');
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-crew-account.test', serverIdentityId: 'srv_work_crew_account', accountId: 'account',
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                return Response.json({}, { status: 404 });
            },
        });
        const initial = storage.getState();
        const { serverId } = connection;
        const draftScope = getActiveServerAccountScope();
        if (!draftScope) throw new Error('Expected the restored Account draft scope');
        await ensureSessionDraftRepositoryHydrated(draftScope);
        const machine = createMachineFixture({ id: 'machine', active: true, activeAt: Date.now() });
        publishMachineActivityForTest([machine]);
        const roles = SessionRolesV1Schema.parse({
            overrides: {}, sessionRoles: {}, notes: '', crew: { source: { kind: 'account' },
                rows: [{ rowId: 'review', as: 'session', label: 'Reviewer', job: 'Read the change' }] },
        });
        const leadSession = (id: string) => createSessionFixture({ id, serverId, ...workingTurn(),
            metadata: { path: '/repo', host: 'machine', machineId: 'machine', work: { sessionRolesV1: roles } } });
        const child = createSessionFixture({ id: 'existing', serverId, manager: { sessionId: 'lead' }, ...workingTurn() });
        storage.setState({ sessions: { lead: leadSession('lead'), other: leadSession('other'), existing: child },
            machines: { machine }, machineListByServerId: { [serverId]: [machine] }, sessionListRowsByServerId: {} });

        const purpose = { consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' }, purpose: 'gemini' };
        const service = { pluginId: 'happier.agent.gemini', localId: 'gemini-account' };
        const withdrawn = { ok: false, errorCode: 'resource_unavailable', error: 'resource_unavailable', effectAttempted: false,
            details: { code: 'resource_unavailable', purpose, recovery: 'use_own_account_for_start' } } as const;
        const missing = { ok: false, errorCode: 'connected_services_default_unavailable', error: 'connected_services_default_unavailable', effectAttempted: false } as const;
        const started = { ok: true, result: { type: 'success', disposition: 'created', sessionId: 'reviewer',
            executionTarget: { serverId, machineId: 'machine' }, organizationPlacement: { sectionId: null, tagIds: [] },
            initialInput: { status: 'notRequested' } } } as const;
        const createExecutor = actionModule.createDefaultActionExecutor;
        const execute = vi.fn<ReturnType<typeof createExecutor>['execute']>()
            .mockResolvedValueOnce(withdrawn).mockResolvedValueOnce(withdrawn).mockResolvedValueOnce(missing)
            .mockResolvedValueOnce(withdrawn).mockResolvedValueOnce(started);
        const executor = vi.spyOn(actionModule, 'createDefaultActionExecutor').mockImplementation(options => {
            const delegate = createExecutor(options);
            return { ...delegate, execute: (...args) => args[0] === SESSION_SPAWN_NEW_ACTION_ID_V1
                ? execute(...args) : delegate.execute(...args) };
        });
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValueOnce(false).mockResolvedValue(true);
        const show = vi.mocked(Modal.show);
        show.mockClear();
        routerPush.mockClear();
        const screen = await renderScreen(<WorkHost serverId={serverId} />, {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
        });
        try {
            const map = () => screen.findHostByTestId('session-work-map-node-session:existing');
            const noticeId = 'session-crew-pending-row:review.account';
            const start = () => act(async () => { screen.tree.findByType(SessionAgentsLaunchMenu).props.crew.onStart('review'); });
            await pressTestInstanceAsync(screen.findByTestId('session-work-view:map')!);
            expect(map()).not.toBeNull();
            await vi.waitFor(() => expect(screen.tree.findByType(SessionAgentsLaunchMenu).props.crew?.rows[0]?.rowId).toBe('review'));

            await start();
            expect(execute).toHaveBeenCalledTimes(1);
            expect(map()).not.toBeNull();
            expect(routerPush).not.toHaveBeenCalled();

            await start();
            await vi.waitFor(() => expect(screen.findHostByTestId(noticeId)).not.toBeNull());
            expect(map()).toBeNull();
            await screen.update(<WorkHost serverId={serverId} sessionId="other" />);
            expect(screen.findHostByTestId(noticeId)).toBeNull();
            await screen.update(<WorkHost serverId={serverId} />);
            await screen.pressByTestIdAsync(noticeId + '.action');
            const connect = show.mock.calls.find(([config]) => config.chrome?.testID === 'connect-sheet')?.[0];
            const props = connect?.props as import('@/components/settings/connectedServices/setup/ConnectedServiceSetupModal').ConnectSheetContentProps | undefined;
            expect(props?.request).toMatchObject({ service, scope: { serverId, accountId: 'account' }, intent: 'link' });
            await act(async () => props!.onResult({ kind: 'connected', account: { service, accountId: 'personal' } }));

            await start();
            await vi.waitFor(() => expect(routerPush).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('/session/reviewer')));
            expect(execute).toHaveBeenCalledTimes(5);
            expect(execute.mock.calls[4]?.[1]).toMatchObject({ crewRowId: 'review', manager: { sessionId: 'lead' }, useOwnAccountForPurpose: purpose });
        } finally {
            executor.mockRestore();
            confirm.mockRestore();
            await screen.unmount();
            storage.setState(initial, true);
            await connection.dispose();
        }
    });

    it('opens the Steps checklist and counts completed tasks without counting the Goal', async () => {
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-steps.test', serverIdentityId: 'srv_work_steps', accountId: 'account',
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                return Response.json({}, { status: 404 });
            },
        });
        const initial = storage.getState();
        const draftScope = getActiveServerAccountScope();
        if (!draftScope) throw new Error('Expected the restored Account draft scope');
        await ensureSessionDraftRepositoryHydrated(draftScope);
        const serverId = connection.home.id;
        const item = (id: string, kind: 'goal' | 'task' | 'todo', status: 'active' | 'complete' | 'pending', title: string) =>
            ({ id, kind, status, title, origin: 'vendor' as const, updatedAt: 1 });
        const lead = createSessionFixture({ id: 'lead', serverId, metadataLayoutVersion: 1,
            ownerMetadataView: { path: '/repo', host: 'work', sessionWorkStateV1: {
                v: 1, backendId: 'codex', updatedAt: 1, primaryItemId: 'goal',
                items: [item('goal', 'goal', 'active', 'Ship the change'), item('build', 'task', 'complete', 'Build the change'),
                    item('check', 'todo', 'pending', 'Check the outcome')],
            } },
        });
        storage.setState({ sessions: { lead } });
        const screen = await renderScreen(<WorkHost serverId={serverId} />);
        try {
            expect(screen.findHostByTestId('session-work-managed-by')).not.toBeNull();
            expect(screen.findHostByTestId('session-work-state-item-build')).toBeNull();
            const steps = screen.findHostByTestId('session-work-steps');
            expect(steps).not.toBeNull();
            expect(screen.getTextContent()).toContain('session.transcript.planStepPosition(1,2)');
            await pressTestInstanceAsync(steps!);
            expect(screen.findHostByTestId('session-work-state-item-build')).not.toBeNull();
            expect(screen.findHostByTestId('session-work-state-item-check')).not.toBeNull();
            expect(screen.findHostByTestId('session-work-state-item-goal')).toBeNull();
        } finally {
            await screen.unmount();
            storage.setState(initial, true);
            resetSessionDraftRepositoryForTests();
            await connection.dispose();
        }
    });

    it('opens the eligible phone Goal from Work in the exact Chat composer', async () => {
        deviceDimensions.width = 390;
        const { registerSessionComposerPresentationTarget } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
        const { createGoalActionChip } = await import('@/components/sessions/agentInput/definitions/createGoalActionChip');
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        const homeFeatures = createRootLayoutFeaturesResponse({
            features: { encryption: { plaintextStorage: { enabled: true } } },
            capabilities: { serverIdentity: { serverIdentityId: 'srv_work_goal' } },
        });
        const features = {
            ...homeFeatures,
            features: { ...homeFeatures.features, agents: { enabled: true, goals: { enabled: true } } },
        };
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-goal.test', serverIdentityId: 'srv_work_goal', accountId: 'account',
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                return Response.json({}, { status: 404 });
            },
        });
        const initial = storage.getState();
        const serverId = resolveServerProfileScopeIdForIdentifier(connection.home.id);
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const draftScope = getActiveServerAccountScope();
        if (!draftScope) throw new Error('Expected the restored Account draft scope');
        await ensureSessionDraftRepositoryHydrated(draftScope);
        const lead = createSessionFixture({ id: 'lead', serverId });
        const machine = createMachineFixture();
        storage.setState({
            sessions: { lead: { ...lead, metadata: { ...lead.metadata!, flavor: 'codex' } } },
            machines: { [machine.id]: { ...machine, metadata: { ...machine.metadata!, daemonSessionGoalControlsSupported: true } } },
        });
        const screen = await renderScreen(<WorkHost serverId={serverId} />, {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
        });
        try {
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('session-work-goal')).not.toBeNull());
            routerPush.mockClear();
            await screen.pressByTestIdAsync('session-work-goal');
            expect(routerPush).toHaveBeenCalledWith(expect.stringContaining('mobileSurface=chat'));
            const chip = createGoalActionChip({ snapshot: null, editableGoal: true, currentObjective: null });
            let editor: React.ReactNode = null;
            let unregister: () => void = () => {};
            try {
                await act(async () => {
                    unregister = registerSessionComposerPresentationTarget({ serverId, sessionId: 'lead' }, {
                        readRevision: () => 0, replace: () => 0,
                        hasActionChip: key => key === chip.key,
                        openActionChip: key => {
                            if (key !== chip.key || !chip.collapsedContentPopover) return false;
                            const { renderContent } = chip.collapsedContentPopover;
                            editor = typeof renderContent === 'function'
                                ? renderContent({ requestClose: () => {}, maxHeight: 420 })
                                : renderContent;
                            return true;
                        },
                    });
                });
                await screen.update(<WorkHost serverId={serverId} showWork={false}>{editor}</WorkHost>);
                expect(screen.findHostByTestId('session-goal-objective-input')).not.toBeNull();
            } finally {
                await act(async () => unregister());
            }
        } finally {
            await screen.unmount();
            storage.setState(initial, true);
            await connection.dispose();
        }
    });

    it('moves an admitted report into Crew and mounts its own subagents only while expanded', async () => {
        const { SessionRolesV1Schema } = await import('@happier-dev/protocol/prompts/roles/sessionRolesSnapshot');
        const { buildRunScopedExecutionPermissionRequestId } = await import('@happier-dev/protocol/execution/runs/runPrimitives');
        const { buildScopedSessionRouteHref } = await import('@/hooks/session/sessionRouteServerScope');
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-crew.test', serverIdentityId: 'srv_work_crew', accountId: 'account',
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                return Response.json({}, { status: 404 });
            },
        });
        const initial = storage.getState();
        const draftScope = getActiveServerAccountScope();
        if (!draftScope) throw new Error('Expected the restored Account draft scope');
        await ensureSessionDraftRepositoryHydrated(draftScope);
        const { serverId } = connection;
        const lead = createSessionFixture({ id: 'lead', serverId });
        const child = createSessionFixture({ id: 'builder', serverId, manager: { sessionId: 'lead' }, ...workingTurn() });
        lead.metadata = { ...lead.metadata!, work: { sessionRolesV1: SessionRolesV1Schema.parse({
            overrides: {}, sessionRoles: {}, notes: '', crew: {
                source: { kind: 'account' },
                rows: [{ rowId: 'build', as: 'session', label: 'Builder', job: 'Implement the design' }],
            },
        }) } };
        child.metadata = { ...child.metadata!, work: { sessionRolesV1: SessionRolesV1Schema.parse({
            overrides: {}, sessionRoles: {}, notes: '', startedCrewRow: {
                rowId: 'build', title: 'Builder', job: 'Implement the design',
            },
        }) } };
        const createdAt = Date.now();
        const run = createToolCallMessageFixture({ id: 'audit-start', createdAt, tool: {
            id: 'audit-start', name: 'SubAgentRun', state: 'running', input: { runId: 'audit-run', backendId: 'codex' },
            createdAt, startedAt: createdAt, completedAt: null, description: null,
        } });
        storage.setState({
            sessions: { lead, builder: child }, sessionListRowsByServerId: {},
            sessionMessages: { builder: createSessionMessagesFixture({
                messageIdsOldestFirst: [run.id], messagesById: { [run.id]: run }, messagesVersion: 1,
            }) },
        });
        let sources: ReturnType<typeof useSessionWorkSourcesOwner> | undefined;
        const screen = await renderScreen(<WorkHost serverId={serverId} onSources={value => { sources = value; }} />, {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
        });
        try {
            const row = () => screen.findHostByTestId('session-crew-open:session:builder');
            const activity = () => screen.findHostByTestId('session-crew-activity:execution_run:audit-run');
            expect(row()).not.toBeNull();
            expect(screen.findHostByTestId('session-work-state-working')).toBeNull();
            expect(activity()).toBeNull();
            // The Home counts a report the App has not read yet, then the App knows it but not what it is: nobody is
            // called not started until every report is read.
            const pending = () => screen.findHostByTestId('session-crew-pending');
            const show = (sessions: Record<string, typeof lead>) => act(async () => storage.setState({ sessions }));
            const managed = (total: number, archived = 0) => ({ ...lead, managedSessions: {
                total, working: 0, needsYou: 0, stalled: 0, archived, finished: 0, attentionPrimary: null,
            } });
            await show({ lead: managed(1) });
            expect(pending()).toBeNull();
            await show({ lead: managed(1), builder: { ...child, metadata: null } });
            expect(pending()).toBeNull();
            // The Session list's own copy names the report, not the row it is.
            await show({ lead: managed(1), builder: { ...child, metadataProjection: 'displayOnly', metadata: createSessionFixture().metadata } });
            expect(pending()).toBeNull();
            await show({ lead: managed(1, 1) });
            expect(pending()).not.toBeNull();
            await show({ lead, builder: child });
            await pressTestInstanceAsync(row()!);
            expect(activity()).not.toBeNull();
            const requestId = buildRunScopedExecutionPermissionRequestId({
                runId: 'audit-run', controllerOccurrenceId: 'audit', providerRequestId: 'confirm',
            });
            await show({ lead, builder: { ...child, agentState: { requests: {
                [requestId]: {
                    tool: 'AskUserQuestion', kind: 'user_action', source: 'session.needs_you.raise', createdAt,
                    questionV1: { mode: 'wait', type: 'decision', lasting: false }, currentHandler: { kind: 'person' },
                    arguments: { questions: [{ id: 'check', question: 'Review the audit?', selection: 'single',
                        options: [{ id: 'yes', label: 'Yes' }, { id: 'later', label: 'Later' }] }] },
                },
            } } } });
            expect(activity()).not.toBeNull();
            routerPush.mockClear();
            await pressTestInstanceAsync(activity()!);
            expect(routerPush).toHaveBeenLastCalledWith(buildScopedSessionRouteHref({
                sessionId: 'builder', serverId, suffix: '/runs/audit-run',
            }));
            await show({ lead, builder: child });
            await pressTestInstanceAsync(row()!);
            expect(activity()).toBeNull();
            // The lead says its own state, not its member's.
            const leadSign = () => screen.findAll(node => node.props.titleQualifier === 'crews.lead' && node.props.rightElement)[0]?.props.rightElement.props.status;
            expect(sources?.leadStatus?.bucket).not.toBe('working');
            expect(leadSign()).toEqual(sources?.leadStatus);
            await act(async () => storage.setState({ sessions: { ...storage.getState().sessions, lead: { ...lead, ...workingTurn() } } }));
            expect(sources?.leadStatus?.bucket).toBe('working');
            // One that works needs no sign: its helpers under it show that.
            expect(leadSign()).toBeUndefined();
        } finally {
            await screen.unmount();
            storage.setState(initial, true);
            resetSessionDraftRepositoryForTests();
            await connection.dispose();
        }
    });
    it('draws a started member from its own list, says its Crew and Automations, and adds there', async () => {
        const { SessionRolesV1Schema } = await import('@happier-dev/protocol/prompts/roles/sessionRolesSnapshot');
        const { AutomationDefinitionDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
        const { createWorkflowAutomationDetailFixture, selectWorkflowAutomationDetailsFixture, selectWorkflowAutomationListFixture } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
        const { SessionViewerSourceAccountScopeProvider } = await import('@/components/sessions/viewer/SessionViewerSourceAccountScope');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { joinHappierFacts } = await import('@happier-dev/plugin-ui/presentation');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const { Modal } = await import('@/modal');
        const saved = (id: string, scopeSessionId: string, triggerId: string) => AutomationDefinitionDetailSchema.parse({
            ...createWorkflowAutomationDetailFixture({ id, revision: 1, workflowDefinitionId: '3268c335-afd9-4ad3-985f-bff21d3c635e', triggerId }), scopeSessionId });
        const automations = [saved('for-builder', 'builder', '00000000-0000-4000-8000-000000000001'),
            { ...saved('off-for-builder', 'builder', '00000000-0000-4000-8000-000000000002'), enabled: false },
            saved('elsewhere', 'other', '00000000-0000-4000-8000-000000000003')];
        const queries: unknown[] = [];
        const home = createWorkflowActionHttpTransport({ accountId: () => 'account',
            fixtureResponse: async () => ({ ok: true, result: { definitions: [], pluginWorkflows: [] } }) });
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-crew-branch.test', serverIdentityId: 'srv_work_crew_branch', accountId: 'account',
            credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: 'account', tokenEpoch: 0,
                provenance: AuthTokenProvenanceSchema.parse({ v: 1, kind: 'account', authority: 'present_user' }),
            })).toString('base64url')}.signature` },
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (path === '/v3/automations/query') {
                    const raw: unknown = JSON.parse(String(init?.body));
                    queries.push(raw);
                    return Response.json(raw && typeof raw === 'object' && 'details' in raw
                        ? selectWorkflowAutomationDetailsFixture(automations, raw) : selectWorkflowAutomationListFixture(automations, raw));
                }
                return home.fetch(url, init);
            },
        });
        const initial = storage.getState();
        const draftScope = getActiveServerAccountScope();
        if (!draftScope) throw new Error('Expected the restored Account draft scope');
        await ensureSessionDraftRepositoryHydrated(draftScope);
        const { serverId } = connection;
        const withRoles = (session: ReturnType<typeof createSessionFixture>, roles: object) => ({ ...session, metadata: { ...session.metadata!,
            work: { sessionRolesV1: SessionRolesV1Schema.parse({ overrides: {}, sessionRoles: {}, notes: '', ...roles }) } } });
        const build = { rowId: 'build', as: 'session', label: 'Builder', job: 'Build it' };
        const check = { rowId: 'check', as: 'session', label: 'Checker', job: 'Check it', parentRowId: 'build' };
        const test = { rowId: 'test', as: 'session', label: 'Tester', job: 'Test it', parentRowId: 'build' };
        const write = { rowId: 'write', as: 'session', label: 'Writer', job: 'Write it' };
        const release = { kind: 'crew', crewId: 'release', crewName: 'Release crew', revision: { headerVersion: 1, bodyVersion: 1 } };
        const lead = withRoles(createSessionFixture({ id: 'lead', serverId }), { crew: { source: release, rows: [build, write] } });
        // Builder was given two people of its own after it started, and one of them has begun.
        const builder = withRoles(createSessionFixture({ id: 'builder', serverId, manager: { sessionId: 'lead' }, ...workingTurn() }), {
            startedCrewRow: { rowId: 'build', title: 'Builder', job: 'Build it' },
            crew: { source: { kind: 'session_edit', sessionId: 'builder', crew: { ...release, crewName: 'Docs crew' } }, branchRowId: 'build', rows: [build, check, test] },
        });
        const checker = withRoles(createSessionFixture({ id: 'checker', serverId, manager: { sessionId: 'builder' }, ...workingTurn() }), {
            startedCrewRow: { rowId: 'check', title: 'Checker', job: 'Check it' },
        });
        storage.setState({ sessions: { lead, builder, checker }, sessionListRowsByServerId: {} });
        const lifetime = captureActiveServerAccountScopeLifetime();
        const shown = vi.spyOn(Modal, 'show');
        const screen = await renderScreen(<SessionViewerSourceAccountScopeProvider accountLifetime={lifetime}><WorkHost serverId={serverId} /></SessionViewerSourceAccountScopeProvider>, {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
        });
        const row = (testID: string) => screen.findAllByType(Item).find(node => node.props.testID === testID)?.props;
        const add = async (testID: string, id: string) => {
            const menu = screen.findAllByType(DropdownMenu).find(node => node.findAll(child => child.props.testID === testID).length > 0)!;
            await act(async () => { menu.props.onSelect(id); });
            return shown.mock.lastCall![0].props;
        };
        try {
            await vi.waitFor(() => expect(row('session-crew-open:session:builder')?.titleQualifier).toBe(joinHappierFacts('crews.childCount', 'crews.automationCount')));
            // The Account's one answer serves every row; no member asks for its own.
            expect(JSON.stringify(queries)).not.toContain('scopeSessionId');
            expect(row('session-crew-open:session:checker')).toBeUndefined();
            await screen.pressByTestIdAsync('session-crew-open:session:builder');
            expect(row('session-crew-open:session:checker')).toMatchObject({ title: 'Checker', titleQualifier: undefined });
            // Beneath a started member: its own Session takes the row.
            expect(await add('session-crew-add:session:builder', 'subagent')).toMatchObject({
                sessionId: 'builder', as: 'subagent', under: { name: 'Builder' }, usedRoleIds: [], hasChildren: false });
            // Beneath someone who has not started: this Session's own list.
            const sentences = screen.findAllByType(ExpandableItem).filter(node => node.props.testID === 'session-crew-pending');
            await act(async () => { sentences[0]!.props.onExpandedChange(true); });
            await act(async () => { sentences.at(-1)!.props.onExpandedChange(true); });
            expect(await add('session-crew-pending-row:write.add', 'session')).toMatchObject({
                sessionId: 'lead', as: 'session', under: { name: 'Writer', rowId: 'write' } });
            await act(async () => { row('session-crew-pending-row:write')!.onPress(); });
            expect(shown.mock.lastCall![0].props).toMatchObject({ sessionId: 'lead', row: { rowId: 'write' } });
        } finally {
            shown.mockRestore();
            await screen.unmount();
            storage.setState(initial, true);
            resetSessionDraftRepositoryForTests();
            await connection.dispose();
        }
    });
    it('knows its crew after a reload, when only the short list rows of the members were read', async () => {
        const { SessionRolesV1Schema } = await import('@happier-dev/protocol/prompts/roles/sessionRolesSnapshot');
        const { createPlainSessionWithDisplayRecordFixture } = await import('@/dev/testkit/fixtures/sessionDisplayFixtures');
        const { serveAccountHomes } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
        const { createSessionMetadataHttpBoundary } = await import('@/dev/testkit/harness/sessionMetadataHttpBoundary');
        const { createSessionReadBatchHttpBoundary } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
        const { createEmptyAccountBootstrapHttpResponse } = await import('@/dev/testkit/fixtures/accountBootstrapHttpBoundary');
        const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
        await loadSyncSingletonForTests();
        const { sync } = await import('@/sync/syncEngine');
        const members = ['Critic', 'Builder', 'Writer'];
        const work = (roles: object) => ({ sessionRolesV1: SessionRolesV1Schema.parse({ overrides: {}, sessionRoles: {}, notes: '', ...roles }) });
        const metadata = { path: '/work/tidebook', host: 'laptop' };
        const lead = createPlainSessionWithDisplayRecordFixture({ id: 'lead', metadata: { ...metadata, work: work({ crew: {
            source: { kind: 'account' }, rows: members.map(label => ({ rowId: label, as: 'session', label, job: 'Work' })) } }) } });
        const records = [lead, ...members.map(title => createPlainSessionWithDisplayRecordFixture({ id: `s-${title}`, manager: { sessionId: 'lead' },
            metadata: { ...metadata, work: work({ startedCrewRow: { rowId: title, title, job: 'Work' } }) } }))];
        const persisted = createSessionMetadataHttpBoundary(() => ({}));
        for (const record of records) persisted.replaceSession(record.id, record);
        const transport = createSessionReadBatchHttpBoundary(request => request.path === '/v2/sessions'
            ? Response.json({ sessions: records.map(createCompactSessionListRowFixture), hasNext: false, nextCursor: null })
            : persisted.handle(request.url, { method: request.method, headers: request.headers })
                ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined);
        const account = await serveAccountHomes({ homes: [{ key: 'owner', serverUrl: 'https://work-crew-reload.test', accountId: 'account', currentAccount: true }],
            route: request => transport.handle(request) });
        const initial = storage.getState();
        const batches = () => account.httpRequests.filter(request => request.path === '/v2/sessions/read-batch');
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            await account.restoreActiveConnection();
            const { id: serverId, serverUrl } = account.homes.owner!;
            const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
            await ensureSessionDraftRepositoryHydrated(getActiveServerAccountScope()!);
            await sync.refreshSessions({ awaitSessionListHydration: true });
            await sync.ensureSessionVisibleForMessageRoute('lead', { serverId, hydrateMessages: false });
            expect(Object.keys(storage.getState().sessions)).not.toContain('s-Critic');
            const before = batches().length;
            screen = await renderScreen(<WorkHost serverId={serverId} />, {
                wrapper: ({ children }) => <InjectedAuthProvider credentials={credentials}>{children}</InjectedAuthProvider>,
            });
            await waitForHomeGovernance(() => {
                for (const title of members) expect(screen!.findHostByTestId(`session-crew-open:session:s-${title}`)).not.toBeNull();
            });
            // One read for all of them, however many there are, and none for a panel that is opened again.
            expect(batches().length - before).toBe(1);
            await screen.unmount();
            screen = await renderScreen(<WorkHost serverId={serverId} />, {
                wrapper: ({ children }) => <InjectedAuthProvider credentials={credentials}>{children}</InjectedAuthProvider>,
            });
            expect(screen.findHostByTestId('session-crew-open:session:s-Critic')).not.toBeNull();
            expect(batches().length - before).toBe(1);
        } finally {
            await screen?.unmount();
            storage.setState(initial, true);
            resetSessionDraftRepositoryForTests();
            await account.dispose();
        }
    });

    it('submits a blocking Side Conversation question from the parent composer tray', async () => {
        const { buildRunScopedExecutionPermissionRequestId } = await import('@happier-dev/protocol/execution/runs/runPrimitives');
        const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
        const { SOCKET_RPC_EVENTS } = await import('@happier-dev/protocol/socketRpc');
        const { SessionUserActionAnswerRpcParamsV1Schema } = await import('@happier-dev/protocol/sessions/permissions/respondRpcParamsV1');
        const { AgentInputPermissionRequests } = await import('@/components/sessions/agentInput/components/AgentInputPermissionRequests');
        const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
        const { listPendingUserActionRequests } = await import('@/utils/sessions/sessionUtils');
        const answers: unknown[] = [];
        const requests: string[] = [];
        const calls: Array<{ method: string; parameters: string }> = [];
        modalAlert.mockClear();
        const requestId = buildRunScopedExecutionPermissionRequestId({
            runId: 'run_side_conversation', controllerOccurrenceId: 'occurrence', providerRequestId: 'side-conversation-question',
        });
        const turnId = 'worker-turn';
        const createdAt = Date.now();
        const session = createSessionFixture({ id: 'lead', encryptionMode: 'plain', ...workingTurn(), agentState: { requests: {
            [requestId]: {
                tool: 'AskUserQuestion', kind: 'user_action', source: 'session.needs_you.raise', turnId, createdAt,
                questionV1: { mode: 'wait', type: 'decision', lasting: false },
                currentHandler: { kind: 'person' },
                arguments: { questions: [{
                    id: 'format', question: 'Which format should the worker use?', selection: 'single', required: true,
                    options: [{ id: 'plain', label: 'Plain text' }, { id: 'bullets', label: 'Bullets' }],
                }] },
            },
        } } });
        const response = createPlainSessionByIdResponseFixture(session);
        const machineId = session.metadata?.machineId;
        if (!machineId) throw new Error('Expected the parent Session Machine');
        const machine = createPlainMachineRowFixture({ id: machineId, accountId: 'account' });
        const { emitWithAck } = createSocketIoBoundaryStub().socket;
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-run-answer.test', serverIdentityId: 'srv_work_run_answer', accountId: 'account',
            configureSocket(socket) {
                configureConnectedServerSocketBoundary(socket);
                vi.spyOn(socket, 'timeout').mockReturnValue(socket);
                socket.emitWithAck = async (event, payload) => {
                    if (event !== SOCKET_RPC_EVENTS.CALL) return emitWithAck(event, payload);
                    calls.push({ method: payload.method, parameters: typeof payload.params });
                    if (payload.method !== 'lead:' + RPC_METHODS.SESSION_USER_ACTION_ANSWER) {
                        return { ok: true, result: { ok: false, errorCode: 'invalid_parameters' } };
                    }
                    const parsed = SessionUserActionAnswerRpcParamsV1Schema.safeParse(payload.params);
                    if (!parsed.success) return { ok: true, result: { ok: false, errorCode: 'invalid_parameters' } };
                    answers.push(parsed.data);
                    return { ok: true, result: { ok: true } };
                };
            },
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                requests.push(`${init?.method ?? 'GET'} ${path}`);
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (path === '/v2/sessions/lead') return Response.json(response);
                if (path === '/v1/machines') return Response.json([machine]);
                if (path === `/v1/machines/${machineId}`) return Response.json({ machine });
                if (path === '/v1/machines/read-batch' && init?.method === 'POST') {
                    return createMachineReadBatchResponseFixture(init.body, id => id === machineId ? machine : null);
                }
                return null;
            },
        });
        const initial = storage.getState();
        const { serverId } = connection;
        const lead = { ...session, serverId };
        storage.getState().applySessions([lead]);
        const questionRequests = listPendingUserActionRequests(lead, []);
        expect(questionRequests.map(request => request.id)).toEqual([requestId]);
        const screen = await renderScreen(
            <AppPaneProvider>
                <AppSessionTranscriptSourceProvider sessionId="lead" serverId={serverId}>
                    <AgentInputPermissionRequests sessionId="lead" serverId={serverId}
                        metadata={lead.metadata} permissionRequests={[]} questionRequests={questionRequests}
                        permissionLocationsById={new Map()} canApprovePermissions maxHeightPx={300}
                        onContentSizeChange={() => {}} onLayout={() => {}} onScroll={() => {}} />
                </AppSessionTranscriptSourceProvider>
            </AppPaneProvider>, {
                wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
            });
        try {
            await waitForHomeGovernance(() => expect(storage.getState().socketStatus).toBe('connected'));
            const option = await waitForHomeGovernance(() => {
                const choice = screen.findHostByTestId('ask-user-question.option:0:0');
                expect(choice, screen.getTextContent()).toBeTruthy();
                // It takes an answer once the Session's queue was read.
                expect(choice?.props.accessibilityState?.disabled).not.toBe(true);
                return choice;
            });
            await pressTestInstanceAsync(option, 'Plain text');
            const submit = screen.findByTestId('ask-user-question.submit');
            expect(submit, screen.getTextContent()).not.toBeNull();
            expect(submit?.props.accessibilityState?.disabled).not.toBe(true);
            await pressTestInstanceAsync(submit, 'Submit');
            await waitForHomeGovernance(() => {
                const alert = modalAlert.mock.lastCall;
                if (alert) {
                    const technical = alert[2]?.find((button: { quiet?: boolean }) => button.quiet);
                    technical?.onPress?.();
                    const diagnostic = modalAlert.mock.lastCall?.[1];
                    expect.fail(`Question refused before its receipt: ${diagnostic}`);
                }
                expect(answers, JSON.stringify({ requests: [...new Set(requests)], calls })).toEqual([expect.objectContaining({
                    id: requestId, turnId, requestCreatedAt: createdAt, approved: true, answers: { format: ['plain'] },
                })]);
            });
        } finally {
            await screen.unmount();
            storage.setState(initial, true);
            await connection.dispose();
        }
    });
    it('loads the working helper preview when a finished Run comes first', async () => {
        const requested: string[] = [];
        const now = Date.now();
        const session = createSessionFixture({ id: 'lead', encryptionMode: 'plain', ...workingTurn() });
        const lead = { ...session, metadata: { ...session.metadata!, flavor: 'codex' } };
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-preview.test', serverIdentityId: 'srv_work_preview', accountId: 'account',
            request: async url => {
                const route = new URL(String(url));
                if (route.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (route.pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (route.pathname === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (route.pathname === '/v2/sessions/lead') return Response.json(createPlainSessionByIdResponseFixture(lead));
                if (route.searchParams.get('scope') === 'sidechain') {
                    const sidechainId = route.searchParams.get('sidechainId')!;
                    requested.push(sidechainId);
                    const messages = sidechainId === 'helper' ? [{
                        id: 'helper-step', seq: 2, localId: null, sidechainId, createdAt: now, updatedAt: now,
                        content: { t: 'plain', v: { role: 'agent', content: {
                            type: 'acp', agentId: 'codex', data: { type: 'message', message: 'Reading the fixtures', sidechainId },
                        } } },
                    }] : [];
                    return Response.json({ messages, hasMore: false, nextBeforeSeq: null, nextAfterSeq: null });
                }
                return Response.json({}, { status: 404 });
            },
        });
        const initial = storage.getState();
        const { serverId } = connection;
        const draftScope = getActiveServerAccountScope();
        if (!draftScope) throw new Error('Expected the restored Account draft scope');
        await ensureSessionDraftRepositoryHydrated(draftScope);
        const launches = [
            createToolCallMessageFixture({ id: 'finished-launch', createdAt: now, tool: {
                id: 'finished-launch', name: 'SubAgentRun', state: 'completed',
                input: { runId: 'finished', backendId: 'codex' }, result: { status: 'succeeded', sidechainId: 'finished' },
                createdAt: now, startedAt: now, completedAt: now, description: null,
            } }),
            createToolCallMessageFixture({ id: 'helper-launch', createdAt: now, tool: {
                id: JSON.stringify(['helper', 'helper-turn']), name: 'SubAgent', state: 'running',
                input: { sidechainId: 'helper', threadId: 'helper', providerTurnId: 'helper-turn' },
                createdAt: now, startedAt: now, completedAt: null, description: null,
            } }),
        ];
        storage.setState({
            sessions: { lead: { ...lead, serverId } },
            sessionMessages: { lead: createSessionMessagesFixture({
                messageIdsOldestFirst: launches.map(message => message.id),
                messagesById: Object.fromEntries(launches.map(message => [message.id, message])),
                messagesVersion: 1,
            }) },
        });
        storage.getState().applySettingsLocal({ transcriptToolCallsCollapsedPreviewCount: 1 });
        const screen = await renderScreen(<WorkHost serverId={serverId} />, {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
        });
        try {
            expect(screen.findHostByTestId('session-work-state-working')).not.toBeNull();
            expect(screen.findHostByTestId('session-work-state-recent')).not.toBeNull();
            await waitForHomeGovernance(() => expect([...new Set(requested)]).toEqual(['helper']));
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Reading the fixtures'));
        } finally {
            await screen.unmount();
            storage.setState(initial, true);
            await connection.dispose();
        }
    });

    it('keeps a Run that asks in the list and shows its question where the person answers', async () => {
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-run-question.test', serverIdentityId: 'srv_work_run_question', accountId: 'account',
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                return Response.json({}, { status: 404 });
            },
        });
        const initial = storage.getState();
        const { serverId } = connection;
        const draftScope = getActiveServerAccountScope();
        if (!draftScope) throw new Error('Expected the restored Account draft scope');
        await ensureSessionDraftRepositoryHydrated(draftScope);
        const { buildRunScopedExecutionPermissionRequestId } = await import('@happier-dev/protocol/execution/runs/runPrimitives');
        const runId = 'run_side_conversation';
        const requestId = buildRunScopedExecutionPermissionRequestId({ runId, controllerOccurrenceId: 'occurrence', providerRequestId: 'format-question' });
        const createdAt = Date.now();
        const key = `agent:execution_run:${runId}`;
        const lead = createSessionFixture({ id: 'lead', serverId, ...workingTurn() });
        const run = createToolCallMessageFixture({ id: 'run-launch', createdAt, tool: {
            id: 'run-launch', name: 'SubAgentRun', state: 'running', input: { runId, backendId: 'codex' },
            createdAt, startedAt: createdAt, completedAt: null, description: null,
        } });
        storage.setState({ sessions: { lead }, sessionMessages: {
            lead: createSessionMessagesFixture({ messageIdsOldestFirst: [run.id], messagesById: { [run.id]: run }, messagesVersion: 1 }),
        } });
        const screen = await renderScreen(<WorkHost serverId={serverId} showComposerQuestion />, {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
        });
        try {
            expect(screen.findHostByTestId('session-work-state-working')).not.toBeNull();
            await act(async () => {
                storage.getState().applySessions([{ ...lead, agentState: { requests: {
                    [requestId]: {
                        tool: 'AskUserQuestion', kind: 'user_action', source: 'session.needs_you.raise', createdAt, turnId: 'side-turn',
                        questionV1: { mode: 'wait', type: 'decision', lasting: false },
                        currentHandler: { kind: 'person' },
                        arguments: { questions: [{ id: 'format', question: 'Which format should the worker use?', selection: 'single',
                            options: [{ id: 'text', label: 'Plain text' }, { id: 'bullets', label: 'Bullets' }] }] },
                    },
                } } }]);
            });
            // Its row stays in the one list, and the question is asked once, above the message field.
            expect(screen.findHostByTestId('session-work-state-needsYou')).toBeNull();
            expect(screen.findHostByTestId('session-work-state-working')).not.toBeNull();
            expect(screen.findHostByTestId(`session-work-needs-you:${key}`)).not.toBeNull();
            expect(screen.findHostByTestId(`session-work-needs-you-prompts:${key}`)).not.toBeNull();
        } finally {
            await screen.unmount();
            storage.setState(initial, true);
        }
    });

    it('selects the second waiting worker and answers its original Run request before returning to the Session helper', async () => {
        const { buildRunScopedExecutionPermissionRequestId } = await import('@happier-dev/protocol/execution/runs/runPrimitives');
        const { buildScopedSessionRouteHref } = await import('@/hooks/session/sessionRouteServerScope');
        const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
        const { SOCKET_RPC_EVENTS } = await import('@happier-dev/protocol/socketRpc');
        const { SessionUserActionAnswerRpcParamsV1Schema } = await import('@happier-dev/protocol/sessions/permissions/respondRpcParamsV1');
        const answers: unknown[] = [];
        const requests: string[] = [];
        const calls: Array<{ method: string; parameters: string }> = [];
        const runId = 'run_side_conversation';
        const requestId = buildRunScopedExecutionPermissionRequestId({
            runId, controllerOccurrenceId: 'occurrence', providerRequestId: 'side-conversation-question',
        });
        const turnId = 'worker-turn';
        const createdAt = Date.now();
        const session = createSessionFixture({ id: 'lead', encryptionMode: 'plain', ...workingTurn(), agentState: { requests: {
            [requestId]: {
                tool: 'AskUserQuestion', kind: 'user_action', source: 'session.needs_you.raise', turnId, createdAt,
                questionV1: { mode: 'wait', type: 'decision', lasting: false },
                currentHandler: { kind: 'person' },
                arguments: { questions: [{
                    id: 'format', question: 'Which format should the worker use?', selection: 'single', required: true,
                    options: [{ id: 'plain', label: 'Plain text' }, { id: 'bullets', label: 'Bullets' }],
                }] },
            },
        } } });
        const response = createPlainSessionByIdResponseFixture(session);
        const machineId = session.metadata?.machineId;
        if (!machineId) throw new Error('Expected the parent Session Machine');
        const machine = createPlainMachineRowFixture({ id: machineId, accountId: 'account' });
        const { emitWithAck } = createSocketIoBoundaryStub().socket;
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-selected-question.test', serverIdentityId: 'srv_work_selected_question', accountId: 'account',
            configureSocket(socket) {
                configureConnectedServerSocketBoundary(socket);
                vi.spyOn(socket, 'timeout').mockReturnValue(socket);
                socket.emitWithAck = async (event, payload) => {
                    if (event !== SOCKET_RPC_EVENTS.CALL) return emitWithAck(event, payload);
                    calls.push({ method: payload.method, parameters: typeof payload.params });
                    if (payload.method !== 'lead:' + RPC_METHODS.SESSION_USER_ACTION_ANSWER) {
                        return { ok: true, result: { ok: false, errorCode: 'invalid_parameters' } };
                    }
                    const parsed = SessionUserActionAnswerRpcParamsV1Schema.safeParse(payload.params);
                    if (!parsed.success) return { ok: true, result: { ok: false, errorCode: 'invalid_parameters' } };
                    answers.push(parsed.data);
                    return { ok: true, result: { ok: true } };
                };
            },
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                requests.push(`${init?.method ?? 'GET'} ${path}`);
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (path === '/v2/sessions/lead') return Response.json(response);
                if (path === '/v1/machines') return Response.json([machine]);
                if (path === `/v1/machines/${machineId}`) return Response.json({ machine });
                if (path === '/v1/machines/read-batch' && init?.method === 'POST') {
                    return createMachineReadBatchResponseFixture(init.body, id => id === machineId ? machine : null);
                }
                return null;
            },
        });
        const initial = storage.getState();
        const { serverId } = connection;
        const lead = { ...session, serverId };
        const helperKey = 'session:question-helper';
        const runKey = `agent:execution_run:${runId}`;
        const intermediate = createSessionFixture({ id: 'intermediate-helper', serverId, manager: { sessionId: lead.id }, ...workingTurn() });
        const helper = createSessionFixture({ id: 'question-helper', serverId, manager: { sessionId: intermediate.id },
            ...workingTurn(), agentState: { requests: {
                'helper-question': {
                    ...session.agentState!.requests![requestId]!,
                    arguments: { questions: [{ id: 'format', question: 'Where should the helper put the result?',
                        selection: 'single', options: [{ id: 'here', label: 'Here' }, { id: 'there', label: 'There' }] }] },
                },
            } },
        });
        const run = createToolCallMessageFixture({ id: 'run-launch', createdAt, tool: {
            id: 'run-launch', name: 'SubAgentRun', state: 'running', input: { runId, backendId: 'codex' },
            createdAt, startedAt: createdAt, completedAt: null, description: null,
        } });
        const onRevealComposer = vi.fn();
        const draftScope = getActiveServerAccountScope();
        if (!draftScope) throw new Error('Expected the restored Account draft scope');
        await ensureSessionDraftRepositoryHydrated(draftScope);
        storage.getState().applySessions([lead, intermediate, helper]);
        storage.setState({ sessionMessages: {
            lead: createSessionMessagesFixture({ messageIdsOldestFirst: [run.id], messagesById: { [run.id]: run }, messagesVersion: 1 }),
        } });
        // On a phone Work and the chat are two screens of the Session, each with its own Work sources.
        const view = (leadAsks: boolean) => <>
            <WorkHost serverId={serverId} onRevealComposer={onRevealComposer} />
            <WorkHost serverId={serverId} showWork={false} showComposerQuestion leadAsks={leadAsks} />
        </>;
        const screen = await renderScreen(view(false),
            { wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider> });
        try {
            expect(screen.findHostByTestId(`session-work-needs-you-prompts:${helperKey}`)).not.toBeNull();
            const runRow = screen.findByTestId(`session-work-row:${runKey}`)
                ?? screen.findByTestId(`session-subagent-row:execution_run:${runId}`);
            expect(runRow).not.toBeNull();
            // The lead's own message field already asks the Run's question: a helper's waits until its row is pressed.
            await screen.update(view(true));
            expect(screen.findHostByTestId(`session-work-needs-you-prompts:${helperKey}`)).toBeNull();
            await screen.pressByTestIdAsync(`session-work-row:${helperKey}`);
            expect(screen.findHostByTestId(`session-work-needs-you-prompts:${helperKey}`)).not.toBeNull();
            expect(screen.findHostByTestId('session-work-needs-you-next')).toBeNull();
            await screen.update(view(false));
            onRevealComposer.mockClear();
            await pressTestInstanceAsync(runRow!);
            expect(onRevealComposer).toHaveBeenCalledOnce();
            expect(screen.findHostByTestId(`session-work-needs-you-prompts:${runKey}`)).not.toBeNull();
            const option = await waitForHomeGovernance(() => {
                const choice = screen.findHostByTestId('ask-user-question.option:0:0');
                expect(choice).not.toBeNull();
                // It takes an answer once the Session's queue was read.
                expect(choice?.props.accessibilityState?.disabled).not.toBe(true);
                return choice!;
            });
            await pressTestInstanceAsync(option, 'Plain text');
            await screen.pressByTestIdAsync(`session-work-needs-you-fold:${runKey}`);
            await screen.pressByTestIdAsync(`session-work-needs-you-fold:${runKey}`);
            await screen.pressByTestIdAsync('session-work-needs-you-next');
            expect(screen.findHostByTestId(`session-work-needs-you-prompts:${helperKey}`)).not.toBeNull();
            await screen.pressByTestIdAsync('session-work-needs-you-next');
            await waitForHomeGovernance(() => {
                const submit = screen.findHostByTestId('ask-user-question.submit');
                expect(submit).not.toBeNull();
                expect(submit?.props.accessibilityState?.disabled).not.toBe(true);
            });
            await screen.pressByTestIdAsync('ask-user-question.submit');
            await waitForHomeGovernance(() => expect(answers, JSON.stringify({ requests: [...new Set(requests)], calls }))
                .toEqual([expect.objectContaining({ id: requestId, turnId, requestCreatedAt: createdAt,
                    approved: true, answers: { format: ['plain'] } })]));
            await act(async () => storage.getState().applySessions([{ ...lead, agentState: { requests: {} } }]));
            expect(screen.findHostByTestId(`session-work-needs-you-prompts:${helperKey}`)).not.toBeNull();

            const blocked = createSessionFixture({ id: 'blocked-helper', serverId, manager: { sessionId: 'lead' },
                active: false, activeAt: createdAt - 3_600_000, presence: undefined, viewer: createSessionViewerFixture(),
                pendingCount: 1, pendingBlockedCount: 0, pendingFromOthersCount: 1,
                metadata: { path: '/repo', host: 'devbox', lifecycleState: 'stopped', lifecycleStateSince: createdAt - 1_000 },
            });
            await act(async () => storage.getState().applySessions([blocked]));
            routerPush.mockClear();
            await screen.pressByTestIdAsync('session-work-row:session:blocked-helper');
            expect(routerPush).toHaveBeenCalledExactlyOnceWith(buildScopedSessionRouteHref({ sessionId: blocked.id, serverId }));
            expect(onRevealComposer).toHaveBeenCalledOnce();
        } finally {
            await screen.unmount();
            storage.setState(initial, true);
            await connection.dispose();
        }
    });

    it.each(['phone', 'desktop'] as const)('carries the line to whoever leads through every view of a job where the chat is another screen: %s', async device => {
        deviceDimensions.width = device === 'phone' ? 390 : 1400;
        const connection = await restoreServerAccountForTest({
            serverUrl: `https://work-line-${device}.test`, serverIdentityId: `srv_work_line_${device}`, accountId: 'account',
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                return Response.json({}, { status: 404 });
            },
        });
        const initial = storage.getState();
        const { serverId } = connection;
        await ensureSessionDraftRepositoryHydrated(getActiveServerAccountScope()!);
        storage.setState({ sessions: { lead: createSessionFixture({ id: 'lead', serverId }) }, sessionListRowsByServerId: {} });
        const letter: WorkPieceSource['ref'] = { kind: 'task', ownerAccountId: 'account', taskId: 'letter' };
        const pieceSources: readonly WorkPieceSource[] = [
            { ref: letter, title: 'The text of the letter', href: '/tasks/letter', classification: { state: 'started' }, workerKeys: [] },
            { ref: { ...letter, taskId: 'day' }, title: 'Send it on a chosen day', href: '/tasks/day', classification: { state: 'unstarted' }, workerKeys: [], blockedBy: [{ ownerAccountId: 'account', taskId: 'letter' }] },
        ];
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { SessionViewerSourceAccountScopeProvider } = await import('@/components/sessions/viewer/SessionViewerSourceAccountScope');
        const screen = await renderScreen(<SessionViewerSourceAccountScopeProvider accountLifetime={captureActiveServerAccountScopeLifetime()}>
            <WorkHost serverId={serverId} pieceSources={pieceSources} />
        </SessionViewerSourceAccountScopeProvider>, {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
        });
        try {
            for (const view of ['list', 'board', 'flow', 'map', 'timeline']) {
                await screen.pressByTestIdAsync(`session-work-view:${view}`);
                expect([view, screen.findByTestId('work-message') !== null]).toEqual([view, device === 'phone']);
            }
            if (device !== 'phone') return;
            const line = () => screen.findByTestId('work-message.input')?.props.value;
            const write = (patch: Parameters<typeof writeExistingSessionDraft>[0]['patch']) => act(async () =>
                writeExistingSessionDraft({ scope: getActiveServerAccountScope()!, sessionId: 'lead', patch }));
            await write({ text: 'Begin with the letter' });
            expect(line()).toBe('Begin with the letter');
            // The line only writes to whoever leads, so what the chat holds for a helper must not stand in it.
            await write({ routing: { recipient: { mode: 'manual', recipient: { kind: 'execution_run', runId: 'run', label: 'Scout' } } } });
            expect(line()).toBe('');
        } finally {
            await screen.unmount();
            storage.setState(initial, true);
            resetSessionDraftRepositoryForTests();
            await connection.dispose();
        }
    });

    it('settles Map and commits nothing for unrelated Session arrivals', async () => {
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-map-counts.test', serverIdentityId: 'srv_work_map_counts', accountId: 'account',
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                return Response.json({}, { status: 404 });
            },
        });
        const initial = storage.getState();
        const serverId = connection.serverId;
        const draftScope = getActiveServerAccountScope();
        if (!draftScope) throw new Error('Expected the restored Account draft scope');
        await ensureSessionDraftRepositoryHydrated(draftScope);
        const lead = createSessionFixture({ id: 'lead', serverId });
        lead.metadata = { ...lead.metadata!, work: { sessionRolesV1: {
            overrides: {}, sessionRoles: {}, notes: '', startedCrewRow: { rowId: 'lead', title: 'Release crew', job: '' },
        } } };
        const child = createSessionListRenderableSessionFixture({ id: 'mapped-child', serverId, manager: { sessionId: 'lead' }, ...workingTurn() });
        const unrelated = Array.from({ length: 1_000 }, (_, i) => createSessionFixture({ id: `unrelated-${i}`, serverId }));
        storage.setState({ sessions: { lead, ...Object.fromEntries(unrelated.map(session => [session.id, session])) },
            sessionListRowsByServerId: { [serverId]: { [child.id]: child } } });
        const counts = createRenderCommitCounter();
        const mapCounts = createRenderCommitCounter();
        const screen = await renderScreen(<React.Profiler id="work-map" onRender={counts.commit}>
            <WorkHost serverId={serverId} presentationTarget>
                <CountedWorkMap serverId={serverId} counter={mapCounts} />
            </WorkHost>
        </React.Profiler>, {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
        });
        try {
            await screen.pressByTestIdAsync('session-work-wide-view:map');
            expect(screen.findHostByTestId('session-work-map-details-node-session:mapped-child')).not.toBeNull();
            // The lead goes by its Crew row's name, as it does in the list.
            expect(screen.getTextContent()).toContain('Release crew');
            expect(mapCounts.read().commits).toBeGreaterThan(0);
            counts.reset();
            await act(async () => {
                readSessionPresentationAdapterAtAddress({ serverId, sessionId: 'lead' })?.apply(workIntents.map);
            });
            expect(screen.findHostByTestId('session-work-map-node-session:mapped-child')).not.toBeNull();
            // The switch stands in the pane itself, so another view publishes nothing to the pane's header.
            expect(counts.read().commits).toBe(1);
            // Count the real Map subtree: other Work leaves have independent lifecycle updates.
            mapCounts.reset();
            for (let index = 0; index < 100; index++) {
                await act(async () => {
                    const current = storage.getState();
                    selectSessionReportSubtree(current.sessions, 'lead', connection.home.id, current.sessionListRowsByServerId);
                    storage.setState(state => ({ sessions: { ...state.sessions,
                        [unrelated[index]!.id]: { ...unrelated[index]!, seq: index + 1 },
                    } }));
                });
            }
            expect(mapCounts.read()).toEqual({ renders: 0, commits: 0 });
            await act(async () => {
                storage.setState({ sessionListRowsByServerId: { [serverId]: {
                    [child.id]: { ...child, metadata: { ...child.metadata!, name: 'Updated report' } },
                } } });
            });
            expect(screen.getTextContent()).toContain('Updated report');
            const detailNode = screen.findHostByTestId('session-work-map-details-node-session:mapped-child');
            expect(JSON.stringify(detailNode?.props.accessibilityLabel)).toContain('Updated report');
            expect(mapCounts.read().commits).toBeGreaterThan(0);
        } finally {
            await screen.unmount();
            storage.setState(initial, true);
            await connection.dispose();
        }
    });

    it.each(['phone', 'desktop'] as const)('applies author intents to the mounted Work view on %s, retains disclosure across view switches, and retires on unmount', async device => {
        deviceDimensions.width = device === 'phone' ? 390 : 1400;
        const connection = await restoreServerAccountForTest({
            serverUrl: `https://work-presentation-${device}.test`, serverIdentityId: `srv_work_presentation_${device}`, accountId: 'account',
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                return Response.json({}, { status: 404 });
            },
        });
        const initial = storage.getState();
        const serverId = connection.home.id;
        const draftScope = getActiveServerAccountScope();
        if (!draftScope) throw new Error('Expected the restored Account draft scope');
        await ensureSessionDraftRepositoryHydrated(draftScope);
        const lead = createSessionFixture({ id: 'lead', serverId });
        const children = Array.from({ length: 6 }, (_, i) => createSessionFixture({ id: `child-${i}`, serverId,
            manager: { sessionId: 'lead' }, latestTurnStatus: 'completed' }));
        const mappedChild = createSessionFixture({ id: 'mapped-child', serverId, manager: { sessionId: 'lead' }, ...workingTurn() });
        storage.setState({ sessions: { lead, [mappedChild.id]: mappedChild, ...Object.fromEntries(children.map(child => [child.id, child])) }, sessionListRowsByServerId: {} });
        let pane: AppPaneScopeApi | undefined;
        const screen = await renderScreen(<WorkHost serverId={serverId} presentationTarget onPane={next => { pane = next; }} />, {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
        });
        const apply = async (raw: unknown) => {
            const { intent } = CurrentSessionPresentationActionInputV1Schema.parse({ intent: raw });
            let result: CurrentSessionPresentationIntentResultV1 | undefined;
            await act(async () => { result = readSessionPresentationAdapterAtAddress({ serverId, sessionId: 'lead' })?.apply(intent); });
            return result;
        };
        try {
            const scroll = screen.findHostByTestId('session-work-scroll');
            // This Session has no Goal editor, including when Work is opened directly on a phone.
            expect(screen.getTextContent()).not.toContain('session.workState.goal.title');
            // Seven at work open with their Board; what this Session was last shown as stays its own.
            expect(screen.findByTestId('session-work-board-scope')).not.toBeNull();
            await screen.pressByTestIdAsync('session-work-view:list');
            expect(screen.findByTestId('session-work-state-recent-more')).not.toBeNull();
            expect(await apply(workIntents.recent)).toEqual({ status: 'applied' });
            expect(screen.findByTestId('session-work-state-recent-more')).toBeNull();
            expect(await apply(workIntents.recent)).toEqual({ status: 'unchanged' });
            await screen.pressByTestIdAsync('session-work-view:board');
            expect(screen.findByTestId('session-work-board-card:session:mapped-child')).not.toBeNull();
            expect(screen.findHostByTestId('session-work-scroll')).toBe(scroll);
            expect(await apply(workIntents.map)).toEqual({ status: 'applied' });
            // Finished leaves intentionally fold out of Map; the unfinished child's real node proves the view switched.
            expect(screen.findHostByTestId('session-work-map-node-session:mapped-child')).not.toBeNull();
            expect(screen.findHostByTestId('session-work-scroll')).toBe(scroll);
            expect(await apply(workIntents.map)).toEqual({ status: 'unchanged' });
            await screen.update(<WorkHost serverId={serverId} presentationTarget workPresented={false} />);
            expect(await apply(workIntents.list)).toEqual({ status: 'unavailable' });
            await screen.update(<WorkHost serverId={serverId} presentationTarget onPane={next => { pane = next; }} />);
            expect(await apply(workIntents.map)).toEqual({ status: 'unchanged' });
            expect(await apply(workIntents.expand)).toEqual({ status: device === 'phone' ? 'unavailable' : 'applied' });
            if (device === 'desktop') {
                expect(pane?.scopeState?.details?.tabs.some(tab => tab.key === 'sessionWorkMap:lead')).toBe(true);
                // Expansion lends the Map to Details; the sidebar shows its List meanwhile.
                expect(screen.findByTestId('session-work-map-node-session:mapped-child')).toBeNull();
                expect(await apply(workIntents.list)).toEqual({ status: 'unchanged' });
                await act(async () => { pane!.closeDetails(); });
                expect(screen.findHostByTestId('session-work-map-node-session:mapped-child')).not.toBeNull();
                expect(await apply(workIntents.map)).toEqual({ status: 'unchanged' });
                expect(screen.findHostByTestId('session-work-scroll')).toBe(scroll);

                expect(await apply(workIntents.list)).toEqual({ status: 'applied' });
                expect(await apply(workIntents.expand)).toEqual({ status: 'applied' });
                expect(screen.findByTestId('session-work-map-node-session:mapped-child')).toBeNull();
                await act(async () => { pane!.closeDetailsTab('sessionWorkMap:lead'); });
                // The Session keeps one choice for both places: the Map that was open wide stays the pane's view.
                expect(screen.findHostByTestId('session-work-map-node-session:mapped-child')).not.toBeNull();
                expect(await apply(workIntents.list)).toEqual({ status: 'applied' });
                expect(screen.findByTestId('session-work-map-node-session:mapped-child')).toBeNull();

                // Selecting another Details tab unmounts the expanded Map and restores the prior Map.
                expect(await apply(workIntents.map)).toEqual({ status: 'applied' });
                expect(await apply(workIntents.expand)).toEqual({ status: 'applied' });
                await act(async () => { pane!.openDetailsTab(createExecutionRunLauncherDetailsTab('plan'), { intent: 'pinned' }); });
                expect(screen.findHostByTestId('session-work-map-node-session:mapped-child')).not.toBeNull();
                // Asking for sidebar Map takes it back rather than showing it twice.
                expect(await apply(workIntents.expand)).toEqual({ status: 'applied' });
                expect(await apply(workIntents.map)).toEqual({ status: 'applied' });
                expect(pane?.scopeState?.details?.tabs.some(tab => tab.key === 'sessionWorkMap:lead')).toBe(false);
                expect(screen.findHostByTestId('session-work-map-node-session:mapped-child')).not.toBeNull();
            } else {
                expect(screen.findHostByTestId('session-work-map-node-session:mapped-child')).not.toBeNull();
            }
            await screen.pressByTestIdAsync('session-work-view:list');
            expect(screen.findByTestId('session-work-state-recent-more')).toBeNull();
            expect(screen.findHostByTestId('session-work-scroll')).toBe(scroll);
            await screen.update(<WorkHost serverId={serverId} presentationTarget showWork={false} />);
            expect(await apply(workIntents.map)).toEqual({ status: 'unavailable' });
            expect(await apply(workIntents.recent)).toEqual({ status: 'unavailable' });
            expect(readSessionPresentationAdapterAtAddress({ serverId: 'other-home', sessionId: 'lead' })).toBeNull();
        } finally {
            await screen.unmount();
            storage.setState(initial, true);
            resetSessionDraftRepositoryForTests();
            await connection.dispose();
        }
    });
    it('reopens every retained start in the shared contextual Run destination on phone', async () => {
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://phone-work-draft.test', serverIdentityId: 'srv_phone_work_draft', accountId: 'account',
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                return Response.json({}, { status: 404 });
            },
        });
        const initial = storage.getState();
        const serverId = connection.home.id;
        const draftScope = getActiveServerAccountScope();
        if (!draftScope) throw new Error('Expected the restored Account draft scope');
        await ensureSessionDraftRepositoryHydrated(draftScope);
        storage.setState({ sessions: { lead: createSessionFixture({ id: 'lead', serverId }) }, sessionListRowsByServerId: {} });
        let pane: AppPaneScopeApi | undefined;
        const screen = await renderScreen(<WorkHost serverId={serverId} onPane={next => { pane = next; }} />, {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
        });
        try {
            // A phone has no Details tab beside the Session: an unsent start lives in the Session draft and
            // its Run page, the same page "New agent conversation" opens, so reopening lands there.
            const conversation = createInteractiveExecutionRunDraftDetailsTab();
            const plan = createExecutionRunLauncherDetailsTab('plan');
            const secondOpinion = createExecutionRunLauncherDetailsTab('review', { roleId: 'second_opinion', title: 'Second opinion' });
            // A draft started from selected Discussion messages is its own draft, keyed by its correlation.
            const discussionSource = {
                kind: 'discussion' as const, serverId, discussionId: 'discussion_1',
                messageIds: ['message_1'], draftCorrelationId: 'selection_1',
            };
            const discussion = createDiscussionSelectionInteractiveExecutionRunDraftDetailsTab({ source: discussionSource, sessionId: 'lead', initialText: 'Investigate this' });
            const otherDiscussion = createDiscussionSelectionInteractiveExecutionRunDraftDetailsTab({
                source: { ...discussionSource, messageIds: ['message_2'], draftCorrelationId: 'selection_2' }, sessionId: 'lead', initialText: 'Investigate another selection',
            });
            await act(async () => {
                for (const [key, text] of [
                    ['conversation', 'Plain conversation draft'],
                    ['discussion:selection_1', 'First Discussion draft'],
                    ['discussion:selection_2', 'Second Discussion draft'],
                ]) {
                    writeExistingSessionDraft({ scope: draftScope, sessionId: 'lead', patch: { executionRunLauncher: { key: key!, patch: { text } } } });
                }
                pane!.openDetailsTab(discussion, { intent: 'pinned' });
                pane!.openDetailsTab(otherDiscussion, { intent: 'pinned' });
                pane!.openDetailsTab(conversation, { intent: 'pinned' });
                pane!.openDetailsTab(plan, { intent: 'pinned' });
                pane!.openDetailsTab(secondOpinion, { intent: 'pinned' });
            });
            expect(screen.findByTestId(`session-work-start-draft:${discussion.key}`)?.props.accessibilityLabel).toContain('First Discussion draft');
            expect(screen.findByTestId(`session-work-start-draft:${otherDiscussion.key}`)?.props.accessibilityLabel).toContain('Second Discussion draft');
            const { SessionAgentsLaunchMenu } = await import('@/components/sessions/agents/launch/SessionAgentsLaunchMenu');
            routerPush.mockClear();
            await act(async () => screen.tree.findByType(SessionAgentsLaunchMenu).props.launcher.openRun('review', {
                roleId: 'second_opinion', title: secondOpinion.title,
            }));
            expect(pane!.scopeState?.details.activeTabKey).toBe(secondOpinion.key);
            expect(routerPush).not.toHaveBeenCalled();
            for (const tab of [conversation, plan, secondOpinion, discussion, otherDiscussion]) {
                await screen.pressByTestIdAsync(`session-work-start-draft:${tab.key}`);
                expect(pane!.scopeState?.details.activeTabKey).toBe(tab.key);
                expect(routerPush).not.toHaveBeenCalled();
            }
            expect(pane!.scopeState?.details.tabs.find(tab => tab.key === discussion.key)?.resource)
                .toEqual(discussion.resource);
            await act(async () => pane!.closeDetailsTab(conversation.key));
            for (const [key, preview] of [
                ['conversation', 'Plain conversation draft'],
                [discussion.key, 'First Discussion draft'],
                [otherDiscussion.key, 'Second Discussion draft'],
            ]) {
                expect(screen.findByTestId(`session-work-start-draft:${key}`)?.props.accessibilityLabel).toContain(preview);
            }
            routerPush.mockClear();
            await screen.pressByTestIdAsync('session-work-start-draft:conversation');
            expect(pane!.scopeState?.details.activeTabKey).toBe(conversation.key);
            expect(routerPush).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
            storage.setState(initial, true);
            await connection.dispose();
        }
    });

    it('leads from a member start refused for its missing folder to the folder field of that member', async () => {
        const { SessionRolesV1Schema } = await import('@happier-dev/protocol/prompts/roles/sessionRolesSnapshot');
        const { SessionAgentsLaunchMenu } = await import('@/components/sessions/agents/launch/SessionAgentsLaunchMenu');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { SessionViewerSourceAccountScopeProvider } = await import('@/components/sessions/viewer/SessionViewerSourceAccountScope');
        const { publishMachineActivityForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { Modal } = await import('@/modal');
        const leadMachine = createMachineFixture({ id: 'lead-machine', activeAt: Date.now() });
        const memberMachine = createMachineFixture({ id: 'member-machine', activeAt: Date.now() });
        const machines = [leadMachine, memberMachine];
        const machineRows = machines.map(machine => createPlainMachineRowFixture({ id: machine.id, accountId: 'account', machine }));
        let leadResponse: ReturnType<typeof createPlainSessionByIdResponseFixture> | undefined;
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-crew-folder.test', serverIdentityId: 'srv_work_crew_folder', accountId: 'account',
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (path === '/v2/sessions/lead' && leadResponse) return Response.json(leadResponse);
                if (path === '/v1/machines') return Response.json(machineRows);
                if (path === '/v1/machines/read-batch' && init?.method === 'POST') {
                    return createMachineReadBatchResponseFixture(init.body, id => machineRows.find(machine => machine.id === id) ?? null);
                }
                const machine = machineRows.find(row => path === `/v1/machines/${row.id}`);
                return machine ? Response.json({ machine }) : null;
            },
        });
        const initial = storage.getState();
        const { serverId } = connection;
        const draftScope = getActiveServerAccountScope();
        if (!draftScope) throw new Error('Expected the restored Account draft scope');
        await ensureSessionDraftRepositoryHydrated(draftScope);
        publishMachineActivityForTest(machines);
        const roles = SessionRolesV1Schema.parse({ overrides: {}, sessionRoles: {}, notes: '', crew: { source: { kind: 'account' }, rows: [
            { rowId: 'review', as: 'session', label: 'Reviewer', job: 'Read the change' },
            { rowId: 'build', as: 'session', label: 'Builder', job: 'Check the build',
                setup: { kind: 'custom', setup: { placement: { fixed: { serverId, machineId: memberMachine.id } } } } },
        ] } });
        const lead = createSessionFixture({ id: 'lead', serverId, ...workingTurn(),
            metadata: { path: '/repo', host: 'lead-machine', machineId: leadMachine.id, flavor: 'codex', work: { sessionRolesV1: roles } } });
        leadResponse = createPlainSessionByIdResponseFixture(lead);
        storage.setState({ sessions: { lead }, machines: { [leadMachine.id]: leadMachine, [memberMachine.id]: memberMachine },
            machineListByServerId: { [serverId]: machines }, sessionListRowsByServerId: {} });
        const show = vi.mocked(Modal.show);
        show.mockClear();
        modalAlert.mockClear();
        const wrapper = ({ children }: React.PropsWithChildren) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>;
        const screen = await renderScreen(<SessionViewerSourceAccountScopeProvider accountLifetime={captureActiveServerAccountScopeLifetime()}>
            <WorkHost serverId={serverId} />
        </SessionViewerSourceAccountScopeProvider>, { wrapper });
        try {
            await vi.waitFor(() => expect(screen.tree.findByType(SessionAgentsLaunchMenu).props.crew?.rows).toHaveLength(2));
            await act(async () => { screen.tree.findByType(SessionAgentsLaunchMenu).props.crew.onStart('build'); });
            await vi.waitFor(() => expect(modalAlert).toHaveBeenCalledOnce());
            const [, reason, buttons] = modalAlert.mock.calls[0]!;
            expect(reason).toBe('crews.memberFolderRequired');
            await act(async () => { buttons.find((button: { text: string }) => button.text === 'crews.openSetup').onPress(); });
            const opened = show.mock.lastCall![0];
            expect(opened.props).toMatchObject({ sessionId: 'lead', row: { rowId: 'build' } });
            const sheet = await renderScreen(React.createElement(opened.component, { ...opened.props, onClose: () => {}, setChrome: () => {} }), { wrapper });
            expect(sheet.findHostByTestId('crew.row.build.setup.custom.placement.directory')?.props.value).toBe('');
            await sheet.unmount();
        } finally {
            await screen.unmount();
            storage.setState(initial, true);
            await connection.dispose();
        }
    });

    it('opens a Subagent row of the crew in the Runs launcher, offers it again after it ran, and reopens its unsent text as that row', async () => {
        const { SessionRolesV1Schema } = await import('@happier-dev/protocol/prompts/roles/sessionRolesSnapshot');
        const { SessionAgentsLaunchMenu } = await import('@/components/sessions/agents/launch/SessionAgentsLaunchMenu');
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-crew-start.test', serverIdentityId: 'srv_work_crew_start', accountId: 'account',
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                return Response.json({}, { status: 404 });
            },
        });
        const initial = storage.getState();
        const serverId = connection.home.id;
        const draftScope = getActiveServerAccountScope();
        if (!draftScope) throw new Error('Expected the restored Account draft scope');
        await ensureSessionDraftRepositoryHydrated(draftScope);
        const lead = createSessionFixture({ id: 'lead', serverId });
        lead.metadata = { ...lead.metadata!, work: { sessionRolesV1: SessionRolesV1Schema.parse({
            overrides: {}, sessionRoles: {}, notes: '', crew: { source: { kind: 'account' },
                rows: [{ rowId: 'scout', as: 'subagent', label: 'Scout', job: 'Read CI failures' }] },
        }) } };
        const createdAt = Date.now();
        const run = createToolCallMessageFixture({ id: 'scout-start', createdAt, tool: {
            id: 'scout-start', name: 'SubAgentRun', state: 'completed', createdAt, startedAt: createdAt, completedAt: createdAt, description: null,
            input: { runId: 'scout-run', backendId: 'codex', launchOrigin: { kind: 'session', sessionId: 'lead', crewRowId: 'scout' } },
        } });
        storage.setState({ sessions: { lead }, sessionListRowsByServerId: {}, sessionMessages: { lead: createSessionMessagesFixture({
            messageIdsOldestFirst: [run.id], messagesById: { [run.id]: run }, messagesVersion: 1,
        }) } });
        let pane: AppPaneScopeApi | undefined;
        const screen = await renderScreen(<WorkHost serverId={serverId} onPane={next => { pane = next; }} />, {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
        });
        try {
            routerPush.mockClear();
            const scoutTab = createExecutionRunLauncherDetailsTab('delegate', { crewRowId: 'scout', title: 'Scout' });
            const opened = () => pane!.scopeState?.details.tabs.find(tab => tab.key === pane!.scopeState?.details.activeTabKey);
            const crew = screen.tree.findByType(SessionAgentsLaunchMenu).props.crew;
            // It already ran, so no row waits for a first start.
            expect(screen.findHostByTestId('session-crew-pending')).toBeNull();
            // A Subagent stands in the tree as a Session does: the same row, hanging from its lead.
            expect(screen.findAllByType(Item).find(row => row.props.testID === 'session-subagent-row:execution_run:scout-run')?.props)
                .toMatchObject({ title: 'Scout', treeGuide: { continues: [], last: true } });
            expect(crew.rows.map((row: { rowId: string }) => row.rowId)).toEqual(['scout']);
            await act(async () => crew.onStart('scout'));
            expect(opened()).toMatchObject({ key: scoutTab.key, title: 'Scout', resource: { kind: 'executionRunLauncher', intent: 'delegate', crewRowId: 'scout' } });
            await act(async () => {
                writeExistingSessionDraft({ scope: draftScope, sessionId: 'lead', patch: { executionRunLauncher: { key: 'crew-row:scout', patch: { text: 'Read the last run' } } } });
                pane!.closeDetailsTab(scoutTab.key);
            });
            await screen.pressByTestIdAsync('session-work-start-draft:crew-row:scout');
            expect(opened()).toMatchObject({ key: scoutTab.key, title: 'Scout', resource: { crewRowId: 'scout' } });
            expect(routerPush).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
            storage.setState(initial, true);
            resetSessionDraftRepositoryForTests();
            await connection.dispose();
        }
    });

    it('lists a start whose unsent text no tab shows, reopens it on the phone, and drops it once cleared', async () => {
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://phone-work-retained.test', serverIdentityId: 'srv_phone_work_retained', accountId: 'account',
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                return Response.json({}, { status: 404 });
            },
        });
        const initial = storage.getState();
        const serverId = connection.home.id;
        const draftScope = getActiveServerAccountScope();
        if (!draftScope) throw new Error('Expected the restored Account draft scope');
        await ensureSessionDraftRepositoryHydrated(draftScope);
        storage.setState({ sessions: { lead: createSessionFixture({ id: 'lead', serverId }) }, sessionListRowsByServerId: {} });
        const screen = await renderScreen(<WorkHost serverId={serverId} />, {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
        });
        try {
            expect(screen.findByTestId('session-work-start-draft:plan')).toBeFalsy();
            await act(async () => writeExistingSessionDraft({ scope: draftScope, sessionId: 'lead', patch: { executionRunLauncher: { key: 'plan', patch: { text: 'Plan the migration' } } } }));
            // The row says what the draft says, so a person can tell which unsent start it is.
            expect(screen.getTextContent()).toContain('Plan the migration');
            await act(async () => writeExistingSessionDraft({ scope: draftScope, sessionId: 'lead', patch: { executionRunLauncher: { key: 'plan', patch: { text: 'Plan the   rollout first\nand a second line' } } } }));
            expect(screen.getTextContent()).toContain('Plan the rollout first');
            expect(screen.getTextContent()).not.toContain('second line');
            routerPush.mockClear();
            await screen.pressByTestIdAsync('session-work-start-draft:plan');
            expect(routerPush).not.toHaveBeenCalled();
            expect(screen.findByTestId('session-work-start-draft:execution-run-launcher:plan')).toBeTruthy();
            await act(async () => writeExistingSessionDraft({ scope: draftScope, sessionId: 'lead', patch: { executionRunLauncher: { key: 'plan', patch: { text: '' } } } }));
            expect(screen.findByTestId('session-work-start-draft:plan')).toBeFalsy();
            // An unsent Run QA is listed like any other start, and opens again as its sheet.
            const fillRunQa = (instructions: string) => act(async () => writeExistingSessionDraft({ scope: draftScope, sessionId: 'lead', patch: { executionRunLauncher: { key: 'run-qa', patch: { selection: {
                identity: { correlationId: 'qa-draft', inputLocalId: 'qa-input' }, actionInput: { steps: [{ ...createReviewTryItStep(), instructions }] } } } } } }));
            await fillRunQa('Save and reload.');
            expect(screen.getTextContent()).toContain('reviewWalkthrough.start.tryIt.runQa');
            expect(screen.getTextContent()).toContain('Save and reload.');
            const { Modal } = await import('@/modal');
            const show = vi.mocked(Modal.show);
            show.mockClear();
            await screen.pressByTestIdAsync('session-work-start-draft:run-qa');
            await vi.waitFor(() => expect(show).toHaveBeenCalledOnce());
            expect(show.mock.lastCall![0].props).toMatchObject({ sessionId: 'lead', serverId: draftScope.serverId, runQa: true });
            expect(routerPush).not.toHaveBeenCalled();
            expect(screen.getTextContent()).toContain('Save and reload.');
            await fillRunQa('');
            expect(screen.findByTestId('session-work-start-draft:run-qa')).toBeFalsy();
        } finally {
            await screen.unmount();
            storage.setState(initial, true);
            resetSessionDraftRepositoryForTests();
            await connection.dispose();
        }
    });

    it('renders the same qualified children across a cold credential binding and a settled repeat', async () => {
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://phone-work-map.test', serverIdentityId: 'srv_phone_work_map', accountId: 'account',
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                return Response.json({}, { status: 404 });
            },
        });
        const initial = storage.getState();
        const serverId = connection.home.id;
        const lead = createSessionFixture({ id: 'lead', serverId });
        const draftScope = getActiveServerAccountScope();
        if (!draftScope) throw new Error('Expected the restored Account draft scope');
        await ensureSessionDraftRepositoryHydrated(draftScope);
        const child = createSessionFixture({ id: 'child', serverId, manager: { sessionId: lead.id }, ...workingTurn() });
        const foreign = createSessionFixture({ id: 'foreign', serverId: 'another-home', manager: { sessionId: lead.id } });
        storage.setState({ sessions: { lead, child, foreign }, sessionListRowsByServerId: {} });
        const credentials = createDeferred<void>();
        let pendingReads = 0;
        // Credential storage is an external boundary. Restoration is complete; hold only the
        // mounted consumers' cold reads so the first view switch overlaps their publication.
        const credentialRead = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementation(async () => {
            pendingReads++;
            await credentials.promise;
            return connection.credentials;
        });
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            screen = await renderScreen(<WorkHost serverId={serverId} />, {
                wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
            });
            expect(pendingReads).toBeGreaterThan(0);
            const switchView = async (view: 'list' | 'map') => {
                const tab = screen!.findByTestId(`session-work-view:${view}`);
                expect(tab).not.toBeNull();
                await pressTestInstanceAsync(tab!);
            };
            await switchView('map');
            expect(screen.findHostByTestId('session-work-map-node-session:child')).not.toBeNull();
            expect(screen.findHostByTestId('session-work-map-node-session:foreign')).toBeNull();
            await act(async () => { credentials.resolve(); await credentials.promise; });
            await switchView('list');
            await switchView('map');
            expect(screen.findHostByTestId('session-work-map-node-session:child')).not.toBeNull();
            expect(screen.findHostByTestId('session-work-map-node-session:foreign')).toBeNull();
        } finally {
            credentialRead.mockRestore();
            credentials.resolve();
            await screen?.unmount();
            storage.setState(initial, true);
            await connection.dispose();
        }
    }, 180_000);
});

describe('Work pane after a child was archived', () => {
    it('keeps live child content demanded by a visible expanded Map when Work is covered', async () => {
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-map-demand.test', serverIdentityId: 'srv_work_map_demand', accountId: 'account',
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                return Response.json({}, { status: 404 });
            },
        });
        const initial = storage.getState();
        const serverId = connection.home.id;
        const draftScope = getActiveServerAccountScope();
        if (!draftScope) throw new Error('Expected the restored Account draft scope');
        await ensureSessionDraftRepositoryHydrated(draftScope);
        const lead = createSessionFixture({ id: 'lead', serverId });
        const child = createSessionFixture({ id: 'mapped-child', serverId, manager: { sessionId: lead.id }, ...workingTurn() });
        storage.setState({ sessions: { lead, [child.id]: child }, sessionListRowsByServerId: {} });
        const work = (mapPresented: boolean) => <WorkHost serverId={serverId} presentationTarget workPresented={false}>
            <PluginSurfaceFocusEligibilityProvider active={mapPresented}>
                <SessionWorkMapDetailsView sessionId={lead.id} serverId={serverId} scopeId={createSessionPaneScopeId(lead.id, serverId)} />
            </PluginSurfaceFocusEligibilityProvider>
        </WorkHost>;
        const screen = await renderScreen(work(true), {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
        });
        try {
            await screen.pressByTestIdAsync('session-work-wide-view:map');
            expect(screen.findHostByTestId('session-work-map-details-node-session:mapped-child')).not.toBeNull();
            expect(isSessionListRowVisible(child.id, serverId, 'session')).toBe(true);
            await screen.update(work(false));
            expect(isSessionListRowVisible(child.id, serverId, 'session')).toBe(false);
        } finally {
            await screen.unmount();
            storage.setState(initial, true);
            await connection.dispose();
        }
    }, 180_000);

    it.each(['phone', 'desktop'] as const)('stops a multi-page archive visit while covered on %s', async device => {
        deviceDimensions.width = device === 'phone' ? 390 : 1400;
        const firstPage = createDeferred<void>();
        const cursors: Array<string | null> = [];
        const requests: string[] = [];
        const page2 = encodeV2SessionListCursorV1('page-2');
        const page3 = encodeV2SessionListCursorV1('page-3');
        let firstSignal: AbortSignal | null | undefined;
        const emptyPage = { sessions: [], hasNext: false, nextCursor: null,
            attentionHasNext: false, attentionNextCursor: null };
        const features = createRootLayoutFeaturesResponse({
            features: { sessions: { enabled: true, filteredListing: { enabled: true } },
                encryption: { plaintextStorage: { enabled: true } } },
            capabilities: { serverIdentity: { serverIdentityId: 'srv_work_archive_pages' } },
        });
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-archive-pages.test', serverIdentityId: 'srv_work_archive_pages', accountId: 'account',
            configureSocket: configureConnectedServerSocketBoundary,
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                requests.push(path);
                if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
                if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
                if (path === '/v2/sessions' || path === '/v1/sessions') return Response.json(emptyPage);
                if (path === '/v2/sessions/query') {
                    const query = SessionListQueryV1Schema.parse(JSON.parse(String(init?.body)));
                    if (query.storage === 'archived' && query.underSessionId === 'lead') {
                        const cursor = query.cursor ?? null;
                        cursors.push(cursor);
                        if (cursors.length === 1) {
                            firstSignal = init?.signal;
                            await firstPage.promise;
                        }
                        const nextCursor = cursor === null ? page2 : cursor === page2 ? page3 : null;
                        return Response.json({ ...emptyPage, hasNext: nextCursor !== null, nextCursor });
                    }
                    return Response.json(emptyPage);
                }
                return Response.json({}, { status: 404 });
            },
        });
        const initial = storage.getState();
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        const serverId = resolveServerProfileScopeIdForIdentifier(connection.home.id);
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const draftScope = getActiveServerAccountScope();
        if (!draftScope) throw new Error('Expected the restored Account draft scope');
        await ensureSessionDraftRepositoryHydrated(draftScope);
        storage.setState({ sessions: { lead: createSessionFixture({ id: 'lead', serverId }) }, sessionListRowsByServerId: {},
            sessionMessages: { lead: createSessionMessagesFixture({ isLoaded: true }) } });
        const work = (presented: boolean) => <WorkHost serverId={serverId} presentationTarget workPresented={presented} />;
        const screen = await renderScreen(work(true), {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
        });
        try {
            await waitForHomeGovernance(() => expect(storage.getState().socketStatus).toBe('connected'));
            await waitForHomeGovernance(() => expect(cursors, requests.join(', ')).toEqual([null]));
            await screen.update(work(false));
            await act(async () => firstPage.resolve());
            await waitForHomeGovernance(() => expect(firstSignal?.aborted).toBe(true));
            expect(cursors).toEqual([null]);
            await screen.update(work(true));
            await waitForHomeGovernance(() => expect(cursors).toEqual([null, null, page2, page3]));
            await screen.update(work(false));
            expect(cursors).toHaveLength(4);
        } finally {
            firstPage.resolve();
            await screen.unmount();
            storage.setState(initial, true);
            await connection.dispose();
        }
    }, 180_000);

    it('shows a cold archive read failure and retries for the archived child', async () => {
        deviceDimensions.width = 390;
        let fail = true;
        let successfulReads = 0;
        const child = createPlainSessionWithDisplayRecordFixture({
            id: 'archived-child', active: false, archivedAt: 2, manager: { sessionId: 'lead' },
        });
        const queryChild = createCompactSessionListRowFixture({ ...child, viewer: createSessionViewerFixture() });
        const emptyPage = { sessions: [], hasNext: false, nextCursor: null,
            attentionHasNext: false, attentionNextCursor: null };
        const features = createRootLayoutFeaturesResponse({
            features: { sessions: { enabled: true, filteredListing: { enabled: true } },
                encryption: { plaintextStorage: { enabled: true } } },
            capabilities: { serverIdentity: { serverIdentityId: 'srv_work_archive_retry' } },
        });
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-archive-retry.test', serverIdentityId: 'srv_work_archive_retry', accountId: 'account',
            configureSocket: configureConnectedServerSocketBoundary,
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
                if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
                if (path === '/v2/sessions' || path === '/v1/sessions') return Response.json(emptyPage);
                if (path === '/v2/sessions/archived-child') return Response.json({ session: child });
                if (path === '/v2/sessions/query') {
                    const query = SessionListQueryV1Schema.parse(JSON.parse(String(init?.body)));
                    if (query.storage === 'archived' && query.underSessionId === 'lead') {
                        if (fail) return Response.json({}, { status: 503 });
                        successfulReads += 1;
                        return Response.json({ ...emptyPage, sessions: [queryChild] });
                    }
                    return Response.json(emptyPage);
                }
                return Response.json({}, { status: 404 });
            },
        });
        const initial = storage.getState();
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        const serverId = resolveServerProfileScopeIdForIdentifier(connection.home.id);
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const draftScope = getActiveServerAccountScope();
        if (!draftScope) throw new Error('Expected the restored Account draft scope');
        await ensureSessionDraftRepositoryHydrated(draftScope);
        storage.setState({ sessions: { lead: createSessionFixture({ id: 'lead', serverId }) }, sessionListRowsByServerId: {},
            sessionMessages: { lead: createSessionMessagesFixture({ isLoaded: true }) } });
        const screen = await renderScreen(<WorkHost serverId={serverId} presentationTarget workPresented />, {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
        });
        try {
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('session-work-archive-failed-action')).not.toBeNull());
            expect(screen.findHostByTestId('session-work-empty')).toBeNull();
            fail = false;
            await screen.pressByTestIdAsync('session-work-archive-failed-action');
            await waitForHomeGovernance(() => expect(successfulReads).toBeGreaterThan(0));
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('session-work-state-archived')).not.toBeNull());
            expect(screen.findHostByTestId('session-work-archive-failed-action')).toBeNull();
        } finally {
            await screen.unmount();
            storage.setState(initial, true);
            await connection.dispose();
        }
    }, 180_000);

    it('says the archived child exists instead of inviting a first start, and offers it back', async () => {
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-archived-child.test', serverIdentityId: 'srv_work_archived_child', accountId: 'account',
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                return Response.json({}, { status: 404 });
            },
        });
        const initial = storage.getState();
        const serverId = connection.home.id;
        const draftScope = getActiveServerAccountScope();
        if (!draftScope) throw new Error('Expected the restored Account draft scope');
        await ensureSessionDraftRepositoryHydrated(draftScope);
        const lead = createSessionFixture({ id: 'lead', serverId });
        // The empty invitation is only said once the Session's transcript has loaded.
        storage.setState({ sessions: { lead }, sessionListRowsByServerId: {}, sessionMessages: { lead: createSessionMessagesFixture({ isLoaded: true }) } });
        const work = (presented: boolean) => <WorkHost serverId={serverId} presentationTarget workPresented={presented} />;
        const screen = await renderScreen(work(true), {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
        });
        try {
            // A Session that never started anything keeps its invitation.
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('session-work-empty')).not.toBeNull());
            expect(screen.findHostByTestId('session-work-state-archived')).toBeNull();

            const child = createSessionFixture({ id: 'old-child', serverId, manager: { sessionId: lead.id }, ...workingTurn() });
            await act(async () => storage.setState({ sessions: { lead, [child.id]: child } }));
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('session-work-view:map')).not.toBeNull());
            await screen.pressByTestIdAsync('session-work-view:map');
            expect(screen.findHostByTestId('session-work-map-node-session:old-child')).not.toBeNull();

            const archivedChild = createSessionFixture({ id: child.id, serverId, manager: { sessionId: lead.id }, archivedAt: 1_000 });
            const archived = [archivedChild, ...Array.from({ length: 5 }, (_, index) => createSessionFixture({
                id: `old-child-${index}`, serverId, manager: { sessionId: lead.id }, archivedAt: 1_000,
            }))];
            await act(async () => storage.setState({ sessions: { lead, ...Object.fromEntries(archived.map(child => [child.id, child])) } }));
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('session-work-state-archived')).not.toBeNull());
            expect(screen.findHostByTestId('session-work-empty')).toBeNull();
            expect(screen.findHostByTestId('session-work-unarchive:old-child')).not.toBeNull();
            // The archived row names itself from its own content: the pane demands it like the sidebar does.
            const demandCount = () => archived.filter(child => isSessionListRowVisible(child.id, serverId, 'session')).length;
            expect(demandCount()).toBe(3);
            await screen.pressByTestIdAsync('session-work-state-archived-more');
            expect(demandCount()).toBe(6);
            await screen.update(work(false));
            expect(demandCount()).toBe(0);
            await screen.update(work(true));
            expect(demandCount()).toBe(6);
            expect(screen.findHostByTestId('session-work-state-archived-more')).toBeNull();
            // Nothing live to switch between, so no List | Map (the desktop header follows the same rule).
            expect(screen.findHostByTestId('session-work-view:list')).toBeNull();
            // The header line counts it, where it used to say nothing was started.
            expect(screen.getTextContent()).toContain('sessionWork.subtitle.archived');
            expect(screen.getTextContent()).not.toContain('sessionWork.subtitle.nothingStarted');

            await act(async () => storage.setState({ sessions: { lead, [child.id]: child } }));
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('session-work-map-node-session:old-child')).not.toBeNull());
        } finally {
            await screen.unmount();
            storage.setState(initial, true);
            resetSessionDraftRepositoryForTests();
            await connection.dispose();
        }
    }, 180_000);
});

describe('Work pane Managed by row', () => {
    it('says a top-level session is Top level and opens Put under from that row', async () => {
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-managed-by.test', serverIdentityId: 'srv_work_managed_by', accountId: 'account',
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                return Response.json({}, { status: 404 });
            },
        });
        const initial = storage.getState();
        const serverId = connection.home.id;
        const draftScope = getActiveServerAccountScope();
        if (!draftScope) throw new Error('Expected the restored Account draft scope');
        await ensureSessionDraftRepositoryHydrated(draftScope);
        const { Modal } = await import('@/modal');
        const show = vi.spyOn(Modal, 'show');
        storage.setState({ sessions: { lead: createSessionFixture({ id: 'lead', serverId }) }, sessionListRowsByServerId: {},
            sessionMessages: { lead: createSessionMessagesFixture({ isLoaded: true }) } });
        const screen = await renderScreen(<WorkHost serverId={serverId} />, {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
        });
        try {
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('session-work-managed-by')).not.toBeNull());
            expect(screen.getTextContent()).toContain('entityDragDrop.keyboard.topLevel');
            const managedBy = screen.findByTestId('session-work-managed-by');
            expect(managedBy).not.toBeNull();
            await pressTestInstanceAsync(managedBy!);
            expect(show).toHaveBeenCalledWith(expect.objectContaining({ props: { sessionId: 'lead', serverId } }));
        } finally {
            show.mockRestore();
            await screen.unmount();
            storage.setState(initial, true);
            resetSessionDraftRepositoryForTests();
            await connection.dispose();
        }
    }, 180_000);
});

describe('Work pane while its machine is not answering', () => {
    it('keeps the last-known rows under one line with the honest time and a Retry that asks the Home again', async () => {
        const requested: string[] = [];
        let runReadFails = false;
        const run = createWorkflowRunSummaryFixture({ id: '11111111-1111-4111-8111-111111111111', ownerAccountId: 'account',
            machineId: 'm1', origin: { kind: 'direct', originSessionId: 'lead' } });
        const boundary = createWorkflowActionHttpTransport({ accountId: () => 'account', fixtureResponse: async (actionId, input) => ({
            ok: true, result: actionId === 'workflow.run.list'
                ? { runs: input.attention ? [] : [run], metadataByRunId: input.attention ? {} : {
                    [run.id]: { kind: 'available', value: { title: 'Retained workflow' } },
                } }
                : { definitions: [], pluginWorkflows: [] },
        }) });
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-machine-offline.test', serverIdentityId: 'srv_work_machine_offline', accountId: 'account',
            configureSocket: configureConnectedServerSocketBoundary,
            credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: 'account', tokenEpoch: 0,
                provenance: AuthTokenProvenanceSchema.parse({ v: 1, kind: 'account', authority: 'present_user' }),
            })).toString('base64url')}.signature` },
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                requested.push(path);
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {
                    experiments: true, featureToggles: { automations: true },
                } }, version: 1 });
                if (path === '/v1/machines') {
                    return Response.json({}, { status: 503 });
                }
                if (path === '/v3/automations/runs/workflow-storage' && runReadFails) return Response.json({}, { status: 503 });
                return boundary.fetch(url, init);
            },
        });
        const initial = storage.getState();
        const serverId = connection.home.id;
        const draftScope = getActiveServerAccountScope();
        if (!draftScope) throw new Error('Expected the restored Account draft scope');
        await ensureSessionDraftRepositoryHydrated(draftScope);
        const lastHeartbeat = Date.now() - 20 * 60_000;
        const machine = createMachineFixture({ id: 'm1', active: false, activeAt: lastHeartbeat });
        const metadata = { machineId: 'm1', path: '/repo', host: 'host-1' };
        const lead = createSessionFixture({ id: 'lead', serverId, metadata });
        const child = createSessionFixture({ id: 'child', serverId, metadata, manager: { sessionId: lead.id } });
        storage.setState({ sessions: { lead, child }, sessionListRowsByServerId: {},
            settings: { ...initial.settings, experiments: true, featureToggles: { ...initial.settings.featureToggles, automations: true } } });
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        let observedSources: ReturnType<typeof useSessionWorkSourcesOwner> | undefined;
        const screen = await renderScreen(<WorkHost serverId={serverId} onSources={value => { observedSources = value; }} />, {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
        });
        const diagnostic = vi.spyOn(console, 'info');
        try {
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('session-work-machine-offline')).not.toBeNull());
            await waitForHomeGovernance(() => expect(observedSources?.managedRuns.phase).toBe('loaded'));
            expect(screen.getTextContent()).toContain('Retained workflow');
            await act(async () => {
                runReadFails = true;
                publishHomeAccountChange(serverId, [`workflow-run:${run.id}`]);
            });
            await waitForHomeGovernance(() => expect(observedSources?.managedRuns.refreshFailed).toBe(true));
            requested.length = 0;
            await screen.pressByTestIdAsync('session-work-machine-offline-action');
            await waitForHomeGovernance(() => expect(requested).toContain('/v1/machines'));
            // The external diagnostic proves the rejected refresh settled before the next press;
            // otherwise the canonical in-flight owner correctly rejoins the still-pending attempt.
            await waitForHomeGovernance(() => expect(diagnostic).toHaveBeenCalledWith(
                '[fireAndForget] SessionWorkView.retryMachineReachability', expect.any(Error)));
            await waitForHomeGovernance(() => {
                expect(screen.findAllByType(SurfaceFreshnessLine).filter(line =>
                    line.props.testID === 'session-work-machine-offline' || line.props.testID === 'session-work-runs-stale')).toHaveLength(1);
                expect(screen.findHostByTestId('session-work-runs-stale')).toBeNull();
            });
            // The rows stay; the line says when they are from instead of leaving the offline state timeless.
            expect(screen.findHostByTestId('session-work-state-recent') ?? screen.findHostByTestId('session-work-state-working')
                ?? screen.findHostByTestId('session-work-state-needsYou')).not.toBeNull();
            expect(screen.getTextContent()).toMatch(/surfaceState\.asOf|As of/);
            // Let the rejecting external read settle: Vitest must report no unhandled rejection.
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('session-work-machine-offline-action')).not.toBeNull());
            expect(screen.findHostByTestId('session-work-state-recent') ?? screen.findHostByTestId('session-work-state-working')
                ?? screen.findHostByTestId('session-work-state-needsYou')).not.toBeNull();
            // A second press still reaches the Home and owns another rejection.
            requested.length = 0;
            diagnostic.mockClear();
            await screen.pressByTestIdAsync('session-work-machine-offline-action');
            await waitForHomeGovernance(() => expect(requested).toContain('/v1/machines'));
            await waitForHomeGovernance(() => expect(diagnostic).toHaveBeenCalledWith(
                '[fireAndForget] SessionWorkView.retryMachineReachability', expect.any(Error)));
            expect(screen.getTextContent()).toContain('Retained workflow');
            // A sleeping Machine is not offline: the line says it sleeps and offers the way to start it.
            await act(async () => {
                storage.getState().applyMachines([{ ...machine, managedInputRuntime: { nativeReady: false, wakeState: null, state: 'asleep' } }],
                    false, { sourceServerId: serverId });
            });
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('managedPower.asleep'));
            expect(screen.findAllByType(SurfaceFreshnessLine).find(line => line.props.testID === 'session-work-machine-offline')?.props.action.label)
                .toBe('runs.openMachine');
            // Arrange the neighboring reachable-Machine state through its real store owner,
            // just as the initial offline state above; this does not certify census recovery.
            await act(async () => {
                storage.getState().applyMachines([
                    createMachineFixture({ id: 'm1', active: true, activeAt: Date.now() }),
                ], false, { sourceServerId: serverId });
            });
            // The inventory row keeps its content snapshot; live presence is read through the activity slice (a4df3f74f0e).
            expect(readMachineActivity(resolveServerScopedMachine(storage.getState(), serverId, 'm1')!).active).toBe(true);
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('session-work-machine-offline')).toBeNull());
            // A reachable Machine must not hide the independent retained Run failure.
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('session-work-runs-stale')).not.toBeNull());
            runReadFails = false;
            await screen.pressByTestIdAsync('session-work-runs-stale-action');
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('session-work-runs-stale')).toBeNull());
            expect(screen.getTextContent()).toContain('Retained workflow');
        } finally {
            diagnostic.mockRestore();
            await screen.unmount();
            storage.setState(initial, true);
            await connection.dispose();
        }
    }, 180_000);
});

describe('Work selected controls', () => {
    it('sets and clears the chosen helper’s personal quiet reminder from its Work menu', async () => {
        const { SessionOrganizationBatchRequestV1Schema } = await import('@happier-dev/protocol/sessions/organization/batch');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const { SESSION_ATTENTION_REMINDER_MENU_ID, SESSION_ATTENTION_REMINDER_ONE_HOUR_ID, SESSION_ATTENTION_REMINDER_REMOVE_ID } =
            await import('@/components/reminders/laterMenu/sessionAttentionReminderAction');
        const { buildSessionOrganizationSessionKey } = await import('@/sync/domains/session/organization/keys');
        const writes: unknown[] = [];
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-quiet-reminder.test', serverIdentityId: 'srv_work_quiet_reminder', accountId: 'work-owner',
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (path === '/v2/session-organization/batch') {
                    const input = SessionOrganizationBatchRequestV1Schema.parse(JSON.parse(String(init?.body)));
                    writes.push(input);
                    if (input.op.kind !== 'attentionStanding') return Response.json({}, { status: 400 });
                    const { remindAt } = input.op.request;
                    return Response.json({ results: input.sessionIds.map(sessionId => ({ sessionId, ok: true, result: { standing: {
                        sessionId, standing: false, ...(typeof remindAt === 'number' ? { remindAt } : {}), updatedAt: Date.now(),
                    } } })) });
                }
                return Response.json({}, { status: 404 });
            },
        });
        const initial = storage.getState();
        const { serverId } = connection;
        const lead = createSessionFixture({ id: 'lead', serverId });
        const child = createSessionFixture({ id: 'helper', serverId, manager: { sessionId: lead.id }, ...workingTurn() });
        const standingKey = buildSessionOrganizationSessionKey(serverId, child.id);
        await ensureSessionDraftRepositoryHydrated(getActiveServerAccountScope()!);
        storage.setState({ sessions: { lead, helper: child }, sessionListRowsByServerId: {},
            sessionMessages: { lead: createSessionMessagesFixture({ isLoaded: true }) } });
        const screen = await renderScreen(<WorkHost serverId={serverId} />, {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
        });
        try {
            const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.items?.some(
                (item: React.ComponentProps<typeof DropdownMenu>['items'][number]) => item.testID === 'session-work-select:session:helper'));
            const reminder = () => menu()?.props.items.find(
                (item: React.ComponentProps<typeof DropdownMenu>['items'][number]) => item.id === SESSION_ATTENTION_REMINDER_MENU_ID);
            await waitForHomeGovernance(() => expect(menu()).toBeDefined());
            expect(reminder()).toBeUndefined();
            expect(writes).toEqual([]);
            await act(async () => menu()?.props.onOpenChange(true));
            expect(reminder()?.submenu?.items.map((item: { id: string }) => item.id)).toContain(SESSION_ATTENTION_REMINDER_ONE_HOUR_ID);
            await act(async () => menu()?.props.onSelect(SESSION_ATTENTION_REMINDER_ONE_HOUR_ID));
            await waitForHomeGovernance(() => expect(writes[0]).toMatchObject({
                sessionIds: [child.id], op: { kind: 'attentionStanding', request: { remindAt: expect.any(Number) } },
            }));
            await waitForHomeGovernance(() => expect(storage.getState().sessionOrganizationAttentionStandingsBySessionKey[standingKey]?.remindAt).toBeGreaterThan(Date.now()));
            await act(async () => menu()?.props.onOpenChange(true));
            expect(reminder()?.submenu?.items.map((item: { id: string }) => item.id)).toContain(SESSION_ATTENTION_REMINDER_REMOVE_ID);
            await act(async () => menu()?.props.onSelect(SESSION_ATTENTION_REMINDER_REMOVE_ID));
            await waitForHomeGovernance(() => expect(writes[1]).toMatchObject({
                sessionIds: [child.id], op: { kind: 'attentionStanding', request: { remindAt: null } },
            }));
            await waitForHomeGovernance(() => expect(storage.getState().sessionOrganizationAttentionStandingsBySessionKey[standingKey]?.remindAt).toBeUndefined());
        } finally {
            await screen.unmount();
            storage.setState(initial, true);
            await connection.dispose();
        }
    }, 180_000);

    it('keeps a Session Stop unconfirmed across the next turn and waits for the stopped row before going on', async () => {
        const { createSessionReadBatchFetchBoundary } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
        const { ExternalActionRequestEnvelopeV1Schema, getActionSpec } = await import('@happier-dev/protocol/actions');
        const { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_OPEN_ACTION_ID_V1, SESSION_STOP_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const { useWorkStops, readWorkStopView } = await import('./workStops');
        const { readSelectedWorkStopTarget } = await import('./selectedWorkStop');
        const { WorkGoOnLine } = await import('./WorkGoOnLine');
        let controls!: ReturnType<typeof useWorkStops>;
        let rows!: NonNullable<ReturnType<typeof useSessionWorkSources>>['projection']['sessions'];
        function ControlsProbe() {
            controls = useWorkStops();
            rows = useSessionWorkSources()!.projection.sessions;
            return <WorkGoOnLine groups={{ needsYou: [], working: [], recent: rows, archived: [] }} />;
        }
        const runnerInUse = 'This conversation already has another session runner.';
        const stopRelease = createDeferred<void>();
        const stops: string[] = [];
        const opens: string[] = [];
        const admittedMessages = new Map<string, { sessionId: string; message: string; requestId: string }>();
        let serverId = 'srv_work_stop_observations';
        const initial = storage.getState();
        const lead = createSessionFixture({ id: 'lead', serverId });
        const helper = (id: string) => createSessionFixture({
            id, serverId, manager: { sessionId: lead.id }, runtimePlacement: { kind: 'home' }, ...workingTurn(), latestTurnId: `${id}-A`,
            metadata: { path: '/work', host: 'runner', flavor: 'codex' },
        });
        let alpha = helper('alpha');
        let beta = helper('beta');
        let gamma = helper('gamma');
        let delta = { ...helper('delta'), latestTurnStatus: undefined };
        let epsilon = helper('epsilon');
        const accountId = 'work-owner';
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-stop-observations.test', serverIdentityId: serverId, accountId,
            request: createSessionReadBatchFetchBoundary(async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                const session = [alpha, beta, gamma, delta, epsilon].find(row => path === `/v2/sessions/${row.id}`);
                if (session) {
                    const fixture = createPlainSessionByIdResponseFixture(session);
                    return Response.json({ session: { ...fixture.session, runtimePlacement: session.runtimePlacement, latestTurnId: session.latestTurnId } });
                }
                const actionId = path === `/v1/actions/${SESSION_STOP_ACTION_ID_V1}` ? SESSION_STOP_ACTION_ID_V1
                    : path === `/v1/actions/${SESSION_OPEN_ACTION_ID_V1}` ? SESSION_OPEN_ACTION_ID_V1
                        : path === `/v1/actions/${SESSION_MESSAGE_SEND_ACTION_ID_V1}` ? SESSION_MESSAGE_SEND_ACTION_ID_V1 : null;
                if (!actionId) return Response.json({}, { status: 404 });
                const envelope = ExternalActionRequestEnvelopeV1Schema.parse(JSON.parse(String(init?.body)));
                const reply = (execution: unknown) => Response.json({ v: 1, actionId, requestId: envelope.requestId, execution });
                if (actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1) {
                    const input = getActionSpec(actionId).inputSchema.parse(envelope.input);
                    if (!('message' in input) || !input.localId || typeof input.sessionId !== 'string') throw new Error('Expected a keyed continuation message');
                    if (envelope.requestId === undefined) throw new Error('Expected a continuation request ID');
                    const message = { sessionId: input.sessionId, message: input.message, requestId: envelope.requestId };
                    const original = admittedMessages.get(input.localId);
                    if (original) {
                        expect(message).toEqual(original);
                        // A message the Home closed can't be sent again under the same identity.
                        if (input.sessionId === 'epsilon') return reply({ ok: true, result: { status: 'rejected', code: 'session_input_invalid' } });
                        return reply({ ok: true, result: { status: 'alreadyAccepted', localId: input.localId } });
                    }
                    const firstForEpsilon = input.sessionId === 'epsilon' && ![...admittedMessages.values()].some(sent => sent.sessionId === 'epsilon');
                    admittedMessages.set(input.localId, message);
                    if (firstForEpsilon) return reply({ ok: true, result: {
                        status: 'failed', localId: input.localId, code: 'resume_failed', admissionResult: { status: 'accepted', localId: input.localId },
                        errorDetail: { kind: 'launch_error', code: 'INVALID_REQUEST', message: runnerInUse },
                    } });
                    if (input.sessionId === 'epsilon') return reply({ ok: true, result: { status: 'accepted', localId: input.localId } });
                    return reply({ ok: false, errorCode: 'outcome_unknown', error: 'The send reply did not arrive', effectAttempted: true });
                }
                const { sessionId } = getActionSpec(actionId).inputSchema.parse(envelope.input);
                if (typeof sessionId !== 'string') throw new Error('Expected the exact helper Session');
                if (actionId === SESSION_OPEN_ACTION_ID_V1) {
                    opens.push(sessionId);
                    return reply({ ok: true, result: { status: 'opened', sessionId, serverId } });
                }
                stops.push(sessionId);
                if (sessionId === 'beta') {
                    if (stops.filter(id => id === sessionId).length === 1) {
                        await stopRelease.promise;
                        return reply({ ok: false, errorCode: 'outcome_unknown', error: 'The reply did not arrive', effectAttempted: true });
                    }
                    if (stops.filter(id => id === sessionId).length === 2) {
                        return reply({ ok: false, errorCode: 'outcome_unknown', error: 'The retry reply did not arrive', effectAttempted: true });
                    }
                    return reply({ ok: false, errorCode: 'permission_denied', error: 'Stop access was withdrawn' });
                }
                return reply({ ok: true, result: { sessionId, stopped: true } });
            }),
        });
        serverId = connection.serverId;
        const apply = () => storage.setState({ sessions: { lead: { ...lead, serverId }, alpha: { ...alpha, serverId }, beta: { ...beta, serverId }, gamma: { ...gamma, serverId }, delta: { ...delta, serverId }, epsilon: { ...epsilon, serverId } },
            sessionListRowsByServerId: {}, sessionMessages: { lead: createSessionMessagesFixture({ isLoaded: true }) } });
        apply();
        const screen = await renderScreen(<WorkHost serverId={serverId} showWork={false}><ControlsProbe /></WorkHost>, {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
        });
        try {
            await waitForHomeGovernance(() => {
                expect(controls.lead).not.toBeNull();
                expect(rows).toHaveLength(5);
            });
            const keys = ['session:alpha', 'session:beta', 'session:gamma', 'session:delta', 'session:epsilon'];
            const stopTarget = (key: string) => readSelectedWorkStopTarget(rows.find(row => row.key === key)!, controls.lead!);
            await act(async () => controls.stop(keys.flatMap(key => stopTarget(key) ?? [])));
            await waitForHomeGovernance(() => expect(controls.records.get(keys[0])).toMatchObject({ status: 'done' }));
            await waitForHomeGovernance(() => expect(controls.records.get(keys[2])).toMatchObject({ status: 'done' }));
            await waitForHomeGovernance(() => expect(controls.records.get(keys[3])).toMatchObject({ status: 'done' }));
            await waitForHomeGovernance(() => expect(controls.records.get(keys[4])).toMatchObject({ status: 'done' }));
            expect(readWorkStopView(rows.find(row => row.key === keys[1])!, controls.records.get(keys[1]))?.kind).toBe('stopping');
            expect(controls.stoppedHelpers).toEqual([]);
            await act(async () => {
                alpha = { ...alpha, active: false, presence: 1, latestTurnStatus: undefined };
                apply();
            });
            expect(controls.stoppedHelpers).toEqual([]);
            await act(async () => stopRelease.resolve());
            await waitForHomeGovernance(() => expect(controls.records.get(keys[1])?.status).toBe('unconfirmed'));
            expect(readWorkStopView(rows.find(row => row.key === keys[1])!, controls.records.get(keys[1]))?.kind).toBe('no_answer');
            expect(controls.retryable(keys)).toEqual([stopTarget(keys[1])]);
            await act(async () => controls.retry(keys));
            await waitForHomeGovernance(() => {
                expect(stops.filter(id => id === 'beta')).toHaveLength(2);
                expect(controls.records.get(keys[1])?.status).toBe('unconfirmed');
            });
            await act(async () => {
                beta = { ...beta, ...workingTurn(), latestTurnId: 'beta-B' };
                apply();
            });
            await waitForHomeGovernance(() => expect(controls.records.get(keys[1])).toMatchObject({
                status: 'unconfirmed', stopTurnId: 'beta-A',
            }));
            expect(readWorkStopView(rows.find(row => row.key === keys[1])!, controls.records.get(keys[1]))?.kind).toBe('no_answer');
            expect(controls.retryable(keys)).toEqual([]);
            await act(async () => controls.retry(keys));
            expect(stops.filter(id => id === 'beta')).toHaveLength(2);
            const currentBeta = stopTarget(keys[1]);
            if (!currentBeta) throw new Error('Missing Stop for the current helper');
            await act(async () => controls.stop([currentBeta]));
            await waitForHomeGovernance(() => expect(controls.records.get(keys[1])).toMatchObject({
                status: 'refused', stopTurnId: 'beta-B',
            }));
            expect(readWorkStopView(rows.find(row => row.key === keys[1])!, controls.records.get(keys[1]))).toEqual({
                kind: 'refused', reason: 'errors.permissionDenied',
            });
            expect(stops.filter(id => id === 'alpha')).toHaveLength(1);
            await act(async () => {
                alpha = { ...alpha, metadata: { ...alpha.metadata!, lifecycleState: 'stopped' } };
                beta = { ...beta, manager: { sessionId: 'another-lead' } };
                delta = { ...delta, active: false, presence: 1, metadata: { ...delta.metadata!, lifecycleState: 'stopped' } };
                epsilon = { ...epsilon, active: false, presence: 1, latestTurnStatus: undefined, metadata: { ...epsilon.metadata!, lifecycleState: 'stopped' } };
                gamma = { ...gamma, active: false, presence: 1, latestTurnStatus: undefined, latestTurnId: 'gamma-B', latestTurnStatusObservedAt: Date.now(),
                    metadata: { ...gamma.metadata!, lifecycleState: 'stopped' } };
                apply();
            });
            expect(controls.retryable(keys)).toEqual([]);
            await waitForHomeGovernance(() => expect(controls.stoppedHelpers.map(row => row.key)).toEqual([keys[0], keys[3], keys[4]]));
            await act(async () => expect(await controls.goOn(keys)).toMatchObject([
                { target: { sessionId: 'alpha' }, status: 'unconfirmed' },
                { target: { sessionId: 'delta' }, status: 'done' },
                { target: { sessionId: 'epsilon' }, status: 'refused' },
            ]));
            expect(screen.getTextContent()).toContain(runnerInUse);
            expect(opens).toEqual(['delta']);
            expect([...admittedMessages.values()]).toEqual([
                { sessionId: 'alpha', message: expect.any(String), requestId: expect.any(String) },
                { sessionId: 'epsilon', message: expect.any(String), requestId: expect.any(String) },
            ]);
            await act(async () => expect(await controls.goOn(keys)).toMatchObject([
                { target: { sessionId: 'alpha' }, status: 'done' },
                { target: { sessionId: 'epsilon' }, status: 'done' },
            ]));
            await act(async () => expect(await controls.goOn(keys)).toEqual([]));
            // The uncertain send kept its identity; the closed one went on as a new message.
            expect([...admittedMessages.values()].map(message => message.sessionId)).toEqual(['alpha', 'epsilon', 'epsilon']);
        } finally {
            stopRelease.resolve();
            await screen.unmount();
            storage.setState(initial, true);
            await connection.dispose();
        }
    }, 180_000);

    it('drops a selected worker when its current Work row leaves the lead', async () => {
        const { useWorkSelection } = await import('./workSelection');
        let selection: ReturnType<typeof useWorkSelection> | undefined;
        function SelectionProbe() {
            selection = useWorkSelection();
            return null;
        }
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://work-selected-controls.test', serverIdentityId: 'srv_work_selected_controls', accountId: 'account',
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                return Response.json({}, { status: 404 });
            },
        });
        const initial = storage.getState();
        const { serverId } = connection;
        const lead = createSessionFixture({ id: 'lead', serverId });
        const selected = createSessionFixture({ id: 'chosen', serverId, manager: { sessionId: lead.id }, ...workingTurn() });
        storage.setState({ sessions: { lead, chosen: selected }, sessionListRowsByServerId: {},
            sessionMessages: { lead: createSessionMessagesFixture({ isLoaded: true }) } });
        const screen = await renderScreen(<WorkHost serverId={serverId} showWork={false}><SelectionProbe /></WorkHost>, {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={connection.credentials}>{children}</InjectedAuthProvider>,
        });
        try {
            await act(async () => selection?.select(['session:chosen']));
            expect(selection?.keys.has('session:chosen')).toBe(true);
            await act(async () => storage.setState({ sessions: { lead } }));
            expect(selection?.keys.has('session:chosen')).toBe(false);
            expect(selection?.selecting).toBe(false);
        } finally {
            await screen.unmount();
            storage.setState(initial, true);
            await connection.dispose();
        }
    }, 180_000);
});
