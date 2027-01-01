import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionAccessFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { Session } from '@/sync/domains/state/storageTypes';

const harnessState = vi.hoisted(() => ({
    routeParams: { id: 'sess-w34b-1', serverId: 'srv-w34b-1', path: 'src/app.ts', sha: 'deadbeef' } as Record<string, string | undefined>,
    fileDetailsRenders: 0,
    commitDetailsRenders: 0,
    managedScopeItemRenders: 0,
    lastManagedScopeItemTitle: null as string | null,
    workflowEditorBodyRenders: 0,
    lastWorkflowPlanReportLabel: null as string | null,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const dimensions = { width: 800, height: 900, scale: 1, fontScale: 1 };
    const native = await createReactNativeWebMock({
        useWindowDimensions: () => dimensions,
    });
    return {
        ...native,
        Platform: { ...native.Platform, OS: 'web' },
        Dimensions: { ...native.Dimensions, get: () => dimensions },
    };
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
    return createExpoRouterMock({ pathname: '/session/sess-w34b-1/file' }).module;
});
vi.mock('expo-crypto', async () => ({ randomUUID: (await import('node:crypto')).randomUUID }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string, params?: Record<string, unknown>) => params ? `${key}:${JSON.stringify(params)}` : key });
});
vi.mock('@/utils/web/radixCjs', async () =>
    (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal,
        { maxHeight: 800, maxWidth: 520, placement: 'bottom' }));
vi.mock('@/components/appShell/workspace/destinationRoute', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/appShell/workspace/destinationRoute')>();
    return {
        ...actual,
        useLocalSearchParams: () => harnessState.routeParams,
        usePathname: () => '/session/sess-w34b-1/file',
        useRouter: () => ({ back: vi.fn(), replace: vi.fn(), push: vi.fn(), pushRetainingCurrent: vi.fn() }),
        useNavigation: () => ({ canGoBack: () => false, goBack: vi.fn(), addListener: () => () => {} }),
        useFocusEffect: () => {},
        useOpenAppSection: () => vi.fn(),
        Stack: { Screen: () => null },
    };
});
vi.mock('@/components/appShell/workspace/DestinationInstanceHost', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/appShell/workspace/DestinationInstanceHost')>();
    return {
        ...actual,
        useDestinationPaneScopeId: (fallback: string) => fallback,
        useDestinationPageTitle: () => {},
        useDestinationInstanceKey: () => null,
    };
});
vi.mock('@/hooks/session/useHydrateSessionForRoute', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/hooks/session/useHydrateSessionForRoute')>(),
    useHydrateSessionForRoute: () => ({ kind: 'available', sessionId: 'sess-w34b-1', serverId: 'srv-w34b-1' }),
}));
vi.mock('@/components/ui/panels/shouldRedirectDetailsRouteToPanes', () => ({
    shouldRedirectDetailsRouteToPanes: () => false,
}));
vi.mock('@/components/sessions/files/views/SessionFileDetailsView', () => ({
    SessionFileDetailsView: (props: { filePath: string }) => {
        harnessState.fileDetailsRenders += 1;
        return React.createElement('SessionFileDetailsView', { filePath: props.filePath });
    },
}));
vi.mock('@/components/sessions/files/views/SessionCommitDetailsView', () => ({
    SessionCommitDetailsView: (props: { sha: string }) => {
        harnessState.commitDetailsRenders += 1;
        return React.createElement('SessionCommitDetailsView', { sha: props.sha });
    },
}));
vi.mock('@/components/settings/machines/managed/useManagedCreationScopeBirth', () => ({
    useManagedCreationScopeBirth: () => ({
        status: 'ready' as const,
        source: { kind: 'session' as const, sessionId: 'sess-w34b-1' },
        retry: vi.fn(),
    }),
}));
vi.mock('@/components/settings/machines/managed/ManagedMachineDetailSections', () => ({
    ManagedScopeRuleRow: () => React.createElement('ManagedScopeRuleRow'),
}));
vi.mock('@/components/ui/lists/Item', () => ({
    Item: (props: { testID?: string; title?: unknown }) => {
        if (props.testID === 'managed-machine.scope-session') {
            harnessState.managedScopeItemRenders += 1;
            harnessState.lastManagedScopeItemTitle = typeof props.title === 'string' ? props.title : null;
        }
        return React.createElement('Item', props);
    },
}));
vi.mock('@/components/workflows/screens/WorkflowEditorBody', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/components/workflows/screens/WorkflowEditorBody')>()),
    WorkflowEditorBody: (props: { reviewPlanRun?: { reportLabel?: string } | null; runReviewSheet?: { reportBack?: { label?: string } } | null }) => {
        harnessState.workflowEditorBodyRenders += 1;
        harnessState.lastWorkflowPlanReportLabel = props.runReviewSheet?.reportBack?.label ?? null;
        return React.createElement('WorkflowEditorBody');
    },
}));
vi.mock('@/components/workflows/editor/WorkflowEditorHeader', () => ({
    WorkflowEditorHeader: () => React.createElement('WorkflowEditorHeader'),
}));
vi.mock('@/components/workflows/editor/WorkflowEditorActionBar', () => ({
    WorkflowEditorActionBar: () => React.createElement('WorkflowEditorActionBar'),
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>(),
    machineRpcWithServerScope: vi.fn(async () => {
        throw new Error('unavailable');
    }),
}));

const homeHarness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homeHarness);
installDisconnectedServerSocketBoundary();
vi.stubEnv('EXPO_PUBLIC_SYSTEM_TASKS_RUNNER_MODE', 'unavailable');
await loadSyncSingletonForTests();

const { storage } = await import('@/sync/domains/state/storage');
const { AppPaneProvider, useAppPaneContext } = await import('@/components/appShell/panes/AppPaneProvider');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { FileScreen } = await import('@/app/(app)/session/[id]/file');
const { CommitScreen } = await import('@/app/(app)/session/[id]/commit');
const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
const { useServerSettingsScreenController } = await import('@/components/settings/server/hooks/useServerSettingsScreenController');
const { updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
const { useVoiceHistoryPendingRecovery } = await import('@/voice/history/useVoiceHistoryPendingRecovery');
const { VOICE_CONVERSATION_SYSTEM_SESSION_KEY } = await import('@/voice/persistence/voiceConversationSystemSessionLookup');
const { ManagedCreationScopeRuleSection } = await import('@/components/settings/machines/managed/ManagedCreationScopeRuleSection');
const { WorkflowEditorHostScreen } = await import('@/components/workflows/screens/WorkflowEditorHostScreen');
const { storeWorkflowReviewedRunSeed } = await import('@/sync/domains/workflows/workflowReviewedRunSeed');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');

function makeSession(overrides: Partial<Session> = {}): Session {
    const now = Date.now();
    return {
        id: 'sess-w34b-1',
        serverId: 'srv-w34b-1',
        seq: 1,
        createdAt: now - 10_000,
        updatedAt: now,
        active: true,
        activeAt: now,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        encryptionMode: 'plain',
        metadataVersion: 1,
        agentStateVersion: 1,
        metadata: {
            path: '/repo/demo',
            host: 'macbook',
            flavor: 'claude',
            summary: { text: 'Initial Session Title', updatedAt: now },
        } as Session['metadata'],
        agentState: null,
        ...overrides,
    };
}

let initialStorageState: ReturnType<typeof storage.getState> | null = null;

beforeEach(async () => {
    if (!initialStorageState) {
        initialStorageState = storage.getState();
    }
    harnessState.routeParams = { id: 'sess-w34b-1', serverId: 'srv-w34b-1', path: 'src/app.ts', sha: 'deadbeef' };
    harnessState.fileDetailsRenders = 0;
    harnessState.commitDetailsRenders = 0;
    harnessState.managedScopeItemRenders = 0;
    harnessState.lastManagedScopeItemTitle = null;
    harnessState.workflowEditorBodyRenders = 0;
    harnessState.lastWorkflowPlanReportLabel = null;
    await homeHarness.reset();
    await updateEffectiveHomeViewState(() => ({
        version: 1,
        groups: [],
        activeTargetKind: null,
        activeTargetId: null,
    }), { scope: 'device' });
});

afterEach(async () => {
    await standardCleanup();
    if (initialStorageState) {
        storage.setState(initialStorageState, true);
    }
});

describe('W34-B UI Pass 9 — Pane, Server-Status & Session Selector Cost Contracts', () => {
    it('1. session/[id]/file.tsx does not re-render on 20 unrelated pane state mutations', async () => {
        let dispatchPane: ((action: any) => void) | null = null;
        function PaneDriver() {
            const { dispatch } = useAppPaneContext((value) => ({ dispatch: value.dispatch }));
            dispatchPane = dispatch;
            return null;
        }

        const screen = await renderScreen(
            <AppPaneProvider>
                <PaneDriver />
                <FileScreen />
            </AppPaneProvider>,
        );

        const scopeId = createSessionPaneScopeId('sess-w34b-1', 'srv-w34b-1');
        const baselineRenders = harnessState.fileDetailsRenders;
        expect(baselineRenders).toBeGreaterThanOrEqual(1);

        for (let i = 0; i < 20; i += 1) {
            await act(async () => {
                dispatchPane?.({
                    type: 'setBottomTabState',
                    scopeId,
                    tabId: 'terminal',
                    nextState: { tick: i },
                });
            });
        }

        // BEFORE: 20 renders (whole useAppPaneScope(scopeId) subscription)
        // AFTER: 0 renders (NO_PANE_SUBSCRIPTION selector; only openDetailsTab is used)
        expect(harnessState.fileDetailsRenders - baselineRenders).toBe(0);
        await screen.unmount();
    });

    it('2. session/[id]/commit.tsx does not re-render on 20 unrelated pane state mutations', async () => {
        let dispatchPane: ((action: any) => void) | null = null;
        function PaneDriver() {
            const { dispatch } = useAppPaneContext((value) => ({ dispatch: value.dispatch }));
            dispatchPane = dispatch;
            return null;
        }

        const screen = await renderScreen(
            <AppPaneProvider>
                <PaneDriver />
                <CommitScreen />
            </AppPaneProvider>,
        );

        const scopeId = createSessionPaneScopeId('sess-w34b-1', 'srv-w34b-1');
        const baselineRenders = harnessState.commitDetailsRenders;
        expect(baselineRenders).toBeGreaterThanOrEqual(1);

        for (let i = 0; i < 20; i += 1) {
            await act(async () => {
                dispatchPane?.({
                    type: 'setRightTabState',
                    scopeId,
                    tabId: 'git',
                    nextState: { tick: i },
                });
            });
        }

        // BEFORE: 20 renders (whole useAppPaneScope(scopeId) subscription)
        // AFTER: 0 renders (NO_PANE_SUBSCRIPTION selector; only openDetailsTab is used)
        expect(harnessState.commitDetailsRenders - baselineRenders).toBe(0);
        await screen.unmount();
    });

    it('3. useServerSettingsScreenController does not re-render on unrelated-server machineListStatusByServerId churn, and still updates on a non-active configured server status change', async () => {
        const homeA = await homeHarness.addHome({ name: 'Home A', serverUrl: 'https://a.w34b.test', accountId: 'acct-a' });
        await homeHarness.addHome({ name: 'Home B', serverUrl: 'https://b.w34b.test', accountId: 'acct-b' });
        // homeB is active after addHome; homeA is non-active configured Home
        let renderCount = 0;
        const hook = await renderHook(
            () => {
                renderCount += 1;
                return useServerSettingsScreenController();
            },
            {
                wrapper: ({ children }) => <InjectedAuthProvider credentials={null}>{children}</InjectedAuthProvider>,
            },
        );
        await waitForHomeGovernance(() =>
            expect(Object.values(hook.getCurrent().authStatusByServerId)).toContain('signedIn'),
        );

        const baselineRenders = renderCount;
        const statuses: Array<'idle' | 'loading' | 'error'> = ['loading', 'idle', 'error'];
        for (let i = 0; i < 20; i += 1) {
            const status = statuses[i % statuses.length]!;
            await act(async () => {
                storage.setState((prev) => ({
                    ...prev,
                    machineListStatusByServerId: {
                        ...prev.machineListStatusByServerId,
                        [`unrelated-server-${i}`]: status,
                    },
                }));
            });
        }

        // BEFORE: 20 renders (whole useMachineListStatusByServerId subscription)
        // AFTER: 0 renders (narrow selector over non-active configured server statuses only)
        expect(renderCount - baselineRenders).toBe(0);

        // Real-change control: non-active configured server status transitions to error -> updates summary
        const beforeSummary = hook.getCurrent().homeConnectionSummaryByServerId[homeA];
        await act(async () => {
            storage.setState((prev) => ({
                ...prev,
                machineListStatusByServerId: {
                    ...prev.machineListStatusByServerId,
                    [homeA]: 'error',
                },
            }));
        });
        const afterSummary = hook.getCurrent().homeConnectionSummaryByServerId[homeA];
        expect(afterSummary).not.toEqual(beforeSummary);
    });

    it('4. useVoiceHistoryPendingRecovery does not re-render on 20 unrelated session ticks and still reacts to blocked_input', async () => {
        const custodySession = makeSession({
            encryptedContentAvailability: 'ready',
            pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0,
            agentState: {},
            metadata: {
                path: '/repo/demo',
                host: 'macbook',
                flavor: 'claude',
                systemSessionV1: {
                    v: 1,
                    key: VOICE_CONVERSATION_SYSTEM_SESSION_KEY,
                    hidden: true,
                },
            } as Session['metadata'],
        });
        storage.setState((prev) => ({
            ...prev,
            sessions: { ...prev.sessions, [custodySession.id]: custodySession },
        }));

        const address = { sessionId: custodySession.id, serverId: 'srv-w34b-1' };
        let renderCount = 0;
        const hook = await renderHook(() => {
            renderCount += 1;
            return useVoiceHistoryPendingRecovery(address);
        });
        expect(hook.getCurrent()).toBeNull();
        const baselineRenders = renderCount;

        for (let i = 0; i < 20; i += 1) {
            await act(async () => {
                storage.setState((prev) => ({
                    ...prev,
                    sessions: {
                        ...prev.sessions,
                        [custodySession.id]: {
                            ...prev.sessions[custodySession.id]!,
                            seq: 10 + i,
                            updatedAt: Date.now() + i,
                            thinking: i % 2 === 0,
                        },
                    },
                }));
            });
        }

        // BEFORE: 20 renders (broad useSession subscription)
        // AFTER: 0 renders (primitive boolean selector)
        expect(renderCount - baselineRenders).toBe(0);

        // Real-change control: blocked pending user message arrives -> recovery becomes available with stable identity
        await act(async () => {
            storage.setState((prev) => ({
                ...prev,
                sessions: {
                    ...prev.sessions,
                    [custodySession.id]: {
                        ...prev.sessions[custodySession.id]!,
                        pendingCount: 1,
                        pendingBlockedCount: 1,
                        pendingVersion: 2,
                    },
                },
            }));
        });
        const activeRecovery = hook.getCurrent();
        expect(activeRecovery).not.toBeNull();
        expect(activeRecovery?.address).toBe(address);
    });

    it('5. ManagedCreationScopeRuleSection ScopeSessionRow does not re-render on 20 unrelated session ticks and updates when session title changes', async () => {
        const session = makeSession();
        storage.setState((prev) => ({
            ...prev,
            sessions: { ...prev.sessions, [session.id]: session },
        }));

        const binding = {
            serverId: 'srv-w34b-1',
            accountId: 'acct-1',
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        } as any;
        const machine = {
            machineId: 'mach-1',
            custodianAccountId: 'acct-1',
            launch: { name: 'Worker 1' },
        } as any;

        const screen = await renderScreen(
            <InjectedAuthProvider credentials={null}>
                <ManagedCreationScopeRuleSection
                    machine={machine}
                    serverId="srv-w34b-1"
                    binding={binding}
                    supportedEffects={['stop', 'delete']}
                />
            </InjectedAuthProvider>,
        );

        expect(harnessState.lastManagedScopeItemTitle).toBe('Initial Session Title');
        const baselineRenders = harnessState.managedScopeItemRenders;

        for (let i = 0; i < 20; i += 1) {
            await act(async () => {
                storage.setState((prev) => ({
                    ...prev,
                    sessions: {
                        ...prev.sessions,
                        [session.id]: {
                            ...prev.sessions[session.id]!,
                            seq: 100 + i,
                            updatedAt: Date.now() + i,
                            thinking: i % 2 === 0,
                        },
                    },
                }));
            });
        }

        // BEFORE: 20 renders (broad useSession in ScopeSessionRow)
        // AFTER: 0 renders (narrow useSessionSelector on title/subtitle)
        expect(harnessState.managedScopeItemRenders - baselineRenders).toBe(0);

        // Real-change control: session summary title updates -> row updates
        await act(async () => {
            storage.setState((prev) => ({
                ...prev,
                sessions: {
                    ...prev.sessions,
                    [session.id]: {
                        ...prev.sessions[session.id]!,
                        metadata: {
                            ...prev.sessions[session.id]!.metadata!,
                            summary: { text: 'Renamed Scope Session', updatedAt: Date.now() + 100 },
                        },
                    },
                },
            }));
        });
        expect(harnessState.lastManagedScopeItemTitle).toBe('Renamed Scope Session');
        await screen.unmount();
    });

    it('6. WorkflowEditorHostScreen does not re-render on 20 unrelated planOrigin session ticks and still reacts when planOrigin summary changes', async () => {
        const serverId = await homeHarness.addHome({
            name: 'Workflow Home',
            serverUrl: 'https://wf.w34b.test',
            accountId: 'acct-wf',
        });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());

        const originSession = makeSession({
            id: 'sess-origin-wf',
            serverId,
            access: createSessionAccessFixture(),
            metadata: {
                path: '/repo/demo',
                host: 'macbook',
                flavor: 'claude',
                summary: { text: 'Origin Plan Session', updatedAt: Date.now() },
            } as Session['metadata'],
        });
        storage.setState((prev) => ({
            ...prev,
            profileScope: { serverId, accountId: 'acct-wf' },
            sessions: { ...prev.sessions, [originSession.id]: originSession },
        }));

        const lifetime = {
            scope: { serverId, accountId: 'acct-wf' },
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        };
        const seedId = storeWorkflowReviewedRunSeed({
            name: 'Plan Review Flow',
            project: { machineId: 'mach-1', directory: '/repo/demo' },
            definition: createWorkflowDefinitionFixture(),
            executionTarget: { kind: 'session' },
            inputs: {},
            sourceRunId: 'run-origin-1',
            planReview: {
                invocationId: 'inv-1',
                expectedContentRevision: 'rev-1',
                value: {},
                completeReview: false,
                originSessionId: originSession.id,
            },
        }, lifetime);

        const screen = await renderScreen(
            <AppPaneProvider>
                <WorkflowEditorHostScreen
                    source={{ kind: 'new', reviewedRunSeedId: seedId }}
                    accountLifetime={lifetime}
                />
            </AppPaneProvider>,
        );

        const baselineRenders = harnessState.workflowEditorBodyRenders;
        expect(baselineRenders).toBeGreaterThanOrEqual(1);

        for (let i = 0; i < 20; i += 1) {
            await act(async () => {
                storage.setState((prev) => ({
                    ...prev,
                    sessions: {
                        ...prev.sessions,
                        [originSession.id]: {
                            ...prev.sessions[originSession.id]!,
                            seq: 200 + i,
                            updatedAt: Date.now() + i,
                            thinking: i % 2 === 0,
                        },
                    },
                }));
            });
        }

        // BEFORE: 20 renders of entire 2,779-line WorkflowEditorHostScreen
        // AFTER: 0 renders (narrow useSessionSelector on ownedPlanOriginId + summaryText)
        expect(harnessState.workflowEditorBodyRenders - baselineRenders).toBe(0);

        // Real-change control: origin session summary changes -> host updates
        await act(async () => {
            storage.setState((prev) => ({
                ...prev,
                sessions: {
                    ...prev.sessions,
                    [originSession.id]: {
                        ...prev.sessions[originSession.id]!,
                        metadata: {
                            ...prev.sessions[originSession.id]!.metadata!,
                            summary: { text: 'Updated Origin Session', updatedAt: Date.now() + 500 },
                        },
                    },
                },
            }));
        });
        expect(harnessState.workflowEditorBodyRenders).toBeGreaterThan(baselineRenders);
        await screen.unmount();
    });
});
