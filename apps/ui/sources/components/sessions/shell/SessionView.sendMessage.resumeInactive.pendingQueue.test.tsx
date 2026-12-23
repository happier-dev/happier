import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { findTestInstanceByTypeWithProps } from '@/dev/testkit/render/renderScreen';
import type { createModalModuleMock } from '@/dev/testkit/mocks/modal';
import type { ResumeSessionResult } from '@/sync/ops/sessions';
import type { LocalSettings } from '@/sync/domains/settings/localSettings';
import type { Settings } from '@/sync/domains/settings/settings';
import type { Project } from '@/sync/runtime/orchestration/projectManager';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import type { StorageState } from '@/sync/store/types';
import { emitSessionResumeRequest } from '@/components/sessions/model/sessionResumeRequests';
import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const testAccountScope = vi.hoisted(() => ({ serverId: 'server-1', accountId: 'account-cache' }));
const previousDev = (globalThis as { __DEV__?: boolean }).__DEV__;
const enqueuePendingMessageSpy = vi.hoisted(() => vi.fn(async (..._args: any[]) => {}));
const sendMessageSpy = vi.hoisted(() => vi.fn(async (..._args: any[]) => {}));
const submitMessageSpy = vi.hoisted(() => vi.fn(async (..._args: any[]) => {}));
const sendPendingMessageNowSpy = vi.hoisted(() => vi.fn(async (..._args: any[]) => ({ type: 'retry_scheduled' as const, persistence: 'pending' as const })));
const updatePendingRequestedActionSpy = vi.hoisted(() => vi.fn(async (..._args: any[]) => {}));
const resumeSessionSpy = vi.hoisted(() =>
    vi.fn<(..._args: any[]) => Promise<ResumeSessionResult>>(async (..._args: any[]) => ({
        type: 'error' as const,
        errorCode: 'DAEMON_RPC_UNAVAILABLE' as const,
        errorMessage: 'Daemon RPC is not available',
    })),
);
const routerPushSpy = vi.hoisted(() => vi.fn());
const canResumeSessionWithOptionsSpy = vi.hoisted(() =>
    vi.fn((_metadata: unknown, options: { machineId?: string | null } | null | undefined) => options?.machineId === 'm-target'),
);
const resumeCapabilityMachineIds = vi.hoisted(() => [] as string[]);
const resumeCapabilityServerIds = vi.hoisted(() => [] as string[]);
const cliDetectionServerIds = vi.hoisted(() => [] as string[]);
const ensureAgentInstallablesBackgroundSpy = vi.hoisted(
    () => vi.fn<(params: unknown) => Promise<void>>(async () => {}),
);
const modalMockState = vi.hoisted(() => ({
    current: null as ReturnType<typeof createModalModuleMock> | null,
}));
const settingsState = vi.hoisted(() => ({
    current: { experiments: true, featureToggles: {}, codexBackendMode: 'acp' } as Record<string, unknown>,
}));
const sessionMetadataOverrides = vi.hoisted(() => ({
    current: {} as Record<string, unknown>,
}));
const sessionStateOverrides = vi.hoisted(() => ({
    current: {} as Record<string, unknown>,
}));
const pendingMessagesState = vi.hoisted(() => ({
    current: { messages: [], discarded: [], isLoaded: true } as {
        messages: PendingMessage[];
        discarded: [];
        isLoaded: boolean;
    },
    listeners: new Set<() => void>(),
}));
const shellSessionOverride = vi.hoisted(() => ({
    current: null as Record<string, unknown> | null,
}));
const publishLiveSessionState = vi.hoisted(() => ({
    current: null as ((patch: Record<string, unknown>) => void) | null,
}));
const resetLiveSessionState = vi.hoisted(() => ({
    current: null as (() => void) | null,
}));
const publishProfileScope = vi.hoisted(() => ({
    current: null as ((scope: StorageState['profileScope']) => void) | null,
}));
const machineEncryptionAvailable = vi.hoisted(() => ({
    current: false,
}));
const inactiveSessionUiState = vi.hoisted(() => ({
    current: { noticeKind: 'none', inactiveStatusTextKey: null, shouldShowInput: true } as {
        noticeKind: 'none' | 'not-resumable' | 'machine-offline';
        inactiveStatusTextKey: 'session.inactiveResumable' | 'session.inactiveMachineOffline' | 'session.inactiveNotResumable' | null;
        shouldShowInput: boolean;
    },
}));
const sessionOptimisticThinkingAt = vi.hoisted(() => ({
    current: null as number | null,
}));
const sessionResumingAt = vi.hoisted(() => ({
    current: null as number | null,
}));
const sessionMachineReachability = vi.hoisted(() => ({
    current: { machineReachable: true, machineOnline: true, machineRpcTargetAvailable: true },
}));
const draftHookState = vi.hoisted(() => ({
    valuesBySessionId: new Map<string, string>(),
}));
const resolveSessionComposerSendMock = vi.hoisted(() =>
    vi.fn((...args: any[]) => {
        const first = args[0] as { input?: unknown } | undefined;
        return { kind: 'send' as const, text: String(first?.input ?? '') };
    }),
);
const themeColors = vi.hoisted(() => ({
    text: '#000',
    textSecondary: '#666',
    textLink: '#00f',
    surface: '#fff',
    surfaceHigh: '#f5f5f5',
    divider: '#ddd',
    border: '#ddd',
    indigo: '#5856D6',
    accent: {
        blue: '#007AFF',
        green: '#34C759',
        orange: '#FF9500',
        yellow: '#FFCC00',
        red: '#FF3B30',
        indigo: '#5856D6',
        purple: '#AF52DE',
    },
    modal: { border: '#ddd' },
    input: { background: '#f5f5f5' },
    header: { tint: '#000' },
    status: { error: '#f00' },
    radio: { active: '#007AFF' },
    shadow: { color: '#000', opacity: 0.2 },
    box: {
        warning: {
            background: '#fffbe6',
            border: '#ffe58f',
            text: '#8c6d1f',
        },
    },
    groupped: { background: '#F5F5F5', chevron: '#C7C7CC', sectionTitle: '#8E8E93' },
}));

let authCredentials: any = { token: 't', secret: 's' };
const pendingFireAndForget: Promise<unknown>[] = [];

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock();
});
vi.mock('expo-linear-gradient', () => ({
    LinearGradient: 'LinearGradient',
}));
vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));
vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock('@react-navigation/native', () => ({
    useFocusEffect: () => {},
    useIsFocused: () => true,
}));
vi.mock('@/auth/context/AuthContext', () => ({
    useAuth: () => ({ credentials: authCredentials }),
}));

installSessionShellCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: 'View',
            Text: 'Text',
            Pressable: 'Pressable',
            ActivityIndicator: 'ActivityIndicator',
            Easing: {
                bezier: vi.fn(() => ({})),
                linear: {},
            },
            Animated: {
                View: 'Animated.View',
                Value: class {
                    private _value: number;

                    constructor(value: number) {
                        this._value = value;
                    }

                    interpolate() {
                        return this;
                    }
                },
                timing: () => ({
                    start: (callback?: any) => callback?.({ finished: true }),
                }),
            },
            AccessibilityInfo: {
                isReduceMotionEnabled: vi.fn(async () => false),
                addEventListener: vi.fn(() => ({ remove: vi.fn() })),
            },
            Dimensions: {
                get: () => ({ width: 800, height: 600, scale: 2, fontScale: 1 }),
            },
            useWindowDimensions: () => ({ width: 1200, height: 800 }),
            Platform: {
                OS: 'ios',
                select: (spec: Record<string, unknown>) =>
                    spec && Object.prototype.hasOwnProperty.call(spec, 'ios')
                        ? (spec as any).ios
                        : (spec as any).default,
            },
        });
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: themeColors,
        });
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({
            pathname: '/',
            router: {
                push: (...args: any[]) => routerPushSpy(...args),
                back: vi.fn(),
                replace: vi.fn(),
                setParams: vi.fn(),
            },
        }).module;
    },
    text: async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
        translate: (key: string) => key,
    }),
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        const modalMock = createModalModuleMock({ confirmResult: true });
        modalMockState.current = modalMock;
        return modalMock.module;
    },
    storage: async (importOriginal) => {
        const { createStorageModuleStub, createStorageStoreMock } = await import('@/dev/testkit/mocks/storage');
        const { settingsDefaults } = await import('@/sync/domains/settings/settings');
        const defaultSessionMetadata = {
            machineId: 'm-stale',
            flavor: 'codex',
            version: '0.1.0',
            path: '/tmp/target',
            homeDir: '/tmp',
            codexSessionId: 'codex-session-1',
        };
        const session: any = {
            id: 's1',
            serverId: 'server-cache',
            seq: 0,
            get presence() {
                return sessionStateOverrides.current.presence ?? 0;
            },
            get active() {
                return sessionStateOverrides.current.active ?? false;
            },
            get activeAt() {
                return sessionStateOverrides.current.activeAt ?? 0;
            },
            get pendingActivationAuthorization() {
                return sessionStateOverrides.current.pendingActivationAuthorization ?? null;
            },
            accessLevel: 'edit',
            get pendingVersion() {
                return sessionStateOverrides.current.pendingVersion ?? 2;
            },
            get metadata() {
                return {
                    ...defaultSessionMetadata,
                    ...sessionMetadataOverrides.current,
                };
            },
            agentState: {},
            get optimisticThinkingAt() {
                return sessionOptimisticThinkingAt.current;
            },
            get resumingAt() {
                return sessionResumingAt.current;
            },
            ...sessionStateOverrides.current,
        };
        const localSettingsFixture: Partial<LocalSettings> = {
            acknowledgedCliVersions: {},
            uiMultiPanePanelsEnabled: false,
            detailsPaneTabsBehavior: 'preview',
            rightPaneWidthPx: 360,
            rightPaneWidthBasisPx: 1200,
            detailsPaneWidthPx: 520,
            detailsPaneWidthBasisPx: 1200,
        };

        const settingsFixture: Partial<Settings> = {
            experiments: true,
            featureToggles: {},
            codexBackendMode: 'acp',
            sessionMessageSendMode: 'server_pending',
            sessionBusySteerSendPolicy: 'steer_immediately',
            sessionInactiveResumePolicy: 'when_available',
        };
        const projectFixture: Project = {
            id: 'project-1',
            key: {
                machineId: 'm-target',
                path: '/tmp/target',
            },
            sessionIds: ['s1'],
            createdAt: 1,
            updatedAt: 1,
        };

        const sessionSubscriptionListeners = new Set<() => void>();
        let storageSnapshot: StorageState;
        const publishSessionSnapshot = () => {
            for (const listener of sessionSubscriptionListeners) listener();
        };
        const baseStorage = createStorageStoreMock({
                    profileScope: testAccountScope,
                    sessions: { s1: session },
                    machines: {
                        'm-target': {
                            id: 'm-target',
                            seq: 1,
                            createdAt: 1,
                            updatedAt: 1,
                            active: true,
                            activeAt: 10,
                            metadata: {
                                host: 'workstation.local',
                                platform: 'darwin',
                                happyCliVersion: '0.0.0',
                                happyHomeDir: '/tmp/.happy-dev',
                                homeDir: '/tmp',
                            },
                            metadataVersion: 1,
                            daemonState: null,
                            daemonStateVersion: 0,
                        },
                    },
                    getProjectForSession: (sessionId: string) =>
                        sessionId === 's1' ? projectFixture : null,
                    settings: {
                        ...settingsDefaults,
                        ...settingsFixture,
                        ...settingsState.current,
                        experiments: true,
                        featureToggles: {},
                        codexBackendMode: 'acp',
                    },
                    sessionListViewDataByServerId: {},
                    markSessionResuming: (sessionId: string) => {
                        const current = storageSnapshot.sessions[sessionId];
                        if (!current) return;
                        const resumingAt = Date.now();
                        sessionResumingAt.current = resumingAt;
                        storageSnapshot = {
                            ...storageSnapshot,
                            sessions: {
                                ...storageSnapshot.sessions,
                                [sessionId]: { ...current, resumingAt },
                            },
                        };
                        publishSessionSnapshot();
                    },
                    clearSessionResuming: (sessionId: string) => {
                        const current = storageSnapshot.sessions[sessionId];
                        if (!current || current.resumingAt == null) return;
                        sessionResumingAt.current = null;
                        storageSnapshot = {
                            ...storageSnapshot,
                            sessions: {
                                ...storageSnapshot.sessions,
                                [sessionId]: { ...current, resumingAt: null },
                            },
                        };
                        publishSessionSnapshot();
                    },
        });
        storageSnapshot = baseStorage.getState();
        const baselineSession = storageSnapshot.sessions.s1;
        resetLiveSessionState.current = () => {
            storageSnapshot = {
                ...storageSnapshot,
                profileScope: testAccountScope,
                sessions: {
                    ...storageSnapshot.sessions,
                    ...(baselineSession ? { s1: baselineSession } : {}),
                },
            };
            publishSessionSnapshot();
        };
        publishProfileScope.current = (profileScope) => {
            storageSnapshot = { ...storageSnapshot, profileScope };
            publishSessionSnapshot();
        };
        publishLiveSessionState.current = (patch) => {
            const current = storageSnapshot.sessions.s1;
            if (!current) return;
            storageSnapshot = {
                ...storageSnapshot,
                sessions: {
                    ...storageSnapshot.sessions,
                    s1: { ...current, ...patch },
                },
            };
            publishSessionSnapshot();
        };
        const storage = Object.assign(
            ((selector?: (state: StorageState) => unknown) => {
                const select = selector ?? ((state: StorageState) => state);
                return React.useSyncExternalStore(
                    (listener) => {
                        sessionSubscriptionListeners.add(listener);
                        return () => sessionSubscriptionListeners.delete(listener);
                    },
                    () => select(storageSnapshot),
                    () => select(storageSnapshot),
                );
            }) as typeof baseStorage,
            {
                getState: () => storageSnapshot,
                getInitialState: () => storageSnapshot,
                subscribe: baseStorage.subscribe,
                setState: baseStorage.setState,
            },
        );

        return createStorageModuleStub({
            storage,
            useSession: () => storage((state) => state.sessions.s1),
            useIsDataReady: () => true,
            useRealtimeStatus: () => 'connected',
            useSessionMessages: () => ({ messages: [], isLoaded: true }),
            useSessionTranscriptIds: () => ({ ids: [], isLoaded: true }),
            useSessionSubagentSourceMessages: () => [],
            useSessionPendingMessages: () => React.useSyncExternalStore(
                (listener) => {
                    pendingMessagesState.listeners.add(listener);
                    return () => pendingMessagesState.listeners.delete(listener);
                },
                () => pendingMessagesState.current,
            ),
            useSessionReviewCommentsDrafts: () => [],
            useSessionUsage: () => null,
            useProfile: () => null,
            useActiveServerAccountScope: () => storage((state) => state.profileScope ?? null),
            useLocalSetting: (key: keyof LocalSettings) => (localSettingsFixture as any)[key],
            useLocalSettingMutable: (key: keyof LocalSettings) => [(localSettingsFixture as any)[key], vi.fn()],
            useSetting: (key: keyof Settings) => ((settingsState.current as any)[key] ?? (settingsFixture as any)[key]),
            useSettings: () => ({
                ...settingsFixture,
                ...settingsState.current,
                experiments: true,
                featureToggles: {},
                codexBackendMode: 'acp',
            }) as any,
            useAutomations: () => [],
            useSessionAutomationsEnabledCount: () => 0,
            useOpenApprovalArtifactsForSession: () => [],
            useMachine: () => null,
        });
    },
});

vi.mock('./sessionViewStableSession', async (importOriginal) => {
    const original = await importOriginal<typeof import('./sessionViewStableSession')>();
    return {
        ...original,
        useSessionViewShellSession: (...args: Parameters<typeof original.useSessionViewShellSession>) => {
            const live = original.useSessionViewShellSession(...args);
            return (shellSessionOverride.current ?? live) as typeof live;
        },
    };
});

vi.mock('@/components/sessions/transcript/AgentContentView', () => ({
    AgentContentView: (props: any) => React.createElement('AgentContentView', props, props.input ?? null),
}));
vi.mock('@/components/sessions/transcript/ChatHeaderView', () => ({
    ChatHeaderView: () => null,
}));
vi.mock('@/components/sessions/transcript/ChatList', () => ({
    ChatList: () => null,
}));
vi.mock('@/components/ui/empty/EmptyMessages', () => ({
    EmptyMessages: () => null,
}));
vi.mock('@/components/ui/forms/Deferred', () => ({
    Deferred: (props: any) => React.createElement(React.Fragment, null, props.children),
}));
vi.mock('@/components/sessions/actions/SessionHeaderActionMenu', () => ({
    SessionHeaderActionMenu: () => null,
}));
vi.mock('@/components/voice/surface/VoiceSurface', () => ({
    VoiceSurface: () => null,
}));
vi.mock('@/components/sessions/agentInput', () => ({
    AgentInput: (props: any) => React.createElement('AgentInput', {
        testID: 'session-agent-input',
        ...props,
    }),
}));
vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: () => false,
}));
vi.mock('@/hooks/server/useFeatureDecision', () => {
    const disabledDecision = { state: 'disabled' as const };
    return {
        useFeatureDecision: () => disabledDecision,
    };
});
vi.mock('@/hooks/auth/useCLIDetection', () => ({
    useCLIDetection: (_machineId: string | null, options?: { serverId?: string | null }) => {
        cliDetectionServerIds.push(typeof options?.serverId === 'string' ? options.serverId : '');
        return {
            available: {},
            login: {},
            authStatus: {},
            resolvedPath: {},
            resolutionSource: {},
            tmux: null,
            isDetecting: false,
            timestamp: 1,
            refresh: vi.fn(),
        };
    },
}));
vi.mock('@/utils/platform/responsive', () => ({
    getDeviceType: () => 'phone',
    useDeviceType: () => 'phone',
    useHeaderHeight: () => 0,
    useIsLandscape: () => false,
    useIsTablet: () => false,
}));
vi.mock('@/hooks/session/useDraft', () => ({
    useDraft: (_sessionId: string, textStore: { getPrompt: () => string; setPrompt: (next: string) => void }) => {
        const onChange = textStore.setPrompt;
        draftHookState.valuesBySessionId.set(_sessionId, textStore.getPrompt());
        return {
        clearDraft: () => {
            draftHookState.valuesBySessionId.set(_sessionId, '');
            onChange('');
        },
        setDraftValue: (nextValueOrUpdater: string | ((currentValue: string) => string)) => {
            const currentValue = draftHookState.valuesBySessionId.get(_sessionId) ?? '';
            const nextValue = typeof nextValueOrUpdater === 'function'
                ? nextValueOrUpdater(currentValue)
                : nextValueOrUpdater;
            draftHookState.valuesBySessionId.set(_sessionId, nextValue);
            onChange(nextValue);
        },
        clearDraftForSessionIfCurrentValueMatches: (snapshot: Readonly<{ text: string }>) => {
            const currentValue = draftHookState.valuesBySessionId.get(_sessionId) ?? '';
            if (currentValue !== snapshot.text) return false;
            draftHookState.valuesBySessionId.set(_sessionId, '');
            onChange('');
            return true;
        },
        restoreDraftForSessionIfCurrentValueMatches: (
            snapshot: Readonly<{ text: string }>,
            expectedCurrentValue: string,
        ) => {
            const currentValue = draftHookState.valuesBySessionId.get(_sessionId) ?? '';
            if (currentValue !== expectedCurrentValue) return false;
            draftHookState.valuesBySessionId.set(_sessionId, snapshot.text);
            onChange(snapshot.text);
            return true;
        },
        restoreComposerSnapshot: (snapshot: Readonly<{ text: string }>) => {
            draftHookState.valuesBySessionId.set(_sessionId, snapshot.text);
            onChange(snapshot.text);
        },
        };
    },
}));
vi.mock('@/components/sessions/model/inactiveSessionUi', () => ({
    getInactiveSessionUiState: (opts: { isSessionActive: boolean }) => opts.isSessionActive
        ? { noticeKind: 'none', inactiveStatusTextKey: null, shouldShowInput: true }
        : inactiveSessionUiState.current,
}));
vi.mock('@/components/sessions/model/resolveSessionMachineReachability', () => ({
    resolveSessionMachineReachability: () => true,
}));
vi.mock('@/components/sessions/model/useSessionMachineReachability', () => ({
    useSessionMachineReachability: () => sessionMachineReachability.current,
}));
vi.mock('@/components/sessions/model/useSessionMachineTarget', () => ({
    useSessionMachineTarget: () => ({
        machineId: 'm-target',
        basePath: '/tmp/target',
    }),
    useSessionMachineControlTarget: () => ({
        machineId: 'm-target',
        basePath: '/tmp/target',
        confidence: 'reachable',
    }),
}));
vi.mock('@/sync/domains/server/serverRuntime', () => ({
    getActiveServerSnapshot: () => ({ serverId: testAccountScope.serverId }),
    subscribeActiveServer: (listener: any) => {
        listener({ serverId: testAccountScope.serverId });
        return () => {};
    },
}));
vi.mock('@/voice/session/voiceSession', () => ({
    useVoiceSessionSnapshot: () => ({ status: 'disconnected' }),
    voiceSessionManager: {},
}));
vi.mock('@/sync/sync', () => ({
    sync: {
        markSessionViewed: async () => {},
        fetchPendingMessages: async () => {},
        publishSessionPermissionModeToMetadata: async () => {},
        publishSessionAcpSessionModeOverrideToMetadata: async () => {},
        publishSessionAcpConfigOptionOverrideToMetadata: async () => {},
        publishSessionModelOverrideToMetadata: async () => {},
        refreshSessions: async () => {},
        onSessionVisible: () => {},
        markSessionLiveTailIntent: () => {},
        sendMessage: (...args: any[]) => sendMessageSpy(...args),
        enqueuePendingMessage: (...args: any[]) => enqueuePendingMessageSpy(...args),
        sendPendingMessageNow: (...args: any[]) => sendPendingMessageNowSpy(...args),
        updatePendingRequestedAction: (...args: any[]) => updatePendingRequestedActionSpy(...args),
        submitMessage: (...args: any[]) => submitMessageSpy(...args),
        encryption: {
            getMachineEncryption: () => (machineEncryptionAvailable.current ? { keyId: 'machine-key' } : null),
        },
    },
}));
vi.mock('@/sync/ops', async (importOriginal) => {
    const { createSyncOpsModuleMock } = await import('@/dev/testkit/mocks/syncOps');
    return createSyncOpsModuleMock({
        importOriginal,
        overrides: {
            sessionAbort: vi.fn(),
            resumeSession: (...args: any[]) => resumeSessionSpy(...args),
            ensureSessionRuntimeForPendingInput: (...args: any[]) => resumeSessionSpy(...args),
            sessionAttachmentsUploadFile: vi.fn(),
        },
    });
});
vi.mock('@/sync/ops/actions/defaultActionExecutor', () => ({
    createDefaultActionExecutor: () => ({ execute: vi.fn() }),
}));
vi.mock('@/sync/ops/sessionMachineTarget', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/ops/sessionMachineTarget')>();
    return {
        ...actual,
        readMachineTargetForSession: () => ({
            machineId: 'm-target',
            basePath: '/tmp/target',
        }),
        readMachineControlTargetForSession: () => ({
            machineId: 'm-target',
            basePath: '/tmp/target',
            confidence: 'reachable',
        }),
    };
});
vi.mock('@/agents/hooks/useResumeCapabilityOptions', () => ({
    useResumeCapabilityOptions: (input: { machineId?: string | null; serverId?: string | null }) => {
        resumeCapabilityMachineIds.push(typeof input?.machineId === 'string' ? input.machineId : '');
        resumeCapabilityServerIds.push(typeof input?.serverId === 'string' ? input.serverId : '');
        return {
            resumeCapabilityOptions: {
                machineId: typeof input?.machineId === 'string' ? input.machineId : null,
            },
        };
    },
}));
vi.mock('@/agents/runtime/resumeCapabilities', () => ({
    canResumeSessionWithOptions: (metadata: unknown, options: { machineId?: string | null } | null | undefined) =>
        canResumeSessionWithOptionsSpy(metadata, options),
    canContinueSessionWithFreshSpawn: () => false,
    getAgentVendorResumeId: () => null,
}));
vi.mock('@/sync/domains/input/slashCommands/resolveSessionComposerSend', () => ({
    resolveSessionComposerSend: (...args: any[]) => resolveSessionComposerSendMock(...args),
}));
vi.mock('@/sync/domains/permissions/permissionModeApply', () => ({
    applyPermissionModeSelection: async () => {},
}));
vi.mock('@/sync/domains/sessionControl/sessionModeControl', () => ({
    supportsSessionModeOverrides: () => false,
}));
vi.mock('@/sync/domains/session/control/localControlSwitch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/domains/session/control/localControlSwitch')>()),
    shouldRenderChatTimelineForSession: () => true,
}));
vi.mock('@/sync/runtime/time', () => ({
    nowServerMs: () => 0,
}));
vi.mock('@/capabilities/ensureAgentInstallablesBackground', () => ({
    ensureAgentInstallablesBackground: (params: any) => ensureAgentInstallablesBackgroundSpy(params),
}));
vi.mock('@/utils/system/fireAndForget', () => ({
    fireAndForget: (promise: Promise<unknown>, options?: { tag?: string }) => {
        if (options?.tag?.startsWith('SessionView.sendMessage.')) {
            pendingFireAndForget.push(promise);
        }
        return promise;
    },
}));
vi.mock('@/utils/timing/runAfterInteractionsWithFallback', () => ({
    runAfterInteractionsWithFallback: () => () => {},
}));
describe('SessionView (sendMessage resumeInactive pendingQueue)', () => {
    const AppPaneProviderWrapper = ({ children }: { children?: React.ReactNode }) => (
        <AppPaneProvider>{children ?? null}</AppPaneProvider>
    );

    async function renderSessionView(props: { routeServerId?: string } = {}) {
        const { SessionView } = await import('./SessionView');
        return renderScreen(
            <SessionView id="s1" routeServerId={props.routeServerId} />,
            {
                wrapper: AppPaneProviderWrapper,
            },
        );
    }

    function findAgentInput(screen: Awaited<ReturnType<typeof renderSessionView>>) {
        const agentInput = screen.findByTestId('session-agent-input')
            ?? findTestInstanceByTypeWithProps(screen.tree, 'AgentInput' as any, {});
        if (!agentInput) {
            throw new Error('Expected SessionView to render AgentInput');
        }
        return agentInput as any;
    }

    function durablePendingRow(
        localId: string,
        action: 'send_now' | 'enqueue' = 'send_now',
    ): PendingMessage {
        return {
            id: `pending-${localId}`,
            localId,
            createdAt: 200,
            updatedAt: 200,
            source: 'server_pending',
            messageRole: 'user',
            pendingDeliveryStatus: 'server_queued',
            requestedAction: { v: 1, kind: action },
            text: 'parked input',
            rawRecord: { role: 'user', content: { type: 'text', text: 'parked input' } },
        };
    }

    beforeEach(async () => {
        (globalThis as { __DEV__?: boolean }).__DEV__ = false;
        authCredentials = { token: 't', secret: 's' };
        enqueuePendingMessageSpy.mockClear();
        sendPendingMessageNowSpy.mockClear();
        updatePendingRequestedActionSpy.mockClear();
        sendMessageSpy.mockClear();
        submitMessageSpy.mockClear();
        resumeCapabilityMachineIds.length = 0;
        resumeCapabilityServerIds.length = 0;
        cliDetectionServerIds.length = 0;
        settingsState.current = { experiments: true, featureToggles: {}, codexBackendMode: 'acp' };
        sessionMetadataOverrides.current = {};
        sessionStateOverrides.current = {};
        pendingMessagesState.listeners.clear();
        pendingMessagesState.current = { messages: [], discarded: [], isLoaded: true };
        shellSessionOverride.current = null;
        resetLiveSessionState.current?.();
        draftHookState.valuesBySessionId.clear();
        machineEncryptionAvailable.current = true;
        sessionOptimisticThinkingAt.current = null;
        sessionResumingAt.current = null;
        sessionMachineReachability.current = { machineReachable: true, machineOnline: true, machineRpcTargetAvailable: true };
        const { storage } = await import('@/sync/domains/state/storage');
        const { registerStorageStateReader } = await import('@/sync/domains/state/storageStateReaderBridge');
        registerStorageStateReader(() => storage.getState());
        storage.getState().clearSessionResuming('s1');
        inactiveSessionUiState.current = { noticeKind: 'none', inactiveStatusTextKey: null, shouldShowInput: true };
        canResumeSessionWithOptionsSpy.mockReset();
        canResumeSessionWithOptionsSpy.mockImplementation(
            (_metadata: unknown, options: { machineId?: string | null } | null | undefined) => options?.machineId === 'm-target',
        );
        resumeSessionSpy.mockReset();
        resumeSessionSpy.mockImplementation(async () => ({
            type: 'error' as const,
            errorCode: 'DAEMON_RPC_UNAVAILABLE' as const,
            errorMessage: 'Daemon RPC is not available',
        }));
        routerPushSpy.mockReset();
        ensureAgentInstallablesBackgroundSpy.mockClear();
        modalMockState.current?.spies.alert.mockReset();
        modalMockState.current?.spies.show.mockClear();
        modalMockState.current?.spies.confirm.mockReset();
        modalMockState.current?.spies.confirm.mockResolvedValue(true);
        resolveSessionComposerSendMock.mockReset();
        pendingFireAndForget.length = 0;
    });

    afterEach(() => {
        standardCleanup();
        pendingFireAndForget.length = 0;
        vi.clearAllMocks();
        (globalThis as { __DEV__?: boolean }).__DEV__ = previousDev;
    });

    it('uses the live store session for composer status and send when the retained shell session lags', async () => {
        await import('./SessionView');
        publishLiveSessionState.current?.({
            active: true,
            activeAt: 100,
            presence: 'online',
            agentStateVersion: 1,
        });
        shellSessionOverride.current = {
            id: 's1',
            serverId: 'server-cache',
            seq: 0,
            active: false,
            activeAt: 1,
            presence: 1,
            accessLevel: 'edit',
            pendingVersion: 2,
            agentStateVersion: 1,
            agentState: {},
            metadata: {
                machineId: 'm-stale',
                flavor: 'codex',
                version: '0.1.0',
                path: '/tmp/target',
                homeDir: '/tmp',
                codexSessionId: 'codex-session-1',
            },
        };
        inactiveSessionUiState.current = {
            noticeKind: 'machine-offline',
            inactiveStatusTextKey: 'session.inactiveMachineOffline',
            shouldShowInput: false,
        };

        const screen = await renderSessionView({ routeServerId: 'server-cache' });
        const agentInput = findAgentInput(screen);

        expect(agentInput.props.connectionStatus?.text).toBe('status.online');
        expect(agentInput.props.isSendDisabled).toBe(false);

        await act(async () => {
            agentInput.props.onChangeText('send from live session');
        });
        await act(async () => {
            agentInput.props.onSend();
        });
        expect(pendingFireAndForget.length).toBeGreaterThan(0);
        await act(async () => {
            await Promise.all(pendingFireAndForget);
        });
        expect(enqueuePendingMessageSpy).toHaveBeenCalledTimes(1);
        expect(enqueuePendingMessageSpy.mock.calls[0]?.slice(0, 2)).toEqual(['s1', 'send from live session']);

        await screen.unmount();
    });

    it('keeps queue-head shortcuts out of voice adapter conversations', async () => {
        const { writeVoiceConversationBindingMetadata } = await import('@/voice/sessionBinding/voiceConversationBindingMetadata');
        const { voiceSessionBindingStore } = await import('@/voice/sessionBinding/voiceSessionBindingStore');
        sessionMetadataOverrides.current = writeVoiceConversationBindingMetadata(
            { systemSessionV1: { v: 1, key: 'voice_conversation', hidden: true } },
            { adapterId: 'realtime_elevenlabs', controlSessionId: 'voice-global', conversationSessionId: 's1',
                transcriptMode: 'synthetic', targetSessionId: 'target', updatedAt: 123 },
        );
        pendingMessagesState.current = { messages: [durablePendingRow('queue-head', 'enqueue')], discarded: [], isLoaded: true };
        const screen = await renderSessionView();
        try {
            await act(async () => { findAgentInput(screen).props.onChangeText(''); });
            await act(async () => { findAgentInput(screen).props.onSend({ deliveryIntent: 'agent_queue', sendNextQueued: true }); });
            await act(async () => { await Promise.all(pendingFireAndForget); });
            expect(sendPendingMessageNowSpy).not.toHaveBeenCalled();
            expect(enqueuePendingMessageSpy).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
            voiceSessionBindingStore.getState().unbind('s1');
        }
    });

    it('delivers the existing queue head from an empty composer without enqueuing a copy', async () => {
        const row = durablePendingRow('queue-head', 'enqueue');
        pendingMessagesState.current = { messages: [row, durablePendingRow('second-row', 'enqueue')], discarded: [], isLoaded: true };
        sendPendingMessageNowSpy.mockResolvedValueOnce({ type: 'retry_scheduled', persistence: 'pending' });
        const screen = await renderSessionView();
        await act(async () => { findAgentInput(screen).props.onChangeText(''); });
        await act(async () => { findAgentInput(screen).props.onSend({ deliveryIntent: 'agent_queue', sendNextQueued: true }); });
        await act(async () => { await Promise.all(pendingFireAndForget); });
        expect(sendPendingMessageNowSpy).toHaveBeenCalledExactlyOnceWith('s1', expect.objectContaining({ localId: 'queue-head', deliveryIntent: 'steer_now', rawRecord: row.rawRecord }));
        expect(enqueuePendingMessageSpy).not.toHaveBeenCalled();
        expect(submitMessageSpy).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('sends an alternate draft directly when Queue is configured and the foreground is ready', async () => {
        settingsState.current = {
            ...settingsState.current,
            sessionMessageSendMode: 'server_pending',
            sessionBusySteerSendPolicy: 'server_pending',
        };
        sessionStateOverrides.current = {
            active: true,
            presence: 'online',
            thinking: false,
            agentStateVersion: 1,
            runtimeActivityState: 'active',
            runtimeActivityActiveCount: 1,
            runtimeActivityObservedAt: Date.now(),
        };
        publishLiveSessionState.current?.(sessionStateOverrides.current);
        const screen = await renderSessionView({ routeServerId: 'server-cache' });
        const composer = findAgentInput(screen);
        await act(async () => { composer.props.onChangeText('follow up during background work'); });
        await act(async () => { composer.props.onSend({ deliveryIntent: composer.props.alternateSendMode }); });
        await act(async () => { await Promise.all(pendingFireAndForget); });

        expect(enqueuePendingMessageSpy).toHaveBeenCalledTimes(1);
        expect(enqueuePendingMessageSpy.mock.calls[0]?.slice(0, 2)).toEqual(['s1', 'follow up during background work']);
        expect(enqueuePendingMessageSpy.mock.calls[0]?.[4]).toMatchObject({
            requestedAction: { v: 1, kind: 'steer_now' },
        });
        await screen.unmount();
    });

    it('shows an offline queued banner and authorizes the exact durable row for processing when online', async () => {
        const row = durablePendingRow('queued-row', 'enqueue');
        pendingMessagesState.current = { messages: [row], discarded: [], isLoaded: true };
        sessionStateOverrides.current = { active: false, activeAt: 100, presence: 0 };
        sessionMachineReachability.current = { machineReachable: false, machineOnline: false, machineRpcTargetAvailable: true };

        const screen = await renderSessionView();

        expect(screen.findByTestId('session-pendingActivation')).toBeTruthy();
        expect(screen.getTextContent()).toContain('session.pendingActivation.queued_offline.title');
        expect(screen.findByTestId('session-pendingActivation-process_when_online')).toBeTruthy();
        expect(screen.findByTestId('session-pendingActivation-settings')).toBeTruthy();

        await screen.pressByTestIdAsync('session-pendingActivation-process_when_online');

        expect(updatePendingRequestedActionSpy).toHaveBeenCalledWith(
            's1',
            'queued-row',
            { v: 1, kind: 'enqueue' },
            { resumeWhenAvailable: true },
        );
        expect(sendPendingMessageNowSpy).not.toHaveBeenCalled();

        await screen.unmount();
    });

    it('resumes through the canonical session action from the online queued banner', async () => {
        const row = durablePendingRow('queued-row', 'enqueue');
        pendingMessagesState.current = { messages: [row], discarded: [], isLoaded: true };
        sessionStateOverrides.current = { active: false, activeAt: 100, presence: 0 };
        resumeSessionSpy.mockImplementationOnce(async () => {
            const { storage } = await import('@/sync/domains/state/storage');
            storage.getState().markSessionResuming('s1');
            return { type: 'success' as const };
        });

        const screen = await renderSessionView();

        expect(screen.findByTestId('session-pendingActivation-resume')).toBeTruthy();
        await screen.pressByTestIdAsync('session-pendingActivation-resume');

        expect(resumeSessionSpy).toHaveBeenCalledTimes(1);
        expect(sendPendingMessageNowSpy).not.toHaveBeenCalled();
        expect(findAgentInput(screen).props.connectionStatus?.text).toBe('session.resuming');
        expect(screen.findAllByTestId('session-pendingActivation')).toHaveLength(0);

        await screen.unmount();
    });

    it('shows durable waiting state while offline and keeps the exact row queued on request', async () => {
        const row = durablePendingRow('waiting-row');
        pendingMessagesState.current = { messages: [row], discarded: [], isLoaded: true };
        sessionMachineReachability.current = { machineReachable: false, machineOnline: false, machineRpcTargetAvailable: true };
        sessionStateOverrides.current = {
            active: false,
            activeAt: 100,
            presence: 0,
            pendingActivationAuthorization: {
                requestId: 'waiting-row',
                requestedAt: 200,
                status: 'waiting',
            },
        };
        const screen = await renderSessionView();

        expect(screen.findByTestId('session-pendingActivation')).toBeTruthy();
        expect(screen.getTextContent()).toContain('session.pendingActivation.waiting_offline.title');
        expect(screen.findByTestId('session-pendingActivation-keepQueued')).toBeTruthy();

        await screen.pressByTestIdAsync('session-pendingActivation-keepQueued');

        expect(updatePendingRequestedActionSpy).toHaveBeenCalledWith(
            's1',
            'waiting-row',
            { v: 1, kind: 'enqueue' },
            { resumeWhenAvailable: false },
        );

        await screen.unmount();
    });

    it('passes an explicit transcript cursor when resuming after pending enqueue', async () => {
        const screen = await renderSessionView();
        pendingFireAndForget.length = 0;

        const agentInput = findAgentInput(screen);

        await act(async () => {
            agentInput.props.onChangeText('hello');
        });
        await act(async () => {
            agentInput.props.onSend();
        });

        expect(pendingFireAndForget.length).toBeGreaterThan(0);
        await act(async () => {
            await pendingFireAndForget[0];
        });

        expect(enqueuePendingMessageSpy).toHaveBeenCalledTimes(1);
        expect(resumeSessionSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                initialTranscriptAfterSeq: 0,
            }),
        );

        await screen.unmount();
    });

    it('shows resuming connection status while pending-queue wake is in flight', async () => {
        sessionMetadataOverrides.current = { version: '0.1.0' };
        machineEncryptionAvailable.current = true;
        inactiveSessionUiState.current = {
            noticeKind: 'none',
            inactiveStatusTextKey: 'session.inactiveResumable',
            shouldShowInput: true,
        };
        let resolveResume: ((value: ResumeSessionResult) => void) | null = null;
        let resolveResumeStarted: (() => void) | null = null;
        const resumeStarted = new Promise<void>((resolve) => {
            resolveResumeStarted = resolve;
        });
        resumeSessionSpy.mockImplementationOnce(async () => {
            const { storage } = await import('@/sync/domains/state/storage');
            storage.getState().markSessionResuming('s1');
            resolveResumeStarted?.();
            return await new Promise<ResumeSessionResult>((resolve) => {
                resolveResume = resolve;
            });
        });

        const screen = await renderSessionView();
        pendingFireAndForget.length = 0;

        const agentInput = findAgentInput(screen);
        expect(agentInput.props.connectionStatus?.text).toBe('session.inactiveResumable');

        await act(async () => {
            agentInput.props.onChangeText('hello');
        });
        await act(async () => {
            agentInput.props.onSend();
        });
        await act(async () => {
            await resumeStarted;
        });

        expect(resumeSessionSpy).toHaveBeenCalledTimes(1);
        const { storage } = await import('@/sync/domains/state/storage');
        expect(storage.getState().sessions.s1?.resumingAt).not.toBeNull();
        expect(findAgentInput(screen).props.value).toBe('');
        expect(findAgentInput(screen).props.isSending).toBe(false);
        expect(findAgentInput(screen).props.connectionStatus?.text).toBe('session.resuming');
        expect(findAgentInput(screen).props.connectionStatus?.isPulsing).toBe(true);
        expect(screen.findAllByTestId('session-pendingActivation')).toHaveLength(0);

        await act(async () => {
            sessionOptimisticThinkingAt.current = Date.now();
            resolveResume?.({ type: 'success' });
            await pendingFireAndForget[0];
        });

        expect(findAgentInput(screen).props.connectionStatus?.text).toBe('session.resuming');
        expect(findAgentInput(screen).props.connectionStatus?.isPulsing).toBe(true);

        await screen.unmount();
    });

    it('renders the unavailable shell instead of falling back to a cached owner when the explicit route server id is stale', async () => {
        sessionMetadataOverrides.current = { version: '0.1.0' };
        machineEncryptionAvailable.current = true;

        const screen = await renderSessionView({ routeServerId: 'stale-route-server' });
        expect(screen.findAllByTestId('session-root-unavailable')).toHaveLength(1);
        expect(screen.findByTestId('session-agent-input')).toBeNull();
        expect(enqueuePendingMessageSpy).not.toHaveBeenCalled();
        expect(resumeSessionSpy).not.toHaveBeenCalled();

        await screen.unmount();
    });

    it('keeps server-pending enqueue and wake safety when the send action is forced immediate', async () => {
        sessionMetadataOverrides.current = { version: '0.1.0' };
        inactiveSessionUiState.current = {
            noticeKind: 'none',
            inactiveStatusTextKey: null,
            shouldShowInput: true,
        };

        const screen = await renderSessionView({ routeServerId: 'server-cache' });
        pendingFireAndForget.length = 0;

        const agentInput = findAgentInput(screen);

        await act(async () => {
            agentInput.props.onChangeText('hello now');
        });
        await act(async () => {
            agentInput.props.onSend({ forceImmediate: true });
        });

        expect(pendingFireAndForget.length).toBeGreaterThan(0);
        await act(async () => {
            await pendingFireAndForget[0];
        });

        expect(enqueuePendingMessageSpy).toHaveBeenCalledTimes(1);
        expect(enqueuePendingMessageSpy.mock.calls[0]).toEqual([
            's1',
            'hello now',
            undefined,
            { happierDeliveryIntentV1: 'explicit_immediate' },
            {
                localId: undefined,
                onLocalPendingProjectionCreated: expect.any(Function),
                requestedAction: { v: 1, kind: 'send_now' },
            },
        ]);
        expect(submitMessageSpy).not.toHaveBeenCalled();
        expect(sendMessageSpy).not.toHaveBeenCalled();
        expect(resumeSessionSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                serverId: 'server-cache',
                sessionId: 's1',
                machineId: 'm-target',
                directory: '/tmp/target',
            }),
        );
        expect(findAgentInput(screen).props.value).toBe('');

        await screen.unmount();
    });

    it('restores text and shows the pending queue unsupported warning when the inactive CLI is too old for pending queue V2', async () => {
        sessionMetadataOverrides.current = { version: '0.0.1' };
        inactiveSessionUiState.current = {
            noticeKind: 'none',
            inactiveStatusTextKey: null,
            shouldShowInput: true,
        };

        const screen = await renderSessionView({ routeServerId: 'server-cache' });
        pendingFireAndForget.length = 0;

        let agentInput = findAgentInput(screen);

        await act(async () => {
            agentInput.props.onChangeText('retry this');
        });
        await act(async () => {
            agentInput.props.onSend();
        });

        expect(pendingFireAndForget.length).toBeGreaterThan(0);
        await act(async () => {
            await pendingFireAndForget[0];
        });

        agentInput = findAgentInput(screen);
        expect(agentInput.props.value).toBe('retry this');
        expect(enqueuePendingMessageSpy).not.toHaveBeenCalled();
        expect(resumeSessionSpy).not.toHaveBeenCalled();
        expect(submitMessageSpy).not.toHaveBeenCalled();
        expect(sendMessageSpy).not.toHaveBeenCalled();
        expect(modalMockState.current?.spies.alert).toHaveBeenCalledWith(
            'common.error',
            'The pending queue is unavailable for this session. Update the agent runtime or send this message immediately.',
        );

        await screen.unmount();
    });

    it('does not overwrite a newer draft after an unsupported pending queue send is rejected', async () => {
        sessionMetadataOverrides.current = { version: '0.0.1' };
        inactiveSessionUiState.current = {
            noticeKind: 'none',
            inactiveStatusTextKey: null,
            shouldShowInput: true,
        };

        const screen = await renderSessionView({ routeServerId: 'server-cache' });
        pendingFireAndForget.length = 0;

        let agentInput = findAgentInput(screen);

        await act(async () => {
            agentInput.props.onChangeText('old draft');
        });
        await act(async () => {
            agentInput.props.onSend();
        });

        agentInput = findAgentInput(screen);
        expect(agentInput.props.value).toBe('old draft');

        await act(async () => {
            agentInput.props.onChangeText('new draft');
        });

        agentInput = findAgentInput(screen);
        expect(agentInput.props.value).toBe('new draft');

        await screen.unmount();
    });

    it('fails closed instead of direct-sending when an inactive session requests pending queueing on an old CLI', async () => {
        sessionMetadataOverrides.current = { version: '0.0.1' };
        resumeSessionSpy.mockResolvedValueOnce({ type: 'success' as const });

        const screen = await renderSessionView({ routeServerId: 'server-cache' });
        pendingFireAndForget.length = 0;

        const agentInput = findAgentInput(screen);

        await act(async () => {
            agentInput.props.onChangeText('legacy send');
        });
        await act(async () => {
            agentInput.props.onSend();
        });

        expect(pendingFireAndForget.length).toBeGreaterThan(0);
        await act(async () => {
            await pendingFireAndForget[0];
        });

        expect(enqueuePendingMessageSpy).not.toHaveBeenCalled();
        expect(resumeSessionSpy).not.toHaveBeenCalled();
        expect(submitMessageSpy).not.toHaveBeenCalled();
        expect(sendMessageSpy).not.toHaveBeenCalled();
        expect(modalMockState.current?.spies.alert).toHaveBeenCalledWith(
            'common.error',
            'The pending queue is unavailable for this session. Update the agent runtime or send this message immediately.',
        );

        await screen.unmount();
    });

    it.each([
        ['agent_queue', 'steer_now'],
        ['server_pending', 'enqueue'],
        ['interrupt', 'send_now'],
    ] as const)('honors a composer %s choice over standing send preferences', async (mode, action) => {
        settingsState.current = {
            experiments: true,
            featureToggles: {},
            codexBackendMode: 'acp',
            sessionMessageSendMode: mode === 'interrupt' ? 'agent_queue' : 'interrupt',
            sessionBusySteerSendPolicy: 'server_pending',
        };
        sessionStateOverrides.current = {
            active: true,
            presence: 'online',
            thinking: true,
            thinkingAt: Date.now(),
            agentStateVersion: 1,
            agentState: {
                controlledByUser: false,
                capabilities: { inFlightSteerSupported: true, inFlightSteerAvailable: true },
            },
        };
        publishLiveSessionState.current?.(sessionStateOverrides.current);
        const screen = await renderSessionView({ routeServerId: 'server-cache' });
        pendingFireAndForget.length = 0;
        await act(async () => { findAgentInput(screen).props.onChangeText('chosen delivery'); });
        await act(async () => { findAgentInput(screen).props.onSend({ deliveryIntent: mode }); });
        await act(async () => { await Promise.all(pendingFireAndForget); });

        expect(enqueuePendingMessageSpy).toHaveBeenCalledTimes(1);
        expect(enqueuePendingMessageSpy.mock.calls[0]?.slice(0, 2)).toEqual(['s1', 'chosen delivery']);
        expect(enqueuePendingMessageSpy.mock.calls[0]?.[4]).toEqual(expect.objectContaining({
            requestedAction: { v: 1, kind: action },
        }));
        expect(submitMessageSpy).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('enqueues when the send action explicitly requests the server pending queue', async () => {
        settingsState.current = {
            experiments: true,
            featureToggles: {},
            codexBackendMode: 'acp',
            sessionMessageSendMode: 'agent_queue',
            sessionBusySteerSendPolicy: 'steer_immediately',
        };
        sessionStateOverrides.current = {
            active: true,
            presence: 'online',
            agentStateVersion: 1,
            agentState: {
                controlledByUser: false,
                capabilities: {
                    inFlightSteer: true,
                    inFlightSteerSupported: true,
                    inFlightSteerAvailable: true,
                },
            },
        };

        const screen = await renderSessionView({ routeServerId: 'server-cache' });
        pendingFireAndForget.length = 0;

        const agentInput = findAgentInput(screen);

        await act(async () => {
            agentInput.props.onChangeText('queue me');
        });
        await act(async () => {
            agentInput.props.onSend({ deliveryIntent: 'server_pending' });
        });

        expect(pendingFireAndForget.length).toBeGreaterThan(0);
        await act(async () => {
            await pendingFireAndForget[0];
        });

        expect(enqueuePendingMessageSpy).toHaveBeenCalledTimes(1);
        expect(enqueuePendingMessageSpy.mock.calls[0]?.[0]).toBe('s1');
        expect(enqueuePendingMessageSpy.mock.calls[0]?.[1]).toBe('queue me');
        expect(submitMessageSpy).not.toHaveBeenCalled();

        await screen.unmount();
    });

    it('retries an online terminal activation failure through the canonical resume action', async () => {
        const row = durablePendingRow('failed-row', 'enqueue');
        pendingMessagesState.current = { messages: [row], discarded: [], isLoaded: true };
        sessionStateOverrides.current = {
            active: false,
            activeAt: 100,
            presence: 0,
            pendingActivationAuthorization: {
                requestId: 'failed-row',
                requestedAt: 200,
                status: 'failed',
                failureCode: 'runtime_start_failed',
            },
        };
        resumeSessionSpy.mockImplementationOnce(async () => {
            publishLiveSessionState.current?.({ resumingAt: Date.now() });
            return { type: 'success' as const };
        });
        const screen = await renderSessionView();

        expect(screen.findByTestId('session-pendingActivation')).toBeTruthy();
        expect(screen.getTextContent()).toContain('session.pendingActivation.failed.title');

        await screen.pressByTestIdAsync('session-pendingActivation-retry');

        expect(resumeSessionSpy).toHaveBeenCalledTimes(1);
        expect(updatePendingRequestedActionSpy).not.toHaveBeenCalled();
        expect(sendPendingMessageNowSpy).not.toHaveBeenCalled();
        expect(findAgentInput(screen).props.connectionStatus?.text).toBe('session.resuming');
        expect(screen.findAllByTestId('session-pendingActivation')).toHaveLength(0);

        await screen.unmount();
    });

    const replaySettings = {
        experiments: true,
        featureToggles: {},
        codexBackendMode: 'acp',
        sessionReplayEnabled: true,
        sessionReplayStrategy: 'recent_messages',
        sessionReplayRecentMessagesCount: 100,
        sessionReplayMaxSeedChars: 120000,
        sessionReplaySummaryRunnerV1: null,
    };

    function resumeConversationGoneResult(): ResumeSessionResult {
        return {
            type: 'error' as const,
            errorCode: 'SPAWN_VALIDATION_FAILED' as const,
            errorMessage: 'provider_session_state_unavailable_for_resume (failurePhase=continuity, agentId=codex, reason=codex_session_file_not_found)',
            errorDetail: {
                kind: 'connected_service_resume_unreachable',
                continuityErrorCode: 'provider_session_state_unavailable_for_resume',
                failurePhase: 'continuity',
                agentId: 'codex',
                reason: 'codex_session_file_not_found',
                uxDiagnostic: {
                    code: 'provider_session_state_unavailable_for_resume',
                    failurePhase: 'continuity',
                    source: 'spawn_resume',
                    agentId: 'codex',
                    retryable: false,
                    suggestedActions: ['start_fresh_under_selected_account', 'resume_current_account'],
                    diagnostics: { reason: 'codex_session_file_not_found' },
                },
            },
        } as ResumeSessionResult;
    }

    function shownForkStrategyModalProps(): Record<string, any> | null {
        const calls = modalMockState.current?.spies.show.mock.calls ?? [];
        const shown = calls.map((call) => call[0] as { props?: Record<string, any> })
            .find((config) => config?.props && 'initialRoute' in config.props);
        return shown?.props ?? null;
    }

    it('continues a non-resumable Session with history through the shared Replay fork flow', async () => {
        settingsState.current = replaySettings;
        canResumeSessionWithOptionsSpy.mockReturnValue(false);
        modalMockState.current?.spies.confirm.mockResolvedValue(true);
        modalMockState.current?.spies.alert.mockClear();
        modalMockState.current?.spies.show.mockClear();

        const screen = await renderSessionView();

        let resumed: boolean | null = null;
        await act(async () => {
            resumed = await emitSessionResumeRequest('s1');
        });

        expect(modalMockState.current?.spies.confirm).toHaveBeenCalledTimes(1);
        expect(shownForkStrategyModalProps()).toMatchObject({
            initialRoute: 'replay',
            request: expect.objectContaining({ parentSessionId: 's1', forkPoint: { type: 'latest' } }),
        });
        expect(routerPushSpy).not.toHaveBeenCalled();
        expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
        // Opening the continuation did not resume this Session.
        expect(resumed).toBe(false);

        await screen.unmount();
    });

    it('shows only the resume failure when Replay resume is off', async () => {
        resumeSessionSpy.mockImplementationOnce(async () => resumeConversationGoneResult());
        modalMockState.current?.spies.alert.mockClear();
        modalMockState.current?.spies.show.mockClear();

        const screen = await renderSessionView();

        await act(async () => {
            await emitSessionResumeRequest('s1');
        });

        expect(modalMockState.current?.spies.confirm).not.toHaveBeenCalled();
        expect(modalMockState.current?.spies.alert).toHaveBeenCalledTimes(1);
        expect(shownForkStrategyModalProps()).toBeNull();

        await screen.unmount();
    });

    it.each(['available', 'missing', 'account changed'] as const)('handles explicit Resume after choosing a directory: %s', async (outcome) => {
        const selectedDirectory = '/mnt/c/Users/me/project ';
        resumeSessionSpy.mockResolvedValueOnce({
            type: 'error',
            errorCode: 'DIRECTORY_CREATE_FAILED',
            errorMessage: 'Choose a working directory on this machine.',
            errorDetail: { kind: 'workspace_path_platform_mismatch' },
        } as ResumeSessionResult).mockResolvedValueOnce(outcome === 'missing'
            ? { type: 'requestToApproveDirectoryCreation', directory: selectedDirectory }
            : { type: 'success', sessionId: 's1' });
        const screen = await renderSessionView();

        let resumePromise: Promise<boolean> | undefined;
        await act(async () => {
            resumePromise = emitSessionResumeRequest('s1');
        });
        await vi.waitFor(() => expect(modalMockState.current?.spies.show).toHaveBeenCalled());
        const shown = modalMockState.current?.spies.show.mock.lastCall?.[0];
        expect(shown?.props).toMatchObject({ machineId: 'm-target', selectionMode: 'directory' });
        expect(resumeSessionSpy).toHaveBeenCalledTimes(1);
        let resumed: boolean | undefined;
        await act(async () => {
            if (outcome === 'account changed') {
                publishProfileScope.current?.({ ...testAccountScope, accountId: 'another-account' });
            }
            shown?.props?.onResolve(selectedDirectory);
            resumed = await resumePromise;
        });

        if (outcome === 'account changed') {
            expect(resumeSessionSpy).toHaveBeenCalledTimes(1);
        } else {
            expect(resumeSessionSpy).toHaveBeenNthCalledWith(2, expect.objectContaining({
                sessionId: 's1',
                machineId: 'm-target',
                directory: selectedDirectory,
                preferRequestedMachineTarget: true,
                approvedNewDirectoryCreation: false,
                attachMetadataIdentityPolicy: 'replace_with_runtime_identity',
            }));
        }
        expect(resumed).toBe(outcome === 'available');
        expect(modalMockState.current?.spies.alert).toHaveBeenCalledTimes(outcome === 'missing' ? 1 : 0);
        await screen.unmount();
    });

    it('offers Continue with history once when a resume proves the conversation gone, without holding the resume busy state', async () => {
        settingsState.current = replaySettings;
        resumeSessionSpy.mockImplementationOnce(async () => resumeConversationGoneResult());
        let resolveConfirm: (value: boolean) => void = () => {};
        modalMockState.current?.spies.confirm.mockImplementationOnce(() => new Promise<boolean>((resolve) => {
            resolveConfirm = resolve;
        }));
        modalMockState.current?.spies.alert.mockClear();
        modalMockState.current?.spies.show.mockClear();

        const screen = await renderSessionView();

        let resumePromise: Promise<boolean> | null = null;
        await act(async () => {
            resumePromise = emitSessionResumeRequest('s1');
            await Promise.resolve();
        });
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });

        expect(resumeSessionSpy).toHaveBeenCalledTimes(1);
        expect(modalMockState.current?.spies.confirm).toHaveBeenCalledTimes(1);
        // The resume attempt is over while the reader decides; nothing keeps spinning behind the dialog.
        expect(findAgentInput(screen).props.isSendDisabled).toBe(false);

        let resumed: boolean | null = null;
        await act(async () => {
            resolveConfirm(false);
            resumed = await resumePromise;
        });

        // Cancelling the dialog that already showed the error does not show it again.
        expect(modalMockState.current?.spies.alert).not.toHaveBeenCalled();
        expect(shownForkStrategyModalProps()).toBeNull();
        expect(resumed).toBe(false);

        await screen.unmount();
    });

    it('uses the cached owning server scope for auth, resume capabilities, installables, and resume when the route serverId is missing', async () => {
        const screen = await renderSessionView();

        await act(async () => {
            await emitSessionResumeRequest('s1');
        });

        expect(cliDetectionServerIds).toContain('server-cache');
        expect(resumeCapabilityServerIds).toContain('server-cache');
        expect(ensureAgentInstallablesBackgroundSpy).toHaveBeenCalledWith(
            expect.objectContaining({ serverId: 'server-cache' }),
        );
        expect(resumeSessionSpy).toHaveBeenCalledWith(
            expect.objectContaining({ serverId: 'server-cache' }),
        );

        await screen.unmount();
    });
});
