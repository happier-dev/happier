import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    PluginProjectionInstalledPackageV2Schema,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { normalizePluginUiDestinationBindingV1 } from '@happier-dev/protocol/plugins/ui';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import type { Session } from '@/sync/domains/state/storageTypes';

const harnessState = vi.hoisted(() => ({
    routeParams: { id: 'sess-w33h-1', serverId: 'srv-w33h-1', direction: 'followers', source: 'src-1' } as Record<string, string | undefined>,
    bugReportModelCalls: 0,
    lastBugReportProfile: null as any,
    logCodeViewRenders: 0,
    followPeopleSheetRenders: 0,
    lastFollowPeopleMachineId: null as string | null,
    followSourceEditorRenders: 0,
    lastFollowSourceMachineId: null as string | null,
    placementHostRenders: 0,
    lastPolicyContexts: [] as unknown[],
    machineAgentMarkRenders: 0,
    lastAgentMarkId: null as string | null,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});
vi.mock('@hugeicons/react-native', () => ({ HugeiconsIcon: () => null }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: '/session/sess-w33h-1/log' }).module;
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});
vi.mock('@/components/appShell/workspace/destinationRoute', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/appShell/workspace/destinationRoute')>();
    return {
        ...actual,
        useLocalSearchParams: () => harnessState.routeParams,
        usePathname: () => '/settings/report-issue',
        useRouter: () => ({ back: vi.fn(), replace: vi.fn(), push: vi.fn() }),
        Stack: { Screen: () => null },
    };
});
vi.mock('@/components/appShell/workspace/DestinationInstanceHost', () => ({
    useDestinationPageTitle: () => {},
}));
vi.mock('@/hooks/session/useHydrateSessionForRoute', () => ({
    useHydrateSessionForRoute: () => ({ kind: 'available', sessionId: 'sess-w33h-1', serverId: 'srv-w33h-1' }),
}));
vi.mock('@/components/sessions/model/useSessionMachineTarget', () => ({
    useSessionMachineTarget: () => ({ machineId: 'machine-1', basePath: '/repo' }),
}));
vi.mock('@/sync/ops', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/ops')>();
    return {
        ...actual,
        machineReadSessionLogTail: vi.fn(async () => ({ success: true, path: '/tmp/session.log', tail: 'ok', truncated: false })),
    };
});
vi.mock('@/components/ui/media/CodeView', () => ({
    CodeView: (props: { code: string }) => {
        harnessState.logCodeViewRenders += 1;
        return React.createElement('CodeView', { code: props.code });
    },
}));
vi.mock('@/components/machines/agents/MachineAgentMark', () => ({
    MachineAgentMark: (props: { agentId: string }) => {
        harnessState.machineAgentMarkRenders += 1;
        harnessState.lastAgentMarkId = props.agentId;
        return React.createElement('MachineAgentMark', { agentId: props.agentId });
    },
}));
vi.mock('@/components/sessions/collaboration/SessionPeopleFollowSections', () => ({
    useSessionPeopleFollow: () => ({ enabled: true, followers: [], following: [] }),
    SessionPeopleFollowSheet: (props: { machineId: string | null }) => {
        harnessState.followPeopleSheetRenders += 1;
        harnessState.lastFollowPeopleMachineId = props.machineId;
        return React.createElement('SessionPeopleFollowSheet', { machineId: props.machineId });
    },
}));
vi.mock('@/components/sessions/follow/SessionFollowSourcesEditor', () => ({
    SessionFollowSourcesEditor: (props: { destinationMachineId: string | null }) => {
        harnessState.followSourceEditorRenders += 1;
        harnessState.lastFollowSourceMachineId = props.destinationMachineId;
        return React.createElement('SessionFollowSourcesEditor', { destinationMachineId: props.destinationMachineId });
    },
}));
// The Follow routes read the exact Home's feature answer before mounting their editor.
vi.mock('@/sync/api/capabilities/serverFeaturesClient', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/api/capabilities/serverFeaturesClient')>();
    const { buildServerFeaturesResponse } = await import('@/hooks/server/serverFeaturesTestUtils');
    const { tryWriteServerEnabledBitInPlace } = await import('@happier-dev/protocol/features/serverEnabledBit');
    const features = buildServerFeaturesResponse();
    if (!tryWriteServerEnabledBitInPlace(features, 'sessions.following', true)) {
        throw new Error('Unable to write the test Home’s Following feature');
    }
    const getServerFeaturesSnapshot: typeof actual.getServerFeaturesSnapshot = async (options) =>
        options?.serverId === 'srv-w33h-1' ? { status: 'ready', features } : actual.getServerFeaturesSnapshot(options);
    return { ...actual, getServerFeaturesSnapshot };
});
vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: () => true,
}));
vi.mock('@/hooks/server/useFeatureDetails', () => ({
    useFeatureDetails: () => ({
        providerUrl: null,
        defaultIncludeDiagnostics: false,
        maxArtifactBytes: 1024,
        acceptedArtifactKinds: [],
        uploadTimeoutMs: 5000,
        contextWindowMs: 60_000,
    }),
}));
vi.mock('@/components/settings/bugReports/hooks/useBugReportComposerModel', () => ({
    useBugReportComposerModel: (input: { profile: unknown }) => {
        harnessState.bugReportModelCalls += 1;
        harnessState.lastBugReportProfile = input.profile;
        return {
            title: '',
            setTitle: vi.fn(),
            reporterGithubUsername: '',
            setReporterGithubUsername: vi.fn(),
            summary: '',
            setSummary: vi.fn(),
            currentBehavior: '',
            setCurrentBehavior: vi.fn(),
            expectedBehavior: '',
            setExpectedBehavior: vi.fn(),
            reproductionStepsText: '',
            setReproductionStepsText: vi.fn(),
            whatChangedRecently: '',
            setWhatChangedRecently: vi.fn(),
            frequency: 'often',
            setFrequency: vi.fn(),
            severity: 'medium',
            setSeverity: vi.fn(),
            deploymentType: 'cloud',
            setDeploymentType: vi.fn(),
            appVersion: '0.3.0',
            setAppVersion: vi.fn(),
            platformValue: 'web',
            setPlatformValue: vi.fn(),
            osVersion: 'linux',
            setOsVersion: vi.fn(),
            deviceModel: 'test',
            setDeviceModel: vi.fn(),
            serverUrl: 'https://api.happier.test',
            setServerUrl: vi.fn(),
            serverVersion: '0.3.0',
            setServerVersion: vi.fn(),
            logSelection: {},
            setLogSelection: vi.fn(),
            collectionStatuses: [],
            includeDiagnostics: false,
            setIncludeDiagnostics: vi.fn(),
            diagnosticsKinds: [],
            setDiagnosticsKinds: vi.fn(),
            pastedCliDoctorSnapshotJson: '',
            setPastedCliDoctorSnapshotJson: vi.fn(),
            acceptedPrivacyNotice: false,
            setAcceptedPrivacyNotice: vi.fn(),
            submitting: false,
            existingIssueNumber: null,
            setExistingIssueNumber: vi.fn(),
            previewingDiagnostics: false,
            previewDisabled: true,
            handlePreviewDiagnostics: vi.fn(),
            similarIssues: { loading: false, items: [], error: null, refresh: vi.fn() },
            validation: { canSubmit: false, missingRequired: [] },
            submitHint: null,
            fieldErrors: { title: null, summary: null },
            handleSubmit: vi.fn(),
            crashReportStatus: 'none',
            discardSavedCrash: vi.fn(),
            copySavedCrash: vi.fn(),
        };
    },
}));
vi.mock('@/components/settings/bugReports/BugReportComposerSections', () => ({
    BugReportConsentSection: () => null,
    BugReportDoctorSnapshotField: () => null,
    BugReportDiagnosticsSection: () => null,
    BugReportEnvironmentSection: () => null,
    BugReportFrequencySeveritySection: () => null,
    BugReportIssueDetailsSection: () => null,
    BugReportMoreDetailSection: () => null,
}));
vi.mock('@/components/settings/bugReports/BugReportSimilarIssuesSection', () => ({
    BugReportSimilarIssuesSection: () => null,
}));
vi.mock('@/components/plugins/surfaces', () => ({
    PluginSurfacePlacementHost: (props: { policyContext?: unknown }) => {
        harnessState.placementHostRenders += 1;
        harnessState.lastPolicyContexts.push(props.policyContext);
        return React.createElement('PluginSurfacePlacementHost');
    },
}));

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { storage } = await import('@/sync/domains/state/storage');
const { useSessionCoordinatorControls } = await import('@/hooks/session/useSessionCoordinatorControls');
const { ProcessOwnerMark } = await import('@/components/machines/processes/processOwnerIdentity');
const { SessionLogScreen } = await import('@/app/(app)/session/[id]/log');
const { SessionFollowPeopleScreen } = await import('@/app/(app)/session/[id]/follow-people');
const { SessionFollowSourceScreen } = await import('@/app/(app)/session/[id]/follow-source');
const { BugReportComposerView } = await import('@/components/settings/bugReports/BugReportComposerView');
const { BrowserPluginSurfacePlacements } = await import('@/components/browser/surfaces/BrowserPluginSurfacePlacements');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');

let initialState = storage.getState();

function makeSessionFixture(overrides: Partial<Session> = {}): Session {
    return {
        id: 'sess-w33h-1',
        serverId: 'srv-w33h-1',
        seq: 1,
        createdAt: 1000,
        updatedAt: 1000,
        active: true,
        activeAt: 1000,
        presence: 'online',
        thinking: false,
        thinkingAt: 0,
        metadataVersion: 1,
        agentStateVersion: 1,
        agentState: null,
        metadata: {
            path: '/repo',
            host: 'mac-1',
            flavor: 'codex',
            machineId: 'machine-1',
            sessionLogPath: '/tmp/session.log',
        },
        managedSessions: { total: 0 },
        receivedRuleCount: 0,
        ...overrides,
    } as Session;
}

async function publishUnrelatedSessionUpdates(sessionId: string, count: number) {
    for (let i = 1; i <= count; i += 1) {
        await act(async () => {
            const current = storage.getState().sessions[sessionId];
            storage.setState({
                sessions: {
                    ...storage.getState().sessions,
                    [sessionId]: {
                        ...current,
                        seq: current.seq + 1,
                        updatedAt: current.updatedAt + 100,
                        activeAt: current.activeAt + 100,
                        thinking: i % 2 === 0,
                        thinkingAt: 2000 + i,
                    },
                },
            });
        });
    }
}

describe('W33-H UI Pass 8 — Store & Pane Selector Locality Cost Contracts', () => {
    beforeEach(() => {
        initialState = storage.getState();
        harnessState.routeParams = { id: 'sess-w33h-1', serverId: 'srv-w33h-1', direction: 'followers', source: 'src-1' };
        harnessState.bugReportModelCalls = 0;
        harnessState.lastBugReportProfile = null;
        harnessState.logCodeViewRenders = 0;
        harnessState.followPeopleSheetRenders = 0;
        harnessState.lastFollowPeopleMachineId = null;
        harnessState.followSourceEditorRenders = 0;
        harnessState.lastFollowSourceMachineId = null;
        harnessState.placementHostRenders = 0;
        harnessState.lastPolicyContexts = [];
        harnessState.machineAgentMarkRenders = 0;
        harnessState.lastAgentMarkId = null;
    });

    afterEach(async () => {
        await standardCleanup();
        storage.setState(initialState, true);
    });

    it('1. useSessionCoordinatorControls ignores 20 unrelated session streaming/thinking ticks and reacts to managedSessions/receivedRuleCount', async () => {
        const session = makeSessionFixture();
        storage.setState({ sessions: { [session.id]: session } });

        let renders = 0;
        let lastStopState: string | null = null;
        let lastCoordinator: boolean | undefined;
        const address = { sessionId: session.id, serverId: 'srv-w33h-1' } as const;
        function Probe() {
            renders += 1;
            const controls = useSessionCoordinatorControls(address);
            lastStopState = controls.stop;
            lastCoordinator = controls.coordinator;
            return null;
        }

        await renderScreen(<Probe />);
        const baselineRenders = renders;
        expect(lastStopState).toBe('disabled');
        expect(lastCoordinator).toBe(false);

        await publishUnrelatedSessionUpdates(session.id, 20);
        expect(renders - baselineRenders).toBe(0);

        await act(async () => {
            const current = storage.getState().sessions[session.id];
            storage.setState({
                sessions: {
                    ...storage.getState().sessions,
                    [session.id]: { ...current, receivedRuleCount: 3 },
                },
            });
        });
        expect(renders - baselineRenders).toBeGreaterThanOrEqual(1);
        expect(lastStopState).toBe('enabled');
        expect(lastCoordinator).toBe(true);
    });

    it('2. ProcessOwnerMark (SessionOwnerMark) ignores 20 unrelated session updates and reacts when presentation agentId changes', async () => {
        const session = makeSessionFixture();
        storage.setState({ sessions: { [session.id]: session } });

        const owner = { kind: 'session' as const, sessionId: session.id };
        await renderScreen(
            <ProcessOwnerMark owner={owner} serverId="srv-w33h-1" machineId="machine-1" />,
        );
        const baselineMarks = harnessState.machineAgentMarkRenders;
        expect(harnessState.lastAgentMarkId).toBe('codex');

        await publishUnrelatedSessionUpdates(session.id, 20);
        expect(harnessState.machineAgentMarkRenders - baselineMarks).toBe(0);

        await act(async () => {
            const current = storage.getState().sessions[session.id];
            storage.setState({
                sessions: {
                    ...storage.getState().sessions,
                    [session.id]: {
                        ...current,
                        metadata: { ...current.metadata!, flavor: 'claude' },
                    },
                },
            });
        });
        expect(harnessState.lastAgentMarkId).toBe('claude');
    });

    it('3. SessionLogScreen ignores 20 unrelated session streaming/thinking updates and reacts when sessionLogPath changes', async () => {
        const session = makeSessionFixture();
        storage.setState({ sessions: { [session.id]: session } });

        await renderScreen(<SessionLogScreen />);
        const baselineCodeViewRenders = harnessState.logCodeViewRenders;
        expect(baselineCodeViewRenders).toBeGreaterThanOrEqual(1);

        await publishUnrelatedSessionUpdates(session.id, 20);
        expect(harnessState.logCodeViewRenders - baselineCodeViewRenders).toBe(0);

        await act(async () => {
            const current = storage.getState().sessions[session.id];
            storage.setState({
                sessions: {
                    ...storage.getState().sessions,
                    [session.id]: {
                        ...current,
                        metadata: { ...current.metadata!, sessionLogPath: '/tmp/session-v2.log' },
                    },
                },
            });
        });
        expect(harnessState.logCodeViewRenders - baselineCodeViewRenders).toBeGreaterThanOrEqual(1);
    });

    it('4. SessionFollowPeopleScreen ignores 20 unrelated session updates and reacts when owner machineId changes', async () => {
        const session = makeSessionFixture();
        storage.setState({ sessions: { [session.id]: session } });

        await renderScreen(<SessionFollowPeopleScreen />);
        await vi.waitFor(() => expect(harnessState.lastFollowPeopleMachineId).toBe('machine-1'));
        const baseline = harnessState.followPeopleSheetRenders;

        await publishUnrelatedSessionUpdates(session.id, 20);
        expect(harnessState.followPeopleSheetRenders - baseline).toBe(0);

        await act(async () => {
            const current = storage.getState().sessions[session.id];
            storage.setState({
                sessions: {
                    ...storage.getState().sessions,
                    [session.id]: {
                        ...current,
                        metadata: { ...current.metadata!, machineId: 'machine-2' },
                    },
                },
            });
        });
        expect(harnessState.lastFollowPeopleMachineId).toBe('machine-2');
    });

    it('5. SessionFollowSourceScreen ignores 20 unrelated session updates and reacts when owner machineId changes', async () => {
        const session = makeSessionFixture();
        storage.setState({ sessions: { [session.id]: session } });

        await renderScreen(<SessionFollowSourceScreen />);
        await vi.waitFor(() => expect(harnessState.lastFollowSourceMachineId).toBe('machine-1'));
        const baseline = harnessState.followSourceEditorRenders;

        await publishUnrelatedSessionUpdates(session.id, 20);
        expect(harnessState.followSourceEditorRenders - baseline).toBe(0);

        await act(async () => {
            const current = storage.getState().sessions[session.id];
            storage.setState({
                sessions: {
                    ...storage.getState().sessions,
                    [session.id]: {
                        ...current,
                        metadata: { ...current.metadata!, machineId: 'machine-2' },
                    },
                },
            });
        });
        expect(harnessState.lastFollowSourceMachineId).toBe('machine-2');
    });

    it('6. BugReportComposerView ignores 20 unrelated profile mutations and reacts when linkedProviders changes', async () => {
        storage.setState({
            profile: {
                ...storage.getState().profile,
                firstName: 'Ada',
                linkedProviders: [{ id: 'github', login: 'ada', displayName: 'Ada', avatarUrl: null, profileUrl: null, showOnProfile: false }],
            },
        });

        await renderScreen(<BugReportComposerView />);
        const baselineCalls = harnessState.bugReportModelCalls;
        expect(baselineCalls).toBeGreaterThanOrEqual(1);

        for (let i = 1; i <= 20; i += 1) {
            await act(async () => {
                const current = storage.getState().profile;
                storage.setState({
                    profile: {
                        ...current,
                        firstName: `Ada-${i}`,
                        lastName: `Lovelace-${i}`,
                    },
                });
            });
        }
        expect(harnessState.bugReportModelCalls - baselineCalls).toBe(0);

        await act(async () => {
            const current = storage.getState().profile;
            storage.setState({
                profile: {
                    ...current,
                    linkedProviders: [{ id: 'github', login: 'grace', displayName: 'Grace', avatarUrl: null, profileUrl: null, showOnProfile: true }],
                },
            });
        });
        expect(harnessState.bugReportModelCalls - baselineCalls).toBeGreaterThanOrEqual(1);
        expect(harnessState.lastBugReportProfile?.linkedProviders?.[0]?.login).toBe('grace');
    });

    it('7. BrowserPluginSurfacePlacements ignores 20 unrelated pane state updates and keeps policyContext identity stable', async () => {
        const binding = normalizePluginUiDestinationBindingV1({
            pluginId: 'acme.browser',
            destinationId: 'hosted-panel',
            rendererId: 'panel',
            container: 'browserPanel',
            target: { kind: 'browser', browserViewIdPath: '/browser/viewId' },
        });
        if (!binding) throw new Error('Expected valid browserPanel binding');

        const placement = {
            id: 'surfacePlacement:acme.browser:hosted-panel',
            pluginId: 'acme.browser',
            occurrenceId: 'occ-1',
            contributionKind: 'surfacePlacement' as const,
            descriptorId: 'hosted-panel',
            binding,
            target: { kind: 'browser' as const, browserViewIdPath: '/browser/viewId' },
            renderer: { kind: 'hostedWeb' as const, contributionId: 'panel' },
            display: { label: 'Browser panel' },
            availability: { state: 'available' as const, reason: 'available' as const, diagnostics: [] },
            headerActions: [],
        };
        const projection: PluginUiProjectionModel = {
            ...EMPTY_PLUGIN_UI_PROJECTION,
            installedPackagesById: {
                'acme.browser': PluginProjectionInstalledPackageV2Schema.parse({
                    id: 'acme.browser',
                    displayName: 'Browser panel',
                    version: '1.0.0',
                    enabled: true,
                    source: { kind: 'localPath', locator: 'acme.browser' },
                    occurrenceId: 'occ-1',
                    sourceCustody: { kind: 'development', registeredRootId: 'root-1' },
                    declaresContributionPoints: false,
                }),
            },
            surfacePlacementsById: {
                [placement.id]: placement,
            },
        };
        const focusedTarget = {
            kind: 'localServicePreview' as const,
            targetId: 'preview_1',
            sessionId: 'session_1',
            machineId: 'machine_1',
        };

        let paneApi: ReturnType<typeof useAppPaneScope> | null = null;
        function PaneBridge() {
            paneApi = useAppPaneScope('browser-panels:bs-1');
            return null;
        }

        await renderScreen(
            <AppPaneProvider>
                <PaneBridge />
                <BrowserPluginSurfacePlacements
                    browserSessionId="bs-1"
                    focusedTarget={focusedTarget}
                    platform="web"
                    pluginUiProjection={projection}
                />
            </AppPaneProvider>,
        );

        await act(async () => {
            paneApi!.setRightTabState(placement.id, { isOpen: true });
        });
        const baselineHostRenders = harnessState.placementHostRenders;
        expect(baselineHostRenders).toBeGreaterThanOrEqual(1);
        const firstPolicyContext = harnessState.lastPolicyContexts.at(-1);

        for (let i = 1; i <= 20; i += 1) {
            await act(async () => {
                paneApi!.setRightTabState('unrelated-panel-id', { tick: i });
                paneApi!.setBottomTabState('console', { scroll: i });
            });
        }
        expect(harnessState.placementHostRenders - baselineHostRenders).toBe(0);
        expect(harnessState.lastPolicyContexts.at(-1)).toBe(firstPolicyContext);

        // Closing the placement must still react and unmount the host.
        await act(async () => {
            paneApi!.setRightTabState(placement.id, { isOpen: false });
        });
        await act(async () => {
            paneApi!.setRightTabState(placement.id, { isOpen: true });
        });
        expect(harnessState.placementHostRenders - baselineHostRenders).toBeGreaterThanOrEqual(1);
    });
});
